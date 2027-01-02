import { type CompiledQuery, type Kysely, sql } from "kysely";
import { resultsSexSql } from "../../src/domain/results-sex.ts";
import { HELD_SCORE } from "../../src/ingest/types.ts";
import { normalizeClub, withoutTierMark } from "../../src/match/clubs.ts";
import { normalizeName } from "../../src/match/names.ts";
import { isMeetLevel } from "../app/level.ts";
import {
  bumpDataVersion,
  createDb,
  type Database,
  executeBatch,
  ownerHideStatement,
  publishManyStatements,
  resultsChanged,
} from "../db.ts";
import { buildDiverMergeStatements } from "../diver-merge.ts";
import { resolveLang } from "../i18n.ts";
import type { Bindings } from "../index.ts";
import { ADMIN_HEADERS, verifyAdminAuth, verifyMutationOrigin } from "./auth.ts";
import {
  doubtfulFirst,
  duplicateDoubts,
  reviewMerges,
  type SideEntry,
  summarizeSide,
} from "./duplicates.ts";
import { listAdminMeets, meetCheckDetails } from "./meets.ts";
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

/** Why an admin action was refused; web/public/admin/admin.js shows each as a French or English sentence. */
type ConflictCode =
  | "candidate_merged"
  | "candidate_rejected"
  | "divers_share_entry"
  | "undo_later_merge"
  | "undo_kept_gone"
  | "club_undo_later_merge"
  | "club_undo_rows_changed"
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

