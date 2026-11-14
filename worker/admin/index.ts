import { type CompiledQuery, sql } from "kysely";
import { normalizeName } from "../../src/match/names.ts";
import { buildSexRefreshQuery, createDb, executeBatch } from "../db.ts";
import { resolveLang } from "../i18n.ts";
import type { Bindings } from "../index.ts";
import { ADMIN_HEADERS, verifyAdminAuth, verifyMutationOrigin } from "./auth.ts";
import { adminPageForPath, renderAdminPage } from "./page.ts";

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

    return Response.json({ candidates, counts, clubs }, { status: 200, headers: ADMIN_HEADERS });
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
      return Response.json(
        { error: "Candidate is already merged" },
        { status: 409, headers: ADMIN_HEADERS },
      );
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
    return Response.json(
      { error: "Conflict resolving candidate" },
      { status: 409, headers: ADMIN_HEADERS },
    );
  }

  // 4. POST /admin/api/candidates/<id>/merge
  const mergeMatch = pathname.match(/^\/admin\/api\/candidates\/([^/]+)\/merge$/);
  if (mergeMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const candidateId = mergeMatch[1];
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const keepDiverId = (body as Record<string, unknown>).keepDiverId;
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
      return Response.json(
        { error: "Candidate is already rejected" },
        { status: 409, headers: ADMIN_HEADERS },
      );
    }

    // Idempotent retry: already merged and both aliases now resolve to requested keepDiverId
    if (candidate.status === "merged") {
      if (candidate.diverA === candidate.diverB && candidate.diverA === keepDiverId) {
        return Response.json({ status: "merged" }, { status: 200, headers: ADMIN_HEADERS });
      }
      return Response.json(
        { error: "Candidate is already merged with conflicting resolution" },
        { status: 409, headers: ADMIN_HEADERS },
      );
    }

    const { diverA, diverB } = candidate;
    if (keepDiverId !== diverA && keepDiverId !== diverB) {
      return Response.json(
        { error: "keepDiverId must match one of the candidate divers" },
        { status: 409, headers: ADMIN_HEADERS },
      );
    }

    // Refuse with 409 if the two divers share an entry (synchro pair or team)
    const sharedEntry = await db
      .selectFrom("entry_diver as ed1")
      .innerJoin("entry_diver as ed2", (join) =>
        join.onRef("ed1.entry_id", "=", "ed2.entry_id").onRef("ed1.position", "!=", "ed2.position"),
      )
      .where("ed1.diver_id", "=", diverA)
      .where("ed2.diver_id", "=", diverB)
      .select(sql<number>`1`.as("val"))
      .limit(1)
      .executeTakeFirst();

    if (sharedEntry) {
      return Response.json(
        {
          error:
            "Divers share an entry (synchro pair or team); cannot merge without dropping a participant",
        },
        { status: 409, headers: ADMIN_HEADERS },
      );
    }

    const discardDiverId = diverA === keepDiverId ? diverB : diverA;
    const resKey = crypto.randomUUID();

    const statements: CompiledQuery[] = [
      // 1. Claim candidate
      sql`UPDATE merge_candidate
         SET status = 'merged', resolution_key = ${resKey}
         WHERE id = ${candidateId} AND status = 'open'
           AND (SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${diverA}
           AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${diverB}`.compile(db),

      // 2. Auto-close other open candidates that point between aliases of keepDiverId and discardDiverId
      sql`UPDATE merge_candidate
         SET status = 'merged', resolution_key = ${resKey}
         WHERE status = 'open'
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}
           AND (
             ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${keepDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${discardDiverId})
             OR ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${discardDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${keepDiverId})
           )`.compile(db),

      // 3. Move aliases from discard to keep
      sql`UPDATE diver_alias
         SET diver_id = ${keepDiverId}
         WHERE diver_id = ${discardDiverId}
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`.compile(
        db,
      ),

      // 4. Move entry_diver links from discard to keep
      sql`UPDATE entry_diver
         SET diver_id = ${keepDiverId}
         WHERE diver_id = ${discardDiverId}
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`.compile(
        db,
      ),

      // 5. Update keep diver: OR hidden flags
      sql`UPDATE diver
         SET hidden = CASE WHEN (SELECT count(*) FROM diver WHERE id IN (${keepDiverId}, ${discardDiverId}) AND hidden = 1) > 0 THEN 1 ELSE 0 END
         WHERE id = ${keepDiverId}
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`.compile(
        db,
      ),

      // 6. Refresh sex of keep diver from preserved evidence
      buildSexRefreshQuery(
        db,
        sql`SELECT id FROM diver WHERE id = ${keepDiverId} AND (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`,
      ),

      // 7. Earlier merges into the discarded diver now point at the kept one
      sql`UPDATE diver_merge
         SET kept_id = ${keepDiverId}
         WHERE kept_id = ${discardDiverId}
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`.compile(
        db,
      ),

      // 8. Record the discarded id, so follows and old links reach the kept diver
      sql`INSERT INTO diver_merge (discarded_id, kept_id)
         SELECT ${discardDiverId}, ${keepDiverId}
         WHERE (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}
         ON CONFLICT (discarded_id) DO UPDATE SET kept_id = excluded.kept_id`.compile(db),

      // 9. Delete discard diver identity
      sql`DELETE FROM diver
         WHERE id = ${discardDiverId}
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ${candidateId}) = ${resKey}`.compile(
        db,
      ),
    ];

    try {
      await executeBatch(env.DB, statements);
    } catch {
      console.error("Batch merge failed");
      return Response.json(
        { error: "Conflict resolving merge" },
        { status: 409, headers: ADMIN_HEADERS },
      );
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

    return Response.json(
      { error: "Stale or conflicting merge action" },
      { status: 409, headers: ADMIN_HEADERS },
    );
  }

  // 5. POST /admin/api/clubs/merge
  if (pathname === "/admin/api/clubs/merge") {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const { fromClubId, toClubId } = body as Record<string, unknown>;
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

    await db.updateTable("diver").set({ hidden: 1 }).where("id", "=", diverId).executeTakeFirst();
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
      published: number;
      url: string;
      problems: number | null;
      events: number;
      dives: number;
    }

    const result = await env.DB.prepare(
      `SELECT m.slug, m.name, m.venue, m.start_date, m.end_date, m.published, sf.url,
              json_array_length(sf.problems) AS problems,
              (SELECT count(*) FROM event e WHERE e.meet_id = m.id) AS events,
              (SELECT count(*) FROM dive dv JOIN entry en ON en.id = dv.entry_id
                 JOIN event e ON e.id = en.event_id WHERE e.meet_id = m.id) AS dives
       FROM meet m JOIN source_file sf ON sf.id = m.source_file_id
       ORDER BY m.start_date IS NULL, m.start_date DESC, m.name`,
    ).all<MeetRow>();

    const meets = result.results.map((row) => {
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
        startDate: row.start_date,
        endDate: row.end_date,
        source,
        events: Number(row.events),
        dives: Number(row.dives),
        problems: Number(row.problems ?? 0),
        published: row.published === 1,
      };
    });

    return Response.json({ meets }, { status: 200, headers: ADMIN_HEADERS });
  }

  // 8. POST /admin/api/meets/<slug>/publish
  const publishMatch = pathname.match(/^\/admin\/api\/meets\/([0-9a-f]{64})\/publish$/);
  if (publishMatch) {
    const originErr = verifyMutationOrigin(request);
    if (originErr) return originErr;

    const slug = publishMatch[1];
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const published = (body as Record<string, unknown>).published;
    if (typeof published !== "boolean") {
      return Response.json(
        { error: "published must be a boolean" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const updateRes = await env.DB.prepare("UPDATE meet SET published = ?1 WHERE slug = ?2")
      .bind(published ? 1 : 0, slug)
      .run();

    if ((updateRes.meta?.changes ?? 0) === 0) {
      return Response.json({ error: "Meet not found" }, { status: 404, headers: ADMIN_HEADERS });
    }

    return Response.json(
      { status: published ? "published" : "unpublished", slug },
      { status: 200, headers: ADMIN_HEADERS },
    );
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
