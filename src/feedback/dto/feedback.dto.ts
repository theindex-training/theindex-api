import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { FeedbackCategory, FeedbackStatus } from '../feedback-enums';

export const FEEDBACK_MESSAGE_MAX = 2000;
export const FEEDBACK_REPLY_MAX = 1000;
export const DEFAULT_FEEDBACK_LIMIT = 50;

/** Plain text as stored: line endings normalized, no spaces around it. */
const cleanText = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : value;

/** `POST /api/feedback`. */
export class CreateFeedbackDto {
  @ApiProperty({ enum: FeedbackCategory })
  @IsEnum(FeedbackCategory)
  category!: FeedbackCategory;

  @ApiProperty({
    description: 'Plain text; line breaks are kept.',
    minLength: 1,
    maxLength: FEEDBACK_MESSAGE_MAX,
  })
  @Transform(cleanText)
  @IsString()
  @Length(1, FEEDBACK_MESSAGE_MAX)
  message!: string;
}

/** `PATCH /api/feedback/:id` (ADMIN). */
export class UpdateFeedbackDto {
  @ApiProperty({
    enum: FeedbackStatus,
    description: '`ADDRESSED` or `DECLINED` closes it, `NEW` opens it again.',
  })
  @IsEnum(FeedbackStatus)
  status!: FeedbackStatus;

  @ApiPropertyOptional({
    description:
      'What the sender is told when it is closed; empty or left out, nothing. Ignored with `NEW`.',
    maxLength: FEEDBACK_REPLY_MAX,
  })
  @IsOptional()
  @Transform(cleanText)
  @IsString()
  @MaxLength(FEEDBACK_REPLY_MAX)
  reply?: string | null;
}

/** `GET /api/feedback` (ADMIN): a page of everyone's feedback, newest first. */
export class FeedbackQueryDto {
  @ApiPropertyOptional({ enum: FeedbackStatus })
  @IsOptional()
  @IsEnum(FeedbackStatus)
  status?: FeedbackStatus;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({
    default: DEFAULT_FEEDBACK_LIMIT,
    minimum: 1,
    maximum: 200,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
