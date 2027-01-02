// The two sides of a merge, or of a waiting pair, as the Duplicates page shows them, and why the
// owner should check it. Reads only: nothing here merges or stores.

import { frenchKeys } from "../../src/match/french.ts";
import {
  athleteNameRelation,
  birthYearConflict,
  cleanName,
  clubsApart,
} from "../../src/match/same-athlete.ts";

export type DuplicateDoubt = "first_names" | "family_names" | "clubs" | "ages";

/** One stored result of a diver, as far as one side of a merge needs it. */
export interface SideEntry {
  aliasId: string;
  /** The printed name, which can carry an age class (`19+`). */
  rawName: string;
  group: string;
  /** Year the meet starts; null when it has no date. */
  year: number | null;
  clubName: string | null;
}

export interface SideSummary {
  clubs: string[];
  ageGroups: Array<{ group: string; years: number[] }>;
}

/** The clubs of these results, and each age group with the years it was dived in, oldest first. */
export function summarizeSide(entries: SideEntry[]): SideSummary {
  const clubs = new Set<string>();
  const groups = new Map<string, Set<number>>();
  for (const { clubName, group, year } of entries) {
    if (clubName) clubs.add(clubName);
    if (!group) continue;
    let years = groups.get(group);
    if (!years) {
      years = new Set();
      groups.set(group, years);
    }
    if (year !== null) years.add(year);
  }
  return {
    clubs: [...clubs].sort(),
    ageGroups: [...groups]
      .map(([group, years]) => ({ group, years: [...years].sort((a, b) => a - b) }))
      .sort((a, b) => (a.years[0] ?? 0) - (b.years[0] ?? 0) || a.group.localeCompare(b.group)),
  };
}

/** The family and given part of every matching key of a name; a one-word name is both. */
const nameParts = (name: string) =>
  frenchKeys(cleanName(name)).map((key) => {
    const comma = key.indexOf(",");
    return { family: comma < 0 ? key : key.slice(0, comma), given: key.slice(comma + 1) };
  });

/**
 * Which parts of two names differ by more than spelling. Accents, hyphens, apostrophes, doubled
 * letters and reversed order are spelling. A broken accent is not: `LIA` for `LÉA` are also two
 * real first names. Between two names without a comma the word order is unknown, so either part may
 * be the one that differs.
 */
function nameDoubts(a: string, b: string): DuplicateDoubt[] {
  const relation = athleteNameRelation(a, b);
  if (relation !== null && relation !== "broken-accent") return [];
  if (!a.includes(",") && !b.includes(",")) return ["first_names", "family_names"];
  const parts = nameParts(a);
  const others = nameParts(b);
  const shares = (part: "family" | "given") =>
    parts.some((own) => others.some((other) => own[part] === other[part]));
  const family = !shares("family");
  const doubts: DuplicateDoubt[] = [];
  if (!family || !shares("given")) doubts.push("first_names");
  if (family) doubts.push("family_names");
  return doubts;
}

/** Why two sides may be two people; empty when nothing speaks against one. */
export function duplicateDoubts(
  nameA: string,
  nameB: string | null,
  a: SideEntry[],
  b: SideEntry[],
): DuplicateDoubt[] {
  const doubts = nameB === null ? [] : nameDoubts(nameA, nameB);
  if (clubsApart(a, b)) doubts.push("clubs");
  if (birthYearConflict([...a, ...b])) doubts.push("ages");
  return doubts;
}

/** Doubtful ones first; the order within each group stays. */
export function doubtfulFirst<T extends { doubts: DuplicateDoubt[] }>(items: T[]): T[] {
  return items.sort((a, b) => Number(b.doubts.length > 0) - Number(a.doubts.length > 0));
}

/** One row of `diver_merge_undo`, with the kept diver's name while that diver exists. */
export interface MergeRecord {
  id: number;
  mergedAt: string;
  keptId: string;
  keptName: string | null;
  discardedId: string;
  discardedName: string;
  aliasIds: string[];
}

/**
 * The two sides of every merge, in the order given. `merges` must be newest first and `results` hold
 * every result of the kept divers: each merge is taken back in turn, so a side holds what its diver
 * held when that merge was made. The merged record's results are those under the names its merge
 * moved.
 */
export function mergeSides<T extends SideEntry>(
  merges: MergeRecord[],
  results: ReadonlyMap<string, T[]>,
) {
  const held = new Map(results);
  // A diver a later merge removed is named by that merge.
  const removedNames = new Map<string, string>();
  return merges.map((merge) => {
    const aliases = new Set(merge.aliasIds);
    const merged: T[] = [];
    const kept: T[] = [];
    for (const entry of held.get(merge.keptId) ?? []) {
      (aliases.has(entry.aliasId) ? merged : kept).push(entry);
    }
    held.set(merge.keptId, kept);
    held.set(merge.discardedId, merged);
    const keptName = merge.keptName ?? removedNames.get(merge.keptId) ?? null;
    removedNames.set(merge.discardedId, merge.discardedName);
    return { merge, keptName, merged, kept };
  });
}

/** Both sides of every merge, doubtful ones first, newest first within each group. */
export function reviewMerges(merges: MergeRecord[], results: ReadonlyMap<string, SideEntry[]>) {
  return doubtfulFirst(
    mergeSides(merges, results).map(({ merge, keptName, merged, kept }) => ({
      id: merge.id,
      mergedAt: merge.mergedAt,
      keptId: merge.keptId,
      keptName,
      discardedName: merge.discardedName,
      doubts: duplicateDoubts(merge.discardedName, keptName, merged, kept),
      discarded: summarizeSide(merged),
      kept: summarizeSide(kept),
    })),
  );
}
