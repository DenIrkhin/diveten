import { sql } from "kysely";
import { resultsSexOfDiversSql } from "../src/domain/results-sex.ts";
import { compareParserVersions, parseParserVersion } from "../src/ingest/booklet.ts";
import {
  CANDIDATE_PAIR_CEILING,
  DAILY_INGEST_ROW_BUDGET,
  INGEST_CANDIDATE_PAIR_CEILING_CODE,
  INGEST_DAILY_WRITE_BUDGET_CODE,
  INGEST_REQUEST_ROW_CEILING_CODE,
  MERGE_PAIR_CEILING,
} from "../src/ingest/budget.ts";
import { seasonStartYearBounds } from "../src/ingest/source-pages.ts";
import {
  type CalendarEntry,
  type CalendarLink,
  type CalendarRequestBody,
  type CalendarResponse,
  type CalendarSection,
  type DiverDates,
  type DiverObservation,
  HELD_SCORE,
  INGEST_STEP_HEADER,
  type IngestRequestBody,
  type IngestResponse,
  type IngestStateResponse,
  type MatchedResponse,
  type MergePairResult,
  type MergesResponse,
  STATE_PAGE_FILES,
} from "../src/ingest/types.ts";
import { normalizeName } from "../src/match/names.ts";
import { publishReadyMeets } from "./auto-publish.ts";
import {
  createDb,
  executeBatch,
  type IngestLogKind,
  resultsChanged,
  sumRowsWritten,
} from "./db.ts";
import { candidateBetweenSql, diversShareEventSql, mergeSameNamePair } from "./diver-merge.ts";
import type { Bindings } from "./index.ts";
import {
  chunkJsonArray,
  IngestRequestRowCeilingError,
  PayloadTooLargeError,
  StoreConflictError,
  storeBookletAtomic,
} from "./store.ts";
import { newestTestMail } from "./test-mail.ts";

const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB limit
const MAX_RAW_BODY_BYTES = 25 * 1024 * 1024; // 25 MiB limit
const MAX_CALENDAR_BODY_BYTES = 256 * 1024; // 256 KiB limit
const MAX_PUBLISH_BODY_BYTES = 1024;

const COMMON_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
};

export async function verifyIngestAuth(
  request: Request,
  env: Bindings,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const token = env.INGEST_TOKEN;
  if (!token) {
    return {
      ok: false,
      response: Response.json(
        { error: "Authentication configuration missing" },
        { status: 503, headers: COMMON_HEADERS },
      ),
    };
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return {
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401, headers: COMMON_HEADERS }),
    };
  }

  const providedToken = authHeader.slice(7);
  const enc = new TextEncoder();
  const providedHash = await crypto.subtle.digest("SHA-256", enc.encode(providedToken));
  const expectedHash = await crypto.subtle.digest("SHA-256", enc.encode(token));

  const match = crypto.subtle.timingSafeEqual(
    new Uint8Array(providedHash),
    new Uint8Array(expectedHash),
  );
  if (!match) {
    return {
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401, headers: COMMON_HEADERS }),
    };
  }

  return { ok: true };
}

function isValidSourceUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
async function readBodyWithCap(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: 413 }> {
  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declaredBytes = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await request.body?.cancel().catch(() => {});
      return { ok: false, status: 413 };
    }
  }
  if (!request.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, bytes: merged };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function isNonNullableObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function isPositiveInteger(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && val > 0;
}

function isInteger(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val);
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val);
}

const VALID_SEX: Record<string, true> = { F: true, M: true, X: true };
const VALID_APPARATUS: Record<string, true> = {
  "1m": true,
  "3m": true,
  platform: true,
  synchro_3m: true,
  synchro_10m: true,
  team: true,
  handstand: true,
  high_diving: true,
  rip: true,
};
const VALID_ROUND: Record<string, true> = {
  prelim: true,
  semi: true,
  final: true,
  repechage: true,
};
const VALID_CHECK: Record<string, true> = { ok: true, failed: true, skipped: true };
const VALID_STATUS: Record<string, true> = { ranked: true, exhibition: true, visitor: true };
/** One diver, a synchro pair, or a team of up to four. */
const MAX_ENTRY_DIVERS = 4;

