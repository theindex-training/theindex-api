import { AccountEntity } from '../../src/accounts/account.entity';
import { jwtPayload, messageOf, setupE2eSuite } from './e2e-app';

/** APP-01 over HTTP: the installed app's report, for every role, always the token's own account. */
describe('App usage (e2e)', () => {
  const ctx = setupE2eSuite();
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  it("records the signed-in account's installed app; 400 for an unknown platform, 401 without a token", async () => {
    const c = ctx();
    const trainee = await c.trainee('Ana Ivanova');
    const token = await c.provisionAndLogin(
      'trainee',
      trainee.id,
      'ana@e2e.test',
    );
    const accountId = String(jwtPayload(token).sub);

    await c
      .http()
      .post('/api/app-usage')
      .set(auth(token))
      .send({ platform: 'IOS' })
      .expect(204);
    const row = await c.ds
      .getRepository(AccountEntity)
      .findOneByOrFail({ id: accountId });
    expect(row.appPlatform).toBe('IOS');
    expect(row.appInstalledAt).toBeInstanceOf(Date);

    const bad = await c
      .http()
      .post('/api/app-usage')
      .set(auth(token))
      .send({ platform: 'WINDOWS_PHONE' })
      .expect(400);
    expect(messageOf(bad.body)).toEqual([
      'platform must be one of the following values: ANDROID, IOS, DESKTOP, OTHER',
    ]);

    await c.http().post('/api/app-usage').send({ platform: 'IOS' }).expect(401);

    const admin = await c.loginAsAdmin();
    await c
      .http()
      .post('/api/app-usage')
      .set(auth(admin))
      .send({ platform: 'DESKTOP' })
      .expect(204);
  });

  it("keeps a registration's source and drops one that isn't a source, without refusing", async () => {
    const c = ctx();
    const body = (email: string, source: unknown) => ({
      email,
      password: 'my-own-pass-1',
      confirmPassword: 'my-own-pass-1',
      name: 'Ivan Petrov',
      phone: '0888 123 456',
      acceptTerms: true,
      source,
    });

    const kept = await c
      .http()
      .post('/api/auth/register')
      .send(body('poster@e2e.test', 'Lozenets-Reception'))
      .expect(201);
    const dropped = await c
      .http()
      .post('/api/auth/register')
      .send(body('junk@e2e.test', '<script>alert(1)</script>'))
      .expect(201);

    const accounts = c.ds.getRepository(AccountEntity);
    expect(
      (await accounts.findOneByOrFail({ id: (kept.body as { id: string }).id }))
        .registration?.source,
    ).toBe('lozenets-reception');
    expect(
      (
        await accounts.findOneByOrFail({
          id: (dropped.body as { id: string }).id,
        })
      ).registration,
    ).not.toHaveProperty('source');
  });
});
