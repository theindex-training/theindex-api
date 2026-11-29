import { PlanType } from '../common/enums/plan-type.enum';

/** What is being sold: the new subscription's type, period and credits. */
export type SaleTerms = {
  type: PlanType;
  startsAt: Date;
  /** TIME: the end of the pass (exclusive). Null for PUNCH. */
  endsAt: Date | null;
  /** PUNCH: the card's credits. Null for TIME. */
  credits: number | null;
};

/** One of the trainee's UNPAID trainings. */
export type UnpaidTraining = {
  id: string;
  trainedAt: Date;
  createdAt: Date;
};

/**
 * Why the new subscription leaves an unpaid training unpaid:
 * - `BEFORE_START` / `AFTER_END`: a TIME pass covers only `startsAt <= trainedAt < endsAt`.
 * - `NO_CREDITS_LEFT`: a PUNCH card's credits went to older trainings.
 */
export type UncoveredReason = 'BEFORE_START' | 'AFTER_END' | 'NO_CREDITS_LEFT';

export type SaleCoverage<T extends UnpaidTraining> = {
  /** The trainings the sale pays, oldest first. */
  covered: T[];
  /** The trainings that stay unpaid, oldest first, each with why. */
  uncovered: { training: T; reason: UncoveredReason }[];
  /** PUNCH: credits left on the card once it has paid `covered`. Null for TIME. */
  creditsLeft: number | null;
};

const oldestFirst = (a: UnpaidTraining, b: UnpaidTraining) =>
  a.trainedAt.getTime() - b.trainedAt.getTime() ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Which of the trainee's unpaid trainings a new subscription pays when it is sold. A PUNCH card
 * pays the oldest ones, whatever their day, up to its credits. A TIME pass pays the ones inside its
 * period (`startsAt <= trainedAt < endsAt`), the rule a training recorded later is paid by
 * (`SubscriptionResolverService.resolveForAttendance`). The sale (`SubscriptionsService`) and its
 * preview both use this, so the preview is what the sale does.
 */
export function saleCoverage<T extends UnpaidTraining>(
  terms: SaleTerms,
  unpaid: readonly T[],
): SaleCoverage<T> {
  const trainings = [...unpaid].sort(oldestFirst);

  if (terms.type === PlanType.PUNCH) {
    const credits = Math.max(terms.credits ?? 0, 0);
    const covered = trainings.slice(0, credits);
    return {
      covered,
      uncovered: trainings
        .slice(credits)
        .map((training) => ({ training, reason: 'NO_CREDITS_LEFT' })),
      creditsLeft: credits - covered.length,
    };
  }

  const covered: T[] = [];
  const uncovered: SaleCoverage<T>['uncovered'] = [];
  const start = terms.startsAt.getTime();
  const end = terms.endsAt?.getTime() ?? start;
  for (const training of trainings) {
    const at = training.trainedAt.getTime();
    if (at < start) uncovered.push({ training, reason: 'BEFORE_START' });
    else if (at >= end) uncovered.push({ training, reason: 'AFTER_END' });
    else covered.push(training);
  }
  return { covered, uncovered, creditsLeft: null };
}
