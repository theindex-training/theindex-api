import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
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
import {
  CreateCommentDto,
  DismissReportsDto,
  ReactDto,
  UpdateCommentDto,
} from './dto/feed-interactions.dto';
import { UpdateFeedSettingsDto } from './dto/feed-settings.dto';
import { FeedInteractionsService } from './feed-interactions.service';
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
  constructor(
    private readonly service: FeedService,
    private readonly interactions: FeedInteractionsService,
  ) {}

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
    return this.service.newCount(req.user.sub, query.after, query.tab);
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

  // ---- reactions ----

  /** Gives or changes the member's reaction: the post's reaction summary. */
  @Put('posts/:id/reaction')
  react(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReactDto,
  ) {
    return this.interactions.react(req.user.sub, id, dto.type);
  }

  @Delete('posts/:id/reaction')
  unreact(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.interactions.unreact(req.user.sub, id);
  }

  /** Who reacted, newest first. */
  @Get('posts/:id/reactions')
  reactions(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.interactions.reactions(req.user.sub, id);
  }

  // ---- comments ----

  @Get('posts/:id/comments')
  comments(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.interactions.comments(req.user.sub, id);
  }

  @Post('posts/:id/comments')
  addComment(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateCommentDto,
  ) {
    return this.interactions.addComment(req.user.sub, id, dto);
  }

  @Patch('comments/:id')
  editComment(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCommentDto,
  ) {
    return this.interactions.editComment(req.user.sub, id, dto.body);
  }

  /** The author deletes their comment; an admin removes anyone's. */
  @Delete('comments/:id')
  deleteComment(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.interactions.deleteComment(req.user.sub, id);
  }

  // ---- reports ----

  @Post('posts/:id/report')
  @HttpCode(200)
  reportPost(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.interactions.reportPost(req.user.sub, id);
  }

  @Post('comments/:id/report')
  @HttpCode(200)
  reportComment(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.interactions.reportComment(req.user.sub, id);
  }

  /** An admin leaves a reported post or comment as it is. */
  @Post('reports/dismiss')
  @HttpCode(200)
  @Roles(AccountRole.ADMIN)
  dismissReports(@Body() dto: DismissReportsDto) {
    return this.interactions.dismissReports(dto);
  }
}
