// The two requests a signed-in person sends from the app (api/v1/README.md, Requests): to hide a
// diver's profile and to delete their own sign-in. Neither does anything by itself: each is stored
// once per person (db/migrations/0019_hide_request.sql) and waits on /admin/divers for a person.

import { ADMIN_HEADERS } from "../admin/auth.ts";
import { getVisibleDiver, listDiverMerges } from "../app/data.ts";
import { parseDiverId } from "../app/follow.ts";

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: ADMIN_HEADERS });
}

/** The person to answer (the token's email, lower case), or the refusal. */
function requesterOf(request: Request, email: string | undefined): string | Response {
  const requester = email?.trim().toLowerCase();
  // A token with no email names no person to answer.
  if (!requester) return json({ error: "forbidden" }, 403);
  // A JSON content type keeps another site's page from sending this with the visitor's cookie: the
  // browser asks first (CORS preflight), and the Worker answers no preflight.
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") return json({ error: "invalid_request" }, 400);
  return requester;
}

function stored(result: D1Result): Response {
  return result.meta.changes > 0
    ? json({ status: "received" }, 201)
    : json({ status: "already" }, 200);
}

export async function handleHideRequest(
  request: Request,
  db: D1Database,
  askedId: string,
  email: string | undefined,
): Promise<Response> {
  const requester = requesterOf(request, email);
  if (requester instanceof Response) return requester;

  // The diver must be on the site: a hidden one is already off it, and a merged id is the kept one.
  const id = parseDiverId(askedId);
  const diverId = id === null ? null : ((await listDiverMerges(db, [id])).get(id) ?? id);
  if (diverId === null || !(await getVisibleDiver(db, diverId))) {
    return json({ error: "not_found" }, 404);
  }

  return stored(
    await db
      .prepare(
        `INSERT INTO hide_request (requester, diver_id, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (requester, diver_id) DO NOTHING`,
      )
      .bind(requester, diverId, new Date().toISOString())
      .run(),
  );
}

export async function handleSignInRemoval(
  request: Request,
  db: D1Database,
  email: string | undefined,
): Promise<Response> {
  const requester = requesterOf(request, email);
  if (requester instanceof Response) return requester;

  return stored(
    await db
      .prepare(
        `INSERT INTO sign_in_removal (requester, created_at) VALUES (?1, ?2)
         ON CONFLICT (requester) DO NOTHING`,
      )
      .bind(requester, new Date().toISOString())
      .run(),
  );
}
