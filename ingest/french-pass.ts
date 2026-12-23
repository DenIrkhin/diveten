import { CANDIDATE_PAIR_CEILING, MERGE_PAIR_CEILING } from "../src/ingest/budget.ts";
import type {
  AliasPair,
  CandidatePairInput,
  CandidatesRequestBody,
  CandidatesResponse,
  IngestStateResponse,
  MergesRequestBody,
  MergesResponse,
} from "../src/ingest/types.ts";
import { frenchNearCandidates, planFrenchMerges } from "../src/match/french.ts";
import { planNameVariantPairs } from "../src/match/same-athlete.ts";
import {
  type HttpRetryOptions,
  IngestDailyBudgetError,
  NonRetriableError,
  parseJsonObject,
  requestWithRetry,
} from "./http.ts";

/** Score of a candidate whose names match but whose results may be two people's. */
const DOUBT_SCORE = 0.7;

export interface FrenchPassContext {
  apiUrl: string;
  token: string;
  /** The Cloudflare Access service-token headers, empty when none is configured. */
  accessHeaders: Record<string, string>;
  /** True when the Worker sits behind Access, so a refusal is explained. */
  accessProtected: boolean;
  http: HttpRetryOptions;
  /** Aliases stored before this pass: two of them are never merged for a new name form. */
  settledAliases: ReadonlySet<string>;
}

export interface FrenchPassResult {
  merged: number;
  candidates: number;
  skipped: number;
  rowsWritten: number;
  deferred: boolean;
}

function postJson<T>(
  ctx: FrenchPassContext,
  path: string,
  body: unknown,
  label: string,
  validate: (parsed: Record<string, unknown>) => T,
): Promise<T> {
  return requestWithRetry(
    new URL(path, ctx.apiUrl).href,
    {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${ctx.token}`,
        "content-type": "application/json",
        accept: "application/json",
        ...ctx.accessHeaders,
      },
      body: JSON.stringify(body),
    },
    async (res) => {
      if (!res.ok) throw new NonRetriableError(`${label} POST failed: HTTP ${res.status}`);
      return validate(parseJsonObject(await res.text(), `${label} POST response`));
    },
    { ...ctx.http, accessProtected: ctx.accessProtected },
  );
}

function validateMerges(parsed: Record<string, unknown>): MergesResponse {
  const bad = () => new NonRetriableError("Merge POST response: malformed results");
  if (!Array.isArray(parsed.results) || typeof parsed.rowsWritten !== "number") throw bad();
  for (const item of parsed.results) {
    if (typeof item !== "object" || item === null) throw bad();
    const result = item as Record<string, unknown>;
    if (typeof result.aliasA !== "string" || typeof result.aliasB !== "string") throw bad();
    if (result.status === "merged") {
      if (typeof result.keptDiverId !== "string" || typeof result.discardedDiverId !== "string") {
        throw bad();
      }
    } else if (result.status !== "skipped" || typeof result.reason !== "string") {
      throw bad();
    }
  }
  return parsed as unknown as MergesResponse;
}

function validateCandidates(parsed: Record<string, unknown>): CandidatesResponse {
  if (typeof parsed.inserted !== "number" || typeof parsed.rowsWritten !== "number") {
    throw new NonRetriableError(
      "Candidate POST response: missing numeric inserted or rowsWritten field",
    );
  }
  return parsed as unknown as CandidatesResponse;
}

/**
 * The French-name pass of the reconcile step: same-key merges, then merges of a new name form into
 * the record it belongs to (a doubtful one becomes a candidate), then near candidates.
 */
export async function runFrenchPass(
  state: IngestStateResponse,
  ctx: FrenchPassContext,
): Promise<FrenchPassResult | null> {
  if (!Array.isArray(state.divers) || !Array.isArray(state.candidatePairs)) return null;
  const startedAt = performance.now();
  const plan = planFrenchMerges(state.observations, state.candidatePairs);
  const result: FrenchPassResult = {
    merged: 0,
    candidates: 0,
    skipped: plan.skipped,
    rowsWritten: 0,
    deferred: false,
  };
  const keptOf = new Map<string, string>();

  const merge = async (pairs: AliasPair[]): Promise<CandidatePairInput[]> => {
    const doubtful: CandidatePairInput[] = [];
    for (let start = 0; start < pairs.length; start += MERGE_PAIR_CEILING) {
      const request: MergesRequestBody = { pairs: pairs.slice(start, start + MERGE_PAIR_CEILING) };
      const response = await postJson(ctx, "/api/ingest/merges", request, "Merge", validateMerges);
      result.rowsWritten += response.rowsWritten;
      for (const item of response.results) {
        if (item.status === "merged") {
          result.merged += 1;
          keptOf.set(item.discardedDiverId, item.keptDiverId);
        } else {
          result.skipped += 1;
          if (item.reason === "doubt") {
            doubtful.push({ aliasA: item.aliasA, aliasB: item.aliasB, score: DOUBT_SCORE });
          }
        }
      }
    }
    return doubtful;
  };

  try {
    await merge(plan.pairs);
    const doubtful = await merge(
      planNameVariantPairs({
        observations: state.observations,
        candidatePairs: state.candidatePairs,
        settledAliases: ctx.settledAliases,
        keptOf,
      }),
    );

    const near = [
      ...doubtful,
      ...frenchNearCandidates({
        observations: state.observations,
        divers: state.divers,
        candidatePairs: [...state.candidatePairs, ...doubtful],
        keptOf,
      }),
    ];
    for (let start = 0; start < near.length; start += CANDIDATE_PAIR_CEILING) {
      const request: CandidatesRequestBody = {
        candidates: near.slice(start, start + CANDIDATE_PAIR_CEILING),
        rule: "french-near",
      };
      const response = await postJson(
        ctx,
        "/api/ingest/candidates",
        request,
        "Candidate",
        validateCandidates,
      );
      result.candidates += response.inserted;
      result.rowsWritten += response.rowsWritten;
    }
  } catch (err) {
    if (!(err instanceof IngestDailyBudgetError)) throw err;
    result.deferred = true;
  }

  console.log(
    JSON.stringify({
      kind: "french-names",
      ...(result.deferred ? { status: "deferred" } : {}),
      merged: result.merged,
      candidates: result.candidates,
      skipped: result.skipped,
      rowsWritten: result.rowsWritten,
      elapsedSeconds: Math.round(performance.now() - startedAt) / 1000,
    }),
  );
  return result;
}
