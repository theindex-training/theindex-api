import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { DataSource, Repository } from 'typeorm';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { AccountEntity } from './account.entity';
import { CreateProvisionedAccountDto } from './dto/create-provisioned-account.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import { ProfileBeforeLink, profileDetails } from './profile-details';

@Injectable()
export class AccountsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(AccountEntity)
    private readonly repo: Repository<AccountEntity>,
  ) {}

  async findByEmail(email: string) {
    return this.repo.findOne({ where: { email } });
  }

  /**
   * The account a login names: the exact email, else the one account whose email matches it
   * ignoring case and surrounding spaces (self-registered emails are stored lowercased).
   */
  async findForLogin(email: string) {
    const exact = await this.findByEmail(email);
    if (exact) return exact;
    const trimmed = email.trim();
    if (!trimmed) return null;
    const matches = await this.repo
      .createQueryBuilder('a')
      .where('LOWER(a.email) = LOWER(:email)', { email: trimmed })
      .limit(2)
      .getMany();
    return matches.length === 1 ? matches[0] : null;
  }

  async findById(id: string) {
    return this.repo.findOne({ where: { id } });
  }

  async update(accountId: string, dto: UpdateAccountDto) {
    const acc = await this.findById(accountId);
    if (!acc) throw new NotFoundException('Account not found');

    if (dto.password !== undefined) {
      if (!dto.confirmPassword || dto.password !== dto.confirmPassword) {
        throw new BadRequestException('Passwords do not match');
      }

      acc.passwordHash = await bcrypt.hash(dto.password, 10);
      acc.hasUpdatedInitialPassword = true;
    }

    if (dto.email !== undefined) {
      const email = dto.email.trim();
      const existing = await this.findByEmail(email);

      if (existing && existing.id !== acc.id) {
        throw new BadRequestException(
          'Email is already used by another account',
        );
      }

      acc.email = email;
    }

    if (dto.status !== undefined) {
      if (dto.status !== acc.status && dto.status === AccountStatus.ACTIVE) {
        await this.assertProfileKept(acc);
      }
      acc.status = dto.status;
      // Staff decided it now, even when a deleted profile had already blocked the account:
      // restoring the profile won't undo a deactivation of theirs.
      acc.blockedWithProfile = false;
    }

    return this.repo.save(acc);
  }

  /**
   * Deactivates the account: nobody can sign in with it, and whoever is signed in is out at once
   * (`JwtAuthGuard`). It stays connected to its profile, so activating it undoes this;
   * disconnecting is `AccountAdminService.unlink`.
   */
  async deactivate(accountId: string) {
    return this.update(accountId, { status: AccountStatus.DISABLED });
  }

  /** A deleted profile's account stays blocked: restoring the profile lets the person in. */
  private async assertProfileKept(acc: AccountEntity) {
    const m = this.repo.manager;
    const deleted =
      (acc.traineeProfileId !== null &&
        (await m.existsBy(TraineeProfileEntity, {
          id: acc.traineeProfileId,
          isActive: false,
        }))) ||
      (acc.trainerProfileId !== null &&
        (await m.existsBy(TrainerProfileEntity, {
          id: acc.trainerProfileId,
          isActive: false,
        })));
    if (deleted && acc.role !== AccountRole.ADMIN) {
      throw new ConflictException(
        'The profile of this account is deleted. Restore the profile and the account works again.',
      );
    }
  }

  sanitize(acc: AccountEntity) {
    return {
      id: acc.id,
      email: acc.email,
      role: acc.role,
      status: acc.status,
      hasUpdatedInitialPassword: acc.hasUpdatedInitialPassword,
      trainerProfileId: acc.trainerProfileId,
      traineeProfileId: acc.traineeProfileId,
      createdAt: acc.createdAt,
      updatedAt: acc.updatedAt,
    };
  }

  async hasUpdatedInitialPassword(accountId: string) {
    const acc = await this.findById(accountId);
    if (!acc) throw new NotFoundException('Account not found');

    return {
      accountId: acc.id,
      hasUpdatedInitialPassword: acc.hasUpdatedInitialPassword,
    };
  }

  async changePassword(
    requester: { id: string },
    targetAccountId: string,
    dto: ChangePasswordDto,
  ) {
    const acc = await this.findById(targetAccountId);
    if (!acc) throw new NotFoundException('Account not found');

    if (dto.newPassword !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    const isSelfChange = requester.id === targetAccountId;

    if (isSelfChange) {
      if (!dto.currentPassword) {
        throw new BadRequestException('Current password is required');
      }

      if (!acc.passwordHash) {
        throw new BadRequestException('Account has no password set');
      }

      const isCurrentPasswordValid = await bcrypt.compare(
        dto.currentPassword,
        acc.passwordHash,
      );

      if (!isCurrentPasswordValid) {
        throw new BadRequestException('Current password is invalid');
      }
    }

    if (!acc.hasUpdatedInitialPassword && !dto.phone?.trim()) {
      throw new BadRequestException(
        'Phone is required when changing password for the first time',
      );
    }

    acc.passwordHash = await bcrypt.hash(dto.newPassword, 10);
    acc.hasUpdatedInitialPassword = true;

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(AccountEntity).save(acc);

      if (acc.traineeProfileId && dto.phone !== undefined) {
        const normalizedPhone = dto.phone === null ? null : dto.phone.trim();

        await manager
          .getRepository(TraineeProfileEntity)
          .update({ id: acc.traineeProfileId }, { phone: normalizedPhone });
      }
    });

    return {
      accountId: acc.id,
      hasUpdatedInitialPassword: acc.hasUpdatedInitialPassword,
    };
  }

  async provisionForProfile(
    profileType: 'trainer' | 'trainee',
    profileId: string,
    dto: CreateProvisionedAccountDto,
  ) {
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    if (profileType === 'trainer' && dto.role !== AccountRole.TRAINER) {
      throw new BadRequestException(
        'Trainer profile must be provisioned with TRAINER role',
      );
    }
    if (profileType === 'trainee' && dto.role !== AccountRole.TRAINEE) {
      throw new BadRequestException(
        'Trainee profile must be provisioned with TRAINEE role',
      );
    }

    if (dto.role === AccountRole.ADMIN) {
      throw new ForbiddenException(
        'This endpoint cannot create ADMIN accounts',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const accountRepo = manager.getRepository(AccountEntity);
      const trainerRepo = manager.getRepository(TrainerProfileEntity);
      const traineeRepo = manager.getRepository(TraineeProfileEntity);

      const email = dto.email.trim();
      const existing = await accountRepo.findOne({ where: { email } });
      if (existing) {
        throw new BadRequestException(
          'Email is already used by another account',
        );
      }

      if (profileType === 'trainer') {
        const trainer = await trainerRepo.findOne({
          where: { id: profileId, isActive: true },
        });
        if (!trainer)
          throw new NotFoundException('Trainer profile not found or deleted');
        if (trainer.accountId)
          throw new BadRequestException('Trainer already has an account');

        const passwordHash = await bcrypt.hash(dto.password, 10);

        const acc = accountRepo.create({
          email,
          passwordHash,
          role: AccountRole.TRAINER,
          status: dto.status,
          trainerProfileId: trainer.id,
          traineeProfileId: null,
          linkedAt: new Date(),
          profileBeforeLink: beforeLink('trainer', trainer),
        });

        let saved: AccountEntity;
        try {
          saved = await accountRepo.save(acc);
        } catch {
          throw new BadRequestException(
            'Cannot create account (email may already exist)',
          );
        }

        await trainerRepo.update({ id: trainer.id }, { accountId: saved.id });

        return saved;
      }

      if (profileType === 'trainee') {
        const trainee = await traineeRepo.findOne({
          where: { id: profileId, isActive: true },
        });
        if (!trainee)
          throw new NotFoundException('Trainee profile not found or deleted');
        if (trainee.accountId)
          throw new BadRequestException('Trainee already has an account');

        const passwordHash = await bcrypt.hash(dto.password, 10);

        const acc = accountRepo.create({
          email,
          passwordHash,
          role: AccountRole.TRAINEE,
          status: dto.status,
          traineeProfileId: trainee.id,
          trainerProfileId: null,
          linkedAt: new Date(),
          profileBeforeLink: beforeLink('trainee', trainee),
        });

        let saved: AccountEntity;
        try {
          saved = await accountRepo.save(acc);
        } catch {
          throw new BadRequestException(
            'Cannot create account (email may already exist)',
          );
        }

        await traineeRepo.update({ id: trainee.id }, { accountId: saved.id });

        return saved;
      }

      throw new BadRequestException('Invalid profile type');
    });
  }
}

/** The profile as it is now, before its account's first login changes it. */
function beforeLink(
  profileType: ProfileBeforeLink['profileType'],
  profile: TraineeProfileEntity | TrainerProfileEntity,
): ProfileBeforeLink {
  return {
    profileType,
    profileId: profile.id,
    details: profileDetails(profile),
  };
}
