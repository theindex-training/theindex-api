import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { FeedPostType } from './feed-post-type.enum';
import type { FeedAudience } from './feed-rules';

/**
 * One thing that happened, in the members' feed. A personal post (joined, badges, record) is about
 * its actor, the member's account; a training card has none and is keyed by its gym, start and
 * trainer, as attendance stores them. Who may see a post, and what of it, is worked out when the
 * feed is read (`feed-rules.ts`), from the sharing settings as they are then.
 */
@Entity('feed_posts')
@Index(['postedAt', 'id'])
@Index(['actorAccountId', 'postedAt'])
@Index(['type', 'subjectId'], {
  unique: true,
  where: `"type" <> 'TRAINING'`,
})
@Index(['locationId', 'trainedAt', 'trainerId'], {
  unique: true,
  where: `"type" = 'TRAINING'`,
})
export class FeedPostEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 20 })
  type!: FeedPostType;

  /** The member it is about; null for a training card. Deleting the account deletes its posts. */
  @Column({ type: 'uuid', nullable: true })
  actorAccountId!: string | null;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'actorAccountId' })
  actor?: AccountEntity | null;

  /** What it is about: the account, the first claimed badge, the result; null for a training. */
  @Column({ type: 'uuid', nullable: true })
  subjectId!: string | null;

  /** A training card's gym, start and trainer (the attendance key); null otherwise. */
  @Column({ type: 'uuid', nullable: true })
  locationId!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  trainedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  trainerId!: string | null;

  /** What the post needs beyond its subject (a training's end, the claimed badges). */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  params!: Record<string, unknown>;

  /**
   * When it entered the feed, which is newest first by it. A training card's is the later of the
   * training's end and the moment it was created, so it shows only once the class is over.
   */
  @Column({ type: 'timestamptz' })
  postedAt!: Date;

  /** Its actor took it off the feed ("Remove from feed"); they still see it on Mine. */
  @Column({ type: 'timestamptz', nullable: true })
  hiddenAt!: Date | null;

  /** An admin removed it: nobody sees it any more. */
  @Column({ type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * What a member shares, one switch per kind of post, each `NOBODY` (the default: opt-in),
 * `FRIENDS` or `EVERYONE` (`FeedAudience`). `decidedAt` is when they last answered the feed's
 * invitation (null: show it).
 */
@Entity('feed_settings')
export class FeedSettingsEntity {
  @PrimaryColumn({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  @Column({ type: 'varchar', length: 10, default: 'NOBODY' })
  trainings!: FeedAudience;

  @Column({ type: 'varchar', length: 10, default: 'NOBODY' })
  badges!: FeedAudience;

  @Column({ type: 'varchar', length: 10, default: 'NOBODY' })
  records!: FeedAudience;

  @Column({ type: 'varchar', length: 10, default: 'NOBODY' })
  joined!: FeedAudience;

  @Column({ type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}

/** A member took themselves off a training card ("Remove from feed" on a class they attended). */
@Entity('feed_post_exclusions')
export class FeedPostExclusionEntity {
  @PrimaryColumn({ type: 'uuid' })
  postId!: string;

  @ManyToOne(() => FeedPostEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'postId' })
  post?: FeedPostEntity;

  @PrimaryColumn({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/** A member's reaction to a post: one per member and post, changeable. */
@Entity('feed_reactions')
@Index(['postId', 'type'])
export class FeedReactionEntity {
  @PrimaryColumn({ type: 'uuid' })
  postId!: string;

  @ManyToOne(() => FeedPostEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'postId' })
  post?: FeedPostEntity;

  @PrimaryColumn({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  /** `REACTION_TYPES` (text, like the post types). */
  @Column({ type: 'varchar', length: 10 })
  type!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * A comment on a post, or a reply to one (`parentId`: replies are one level deep, always to a
 * top-level comment). Deleted by its author while it has replies, it stays as "Comment deleted"
 * (`deletedAt`, its text cleared); removed by an admin, as "Comment removed" (`removedAt`).
 */
@Entity('feed_comments')
@Index(['postId', 'createdAt'])
export class FeedCommentEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  postId!: string;

  @ManyToOne(() => FeedPostEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'postId' })
  post?: FeedPostEntity;

  @Column({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  @Index()
  @Column({ type: 'uuid', nullable: true })
  parentId!: string | null;

  @ManyToOne(() => FeedCommentEntity, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'parentId' })
  parent?: FeedCommentEntity | null;

  /** Plain text, trimmed, line breaks kept (1–500 characters). */
  @Column({ type: 'text' })
  body!: string;

  @Column({ type: 'timestamptz', nullable: true })
  editedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * A member reported a post or a comment to the admins: one per member and item. Resolved when an
 * admin removes the item or dismisses its reports.
 */
@Entity('feed_reports')
@Index(['reporterAccountId', 'postId'], {
  unique: true,
  where: `"commentId" IS NULL`,
})
@Index(['reporterAccountId', 'commentId'], {
  unique: true,
  where: `"commentId" IS NOT NULL`,
})
@Index(['postId'])
export class FeedReportEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  postId!: string;

  @ManyToOne(() => FeedPostEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'postId' })
  post?: FeedPostEntity;

  @Column({ type: 'uuid', nullable: true })
  commentId!: string | null;

  @ManyToOne(() => FeedCommentEntity, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'commentId' })
  comment?: FeedCommentEntity | null;

  @Column({ type: 'uuid' })
  reporterAccountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'reporterAccountId' })
  reporter?: AccountEntity;

  @Column({ type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
