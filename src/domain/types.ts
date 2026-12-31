// Records read from one ISS results booklet. `line` fields are 1-based line numbers in the
// `pdftotext -layout` text, so every record and problem can be found in the source.

export type Sex = "F" | "M" | "X";
/**
 * The event kind: a board, a platform, synchro, a team event, the handstand skill event, high
 * diving (12–20 m) or the rip contest (a novelty event scored on every score).
 */
export type Apparatus =
  | "1m"
  | "3m"
  | "platform"
  | "synchro_3m"
  | "synchro_10m"
  | "team"
  | "handstand"
  | "high_diving"
  | "rip";
export type Round = "prelim" | "semi" | "final" | "repechage";
/**
 * `skipped`: nothing to check the points against, for a synchro dive whose panel size (not 7 or 9
 * judges) has no rule, or a dive printed without judge marks.
 */
export type DiveCheck = "ok" | "failed" | "skipped";
/**
 * `exhibition`: `[EX]` before the rank. `visitor`: `[V]` before the rank (DPC rule 1.3.3). Both
 * keep the printed rank, which repeats the next ranked diver's.
 */
export type EntryStatus = "ranked" | "exhibition" | "visitor";

export interface BookletMeet {
  name: string;
  /** Empty when the page top prints no venue line. */
  venue: string;
  startDate: string | null;
  endDate: string | null;
  /**
   * Set when the dates are the results pages' print stamps: the booklet prints no meet dates. Two
   * exports of the same results can be printed on different days.
   */
  datesFromPrintStamps?: true;
}

export interface BookletDive {
  line: number;
  /** 1-based position of the dive in its entry. */
  roundNo: number;
  /** Height as printed (`5M` to `20M`, and `1M`/`3M` on team pages); null when not printed. */
  height: string | null;
  /**
   * Who did the dive in a team event: indexes into the entry's `divers`, one diver or two for a
   * synchro dive. Empty when every diver of the entry did it (individual and synchro events).
   */
  diverIndexes: number[];
  /** As printed, an `O` typed for a zero read as `0`; `401C/201B` when synchro divers differ. */
  code: string;
  dd: number;
  scores: number[];
  /** Points taken off each counted score (the `-2` after the points); 0 when none. */
  penalty: number;
  /** As printed, after the penalty. */
  points: number;
  /**
   * As printed; computed from the points on team pages and points-only lines, which print none,
   * plus the carried points of a final whose carry was worked out.
   */
  runningTotal: number;
  /** Rank after the dive as printed; null on team pages and points-only lines, which print none. */
  rankAfter: number | null;
  /** False for a line of all 0.0 with 0.00 points: the dive was not performed. */
  performed: boolean;
  check: DiveCheck;
}

export interface BookletEntry {
  line: number;
  rank: number;
  status: EntryStatus;
  /**
   * One name, or two for a synchro pair, as `LAST, First`. A team lists every member named on its
   * dive lines, in order of first appearance.
   */
  divers: string[];
  /** As printed; empty for a team and for an entry printed without a group. */
  group: string;
  /**
   * As printed; empty when the booklet shows none, and for a synchro pair whose partner prints
   * another club. A team's name.
   */
  club: string;
  total: number;
  /**
   * Points a final starts from: its first running total minus the first dive's points, or, on
   * points-only lines, the printed total minus the dives when that matches the diver's prelim (all
   * of it, half of it, or its first dives). In a summary by rounds, which prints no dives, what a
   * semi-final's or final's total holds from earlier rounds.
   */
  carriedTotal: number;
  dives: BookletDive[];
}

export interface BookletEvent {
  line: number;
  title: string;
  sex: Sex | null;
  ageGroup: string;
  apparatus: Apparatus | null;
  round: Round | null;
  /** Highest `Judge N:` number on the event's pages; null when none is printed. */
  judges: number | null;
  entries: BookletEntry[];
}

export interface BookletProblem {
  line: number;
  reason: string;
}

export interface ParsedBooklet {
  meet: BookletMeet;
  events: BookletEvent[];
  problems: BookletProblem[];
}
