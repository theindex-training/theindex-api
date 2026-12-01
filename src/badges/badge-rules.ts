import { toGymLocalDate } from '../attendance/attendance-timezone.util';
import { AchievementMeasure } from './badge-enums';
import { monthBounds, YearMonth } from './badge-calendar';
import { goalProgress, MonthlyGoalRule } from './monthly-goals';

/** A training of the trainee's (an attendance row). */
export interface ActivityTraining {
  trainedAt: Date;
  gymId: string;
}

/** A training the trainee booked: its gym and start. */
export interface ActivityBooking {
  gymId: string;
  startsAt: Date;
}

/** A month's challenge the trainee has a target for. */
export interface ChallengeInput extends YearMonth {
  badgeId: string;
  target: number;
  isActive: boolean;
  rule: MonthlyGoalRule;
}

/** A year's Grand Slam: earned with every active monthly challenge of the year. */
export interface YearlyInput {
  badgeId: string;
  year: number;
  isActive: boolean;
  /** The year's active monthly challenges (all of them, whether the trainee had a target or not). */
  monthBadgeIds: string[];
}

export interface AchievementInput {
  badgeId: string;
  measure: AchievementMeasure;
  isActive: boolean;
  levels: { level: number; threshold: number }[];
}

/** A badge the trainee has (a row of `trainee_badges`). */
export interface EarnedRow {
  id: string;
  badgeId: string;
  level: number;
  earnedAt: Date;
  claimedAt: Date | null;
}

export interface QualifiedBadge {
  badgeId: string;
  level: number;
  earnedAt: Date;
}

export interface BadgeEvaluationInput {
  now: Date;
  trainings: ActivityTraining[];
  bookings: ActivityBooking[];
  challenges: ChallengeInput[];
  achievements: AchievementInput[];
  yearly: YearlyInput[];
  existing: EarnedRow[];
}

/** What to change in the trainee's `trainee_badges` rows. */
export interface BadgeChanges {
  insert: QualifiedBadge[];
  update: { id: string; earnedAt: Date }[];
  remove: string[];
}

const MS_PER_DAY = 86_400_000;

const byTime = (a: Date, b: Date) => a.getTime() - b.getTime();

function sorted(instants: Date[]): Date[] {
  return [...instants].sort(byTime);
}

/** The week (Monday to Sunday, gym-local) an instant falls in, as a running number. */
export function weekNumber(instant: Date): number {
  const [y, m, d] = toGymLocalDate(instant).split('-').map(Number);
  // 1970-01-01 was a Thursday.
  return Math.floor((Date.UTC(y, m - 1, d) / MS_PER_DAY + 3) / 7);
}

/**
 * The trainings that kept a booking: attendance at a booked training's gym and start (what
 * Register attendance saves when opened from the training). Each training once, in time order.
 */
export function keptBookings(
  trainings: ActivityTraining[],
  bookings: ActivityBooking[],
): Date[] {
  const booked = new Set(
    bookings.map((b) => `${b.gymId}|${b.startsAt.getTime()}`),
  );
  const kept = new Map<string, Date>();
  for (const t of trainings) {
    const key = `${t.gymId}|${t.trainedAt.getTime()}`;
    if (booked.has(key)) kept.set(key, t.trainedAt);
  }
  return sorted([...kept.values()]);
}

/**
 * The weeks-in-a-row milestones: element `n - 1` is when the run of weeks with a training first
 * reached `n` (the first training of that week), so the length is the longest run ever. `current`
 * is the run still going at `now`: it ends this week or last week (this week may still come).
 */
export function weekStreak(
  trainedAt: Date[],
  now: Date,
): { milestones: Date[]; current: number } {
  const firstOfWeek = new Map<number, Date>();
  for (const at of sorted(trainedAt)) {
    const week = weekNumber(at);
    if (!firstOfWeek.has(week)) firstOfWeek.set(week, at);
  }
  const weeks = [...firstOfWeek.keys()].sort((a, b) => a - b);
  const milestones: Date[] = [];
  let run = 0;
  let previous: number | null = null;
  for (const week of weeks) {
    run = previous !== null && week === previous + 1 ? run + 1 : 1;
    if (run > milestones.length) milestones.push(firstOfWeek.get(week)!);
    previous = week;
  }
  const thisWeek = weekNumber(now);
  const current =
    previous !== null && previous >= thisWeek - 1 && previous <= thisWeek
      ? run
      : 0;
  return { milestones, current };
}

/** The trainings of a month, in time order. */
export function trainingsInMonth(trainedAt: Date[], ym: YearMonth): Date[] {
  const { from, to } = monthBounds(ym);
  return sorted(
    trainedAt.filter(
      (at) => at.getTime() >= from.getTime() && at.getTime() < to.getTime(),
    ),
  );
}

/** When a level of `threshold` was reached: the `threshold`-th milestone, or null. */
export function reachedAt(milestones: Date[], threshold: number): Date | null {
  return threshold >= 1 && milestones.length >= threshold
    ? milestones[threshold - 1]
    : null;
}

/**
 * The milestones an achievement counts: element `n - 1` is when its count reached `n`.
 * `monthlyWins` are when the trainee's monthly badges were earned.
 */
