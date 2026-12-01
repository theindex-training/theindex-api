import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In, SelectQueryBuilder } from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AttendanceEntity } from '../attendance/attendance.entity';
import { toGymLocalDate } from '../attendance/attendance-timezone.util';
import {
  BadgeEntity,
  BadgeLevelEntity,
  TraineeBadgeEntity,
} from '../badges/badge.entity';
import { BenchmarkResultEntity } from '../benchmarks/benchmark.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { MediaService } from '../media/media.service';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { FeedPostType } from './feed-post-type.enum';
import {
  FeedPostEntity,
  FeedPostExclusionEntity,
  FeedSettingsEntity,
} from './feed.entity';
import {
  cardAttendees,
  decodeCursor,
  DEFAULT_FEED_LIMIT,
  encodeCursor,
  FEED_SETTING_KEYS,
  FeedCursor,
  FeedSettingKey,
  gymLocalTime,
  joinsBadgesPost,
  MemberProfile,
  memberProfileOf,
  recordStanding,
  retentionCutoff,
  settingsFor,
  trainingEndsAt,
  trainingPostedAt,
} from './feed-rules';

export type FeedTab = 'everyone' | 'mine';

/** Someone shown in the feed: their name (never a nickname) and photo. */
export type FeedMember = {
  /** Their member account (for their profile page); null for a coach without one. */
  accountId: string | null;
  name: string;
  photoUrl: string | null;
  profileType: 'TRAINEE' | 'TRAINER';
};

export type FeedTrainingView = {
  gym: { id: string; name: string };
  startsAt: Date;
  endsAt: Date;
  workoutTitle: string | null;
  coach: FeedMember;
  /** The attendees who share their trainings, plus the viewer when they trained in it. */
  participants: FeedMember[];
  /** Everyone else who trained in it, counted only. */
  othersCount: number;
  includesMe: boolean;
};

export type FeedBadgeView = {
  traineeBadgeId: string;
  badgeId: string;
  kind: string;
  name: string | null;
  year: number | null;
  month: number | null;
  goal: string | null;
  measure: string | null;
  level: number;
  material: string | null;
  threshold: number | null;
  imageUrl: string | null;
};

export type FeedScore = {
  timeSeconds: number | null;
  capped: boolean;
  rounds: number | null;
  reps: number | null;
  loadKg: number | null;
};

export type FeedRecordView = {
  resultId: string;
  benchmark: {
    id: string;
    kind: string;
    name: string;
    scoreType: string;
    timeCapSeconds: number | null;
  };
  performedOn: string;
  scaled: boolean;
  score: FeedScore;
  note: string | null;
  /** It beat every result of theirs logged before it (false once an edit undid that). */
  personalBest: boolean;
  /** Their best before it, null for their first. */
  previousBest: FeedScore | null;
};

export type FeedPostView = {
  id: string;
  /** Where the feed stands at this post: `new-count?after=` the newest one shown. */
  cursor: string;
  type: FeedPostType;
  postedAt: Date;
  actor: FeedMember | null;
  /** Taken off the feed by its actor (personal), or the viewer took themselves off the card. */
  hidden: boolean;
  training: FeedTrainingView | null;
  badges: FeedBadgeView[] | null;
  record: FeedRecordView | null;
  can: { hide: boolean; show: boolean; remove: boolean };
};

export type FeedPage = { posts: FeedPostView[]; nextCursor: string | null };

export type FeedSettingsView = {
  /** Only members (an active account with a profile) take part; others only read. */
  member: boolean;
  /** The switches that apply to this member (trainers: records and joined). */
  applicable: FeedSettingKey[];
  trainings: boolean;
  badges: boolean;
  records: boolean;
  joined: boolean;
  decidedAt: Date | null;
};

/** Who is reading, from their account as it is now (not the token). */
type Viewer = {
  accountId: string;
  role: AccountRole;
  profile: MemberProfile | null;
  traineeId: string | null;
  trainerId: string | null;
};

type BadgeRef = { traineeBadgeId: string; badgeId: string; level: number };

export const NOT_A_MEMBER_MESSAGE =
  'Only members with a trainee or trainer profile take part in the feed';
const INVALID_CURSOR_MESSAGE = 'Invalid cursor';

/** An actor who is a member: active, with the profile their role takes part as. */
const ACTOR_IS_MEMBER = `(a.status = 'ACTIVE' AND CASE a.role
  WHEN 'TRAINEE' THEN a."traineeProfileId" IS NOT NULL
  WHEN 'TRAINER' THEN a."trainerProfileId" IS NOT NULL
  ELSE (a."trainerProfileId" IS NOT NULL OR a."traineeProfileId" IS NOT NULL) END)`;
