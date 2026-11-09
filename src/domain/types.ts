// Records read from one ISS results booklet. `line` fields are 1-based line numbers in the
// `pdftotext -layout` text, so every record and problem can be found in the source.

export type Sex = "F" | "M" | "X";
export type Apparatus = "1m" | "3m" | "platform" | "synchro_3m" | "synchro_10m";
export type Round = "prelim" | "semi" | "final";
/** `skipped`: a synchro dive, whose panel rule is not written yet. */
export type DiveCheck = "ok" | "failed" | "skipped";

export interface BookletMeet {
  name: string;
  venue: string;
  startDate: string | null;
  endDate: string | null;
}

export interface BookletDive {
  line: number;
  /** 1-based position of the dive in its entry. */
  roundNo: number;
  /** Platform height as printed (`5M`, `7.5M`, `10M`); null on springboard. */
  height: string | null;
  code: string;
  dd: number;
  scores: number[];
  /** Points taken off each counted score (the `-2` after the points); 0 when none. */
  penalty: number;
  /** As printed, after the penalty. */
  points: number;
  runningTotal: number;
  rankAfter: number;
  /** False for a line of all 0.0 with 0.00 points: the dive was not performed. */
  performed: boolean;
  check: DiveCheck;
}

export interface BookletEntry {
  line: number;
  rank: number;
  /** `[EX]` before the rank: an exhibition diver. */
  exhibition: boolean;
  /** One name, or two for a synchro pair, as `LAST, First`. */
  divers: string[];
  group: string;
  /** As printed; empty when the booklet shows none. */
  club: string;
  total: number;
  /** Points a final starts from: its first running total minus the first dive's points. */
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
