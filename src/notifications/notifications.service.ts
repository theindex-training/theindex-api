import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { PlanType } from '../common/enums/plan-type.enum';
import { SubscriptionStatus } from '../common/enums/subscription-status.enum';
import { SettlementStatus } from '../settlements/enums/settlement-status.enum';
import { periodEndsAt } from '../settlements/settlement-periods';
import { SettlementEntity } from '../settlements/settlement.entity';
import { SubscriptionEntity } from '../subscriptions/subscription.entity';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import {
  ENDED_GRACE_DAYS,
  NotifiedSubscription,
  RETENTION_MONTHS,
  timePassAlerts,
} from './notification-content';
import { NotificationType } from './notification-type.enum';
import { NotificationEntity } from './notification.entity';

/** A notification as `GET /api/notifications` gives it. */
export type NotificationView = {
  id: string;
  type: NotificationType;
  subjectId: string;
  params: Record<string, unknown>;
  createdAt: Date;
  readAt: Date | null;
};

export type NotificationPage = {
  total: number;
  unread: number;
  limit: number;
  offset: number;
  rows: NotificationView[];
};

export const DEFAULT_NOTIFICATIONS_LIMIT = 20;

const view = (n: NotificationEntity): NotificationView => ({
  id: n.id,
  type: n.type,
  subjectId: n.subjectId,
  params: n.params,
  createdAt: n.createdAt,
  readAt: n.readAt,
});

/** The settlement's period, as `SETTLEMENT_READY` names it. */
export const settlementParams = (s: SettlementEntity) => ({
  periodStart: s.periodStart,
  periodEnd: s.periodEnd,
});

/** Who registered, as `ACCOUNT_WAITING` names them (never more than an admin sees on Accounts). */
export const accountWaitingParams = (a: AccountEntity) => ({
  name: a.registration?.name ?? null,
  email: a.email,
});

