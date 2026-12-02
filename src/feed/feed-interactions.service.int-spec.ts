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
import { Requester } from '../benchmarks/benchmark-owner';
import { BenchmarkResultsService } from '../benchmarks/benchmark-results.service';
import { BenchmarksModule } from '../benchmarks/benchmarks.module';
import { BenchmarksService } from '../benchmarks/benchmarks.service';
import { BenchmarkKind } from '../benchmarks/enums/benchmark-kind.enum';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { ExercisesService } from '../exercises/exercises.service';
import { NotificationType } from '../notifications/notification-type.enum';
import { NotificationEntity } from '../notifications/notification.entity';
import { FeedInteractionsService } from './feed-interactions.service';
import { FeedPostType } from './feed-post-type.enum';
import { FeedPostEntity, FeedReportEntity } from './feed.entity';
import { FeedService } from './feed.service';
import { MembersService } from './members.service';

const CLASS_START = '2026-12-01T16:30:00.000Z';

/**
 * FD-20..FD-29: reactions, comments, reports, the notifications they bring and members' pages,
 * against the real services and the test database.
 */
describe('FeedInteractionsService (integration)', () => {
  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), BenchmarksModule],
  });
  const feed = (fx: Fixtures) => fx.moduleRef.get(FeedService);
  const talk = (fx: Fixtures) => fx.moduleRef.get(FeedInteractionsService);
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
      email: `talk-${seq}@example.com`,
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
    return { profile, account: acc, id: acc.id };
  }

  /** Ana's welcome post, shared; Boris and Chris to talk about it; an admin without a profile. */
  async function world(fx: Fixtures) {
    freezeTime('2026-12-01T10:00:00Z');
    const [ana, boris, chris] = [
      await member(fx, 'Ana'),
      await member(fx, 'Boris'),
      await member(fx, 'Chris'),
    ];
    const admin = await account(fx, AccountRole.ADMIN);
    await feed(fx).memberJoined(fx.ds.manager, ana.id);
    await feed(fx).updateSettings(ana.id, { joined: 'EVERYONE' });
    const [post] = await fx.ds.getRepository(FeedPostEntity).find();
    return { ana, boris, chris, admin, post };
  }

  describe('reactions', () => {
    it('FD-20 a member reacts and changes it; the post shows the summary and their own', async () => {
      const fx = fixtures();
      const { ana, boris, chris, post } = await world(fx);

      expect(await talk(fx).react(boris.id, post.id, 'FIRE')).toMatchObject({
        total: 1,
        top: ['FIRE'],
        mine: 'FIRE',
      });
      await talk(fx).react(chris.id, post.id, 'LIKE');
      await talk(fx).react(boris.id, post.id, 'STRONG');

      const asBoris = await feed(fx).post(boris.id, post.id);
      expect(asBoris.reactions).toMatchObject({
        total: 2,
        mine: 'STRONG',
        counts: { STRONG: 1, LIKE: 1, FIRE: 0 },
      });
      expect(asBoris.can).toMatchObject({
        react: true,
        comment: true,
        report: true,
      });
      // Ana can't report her own post.
      expect((await feed(fx).post(ana.id, post.id)).can.report).toBe(false);

      const list = await talk(fx).reactions(ana.id, post.id);
      expect(list.map((r) => [r.member.name, r.type]).sort()).toEqual([
        ['Boris', 'STRONG'],
        ['Chris', 'LIKE'],
      ]);

      expect(await talk(fx).unreact(boris.id, post.id)).toMatchObject({
        total: 1,
        mine: null,
      });
    });

    it('FD-21 the post’s member hears who reacted, once per post, unread again for a new one', async () => {
      const fx = fixtures();
      const { ana, boris, chris, post } = await world(fx);

      await talk(fx).react(boris.id, post.id, 'FIRE');
      let [note] = await notes(fx, ana.id, NotificationType.FEED_REACTIONS);
      expect(note).toMatchObject({
        subjectId: post.id,
        readAt: null,
        params: {
          postType: 'JOINED',
          count: 1,
          latestName: 'Boris',
          latestType: 'FIRE',
        },
      });
      await fx.ds
        .getRepository(NotificationEntity)
        .update({ id: note.id }, { readAt: new Date() });

      await talk(fx).react(chris.id, post.id, 'LOVE');
      const all = await notes(fx, ana.id, NotificationType.FEED_REACTIONS);
      expect(all).toHaveLength(1);
      [note] = all;
      expect(note).toMatchObject({
        readAt: null,
        params: { count: 2, latestName: 'Chris', latestType: 'LOVE' },
      });

      // Her own reaction tells nobody: the read notification stays read.
      await fx.ds
        .getRepository(NotificationEntity)
        .update({ id: note.id }, { readAt: new Date() });
      await talk(fx).react(ana.id, post.id, 'LIKE');
      expect(
        (await notes(fx, ana.id, NotificationType.FEED_REACTIONS))[0].readAt,
      ).not.toBeNull();
      // Taking theirs back leaves none.
      await talk(fx).unreact(chris.id, post.id);
      expect(
        (await notes(fx, ana.id, NotificationType.FEED_REACTIONS))[0].params,
      ).toMatchObject({ count: 1, latestName: 'Boris' });
      await talk(fx).unreact(boris.id, post.id);
      expect(await notes(fx, ana.id, NotificationType.FEED_REACTIONS)).toEqual(
        [],
      );
    });

    it('FD-22 only members react, and only on posts they can see', async () => {
      const fx = fixtures();
      const { ana, boris, admin, post } = await world(fx);
      expect(
        await rejectionOf(talk(fx).react(admin.id, post.id, 'LIKE')),
      ).toBeInstanceOf(ForbiddenException);
      // Ana stops sharing: Boris can't see the post any more.
      await feed(fx).updateSettings(ana.id, { joined: 'NOBODY' });
      expect(
        await rejectionOf(talk(fx).react(boris.id, post.id, 'LIKE')),
      ).toBeInstanceOf(NotFoundException);
    });
  });

  describe('comments', () => {
    it('FD-23 comments and one level of replies, oldest first; the card shows the count and the newest', async () => {
      const fx = fixtures();
      const { ana, boris, chris, post } = await world(fx);

      const first = await talk(fx).addComment(boris.id, post.id, {
        body: '  Welcome!\r\nSee you at 18:30  ',
      });
      expect(first).toMatchObject({
        body: 'Welcome!\nSee you at 18:30',
        author: { name: 'Boris' },
        parentId: null,
        can: { edit: true, delete: true, remove: false, report: false },
      });
      freezeTime('2026-12-01T10:05:00Z');
      const reply = await talk(fx).addComment(ana.id, post.id, {
        body: 'Thanks!',
        parentId: first.id,
      });
      freezeTime('2026-12-01T10:10:00Z');
      // A reply to a reply goes under the same top-level comment.
      const nested = await talk(fx).addComment(chris.id, post.id, {
        body: 'Same here',
        parentId: reply.id,
      });
      expect(nested.parentId).toBe(first.id);

      const thread = await talk(fx).comments(boris.id, post.id);
      expect(thread).toHaveLength(1);
      expect(thread[0].replies.map((r) => r.body)).toEqual([
        'Thanks!',
        'Same here',
      ]);
      const card = await feed(fx).post(boris.id, post.id);
      expect(card.commentCount).toBe(3);
      expect(card.latestComment).toMatchObject({
        body: 'Same here',
        author: { name: 'Chris' },
      });

      expect(
        await rejectionOf(
          talk(fx).addComment(boris.id, post.id, { body: '   ' }),
        ),
      ).toBeInstanceOf(BadRequestException);
      expect(
        await rejectionOf(
          talk(fx).addComment(boris.id, post.id, { body: 'x'.repeat(501) }),
        ),
      ).toBeInstanceOf(BadRequestException);
    });

    it('FD-24 the author edits and deletes their own; deleted with replies it stays as a placeholder; an admin removes anyone’s', async () => {
      const fx = fixtures();
      const { ana, boris, admin, post } = await world(fx);
      const first = await talk(fx).addComment(boris.id, post.id, {
        body: 'Welcome!',
      });
      const reply = await talk(fx).addComment(ana.id, post.id, {
        body: 'Thanks!',
        parentId: first.id,
      });

      expect(
        await rejectionOf(talk(fx).editComment(ana.id, first.id, 'Hacked')),
      ).toBeInstanceOf(ForbiddenException);
      const edited = await talk(fx).editComment(boris.id, first.id, 'Hi!');
      expect(edited.body).toBe('Hi!');
      expect(edited.editedAt).not.toBeNull();

      await talk(fx).deleteComment(boris.id, first.id);
      let [top] = await talk(fx).comments(ana.id, post.id);
      expect(top).toMatchObject({
        id: first.id,
        deleted: true,
        body: null,
        author: null,
      });
      expect(top.replies.map((r) => r.body)).toEqual(['Thanks!']);

      // An admin removes the reply: with no visible reply left, the placeholder goes too.
      await talk(fx).deleteComment(admin.id, reply.id);
      expect(await talk(fx).comments(ana.id, post.id)).toEqual([]);
      expect((await feed(fx).post(ana.id, post.id)).commentCount).toBe(0);

      // A comment without replies is deleted for good.
      const lone = await talk(fx).addComment(boris.id, post.id, { body: 'x' });
      await talk(fx).deleteComment(boris.id, lone.id);
      [top] = await talk(fx).comments(ana.id, post.id);
      expect(top).toBeUndefined();
      expect(
        await rejectionOf(talk(fx).deleteComment(ana.id, first.id)),
      ).toBeInstanceOf(ForbiddenException);
    });

    it('FD-25 a comment tells the post’s member, those who commented before and the author replied to, once per post', async () => {
      const fx = fixtures();
      const { ana, boris, chris, post } = await world(fx);

      const first = await talk(fx).addComment(boris.id, post.id, {
        body: 'Welcome!',
      });
      expect(
        (await notes(fx, ana.id, NotificationType.FEED_COMMENTS))[0].params,
      ).toMatchObject({
        postType: 'JOINED',
        relation: 'OWNER',
        count: 1,
        latestName: 'Boris',
        excerpt: 'Welcome!',
      });
      expect(await notes(fx, boris.id, NotificationType.FEED_COMMENTS)).toEqual(
        [],
      );

      await talk(fx).addComment(chris.id, post.id, {
        body: 'Hi Ana',
        parentId: first.id,
      });
      const toAna = await notes(fx, ana.id, NotificationType.FEED_COMMENTS);
      expect(toAna).toHaveLength(1);
      expect(toAna[0].params).toMatchObject({
        relation: 'OWNER',
        count: 2,
        latestName: 'Chris',
      });
      expect(
        (await notes(fx, boris.id, NotificationType.FEED_COMMENTS))[0].params,
      ).toMatchObject({ relation: 'REPLY', count: 1, latestName: 'Chris' });
      expect(await notes(fx, chris.id, NotificationType.FEED_COMMENTS)).toEqual(
        [],
      );
    });

    it("FD-26 a class's comments tell its coach; a personal best's name the benchmark", async () => {
      const fx = fixtures();
      const { ana, boris } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      const coachAccount = await account(fx, AccountRole.TRAINER, {
        trainerProfileId: coach.id,
      });
      freezeTime('2026-12-02T09:00:00Z');
      await fx.attend(ana.profile.id, coach.id, gym.id, CLASS_START);
      const card = (await fx.ds.getRepository(FeedPostEntity).find()).find(
        (p) => p.type === FeedPostType.TRAINING,
      )!;
      await talk(fx).addComment(boris.id, card.id, { body: 'Great class' });
      expect(
        (await notes(fx, coachAccount.id, NotificationType.FEED_COMMENTS))[0]
          .params,
      ).toMatchObject({ postType: 'TRAINING', relation: 'COACH' });

      const snatch = await fx.moduleRef.get(BenchmarksService).create({
        kind: BenchmarkKind.LIFT,
        name: 'Snatch 1RM',
        exerciseIds: [
          (await fx.moduleRef.get(ExercisesService).create({ name: 'Snatch' }))
            .id,
        ],
      });
      const me: Requester = {
        role: AccountRole.TRAINEE,
        owner: { traineeProfileId: ana.profile.id, trainerProfileId: null },
      };
      const result = await fx.moduleRef
        .get(BenchmarkResultsService)
        .create(me, {
          benchmarkId: snatch.id,
          performedOn: '2026-12-02',
          loadKg: 60,
        });
      await feed(fx).updateSettings(ana.id, { records: 'EVERYONE' });
      const record = (await fx.ds.getRepository(FeedPostEntity).find()).find(
        (p) => p.subjectId === result.id,
      )!;
      await talk(fx).react(boris.id, record.id, 'FIRE');
      expect(
        (await notes(fx, ana.id, NotificationType.FEED_REACTIONS))[0].params,
      ).toMatchObject({ postType: 'RECORD', benchmark: 'Snatch 1RM' });
    });
  });

  describe('reports', () => {
    it('FD-27 a member reports a post or a comment once; every admin hears; removal or dismissal resolves it', async () => {
      const fx = fixtures();
      const { ana, boris, chris, admin, post } = await world(fx);
      const otherAdmin = await account(fx, AccountRole.ADMIN);
      const comment = await talk(fx).addComment(chris.id, post.id, {
        body: 'Rude words',
      });

      expect(
        await rejectionOf(talk(fx).reportPost(ana.id, post.id)),
      ).toBeInstanceOf(ConflictException);
      expect(
        await rejectionOf(talk(fx).reportComment(chris.id, comment.id)),
      ).toBeInstanceOf(ConflictException);

      await talk(fx).reportComment(boris.id, comment.id);
      await talk(fx).reportComment(boris.id, comment.id);
      await talk(fx).reportPost(boris.id, post.id);
      expect(await fx.ds.getRepository(FeedReportEntity).count()).toBe(2);
      for (const id of [admin.id, otherAdmin.id]) {
        const reported = await notes(fx, id, NotificationType.FEED_REPORTED);
        expect(reported.map((n) => n.params)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: 'COMMENT',
              postId: post.id,
              commentId: comment.id,
              excerpt: 'Rude words',
            }),
            expect.objectContaining({ kind: 'POST', postId: post.id }),
          ]),
        );
      }
      const [view] = await talk(fx).comments(admin.id, post.id);
      expect(view.reportCount).toBe(1);
      expect((await feed(fx).post(admin.id, post.id)).reportCount).toBe(2);
      expect((await feed(fx).post(boris.id, post.id)).reportCount).toBeNull();

      // Removing the comment resolves its report; dismissing resolves the post's.
      await talk(fx).deleteComment(admin.id, comment.id);
      await talk(fx).dismissReports({ postId: post.id });
      const left = await fx.ds.getRepository(FeedReportEntity).find();
      expect(left.every((r) => r.resolvedAt)).toBe(true);
      const unread = (
        await notes(fx, otherAdmin.id, NotificationType.FEED_REPORTED)
      ).filter((n) => !n.readAt);
      expect(unread).toEqual([]);

      // Reported again after a dismissal: it waits again.
      await talk(fx).reportPost(boris.id, post.id);
      expect((await feed(fx).post(admin.id, post.id)).reportCount).toBe(1);
      // Removing the post resolves it.
      await feed(fx).remove(post.id);
      expect(
        (await fx.ds.getRepository(FeedReportEntity).find()).every(
          (r) => r.resolvedAt,
        ),
      ).toBe(true);
    });
  });

  describe('after the post changes (Codex review)', () => {
    it('FD-30 a comment tells nobody who can no longer see the post', async () => {
      const fx = fixtures();
      const { ana, boris, post } = await world(fx);
      await talk(fx).addComment(boris.id, post.id, { body: 'Welcome!' });
      // Ana stops sharing her welcome: Boris can't see it any more.
      await feed(fx).updateSettings(ana.id, { joined: 'NOBODY' });

      await talk(fx).addComment(ana.id, post.id, { body: 'A private reply' });
      expect(await notes(fx, boris.id, NotificationType.FEED_COMMENTS)).toEqual(
        [],
      );
    });

    it('FD-31 deleting a reported comment resolves the admins\u2019 notification', async () => {
      const fx = fixtures();
      const { boris, chris, admin, post } = await world(fx);
      const comment = await talk(fx).addComment(chris.id, post.id, {
        body: 'Oops',
      });
      await talk(fx).reportComment(boris.id, comment.id);
      await talk(fx).deleteComment(chris.id, comment.id);
      const [reported] = await notes(
        fx,
        admin.id,
        NotificationType.FEED_REPORTED,
      );
      expect(reported.readAt).not.toBeNull();
    });

    it('FD-32 a reported post deleted with its class resolves the admins\u2019 notification', async () => {
      const fx = fixtures();
      const { ana, boris, admin } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      freezeTime('2026-12-02T09:00:00Z');
      const { attendance } = await fx.attend(
        ana.profile.id,
        coach.id,
        gym.id,
        CLASS_START,
      );
      const card = (await fx.ds.getRepository(FeedPostEntity).find()).find(
        (p) => p.type === FeedPostType.TRAINING,
      )!;
      await talk(fx).reportPost(boris.id, card.id);
      await fx.attendance.remove(attendance.id);
      const [reported] = await notes(
        fx,
        admin.id,
        NotificationType.FEED_REPORTED,
      );
      expect(reported.readAt).not.toBeNull();
    });
  });

  describe('members', () => {
    it('FD-28 a member page shows what they share; their own page shows everything; non-members are 404', async () => {
      const fx = fixtures();
      const { ana, boris, admin } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      freezeTime('2026-12-02T09:00:00Z');
      await fx.attend(ana.profile.id, coach.id, gym.id, CLASS_START);
      await fx.attend(
        ana.profile.id,
        coach.id,
        gym.id,
        '2026-11-30T16:30:00.000Z',
      );
      const members = fx.moduleRef.get(MembersService);

      const hidden = await members.member(boris.id, ana.id);
      expect(hidden).toMatchObject({
        member: { name: 'Ana', accountId: ana.id },
        isMe: false,
        shares: {
          trainings: 'NOBODY',
          badges: 'NOBODY',
          records: 'NOBODY',
          joined: 'EVERYONE',
        },
        trainings: null,
        badges: null,
        personalBests: null,
      });
      expect((await members.member(ana.id, ana.id)).trainings).toBe(2);

      await feed(fx).updateSettings(ana.id, {
        trainings: 'EVERYONE',
        records: 'EVERYONE',
      });
      const shown = await members.member(boris.id, ana.id);
      expect(shown).toMatchObject({ trainings: 2, personalBests: [] });

      expect(
        await rejectionOf(members.member(boris.id, admin.id)),
      ).toBeInstanceOf(NotFoundException);
    });

    it('FD-29 the feed of a member: their posts and the classes they share', async () => {
      const fx = fixtures();
      const { ana, boris, chris } = await world(fx);
      const [coach, gym] = await Promise.all([
        fx.trainer('Coach Petar'),
        fx.location('Lozenets'),
      ]);
      freezeTime('2026-12-02T09:00:00Z');
      await fx.attendance.createBatch({
        traineeIds: [ana.profile.id, boris.profile.id],
        trainerId: coach.id,
        locationId: gym.id,
        trainedAt: CLASS_START,
      });
      const types = async (viewer: string, memberId: string) =>
        (await feed(fx).feed(viewer, { member: memberId })).posts.map(
          (p) => p.type,
        );

      // Ana doesn't share her trainings: only her welcome, except on her own page.
      expect(await types(chris.id, ana.id)).toEqual(['JOINED']);
      expect((await types(ana.id, ana.id)).sort()).toEqual([
        'JOINED',
        'TRAINING',
      ]);
      await feed(fx).updateSettings(ana.id, { trainings: 'EVERYONE' });
      expect((await types(chris.id, ana.id)).sort()).toEqual([
        'JOINED',
        'TRAINING',
      ]);
      // Boris shares nothing: no class, no welcome.
      expect(await types(chris.id, boris.id)).toEqual([]);
      expect(
        await rejectionOf(
          feed(fx).feed(chris.id, {
            member: '7d1d0b8e-3c5a-4f7e-9a8b-0c1d2e3f4a5b',
          }),
        ),
      ).toBeInstanceOf(NotFoundException);
    });
  });
});
