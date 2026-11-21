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
