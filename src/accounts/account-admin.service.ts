import { NotificationType } from '../notifications/notification-type.enum';
import { FeedService } from '../feed/feed.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { EntityManager, In, Repository } from 'typeorm';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { violatedUniqueIndex } from '../common/utils/db-errors';
import { containsPattern } from '../common/utils/like.util';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { GymSubscriptionEntity } from '../gym-subscriptions/gym-subscription.entity';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { AccountEntity } from './account.entity';
import {
  AccountLinkFilter,
  AccountView,
  accountView,
  isLinked,
  Named,
  ProfileType,
  registrationRefs,
} from './account-view';
import { RelinkAccountDto, UnlinkAccountDto } from './dto/correct-link.dto';
import { LinkAccountDto } from './dto/link-account.dto';
import { ListAccountsQueryDto } from './dto/list-accounts.query.dto';
import {
  LinkPeriod,
  ProfileActivity,
  ProfileActivityService,
  ProfileRef,
} from './profile-activity.service';
import {
  applyProfileDetails,
  profileDetails,
  ProfileDetails,
} from './profile-details';

/** What an admin needs to correct a wrong connection. */
export type AccountCorrection = {
  profileId: string;
  profileType: ProfileType;
  /** Null for accounts connected before this was kept. */
  linkedAt: Date | null;
  /** Connecting the account created the profile, so there are no earlier details. */
  createdByLink: boolean;
  /** What the profile stores now. */
  current: ProfileDetails;
  /** What it stored before the account was connected; null when that isn't known. */
  before: ProfileDetails | null;
  /** What the person did on the profile since. */
  activity: ProfileActivity;
};

/**
 * The admin's Accounts page: the accounts (self-registered ones waiting to be connected first),
 * connecting an account to a trainee or trainer profile, correcting a wrong connection, and
 * deleting an account that isn't connected.
 */
@Injectable()
export class AccountAdminService {
  constructor(
    @InjectRepository(AccountEntity)
    private readonly repo: Repository<AccountEntity>,
    private readonly photos: ProfilePhotosService,
    private readonly notifications: NotificationsService,
    private readonly feed: FeedService,
    private readonly activity: ProfileActivityService,
  ) {}

  async list(query: ListAccountsQueryDto): Promise<AccountView[]> {
    const link: AccountLinkFilter = query.link ?? 'unlinked';
    const qb = this.repo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.traineeProfile', 'tp')
      .leftJoinAndSelect('a.trainerProfile', 'trp')
      .orderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'ASC');

    if (link === 'unlinked') {
      qb.where('a.traineeProfileId IS NULL')
        .andWhere('a.trainerProfileId IS NULL')
        .andWhere('a.role != :admin', { admin: AccountRole.ADMIN });
    } else if (link === 'linked') {
      qb.where(
        '(a.traineeProfileId IS NOT NULL OR a.trainerProfileId IS NOT NULL)',
      );
    }

    const term = query.search?.trim();
    if (term) {
      qb.andWhere(
        `(a.email ILIKE :q ESCAPE '\\'
          OR a.registration->>'name' ILIKE :q ESCAPE '\\'
          OR a.registration->>'phone' ILIKE :q ESCAPE '\\'
          OR tp.name ILIKE :q ESCAPE '\\'
          OR trp.name ILIKE :q ESCAPE '\\')`,
        { q: containsPattern(term) },
      );
    }

