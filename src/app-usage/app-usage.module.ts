import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppInstallEntity } from './app-install.entity';
import { AppUsageController } from './app-usage.controller';
import { AppUsageService } from './app-usage.service';

@Module({
  imports: [TypeOrmModule.forFeature([AppInstallEntity])],
  controllers: [AppUsageController],
  providers: [AppUsageService],
})
export class AppUsageModule {}
