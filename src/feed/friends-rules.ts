/**
 * Friends in the feed (phase 3), the pure rules: mutual requests, a silent decline with a
 * cooldown, how two members stand with each other, and who is suggested.
 */

/** A declined request stays declined this long: asking again tells nobody until it is over. */
export const REQUEST_COOLDOWN_DAYS = 30;

/** Suggestions count the classes trained together over this many days... */
export const SUGGESTION_DAYS = 90;
/** ...from this many classes on... */
export const SUGGESTION_MIN_TOGETHER = 3;
/** ...and give at most this many, most classes together first. */
export const SUGGESTION_LIMIT = 10;

export const DEFAULT_DIRECTORY_LIMIT = 20;
export const MAX_DIRECTORY_LIMIT = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How a viewer stands with another member, as their page and the directory show it:
 * - `SELF`: it's them.
 * - `FRIENDS`.
 * - `REQUEST_SENT`: the viewer asked (also after a silent decline: the asker is never told).
 * - `REQUEST_RECEIVED`: the other asked and the viewer hasn't answered.
 * - `BLOCKED`: the viewer blocked them.
 * - `NONE`.
 * Someone who blocked the viewer isn't shown to them at all, so it has no relation.
 */
export type FriendRelation =
  'SELF' | 'FRIENDS' | 'REQUEST_SENT' | 'REQUEST_RECEIVED' | 'BLOCKED' | 'NONE';

/** A friendship's row: the two accounts in a fixed order, so a pair has one row. */
export function friendPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/** A stored request, as the rules need it. */
export type StoredRequest = {
  createdAt: Date;
  declinedAt: Date | null;
  withdrawnAt: Date | null;
};

/** A request still waits for an answer: not declined, not withdrawn. */
export function isPending(request: StoredRequest | null | undefined): boolean {
  return !!request && !request.declinedAt && !request.withdrawnAt;
}

/** The asker sees it as sent: waiting, or declined without their knowing. */
export function looksSent(request: StoredRequest | null | undefined): boolean {
  return !!request && !request.withdrawnAt;
}

/** A decline still holds (asking again stays silent). */
export function inCooldown(declinedAt: Date | null, now: Date): boolean {
  return (
    !!declinedAt &&
    now.getTime() - declinedAt.getTime() < REQUEST_COOLDOWN_DAYS * DAY_MS
  );
}

/**
 * What asking someone does:
 * - `ACCEPT`: they had asked the viewer already, so the two become friends.
 * - `NOTHING`: the viewer's request already shows as sent.
 * - `SILENT`: asking again within the cooldown of a decline: it shows as sent, nobody is told.
 * - `NEW`: a new request (or one asked again after the cooldown), and they are told.
 */
export function sendOutcome(input: {
  mine: StoredRequest | null;
  theirs: StoredRequest | null;
  now: Date;
}): 'ACCEPT' | 'NOTHING' | 'SILENT' | 'NEW' {
  if (isPending(input.theirs)) return 'ACCEPT';
  const mine = input.mine;
  if (!mine) return 'NEW';
  if (inCooldown(mine.declinedAt, input.now)) {
    return mine.withdrawnAt ? 'SILENT' : 'NOTHING';
  }
  if (mine.declinedAt) return 'NEW';
  return mine.withdrawnAt ? 'NEW' : 'NOTHING';
}

/**
 * What withdrawing a request does: a declined one within its cooldown is kept (marked withdrawn),
 * so asking again stays silent; any other goes.
 */
export function withdrawOutcome(
  mine: StoredRequest,
  now: Date,
): 'KEEP' | 'DELETE' {
  return inCooldown(mine.declinedAt, now) ? 'KEEP' : 'DELETE';
}

/** How the viewer stands with another member. */
export function relationOf(input: {
  self: boolean;
  friends: boolean;
  blockedByMe: boolean;
  mine: StoredRequest | null;
  theirs: StoredRequest | null;
}): FriendRelation {
  if (input.self) return 'SELF';
  if (input.blockedByMe) return 'BLOCKED';
  if (input.friends) return 'FRIENDS';
  if (isPending(input.theirs)) return 'REQUEST_RECEIVED';
  if (looksSent(input.mine)) return 'REQUEST_SENT';
  return 'NONE';
}

/** Classes trained together since this moment count for suggestions. */
export function suggestionSince(now: Date): Date {
  return new Date(now.getTime() - SUGGESTION_DAYS * DAY_MS);
}
