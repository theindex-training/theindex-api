import { randomUUID } from 'crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import sharp from 'sharp';
import { DeepPartial } from 'typeorm';
import { authImports } from '../../test/int/auth-setup';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AchievementMeasure, BadgeKind } from '../badges/badge-enums';
import { BadgeEntity, TraineeBadgeEntity } from '../badges/badge.entity';
import { BadgesService } from '../badges/badges.service';
import {
  BenchmarkEntity,
  BenchmarkResultEntity,
} from '../benchmarks/benchmark.entity';
import { requesterOf } from '../benchmarks/benchmark-owner';
import { BenchmarkResultsService } from '../benchmarks/benchmark-results.service';
import { BenchmarksModule } from '../benchmarks/benchmarks.module';
import { BenchmarkKind } from '../benchmarks/enums/benchmark-kind.enum';
import { BenchmarkScoreType } from '../benchmarks/enums/benchmark-score-type.enum';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { FeedPostEntity } from '../feed/feed.entity';
import { FeedPostType } from '../feed/feed-post-type.enum';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { GymSubscriptionEntity } from '../gym-subscriptions/gym-subscription.entity';
import { NotificationEntity } from '../notifications/notification.entity';
import { NotificationType } from '../notifications/notification-type.enum';
import {
  PhotoOwner,
  ProfilePhotosService,
} from '../profile-photos/profile-photos.service';
import { ScheduleWeekStatus } from '../schedules/enums/schedule-week-status.enum';
import {
  ScheduleBookingEntity,
  ScheduleSlotEntity,
  ScheduleWeekEntity,
} from '../schedules/schedule.entity';
import { SchedulesModule } from '../schedules/schedules.module';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import { AccountAdminService } from './account-admin.service';
import { AccountEntity } from './account.entity';
import { AccountsService } from './accounts.service';

/** When the wrong connection is made, and what follows (badges haven't started yet). */
const LINKED = '2026-12-01T10:00:00Z';
const LATER = '2026-12-02T10:00:00Z';
const BEFORE = new Date('2026-11-20T10:00:00Z');

/**
 * ACC-27..30: correcting an account that was connected to the wrong profile: what is kept for it,
 * moving the account to another profile, and disconnecting it.
 */
