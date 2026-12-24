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
import { AccountRole } from '../common/enums/account-role.enum';
import { FeedbackCategory, FeedbackStatus } from './feedback-enums';

/**
 * Feedback someone sent to the admins. It outlives the sender's account: `accountId` is then null,
 * and `authorName` / `authorRole` (as they were when it was sent) say who it was.
 */
@Entity('feedback')
@Index(['accountId', 'createdAt'])
@Index(['status', 'createdAt'])
export class FeedbackEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', nullable: true })
  accountId!: string | null;

  @ManyToOne(() => AccountEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity | null;

  /** The sender's name when it was sent (their email when they had none). */
  @Column({ type: 'varchar' })
  authorName!: string;

  @Column({ type: 'varchar', length: 16 })
  authorRole!: AccountRole;

  @Column({ type: 'varchar', length: 24 })
  category!: FeedbackCategory;

  /** Plain text; line breaks are kept. */
  @Column({ type: 'text' })
  message!: string;

  @Column({ type: 'varchar', length: 16, default: FeedbackStatus.NEW })
  status!: FeedbackStatus;

  /** What the admin wrote to the sender when closing it. Kept when it is opened again. */
  @Column({ type: 'text', nullable: true })
  reply!: string | null;

  /** When an admin addressed or declined it; null while it is new. */
  @Column({ type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