function validateIngestPayload(
  payload: unknown,
): { ok: true; data: IngestRequestBody } | { ok: false; error: string } {
  if (!isNonNullableObject(payload)) {
    return { ok: false, error: "Malformed payload: must be a JSON object" };
  }

  const { source, booklet } = payload;
  if (!isNonNullableObject(source) || !isNonNullableObject(booklet)) {
    return { ok: false, error: "Missing or invalid source or booklet in payload" };
  }

  if (typeof source.url !== "string" || !isValidSourceUrl(source.url)) {
    return { ok: false, error: "Invalid source URL: must be HTTPS or loopback HTTP" };
  }

  if (typeof source.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(source.sha256)) {
    return { ok: false, error: "Invalid sha256: must be 64-char hex" };
  }

  if (typeof source.fetchedAt !== "string" || source.fetchedAt.trim() === "") {
    return { ok: false, error: "source.fetchedAt must be a nonempty string" };
  }

  if (typeof source.parserVersion !== "string" || source.parserVersion.trim() === "") {
    return { ok: false, error: "source.parserVersion must be a nonempty string" };
  }
  try {
    parseParserVersion(source.parserVersion);
  } catch {
    return { ok: false, error: "source.parserVersion must be a dotted numeric version" };
  }
  if (payload.reread !== undefined && typeof payload.reread !== "boolean") {
    return { ok: false, error: "reread must be a boolean" };
  }

  // Meet
  const meet = booklet.meet;
  if (!isNonNullableObject(meet)) {
    return { ok: false, error: "booklet.meet must be an object" };
  }
  if (typeof meet.name !== "string") {
    return { ok: false, error: "meet.name must be a string" };
  }
  if (typeof meet.venue !== "string") {
    return { ok: false, error: "meet.venue must be a string" };
  }
  if (meet.startDate !== null && typeof meet.startDate !== "string") {
    return { ok: false, error: "meet.startDate must be a string or null" };
  }
  if (meet.endDate !== null && typeof meet.endDate !== "string") {
    return { ok: false, error: "meet.endDate must be a string or null" };
  }
  if (meet.datesFromPrintStamps !== undefined && meet.datesFromPrintStamps !== true) {
    return { ok: false, error: "meet.datesFromPrintStamps must be true when present" };
  }

  // Problems
  if (!Array.isArray(booklet.problems)) {
    return { ok: false, error: "booklet.problems must be an array" };
  }
  for (const p of booklet.problems) {
    if (!isNonNullableObject(p)) {
      return { ok: false, error: "Problem record must be an object" };
    }
    if (!isPositiveInteger(p.line)) {
      return { ok: false, error: "Problem line must be a positive integer" };
    }
    if (typeof p.reason !== "string") {
      return { ok: false, error: "Problem reason must be a string" };
    }
  }

  // Events
  if (!Array.isArray(booklet.events)) {
    return { ok: false, error: "booklet.events must be an array" };
  }
  if (booklet.events.length === 0) {
    return { ok: false, error: "Zero results events is unsupported" };
  }

  for (const ev of booklet.events) {
    if (!isNonNullableObject(ev)) {
      return { ok: false, error: "Event record must be an object" };
    }
    if (!isPositiveInteger(ev.line)) {
      return { ok: false, error: "Event line must be a positive integer" };
    }
    if (typeof ev.title !== "string") {
      return { ok: false, error: "Event title must be a string" };
    }
    if (ev.sex !== null && (typeof ev.sex !== "string" || !Object.hasOwn(VALID_SEX, ev.sex))) {
      return { ok: false, error: "Event sex must be 'F', 'M', 'X', or null" };
    }
    if (typeof ev.ageGroup !== "string") {
      return { ok: false, error: "Event ageGroup must be a string" };
    }
    if (
      ev.apparatus !== null &&
      (typeof ev.apparatus !== "string" || !Object.hasOwn(VALID_APPARATUS, ev.apparatus))
    ) {
      return { ok: false, error: "Event apparatus must be a declared apparatus or null" };
    }
    if (
      ev.round !== null &&
      (typeof ev.round !== "string" || !Object.hasOwn(VALID_ROUND, ev.round))
    ) {
      return {
        ok: false,
        error: "Event round must be 'prelim', 'semi', 'final', 'repechage', or null",
      };
    }
    if (ev.judges !== null && !isPositiveInteger(ev.judges)) {
      return { ok: false, error: "Event judges must be a positive integer or null" };
    }

    if (!Array.isArray(ev.entries)) {
      return { ok: false, error: "Event entries must be an array" };
    }

    for (const entry of ev.entries) {
      if (!isNonNullableObject(entry)) {
        return { ok: false, error: "Entry record must be an object" };
      }
      if (!isPositiveInteger(entry.line)) {
        return { ok: false, error: "Entry line must be a positive integer" };
      }
      if (!isInteger(entry.rank)) {
        return { ok: false, error: "Entry rank must be an integer" };
      }
      if (typeof entry.status !== "string" || !Object.hasOwn(VALID_STATUS, entry.status)) {
        return { ok: false, error: "Entry status must be 'ranked', 'exhibition', or 'visitor'" };
      }
      if (
        !Array.isArray(entry.divers) ||
        entry.divers.length < 1 ||
        entry.divers.length > MAX_ENTRY_DIVERS
      ) {
        return {
          ok: false,
          error: `Entry divers must contain 1 to ${MAX_ENTRY_DIVERS} diver names`,
        };
      }
      const entryDivers = entry.divers.length;
      // Partners of a synchro pair are two people, also when the booklet prints one surname for both.
      const pair =
        entryDivers === 2 && (ev.apparatus === "synchro_3m" || ev.apparatus === "synchro_10m");
      const seenNames = new Set<string>();
      for (const diver of entry.divers) {
        const normalizedDiver = typeof diver === "string" ? normalizeName(diver) : "";
        if (normalizedDiver.length === 0) {
          return { ok: false, error: "Diver name cannot normalize to empty string" };
        }
        if (seenNames.has(normalizedDiver) && !pair) {
          return { ok: false, error: "Entry divers must not repeat a normalized diver name" };
        }
        seenNames.add(normalizedDiver);
      }
      if (typeof entry.group !== "string") {
        return { ok: false, error: "Entry group must be a string" };
      }
      if (typeof entry.club !== "string") {
        return { ok: false, error: "Entry club must be a string" };
      }
      if (!isFiniteNumber(entry.total)) {
        return { ok: false, error: "Entry total must be a finite number" };
      }
      if (!isFiniteNumber(entry.carriedTotal)) {
        return { ok: false, error: "Entry carriedTotal must be a finite number" };
      }

      if (!Array.isArray(entry.dives)) {
        return { ok: false, error: "Entry dives must be an array" };
      }

      const seenRounds = new Set<number>();
      for (const dive of entry.dives) {
        if (!isNonNullableObject(dive)) {
          return { ok: false, error: "Dive record must be an object" };
        }
        if (!isPositiveInteger(dive.line)) {
          return { ok: false, error: "Dive line must be a positive integer" };
        }
        if (!isPositiveInteger(dive.roundNo)) {
          return { ok: false, error: "Dive roundNo must be a positive integer" };
        }
        if (seenRounds.has(dive.roundNo)) {
          return { ok: false, error: "Entry dives must not repeat a roundNo" };
        }
        seenRounds.add(dive.roundNo);
        if (dive.height !== null && typeof dive.height !== "string") {
          return { ok: false, error: "Dive height must be a string or null" };
        }
        if (
          !Array.isArray(dive.diverIndexes) ||
          !dive.diverIndexes.every(
            (index, at, all) =>
              isInteger(index) && index >= 0 && index < entryDivers && all.indexOf(index) === at,
          )
        ) {
          return {
            ok: false,
            error: "Dive diverIndexes must be distinct indexes into the entry's divers",
          };
        }
        if (typeof dive.code !== "string") {
          return { ok: false, error: "Dive code must be a string" };
        }
        if (!isFiniteNumber(dive.dd)) {
          return { ok: false, error: "Dive dd must be a finite number" };
        }
        if (
          !Array.isArray(dive.scores) ||
          !dive.scores.every((s) => typeof s === "number" && Number.isFinite(s))
        ) {
          return { ok: false, error: "Dive scores must be an array of finite numbers" };
        }
        if (!isFiniteNumber(dive.penalty)) {
          return { ok: false, error: "Dive penalty must be a finite number" };
        }
        if (!isFiniteNumber(dive.points)) {
          return { ok: false, error: "Dive points must be a finite number" };
        }
        if (!isFiniteNumber(dive.runningTotal)) {
          return { ok: false, error: "Dive runningTotal must be a finite number" };
        }
        if (dive.rankAfter !== null && !isInteger(dive.rankAfter)) {
          return { ok: false, error: "Dive rankAfter must be an integer or null" };
        }
        if (typeof dive.performed !== "boolean") {
          return { ok: false, error: "Dive performed must be a boolean" };
        }
        if (typeof dive.check !== "string" || !Object.hasOwn(VALID_CHECK, dive.check)) {
          return { ok: false, error: "Dive check must be 'ok', 'failed', or 'skipped'" };
        }
      }
    }
  }

  return { ok: true, data: payload as unknown as IngestRequestBody };
}

