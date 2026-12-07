import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { ExerciseEntity } from '../exercises/exercise.entity';
import { MediaEntity } from '../media/media.entity';
import { MediaKind } from '../media/media-kind';
import { storedDocument } from '../media/media.service';
import { ScheduleSlotEntity } from '../schedules/schedule.entity';
import {
  CreateWorkoutDto,
  ListWorkoutsQueryDto,
  UpdateWorkoutDto,
} from './dto/workout.dto';
import { WorkoutEntity, WorkoutExerciseEntity } from './workout.entity';
import { linkToDayTrainings } from './workout-schedule-link';

/** Without a date range the list is the latest workouts, newest first. */
export const WORKOUTS_DEFAULT_LIMIT = 60;

/** Workouts of the day (ADMIN and TRAINER; trainees don't see them yet). */
@Injectable()
export class WorkoutsService {
  constructor(
    @InjectRepository(WorkoutEntity)
    private readonly repo: Repository<WorkoutEntity>,
  ) {}

  /** The workouts of a date range, by day and then as created; without one, the latest. */
  async list(query: ListWorkoutsQueryDto = {}) {
    const ranged = !!(query.from || query.to);
    const qb = this.repo
      .createQueryBuilder('w')
      .leftJoinAndSelect('w.exercises', 'we')
      .leftJoinAndSelect('we.exercise', 'e')
      .leftJoinAndSelect('w.sourcePdf', 'pdf')
      .orderBy('w.date', ranged ? 'ASC' : 'DESC')
      .addOrderBy('w.createdAt', 'ASC')
      .addOrderBy('we.position', 'ASC');
    if (query.from) qb.andWhere('w.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('w.date <= :to', { to: query.to });
    const workouts = await qb.getMany();
    return (ranged ? workouts : workouts.slice(0, WORKOUTS_DEFAULT_LIMIT)).map(
      present,
    );
  }

  async get(id: string) {
    const workout = await this.repo
      .createQueryBuilder('w')
      .leftJoinAndSelect('w.exercises', 'we')
      .leftJoinAndSelect('we.exercise', 'e')
      .leftJoinAndSelect('w.sourcePdf', 'pdf')
      .where('w.id = :id', { id })
      .orderBy('we.position', 'ASC')
      .getOne();
    if (!workout) throw new NotFoundException('Workout not found');
    return present(workout);
  }

  /**
   * Creates a workout. When it is its day's only workout it also goes on that day's trainings
   * without one (`scheduleLink` says what happened; see `linkToDayTrainings`).
   */
  async create(dto: CreateWorkoutDto, accountId: string | null) {
    const exerciseIds = dto.exerciseIds ?? [];
    await this.checkExercises(exerciseIds);
    await this.checkSourcePdf(dto.sourcePdfId);
    const { id, scheduleLink } = await this.repo.manager.transaction(
      async (m) => {
        const workout = await m.save(
          m.create(WorkoutEntity, {
            date: dto.date,
            title: dto.title || null,
            summary: dto.summary,
            sourcePdfId: dto.sourcePdfId ?? null,
            createdByAccountId: accountId,
          }),
        );
        await writeExercises(m, workout.id, exerciseIds);
        return {
          id: workout.id,
          scheduleLink: await linkToDayTrainings(m, workout.id, dto.date),
        };
      },
    );
    return { ...(await this.get(id)), scheduleLink };
  }

  /**
   * Updates the fields sent; `exerciseIds`, when sent, replaces the list. Moved to another day,
   * it leaves the old day's trainings and, as the new day's only workout, goes on its trainings
   * without one (`scheduleLink`; null when the day didn't change).
   */
  async update(id: string, dto: UpdateWorkoutDto) {
    if (!(await this.repo.exists({ where: { id } }))) {
      throw new NotFoundException('Workout not found');
    }
    if (dto.exerciseIds) await this.checkExercises(dto.exerciseIds);
    await this.checkSourcePdf(dto.sourcePdfId);
    const scheduleLink = await this.repo.manager.transaction(async (m) => {
      // Changes of one workout go one at a time: two moves at once to different days would
      // otherwise both clear the old links first, and the later one would keep the trainings
      // the earlier one just linked on its day.
      const current = await m.findOne(WorkoutEntity, {
        where: { id },
        select: { id: true, date: true },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current) throw new NotFoundException('Workout not found');
      const moved = dto.date !== undefined && dto.date !== current.date;
      const changes: Partial<WorkoutEntity> = {};
      if (dto.date !== undefined) {
        changes.date = dto.date;
        // A schedule's training follows a workout of its own day: moving the workout to another
        // day takes it off the trainings that named it. (Without the schedules module, as in
        // some test setups, there are none.)
        if (m.connection.hasMetadata(ScheduleSlotEntity)) {
          await m
            .createQueryBuilder()
            .update(ScheduleSlotEntity)
            .set({ workoutId: null })
            .where('"workoutId" = :id', { id })
            .andWhere('"date" <> :date', { date: dto.date })
            .execute();
        }
      }
      if (dto.title !== undefined) changes.title = dto.title || null;
      if (dto.summary !== undefined) changes.summary = dto.summary;
      if (dto.sourcePdfId !== undefined) {
        changes.sourcePdfId = dto.sourcePdfId ?? null;
      }
      // Always touch the row, so updatedAt also moves when only the exercises change.
      await m.update(
        WorkoutEntity,
        { id },
        { ...changes, updatedAt: new Date() },
      );
      if (dto.exerciseIds) await writeExercises(m, id, dto.exerciseIds);
      return moved && dto.date
        ? await linkToDayTrainings(m, id, dto.date)
        : null;
    });
    return { ...(await this.get(id)), scheduleLink };
  }

  async delete(id: string) {
    const result = await this.repo.delete({ id });
    if (!result.affected) throw new NotFoundException('Workout not found');
    return { deleted: true };
  }

  private async checkExercises(ids: string[]) {
    if (!ids.length) return;
    const found = await this.repo.manager.count(ExerciseEntity, {
      where: { id: In(ids) },
    });
    if (found !== ids.length) throw new BadRequestException('Unknown exercise');
  }

  /** A source PDF must be a stored workout PDF (not, say, an article image). */
  private async checkSourcePdf(id: string | null | undefined) {
    if (!id) return;
    const found = await this.repo.manager.exists(MediaEntity, {
      where: { id, kind: MediaKind.WORKOUT_PDF },
    });
    if (!found) throw new BadRequestException('Unknown source PDF');
  }
}

async function writeExercises(
  m: EntityManager,
  workoutId: string,
  ids: string[],
) {
  await m.delete(WorkoutExerciseEntity, { workoutId });
  if (ids.length) {
    await m.insert(
      WorkoutExerciseEntity,
      ids.map((exerciseId, position) => ({ workoutId, exerciseId, position })),
    );
  }
}

/** The workout as the API returns it: its exercises in order, with their names and videos. */
function present(workout: WorkoutEntity) {
  return {
    id: workout.id,
    date: workout.date,
    title: workout.title,
    summary: workout.summary,
    exercises: [...workout.exercises]
      .sort((a, b) => a.position - b.position)
      .map((link) => ({
        id: link.exercise!.id,
        name: link.exercise!.name,
        videoUrl: link.exercise!.videoUrl,
        isActive: link.exercise!.isActive,
      })),
    /** The PDF it was imported from, if any: GET /workouts/source-pdfs/:id gives the file. */
    sourcePdf: workout.sourcePdf ? storedDocument(workout.sourcePdf) : null,
    createdAt: workout.createdAt,
    updatedAt: workout.updatedAt,
  };
}

export type WorkoutResponse = ReturnType<typeof present>;
