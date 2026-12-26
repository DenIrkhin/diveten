// GET /api/v1/*: the iOS app's JSON API (api/v1/README.md). Each read reply has the shape of its
// fixture in api/v1/fixtures/ and follows the web app's rules: published meets only, entries with
// a hidden diver left out, and a former meet file or a merged diver id answered with the record
// that was kept (the web redirects instead). The only writes behind Access are the two requests a
// person sends (requests.ts).

import { DEFAULT_PROVINCE, parseProvince } from "../../src/domain/province.ts";
import { normalizeName } from "../../src/match/names.ts";
import { ADMIN_HEADERS, verifyAccessAssertion } from "../admin/auth.ts";
import { type Comparison, compareDivers, type TotalsPair } from "../app/compare.ts";
import {
  type ClubRow,
  type DiveRow,
  type DiverHistoryRow,
  type DiverResultRow,
  type DiverSummaryRow,
  diverIndexJson,
  type EntryDiverRow,
  type EntryRow,
  type EventRow,
  getClubBests,
  getClubPage,
  getDiveDetail,
  getEvent,
  getLatestCalendar,
  getPublishedMeet,
  getSeasonRanking,
  getVisibleClub,
  getVisibleDiver,
  getVisibleEntry,
  listDiverFinals,
  listDiverMerges,
  listDiverResults,
  listDives,
  listEntryDivers,
  listEvents,
  listFollowedResults,
  listPublishedMeets,
  listVisibleClubs,
  listVisibleEntries,
  type PublishedMeetDetail,
  type PublishedMeetRow,
  searchVisibleDivers,
} from "../app/data.ts";
import { applyMerges, FOLLOW_LIMIT, parseDiverId } from "../app/follow.ts";
import { meetLevel } from "../app/level.ts";
import {
  type BestsPeriod,
  bestsBoard,
  bestsPeriods,
  entryPersonalBests,
  type PersonalBest,
} from "../app/personal-best.ts";
import { bestPlace, progressSeries } from "../app/progress.ts";
import { type RankingList, sortRankingLists } from "../app/rankings.ts";
import { seasonsOf } from "../app/season.ts";
import { decodeDiveCode, diveCodeFromPath } from "../dive-code.ts";
import type { Bindings } from "../index.ts";
import { openProvinces } from "../province.ts";
import {
  handleAppSignInCallback,
  handleAppSignInExchange,
  handleAppSignInStart,
  legacyAppSignInGone,
} from "./app-signin.ts";
import { handleHideRequest, handleSignInRemoval } from "./requests.ts";

const API_VERSION = 1;
const SEARCH_LIMIT = 50;

const MEET_PATH = /^\/api\/v1\/meets\/([0-9a-f]{64})$/;
const EVENT_PATH = /^\/api\/v1\/meets\/([0-9a-f]{64})\/events\/(\d+)$/;
const ENTRY_PATH = /^\/api\/v1\/meets\/([0-9a-f]{64})\/events\/(\d+)\/entries\/(\d+)$/;
// The id is checked with parseDiverId: a UUID, lower-cased.
const ATHLETE_PATH = /^\/api\/v1\/athletes\/([^/]+)$/;
const PERSONAL_BESTS_PATH = /^\/api\/v1\/athletes\/([^/]+)\/personal-bests$/;
const PLACE_PATH = /^\/api\/v1\/athletes\/([^/]+)\/places\/([0-9a-f]{64})\/(\d+)\/(\d+)$/;
const HIDE_REQUEST_PATH = /^\/api\/v1\/athletes\/([^/]+)\/hide-request$/;
const COMPARE_PATH = /^\/api\/v1\/athletes\/([^/]+)\/compare\/([^/]+)$/;
const CLUB_PATH = /^\/api\/v1\/clubs\/([^/]+)$/;
const DIVE_PATH = /^\/api\/v1\/dives\/([^/]+)$/;

