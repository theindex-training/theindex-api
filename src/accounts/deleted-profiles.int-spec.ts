import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { authImports } from '../../test/int/auth-setup';
import { freezeTime } from '../../test/int/clock';
import { Fixtures, rejectionOf } from '../../test/int/fixtures';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AuthService } from '../auth/auth.service';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { BookingsService } from '../schedules/bookings.service';
import { ScheduleBookingEntity } from '../schedules/schedule.entity';
import { SchedulesModule } from '../schedules/schedules.module';
import { SchedulesService } from '../schedules/schedules.service';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TraineeProfilesModule } from '../trainee-profiles/trainee-profiles.module';
import { TraineeProfilesService } from '../trainee-profiles/trainee-profiles.service';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import { TrainerProfilesModule } from '../trainer-profiles/trainer-profiles.module';
import { TrainerProfilesService } from '../trainer-profiles/trainer-profiles.service';
import { TrainingTimeEntity } from '../training-times/training-time.entity';
import { TrainingTimesModule } from '../training-times/training-times.module';
import { AccountAdminService } from './account-admin.service';
import { AccountEntity } from './account.entity';
import { AccountsService } from './accounts.service';

const PASSWORD = 'temp-pass-1';
/** 12:00 in Sofia on Thursday; the week is 9-15 Nov 2026. */
const THURSDAY_NOON = '2026-11-12T10:00:00Z';

/**
 * ACC-32..34: deleting a trainee or a trainer (a soft delete) and restoring them: what happens to
 * their account, their bookings and the trainings they lead.
 */
