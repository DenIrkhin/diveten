import type { Province } from "../domain/province.ts";
import type { ParsedBooklet, Sex } from "../domain/types.ts";

export interface IngestSource {
  url: string;
  sha256: string;
  fetchedAt: string;
  parserVersion: string;
}

export interface IngestRequestBody {
  source: IngestSource;
  booklet: ParsedBooklet;
  /** Re-read a stored file with a newer parser; an unknown hash is refused. */
  reread?: boolean;
}

export type CalendarSection = "provincial" | "other" | "regional";
export interface CalendarLink {
  label: string;
  url: string;
}
export interface CalendarEntry {
  section: CalendarSection;
  title: string;
  /** The date as printed, e.g. "4 au 6 décembre 2026" or "À venir". */
  dateText: string | null;
  startDate: string | null; // YYYY-MM-DD
  endDate: string | null; // YYYY-MM-DD; equals startDate for a one-day meet
  place: string | null;
  sportityCode: string | null;
  links: CalendarLink[];
}
export interface CalendarRequestBody {
  season: string;
  sourceUrl: string;
  entries: CalendarEntry[];
}
export interface CalendarResponse {
  status: "replaced" | "unchanged";
  season: string;
  entries: number;
  rowsWritten: number;
}

/**
 * What a changed booklet did: `inserted` a new file and meet, `reread` the results of a stored
 * file, or `linked` a new file to the meet that already holds identical results.
 */
export type IngestOperation = "inserted" | "reread" | "linked";

export type IngestResponse =
  | {
      status: "skipped";
      sha256: string;
      rowsWritten: 0;
    }
  | {
      status: "ingested";
      sha256: string;
      events: number;
      entries: number;
      dives: number;
      problems: number;
      operation: IngestOperation;
      /** D1 `meta.rows_written` summed over the booklet's one batch. */
      rowsWritten: number;
    };

export interface DiverObservation {
  sourceFileId: string;
  aliasId: string;
  /** The province the alias's name is matched in; absent from a Worker without provinces. */
  province?: Province;
  normalized: string;
  diverId: string;
  sex: Sex;
  clubId: string | null;
  /** The alias as first printed, accents kept. Present only on `?dedup=1`. */
  rawName?: string;
}

/**
 * First and last meet date (YYYY-MM-DD) of one diver's entries in one page of the state; null when
 * the meets carry no date.
 */
export interface DiverDates {
  diverId: string;
  firstDate: string | null;
  lastDate: string | null;
}

/** Two aliases, `aliasA` sorting before `aliasB`. */
export interface AliasPair {
  aliasA: string;
  aliasB: string;
}

/**
 * Score of a waiting pair the import would have merged had merging been on. No other rule gives it,
 * so the Duplicates page lists these pairs apart.
 */
export const HELD_SCORE = 0.71;

/** How many source files' observations one `GET /api/ingest/state` carries. */
export const STATE_PAGE_FILES = 40;

/**
 * One page of the state. `files`, `candidatePairs` and `unmatchedAliases` come with the first page
 * (no `after`); the observations of the following source files come from `?after=<next>`.
 */
export interface IngestStateResponse {
  files: Array<{ sha256: string; url: string; parser_version: string }>;
  observations: DiverObservation[];
  /** Present while source files remain: the `after` of the next page. */
  next?: string;
  /**
   * The dates of this page's divers, so one diver can appear on several pages. Present only on
   * `?dedup=1`.
   */
  divers?: DiverDates[];
  /**
   * Every merge candidate's alias pair, whatever its status; an alias left without results is
   * replaced by another of its diver's. `held`: still open at HELD_SCORE. Present only on
   * `?dedup=1`.
   */
  candidatePairs?: Array<AliasPair & { held?: boolean }>;
  /** Aliases no pass has matched yet (`diver_alias.unmatched`). Present only on `?dedup=1`. */
  unmatchedAliases?: string[];
  /**
   * False: the Worker merges no pair, so the pass lists every same-name pair for the owner. Present
   * only on `?dedup=1`.
   */
  autoMerge?: boolean;
}

/** `POST /api/ingest/matched`: the pass has matched these aliases' names. */
export interface MatchedRequestBody {
  aliasIds: string[];
}

export interface MatchedResponse {
  matched: number;
  rowsWritten: number;
}

/**
 * Request header the ingest CLI sets to `reconcile` on its second `GET /api/ingest/state` of a pass:
 * the fresh read before it sends duplicate candidates. The Worker logs that read with outcome
 * `reconcile`, so /admin/status counts each pass once, at its first state read.
 */
export const INGEST_STEP_HEADER = "x-diveten-ingest-step";

export interface CandidatePairInput {
  aliasA: string;
  aliasB: string;
  score: number;
}

export interface CandidatesRequestBody {
  candidates: CandidatePairInput[];
  /** `french-near`: the French-name pass's near pairs, which the Worker also checks for a shared event and an earlier decision. */
  rule?: "french-near";
}

export interface CandidatesResponse {
  inserted: number;
  /** D1 `meta.rows_written` summed over the candidate batches. */
  rowsWritten: number;
}

export interface MergesRequestBody {
  pairs: AliasPair[];
}
export type MergeSkipReason =
  | "missing"
  | "same_diver"
  | "names_differ"
  | "sex"
  | "same_event"
  | "decided"
  | "doubt"
  /** Nothing speaks against the pair, and the Worker merges none. */
  | "held"
  | "changed";
export type MergePairResult =
  | (AliasPair & { status: "merged"; keptDiverId: string; discardedDiverId: string })
  | (AliasPair & { status: "skipped"; reason: MergeSkipReason });
export interface MergesResponse {
  results: MergePairResult[];
  merged: number;
  skipped: number;
  rowsWritten: number;
}
