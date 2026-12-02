import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { BenchmarkResultEntity } from '../benchmarks/benchmark.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationsService } from '../notifications/notifications.service';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { FeedPostType } from './feed-post-type.enum';
import {
  commentProblem,
  commentRecipients,
  commentThread,
  excerpt,
  isGone,
  normalizeComment,
  ReactionSummary,
  reactionSummary,
  ReactionType,
} from './feed-interactions';
import { MemberProfile, memberProfileOf } from './feed-rules';
import {
  FeedCommentEntity,
  FeedPostEntity,
  FeedReactionEntity,
  FeedReportEntity,
} from './feed.entity';
import {
  authorProfiles,
  FeedMember,
  FeedService,
  NOT_A_MEMBER_MESSAGE,
  People,
  resolveReports,
  Viewer,
} from './feed.service';
import { AccountEntity } from '../accounts/account.entity';
import { MemberBlockEntity } from './friends.entity';

/** A comment as a post's page shows it. */
export type FeedCommentView = {
  id: string;
  parentId: string | null;
  /** Null once the comment is gone (deleted or removed). */
  author: FeedMember | null;
  /** Null once the comment is gone. */
  body: string | null;
  createdAt: Date;
  editedAt: Date | null;
  deleted: boolean;
  removed: boolean;
  /** From a member the reader has a block with: shown only as a placeholder (it has replies). */
  unavailable: boolean;
  /** Admins: reports waiting on it; null for everyone else. */
  reportCount: number | null;
  can: { edit: boolean; delete: boolean; remove: boolean; report: boolean };
  replies: FeedCommentView[];
};

export type FeedReactionView = {
  member: FeedMember;
  type: ReactionType;
  createdAt: Date;
};

const COMMENT_NOT_FOUND = 'Comment not found';

/**
 * Reactions, comments and reports on feed posts, and the notifications they bring
 * (`FEED_REACTIONS`, `FEED_COMMENTS`: one per post and recipient, updated as more come;
 * `FEED_REPORTED` for the admins). Only members react, comment and report, on posts they can see.
 */
