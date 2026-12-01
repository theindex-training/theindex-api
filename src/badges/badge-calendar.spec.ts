import {
  addMonths,
  badgesLaunched,
  badgesLaunchDay,
  challengeMonths,
  monthBounds,
  monthOf,
  nextBadgesRun,
} from './badge-calendar';

describe('badge calendar', () => {
  it('BDG-07 launches on 2027-01-01 Sofia unless configured', () => {
    expect(badgesLaunchDay(undefined)).toBe('2027-01-01');
    expect(badgesLaunchDay('nonsense')).toBe('2027-01-01');
    expect(badgesLaunchDay('2026-12-01')).toBe('2026-12-01');
    // 22:30 UTC on Dec 31 is already Jan 1 in Sofia.
    expect(badgesLaunched('2027-01-01', new Date('2026-12-31T21:59:00Z'))).toBe(
      false,
    );
    expect(badgesLaunched('2027-01-01', new Date('2026-12-31T22:30:00Z'))).toBe(
      true,
    );
  });

  it('BDG-08 months are gym-local', () => {
    expect(monthOf(new Date('2027-01-31T22:30:00Z'))).toEqual({
      year: 2027,
      month: 2,
    });
    expect(addMonths({ year: 2026, month: 11 }, 3)).toEqual({
      year: 2027,
      month: 2,
    });
    expect(addMonths({ year: 2027, month: 1 }, -1)).toEqual({
      year: 2026,
      month: 12,
    });
    const { from, to } = monthBounds({ year: 2027, month: 3 });
    expect(from.toISOString()).toBe('2027-02-28T22:00:00.000Z');
    // Summer time starts on Mar 28, 2027.
    expect(to.toISOString()).toBe('2027-03-31T21:00:00.000Z');
  });

  it('BDG-09 runs daily at 00:10 Sofia', () => {
    expect(nextBadgesRun(new Date('2026-12-31T21:00:00Z')).toISOString()).toBe(
      '2026-12-31T22:10:00.000Z',
    );
    expect(nextBadgesRun(new Date('2026-12-31T22:10:00Z')).toISOString()).toBe(
      '2027-01-01T22:10:00.000Z',
    );
  });

  it('BDG-21 challenges exist for the rest of the year, from December for the next year too', () => {
    const months = (now: string, launch = '2027-01-01') =>
      challengeMonths(launch, new Date(now)).map(
        (m) => `${m.year}-${String(m.month).padStart(2, '0')}`,
      );
    // Before the launch: the launch year, all twelve months.
    expect(months('2026-11-30T10:00:00Z')).toEqual(
      Array.from(
        { length: 12 },
        (_, i) => `2027-${String(i + 1).padStart(2, '0')}`,
      ),
    );
    // During the year: this month to December.
    expect(months('2027-09-15T10:00:00Z')).toEqual([
      '2027-09',
      '2027-10',
      '2027-11',
      '2027-12',
    ]);
    // December (Sofia): this month and the whole next year.
    const december = months('2027-11-30T22:30:00Z');
    expect(december[0]).toBe('2027-12');
    expect(december).toHaveLength(13);
    expect(december[12]).toBe('2028-12');
  });
});
