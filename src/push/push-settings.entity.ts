import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';

/**
 * An account's push choices, for all its devices: which groups (`push-groups.ts`) are on, and the
 * quiet hours (`quiet-hours.ts`). No row means the defaults.
 */
@Entity('push_settings')
export class PushSettingsEntity {
  @PrimaryColumn({ type: 'uuid' })
  accountId!: string;

  @OneToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  /** The groups the person switched, `{ REACTIONS: true }`; the others keep their default. */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  groups!: Record<string, boolean>;

  @Column({ type: 'boolean', default: true })
  quietEnabled!: boolean;

  @Column({ type: 'varchar', length: 5, default: '22:00' })
  quietStart!: string;

  @Column({ type: 'varchar', length: 5, default: '07:00' })
  quietEnd!: string;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
