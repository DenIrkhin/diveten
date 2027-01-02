import { type CompiledQuery, type Kysely, type RawBuilder, sql } from "kysely";
import { resultsSexSql } from "../src/domain/results-sex.ts";
import type { Sex } from "../src/domain/types.ts";
import type { AliasPair, MergePairResult } from "../src/ingest/types.ts";
import { pickKeptDiver, sameFrenchName } from "../src/match/french.ts";
import { normalizeName } from "../src/match/names.ts";
import {
  type AthleteEntry,
  athleteDoubt,
  athleteNameRelation,
  cleanName,
  pickAthleteName,
} from "../src/match/same-athlete.ts";
import {
  buildSexRefreshQuery,
  type Database,
  executeBatch,
  resultsChanged,
  sumRowsWritten,
  toD1PreparedStatement,
} from "./db.ts";

/** One diver merge, from a candidate or picked by hand on the Divers page. */
export interface DiverMerge {
  resolutionKey: string;
  /** NULL in the undo snapshot when the merge was picked by hand. */
  candidateId: string | null;
  mergedAt: string;
  keepDiverId: string;
  discardDiverId: string;
  /** Gates the snapshot insert; null when its join on both divers is the whole claim. */
  claim: RawBuilder<unknown> | null;
}

/**
 * Statements 1b-10 of a diver merge, shared by the candidate and the hand merge. The snapshot
 * insert runs only when `claim` holds and both divers exist; every later write runs only while
 * the snapshot row with this resolution key exists, so a merge that lost a race writes nothing.
 */
export function buildDiverMergeStatements(
  db: Kysely<Database>,
  merge: DiverMerge,
): CompiledQuery[] {
  const { resolutionKey: resKey, candidateId, mergedAt, keepDiverId, discardDiverId } = merge;
  const held = sql`EXISTS (SELECT 1 FROM diver_merge_undo WHERE resolution_key = ${resKey})`;
  const claim = merge.claim ?? sql`1`;
  return [
    // 1b. Keep what this merge removes, so /admin can undo it (written before anything moves)
    sql`INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
         discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
       SELECT ${candidateId}, ${resKey}, ${mergedAt}, k.id, d.id, d.display_name, d.sex, d.hidden,
              k.sex, k.hidden,
              (SELECT json_group_array(id) FROM diver_alias WHERE diver_id = d.id),
              (SELECT json_group_array(discarded_id) FROM diver_merge WHERE kept_id = d.id)
       FROM diver k JOIN diver d ON d.id = ${discardDiverId}
       WHERE k.id = ${keepDiverId}
         AND ${claim}`.compile(db),

    // 2. Auto-close other open candidates that point between aliases of keepDiverId and discardDiverId
    sql`UPDATE merge_candidate
       SET status = 'merged', resolution_key = ${resKey}
       WHERE status = 'open'
         AND ${held}
         AND (
           ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${keepDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${discardDiverId})
           OR ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${discardDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${keepDiverId})
         )`.compile(db),

    // 3. Move aliases from discard to keep
    sql`UPDATE diver_alias
       SET diver_id = ${keepDiverId}
       WHERE diver_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 4. Move entry_diver links from discard to keep
    sql`UPDATE entry_diver
       SET diver_id = ${keepDiverId}
       WHERE diver_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 5. Update keep diver: OR hidden flags
    sql`UPDATE diver
       SET hidden = CASE WHEN (SELECT count(*) FROM diver WHERE id IN (${keepDiverId}, ${discardDiverId}) AND hidden = 1) > 0 THEN 1 ELSE 0 END
       WHERE id = ${keepDiverId}
         AND ${held}`.compile(db),

    // 6. Refresh sex of keep diver from preserved evidence
    buildSexRefreshQuery(db, sql`SELECT id FROM diver WHERE id = ${keepDiverId} AND ${held}`),

    // 7. Earlier merges into the discarded diver now point at the kept one
    sql`UPDATE diver_merge
       SET kept_id = ${keepDiverId}
       WHERE kept_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 8. Record the discarded id, so follows and old links reach the kept diver
    sql`INSERT INTO diver_merge (discarded_id, kept_id)
       SELECT ${discardDiverId}, ${keepDiverId}
       WHERE ${held}
       ON CONFLICT (discarded_id) DO UPDATE SET kept_id = excluded.kept_id`.compile(db),

    // 9. Delete discard diver identity
    sql`DELETE FROM diver
       WHERE id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 10. The diver index and the Meets list's result checks are stale; the log names both divers
    ...resultsChanged(db, { divers: [keepDiverId, discardDiverId] }, { alsoVersion: true }),
  ];
}

