import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { AppPlatform } from '../../app-usage/app-platform.enum';
import { PUSH_LANGS, type PushLang } from '../push-texts';

export const PUSH_BROWSERS = [
  'CHROME',
  'SAFARI',
  'EDGE',
  'FIREFOX',
  'SAMSUNG',
  'OTHER',
];

export class PushKeysDto {
  @ApiProperty({ description: "The browser's public key (base64url)." })
  @IsString()
  @MaxLength(200)
  p256dh!: string;

  @ApiProperty({ description: 'The auth secret (base64url).' })
  @IsString()
  @MaxLength(100)
  auth!: string;
}

/** A browser's `PushSubscription` (its JSON), plus what "Your devices" shows and the language. */
export class SubscribePushDto {
  @ApiProperty({ example: 'https://fcm.googleapis.com/fcm/send/…' })
  @IsString()
  @MaxLength(2000)
  endpoint!: string;

  @ApiProperty({ type: PushKeysDto })
  @ValidateNested()
  @Type(() => PushKeysDto)
  keys!: PushKeysDto;

  @ApiProperty({ enum: AppPlatform })
  @IsEnum(AppPlatform)
  platform!: AppPlatform;

  @ApiProperty({ enum: PUSH_BROWSERS })
  @IsIn(PUSH_BROWSERS)
  browser!: string;

  @ApiProperty({ enum: PUSH_LANGS })
  @IsIn(PUSH_LANGS)
  lang!: PushLang;
}