function isRealIsoDate(val: unknown): val is string {
  if (typeof val !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const d = new Date(`${val}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === val;
}

function isNullableText(val: unknown, max: number): val is string | null {
  return val === null || (typeof val === "string" && val.length <= max);
}

const CALENDAR_SECTIONS: Record<string, true> = { provincial: true, other: true, regional: true };
const MAX_CALENDAR_ENTRIES = 100;
const MAX_CALENDAR_LINKS = 10;

function validateCalendarPayload(
  payload: unknown,
  now: Date,
): { ok: true; data: CalendarRequestBody } | { ok: false; error: string } {
  if (!isNonNullableObject(payload)) {
    return { ok: false, error: "Malformed payload: must be a JSON object" };
  }
  const { season, sourceUrl, entries } = payload;
  const seasonMatch = typeof season === "string" ? /^(\d{4})-(\d{4})$/.exec(season) : null;
  if (!seasonMatch || Number(seasonMatch[2]) !== Number(seasonMatch[1]) + 1) {
    return { ok: false, error: "Invalid season: expected YYYY-YYYY with consecutive years" };
  }
  const startYear = Number(seasonMatch[1]);
  const bounds = seasonStartYearBounds(now);
  if (startYear < bounds.min || startYear > bounds.max) {
    return { ok: false, error: "Invalid season: start year outside supported range" };
  }
  if (typeof sourceUrl !== "string" || sourceUrl.length > 2000 || !isValidSourceUrl(sourceUrl)) {
    return { ok: false, error: "Invalid sourceUrl: must be HTTPS or loopback HTTP" };
  }
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_CALENDAR_ENTRIES) {
    return { ok: false, error: `entries must be an array of 1 to ${MAX_CALENDAR_ENTRIES}` };
  }

  const clean: CalendarEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e: unknown = entries[i];
    const at = `entries[${i}]`;
    if (!isNonNullableObject(e)) return { ok: false, error: `${at} must be an object` };
    if (typeof e.section !== "string" || !Object.hasOwn(CALENDAR_SECTIONS, e.section)) {
      return { ok: false, error: `${at}.section is invalid` };
    }
    if (typeof e.title !== "string" || e.title.trim() === "" || e.title.length > 200) {
      return { ok: false, error: `${at}.title must be a nonblank string up to 200 characters` };
    }
    if (!isNullableText(e.dateText, 100)) {
      return { ok: false, error: `${at}.dateText must be null or a string up to 100 characters` };
    }
    if (e.startDate !== null && !isRealIsoDate(e.startDate)) {
      return { ok: false, error: `${at}.startDate must be null or a real YYYY-MM-DD date` };
    }
    if (e.endDate !== null && !isRealIsoDate(e.endDate)) {
      return { ok: false, error: `${at}.endDate must be null or a real YYYY-MM-DD date` };
    }
    if (e.endDate !== null && e.startDate === null) {
      return { ok: false, error: `${at}.endDate needs a startDate` };
    }
    if (
      typeof e.startDate === "string" &&
      typeof e.endDate === "string" &&
      e.startDate > e.endDate
    ) {
      return { ok: false, error: `${at}.startDate is after endDate` };
    }
    if (!isNullableText(e.place, 300)) {
      return { ok: false, error: `${at}.place must be null or a string up to 300 characters` };
    }
    if (!isNullableText(e.sportityCode, 50)) {
      return {
        ok: false,
        error: `${at}.sportityCode must be null or a string up to 50 characters`,
      };
    }
    if (!Array.isArray(e.links) || e.links.length > MAX_CALENDAR_LINKS) {
      return { ok: false, error: `${at}.links must be an array of up to ${MAX_CALENDAR_LINKS}` };
    }
    const links: CalendarLink[] = [];
    for (const link of e.links as unknown[]) {
      if (
        !isNonNullableObject(link) ||
        typeof link.label !== "string" ||
        link.label.trim() === "" ||
        link.label.length > 100 ||
        typeof link.url !== "string" ||
        link.url.length > 2000 ||
        !isValidSourceUrl(link.url)
      ) {
        return { ok: false, error: `${at}.links holds an invalid link` };
      }
      links.push({ label: link.label, url: link.url });
    }
    clean.push({
      section: e.section as CalendarSection,
      title: e.title,
      dateText: e.dateText,
      startDate: e.startDate,
      endDate: e.endDate,
      place: e.place,
      sportityCode: e.sportityCode,
      links,
    });
  }
  return { ok: true, data: { season: season as string, sourceUrl, entries: clean } };
}

function codedRefusal(status: number, code: string, error: string): Response {
  return Response.json({ code, error }, { status, headers: COMMON_HEADERS });
}

function dailyBudgetRefusal(): Response {
  return codedRefusal(429, INGEST_DAILY_WRITE_BUDGET_CODE, "Daily ingest write budget exceeded");
}

/** The UTC date to charge, captured right before the read; null when the day is full. Throws on a read failure, which stops the write. */
async function admitIngestForToday(d1: D1Database): Promise<string | null> {
  const utcDate = new Date().toISOString().slice(0, 10);
  const row = await d1
    .prepare("SELECT rows_written FROM ingest_write_budget WHERE utc_date = ?1")
    .bind(utcDate)
    .first<{ rows_written: number }>();
  return (row?.rows_written ?? 0) >= DAILY_INGEST_ROW_BUDGET ? null : utcDate;
}

/** Adds a committed batch's rows to today's counter; a 500 reply when the charge fails (the batch stays committed, never rerun). */
async function chargeIngestForToday(
  d1: D1Database,
  utcDate: string,
  rowsWritten: number,
): Promise<Response | null> {
  if (rowsWritten <= 0) return null;
  try {
    await d1
      .prepare(
        "INSERT INTO ingest_write_budget (utc_date, rows_written) VALUES (?1, ?2) " +
          "ON CONFLICT(utc_date) DO UPDATE SET rows_written = rows_written + excluded.rows_written",
      )
      .bind(utcDate, rowsWritten)
      .run();
    return null;
  } catch {
    console.error("Failed to charge the daily ingest write budget");
    return Response.json(
      { error: "Internal Server Error" },
      { status: 500, headers: COMMON_HEADERS },
    );
  }
}

/** True for the coded budget and ceiling refusals, which the audit log skips. */
async function isCodedBudgetRefusal(kind: IngestLogKind, response: Response): Promise<boolean> {
  if (kind !== "booklet" && kind !== "calendar" && kind !== "candidates") return false;
  if (response.status !== 429 && response.status !== 413) return false;
  try {
    const body = (await response.clone().json()) as Record<string, unknown>;
    return (
      body.code === INGEST_DAILY_WRITE_BUDGET_CODE ||
      body.code === INGEST_REQUEST_ROW_CEILING_CODE ||
      body.code === INGEST_CANDIDATE_PAIR_CEILING_CODE
    );
  } catch {
    return false;
  }
}

async function routeIngest(request: Request, env: Bindings): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;

  if (pathname === "/api/ingest/raw" || pathname.startsWith("/api/ingest/raw/")) {
    if (request.method !== "PUT" && request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET, PUT", ...COMMON_HEADERS } },
      );
    }

    const rawSha = pathname === "/api/ingest/raw" ? "" : pathname.slice("/api/ingest/raw/".length);
    if (!/^[0-9a-f]{64}$/i.test(rawSha)) {
      return Response.json(
        { error: "Invalid sha256: must be 64-char hex" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    const expectedSha256 = rawSha.toLowerCase();

    if (request.method === "GET") {
      const object = await env.RAW.get(`iss_booklet/${expectedSha256}.pdf`);
      if (!object) {
        return Response.json({ error: "Not Found" }, { status: 404, headers: COMMON_HEADERS });
      }
      return new Response(object.body, {
        status: 200,
        headers: { ...COMMON_HEADERS, "content-type": "application/pdf" },
      });
    }

    const bodyResult = await readBodyWithCap(request, MAX_RAW_BODY_BYTES);
    if (!bodyResult.ok) {
      return Response.json(
        { error: "Payload Too Large: raw PDF exceeds 25 MiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }

    const actualSha256 = await sha256Hex(bodyResult.bytes);
    if (actualSha256 !== expectedSha256) {
      return Response.json(
        { error: "SHA-256 digest mismatch" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    const rawKey = `iss_booklet/${expectedSha256}.pdf`;
    const existing = await env.RAW.head(rawKey);
    if (existing) {
      return Response.json(
        { status: "exists", sha256: expectedSha256 },
        { status: 200, headers: COMMON_HEADERS },
      );
    }

    await env.RAW.put(rawKey, bodyResult.bytes, {
      httpMetadata: { contentType: "application/pdf" },
    });
    return Response.json(
      { status: "stored", sha256: expectedSha256 },
      { status: 200, headers: COMMON_HEADERS },
    );
  }

  if (pathname === "/api/ingest") {
    if (request.method !== "POST") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "POST", ...COMMON_HEADERS } },
      );
    }

    const bodyResult = await readBodyWithCap(request, MAX_BODY_BYTES);
    if (!bodyResult.ok) {
      return Response.json(
        { error: "Payload Too Large: envelope exceeds 8 MiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }
    const bodyText = new TextDecoder().decode(bodyResult.bytes);
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyText);
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    const validation = validateIngestPayload(rawJson);
    if (!validation.ok) {
      return Response.json({ error: validation.error }, { status: 400, headers: COMMON_HEADERS });
    }

    const { source, booklet } = validation.data;
    const reread = validation.data.reread === true;
    const sha256 = source.sha256.toLowerCase();
    const db = createDb(env.DB);
    // Check if source sha256 is already known
    const existing = await db
      .selectFrom("source_file")
      .select(["id", "parser_version"])
      .where("sha256", "=", sha256)
      .executeTakeFirst();
    if (existing?.id) {
      // A known hash is skipped unless this is an explicit re-read of an older parser version.
      let outdated = false;
      if (reread) {
        try {
          outdated = compareParserVersions(existing.parser_version, source.parserVersion) < 0;
        } catch {
          return Response.json(
            { error: "Stored parser version is invalid" },
            { status: 500, headers: COMMON_HEADERS },
          );
        }
      }
      if (!outdated) {
        const skipped: IngestResponse = { status: "skipped", sha256, rowsWritten: 0 };
        return Response.json(skipped, { status: 200, headers: COMMON_HEADERS });
      }
    } else if (reread) {
      return Response.json(
        { error: "Cannot re-read a source that is not stored" },
        { status: 409, headers: COMMON_HEADERS },
      );
    }

    // Check private raw object in R2
    const rawKey = `iss_booklet/${sha256}.pdf`;
    const rawHead = await env.RAW.head(rawKey);
    if (!rawHead) {
      return Response.json(
        { error: "Missing raw object in storage" },
        { status: 409, headers: COMMON_HEADERS },
      );
    }

    try {
      const budgetDate = await admitIngestForToday(env.DB);
      if (budgetDate === null) return dailyBudgetRefusal();
      const result = await storeBookletAtomic(env.DB, { ...source, sha256 }, booklet, { reread });
      if (result.status === "skipped") {
        return Response.json(result, { status: 200, headers: COMMON_HEADERS });
      }
      const chargeFailure = await chargeIngestForToday(env.DB, budgetDate, result.rowsWritten);
      if (chargeFailure) return chargeFailure;
      return Response.json(result, { status: 201, headers: COMMON_HEADERS });
    } catch (err) {
      if (err instanceof IngestRequestRowCeilingError) {
        return codedRefusal(413, INGEST_REQUEST_ROW_CEILING_CODE, err.message);
      }
      if (err instanceof PayloadTooLargeError) {
        return Response.json({ error: err.message }, { status: 413, headers: COMMON_HEADERS });
      }
      if (err instanceof StoreConflictError) {
        return Response.json({ error: err.message }, { status: 409, headers: COMMON_HEADERS });
      }
      console.error("Failed to store booklet atomically");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: COMMON_HEADERS },
      );
    }
  }

  if (pathname === "/api/ingest/state") {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET", ...COMMON_HEADERS } },
      );
    }

    // One page of source files per request: every observation in one query is more than D1 serves.
    // The first page also carries the files and, with `?dedup=1`, the candidate pairs and the
    // unmatched aliases; every page carries its own divers' dates. `next` names the page after.
    const after = url.searchParams.get("after");
    const from = after ?? "";
    const dedup = url.searchParams.get("dedup") === "1";
    const sources = await env.DB.prepare(
      "SELECT source_file_id AS id FROM meet WHERE source_file_id > ?1 ORDER BY source_file_id LIMIT ?2",
    )
      .bind(from, STATE_PAGE_FILES + 1)
      .all<{ id: string }>();
    const next =
      sources.results.length > STATE_PAGE_FILES
        ? sources.results[STATE_PAGE_FILES - 1].id
        : undefined;

    const db = createDb(env.DB);
    const files =
      after === null
        ? await db
            .selectFrom("source_file")
            .select(["sha256", "url", "parser_version"])
            .orderBy("sha256")
            .execute()
        : [];

    // The page's results, read from its meets down: SQLite keeps the order of a CROSS JOIN, and
    // left to choose it reads every stored result for each page.
    const pageResults = `meet m CROSS JOIN event ev ON ev.meet_id = m.id
        CROSS JOIN entry e ON e.event_id = ev.id CROSS JOIN entry_diver ed ON ed.entry_id = e.id`;
    const inPage = "m.source_file_id > ?1 AND (?2 IS NULL OR m.source_file_id <= ?2)";

    const obsRes = await env.DB.prepare(
      `SELECT DISTINCT m.source_file_id AS sourceFileId, ed.alias_id AS aliasId,
         da.province AS province, da.normalized AS normalized, ed.diver_id AS diverId,
         d.sex AS sex, e.club_id AS clubId${dedup ? ", da.raw_name AS rawName" : ""}
       FROM ${pageResults}
         CROSS JOIN diver_alias da ON da.id = ed.alias_id CROSS JOIN diver d ON d.id = ed.diver_id
       WHERE ${inPage}
       ORDER BY sourceFileId, aliasId`,
    )
      .bind(from, next ?? null)
      .all<DiverObservation>();

    // The pairing passes skip a diver whose sex is X, so each gets their results' sex, not the
    // stored one.
    const sexes = await env.DB.prepare(
      resultsSexOfDiversSql(`SELECT ed.diver_id FROM ${pageResults} WHERE ${inPage}`),
    )
      .bind(from, next ?? null)
      .all<{ diverId: string; sex: DiverObservation["sex"] }>();
    const sexOf = new Map(sexes.results.map((row) => [row.diverId, row.sex]));
    const observations = obsRes.results;
    for (const observation of observations) {
      observation.sex = sexOf.get(observation.diverId) ?? observation.sex;
    }

    const body: IngestStateResponse = { files, observations, next };
    if (dedup) {
      const dates = await env.DB.prepare(
        `SELECT ed.diver_id AS diverId, MIN(COALESCE(m.start_date, m.end_date)) AS firstDate,
           MAX(COALESCE(m.end_date, m.start_date)) AS lastDate
         FROM ${pageResults}
         WHERE ${inPage}
         GROUP BY ed.diver_id ORDER BY ed.diver_id`,
      )
        .bind(from, next ?? null)
        .all<DiverDates>();
      body.divers = dates.results;
    }
    if (dedup && after === null) {
      // The pass knows an alias only through its results: one left without any stands for its diver
      // through another of theirs, so a pair the owner is to decide is never merged by the pass.
      const withResults = (alias: string) =>
        `COALESCE((SELECT alias_id FROM entry_diver WHERE alias_id = ${alias} LIMIT 1),
           (SELECT MIN(ed.alias_id) FROM diver_alias a JOIN entry_diver ed ON ed.diver_id = a.diver_id
             WHERE a.id = ${alias}), ${alias})`;
      const pairs = await env.DB.prepare(
        `SELECT ${withResults("c.alias_a")} AS aliasA, ${withResults("c.alias_b")} AS aliasB,
           c.status = 'open' AND c.score = ?1 AS held
         FROM merge_candidate c ORDER BY aliasA, aliasB`,
      )
        .bind(HELD_SCORE)
        .all<{ aliasA: string; aliasB: string; held: number }>();
      const unmatched = await env.DB.prepare(
        "SELECT id FROM diver_alias WHERE unmatched = 1 ORDER BY id",
      ).all<{ id: string }>();
      body.candidatePairs = pairs.results.map(({ held, ...pair }) =>
        held ? { ...pair, held: true } : pair,
      );
      body.unmatchedAliases = unmatched.results.map((row) => row.id);
      body.autoMerge = env.AUTO_MERGE === "on";
    }
    return Response.json(body, { status: 200, headers: COMMON_HEADERS });
  }

  if (pathname === "/api/ingest/candidates") {
    if (request.method !== "POST") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "POST", ...COMMON_HEADERS } },
      );
    }

    const bodyResult = await readBodyWithCap(request, MAX_BODY_BYTES);
    if (!bodyResult.ok) {
      return Response.json(
        { error: "Payload Too Large: envelope exceeds 8 MiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bodyResult.bytes));
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    if (
      !isNonNullableObject(payload) ||
      !("candidates" in payload) ||
      !Array.isArray(payload.candidates)
    ) {
      return Response.json(
        { error: "Missing candidates array" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    const rule: unknown = payload.rule;
    if (rule !== undefined && rule !== "french-near") {
      return Response.json(
        { error: "rule must be french-near when set" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    // The French near rule never pairs two divers who share an event or already have a candidate.
    const diverA = sql`(SELECT diver_id FROM diver_alias WHERE id = json_extract(value, '$.aliasA'))`;
    const diverB = sql`(SELECT diver_id FROM diver_alias WHERE id = json_extract(value, '$.aliasB'))`;
    const nearGuard =
      rule === "french-near"
        ? sql`AND NOT ${diversShareEventSql(diverA, diverB)} AND NOT ${candidateBetweenSql(diverA, diverB)}`
        : sql.raw("");

    const candidateItems = payload.candidates;
    if (candidateItems.length > CANDIDATE_PAIR_CEILING) {
      return codedRefusal(
        413,
        INGEST_CANDIDATE_PAIR_CEILING_CODE,
        `Candidate request exceeds ${CANDIDATE_PAIR_CEILING} pairs`,
      );
    }

    // Filter and prepare candidate records
    const validPairs: Array<{ id: string; aliasA: string; aliasB: string; score: number }> = [];
    const seenPairs = new Set<string>();

    for (const item of candidateItems) {
      if (
        !isNonNullableObject(item) ||
        typeof item.aliasA !== "string" ||
        typeof item.aliasB !== "string" ||
        !Number.isFinite(item.score)
      ) {
        continue;
      }
      if (item.aliasA >= item.aliasB) continue; // Must be canonically ordered aliasA < aliasB
      const pairKey = `${item.aliasA}::${item.aliasB}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      validPairs.push({
        id: crypto.randomUUID(),
        aliasA: item.aliasA,
        aliasB: item.aliasB,
        score: item.score as number,
      });
    }

    if (validPairs.length === 0) {
      return Response.json(
        { inserted: 0, rowsWritten: 0 },
        { status: 200, headers: COMMON_HEADERS },
      );
    }

    const db = createDb(env.DB);
    let chunks: string[];
    try {
      chunks = chunkJsonArray(validPairs);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        return Response.json({ error: err.message }, { status: 413, headers: COMMON_HEADERS });
      }
      throw err;
    }

    if (chunks.length > 40) {
      return Response.json(
        { error: `Prepared batch over 40 statements: ${chunks.length}` },
        { status: 413, headers: COMMON_HEADERS },
      );
    }

    const queries = chunks.map((chunk) =>
      sql`INSERT INTO merge_candidate (id, alias_a, alias_b, score, status, resolution_key)
         SELECT
           json_extract(value, '$.id'),
           json_extract(value, '$.aliasA'),
           json_extract(value, '$.aliasB'),
           CAST(json_extract(value, '$.score') AS REAL),
           'open',
           NULL
         FROM json_each(${chunk})
         WHERE json_extract(value, '$.aliasA') < json_extract(value, '$.aliasB')
           AND (SELECT diver_id FROM diver_alias WHERE id = json_extract(value, '$.aliasA')) IS NOT NULL
           AND (SELECT diver_id FROM diver_alias WHERE id = json_extract(value, '$.aliasB')) IS NOT NULL
           AND (SELECT diver_id FROM diver_alias WHERE id = json_extract(value, '$.aliasA')) != (SELECT diver_id FROM diver_alias WHERE id = json_extract(value, '$.aliasB'))
           AND (SELECT province FROM diver_alias WHERE id = json_extract(value, '$.aliasA')) = (SELECT province FROM diver_alias WHERE id = json_extract(value, '$.aliasB'))
           ${nearGuard}
         ON CONFLICT (alias_a, alias_b) DO NOTHING`.compile(db),
    );

    // Raises the results version only when this request inserted a row (the ids are new per
    // request), and logs the ids of the candidates it inserted. Pairs already stored are not
    // listed: their ids in this request are new and match no row.
    const insertedHere = chunks.map(
      (chunk) =>
        sql`EXISTS (SELECT 1 FROM json_each(${chunk}) j JOIN merge_candidate mc ON mc.id = json_extract(j.value, '$.id'))`,
    );
    const insertedIds = chunks.map(
      (chunk) => sql`mc.id IN (SELECT json_extract(value, '$.id') FROM json_each(${chunk}))`,
    );
    queries.push(
      ...resultsChanged(
        db,
        sql`json_object('candidates', json((SELECT json_group_array(mc.id) FROM merge_candidate mc WHERE ${sql.join(insertedIds, sql` OR `)})))`,
        { alsoVersion: false, onlyIf: sql.join(insertedHere, sql` OR `) },
      ),
    );

    try {
      const budgetDate = await admitIngestForToday(env.DB);
      if (budgetDate === null) return dailyBudgetRefusal();
      const results = await executeBatch(env.DB, queries);
      // The last two results are the results-version bump and its change row, not the candidates.
      const inserts = results.slice(0, -2);
      let inserted = 0;
      for (const res of inserts) {
        inserted += res.meta.changes ?? 0;
      }
      const rowsWritten = sumRowsWritten(inserts);
      const chargeFailure = await chargeIngestForToday(env.DB, budgetDate, rowsWritten);
      if (chargeFailure) return chargeFailure;
      return Response.json({ inserted, rowsWritten }, { status: 200, headers: COMMON_HEADERS });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        return Response.json({ error: err.message }, { status: 413, headers: COMMON_HEADERS });
      }
      console.error("Failed to insert candidates");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: COMMON_HEADERS },
      );
    }
  }

  if (pathname === "/api/ingest/publish") {
    if (request.method !== "POST") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "POST", ...COMMON_HEADERS } },
      );
    }
    const bodyResult = await readBodyWithCap(request, MAX_PUBLISH_BODY_BYTES);
    if (!bodyResult.ok) {
      return Response.json(
        { error: "Payload Too Large: envelope exceeds 1 KiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }
    let run: unknown;
    if (bodyResult.bytes.byteLength > 0) {
      try {
        run = (JSON.parse(new TextDecoder().decode(bodyResult.bytes)) as { run?: unknown } | null)
          ?.run;
      } catch {
        return Response.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: COMMON_HEADERS },
        );
      }
      if (typeof run !== "string" || !/^[0-9a-f-]{36}$/.test(run)) {
        return Response.json(
          { error: "run must be a UUID" },
          { status: 400, headers: COMMON_HEADERS },
        );
      }
    }
    return Response.json(await publishReadyMeets(env, run as string | undefined), {
      headers: COMMON_HEADERS,
    });
  }

  if (pathname === "/api/ingest/matched") {
    if (request.method !== "POST") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "POST", ...COMMON_HEADERS } },
      );
    }
    const bodyResult = await readBodyWithCap(request, MAX_BODY_BYTES);
    if (!bodyResult.ok) {
      return Response.json(
        { error: "Payload Too Large: envelope exceeds 8 MiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bodyResult.bytes));
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    if (
      !isNonNullableObject(payload) ||
      !Array.isArray(payload.aliasIds) ||
      !payload.aliasIds.every((id) => typeof id === "string")
    ) {
      return Response.json(
        { error: "aliasIds must be a list of alias ids" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    try {
      const budgetDate = await admitIngestForToday(env.DB);
      if (budgetDate === null) return dailyBudgetRefusal();
      const results = await env.DB.batch(
        chunkJsonArray(payload.aliasIds).map((chunk) =>
          env.DB.prepare(
            "UPDATE diver_alias SET unmatched = 0 WHERE unmatched = 1 AND id IN (SELECT value FROM json_each(?1))",
          ).bind(chunk),
        ),
      );
      const rowsWritten = sumRowsWritten(results);
      const chargeFailure = await chargeIngestForToday(env.DB, budgetDate, rowsWritten);
      if (chargeFailure) return chargeFailure;
      const matched = results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
      const body: MatchedResponse = { matched, rowsWritten };
      return Response.json(body, { status: 200, headers: COMMON_HEADERS });
    } catch {
      console.error("Failed to mark aliases matched");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: COMMON_HEADERS },
      );
    }
  }

  if (pathname === "/api/ingest/merges") {
    if (request.method !== "POST") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "POST", ...COMMON_HEADERS } },
      );
    }

    const bodyResult = await readBodyWithCap(request, MAX_BODY_BYTES);
    if (!bodyResult.ok) {
      return Response.json(
        { error: "Payload Too Large: envelope exceeds 8 MiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bodyResult.bytes));
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    const pairError = {
      error: `pairs must be 1 to ${MERGE_PAIR_CEILING} alias pairs, each with aliasA < aliasB`,
    };
    if (
      !isNonNullableObject(payload) ||
      !Array.isArray(payload.pairs) ||
      payload.pairs.length < 1 ||
      payload.pairs.length > MERGE_PAIR_CEILING
    ) {
      return Response.json(pairError, { status: 400, headers: COMMON_HEADERS });
    }
    const pairs: Array<{ aliasA: string; aliasB: string }> = [];
    for (const item of payload.pairs) {
      if (
        !isNonNullableObject(item) ||
        typeof item.aliasA !== "string" ||
        typeof item.aliasB !== "string" ||
        item.aliasA >= item.aliasB
      ) {
        return Response.json(pairError, { status: 400, headers: COMMON_HEADERS });
      }
      pairs.push({ aliasA: item.aliasA, aliasB: item.aliasB });
    }

    try {
      const budgetDate = await admitIngestForToday(env.DB);
      if (budgetDate === null) return dailyBudgetRefusal();
      const db = createDb(env.DB);
      const results: MergePairResult[] = [];
      let rowsWritten = 0;
      // Off unless set to "on": no record is merged before the owner has seen the pair.
      const autoMerge = env.AUTO_MERGE === "on";
      for (const pair of pairs) {
        const outcome = await mergeSameNamePair(env.DB, db, pair, autoMerge);
        results.push(outcome.result);
        rowsWritten += outcome.rowsWritten;
      }
      const chargeFailure = await chargeIngestForToday(env.DB, budgetDate, rowsWritten);
      if (chargeFailure) return chargeFailure;
      const merged = results.filter((result) => result.status === "merged").length;
      const body: MergesResponse = {
        results,
        merged,
        skipped: results.length - merged,
        rowsWritten,
      };
      return Response.json(body, { status: 200, headers: COMMON_HEADERS });
    } catch {
      console.error("Failed to merge same-name divers");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: COMMON_HEADERS },
      );
    }
  }

  if (pathname === "/api/ingest/calendar") {
    if (request.method !== "PUT") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "PUT", ...COMMON_HEADERS } },
      );
    }

    const bodyResult = await readBodyWithCap(request, MAX_CALENDAR_BODY_BYTES);
    if (!bodyResult.ok) {
      return Response.json(
        { error: "Payload Too Large: calendar exceeds 256 KiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bodyResult.bytes));
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }
    const validation = validateCalendarPayload(payload, new Date());
    if (!validation.ok) {
      return Response.json({ error: validation.error }, { status: 400, headers: COMMON_HEADERS });
    }

    const { season, sourceUrl, entries } = validation.data;
    // Fixed key order, so the same calendar always hashes the same.
    const normalized = JSON.stringify({
      sourceUrl,
      entries: entries.map((e) => ({
        section: e.section,
        title: e.title,
        dateText: e.dateText,
        startDate: e.startDate,
        endDate: e.endDate,
        place: e.place,
        sportityCode: e.sportityCode,
        links: e.links.map((l) => ({ label: l.label, url: l.url })),
      })),
    });
    const contentSha256 = await sha256Hex(new TextEncoder().encode(normalized));

    try {
      const stored = await env.DB.prepare(
        "SELECT content_sha256 FROM calendar_season WHERE season = ?1",
      )
        .bind(season)
        .first<{ content_sha256: string }>();
      if (stored?.content_sha256 === contentSha256) {
        const unchanged: CalendarResponse = {
          status: "unchanged",
          season,
          entries: entries.length,
          rowsWritten: 0,
        };
        return Response.json(unchanged, { status: 200, headers: COMMON_HEADERS });
      }

      const budgetDate = await admitIngestForToday(env.DB);
      if (budgetDate === null) return dailyBudgetRefusal();

      const db = createDb(env.DB);
      const rows = entries.map((e, position) => ({
        position,
        section: e.section,
        title: e.title,
        dateText: e.dateText,
        startDate: e.startDate,
        endDate: e.endDate,
        place: e.place,
        sportityCode: e.sportityCode,
        linksJson: JSON.stringify(e.links),
      }));
      const queries = [
        sql`INSERT INTO calendar_season (season, source_url, content_sha256, updated_at)
           VALUES (${season}, ${sourceUrl}, ${contentSha256}, ${new Date().toISOString()})
           ON CONFLICT (season) DO UPDATE SET
             source_url = excluded.source_url,
             content_sha256 = excluded.content_sha256,
             updated_at = excluded.updated_at`.compile(db),
        sql`DELETE FROM calendar_entry WHERE season = ${season}`.compile(db),
        ...chunkJsonArray(rows).map((chunk) =>
          sql`INSERT INTO calendar_entry
               (season, position, section, title, date_text, start_date, end_date, place, sportity_code, links_json)
             SELECT
               ${season},
               json_extract(value, '$.position'),
               json_extract(value, '$.section'),
               json_extract(value, '$.title'),
               json_extract(value, '$.dateText'),
               json_extract(value, '$.startDate'),
               json_extract(value, '$.endDate'),
               json_extract(value, '$.place'),
               json_extract(value, '$.sportityCode'),
               json_extract(value, '$.linksJson')
             FROM json_each(${chunk})`.compile(db),
        ),
      ];
      const results = await executeBatch(env.DB, queries);
      const replaced: CalendarResponse = {
        status: "replaced",
        season,
        entries: entries.length,
        rowsWritten: sumRowsWritten(results),
      };
      const chargeFailure = await chargeIngestForToday(env.DB, budgetDate, replaced.rowsWritten);
      if (chargeFailure) return chargeFailure;
      return Response.json(replaced, { status: 200, headers: COMMON_HEADERS });
    } catch {
      console.error("Failed to store calendar");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: COMMON_HEADERS },
      );
    }
  }

  return Response.json({ error: "Not Found" }, { status: 404, headers: COMMON_HEADERS });
}

