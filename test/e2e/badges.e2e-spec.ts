import { BadgesService } from '../../src/badges/badges.service';
import { setupE2eSuite } from './e2e-app';

type Level = {
  level: number;
  threshold: number;
  material: string;
  earned: { id: string; earnedAt: string; claimedAt: string | null } | null;
  earnedByPercent: number;
};
type Overview = {
  launched: boolean;
  toClaim: number;
  month: { target: number; count: number } | null;
  months: unknown[];
  achievements: {
    name: string;
    measure: string;
    value: number;
    levels: Level[];
  }[];
};

/**
 * BDG-50..: the badges routes over HTTP: a trainee reads and claims their own, staff read a
 * trainee's, nobody else's. The rules are in `src/badges/*.spec.ts` and the integration spec.
 */
describe('Badges (e2e)', () => {
  const ctx = setupE2eSuite();
  const launchDay = process.env.BADGES_LAUNCH_DAY;

  beforeAll(() => {
    // Badges have started (the default launch day is still ahead in real time).
    process.env.BADGES_LAUNCH_DAY = '2026-01-01';
  });
  afterAll(() => {
    if (launchDay === undefined) delete process.env.BADGES_LAUNCH_DAY;
    else process.env.BADGES_LAUNCH_DAY = launchDay;
  });

  it('BDG-50 the trainee reads their badges, with this month’s target, and claims them', async () => {
    const c = ctx();
    const service = c.app.get(BadgesService);
    await service.seedLibrary();
    await service.ensureChallenges();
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

    await c
      .http()
      .post('/api/attendance')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        traineeId: trainee.id,
        trainerId: trainer.id,
        locationId: gym.id,
        trainedAt: new Date(Date.now() - 60_000).toISOString(),
      })
      .expect(201);

    const read = await c
      .http()
      .get('/api/badges/me')
      .set('Authorization', `Bearer ${me}`)
      .expect(200);
    const overview = read.body as Overview;
    expect(overview).toMatchObject({
      launched: true,
      toClaim: 1,
      month: { target: 4, count: 1 },
    });
    expect(overview.achievements.map((a) => a.measure)).toEqual([
      'TRAININGS',
      'WEEK_STREAK',
      'BOOKINGS_KEPT',
      'MONTHLY_WINS',
    ]);
    const grind = overview.achievements[0];
    expect(grind).toMatchObject({ name: 'The Grind', value: 1 });
    expect(grind.levels[0]).toMatchObject({
      level: 1,
      threshold: 1,
      material: 'CHALK',
      earnedByPercent: 50,
    });
    const earnedId = grind.levels[0].earned!.id;

    // Someone else's badge is not found; a bad id is 400.
    await c
      .http()
      .post(`/api/badges/me/${earnedId}/claim`)
      .set('Authorization', `Bearer ${other}`)
      .expect(404);
    await c
      .http()
      .post('/api/badges/me/not-an-id/claim')
      .set('Authorization', `Bearer ${me}`)
      .expect(400);

    const claimed = await c
      .http()
      .post(`/api/badges/me/${earnedId}/claim`)
      .set('Authorization', `Bearer ${me}`)
      .expect(200);
    expect(claimed.body).toMatchObject({ id: earnedId, level: 1 });
    expect((claimed.body as { claimedAt: string }).claimedAt).toEqual(
      expect.any(String),
    );

    const all = await c
      .http()
      .post('/api/badges/me/claim-all')
      .set('Authorization', `Bearer ${me}`)
      .expect(200);
    expect(all.body).toEqual({ claimed: [] });
  });

  it('BDG-51 staff read a trainee’s badges; trainees can’t, and staff have no badges of their own', async () => {
    const c = ctx();
    const trainee = await c.trainee('Ana');
    const admin = await c.loginAsAdmin();
    const coach = await c.provisionAndLogin(
      'trainer',
      (await c.trainer('Coach')).id,
    );
    const me = await c.provisionAndLogin('trainee', trainee.id);

    for (const token of [admin, coach]) {
      const res = await c
        .http()
        .get(`/api/badges/trainees/${trainee.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(res.body).toMatchObject({ toClaim: 0, launched: true });
    }
    await c
      .http()
      .get(`/api/badges/trainees/${trainee.id}`)
      .set('Authorization', `Bearer ${me}`)
      .expect(403);
    await c
      .http()
      .get('/api/badges/me')
      .set('Authorization', `Bearer ${coach}`)
      .expect(403);
    await c
      .http()
      .get('/api/badges/trainees/00000000-0000-4000-8000-000000000000')
      .set('Authorization', `Bearer ${admin}`)
      .expect(404);
  });
});
