import {
  DEFAULT_PROVINCE,
  type Province,
  type Provinces,
  PUBLIC_PROVINCES,
} from "../../src/domain/province.ts";
import { normalizeName } from "../../src/match/names.ts";
import type { EntryTable, EventTable } from "../db.ts";
import { type ClubStats, type ClubStatsRow, clubStats, type FinalRow } from "./club-stats.ts";
import { applyMerges } from "./follow.ts";
import { type RankingList, type RankingSourceRow, rankingLists, topOfEach } from "./rankings.ts";
import { seasonBounds } from "./season.ts";
import { SHORTENED, SHOWN_NAME } from "./shown-name.ts";

// Every read of results takes the provinces the request may see, Quebec alone unless it says so.

/**
 * A published meet of the provinces a query reads; `within` fills them in. The default view also
 * reads the meets that were public before provinces existed (`meet.kept_public`, migration 0020).
 */
const PUBLISHED = "m.published = 1 AND (m.province IN (__PROVINCES__) OR __KEPT__)";

/** `sql` reading these provinces. They are from a closed list of codes, so safe inline. */
function within(sql: string, provinces: Provinces): string {
  return sql
    .replaceAll("__PROVINCES__", provinces.map((p) => `'${p}'`).join(", "))
    .replaceAll("__KEPT__", provinces.includes(DEFAULT_PROVINCE) ? "m.kept_public = 1" : "0");
}

/** What sets a stored copy's key apart from Quebec's; empty for Quebec alone. */
function keySuffix(provinces: Provinces): string {
  const key = provinces.join("-");
  return key === DEFAULT_PROVINCE ? "" : `.${key}`;
}

const NOT_HIDDEN =
  "NOT EXISTS (SELECT 1 FROM entry_diver hx JOIN diver hd ON hd.id = hx.diver_id WHERE hx.entry_id = en.id AND hd.hidden = 1)";

// A result's `event_dives`: the most dives any entry of its event has. A dive's round number counts
// the entry's dives from 1. The first form reads the event's other entries; the second is for a
// query whose rows are already every visible entry of each event it selects.
const EVENT_DIVES_SQL = `(SELECT MAX((SELECT MAX(xd.round_no) FROM dive xd WHERE xd.entry_id = x.id))
               FROM entry x WHERE x.event_id = e.id)`;
const SELECTED_EVENT_DIVES_SQL =
  "MAX((SELECT MAX(xd.round_no) FROM dive xd WHERE xd.entry_id = en.id)) OVER (PARTITION BY e.id)";

/** Divers search and the diver index can find: not hidden, with a visible entry in a published meet. */
const VISIBLE_DIVER = `d.hidden = 0
  AND EXISTS (SELECT 1 FROM entry_diver px JOIN entry en ON en.id = px.entry_id
              JOIN event e ON e.id = en.event_id JOIN meet m ON m.id = e.meet_id
              WHERE px.diver_id = d.id AND ${PUBLISHED} AND ${NOT_HIDDEN})`;

/**
 * The club code of diver `d`'s newest visible result outside team events that names a club, in
 * the order the diver page lists results (`listDiverResults`); NULL when none does. A team's
 * name is not a club.
 */
const DIVER_CLUB = `(SELECT COALESCE(c.code, en.raw_club)
   FROM entry_diver cx
   JOIN entry en ON en.id = cx.entry_id
   JOIN event e ON e.id = en.event_id
   JOIN meet m ON m.id = e.meet_id
   LEFT JOIN club c ON c.id = en.club_id
   WHERE cx.diver_id = d.id AND ${PUBLISHED} AND ${NOT_HIDDEN}
     AND e.apparatus IS NOT 'team' AND COALESCE(c.code, en.raw_club) IS NOT NULL
   ORDER BY date(m.start_date) IS NULL, date(m.start_date) DESC, m.name, m.slug, e.source_ordinal, en.source_ordinal
   LIMIT 1)`;

export interface PublishedMeetRow {
  slug: string;
  name: string;
  venue: string | null;
  city: string | null;
  start_date: string | null;
  end_date: string | null;
  level: string | null;
  event_count: number;
  athlete_count: number;
}

export interface PublishedMeetDetail
  extends Omit<PublishedMeetRow, "event_count" | "athlete_count" | "level"> {
  id: string;
  source_url: string;
}

export interface EventRow {
  source_ordinal: number;
  title: string;
  sex: "F" | "M" | "X" | null;
  age_group: string;
  apparatus: EventTable["apparatus"];
  round: EventTable["round"];
  entry_count: number;
}

export interface EventDetail extends Omit<EventRow, "entry_count"> {
  id: string;
}

export interface EntryRow {
  id: string;
  source_ordinal: number;
  rank: number | null;
  total: number;
  carried_total: number | null;
  status: EntryTable["status"];
  club: string | null;
  club_id: string | null;
  /** 1 when the booklet printed this entry's dives; 0 for a row read from a standings page (parser 1.9.0). */
  has_dives: number;
}

export interface EntryDiverRow {
  entry_id: string;
  position: number;
  diver_id: string;
  display_name: string;
}

export interface DiveRow {
  round_no: number;
  code: string;
  height: string | null;
  /** JSON array of entry_diver positions who did a team dive; null when every diver did. */
  diver_positions: string | null;
  dd: number;
  scores: string;
  penalty: number | null;
  points: number;
  running_total: number;
  rank_after: number | null;
  performed: number;
}

export interface DiverSummaryRow {
  id: string;
  display_name: string;
}

export interface DiverSearchRow extends DiverSummaryRow {
  /** The club beside the name in search results and the diver index (`DIVER_CLUB`). */
  club: string | null;
}

export interface DiverIndexRow extends DiverSearchRow {
  /** Every normalized alias of the diver, as search matches them. */
  aliases: string[];
}

export interface DiverResultRow {
  slug: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  event_ordinal: number;
  title: string;
  sex: "F" | "M" | "X" | null;
  age_group: string;
  apparatus: EventTable["apparatus"];
  round: EventTable["round"];
  entry_ordinal: number;
  rank: number | null;
  total: number;
  status: EntryTable["status"];
  club: string | null;
  club_id: string | null;
  /** 1 when the booklet printed this entry's dives; 0 for a row read from a standings page (parser 1.9.0). */
  has_dives: number;
}

/** A diver's result with the province it is compared in: its meet's, or Quebec for a kept one. */
export type DiverResultsRow = DiverHistoryRow & { province: Province };

