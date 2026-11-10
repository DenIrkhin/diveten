import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

export interface TestWorkerOptions {
  ingestToken?: string;
  accessIssuer?: string;
  accessAud?: string;
}

export interface TestWorker {
  mf: Miniflare;
  url: URL;
  db: D1Database;
  raw: R2Bucket;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  dispose: () => Promise<void>;
}

let cachedWorkerCode: string | null = null;

export async function getWorkerBundle(): Promise<string> {
  if (cachedWorkerCode) return cachedWorkerCode;
  const entrypoint = resolve(__dirname, "../../worker/index.ts");
  const build = await Bun.build({
    entrypoints: [entrypoint],
    target: "browser",
    format: "esm",
  });
  if (!build.success) {
    throw new Error(`Failed to bundle Worker with Bun.build: ${build.logs.join("\n")}`);
  }
  cachedWorkerCode = await build.outputs[0].text();
  return cachedWorkerCode;
}

export function resetWorkerBundleCache(): void {
  cachedWorkerCode = null;
}

export async function createTestWorker(options: TestWorkerOptions = {}): Promise<TestWorker> {
  const workerCode = await getWorkerBundle();
  const id = crypto.randomUUID();

  const publicHtmlPath = resolve(__dirname, "../../web/public/index.html");
  let indexHtml = "<h1>DiveTen</h1>";
  try {
    indexHtml = readFileSync(publicHtmlPath, "utf-8");
  } catch {
    // fallback
  }

  const envBindings: Record<string, unknown> = {
    DB: { type: "d1", id: `m2-test-${id}` },
    RAW: { type: "r2", name: `m2-test-raw-${id}` },
    ASSETS: { type: "worker", worker: "assets" },
  };

  if (options.ingestToken !== undefined) {
    envBindings.INGEST_TOKEN = { type: "text", value: options.ingestToken };
  }
  if (options.accessIssuer !== undefined) {
    envBindings.ACCESS_ISSUER = { type: "text", value: options.accessIssuer };
  }
  if (options.accessAud !== undefined) {
    envBindings.ACCESS_AUD = { type: "text", value: options.accessAud };
  }

  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: "worker",
          compatibilityDate: "2026-10-01",
          manifest: {
            mainModule: "index.js",
            modules: {
              "index.js": {
                type: "esm",
                contents: workerCode,
              },
            },
          },
          env: envBindings as Record<string, unknown>,
        },
      },
      {
        config: {
          name: "assets",
          compatibilityDate: "2026-10-01",
          manifest: {
            mainModule: "index.js",
            modules: {
              "index.js": {
                type: "esm",
                contents: `export default {
                  fetch(req) {
                    const url = new URL(req.url);
                    if (url.pathname === "/" || url.pathname === "/index.html") {
                      return new Response(${JSON.stringify(indexHtml)}, {
                        status: 200,
                        headers: { "content-type": "text/html; charset=utf-8" }
                      });
                    }
                    return new Response("Not Found", { status: 404 });
                  }
                };`,
              },
            },
          },
        },
      },
    ],
  });

  const url = await mf.ready;
  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  const raw = (await mf.getR2Bucket("RAW")) as unknown as R2Bucket;

  const migrationSqlPath = resolve(__dirname, "../../db/migrations/0001_booklet_store.sql");
  const migrationSql = readFileSync(migrationSqlPath, "utf-8");
  for (const statement of unstable_splitSqlQuery(migrationSql)) {
    await db.prepare(statement).run();
  }

  const fetchFn = async (path: string, init?: RequestInit): Promise<Response> => {
    const targetUrl = new URL(path, url);
    return mf.dispatchFetch(targetUrl, init);
  };

  return {
    mf,
    url,
    db,
    raw,
    fetch: fetchFn,
    dispose: async () => {
      await mf.dispose();
    },
  };
}
