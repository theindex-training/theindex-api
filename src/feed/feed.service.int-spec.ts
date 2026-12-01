import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { authImports } from '../../test/int/auth-setup';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountAdminService } from '../accounts/account-admin.service';
import { AccountEntity } from '../accounts/account.entity';
import {
  BadgeEntity,
  BadgeLevelEntity,
  TraineeBadgeEntity,
} from '../badges/badge.entity';
import {
  AchievementMeasure,
  BadgeKind,
  BadgeMaterial,
} from '../badges/badge-enums';
import { BadgesService } from '../badges/badges.service';
import { Requester } from '../benchmarks/benchmark-owner';
import { BenchmarkResultsService } from '../benchmarks/benchmark-results.service';
import { BenchmarksModule } from '../benchmarks/benchmarks.module';
import { BenchmarksService } from '../benchmarks/benchmarks.service';
import { BenchmarkKind } from '../benchmarks/enums/benchmark-kind.enum';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { ExercisesService } from '../exercises/exercises.service';
import {
  ScheduleSlotEntity,
  ScheduleWeekEntity,
} from '../schedules/schedule.entity';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import { WorkoutEntity } from '../workouts/workout.entity';
import { FeedPostType } from './feed-post-type.enum';
import { FeedPostEntity } from './feed.entity';
import { FeedService } from './feed.service';

/** A class on Tuesday Dec 1, 2026, 18:30–19:30 in Sofia (UTC+2). */
const CLASS_START = '2026-12-01T16:30:00.000Z';
const DURING_CLASS = '2026-12-01T17:00:00Z';
const AFTER_CLASS = '2026-12-01T18:00:00Z';

/**
 * FD-01..FD-12: what the feed posts and who sees what, against the real producers (attendance,
 * account linking, badge claims, benchmark results) and the test database.
 */
