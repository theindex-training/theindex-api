import {
  friendPair,
  inCooldown,
  relationOf,
  REQUEST_COOLDOWN_DAYS,
  sendOutcome,
  StoredRequest,
  suggestionSince,
  withdrawOutcome,
} from './friends-rules';

const NOW = new Date('2026-12-10T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const request = (change: Partial<StoredRequest> = {}): StoredRequest => ({
  createdAt: daysAgo(40),
  declinedAt: null,
  withdrawnAt: null,
  ...change,
});

describe('friendPair (FR-U03)', () => {
  it('orders the two accounts, so a pair has one row', () => {
    expect(friendPair('b', 'a')).toEqual(['a', 'b']);
    expect(friendPair('a', 'b')).toEqual(['a', 'b']);
  });
});

describe('inCooldown (FR-U04)', () => {
  it(`holds a decline for ${REQUEST_COOLDOWN_DAYS} days`, () => {
    expect(inCooldown(null, NOW)).toBe(false);
    expect(inCooldown(daysAgo(29), NOW)).toBe(true);
    expect(inCooldown(daysAgo(30), NOW)).toBe(false);
  });
});

describe('sendOutcome (FR-U05)', () => {
  it('asking someone who asked first makes friends', () => {
    expect(sendOutcome({ mine: null, theirs: request(), now: NOW })).toBe(
      'ACCEPT',
    );
  });

  it('a first request is new; a waiting one changes nothing', () => {
    expect(sendOutcome({ mine: null, theirs: null, now: NOW })).toBe('NEW');
    expect(sendOutcome({ mine: request(), theirs: null, now: NOW })).toBe(
      'NOTHING',
    );
  });

  it('within a decline it stays silent, after it it is new again', () => {
    const declined = request({ declinedAt: daysAgo(3) });
    expect(sendOutcome({ mine: declined, theirs: null, now: NOW })).toBe(
      'NOTHING',
    );
    expect(
      sendOutcome({
        mine: { ...declined, withdrawnAt: daysAgo(1) },
        theirs: null,
        now: NOW,
      }),
    ).toBe('SILENT');
    expect(
      sendOutcome({
        mine: request({ declinedAt: daysAgo(31) }),
        theirs: null,
        now: NOW,
      }),
    ).toBe('NEW');
  });

  it('their declined or withdrawn request does not make friends', () => {
    expect(
      sendOutcome({
        mine: null,
        theirs: request({ declinedAt: daysAgo(1) }),
        now: NOW,
      }),
    ).toBe('NEW');
  });
});

describe('withdrawOutcome (FR-U06)', () => {
  it('keeps a declined request within its cooldown, deletes any other', () => {
    expect(withdrawOutcome(request(), NOW)).toBe('DELETE');
    expect(withdrawOutcome(request({ declinedAt: daysAgo(2) }), NOW)).toBe(
      'KEEP',
    );
    expect(withdrawOutcome(request({ declinedAt: daysAgo(40) }), NOW)).toBe(
      'DELETE',
    );
  });
});

describe('relationOf (FR-U07)', () => {
  const none = {
    self: false,
    friends: false,
    blockedByMe: false,
    mine: null,
    theirs: null,
  };

  it('names how two members stand', () => {
    expect(relationOf({ ...none, self: true })).toBe('SELF');
    expect(relationOf(none)).toBe('NONE');
    expect(relationOf({ ...none, friends: true })).toBe('FRIENDS');
    expect(relationOf({ ...none, theirs: request() })).toBe('REQUEST_RECEIVED');
    expect(relationOf({ ...none, mine: request() })).toBe('REQUEST_SENT');
    expect(relationOf({ ...none, blockedByMe: true, friends: true })).toBe(
      'BLOCKED',
    );
  });

  it('a declined request still looks sent to the asker; a withdrawn one does not', () => {
    expect(
      relationOf({ ...none, mine: request({ declinedAt: daysAgo(1) }) }),
    ).toBe('REQUEST_SENT');
    expect(
      relationOf({
        ...none,
        mine: request({ declinedAt: daysAgo(1), withdrawnAt: daysAgo(0) }),
      }),
    ).toBe('NONE');
    // The one who declined it sees no request.
    expect(
      relationOf({ ...none, theirs: request({ declinedAt: daysAgo(1) }) }),
    ).toBe('NONE');
  });
});

describe('suggestionSince (FR-U08)', () => {
  it('looks back 90 days', () => {
    expect(suggestionSince(NOW)).toEqual(daysAgo(90));
  });
});
