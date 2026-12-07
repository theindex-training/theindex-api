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
});
