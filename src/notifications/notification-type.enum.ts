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
  /** TRAINEE: they earned a badge (subject: the earned badge, a `trainee_badges` row). */
  BADGE_EARNED = 'BADGE_EARNED',
  /**
   * TRAINEE: they earned several badges at once, e.g. their history's when badges start (subject:
   * the first of them), `{ count }`.
   */
  BADGES_EARNED = 'BADGES_EARNED',
  /**
   * TRAINEE: an admin awarded them a special badge (subject: the awarded badge, a `trainee_badges`
   * row): `{ name, note, awardedByName }`. Sent once badges have started (the daily job catches up
   * on earlier awards); read when claimed, deleted when the award is taken back.
   */
  BADGE_AWARDED = 'BADGE_AWARDED',
  /** TRAINEE: a month's challenge started, with their target (subject: the target's row). */
  MONTHLY_CHALLENGE_STARTED = 'MONTHLY_CHALLENGE_STARTED',
  /**
   * TRAINEE: the month's last week, once, while its challenge can still be won: what is left, and
   * the year's Grand Slam when winning it keeps that in reach (subject: the target's row).
   */
  MONTHLY_CHALLENGE_LAST_WEEK = 'MONTHLY_CHALLENGE_LAST_WEEK',
  /**
   * A member: others reacted to their feed post (subject: the post). One per post, updated (and
   * unread again) with each new reaction: `{ postType, benchmark, count, latestName, latestType }`.
   */
  FEED_REACTIONS = 'FEED_REACTIONS',
  /**
   * A member: someone commented on a feed post they are part of (subject: the post). One per post,
   * updated with each new comment: `{ postType, benchmark, relation, count, latestName, excerpt }`;
   * `relation` is why they hear of it (`OWNER`, `COACH`, `COMMENTER`, `REPLY`).
   */
  FEED_COMMENTS = 'FEED_COMMENTS',
  /**
   * ADMIN: a member reported a feed post or comment (subject: the post or comment):
   * `{ postId, commentId, kind, excerpt }`. Resolved for every admin when it is removed or the
   * reports are dismissed.
   */
  FEED_REPORTED = 'FEED_REPORTED',
  /**
   * A member: another member asked them to be friends (subject: the asker's account): `{ name }`.
   * Read once they answer; deleted when the request is withdrawn or either blocks the other.
   */
  FRIEND_REQUEST = 'FRIEND_REQUEST',
  /**
   * A member: someone accepted their friend request (subject: that member's account): `{ name }`.
   */
  FRIEND_ACCEPTED = 'FRIEND_ACCEPTED',
  /**
   * ADMIN: someone sent feedback (subject: the feedback): `{ category, name, excerpt }`. Not the
   * admin who sent it. Read for every admin once one of them closes it.
   */
  FEEDBACK_SUBMITTED = 'FEEDBACK_SUBMITTED',
  /**
   * Any role: an admin addressed or declined their feedback (subject: the feedback):
   * `{ status, excerpt, reply }`. Deleted when it is opened again.
   */
  FEEDBACK_CLOSED = 'FEEDBACK_CLOSED',
}

/** The types about earned badges, read once the badges are claimed and removed with them. */
export const BADGE_NOTIFICATION_TYPES = [
  NotificationType.BADGE_EARNED,
  NotificationType.BADGES_EARNED,
  NotificationType.BADGE_AWARDED,
];

/** The types about a subscription, removed with it when it is deleted (a sale made by mistake). */
export const SUBSCRIPTION_NOTIFICATION_TYPES = [
  NotificationType.SUBSCRIPTION_SOLD,
  NotificationType.SUBSCRIPTION_ENDING,
  NotificationType.SUBSCRIPTION_LAST_DAY,
  NotificationType.SUBSCRIPTION_ENDED,
];
