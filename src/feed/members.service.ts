import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, IsNull, Not } from 'typeorm';
import { AttendanceEntity } from '../attendance/attendance.entity';
import { TraineeBadgeEntity } from '../badges/badge.entity';
import { bestPerPerson } from '../benchmarks/benchmark-ranking';
import { BenchmarkResultEntity } from '../benchmarks/benchmark.entity';
import { ProfilePhotosService } from '../profile-photos/profile-photos.service';
import { FeedSettingKey, settingsFor } from './feed-rules';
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
  /** What they share (the switches that apply to them). */
  shares: Partial<Record<FeedSettingKey, boolean>>;
  /** Trainings with attendance; null unless they share their trainings (or it is the viewer). */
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
  ) {}

  async member(accountId: string, memberId: string): Promise<MemberView> {
    const viewer = await this.feed.viewer(accountId);
    const target = await this.feed.memberOf(memberId);
    if (!target) throw new NotFoundException('Member not found');
    const m = this.dataSource.manager;
    const isMe = viewer.accountId === memberId;
    const applicable = settingsFor(target.profile);
    const shares = Object.fromEntries(
      applicable.map((key) => [key, !!target.settings?.[key]]),
    ) as Partial<Record<FeedSettingKey, boolean>>;
    const sees = (key: FeedSettingKey) =>
      applicable.includes(key) && (isMe || !!shares[key]);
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
        ? m.count(TraineeBadgeEntity, {
            where: { traineeId, claimedAt: Not(IsNull()) },
          })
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
