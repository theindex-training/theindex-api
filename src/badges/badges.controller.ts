import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { BadgesService } from './badges.service';

type AuthenticatedRequest = {
  user: { role: AccountRole; traineeProfileId?: string | null };
};

function traineeOf(req: AuthenticatedRequest): string {
  if (!req.user.traineeProfileId) {
    throw new ForbiddenException('Trainee profile is not linked to account');
  }
  return req.user.traineeProfileId;
}

/**
 * Badges: a trainee reads and claims their own (`/me`); staff read a trainee's.
 */
@ApiTags('badges')
@ApiBearerAuth('jwt')
@Controller('badges')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(AccountRole.ADMIN, AccountRole.TRAINER)
export class BadgesController {
  constructor(private readonly badges: BadgesService) {}

  /** The trainee's own badges; sets this month's target first when it is missing. */
  @Get('me')
  @Roles(AccountRole.TRAINEE)
  async mine(@Req() req: AuthenticatedRequest) {
    const traineeId = traineeOf(req);
    if (await this.badges.missingTarget(traineeId)) {
      await this.badges.refreshTrainees([traineeId]);
    }
    return this.badges.overview(traineeId);
  }

  @Post('me/claim-all')
  @HttpCode(200)
  @Roles(AccountRole.TRAINEE)
  claimAll(@Req() req: AuthenticatedRequest) {
    return this.badges.claimAll(traineeOf(req));
  }

  @Post('me/:id/claim')
  @HttpCode(200)
  @Roles(AccountRole.TRAINEE)
  claim(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.badges.claim(traineeOf(req), id);
  }

  /** A trainee's badges as staff see them (read-only). */
  @Get('trainees/:traineeId')
  forTrainee(@Param('traineeId', ParseUUIDPipe) traineeId: string) {
    return this.badges.overview(traineeId);
  }
}
