import { Module } from '@nestjs/common';
import { FeedModule } from '../feed/feed.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AttendanceEntity } from '../attendance/attendance.entity';
import { ExerciseEntity } from '../exercises/exercise.entity';
import {
  ScheduleBookingEntity,
  ScheduleSlotEntity,
  ScheduleTemplateSlotEntity,
  ScheduleWeekEntity,
} from '../schedules/schedule.entity';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import {
  WorkoutEntity,
  WorkoutExerciseEntity,
} from '../workouts/workout.entity';
import { MediaModule } from '../media/media.module';
import { NotificationsModule } from '../notifications/notifications.module';
import {
  BadgeEntity,
  BadgeLevelEntity,
  MonthlyBadgeTargetEntity,
  TraineeBadgeEntity,
} from './badge.entity';
import { BadgesAdminService } from './badges-admin.service';
import { BadgesCronService } from './badges-cron.service';
import { BadgesController } from './badges.controller';
import { BadgesService } from './badges.service';
import { SpecialBadgesService } from './special-badges.service';
import { ProfilePhotosModule } from '../profile-photos/profile-photos.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      BadgeEntity,
      BadgeLevelEntity,
      MonthlyBadgeTargetEntity,
      TraineeBadgeEntity,
      // What badges are worked out from: attendance and bookings (their trainings, so the
      // tables exist wherever badges are used, tests included).
      AttendanceEntity,
      TraineeProfileEntity,
      ScheduleBookingEntity,
      ScheduleSlotEntity,
      ScheduleWeekEntity,
      ScheduleTemplateSlotEntity,
      TrainingTimeEntity,
      WorkoutEntity,
      WorkoutExerciseEntity,
      ExerciseEntity,
    ]),
    NotificationsModule,
    MediaModule,
    FeedModule,
    ProfilePhotosModule,
  ],
  controllers: [BadgesController],
  providers: [
    BadgesService,
    BadgesAdminService,
    SpecialBadgesService,
    BadgesCronService,
  ],
  exports: [BadgesService],
})
export class BadgesModule {}
