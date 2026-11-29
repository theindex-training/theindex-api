import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { nextNotificationsRun } from './notification-content';
import { NotificationsService } from './notifications.service';

/**
 * The notifications' daily job (`NotificationsService.runDaily`): once when the API starts (the
 * backfill of the admins' pending items, and catching up on a missed day), then daily at 08:00
 * Europe/Sofia.
 */
@Injectable()
export class NotificationsCronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsCronService.name);
  private timeout: NodeJS.Timeout | null = null;

  constructor(private readonly notifications: NotificationsService) {}

  async onModuleInit(): Promise<void> {
    await this.run();
    this.scheduleNextRun();
  }

  onModuleDestroy(): void {
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
  }

  private scheduleNextRun(): void {
    const now = new Date();
    const next = nextNotificationsRun(now);
    this.timeout = setTimeout(() => {
      void this.run().finally(() => this.scheduleNextRun());
    }, next.getTime() - now.getTime());
  }

  /** Never rejects: a failed run is logged and the next one tries again. */
  private async run(): Promise<void> {
    try {
      const { created, deleted } = await this.notifications.runDaily();
      this.logger.log(
        `Daily notifications job: ${created} created, ${deleted} deleted.`,
      );
    } catch (error) {
      this.logger.error(
        'The daily notifications job failed; the next run will try again.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
