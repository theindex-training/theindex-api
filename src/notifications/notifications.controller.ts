import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { NotificationsQueryDto } from './dto/notifications.query.dto';
import { NotificationsService } from './notifications.service';

type AuthenticatedRequest = { user: { sub: string } };

/** The signed-in account's own notifications (the account id from the token), every role. */
@ApiTags('notifications')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  /** `{ total, unread, limit, offset, rows }`, newest first. */
  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Query() query: NotificationsQueryDto,
  ) {
    return this.service.list(req.user.sub, query.offset, query.limit);
  }

  /** `{ unread }`: what the bell's badge shows; the front asks every minute. */
  @Get('unread-count')
  unreadCount(@Req() req: AuthenticatedRequest) {
    return this.service.unreadCount(req.user.sub);
  }

  @Post('read-all')
  @HttpCode(200)
  markAllRead(@Req() req: AuthenticatedRequest) {
    return this.service.markAllRead(req.user.sub);
  }

  @Post(':id/read')
  @HttpCode(200)
  markRead(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.markRead(req.user.sub, id);
  }
}
