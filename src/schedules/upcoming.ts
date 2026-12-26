import { EntityManager, In, MoreThanOrEqual } from 'typeorm';
import { toGymLocalDate } from '../attendance/attendance-timezone.util';
import { slotStartsAt } from './booking-rules';
import { firstEditableDate } from './schedule-week';
import {
  ScheduleBookingEntity,
  ScheduleSlotEntity,
  ScheduleTemplateSlotEntity,
} from './schedule.entity';

type Gym = { id: string; name: string };

/** What a trainer still leads: a trainer can't be deleted before someone else takes it over. */
export type TrainerAssignments = {
  /** Trainings of created weeks that haven't started, drafts included, soonest first. */
  trainings: {
    id: string;
    date: string;
    startTime: string;
    endTime: string;
    gym: Gym;
    weekStart: string;
    /** Today's trainings can't be changed any more: they can only be waited out. */
    editable: boolean;
  }[];
  /** Slots of the gyms' weekly templates, by gym, weekday and time. */
  template: {
    id: string;
    weekday: number;
    startTime: string;
    endTime: string;
    gym: Gym;
  }[];
};

/** Whether the booking's training (with its slot and training time loaded) hasn't started. */
export function isUpcomingBooking(booking: ScheduleBookingEntity): boolean {
  return isUpcoming(booking.slot!);
}

function isUpcoming(slot: ScheduleSlotEntity): boolean {
  return (
    slotStartsAt(slot.date, slot.trainingTime!.startTime).getTime() > Date.now()
  );
}

/** Cancels every booking the trainee has for a training that hasn't started. */
export async function cancelUpcomingBookings(
  m: EntityManager,
  traineeId: string,
): Promise<void> {
  const bookings = await m.find(ScheduleBookingEntity, {
    where: {
      traineeId,
      slot: { date: MoreThanOrEqual(toGymLocalDate(new Date())) },
    },
    relations: { slot: { trainingTime: true } },
  });
  const upcoming = bookings.filter(isUpcomingBooking);
  if (upcoming.length) {
    await m.delete(ScheduleBookingEntity, {
      id: In(upcoming.map((b) => b.id)),
    });
  }
}

export async function trainerAssignments(
  m: EntityManager,
  trainerId: string,
): Promise<TrainerAssignments> {
  const today = toGymLocalDate(new Date());
  const slots = await m.find(ScheduleSlotEntity, {
    where: { trainerId, date: MoreThanOrEqual(today) },
    relations: { trainingTime: true, week: { gym: true } },
  });
  const template = await m.find(ScheduleTemplateSlotEntity, {
    where: { trainerId },
    relations: { trainingTime: true, gym: true },
  });
  const gymOf = (gym: Gym): Gym => ({ id: gym.id, name: gym.name });
  return {
    trainings: slots
      .filter(isUpcoming)
      .map((s) => ({
        id: s.id,
        date: s.date,
        startTime: s.trainingTime!.startTime,
        endTime: s.trainingTime!.endTime,
        gym: gymOf(s.week!.gym!),
        weekStart: s.week!.weekStart,
        editable: s.date >= firstEditableDate(today),
      }))
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.startTime.localeCompare(b.startTime) ||
          a.gym.name.localeCompare(b.gym.name, 'bg'),
      ),
    template: template
      .map((s) => ({
        id: s.id,
        weekday: s.weekday,
        startTime: s.trainingTime!.startTime,
        endTime: s.trainingTime!.endTime,
        gym: gymOf(s.gym!),
      }))
      .sort(
        (a, b) =>
          a.gym.name.localeCompare(b.gym.name, 'bg') ||
          a.weekday - b.weekday ||
          a.startTime.localeCompare(b.startTime),
      ),
  };
}