    return this.views(await qb.getMany());
  }

  async details(id: string): Promise<AccountView> {
    const [view] = await this.views([await this.load(this.repo.manager, id)]);
    return view;
  }

  /**
   * Connects the account to a profile: an existing active one without an account, or a new one.
   * The profile stores the fields the admin sent, and the account takes the profile's role.
   */
  async link(id: string, dto: LinkAccountDto): Promise<AccountView> {
    try {
      await this.repo.manager.transaction(async (m) => {
        const acc = await this.lockAccount(m, id);
        if (acc.role === AccountRole.ADMIN) {
          throw new BadRequestException(
            'Admin accounts cannot be connected to a profile',
          );
        }
        if (isLinked(acc)) {
          throw new ConflictException(
            'Account is already connected to a profile',
          );
        }
        await this.connect(m, acc, dto);
        await this.feed.memberJoined(m, acc.id);
        // Done, whichever admin did it: read for every admin.
        await this.notifications.resolve(
          m,
          NotificationType.ACCOUNT_WAITING,
          acc.id,
        );
      });
    } catch (error) {
      throw profileTaken(error, dto.profileType);
    }

    return this.details(id);
  }

  /** What correcting the account's connection starts from. */
  async correction(id: string): Promise<AccountCorrection> {
    const m = this.repo.manager;
    const acc = await this.load(m, id);
    const profile = linkedProfile(acc);
    if (!profile) {
      throw new ConflictException('Account is not connected to a profile');
    }
    return {
      profileId: profile.id,
      profileType: profile.type,
      linkedAt: acc.linkedAt,
      createdByLink:
        acc.profileBeforeLink?.profileId === profile.id &&
        !acc.profileBeforeLink.details,
      current: profileDetails((acc.traineeProfile ?? acc.trainerProfile)!),
      before: detailsBefore(acc, profile),
      activity: await this.activity.summary(m, profile, linkPeriod(acc)),
    };
  }

  /**
   * Corrects a wrong connection in one step: the account leaves its profile, which gets the
   * details the admin sent (`previous`), and is connected to another one as `link` does. What the
   * person did on the wrong profile moves along (`ProfileActivityService`). Their tokens name the
   * wrong profile, so `JwtAuthGuard` signs them out.
   */
  async relink(id: string, dto: RelinkAccountDto): Promise<AccountView> {
    try {
      const { files, from, to } = await this.repo.manager.transaction(
        async (m) => {
          const acc = await this.lockAccount(m, id);
          if (dto.profileId === dto.currentProfileId) {
            throw new ConflictException(
              'Account is already connected to this profile',
            );
          }
          const { from, period } = await this.disconnect(m, acc, dto);
          const to = await this.connect(m, acc, dto);
          const { moved, files } = await this.activity.move(
            m,
            acc.id,
            from,
            to,
            period,
          );
          acc.profileBeforeLink = { ...acc.profileBeforeLink!, moved };
          await m.save(acc);
          return { files, from, to };
        },
      );
      await this.activity.finish(files, [from, to]);
    } catch (error) {
      throw profileTaken(error, dto.profileType);
    }
    return this.details(id);
  }

  /**
   * Disconnects the account, which then waits to be connected again, as after registering. The
   * profile gets the details the admin sent (`previous`).
   */
  async unlink(id: string, dto: UnlinkAccountDto): Promise<AccountView> {
    const { files, from } = await this.repo.manager.transaction(async (m) => {
      const acc = await this.lockAccount(m, id);
      const { from, period } = await this.disconnect(m, acc, dto);
      acc.role = AccountRole.TRAINEE;
      acc.traineeProfileId = null;
      acc.trainerProfileId = null;
      acc.linkedAt = null;
      acc.profileBeforeLink = null;
      await m.save(acc);
      return { files: await this.activity.leave(m, id, from, period), from };
    });
    await this.activity.finish(files, [from]);
    return this.details(id);
  }

  /** Deletes an account for good; only one that was never connected (or was disconnected). */
  async deletePermanently(id: string) {
    return this.repo.manager.transaction(async (m) => {
      const acc = await this.lockAccount(m, id);
      if (acc.role === AccountRole.ADMIN) {
        throw new ConflictException('Admin accounts cannot be deleted');
      }
      const profileSideLinks =
        (await m.count(TraineeProfileEntity, { where: { accountId: id } })) +
        (await m.count(TrainerProfileEntity, { where: { accountId: id } }));
      if (isLinked(acc) || profileSideLinks > 0) {
        throw new ConflictException(
          'Only an account that is not connected to a profile can be deleted permanently',
        );
      }
      await m.delete(AccountEntity, { id });
      await this.notifications.remove(
        m,
        [NotificationType.ACCOUNT_WAITING],
        id,
      );
      return { id, deleted: true };
    });
  }

  private async load(m: EntityManager, id: string) {
    const acc = await m.findOne(AccountEntity, {
      where: { id },
      relations: { traineeProfile: true, trainerProfile: true },
    });
    if (!acc) throw new NotFoundException('Account not found');
    return acc;
  }

  private async views(accounts: AccountEntity[]): Promise<AccountView[]> {
    const refs = registrationRefs(accounts);
    const m = this.repo.manager;
    const [gymSubscriptions, gyms] = await Promise.all([
      refs.gymSubscriptionIds.length
        ? m.find(GymSubscriptionEntity, {
            where: { id: In(refs.gymSubscriptionIds) },
          })
        : [],
      refs.gymIds.length
        ? m.find(GymLocationEntity, { where: { id: In(refs.gymIds) } })
        : [],
    ]);
    const byId = (rows: Named[]) =>
      new Map(rows.map((r) => [r.id, { id: r.id, name: r.name }]));
    const lookups = {
      gymSubscriptions: byId(gymSubscriptions),
      gyms: byId(gyms),
      photos: await this.photos.thumbnails({
        traineeProfileIds: accounts
          .map((a) => a.traineeProfileId)
          .filter((id): id is string => !!id),
        trainerProfileIds: accounts
          .map((a) => a.trainerProfileId)
          .filter((id): id is string => !!id),
      }),
    };
    return accounts.map((acc) => accountView(acc, lookups));
  }

  /**
   * Puts the account on the profile the admin picked (an active one without an account) or on a
   * new one, with the details they decided, and remembers what the profile had before.
   */
  private async connect(
    m: EntityManager,
    acc: AccountEntity,
    dto: LinkAccountDto,
  ): Promise<ProfileRef> {
    const type = dto.profileType;
    const profile = await this.profileToLink(m, type, dto.profileId);
    const details = dto.profileId ? profileDetails(profile) : null;
    await applyProfileDetails(m, profile, dto);
    profile.accountId = acc.id;
    await m.save(profile);

    acc.role = type === 'trainee' ? AccountRole.TRAINEE : AccountRole.TRAINER;
    acc.traineeProfileId = type === 'trainee' ? profile.id : null;
    acc.trainerProfileId = type === 'trainer' ? profile.id : null;
    if (acc.blockedWithProfile) {
      // Only its deleted profile kept it blocked, and it now has another one.
      acc.status = AccountStatus.ACTIVE;
      acc.blockedWithProfile = false;
    }
    acc.linkedAt = new Date();
    acc.profileBeforeLink = {
      profileType: type,
      profileId: profile.id,
      details,
    };
    await m.save(acc);
    return { type, id: profile.id };
  }

  private async profileToLink(
    m: EntityManager,
    type: ProfileType,
    profileId: string | undefined,
  ): Promise<TraineeProfileEntity | TrainerProfileEntity> {
    const contacts = {
      nickname: null,
      phone: null,
      instagram: null,
      facebook: null,
      tiktok: null,
      isActive: true,
    };
    if (!profileId) {
      return type === 'trainee'
        ? m.create(TraineeProfileEntity, {
            ...contacts,
            gymSubscriptionId: null,
            preferredGymId: null,
          })
        : m.create(TrainerProfileEntity, { ...contacts, primaryGymId: null });
    }
    const found = await this.lockProfile(m, { type, id: profileId });
    const name = type === 'trainee' ? 'Trainee' : 'Trainer';
    if (!found) throw new NotFoundException(`${name} not found`);
    if (!found.isActive) {
      throw new BadRequestException(`${name} profile is deleted`);
    }
    if (found.accountId) {
      throw new ConflictException(`This ${type} already has an account`);
    }
    return found;
  }

  private lockProfile(
    m: EntityManager,
    { type, id }: ProfileRef,
  ): Promise<TraineeProfileEntity | TrainerProfileEntity | null> {
    const options = {
      where: { id },
      lock: { mode: 'pessimistic_write' as const },
    };
    return type === 'trainee'
      ? m.findOne(TraineeProfileEntity, options)
      : m.findOne(TrainerProfileEntity, options);
  }

  /**
   * Takes the account off its profile, which gets the details the admin sent. The caller saves
   * the account. Returns the profile and what on it is the person's.
   */
  private async disconnect(
    m: EntityManager,
    acc: AccountEntity,
    dto: UnlinkAccountDto,
  ): Promise<{ from: ProfileRef; period: LinkPeriod }> {
    if (acc.role === AccountRole.ADMIN) {
      throw new BadRequestException(
        "An admin account's profile cannot be changed",
      );
    }
    const from = linkedProfile(acc);
    if (!from) {
      throw new ConflictException('Account is not connected to a profile');
    }
    if (from.id !== dto.currentProfileId) {
      throw new ConflictException(
        'The account was connected to another profile meanwhile. Reload it and try again.',
      );
    }
    const profile = (await this.lockProfile(m, from))!;
    if (dto.previous) {
      const before = detailsBefore(acc, from);
      await applyProfileDetails(m, profile, dto.previous, [
        profileDetails(profile),
        ...(before ? [before] : []),
      ]);
    }
    if (profile.accountId === acc.id) profile.accountId = null;
    await m.save(profile);
    return { from, period: linkPeriod(acc) };
  }

  private async lockAccount(m: EntityManager, id: string) {
    const acc = await m.findOne(AccountEntity, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!acc) throw new NotFoundException('Account not found');
    return acc;
  }
}

function linkedProfile(acc: AccountEntity): ProfileRef | null {
  if (acc.traineeProfileId) {
    return { type: 'trainee', id: acc.traineeProfileId };
  }
  return acc.trainerProfileId
    ? { type: 'trainer', id: acc.trainerProfileId }
    : null;
}

/** An account connected before `linkedAt` was kept did nothing before it existed. */
const linkPeriod = (acc: AccountEntity): LinkPeriod => ({
  since: acc.linkedAt ?? acc.createdAt,
  ids: acc.profileBeforeLink?.moved ?? [],
});

function detailsBefore(acc: AccountEntity, profile: ProfileRef) {
  const before = acc.profileBeforeLink;
  return before?.profileId === profile.id ? before.details : null;
}

/** A concurrent link of the same profile: the unique indexes decide. */
function profileTaken(error: unknown, type: ProfileType): unknown {
  return violatedUniqueIndex(error)
    ? new ConflictException(`This ${type} already has an account`)
    : error;
}
