import { messageOf, setupE2eSuite } from './e2e-app';

type Item = { id: string; message: string };

/**
 * FB over HTTP: a trainee sends feedback, the admin reads and addresses it, the trainee is told.
 * The rules are in `src/feedback/feedback.service.int-spec.ts`, who may call what in the role
 * matrix.
 */
describe('Feedback (e2e)', () => {
  const ctx = setupE2eSuite();
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  it('FB-E1 goes from the trainee to the admin and back', async () => {
    const c = ctx();
    const admin = await c.loginAsAdmin();
    const me = await c.provisionAndLogin(
      'trainee',
      (await c.trainee('Ana Ivanova')).id,
    );

    const sent = await c
      .http()
      .post('/api/feedback')
      .set(auth(me))
      .send({ category: 'QUESTION', message: '  Is there\r\nparking?  ' })
      .expect(201);
    const { id } = sent.body as Item;
    expect(sent.body).toMatchObject({
      category: 'QUESTION',
      message: 'Is there\nparking?',
      status: 'NEW',
    });

    const inbox = await c
      .http()
      .get('/api/feedback?status=NEW&limit=10')
      .set(auth(admin))
      .expect(200);
    expect(inbox.body).toMatchObject({
      total: 1,
      limit: 10,
      offset: 0,
      rows: [{ id, author: { name: 'Ana Ivanova', role: 'TRAINEE' } }],
    });

    await c
      .http()
      .patch(`/api/feedback/${id}`)
      .set(auth(admin))
      .send({ status: 'ADDRESSED', reply: ' Behind the gym. ' })
      .expect(200);

    const mine = await c
      .http()
      .get('/api/feedback/mine')
      .set(auth(me))
      .expect(200);
    expect(mine.body).toEqual([
      expect.objectContaining({
        id,
        status: 'ADDRESSED',
        reply: 'Behind the gym.',
      }),
    ]);
    const told = await c
      .http()
      .get('/api/notifications')
      .set(auth(me))
      .expect(200);
    expect((told.body as { rows: unknown[] }).rows).toEqual([
      expect.objectContaining({ type: 'FEEDBACK_CLOSED', subjectId: id }),
    ]);

    const again = await c
      .http()
      .patch(`/api/feedback/${id}`)
      .set(auth(admin))
      .send({ status: 'DECLINED' })
      .expect(409);
    expect(messageOf(again.body)).toBe('This feedback is already closed');
  });

  it('FB-E2 refuses an empty or too long text, an unknown category and a status from the sender', async () => {
    const c = ctx();
    const me = await c.provisionAndLogin(
      'trainee',
      (await c.trainee('Ana')).id,
    );
    const post = (body: object) =>
      c.http().post('/api/feedback').set(auth(me)).send(body).expect(400);

    await post({ category: 'OTHER', message: ' \n ' });
    await post({ category: 'OTHER', message: 'a'.repeat(2001) });
    await post({ category: 'PRAISE', message: 'Nice' });
    await post({ category: 'OTHER', message: 'Hi', status: 'ADDRESSED' });
    const mine = await c
      .http()
      .get('/api/feedback/mine')
      .set(auth(me))
      .expect(200);
    expect(mine.body).toEqual([]);

    await c
      .http()
      .post('/api/feedback')
      .send({ category: 'OTHER', message: 'Hi' })
      .expect(401);
  });
});
