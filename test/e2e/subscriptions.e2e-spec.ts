import { AttendancePaymentStatus } from '../../src/common/enums/attendance-payment-status.enum';
import { messageOf, setupE2eSuite } from './e2e-app';

/**
 * Subscriptions over HTTP: DTO rules (SUB-06), access (SUB-40, SUB-41) and
 * the renewals overview (SUB-50).
 * Purchase/reconciliation/delete rules are covered in
 * `subscriptions.service.int-spec.ts`.
 */
describe('Subscriptions (e2e)', () => {
  const ctx = setupE2eSuite();

  describe('SUB-06 DTO', () => {
    it.each([
      ['non-UUID planId', { planId: 'not-a-uuid' }],
      ['negative paidCents', { paidCents: -1 }],
      ['non-integer paidCents', { paidCents: 10.5 }],
      ['string paidCents', { paidCents: '100' }],
      ['non-ISO startsAt', { startsAt: '10/12/2025' }],
      ['unknown field', { discountCents: 100 }],
    ])(
      'SUB-06 %s -> 400, no subscription and no cash',
      async (_label, patch) => {
        const c = ctx();
        const admin = await c.loginAsAdmin();
        const trainee = await c.trainee();
        const plan = await c.punchPlan(10, 10000);

        const res = await c
          .http()
          .post(`/api/trainees/${trainee.id}/subscriptions`)
          .set('Authorization', `Bearer ${admin}`)
          .send({ planId: plan.id, ...patch })
          .expect(400);

        expect(Array.isArray(messageOf(res.body))).toBe(true);
        expect(await c.subscriptionRows()).toHaveLength(0);
        expect(await c.cashTxs()).toHaveLength(0);
        expect(await c.balance()).toBe(0);
      },
    );

    it('SUB-06 control: a valid body with paidCents 0 and an ISO startsAt -> 201', async () => {
      const c = ctx();
      const admin = await c.loginAsAdmin();
      const trainee = await c.trainee();
      const plan = await c.punchPlan(10, 10000);

      const res = await c
        .http()
        .post(`/api/trainees/${trainee.id}/subscriptions`)
        .set('Authorization', `Bearer ${admin}`)
        .send({
          planId: plan.id,
          paidCents: 0,
          startsAt: '2025-12-10T08:00:00.000Z',
        })
        .expect(201);

      expect(res.body).toMatchObject({
        traineeId: trainee.id,
        paidCents: 0,
        remainingCredits: 10,
        startsAt: '2025-12-10T08:00:00.000Z',
      });
      expect(await c.cashTxs()).toHaveLength(0);
    });
  });

  describe('SUB-40 create/delete access', () => {
    it.each(['ADMIN', 'TRAINER'] as const)(
      'SUB-40 %s can create (paid and paidCents 0) and delete subscriptions',
      async (role) => {
        const c = ctx();
        const trainee = await c.trainee();
        const plan = await c.punchPlan(10, 10000);
        const token =
          role === 'ADMIN'
            ? await c.loginAsAdmin()
            : await c.provisionAndLogin('trainer', (await c.trainer()).id);

        const paid = await c
          .http()
          .post(`/api/trainees/${trainee.id}/subscriptions`)
          .set('Authorization', `Bearer ${token}`)
          .send({ planId: plan.id })
          .expect(201);
        const free = await c
          .http()
          .post(`/api/trainees/${trainee.id}/subscriptions`)
          .set('Authorization', `Bearer ${token}`)
          .send({ planId: plan.id, paidCents: 0 })
          .expect(201);

        expect(await c.subscriptionRows()).toHaveLength(2);
        // Only the paid one moves cash.
        expect(await c.balance()).toBe(10000);
        expect(await c.cashTxs()).toHaveLength(1);

        for (const sub of [paid, free]) {
          await c
            .http()
            .delete(`/api/subscriptions/${(sub.body as { id: string }).id}`)
            .set('Authorization', `Bearer ${token}`)
            .expect(200)
            .expect({ deleted: true });
        }
        expect(await c.subscriptionRows()).toHaveLength(0);
        // The paid one's sale is taken back out; the free one never moved cash.
        expect(await c.balance()).toBe(0);
        expect(await c.cashTxs()).toHaveLength(2);
      },
    );

    it('SUB-42 DELETE takes the sale back out, shown on GET /cash-register; 409 when the register holds less', async () => {
      const c = ctx();
      const admin = await c.loginAsAdmin();
      const trainee = await c.trainee();
      const plan = await c.punchPlan(10, 10000);
      const auth = { Authorization: `Bearer ${admin}` };
      const buy = async () =>
        (
          await c
            .http()
            .post(`/api/trainees/${trainee.id}/subscriptions`)
            .set(auth)
            .send({ planId: plan.id })
            .expect(201)
        ).body as { id: string };

      const kept = await buy();
      const mistake = await buy();
      await c
        .http()
        .delete(`/api/subscriptions/${mistake.id}`)
        .set(auth)
        .expect(200);

      const state = await c
        .http()
        .get('/api/cash-register')
        .set(auth)
        .expect(200);
      expect(state.body).toMatchObject({ balanceCents: 10000, total: 3 });
      const [reversal, sale] = (
        state.body as {
          transactions: {
            type: string;
            sourceId: string;
            amountCents: number;
            createdAt: string;
            sourceDetails: Record<string, unknown>;
          }[];
        }
      ).transactions;
      expect(reversal).toMatchObject({
        type: 'SUBSCRIPTION_REVERSAL',
        sourceType: 'SUBSCRIPTION',
        sourceId: mistake.id,
        amountCents: -10000,
        balanceAfterCents: 10000,
        sourceDetails: {
          boughtBy: { traineeId: trainee.id },
          planTitle: plan.title,
          subscriptionType: 'PUNCH',
          deletedAt: reversal.createdAt,
        },
      });
      expect(reversal).not.toHaveProperty('sourceSnapshot.name');
      expect(sale).toMatchObject({
        type: 'SUBSCRIPTION_IN',
        sourceId: mistake.id,
        sourceDetails: { deletedAt: reversal.createdAt },
      });

      await c
        .http()
        .post('/api/cash-register/transactions/manual')
        .set(auth)
        .send({ direction: 'OUT', amountCents: 2500 })
        .expect(201);
      const refused = await c
        .http()
        .delete(`/api/subscriptions/${kept.id}`)
        .set(auth)
        .expect(409);
      expect(messageOf(refused.body)).toBe(
        'The cash register holds 75.00 EUR, less than the 100.00 EUR this subscription was sold for, so its sale cannot be taken back out. Put the missing amount in first.',
      );
      expect(await c.subscriptionRows()).toHaveLength(1);
      expect(await c.balance()).toBe(7500);
    });

    it('SUB-40 TRAINEE -> 403 on create and delete (even for their own profile); nothing changes', async () => {
      const c = ctx();
      const admin = await c.loginAsAdmin();
      const trainee = await c.trainee();
      const plan = await c.punchPlan(10, 10000);
      const existing = await c
        .http()
        .post(`/api/trainees/${trainee.id}/subscriptions`)
        .set('Authorization', `Bearer ${admin}`)
        .send({ planId: plan.id })
        .expect(201);
      const token = await c.provisionAndLogin('trainee', trainee.id);

      const create = await c
        .http()
        .post(`/api/trainees/${trainee.id}/subscriptions`)
        .set('Authorization', `Bearer ${token}`)
        .send({ planId: plan.id, paidCents: 0 })
        .expect(403);
      const del = await c
        .http()
        .delete(`/api/subscriptions/${(existing.body as { id: string }).id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(messageOf(create.body)).toBe('Forbidden resource');
      expect(messageOf(del.body)).toBe('Forbidden resource');
      expect(await c.subscriptionRows()).toHaveLength(1);
      expect(await c.balance()).toBe(10000);
    });

    it('SUB-40 anonymous -> 401 on create', async () => {
      const c = ctx();
      const trainee = await c.trainee();
      const plan = await c.punchPlan(10, 10000);

      await c
        .http()
        .post(`/api/trainees/${trainee.id}/subscriptions`)
        .send({ planId: plan.id })
        .expect(401);
      expect(await c.subscriptionRows()).toHaveLength(0);
    });
  });

  describe('SUB-41 TRAINEE list scope', () => {
    async function seedTwoTrainees() {
      const c = ctx();
      const admin = await c.loginAsAdmin();
      const own = await c.trainee('Own');
      const other = await c.trainee('Other');
      const plan = await c.punchPlan(10, 10000);
      for (const t of [own, other]) {
        await c
          .http()
          .post(`/api/trainees/${t.id}/subscriptions`)
          .set('Authorization', `Bearer ${admin}`)
          .send({ planId: plan.id })
          .expect(201);
      }
      return { own, other };
    }

    it('SUB-41 TRAINEE can list their own subscriptions -> 200 with only their rows', async () => {
      const c = ctx();
      const { own } = await seedTwoTrainees();
      const token = await c.provisionAndLogin('trainee', own.id);

      const res = await c
        .http()
        .get(`/api/trainees/${own.id}/subscriptions`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const rows = res.body as { traineeId: string }[];
      expect(rows).toHaveLength(1);
      expect(rows[0].traineeId).toBe(own.id);
    });

    it("SUB-41 TRAINEE listing another trainee's subscriptions -> 403 with the scope message", async () => {
      const c = ctx();
      const { own, other } = await seedTwoTrainees();
      const token = await c.provisionAndLogin('trainee', own.id);

      const res = await c
        .http()
        .get(`/api/trainees/${other.id}/subscriptions`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(messageOf(res.body)).toBe(
        'TRAINEE can only access subscriptions for their own trainee profile',
      );
    });

    it('SUB-41 TRAINEE token with traineeProfileId null -> 403', async () => {
      const c = ctx();
      const { own } = await seedTwoTrainees();
      const token = await c.signTokenWithoutProfile('TRAINEE');

      const res = await c
        .http()
        .get(`/api/trainees/${own.id}/subscriptions`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(messageOf(res.body)).toBe(
        'TRAINEE can only access subscriptions for their own trainee profile',
      );
    });

    it('SUB-41 TRAINER can list any trainee (scope check is TRAINEE-only)', async () => {
      const c = ctx();
      const { other } = await seedTwoTrainees();
      const token = await c.provisionAndLogin(
        'trainer',
        (await c.trainer()).id,
      );

      const res = await c
        .http()
        .get(`/api/trainees/${other.id}/subscriptions`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(res.body).toHaveLength(1);
    });
  });

  it('SUB-43 POST /trainees/:id/subscriptions/preview: 200 with ISO dates, saves nothing; TRAINEE 403; DTO as the sale', async () => {
    const c = ctx();
    const admin = await c.loginAsAdmin();
    const trainee = await c.trainee();
    const trainer = await c.trainer('Coach');
    const location = await c.location();
    const plan = await c.punchPlan(1, 5000);
    const url = `/api/trainees/${trainee.id}/subscriptions/preview`;

    for (const trainedAt of [
      '2026-11-02T16:00:00.000Z',
      '2026-11-01T16:00:00.000Z',
    ]) {
      await c
        .http()
        .post('/api/attendance')
        .set('Authorization', `Bearer ${admin}`)
        .send({
          traineeId: trainee.id,
          trainerId: trainer.id,
          locationId: location.id,
          trainedAt,
        })
        .expect(201);
    }
    const [nov2, nov1] = (await c.attendanceRows()).sort(
      (a, b) => b.trainedAt.getTime() - a.trainedAt.getTime(),
    );

    const res = await c
      .http()
      .post(url)
      .set('Authorization', `Bearer ${admin}`)
      .send({ planId: plan.id, startsAt: '2026-11-20' })
      .expect(200);

    expect(res.body).toEqual({
      plan: { id: plan.id, title: plan.title, type: 'PUNCH' },
      type: 'PUNCH',
      startsAt: '2026-11-20T00:00:00.000Z',
      endsAt: null,
      paidCents: 5000,
      initialCredits: 1,
      creditsLeftAfter: 0,
      covered: [
        {
          id: nov1.id,
          trainedAt: '2026-11-01T16:00:00.000Z',
          trainer: { id: trainer.id, name: 'Coach' },
          location: { id: location.id, name: location.name },
        },
      ],
      uncovered: [
        {
          id: nov2.id,
          trainedAt: '2026-11-02T16:00:00.000Z',
          trainer: { id: trainer.id, name: 'Coach' },
          location: { id: location.id, name: location.name },
          reason: 'NO_CREDITS_LEFT',
        },
      ],
    });
    expect(await c.subscriptionRows()).toHaveLength(0);
    expect(await c.cashTxs()).toHaveLength(0);

    const bad = await c
      .http()
      .post(url)
      .set('Authorization', `Bearer ${admin}`)
      .send({ planId: plan.id, discountCents: 100 })
      .expect(400);
    expect(Array.isArray(messageOf(bad.body))).toBe(true);

    const traineeToken = await c.provisionAndLogin('trainee', trainee.id);
    await c
      .http()
      .post(url)
      .set('Authorization', `Bearer ${traineeToken}`)
      .send({ planId: plan.id })
      .expect(403);
  });

  it('SUB-40 purchase over HTTP reconciles earlier UNPAID attendance (wiring check)', async () => {
    const c = ctx();
    const admin = await c.loginAsAdmin();
    const trainee = await c.trainee();
    const trainer = await c.trainer();
    const location = await c.location();
    const plan = await c.punchPlan(5, 5000);

    await c
      .http()
      .post('/api/attendance')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        traineeId: trainee.id,
        trainerId: trainer.id,
        locationId: location.id,
        trainedAt: '2025-12-01T10:00:00.000Z',
      })
      .expect(201);

    const res = await c
      .http()
      .post(`/api/trainees/${trainee.id}/subscriptions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ planId: plan.id })
      .expect(201);

    expect(res.body).toMatchObject({ remainingCredits: 4 });
    const [att] = await c.attendanceRows();
    expect(att.paymentStatus).toBe(AttendancePaymentStatus.PAID);
    expect(att.subscriptionId).toBe((res.body as { id: string }).id);
  });

  it('SUB-50 GET /subscription-renewals: TRAINER gets the four lists with ISO dates; TRAINEE gets 403', async () => {
    const c = ctx();
    const admin = await c.loginAsAdmin();
    const trainee = await c.trainee('Ana');
    const trainer = await c.trainer();
    const location = await c.location();
    const plan = await c.punchPlan(1, 1000);

    await c
      .http()
      .post(`/api/trainees/${trainee.id}/subscriptions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ planId: plan.id })
      .expect(201);
    // Recent, or the trainee would count as someone who stopped coming.
    const daysAgo = (days: number) =>
      new Date(Date.now() - days * 24 * 3600_000).toISOString();
    const lastTrainedAt = daysAgo(2);
    for (const trainedAt of [daysAgo(3), lastTrainedAt]) {
      await c
        .http()
        .post('/api/attendance')
        .set('Authorization', `Bearer ${admin}`)
        .send({
          traineeId: trainee.id,
          trainerId: trainer.id,
          locationId: location.id,
          trainedAt,
        })
        .expect(201);
    }

    const trainerToken = await c.provisionAndLogin('trainer', trainer.id);
    const res = await c
      .http()
      .get('/api/subscription-renewals')
      .set('Authorization', `Bearer ${trainerToken}`)
      .expect(200);

    expect(res.body).toEqual({
      punch: {
        exhausted: [
          {
            traineeId: trainee.id,
            name: 'Ana',
            nickname: null,
            photoUrl: null,
            planTitle: plan.title,
            activeSubscriptions: 0,
            remainingCredits: null,
            endsAt: null,
            daysLeft: null,
            daysSinceEnd: null,
            unpaidTrainings: 1,
            lastTrainedAt,
          },
        ],
        active: [],
      },
      time: { exhausted: [], active: [] },
    });

    const traineeToken = await c.provisionAndLogin('trainee', trainee.id);
    await c
      .http()
      .get('/api/subscription-renewals')
      .set('Authorization', `Bearer ${traineeToken}`)
      .expect(403);
  });
});