/** True when the two divers have entries in one event: two people in one start list. */
export function diversShareEventSql(
  a: string | RawBuilder<unknown>,
  b: string | RawBuilder<unknown>,
): RawBuilder<unknown> {
  return sql`EXISTS (SELECT 1 FROM entry_diver ea
       JOIN entry xa ON xa.id = ea.entry_id
       JOIN entry xb ON xb.event_id = xa.event_id
       JOIN entry_diver eb ON eb.entry_id = xb.id
       WHERE ea.diver_id = ${a} AND eb.diver_id = ${b})`;
}

/** True when a merge candidate of any status joins an alias of one diver to an alias of the other. */
export function candidateBetweenSql(
  a: string | RawBuilder<unknown>,
  b: string | RawBuilder<unknown>,
): RawBuilder<unknown> {
  return sql`(EXISTS (SELECT 1 FROM diver_alias pa JOIN merge_candidate mc ON mc.alias_a = pa.id
         JOIN diver_alias pb ON pb.id = mc.alias_b WHERE pa.diver_id = ${a} AND pb.diver_id = ${b})
     OR EXISTS (SELECT 1 FROM diver_alias pa JOIN merge_candidate mc ON mc.alias_a = pa.id
         JOIN diver_alias pb ON pb.id = mc.alias_b WHERE pa.diver_id = ${b} AND pb.diver_id = ${a}))`;
}

interface EntryRow extends AthleteEntry {
  diverId: string;
  province: string;
}

interface AliasRow {
  alias_id: string;
  raw_name: string;
  normalized: string;
  diver_id: string;
  sex: string;
  display_name: string;
  last_date: string | null;
  province: string;
}

function skippedPair(
  pair: AliasPair,
  reason: Extract<MergePairResult, { status: "skipped" }>["reason"],
) {
  return { result: { ...pair, status: "skipped", reason } as MergePairResult, rowsWritten: 0 };
}

/** Stored names that use `name`'s family name as a family name, plus those using its given name. */
async function orderVotes(d1: D1Database, name: string): Promise<number> {
  const [family, given] = normalizeName(cleanName(name)).split(", ");
  if (given === undefined) return 0;
  const row = await d1
    .prepare(
      `SELECT (SELECT COUNT(*) FROM diver_alias WHERE normalized >= ?1 || ', ' AND normalized < ?1 || ',!')
         + (SELECT COUNT(*) FROM diver_alias WHERE normalized LIKE '%, ' || ?2) AS votes`,
    )
    .bind(family, given)
    .first<{ votes: number }>();
  return row?.votes ?? 0;
}

/**
 * Merges the divers of two aliases whose names are one name and whose results fit one person,
 * recorded like an /admin merge. Without `autoMerge` nothing is written: a pair that no other rule
 * refuses is refused as doubtful, so the pass lists it in Duplicates for the owner.
 */
