import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { excerpt } from '../feed/feed-interactions';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationsService } from '../notifications/notifications.service';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import {
  CreateFeedbackDto,
  DEFAULT_FEEDBACK_LIMIT,
  FeedbackQueryDto,
  UpdateFeedbackDto,
} from './dto/feedback.dto';
import { FeedbackCategory, FeedbackStatus } from './feedback-enums';
import { FeedbackEntity } from './feedback.entity';

/** A feedback item as its sender gets it. */
export interface MyFeedbackView {
  id: string;
  category: FeedbackCategory;
  message: string;
  status: FeedbackStatus;
  /** The admin's words, only while it is closed. */
  reply: string | null;
  createdAt: Date;
  closedAt: Date | null;
}

export interface FeedbackAuthorView {
  /** Null once the account was deleted. */
  accountId: string | null;
  name: string;
  role: AccountRole;
  profileType: 'trainee' | 'trainer' | null;
  profileId: string | null;
  photoUrl: string | null;
}

/** A feedback item as the admins get it. */
export interface FeedbackView extends MyFeedbackView {
  author: FeedbackAuthorView;
}

export interface FeedbackPage {
  total: number;
  limit: number;
  offset: number;
  rows: FeedbackView[];
}

/**
 * Feedback from any signed-in account to the admins: a category and a text. The admins are told
 * when it is sent; one of them addresses or declines it, optionally with a reply, and the sender is
 * told that. Nobody edits or deletes it.
 */
@Injectable()
export class FeedbackService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
    private readonly photos: ProfilePhotosService,
  ) {}

  // ---- the sender's ----

  async create(
    accountId: string,
    dto: CreateFeedbackDto,
  ): Promise<MyFeedbackView> {
    return this.dataSource.transaction(async (m) => {
      const account = await m.findOneOrFail(AccountEntity, {
        where: { id: accountId },
        relations: { traineeProfile: true, trainerProfile: true },
      });
      const repo = m.getRepository(FeedbackEntity);
      const row = await repo.save(
        repo.create({
          accountId,
          authorName: nameOf(account) ?? account.email ?? '',
          authorRole: account.role,
          category: dto.category,
          message: dto.message,
          status: FeedbackStatus.NEW,
          reply: null,
          closedAt: null,
        }),
      );
      await this.notifications.notifyAdmins(
        m,
        NotificationType.FEEDBACK_SUBMITTED,
        row.id,
        {
          category: row.category,
          name: row.authorName,
          excerpt: excerpt(row.message),
        },
        // An admin's own feedback is news only to the other admins.
        accountId,
      );
      return mine(row);
    });
  }

  /** What the account sent, newest first. */
  async listMine(accountId: string): Promise<MyFeedbackView[]> {
    const rows = await this.dataSource.getRepository(FeedbackEntity).find({
      where: { accountId },
      order: { createdAt: 'DESC', id: 'ASC' },
    });
    return rows.map(mine);
  }

  // ---- the admins' ----

  async list(query: FeedbackQueryDto): Promise<FeedbackPage> {
    const offset = query.offset ?? 0;
    const limit = query.limit ?? DEFAULT_FEEDBACK_LIMIT;
    const [rows, total] = await this.dataSource
      .getRepository(FeedbackEntity)
      .findAndCount({
        where: query.status ? { status: query.status } : {},
        relations: WITH_AUTHOR,
        order: { createdAt: 'DESC', id: 'ASC' },
        skip: offset,
        take: limit,
      });
    return { total, limit, offset, rows: await this.views(rows) };
  }

  async get(id: string): Promise<FeedbackView> {
    const row = await this.dataSource.getRepository(FeedbackEntity).findOne({
      where: { id },
      relations: WITH_AUTHOR,
    });
    if (!row) throw new NotFoundException('Feedback not found');
    return (await this.views([row]))[0];
  }

  /**
   * Closes a new item (`ADDRESSED` or `DECLINED`, with an optional reply) and tells its sender, or
   * opens a closed one again (`NEW`), which tells nobody and takes back what the sender was told.
   * 409 when another admin was first.
   */
  async update(
    id: string,
    adminAccountId: string,
    dto: UpdateFeedbackDto,
  ): Promise<FeedbackView> {
    await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(FeedbackEntity);
      const row = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new NotFoundException('Feedback not found');
      const reopen = dto.status === FeedbackStatus.NEW;
      if (reopen && row.status === FeedbackStatus.NEW) {
        throw new ConflictException('This feedback is already open');
      }
      if (!reopen && row.status !== FeedbackStatus.NEW) {
        throw new ConflictException('This feedback is already closed');
      }

      row.status = dto.status;
      row.closedAt = reopen ? null : new Date();
      if (!reopen) row.reply = dto.reply || null;
      await repo.save(row);

      if (reopen) {
        await this.notifications.remove(
          m,
          [NotificationType.FEEDBACK_CLOSED],
          id,
        );
        return;
      }
      // Done, whichever admin did it: read for every admin.
      await this.notifications.resolve(
        m,
        NotificationType.FEEDBACK_SUBMITTED,
        id,
      );
      if (row.accountId && row.accountId !== adminAccountId) {
        await this.notifications.upsertFor(
          m,
          row.accountId,
          NotificationType.FEEDBACK_CLOSED,
          id,
          {
            status: row.status,
            excerpt: excerpt(row.message),
            reply: row.reply ? excerpt(row.reply) : null,
          },
        );
      }
    });
    return this.get(id);
  }

  private async views(rows: FeedbackEntity[]): Promise<FeedbackView[]> {
    const ids = (key: 'traineeProfileId' | 'trainerProfileId') =>
      rows.map((r) => r.account?.[key]).filter((x): x is string => !!x);
    const photos = await this.photos.thumbnails({
      traineeProfileIds: ids('traineeProfileId'),
      trainerProfileIds: ids('trainerProfileId'),
    });
    return rows.map((row) => {
      const { account } = row;
      const trainerId = account?.trainerProfileId ?? null;
      const traineeId = account?.traineeProfileId ?? null;
      return {
        ...mine(row),
        // Also while it is open again, so the admin starts from what was written.
        reply: row.reply,
        author: {
          accountId: row.accountId,
          name: (account && nameOf(account)) ?? row.authorName,
          role: account?.role ?? row.authorRole,
          profileType: trainerId ? 'trainer' : traineeId ? 'trainee' : null,
          profileId: trainerId ?? traineeId,
          photoUrl:
            (trainerId && photos.trainer.get(trainerId)) ||
            (traineeId && photos.trainee.get(traineeId)) ||
            null,
        },
      };
    });
  }
}

const WITH_AUTHOR = {
  account: { traineeProfile: true, trainerProfile: true },
} as const;

/** The account's profile's name, else the one it registered with; never the nickname. */
function nameOf(account: AccountEntity): string | null {
  return (
    account.trainerProfile?.name ??
    account.traineeProfile?.name ??
    account.registration?.name ??
    null
  );
}

function mine(row: FeedbackEntity): MyFeedbackView {
  return {
    id: row.id,
    category: row.category,
    message: row.message,
    status: row.status,
    reply: row.status === FeedbackStatus.NEW ? null : row.reply,
    createdAt: row.createdAt,
    closedAt: row.closedAt,
  };
}
