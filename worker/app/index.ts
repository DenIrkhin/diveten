import { DEFAULT_PROVINCE, type Province, type Provinces } from "../../src/domain/province.ts";
import { normalizeName } from "../../src/match/names.ts";
import { ADMIN_HEADERS, fromOtherSite } from "../admin/auth.ts";
import { diveCodeFromPath } from "../dive-code.ts";
import { type Lang, resolveLang } from "../i18n.ts";
import type { Bindings } from "../index.ts";
import { redirectOldHostPage } from "../old-host-redirect.ts";
import { isOpen, ROBOTS_TXT, verifyReader } from "../open-mode.ts";
import { openProvinces } from "../province.ts";
import { parseCalendarState, torontoToday } from "./calendar.ts";
import { compareDivers } from "./compare.ts";
import {
  diverIndexJson,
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
  listUnhiddenDiverIds,
  listVisibleClubs,
  listVisibleEntries,
  searchVisibleDivers,
} from "./data.ts";
import {
  applyMerges,
  FOLLOW_LIMIT,
  followCookie,
  parseDiverId,
  readFollowedIds,
} from "./follow.ts";
import { isMeetLevel, meetLevel } from "./level.ts";
import { entryPersonalBests } from "./personal-best.ts";
import { bestPlace } from "./progress.ts";
import {
  type AppPageContext,
  type AthleteView,
  type ClubsListState,
  type MeetsListState,
  renderAthletePage,
  renderAthletesPage,
  renderCalendarPage,
  renderClubPage,
  renderClubsPage,
  renderComparePage,
  renderComparePickPage,
  renderDivePage,
  renderDivesPage,
  renderEventPage,
  renderMeetPage,
  renderMeetsPage,
  renderNotFoundPage,
  renderPersonalBestsPage,
  renderPlacePage,
  renderSeasonRankingPage,
  renderSettingsPage,
} from "./render.ts";
import { meetSeason, seasonsOf } from "./season.ts";

const APP_CSP_HEADER =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

// The app's static files, each with the content type the Worker sets itself: the service worker
// script needs a JavaScript type and the manifest needs `application/manifest+json`.
export const APP_STATIC_FILES: Record<string, string> = {
  "/app.css": "text/css; charset=utf-8",
  "/app.js": "text/javascript; charset=utf-8",
  "/sw.js": "text/javascript; charset=utf-8",
  "/manifest.webmanifest": "application/manifest+json",
  "/offline.html": "text/html; charset=utf-8",
  "/favicon.svg": "image/svg+xml",
  "/favicon.png": "image/png",
  "/apple-touch-icon.png": "image/png",
  "/icon-192.png": "image/png",
  "/icon-512.png": "image/png",
  "/icon-maskable-512.png": "image/png",
};

// A 302 to the same URL without the one-shot parameters `names`, setting each non-null cookie.
function paramRedirect(url: URL, names: string[], cookies: Array<string | null>): Response {
  const target = new URL(url.href);
  for (const name of names) target.searchParams.delete(name);
  const headers = new Headers({
    location: target.href,
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
  });
  for (const cookie of cookies) {
    if (cookie) headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 302, headers });
}

// App pages name their language and province: the service worker drops pages saved in another one
// (web/public/sw.js).
function htmlResponse(
  html: string,
  status: number,
  method: string,
  setCookie: string | null,
  lang: Lang,
  province: Province,
): Response {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-language": lang,
    "x-diveten-province": province,
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
    "content-security-policy": APP_CSP_HEADER,
  });
  if (setCookie) headers.append("set-cookie", setCookie);
  return new Response(method === "HEAD" ? null : html, { status, headers });
}

const PROVINCE_COOKIE = "diveten-province";

/** The province the reader chose, Quebec when none or one they may no longer read. */
function chosenProvince(request: Request, open: Provinces): Province {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const match = cookieHeader.match(/\bdiveten-province=([A-Z]{2})\b/);
  return open.find((p) => p === match?.[1]) ?? DEFAULT_PROVINCE;
}

function getRailCollapsed(request: Request): boolean {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const match = cookieHeader.match(/\bdiveten-app-rail=([^;]+)/);
  return match ? match[1].trim() === "collapsed" : false;
}

