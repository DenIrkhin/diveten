import { normalizeName } from "../../src/match/names.ts";
import { formatTag } from "../app/data.ts";

const RESULTS_VERSION_SQL = "SELECT results_version FROM data_version WHERE id = 1";

// The live meet rows: no event or dive row is read.
const MEET_ROWS_SQL = `SELECT m.id, m.slug, m.name, m.venue, m.city, m.level, m.edited, m.start_date, m.end_date, m.published, m.dates_from_print, sf.url,
       json_array_length(sf.problems) AS problems,
       CASE WHEN m.venue IS NOT NULL AND lower(trim(m.venue)) = lower(trim(m.name)) THEN 1 ELSE 0 END AS venue_is_name,
       CASE WHEN m.venue IS NULL OR trim(m.venue) = '' THEN 1 ELSE 0 END AS no_venue,
       CASE WHEN instr(sf.problems, 'event printed, not imported:') = 0 THEN 0
            ELSE (SELECT count(*) FROM json_each(sf.problems)
                  WHERE json_extract(value, '$.reason') LIKE 'event printed, not imported:%') END AS events_not_imported
FROM meet m JOIN source_file sf ON sf.id = m.source_file_id
ORDER BY m.start_date IS NULL, m.start_date DESC, m.name`;

// The result-based checks, one row per meet (meets with no results included).
const MEET_CHECKS_SQL = `WITH entry_rows AS (
         SELECT ev.meet_id AS meet_id, en.event_id AS event_id, count(d.entry_id) AS dives,
                CASE WHEN count(d.entry_id) > 0
                      AND abs(round(en.total * 100) - round((sum(d.points) + coalesce(en.carried_total, 0)) * 100)) > 1
                     THEN 1 ELSE 0 END AS mismatch,
                CASE WHEN en.club_id IS NULL AND ev.apparatus IN ('1m', '3m', 'platform', 'handstand', 'high_diving', 'rip')
                     THEN 1 ELSE 0 END AS no_club
         FROM entry en JOIN event ev ON ev.id = en.event_id
         LEFT JOIN dive d ON d.entry_id = en.id
         GROUP BY en.id
       ),
       event_rows AS (
         SELECT meet_id, sum(dives) AS dives, sum(mismatch) AS mismatch, sum(no_club) AS no_club
         FROM entry_rows GROUP BY event_id
       ),
       meet_checks AS (
         SELECT meet_id, count(*) AS events_with_entries, sum(dives) AS dives,
                sum(CASE WHEN dives = 0 THEN 1 ELSE 0 END) AS standings_only_events,
                sum(mismatch) AS total_mismatch, sum(no_club) AS no_club
         FROM event_rows GROUP BY meet_id
       ),
       meet_events AS (SELECT meet_id, count(*) AS events FROM event GROUP BY meet_id),
       club_divers AS MATERIALIZED (
         SELECT ev.meet_id AS meet_id, ed.diver_id AS diver_id, en.club_id AS club_id,
                count(*) AS results, count(DISTINCT ev.id) AS events,
                max(ev.sex = 'F') AS has_f, max(ev.sex = 'M') AS has_m
         FROM event ev
         JOIN entry en ON en.event_id = ev.id
         JOIN entry_diver ed ON ed.entry_id = en.id
         WHERE ev.apparatus IS NOT 'team'
         GROUP BY ev.meet_id, ed.diver_id, en.club_id
       ),
       diver_rows AS MATERIALIZED (
         SELECT meet_id, diver_id, sum(results) AS results,
                CASE WHEN count(club_id) > 1 THEN 1 ELSE 0 END AS two_clubs,
                CASE WHEN max(has_f) = 1 AND max(has_m) = 1 THEN 1 ELSE 0 END AS both_sexes,
                CASE WHEN count(*) > 1 OR max(results > events) = 1 THEN 1 ELSE 0 END AS maybe_twice
         FROM club_divers GROUP BY meet_id, diver_id
       ),
       result_checks AS (
         SELECT r.meet_id AS meet_id,
                sum(CASE WHEN trim(dv.display_name) LIKE '_%,%_' THEN 0 ELSE r.results END) AS name_no_comma,
                sum(r.two_clubs) AS diver_two_clubs, sum(r.both_sexes) AS diver_both_sexes
         FROM diver_rows r JOIN diver dv ON dv.id = r.diver_id
         GROUP BY r.meet_id
       ),
       lone_clubs AS (
         SELECT min(meet_id) AS meet_id FROM club_divers WHERE club_id IS NOT NULL
         GROUP BY club_id HAVING count(DISTINCT meet_id) = 1
       ),
       club_checks AS (SELECT meet_id, count(*) AS club_only_here FROM lone_clubs GROUP BY meet_id),
       twice_events AS (
         SELECT DISTINCT ev.meet_id AS meet_id, ev.id AS event_id
         FROM diver_rows r
         CROSS JOIN entry_diver ed ON ed.diver_id = r.diver_id
         CROSS JOIN entry en ON en.id = ed.entry_id
         CROSS JOIN event ev ON ev.id = en.event_id
         WHERE r.maybe_twice = 1 AND ev.meet_id = r.meet_id AND ev.apparatus IS NOT 'team'
         GROUP BY ev.id, ed.diver_id HAVING count(*) > 1
       ),
       twice_checks AS (
         SELECT meet_id, count(*) AS diver_twice_in_event FROM twice_events GROUP BY meet_id
       ),
       candidate_aliases AS (
         SELECT id AS candidate_id, alias_a AS alias_id FROM merge_candidate WHERE status = 'open'
         UNION ALL
         SELECT id, alias_b FROM merge_candidate WHERE status = 'open'
       ),
       candidate_meets AS (
         SELECT ev.meet_id AS meet_id
         FROM candidate_aliases ca
         CROSS JOIN entry_diver ed ON ed.alias_id = ca.alias_id
         CROSS JOIN entry en ON en.id = ed.entry_id
         CROSS JOIN event ev ON ev.id = en.event_id
         WHERE ev.apparatus IS NOT 'team'
         GROUP BY ca.candidate_id, ev.meet_id
         HAVING count(DISTINCT ca.alias_id) = 2
       ),
       candidate_checks AS (
         SELECT meet_id, count(*) AS open_candidates FROM candidate_meets GROUP BY meet_id
       )
SELECT m.id AS meet_id,
       coalesce(me.events, 0) AS events,
       coalesce(mc.dives, 0) AS dives,
       coalesce(me.events, 0) - coalesce(mc.events_with_entries, 0) AS empty_events,
       coalesce(mc.standings_only_events, 0) AS standings_only_events,
       coalesce(mc.total_mismatch, 0) AS total_mismatch,
       coalesce(mc.no_club, 0) AS no_club,
       coalesce(rc.name_no_comma, 0) AS name_no_comma,
       coalesce(rc.diver_two_clubs, 0) AS diver_two_clubs,
       coalesce(cl.club_only_here, 0) AS club_only_here,
       coalesce(cc.open_candidates, 0) AS open_candidates,
       coalesce(rc.diver_both_sexes, 0) AS diver_both_sexes,
       coalesce(tc.diver_twice_in_event, 0) AS diver_twice_in_event
FROM meet m
LEFT JOIN meet_events me ON me.meet_id = m.id
LEFT JOIN meet_checks mc ON mc.meet_id = m.id
LEFT JOIN result_checks rc ON rc.meet_id = m.id
LEFT JOIN club_checks cl ON cl.meet_id = m.id
LEFT JOIN twice_checks tc ON tc.meet_id = m.id
LEFT JOIN candidate_checks cc ON cc.meet_id = m.id`;

