const SYNCHRO_PAIR = /^([^;,]+);([^;,]+),([^;,]+);([^;,]+)$/;

/** One diver as printed (`LAST, First`), or a synchro pair `LAST1;LAST2,FIRST1;FIRST2` as two. */
export function splitDiverNames(raw: string): string[] {
  const name = raw.trim();
  const pair = SYNCHRO_PAIR.exec(name);
  if (pair === null) return [name];
  const [, last1, last2, first1, first2] = pair;
  return [`${last1.trim()}, ${first1.trim()}`, `${last2.trim()}, ${first2.trim()}`];
}
