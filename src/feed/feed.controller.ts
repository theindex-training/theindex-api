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
import { UpdateFeedSettingsDto } from './dto/feed-settings.dto';
import { FeedNewCountQueryDto, FeedQueryDto } from './dto/feed.query.dto';
import { FeedService } from './feed.service';

type AuthenticatedRequest = { user: { sub: string } };

/** The members' feed, every role; always as the signed-in account sees it. */
@ApiTags('feed')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
@Controller('feed')
export class FeedController {
  constructor(private readonly service: FeedService) {}

  /** `{ posts, nextCursor }`, newest first. */
  @Get()
  feed(@Req() req: AuthenticatedRequest, @Query() query: FeedQueryDto) {
    return this.service.feed(req.user.sub, query);
  }

  /** `{ count }`: posts newer than `after` (the "N new posts" pill). */
  @Get('new-count')
  newCount(
    @Req() req: AuthenticatedRequest,
    @Query() query: FeedNewCountQueryDto,
  ) {
    return this.service.newCount(req.user.sub, query.after);
  }

  @Get('settings')
  settings(@Req() req: AuthenticatedRequest) {
    return this.service.settings(req.user.sub);
  }

  @Put('settings')
  updateSettings(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateFeedSettingsDto,
  ) {
    return this.service.updateSettings(req.user.sub, dto);
  }

  @Get('posts/:id')
  post(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.post(req.user.sub, id);
  }

  /** "Remove from feed": the post's actor, or an attendee of the class (off its card). */
  @Post('posts/:id/hide')
  @HttpCode(200)
  hide(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.hide(req.user.sub, id);
  }

  @Post('posts/:id/show')
  @HttpCode(200)
  show(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.show(req.user.sub, id);
  }

  /** An admin removes a post for everyone. */
  @Delete('posts/:id')
  @Roles(AccountRole.ADMIN)
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.remove(id);
  }
}
