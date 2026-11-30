import { addDays } from '../settlements/settlement-periods';
import {
  fromGymLocalToUtc,
  gymLocalDaysBetween,
  toGymLocalDate,
} from '../attendance/attendance-timezone.util';
import { LOW_CREDITS, LOW_DAYS } from '../attendance/attendance-preview';
import { AttendancePaymentStatus } from '../common/enums/attendance-payment-status.enum';
import { PlanType } from '../common/enums/plan-type.enum';
import { SubscriptionStatus } from '../common/enums/subscription-status.enum';
import { timePassLastInstant } from '../subscriptions/time-pass-end';
import { NotificationType } from './notification-type.enum';

const DAY_MS = 24 * 60 * 60 * 1000;

/** One of the trainee's subscriptions, as the notification rules read it. */
export type NotifiedSubscription = {
  id: string;
  traineeId: string;
  type: PlanType;
  status: SubscriptionStatus;
  planTitle: string;
  startsAt: Date;
  endsAt: Date | null;
  remainingCredits: number | null;
};

/**
 * How close the trainee is to the end of what they paid for, once the training is saved. The
 * attendance preview's levels (`attendance-preview.ts`), plus `ENDED` for a training a time pass
 * paid that has ended since (attendance registered late).
 */
export type AttendanceLevel = 'UNPAID' | 'ENDED' | 'LAST' | 'LOW' | 'OK';

/** What an `ATTENDANCE_REGISTERED` notification says is left. */
export type AttendanceOutcome = {
  paymentStatus: AttendancePaymentStatus;
  level: AttendanceLevel;
  subscriptionType: PlanType | null;
  planTitle: string | null;
  /** PUNCH: trainings left over all the trainee's active punch cards. */
  creditsLeft: number | null;
  /** TIME: the latest end of the trainee's active time passes (exclusive, ISO). */
  endsAt: string | null;
  /** TIME: Europe/Sofia days from `now` to the pass's last day (0 = today), never below 0. */
  daysLeft: number | null;
};

/**
 * What is left after a training, as the attendance preview counts it: the paying subscription's
 * type decides. PUNCH sums the credits of the active cards (0 = that was the last one); TIME takes
 * the latest end of the active passes. `subscriptions` are the trainee's, read after the save.
 */
export function attendanceOutcome(
  payingSubscriptionId: string | null,
  subscriptions: NotifiedSubscription[],
  now: Date,
): AttendanceOutcome {
  const paying = payingSubscriptionId
    ? subscriptions.find((s) => s.id === payingSubscriptionId)
    : undefined;
  if (!paying) {
    return {
      paymentStatus: AttendancePaymentStatus.UNPAID,
      level: 'UNPAID',
      subscriptionType: null,
      planTitle: null,
      creditsLeft: null,
      endsAt: null,
      daysLeft: null,
    };
  }

  if (paying.type === PlanType.PUNCH) {
    const creditsLeft = subscriptions
      .filter(
        (s) =>
          s.type === PlanType.PUNCH &&
          s.status === SubscriptionStatus.ACTIVE &&
          (s.remainingCredits ?? 0) > 0,
      )
      .reduce((sum, s) => sum + (s.remainingCredits ?? 0), 0);
    return {
      paymentStatus: AttendancePaymentStatus.PAID,
      level:
        creditsLeft === 0 ? 'LAST' : creditsLeft <= LOW_CREDITS ? 'LOW' : 'OK',
      subscriptionType: PlanType.PUNCH,
      planTitle: paying.planTitle,
      creditsLeft,
      endsAt: null,
      daysLeft: null,
    };
  }

  const ends = subscriptions
    .filter(
      (s) =>
        s.id === paying.id ||
        (s.type === PlanType.TIME &&
          s.status === SubscriptionStatus.ACTIVE &&
          s.endsAt !== null &&
          s.endsAt.getTime() > now.getTime()),
    )
    .map((s) => s.endsAt)
    .filter((d): d is Date => d !== null);
  const endsAt = ends.length
    ? new Date(Math.max(...ends.map((d) => d.getTime())))
    : null;
  const ended = !endsAt || endsAt.getTime() <= now.getTime();
  const daysLeft =
    endsAt && !ended
      ? Math.max(0, gymLocalDaysBetween(now, timePassLastInstant(endsAt)))
      : null;

  return {
    paymentStatus: AttendancePaymentStatus.PAID,
    level: ended
      ? 'ENDED'
      : daysLeft === 0
        ? 'LAST'
        : daysLeft! <= LOW_DAYS
          ? 'LOW'
          : 'OK',
    subscriptionType: PlanType.TIME,
    planTitle: paying.planTitle,
    creditsLeft: null,
    endsAt: endsAt ? endsAt.toISOString() : null,
    daysLeft,
  };
}

/** Passes shorter than this (a day or a week) get no "ending" notifications: they end too soon. */
export const MIN_ALERT_PASS_DAYS = 14;

/** A pass that ended this long ago still gets its `SUBSCRIPTION_ENDED` (a missed run catches up). */
export const ENDED_GRACE_DAYS = 3;

