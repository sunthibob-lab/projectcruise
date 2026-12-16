import STATS from './car-stats.json';

/**
 * Garage ratings, computed from the measured bench results in car-stats.json
 * (written by `npm run bench:cars`, checked by `npm run test:cars`), so the
 * numbers on screen are what the car actually does in the game.
 */
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const round1 = (x) => Math.round(x * 10) / 10;

export function carStats(id) {
  return STATS[id];
}

/** 0..10 ratings plus display values. */
export function carRatings(cfg) {
  const s = STATS[cfg.id];
  return {
    topSpeed: { kmh: s.topSpeed, rating: round1(clamp((s.topSpeed / 300) * 10, 1, 10)) },
    acceleration: { value: s.zeroTo100, rating: round1(clamp(10 - (s.zeroTo100 - 3) * 1.25, 1, 10)) },
    handling: { value: s.lateralG, rating: round1(clamp((s.lateralG - 0.75) * 25, 1, 10)) },
    braking: { value: s.brake100, rating: round1(clamp(10 - (s.brake100 - 31) * 0.8, 1, 10)) },
    boost: { value: s.boostGain, rating: round1(clamp(s.boostGain / 5, 1, 10)) },
    offroad: { value: s.grassLateralG, rating: round1(clamp((s.grassLateralG - 0.35) * 25, 1, 10)) },
  };
}
