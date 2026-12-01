import { AchievementMeasure, BadgeMaterial } from './badge-enums';

export interface StarterAchievement {
  name: string;
  measure: AchievementMeasure;
  levels: [threshold: number, material: BadgeMaterial][];
}

const { CHALK, ROPE, RUBBER, IRON, BRONZE, SILVER, GOLD, DIAMOND } =
  BadgeMaterial;

/**
 * The achievements an empty catalogue starts with (`BadgesService.seedLibrary`). Staff change the
 * names and levels later; these only make sure there is something to chase on day one. Each has
 * all eight levels, one per material from chalk to diamond.
 */
export const STARTER_ACHIEVEMENTS: StarterAchievement[] = [
  {
    name: 'The Grind',
    measure: AchievementMeasure.TRAININGS,
    levels: [
      [1, CHALK],
      [10, ROPE],
      [25, RUBBER],
      [50, IRON],
      [100, BRONZE],
      [250, SILVER],
      [500, GOLD],
      [1000, DIAMOND],
    ],
  },
  {
    name: 'Unbroken',
    measure: AchievementMeasure.WEEK_STREAK,
    levels: [
      [2, CHALK],
      [3, ROPE],
      [4, RUBBER],
      [8, IRON],
      [13, BRONZE],
      [26, SILVER],
      [52, GOLD],
      [104, DIAMOND],
    ],
  },
  {
    name: 'Promise Kept',
    measure: AchievementMeasure.BOOKINGS_KEPT,
    levels: [
      [1, CHALK],
      [5, ROPE],
      [15, RUBBER],
      [30, IRON],
      [60, BRONZE],
      [100, SILVER],
      [200, GOLD],
      [500, DIAMOND],
    ],
  },
  {
    name: 'Month Hunter',
    measure: AchievementMeasure.MONTHLY_WINS,
    levels: [
      [1, CHALK],
      [2, ROPE],
      [3, RUBBER],
      [4, IRON],
      [6, BRONZE],
      [9, SILVER],
      [12, GOLD],
      [24, DIAMOND],
    ],
  },
];
