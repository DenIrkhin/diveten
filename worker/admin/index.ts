import { type CompiledQuery, type Kysely, type RawBuilder, sql } from "kysely";
import { normalizeName } from "../../src/match/names.ts";
import { isMeetLevel } from "../app/level.ts";
import {
  buildSexRefreshQuery,
  bumpDataVersion,
  createDb,
  type Database,
  executeBatch,
} from "../db.ts";
import { resolveLang } from "../i18n.ts";
import type { Bindings } from "../index.ts";
import { ADMIN_HEADERS, verifyAdminAuth, verifyMutationOrigin } from "./auth.ts";
import { adminPageForPath, renderAdminPage } from "./page.ts";
import { buildAdminStatus } from "./status.ts";

function parseRailCollapsed(request: Request): boolean {
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === "diveten-admin-rail") {
      return part.slice(eq + 1).trim() === "collapsed";
    }
  }
  return false;
}

/** The request body when it is a JSON object, else null. */
async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}

/** Why an admin action was refused; web/public/admin.js shows each as a French or English sentence. */
type ConflictCode =
  | "candidate_merged"
  | "candidate_rejected"
  | "divers_share_entry"
  | "undo_later_merge"
  | "undo_kept_gone"
  | "changed"
  | "not_saved";

/** A 409: `error` is the English reason for logs and API callers, `code` the admin page's key. */
function conflict(code: ConflictCode, error: string): Response {
  return Response.json({ error, code }, { status: 409, headers: ADMIN_HEADERS });
}

/** A trimmed name of 1 to 120 characters, else null. */
function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 120 ? trimmed : null;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const MAX_BULK_SLUGS = 100;

/** 1 to 100 distinct meet slugs, or why they are refused. */
function parseSlugList(value: unknown): string[] | string {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BULK_SLUGS) {
    return `slugs must be an array of 1 to ${MAX_BULK_SLUGS} meet slugs`;
  }
  const seen = new Set<string>();
  for (const slug of value) {
    if (typeof slug !== "string" || !/^[0-9a-f]{64}$/.test(slug)) {
      return "each slug must be 64 lowercase hex characters";
    }
    if (seen.has(slug)) return "slugs must not repeat";
    seen.add(slug);
  }
  return [...seen];
}

interface MeetEdit {
  name: string;
  venue: string | null;
  city: string | null;
  startDate: string | null;
  endDate: string | null;
  level: string | null;
}

/** The meet form's values, or why they are refused. Empty optional fields become null. */
function parseMeetEdit(body: Record<string, unknown>): MeetEdit | string {
  const { name, venue, city, startDate, endDate, level } = body;
  if (
    typeof name !== "string" ||
    typeof venue !== "string" ||
    typeof city !== "string" ||
    typeof startDate !== "string" ||
    typeof endDate !== "string" ||
    typeof level !== "string"
  ) {
    return "name, venue, city, startDate, endDate and level must be strings";
  }
  const trimmedName = name.trim();
  if (trimmedName === "") return "name must not be empty";
  const start = startDate.trim();
  const end = endDate.trim();
  if ((start === "") !== (end === "")) {
    return "startDate and endDate must both be set or both be empty";
  }
  if (start !== "" && (!isIsoDate(start) || !isIsoDate(end))) {
    return "startDate and endDate must be dates written YYYY-MM-DD";
  }
  if (start > end) return "startDate must not be after endDate";
  const trimmedLevel = level.trim();
  if (trimmedLevel !== "" && !isMeetLevel(trimmedLevel)) {
    return "level must be regional, provincial, national, international or empty";
  }
  return {
    name: trimmedName,
    venue: venue.trim() || null,
    city: city.trim() || null,
    startDate: start || null,
    endDate: end || null,
    level: trimmedLevel || null,
  };
}

/** True when the two divers appear in one entry (a synchro pair or a team). */
async function diversShareEntry(db: Kysely<Database>, a: string, b: string): Promise<boolean> {
  const sharedEntry = await db
    .selectFrom("entry_diver as ed1")
    .innerJoin("entry_diver as ed2", (join) =>
      join.onRef("ed1.entry_id", "=", "ed2.entry_id").onRef("ed1.position", "!=", "ed2.position"),
    )
    .where("ed1.diver_id", "=", a)
    .where("ed2.diver_id", "=", b)
    .select(sql<number>`1`.as("val"))
    .limit(1)
    .executeTakeFirst();
  return sharedEntry !== undefined;
}

/** One diver merge, from a candidate or picked by hand on the Divers page. */
interface DiverMerge {
  resolutionKey: string;
  /** NULL in the undo snapshot when the merge was picked by hand. */
  candidateId: string | null;
  mergedAt: string;
  keepDiverId: string;
  discardDiverId: string;
  /** Gates the snapshot insert; null when its join on both divers is the whole claim. */
  claim: RawBuilder<unknown> | null;
}

/**
 * Statements 1b-10 of a diver merge, shared by the candidate and the hand merge. The snapshot
 * insert runs only when `claim` holds and both divers exist; every later write runs only while
 * the snapshot row with this resolution key exists, so a merge that lost a race writes nothing.
 */
