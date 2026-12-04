import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { MediaEntity } from '../media/media.entity';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { AchievementMeasure, BadgeKind, BadgeMaterial } from './badge-enums';
import { MonthlyGoal } from './monthly-goals';

/**
 * A badge trainees can earn: a month's challenge (`MONTHLY`, with its goal and the rule of its
 * targets), an achievement (`ACHIEVEMENT`, with its levels), a year's Grand Slam (`YEARLY`) or a
 * special badge an admin awards (`SPECIAL`, with its description). Inactive badges earn nothing
 * new (an inactive special badge can't be awarded); what was earned stays.
 */
@Entity('badges')
@Index('UQ_badges_month', ['year', 'month'], {
  unique: true,
  where: `"kind" = 'MONTHLY'`,
})
@Index('UQ_badges_year', ['year'], {
  unique: true,
  where: `"kind" = 'YEARLY'`,
})
export class BadgeEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 20 })
  kind!: BadgeKind;

  /**
   * An achievement's or a year's name (English only, e.g. "Grand Slam 2027"), a special badge's
   * (as the admin typed it); null for a month, which the front names by its date.
   */
  @Column({ type: 'varchar', length: 60, nullable: true })
  name!: string | null;

  /** A special badge's description, as the admin typed it (line breaks kept); null for others. */
  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /** What an achievement counts; null for a month. */
  @Column({ type: 'varchar', length: 30, nullable: true })
  measure!: AchievementMeasure | null;

  /** A month's year and month (1–12), a year's year; null for an achievement. */
  @Column({ type: 'smallint', nullable: true })
  year!: number | null;

  @Column({ type: 'smallint', nullable: true })
  month!: number | null;

  /** A month's goal (`monthly-goals.ts`); null for other kinds, and TRAININGS when unset. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  goal!: MonthlyGoal | null;

  /** BOOKED_SHARE: the share of trainings to book first, 1–100. */
  @Column({ type: 'smallint', nullable: true })
  targetPercent!: number | null;

  /** STEADY_WEEKS: the trainings that make a week count. */
  @Column({ type: 'smallint', nullable: true })
  weeklyTrainings!: number | null;

  /** STEADY_WEEKS: the weeks that may be missed. */
  @Column({ type: 'smallint', nullable: true })
  weeksOff!: number | null;

  /**
   * A month's target rule (`monthly-target.ts`): at least `targetFloor` (BOOKED_SHARE: the
   * fewest trainings) ...
   */
  @Column({ type: 'smallint', nullable: true })
  targetFloor!: number | null;

  /** ... the trainee's usual number of trainings plus `targetStep` ... */
  @Column({ type: 'smallint', nullable: true })
  targetStep!: number | null;

  /** ... and at most `targetCeiling`. */
  @Column({ type: 'smallint', nullable: true })
  targetCeiling!: number | null;

  /** The artwork (a month's, or an achievement's for levels without their own); null: drawn by the front. */
  @Column({ type: 'uuid', nullable: true })
  imageMediaId!: string | null;

  @ManyToOne(() => MediaEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'imageMediaId' })
  image?: MediaEntity | null;

  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  /** Achievements are listed by it, then by name. */
  @Column({ type: 'integer', default: 0 })
  position!: number;

  @OneToMany(() => BadgeLevelEntity, (level) => level.badge)
  levels?: BadgeLevelEntity[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}

/** One level of an achievement: reached at `threshold` (100 trainings), in a material. */
@Entity('badge_levels')
@Index(['badgeId', 'level'], { unique: true })
export class BadgeLevelEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  badgeId!: string;

  @ManyToOne(() => BadgeEntity, (badge) => badge.levels, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'badgeId' })
  badge?: BadgeEntity;

  /** 1, 2, 3... in order of `threshold`. */
  @Column({ type: 'smallint' })
  level!: number;

  @Column({ type: 'integer' })
  threshold!: number;

  @Column({ type: 'varchar', length: 20 })
  material!: BadgeMaterial;

  /** The level's own artwork (the badge's design in its material); null: the badge's, or drawn. */
  @Column({ type: 'uuid', nullable: true })
  imageMediaId!: string | null;

  @ManyToOne(() => MediaEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'imageMediaId' })
  image?: MediaEntity | null;
}

/**
 * A trainee's target for a month's challenge, fixed when the month starts (or when the trainee is
 * first seen in it) and never changed during the month.
 */
@Entity('monthly_badge_targets')
@Index(['badgeId', 'traineeId'], { unique: true })
@Index(['traineeId'])
export class MonthlyBadgeTargetEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  badgeId!: string;

  @ManyToOne(() => BadgeEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'badgeId' })
  badge?: BadgeEntity;

  @Column({ type: 'uuid' })
  traineeId!: string;

  @ManyToOne(() => TraineeProfileEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'traineeId' })
  trainee?: TraineeProfileEntity;

  /** Trainings to reach in the month. */
  @Column({ type: 'smallint' })
  target!: number;

  /** The trainee's usual trainings a month when the target was set (`usualTrainings`). */
  @Column({ type: 'smallint' })
  baseline!: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * A badge a trainee earned: a month (level 1), an achievement's level, a Grand Slam or a special
 * badge an admin awarded (level 1). `earnedAt` is when it happened (the training that reached it,
 * possibly long before badges existed; the moment of the award); `claimedAt` when the trainee
 * opened it in the app. Unclaimed ones are checked again on every change and go when no longer
 * earned; claimed ones stay. Special badges are never worked out: they stay until an admin takes
 * back an unclaimed one.
 */
@Entity('trainee_badges')
@Index(['traineeId', 'badgeId', 'level'], { unique: true })
@Index(['badgeId', 'level'])
export class TraineeBadgeEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  traineeId!: string;

  @ManyToOne(() => TraineeProfileEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'traineeId' })
  trainee?: TraineeProfileEntity;

  @Column({ type: 'uuid' })
  badgeId!: string;

  @ManyToOne(() => BadgeEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'badgeId' })
  badge?: BadgeEntity;

  @Column({ type: 'smallint' })
  level!: number;

  @Column({ type: 'timestamptz' })
  earnedAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  claimedAt!: Date | null;

  /** A special badge: the admin who awarded it (null once that account is deleted). */
  @Column({ type: 'uuid', nullable: true })
  awardedByAccountId!: string | null;

  @ManyToOne(() => AccountEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'awardedByAccountId' })
  awardedBy?: AccountEntity | null;

  /** A special badge: the admin's note to the trainee, or null. */
  @Column({ type: 'varchar', length: 300, nullable: true })
  note!: string | null;

  /**
   * A special badge: when the trainee shared it on the feed (they choose to; it is never posted on
   * its own), or null.
   */
  @Column({ type: 'timestamptz', nullable: true })
  sharedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
