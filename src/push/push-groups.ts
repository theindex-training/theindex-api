import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { memberProfileOf } from '../feed/feed-rules';
import { NotificationType } from '../notifications/notification-type.enum';

/**
 * What a person turns push on or off for: the in-app notification types in groups people
 * recognise (the settings page shows one switch a group). Stored as text, like notification types.
 */
export enum PushGroup {
  TRAININGS = 'TRAININGS',
  SUBSCRIPTION = 'SUBSCRIPTION',
  BADGES = 'BADGES',
  CHALLENGE = 'CHALLENGE',
  FRIENDS = 'FRIENDS',
  COMMENTS = 'COMMENTS',
  REACTIONS = 'REACTIONS',
  ACCOUNTS = 'ACCOUNTS',
  SETTLEMENTS = 'SETTLEMENTS',
  REPORTS = 'REPORTS',
  FEEDBACK = 'FEEDBACK',
}

/** The settings page's order. */
export const PUSH_GROUPS: PushGroup[] = Object.values(PushGroup);

/** Each notification type's group. A type missing here is never pushed. */
export const GROUP_OF_TYPE: Partial<Record<NotificationType, PushGroup>> = {
  [NotificationType.ATTENDANCE_REGISTERED]: PushGroup.TRAININGS,
  [NotificationType.SUBSCRIPTION_SOLD]: PushGroup.SUBSCRIPTION,
  [NotificationType.SUBSCRIPTION_ENDING]: PushGroup.SUBSCRIPTION,
  [NotificationType.SUBSCRIPTION_LAST_DAY]: PushGroup.SUBSCRIPTION,
  [NotificationType.SUBSCRIPTION_ENDED]: PushGroup.SUBSCRIPTION,
  [NotificationType.BADGE_EARNED]: PushGroup.BADGES,
  [NotificationType.BADGES_EARNED]: PushGroup.BADGES,
  [NotificationType.BADGE_AWARDED]: PushGroup.BADGES,
  [NotificationType.MONTHLY_CHALLENGE_STARTED]: PushGroup.CHALLENGE,
  [NotificationType.MONTHLY_CHALLENGE_LAST_WEEK]: PushGroup.CHALLENGE,
  [NotificationType.FRIEND_REQUEST]: PushGroup.FRIENDS,
  [NotificationType.FRIEND_ACCEPTED]: PushGroup.FRIENDS,
  [NotificationType.FEED_COMMENTS]: PushGroup.COMMENTS,
  [NotificationType.FEED_REACTIONS]: PushGroup.REACTIONS,
  [NotificationType.ACCOUNT_WAITING]: PushGroup.ACCOUNTS,
  [NotificationType.SETTLEMENT_READY]: PushGroup.SETTLEMENTS,
  [NotificationType.FEED_REPORTED]: PushGroup.REPORTS,
  [NotificationType.FEEDBACK_SUBMITTED]: PushGroup.FEEDBACK,
  [NotificationType.FEEDBACK_CLOSED]: PushGroup.FEEDBACK,
};

/** On until the person says otherwise; reactions come often, so they start off. */
export const DEFAULT_GROUPS: Record<PushGroup, boolean> = {
  [PushGroup.TRAININGS]: true,
  [PushGroup.SUBSCRIPTION]: true,
  [PushGroup.BADGES]: true,
  [PushGroup.CHALLENGE]: true,
  [PushGroup.FRIENDS]: true,
  [PushGroup.COMMENTS]: true,
  [PushGroup.REACTIONS]: false,
  [PushGroup.ACCOUNTS]: true,
  [PushGroup.SETTLEMENTS]: true,
  [PushGroup.REPORTS]: true,
  [PushGroup.FEEDBACK]: true,
};

const TRAINEE_GROUPS = [
  PushGroup.TRAININGS,
  PushGroup.SUBSCRIPTION,
  PushGroup.BADGES,
  PushGroup.CHALLENGE,
];
const MEMBER_GROUPS = [
  PushGroup.FRIENDS,
  PushGroup.COMMENTS,
  PushGroup.REACTIONS,
];
const ADMIN_GROUPS = [
  PushGroup.ACCOUNTS,
  PushGroup.SETTLEMENTS,
  PushGroup.REPORTS,
];

/**
 * The groups that can reach an account, in the settings page's order: a trainee profile's (an
 * admin's too, when connected to one), a feed member's, an admin's, and everyone's feedback.
 */
export function applicableGroups(account: {
  role: AccountRole;
  status: AccountStatus;
  traineeProfileId: string | null;
  trainerProfileId: string | null;
}): PushGroup[] {
  const groups = new Set<PushGroup>([PushGroup.FEEDBACK]);
  if (account.traineeProfileId) TRAINEE_GROUPS.forEach((g) => groups.add(g));
  if (memberProfileOf(account)) MEMBER_GROUPS.forEach((g) => groups.add(g));
  if (account.role === AccountRole.ADMIN) {
    ADMIN_GROUPS.forEach((g) => groups.add(g));
  }
  return PUSH_GROUPS.filter((g) => groups.has(g));
}

/** Whether a group is on: the person's choice, else the default. */
export function groupEnabled(
  stored: Partial<Record<string, boolean>> | null | undefined,
  group: PushGroup,
): boolean {
  const value = stored?.[group];
  return typeof value === 'boolean' ? value : DEFAULT_GROUPS[group];
}
