// DiveTen Worker. Runs first for every path: GET /api/health and /api/ingest* sit behind the
// Access bypass app, as do the public /privacy and /support pages; /admin* requires the owner's
// Access token, /api/v1/* is the iOS app's read-only JSON API behind Access, and every other path
// checks Access and serves published results or static assets through handleApp.

import { handleAdmin } from "./admin/index.ts";
import { handleApiV1 } from "./api/v1.ts";
import { handleApp } from "./app/index.ts";
import { handleIngest } from "./ingest.ts";
import { handlePublicPage } from "./public-pages.ts";
export interface Bindings extends Env {
  INGEST_TOKEN?: string;
  ACCESS_ISSUER?: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL?: string;
  ACCESS_ADMIN_MODE?: string;
  ACCESS_ADMIN_AUD?: string;
  LEGACY_APP_SIGNIN?: string;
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

export default {
  async fetch(request, env: Bindings): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/health") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET" } });
      }
      return health(env);
    }

    if (pathname === "/privacy" || pathname === "/support") {
      return handlePublicPage(request, pathname);
    }

    if (pathname.startsWith("/admin")) {
      try {
        return await handleAdmin(request, env);
      } catch {
        console.error("Private admin handler error");
        return Response.json(
          { error: "Internal Server Error" },
          { status: 500, headers: PRIVATE_ERROR_HEADERS },
        );
      }
    }

    if (pathname === "/api/ingest" || pathname.startsWith("/api/ingest/")) {
      try {
        return await handleIngest(request, env);
      } catch {
        console.error("Private ingest handler error");
        return Response.json(
          { error: "Internal Server Error" },
          { status: 500, headers: PRIVATE_ERROR_HEADERS },
        );
      }
    }

    if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
      try {
        return await handleApiV1(request, env);
      } catch {
        console.error("Private API handler error");
        return Response.json(
          { error: "Internal Server Error" },
          { status: 500, headers: PRIVATE_ERROR_HEADERS },
        );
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
    } catch {
      console.error("Private app handler error");
      return Response.json(
        { error: "Internal Server Error" },
        { status: 500, headers: PRIVATE_ERROR_HEADERS },
      );
    }
  },
} satisfies ExportedHandler<Bindings>;
