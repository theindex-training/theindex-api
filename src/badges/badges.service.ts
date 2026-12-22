import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  MoreThanOrEqual,
} from 'typeorm';
import { AttendanceEntity } from '../attendance/attendance.entity';
import {
  BADGE_NOTIFICATION_TYPES,
  NotificationType,
} from '../notifications/notification-type.enum';
import { FeedService } from '../feed/feed.service';
import { MediaService, PrivateImage } from '../media/media.service';
import { NotificationEntity } from '../notifications/notification.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { slotStartsAt } from '../schedules/booking-rules';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import {
  addMonths,
  badgesLaunched,
  badgesLaunchDay,
  challengeMonths,
  compareMonths,
  monthBounds,
  monthOf,
  YearMonth,
} from './badge-calendar';
import { AchievementMeasure, BadgeKind, BadgeMaterial } from './badge-enums';
import {
  ActivityBooking,
  ActivityTraining,
  BadgeEvaluationInput,
  evaluateBadges,
  keptBookings,
  measureMilestones,
  trainingsInMonth,
  weekStreak,
} from './badge-rules';
import {
  BadgeEntity,
  BadgeLevelEntity,
  MonthlyBadgeTargetEntity,
  TraineeBadgeEntity,
} from './badge.entity';
import { STARTER_ACHIEVEMENTS } from './badge-library';
import { lockTrainee } from './badge-lock';
import {
  SpecialBadgesService,
  TraineeSpecialBadgeView,
} from './special-badges.service';
import {
  daysLeftInMonth,
  GoalActivity,
  goalProgress,
  goalRule,
  goalTarget,
  MonthlyGoal,
  stillWinnable,
} from './monthly-goals';
import { BASELINE_MONTHS, DEFAULT_TARGET_RULE } from './monthly-target';

/** The days before a month's end from which the last-week reminder comes. */
export const LAST_WEEK_DAYS = 7;

/** An earned badge as the trainee's page shows it. */
export interface EarnedView {
  id: string;
  earnedAt: Date;
  claimedAt: Date | null;
}

/** A month's challenge for one trainee. */
export interface MonthlyChallengeView {
  badgeId: string;
  year: number;
  month: number;
  /** When the month ends (exclusive). */
  endsAt: Date;
  /** What the month asks for (`monthly-goals.ts`). */
  goal: MonthlyGoal;
  /** The trainee's target: trainings, kept bookings, the fewest trainings (BOOKED_SHARE) or weeks. */
  target: number;
  /** Their usual month when the target was set (trainings, or kept bookings); 0 for other goals. */
  baseline: number;
  /** What counts toward the target so far: trainings, kept bookings (also BOOKED_SHARE) or weeks. */
  count: number;
  /** All trainings of the month, and those that kept a booking. */
  trainings: number;
  kept: number;
  /** BOOKED_SHARE: the share booked so far (0–100, null without trainings) and the one to reach. */
  share: number | null;
  percent: number | null;
  /** STEADY_WEEKS: the trainings that make a week count, and the month's weeks. */
  weeklyTrainings: number | null;
  weeks: number | null;
  earned: EarnedView | null;
  /** The month's artwork (512 px wide), null without one (the front draws it). */
  imageUrl: string | null;
}

/** Where a month stands in a year's Grand Slam. */
export type GrandSlamMonthState =
  'WON' | 'CURRENT' | 'MISSED' | 'UPCOMING' | 'OFF';

/** A year's Grand Slam for one trainee: every active month of the year won. */
export interface GrandSlamView {
  badgeId: string;
  year: number;
  name: string;
  /** WON, ON_TRACK (nothing missed yet) or OUT_OF_REACH (a month was missed). */
  status: 'WON' | 'ON_TRACK' | 'OUT_OF_REACH';
  /** Months won, and the months that count (the year's active challenges). */
  won: number;
  total: number;
  months: {
    month: number;
    state: GrandSlamMonthState;
    imageUrl: string | null;
  }[];
  earned: EarnedView | null;
  earnedByPercent: number;
  imageUrl: string | null;
}

export interface AchievementLevelView {
  level: number;
  threshold: number;
  material: BadgeMaterial;
  earned: EarnedView | null;
  /** Share of active trainees who have it, 0–100 (rounded). */
  earnedByPercent: number;
  /** The level's artwork, else the achievement's, else null (the front draws it). */
  imageUrl: string | null;
}

export interface AchievementView {
  badgeId: string;
  name: string;
  measure: AchievementMeasure;
  isActive: boolean;
  /** The count the levels compare with (the longest run, for weeks in a row). */
  value: number;
  /** Weeks in a row only: the run still going. */
  current: number | null;
  /** The achievement's own artwork, or null. */
  imageUrl: string | null;
  levels: AchievementLevelView[];
}

