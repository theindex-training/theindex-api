import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { maxUploadBytes } from '../media/media.config';
import { UploadedMediaFile } from '../media/media.service';
import { BadgesAdminService } from './badges-admin.service';
import {
  CreateAchievementDto,
  UpdateAchievementDto,
  UpdateMonthDto,
  UpdateYearDto,
} from './dto/badge-admin.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { BadgesService } from './badges.service';

type AuthenticatedRequest = {
  user: { sub: string; role: AccountRole; traineeProfileId?: string | null };
};

const imageUpload = () =>
  UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: maxUploadBytes(), files: 1, fields: 2 },
    }),
  );

const imageBody = ApiBody({
  schema: {
    type: 'object',
    required: ['file'],
    properties: {
      file: {
        type: 'string',
        format: 'binary',
        description:
          'PNG (transparent), WebP or JPEG, up to MEDIA_MAX_UPLOAD_MB; stored as WebPs 256 and 512 px wide',
      },
    },
  },
});

function traineeOf(req: AuthenticatedRequest): string {
  if (!req.user.traineeProfileId) {
    throw new ForbiddenException('Trainee profile is not linked to account');
  }
  return req.user.traineeProfileId;
}

/**
 * Badges: a trainee reads and claims their own (`/me`); staff read a trainee's; the admin manages
 * the achievements, the months' target rules and the artwork.
 */
@ApiTags('badges')
@ApiBearerAuth('jwt')
@Controller('badges')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(AccountRole.ADMIN, AccountRole.TRAINER)
export class BadgesController {
  constructor(
    private readonly badges: BadgesService,
    private readonly admin: BadgesAdminService,
  ) {}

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

  // ---- the admin's ----

  /** Every achievement with its levels, and every month, with their artwork and counts. */
  @Get()
  @Roles(AccountRole.ADMIN)
  catalogue() {
    return this.admin.catalogue();
  }

  @Post('achievements')
  @Roles(AccountRole.ADMIN)
  createAchievement(@Body() dto: CreateAchievementDto) {
    return this.admin.createAchievement(dto);
  }

  @Patch('achievements/:id')
  @Roles(AccountRole.ADMIN)
  updateAchievement(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAchievementDto,
  ) {
    return this.admin.updateAchievement(id, dto);
  }

  @Delete('achievements/:id')
  @Roles(AccountRole.ADMIN)
  deleteAchievement(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.deleteAchievement(id);
  }

  @Patch('months/:id')
  @Roles(AccountRole.ADMIN)
  updateMonth(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMonthDto,
  ) {
    return this.admin.updateMonth(id, dto);
  }

  @Patch('years/:id')
  @Roles(AccountRole.ADMIN)
  updateYear(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateYearDto,
  ) {
    return this.admin.updateYear(id, dto);
  }

  @Put(':id/image')
  @Roles(AccountRole.ADMIN)
  @imageUpload()
  @ApiConsumes('multipart/form-data')
  @imageBody
  setImage(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedMediaFile | undefined,
  ) {
    return this.admin.setImage(id, null, file, req.user.sub);
  }

  @Delete(':id/image')
  @Roles(AccountRole.ADMIN)
  removeImage(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.removeImage(id, null);
  }

  @Put(':id/levels/:level/image')
  @Roles(AccountRole.ADMIN)
  @imageUpload()
  @ApiConsumes('multipart/form-data')
  @imageBody
  setLevelImage(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('level', ParseIntPipe) level: number,
    @UploadedFile() file: UploadedMediaFile | undefined,
  ) {
    return this.admin.setImage(id, level, file, req.user.sub);
  }

  @Delete(':id/levels/:level/image')
  @Roles(AccountRole.ADMIN)
  removeLevelImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('level', ParseIntPipe) level: number,
  ) {
    return this.admin.removeImage(id, level);
  }
}
