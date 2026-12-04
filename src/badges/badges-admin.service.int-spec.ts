import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { MediaEntity } from '../media/media.entity';
import { MediaKind } from '../media/media-kind';
import { UploadedMediaFile } from '../media/media.service';
import { AchievementMeasure, BadgeKind, BadgeMaterial } from './badge-enums';
import {
  BadgeEntity,
  BadgeLevelEntity,
  TraineeBadgeEntity,
} from './badge.entity';
import {
  AdminAchievementView,
  BadgesAdminService,
} from './badges-admin.service';
import { BadgesService } from './badges.service';
import { MonthlyGoal } from './monthly-goals';

const PUBLIC_URL = 'https://media.example.test';

/** A transparent PNG of the artwork's shape (1000 × 1120). */
async function png(red = 200): Promise<UploadedMediaFile> {
  const buffer = await sharp({
    create: {
      width: 1000,
      height: 1120,
      channels: 4,
      background: { r: red, g: 30, b: 40, alpha: 0.5 },
    },
  })
    .png()
    .toBuffer();
  return { buffer, originalname: 'badge-2027-01.png', size: buffer.length };
}

/**
 * BDG-60..: the admin's badges: achievements and their levels, the months' target rules and the
 * artwork, against the test database and a temporary media folder.
 */
