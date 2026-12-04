import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { FeedPostType } from '../feed/feed-post-type.enum';
import { FeedPostEntity } from '../feed/feed.entity';
import { FeedService } from '../feed/feed.service';
import { MembersService } from '../feed/members.service';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationEntity } from '../notifications/notification.entity';
import { BadgeKind } from './badge-enums';
import { lockTrainee } from './badge-lock';
import { BadgeEntity, TraineeBadgeEntity } from './badge.entity';
import { BadgesAdminService } from './badges-admin.service';
import { BadgesService } from './badges.service';
import {
  BADGES_NOT_SHARED,
  SpecialBadgesService,
} from './special-badges.service';

/**
 * BDG-70..: special badges, which an admin creates and awards to one trainee; the trainee claims
 * one like any badge and decides whether to share it on the feed. Badges start on 2027-01-01.
 */
describe('SpecialBadgesService (integration)', () => {
  const fixtures = setupIntegrationSuite();
  const special = (fx: Fixtures) => fx.moduleRef.get(SpecialBadgesService);
  const badges = (fx: Fixtures) => fx.moduleRef.get(BadgesService);
  const admin = (fx: Fixtures) => fx.moduleRef.get(BadgesAdminService);
  const feed = (fx: Fixtures) => fx.moduleRef.get(FeedService);
  const members = (fx: Fixtures) => fx.moduleRef.get(MembersService);

  let seq = 0;
  async function account(
    fx: Fixtures,
    role: AccountRole,
    profile: { traineeProfileId?: string; trainerProfileId?: string } = {},
  ) {
    seq += 1;
    return fx.ds.getRepository(AccountEntity).save({
      email: `special-${seq}@example.com`,
      passwordHash: null,
      role,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      ...profile,
    });
  }

  /** An admin who coaches (named by their trainer profile), a trainee with an account, a gym. */
  async function world(fx: Fixtures) {
    const [maria, coach, gym] = await Promise.all([
      fx.trainee('Maria'),
      fx.trainer('Coach Iva'),
      fx.location('Gym'),
    ]);
    const [mariaAccount, adminAccount] = await Promise.all([
      account(fx, AccountRole.TRAINEE, { traineeProfileId: maria.id }),
      account(fx, AccountRole.ADMIN, { trainerProfileId: coach.id }),
    ]);
    return { maria, coach, gym, mariaAccount, adminAccount };
  }

  const powerForTwo = (fx: Fixtures) =>
    special(fx).create({
      name: 'Power for Two',
      description: 'For training through the whole pregnancy.\nStrong for two.',
    });

  const notificationsOf = (fx: Fixtures, accountId: string) =>
    fx.ds.getRepository(NotificationEntity).find({
      where: { accountId },
      order: { createdAt: 'ASC' },
    });

  const badgePosts = (fx: Fixtures) =>
    fx.ds
      .getRepository(FeedPostEntity)
      .find({ where: { type: FeedPostType.BADGES } });

  it('BDG-70 creates, lists, changes and deletes special badges; an awarded one can’t be deleted', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const created = await powerForTwo(fx);
    expect(created).toMatchObject({
      name: 'Power for Two',
      description: 'For training through the whole pregnancy.\nStrong for two.',
      isActive: true,
      imageUrl: null,
      awardedCount: 0,
      awards: [],
    });
    const stored = await fx.ds
      .getRepository(BadgeEntity)
      .findOneByOrFail({ id: created.id });
    expect(stored.kind).toBe(BadgeKind.SPECIAL);

    const other = await special(fx).create({
      name: 'Comeback',
      description: 'Back after an injury.',
    });
    const catalogue = await admin(fx).catalogue();
    expect(catalogue.special.map((b) => b.name)).toEqual([
      'Comeback',
      'Power for Two',
    ]);
    // Special badges never show among the achievements.
    expect(catalogue.achievements.map((a) => a.id)).not.toContain(created.id);

    const changed = await special(fx).update(other.id, {
      name: 'The Comeback',
      isActive: false,
    });
    expect(changed).toMatchObject({
      name: 'The Comeback',
      description: 'Back after an injury.',
      isActive: false,
    });
    expect(await special(fx).delete(other.id)).toEqual({ deleted: true });
    expect(await rejectionOf(special(fx).details(other.id))).toBeInstanceOf(
      NotFoundException,
    );

    await special(fx).award(
      created.id,
      { traineeId: w.maria.id },
      w.adminAccount.id,
    );
    expect(await rejectionOf(special(fx).delete(created.id))).toBeInstanceOf(
      ConflictException,
    );
    // Another kind of badge is not a special one.
    await badges(fx).seedLibrary();
    const achievement = (await admin(fx).catalogue()).achievements[0];
    expect(
      await rejectionOf(special(fx).update(achievement.id, { name: 'X' })),
    ).toBeInstanceOf(NotFoundException);
  });

  it('BDG-71 an award before the launch waits for it: admins see it, the trainee from the launch day (told once then), trainers never', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const badge = await powerForTwo(fx);
    freezeTime('2026-12-10T10:00:00Z');

    const award = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id, note: '  So proud of you!  ' },
      w.adminAccount.id,
    );
    expect(award).toMatchObject({
      trainee: { id: w.maria.id, name: 'Maria', isActive: true },
      awardedAt: new Date('2026-12-10T10:00:00Z'),
      awardedBy: { accountId: w.adminAccount.id, name: 'Coach Iva' },
      note: 'So proud of you!',
      claimedAt: null,
      sharedAt: null,
    });
    // Nothing is told before badges start.
    expect(await notificationsOf(fx, w.mariaAccount.id)).toEqual([]);

    // The trainee's own view waits for the launch, the count to claim included.
    const before = await badges(fx).overview(w.maria.id);
    expect(before.special).toEqual([]);
    expect(before.toClaim).toBe(0);

    const admins = await badges(fx).overview(w.maria.id, new Date(), {
      special: 'ADMIN',
    });
    expect(admins.toClaim).toBe(1);
    expect(admins.special).toEqual([
      expect.objectContaining({
        id: award.id,
        badgeId: badge.id,
        name: 'Power for Two',
        description:
          'For training through the whole pregnancy.\nStrong for two.',
        note: 'So proud of you!',
        awardedBy: { accountId: w.adminAccount.id, name: 'Coach Iva' },
        claimedAt: null,
      }),
    ]);
    // A trainer's view leaves them out, the count to claim included.
    const trainers = await badges(fx).overview(w.maria.id, new Date(), {
      special: 'NONE',
    });
    expect(trainers.special).toEqual([]);
    expect(trainers.toClaim).toBe(0);

    // The launch day's run tells her, once, and her own view shows it from then on.
    freezeTime('2027-01-01T08:00:00Z');
    const launched = await badges(fx).overview(w.maria.id);
    expect(launched.special.map((s) => s.id)).toEqual([award.id]);
    expect(launched.toClaim).toBe(1);
    await badges(fx).runDaily();
    await badges(fx).runDaily();
    const told = (await notificationsOf(fx, w.mariaAccount.id)).filter(
      (n) => n.type === NotificationType.BADGE_AWARDED,
    );
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      subjectId: award.id,
      readAt: null,
      params: {
        name: 'Power for Two',
        note: 'So proud of you!',
        awardedByName: 'Coach Iva',
      },
    });
  });

  it('BDG-72 after the launch the trainee is told at once; once per trainee, active badges and trainees only', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const badge = await powerForTwo(fx);
    freezeTime('2027-02-03T10:00:00Z');

    const award = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id, note: '' },
      w.adminAccount.id,
    );
    expect(award.note).toBeNull();
    const told = await notificationsOf(fx, w.mariaAccount.id);
    expect(told).toEqual([
      expect.objectContaining({
        type: NotificationType.BADGE_AWARDED,
        subjectId: award.id,
        params: {
          name: 'Power for Two',
          note: null,
          awardedByName: 'Coach Iva',
        },
      }),
    ]);

    // Once per trainee.
    expect(
      await rejectionOf(
        special(fx).award(
          badge.id,
          { traineeId: w.maria.id },
          w.adminAccount.id,
        ),
      ),
    ).toBeInstanceOf(ConflictException);
    // An inactive trainee, an unknown one, an inactive badge.
    const gone = await fx.trainee('Gone', { isActive: false });
    expect(
      await rejectionOf(
        special(fx).award(badge.id, { traineeId: gone.id }, w.adminAccount.id),
      ),
    ).toBeInstanceOf(BadRequestException);
    expect(
      await rejectionOf(
        special(fx).award(
          badge.id,
          { traineeId: '00000000-0000-4000-8000-000000000000' },
          w.adminAccount.id,
        ),
      ),
    ).toBeInstanceOf(NotFoundException);
    const ana = await fx.trainee('Ana');
    await special(fx).update(badge.id, { isActive: false });
    expect(
      await rejectionOf(
        special(fx).award(badge.id, { traineeId: ana.id }, w.adminAccount.id),
      ),
    ).toBeInstanceOf(ConflictException);

    // An admin without a profile is named by nobody.
    await special(fx).update(badge.id, { isActive: true });
    const plainAdmin = await account(fx, AccountRole.ADMIN);
    const anas = await special(fx).award(
      badge.id,
      { traineeId: ana.id },
      plainAdmin.id,
    );
    expect(anas.awardedBy).toEqual({ accountId: plainAdmin.id, name: null });

    const details = await special(fx).details(badge.id);
    expect(details.awardedCount).toBe(2);
    expect(details.awards.map((a) => a.trainee.name).sort()).toEqual([
      'Ana',
      'Maria',
    ]);
  });

  it('BDG-73 working out the trainee’s badges never takes back an unclaimed special badge', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const badge = await powerForTwo(fx);
    await badges(fx).seedLibrary();
    freezeTime('2027-01-10T08:00:00Z');
    const award = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id },
      w.adminAccount.id,
    );
    const training = await fx.attend(
      w.maria.id,
      w.coach.id,
      w.gym.id,
      '2027-01-09T17:00:00.000Z',
    );
    await fx.attendance.remove(training.attendance.id);
    await badges(fx).refreshTrainee(w.maria.id);
    await badges(fx).runDaily();

    const rows = await fx.ds
      .getRepository(TraineeBadgeEntity)
      .find({ where: { traineeId: w.maria.id } });
    expect(rows.map((r) => r.id)).toEqual([award.id]);
    expect(
      (await notificationsOf(fx, w.mariaAccount.id)).map((n) => n.type),
    ).toContain(NotificationType.BADGE_AWARDED);
  });

  it('BDG-74 an unclaimed award can be taken back with its notification; a claimed one can’t', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const badge = await powerForTwo(fx);
    freezeTime('2027-01-10T08:00:00Z');
    const award = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id },
      w.adminAccount.id,
    );
    expect(await special(fx).revoke(award.id)).toEqual({ deleted: true });
    expect(
      await fx.ds
        .getRepository(TraineeBadgeEntity)
        .count({ where: { traineeId: w.maria.id } }),
    ).toBe(0);
    expect(await notificationsOf(fx, w.mariaAccount.id)).toEqual([]);
    expect(await rejectionOf(special(fx).revoke(award.id))).toBeInstanceOf(
      NotFoundException,
    );

    // Awarded again (after taking it back), claimed: it stays.
    const again = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id },
      w.adminAccount.id,
    );
    await badges(fx).claim(w.maria.id, again.id);
    expect(await rejectionOf(special(fx).revoke(again.id))).toBeInstanceOf(
      ConflictException,
    );

    // Only special awards are taken back this way.
    await badges(fx).seedLibrary();
    await fx.attend(w.maria.id, w.coach.id, w.gym.id, '2027-01-09T17:00:00Z');
    const earned = await fx.ds.getRepository(TraineeBadgeEntity).findOneOrFail({
      where: { traineeId: w.maria.id, level: 1 },
      order: { createdAt: 'DESC' },
    });
    expect(earned.id).not.toBe(again.id);
    expect(await rejectionOf(special(fx).revoke(earned.id))).toBeInstanceOf(
      NotFoundException,
    );
  });

  it('BDG-77 the daily job never tells a trainee about an award taken back while it runs', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const badge = await powerForTwo(fx);
    freezeTime('2026-12-10T10:00:00Z');
    const award = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id, note: 'A private note' },
      w.adminAccount.id,
    );
    freezeTime('2027-01-01T08:00:00Z');

    // An admin takes it back meanwhile: the award is deleted, not committed yet, under the
    // trainee's lock (as revoke does).
    const qr = fx.ds.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await lockTrainee(qr.manager, w.maria.id);
      await qr.manager.delete(TraineeBadgeEntity, { id: award.id });
      const job = special(fx).notifyPending();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await qr.commitTransaction();
      expect(await job).toBe(0);
    } finally {
      await qr.release();
    }

    expect(await notificationsOf(fx, w.mariaAccount.id)).toEqual([]);
  });

  it('BDG-75 claiming never posts it; the trainee shares it on the feed if she wants, while she shares her badges', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const badge = await powerForTwo(fx);
    const ana = await fx.trainee('Ana');
    const anaAccount = await account(fx, AccountRole.TRAINEE, {
      traineeProfileId: ana.id,
    });
    await feed(fx).updateSettings(anaAccount.id, { badges: 'EVERYONE' });
    freezeTime('2027-01-10T08:00:00Z');
    const award = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id },
      w.adminAccount.id,
    );

    // Not before she claims it.
    expect(
      await rejectionOf(special(fx).share(w.maria.id, award.id)),
    ).toBeInstanceOf(ConflictException);

    const claimed = await badges(fx).claimAll(w.maria.id);
    expect(claimed.claimed.map((c) => c.id)).toEqual([award.id]);
    expect(await badgePosts(fx)).toEqual([]);
    const notification = (await notificationsOf(fx, w.mariaAccount.id))[0];
    expect(notification.readAt).not.toBeNull();

    // She shares her badges with nobody (the default): she must choose an audience first.
    const refused = await rejectionOf(special(fx).share(w.maria.id, award.id));
    expect(refused).toBeInstanceOf(ConflictException);
    expect((refused as ConflictException).getResponse()).toMatchObject({
      error: BADGES_NOT_SHARED,
    });
    expect(await badgePosts(fx)).toEqual([]);

    // Not even claimed, her badges count leaves it out on her page as others see it.
    await feed(fx).updateSettings(w.mariaAccount.id, { badges: 'EVERYONE' });
    expect(
      (await members(fx).member(anaAccount.id, w.mariaAccount.id)).badges,
    ).toBe(0);
    expect(
      (await members(fx).member(w.mariaAccount.id, w.mariaAccount.id)).badges,
    ).toBe(1);

    // Someone else can't share it.
    expect(
      await rejectionOf(special(fx).share(ana.id, award.id)),
    ).toBeInstanceOf(NotFoundException);

    freezeTime('2027-01-10T09:00:00Z');
    const shared = await special(fx).share(w.maria.id, award.id);
    expect(shared.sharedAt).toEqual(new Date('2027-01-10T09:00:00Z'));
    await special(fx).share(w.maria.id, award.id);
    const posts = await badgePosts(fx);
    expect(posts).toHaveLength(1);
    expect(posts[0].actorAccountId).toBe(w.mariaAccount.id);

    // Others see the post, with the badge's name and description.
    const page = await feed(fx).feed(anaAccount.id);
    const post = page.posts.find((p) => p.type === FeedPostType.BADGES);
    expect(post?.badges).toEqual([
      expect.objectContaining({
        traineeBadgeId: award.id,
        kind: BadgeKind.SPECIAL,
        name: 'Power for Two',
        description:
          'For training through the whole pregnancy.\nStrong for two.',
      }),
    ]);
    expect(
      (await members(fx).member(anaAccount.id, w.mariaAccount.id)).badges,
    ).toBe(1);
    expect((await badges(fx).overview(w.maria.id)).special[0].sharedAt).toEqual(
      new Date('2027-01-10T09:00:00Z'),
    );
  });

  it('BDG-76 claiming one special badge alone posts nothing either, and other badges claimed with it still post', async () => {
    const fx = fixtures();
    const w = await world(fx);
    const badge = await powerForTwo(fx);
    await badges(fx).seedLibrary();
    await feed(fx).updateSettings(w.mariaAccount.id, { badges: 'EVERYONE' });
    freezeTime('2027-01-10T08:00:00Z');
    const award = await special(fx).award(
      badge.id,
      { traineeId: w.maria.id },
      w.adminAccount.id,
    );
    await badges(fx).claim(w.maria.id, award.id);
    expect(await badgePosts(fx)).toEqual([]);

    await fx.attend(w.maria.id, w.coach.id, w.gym.id, '2027-01-09T17:00:00Z');
    const { claimed } = await badges(fx).claimAll(w.maria.id);
    expect(claimed.length).toBeGreaterThan(0);
    const posts = await badgePosts(fx);
    expect(posts).toHaveLength(1);
    const refs = posts[0].params.badges as { traineeBadgeId: string }[];
    expect(refs.map((r) => r.traineeBadgeId)).not.toContain(award.id);
  });
});