/** The actor shares this kind of post. */
const ACTOR_SHARES = `COALESCE(CASE p.type
  WHEN 'JOINED' THEN s.joined
  WHEN 'BADGES' THEN s.badges
  WHEN 'RECORD' THEN s.records END, false)`;
/** A record's result still exists. */
const RESULT_EXISTS = `(p.type <> 'RECORD' OR EXISTS (
  SELECT 1 FROM benchmark_results r WHERE r.id = p."subjectId"))`;
/** Attendance of the card's class (gym, start, trainer), optionally of one trainee. */
const classAttendance = (extra = '') => `EXISTS (
  SELECT 1 FROM attendance t WHERE t."locationId" = p."locationId"
  AND t."trainedAt" = p."trainedAt" AND t."trainerId" = p."trainerId"${extra})`;

/**
 * The members' feed (`docs/feed.md` in theindex-front): posts about what members train and
 * achieve. Producers call `trainingSaved`, `memberJoined`, `badgesClaimed`, `resultLogged` and
 * their undos inside their own transaction, with its manager. Who sees what is worked out when
 * the feed is read, from everyone's sharing settings as they are then (opt-in: nothing of anyone
 * is shown to the others until they share it).
 */
@Injectable()
export class FeedService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly photos: ProfilePhotosService,
    private readonly media: MediaService,
  ) {}

  // ---- producers ----

  /**
   * A class got attendance (gym, start, trainer): its card, once. It enters the feed when the
   * class is over (its training time's end, from the matching week slot, else a training time
   * with that start, else an hour), or at once when the attendance is saved later.
   */
  async trainingSaved(
    m: EntityManager,
    attendance: Pick<
      AttendanceEntity,
      'locationId' | 'trainedAt' | 'trainerId'
    >,
    now = new Date(),
  ): Promise<void> {
    const { locationId, trainedAt, trainerId } = attendance;
    const date = toGymLocalDate(trainedAt);
    const time = gymLocalTime(trainedAt);
    const [slot] = await m.query<{ id: string; endTime: string }[]>(
      `SELECT s.id, tt."endTime" FROM schedule_slots s
       JOIN schedule_weeks w ON w.id = s."weekId"
       JOIN training_times tt ON tt.id = s."trainingTimeId"
       WHERE w."gymId" = $1 AND s.date = $2 AND tt."startTime" = $3
       ORDER BY (s."trainerId" = $4) DESC, tt."endTime" ASC LIMIT 1`,
      [locationId, date, time, trainerId],
    );
    let endTime = slot?.endTime ?? null;
    if (!endTime) {
      const [known] = await m.query<{ endTime: string }[]>(
        `SELECT "endTime" FROM training_times WHERE "startTime" = $1
         ORDER BY "endTime" ASC LIMIT 1`,
        [time],
      );
      endTime = known?.endTime ?? null;
    }
    const endsAt = trainingEndsAt(trainedAt, date, endTime);
    await m.query(
      `INSERT INTO feed_posts
         (type, "locationId", "trainedAt", "trainerId", params, "postedAt")
       VALUES ('TRAINING', $1, $2, $3, $4, $5)
       ON CONFLICT ("locationId", "trainedAt", "trainerId")
         WHERE "type" = 'TRAINING' DO NOTHING`,
      [
        locationId,
        trainedAt,
        trainerId,
        JSON.stringify({
          endsAt: endsAt.toISOString(),
          slotId: slot?.id ?? null,
        }),
        trainingPostedAt(endsAt, now),
      ],
    );
  }

  /** Attendance of a class was deleted: its card goes once nobody's attendance is left. */
  async trainingAttendanceRemoved(
    m: EntityManager,
    attendance: Pick<
      AttendanceEntity,
      'locationId' | 'trainedAt' | 'trainerId'
    >,
  ): Promise<void> {
    await m.query(
      `DELETE FROM feed_posts p WHERE p.type = 'TRAINING'
       AND p."locationId" = $1 AND p."trainedAt" = $2 AND p."trainerId" = $3
       AND NOT ${classAttendance()}`,
      [attendance.locationId, attendance.trainedAt, attendance.trainerId],
    );
  }

  /** A member joined (their account was connected to a profile, or set up): once per account. */
  async memberJoined(
    m: EntityManager,
    accountId: string,
    now = new Date(),
  ): Promise<void> {
    await m.query(
      `INSERT INTO feed_posts (type, "actorAccountId", "subjectId", "postedAt")
       VALUES ('JOINED', $1, $1, $2)
       ON CONFLICT (type, "subjectId") WHERE "type" <> 'TRAINING' DO NOTHING`,
      [accountId, now],
    );
  }

  /**
   * A trainee claimed badges: one post lists them. Claims within `BADGES_GROUP_MINUTES` of their
   * latest badges post join it and move it up, so claiming one by one still makes one post.
   */
  async badgesClaimed(
    m: EntityManager,
    traineeId: string,
    claimed: { id: string; badgeId: string; level: number }[],
    now = new Date(),
  ): Promise<void> {
    if (!claimed.length) return;
    const account = await m.findOne(AccountEntity, {
      where: { traineeProfileId: traineeId, status: AccountStatus.ACTIVE },
    });
    if (!account || memberProfileOf(account)?.id !== traineeId) return;
    const refs: BadgeRef[] = claimed.map((c) => ({
      traineeBadgeId: c.id,
      badgeId: c.badgeId,
      level: c.level,
    }));
    const latest = await m.findOne(FeedPostEntity, {
      where: { type: FeedPostType.BADGES, actorAccountId: account.id },
      order: { postedAt: 'DESC' },
    });
    if (
      latest &&
      !latest.removedAt &&
      !latest.hiddenAt &&
      joinsBadgesPost(latest.postedAt, now)
    ) {
      const before = (latest.params.badges as BadgeRef[] | undefined) ?? [];
      const known = new Set(before.map((b) => b.traineeBadgeId));
      await m.update(
        FeedPostEntity,
        { id: latest.id },
        {
          params: {
            ...latest.params,
            badges: [
              ...before,
              ...refs.filter((r) => !known.has(r.traineeBadgeId)),
            ],
          },
          postedAt: now,
        },
      );
      return;
    }
    await m.insert(FeedPostEntity, {
      type: FeedPostType.BADGES,
      actorAccountId: account.id,
      subjectId: refs[0].traineeBadgeId,
      params: { badges: refs },
      postedAt: now,
    });
  }

  /**
   * A result was logged: a post when it is the person's best of that benchmark (Rx and scaled
   * apart), the first included. An earlier record's post stays when this one beats it.
   */
  async resultLogged(
    m: EntityManager,
    resultId: string,
    now = new Date(),
  ): Promise<void> {
    const result = await m.findOne(BenchmarkResultEntity, {
      where: { id: resultId },
      relations: { benchmark: true },
    });
    if (!result?.benchmark) return;
    const account = await m.findOne(AccountEntity, {
      where: result.traineeProfileId
        ? { traineeProfileId: result.traineeProfileId }
        : { trainerProfileId: result.trainerProfileId! },
    });
    const profile = account ? memberProfileOf(account) : null;
    const ownerId = result.traineeProfileId ?? result.trainerProfileId;
    if (!account || profile?.id !== ownerId) return;
    const others = await m.find(BenchmarkResultEntity, {
      where: {
        benchmarkId: result.benchmarkId,
        scaled: result.scaled,
        traineeProfileId: result.traineeProfileId ?? undefined,
        trainerProfileId: result.trainerProfileId ?? undefined,
      },
    });
    // Just logged: every other result came before it.
    const beatsAll = recordStanding(
      result.benchmark.scoreType,
      { ...result, createdAt: new Date(8.64e15) },
      others.filter((r) => r.id !== result.id),
    ).personalBest;
    if (!beatsAll) return;
    await m.query(
      `INSERT INTO feed_posts (type, "actorAccountId", "subjectId", "postedAt")
       VALUES ('RECORD', $1, $2, $3)
       ON CONFLICT (type, "subjectId") WHERE "type" <> 'TRAINING' DO NOTHING`,
      [account.id, result.id, now],
    );
  }

  /** A result was deleted: its record post goes with it. */
  async resultDeleted(m: EntityManager, resultId: string): Promise<void> {
    await m.delete(FeedPostEntity, {
      type: FeedPostType.RECORD,
      subjectId: resultId,
    });
  }

  // ---- reading ----

  /** A page of the feed, newest first, after `before` (the last page's `nextCursor`). */
  async feed(
    accountId: string,
    opts: { tab?: FeedTab; before?: string; limit?: number } = {},
    now = new Date(),
  ): Promise<FeedPage> {
    const viewer = await this.viewer(accountId);
    const tab = opts.tab ?? 'everyone';
    const limit = opts.limit ?? DEFAULT_FEED_LIMIT;
    if (tab === 'mine' && !viewer.profile)
      return { posts: [], nextCursor: null };
    const qb = this.visible(viewer, tab, now);
    if (opts.before) {
      const cursor = parseCursor(opts.before);
      qb.andWhere('(p."postedAt", p.id) < (:cAt, :cId)', {
        cAt: cursor.postedAt,
        cId: cursor.id,
      });
    }
    const rows = await qb
      .select(['p.id AS id', 'p."postedAt" AS "postedAt"'])
      .orderBy('p."postedAt"', 'DESC')
      .addOrderBy('p.id', 'DESC')
      .limit(limit + 1)
      .getRawMany<{ id: string; postedAt: Date }>();
    const page = rows.slice(0, limit);
    const posts = await this.views(
      viewer,
      page.map((r) => r.id),
    );
    const last = page[page.length - 1];
    return {
      posts,
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ postedAt: new Date(last.postedAt), id: last.id })
          : null,
    };
  }

  /** How many posts the viewer can see came in after `after` (a post's cursor). */
  async newCount(
    accountId: string,
    after: string,
    now = new Date(),
  ): Promise<{ count: number }> {
    const viewer = await this.viewer(accountId);
    const cursor = parseCursor(after);
    const count = await this.visible(viewer, 'everyone', now)
      .andWhere('(p."postedAt", p.id) > (:cAt, :cId)', {
        cAt: cursor.postedAt,
        cId: cursor.id,
      })
      .getCount();
    return { count };
  }

  /** One post, as the feed shows it; 404 when the viewer can't see it. */
  async post(
    accountId: string,
    id: string,
    now = new Date(),
  ): Promise<FeedPostView> {
    const viewer = await this.viewer(accountId);
    for (const tab of ['everyone', 'mine'] as FeedTab[]) {
      if (tab === 'mine' && !viewer.profile) continue;
      const found = await this.visible(viewer, tab, now)
        .andWhere('p.id = :id', { id })
        .getCount();
      if (found) return (await this.views(viewer, [id]))[0];
    }
    throw new NotFoundException('Post not found');
  }

  /**
   * "Remove from feed": the actor takes their post off it, or an attendee takes themselves off a
   * class's card. They still see it on Mine, with "Show again".
   */
  async hide(accountId: string, id: string): Promise<FeedPostView> {
    return this.setHidden(accountId, id, true);
  }

  async show(accountId: string, id: string): Promise<FeedPostView> {
    return this.setHidden(accountId, id, false);
  }

  /** An admin removes a post: nobody sees it any more. */
  async remove(id: string): Promise<{ removed: true }> {
    const result = await this.dataSource
      .getRepository(FeedPostEntity)
      .update({ id }, { removedAt: new Date() });
    if (!result.affected) throw new NotFoundException('Post not found');
    return { removed: true };
  }

  // ---- settings ----

  async settings(accountId: string): Promise<FeedSettingsView> {
    const viewer = await this.viewer(accountId);
    const row = await this.dataSource
      .getRepository(FeedSettingsEntity)
      .findOne({ where: { accountId } });
    return settingsView(viewer.profile, row);
  }

  /**
   * Saves the switches sent (those that apply to the member) and that they answered the
   * invitation: an empty body is "Not now".
   */
  async updateSettings(
    accountId: string,
    changes: Partial<Record<FeedSettingKey, boolean>>,
  ): Promise<FeedSettingsView> {
    const viewer = await this.viewer(accountId);
    if (!viewer.profile) throw new ForbiddenException(NOT_A_MEMBER_MESSAGE);
    const applicable = settingsFor(viewer.profile);
    const repo = this.dataSource.getRepository(FeedSettingsEntity);
    const row =
      (await repo.findOne({ where: { accountId } })) ??
      repo.create({ accountId });
    for (const key of applicable) {
      if (typeof changes[key] === 'boolean') row[key] = changes[key];
    }
    row.decidedAt = new Date();
    await repo.save(row);
    return settingsView(viewer.profile, row);
  }

  // ---- the daily job ----

  /**
   * Deletes posts older than `FEED_RETENTION_MONTHS` and the cards of classes that no longer have
   * attendance (a trainee profile deleted with its attendance).
   */
  async runDaily(now = new Date()): Promise<{ deleted: number }> {
    const old = await this.dataSource.query<[unknown[], number] | unknown[]>(
      `DELETE FROM feed_posts WHERE "postedAt" < $1 RETURNING id`,
      [retentionCutoff(now)],
    );
    const empty = await this.dataSource.query<[unknown[], number] | unknown[]>(
      `DELETE FROM feed_posts p WHERE p.type = 'TRAINING'
       AND NOT ${classAttendance()} RETURNING id`,
    );
    return { deleted: deletedCount(old) + deletedCount(empty) };
  }

  // ---- internals ----

  private async viewer(accountId: string): Promise<Viewer> {
    const account = await this.dataSource
      .getRepository(AccountEntity)
      .findOne({ where: { id: accountId } });
    if (!account) throw new NotFoundException('Account not found');
    const profile = memberProfileOf(account);
    return {
      accountId,
      role: account.role,
      profile,
      traineeId: profile?.kind === 'trainee' ? profile.id : null,
      trainerId: profile?.kind === 'trainer' ? profile.id : null,
    };
  }

  /**
   * The posts a viewer sees on a tab, as a query to narrow, order and page.
   * - Everyone: every class's card, and personal posts that aren't taken off the feed, whose actor
   *   is a member who shares that kind (the viewer's own always).
   * - Mine: the classes they trained in or coached, and their own personal posts, hidden ones too.
   */
  private visible(
    viewer: Viewer,
    tab: FeedTab,
    now: Date,
  ): SelectQueryBuilder<FeedPostEntity> {
    const qb = this.dataSource
      .getRepository(FeedPostEntity)
      .createQueryBuilder('p')
      .leftJoin(AccountEntity, 'a', 'a.id = p."actorAccountId"')
      .leftJoin(FeedSettingsEntity, 's', 's."accountId" = p."actorAccountId"')
      .where('p."removedAt" IS NULL')
      .andWhere('p."postedAt" <= :now', { now })
      .setParameters({
        viewer: viewer.accountId,
        traineeId: viewer.traineeId,
        trainerId: viewer.trainerId,
      });
    if (tab === 'everyone') {
      qb.andWhere(
        `((p.type = 'TRAINING' AND ${classAttendance()})
          OR (p.type <> 'TRAINING' AND p."hiddenAt" IS NULL AND ${ACTOR_IS_MEMBER}
              AND ${RESULT_EXISTS}
              AND (p."actorAccountId" = :viewer OR ${ACTOR_SHARES})))`,
      );
    } else {
      qb.andWhere(
        `((p.type = 'TRAINING' AND (
              ${classAttendance(' AND t."traineeId" = :traineeId')}
              OR (p."trainerId" = :trainerId AND ${classAttendance()})))
          OR (p.type <> 'TRAINING' AND p."actorAccountId" = :viewer
              AND ${ACTOR_IS_MEMBER} AND ${RESULT_EXISTS}))`,
      );
    }
    return qb;
  }

  private async setHidden(
    accountId: string,
    id: string,
    hidden: boolean,
  ): Promise<FeedPostView> {
    const viewer = await this.viewer(accountId);
    const post = await this.dataSource
      .getRepository(FeedPostEntity)
      .findOne({ where: { id } });
    if (!post || post.removedAt) throw new NotFoundException('Post not found');
    if (post.type === FeedPostType.TRAINING) {
      const attended =
        viewer.traineeId &&
        (await this.dataSource.getRepository(AttendanceEntity).count({
          where: {
            locationId: post.locationId!,
            trainedAt: post.trainedAt!,
            trainerId: post.trainerId!,
            traineeId: viewer.traineeId,
          },
        }));
      if (!attended) {
        throw new ForbiddenException('You did not train in this class');
      }
      const repo = this.dataSource.getRepository(FeedPostExclusionEntity);
      if (hidden) {
        await repo
          .createQueryBuilder()
          .insert()
          .values({ postId: id, accountId })
          .orIgnore()
          .execute();
      } else {
        await repo.delete({ postId: id, accountId });
      }
    } else {
      if (post.actorAccountId !== accountId) {
        throw new ForbiddenException('This post is not about you');
      }
      await this.dataSource
        .getRepository(FeedPostEntity)
        .update({ id }, { hiddenAt: hidden ? new Date() : null });
    }
    return (await this.views(viewer, [id]))[0];
  }

  /** The posts with these ids, in this order, as the viewer sees them. */
  private async views(viewer: Viewer, ids: string[]): Promise<FeedPostView[]> {
    if (!ids.length) return [];
    const m = this.dataSource.manager;
    const posts = await m.find(FeedPostEntity, { where: { id: In(ids) } });
    const byId = new Map(posts.map((p) => [p.id, p]));
    const ordered = ids.map((id) => byId.get(id)!).filter(Boolean);

    const people = new People(m, this.photos);
    const actorIds = ordered
      .map((p) => p.actorAccountId)
      .filter((id): id is string => !!id);
    const actors = await m.find(AccountEntity, {
      where: { id: In(actorIds.length ? actorIds : [NO_ID]) },
    });
    const actorProfiles = new Map(
      actors.map((a) => [a.id, memberProfileOf(a)] as const),
    );
    for (const profile of actorProfiles.values()) {
      if (profile) people.want(profile);
    }

    const trainings = ordered.filter((p) => p.type === FeedPostType.TRAINING);
    const classes = await this.classes(m, trainings, people);
    const badges = await this.badgeViews(
      m,
      ordered.filter((p) => p.type === FeedPostType.BADGES),
    );
    const records = await this.recordViews(
      m,
      ordered.filter((p) => p.type === FeedPostType.RECORD),
    );
    const exclusions = trainings.length
      ? await m.find(FeedPostExclusionEntity, {
          where: {
            postId: In(trainings.map((p) => p.id)),
            accountId: viewer.accountId,
          },
        })
      : [];
    const excludedMe = new Set(exclusions.map((e) => e.postId));
    await people.load();

    return ordered.map((post): FeedPostView => {
      const isAdmin = viewer.role === AccountRole.ADMIN;
      if (post.type === FeedPostType.TRAINING) {
        const card = classes.get(post.id)!;
        const attended = card.attendees.some(
          (a) => a.traineeId === viewer.traineeId,
        );
        const hidden = excludedMe.has(post.id);
        const { shown, othersCount, includesMe } = cardAttendees(
          card.attendees,
          viewer.traineeId,
        );
        return {
          id: post.id,
          cursor: encodeCursor(post),
          type: post.type,
          postedAt: post.postedAt,
          actor: null,
          hidden,
          training: {
            gym: card.gym,
            startsAt: post.trainedAt!,
            endsAt: new Date(post.params.endsAt as string),
            workoutTitle: card.workoutTitle,
            coach: people.trainer(post.trainerId!, card.coachAccountId),
            participants: shown.map((a) =>
              people.trainee(a.traineeId, a.accountId),
            ),
            othersCount,
            includesMe,
          },
          badges: null,
          record: null,
          can: {
            hide: attended && !hidden,
            show: attended && hidden,
            remove: isAdmin,
          },
        };
      }
      const profile = actorProfiles.get(post.actorAccountId!) ?? null;
      const mine = post.actorAccountId === viewer.accountId;
      const hidden = !!post.hiddenAt;
      return {
        id: post.id,
        cursor: encodeCursor(post),
        type: post.type,
        postedAt: post.postedAt,
        actor: profile ? people.member(profile, post.actorAccountId) : null,
        hidden,
        training: null,
        badges:
          post.type === FeedPostType.BADGES
            ? (badges.get(post.id) ?? [])
            : null,
        record:
          post.type === FeedPostType.RECORD
            ? (records.get(post.id) ?? null)
            : null,
        can: { hide: mine && !hidden, show: mine && hidden, remove: isAdmin },
      };
    });
  }

  /** Each card's class: its attendees (with their sharing), gym, coach and workout. */
  private async classes(
    m: EntityManager,
    posts: FeedPostEntity[],
    people: People,
  ) {
    const result = new Map<
      string,
      {
        attendees: {
          traineeId: string;
          accountId: string | null;
          shares: boolean;
          excluded: boolean;
        }[];
        gym: { id: string; name: string };
        workoutTitle: string | null;
        coachAccountId: string | null;
      }
    >();
    if (!posts.length) return result;
    const postIds = posts.map((p) => p.id);
    const rows = await m.query<
      {
        postId: string;
        traineeId: string;
        accountId: string | null;
        shares: boolean;
        excluded: boolean;
      }[]
    >(
      `SELECT DISTINCT p.id AS "postId", t."traineeId",
         acc.id AS "accountId", COALESCE(st.trainings, false) AS shares,
         (ex."postId" IS NOT NULL) AS excluded
       FROM feed_posts p
       JOIN attendance t ON t."locationId" = p."locationId"
         AND t."trainedAt" = p."trainedAt" AND t."trainerId" = p."trainerId"
       LEFT JOIN accounts acc ON acc."traineeProfileId" = t."traineeId"
         AND acc.status = 'ACTIVE' AND acc.role IN ('TRAINEE', 'ADMIN')
         AND (acc.role = 'TRAINEE' OR acc."trainerProfileId" IS NULL)
       LEFT JOIN feed_settings st ON st."accountId" = acc.id
       LEFT JOIN feed_post_exclusions ex ON ex."postId" = p.id
         AND ex."accountId" = acc.id
       WHERE p.id = ANY($1)`,
      [postIds],
    );
    const gyms = await m.find(GymLocationEntity, {
      where: { id: In([...new Set(posts.map((p) => p.locationId!))]) },
    });
    const gymName = new Map(gyms.map((g) => [g.id, g.name]));
    const slotIds = posts
      .map((p) => p.params.slotId as string | null)
      .filter((id): id is string => !!id);
    const workouts = slotIds.length
      ? await m.query<{ id: string; title: string | null }[]>(
          `SELECT s.id, w.title FROM schedule_slots s
           JOIN workouts w ON w.id = s."workoutId" WHERE s.id = ANY($1)`,
          [slotIds],
        )
      : [];
    const workoutTitle = new Map(workouts.map((w) => [w.id, w.title]));
    const coachIds = [...new Set(posts.map((p) => p.trainerId!))];
    const coaches = await m.find(AccountEntity, {
      where: { trainerProfileId: In(coachIds), status: AccountStatus.ACTIVE },
    });
    const coachAccount = new Map(
      coaches
        .filter((a) => memberProfileOf(a)?.kind === 'trainer')
        .map((a) => [a.trainerProfileId!, a.id]),
    );

    for (const post of posts) {
      const attendees = rows
        .filter((r) => r.postId === post.id)
        .map((r) => ({
          traineeId: r.traineeId,
          accountId: r.accountId,
          shares: r.shares,
          excluded: r.excluded,
        }));
      for (const a of attendees)
        people.want({ kind: 'trainee', id: a.traineeId });
      people.want({ kind: 'trainer', id: post.trainerId! });
      result.set(post.id, {
        attendees,
        gym: {
          id: post.locationId!,
          name: gymName.get(post.locationId!) ?? '',
        },
        workoutTitle:
          workoutTitle.get(post.params.slotId as string)?.trim() || null,
        coachAccountId: coachAccount.get(post.trainerId!) ?? null,
      });
    }
    return result;
  }

  /** Each badges post's badges, with their art. */
  private async badgeViews(m: EntityManager, posts: FeedPostEntity[]) {
    const result = new Map<string, FeedBadgeView[]>();
    if (!posts.length) return result;
    const refs = posts.flatMap(
      (p) => (p.params.badges as BadgeRef[] | undefined) ?? [],
    );
    const owned = await m.find(TraineeBadgeEntity, {
      where: {
        id: In(refs.length ? refs.map((r) => r.traineeBadgeId) : [NO_ID]),
      },
    });
    const ownedIds = new Set(owned.map((o) => o.id));
    const badgeIds = [...new Set(refs.map((r) => r.badgeId))];
    const [badges, levels] = await Promise.all([
      m.find(BadgeEntity, {
        where: { id: In(badgeIds.length ? badgeIds : [NO_ID]) },
      }),
      m.find(BadgeLevelEntity, {
        where: { badgeId: In(badgeIds.length ? badgeIds : [NO_ID]) },
      }),
    ]);
    const badge = new Map(badges.map((b) => [b.id, b]));
    const level = new Map(levels.map((l) => [`${l.badgeId}|${l.level}`, l]));
    const images = await this.media.badgeImageUrls([
      ...badges.map((b) => b.imageMediaId),
      ...levels.map((l) => l.imageMediaId),
    ]);
    const image = (...ids: (string | null | undefined)[]) =>
      ids.map((id) => (id ? images.get(id)?.url : undefined)).find(Boolean) ??
      null;
    for (const post of posts) {
      const list = ((post.params.badges as BadgeRef[] | undefined) ?? [])
        .filter((r) => ownedIds.has(r.traineeBadgeId) && badge.has(r.badgeId))
        .map((r): FeedBadgeView => {
          const b = badge.get(r.badgeId)!;
          const l = level.get(`${r.badgeId}|${r.level}`);
          return {
            traineeBadgeId: r.traineeBadgeId,
            badgeId: b.id,
            kind: b.kind,
            name: b.name,
            year: b.year,
            month: b.month,
            goal: b.goal,
            measure: b.measure,
            level: r.level,
            material: l?.material ?? null,
            threshold: l?.threshold ?? null,
            imageUrl: image(l?.imageMediaId, b.imageMediaId),
          };
        });
      result.set(post.id, list);
    }
    return result;
  }

  /** Each record post's result as it is now, and where it stood when it was logged. */
  private async recordViews(m: EntityManager, posts: FeedPostEntity[]) {
    const result = new Map<string, FeedRecordView>();
    for (const post of posts) {
      const r = await m.findOne(BenchmarkResultEntity, {
        where: { id: post.subjectId! },
        relations: { benchmark: true },
      });
      if (!r?.benchmark) continue;
      const others = await m.find(BenchmarkResultEntity, {
        where: {
          benchmarkId: r.benchmarkId,
          scaled: r.scaled,
          traineeProfileId: r.traineeProfileId ?? undefined,
          trainerProfileId: r.trainerProfileId ?? undefined,
        },
      });
      const standing = recordStanding(r.benchmark.scoreType, r, others);
      result.set(post.id, {
        resultId: r.id,
        benchmark: {
          id: r.benchmark.id,
          kind: r.benchmark.kind,
          name: r.benchmark.name,
          scoreType: r.benchmark.scoreType,
          timeCapSeconds: r.benchmark.timeCapSeconds,
        },
        performedOn: r.performedOn,
        scaled: r.scaled,
        score: scoreOf(r),
        note: r.note,
        personalBest: standing.personalBest,
        previousBest: standing.previousBest
          ? scoreOf(standing.previousBest)
          : null,
      });
    }
    return result;
  }
}