/** A trainee's badges (`GET /api/badges/me`, and staff's view of a trainee). */
/** Who reads a trainee's badges, which decides whether the special ones are in. */
export type SpecialView = 'TRAINEE' | 'ADMIN' | 'NONE';

export interface BadgesOverview {
  launchDay: string;
  launched: boolean;
  /** Earned and not opened yet. */
  toClaim: number;
  /** This month's challenge, null when there is none (yet) for the trainee. */
  month: MonthlyChallengeView | null;
  /** Every month the trainee had a target for, newest first (this month included). */
  months: MonthlyChallengeView[];
  achievements: AchievementView[];
  /** This year's Grand Slam (once it exists), then earlier years' that were won, newest first. */
  grandSlams: GrandSlamView[];
  /**
   * The special badges awarded to the trainee, newest first. Only the trainee (from the launch
   * day) and admins (always) see them: empty in a trainer's view of a trainee, and in the trainee's
   * own before badges start (and then not in `toClaim` either).
   */
  special: TraineeSpecialBadgeView[];
}

/** A badge just claimed, enough for the front to show it. */
export interface ClaimedView extends EarnedView {
  badgeId: string;
  level: number;
}

const view = (row: TraineeBadgeEntity): EarnedView => ({
  id: row.id,
  earnedAt: row.earnedAt,
  claimedAt: row.claimedAt,
});

/**
 * Badges: monthly challenges with personal targets and achievements in levels, earned from the
 * trainee's attendance and bookings (`badge-rules.ts`). A trainee's badges are worked out again
 * after every change to their attendance (`refreshTrainees`) and by the daily job, which also sets
 * each month's targets. Nothing is earned before the launch day (`BADGES_LAUNCH_DAY`); on it, the
 * trainees' history earns what it earns, with its real dates, waiting to be claimed.
 */
@Injectable()
export class BadgesService {
  private readonly logger = new Logger(BadgesService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
    private readonly media: MediaService,
    private readonly feed: FeedService,
    private readonly special: SpecialBadgesService,
  ) {}

  get launchDay(): string {
    return badgesLaunchDay(process.env.BADGES_LAUNCH_DAY);
  }

  // ---- the catalogue ----

  /** Adds the starter achievements when there are none at all. Returns how many were added. */
  async seedLibrary(): Promise<number> {
    return this.dataSource.transaction(async (m) => {
      const count = await m.count(BadgeEntity, {
        where: { kind: BadgeKind.ACHIEVEMENT },
      });
      if (count > 0) return 0;
      let position = 0;
      for (const entry of STARTER_ACHIEVEMENTS) {
        position += 1;
        const badge = await m.save(
          m.create(BadgeEntity, {
            kind: BadgeKind.ACHIEVEMENT,
            name: entry.name,
            measure: entry.measure,
            isActive: true,
            position,
          }),
        );
        await m.save(
          entry.levels.map(([threshold, material], i) =>
            m.create(BadgeLevelEntity, {
              badgeId: badge.id,
              level: i + 1,
              threshold,
              material,
            }),
          ),
        );
      }
      return STARTER_ACHIEVEMENTS.length;
    });
  }

  /**
   * Makes sure the challenges of `challengeMonths` exist: the rest of this year (never before the
   * launch month), and from December the whole next year, so staff can upload a year's artwork at
   * once. A new one takes the goal and rule of the latest month, else the default. Each year also
   * gets its Grand Slam ("Grand Slam 2027"). Returns how many months were created.
   */
  async ensureChallenges(now = new Date()): Promise<number> {
    const months = challengeMonths(this.launchDay, now);
    let created = 0;
    for (const ym of months) {
      const latest = await this.dataSource.getRepository(BadgeEntity).findOne({
        where: { kind: BadgeKind.MONTHLY },
        order: { year: 'DESC', month: 'DESC' },
      });
      const result = await this.dataSource
        .createQueryBuilder()
        .insert()
        .into(BadgeEntity)
        .values({
          kind: BadgeKind.MONTHLY,
          year: ym.year,
          month: ym.month,
          goal: latest?.goal ?? MonthlyGoal.TRAININGS,
          targetFloor: latest?.targetFloor ?? DEFAULT_TARGET_RULE.floor,
          targetStep: latest?.targetStep ?? DEFAULT_TARGET_RULE.step,
          targetCeiling: latest?.targetCeiling ?? DEFAULT_TARGET_RULE.ceiling,
          targetPercent: latest?.targetPercent ?? null,
          weeklyTrainings: latest?.weeklyTrainings ?? null,
          weeksOff: latest?.weeksOff ?? null,
          isActive: true,
        })
        .orIgnore()
        .execute();
      if (Array.isArray(result.raw) && result.raw.length) created += 1;
    }
    // Each year's Grand Slam comes with its months.
    for (const year of new Set(months.map((ym) => ym.year))) {
      await this.dataSource
        .createQueryBuilder()
        .insert()
        .into(BadgeEntity)
        .values({
          kind: BadgeKind.YEARLY,
          year,
          name: `Grand Slam ${year}`,
          isActive: true,
        })
        .orIgnore()
        .execute();
    }
    return created;
  }