/** One result of one diver, with what its total is made of (`worker/app/personal-best.ts`). */
export interface DiverHistoryRow extends DiverResultRow {
  city: string | null;
  /** The age group printed on the entry's own line; "" when it prints none. */
  group_name: string;
  carried_total: number | null;
  /** JSON array of this entry's dives: `[round_no, running_total, points, height, code]` each. */
  dives: string;
  /** The most dives any entry of this result's event has. */
  event_dives: number | null;
}

export interface ClubRow {
  id: string;
  code: string;
  name: string;
  athlete_count: number;
  meet_count: number;
}

export interface ClubAthleteRow {
  id: string;
  display_name: string;
  latest_meet_slug: string;
  latest_meet_name: string;
  latest_meet_start_date: string | null;
  latest_meet_end_date: string | null;
}

export type ClubMeetRow = Omit<PublishedMeetRow, "event_count" | "athlete_count" | "level">;

const PUBLISHED_MEETS_SQL = `SELECT m.slug, m.name, m.venue, m.city, m.start_date, m.end_date, m.level,
              COUNT(DISTINCT e.id) AS event_count,
              COUNT(DISTINCT ed.diver_id) AS athlete_count
       FROM meet m
       LEFT JOIN event e ON e.meet_id = m.id
       LEFT JOIN entry en ON en.event_id = e.id AND ${NOT_HIDDEN}
       LEFT JOIN entry_diver ed ON ed.entry_id = en.id
       WHERE ${PUBLISHED}
       GROUP BY m.id
       ORDER BY date(m.start_date) IS NULL, date(m.start_date) DESC, m.name, m.slug`;

/**
 * The format a stored copy is tagged with: `encoding`, then a 32-bit FNV-1a hash of `sql` as 8 hex
 * digits. A change to the copy's SQL text, including any piece interpolated into it, changes the
 * tag, so the first read after that deploy rebuilds the copy the old code stored.
 */
