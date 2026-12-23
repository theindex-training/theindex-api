import { ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DeepPartial } from 'typeorm';
import { authImports } from '../../test/int/auth-setup';
import { rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationEntity } from '../notifications/notification.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { FeedbackCategory, FeedbackStatus } from './feedback-enums';
import { FeedbackModule } from './feedback.module';
import { FeedbackService } from './feedback.service';

/** FB-01..08: feedback to the admins, what the admins do with it and who is told. */
describe('FeedbackService (integration)', () => {
  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), FeedbackModule],
  });

  const service = () => fixtures().moduleRef.get(FeedbackService);

  const account = (
    role: AccountRole,
    email: string,
    extra: DeepPartial<AccountEntity> = {},
  ) =>
    fixtures()
      .ds.getRepository(AccountEntity)
      .save({ email, role, status: AccountStatus.ACTIVE, ...extra });

  const admin = (email = 'admin@example.com') =>
    account(AccountRole.ADMIN, email);

  async function ana() {
    const profile = await fixtures().trainee('Ana Ivanova', {
      nickname: 'Annie',
    });
    return account(AccountRole.TRAINEE, 'ana@example.com', {
      traineeProfileId: profile.id,
    });
  }

  const send = (
    accountId: string,
    message = 'The timer is broken',
    category = FeedbackCategory.DEFECT,
  ) => service().create(accountId, { category, message });

  const notifications = (type: NotificationType, accountId?: string) =>
    fixtures()
      .ds.getRepository(NotificationEntity)
      .find({ where: { type, ...(accountId ? { accountId } : {}) } });

  it('FB-01: keeps what was sent as new and tells every active admin', async () => {
    const [first, second] = [await admin(), await admin('second@example.com')];
    await account(AccountRole.ADMIN, 'left@example.com', {
      status: AccountStatus.DISABLED,
    });
    const sender = await ana();

    const sent = await send(sender.id, 'The timer\nis broken');
    expect(sent).toEqual({
      id: expect.any(String) as string,
      category: 'DEFECT',
      message: 'The timer\nis broken',
      status: 'NEW',
      reply: null,
      createdAt: expect.any(Date) as Date,
      closedAt: null,
    });

    const told = await notifications(NotificationType.FEEDBACK_SUBMITTED);
    expect(told.map((n) => n.accountId).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    expect(told[0]).toMatchObject({
      subjectId: sent.id,
      readAt: null,
      params: {
        category: 'DEFECT',
        name: 'Ana Ivanova',
        excerpt: 'The timer is broken',
      },
    });
  });

  it("FB-02: an admin's own feedback tells only the other admins, and closing it tells nobody", async () => {
    const me = await admin();
    const other = await admin('second@example.com');

    const sent = await send(me.id);
    const told = await notifications(NotificationType.FEEDBACK_SUBMITTED);
    expect(told.map((n) => n.accountId)).toEqual([other.id]);
    // An admin without a profile has no name: the email stands in for it.
    expect((await service().get(sent.id)).author).toMatchObject({
      name: 'admin@example.com',
      role: 'ADMIN',
      profileType: null,
      profileId: null,
    });

    await service().update(sent.id, me.id, {
      status: FeedbackStatus.ADDRESSED,
    });
    expect(await notifications(NotificationType.FEEDBACK_CLOSED)).toEqual([]);
  });

  it('FB-03: addressing it with a reply tells the sender and reads it for every admin', async () => {
    const me = await admin();
    await admin('second@example.com');
    const sender = await ana();
    const sent = await send(sender.id);

    const closed = await service().update(sent.id, me.id, {
      status: FeedbackStatus.ADDRESSED,
      reply: 'Fixed today',
    });
    expect(closed).toMatchObject({
      status: 'ADDRESSED',
      reply: 'Fixed today',
      closedAt: expect.any(Date) as Date,
    });
    expect(await service().listMine(sender.id)).toEqual([
      expect.objectContaining({
        id: sent.id,
        status: 'ADDRESSED',
        reply: 'Fixed today',
      }),
    ]);

    const [told, ...rest] = await notifications(
      NotificationType.FEEDBACK_CLOSED,
    );
    expect(rest).toEqual([]);
    expect(told).toMatchObject({
      accountId: sender.id,
      subjectId: sent.id,
      readAt: null,
      params: {
        status: 'ADDRESSED',
        excerpt: 'The timer is broken',
        reply: 'Fixed today',
      },
    });
    const admins = await notifications(NotificationType.FEEDBACK_SUBMITTED);
    expect(admins).toHaveLength(2);
    expect(admins.every((n) => n.readAt !== null)).toBe(true);
  });

  it('FB-04: declining it without a reply says so', async () => {
    const me = await admin();
    const sender = await ana();
    const sent = await send(sender.id);
    await service().update(sent.id, me.id, {
      status: FeedbackStatus.DECLINED,
      reply: '',
    });
    const [told] = await notifications(NotificationType.FEEDBACK_CLOSED);
    expect(told.params).toMatchObject({ status: 'DECLINED', reply: null });
    expect((await service().listMine(sender.id))[0]).toMatchObject({
      status: 'DECLINED',
      reply: null,
    });
  });

  it('FB-05: opening it again tells nobody, takes back the notification and hides the reply from the sender only', async () => {
    const me = await admin();
    const sender = await ana();
    const sent = await send(sender.id);
    await service().update(sent.id, me.id, {
      status: FeedbackStatus.ADDRESSED,
      reply: 'Fixed',
    });

    const open = await service().update(sent.id, me.id, {
      status: FeedbackStatus.NEW,
    });
    expect(open).toMatchObject({
      status: 'NEW',
      closedAt: null,
      reply: 'Fixed',
    });
    expect((await service().listMine(sender.id))[0]).toMatchObject({
      status: 'NEW',
      closedAt: null,
      reply: null,
    });
    const { unread } = await fixtures()
      .moduleRef.get(NotificationsService)
      .unreadCount(sender.id);
    expect(unread).toBe(0);
    expect(await notifications(NotificationType.FEEDBACK_CLOSED)).toEqual([]);

    // Closed once more, the sender hears of it again.
    await service().update(sent.id, me.id, {
      status: FeedbackStatus.DECLINED,
    });
    const [told] = await notifications(NotificationType.FEEDBACK_CLOSED);
    expect(told).toMatchObject({
      readAt: null,
      params: { status: 'DECLINED', reply: null },
    });
  });

  it('FB-06: refuses to close it twice or to open an open one, and changes nothing', async () => {
    const me = await admin();
    const sender = await ana();
    const sent = await send(sender.id);

    const open = await rejectionOf(
      service().update(sent.id, me.id, { status: FeedbackStatus.NEW }),
    );
    expect(open).toBeInstanceOf(ConflictException);

    await service().update(sent.id, me.id, {
      status: FeedbackStatus.ADDRESSED,
      reply: 'Fixed',
    });
    const twice = await rejectionOf(
      service().update(sent.id, me.id, { status: FeedbackStatus.DECLINED }),
    );
    expect(twice).toBeInstanceOf(ConflictException);
    expect(await service().get(sent.id)).toMatchObject({
      status: 'ADDRESSED',
      reply: 'Fixed',
    });

    const missing = await rejectionOf(service().get(randomUUID()));
    expect(missing).toBeInstanceOf(NotFoundException);
  });

  it('FB-07: admins page through everyone’s, newest first, by status; a sender sees only their own', async () => {
    const me = await admin();
    const sender = await ana();
    const trainer = await fixtures().trainer('Coach Ivo');
    const ivo = await account(AccountRole.TRAINER, 'ivo@example.com', {
      trainerProfileId: trainer.id,
    });
    const one = await send(sender.id, 'One');
    const two = await send(ivo.id, 'Two', FeedbackCategory.QUESTION);
    const three = await send(sender.id, 'Three');
    await service().update(one.id, me.id, { status: FeedbackStatus.ADDRESSED });

    const all = await service().list({});
    expect(all).toMatchObject({ total: 3, offset: 0, limit: 50 });
    expect(all.rows.map((r) => r.id)).toEqual([three.id, two.id, one.id]);
    expect(all.rows[1].author).toEqual({
      accountId: ivo.id,
      name: 'Coach Ivo',
      role: 'TRAINER',
      profileType: 'trainer',
      profileId: trainer.id,
      photoUrl: null,
    });

    const open = await service().list({
      status: FeedbackStatus.NEW,
      offset: 1,
      limit: 1,
    });
    expect(open).toMatchObject({ total: 2, offset: 1, limit: 1 });
    expect(open.rows.map((r) => r.id)).toEqual([two.id]);

    expect((await service().listMine(sender.id)).map((r) => r.id)).toEqual([
      three.id,
      one.id,
    ]);
    expect((await service().listMine(ivo.id)).map((r) => r.id)).toEqual([
      two.id,
    ]);
  });

  it("FB-08: names the sender by their profile's present name, and keeps the item with the name it was sent with once the account is deleted", async () => {
    const { ds } = fixtures();
    const me = await admin();
    const sender = await ana();
    const sent = await send(sender.id);

    await ds
      .getRepository(TraineeProfileEntity)
      .update({ id: sender.traineeProfileId! }, { name: 'Ana Petrova' });
    expect((await service().get(sent.id)).author).toMatchObject({
      accountId: sender.id,
      name: 'Ana Petrova',
      profileType: 'trainee',
      profileId: sender.traineeProfileId,
    });

    await ds.getRepository(AccountEntity).delete({ id: sender.id });
    expect((await service().list({})).rows[0]).toMatchObject({
      id: sent.id,
      message: 'The timer is broken',
      author: {
        accountId: null,
        name: 'Ana Ivanova',
        role: 'TRAINEE',
        profileType: null,
        profileId: null,
        photoUrl: null,
      },
    });
    // It can still be closed; there is nobody to tell.
    await service().update(sent.id, me.id, {
      status: FeedbackStatus.ADDRESSED,
    });
    expect(await notifications(NotificationType.FEEDBACK_CLOSED)).toEqual([]);
  });
});
