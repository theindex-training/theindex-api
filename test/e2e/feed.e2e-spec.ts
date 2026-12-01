import { jwtPayload, setupE2eSuite } from './e2e-app';

type Member = { accountId: string | null; name: string };
type Post = {
  id: string;
  type: string;
  actor: Member | null;
  training: {
    gym: { name: string };
    coach: Member;
    participants: Member[];
    othersCount: number;
    includesMe: boolean;
  } | null;
  can: { hide: boolean; show: boolean; remove: boolean };
};
type Page = { posts: Post[]; nextCursor: string | null };

/**
 * FD-01, FD-02, FD-11, FD-15 over HTTP: staff save attendance for a class that is over, its card
 * reaches the feed, a trainee shares their trainings and is named on it, and an admin removes it.
 * The rules are in `src/feed/feed.service.int-spec.ts`.
 */
describe('Feed (e2e)', () => {
  const ctx = setupE2eSuite();

  it('FD-01 FD-02 FD-11 FD-15 a class reaches the feed, sharing names the trainee, an admin removes it', async () => {
    const c = ctx();
    const [ana, boris, trainer, gym] = await Promise.all([
      c.trainee('Ana'),
      c.trainee('Boris'),
      c.trainer('Coach Ivo'),
      c.location('Lozenets'),
    ]);
    const admin = await c.loginAsAdmin();
    const anaToken = await c.provisionAndLogin('trainee', ana.id);
    const borisToken = await c.provisionAndLogin('trainee', boris.id);
    const get = (path: string, token: string) =>
      c.http().get(path).set('Authorization', `Bearer ${token}`);

    await c
      .http()
      .post('/api/attendance/batch')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        traineeIds: [ana.id, boris.id],
        trainerId: trainer.id,
        locationId: gym.id,
        trainedAt: '2026-11-20T16:30:00.000Z',
      })
      .expect(201);

    // Nobody shares yet: Boris sees himself and one other.
    const before = (await get('/api/feed', borisToken).expect(200))
      .body as Page;
    expect(before.nextCursor).toBeNull();
    expect(before.posts).toHaveLength(1);
    expect(before.posts[0]).toMatchObject({
      type: 'TRAINING',
      actor: null,
      training: {
        gym: { name: 'Lozenets' },
        coach: { name: 'Coach Ivo', accountId: null },
        participants: [{ name: 'Boris' }],
        othersCount: 1,
        includesMe: true,
      },
      can: { hide: true, show: false, remove: false },
    });

    const settings = await get('/api/feed/settings', anaToken).expect(200);
    expect(settings.body).toMatchObject({ member: true, trainings: false });
    await c
      .http()
      .put('/api/feed/settings')
      .set('Authorization', `Bearer ${anaToken}`)
      .send({ trainings: true })
      .expect(200);
    // Unknown fields are refused.
    await c
      .http()
      .put('/api/feed/settings')
      .set('Authorization', `Bearer ${anaToken}`)
      .send({ everything: true })
      .expect(400);

    const after = (await get('/api/feed', borisToken).expect(200)).body as Page;
    const card = after.posts[0];
    expect(card.training!.participants.map((p) => p.name).sort()).toEqual([
      'Ana',
      'Boris',
    ]);
    expect(card.training!.participants).toContainEqual(
      expect.objectContaining({
        name: 'Ana',
        accountId: String(jwtPayload(anaToken).sub),
      }),
    );

    await get(`/api/feed/posts/${card.id}`, anaToken).expect(200);
    await c
      .http()
      .delete(`/api/feed/posts/${card.id}`)
      .set('Authorization', `Bearer ${borisToken}`)
      .expect(403);
    await c
      .http()
      .delete(`/api/feed/posts/${card.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    expect(
      ((await get('/api/feed', anaToken).expect(200)).body as Page).posts,
    ).toEqual([]);
    await get(`/api/feed/posts/${card.id}`, anaToken).expect(404);
    await get('/api/feed?before=nonsense', anaToken).expect(400);
  });
});
