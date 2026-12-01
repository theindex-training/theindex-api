/**
 * A month's personal targets. Each trainee's target is their **usual** number of trainings a
 * month plus a step, kept between a floor and a ceiling. The admin sets the three for each month;
 * the defaults suit a gym where most people train about three times a week:
 *
 * - floor 4: about once a week, for new trainees and those coming back;
 * - step 2: a little more than usual;
 * - ceiling 10: about three a week with a week off, so a holiday month never asks the impossible
 *   (and for those who train more than that, the badge is about keeping the habit).
 */
export interface MonthlyTargetRule {
  floor: number;
  step: number;
  ceiling: number;
}

export const DEFAULT_TARGET_RULE: MonthlyTargetRule = {
  floor: 4,
  step: 2,
  ceiling: 10,
};

/** The months looked back on for the usual number of trainings. */
export const BASELINE_MONTHS = 3;

/**
 * The usual number of trainings a month, from the counts of the last `BASELINE_MONTHS` complete
 * months. Months without trainings (a holiday, a break, before the trainee started) are left out;
 * of the others the middle one counts, the lower of the two middle ones when there are two (on the
 * safe side). 0 when there are none.
 */
export function usualTrainings(monthCounts: number[]): number {
  const counted = monthCounts.filter((c) => c > 0).sort((a, b) => a - b);
  if (!counted.length) return 0;
  return counted[Math.floor((counted.length - 1) / 2)];
}

/** The target for a month from the last months' counts (oldest or newest first, either). */
export function monthlyTarget(
  monthCounts: number[],
  rule: MonthlyTargetRule,
): { baseline: number; target: number } {
  const baseline = usualTrainings(monthCounts);
  const target = Math.min(
    rule.ceiling,
    Math.max(rule.floor, baseline + rule.step),
  );
  return { baseline, target: Math.max(1, target) };
}
