import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { handleAppSignInExchange } from "../worker/api/app-signin.ts";
import type { Bindings } from "../worker/index.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const COM = "https://diveten.com";
const OLD = "https://diveten.i-den.click";
const HOSTS = [COM, OLD];
const STATE = "0123456789abcdef".repeat(4);
const APP_ID = "HXL56ACCD7.click.i-den.diveten";
const CALLBACK_PATH = "/api/v1/app-sign-in/callback";
const CANDIDATE = "/admin/api/candidates/00000000-0000-4000-8000-000000000000/reject";
const OWNER = "owner@example.com";
const GONE_TEXT = "Mettez DiveTen à jour pour vous connecter. / Update DiveTen to sign in.";

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function randomVerifier(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/**
 * Asks the local test Worker for `path` as if it came in under `host`, without following a
 * redirect. The public host is header data only; the network target is always `worker.url`.
 */
async function answer(worker: TestWorker, host: string, path: string, init: RequestInit = {}) {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error(`answer needs a single-slash path: ${path}`);
  }
  const headers = new Headers(init.headers);
  headers.set("host", new URL(host).host);
  headers.set("x-forwarded-proto", "https");
  const res = await fetch(new URL(path, worker.url), { ...init, headers, redirect: "manual" });
  return {
    status: res.status,
    location: res.headers.get("location"),
    cacheControl: res.headers.get("cache-control"),
    contentType: res.headers.get("content-type"),
    allow: res.headers.get("allow"),
    csp: res.headers.get("content-security-policy"),
    body: await res.text(),
  };
}

