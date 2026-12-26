import { type CompiledQuery, type Kysely, type RawBuilder, sql } from "kysely";
import { clubHome, isNationalMeet, meetProvince, type Province } from "../src/domain/province.ts";
import type { BookletEntry, BookletEvent, ParsedBooklet } from "../src/domain/types.ts";
import { compareParserVersions, resultsFingerprint } from "../src/ingest/booklet.ts";
import { countPlannedBookletRows, INGEST_REQUEST_ROW_CEILING } from "../src/ingest/budget.ts";
import type { IngestResponse, IngestSource } from "../src/ingest/types.ts";
import { isCategoryCountClub, normalizeClub, withoutTierMark } from "../src/match/clubs.ts";
import { normalizeName } from "../src/match/names.ts";
import {
  buildSexRefreshQuery,
  createDb,
  type Database,
  executeBatch,
  resultsChanged,
  sumRowsWritten,
} from "./db.ts";
export class PayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

export function chunkJsonArray<T>(items: T[], maxBytes = 256 * 1024): string[] {
  if (items.length === 0) return [];
  const chunks: string[] = [];
  let current: T[] = [];
  let currentBytes = 2; // "[]"
  const encoder = new TextEncoder();

  for (const item of items) {
    const itemStr = JSON.stringify(item);
    const itemRawBytes = encoder.encode(itemStr).length;
    if (itemRawBytes + 2 > maxBytes) {
      throw new PayloadTooLargeError(
        `Indivisible item exceeds maximum JSON parameter size of ${maxBytes} bytes: ${itemRawBytes + 2} bytes`,
      );
    }
    const itemBytes = itemRawBytes + 1;
    if (current.length > 0 && currentBytes + itemBytes > maxBytes) {
      chunks.push(JSON.stringify(current));
      current = [item];
      currentBytes = 2 + itemRawBytes;
    } else {
      current.push(item);
      currentBytes += itemBytes;
    }
  }

  if (current.length > 0) {
    chunks.push(JSON.stringify(current));
  }

  return chunks;
}

/** The stored state no longer matches what the request read first; nothing was written. */
export class StoreConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreConflictError";
  }
}

/** The booklet plans more table rows than one request may write; detected before compiling or by the in-batch guard. Nothing was written. */
export class IngestRequestRowCeilingError extends Error {
  constructor() {
    super(`Ingest request exceeds ${INGEST_REQUEST_ROW_CEILING} planned rows`);
    this.name = "IngestRequestRowCeilingError";
  }
}

export interface StoreOptions {
  /** The caller asks to re-read a stored file: only an older stored parser version is replaced. */
  reread?: boolean;
}

const MAX_BATCH_STATEMENTS = 40;

interface ResultStatements {
  queries: CompiledQuery[];
  /** Normalized names whose divers get a sex refresh. */
  normalizedNames: string[];
  entries: number;
  dives: number;
}

/**
 * The province whose names each diver of each entry is matched among: the entry club's home; else
 * the home of a listed club the booklet prints beside the same name; else the meet's province, or
 * null at a national meet, where the name joins the diver already stored under it (Quebec's first).
 */
function diverPools(booklet: ParsedBooklet, meet: Province) {
  // A label naming two clubs (a synchro pair) says nothing about one diver's home.
  const entryHome = (entry: BookletEntry) =>
    entry.club.includes(",") ? null : clubHome(withoutTierMark(entry.club));
  const homes = new Map<string, Province>();
  for (const event of booklet.events) {
    for (const entry of event.entries) {
      const home = entryHome(entry);
      if (home === null) continue;
      for (const name of entry.divers) {
        const normalized = normalizeName(name);
        if (homes.get(normalized) !== "QC") homes.set(normalized, home);
      }
    }
  }
  const fallback = isNationalMeet(booklet.meet.name) ? null : meet;
  return (entry: BookletEntry, normalized: string): Province | null =>
    entryHome(entry) ?? homes.get(normalized) ?? fallback;
}

/** The province each diver and club name already has in the meets a re-read replaces. */
interface HeldNames {
  divers: ReadonlyMap<string, Province>;
  clubs: ReadonlyMap<string, Province>;
}

const NOTHING_HELD: HeldNames = { divers: new Map(), clubs: new Map() };

/** Each name's province; a name those meets hold in two provinces says nothing. */
function soleProvinces(rows: Array<{ normalized: string; province: Province }>) {
  const found = new Map<string, Province | null>();
  for (const { normalized, province } of rows) {
    const seen = found.get(normalized);
    found.set(normalized, seen === undefined || seen === province ? province : null);
  }
  return new Map([...found].filter((entry): entry is [string, Province] => entry[1] !== null));
}