/** Days of ingest_log the Worker keeps. The status page lists 14, so the oldest listed day is whole. */
const INGEST_LOG_DAYS = 15;

interface IngestLogEntry {
  kind: IngestLogKind;
  status: number;
  outcome: string | null;
  rowsWritten: number;
  ref: string | null;
}

function ingestLogKind(pathname: string, method: string): IngestLogKind {
  if (pathname === "/api/ingest/raw" || pathname.startsWith("/api/ingest/raw/")) {
    if (method === "GET") return "raw_get";
    if (method === "PUT") return "raw_put";
    return "other";
  }
  if (pathname === "/api/ingest" && method === "POST") return "booklet";
  if (pathname === "/api/ingest/state" && method === "GET") return "state";
  if (pathname === "/api/ingest/candidates" && method === "POST") return "candidates";
  if (pathname === "/api/ingest/calendar" && method === "PUT") return "calendar";
  return "other";
}

/** The SHA-256 a raw route names in its path, else null. */
function rawRef(kind: IngestLogKind, pathname: string): string | null {
  if (kind !== "raw_get" && kind !== "raw_put") return null;
  const sha = pathname.slice("/api/ingest/raw/".length);
  return /^[0-9a-f]{64}$/i.test(sha) ? sha.toLowerCase() : null;
}

