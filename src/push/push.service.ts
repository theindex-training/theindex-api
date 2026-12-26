import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AppPlatform } from '../app-usage/app-platform.enum';
import { NotificationEntity } from '../notifications/notification.entity';
import { buildPushRequest, PUSH_CONFIG, PUSH_TRANSPORT } from './push-config';
import type { PushConfig, PushTransport } from './push-config';
import { PUSH_MAX_AGE_MS, pushDecision } from './push-delivery';
import { isPushServiceEndpoint } from './push-endpoint';
import { applicableGroups, groupEnabled, PushGroup } from './push-groups';
import { PushSettingsEntity } from './push-settings.entity';
import { PushSubscriptionEntity } from './push-subscription.entity';
import { PushLang, pushText, PushText, testPushText } from './push-texts';
import { DEFAULT_QUIET_HOURS, QuietHours } from './quiet-hours';

/** One of the account's devices, as "Your devices" lists it. */
export type PushDeviceView = {
  id: string;
  platform: AppPlatform;
  browser: string;
  lang: PushLang;
  createdAt: Date;
  lastSuccessAt: Date | null;
};

/** `GET /api/push/settings`. */
export type PushSettingsView = {
  /** Whether the API can send pushes (its VAPID keys are set). */
  available: boolean;
  /** The key a browser subscribes with (`applicationServerKey`); null while unavailable. */
  publicKey: string | null;
  groups: { group: PushGroup; enabled: boolean }[];
  quietHours: QuietHours;
  devices: PushDeviceView[];
};

export type PushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  platform: AppPlatform;
  browser: string;
  lang: PushLang;
};

export type PushSettingsInput = {
  groups?: { group: PushGroup; enabled: boolean }[];
  quietHours?: QuietHours;
};

/** What a push carries to the service worker (`public/sw.js` in theindex-front). */
export type PushPayload = PushText & {
  /** Where tapping it leads: the app opens the notification, marks it read and goes on. */
  url: string;
  /** Replaces an earlier push with the same tag on the device. */
  tag: string;
  /** The account's unread notifications, for the app icon's badge. */
  unread: number;
};

type Candidate = {
  id: string;
  accountId: string;
  type: string;
  createdAt: Date;
  pushedAt: Date | null;
  /** createdAt as Postgres writes it (microseconds kept), for the next page. */
  cursor: string;
};

type Claimed = {
  id: string;
  type: string;
  params: Record<string, unknown>;
  createdAt: Date;
};

const BATCH = 500;
const base64urlBytes = (value: string): number =>
  /^[A-Za-z0-9_-]+={0,2}$/.test(value)
    ? Buffer.from(value, 'base64url').length
    : 0;

const quietOf = (row: PushSettingsEntity | null): QuietHours =>
  row
    ? { enabled: row.quietEnabled, start: row.quietStart, end: row.quietEnd }
    : DEFAULT_QUIET_HOURS;

const deviceView = (s: PushSubscriptionEntity): PushDeviceView => ({
  id: s.id,
  platform: s.platform,
  browser: s.browser,
  lang: s.lang,
  createdAt: s.createdAt,
  lastSuccessAt: s.lastSuccessAt,
});

/** `pg` answers an UPDATE … RETURNING through TypeORM as `[rows, count]`. */
const returnedRows = <T>(result: unknown): T[] =>
  Array.isArray(result) && Array.isArray(result[0])
    ? (result[0] as T[])
    : ((result as T[]) ?? []);