export async function mergeSameNamePair(
  d1: D1Database,
  db: Kysely<Database>,
  pair: AliasPair,
  autoMerge: boolean,
): Promise<{ result: MergePairResult; rowsWritten: number }> {
  const { aliasA, aliasB } = pair;
  const rows = await d1
    .prepare(
      `SELECT da.id AS alias_id, da.raw_name, da.normalized, da.province, d.id AS diver_id, ${resultsSexSql("d")} AS sex, d.display_name,
         (SELECT MAX(COALESCE(m.end_date, m.start_date)) FROM entry_diver ed
            JOIN entry e ON e.id = ed.entry_id JOIN event ev ON ev.id = e.event_id
            JOIN meet m ON m.id = ev.meet_id WHERE ed.diver_id = d.id) AS last_date
       FROM diver_alias da JOIN diver d ON d.id = da.diver_id
       WHERE da.id IN (?1, ?2)`,
    )
    .bind(aliasA, aliasB)
    .all<AliasRow>();
  const a = rows.results.find((row) => row.alias_id === aliasA);
  const b = rows.results.find((row) => row.alias_id === aliasB);
  if (!a || !b) return skippedPair(pair, "missing");
  if (a.diver_id === b.diver_id) return skippedPair(pair, "same_diver");
  // Same-named divers of two provinces are two people; only the owner joins them, in /admin.
  if (a.province !== b.province) return skippedPair(pair, "doubt");
  const relation = sameFrenchName(a.normalized, b.normalized)
    ? "same"
    : athleteNameRelation(a.raw_name, b.raw_name);
  if (relation === null) return skippedPair(pair, "names_differ");
  if ((a.sex === "F" && b.sex === "M") || (a.sex === "M" && b.sex === "F")) {
    return skippedPair(pair, "sex");
  }

  const state = await toD1PreparedStatement(
    d1,
    sql`SELECT ${diversShareEventSql(a.diver_id, b.diver_id)} AS same_event,
        ${candidateBetweenSql(a.diver_id, b.diver_id)} AS decided`.compile(db),
  ).first<{ same_event: number; decided: number }>();
  if (state?.same_event) return skippedPair(pair, "same_event");
  if (state?.decided) return skippedPair(pair, "decided");
  if (!autoMerge) return skippedPair(pair, "doubt");

  const entries = await d1
    .prepare(
      `SELECT ed.diver_id AS diverId, ev.id AS eventId, m.id AS meetId, m.province,
         CAST(substr(COALESCE(m.start_date, m.end_date), 1, 4) AS INTEGER) AS year,
         e.group_name AS "group", ed.raw_name AS rawName, c.id AS clubId, c.name AS clubName
       FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id
         JOIN event ev ON ev.id = e.event_id JOIN meet m ON m.id = ev.meet_id
         LEFT JOIN club c ON c.id = e.club_id
       WHERE ed.diver_id IN (?1, ?2)`,
    )
    .bind(a.diver_id, b.diver_id)
    .all<EntryRow>();
  const athlete = (row: AliasRow) => ({
    sex: row.sex as Sex,
    entries: entries.results.filter((entry) => entry.diverId === row.diver_id),
  });
  const athleteA = athlete(a);
  const athleteB = athlete(b);
  // One province's results never join a diver known only from others without the owner.
  const provincesA = new Set(athleteA.entries.map((entry) => entry.province));
  const apart =
    provincesA.size > 0 &&
    athleteB.entries.length > 0 &&
    !athleteB.entries.some((entry) => provincesA.has(entry.province));
  if (apart || athleteDoubt(relation, athleteA, athleteB) !== null) {
    return skippedPair(pair, "doubt");
  }

  // The names shown can relate differently from the two aliases, after an earlier merge.
  const shown = athleteNameRelation(a.display_name, b.display_name) ?? relation;
  const named = async (row: AliasRow, count: number) => ({
    id: row.diver_id,
    displayName: row.display_name,
    entries: count,
    lastDate: row.last_date,
    orderVotes: shown === "reversed" ? await orderVotes(d1, row.display_name) : 0,
  });
  const namedA = await named(a, athleteA.entries.length);
  const namedB = await named(b, athleteB.entries.length);
  const { keep, discard } =
    shown === "same" ? pickKeptDiver(namedA, namedB) : pickAthleteName(shown, namedA, namedB);
  const candidateId = crypto.randomUUID();
  const resKey = crypto.randomUUID();
  const queries = [
    sql`INSERT INTO merge_candidate (id, alias_a, alias_b, score, status, resolution_key)
       SELECT ${candidateId}, ${aliasA}, ${aliasB}, 1, 'merged', ${resKey}
       WHERE (SELECT diver_id FROM diver_alias WHERE id = ${aliasA}) = ${a.diver_id}
         AND (SELECT diver_id FROM diver_alias WHERE id = ${aliasB}) = ${b.diver_id}
         AND NOT ${diversShareEventSql(a.diver_id, b.diver_id)}
         AND NOT ${candidateBetweenSql(a.diver_id, b.diver_id)}
       ON CONFLICT (alias_a, alias_b) DO NOTHING`.compile(db),
    ...buildDiverMergeStatements(db, {
      resolutionKey: resKey,
      candidateId,
      mergedAt: new Date().toISOString(),
      keepDiverId: keep.id,
      discardDiverId: discard.id,
      claim: sql`(SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`,
    }),
  ];
  let rowsWritten: number;
  try {
    rowsWritten = sumRowsWritten(await executeBatch(d1, queries));
  } catch {
    console.error("Same-name merge failed");
    return skippedPair(pair, "changed");
  }
  const undo = await toD1PreparedStatement(
    d1,
    sql`SELECT id FROM diver_merge_undo WHERE resolution_key = ${resKey}`.compile(db),
  ).first<{ id: number }>();
  if (!undo) return { result: { ...pair, status: "skipped", reason: "changed" }, rowsWritten };
  return {
    result: { ...pair, status: "merged", keptDiverId: keep.id, discardedDiverId: discard.id },
    rowsWritten,
  };
}
