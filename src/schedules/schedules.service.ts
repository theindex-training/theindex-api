import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import {
  Between,
  EntityManager,
  In,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { toGymLocalDate } from '../attendance/attendance-timezone.util';
import { AttendanceEntity } from '../attendance/attendance.entity';
import { SubscriptionStatus } from '../common/enums/subscription-status.enum';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { SubscriptionEntity } from '../subscriptions/subscription.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import { WorkoutEntity } from '../workouts/workout.entity';
import { lockWorkoutDays } from '../workouts/workout-schedule-link';
import {
  CreateScheduleSlotDto,
  CreateScheduleWeekDto,
  CreateTemplateSlotDto,
  DayRangeQueryDto,
  ScheduleTrainingTimeDto,
  ScheduleWeekQueryDto,
  UpdateScheduleSlotDto,
  UpdateTemplateSlotDto,
} from './dto/schedule.dto';
import {
  ScheduleBookingEntity,
  ScheduleSlotEntity,
  ScheduleTemplateSlotEntity,
  ScheduleWeekEntity,
} from './schedule.entity';
import { ScheduleWeekStatus } from './enums/schedule-week-status.enum';
import {
  addDays,
  compareGymSlots,
  compareSlots,
  dayRangeProblem,
  onlyWorkoutByDay,
  firstEditableDate,
  isEditableDate,
  isWeekOver,
  weekDates,
  weekStartOf,
  weekdayOf,
} from './schedule-week';
import { slotEndsAt, slotStartsAt } from './booking-rules';
import {
  buildTrainingAttendees,
  buildTrainingBookings,
} from './training-bookings';

type SlotFields = {
  trainingTimeId?: string;
  trainingTime?: ScheduleTrainingTimeDto;
  trainerId?: string;
};

/** Today's gym-local date. Read on every call, so tests can freeze `Date`. */
export function today(): string {
  return toGymLocalDate(new Date());
}

/**
 * Gym schedule templates (ADMIN) and the real weeks created from them (ADMIN and TRAINER).
 * A week starts as a draft only staff see, and trainees see it once it is published.
 * Days up to today are read-only in a week; the template has no dates.
 */
@Injectable()
export class SchedulesService {
  constructor(
    @InjectRepository(ScheduleTemplateSlotEntity)
    private readonly templateRepo: Repository<ScheduleTemplateSlotEntity>,
    @InjectRepository(ScheduleWeekEntity)
    private readonly weekRepo: Repository<ScheduleWeekEntity>,
    @InjectRepository(ScheduleSlotEntity)
    private readonly slotRepo: Repository<ScheduleSlotEntity>,
    private readonly photos: ProfilePhotosService,
  ) {}

  // ---- template ----

  async template(gymId: string) {
    const gym = await this.gym(gymId);
    const slots = await this.templateRepo.find({
      where: { gymId },
      relations: { trainingTime: true, trainer: true },
    });
    return {
      gym: { id: gym.id, name: gym.name },
      slots: slots.map(presentTemplateSlot).sort(compareSlots),
    };
  }

  async addTemplateSlot(gymId: string, dto: CreateTemplateSlotDto) {
    await this.gym(gymId);
    const id = await this.templateRepo.manager.transaction(async (m) => {
      const trainingTimeId = await resolveTrainingTime(m, dto, true);
      await checkTrainer(m, dto.trainerId);
      const slot = await m.save(
        m.create(ScheduleTemplateSlotEntity, {
          gymId,
          weekday: dto.weekday,
          trainingTimeId: trainingTimeId!,
          trainerId: dto.trainerId,
        }),
      );
      return slot.id;
    });
    return this.templateSlot(id);
  }

  async updateTemplateSlot(id: string, dto: UpdateTemplateSlotDto) {
    await this.templateSlot(id);
    await this.templateRepo.manager.transaction(async (m) => {
      const changes: Partial<ScheduleTemplateSlotEntity> = {};
      const trainingTimeId = await resolveTrainingTime(m, dto, false);
      if (trainingTimeId) changes.trainingTimeId = trainingTimeId;
      if (dto.trainerId !== undefined) {
        await checkTrainer(m, dto.trainerId);
        changes.trainerId = dto.trainerId;
      }
      if (dto.weekday !== undefined) changes.weekday = dto.weekday;
      await m.update(
        ScheduleTemplateSlotEntity,
        { id },
        { ...changes, updatedAt: new Date() },
      );
    });
    return this.templateSlot(id);
  }

  async deleteTemplateSlot(id: string) {
    const result = await this.templateRepo.delete({ id });
    if (!result.affected) {
      throw new NotFoundException('Template slot not found');
    }
    return { deleted: true };
  }

  private async templateSlot(id: string) {
    const slot = await this.templateRepo.findOne({
      where: { id },
      relations: { trainingTime: true, trainer: true },
    });
    if (!slot) throw new NotFoundException('Template slot not found');
    return presentTemplateSlot(slot);
  }

  // ---- weeks ----

  /** A gym's week: its slots once created, or `week: null` and no slots before that. */
  async week(query: ScheduleWeekQueryDto) {
    const gym = await this.gym(query.gymId);
    const weekStart = weekStartOf(query.week ?? today());
    const week = await this.weekRepo.findOne({
      where: { gymId: gym.id, weekStart },
    });
    const slots = week ? await this.weekSlots(week.id) : [];
    return {
      gym: { id: gym.id, name: gym.name },
      weekStart,
      weekEnd: addDays(weekStart, 6),
      /** Slots before this day are read-only. */
      editableFrom: firstEditableDate(today()),
      week: week ? presentWeek(week) : null,
      slots,
    };
  }

  /**
   * Creates a gym's week from its template as a **draft**: every template slot becomes a dated
   * slot, past days included (they stay read-only). Trainees don't see it until it is published.
   * Refused for a week that is over, one that exists already, and a gym without a template.
   */
  async createWeek(dto: CreateScheduleWeekDto, accountId: string | null) {
    const gym = await this.gym(dto.gymId);
    const weekStart = weekStartOf(dto.week);
    if (isWeekOver(weekStart, today())) {
      throw new BadRequestException('This week is over');
    }
    try {
      await this.weekRepo.manager.transaction(async (m) => {
        const template = await m.find(ScheduleTemplateSlotEntity, {
          where: { gymId: gym.id },
        });
        if (!template.length) {
          throw new BadRequestException(
            'This gym has no schedule template yet',
          );
        }
        const week = await m.save(
          m.create(ScheduleWeekEntity, {
            gymId: gym.id,
            weekStart,
            createdByAccountId: accountId,
            status: ScheduleWeekStatus.DRAFT,
          }),
        );
        const dates = weekDates(weekStart);
        // A workout saved on one of these days meanwhile either comes before (and is read here)
        // or waits and finds the new trainings (`linkToDayTrainings`).
        await lockWorkoutDays(m, dates);
        const workouts = await m
          .createQueryBuilder(WorkoutEntity, 'w')
          .select(['w.id', 'w.date'])
          .where('w.date BETWEEN :from AND :to', {
            from: dates[0],
            to: dates[6],
          })
          .getMany();
        const onlyWorkout = onlyWorkoutByDay(workouts);
        await m.insert(
          ScheduleSlotEntity,
          template.map((slot) => {
            const date = dates[slot.weekday - 1];
            return {
              weekId: week.id,
              date,
              trainingTimeId: slot.trainingTimeId,
              trainerId: slot.trainerId,
              workoutId: onlyWorkout.get(date) ?? null,
            };
          }),
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('This week has already been created');
      }
      throw error;
    }
    return this.week({ gymId: gym.id, week: weekStart });
  }

  /**
   * Publishes a draft week: trainees see it and can book its trainings from now on. Once only;
   * a published week stays published (409 when it already is).
   */
  async publishWeek(weekId: string, accountId: string | null) {
    const week = await this.weekRepo.manager.transaction(async (m) => {
      const week = await lockWeek(m, weekId);
      if (week.status === ScheduleWeekStatus.PUBLISHED) {
        throw new ConflictException('This week is already published');
      }
      await m.update(
        ScheduleWeekEntity,
        { id: weekId },
        {
          status: ScheduleWeekStatus.PUBLISHED,
          publishedAt: new Date(),
          publishedByAccountId: accountId,
        },
      );
      return week;
    });
    return this.week({ gymId: week.gymId, week: week.weekStart });
  }

  /**
   * Discards a draft week with its trainings, so the week can be created again (e.g. after the
   * template changed). A published week can't be discarded (409): trainees may have booked it.
   */
  async deleteWeek(weekId: string) {
    await this.weekRepo.manager.transaction(async (m) => {
      const week = await lockWeek(m, weekId);
      if (week.status !== ScheduleWeekStatus.DRAFT) {
        throw new ConflictException(
          'A published week cannot be discarded, only changed',
        );
      }
      await m.delete(ScheduleWeekEntity, { id: weekId });
    });
    return { deleted: true };
  }

  async addSlot(weekId: string, dto: CreateScheduleSlotDto) {
    const week = await this.weekRepo.findOne({ where: { id: weekId } });
    if (!week) throw new NotFoundException('Schedule week not found');
    if (!weekDates(week.weekStart).includes(dto.date)) {
      throw new BadRequestException('The day must be in this week');
    }
    assertEditable(dto.date);
    const id = await this.slotRepo.manager.transaction(async (m) => {
      const trainingTimeId = await resolveTrainingTime(m, dto, true);
      await checkTrainer(m, dto.trainerId);
      await checkWorkout(m, dto.workoutId, dto.date);
      const slot = await m.save(
        m.create(ScheduleSlotEntity, {
          weekId,
          date: dto.date,
          trainingTimeId: trainingTimeId!,
          trainerId: dto.trainerId,
          workoutId: dto.workoutId ?? null,
        }),
      );
      return slot.id;
    });
    return this.slot(id);
  }

  async updateSlot(id: string, dto: UpdateScheduleSlotDto) {
    await this.slotRepo.manager.transaction(async (m) => {
      // Locked, so a booking can't slip in between the count below and the change.
      const slot = await lockSlot(m, id, 'pessimistic_write');
      assertEditable(slot.date);
      const changes: Partial<ScheduleSlotEntity> = {};
      const trainingTimeId = await resolveTrainingTime(m, dto, false);
      if (trainingTimeId && trainingTimeId !== slot.trainingTimeId) {
        if (await bookingCount(m, id)) {
          throw new ConflictException(
            'This training has bookings, so its time cannot change',
          );
        }
        changes.trainingTimeId = trainingTimeId;
      }
      if (dto.trainerId !== undefined) {
        await checkTrainer(m, dto.trainerId);
        changes.trainerId = dto.trainerId;
      }
      if (dto.workoutId !== undefined) {
        await checkWorkout(m, dto.workoutId, slot.date);
        changes.workoutId = dto.workoutId ?? null;
      }
      await m.update(
        ScheduleSlotEntity,
        { id },
        { ...changes, updatedAt: new Date() },
      );
    });
    return this.slot(id);
  }

  async deleteSlot(id: string) {
    await this.slotRepo.manager.transaction(async (m) => {
      // Locked, so a booking can't slip in between the count and the delete (and be deleted
      // with the training by the cascade).
      const slot = await lockSlot(m, id, 'pessimistic_write');
      assertEditable(slot.date);
      if (await bookingCount(m, id)) {
        throw new ConflictException(
          'This training has bookings, so it cannot be removed',
        );
      }
      await m.delete(ScheduleSlotEntity, { id });
    });
    return { deleted: true };
  }

  /**
   * One training of a week for staff: when and where, the trainer, its whole workout (as trainees
   * see it, plus its id), the trainees who booked it (with their profile photo's `photoUrl`) and
   * what is left of their subscriptions (`training-bookings.ts`: projected until attendance is
   * saved for the training, i.e. for the same trainee, gym and start time), and the `attendees`:
   * everyone with attendance saved for it, walk-ins included, with what is left now.
   */
  async training(id: string) {
    const m = this.slotRepo.manager;
    const slot = await this.slotRepo.findOne({
      where: { id },
      relations: {
        trainingTime: true,
        trainer: true,
        workout: true,
        week: { gym: true },
      },
    });
    if (!slot) throw new NotFoundException('Schedule slot not found');
    const gym = slot.week!.gym!;
    const startsAt = slotStartsAt(slot.date, slot.trainingTime!.startTime);
    const bookings = await m.find(ScheduleBookingEntity, {
      where: { slotId: id },
      relations: { trainee: true },
    });
    // Attendance counts for the training as on the dashboard (`trainings`): its gym and its
    // start, whoever the trainer, walk-ins included.
    const attendance = await m.find(AttendanceEntity, {
      where: { locationId: gym.id, trainedAt: startsAt },
      relations: { trainee: true, subscription: { plan: true } },
    });
    const bookedIds = new Set(bookings.map((b) => b.traineeId));
    const traineeIds = [
      ...new Set([...bookedIds, ...attendance.map((a) => a.traineeId)]),
    ];
    const subscriptions = traineeIds.length
      ? await m.find(SubscriptionEntity, {
          where: {
            traineeId: In(traineeIds),
            status: SubscriptionStatus.ACTIVE,
          },
          relations: { plan: true },
        })
      : [];
    const photos = await this.photos.thumbnails({
      traineeProfileIds: traineeIds,
      trainerProfileIds: [],
    });
    const previewSubscriptions = subscriptions.map((sub) => ({
      id: sub.id,
      traineeId: sub.traineeId,
      type: sub.type,
      planTitle: sub.plan.title,
      startsAt: sub.startsAt,
      endsAt: sub.endsAt,
      remainingCredits: sub.remainingCredits,
      createdAt: sub.createdAt,
    }));
    const saved = attendance.map((a) => ({
      traineeId: a.traineeId,
      name: a.trainee.name,
      nickname: a.trainee.nickname,
      isActive: a.trainee.isActive,
      paymentStatus: a.paymentStatus,
      subscription: a.subscription
        ? {
            type: a.subscription.type,
            planTitle: a.subscription.plan.title,
            endsAt: a.subscription.endsAt,
          }
        : null,
    }));
    // The trainee's profile photo thumbnail, null without one.
    const withPhoto = <T extends { traineeId: string }>(row: T) => ({
      ...row,
      photoUrl: photos.trainee.get(row.traineeId) ?? null,
    });

    return {
      ...presentSlot(slot, bookings.length),
      workout: await trainingWorkout(m, slot.workoutId),
      gym: { id: gym.id, name: gym.name },
      weekStart: slot.week!.weekStart,
      startsAt,
      trainees: buildTrainingBookings(
        bookings.map((b) => ({
          traineeId: b.traineeId,
          name: b.trainee!.name,
          nickname: b.trainee!.nickname,
          isActive: b.trainee!.isActive,
          bookedAt: b.createdAt,
        })),
        previewSubscriptions,
        saved.filter((a) => bookedIds.has(a.traineeId)),
        startsAt,
        new Date(),
      ).map(withPhoto),
      /** Who came: every trainee with attendance saved for the training, booked or not. */
      attendees: buildTrainingAttendees(
        saved,
        previewSubscriptions,
        bookedIds,
        new Date(),
      ).map(withPhoto),
    };
  }

  /**
   * The trainings of every active gym on a range of days (at most 14), drafts included, for the
   * staff's dashboard: each with its gym, when it starts and ends, how many booked, and its
   * attendance. Attendance counts for a training as on its page (`training`): rows of its gym
   * whose `trainedAt` is its start. `unregisteredTraineeIds` are the trainees who booked it, are
   * active and have no such row yet, in booking order: the ones Register attendance can tick.
   */
  async trainings(query: DayRangeQueryDto) {
    assertDayRange(query);
    const m = this.slotRepo.manager;
    const slots = await this.slotRepo.find({
      where: {
        date: Between(query.from, query.to),
        week: { gym: { isActive: true } },
      },
      relations: {
        trainingTime: true,
        trainer: true,
        workout: true,
        week: { gym: true },
      },
    });
    const ids = slots.map((s) => s.id);
    const startsAt = new Map(
      slots.map((s) => [s.id, slotStartsAt(s.date, s.trainingTime!.startTime)]),
    );
    const [counts, bookings, attendance] = ids.length
      ? await Promise.all([
          bookingCounts(m, ids),
          m.find(ScheduleBookingEntity, {
            where: { slotId: In(ids) },
            relations: { trainee: true },
            order: { createdAt: 'ASC' },
          }),
          m
            .createQueryBuilder(AttendanceEntity, 'a')
            .select(['a.id', 'a.traineeId', 'a.locationId', 'a.trainedAt'])
            .where('a.locationId IN (:...gymIds)', {
              gymIds: [...new Set(slots.map((s) => s.week!.gymId))],
            })
            .andWhere('a.trainedAt IN (:...starts)', {
              starts: [...startsAt.values()],
            })
            .getMany(),
        ])
      : [new Map<string, number>(), [], []];
    const attendedAt = new Map<string, Set<string>>();
    for (const row of attendance) {
      const key = attendanceKey(row.locationId, row.trainedAt);
      attendedAt.set(
        key,
        (attendedAt.get(key) ?? new Set()).add(row.traineeId),
      );
    }

    return {
      from: query.from,
      to: query.to,
      slots: slots
        .map((slot) => {
          const gym = slot.week!.gym!;
          const start = startsAt.get(slot.id)!;
          const attended =
            attendedAt.get(attendanceKey(gym.id, start)) ?? new Set<string>();
          return {
            ...presentSlot(slot, counts.get(slot.id) ?? 0),
            gym: { id: gym.id, name: gym.name },
            weekStart: slot.week!.weekStart,
            /** DRAFT: trainees don't see the week yet. */
            weekStatus: slot.week!.status,
            startsAt: start,
            endsAt: slotEndsAt(slot.date, slot.trainingTime!.endTime),
            /** Trainees with attendance saved for this training. */
            attendanceCount: attended.size,
            unregisteredTraineeIds: bookings
              .filter(
                (b) =>
                  b.slotId === slot.id &&
                  b.trainee!.isActive &&
                  !attended.has(b.traineeId),
              )
              .map((b) => b.traineeId),
          };
        })
        .sort(compareGymSlots),
    };
  }

  private async slot(id: string) {
    const slot = await this.slotRepo.findOne({
      where: { id },
      relations: {
        trainingTime: true,
        trainer: true,
        workout: true,
        week: true,
      },
    });
    if (!slot) throw new NotFoundException('Schedule slot not found');
    const m = this.slotRepo.manager;
    const [counts, attended] = await Promise.all([
      bookingCounts(m, [slot.id]),
      attendanceCounts(m, slot.week!.gymId, [slot]),
    ]);
    return {
      ...presentSlot(slot, counts.get(slot.id) ?? 0),
      attendanceCount: attended.get(slot.id) ?? 0,
    };
  }

  /**
   * A week's slots, each with how many booked it and `attendanceCount`: the trainees with
   * attendance saved for it, by the rule of the training's page and the dashboard (its gym and
   * `trainedAt` = its start, whoever the trainer, walk-ins included).
   */
  private async weekSlots(weekId: string) {
    const m = this.slotRepo.manager;
    const slots = await this.slotRepo.find({
      where: { weekId },
      relations: {
        trainingTime: true,
        trainer: true,
        workout: true,
        week: true,
      },
    });
    const [counts, attended] = await Promise.all([
      bookingCounts(
        m,
        slots.map((s) => s.id),
      ),
      slots.length
        ? attendanceCounts(m, slots[0].week!.gymId, slots)
        : new Map<string, number>(),
    ]);
    return slots
      .map((s) => ({
        ...presentSlot(s, counts.get(s.id) ?? 0),
        attendanceCount: attended.get(s.id) ?? 0,
      }))
      .sort(compareSlots);
  }

  private async gym(id: string) {
    const gym = await this.weekRepo.manager.findOne(GymLocationEntity, {
      where: { id },
    });
    if (!gym) throw new NotFoundException('Gym not found');
    return gym;
  }
}

/** 400 for a range of days that ends before it starts or covers more than 14 days. */
export function assertDayRange(query: DayRangeQueryDto) {
  const problem = dayRangeProblem(query.from, query.to);
  if (problem) throw new BadRequestException(problem);
}

function attendanceKey(gymId: string, trainedAt: Date) {
  return `${gymId}|${trainedAt.getTime()}`;
}

/**
 * How many trainees have attendance saved for each of a gym's slots: rows of the gym whose
 * `trainedAt` is the slot's start (whoever the trainer, walk-ins included), each trainee once.
 */
async function attendanceCounts(
  m: EntityManager,
  gymId: string,
  slots: ScheduleSlotEntity[],
): Promise<Map<string, number>> {
  const startsAt = new Map(
    slots.map((s) => [s.id, slotStartsAt(s.date, s.trainingTime!.startTime)]),
  );
  if (!startsAt.size) return new Map();
  const rows: { trainedAt: Date; count: string }[] = await m
    .createQueryBuilder(AttendanceEntity, 'a')
    .select('a.trainedAt', 'trainedAt')
    .addSelect('COUNT(DISTINCT a.traineeId)', 'count')
    .where('a.locationId = :gymId', { gymId })
    .andWhere('a.trainedAt IN (:...starts)', {
      starts: [...startsAt.values()],
    })
    .groupBy('a.trainedAt')
    .getRawMany();
  const byStart = new Map(
    rows.map((r) => [new Date(r.trainedAt).getTime(), Number(r.count)]),
  );
  return new Map(
    [...startsAt].map(([id, start]) => [id, byStart.get(start.getTime()) ?? 0]),
  );
}

/** Locks a week's row for the rest of the transaction, so publish and discard can't overlap. */
async function lockWeek(m: EntityManager, id: string) {
  const week = await m.findOne(ScheduleWeekEntity, {
    where: { id },
    lock: { mode: 'pessimistic_write' },
  });
  if (!week) throw new NotFoundException('Schedule week not found');
  return week;
}

function presentWeek(week: ScheduleWeekEntity) {
  return {
    id: week.id,
    createdAt: week.createdAt,
    /** DRAFT: only staff see it; PUBLISHED: trainees see and book it. */
    status: week.status,
    publishedAt: week.publishedAt,
  };
}

function assertEditable(date: string) {
  if (!isEditableDate(date, today())) {
    throw new BadRequestException(
      'Trainings of today and earlier days can no longer be changed',
    );
  }
}

/**
 * The training time a slot names: by id, or by its hours (an existing training time with the
 * same hours, else a new one). Returns null when neither is sent and none is `required`.
 */
async function resolveTrainingTime(
  m: EntityManager,
  fields: SlotFields,
  required: boolean,
): Promise<string | null> {
  if (fields.trainingTimeId && fields.trainingTime) {
    throw new BadRequestException(
      'Send either trainingTimeId or trainingTime, not both',
    );
  }
  if (fields.trainingTimeId) {
    const found = await m.exists(TrainingTimeEntity, {
      where: { id: fields.trainingTimeId },
    });
    if (!found) throw new BadRequestException('Unknown training time');
    return fields.trainingTimeId;
  }
  if (fields.trainingTime) {
    const { startTime, endTime } = fields.trainingTime;
    if (endTime <= startTime) {
      throw new BadRequestException('endTime must be after startTime');
    }
    const existing = await m
      .createQueryBuilder(TrainingTimeEntity, 't')
      .where('t.startTime = :startTime', { startTime })
      .andWhere('t.endTime = :endTime', { endTime })
      .orderBy('t.createdAt', 'ASC')
      .getOne();
    if (existing) return existing.id;
    const created = await m.save(
      m.create(TrainingTimeEntity, { startTime, endTime }),
    );
    return created.id;
  }
  if (required) {
    throw new BadRequestException('Send trainingTimeId or trainingTime');
  }
  return null;
}

/**
 * A trainer newly put on a slot must exist and not be deleted. Locked, so one being deleted
 * meanwhile (`TrainerProfilesService.remove`) can't end up with a training.
 */
async function checkTrainer(m: EntityManager, trainerId: string) {
  const trainer = await m.findOne(TrainerProfileEntity, {
    where: { id: trainerId },
    lock: { mode: 'pessimistic_read' },
  });
  if (!trainer) throw new BadRequestException('Unknown trainer');
  if (!trainer.isActive) throw new BadRequestException('Trainer is deleted');
}

/** A slot's workout must be one of the same day. */
async function checkWorkout(
  m: EntityManager,
  workoutId: string | null | undefined,
  date: string,
) {
  if (!workoutId) return;
  const workout = await m.findOne(WorkoutEntity, { where: { id: workoutId } });
  if (!workout) throw new BadRequestException('Unknown workout');
  if (workout.date !== date) {
    throw new BadRequestException("The workout must be on the training's day");
  }
}

/**
 * A training's whole workout, as both trainees and staff see it on a training's page: the title,
 * the summary and the exercises in order, with their descriptions and videos (never the source
 * PDF). Null when the training has no workout.
 */
export async function trainingWorkout(
  m: EntityManager,
  workoutId: string | null,
) {
  if (!workoutId) return null;
  const workout = await m
    .getRepository(WorkoutEntity)
    .createQueryBuilder('w')
    .leftJoinAndSelect('w.exercises', 'we')
    .leftJoinAndSelect('we.exercise', 'e')
    .where('w.id = :id', { id: workoutId })
    .orderBy('we.position', 'ASC')
    .getOne();
  if (!workout) return null;
  return {
    id: workout.id,
    title: workout.title,
    summary: workout.summary,
    exercises: [...workout.exercises]
      .sort((a, b) => a.position - b.position)
      .map(({ exercise }) => ({
        id: exercise!.id,
        name: exercise!.name,
        description: exercise!.description,
        videoUrl: exercise!.videoUrl,
      })),
  };
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === '23505'
  );
}

function presentTrainingTime(time: TrainingTimeEntity) {
  return { id: time.id, startTime: time.startTime, endTime: time.endTime };
}

function presentTrainer(trainer: TrainerProfileEntity) {
  return {
    id: trainer.id,
    name: trainer.name,
    nickname: trainer.nickname,
    isActive: trainer.isActive,
  };
}

function presentTemplateSlot(slot: ScheduleTemplateSlotEntity) {
  return {
    id: slot.id,
    weekday: slot.weekday,
    trainingTime: presentTrainingTime(slot.trainingTime!),
    trainer: presentTrainer(slot.trainer!),
  };
}

/**
 * Locks a week slot's row for the rest of the transaction. Staff changes that depend on its
 * bookings take it for update; a booking takes it for share, so the two wait for each other
 * while bookings of the same training don't.
 */
export async function lockSlot(
  m: EntityManager,
  id: string,
  mode: 'pessimistic_write' | 'pessimistic_read',
): Promise<ScheduleSlotEntity> {
  const slot = await m.findOne(ScheduleSlotEntity, {
    where: { id },
    lock: { mode },
  });
  if (!slot) throw new NotFoundException('Schedule slot not found');
  return slot;
}

/** How many trainees booked each of these trainings. */
export async function bookingCounts(
  m: EntityManager,
  slotIds: string[],
): Promise<Map<string, number>> {
  if (!slotIds.length) return new Map();
  const rows = await m
    .createQueryBuilder(ScheduleBookingEntity, 'b')
    .select('b.slotId', 'slotId')
    .addSelect('COUNT(*)', 'count')
    .where('b.slotId IN (:...slotIds)', { slotIds })
    .groupBy('b.slotId')
    .getRawMany<{ slotId: string; count: string }>();
  return new Map(rows.map((r) => [r.slotId, Number(r.count)]));
}

async function bookingCount(m: EntityManager, slotId: string) {
  return m.count(ScheduleBookingEntity, { where: { slotId } });
}

export function presentSlot(slot: ScheduleSlotEntity, bookedCount: number) {
  return {
    id: slot.id,
    date: slot.date,
    weekday: weekdayOf(slot.date),
    trainingTime: presentTrainingTime(slot.trainingTime!),
    trainer: presentTrainer(slot.trainer!),
    workout: slot.workout
      ? { id: slot.workout.id, title: slot.workout.title }
      : null,
    /** Trainees who booked it (a plan to come, not attendance). */
    bookedCount,
  };
}

export type TemplateSlotResponse = ReturnType<typeof presentTemplateSlot>;
export type ScheduleSlotResponse = ReturnType<typeof presentSlot>;
