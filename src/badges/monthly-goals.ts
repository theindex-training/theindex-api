import {
  fromGymLocalToUtc,
  gymLocalDaysBetween,
} from '../attendance/attendance-timezone.util';
import { monthBounds, YearMonth } from './badge-calendar';
import {
  DEFAULT_TARGET_RULE,
  MonthlyTargetRule,
  monthlyTarget,
} from './monthly-target';

/**
 * What a month's challenge asks for (stored as text on the month's badge, `goal`). Each trainee
 * gets a target when the month starts; the badge is earned when it is reached.
 * - `TRAININGS`: trainings with attendance saved; a personal target (`monthly-target.ts`).
 * - `BOOKINGS_KEPT`: trainings booked in the app and attended; a personal target from the
 *   trainee's kept bookings of the last months.
 * - `BOOKED_SHARE`: at least `percent`% of the month's trainings booked first, with at least
 *   `floor` trainings; judged once the month is over (a walk-in late in the month counts too).
 * - `STEADY_WEEKS`: weeks of the month with at least `weeklyTrainings` trainings; the target is
 *   the month's weeks less `weeksOff`.
 */
export enum MonthlyGoal {
  TRAININGS = 'TRAININGS',
  BOOKINGS_KEPT = 'BOOKINGS_KEPT',
  BOOKED_SHARE = 'BOOKED_SHARE',
  STEADY_WEEKS = 'STEADY_WEEKS',
}

export const MONTHLY_GOALS = Object.values(MonthlyGoal);

/** A month's rule: the goal and the numbers it uses. */
export interface MonthlyGoalRule extends MonthlyTargetRule {
  goal: MonthlyGoal;
  /** BOOKED_SHARE: the share of trainings booked first, 1–100. */
  percent: number;
  /** STEADY_WEEKS: trainings that make a week count. */
  weeklyTrainings: number;
  /** STEADY_WEEKS: weeks that may be missed. */
  weeksOff: number;
}

/** The defaults a goal starts from when the admin picks it. */
export const GOAL_DEFAULTS = {
  percent: 80,
  bookedShareMinimum: 4,
  weeklyTrainings: 2,
  weeksOff: 1,
};

/** A month badge's stored rule, defaults filled in (a month from before goals is TRAININGS). */
export function goalRule(fields: {
  goal: MonthlyGoal | null;
  targetFloor: number | null;
  targetStep: number | null;
  targetCeiling: number | null;
  targetPercent: number | null;
  weeklyTrainings: number | null;
  weeksOff: number | null;
}): MonthlyGoalRule {
  return {
    goal: fields.goal ?? MonthlyGoal.TRAININGS,
    floor: fields.targetFloor ?? DEFAULT_TARGET_RULE.floor,
    step: fields.targetStep ?? DEFAULT_TARGET_RULE.step,
    ceiling: fields.targetCeiling ?? DEFAULT_TARGET_RULE.ceiling,
    percent: fields.targetPercent ?? GOAL_DEFAULTS.percent,
    weeklyTrainings: fields.weeklyTrainings ?? GOAL_DEFAULTS.weeklyTrainings,
    weeksOff: fields.weeksOff ?? GOAL_DEFAULTS.weeksOff,
  };
}

/** What the trainee did: when they trained, and which of those trainings kept a booking. */
export interface GoalActivity {
  trainedAt: Date[];
  kept: Date[];
}

/** How far the trainee is in a month's challenge. */
export interface GoalProgress {
  /** What counts toward the target: trainings, kept bookings or weeks. */
  count: number;
  target: number;
  /** All trainings of the month. */
  trainings: number;
  /** Trainings of the month that kept a booking. */
  kept: number;
  /** BOOKED_SHARE: the share booked so far, 0–100; null without trainings. */
  share: number | null;
  /** STEADY_WEEKS: the weeks the month has. */
  weeks: number | null;
  earnedAt: Date | null;
}

const byTime = (a: Date, b: Date) => a.getTime() - b.getTime();

/** The instants of a month, in time order. */
function inMonth(instants: Date[], ym: YearMonth): Date[] {
  const { from, to } = monthBounds(ym);
  return instants.filter(inRange(from, to)).sort(byTime);
}

/** When the `n`-th of the sorted instants happened, or null. */
function nth(sorted: Date[], n: number): Date | null {
  return n >= 1 && sorted.length >= n ? sorted[n - 1] : null;
}

function inRange(from: Date, to: Date) {
  return (at: Date) =>
    at.getTime() >= from.getTime() && at.getTime() < to.getTime();
}

function ymd(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.toISOString().slice(0, 10);
}

function localMidnight(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return fromGymLocalToUtc(y, m, d, 0, 0);
}

/**
 * The weeks (Monday to Sunday, gym-local) that belong to a month: those whose Thursday falls in
 * it, as ISO weeks do. A month has 4 or 5; each week belongs to exactly one month.
 */