function isValidStartDate(s: string | null): boolean {
  if (!s) return false;
  const d = new Date(s.includes("T") ? s : `${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime());
}

function compareMeetDates(
  aStart: string | null,
  bStart: string | null,
  dir: "asc" | "desc",
): number {
  const aValid = isValidStartDate(aStart);
  const bValid = isValidStartDate(bStart);
  if (aValid && !bValid) return -1;
  if (!aValid && bValid) return 1;
  if (!aValid || !bValid || !aStart || !bStart) return 0;
  const aTime = new Date(`${aStart}T00:00:00Z`).getTime();
  const bTime = new Date(`${bStart}T00:00:00Z`).getTime();
  const diff = aTime - bTime;
  return dir === "desc" ? -diff : diff;
}

export async function handleApp(request: Request, env: Bindings): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const isStaticFile = Object.hasOwn(APP_STATIC_FILES, pathname);
  if (pathname === "/robots.txt" && isOpen(request, env)) {
    return new Response(ROBOTS_TXT, {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  // A page load fetches the style, the script and the icons too: they are not counted.
  const auth = await verifyReader(request, env, !isStaticFile);
  if (!auth.ok) return auth.response;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json(
      { error: "Method Not Allowed" },
      { status: 405, headers: { allow: "GET, HEAD", ...ADMIN_HEADERS } },
    );
  }

  if (
    !isStaticFile &&
    pathname !== "/athletes/index.json" &&
    pathname !== "/api" &&
    pathname !== "/cdn-cgi/access" &&
    !pathname.startsWith("/cdn-cgi/access/")
  ) {
    const redirect = redirectOldHostPage(request, url);
    if (redirect) return redirect;
  }

  const { lang, setCookie } = resolveLang(request);
  const open = openProvinces(env, auth.email);
  // Lists show the chosen province; a record asked for by id is found in any open one.
  const province = chosenProvince(request, open);
  const view = [province];

  // A follow, unfollow, language or rail link opened from another site applies nothing: the
  // reader lands on the same page with the parameter gone and no cookie set, so the parameter
  // cannot ride along on a later same-origin link either.
  if (
    fromOtherSite(request) &&
    ["follow", "unfollow", "lang", "rail", "province"].some((name) => url.searchParams.has(name))
  ) {
    return paramRedirect(url, ["follow", "unfollow", "lang", "rail", "province"], []);
  }

  if (pathname === "/") {
    const location = url.search ? `/meets${url.search}` : "/meets";
    const headers = new Headers({
      location,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    });
    if (setCookie) headers.append("set-cookie", setCookie);
    return new Response(null, { status: 302, headers });
  }

  if (isStaticFile) {
    // The assets service answers `/offline.html` with a 307 to `/offline` (its html handling), and
    // the service worker's precache must get the page itself: read the file at its clean path.
    const assetRequest =
      pathname === "/offline.html" ? new Request(new URL("/offline", url), request) : request;
    const assetRes = await env.ASSETS.fetch(assetRequest);
    const headers = new Headers(assetRes.headers);
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex");
    headers.set("content-type", APP_STATIC_FILES[pathname]);
    if (setCookie) headers.append("set-cookie", setCookie);
    if (request.method === "HEAD") {
      await assetRes.body?.cancel();
    }
    return new Response(request.method === "HEAD" ? null : assetRes.body, {
      status: assetRes.status,
      statusText: assetRes.statusText,
      headers,
    });
  }

  // The diver index Athlètes saves for offline search (web/public/app.js): every diver search
  // can find, with their club and normalized aliases. Built once per data change and stored in
  // R2 (`diverIndexJson`); same Access check and headers as the pages.
  if (pathname === "/athletes/index.json") {
    // The page names the province it was rendered in, so a choice made in another tab since then
    // never files one province's divers under another's address (web/public/app.js).
    const asked = open.find((p) => p === url.searchParams.get("province"));
    const body = await diverIndexJson(env.DB, env.RAW, asked ? [asked] : view);
    return new Response(request.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
      },
    });
  }

  // Consume rail preference if valid
  const railParam = url.searchParams.get("rail");
  if (railParam === "collapsed" || railParam === "expanded") {
    return paramRedirect(
      url,
      ["rail"],
      [
        `diveten-app-rail=${railParam}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`,
        setCookie,
      ],
    );
  }

  // Choosing a province: kept in a cookie. One this reader may not choose changes nothing.
  const provinceParam = url.searchParams.get("province");
  if (provinceParam !== null) {
    const picked = open.find((p) => p === provinceParam);
    return paramRedirect(
      url,
      ["province"],
      [
        picked
          ? `${PROVINCE_COOKIE}=${picked}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`
          : null,
        setCookie,
      ],
    );
  }

  // Follow or unfollow a diver: the list lives in a cookie, written only here.
  const followId = parseDiverId(url.searchParams.get("follow"));
  const unfollowId = parseDiverId(url.searchParams.get("unfollow"));
  if (followId !== null || unfollowId !== null) {
    const cookieIds = readFollowedIds(request);
    const merges = await listDiverMerges(
      env.DB,
      [...cookieIds, followId, unfollowId].filter((id): id is string => id !== null),
    );
    const mappedFollow = followId === null ? null : (merges.get(followId) ?? followId);
    const mappedUnfollow = unfollowId === null ? null : (merges.get(unfollowId) ?? unfollowId);
    const kept = applyMerges(cookieIds, merges).filter(
      (id) => id !== mappedFollow && id !== mappedUnfollow,
    );
    const wanted = mappedFollow ? [mappedFollow, ...kept] : kept;
    const visible = await listUnhiddenDiverIds(env.DB, wanted);
    // A new follow while 30 divers are followed is refused: the follow cookie stays as it is
    // and the diver page says why (`notice=follow-limit`, renderAthletePage). Nobody is dropped.
    if (mappedFollow !== null && kept.filter((id) => visible.has(id)).length >= FOLLOW_LIMIT) {
      const refused = new URL(url.href);
      refused.searchParams.set("notice", "follow-limit");
      return paramRedirect(refused, ["follow", "unfollow"], [setCookie]);
    }
    const next = wanted.filter((id) => visible.has(id));
    return paramRedirect(
      url,
      ["follow", "unfollow", "notice"],
      [followCookie(next, url.protocol === "https:"), setCookie],
    );
  }

  // Legacy redirects (301)
  if (pathname === "/divers") {
    const location = `/athletes${url.search}`;
    const headers = new Headers({
      location,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    });
    if (setCookie) headers.append("set-cookie", setCookie);
    return new Response(null, { status: 301, headers });
  }

  const legacyDiverMatch = pathname.match(
    /^\/divers\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
  );
  if (legacyDiverMatch) {
    const diverId = legacyDiverMatch[1];
    const location = `/athletes/${diverId}${url.search}`;
    const headers = new Headers({
      location,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    });
    if (setCookie) headers.append("set-cookie", setCookie);
    return new Response(null, { status: 301, headers });
  }

  // Followed ids, with any diver merged away mapped to the diver that was kept.
  const cookieIds = readFollowedIds(request);
  const ctx: AppPageContext = {
    lang,
    url,
    railCollapsed: getRailCollapsed(request),
    followedIds: applyMerges(cookieIds, await listDiverMerges(env.DB, cookieIds)),
    province,
    provinces: open,
  };

  if (pathname === "/meets") {
    const query = (url.searchParams.get("q") ?? "").trim();
    const sortParam = url.searchParams.get("sort");
    const dirParam = url.searchParams.get("dir");

    const sort: MeetsListState["sort"] =
      sortParam === "name" ||
      sortParam === "dates" ||
      sortParam === "events" ||
      sortParam === "athletes"
        ? sortParam
        : "dates";

    const dir: MeetsListState["dir"] =
      dirParam === "asc" || dirParam === "desc" ? dirParam : sort === "dates" ? "desc" : "asc";
    const levelParam = url.searchParams.get("level");
    const level = isMeetLevel(levelParam) ? levelParam : null;
    const allSeasons = url.searchParams.get("seasons") === "all";

    let meets = await listPublishedMeets(env.DB, env.RAW, view);

    // This season: the season of the newest published meet with a start date.
    const season = meets.reduce<string | null>((newest, m) => {
      const s = meetSeason(m.start_date);
      return s !== null && (newest === null || s > newest) ? s : newest;
    }, null);

    if (query) {
      const norm = normalizeName(query);
      meets = meets.filter((m) => {
        const nameNorm = normalizeName(m.name);
        const venueNorm = m.venue ? normalizeName(m.venue) : "";
        return nameNorm.includes(norm) || venueNorm.includes(norm);
      });
    }

    if (level) {
      meets = meets.filter((m) => meetLevel(m.level, m.name) === level);
    }

    // Without a search the list opens on this season; `?seasons=all` lists every season,
    // undated meets included.
    let earlierSeasons = false;
    if (!query && !allSeasons && season !== null) {
      const current = meets.filter((m) => meetSeason(m.start_date) === season);
      earlierSeasons = current.length < meets.length;
      meets = current;
    }

    const collator = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
    meets.sort((a, b) => {
      let diff = 0;
      if (sort === "name") {
        diff = collator.compare(a.name, b.name);
      } else if (sort === "dates") {
        diff = compareMeetDates(a.start_date, b.start_date, dir);
        if (diff !== 0) return diff;
      } else if (sort === "events") {
        diff = a.event_count - b.event_count;
      } else if (sort === "athletes") {
        diff = a.athlete_count - b.athlete_count;
      }

      if (diff !== 0) {
        return dir === "desc" && sort !== "dates" ? -diff : diff;
      }

      // Tie-break: normalized name, then slug ascending
      return collator.compare(a.name, b.name) || a.slug.localeCompare(b.slug);
    });

    const state: MeetsListState = { query, sort, dir, level, earlierSeasons };
    return htmlResponse(
      renderMeetsPage(ctx, meets, state),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  // A source file whose meet was merged into another keeps its URL: send it to the canonical slug.
  const canonicalMeetRedirect = (slug: string, suffix: string): Response => {
    const headers = new Headers({
      location: `/meets/${slug}${suffix}${url.search}`,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    });
    if (setCookie) headers.append("set-cookie", setCookie);
    return new Response(null, { status: 301, headers });
  };

  const meetMatch = pathname.match(/^\/meets\/([0-9a-f]{64})$/);
  if (meetMatch) {
    const meet = await getPublishedMeet(env.DB, meetMatch[1], open);
    if (!meet) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    if (meet.slug !== meetMatch[1]) {
      return canonicalMeetRedirect(meet.slug, "");
    }
    const events = await listEvents(env.DB, meet.id);
    const sexParam = url.searchParams.get("sex");
    const selectedSex = sexParam === "F" || sexParam === "M" || sexParam === "X" ? sexParam : null;
    return htmlResponse(
      renderMeetPage(ctx, meet, events, selectedSex),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  const eventMatch = pathname.match(/^\/meets\/([0-9a-f]{64})\/(\d+)$/);
  if (eventMatch) {
    const ordinal = Number(eventMatch[2]);
    const meet = Number.isSafeInteger(ordinal)
      ? await getPublishedMeet(env.DB, eventMatch[1], open)
      : null;
    if (!meet) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    if (meet.slug !== eventMatch[1]) {
      return canonicalMeetRedirect(meet.slug, `/${ordinal}`);
    }
    const event = await getEvent(env.DB, meet.id, ordinal);
    if (!event) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    const [entries, entryDivers] = await Promise.all([
      listVisibleEntries(env.DB, event.id),
      listEntryDivers(env.DB, event.id),
    ]);
    return htmlResponse(
      renderEventPage(ctx, meet, event, entries, entryDivers),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  const entryMatch = pathname.match(/^\/meets\/([0-9a-f]{64})\/(\d+)\/(\d+)$/);
  if (entryMatch) {
    const eventOrdinal = Number(entryMatch[2]);
    const entryOrdinal = Number(entryMatch[3]);
    const meet =
      Number.isSafeInteger(eventOrdinal) && Number.isSafeInteger(entryOrdinal)
        ? await getPublishedMeet(env.DB, entryMatch[1], open)
        : null;
    if (!meet) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    if (meet.slug !== entryMatch[1]) {
      return canonicalMeetRedirect(meet.slug, `/${eventOrdinal}/${entryOrdinal}`);
    }
    const event = await getEvent(env.DB, meet.id, eventOrdinal);
    if (!event) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    const entry = await getVisibleEntry(env.DB, event.id, entryOrdinal);
    if (!entry) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    const [dives, entryDivers] = await Promise.all([
      listDives(env.DB, entry.id),
      listEntryDivers(env.DB, event.id),
    ]);
    const divers = entryDivers.filter((d) => d.entry_id === entry.id);
    const personalBest = await entryPersonalBests(env.DB, meet.slug, event, entry, divers, open);
    return htmlResponse(
      renderDivesPage(ctx, meet, event, entry, divers, dives, personalBest),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  if (pathname === "/ranking") {
    const seasons = seasonsOf(await listPublishedMeets(env.DB, env.RAW, view));
    const asked = url.searchParams.get("season");
    const season = seasons.find((s) => s === asked) ?? seasons[0] ?? null;
    const lists = season === null ? [] : await getSeasonRanking(env.DB, env.RAW, season, view);
    return htmlResponse(
      renderSeasonRankingPage(ctx, { seasons, season, lists }),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  const diveMatch = pathname.match(/^\/dives\/([^/]+)$/);
  if (diveMatch) {
    const code = diveCodeFromPath(diveMatch[1]);
    if (code === null) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    const athleteIds = url.searchParams
      .getAll("athlete")
      .map(parseDiverId)
      .filter((id) => id !== null);
    const detail = await getDiveDetail(env.DB, env.RAW, code, athleteIds, open);
    return htmlResponse(
      renderDivePage(ctx, code, detail),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  if (pathname === "/clubs") {
    const query = (url.searchParams.get("q") ?? "").trim();
    const sortParam = url.searchParams.get("sort");
    const dirParam = url.searchParams.get("dir");

    const sort: ClubsListState["sort"] =
      sortParam === "name" || sortParam === "athletes" || sortParam === "meets"
        ? sortParam
        : "name";

    const dir: ClubsListState["dir"] = dirParam === "asc" || dirParam === "desc" ? dirParam : "asc";

    let clubs = await listVisibleClubs(env.DB, env.RAW, view);

    if (query) {
      const norm = normalizeName(query);
      clubs = clubs.filter((c) => {
        const codeNorm = normalizeName(c.code);
        const nameNorm = normalizeName(c.name);
        return codeNorm.includes(norm) || nameNorm.includes(norm);
      });
    }

    const collator = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
    clubs.sort((a, b) => {
      let diff = 0;
      if (sort === "name") {
        diff = collator.compare(a.name, b.name);
      } else if (sort === "athletes") {
        diff = a.athlete_count - b.athlete_count;
      } else if (sort === "meets") {
        diff = a.meet_count - b.meet_count;
      }

      if (diff !== 0) {
        return dir === "desc" ? -diff : diff;
      }

      // Tie-break: code, then name, then ID
      return collator.compare(a.code, b.code) || a.id.localeCompare(b.id);
    });

    const state: ClubsListState = { query, sort, dir };
    return htmlResponse(
      renderClubsPage(ctx, clubs, state),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  const clubMatch = pathname.match(
    /^\/clubs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
  );
  if (clubMatch) {
    const clubId = clubMatch[1];
    const club = await getVisibleClub(env.DB, env.RAW, clubId, open);
    if (!club) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    const [{ athletes, meets, stats }, bests] = await Promise.all([
      getClubPage(env.DB, env.RAW, club.id, open),
      getClubBests(env.DB, env.RAW, club.id, open),
    ]);
    return htmlResponse(
      renderClubPage(ctx, club, athletes, meets, stats, bests),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  if (pathname === "/athletes") {
    const query = (url.searchParams.get("q") ?? "").trim();
    const normalized = normalizeName(query);
    const followed = await listFollowedResults(env.DB, ctx.followedIds, open);
    if (normalized.length < 2) {
      return htmlResponse(
        renderAthletesPage(ctx, followed, query, true, [], false),
        200,
        request.method,
        setCookie,
        lang,
        province,
      );
    }
    const rows = await searchVisibleDivers(env.DB, env.RAW, normalized, view);
    const hasMore = rows.length > 50;
    const athletes = rows.slice(0, 50);
    return htmlResponse(
      renderAthletesPage(ctx, followed, query, false, athletes, hasMore),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  // The second diver of a comparison is picked by name, then both are side by side.
  const compareMatch = pathname.match(
    /^\/athletes\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/compare(?:\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?$/i,
  );
  if (compareMatch) {
    const asked = compareMatch.slice(1).flatMap((id) => (id ? [id.toLowerCase()] : []));
    // A diver merged away in /admin: the old link opens the diver that was kept.
    const merges = await listDiverMerges(env.DB, asked);
    const ids = asked.map((id) => merges.get(id) ?? id);
    const [first, second] = ids;
    const redirect = (location: string): Response => {
      const headers = new Headers({
        location: `${location}${url.search}`,
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
      });
      if (setCookie) headers.append("set-cookie", setCookie);
      return new Response(null, { status: 302, headers });
    };
    if (first === second) return redirect(`/athletes/${first}/compare`);
    if (ids.some((id, i) => id !== asked[i])) {
      return redirect(`/athletes/${first}/compare${second ? `/${second}` : ""}`);
    }
    const divers = await Promise.all(
      ids.map(async (id) => {
        const [athlete, results] = await Promise.all([
          getVisibleDiver(env.DB, id),
          listDiverResults(env.DB, id, open),
        ]);
        return athlete && results.length > 0 ? { athlete, results } : null;
      }),
    );
    const [a, b] = divers;
    if (!a || b === null) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    if (b) {
      const finals = await listDiverFinals(env.DB, a.athlete.id, b.athlete.id);
      const comparison = compareDivers(a, b, finals, lang);
      return htmlResponse(
        renderComparePage(ctx, [a.athlete, b.athlete], comparison),
        200,
        request.method,
        setCookie,
        lang,
        province,
      );
    }
    const query = (url.searchParams.get("q") ?? "").trim();
    const normalized = normalizeName(query);
    const rows =
      normalized.length < 2 ? null : await searchVisibleDivers(env.DB, env.RAW, normalized, view);
    return htmlResponse(
      renderComparePickPage(
        ctx,
        a.athlete,
        query,
        rows?.slice(0, 50).filter((d) => d.id !== a.athlete.id) ?? null,
        (rows?.length ?? 0) > 50,
      ),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  // `/bests/{slug}/{event}/{entry}`: the places of the personal best set with that result.
  const athleteMatch = pathname.match(
    /^\/athletes\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/bests(?:\/([0-9a-f]{64})\/(\d+)\/(\d+))?)?$/i,
  );
  if (athleteMatch) {
    const athleteId = athleteMatch[1];
    const bests = athleteMatch[2] !== undefined;
    const placeSlug = athleteMatch[3];
    const [athlete, results] = await Promise.all([
      getVisibleDiver(env.DB, athleteId),
      listDiverResults(env.DB, athleteId, open),
    ]);
    if (!athlete) {
      // A diver merged away in /admin: the old link opens the diver that was kept.
      const oldId = athleteId.toLowerCase();
      const keptId = (await listDiverMerges(env.DB, [oldId])).get(oldId);
      if (keptId !== undefined) {
        const headers = new Headers({
          location: `/athletes/${keptId}${athleteMatch[2] ?? ""}${url.search}`,
          "cache-control": "no-store",
          "x-robots-tag": "noindex",
        });
        if (setCookie) headers.append("set-cookie", setCookie);
        return new Response(null, { status: 301, headers });
      }
    }
    if (!athlete || results.length === 0) {
      return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    if (placeSlug !== undefined) {
      const place = await bestPlace(
        env.DB,
        env.RAW,
        results,
        placeSlug,
        Number(athleteMatch[4]),
        Number(athleteMatch[5]),
      );
      return place
        ? htmlResponse(
            renderPlacePage(ctx, athlete, place),
            200,
            request.method,
            setCookie,
            lang,
            province,
          )
        : htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
    }
    const view: AthleteView = url.searchParams.get("view") === "board" ? "board" : "meets";
    return htmlResponse(
      bests
        ? renderPersonalBestsPage(ctx, athlete, results)
        : renderAthletePage(ctx, athlete, results, view),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  if (pathname === "/calendar") {
    // The calendar is Plongeon Québec's.
    const calendar = province === DEFAULT_PROVINCE ? await getLatestCalendar(env.DB) : null;
    return htmlResponse(
      renderCalendarPage(
        ctx,
        calendar,
        torontoToday(new Date()),
        parseCalendarState(url.searchParams),
      ),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  if (pathname === "/settings") {
    const followed = await listFollowedResults(env.DB, ctx.followedIds, open);
    return htmlResponse(
      renderSettingsPage(ctx, followed),
      200,
      request.method,
      setCookie,
      lang,
      province,
    );
  }

  return htmlResponse(renderNotFoundPage(ctx), 404, request.method, setCookie, lang, province);
}