/** A uuid nothing has, for `In([])`, which TypeORM can't express. */
const NO_ID = '00000000-0000-0000-0000-000000000000';

/** Names and photos of the trainee and trainer profiles a page shows, loaded at once. */
class People {
  private readonly trainees = new Set<string>();
  private readonly trainers = new Set<string>();
  private names = new Map<string, string>();
  private thumbnails = {
    trainee: new Map<string, string>(),
    trainer: new Map<string, string>(),
  };

  constructor(
    private readonly m: EntityManager,
    private readonly photos: ProfilePhotosService,
  ) {}

  want(profile: MemberProfile): void {
    (profile.kind === 'trainee' ? this.trainees : this.trainers).add(
      profile.id,
    );
  }

  async load(): Promise<void> {
    const trainees = [...this.trainees];
    const trainers = [...this.trainers];
    const [a, b, thumbnails] = await Promise.all([
      this.m.find(TraineeProfileEntity, {
        select: { id: true, name: true },
        where: { id: In(trainees.length ? trainees : [NO_ID]) },
      }),
      this.m.find(TrainerProfileEntity, {
        select: { id: true, name: true },
        where: { id: In(trainers.length ? trainers : [NO_ID]) },
      }),
      this.photos.thumbnails({
        traineeProfileIds: trainees,
        trainerProfileIds: trainers,
      }),
    ]);
    this.names = new Map([
      ...a.map((p) => [`trainee:${p.id}`, p.name] as const),
      ...b.map((p) => [`trainer:${p.id}`, p.name] as const),
    ]);
    this.thumbnails = thumbnails;
  }