/**
 * The log row for one reply. Only the small JSON replies of the write routes are read, from a clone:
 * never the state reply or a PDF.
 */
async function describeIngestReply(
  kind: IngestLogKind,
  pathname: string,
  response: Response,
): Promise<IngestLogEntry> {
  const entry: IngestLogEntry = {
    kind,
    status: response.status,
    outcome: null,
    rowsWritten: 0,
    ref: rawRef(kind, pathname),
  };
  const readsBody =
    kind === "booklet" || kind === "calendar" || kind === "candidates" || kind === "raw_put";
  if (!readsBody || response.status < 200 || response.status >= 300) return entry;
  try {
    const body = (await response.clone().json()) as Record<string, unknown>;
    const rows = body.rowsWritten;
    if (typeof rows === "number" && Number.isInteger(rows) && rows >= 0) entry.rowsWritten = rows;
    if (kind === "booklet") {
      if (body.status === "ingested" && typeof body.operation === "string") {
        entry.outcome = body.operation;
      } else if (typeof body.status === "string") {
        entry.outcome = body.status;
      }
      if (typeof body.sha256 === "string") entry.ref = body.sha256;
    } else if (kind === "calendar") {
      if (typeof body.status === "string") entry.outcome = body.status;
      if (typeof body.season === "string") entry.ref = body.season;
    } else if (kind === "raw_put" && typeof body.status === "string") {
      entry.outcome = body.status;
    }
  } catch {
    // A reply that is not JSON keeps only its status.
  }
  return entry;
}

