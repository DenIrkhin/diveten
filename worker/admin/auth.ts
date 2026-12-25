import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { Bindings } from "../index.ts";

export const ADMIN_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
};

// Cloudflare Access signs with RS256. `ACCESS_MLDSA_ALG` names the one ML-DSA algorithm accepted
// next to it, for the day Access issues it; the key still comes from Access's JWKS. Unset or any
// other value accepts RS256 only.
const MLDSA_ALGORITHMS = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"];

function accessAlgorithms(env: Bindings): string[] {
  const mldsa = env.ACCESS_MLDSA_ALG;
  return mldsa && MLDSA_ALGORITHMS.includes(mldsa) ? ["RS256", mldsa] : ["RS256"];
}

// Cache remote JWKS per issuer URL
const jwksCache = new Map<string, JWTVerifyGetKey>();

export function getRemoteJWKSet(issuer: string): JWTVerifyGetKey {
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    const certsUrl = new URL("/cdn-cgi/access/certs", issuer);
    jwks = createRemoteJWKSet(certsUrl);
    jwksCache.set(issuer, jwks);
  }
  return jwks;
}

export function clearRemoteJWKSetCache(): void {
  jwksCache.clear();
}

/** A signed-in caller with the token that proves it, or the refusal to send. */
export type ViewerAuth =
  | { ok: true; email?: string; token: string; expiresAt?: number }
  | { ok: false; response: Response };

export async function verifyAccessAssertion(
  request: Request,
  env: Bindings,
  audienceOverride?: string,
): Promise<ViewerAuth> {
  const issuer = env.ACCESS_ISSUER;
  const audience = audienceOverride ?? env.ACCESS_AUD;

  if (!issuer || !audience) {
    return {
      ok: false,
      response: Response.json(
        { error: "Access authentication configuration missing" },
        { status: 503, headers: ADMIN_HEADERS },
      ),
    };
  }

  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) {
    return {
      ok: false,
      response: Response.json(
        { error: "Missing Cf-Access-Jwt-Assertion header" },
        { status: 401, headers: ADMIN_HEADERS },
      ),
    };
  }

  try {
    const jwks = getRemoteJWKSet(issuer);
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience,
      algorithms: accessAlgorithms(env),
      requiredClaims: ["exp", "iat", "sub"],
    });

    const email = typeof payload.email === "string" ? payload.email : undefined;
    const expiresAt = typeof payload.exp === "number" ? payload.exp : undefined;
    return { ok: true, email, token, expiresAt };
  } catch (err: unknown) {
    const isServiceError =
      err instanceof TypeError ||
      (err instanceof Error &&
        (err.name === "JWKSTimeout" ||
          err.message.includes("Network connection lost") ||
          err.message.includes("JSON Web Key Set HTTP response") ||
          err.message.includes("fetch") ||
          err.message.includes("ECONNREFUSED") ||
          err.message.includes("Failed to fetch")));

    if (isServiceError) {
      return {
        ok: false,
        response: Response.json(
          { error: "Authentication service unavailable" },
          { status: 503, headers: ADMIN_HEADERS },
        ),
      };
    }

    return {
      ok: false,
      response: Response.json(
        { error: "Invalid Cloudflare Access assertion" },
        { status: 401, headers: ADMIN_HEADERS },
      ),
    };
  }
}

// Admin audience. `ACCESS_ADMIN_MODE=shared` verifies the site audience (ACCESS_AUD) as before;
// `separate` requires ACCESS_ADMIN_AUD, a distinct audience, as the only audience. A missing or
// unknown mode, or in separate mode a missing or site-equal admin audience, answers 503: bad
// configuration fails closed and never falls back to the site token. The owner email check follows.
export async function verifyAdminAuth(
  request: Request,
  env: Bindings,
): Promise<{ ok: true; email?: string } | { ok: false; response: Response }> {
  const configMissing = {
    ok: false as const,
    response: Response.json(
      { error: "Access authentication configuration missing" },
      { status: 503, headers: ADMIN_HEADERS },
    ),
  };
  const mode = env.ACCESS_ADMIN_MODE;
  if (mode !== "shared" && mode !== "separate") return configMissing;
  let audienceOverride: string | undefined;
  if (mode === "separate") {
    const adminAud = env.ACCESS_ADMIN_AUD;
    if (!adminAud || adminAud === env.ACCESS_AUD) return configMissing;
    audienceOverride = adminAud;
  }
  const auth = await verifyAccessAssertion(request, env, audienceOverride);
  if (!auth.ok) return auth;

  const owner = env.OWNER_EMAIL?.trim().toLowerCase();
  if (!owner) {
    return {
      ok: false,
      response: Response.json(
        { error: "Access authentication configuration missing" },
        { status: 503, headers: ADMIN_HEADERS },
      ),
    };
  }

  if (auth.email?.trim().toLowerCase() !== owner) {
    return {
      ok: false,
      response: Response.json({ error: "Forbidden" }, { status: 403, headers: ADMIN_HEADERS }),
    };
  }

  return auth;
}

export function verifyMutationOrigin(request: Request): Response | null {
  if (request.method !== "POST") {
    return Response.json(
      { error: "Method Not Allowed" },
      { status: 405, headers: { allow: "POST", ...ADMIN_HEADERS } },
    );
  }

  const contentType = request.headers.get("content-type");
  const mediaType = contentType ? contentType.split(";")[0].trim().toLowerCase() : "";
  if (mediaType !== "application/json") {
    return Response.json(
      { error: "Unsupported Media Type: expected application/json" },
      { status: 415, headers: ADMIN_HEADERS },
    );
  }

  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(request.url).origin;
  if (!origin || origin !== expectedOrigin) {
    return Response.json(
      { error: "Forbidden: cross-origin mutations not allowed" },
      { status: 403, headers: ADMIN_HEADERS },
    );
  }

  return null;
}

/** True when the browser says this request was started from another site. A request with no
 * `Sec-Fetch-Site` header (curl, browsers before 2023) counts as DiveTen's own, as does one
 * the browser itself started (`none`: a typed URL, a bookmark). */
export function fromOtherSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}
