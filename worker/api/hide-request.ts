// POST /api/v1/athletes/{id}/hide-request (api/v1/README.md, Hide requests): a signed-in person
// asks DiveTen to hide a diver's profile. The request hides nothing. It is stored once per person
// and diver (db/migrations/0019_hide_request.sql) and waits on /admin/divers for a person.

import { ADMIN_HEADERS } from "../admin/auth.ts";
import { getVisibleDiver, listDiverMerges } from "../app/data.ts";
import { parseDiverId } from "../app/follow.ts";

const MAX_BODY = 256;

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: ADMIN_HEADERS });
}

/** The body's `removeSignIn`, or null when the body is not exactly `{"removeSignIn": boolean}`. */
async function readRemoveSignIn(request: Request): Promise<boolean | null> {
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") return null;
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Object.keys(body).length !== 1) return null;
  if (!("removeSignIn" in body)) return null;
  return typeof body.removeSignIn === "boolean" ? body.removeSignIn : null;
}

export async function handleHideRequest(
  request: Request,
  db: D1Database,
  askedId: string,
  email: string | undefined,
): Promise<Response> {
  // A token with no email names no person to answer.
  const requester = email?.trim().toLowerCase();
  if (!requester) return json({ error: "forbidden" }, 403);
  // A JSON content type also keeps another site's page from sending this with the visitor's cookie:
  // the browser asks first (CORS preflight), and the Worker answers no preflight.
  const removeSignIn = await readRemoveSignIn(request);
  if (removeSignIn === null) return json({ error: "invalid_request" }, 400);

  // The diver must be on the site: a hidden one is already off it, and a merged id is the kept one.
  const id = parseDiverId(askedId);
  const diverId = id === null ? null : ((await listDiverMerges(db, [id])).get(id) ?? id);
  if (diverId === null || !(await getVisibleDiver(db, diverId))) {
    return json({ error: "not_found" }, 404);
  }

  // Asking again writes nothing, except to add the sign-in removal to a request made without it,
  // which opens that request again.
  const result = await db
    .prepare(
      `INSERT INTO hide_request (requester, diver_id, remove_sign_in, created_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (requester, diver_id) DO UPDATE SET remove_sign_in = 1, closed_at = NULL
         WHERE excluded.remove_sign_in = 1 AND hide_request.remove_sign_in = 0`,
    )
    .bind(requester, diverId, removeSignIn ? 1 : 0, new Date().toISOString())
    .run();
  return result.meta.changes > 0
    ? json({ status: "received" }, 201)
    : json({ status: "already" }, 200);
}
