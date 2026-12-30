// DiveTen Worker. Runs first for every path: GET /api/health and /api/ingest* sit behind the
// Access bypass app, as do the public /privacy and /support pages; on diveten.com only, the Apple
// app site association file and the two public app sign-in paths (/api/v1/app-sign-in/callback and
// /exchange) are public too; /admin* requires the owner's Access token, /api/v1/* is the iOS app's
// read-only JSON API behind Access, and every other path checks Access and serves published
// results or static assets through handleApp. In open mode (open-mode.ts) the app pages and the
// read API also answer without Access.
// Eligible old-host pages redirect to diveten.com, after auth for private pages.
// email() takes the mail Email Routing sends for the test address (test-mail.ts).

import { handleAdmin } from "./admin/index.ts";
import { handleApiV1, OLD_HOST } from "./api/v1.ts";
import { handleApp } from "./app/index.ts";
import { handleIngest } from "./ingest.ts";
import { redirectOldHostPage } from "./old-host-redirect.ts";
import { isOpen } from "./open-mode.ts";
import { handlePublicPage } from "./public-pages.ts";
import { routePattern } from "./route-pattern.ts";
import { receiveTestMail } from "./test-mail.ts";
export interface Bindings extends Env {
  INGEST_TOKEN?: string;
  ACCESS_ISSUER?: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL?: string;
  ACCESS_ADMIN_MODE?: string;
  ACCESS_ADMIN_AUD?: string;
  ACCESS_MLDSA_ALG?: string;
  LEGACY_APP_SIGNIN?: string;
  /** "on" opens every province to everyone; otherwise only the owner reads them (province.ts). */
  PROVINCES_PUBLIC?: string;
  /** "on" lets the site and the read API answer without a sign-in (open-mode.ts). */
  OPEN_ACCESS?: string;
}

type Part = "d1" | "r2";
type Probe<T> = { ok: true; value: T } | { ok: false };

async function probe<T>(part: Part, run: () => Promise<T>): Promise<Probe<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    console.error(`health: ${part} failed`, error);
    return { ok: false };
  }
}

async function health(env: Bindings): Promise<Response> {
  const [d1, r2] = await Promise.all([
    probe("d1", async () => {
      const row = await env.DB.prepare("SELECT 1 AS one").first<{ one: number }>();
      const one = row?.one;
      if (one !== 1) throw new Error(`SELECT 1 returned ${JSON.stringify(row)}`);
      return one;
    }),
    // A read of a key that never exists: an R2 Class B operation, the cheapest kind.
    probe("r2", () => env.RAW.head("health-check")),
  ]);
  const failed: Part[] = [];
  if (!d1.ok) failed.push("d1");
  if (!r2.ok) failed.push("r2");
  const body = {
    ok: failed.length === 0,
    ...(failed.length > 0 ? { failed } : {}),
    d1: d1.ok ? { ok: true, select1: d1.value } : { ok: false },
    r2: { ok: r2.ok },
  };
  return Response.json(body, {
    status: failed.length === 0 ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
const PRIVATE_ERROR_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
};

// The log gets the error's name and the route pattern only: a message or a path can carry search
// words, ids or other data of the request. D1's messages about its own limits are the exception.
function handlerError(handler: string, error: unknown, pathname: string): Response {
  const name = error instanceof Error ? error.name : typeof error;
  // Those (limits and resets) name no data, and tell which limit was hit.
  const limit =
    error instanceof Error && error.message.startsWith("D1_ERROR: D1 DB")
      ? ` (${error.message})`
      : "";
  console.error(`Private ${handler} handler error: ${name} on ${routePattern(pathname)}${limit}`);
  return Response.json(
    { error: "Internal Server Error" },
    { status: 500, headers: PRIVATE_ERROR_HEADERS },
  );
}

// Apple fetches this file without a login. The file has no extension, so the asset service's
// content type is not trusted: the Worker sets application/json itself. diveten.i-den.click
// answers 404, as for the other app sign-in paths.
async function appleAppSiteAssociation(request: Request, env: Bindings): Promise<Response> {
  const notFound = () =>
    new Response(request.method === "HEAD" ? null : JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: PRIVATE_ERROR_HEADERS,
    });
  if (new URL(request.url).hostname === OLD_HOST) return notFound();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 200) return notFound();
  return new Response(request.method === "HEAD" ? null : asset.body, {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}

export default {
  async fetch(request, env: Bindings): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/api/health") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET" } });
      }
      return health(env);
    }

    if (pathname === "/.well-known/apple-app-site-association") {
      return appleAppSiteAssociation(request, env);
    }

    if (pathname === "/privacy" || pathname === "/support") {
      return (
        redirectOldHostPage(request, url) ??
        handlePublicPage(request, pathname, isOpen(request, env))
      );
    }

    if (pathname.startsWith("/admin")) {
      try {
        return await handleAdmin(request, env);
      } catch (error) {
        return handlerError("admin", error, pathname);
      }
    }

    if (pathname === "/api/ingest" || pathname.startsWith("/api/ingest/")) {
      try {
        return await handleIngest(request, env);
      } catch (error) {
        return handlerError("ingest", error, pathname);
      }
    }

    if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
      try {
        return await handleApiV1(request, env);
      } catch (error) {
        return handlerError("API", error, pathname);
      }
    }

    if (pathname.startsWith("/api/")) {
      return Response.json(
        { error: "Not Found" },
        {
          status: 404,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
            "x-robots-tag": "noindex",
          },
        },
      );
    }

    try {
      return await handleApp(request, env);
    } catch (error) {
      return handlerError("app", error, pathname);
    }
  },

  async email(message, env: Bindings): Promise<void> {
    await receiveTestMail(message, env.DB);
  },
} satisfies ExportedHandler<Bindings>;
