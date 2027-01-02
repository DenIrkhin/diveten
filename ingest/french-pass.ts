import { CANDIDATE_PAIR_CEILING, MERGE_PAIR_CEILING } from "../src/ingest/budget.ts";
import type {
  AliasPair,
  CandidatePairInput,
  CandidatesRequestBody,
  CandidatesResponse,
  IngestStateResponse,
  MatchedRequestBody,
  MatchedResponse,
  MergesRequestBody,
  MergesResponse,
} from "../src/ingest/types.ts";
import { HELD_SCORE } from "../src/ingest/types.ts";
import { frenchNearCandidates, planFrenchMerges } from "../src/match/french.ts";
import { planNameVariantPairs } from "../src/match/same-athlete.ts";
import {
  type HttpRetryOptions,
  IngestDailyBudgetError,
  NonRetriableError,
  parseJsonObject,
  requestWithRetry,
  wroteNothing,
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
  /** Plan new name forms between stored records too, not only for aliases no pass has matched. */
  mergeExistingNames?: boolean;
}

export interface FrenchPassResult {
  merged: number;
  candidates: number;
  skipped: number;
  rowsWritten: number;
  deferred: boolean;
  /** The write the Worker refused before saving anything: the pass stopped at it. */
  refusal?: Error;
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
    { ...ctx.http, accessProtected: ctx.accessProtected, reportRefusal: true },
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

function validateMatched(parsed: Record<string, unknown>): MatchedResponse {
  if (typeof parsed.matched !== "number" || typeof parsed.rowsWritten !== "number") {
    throw new NonRetriableError(
      "Matched POST response: missing numeric matched or rowsWritten field",
    );
  }
  return parsed as unknown as MatchedResponse;
}

/**
 * The French-name pass of the reconcile step: same-key merges, then merges of a new name form into
 * the record it belongs to (a doubtful one becomes a candidate), then near candidates. Last it
 * marks the new aliases matched, so a pass that stopped early matches them again. A Worker that
 * merges nothing (`state.autoMerge` false) refuses each pair it would have merged as held, which
 * becomes a candidate too.
 */
export async function runFrenchPass(
  state: IngestStateResponse,
  ctx: FrenchPassContext,
): Promise<FrenchPassResult | null> {
  if (!Array.isArray(state.divers) || !Array.isArray(state.candidatePairs)) return null;
  const startedAt = performance.now();
  const listOnly = state.autoMerge === false;
  // With merging off, a pair waiting because the import would have merged it is still two records:
  // it does not block its name's group, so the Worker judges a later record of that name too.
  const plan = planFrenchMerges(
    state.observations,
    listOnly ? state.candidatePairs.filter((pair) => !pair.held) : state.candidatePairs,
  );
  const listed = new Set(state.candidatePairs.map((pair) => `${pair.aliasA} ${pair.aliasB}`));
  const unlisted = (pair: AliasPair) => !listed.has(`${pair.aliasA} ${pair.aliasB}`);
  const tree = plan.pairs.filter(unlisted);
  const result: FrenchPassResult = {
    merged: 0,
    candidates: 0,
    skipped: plan.skipped + plan.pairs.length - tree.length,
    rowsWritten: 0,
    deferred: false,
  };
  const keptOf = new Map<string, string>();
  const unmatched = state.unmatchedAliases ?? [];
  // A pair that lost a race is matched again by the next pass.
  const raced = new Set<string>();

  /** Merges the pairs; returns those the Worker left for the owner, as candidates. */
  const merge = async (pairs: AliasPair[]): Promise<CandidatePairInput[]> => {
    const left: CandidatePairInput[] = [];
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
          if (item.reason === "doubt" || item.reason === "held") {
            const score = item.reason === "held" ? HELD_SCORE : DOUBT_SCORE;
            left.push({ aliasA: item.aliasA, aliasB: item.aliasB, score });
          } else if (item.reason === "changed") {
            raced.add(item.aliasA).add(item.aliasB);
          }
        }
      }
    }
    return left;
  };

  try {
    // With merging off, the Worker also judges the pairs the tree does not need: one listed without
    // being judged would block its group as a doubtful one does.
    const left = await merge(listOnly ? [...tree, ...plan.spare.filter(unlisted)] : tree);
    // A group a decision holds back is listed unasked. The next rule lists no two divers twice.
    if (listOnly) {
      for (const pair of plan.blocked) left.push({ ...pair, score: DOUBT_SCORE });
    }
    const variants = planNameVariantPairs({
      observations: state.observations,
      candidatePairs: listOnly ? [...state.candidatePairs, ...left] : state.candidatePairs,
      newAliases: ctx.mergeExistingNames ? null : new Set(unmatched),
      keptOf,
    });
    const doubtful = [
      ...left,
      ...(await merge(variants.pairs)),
      ...variants.ambiguous.map((pair) => ({ ...pair, score: DOUBT_SCORE })),
    ];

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

    const observed = new Set(state.observations.map((observation) => observation.aliasId));
    const aliasIds = unmatched.filter((id) => observed.has(id) && !raced.has(id));
    if (aliasIds.length > 0) {
      const request: MatchedRequestBody = { aliasIds };
      const response = await postJson(
        ctx,
        "/api/ingest/matched",
        request,
        "Matched",
        validateMatched,
      );
      result.rowsWritten += response.rowsWritten;
    }
  } catch (err) {
    if (err instanceof IngestDailyBudgetError) result.deferred = true;
    else if (err instanceof Error && wroteNothing(err)) result.refusal = err;
    else throw err;
  }

  console.log(
    JSON.stringify({
      kind: "french-names",
      ...(result.deferred ? { status: "deferred" } : {}),
      ...(result.refusal ? { status: "failed" } : {}),
      merged: result.merged,
      candidates: result.candidates,
      skipped: result.skipped,
      rowsWritten: result.rowsWritten,
      elapsedSeconds: Math.round(performance.now() - startedAt) / 1000,
    }),
  );
  return result;
}