/**
 * Club, diver, event, entry, entry-diver and dive inserts for one parsed booklet. Result ids start
 * with `slug`; divers and clubs are matched through their current aliases of one province, never
 * recreated. A re-read keeps the diver or club who held a name in the meet (`held`), so one who has
 * changed province since is not split.
 */
function buildResultStatements(
  db: Kysely<Database>,
  booklet: ParsedBooklet,
  province: Province,
  slug: string,
  meetId: string,
  oldAliasIds: string[] = [],
  held: HeldNames = NOTHING_HELD,
): ResultStatements {
  const queries: CompiledQuery[] = [];
  // Keyed like the stored club: the print without its tier mark.
  const clubPool = (rawClub: string) => {
    const club = withoutTierMark(rawClub);
    return held.clubs.get(normalizeClub(club)) ?? clubHome(club) ?? province;
  };
  // Rows carry `p` only when their province is not the meet's ("*": any), so a meet at home adds
  // no bytes to the chunks.
  const sent = (pool: Province | null) => (pool === province ? undefined : (pool ?? "*"));
  // True of a diver_alias row in the province `value.p` names.
  const inPool = (p: RawBuilder<unknown>) =>
    sql`(${p} = '*' OR province = COALESCE(${p}, ${province}))`;

  // 3. Clubs and club aliases
  const clubMap = new Map<
    string,
    {
      id: string;
      code: string;
      name: string;
      raw_code: string;
      normalized: string;
      p: string | undefined;
    }
  >();

  for (const event of booklet.events) {
    // A team's name is kept as the entry's printed label, not as a club.
    if (event.apparatus === "team") continue;
    for (const entry of event.entries) {
      if (
        isCategoryCountClub(
          entry.club,
          entry.group,
          entry.dives.length > 0 ? entry.dives.length : null,
        )
      ) {
        continue;
      }
      // The entry keeps the print; the club is stored without its tier mark.
      const club = withoutTierMark(entry.club);
      if (!club) continue;
      const normalized = normalizeClub(club);
      if (!clubMap.has(normalized)) {
        clubMap.set(normalized, {
          id: crypto.randomUUID(),
          code: club,
          name: club,
          raw_code: club,
          normalized,
          p: sent(clubPool(club)),
        });
      }
    }
  }

  const clubList = Array.from(clubMap.values());
  if (clubList.length > 0) {
    for (const chunk of chunkJsonArray(clubList)) {
      queries.push(
        sql`INSERT INTO club (id, code, name, province)
             SELECT json_extract(value, '$.id'), json_extract(value, '$.code'), json_extract(value, '$.name'), COALESCE(json_extract(value, '$.p'), ${province})
             FROM json_each(${chunk})
             WHERE NOT EXISTS (SELECT 1 FROM club_alias WHERE normalized = json_extract(value, '$.normalized') AND province = COALESCE(json_extract(value, '$.p'), ${province}))`.compile(
          db,
        ),
      );
      queries.push(
        sql`INSERT INTO club_alias (club_id, raw_code, normalized, province)
             SELECT json_extract(value, '$.id'), json_extract(value, '$.raw_code'), json_extract(value, '$.normalized'), COALESCE(json_extract(value, '$.p'), ${province})
             FROM json_each(${chunk})
             WHERE NOT EXISTS (SELECT 1 FROM club_alias WHERE normalized = json_extract(value, '$.normalized') AND province = COALESCE(json_extract(value, '$.p'), ${province}))`.compile(
          db,
        ),
      );
    }
  }

  // 4. Divers and diver aliases
  interface DiverAccumulator {
    rawName: string;
    normalized: string;
    pool: Province | null;
    seenF: boolean;
    seenM: boolean;
  }
  const printedPool = diverPools(booklet, province);
  const poolOf = (entry: BookletEntry, normalized: string) =>
    held.divers.get(normalized) ?? printedPool(entry, normalized);
  const diverMap = new Map<string, DiverAccumulator>();

  for (const event of booklet.events) {
    const isFemale = event.sex === "F";
    const isMale = event.sex === "M";
    for (const entry of event.entries) {
      for (const diverName of entry.divers) {
        const normalized = normalizeName(diverName);
        if (!normalized) continue;
        const pool = poolOf(entry, normalized);
        const key = `${pool} ${normalized}`;
        let acc = diverMap.get(key);
        if (!acc) {
          acc = {
            rawName: diverName,
            normalized,
            pool,
            seenF: isFemale,
            seenM: isMale,
          };
          diverMap.set(key, acc);
        } else {
          if (isFemale) acc.seenF = true;
          if (isMale) acc.seenM = true;
        }
      }
    }
  }

  const diverList = Array.from(diverMap.values()).map((acc) => {
    let observedSex: "F" | "M" | "X" | null = null;
    if (acc.seenF && !acc.seenM) observedSex = "F";
    else if (acc.seenM && !acc.seenF) observedSex = "M";
    else if (acc.seenF && acc.seenM) observedSex = "X";

    const initialSex: "F" | "M" | "X" = observedSex ?? "X";
    return {
      alias_id: crypto.randomUUID(),
      diver_id: crypto.randomUUID(),
      raw_name: acc.rawName,
      normalized: acc.normalized,
      p: sent(acc.pool),
      initial_sex: initialSex,
      observed_sex: observedSex,
    };
  });

  if (diverList.length > 0) {
    // A diver this insert creates in a meet that held a hidden athlete is created hidden, flagged
    // for /admin/status. Read inside the batch, from the current owner of each old alias, so an
    // admin hide or merge between the read and the write still counts. The new-file path passes
    // no ids (its meet starts unpublished).
    const heldHidden = chunkJsonArray(oldAliasIds).map(
      (chunk) =>
        sql`EXISTS (SELECT 1 FROM json_each(${chunk}) j JOIN diver_alias da ON da.id = j.value JOIN diver d ON d.id = da.diver_id WHERE d.hidden = 1)`,
    );
    // So is a new diver whose name a hidden athlete of another province has: it may be them.
    heldHidden.push(
      sql`EXISTS (SELECT 1 FROM diver_alias ha JOIN diver hd ON hd.id = ha.diver_id WHERE ha.normalized = json_extract(value, '$.normalized') AND hd.hidden = 1)`,
    );
    const flag = sql`CASE WHEN ${sql.join(heldHidden, sql` OR `)} THEN 1 ELSE 0 END`;
    const stored = sql`EXISTS (SELECT 1 FROM diver_alias WHERE normalized = json_extract(value, '$.normalized') AND ${inPool(sql`json_extract(value, '$.p')`)})`;
    // A new diver's province: a name joining any province is created in Quebec's.
    const created = sql`CASE json_extract(value, '$.p') WHEN '*' THEN 'QC' ELSE COALESCE(json_extract(value, '$.p'), ${province}) END`;
    for (const chunk of chunkJsonArray(diverList)) {
      queries.push(
        sql`INSERT INTO diver (id, display_name, sex, hidden, hidden_by_reread, province)
             SELECT json_extract(value, '$.diver_id'), json_extract(value, '$.raw_name'), json_extract(value, '$.initial_sex'), ${flag}, ${flag}, ${created}
             FROM json_each(${chunk})
             WHERE NOT ${stored}`.compile(db),
      );
      queries.push(
        sql`INSERT INTO diver_alias (id, diver_id, raw_name, normalized, unmatched, province)
             SELECT json_extract(value, '$.alias_id'), json_extract(value, '$.diver_id'), json_extract(value, '$.raw_name'), json_extract(value, '$.normalized'), 1, ${created}
             FROM json_each(${chunk})
             WHERE NOT ${stored}`.compile(db),
      );
    }
  }

  // 5. Events
  const eventRows = booklet.events.map((ev: BookletEvent, i: number) => ({
    id: `${slug}:event:${i}`,
    meet_id: meetId,
    source_ordinal: i,
    source_line: ev.line,
    title: ev.title,
    sex: ev.sex ?? null,
    age_group: ev.ageGroup,
    apparatus: ev.apparatus ?? null,
    round: ev.round ?? null,
    judges: ev.judges ?? null,
  }));

  for (const chunk of chunkJsonArray(eventRows)) {
    queries.push(
      sql`INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round, judges)
           SELECT json_extract(value, '$.id'), json_extract(value, '$.meet_id'),
                  CAST(json_extract(value, '$.source_ordinal') AS INTEGER),
                  CAST(json_extract(value, '$.source_line') AS INTEGER),
                  json_extract(value, '$.title'), json_extract(value, '$.sex'),
                  json_extract(value, '$.age_group'), json_extract(value, '$.apparatus'),
                  json_extract(value, '$.round'), CAST(json_extract(value, '$.judges') AS INTEGER)
           FROM json_each(${chunk})`.compile(db),
    );
  }

  // 6. Entries
  interface EntryRow {
    id: string;
    event_id: string;
    source_ordinal: number;
    source_line: number;
    group_name: string;
    normalized_club: string | null;
    p: string | undefined;
    raw_club: string | null;
    rank: number | null;
    carried_total: number | null;
    total: number;
    status: string;
  }
  const entryRows: EntryRow[] = [];

  // 7. Entry divers
  interface EntryDiverRow {
    entry_id: string;
    position: number;
    normalized_name: string;
    p: string | undefined;
    raw_name: string;
  }
  const entryDiverRows: EntryDiverRow[] = [];

  // 8. Dives. `dp` lists who did a team dive as entry_diver positions; null when every diver did.
  interface DiveRow {
    e: string;
    r: number;
    c: string;
    h: string | null;
    dp: string | null;
    d: number;
    s: string;
    p: number | null;
    pt: number;
    rt: number;
    ra: number | null;
    pf: number;
    cs: string;
  }
  const diveRows: DiveRow[] = [];

  for (let i = 0; i < booklet.events.length; i++) {
    const event = booklet.events[i];
    const eventId = `${slug}:event:${i}`;
    for (let j = 0; j < event.entries.length; j++) {
      const entry = event.entries[j];
      const entryId = `${eventId}:entry:${j}`;

      const rawClubTrim = entry.club.trim();
      const isCatCount = isCategoryCountClub(
        entry.club,
        entry.group,
        entry.dives.length > 0 ? entry.dives.length : null,
      );
      const normalizedClub =
        event.apparatus === "team" || isCatCount || !rawClubTrim
          ? null
          : normalizeClub(withoutTierMark(rawClubTrim));

      entryRows.push({
        id: entryId,
        event_id: eventId,
        source_ordinal: j,
        source_line: entry.line,
        group_name: entry.group,
        normalized_club: normalizedClub,
        p: sent(clubPool(rawClubTrim)),
        raw_club: rawClubTrim || null,
        rank: entry.rank,
        carried_total: entry.carriedTotal !== 0 ? entry.carriedTotal : null,
        total: entry.total,
        status: entry.status,
      });

      for (let p = 0; p < entry.divers.length; p++) {
        const normalized = normalizeName(entry.divers[p]);
        entryDiverRows.push({
          entry_id: entryId,
          position: p,
          normalized_name: normalized,
          p: sent(poolOf(entry, normalized)),
          raw_name: entry.divers[p],
        });
      }

      for (const dive of entry.dives) {
        diveRows.push({
          e: entryId,
          r: dive.roundNo,
          c: dive.code,
          h: dive.height ?? null,
          dp: dive.diverIndexes.length > 0 ? JSON.stringify(dive.diverIndexes) : null,
          d: dive.dd,
          s: JSON.stringify(dive.scores),
          p: dive.penalty !== 0 ? dive.penalty : null,
          pt: dive.points,
          rt: dive.runningTotal,
          ra: dive.rankAfter,
          pf: dive.performed ? 1 : 0,
          cs: dive.check,
        });
      }
    }
  }

  for (const chunk of chunkJsonArray(entryRows)) {
    queries.push(
      sql`INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status)
           SELECT json_extract(value, '$.id'), json_extract(value, '$.event_id'),
                  CAST(json_extract(value, '$.source_ordinal') AS INTEGER),
                  CAST(json_extract(value, '$.source_line') AS INTEGER),
                  json_extract(value, '$.group_name'),
                  (SELECT club_id FROM club_alias WHERE normalized = json_extract(value, '$.normalized_club') AND province = COALESCE(json_extract(value, '$.p'), ${province})),
                  json_extract(value, '$.raw_club'),
                  CAST(json_extract(value, '$.rank') AS INTEGER),
                  CAST(json_extract(value, '$.carried_total') AS REAL),
                  CAST(json_extract(value, '$.total') AS REAL),
                  json_extract(value, '$.status')
           FROM json_each(${chunk})`.compile(db),
    );
  }

  for (const chunk of chunkJsonArray(entryDiverRows)) {
    queries.push(
      sql`INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name)
           SELECT json_extract(value, '$.entry_id'),
                  CAST(json_extract(value, '$.position') AS INTEGER),
                  da.diver_id, da.id,
                  json_extract(value, '$.raw_name')
           FROM json_each(${chunk}) j
           JOIN diver_alias da ON da.id = (
             SELECT id FROM diver_alias
             WHERE normalized = json_extract(j.value, '$.normalized_name')
               AND ${inPool(sql`json_extract(j.value, '$.p')`)}
             ORDER BY province <> 'QC', province LIMIT 1)`.compile(db),
    );
  }

  for (const chunk of chunkJsonArray(diveRows)) {
    queries.push(
      sql`INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
           SELECT json_extract(value, '$.e'),
                  CAST(json_extract(value, '$.r') AS INTEGER),
                  json_extract(value, '$.c'),
                  json_extract(value, '$.h'),
                  json_extract(value, '$.dp'),
                  CAST(json_extract(value, '$.d') AS REAL),
                  json_extract(value, '$.s'),
                  CAST(json_extract(value, '$.p') AS REAL),
                  CAST(json_extract(value, '$.pt') AS REAL),
                  CAST(json_extract(value, '$.rt') AS REAL),
                  CAST(json_extract(value, '$.ra') AS INTEGER),
                  CAST(json_extract(value, '$.pf') AS INTEGER),
                  json_extract(value, '$.cs')
           FROM json_each(${chunk})`.compile(db),
    );
  }

  return {
    queries,
    normalizedNames: [...new Set(diverList.map((d) => d.normalized))],
    entries: entryRows.length,
    dives: diveRows.length,
  };
}