// Raise only when the stored checks' encoding changes. A change to MEET_CHECKS_SQL changes
// ADMIN_MEET_CHECKS_FORMAT by itself.
const ADMIN_MEET_CHECKS_ENCODING = "1";

export const ADMIN_MEET_CHECKS_FORMAT = formatTag(ADMIN_MEET_CHECKS_ENCODING, MEET_CHECKS_SQL);
export const ADMIN_MEET_CHECKS_KEY = "derived/admin-meet-checks.json";

export interface StoredMeetChecks {
  events: number;
  dives: number;
  emptyEvents: number;
  standingsOnlyEvents: number;
  totalMismatch: number;
  noClub: number;
  nameNoComma: number;
  diverTwoClubs: number;
  clubOnlyHere: number;
  openCandidates: number;
  diverBothSexes: number;
  diverTwiceInEvent: number;
}

export interface AdminMeet {
  slug: string;
  name: string;
  venue: string | null;
  city: string | null;
  level: string | null;
  edited: boolean;
  startDate: string | null;
  endDate: string | null;
  source: string;
  events: number;
  dives: number;
  problems: number;
  published: boolean;
  checks: {
    emptyEvents: number;
    standingsOnlyEvents: number;
    totalMismatch: number;
    noClub: number;
    noStartDate: number;
    venueIsName: number;
    nameNoComma: number;
    diverTwoClubs: number;
    clubOnlyHere: number;
    openCandidates: number;
    diverBothSexes: number;
    diverTwiceInEvent: number;
    noVenue: number;
    twinMeet: number;
    datesFromPrint: number;
    eventsNotImported: number;
  };
}

