import { randomUUID } from 'crypto';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { authImports } from '../../test/int/auth-setup';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { FakeDevice, FakePushServices } from '../../test/int/push-device';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountEntity } from '../accounts/account.entity';
import { AppPlatform } from '../app-usage/app-platform.enum';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationEntity } from '../notifications/notification.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { PushGroup } from './push-groups';
import { PushSubscriptionEntity } from './push-subscription.entity';
import { PushModule } from './push.module';
import { PushService } from './push.service';

const MINUTE = 60_000;
/** 12:00 in Sofia (UTC+2 in December). */
const NOON = new Date('2026-12-08T10:00:00Z');
const at = (base: Date, minutes: number) =>
  new Date(base.getTime() + minutes * MINUTE);

/**
 * PUSH-01..PUSH-12: each account's devices and choices, and the sender, which pushes the in-app
 * notifications themselves. The push services are the boundary (`FakePushServices`); the API's
 * encryption is checked by decrypting what each device receives.
 */
describe('PushService (integration)', () => {
  const services = new FakePushServices();
  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), PushModule],
    overrides: services.overrides,
  });
  beforeEach(() => services.reset());

  const push = (fx: Fixtures) => fx.moduleRef.get(PushService);

  let seq = 0;
  async function account(
    fx: Fixtures,
    role: AccountRole,
    extra: Partial<AccountEntity> = {},
  ) {
    seq += 1;
    return fx.ds.getRepository(AccountEntity).save({
      email: `push-${seq}@example.com`,
      passwordHash: null,
      role,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      ...extra,
    });
  }

  async function traineeAccount(fx: Fixtures, name = 'Ana') {
    const profile = await fx.trainee(name);
    return account(fx, AccountRole.TRAINEE, { traineeProfileId: profile.id });
  }

  /** Subscribes a device, as if it did so at `createdAt`. */
  async function subscribe(
    fx: Fixtures,
    accountId: string,
    device: FakeDevice,
    { lang = 'en', createdAt = at(NOON, -60) } = {},
  ) {
    const view = await push(fx).subscribe(accountId, {
      endpoint: device.endpoint,
      keys: device.keys,
      platform: AppPlatform.ANDROID,
      browser: 'CHROME',
      lang: lang as 'en' | 'bg',
    });
    await fx.ds
      .getRepository(PushSubscriptionEntity)
      .update({ id: view.id }, { createdAt });
    return view;
  }

  /** A notification, as a producer's transaction would leave it, created at `createdAt`. */
  async function notify(
    fx: Fixtures,
    accountId: string,
    type: NotificationType,
    params: Record<string, unknown>,
    createdAt = at(NOON, -5),
  ) {
    const repo = fx.ds.getRepository(NotificationEntity);
    const row = await repo.save({
      accountId,
      type,
      subjectId: randomUUID(),
      params,
    });
    await repo.update({ id: row.id }, { createdAt });
    return row;
  }

  const friendRequest = { name: 'Maria' };

  it('PUSH-01: settings start from the defaults, with only the groups that reach the account', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const admin = await account(fx, AccountRole.ADMIN);

    const mine = await push(fx).settings(ana.id);
    expect(mine).toEqual({
      available: true,
      publicKey: services.config.publicKey,
      groups: [
        { group: PushGroup.TRAININGS, enabled: true },
        { group: PushGroup.SUBSCRIPTION, enabled: true },
        { group: PushGroup.BADGES, enabled: true },
        { group: PushGroup.CHALLENGE, enabled: true },
        { group: PushGroup.FRIENDS, enabled: true },
        { group: PushGroup.COMMENTS, enabled: true },
        { group: PushGroup.REACTIONS, enabled: false },
        { group: PushGroup.FEEDBACK, enabled: true },
      ],
      quietHours: { enabled: true, start: '22:00', end: '07:00' },
      devices: [],
    });
    expect(
      (await push(fx).settings(admin.id)).groups.map((g) => g.group),
    ).toEqual([
      PushGroup.ACCOUNTS,
      PushGroup.SETTLEMENTS,
      PushGroup.REPORTS,
      PushGroup.FEEDBACK,
    ]);
  });

  it('PUSH-02: saves the groups sent and the quiet hours, and refuses what can’t apply', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);

    await push(fx).updateSettings(ana.id, {
      groups: [
        { group: PushGroup.BADGES, enabled: false },
        { group: PushGroup.REACTIONS, enabled: true },
      ],
    });
    const saved = await push(fx).updateSettings(ana.id, {
      quietHours: { enabled: true, start: '23:30', end: '06:15' },
    });
    expect(saved.groups).toEqual(
      expect.arrayContaining([
        { group: PushGroup.BADGES, enabled: false },
        { group: PushGroup.REACTIONS, enabled: true },
        { group: PushGroup.TRAININGS, enabled: true },
      ]),
    );
    expect(saved.quietHours).toEqual({
      enabled: true,
      start: '23:30',
      end: '06:15',
    });

    const adminGroup = await rejectionOf(
      push(fx).updateSettings(ana.id, {
        groups: [{ group: PushGroup.SETTLEMENTS, enabled: false }],
      }),
    );
    expect(adminGroup).toBeInstanceOf(BadRequestException);
    expect(adminGroup.message).toBe(
      "These notifications don't reach this account: SETTLEMENTS",
    );
    const sameTimes = await rejectionOf(
      push(fx).updateSettings(ana.id, {
        quietHours: { enabled: true, start: '22:00', end: '22:00' },
      }),
    );
    expect(sameTimes).toBeInstanceOf(BadRequestException);
    // Nothing of a refused update is kept.
    expect((await push(fx).settings(ana.id)).quietHours.start).toBe('23:30');
  });

  it('PUSH-03: one row per device: subscribing again updates it, another account takes it over', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx, 'Ana');
    const ivan = await traineeAccount(fx, 'Ivan');
    const phone = new FakeDevice();

    const first = await subscribe(fx, ana.id, phone, { lang: 'bg' });
    const again = await subscribe(fx, ana.id, phone, { lang: 'en' });
    expect(again.id).toBe(first.id);
    expect((await push(fx).settings(ana.id)).devices).toEqual([
      expect.objectContaining({
        id: first.id,
        platform: AppPlatform.ANDROID,
        browser: 'CHROME',
        lang: 'en',
      }),
    ]);

    // Ivan signs in on the same phone: it is his now, and Ana's list loses it.
    await subscribe(fx, ivan.id, phone);
    expect((await push(fx).settings(ana.id)).devices).toEqual([]);
    expect((await push(fx).settings(ivan.id)).devices).toHaveLength(1);
    expect(await fx.ds.getRepository(PushSubscriptionEntity).count()).toBe(1);
  });

  it('PUSH-04: accepts only push services’ addresses and real keys', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const device = new FakeDevice();
    const input = {
      endpoint: device.endpoint,
      keys: device.keys,
      platform: AppPlatform.IOS,
      browser: 'SAFARI',
      lang: 'en' as const,
    };

    const elsewhere = await rejectionOf(
      push(fx).subscribe(ana.id, {
        ...input,
        endpoint: 'https://169.254.169.254/latest/meta-data',
      }),
    );
    expect(elsewhere).toBeInstanceOf(BadRequestException);
    expect(elsewhere.message).toBe('Unknown push service');

    const badKeys = await rejectionOf(
      push(fx).subscribe(ana.id, {
        ...input,
        keys: { p256dh: 'AAAA', auth: device.keys.auth },
      }),
    );
    expect(badKeys.message).toBe('Invalid push subscription keys');
    expect(await fx.ds.getRepository(PushSubscriptionEntity).count()).toBe(0);
  });

  it('PUSH-05: removes only the account’s own devices', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx, 'Ana');
    const ivan = await traineeAccount(fx, 'Ivan');
    const anas = await subscribe(fx, ana.id, new FakeDevice());

    const notHis = await rejectionOf(push(fx).unsubscribe(ivan.id, anas.id));
    expect(notHis).toBeInstanceOf(NotFoundException);
    expect((await push(fx).settings(ana.id)).devices).toHaveLength(1);

    await push(fx).unsubscribe(ana.id, anas.id);
    expect((await push(fx).settings(ana.id)).devices).toEqual([]);
  });

  it('PUSH-06: pushes a new notification once to each device, in its language, leading to it', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const phone = new FakeDevice();
    const laptop = new FakeDevice('https://web.push.apple.com/QGz0laptop');
    await subscribe(fx, ana.id, phone, { lang: 'bg' });
    await subscribe(fx, ana.id, laptop, { lang: 'en' });
    const request = await notify(
      fx,
      ana.id,
      NotificationType.FRIEND_REQUEST,
      friendRequest,
    );
    await notify(
      fx,
      ana.id,
      NotificationType.FRIEND_ACCEPTED,
      { name: 'Old' },
      at(NOON, -25 * 60), // over a day ago: never pushed
    );

    expect(await push(fx).sendDue(NOON)).toEqual({
      sent: 2,
      skipped: 0,
      waiting: 0,
    });
    expect(services.received(phone)).toEqual([
      {
        title: 'Maria иска да сте приятели',
        body: 'Приемете, за да виждате какво споделя с приятели, и обратното.',
        url: `/notifications/${request.id}/open`,
        tag: request.id,
        unread: 2,
      },
    ]);
    expect(services.received(laptop)).toEqual([
      expect.objectContaining({
        title: 'Maria wants to be friends',
        url: `/notifications/${request.id}/open`,
      }),
    ]);
    // A day to live, and one topic a notification so a later push replaces it in the queue.
    expect(services.requests[0].headers).toMatchObject({
      TTL: 86400,
      Topic: request.id.replace(/-/g, ''),
      'Content-Encoding': 'aes128gcm',
    });
    expect(
      (await push(fx).settings(ana.id)).devices.every(
        (d) => d.lastSuccessAt !== null,
      ),
    ).toBe(true);

    // Nothing twice.
    expect((await push(fx).sendDue(at(NOON, 1))).sent).toBe(0);
    expect(services.requests).toHaveLength(2);
  });

  it('PUSH-07: a group that is off is skipped for good; reactions start off', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const phone = new FakeDevice();
    await subscribe(fx, ana.id, phone);
    await push(fx).updateSettings(ana.id, {
      groups: [{ group: PushGroup.FRIENDS, enabled: false }],
    });
    await notify(fx, ana.id, NotificationType.FRIEND_REQUEST, friendRequest);
    await notify(fx, ana.id, NotificationType.FEED_REACTIONS, {
      postType: 'TRAINING',
      latestName: 'Maria',
      count: 1,
    });

    expect(await push(fx).sendDue(NOON)).toEqual({
      sent: 0,
      skipped: 2,
      waiting: 0,
    });
    // Turning the group on later doesn't push what was skipped.
    await push(fx).updateSettings(ana.id, {
      groups: [{ group: PushGroup.FRIENDS, enabled: true }],
    });
    expect(await push(fx).sendDue(at(NOON, 1))).toEqual({
      sent: 0,
      skipped: 0,
      waiting: 0,
    });
    expect(services.requests).toEqual([]);
  });

  it('PUSH-07: a deactivated account gets nothing until it is activated again', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    await subscribe(fx, ana.id, new FakeDevice());
    await notify(fx, ana.id, NotificationType.FRIEND_REQUEST, friendRequest);
    const accounts = fx.ds.getRepository(AccountEntity);
    await accounts.update(ana.id, { status: AccountStatus.DISABLED });

    expect(await push(fx).sendDue(NOON)).toEqual({
      sent: 0,
      skipped: 0,
      waiting: 0,
    });
    expect(services.requests).toEqual([]);

    await accounts.update(ana.id, { status: AccountStatus.ACTIVE });
    expect((await push(fx).sendDue(NOON)).sent).toBe(1);
  });

  it('PUSH-08: quiet hours hold a notification until they end (Sofia time)', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const phone = new FakeDevice();
    const evening = new Date('2026-12-08T21:00:00Z'); // 23:00 in Sofia
    await subscribe(fx, ana.id, phone, { createdAt: at(evening, -60) });
    await notify(
      fx,
      ana.id,
      NotificationType.FRIEND_REQUEST,
      friendRequest,
      at(evening, -1),
    );

    expect(await push(fx).sendDue(evening)).toEqual({
      sent: 0,
      skipped: 0,
      waiting: 1,
    });
    // 06:59 in Sofia: still quiet.
    expect(
      (await push(fx).sendDue(new Date('2026-12-09T04:59:00Z'))).waiting,
    ).toBe(1);
    // 07:00: it goes.
    expect(
      (await push(fx).sendDue(new Date('2026-12-09T05:00:00Z'))).sent,
    ).toBe(1);
    expect(services.received(phone)).toHaveLength(1);
  });

  it('PUSH-09: someone without quiet hours gets it at night', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const phone = new FakeDevice();
    const night = new Date('2026-12-08T23:00:00Z'); // 01:00 in Sofia
    await subscribe(fx, ana.id, phone, { createdAt: at(night, -60) });
    await push(fx).updateSettings(ana.id, {
      quietHours: { enabled: false, start: '22:00', end: '07:00' },
    });
    await notify(
      fx,
      ana.id,
      NotificationType.FRIEND_REQUEST,
      friendRequest,
      at(night, -1),
    );

    expect((await push(fx).sendDue(night)).sent).toBe(1);
  });

  it('PUSH-10: never pushes what was read first, nor what came before the device subscribed', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const phone = new FakeDevice();
    const tablet = new FakeDevice();
    await subscribe(fx, ana.id, phone, { createdAt: at(NOON, -60) });
    await subscribe(fx, ana.id, tablet, { createdAt: at(NOON, -10) });
    const read = await notify(
      fx,
      ana.id,
      NotificationType.FRIEND_REQUEST,
      friendRequest,
      at(NOON, -30),
    );
    await fx.moduleRef.get(NotificationsService).markRead(ana.id, read.id);
    await notify(
      fx,
      ana.id,
      NotificationType.FRIEND_ACCEPTED,
      { name: 'Ivan' },
      at(NOON, -20),
    );

    expect((await push(fx).sendDue(NOON)).sent).toBe(1);
    // The phone was there; the tablet subscribed after it.
    expect(services.received(phone)).toEqual([
      expect.objectContaining({ title: 'Ivan accepted your friend request' }),
    ]);
    expect(services.received(tablet)).toEqual([]);
  });

  it('PUSH-11: a device the push service no longer knows is forgotten', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const gone = new FakeDevice();
    const kept = new FakeDevice();
    await subscribe(fx, ana.id, gone);
    await subscribe(fx, ana.id, kept);
    services.answer(gone.endpoint, 410);
    services.answer(kept.endpoint, 500);
    await notify(fx, ana.id, NotificationType.FRIEND_REQUEST, friendRequest);

    expect((await push(fx).sendDue(NOON)).sent).toBe(0);
    const devices = (await push(fx).settings(ana.id)).devices;
    // A failure of the service itself keeps the device; nothing is retried.
    expect(devices).toEqual([expect.objectContaining({ lastSuccessAt: null })]);
    expect(services.requests.map((r) => r.endpoint).sort()).toEqual(
      [gone.endpoint, kept.endpoint].sort(),
    );
    expect((await push(fx).sendDue(at(NOON, 1))).sent).toBe(0);
    expect(services.requests).toHaveLength(2);
  });

  it('PUSH-12: a notification updated again buzzes again, at most every 15 minutes', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const phone = new FakeDevice();
    await subscribe(fx, ana.id, phone);
    const notifications = fx.moduleRef.get(NotificationsService);
    const postId = randomUUID();
    const react = async (
      latestName: string,
      count: number,
      minutes: number,
    ) => {
      await fx.ds.transaction((manager) =>
        notifications.upsertFor(
          manager,
          ana.id,
          NotificationType.FEED_REACTIONS,
          postId,
          { postType: 'TRAINING', latestName, count },
        ),
      );
      await fx.ds
        .getRepository(NotificationEntity)
        .update(
          { accountId: ana.id, type: NotificationType.FEED_REACTIONS },
          { createdAt: at(NOON, minutes) },
        );
    };
    await push(fx).updateSettings(ana.id, {
      groups: [{ group: PushGroup.REACTIONS, enabled: true }],
    });

    await react('Maria', 1, 0);
    expect((await push(fx).sendDue(at(NOON, 1))).sent).toBe(1);
    await react('Ivan', 2, 5);
    expect(await push(fx).sendDue(at(NOON, 6))).toEqual({
      sent: 0,
      skipped: 0,
      waiting: 1,
    });
    expect((await push(fx).sendDue(at(NOON, 16))).sent).toBe(1);
    expect(
      services.received(phone).map((p) => (p as { title: string }).title),
    ).toEqual([
      'Maria reacted to your post',
      'Ivan and 1 other reacted to your post',
    ]);
  });

  it('PUSH-13: the test push goes at once, quiet hours or not, to one device or all', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    const phone = new FakeDevice();
    const laptop = new FakeDevice();
    const phoneView = await subscribe(fx, ana.id, phone, { lang: 'bg' });
    await subscribe(fx, ana.id, laptop);
    const ivan = await traineeAccount(fx, 'Ivan');

    expect(await push(fx).sendTest(ana.id, phoneView.id)).toEqual({ sent: 1 });
    expect(services.received(phone)).toEqual([
      {
        title: 'Известията работят',
        body: 'Така ще изглеждат известията от The Index на това устройство.',
        url: '/notifications/settings',
        tag: 'test',
        unread: 0,
      },
    ]);
    expect(await push(fx).sendTest(ana.id)).toEqual({ sent: 2 });

    const notHis = await rejectionOf(push(fx).sendTest(ivan.id, phoneView.id));
    expect(notHis).toBeInstanceOf(NotFoundException);
  });

  it('PUSH-14: devices go with the account', async () => {
    const fx = fixtures();
    const ana = await traineeAccount(fx);
    await subscribe(fx, ana.id, new FakeDevice());
    await push(fx).updateSettings(ana.id, {
      groups: [{ group: PushGroup.BADGES, enabled: false }],
    });

    await fx.ds.getRepository(AccountEntity).delete({ id: ana.id });

    expect(await fx.ds.getRepository(PushSubscriptionEntity).count()).toBe(0);
  });
});

