import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { fromGymLocalToUtc } from '../attendance/attendance-timezone.util';
import { compareScores } from '../benchmarks/benchmark-ranking';
import { Score } from '../benchmarks/benchmark-score';
import { BenchmarkScoreType } from '../benchmarks/enums/benchmark-score-type.enum';
import { FeedPostType } from './feed-post-type.enum';

/** A member's sharing switches, one per kind of post. */
export type FeedSettingKey = 'trainings' | 'badges' | 'records' | 'joined';

/** Who a member shares a kind of post with: nobody (the default), their friends, or everyone. */
export const FEED_AUDIENCES = ['NOBODY', 'FRIENDS', 'EVERYONE'] as const;
export type FeedAudience = (typeof FEED_AUDIENCES)[number];

export function isFeedAudience(value: unknown): value is FeedAudience {
  return (FEED_AUDIENCES as readonly unknown[]).includes(value);
}

/**
 * Whether an audience lets a viewer see a kind of post: everyone, or friends when the viewer is
 * one. (The author always sees their own; that is decided by the caller.)
 */
export function audienceAllows(
  audience: FeedAudience | null | undefined,
  isFriend: boolean,
): boolean {
  return audience === 'EVERYONE' || (audience === 'FRIENDS' && isFriend);
}

export const FEED_SETTING_KEYS: FeedSettingKey[] = [
  'trainings',
  'badges',
  'records',
  'joined',
];

/** The switch that lets the others see a personal post of this type. */
export const SETTING_OF_TYPE: Record<
  Exclude<FeedPostType, FeedPostType.TRAINING>,
  FeedSettingKey
> = {
  [FeedPostType.JOINED]: 'joined',
  [FeedPostType.BADGES]: 'badges',
  [FeedPostType.RECORD]: 'records',
};

/** A class without a known training time ends this long after it starts. */
export const DEFAULT_TRAINING_MINUTES = 60;

/** Badges claimed within this long of the member's latest badges post join it. */
export const BADGES_GROUP_MINUTES = 30;

/** Posts older than this are deleted by the daily job, with their reactions and comments. */
export const FEED_RETENTION_MONTHS = 12;

export const DEFAULT_FEED_LIMIT = 20;
export const MAX_FEED_LIMIT = 50;

const MINUTE_MS = 60 * 1000;

/** Whose name and photo a member shows: their trainee or trainer profile. */
export type MemberProfile =
  { kind: 'trainee'; id: string } | { kind: 'trainer'; id: string };

/**
 * The profile an account takes part in the feed as, or null when it isn't a member (not active,
 * or an admin account without a profile, which never appears in the feed). Trainees use their
 * trainee profile, trainers their trainer profile, an admin the trainer profile it is connected
 * to, else its trainee profile (as for results, `benchmark-owner.ts`).
 */
export function memberProfileOf(account: {
  role: AccountRole;
  status: AccountStatus;
  traineeProfileId: string | null;
  trainerProfileId: string | null;
}): MemberProfile | null {
  if (account.status !== AccountStatus.ACTIVE) return null;
  const trainee = account.traineeProfileId;
  const trainer = account.trainerProfileId;
  switch (account.role) {
    case AccountRole.TRAINEE:
      return trainee ? { kind: 'trainee', id: trainee } : null;
    case AccountRole.TRAINER:
      return trainer ? { kind: 'trainer', id: trainer } : null;
    default:
      if (trainer) return { kind: 'trainer', id: trainer };
      return trainee ? { kind: 'trainee', id: trainee } : null;
  }
}

/**
 * The switches that mean something for a member: trainees share all four; trainers only their
 * results and that they joined (they don't attend or earn badges, and their classes are posted
 * whatever they share).
 */
export function settingsFor(profile: MemberProfile): FeedSettingKey[] {
  return profile.kind === 'trainee' ? FEED_SETTING_KEYS : ['records', 'joined'];
}

/** The gym-local time of day of an instant, 'HH:mm:ss' (Postgres `time`). */
export function gymLocalTime(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Sofia',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('hour')}:${part('minute')}:${part('second')}`;
}

/**
 * When a class that started at `trainedAt` ends: at `endTime` (its training time's end,
 * 'HH:mm:ss') on the same gym-local day, the next day when that is not after the start; without
 * a training time, `DEFAULT_TRAINING_MINUTES` after the start.
 */
export function trainingEndsAt(
  trainedAt: Date,
  gymLocalDate: string,
  endTime: string | null,
): Date {
  if (!endTime) {
    return new Date(trainedAt.getTime() + DEFAULT_TRAINING_MINUTES * MINUTE_MS);
  }
  const [year, month, day] = gymLocalDate.split('-').map(Number);
  const [hour, minute] = endTime.split(':').map(Number);
  const end = fromGymLocalToUtc(year, month, day, hour, minute);
  return end.getTime() > trainedAt.getTime()
    ? end
    : fromGymLocalToUtc(year, month, day + 1, hour, minute);
}

