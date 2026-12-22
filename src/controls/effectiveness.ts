export type Rating = 'effective' | 'partially_effective' | 'ineffective' | 'not_rated';
export type Operating = 'effective' | 'ineffective' | 'not_tested';

/**
 * A control is only as good as the weaker of its design and its operation. Untested or unrated
 * sides stay visible instead of being assumed fine.
 */
export function controlEffectiveness(design: Rating, operating: Operating): Rating {
  if (design === 'ineffective' || operating === 'ineffective') return 'ineffective';
  if (design === 'not_rated' && operating === 'not_tested') return 'not_rated';
  if (design === 'effective' && operating === 'effective') return 'effective';
  return 'partially_effective';
}

/** Roll-up for a risk: any ineffective key control makes the set ineffective. */
export function riskControlRollup(controls: { keyControl: boolean; effectiveness: Rating }[]): Rating {
  if (controls.length === 0) return 'not_rated';
  if (controls.some((c) => c.keyControl && c.effectiveness === 'ineffective')) return 'ineffective';
  if (controls.every((c) => c.effectiveness === 'effective')) return 'effective';
  if (controls.every((c) => c.effectiveness === 'not_rated')) return 'not_rated';
  return 'partially_effective';
}

/**
 * Starting sample sizes by control frequency. These are common practitioner starting points, not a
 * standard; tenants should align them with their own testing methodology.
 */
export const SAMPLE_SIZE: Record<string, number> = {
  annual: 1,
  quarterly: 2,
  monthly: 2,
  weekly: 5,
  daily: 25,
  multiple_daily: 40,
  event: 25,
};
