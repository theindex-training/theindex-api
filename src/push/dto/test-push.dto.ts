import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class TestPushDto {
  @ApiPropertyOptional({
    description: 'One of your devices; all of them when left out.',
  })
  @IsOptional()
  @IsUUID()
  subscriptionId?: string;
}