/** A training card enters the feed once the class is over, or now for one saved later. */
export function trainingPostedAt(endsAt: Date, now: Date): Date {
  return endsAt.getTime() > now.getTime() ? endsAt : now;
}

/** Whether badges claimed `now` join the member's badges post made at `postedAt`. */
export function joinsBadgesPost(postedAt: Date, now: Date): boolean {
  return now.getTime() - postedAt.getTime() <= BADGES_GROUP_MINUTES * MINUTE_MS;
}

/** A result as a record post compares it: its score and when it was logged. */
export type RecordResult = Score & { id: string; createdAt: Date };

/**
 * Where a result stands against the same person's results of the same benchmark (Rx or scaled
 * alike) logged before it: a personal best when it beats every one of them (or is the first), and
 * the best of them (null for the first). A later, better result doesn't change it.
 */
export function recordStanding<T extends RecordResult>(
  scoreType: BenchmarkScoreType,
  result: T,
  others: T[],
): { personalBest: boolean; previousBest: T | null } {
  const earlier = others.filter(
    (r) =>
      r.id !== result.id && r.createdAt.getTime() < result.createdAt.getTime(),
  );
  let previousBest: T | null = null;
  for (const r of earlier) {
    if (!previousBest || compareScores(scoreType, r, previousBest) < 0) {
      previousBest = r;
    }
  }
  return {
    personalBest:
      !previousBest || compareScores(scoreType, result, previousBest) < 0,
    previousBest,
  };
}

/** Where the feed goes on from: the last post shown, newest first by (`postedAt`, `id`). */
export type FeedCursor = { postedAt: Date; id: string };

export function encodeCursor(cursor: FeedCursor): string {
  return Buffer.from(
    `${cursor.postedAt.toISOString()}|${cursor.id}`,
    'utf8',
  ).toString('base64url');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The cursor, or null when the text isn't one this API made. */
export function decodeCursor(text: string): FeedCursor | null {
  const decoded = Buffer.from(text, 'base64url').toString('utf8');
  const [iso, id, ...rest] = decoded.split('|');
  if (rest.length || !id || !UUID.test(id)) return null;
  const postedAt = new Date(iso);
  if (Number.isNaN(postedAt.getTime()) || postedAt.toISOString() !== iso) {
    return null;
  }
  return { postedAt, id };
}

/** Posts before this are old enough to delete. */
export function retentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - FEED_RETENTION_MONTHS);
  return cutoff;
}

/** An attendee of a class, as a training card sees them. */
export type CardAttendee = {
  traineeId: string;
  /** Their member account, or null (no account, not active). */
  accountId: string | null;
  /** They share their trainings with this viewer (everyone, or friends and the viewer is one). */
  shares: boolean;
  /** They and the viewer blocked one another (either way): never named to each other. */
  blocked?: boolean;
  /** They took themselves off this card. */
  excluded: boolean;
};

/**
 * What a viewer sees of a class's attendees: the members who share their trainings and haven't
 * taken themselves off it, plus the viewer when they trained in it (and didn't), and how many
 * others trained (anyone else, account or not, counted only).
 */
export function cardAttendees<T extends CardAttendee>(
  attendees: T[],
  viewerTraineeId: string | null,
): { shown: T[]; othersCount: number; includesMe: boolean } {
  const isMe = (a: T) => !!viewerTraineeId && a.traineeId === viewerTraineeId;
  const shown = attendees.filter(
    (a) =>
      !!a.accountId && !a.excluded && (isMe(a) || (a.shares && !a.blocked)),
  );
  return {
    shown,
    othersCount: attendees.length - shown.length,
    includesMe: shown.some(isMe),
  };
}

/** What decides whether a viewer sees a personal post. */
export type PersonalPostAccess = {
  viewerAccountId: string;
  actorAccountId: string;
  /** The actor is a member (active, with a profile). */
  actorIsMember: boolean;
  /** Who the actor shares this kind of post with. */
  audience: FeedAudience;
  /** The viewer and the actor are friends. */
  friends: boolean;
  /** One of them blocked the other. */
  blocked: boolean;
  /** Admins see past blocks, to moderate. */
  viewerIsAdmin: boolean;
  hidden: boolean;
  removed: boolean;
};

/**
 * Whether a viewer sees a personal post on the Everyone tab: never once removed; its actor
 * always (while they are a member), unless they took it off the feed; anyone else when the actor
 * is a member who shares that kind of post with them (everyone, or friends and they are one),
 * didn't take it off, and neither blocked the other (admins see past blocks). (The feed query is
 * the same rule in SQL.)
 */
export function seesPersonalPost(access: PersonalPostAccess): boolean {
  if (access.removed || access.hidden || !access.actorIsMember) return false;
  if (access.viewerAccountId === access.actorAccountId) return true;
  if (access.blocked && !access.viewerIsAdmin) return false;
  return audienceAllows(access.audience, access.friends);
}