// Legacy GET /api/v1/app-sign-in: the app's state, and where the reply sends the Access token
// (api/v1/README.md, App sign-in).
const APP_SIGN_IN_STATE = /^[0-9a-f]{64}$/;
const APP_CALLBACK = "diveten://signed-in";
export const OLD_HOST = "diveten.i-den.click";

function reply(
  request: Request,
  body: unknown,
  status = 200,
  extra: Record<string, string> = {},
): Response {
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    status,
    headers: { ...ADMIN_HEADERS, ...extra },
  });
}

function notFound(request: Request): Response {
  return reply(request, { error: "not_found" }, 404);
}

function meetListItem(m: PublishedMeetRow) {
  return {
    slug: m.slug,
    name: m.name,
    venue: m.venue,
    city: m.city,
    startDate: m.start_date,
    endDate: m.end_date,
    eventCount: m.event_count,
    athleteCount: m.athlete_count,
    level: meetLevel(m.level, m.name),
  };
}

function meetDetail(m: PublishedMeetDetail) {
  return {
    slug: m.slug,
    name: m.name,
    venue: m.venue,
    city: m.city,
    startDate: m.start_date,
    endDate: m.end_date,
    sourceUrl: m.source_url,
  };
}

function eventDetail(e: Omit<EventRow, "entry_count">) {
  return {
    ordinal: e.source_ordinal,
    title: e.title,
    sex: e.sex,
    ageGroup: e.age_group,
    apparatus: e.apparatus,
    round: e.round,
  };
}

function eventItem(e: EventRow) {
  return { ...eventDetail(e), entryCount: e.entry_count };
}

function athleteRef(d: DiverSummaryRow) {
  return { id: d.id, name: d.display_name };
}

function entryItem(entry: EntryRow, divers: EntryDiverRow[]) {
  return {
    ordinal: entry.source_ordinal,
    rank: entry.rank,
    total: entry.total,
    carriedTotal: entry.carried_total,
    status: entry.status,
    club: entry.club,
    clubId: entry.club_id,
    hasDives: entry.has_dives === 1,
    divers: divers
      .filter((d) => d.entry_id === entry.id)
      .map((d) => ({ id: d.diver_id, name: d.display_name })),
  };
}

/** A JSON array of numbers from D1 text, read as the dives page does; null when it is not one. */
function numberList(text: string): number[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((v): v is number => typeof v === "number") : null;
  } catch {
    return null;
  }
}

/** Stored entry_diver positions (from 0) as 1-based places in the entry's `divers` list. */
function diverPositions(text: string | null, divers: EntryDiverRow[]): number[] | null {
  if (text === null) return null;
  const places: number[] = [];
  for (const position of numberList(text) ?? []) {
    const index = divers.findIndex((d) => d.position === position);
    if (index >= 0) places.push(index + 1);
  }
  return places;
}

function dive(row: DiveRow, divers: EntryDiverRow[]) {
  return {
    round: row.round_no,
    code: row.code,
    height: row.height,
    diverPositions: diverPositions(row.diver_positions, divers),
    dd: row.dd,
    scores: numberList(row.scores) ?? [],
    penalty: row.penalty,
    points: row.points,
    runningTotal: row.running_total,
    rankAfter: row.rank_after,
    performed: row.performed === 1,
  };
}

function athleteResult(r: DiverResultRow) {
  return {
    meet: { slug: r.slug, name: r.name, startDate: r.start_date, endDate: r.end_date },
    event: {
      ordinal: r.event_ordinal,
      title: r.title,
      sex: r.sex,
      ageGroup: r.age_group,
      apparatus: r.apparatus,
      round: r.round,
    },
    entry: {
      ordinal: r.entry_ordinal,
      rank: r.rank,
      total: r.total,
      status: r.status,
      club: r.club,
      clubId: r.club_id,
      hasDives: r.has_dives === 1,
    },
  };
}

