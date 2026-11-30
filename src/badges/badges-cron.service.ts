import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { nextBadgesRun } from './badge-calendar';
import { BadgesService } from './badges.service';

/**
 * The badges' daily job (`BadgesService.runDaily`): once when the API starts (the starter
 * achievements, catching up on a missed day), then daily at 00:10 Europe/Sofia, so a new month's
 * targets are set as it begins.
 */
@Injectable()
export class BadgesCronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BadgesCronService.name);
  private timeout: NodeJS.Timeout | null = null;

  constructor(private readonly badges: BadgesService) {}

  async onModuleInit(): Promise<void> {
    try {
      const added = await this.badges.seedLibrary();
      if (added) this.logger.log(`Added ${added} starter achievements`);
    } catch (error) {
      this.logger.error(
        'Could not add the starter achievements.',
        error instanceof Error ? error.stack : String(error),
      );
    }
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
    const next = nextBadgesRun(now);
    this.timeout = setTimeout(() => {
      void this.run().finally(() => this.scheduleNextRun());
    }, next.getTime() - now.getTime());
  }

  /** Never rejects: a failed run is logged and the next one tries again. */
  private async run(): Promise<void> {
    try {
      const { challenges, trainees, earned } = await this.badges.runDaily();
      this.logger.log(
        `Daily badges job: ${challenges} challenges created, ${trainees} trainees checked, ${earned} badges earned.`,
      );
    } catch (error) {
      this.logger.error(
        'The daily badges job failed; the next run will try again.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
