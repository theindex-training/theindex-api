import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AccountEntity } from '../../src/accounts/account.entity';
import { AccountRole } from '../../src/common/enums/account-role.enum';
import { AccountStatus } from '../../src/common/enums/account-status.enum';
import { decodeVerifiedJwt } from '../int/auth-setup';
import {
  E2E_ADMIN,
  E2E_JWT_SECRET,
  jwtPayload,
  messageOf,
  setupE2eSuite,
} from './e2e-app';

type LoginBody = {
  accessToken: string;
  account: Record<string, unknown>;
};

const SEVEN_DAYS_S = 7 * 24 * 60 * 60;

/**
 * Login and JWT over HTTP: passport guards, LoginDto, `/auth/me`
 * (AUTH-01..09). `validateUser`/`login` themselves are covered in
 * `src/auth/auth.service.int-spec.ts`; the route x role matrix is in
 * `role-matrix.e2e-spec.ts` (AUTH-11).
 */
describe('Auth (e2e)', () => {
  const ctx = setupE2eSuite();

  const login = (body: object) =>
    ctx().http().post('/api/auth/login').send(body);

  /** Inserts an account directly, for states the API can't produce. */
  async function insertAccount(row: Partial<AccountEntity>) {
    return ctx()
      .ds.getRepository(AccountEntity)
      .save({
        email: 'direct@e2e.test',
        role: AccountRole.TRAINER,
        status: AccountStatus.ACTIVE,
        passwordHash: await bcrypt.hash('direct-pass-1', 4),
        ...row,
      });
  }

  describe('login', () => {
    it('AUTH-01 success -> 201 { accessToken, account } with exactly the sanitized account keys', async () => {
      const c = ctx();
      const trainee = await c.trainee('Ivan');
      await c.provisionAndLogin('trainee', trainee.id, 'ivan@e2e.test', {
        setUp: false,
      });

      const res = await login({
        email: 'ivan@e2e.test',
        password: 'password-123',
      }).expect(201);
      const body = res.body as LoginBody;

      expect(Object.keys(body).sort()).toEqual(['accessToken', 'account']);
      expect(Object.keys(body.account).sort()).toEqual(
        [
          'id',
          'email',
          'role',
          'status',
          'hasUpdatedInitialPassword',
          'trainerProfileId',
          'traineeProfileId',
          'createdAt',
          'updatedAt',
        ].sort(),
      );
      expect(body.account).toMatchObject({
        email: 'ivan@e2e.test',
        role: 'TRAINEE',
        status: 'ACTIVE',
        hasUpdatedInitialPassword: false,
        trainerProfileId: null,
        traineeProfileId: trainee.id,
      });
      expect(res.text).not.toContain('passwordHash');
    });

    it('AUTH-02 JWT has exactly the contract claims, null profile ids, signed with JWT_SECRET, 7 days', async () => {
      const c = ctx();
      const trainer = await c.trainer();
      const trainerToken = await c.provisionAndLogin('trainer', trainer.id);
      const res = await login(E2E_ADMIN).expect(201);
      const { accessToken, account } = res.body as LoginBody;

      const { header, payload } = decodeVerifiedJwt(
        accessToken,
        E2E_JWT_SECRET,
      );
      expect(header.alg).toBe('HS256');
      expect(Object.keys(payload).sort()).toEqual(
        [
          'sub',
          'email',
          'role',
          'trainerProfileId',
          'traineeProfileId',
          'setupRequired',
          'iat',
          'exp',
        ].sort(),
      );
      expect(payload).toMatchObject({
        sub: account.id,
        email: E2E_ADMIN.email,
        role: 'ADMIN',
        trainerProfileId: null,
        traineeProfileId: null,
        setupRequired: false,
      });
      expect((payload.exp as number) - (payload.iat as number)).toBe(
        SEVEN_DAYS_S,
      );

      expect(jwtPayload(trainerToken)).toMatchObject({
        role: 'TRAINER',
        trainerProfileId: trainer.id,
        traineeProfileId: null,
        setupRequired: false,
      });
    });

    it('AUTH-03 wrong password and unknown email both -> 401 "Invalid credentials"', async () => {
      for (const body of [
        { email: E2E_ADMIN.email, password: 'wrong-password' },
        { email: 'nobody@e2e.test', password: E2E_ADMIN.password },
      ]) {
        const res = await login(body).expect(401);
        expect(messageOf(res.body)).toBe('Invalid credentials');
        expect(res.body).not.toHaveProperty('accessToken');
      }
    });

    it('AUTH-04 DISABLED account -> 401 ACCOUNT_DISABLED', async () => {
      await insertAccount({ status: AccountStatus.DISABLED });

      const res = await login({
        email: 'direct@e2e.test',
        password: 'direct-pass-1',
      }).expect(401);

      expect(messageOf(res.body)).toBe(
        'Your account is deactivated. Ask an admin to activate it.',
      );
    });

    // CHARACTERIZATION: possibly unintended
    it('AUTH-04 a wrong password on a DISABLED account also reveals the status', async () => {
      await insertAccount({ status: AccountStatus.DISABLED });

      const res = await login({
        email: 'direct@e2e.test',
        password: 'wrong-password',
      }).expect(401);

      expect(messageOf(res.body)).toBe(
        'Your account is deactivated. Ask an admin to activate it.',
      );
    });

    it('AUTH-05 account with no password hash -> 401 "Account has no password set"', async () => {
      await insertAccount({ passwordHash: null });

      const res = await login({
        email: 'direct@e2e.test',
        password: 'anything-1',
      }).expect(401);

      expect(messageOf(res.body)).toBe('Account has no password set');
    });

    it.each([
      ['missing email', { password: E2E_ADMIN.password }],
      ['missing password', { email: E2E_ADMIN.email }],
      ['empty body', {}],
    ])(
      'AUTH-06 %s -> 401 from passport-local (guard runs before the DTO)',
      async (_label, body) => {
        const res = await login(body).expect(401);
        expect(messageOf(res.body)).toBe('Unauthorized');
      },
    );

    it('AUTH-06 valid credentials + an unknown body field -> 400 from the DTO', async () => {
      const res = await login({ ...E2E_ADMIN, rememberMe: true }).expect(400);

      expect(messageOf(res.body)).toEqual([
        'property rememberMe should not exist',
      ]);
    });

    it('AUTH-06 unknown body field with wrong credentials -> 401 (auth first)', async () => {
      const res = await login({
        email: E2E_ADMIN.email,
        password: 'wrong-password',
        rememberMe: true,
      }).expect(401);

      expect(messageOf(res.body)).toBe('Invalid credentials');
    });

    // CHARACTERIZATION: possibly unintended
    it('AUTH-06 valid credentials with a password shorter than 3 chars -> 400 (MinLength runs after auth)', async () => {
      // ADMIN: other roles need a profile to log in (AUTH-12).
      await insertAccount({
        role: AccountRole.ADMIN,
        passwordHash: await bcrypt.hash('ab', 4),
      });

      const ok = await login({ email: 'direct@e2e.test', password: 'ab' });
      const wrong = await login({ email: 'direct@e2e.test', password: 'xy' });

      expect(ok.status).toBe(400);
      expect(messageOf(ok.body)).toEqual([
        'password must be longer than or equal to 3 characters',
      ]);
      // A wrong short password fails in the guard, before the DTO.
      expect(wrong.status).toBe(401);
      expect(messageOf(wrong.body)).toBe('Invalid credentials');
    });

    it('AUTH-07 email lookup ignores case and surrounding spaces', async () => {
      for (const email of [
        E2E_ADMIN.email.toUpperCase(),
        ` ${E2E_ADMIN.email}`,
        `${E2E_ADMIN.email} `,
      ]) {
        const res = await login({
          email,
          password: E2E_ADMIN.password,
        }).expect(201);
        expect(
          jwtPayload((res.body as { accessToken: string }).accessToken),
        ).toMatchObject({ email: E2E_ADMIN.email, role: 'ADMIN' });
      }
    });

    it('AUTH-07 an exact match wins when two emails differ only in case', async () => {
      await insertAccount({ email: 'Twin@e2e.test', role: AccountRole.ADMIN });
      await insertAccount({
        email: 'twin@e2e.test',
        role: AccountRole.ADMIN,
        passwordHash: await bcrypt.hash('other-pass-1', 4),
      });

      await login({ email: 'Twin@e2e.test', password: 'direct-pass-1' }).expect(
        201,
      );
      await login({ email: 'twin@e2e.test', password: 'other-pass-1' }).expect(
        201,
      );
      // Neither matches exactly and both match ignoring case: no account is picked.
      const res = await login({
        email: 'TWIN@e2e.test',
        password: 'direct-pass-1',
      }).expect(401);
      expect(messageOf(res.body)).toBe('Invalid credentials');
    });
  });

  describe('/auth/me and token checks', () => {
    it('AUTH-08 GET /auth/me returns the JWT payload as-is, incl. iat and exp', async () => {
      const c = ctx();
      const token = await c.loginAsAdmin();

      const res = await c
        .http()
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(res.body).toEqual(jwtPayload(token));
      expect(res.body).toHaveProperty('iat');
      expect(res.body).toHaveProperty('exp');
    });

    it('AUTH-08 no token, a bad signature, an expired token or a non-Bearer header -> 401', async () => {
      const c = ctx();
      const jwt = c.app.get(JwtService);
      const claims = {
        sub: '00000000-0000-4000-8000-000000000000',
        email: 'x@e2e.test',
        role: 'ADMIN',
        trainerProfileId: null,
        traineeProfileId: null,
      };
      const badSignature = jwt.sign(claims, { secret: 'some-other-secret' });
      const expired = jwt.sign(claims, { expiresIn: -60 });
      const valid = jwt.sign(claims);

      await c.http().get('/api/auth/me').expect(401);
      for (const header of [
        `Bearer ${badSignature}`,
        `Bearer ${expired}`,
        `Bearer not-a-jwt`,
        valid, // without the "Bearer " scheme
      ]) {
        await c
          .http()
          .get('/api/auth/me')
          .set('Authorization', header)
          .expect(401);
      }
      // Control: the same claims, properly signed, are accepted.
      await c
        .http()
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${valid}`)
        .expect(200);
    });

    it('AUTH-09 a token stops working at once when its account is deactivated, works again once activated, and not when the account is deleted', async () => {
      const c = ctx();
      const admin = await c.loginAsAdmin();
      const trainee = await c.trainee('Ivan');
      const token = await c.provisionAndLogin('trainee', trainee.id);
      const accountId = String(jwtPayload(token).sub);
      const own = () =>
        c
          .http()
          .get('/api/trainees/me/training-insights')
          .set('Authorization', `Bearer ${token}`);

      const deactivated = await c
        .http()
        .delete(`/api/accounts/${accountId}`)
        .set('Authorization', `Bearer ${admin}`)
        .expect(200);
      expect(deactivated.body).toMatchObject({
        status: AccountStatus.DISABLED,
        traineeProfileId: trainee.id,
      });
      expect((await own().expect(401)).body).toMatchObject({
        error: 'ACCOUNT_DISABLED',
      });

      await c
        .http()
        .patch(`/api/accounts/${accountId}`)
        .set('Authorization', `Bearer ${admin}`)
        .send({ status: AccountStatus.ACTIVE })
        .expect(200);
      await own().expect(200);

      await c.ds.getRepository(AccountEntity).delete({ id: accountId });
      expect((await own().expect(401)).body).toMatchObject({
        error: 'ACCOUNT_CHANGED',
      });
    });

    it("AUTH-09 a deactivated admin's token stops working too", async () => {
      const c = ctx();
      const admin = await c.loginAsAdmin();
      await c.ds
        .getRepository(AccountEntity)
        .update(
          { id: String(jwtPayload(admin).sub) },
          { status: AccountStatus.DISABLED },
        );
      const refused = await c
        .http()
        .get('/api/trainees')
        .set('Authorization', `Bearer ${admin}`)
        .expect(401);
      expect(refused.body).toMatchObject({ error: 'ACCOUNT_DISABLED' });
    });
  });
});
