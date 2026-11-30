import {
  DEFAULT_TARGET_RULE,
  monthlyTarget,
  usualTrainings,
} from './monthly-target';

describe('usualTrainings', () => {
  it('BDG-01 is the middle of the last months, leaving out months without trainings', () => {
    expect(usualTrainings([12, 4, 9])).toBe(9);
    expect(usualTrainings([0, 8, 6])).toBe(6); // a holiday month doesn't drag it down
    expect(usualTrainings([20, 0, 0])).toBe(20);
  });

  it('BDG-02 takes the lower of two middle months (on the safe side), 0 with none', () => {
    expect(usualTrainings([10, 6])).toBe(6);
    expect(usualTrainings([0, 0, 0])).toBe(0);
    expect(usualTrainings([])).toBe(0);
  });
});

describe('monthlyTarget (floor 4, step 2, ceiling 10)', () => {
  const target = (counts: number[]) =>
    monthlyTarget(counts, DEFAULT_TARGET_RULE).target;

  it('BDG-03 asks a little more than usual, at least once a week', () => {
    expect(target([])).toBe(4); // new
    expect(target([2, 2, 1])).toBe(4);
    expect(target([4, 4, 5])).toBe(6);
    expect(target([6, 7, 6])).toBe(8);
    expect(target([8, 8, 8])).toBe(10);
  });

  it('BDG-04 never asks more than the ceiling, however much someone trains', () => {
    expect(target([13, 12, 14])).toBe(10);
    expect(target([25, 30, 22])).toBe(10);
  });

  it('BDG-05 keeps the baseline it was worked out from', () => {
    expect(monthlyTarget([0, 7, 5], DEFAULT_TARGET_RULE)).toEqual({
      baseline: 5,
      target: 7,
    });
  });

  it('BDG-06 follows the admin rule; floor = ceiling gives everyone the same target', () => {
    expect(
      monthlyTarget([3, 20, 9], { floor: 10, step: 2, ceiling: 10 }).target,
    ).toBe(10);
    expect(
      monthlyTarget([5, 5, 5], { floor: 2, step: 4, ceiling: 16 }).target,
    ).toBe(9);
  });
});
