// JS gates: the one table of tiers for advanced moves, gated actions, and JS errands. Tier 1 is the simplest
// action with the easiest problem and the most attempts, tier 5 the most ambitious with the hardest problem
// and a single attempt. This module imports nothing that depends on the sealed dice files.
export const TIERS = [1, 2, 3, 4, 5];
export const ATTEMPTS = Object.freeze({ 1: 10, 2: 8, 3: 5, 4: 3, 5: 1 });

// The flat bonus a passed gated action adds to a d20 roll, when the Master picks a bonus over advantage.
export const bonusFor = (tier) => 2 * tier;

export function checkTier(tier) {
  if (!Number.isInteger(tier) || !TIERS.includes(tier)) {
    throw new Error('tier must be a whole number from 1 (simplest action) to 5 (most ambitious).');
  }
  return tier;
}
