import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { AppPlatform } from '../app-platform.enum';

/** `POST /api/app-usage`: the installed app says it is running. */
export class ReportAppUsageDto {
  @ApiProperty({ enum: AppPlatform, example: AppPlatform.IOS })
  @IsEnum(AppPlatform)
  platform!: AppPlatform;
}