/** Best effort: a failed log write never changes the reply. */
async function recordIngest(d1: D1Database, entry: IngestLogEntry): Promise<void> {
  const now = Date.now();
  const db = createDb(d1);
  try {
    await executeBatch(d1, [
      db
        .insertInto("ingest_log")
        .values({
          at: new Date(now).toISOString(),
          kind: entry.kind,
          status: entry.status,
          outcome: entry.outcome,
          rows_written: entry.rowsWritten,
          ref: entry.ref,
        })
        .compile(),
      db
        .deleteFrom("ingest_log")
        .where("at", "<", new Date(now - INGEST_LOG_DAYS * 86_400_000).toISOString())
        .where("kind", "<>", "start")
        .compile(),
    ]);
  } catch {
    console.error("Failed to record the ingest request");
  }
}

async function readTestMail(request: Request, d1: D1Database): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json(
      { error: "Method Not Allowed" },
      { status: 405, headers: { allow: "GET", ...COMMON_HEADERS } },
    );
  }
  const mail = await newestTestMail(d1);
  if (!mail) {
    return Response.json({ error: "Not Found" }, { status: 404, headers: COMMON_HEADERS });
  }
  return Response.json(mail, { status: 200, headers: COMMON_HEADERS });
}

export async function handleIngest(request: Request, env: Bindings): Promise<Response> {
  const auth = await verifyIngestAuth(request, env);
  if (!auth.ok) return auth.response;

  const pathname = new URL(request.url).pathname;
  // Not ingestion: reading test mail stays out of ingest_log and the admin status page.
  if (pathname === "/api/ingest/test-mail") return readTestMail(request, env.DB);
  const kind = ingestLogKind(pathname, request.method);
  // The CLI marks its second state read of a pass, and a later page of either read is no new pass:
  // the status page counts each pass once.
  const stateStep =
    kind === "state" &&
    (request.headers.get(INGEST_STEP_HEADER) === "reconcile" ||
      new URL(request.url).searchParams.has("after"))
      ? "reconcile"
      : null;
  let response: Response;
  try {
    response = await routeIngest(request, env);
  } catch (err) {
    await recordIngest(env.DB, {
      kind,
      status: 500,
      outcome: stateStep,
      rowsWritten: 0,
      ref: rawRef(kind, pathname),
    });
    throw err;
  }
  if (await isCodedBudgetRefusal(kind, response)) return response;
  const entry = await describeIngestReply(kind, pathname, response);
  if (stateStep !== null) entry.outcome = stateStep;
  await recordIngest(env.DB, entry);
  return response;
}
