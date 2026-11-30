import {
  fromGymLocalToUtc,
  toGymLocalDate,
} from '../attendance/attendance-timezone.util';

/**
 * The gym-local day badges start on, unless `BADGES_LAUNCH_DAY` says otherwise: the first monthly
 * challenge is this day's month, and before it nothing is earned (staff can prepare the badges).
 */
export const DEFAULT_BADGES_LAUNCH_DAY = '2027-01-01';

/** The daily job's hour (Europe/Sofia), just after midnight so a new month's targets are set early. */
export const BADGES_JOB_HOUR = 0;
export const BADGES_JOB_MINUTE = 10;

export interface YearMonth {
  year: number;
  month: number;
}

/** A valid 'YYYY-MM-DD', else the default launch day. */
export function badgesLaunchDay(value: string | undefined): string {
  return value && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)
    ? value
    : DEFAULT_BADGES_LAUNCH_DAY;
}

/** Whether badges have started at `now` (gym-local). */
export function badgesLaunched(launchDay: string, now: Date): boolean {
  return toGymLocalDate(now) >= launchDay;
}

/** The gym-local month of an instant. */
export function monthOf(instant: Date): YearMonth {
  const [year, month] = toGymLocalDate(instant).split('-').map(Number);
  return { year, month };
}

/** The month of a 'YYYY-MM-DD'. */
export function monthOfDay(day: string): YearMonth {
  const [year, month] = day.split('-').map(Number);
  return { year, month };
}

export function addMonths(ym: YearMonth, n: number): YearMonth {
  const index = ym.year * 12 + (ym.month - 1) + n;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** Negative, 0 or positive as `a` is before, the same as or after `b`. */
export function compareMonths(a: YearMonth, b: YearMonth): number {
  return a.year * 12 + a.month - (b.year * 12 + b.month);
}

/**
 * The months whose challenge should exist at `now`: from this month (never before the launch
 * month) to the end of the year, and from December the whole next year too, so staff can prepare
 * a year's artwork at once. Before the launch, the launch month's year.
 */
export function challengeMonths(launchDay: string, now: Date): YearMonth[] {
  const launch = monthOfDay(launchDay);
  const current = monthOf(now);
  const start = compareMonths(current, launch) >= 0 ? current : launch;
  const lastYear = Math.max(addMonths(current, 1).year, start.year);
  const months: YearMonth[] = [];
  for (
    let ym = start;
    compareMonths(ym, { year: lastYear, month: 12 }) <= 0;
    ym = addMonths(ym, 1)
  ) {
    months.push(ym);
  }
  return months;
}

/** The month's bounds as instants: from its first day 00:00 Sofia, up to (not including) the next month's. */
export function monthBounds(ym: YearMonth): { from: Date; to: Date } {
  const next = addMonths(ym, 1);
  return {
    from: fromGymLocalToUtc(ym.year, ym.month, 1, 0, 0),
    to: fromGymLocalToUtc(next.year, next.month, 1, 0, 0),
  };
}

/** The next run of the daily job after `now`: today's or tomorrow's 00:10 Sofia. */
export function nextBadgesRun(now: Date): Date {
  for (const offset of [0, 1, 2]) {
    const [y, m, d] = toGymLocalDate(
      new Date(now.getTime() + offset * 86_400_000),
    )
      .split('-')
      .map(Number);
    const run = fromGymLocalToUtc(y, m, d, BADGES_JOB_HOUR, BADGES_JOB_MINUTE);
    if (run.getTime() > now.getTime()) return run;
  }
  /* istanbul ignore next: two days ahead is always later */
  throw new Error('No next run');
}
