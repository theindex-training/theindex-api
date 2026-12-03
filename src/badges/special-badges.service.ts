import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AccountStatus } from '../common/enums/account-status.enum';
import { FeedSettingsEntity } from '../feed/feed.entity';
import { memberProfileOf } from '../feed/feed-rules';
import { FeedService, NOT_A_MEMBER_MESSAGE } from '../feed/feed.service';
import { MediaService } from '../media/media.service';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationsService } from '../notifications/notifications.service';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { badgesLaunched, badgesLaunchDay } from './badge-calendar';
import { BadgeKind } from './badge-enums';
import { BadgeEntity, TraineeBadgeEntity } from './badge.entity';
import { lockTrainee } from './badge-lock';
import {
  AwardSpecialBadgeDto,
  CreateSpecialBadgeDto,
  UpdateSpecialBadgeDto,
} from './dto/badge-admin.dto';

/** The days an award's notification is caught up on (the notifications are kept 6 months). */
const AWARD_NOTIFICATION_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `error` of the 409 when the trainee shares their badges with nobody. */
export const BADGES_NOT_SHARED = 'BADGES_NOT_SHARED';

/** Who awarded a special badge: their profile's name, or null (no profile, or the account is gone). */
export interface AwardedByView {
  accountId: string;
  name: string | null;
}

/** A special badge as the admin manages it. */
export interface AdminSpecialBadgeView {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
  imageUrl: string | null;
  /** Trainees it was awarded to (claimed or not). */
  awardedCount: number;
  createdAt: Date;
}

/** One award of a special badge, as the admin sees it on the badge's page. */
export interface SpecialAwardView {
  id: string;
  trainee: {
    id: string;
    name: string;
    isActive: boolean;
    photoUrl: string | null;
  };
  awardedAt: Date;
  awardedBy: AwardedByView | null;
  note: string | null;
  claimedAt: Date | null;
  sharedAt: Date | null;
}

export interface AdminSpecialBadgeDetails extends AdminSpecialBadgeView {
  /** Newest first. */
  awards: SpecialAwardView[];
}

/** A special badge awarded to the trainee, as their badges page shows it. */
export interface TraineeSpecialBadgeView {
  /** The award (the `trainee_badges` row): claim and share by it. */
  id: string;
  badgeId: string;
  name: string;
  description: string;
  imageUrl: string | null;
  note: string | null;
  awardedBy: AwardedByView | null;
  earnedAt: Date;
  claimedAt: Date | null;
  sharedAt: Date | null;
}

/**
 * Special badges: an admin creates them (a name, a description, artwork) and awards one to a
 * trainee for something nothing can measure ("Power for Two"). The trainee is told, claims it like
 * any badge and decides whether to share it on the feed: unlike other badges, claiming one never
 * posts it. Only admins see the catalogue; trainers never see special badges.
 */
