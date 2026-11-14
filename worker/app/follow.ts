const FOLLOW_COOKIE = "diveten-follow";
export const FOLLOW_LIMIT = 30;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A diver id from a query value, lower-cased; null when it is not a UUID. */
export function parseDiverId(value: string | null): string | null {
  if (value === null || !UUID_RE.test(value)) return null;
  return value.toLowerCase();
}

/** Followed ids from the cookie, newest first: UUIDs only (lower-cased), no repeats, at most 30. */
export function readFollowedIds(request: Request): string[] {
  const match = (request.headers.get("cookie") ?? "").match(/(?:^|;\s*)diveten-follow=([^;]*)/);
  if (!match) return [];
  const ids: string[] = [];
  for (const part of match[1].split(".")) {
    const id = parseDiverId(part);
    if (id !== null && !ids.includes(id)) ids.push(id);
    if (ids.length === FOLLOW_LIMIT) break;
  }
  return ids;
}

/** Maps each id through `merges` to the diver that was kept; no repeats (first wins), at most 30. */
export function applyMerges(ids: string[], merges: Map<string, string>): string[] {
  const mapped: string[] = [];
  for (const id of ids) {
    const next = merges.get(id) ?? id;
    if (!mapped.includes(next)) mapped.push(next);
    if (mapped.length === FOLLOW_LIMIT) break;
  }
  return mapped;
}

/** Set-Cookie for `ids` joined with "."; an empty list deletes the cookie (Max-Age=0). */
export function followCookie(ids: string[], secure: boolean): string {
  const maxAge = ids.length === 0 ? 0 : 31536000;
  return `${FOLLOW_COOKIE}=${ids.join(".")}; Path=/; Max-Age=${maxAge}; SameSite=Lax; HttpOnly${secure ? "; Secure" : ""}`;
}
