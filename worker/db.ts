import {
  type CompiledQuery,
  type Generated,
  isExpression,
  Kysely,
  type RawBuilder,
  sql,
} from "kysely";
import { D1Dialect } from "kysely-d1";
import type { Province } from "../src/domain/province.ts";

export interface SourceFileTable {
  id: string;
  url: string;
  sha256: string;
  fetched_at: string;
  kind: "iss_booklet" | "rezman_html" | "iss_live";
  parser_version: string;
  status: "ingested";
  raw_key: string;
  problems: string;
}

export interface MeetTable {
  id: string;
  slug: string;
  name: string;
  city: string | null;
  venue: string | null;
  start_date: string | null;
  end_date: string | null;
  level: string | null;
  source_file_id: string;
  published: Generated<number>; // 0 | 1
  results_fingerprint: Generated<string | null>;
  edited: Generated<number>; // 0 | 1: set by an /admin edit
  dates_from_print: Generated<number>; // 0 | 1: the dates are the results pages' print stamps
  province: Generated<Province>; // where the meet is held; 'QC' for national and international ones
  kept_public: Generated<number>; // 0 | 1: published before provinces; always in the default view
}

export interface MeetSourceTable {
  meet_id: string;
  source_file_id: string;
}

export interface EventTable {
  id: string;
  meet_id: string;
  source_ordinal: number;
  source_line: number;
  title: string;
  sex: "F" | "M" | "X" | null;
  age_group: string;
  apparatus:
    | "1m"
    | "3m"
    | "platform"
    | "synchro_3m"
    | "synchro_10m"
    | "team"
    | "handstand"
    | "high_diving"
    | "rip"
    | null;
  round: "prelim" | "semi" | "final" | "repechage" | null;
  judges: number | null;
}

export interface ClubTable {
  id: string;
  code: string;
  name: string;
  province: Generated<Province>; // the club's home
}

export interface ClubAliasTable {
  club_id: string;
  raw_code: string;
  normalized: string;
  province: Generated<Province>; // unique with `normalized`
}

export interface DiverTable {
  id: string;
  display_name: string;
  sex: "F" | "M" | "X";
  hidden: number; // 0 | 1
  hidden_by_reread: Generated<number>; // 0 | 1: hidden by a re-read, waiting on /admin/status
  province: Generated<Province>; // the home of their club
}

export interface DiverAliasTable {
  id: string;
  diver_id: string;
  raw_name: string;
  normalized: string;
  unmatched: Generated<number>; // 0 | 1: stored and not yet matched by the ingest pass
  province: Generated<Province>; // namesakes of one province may share `normalized`
}

export interface EntryTable {
  id: string;
  event_id: string;
  source_ordinal: number;
  source_line: number;
  group_name: string;
  club_id: string | null;
  raw_club: string | null;
  rank: number | null;
  carried_total: number | null;
  total: number;
  status: "ranked" | "exhibition" | "visitor";
}

export interface EntryDiverTable {
  entry_id: string;
  position: number; // 0-based; 0 or 1 for a synchro pair, up to 3 for a team
  diver_id: string;
  alias_id: string;
  raw_name: string;
}

export interface DiveTable {
  entry_id: string;
  round_no: number;
  code: string;
  height: string | null;
  /** JSON array of the entry_diver positions who did a team dive; null when every diver did. */
  diver_positions: string | null;
  dd: number;
  scores: string; // JSON text
  penalty: number | null;
  points: number;
  running_total: number;
  rank_after: number | null;
  performed: number; // 0 | 1
  check_status: "ok" | "failed" | "skipped";
}

export interface MergeCandidateTable {
  id: string;
  alias_a: string;
  alias_b: string;
  score: number;
  status: "open" | "merged" | "rejected";
  resolution_key: string | null;
}

export type IngestLogKind =
  | "start"
  | "state"
  | "raw_get"
  | "raw_put"
  | "booklet"
  | "candidates"
  | "calendar"
  | "other";

export interface IngestLogTable {
  id: Generated<number>;
  at: string;
  kind: IngestLogKind;
  status: number;
  outcome: string | null;
  rows_written: number;
  ref: string | null;
}

export interface Database {
  source_file: SourceFileTable;
  meet: MeetTable;
  meet_source: MeetSourceTable;
  event: EventTable;
  club: ClubTable;
  club_alias: ClubAliasTable;
  diver: DiverTable;
  diver_alias: DiverAliasTable;
  entry: EntryTable;
  entry_diver: EntryDiverTable;
  dive: DiveTable;
  merge_candidate: MergeCandidateTable;
  ingest_log: IngestLogTable;
}

/**
 * Adapter for Cloudflare D1: raw prepare/bind belongs only here;
 * application reads and writes execute through Kysely.
 */
export function createDb(d1: D1Database): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new D1Dialect({ database: d1 }),
  });
}

export function toD1PreparedStatement(d1: D1Database, query: CompiledQuery): D1PreparedStatement {
  return d1.prepare(query.sql).bind(...query.parameters);
}

export async function executeBatch(d1: D1Database, queries: CompiledQuery[]): Promise<D1Result[]> {
  if (queries.length === 0) return [];
  const stmts = queries.map((q) => toD1PreparedStatement(d1, q));
  return await d1.batch(stmts);
}

/** D1 `meta.rows_written` summed over a batch's statement results. */
export function sumRowsWritten(results: D1Result[]): number {
  let total = 0;
  for (const result of results) total += result.meta.rows_written ?? 0;
  return total;
}