export function measureMilestones(
  measure: AchievementMeasure,
  input: Pick<BadgeEvaluationInput, 'trainings' | 'bookings' | 'now'>,
  monthlyWins: Date[],
): Date[] {
  switch (measure) {
    case AchievementMeasure.TRAININGS:
      return sorted(input.trainings.map((t) => t.trainedAt));
    case AchievementMeasure.WEEK_STREAK:
      return weekStreak(
        input.trainings.map((t) => t.trainedAt),
        input.now,
      ).milestones;
    case AchievementMeasure.BOOKINGS_KEPT:
      return keptBookings(input.trainings, input.bookings);
    case AchievementMeasure.MONTHLY_WINS:
      return sorted(monthlyWins);
  }
}

const key = (badgeId: string, level: number) => `${badgeId}|${level}`;

/**
 * Compares what the trainee qualifies for with what they have. Claimed badges always stay, and so
 * does anything of an inactive badge; an unclaimed one goes when no longer earned (attendance
 * deleted as a mistake) and follows a changed `earnedAt`. Active badges add what is newly earned.
 */
function reconcile(
  existing: EarnedRow[],
  qualified: QualifiedBadge[],
  activeBadgeIds: Set<string>,
): BadgeChanges & { kept: EarnedRow[] } {
  const byKey = new Map(qualified.map((q) => [key(q.badgeId, q.level), q]));
  const changes: BadgeChanges & { kept: EarnedRow[] } = {
    insert: [],
    update: [],
    remove: [],
    kept: [],
  };
  const had = new Set<string>();
  for (const row of existing) {
    const k = key(row.badgeId, row.level);
    had.add(k);
    const q = byKey.get(k);
    if (row.claimedAt || !activeBadgeIds.has(row.badgeId)) {
      changes.kept.push(row);
    } else if (!q) {
      changes.remove.push(row.id);
    } else {
      if (q.earnedAt.getTime() !== row.earnedAt.getTime()) {
        changes.update.push({ id: row.id, earnedAt: q.earnedAt });
      }
      changes.kept.push({ ...row, earnedAt: q.earnedAt });
    }
  }
  for (const q of qualified) {
    if (!had.has(key(q.badgeId, q.level))) changes.insert.push(q);
  }
  return changes;
}

/**
 * Everything a trainee has earned, against what they have: the months whose goal they reached
 * (`goalProgress`), then each achievement level reached (at the milestone that reached it;
 * monthly wins count the months as they stand after the first step), then each year's Grand Slam.
 */
export function evaluateBadges(input: BadgeEvaluationInput): BadgeChanges {
  const activity = {
    trainedAt: input.trainings.map((t) => t.trainedAt),
    kept: keptBookings(input.trainings, input.bookings),
  };
  const monthIds = new Set(input.challenges.map((c) => c.badgeId));

  const monthQualified: QualifiedBadge[] = [];
  for (const c of input.challenges) {
    if (!c.isActive) continue;
    const at = goalProgress(c.rule, c.target, c, activity, input.now).earnedAt;
    if (at) monthQualified.push({ badgeId: c.badgeId, level: 1, earnedAt: at });
  }
  const months = reconcile(
    input.existing.filter((r) => monthIds.has(r.badgeId)),
    monthQualified,
    new Set(input.challenges.filter((c) => c.isActive).map((c) => c.badgeId)),
  );
  const monthsWon = new Map<string, Date>([
    ...months.kept.map((r): [string, Date] => [r.badgeId, r.earnedAt]),
    ...months.insert.map((q): [string, Date] => [q.badgeId, q.earnedAt]),
  ]);
  const monthlyWins = [...monthsWon.values()];

  const achievementQualified: QualifiedBadge[] = [];
  for (const a of input.achievements) {
    if (!a.isActive) continue;
    const milestones = measureMilestones(a.measure, input, monthlyWins);
    for (const level of a.levels) {
      const at = reachedAt(milestones, level.threshold);
      if (at) {
        achievementQualified.push({
          badgeId: a.badgeId,
          level: level.level,
          earnedAt: at,
        });
      }
    }
  }
  const achievementIds = new Set(input.achievements.map((a) => a.badgeId));
  const achievements = reconcile(
    input.existing.filter((r) => achievementIds.has(r.badgeId)),
    achievementQualified,
    new Set(input.achievements.filter((a) => a.isActive).map((a) => a.badgeId)),
  );

  // A year's Grand Slam: every active month of the year won, at the last of them.
  const yearlyQualified: QualifiedBadge[] = [];
  for (const y of input.yearly) {
    if (!y.isActive || !y.monthBadgeIds.length) continue;
    const wins = y.monthBadgeIds.map((id) => monthsWon.get(id));
    if (wins.every((w): w is Date => !!w)) {
      const last = wins.reduce((a, b) => (b.getTime() > a.getTime() ? b : a));
      yearlyQualified.push({ badgeId: y.badgeId, level: 1, earnedAt: last });
    }
  }
  const yearlyIds = new Set(input.yearly.map((y) => y.badgeId));
  const yearly = reconcile(
    input.existing.filter((r) => yearlyIds.has(r.badgeId)),
    yearlyQualified,
    new Set(input.yearly.filter((y) => y.isActive).map((y) => y.badgeId)),
  );

  return {
    insert: [...months.insert, ...achievements.insert, ...yearly.insert],
    update: [...months.update, ...achievements.update, ...yearly.update],
    remove: [...months.remove, ...achievements.remove, ...yearly.remove],
  };
}
