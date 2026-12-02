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
  FeedCommentEntity,
  FeedPostEntity,
  FeedPostExclusionEntity,
  FeedReactionEntity,
  FeedReportEntity,
  FeedSettingsEntity,
} from './feed.entity';
import { FeedInteractionsService } from './feed-interactions.service';
import { FeedService } from './feed.service';
import {
  FriendRequestEntity,
  FriendshipEntity,
  FriendSuggestionDismissalEntity,
  MemberBlockEntity,
} from './friends.entity';
import { FriendsController } from './friends.controller';
import { FriendsService } from './friends.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { NotificationsModule } from '../notifications/notifications.module';

/**
 * The members' feed, its reactions, comments and reports, members' pages and friends. Its producers are
 * called by attendance, accounts, badges and benchmark results inside their transactions, so this
 * module imports none of them.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      FeedPostEntity,
      FeedSettingsEntity,
      FeedPostExclusionEntity,
      FeedReactionEntity,
      FeedCommentEntity,
      FeedReportEntity,
      FriendshipEntity,
      FriendRequestEntity,
      MemberBlockEntity,
      FriendSuggestionDismissalEntity,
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
    NotificationsModule,
  ],
  controllers: [FeedController, MembersController, FriendsController],
  providers: [
    FeedService,
    FeedInteractionsService,
    FriendsService,
    MembersService,
    FeedCronService,
  ],
  exports: [FeedService],
})
export class FeedModule {}
