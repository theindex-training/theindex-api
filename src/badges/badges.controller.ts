import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  StreamableFile,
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
  AwardSpecialBadgeDto,
  CreateAchievementDto,
  CreateSpecialBadgeDto,
  UpdateAchievementDto,
  UpdateMonthDto,
  UpdateSpecialBadgeDto,
  UpdateYearDto,
} from './dto/badge-admin.dto';
import { SpecialBadgesService } from './special-badges.service';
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
 * Badges: a trainee reads and claims their own (`/me`) and shares a special one; staff read a
 * trainee's (trainers without the special badges); the admin manages the achievements, the months'
 * target rules, the special badges and their awards, and the artwork.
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
    private readonly special: SpecialBadgesService,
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

  /**
   * Shares a claimed special badge on the trainee's feed (special badges are never posted on their
   * own). 409 while unclaimed, or with `error: 'BADGES_NOT_SHARED'` while they share badges with
   * nobody.
   */
  @Post('me/:id/share')
  @HttpCode(200)
  @Roles(AccountRole.TRAINEE)
  share(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.special.share(traineeOf(req), id);
  }

  /**
   * The artwork of one of the trainee's own badges, from the API's address so the app can draw
   * it into the picture it shares (the public media host is another origin). 404 when it has
   * none: the app draws the badge then.
   */
  @Get('me/:id/image')
  @Roles(AccountRole.TRAINEE)
  @Header('Cache-Control', 'private, no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  async myImage(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const image = await this.badges.artwork(traineeOf(req), id);
    return new StreamableFile(image.stream, {
      type: image.contentType,
      length: image.size,
    });
  }

  /** A trainee's badges as staff see them (read-only); only admins see the special badges. */
  @Get('trainees/:traineeId')
  forTrainee(
    @Req() req: AuthenticatedRequest,
    @Param('traineeId', ParseUUIDPipe) traineeId: string,
  ) {
    return this.badges.overview(traineeId, new Date(), {
      special: req.user.role === AccountRole.ADMIN ? 'ADMIN' : 'NONE',
    });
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

  // ---- special badges (admins only) ----

  @Post('special')
  @Roles(AccountRole.ADMIN)
  createSpecial(@Body() dto: CreateSpecialBadgeDto) {
    return this.special.create(dto);
  }

  /** A special badge with its awards, newest first. */
  @Get('special/:id')
  @Roles(AccountRole.ADMIN)
  specialDetails(@Param('id', ParseUUIDPipe) id: string) {
    return this.special.details(id);
  }

  @Patch('special/:id')
  @Roles(AccountRole.ADMIN)
  updateSpecial(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSpecialBadgeDto,
  ) {
    return this.special.update(id, dto);
  }

  @Delete('special/:id')
  @Roles(AccountRole.ADMIN)
  deleteSpecial(@Param('id', ParseUUIDPipe) id: string) {
    return this.special.delete(id);
  }

  /** Awards the badge to one trainee (201, the award). */
  @Post('special/:id/awards')
  @Roles(AccountRole.ADMIN)
  award(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AwardSpecialBadgeDto,
  ) {
    return this.special.award(id, dto, req.user.sub);
  }

  /** Takes back an award the trainee hasn't claimed (409 once claimed). */
  @Delete('awards/:id')
  @Roles(AccountRole.ADMIN)
  revoke(@Param('id', ParseUUIDPipe) id: string) {
    return this.special.revoke(id);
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
