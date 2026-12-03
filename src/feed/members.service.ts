import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AttendanceEntity } from '../attendance/attendance.entity';
import { BadgeKind } from '../badges/badge-enums';
import { TraineeBadgeEntity } from '../badges/badge.entity';
import { bestPerPerson } from '../benchmarks/benchmark-ranking';
import { BenchmarkResultEntity } from '../benchmarks/benchmark.entity';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import {
  audienceAllows,
  FeedAudience,
  FeedSettingKey,
  settingsFor,
} from './feed-rules';
import { FriendRelation } from './friends-rules';
import { FriendsService } from './friends.service';
import { FeedMember, FeedScore, FeedService, People } from './feed.service';

export type MemberPersonalBest = {
  benchmark: {
    id: string;
    kind: string;
    name: string;
    scoreType: string;
    timeCapSeconds: number | null;
  };
  scaled: boolean;
  score: FeedScore;
  performedOn: string;
};

/** A member's page as `GET /api/members/:accountId` gives it. */
export type MemberView = {
  member: FeedMember;
  isMe: boolean;
  /** When their account was created. */
  memberSince: Date;
  /** Who they share each kind with (the switches that apply to them). */
  shares: Partial<Record<FeedSettingKey, FeedAudience>>;
  /** How the viewer stands with them (friends, a request either way, blocked by the viewer). */
  relation: FriendRelation;
  /** Since when they and the viewer are friends; null otherwise. */
  friendsSince: Date | null;
  /** Trainings with attendance; null unless they share their trainings with the viewer (or it is the viewer). */
  trainings: number | null;
  /** Badges claimed; null unless they share their badges (or it is the viewer). */
  badges: number | null;
  /** Their best of each benchmark, Rx and scaled apart, by name; null unless they share them. */
  personalBests: MemberPersonalBest[] | null;
};

/**
 * Members' profile pages: who they are, and what they share (or everything, on one's own page).
 * Their posts come from the feed (`GET /api/feed?member=`).
 */
@Injectable()
export class MembersService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly feed: FeedService,
    private readonly photos: ProfilePhotosService,
    private readonly friends: FriendsService,
  ) {}

  async member(accountId: string, memberId: string): Promise<MemberView> {
    const viewer = await this.feed.viewer(accountId);
    const target = await this.feed.memberOf(memberId, viewer);
    if (!target) throw new NotFoundException('Member not found');
    const m = this.dataSource.manager;
    const isMe = viewer.accountId === memberId;
    const applicable = settingsFor(target.profile);
    const shares = Object.fromEntries(
      applicable.map((key) => [key, target.settings?.[key] ?? 'NOBODY']),
    ) as Partial<Record<FeedSettingKey, FeedAudience>>;
    const isFriend = viewer.friends.has(memberId);
    const sees = (key: FeedSettingKey) =>
      applicable.includes(key) &&
      (isMe || audienceAllows(shares[key], isFriend));
    const { relation, friendsSince } = await this.friends.standing(
      viewer,
      memberId,
    );
    const traineeId = target.traineeId;
    const owner =
      target.profile.kind === 'trainee'
        ? { traineeProfileId: target.profile.id }
        : { trainerProfileId: target.profile.id };

    const [trainings, badges, results] = await Promise.all([
      sees('trainings') && traineeId
        ? m.count(AttendanceEntity, { where: { traineeId } })
        : null,
      sees('badges') && traineeId
        ? // Claimed badges; a special one only once its owner shared it on the feed.
          m
            .createQueryBuilder(TraineeBadgeEntity, 'tb')
            .innerJoin('tb.badge', 'b')
            .where('tb.traineeId = :traineeId', { traineeId })
            .andWhere('tb.claimedAt IS NOT NULL')
            .andWhere(
              isMe ? 'true' : '(b.kind <> :special OR tb.sharedAt IS NOT NULL)',
              { special: BadgeKind.SPECIAL },
            )
            .getCount()
        : null,
      sees('records')
        ? m.find(BenchmarkResultEntity, {
            where: owner,
            relations: { benchmark: true },
          })
        : null,
    ]);

    const people = new People(m, this.photos);
    people.want(target.profile);
    await people.load();

    return {
      member: people.member(target.profile, target.account.id),
      isMe,
      memberSince: target.account.createdAt,
      shares,
      relation,
      friendsSince,
      trainings,
      badges,
      personalBests: results ? bests(results) : null,
    };
  }
}

/** The best result of each benchmark (Rx and scaled apart), by benchmark name. */
function bests(results: BenchmarkResultEntity[]): MemberPersonalBest[] {
  const groups = new Map<string, BenchmarkResultEntity[]>();
  for (const r of results) {
    if (!r.benchmark?.isActive) continue;
    const key = `${r.benchmarkId}:${r.scaled}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()]
    .map((group) => {
      const benchmark = group[0].benchmark!;
      const [best] = bestPerPerson(
        benchmark.scoreType,
        group.map((r) => ({ ...r, ownerKey: 'me', result: r })),
      );
      const r = best.result;
      return {
        benchmark: {
          id: benchmark.id,
          kind: benchmark.kind,
          name: benchmark.name,
          scoreType: benchmark.scoreType,
          timeCapSeconds: benchmark.timeCapSeconds,
        },
        scaled: r.scaled,
        score: {
          timeSeconds: r.timeSeconds,
          capped: r.capped,
          rounds: r.rounds,
          reps: r.reps,
          loadKg: r.loadKg,
        },
        performedOn: r.performedOn,
      };
    })
    .sort(
      (a, b) =>
        a.benchmark.name.localeCompare(b.benchmark.name) ||
        Number(a.scaled) - Number(b.scaled),
    );
}
