/**
 * The two kinds of badges (stored as text, like notification types, so adding a value never
 * alters a column):
 * - `MONTHLY`: a month's challenge (one per month, from the launch month on). Each trainee gets a
 *   personal target on the month's first day (`monthly-target.ts`); reaching it earns the badge.
 * - `ACHIEVEMENT`: a lasting goal in levels ("100 trainings"), each level a material.
 * - `YEARLY`: a year's Grand Slam, earned by winning every monthly challenge of the year.
 */
export enum BadgeKind {
  MONTHLY = 'MONTHLY',
  ACHIEVEMENT = 'ACHIEVEMENT',
  YEARLY = 'YEARLY',
}

/** What an achievement counts (`badge-rules.ts` works each one out from the trainee's data). */
export enum AchievementMeasure {
  /** Trainings with attendance saved, ever. */
  TRAININGS = 'TRAININGS',
  /** The longest run of weeks in a row (Monday to Sunday, gym-local) with a training. */
  WEEK_STREAK = 'WEEK_STREAK',
  /** Trainings booked in the app and then attended (attendance at the booked training's gym and start). */
  BOOKINGS_KEPT = 'BOOKINGS_KEPT',
  /** Monthly challenges won. */
  MONTHLY_WINS = 'MONTHLY_WINS',
}

/**
 * An achievement level's material, lowest first. The front colours a level by it (and the
 * admin's art per level, when there is some).
 */
export enum BadgeMaterial {
  CHALK = 'CHALK',
  ROPE = 'ROPE',
  RUBBER = 'RUBBER',
  IRON = 'IRON',
  BRONZE = 'BRONZE',
  SILVER = 'SILVER',
  GOLD = 'GOLD',
  DIAMOND = 'DIAMOND',
}

export const BADGE_MATERIALS = Object.values(BadgeMaterial);
