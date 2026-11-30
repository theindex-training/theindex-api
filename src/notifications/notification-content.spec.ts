import { AttendancePaymentStatus } from '../common/enums/attendance-payment-status.enum';
import { PlanType } from '../common/enums/plan-type.enum';
import { SubscriptionStatus } from '../common/enums/subscription-status.enum';
import {
  attendanceOutcome,
  nextNotificationsRun,
  NotifiedSubscription,
  timePassAlerts,
} from './notification-content';
import { NotificationType } from './notification-type.enum';

// 12:00 in Sofia (UTC+2) on 2026-11-09.
const NOW = new Date('2026-11-09T10:00:00.000Z');

let seq = 0;
function sub(extra: Partial<NotifiedSubscription>): NotifiedSubscription {
  seq += 1;
  return {
    id: `s-${String(seq).padStart(3, '0')}`,
    traineeId: 't-1',
    type: PlanType.PUNCH,
    status: SubscriptionStatus.ACTIVE,
    planTitle: 'Plan',
    startsAt: new Date('2026-10-01T00:00:00Z'),
    endsAt: null,
    remainingCredits: null,
    ...extra,
  };
}
const punch = (
  remainingCredits: number,
  extra: Partial<NotifiedSubscription> = {},
) =>
  sub({
    type: PlanType.PUNCH,
    planTitle: 'Punch 16',
    remainingCredits,
    status:
      remainingCredits > 0
        ? SubscriptionStatus.ACTIVE
        : SubscriptionStatus.EXHAUSTED,
    ...extra,
  });
/** A month pass ending at `endsAt` (Sofia midnight, exclusive). */
const pass = (
  startsAt: string,
  endsAt: string,
  extra: Partial<NotifiedSubscription> = {},
) =>
  sub({
    type: PlanType.TIME,
    planTitle: 'Month',
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
    ...extra,
  });

describe('attendanceOutcome (NT-01)', () => {
  it('UNPAID without a paying subscription', () => {
    expect(attendanceOutcome(null, [punch(3)], NOW)).toEqual({
      paymentStatus: AttendancePaymentStatus.UNPAID,
      level: 'UNPAID',
      subscriptionType: null,
      planTitle: null,
      creditsLeft: null,
      endsAt: null,
      daysLeft: null,
    });
  });

  it('PUNCH sums the trainings left on every active card', () => {
    const paying = punch(1);
    const other = punch(4, { planTitle: 'Punch 8' });
    const outcome = attendanceOutcome(paying.id, [paying, other], NOW);
    expect(outcome).toMatchObject({
      paymentStatus: AttendancePaymentStatus.PAID,
      subscriptionType: PlanType.PUNCH,
      planTitle: 'Punch 16',
      creditsLeft: 5,
      level: 'OK',
    });
  });

  it.each([
    [0, 'LAST'],
    [1, 'LOW'],
    [2, 'LOW'],
    [3, 'OK'],
  ])('PUNCH with %i left is %s', (left, level) => {
    const paying = punch(left);
    expect(attendanceOutcome(paying.id, [paying], NOW).level).toBe(level);
  });

  it('TIME counts the days to the last day of the latest active pass', () => {
    // Ends Nov 17 00:00 Sofia: the last day is Nov 16, 7 days from Nov 9.
    const paying = pass('2026-10-16T22:00:00Z', '2026-11-16T22:00:00Z');
    const outcome = attendanceOutcome(paying.id, [paying], NOW);
    expect(outcome).toMatchObject({
      subscriptionType: PlanType.TIME,
      planTitle: 'Month',
      endsAt: '2026-11-16T22:00:00.000Z',
      daysLeft: 7,
      level: 'LOW',
      creditsLeft: null,
    });

    const next = pass('2026-11-16T22:00:00Z', '2026-12-16T22:00:00Z');
    expect(attendanceOutcome(paying.id, [paying, next], NOW)).toMatchObject({
      endsAt: '2026-12-16T22:00:00.000Z',
      daysLeft: 37,
      level: 'OK',
    });
  });

  it('TIME on its last day is LAST', () => {
    // Ends Nov 10 00:00 Sofia: today, Nov 9, is the last day.
    const paying = pass('2026-10-09T21:00:00Z', '2026-11-09T22:00:00Z');
    expect(attendanceOutcome(paying.id, [paying], NOW)).toMatchObject({
      daysLeft: 0,
      level: 'LAST',
    });
  });

  it('TIME that has ended since (attendance registered late) is ENDED', () => {
    const paying = pass('2026-10-01T22:00:00Z', '2026-11-01T22:00:00Z', {
      status: SubscriptionStatus.EXHAUSTED,
    });
    expect(attendanceOutcome(paying.id, [paying], NOW)).toMatchObject({
      endsAt: '2026-11-01T22:00:00.000Z',
      daysLeft: null,
      level: 'ENDED',
    });
  });
});