interface MeetState {
  id: string;
  slug: string;
  published: number;
  results_fingerprint: string | null;
}

/** Earliest original fetch time among the files a meet holds, then its slug, decides the survivor. */
function earlierMeet(
  a: { meet: MeetState; firstFetchedAt: string },
  b: { meet: MeetState; firstFetchedAt: string },
): MeetState {
  const left = Date.parse(a.firstFetchedAt);
  const right = Date.parse(b.firstFetchedAt);
  let order = 0;
  if (Number.isFinite(left) && Number.isFinite(right)) order = left - right;
  else if (a.firstFetchedAt !== b.firstFetchedAt)
    order = a.firstFetchedAt < b.firstFetchedAt ? -1 : 1;
  if (order === 0) order = a.meet.slug < b.meet.slug ? -1 : a.meet.slug > b.meet.slug ? 1 : 0;
  return order <= 0 ? a.meet : b.meet;
}

function isStaleStateError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("NOT NULL constraint failed: source_file.parser_version") ||
    message.includes("NOT NULL constraint failed: meet_source.meet_id") ||
    message.includes("UNIQUE constraint failed: meet.results_fingerprint") ||
    message.includes("UNIQUE constraint failed: meet_source.source_file_id") ||
    message.includes("UNIQUE constraint failed: source_file.")
  );
}

