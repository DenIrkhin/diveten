import { type CompiledQuery, sql } from "kysely";
import type { BookletEvent, ParsedBooklet } from "../src/domain/types.ts";
import type { IngestResponse, IngestSource } from "../src/ingest/types.ts";
import { isCategoryCountClub, normalizeClub } from "../src/match/clubs.ts";
import { normalizeName } from "../src/match/names.ts";
import { buildSexRefreshQuery, createDb, executeBatch } from "./db.ts";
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

export async function storeBookletAtomic(
  d1: D1Database,
  source: IngestSource,
  booklet: ParsedBooklet,
): Promise<IngestResponse> {
  const sha256 = source.sha256.toLowerCase();
  const meetId = `${sha256}:meet`;
  const rawKey = `iss_booklet/${sha256}.pdf`;

  const db = createDb(d1);
  const queries: CompiledQuery[] = [];

  const problemsJson = JSON.stringify(booklet.problems);
  if (new TextEncoder().encode(problemsJson).length > 256 * 1024) {
    throw new PayloadTooLargeError(
      `Source problems JSON parameter exceeds 256 KiB limit: ${new TextEncoder().encode(problemsJson).length} bytes`,
    );
  }

  // 1. Unique source_file INSERT first (for atomic concurrency safety)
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
  );

  // 2. Meet record
  queries.push(
    db
      .insertInto("meet")
      .values({
        id: meetId,
        slug: sha256,
        name: booklet.meet.name,
        city: null,
        venue: booklet.meet.venue || null,
        start_date: booklet.meet.startDate || null,
        end_date: booklet.meet.endDate || null,
        level: null,
        source_file_id: sha256,
      })
      .compile(),
  );

  // 3. Clubs and club aliases
  const clubMap = new Map<
    string,
    { id: string; code: string; name: string; raw_code: string; normalized: string }
  >();

  for (const event of booklet.events) {
    for (const entry of event.entries) {
      if (isCategoryCountClub(entry.club, entry.group, entry.dives.length)) {
        continue;
      }
      const rawTrim = entry.club.trim();
      if (!rawTrim) continue;
      const normalized = normalizeClub(rawTrim);
      if (!clubMap.has(normalized)) {
        clubMap.set(normalized, {
          id: crypto.randomUUID(),
          code: rawTrim,
          name: rawTrim,
          raw_code: rawTrim,
          normalized,
        });
      }
    }
  }

  const clubList = Array.from(clubMap.values());
  if (clubList.length > 0) {
    for (const chunk of chunkJsonArray(clubList)) {
      queries.push(
        sql`INSERT INTO club (id, code, name)
             SELECT json_extract(value, '$.id'), json_extract(value, '$.code'), json_extract(value, '$.name')
             FROM json_each(${chunk})
             WHERE NOT EXISTS (SELECT 1 FROM club_alias WHERE normalized = json_extract(value, '$.normalized'))`.compile(
          db,
        ),
      );
      queries.push(
        sql`INSERT INTO club_alias (club_id, raw_code, normalized)
             SELECT json_extract(value, '$.id'), json_extract(value, '$.raw_code'), json_extract(value, '$.normalized')
             FROM json_each(${chunk})
             WHERE NOT EXISTS (SELECT 1 FROM club_alias WHERE normalized = json_extract(value, '$.normalized'))`.compile(
          db,
        ),
      );
    }
  }

  // 4. Divers and diver aliases
  interface DiverAccumulator {
    rawName: string;
    normalized: string;
    seenF: boolean;
    seenM: boolean;
  }
  const diverMap = new Map<string, DiverAccumulator>();

  for (const event of booklet.events) {
    const isFemale = event.sex === "F";
    const isMale = event.sex === "M";
    for (const entry of event.entries) {
      for (const diverName of entry.divers) {
        const normalized = normalizeName(diverName);
        if (!normalized) continue;
        let acc = diverMap.get(normalized);
        if (!acc) {
          acc = {
            rawName: diverName,
            normalized,
            seenF: isFemale,
            seenM: isMale,
          };
          diverMap.set(normalized, acc);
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
      initial_sex: initialSex,
      observed_sex: observedSex,
    };
  });

  if (diverList.length > 0) {
    for (const chunk of chunkJsonArray(diverList)) {
      queries.push(
        sql`INSERT INTO diver (id, display_name, sex, hidden)
             SELECT json_extract(value, '$.diver_id'), json_extract(value, '$.raw_name'), json_extract(value, '$.initial_sex'), 0
             FROM json_each(${chunk})
             WHERE NOT EXISTS (SELECT 1 FROM diver_alias WHERE normalized = json_extract(value, '$.normalized'))`.compile(
          db,
        ),
      );
      queries.push(
        sql`INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
             SELECT json_extract(value, '$.alias_id'), json_extract(value, '$.diver_id'), json_extract(value, '$.raw_name'), json_extract(value, '$.normalized')
             FROM json_each(${chunk})
             WHERE NOT EXISTS (SELECT 1 FROM diver_alias WHERE normalized = json_extract(value, '$.normalized'))`.compile(
          db,
        ),
      );
    }
  }

  // 5. Events
  const eventRows = booklet.events.map((ev: BookletEvent, i: number) => ({
    id: `${sha256}:event:${i}`,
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
    raw_name: string;
  }
  const entryDiverRows: EntryDiverRow[] = [];

  // 8. Dives
  interface DiveRow {
    e: string;
    r: number;
    c: string;
    h: string | null;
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
    const eventId = `${sha256}:event:${i}`;
    for (let j = 0; j < event.entries.length; j++) {
      const entry = event.entries[j];
      const entryId = `${eventId}:entry:${j}`;

      const rawClubTrim = entry.club.trim();
      const isCatCount = isCategoryCountClub(entry.club, entry.group, entry.dives.length);
      const normalizedClub = isCatCount || !rawClubTrim ? null : normalizeClub(rawClubTrim);

      entryRows.push({
        id: entryId,
        event_id: eventId,
        source_ordinal: j,
        source_line: entry.line,
        group_name: entry.group,
        normalized_club: normalizedClub,
        raw_club: rawClubTrim || null,
        rank: entry.rank,
        carried_total: entry.carriedTotal !== 0 ? entry.carriedTotal : null,
        total: entry.total,
        status: entry.exhibition ? "exhibition" : "ranked",
      });

      for (let p = 0; p < entry.divers.length; p++) {
        entryDiverRows.push({
          entry_id: entryId,
          position: p,
          normalized_name: normalizeName(entry.divers[p]),
          raw_name: entry.divers[p],
        });
      }

      for (const dive of entry.dives) {
        diveRows.push({
          e: entryId,
          r: dive.roundNo,
          c: dive.code,
          h: dive.height ?? null,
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
                  (SELECT club_id FROM club_alias WHERE normalized = json_extract(value, '$.normalized_club')),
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
           JOIN diver_alias da ON da.normalized = json_extract(j.value, '$.normalized_name')`.compile(
        db,
      ),
    );
  }

  for (const chunk of chunkJsonArray(diveRows)) {
    queries.push(
      sql`INSERT INTO dive (entry_id, round_no, code, height, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
           SELECT json_extract(value, '$.e'),
                  CAST(json_extract(value, '$.r') AS INTEGER),
                  json_extract(value, '$.c'),
                  json_extract(value, '$.h'),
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

  // 9. Refresh sex of affected canonical divers from preserved evidence
  const affectedNormalized = diverList.map((d) => d.normalized);
  if (affectedNormalized.length > 0) {
    for (const chunk of chunkJsonArray(affectedNormalized)) {
      const targetSelect = sql`SELECT da.diver_id FROM json_each(${chunk}) j JOIN diver_alias da ON da.normalized = j.value`;
      queries.push(buildSexRefreshQuery(db, targetSelect));
    }
  }

  // Reject prepared batch over 40 statements
  if (queries.length > 40) {
    throw new PayloadTooLargeError(`Prepared batch over 40 statements: ${queries.length}`);
  }

  try {
    await executeBatch(d1, queries);
  } catch (error) {
    // Check if source_file already exists (e.g. from a concurrent race)
    const existing = await db
      .selectFrom("source_file")
      .select("id")
      .where("sha256", "=", sha256)
      .executeTakeFirst();
    if (existing?.id) {
      return { status: "skipped", sha256 };
    }
    throw error;
  }

  return {
    status: "ingested",
    sha256,
    events: booklet.events.length,
    entries: entryRows.length,
    dives: diveRows.length,
    problems: booklet.problems.length,
  };
}