interface MeetRow {
  id: string;
  slug: string;
  name: string;
  venue: string | null;
  city: string | null;
  level: string | null;
  edited: number;
  start_date: string | null;
  end_date: string | null;
  published: number;
  url: string;
  problems: number | null;
  venue_is_name: number;
  no_venue: number;
  dates_from_print: number;
  events_not_imported: number;
}

interface CheckRow {
  meet_id: string;
  events: number;
  dives: number;
  empty_events: number;
  standings_only_events: number;
  total_mismatch: number;
  no_club: number;
  name_no_comma: number;
  diver_two_clubs: number;
  club_only_here: number;
  open_candidates: number;
  diver_both_sexes: number;
  diver_twice_in_event: number;
}

interface VersionRow {
  results_version: number;
}

/**
 * The admin Meets list. The live meet rows (`meet` and `source_file` only) are read on every
 * load, together with `data_version.results_version`, so publishing, hiding and editing a meet
 * show at once. The result-based checks (counts, mismatches, names, clubs, candidates) are read
 * from the stored copy `derived/admin-meet-checks.json` in R2 when its `version` tag equals
 * `results_version`, its `format` tag equals ADMIN_MEET_CHECKS_FORMAT and it has an entry for
 * every meet row. Otherwise one D1 batch reads the version, the meet rows and the checks, the
 * checks are stored tagged with that version, and the reply uses that batch's rows. An R2 failure
 * is logged and the list is answered from D1.
 */
