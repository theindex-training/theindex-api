import { NotFoundException } from '@nestjs/common';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationEntity } from '../notifications/notification.entity';
import { ScheduleWeekStatus } from '../schedules/enums/schedule-week-status.enum';
import {
  ScheduleBookingEntity,
  ScheduleSlotEntity,
  ScheduleWeekEntity,
} from '../schedules/schedule.entity';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import { AchievementMeasure, BadgeKind } from './badge-enums';
import {
  BadgeEntity,
  MonthlyBadgeTargetEntity,
  TraineeBadgeEntity,
} from './badge.entity';
import { BadgesService } from './badges.service';

/**
 * BDG-30..: badges against the real attendance service and the test database. Badges start on
 * 2027-01-01 (the default launch day).
 */
describe('BadgesService (integration)', () => {
  const fixtures = setupIntegrationSuite();
  const badges = (fx: Fixtures) => fx.moduleRef.get(BadgesService);

  let seq = 0;
  async function world(fx: Fixtures, name = 'Ana') {
    const [trainee, coach, gym] = await Promise.all([
      fx.trainee(name),
      fx.trainer(`Coach ${name}`),
      fx.location(`Gym ${name}`),
    ]);
    seq += 1;
    const account = await fx.ds.getRepository(AccountEntity).save({
      email: `badges-${seq}@example.com`,
      passwordHash: null,
      role: AccountRole.TRAINEE,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      traineeProfileId: trainee.id,
    });
    return { trainee, coach, gym, account };
  }

  /** `n` trainings on consecutive days of a month, 19:00 Sofia (17:00 UTC in winter). */
  async function trainDays(
    fx: Fixtures,
    w: Awaited<ReturnType<typeof world>>,
    month: string,
    n: number,
    firstDay = 1,
  ) {
    for (let i = 0; i < n; i++) {
      const day = String(firstDay + i).padStart(2, '0');
      await fx.attend(
        w.trainee.id,
        w.coach.id,
        w.gym.id,
        `${month}-${day}T17:00:00.000Z`,
      );
    }
  }

  const notificationsOf = (fx: Fixtures, accountId: string) =>
    fx.ds.getRepository(NotificationEntity).find({
      where: { accountId },
      order: { createdAt: 'ASC' },
    });

  const earnedOf = (fx: Fixtures, traineeId: string) =>
    fx.ds.getRepository(TraineeBadgeEntity).find({
      where: { traineeId },
      order: { earnedAt: 'ASC', level: 'ASC' },
    });

  async function setUp(fx: Fixtures) {
    await badges(fx).seedLibrary();
  }

  it('BDG-30 before the launch day nothing is earned; December prepares the launch year’s challenges', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    freezeTime('2026-12-10T10:00:00Z');
    await trainDays(fx, w, '2026-12', 3);

    expect(await earnedOf(fx, w.trainee.id)).toEqual([]);
    const run = await badges(fx).runDaily(new Date('2026-12-10T10:00:00Z'));
    expect(run).toEqual({ challenges: 12, trainees: 0, earned: 0 });
    const months = await fx.ds.getRepository(BadgeEntity).find({
      where: { kind: BadgeKind.MONTHLY },
      order: { year: 'ASC', month: 'ASC' },
    });
    expect(months.map((m) => [m.year, m.month])).toEqual(
      Array.from({ length: 12 }, (_, i) => [2027, i + 1]),
    );
    expect(months[0]).toMatchObject({
      targetFloor: 4,
      targetStep: 2,
      targetCeiling: 10,
    });

    const overview = await badges(fx).overview(w.trainee.id);
    expect(overview.launched).toBe(false);
    expect(overview.month).toBeNull();
    expect(overview.toClaim).toBe(0);
  });

  it('BDG-31 on the launch day the history earns its badges with their real dates, in one notification', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    freezeTime('2026-10-01T10:00:00Z');
    await trainDays(fx, w, '2026-10', 6);
    await trainDays(fx, w, '2026-12', 5);

    freezeTime('2026-12-31T22:10:00Z'); // Jan 1, 00:10 Sofia
    const run = await badges(fx).runDaily(new Date());
    expect(run.trainees).toBe(1);

    const earned = await earnedOf(fx, w.trainee.id);
    const grind = await fx.ds.getRepository(BadgeEntity).findOneByOrFail({
      measure: AchievementMeasure.TRAININGS,
    });
    expect(
      earned
        .filter((e) => e.badgeId === grind.id)
        .map((e) => [e.level, e.earnedAt.toISOString(), e.claimedAt]),
    ).toEqual([
      [1, '2026-10-01T17:00:00.000Z', null],
      [2, '2026-12-04T17:00:00.000Z', null], // the 10th training
    ]);

    // January's target: usual of Oct–Dec without the empty November (lower of 5 and 6) + 2.
    const target = await fx.ds
      .getRepository(MonthlyBadgeTargetEntity)
      .findOneByOrFail({ traineeId: w.trainee.id });
    expect(target).toMatchObject({ baseline: 5, target: 7 });

    const notes = (await notificationsOf(fx, w.account.id)).filter(
      (n) => n.type !== NotificationType.ATTENDANCE_REGISTERED,
    );
    expect(notes.map((n) => n.type).sort()).toEqual([
      NotificationType.BADGES_EARNED,
      NotificationType.MONTHLY_CHALLENGE_STARTED,
    ]);
    const grouped = notes.find(
      (n) => n.type === NotificationType.BADGES_EARNED,
    )!;
    expect(grouped.params['count']).toBe(earned.length);
    expect([...(grouped.params['badgeIds'] as string[])].sort()).toEqual(
      earned.map((e) => e.id).sort(),
    );
    expect(
      notes.find((n) => n.type === NotificationType.MONTHLY_CHALLENGE_STARTED)!
        .params,
    ).toEqual({
      year: 2027,
      month: 1,
      target: 7,
      goal: 'TRAININGS',
      percent: null,
      weeklyTrainings: null,
    });

    // Running again changes nothing.
    await badges(fx).runDaily(new Date());
    expect(await earnedOf(fx, w.trainee.id)).toHaveLength(earned.length);
    expect(await notificationsOf(fx, w.account.id)).toHaveLength(
      11 + 2, // the trainings' own, and the two above
    );
  });

  it('BDG-32 saving attendance earns the month at its target, with its own notification', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    freezeTime('2027-01-01T08:00:00Z');
    await badges(fx).runDaily(new Date());
    await trainDays(fx, w, '2027-01', 3, 2); // Jan 2–4: Grind levels 1, no month yet

    let overview = await badges(fx).overview(w.trainee.id);
    expect(overview.month).toMatchObject({
      year: 2027,
      month: 1,
      target: 4,
      baseline: 0,
      count: 3,
      earned: null,
    });

    freezeTime('2027-01-05T18:00:00Z');
    await trainDays(fx, w, '2027-01', 1, 5);
    overview = await badges(fx).overview(w.trainee.id);
    expect(overview.month!.count).toBe(4);
    expect(overview.month!.earned!.earnedAt.toISOString()).toBe(
      '2027-01-05T17:00:00.000Z',
    );
    // Monthly wins: the first month won.
    const hunter = overview.achievements.find(
      (a) => a.measure === AchievementMeasure.MONTHLY_WINS,
    )!;
    expect(hunter.value).toBe(1);
    expect(hunter.levels[0].earned).not.toBeNull();

    const notes = await notificationsOf(fx, w.account.id);
    const earnedNotes = notes.filter((n) =>
      [NotificationType.BADGE_EARNED, NotificationType.BADGES_EARNED].includes(
        n.type,
      ),
    );
    // Sat Jan 2: Grind level 1; Mon Jan 4: two weeks in a row (Unbroken level 1); Tue Jan 5: the
    // month and Month Hunter together.
    expect(earnedNotes.map((n) => n.type)).toEqual([
      NotificationType.BADGE_EARNED,
      NotificationType.BADGE_EARNED,
      NotificationType.BADGES_EARNED,
    ]);
    expect(earnedNotes[2].params).toMatchObject({ count: 2 });
    expect(earnedNotes[2].params['badgeIds']).toHaveLength(2);
    expect(earnedNotes[0].params).toMatchObject({
      kind: BadgeKind.ACHIEVEMENT,
      name: 'The Grind',
      level: 1,
      material: 'CHALK',
      threshold: 1,
      measure: AchievementMeasure.TRAININGS,
    });
  });

  it('BDG-33 deleting attendance takes back an unclaimed badge and its notification; a claimed one stays', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    freezeTime('2027-01-10T08:00:00Z');
    const first = await fx.attend(
      w.trainee.id,
      w.coach.id,
      w.gym.id,
      '2027-01-09T17:00:00.000Z',
    );
    const [grind1] = await earnedOf(fx, w.trainee.id);
    expect(grind1.level).toBe(1);

    await fx.attendance.remove(first.attendance.id);
    expect(await earnedOf(fx, w.trainee.id)).toEqual([]);
    expect(
      (await notificationsOf(fx, w.account.id)).filter(
        (n) => n.type === NotificationType.BADGE_EARNED,
      ),
    ).toEqual([]);

    const again = await fx.attend(
      w.trainee.id,
      w.coach.id,
      w.gym.id,
      '2027-01-09T17:00:00.000Z',
    );
    const [row] = await earnedOf(fx, w.trainee.id);
    await badges(fx).claim(w.trainee.id, row.id);
    await fx.attendance.remove(again.attendance.id);
    const kept = await earnedOf(fx, w.trainee.id);
    expect(kept.map((k) => k.id)).toEqual([row.id]);
    expect(kept[0].claimedAt).not.toBeNull();
  });

  it('BDG-34 claiming: one, then all; the notifications are read once nothing is left; 404 for someone else’s', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    const other = await world(fx, 'Bob');
    freezeTime('2026-11-01T10:00:00Z');
    await trainDays(fx, w, '2026-11', 12);
    freezeTime('2027-01-01T08:00:00Z');
    await badges(fx).runDaily(new Date());

    const earned = await earnedOf(fx, w.trainee.id);
    expect(earned.length).toBeGreaterThan(2);
    expect((await badges(fx).overview(w.trainee.id)).toClaim).toBe(
      earned.length,
    );

    const rejected = await rejectionOf(
      badges(fx).claim(other.trainee.id, earned[0].id),
    );
    expect(rejected).toBeInstanceOf(NotFoundException);

    const one = await badges(fx).claim(w.trainee.id, earned[0].id);
    expect(one).toMatchObject({
      id: earned[0].id,
      badgeId: earned[0].badgeId,
      level: earned[0].level,
    });
    expect(one.claimedAt).toBeInstanceOf(Date);
    // Claiming again keeps the first claim.
    const twice = await badges(fx).claim(w.trainee.id, earned[0].id);
    expect(twice.claimedAt).toEqual(one.claimedAt);

    const unread = async () =>
      (await notificationsOf(fx, w.account.id)).filter(
        (n) => n.type === NotificationType.BADGES_EARNED && !n.readAt,
      ).length;
    expect(await unread()).toBe(1);

    const all = await badges(fx).claimAll(w.trainee.id);
    expect(all.claimed.map((c) => c.id)).toEqual(
      earned.slice(1).map((e) => e.id),
    );
    expect(await unread()).toBe(0);
    expect((await badges(fx).overview(w.trainee.id)).toClaim).toBe(0);
    expect((await badges(fx).claimAll(w.trainee.id)).claimed).toEqual([]);
  });

  it('BDG-35 a booking kept is a booked training attended at its gym and start', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    const time = await fx.ds
      .getRepository(TrainingTimeEntity)
      .save({ startTime: '19:00', endTime: '20:00' });
    const week = await fx.ds.getRepository(ScheduleWeekEntity).save({
      gymId: w.gym.id,
      weekStart: '2027-01-04',
      status: ScheduleWeekStatus.PUBLISHED,
    });
    const slot = (date: string) =>
      fx.ds.getRepository(ScheduleSlotEntity).save({
        weekId: week.id,
        date,
        trainingTimeId: time.id,
        trainerId: w.coach.id,
      });
    const [kept, missed] = await Promise.all([
      slot('2027-01-05'),
      slot('2027-01-06'),
    ]);
    await fx.ds.getRepository(ScheduleBookingEntity).save([
      { slotId: kept.id, traineeId: w.trainee.id },
      { slotId: missed.id, traineeId: w.trainee.id },
    ]);

    freezeTime('2027-01-07T10:00:00Z');
    // 19:00 Sofia on Jan 5: the booked training; Jan 7 at 19:00: a walk-in.
    await fx.attend(
      w.trainee.id,
      w.coach.id,
      w.gym.id,
      '2027-01-05T17:00:00.000Z',
    );
    await fx.attend(
      w.trainee.id,
      w.coach.id,
      w.gym.id,
      '2027-01-07T17:00:00.000Z',
    );

    const overview = await badges(fx).overview(w.trainee.id);
    const promise = overview.achievements.find(
      (a) => a.measure === AchievementMeasure.BOOKINGS_KEPT,
    )!;
    expect(promise.value).toBe(1);
    expect(promise.levels[0].earned!.earnedAt.toISOString()).toBe(
      '2027-01-05T17:00:00.000Z',
    );
    const streak = overview.achievements.find(
      (a) => a.measure === AchievementMeasure.WEEK_STREAK,
    )!;
    expect(streak).toMatchObject({ value: 1, current: 1 });
  });

  it('BDG-36 the share of active trainees with each level', async () => {
    const fx = fixtures();
    await setUp(fx);
    const a = await world(fx, 'Ana');
    await world(fx, 'Bob');
    await world(fx, 'Cid');
    await fx.trainee('Gone', { isActive: false });
    freezeTime('2027-01-10T08:00:00Z');
    await trainDays(fx, a, '2027-01', 1, 9);

    const overview = await badges(fx).overview(a.trainee.id);
    const grind = overview.achievements.find(
      (x) => x.measure === AchievementMeasure.TRAININGS,
    )!;
    expect(grind.levels.map((l) => l.earnedByPercent).slice(0, 2)).toEqual([
      33, 0,
    ]);
  });

  it('BDG-37 the starter achievements are added once; an unknown trainee is 404', async () => {
    const fx = fixtures();
    expect(await badges(fx).seedLibrary()).toBe(4);
    expect(await badges(fx).seedLibrary()).toBe(0);
    const rejected = await rejectionOf(
      badges(fx).overview('00000000-0000-4000-8000-000000000000'),
    );
    expect(rejected).toBeInstanceOf(NotFoundException);
  });

  it('BDG-38 December creates the next year, each month with the latest month’s rule', async () => {
    const fx = fixtures();
    freezeTime('2027-01-15T08:00:00Z');
    expect(await badges(fx).ensureChallenges(new Date())).toBe(12);
    expect(
      await badges(fx).ensureChallenges(new Date('2027-06-10T08:00:00Z')),
    ).toBe(0);
    await fx.ds
      .getRepository(BadgeEntity)
      .update(
        { kind: BadgeKind.MONTHLY, year: 2027, month: 12 },
        { targetCeiling: 12 },
      );
    expect(
      await badges(fx).ensureChallenges(new Date('2027-12-10T08:00:00Z')),
    ).toBe(12);
    const next = await fx.ds.getRepository(BadgeEntity).find({
      where: { kind: BadgeKind.MONTHLY, year: 2028 },
    });
    expect(next).toHaveLength(12);
    expect(next.every((m) => m.targetCeiling === 12)).toBe(true);
  });

  it('BDG-39 a badge taken back leaves the "N badges" notification with what is left', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    freezeTime('2026-11-01T10:00:00Z');
    const first = await fx.attend(
      w.trainee.id,
      w.coach.id,
      w.gym.id,
      '2026-11-02T17:00:00.000Z',
    );
    await trainDays(fx, w, '2026-11', 9, 10); // Nov 10–18: 10 in all
    freezeTime('2027-01-01T08:00:00Z');
    await badges(fx).runDaily(new Date());
    const grouped = async () =>
      fx.ds.getRepository(NotificationEntity).findOne({
        where: {
          accountId: w.account.id,
          type: NotificationType.BADGES_EARNED,
        },
      });
    const before = (await grouped())!;
    const count = before.params['count'] as number;
    expect(count).toBeGreaterThan(2);

    // The Monday Nov 2 training goes: The Grind's level 2 (10 trainings) and Unbroken's level 2
    // (3 weeks in a row: Nov 2–8, 9–15, 16–22) are taken back.
    await fx.attendance.remove(first.attendance.id);
    const after = (await grouped())!;
    expect(after.id).toBe(before.id);
    expect(after.params['count']).toBe(count - 2);
    expect(after.params['badgeIds']).toHaveLength(count - 2);
    const left = await earnedOf(fx, w.trainee.id);
    expect(after.params['badgeIds']).toEqual(
      expect.arrayContaining(left.map((e) => e.id)),
    );
  });

  it('BDG-40 a claim waits while the trainee’s badges are being worked out', async () => {
    const fx = fixtures();
    await setUp(fx);
    const w = await world(fx);
    freezeTime('2027-01-10T08:00:00Z');
    await fx.attend(
      w.trainee.id,
      w.coach.id,
      w.gym.id,
      '2027-01-09T17:00:00.000Z',
    );
    const [row] = await earnedOf(fx, w.trainee.id);

    const holder = fx.ds.createQueryRunner();
    await holder.connect();
    await holder.startTransaction();
    await holder.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `badges:${w.trainee.id}`,
    ]);
    let claimed = false;
    const claim = badges(fx)
      .claim(w.trainee.id, row.id)
      .then(() => (claimed = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(claimed).toBe(false);
    await holder.commitTransaction();
    await holder.release();
    await claim;
    expect(claimed).toBe(true);
  });
});
