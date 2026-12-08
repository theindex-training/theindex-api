import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  Matches,
  ValidateNested,
} from 'class-validator';
import { PushGroup } from '../push-groups';
import { CLOCK_PATTERN } from '../quiet-hours';

export class PushGroupSettingDto {
  @ApiProperty({ enum: PushGroup })
  @IsEnum(PushGroup)
  group!: PushGroup;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;
}

export class QuietHoursDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ example: '22:00', description: 'HH:mm, Europe/Sofia.' })
  @Matches(CLOCK_PATTERN, { message: 'start must be a time like 22:00' })
  start!: string;

  @ApiProperty({ example: '07:00', description: 'HH:mm, Europe/Sofia.' })
  @Matches(CLOCK_PATTERN, { message: 'end must be a time like 07:00' })
  end!: string;
}

/** The groups switched (the others keep their value) and/or the quiet hours. */
export class UpdatePushSettingsDto {
  @ApiPropertyOptional({ type: [PushGroupSettingDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PushGroupSettingDto)
  groups?: PushGroupSettingDto[];

  @ApiPropertyOptional({ type: QuietHoursDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => QuietHoursDto)
  quietHours?: QuietHoursDto;
}
