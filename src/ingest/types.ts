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
  normalized: string;
  diverId: string;
  sex: Sex;
  clubId: string | null;
}

export interface IngestStateResponse {
  files: Array<{ sha256: string; url: string; parser_version: string }>;
  observations: DiverObservation[];
}

export interface CandidatePairInput {
  aliasA: string;
  aliasB: string;
  score: number;
}

export interface CandidatesRequestBody {
  candidates: CandidatePairInput[];
}

export interface CandidatesResponse {
  inserted: number;
  /** D1 `meta.rows_written` summed over the candidate batches. */
  rowsWritten: number;
}
