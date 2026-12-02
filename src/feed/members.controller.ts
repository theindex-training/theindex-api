import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { MembersService } from './members.service';

type AuthenticatedRequest = { user: { sub: string } };

/** Members' profile pages (the feed's people), every role. */
@ApiTags('feed')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
@Controller('members')
export class MembersController {
  constructor(private readonly service: MembersService) {}

  /** A member's page: who they are and what they share; 404 for anyone who isn't a member. */
  @Get(':accountId')
  member(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.member(req.user.sub, accountId);
  }
}
