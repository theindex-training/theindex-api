import { NotificationType } from '../notifications/notification-type.enum';
import { GROUP_OF_TYPE, groupEnabled } from './push-groups';
import { inQuietHours, QuietHours } from './quiet-hours';

/** A notification is pushed only within a day of it (or its latest update). */
export const PUSH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A notification updated again (another reaction, another comment) buzzes at most this often. */
export const PUSH_REPEAT_MS = 15 * 60 * 1000;

/**
 * What the sender does with a notification waiting to be pushed (pure): `SEND` it now, `SKIP` it
 * for good (its group is off, or it isn't a type that is pushed), or let it `WAIT` (quiet hours,
 * or it buzzed less than `PUSH_REPEAT_MS` ago).
 */
export type PushDecision = 'SEND' | 'SKIP' | 'WAIT';

export function pushDecision(
  notification: { type: NotificationType | string; pushedAt: Date | null },
  settings: { groups: Record<string, boolean> | null; quiet: QuietHours },
  now: Date,
): PushDecision {
  const group = GROUP_OF_TYPE[notification.type as NotificationType];
  if (!group || !groupEnabled(settings.groups, group)) return 'SKIP';
  if (inQuietHours(now, settings.quiet)) return 'WAIT';
  if (
    notification.pushedAt &&
    now.getTime() - notification.pushedAt.getTime() < PUSH_REPEAT_MS
  ) {
    return 'WAIT';
  }
  return 'SEND';
}