/**
 * SQL for the sex of diver row `alias` as their results say it: F, M, or X for both; the stored
 * value when no result names one. The stored value can lag behind the results: the province split
 * (migration 0023) gave both records of a split the old record's.
 */
export function resultsSexSql(alias: string): string {
  return `COALESCE((
    SELECT CASE count(DISTINCT ev.sex) WHEN 1 THEN max(ev.sex) WHEN 2 THEN 'X' END
    FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id JOIN event ev ON ev.id = e.event_id
    WHERE ed.diver_id = ${alias}.id AND ev.sex IN ('F', 'M')
  ), ${alias}.sex)`;
}

export function buildSexRefreshQuery(
  db: Kysely<Database>,
  targetDiverSelect: RawBuilder<unknown>,
): CompiledQuery {
  return sql`UPDATE diver
SET sex = (
  SELECT CASE
    WHEN count(DISTINCT ev.sex) = 1 AND max(ev.sex) = 'F' THEN 'F'
    WHEN count(DISTINCT ev.sex) = 1 AND max(ev.sex) = 'M' THEN 'M'
    ELSE 'X'
  END
  FROM entry_diver ed
  JOIN entry e ON e.id = ed.entry_id
  JOIN event ev ON ev.id = e.event_id
  WHERE ed.diver_id = diver.id AND ev.sex IN ('F', 'M')
)
WHERE diver.id IN (${targetDiverSelect})`.compile(db);
}

/**
 * Bumps the data version that derived data in R2 (the diver index) is checked against. Goes last
 * in the same batch as every write that can change what `/athletes/index.json` lists.
 */
export function bumpDataVersion(db: Kysely<Database>): CompiledQuery {
  return sql`UPDATE data_version SET version = version + 1 WHERE id = 1`.compile(db);
}

/**
 * The statements that publish (`value` 1) or unpublish (`value` 0) the meets with the given slugs,
 * in this order: the slugs that match no meet (one `value` column), the update of the meets that
 * are in the other state (its `meta.changes` is the count), and the data version bump. The bulk
 * publish route in /admin and the nightly's publish step both send these in one `executeBatch`.
 */
export function publishManyStatements(
  db: Kysely<Database>,
  slugs: string[],
  value: 0 | 1,
): CompiledQuery[] {
  const list = JSON.stringify(slugs);
  return [
    sql`SELECT value FROM json_each(${list})
          WHERE value NOT IN (SELECT slug FROM meet) ORDER BY key`.compile(db),
    sql`UPDATE meet SET published = ${value}
          WHERE published <> ${value} AND slug IN (SELECT value FROM json_each(${list}))`.compile(
      db,
    ),
    bumpDataVersion(db),
  ];
}

/**
 * Records (`published` false) or lifts (true) the owner's unpublish of the meets with the given
 * slugs: one `data_fix_log` row per meet, `fix` 'owner' and `kind` 'hide'. The nightly's publish
 * step leaves a marked meet, and a second copy of it, unpublished. The /admin publish routes send
 * it; the publish step never does.
 */
export function ownerHideStatement(
  db: Kysely<Database>,
  slugs: string[],
  published: boolean,
): CompiledQuery {
  const meets = sql`SELECT id FROM meet WHERE slug IN (SELECT value FROM json_each(${JSON.stringify(slugs)}))`;
  return (
    published
      ? sql`DELETE FROM data_fix_log WHERE fix = 'owner' AND kind = 'hide' AND id IN (${meets})`
      : sql`INSERT OR IGNORE INTO data_fix_log (fix, kind, id, old, new)
            SELECT 'owner', 'hide', id, 1, 0 FROM (${meets})`
  ).compile(db);
}

/** The ids a results write touched, as stored in `results_change.touched`. */
export interface ResultsTouched {
  meets?: string[];
  divers?: string[];
  clubs?: string[];
  candidates?: string[];
}

/**
 * The last two statements of every D1 batch that can change the admin Meets list's result checks
 * (a result row, a diver's name, a club id or a merge candidate): the bump of `results_version`
 * (and of `version` when `alsoVersion`, for the writes that also change a public stored copy), then
 * one `results_change` row with the version the bump reached and `touched`. Both run only when
 * `onlyIf` holds, so a row is written exactly when the bump is. A D1 batch runs in order in one
 * transaction, so the insert reads the bumped value.
 *
 * The rule that keeps the partial rebuild exact: a write lists the ids that hold its rows
 * afterwards (both divers of a merge, the club a club merge keeps, both meets of a meet merge), and
 * the Meets list resolves them to meets on current data. `touched` is an object bound as one JSON
 * parameter, or a SQL expression that yields that JSON inside the batch.
 */
export function resultsChanged(
  db: Kysely<Database>,
  touched: ResultsTouched | RawBuilder<unknown>,
  options: { alsoVersion: boolean; onlyIf?: RawBuilder<unknown> },
): [CompiledQuery, CompiledQuery] {
  const condition = options.onlyIf ?? sql`1`;
  const value = isExpression(touched) ? touched : sql`${JSON.stringify(touched)}`;
  const bump = options.alsoVersion
    ? sql`UPDATE data_version SET version = version + 1, results_version = results_version + 1
         WHERE id = 1 AND (${condition})`
    : sql`UPDATE data_version SET results_version = results_version + 1
         WHERE id = 1 AND (${condition})`;
  return [
    bump.compile(db),
    sql`INSERT INTO results_change (version, touched)
       SELECT results_version, ${value} FROM data_version WHERE id = 1 AND (${condition})`.compile(
      db,
    ),
  ];
}
