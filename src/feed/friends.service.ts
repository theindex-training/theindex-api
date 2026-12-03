import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { containsPattern } from '../common/utils/like.util';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationsService } from '../notifications/notifications.service';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { memberProfileOf } from './feed-rules';
import {
  ACTOR_IS_MEMBER,
  authorProfiles,
  FeedMember,
  FeedService,
  NOT_A_MEMBER_MESSAGE,
  People,
  TRAINEE_MEMBER,
  Viewer,
} from './feed.service';
import {
  FriendRequestEntity,
  FriendshipEntity,
  FriendSuggestionDismissalEntity,
  MemberBlockEntity,
} from './friends.entity';
import {
  DEFAULT_DIRECTORY_LIMIT,
  friendPair,
  FriendRelation,
  isPending,
  looksSent,
  relationOf,
  sendOutcome,
  SUGGESTION_LIMIT,
  SUGGESTION_MIN_TOGETHER,
  suggestionSince,
  withdrawOutcome,
} from './friends-rules';

export type FriendView = { member: FeedMember; since: Date };
export type FriendRequestView = { member: FeedMember; createdAt: Date };
export type FriendsOverview = {
  friends: FriendView[];
  /** Requests waiting for the viewer's answer, newest first. */
  incoming: FriendRequestView[];
  /** The viewer's requests that show as sent, newest first. */
  outgoing: FriendRequestView[];
};
export type DirectoryRow = { member: FeedMember; relation: FriendRelation };
export type DirectoryPage = {
  total: number;
  offset: number;
  limit: number;
  rows: DirectoryRow[];
};
export type FriendSuggestion = {
  member: FeedMember;
  /** Classes the two trained in together over the last `SUGGESTION_DAYS`. */
  trainedTogether: number;
};
export type BlockedView = { member: FeedMember; blockedAt: Date };

const MEMBER_NOT_FOUND = 'Member not found';

/** The name a member account takes part as (`memberProfileOf` in SQL; `a` is the account). */
const MEMBER_NAME = `CASE a.role WHEN 'TRAINEE' THEN tp.name WHEN 'TRAINER' THEN tr.name
  ELSE COALESCE(tr.name, tp.name) END`;
/** The profile the member takes part as (`memberProfileOf`) is active. */
const MEMBER_PROFILE_ACTIVE = `(CASE a.role WHEN 'TRAINEE' THEN tp."isActive"
  WHEN 'TRAINER' THEN tr."isActive" ELSE COALESCE(tr."isActive", tp."isActive") END)`;

/**
 * Friends in the feed (phase 3): mutual requests, friendships, blocks, the directory of every
 * member with an active profile, and suggestions from the classes trained together. Only members take part; an admin
 * without a profile has none of it.
 */
