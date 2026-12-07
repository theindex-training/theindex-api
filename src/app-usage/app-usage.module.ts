import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AppUsageController } from './app-usage.controller';
import { AppUsageService } from './app-usage.service';

@Module({
  imports: [TypeOrmModule.forFeature([AccountEntity])],
  controllers: [AppUsageController],
  providers: [AppUsageService],
})
export class AppUsageModule {}
