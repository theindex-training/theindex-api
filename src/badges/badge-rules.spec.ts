import { AchievementMeasure } from './badge-enums';
import { goalRule } from './monthly-goals';
import {
  BadgeEvaluationInput,
  evaluateBadges,
  keptBookings,
  trainingsInMonth,
  weekStreak,
} from './badge-rules';

const at = (iso: string) => new Date(iso);
const gym = 'gym-1';
const train = (iso: string, gymId = gym) => ({ trainedAt: at(iso), gymId });

/** Trainings on `n` days of a month at 17:00 UTC (19:00 Sofia in winter). */
const daily = (month: string, n: number) =>
  Array.from({ length: n }, (_, i) =>
    train(`${month}-${String(i + 1).padStart(2, '0')}T17:00:00Z`),
  );

const input = (
  over: Partial<BadgeEvaluationInput> = {},
): BadgeEvaluationInput => ({
  now: at('2027-01-20T10:00:00Z'),
  trainings: [],
  bookings: [],
  challenges: [],
  achievements: [],
  yearly: [],
  existing: [],
  ...over,
});

/** The default rule: trainings, floor 4, step 2, ceiling 10. */
const TRAININGS = goalRule({
  goal: null,
  targetFloor: null,
  targetStep: null,
  targetCeiling: null,
  targetPercent: null,
  weeklyTrainings: null,
  weeksOff: null,
});

const grind = {
  badgeId: 'grind',
  measure: AchievementMeasure.TRAININGS,
  isActive: true,
  levels: [
    { level: 1, threshold: 1 },
    { level: 2, threshold: 10 },
    { level: 3, threshold: 25 },
  ],
};

describe('keptBookings', () => {
  it('BDG-10 counts attendance at a booked training (same gym and start), each once', () => {
    const trainings = [
      train('2027-01-04T17:00:00Z'),
      train('2027-01-05T17:00:00Z'), // walk-in
      train('2027-01-06T17:00:00Z', 'other-gym'), // booked elsewhere
    ];
    const bookings = [
      { gymId: gym, startsAt: at('2027-01-04T17:00:00Z') },
      { gymId: gym, startsAt: at('2027-01-06T17:00:00Z') },
      { gymId: gym, startsAt: at('2027-01-07T17:00:00Z') }, // didn't come
    ];
    expect(keptBookings(trainings, bookings)).toEqual([
      at('2027-01-04T17:00:00Z'),
    ]);
  });
});

describe('weekStreak', () => {
  it('BDG-11 records when each length of run was first reached; a gap starts again', () => {
    const { milestones, current } = weekStreak(
      [
        at('2027-01-05T17:00:00Z'), // week 1 (Tue)
        at('2027-01-07T17:00:00Z'), // week 1 again
        at('2027-01-12T17:00:00Z'), // week 2
        // week 3 missed
        at('2027-01-26T17:00:00Z'), // week 4: run of 1
        at('2027-02-02T17:00:00Z'), // week 5: run of 2
        at('2027-02-09T17:00:00Z'), // week 6: run of 3 (new best)
      ],
      at('2027-02-10T10:00:00Z'),
    );
    expect(milestones).toEqual([
      at('2027-01-05T17:00:00Z'),
      at('2027-01-12T17:00:00Z'),
      at('2027-02-09T17:00:00Z'),
    ]);
    expect(current).toBe(3);
  });

  it('BDG-12 weeks run Monday to Sunday in Sofia; the run is still going until a whole week is missed', () => {
    // Sunday 23:30 Sofia is still that week; Monday 00:30 Sofia (Sun 22:30 UTC) is the next.
    const trainings = [at('2027-01-10T21:30:00Z'), at('2027-01-10T22:30:00Z')];
    expect(weekStreak(trainings, at('2027-01-20T10:00:00Z')).current).toBe(2);
    expect(weekStreak(trainings, at('2027-01-25T10:00:00Z')).current).toBe(0);
  });
});

describe('trainingsInMonth', () => {
  it('BDG-13 takes the gym-local month', () => {
    const list = [
      at('2027-01-31T22:30:00Z'), // Feb 1 in Sofia
      at('2027-01-31T21:30:00Z'), // Jan 31 in Sofia
    ];
    expect(trainingsInMonth(list, { year: 2027, month: 2 })).toEqual([
      at('2027-01-31T22:30:00Z'),
    ]);
  });
});

