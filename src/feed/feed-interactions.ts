/** The reactions a member can give a post, in the picker's order. */
export const REACTION_TYPES = [
  'LIKE',
  'LOVE',
  'FIRE',
  'STRONG',
  'CLAP',
  'HAHA',
  'SAD',
] as const;

export type ReactionType = (typeof REACTION_TYPES)[number];

/** A comment's length after trimming. */
export const COMMENT_MIN_LENGTH = 1;
export const COMMENT_MAX_LENGTH = 500;

/** How much of a comment a notification quotes. */
export const EXCERPT_LENGTH = 80;

/** A post's reactions as the feed shows them. */
export type ReactionSummary = {
  /** Every type's count (0 for none). */
  counts: Record<ReactionType, number>;
  total: number;
  /** The three most given (ties in the picker's order), for the row of emoji. */
  top: ReactionType[];
  /** The viewer's own, or null. */
  mine: ReactionType | null;
};

export function reactionSummary(
  rows: { type: string; count: number }[],
  mine: string | null,
): ReactionSummary {
  const counts = Object.fromEntries(
    REACTION_TYPES.map((t) => [t, 0]),
  ) as Record<ReactionType, number>;
  for (const row of rows) {
    if (isReactionType(row.type)) counts[row.type] += row.count;
  }
  const top = REACTION_TYPES.filter((t) => counts[t] > 0)
    .sort((a, b) => counts[b] - counts[a])
    .slice(0, 3);
  return {
    counts,
    total: REACTION_TYPES.reduce((sum, t) => sum + counts[t], 0),
    top,
    mine: mine && isReactionType(mine) ? mine : null,
  };
}

export function isReactionType(value: string): value is ReactionType {
  return (REACTION_TYPES as readonly string[]).includes(value);
}

/** A comment's text as stored: line endings normalized and trimmed. */
export function normalizeComment(body: string): string {
  return body.replace(/\r\n?/g, '\n').trim();
}

/** Why a comment's text can't be saved, or null. */
export function commentProblem(body: string): string | null {
  const text = normalizeComment(body);
  if (text.length < COMMENT_MIN_LENGTH) return 'Write something first';
  if (text.length > COMMENT_MAX_LENGTH) {
    return `A comment is at most ${COMMENT_MAX_LENGTH} characters`;
  }
  return null;
}

/** The start of a comment, for a notification. */
export function excerpt(body: string): string {
  const text = body.replace(/\s+/g, ' ').trim();
  return text.length > EXCERPT_LENGTH
    ? `${text.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…`
    : text;
}

/** A stored comment as the thread needs it. */
export type ThreadComment = {
  id: string;
  parentId: string | null;
  createdAt: Date;
  deletedAt: Date | null;
  removedAt: Date | null;
};

/** Whether a comment is gone (deleted by its author or removed by an admin). */
export function isGone(c: ThreadComment): boolean {
  return !!c.deletedAt || !!c.removedAt;
}

/**
 * A post's comments as a thread: top-level comments oldest first, each with its replies oldest
 * first. A gone reply is left out; a gone top-level comment stays (as "deleted"/"removed") only
 * while it has replies. `hidden` comments (from a member the reader has a block with) are treated
 * as gone for that reader.
 */
export function commentThread<T extends ThreadComment>(
  comments: T[],
  hidden: (c: T) => boolean = () => false,
): (T & { replies: T[] })[] {
  const out = (c: T) => isGone(c) || hidden(c);
  const byAge = [...comments].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  const replies = new Map<string, T[]>();
  for (const c of byAge) {
    if (c.parentId && !out(c)) {
      replies.set(c.parentId, [...(replies.get(c.parentId) ?? []), c]);
    }
  }
  return byAge
    .filter((c) => !c.parentId)
    .map((c) => ({ ...c, replies: replies.get(c.id) ?? [] }))
    .filter((c) => !out(c) || c.replies.length > 0);
}

/** Who hears about a new comment, and as what. */
export type CommentRelation = 'OWNER' | 'COACH' | 'COMMENTER' | 'REPLY';

/**
 * The accounts a new comment notifies, each once with the strongest reason: the author of the
 * comment replied to (REPLY), the post's member (OWNER) or the class's coach (COACH), then those
 * who commented on the post before (COMMENTER). Never the commenter.
 */
export function commentRecipients(input: {
  commenterId: string;
  ownerId: string | null;
  coachId: string | null;
  repliedToId: string | null;
  earlierCommenterIds: string[];
}): Map<string, CommentRelation> {
  const result = new Map<string, CommentRelation>();
  const add = (id: string | null, relation: CommentRelation) => {
    if (id && id !== input.commenterId && !result.has(id)) {
      result.set(id, relation);
    }
  };
  add(input.repliedToId, 'REPLY');
  add(input.ownerId, 'OWNER');
  add(input.coachId, 'COACH');
  for (const id of input.earlierCommenterIds) add(id, 'COMMENTER');
  return result;
}