export function formatTag(encoding: string, sql: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < sql.length; i++) {
    hash ^= sql.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${encoding}-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

// Raise only when the meets list's encoding (`MEETS_LIST.encode`) changes. A change to
// PUBLISHED_MEETS_SQL, or to any SQL piece it uses, changes MEETS_LIST_FORMAT by itself.
const MEETS_LIST_ENCODING = "1";

// The meets list's format: its encoding and the hash of its SQL (`formatTag`).
export const MEETS_LIST_FORMAT = formatTag(MEETS_LIST_ENCODING, PUBLISHED_MEETS_SQL);

// The stored meets list. Its custom metadata carries `version`, the data version it was built
// from, and `format`.
const MEETS_LIST: StoredCopy<PublishedMeetRow> = {
  key: "derived/meets-list.json",
  format: MEETS_LIST_FORMAT,
  query: PUBLISHED_MEETS_SQL,
  encode: (rows) => JSON.stringify(rows),
};

/**
 * Published meets with their event and athlete counts, newest first. Built once per data
 * version and stored in R2 (`storedForDataVersion`).
 */
export async function listPublishedMeets(
  db: D1Database,
  raw: R2Bucket,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<PublishedMeetRow[]> {
  const copy = scopedCopy(MEETS_LIST, provinces);
  const { body } = await storedForDataVersion(db, raw, copy, await readDataVersion(db));
  return JSON.parse(body) as PublishedMeetRow[];
}

/**
 * A published meet by canonical slug or by the hash of any source file it holds, so the link of a
 * source whose own meet was merged away still finds its results. Compare `slug` with the requested
 * value to tell whether the request used a former URL.
 */
export async function getPublishedMeet(
  db: D1Database,
  slugOrSourceHash: string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<PublishedMeetDetail | null> {
  return db
    .prepare(
      within(
        `SELECT m.id, m.slug, m.name, m.venue, m.city, m.start_date, m.end_date, sf.url AS source_url
       FROM meet m JOIN source_file sf ON sf.id = m.source_file_id
       WHERE ${PUBLISHED}
         AND (m.slug = ?1 OR m.id IN (SELECT ms.meet_id FROM meet_source ms WHERE ms.source_file_id = ?1))
       ORDER BY m.slug = ?1 DESC
       LIMIT 1`,
        provinces,
      ),
    )
    .bind(slugOrSourceHash)
    .first<PublishedMeetDetail>();
}

export async function listEvents(db: D1Database, meetId: string): Promise<EventRow[]> {
  const res = await db
    .prepare(
      `SELECT e.source_ordinal, e.title, e.sex, e.age_group, e.apparatus, e.round,
              COUNT(DISTINCT en.id) AS entry_count
       FROM event e
       LEFT JOIN entry en ON en.event_id = e.id AND ${NOT_HIDDEN}
       WHERE e.meet_id = ?1
       GROUP BY e.id
       ORDER BY e.source_ordinal`,
    )
    .bind(meetId)
    .all<EventRow>();
  return res.results;
}

export async function getEvent(
  db: D1Database,
  meetId: string,
  ordinal: number,
): Promise<EventDetail | null> {
  return db
    .prepare(
      "SELECT id, source_ordinal, title, sex, age_group, apparatus, round FROM event WHERE meet_id = ?1 AND source_ordinal = ?2",
    )
    .bind(meetId, ordinal)
    .first<EventDetail>();
}

/**
 * Ranked and visitor entries by rank in printed order (a visitor repeats the next diver's rank and
 * is printed first), then exhibition entries.
 */
export async function listVisibleEntries(db: D1Database, eventId: string): Promise<EntryRow[]> {
  const res = await db
    .prepare(
      `SELECT en.id, en.source_ordinal, en.rank, en.total, en.carried_total, en.status,
              COALESCE(c.code, en.raw_club) AS club,
              c.id AS club_id,
              EXISTS (SELECT 1 FROM dive dv WHERE dv.entry_id = en.id) AS has_dives
       FROM entry en
       LEFT JOIN club c ON c.id = en.club_id
       WHERE en.event_id = ?1 AND ${NOT_HIDDEN}
       ORDER BY en.status = 'exhibition', en.rank IS NULL, en.rank, en.source_ordinal`,
    )
    .bind(eventId)
    .all<EntryRow>();
  return res.results;
}

export async function listEntryDivers(db: D1Database, eventId: string): Promise<EntryDiverRow[]> {
  const res = await db
    .prepare(
      `SELECT ed.entry_id, ed.position, d.id AS diver_id, ${SHOWN_NAME} AS display_name FROM entry_diver ed JOIN diver d ON d.id = ed.diver_id JOIN entry en ON en.id = ed.entry_id WHERE en.event_id = ?1 ORDER BY ed.entry_id, ed.position`,
    )
    .bind(eventId)
    .all<EntryDiverRow>();
  return res.results;
}

export async function getVisibleEntry(
  db: D1Database,
  eventId: string,
  ordinal: number,
): Promise<EntryRow | null> {
  return db
    .prepare(
      `SELECT en.id, en.source_ordinal, en.rank, en.total, en.carried_total, en.status,
              COALESCE(c.code, en.raw_club) AS club,
              c.id AS club_id,
              EXISTS (SELECT 1 FROM dive dv WHERE dv.entry_id = en.id) AS has_dives
       FROM entry en
       LEFT JOIN club c ON c.id = en.club_id
       WHERE en.event_id = ?1 AND ${NOT_HIDDEN} AND en.source_ordinal = ?2
       ORDER BY en.status = 'exhibition', en.rank IS NULL, en.rank, en.source_ordinal`,
    )
    .bind(eventId, ordinal)
    .first<EntryRow>();
}

export async function listDives(db: D1Database, entryId: string): Promise<DiveRow[]> {
  const res = await db
    .prepare(
      "SELECT round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed FROM dive WHERE entry_id = ?1 ORDER BY round_no",
    )
    .bind(entryId)
    .all<DiveRow>();
  return res.results;
}

const DIVER_INDEX_SQL = `SELECT d.id, ${SHOWN_NAME} AS display_name, ${SHORTENED} AS shortened, ${DIVER_CLUB} AS club,
              (SELECT json_group_array(a.normalized) FROM diver_alias a WHERE a.diver_id = d.id) AS aliases
       FROM diver d
       WHERE ${VISIBLE_DIVER}
       ORDER BY d.display_name, d.id`;

const DATA_VERSION_SQL = "SELECT version FROM data_version WHERE id = 1";

/** The current data version; null when its row is missing. */
function readDataVersion(db: D1Database): Promise<number | null> {
  return db.prepare(DATA_VERSION_SQL).first<number>("version");
}

/** A copy stored in R2 under `key`: `encode` of the rows `query` returns. */
interface StoredCopy<Row> {
  key: string;
  /** Stored in the copy's custom metadata; a copy with another format is rebuilt. */
  format: string;
  query: string;
  /** Further queries read in `query`'s batch with the same `params`; their rows reach `encode`. */
  also?: string[];
  /** Values for the queries' placeholders; the copy's `key` must name them. */
  params?: string[];
  encode: (rows: Row[], also: unknown[][]) => string;
  /** A copy of the current format younger than this is served whatever its data version. */
  maxStaleMs?: number;
}

/**
 * The body of `copy` and the data version it is tagged with. The copy stored in R2 under
 * `copy.key` is returned when its custom metadata `version` equals `current` and its `format`
 * equals `copy.format`, or when it has that format and is younger than `copy.maxStaleMs`.
 * Otherwise (no stored copy, another version or format) stores what `build` returns, tagged with
 * its version and the format, and returns it. A failed R2 read counts as a miss and a failed
 * store is skipped; both log the R2 error, so the body still comes from D1 when R2 fails and the
 * log says why.
 */
async function storedCopy(
  raw: R2Bucket,
  copy: Pick<StoredCopy<never>, "key" | "format" | "maxStaleMs">,
  current: number | null,
  build: () => Promise<{ body: string; version: string }>,
): Promise<{ body: string; version: string }> {
  try {
    const stored = await raw.get(copy.key);
    if (stored !== null) {
      const meta = stored.customMetadata;
      if (
        meta?.format === copy.format &&
        (meta.version === String(current) ||
          Date.now() - stored.uploaded.getTime() < (copy.maxStaleMs ?? 0))
      ) {
        return { body: await stored.text(), version: String(meta.version) };
      }
      await stored.body.cancel();
    }
  } catch (error) {
    console.error(`Stored copy ${copy.key}: R2 read failed, building from D1`, error);
  }

  const { body, version } = await build();
  try {
    await raw.put(copy.key, body, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
      customMetadata: { version, format: copy.format },
    });
  } catch (error) {
    console.error(`Stored copy ${copy.key}: R2 write failed, serving the built copy`, error);
  }
  return { body, version };
}

/** `copy` reading these provinces, stored under their own key. */
function scopedCopy<Row>(copy: StoredCopy<Row>, provinces: Provinces): StoredCopy<Row> {
  return {
    ...copy,
    key: copy.key.replace(/\.json$/, `${keySuffix(provinces)}.json`),
    query: within(copy.query, provinces),
    also: copy.also?.map((query) => within(query, provinces)),
  };
}

/**
 * `storedCopy` built from `copy`'s queries, run in one batch with the version read, so the tag
 * always matches the rows it labels. A missing version row never matches a tag, so it rebuilds.
 */
function storedForDataVersion<Row>(
  db: D1Database,
  raw: R2Bucket,
  copy: StoredCopy<Row>,
  current: number | null,
): Promise<{ body: string; version: string }> {
  return storedCopy(raw, copy, current, async () => {
    const statements = [copy.query, ...(copy.also ?? [])].map((sql) => {
      const query = db.prepare(sql);
      return copy.params ? query.bind(...copy.params) : query;
    });
    const [versionRes, rowsRes, ...alsoRes] = await db.batch([
      db.prepare(DATA_VERSION_SQL),
      ...statements,
    ]);
    const version = String((versionRes as D1Result<{ version: number }>).results[0]?.version);
    const body = copy.encode(
      (rowsRes as D1Result<Row>).results,
      alsoRes.map((res) => res.results),
    );
    return { body, version };
  });
}

// Raise only when the diver index's encoding (`DIVER_INDEX.encode`) changes. A change to
// DIVER_INDEX_SQL, or to any SQL piece it uses, changes DIVER_INDEX_FORMAT by itself; either
// way the first read after the deploy rebuilds the stored copy (and each isolate's search copy
// with it).
const DIVER_INDEX_ENCODING = "1";

// The diver index's format: its encoding and the hash of its SQL (`formatTag`).
export const DIVER_INDEX_FORMAT = formatTag(DIVER_INDEX_ENCODING, DIVER_INDEX_SQL);

// The stored diver index. Its custom metadata carries `version`, the data version it was built
// from, and `format`.
const DIVER_INDEX: StoredCopy<
  Omit<DiverIndexRow, "aliases"> & { aliases: string; shortened: number }
> = {
  key: "derived/athletes-index.json",
  format: DIVER_INDEX_FORMAT,
  query: DIVER_INDEX_SQL,
  encode: (rows) =>
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      divers: rows.map((d) => [
        d.id,
        d.display_name,
        d.club,
        // A shortened name is found as shown, never by what it cuts.
        d.shortened ? [normalizeName(d.display_name)] : (JSON.parse(d.aliases) as string[]).sort(),
      ]),
    }),
};

