import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountAdminService } from './account-admin.service';
import { AccountsService } from './accounts.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateProvisionedAccountDto } from './dto/create-provisioned-account.dto';
import { RelinkAccountDto, UnlinkAccountDto } from './dto/correct-link.dto';
import { LinkAccountDto } from './dto/link-account.dto';
import { ListAccountsQueryDto } from './dto/list-accounts.query.dto';
import { UpdateAccountDto } from './dto/update-account.dto';

type ProfileType = 'trainer' | 'trainee';

type AuthenticatedRequest = {
  user: {
    sub: string;
    role: AccountRole;
  };
};

@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN, AccountRole.TRAINER)
@Controller('accounts')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly admin: AccountAdminService,
  ) {}

  private ensureTraineeCanAccessOnlySelf(
    req: AuthenticatedRequest,
    accountId: string,
  ) {
    if (req.user.role !== AccountRole.TRAINEE) return;

    if (req.user.sub !== accountId) {
      throw new ForbiddenException(
        'TRAINEE can only access their own account password endpoints',
      );
    }
  }

  /** The Accounts page: accounts not connected to a profile yet by default. */
  @Get()
  @Roles(AccountRole.ADMIN)
  list(@Query() query: ListAccountsQueryDto) {
    return this.admin.list(query);
  }

  @Get(':id/details')
  @Roles(AccountRole.ADMIN)
  details(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.details(id);
  }

  // Declared before `POST :profileType/:profileId`, which would match it too.
  @Post(':id/link')
  @HttpCode(200)
  @Roles(AccountRole.ADMIN)
  link(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkAccountDto) {
    return this.admin.link(id, dto);
  }

  /** What correcting a wrong connection starts from: the profile's details and what was done. */
  @Get(':id/correction')
  @Roles(AccountRole.ADMIN)
  correction(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.correction(id);
  }

  @Post(':id/relink')
  @HttpCode(200)
  @Roles(AccountRole.ADMIN)
  relink(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RelinkAccountDto,
  ) {
    return this.admin.relink(id, dto);
  }

  @Post(':id/unlink')
  @HttpCode(200)
  @Roles(AccountRole.ADMIN)
  unlink(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UnlinkAccountDto,
  ) {
    return this.admin.unlink(id, dto);
  }

  @Delete(':id/permanent')
  @Roles(AccountRole.ADMIN)
  deletePermanently(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.deletePermanently(id);
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateAccountDto) {
    const acc = await this.accounts.update(id, dto);
    return this.accounts.sanitize(acc);
  }

  /** Deactivates it: nobody signs in with it, but it stays connected to its profile. */
  @Delete(':id')
  async deactivate(@Param('id') id: string) {
    const acc = await this.accounts.deactivate(id);
    return this.accounts.sanitize(acc);
  }

  @Get(':id/password-status')
  @Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
  async getPasswordStatus(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    this.ensureTraineeCanAccessOnlySelf(req, id);
    return this.accounts.hasUpdatedInitialPassword(id);
  }

  @Post(':id/change-password')
  @Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
  async changePassword(
    @Param('id') id: string,
    @Body() dto: ChangePasswordDto,
    @Req() req: AuthenticatedRequest,
  ) {
    this.ensureTraineeCanAccessOnlySelf(req, id);
    return this.accounts.changePassword({ id: req.user.sub }, id, dto);
  }

  @Post(':profileType/:profileId')
  async create(
    @Param('profileType') profileType: ProfileType,
    @Param('profileId') profileId: string,
    @Body() dto: CreateProvisionedAccountDto,
  ) {
    const acc = await this.accounts.provisionForProfile(
      profileType,
      profileId,
      dto,
    );
    return this.accounts.sanitize(acc);
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    const acc = await this.accounts.findById(id);
    if (!acc) return null;
    return this.accounts.sanitize(acc);
  }
}
