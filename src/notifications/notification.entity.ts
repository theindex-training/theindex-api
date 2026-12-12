import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { NotificationType } from './notification-type.enum';

/**
 * One notification for one account. `subjectId` is what it is about (an attendance, a
 * subscription, a settlement, an account): an account gets at most one of each type per subject,
 * so a job that runs again, or the backfill on start, never repeats one.
 */
@Entity('notifications')
@Index(['accountId', 'createdAt'])
@Index(['accountId', 'type', 'subjectId'], { unique: true })
@Index(['subjectId'])
export class NotificationEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  @Column({ type: 'varchar', length: 40 })
  type!: NotificationType;

  @Column({ type: 'uuid' })
  subjectId!: string;

  /** What the front needs to write the text (names, dates, figures as they were). */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  params!: Record<string, unknown>;

  /** When the person read it (clicked it, or "Mark all as read"); null while unread. */
  @Column({ type: 'timestamptz', nullable: true })
  readAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  /**
   * When it was last pushed to the account's devices, or set aside unpushed (its push group off);
   * null until then. A notification bumped since (`upsertFor`: a new reaction) is pushed again.
   */
  @Column({ type: 'timestamptz', nullable: true })
  pushedAt!: Date | null;
}
