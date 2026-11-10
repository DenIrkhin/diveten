import type { BookletEvent, ParsedBooklet } from "../src/domain/types.ts";
import type { IngestResponse, IngestSource } from "../src/ingest/types.ts";
import { isCategoryCountClub, normalizeClub } from "../src/match/clubs.ts";
import { normalizeName } from "../src/match/names.ts";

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
    const itemBytes = encoder.encode(itemStr).length + 1;
    if (current.length > 0 && currentBytes + itemBytes > maxBytes) {
      chunks.push(JSON.stringify(current));
      current = [item];
      currentBytes = 2 + encoder.encode(itemStr).length;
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

  const statements: D1PreparedStatement[] = [];

  // 1. Unique source_file INSERT first (for atomic concurrency safety)
  statements.push(
    d1
      .prepare(
        `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        sha256,
        source.url,
        sha256,
        source.fetchedAt,
        "iss_booklet",
        source.parserVersion,
        "ingested",
        rawKey,
        JSON.stringify(booklet.problems),
      ),
  );

  // 2. Meet record
  statements.push(
    d1
      .prepare(
        `INSERT INTO meet (id, slug, name, city, venue, start_date, end_date, level, source_file_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        meetId,
        sha256,
        booklet.meet.name,
        null,
        booklet.meet.venue || null,
        booklet.meet.startDate || null,
        booklet.meet.endDate || null,
        null,
        sha256,
      ),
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
      statements.push(
        d1
          .prepare(
            `INSERT INTO club (id, code, name)
             SELECT json_extract(value, '$.id'), json_extract(value, '$.code'), json_extract(value, '$.name')
             FROM json_each(?)
             WHERE NOT EXISTS (SELECT 1 FROM club_alias WHERE normalized = json_extract(value, '$.normalized'))`,
          )
          .bind(chunk),
      );
      statements.push(
        d1
          .prepare(
            `INSERT INTO club_alias (club_id, raw_code, normalized)
             SELECT json_extract(value, '$.id'), json_extract(value, '$.raw_code'), json_extract(value, '$.normalized')
             FROM json_each(?)
             WHERE NOT EXISTS (SELECT 1 FROM club_alias WHERE normalized = json_extract(value, '$.normalized'))`,
          )
          .bind(chunk),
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
      statements.push(
        d1
          .prepare(
            `INSERT INTO diver (id, display_name, sex, hidden)
             SELECT json_extract(value, '$.diver_id'), json_extract(value, '$.raw_name'), json_extract(value, '$.initial_sex'), 0
             FROM json_each(?)
             WHERE NOT EXISTS (SELECT 1 FROM diver_alias WHERE normalized = json_extract(value, '$.normalized'))`,
          )
          .bind(chunk),
      );
      statements.push(
        d1
          .prepare(
            `INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
             SELECT json_extract(value, '$.alias_id'), json_extract(value, '$.diver_id'), json_extract(value, '$.raw_name'), json_extract(value, '$.normalized')
             FROM json_each(?)
             WHERE NOT EXISTS (SELECT 1 FROM diver_alias WHERE normalized = json_extract(value, '$.normalized'))`,
          )
          .bind(chunk),
      );
      statements.push(
        d1
          .prepare(
            `UPDATE diver
             SET sex = 'X'
             WHERE id IN (
               SELECT da.diver_id
               FROM json_each(?) j
               JOIN diver_alias da ON da.normalized = json_extract(j.value, '$.normalized')
               JOIN diver d ON d.id = da.diver_id
               WHERE (d.sex = 'F' AND json_extract(j.value, '$.observed_sex') = 'M')
                  OR (d.sex = 'M' AND json_extract(j.value, '$.observed_sex') = 'F')
                  OR (d.sex IN ('F', 'M') AND json_extract(j.value, '$.observed_sex') = 'X')
             )`,
          )
          .bind(chunk),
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
    statements.push(
      d1
        .prepare(
          `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round, judges)
           SELECT json_extract(value, '$.id'), json_extract(value, '$.meet_id'),
                  CAST(json_extract(value, '$.source_ordinal') AS INTEGER),
                  CAST(json_extract(value, '$.source_line') AS INTEGER),
                  json_extract(value, '$.title'), json_extract(value, '$.sex'),
                  json_extract(value, '$.age_group'), json_extract(value, '$.apparatus'),
                  json_extract(value, '$.round'), CAST(json_extract(value, '$.judges') AS INTEGER)
           FROM json_each(?)`,
        )
        .bind(chunk),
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
    statements.push(
      d1
        .prepare(
          `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status)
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
           FROM json_each(?)`,
        )
        .bind(chunk),
    );
  }

  for (const chunk of chunkJsonArray(entryDiverRows)) {
    statements.push(
      d1
        .prepare(
          `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name)
           SELECT json_extract(value, '$.entry_id'),
                  CAST(json_extract(value, '$.position') AS INTEGER),
                  da.diver_id, da.id,
                  json_extract(value, '$.raw_name')
           FROM json_each(?) j
           JOIN diver_alias da ON da.normalized = json_extract(j.value, '$.normalized_name')`,
        )
        .bind(chunk),
    );
  }

  for (const chunk of chunkJsonArray(diveRows)) {
    statements.push(
      d1
        .prepare(
          `INSERT INTO dive (entry_id, round_no, code, height, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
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
           FROM json_each(?)`,
        )
        .bind(chunk),
    );
  }

  // Reject prepared batch over 40 statements
  if (statements.length > 40) {
    throw new PayloadTooLargeError(`Prepared batch over 40 statements: ${statements.length}`);
  }

  try {
    await d1.batch(statements);
  } catch (error) {
    // Check if source_file already exists (e.g. from a concurrent race)
    const existing = await d1
      .prepare("SELECT id FROM source_file WHERE sha256 = ?")
      .bind(sha256)
      .first<{ id: string }>();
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
