import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { BenchmarkScoreType } from '../benchmarks/enums/benchmark-score-type.enum';
import {
  cardAttendees,
  decodeCursor,
  encodeCursor,
  gymLocalTime,
  joinsBadgesPost,
  memberProfileOf,
  recordStanding,
  retentionCutoff,
  seesPersonalPost,
  audienceAllows,
  settingsFor,
  trainingEndsAt,
  trainingPostedAt,
} from './feed-rules';

const account = (
  role: AccountRole,
  extra: Partial<{
    status: AccountStatus;
    traineeProfileId: string | null;
    trainerProfileId: string | null;
  }> = {},
) => ({
  role,
  status: AccountStatus.ACTIVE,
  traineeProfileId: null,
  trainerProfileId: null,
  ...extra,
});

describe('memberProfileOf (FD-U01)', () => {
  it('trainees and trainers take part as their own profile', () => {
    expect(
      memberProfileOf(account(AccountRole.TRAINEE, { traineeProfileId: 't1' })),
    ).toEqual({ kind: 'trainee', id: 't1' });
    expect(
      memberProfileOf(account(AccountRole.TRAINER, { trainerProfileId: 'c1' })),
    ).toEqual({ kind: 'trainer', id: 'c1' });
  });

  it('an admin with a trainer profile is that trainer; one without a profile is no member', () => {
    expect(
      memberProfileOf(account(AccountRole.ADMIN, { trainerProfileId: 'c1' })),
    ).toEqual({ kind: 'trainer', id: 'c1' });
    expect(memberProfileOf(account(AccountRole.ADMIN))).toBeNull();
  });

  it('a disabled account, or one not connected yet, is no member', () => {
    expect(
      memberProfileOf(
        account(AccountRole.TRAINEE, {
          traineeProfileId: 't1',
          status: AccountStatus.DISABLED,
        }),
      ),
    ).toBeNull();
    expect(memberProfileOf(account(AccountRole.TRAINEE))).toBeNull();
  });
});

describe('settingsFor (FD-U02)', () => {
  it('trainees share all four kinds; trainers only results and joining', () => {
    expect(settingsFor({ kind: 'trainee', id: 't' })).toEqual([
      'trainings',
      'badges',
      'records',
      'joined',
    ]);
    expect(settingsFor({ kind: 'trainer', id: 'c' })).toEqual([
      'records',
      'joined',
    ]);
  });
});

describe('training times (FD-U03)', () => {
  it('reads the gym-local time of day, with midnight as 00', () => {
    // 18:30 in Sofia (UTC+2 in winter).
    expect(gymLocalTime(new Date('2026-12-01T16:30:00Z'))).toBe('18:30:00');
    expect(gymLocalTime(new Date('2026-12-01T22:00:00Z'))).toBe('00:00:00');
  });

  it('a class ends at its training time on the same day', () => {
    const start = new Date('2026-12-01T16:30:00Z');
    expect(trainingEndsAt(start, '2026-12-01', '19:30:00')).toEqual(
      new Date('2026-12-01T17:30:00Z'),
    );
  });

  it('an end not after the start is the next day; no training time is an hour', () => {
    const late = new Date('2026-12-01T21:00:00Z'); // 23:00 Sofia
    expect(trainingEndsAt(late, '2026-12-01', '00:30:00')).toEqual(
      new Date('2026-12-01T22:30:00Z'),
    );
    expect(trainingEndsAt(late, '2026-12-01', null)).toEqual(
      new Date('2026-12-01T22:00:00Z'),
    );
  });

  it('a card enters the feed when the class ends, or now when saved later', () => {
    const end = new Date('2026-12-01T17:30:00Z');
    expect(trainingPostedAt(end, new Date('2026-12-01T16:00:00Z'))).toBe(end);
    const later = new Date('2026-12-02T09:00:00Z');
    expect(trainingPostedAt(end, later)).toBe(later);
  });
});

describe('joinsBadgesPost (FD-U04)', () => {
  it('claims within 30 minutes join the latest badges post', () => {
    const at = new Date('2027-01-01T10:00:00Z');
    expect(joinsBadgesPost(at, new Date('2027-01-01T10:30:00Z'))).toBe(true);
    expect(joinsBadgesPost(at, new Date('2027-01-01T10:30:01Z'))).toBe(false);
  });
});

describe('recordStanding (FD-U05)', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));
  const load = (id: string, kg: number, minute: number) => ({
    id,
    createdAt: at(minute),
    timeSeconds: null,
    capped: false,
    rounds: null,
    reps: null,
    loadKg: kg,
  });

  it('the first result is a personal best with nothing before it', () => {
    const first = load('a', 100, 0);
    expect(recordStanding(BenchmarkScoreType.LOAD, first, [first])).toEqual({
      personalBest: true,
      previousBest: null,
    });
  });

  it('a result beating everything logged before it is one; a later, better one changes nothing', () => {
    const a = load('a', 100, 0);
    const b = load('b', 90, 1);
    const c = load('c', 110, 2);
    const d = load('d', 120, 3);
    const all = [a, b, c, d];
    expect(recordStanding(BenchmarkScoreType.LOAD, c, all)).toEqual({
      personalBest: true,
      previousBest: a,
    });
    expect(recordStanding(BenchmarkScoreType.LOAD, b, all).personalBest).toBe(
      false,
    );
  });

  it('equalling the best is not a personal best; for time, lower wins', () => {
    const a = load('a', 100, 0);
    const b = load('b', 100, 1);
    expect(
      recordStanding(BenchmarkScoreType.LOAD, b, [a, b]).personalBest,
    ).toBe(false);
    const time = (id: string, s: number, minute: number) => ({
      ...load(id, 0, minute),
      loadKg: null,
      timeSeconds: s,
    });
    const slow = time('s', 300, 0);
    const fast = time('f', 270, 1);
    expect(recordStanding(BenchmarkScoreType.TIME, fast, [slow, fast])).toEqual(
      { personalBest: true, previousBest: slow },
    );
  });
});

