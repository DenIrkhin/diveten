import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { exportJWK, generateKeyPair, type KeyLike, SignJWT } from "jose";
import { Miniflare, Response as OutboundResponse } from "miniflare";
import { unstable_readConfig, unstable_splitSqlQuery } from "wrangler";
import { clearRemoteJWKSetCache } from "../../worker/admin/auth.ts";

export interface TestWorkerOptions {
  ingestToken?: string;
  accessIssuer?: string;
  accessAud?: string;
  ownerEmail?: string;
  /** Last migration file to apply (e.g. `0004_visitor_team_handstand.sql`); every one when unset. */
  migrationsThrough?: string;
  /** Admin audience mode; `shared` when unset, binding omitted when `null` (set with `accessAud`). */
  accessAdminMode?: string | null;
  accessAdminAud?: string;
  /** ML-DSA algorithm accepted next to RS256; binding omitted when unset. */
  accessMldsaAlg?: string;
  /** Legacy app sign-in flag; `on` when unset, binding omitted when `null` (set with `accessAud`). */
  legacyAppSignin?: string | null;
  /** DiveTen's own sign-in; each binding is omitted when unset. */
  signinMode?: string;
  sessionSecret?: string;
  appleClientId?: string;
  googleClientId?: string;
  /** Answers the Worker's outgoing requests (the providers' public keys), as JSON; undefined is 404. */
  outbound?: (url: string) => unknown;
}

const MIGRATIONS_DIR = resolve(__dirname, "../../db/migrations");
// The test Worker runs with the flags production deploys with.
const { compatibility_flags: COMPATIBILITY_FLAGS } = unstable_readConfig({
  config: resolve(__dirname, "../../wrangler.jsonc"),
});

/** Applies one file of `db/migrations/` statement by statement, as the test worker does. */
export async function applyMigration(db: D1Database, file: string): Promise<void> {
  const migrationSql = readFileSync(resolve(MIGRATIONS_DIR, file), "utf-8");
  for (const statement of unstable_splitSqlQuery(migrationSql)) {
    await db.prepare(statement).run();
  }
}

export interface TestWorker {
  mf: Miniflare;
  url: URL;
  db: D1Database;
  raw: R2Bucket;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  dispose: () => Promise<void>;
}

export interface TestJwtIssuer {
  issuer: string;
  audience: string;
  privateKey: KeyLike;
  signToken: (options?: {
    sub?: string;
    email?: string;
    exp?: string | number;
    aud?: string;
    iss?: string;
  }) => Promise<string>;
  close: () => void;
}