export async function listAdminMeets(db: D1Database, raw: R2Bucket): Promise<AdminMeet[]> {
  const [versionRes, rowsRes] = await db.batch([
    db.prepare(RESULTS_VERSION_SQL),
    db.prepare(MEET_ROWS_SQL),
  ]);
  const current = (versionRes as D1Result<VersionRow>).results[0]?.results_version ?? null;
  let rows = (rowsRes as D1Result<MeetRow>).results;
  let checks: Map<string, StoredMeetChecks> | null = null;

  try {
    const stored = await raw.get(ADMIN_MEET_CHECKS_KEY);
    if (stored !== null) {
      const meta = stored.customMetadata;
      if (
        current !== null &&
        meta?.version === String(current) &&
        meta.format === ADMIN_MEET_CHECKS_FORMAT
      ) {
        const parsed = JSON.parse(await stored.text()) as Record<string, StoredMeetChecks>;
        const map = new Map(Object.entries(parsed));
        if (rows.every((row) => map.has(row.id))) checks = map;
      } else {
        await stored.body.cancel();
      }
    }
  } catch (error) {
    console.error(`Stored copy ${ADMIN_MEET_CHECKS_KEY}: R2 read failed, building from D1`, error);
  }

  if (checks === null) {
    const [builtVersion, builtRows, builtChecks] = await db.batch([
      db.prepare(RESULTS_VERSION_SQL),
      db.prepare(MEET_ROWS_SQL),
      db.prepare(MEET_CHECKS_SQL),
    ]);
    rows = (builtRows as D1Result<MeetRow>).results;
    const built: Record<string, StoredMeetChecks> = {};
    for (const row of (builtChecks as D1Result<CheckRow>).results) {
      built[row.meet_id] = {
        events: Number(row.events),
        dives: Number(row.dives),
        emptyEvents: Number(row.empty_events),
        standingsOnlyEvents: Number(row.standings_only_events),
        totalMismatch: Number(row.total_mismatch),
        noClub: Number(row.no_club),
        nameNoComma: Number(row.name_no_comma),
        diverTwoClubs: Number(row.diver_two_clubs),
        clubOnlyHere: Number(row.club_only_here),
        openCandidates: Number(row.open_candidates),
        diverBothSexes: Number(row.diver_both_sexes),
        diverTwiceInEvent: Number(row.diver_twice_in_event),
      };
    }
    checks = new Map(Object.entries(built));
    const version = String(
      (builtVersion as D1Result<VersionRow>).results[0]?.results_version ?? null,
    );
    try {
      await raw.put(ADMIN_MEET_CHECKS_KEY, JSON.stringify(built), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
        customMetadata: { version, format: ADMIN_MEET_CHECKS_FORMAT },
      });
    } catch (error) {
      console.error(
        `Stored copy ${ADMIN_MEET_CHECKS_KEY}: R2 write failed, serving the built copy`,
        error,
      );
    }
  }

  // Same non-NULL start date and same normalized name as another meet row: twin booklets of one meet.
  const twinKey = (row: MeetRow) =>
    row.start_date === null ? null : `${row.start_date}\u0000${normalizeName(row.name)}`;
  const twinCounts = new Map<string, number>();
  for (const row of rows) {
    const key = twinKey(row);
    if (key !== null) twinCounts.set(key, (twinCounts.get(key) ?? 0) + 1);
  }

  const emptyChecks: StoredMeetChecks = {
    events: 0,
    dives: 0,
    emptyEvents: 0,
    standingsOnlyEvents: 0,
    totalMismatch: 0,
    noClub: 0,
    nameNoComma: 0,
    diverTwoClubs: 0,
    clubOnlyHere: 0,
    openCandidates: 0,
    diverBothSexes: 0,
    diverTwiceInEvent: 0,
  };
  const stored = checks;
  return rows.map((row) => {
    const twin = twinKey(row);
    const own = stored.get(row.id) ?? emptyChecks;
    let source = "";
    try {
      source = new URL(row.url).hostname.replace(/^www\./, "");
    } catch {
      source = "";
    }
    return {
      slug: row.slug,
      name: row.name,
      venue: row.venue,
      city: row.city,
      level: row.level,
      edited: row.edited === 1,
      startDate: row.start_date,
      endDate: row.end_date,
      source,
      events: own.events,
      dives: own.dives,
      problems: Number(row.problems ?? 0),
      published: row.published === 1,
      checks: {
        emptyEvents: own.emptyEvents,
        standingsOnlyEvents: own.standingsOnlyEvents,
        totalMismatch: own.totalMismatch,
        noClub: own.noClub,
        noStartDate: row.start_date === null ? 1 : 0,
        venueIsName: Number(row.venue_is_name),
        nameNoComma: own.nameNoComma,
        diverTwoClubs: own.diverTwoClubs,
        clubOnlyHere: own.clubOnlyHere,
        openCandidates: own.openCandidates,
        diverBothSexes: own.diverBothSexes,
        diverTwiceInEvent: own.diverTwiceInEvent,
        noVenue: Number(row.no_venue),
        twinMeet: twin !== null && (twinCounts.get(twin) ?? 0) > 1 ? 1 : 0,
        datesFromPrint: Number(row.dates_from_print),
        eventsNotImported: Number(row.events_not_imported),
      },
    };
  });
}