/** The most pairs one section of the Duplicates page shows; more would keep it from loading. */
const MAX_SHOWN_PAIRS = 200;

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
      .select([
        "status",
        sql<number>`count(*)`.as("count"),
        sql<number>`sum(score = ${HELD_SCORE})`.as("held"),
      ])
      .groupBy("status")
      .execute();

    // `held` counts the open pairs among `open` that the import would have merged.
    const counts = { open: 0, held: 0, merged: 0, rejected: 0 };
    for (const row of countsRes) {
      if (row.status === "open") {
        counts.open = Number(row.count);
        counts.held = Number(row.held);
      }
      if (row.status === "merged") counts.merged = Number(row.count);
      if (row.status === "rejected") counts.rejected = Number(row.count);
    }

    // The newest pairs the import would have merged, the other pairs with the highest scores, and
    // the one a Meets check links to
    const linkedCandidate = url.searchParams.get("candidate") ?? "";
    const openCandidates = await db
      .selectFrom("merge_candidate as c")
      .innerJoin("diver_alias as da", "da.id", "c.alias_a")
      .innerJoin("diver as d_a", "d_a.id", "da.diver_id")
      .innerJoin("diver_alias as db_alias", "db_alias.id", "c.alias_b")
      .innerJoin("diver as d_b", "d_b.id", "db_alias.diver_id")
      .where("c.status", "=", "open")
      .where((eb) =>
        eb.or([
          eb(
            "c.id",
            "in",
            eb
              .selectFrom("merge_candidate")
              .select("id")
              .where("status", "=", "open")
              .where("score", "=", HELD_SCORE)
              .orderBy(sql`rowid`, "desc")
              .limit(MAX_SHOWN_PAIRS),
          ),
          eb(
            "c.id",
            "in",
            eb
              .selectFrom("merge_candidate")
              .select("id")
              .where("status", "=", "open")
              .where("score", "!=", HELD_SCORE)
              .orderBy("score", "desc")
              .orderBy("id", "asc")
              .limit(MAX_SHOWN_PAIRS),
          ),
          eb("c.id", "=", linkedCandidate),
        ]),
      )
      .select([
        "c.id as candidateId",
        "c.score",
        "da.id as aliasA_id",
        "da.raw_name as aliasA_name",
        "da.diver_id as aliasA_diverId",
        "da.normalized as aliasA_normalized",
        sql<string>`${sql.raw(resultsSexSql("d_a"))}`.as("diverA_sex"),
        "db_alias.id as aliasB_id",
        "db_alias.raw_name as aliasB_name",
        "db_alias.diver_id as aliasB_diverId",
        "db_alias.normalized as aliasB_normalized",
        sql<string>`${sql.raw(resultsSexSql("d_b"))}`.as("diverB_sex"),
      ])
      .orderBy(sql`CASE WHEN c.score = ${HELD_SCORE} THEN c.rowid END`, "desc")
      .orderBy("c.score", "desc")
      .orderBy("c.id", "asc")
      .execute();

    // Diver merges that can be undone, newest first
    const mergeRows = await env.DB.prepare(
      `SELECT u.id, u.merged_at, u.kept_id, k.display_name AS kept_name, u.discarded_id,
              u.discarded_name, u.alias_ids
       FROM diver_merge_undo u LEFT JOIN diver k ON k.id = u.kept_id
       ORDER BY u.id DESC`,
    ).all<{
      id: number;
      merged_at: string;
      kept_id: string;
      kept_name: string | null;
      discarded_id: string;
      discarded_name: string;
      alias_ids: string;
    }>();

    // Every result of the open candidates' divers and of the merges' kept divers, in one query
    const diverIds = [
      ...new Set(openCandidates.flatMap((row) => [row.aliasA_diverId, row.aliasB_diverId])),
    ];
    const resultIds = new Set(diverIds);
    for (const row of mergeRows.results) resultIds.add(row.kept_id);
    const results = new Map<string, SideEntry[]>();
    if (resultIds.size > 0) {
      const entryRows = await env.DB.prepare(
        `SELECT ed.diver_id AS diverId, ed.alias_id AS aliasId, ed.raw_name AS rawName,
           e.group_name AS "group",
           CAST(substr(COALESCE(m.start_date, m.end_date), 1, 4) AS INTEGER) AS year,
           c.name AS clubName
         FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id
           JOIN event ev ON ev.id = e.event_id JOIN meet m ON m.id = ev.meet_id
           LEFT JOIN club c ON c.id = e.club_id
         WHERE ed.diver_id IN (SELECT value FROM json_each(?1))`,
      )
        .bind(JSON.stringify([...resultIds]))
        .all<SideEntry & { diverId: string }>();
      for (const row of entryRows.results) {
        const list = results.get(row.diverId);
        if (list) list.push(row);
        else results.set(row.diverId, [row]);
      }
    }

    // Latest meet of the open candidates' divers
    const latestMeetMap = new Map<
      string,
      { name: string; startDate: string | null; endDate: string | null }
    >();
    if (diverIds.length > 0) {
      const meetRows = await env.DB.prepare(
        `SELECT diver_id, name, start_date, end_date FROM (
           SELECT ed.diver_id, m.name, m.start_date, m.end_date,
             ROW_NUMBER() OVER (PARTITION BY ed.diver_id
               ORDER BY COALESCE(m.end_date, m.start_date) IS NULL,
                        COALESCE(m.end_date, m.start_date) DESC, m.name) AS rn
           FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id
             JOIN event ev ON ev.id = e.event_id JOIN meet m ON m.id = ev.meet_id
           WHERE ed.diver_id IN (SELECT value FROM json_each(?1))
         ) WHERE rn = 1`,
      )
        .bind(JSON.stringify(diverIds))
        .all<{
          diver_id: string;
          name: string;
          start_date: string | null;
          end_date: string | null;
        }>();
      for (const row of meetRows.results) {
        latestMeetMap.set(row.diver_id, {
          name: row.name,
          startDate: row.start_date,
          endDate: row.end_date,
        });
      }
    }

    // Doubtful ones first, each group in the query's order
    const pairs = doubtfulFirst(
      openCandidates.map((row) => {
        const resultsA = results.get(row.aliasA_diverId) ?? [];
        const resultsB = results.get(row.aliasB_diverId) ?? [];
        return {
          id: row.candidateId,
          score: row.score,
          doubts: duplicateDoubts(row.aliasA_name, row.aliasB_name, resultsA, resultsB),
          aliasA: {
            id: row.aliasA_id,
            name: row.aliasA_name,
            diverId: row.aliasA_diverId,
            sex: row.diverA_sex,
            ...summarizeSide(resultsA),
            latestMeet: latestMeetMap.get(row.aliasA_diverId) ?? null,
          },
          aliasB: {
            id: row.aliasB_id,
            name: row.aliasB_name,
            diverId: row.aliasB_diverId,
            sex: row.diverB_sex,
            ...summarizeSide(resultsB),
            latestMeet: latestMeetMap.get(row.aliasB_diverId) ?? null,
          },
        };
      }),
    );
    const held = pairs.filter((pair) => pair.score === HELD_SCORE);
    const candidates = pairs.filter((pair) => pair.score !== HELD_SCORE);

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

    const merges = reviewMerges(
      mergeRows.results.map((row) => ({
        id: row.id,
        mergedAt: row.merged_at,
        keptId: row.kept_id,
        keptName: row.kept_name,
        discardedId: row.discarded_id,
        discardedName: row.discarded_name,
        aliasIds: JSON.parse(row.alias_ids) as string[],
      })),
      results,
    );
    // Club merges that can be undone: the last 20, newest first
    const clubMergeRows = await env.DB.prepare(
      `SELECT u.id, u.merged_at, u.from_code, u.from_name, u.to_club_id,
              COALESCE(t.code, u.to_code) AS to_code, COALESCE(t.name, u.to_name) AS to_name,
              json_array_length(u.entry_ids) AS entries
       FROM club_merge_undo u LEFT JOIN club t ON t.id = u.to_club_id
       ORDER BY u.id DESC
       LIMIT 20`,
    ).all<{
      id: number;
      merged_at: string;
      from_code: string;
      from_name: string;
      to_club_id: string;
      to_code: string;
      to_name: string;
      entries: number;
    }>();
    const clubMerges = clubMergeRows.results.map((row) => ({
      id: row.id,
      mergedAt: row.merged_at,
      fromCode: row.from_code,
      fromName: row.from_name,
      toClubId: row.to_club_id,
      toCode: row.to_code,
      toName: row.to_name,
      entries: row.entries,
    }));

    return Response.json(
      { held, candidates, counts, clubs, merges, clubMerges },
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
      .select([
        "d.id",
        "d.display_name",
        sql<string>`${sql.raw(resultsSexSql("d"))}`.as("sex"),
        "d.hidden",
        "d.province",
      ])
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
      province: r.province,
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
    const [updateRes] = await executeBatch(env.DB, [
      db
        .updateTable("merge_candidate")
        .set({ status: "rejected", resolution_key: resKey })
        .where("id", "=", candidateId)
        .where("status", "=", "open")
        .compile(),
      // An open candidate counts in the Meets list's result checks.
      ...resultsChanged(db, { candidates: [candidateId] }, { alsoVersion: false }),
    ]);

    if ((updateRes?.meta.changes ?? 0) > 0) {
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
      db.selectFrom("club").select("province").where("id", "=", fromClubId).executeTakeFirst(),
      db.selectFrom("club").select("province").where("id", "=", toClubId).executeTakeFirst(),
    ]);

    if (!cFrom || !cTo) {
      return Response.json(
        { error: "One or both clubs do not exist" },
        { status: 404, headers: ADMIN_HEADERS },
      );
    }
    if (cFrom.province !== cTo.province) {
      return Response.json(
        { error: "Clubs of two provinces are never merged" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const mergedAt = new Date().toISOString();
    const mergedBy = auth.email as string;
    // The record and every move run only while both clubs exist, so a merge that lost a race
    // writes nothing.
    const bothExist = sql`EXISTS (SELECT 1 FROM club WHERE id = ${fromClubId})
      AND EXISTS (SELECT 1 FROM club WHERE id = ${toClubId})`;
    const statements: CompiledQuery[] = [
      // 1. Record what this merge re-points, so /admin can undo it (written before anything moves)
      sql`INSERT INTO club_merge_undo (merged_at, merged_by, from_club_id, from_code, from_name,
           to_club_id, to_code, to_name, alias_keys, entry_ids)
         SELECT ${mergedAt}, ${mergedBy}, f.id, f.code, f.name, t.id, t.code, t.name,
                (SELECT json_group_array(normalized) FROM club_alias WHERE club_id = f.id),
                (SELECT json_group_array(id) FROM entry WHERE club_id = f.id)
         FROM club f JOIN club t ON t.id = ${toClubId}
         WHERE f.id = ${fromClubId}`.compile(db),
      // 2. The source club's codes, 3. its results, 4. the source club itself
      sql`UPDATE club_alias SET club_id = ${toClubId}
         WHERE club_id = ${fromClubId} AND ${bothExist}`.compile(db),
      sql`UPDATE entry SET club_id = ${toClubId}
         WHERE club_id = ${fromClubId} AND ${bothExist}`.compile(db),
      sql`DELETE FROM club WHERE id = ${fromClubId} AND ${bothExist}`.compile(db),
      ...resultsChanged(db, { clubs: [toClubId] }, { alsoVersion: true }),
    ];

    let results: D1Result[];
    try {
      results = await executeBatch(env.DB, statements);
    } catch {
      console.error("Failed to merge clubs");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: ADMIN_HEADERS },
      );
    }
    if ((results[0]?.meta.changes ?? 0) === 0) {
      return conflict("changed", "Stale or conflicting merge action");
    }
    return Response.json(
      { status: "merged", fromClubId, toClubId },
      { status: 200, headers: ADMIN_HEADERS },
    );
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
      db
        .updateTable("diver")
        .set({ hidden: 1, hidden_by_reread: 0 })
        .where("id", "=", diverId)
        .compile(),
      // A namesake may be the same person: hidden too, and listed on /admin/status for the owner
      // to keep hidden or unhide.
      sql`UPDATE diver SET hidden = 1, hidden_by_reread = 1
          WHERE hidden = 0 AND id IN (
            SELECT other.diver_id FROM diver_alias own
            JOIN diver_alias other
              ON other.normalized = own.normalized AND other.diver_id <> own.diver_id
            WHERE own.diver_id = ${diverId})`.compile(db),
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

    return Response.json(
      { meets: await listAdminMeets(env.DB, env.RAW) },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // 7a. GET /admin/api/meets/<slug>/checks: the names behind one meet's checks
  const meetChecksMatch = pathname.match(/^\/admin\/api\/meets\/([0-9a-f]{64})\/checks$/);
  if (meetChecksMatch) {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET", ...ADMIN_HEADERS } },
      );
    }

    const details = await meetCheckDetails(env.DB, meetChecksMatch[1] as string);
    if (!details) {
      return Response.json({ error: "Meet not found" }, { status: 404, headers: ADMIN_HEADERS });
    }
    return Response.json(details, { status: 200, headers: ADMIN_HEADERS });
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

    const results = await executeBatch(env.DB, [
      ...publishManyStatements(db, slugs, published ? 1 : 0),
      ownerHideStatement(db, slugs, published),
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
      ownerHideStatement(db, [slug], published),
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
          dates_from_print: 0,
          // Only a change to what a booklet re-read writes (name, venue, dates) protects the meet
          // from that re-read; level and city are /admin's alone. Any save confirms the dates: it
          // clears the print-date flag and, on a meet that had it, protects those dates too.
          edited: sql<number>`CASE WHEN dates_from_print = 0 AND name IS ${edit.name} AND venue IS ${edit.venue}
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
      ...resultsChanged(db, { divers: [diverId] }, { alsoVersion: true }),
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
      db
        .updateTable("diver")
        .set({ hidden: 0, hidden_by_reread: 0 })
        .where("id", "=", diverId)
        .compile(),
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
    // The copies a later province split made of those aliases, unless since merged elsewhere.
    const splitIds = sql`SELECT s.alias_id FROM diver_split s JOIN diver_alias a ON a.id = s.alias_id
      WHERE s.undo_through >= ${undoId} AND s.from_alias_id IN (${aliasIds})
        AND a.diver_id IN (${keptId}, ${discardedId}, s.diver_id)`;

    const statements: CompiledQuery[] = [
      // 1. Re-create the discarded diver; the checks above repeat inside the batch
      sql`INSERT INTO diver (id, display_name, sex, hidden, province)
         SELECT u.discarded_id, u.discarded_name, u.discarded_sex, u.discarded_hidden,
                COALESCE((SELECT province FROM diver_alias WHERE id IN (SELECT value FROM json_each(u.alias_ids)) LIMIT 1), 'QC')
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
         WHERE ((diver_id = ${keptId} AND id IN (${aliasIds})) OR id IN (${splitIds}))
           AND ${restored}`.compile(db),

      // 3. Its entry rows come back
      sql`UPDATE entry_diver SET diver_id = ${discardedId}
         WHERE ((diver_id = ${keptId} AND alias_id IN (${aliasIds})) OR alias_id IN (${splitIds}))
           AND ${restored}`.compile(db),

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

      // A pair a province split offered between names now of one diver is gone
      sql`DELETE FROM merge_candidate
         WHERE status = 'open'
           AND alias_a IN (SELECT id FROM diver_alias WHERE diver_id = ${discardedId})
           AND alias_b IN (SELECT id FROM diver_alias WHERE diver_id = ${discardedId})
           AND ${restored}`.compile(db),

      // and each split record of either diver is offered to both, so no pass joins them by itself;
      // a merge newer than the split changed neither, and its own pairs are open again
      sql`INSERT OR IGNORE INTO merge_candidate (id, alias_a, alias_b, score, status)
         SELECT lower(hex(randomblob(16))), MIN(n.alias_id, o.alias_id),
                MAX(n.alias_id, o.alias_id), 1, 'open'
         FROM (SELECT s.diver_id, MIN(s.alias_id) AS alias_id
               FROM diver_split s JOIN diver_alias a ON a.id = s.alias_id AND a.diver_id = s.diver_id
               WHERE s.undo_through >= ${undoId} AND s.from_alias_id IN
                 (SELECT id FROM diver_alias WHERE diver_id IN (${keptId}, ${discardedId}))
               GROUP BY s.diver_id) n
         CROSS JOIN (SELECT a.diver_id, MIN(a.id) AS alias_id FROM diver_alias a
                     WHERE a.diver_id IN (${keptId}, ${discardedId})
                       AND EXISTS (SELECT 1 FROM entry_diver e WHERE e.alias_id = a.id)
                     GROUP BY a.diver_id) o
         WHERE NOT EXISTS (
             SELECT 1 FROM merge_candidate c
               JOIN diver_alias x ON x.id = c.alias_a JOIN diver_alias y ON y.id = c.alias_b
             WHERE (x.diver_id = n.diver_id AND y.diver_id = o.diver_id)
                OR (x.diver_id = o.diver_id AND y.diver_id = n.diver_id))
           AND ${restored}`.compile(db),

      // A split record left without any name goes
      sql`DELETE FROM diver
         WHERE id IN (SELECT diver_id FROM diver_split WHERE from_alias_id IN (${aliasIds}))
           AND NOT EXISTS (SELECT 1 FROM diver_alias a WHERE a.diver_id = diver.id)
           AND ${restored}`.compile(db),

      // 8. The snapshot goes last
      sql`DELETE FROM diver_merge_undo WHERE id = ${undoId} AND ${restored}`.compile(db),

      // 9. The diver index and the Meets list's result checks are stale; the log names both divers
      ...resultsChanged(db, { divers: [keptId, discardedId] }, { alsoVersion: true }),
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

  // 13b. POST /admin/api/club-merges/<id>/undo
  const clubUndoMatch = pathname.match(/^\/admin\/api\/club-merges\/([1-9]\d{0,14})\/undo$/);
  if (clubUndoMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const undoId = Number(clubUndoMatch[1]);
    const record = await env.DB.prepare(
      `SELECT u.from_club_id, u.to_club_id, u.alias_keys, u.entry_ids,
              EXISTS (
                SELECT 1 FROM club_merge_undo later
                WHERE later.id > u.id
                  AND (later.from_club_id IN (u.from_club_id, u.to_club_id)
                       OR later.to_club_id IN (u.from_club_id, u.to_club_id))
              ) AS later_merge,
              (SELECT count(*) FROM club_alias
               WHERE club_id = u.to_club_id
                 AND normalized IN (SELECT value FROM json_each(u.alias_keys))) AS aliases_on_target,
              (SELECT results_version FROM data_version WHERE id = 1) AS results_version
       FROM club_merge_undo u
       WHERE u.id = ?1`,
    )
      .bind(undoId)
      .first<{
        from_club_id: string;
        to_club_id: string;
        alias_keys: string;
        entry_ids: string;
        later_merge: number;
        aliases_on_target: number;
        results_version: number;
      }>();
    if (!record) {
      return Response.json({ error: "Merge not found" }, { status: 404, headers: ADMIN_HEADERS });
    }
    if (record.later_merge === 1) {
      return conflict(
        "club_undo_later_merge",
        "A later club merge involves one of these clubs; undo that merge first",
      );
    }

    // Unchanged since the merge: the target club still holds every recorded code, and its results
    // under those codes are exactly the recorded ones. A booklet read again or added since can
    // change them; the undo then refuses instead of guessing which rows to move.
    // A label one club holds in two provinces (migration 0033) is recorded and counted twice.
    const aliasList = JSON.parse(record.alias_keys) as string[];
    const aliasKeys = new Set(aliasList);
    const recorded = new Set(JSON.parse(record.entry_ids) as string[]);
    const onTarget = await env.DB.prepare("SELECT id, raw_club FROM entry WHERE club_id = ?1")
      .bind(record.to_club_id)
      .all<{ id: string; raw_club: string | null }>();
    const targetCodes = await env.DB.prepare("SELECT normalized FROM club_alias WHERE club_id = ?1")
      .bind(record.to_club_id)
      .all<{ normalized: string }>();
    const targetKeys = new Set(targetCodes.results.map((row) => row.normalized));
    // A tier print (`T1 CAMO`) joins its club under the code without the tier; rows stored before
    // that reading sit under a code with the tier. A row the merge did not record, printed with a
    // tier, never moved if the code without the tier is the target's own.
    const underSourceCodes = onTarget.results.filter((row) => {
      if (row.raw_club === null) return false;
      const printed = normalizeClub(row.raw_club);
      const bare = normalizeClub(withoutTierMark(row.raw_club));
      if (aliasKeys.has(bare)) {
        return recorded.has(row.id) || aliasKeys.has(printed) || !targetKeys.has(printed);
      }
      return aliasKeys.has(printed) && (recorded.has(row.id) || !targetKeys.has(bare));
    });
    if (
      record.aliases_on_target !== aliasList.length ||
      underSourceCodes.length !== recorded.size ||
      underSourceCodes.some((row) => !recorded.has(row.id))
    ) {
      return conflict(
        "club_undo_rows_changed",
        "Results of these clubs changed since the merge; it can no longer be undone",
      );
    }

    const fromId = record.from_club_id;
    const toId = record.to_club_id;
    // True only after statement 1 re-created the source club and while the record is still there.
    const restored = sql`EXISTS (SELECT 1 FROM club WHERE id = ${fromId})
      AND EXISTS (SELECT 1 FROM club_merge_undo WHERE id = ${undoId})`;
    const statements: CompiledQuery[] = [
      // 1. Re-create the source club, only while no results write happened since the checks above
      sql`INSERT INTO club (id, code, name, province)
         SELECT u.from_club_id, u.from_code, u.from_name,
                (SELECT province FROM club WHERE id = u.to_club_id)
         FROM club_merge_undo u
         WHERE u.id = ${undoId}
           AND EXISTS (SELECT 1 FROM club WHERE id = u.to_club_id)
           AND NOT EXISTS (SELECT 1 FROM club WHERE id = u.from_club_id)
           AND (SELECT results_version FROM data_version WHERE id = 1) = ${record.results_version}`.compile(
        db,
      ),
      // 2. Its codes come back
      sql`UPDATE club_alias SET club_id = ${fromId}
         WHERE club_id = ${toId}
           AND normalized IN (
             SELECT value FROM json_each((SELECT alias_keys FROM club_merge_undo WHERE id = ${undoId}))
           )
           AND ${restored}`.compile(db),
      // 3. Exactly the recorded results come back
      sql`UPDATE entry SET club_id = ${fromId}
         WHERE club_id = ${toId}
           AND id IN (
             SELECT value FROM json_each((SELECT entry_ids FROM club_merge_undo WHERE id = ${undoId}))
           )
           AND ${restored}`.compile(db),
      // 4. The record goes last
      sql`DELETE FROM club_merge_undo WHERE id = ${undoId} AND ${restored}`.compile(db),
      // 5. Both clubs hold rows again; the log names both
      ...resultsChanged(db, { clubs: [toId, fromId] }, { alsoVersion: true }),
    ];

    let results: D1Result[];
    try {
      results = await executeBatch(env.DB, statements);
    } catch {
      console.error("Batch club undo failed");
      return conflict("not_saved", "Conflict undoing club merge");
    }
    if ((results[0]?.meta.changes ?? 0) === 0) {
      return conflict("changed", "Stale or conflicting undo");
    }
    return Response.json(
      { status: "undone", id: undoId, fromClubId: fromId, toClubId: toId },
      { status: 200, headers: ADMIN_HEADERS },
    );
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

  if (pathname === "/admin/admin.css" || pathname === "/admin/admin.js") {
    return serveAdminAsset(request, env);
  }

  if (pathname.startsWith("/admin/")) {
    return Response.json({ error: "Not Found" }, { status: 404, headers: ADMIN_HEADERS });
  }

  return serveAdminAsset(request, env);
}

async function serveAdminAsset(request: Request, env: Bindings): Promise<Response> {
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