export function weeksOfMonth(ym: YearMonth): { start: Date; end: Date }[] {
  const first = new Date(Date.UTC(ym.year, ym.month - 1, 1));
  // Days from the 1st to the month's first Thursday (getUTCDay: 0 Sunday ... 4 Thursday).
  const toThursday = (4 - first.getUTCDay() + 7) % 7;
  const weeks: { start: Date; end: Date }[] = [];
  for (let thursday = 1 + toThursday; ; thursday += 7) {
    const date = new Date(Date.UTC(ym.year, ym.month - 1, thursday));
    if (date.getUTCMonth() !== ym.month - 1) break;
    const monday = ymd(ym.year, ym.month, thursday - 3);
    const nextMonday = ymd(ym.year, ym.month, thursday + 4);
    weeks.push({
      start: localMidnight(monday),
      end: localMidnight(nextMonday),
    });
  }
  return weeks;
}

/** A month's personal target, from the trainee's counts of the last complete months. */
export function goalTarget(
  rule: MonthlyGoalRule,
  ym: YearMonth,
  history: { trainings: number[]; kept: number[] },
): { baseline: number; target: number } {
  switch (rule.goal) {
    case MonthlyGoal.TRAININGS:
      return monthlyTarget(history.trainings, rule);
    case MonthlyGoal.BOOKINGS_KEPT:
      return monthlyTarget(history.kept, rule);
    case MonthlyGoal.BOOKED_SHARE:
      return { baseline: 0, target: Math.max(1, rule.floor) };
    case MonthlyGoal.STEADY_WEEKS:
      return {
        baseline: 0,
        target: Math.max(1, weeksOfMonth(ym).length - rule.weeksOff),
      };
  }
}

/** When a week got its `weeklyTrainings`-th training, or null. */
function weekCountedAt(
  week: { start: Date; end: Date },
  activity: GoalActivity,
  rule: MonthlyGoalRule,
): Date | null {
  const inWeek = activity.trainedAt
    .filter(inRange(week.start, week.end))
    .sort(byTime);
  return nth(inWeek, rule.weeklyTrainings);
}

/** How far the trainee is in a month's challenge, and when it was earned (null: not yet). */
export function goalProgress(
  rule: MonthlyGoalRule,
  target: number,
  ym: YearMonth,
  activity: GoalActivity,
  now: Date,
): GoalProgress {
  const trainings = inMonth(activity.trainedAt, ym);
  const kept = inMonth(activity.kept, ym);
  const base = {
    target,
    trainings: trainings.length,
    kept: kept.length,
    share: null as number | null,
    weeks: null as number | null,
  };
  switch (rule.goal) {
    case MonthlyGoal.TRAININGS:
      return {
        ...base,
        count: trainings.length,
        earnedAt: nth(trainings, target),
      };
    case MonthlyGoal.BOOKINGS_KEPT:
      return { ...base, count: kept.length, earnedAt: nth(kept, target) };
    case MonthlyGoal.BOOKED_SHARE: {
      const share = trainings.length
        ? Math.round((100 * kept.length) / trainings.length)
        : null;
      const over = now.getTime() >= monthBounds(ym).to.getTime();
      const won =
        over &&
        trainings.length >= target &&
        kept.length * 100 >= rule.percent * trainings.length;
      return {
        ...base,
        share,
        count: kept.length,
        earnedAt: won ? trainings[trainings.length - 1] : null,
      };
    }
    case MonthlyGoal.STEADY_WEEKS: {
      const weeks = weeksOfMonth(ym);
      const counted = weeks
        .map((w) => weekCountedAt(w, activity, rule))
        .filter((at): at is Date => !!at)
        .sort(byTime);
      return {
        ...base,
        weeks: weeks.length,
        count: counted.length,
        earnedAt: nth(counted, target),
      };
    }
  }
}

/** Whole gym-local days left in the month, today included (0 once it is over). */
export function daysLeftInMonth(ym: YearMonth, now: Date): number {
  const { from, to } = monthBounds(ym);
  if (now.getTime() >= to.getTime()) return 0;
  const start = now.getTime() < from.getTime() ? from : now;
  return gymLocalDaysBetween(start, new Date(to.getTime() - 1)) + 1;
}

/**
 * Whether the month's challenge can still be won by its end, at one training a day at most: the
 * trainings or kept bookings still missing fit the days left; enough trainings can still be
 * booked to reach the share; enough weeks are left unfinished.
 */
export function stillWinnable(
  rule: MonthlyGoalRule,
  progress: GoalProgress,
  ym: YearMonth,
  activity: GoalActivity,
  now: Date,
): boolean {
  if (progress.earnedAt) return false;
  const days = daysLeftInMonth(ym, now);
  if (!days) return false;
  switch (rule.goal) {
    case MonthlyGoal.TRAININGS:
    case MonthlyGoal.BOOKINGS_KEPT:
      return progress.target - progress.count <= days;
    case MonthlyGoal.BOOKED_SHARE: {
      const trainings = progress.trainings + days;
      return (
        trainings >= progress.target &&
        (progress.kept + days) * 100 >= rule.percent * trainings
      );
    }
    case MonthlyGoal.STEADY_WEEKS: {
      // Weeks not over yet and not counted yet.
      const open = weeksOfMonth(ym).filter(
        (w) =>
          w.end.getTime() > now.getTime() && !weekCountedAt(w, activity, rule),
      ).length;
      return progress.target - progress.count <= open;
    }
  }
}
