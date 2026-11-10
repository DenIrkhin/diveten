import { sql } from "kysely";
import type {
  CandidatesRequestBody,
  DiverObservation,
  IngestRequestBody,
  IngestStateResponse,
} from "../src/ingest/types.ts";
import { normalizeName } from "../src/match/names.ts";
import { createDb, executeBatch } from "./db.ts";
import type { Bindings } from "./index.ts";
import { chunkJsonArray, PayloadTooLargeError, storeBookletAtomic } from "./store.ts";

const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB limit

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

export async function handleIngest(request: Request, env: Bindings): Promise<Response> {
  const auth = await verifyIngestAuth(request, env);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const pathname = url.pathname;

  if (pathname === "/api/ingest") {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "POST", ...COMMON_HEADERS },
      });
    }

    // Check Content-Length if provided
    const contentLength = request.headers.get("content-length");
    if (contentLength && Number.parseInt(contentLength, 10) > MAX_BODY_BYTES) {
      return Response.json(
        { error: "Payload Too Large: envelope exceeds 8 MiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }

    // Read body text and check length
    const bodyText = await request.text();
    const bodyBytes = new TextEncoder().encode(bodyText).length;
    if (bodyBytes > MAX_BODY_BYTES) {
      return Response.json(
        { error: "Payload Too Large: envelope exceeds 8 MiB" },
        { status: 413, headers: COMMON_HEADERS },
      );
    }

    let payload: IngestRequestBody;
    try {
      payload = JSON.parse(bodyText);
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    const { source, booklet } = payload;
    if (!source || !booklet) {
      return Response.json(
        { error: "Missing source or booklet in payload" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    if (!source.url || !isValidSourceUrl(source.url)) {
      return Response.json(
        { error: "Invalid source URL: must be HTTPS or loopback HTTP" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    const sha256 = (source.sha256 || "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      return Response.json(
        { error: "Invalid sha256: must be 64-char lowercase hex" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    if (
      !booklet.meet ||
      typeof booklet.meet.name !== "string" ||
      !Array.isArray(booklet.events) ||
      !Array.isArray(booklet.problems)
    ) {
      return Response.json(
        { error: "Malformed booklet record" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    if (booklet.events.length === 0) {
      return Response.json(
        { error: "Zero results events is unsupported" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    // Validate entries, dives, and names
    for (const event of booklet.events) {
      if (!Array.isArray(event.entries)) {
        return Response.json(
          { error: "Malformed event entries" },
          { status: 400, headers: COMMON_HEADERS },
        );
      }
      for (const entry of event.entries) {
        if (!Array.isArray(entry.divers) || entry.divers.length === 0) {
          return Response.json(
            { error: "Entry must have at least one diver" },
            { status: 400, headers: COMMON_HEADERS },
          );
        }
        for (const diver of entry.divers) {
          if (!normalizeName(diver)) {
            return Response.json(
              { error: "Diver name cannot normalize to empty string" },
              { status: 400, headers: COMMON_HEADERS },
            );
          }
        }
        if (!Number.isFinite(entry.total)) {
          return Response.json(
            { error: "Entry total must be a finite number" },
            { status: 400, headers: COMMON_HEADERS },
          );
        }
        if (!Array.isArray(entry.dives)) {
          return Response.json(
            { error: "Entry dives must be an array" },
            { status: 400, headers: COMMON_HEADERS },
          );
        }
        for (const dive of entry.dives) {
          if (!Number.isFinite(dive.dd) || !Number.isFinite(dive.points)) {
            return Response.json(
              { error: "Dive dd and points must be finite numbers" },
              { status: 400, headers: COMMON_HEADERS },
            );
          }
          if (
            !Array.isArray(dive.scores) ||
            !dive.scores.every((s: unknown) => typeof s === "number" && Number.isFinite(s))
          ) {
            return Response.json(
              { error: "Dive scores must be finite numbers" },
              { status: 400, headers: COMMON_HEADERS },
            );
          }
        }
      }
    }

    const db = createDb(env.DB);
    // Check if source sha256 is already known
    const existing = await db
      .selectFrom("source_file")
      .select("id")
      .where("sha256", "=", sha256)
      .executeTakeFirst();
    if (existing?.id) {
      return Response.json({ status: "skipped", sha256 }, { status: 200, headers: COMMON_HEADERS });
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
      const result = await storeBookletAtomic(env.DB, { ...source, sha256 }, booklet);
      if (result.status === "skipped") {
        return Response.json(result, { status: 200, headers: COMMON_HEADERS });
      }
      return Response.json(result, { status: 201, headers: COMMON_HEADERS });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        return Response.json({ error: err.message }, { status: 413, headers: COMMON_HEADERS });
      }
      console.error("Failed to store booklet atomically:", err);
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: COMMON_HEADERS },
      );
    }
  }

  if (pathname === "/api/ingest/state") {
    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET", ...COMMON_HEADERS },
      });
    }

    const db = createDb(env.DB);
    const files = await db
      .selectFrom("source_file")
      .select(["sha256", "url"])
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
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "POST", ...COMMON_HEADERS },
      });
    }

    let payload: CandidatesRequestBody;
    try {
      payload = await request.json();
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    if (!payload || !Array.isArray(payload.candidates)) {
      return Response.json(
        { error: "Missing candidates array" },
        { status: 400, headers: COMMON_HEADERS },
      );
    }

    // Filter and prepare candidate records
    const validPairs: Array<{ id: string; aliasA: string; aliasB: string; score: number }> = [];
    const seenPairs = new Set<string>();

    for (const item of payload.candidates) {
      if (
        !item ||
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
        score: item.score,
      });
    }

    if (validPairs.length === 0) {
      return Response.json({ inserted: 0 }, { status: 200, headers: COMMON_HEADERS });
    }

    const db = createDb(env.DB);
    const chunks = chunkJsonArray(validPairs);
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
      return Response.json({ inserted }, { status: 200, headers: COMMON_HEADERS });
    } catch (err) {
      console.error("Failed to insert candidates:", err);
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: COMMON_HEADERS },
      );
    }
  }

  return Response.json({ error: "Not Found" }, { status: 404, headers: COMMON_HEADERS });
}