// One meet's lists for the Meets checks. Each statement applies, to the meet whose slug is `?1`, the
// rule of the check it lists in MEET_ROWS_SQL / MEET_CHECKS_SQL; a rule changed there must change
// here (the test 'owner meet check detail …' compares both).
const NOT_IMPORTED_PREFIX = "event printed, not imported:";

const MEET_DETAIL_SQL = "SELECT m.id, m.name, m.start_date FROM meet m WHERE m.slug = ?1";

const DETAIL_RESULTS_SQL = `SELECT r.*,
       CASE WHEN r.mismatch = 1 OR r.no_club = 1 THEN
         (SELECT json_group_array(json_array(ed.position, dv.display_name))
          FROM entry_diver ed JOIN diver dv ON dv.id = ed.diver_id
          WHERE ed.entry_id = r.entry_id) END AS names
FROM (
  SELECT ev.id AS event_id, ev.source_ordinal AS event_ordinal, ev.title AS title,
         en.id AS entry_id, en.source_ordinal AS entry_ordinal, en.rank AS rank,
         en.raw_club AS raw_club, en.total AS total,
         count(d.entry_id) AS dives,
         sum(d.points) + coalesce(en.carried_total, 0) AS dive_total,
         CASE WHEN count(d.entry_id) > 0
               AND abs(round(en.total * 100) - round((sum(d.points) + coalesce(en.carried_total, 0)) * 100)) > 1
              THEN 1 ELSE 0 END AS mismatch,
         CASE WHEN en.id IS NOT NULL AND en.club_id IS NULL
               AND ev.apparatus IN ('1m', '3m', 'platform', 'handstand', 'high_diving', 'rip')
              THEN 1 ELSE 0 END AS no_club
  FROM meet m
  JOIN event ev ON ev.meet_id = m.id
  LEFT JOIN entry en ON en.event_id = ev.id
  LEFT JOIN dive d ON d.entry_id = en.id
  WHERE m.slug = ?1
  GROUP BY ev.id, en.id
) r
ORDER BY r.event_ordinal, r.entry_ordinal`;

const DETAIL_DIVERS_SQL = `WITH club_divers AS MATERIALIZED (
       SELECT ed.diver_id AS diver_id, en.club_id AS club_id, count(*) AS results,
              max(ev.sex = 'F') AS has_f, max(ev.sex = 'M') AS has_m
       FROM meet m
       JOIN event ev ON ev.meet_id = m.id
       JOIN entry en ON en.event_id = ev.id
       JOIN entry_diver ed ON ed.entry_id = en.id
       WHERE m.slug = ?1 AND ev.apparatus IS NOT 'team'
       GROUP BY ed.diver_id, en.club_id
     ),
     diver_rows AS (
       SELECT diver_id, sum(results) AS results, count(club_id) AS clubs,
              CASE WHEN max(has_f) = 1 AND max(has_m) = 1 THEN 1 ELSE 0 END AS both_sexes
       FROM club_divers GROUP BY diver_id
     ),
     named AS (
       SELECT r.diver_id, dv.display_name AS name, r.results, r.clubs, r.both_sexes,
              CASE WHEN trim(dv.display_name) LIKE '_%,%_' THEN 0 ELSE 1 END AS no_comma
       FROM diver_rows r JOIN diver dv ON dv.id = r.diver_id
     )
SELECT n.diver_id, n.name, n.results, n.no_comma,
       CASE WHEN n.clubs > 1 THEN 1 ELSE 0 END AS two_clubs, n.both_sexes,
       c.id AS club_id, c.code AS club_code, c.name AS club_name
FROM named n
LEFT JOIN club_divers cd ON n.clubs > 1 AND cd.diver_id = n.diver_id AND cd.club_id IS NOT NULL
LEFT JOIN club c ON c.id = cd.club_id
WHERE n.no_comma = 1 OR n.clubs > 1 OR n.both_sexes = 1
ORDER BY n.name, n.diver_id, c.name, c.id`;