/**
 * The JSON body of `/athletes/index.json`: every diver `VISIBLE_DIVER` admits, ordered by display
 * name then id, with each one's club and normalized aliases, for the index Athlètes saves on the
 * device for offline search; `searchVisibleDivers` reads it too. Built once per data version and
 * stored in R2 (`storedForDataVersion`).
 */
export async function diverIndexJson(
  db: D1Database,
  raw: R2Bucket,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<string> {
  const copy = scopedCopy(DIVER_INDEX, provinces);
  return (await storedForDataVersion(db, raw, copy, await readDataVersion(db))).body;
}

// One more than a page of search results (`SEARCH_LIMIT` in worker/api/v1.ts, and the
// `/athletes` handler in worker/app/index.ts), so callers can tell there are more.
const DIVER_SEARCH_ROWS = 51;

/** SQLite's LIKE ignores case for ASCII letters only; search keeps that match. */
function foldAscii(text: string): string {
  return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** The diver index as search reads it, each alias ASCII-folded once. */
interface SearchIndex {
  /** The D1 binding the index was built from; another database never reuses it. */
  db: D1Database;
  /** `<DIVER_INDEX_FORMAT>:<data version the body is tagged with>`. */
  tag: string;
  divers: { id: string; name: string; club: string | null; folded: string[] }[];
}

// The parsed diver index this isolate searches for each set of provinces, kept between requests
// until the database, the data version or the format changes. A cold isolate builds it on its
// first search.
const searchIndexes = new Map<string, SearchIndex>();

/**
 * Up to `DIVER_SEARCH_ROWS` divers with an alias that contains `normalized` (ASCII letters in
 * any case, every other character exactly), in the diver index's order. Searches the copy of the
 * stored diver index this isolate keeps parsed for the current data version; loads it (or
 * rebuilds the stored copy, `storedForDataVersion`) only when the database, version or format
 * changed.
 */
export async function searchVisibleDivers(
  db: D1Database,
  raw: R2Bucket,
  normalized: string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<DiverSearchRow[]> {
  const current = await readDataVersion(db);
  const read = keySuffix(provinces);
  let index = searchIndexes.get(read);
  if (index?.db !== db || index.tag !== `${DIVER_INDEX_FORMAT}:${current}`) {
    const copy = scopedCopy(DIVER_INDEX, provinces);
    const { body, version } = await storedForDataVersion(db, raw, copy, current);
    const { divers } = JSON.parse(body) as {
      divers: [string, string, string | null, string[]][];
    };
    index = {
      db,
      tag: `${DIVER_INDEX_FORMAT}:${version}`,
      divers: divers.map(([id, name, club, aliases]) => ({
        id,
        name,
        club,
        folded: aliases.map(foldAscii),
      })),
    };
    searchIndexes.set(read, index);
  }
  const needle = foldAscii(normalized);
  const rows: DiverSearchRow[] = [];
  for (const { id, name, club, folded } of index.divers) {
    if (!folded.some((alias) => alias.includes(needle))) continue;
    rows.push({ id, display_name: name, club });
    if (rows.length === DIVER_SEARCH_ROWS) break;
  }
  return rows;
}

export async function getVisibleDiver(db: D1Database, id: string): Promise<DiverSummaryRow | null> {
  return db
    .prepare(
      `SELECT d.id, ${SHOWN_NAME} AS display_name FROM diver d WHERE d.id = ?1 AND d.hidden = 0`,
    )
    .bind(id)
    .first<DiverSummaryRow>();
}

export async function listDiverResults(
  db: D1Database,
  diverId: string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<DiverResultsRow[]> {
  const res = await db
    .prepare(
      within(
        `SELECT m.slug, m.name, m.start_date, m.end_date,
                CASE WHEN m.kept_public = 1 THEN 'QC' ELSE m.province END AS province,
              e.source_ordinal AS event_ordinal, e.title, e.sex, e.age_group, e.apparatus, e.round,
              en.source_ordinal AS entry_ordinal, en.rank, en.total, en.status,
              COALESCE(c.code, en.raw_club) AS club,
              c.id AS club_id,
              EXISTS (SELECT 1 FROM dive dv WHERE dv.entry_id = en.id) AS has_dives,
              m.city, en.group_name, en.carried_total,
              (SELECT json_group_array(json_array(dv.round_no, dv.running_total, dv.points, dv.height, dv.code))
               FROM dive dv WHERE dv.entry_id = en.id) AS dives,
              ${EVENT_DIVES_SQL} AS event_dives
       FROM entry_diver ed
       JOIN entry en ON en.id = ed.entry_id
       JOIN event e ON e.id = en.event_id
       JOIN meet m ON m.id = e.meet_id
       LEFT JOIN club c ON c.id = en.club_id
       WHERE ed.diver_id = ?1 AND ${PUBLISHED} AND ${NOT_HIDDEN}
       ORDER BY date(m.start_date) IS NULL, date(m.start_date) DESC, m.name, m.slug, e.source_ordinal`,
        provinces,
      ),
    )
    .bind(diverId)
    .all<DiverResultsRow>();
  return res.results;
}

/** A result in the pool a total is placed in: one row for each diver of each entry. */
export type PoolResultRow = DiverHistoryRow & { diver_id: string; entry_id: string };

const POOL_AGE_GROUPS_SQL =
  "SELECT DISTINCT age_group FROM event WHERE apparatus = ?1 AND sex IS ?2";

const POOL_RESULTS_SQL = `SELECT m.slug, m.name, m.start_date, m.end_date,
              e.source_ordinal AS event_ordinal, e.title, e.sex, e.age_group, e.apparatus, e.round,
              en.source_ordinal AS entry_ordinal, en.rank, en.total, en.status,
              COALESCE(c.code, en.raw_club) AS club,
              c.id AS club_id,
              EXISTS (SELECT 1 FROM dive dv WHERE dv.entry_id = en.id) AS has_dives,
              m.city, en.group_name, en.carried_total,
              (SELECT json_group_array(json_array(dv.round_no, dv.running_total, dv.points, dv.height, dv.code))
               FROM dive dv WHERE dv.entry_id = en.id) AS dives,
              ${SELECTED_EVENT_DIVES_SQL} AS event_dives,
              ed.diver_id, en.id AS entry_id
       FROM event e
       JOIN meet m ON m.id = e.meet_id
       JOIN entry en ON en.event_id = e.id
       JOIN entry_diver ed ON ed.entry_id = en.id
       LEFT JOIN club c ON c.id = en.club_id
       WHERE e.apparatus = ?1 AND e.sex IS ?2
         AND e.age_group IN (SELECT value FROM json_each(?3))
         AND ${PUBLISHED} AND ${NOT_HIDDEN}`;

/**
 * `encode` of every visible result of published meets on one board by events of one sex, for the
 * age groups `keep` admits (age groups are compared cleaned, which SQL cannot do). Built once per
 * data version and pool, and stored in R2 (`storedCopy`): `ageGroup` names what `keep` and
 * `encode` select, so it must determine both.
 */
export async function getPlacePool(
  db: D1Database,
  raw: R2Bucket,
  pool: {
    apparatus: NonNullable<EventTable["apparatus"]>;
    sex: EventRow["sex"];
    ageGroup: string;
  },
  keep: (ageGroup: string) => boolean,
  encode: (rows: PoolResultRow[]) => string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<string> {
  const { apparatus, sex, ageGroup } = pool;
  const copy = {
    key: `derived/place-pool/${apparatus}/${sex}/${encodeURIComponent(ageGroup)}${keySuffix(provinces)}.json`,
    format: PLACE_POOL_FORMAT,
  };
  // The version is read before the rows, so a write between them leaves an older tag (rebuilt on
  // the next read), never newer rows' tag on older rows.
  const current = await readDataVersion(db);
  const { body } = await storedCopy(raw, copy, current, async () => {
    const groups = await db
      .prepare(POOL_AGE_GROUPS_SQL)
      .bind(apparatus, sex)
      .all<{ age_group: string }>();
    const ageGroups = groups.results.map((g) => g.age_group).filter(keep);
    const res = await db
      .prepare(within(POOL_RESULTS_SQL, provinces))
      .bind(apparatus, sex, JSON.stringify(ageGroups))
      .all<PoolResultRow>();
    return { body: encode(res.results), version: String(current ?? "missing") };
  });
  return body;
}

export interface FollowedResultRow extends DiverResultRow {
  diver_id: string;
  display_name: string;
}

/** Which of `ids` are divers that exist and are not hidden. */
export async function listUnhiddenDiverIds(db: D1Database, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const res = await db
    .prepare("SELECT id FROM diver WHERE hidden = 0 AND id IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify(ids))
    .all<{ id: string }>();
  return new Set(res.results.map((row) => row.id));
}

/** Divers merged away in /admin, among `ids`: each discarded id to the id of the diver kept. */
export async function listDiverMerges(db: D1Database, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const res = await db
    .prepare(
      "SELECT discarded_id, kept_id FROM diver_merge WHERE discarded_id IN (SELECT value FROM json_each(?1))",
    )
    .bind(JSON.stringify(ids))
    .all<{ discarded_id: string; kept_id: string }>();
  return new Map(res.results.map((row) => [row.discarded_id, row.kept_id]));
}

export interface CalendarSeasonRow {
  season: string;
  source_url: string;
  updated_at: string;
}

export interface CalendarEntryRow {
  position: number;
  section: string;
  title: string;
  date_text: string | null;
  start_date: string | null;
  end_date: string | null;
  place: string | null;
  sportity_code: string | null;
  links_json: string;
}

/** The newest stored season's calendar, or null before the first calendar ingest. */
export async function getLatestCalendar(
  db: D1Database,
): Promise<{ season: CalendarSeasonRow; entries: CalendarEntryRow[] } | null> {
  const season = await db
    .prepare(
      "SELECT season, source_url, updated_at FROM calendar_season ORDER BY season DESC LIMIT 1",
    )
    .first<CalendarSeasonRow>();
  if (!season) return null;
  const res = await db
    .prepare(
      `SELECT position, section, title, date_text, start_date, end_date, place, sportity_code, links_json
       FROM calendar_entry WHERE season = ?1 ORDER BY position`,
    )
    .bind(season.season)
    .all<CalendarEntryRow>();
  return { season, entries: res.results };
}

/**
 * Each followed diver's first visible result in their newest published meet, in the order of
 * `ids`: the row the diver page lists first (`listDiverResults`), which the three-tap path opens.
 * Events carry no date or time, and a booklet's order is not the order events were held (a final
 * can be printed before the preliminaries it carries points from), so the newest meet is as close
 * to "latest" as the data gets.
 */
export async function listFollowedResults(
  db: D1Database,
  ids: string[],
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<FollowedResultRow[]> {
  if (ids.length === 0) return [];
  const res = await db
    .prepare(
      within(
        `WITH ranked AS (
         SELECT m.slug, m.name, m.start_date, m.end_date,
                e.source_ordinal AS event_ordinal, e.title, e.sex, e.age_group, e.apparatus, e.round,
                en.source_ordinal AS entry_ordinal, en.rank, en.total, en.status,
                COALESCE(c.code, en.raw_club) AS club,
                c.id AS club_id,
                EXISTS (SELECT 1 FROM dive dv WHERE dv.entry_id = en.id) AS has_dives,
                d.id AS diver_id, ${SHOWN_NAME} AS display_name,
                ROW_NUMBER() OVER (
                  PARTITION BY d.id
                  ORDER BY date(m.start_date) IS NULL, date(m.start_date) DESC, m.name, m.slug, e.source_ordinal, en.source_ordinal
                ) AS rn
         FROM entry_diver ed
         JOIN diver d ON d.id = ed.diver_id
         JOIN entry en ON en.id = ed.entry_id
         JOIN event e ON e.id = en.event_id
         JOIN meet m ON m.id = e.meet_id
         LEFT JOIN club c ON c.id = en.club_id
         WHERE ed.diver_id IN (SELECT value FROM json_each(?1))
           AND d.hidden = 0 AND ${PUBLISHED} AND ${NOT_HIDDEN}
       )
       SELECT slug, name, start_date, end_date, event_ordinal, title, sex, age_group, apparatus, round,
              entry_ordinal, rank, total, status, club, club_id, has_dives, diver_id, display_name
       FROM ranked
       WHERE rn = 1`,
        provinces,
      ),
    )
    .bind(JSON.stringify(ids))
    .all<FollowedResultRow>();
  const position = new Map(ids.map((id, index) => [id, index]));
  return res.results.sort(
    (a, b) => (position.get(a.diver_id) ?? 0) - (position.get(b.diver_id) ?? 0),
  );
}

const VISIBLE_CLUBS_SQL = `SELECT c.id, c.code, c.name,
              COUNT(DISTINCT ed.diver_id) AS athlete_count,
              COUNT(DISTINCT m.id) AS meet_count
       FROM club c
       JOIN entry en ON en.club_id = c.id
       JOIN event e ON e.id = en.event_id
       JOIN meet m ON m.id = e.meet_id
       JOIN entry_diver ed ON ed.entry_id = en.id
       WHERE ${PUBLISHED} AND ${NOT_HIDDEN}
       GROUP BY c.id, c.code, c.name
       HAVING COUNT(DISTINCT ed.diver_id) > 0
       ORDER BY c.code ASC, c.name ASC`;

// Raise only when the clubs list's encoding (`CLUBS_LIST.encode`) changes. A change to
// VISIBLE_CLUBS_SQL, or to any SQL piece it uses, changes CLUBS_LIST_FORMAT by itself.
const CLUBS_LIST_ENCODING = "1";

// The clubs list's format: its encoding and the hash of its SQL (`formatTag`).
export const CLUBS_LIST_FORMAT = formatTag(CLUBS_LIST_ENCODING, VISIBLE_CLUBS_SQL);

// The stored clubs list, on the same pattern as MEETS_LIST.
const CLUBS_LIST: StoredCopy<ClubRow> = {
  key: "derived/clubs-list.json",
  format: CLUBS_LIST_FORMAT,
  query: VISIBLE_CLUBS_SQL,
  encode: (rows) => JSON.stringify(rows),
};

/**
 * Clubs with a visible athlete in a published meet. Built once per data version and stored in R2
 * (`storedForDataVersion`).
 */
export async function listVisibleClubs(
  db: D1Database,
  raw: R2Bucket,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<ClubRow[]> {
  const copy = scopedCopy(CLUBS_LIST, provinces);
  const { body } = await storedForDataVersion(db, raw, copy, await readDataVersion(db));
  return JSON.parse(body) as ClubRow[];
}

/** The club of the clubs list (`listVisibleClubs`) with this id; null when it lists none. */
export async function getVisibleClub(
  db: D1Database,
  raw: R2Bucket,
  id: string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<ClubRow | null> {
  return (await listVisibleClubs(db, raw, provinces)).find((club) => club.id === id) ?? null;
}

const CLUB_ATHLETES_SQL = `WITH ranked_entries AS (
         SELECT
           d.id AS diver_id,
           ${SHOWN_NAME} AS display_name,
           m.slug AS latest_meet_slug,
           m.name AS latest_meet_name,
           m.start_date AS latest_meet_start_date,
           m.end_date AS latest_meet_end_date,
           ROW_NUMBER() OVER (
             PARTITION BY d.id
             ORDER BY date(m.start_date) IS NULL, date(m.start_date) DESC, m.name, m.slug, en.source_ordinal
           ) AS rn
         FROM entry en
         JOIN event e ON e.id = en.event_id
         JOIN meet m ON m.id = e.meet_id
         JOIN entry_diver ed ON ed.entry_id = en.id
         JOIN diver d ON d.id = ed.diver_id
         WHERE en.club_id = ?1
           AND ${PUBLISHED}
           AND d.hidden = 0
           AND ${NOT_HIDDEN}
       )
       SELECT diver_id AS id, display_name, latest_meet_slug, latest_meet_name, latest_meet_start_date, latest_meet_end_date
       FROM ranked_entries
       WHERE rn = 1
       ORDER BY display_name ASC`;

// The board a dive left: springboard events print no height per dive, their event names it.
const DIVE_BOARD = "CASE e.apparatus WHEN '1m' THEN '1M' WHEN '3m' THEN '3M' ELSE d.height END";

// The DDs booklets print for each code and board. Synchro, rip and team events set their own DD
// for some dives whatever the code, so only individual events count. Driven from the events, so
// each event, entry and dive row is read once.
const DIVE_DD_SQL = `SELECT d.code, ${DIVE_BOARD} AS board, d.dd, COUNT(*) AS dives
       FROM event e
       CROSS JOIN meet m ON m.id = e.meet_id
       CROSS JOIN entry en ON en.event_id = e.id
       CROSS JOIN dive d ON d.entry_id = en.id
       WHERE ${PUBLISHED} AND e.apparatus IN ('1m', '3m', 'platform', 'handstand', 'high_diving')
         AND d.dd > 0
       GROUP BY d.code, board, d.dd
       HAVING board IS NOT NULL
       ORDER BY d.code, CAST(board AS REAL), dives DESC, d.dd`;

// Raise only when the DD table's encoding (`DIVE_DDS.encode`) changes. A change to DIVE_DD_SQL
// changes DIVE_DDS_FORMAT by itself.
const DIVE_DDS_ENCODING = "1";

export const DIVE_DDS_FORMAT = formatTag(DIVE_DDS_ENCODING, DIVE_DD_SQL);

export interface BoardDds {
  height: string;
  /** Every DD printed for the code from this board, the most used first. */
  values: Array<{ dd: number; count: number }>;
}

// The query reads every published dive row, and each stored booklet bumps the data version, so a
// night of re-reads would rebuild it hundreds of times; it holds no names and changes slowly.
const DIVE_DDS: StoredCopy<{ code: string; board: string; dd: number; dives: number }> = {
  key: "derived/dive-dds.json",
  format: DIVE_DDS_FORMAT,
  query: DIVE_DD_SQL,
  maxStaleMs: 60 * 60 * 1000,
  encode: (rows) => {
    const codes: Record<string, BoardDds[]> = {};
    for (const row of rows) {
      codes[row.code] ??= [];
      const boards = codes[row.code];
      let board = boards.at(-1);
      if (board?.height !== row.board) {
        board = { height: row.board, values: [] };
        boards.push(board);
      }
      board.values.push({ dd: row.dd, count: row.dives });
    }
    return JSON.stringify(codes);
  },
};

export interface DiveRecord {
  count: number;
  best: number;
  average: number;
}

export interface DiverDiveRecord {
  id: string;
  name: string;
  count: number;
  /** Null when `count` is 0. */
  best: number | null;
  average: number | null;
  heights: Array<DiveRecord & { height: string | null }>;
}

/**
 * The diver's performed dives of `code` in published meets, by board. A synchro score belongs to
 * the pair and a rip contest scores differently, so neither counts; a team dive counts for the
 * member who did it alone (two names on one team dive are a synchro pair).
 */
async function diverDiveRecord(
  db: D1Database,
  diver: DiverSummaryRow,
  code: string,
  provinces: Provinces,
): Promise<DiverDiveRecord> {
  const res = await db
    .prepare(
      within(
        `SELECT ${DIVE_BOARD} AS height, COUNT(*) AS count, MAX(d.points) AS best, SUM(d.points) AS total
       FROM entry_diver ed
       CROSS JOIN entry en ON en.id = ed.entry_id
       CROSS JOIN dive d ON d.entry_id = en.id
       CROSS JOIN event e ON e.id = en.event_id
       CROSS JOIN meet m ON m.id = e.meet_id
       WHERE ed.diver_id = ?1 AND d.code = ?2 AND d.performed = 1 AND ${PUBLISHED} AND ${NOT_HIDDEN}
         AND (e.apparatus IS NULL OR e.apparatus NOT IN ('synchro_3m', 'synchro_10m', 'rip'))
         AND (d.diver_positions IS NULL
              OR (json_array_length(d.diver_positions) = 1
                  AND d.diver_positions ->> 0 = ed.position))
       GROUP BY ${DIVE_BOARD}
       ORDER BY CAST(${DIVE_BOARD} AS REAL)`,
        provinces,
      ),
    )
    .bind(diver.id, code)
    .all<{ height: string | null; count: number; best: number; total: number }>();
  let count = 0;
  let total = 0;
  let best: number | null = null;
  const heights = res.results.map((row) => {
    count += row.count;
    total += row.total;
    best = best === null ? row.best : Math.max(best, row.best);
    return {
      height: row.height,
      count: row.count,
      best: row.best,
      average: Math.round((row.total / row.count) * 100) / 100,
    };
  });
  return {
    id: diver.id,
    name: diver.display_name,
    count,
    best,
    average: count === 0 ? null : Math.round((total / count) * 100) / 100,
    heights,
  };
}

// A team entry is the most divers one dive can name.
const DIVE_DIVERS_LIMIT = 4;

/**
 * The DDs booklets print for `code` by board, and the record on it of each diver asked for (at
 * most 4): a merged diver answers with the diver that was kept; a hidden or unknown one, or one
 * with no result in a published meet, is left out.
 */
export async function getDiveDetail(
  db: D1Database,
  raw: R2Bucket,
  code: string,
  diverIds: string[],
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<{ dd: BoardDds[]; athletes: DiverDiveRecord[] }> {
  const copy = scopedCopy(DIVE_DDS, provinces);
  const visible = within(
    `SELECT d.id, ${SHOWN_NAME} AS display_name FROM diver d WHERE d.id = ?1 AND ${VISIBLE_DIVER}`,
    provinces,
  );
  const [{ body }, merges] = await Promise.all([
    readDataVersion(db).then((version) => storedForDataVersion(db, raw, copy, version)),
    listDiverMerges(db, diverIds.slice(0, DIVE_DIVERS_LIMIT)),
  ]);
  const divers = await Promise.all(
    applyMerges(diverIds.slice(0, DIVE_DIVERS_LIMIT), merges).map((id) =>
      db.prepare(visible).bind(id).first<DiverSummaryRow>(),
    ),
  );
  const athletes = await Promise.all(
    divers.filter((d) => d !== null).map((d) => diverDiveRecord(db, d, code, provinces)),
  );
  return { dd: (JSON.parse(body) as Record<string, BoardDds[]>)[code] ?? [], athletes };
}

const CLUB_MEETS_SQL = `SELECT DISTINCT m.slug, m.name, m.venue, m.city, m.start_date, m.end_date
       FROM meet m
       JOIN event e ON e.meet_id = m.id
       JOIN entry en ON en.event_id = e.id
       WHERE en.club_id = ?1
         AND ${PUBLISHED}
         AND ${NOT_HIDDEN}
       ORDER BY date(m.start_date) IS NULL, date(m.start_date) DESC, m.name, m.slug`;

/**
 * One row per diver of each entry of a published meet that `where` admits, team events left out.
 * `eventDives` is the SQL for the row's `event_dives`.
 */
const rankingSql = (where: string, eventDives: string) =>
  `SELECT en.id AS entry_id, d.id AS diver_id, ${SHOWN_NAME} AS display_name,
          m.slug, m.name, m.city, m.start_date, m.end_date,
          e.source_ordinal AS event_ordinal, e.title, e.sex, e.age_group, e.apparatus, e.round,
          en.source_ordinal AS entry_ordinal, en.rank, en.total, en.group_name, en.carried_total, en.status,
          ${eventDives} AS event_dives,
          COALESCE(c.code, en.raw_club) AS club, c.id AS club_id,
          EXISTS (SELECT 1 FROM dive dv WHERE dv.entry_id = en.id) AS has_dives,
          (SELECT json_group_array(json_array(dv.round_no, dv.running_total, dv.points, dv.height, dv.code))
           FROM dive dv WHERE dv.entry_id = en.id) AS dives
   FROM meet m
   JOIN event e ON e.meet_id = m.id
   JOIN entry en ON en.event_id = e.id
   JOIN entry_diver ed ON ed.entry_id = en.id
   JOIN diver d ON d.id = ed.diver_id
   LEFT JOIN club c ON c.id = en.club_id
   WHERE ${where} AND ${PUBLISHED} AND e.apparatus IS NOT 'team' AND ${NOT_HIDDEN}
   ORDER BY m.start_date, m.slug, e.source_ordinal, en.source_ordinal, ed.position`;

const SEASON_RANKING_SQL = rankingSql(
  "m.start_date >= ?1 AND m.start_date < ?2",
  SELECTED_EVENT_DIVES_SQL,
);
const CLUB_BESTS_SQL = rankingSql("en.club_id = ?1", EVENT_DIVES_SQL);

// Raise when the rankings' rule or stored shape changes (rankings.ts, `comparableTotals`): the SQL
// hash alone does not see a change in the code that reads the rows.
const RANKINGS_ENCODING = "2";

export const SEASON_RANKING_FORMAT = formatTag(RANKINGS_ENCODING, SEASON_RANKING_SQL);
export const CLUB_BESTS_FORMAT = formatTag(RANKINGS_ENCODING, CLUB_BESTS_SQL);

// Raise only when the pool copy's stored shape changes (progress.ts `poolTotals`); a change to how
// totals compare raises RANKINGS_ENCODING, which is part of this format too.
const PLACE_POOL_ENCODING = "1";

export const PLACE_POOL_FORMAT = formatTag(
  `${RANKINGS_ENCODING}.${PLACE_POOL_ENCODING}`,
  POOL_AGE_GROUPS_SQL + POOL_RESULTS_SQL,
);

/**
 * The season's ranking lists over all its meets. Built once per data version and season, and
 * stored in R2 (`storedForDataVersion`). `season` must be one of the published meets' seasons.
 */
export async function getSeasonRanking(
  db: D1Database,
  raw: R2Bucket,
  season: string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<RankingList[]> {
  const copy: StoredCopy<RankingSourceRow> = {
    key: `derived/season-ranking/${season}.json`,
    format: SEASON_RANKING_FORMAT,
    query: SEASON_RANKING_SQL,
    params: seasonBounds(season),
    encode: (rows) => JSON.stringify(rankingLists(rows)),
  };
  const scoped = scopedCopy(copy, provinces);
  const { body } = await storedForDataVersion(db, raw, scoped, await readDataVersion(db));
  return JSON.parse(body) as RankingList[];
}

/**
 * The club's best result in each list, over every published meet ("best in DiveTen"). Built once
 * per data version and club, and stored in R2 (`storedForDataVersion`). `clubId` must be a visible
 * club's id.
 */
export async function getClubBests(
  db: D1Database,
  raw: R2Bucket,
  clubId: string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<RankingList[]> {
  const copy: StoredCopy<RankingSourceRow> = {
    key: `derived/club-bests/${clubId}.json`,
    format: CLUB_BESTS_FORMAT,
    query: CLUB_BESTS_SQL,
    params: [clubId],
    encode: (rows) => JSON.stringify(topOfEach(rankingLists(rows))),
  };
  const scoped = scopedCopy(copy, provinces);
  const { body } = await storedForDataVersion(db, raw, scoped, await readDataVersion(db));
  return JSON.parse(body) as RankingList[];
}

/** The finals of the meets `meetIds` selects, as `medalRule` reads them. */
const finalsSql = (meetIds: string) =>
  `SELECT DISTINCT m.slug, e.sex, e.age_group, e.apparatus, fd.diver_id
   FROM event e
   JOIN meet m ON m.id = e.meet_id
   LEFT JOIN entry fe ON fe.event_id = e.id
   LEFT JOIN entry_diver fd ON fd.entry_id = fe.id
   WHERE e.round = 'final' AND e.meet_id IN (${meetIds})`;

/** The finals of every meet either diver entered. */
export async function listDiverFinals(
  db: D1Database,
  diverId: string,
  otherId: string,
): Promise<FinalRow[]> {
  const res = await db
    .prepare(
      finalsSql(
        "SELECT ce.meet_id FROM entry_diver cd JOIN entry cn ON cn.id = cd.entry_id JOIN event ce ON ce.id = cn.event_id WHERE cd.diver_id IN (?1, ?2)",
      ),
    )
    .bind(diverId, otherId)
    .all<FinalRow>();
  return res.results;
}

const CLUB_STATS_SQL = `SELECT en.id AS entry_id, en.rank, en.status, d.id AS diver_id, ${SHOWN_NAME} AS display_name,
                m.slug, m.start_date, e.sex, e.age_group, e.apparatus, e.round
         FROM entry en
         JOIN event e ON e.id = en.event_id
         JOIN meet m ON m.id = e.meet_id
         JOIN entry_diver ed ON ed.entry_id = en.id
         JOIN diver d ON d.id = ed.diver_id
         WHERE en.club_id = ?1 AND ${PUBLISHED} AND ${NOT_HIDDEN}`;

const CLUB_FINALS_SQL = finalsSql(
  "SELECT ce.meet_id FROM entry cn JOIN event ce ON ce.id = cn.event_id WHERE cn.club_id = ?1",
);

// Raise when the club page's stored shape or a rule that computes it changes (club-stats.ts
// `clubStats`): the SQL hash alone does not see a change in the code that reads the rows.
const CLUB_PAGE_ENCODING = "1";

export const CLUB_PAGE_FORMAT = formatTag(
  CLUB_PAGE_ENCODING,
  CLUB_ATHLETES_SQL + CLUB_MEETS_SQL + CLUB_STATS_SQL + CLUB_FINALS_SQL,
);

export interface ClubPage {
  athletes: ClubAthleteRow[];
  meets: ClubMeetRow[];
  stats: ClubStats;
}

/**
 * The club's athletes, meets and stats. Built once per data version and club, and stored in R2
 * (`storedForDataVersion`). `clubId` must be a visible club's id.
 */
export async function getClubPage(
  db: D1Database,
  raw: R2Bucket,
  clubId: string,
  provinces: Provinces = PUBLIC_PROVINCES,
): Promise<ClubPage> {
  const copy: StoredCopy<ClubAthleteRow> = {
    key: `derived/club-page/${clubId}.json`,
    format: CLUB_PAGE_FORMAT,
    query: CLUB_ATHLETES_SQL,
    also: [CLUB_MEETS_SQL, CLUB_STATS_SQL, CLUB_FINALS_SQL],
    params: [clubId],
    encode: (athletes, [meets, rows, finals]) =>
      JSON.stringify({
        athletes,
        meets: meets as ClubMeetRow[],
        stats: clubStats(rows as ClubStatsRow[], finals as FinalRow[]),
      } satisfies ClubPage),
  };
  const scoped = scopedCopy(copy, provinces);
  const { body } = await storedForDataVersion(db, raw, scoped, await readDataVersion(db));
  return JSON.parse(body) as ClubPage;
}
