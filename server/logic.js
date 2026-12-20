// Pure scoring rules. No database, so they are easy to read and test.

export const K_FACTOR = 32;
export const PLACE_POINTS = { 1: 3, 2: 2, 3: 1 };

/** Chance that a rating of `mine` beats a rating of `theirs` (standard Elo curve). */
export function expected(mine, theirs) {
  return 1 / (1 + 10 ** ((theirs - mine) / 400));
}

/** MMR change for each side. Beating a lower-rated opponent pays less. Zero-sum. */
export function mmrDeltas(aMmr, bMmr, winner) {
  const pA = expected(aMmr, bMmr);
  const gain = Math.max(1, Math.round(K_FACTOR * (winner === 'a' ? 1 - pA : pA)));
  return winner === 'a' ? [gain, -gain] : [-gain, gain];
}

/** What a winning chip bet pays per chip staked. The underdog pays more. */
export function payoutMultiplier(mine, theirs) {
  const m = 1 / expected(mine, theirs);
  return Math.round(Math.min(4, Math.max(1.2, m)) * 100) / 100;
}

/**
 * Rank a round. entries: [{ id, wins, losses }].
 * Most wins first, fewer losses breaks a tie, exact ties share a place.
 * 1st = 3 points, 2nd = 2, 3rd = 1. You need at least one win to score.
 */
export function rankRound(entries) {
  const sorted = [...entries].sort((x, y) => y.wins - x.wins || x.losses - y.losses || x.id - y.id);
  let place = 0;
  return sorted.map((e, i) => {
    const prev = sorted[i - 1];
    if (!prev || prev.wins !== e.wins || prev.losses !== e.losses) place = i + 1;
    return { ...e, place, points: e.wins > 0 ? PLACE_POINTS[place] || 0 : 0 };
  });
}

/**
 * End-of-night chip bonus. entries: [{ id, chips }], already limited to players who
 * finished with more chips than they started with. Most chips first, ties share a place,
 * and the top three places earn 3, 2 and 1 ranking points.
 */
export function rankChips(entries) {
  const sorted = [...entries].sort((x, y) => y.chips - x.chips || x.id - y.id);
  let place = 0;
  return sorted.map((e, i) => {
    if (!sorted[i - 1] || sorted[i - 1].chips !== e.chips) place = i + 1;
    return { ...e, place, points: PLACE_POINTS[place] || 0 };
  }).filter((e) => e.points > 0);
}
