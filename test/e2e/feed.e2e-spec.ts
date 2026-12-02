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
    expect(settings.body).toMatchObject({ member: true, trainings: 'NOBODY' });
    await c
      .http()
      .put('/api/feed/settings')
      .set('Authorization', `Bearer ${anaToken}`)
      .send({ trainings: 'EVERYONE' })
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

  it('FD-20 FD-23 FD-27 FD-28 members react, comment and report over HTTP; a member page', async () => {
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
    const as = (token: string) => ({
      get: (path: string) =>
        c.http().get(path).set('Authorization', `Bearer ${token}`),
      post: (path: string, body: object = {}) =>
        c.http().post(path).set('Authorization', `Bearer ${token}`).send(body),
      put: (path: string, body: object) =>
        c.http().put(path).set('Authorization', `Bearer ${token}`).send(body),
    });

    await as(admin)
      .post('/api/attendance', {
        traineeId: ana.id,
        trainerId: trainer.id,
        locationId: gym.id,
        trainedAt: '2026-11-20T16:30:00.000Z',
      })
      .expect(201);
    const [card] = (
      (await as(borisToken).get('/api/feed').expect(200)).body as Page
    ).posts;

    const reacted = await as(borisToken)
      .put(`/api/feed/posts/${card.id}/reaction`, { type: 'FIRE' })
      .expect(200);
    expect(reacted.body).toMatchObject({ total: 1, mine: 'FIRE' });
    await as(borisToken)
      .put(`/api/feed/posts/${card.id}/reaction`, { type: 'BOO' })
      .expect(400);

    const comment = await as(borisToken)
      .post(`/api/feed/posts/${card.id}/comments`, { body: 'Strong work' })
      .expect(201);
    await as(anaToken)
      .post(`/api/feed/posts/${card.id}/comments`, {
        body: 'Thanks!',
        parentId: (comment.body as { id: string }).id,
      })
      .expect(201);
    await as(anaToken)
      .post(`/api/feed/posts/${card.id}/comments`, { body: '  ' })
      .expect(400);
    const thread = await as(anaToken)
      .get(`/api/feed/posts/${card.id}/comments`)
      .expect(200);
    expect(thread.body).toMatchObject([
      {
        body: 'Strong work',
        author: { name: 'Boris' },
        replies: [{ body: 'Thanks!', author: { name: 'Ana' } }],
      },
    ]);

    await as(anaToken)
      .post(`/api/feed/comments/${(comment.body as { id: string }).id}/report`)
      .expect(200);
    const post = await as(admin).get(`/api/feed/posts/${card.id}`).expect(200);
    expect(post.body).toMatchObject({ reportCount: 1, commentCount: 2 });
    await as(admin)
      .post('/api/feed/reports/dismiss', { postId: card.id })
      .expect(200);

    const page = await as(anaToken)
      .get(`/api/members/${String(jwtPayload(borisToken).sub)}`)
      .expect(200);
    expect(page.body).toMatchObject({
      member: { name: 'Boris' },
      isMe: false,
      trainings: null,
    });
    await as(anaToken)
      .get(`/api/feed?member=${String(jwtPayload(anaToken).sub)}`)
      .expect(200);
  });

  it('FR-01 FR-04 FR-05 FR-08 friends over HTTP: ask, accept, share with friends, block', async () => {
    const c = ctx();
    const [ana, boris] = await Promise.all([
      c.trainee('Ana'),
      c.trainee('Boris'),
    ]);
    const admin = await c.loginAsAdmin();
    const anaToken = await c.provisionAndLogin('trainee', ana.id);
    const borisToken = await c.provisionAndLogin('trainee', boris.id);
    const anaId = String(jwtPayload(anaToken).sub);
    const borisId = String(jwtPayload(borisToken).sub);
    const as = (token: string) => ({
      get: (path: string) =>
        c.http().get(path).set('Authorization', `Bearer ${token}`),
      post: (path: string, body: object = {}) =>
        c.http().post(path).set('Authorization', `Bearer ${token}`).send(body),
      put: (path: string, body: object = {}) =>
        c.http().put(path).set('Authorization', `Bearer ${token}`).send(body),
      delete: (path: string) =>
        c.http().delete(path).set('Authorization', `Bearer ${token}`),
    });

    // An admin without a profile has no friends.
    await as(admin).get('/api/friends').expect(403);
    await as(anaToken)
      .post('/api/friends/requests', { accountId: 'x' })
      .expect(400);
    await as(anaToken)
      .put('/api/feed/settings', { joined: 'SOME' })
      .expect(400);

    await as(anaToken)
      .put('/api/feed/settings', { records: 'FRIENDS', joined: 'FRIENDS' })
      .expect(200);
    const directory = await as(borisToken)
      .get('/api/friends/directory?q=an')
      .expect(200);
    expect(directory.body).toMatchObject({
      total: 1,
      rows: [{ member: { name: 'Ana', accountId: anaId }, relation: 'NONE' }],
    });

    const asked = await as(borisToken)
      .post('/api/friends/requests', { accountId: anaId })
      .expect(200);
    expect(asked.body).toEqual({ relation: 'REQUEST_SENT' });
    expect(
      (await as(anaToken).get('/api/friends/requests/count').expect(200)).body,
    ).toEqual({ incoming: 1 });
    await as(anaToken)
      .post(`/api/friends/requests/${borisId}/accept`)
      .expect(200);
    const overview = await as(borisToken).get('/api/friends').expect(200);
    expect(overview.body).toMatchObject({
      friends: [{ member: { name: 'Ana' } }],
      incoming: [],
      outgoing: [],
    });
    const page = await as(borisToken).get(`/api/members/${anaId}`).expect(200);
    expect(page.body).toMatchObject({
      relation: 'FRIENDS',
      shares: { records: 'FRIENDS' },
      personalBests: [],
    });
    await as(borisToken).get('/api/feed?tab=friends').expect(200);
    await as(borisToken)
      .get('/api/feed/new-count?after=x&tab=friends')
      .expect(400);

    await as(anaToken).put(`/api/friends/blocks/${borisId}`).expect(200);
    await as(borisToken).get(`/api/members/${anaId}`).expect(404);
    expect(
      (await as(anaToken).get('/api/friends/blocks').expect(200)).body,
    ).toMatchObject([{ member: { name: 'Boris' } }]);
    await as(anaToken).delete(`/api/friends/blocks/${borisId}`).expect(200);
    await as(borisToken).delete(`/api/friends/${anaId}`).expect(404);
  });
});
