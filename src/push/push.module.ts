import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  PUSH_CONFIG_PROVIDER,
  PUSH_SEND_INTERVAL_PROVIDER,
  PUSH_TRANSPORT_PROVIDER,
} from './push-config';
import { PushSettingsEntity } from './push-settings.entity';
import { PushSubscriptionEntity } from './push-subscription.entity';
import { PushWorkerService } from './push-worker.service';
import { PushController } from './push.controller';
import { PushService } from './push.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([PushSubscriptionEntity, PushSettingsEntity]),
  ],
  controllers: [PushController],
  providers: [
    PUSH_CONFIG_PROVIDER,
    PUSH_TRANSPORT_PROVIDER,
    PUSH_SEND_INTERVAL_PROVIDER,
    PushService,
    PushWorkerService,
  ],
  exports: [PushService],
})
export class PushModule {}
