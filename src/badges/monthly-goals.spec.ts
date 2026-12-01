import {
  daysLeftInMonth,
  GOAL_DEFAULTS,
  goalProgress,
  goalTarget,
  MonthlyGoal,
  MonthlyGoalRule,
  stillWinnable,
  weeksOfMonth,
} from './monthly-goals';

const at = (iso: string) => new Date(iso);
const rule = (goal: MonthlyGoal, over: Partial<MonthlyGoalRule> = {}) => ({
  goal,
  floor: 4,
  step: 2,
  ceiling: 10,
  percent: GOAL_DEFAULTS.percent,
  weeklyTrainings: GOAL_DEFAULTS.weeklyTrainings,
  weeksOff: GOAL_DEFAULTS.weeksOff,
  ...over,
});
const march = { year: 2027, month: 3 };
/** 17:00 UTC is 19:00 Sofia in March before summer time (Mar 28). */
const day = (d: number, hour = 17) =>
  at(
    `2027-03-${String(d).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`,
  );

describe('monthly goals', () => {
  it('BDG-22 a month has the Monday–Sunday weeks whose Thursday falls in it', () => {
    // March 2027: Thursdays 4, 11, 18, 25 → weeks from Mon Mar 1 to Sun Mar 28.
    const weeks = weeksOfMonth(march);
    expect(weeks).toHaveLength(4);
    expect(weeks[0].start.toISOString()).toBe('2027-02-28T22:00:00.000Z');
    // Summer time starts on Mar 28: Monday Mar 29 begins at 21:00 UTC.
    expect(weeks[3].end.toISOString()).toBe('2027-03-28T21:00:00.000Z');
    // April 2027: Thursdays 1, 8, 15, 22, 29 → 5 weeks, the first starting Mon Mar 29.
    const april = weeksOfMonth({ year: 2027, month: 4 });
    expect(april).toHaveLength(5);
    expect(april[0].start.toISOString()).toBe('2027-03-28T21:00:00.000Z');
  });

  it('BDG-23 each goal sets its target: personal from the right history, or from the rule', () => {
    const history = { trainings: [10, 9, 12], kept: [0, 2, 3] };
    expect(goalTarget(rule(MonthlyGoal.TRAININGS), march, history)).toEqual({
      baseline: 10,
      target: 10,
    });
    expect(goalTarget(rule(MonthlyGoal.BOOKINGS_KEPT), march, history)).toEqual(
      {
        baseline: 2,
        target: 4,
      },
    );
    expect(
      goalTarget(rule(MonthlyGoal.BOOKED_SHARE, { floor: 6 }), march, history),
    ).toEqual({ baseline: 0, target: 6 });
    expect(goalTarget(rule(MonthlyGoal.STEADY_WEEKS), march, history)).toEqual({
      baseline: 0,
      target: 3,
    });
  });

  it('BDG-24 trainings and kept bookings are earned at the one that reached the target', () => {
    const activity = {
      trainedAt: [day(2), day(4), day(9), day(11)],
      kept: [day(4), day(11)],
    };
    const now = day(20);
    expect(
      goalProgress(rule(MonthlyGoal.TRAININGS), 3, march, activity, now),
    ).toMatchObject({ count: 4, trainings: 4, kept: 2, earnedAt: day(9) });
    expect(
      goalProgress(rule(MonthlyGoal.BOOKINGS_KEPT), 2, march, activity, now),
    ).toMatchObject({ count: 2, earnedAt: day(11) });
    expect(
      goalProgress(rule(MonthlyGoal.BOOKINGS_KEPT), 3, march, activity, now)
        .earnedAt,
    ).toBeNull();
  });

  it('BDG-25 a booked share is judged once the month is over, at its last training', () => {
    const activity = {
      trainedAt: [day(2), day(4), day(9), day(11), day(16)],
      kept: [day(2), day(4), day(9), day(11)],
    };
    const r = rule(MonthlyGoal.BOOKED_SHARE, { floor: 4, percent: 80 });
    const during = goalProgress(r, 4, march, activity, day(20));
    expect(during).toMatchObject({
      count: 4,
      trainings: 5,
      share: 80,
      earnedAt: null,
    });
    const after = goalProgress(
      r,
      4,
      march,
      activity,
      at('2027-04-02T08:00:00Z'),
    );
    expect(after.earnedAt).toEqual(day(16));
    // One walk-in more: 4 of 6 is under 80%.
    const walkIn = { ...activity, trainedAt: [...activity.trainedAt, day(18)] };
    expect(
      goalProgress(r, 4, march, walkIn, at('2027-04-02T08:00:00Z')).earnedAt,
    ).toBeNull();
    // Too few trainings, however well booked.
    expect(
      goalProgress(r, 6, march, activity, at('2027-04-02T08:00:00Z')).earnedAt,
    ).toBeNull();
  });

  it('BDG-26 steady weeks count weeks with enough trainings, earned at the one that made the target', () => {
    const activity = {
      // Week 1: 2; week 2: 1; week 3: 2; week 4: 3.
      trainedAt: [
        day(1),
        day(3),
        day(9),
        day(15),
        day(17),
        day(22),
        day(23),
        day(24),
      ],
      kept: [],
    };
    const p = goalProgress(
      rule(MonthlyGoal.STEADY_WEEKS),
      3,
      march,
      activity,
      day(27),
    );
    expect(p).toMatchObject({ weeks: 4, count: 3, earnedAt: day(23) });
  });

  it('BDG-27 days left and whether the month can still be won', () => {
    expect(daysLeftInMonth(march, at('2027-03-25T08:00:00Z'))).toBe(7);
    expect(daysLeftInMonth(march, at('2027-03-31T20:00:00Z'))).toBe(1);
    expect(daysLeftInMonth(march, at('2027-04-01T08:00:00Z'))).toBe(0);

    const now = at('2027-03-25T08:00:00Z');
    const activity = { trainedAt: [day(2), day(4)], kept: [day(2)] };
    const winnable = (r: MonthlyGoalRule, target: number, a = activity) =>
      stillWinnable(r, goalProgress(r, target, march, a, now), march, a, now);
    expect(winnable(rule(MonthlyGoal.TRAININGS), 9)).toBe(true); // 7 to go in 7 days
    expect(winnable(rule(MonthlyGoal.TRAININGS), 10)).toBe(false);
    expect(winnable(rule(MonthlyGoal.BOOKINGS_KEPT), 8)).toBe(true);
    // 1 of 2 booked: 7 more booked makes 8 of 9 (89%).
    expect(winnable(rule(MonthlyGoal.BOOKED_SHARE), 4)).toBe(true);
    // Week 1 (2 trainings) counts; only the week of Mar 22–28 is still open.
    expect(winnable(rule(MonthlyGoal.STEADY_WEEKS), 2)).toBe(true);
    expect(winnable(rule(MonthlyGoal.STEADY_WEEKS), 3)).toBe(false);
    // Already won: nothing to remind about.
    expect(winnable(rule(MonthlyGoal.STEADY_WEEKS), 1)).toBe(false);
  });
});
