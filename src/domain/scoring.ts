// The booklet sum check. Scores and DDs have one decimal and points two, so the math runs on
// whole numbers: tenths times tenths is hundredths, with no floating-point drift.

/** Scores dropped at each end, by panel size: 3 judges all count, 5 drop one, 7 drop two. */
const DROPPED_EACH_END = new Map([
  [3, 0],
  [5, 1],
  [7, 2],
]);

const tenths = (value: number): number => Math.round(value * 10);

export const hundredths = (value: number): number => Math.round(value * 100);

/** `1785` → `"17.85"`. */
export const formatHundredths = (value: number): string => (value / 100).toFixed(2);

/**
 * Points a dive should get, in hundredths: drop the highest and lowest scores, take the penalty
 * off each counted score (never below 0), add them up and multiply by the DD. Null when the panel
 * size has no rule.
 */
export function expectedPoints(
  scores: readonly number[],
  dd: number,
  penalty: number,
): number | null {
  const drop = DROPPED_EACH_END.get(scores.length);
  if (drop === undefined) return null;
  const counted = [...scores].sort((a, b) => a - b).slice(drop, scores.length - drop);
  const sum = counted.reduce(
    (total, score) => total + Math.max(0, tenths(score) - tenths(penalty)),
    0,
  );
  return sum * tenths(dd);
}
