import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { AccountEntity } from '../../accounts/account.entity';
import { needsAccountSetup } from '../../accounts/account-setup';
import { AccountRole } from '../../common/enums/account-role.enum';
import { AccountStatus } from '../../common/enums/account-status.enum';
import { ALLOW_DURING_SETUP } from '../allow-during-setup.decorator';

/** The `error` of the 403 an account gets until it finishes its first-login setup. */
export const ACCOUNT_SETUP_REQUIRED = 'ACCOUNT_SETUP_REQUIRED';
export const ACCOUNT_SETUP_MESSAGE =
  'Finish setting up your account first: choose your password and confirm your details.';

/** The `error` of the 401 for a token whose account is gone or no longer has its profile. */
export const ACCOUNT_CHANGED = 'ACCOUNT_CHANGED';
export const ACCOUNT_CHANGED_MESSAGE =
  'Your account’s profile has changed. Log in again.';

/** The `error` of the 401 of a deactivated account, when signing in and for its tokens. */
export const ACCOUNT_DISABLED = 'ACCOUNT_DISABLED';
export const ACCOUNT_DISABLED_MESSAGE =
  'Your account is deactivated. Ask an admin to activate it.';

/**
 * A valid bearer token of an account that isn't deactivated (on every route and for every role, so
 * deactivating one ends its open sessions at once), and then, for trainee and trainer accounts, a
 * finished first-login setup (`accounts/account-setup.ts`), except on `@AllowDuringSetup()` routes.
 * The setup state is read from the database, not the token, so a token issued before the setup
 * existed can't skip it. The token's role and profile must still be the account's: once an admin
 * connects the account to another profile (or disconnects or deletes it), its older tokens would
 * still open the previous person's data, so they answer 401 and the person logs in again.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    private readonly dataSource: DataSource,
  ) {
    super();
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (!(await (super.canActivate(ctx) as Promise<boolean>))) return false;

    const user = ctx.switchToHttp().getRequest<{
      user?: {
        sub?: unknown;
        role?: unknown;
        traineeProfileId?: unknown;
        trainerProfileId?: unknown;
      };
    }>().user;
    if (typeof user?.sub !== 'string' || !isUUID(user.sub)) return true;

    const account = await this.dataSource.getRepository(AccountEntity).findOne({
      where: { id: user.sub },
      select: {
        id: true,
        role: true,
        status: true,
        traineeProfileId: true,
        trainerProfileId: true,
        hasUpdatedInitialPassword: true,
        consentAt: true,
      },
    });
    if (account?.status === AccountStatus.DISABLED) {
      throw new UnauthorizedException({
        statusCode: 401,
        error: ACCOUNT_DISABLED,
        message: ACCOUNT_DISABLED_MESSAGE,
      });
    }

    const allowed = this.reflector.getAllAndOverride<boolean>(
      ALLOW_DURING_SETUP,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (allowed || user.role === AccountRole.ADMIN) return true;

    if (
      !account ||
      account.role !== user.role ||
      account.traineeProfileId !== (user.traineeProfileId ?? null) ||
      account.trainerProfileId !== (user.trainerProfileId ?? null)
    ) {
      throw new UnauthorizedException({
        statusCode: 401,
        error: ACCOUNT_CHANGED,
        message: ACCOUNT_CHANGED_MESSAGE,
      });
    }
    if (needsAccountSetup(account)) {
      throw new ForbiddenException({
        statusCode: 403,
        error: ACCOUNT_SETUP_REQUIRED,
        message: ACCOUNT_SETUP_MESSAGE,
      });
    }
    return true;
  }
}
