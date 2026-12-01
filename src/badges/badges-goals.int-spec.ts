import { freezeTime } from '../../test/int/clock';
import { Fixtures } from '../../test/int/fixtures';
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
import { BadgeKind } from './badge-enums';
import { BadgeEntity, TraineeBadgeEntity } from './badge.entity';
import { BadgesService } from './badges.service';
import { MonthlyGoal } from './monthly-goals';

/**
 * BDG-41..: the months' goals, the year's Grand Slam and the last-week reminder, against the real
 * attendance service and the test database. Badges start on 2027-01-01.
 */
describe('Badges: goals, Grand Slam and reminders (integration)', () => {
  const fixtures = setupIntegrationSuite();
  const badges = (fx: Fixtures) => fx.moduleRef.get(BadgesService);

  let seq = 0;
  async function world(fx: Fixtures) {
    const [trainee, coach, gym] = await Promise.all([
      fx.trainee('Ana'),
      fx.trainer('Coach'),
      fx.location('Gym'),
    ]);
    seq += 1;
    const account = await fx.ds.getRepository(AccountEntity).save({
      email: `goals-${seq}@example.com`,
      passwordHash: null,
      role: AccountRole.TRAINEE,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      traineeProfileId: trainee.id,
    });
    return { trainee, coach, gym, account };
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** Sets a 2027 month's goal and rule (the challenges must exist). */
  const setMonth = (
    fx: Fixtures,
    month: number,
    fields: Partial<BadgeEntity>,
  ) =>
    fx.ds
      .getRepository(BadgeEntity)
      .update({ kind: BadgeKind.MONTHLY, year: 2027, month }, fields);

  /** 2027 with only the given months active (the others switched off). */
  async function onlyMonths(fx: Fixtures, months: number[]) {
    for (let month = 1; month <= 12; month++) {
      await setMonth(fx, month, { isActive: months.includes(month) });
    }
  }

  /** A training at 19:00 Sofia (17:00 UTC in winter) on a 2027 day. */
  const at = (day: string) => `2027-${day}T17:00:00.000Z`;
  const attend = (fx: Fixtures, w: World, day: string) =>
    fx.attend(w.trainee.id, w.coach.id, w.gym.id, at(day));

  /** Books the 19:00 training of each day (a published week of the gym). */
  async function book(
    fx: Fixtures,
    w: World,
    weekStart: string,
    days: string[],
  ) {
    const time = await fx.ds
      .getRepository(TrainingTimeEntity)
      .save({ startTime: '19:00', endTime: '20:00' });
    const week = await fx.ds.getRepository(ScheduleWeekEntity).save({
      gymId: w.gym.id,
      weekStart,
      status: ScheduleWeekStatus.PUBLISHED,
    });
    for (const day of days) {
      const slot = await fx.ds.getRepository(ScheduleSlotEntity).save({
        weekId: week.id,
        date: `2027-${day}`,
        trainingTimeId: time.id,
        trainerId: w.coach.id,
      });
      await fx.ds
        .getRepository(ScheduleBookingEntity)
        .save({ slotId: slot.id, traineeId: w.trainee.id });
    }
  }

  const earnedBadges = async (fx: Fixtures, w: World) => {
    const rows = await fx.ds
      .getRepository(TraineeBadgeEntity)
      .find({ where: { traineeId: w.trainee.id }, relations: { badge: true } });
    return rows.map((r) => ({
      kind: r.badge!.kind,
      month: r.badge!.month,
      earnedAt: r.earnedAt.toISOString(),
    }));
  };

  const notes = (fx: Fixtures, w: World, type: NotificationType) =>
    fx.ds
      .getRepository(NotificationEntity)
      .find({ where: { accountId: w.account.id, type } });

  async function prepare(fx: Fixtures) {
    freezeTime('2027-01-01T08:00:00Z');
    await badges(fx).ensureChallenges(new Date());
  }

  it('BDG-41 "booked and came": only trainings that kept a booking count, from a personal target', async () => {
    const fx = fixtures();
    await prepare(fx);
    await onlyMonths(fx, [1]);
    await setMonth(fx, 1, {
      goal: MonthlyGoal.BOOKINGS_KEPT,
      targetFloor: 2,
      targetCeiling: 6,
    });
    const w = await world(fx);
    await book(fx, w, '2027-01-04', ['01-05', '01-07']);

    freezeTime('2027-01-08T10:00:00Z');
    await attend(fx, w, '01-04'); // a walk-in
    await attend(fx, w, '01-05'); // booked
    expect(await earnedBadges(fx, w)).not.toContainEqual(
      expect.objectContaining({ kind: BadgeKind.MONTHLY }),
    );
    await attend(fx, w, '01-07'); // booked: the second kept booking

    const overview = await badges(fx).overview(w.trainee.id, new Date());
    expect(overview.month).toMatchObject({
      goal: MonthlyGoal.BOOKINGS_KEPT,
      target: 2,
      baseline: 0,
      count: 2,
      trainings: 3,
      kept: 2,
    });
    expect(overview.month!.earned!.earnedAt.toISOString()).toBe(at('01-07'));
  });

  it('BDG-42 "book ahead" is judged when the month is over; "steady weeks" when the weeks are', async () => {
    const fx = fixtures();
    await prepare(fx);
    await onlyMonths(fx, [1, 2]);
    await setMonth(fx, 1, {
      goal: MonthlyGoal.BOOKED_SHARE,
      targetFloor: 2,
      targetPercent: 60,
    });
    await setMonth(fx, 2, {
      goal: MonthlyGoal.STEADY_WEEKS,
      weeklyTrainings: 2,
      weeksOff: 3,
    });
    const w = await world(fx);
    await book(fx, w, '2027-01-04', ['01-05', '01-07']);

    freezeTime('2027-01-20T10:00:00Z');
    await attend(fx, w, '01-05');
    await attend(fx, w, '01-07');
    await attend(fx, w, '01-12'); // walk-in: 2 of 3 booked, 67%
    let overview = await badges(fx).overview(w.trainee.id, new Date());
    expect(overview.month).toMatchObject({
      goal: MonthlyGoal.BOOKED_SHARE,
      target: 2,
      count: 2,
      trainings: 3,
      share: 67,
      percent: 60,
      earned: null,
    });

    // February's first day: January is over and won, at its last training.
    freezeTime('2027-01-31T22:10:00Z');
    await badges(fx).runDaily(new Date());
    expect(await earnedBadges(fx, w)).toContainEqual({
      kind: BadgeKind.MONTHLY,
      month: 1,
      earnedAt: at('01-12'),
    });

    // February has 4 weeks; 3 may be missed: one week with 2 trainings wins it.
    freezeTime('2027-02-05T10:00:00Z');
    await attend(fx, w, '02-01');
    await attend(fx, w, '02-03');
    overview = await badges(fx).overview(w.trainee.id, new Date());
    expect(overview.month).toMatchObject({
      goal: MonthlyGoal.STEADY_WEEKS,
      target: 1,
      count: 1,
      weeks: 4,
      weeklyTrainings: 2,
    });
    expect(overview.month!.earned!.earnedAt.toISOString()).toBe(at('02-03'));
  });

  it('BDG-43 the Grand Slam is won with every active month of the year, at the last of them', async () => {
    const fx = fixtures();
    await prepare(fx);
    await onlyMonths(fx, [1, 2]);
    for (const month of [1, 2]) {
      await setMonth(fx, month, { targetFloor: 1, targetCeiling: 1 });
    }
    const w = await world(fx);

    freezeTime('2027-01-10T10:00:00Z');
    await attend(fx, w, '01-09');
    let overview = await badges(fx).overview(w.trainee.id, new Date());
    expect(overview.grandSlams).toHaveLength(1);
    expect(overview.grandSlams[0]).toMatchObject({
      year: 2027,
      name: 'Grand Slam 2027',
      status: 'ON_TRACK',
      won: 1,
      total: 2,
      earned: null,
    });
    expect(overview.grandSlams[0].months.map((m) => m.state)).toEqual([
      'WON',
      'UPCOMING',
      ...Array<string>(10).fill('OFF'),
    ]);

    freezeTime('2027-02-03T10:00:00Z');
    await attend(fx, w, '02-02');
    expect(await earnedBadges(fx, w)).toContainEqual({
      kind: BadgeKind.YEARLY,
      month: null,
      earnedAt: at('02-02'),
    });
    overview = await badges(fx).overview(w.trainee.id, new Date());
    expect(overview.grandSlams[0]).toMatchObject({ status: 'WON', won: 2 });
  });

  it('BDG-44 a missed month puts the Grand Slam out of reach, and shows which', async () => {
    const fx = fixtures();
    await prepare(fx);
    await onlyMonths(fx, [1, 2, 3]);
    const w = await world(fx);
    // January's target is set (4 for someone new); nothing is trained in it.
    await badges(fx).refreshTrainee(w.trainee.id, new Date());

    freezeTime('2027-02-03T10:00:00Z');
    const overview = await badges(fx).overview(w.trainee.id, new Date());
    expect(overview.grandSlams[0]).toMatchObject({
      status: 'OUT_OF_REACH',
      won: 0,
      total: 3,
    });
    expect(
      overview.grandSlams[0].months.slice(0, 3).map((m) => m.state),
    ).toEqual(['MISSED', 'CURRENT', 'UPCOMING']);
  });

  it('BDG-45 the last week reminds once while the month can be won, naming the Grand Slam in reach', async () => {
    const fx = fixtures();
    await prepare(fx);
    await setMonth(fx, 1, { targetFloor: 3, targetCeiling: 3 });
    const w = await world(fx);
    freezeTime('2027-01-10T10:00:00Z');
    await attend(fx, w, '01-09');

    // Jan 24: 8 days left, too early.
    freezeTime('2027-01-24T08:00:00Z');
    await badges(fx).runDaily(new Date());
    expect(
      await notes(fx, w, NotificationType.MONTHLY_CHALLENGE_LAST_WEEK),
    ).toEqual([]);

    // Jan 25: the last 7 days; 2 to go.
    freezeTime('2027-01-25T08:00:00Z');
    await badges(fx).runDaily(new Date());
    await badges(fx).runDaily(new Date());
    const sent = await notes(
      fx,
      w,
      NotificationType.MONTHLY_CHALLENGE_LAST_WEEK,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].params).toEqual({
      year: 2027,
      month: 1,
      goal: MonthlyGoal.TRAININGS,
      target: 3,
      count: 1,
      trainings: 1,
      share: null,
      percent: null,
      weeklyTrainings: null,
      daysLeft: 7,
      grandSlam: 'Grand Slam 2027',
    });
  });

  it('BDG-46 no reminder once the month can’t be won any more, nor after it is won; no Grand Slam once out of reach', async () => {
    const fx = fixtures();
    await prepare(fx);
    await setMonth(fx, 1, { targetFloor: 10, targetCeiling: 10 });
    await setMonth(fx, 2, { targetFloor: 1, targetCeiling: 2 });
    const lazy = await world(fx);
    const keen = await world(fx);

    // Jan 26: 6 days left, and 10 to go for the one who hasn't trained.
    freezeTime('2027-01-26T08:00:00Z');
    await badges(fx).runDaily(new Date());
    expect(
      await notes(fx, lazy, NotificationType.MONTHLY_CHALLENGE_LAST_WEEK),
    ).toEqual([]);

    // February: the keen one wins at once; the lazy one, with January missed, is reminded
    // without the Grand Slam.
    freezeTime('2027-02-01T10:00:00Z');
    await badges(fx).runDaily(new Date());
    await attend(fx, keen, '02-01');
    await attend(fx, keen, '02-02');
    freezeTime('2027-02-22T08:00:00Z');
    await badges(fx).runDaily(new Date());
    expect(
      await notes(fx, keen, NotificationType.MONTHLY_CHALLENGE_LAST_WEEK),
    ).toEqual([]);
    const lazyNotes = await notes(
      fx,
      lazy,
      NotificationType.MONTHLY_CHALLENGE_LAST_WEEK,
    );
    expect(lazyNotes).toHaveLength(1);
    expect(lazyNotes[0].params).toMatchObject({
      month: 2,
      daysLeft: 7,
      grandSlam: null,
    });
  });
});
