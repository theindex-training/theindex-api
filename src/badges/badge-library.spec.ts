import { BadgeMaterial } from './badge-enums';
import { STARTER_ACHIEVEMENTS } from './badge-library';

const MATERIALS = [
  BadgeMaterial.CHALK,
  BadgeMaterial.ROPE,
  BadgeMaterial.RUBBER,
  BadgeMaterial.IRON,
  BadgeMaterial.BRONZE,
  BadgeMaterial.SILVER,
  BadgeMaterial.GOLD,
  BadgeMaterial.DIAMOND,
];

describe('starter achievements', () => {
  it('BDG-28: each has all eight levels, chalk to diamond, with thresholds going up', () => {
    expect(STARTER_ACHIEVEMENTS.map((a) => a.name)).toEqual([
      'The Grind',
      'Unbroken',
      'Promise Kept',
      'Month Hunter',
    ]);
    for (const achievement of STARTER_ACHIEVEMENTS) {
      expect(achievement.levels.map(([, material]) => material)).toEqual(
        MATERIALS,
      );
      const thresholds = achievement.levels.map(([threshold]) => threshold);
      thresholds.forEach((t, i) => {
        expect(Number.isInteger(t)).toBe(true);
        if (i > 0) expect(t).toBeGreaterThan(thresholds[i - 1]);
      });
    }
  });
});
