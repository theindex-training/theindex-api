import { NotFoundException } from '@nestjs/common';
import { authImports } from '../../test/int/auth-setup';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountAdminService } from '../accounts/account-admin.service';
import { AccountRegistrationService } from '../accounts/account-registration.service';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { PlanType } from '../common/enums/plan-type.enum';
import { SubscriptionStatus } from '../common/enums/subscription-status.enum';
import { SubscriptionEntity } from '../subscriptions/subscription.entity';
import { NotificationType } from './notification-type.enum';
import { NotificationEntity } from './notification.entity';
import { NotificationsService } from './notifications.service';

/**
 * NT-04..NT-10: who gets which notification and when, against the real services (attendance,
 * subscriptions, settlements, accounts) and the test database.
 */
describe('NotificationsService (integration)', () => {
  const fixtures = setupIntegrationSuite({ extraImports: authImports() });

  const notifications = (fx: Fixtures) =>
    fx.moduleRef.get(NotificationsService);
  const rows = (fx: Fixtures, accountId?: string) =>
    fx.ds.getRepository(NotificationEntity).find({
      where: accountId ? { accountId } : {},
      order: { createdAt: 'ASC', type: 'ASC' },
    });

  let seq = 0;
  async function account(
    fx: Fixtures,
    role: AccountRole,
    extra: Partial<AccountEntity> = {},
  ) {
    seq += 1;
    return fx.ds.getRepository(AccountEntity).save({
      email: `user-${seq}@example.com`,
      passwordHash: null,
      role,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      ...extra,
    });
  }

  async function world(fx: Fixtures) {
    const [trainee, coach, gym] = await Promise.all([
      fx.trainee('Ana'),
      fx.trainer('Coach Ivo'),
      fx.location('Lozenets'),
    ]);
    const me = await account(fx, AccountRole.TRAINEE, {
      traineeProfileId: trainee.id,
    });
    return { trainee, coach, gym, me };
  }

  describe('trainees', () => {
    it('NT-04 attendance: the trainee gets the training and what is left', async () => {
      const fx = fixtures();
      const { trainee, coach, gym, me } = await world(fx);
      const plan = await fx.punchPlan(3, 3000);
      await fx.buy(trainee.id, plan.id);

      const { attendance } = await fx.attend(
        trainee.id,
        coach.id,
        gym.id,
        '2026-11-20T16:30:00.000Z',
      );

      const mine = await rows(fx, me.id);
      const registered = mine.find(
        (n) => n.type === NotificationType.ATTENDANCE_REGISTERED,
      );
      expect(registered).toMatchObject({
        subjectId: attendance.id,
        readAt: null,
        params: {
          trainedAt: '2026-11-20T16:30:00.000Z',
          gymName: 'Lozenets',
          trainerName: 'Coach Ivo',
          paymentStatus: 'PAID',
          subscriptionType: PlanType.PUNCH,
          planTitle: 'Punch 3',
          creditsLeft: 2,
          level: 'LOW',
        },
      });
    });

    it('NT-04 an unpaid training says so; a batch tells each trainee once', async () => {
      const fx = fixtures();
      const { trainee, coach, gym, me } = await world(fx);
      const other = await fx.trainee('Boris');
      const otherAccount = await account(fx, AccountRole.TRAINEE, {
        traineeProfileId: other.id,
      });
      const noAccount = await fx.trainee('Vera');

      await fx.attendance.createBatch({
        traineeIds: [trainee.id, other.id, noAccount.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: '2026-11-20T16:30:00.000Z',
      });

      for (const id of [me.id, otherAccount.id]) {
        const mine = await rows(fx, id);
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({
          type: NotificationType.ATTENDANCE_REGISTERED,
          params: { paymentStatus: 'UNPAID', level: 'UNPAID' },
        });
      }
      expect(await rows(fx)).toHaveLength(2);
    });

    it('NT-04 a disabled account gets nothing', async () => {
      const fx = fixtures();
      const { trainee, coach, gym, me } = await world(fx);
      await fx.ds
        .getRepository(AccountEntity)
        .update({ id: me.id }, { status: AccountStatus.DISABLED });

      await fx.attend(trainee.id, coach.id, gym.id, '2026-11-20T16:30:00Z');
      expect(await rows(fx)).toHaveLength(0);
    });

    it('NT-05 deleting an attendance deletes its notification quietly', async () => {
      const fx = fixtures();
      const { trainee, coach, gym, me } = await world(fx);
      const { attendance } = await fx.attend(
        trainee.id,
        coach.id,
        gym.id,
        '2026-11-20T16:30:00Z',
      );
      const kept = await fx.attend(
        trainee.id,
        coach.id,
        gym.id,
        '2026-11-21T16:30:00Z',
      );

      await fx.attendance.remove(attendance.id);

      const mine = await rows(fx, me.id);
      expect(mine.map((n) => n.subjectId)).toEqual([kept.attendance.id]);
    });

    it('NT-06 selling a subscription tells the trainee, with the trainings it paid', async () => {
      const fx = fixtures();
      const { trainee, coach, gym, me } = await world(fx);
      await fx.attend(trainee.id, coach.id, gym.id, '2026-11-20T16:30:00Z');
      const plan = await fx.punchPlan(8, 8000);

      const sold = await fx.buy(trainee.id, plan.id, {
        startsAt: '2026-11-21T08:00:00.000Z',
      });

      const notification = (await rows(fx, me.id)).find(
        (n) => n.type === NotificationType.SUBSCRIPTION_SOLD,
      );
      expect(notification).toMatchObject({
        subjectId: sold.id,
        params: {
          planTitle: 'Punch 8',
          subscriptionType: PlanType.PUNCH,
          startsAt: '2026-11-21T08:00:00.000Z',
          endsAt: null,
          credits: 8,
          creditsLeft: 7,
          paidTrainings: 1,
        },
      });
    });

    it('NT-06 deleting the subscription (sold by mistake) deletes what it told', async () => {
      const fx = fixtures();
      const { trainee, me } = await world(fx);
      const plan = await fx.punchPlan(8, 0);
      const sold = await fx.buy(trainee.id, plan.id);
      expect(await rows(fx, me.id)).toHaveLength(1);

      await fx.subscriptions.remove(sold.id);
      expect(await rows(fx, me.id)).toHaveLength(0);
    });

    it('NT-07 daily job: a month pass ending in 7 days, once; nothing when another follows', async () => {
      const fx = fixtures();
      const { trainee, me } = await world(fx);
      const plan = await fx.monthPlan(1, 0, { title: 'Month' });
      // Oct 17 → Nov 17 00:00 Sofia: the last day is Nov 16.
      const pass = await fx.insertSubscription({
        traineeId: trainee.id,
        planId: plan.id,
        type: PlanType.TIME,
        startsAt: new Date('2026-10-16T21:00:00Z'),
        endsAt: new Date('2026-11-16T22:00:00Z'),
      });
      const other = await fx.trainee('Boris');
      const otherAccount = await account(fx, AccountRole.TRAINEE, {
        traineeProfileId: other.id,
      });
      for (const [startsAt, endsAt] of [
        ['2026-10-16T21:00:00Z', '2026-11-16T22:00:00Z'],
        ['2026-11-16T22:00:00Z', '2026-12-16T22:00:00Z'],
      ]) {
        await fx.insertSubscription({
          traineeId: other.id,
          planId: plan.id,
          type: PlanType.TIME,
          startsAt: new Date(startsAt),
          endsAt: new Date(endsAt),
        });
      }

      const nov9 = new Date('2026-11-09T06:00:00Z'); // 08:00 Sofia
      await notifications(fx).runDaily(nov9);
      await notifications(fx).runDaily(new Date('2026-11-10T06:00:00Z'));

      const mine = await rows(fx, me.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        type: NotificationType.SUBSCRIPTION_ENDING,
        subjectId: pass.id,
        params: { planTitle: 'Month', endsAt: '2026-11-16T22:00:00.000Z' },
      });
      expect(await rows(fx, otherAccount.id)).toHaveLength(0);

      // The last day, then the day after it ended.
      await notifications(fx).runDaily(new Date('2026-11-16T06:00:00Z'));
      await fx.ds
        .getRepository(SubscriptionEntity)
        .update({ id: pass.id }, { status: SubscriptionStatus.EXHAUSTED });
      await notifications(fx).runDaily(new Date('2026-11-17T06:00:00Z'));
      expect((await rows(fx, me.id)).map((n) => n.type)).toEqual([
        NotificationType.SUBSCRIPTION_ENDING,
        NotificationType.SUBSCRIPTION_LAST_DAY,
        NotificationType.SUBSCRIPTION_ENDED,
      ]);
    });
  });

  describe('admins', () => {
    it('NT-08 a new report notifies every active admin; finalizing it reads it for all', async () => {
      const fx = fixtures();
      const [a, b] = [
        await account(fx, AccountRole.ADMIN),
        await account(fx, AccountRole.ADMIN),
      ];
      await account(fx, AccountRole.ADMIN, { status: AccountStatus.DISABLED });
      await account(fx, AccountRole.TRAINER);
      freezeTime('2026-11-16T05:00:00Z'); // Nov 16 07:00 Sofia

      const [report] = await fx.settlements.createDueReports();

      const all = await rows(fx);
      expect(all.map((n) => n.accountId).sort()).toEqual([a.id, b.id].sort());
      expect(all[0]).toMatchObject({
        type: NotificationType.SETTLEMENT_READY,
        subjectId: report.id,
        params: { periodStart: '2026-11-01', periodEnd: '2026-11-15' },
        readAt: null,
      });

      await fx.settlements.finalize(report.id);
      for (const n of await rows(fx)) expect(n.readAt).not.toBeNull();
    });

    it('NT-09 a registration notifies the admins; connecting it reads it for all', async () => {
      const fx = fixtures();
      const admin = await account(fx, AccountRole.ADMIN);

      const registered = await fx.moduleRef
        .get(AccountRegistrationService)
        .register({
          email: 'ivan@example.com',
          password: 'my-own-pass-1',
          confirmPassword: 'my-own-pass-1',
          name: 'Ivan Petrov',
          phone: '0888 123 456',
          acceptTerms: true,
        });

      const [waiting] = await rows(fx, admin.id);
      expect(waiting).toMatchObject({
        type: NotificationType.ACCOUNT_WAITING,
        subjectId: registered.id,
        params: { name: 'Ivan Petrov', email: 'ivan@example.com' },
        readAt: null,
      });

      await fx.moduleRef
        .get(AccountAdminService)
        .link(registered.id, { profileType: 'trainee', name: 'Ivan Petrov' });
      expect((await rows(fx, admin.id))[0].readAt).not.toBeNull();
    });

    it('NT-09 deleting the waiting account deletes its notification', async () => {
      const fx = fixtures();
      const admin = await account(fx, AccountRole.ADMIN);
      const registered = await fx.moduleRef
        .get(AccountRegistrationService)
        .register({
          email: 'ivan@example.com',
          password: 'my-own-pass-1',
          confirmPassword: 'my-own-pass-1',
          name: 'Ivan Petrov',
          phone: '0888 123 456',
          acceptTerms: true,
        });

      await fx.moduleRef
        .get(AccountAdminService)
        .deletePermanently(registered.id);
      expect(await rows(fx, admin.id)).toHaveLength(0);
    });

    it('NT-10 the daily job backfills pending items once, also for admins added later', async () => {
      const fx = fixtures();
      const first = await account(fx, AccountRole.ADMIN);
      const waiting = await account(fx, AccountRole.TRAINEE, {
        registration: {
          name: 'Ivan',
          phone: '0888123456',
          gymSubscriptionId: null,
          preferredGymId: null,
          instagram: null,
          facebook: null,
          tiktok: null,
        },
      });
      const over = await fx.report('2026-11-01', '2026-11-15');
      await fx.report('2026-11-16', '2026-11-30'); // not over on Nov 20
      const now = new Date('2026-11-20T06:00:00Z');

      expect(await notifications(fx).runDaily(now)).toEqual({
        created: 2,
        deleted: 0,
      });
      expect((await rows(fx, first.id)).map((n) => n.subjectId).sort()).toEqual(
        [over.id, waiting.id].sort(),
      );

      await notifications(fx).markAllRead(first.id);
      const second = await account(fx, AccountRole.ADMIN);
      expect(await notifications(fx).runDaily(now)).toEqual({
        created: 2,
        deleted: 0,
      });
      expect(await rows(fx, second.id)).toHaveLength(2);
      // The first admin's read ones are not repeated.
      expect(await notifications(fx).unreadCount(first.id)).toEqual({
        unread: 0,
      });
    });

    it('NT-10 the daily job deletes notifications older than 6 months', async () => {
      const fx = fixtures();
      const admin = await account(fx, AccountRole.ADMIN);
      const repo = fx.ds.getRepository(NotificationEntity);
      const old = await repo.save({
        accountId: admin.id,
        type: NotificationType.ACCOUNT_WAITING,
        subjectId: admin.id,
        params: {},
      });
      await repo.update(
        { id: old.id },
        { createdAt: new Date('2026-05-19T00:00:00Z') },
      );
      const recent = await repo.save({
        accountId: admin.id,
        type: NotificationType.SETTLEMENT_READY,
        subjectId: admin.id,
        params: {},
      });
      await repo.update(
        { id: recent.id },
        { createdAt: new Date('2026-05-21T00:00:00Z') },
      );

      const result = await notifications(fx).runDaily(
        new Date('2026-11-20T06:00:00Z'),
      );
      expect(result.deleted).toBe(1);
      expect((await rows(fx)).map((n) => n.id)).toEqual([recent.id]);
    });
  });

  describe('reading', () => {
    it('NT-11 list newest first with the unread count; read one, then all; only your own', async () => {
      const fx = fixtures();
      const { trainee, coach, gym, me } = await world(fx);
      const stranger = await account(fx, AccountRole.ADMIN);
      for (const day of ['20', '21', '22']) {
        await fx.attend(
          trainee.id,
          coach.id,
          gym.id,
          `2026-11-${day}T16:30:00Z`,
        );
      }
      // Rows inserted by separate transactions get the DB clock: make the order explicit.
      const repo = fx.ds.getRepository(NotificationEntity);
      const all = await rows(fx, me.id);
      for (const n of all) {
        await repo.update(
          { id: n.id },
          { createdAt: new Date(n.params.trainedAt as string) },
        );
      }

      const page = await notifications(fx).list(me.id, 0, 2);
      expect(page).toMatchObject({ total: 3, unread: 3, limit: 2, offset: 0 });
      expect(page.rows.map((r) => r.params.trainedAt)).toEqual([
        '2026-11-22T16:30:00.000Z',
        '2026-11-21T16:30:00.000Z',
      ]);
      const rest = await notifications(fx).list(me.id, 2, 2);
      expect(rest.rows.map((r) => r.params.trainedAt)).toEqual([
        '2026-11-20T16:30:00.000Z',
      ]);

      const read = await notifications(fx).markRead(me.id, page.rows[0].id);
      expect(read.readAt).not.toBeNull();
      expect(await notifications(fx).unreadCount(me.id)).toEqual({ unread: 2 });

      const error = await rejectionOf(
        notifications(fx).markRead(stranger.id, page.rows[1].id),
      );
      expect(error).toBeInstanceOf(NotFoundException);

      expect(await notifications(fx).markAllRead(me.id)).toEqual({
        updated: 2,
      });
      expect(await notifications(fx).unreadCount(me.id)).toEqual({ unread: 0 });
    });
  });
});