const DETAIL_LONE_CLUBS_SQL = `WITH meet_clubs AS MATERIALIZED (
       SELECT DISTINCT en.club_id AS club_id
       FROM meet m
       JOIN event ev ON ev.meet_id = m.id
       JOIN entry en ON en.event_id = ev.id
       WHERE m.slug = ?1 AND ev.apparatus IS NOT 'team' AND en.club_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM entry_diver ed WHERE ed.entry_id = en.id)
     ),
     lone AS (
       SELECT mc.club_id FROM meet_clubs mc
       WHERE NOT EXISTS (
         SELECT 1 FROM entry en2 JOIN event ev2 ON ev2.id = en2.event_id
         WHERE en2.club_id = mc.club_id
           AND ev2.meet_id <> (SELECT id FROM meet WHERE slug = ?1)
           AND ev2.apparatus IS NOT 'team'
           AND EXISTS (SELECT 1 FROM entry_diver ed2 WHERE ed2.entry_id = en2.id))
     )
SELECT c.id, c.code, c.name FROM club c WHERE c.id IN (SELECT club_id FROM lone)
ORDER BY c.name, c.id`;

const DETAIL_CANDIDATES_SQL = `WITH meet_aliases AS MATERIALIZED (
       SELECT DISTINCT ed.alias_id AS alias_id
       FROM meet m
       JOIN event ev ON ev.meet_id = m.id
       JOIN entry en ON en.event_id = ev.id
       JOIN entry_diver ed ON ed.entry_id = en.id
       WHERE m.slug = ?1 AND ev.apparatus IS NOT 'team'
     )
SELECT mc.id, da.raw_name AS name_a, db.raw_name AS name_b
FROM merge_candidate mc
JOIN diver_alias da ON da.id = mc.alias_a
JOIN diver_alias db ON db.id = mc.alias_b
WHERE mc.status = 'open'
  AND mc.alias_a IN (SELECT alias_id FROM meet_aliases)
  AND mc.alias_b IN (SELECT alias_id FROM meet_aliases)
ORDER BY da.raw_name, db.raw_name, mc.id`;

const DETAIL_TWICE_SQL = `WITH twice AS (
       SELECT ev.id AS event_id, ev.title AS title, ev.source_ordinal AS ordinal, ed.diver_id AS diver_id
       FROM meet m
       JOIN event ev ON ev.meet_id = m.id
       JOIN entry en ON en.event_id = ev.id
       JOIN entry_diver ed ON ed.entry_id = en.id
       WHERE m.slug = ?1 AND ev.apparatus IS NOT 'team'
       GROUP BY ev.id, ed.diver_id HAVING count(*) > 1
     )
SELECT t.event_id, t.title, t.diver_id, dv.display_name AS name
FROM twice t JOIN diver dv ON dv.id = t.diver_id
ORDER BY t.ordinal, t.event_id, dv.display_name, t.diver_id`;

const DETAIL_TWINS_SQL = `SELECT slug, name, start_date, published FROM meet
WHERE start_date = (SELECT start_date FROM meet WHERE slug = ?1) AND slug <> ?1
ORDER BY name, slug`;

const DETAIL_PROBLEMS_SQL = `SELECT json_extract(j.value, '$.line') AS line, json_extract(j.value, '$.reason') AS reason,
       CASE WHEN instr(sf.problems, 'event printed, not imported:') > 0
             AND json_extract(j.value, '$.reason') LIKE 'event printed, not imported:%'
            THEN 1 ELSE 0 END AS not_imported
FROM meet m
JOIN source_file sf ON sf.id = m.source_file_id
JOIN json_each(sf.problems) j
WHERE m.slug = ?1
ORDER BY j.key`;

