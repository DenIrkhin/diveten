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
}

export type IngestResponse =
  | {
      status: "skipped";
      sha256: string;
    }
  | {
      status: "ingested";
      sha256: string;
      events: number;
      entries: number;
      dives: number;
      problems: number;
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
  files: Array<{ sha256: string; url: string }>;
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
}