export async function createTestJwtIssuer(audience = "test-aud"): Promise<TestJwtIssuer> {
  clearRemoteJWKSetCache();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "test-key-id";
  jwk.alg = "RS256";

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/cdn-cgi/access/certs") {
        return Response.json({ keys: [jwk] });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const issuer = `http://127.0.0.1:${server.port}`;

  const signToken = async (
    opts: { sub?: string; email?: string; exp?: string | number; aud?: string; iss?: string } = {},
  ) => {
    const builder = new SignJWT({
      sub: opts.sub ?? "test-user-id",
      email: opts.email ?? "owner@example.com",
    })
      .setProtectedHeader({ alg: "RS256", kid: "test-key-id" })
      .setIssuer(opts.iss ?? issuer)
      .setAudience(opts.aud ?? audience)
      .setIssuedAt();

    if (opts.exp !== undefined) {
      if (typeof opts.exp === "number") builder.setExpirationTime(opts.exp);
      else builder.setExpirationTime(opts.exp);
    } else {
      builder.setExpirationTime("1h");
    }

    return builder.sign(privateKey);
  };

  return {
    issuer,
    audience,
    privateKey,
    signToken,
    close: () => {
      server.stop();
    },
  };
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

  const appCssPath = resolve(__dirname, "../../web/public/app.css");
  const adminJsPath = resolve(__dirname, "../../web/public/admin/admin.js");
  const adminCssPath = resolve(__dirname, "../../web/public/admin/admin.css");
  const faviconSvgPath = resolve(__dirname, "../../web/public/favicon.svg");
  const faviconPngPath = resolve(__dirname, "../../web/public/favicon.png");
  const appleTouchIconPath = resolve(__dirname, "../../web/public/apple-touch-icon.png");

  let appCss = "";
  let adminJs = "";
  let adminCss = "";
  try {
    appCss = readFileSync(appCssPath, "utf-8");
  } catch {}
  try {
    adminJs = readFileSync(adminJsPath, "utf-8");
  } catch {}
  try {
    adminCss = readFileSync(adminCssPath, "utf-8");
  } catch {}
  // The file has no extension: the mock serves it as bytes so the tests prove the Worker forces
  // application/json.
  let appSiteAssociation = "";
  try {
    appSiteAssociation = readFileSync(
      resolve(__dirname, "../../web/public/.well-known/apple-app-site-association"),
      "utf-8",
    );
  } catch {}
  const faviconSvg = readFileSync(faviconSvgPath, "utf-8");
  const faviconPngB64 = readFileSync(faviconPngPath).toString("base64");
  const appleTouchIconB64 = readFileSync(appleTouchIconPath).toString("base64");
  // The Worker sets the content type of these files itself; the mock serves them as bytes so the
  // tests prove the Worker's map rather than the mock.
  const publicDir = resolve(__dirname, "../../web/public");
  const appTextFiles: Record<string, string> = {};
  for (const name of ["app.js", "sw.js", "manifest.webmanifest", "offline.html"]) {
    // The assets service redirects `/offline.html` to `/offline` and serves the page there.
    const path = name === "offline.html" ? "/offline" : `/${name}`;
    appTextFiles[path] = readFileSync(resolve(publicDir, name), "utf-8");
  }
  const appPngFilesB64: Record<string, string> = {};
  for (const name of ["icon-192.png", "icon-512.png", "icon-maskable-512.png"]) {
    appPngFilesB64[`/${name}`] = readFileSync(resolve(publicDir, name)).toString("base64");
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
    if (options.accessAdminMode !== null) {
      envBindings.ACCESS_ADMIN_MODE = { type: "text", value: options.accessAdminMode ?? "shared" };
    }
    if (options.legacyAppSignin !== null) {
      envBindings.LEGACY_APP_SIGNIN = { type: "text", value: options.legacyAppSignin ?? "on" };
    }
    if (options.accessAdminAud !== undefined) {
      envBindings.ACCESS_ADMIN_AUD = { type: "text", value: options.accessAdminAud };
    }
  }
  if (options.ownerEmail !== undefined) {
    envBindings.OWNER_EMAIL = { type: "text", value: options.ownerEmail };
  }
  if (options.accessMldsaAlg !== undefined) {
    envBindings.ACCESS_MLDSA_ALG = { type: "text", value: options.accessMldsaAlg };
  }

  for (const [binding, value] of Object.entries({
    SIGNIN_MODE: options.signinMode,
    SESSION_SECRET: options.sessionSecret,
    APPLE_CLIENT_ID: options.appleClientId,
    GOOGLE_CLIENT_ID: options.googleClientId,
  })) {
    if (value !== undefined) envBindings[binding] = { type: "text", value };
  }

  const { outbound } = options;
  const mf = new Miniflare({
    // Serves /cdn-cgi/local/email, which runs the Worker's email() handler.
    unsafeTriggerHandlers: true,
    workers: [
      {
        config: {
          name: "worker",
          compatibilityDate: "2026-10-01",
          compatibilityFlags: COMPATIBILITY_FLAGS,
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
        ...(outbound && {
          dev: {
            outboundService: {
              type: "fetcher" as const,
              handler: (request: { url: string }) => {
                const body = outbound(request.url);
                return body === undefined
                  ? new OutboundResponse(null, { status: 404 })
                  : OutboundResponse.json(body);
              },
            },
          },
        }),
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
                contents: `function decodeB64(b64) {
                  const bin = atob(b64);
                  const bytes = new Uint8Array(bin.length);
                  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                  return bytes;
                }
                const FAVICON_PNG = decodeB64(${JSON.stringify(faviconPngB64)});
                const APPLE_TOUCH_ICON = decodeB64(${JSON.stringify(appleTouchIconB64)});
                const APP_TEXT_FILES = ${JSON.stringify(appTextFiles)};
                const APP_PNG_FILES = Object.fromEntries(
                  Object.entries(${JSON.stringify(appPngFilesB64)}).map(([path, b64]) => [path, decodeB64(b64)])
                );
                export default {
                  fetch(req) {
                    const url = new URL(req.url);
                    if (url.pathname === "/app.css") {
                      return new Response(${JSON.stringify(appCss)}, {
                        status: 200,
                        headers: { "content-type": "text/css; charset=utf-8" }
                      });
                    }
                    if (url.pathname === "/admin/admin.js") {
                      return new Response(${JSON.stringify(adminJs)}, {
                        status: 200,
                        headers: { "content-type": "application/javascript; charset=utf-8" }
                      });
                    }
                    if (url.pathname === "/admin/admin.css") {
                      return new Response(${JSON.stringify(adminCss)}, {
                        status: 200,
                        headers: { "content-type": "text/css; charset=utf-8" }
                      });
                    }
                    if (url.pathname === "/.well-known/apple-app-site-association") {
                      return new Response(${JSON.stringify(appSiteAssociation)}, {
                        status: 200,
                        headers: { "content-type": "application/octet-stream" }
                      });
                    }
                    if (url.pathname === "/favicon.svg") {
                      return new Response(${JSON.stringify(faviconSvg)}, {
                        status: 200,
                        headers: { "content-type": "image/svg+xml; charset=utf-8" }
                      });
                    }
                    if (url.pathname === "/favicon.png") {
                      return new Response(FAVICON_PNG, {
                        status: 200,
                        headers: { "content-type": "image/png" }
                      });
                    }
                    if (url.pathname === "/apple-touch-icon.png") {
                      return new Response(APPLE_TOUCH_ICON, {
                        status: 200,
                        headers: { "content-type": "image/png" }
                      });
                    }
                    if (url.pathname === "/offline.html") {
                      return new Response(null, { status: 307, headers: { location: "/offline" } });
                    }
                    if (Object.hasOwn(APP_TEXT_FILES, url.pathname)) {
                      return new Response(APP_TEXT_FILES[url.pathname], {
                        status: 200,
                        headers: { "content-type": "application/octet-stream" }
                      });
                    }
                    if (Object.hasOwn(APP_PNG_FILES, url.pathname)) {
                      return new Response(APP_PNG_FILES[url.pathname], {
                        status: 200,
                        headers: { "content-type": "application/octet-stream" }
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

  const migrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .filter((name) => options.migrationsThrough === undefined || name <= options.migrationsThrough)
    .sort();
  for (const file of migrationFiles) {
    await applyMigration(db, file);
  }

  const fetchFn = async (path: string, init?: RequestInit): Promise<Response> => {
    const targetUrl = new URL(path, url);
    if (targetUrl.origin !== url.origin) {
      throw new Error(`test worker fetch refuses non-local URL: ${targetUrl.href}`);
    }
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
