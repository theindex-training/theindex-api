import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AppPlatform } from './app-platform.enum';

/**
 * The installed app (the web app added to a home screen) on one kind of device of an account:
 * one row per account and platform, so an iPhone and a Mac each keep their own dates. Written
 * by `POST /api/app-usage`; deleting the account deletes its rows.
 */
@Entity('app_installs')
export class AppInstallEntity {
  @PrimaryColumn({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  @PrimaryColumn({ type: 'varchar', length: 16 })
  platform!: AppPlatform;

  /** The first report from this platform. */
  @Column({ type: 'timestamptz' })
  firstSeenAt!: Date;

  /** The latest report from this platform. */
  @Column({ type: 'timestamptz' })
  lastSeenAt!: Date;
}
