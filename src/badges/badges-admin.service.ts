import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { MediaService, UploadedMediaFile } from '../media/media.service';
import { compareMonths, monthOf } from './badge-calendar';
import { AchievementMeasure, BadgeKind, BadgeMaterial } from './badge-enums';
import {
  BadgeEntity,
  BadgeLevelEntity,
  MonthlyBadgeTargetEntity,
  TraineeBadgeEntity,
} from './badge.entity';
import {
  BadgeLevelDto,
  CreateAchievementDto,
  UpdateAchievementDto,
  UpdateMonthDto,
  UpdateYearDto,
} from './dto/badge-admin.dto';
import {
  GOAL_DEFAULTS,
  goalRule,
  MonthlyGoal,
  MonthlyGoalRule,
  weeksOfMonth,
} from './monthly-goals';
import {
  AdminSpecialBadgeView,
  SpecialBadgesService,
} from './special-badges.service';

export interface AdminLevelView {
  level: number;
  threshold: number;
  material: BadgeMaterial;
  imageUrl: string | null;
  /** Trainees who have it (claimed or not). */
  earnedCount: number;
}

export interface AdminAchievementView {
  id: string;
  name: string;
  measure: AchievementMeasure;
  isActive: boolean;
  position: number;
  imageUrl: string | null;
  levels: AdminLevelView[];
}

export interface AdminMonthView {
  id: string;
  year: number;
  month: number;
  goal: MonthlyGoal;
  /** BOOKED_SHARE: the share to book; STEADY_WEEKS: trainings a week and weeks that may be missed. */
  targetPercent: number;
  weeklyTrainings: number;
  weeksOff: number;
  /** The month's weeks (Thursday in the month), for the STEADY_WEEKS target. */
  weeks: number;
  targetFloor: number;
  targetStep: number;
  targetCeiling: number;
  isActive: boolean;
  imageUrl: string | null;
  /** This month or an earlier one: its targets are set, so its rule is fixed. */
  started: boolean;
  /** Trainees with a target, and those who won it. */
  targets: number;
  earnedCount: number;
}

/** A year's Grand Slam as the admin manages it. */
export interface AdminYearView {
  id: string;
  year: number;
  name: string;
  isActive: boolean;
  imageUrl: string | null;
  /** The year's active months (all must be won). */
  months: number;
  earnedCount: number;
}

export interface BadgeCatalogue {
  achievements: AdminAchievementView[];
  months: AdminMonthView[];
  years: AdminYearView[];
  /** The special badges admins award, newest first. */
  special: AdminSpecialBadgeView[];
}

/**
 * The admin's side of badges: the achievements and their levels, the months' target rules and the
 * artwork. Changes reach trainees when their badges are worked out again (their next attendance,
 * or the daily job just after midnight).
 */