/**
 * Web Push (theindex-front's phase 3): each account's devices, its choices (`push_settings`), and
 * the sender. The sender reads the in-app notifications themselves (`notifications.pushedAt`), so
 * producers change nothing: what their transaction committed is pushed, what is read, resolved or
 * deleted before its turn is not, and quiet hours only make it wait.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Inject(PUSH_CONFIG) private readonly config: PushConfig | null,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport,
  ) {}

  get available(): boolean {
    return this.config !== null;
  }

  // ---- the account's own ----

  async settings(accountId: string): Promise<PushSettingsView> {
    const account = await this.account(accountId);
    const [row, devices] = await Promise.all([
      this.dataSource
        .getRepository(PushSettingsEntity)
        .findOneBy({ accountId }),
      this.dataSource.getRepository(PushSubscriptionEntity).find({
        where: { accountId },
        order: { createdAt: 'ASC' },
      }),
    ]);
    return {
      available: this.available,
      publicKey: this.config?.publicKey ?? null,
      groups: applicableGroups(account).map((group) => ({
        group,
        enabled: groupEnabled(row?.groups, group),
      })),
      quietHours: quietOf(row),
      devices: devices.map(deviceView),
    };
  }

  /** Saves the groups sent (only those that can reach the account) and the quiet hours. */
  async updateSettings(
    accountId: string,
    input: PushSettingsInput,
  ): Promise<PushSettingsView> {
    const account = await this.account(accountId);
    const applicable = new Set(applicableGroups(account));
    const unknown = (input.groups ?? []).filter(
      (g) => !applicable.has(g.group),
    );
    if (unknown.length) {
      throw new BadRequestException(
        `These notifications don't reach this account: ${unknown.map((g) => g.group).join(', ')}`,
      );
    }
    if (input.quietHours && input.quietHours.start === input.quietHours.end) {
      throw new BadRequestException(
        'Quiet hours must start and end at different times',
      );
    }

    const repo = this.dataSource.getRepository(PushSettingsEntity);
    const row =
      (await repo.findOneBy({ accountId })) ??
      repo.create({
        accountId,
        groups: {},
        quietEnabled: DEFAULT_QUIET_HOURS.enabled,
        quietStart: DEFAULT_QUIET_HOURS.start,
        quietEnd: DEFAULT_QUIET_HOURS.end,
      });
    const groups = { ...(row.groups ?? {}) };
    for (const { group, enabled } of input.groups ?? []) {
      groups[group] = enabled;
    }
    row.groups = groups;
    if (input.quietHours) {
      row.quietEnabled = input.quietHours.enabled;
      row.quietStart = input.quietHours.start;
      row.quietEnd = input.quietHours.end;
    }
    await repo.save(row);
    return this.settings(accountId);
  }

  /**
   * Turns push on for this device, or updates it (new keys, the app's language): one row per
   * endpoint, moved to the account signed in on it now.
   */
  async subscribe(
    accountId: string,
    input: PushSubscriptionInput,
  ): Promise<PushDeviceView> {
    if (!this.available) {
      throw new BadRequestException('Push notifications are not set up');
    }
    if (!isPushServiceEndpoint(input.endpoint)) {
      throw new BadRequestException('Unknown push service');
    }
    if (
      base64urlBytes(input.keys.p256dh) !== 65 ||
      base64urlBytes(input.keys.auth) < 16
    ) {
      throw new BadRequestException('Invalid push subscription keys');
    }
    await this.account(accountId);

    const repo = this.dataSource.getRepository(PushSubscriptionEntity);
    // Someone else signed in on this device: it starts afresh, so it gets none of the earlier
    // account's notifications nor, from its past, the new one's.
    await repo
      .createQueryBuilder()
      .delete()
      .where('endpoint = :endpoint AND "accountId" != :accountId', {
        endpoint: input.endpoint,
        accountId,
      })
      .execute();
    await repo
      .createQueryBuilder()
      .insert()
      .into(PushSubscriptionEntity)
      .values({
        accountId,
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        platform: input.platform,
        browser: input.browser,
        lang: input.lang,
      })
      .orUpdate(
        ['accountId', 'p256dh', 'auth', 'platform', 'browser', 'lang'],
        ['endpoint'],
      )
      .execute();
    const saved = await repo.findOneByOrFail({ endpoint: input.endpoint });
    return deviceView(saved);
  }

  /** Turns push off for one of the account's devices (404 for anyone else's). */
  async unsubscribe(accountId: string, id: string): Promise<void> {
    const result = await this.dataSource
      .getRepository(PushSubscriptionEntity)
      .delete({ id, accountId });
    if (!result.affected) throw new NotFoundException('Device not found');
  }

  /**
   * The settings page's test: a push to one of the account's devices (or all of them) at once,
   * whatever the quiet hours.
   */
  async sendTest(
    accountId: string,
    subscriptionId?: string,
  ): Promise<{ sent: number }> {
    if (!this.config) {
      throw new BadRequestException('Push notifications are not set up');
    }
    const devices = await this.dataSource
      .getRepository(PushSubscriptionEntity)
      .find({
        where: subscriptionId
          ? { accountId, id: subscriptionId }
          : { accountId },
      });
    if (subscriptionId && !devices.length) {
      throw new NotFoundException('Device not found');
    }
    const unread = await this.unread(accountId);
    let sent = 0;
    for (const device of devices) {
      const ok = await this.deliver(
        this.config,
        device,
        {
          ...testPushText(device.lang),
          url: '/notifications/settings',
          tag: 'test',
          unread,
        },
        undefined,
      );
      if (ok) sent += 1;
    }
    return { sent };
  }

  // ---- the sender ----

  /**
   * Pushes the notifications that are due: unread, created or updated within the last day and
   * after the device subscribed, not pushed since. Each is decided by `pushDecision` (its group,
   * the quiet hours, a repeat too soon). Safe to run concurrently: a notification is claimed
   * before it is sent.
   */
  async sendDue(
    now = new Date(),
  ): Promise<{ sent: number; skipped: number; waiting: number }> {
    const totals = { sent: 0, skipped: 0, waiting: 0 };
    const config = this.config;
    if (!config) return totals;

    // A page at a time (by createdAt, id), so notifications held by quiet hours never keep the
    // newer ones of other accounts from their turn.
    let after: { cursor: string; id: string } | null = null;
    for (;;) {
      const candidates: Candidate[] = await this.dataSource.query(
        `SELECT n.id, n."accountId", n.type, n."createdAt", n."pushedAt",
                n."createdAt"::text AS cursor
           FROM notifications n
          WHERE n."readAt" IS NULL
            AND n."createdAt" > $1
            AND (n."pushedAt" IS NULL OR n."pushedAt" < n."createdAt")
            AND ($2::timestamptz IS NULL OR (n."createdAt", n.id) > ($2::timestamptz, $3::uuid))
            AND EXISTS (
              SELECT 1 FROM push_subscriptions s
               WHERE s."accountId" = n."accountId" AND s."createdAt" <= n."createdAt")
            AND EXISTS (
              SELECT 1 FROM accounts a WHERE a.id = n."accountId" AND a.status = 'ACTIVE')
          ORDER BY n."createdAt" ASC, n.id ASC
          LIMIT ${BATCH}`,
        [
          new Date(now.getTime() - PUSH_MAX_AGE_MS),
          after?.cursor ?? null,
          after?.id ?? null,
        ],
      );
      if (!candidates.length) break;
      await this.sendBatch(config, candidates, now, totals);
      if (candidates.length < BATCH) break;
      const last = candidates[candidates.length - 1];
      after = { cursor: last.cursor, id: last.id };
    }
    return totals;
  }

  private async sendBatch(
    config: PushConfig,
    candidates: Candidate[],
    now: Date,
    totals: { sent: number; skipped: number; waiting: number },
  ): Promise<void> {
    const accountIds = [...new Set(candidates.map((c) => c.accountId))];
    const settingsRows = await this.dataSource
      .getRepository(PushSettingsEntity)
      .createQueryBuilder('s')
      .where('s.accountId IN (:...accountIds)', { accountIds })
      .getMany();
    const settingsOf = new Map(settingsRows.map((s) => [s.accountId, s]));

    for (const candidate of candidates) {
      const row = settingsOf.get(candidate.accountId) ?? null;
      const decision = pushDecision(
        candidate,
        { groups: row?.groups ?? null, quiet: quietOf(row) },
        now,
      );
      if (decision === 'WAIT') {
        totals.waiting += 1;
        continue;
      }
      const claimed = await this.claim(candidate.id, now);
      if (!claimed) continue;
      if (decision === 'SKIP') {
        totals.skipped += 1;
        continue;
      }
      totals.sent += await this.push(config, candidate.accountId, claimed);
    }
  }

  /** Marks a notification pushed unless it was read or pushed meanwhile; null then. */
  private async claim(id: string, now: Date): Promise<Claimed | null> {
    const rows = returnedRows<Claimed>(
      await this.dataSource.query(
        `UPDATE notifications SET "pushedAt" = GREATEST($2::timestamptz, "createdAt")
          WHERE id = $1 AND "readAt" IS NULL
            AND ("pushedAt" IS NULL OR "pushedAt" < "createdAt")
        RETURNING id, type, params, "createdAt"`,
        [id, now],
      ),
    );
    return rows[0] ?? null;
  }

  /** Sends one notification to the account's devices that subscribed before it; how many took it. */
  private async push(
    config: PushConfig,
    accountId: string,
    notification: Claimed,
  ): Promise<number> {
    const devices = await this.dataSource
      .getRepository(PushSubscriptionEntity)
      .createQueryBuilder('s')
      .where('s.accountId = :accountId', { accountId })
      .andWhere('s.createdAt <= :createdAt', {
        createdAt: notification.createdAt,
      })
      .getMany();
    const unread = await this.unread(accountId);
    let sent = 0;
    for (const device of devices) {
      const ok = await this.deliver(
        config,
        device,
        {
          ...pushText(notification.type, notification.params, device.lang),
          url: `/notifications/${notification.id}/open`,
          tag: notification.id,
          unread,
        },
        notification.id.replace(/-/g, ''),
      );
      if (ok) sent += 1;
    }
    return sent;
  }

  /**
   * Encrypts and hands one push to the device's push service. A device the service no longer
   * knows (404, 410: the app was removed, permission taken back) is forgotten; other failures are
   * logged and the push is lost (the notification stays in the app).
   */
  private async deliver(
    config: PushConfig,
    device: PushSubscriptionEntity,
    payload: PushPayload,
    topic: string | undefined,
  ): Promise<boolean> {
    let status: number;
    try {
      status = await this.transport.send(
        buildPushRequest(config, device, JSON.stringify(payload), topic),
      );
    } catch (error) {
      this.logger.warn(
        `Couldn't build a push for device ${device.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    const repo = this.dataSource.getRepository(PushSubscriptionEntity);
    if (status >= 200 && status < 300) {
      await repo.update({ id: device.id }, { lastSuccessAt: new Date() });
      return true;
    }
    if (status === 404 || status === 410) {
      await repo.delete({ id: device.id });
      return false;
    }
    this.logger.warn(
      `The push service answered ${status} for device ${device.id}.`,
    );
    return false;
  }

  private unread(accountId: string): Promise<number> {
    return this.dataSource
      .getRepository(NotificationEntity)
      .count({ where: { accountId, readAt: IsNull() } });
  }

  private async account(accountId: string): Promise<AccountEntity> {
    const account = await this.dataSource
      .getRepository(AccountEntity)
      .findOneBy({ id: accountId });
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }
}
