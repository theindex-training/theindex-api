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
 * What a member shares with the others, one switch per kind of post, all off until they choose
 * (opt-in). `decidedAt` is when they last answered the feed's invitation (null: show it).
 */
@Entity('feed_settings')
export class FeedSettingsEntity {
  @PrimaryColumn({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  @Column({ type: 'boolean', default: false })
  trainings!: boolean;

  @Column({ type: 'boolean', default: false })
  badges!: boolean;

  @Column({ type: 'boolean', default: false })
  records!: boolean;

  @Column({ type: 'boolean', default: false })
  joined!: boolean;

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
