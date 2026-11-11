import type { EventTable } from "../db.ts";

const NOT_HIDDEN =
  "NOT EXISTS (SELECT 1 FROM entry_diver hx JOIN diver hd ON hd.id = hx.diver_id WHERE hx.entry_id = en.id AND hd.hidden = 1)";

export interface PublishedMeetRow {
  slug: string;
  name: string;
  venue: string | null;
  start_date: string | null;
  end_date: string | null;
}

export interface PublishedMeetDetail extends PublishedMeetRow {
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
}

export interface EventDetail extends EventRow {
  id: string;
}

export interface EntryRow {
  id: string;
  source_ordinal: number;
  rank: number | null;
  total: number;
  carried_total: number | null;
  status: "ranked" | "exhibition";
  club: string | null;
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
  status: "ranked" | "exhibition";
  club: string | null;
}

export async function listPublishedMeets(db: D1Database): Promise<PublishedMeetRow[]> {
  const res = await db
    .prepare(
      "SELECT slug, name, venue, start_date, end_date FROM meet WHERE published = 1 ORDER BY start_date IS NULL, start_date DESC, name",
    )
    .all<PublishedMeetRow>();
  return res.results;
}

export async function getPublishedMeet(
  db: D1Database,
  slug: string,
): Promise<PublishedMeetDetail | null> {
  return db
    .prepare(
      "SELECT m.id, m.slug, m.name, m.venue, m.start_date, m.end_date, sf.url AS source_url FROM meet m JOIN source_file sf ON sf.id = m.source_file_id WHERE m.slug = ?1 AND m.published = 1",
    )
    .bind(slug)
    .first<PublishedMeetDetail>();
}

export async function listEvents(db: D1Database, meetId: string): Promise<EventRow[]> {
  const res = await db
    .prepare(
      "SELECT source_ordinal, title, sex, age_group, apparatus, round FROM event WHERE meet_id = ?1 ORDER BY source_ordinal",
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

export async function listVisibleEntries(db: D1Database, eventId: string): Promise<EntryRow[]> {
  const res = await db
    .prepare(
      `SELECT en.id, en.source_ordinal, en.rank, en.total, en.carried_total, en.status, c.code AS club FROM entry en LEFT JOIN club c ON c.id = en.club_id WHERE en.event_id = ?1 AND ${NOT_HIDDEN} ORDER BY en.status = 'exhibition', en.rank IS NULL, en.rank, en.source_ordinal`,
    )
    .bind(eventId)
    .all<EntryRow>();
  return res.results;
}

export async function listEntryDivers(db: D1Database, eventId: string): Promise<EntryDiverRow[]> {
  const res = await db
    .prepare(
      "SELECT ed.entry_id, ed.position, d.id AS diver_id, d.display_name FROM entry_diver ed JOIN diver d ON d.id = ed.diver_id JOIN entry en ON en.id = ed.entry_id WHERE en.event_id = ?1 ORDER BY ed.entry_id, ed.position",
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
      `SELECT en.id, en.source_ordinal, en.rank, en.total, en.carried_total, en.status, c.code AS club FROM entry en LEFT JOIN club c ON c.id = en.club_id WHERE en.event_id = ?1 AND ${NOT_HIDDEN} AND en.source_ordinal = ?2 ORDER BY en.status = 'exhibition', en.rank IS NULL, en.rank, en.source_ordinal`,
    )
    .bind(eventId, ordinal)
    .first<EntryRow>();
}

export async function listDives(db: D1Database, entryId: string): Promise<DiveRow[]> {
  const res = await db
    .prepare(
      "SELECT round_no, code, height, dd, scores, penalty, points, running_total, rank_after, performed FROM dive WHERE entry_id = ?1 ORDER BY round_no",
    )
    .bind(entryId)
    .all<DiveRow>();
  return res.results;
}

export async function searchVisibleDivers(
  db: D1Database,
  pattern: string,
): Promise<DiverSummaryRow[]> {
  const res = await db
    .prepare(
      `SELECT DISTINCT d.id, d.display_name FROM diver d
       JOIN diver_alias da ON da.diver_id = d.id
       WHERE d.hidden = 0 AND da.normalized LIKE ?1 ESCAPE '\\'
         AND EXISTS (SELECT 1 FROM entry_diver px JOIN entry en ON en.id = px.entry_id
                     JOIN event e ON e.id = en.event_id JOIN meet m ON m.id = e.meet_id
                     WHERE px.diver_id = d.id AND m.published = 1 AND ${NOT_HIDDEN})
       ORDER BY d.display_name LIMIT 51`,
    )
    .bind(pattern)
    .all<DiverSummaryRow>();
  return res.results;
}

export async function getVisibleDiver(db: D1Database, id: string): Promise<DiverSummaryRow | null> {
  return db
    .prepare("SELECT id, display_name FROM diver WHERE id = ?1 AND hidden = 0")
    .bind(id)
    .first<DiverSummaryRow>();
}

export async function listDiverResults(db: D1Database, diverId: string): Promise<DiverResultRow[]> {
  const res = await db
    .prepare(
      `SELECT m.slug, m.name, m.start_date, m.end_date,
              e.source_ordinal AS event_ordinal, e.title, e.sex, e.age_group, e.apparatus, e.round,
              en.source_ordinal AS entry_ordinal, en.rank, en.total, en.status, c.code AS club
       FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id
       JOIN event e ON e.id = en.event_id JOIN meet m ON m.id = e.meet_id
       LEFT JOIN club c ON c.id = en.club_id
       WHERE ed.diver_id = ?1 AND m.published = 1 AND ${NOT_HIDDEN}
       ORDER BY m.start_date IS NULL, m.start_date DESC, m.name, e.source_ordinal`,
    )
    .bind(diverId)
    .all<DiverResultRow>();
  return res.results;
}