function buildDiverMergeStatements(db: Kysely<Database>, merge: DiverMerge): CompiledQuery[] {
  const { resolutionKey: resKey, candidateId, mergedAt, keepDiverId, discardDiverId } = merge;
  const held = sql`EXISTS (SELECT 1 FROM diver_merge_undo WHERE resolution_key = ${resKey})`;
  const claim = merge.claim ?? sql`1`;
  return [
    // 1b. Keep what this merge removes, so /admin can undo it (written before anything moves)
    sql`INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
         discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
       SELECT ${candidateId}, ${resKey}, ${mergedAt}, k.id, d.id, d.display_name, d.sex, d.hidden,
              k.sex, k.hidden,
              (SELECT json_group_array(id) FROM diver_alias WHERE diver_id = d.id),
              (SELECT json_group_array(discarded_id) FROM diver_merge WHERE kept_id = d.id)
       FROM diver k JOIN diver d ON d.id = ${discardDiverId}
       WHERE k.id = ${keepDiverId}
         AND ${claim}`.compile(db),

    // 2. Auto-close other open candidates that point between aliases of keepDiverId and discardDiverId
    sql`UPDATE merge_candidate
       SET status = 'merged', resolution_key = ${resKey}
       WHERE status = 'open'
         AND ${held}
         AND (
           ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${keepDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${discardDiverId})
           OR ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${discardDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${keepDiverId})
         )`.compile(db),

    // 3. Move aliases from discard to keep
    sql`UPDATE diver_alias
       SET diver_id = ${keepDiverId}
       WHERE diver_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 4. Move entry_diver links from discard to keep
    sql`UPDATE entry_diver
       SET diver_id = ${keepDiverId}
       WHERE diver_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 5. Update keep diver: OR hidden flags
    sql`UPDATE diver
       SET hidden = CASE WHEN (SELECT count(*) FROM diver WHERE id IN (${keepDiverId}, ${discardDiverId}) AND hidden = 1) > 0 THEN 1 ELSE 0 END
       WHERE id = ${keepDiverId}
         AND ${held}`.compile(db),

    // 6. Refresh sex of keep diver from preserved evidence
    buildSexRefreshQuery(db, sql`SELECT id FROM diver WHERE id = ${keepDiverId} AND ${held}`),

    // 7. Earlier merges into the discarded diver now point at the kept one
    sql`UPDATE diver_merge
       SET kept_id = ${keepDiverId}
       WHERE kept_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 8. Record the discarded id, so follows and old links reach the kept diver
    sql`INSERT INTO diver_merge (discarded_id, kept_id)
       SELECT ${discardDiverId}, ${keepDiverId}
       WHERE ${held}
       ON CONFLICT (discarded_id) DO UPDATE SET kept_id = excluded.kept_id`.compile(db),

    // 9. Delete discard diver identity
    sql`DELETE FROM diver
       WHERE id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 10. The diver index is stale
    bumpDataVersion(db),
  ];
}

