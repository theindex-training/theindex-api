import {
  commentProblem,
  commentRecipients,
  commentThread,
  excerpt,
  normalizeComment,
  reactionSummary,
} from './feed-interactions';

describe('reactionSummary (FD-U10)', () => {
  it('counts each type, the total, the top three by count (ties in picker order) and mine', () => {
    const summary = reactionSummary(
      [
        { type: 'FIRE', count: 3 },
        { type: 'LIKE', count: 1 },
        { type: 'STRONG', count: 3 },
        { type: 'SAD', count: 1 },
      ],
      'STRONG',
    );
    expect(summary.total).toBe(8);
    expect(summary.top).toEqual(['FIRE', 'STRONG', 'LIKE']);
    expect(summary.counts.LOVE).toBe(0);
    expect(summary.mine).toBe('STRONG');
  });

  it('ignores types it does not know', () => {
    expect(reactionSummary([{ type: 'NOPE', count: 2 }], 'NOPE')).toMatchObject(
      { total: 0, top: [], mine: null },
    );
  });
});

describe('comment text (FD-U11)', () => {
  it('trims, keeps line breaks, and takes 1–500 characters', () => {
    expect(normalizeComment('  Great job!\r\nKeep going  ')).toBe(
      'Great job!\nKeep going',
    );
    expect(commentProblem('   ')).toBe('Write something first');
    expect(commentProblem('x'.repeat(500))).toBeNull();
    expect(commentProblem(` ${'x'.repeat(500)} `)).toBeNull();
    expect(commentProblem('x'.repeat(501))).toBe(
      'A comment is at most 500 characters',
    );
  });

  it('quotes the start of a comment on one line', () => {
    expect(excerpt('Nice\n\nwork')).toBe('Nice work');
    const long = excerpt('a'.repeat(200));
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('commentThread (FD-U12)', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));
  const c = (
    id: string,
    minute: number,
    extra: Partial<{ parentId: string; deletedAt: Date; removedAt: Date }> = {},
  ) => ({
    id,
    parentId: extra.parentId ?? null,
    createdAt: at(minute),
    deletedAt: extra.deletedAt ?? null,
    removedAt: extra.removedAt ?? null,
  });

  it('orders top-level comments and their replies oldest first', () => {
    const thread = commentThread([
      c('b', 2),
      c('a', 1),
      c('a2', 4, { parentId: 'a' }),
      c('a1', 3, { parentId: 'a' }),
    ]);
    expect(thread.map((t) => [t.id, t.replies.map((r) => r.id)])).toEqual([
      ['a', ['a1', 'a2']],
      ['b', []],
    ]);
  });

  it('keeps a gone comment only while it has replies, and drops gone replies', () => {
    const thread = commentThread([
      c('a', 1, { deletedAt: at(9) }),
      c('a1', 2, { parentId: 'a' }),
      c('b', 3, { removedAt: at(9) }),
      c('b1', 4, { parentId: 'b', deletedAt: at(9) }),
    ]);
    expect(thread.map((t) => t.id)).toEqual(['a']);
  });
});

describe('commentRecipients (FD-U13)', () => {
  it('tells each account once, with the strongest reason, never the commenter', () => {
    const to = commentRecipients({
      commenterId: 'me',
      ownerId: 'owner',
      coachId: null,
      repliedToId: 'owner',
      earlierCommenterIds: ['x', 'me', 'owner', 'x'],
    });
    expect([...to]).toEqual([
      ['owner', 'REPLY'],
      ['x', 'COMMENTER'],
    ]);
  });

  it("a class's comments tell its coach", () => {
    const to = commentRecipients({
      commenterId: 'me',
      ownerId: null,
      coachId: 'coach',
      repliedToId: null,
      earlierCommenterIds: [],
    });
    expect([...to]).toEqual([['coach', 'COACH']]);
  });
});
