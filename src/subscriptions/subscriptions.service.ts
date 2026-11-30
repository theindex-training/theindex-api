import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AttendanceEntity } from '../attendance/attendance.entity';
import { AttendancePaymentStatus } from '../common/enums/attendance-payment-status.enum';
import { PlanType } from '../common/enums/plan-type.enum';
import { SubscriptionStatus } from '../common/enums/subscription-status.enum';
import { CashRegisterService } from '../cash-register/cash-register.service';
import { PlanEntity } from '../plans/plan.entity';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { CreateSubscriptionDto } from './dto/create-subscription.dto';
import { SubscriptionResolverService } from './subscription-resolver.service';
import { saleCoverage } from './sale-coverage';
import { SubscriptionEntity } from './subscription.entity';
import { timePassEndsAt } from './time-pass-end';
import {
  NotificationType,
  SUBSCRIPTION_NOTIFICATION_TYPES,
} from '../notifications/notification-type.enum';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(SubscriptionEntity)
    private readonly subRepo: Repository<SubscriptionEntity>,
    @InjectRepository(PlanEntity)
    private readonly planRepo: Repository<PlanEntity>,
    @InjectRepository(TraineeProfileEntity)
    private readonly traineeRepo: Repository<TraineeProfileEntity>,
    @InjectRepository(AttendanceEntity)
    private readonly attRepo: Repository<AttendanceEntity>,
    private readonly cashRegisterService: CashRegisterService,
    private readonly resolver: SubscriptionResolverService,
    private readonly notifications: NotificationsService,
  ) {}

  async createForTrainee(traineeId: string, dto: CreateSubscriptionDto) {
    return this.dataSource.transaction(async (manager) => {
      const terms = await this.saleTerms(manager, traineeId, dto);
      const subscriptionRepo = manager.getRepository(SubscriptionEntity);

      const subscription = subscriptionRepo.create({
        traineeId,
        planId: terms.plan.id,
        type: terms.type,
        paidCents: terms.paidCents,
        startsAt: terms.startsAt,
        status: SubscriptionStatus.ACTIVE,
        endsAt: terms.endsAt,
        initialCredits: terms.credits,
        remainingCredits: terms.credits,
      });

      const saved = await subscriptionRepo.save(subscription);

      await this.cashRegisterService.registerSubscriptionPayment(
        manager,
        saved.id,
        terms.paidCents,
      );

      // Pays the trainee's unpaid trainings it covers, as its preview showed.
      const paidTrainings = await this.reconcileUnpaidAttendance(
        manager,
        traineeId,
        saved,
      );

      // Reload (credits might have changed)
      const sold = await subscriptionRepo.findOneOrFail({
        where: { id: saved.id },
      });
      await this.notifications.notifyTrainee(
        manager,
        traineeId,
        NotificationType.SUBSCRIPTION_SOLD,
        sold.id,
        {
          planTitle: terms.plan.title,
          subscriptionType: sold.type,
          startsAt: sold.startsAt.toISOString(),
          endsAt: sold.endsAt ? sold.endsAt.toISOString() : null,
          credits: sold.initialCredits,
          creditsLeft: sold.remainingCredits,
          paidTrainings,
        },
      );
      return sold;
    });
  }

  /**
   * What selling this subscription would do, saving nothing (`POST
   * /trainees/:traineeId/subscriptions/preview`, the body of the sale): its terms, and which of the
   * trainee's unpaid trainings it would pay (`covered`) and which would stay unpaid (`uncovered`,
   * with why), oldest first, by `saleCoverage`. Fails like the sale does.
   */
  async previewForTrainee(traineeId: string, dto: CreateSubscriptionDto) {
    const manager = this.dataSource.manager;
    const terms = await this.saleTerms(manager, traineeId, dto);
    const unpaid = await manager.getRepository(AttendanceEntity).find({
      where: { traineeId, paymentStatus: AttendancePaymentStatus.UNPAID },
      relations: { trainer: true, location: true },
      order: { trainedAt: 'ASC', createdAt: 'ASC' },
    });
    const coverage = saleCoverage(terms, unpaid);

    const view = (a: AttendanceEntity) => ({
      id: a.id,
      trainedAt: a.trainedAt,
      trainer: { id: a.trainer.id, name: a.trainer.name },
      location: a.location
        ? { id: a.location.id, name: a.location.name }
        : null,
    });

    return {
      plan: { id: terms.plan.id, title: terms.plan.title, type: terms.type },
      type: terms.type,
      startsAt: terms.startsAt,
      endsAt: terms.endsAt,
      paidCents: terms.paidCents,
      initialCredits: terms.credits,
      creditsLeftAfter: coverage.creditsLeft,
      covered: coverage.covered.map(view),
      uncovered: coverage.uncovered.map((u) => ({
        ...view(u.training),
        reason: u.reason,
      })),
    };
  }

  /** Checks a sale (active trainee, active plan that can be sold) and works out its terms. */
  private async saleTerms(
    manager: EntityManager,
    traineeId: string,
    dto: CreateSubscriptionDto,
  ) {
    const trainee = await manager.getRepository(TraineeProfileEntity).findOne({
      where: { id: traineeId, isActive: true },
    });
    if (!trainee)
      throw new BadRequestException('Trainee not found or inactive');

    const plan = await manager.getRepository(PlanEntity).findOne({
      where: { id: dto.planId, isActive: true },
    });
    if (!plan) throw new BadRequestException('Plan not found or inactive');

    if (plan.type === PlanType.PUNCH && (!plan.credits || plan.credits <= 0)) {
      throw new BadRequestException('Punch plan must have credits');
    }
    if (
      plan.type === PlanType.TIME &&
      !(plan.durationDays && plan.durationDays > 0) &&
      !(plan.durationMonths && plan.durationMonths > 0)
    ) {
      throw new BadRequestException(
        'Time plan must have durationDays or durationMonths',
      );
    }

    const startsAt = dto.startsAt ? new Date(dto.startsAt) : new Date();
    return {
      plan,
      type: plan.type,
      startsAt,
      endsAt:
        plan.type === PlanType.TIME ? timePassEndsAt(startsAt, plan) : null,
      credits: plan.type === PlanType.PUNCH ? plan.credits! : null,
      paidCents: dto.paidCents ?? plan.priceCents,
    };
  }

  async exhaustPastEndTimeSubscriptions(): Promise<number> {
    const now = new Date();

    const result = await this.subRepo
      .createQueryBuilder()
      .update(SubscriptionEntity)
      .set({ status: SubscriptionStatus.EXHAUSTED })
      .where('type = :type', { type: PlanType.TIME })
      .andWhere('status = :status', { status: SubscriptionStatus.ACTIVE })
      .andWhere('endsAt IS NOT NULL')
      .andWhere('endsAt < :now', { now })
      .execute();

    return result.affected ?? 0;
  }
  async listForTrainee(traineeId: string) {
    return this.subRepo.find({
      where: { traineeId },
      order: { startsAt: 'DESC', createdAt: 'DESC' },
    });
  }

  async remove(id: string) {
    return this.dataSource.transaction(async (manager) => {
      const subscriptionRepo = manager.getRepository(SubscriptionEntity);
      const attendanceRepo = manager.getRepository(AttendanceEntity);

      // Locked, so a second delete of it waits and then finds it gone (404).
      const subscription = await subscriptionRepo
        .createQueryBuilder('s')
        .setLock('pessimistic_write')
        .where('s.id = :id', { id })
        .getOne();
      if (!subscription) throw new NotFoundException('Subscription not found');

      // A subscription is deleted when it was sold by mistake: its sale leaves the cash register
      // again (409, changing nothing, when the register holds less).
      const plan = await manager
        .getRepository(PlanEntity)
        .findOneOrFail({ where: { id: subscription.planId } });
      await this.cashRegisterService.reverseSubscriptionPayment(
        manager,
        subscription.id,
        {
          traineeId: subscription.traineeId,
          planTitle: plan.title,
          subscriptionType: subscription.type,
          purchasedAt: subscription.createdAt.toISOString(),
        },
      );

      const freed = await attendanceRepo
        .createQueryBuilder()
        .update(AttendanceEntity)
        .set({
          paymentStatus: AttendancePaymentStatus.UNPAID,
          subscriptionId: null,
        })
        .where('subscriptionId = :subscriptionId', { subscriptionId: id })
        .andWhere('paymentStatus = :paymentStatus', {
          paymentStatus: AttendancePaymentStatus.PAID,
        })
        .execute();

      await subscriptionRepo.remove(subscription);
      // Sold by mistake: what it told the trainee goes quietly too.
      await this.notifications.remove(
        manager,
        SUBSCRIPTION_NOTIFICATION_TYPES,
        id,
      );

      // The freed trainings go to the trainee's other subscriptions, as they
      // would have when recorded (e.g. a card bought before this one was
      // deleted).
      if (freed.affected) {
        await this.resolver.payUnpaidAttendance(
          subscription.traineeId,
          manager,
        );
      }
      return { deleted: true };
    });
  }

  /**
   * Pays the trainee's unpaid trainings that a new subscription covers (`saleCoverage`: a PUNCH card
   * the oldest up to its credits, a TIME pass those inside its period). The unpaid rows are locked,
   * so a training recorded or paid meanwhile is never paid twice.
   */
  private async reconcileUnpaidAttendance(
    manager: EntityManager,
    traineeId: string,
    subscription: SubscriptionEntity,
  ): Promise<number> {
    const attendanceRepo = manager.getRepository(AttendanceEntity);
    const subscriptionRepo = manager.getRepository(SubscriptionEntity);

    const unpaid = await attendanceRepo
      .createQueryBuilder('a')
      .setLock('pessimistic_write')
      .where('a.traineeId = :traineeId', { traineeId })
      .andWhere('a.paymentStatus = :unpaid', {
        unpaid: AttendancePaymentStatus.UNPAID,
      })
      .orderBy('a.trainedAt', 'ASC')
      .addOrderBy('a.createdAt', 'ASC')
      .getMany();
    if (unpaid.length === 0) return 0;

    const { covered, creditsLeft } = saleCoverage(
      {
        type: subscription.type,
        startsAt: subscription.startsAt,
        endsAt: subscription.endsAt,
        credits: subscription.remainingCredits,
      },
      unpaid,
    );
    if (covered.length === 0) return 0;

    await attendanceRepo
      .createQueryBuilder()
      .update(AttendanceEntity)
      .set({
        paymentStatus: AttendancePaymentStatus.PAID,
        subscriptionId: subscription.id,
      })
      .whereInIds(covered.map((a) => a.id))
      .execute();

    if (subscription.type === PlanType.PUNCH) {
      subscription.remainingCredits = creditsLeft;
      if (creditsLeft === 0) subscription.status = SubscriptionStatus.EXHAUSTED;
      await subscriptionRepo.save(subscription);
    }
    return covered.length;
  }
}
