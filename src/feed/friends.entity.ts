import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';

/** Two members are friends: one row per pair, `accountA` < `accountB` (`friendPair`). */
@Entity('friendships')
@Index(['accountB'])
export class FriendshipEntity {
  @PrimaryColumn({ type: 'uuid' })
  accountA!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountA' })
  a?: AccountEntity;

  @PrimaryColumn({ type: 'uuid' })
  accountB!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountB' })
  b?: AccountEntity;

  @CreateDateColumn({ type: 'timestamptz' })
  since!: Date;
}

/**
 * A member asked another to be friends. Declined, it is kept (`declinedAt`) and still looks sent
 * to the asker, who is never told; withdrawn within a decline's cooldown it is kept too
 * (`withdrawnAt`), so asking again tells nobody. Accepting deletes it.
 */
@Entity('friend_requests')
@Index(['toAccountId'])
export class FriendRequestEntity {
  @PrimaryColumn({ type: 'uuid' })
  fromAccountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'fromAccountId' })
  from?: AccountEntity;

  @PrimaryColumn({ type: 'uuid' })
  toAccountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'toAccountId' })
  to?: AccountEntity;

  /** When it was (last) asked. */
  @Column({ type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  declinedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  withdrawnAt!: Date | null;
}

/**
 * A member blocked another. Either way round, the two stop seeing each other in the feed (posts,
 * names on class cards, comments, reactions, pages, the directory, suggestions), can't ask each
 * other to be friends, and any friendship or request between them ends. Nobody is told.
 */
@Entity('member_blocks')
@Index(['blockedAccountId'])
export class MemberBlockEntity {
  @PrimaryColumn({ type: 'uuid' })
  blockerAccountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'blockerAccountId' })
  blocker?: AccountEntity;

  @PrimaryColumn({ type: 'uuid' })
  blockedAccountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'blockedAccountId' })
  blocked?: AccountEntity;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/** A member doesn't want someone suggested again ("You trained together N times"). */
@Entity('friend_suggestion_dismissals')
export class FriendSuggestionDismissalEntity {
  @PrimaryColumn({ type: 'uuid' })
  accountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'accountId' })
  account?: AccountEntity;

  @PrimaryColumn({ type: 'uuid' })
  dismissedAccountId!: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'dismissedAccountId' })
  dismissed?: AccountEntity;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