/**
 * In-app notifications: one row per recipient account. Producers call `notifyTrainee` /
 * `notifyAdmins` inside their own transaction (with its manager), so a notification exists exactly
 * when what it tells about was saved. Each account gets at most one of a type per subject (the
 * unique index; inserts skip duplicates), which makes the daily job and its backfill safe to repeat.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly dataSource: DataSource) {}

  // ---- producers ----

  /** Notifies the trainee's account; nothing when the profile has no active account. */
  async notifyTrainee(
    manager: EntityManager,
    traineeId: string,
    type: NotificationType,
    subjectId: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const accounts = await manager.getRepository(AccountEntity).find({
      select: { id: true },
      where: { traineeProfileId: traineeId, status: AccountStatus.ACTIVE },
    });
    await this.insert(
      manager,
      accounts.map((a) => a.id),
      type,
      subjectId,
      params,
    );
  }

  /** Notifies every active admin account, but `exceptAccountId` (who did it themselves). */
  async notifyAdmins(
    manager: EntityManager,
    type: NotificationType,
    subjectId: string,
    params: Record<string, unknown>,
    exceptAccountId?: string,
  ): Promise<void> {
    const admins = await this.adminIds(manager);
    await this.insert(
      manager,
      admins.filter((id) => id !== exceptAccountId),
      type,
      subjectId,
      params,
    );
  }

  /**
   * Marks a subject's notifications of `type` as read for everyone: what they asked for is done
   * (the report finalized, the account connected), whoever did it.
   */
  async resolve(
    manager: EntityManager,
    type: NotificationType,
    subjectId: string,
  ): Promise<void> {
    await manager
      .getRepository(NotificationEntity)
      .update({ type, subjectId, readAt: IsNull() }, { readAt: new Date() });
  }

  /** Marks the notifications of these types about these subjects as read. */
  async resolveSubjects(
    manager: EntityManager,
    types: NotificationType[],
    subjectIds: string[],
  ): Promise<void> {
    if (!subjectIds.length) return;
    await manager
      .getRepository(NotificationEntity)
      .update(
        { type: In(types), subjectId: In(subjectIds), readAt: IsNull() },
        { readAt: new Date() },
      );
  }

  /** Deletes a subject's notifications of these types (what they told about was undone). */
  async remove(
    manager: EntityManager,
    types: NotificationType[],
    subjectId: string,
  ): Promise<void> {
    await manager
      .getRepository(NotificationEntity)
      .delete({ type: In(types), subjectId });
  }

  /**
   * One account's notification of a type about a subject, created or replaced with new `params`
   * (a running count: "Maria and 4 others reacted"). With `bump`, it is unread again and moves to
   * the top (`createdAt` now); without, only its text changes (a reaction taken back).
   */
  async upsertFor(
    manager: EntityManager,
    accountId: string,
    type: NotificationType,
    subjectId: string,
    params: Record<string, unknown>,
    bump = true,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO notifications ("accountId", type, "subjectId", params)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ("accountId", type, "subjectId") DO UPDATE SET params = EXCLUDED.params${
         bump ? `, "readAt" = NULL, "createdAt" = now()` : ''
       }`,
      [accountId, type, subjectId, JSON.stringify(params)],
    );
  }

  /** Marks one account's notification of a type about a subject as read (what it asked is done). */
  async resolveFor(
    manager: EntityManager,
    accountId: string,
    type: NotificationType,
    subjectId: string,
  ): Promise<void> {
    await manager
      .getRepository(NotificationEntity)
      .update(
        { accountId, type, subjectId, readAt: IsNull() },
        { readAt: new Date() },
      );
  }

  /** Deletes one account's notification of a type about a subject. */
  async removeFor(
    manager: EntityManager,
    accountId: string,
    type: NotificationType,
    subjectId: string,
  ): Promise<void> {
    await manager
      .getRepository(NotificationEntity)
      .delete({ accountId, type, subjectId });
  }

  /** Deletes all of one account's notifications of these types. */
  async removeAllFor(
    manager: EntityManager,
    accountId: string,
    types: NotificationType[],
  ): Promise<void> {
    await manager
      .getRepository(NotificationEntity)
      .delete({ accountId, type: In(types) });
  }

  private async adminIds(manager: EntityManager): Promise<string[]> {
    const admins = await manager.getRepository(AccountEntity).find({
      select: { id: true },
      where: { role: AccountRole.ADMIN, status: AccountStatus.ACTIVE },
    });
    return admins.map((a) => a.id);
  }

  private async insert(
    manager: EntityManager,
    accountIds: string[],
    type: NotificationType,
    subjectId: string,
    params: Record<string, unknown>,
  ): Promise<number> {
    if (!accountIds.length) return 0;
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(NotificationEntity)
      .values(
        accountIds.map((accountId) => ({
          accountId,
          type,
          subjectId,
          params,
        })) as QueryDeepPartialEntity<NotificationEntity>[],
      )
      .orIgnore()
      .execute();
    // Postgres returns only the rows it inserted (ON CONFLICT DO NOTHING skips the others).
    return Array.isArray(result.raw) ? result.raw.length : 0;
  }

  // ---- the reader's own ----

  /** The account's notifications, newest first, a page at a time. */
  async list(
    accountId: string,
    offset = 0,
    limit = DEFAULT_NOTIFICATIONS_LIMIT,
  ): Promise<NotificationPage> {
    const repo = this.dataSource.getRepository(NotificationEntity);
    const [rows, total] = await repo.findAndCount({
      where: { accountId },
      order: { createdAt: 'DESC', id: 'ASC' },
      skip: offset,
      take: limit,
    });
    const unread = await repo.count({ where: { accountId, readAt: IsNull() } });
    return { total, unread, limit, offset, rows: rows.map(view) };
  }

  async unreadCount(accountId: string): Promise<{ unread: number }> {
    const unread = await this.dataSource
      .getRepository(NotificationEntity)
      .count({ where: { accountId, readAt: IsNull() } });
    return { unread };
  }

  /** Marks one of the account's own notifications as read (404 for anyone else's). */
  async markRead(accountId: string, id: string): Promise<NotificationView> {
    const repo = this.dataSource.getRepository(NotificationEntity);
    const notification = await repo.findOne({ where: { id, accountId } });
    if (!notification) throw new NotFoundException('Notification not found');
    if (!notification.readAt) {
      notification.readAt = new Date();
      await repo.update({ id }, { readAt: notification.readAt });
    }
    return view(notification);
  }

  async markAllRead(accountId: string): Promise<{ updated: number }> {
    const result = await this.dataSource
      .getRepository(NotificationEntity)
      .update({ accountId, readAt: IsNull() }, { readAt: new Date() });
    return { updated: result.affected ?? 0 };
  }

  // ---- the daily job ----

  /**
   * The daily job (and its run on start): the admins' pending items (reports to finalize,
   * accounts to connect; also for admins added since), the time-pass notifications due today, and
   * deleting notifications older than `RETENTION_MONTHS` months. Safe to repeat.
   */
  async runDaily(now = new Date()): Promise<{
    created: number;
    deleted: number;
  }> {
    return this.dataSource.transaction(async (manager) => {
      const deleted = await this.deleteOld(manager, now);
      let created = 0;
      const admins = await this.adminIds(manager);

      // Reports whose period is over and are still drafts (the dashboard's notice).
      const drafts = await manager.getRepository(SettlementEntity).find({
        where: { status: SettlementStatus.DRAFT },
      });
      for (const s of drafts) {
        if (periodEndsAt(s).getTime() > now.getTime()) continue;
        created += await this.insert(
          manager,
          admins,
          NotificationType.SETTLEMENT_READY,
          s.id,
          settlementParams(s),
        );
      }

      // Accounts waiting to be connected (the Accounts page's default list).
      const waiting = await manager
        .getRepository(AccountEntity)
        .createQueryBuilder('a')
        .where('a.traineeProfileId IS NULL')
        .andWhere('a.trainerProfileId IS NULL')
        .andWhere('a.role != :admin', { admin: AccountRole.ADMIN })
        .getMany();
      for (const a of waiting) {
        created += await this.insert(
          manager,
          admins,
          NotificationType.ACCOUNT_WAITING,
          a.id,
          accountWaitingParams(a),
        );
      }

      created += await this.timePassNotifications(manager, now);
      return { created, deleted };
    });
  }

  private async timePassNotifications(
    manager: EntityManager,
    now: Date,
  ): Promise<number> {
    // The active trainees with a time pass that is running or ended lately, with all their
    // subscriptions (what follows a pass decides whether it is worth telling).
    const since = new Date(now.getTime() - ENDED_GRACE_DAYS * 24 * 3600 * 1000);
    const traineeRows = await manager
      .getRepository(SubscriptionEntity)
      .createQueryBuilder('s')
      .innerJoin(TraineeProfileEntity, 't', 't.id = s.traineeId')
      .select('DISTINCT s.traineeId', 'traineeId')
      .where('s.type = :time', { time: PlanType.TIME })
      .andWhere('s.endsAt > :since', { since })
      .andWhere('s.status != :cancelled', {
        cancelled: SubscriptionStatus.CANCELLED,
      })
      .andWhere('t.isActive = true')
      .getRawMany<{ traineeId: string }>();
    if (!traineeRows.length) return 0;

    const subscriptions = await manager.getRepository(SubscriptionEntity).find({
      where: { traineeId: In(traineeRows.map((r) => r.traineeId)) },
      relations: { plan: true },
    });
    const alerts = timePassAlerts(
      subscriptions.map((s): NotifiedSubscription => ({
        id: s.id,
        traineeId: s.traineeId,
        type: s.type,
        status: s.status,
        planTitle: s.plan.title,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        remainingCredits: s.remainingCredits,
      })),
      now,
    );

    let created = 0;
    for (const alert of alerts) {
      const accounts = await manager.getRepository(AccountEntity).find({
        select: { id: true },
        where: {
          traineeProfileId: alert.traineeId,
          status: AccountStatus.ACTIVE,
        },
      });
      created += await this.insert(
        manager,
        accounts.map((a) => a.id),
        alert.type,
        alert.subscriptionId,
        { planTitle: alert.planTitle, endsAt: alert.endsAt.toISOString() },
      );
    }
    return created;
  }

  private async deleteOld(manager: EntityManager, now: Date): Promise<number> {
    const result = await manager
      .createQueryBuilder()
      .delete()
      .from(NotificationEntity)
      .where(
        `"createdAt" < (CAST(:now AS timestamptz) - make_interval(months => :m))`,
        {
          now,
          m: RETENTION_MONTHS,
        },
      )
      .execute();
    if (result.affected) {
      this.logger.log(`Deleted ${result.affected} old notifications.`);
    }
    return result.affected ?? 0;
  }
}
