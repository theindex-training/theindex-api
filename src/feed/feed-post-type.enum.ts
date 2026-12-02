/**
 * What a feed post is about. Stored as text (not a Postgres enum), so adding a type never alters
 * the column. The front writes each type's text from the post, in the reader's language.
 */
export enum FeedPostType {
  /** A coach's class (gym + start + trainer, as attendance stores it), once it has ended. */
  TRAINING = 'TRAINING',
  /** A member joined: an admin connected their account to a profile (subject: the account). */
  JOINED = 'JOINED',
  /** A trainee claimed badges (subject: the first claimed `trainee_badges` row). */
  BADGES = 'BADGES',
  /** A personal best logged on a benchmark or lift (subject: the result). */
  RECORD = 'RECORD',
}

/** The posts about one member (all but training cards). */
export const PERSONAL_POST_TYPES = [
  FeedPostType.JOINED,
  FeedPostType.BADGES,
  FeedPostType.RECORD,
];
