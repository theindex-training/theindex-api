import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PUSH_SEND_INTERVAL_MS } from './push-config';
import { PushService } from './push.service';

/**
 * Runs the sender (`PushService.sendDue`) every few seconds while push is set up. One run at a
 * time; a failed run is logged and the next one tries again.
 */
@Injectable()
export class PushWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PushWorkerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly push: PushService,
    @Inject(PUSH_SEND_INTERVAL_MS) private readonly intervalMs: number,
  ) {}

  onModuleInit(): void {
    if (!this.push.available || this.intervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const { sent } = await this.push.sendDue();
      if (sent) this.logger.log(`Pushed ${sent} notifications.`);
    } catch (error) {
      this.logger.error(
        'Sending pushes failed; the next run will try again.',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }
}
