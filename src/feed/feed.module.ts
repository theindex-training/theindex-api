import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AttendanceEntity } from '../attendance/attendance.entity';
import {
  BadgeEntity,
  BadgeLevelEntity,
  TraineeBadgeEntity,
} from '../badges/badge.entity';
import {
  BenchmarkEntity,
  BenchmarkExerciseEntity,
  BenchmarkResultEntity,
} from '../benchmarks/benchmark.entity';
import { ExerciseEntity } from '../exercises/exercise.entity';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { MediaModule } from '../media/media.module';
import { ProfilePhotosModule } from '../profile-photos/profile-photos.module';
import {
  ScheduleSlotEntity,
  ScheduleWeekEntity,
} from '../schedules/schedule.entity';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import {
  WorkoutEntity,
  WorkoutExerciseEntity,
} from '../workouts/workout.entity';
import { FeedCronService } from './feed-cron.service';
import { FeedController } from './feed.controller';
import {
  FeedPostEntity,
  FeedPostExclusionEntity,
  FeedSettingsEntity,
} from './feed.entity';
import { FeedService } from './feed.service';

/**
 * The members' feed. Its producers are called by attendance, accounts, badges and benchmark
 * results inside their transactions, so this module imports none of them.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      FeedPostEntity,
      FeedSettingsEntity,
      FeedPostExclusionEntity,
      // What posts are read from (their tables exist wherever the feed is used, tests included).
      AccountEntity,
      AttendanceEntity,
      GymLocationEntity,
      TrainingTimeEntity,
      ScheduleSlotEntity,
      ScheduleWeekEntity,
      WorkoutEntity,
      WorkoutExerciseEntity,
      ExerciseEntity,
      BadgeEntity,
      BadgeLevelEntity,
      TraineeBadgeEntity,
      BenchmarkEntity,
      BenchmarkExerciseEntity,
      BenchmarkResultEntity,
    ]),
    ProfilePhotosModule,
    MediaModule,
  ],
  controllers: [FeedController],
  providers: [FeedService, FeedCronService],
  exports: [FeedService],
})
export class FeedModule {}