@Injectable()
export class FriendsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly feed: FeedService,
    private readonly notifications: NotificationsService,
    private readonly photos: ProfilePhotosService,
  ) {}

  // ---- reading ----

  /** The viewer's friends (by name), and the requests waiting either way. */
  async overview(accountId: string): Promise<FriendsOverview> {
    const viewer = await this.member(accountId);
    const m = this.dataSource.manager;
    const [friendships, incoming, outgoing] = await Promise.all([
      m.find(FriendshipEntity, {
        where: [{ accountA: accountId }, { accountB: accountId }],
      }),
      m.find(FriendRequestEntity, {
        where: { toAccountId: accountId },
        order: { createdAt: 'DESC' },
      }),
      m.find(FriendRequestEntity, {
        where: { fromAccountId: accountId },
        order: { createdAt: 'DESC' },
      }),
    ]);
    const friendIds = friendships.map((f) =>
      f.accountA === accountId ? f.accountB : f.accountA,
    );
    const waiting = incoming.filter(
      (r) => isPending(r) && !viewer.blocks.has(r.fromAccountId),
    );
    const sent = outgoing.filter(
      (r) => looksSent(r) && !viewer.blocks.has(r.toAccountId),
    );
    const members = await this.members(m, [
      ...friendIds,
      ...waiting.map((r) => r.fromAccountId),
      ...sent.map((r) => r.toAccountId),
    ]);
    const since = new Map(
      friendships.map((f) => [
        f.accountA === accountId ? f.accountB : f.accountA,
        f.since,
      ]),
    );
    return {
      friends: friendIds
        .filter((id) => members.has(id))
        .map((id) => ({ member: members.get(id)!, since: since.get(id)! }))
        .sort((a, b) => a.member.name.localeCompare(b.member.name)),
      incoming: waiting
        .filter((r) => members.has(r.fromAccountId))
        .map((r) => ({
          member: members.get(r.fromAccountId)!,
          createdAt: r.createdAt,
        })),
      outgoing: sent
        .filter((r) => members.has(r.toAccountId))
        .map((r) => ({
          member: members.get(r.toAccountId)!,
          createdAt: r.createdAt,
        })),
    };
  }

  /** How many requests wait for the viewer's answer (the feed's Friends link). */
  async incomingCount(accountId: string): Promise<{ incoming: number }> {
    const viewer = await this.feed.viewer(accountId);
    if (!viewer.profile) return { incoming: 0 };
    const [row] = await this.dataSource.query<{ count: string }[]>(
      `SELECT count(*) AS count FROM friend_requests r
       JOIN accounts a ON a.id = r."fromAccountId"
       WHERE r."toAccountId" = $1 AND r."declinedAt" IS NULL
         AND r."withdrawnAt" IS NULL AND ${ACTOR_IS_MEMBER}
         AND NOT (a.id = ANY($2))`,
      [accountId, [...viewer.blocks]],
    );
    return { incoming: Number(row.count) };
  }

  /** How the viewer stands with another member, and since when they are friends. */
  async standing(
    viewer: Viewer,
    otherId: string,
  ): Promise<{ relation: FriendRelation; friendsSince: Date | null }> {
    if (otherId === viewer.accountId) {
      return { relation: 'SELF', friendsSince: null };
    }
    const m = this.dataSource.manager;
    const [a, b] = friendPair(viewer.accountId, otherId);
    const [friendship, mine, theirs, block] = await Promise.all([
      m.findOne(FriendshipEntity, { where: { accountA: a, accountB: b } }),
      m.findOne(FriendRequestEntity, {
        where: { fromAccountId: viewer.accountId, toAccountId: otherId },
      }),
      m.findOne(FriendRequestEntity, {
        where: { fromAccountId: otherId, toAccountId: viewer.accountId },
      }),
      m.findOne(MemberBlockEntity, {
        where: {
          blockerAccountId: viewer.accountId,
          blockedAccountId: otherId,
        },
      }),
    ]);
    return {
      relation: relationOf({
        self: false,
        friends: !!friendship,
        blockedByMe: !!block,
        mine,
        theirs,
      }),
      friendsSince: friendship?.since ?? null,
    };
  }

  /**
   * The directory: every member whose profile is active, whatever they share, by name, with how
   * the viewer stands with each; never the viewer, nor anyone they have a block with. Being
   * listed shows only the name and photo: what a member shares is still decided by their
   * settings when their page or posts are read.
   */
  async directory(
    accountId: string,
    query: { q?: string; offset?: number; limit?: number } = {},
  ): Promise<DirectoryPage> {
    const viewer = await this.member(accountId);
    const offset = query.offset ?? 0;
    const limit = query.limit ?? DEFAULT_DIRECTORY_LIMIT;
    const term = query.q?.trim() ? containsPattern(query.q.trim()) : null;
    const from = `FROM accounts a
      LEFT JOIN trainee_profiles tp ON tp.id = a."traineeProfileId"
      LEFT JOIN trainer_profiles tr ON tr.id = a."trainerProfileId"
      WHERE a.id <> $1 AND ${ACTOR_IS_MEMBER} AND ${MEMBER_PROFILE_ACTIVE}
        AND NOT (a.id = ANY($2))
        AND ($3::text IS NULL OR ${MEMBER_NAME} ILIKE $3 ESCAPE '\\')`;
    const params = [accountId, [...viewer.blocks], term];
    const m = this.dataSource.manager;
    const [[count], rows] = await Promise.all([
      m.query<{ count: string }[]>(`SELECT count(*) AS count ${from}`, params),
      m.query<{ id: string }[]>(
        `SELECT a.id, ${MEMBER_NAME} AS name ${from}
         ORDER BY name, a.id OFFSET $4 LIMIT $5`,
        [...params, offset, limit],
      ),
    ]);
    const ids = rows.map((r) => r.id);
    const [members, relations] = await Promise.all([
      this.members(m, ids),
      this.relations(m, viewer, ids),
    ]);
    return {
      total: Number(count.count),
      offset,
      limit,
      rows: ids
        .filter((id) => members.has(id))
        .map((id) => ({
          member: members.get(id)!,
          relation: relations.get(id) ?? 'NONE',
        })),
    };
  }

  /**
   * People the viewer may know: trainees who trained in at least `SUGGESTION_MIN_TOGETHER` of
   * the viewer's classes (same gym, start and coach) over the last `SUGGESTION_DAYS` and share
   * their trainings with everyone (the count says when they trained, which friends-only sharing
   * keeps from strangers). Never friends, anyone asked either way, blocked either way or
   * dismissed. Most classes together first; only for trainees.
   */
  async suggestions(
    accountId: string,
    now = new Date(),
  ): Promise<FriendSuggestion[]> {
    const viewer = await this.member(accountId);
    if (!viewer.traineeId) return [];
    const m = this.dataSource.manager;
    const [requests, dismissed] = await Promise.all([
      m.find(FriendRequestEntity, {
        where: [{ fromAccountId: accountId }, { toAccountId: accountId }],
      }),
      m.find(FriendSuggestionDismissalEntity, { where: { accountId } }),
    ]);
    const excluded = new Set<string>([
      accountId,
      ...viewer.friends,
      ...viewer.blocks,
      ...dismissed.map((d) => d.dismissedAccountId),
      ...requests
        .filter((r) =>
          r.fromAccountId === accountId ? looksSent(r) : isPending(r),
        )
        .map((r) =>
          r.fromAccountId === accountId ? r.toAccountId : r.fromAccountId,
        ),
    ]);
    const rows = await m.query<{ accountId: string; together: number }[]>(
      `WITH mine AS (
         SELECT DISTINCT "locationId", "trainedAt", "trainerId" FROM attendance
         WHERE "traineeId" = $1 AND "trainedAt" >= $2 AND "trainedAt" <= $3
       ), together AS (
         SELECT x."traineeId", count(*)::int AS together FROM (
           SELECT DISTINCT t."traineeId", t."locationId", t."trainedAt", t."trainerId"
           FROM attendance t JOIN mine ON mine."locationId" = t."locationId"
             AND mine."trainedAt" = t."trainedAt" AND mine."trainerId" = t."trainerId"
           WHERE t."traineeId" <> $1) x
         GROUP BY x."traineeId" HAVING count(*) >= $4
       )
       SELECT a.id AS "accountId", g.together FROM together g
       JOIN accounts a ON a."traineeProfileId" = g."traineeId" AND ${TRAINEE_MEMBER('a')}
       JOIN feed_settings s ON s."accountId" = a.id AND s.trainings = 'EVERYONE'
       JOIN trainee_profiles tp ON tp.id = g."traineeId"
       WHERE NOT (a.id = ANY($5))
       ORDER BY g.together DESC, tp.name, a.id LIMIT $6`,
      [
        viewer.traineeId,
        suggestionSince(now),
        now,
        SUGGESTION_MIN_TOGETHER,
        [...excluded],
        SUGGESTION_LIMIT,
      ],
    );
    const members = await this.members(
      m,
      rows.map((r) => r.accountId),
    );
    return rows
      .filter((r) => members.has(r.accountId))
      .map((r) => ({
        member: members.get(r.accountId)!,
        trainedTogether: Number(r.together),
      }));
  }

  /** The members the viewer blocked, newest first (for Unblock). */
  async blocks(accountId: string): Promise<BlockedView[]> {
    await this.member(accountId);
    const m = this.dataSource.manager;
    const rows = await m.find(MemberBlockEntity, {
      where: { blockerAccountId: accountId },
      order: { createdAt: 'DESC' },
    });
    // Named even once their account is no longer active, so they can be unblocked.
    const profiles = await authorProfiles(
      m,
      rows.map((r) => r.blockedAccountId),
    );
    const people = new People(m, this.photos);
    for (const profile of profiles.values()) people.want(profile);
    await people.load();
    return rows
      .filter((r) => profiles.has(r.blockedAccountId))
      .map((r) => ({
        member: people.member(
          profiles.get(r.blockedAccountId)!,
          r.blockedAccountId,
        ),
        blockedAt: r.createdAt,
      }));
  }

  // ---- requests and friendships ----

  /**
   * Asks a member to be friends. Asking someone who asked first makes friends at once; asking
   * again within a decline's cooldown tells nobody (`sendOutcome`).
   */
  async request(
    accountId: string,
    targetId: string,
    now = new Date(),
  ): Promise<{ relation: FriendRelation }> {
    const viewer = await this.member(accountId);
    await this.target(viewer, targetId);
    return this.dataSource.transaction(async (m) => {
      await lockPair(m, accountId, targetId);
      // Again under the lock: a block may have committed since `target()` looked.
      await assertNoBlock(m, accountId, targetId);
      if (await this.areFriends(m, accountId, targetId)) {
        throw new ConflictException('You are already friends');
      }
      const mine = await m.findOne(FriendRequestEntity, {
        where: { fromAccountId: accountId, toAccountId: targetId },
      });
      const theirs = await m.findOne(FriendRequestEntity, {
        where: { fromAccountId: targetId, toAccountId: accountId },
      });
      const outcome = sendOutcome({ mine, theirs, now });
      if (outcome === 'ACCEPT') {
        await this.befriend(m, targetId, accountId);
        return { relation: 'FRIENDS' as const };
      }
      if (outcome === 'SILENT') {
        await m.update(
          FriendRequestEntity,
          { fromAccountId: accountId, toAccountId: targetId },
          { withdrawnAt: null },
        );
      } else if (outcome === 'NEW') {
        await m.upsert(
          FriendRequestEntity,
          {
            fromAccountId: accountId,
            toAccountId: targetId,
            createdAt: now,
            declinedAt: null,
            withdrawnAt: null,
          },
          ['fromAccountId', 'toAccountId'],
        );
        await this.notifications.upsertFor(
          m,
          targetId,
          NotificationType.FRIEND_REQUEST,
          accountId,
          { name: await this.nameOf(m, accountId) },
        );
      }
      return { relation: 'REQUEST_SENT' as const };
    });
  }

  /** Withdraws the viewer's request (the other's notification goes). */
  async withdraw(
    accountId: string,
    targetId: string,
    now = new Date(),
  ): Promise<{ relation: FriendRelation }> {
    await this.member(accountId);
    return this.dataSource.transaction(async (m) => {
      await lockPair(m, accountId, targetId);
      const mine = await m.findOne(FriendRequestEntity, {
        where: { fromAccountId: accountId, toAccountId: targetId },
      });
      if (!mine || !looksSent(mine)) {
        throw new NotFoundException('There is no request to withdraw');
      }
      const key = { fromAccountId: accountId, toAccountId: targetId };
      if (withdrawOutcome(mine, now) === 'KEEP') {
        await m.update(FriendRequestEntity, key, { withdrawnAt: now });
      } else {
        await m.delete(FriendRequestEntity, key);
      }
      await this.notifications.removeFor(
        m,
        targetId,
        NotificationType.FRIEND_REQUEST,
        accountId,
      );
      return { relation: 'NONE' as const };
    });
  }

  /** Accepts a member's request: the two are friends, and the asker is told. */
  async accept(
    accountId: string,
    fromId: string,
  ): Promise<{ relation: FriendRelation }> {
    const viewer = await this.member(accountId);
    await this.target(viewer, fromId);
    return this.dataSource.transaction(async (m) => {
      await lockPair(m, accountId, fromId);
      await assertNoBlock(m, accountId, fromId);
      await this.pendingFrom(m, fromId, accountId);
      await this.befriend(m, fromId, accountId);
      return { relation: 'FRIENDS' as const };
    });
  }

  /**
   * Declines a member's request, silently: it still looks sent to them, and asking again within
   * `REQUEST_COOLDOWN_DAYS` tells nobody.
   */
  async decline(
    accountId: string,
    fromId: string,
    now = new Date(),
  ): Promise<{ relation: FriendRelation }> {
    await this.member(accountId);
    return this.dataSource.transaction(async (m) => {
      await lockPair(m, accountId, fromId);
      await this.pendingFrom(m, fromId, accountId);
      await m.update(
        FriendRequestEntity,
        { fromAccountId: fromId, toAccountId: accountId },
        { declinedAt: now },
      );
      await this.notifications.resolveFor(
        m,
        accountId,
        NotificationType.FRIEND_REQUEST,
        fromId,
      );
      return { relation: 'NONE' as const };
    });
  }

  /** Ends a friendship, silently, from either side. */
  async unfriend(
    accountId: string,
    otherId: string,
  ): Promise<{ relation: FriendRelation }> {
    await this.member(accountId);
    const [a, b] = friendPair(accountId, otherId);
    const result = await this.dataSource
      .getRepository(FriendshipEntity)
      .delete({ accountA: a, accountB: b });
    if (!result.affected) throw new NotFoundException('You are not friends');
    return { relation: 'NONE' };
  }

  /** The viewer doesn't want this member suggested again. */
  async dismissSuggestion(
    accountId: string,
    otherId: string,
  ): Promise<{ dismissed: true }> {
    const viewer = await this.member(accountId);
    await this.target(viewer, otherId);
    await this.dataSource
      .getRepository(FriendSuggestionDismissalEntity)
      .createQueryBuilder()
      .insert()
      .values({ accountId, dismissedAccountId: otherId })
      .orIgnore()
      .execute();
    return { dismissed: true };
  }

  // ---- blocks ----

  /**
   * Blocks a member: the two stop seeing each other in the feed, any friendship or request
   * between them ends (with its notifications), and nobody is told.
   */
  async block(
    accountId: string,
    otherId: string,
  ): Promise<{ relation: FriendRelation }> {
    const viewer = await this.member(accountId);
    await this.target(viewer, otherId);
    await this.dataSource.transaction(async (m) => {
      await lockPair(m, accountId, otherId);
      await m
        .createQueryBuilder()
        .insert()
        .into(MemberBlockEntity)
        .values({ blockerAccountId: accountId, blockedAccountId: otherId })
        .orIgnore()
        .execute();
      const [a, b] = friendPair(accountId, otherId);
      await m.delete(FriendshipEntity, { accountA: a, accountB: b });
      await m.delete(FriendRequestEntity, [
        { fromAccountId: accountId, toAccountId: otherId },
        { fromAccountId: otherId, toAccountId: accountId },
      ]);
      for (const [to, about] of [
        [accountId, otherId],
        [otherId, accountId],
      ]) {
        for (const type of [
          NotificationType.FRIEND_REQUEST,
          NotificationType.FRIEND_ACCEPTED,
        ]) {
          await this.notifications.removeFor(m, to, type, about);
        }
      }
    });
    return { relation: 'BLOCKED' };
  }

  async unblock(
    accountId: string,
    otherId: string,
  ): Promise<{ relation: FriendRelation }> {
    await this.member(accountId);
    const result = await this.dataSource
      .getRepository(MemberBlockEntity)
      .delete({ blockerAccountId: accountId, blockedAccountId: otherId });
    if (!result.affected) {
      throw new NotFoundException('You have not blocked this member');
    }
    return { relation: 'NONE' };
  }

  // ---- internals ----

  /** The viewer, who must be a member (403 otherwise). */
  private async member(accountId: string): Promise<Viewer> {
    const viewer = await this.feed.viewer(accountId);
    if (!viewer.profile) throw new ForbiddenException(NOT_A_MEMBER_MESSAGE);
    return viewer;
  }

  /** Another member the viewer can reach: not themselves, not blocked either way (404). */
  private async target(viewer: Viewer, otherId: string): Promise<void> {
    if (otherId === viewer.accountId) {
      throw new BadRequestException('That is you');
    }
    // A block either way hides them, admins included: an admin's block holds for them too.
    const blocked = await this.dataSource
      .getRepository(MemberBlockEntity)
      .count({
        where: [
          { blockerAccountId: viewer.accountId, blockedAccountId: otherId },
          { blockerAccountId: otherId, blockedAccountId: viewer.accountId },
        ],
      });
    if (blocked || !(await this.feed.memberOf(otherId, viewer))) {
      throw new NotFoundException(MEMBER_NOT_FOUND);
    }
  }

  private async pendingFrom(
    m: EntityManager,
    fromId: string,
    toId: string,
  ): Promise<void> {
    const request = await m.findOne(FriendRequestEntity, {
      where: { fromAccountId: fromId, toAccountId: toId },
    });
    if (!isPending(request)) {
      throw new NotFoundException('There is no request to answer');
    }
  }

  private async areFriends(
    m: EntityManager,
    x: string,
    y: string,
  ): Promise<boolean> {
    const [a, b] = friendPair(x, y);
    return !!(await m.count(FriendshipEntity, {
      where: { accountA: a, accountB: b },
    }));
  }

  /** The asker and the one who accepted become friends; the requests between them go. */
  private async befriend(
    m: EntityManager,
    askerId: string,
    accepterId: string,
  ): Promise<void> {
    const [a, b] = friendPair(askerId, accepterId);
    await m
      .createQueryBuilder()
      .insert()
      .into(FriendshipEntity)
      .values({ accountA: a, accountB: b })
      .orIgnore()
      .execute();
    await m.delete(FriendRequestEntity, [
      { fromAccountId: askerId, toAccountId: accepterId },
      { fromAccountId: accepterId, toAccountId: askerId },
    ]);
    await this.notifications.resolveFor(
      m,
      accepterId,
      NotificationType.FRIEND_REQUEST,
      askerId,
    );
    await this.notifications.upsertFor(
      m,
      askerId,
      NotificationType.FRIEND_ACCEPTED,
      accepterId,
      { name: await this.nameOf(m, accepterId) },
    );
  }

  /** How the viewer stands with each of these members (none of them blocked by the viewer). */
  private async relations(
    m: EntityManager,
    viewer: Viewer,
    ids: string[],
  ): Promise<Map<string, FriendRelation>> {
    if (!ids.length) return new Map();
    const requests = await m.find(FriendRequestEntity, {
      where: [
        { fromAccountId: viewer.accountId, toAccountId: In(ids) },
        { fromAccountId: In(ids), toAccountId: viewer.accountId },
      ],
    });
    return new Map(
      ids.map((id) => [
        id,
        relationOf({
          self: id === viewer.accountId,
          friends: viewer.friends.has(id),
          blockedByMe: false,
          mine:
            requests.find(
              (r) =>
                r.fromAccountId === viewer.accountId && r.toAccountId === id,
            ) ?? null,
          theirs:
            requests.find(
              (r) =>
                r.fromAccountId === id && r.toAccountId === viewer.accountId,
            ) ?? null,
        }),
      ]),
    );
  }

  /** These accounts as members (name, photo), leaving out any that isn't one. */
  private async members(
    m: EntityManager,
    accountIds: string[],
  ): Promise<Map<string, FeedMember>> {
    const ids = [...new Set(accountIds)];
    if (!ids.length) return new Map();
    const accounts = await m.find(AccountEntity, { where: { id: In(ids) } });
    const people = new People(m, this.photos);
    const profiles = new Map(
      accounts
        .map((a) => [a.id, memberProfileOf(a)] as const)
        .filter(
          (entry): entry is [string, NonNullable<(typeof entry)[1]>] =>
            !!entry[1],
        ),
    );
    for (const profile of profiles.values()) people.want(profile);
    await people.load();
    return new Map(
      [...profiles].map(([id, profile]) => [id, people.member(profile, id)]),
    );
  }

  /** A member's name (never the nickname), for a notification. */
  private async nameOf(m: EntityManager, accountId: string): Promise<string> {
    return (await this.members(m, [accountId])).get(accountId)?.name ?? '';
  }
}

/** Neither member blocked the other, read in the transaction (after `lockPair`); 404 otherwise. */
async function assertNoBlock(
  m: EntityManager,
  x: string,
  y: string,
): Promise<void> {
  const blocked = await m.count(MemberBlockEntity, {
    where: [
      { blockerAccountId: x, blockedAccountId: y },
      { blockerAccountId: y, blockedAccountId: x },
    ],
  });
  if (blocked) throw new NotFoundException(MEMBER_NOT_FOUND);
}

/** One change between two members at a time (two requests crossing, a block meanwhile). */
async function lockPair(m: EntityManager, x: string, y: string): Promise<void> {
  const [a, b] = friendPair(x, y);
  await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `friends:${a}:${b}`,
  ]);
}