@Injectable()
export class FeedInteractionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly feed: FeedService,
    private readonly notifications: NotificationsService,
    private readonly photos: ProfilePhotosService,
  ) {}

  // ---- reactions ----

  /** Gives or changes the member's reaction; the post's member hears of a new one. */
  async react(
    accountId: string,
    postId: string,
    type: ReactionType,
  ): Promise<ReactionSummary> {
    const viewer = await this.member(accountId);
    const post = await this.feed.visiblePost(viewer, postId);
    await this.dataSource.transaction(async (m) => {
      const before = await m.findOne(FeedReactionEntity, {
        where: { postId, accountId },
      });
      await m.query(
        `INSERT INTO feed_reactions ("postId", "accountId", type) VALUES ($1, $2, $3)
         ON CONFLICT ("postId", "accountId") DO UPDATE SET type = EXCLUDED.type`,
        [postId, accountId, type],
      );
      await this.notifyReactions(m, post, accountId, !before);
    });
    return this.summary(postId, viewer);
  }

  /** Takes the member's reaction back. */
  async unreact(accountId: string, postId: string): Promise<ReactionSummary> {
    const viewer = await this.member(accountId);
    const post = await this.feed.visiblePost(viewer, postId);
    await this.dataSource.transaction(async (m) => {
      await m.delete(FeedReactionEntity, { postId, accountId });
      await this.notifyReactions(m, post, accountId, false);
    });
    return this.summary(postId, viewer);
  }

  /** Who reacted to a post, newest first (anyone who can see it). */
  async reactions(
    accountId: string,
    postId: string,
  ): Promise<FeedReactionView[]> {
    const viewer = await this.feed.viewer(accountId);
    await this.feed.visiblePost(viewer, postId);
    const m = this.dataSource.manager;
    const rows = (
      await m.find(FeedReactionEntity, {
        where: { postId },
        order: { createdAt: 'DESC' },
      })
    ).filter((r) => !viewer.blocks.has(r.accountId));
    const profiles = await authorProfiles(
      m,
      rows.map((r) => r.accountId),
    );
    const people = new People(m, this.photos);
    for (const profile of profiles.values()) people.want(profile);
    await people.load();
    return rows
      .filter((r) => profiles.has(r.accountId))
      .map((r) => ({
        member: people.member(profiles.get(r.accountId)!, r.accountId),
        type: r.type as ReactionType,
        createdAt: r.createdAt,
      }));
  }

  // ---- comments ----

  /** A post's comments: top-level oldest first, each with its replies. */
  async comments(
    accountId: string,
    postId: string,
  ): Promise<FeedCommentView[]> {
    const viewer = await this.feed.viewer(accountId);
    await this.feed.visiblePost(viewer, postId);
    return this.thread(viewer, postId);
  }

  /**
   * Adds a comment, or a reply (`parentId`: a reply to a reply goes under the same top-level
   * comment). Tells the post's member (or the class's coach), the author replied to and those who
   * commented before.
   */
  async addComment(
    accountId: string,
    postId: string,
    input: { body: string; parentId?: string | null },
  ): Promise<FeedCommentView> {
    const viewer = await this.member(accountId);
    const post = await this.feed.visiblePost(viewer, postId);
    const problem = commentProblem(input.body);
    if (problem) throw new BadRequestException(problem);
    const id = await this.dataSource.transaction(async (m) => {
      let parent: FeedCommentEntity | null = null;
      if (input.parentId) {
        parent = await m.findOne(FeedCommentEntity, {
          where: { id: input.parentId, postId },
        });
        if (!parent || isGone(parent) || viewer.blocks.has(parent.accountId)) {
          throw new BadRequestException('That comment is no longer there');
        }
        if (parent.parentId) {
          const top = await m.findOne(FeedCommentEntity, {
            where: { id: parent.parentId },
          });
          if (!top)
            throw new BadRequestException('That comment is no longer there');
          // One level of replies: under the same top-level comment, still telling the author.
          parent = { ...top, accountId: parent.accountId };
        }
      }
      const saved = await m.save(
        m.create(FeedCommentEntity, {
          postId,
          accountId,
          parentId: parent?.id ?? null,
          body: normalizeComment(input.body),
        }),
      );
      await this.notifyComment(m, post, saved, parent?.accountId ?? null);
      return saved.id;
    });
    const thread = await this.thread(viewer, postId);
    return findComment(thread, id)!;
  }

  /** The author changes their comment's text. */
  async editComment(
    accountId: string,
    commentId: string,
    body: string,
  ): Promise<FeedCommentView> {
    const viewer = await this.feed.viewer(accountId);
    const comment = await this.visibleComment(viewer, commentId);
    if (comment.accountId !== accountId) {
      throw new ForbiddenException('This comment is not yours');
    }
    const problem = commentProblem(body);
    if (problem) throw new BadRequestException(problem);
    await this.dataSource
      .getRepository(FeedCommentEntity)
      .update(
        { id: commentId },
        { body: normalizeComment(body), editedAt: new Date() },
      );
    const thread = await this.thread(viewer, comment.postId);
    return findComment(thread, commentId)!;
  }

  /**
   * The author deletes their comment (it stays as "Comment deleted", text cleared, while it has
   * replies); an admin removes anyone's ("Comment removed"), which resolves its reports.
   */
  async deleteComment(
    accountId: string,
    commentId: string,
  ): Promise<{ deleted: true }> {
    const viewer = await this.feed.viewer(accountId);
    const comment = await this.visibleComment(viewer, commentId);
    const own = comment.accountId === accountId;
    if (!own && viewer.role !== AccountRole.ADMIN) {
      throw new ForbiddenException('This comment is not yours');
    }
    await this.dataSource.transaction(async (m) => {
      // First: deleting the comment cascades to its reports, which would leave the admins'
      // notifications waiting.
      await resolveReports(m, this.notifications, { commentId });
      if (own) {
        const replies = await m.count(FeedCommentEntity, {
          where: { parentId: commentId },
        });
        if (replies) {
          await m.update(
            FeedCommentEntity,
            { id: commentId },
            { deletedAt: new Date(), body: '' },
          );
        } else {
          await m.delete(FeedCommentEntity, { id: commentId });
        }
      } else {
        await m.update(
          FeedCommentEntity,
          { id: commentId },
          { removedAt: new Date() },
        );
      }
    });
    return { deleted: true };
  }

  // ---- reports ----

  /** A member reports a post to the admins (once; 409 for their own). */
  async reportPost(
    accountId: string,
    postId: string,
  ): Promise<{ reported: true }> {
    const viewer = await this.member(accountId);
    const post = await this.feed.visiblePost(viewer, postId);
    if (post.actorAccountId === accountId) {
      throw new ConflictException('You can’t report your own post');
    }
    await this.report(accountId, post, null);
    return { reported: true };
  }

  /** A member reports a comment to the admins (once; 409 for their own). */
  async reportComment(
    accountId: string,
    commentId: string,
  ): Promise<{ reported: true }> {
    const viewer = await this.member(accountId);
    const comment = await this.visibleComment(viewer, commentId);
    if (comment.accountId === accountId) {
      throw new ConflictException('You can’t report your own comment');
    }
    if (isGone(comment) || viewer.blocks.has(comment.accountId)) {
      throw new NotFoundException(COMMENT_NOT_FOUND);
    }
    const post = await this.dataSource
      .getRepository(FeedPostEntity)
      .findOneOrFail({ where: { id: comment.postId } });
    await this.report(accountId, post, comment);
    return { reported: true };
  }

  /** An admin leaves a reported post or comment as it is: its reports are resolved. */
  async dismissReports(target: {
    postId: string;
    commentId?: string | null;
  }): Promise<{ dismissed: true }> {
    await this.dataSource.transaction((m) =>
      resolveReports(
        m,
        this.notifications,
        target.commentId
          ? { commentId: target.commentId }
          : { postId: target.postId },
      ),
    );
    return { dismissed: true };
  }

  // ---- internals ----

  private async member(accountId: string): Promise<Viewer> {
    const viewer = await this.feed.viewer(accountId);
    if (!viewer.profile) throw new ForbiddenException(NOT_A_MEMBER_MESSAGE);
    return viewer;
  }

  /** A post's reactions as the viewer sees them (without those of members they have a block with). */
  private async summary(
    postId: string,
    viewer: Viewer,
  ): Promise<ReactionSummary> {
    const m = this.dataSource.manager;
    const [rows, mine] = await Promise.all([
      m.query<{ type: string; count: string }[]>(
        `SELECT type, count(*) AS count FROM feed_reactions
         WHERE "postId" = $1 AND NOT ("accountId" = ANY($2)) GROUP BY type`,
        [postId, [...viewer.blocks]],
      ),
      m.findOne(FeedReactionEntity, {
        where: { postId, accountId: viewer.accountId },
      }),
    ]);
    return reactionSummary(
      rows.map((r) => ({ type: r.type, count: Number(r.count) })),
      mine?.type ?? null,
    );
  }

  /** A comment whose post the viewer can see (404 otherwise). */
  private async visibleComment(
    viewer: Viewer,
    commentId: string,
  ): Promise<FeedCommentEntity> {
    const comment = await this.dataSource
      .getRepository(FeedCommentEntity)
      .findOne({ where: { id: commentId } });
    if (!comment || comment.removedAt) {
      throw new NotFoundException(COMMENT_NOT_FOUND);
    }
    await this.feed.visiblePost(viewer, comment.postId);
    return comment;
  }

  private async thread(
    viewer: Viewer,
    postId: string,
  ): Promise<FeedCommentView[]> {
    const m = this.dataSource.manager;
    const rows = await m.find(FeedCommentEntity, { where: { postId } });
    const unavailable = (c: FeedCommentEntity) =>
      viewer.blocks.has(c.accountId);
    const threaded = commentThread(rows, unavailable);
    const shown = threaded.flatMap((c) => [c, ...c.replies]);
    const profiles = await authorProfiles(
      m,
      shown.map((c) => c.accountId),
    );
    const people = new People(m, this.photos);
    for (const profile of profiles.values()) people.want(profile);
    await people.load();
    const isAdmin = viewer.role === AccountRole.ADMIN;
    const reports = isAdmin
      ? await m.query<{ commentId: string; count: string }[]>(
          `SELECT "commentId", count(*) AS count FROM feed_reports
           WHERE "postId" = $1 AND "commentId" IS NOT NULL AND "resolvedAt" IS NULL
           GROUP BY "commentId"`,
          [postId],
        )
      : null;

    const view = (c: FeedCommentEntity): Omit<FeedCommentView, 'replies'> => {
      const hidden = !isGone(c) && unavailable(c);
      const gone = isGone(c) || hidden;
      const profile = profiles.get(c.accountId);
      const own = c.accountId === viewer.accountId;
      return {
        id: c.id,
        parentId: c.parentId,
        author: !gone && profile ? people.member(profile, c.accountId) : null,
        body: gone ? null : c.body,
        createdAt: c.createdAt,
        editedAt: gone ? null : c.editedAt,
        deleted: !!c.deletedAt,
        removed: !!c.removedAt,
        unavailable: hidden,
        reportCount: reports
          ? Number(reports.find((r) => r.commentId === c.id)?.count ?? 0)
          : null,
        can: {
          edit: own && !gone,
          delete: own && !gone,
          remove: isAdmin && !own && !gone,
          report: !!viewer.profile && !own && !gone,
        },
      };
    };
    return threaded.map((c) => ({
      ...view(c),
      replies: c.replies.map((r) => ({ ...view(r), replies: [] })),
    }));
  }

  private async report(
    accountId: string,
    post: FeedPostEntity,
    comment: FeedCommentEntity | null,
  ): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      const existing = await m.findOne(FeedReportEntity, {
        where: {
          reporterAccountId: accountId,
          postId: post.id,
          commentId: comment ? comment.id : IsNull(),
        },
      });
      if (existing) {
        // Already waiting: nothing new. Reported again after a dismissal: it waits again.
        if (!existing.resolvedAt) return;
        await m.update(
          FeedReportEntity,
          { id: existing.id },
          { resolvedAt: null },
        );
      } else {
        await m.insert(FeedReportEntity, {
          reporterAccountId: accountId,
          postId: post.id,
          commentId: comment?.id ?? null,
        });
      }
      const subjectId = comment?.id ?? post.id;
      const params = {
        postId: post.id,
        commentId: comment?.id ?? null,
        kind: comment ? 'COMMENT' : 'POST',
        postType: post.type,
        excerpt: comment ? excerpt(comment.body) : null,
      };
      for (const adminId of await this.adminIds(m)) {
        await this.notifications.upsertFor(
          m,
          adminId,
          NotificationType.FEED_REPORTED,
          subjectId,
          params,
        );
      }
    });
  }

  private async adminIds(m: EntityManager): Promise<string[]> {
    const admins = await m.find(AccountEntity, {
      select: { id: true },
      where: { role: AccountRole.ADMIN, status: AccountStatus.ACTIVE },
    });
    return admins.map((a) => a.id);
  }

  /**
   * The post's member hears how many others reacted, and who last (unread again for a new
   * reaction); with none left, the notification goes.
   */
  private async notifyReactions(
    m: EntityManager,
    post: FeedPostEntity,
    reactorId: string,
    isNew: boolean,
  ): Promise<void> {
    const owner = post.actorAccountId;
    if (!owner || owner === reactorId) return;
    const others = await m.find(FeedReactionEntity, {
      where: { postId: post.id },
      order: { createdAt: 'DESC' },
    });
    const fromOthers = others.filter((r) => r.accountId !== owner);
    if (!fromOthers.length) {
      await this.notifications.removeFor(
        m,
        owner,
        NotificationType.FEED_REACTIONS,
        post.id,
      );
      return;
    }
    const latest = fromOthers[0];
    await this.notifications.upsertFor(
      m,
      owner,
      NotificationType.FEED_REACTIONS,
      post.id,
      {
        ...(await this.postContext(m, post)),
        count: fromOthers.length,
        latestName: await this.nameOf(m, latest.accountId),
        latestType: latest.type,
      },
      isNew,
    );
  }

  /** Tells each recipient of a new comment (`commentRecipients`), one notification per post. */
  private async notifyComment(
    m: EntityManager,
    post: FeedPostEntity,
    comment: FeedCommentEntity,
    repliedToId: string | null,
  ): Promise<void> {
    const earlier = await m.find(FeedCommentEntity, {
      select: {
        accountId: true,
        createdAt: true,
        deletedAt: true,
        removedAt: true,
        id: true,
        parentId: true,
      },
      where: { postId: post.id },
      order: { createdAt: 'ASC' },
    });
    const coachId =
      post.type === FeedPostType.TRAINING && post.trainerId
        ? await this.coachAccount(m, post.trainerId)
        : null;
    const recipients = commentRecipients({
      commenterId: comment.accountId,
      ownerId: post.actorAccountId,
      coachId,
      repliedToId,
      earlierCommenterIds: earlier
        .filter((c) => c.id !== comment.id && !isGone(c))
        .map((c) => c.accountId),
    });
    if (!recipients.size) return;
    const context = await this.postContext(m, post);
    const latestName = await this.nameOf(m, comment.accountId);
    const commenters = [
      ...new Set(earlier.filter((c) => !isGone(c)).map((c) => c.accountId)),
    ];
    for (const [recipient, relation] of recipients) {
      // Never to someone who can no longer see the post (the notification quotes the comment),
      // nor to someone who has a block with the commenter.
      if (await this.blockedBetween(m, recipient, comment.accountId)) continue;
      if (!(await this.canSee(recipient, post.id))) continue;
      await this.notifications.upsertFor(
        m,
        recipient,
        NotificationType.FEED_COMMENTS,
        post.id,
        {
          ...context,
          relation,
          count: commenters.filter((id) => id !== recipient).length,
          latestName,
          excerpt: excerpt(comment.body),
        },
      );
    }
  }

  /** One of the two blocked the other (admins included: a block holds for a notification). */
  private async blockedBetween(
    m: EntityManager,
    x: string,
    y: string,
  ): Promise<boolean> {
    return !!(await m.count(MemberBlockEntity, {
      where: [
        { blockerAccountId: x, blockedAccountId: y },
        { blockerAccountId: y, blockedAccountId: x },
      ],
    }));
  }

  /** Whether the account can see the post now (it may have been hidden or stopped sharing). */
  private async canSee(accountId: string, postId: string): Promise<boolean> {
    try {
      await this.feed.visiblePost(await this.feed.viewer(accountId), postId);
      return true;
    } catch {
      return false;
    }
  }

  /** What a notification names about a post: its type, and a record's benchmark. */
  private async postContext(
    m: EntityManager,
    post: FeedPostEntity,
  ): Promise<{ postType: FeedPostType; benchmark: string | null }> {
    let benchmark: string | null = null;
    if (post.type === FeedPostType.RECORD && post.subjectId) {
      const result = await m.findOne(BenchmarkResultEntity, {
        where: { id: post.subjectId },
        relations: { benchmark: true },
      });
      benchmark = result?.benchmark?.name ?? null;
    }
    return { postType: post.type, benchmark };
  }

  /** The coach's member account, if they have one. */
  private async coachAccount(
    m: EntityManager,
    trainerId: string,
  ): Promise<string | null> {
    const accounts = await m.find(AccountEntity, {
      where: { trainerProfileId: trainerId },
    });
    const account = accounts.find(
      (a) => memberProfileOf(a)?.kind === 'trainer',
    );
    return account?.id ?? null;
  }

  /** A member's name (never the nickname), for a notification. */
  private async nameOf(m: EntityManager, accountId: string): Promise<string> {
    const profile: MemberProfile | undefined = (
      await authorProfiles(m, [accountId])
    ).get(accountId);
    if (!profile) return '';
    const entity =
      profile.kind === 'trainee' ? TraineeProfileEntity : TrainerProfileEntity;
    const row = await m.findOne(entity, {
      select: { id: true, name: true },
      where: { id: profile.id },
    });
    return row?.name ?? '';
  }
}

function findComment(
  thread: FeedCommentView[],
  id: string,
): FeedCommentView | undefined {
  for (const c of thread) {
    if (c.id === id) return c;
    const reply = c.replies.find((r) => r.id === id);
    if (reply) return reply;
  }
  return undefined;
}