describe('cursor (FD-U06)', () => {
  it('round-trips; anything else is no cursor', () => {
    const cursor = {
      postedAt: new Date('2026-12-01T10:00:00.123Z'),
      id: '7d1d0b8e-3c5a-4f7e-9a8b-0c1d2e3f4a5b',
    };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor('nonsense')).toBeNull();
    expect(
      decodeCursor(Buffer.from('2026-12-01|not-a-uuid').toString('base64url')),
    ).toBeNull();
  });
});

describe('retentionCutoff (FD-U07)', () => {
  it('is twelve months back', () => {
    expect(retentionCutoff(new Date('2027-12-15T08:00:00Z'))).toEqual(
      new Date('2026-12-15T08:00:00Z'),
    );
  });
});

describe('cardAttendees (FD-U08)', () => {
  const a = (
    traineeId: string,
    accountId: string | null,
    shares: boolean,
    excluded = false,
  ) => ({ traineeId, accountId, shares, excluded });

  it('shows members who share, plus the viewer; everyone else is counted', () => {
    const attendees = [
      a('t1', 'a1', true),
      a('t2', 'a2', false),
      a('t3', null, false),
      a('me', 'a9', false),
      a('t4', 'a4', true, true),
    ];
    const seen = cardAttendees(attendees, 'me');
    expect(seen.shown.map((x) => x.traineeId)).toEqual(['t1', 'me']);
    expect(seen.othersCount).toBe(3);
    expect(seen.includesMe).toBe(true);

    const other = cardAttendees(attendees, 't3');
    expect(other.shown.map((x) => x.traineeId)).toEqual(['t1']);
    expect(other.othersCount).toBe(4);
    expect(other.includesMe).toBe(false);
  });

  it('a sharer the viewer has a block with is counted, not named (FR-U02)', () => {
    const seen = cardAttendees(
      [{ ...a('t1', 'a1', true), blocked: true }, a('t2', 'a2', true)],
      'me',
    );
    expect(seen.shown.map((x) => x.traineeId)).toEqual(['t2']);
    expect(seen.othersCount).toBe(1);
  });

  it('a viewer who took themselves off the card is counted, not shown', () => {
    const seen = cardAttendees([a('me', 'a9', true, true)], 'me');
    expect(seen).toEqual({ shown: [], othersCount: 1, includesMe: false });
  });
});

describe('seesPersonalPost (FD-U09)', () => {
  const base = {
    viewerAccountId: 'v',
    actorAccountId: 'x',
    actorIsMember: true,
    audience: 'NOBODY' as const,
    friends: false,
    blocked: false,
    viewerIsAdmin: false,
    hidden: false,
    removed: false,
  };

  it('others see it only while the actor shares that kind with them; the actor always', () => {
    expect(seesPersonalPost(base)).toBe(false);
    expect(seesPersonalPost({ ...base, audience: 'EVERYONE' })).toBe(true);
    expect(seesPersonalPost({ ...base, viewerAccountId: 'x' })).toBe(true);
  });

  it('friends-only sharing reaches friends, and nobody else', () => {
    expect(seesPersonalPost({ ...base, audience: 'FRIENDS' })).toBe(false);
    expect(
      seesPersonalPost({ ...base, audience: 'FRIENDS', friends: true }),
    ).toBe(true);
    // Being friends never shows what isn't shared at all (opt-in).
    expect(seesPersonalPost({ ...base, friends: true })).toBe(false);
  });

  it('a block hides it either way, except from admins (they moderate)', () => {
    const shared = { ...base, audience: 'EVERYONE' as const, friends: true };
    expect(seesPersonalPost({ ...shared, blocked: true })).toBe(false);
    expect(
      seesPersonalPost({ ...shared, blocked: true, viewerIsAdmin: true }),
    ).toBe(true);
  });

  it('nobody sees it removed, taken off the feed, or once the actor is no member', () => {
    for (const change of [
      { removed: true },
      { hidden: true },
      { actorIsMember: false },
    ]) {
      expect(
        seesPersonalPost({ ...base, audience: 'EVERYONE', ...change }),
      ).toBe(false);
    }
  });
});

describe('audienceAllows (FR-U01)', () => {
  it('everyone always, friends only for friends, nobody never', () => {
    expect(audienceAllows('EVERYONE', false)).toBe(true);
    expect(audienceAllows('FRIENDS', true)).toBe(true);
    expect(audienceAllows('FRIENDS', false)).toBe(false);
    expect(audienceAllows('NOBODY', true)).toBe(false);
    expect(audienceAllows(null, true)).toBe(false);
  });
});
