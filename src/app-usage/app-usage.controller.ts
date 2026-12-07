import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { AppUsageService } from './app-usage.service';
import { ReportAppUsageDto } from './dto/report-app-usage.dto';

type AuthenticatedRequest = { user: { sub: string } };

/** The installed app reports that it runs, for the signed-in account (every role). */
@ApiTags('app-usage')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
@Controller('app-usage')
export class AppUsageController {
  constructor(private readonly service: AppUsageService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  report(@Req() req: AuthenticatedRequest, @Body() dto: ReportAppUsageDto) {
    return this.service.report(req.user.sub, dto.platform);
  }
}
