import { NotificationsModule } from '../notifications/notifications.module';
import { Module } from '@nestjs/common';
import { BadgesModule } from '../badges/badges.module';
import { FeedModule } from '../feed/feed.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { GymSubscriptionEntity } from '../gym-subscriptions/gym-subscription.entity';
import { ProfilePhotosModule } from '../profile-photos/profile-photos.module';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { AccountAdminService } from './account-admin.service';
import { AccountRegistrationService } from './account-registration.service';
import { AccountEntity } from './account.entity';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { ProfileActivityService } from './profile-activity.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AccountEntity,
      TrainerProfileEntity,
      TraineeProfileEntity,
      GymLocationEntity,
      GymSubscriptionEntity,
    ]),
    ProfilePhotosModule,
    NotificationsModule,
    FeedModule,
    BadgesModule,
  ],
  providers: [
    AccountsService,
    AccountAdminService,
    AccountRegistrationService,
    ProfileActivityService,
  ],
  controllers: [AccountsController],
  exports: [AccountsService, AccountRegistrationService],
})
export class AccountsModule {}