  // ---- working them out ----

  /**
   * Works out the trainees' badges again after their attendance changed. Never throws: badges must
   * never stand in the way of saving attendance; a failure is logged and the daily job catches up.
   */
  async refreshTrainees(traineeIds: string[]): Promise<void> {
    for (const traineeId of new Set(traineeIds)) {
      try {
        await this.refreshTrainee(traineeId);
      } catch (error) {
        this.logger.error(
          `Could not work out the badges of trainee ${traineeId}; the daily job will try again.`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
  }

  /**
   * Works out one trainee's badges: sets this month's target when it is missing, then adds what is
   * newly earned, moves or removes what is unclaimed and no longer earned as it was, and tells the
   * trainee about the new ones. Nothing before the launch day.
   */
  async refreshTrainee(
    traineeId: string,
    now = new Date(),
  ): Promise<{ earned: number }> {
    if (!badgesLaunched(this.launchDay, now)) return { earned: 0 };
    return this.dataSource.transaction(async (m) => {
      // One evaluation of a trainee at a time (attendance saves and the daily job may meet).
      await lockTrainee(m, traineeId);
      const trainee = await m.findOne(TraineeProfileEntity, {
        where: { id: traineeId },
      });
      if (!trainee) return { earned: 0 };

      const activity = await this.activity(m, traineeId);
      const goalActivity: GoalActivity = {
        trainedAt: activity.trainings.map((t) => t.trainedAt),
        kept: keptBookings(activity.trainings, activity.bookings),
      };
      if (trainee.isActive) {
        await this.ensureTarget(m, traineeId, goalActivity, now);
      }
      const input = await this.evaluationInput(m, traineeId, activity, now);
      const changes = evaluateBadges(input);

      if (changes.remove.length) {
        await m.delete(TraineeBadgeEntity, { id: In(changes.remove) });
        for (const id of changes.remove) {
          await this.notifications.remove(
            m,
            [NotificationType.BADGE_EARNED],
            id,
          );
        }
        await this.shrinkGroupedNotifications(m, changes.remove);
      }
      for (const u of changes.update) {
        await m.update(
          TraineeBadgeEntity,
          { id: u.id },
          { earnedAt: u.earnedAt },
        );
      }
      const inserted: TraineeBadgeEntity[] = [];
      for (const q of changes.insert) {
        inserted.push(
          await m.save(
            m.create(TraineeBadgeEntity, {
              traineeId,
              badgeId: q.badgeId,
              level: q.level,
              earnedAt: q.earnedAt,
              claimedAt: null,
            }),
          ),
        );
      }
      await this.notifyEarned(m, traineeId, inserted);
      if (trainee.isActive) {
        await this.remindLastWeek(m, traineeId, goalActivity, now);
      }
      return { earned: inserted.length };
    });
  }

  /**
   * The daily job (and its run on start): this and next month's challenges, then every active
   * trainee's badges (which sets a new month's targets). Each trainee on their own, so one failure
   * doesn't stop the others.
   */
  async runDaily(now = new Date()): Promise<{
    challenges: number;
    trainees: number;
    earned: number;
  }> {
    const challenges = await this.ensureChallenges(now);
    if (!badgesLaunched(this.launchDay, now)) {
      return { challenges, trainees: 0, earned: 0 };
    }
    const trainees = await this.dataSource
      .getRepository(TraineeProfileEntity)
      .find({ select: { id: true }, where: { isActive: true } });
    let earned = 0;
    try {
      await this.special.notifyPending(now);
    } catch (error) {
      this.logger.error(
        'Could not tell trainees about their special badges.',
        error instanceof Error ? error.stack : String(error),
      );
    }
    for (const t of trainees) {
      try {
        earned += (await this.refreshTrainee(t.id, now)).earned;
      } catch (error) {
        this.logger.error(
          `Could not work out the badges of trainee ${t.id}.`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return { challenges, trainees: trainees.length, earned };
  }

  /** One notification for a single new badge, one for several (the history's, on launch day). */
  private async notifyEarned(
    m: EntityManager,
    traineeId: string,
    inserted: TraineeBadgeEntity[],
  ): Promise<void> {
    if (!inserted.length) return;
    if (inserted.length > 1) {
      await this.notifications.notifyTrainee(
        m,
        traineeId,
        NotificationType.BADGES_EARNED,
        inserted[0].id,
        { count: inserted.length, badgeIds: inserted.map((r) => r.id) },
      );
      return;
    }
    const row = inserted[0];
    const badge = await m.findOneOrFail(BadgeEntity, {
      where: { id: row.badgeId },
    });
    const level =
      badge.kind === BadgeKind.ACHIEVEMENT
        ? await m.findOne(BadgeLevelEntity, {
            where: { badgeId: badge.id, level: row.level },
          })
        : null;
    await this.notifications.notifyTrainee(
      m,
      traineeId,
      NotificationType.BADGE_EARNED,
      row.id,
      {
        kind: badge.kind,
        name: badge.name,
        year: badge.year,
        month: badge.month,
        level: row.level,
        material: level?.material ?? null,
        threshold: level?.threshold ?? null,
        measure: badge.measure,
        goal: badge.kind === BadgeKind.MONTHLY ? goalRule(badge).goal : null,
      },
    );
  }

  /**
   * Takes badges that are gone out of the "N badges" notifications that named them: the count
   * follows what is left, and a notification with none left is deleted.
   */
  private async shrinkGroupedNotifications(
    m: EntityManager,
    removed: string[],
  ): Promise<void> {
    const rows = await m
      .getRepository(NotificationEntity)
      .createQueryBuilder('n')
      .where('n.type = :type', { type: NotificationType.BADGES_EARNED })
      .andWhere(`n.params -> 'badgeIds' ?| ARRAY[:...removed]::text[]`, {
        removed,
      })
      .getMany();
    const gone = new Set(removed);
    for (const row of rows) {
      const left = (row.params['badgeIds'] as string[]).filter(
        (id) => !gone.has(id),
      );
      if (!left.length) {
        await m.delete(NotificationEntity, { id: row.id });
      } else {
        await m.update(
          NotificationEntity,
          { id: row.id },
          { params: { ...row.params, count: left.length, badgeIds: left } },
        );
      }
    }
  }

  /**
   * Sets the trainee's target for this month's challenge when it has none (the daily job on the
   * month's first day, or the first change after it), by the month's goal (`goalTarget`: from the
   * last complete months for a personal goal), and tells them.
   */
  private async ensureTarget(
    m: EntityManager,
    traineeId: string,
    activity: GoalActivity,
    now: Date,
  ): Promise<void> {
    const ym = monthOf(now);
    const challenge = await m.findOne(BadgeEntity, {
      where: {
        kind: BadgeKind.MONTHLY,
        year: ym.year,
        month: ym.month,
        isActive: true,
      },
    });
    if (!challenge) return;
    const has = await m.count(MonthlyBadgeTargetEntity, {
      where: { badgeId: challenge.id, traineeId },
    });
    if (has) return;

    const before = Array.from({ length: BASELINE_MONTHS }, (_, i) =>
      addMonths(ym, -(i + 1)),
    );
    const rule = goalRule(challenge);
    const { baseline, target } = goalTarget(rule, ym, {
      trainings: before.map(
        (b) => trainingsInMonth(activity.trainedAt, b).length,
      ),
      kept: before.map((b) => trainingsInMonth(activity.kept, b).length),
    });
    const row = await m.save(
      m.create(MonthlyBadgeTargetEntity, {
        badgeId: challenge.id,
        traineeId,
        target,
        baseline,
      }),
    );
    await this.notifications.notifyTrainee(
      m,
      traineeId,
      NotificationType.MONTHLY_CHALLENGE_STARTED,
      row.id,
      {
        year: ym.year,
        month: ym.month,
        target,
        goal: rule.goal,
        percent: rule.goal === MonthlyGoal.BOOKED_SHARE ? rule.percent : null,
        weeklyTrainings:
          rule.goal === MonthlyGoal.STEADY_WEEKS ? rule.weeklyTrainings : null,
      },
    );
  }

  /**
   * In the month's last `LAST_WEEK_DAYS` days, once, while this month's challenge can still be won:
   * what is left, and whether winning it keeps this year's Grand Slam in reach (every earlier
   * active month of the year won).
   */
  private async remindLastWeek(
    m: EntityManager,
    traineeId: string,
    activity: GoalActivity,
    now: Date,
  ): Promise<void> {
    const ym = monthOf(now);
    const daysLeft = daysLeftInMonth(ym, now);
    if (!daysLeft || daysLeft > LAST_WEEK_DAYS) return;
    const target = await m
      .getRepository(MonthlyBadgeTargetEntity)
      .createQueryBuilder('t')
      .innerJoinAndSelect('t.badge', 'b')
      .where('t.traineeId = :traineeId', { traineeId })
      .andWhere('b.kind = :kind AND b.year = :year AND b.month = :month', {
        kind: BadgeKind.MONTHLY,
        year: ym.year,
        month: ym.month,
      })
      .andWhere('b.isActive = true')
      .getOne();
    if (!target) return;
    const rule = goalRule(target.badge!);
    const progress = goalProgress(rule, target.target, ym, activity, now);
    if (!stillWinnable(rule, progress, ym, activity, now)) return;

    const grandSlam = await this.grandSlamInReach(m, traineeId, ym);
    await this.notifications.notifyTrainee(
      m,
      traineeId,
      NotificationType.MONTHLY_CHALLENGE_LAST_WEEK,
      target.id,
      {
        year: ym.year,
        month: ym.month,
        goal: rule.goal,
        target: target.target,
        count: progress.count,
        trainings: progress.trainings,
        share: progress.share,
        percent: rule.goal === MonthlyGoal.BOOKED_SHARE ? rule.percent : null,
        weeklyTrainings:
          rule.goal === MonthlyGoal.STEADY_WEEKS ? rule.weeklyTrainings : null,
        daysLeft,
        grandSlam,
      },
    );
  }

  /** The year's Grand Slam name when every active month before `ym` was won, else null. */
  private async grandSlamInReach(
    m: EntityManager,
    traineeId: string,
    ym: YearMonth,
  ): Promise<string | null> {
    const yearly = await m.findOne(BadgeEntity, {
      where: { kind: BadgeKind.YEARLY, year: ym.year, isActive: true },
    });
    if (!yearly) return null;
    const earlier = await m
      .getRepository(BadgeEntity)
      .createQueryBuilder('b')
      .where('b.kind = :kind AND b.year = :year AND b.month < :month', {
        kind: BadgeKind.MONTHLY,
        year: ym.year,
        month: ym.month,
      })
      .andWhere('b.isActive = true')
      .getMany();
    if (!earlier.length) return yearly.name;
    const won = await m.count(TraineeBadgeEntity, {
      where: { traineeId, badgeId: In(earlier.map((b) => b.id)) },
    });
    return won === earlier.length ? yearly.name : null;
  }

  private async activity(
    m: EntityManager,
    traineeId: string,
  ): Promise<{ trainings: ActivityTraining[]; bookings: ActivityBooking[] }> {
    const attendance = await m.find(AttendanceEntity, {
      select: { trainedAt: true, locationId: true },
      where: { traineeId },
    });
    const bookings: { date: string; startTime: string; gymId: string }[] =
      await m.query(
        `SELECT to_char(s."date", 'YYYY-MM-DD') AS "date",
                to_char(tt."startTime", 'HH24:MI') AS "startTime",
                w."gymId" AS "gymId"
           FROM schedule_bookings b
           JOIN schedule_slots s ON s.id = b."slotId"
           JOIN schedule_weeks w ON w.id = s."weekId"
           JOIN training_times tt ON tt.id = s."trainingTimeId"
          WHERE b."traineeId" = $1`,
        [traineeId],
      );
    return {
      trainings: attendance.map((a) => ({
        trainedAt: a.trainedAt,
        gymId: a.locationId,
      })),
      bookings: bookings.map((b) => ({
        gymId: b.gymId,
        startsAt: slotStartsAt(b.date, b.startTime),
      })),
    };
  }

  private async evaluationInput(
    m: EntityManager,
    traineeId: string,
    activity: { trainings: ActivityTraining[]; bookings: ActivityBooking[] },
    now: Date,
  ): Promise<BadgeEvaluationInput> {
    const [targets, achievements, years, existing] = await Promise.all([
      m.find(MonthlyBadgeTargetEntity, {
        where: { traineeId },
        relations: { badge: true },
      }),
      m.find(BadgeEntity, {
        where: { kind: BadgeKind.ACHIEVEMENT },
        relations: { levels: true },
      }),
      m.find(BadgeEntity, { where: { kind: BadgeKind.YEARLY } }),
      m.find(TraineeBadgeEntity, { where: { traineeId } }),
    ]);
    const yearMonths = years.length
      ? await m.find(BadgeEntity, {
          select: { id: true, year: true },
          where: {
            kind: BadgeKind.MONTHLY,
            isActive: true,
            year: In(years.map((y) => y.year!)),
          },
        })
      : [];
    return {
      now,
      ...activity,
      challenges: targets.map((t) => ({
        badgeId: t.badgeId,
        year: t.badge!.year!,
        month: t.badge!.month!,
        target: t.target,
        isActive: t.badge!.isActive,
        rule: goalRule(t.badge!),
      })),
      yearly: years.map((y) => ({
        badgeId: y.id,
        year: y.year!,
        isActive: y.isActive,
        monthBadgeIds: yearMonths
          .filter((mo) => mo.year === y.year)
          .map((mo) => mo.id),
      })),
      achievements: achievements
        .filter((a) => a.measure)
        .map((a) => ({
          badgeId: a.id,
          measure: a.measure!,
          isActive: a.isActive,
          levels: (a.levels ?? []).map((l) => ({
            level: l.level,
            threshold: l.threshold,
          })),
        })),
      existing,
    };
  }

  // ---- reading ----

  /** Whether the trainee lacks a target for this month's challenge (the page then refreshes first). */
  async missingTarget(traineeId: string, now = new Date()): Promise<boolean> {
    if (!badgesLaunched(this.launchDay, now)) return false;
    const ym = monthOf(now);
    const challenge = await this.dataSource.getRepository(BadgeEntity).findOne({
      where: {
        kind: BadgeKind.MONTHLY,
        year: ym.year,
        month: ym.month,
        isActive: true,
      },
    });
    if (!challenge) return false;
    const has = await this.dataSource
      .getRepository(MonthlyBadgeTargetEntity)
      .count({ where: { badgeId: challenge.id, traineeId } });
    return has === 0;
  }

  /**
   * A trainee's badges: this month, the months before, the achievements with their progress, and
   * the special badges awarded to them, as `special` decides: `TRAINEE` (the trainee's own view,
   * the default) from the launch day, `ADMIN` always, `NONE` never (a trainer's view).
   */
  async overview(
    traineeId: string,
    now = new Date(),
    { special: specialView = 'TRAINEE' }: { special?: SpecialView } = {},
  ): Promise<BadgesOverview> {
    const m = this.dataSource.manager;
    const trainee = await m.findOne(TraineeProfileEntity, {
      where: { id: traineeId },
    });
    if (!trainee) throw new NotFoundException('Trainee not found');

    const activity = await this.activity(m, traineeId);
    const goalActivity: GoalActivity = {
      trainedAt: activity.trainings.map((t) => t.trainedAt),
      kept: keptBookings(activity.trainings, activity.bookings),
    };
    const [
      targets,
      achievements,
      allEarned,
      rarity,
      activeTrainees,
      years,
      special,
    ] = await Promise.all([
      m.find(MonthlyBadgeTargetEntity, {
        where: { traineeId },
        relations: { badge: true },
      }),
      m.find(BadgeEntity, {
        where: { kind: BadgeKind.ACHIEVEMENT },
        relations: { levels: true },
        order: { position: 'ASC', name: 'ASC' },
      }),
      m.find(TraineeBadgeEntity, { where: { traineeId } }),
      this.rarity(m),
      m.count(TraineeProfileEntity, { where: { isActive: true } }),
      m.find(BadgeEntity, {
        where: { kind: BadgeKind.YEARLY },
        order: { year: 'DESC' },
      }),
      this.special.forTrainee(m, traineeId),
    ]);
    const launched = badgesLaunched(this.launchDay, now);
    // A trainer's view leaves the special badges out altogether, and so does the trainee's own
    // until badges start (awards can be made before; they wait for the launch).
    const includeSpecial =
      specialView === 'ADMIN' || (specialView === 'TRAINEE' && launched);
    const specialIds = new Set(special.map((s) => s.id));
    const earnedRows = includeSpecial
      ? allEarned
      : allEarned.filter((r) => !specialIds.has(r.id));
    const yearMonths = years.length
      ? await m.find(BadgeEntity, {
          where: {
            kind: BadgeKind.MONTHLY,
            year: In(years.map((y) => y.year!)),
          },
          order: { month: 'ASC' },
        })
      : [];

    const earned = new Map(
      earnedRows.map((r) => [`${r.badgeId}|${r.level}`, r]),
    );
    const images = await this.media.badgeImageUrls([
      ...targets.map((t) => t.badge?.imageMediaId),
      ...years.map((y) => y.imageMediaId),
      ...yearMonths.map((mo) => mo.imageMediaId),
      ...achievements.flatMap((a) => [
        a.imageMediaId,
        ...(a.levels ?? []).map((l) => l.imageMediaId),
      ]),
    ]);
    const imageUrl = (...ids: (string | null | undefined)[]) =>
      ids.map((id) => (id ? images.get(id)?.url : undefined)).find(Boolean) ??
      null;
    const trainedAt = activity.trainings.map((t) => t.trainedAt);
    const current = monthOf(now);

    const months = targets
      .filter((t) => t.badge?.kind === BadgeKind.MONTHLY)
      .map((t): MonthlyChallengeView => {
        const ym: YearMonth = { year: t.badge!.year!, month: t.badge!.month! };
        const row = earned.get(`${t.badgeId}|1`);
        const rule = goalRule(t.badge!);
        const progress = goalProgress(rule, t.target, ym, goalActivity, now);
        return {
          badgeId: t.badgeId,
          year: ym.year,
          month: ym.month,
          endsAt: monthBounds(ym).to,
          goal: rule.goal,
          target: t.target,
          baseline: t.baseline,
          count: progress.count,
          trainings: progress.trainings,
          kept: progress.kept,
          share: progress.share,
          percent: rule.goal === MonthlyGoal.BOOKED_SHARE ? rule.percent : null,
          weeklyTrainings:
            rule.goal === MonthlyGoal.STEADY_WEEKS
              ? rule.weeklyTrainings
              : null,
          weeks: progress.weeks,
          earned: row ? view(row) : null,
          imageUrl: imageUrl(t.badge?.imageMediaId),
        };
      })
      .sort((a, b) => compareMonths(b, a));

    const monthIds = new Set(months.map((mo) => mo.badgeId));
    const monthlyWins = earnedRows
      .filter((r) => monthIds.has(r.badgeId))
      .map((r) => r.earnedAt);
    const percent = (badgeId: string, level: number) =>
      activeTrainees
        ? Math.round(
            (100 * (rarity.get(`${badgeId}|${level}`) ?? 0)) / activeTrainees,
          )
        : 0;

    const achievementViews = achievements
      .filter(
        (a) =>
          a.measure &&
          (a.isActive || earnedRows.some((r) => r.badgeId === a.id)),
      )
      .map((a): AchievementView => {
        const measure = a.measure!;
        const milestones = measureMilestones(
          measure,
          { ...activity, now },
          monthlyWins,
        );
        return {
          badgeId: a.id,
          name: a.name ?? '',
          measure,
          isActive: a.isActive,
          value: milestones.length,
          current:
            measure === AchievementMeasure.WEEK_STREAK
              ? weekStreak(trainedAt, now).current
              : null,
          imageUrl: imageUrl(a.imageMediaId),
          levels: [...(a.levels ?? [])]
            .sort((x, y) => x.level - y.level)
            .map((l) => {
              const row = earned.get(`${a.id}|${l.level}`);
              return {
                level: l.level,
                threshold: l.threshold,
                material: l.material,
                earned: row ? view(row) : null,
                earnedByPercent: percent(a.id, l.level),
                imageUrl: imageUrl(l.imageMediaId, a.imageMediaId),
              };
            }),
        };
      });

    return {
      launchDay: this.launchDay,
      launched,
      toClaim: earnedRows.filter((r) => !r.claimedAt).length,
      month: months.find((mo) => compareMonths(mo, current) === 0) ?? null,
      months,
      achievements: achievementViews,
      grandSlams: years
        .filter(
          (y) =>
            earned.has(`${y.id}|1`) || (y.year === current.year && y.isActive),
        )
        .map((y) =>
          this.grandSlamView(
            y,
            yearMonths.filter((mo) => mo.year === y.year),
            earned,
            imageUrl,
            percent(y.id, 1),
            current,
          ),
        )
        .filter((g) => g.earned || g.total > 0),
      special: includeSpecial ? special : [],
    };
  }

  /** A year's Grand Slam for the trainee: its months' states, how many are won, where it stands. */
  private grandSlamView(
    yearly: BadgeEntity,
    months: BadgeEntity[],
    earned: Map<string, TraineeBadgeEntity>,
    imageUrl: (...ids: (string | null | undefined)[]) => string | null,
    earnedByPercent: number,
    current: YearMonth,
  ): GrandSlamView {
    const states = months.map((mo) => {
      const ym = { year: mo.year!, month: mo.month! };
      let state: GrandSlamMonthState;
      if (!mo.isActive) state = 'OFF';
      else if (earned.has(`${mo.id}|1`)) state = 'WON';
      else if (compareMonths(ym, current) < 0) state = 'MISSED';
      else if (compareMonths(ym, current) === 0) state = 'CURRENT';
      else state = 'UPCOMING';
      return { month: mo.month!, state, imageUrl: imageUrl(mo.imageMediaId) };
    });
    const row = earned.get(`${yearly.id}|1`);
    return {
      badgeId: yearly.id,
      year: yearly.year!,
      name: yearly.name ?? `Grand Slam ${yearly.year}`,
      status: row
        ? 'WON'
        : states.some((st) => st.state === 'MISSED')
          ? 'OUT_OF_REACH'
          : 'ON_TRACK',
      won: states.filter((st) => st.state === 'WON').length,
      total: states.filter((st) => st.state !== 'OFF').length,
      months: states,
      earned: row ? view(row) : null,
      earnedByPercent,
      imageUrl: imageUrl(yearly.imageMediaId),
    };
  }

  /** How many active trainees have each badge and level. */
  private async rarity(m: EntityManager): Promise<Map<string, number>> {
    const rows: { badgeId: string; level: number; count: string }[] = await m
      .createQueryBuilder(TraineeBadgeEntity, 'tb')
      .innerJoin(TraineeProfileEntity, 't', 't.id = tb.traineeId')
      .select('tb.badgeId', 'badgeId')
      .addSelect('tb.level', 'level')
      .addSelect('COUNT(DISTINCT tb.traineeId)', 'count')
      .where('t.isActive = true')
      .groupBy('tb.badgeId')
      .addGroupBy('tb.level')
      .getRawMany();
    return new Map(
      rows.map((r) => [`${r.badgeId}|${r.level}`, Number(r.count)]),
    );
  }

  // ---- sharing ----

  /**
   * The artwork of one of the trainee's badges (`trainee_badges` id), for the picture the app
   * makes to share it: an achievement level's own, else its achievement's; a month's, a Grand
   * Slam's or a special badge's own. 404 for anyone else's badge (and a special one before the
   * launch day, which the trainee doesn't see yet), and when it has no artwork (the app draws it).
   */
  async artwork(
    traineeId: string,
    id: string,
    now = new Date(),
  ): Promise<PrivateImage> {
    const row = await this.dataSource
      .getRepository(TraineeBadgeEntity)
      .findOne({
        where: { id, traineeId },
        relations: { badge: true },
      });
    if (
      !row?.badge ||
      (row.badge.kind === BadgeKind.SPECIAL &&
        !badgesLaunched(this.launchDay, now))
    ) {
      throw new NotFoundException('Badge not found');
    }
    let mediaId = row.badge.imageMediaId;
    if (row.badge.kind === BadgeKind.ACHIEVEMENT) {
      const level = await this.dataSource
        .getRepository(BadgeLevelEntity)
        .findOne({ where: { badgeId: row.badgeId, level: row.level } });
      mediaId = level?.imageMediaId ?? mediaId;
    }
    if (!mediaId) throw new NotFoundException('This badge has no artwork');
    return this.media.openBadgeImage(mediaId);
  }

  // ---- claiming ----

  /** Opens one of the trainee's badges (again: no change). 404 for anyone else's. */
  async claim(traineeId: string, id: string): Promise<ClaimedView> {
    return this.dataSource.transaction(async (m) => {
      // Not while the trainee's badges are worked out again, which could take back what it read
      // as unclaimed.
      await lockTrainee(m, traineeId);
      const row = await m.findOne(TraineeBadgeEntity, {
        where: { id, traineeId },
        relations: { badge: true },
      });
      if (!row) throw new NotFoundException('Badge not found');
      if (!row.claimedAt) {
        row.claimedAt = new Date();
        await m.update(
          TraineeBadgeEntity,
          { id },
          { claimedAt: row.claimedAt },
        );
        // A special badge reaches the feed only when the trainee shares it.
        if (row.badge?.kind !== BadgeKind.SPECIAL) {
          await this.feed.badgesClaimed(m, traineeId, [row]);
        }
      }
      await this.readClaimedNotifications(m, traineeId, [id]);
      return { ...view(row), badgeId: row.badgeId, level: row.level };
    });
  }

  /** Opens all of the trainee's unclaimed badges, oldest first. */
  async claimAll(traineeId: string): Promise<{ claimed: ClaimedView[] }> {
    return this.dataSource.transaction(async (m) => {
      await lockTrainee(m, traineeId);
      const rows = await m.find(TraineeBadgeEntity, {
        where: { traineeId, claimedAt: IsNull() },
        relations: { badge: true },
        order: { earnedAt: 'ASC' },
      });
      const claimedAt = new Date();
      if (rows.length) {
        await m.update(
          TraineeBadgeEntity,
          { id: In(rows.map((r) => r.id)) },
          { claimedAt },
        );
        // Special badges reach the feed only when the trainee shares them.
        await this.feed.badgesClaimed(
          m,
          traineeId,
          rows.filter((r) => r.badge?.kind !== BadgeKind.SPECIAL),
        );
      }
      await this.readClaimedNotifications(
        m,
        traineeId,
        rows.map((r) => r.id),
      );
      return {
        claimed: rows.map((r) => ({
          id: r.id,
          earnedAt: r.earnedAt,
          claimedAt,
          badgeId: r.badgeId,
          level: r.level,
        })),
      };
    });
  }

  /**
   * Badges claimed since `since` by an account that was wrongly connected to the trainee wait to
   * be claimed again, by the trainee's own person, and leave that account's feed posts.
   */
  async unclaimSince(
    m: EntityManager,
    traineeId: string,
    accountId: string,
    since: Date,
  ): Promise<void> {
    await lockTrainee(m, traineeId);
    const rows = await m.find(TraineeBadgeEntity, {
      select: { id: true },
      where: { traineeId, claimedAt: MoreThanOrEqual(since) },
    });
    if (!rows.length) return;
    const ids = rows.map((r) => r.id);
    await m.update(
      TraineeBadgeEntity,
      { id: In(ids) },
      { claimedAt: null, sharedAt: null },
    );
    await this.feed.badgesUnclaimed(m, accountId, ids);
  }

  /**
   * Marks a claimed badge's own notification as read, and every badge notification of the
   * trainee's once nothing is left to claim (a "N badges" notification is about all of them).
   */
  private async readClaimedNotifications(
    m: EntityManager,
    traineeId: string,
    claimedIds: string[],
  ): Promise<void> {
    await this.notifications.resolveSubjects(
      m,
      [NotificationType.BADGE_EARNED, NotificationType.BADGE_AWARDED],
      claimedIds,
    );
    const left = await m.count(TraineeBadgeEntity, {
      where: { traineeId, claimedAt: IsNull() },
    });
    if (left) return;
    const all = await m.find(TraineeBadgeEntity, {
      select: { id: true },
      where: { traineeId },
    });
    await this.notifications.resolveSubjects(
      m,
      BADGE_NOTIFICATION_TYPES,
      all.map((r) => r.id),
    );
  }
}
