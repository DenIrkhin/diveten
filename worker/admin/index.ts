import { normalizeName } from "../../src/match/names.ts";
import type { Bindings } from "../index.ts";
import { ADMIN_HEADERS, verifyAdminAuth, verifyMutationOrigin } from "./auth.ts";
import { renderAdminPage } from "./page.ts";

export async function handleAdmin(request: Request, env: Bindings): Promise<Response> {
  const auth = await verifyAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const pathname = url.pathname;

  // Static admin shell
  if (pathname === "/admin" || pathname === "/admin/") {
    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET", ...ADMIN_HEADERS },
      });
    }
    return renderAdminPage();
  }

  // 1. GET /admin/api/state
  if (pathname === "/admin/api/state") {
    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET", ...ADMIN_HEADERS },
      });
    }

    // Counts
    const countsRes = await env.DB.prepare(
      "SELECT status, count(*) AS count FROM merge_candidate GROUP BY status",
    ).all<{ status: string; count: number }>();

    const counts = { open: 0, merged: 0, rejected: 0 };
    for (const row of countsRes.results ?? []) {
      if (row.status === "open") counts.open = row.count;
      if (row.status === "merged") counts.merged = row.count;
      if (row.status === "rejected") counts.rejected = row.count;
    }

    // Open candidates
    const openCandidates = await env.DB.prepare(
      `SELECT
         c.id AS candidateId,
         c.score,
         da.id AS aliasA_id,
         da.raw_name AS aliasA_name,
         da.diver_id AS aliasA_diverId,
         da.normalized AS aliasA_normalized,
         d_a.sex AS diverA_sex,
         db.id AS aliasB_id,
         db.raw_name AS aliasB_name,
         db.diver_id AS aliasB_diverId,
         db.normalized AS aliasB_normalized,
         d_b.sex AS diverB_sex
       FROM merge_candidate c
       JOIN diver_alias da ON da.id = c.alias_a
       JOIN diver d_a ON d_a.id = da.diver_id
       JOIN diver_alias db ON db.id = c.alias_b
       JOIN diver d_b ON d_b.id = db.diver_id
       WHERE c.status = 'open'
       ORDER BY c.score DESC, c.id`,
    ).all<{
      candidateId: string;
      score: number;
      aliasA_id: string;
      aliasA_name: string;
      aliasA_diverId: string;
      aliasA_normalized: string;
      diverA_sex: string;
      aliasB_id: string;
      aliasB_name: string;
      aliasB_diverId: string;
      aliasB_normalized: string;
      diverB_sex: string;
    }>();

    // Clubs for aliases
    const clubMap = new Map<string, string[]>();
    const aliasClubs = await env.DB.prepare(
      `SELECT DISTINCT ed.alias_id, c.name AS club_name
       FROM entry_diver ed
       JOIN entry e ON e.id = ed.entry_id
       JOIN club c ON c.id = e.club_id
       WHERE c.name IS NOT NULL`,
    ).all<{ alias_id: string; club_name: string }>();

    for (const row of aliasClubs.results ?? []) {
      const list = clubMap.get(row.alias_id) ?? [];
      list.push(row.club_name);
      clubMap.set(row.alias_id, list);
    }

    const candidates = (openCandidates.results ?? []).map((row) => ({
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
    const clubsList = await env.DB.prepare("SELECT id, code, name FROM club ORDER BY name").all<{
      id: string;
      code: string;
      name: string;
    }>();

    const aliasesList = await env.DB.prepare(
      "SELECT club_id, raw_code, normalized FROM club_alias ORDER BY normalized",
    ).all<{ club_id: string; raw_code: string; normalized: string }>();

    const aliasesByClub = new Map<string, Array<{ raw_code: string; normalized: string }>>();
    for (const a of aliasesList.results ?? []) {
      const list = aliasesByClub.get(a.club_id) ?? [];
      list.push({ raw_code: a.raw_code, normalized: a.normalized });
      aliasesByClub.set(a.club_id, list);
    }

    const clubs = (clubsList.results ?? []).map((c) => ({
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
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET", ...ADMIN_HEADERS },
      });
    }

    const q = url.searchParams.get("q")?.trim() || "";
    if (!q) {
      return Response.json({ divers: [], hasMore: false }, { status: 200, headers: ADMIN_HEADERS });
    }

    const normQ = normalizeName(q);
    const likePattern = `%${normQ}%`;

    const res = await env.DB.prepare(
      `SELECT DISTINCT d.id, d.display_name, d.sex, d.hidden
       FROM diver d
       JOIN diver_alias da ON da.diver_id = d.id
       WHERE d.id = ? OR da.normalized LIKE ? OR d.display_name LIKE ?
       ORDER BY d.display_name
       LIMIT 51`,
    )
      .bind(q, likePattern, `%${q}%`)
      .all<{ id: string; display_name: string; sex: string; hidden: number }>();

    const rows = res.results ?? [];
    const hasMore = rows.length > 50;
    const items = rows.slice(0, 50).map((r) => ({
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
    const candidate = await env.DB.prepare(
      "SELECT id, status, resolution_key FROM merge_candidate WHERE id = ?",
    )
      .bind(candidateId)
      .first<{ id: string; status: string; resolution_key: string | null }>();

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
    const updateRes = await env.DB.prepare(
      `UPDATE merge_candidate
       SET status = 'rejected', resolution_key = ?
       WHERE id = ? AND status = 'open'`,
    )
      .bind(resKey, candidateId)
      .run();

    if ((updateRes.meta.changes ?? 0) > 0) {
      return Response.json({ status: "rejected" }, { status: 200, headers: ADMIN_HEADERS });
    }

    // Re-check in case of concurrent update
    const recheck = await env.DB.prepare("SELECT status FROM merge_candidate WHERE id = ?")
      .bind(candidateId)
      .first<{ status: string }>();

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
    let body: { keepDiverId?: string };
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const keepDiverId = body.keepDiverId;
    if (!keepDiverId || typeof keepDiverId !== "string") {
      return Response.json(
        { error: "Missing keepDiverId parameter" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    const candidate = await env.DB.prepare(
      `SELECT
         c.id, c.status, c.resolution_key,
         da.diver_id AS diverA,
         db.diver_id AS diverB
       FROM merge_candidate c
       JOIN diver_alias da ON da.id = c.alias_a
       JOIN diver_alias db ON db.id = c.alias_b
       WHERE c.id = ?`,
    )
      .bind(candidateId)
      .first<{
        id: string;
        status: string;
        resolution_key: string | null;
        diverA: string;
        diverB: string;
      }>();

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

    // Idempotent retry: already merged and aliases point to same diver
    if (candidate.status === "merged") {
      if (candidate.diverA === candidate.diverB) {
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
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    // Refuse with 409 if the two divers already occupy the same synchro entry
    const synchroConflict = await env.DB.prepare(
      `SELECT 1
       FROM entry_diver ed1
       JOIN entry_diver ed2 ON ed1.entry_id = ed2.entry_id AND ed1.position != ed2.position
       WHERE ed1.diver_id = ? AND ed2.diver_id = ?
       LIMIT 1`,
    )
      .bind(diverA, diverB)
      .first();

    if (synchroConflict) {
      return Response.json(
        { error: "Divers share a synchro entry; cannot merge without dropping participant" },
        { status: 409, headers: ADMIN_HEADERS },
      );
    }

    const discardDiverId = diverA === keepDiverId ? diverB : diverA;
    const resKey = crypto.randomUUID();

    const statements: D1PreparedStatement[] = [
      // 1. Claim candidate
      env.DB.prepare(
        `UPDATE merge_candidate
         SET status = 'merged', resolution_key = ?
         WHERE id = ? AND status = 'open'
           AND (SELECT diver_id FROM diver_alias WHERE id = alias_a) = ?
           AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ?`,
      ).bind(resKey, candidateId, diverA, diverB),

      // 2. Auto-close other open candidates that point between aliases of keepDiverId and discardDiverId
      env.DB.prepare(
        `UPDATE merge_candidate
         SET status = 'merged', resolution_key = ?
         WHERE status = 'open'
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ?) = ?
           AND (
             ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ? AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ?)
             OR ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ? AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ?)
           )`,
      ).bind(resKey, candidateId, resKey, keepDiverId, discardDiverId, discardDiverId, keepDiverId),

      // 3. Move aliases from discard to keep
      env.DB.prepare(
        `UPDATE diver_alias
         SET diver_id = ?
         WHERE diver_id = ?
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ?) = ?`,
      ).bind(keepDiverId, discardDiverId, candidateId, resKey),

      // 4. Move entry_diver links from discard to keep
      env.DB.prepare(
        `UPDATE entry_diver
         SET diver_id = ?
         WHERE diver_id = ?
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ?) = ?`,
      ).bind(keepDiverId, discardDiverId, candidateId, resKey),

      // 5. Update keep diver: OR hidden flags and combine sex conservatively
      env.DB.prepare(
        `UPDATE diver
         SET
           hidden = CASE WHEN (SELECT count(*) FROM diver WHERE id IN (?, ?) AND hidden = 1) > 0 THEN 1 ELSE 0 END,
           sex = CASE
             WHEN (SELECT count(DISTINCT sex) FROM diver WHERE id IN (?, ?) AND sex IN ('F', 'M')) > 1 THEN 'X'
             WHEN (SELECT count(*) FROM diver WHERE id IN (?, ?) AND sex = 'X') > 0 THEN 'X'
             ELSE (SELECT sex FROM diver WHERE id = ?)
           END
         WHERE id = ?
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ?) = ?`,
      ).bind(
        keepDiverId,
        discardDiverId,
        keepDiverId,
        discardDiverId,
        keepDiverId,
        discardDiverId,
        keepDiverId,
        keepDiverId,
        candidateId,
        resKey,
      ),

      // 6. Delete discard diver identity
      env.DB.prepare(
        `DELETE FROM diver
         WHERE id = ?
           AND (SELECT resolution_key FROM merge_candidate WHERE id = ?) = ?`,
      ).bind(discardDiverId, candidateId, resKey),
    ];

    try {
      await env.DB.batch(statements);
    } catch (err) {
      console.error("Batch merge failed:", err);
      return Response.json(
        { error: "Conflict resolving merge" },
        { status: 409, headers: ADMIN_HEADERS },
      );
    }

    // Verify claim succeeded
    const updated = await env.DB.prepare(
      "SELECT status, resolution_key FROM merge_candidate WHERE id = ?",
    )
      .bind(candidateId)
      .first<{ status: string; resolution_key: string | null }>();

    if (updated?.resolution_key === resKey || updated?.status === "merged") {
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

    let body: { fromClubId?: string; toClubId?: string };
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: ADMIN_HEADERS });
    }

    const { fromClubId, toClubId } = body;
    if (!fromClubId || !toClubId || fromClubId === toClubId) {
      return Response.json(
        { error: "fromClubId and toClubId must be distinct non-empty ids" },
        { status: 400, headers: ADMIN_HEADERS },
      );
    }

    // Verify both clubs exist
    const [cFrom, cTo] = await Promise.all([
      env.DB.prepare("SELECT id FROM club WHERE id = ?").bind(fromClubId).first(),
      env.DB.prepare("SELECT id FROM club WHERE id = ?").bind(toClubId).first(),
    ]);

    if (!cFrom || !cTo) {
      return Response.json(
        { error: "One or both clubs do not exist" },
        { status: 404, headers: ADMIN_HEADERS },
      );
    }

    const statements = [
      env.DB.prepare("UPDATE club_alias SET club_id = ? WHERE club_id = ?").bind(
        toClubId,
        fromClubId,
      ),
      env.DB.prepare("UPDATE entry SET club_id = ? WHERE club_id = ?").bind(toClubId, fromClubId),
      env.DB.prepare("DELETE FROM club WHERE id = ?").bind(fromClubId),
    ];

    try {
      await env.DB.batch(statements);
      return Response.json(
        { status: "merged", fromClubId, toClubId },
        { status: 200, headers: ADMIN_HEADERS },
      );
    } catch (err) {
      console.error("Failed to merge clubs:", err);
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
    const diver = await env.DB.prepare("SELECT id FROM diver WHERE id = ?")
      .bind(diverId)
      .first<{ id: string }>();

    if (!diver) {
      return Response.json({ error: "Diver not found" }, { status: 404, headers: ADMIN_HEADERS });
    }

    await env.DB.prepare("UPDATE diver SET hidden = 1 WHERE id = ?").bind(diverId).run();
    return Response.json(
      { status: "hidden", id: diverId },
      { status: 200, headers: ADMIN_HEADERS },
    );
  }

  // Other /admin* paths (e.g. static assets /admin.js, /admin.css) go to ASSETS after JWT verification
  return env.ASSETS.fetch(request);
}