/** PUSH-15: without VAPID keys push is off, and says so. */
describe('PushService without VAPID keys (integration)', () => {
  const services = new FakePushServices();
  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), PushModule],
    overrides: [
      ...services.overrides.filter(
        (o) => o.provide !== services.overrides[0].provide,
      ),
      { provide: services.overrides[0].provide, useValue: null },
    ],
  });

  it('PUSH-15: reports it unavailable, refuses devices and sends nothing', async () => {
    const fx = fixtures();
    const push = fx.moduleRef.get(PushService);
    const profile = await fx.trainee('Ana');
    const ana = await fx.ds.getRepository(AccountEntity).save({
      email: 'novapid@example.com',
      passwordHash: null,
      role: AccountRole.TRAINEE,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      traineeProfileId: profile.id,
    });
    const device = new FakeDevice();

    expect(await push.settings(ana.id)).toMatchObject({
      available: false,
      publicKey: null,
    });
    const refused = await rejectionOf(
      push.subscribe(ana.id, {
        endpoint: device.endpoint,
        keys: device.keys,
        platform: AppPlatform.ANDROID,
        browser: 'CHROME',
        lang: 'en',
      }),
    );
    expect(refused.message).toBe('Push notifications are not set up');
    expect(await push.sendDue(NOON)).toEqual({
      sent: 0,
      skipped: 0,
      waiting: 0,
    });
    expect(services.requests).toEqual([]);
  });
});
