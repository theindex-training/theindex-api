import { Injectable } from '@nestjs/common';
import { EntityManager, In, MoreThanOrEqual } from 'typeorm';
import { TraineeBadgeEntity } from '../badges/badge.entity';
import { BadgesService } from '../badges/badges.service';
import { BenchmarkResultEntity } from '../benchmarks/benchmark.entity';
import { FeedService } from '../feed/feed.service';
import {
  BADGE_NOTIFICATION_TYPES,
  NotificationType,
  SUBSCRIPTION_NOTIFICATION_TYPES,
} from '../notifications/notification-type.enum';
import { NotificationsService } from '../notifications/notifications.service';
import {
  PhotoOwner,
  ProfilePhotosService,
} from '../profile-photos/profile-photos.service';
import { slotStartsAt } from '../schedules/booking-rules';
import { ScheduleBookingEntity } from '../schedules/schedule.entity';
import type { ProfileType } from './account-view';

export type ProfileRef = { type: ProfileType; id: string };

/** Since when the account is connected, and what older things moved to the profile with it. */
export type LinkPeriod = { since: Date; ids: string[] };

/** What the person did in the app on the profile since their account was connected to it. */
export type ProfileActivity = {
  results: number;
  upcomingBookings: number;
  photo: boolean;
  claimedBadges: number;
};

/** What an account hears about its trainee profile: someone else's once it was the wrong one. */
const TRAINEE_NOTIFICATION_TYPES = [
  NotificationType.ATTENDANCE_REGISTERED,
  NotificationType.MONTHLY_CHALLENGE_STARTED,
  NotificationType.MONTHLY_CHALLENGE_LAST_WEEK,
  ...SUBSCRIPTION_NOTIFICATION_TYPES,
  ...BADGE_NOTIFICATION_TYPES,
];

/**
 * What a person left on a profile their account was wrongly connected to. Only the person signed
 * in as the profile books its trainings, logs its results, sets its photo and claims its badges
 * (staff can't), so everything of that kind since the connection is theirs. Attendance,
 * subscriptions and earned badges are the gym's records of the profile's own person, and stay.
 */
@Injectable()
export class ProfileActivityService {
  constructor(
    private readonly photos: ProfilePhotosService,
    private readonly badges: BadgesService,
    private readonly feed: FeedService,
    private readonly notifications: NotificationsService,
  ) {}

  async summary(
    m: EntityManager,
    profile: ProfileRef,
    period: LinkPeriod,
  ): Promise<ProfileActivity> {
    const trainee = profile.type === 'trainee';
    return {
      results: (await this.results(m, profile, period)).length,
      upcomingBookings: trainee
        ? (await this.bookings(m, profile.id, period)).filter(isUpcoming).length
        : 0,
      photo: !!(await this.photos.changedSince(m, photoOwner(profile), period)),
      claimedBadges: trainee
        ? await m.count(TraineeBadgeEntity, {
            where: {
              traineeId: profile.id,
              claimedAt: MoreThanOrEqual(period.since),
            },
          })
        : 0,
    };
  }

  /**
   * The account moves from one profile to another, and what the person did goes along: their
   * results (with their feed posts), photo and bookings. A trainer books nothing, so their
   * upcoming bookings are removed. Returns the ids of what moved, and the media items to delete
   * after the commit.
   */
  async move(
    m: EntityManager,
    accountId: string,
    from: ProfileRef,
    to: ProfileRef,
    period: LinkPeriod,
  ): Promise<{ moved: string[]; files: string[] }> {
    const moved = await this.results(m, from, period);
    await m.update(
      BenchmarkResultEntity,
      { id: In(moved) },
      {
        traineeProfileId: to.type === 'trainee' ? to.id : null,
        trainerProfileId: to.type === 'trainer' ? to.id : null,
      },
    );
    if (from.type === 'trainee') {
      if (to.type === 'trainee') {
        moved.push(...(await this.moveBookings(m, from.id, to.id, period)));
      } else {
        await this.removeUpcomingBookings(m, from.id, period);
      }
      await this.releaseTrainee(m, accountId, from.id, period);
    }
    const photo = await this.photos.moveSince(
      m,
      photoOwner(from),
      photoOwner(to),
      period,
    );
    if (photo.moved) moved.push(photo.moved);
    return { moved, files: photo.replaced };
  }

