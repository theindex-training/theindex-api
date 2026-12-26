import { normalizePhone, socialLinksPatch } from '../common/utils/contact.util';
import { homeGymId } from '../gym-locations/home-gym.util';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  blockAccountsOfDeletedProfiles,
  unblockAccountOfProfile,
} from '../accounts/profile-block';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { EntityManager, Repository } from 'typeorm';
import { TrainerAssignments, trainerAssignments } from '../schedules/upcoming';
import { CreateTrainerDto } from './dto/create-trainer.dto';
import { UpdateTrainerDto } from './dto/update-trainer.dto';
import { TrainerProfileEntity } from './trainer-profile.entity';

@Injectable()
export class TrainerProfilesService {
  constructor(
    @InjectRepository(TrainerProfileEntity)
    private readonly trainerRepo: Repository<TrainerProfileEntity>,
    private readonly photos: ProfilePhotosService,
  ) {}

  async list(active?: boolean) {
    const where = active === undefined ? {} : { isActive: active };
    return this.trainerRepo.find({ where, order: { name: 'ASC' } });
  }

  /** The list as `GET /api/trainers` answers it: each trainer with `photoUrl` (or null). */
  async listWithPhotos(active?: boolean) {
    return this.withPhotos(await this.list(active));
  }

  /** One trainer as `GET /api/trainers/:id` answers it, with `photoUrl` (or null). */
  async getWithPhoto(id: string) {
    const [trainer] = await this.withPhotos([await this.getById(id)]);
    return trainer;
  }

  /** Adds each trainer's profile photo thumbnail (`photoUrl`, null without one). */
  private async withPhotos(trainers: TrainerProfileEntity[]) {
    const photos = await this.photos.thumbnails({
      traineeProfileIds: [],
      trainerProfileIds: trainers.map((t) => t.id),
    });
    return trainers.map((t) => ({
      ...t,
      photoUrl: photos.trainer.get(t.id) ?? null,
    }));
  }

  async getById(id: string) {
    const trainer = await this.trainerRepo.findOne({ where: { id } });
    if (!trainer) throw new NotFoundException('Trainer not found');
    return trainer;
  }

  async create(dto: CreateTrainerDto) {
    // Optional uniqueness check for accountId (DB has unique index but this gives nicer error)
    if (dto.accountId) {
      const existing = await this.trainerRepo.findOne({
        where: { accountId: dto.accountId },
      });
      if (existing)
        throw new BadRequestException(
          'This account is already linked to another trainer',
        );
    }

    const primaryGymId = await homeGymId(
      this.trainerRepo.manager,
      dto.primaryGymId,
    );

    const trainer = this.trainerRepo.create({
      primaryGymId: primaryGymId ?? null,
      name: dto.name.trim(),
      nickname: dto.nickname?.trim() ?? null,
      accountId: dto.accountId ?? null,
      isActive: true,
      phone: dto.phone ? normalizePhone(dto.phone) : null,
      instagram: null,
      facebook: null,
      tiktok: null,
      ...socialLinksPatch(dto),
    });

    return this.trainerRepo.save(trainer);
  }

  async update(id: string, dto: UpdateTrainerDto) {
    const trainer = await this.getById(id);

    if (dto.name !== undefined) trainer.name = dto.name.trim();

    if (dto.nickname !== undefined) {
      trainer.nickname = dto.nickname === null ? null : dto.nickname.trim();
    }

    if (dto.phone !== undefined) {
      trainer.phone = dto.phone === null ? null : normalizePhone(dto.phone);
    }

    Object.assign(trainer, socialLinksPatch(dto));

    if (dto.primaryGymId !== undefined) {
      trainer.primaryGymId =
        (await homeGymId(this.trainerRepo.manager, dto.primaryGymId)) ?? null;
    }

    if (dto.accountId !== undefined) {
      // allow unlink: null
      const nextAccountId = dto.accountId === null ? null : dto.accountId;

      if (nextAccountId) {
        const existing = await this.trainerRepo.findOne({
          where: { accountId: nextAccountId },
        });
        if (existing && existing.id !== trainer.id) {
          throw new BadRequestException(
            'This account is already linked to another trainer',
          );
        }
      }

      trainer.accountId = nextAccountId;
    }

    return this.trainerRepo.save(trainer);
  }

  /** What someone else must take over before the trainer can be deleted. */
  async assignments(id: string): Promise<TrainerAssignments> {
    await this.getById(id);
    return trainerAssignments(this.trainerRepo.manager, id);
  }

  /**
   * Deletes the trainer: hidden wherever people are listed or picked, with their attendance and
   * payouts kept (a report still pays them). Refused (409) while they lead an upcoming training or
   * are in a weekly template (`assignments`). Their account can't sign in (`profile-block.ts`).
   */
  async remove(id: string) {
    return this.trainerRepo.manager.transaction(async (m) => {
      const trainer = await this.lock(m, id);
      if (!trainer.isActive) return trainer;
      const { trainings, template } = await trainerAssignments(m, id);
      if (trainings.length || template.length) {
        throw new ConflictException(
          'This trainer still has upcoming trainings or a place in a weekly template. Give them to another trainer first.',
        );
      }
      trainer.isActive = false;
      const saved = await m.save(trainer);
      await blockAccountsOfDeletedProfiles(m, id);
      return saved;
    });
  }

  /** Brings a deleted trainer back; their account can sign in again if deleting blocked it. */
  async restore(id: string) {
    return this.trainerRepo.manager.transaction(async (m) => {
      const trainer = await this.lock(m, id);
      if (trainer.isActive) return trainer;
      trainer.isActive = true;
      const saved = await m.save(trainer);
      await unblockAccountOfProfile(m, id);
      return saved;
    });
  }

  private async lock(m: EntityManager, id: string) {
    const trainer = await m.findOne(TrainerProfileEntity, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!trainer) throw new NotFoundException('Trainer not found');
    return trainer;
  }

  /** Deletes the profile for good (no route does), and its profile photo's files with it. */
  async hardDelete(id: string) {
    const trainer = await this.getById(id);
    await this.photos.deleteWithProfile({ trainerProfileId: trainer.id }, (m) =>
      m.remove(trainer),
    );
    return { deleted: true };
  }
}