describe('timePassAlerts (NT-02)', () => {
  const types = (subs: NotifiedSubscription[], now = NOW) =>
    timePassAlerts(subs, now).map((a) => [a.subscriptionId, a.type]);

  it('ENDING from 7 days left, LAST_DAY on the last day, nothing earlier', () => {
    const sevenLeft = pass('2026-10-16T22:00:00Z', '2026-11-16T22:00:00Z', {
      traineeId: 'a',
    });
    const eightLeft = pass('2026-10-17T22:00:00Z', '2026-11-17T22:00:00Z', {
      traineeId: 'b',
    });
    const lastDay = pass('2026-10-09T21:00:00Z', '2026-11-09T22:00:00Z', {
      traineeId: 'c',
    });
    expect(types([sevenLeft, eightLeft, lastDay])).toEqual([
      [sevenLeft.id, NotificationType.SUBSCRIPTION_ENDING],
      [lastDay.id, NotificationType.SUBSCRIPTION_LAST_DAY],
    ]);
  });

  it('ENDED within 3 days of the end, whether the job marked it EXHAUSTED or not', () => {
    const lately = pass('2026-10-07T21:00:00Z', '2026-11-07T22:00:00Z', {
      traineeId: 'a',
      status: SubscriptionStatus.EXHAUSTED,
    });
    const notYetMarked = pass('2026-10-08T21:00:00Z', '2026-11-08T22:00:00Z', {
      traineeId: 'b',
    });
    const longAgo = pass('2026-10-05T21:00:00Z', '2026-11-05T22:00:00Z', {
      traineeId: 'c',
      status: SubscriptionStatus.EXHAUSTED,
    });
    const cancelled = pass('2026-10-08T21:00:00Z', '2026-11-08T22:00:00Z', {
      traineeId: 'd',
      status: SubscriptionStatus.CANCELLED,
    });
    expect(types([lately, notYetMarked, longAgo, cancelled])).toEqual([
      [lately.id, NotificationType.SUBSCRIPTION_ENDED],
      [notYetMarked.id, NotificationType.SUBSCRIPTION_ENDED],
    ]);
  });

  it('a day-based pass ending at 02:00 gets its last notice the day before (the job runs at 08:00)', () => {
    // Sold with a date-only start (Nov 1 02:00 Sofia), 30 days: ends Dec 1 02:00 Sofia.
    const daysPass = pass('2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z');
    const at8 = (day: string) => new Date(`${day}T06:00:00Z`);
    expect(types([daysPass], at8('2026-11-29'))).toEqual([
      [daysPass.id, NotificationType.SUBSCRIPTION_ENDING],
    ]);
    expect(types([daysPass], at8('2026-11-30'))).toEqual([
      [daysPass.id, NotificationType.SUBSCRIPTION_LAST_DAY],
    ]);
    expect(types([daysPass], at8('2026-12-01'))).toEqual([
      [daysPass.id, NotificationType.SUBSCRIPTION_ENDED],
    ]);
  });

  it('nothing when a later pass or a card with trainings left follows it', () => {
    const ending = pass('2026-10-16T22:00:00Z', '2026-11-16T22:00:00Z');
    const nextPass = pass('2026-11-16T22:00:00Z', '2026-12-16T22:00:00Z');
    expect(types([ending, nextPass])).toEqual([]);

    const card = punch(3);
    expect(types([ending, card])).toEqual([]);

    const usedUp = punch(0);
    expect(types([ending, usedUp])).toEqual([
      [ending.id, NotificationType.SUBSCRIPTION_ENDING],
    ]);
  });

  it('two passes ending together give one notification', () => {
    const a = pass('2026-10-16T22:00:00Z', '2026-11-16T22:00:00Z');
    const b = pass('2026-10-20T22:00:00Z', '2026-11-16T22:00:00Z');
    expect(types([a, b])).toEqual([
      [a.id, NotificationType.SUBSCRIPTION_ENDING],
    ]);
  });

  it('nothing for short passes (under 14 days) or passes that have not started', () => {
    const week = pass('2026-11-04T22:00:00Z', '2026-11-11T22:00:00Z');
    const day = pass('2026-11-08T22:00:00Z', '2026-11-10T00:00:00Z', {
      traineeId: 'b',
    });
    const future = pass('2026-11-10T22:00:00Z', '2026-11-16T22:00:00Z', {
      traineeId: 'c',
    });
    expect(types([week, day, future])).toEqual([]);
  });

  it('keeps each trainee apart', () => {
    const mine = pass('2026-10-16T22:00:00Z', '2026-11-16T22:00:00Z', {
      traineeId: 'a',
    });
    const theirs = pass('2026-11-16T22:00:00Z', '2026-12-16T22:00:00Z', {
      traineeId: 'b',
    });
    expect(types([mine, theirs])).toEqual([
      [mine.id, NotificationType.SUBSCRIPTION_ENDING],
    ]);
  });
});

describe('nextNotificationsRun (NT-03)', () => {
  it('is the next 08:00 Europe/Sofia', () => {
    expect(nextNotificationsRun(new Date('2026-11-09T05:59:00Z'))).toEqual(
      new Date('2026-11-09T06:00:00Z'),
    );
    expect(nextNotificationsRun(new Date('2026-11-09T06:00:00Z'))).toEqual(
      new Date('2026-11-10T06:00:00Z'),
    );
    // Summer time (UTC+3).
    expect(nextNotificationsRun(new Date('2026-07-01T12:00:00Z'))).toEqual(
      new Date('2026-07-02T05:00:00Z'),
    );
  });
});
