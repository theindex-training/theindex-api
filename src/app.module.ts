import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsModule } from './accounts/accounts.module';
import { AppUsageModule } from './app-usage/app-usage.module';
import { PushModule } from './push/push.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ArticleCategoriesModule } from './article-categories/article-categories.module';
import { ArticlesModule } from './articles/articles.module';
import { AttendanceModule } from './attendance/attendance.module';
import { AuthModule } from './auth/auth.module';
import { BootstrapModule } from './bootstrap/bootstrap.module';
import { BadgesModule } from './badges/badges.module';
import { BenchmarksModule } from './benchmarks/benchmarks.module';
import { CashRegisterModule } from './cash-register/cash-register.module';
import { FeedModule } from './feed/feed.module';
import { FeedbackModule } from './feedback/feedback.module';
import { ExercisesModule } from './exercises/exercises.module';
import { GymLocationsModule } from './gym-locations/gym-locations.module';
import { GymSubscriptionsModule } from './gym-subscriptions/gym-subscriptions.module';
import { MediaModule } from './media/media.module';
import { MyProfileModule } from './my-profile/my-profile.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AccountSetupModule } from './account-setup/account-setup.module';
import { PlansModule } from './plans/plans.module';
import { PublicContentModule } from './public-content/public-content.module';
import { SchedulesModule } from './schedules/schedules.module';
import { SettlementsModule } from './settlements/settlements.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { TraineeProfilesModule } from './trainee-profiles/trainee-profiles.module';
import { TrainingTimesModule } from './training-times/training-times.module';
import { TrainerProfilesModule } from './trainer-profiles/trainer-profiles.module';
import { WorkoutsModule } from './workouts/workouts.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true, // process.env available everywhere
    }),

    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        return {
          type: 'postgres' as const,
          host: config.get<string>('DB_HOST'),
          port: Number(config.get<string>('DB_PORT') || 5432),
          username: config.get<string>('DB_USER'),
          password: config.get<string>('DB_PASS'),
          database: config.get<string>('DB_NAME'),
          autoLoadEntities: true,
          synchronize: config.get<string>('DB_SYNC') === 'true',
        };
      },
    }),

    BootstrapModule,
    FeedModule,
    CashRegisterModule,
    AuthModule,
    AccountsModule,
    TrainerProfilesModule,
    TraineeProfilesModule,
    PlansModule,
    GymLocationsModule,
    GymSubscriptionsModule,
    SubscriptionsModule,
    AttendanceModule,
    TrainingTimesModule,
    SettlementsModule,
    MediaModule,
    ArticleCategoriesModule,
    ArticlesModule,
    PublicContentModule,
    ExercisesModule,
    WorkoutsModule,
    BenchmarksModule,
    SchedulesModule,
    MyProfileModule,
    AccountSetupModule,
    NotificationsModule,
    BadgesModule,
    AppUsageModule,
    PushModule,
    FeedbackModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