  /**
   * The account is disconnected, with nowhere for its activity to go: the photo and the upcoming
   * bookings are removed, the results stay on the profile without the person's posts about them.
   * Returns the media items to delete after the commit.
   */
  async leave(
    m: EntityManager,
    accountId: string,
    from: ProfileRef,
    period: LinkPeriod,
  ): Promise<string[]> {
    for (const id of await this.results(m, from, period)) {
      await this.feed.resultDeleted(m, id);
    }
    if (from.type === 'trainee') {
      await this.removeUpcomingBookings(m, from.id, period);
      await this.releaseTrainee(m, accountId, from.id, period);
    }
    return this.photos.removeSince(m, photoOwner(from), period);
  }

  /** After the commit: the replaced pictures' files, and the badges bookings count for. */
  async finish(mediaIds: string[], profiles: ProfileRef[]): Promise<void> {
    await this.photos.removeFiles(mediaIds);
    await this.badges.refreshTrainees(
      profiles.filter((p) => p.type === 'trainee').map((p) => p.id),
    );
  }

  /** The trainee's badges wait for their own person again, who also gets their own news. */
  private async releaseTrainee(
    m: EntityManager,
    accountId: string,
    traineeId: string,
    { since }: LinkPeriod,
  ) {
    await this.badges.unclaimSince(m, traineeId, accountId, since);
    await this.notifications.removeAllFor(
      m,
      accountId,
      TRAINEE_NOTIFICATION_TYPES,
    );
  }

  private async results(
    m: EntityManager,
    profile: ProfileRef,
    { since, ids }: LinkPeriod,
  ): Promise<string[]> {
    const owner = resultOwner(profile);
    const rows = await m.find(BenchmarkResultEntity, {
      select: { id: true },
      where: [
        { ...owner, createdAt: MoreThanOrEqual(since) },
        { ...owner, id: In(ids) },
      ],
    });
    return rows.map((r) => r.id);
  }

  private bookings(
    m: EntityManager,
    traineeId: string,
    { since, ids }: LinkPeriod,
  ) {
    return m.find(ScheduleBookingEntity, {
      where: [
        { traineeId, createdAt: MoreThanOrEqual(since) },
        { traineeId, id: In(ids) },
      ],
      relations: { slot: { trainingTime: true } },
    });
  }

  private async moveBookings(
    m: EntityManager,
    fromId: string,
    toId: string,
    period: LinkPeriod,
  ): Promise<string[]> {
    const bookings = await this.bookings(m, fromId, period);
    if (!bookings.length) return [];
    const taken = new Set(
      (
        await m.find(ScheduleBookingEntity, {
          where: { traineeId: toId, slotId: In(bookings.map((b) => b.slotId)) },
        })
      ).map((b) => b.slotId),
    );
    for (const booking of bookings) {
      if (taken.has(booking.slotId)) {
        await m.delete(ScheduleBookingEntity, { id: booking.id });
      } else {
        await m.update(
          ScheduleBookingEntity,
          { id: booking.id },
          { traineeId: toId },
        );
      }
    }
    return bookings.filter((b) => !taken.has(b.slotId)).map((b) => b.id);
  }

  private async removeUpcomingBookings(
    m: EntityManager,
    traineeId: string,
    period: LinkPeriod,
  ) {
    const upcoming = (await this.bookings(m, traineeId, period)).filter(
      isUpcoming,
    );
    if (upcoming.length) {
      await m.delete(ScheduleBookingEntity, {
        id: In(upcoming.map((b) => b.id)),
      });
    }
  }
}

function isUpcoming(booking: ScheduleBookingEntity): boolean {
  const slot = booking.slot!;
  return (
    slotStartsAt(slot.date, slot.trainingTime!.startTime).getTime() > Date.now()
  );
}

function resultOwner(profile: ProfileRef) {
  return profile.type === 'trainee'
    ? { traineeProfileId: profile.id }
    : { trainerProfileId: profile.id };
}

function photoOwner(profile: ProfileRef): PhotoOwner {
  return resultOwner(profile);
}