  member(profile: MemberProfile, accountId: string | null): FeedMember {
    return {
      accountId,
      name: this.names.get(`${profile.kind}:${profile.id}`) ?? '',
      photoUrl: this.thumbnails[profile.kind].get(profile.id) ?? null,
      profileType: profile.kind === 'trainee' ? 'TRAINEE' : 'TRAINER',
    };
  }

  trainee(id: string, accountId: string | null): FeedMember {
    return this.member({ kind: 'trainee', id }, accountId);
  }

  trainer(id: string, accountId: string | null): FeedMember {
    return this.member({ kind: 'trainer', id }, accountId);
  }
}

function settingsView(
  profile: MemberProfile | null,
  row: FeedSettingsEntity | null,
): FeedSettingsView {
  const applicable = profile ? settingsFor(profile) : [];
  const value = (key: FeedSettingKey) =>
    applicable.includes(key) && !!row?.[key];
  return {
    member: !!profile,
    applicable,
    ...(Object.fromEntries(
      FEED_SETTING_KEYS.map((k) => [k, value(k)]),
    ) as Record<FeedSettingKey, boolean>),
    decidedAt: row?.decidedAt ?? null,
  };
}

function scoreOf(r: FeedScore): FeedScore {
  return {
    timeSeconds: r.timeSeconds,
    capped: r.capped,
    rounds: r.rounds,
    reps: r.reps,
    loadKg: r.loadKg,
  };
}

function parseCursor(text: string): FeedCursor {
  const cursor = decodeCursor(text);
  if (!cursor) throw new BadRequestException(INVALID_CURSOR_MESSAGE);
  return cursor;
}

/** Rows a `DELETE … RETURNING` removed (pg answers `[rows, count]` through TypeORM). */
function deletedCount(result: [unknown[], number] | unknown[]): number {
  if (result.length === 2 && typeof result[1] === 'number') return result[1];
  return Array.isArray(result[0]) ? result[0].length : result.length;
}