@Injectable()
export class SpecialBadgesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly photos: ProfilePhotosService,
    private readonly feed: FeedService,
  ) {}

  private get launchDay(): string {
    return badgesLaunchDay(process.env.BADGES_LAUNCH_DAY);
  }

  // ---- the catalogue ----

  /** Every special badge, newest first. */
  async list(): Promise<AdminSpecialBadgeView[]> {
    const m = this.dataSource.manager;
    const badges = await m.find(BadgeEntity, {
      where: { kind: BadgeKind.SPECIAL },
      order: { createdAt: 'DESC' },
    });
    return this.views(m, badges);
  }

  /** One special badge with its awards. */
  async details(id: string): Promise<AdminSpecialBadgeDetails> {
    const m = this.dataSource.manager;
    const badge = await this.find(m, id);
    const [view] = await this.views(m, [badge]);
    const rows = await m.find(TraineeBadgeEntity, {
      where: { badgeId: id },
      relations: { trainee: true },
      order: { earnedAt: 'DESC', createdAt: 'DESC' },
    });
    const [photos, givers] = await Promise.all([
      this.photos.thumbnails({
        traineeProfileIds: rows.map((r) => r.traineeId),
        trainerProfileIds: [],
      }),
      this.givers(m, rows),
    ]);
    return {
      ...view,
      awards: rows.map((r) => ({
        id: r.id,
        trainee: {
          id: r.traineeId,
          name: r.trainee?.name ?? '',
          isActive: r.trainee?.isActive ?? false,
          photoUrl: photos.trainee.get(r.traineeId) ?? null,
        },
        awardedAt: r.earnedAt,
        awardedBy: givers(r),
        note: r.note,
        claimedAt: r.claimedAt,
        sharedAt: r.sharedAt,
      })),
    };
  }

  async create(dto: CreateSpecialBadgeDto): Promise<AdminSpecialBadgeDetails> {
    const badge = await this.dataSource.getRepository(BadgeEntity).save({
      kind: BadgeKind.SPECIAL,
      name: dto.name,
      description: dto.description,
      isActive: dto.isActive ?? true,
    });
    return this.details(badge.id);
  }

  async update(
    id: string,
    dto: UpdateSpecialBadgeDto,
  ): Promise<AdminSpecialBadgeDetails> {
    const repo = this.dataSource.getRepository(BadgeEntity);
    const badge = await this.find(this.dataSource.manager, id);
    if (dto.name !== undefined) badge.name = dto.name;
    if (dto.description !== undefined) badge.description = dto.description;
    if (dto.isActive !== undefined) badge.isActive = dto.isActive;
    await repo.save(badge);
    return this.details(id);
  }

  /** Deletes a special badge nobody was awarded (409 otherwise: make it inactive). */
  async delete(id: string): Promise<{ deleted: true }> {
    const image = await this.dataSource.transaction(async (m) => {
      const badge = await this.find(m, id, true);
      const awarded = await m.count(TraineeBadgeEntity, {
        where: { badgeId: id },
      });
      if (awarded) {
        throw new ConflictException(
          'This badge has been awarded, so it can’t be deleted; make it inactive instead',
        );
      }
      await m.delete(BadgeEntity, { id });
      return badge.imageMediaId;
    });
    if (image) await this.media.removeItems([image]);
    return { deleted: true };
  }

  // ---- awarding ----

  /**
   * Awards the badge to one active trainee, with the admin's note. 409 when the badge is inactive
   * or the trainee already has it. The trainee is told once badges have started (before that, the
   * daily job tells them on the launch day).
   */
  async award(
    id: string,
    dto: AwardSpecialBadgeDto,
    adminAccountId: string,
    now = new Date(),
  ): Promise<SpecialAwardView> {
    const awardId = await this.dataSource.transaction(async (m) => {
      // A shared lock, so the badge can't be deleted while it is awarded.
      const badge = await m.findOne(BadgeEntity, {
        where: { id, kind: BadgeKind.SPECIAL },
        lock: { mode: 'pessimistic_read' },
      });
      if (!badge) throw new NotFoundException('Badge not found');
      if (!badge.isActive) {
        throw new ConflictException(
          'This badge is inactive, so it can’t be awarded',
        );
      }
      const trainee = await m.findOne(TraineeProfileEntity, {
        where: { id: dto.traineeId },
      });
      if (!trainee) throw new NotFoundException('Trainee not found');
      if (!trainee.isActive) {
        throw new BadRequestException('Trainee is inactive');
      }
      await lockTrainee(m, trainee.id);
      const has = await m.count(TraineeBadgeEntity, {
        where: { traineeId: trainee.id, badgeId: id },
      });
      if (has) {
        throw new ConflictException(`${trainee.name} already has this badge`);
      }
      const row = await m.save(
        m.create(TraineeBadgeEntity, {
          traineeId: trainee.id,
          badgeId: id,
          level: 1,
          earnedAt: now,
          claimedAt: null,
          awardedByAccountId: adminAccountId,
          note: dto.note?.trim() || null,
          sharedAt: null,
        }),
      );
      if (badgesLaunched(this.launchDay, now)) {
        await this.notifyAwarded(m, row, badge);
      }
      return row.id;
    });
    const details = await this.details(id);
    return details.awards.find((a) => a.id === awardId)!;
  }

  /** Takes back an award the trainee hasn't claimed yet (409 once claimed), with its notification. */
  async revoke(awardId: string): Promise<{ deleted: true }> {
    await this.dataSource.transaction(async (m) => {
      const row = await this.findAward(m, awardId);
      await lockTrainee(m, row.traineeId);
      const locked = await m.findOne(TraineeBadgeEntity, {
        where: { id: awardId },
      });
      if (!locked) throw new NotFoundException('Award not found');
      if (locked.claimedAt) {
        throw new ConflictException(
          'The trainee has claimed this badge, so it can’t be taken back',
        );
      }
      await m.delete(TraineeBadgeEntity, { id: awardId });
      await this.notifications.remove(
        m,
        [NotificationType.BADGE_AWARDED],
        awardId,
      );
    });
    return { deleted: true };
  }

  /**
   * Tells trainees about awards they haven't heard of (awarded before badges started, or before
   * their account was connected): the daily job, once badges have started. Safe to repeat (one
   * notification per award); only awards of the last 6 months, as notifications are kept that long.
   */
  async notifyPending(now = new Date()): Promise<number> {
    if (!badgesLaunched(this.launchDay, now)) return 0;
    return this.dataSource.transaction(async (m) => {
      const rows = await m
        .getRepository(TraineeBadgeEntity)
        .createQueryBuilder('tb')
        .innerJoinAndSelect('tb.badge', 'b')
        .where('b.kind = :kind', { kind: BadgeKind.SPECIAL })
        .andWhere('tb.claimedAt IS NULL')
        .andWhere('tb.earnedAt > :since', {
          since: new Date(now.getTime() - AWARD_NOTIFICATION_DAYS * DAY_MS),
        })
        .andWhere(
          `NOT EXISTS (SELECT 1 FROM notifications n
                        WHERE n.type = :type AND n."subjectId" = tb.id)`,
          { type: NotificationType.BADGE_AWARDED },
        )
        .getMany();
      let told = 0;
      // In trainee order, each under the trainee's lock (as revoke and claim take it), checked
      // again: an award taken back or claimed meanwhile is never told.
      rows.sort((a, b) => a.traineeId.localeCompare(b.traineeId));
      for (const row of rows) {
        await lockTrainee(m, row.traineeId);
        const current = await m.findOne(TraineeBadgeEntity, {
          where: { id: row.id, claimedAt: IsNull() },
        });
        if (!current) continue;
        await this.notifyAwarded(m, current, row.badge!);
        told += 1;
      }
      return told;
    });
  }

  private async notifyAwarded(
    m: EntityManager,
    row: TraineeBadgeEntity,
    badge: BadgeEntity,
  ): Promise<void> {
    const givers = await this.givers(m, [row]);
    await this.notifications.notifyTrainee(
      m,
      row.traineeId,
      NotificationType.BADGE_AWARDED,
      row.id,
      {
        name: badge.name,
        note: row.note,
        awardedByName: givers(row)?.name ?? null,
      },
    );
  }

  // ---- the trainee's ----

  /** The special badges awarded to the trainee, newest first. */
  async forTrainee(
    m: EntityManager,
    traineeId: string,
  ): Promise<TraineeSpecialBadgeView[]> {
    const rows = await m
      .getRepository(TraineeBadgeEntity)
      .createQueryBuilder('tb')
      .innerJoinAndSelect('tb.badge', 'b')
      .where('tb.traineeId = :traineeId', { traineeId })
      .andWhere('b.kind = :kind', { kind: BadgeKind.SPECIAL })
      .orderBy('tb.earnedAt', 'DESC')
      .getMany();
    const [images, givers] = await Promise.all([
      this.media.badgeImageUrls(rows.map((r) => r.badge!.imageMediaId)),
      this.givers(m, rows),
    ]);
    return rows.map((r) => ({
      id: r.id,
      badgeId: r.badgeId,
      name: r.badge!.name ?? '',
      description: r.badge!.description ?? '',
      imageUrl: r.badge!.imageMediaId
        ? (images.get(r.badge!.imageMediaId)?.url ?? null)
        : null,
      note: r.note,
      awardedBy: givers(r),
      earnedAt: r.earnedAt,
      claimedAt: r.claimedAt,
      sharedAt: r.sharedAt,
    }));
  }

  /**
   * The trainee shares a special badge they claimed on the feed (their badges post, as when other
   * badges are claimed); the post reaches whoever their badges setting allows. Sharing again
   * changes nothing. 404 for anyone else's or another kind of badge, 409 while unclaimed or while
   * they share their badges with nobody (`error: BADGES_NOT_SHARED`), 403 without a member account.
   */
  async share(
    traineeId: string,
    awardId: string,
    now = new Date(),
  ): Promise<TraineeSpecialBadgeView> {
    await this.dataSource.transaction(async (m) => {
      await lockTrainee(m, traineeId);
      const row = await m
        .getRepository(TraineeBadgeEntity)
        .createQueryBuilder('tb')
        .innerJoin('tb.badge', 'b')
        .where('tb.id = :awardId AND tb.traineeId = :traineeId', {
          awardId,
          traineeId,
        })
        .andWhere('b.kind = :kind', { kind: BadgeKind.SPECIAL })
        .getOne();
      if (!row) throw new NotFoundException('Badge not found');
      if (!row.claimedAt) {
        throw new ConflictException('Claim the badge before sharing it');
      }
      if (row.sharedAt) return;
      const account = await m.findOne(AccountEntity, {
        where: { traineeProfileId: traineeId, status: AccountStatus.ACTIVE },
      });
      if (!account || memberProfileOf(account)?.id !== traineeId) {
        throw new ConflictException(NOT_A_MEMBER_MESSAGE);
      }
      const settings = await m.findOne(FeedSettingsEntity, {
        where: { accountId: account.id },
      });
      if (!settings || settings.badges === 'NOBODY') {
        throw new ConflictException({
          statusCode: 409,
          error: BADGES_NOT_SHARED,
          message:
            'You share your badges with nobody; choose who sees them in your feed settings first',
        });
      }
      await m.update(TraineeBadgeEntity, { id: row.id }, { sharedAt: now });
      await this.feed.badgesClaimed(m, traineeId, [row], now);
    });
    const views = await this.forTrainee(this.dataSource.manager, traineeId);
    return views.find((v) => v.id === awardId)!;
  }

  // ---- helpers ----

  private async find(
    m: EntityManager,
    id: string,
    lock = false,
  ): Promise<BadgeEntity> {
    const badge = await m.findOne(BadgeEntity, {
      where: { id, kind: BadgeKind.SPECIAL },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!badge) throw new NotFoundException('Badge not found');
    return badge;
  }

  private async findAward(
    m: EntityManager,
    awardId: string,
  ): Promise<TraineeBadgeEntity> {
    const row = await m
      .getRepository(TraineeBadgeEntity)
      .createQueryBuilder('tb')
      .innerJoin('tb.badge', 'b')
      .where('tb.id = :awardId', { awardId })
      .andWhere('b.kind = :kind', { kind: BadgeKind.SPECIAL })
      .getOne();
    if (!row) throw new NotFoundException('Award not found');
    return row;
  }

  private async views(
    m: EntityManager,
    badges: BadgeEntity[],
  ): Promise<AdminSpecialBadgeView[]> {
    const ids = badges.map((b) => b.id);
    const [counts, images] = await Promise.all([
      ids.length
        ? m
            .createQueryBuilder(TraineeBadgeEntity, 'tb')
            .select('tb.badgeId', 'badgeId')
            .addSelect('COUNT(*)', 'count')
            .where('tb.badgeId IN (:...ids)', { ids })
            .groupBy('tb.badgeId')
            .getRawMany<{ badgeId: string; count: string }>()
        : Promise.resolve([]),
      this.media.badgeImageUrls(badges.map((b) => b.imageMediaId)),
    ]);
    const count = new Map(counts.map((c) => [c.badgeId, Number(c.count)]));
    return badges.map((b) => ({
      id: b.id,
      name: b.name ?? '',
      description: b.description ?? '',
      isActive: b.isActive,
      imageUrl: b.imageMediaId
        ? (images.get(b.imageMediaId)?.url ?? null)
        : null,
      awardedCount: count.get(b.id) ?? 0,
      createdAt: b.createdAt,
    }));
  }

  /**
   * Who awarded each row: the admin account's trainer profile's name, else its trainee profile's,
   * else null (an admin without a profile).
   */
  private async givers(
    m: EntityManager,
    rows: TraineeBadgeEntity[],
  ): Promise<(row: TraineeBadgeEntity) => AwardedByView | null> {
    const accountIds = [
      ...new Set(
        rows.map((r) => r.awardedByAccountId).filter((x): x is string => !!x),
      ),
    ];
    const accounts = accountIds.length
      ? await m.find(AccountEntity, { where: { id: In(accountIds) } })
      : [];
    const trainerIds = accounts
      .map((a) => a.trainerProfileId)
      .filter((x): x is string => !!x);
    const traineeIds = accounts
      .map((a) => a.traineeProfileId)
      .filter((x): x is string => !!x);
    const [trainers, trainees] = await Promise.all([
      trainerIds.length
        ? m.find(TrainerProfileEntity, { where: { id: In(trainerIds) } })
        : Promise.resolve<TrainerProfileEntity[]>([]),
      traineeIds.length
        ? m.find(TraineeProfileEntity, { where: { id: In(traineeIds) } })
        : Promise.resolve<TraineeProfileEntity[]>([]),
    ]);
    const trainerName = new Map(trainers.map((t) => [t.id, t.name]));
    const traineeName = new Map(trainees.map((t) => [t.id, t.name]));
    const byAccount = new Map(
      accounts.map((a): [string, AwardedByView] => [
        a.id,
        {
          accountId: a.id,
          name:
            (a.trainerProfileId && trainerName.get(a.trainerProfileId)) ||
            (a.traineeProfileId && traineeName.get(a.traineeProfileId)) ||
            null,
        },
      ]),
    );
    return (row) =>
      row.awardedByAccountId
        ? (byAccount.get(row.awardedByAccountId) ?? null)
        : null;
  }
}