function bestTotalItem(b: PersonalBest) {
  return {
    board: bestsBoard(b.result.apparatus),
    mixed: b.mixed,
    dives: b.dives,
    heights: b.heights,
    ageGroup: b.ageGroup,
    city: b.result.city,
    result: athleteResult(b.result),
  };
}

function totalsPairItem(pair: TotalsPair) {
  return { totals: pair.map((b) => (b === null ? null : bestTotalItem(b))) };
}

function comparisonItem({ totals, seasons, medals, meets }: Comparison) {
  return {
    personalBests: totals.map(totalsPairItem),
    seasons: seasons.map((s) => ({
      season: s.season,
      personalBests: s.totals.map(totalsPairItem),
    })),
    medals,
    meets: meets.map((m) => ({
      meet: { slug: m.slug, name: m.name, startDate: m.start_date, endDate: m.end_date },
      events: m.events.map(({ event, results }) => ({
        event: athleteResult(event).event,
        entries: results.map((rows) => rows.map((r) => athleteResult(r).entry)),
      })),
    })),
  };
}

function bestsPeriodItem({ year, totals, dives }: BestsPeriod) {
  return {
    year,
    totals: totals.map(bestTotalItem),
    dives: dives.map((d) => ({
      board: d.board,
      code: d.code,
      height: d.height,
      points: d.points,
      result: athleteResult(d.result),
    })),
  };
}

/** The lines of the progress chart, each its comparable results, oldest first. */
function progressItems(results: DiverHistoryRow[]) {
  return progressSeries(results, "en").map(({ best, totals }) => ({
    board: bestsBoard(best.result.apparatus),
    mixed: best.mixed,
    dives: best.dives,
    heights: best.heights,
    ageGroup: best.ageGroup,
    results: totals.map((t) => athleteResult(t.result)),
  }));
}

function rankingListItem({ rows, ...list }: RankingList) {
  return {
    ...list,
    rows: rows.map((row) => ({
      rank: row.rank,
      athletes: row.athletes,
      total: row.total,
      city: row.result.city,
      result: athleteResult(row.result),
    })),
  };
}

function clubItem(c: ClubRow) {
  return {
    id: c.id,
    code: c.code,
    name: c.name,
    athleteCount: c.athlete_count,
    meetCount: c.meet_count,
  };
}

/** Calendar links read as the calendar page reads them (worker/app/render.ts:1148-1163). */
function calendarLinks(text: string): Array<{ label: string; url: string }> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (l): l is { label: string; url: string } =>
          typeof l === "object" &&
          l !== null &&
          typeof l.label === "string" &&
          typeof l.url === "string",
      )
      .map((l) => ({ label: l.label, url: l.url }));
  } catch {
    return [];
  }
}

