import { setupE2eSuite } from './e2e-app';

type Row = {
  id: string;
  type: string;
  subjectId: string;
  params: Record<string, unknown>;
  createdAt: string;
  readAt: string | null;
};
type Page = { rows: Row[] };

/**
 * NT-04, NT-09, NT-11 over HTTP: staff save attendance and the trainee reads their notification,
 * then marks it read; a registration reaches the admin. The rules are in
 * `src/notifications/notifications.service.int-spec.ts`.
 */
describe('Notifications (e2e)', () => {
  const ctx = setupE2eSuite();

  it('NT-04 NT-11 the trainee reads the attendance notification and marks it read', async () => {
    const c = ctx();
    const [trainee, trainer, gym] = await Promise.all([
      c.trainee('Ana'),
      c.trainer('Coach Ivo'),
      c.location('Lozenets'),
    ]);
    const admin = await c.loginAsAdmin();
    const me = await c.provisionAndLogin('trainee', trainee.id);
    const other = await c.provisionAndLogin(
      'trainee',
      (await c.trainee('Boris')).id,
    );

    const saved = await c
      .http()
      .post('/api/attendance')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        traineeId: trainee.id,
        trainerId: trainer.id,
        locationId: gym.id,
        trainedAt: '2026-11-20T16:30:00.000Z',
      })
      .expect(201);

    const count = await c
      .http()
      .get('/api/notifications/unread-count')
      .set('Authorization', `Bearer ${me}`)
      .expect(200);
    expect(count.body).toEqual({ unread: 1 });

    const list = await c
      .http()
      .get('/api/notifications?limit=10')
      .set('Authorization', `Bearer ${me}`)
      .expect(200);
    expect(list.body).toMatchObject({
      total: 1,
      unread: 1,
      limit: 10,
      offset: 0,
    });
    const [row] = (list.body as Page).rows;
    expect(row).toMatchObject({
      type: 'ATTENDANCE_REGISTERED',
      subjectId: (saved.body as { attendance: { id: string } }).attendance.id,
      readAt: null,
      params: {
        trainedAt: '2026-11-20T16:30:00.000Z',
        gymName: 'Lozenets',
        trainerName: 'Coach Ivo',
        paymentStatus: 'UNPAID',
        level: 'UNPAID',
      },
    });
    expect(Object.keys(row).sort()).toEqual(
      ['createdAt', 'id', 'params', 'readAt', 'subjectId', 'type'].sort(),
    );

    // Someone else's notification is not found; a bad id is 400.
    await c
      .http()
      .post(`/api/notifications/${row.id}/read`)
      .set('Authorization', `Bearer ${other}`)
      .expect(404);
    await c
      .http()
      .post('/api/notifications/not-an-id/read')
      .set('Authorization', `Bearer ${me}`)
      .expect(400);
    await c
      .http()
      .get('/api/notifications?limit=500')
      .set('Authorization', `Bearer ${me}`)
      .expect(400);

    const read = await c
      .http()
      .post(`/api/notifications/${row.id}/read`)
      .set('Authorization', `Bearer ${me}`)
      .expect(200);
    expect((read.body as Row).readAt).toEqual(expect.any(String));

    const after = await c
      .http()
      .get('/api/notifications/unread-count')
      .set('Authorization', `Bearer ${me}`)
      .expect(200);
    expect(after.body).toEqual({ unread: 0 });
  });

  it('NT-09 NT-11 a registration reaches the admin, who marks everything read', async () => {
    const c = ctx();
    const admin = await c.loginAsAdmin();

    const registered = await c
      .http()
      .post('/api/auth/register')
      .send({
        email: 'ivan@e2e.test',
        password: 'my-own-pass-1',
        confirmPassword: 'my-own-pass-1',
        name: 'Ivan Petrov',
        phone: '0888 123 456',
        acceptTerms: true,
      })
      .expect(201);

    const list = await c
      .http()
      .get('/api/notifications')
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    expect((list.body as Page).rows).toEqual([
      expect.objectContaining({
        type: 'ACCOUNT_WAITING',
        subjectId: (registered.body as { id: string }).id,
        params: { name: 'Ivan Petrov', email: 'ivan@e2e.test' },
      }),
    ]);

    const all = await c
      .http()
      .post('/api/notifications/read-all')
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    expect(all.body).toEqual({ updated: 1 });
  });
});
