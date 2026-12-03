import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { authImports } from '../../test/int/auth-setup';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountEntity } from '../accounts/account.entity';
import { BenchmarksModule } from '../benchmarks/benchmarks.module';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { NotificationEntity } from '../notifications/notification.entity';
import { NotificationType } from '../notifications/notification-type.enum';
import { FeedInteractionsService } from './feed-interactions.service';
import { FeedPostType } from './feed-post-type.enum';
import { FeedPostEntity } from './feed.entity';
import { FeedService } from './feed.service';
import { FriendsService } from './friends.service';
import { MembersService } from './members.service';

/** Classes in Sofia (UTC+2), on three Tuesdays before Dec 10, 2026. */
const CLASSES = [
  '2026-11-17T16:30:00.000Z',
  '2026-11-24T16:30:00.000Z',
  '2026-12-01T16:30:00.000Z',
];
const NOW = '2026-12-10T10:00:00Z';

/**
 * FR-01..FR-09: friends in the feed (phase 3): requests, friendships, friends-only sharing, the
 * Friends tab, blocks, the directory and suggestions, against the real services and the test
 * database.
 */
describe('FriendsService (integration)', () => {
  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), BenchmarksModule],
  });
  const friends = (fx: Fixtures) => fx.moduleRef.get(FriendsService);
  const feed = (fx: Fixtures) => fx.moduleRef.get(FeedService);
  const talk = (fx: Fixtures) => fx.moduleRef.get(FeedInteractionsService);
  const members = (fx: Fixtures) => fx.moduleRef.get(MembersService);
  const notes = (fx: Fixtures, accountId: string, type: NotificationType) =>
    fx.ds
      .getRepository(NotificationEntity)
      .find({ where: { accountId, type }, order: { createdAt: 'ASC' } });

  let seq = 0;
  async function account(
    fx: Fixtures,
    role: AccountRole,
    extra: Partial<AccountEntity> = {},
  ) {
    seq += 1;
    return fx.ds.getRepository(AccountEntity).save({
      email: `friend-${seq}@example.com`,
      passwordHash: null,
      role,
      status: AccountStatus.ACTIVE,
      hasUpdatedInitialPassword: true,
      consentAt: new Date(),
      ...extra,
    });
  }

  async function member(fx: Fixtures, name: string) {
    const profile = await fx.trainee(name);
    const acc = await account(fx, AccountRole.TRAINEE, {
      traineeProfileId: profile.id,
    });
    return { profile, id: acc.id };
  }

  async function world(fx: Fixtures) {
    freezeTime(NOW);
    const ana = await member(fx, 'Ana');
    const boris = await member(fx, 'Boris');
    const chris = await member(fx, 'Chris');
    const admin = await account(fx, AccountRole.ADMIN);
    return { ana, boris, chris, admin };
  }

  async function befriend(fx: Fixtures, a: string, b: string) {
    await friends(fx).request(a, b);
    await friends(fx).accept(b, a);
  }

  async function joinedPost(fx: Fixtures, accountId: string) {
    await feed(fx).memberJoined(fx.ds.manager, accountId);
    return fx.ds.getRepository(FeedPostEntity).findOneByOrFail({
      type: FeedPostType.JOINED,
      actorAccountId: accountId,
    });
  }

  describe('requests', () => {
    it('FR-01 a request tells the other; accepting makes friends and tells the asker', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);

      expect(await friends(fx).request(ana.id, boris.id)).toEqual({
        relation: 'REQUEST_SENT',
      });
      const [asked] = await notes(
        fx,
        boris.id,
        NotificationType.FRIEND_REQUEST,
      );
      expect(asked).toMatchObject({
        subjectId: ana.id,
        params: { name: 'Ana' },
        readAt: null,
      });
      expect(await friends(fx).incomingCount(boris.id)).toEqual({
        incoming: 1,
      });
      expect((await friends(fx).overview(ana.id)).outgoing).toMatchObject([
        { member: { name: 'Boris' } },
      ]);
      // Asking again changes nothing.
      await friends(fx).request(ana.id, boris.id);
      expect(
        await notes(fx, boris.id, NotificationType.FRIEND_REQUEST),
      ).toHaveLength(1);

      expect(await friends(fx).accept(boris.id, ana.id)).toEqual({
        relation: 'FRIENDS',
      });
      const overview = await friends(fx).overview(ana.id);
      expect(overview.friends.map((f) => f.member.name)).toEqual(['Boris']);
      expect(overview.outgoing).toEqual([]);
      expect((await friends(fx).overview(boris.id)).incoming).toEqual([]);
      const [read] = await notes(fx, boris.id, NotificationType.FRIEND_REQUEST);
      expect(read.readAt).not.toBeNull();
      const [accepted] = await notes(
        fx,
        ana.id,
        NotificationType.FRIEND_ACCEPTED,
      );
      expect(accepted).toMatchObject({
        subjectId: boris.id,
        params: { name: 'Boris' },
      });
      expect(
        await rejectionOf(friends(fx).request(ana.id, boris.id)),
      ).toBeInstanceOf(ConflictException);

      // Either side ends it, silently.
      expect(await friends(fx).unfriend(boris.id, ana.id)).toEqual({
        relation: 'NONE',
      });
      expect((await friends(fx).overview(ana.id)).friends).toEqual([]);
    });

    it('FR-02 asking someone who asked first makes friends at once', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      await friends(fx).request(ana.id, boris.id);
      expect(await friends(fx).request(boris.id, ana.id)).toEqual({
        relation: 'FRIENDS',
      });
      expect((await friends(fx).overview(ana.id)).friends).toHaveLength(1);
      expect(
        await notes(fx, ana.id, NotificationType.FRIEND_ACCEPTED),
      ).toHaveLength(1);
    });

    it('FR-03 a decline is silent: it still looks sent, and asking again tells nobody for 30 days', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      await friends(fx).request(ana.id, boris.id);
      await friends(fx).decline(boris.id, ana.id);

      expect((await friends(fx).overview(boris.id)).incoming).toEqual([]);
      expect(await friends(fx).incomingCount(boris.id)).toEqual({
        incoming: 0,
      });
      const viewer = await feed(fx).viewer(ana.id);
      expect((await friends(fx).standing(viewer, boris.id)).relation).toBe(
        'REQUEST_SENT',
      );
      const [declined] = await notes(
        fx,
        boris.id,
        NotificationType.FRIEND_REQUEST,
      );
      expect(declined.readAt).not.toBeNull();

      // Withdrawn and asked again within the cooldown: still nobody is told.
      await friends(fx).withdraw(ana.id, boris.id);
      expect(
        await notes(fx, boris.id, NotificationType.FRIEND_REQUEST),
      ).toEqual([]);
      expect(await friends(fx).request(ana.id, boris.id)).toEqual({
        relation: 'REQUEST_SENT',
      });
      expect(
        await notes(fx, boris.id, NotificationType.FRIEND_REQUEST),
      ).toEqual([]);
      expect((await friends(fx).overview(boris.id)).incoming).toEqual([]);

      // After it, a withdrawn request is gone and asking again is a new request.
      freezeTime('2027-01-15T10:00:00Z');
      await friends(fx).withdraw(ana.id, boris.id);
      await friends(fx).request(ana.id, boris.id);
      expect(
        await notes(fx, boris.id, NotificationType.FRIEND_REQUEST),
      ).toHaveLength(1);
      expect((await friends(fx).overview(boris.id)).incoming).toHaveLength(1);
    });

    it('FR-04 only members take part; nobody befriends themselves', async () => {
      const fx = fixtures();
      const { ana, admin } = await world(fx);
      expect(await rejectionOf(friends(fx).overview(admin.id))).toBeInstanceOf(
        ForbiddenException,
      );
      expect(await friends(fx).incomingCount(admin.id)).toEqual({
        incoming: 0,
      });
      expect(
        await rejectionOf(friends(fx).request(ana.id, ana.id)),
      ).toBeInstanceOf(BadRequestException);
      // An admin without a profile isn't a member to ask.
      expect(
        await rejectionOf(friends(fx).request(ana.id, admin.id)),
      ).toBeInstanceOf(NotFoundException);
    });
  });

  describe('sharing with friends', () => {
    it('FR-05 friends-only posts reach friends only; being friends shows nothing unshared', async () => {
      const fx = fixtures();
      const { ana, boris, chris } = await world(fx);
      const post = await joinedPost(fx, ana.id);
      await befriend(fx, ana.id, boris.id);

      // Not shared at all: friends see nothing either (opt-in).
      expect((await feed(fx).feed(boris.id)).posts).toEqual([]);

      await feed(fx).updateSettings(ana.id, { joined: 'FRIENDS' });
      expect((await feed(fx).feed(boris.id)).posts.map((p) => p.id)).toEqual([
        post.id,
      ]);
      expect((await feed(fx).feed(chris.id)).posts).toEqual([]);
      expect(
        await rejectionOf(feed(fx).post(chris.id, post.id)),
      ).toBeInstanceOf(NotFoundException);

      // Unfriending hides it again.
      await friends(fx).unfriend(ana.id, boris.id);
      expect((await feed(fx).feed(boris.id)).posts).toEqual([]);
    });

    it('FR-06 a class card names a friends-only sharer to friends, and counts them for others', async () => {
      const fx = fixtures();
      const { ana, boris, chris } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id, boris.profile.id, chris.profile.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASSES[2],
      });
      await feed(fx).updateSettings(ana.id, { trainings: 'FRIENDS' });
      await befriend(fx, ana.id, boris.id);

      const [asBoris] = (await feed(fx).feed(boris.id)).posts;
      expect(asBoris.training!.participants.map((p) => p.name).sort()).toEqual([
        'Ana',
        'Boris',
      ]);
      const [asChris] = (await feed(fx).feed(chris.id)).posts;
      expect(asChris.training!.participants.map((p) => p.name)).toEqual([
        'Chris',
      ]);
      expect(asChris.training!.othersCount).toBe(2);

      // Her page: friends see her trainings, others don't.
      expect((await members(fx).member(boris.id, ana.id)).trainings).toBe(1);
      const stranger = await members(fx).member(chris.id, ana.id);
      expect(stranger).toMatchObject({
        trainings: null,
        relation: 'NONE',
        shares: { trainings: 'FRIENDS' },
      });
      expect((await members(fx).member(boris.id, ana.id)).relation).toBe(
        'FRIENDS',
      );
    });

    it("FR-07 the Friends tab has friends' posts and the classes friends are on", async () => {
      const fx = fixtures();
      const { ana, boris, chris } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      freezeTime('2026-12-01T10:00:00Z');
      const anaPost = await joinedPost(fx, ana.id);
      const chrisPost = await joinedPost(fx, chris.id);
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASSES[2],
      });
      await fx.attendance.createBatch({
        traineeIds: [chris.profile.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASSES[1],
      });
      for (const id of [ana.id, chris.id]) {
        await feed(fx).updateSettings(id, {
          joined: 'EVERYONE',
          trainings: 'EVERYONE',
        });
      }
      freezeTime(NOW);
      await befriend(fx, boris.id, ana.id);

      const everyone = (await feed(fx).feed(boris.id)).posts;
      expect(everyone).toHaveLength(4);
      const tab = (await feed(fx).feed(boris.id, { tab: 'friends' })).posts;
      expect(tab.map((p) => p.type).sort()).toEqual(['JOINED', 'TRAINING']);
      expect(tab.find((p) => p.type === FeedPostType.JOINED)!.id).toBe(
        anaPost.id,
      );
      expect(
        tab.find((p) => p.type === FeedPostType.TRAINING)!.training!.startsAt,
      ).toEqual(new Date(CLASSES[2]));
      expect(tab.map((p) => p.id)).not.toContain(chrisPost.id);

      // The pill counts the tab's own posts: after Ana's welcome, only the class she was in.
      const welcome = tab.find((p) => p.type === FeedPostType.JOINED)!;
      expect(
        (await feed(fx).newCount(boris.id, welcome.cursor, 'friends')).count,
      ).toBe(1);

      // A friend who took themselves off a class's card doesn't bring it in.
      await feed(fx).hide(
        ana.id,
        tab.find((p) => p.type === FeedPostType.TRAINING)!.id,
      );
      expect(
        (await feed(fx).feed(boris.id, { tab: 'friends' })).posts.map(
          (p) => p.type,
        ),
      ).toEqual(['JOINED']);

      // An admin without a profile has no Friends tab.
      const admin = await account(fx, AccountRole.ADMIN);
      expect((await feed(fx).feed(admin.id, { tab: 'friends' })).posts).toEqual(
        [],
      );
    });
  });

  describe('blocks', () => {
    it('FR-08 a block hides the two from each other everywhere, ends what is between them and tells nobody', async () => {
      const fx = fixtures();
      const { ana, boris, chris, admin } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      const anaPost = await joinedPost(fx, ana.id);
      const chrisPost = await joinedPost(fx, chris.id);
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id, boris.profile.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASSES[2],
      });
      for (const id of [ana.id, boris.id]) {
        await feed(fx).updateSettings(id, {
          joined: 'EVERYONE',
          trainings: 'EVERYONE',
        });
      }
      await feed(fx).updateSettings(chris.id, { joined: 'EVERYONE' });
      await befriend(fx, ana.id, boris.id);
      // Boris comments and reacts on Chris's post; Ana replies to him.
      const comment = await talk(fx).addComment(boris.id, chrisPost.id, {
        body: 'Welcome!',
      });
      await talk(fx).addComment(ana.id, chrisPost.id, {
        body: 'Hi both',
        parentId: comment.id,
      });
      await talk(fx).react(boris.id, chrisPost.id, 'FIRE');

      expect(await friends(fx).block(ana.id, boris.id)).toEqual({
        relation: 'BLOCKED',
      });

      // Friendship and its notifications are gone; Boris isn't told.
      expect((await friends(fx).overview(ana.id)).friends).toEqual([]);
      expect(await notes(fx, ana.id, NotificationType.FRIEND_ACCEPTED)).toEqual(
        [],
      );
      expect(
        (await friends(fx).blocks(ana.id)).map((b) => b.member.name),
      ).toEqual(['Boris']);

      for (const [viewer, other] of [
        [ana, boris],
        [boris, ana],
      ]) {
        const posts = (await feed(fx).feed(viewer.id)).posts;
        // Not the other's personal post...
        expect(posts.map((p) => p.id)).not.toContain(
          other === ana ? anaPost.id : undefined,
        );
        // ...nor their name on the class's card (counted instead).
        const card = posts.find((p) => p.type === FeedPostType.TRAINING)!;
        expect(card.training!.participants.map((p) => p.name)).toEqual([
          viewer === ana ? 'Ana' : 'Boris',
        ]);
        expect(card.training!.othersCount).toBe(1);
        // Their page is gone, and they can't be asked.
        expect(
          await rejectionOf(members(fx).member(viewer.id, other.id)),
        ).toBeInstanceOf(NotFoundException);
        expect(
          await rejectionOf(friends(fx).request(viewer.id, other.id)),
        ).toBeInstanceOf(NotFoundException);
      }

      // On a third member's post: Boris's comment is a placeholder for Ana, his reaction left out.
      const thread = await talk(fx).comments(ana.id, chrisPost.id);
      expect(thread[0]).toMatchObject({
        unavailable: true,
        author: null,
        body: null,
        can: { report: false },
      });
      expect(thread[0].replies.map((r) => r.body)).toEqual(['Hi both']);
      const asAna = await feed(fx).post(ana.id, chrisPost.id);
      expect(asAna.reactions.total).toBe(0);
      expect(await talk(fx).reactions(ana.id, chrisPost.id)).toEqual([]);
      expect(
        await rejectionOf(
          talk(fx).addComment(ana.id, chrisPost.id, {
            body: 'Again',
            parentId: comment.id,
          }),
        ),
      ).toBeInstanceOf(BadRequestException);
      // Chris sees everything.
      const asChris = await talk(fx).comments(chris.id, chrisPost.id);
      expect(asChris[0]).toMatchObject({
        body: 'Welcome!',
        unavailable: false,
      });

      // Admins see past blocks, to moderate.
      expect((await feed(fx).feed(admin.id)).posts.map((p) => p.id)).toContain(
        anaPost.id,
      );

      // Unblocking shows them again; the friendship stays ended.
      expect(await friends(fx).unblock(ana.id, boris.id)).toEqual({
        relation: 'NONE',
      });
      expect((await feed(fx).feed(boris.id)).posts.map((p) => p.id)).toContain(
        anaPost.id,
      );
      expect((await members(fx).member(boris.id, ana.id)).relation).toBe(
        'NONE',
      );
    });

    it('FR-11 a request waiting on the pair lock is refused once a block commits meanwhile (Codex review)', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      const [a, b] =
        ana.id < boris.id ? [ana.id, boris.id] : [boris.id, ana.id];

      // Ana's block holds the pair's lock and isn't committed yet, so Boris's request gets past its
      // first check and waits for the lock.
      const holder = fx.ds.createQueryRunner();
      await holder.connect();
      await holder.startTransaction();
      await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `friends:${a}:${b}`,
      ]);
      await holder.query(
        `INSERT INTO member_blocks ("blockerAccountId", "blockedAccountId") VALUES ($1, $2)`,
        [ana.id, boris.id],
      );
      const asked = rejectionOf(friends(fx).request(boris.id, ana.id));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await holder.commitTransaction();
      await holder.release();

      expect(await asked).toBeInstanceOf(NotFoundException);
      expect(await fx.ds.query('SELECT 1 FROM friend_requests')).toHaveLength(
        0,
      );
      expect(await notes(fx, ana.id, NotificationType.FRIEND_REQUEST)).toEqual(
        [],
      );
    });

    it('FR-12 a class card keeps a blocked coach’s name, without their page or photo (Codex review)', async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      const coachAccount = await account(fx, AccountRole.TRAINER, {
        trainerProfileId: coach.id,
      });
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id, boris.profile.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASSES[2],
      });
      await friends(fx).block(ana.id, coachAccount.id);

      // The schedule names who leads every class, so the name stays; the link to their page
      // (404 across the block) and their photo don't.
      const [asAna] = (await feed(fx).feed(ana.id)).posts;
      expect(asAna.training!.coach).toEqual({
        accountId: null,
        name: 'Coach Petar',
        photoUrl: null,
        profileType: 'TRAINER',
      });
      const [asBoris] = (await feed(fx).feed(boris.id)).posts;
      expect(asBoris.training!.coach.accountId).toBe(coachAccount.id);
      // The block holds the other way round too.
      const [asCoach] = (await feed(fx).feed(coachAccount.id)).posts;
      expect(asCoach.training!.participants.map((p) => p.name)).toEqual([]);
    });
  });

  describe('directory and suggestions', () => {
    it('FR-09 the directory lists every member with an active profile, by name, with how the viewer stands', async () => {
      const fx = fixtures();
      const { ana, boris, chris } = await world(fx);
      const dora = await member(fx, 'Dora');
      await member(fx, 'Emil'); // never answered the feed's invitation
      const coach = await fx.trainer('Petar');
      await account(fx, AccountRole.TRAINER, { trainerProfileId: coach.id });
      // Not listed: a deactivated profile, a deactivated account.
      const former = await fx.trainee('Ivo', { isActive: false });
      await account(fx, AccountRole.TRAINEE, { traineeProfileId: former.id });
      const gone = await fx.trainee('Gina');
      await account(fx, AccountRole.TRAINEE, {
        traineeProfileId: gone.id,
        status: AccountStatus.DISABLED,
      });
      await feed(fx).updateSettings(boris.id, { records: 'FRIENDS' });
      await feed(fx).updateSettings(chris.id, { joined: 'EVERYONE' });
      await feed(fx).updateSettings(dora.id, {}); // answered, shares nothing
      await friends(fx).request(ana.id, chris.id);

      const page = await friends(fx).directory(ana.id);
      expect(page.total).toBe(5);
      expect(page.rows.map((r) => [r.member.name, r.relation])).toEqual([
        ['Boris', 'NONE'],
        ['Chris', 'REQUEST_SENT'],
        ['Dora', 'NONE'],
        ['Emil', 'NONE'],
        ['Petar', 'NONE'],
      ]);
      expect(page.rows[4].member.profileType).toBe('TRAINER');
      const search = await friends(fx).directory(ana.id, { q: 'chr' });
      expect(search.rows.map((r) => r.member.name)).toEqual(['Chris']);
      const second = await friends(fx).directory(ana.id, {
        offset: 1,
        limit: 1,
      });
      expect(second).toMatchObject({ total: 5, offset: 1, limit: 1 });
      expect(second.rows.map((r) => r.member.name)).toEqual(['Chris']);
      // Wildcards are searched for as text.
      expect((await friends(fx).directory(ana.id, { q: '%' })).total).toBe(0);

      // A block either way takes them out.
      await friends(fx).block(boris.id, ana.id);
      expect(
        (await friends(fx).directory(ana.id)).rows.map((r) => r.member.name),
      ).toEqual(['Chris', 'Dora', 'Emil', 'Petar']);
    });

    it('FR-10 suggests trainees from 3+ classes together in 90 days who share trainings with everyone', async () => {
      const fx = fixtures();
      const { ana, boris, chris } = await world(fx);
      const [dora, emil] = [await member(fx, 'Dora'), await member(fx, 'Emil')];
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      freezeTime('2026-08-01T10:00:00Z');
      // Long ago: doesn't count.
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id, dora.profile.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: '2026-08-01T07:00:00.000Z',
      });
      freezeTime(NOW);
      for (const [i, at] of CLASSES.entries()) {
        await fx.attendance.createBatch({
          traineeIds: [
            ana.profile.id,
            boris.profile.id,
            chris.profile.id,
            emil.profile.id,
            ...(i > 0 ? [dora.profile.id] : []),
          ],
          trainerId: coach.id,
          locationId: gym.id,
          trainedAt: at,
        });
      }
      await feed(fx).updateSettings(boris.id, { trainings: 'EVERYONE' });
      await feed(fx).updateSettings(chris.id, { trainings: 'FRIENDS' });
      await feed(fx).updateSettings(dora.id, { trainings: 'EVERYONE' });
      await feed(fx).updateSettings(emil.id, { trainings: 'EVERYONE' });

      const suggested = await friends(fx).suggestions(ana.id);
      // Chris shares only with friends; Dora trained with Ana twice in 90 days.
      expect(suggested.map((s) => [s.member.name, s.trainedTogether])).toEqual([
        ['Boris', 3],
        ['Emil', 3],
      ]);

      await friends(fx).dismissSuggestion(ana.id, boris.id);
      await friends(fx).request(emil.id, ana.id);
      expect(await friends(fx).suggestions(ana.id)).toEqual([]);

      // Coaches and admins without a profile get none.
      const coachAccount = await account(fx, AccountRole.TRAINER, {
        trainerProfileId: coach.id,
      });
      expect(await friends(fx).suggestions(coachAccount.id)).toEqual([]);
    });
  });
});