describe('FeedService (integration)', () => {
  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), BenchmarksModule],
  });
  const feed = (fx: Fixtures) => fx.moduleRef.get(FeedService);
  const posts = (fx: Fixtures) =>
    fx.ds.getRepository(FeedPostEntity).find({ order: { postedAt: 'ASC' } });

  let seq = 0;
  async function account(
    fx: Fixtures,
    role: AccountRole,
    extra: Partial<AccountEntity> = {},
  ) {
    seq += 1;
    return fx.ds.getRepository(AccountEntity).save({
      email: `member-${seq}@example.com`,
      passwordHash: null,
      role,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      ...extra,
    });
  }

  /** A trainee profile with a member account. */
  async function member(fx: Fixtures, name: string) {
    const profile = await fx.trainee(name);
    const acc = await account(fx, AccountRole.TRAINEE, {
      traineeProfileId: profile.id,
    });
    return { profile, account: acc };
  }

  async function world(fx: Fixtures) {
    const [coach, gym] = await Promise.all([
      fx.trainer('Coach Petar'),
      fx.location('Lozenets'),
    ]);
    const [ana, boris] = await Promise.all([
      member(fx, 'Ana'),
      member(fx, 'Boris'),
    ]);
    const vera = await fx.trainee('Vera'); // no account
    const admin = await account(fx, AccountRole.ADMIN);
    return { coach, gym, ana, boris, vera, admin };
  }

  async function trainingTime(fx: Fixtures, start: string, end: string) {
    return fx.ds
      .getRepository(TrainingTimeEntity)
      .save({ startTime: start, endTime: end });
  }

  const share = (
    fx: Fixtures,
    accountId: string,
    changes: Parameters<FeedService['updateSettings']>[1],
  ) => feed(fx).updateSettings(accountId, changes);

  describe('training cards', () => {
    it('FD-01 a class with attendance gets one card, shown once its training time is over', async () => {
      const fx = fixtures();
      const { coach, gym, ana, boris, vera, admin } = await world(fx);
      await trainingTime(fx, '18:30:00', '19:30:00');
      freezeTime(DURING_CLASS);
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id, boris.profile.id, vera.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASS_START,
      });

      const [card] = await posts(fx);
      expect(await posts(fx)).toHaveLength(1);
      expect(card).toMatchObject({
        type: FeedPostType.TRAINING,
        actorAccountId: null,
        postedAt: new Date('2026-12-01T17:30:00Z'),
      });
      // Not while the class is on.
      expect((await feed(fx).feed(ana.account.id)).posts).toEqual([]);

      freezeTime(AFTER_CLASS);
      // Everyone sees it, the admin without a profile too.
      const seen = (await feed(fx).feed(admin.id)).posts;
      expect(seen).toHaveLength(1);
      expect(seen[0].training).toMatchObject({
        gym: { id: gym.id, name: 'Lozenets' },
        startsAt: new Date(CLASS_START),
        endsAt: new Date('2026-12-01T17:30:00Z'),
        coach: { name: 'Coach Petar', accountId: null, profileType: 'TRAINER' },
        participants: [],
        othersCount: 3,
        includesMe: false,
      });
    });

    it('FD-02 only attendees who share are named; the viewer sees themselves; the rest are counted', async () => {
      const fx = fixtures();
      const { coach, gym, ana, boris, vera } = await world(fx);
      freezeTime(DURING_CLASS);
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id, boris.profile.id, vera.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASS_START,
      });
      await share(fx, ana.account.id, { trainings: true });
      freezeTime(AFTER_CLASS);

      const asBoris = (await feed(fx).feed(boris.account.id)).posts[0]
        .training!;
      expect(asBoris.participants.map((p) => p.name).sort()).toEqual([
        'Ana',
        'Boris',
      ]);
      expect(asBoris).toMatchObject({ othersCount: 1, includesMe: true });

      const asAna = (await feed(fx).feed(ana.account.id)).posts[0].training!;
      expect(asAna.participants).toEqual([
        {
          accountId: ana.account.id,
          name: 'Ana',
          photoUrl: null,
          profileType: 'TRAINEE',
        },
      ]);
      expect(asAna.othersCount).toBe(2);
    });

    it("FD-03 the card's end comes from the week slot, with its workout's title", async () => {
      const fx = fixtures();
      const { coach, gym, ana } = await world(fx);
      const time = await trainingTime(fx, '18:30:00', '20:00:00');
      const week = await fx.ds.getRepository(ScheduleWeekEntity).save({
        gymId: gym.id,
        weekStart: '2026-11-30',
      });
      const workout = await fx.ds
        .getRepository(WorkoutEntity)
        .save({ date: '2026-12-01', title: 'Fran Friday', summary: '21-15-9' });
      await fx.ds.getRepository(ScheduleSlotEntity).save({
        weekId: week.id,
        date: '2026-12-01',
        trainingTimeId: time.id,
        trainerId: coach.id,
        workoutId: workout.id,
      });
      freezeTime(DURING_CLASS);
      await fx.attend(ana.profile.id, coach.id, gym.id, CLASS_START);

      freezeTime('2026-12-01T17:45:00Z'); // 19:45: still on
      expect((await feed(fx).feed(ana.account.id)).posts).toEqual([]);
      freezeTime('2026-12-01T18:00:00Z');
      const [post] = (await feed(fx).feed(ana.account.id)).posts;
      expect(post.training).toMatchObject({
        endsAt: new Date('2026-12-01T18:00:00Z'),
        workoutTitle: 'Fran Friday',
      });
    });

    it('FD-04 attendance saved after the class posts the card at once; without a training time it lasts an hour', async () => {
      const fx = fixtures();
      const { coach, gym, ana } = await world(fx);
      freezeTime('2026-12-02T09:00:00Z');
      await fx.attend(ana.profile.id, coach.id, gym.id, CLASS_START);
      const [card] = await posts(fx);
      expect(card.postedAt).toEqual(new Date('2026-12-02T09:00:00Z'));
      expect(card.params.endsAt).toBe('2026-12-01T17:30:00.000Z');
    });

    it('FD-05 a second coach at the same hour gets their own card; deleting the last attendance deletes a card', async () => {
      const fx = fixtures();
      const { coach, gym, ana, boris } = await world(fx);
      const other = await fx.trainer('Coach Mila');
      freezeTime(DURING_CLASS);
      const a = await fx.attend(ana.profile.id, coach.id, gym.id, CLASS_START);
      const b = await fx.attend(
        boris.profile.id,
        coach.id,
        gym.id,
        CLASS_START,
      );
      await fx.attend(boris.profile.id, other.id, gym.id, CLASS_START);
      expect(await posts(fx)).toHaveLength(2);

      await fx.attendance.remove(a.attendance.id);
      expect(await posts(fx)).toHaveLength(2);
      await fx.attendance.remove(b.attendance.id);
      const left = await posts(fx);
      expect(left).toHaveLength(1);
      expect(left[0].trainerId).toBe(other.id);
    });

    it("FD-06 an attendee takes themselves off the card and back; others can't", async () => {
      const fx = fixtures();
      const { coach, gym, ana, boris } = await world(fx);
      freezeTime(DURING_CLASS);
      await fx.attend(ana.profile.id, coach.id, gym.id, CLASS_START);
      await share(fx, ana.account.id, { trainings: true });
      freezeTime(AFTER_CLASS);
      const [card] = await posts(fx);

      expect(
        await rejectionOf(feed(fx).hide(boris.account.id, card.id)),
      ).toBeInstanceOf(ForbiddenException);

      const hidden = await feed(fx).hide(ana.account.id, card.id);
      expect(hidden).toMatchObject({
        hidden: true,
        can: { hide: false, show: true },
      });
      expect(hidden.training).toMatchObject({
        participants: [],
        othersCount: 1,
      });
      const asBoris = (await feed(fx).feed(boris.account.id)).posts[0];
      expect(asBoris.training!.participants).toEqual([]);

      await feed(fx).show(ana.account.id, card.id);
      const again = (await feed(fx).feed(boris.account.id)).posts[0];
      expect(again.training!.participants.map((p) => p.name)).toEqual(['Ana']);
    });
  });

  describe('joined', () => {
    it('FD-07 connecting an account posts its welcome, which others see only once they share it', async () => {
      const fx = fixtures();
      const { ana } = await world(fx);
      freezeTime('2026-12-01T10:00:00Z');
      const waiting = await account(fx, AccountRole.TRAINEE, {
        registration: {
          name: 'Ivan',
          phone: '+359888123456',
          gymSubscriptionId: null,
          preferredGymId: null,
          instagram: null,
          facebook: null,
          tiktok: null,
        },
      });
      await fx.moduleRef
        .get(AccountAdminService)
        .link(waiting.id, { profileType: 'trainee', name: 'Ivan Petrov' });

      const [post] = await posts(fx);
      expect(post).toMatchObject({
        type: FeedPostType.JOINED,
        actorAccountId: waiting.id,
        subjectId: waiting.id,
      });
      // Their own, before sharing: only them.
      expect((await feed(fx).feed(waiting.id)).posts).toHaveLength(1);
      expect((await feed(fx).feed(ana.account.id)).posts).toEqual([]);

      await share(fx, waiting.id, { joined: true });
      const [seen] = (await feed(fx).feed(ana.account.id)).posts;
      expect(seen).toMatchObject({
        type: FeedPostType.JOINED,
        actor: { name: 'Ivan Petrov', accountId: waiting.id },
        can: { hide: false, show: false, remove: false },
      });
    });
  });

  describe('badges', () => {
    async function earned(fx: Fixtures, traineeId: string, n: number) {
      const badge = await fx.ds.getRepository(BadgeEntity).save({
        kind: BadgeKind.ACHIEVEMENT,
        name: 'The Grind',
        measure: AchievementMeasure.TRAININGS,
        isActive: true,
      });
      const rows: TraineeBadgeEntity[] = [];
      for (let level = 1; level <= n; level += 1) {
        await fx.ds.getRepository(BadgeLevelEntity).save({
          badgeId: badge.id,
          level,
          threshold: level * 10,
          material: BadgeMaterial.CHALK,
        });
        rows.push(
          await fx.ds.getRepository(TraineeBadgeEntity).save({
            traineeId,
            badgeId: badge.id,
            level,
            earnedAt: new Date('2026-11-30T10:00:00Z'),
          }),
        );
      }
      return rows;
    }

    it('FD-08 claiming posts the badges; claims within 30 minutes join that post', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      const badges = fx.moduleRef.get(BadgesService);
      const rows = await earned(fx, ana.profile.id, 3);
      await share(fx, ana.account.id, { badges: true });

      freezeTime('2027-01-01T10:00:00Z');
      await badges.claim(ana.profile.id, rows[0].id);
      freezeTime('2027-01-01T10:20:00Z');
      await badges.claim(ana.profile.id, rows[1].id);
      // Claiming again changes nothing.
      await badges.claim(ana.profile.id, rows[1].id);
      expect(await posts(fx)).toHaveLength(1);

      const [seen] = (await feed(fx).feed(boris.account.id)).posts;
      expect(seen.postedAt).toEqual(new Date('2027-01-01T10:20:00Z'));
      expect(seen.badges).toEqual([
        expect.objectContaining({
          traineeBadgeId: rows[0].id,
          name: 'The Grind',
          level: 1,
          material: BadgeMaterial.CHALK,
          threshold: 10,
          imageUrl: null,
        }),
        expect.objectContaining({ traineeBadgeId: rows[1].id, level: 2 }),
      ]);

      freezeTime('2027-01-01T11:00:00Z');
      await badges.claimAll(ana.profile.id);
      const all = await posts(fx);
      expect(all).toHaveLength(2);
      expect(all[1].params.badges).toEqual([
        { traineeBadgeId: rows[2].id, badgeId: rows[2].badgeId, level: 3 },
      ]);
    });
  });

  describe('personal bests', () => {
    async function lift(fx: Fixtures) {
      const exercise = await fx.moduleRef
        .get(ExercisesService)
        .create({ name: 'Snatch' });
      return fx.moduleRef.get(BenchmarksService).create({
        kind: BenchmarkKind.LIFT,
        name: 'Snatch 1RM',
        exerciseIds: [exercise.id],
      });
    }

    it('FD-09 each personal best is a post that stays when beaten; a lesser result posts nothing', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      const snatch = await lift(fx);
      const results = fx.moduleRef.get(BenchmarkResultsService);
      const me: Requester = {
        role: AccountRole.TRAINEE,
        owner: { traineeProfileId: ana.profile.id, trainerProfileId: null },
      };
      await share(fx, ana.account.id, { records: true });
      freezeTime('2026-12-01T10:00:00Z');
      const log = (loadKg: number) =>
        results.create(me, {
          benchmarkId: snatch.id,
          performedOn: '2026-12-01',
          loadKg,
        });

      const first = await log(100);
      await log(90);
      const better = await log(110);
      const records = await posts(fx);
      expect(records.map((p) => p.subjectId)).toEqual([first.id, better.id]);

      const seen = (await feed(fx).feed(boris.account.id)).posts;
      const view = (id: string) =>
        seen.find((p) => p.record?.resultId === id)!.record;
      expect(view(first.id)).toMatchObject({
        personalBest: true,
        previousBest: null,
        score: { loadKg: 100 },
        benchmark: { name: 'Snatch 1RM' },
      });
      expect(view(better.id)).toMatchObject({
        personalBest: true,
        previousBest: { loadKg: 100 },
        score: { loadKg: 110 },
      });
    });

    it('FD-10 an edit keeps the post (no PR claim once it no longer beat the earlier ones); deleting the result deletes it', async () => {
      const fx = fixtures();
      const { ana } = await world(fx);
      const snatch = await lift(fx);
      const results = fx.moduleRef.get(BenchmarkResultsService);
      const me: Requester = {
        role: AccountRole.TRAINEE,
        owner: { traineeProfileId: ana.profile.id, trainerProfileId: null },
      };
      freezeTime('2026-12-01T10:00:00Z');
      await results.create(me, {
        benchmarkId: snatch.id,
        performedOn: '2026-12-01',
        loadKg: 100,
      });
      const typo = await results.create(me, {
        benchmarkId: snatch.id,
        performedOn: '2026-12-01',
        loadKg: 150,
      });
      await results.update(me, typo.id, { loadKg: 95 });

      const own = (await feed(fx).feed(ana.account.id)).posts.find(
        (p) => p.record?.resultId === typo.id,
      )!;
      expect(own.record).toMatchObject({
        personalBest: false,
        score: { loadKg: 95 },
      });

      await results.delete(me, typo.id);
      expect((await posts(fx)).map((p) => p.subjectId)).not.toContain(typo.id);
    });
  });

  describe('sharing and tabs', () => {
    it('FD-11 sharing is opt-in; trainers get only their switches; an admin without a profile only reads', async () => {
      const fx = fixtures();
      const { ana, admin } = await world(fx);
      const coach = await fx.trainer('Coach Ivo');
      const coachAccount = await account(fx, AccountRole.ADMIN, {
        trainerProfileId: coach.id,
      });

      expect(await feed(fx).settings(ana.account.id)).toEqual({
        member: true,
        applicable: ['trainings', 'badges', 'records', 'joined'],
        trainings: false,
        badges: false,
        records: false,
        joined: false,
        decidedAt: null,
      });
      const notNow = await feed(fx).updateSettings(ana.account.id, {});
      expect(notNow.decidedAt).not.toBeNull();
      expect(notNow.trainings).toBe(false);

      const coachSettings = await feed(fx).updateSettings(coachAccount.id, {
        trainings: true,
        records: true,
      });
      expect(coachSettings).toMatchObject({
        member: true,
        applicable: ['records', 'joined'],
        trainings: false,
        records: true,
      });

      expect(await feed(fx).settings(admin.id)).toMatchObject({
        member: false,
        applicable: [],
      });
      expect(
        await rejectionOf(feed(fx).updateSettings(admin.id, { joined: true })),
      ).toBeInstanceOf(ForbiddenException);
    });

    it('FD-12 turning sharing off hides past posts; Mine keeps them, a hidden one too', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      freezeTime('2026-12-01T10:00:00Z');
      await feed(fx).memberJoined(fx.ds.manager, ana.account.id);
      await share(fx, ana.account.id, { joined: true });
      expect((await feed(fx).feed(boris.account.id)).posts).toHaveLength(1);

      await share(fx, ana.account.id, { joined: false });
      expect((await feed(fx).feed(boris.account.id)).posts).toEqual([]);

      await share(fx, ana.account.id, { joined: true });
      const [post] = await posts(fx);
      await feed(fx).hide(ana.account.id, post.id);
      expect((await feed(fx).feed(boris.account.id)).posts).toEqual([]);
      expect((await feed(fx).feed(ana.account.id)).posts).toEqual([]);
      const mine = (await feed(fx).feed(ana.account.id, { tab: 'mine' })).posts;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ hidden: true, can: { show: true } });
      // Not theirs to hide.
      expect(
        await rejectionOf(feed(fx).hide(boris.account.id, post.id)),
      ).toBeInstanceOf(ForbiddenException);
    });

    it('FD-13 Mine lists the classes a member trained in or coached', async () => {
      const fx = fixtures();
      const { coach, gym, ana, boris } = await world(fx);
      const coachAccount = await account(fx, AccountRole.TRAINER, {
        trainerProfileId: coach.id,
      });
      freezeTime('2026-12-02T09:00:00Z');
      await fx.attend(ana.profile.id, coach.id, gym.id, CLASS_START);

      const mine = (id: string) => feed(fx).feed(id, { tab: 'mine' });
      expect((await mine(ana.account.id)).posts).toHaveLength(1);
      expect((await mine(coachAccount.id)).posts).toHaveLength(1);
      expect((await mine(boris.account.id)).posts).toEqual([]);
      const [card] = (await feed(fx).feed(boris.account.id)).posts;
      expect(card.training!.coach.accountId).toBe(coachAccount.id);
    });
  });

  describe('paging, new posts, removal and clean-up', () => {
    it('FD-14 pages newest first by cursor, counts what came in since, and refuses a bad cursor', async () => {
      const fx = fixtures();
      const { ana } = await world(fx);
      const others = [];
      for (let i = 0; i < 5; i += 1) {
        freezeTime(new Date(Date.UTC(2026, 11, 1, 10, i)));
        const m = await member(fx, `Member ${i}`);
        await feed(fx).memberJoined(fx.ds.manager, m.account.id);
        await share(fx, m.account.id, { joined: true });
        others.push(m);
      }
      freezeTime('2026-12-01T12:00:00Z');
      const first = await feed(fx).feed(ana.account.id, { limit: 2 });
      expect(first.posts.map((p) => p.actor!.name)).toEqual([
        'Member 4',
        'Member 3',
      ]);
      const second = await feed(fx).feed(ana.account.id, {
        limit: 2,
        before: first.nextCursor!,
      });
      expect(second.posts.map((p) => p.actor!.name)).toEqual([
        'Member 2',
        'Member 1',
      ]);
      const third = await feed(fx).feed(ana.account.id, {
        limit: 2,
        before: second.nextCursor!,
      });
      expect(third.posts.map((p) => p.actor!.name)).toEqual(['Member 0']);
      expect(third.nextCursor).toBeNull();

      // Two more come in after the newest shown.
      freezeTime('2026-12-01T12:05:00Z');
      for (const name of ['Late 1', 'Late 2']) {
        const m = await member(fx, name);
        await feed(fx).memberJoined(fx.ds.manager, m.account.id);
        await share(fx, m.account.id, { joined: true });
      }
      // Counted from the newest post shown ("Member 4").
      const afterFirst = await feed(fx).newCount(
        ana.account.id,
        encodeAfter(first.posts[0].postedAt, first.posts[0].id),
      );
      expect(afterFirst).toEqual({ count: 2 });

      expect(
        await rejectionOf(feed(fx).feed(ana.account.id, { before: 'x' })),
      ).toBeInstanceOf(BadRequestException);
    });

    it('FD-15 an admin removes a post for everyone; the daily job deletes old posts and empty cards', async () => {
      const fx = fixtures();
      const { coach, gym, ana, boris } = await world(fx);
      freezeTime('2025-11-01T10:00:00Z');
      await feed(fx).memberJoined(fx.ds.manager, boris.account.id);
      freezeTime('2026-12-01T10:00:00Z');
      await feed(fx).memberJoined(fx.ds.manager, ana.account.id);
      await share(fx, ana.account.id, { joined: true });
      const [, anaPost] = await posts(fx);

      const ids = async (id: string) =>
        (await feed(fx).feed(id)).posts.map((p) => p.id);
      expect(await ids(boris.account.id)).toContain(anaPost.id);
      await feed(fx).remove(anaPost.id);
      expect(await ids(boris.account.id)).not.toContain(anaPost.id);
      expect(await ids(ana.account.id)).toEqual([]);

      freezeTime('2026-12-02T09:00:00Z');
      const { attendance } = await fx.attend(
        ana.profile.id,
        coach.id,
        gym.id,
        CLASS_START,
      );
      // Its attendance goes without the service (a profile deleted with it).
      await fx.ds.query(`DELETE FROM attendance WHERE id = $1`, [
        attendance.id,
      ]);
      expect(await feed(fx).runDaily(new Date('2026-12-02T09:00:00Z'))).toEqual(
        { deleted: 2 },
      );
      expect((await posts(fx)).map((p) => p.id)).toEqual([anaPost.id]);
    });
  });
});

function encodeAfter(postedAt: Date, id: string): string {
  return Buffer.from(`${postedAt.toISOString()}|${id}`, 'utf8').toString(
    'base64url',
  );
}
