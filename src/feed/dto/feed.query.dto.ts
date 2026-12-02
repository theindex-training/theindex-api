import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DEFAULT_FEED_LIMIT, MAX_FEED_LIMIT } from '../feed-rules';

/** A page of `GET /api/feed`, newest first. */
export class FeedQueryDto {
  @ApiPropertyOptional({
    enum: ['everyone', 'friends', 'mine'],
    default: 'everyone',
    description:
      "everyone: what the viewer may see; friends: what of it is about the viewer's friends; mine: the posts about the viewer, hidden ones too.",
  })
  @IsOptional()
  @IsIn(['everyone', 'friends', 'mine'])
  tab?: 'everyone' | 'friends' | 'mine';

  @ApiPropertyOptional({
    description:
      "A member's account: their posts as the viewer sees them (their profile page); overrides `tab`.",
  })
  @IsOptional()
  @IsUUID()
  member?: string;

  @ApiPropertyOptional({
    description: "The previous page's `nextCursor`: the posts after it.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  before?: string;

  @ApiPropertyOptional({
    default: DEFAULT_FEED_LIMIT,
    minimum: 1,
    maximum: MAX_FEED_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_FEED_LIMIT)
  limit?: number;
}

/** `GET /api/feed/new-count`: posts newer than the newest the viewer has. */
export class FeedNewCountQueryDto {
  @ApiProperty({ description: 'The cursor of the newest post shown.' })
  @IsString()
  @MaxLength(200)
  after!: string;

  @ApiPropertyOptional({ enum: ['everyone', 'friends'], default: 'everyone' })
  @IsOptional()
  @IsIn(['everyone', 'friends'])
  tab?: 'everyone' | 'friends';
}
