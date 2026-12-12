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
import { AppPlatform } from '../app-usage/app-platform.enum';
import type { PushLang } from './push-texts';

/**
 * One device (a browser, or an app on a home screen) that gets an account's pushes: the address
 * its push service gave it and the keys its messages are encrypted with. A device subscribes
 * again under whoever signs in on it; the row goes with the account, when the person turns push
 * off or signs out, and when the push service says the device is gone.
 */
@Entity('push_subscriptions')
@Index(['accountId'])
export class PushSubscriptionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  /** The push service's address for this device (unique: one device, one row). */
  @Index({ unique: true })
  @Column({ type: 'text' })
  endpoint!: string;

  @Column({ type: 'varchar', length: 200 })
  p256dh!: string;

  @Column({ type: 'varchar', length: 100 })
  auth!: string;

  @Column({ type: 'varchar', length: 16 })
  platform!: AppPlatform;

  /** The browser, for "Your devices" (CHROME, SAFARI, EDGE, FIREFOX, SAMSUNG, OTHER). */
  @Column({ type: 'varchar', length: 16 })
  browser!: string;

  /** The language its pushes are written in (the app's language on the device). */
  @Column({ type: 'varchar', length: 2 })
  lang!: PushLang;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  /** When its push service last took a message for it. */
  @Column({ type: 'timestamptz', nullable: true })
  lastSuccessAt!: Date | null;
}