describe('BadgesAdminService (integration)', () => {
  const env = { ...process.env };
  let storageDir: string;
  let privateDir: string;

  beforeAll(() => {
    storageDir = mkdtempSync(join(tmpdir(), 'badges-int-'));
    privateDir = mkdtempSync(join(tmpdir(), 'badges-int-private-'));
    process.env.MEDIA_STORAGE_DIR = storageDir;
    process.env.MEDIA_PUBLIC_URL = PUBLIC_URL;
    process.env.MEDIA_PRIVATE_STORAGE_DIR = privateDir;
  });

  afterAll(() => {
    process.env = env;
    rmSync(storageDir, { recursive: true, force: true });
    rmSync(privateDir, { recursive: true, force: true });
  });

  const fixtures = setupIntegrationSuite();
  const admin = (fx: Fixtures) => fx.moduleRef.get(BadgesAdminService);
  const badges = (fx: Fixtures) => fx.moduleRef.get(BadgesService);

  const levels = (...pairs: [number, BadgeMaterial][]) =>
    pairs.map(([threshold, material]) => ({ threshold, material }));

  it('BDG-60 creates an achievement last in the list, with its levels numbered in order', async () => {
    const fx = fixtures();
    await badges(fx).seedLibrary();
    const created = await admin(fx).createAchievement({
      name: 'Early Bird',
      measure: AchievementMeasure.TRAININGS,
      levels: levels([5, BadgeMaterial.CHALK], [20, BadgeMaterial.IRON]),
    });
    expect(created).toMatchObject({
      name: 'Early Bird',
      measure: AchievementMeasure.TRAININGS,
      isActive: true,
      position: 5,
      imageUrl: null,
      levels: [
        { level: 1, threshold: 5, material: 'CHALK', earnedCount: 0 },
        { level: 2, threshold: 20, material: 'IRON', earnedCount: 0 },
      ],
    });
    const catalogue = await admin(fx).catalogue();
    expect(catalogue.achievements.map((a) => a.name)).toEqual([
      'The Grind',
      'Unbroken',
      'Promise Kept',
      'Month Hunter',
      'Early Bird',
    ]);

    const rejected = await rejectionOf(
      admin(fx).createAchievement({
        name: 'Wrong',
        measure: AchievementMeasure.TRAININGS,
        levels: levels([10, BadgeMaterial.CHALK], [10, BadgeMaterial.ROPE]),
      }),
    );
    expect(rejected).toBeInstanceOf(BadRequestException);
  });

  it('BDG-61 levels change in place; an earned level can’t be dropped, nor an earned achievement deleted', async () => {
    const fx = fixtures();
    const created = await admin(fx).createAchievement({
      name: 'Grind',
      measure: AchievementMeasure.TRAININGS,
      levels: levels(
        [1, BadgeMaterial.CHALK],
        [10, BadgeMaterial.ROPE],
        [25, BadgeMaterial.RUBBER],
      ),
    });
    const [trainee, coach, gym] = await Promise.all([
      fx.trainee('Ana'),
      fx.trainer('Coach'),
      fx.location('Gym'),
    ]);
    freezeTime('2027-01-10T08:00:00Z');
    await fx.attend(trainee.id, coach.id, gym.id, '2027-01-09T17:00:00.000Z');

    const changed = await admin(fx).updateAchievement(created.id, {
      name: 'The Grind',
      levels: levels([1, BadgeMaterial.CHALK], [15, BadgeMaterial.IRON]),
    });
    expect(changed).toMatchObject({
      name: 'The Grind',
      levels: [
        { level: 1, threshold: 1, earnedCount: 1 },
        { level: 2, threshold: 15, material: 'IRON', earnedCount: 0 },
      ],
    });

    const dropEarned = await rejectionOf(
      admin(fx).updateAchievement(created.id, { levels: [] }),
    );
    // An empty list is refused by the DTO over HTTP; the service refuses dropping an earned level.
    expect(dropEarned).toBeInstanceOf(ConflictException);

    const deleteEarned = await rejectionOf(
      admin(fx).deleteAchievement(created.id),
    );
    expect(deleteEarned).toBeInstanceOf(ConflictException);

    await admin(fx).updateAchievement(created.id, { isActive: false });
    const unused = await admin(fx).createAchievement({
      name: 'Unused',
      measure: AchievementMeasure.WEEK_STREAK,
      levels: levels([2, BadgeMaterial.CHALK]),
    });
    expect(await admin(fx).deleteAchievement(unused.id)).toEqual({
      deleted: true,
    });
    expect(
      await fx.ds.getRepository(BadgeEntity).countBy({ id: unused.id }),
    ).toBe(0);
  });

  it('BDG-62 a month’s rule changes only before it starts; floor above ceiling is refused', async () => {
    const fx = fixtures();
    freezeTime('2027-01-15T08:00:00Z');
    await badges(fx).ensureChallenges(new Date());
    const { months } = await admin(fx).catalogue(new Date());
    expect(months).toHaveLength(12);
    const january = months.find((m) => m.month === 1)!;
    const february = months.find((m) => m.month === 2)!;
    expect(january).toMatchObject({ year: 2027, month: 1, started: true });
    expect(february).toMatchObject({ year: 2027, month: 2, started: false });

    const updated = await admin(fx).updateMonth(
      february.id,
      { targetFloor: 6, targetCeiling: 12 },
      new Date(),
    );
    expect(updated).toMatchObject({
      targetFloor: 6,
      targetStep: 2,
      targetCeiling: 12,
    });

    expect(
      await rejectionOf(
        admin(fx).updateMonth(january.id, { targetStep: 3 }, new Date()),
      ),
    ).toBeInstanceOf(ConflictException);
    // Switching a started month off is allowed (and its rule as it is).
    expect(
      await admin(fx).updateMonth(
        january.id,
        { isActive: false, targetStep: 2 },
        new Date(),
      ),
    ).toMatchObject({ isActive: false });
    expect(
      await rejectionOf(
        admin(fx).updateMonth(february.id, { targetFloor: 13 }, new Date()),
      ),
    ).toBeInstanceOf(BadRequestException);
    expect(
      await rejectionOf(
        admin(fx).updateMonth(
          '00000000-0000-4000-8000-000000000000',
          {},
          new Date(),
        ),
      ),
    ).toBeInstanceOf(NotFoundException);
  });

  it('BDG-63 artwork: a month’s and a level’s, as WebPs, replaced and removed with their files; the trainee sees it', async () => {
    const fx = fixtures();
    freezeTime('2027-01-15T08:00:00Z');
    await badges(fx).seedLibrary();
    await badges(fx).ensureChallenges(new Date());
    const catalogue = await admin(fx).catalogue(new Date());
    const january = catalogue.months.find((m) => m.month === 1)!;
    const grind = catalogue.achievements[0];

    const month = await admin(fx).setImage(january.id, null, await png(), null);
    expect(month.imageUrl).toMatch(
      new RegExp(`^${PUBLIC_URL}/badge-images/[0-9a-f-]+/w512\\.webp$`),
    );
    const stored = await fx.ds
      .getRepository(MediaEntity)
      .findOneByOrFail({ kind: MediaKind.BADGE_IMAGE });
    expect(stored).toMatchObject({ width: 512, height: 573 });
    expect(stored.variants!.map((v) => v.width)).toEqual([256, 512]);
    const meta = await sharp(join(storageDir, stored.masterPath)).metadata();
    expect(meta).toMatchObject({ format: 'webp', hasAlpha: true });

    const level = (await admin(fx).setImage(
      grind.id,
      2,
      await png(),
      null,
    )) as AdminAchievementView;
    expect(level.levels[1].imageUrl).toMatch(/w512\.webp$/);
    expect(level.levels[0].imageUrl).toBeNull();

    // Replacing removes the old picture and its files.
    await admin(fx).setImage(january.id, null, await png(), null);
    expect(existsSync(join(storageDir, stored.masterPath))).toBe(false);
    expect(
      await fx.ds.getRepository(MediaEntity).countBy({ id: stored.id }),
    ).toBe(0);

    // The trainee's page shows the artwork: the month's, and a level's own.
    const trainee = await fx.trainee('Ana');
    await badges(fx).refreshTrainee(trainee.id, new Date());
    const overview = await badges(fx).overview(trainee.id, new Date());
    expect(overview.month!.imageUrl).toMatch(/w512\.webp$/);
    const grindView = overview.achievements.find(
      (a) => a.badgeId === grind.id,
    )!;
    expect(grindView.levels[1].imageUrl).toBe(level.levels[1].imageUrl);
    expect(grindView.levels[0].imageUrl).toBeNull();

    const removed = (await admin(fx).removeImage(
      grind.id,
      2,
    )) as AdminAchievementView;
    expect(removed.levels[1].imageUrl).toBeNull();
    expect(
      (
        await fx.ds
          .getRepository(BadgeLevelEntity)
          .findOneByOrFail({ badgeId: grind.id, level: 2 })
      ).imageMediaId,
    ).toBeNull();

    expect(
      await rejectionOf(admin(fx).setImage(january.id, 1, await png(), null)),
    ).toBeInstanceOf(BadRequestException);
    expect(
      await rejectionOf(admin(fx).setImage(grind.id, 99, await png(), null)),
    ).toBeInstanceOf(NotFoundException);
    const notImage = {
      buffer: Buffer.from('not an image'),
      originalname: 'x.png',
      size: 12,
    };
    expect(
      await rejectionOf(admin(fx).setImage(grind.id, null, notImage, null)),
    ).toBeInstanceOf(BadRequestException);
    expect(
      await fx.ds.getRepository(BadgeEntity).countBy({
        kind: BadgeKind.MONTHLY,
      }),
    ).toBe(12);
  });

  it('BDG-64 a month’s goal: switching fills its defaults, numbers can be set, all fixed once it starts', async () => {
    const fx = fixtures();
    freezeTime('2027-01-15T08:00:00Z');
    await badges(fx).ensureChallenges(new Date());
    const { months } = await admin(fx).catalogue(new Date());
    const january = months.find((m) => m.month === 1)!;
    const march = months.find((m) => m.month === 3)!;
    expect(march).toMatchObject({
      goal: MonthlyGoal.TRAININGS,
      weeks: 4,
      targetPercent: 80,
      weeklyTrainings: 2,
      weeksOff: 1,
    });

    const share = await admin(fx).updateMonth(
      march.id,
      { goal: MonthlyGoal.BOOKED_SHARE },
      new Date(),
    );
    expect(share).toMatchObject({
      goal: MonthlyGoal.BOOKED_SHARE,
      targetPercent: 80,
      targetFloor: 4,
    });
    const steady = await admin(fx).updateMonth(
      march.id,
      { goal: MonthlyGoal.STEADY_WEEKS, weeklyTrainings: 3, weeksOff: 0 },
      new Date(),
    );
    expect(steady).toMatchObject({
      goal: MonthlyGoal.STEADY_WEEKS,
      weeklyTrainings: 3,
      weeksOff: 0,
    });
    // A floor above the ceiling only matters for a personal goal.
    await admin(fx).updateMonth(
      march.id,
      { targetFloor: 20, targetCeiling: 10 },
      new Date(),
    );
    expect(
      await rejectionOf(
        admin(fx).updateMonth(
          march.id,
          { goal: MonthlyGoal.BOOKINGS_KEPT },
          new Date(),
        ),
      ),
    ).toBeInstanceOf(BadRequestException);

    expect(
      await rejectionOf(
        admin(fx).updateMonth(
          january.id,
          { goal: MonthlyGoal.BOOKINGS_KEPT },
          new Date(),
        ),
      ),
    ).toBeInstanceOf(ConflictException);
  });

  it('BDG-65 the year’s Grand Slam: listed with its months, renamed, switched off, given its artwork', async () => {
    const fx = fixtures();
    freezeTime('2027-01-15T08:00:00Z');
    await badges(fx).ensureChallenges(new Date());
    const { years } = await admin(fx).catalogue(new Date());
    expect(years).toEqual([
      expect.objectContaining({
        year: 2027,
        name: 'Grand Slam 2027',
        isActive: true,
        months: 12,
        earnedCount: 0,
        imageUrl: null,
      }),
    ]);
    const renamed = await admin(fx).updateYear(years[0].id, {
      name: 'The Perfect Year',
      isActive: false,
    });
    expect(renamed).toMatchObject({
      name: 'The Perfect Year',
      isActive: false,
    });
    const withArt = await admin(fx).setImage(
      years[0].id,
      null,
      await png(),
      null,
    );
    expect(withArt.imageUrl).toMatch(/badge-images\/.+\/w512\.webp$/);
    expect(
      await rejectionOf(
        admin(fx).updateYear('00000000-0000-4000-8000-000000000000', {}),
      ),
    ).toBeInstanceOf(NotFoundException);
  });
  it('BDG-66 a trainee’s own badge artwork for sharing: a level’s own, else its achievement’s; a month’s; 404 without one or for another’s', async () => {
    const fx = fixtures();
    freezeTime('2027-01-15T08:00:00Z');
    await badges(fx).seedLibrary();
    await badges(fx).ensureChallenges(new Date());
    const catalogue = await admin(fx).catalogue(new Date());
    const january = catalogue.months.find((m) => m.month === 1)!;
    const grind = catalogue.achievements[0];
    // Three different pictures, so each fallback can be told apart.
    await admin(fx).setImage(january.id, null, await png(20), null);
    await admin(fx).setImage(grind.id, null, await png(110), null);
    await admin(fx).setImage(grind.id, 2, await png(230), null);
    const media = fx.ds.getRepository(MediaEntity);
    const ownOf = async (badgeId: string, level: number | null) => {
      if (level === null) {
        return (
          await fx.ds
            .getRepository(BadgeEntity)
            .findOneByOrFail({ id: badgeId })
        ).imageMediaId!;
      }
      return (
        await fx.ds
          .getRepository(BadgeLevelEntity)
          .findOneByOrFail({ badgeId, level })
      ).imageMediaId!;
    };

    const ana = await fx.trainee('Ana');
    const bob = await fx.trainee('Bob');
    const earned = fx.ds.getRepository(TraineeBadgeEntity);
    const earn = (traineeId: string, badgeId: string, level: number) =>
      earned.save(
        earned.create({
          traineeId,
          badgeId,
          level,
          earnedAt: new Date(),
          claimedAt: new Date(),
        }),
      );
    const level1 = await earn(ana.id, grind.id, 1);
    const level2 = await earn(ana.id, grind.id, 2);
    const month = await earn(ana.id, january.id, 1);

    const read = async (id: string, traineeId = ana.id) => {
      const image = await badges(fx).artwork(traineeId, id);
      const chunks: Buffer[] = [];
      for await (const chunk of image.stream) chunks.push(chunk as Buffer);
      const data = Buffer.concat(chunks);
      expect(image.contentType).toBe('image/webp');
      expect(image.size).toBe(data.length);
      return data;
    };
    const file = async (mediaId: string) => {
      const row = await media.findOneByOrFail({ id: mediaId });
      return sharp(join(storageDir, row.masterPath)).toBuffer();
    };
    const same = async (data: Buffer, mediaId: string) =>
      expect(await sharp(data).toBuffer()).toEqual(await file(mediaId));

    // Level 2 has its own; level 1 falls back to the achievement's; the month has its own.
    await same(await read(level2.id), await ownOf(grind.id, 2));
    await same(await read(level1.id), await ownOf(grind.id, null));
    await same(await read(month.id), await ownOf(january.id, null));
    expect(await sharp(await read(month.id)).metadata()).toMatchObject({
      format: 'webp',
      width: 512,
      hasAlpha: true,
    });

    // Someone else's badge, or an unknown one, is 404.
    expect(
      await rejectionOf(badges(fx).artwork(bob.id, level2.id)),
    ).toBeInstanceOf(NotFoundException);
    expect(
      await rejectionOf(
        badges(fx).artwork(ana.id, '00000000-0000-4000-8000-000000000000'),
      ),
    ).toBeInstanceOf(NotFoundException);

    // Without artwork (the app draws it): 404.
    await admin(fx).removeImage(grind.id, null);
    const noArt = await rejectionOf(badges(fx).artwork(ana.id, level1.id));
    expect(noArt).toBeInstanceOf(NotFoundException);
    expect(noArt.message).toBe('This badge has no artwork');
  });

  it('BDG-67 a special badge’s artwork is shared only from the launch day, as the trainee sees it', async () => {
    const fx = fixtures();
    freezeTime('2026-12-20T08:00:00Z');
    const special = await fx.ds.getRepository(BadgeEntity).save(
      fx.ds.getRepository(BadgeEntity).create({
        kind: BadgeKind.SPECIAL,
        name: 'Power for Two',
        description: 'Trained with a partner all year.',
      }),
    );
    await admin(fx).setImage(special.id, null, await png(), null);
    const ana = await fx.trainee('Ana');
    const row = await fx.ds.getRepository(TraineeBadgeEntity).save(
      fx.ds.getRepository(TraineeBadgeEntity).create({
        traineeId: ana.id,
        badgeId: special.id,
        level: 1,
        earnedAt: new Date(),
        claimedAt: null,
      }),
    );
    expect(
      await rejectionOf(badges(fx).artwork(ana.id, row.id)),
    ).toBeInstanceOf(NotFoundException);
    const image = await badges(fx).artwork(
      ana.id,
      row.id,
      new Date('2027-01-01T08:00:00Z'),
    );
    image.stream.destroy();
    expect(image.contentType).toBe('image/webp');
  });
});
