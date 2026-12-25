// Who is signed in, for the pages and the iOS app's API. `SIGNIN_MODE` picks the sign-in:
// - unset, empty or `access`: Cloudflare Access signs people in (verifyAccessAssertion);
// - `own`: DiveTen's own session, issued after Sign in with Apple or Google (signin/index.ts).
// Any other value, or `own` without a session secret, answers 503: bad configuration fails closed.
// /admin and the ingest API never come through here.

import { jwtVerify, SignJWT } from "jose";
import { ADMIN_HEADERS, type ViewerAuth, verifyAccessAssertion } from "../admin/auth.ts";
import type { Bindings } from "../index.ts";

export const SITE = "https://diveten.com";

export const SESSION_COOKIE = "__Host-diveten-session";
export const SESSION_TTL_S = 30 * 24 * 60 * 60;
const SESSION_AUDIENCE = "diveten-session";
/** The header the iOS app sends its token in (ios/DiveTenKit AccessToken.header). */
const APP_TOKEN_HEADER = "cf-access-token";

export type SignInMode = "access" | "own";

export function signInMode(env: Bindings): SignInMode | null {
  const mode = env.SIGNIN_MODE;
  if (!mode || mode === "access") return "access";
  return mode === "own" ? "own" : null;
}

/** The HMAC key of DiveTen's session and sign-in cookies; null when unset or too short. */
export function sessionKey(env: Bindings): Uint8Array | null {
  const secret = env.SESSION_SECRET;
  return secret && secret.length >= 32 ? new TextEncoder().encode(secret) : null;
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

export function mintSession(key: Uint8Array, subject: string, email?: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(email === undefined ? {} : { email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(SITE)
    .setAudience(SESSION_AUDIENCE)
    .setSubject(subject)
    .setIssuedAt(now)
    .setExpirationTime(now + SESSION_TTL_S)
    .sign(key);
}

export async function verifySession(
  key: Uint8Array,
  token: string,
): Promise<{ email?: string; expiresAt?: number } | null> {
  try {
    const { payload } = await jwtVerify(token, key, {
      issuer: SITE,
      audience: SESSION_AUDIENCE,
      algorithms: ["HS256"],
      requiredClaims: ["exp", "sub"],
    });
    return {
      email: typeof payload.email === "string" ? payload.email : undefined,
      expiresAt: payload.exp,
    };
  } catch {
    return null;
  }
}

export function signInUnconfigured(): Response {
  return Response.json(
    { error: "Sign-in configuration missing" },
    { status: 503, headers: ADMIN_HEADERS },
  );
}

/** The signed-in reader of a page or an API call: the same answer shape in both modes. */
export async function authenticateViewer(request: Request, env: Bindings): Promise<ViewerAuth> {
  const mode = signInMode(env);
  if (mode === "access") return verifyAccessAssertion(request, env);
  const key = sessionKey(env);
  if (mode === null || !key) return { ok: false, response: signInUnconfigured() };

  // The iPhone app sends the header, a browser the cookie.
  const token = request.headers.get(APP_TOKEN_HEADER) ?? readCookie(request, SESSION_COOKIE);
  const session = token ? await verifySession(key, token) : null;
  if (!token || !session) {
    return {
      ok: false,
      response: Response.json(
        { error: "Sign in required" },
        { status: 401, headers: ADMIN_HEADERS },
      ),
    };
  }
  return { ok: true, token, ...session };
}

/**
 * In `own` mode, sends a browser that is not signed in to /signin, and back here afterwards. Null
 * when the refusal should stand: Access mode, a configuration error, or a request that writes.
 * The old host has no sign-in of its own, so it sends to diveten.com.
 */
export function signInRedirect(
  request: Request,
  env: Bindings,
  refusal: Response,
  oldHost: boolean,
): Response | null {
  if (refusal.status !== 401 || signInMode(env) !== "own") return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  const next = encodeURIComponent(`${url.pathname}${url.search}`);
  return new Response(null, {
    status: 302,
    headers: {
      location: `${oldHost ? SITE : ""}/signin?next=${next}`,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}
