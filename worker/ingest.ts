import { sql } from "kysely";
import { compareParserVersions, parseParserVersion } from "../src/ingest/booklet.ts";
import type {
  DiverObservation,
  IngestRequestBody,
  IngestResponse,
  IngestStateResponse,
} from "../src/ingest/types.ts";
import { normalizeName } from "../src/match/names.ts";
import { createDb, executeBatch, sumRowsWritten } from "./db.ts";
import type { Bindings } from "./index.ts";
import {
  chunkJsonArray,
  PayloadTooLargeError,
  StoreConflictError,
  storeBookletAtomic,
} from "./store.ts";

const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB limit
const MAX_RAW_BODY_BYTES = 25 * 1024 * 1024; // 25 MiB limit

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
      for (const diver of entry.divers) {
        if (typeof diver !== "string" || normalizeName(diver).length === 0) {
          return { ok: false, error: "Diver name cannot normalize to empty string" };
        }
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

export async function handleIngest(request: Request, env: Bindings): Promise<Response> {
  const auth = await verifyIngestAuth(request, env);
  if (!auth.ok) return auth.response;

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
      const result = await storeBookletAtomic(env.DB, { ...source, sha256 }, booklet, { reread });
      if (result.status === "skipped") {
        return Response.json(result, { status: 200, headers: COMMON_HEADERS });
      }
      return Response.json(result, { status: 201, headers: COMMON_HEADERS });
    } catch (err) {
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

    const db = createDb(env.DB);
    const files = await db
      .selectFrom("source_file")
      .select(["sha256", "url", "parser_version"])
      .orderBy("sha256")
      .execute();

    const obsRes = await db
      .selectFrom("entry_diver as ed")
      .innerJoin("entry as e", "e.id", "ed.entry_id")
      .innerJoin("event as ev", "ev.id", "e.event_id")
      .innerJoin("meet as m", "m.id", "ev.meet_id")
      .innerJoin("diver_alias as da", "da.id", "ed.alias_id")
      .innerJoin("diver as d", "d.id", "ed.diver_id")
      .select([
        "m.source_file_id as sourceFileId",
        "ed.alias_id as aliasId",
        "da.normalized as normalized",
        "ed.diver_id as diverId",
        "d.sex as sex",
        "e.club_id as clubId",
      ])
      .distinct()
      .orderBy("sourceFileId")
      .orderBy("aliasId")
      .execute();

    const body: IngestStateResponse = {
      files,
      observations: obsRes as DiverObservation[],
    };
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

    const candidateItems = payload.candidates;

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
         ON CONFLICT (alias_a, alias_b) DO NOTHING`.compile(db),
    );

    try {
      const results = await executeBatch(env.DB, queries);
      let inserted = 0;
      for (const res of results) {
        inserted += res.meta.changes ?? 0;
      }
      return Response.json(
        { inserted, rowsWritten: sumRowsWritten(results) },
        { status: 200, headers: COMMON_HEADERS },
      );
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

  return Response.json({ error: "Not Found" }, { status: 404, headers: COMMON_HEADERS });
}
