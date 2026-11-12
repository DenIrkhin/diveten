// The booklet sum check. Scores and DDs have one decimal and points two, so the math runs on
// whole numbers: tenths times tenths is hundredths, with no floating-point drift.

/**
 * Panel rules by size: scores dropped at each end, and the factor that brings the counted sum to
 * three judges' worth. 3 judges all count, 5 drop one, 7 drop two. A 2-judge panel (the handstand
 * event) counts both scores and scales their sum by 1.5, as ISS prints it.
 */
const PANEL_RULES = new Map<number, { drop: number; scale: number }>([
  [2, { drop: 0, scale: 1.5 }],
  [3, { drop: 0, scale: 1 }],
  [5, { drop: 1, scale: 1 }],
  [7, { drop: 2, scale: 1 }],
]);

const tenths = (value: number): number => Math.round(value * 10);

export const hundredths = (value: number): number => Math.round(value * 100);

/** `1785` → `"17.85"`. */
export const formatHundredths = (value: number): string => (value / 100).toFixed(2);

/**
 * Points a dive should get, in hundredths: drop the highest and lowest scores, take the penalty
 * off each counted score (never below 0), add them up, scale a 2-judge sum by 1.5 and multiply by
 * the DD. A half hundredth rounds up. Null when the panel size has no rule.
 */
export function expectedPoints(
  scores: readonly number[],
  dd: number,
  penalty: number,
): number | null {
  const rule = PANEL_RULES.get(scores.length);
  if (rule === undefined) return null;
  const counted = [...scores].sort((a, b) => a - b).slice(rule.drop, scores.length - rule.drop);
  const sum = counted.reduce(
    (total, score) => total + Math.max(0, tenths(score) - tenths(penalty)),
    0,
  );
  return Math.round(sum * tenths(dd) * rule.scale);
}

/** Indexes of the scores the sum check drops at each end; null when the panel size has no rule. */
export function droppedScoreIndexes(scores: readonly number[]): Set<number> | null {
  const drop = PANEL_RULES.get(scores.length)?.drop;
  if (drop === undefined) return null;
  if (drop === 0) return new Set();
  const order = scores
    .map((score, index) => ({ score, index }))
    .sort((a, b) => (a.score !== b.score ? a.score - b.score : a.index - b.index));
  const dropped = new Set<number>();
  for (let i = 0; i < drop; i++) {
    dropped.add(order[i].index);
    dropped.add(order[order.length - 1 - i].index);
  }
  return dropped;
}
