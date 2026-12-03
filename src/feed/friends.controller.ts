import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { DirectoryQueryDto, FriendRequestDto } from './dto/friends.dto';
import { FriendsService } from './friends.service';

type AuthenticatedRequest = { user: { sub: string } };

/**
 * Friends in the feed, every role; always the signed-in account's own. Only members (a trainee
 * or trainer profile) take part: 403 for an admin without one.
 */
@ApiTags('feed')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
@Controller('friends')
export class FriendsController {
  constructor(private readonly service: FriendsService) {}

  /** `{ friends, incoming, outgoing }`. */
  @Get()
  overview(@Req() req: AuthenticatedRequest) {
    return this.service.overview(req.user.sub);
  }

  /** `{ incoming }`: requests waiting for an answer (0 for a non-member). */
  @Get('requests/count')
  incomingCount(@Req() req: AuthenticatedRequest) {
    return this.service.incomingCount(req.user.sub);
  }

  /** `{ total, offset, limit, rows: [{ member, relation }] }`: every member with an active profile, by name. */
  @Get('directory')
  directory(
    @Req() req: AuthenticatedRequest,
    @Query() query: DirectoryQueryDto,
  ) {
    return this.service.directory(req.user.sub, query);
  }

  /** `[{ member, trainedTogether }]`: trainees the member trained with most. */
  @Get('suggestions')
  suggestions(@Req() req: AuthenticatedRequest) {
    return this.service.suggestions(req.user.sub);
  }

  @Post('suggestions/:accountId/dismiss')
  @HttpCode(200)
  dismissSuggestion(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.dismissSuggestion(req.user.sub, accountId);
  }

  /** Asks a member to be friends: `{ relation }` (`FRIENDS` when they had asked first). */
  @Post('requests')
  @HttpCode(200)
  request(@Req() req: AuthenticatedRequest, @Body() dto: FriendRequestDto) {
    return this.service.request(req.user.sub, dto.accountId);
  }

  @Delete('requests/:accountId')
  withdraw(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.withdraw(req.user.sub, accountId);
  }

  @Post('requests/:accountId/accept')
  @HttpCode(200)
  accept(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.accept(req.user.sub, accountId);
  }

  @Post('requests/:accountId/decline')
  @HttpCode(200)
  decline(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.decline(req.user.sub, accountId);
  }

  /** `[{ member, blockedAt }]`: the members the viewer blocked. */
  @Get('blocks')
  blocks(@Req() req: AuthenticatedRequest) {
    return this.service.blocks(req.user.sub);
  }

  @Put('blocks/:accountId')
  block(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.block(req.user.sub, accountId);
  }

  @Delete('blocks/:accountId')
  unblock(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.unblock(req.user.sub, accountId);
  }

  /** Ends a friendship. */
  @Delete(':accountId')
  unfriend(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.service.unfriend(req.user.sub, accountId);
  }
}
