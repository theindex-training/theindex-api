import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { BadgesService } from '../../src/badges/badges.service';
import { setupE2eSuite } from './e2e-app';

const storageDir = mkdtempSync(join(tmpdir(), 'badges-e2e-'));
process.env.MEDIA_STORAGE_DIR = storageDir;
process.env.MEDIA_PUBLIC_URL = 'https://media.e2e.test';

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
    rmSync(storageDir, { recursive: true, force: true });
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

  it('BDG-52 the admin manages the achievements and the months; trainers and trainees can’t', async () => {
    const c = ctx();
    const service = c.app.get(BadgesService);
    await service.ensureChallenges();
    const admin = await c.loginAsAdmin();
    const coach = await c.provisionAndLogin(
      'trainer',
      (await c.trainer('Coach')).id,
    );

    const created = await c
      .http()
      .post('/api/badges/achievements')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        name: '  Early Bird ',
        measure: 'TRAININGS',
        levels: [
          { threshold: 5, material: 'CHALK' },
          { threshold: 20, material: 'IRON' },
        ],
      })
      .expect(201);
    const body = created.body as {
      id: string;
      name: string;
      levels: unknown[];
    };
    expect(body).toMatchObject({ name: 'Early Bird', isActive: true });
    expect(body.levels).toHaveLength(2);

    // Unknown fields, a material that isn't one, no levels: 400.
    for (const bad of [
      {
        name: 'X',
        measure: 'TRAININGS',
        levels: [{ threshold: 1, material: 'CHALK' }],
        kind: 'MONTHLY',
      },
      {
        name: 'X',
        measure: 'TRAININGS',
        levels: [{ threshold: 1, material: 'WOOD' }],
      },
      { name: 'X', measure: 'TRAININGS', levels: [] },
      {
        name: 'X',
        measure: 'SNATCH_KG',
        levels: [{ threshold: 1, material: 'CHALK' }],
      },
    ]) {
      await c
        .http()
        .post('/api/badges/achievements')
        .set('Authorization', `Bearer ${admin}`)
        .send(bad)
        .expect(400);
    }

    const catalogue = await c
      .http()
      .get('/api/badges')
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    const months = (
      catalogue.body as { months: { id: string; started: boolean }[] }
    ).months;
    expect(months.length).toBeGreaterThan(0);
    const next = months.find((m) => !m.started)!;
    await c
      .http()
      .patch(`/api/badges/months/${next.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ targetCeiling: 12 })
      .expect(200);
    const goal = await c
      .http()
      .patch(`/api/badges/months/${next.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ goal: 'STEADY_WEEKS', weeklyTrainings: 2 })
      .expect(200);
    expect(goal.body).toMatchObject({ goal: 'STEADY_WEEKS', weeksOff: 1 });
    // An unknown goal, a share over 100: 400.
    for (const bad of [{ goal: 'BENCHMARK' }, { targetPercent: 101 }]) {
      await c
        .http()
        .patch(`/api/badges/months/${next.id}`)
        .set('Authorization', `Bearer ${admin}`)
        .send(bad)
        .expect(400);
    }
    const years = (catalogue.body as { years: { id: string; name: string }[] })
      .years;
    const renamed = await c
      .http()
      .patch(`/api/badges/years/${years[0].id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ name: ' Grand Slam ' })
      .expect(200);
    expect(renamed.body).toMatchObject({ name: 'Grand Slam' });
    await c
      .http()
      .patch(`/api/badges/years/${years[0].id}`)
      .set('Authorization', `Bearer ${coach}`)
      .send({ isActive: false })
      .expect(403);
    await c
      .http()
      .patch(`/api/badges/achievements/${body.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ isActive: false })
      .expect(200);
    await c
      .http()
      .delete(`/api/badges/achievements/${body.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);

    await c
      .http()
      .get('/api/badges')
      .set('Authorization', `Bearer ${coach}`)
      .expect(403);
    await c
      .http()
      .post('/api/badges/achievements')
      .set('Authorization', `Bearer ${coach}`)
      .send({})
      .expect(403);
  });

  it('BDG-53 the admin creates and awards a special badge; trainers never see it; the trainee claims and shares it', async () => {
    const c = ctx();
    const admin = await c.loginAsAdmin();
    const [maria, ana, iva] = await Promise.all([
      c.trainee('Maria'),
      c.trainee('Ana'),
      c.trainer('Coach Iva'),
    ]);
    const mariaToken = await c.provisionAndLogin('trainee', maria.id);
    const coach = await c.provisionAndLogin('trainer', iva.id);
    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

    const created = await c
      .http()
      .post('/api/badges/special')
      .set(auth(admin))
      .send({
        name: '  Power for Two ',
        description: ' Strong for two.\r\nTo the very end. ',
      })
      .expect(201);
    const badge = created.body as { id: string };
    expect(created.body).toMatchObject({
      name: 'Power for Two',
      description: 'Strong for two.\nTo the very end.',
      isActive: true,
      awardedCount: 0,
      awards: [],
    });
    // No description, an unknown field, a name over 60: 400.
    for (const bad of [
      { name: 'X', description: '  ' },
      { name: 'X', description: 'Y', kind: 'SPECIAL' },
      { name: 'X'.repeat(61), description: 'Y' },
    ]) {
      await c
        .http()
        .post('/api/badges/special')
        .set(auth(admin))
        .send(bad)
        .expect(400);
    }
    await c
      .http()
      .post('/api/badges/special')
      .set(auth(coach))
      .send({ name: 'X', description: 'Y' })
      .expect(403);

    const awarded = await c
      .http()
      .post(`/api/badges/special/${badge.id}/awards`)
      .set(auth(admin))
      .send({ traineeId: maria.id, note: ' Proud of you! ' })
      .expect(201);
    const award = awarded.body as { id: string };
    expect(awarded.body).toMatchObject({
      trainee: { id: maria.id, name: 'Maria' },
      note: 'Proud of you!',
      claimedAt: null,
    });
    await c
      .http()
      .post(`/api/badges/special/${badge.id}/awards`)
      .set(auth(admin))
      .send({ traineeId: maria.id })
      .expect(409);
    await c
      .http()
      .post(`/api/badges/special/${badge.id}/awards`)
      .set(auth(admin))
      .send({ traineeId: 'not-an-id' })
      .expect(400);
    await c
      .http()
      .post(`/api/badges/special/${badge.id}/awards`)
      .set(auth(admin))
      .send({ traineeId: ana.id, note: 'x'.repeat(301) })
      .expect(400);
    await c
      .http()
      .post(`/api/badges/special/${badge.id}/awards`)
      .set(auth(coach))
      .send({ traineeId: ana.id })
      .expect(403);

    // The catalogue lists it for the admin; trainers don't see it on the trainee's badges.
    const catalogue = await c
      .http()
      .get('/api/badges')
      .set(auth(admin))
      .expect(200);
    expect((catalogue.body as { special: { name: string }[] }).special).toEqual(
      [expect.objectContaining({ name: 'Power for Two' })],
    );
    const asAdmin = await c
      .http()
      .get(`/api/badges/trainees/${maria.id}`)
      .set(auth(admin))
      .expect(200);
    expect(asAdmin.body).toMatchObject({
      toClaim: 1,
      special: [{ id: award.id, name: 'Power for Two' }],
    });
    const asCoach = await c
      .http()
      .get(`/api/badges/trainees/${maria.id}`)
      .set(auth(coach))
      .expect(200);
    expect(asCoach.body).toMatchObject({ toClaim: 0, special: [] });

    // The trainee sees it, claims it and shares it once she shares her badges.
    const mine = await c
      .http()
      .get('/api/badges/me')
      .set(auth(mariaToken))
      .expect(200);
    expect(mine.body).toMatchObject({
      special: [
        {
          id: award.id,
          description: 'Strong for two.\nTo the very end.',
          note: 'Proud of you!',
        },
      ],
    });
    await c
      .http()
      .post(`/api/badges/me/${award.id}/share`)
      .set(auth(mariaToken))
      .expect(409);
    await c
      .http()
      .post(`/api/badges/me/${award.id}/claim`)
      .set(auth(mariaToken))
      .expect(200);
    const refused = await c
      .http()
      .post(`/api/badges/me/${award.id}/share`)
      .set(auth(mariaToken))
      .expect(409);
    expect(refused.body).toMatchObject({ error: 'BADGES_NOT_SHARED' });
    await c
      .http()
      .put('/api/feed/settings')
      .set(auth(mariaToken))
      .send({ badges: 'FRIENDS' })
      .expect(200);
    const shared = await c
      .http()
      .post(`/api/badges/me/${award.id}/share`)
      .set(auth(mariaToken))
      .expect(200);
    expect((shared.body as { sharedAt: string | null }).sharedAt).toEqual(
      expect.any(String),
    );

    // A claimed award stays; an unclaimed one can be taken back; an awarded badge can't go.
    await c
      .http()
      .delete(`/api/badges/awards/${award.id}`)
      .set(auth(admin))
      .expect(409);
    const anas = await c
      .http()
      .post(`/api/badges/special/${badge.id}/awards`)
      .set(auth(admin))
      .send({ traineeId: ana.id })
      .expect(201);
    await c
      .http()
      .delete(`/api/badges/awards/${(anas.body as { id: string }).id}`)
      .set(auth(admin))
      .expect(200);
    await c
      .http()
      .delete(`/api/badges/special/${badge.id}`)
      .set(auth(admin))
      .expect(409);
    const details = await c
      .http()
      .get(`/api/badges/special/${badge.id}`)
      .set(auth(admin))
      .expect(200);
    expect(details.body).toMatchObject({
      awardedCount: 1,
      awards: [{ id: award.id, trainee: { name: 'Maria' } }],
    });
  });
  it('BDG-54 a trainee gets their own badge’s artwork from the API’s address, to share it; nobody else does', async () => {
    const c = ctx();
    const admin = await c.loginAsAdmin();
    const [maria, ana, iva] = await Promise.all([
      c.trainee('Maria'),
      c.trainee('Ana'),
      c.trainer('Coach Iva'),
    ]);
    const mariaToken = await c.provisionAndLogin('trainee', maria.id);
    const anaToken = await c.provisionAndLogin('trainee', ana.id);
    const coach = await c.provisionAndLogin('trainer', iva.id);
    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

    const badge = (
      await c
        .http()
        .post('/api/badges/special')
        .set(auth(admin))
        .send({ name: 'Power for Two', description: 'Strong for two.' })
        .expect(201)
    ).body as { id: string };
    const award = (
      await c
        .http()
        .post(`/api/badges/special/${badge.id}/awards`)
        .set(auth(admin))
        .send({ traineeId: maria.id })
        .expect(201)
    ).body as { id: string };
    const path = `/api/badges/me/${award.id}/image`;

    // No artwork yet: the app draws the badge.
    const none = await c.http().get(path).set(auth(mariaToken)).expect(404);
    expect(none.body).toMatchObject({ message: 'This badge has no artwork' });

    const picture = await sharp({
      create: {
        width: 1000,
        height: 1120,
        channels: 4,
        background: { r: 200, g: 30, b: 40, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer();
    await c
      .http()
      .put(`/api/badges/${badge.id}/image`)
      .set(auth(admin))
      .attach('file', picture, 'badge.png')
      .expect(200);

    const res = await c
      .http()
      .get(path)
      .set(auth(mariaToken))
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(await sharp(res.body as Buffer).metadata()).toMatchObject({
      format: 'webp',
      width: 512,
      hasAlpha: true,
    });

    // Another trainee's badge is 404; staff have no badges of their own (403); a bad id is 400.
    await c.http().get(path).set(auth(anaToken)).expect(404);
    await c.http().get(path).set(auth(coach)).expect(403);
    await c.http().get(path).set(auth(admin)).expect(403);
    await c
      .http()
      .get('/api/badges/me/not-an-id/image')
      .set(auth(mariaToken))
      .expect(400);
  });
});
