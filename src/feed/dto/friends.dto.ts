import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DEFAULT_DIRECTORY_LIMIT, MAX_DIRECTORY_LIMIT } from '../friends-rules';

/** `POST /api/friends/requests`: the member asked. */
export class FriendRequestDto {
  @ApiProperty({ description: "The member's account." })
  @IsUUID()
  accountId!: string;
}

/** `GET /api/friends/directory`: every member with an active profile, by name. */
export class DirectoryQueryDto {
  @ApiPropertyOptional({ description: 'Part of a name.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({
    default: DEFAULT_DIRECTORY_LIMIT,
    minimum: 1,
    maximum: MAX_DIRECTORY_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_DIRECTORY_LIMIT)
  limit?: number;
}
