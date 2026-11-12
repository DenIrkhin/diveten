import { normalizeName } from "../../src/match/names.ts";
import { ADMIN_HEADERS, verifyAccessAssertion } from "../admin/auth.ts";
import { resolveLang } from "../i18n.ts";
import type { Bindings } from "../index.ts";
import {
  getEvent,
  getPublishedMeet,
  getVisibleDiver,
  getVisibleEntry,
  listDiverResults,
  listDives,
  listEntryDivers,
  listEvents,
  listPublishedMeets,
  listVisibleEntries,
  searchVisibleDivers,
} from "./data.ts";
import {
  renderDiverPage,
  renderDiversPage,
  renderDivesPage,
  renderEventPage,
  renderMeetPage,
  renderMeetsPage,
  renderNotFoundPage,
} from "./render.ts";

const APP_CSP_HEADER =
  "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function htmlResponse(
  html: string,
  status: number,
  method: string,
  setCookie: string | null,
): Response {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
    "content-security-policy": APP_CSP_HEADER,
  });
  if (setCookie) headers.append("set-cookie", setCookie);
  return new Response(method === "HEAD" ? null : html, { status, headers });
}

export async function handleApp(request: Request, env: Bindings): Promise<Response> {
  const auth = await verifyAccessAssertion(request, env);
  if (!auth.ok) return auth.response;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json(
      { error: "Method Not Allowed" },
      { status: 405, headers: { allow: "GET, HEAD", ...ADMIN_HEADERS } },
    );
  }

  const url = new URL(request.url);
  const { lang, setCookie } = resolveLang(request);
  const { pathname } = url;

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

  if (
    pathname === "/app.css" ||
    pathname === "/favicon.svg" ||
    pathname === "/favicon.png" ||
    pathname === "/apple-touch-icon.png"
  ) {
    const assetRes = await env.ASSETS.fetch(request);
    const headers = new Headers(assetRes.headers);
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex");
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

  if (pathname === "/meets") {
    const meets = await listPublishedMeets(env.DB);
    return htmlResponse(renderMeetsPage(lang, url, meets), 200, request.method, setCookie);
  }

  const meetMatch = pathname.match(/^\/meets\/([0-9a-f]{64})$/);
  if (meetMatch) {
    const meet = await getPublishedMeet(env.DB, meetMatch[1]);
    if (!meet) {
      return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
    }
    const events = await listEvents(env.DB, meet.id);
    return htmlResponse(renderMeetPage(lang, url, meet, events), 200, request.method, setCookie);
  }

  const eventMatch = pathname.match(/^\/meets\/([0-9a-f]{64})\/(\d+)$/);
  if (eventMatch) {
    const ordinal = Number(eventMatch[2]);
    const meet = Number.isSafeInteger(ordinal)
      ? await getPublishedMeet(env.DB, eventMatch[1])
      : null;
    if (!meet) {
      return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
    }
    const event = await getEvent(env.DB, meet.id, ordinal);
    if (!event) {
      return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
    }
    const [entries, entryDivers] = await Promise.all([
      listVisibleEntries(env.DB, event.id),
      listEntryDivers(env.DB, event.id),
    ]);
    return htmlResponse(
      renderEventPage(lang, url, meet, event, entries, entryDivers),
      200,
      request.method,
      setCookie,
    );
  }

  const entryMatch = pathname.match(/^\/meets\/([0-9a-f]{64})\/(\d+)\/(\d+)$/);
  if (entryMatch) {
    const eventOrdinal = Number(entryMatch[2]);
    const entryOrdinal = Number(entryMatch[3]);
    const meet =
      Number.isSafeInteger(eventOrdinal) && Number.isSafeInteger(entryOrdinal)
        ? await getPublishedMeet(env.DB, entryMatch[1])
        : null;
    if (!meet) {
      return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
    }
    const event = await getEvent(env.DB, meet.id, eventOrdinal);
    if (!event) {
      return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
    }
    const entry = await getVisibleEntry(env.DB, event.id, entryOrdinal);
    if (!entry) {
      return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
    }
    const [dives, entryDivers] = await Promise.all([
      listDives(env.DB, entry.id),
      listEntryDivers(env.DB, event.id),
    ]);
    const divers = entryDivers.filter((d) => d.entry_id === entry.id);
    return htmlResponse(
      renderDivesPage(lang, url, meet, event, entry, divers, dives),
      200,
      request.method,
      setCookie,
    );
  }

  if (pathname === "/divers") {
    const query = (url.searchParams.get("q") ?? "").trim();
    const normalized = normalizeName(query);
    if (normalized.length < 2) {
      return htmlResponse(
        renderDiversPage(lang, url, query, true, [], false),
        200,
        request.method,
        setCookie,
      );
    }
    const pattern = `%${normalized.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = await searchVisibleDivers(env.DB, pattern);
    const hasMore = rows.length > 50;
    const divers = rows.slice(0, 50);
    return htmlResponse(
      renderDiversPage(lang, url, query, false, divers, hasMore),
      200,
      request.method,
      setCookie,
    );
  }

  const diverMatch = pathname.match(
    /^\/divers\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
  );
  if (diverMatch) {
    const diverId = diverMatch[1];
    const [diver, results] = await Promise.all([
      getVisibleDiver(env.DB, diverId),
      listDiverResults(env.DB, diverId),
    ]);
    if (!diver || results.length === 0) {
      return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
    }
    const ownerEmail = env.OWNER_EMAIL?.trim() || null;
    return htmlResponse(
      renderDiverPage(lang, url, diver, results, ownerEmail),
      200,
      request.method,
      setCookie,
    );
  }

  return htmlResponse(renderNotFoundPage(lang, url), 404, request.method, setCookie);
}
