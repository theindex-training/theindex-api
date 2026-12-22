import { jwtPayload, messageOf, setupE2eSuite } from './e2e-app';

const PASSWORD = 'my-own-pass-1';

/**
 * ACC-27..31 over HTTP: an admin corrects an account connected to the wrong trainee, and the
 * person's token stops opening that trainee's data at once. The rules are in
 * `src/accounts/account-correction.int-spec.ts`.
 */
describe('Correcting a wrong connection (e2e)', () => {
  const ctx = setupE2eSuite();
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  /** Ivan registered; the admin connected them to Georgi's profile. */
  async function wronglyLinked() {
    const c = ctx();
    const georgi = await c.trainee('Georgi Ivanov', {
      phone: '0899 000 111',
      nickname: 'Gosho',
    });
    const registered = await c
      .http()
      .post('/api/auth/register')
      .send({
        email: 'ivan@e2e.test',
        password: PASSWORD,
        confirmPassword: PASSWORD,
        name: 'Ivan Petrov',
        phone: '0888 123 456',
        acceptTerms: true,
      })
      .expect(201);
    const id = (registered.body as { id: string }).id;
    const admin = await c.loginAsAdmin();
    await c
      .http()
      .post(`/api/accounts/${id}/link`)
      .set(auth(admin))
      .send({
        profileType: 'trainee',
        profileId: georgi.id,
        name: 'Ivan Petrov',
        nickname: null,
        phone: '0888 123 456',
      })
      .expect(200);
    const token = await c.loginAs('ivan@e2e.test', PASSWORD);
    return { id, georgi, admin, token };
  }

  it('ACC-28, ACC-31 change profile: the old token answers 401 ACCOUNT_CHANGED, a new login opens the right profile', async () => {
    const c = ctx();
    const { id, georgi, admin, token } = await wronglyLinked();
    const ivan = await c.trainee('Ivan P.');
    await c.http().get('/api/my-profile').set(auth(token)).expect(200);

    const correction = await c
      .http()
      .get(`/api/accounts/${id}/correction`)
      .set(auth(admin))
      .expect(200);
    expect(correction.body).toMatchObject({
      profileId: georgi.id,
      profileType: 'trainee',
      createdByLink: false,
      before: { name: 'Georgi Ivanov', phone: '0899 000 111' },
      activity: { results: 0, upcomingBookings: 0, photo: false },
    });

    const relinked = await c
      .http()
      .post(`/api/accounts/${id}/relink`)
      .set(auth(admin))
      .send({
        currentProfileId: georgi.id,
        previous: (correction.body as { before: object }).before,
        profileType: 'trainee',
        profileId: ivan.id,
        name: 'Ivan Petrov',
        phone: '0888 123 456',
      })
      .expect(200);
    expect(relinked.body).toMatchObject({ profile: { id: ivan.id } });

    for (const path of [
      '/api/my-profile',
      `/api/trainees/${georgi.id}/subscriptions`,
      '/api/badges/me',
    ]) {
      const refused = await c.http().get(path).set(auth(token)).expect(401);
      expect(refused.body).toMatchObject({ error: 'ACCOUNT_CHANGED' });
    }

    const fresh = await c.loginAs('ivan@e2e.test', PASSWORD);
    expect(jwtPayload(fresh)).toMatchObject({ traineeProfileId: ivan.id });
    const mine = await c
      .http()
      .get('/api/my-profile')
      .set(auth(fresh))
      .expect(200);
    expect(mine.body).toMatchObject({ name: 'Ivan Petrov' });
    const restored = await c
      .http()
      .get(`/api/trainees/${georgi.id}`)
      .set(auth(admin))
      .expect(200);
    expect(restored.body).toMatchObject({
      name: 'Georgi Ivanov',
      nickname: 'Gosho',
      phone: '0899 000 111',
      accountId: null,
    });
  });

  it('ACC-29, ACC-31 disconnect: the old token answers 401, and a new login waits (403)', async () => {
    const c = ctx();
    const { id, georgi, admin, token } = await wronglyLinked();

    const res = await c
      .http()
      .post(`/api/accounts/${id}/unlink`)
      .set(auth(admin))
      .send({ currentProfileId: georgi.id })
      .expect(200);
    expect(res.body).toMatchObject({ id, profile: null });
    expect(res.text).not.toContain('passwordHash');

    await c.http().get('/api/my-profile').set(auth(token)).expect(401);
    await c
      .http()
      .post('/api/auth/login')
      .send({ email: 'ivan@e2e.test', password: PASSWORD })
      .expect(403);

    // Deleting the account that now waits must not open the wrong profile again.
    await c
      .http()
      .delete(`/api/accounts/${id}/permanent`)
      .set(auth(admin))
      .expect((r) => expect(r.status).toBeLessThan(300));
    for (const path of [
      '/api/benchmark-results/mine',
      `/api/trainees/${georgi.id}/subscriptions`,
    ]) {
      const refused = await c.http().get(path).set(auth(token)).expect(401);
      expect(refused.body).toMatchObject({ error: 'ACCOUNT_CHANGED' });
    }
  });

  it('ACC-28 checks the body, the previous details too', async () => {
    const c = ctx();
    const { id, georgi, admin } = await wronglyLinked();

    const missing = await c
      .http()
      .post(`/api/accounts/${id}/unlink`)
      .set(auth(admin))
      .send({})
      .expect(400);
    expect(messageOf(missing.body)).toEqual([
      'currentProfileId must be a UUID',
    ]);

    const wrong = await c
      .http()
      .post(`/api/accounts/${id}/relink`)
      .set(auth(admin))
      .send({
        currentProfileId: georgi.id,
        profileType: 'trainee',
        name: 'Ivan Petrov',
        previous: { name: 'G', phone: 'call me', role: 'ADMIN' },
      })
      .expect(400);
    expect(messageOf(wrong.body)).toEqual(
      expect.arrayContaining([
        'previous.property role should not exist',
        'previous.name must be longer than or equal to 2 characters',
        'previous.phone must be a phone number: 6 to 15 digits, optionally starting with +',
      ]),
    );
  });
});
