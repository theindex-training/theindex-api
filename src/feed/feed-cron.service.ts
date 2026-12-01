import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { nextNotificationsRun } from '../notifications/notification-content';
import { FeedService } from './feed.service';

/**
 * The feed's daily clean-up (`FeedService.runDaily`): once when the API starts, then daily with
 * the notifications' job (08:00 Europe/Sofia).
 */
@Injectable()
export class FeedCronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeedCronService.name);
  private timeout: NodeJS.Timeout | null = null;

  constructor(private readonly feed: FeedService) {}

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
      const { deleted } = await this.feed.runDaily();
      this.logger.log(`Daily feed job: ${deleted} posts deleted.`);
    } catch (error) {
      this.logger.error(
        'The daily feed job failed; the next run will try again.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