describe("app sign-in: start, exchange, callback, association", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let token: string;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("site-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: OWNER,
    });
    token = await jwtIssuer.signToken({ email: "viewer@example.com" });
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const signedIn = () => ({ headers: { "cf-access-jwt-assertion": token } });

  const startPath = (state: string, challenge: string, method = "S256") =>
    `/api/v1/app-sign-in/start?state=${state}&code_challenge=${challenge}&code_challenge_method=${method}`;

  /** Runs a valid start and returns the code from the redirect fragment, with its verifier. */
  async function startAndCode() {
    const verifier = randomVerifier();
    const res = await answer(
      worker,
      COM,
      startPath(STATE, await challengeOf(verifier)),
      signedIn(),
    );
    expect(res.status).toBe(302);
    const code = new URLSearchParams(res.location?.split("#")[1] ?? "").get("code");
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    return { code: code as string, verifier };
  }

  const exchange = (
    host: string,
    body: unknown,
    init: RequestInit = { method: "POST", headers: { "content-type": "application/json" } },
  ) =>
    answer(worker, host, "/api/v1/app-sign-in/exchange", { ...init, body: JSON.stringify(body) });

  // startPath is the address the iOS app (build 125) opens: these three parameters, nothing else.
  test("start redirects to the fixed callback with code and state in the fragment", async () => {
    const challenge = await challengeOf(randomVerifier());
    const res = await answer(worker, COM, startPath(STATE, challenge), signedIn());
    expect(res.status).toBe(302);
    expect(res.location).toMatch(
      new RegExp(
        `^https://diveten\\.com/api/v1/app-sign-in/callback#code=[A-Za-z0-9_-]{43}&state=${STATE}$`,
      ),
    );
    expect(res.location).not.toContain(token);
    expect(res.cacheControl).toBe("no-store");
  });

  test("start ignores parameters it does not know", async () => {
    const path = `${startPath(STATE, "a".repeat(43))}&next=/&__cf_access_message=x`;
    const res = await answer(worker, COM, path, signedIn());
    expect(res.status).toBe(302);
    expect(res.location?.startsWith("https://diveten.com/api/v1/app-sign-in/callback#code=")).toBe(
      true,
    );
    expect(res.location).not.toContain("next");
  });

  test("a refused start names the parameters, never their values", async () => {
    const path = `/api/v1/app-sign-in/start?state=${STATE}&next=secret-value`;
    const res = await answer(worker, COM, path, signedIn());
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_request", params: ["next", "state"] });
  });

  test.each([
    [
      "missing state",
      `/api/v1/app-sign-in/start?code_challenge=${"a".repeat(43)}&code_challenge_method=S256`,
    ],
    ["duplicate state", `${startPath(STATE, "a".repeat(43))}&state=${STATE}`],
    ["duplicate challenge", `${startPath(STATE, "a".repeat(43))}&code_challenge=${"a".repeat(43)}`],
    ["duplicate method", `${startPath(STATE, "a".repeat(43))}&code_challenge_method=S256`],
    ["missing challenge", `/api/v1/app-sign-in/start?state=${STATE}&code_challenge_method=S256`],
    ["42-char challenge", startPath(STATE, "a".repeat(42))],
    ["challenge with +", startPath(STATE, `${"a".repeat(42)}+`)],
    ["method plain", startPath(STATE, "a".repeat(43), "plain")],
    ["missing method", `/api/v1/app-sign-in/start?state=${STATE}&code_challenge=${"a".repeat(43)}`],
    ["uppercase state", startPath(STATE.toUpperCase(), "a".repeat(43))],
  ])("start rejects %s", async (_name, path) => {
    const res = await answer(worker, COM, path, signedIn());
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error).toBe("invalid_request");
    expect(res.location).toBeNull();
  });

  test("start needs an assertion and the new host", async () => {
    const path = startPath(STATE, "a".repeat(43));
    expect((await answer(worker, COM, path)).status).toBe(401);
    expect((await answer(worker, OLD, path, signedIn())).status).toBe(404);
    expect((await answer(worker, COM, path, signedIn())).status).toBe(302);
  });

  test("exchange returns the token without an Access header", async () => {
    const { code, verifier } = await startAndCode();
    const res = await exchange(COM, { code, code_verifier: verifier });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ token });
    expect(res.cacheControl).toBe("no-store");
  });

  test("a wrong verifier is refused and does not consume the code", async () => {
    const { code, verifier } = await startAndCode();
    const wrong = await exchange(COM, { code, code_verifier: randomVerifier() });
    expect(wrong.status).toBe(400);
    expect(JSON.parse(wrong.body)).toEqual({ error: "invalid_grant" });
    const right = await exchange(COM, { code, code_verifier: verifier });
    expect(right.status).toBe(200);
    expect(JSON.parse(right.body).token).toBe(token);
  });

  test("a replayed code is refused", async () => {
    const { code, verifier } = await startAndCode();
    expect((await exchange(COM, { code, code_verifier: verifier })).status).toBe(200);
    const replay = await exchange(COM, { code, code_verifier: verifier });
    expect(replay.status).toBe(400);
    expect(JSON.parse(replay.body)).toEqual({ error: "invalid_grant" });
  });

  test("an expired code is refused", async () => {
    const { code, verifier } = await startAndCode();
    await worker.db.prepare("UPDATE app_signin_code SET expires_at = 0").run();
    const res = await exchange(COM, { code, code_verifier: verifier });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_grant" });
  });

  test("concurrent exchanges return one token", async () => {
    const { code, verifier } = await startAndCode();
    const both = await Promise.all([
      exchange(COM, { code, code_verifier: verifier }),
      exchange(COM, { code, code_verifier: verifier }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(both.filter((r) => r.body.includes(token)).length).toBe(1);
  });

  test("exchange takes POST only", async () => {
    for (const method of ["GET", "HEAD"]) {
      const res = await answer(worker, COM, "/api/v1/app-sign-in/exchange", { method });
      expect(res.status).toBe(405);
      expect(res.allow).toBe("POST");
    }
  });

  test("invalid exchange input never reaches D1", async () => {
    const code = "a".repeat(43);
    const verifier = "b".repeat(43);
    let prepared = 0;
    const env = {
      DB: {
        prepare() {
          prepared++;
          throw new Error("D1 must not be called");
        },
      },
    } as unknown as Bindings;
    const json = { "content-type": "application/json" };
    const cases: Array<[string, Record<string, string>, string]> = [
      [
        "text/plain",
        { "content-type": "text/plain" },
        JSON.stringify({ code, code_verifier: verifier }),
      ],
      ["malformed JSON", json, "{"],
      ["extra field", json, JSON.stringify({ code, code_verifier: verifier, extra: "x" })],
      ["missing verifier", json, JSON.stringify({ code })],
      ["42-char verifier", json, JSON.stringify({ code, code_verifier: "b".repeat(42) })],
      [
        "1025-byte body",
        json,
        JSON.stringify({ code, code_verifier: verifier, pad: "x".repeat(1025) }),
      ],
    ];
    for (const [, headers, body] of cases) {
      const res = await handleAppSignInExchange(
        new Request("https://diveten.com/api/v1/app-sign-in/exchange", {
          method: "POST",
          headers,
          body,
        }),
        env,
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    expect(prepared).toBe(0);
  });

  test("exchange is 404 on the old host and the neighbouring API stays protected", async () => {
    expect(
      (await exchange(OLD, { code: "a".repeat(43), code_verifier: "b".repeat(43) })).status,
    ).toBe(404);
    expect((await answer(worker, COM, "/api/v1/info")).status).toBe(401);
  });

  test("the association file is public JSON for the app only", async () => {
    const res = await answer(worker, COM, "/.well-known/apple-app-site-association");
    expect(res.status).toBe(200);
    expect(res.contentType).toBe("application/json");
    const disk = JSON.parse(
      readFileSync(
        resolve(__dirname, "../web/public/.well-known/apple-app-site-association"),
        "utf-8",
      ),
    );
    const served = JSON.parse(res.body);
    expect(served).toEqual(disk);
    expect(served.applinks.details).toHaveLength(1);
    expect(served.applinks.details[0].appIDs).toEqual([APP_ID]);
    expect(served.applinks.details[0].components).toEqual([{ "/": CALLBACK_PATH }]);
    expect(served.webcredentials.apps).toEqual([APP_ID]);
    expect((await answer(worker, OLD, "/.well-known/apple-app-site-association")).status).toBe(404);
  });

  test("the callback page reflects nothing", async () => {
    const res = await answer(worker, COM, `${CALLBACK_PATH}?code=LEAK&state=LEAK`);
    expect(res.status).toBe(200);
    expect(res.body).toContain("Open DiveTen to sign in.");
    expect(res.body).not.toContain("LEAK");
    expect(res.location).toBeNull();
    expect(res.csp).toBe("default-src 'none'");
    expect(res.cacheControl).toBe("no-store");
    expect((await answer(worker, OLD, CALLBACK_PATH)).status).toBe(404);
  });

  test("legacy route is the same 302 under both hosts while on", async () => {
    for (const host of HOSTS) {
      const res = await answer(worker, host, `/api/v1/app-sign-in?state=${STATE}`, signedIn());
      expect(res.status).toBe(302);
      expect(res.location).toStartWith(`diveten://signed-in?state=${STATE}&token=`);
      expect(res.location).toContain(encodeURIComponent(token));
      expect(res.cacheControl).toBe("no-store");
    }
  });
});

describe("app sign-in: legacy route off", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let token: string;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("site-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: OWNER,
      legacyAppSignin: "off",
    });
    token = await jwtIssuer.signToken({ email: "viewer@example.com" });
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test.each(HOSTS)("%s answers 410 with the update page and no token", async (host) => {
    const init = { headers: { "cf-access-jwt-assertion": token } };
    const res = await answer(worker, host, `/api/v1/app-sign-in?state=${STATE}`, init);
    expect(res.status).toBe(410);
    expect(res.body).toContain(GONE_TEXT);
    expect(res.location).toBeNull();
    expect(res.body).not.toContain(token);
    expect((await answer(worker, host, "/api/v1/info", init)).status).toBe(200);
  });
});

describe("admin audience", () => {
  let jwtIssuer: TestJwtIssuer;
  const workers: TestWorker[] = [];

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("site-aud");
  });

  afterAll(async () => {
    jwtIssuer.close();
    for (const w of workers) await w.dispose();
  });

  async function workerWith(options: { accessAdminMode?: string | null; accessAdminAud?: string }) {
    const w = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: OWNER,
      ...options,
    });
    workers.push(w);
    return w;
  }

  const admin = (host: string, token: string, path: string, init: RequestInit = {}) => ({
    path,
    host,
    init: {
      ...init,
      headers: {
        "cf-access-jwt-assertion": token,
        ...(init.method === "POST" ? { "content-type": "application/json", origin: host } : {}),
      },
    },
  });

  async function status(
    worker: TestWorker,
    host: string,
    token: string,
    path: string,
    init?: RequestInit,
  ) {
    const r = admin(host, token, path, init);
    return (await answer(worker, r.host, r.path, r.init)).status;
  }

  test("separate mode: the site token is not an admin credential, the admin token is", async () => {
    const worker = await workerWith({ accessAdminMode: "separate", accessAdminAud: "admin-aud" });
    const siteOwner = await jwtIssuer.signToken({ email: OWNER });
    const adminOwner = await jwtIssuer.signToken({ email: OWNER, aud: "admin-aud" });
    const adminViewer = await jwtIssuer.signToken({
      email: "viewer@example.com",
      aud: "admin-aud",
    });
    for (const host of HOSTS) {
      expect(await status(worker, host, siteOwner, "/admin")).toBe(401);
      expect(await status(worker, host, siteOwner, CANDIDATE, { method: "POST", body: "{}" })).toBe(
        401,
      );
      expect(await status(worker, host, siteOwner, "/admin/admin.css")).toBe(401);
      expect(await status(worker, host, siteOwner, "/admin/admin.js")).toBe(401);
      expect(await status(worker, host, siteOwner, "/api/v1/info")).toBe(200);
      const r = admin(host, adminOwner, "/admin");
      const { status: pageStatus, location } = await answer(worker, r.host, r.path, r.init);
      expect(pageStatus).toBe(host === OLD ? 308 : 200);
      expect(location).toBe(host === OLD ? "https://diveten.com/admin" : null);
      expect(await status(worker, host, adminOwner, "/admin/admin.css")).toBe(200);
      expect(await status(worker, host, adminOwner, "/admin/admin.js")).toBe(200);
      expect(await status(worker, host, adminOwner, "/api/v1/info")).toBe(401);
      expect(await status(worker, host, adminViewer, "/admin")).toBe(403);
    }
  });

  test.each([
    ["separate without an admin audience", { accessAdminMode: "separate" }],
    [
      "separate with the site audience",
      { accessAdminMode: "separate", accessAdminAud: "site-aud" },
    ],
    ["mode binding absent", { accessAdminMode: null }],
    ["unknown mode", { accessAdminMode: "bogus" }],
  ])("bad configuration fails closed: %s", async (_name, options) => {
    const worker = await workerWith(options);
    const siteOwner = await jwtIssuer.signToken({ email: OWNER });
    expect(await status(worker, COM, siteOwner, "/admin")).toBe(503);
  });

  test("shared mode: the site token for the owner opens the page and the new asset paths", async () => {
    const worker = await workerWith({});
    const siteOwner = await jwtIssuer.signToken({ email: OWNER });
    for (const host of HOSTS) {
      const r = admin(host, siteOwner, "/admin");
      const { status: pageStatus, location } = await answer(worker, r.host, r.path, r.init);
      expect(pageStatus).toBe(host === OLD ? 308 : 200);
      expect(location).toBe(host === OLD ? "https://diveten.com/admin" : null);
      expect(await status(worker, host, siteOwner, "/admin/admin.css")).toBe(200);
      expect(await status(worker, host, siteOwner, "/admin/admin.js")).toBe(200);
      expect(await status(worker, host, siteOwner, "/admin.css")).toBe(404);
    }
  });
});