export interface MeetCheckLists {
  emptyEvents: Array<{ title: string }>;
  standingsOnlyEvents: Array<{ title: string }>;
  totalMismatch: Array<{
    event: string;
    rank: number | null;
    names: string[];
    printedTotal: number;
    diveTotal: number;
  }>;
  noClub: Array<{
    event: string;
    rank: number | null;
    names: string[];
    printedClub: string | null;
  }>;
  nameNoComma: Array<{ id: string; name: string; results: number }>;
  diverTwoClubs: Array<{
    id: string;
    name: string;
    clubs: Array<{ id: string; code: string; name: string }>;
  }>;
  clubOnlyHere: Array<{ id: string; code: string; name: string }>;
  openCandidates: Array<{ id: string; nameA: string; nameB: string }>;
  diverBothSexes: Array<{ id: string; name: string }>;
  diverTwiceInEvent: Array<{ title: string; divers: Array<{ id: string; name: string }> }>;
  twinMeet: Array<{ slug: string; name: string; startDate: string; published: boolean }>;
  eventsNotImported: Array<{ title: string }>;
  problems: Array<{ line: number | null; reason: string }>;
}

export interface MeetCheckDetails {
  slug: string;
  name: string;
  checks: Partial<MeetCheckLists>; // only the non-empty lists
}

interface DetailResultRow {
  event_id: string;
  title: string;
  entry_id: string | null;
  rank: number | null;
  raw_club: string | null;
  total: number | null;
  dives: number;
  dive_total: number | null;
  mismatch: number;
  no_club: number;
  names: string | null;
}

interface DetailDiverRow {
  diver_id: string;
  name: string;
  results: number;
  no_comma: number;
  two_clubs: number;
  both_sexes: number;
  club_id: string | null;
  club_code: string | null;
  club_name: string | null;
}

function detailNames(json: string | null): string[] {
  if (json === null) return [];
  const pairs = JSON.parse(json) as Array<[number, string]>;
  return pairs.sort((a, b) => a[0] - b[0]).map((pair) => pair[1]);
}

/**
 * The names behind one meet's checks, read live from D1 in one batch of 8 statements. `null` when
 * no meet has this slug. The four meet-row checks (no start date, venue is the name, no venue,
 * dates from the print) have no list.
 */