describe('Deleting and restoring profiles (integration)', () => {
  // A booked training's calendar token is signed with a key derived from JWT_SECRET.
  beforeAll(() => {
    process.env.JWT_SECRET = 'int-test-only-secret';
  });
  const fixtures = setupIntegrationSuite({
    extraImports: [
      ...authImports(),
      SchedulesModule,
      TraineeProfilesModule,
      TrainerProfilesModule,
      TrainingTimesModule,
    ],
  });
  beforeEach(() => freezeTime(THURSDAY_NOON));

  const accounts = (fx: Fixtures) => fx.moduleRef.get(AccountsService);
  const trainees = (fx: Fixtures) => fx.moduleRef.get(TraineeProfilesService);
  const trainers = (fx: Fixtures) => fx.moduleRef.get(TrainerProfilesService);
  const schedules = (fx: Fixtures) => fx.moduleRef.get(SchedulesService);
  const accountRow = (fx: Fixtures, id: string) =>
    fx.ds.getRepository(AccountEntity).findOneByOrFail({ id });
  const signIn = (fx: Fixtures, email: string) =>
    fx.moduleRef.get(AuthService).validateUser(email, PASSWORD);

  /** A trainee and a trainer, each with an account that can sign in. */
  async function people(fx: Fixtures) {
    const provision = (kind: 'trainee' | 'trainer', id: string) =>
      accounts(fx).provisionForProfile(kind, id, {
        email: `${kind}@example.com`,
        role: kind === 'trainee' ? AccountRole.TRAINEE : AccountRole.TRAINER,
        status: AccountStatus.ACTIVE,
        password: PASSWORD,
        confirmPassword: PASSWORD,
      });
    const trainee = await fx.trainee('Ana');
    const trainer = await fx.trainer('Velcho');
    return [
      {
        id: trainee.id,
        account: await provision('trainee', trainee.id),
        service: trainees(fx),
        side: { traineeProfileId: trainee.id },
        row: () =>
          fx.ds
            .getRepository(TraineeProfileEntity)
            .findOneByOrFail({ id: trainee.id }),
      },
      {
        id: trainer.id,
        account: await provision('trainer', trainer.id),
        service: trainers(fx),
        side: { trainerProfileId: trainer.id },
        row: () =>
          fx.ds
            .getRepository(TrainerProfileEntity)
            .findOneByOrFail({ id: trainer.id }),
      },
    ];
  }

  describe('ACC-32 the account', () => {
    it('is blocked but stays connected, and restoring the profile brings it back', async () => {
      const fx = fixtures();
      for (const p of await people(fx)) {
        await signIn(fx, p.account.email!);

        expect(await p.service.remove(p.id)).toMatchObject({ isActive: false });
        expect(await p.row()).toMatchObject({
          isActive: false,
          accountId: p.account.id,
        });
        expect(await accountRow(fx, p.account.id)).toMatchObject({
          ...p.side,
          status: AccountStatus.DISABLED,
          blockedWithProfile: true,
        });
        expect(await rejectionOf(signIn(fx, p.account.email!))).toBeInstanceOf(
          UnauthorizedException,
        );

        expect(await p.service.restore(p.id)).toMatchObject({ isActive: true });
        expect(await p.row()).toMatchObject({ isActive: true });
        expect(await accountRow(fx, p.account.id)).toMatchObject({
          ...p.side,
          status: AccountStatus.ACTIVE,
          blockedWithProfile: false,
        });
        expect(await signIn(fx, p.account.email!)).toMatchObject(p.side);
      }
    });

    it('that staff had deactivated before stays deactivated after a restore', async () => {
      const fx = fixtures();
      for (const p of await people(fx)) {
        await accounts(fx).deactivate(p.account.id);
        await p.service.remove(p.id);
        await p.service.restore(p.id);
        expect(await accountRow(fx, p.account.id)).toMatchObject({
          status: AccountStatus.DISABLED,
          blockedWithProfile: false,
        });
      }
    });

    it('that staff deactivate after the deletion stays deactivated after a restore', async () => {
      const fx = fixtures();
      for (const p of await people(fx)) {
        await p.service.remove(p.id);
        await accounts(fx).deactivate(p.account.id);
        await p.service.restore(p.id);
        expect(await accountRow(fx, p.account.id)).toMatchObject({
          status: AccountStatus.DISABLED,
          blockedWithProfile: false,
        });
      }
    });

    it('of anyone else is left alone, and an admin is never blocked', async () => {
      const fx = fixtures();
      const [ana, velcho] = await people(fx);
      const repo = fx.ds.getRepository(AccountEntity);
      await repo.update(velcho.account.id, { role: AccountRole.ADMIN });

      await velcho.service.remove(velcho.id);

      expect((await accountRow(fx, velcho.account.id)).status).toBe('ACTIVE');
      expect((await accountRow(fx, ana.account.id)).status).toBe('ACTIVE');
    });

    it('repeating either changes nothing; an unknown id is a 404', async () => {
      const fx = fixtures();
      for (const p of await people(fx)) {
        await p.service.remove(p.id);
        await p.service.remove(p.id);
        expect((await accountRow(fx, p.account.id)).blockedWithProfile).toBe(
          true,
        );
        await p.service.restore(p.id);
        // A profile that isn't deleted: restoring it never activates a deactivated account.
        await accounts(fx).deactivate(p.account.id);
        await p.service.restore(p.id);
        expect((await accountRow(fx, p.account.id)).status).toBe('DISABLED');

        for (const promise of [
          p.service.remove(randomUUID()),
          p.service.restore(randomUUID()),
        ]) {
          expect(await rejectionOf(promise)).toBeInstanceOf(NotFoundException);
        }
      }
    });

    it("can't be connected to a deleted profile; moved off one, it works again", async () => {
      const fx = fixtures();
      const [ana] = await people(fx);
      const right = await fx.trainee('Ana Right');
      const gone = await fx.trainee('Gone', { isActive: false });
      await ana.service.remove(ana.id);
      const admin = fx.moduleRef.get(AccountAdminService);
      const relink = (profileId: string) =>
        admin.relink(ana.account.id, {
          currentProfileId: ana.id,
          profileType: 'trainee',
          profileId,
          name: 'Ana',
        });

      const err = await rejectionOf(relink(gone.id));
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.message).toBe('Trainee profile is deleted');
      expect((await accountRow(fx, ana.account.id)).status).toBe('DISABLED');

      await relink(right.id);
      expect(await accountRow(fx, ana.account.id)).toMatchObject({
        traineeProfileId: right.id,
        status: AccountStatus.ACTIVE,
        blockedWithProfile: false,
      });
    });
  });

  /** A template and its published week with a training on Wednesday, Thursday and Friday evening. */
  async function trainings(fx: Fixtures, trainerId: string) {
    const gym = await fx.location('Center');
    const time = await fx.ds
      .getRepository(TrainingTimeEntity)
      .save({ startTime: '18:00', endTime: '19:00' });
    for (const weekday of [3, 4, 5]) {
      await schedules(fx).addTemplateSlot(gym.id, {
        weekday,
        trainingTimeId: time.id,
        trainerId,
      });
    }
    freezeTime('2026-11-10T10:00:00Z');
    const draft = await schedules(fx).createWeek(
      { gymId: gym.id, week: '2026-11-09' },
      null,
    );
    const week = await schedules(fx).publishWeek(draft.week!.id, null);
    return { gym, time, slots: week.slots };
  }

  it("ACC-33 deleting a trainee cancels their upcoming bookings only, and restoring doesn't bring them back", async () => {
    const fx = fixtures();
    const ana = await fx.trainee('Ana');
    const boris = await fx.trainee('Boris');
    const { slots } = await trainings(fx, (await fx.trainer('Velcho')).id);
    const bookings = fx.moduleRef.get(BookingsService);
    for (const slot of slots) {
      await bookings.book(ana.id, slot.id);
      await bookings.book(boris.id, slot.id);
    }
    const booked = async (traineeId: string) =>
      (
        await fx.ds.getRepository(ScheduleBookingEntity).findBy({ traineeId })
      ).map((b) => b.slotId);

    // Thursday at noon: Wednesday's is over, Thursday's evening one isn't.
    freezeTime(THURSDAY_NOON);
    await trainees(fx).remove(ana.id);

    expect(await booked(ana.id)).toEqual([slots[0].id]);
    expect((await booked(boris.id)).sort()).toEqual(
      slots.map((s) => s.id).sort(),
    );

    await trainees(fx).restore(ana.id);
    expect(await booked(ana.id)).toEqual([slots[0].id]);
  });

  it('ACC-34 a trainer who still leads trainings or is in a template is refused, with the list of both', async () => {
    const fx = fixtures();
    const velcho = await fx.trainer('Velcho');
    const vasko = await fx.trainer('Vasko');
    const { gym, slots } = await trainings(fx, velcho.id);
    const [, thursday, friday] = slots;
    freezeTime(THURSDAY_NOON);
    const refused = async () => {
      const err = await rejectionOf(trainers(fx).remove(velcho.id));
      expect(err).toBeInstanceOf(ConflictException);
      expect((await trainers(fx).getById(velcho.id)).isActive).toBe(true);
    };

    const all = await trainers(fx).assignments(velcho.id);
    const hours = { startTime: '18:00:00', endTime: '19:00:00' };
    const gymView = { id: gym.id, name: 'Center' };
    expect(all.trainings).toEqual([
      {
        id: thursday.id,
        date: '2026-11-12',
        ...hours,
        gym: gymView,
        weekStart: '2026-11-09',
        editable: false,
      },
      {
        id: friday.id,
        date: '2026-11-13',
        ...hours,
        gym: gymView,
        weekStart: '2026-11-09',
        editable: true,
      },
    ]);
    expect(all.template).toEqual(
      [3, 4, 5].map((weekday) => ({
        id: expect.any(String) as string,
        weekday,
        ...hours,
        gym: gymView,
      })),
    );
    await refused();

    // The template alone, then an upcoming training alone, is enough to refuse.
    await schedules(fx).updateSlot(friday.id, { trainerId: vasko.id });
    freezeTime('2026-11-12T17:30:00Z');
    expect((await trainers(fx).assignments(velcho.id)).trainings).toEqual([]);
    await refused();
    for (const { id } of all.template) {
      await schedules(fx).updateTemplateSlot(id, { trainerId: vasko.id });
    }
    freezeTime(THURSDAY_NOON);
    expect(await trainers(fx).assignments(velcho.id)).toMatchObject({
      trainings: [{ id: thursday.id }],
      template: [],
    });
    await refused();

    // Once today's training has started nothing is left, and past ones don't matter.
    freezeTime('2026-11-12T17:30:00Z');
    await trainers(fx).remove(velcho.id);
    expect((await trainers(fx).getById(velcho.id)).isActive).toBe(false);
  });

  it('ACC-34 a draft week counts too; assignments of an unknown trainer is a 404', async () => {
    const fx = fixtures();
    const velcho = await fx.trainer('Velcho');
    const { gym } = await trainings(fx, velcho.id);
    await schedules(fx).createWeek({ gymId: gym.id, week: '2026-11-16' }, null);

    expect(
      (await trainers(fx).assignments(velcho.id)).trainings.map((t) => t.date),
    ).toEqual([
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
    ]);
    expect(
      await rejectionOf(trainers(fx).assignments(randomUUID())),
    ).toBeInstanceOf(NotFoundException);
  });
});