export async function storeBookletAtomic(
  d1: D1Database,
  source: IngestSource,
  booklet: ParsedBooklet,
  options: StoreOptions = {},
): Promise<IngestResponse> {
  const sha256 = source.sha256.toLowerCase();
  const reread = options.reread === true;
  const rawKey = `iss_booklet/${sha256}.pdf`;
  const db = createDb(d1);
  const province = meetProvince(booklet.meet, source.url);

  const problemsJson = JSON.stringify(booklet.problems);
  if (new TextEncoder().encode(problemsJson).length > 256 * 1024) {
    throw new PayloadTooLargeError(
      `Source problems JSON parameter exceeds 256 KiB limit: ${new TextEncoder().encode(problemsJson).length} bytes`,
    );
  }

  const fingerprint = await resultsFingerprint(booklet);
  const datesFromPrint = booklet.meet.datesFromPrintStamps === true ? 1 : 0;
  const stored = await db
    .selectFrom("source_file")
    .select("parser_version")
    .where("sha256", "=", sha256)
    .executeTakeFirst();

  if (stored !== undefined) {
    if (!reread || compareParserVersions(stored.parser_version, source.parserVersion) >= 0) {
      return { status: "skipped", sha256, rowsWritten: 0 };
    }
  } else if (reread) {
    throw new StoreConflictError("Cannot re-read a source that is not stored");
  }

  const matching = await db
    .selectFrom("meet")
    .select(["id", "slug", "published", "results_fingerprint"])
    .where("results_fingerprint", "=", fingerprint)
    .executeTakeFirst();

  const queries: CompiledQuery[] = [];
  let slug = sha256;
  let meetId = `${sha256}:meet`;
  let operation: "inserted" | "reread" | "linked" = "inserted";
  let results: ResultStatements | null = null;
  // Alias IDs, not diver IDs: a concurrent admin merge can move an alias to another diver.
  let oldAliasIds: string[] = [];
  // The meets whose result rows this batch replaces: none for a linked file or a re-read whose results did not change.
  let touchedMeets: string[] = [];

  if (stored === undefined && matching !== undefined) {
    // 2. New file, results already stored: record the file against that meet and stop.
    operation = "linked";
    queries.push(
      db
        .insertInto("source_file")
        .values({
          id: sha256,
          url: source.url,
          sha256,
          fetched_at: source.fetchedAt,
          kind: "iss_booklet",
          parser_version: source.parserVersion,
          status: "ingested",
          raw_key: rawKey,
          problems: problemsJson,
        })
        .compile(),
      // A NULL meet_id aborts the batch when the matching meet is gone or changed.
      sql`INSERT INTO meet_source (meet_id, source_file_id)
          VALUES ((SELECT id FROM meet WHERE id = ${matching.id} AND results_fingerprint = ${fingerprint}), ${sha256})`.compile(
        db,
      ),
    );
  } else if (stored === undefined) {
    // 1. New file, new results.
    touchedMeets = [meetId];
    if (countPlannedBookletRows(booklet).incomingRows + 5 > INGEST_REQUEST_ROW_CEILING) {
      throw new IngestRequestRowCeilingError();
    }
    results = buildResultStatements(db, booklet, province, slug, meetId);
    queries.push(
      db
        .insertInto("source_file")
        .values({
          id: sha256,
          url: source.url,
          sha256,
          fetched_at: source.fetchedAt,
          kind: "iss_booklet",
          parser_version: source.parserVersion,
          status: "ingested",
          raw_key: rawKey,
          problems: problemsJson,
        })
        .compile(),
      db
        .insertInto("meet")
        .values({
          id: meetId,
          slug,
          name: booklet.meet.name,
          city: null,
          venue: booklet.meet.venue || null,
          start_date: booklet.meet.startDate || null,
          end_date: booklet.meet.endDate || null,
          level: null,
          source_file_id: sha256,
          results_fingerprint: fingerprint,
          dates_from_print: datesFromPrint,
          province,
        })
        .compile(),
      db.insertInto("meet_source").values({ meet_id: meetId, source_file_id: sha256 }).compile(),
      ...results.queries,
    );
  } else {
    // 3-5. Stored file, older parser version, explicit re-read.
    operation = "reread";
    const own = await db
      .selectFrom("meet_source as ms")
      .innerJoin("meet as m", "m.id", "ms.meet_id")
      .select(["m.id", "m.slug", "m.published", "m.results_fingerprint"])
      .where("ms.source_file_id", "=", sha256)
      .executeTakeFirst();
    if (own === undefined) {
      throw new StoreConflictError("Stored source has no meet association");
    }
    const other = matching !== undefined && matching.id !== own.id ? matching : undefined;
    const guard = sql`UPDATE source_file
      SET parser_version = CASE WHEN
            parser_version = ${stored.parser_version}
            AND (SELECT meet_id FROM meet_source WHERE source_file_id = ${sha256}) IS ${own.id}
            AND (SELECT results_fingerprint FROM meet WHERE id = ${own.id}) IS ${own.results_fingerprint}
            AND (SELECT id FROM meet WHERE results_fingerprint = ${fingerprint}) IS ${matching?.id ?? null}
          THEN ${source.parserVersion} ELSE NULL END,
          problems = ${problemsJson}
      WHERE id = ${sha256}`.compile(db);
    queries.push(guard);

    if (matching?.id === own.id) {
      // 5. The meet already holds this exact result set: only the file's parse record changes, and the
      // print-date flag when this file is the one the meet takes its dates from and it was not edited.
      queries.push(
        sql`UPDATE meet SET dates_from_print = ${datesFromPrint}
            WHERE id = ${own.id} AND source_file_id = ${sha256} AND edited = 0
              AND dates_from_print <> ${datesFromPrint}`.compile(db),
        sql`UPDATE meet SET province = ${province}
            WHERE id = ${own.id} AND source_file_id = ${sha256} AND province <> ${province}`.compile(
          db,
        ),
      );
    } else {
      let survivor = own;
      let loser: MeetState | undefined;
      if (other !== undefined) {
        const first = async (meet: MeetState) => {
          const row = await db
            .selectFrom("meet_source as ms")
            .innerJoin("source_file as sf", "sf.id", "ms.source_file_id")
            .select(sql<string>`MIN(sf.fetched_at)`.as("first"))
            .where("ms.meet_id", "=", meet.id)
            .executeTakeFirst();
          return { meet, firstFetchedAt: row?.first ?? "" };
        };
        const winner = earlierMeet(await first(own), await first(other));
        survivor = winner.id === own.id ? own : other;
        loser = winner.id === own.id ? other : own;
      }
      const affected = loser === undefined ? [survivor.id] : [survivor.id, loser.id];
      touchedMeets = affected;
      slug = survivor.slug;
      meetId = survivor.id;
      const oldAliases = await db
        .selectFrom("entry_diver as ed")
        .innerJoin("entry as en", "en.id", "ed.entry_id")
        .innerJoin("event as ev", "ev.id", "en.event_id")
        .innerJoin("diver_alias as da", "da.id", "ed.alias_id")
        .select(["ed.alias_id", "da.normalized", "da.province"])
        .distinct()
        .where("ev.meet_id", "in", affected)
        .execute();
      oldAliasIds = oldAliases.map((row) => row.alias_id);
      const oldClubs = await db
        .selectFrom("entry as en")
        .innerJoin("event as ev", "ev.id", "en.event_id")
        .innerJoin("club_alias as ca", "ca.club_id", "en.club_id")
        .select(["ca.normalized", "ca.province"])
        .distinct()
        .where("ev.meet_id", "in", affected)
        .execute();
      const held = { divers: soleProvinces(oldAliases), clubs: soleProvinces(oldClubs) };
      // The guard also pins the loser's fingerprint through the matching-meet check above.
      const entryIds = sql`SELECT en.id FROM entry en JOIN event ev ON ev.id = en.event_id WHERE ev.meet_id IN (${sql.join(affected)})`;
      const fixedPlanned =
        countPlannedBookletRows(booklet).incomingRows +
        oldAliasIds.length +
        (loser === undefined ? 4 : 6);
      if (fixedPlanned > INGEST_REQUEST_ROW_CEILING) throw new IngestRequestRowCeilingError();
      // Planned rows plus the rows about to be deleted, counted inside the batch against the stored
      // state; over the ceiling the CHECK aborts the whole batch. It writes nothing when it fits.
      queries.unshift(
        sql`INSERT INTO ingest_row_ceiling_guard (over)
            SELECT 1 WHERE ${fixedPlanned}
              + (SELECT count(*) FROM dive WHERE entry_id IN (${entryIds}))
              + (SELECT count(*) FROM entry_diver WHERE entry_id IN (${entryIds}))
              + (SELECT count(*) FROM entry WHERE event_id IN (SELECT id FROM event WHERE meet_id IN (${sql.join(affected)})))
              + (SELECT count(*) FROM event WHERE meet_id IN (${sql.join(affected)}))
              + ${loser === undefined ? sql`0` : sql`(SELECT count(*) FROM meet_source WHERE meet_id = ${loser.id})`}
              > ${INGEST_REQUEST_ROW_CEILING}`.compile(db),
      );
      queries.push(
        sql`DELETE FROM dive WHERE entry_id IN (${entryIds})`.compile(db),
        sql`DELETE FROM entry_diver WHERE entry_id IN (${entryIds})`.compile(db),
        sql`DELETE FROM entry WHERE event_id IN (SELECT id FROM event WHERE meet_id IN (${sql.join(affected)}))`.compile(
          db,
        ),
        sql`DELETE FROM event WHERE meet_id IN (${sql.join(affected)})`.compile(db),
      );
      if (loser !== undefined) {
        queries.push(
          // Publication and an /admin edit are read here, inside the batch, so a concurrent admin
          // change is not lost. The edited meet's name, venue, dates and print-date flag win; when both or neither
          // were edited, the survivor keeps its own. City and level are set only in /admin (ingest
          // writes neither), so a value on either meet survives, the edited meet's first.
          sql`UPDATE meet
              SET published = (SELECT MAX(published) FROM meet WHERE id IN (${survivor.id}, ${loser.id})),
                  kept_public = (SELECT MAX(kept_public) FROM meet WHERE id IN (${survivor.id}, ${loser.id})),
                  (name, venue, start_date, end_date, edited, dates_from_print) = (
                    SELECT name, venue, start_date, end_date, edited, dates_from_print FROM meet
                    WHERE id IN (${survivor.id}, ${loser.id})
                    ORDER BY edited DESC, id = ${survivor.id} DESC
                    LIMIT 1),
                  city = (
                    SELECT city FROM meet
                    WHERE id IN (${survivor.id}, ${loser.id}) AND city IS NOT NULL
                    ORDER BY edited DESC, id = ${survivor.id} DESC
                    LIMIT 1),
                  level = (
                    SELECT level FROM meet
                    WHERE id IN (${survivor.id}, ${loser.id}) AND level IS NOT NULL
                    ORDER BY edited DESC, id = ${survivor.id} DESC
                    LIMIT 1)
              WHERE id = ${survivor.id}`.compile(db),
          sql`UPDATE meet_source SET meet_id = ${survivor.id} WHERE meet_id = ${loser.id}`.compile(
            db,
          ),
          sql`DELETE FROM meet WHERE id = ${loser.id}`.compile(db),
        );
      }
      queries.push(
        // An edited meet keeps the name, venue, dates and print-date flag set in /admin; its results
        // still change.
        sql`UPDATE meet
            SET name = CASE WHEN edited = 1 THEN name ELSE ${booklet.meet.name} END,
                venue = CASE WHEN edited = 1 THEN venue ELSE ${booklet.meet.venue || null} END,
                start_date = CASE WHEN edited = 1 THEN start_date ELSE ${booklet.meet.startDate || null} END,
                end_date = CASE WHEN edited = 1 THEN end_date ELSE ${booklet.meet.endDate || null} END,
                dates_from_print = CASE WHEN edited = 1 THEN dates_from_print ELSE ${datesFromPrint} END,
                results_fingerprint = ${fingerprint}, source_file_id = ${sha256},
                province = ${province}
            WHERE id = ${survivor.id}`.compile(db),
      );
      results = buildResultStatements(db, booklet, province, slug, meetId, oldAliasIds, held);
      queries.push(...results.queries);
    }
  }

  // Refresh derived sex from preserved evidence: new names, and divers whose entries went away.
  if (results !== null) {
    for (const chunk of chunkJsonArray(results.normalizedNames)) {
      const targetSelect = sql`SELECT da.diver_id FROM json_each(${chunk}) j JOIN diver_alias da ON da.normalized = j.value`;
      queries.push(buildSexRefreshQuery(db, targetSelect));
    }
    // The current owner of each old alias is resolved inside the batch, after any admin merge.
    for (const chunk of chunkJsonArray(oldAliasIds)) {
      const ownerSelect = sql`SELECT da.diver_id FROM json_each(${chunk}) j JOIN diver_alias da ON da.id = j.value`;
      queries.push(buildSexRefreshQuery(db, ownerSelect));
    }
  }

  // Reject prepared batch over 40 statements (the two bookkeeping statements come on top)
  if (queries.length > MAX_BATCH_STATEMENTS) {
    throw new PayloadTooLargeError(`Prepared batch over 40 statements: ${queries.length}`);
  }

  let batch: D1Result[];
  try {
    batch = await executeBatch(d1, [
      ...queries,
      ...resultsChanged(db, { meets: touchedMeets }, { alsoVersion: true }),
    ]);
  } catch (error) {
    const fresh = await db
      .selectFrom("source_file as sf")
      .leftJoin("meet_source as ms", "ms.source_file_id", "sf.id")
      .select(["sf.parser_version", "ms.meet_id"])
      .where("sf.sha256", "=", sha256)
      .executeTakeFirst();
    if (fresh !== undefined && fresh.meet_id !== null) {
      // A concurrent request committed the same source first.
      const done = reread
        ? compareParserVersions(fresh.parser_version, source.parserVersion) >= 0
        : true;
      if (done) return { status: "skipped", sha256, rowsWritten: 0 };
    }
    if (
      error instanceof Error &&
      error.message.includes("CHECK constraint failed: ingest_request_row_ceiling")
    ) {
      throw new IngestRequestRowCeilingError();
    }
    if (isStaleStateError(error)) {
      throw new StoreConflictError("Stored state changed while the booklet was being written");
    }
    throw error;
  }

  return {
    status: "ingested",
    sha256,
    events: booklet.events.length,
    entries: results?.entries ?? booklet.events.reduce((n, e) => n + e.entries.length, 0),
    dives:
      results?.dives ??
      booklet.events.reduce((n, e) => n + e.entries.reduce((m, en) => m + en.dives.length, 0), 0),
    problems: booklet.problems.length,
    operation,
    // The last two results are the results-version bump and its change row, not the booklet's own rows.
    rowsWritten: sumRowsWritten(batch.slice(0, -2)),
  };
}