export async function meetCheckDetails(
  db: D1Database,
  slug: string,
): Promise<MeetCheckDetails | null> {
  const [meetRes, resultsRes, diversRes, loneRes, candRes, twiceRes, twinsRes, problemsRes] =
    await db.batch(
      [
        MEET_DETAIL_SQL,
        DETAIL_RESULTS_SQL,
        DETAIL_DIVERS_SQL,
        DETAIL_LONE_CLUBS_SQL,
        DETAIL_CANDIDATES_SQL,
        DETAIL_TWICE_SQL,
        DETAIL_TWINS_SQL,
        DETAIL_PROBLEMS_SQL,
      ].map((sql) => db.prepare(sql).bind(slug)),
    );
  const meet = (
    meetRes.results as Array<{ id: string; name: string; start_date: string | null }>
  )[0];
  if (meet === undefined) return null;

  const checks: Partial<MeetCheckLists> = {};
  const emptyEvents: MeetCheckLists["emptyEvents"] = [];
  const standingsOnlyEvents: MeetCheckLists["standingsOnlyEvents"] = [];
  const totalMismatch: MeetCheckLists["totalMismatch"] = [];
  const noClub: MeetCheckLists["noClub"] = [];
  const eventRows = new Map<string, DetailResultRow[]>();
  for (const row of resultsRes.results as unknown as DetailResultRow[]) {
    const list = eventRows.get(row.event_id);
    if (list === undefined) eventRows.set(row.event_id, [row]);
    else list.push(row);
  }
  for (const rows of eventRows.values()) {
    const first = rows[0] as DetailResultRow;
    if (rows.length === 1 && first.entry_id === null) {
      emptyEvents.push({ title: first.title });
      continue;
    }
    if (rows.reduce((sum, row) => sum + Number(row.dives), 0) === 0) {
      standingsOnlyEvents.push({ title: first.title });
    }
    for (const row of rows) {
      if (row.mismatch === 1) {
        totalMismatch.push({
          event: row.title,
          rank: row.rank ?? null,
          names: detailNames(row.names),
          printedTotal: Number(row.total),
          diveTotal: Math.round(Number(row.dive_total) * 100) / 100,
        });
      }
      if (row.no_club === 1) {
        noClub.push({
          event: row.title,
          rank: row.rank ?? null,
          names: detailNames(row.names),
          printedClub: row.raw_club ?? null,
        });
      }
    }
  }

  const nameNoComma: MeetCheckLists["nameNoComma"] = [];
  const diverTwoClubs: MeetCheckLists["diverTwoClubs"] = [];
  const diverBothSexes: MeetCheckLists["diverBothSexes"] = [];
  const diverRows = new Map<string, DetailDiverRow[]>();
  for (const row of diversRes.results as unknown as DetailDiverRow[]) {
    const list = diverRows.get(row.diver_id);
    if (list === undefined) diverRows.set(row.diver_id, [row]);
    else list.push(row);
  }
  for (const rows of diverRows.values()) {
    const first = rows[0] as DetailDiverRow;
    if (first.no_comma === 1) {
      nameNoComma.push({ id: first.diver_id, name: first.name, results: Number(first.results) });
    }
    if (first.two_clubs === 1) {
      diverTwoClubs.push({
        id: first.diver_id,
        name: first.name,
        clubs: rows.flatMap((row) =>
          row.club_id === null
            ? []
            : [{ id: row.club_id, code: row.club_code ?? "", name: row.club_name ?? "" }],
        ),
      });
    }
    if (first.both_sexes === 1) diverBothSexes.push({ id: first.diver_id, name: first.name });
  }

  const clubOnlyHere = (loneRes.results as Array<{ id: string; code: string; name: string }>).map(
    (row) => ({ id: row.id, code: row.code, name: row.name }),
  );
  const openCandidates = (
    candRes.results as Array<{ id: string; name_a: string; name_b: string }>
  ).map((row) => ({ id: row.id, nameA: row.name_a, nameB: row.name_b }));

  const diverTwiceInEvent: MeetCheckLists["diverTwiceInEvent"] = [];
  const twiceByEvent = new Map<string, MeetCheckLists["diverTwiceInEvent"][number]>();
  for (const row of twiceRes.results as Array<{
    event_id: string;
    title: string;
    diver_id: string;
    name: string;
  }>) {
    let item = twiceByEvent.get(row.event_id);
    if (item === undefined) {
      item = { title: row.title, divers: [] };
      twiceByEvent.set(row.event_id, item);
      diverTwiceInEvent.push(item);
    }
    item.divers.push({ id: row.diver_id, name: row.name });
  }

  const twinMeet = (
    twinsRes.results as Array<{
      slug: string;
      name: string;
      start_date: string;
      published: number;
    }>
  )
    .filter((row) => normalizeName(row.name) === normalizeName(meet.name))
    .map((row) => ({
      slug: row.slug,
      name: row.name,
      startDate: row.start_date,
      published: row.published === 1,
    }));

  const problems: MeetCheckLists["problems"] = [];
  const eventsNotImported: MeetCheckLists["eventsNotImported"] = [];
  for (const row of problemsRes.results as Array<{
    line: unknown;
    reason: unknown;
    not_imported: number;
  }>) {
    const reason = typeof row.reason === "string" ? row.reason : "";
    const line = row.line;
    problems.push({
      line: typeof line === "number" && Number.isInteger(line) && line > 0 ? line : null,
      reason,
    });
    if (row.not_imported === 1) {
      eventsNotImported.push({ title: reason.slice(NOT_IMPORTED_PREFIX.length).trim() });
    }
  }

  const lists: MeetCheckLists = {
    emptyEvents,
    standingsOnlyEvents,
    totalMismatch,
    noClub,
    nameNoComma,
    diverTwoClubs,
    clubOnlyHere,
    openCandidates,
    diverBothSexes,
    diverTwiceInEvent,
    twinMeet,
    eventsNotImported,
    problems,
  };
  for (const key of Object.keys(lists) as Array<keyof MeetCheckLists>) {
    if (lists[key].length > 0) (checks as Record<string, unknown>)[key] = lists[key];
  }
  return { slug, name: meet.name, checks };
}
