import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';
import { SocialLinkField } from '../../common/dto/contact-fields';

export class UpdateTraineeDto {
  @ApiProperty({
    example: 'Anton',
    minLength: 2,
    maxLength: 100,
    description: 'Trainee name',
  })
  @IsString()
  @Length(2, 100)
  name!: string;

  @ApiPropertyOptional({
    example: 'Toni',
    minLength: 1,
    maxLength: 50,
    description: 'Optional nickname used in the gym',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Length(1, 50)
  nickname?: string | null;

  @ApiPropertyOptional({
    example: '0877777777',
    description: 'Optional phone number',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  phone?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Optional linked accountId (can be null to unlink)',
  })
  @IsOptional()
  @IsUUID()
  accountId?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Optional assigned gym subscription method ID',
  })
  @IsOptional()
  @IsUUID()
  gymSubscriptionId?: string | null;

  /** Accepted for pages opened before profiles lost their status, and ignored. */
  @ApiPropertyOptional({ deprecated: true, description: 'Ignored' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'The gym the trainee usually trains in (an active gym); null clears it',
  })
  @IsOptional()
  @IsUUID()
  preferredGymId?: string | null;

  @SocialLinkField('instagram')
  instagram?: string | null;

  @SocialLinkField('facebook')
  facebook?: string | null;

  @SocialLinkField('tiktok')
  tiktok?: string | null;
}