@Injectable()
export class BadgesAdminService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly media: MediaService,
    private readonly special: SpecialBadgesService,
  ) {}

  async catalogue(now = new Date()): Promise<BadgeCatalogue> {
    const m = this.dataSource.manager;
    const [achievements, months, years] = await Promise.all([
      m.find(BadgeEntity, {
        where: { kind: BadgeKind.ACHIEVEMENT },
        relations: { levels: true },
        order: { position: 'ASC', name: 'ASC' },
      }),
      m.find(BadgeEntity, {
        where: { kind: BadgeKind.MONTHLY },
        order: { year: 'DESC', month: 'DESC' },
      }),
      m.find(BadgeEntity, {
        where: { kind: BadgeKind.YEARLY },
        order: { year: 'DESC' },
      }),
    ]);
    return {
      achievements: await this.achievementViews(m, achievements),
      months: await this.monthViews(m, months, now),
      years: await this.yearViews(m, years, months),
      special: await this.special.list(),
    };
  }

  async createAchievement(dto: CreateAchievementDto) {
    assertLevelsGoUp(dto.levels);
    const id = await this.dataSource.transaction(async (m) => {
      const last = await m
        .createQueryBuilder(BadgeEntity, 'b')
        .select('MAX(b.position)', 'max')
        .where('b.kind = :kind', { kind: BadgeKind.ACHIEVEMENT })
        .getRawOne<{ max: number | null }>();
      const badge = await m.save(
        m.create(BadgeEntity, {
          kind: BadgeKind.ACHIEVEMENT,
          name: dto.name,
          measure: dto.measure,
          isActive: dto.isActive ?? true,
          position: dto.position ?? Number(last?.max ?? 0) + 1,
        }),
      );
      await m.save(
        dto.levels.map((l, i) =>
          m.create(BadgeLevelEntity, {
            badgeId: badge.id,
            level: i + 1,
            threshold: l.threshold,
            material: l.material,
          }),
        ),
      );
      return badge.id;
    });
    return this.achievement(id);
  }

  /**
   * Changes an achievement. New `levels` replace the old ones in order: level N keeps its artwork
   * and the trainees who earned it; a level dropped from the end goes with its artwork, unless
   * someone earned it (409: make the achievement inactive instead).
   */
  async updateAchievement(id: string, dto: UpdateAchievementDto) {
    if (dto.levels) assertLevelsGoUp(dto.levels);
    const removedImages: string[] = [];
    await this.dataSource.transaction(async (m) => {
      const badge = await this.findAchievement(m, id, true);
      if (dto.name !== undefined) badge.name = dto.name;
      if (dto.isActive !== undefined) badge.isActive = dto.isActive;
      if (dto.position !== undefined) badge.position = dto.position;
      await m.save(badge);
      if (!dto.levels) return;

      const existing = [...(badge.levels ?? [])].sort(
        (a, b) => a.level - b.level,
      );
      const dropped = existing.slice(dto.levels.length);
      for (const level of dropped) {
        const earned = await m.count(TraineeBadgeEntity, {
          where: { badgeId: id, level: level.level },
        });
        if (earned) {
          throw new ConflictException(
            `Level ${level.level} has been earned, so it can't be removed; make the achievement inactive instead`,
          );
        }
        if (level.imageMediaId) removedImages.push(level.imageMediaId);
        await m.delete(BadgeLevelEntity, { id: level.id });
      }
      for (const [i, l] of dto.levels.entries()) {
        const row = existing[i];
        if (row) {
          await m.update(
            BadgeLevelEntity,
            { id: row.id },
            { threshold: l.threshold, material: l.material },
          );
        } else {
          await m.save(
            m.create(BadgeLevelEntity, {
              badgeId: id,
              level: i + 1,
              threshold: l.threshold,
              material: l.material,
            }),
          );
        }
      }
    });
    await this.media.removeItems(removedImages);
    return this.achievement(id);
  }

  /** Deletes an achievement nobody has earned (409 otherwise: make it inactive). */
  async deleteAchievement(id: string) {
    const images = await this.dataSource.transaction(async (m) => {
      const badge = await this.findAchievement(m, id, true);
      const earned = await m.count(TraineeBadgeEntity, {
        where: { badgeId: id },
      });
      if (earned) {
        throw new ConflictException(
          'Trainees have earned this achievement, so it can’t be deleted; make it inactive instead',
        );
      }
      await m.delete(BadgeEntity, { id });
      return [
        badge.imageMediaId,
        ...(badge.levels ?? []).map((l) => l.imageMediaId),
      ].filter((x): x is string => !!x);
    });
    await this.media.removeItems(images);
    return { deleted: true };
  }

  /**
   * A month's challenge: whether it runs, and its goal and rule, which can change only before the
   * month starts (409 after: the targets are set). Switching the goal fills the numbers it uses
   * with their defaults where they aren't sent. For a personal goal the floor can't be above the
   * ceiling (400).
   */
  async updateMonth(id: string, dto: UpdateMonthDto, now = new Date()) {
    await this.dataSource.transaction(async (m) => {
      const badge = await m.findOne(BadgeEntity, {
        where: { id, kind: BadgeKind.MONTHLY },
        lock: { mode: 'pessimistic_write' },
      });
      if (!badge) throw new NotFoundException('Badge not found');
      const before = goalRule(badge);
      const goal = dto.goal ?? before.goal;
      const switching = goal !== before.goal;
      const after: MonthlyGoalRule = {
        goal,
        floor:
          dto.targetFloor ??
          (switching && goal === MonthlyGoal.BOOKED_SHARE
            ? GOAL_DEFAULTS.bookedShareMinimum
            : before.floor),
        step: dto.targetStep ?? before.step,
        ceiling: dto.targetCeiling ?? before.ceiling,
        percent:
          dto.targetPercent ??
          (switching ? GOAL_DEFAULTS.percent : before.percent),
        weeklyTrainings:
          dto.weeklyTrainings ??
          (switching ? GOAL_DEFAULTS.weeklyTrainings : before.weeklyTrainings),
        weeksOff:
          dto.weeksOff ??
          (switching ? GOAL_DEFAULTS.weeksOff : before.weeksOff),
      };
      const ruleChange = (Object.keys(after) as (keyof MonthlyGoalRule)[]).some(
        (k) => after[k] !== before[k],
      );
      if (ruleChange && started(badge, now)) {
        throw new ConflictException(
          'This month has started and its targets are set, so its rule can no longer change',
        );
      }
      const personal =
        goal === MonthlyGoal.TRAININGS || goal === MonthlyGoal.BOOKINGS_KEPT;
      if (personal && after.floor > after.ceiling) {
        throw new BadRequestException(
          'The lowest target can’t be above the highest',
        );
      }
      badge.goal = after.goal;
      badge.targetFloor = after.floor;
      badge.targetStep = after.step;
      badge.targetCeiling = after.ceiling;
      badge.targetPercent = after.percent;
      badge.weeklyTrainings = after.weeklyTrainings;
      badge.weeksOff = after.weeksOff;
      if (dto.isActive !== undefined) badge.isActive = dto.isActive;
      await m.save(badge);
    });
    return this.month(id, now);
  }

  /** A year's Grand Slam: its name and whether it runs. */
  async updateYear(id: string, dto: UpdateYearDto) {
    const repo = this.dataSource.getRepository(BadgeEntity);
    const badge = await repo.findOne({ where: { id, kind: BadgeKind.YEARLY } });
    if (!badge) throw new NotFoundException('Badge not found');
    if (dto.name !== undefined) badge.name = dto.name;
    if (dto.isActive !== undefined) badge.isActive = dto.isActive;
    await repo.save(badge);
    return this.year(id);
  }

  /**
   * Sets the artwork of a badge (a month, a year, an achievement, a special badge) or of an
   * achievement's level.
   */
  async setImage(
    id: string,
    level: number | null,
    file: UploadedMediaFile | undefined,
    accountId: string | null,
  ) {
    const target = await this.imageTarget(id, level);
    const image = await this.media.storeBadgeImage(file, accountId);
    const previous = target.row.imageMediaId;
    try {
      await this.dataSource
        .getRepository(target.entity)
        .update({ id: target.row.id }, { imageMediaId: image.id });
    } catch (error) {
      await this.media.removeItems([image.id]);
      throw error;
    }
    if (previous) await this.media.removeItems([previous]);
    return this.badgeView(target.badge);
  }

  private badgeView(badge: BadgeEntity) {
    switch (badge.kind) {
      case BadgeKind.MONTHLY:
        return this.month(badge.id);
      case BadgeKind.YEARLY:
        return this.year(badge.id);
      case BadgeKind.SPECIAL:
        return this.special.details(badge.id);
      default:
        return this.achievement(badge.id);
    }
  }

  /** Removes the artwork (the front then draws the badge). */
  async removeImage(id: string, level: number | null) {
    const target = await this.imageTarget(id, level);
    const previous = target.row.imageMediaId;
    if (previous) {
      await this.dataSource
        .getRepository(target.entity)
        .update({ id: target.row.id }, { imageMediaId: null });
      await this.media.removeItems([previous]);
    }
    return this.badgeView(target.badge);
  }

  // ---- helpers ----

  private async imageTarget(id: string, level: number | null) {
    const badge = await this.dataSource.getRepository(BadgeEntity).findOne({
      where: { id },
      relations: { levels: true },
    });
    if (!badge) throw new NotFoundException('Badge not found');
    if (level === null) {
      return {
        badge,
        entity: BadgeEntity,
        row: badge as { id: string; imageMediaId: string | null },
      };
    }
    if (badge.kind !== BadgeKind.ACHIEVEMENT) {
      throw new BadRequestException('Only achievements have levels');
    }
    const row = badge.levels?.find((l) => l.level === level);
    if (!row) throw new NotFoundException('Level not found');
    return { badge, entity: BadgeLevelEntity, row };
  }

  private async findAchievement(m: EntityManager, id: string, lock = false) {
    const badge = await m.findOne(BadgeEntity, {
      where: { id, kind: BadgeKind.ACHIEVEMENT },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!badge) throw new NotFoundException('Badge not found');
    badge.levels = await m.find(BadgeLevelEntity, { where: { badgeId: id } });
    return badge;
  }

  private async achievement(id: string): Promise<AdminAchievementView> {
    const m = this.dataSource.manager;
    const badge = await this.findAchievement(m, id);
    return (await this.achievementViews(m, [badge]))[0];
  }

  private async month(id: string, now = new Date()): Promise<AdminMonthView> {
    const m = this.dataSource.manager;
    const badge = await m.findOne(BadgeEntity, {
      where: { id, kind: BadgeKind.MONTHLY },
    });
    if (!badge) throw new NotFoundException('Badge not found');
    return (await this.monthViews(m, [badge], now))[0];
  }

  private async year(id: string): Promise<AdminYearView> {
    const m = this.dataSource.manager;
    const badge = await m.findOne(BadgeEntity, {
      where: { id, kind: BadgeKind.YEARLY },
    });
    if (!badge) throw new NotFoundException('Badge not found');
    const months = await m.find(BadgeEntity, {
      where: { kind: BadgeKind.MONTHLY, year: badge.year! },
    });
    return (await this.yearViews(m, [badge], months))[0];
  }

  private async yearViews(
    m: EntityManager,
    years: BadgeEntity[],
    months: BadgeEntity[],
  ): Promise<AdminYearView[]> {
    const [counts, images] = await Promise.all([
      this.earnedCounts(
        m,
        years.map((y) => y.id),
      ),
      this.media.badgeImageUrls(years.map((y) => y.imageMediaId)),
    ]);
    return years.map((y) => ({
      id: y.id,
      year: y.year!,
      name: y.name ?? `Grand Slam ${y.year}`,
      isActive: y.isActive,
      imageUrl: y.imageMediaId
        ? (images.get(y.imageMediaId)?.url ?? null)
        : null,
      months: months.filter((mo) => mo.year === y.year && mo.isActive).length,
      earnedCount: counts.get(`${y.id}|1`) ?? 0,
    }));
  }

  private async earnedCounts(
    m: EntityManager,
    badgeIds: string[],
  ): Promise<Map<string, number>> {
    if (!badgeIds.length) return new Map();
    const rows: { badgeId: string; level: number; count: string }[] = await m
      .createQueryBuilder(TraineeBadgeEntity, 'tb')
      .select('tb.badgeId', 'badgeId')
      .addSelect('tb.level', 'level')
      .addSelect('COUNT(*)', 'count')
      .where('tb.badgeId IN (:...badgeIds)', { badgeIds })
      .groupBy('tb.badgeId')
      .addGroupBy('tb.level')
      .getRawMany();
    return new Map(
      rows.map((r) => [`${r.badgeId}|${r.level}`, Number(r.count)]),
    );
  }

  private async achievementViews(
    m: EntityManager,
    badges: BadgeEntity[],
  ): Promise<AdminAchievementView[]> {
    const [counts, images] = await Promise.all([
      this.earnedCounts(
        m,
        badges.map((b) => b.id),
      ),
      this.media.badgeImageUrls(
        badges.flatMap((b) => [
          b.imageMediaId,
          ...(b.levels ?? []).map((l) => l.imageMediaId),
        ]),
      ),
    ]);
    const url = (id: string | null) =>
      (id ? images.get(id)?.url : null) ?? null;
    return badges.map((b) => ({
      id: b.id,
      name: b.name ?? '',
      measure: b.measure!,
      isActive: b.isActive,
      position: b.position,
      imageUrl: url(b.imageMediaId),
      levels: [...(b.levels ?? [])]
        .sort((x, y) => x.level - y.level)
        .map((l) => ({
          level: l.level,
          threshold: l.threshold,
          material: l.material,
          imageUrl: url(l.imageMediaId),
          earnedCount: counts.get(`${b.id}|${l.level}`) ?? 0,
        })),
    }));
  }

  private async monthViews(
    m: EntityManager,
    badges: BadgeEntity[],
    now: Date,
  ): Promise<AdminMonthView[]> {
    const ids = badges.map((b) => b.id);
    const [counts, images, targets] = await Promise.all([
      this.earnedCounts(m, ids),
      this.media.badgeImageUrls(badges.map((b) => b.imageMediaId)),
      ids.length
        ? m
            .createQueryBuilder(MonthlyBadgeTargetEntity, 't')
            .select('t.badgeId', 'badgeId')
            .addSelect('COUNT(*)', 'count')
            .where('t.badgeId IN (:...ids)', { ids })
            .groupBy('t.badgeId')
            .getRawMany<{ badgeId: string; count: string }>()
        : Promise.resolve([]),
    ]);
    const targetCounts = new Map(
      targets.map((t) => [t.badgeId, Number(t.count)]),
    );
    return badges.map((b) => ({
      id: b.id,
      year: b.year!,
      month: b.month!,
      goal: goalRule(b).goal,
      targetPercent: goalRule(b).percent,
      weeklyTrainings: goalRule(b).weeklyTrainings,
      weeksOff: goalRule(b).weeksOff,
      weeks: weeksOfMonth({ year: b.year!, month: b.month! }).length,
      targetFloor: b.targetFloor!,
      targetStep: b.targetStep!,
      targetCeiling: b.targetCeiling!,
      isActive: b.isActive,
      imageUrl: b.imageMediaId
        ? (images.get(b.imageMediaId)?.url ?? null)
        : null,
      started: started(b, now),
      targets: targetCounts.get(b.id) ?? 0,
      earnedCount: counts.get(`${b.id}|1`) ?? 0,
    }));
  }
}

function started(badge: BadgeEntity, now: Date): boolean {
  return (
    compareMonths({ year: badge.year!, month: badge.month! }, monthOf(now)) <= 0
  );
}

/** 400 unless each level's threshold is above the one before. */
function assertLevelsGoUp(levels: BadgeLevelDto[]) {
  for (let i = 1; i < levels.length; i++) {
    if (levels[i].threshold <= levels[i - 1].threshold) {
      throw new BadRequestException(
        'Each level needs a higher threshold than the one before',
      );
    }
  }
}