export type TimePassAlert = {
  subscriptionId: string;
  traineeId: string;
  type:
    | NotificationType.SUBSCRIPTION_ENDING
    | NotificationType.SUBSCRIPTION_LAST_DAY
    | NotificationType.SUBSCRIPTION_ENDED;
  planTitle: string;
  endsAt: Date;
};

const ENDED_STATUSES = new Set([
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.EXHAUSTED,
  SubscriptionStatus.EXPIRED,
]);

/**
 * Whether something else keeps the trainee paid for once `pass` ends: an active punch card with
 * trainings left, or another time pass ending later (on the same end, the one with the lower id
 * speaks for both).
 */
function followedBy(
  pass: NotifiedSubscription,
  others: NotifiedSubscription[],
): boolean {
  const end = pass.endsAt!.getTime();
  return others.some((s) => {
    if (s.id === pass.id || s.status === SubscriptionStatus.CANCELLED) {
      return false;
    }
    if (s.type === PlanType.PUNCH) {
      return (
        s.status === SubscriptionStatus.ACTIVE && (s.remainingCredits ?? 0) > 0
      );
    }
    if (!s.endsAt) return false;
    return (
      s.endsAt.getTime() > end || (s.endsAt.getTime() === end && s.id < pass.id)
    );
  });
}

/**
 * The time-pass notifications due at `now` (the daily job; each is sent once per pass, so a type
 * that is due again the next day changes nothing):
 * - `SUBSCRIPTION_ENDING`: up to `LOW_DAYS` days left (1 to 7);
 * - `SUBSCRIPTION_LAST_DAY`: today is its last day, or it ends before the next daily run (a
 *   day-based pass ends at 02:00 of its last day, before the 08:00 run);
 * - `SUBSCRIPTION_ENDED`: it ended in the last `ENDED_GRACE_DAYS` days.
 * Only for passes of at least `MIN_ALERT_PASS_DAYS` days that have started, and never when
 * something else follows the pass (`followedBy`). `subscriptions` are all of the trainees'.
 */
export function timePassAlerts(
  subscriptions: NotifiedSubscription[],
  now: Date,
): TimePassAlert[] {
  const byTrainee = new Map<string, NotifiedSubscription[]>();
  for (const s of subscriptions) {
    const list = byTrainee.get(s.traineeId) ?? [];
    list.push(s);
    byTrainee.set(s.traineeId, list);
  }

  const alerts: TimePassAlert[] = [];
  for (const s of subscriptions) {
    if (s.type !== PlanType.TIME || !s.endsAt) continue;
    if (s.startsAt.getTime() > now.getTime()) continue;
    if (
      s.endsAt.getTime() - s.startsAt.getTime() <
      MIN_ALERT_PASS_DAYS * DAY_MS
    )
      continue;
    if (followedBy(s, byTrainee.get(s.traineeId) ?? [])) continue;

    let type: TimePassAlert['type'] | null = null;
    if (s.endsAt.getTime() > now.getTime()) {
      if (s.status !== SubscriptionStatus.ACTIVE) continue;
      const daysLeft = gymLocalDaysBetween(now, timePassLastInstant(s.endsAt));
      // Ending before the next daily run is the last chance to tell, even when the last day is
      // tomorrow: a day-based pass sold with a date-only start ends at 02:00 of its last day.
      const endsBeforeNextRun = s.endsAt.getTime() - now.getTime() <= DAY_MS;
      if (daysLeft <= 0 || endsBeforeNextRun)
        type = NotificationType.SUBSCRIPTION_LAST_DAY;
      else if (daysLeft <= LOW_DAYS)
        type = NotificationType.SUBSCRIPTION_ENDING;
    } else if (
      ENDED_STATUSES.has(s.status) &&
      now.getTime() - s.endsAt.getTime() < ENDED_GRACE_DAYS * DAY_MS
    ) {
      type = NotificationType.SUBSCRIPTION_ENDED;
    }

    if (type) {
      alerts.push({
        subscriptionId: s.id,
        traineeId: s.traineeId,
        type,
        planTitle: s.planTitle,
        endsAt: s.endsAt,
      });
    }
  }
  return alerts;
}

/** Notifications older than this are deleted by the daily job. */
export const RETENTION_MONTHS = 6;

/** When the daily job runs: 08:00 Europe/Sofia, after the 04:00 jobs. */
export const NOTIFICATIONS_JOB_HOUR = 8;

/** The next 08:00 gym-local (Europe/Sofia) strictly after `now`. */
export function nextNotificationsRun(now: Date): Date {
  const today = toGymLocalDate(now);
  for (const date of [today, addDays(today, 1), addDays(today, 2)]) {
    const [y, m, d] = date.split('-').map(Number);
    const run = fromGymLocalToUtc(y, m, d, NOTIFICATIONS_JOB_HOUR, 0);
    if (run.getTime() > now.getTime()) return run;
  }
  /* istanbul ignore next: two days ahead is always later */
  throw new Error('No next run');
}
