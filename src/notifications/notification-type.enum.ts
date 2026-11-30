/**
 * What a notification is about. Stored as text (not a Postgres enum), so adding a type never
 * alters the column. The front renders each type's text from its `params`, in the reader's
 * language.
 */
export enum NotificationType {
  /** TRAINEE: their attendance was saved for a training (subject: the attendance). */
  ATTENDANCE_REGISTERED = 'ATTENDANCE_REGISTERED',
  /** TRAINEE: staff sold them a subscription (subject: the subscription). */
  SUBSCRIPTION_SOLD = 'SUBSCRIPTION_SOLD',
  /** TRAINEE: their time pass ends within `LOW_DAYS` days, nothing else follows it. */
  SUBSCRIPTION_ENDING = 'SUBSCRIPTION_ENDING',
  /**
   * TRAINEE: their time pass ends before the next daily run (its last day, or the day before when
   * it ends early in the morning), nothing else follows it.
   */
  SUBSCRIPTION_LAST_DAY = 'SUBSCRIPTION_LAST_DAY',
  /** TRAINEE: their time pass has ended and they have no other active subscription. */
  SUBSCRIPTION_ENDED = 'SUBSCRIPTION_ENDED',
  /** ADMIN: a settlement report was created and waits to be finalized (subject: the report). */
  SETTLEMENT_READY = 'SETTLEMENT_READY',
  /** ADMIN: someone registered and their account waits to be connected (subject: the account). */
  ACCOUNT_WAITING = 'ACCOUNT_WAITING',
}

/** The types about a subscription, removed with it when it is deleted (a sale made by mistake). */
export const SUBSCRIPTION_NOTIFICATION_TYPES = [
  NotificationType.SUBSCRIPTION_SOLD,
  NotificationType.SUBSCRIPTION_ENDING,
  NotificationType.SUBSCRIPTION_LAST_DAY,
  NotificationType.SUBSCRIPTION_ENDED,
];
