import { PlanType } from '../common/enums/plan-type.enum';
import { saleCoverage, UnpaidTraining } from './sale-coverage';

const training = (
  id: string,
  trainedAt: string,
  createdAt = trainedAt,
): UnpaidTraining => ({
  id,
  trainedAt: new Date(trainedAt),
  createdAt: new Date(createdAt),
});

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('saleCoverage', () => {
  const punch = (credits: number) => ({
    type: PlanType.PUNCH,
    startsAt: new Date('2026-11-06T00:00:00Z'),
    endsAt: null,
    credits,
  });

  const time = {
    type: PlanType.TIME,
    startsAt: new Date('2026-11-06T00:00:00Z'),
    endsAt: new Date('2026-12-06T00:00:00Z'),
    credits: null,
  };

  it('SC-01 a punch card with enough credits pays every unpaid training, whatever its day', () => {
    const result = saleCoverage(punch(5), [
      training('a', '2026-11-01T16:00:00Z'),
      training('b', '2026-11-04T05:00:00Z'),
      training('c', '2026-11-07T16:00:00Z'),
    ]);

    expect(ids(result.covered)).toEqual(['a', 'b', 'c']);
    expect(result.uncovered).toEqual([]);
    expect(result.creditsLeft).toBe(2);
  });

  it('SC-02 a card for 8 with 10 unpaid pays the 8 oldest; 2 stay unpaid', () => {
    const unpaid = Array.from({ length: 10 }, (_, i) =>
      training(
        `t${i + 1}`,
        `2026-11-${String(i + 1).padStart(2, '0')}T16:00:00Z`,
      ),
    ).reverse();

    const result = saleCoverage(punch(8), unpaid);

    expect(ids(result.covered)).toEqual([
      't1',
      't2',
      't3',
      't4',
      't5',
      't6',
      't7',
      't8',
    ]);
    expect(result.uncovered.map((u) => [u.training.id, u.reason])).toEqual([
      ['t9', 'NO_CREDITS_LEFT'],
      ['t10', 'NO_CREDITS_LEFT'],
    ]);
    expect(result.creditsLeft).toBe(0);
  });

  it('SC-03 trainings of the same moment go by when they were recorded', () => {
    const result = saleCoverage(punch(1), [
      training('later', '2026-11-02T16:00:00Z', '2026-11-02T18:00:00Z'),
      training('first', '2026-11-02T16:00:00Z', '2026-11-02T17:00:00Z'),
    ]);

    expect(ids(result.covered)).toEqual(['first']);
  });

  it('SC-04 a time pass from Nov 6 pays Nov 7, not Nov 1 and Nov 4', () => {
    const result = saleCoverage(time, [
      training('nov1', '2026-11-01T16:00:00Z'),
      training('nov4', '2026-11-04T05:00:00Z'),
      training('nov7', '2026-11-07T05:00:00Z'),
    ]);

    expect(ids(result.covered)).toEqual(['nov7']);
    expect(result.uncovered.map((u) => [u.training.id, u.reason])).toEqual([
      ['nov1', 'BEFORE_START'],
      ['nov4', 'BEFORE_START'],
    ]);
    expect(result.creditsLeft).toBeNull();
  });

  it('SC-05 a time pass covers its start and not its end (exclusive)', () => {
    const result = saleCoverage(time, [
      training('start', '2026-11-06T00:00:00Z'),
      training('lastMs', '2026-12-05T23:59:59.999Z'),
      training('end', '2026-12-06T00:00:00Z'),
    ]);

    expect(ids(result.covered)).toEqual(['start', 'lastMs']);
    expect(result.uncovered.map((u) => [u.training.id, u.reason])).toEqual([
      ['end', 'AFTER_END'],
    ]);
  });

  it('SC-06 nothing unpaid: nothing covered, a card keeps every credit', () => {
    expect(saleCoverage(punch(8), [])).toEqual({
      covered: [],
      uncovered: [],
      creditsLeft: 8,
    });
    expect(saleCoverage(time, [])).toEqual({
      covered: [],
      uncovered: [],
      creditsLeft: null,
    });
  });
});
