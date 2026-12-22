import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { LinkAccountDto, ProfileDetailsDto } from './link-account.dto';

const CONNECTED = {
  format: 'uuid',
  description:
    'The profile the account is connected to now, as the admin saw it: 409 when it changed meanwhile',
};
const PREVIOUS = {
  type: () => ProfileDetailsDto,
  description:
    'What the wrongly connected profile stores from now on (connecting had overwritten it); left out, it stays as it is',
};

/** `POST /api/accounts/:id/relink`: connects the account to another profile instead. */
export class RelinkAccountDto extends LinkAccountDto {
  @ApiProperty(CONNECTED)
  @IsUUID()
  currentProfileId!: string;

  @ApiPropertyOptional(PREVIOUS)
  @IsOptional()
  @ValidateNested()
  @Type(() => ProfileDetailsDto)
  previous?: ProfileDetailsDto;
}

/** `POST /api/accounts/:id/unlink`: disconnects the account, which then waits again. */
export class UnlinkAccountDto {
  @ApiProperty(CONNECTED)
  @IsUUID()
  currentProfileId!: string;

  @ApiPropertyOptional(PREVIOUS)
  @IsOptional()
  @ValidateNested()
  @Type(() => ProfileDetailsDto)
  previous?: ProfileDetailsDto;
}
