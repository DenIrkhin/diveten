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

/**
 * Synchro panels by size: groups of judges as printed (`from` inclusive, `to` exclusive), each
 * dropping `drop` scores at each end. 9 judges is the World Aquatics rule: execution 1–4 and
 * synchronisation 5–9 each drop their highest and lowest. 7 judges count judges 1–2 and drop the
 * highest and lowest of 3–7; this layout is read from the Canadian booklets, no rulebook gives it.
 * Either way 5 scores count, worth three judges' worth at × 0.6.
 */
const SYNCHRO_RULES = new Map<number, ReadonlyArray<{ from: number; to: number; drop: number }>>([
  [
    9,
    [
      { from: 0, to: 4, drop: 1 },
      { from: 4, to: 9, drop: 1 },
    ],
  ],
  [
    7,
    [
      { from: 0, to: 2, drop: 0 },
      { from: 2, to: 7, drop: 1 },
    ],
  ],
]);

const tenths = (value: number): number => Math.round(value * 10);

export const hundredths = (value: number): number => Math.round(value * 100);

/** `1785` → `"17.85"`. */
export const formatHundredths = (value: number): string => (value / 100).toFixed(2);

/** Sum in tenths of the scores not dropped, the penalty taken off each (never below 0). */
function countedTenths(scores: readonly number[], dropped: Set<number>, penalty: number): number {
  let sum = 0;
  for (const [index, score] of scores.entries()) {
    if (!dropped.has(index)) sum += Math.max(0, tenths(score) - tenths(penalty));
  }
  return sum;
}

/** Adds to `dropped` the indexes of the `drop` lowest and highest scores in `from`…`to - 1`. */
function dropEnds(
  scores: readonly number[],
  from: number,
  to: number,
  drop: number,
  dropped: Set<number>,
): void {
  const order = scores
    .slice(from, to)
    .map((score, at) => ({ score, index: from + at }))
    .sort((a, b) => (a.score !== b.score ? a.score - b.score : a.index - b.index));
  for (let i = 0; i < drop; i++) {
    dropped.add(order[i].index);
    dropped.add(order[order.length - 1 - i].index);
  }
}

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
  const dropped = droppedScoreIndexes(scores);
  if (rule === undefined || dropped === null) return null;
  return Math.round(countedTenths(scores, dropped, penalty) * tenths(dd) * rule.scale);
}

/** Indexes of the scores the sum check drops at each end; null when the panel size has no rule. */
export function droppedScoreIndexes(scores: readonly number[]): Set<number> | null {
  const drop = PANEL_RULES.get(scores.length)?.drop;
  if (drop === undefined) return null;
  const dropped = new Set<number>();
  dropEnds(scores, 0, scores.length, drop, dropped);
  return dropped;
}

/**
 * Points a synchro dive should get, in hundredths: the 5 scores its panel rule counts, penalty off
 * each (never below 0), × DD × 0.6, a half hundredth rounded up. Null for a panel of other than 7
 * or 9 judges.
 */
export function expectedSynchroPoints(
  scores: readonly number[],
  dd: number,
  penalty: number,
): number | null {
  const dropped = droppedSynchroScoreIndexes(scores);
  if (dropped === null) return null;
  return Math.round((countedTenths(scores, dropped, penalty) * tenths(dd) * 6) / 10);
}

/** Indexes of the scores the synchro sum check drops; null when the panel size has no rule. */
export function droppedSynchroScoreIndexes(scores: readonly number[]): Set<number> | null {
  const groups = SYNCHRO_RULES.get(scores.length);
  if (groups === undefined) return null;
  const dropped = new Set<number>();
  for (const { from, to, drop } of groups) dropEnds(scores, from, to, drop, dropped);
  return dropped;
}

/**
 * Points a rip contest dive should get, in hundredths: every score counts, penalty off each (never
 * below 0), the sum brought to three judges' worth (× 3 / judges) and × DD, a half hundredth
 * rounded up. Edmonton 2025 prints its rip dives this way. Null with no scores.
 */
export function expectedRipPoints(
  scores: readonly number[],
  dd: number,
  penalty: number,
): number | null {
  if (scores.length === 0) return null;
  return Math.round((countedTenths(scores, new Set(), penalty) * tenths(dd) * 3) / scores.length);
}
