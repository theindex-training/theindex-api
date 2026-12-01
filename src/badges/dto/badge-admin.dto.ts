import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { AchievementMeasure, BadgeMaterial } from '../badge-enums';
import { MonthlyGoal } from '../monthly-goals';

export const BADGE_NAME_MAX_LENGTH = 60;
export const BADGE_LEVELS_MAX = 12;
export const BADGE_THRESHOLD_MAX = 100_000;
/** A month's target rule: trainings in a month. */
export const TARGET_MAX = 62;
export const TARGET_STEP_MAX = 20;

const trim = Transform(({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value,
);

export class BadgeLevelDto {
  @ApiProperty({ minimum: 1, maximum: BADGE_THRESHOLD_MAX, example: 100 })
  @IsInt()
  @Min(1)
  @Max(BADGE_THRESHOLD_MAX)
  threshold!: number;

  @ApiProperty({ enum: BadgeMaterial })
  @IsEnum(BadgeMaterial)
  material!: BadgeMaterial;
}

export class UpdateAchievementDto {
  @ApiPropertyOptional({
    maxLength: BADGE_NAME_MAX_LENGTH,
    example: 'The Grind',
  })
  @IsOptional()
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(BADGE_NAME_MAX_LENGTH)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  position?: number;

  /** The levels in order, thresholds going up; they replace the achievement's levels. */
  @ApiPropertyOptional({ type: [BadgeLevelDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BADGE_LEVELS_MAX)
  @ValidateNested({ each: true })
  @Type(() => BadgeLevelDto)
  levels?: BadgeLevelDto[];
}

export class CreateAchievementDto {
  @ApiProperty({ maxLength: BADGE_NAME_MAX_LENGTH, example: 'The Grind' })
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(BADGE_NAME_MAX_LENGTH)
  name!: string;

  /** What it counts; fixed once created. */
  @ApiProperty({ enum: AchievementMeasure })
  @IsEnum(AchievementMeasure)
  measure!: AchievementMeasure;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Where it is listed; last when left out. */
  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  position?: number;

  /** The levels in order, thresholds going up. */
  @ApiProperty({ type: [BadgeLevelDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BADGE_LEVELS_MAX)
  @ValidateNested({ each: true })
  @Type(() => BadgeLevelDto)
  levels!: BadgeLevelDto[];
}

/**
 * A month's challenge: its goal and rule (only before the month starts) and whether it runs.
 * Switching the goal fills the numbers it uses with their defaults where they aren't sent.
 */
export class UpdateMonthDto {
  @ApiPropertyOptional({ enum: MonthlyGoal })
  @IsOptional()
  @IsEnum(MonthlyGoal)
  goal?: MonthlyGoal;

  /** BOOKED_SHARE: the share of trainings to book first. */
  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  targetPercent?: number;

  /** STEADY_WEEKS: the trainings that make a week count. */
  @ApiPropertyOptional({ minimum: 1, maximum: 7 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  weeklyTrainings?: number;

  /** STEADY_WEEKS: the weeks that may be missed. */
  @ApiPropertyOptional({ minimum: 0, maximum: 4 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(4)
  weeksOff?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: TARGET_MAX })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(TARGET_MAX)
  targetFloor?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: TARGET_STEP_MAX })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(TARGET_STEP_MAX)
  targetStep?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: TARGET_MAX })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(TARGET_MAX)
  targetCeiling?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** A year's Grand Slam: its name and whether it runs. */
export class UpdateYearDto {
  @ApiPropertyOptional({
    maxLength: BADGE_NAME_MAX_LENGTH,
    example: 'Grand Slam 2027',
  })
  @IsOptional()
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(BADGE_NAME_MAX_LENGTH)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
