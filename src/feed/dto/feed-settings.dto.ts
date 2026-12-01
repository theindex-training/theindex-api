import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

/**
 * What a member shares with the others. Switches left out keep their value; those that don't
 * apply (a trainer's trainings and badges) are ignored. Any save, an empty one included ("Not
 * now"), records that the member answered the feed's invitation.
 */
export class UpdateFeedSettingsDto {
  @ApiPropertyOptional({ description: 'The classes they attended.' })
  @IsOptional()
  @IsBoolean()
  trainings?: boolean;

  @ApiPropertyOptional({ description: 'The badges they claim.' })
  @IsOptional()
  @IsBoolean()
  badges?: boolean;

  @ApiPropertyOptional({ description: 'Their personal bests.' })
  @IsOptional()
  @IsBoolean()
  records?: boolean;

  @ApiPropertyOptional({ description: 'That they joined.' })
  @IsOptional()
  @IsBoolean()
  joined?: boolean;
}
