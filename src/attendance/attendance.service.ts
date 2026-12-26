import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FeedService } from '../feed/feed.service';
import { InjectRepository } from '@nestjs/typeorm';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AttendancePaymentStatus } from '../common/enums/attendance-payment-status.enum';
import { PlanType } from '../common/enums/plan-type.enum';
import { SubscriptionStatus } from '../common/enums/subscription-status.enum';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { splitCents } from '../settlements/settlement-allocation.util';
import { assertAttendanceOpen } from '../settlements/settlement-lock';
import { SubscriptionResolverService } from '../subscriptions/subscription-resolver.service';
import { SubscriptionEntity } from '../subscriptions/subscription.entity';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import { attendanceOutcome } from '../notifications/notification-content';
import { NotificationType } from '../notifications/notification-type.enum';
import { BadgesService } from '../badges/badges.service';
import { NotificationsService } from '../notifications/notifications.service';
import { buildAttendancePreview } from './attendance-preview';
import { getLocalDateInterval } from './attendance-range.util';
import { getLocalDateTimeInterval } from './attendance-datetime-range.util';
import { resolveTrainedAt } from './attendance-time.util';
import { AttendanceEntity } from './attendance.entity';
import { AttendanceDatesQueryDto } from './dto/attendance-dates.query.dto';
import { AttendanceSessionsQueryDto } from './dto/attendance-sessions.query.dto';
import { CreateAttendanceBatchDto } from './dto/create-attendance-batch.dto';
import { CreateAttendanceDto } from './dto/create-attendance.dto';
import { InactiveTraineesQueryDto } from './dto/inactive-trainees.query.dto';