export async function handleApiV1(request: Request, env: Bindings): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const oldHost = url.hostname === OLD_HOST;

  // The two public app sign-in paths: no Access assertion (api/v1/README.md, App sign-in). They
  // exist on diveten.com only.
  if (pathname === "/api/v1/app-sign-in/exchange") {
    if (oldHost) return notFound(request);
    if (request.method !== "POST") {
      return reply(request, { error: "method_not_allowed" }, 405, { allow: "POST" });
    }
    return handleAppSignInExchange(request, env);
  }
  if (pathname === "/api/v1/app-sign-in/callback") {
    if (oldHost) return notFound(request);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return reply(request, { error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
    }
    return handleAppSignInCallback(request);
  }

  const auth = await verifyAccessAssertion(request, env);
  if (!auth.ok) return auth.response;

  if (pathname === "/api/v1/app-sign-in/start" && oldHost) return notFound(request);

  const hideRequestMatch = pathname.match(HIDE_REQUEST_PATH);
  if (hideRequestMatch) {
    if (request.method !== "POST") {
      return reply(request, { error: "method_not_allowed" }, 405, { allow: "POST" });
    }
    return handleHideRequest(request, env.DB, hideRequestMatch[1], auth.email);
  }

  if (pathname === "/api/v1/sign-in-removal") {
    if (request.method !== "POST") {
      return reply(request, { error: "method_not_allowed" }, 405, { allow: "POST" });
    }
    return handleSignInRemoval(request, env.DB, auth.email);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return reply(request, { error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
  }

  const db = env.DB;

  if (pathname === "/api/v1/app-sign-in/start") return handleAppSignInStart(request, env, auth);

  // Legacy route, kept while LEGACY_APP_SIGNIN is `on` for builds 1.0.0-1.0.3 and never a fallback
  // for an error on the new route. Safari's login sheet in those builds opens this page once Access
  // has let the person in: it hands the verified Access token back on the app's URL scheme, with
  // the state the app sent and checks. Only the app checks the state: see api/v1/README.md, App
  // sign-in, for the known risk.
  if (pathname === "/api/v1/app-sign-in") {
    if (env.LEGACY_APP_SIGNIN !== "on") return legacyAppSignInGone(request);
    const state = url.searchParams.get("state");
    if (state === null || !APP_SIGN_IN_STATE.test(state)) {
      return reply(request, { error: "bad_state" }, 400);
    }
    return new Response(null, {
      status: 302,
      headers: {
        location: `${APP_CALLBACK}?state=${state}&token=${encodeURIComponent(auth.token)}`,
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
      },
    });
  }

  // Lists show one province (`?province=`, Quebec by default); a record asked for by id is found
  // in any province this account may read (worker/province.ts).
  const open = openProvinces(env, auth.email);
  if (pathname === "/api/v1/info") {
    return reply(request, {
      apiVersion: API_VERSION,
      signedInAs: auth.email ?? null,
      provinces: open,
    });
  }

  const asked = url.searchParams.get("province");
  const province = asked === null ? DEFAULT_PROVINCE : parseProvince(asked);
  if (province === null || !open.includes(province)) return notFound(request);
  const view = [province];

  if (pathname === "/api/v1/meets") {
    const meets = await listPublishedMeets(db, env.RAW, view);
    return reply(request, { meets: meets.map(meetListItem) });
  }

  const meetMatch = pathname.match(MEET_PATH);
  if (meetMatch) {
    const meet = await getPublishedMeet(db, meetMatch[1], open);
    if (!meet) return notFound(request);
    const events = await listEvents(db, meet.id);
    return reply(request, { meet: meetDetail(meet), events: events.map(eventItem) });
  }

  const eventMatch = pathname.match(EVENT_PATH);
  if (eventMatch) {
    const ordinal = Number(eventMatch[2]);
    const meet = Number.isSafeInteger(ordinal)
      ? await getPublishedMeet(db, eventMatch[1], open)
      : null;
    const event = meet ? await getEvent(db, meet.id, ordinal) : null;
    if (!event) return notFound(request);
    const [entries, divers] = await Promise.all([
      listVisibleEntries(db, event.id),
      listEntryDivers(db, event.id),
    ]);
    return reply(request, {
      event: eventDetail(event),
      entries: entries.map((entry) => entryItem(entry, divers)),
    });
  }

  const entryMatch = pathname.match(ENTRY_PATH);
  if (entryMatch) {
    const eventOrdinal = Number(entryMatch[2]);
    const entryOrdinal = Number(entryMatch[3]);
    const meet =
      Number.isSafeInteger(eventOrdinal) && Number.isSafeInteger(entryOrdinal)
        ? await getPublishedMeet(db, entryMatch[1], open)
        : null;
    const event = meet ? await getEvent(db, meet.id, eventOrdinal) : null;
    const entry = event ? await getVisibleEntry(db, event.id, entryOrdinal) : null;
    if (!meet || !event || !entry) return notFound(request);
    const [dives, eventDivers] = await Promise.all([
      listDives(db, entry.id),
      listEntryDivers(db, event.id),
    ]);
    const divers = eventDivers.filter((d) => d.entry_id === entry.id);
    const bests = await entryPersonalBests(db, meet.slug, event, entry, divers, open);
    return reply(request, {
      event: eventDetail(event),
      entry: entryItem(entry, divers),
      dives: dives.map((row) => dive(row, divers)),
      personalBests: bests.map((b) => ({ athleteId: b.diver.diver_id, dives: b.dives })),
    });
  }

  if (pathname === "/api/v1/rankings") {
    const seasons = seasonsOf(await listPublishedMeets(db, env.RAW, view));
    // No `season`: the newest one. An unknown one is not found.
    const asked = url.searchParams.get("season");
    const season = asked ?? seasons[0] ?? null;
    if (asked !== null && !seasons.includes(asked)) return notFound(request);
    const lists = season === null ? [] : await getSeasonRanking(db, env.RAW, season, view);
    return reply(request, {
      season,
      seasons,
      lists: sortRankingLists(lists, "en").map(rankingListItem),
    });
  }

  if (pathname === "/api/v1/calendar") {
    // The calendar is Plongeon Québec's.
    const calendar = province === DEFAULT_PROVINCE ? await getLatestCalendar(db) : null;
    if (!calendar) return reply(request, { season: null, entries: [] });
    const { season, entries } = calendar;
    return reply(request, {
      season: { season: season.season, sourceUrl: season.source_url, updatedAt: season.updated_at },
      entries: entries.map((e) => ({
        position: e.position,
        section: e.section,
        title: e.title,
        dateText: e.date_text,
        startDate: e.start_date,
        endDate: e.end_date,
        place: e.place,
        sportityCode: e.sportity_code,
        links: calendarLinks(e.links_json),
      })),
    });
  }

  if (pathname === "/api/v1/athletes") {
    const normalized = normalizeName(url.searchParams.get("q") ?? "");
    if (normalized.length < 2) return reply(request, { athletes: [], hasMore: false });
    const rows = await searchVisibleDivers(db, env.RAW, normalized, view);
    return reply(request, {
      athletes: rows
        .slice(0, SEARCH_LIMIT)
        .map((d) => ({ id: d.id, name: d.display_name, club: d.club })),
      hasMore: rows.length > SEARCH_LIMIT,
    });
  }

  if (pathname === "/api/v1/athletes/latest") {
    const asked: string[] = [];
    for (const part of (url.searchParams.get("ids") ?? "").split(",")) {
      const id = parseDiverId(part.trim());
      if (id !== null && !asked.includes(id)) asked.push(id);
      if (asked.length === FOLLOW_LIMIT) break;
    }
    const merges = await listDiverMerges(db, asked);
    const rows = await listFollowedResults(db, applyMerges(asked, merges), open);
    return reply(request, {
      results: rows.map((r) => ({
        athlete: { id: r.diver_id, name: r.display_name },
        result: athleteResult(r),
      })),
      merged: Object.fromEntries(merges),
    });
  }

  // The web's stored diver list (`/athletes/index.json`, worker/app/index.ts), sent unchanged for
  // the app's offline name search (api/v1/README.md). Not `reply`, which would stringify the
  // stored JSON again.
  if (pathname === "/api/v1/athletes/index") {
    const body = await diverIndexJson(db, env.RAW, view);
    return new Response(request.method === "HEAD" ? null : body, {
      status: 200,
      headers: ADMIN_HEADERS,
    });
  }

  const compareMatch = pathname.match(COMPARE_PATH);
  if (compareMatch) {
    const asked = [parseDiverId(compareMatch[1]), parseDiverId(compareMatch[2])];
    const known = asked.filter((id) => id !== null);
    if (known.length !== 2) return notFound(request);
    // A diver merged away in /admin answers with the diver that was kept.
    const merges = await listDiverMerges(db, known);
    const ids = known.map((id) => merges.get(id) ?? id);
    if (ids[0] === ids[1]) return notFound(request);
    const [a, b] = await Promise.all(
      ids.map(async (id) => {
        const [athlete, results] = await Promise.all([
          getVisibleDiver(db, id),
          listDiverResults(db, id, open),
        ]);
        return athlete && results.length > 0 ? { athlete, results } : null;
      }),
    );
    if (!a || !b) return notFound(request);
    return reply(request, {
      athletes: [athleteRef(a.athlete), athleteRef(b.athlete)],
      ...comparisonItem(
        compareDivers(a, b, await listDiverFinals(db, a.athlete.id, b.athlete.id), "en"),
      ),
    });
  }

  const bestsMatch = pathname.match(PERSONAL_BESTS_PATH);
  const placeMatch = pathname.match(PLACE_PATH);
  const athleteMatch = bestsMatch ?? placeMatch ?? pathname.match(ATHLETE_PATH);
  if (athleteMatch) {
    const askedId = parseDiverId(athleteMatch[1]);
    let athlete = askedId === null ? null : await getVisibleDiver(db, askedId);
    if (askedId !== null && !athlete) {
      // A diver merged away in /admin answers with the diver that was kept.
      const keptId = (await listDiverMerges(db, [askedId])).get(askedId);
      if (keptId !== undefined) athlete = await getVisibleDiver(db, keptId);
    }
    if (!athlete) return notFound(request);
    const results = await listDiverResults(db, athlete.id, open);
    if (results.length === 0) return notFound(request);
    if (bestsMatch) {
      return reply(request, {
        athlete: athleteRef(athlete),
        periods: bestsPeriods(results, "en").map(bestsPeriodItem),
      });
    }
    if (placeMatch) {
      const place = await bestPlace(
        db,
        env.RAW,
        results,
        placeMatch[2],
        Number(placeMatch[3]),
        Number(placeMatch[4]),
      );
      if (!place) return notFound(request);
      const { best, ageGroup, club } = place;
      return reply(request, {
        athlete: athleteRef(athlete),
        total: bestTotalItem(best),
        ageGroup,
        club,
      });
    }
    return reply(request, {
      athlete: athleteRef(athlete),
      results: results.map(athleteResult),
      progress: progressItems(results),
    });
  }

  const diveMatch = pathname.match(DIVE_PATH);
  if (diveMatch) {
    const code = diveCodeFromPath(diveMatch[1]);
    if (code === null) return notFound(request);
    const athleteIds = url.searchParams
      .getAll("athlete")
      .map(parseDiverId)
      .filter((id) => id !== null);
    return reply(request, {
      code,
      parts: decodeDiveCode(code),
      ...(await getDiveDetail(db, env.RAW, code, athleteIds, open)),
    });
  }

  if (pathname === "/api/v1/clubs") {
    return reply(request, { clubs: (await listVisibleClubs(db, env.RAW, view)).map(clubItem) });
  }

  const clubMatch = pathname.match(CLUB_PATH);
  if (clubMatch) {
    const clubId = parseDiverId(clubMatch[1]);
    const club = clubId === null ? null : await getVisibleClub(db, env.RAW, clubId, open);
    if (!club) return notFound(request);
    const [{ athletes, meets, stats }, bests] = await Promise.all([
      getClubPage(db, env.RAW, club.id, open),
      getClubBests(db, env.RAW, club.id, open),
    ]);
    return reply(request, {
      club: clubItem(club),
      athletes: athletes.map((a) => ({
        id: a.id,
        name: a.display_name,
        latestMeet: {
          slug: a.latest_meet_slug,
          name: a.latest_meet_name,
          startDate: a.latest_meet_start_date,
          endDate: a.latest_meet_end_date,
        },
      })),
      meets: meets.map((m) => ({
        slug: m.slug,
        name: m.name,
        venue: m.venue,
        city: m.city,
        startDate: m.start_date,
        endDate: m.end_date,
      })),
      ...stats,
      bestInDiveTen: sortRankingLists(bests, "en").map(rankingListItem),
    });
  }

  return notFound(request);
}
