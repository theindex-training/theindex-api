/**
 * The kinds of badges (stored as text, like notification types, so adding a value never alters a
 * column):
 * - `MONTHLY`: a month's challenge (one per month, from the launch month on). Each trainee gets a
 *   personal target on the month's first day (`monthly-target.ts`); reaching it earns the badge.
 * - `ACHIEVEMENT`: a lasting goal in levels ("100 trainings"), each level a material.
 * - `YEARLY`: a year's Grand Slam, earned by winning every monthly challenge of the year.
 * - `SPECIAL`: awarded by an admin to one trainee for something nothing can measure ("Power for
 *   Two"), one level, with a name and a description. Only admins see the catalogue; a trainee sees
 *   the ones awarded to them, and others only what the trainee shares on the feed.
 *
 * Planned: `SECRET` badges that the system awards by a rule ("trained on Christmas"), shown to
 * trainees only as placeholders (no name, description or art) until earned.
 */
export enum BadgeKind {
  MONTHLY = 'MONTHLY',
  ACHIEVEMENT = 'ACHIEVEMENT',
  YEARLY = 'YEARLY',
  SPECIAL = 'SPECIAL',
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