@Injectable()
export class AttendanceService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(AttendanceEntity)
    private readonly attRepo: Repository<AttendanceEntity>,
    @InjectRepository(TraineeProfileEntity)
    private readonly traineeRepo: Repository<TraineeProfileEntity>,
    @InjectRepository(SubscriptionEntity)
    private readonly subRepo: Repository<SubscriptionEntity>,
    @InjectRepository(TrainerProfileEntity)
    private readonly trainerRepo: Repository<TrainerProfileEntity>,
    @InjectRepository(GymLocationEntity)
    private readonly locationRepo: Repository<GymLocationEntity>,
    @InjectRepository(TrainingTimeEntity)
    private readonly trainingTimeRepo: Repository<TrainingTimeEntity>,
    private readonly resolver: SubscriptionResolverService,
    private readonly photos: ProfilePhotosService,
    private readonly notifications: NotificationsService,
    private readonly badges: BadgesService,
    private readonly feed: FeedService,
  ) {}

  async create(dto: CreateAttendanceDto) {
    const trainedAt = resolveTrainedAt(dto);

    const created = await this.dataSource.transaction(async (manager) => {
      await assertAttendanceOpen(manager, trainedAt);
      return this.createOneInTransaction(
        manager,
        dto.traineeId,
        dto.trainerId,
        trainedAt,
        dto.locationId,
      );
    });
    // After the save is committed: badges never stand in the way of attendance.
    await this.badges.refreshTrainees([dto.traineeId]);
    return created;
  }

  async createBatch(dto: CreateAttendanceBatchDto) {
    const traineeIds = Array.from(new Set(dto.traineeIds));
    const trainedAt = resolveTrainedAt(dto);

    await this.validateBatchOrThrow(dto, traineeIds);

    const saved = await this.dataSource.transaction(async (manager) => {
      await assertAttendanceOpen(manager, trainedAt);
      const results: any[] = [];

      for (const traineeId of traineeIds) {
        const created = await this.createOneInTransaction(
          manager,
          traineeId,
          dto.trainerId,
          trainedAt,
          dto.locationId,
        );
        results.push(created);
      }

      return {
        trainerId: dto.trainerId,
        trainedAt: trainedAt.toISOString(),
        count: results.length,
        results,
      };
    });
    await this.badges.refreshTrainees(traineeIds);
    return saved;
  }

  /**
   * What `createBatch` would do with the same body, without saving anything:
   * per trainee, the subscription that would pay and what is left of it
   * afterwards (see `attendance-preview.ts`). Fails like `createBatch` does.
   */
  async previewBatch(dto: CreateAttendanceBatchDto) {
    const traineeIds = Array.from(new Set(dto.traineeIds));
    const trainedAt = resolveTrainedAt(dto);

    const trainees = await this.validateBatchOrThrow(dto, traineeIds);
    // Refused like the save would be, so the summary never offers what can't be saved.
    await this.dataSource.transaction((manager) =>
      assertAttendanceOpen(manager, trainedAt),
    );

    const subscriptions = await this.subRepo.find({
      where: { traineeId: In(traineeIds), status: SubscriptionStatus.ACTIVE },
      relations: { plan: true },
    });

    const rows = buildAttendancePreview(
      trainees,
      subscriptions.map((sub) => ({
        id: sub.id,
        traineeId: sub.traineeId,
        type: sub.type,
        planTitle: sub.plan.title,
        startsAt: sub.startsAt,
        endsAt: sub.endsAt,
        remainingCredits: sub.remainingCredits,
        createdAt: sub.createdAt,
      })),
      trainedAt,
      new Date(),
    );

    return {
      trainerId: dto.trainerId,
      locationId: dto.locationId,
      trainedAt: trainedAt.toISOString(),
      count: rows.length,
      trainees: rows,
    };
  }

  /** The batch checks, in order: trainer, trainees, location. */
  private async validateBatchOrThrow(
    dto: CreateAttendanceBatchDto,
    traineeIds: string[],
  ): Promise<TraineeProfileEntity[]> {
    // Validate trainer once
    const trainer = await this.trainerRepo.findOne({
      where: { id: dto.trainerId, isActive: true },
    });
    if (!trainer) throw new BadRequestException('Trainer not found or deleted');

    // Validate trainees exist + active
    const trainees = await this.traineeRepo.findByIds(traineeIds);
    const activeSet = new Set(
      trainees.filter((t) => t.isActive).map((t) => t.id),
    );

    const invalidTraineeIds = traineeIds.filter((id) => !activeSet.has(id));
    if (invalidTraineeIds.length > 0) {
      throw new BadRequestException({
        message: 'Some trainees are missing or deleted',
        invalidTraineeIds,
      });
    }

    const location = await this.locationRepo.findOne({
      where: { id: dto.locationId, isActive: true },
    });
    if (!location)
      throw new BadRequestException('Location not found or inactive');

    return trainees;
  }

  async dates(query: AttendanceDatesQueryDto) {
    const { from, to } = getLocalDateInterval(query.from, query.to);

    // Choose a single gym timezone (configurable later)
    const tz = 'Europe/Sofia';

    const qb = this.attRepo
      .createQueryBuilder('a')
      .select(`to_char(a.trainedAt AT TIME ZONE '${tz}', 'YYYY-MM-DD')`, 'date')
      .addSelect('COUNT(*)', 'count')
      .addSelect(
        `SUM(CASE WHEN a.paymentStatus = 'UNPAID' THEN 1 ELSE 0 END)`,
        'unpaidCount',
      )
      .where('a.trainedAt >= :from AND a.trainedAt < :to', { from, to });

    if (query.trainerId)
      qb.andWhere('a.trainerId = :trainerId', { trainerId: query.trainerId });
    if (query.traineeId)
      qb.andWhere('a.traineeId = :traineeId', { traineeId: query.traineeId });

    qb.groupBy('date').orderBy('date', 'ASC');

    const raw = await qb.getRawMany<{
      date: string;
      count: string;
      unpaidCount: string;
    }>();

    return {
      from: query.from,
      to: query.to,
      days: raw.map((r) => ({
        date: r.date,
        count: Number(r.count),
        unpaidCount: Number(r.unpaidCount),
        paidCount: Number(r.count) - Number(r.unpaidCount),
        hasUnpaid: Number(r.unpaidCount) > 0,
      })),
    };
  }

  /** The sessions, with each trainee's profile photo thumbnail (`photoUrl`, null without one). */
  async sessions(query: AttendanceSessionsQueryDto) {
    const view = await this.listSessionView(query);
    const trainees = view.entities.trainees as {
      id: string;
      name: string;
      nickname: string | null;
    }[];
    const photos = await this.photos.thumbnails({
      traineeProfileIds: trainees.map((t) => t.id),
      trainerProfileIds: [],
    });
    return {
      ...view,
      entities: {
        ...view.entities,
        trainees: trainees.map((t) => ({
          ...t,
          photoUrl: photos.trainee.get(t.id) ?? null,
        })),
      },
    };
  }

  async listForTraineeByPaymentStatus(
    traineeId: string,
    paymentStatus?: AttendancePaymentStatus,
  ) {
    return this.attRepo.find({
      where: paymentStatus ? { traineeId, paymentStatus } : { traineeId },
      relations: {
        trainer: true,
        location: true,
        subscription: true,
        gymSubscription: true,
      },
      order: {
        trainedAt: 'DESC',
        createdAt: 'DESC',
      },
    });
  }

  async listTraineesWithoutRecentTrainings(query: InactiveTraineesQueryDto) {
    const now = new Date();
    const thresholdDate = new Date(
      now.getTime() - query.skipDays * 24 * 60 * 60 * 1000,
    );

    const [trainees, lastTrainingRaw, activeSubscriptions] = await Promise.all([
      this.traineeRepo.find({
        where: { isActive: true },
        order: { name: 'ASC', nickname: 'ASC' },
      }),
      this.attRepo
        .createQueryBuilder('a')
        .select('a.traineeId', 'traineeId')
        .addSelect('MAX(a.trainedAt)', 'lastTrainedAt')
        .groupBy('a.traineeId')
        .getRawMany<{ traineeId: string; lastTrainedAt: string | null }>(),
      this.subRepo
        .createQueryBuilder('s')
        .leftJoinAndSelect('s.plan', 'plan')
        .where('s.status = :status', { status: SubscriptionStatus.ACTIVE })
        .andWhere(
          `(
            (s.type = :punch AND s.remainingCredits IS NOT NULL AND s.remainingCredits > 0)
            OR
            (s.type = :time AND s.endsAt IS NOT NULL AND s.endsAt > :now)
          )`,
          { punch: PlanType.PUNCH, time: PlanType.TIME, now },
        )
        .orderBy('s.startsAt', 'DESC')
        .addOrderBy('s.createdAt', 'DESC')
        .getMany(),
    ]);

    const lastTrainingByTraineeId = new Map<string, Date | null>(
      lastTrainingRaw.map((item) => [
        item.traineeId,
        item.lastTrainedAt ? new Date(item.lastTrainedAt) : null,
      ]),
    );
    const activeSubscriptionByTraineeId = new Map<string, SubscriptionEntity>();
    for (const sub of activeSubscriptions) {
      if (!activeSubscriptionByTraineeId.has(sub.traineeId)) {
        activeSubscriptionByTraineeId.set(sub.traineeId, sub);
      }
    }

    return trainees
      .map((trainee) => {
        const lastTrainingDate =
          lastTrainingByTraineeId.get(trainee.id) ?? null;
        const activeSubscription =
          activeSubscriptionByTraineeId.get(trainee.id) ?? null;

        return {
          name: trainee.name,
          nickname: trainee.nickname,
          lastTrainingDate: lastTrainingDate?.toISOString() ?? null,
          activeSubscription: activeSubscription
            ? this.toSubscriptionReport(activeSubscription, now)
            : null,
          lastTrainingAtSort:
            lastTrainingDate?.getTime() ?? Number.NEGATIVE_INFINITY,
        };
      })
      .filter(
        (item) =>
          item.lastTrainingDate === null ||
          new Date(item.lastTrainingDate) < thresholdDate,
      )
      .sort((a, b) => b.lastTrainingAtSort - a.lastTrainingAtSort)
      .map((item) => ({
        name: item.name,
        nickname: item.nickname,
        lastTrainingDate: item.lastTrainingDate,
        activeSubscription: item.activeSubscription,
      }));
  }

  async listTraineesWithoutActiveSubscription() {
    const now = new Date();

    const [trainees, lastTrainingRaw, subscriptions] = await Promise.all([
      this.traineeRepo.find({
        where: { isActive: true },
        order: { name: 'ASC', nickname: 'ASC' },
      }),
      this.attRepo
        .createQueryBuilder('a')
        .select('a.traineeId', 'traineeId')
        .addSelect('MAX(a.trainedAt)', 'lastTrainedAt')
        .groupBy('a.traineeId')
        .getRawMany<{ traineeId: string; lastTrainedAt: string | null }>(),
      this.subRepo
        .createQueryBuilder('s')
        .leftJoinAndSelect('s.plan', 'plan')
        .orderBy('s.startsAt', 'DESC')
        .addOrderBy('s.createdAt', 'DESC')
        .getMany(),
    ]);

    const lastTrainingByTraineeId = new Map<string, Date | null>(
      lastTrainingRaw.map((item) => [
        item.traineeId,
        item.lastTrainedAt ? new Date(item.lastTrainedAt) : null,
      ]),
    );

    const latestSubscriptionByTraineeId = new Map<string, SubscriptionEntity>();
    const hasActiveSubscriptionByTraineeId = new Map<string, boolean>();

    for (const sub of subscriptions) {
      if (!latestSubscriptionByTraineeId.has(sub.traineeId)) {
        latestSubscriptionByTraineeId.set(sub.traineeId, sub);
      }

      const isActiveNow =
        sub.status === SubscriptionStatus.ACTIVE &&
        ((sub.type === PlanType.PUNCH &&
          sub.remainingCredits !== null &&
          sub.remainingCredits > 0) ||
          (sub.type === PlanType.TIME &&
            sub.endsAt !== null &&
            sub.endsAt > now));

      if (isActiveNow) {
        hasActiveSubscriptionByTraineeId.set(sub.traineeId, true);
      }
    }

    return trainees
      .filter((trainee) => !hasActiveSubscriptionByTraineeId.get(trainee.id))
      .map((trainee) => {
        const lastTrainingDate =
          lastTrainingByTraineeId.get(trainee.id) ?? null;
        const latestSubscription =
          latestSubscriptionByTraineeId.get(trainee.id) ?? null;

        return {
          name: trainee.name,
          nickname: trainee.nickname,
          lastTrainingDate: lastTrainingDate?.toISOString() ?? null,
          lastActiveSubscription: latestSubscription
            ? this.toSubscriptionReport(latestSubscription, now)
            : null,
          lastTrainingAtSort:
            lastTrainingDate?.getTime() ?? Number.NEGATIVE_INFINITY,
        };
      })
      .sort((a, b) => b.lastTrainingAtSort - a.lastTrainingAtSort)
      .map((item) => ({
        name: item.name,
        nickname: item.nickname,
        lastTrainingDate: item.lastTrainingDate,
        lastActiveSubscription: item.lastActiveSubscription,
      }));
  }

  private toSubscriptionReport(subscription: SubscriptionEntity, now: Date) {
    return {
      planName: subscription.plan?.title ?? null,
      type: subscription.type,
      startDate: subscription.startsAt?.toISOString() ?? null,
      endDate: subscription.endsAt?.toISOString() ?? null,
      remainingTrainings:
        subscription.type === PlanType.PUNCH
          ? (subscription.remainingCredits ?? 0)
          : null,
      remainingDays:
        subscription.type === PlanType.TIME && subscription.endsAt
          ? Math.max(
              0,
              Math.ceil(
                (subscription.endsAt.getTime() - now.getTime()) /
                  (24 * 60 * 60 * 1000),
              ),
            )
          : null,
    };
  }

  private async listSessionView(query: AttendanceSessionsQueryDto) {
    type AttendancePriceInfo = {
      priceCents: number;
      calculation: 'UNPAID' | 'PUNCH_CREDIT' | 'TIME_PRORATA' | 'UNALLOCATED';
      subscriptionType: PlanType | null;
      isFinal: boolean;
    };

    type SessionView = {
      sessionKey: string;
      date: string;
      start: string;
      end: string;
      trainingTimeId: string | null;
      trainerId: string;
      locationId: string;
      attendance: Array<{
        id: string;
        trainedAt: string;
        paymentStatus: AttendancePaymentStatus;
        traineeId: string;
        subscriptionId: string | null;
        gymSubscriptionId: string | null;
        price: AttendancePriceInfo;
      }>;
      totals: { count: number; paid: number; unpaid: number };
    };

    const { from, to } = getLocalDateTimeInterval(query);
    const trainingTimes = await this.trainingTimeRepo.find({
      order: { startTime: 'ASC' },
    });
    const trainingTimeIntervals = trainingTimes.map((item) => ({
      id: item.id,
      startMinutes: this.toMinutes(item.startTime),
      endMinutes: this.toMinutes(item.endTime),
    }));

    const qb = this.attRepo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.trainee', 'trn')
      .leftJoinAndSelect('a.trainer', 't')
      .leftJoinAndSelect('a.location', 'loc')
      .leftJoinAndSelect('a.subscription', 'sub')
      .leftJoinAndSelect('a.gymSubscription', 'gsub')
      .where('a.trainedAt >= :from AND a.trainedAt < :to', { from, to });

    if (query.trainerId) {
      qb.andWhere('a.trainerId = :trainerId', { trainerId: query.trainerId });
    }

    qb.orderBy('a.trainedAt', 'ASC').addOrderBy('a.createdAt', 'ASC');

    const items = await qb.getMany();
    const priceInfoByAttendanceId =
      await this.resolvePriceInfoForAttendances(items);
    const sessions: Record<string, SessionView> = {};
    const trainees = new Map<string, any>();
    const trainers = new Map<string, any>();
    const locations = new Map<string, any>();
    const gymSubscriptions = new Map<string, any>();

    for (const a of items) {
      const dt = a.trainedAt;
      const minutesFromMidnight = dt.getHours() * 60 + dt.getMinutes();
      const trainingTime = trainingTimeIntervals.find(
        (item) =>
          minutesFromMidnight >= item.startMinutes &&
          minutesFromMidnight < item.endMinutes,
      );

      const sessionStart = trainingTime
        ? new Date(
            dt.getFullYear(),
            dt.getMonth(),
            dt.getDate(),
            Math.floor(trainingTime.startMinutes / 60),
            trainingTime.startMinutes % 60,
            0,
            0,
          )
        : new Date(
            dt.getFullYear(),
            dt.getMonth(),
            dt.getDate(),
            dt.getHours(),
            dt.getMinutes(),
            0,
            0,
          );

      const sessionEnd = trainingTime
        ? new Date(
            dt.getFullYear(),
            dt.getMonth(),
            dt.getDate(),
            Math.floor(trainingTime.endMinutes / 60),
            trainingTime.endMinutes % 60,
            0,
            0,
          )
        : new Date(sessionStart.getTime() + 60 * 60 * 1000);

      const day = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const key = trainingTime
        ? `${day}|slot:${trainingTime.id}|${a.trainerId}|${a.locationId}`
        : `${day}|custom:${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}|${a.trainerId}|${a.locationId}`;

      if (!sessions[key]) {
        sessions[key] = {
          sessionKey: key,
          date: day,
          start: sessionStart.toISOString(),
          end: sessionEnd.toISOString(),
          trainingTimeId: trainingTime?.id ?? null,
          trainerId: a.trainerId,
          locationId: a.locationId,
          attendance: [],
          totals: { count: 0, paid: 0, unpaid: 0 },
        };
      }

      trainees.set(a.trainee.id, {
        id: a.trainee.id,
        name: a.trainee.name,
        nickname: a.trainee.nickname,
      });

      trainers.set(a.trainer.id, {
        id: a.trainer.id,
        name: a.trainer.name,
        nickname: a.trainer.nickname,
      });

      if (a.location) {
        locations.set(a.location.id, {
          id: a.location.id,
          name: a.location.name,
        });
      }

      if (a.gymSubscription) {
        gymSubscriptions.set(a.gymSubscription.id, {
          id: a.gymSubscription.id,
          name: a.gymSubscription.name,
        });
      }

      sessions[key].attendance.push({
        id: a.id,
        trainedAt: a.trainedAt.toISOString(),
        paymentStatus: a.paymentStatus,
        traineeId: a.traineeId,
        subscriptionId: a.subscriptionId,
        gymSubscriptionId: a.gymSubscriptionId,
        price: priceInfoByAttendanceId.get(a.id)!,
      });

      sessions[key].totals.count += 1;
      if (a.paymentStatus === AttendancePaymentStatus.UNPAID) {
        sessions[key].totals.unpaid += 1;
      } else {
        sessions[key].totals.paid += 1;
      }
    }

    return {
      filters: {
        startDate: query.startDate,
        endDate: query.endDate,
        startTime: query.startTime ?? '00:00',
        endTime: query.endTime ?? '23:59',
        trainerId: query.trainerId ?? null,
      },
      sessions: Object.values(sessions),
      entities: {
        trainees: Array.from(trainees.values()),
        trainers: Array.from(trainers.values()),
        locations: Array.from(locations.values()),
        gymSubscriptions: Array.from(gymSubscriptions.values()),
      },
    };
  }

  private toMinutes(value: string): number {
    const [hours, minutes] = value.split(':').map((v) => Number(v));
    return hours * 60 + minutes;
  }

  private async resolvePriceInfoForAttendances(
    attendances: AttendanceEntity[],
  ): Promise<
    Map<
      string,
      {
        priceCents: number;
        calculation: 'UNPAID' | 'PUNCH_CREDIT' | 'TIME_PRORATA' | 'UNALLOCATED';
        subscriptionType: PlanType | null;
        isFinal: boolean;
      }
    >
  > {
    const now = new Date();
    const priceInfoByAttendanceId = new Map<
      string,
      {
        priceCents: number;
        calculation: 'UNPAID' | 'PUNCH_CREDIT' | 'TIME_PRORATA' | 'UNALLOCATED';
        subscriptionType: PlanType | null;
        isFinal: boolean;
      }
    >();

    for (const attendance of attendances) {
      if (
        attendance.paymentStatus === AttendancePaymentStatus.UNPAID ||
        !attendance.subscriptionId ||
        !attendance.subscription
      ) {
        priceInfoByAttendanceId.set(attendance.id, {
          priceCents: 0,
          calculation: 'UNPAID',
          subscriptionType: null,
          isFinal: true,
        });
      }
    }

    const subscriptionIds = Array.from(
      new Set(
        attendances
          .filter(
            (a) =>
              a.paymentStatus === AttendancePaymentStatus.PAID &&
              a.subscriptionId &&
              a.subscription,
          )
          .map((a) => a.subscriptionId!),
      ),
    );

    if (subscriptionIds.length === 0) {
      return priceInfoByAttendanceId;
    }

    const paidAttendancesBySubscription = new Map<string, AttendanceEntity[]>();
    const paidAttendances = await this.attRepo
      .createQueryBuilder('a')
      .select(['a.id', 'a.subscriptionId', 'a.trainedAt'])
      .where('a.subscriptionId IN (:...subscriptionIds)', { subscriptionIds })
      .andWhere('a.paymentStatus = :paymentStatus', {
        paymentStatus: AttendancePaymentStatus.PAID,
      })
      .orderBy('a.trainedAt', 'ASC')
      .addOrderBy('a.id', 'ASC')
      .getMany();

    for (const attendance of paidAttendances) {
      const subscriptionId = attendance.subscriptionId;
      if (!subscriptionId) continue;

      const groupedAttendances =
        paidAttendancesBySubscription.get(subscriptionId) ?? [];
      groupedAttendances.push(attendance);
      paidAttendancesBySubscription.set(subscriptionId, groupedAttendances);
    }

    const subscriptionsById = new Map<string, SubscriptionEntity>();
    for (const attendance of attendances) {
      if (attendance.subscriptionId && attendance.subscription) {
        subscriptionsById.set(
          attendance.subscriptionId,
          attendance.subscription,
        );
      }
    }

    for (const subscriptionId of subscriptionIds) {
      const subscription = subscriptionsById.get(subscriptionId);
      if (!subscription) continue;

      const paidItems = paidAttendancesBySubscription.get(subscriptionId) ?? [];

      if (subscription.type === PlanType.PUNCH) {
        const credits = subscription.initialCredits ?? 0;
        if (credits > 0) {
          const split = splitCents(subscription.paidCents, credits);
          const limit = Math.min(paidItems.length, split.length);

          for (let i = 0; i < limit; i++) {
            priceInfoByAttendanceId.set(paidItems[i].id, {
              priceCents: split[i],
              calculation: 'PUNCH_CREDIT',
              subscriptionType: PlanType.PUNCH,
              isFinal: true,
            });
          }
        }
      }

      if (subscription.type === PlanType.TIME) {
        if (paidItems.length > 0) {
          const split = splitCents(subscription.paidCents, paidItems.length);
          const isFinal =
            !!subscription.endsAt &&
            subscription.endsAt.getTime() <= now.getTime();

          for (let i = 0; i < paidItems.length; i++) {
            priceInfoByAttendanceId.set(paidItems[i].id, {
              priceCents: split[i],
              calculation: 'TIME_PRORATA',
              subscriptionType: PlanType.TIME,
              isFinal,
            });
          }
        }
      }
    }

    for (const attendance of attendances) {
      if (priceInfoByAttendanceId.has(attendance.id)) continue;

      priceInfoByAttendanceId.set(attendance.id, {
        priceCents: 0,
        calculation: 'UNALLOCATED',
        subscriptionType: attendance.subscription?.type ?? null,
        isFinal: false,
      });
    }

    return priceInfoByAttendanceId;
  }

  async remove(id: string) {
    const traineeId = await this.dataSource.transaction(async (manager) => {
      const attendanceRepo = manager.getRepository(AttendanceEntity);
      const subscriptionRepo = manager.getRepository(SubscriptionEntity);

      const attendance = await attendanceRepo.findOne({ where: { id } });
      if (!attendance) throw new NotFoundException('Attendance not found');
      await assertAttendanceOpen(manager, attendance.trainedAt);

      let creditRestored = false;

      if (
        attendance.paymentStatus === AttendancePaymentStatus.PAID &&
        attendance.subscriptionId
      ) {
        const lockedSubscription = await subscriptionRepo
          .createQueryBuilder('s')
          .setLock('pessimistic_write')
          .where('s.id = :id', { id: attendance.subscriptionId })
          .getOne();

        if (lockedSubscription?.type === PlanType.PUNCH) {
          const restoredCredits =
            (lockedSubscription.remainingCredits ?? 0) + 1;
          const maxCredits = lockedSubscription.initialCredits;

          lockedSubscription.remainingCredits =
            maxCredits !== null
              ? Math.min(restoredCredits, maxCredits)
              : restoredCredits;

          if (lockedSubscription.remainingCredits > 0) {
            lockedSubscription.status = SubscriptionStatus.ACTIVE;
          }

          await subscriptionRepo.save(lockedSubscription);
          creditRestored = true;
        }
      }

      await attendanceRepo.remove(attendance);
      // Deleted by mistake: its notification goes quietly too.
      await this.notifications.remove(
        manager,
        [NotificationType.ATTENDANCE_REGISTERED],
        id,
      );
      // The class's feed card goes once nobody's attendance is left on it.
      await this.feed.trainingAttendanceRemoved(manager, attendance);

      // The credit given back pays the trainee's oldest unpaid training.
      if (creditRestored) {
        await this.resolver.payUnpaidAttendance(attendance.traineeId, manager);
      }
      return attendance.traineeId;
    });
    // An unclaimed badge it earned goes with it.
    await this.badges.refreshTrainees([traineeId]);
    return { deleted: true };
  }

  private async createOneInTransaction(
    manager: EntityManager,
    traineeId: string,
    trainerId: string,
    trainedAt: Date,
    locationId: string,
  ) {
    const created = await this.saveOneInTransaction(
      manager,
      traineeId,
      trainerId,
      trainedAt,
      locationId,
    );
    await this.notifyRegistered(manager, created.attendance);
    await this.feed.trainingSaved(manager, created.attendance);
    return created;
  }

  /**
   * Tells the trainee their attendance was saved (`ATTENDANCE_REGISTERED`): the training, and what
   * is left afterwards (`attendanceOutcome`, read after the save, in the same transaction).
   */
  private async notifyRegistered(
    manager: EntityManager,
    attendance: AttendanceEntity,
  ): Promise<void> {
    const [trainer, location, subscriptions] = await Promise.all([
      manager
        .getRepository(TrainerProfileEntity)
        .findOneOrFail({ where: { id: attendance.trainerId } }),
      manager
        .getRepository(GymLocationEntity)
        .findOneOrFail({ where: { id: attendance.locationId } }),
      manager.getRepository(SubscriptionEntity).find({
        where: { traineeId: attendance.traineeId },
        relations: { plan: true },
      }),
    ]);
    const outcome = attendanceOutcome(
      attendance.paymentStatus === AttendancePaymentStatus.PAID
        ? attendance.subscriptionId
        : null,
      subscriptions.map((s) => ({
        id: s.id,
        traineeId: s.traineeId,
        type: s.type,
        status: s.status,
        planTitle: s.plan.title,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        remainingCredits: s.remainingCredits,
      })),
      new Date(),
    );
    await this.notifications.notifyTrainee(
      manager,
      attendance.traineeId,
      NotificationType.ATTENDANCE_REGISTERED,
      attendance.id,
      {
        trainedAt: attendance.trainedAt.toISOString(),
        gymName: location.name,
        trainerName: trainer.name,
        ...outcome,
      },
    );
  }

  private async saveOneInTransaction(
    manager: EntityManager,
    traineeId: string,
    trainerId: string,
    trainedAt: Date,
    locationId: string,
  ) {
    // Use manager repos for consistency inside the transaction
    const traineeRepo = manager.getRepository(TraineeProfileEntity);
    const trainerRepo = manager.getRepository(TrainerProfileEntity);
    const locationRepo = manager.getRepository(GymLocationEntity);
    const subRepo = manager.getRepository(SubscriptionEntity);
    const attRepo = manager.getRepository(AttendanceEntity);

    const [trainee, trainer, location] = await Promise.all([
      traineeRepo.findOne({ where: { id: traineeId, isActive: true } }),
      trainerRepo.findOne({ where: { id: trainerId, isActive: true } }),
      locationRepo.findOne({ where: { id: locationId, isActive: true } }),
    ]);

    if (!trainee) throw new BadRequestException('Trainee not found or deleted');
    if (!trainer) throw new BadRequestException('Trainer not found or deleted');
    if (!location) {
      throw new BadRequestException('Location not found or inactive');
    }

    // IMPORTANT: Resolve subscription in a way that is transaction-safe.
    // If your resolver currently uses injected repos directly, add an overload that accepts manager,
    // or implement the resolver logic here.
    const subscription = await this.resolver.resolveForAttendance(
      traineeId,
      trainedAt,
      manager,
    );

    const attendance = attRepo.create({
      traineeId,
      trainerId,
      trainedAt,
      locationId,
      subscriptionId: subscription?.id ?? null,
      gymSubscriptionId: trainee.gymSubscriptionId,
      paymentStatus: subscription
        ? AttendancePaymentStatus.PAID
        : AttendancePaymentStatus.UNPAID,
    });

    const savedAttendance = await attRepo.save(attendance);

    if (subscription && subscription.type === PlanType.PUNCH) {
      // Lock subscription row for safe decrement
      const locked = await subRepo
        .createQueryBuilder('s')
        .setLock('pessimistic_write')
        .where('s.id = :id', { id: subscription.id })
        .getOne();

      if (!locked) throw new BadRequestException('Subscription not found');

      if (!locked.remainingCredits || locked.remainingCredits <= 0) {
        // Edge case (race): revert this attendance to UNPAID
        savedAttendance.subscriptionId = null;
        savedAttendance.paymentStatus = AttendancePaymentStatus.UNPAID;
        await attRepo.save(savedAttendance);

        return {
          attendance: savedAttendance,
          info: { paymentStatus: savedAttendance.paymentStatus },
        };
      }

      locked.remainingCredits -= 1;
      if (locked.remainingCredits === 0)
        locked.status = SubscriptionStatus.EXHAUSTED;
      await subRepo.save(locked);

      return {
        attendance: savedAttendance,
        info: {
          paymentStatus: savedAttendance.paymentStatus,
          subscriptionId: locked.id,
          subscriptionType: locked.type,
          remainingCredits: locked.remainingCredits,
        },
      };
    }

    // TIME-based: no consumption
    return {
      attendance: savedAttendance,
      info: {
        paymentStatus: savedAttendance.paymentStatus,
        subscriptionId: subscription?.id ?? null,
        subscriptionType: subscription?.type ?? null,
      },
    };
  }
}
