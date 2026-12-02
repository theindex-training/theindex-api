import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { FEED_AUDIENCES, type FeedAudience } from '../feed-rules';

/**
 * Who a member shares each kind of post with: `NOBODY`, `FRIENDS` or `EVERYONE`. Switches left
 * out keep their value; those that don't apply (a trainer's trainings and badges) are ignored.
 * Any save, an empty one included ("Not now"), records that the member answered the feed's
 * invitation.
 */
export class UpdateFeedSettingsDto {
  @ApiPropertyOptional({
    enum: FEED_AUDIENCES,
    description: 'The classes they attended.',
  })
  @IsOptional()
  @IsIn(FEED_AUDIENCES)
  trainings?: FeedAudience;

  @ApiPropertyOptional({
    enum: FEED_AUDIENCES,
    description: 'The badges they claim.',
  })
  @IsOptional()
  @IsIn(FEED_AUDIENCES)
  badges?: FeedAudience;

  @ApiPropertyOptional({
    enum: FEED_AUDIENCES,
    description: 'Their personal bests.',
  })
  @IsOptional()
  @IsIn(FEED_AUDIENCES)
  records?: FeedAudience;

  @ApiPropertyOptional({
    enum: FEED_AUDIENCES,
    description: 'That they joined.',
  })
  @IsOptional()
  @IsIn(FEED_AUDIENCES)
  joined?: FeedAudience;
}
