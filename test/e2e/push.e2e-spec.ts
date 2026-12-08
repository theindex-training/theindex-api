import { randomUUID } from 'crypto';
import { NotificationType } from '../../src/notifications/notification-type.enum';
import { NotificationEntity } from '../../src/notifications/notification.entity';
import { PushService } from '../../src/push/push.service';
import { FakeDevice, FakePushServices } from '../int/push-device';
import { jwtPayload, messageOf, setupE2eSuite } from './e2e-app';

/** PUSH-01..PUSH-05 over HTTP: every role's own devices and choices, the test push. */
describe('Push notifications (e2e)', () => {
  const services = new FakePushServices();
  const ctx = setupE2eSuite({ overrides: services.overrides });
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  beforeEach(() => services.reset());

  async function trainee(email = 'ana@e2e.test') {
    const c = ctx();
    const profile = await c.trainee('Ana Ivanova');
    const token = await c.provisionAndLogin('trainee', profile.id, email);
    return { token, accountId: String(jwtPayload(token).sub) };
  }

  const deviceBody = (device: FakeDevice, lang = 'en') => ({
    endpoint: device.endpoint,
    keys: device.keys,
    platform: 'ANDROID',
    browser: 'CHROME',
    lang,
  });

  it('subscribes the device, lists it, sends a test push to it and removes it', async () => {
    const c = ctx();
    const { token } = await trainee();
    const phone = new FakeDevice();

    const created = await c
      .http()
      .post('/api/push/subscriptions')
      .set(auth(token))
      .send(deviceBody(phone, 'bg'))
      .expect(201);
    const deviceId = (created.body as { id: string }).id;
    expect(created.body).toMatchObject({
      id: deviceId,
      platform: 'ANDROID',
      browser: 'CHROME',
      lang: 'bg',
      lastSuccessAt: null,
    });

    const settings = await c
      .http()
      .get('/api/push/settings')
      .set(auth(token))
      .expect(200);
    expect(settings.body).toMatchObject({
      available: true,
      publicKey: services.config.publicKey,
      quietHours: { enabled: true, start: '22:00', end: '07:00' },
      devices: [{ id: deviceId }],
    });

    const test = await c
      .http()
      .post('/api/push/test')
      .set(auth(token))
      .send({ subscriptionId: deviceId })
      .expect(200);
    expect(test.body).toEqual({ sent: 1 });
    expect(services.received(phone)).toEqual([
      expect.objectContaining({ title: 'Известията работят', tag: 'test' }),
    ]);

    await c
      .http()
      .delete(`/api/push/subscriptions/${deviceId}`)
      .set(auth(token))
      .expect(204);
    await c
      .http()
      .delete(`/api/push/subscriptions/${deviceId}`)
      .set(auth(token))
      .expect(404);
  });

  it('validates the device: a push service address, a known browser and language', async () => {
    const c = ctx();
    const { token } = await trainee();
    const device = new FakeDevice();

    const bad = await c
      .http()
      .post('/api/push/subscriptions')
      .set(auth(token))
      .send({ ...deviceBody(device), browser: 'NETSCAPE', lang: 'de' })
      .expect(400);
    expect(messageOf(bad.body)).toEqual([
      'browser must be one of the following values: CHROME, SAFARI, EDGE, FIREFOX, SAMSUNG, OTHER',
      'lang must be one of the following values: bg, en',
    ]);

    const elsewhere = await c
      .http()
      .post('/api/push/subscriptions')
      .set(auth(token))
      .send({ ...deviceBody(device), endpoint: 'https://example.com/push' })
      .expect(400);
    expect(messageOf(elsewhere.body)).toBe('Unknown push service');
  });

  it('saves the choices; quiet hours as HH:mm; groups the account can get', async () => {
    const c = ctx();
    const { token } = await trainee();

    const saved = await c
      .http()
      .put('/api/push/settings')
      .set(auth(token))
      .send({
        groups: [{ group: 'BADGES', enabled: false }],
        quietHours: { enabled: true, start: '23:00', end: '06:30' },
      })
      .expect(200);
    expect(saved.body).toMatchObject({
      quietHours: { enabled: true, start: '23:00', end: '06:30' },
    });
    expect((saved.body as { groups: unknown[] }).groups).toContainEqual({
      group: 'BADGES',
      enabled: false,
    });

    const badClock = await c
      .http()
      .put('/api/push/settings')
      .set(auth(token))
      .send({ quietHours: { enabled: true, start: '24:00', end: '7:00' } })
      .expect(400);
    expect(messageOf(badClock.body)).toEqual([
      'quietHours.start must be a time like 22:00',
      'quietHours.end must be a time like 07:00',
    ]);

    const adminOnly = await c
      .http()
      .put('/api/push/settings')
      .set(auth(token))
      .send({ groups: [{ group: 'SETTLEMENTS', enabled: true }] })
      .expect(400);
    expect(messageOf(adminOnly.body)).toBe(
      "These notifications don't reach this account: SETTLEMENTS",
    );
  });

  it("pushes the account's notification to its device, never another account's", async () => {
    const c = ctx();
    const ana = await trainee('ana@e2e.test');
    const ivan = await trainee('ivan@e2e.test');
    const anasPhone = new FakeDevice();
    const ivansPhone = new FakeDevice();
    for (const [who, device] of [
      [ana, anasPhone],
      [ivan, ivansPhone],
    ] as const) {
      await c
        .http()
        .post('/api/push/subscriptions')
        .set(auth(who.token))
        .send(deviceBody(device))
        .expect(201);
    }
    // Another account's device can't be removed or tested.
    const ivans = await c
      .http()
      .get('/api/push/settings')
      .set(auth(ivan.token))
      .expect(200);
    const ivansDevice = (ivans.body as { devices: { id: string }[] }).devices[0]
      .id;
    await c
      .http()
      .delete(`/api/push/subscriptions/${ivansDevice}`)
      .set(auth(ana.token))
      .expect(404);
    await c
      .http()
      .post('/api/push/test')
      .set(auth(ana.token))
      .send({ subscriptionId: ivansDevice })
      .expect(404);

    const notification = await c.ds.getRepository(NotificationEntity).save({
      accountId: ana.accountId,
      type: NotificationType.FRIEND_ACCEPTED,
      subjectId: randomUUID(),
      params: { name: 'Maria' },
    });
    // Outside the default quiet hours (12:00 in Sofia), a minute after it was created.
    await c.ds
      .getRepository(NotificationEntity)
      .update(
        { id: notification.id },
        { createdAt: new Date('2026-12-08T09:59:00Z') },
      );
    await c.ds.query(
      `UPDATE push_subscriptions SET "createdAt" = '2026-12-08T09:00:00Z'`,
    );
    await c.app.get(PushService).sendDue(new Date('2026-12-08T10:00:00Z'));

    expect(services.received(anasPhone)).toEqual([
      expect.objectContaining({
        title: 'Maria accepted your friend request',
        url: `/notifications/${notification.id}/open`,
      }),
    ]);
    expect(services.received(ivansPhone)).toEqual([]);
  });
});
