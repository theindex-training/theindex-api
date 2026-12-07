import { EntityManager } from 'typeorm';
import { ScheduleSlotEntity } from '../schedules/schedule.entity';
import { WorkoutEntity } from './workout.entity';

/**
 * What saving a workout did to its day's trainings (`scheduleLink` in the answers of
 * `POST /api/workouts` and of a `PATCH` that moves it to another day):
 * - `LINKED`: it is the day's only workout, so it went on the day's trainings without one
 *   (`trainings`), in every gym, drafts included.
 * - `NO_TRAININGS`: no week has trainings on that day yet; a week created later takes it.
 * - `OTHER_WORKOUTS`: the day has another workout too, so only a trainer knows which training
 *   follows which; none was changed.
 */
export type ScheduleLinkStatus = 'LINKED' | 'NO_TRAININGS' | 'OTHER_WORKOUTS';

export interface LinkedTraining {
  id: string;
  gym: { id: string; name: string };
  startTime: string;
  endTime: string;
}

export interface ScheduleLink {
  date: string;
  status: ScheduleLinkStatus;
  trainings: LinkedTraining[];
}

/**
 * Holds the lock of a gym-local day's workouts for the rest of the transaction. Saving a workout
 * on the day and creating a week with the day take it, so a workout and a week saved at the same
 * moment, or two workouts of one day, can't miss each other.
 */
export async function lockWorkoutDays(
  m: EntityManager,
  dates: string[],
): Promise<void> {
  for (const date of [...new Set(dates)].sort()) {
    await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `workout-day:${date}`,
    ]);
  }
}

/**
 * Puts a workout just saved on `date` on that day's trainings that have none, when it is the
 * day's only workout: the rule a new week follows (`onlyWorkoutByDay`), so the order in which
 * the week and the workout are made doesn't matter. Trainings that already have a workout (one a
 * trainer chose) are never changed. Every day counts, today and past days included.
 *
 * Null without the schedules module (as in some test setups).
 */
export async function linkToDayTrainings(
  m: EntityManager,
  workoutId: string,
  date: string,
): Promise<ScheduleLink | null> {
  if (!m.connection.hasMetadata(ScheduleSlotEntity)) return null;
  await lockWorkoutDays(m, [date]);

  const answer = (
    status: ScheduleLinkStatus,
    trainings: LinkedTraining[] = [],
  ): ScheduleLink => ({ date, status, trainings });

  if (!(await m.exists(ScheduleSlotEntity, { where: { date } }))) {
    return answer('NO_TRAININGS');
  }
  const others = await m
    .createQueryBuilder(WorkoutEntity, 'w')
    .where('w.date = :date', { date })
    .andWhere('w.id <> :workoutId', { workoutId })
    .getCount();
  if (others) return answer('OTHER_WORKOUTS');

  const result = await m
    .createQueryBuilder()
    .update(ScheduleSlotEntity)
    .set({ workoutId })
    .where('"date" = :date', { date })
    .andWhere('"workoutId" IS NULL')
    .returning(['id'])
    .execute();
  // A training of the day can only name one of the day's workouts, so with no other workout the
  // ones not filled here already have this one (none, in practice).
  const rows = result.raw as { id: string }[];
  if (!rows.length) return answer('LINKED');

  const slots = await m
    .createQueryBuilder(ScheduleSlotEntity, 's')
    .innerJoinAndSelect('s.week', 'week')
    .innerJoinAndSelect('week.gym', 'gym')
    .innerJoinAndSelect('s.trainingTime', 'time')
    .where('s.id IN (:...ids)', { ids: rows.map((row) => row.id) })
    .orderBy('gym.name', 'ASC')
    .addOrderBy('time.startTime', 'ASC')
    .addOrderBy('time.endTime', 'ASC')
    .addOrderBy('s.id', 'ASC')
    .getMany();
  return answer(
    'LINKED',
    slots.map((slot) => ({
      id: slot.id,
      gym: { id: slot.week!.gym!.id, name: slot.week!.gym!.name },
      startTime: slot.trainingTime!.startTime,
      endTime: slot.trainingTime!.endTime,
    })),
  );
}