describe('evaluateBadges', () => {
  it('BDG-14 earns each level at the training that reached it, history included', () => {
    const changes = evaluateBadges(
      input({ trainings: daily('2026-03', 12), achievements: [grind] }),
    );
    expect(changes.insert).toEqual([
      { badgeId: 'grind', level: 1, earnedAt: at('2026-03-01T17:00:00Z') },
      { badgeId: 'grind', level: 2, earnedAt: at('2026-03-10T17:00:00Z') },
    ]);
    expect(changes.update).toEqual([]);
    expect(changes.remove).toEqual([]);
  });

  it('BDG-15 a month is earned at the training that reached its target', () => {
    const changes = evaluateBadges(
      input({
        trainings: [...daily('2026-12', 9), ...daily('2027-01', 5)],
        challenges: [
          {
            badgeId: 'jan',
            year: 2027,
            month: 1,
            target: 5,
            isActive: true,
            rule: TRAININGS,
          },
          {
            badgeId: 'feb',
            year: 2027,
            month: 2,
            target: 4,
            isActive: true,
            rule: TRAININGS,
          },
        ],
      }),
    );
    expect(changes.insert).toEqual([
      { badgeId: 'jan', level: 1, earnedAt: at('2027-01-05T17:00:00Z') },
    ]);
  });

  it('BDG-16 monthly wins count the months won, including one won in the same evaluation', () => {
    const hunter = {
      badgeId: 'hunter',
      measure: AchievementMeasure.MONTHLY_WINS,
      isActive: true,
      levels: [
        { level: 1, threshold: 1 },
        { level: 2, threshold: 2 },
      ],
    };
    const changes = evaluateBadges(
      input({
        trainings: daily('2027-01', 6),
        challenges: [
          {
            badgeId: 'jan',
            year: 2027,
            month: 1,
            target: 6,
            isActive: true,
            rule: TRAININGS,
          },
        ],
        achievements: [hunter],
        existing: [
          {
            id: 'dec-row',
            badgeId: 'dec',
            level: 1,
            earnedAt: at('2026-12-20T17:00:00Z'),
            claimedAt: null,
          },
        ],
      }),
    );
    // 'dec' isn't a challenge in the input, so only January counts.
    expect(changes.insert).toEqual([
      { badgeId: 'jan', level: 1, earnedAt: at('2027-01-06T17:00:00Z') },
      { badgeId: 'hunter', level: 1, earnedAt: at('2027-01-06T17:00:00Z') },
    ]);
  });

  it('BDG-17 an unclaimed badge goes when no longer earned; a claimed one stays', () => {
    const changes = evaluateBadges(
      input({
        trainings: daily('2027-01', 9),
        achievements: [grind],
        existing: [
          {
            id: 'l1',
            badgeId: 'grind',
            level: 1,
            earnedAt: at('2027-01-01T17:00:00Z'),
            claimedAt: at('2027-01-02T08:00:00Z'),
          },
          {
            id: 'l2',
            badgeId: 'grind',
            level: 2,
            earnedAt: at('2027-01-10T17:00:00Z'),
            claimedAt: null,
          },
          {
            id: 'l3',
            badgeId: 'grind',
            level: 3,
            earnedAt: at('2027-01-20T17:00:00Z'),
            claimedAt: at('2027-01-21T08:00:00Z'),
          },
        ],
      }),
    );
    expect(changes).toEqual({ insert: [], update: [], remove: ['l2'] });
  });

  it('BDG-18 an unclaimed badge follows a changed moment (an earlier training saved late)', () => {
    const changes = evaluateBadges(
      input({
        trainings: [train('2026-12-01T17:00:00Z')],
        achievements: [grind],
        existing: [
          {
            id: 'l1',
            badgeId: 'grind',
            level: 1,
            earnedAt: at('2027-01-03T17:00:00Z'),
            claimedAt: null,
          },
        ],
      }),
    );
    expect(changes).toEqual({
      insert: [],
      update: [{ id: 'l1', earnedAt: at('2026-12-01T17:00:00Z') }],
      remove: [],
    });
  });

  it('BDG-19 an inactive badge earns nothing new and takes nothing back', () => {
    const changes = evaluateBadges(
      input({
        trainings: daily('2027-01', 12),
        achievements: [{ ...grind, isActive: false }],
        existing: [
          {
            id: 'l3',
            badgeId: 'grind',
            level: 3,
            earnedAt: at('2027-01-01T17:00:00Z'),
            claimedAt: null,
          },
        ],
      }),
    );
    expect(changes).toEqual({ insert: [], update: [], remove: [] });
  });

  it('BDG-20 bookings kept and weeks in a row', () => {
    const changes = evaluateBadges(
      input({
        trainings: [
          train('2027-01-05T17:00:00Z'),
          train('2027-01-12T17:00:00Z'),
        ],
        bookings: [{ gymId: gym, startsAt: at('2027-01-12T17:00:00Z') }],
        achievements: [
          {
            badgeId: 'kept',
            measure: AchievementMeasure.BOOKINGS_KEPT,
            isActive: true,
            levels: [
              { level: 1, threshold: 1 },
              { level: 2, threshold: 2 },
            ],
          },
          {
            badgeId: 'streak',
            measure: AchievementMeasure.WEEK_STREAK,
            isActive: true,
            levels: [{ level: 1, threshold: 2 }],
          },
        ],
      }),
    );
    expect(changes.insert).toEqual([
      { badgeId: 'kept', level: 1, earnedAt: at('2027-01-12T17:00:00Z') },
      { badgeId: 'streak', level: 1, earnedAt: at('2027-01-12T17:00:00Z') },
    ]);
  });
});