export async function handleAdmin(request: Request, env: Bindings): Promise<Response> {
  const auth = await verifyAdminAuth(request, env);
  if (!auth.ok) return auth.response;
  const db = createDb(env.DB);
  const url = new URL(request.url);
  const pathname = url.pathname;
  const page = adminPageForPath(pathname);
  if (page) {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET", ...ADMIN_HEADERS } },
      );
    }
    const { lang, setCookie } = resolveLang(request);
    const railCollapsed = parseRailCollapsed(request);
    const res = renderAdminPage(lang, url, page, auth.email as string, railCollapsed);
    if (setCookie) res.headers.append("set-cookie", setCookie);
    return res;
  }

  // 1. GET /admin/api/state
  if (pathname === "/admin/api/state") {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET", ...ADMIN_HEADERS } },
      );
    }

    // Counts
    const countsRes = await db
      .selectFrom("merge_candidate")
      .select(["status", sql<number>`count(*)`.as("count")])
      .groupBy("status")
      .execute();

    const counts = { open: 0, merged: 0, rejected: 0 };
    for (const row of countsRes) {
      if (row.status === "open") counts.open = Number(row.count);
      if (row.status === "merged") counts.merged = Number(row.count);
      if (row.status === "rejected") counts.rejected = Number(row.count);
    }

    // Open candidates
    const openCandidates = await db
      .selectFrom("merge_candidate as c")
      .innerJoin("diver_alias as da", "da.id", "c.alias_a")
      .innerJoin("diver as d_a", "d_a.id", "da.diver_id")
      .innerJoin("diver_alias as db_alias", "db_alias.id", "c.alias_b")
      .innerJoin("diver as d_b", "d_b.id", "db_alias.diver_id")
      .where("c.status", "=", "open")
      .select([
        "c.id as candidateId",
        "c.score",
        "da.id as aliasA_id",
        "da.raw_name as aliasA_name",
        "da.diver_id as aliasA_diverId",
        "da.normalized as aliasA_normalized",
        "d_a.sex as diverA_sex",
        "db_alias.id as aliasB_id",
        "db_alias.raw_name as aliasB_name",
        "db_alias.diver_id as aliasB_diverId",
        "db_alias.normalized as aliasB_normalized",
        "d_b.sex as diverB_sex",
      ])
      .orderBy("c.score", "desc")
      .orderBy("c.id", "asc")
      .execute();

    // Clubs for aliases
    const clubMap = new Map<string, string[]>();
    const aliasClubs = await db
      .selectFrom("entry_diver as ed")
      .innerJoin("entry as e", "e.id", "ed.entry_id")
      .innerJoin("club as c", "c.id", "e.club_id")
      .where("c.name", "is not", null)
      .select(["ed.alias_id", "c.name as club_name"])
      .distinct()
      .execute();

    for (const row of aliasClubs) {
      if (row.club_name) {
        const list = clubMap.get(row.alias_id) ?? [];
        list.push(row.club_name);
        clubMap.set(row.alias_id, list);
      }
    }

    const candidates = openCandidates.map((row) => ({
      id: row.candidateId,
      score: row.score,
      aliasA: {
        id: row.aliasA_id,
        name: row.aliasA_name,
        diverId: row.aliasA_diverId,
        sex: row.diverA_sex,
        clubs: clubMap.get(row.aliasA_id) ?? [],
      },
      aliasB: {
        id: row.aliasB_id,
        name: row.aliasB_name,
        diverId: row.aliasB_diverId,
        sex: row.diverB_sex,
        clubs: clubMap.get(row.aliasB_id) ?? [],
      },
    }));

    // Canonical clubs and their aliases
    const clubsList = await db
      .selectFrom("club")
      .select(["id", "code", "name"])
      .orderBy("name", "asc")
      .execute();

    const aliasesList = await db
      .selectFrom("club_alias")
      .select(["club_id", "raw_code", "normalized"])
      .orderBy("normalized", "asc")
      .execute();

    const aliasesByClub = new Map<string, Array<{ raw_code: string; normalized: string }>>();
    for (const a of aliasesList) {
      const list = aliasesByClub.get(a.club_id) ?? [];
      list.push({ raw_code: a.raw_code, normalized: a.normalized });
      aliasesByClub.set(a.club_id, list);
    }

    const clubs = clubsList.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      aliases: aliasesByClub.get(c.id) ?? [],
    }));

    // Recent diver merges that can be undone, newest first
    const mergeRows = await env.DB.prepare(
      `SELECT u.id, u.merged_at, u.kept_id, k.display_name AS kept_name, u.discarded_name
       FROM diver_merge_undo u LEFT JOIN diver k ON k.id = u.kept_id
       ORDER BY u.id DESC
       LIMIT 20`,
    ).all<{
      id: number;
      merged_at: string;
      kept_id: string;
      kept_name: string | null;
      discarded_name: string;
    }>();
    const merges = mergeRows.results.map((row) => ({
      id: row.id,
      mergedAt: row.merged_at,
      keptId: row.kept_id,
      keptName: row.kept_name,
      discardedName: row.discarded_name,
    }));

    return Response.json(
      { candidates, counts, clubs, merges },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 2. GET /admin/api/divers?q=<search>
  if (pathname === "/admin/api/divers") {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET", ...ADMIN_HEADERS } },
      );
    }

    const q = url.searchParams.get("q")?.trim() || "";
    if (!q) {
      return Response.json({ divers: [], hasMore: false }, { status: 200, headers: ADMIN_HEADERS });
    }

    const normQ = normalizeName(q);
    const likePattern = `%${normQ}%`;

    const res = await db
      .selectFrom("diver as d")
      .innerJoin("diver_alias as da", "da.diver_id", "d.id")
      .where((eb) =>
        eb.or([
          eb("d.id", "=", q),
          eb("da.normalized", "like", likePattern),
          eb("d.display_name", "like", `%${q}%`),
        ]),
      )
      .select(["d.id", "d.display_name", "d.sex", "d.hidden"])
      .distinct()
      .orderBy("d.display_name", "asc")
      .limit(51)
      .execute();

    const hasMore = res.length > 50;
    const items = res.slice(0, 50).map((r) => ({
      id: r.id,
      displayName: r.display_name,
      sex: r.sex,
      hidden: r.hidden === 1,
    }));
    return Response.json({ divers: items, hasMore }, { status: 200, headers: ADMIN_HEADERS });
  }

  // 3. POST /admin/api/candidates/<id>/reject
  const rejectMatch = pathname.match(/^\/admin\/api\/candidates\/([^/]+)\/reject$/);
  if (rejectMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const candidateId = rejectMatch[1];
    const candidate = await db
      .selectFrom("merge_candidate")
      .select(["id", "status", "resolution_key"])
      .where("id", "=", candidateId)
      .executeTakeFirst();
    if (!candidate) {
      return Response.json(
        { error: "Candidate not found" },
        { status: 404, headers: ADMIN_HEADERS },
      );
    }
    if (candidate.status === "rejected") {
      return Response.json({ status: "rejected" }, { status: 200, headers: ADMIN_HEADERS });
    }

    if (candidate.status === "merged") {
      return conflict("candidate_merged", "Candidate is already merged");
    }

    const resKey = crypto.randomUUID();
    const updateRes = await db
      .updateTable("merge_candidate")
      .set({ status: "rejected", resolution_key: resKey })
      .where("id", "=", candidateId)
      .where("status", "=", "open")
      .executeTakeFirst();

    if (Number(updateRes.numUpdatedRows) > 0) {
      return Response.json({ status: "rejected" }, { status: 200, headers: ADMIN_HEADERS });
    }

    // Re-check in case of concurrent update
    const recheck = await db
      .selectFrom("merge_candidate")
      .select("status")
      .where("id", "=", candidateId)
      .executeTakeFirst();

    if (recheck?.status === "rejected") {
      return Response.json({ status: "rejected" }, { status: 200, headers: ADMIN_HEADERS });
    }
    return conflict("changed", "Conflict resolving candidate");
  }

  // 4. POST /admin/api/candidates/<id>/merge
  const mergeMatch = pathname.match(/^\/admin\/api\/candidates\/([^/]+)\/merge$/);
  if (mergeMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const candidateId = mergeMatch[1];
    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const keepDiverId = body.keepDiverId;
    if (typeof keepDiverId !== "string" || keepDiverId.trim() === "") {
      return Response.json(
        { error: "Missing keepDiverId parameter" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const candidate = await db
      .selectFrom("merge_candidate as c")
      .innerJoin("diver_alias as da", "da.id", "c.alias_a")
      .innerJoin("diver_alias as db_alias", "db_alias.id", "c.alias_b")
      .select([
        "c.id",
        "c.status",
        "c.resolution_key",
        "da.diver_id as diverA",
        "db_alias.diver_id as diverB",
      ])
      .where("c.id", "=", candidateId)
      .executeTakeFirst();

    if (!candidate) {
      return Response.json(
        { error: "Candidate not found" },
        { status: 404, headers: ADMIN_HEADERS },
      );
    }

    if (candidate.status === "rejected") {
      return conflict("candidate_rejected", "Candidate is already rejected");
    }

    // Idempotent retry: already merged and both aliases now resolve to requested keepDiverId
    if (candidate.status === "merged") {
      if (candidate.diverA === candidate.diverB && candidate.diverA === keepDiverId) {
        return Response.json({ status: "merged" }, { status: 200, headers: ADMIN_HEADERS });
      }
      return conflict(
        "candidate_merged",
        "Candidate is already merged with conflicting resolution",
      );
    }

    const { diverA, diverB } = candidate;
    if (keepDiverId !== diverA && keepDiverId !== diverB) {
      return conflict("changed", "keepDiverId must match one of the candidate divers");
    }

    // Refuse with 409 if the two divers share an entry (synchro pair or team)
    if (await diversShareEntry(db, diverA, diverB)) {
      return conflict(
        "divers_share_entry",
        "Divers share an entry (synchro pair or team); cannot merge without dropping a participant",
      );
    }

    const discardDiverId = diverA === keepDiverId ? diverB : diverA;
    const resKey = crypto.randomUUID();
    const mergedAt = new Date().toISOString();

    const statements: CompiledQuery[] = [
      // 1. Claim candidate
      sql`UPDATE merge_candidate
         SET status = 'merged', resolution_key = ${resKey}
         WHERE id = ${candidateId} AND status = 'open'
           AND (SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${diverA}
           AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${diverB}`.compile(db),
      ...buildDiverMergeStatements(db, {
        resolutionKey: resKey,
        candidateId,
        mergedAt,
        keepDiverId,
        discardDiverId,
        claim: sql`(SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`,
      }),
    ];

    try {
      await executeBatch(env.DB, statements);
    } catch {
      console.error("Batch merge failed");
      return conflict("not_saved", "Conflict resolving merge");
    }

    // Verify claim succeeded
    const updated = await db
      .selectFrom("merge_candidate")
      .select(["status", "resolution_key"])
      .where("id", "=", candidateId)
      .executeTakeFirst();

    if (updated?.resolution_key === resKey) {
      return Response.json({ status: "merged" }, { status: 200, headers: ADMIN_HEADERS });
    }

    // A lost claim may return 200 only after re-reading both aliases and confirming an identical completed result
    const recheck = await db
      .selectFrom("merge_candidate as c")
      .innerJoin("diver_alias as da", "da.id", "c.alias_a")
      .innerJoin("diver_alias as db_alias", "db_alias.id", "c.alias_b")
      .select(["c.status", "da.diver_id as diverA", "db_alias.diver_id as diverB"])
      .where("c.id", "=", candidateId)
      .executeTakeFirst();

    if (
      recheck?.status === "merged" &&
      recheck.diverA === keepDiverId &&
      recheck.diverB === keepDiverId
    ) {
      return Response.json({ status: "merged" }, { status: 200, headers: ADMIN_HEADERS });
    }

    return conflict("changed", "Stale or conflicting merge action");
  }

  // 4b. POST /admin/api/divers/<id>/merge (a merge picked by hand on the Divers page)
  const handMergeMatch = pathname.match(/^\/admin\/api\/divers\/([^/]+)\/merge$/);
  if (handMergeMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const discardDiverId = handMergeMatch[1];
    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const keepDiverId = body.keepDiverId;
    if (typeof keepDiverId !== "string" || keepDiverId.trim() === "") {
      return Response.json(
        { error: "Missing keepDiverId parameter" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }
    if (keepDiverId === discardDiverId) {
      return Response.json(
        { error: "A diver cannot be merged into itself" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const found = await db
      .selectFrom("diver")
      .select("id")
      .where("id", "in", [keepDiverId, discardDiverId])
      .execute();
    if (found.length < 2) {
      return conflict("changed", "Diver not found or already merged");
    }

    if (await diversShareEntry(db, discardDiverId, keepDiverId)) {
      return conflict(
        "divers_share_entry",
        "Divers share an entry (synchro pair or team); cannot merge without dropping a participant",
      );
    }

    const resKey = crypto.randomUUID();
    const mergedAt = new Date().toISOString();
    try {
      await executeBatch(
        env.DB,
        buildDiverMergeStatements(db, {
          resolutionKey: resKey,
          candidateId: null,
          mergedAt,
          keepDiverId,
          discardDiverId,
          claim: null,
        }),
      );
    } catch {
      console.error("Batch hand merge failed");
      return conflict("not_saved", "Conflict resolving merge");
    }

    const snapshot = await env.DB.prepare(
      "SELECT id FROM diver_merge_undo WHERE resolution_key = ?1",
    )
      .bind(resKey)
      .first<{ id: number }>();
    if (snapshot) {
      return Response.json(
        { status: "merged", keptId: keepDiverId, discardedId: discardDiverId },
        { status: 200, headers: ADMIN_HEADERS },
      );
    }
    return conflict("changed", "Stale or conflicting merge action");
  }

  // 5. POST /admin/api/clubs/merge
  if (pathname === "/admin/api/clubs/merge") {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const { fromClubId, toClubId } = body;
    if (
      typeof fromClubId !== "string" ||
      fromClubId.trim() === "" ||
      typeof toClubId !== "string" ||
      toClubId.trim() === "" ||
      fromClubId === toClubId
    ) {
      return Response.json(
        { error: "fromClubId and toClubId must be distinct non-empty ids" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    // Verify both clubs exist
    const [cFrom, cTo] = await Promise.all([
      db.selectFrom("club").select("id").where("id", "=", fromClubId).executeTakeFirst(),
      db.selectFrom("club").select("id").where("id", "=", toClubId).executeTakeFirst(),
    ]);

    if (!cFrom || !cTo) {
      return Response.json(
        { error: "One or both clubs do not exist" },
        { status: 404, headers: ADMIN_HEADERS },
      );
    }

    const statements: CompiledQuery[] = [
      db
        .updateTable("club_alias")
        .set({ club_id: toClubId })
        .where("club_id", "=", fromClubId)
        .compile(),
      db
        .updateTable("entry")
        .set({ club_id: toClubId })
        .where("club_id", "=", fromClubId)
        .compile(),
      db.deleteFrom("club").where("id", "=", fromClubId).compile(),
      bumpDataVersion(db),
    ];

    try {
      await executeBatch(env.DB, statements);
      return Response.json(
        { status: "merged", fromClubId, toClubId },
        { status: 200, headers: ADMIN_HEADERS },
      );
    } catch {
      console.error("Failed to merge clubs");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: ADMIN_HEADERS },
      );
    }
  }

  // 6. POST /admin/api/divers/<id>/hide
  const hideMatch = pathname.match(/^\/admin\/api\/divers\/([^/]+)\/hide$/);
  if (hideMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const diverId = hideMatch[1];
    const diver = await db
      .selectFrom("diver")
      .select("id")
      .where("id", "=", diverId)
      .executeTakeFirst();

    if (!diver) {
      return Response.json({ error: "Diver not found" }, { status: 404, headers: ADMIN_HEADERS });
    }

    await executeBatch(env.DB, [
      db.updateTable("diver").set({ hidden: 1 }).where("id", "=", diverId).compile(),
      bumpDataVersion(db),
    ]);
    return Response.json(
      { status: "hidden", id: diverId },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 7. GET /admin/api/meets
  if (pathname === "/admin/api/meets") {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET", ...ADMIN_HEADERS } },
      );
    }

    interface MeetRow {
      slug: string;
      name: string;
      venue: string | null;
      start_date: string | null;
      end_date: string | null;
      city: string | null;
      level: string | null;
      edited: number;
      published: number;
      url: string;
      problems: number | null;
      events: number;
      dives: number;
      empty_events: number;
      standings_only_events: number;
      total_mismatch: number;
      no_club: number;
      venue_is_name: number;
      name_no_comma: number;
      diver_two_clubs: number;
      club_only_here: number;
      open_candidates: number;
      diver_both_sexes: number;
      diver_twice_in_event: number;
      no_venue: number;
    }

    const result = await env.DB.prepare(
      `WITH entry_rows AS (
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
       SELECT m.slug, m.name, m.venue, m.city, m.level, m.edited, m.start_date, m.end_date, m.published, sf.url,
              json_array_length(sf.problems) AS problems,
              coalesce(me.events, 0) AS events,
              coalesce(mc.dives, 0) AS dives,
              coalesce(me.events, 0) - coalesce(mc.events_with_entries, 0) AS empty_events,
              coalesce(mc.standings_only_events, 0) AS standings_only_events,
              coalesce(mc.total_mismatch, 0) AS total_mismatch,
              coalesce(mc.no_club, 0) AS no_club,
             CASE WHEN m.venue IS NOT NULL AND lower(trim(m.venue)) = lower(trim(m.name)) THEN 1 ELSE 0 END AS venue_is_name,
             coalesce(rc.name_no_comma, 0) AS name_no_comma,
             coalesce(rc.diver_two_clubs, 0) AS diver_two_clubs,
             coalesce(cl.club_only_here, 0) AS club_only_here,
             coalesce(cc.open_candidates, 0) AS open_candidates,
             coalesce(rc.diver_both_sexes, 0) AS diver_both_sexes,
             coalesce(tc.diver_twice_in_event, 0) AS diver_twice_in_event,
             CASE WHEN m.venue IS NULL OR trim(m.venue) = '' THEN 1 ELSE 0 END AS no_venue
      FROM meet m JOIN source_file sf ON sf.id = m.source_file_id
      LEFT JOIN meet_events me ON me.meet_id = m.id
      LEFT JOIN meet_checks mc ON mc.meet_id = m.id
      LEFT JOIN result_checks rc ON rc.meet_id = m.id
      LEFT JOIN club_checks cl ON cl.meet_id = m.id
      LEFT JOIN twice_checks tc ON tc.meet_id = m.id
      LEFT JOIN candidate_checks cc ON cc.meet_id = m.id
      ORDER BY m.start_date IS NULL, m.start_date DESC, m.name`,
    ).all<MeetRow>();

    // Same non-NULL start date and same normalized name as another meet row: twin booklets of one meet.
    const twinKey = (row: MeetRow) =>
      row.start_date === null ? null : `${row.start_date}\u0000${normalizeName(row.name)}`;
    const twinCounts = new Map<string, number>();
    for (const row of result.results) {
      const key = twinKey(row);
      if (key !== null) twinCounts.set(key, (twinCounts.get(key) ?? 0) + 1);
    }

    const meets = result.results.map((row) => {
      const twin = twinKey(row);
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
        events: Number(row.events),
        dives: Number(row.dives),
        problems: Number(row.problems ?? 0),
        published: row.published === 1,
        checks: {
          emptyEvents: Number(row.empty_events),
          standingsOnlyEvents: Number(row.standings_only_events),
          totalMismatch: Number(row.total_mismatch),
          noClub: Number(row.no_club),
          noStartDate: row.start_date === null ? 1 : 0,
          venueIsName: Number(row.venue_is_name),
          nameNoComma: Number(row.name_no_comma),
          diverTwoClubs: Number(row.diver_two_clubs),
          clubOnlyHere: Number(row.club_only_here),
          openCandidates: Number(row.open_candidates),
          diverBothSexes: Number(row.diver_both_sexes),
          diverTwiceInEvent: Number(row.diver_twice_in_event),
          noVenue: Number(row.no_venue),
          twinMeet: twin !== null && (twinCounts.get(twin) ?? 0) > 1 ? 1 : 0,
        },
      };
    });

    return Response.json({ meets }, { status: 200, headers: ADMIN_HEADERS });
  }

  // 7b. POST /admin/api/meets/publish: publish or unpublish up to 100 meets in one batch
  if (pathname === "/admin/api/meets/publish") {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }
    const slugs = parseSlugList(body.slugs);
    if (typeof slugs === "string") {
      return Response.json({ error: slugs }, { status: 400, headers: ADMIN_HEADERS });
    }
    const published = body.published;
    if (typeof published !== "boolean") {
      return Response.json(
        { error: "published must be a boolean" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const list = JSON.stringify(slugs);
    const value = published ? 1 : 0;
    const results = await executeBatch(env.DB, [
      sql`SELECT value FROM json_each(${list})
          WHERE value NOT IN (SELECT slug FROM meet) ORDER BY key`.compile(db),
      sql`UPDATE meet SET published = ${value}
          WHERE published <> ${value} AND slug IN (SELECT value FROM json_each(${list}))`.compile(
        db,
      ),
      bumpDataVersion(db),
    ]);
    const notFound = ((results[0]?.results ?? []) as Array<{ value: string }>).map(
      (row) => row.value,
    );
    return Response.json(
      { changed: results[1]?.meta.changes ?? 0, notFound },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 8. POST /admin/api/meets/<slug>/publish
  const publishMatch = pathname.match(/^\/admin\/api\/meets\/([0-9a-f]{64})\/publish$/);
  if (publishMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const slug = publishMatch[1];
    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const published = body.published;
    if (typeof published !== "boolean") {
      return Response.json(
        { error: "published must be a boolean" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const results = await executeBatch(env.DB, [
      db
        .updateTable("meet")
        .set({ published: published ? 1 : 0 })
        .where("slug", "=", slug)
        .compile(),
      bumpDataVersion(db),
    ]);

    if ((results[0]?.meta.changes ?? 0) === 0) {
      return Response.json({ error: "Meet not found" }, { status: 404, headers: ADMIN_HEADERS });
    }

    return Response.json(
      { status: published ? "published" : "unpublished", slug },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 9. POST /admin/api/meets/<slug>/edit
  const editMatch = pathname.match(/^\/admin\/api\/meets\/([0-9a-f]{64})\/edit$/);
  if (editMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const slug = editMatch[1];
    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }
    const edit = parseMeetEdit(body);
    if (typeof edit === "string") {
      return Response.json({ error: edit }, { status: 400, headers: ADMIN_HEADERS });
    }

    const results = await executeBatch(env.DB, [
      db
        .updateTable("meet")
        .set({
          name: edit.name,
          venue: edit.venue,
          city: edit.city,
          start_date: edit.startDate,
          end_date: edit.endDate,
          level: edit.level,
          // Only a change to what a booklet re-read writes (name, venue, dates) protects the meet
          // from that re-read; level and city are /admin's alone.
          edited: sql<number>`CASE WHEN name IS ${edit.name} AND venue IS ${edit.venue}
          AND start_date IS ${edit.startDate} AND end_date IS ${edit.endDate}
          THEN edited ELSE 1 END`,
        })
        .where("slug", "=", slug)
        .compile(),
      bumpDataVersion(db),
    ]);
    if ((results[0]?.meta.changes ?? 0) === 0) {
      return Response.json({ error: "Meet not found" }, { status: 404, headers: ADMIN_HEADERS });
    }
    return Response.json({ status: "edited", slug }, { status: 200, headers: ADMIN_HEADERS });
  }

  // 10. POST /admin/api/divers/<id>/rename
  const diverRenameMatch = pathname.match(/^\/admin\/api\/divers\/([^/]+)\/rename$/);
  if (diverRenameMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const diverId = diverRenameMatch[1];
    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }
    const displayName = cleanName(body.displayName);
    if (displayName === null) {
      return Response.json(
        { error: "displayName must be 1 to 120 characters" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const results = await executeBatch(env.DB, [
      db
        .updateTable("diver")
        .set({ display_name: displayName })
        .where("id", "=", diverId)
        .compile(),
      bumpDataVersion(db),
    ]);
    if ((results[0]?.meta.changes ?? 0) === 0) {
      return Response.json({ error: "Diver not found" }, { status: 404, headers: ADMIN_HEADERS });
    }
    return Response.json(
      { status: "renamed", id: diverId, displayName },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 11. POST /admin/api/divers/<id>/unhide
  const unhideMatch = pathname.match(/^\/admin\/api\/divers\/([^/]+)\/unhide$/);
  if (unhideMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const diverId = unhideMatch[1];
    const results = await executeBatch(env.DB, [
      db.updateTable("diver").set({ hidden: 0 }).where("id", "=", diverId).compile(),
      bumpDataVersion(db),
    ]);
    if ((results[0]?.meta.changes ?? 0) === 0) {
      return Response.json({ error: "Diver not found" }, { status: 404, headers: ADMIN_HEADERS });
    }
    return Response.json(
      { status: "visible", id: diverId },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 12. POST /admin/api/clubs/<id>/rename
  const clubRenameMatch = pathname.match(/^\/admin\/api\/clubs\/([^/]+)\/rename$/);
  if (clubRenameMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const clubId = clubRenameMatch[1];
    const body = await readJsonObject(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }
    const name = cleanName(body.name);
    if (name === null) {
      return Response.json(
        { error: "name must be 1 to 120 characters" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const results = await executeBatch(env.DB, [
      db.updateTable("club").set({ name }).where("id", "=", clubId).compile(),
      bumpDataVersion(db),
    ]);
    if ((results[0]?.meta.changes ?? 0) === 0) {
      return Response.json({ error: "Club not found" }, { status: 404, headers: ADMIN_HEADERS });
    }
    return Response.json(
      { status: "renamed", id: clubId, name },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 13. POST /admin/api/merges/<id>/undo
  const undoMatch = pathname.match(/^\/admin\/api\/merges\/([1-9]\d{0,14})\/undo$/);
  if (undoMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const undoId = Number(undoMatch[1]);
    const snapshot = await env.DB.prepare(
      `SELECT u.kept_id, u.discarded_id,
              EXISTS (SELECT 1 FROM diver WHERE id = u.kept_id) AS kept_exists,
              EXISTS (
                SELECT 1 FROM diver_merge_undo later
                WHERE later.id > u.id
                  AND (later.kept_id IN (u.kept_id, u.discarded_id)
                       OR later.discarded_id IN (u.kept_id, u.discarded_id))
              ) AS later_merge
       FROM diver_merge_undo u
       WHERE u.id = ?1`,
    )
      .bind(undoId)
      .first<{ kept_id: string; discarded_id: string; kept_exists: number; later_merge: number }>();
    if (!snapshot) {
      return Response.json({ error: "Merge not found" }, { status: 404, headers: ADMIN_HEADERS });
    }
    if (snapshot.later_merge === 1) {
      return conflict(
        "undo_later_merge",
        "A later merge involves one of these divers; undo that merge first",
      );
    }
    if (snapshot.kept_exists !== 1) {
      return conflict("undo_kept_gone", "The kept diver no longer exists");
    }

    const keptId = snapshot.kept_id;
    const discardedId = snapshot.discarded_id;
    // True only after statement 1 re-created the diver and while the snapshot row is still there.
    const restored = sql`EXISTS (SELECT 1 FROM diver WHERE id = ${discardedId})
      AND EXISTS (SELECT 1 FROM diver_merge_undo WHERE id = ${undoId})`;
    const aliasIds = sql`SELECT value FROM json_each((SELECT alias_ids FROM diver_merge_undo WHERE id = ${undoId}))`;

    const statements: CompiledQuery[] = [
      // 1. Re-create the discarded diver; the checks above repeat inside the batch
      sql`INSERT INTO diver (id, display_name, sex, hidden)
         SELECT u.discarded_id, u.discarded_name, u.discarded_sex, u.discarded_hidden
         FROM diver_merge_undo u
         WHERE u.id = ${undoId}
           AND EXISTS (SELECT 1 FROM diver WHERE id = u.kept_id)
           AND NOT EXISTS (
             SELECT 1 FROM diver_merge_undo later
             WHERE later.id > u.id
               AND (later.kept_id IN (u.kept_id, u.discarded_id)
                    OR later.discarded_id IN (u.kept_id, u.discarded_id))
           )`.compile(db),

      // 2. Its aliases come back
      sql`UPDATE diver_alias SET diver_id = ${discardedId}
         WHERE diver_id = ${keptId} AND id IN (${aliasIds}) AND ${restored}`.compile(db),

      // 3. Its entry rows come back
      sql`UPDATE entry_diver SET diver_id = ${discardedId}
         WHERE diver_id = ${keptId} AND alias_id IN (${aliasIds}) AND ${restored}`.compile(db),

      // 4. The kept diver's sex and hidden flag as they were before the merge
      sql`UPDATE diver
         SET (sex, hidden) = (SELECT kept_sex, kept_hidden FROM diver_merge_undo WHERE id = ${undoId})
         WHERE id = ${keptId} AND ${restored}`.compile(db),

      // 5. Earlier merges into the discarded diver point at it again
      sql`UPDATE diver_merge SET kept_id = ${discardedId}
         WHERE kept_id = ${keptId}
           AND discarded_id IN (
             SELECT value FROM json_each((SELECT redirected_ids FROM diver_merge_undo WHERE id = ${undoId}))
           )
           AND ${restored}`.compile(db),

      // 6. The restored id no longer redirects
      sql`DELETE FROM diver_merge WHERE discarded_id = ${discardedId} AND ${restored}`.compile(db),

      // 7. Every candidate this merge closed is open again
      sql`UPDATE merge_candidate SET status = 'open', resolution_key = NULL
         WHERE status = 'merged'
           AND resolution_key = (SELECT resolution_key FROM diver_merge_undo WHERE id = ${undoId})
           AND ${restored}`.compile(db),

      // 8. The snapshot goes last
      sql`DELETE FROM diver_merge_undo WHERE id = ${undoId} AND ${restored}`.compile(db),

      // 9. The diver index is stale
      bumpDataVersion(db),
    ];

    try {
      await executeBatch(env.DB, statements);
    } catch {
      console.error("Batch undo failed");
      return conflict("not_saved", "Conflict undoing merge");
    }

    const remaining = await env.DB.prepare("SELECT id FROM diver_merge_undo WHERE id = ?1")
      .bind(undoId)
      .first();
    const restoredDiver = await env.DB.prepare("SELECT id FROM diver WHERE id = ?1")
      .bind(discardedId)
      .first();
    if (remaining === null && restoredDiver !== null) {
      return Response.json(
        { status: "undone", id: undoId, keptId, restoredId: discardedId },
        { status: 200, headers: ADMIN_HEADERS },
      );
    }
    return conflict("changed", "Stale or conflicting undo");
  }

  // 14. GET /admin/api/status
  if (pathname === "/admin/api/status") {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET", ...ADMIN_HEADERS } },
      );
    }
    const status = await buildAdminStatus(env.DB, new Date());
    return Response.json(status, { status: 200, headers: ADMIN_HEADERS });
  }

  if (pathname.startsWith("/admin/api/") || pathname === "/admin/api") {
    return Response.json({ error: "Not Found" }, { status: 404, headers: ADMIN_HEADERS });
  }

  if (pathname.startsWith("/admin/")) {
    return Response.json({ error: "Not Found" }, { status: 404, headers: ADMIN_HEADERS });
  }

  const assetRes = await env.ASSETS.fetch(request);
  const headers = new Headers(assetRes.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex");
  return new Response(assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}