describe('Correcting a wrong connection (integration)', () => {
  const env = { ...process.env };
  let publicDir: string;
  let privateDir: string;

  beforeAll(() => {
    publicDir = mkdtempSync(join(tmpdir(), 'correction-int-'));
    privateDir = mkdtempSync(join(tmpdir(), 'correction-int-private-'));
    process.env.MEDIA_STORAGE_DIR = publicDir;
    process.env.MEDIA_PUBLIC_URL = 'https://media.example.test';
    process.env.MEDIA_PRIVATE_STORAGE_DIR = privateDir;
  });

  afterAll(() => {
    process.env = env;
    rmSync(publicDir, { recursive: true, force: true });
    rmSync(privateDir, { recursive: true, force: true });
  });

  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), BenchmarksModule, SchedulesModule],
  });

  beforeEach(() => {
    freezeTime(LINKED);
    for (const id of photoFolders()) {
      rmSync(join(publicDir, 'profile-photos', id), { recursive: true });
    }
  });

  const admin = (fx: Fixtures) => fx.moduleRef.get(AccountAdminService);
  const photos = (fx: Fixtures) => fx.moduleRef.get(ProfilePhotosService);
  const accountRow = (fx: Fixtures, id: string) =>
    fx.ds.getRepository(AccountEntity).findOneByOrFail({ id });
  const traineeRow = (fx: Fixtures, id: string) =>
    fx.ds.getRepository(TraineeProfileEntity).findOneByOrFail({ id });
  const trainerRow = (fx: Fixtures, id: string) =>
    fx.ds.getRepository(TrainerProfileEntity).findOneByOrFail({ id });
  const resultRows = (fx: Fixtures) =>
    fx.ds.getRepository(BenchmarkResultEntity).find();
  const posts = (fx: Fixtures, type: FeedPostType) =>
    fx.ds.getRepository(FeedPostEntity).find({ where: { type } });

  let seq = 0;
  /** A self-registered account, waiting to be connected. */
  function waiting(fx: Fixtures, extra: DeepPartial<AccountEntity> = {}) {
    seq += 1;
    return fx.ds.getRepository(AccountEntity).save({
      email: `person-${seq}@example.com`,
      passwordHash: null,
      role: AccountRole.TRAINEE,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: BEFORE,
      ...extra,
    });
  }

  /** Georgi's profile, with everything the wrong connection overwrites. */
  async function georgi(fx: Fixtures) {
    const [gym, card] = await Promise.all([
      fx.location('Center'),
      fx.gymSubscription('MultiSport'),
    ]);
    const profile = await fx.trainee('Georgi Ivanov', {
      nickname: 'Gosho',
      phone: '0899 000 111',
      gymSubscriptionId: card.id,
      preferredGymId: gym.id,
      instagram: '@gosho',
    });
    const details = {
      name: 'Georgi Ivanov',
      nickname: 'Gosho',
      phone: '0899 000 111',
      gymSubscriptionId: card.id,
      homeGymId: gym.id,
      instagram: '@gosho',
      facebook: null,
      tiktok: null,
    };
    return { profile, details, gym, card };
  }

  /** What the admin sent for Ivan. */
  const IVAN = {
    name: 'Ivan Petrov',
    nickname: null,
    phone: '0888 123 456',
    gymSubscriptionId: null,
    homeGymId: null,
    instagram: '@ivan',
    facebook: null,
    tiktok: null,
  };

  /** Ivan's account, connected to Georgi's profile by mistake. */
  async function wronglyLinked(fx: Fixtures) {
    const wrong = await georgi(fx);
    const account = await waiting(fx);
    await admin(fx).link(account.id, {
      profileType: 'trainee',
      profileId: wrong.profile.id,
      ...IVAN,
    });
    return { ...wrong, account };
  }

  async function benchmark(fx: Fixtures) {
    return fx.ds.getRepository(BenchmarkEntity).save({
      kind: BenchmarkKind.BENCHMARK,
      name: 'Fran',
      nameKey: 'fran',
      scoreType: BenchmarkScoreType.TIME,
      description: '21-15-9',
      isActive: true,
      exercises: [],
    });
  }

  const logResult = (
    fx: Fixtures,
    traineeProfileId: string,
    benchmarkId: string,
  ) =>
    fx.moduleRef
      .get(BenchmarkResultsService)
      .create(requesterOf({ role: AccountRole.TRAINEE, traineeProfileId }), {
        benchmarkId,
        performedOn: '2026-12-01',
        timeSeconds: 300,
      });

  async function slots(fx: Fixtures, gymId: string, dates: string[]) {
    const coach = await fx.trainer('Coach');
    const time = await fx.ds
      .getRepository(TrainingTimeEntity)
      .save({ startTime: '18:00:00', endTime: '19:00:00' });
    const week = await fx.ds.getRepository(ScheduleWeekEntity).save({
      gymId,
      weekStart: '2026-11-30',
      status: ScheduleWeekStatus.PUBLISHED,
    });
    return fx.ds.getRepository(ScheduleSlotEntity).save(
      dates.map((date) => ({
        weekId: week.id,
        date,
        trainingTimeId: time.id,
        trainerId: coach.id,
      })),
    );
  }

  const book = (
    fx: Fixtures,
    traineeId: string,
    slotId: string,
    extra: DeepPartial<ScheduleBookingEntity> = {},
  ) =>
    fx.ds
      .getRepository(ScheduleBookingEntity)
      .save({ traineeId, slotId, ...extra });

  /** `traineeId -> booked slot ids`. */
  async function bookedBy(fx: Fixtures, traineeId: string) {
    const rows = await fx.ds
      .getRepository(ScheduleBookingEntity)
      .find({ where: { traineeId } });
    return rows.map((r) => r.slotId).sort();
  }

  async function setPhoto(fx: Fixtures, owner: PhotoOwner, accountId: string) {
    const buffer = await sharp({
      create: { width: 200, height: 200, channels: 3, background: '#f00' },
    })
      .jpeg()
      .toBuffer();
    return photos(fx).replace(
      owner,
      { buffer, originalname: 'me.jpg', size: buffer.length },
      { x: 0, y: 0, width: 1, height: 1, rotation: 0 },
      accountId,
    );
  }
  const photoFolders = () => {
    const root = join(publicDir, 'profile-photos');
    return existsSync(root) ? readdirSync(root) : [];
  };

  /** An achievement both levels of which the trainee earned. */
  async function earnedBadges(fx: Fixtures, traineeId: string) {
    const badge = await fx.ds.getRepository(BadgeEntity).save({
      kind: BadgeKind.ACHIEVEMENT,
      name: 'The Grind',
      measure: AchievementMeasure.TRAININGS,
      isActive: true,
    });
    return fx.ds.getRepository(TraineeBadgeEntity).save(
      [1, 2].map((level) => ({
        traineeId,
        badgeId: badge.id,
        level,
        earnedAt: BEFORE,
        claimedAt: null,
      })),
    );
  }

  describe('ACC-27 what a connection keeps', () => {
    it('connecting to an existing profile keeps what it had; the correction gives both', async () => {
      const fx = fixtures();
      const { account, profile, details } = await wronglyLinked(fx);

      expect(await admin(fx).correction(account.id)).toEqual({
        profileId: profile.id,
        profileType: 'trainee',
        linkedAt: new Date(LINKED),
        createdByLink: false,
        current: IVAN,
        before: details,
        activity: {
          results: 0,
          upcomingBookings: 0,
          photo: false,
          claimedBadges: 0,
        },
      });
    });

    it('a profile created by the connection has nothing before it', async () => {
      const fx = fixtures();
      const account = await waiting(fx);
      await admin(fx).link(account.id, { profileType: 'trainer', name: 'Ana' });

      expect(await admin(fx).correction(account.id)).toMatchObject({
        profileType: 'trainer',
        createdByLink: true,
        current: { name: 'Ana', gymSubscriptionId: null },
        before: null,
      });
    });

    it('a connection made before this was kept says so, and counts since the account exists', async () => {
      const fx = fixtures();
      const { account, profile } = await wronglyLinked(fx);
      await fx.ds
        .getRepository(AccountEntity)
        .update(account.id, { linkedAt: null, profileBeforeLink: null });
      const fran = await benchmark(fx);
      await logResult(fx, profile.id, fran.id);

      expect(await admin(fx).correction(account.id)).toMatchObject({
        linkedAt: null,
        createdByLink: false,
        current: IVAN,
        before: null,
        activity: { results: 1 },
      });
    });

    it('an account created from a profile keeps it too, and deactivating it keeps that', async () => {
      const fx = fixtures();
      const { profile, details } = await georgi(fx);
      const accounts = fx.moduleRef.get(AccountsService);
      const account = await accounts.provisionForProfile(
        'trainee',
        profile.id,
        {
          email: 'gosho@example.com',
          role: AccountRole.TRAINEE,
          status: AccountStatus.ACTIVE,
          password: 'temp-pass-1',
          confirmPassword: 'temp-pass-1',
        },
      );
      expect(await admin(fx).correction(account.id)).toMatchObject({
        linkedAt: new Date(LINKED),
        before: details,
      });

      await accounts.deactivate(account.id);
      expect(await admin(fx).correction(account.id)).toMatchObject({
        linkedAt: new Date(LINKED),
        before: details,
      });
    });

    it('404 for an unknown account, 409 for one that is not connected', async () => {
      const fx = fixtures();
      const account = await waiting(fx);
      expect(
        await rejectionOf(admin(fx).correction(randomUUID())),
      ).toBeInstanceOf(NotFoundException);
      const err = await rejectionOf(admin(fx).correction(account.id));
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.message).toBe('Account is not connected to a profile');
    });
  });

  describe('ACC-28 relink: another profile', () => {
    it('gives the wrong profile its details back and connects the right one', async () => {
      const fx = fixtures();
      const { account, profile, details, gym, card } = await wronglyLinked(fx);
      const right = await fx.trainee('Ivan P.', { phone: '0888 123 456' });
      // Closed since: going back to them is no new choice.
      await fx.ds
        .getRepository(GymLocationEntity)
        .update(gym.id, { isActive: false });
      await fx.ds
        .getRepository(GymSubscriptionEntity)
        .update(card.id, { isActive: false });

      const view = await admin(fx).relink(account.id, {
        currentProfileId: profile.id,
        previous: details,
        profileType: 'trainee',
        profileId: right.id,
        ...IVAN,
      });

      expect(view.profile).toMatchObject({
        id: right.id,
        type: 'trainee',
        name: 'Ivan Petrov',
      });
      expect(await traineeRow(fx, profile.id)).toMatchObject({
        accountId: null,
        name: 'Georgi Ivanov',
        nickname: 'Gosho',
        phone: '0899 000 111',
        gymSubscriptionId: card.id,
        preferredGymId: gym.id,
        instagram: '@gosho',
      });
      expect(await traineeRow(fx, right.id)).toMatchObject({
        accountId: account.id,
        name: 'Ivan Petrov',
        instagram: '@ivan',
      });
      expect(await accountRow(fx, account.id)).toMatchObject({
        role: AccountRole.TRAINEE,
        traineeProfileId: right.id,
        trainerProfileId: null,
        profileBeforeLink: {
          profileType: 'trainee',
          profileId: right.id,
          details: { name: 'Ivan P.', instagram: null },
        },
      });
    });

    it('keeps the wrong profile as it is when no details are sent', async () => {
      const fx = fixtures();
      const { account, profile } = await wronglyLinked(fx);

      await admin(fx).relink(account.id, {
        currentProfileId: profile.id,
        profileType: 'trainee',
        ...IVAN,
      });

      expect(await traineeRow(fx, profile.id)).toMatchObject({
        accountId: null,
        name: 'Ivan Petrov',
      });
      expect(await fx.ds.getRepository(TraineeProfileEntity).count()).toBe(2);
    });

    it('moves the results, bookings and photo since the connection, and only those', async () => {
      const fx = fixtures();
      const { account, profile, gym } = await wronglyLinked(fx);
      const right = await fx.trainee('Ivan P.');
      const fran = await benchmark(fx);
      const [past, both, next, old] = await slots(fx, gym.id, [
        '2026-12-01',
        '2026-12-03',
        '2026-12-04',
        '2026-12-05',
      ]);
      const results = fx.ds.getRepository(BenchmarkResultEntity);
      const theirs = await results.save({
        benchmarkId: fran.id,
        traineeProfileId: profile.id,
        performedOn: '2026-11-01',
        timeSeconds: 400,
        createdAt: BEFORE,
      });
      await book(fx, profile.id, old.id, { createdAt: BEFORE });

      const mine = await logResult(fx, profile.id, fran.id);
      for (const slot of [past, both, next]) {
        await book(fx, profile.id, slot.id);
      }
      await book(fx, right.id, both.id);
      const photo = await setPhoto(
        fx,
        { traineeProfileId: profile.id },
        account.id,
      );
      freezeTime(LATER);
      expect((await admin(fx).correction(account.id)).activity).toEqual({
        results: 1,
        upcomingBookings: 2,
        photo: true,
        claimedBadges: 0,
      });

      await admin(fx).relink(account.id, {
        currentProfileId: profile.id,
        profileType: 'trainee',
        profileId: right.id,
        ...IVAN,
      });

      const owners = new Map(
        (await resultRows(fx)).map((r) => [r.id, r.traineeProfileId]),
      );
      expect(owners).toEqual(
        new Map([
          [theirs.id, profile.id],
          [mine.id, right.id],
        ]),
      );
      // The person's post about it stays theirs.
      expect(await posts(fx, FeedPostType.RECORD)).toEqual([
        expect.objectContaining({
          subjectId: mine.id,
          actorAccountId: account.id,
        }),
      ]);
      expect(await bookedBy(fx, profile.id)).toEqual([old.id]);
      expect(await bookedBy(fx, right.id)).toEqual(
        [past.id, both.id, next.id].sort(),
      );
      expect(await photos(fx).get({ traineeProfileId: profile.id })).toBeNull();
      expect(
        await photos(fx).get({ traineeProfileId: right.id }),
      ).toMatchObject({ url: photo.url });

      // The wrong one again: everything of theirs moves on, though older than this connection
      // (the database's clock isn't frozen), and nothing else.
      for (const [table, column] of [
        ['benchmark_results', 'createdAt'],
        ['schedule_bookings', 'createdAt'],
        ['profile_photos', 'updatedAt'],
      ]) {
        await fx.ds.query(`UPDATE "${table}" SET "${column}" = $1`, [LINKED]);
      }
      const third = await fx.trainee('Ivan again');
      expect((await admin(fx).correction(account.id)).activity).toEqual({
        results: 1,
        upcomingBookings: 1,
        photo: true,
        claimedBadges: 0,
      });
      await admin(fx).relink(account.id, {
        currentProfileId: right.id,
        profileType: 'trainee',
        profileId: third.id,
        ...IVAN,
      });
      expect(
        (await resultRows(fx)).find((r) => r.id === mine.id)!.traineeProfileId,
      ).toBe(third.id);
      expect(await bookedBy(fx, right.id)).toEqual([both.id]);
      expect(await bookedBy(fx, third.id)).toEqual([past.id, next.id].sort());
      expect(
        await photos(fx).get({ traineeProfileId: third.id }),
      ).toMatchObject({ url: photo.url });
    });

    it('the badges they claimed wait for their own person, and their news of the profile goes', async () => {
      const fx = fixtures();
      const { account, profile } = await wronglyLinked(fx);
      const [first, second] = await earnedBadges(fx, profile.id);
      await fx.ds
        .getRepository(TraineeBadgeEntity)
        .update(first.id, { claimedAt: BEFORE });
      const badges = fx.moduleRef.get(BadgesService);
      await badges.claim(profile.id, second.id);
      expect(await posts(fx, FeedPostType.BADGES)).toHaveLength(1);
      const notifications = fx.ds.getRepository(NotificationEntity);
      await notifications.save(
        [
          NotificationType.ATTENDANCE_REGISTERED,
          NotificationType.FRIEND_ACCEPTED,
        ].map((type) => ({
          accountId: account.id,
          type,
          subjectId: randomUUID(),
          params: {},
        })),
      );

      await admin(fx).relink(account.id, {
        currentProfileId: profile.id,
        profileType: 'trainee',
        ...IVAN,
      });

      const rows = await fx.ds.getRepository(TraineeBadgeEntity).find();
      expect(new Map(rows.map((r) => [r.id, r.claimedAt]))).toEqual(
        new Map([
          [first.id, BEFORE],
          [second.id, null],
        ]),
      );
      expect(await posts(fx, FeedPostType.BADGES)).toEqual([]);
      expect((await notifications.find()).map((n) => n.type)).toEqual([
        NotificationType.FRIEND_ACCEPTED,
      ]);
      // Its own person claims it as usual, on the feed too.
      const own = await waiting(fx);
      await admin(fx).link(own.id, {
        profileType: 'trainee',
        profileId: profile.id,
        name: 'Georgi Ivanov',
      });
      await badges.claim(profile.id, second.id);
      expect(await posts(fx, FeedPostType.BADGES)).toEqual([
        expect.objectContaining({ actorAccountId: own.id }),
      ]);
    });

    it('a trainer instead of a trainee: the role follows, results move, upcoming bookings go', async () => {
      const fx = fixtures();
      const { account, profile, gym } = await wronglyLinked(fx);
      const coach = await fx.trainer('Ivan Coach');
      const fran = await benchmark(fx);
      const result = await logResult(fx, profile.id, fran.id);
      const [past, next] = await slots(fx, gym.id, [
        '2026-12-01',
        '2026-12-03',
      ]);
      await book(fx, profile.id, past.id);
      await book(fx, profile.id, next.id);
      freezeTime(LATER);

      await admin(fx).relink(account.id, {
        currentProfileId: profile.id,
        profileType: 'trainer',
        profileId: coach.id,
        name: 'Ivan Coach',
      });

      expect(await accountRow(fx, account.id)).toMatchObject({
        role: AccountRole.TRAINER,
        traineeProfileId: null,
        trainerProfileId: coach.id,
      });
      expect((await trainerRow(fx, coach.id)).accountId).toBe(account.id);
      expect(await resultRows(fx)).toEqual([
        expect.objectContaining({
          id: result.id,
          traineeProfileId: null,
          trainerProfileId: coach.id,
        }),
      ]);
      expect(await bookedBy(fx, profile.id)).toEqual([past.id]);
    });

    it('refuses what it must, changing nothing', async () => {
      const fx = fixtures();
      const { account, profile, details } = await wronglyLinked(fx);
      const [taken, inactive] = await Promise.all([
        fx.trainee('Taken'),
        fx.trainee('Gone', { isActive: false }),
      ]);
      const other = await waiting(fx);
      await admin(fx).link(other.id, {
        profileType: 'trainee',
        profileId: taken.id,
        name: 'Taken',
      });
      const own = await waiting(fx, { role: AccountRole.ADMIN });
      const free = await waiting(fx);
      const closed = await fx.location('Closed', { isActive: false });
      const before = await fx.ds.getRepository(TraineeProfileEntity).find();
      const sent = {
        currentProfileId: profile.id,
        previous: details,
        profileType: 'trainee' as const,
        ...IVAN,
      };

      const cases: [Promise<unknown>, new () => Error, string][] = [
        [
          admin(fx).relink(account.id, { ...sent, profileId: profile.id }),
          ConflictException,
          'Account is already connected to this profile',
        ],
        [
          admin(fx).relink(account.id, {
            ...sent,
            currentProfileId: taken.id,
          }),
          ConflictException,
          'The account was connected to another profile meanwhile. Reload it and try again.',
        ],
        [
          admin(fx).relink(account.id, { ...sent, profileId: taken.id }),
          ConflictException,
          'This trainee already has an account',
        ],
        [
          admin(fx).relink(account.id, { ...sent, profileId: inactive.id }),
          BadRequestException,
          'Trainee profile is deleted',
        ],
        [
          admin(fx).relink(account.id, {
            ...sent,
            previous: { ...details, homeGymId: closed.id },
          }),
          BadRequestException,
          'Gym is inactive',
        ],
        [
          admin(fx).relink(own.id, sent),
          BadRequestException,
          "An admin account's profile cannot be changed",
        ],
        [
          admin(fx).relink(free.id, sent),
          ConflictException,
          'Account is not connected to a profile',
        ],
      ] as never;
      for (const [attempt, type, message] of cases) {
        const err = await rejectionOf(attempt);
        expect(err).toBeInstanceOf(type);
        expect(err.message).toBe(message);
      }

      expect(await fx.ds.getRepository(TraineeProfileEntity).find()).toEqual(
        expect.arrayContaining(before),
      );
      expect(await fx.ds.getRepository(TraineeProfileEntity).count()).toBe(3);
      expect((await accountRow(fx, account.id)).traineeProfileId).toBe(
        profile.id,
      );
    });
  });

  describe('ACC-29 unlink: back to waiting', () => {
    it('restores the profile; the account waits as after registering and can be connected again', async () => {
      const fx = fixtures();
      const { account, profile, details } = await wronglyLinked(fx);

      const view = await admin(fx).unlink(account.id, {
        currentProfileId: profile.id,
        previous: details,
      });

      expect(view.profile).toBeNull();
      expect(await accountRow(fx, account.id)).toMatchObject({
        role: AccountRole.TRAINEE,
        status: AccountStatus.ACTIVE,
        traineeProfileId: null,
        trainerProfileId: null,
        linkedAt: null,
        profileBeforeLink: null,
      });
      expect(await traineeRow(fx, profile.id)).toMatchObject({
        accountId: null,
        name: 'Georgi Ivanov',
        phone: '0899 000 111',
        instagram: '@gosho',
      });
      expect((await admin(fx).list({})).map((a) => a.id)).toEqual([account.id]);

      await admin(fx).link(account.id, {
        profileType: 'trainer',
        name: 'Ivan Petrov',
      });
      expect((await accountRow(fx, account.id)).role).toBe(AccountRole.TRAINER);
    });

    it('a disconnected trainer waits as a trainee again', async () => {
      const fx = fixtures();
      const account = await waiting(fx);
      const coach = await fx.trainer('Coach Ana', { phone: '0877 111 222' });
      await admin(fx).link(account.id, {
        profileType: 'trainer',
        profileId: coach.id,
        name: 'Ivan',
      });

      await admin(fx).unlink(account.id, {
        currentProfileId: coach.id,
        previous: { name: 'Coach Ana' },
      });

      expect((await accountRow(fx, account.id)).role).toBe(AccountRole.TRAINEE);
      expect(await trainerRow(fx, coach.id)).toMatchObject({
        accountId: null,
        name: 'Coach Ana',
        phone: '0877 111 222',
      });
    });

    it('removes the photo and upcoming bookings; the results stay without their posts', async () => {
      const fx = fixtures();
      const { account, profile, gym } = await wronglyLinked(fx);
      const fran = await benchmark(fx);
      const result = await logResult(fx, profile.id, fran.id);
      const [past, next, old] = await slots(fx, gym.id, [
        '2026-12-01',
        '2026-12-03',
        '2026-12-04',
      ]);
      await book(fx, profile.id, past.id);
      await book(fx, profile.id, next.id);
      await book(fx, profile.id, old.id, { createdAt: BEFORE });
      const [badge] = await earnedBadges(fx, profile.id);
      await fx.moduleRef.get(BadgesService).claim(profile.id, badge.id);
      await setPhoto(fx, { traineeProfileId: profile.id }, account.id);
      expect(photoFolders()).toHaveLength(1);
      freezeTime(LATER);

      await admin(fx).unlink(account.id, { currentProfileId: profile.id });

      expect(await resultRows(fx)).toEqual([
        expect.objectContaining({
          id: result.id,
          traineeProfileId: profile.id,
        }),
      ]);
      expect(await posts(fx, FeedPostType.RECORD)).toEqual([]);
      expect(await posts(fx, FeedPostType.BADGES)).toEqual([]);
      expect(await bookedBy(fx, profile.id)).toEqual([past.id, old.id].sort());
      expect(
        (
          await fx.ds
            .getRepository(TraineeBadgeEntity)
            .findOneByOrFail({ id: badge.id })
        ).claimedAt,
      ).toBeNull();
      expect(await photos(fx).get({ traineeProfileId: profile.id })).toBeNull();
      expect(photoFolders()).toEqual([]);
    });

    it('keeps a photo the profile had before the connection', async () => {
      const fx = fixtures();
      const { profile } = await georgi(fx);
      const account = await waiting(fx);
      await setPhoto(fx, { traineeProfileId: profile.id }, account.id);
      await fx.ds.query('UPDATE "profile_photos" SET "updatedAt" = $1', [
        BEFORE,
      ]);
      await admin(fx).link(account.id, {
        profileType: 'trainee',
        profileId: profile.id,
        ...IVAN,
      });

      await admin(fx).unlink(account.id, { currentProfileId: profile.id });

      expect(
        await photos(fx).get({ traineeProfileId: profile.id }),
      ).not.toBeNull();
    });

    it('refuses a stale or missing connection and an admin account', async () => {
      const fx = fixtures();
      const { account, profile } = await wronglyLinked(fx);
      const err = await rejectionOf(
        admin(fx).unlink(account.id, { currentProfileId: randomUUID() }),
      );
      expect(err).toBeInstanceOf(ConflictException);
      expect((await accountRow(fx, account.id)).traineeProfileId).toBe(
        profile.id,
      );

      await admin(fx).unlink(account.id, { currentProfileId: profile.id });
      const again = await rejectionOf(
        admin(fx).unlink(account.id, { currentProfileId: profile.id }),
      );
      expect(again.message).toBe('Account is not connected to a profile');
    });
  });

  it('ACC-30 two accounts connected to each other’s profiles are swapped: disconnect one, change the other', async () => {
    const fx = fixtures();
    const [ana, boris] = await Promise.all([
      fx.trainee('Ana'),
      fx.trainee('Boris'),
    ]);
    const [anas, boriss] = [await waiting(fx), await waiting(fx)];
    await admin(fx).link(anas.id, {
      profileType: 'trainee',
      profileId: boris.id,
      name: 'Ana A',
    });
    await admin(fx).link(boriss.id, {
      profileType: 'trainee',
      profileId: ana.id,
      name: 'Boris B',
    });

    await admin(fx).unlink(anas.id, {
      currentProfileId: boris.id,
      previous: { name: 'Boris' },
    });
    await admin(fx).relink(boriss.id, {
      currentProfileId: ana.id,
      previous: { name: 'Ana' },
      profileType: 'trainee',
      profileId: boris.id,
      name: 'Boris B',
    });
    await admin(fx).link(anas.id, {
      profileType: 'trainee',
      profileId: ana.id,
      name: 'Ana A',
    });

    expect(await traineeRow(fx, ana.id)).toMatchObject({
      name: 'Ana A',
      accountId: anas.id,
    });
    expect(await traineeRow(fx, boris.id)).toMatchObject({
      name: 'Boris B',
      accountId: boriss.id,
    });
  });
});
