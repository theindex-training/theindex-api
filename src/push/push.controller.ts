import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { SubscribePushDto } from './dto/subscribe-push.dto';
import { TestPushDto } from './dto/test-push.dto';
import { UpdatePushSettingsDto } from './dto/update-push-settings.dto';
import { PushService } from './push.service';

type AuthenticatedRequest = { user: { sub: string } };

/** Push notifications: every role, always the signed-in account's own devices and choices. */
@ApiTags('push')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get('settings')
  settings(@Req() req: AuthenticatedRequest) {
    return this.push.settings(req.user.sub);
  }

  @Put('settings')
  updateSettings(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdatePushSettingsDto,
  ) {
    return this.push.updateSettings(req.user.sub, dto);
  }

  @Post('subscriptions')
  subscribe(@Req() req: AuthenticatedRequest, @Body() dto: SubscribePushDto) {
    return this.push.subscribe(req.user.sub, dto);
  }

  @Delete('subscriptions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsubscribe(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.push.unsubscribe(req.user.sub, id);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  test(@Req() req: AuthenticatedRequest, @Body() dto: TestPushDto) {
    return this.push.sendTest(req.user.sub, dto.subscriptionId);
  }
}
