import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { handleApp } from "../worker/app/index.ts";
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
const CANDIDATE = "/admin/api/candidates/00000000-0000-4000-8000-000000000000/reject";

describe("diveten.com and diveten.i-den.click routing", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let token: string;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("host-names-test-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
      ingestToken: "fixture-ingest-credential",
    });
    token = await jwtIssuer.signToken();
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  /**
   * Asks the local test Worker for `path` as if it came in under `host`, without following a
   * redirect. The public host is header data only; the network target is always `worker.url`.
   */
  async function answer(host: string, path: string, init: RequestInit = {}) {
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
      robots: res.headers.get("x-robots-tag"),
      contentType: res.headers.get("content-type"),
      body: await res.text(),
    };
  }

  /** Asks both hosts, expects the same answer, and returns it. */
  async function both(path: string, init: RequestInit = {}) {
    const [com, old] = await Promise.all(HOSTS.map((host) => answer(host, path, init)));
    expect(old).toEqual(com);
    return com;
  }

  const signedIn = () => ({ headers: { "cf-access-jwt-assertion": token } });

  test.each([
    ["GET", "/"],
    ["HEAD", "/"],
    ["GET", "/calendar"],
    ["HEAD", "/calendar"],
    ["GET", "/meets?x=1"],
    ["HEAD", "/meets?x=1"],
    ["GET", "/meets?x=1&x=%2F+%26&blank="],
  ])("signed old %s %s redirects without a body", async (method, path) => {
    const got = await answer(OLD, path, { ...signedIn(), method });
    expect(got).toMatchObject({
      status: 308,
      location: `${COM}${path}`,
      body: "",
      cacheControl: "no-store",
      robots: "noindex",
    });
  });

  test("old /calendar checks Access and rejects POST before redirecting", async () => {
    expect(await answer(OLD, "/calendar")).toMatchObject({ status: 401, location: null });
    expect(await answer(OLD, "/calendar", { ...signedIn(), method: "POST" })).toMatchObject({
      status: 405,
      location: null,
    });
  });

  test.each([
    ["/privacy", "Politique de confidentialité · Privacy policy · DiveTen"],
    ["/support", "Aide · Support · DiveTen"],
  ])("%s redirects publicly from the old host and serves HTML on the canonical host", async (path, title) => {
    for (const method of ["GET", "HEAD"]) {
      expect(await answer(OLD, path, { method })).toMatchObject({
        status: 308,
        location: `${COM}${path}`,
        body: "",
        cacheControl: "no-store",
      });
    }
    const canonical = await answer(COM, path);
    expect(canonical).toMatchObject({ status: 200, location: null });
    expect(canonical.body).toContain(`<title>${title}</title>`);
    expect(await answer(OLD, path, { method: "POST" })).toMatchObject({
      status: 405,
      location: null,
    });
  });

  test("canonical / still sends a signed-in viewer to /meets and /calendar still checks Access", async () => {
    expect(await answer(COM, "/", signedIn())).toMatchObject({ status: 302, location: "/meets" });
    expect(await answer(COM, "/calendar")).toMatchObject({ status: 401, location: null });
  });

  test("public health and protected ingest state answer the same under both names", async () => {
    const health = await both("/api/health");
    expect(health).toMatchObject({ status: 200, location: null });
    expect(JSON.parse(health.body)).toMatchObject({ ok: true });

    const ingest = await both("/api/ingest/state");
    expect(ingest).toMatchObject({ status: 401, location: null });
    expect(JSON.parse(ingest.body)).toEqual({ error: "Unauthorized" });
  });

  test.each([
    "/app.css",
    "/app.js",
    "/sw.js",
    "/manifest.webmanifest",
    "/offline.html",
    "/favicon.svg",
    "/favicon.png",
    "/apple-touch-icon.png",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-512.png",
  ])("signed old %s stays on the old host", async (path) => {
    expect(await answer(OLD, path, signedIn())).toMatchObject({ status: 200, location: null });
  });

  test("signed old /athletes/index.json stays JSON on the old host", async () => {
    const got = await answer(OLD, "/athletes/index.json", signedIn());
    expect(got).toMatchObject({
      status: 200,
      location: null,
      contentType: "application/json; charset=utf-8",
    });
    expect(JSON.parse(got.body)).toMatchObject({ divers: [] });
  });

  test("signed old bare /api stays 404", async () => {
    expect(await answer(OLD, "/api", signedIn())).toMatchObject({ status: 404, location: null });
  });

  test("the Worker fallback for signed old /cdn-cgi/access/login stays 404", async () => {
    // Miniflare handles this path before the Worker, so call the app directly.
    const got = await handleApp(new Request(`${OLD}/cdn-cgi/access/login`, signedIn()), {
      ACCESS_ISSUER: jwtIssuer.issuer,
      ACCESS_AUD: jwtIssuer.audience,
      DB: worker.db,
      RAW: worker.raw,
    } as Bindings);
    expect(got.status).toBe(404);
    expect(got.headers.get("location")).toBeNull();
  });

  test("old admin pages redirect only for the owner", async () => {
    expect(await answer(OLD, "/admin/status", signedIn())).toMatchObject({
      status: 308,
      location: `${COM}/admin/status`,
    });
    expect(await answer(OLD, "/admin", { ...signedIn(), method: "HEAD" })).toMatchObject({
      status: 308,
      location: `${COM}/admin`,
    });
    expect(await answer(OLD, "/admin")).toMatchObject({ status: 401, location: null });
    const viewer = await jwtIssuer.signToken({ email: "viewer@example.com" });
    expect(
      await answer(OLD, "/admin", { headers: { "cf-access-jwt-assertion": viewer } }),
    ).toMatchObject({ status: 403, location: null });
  });

  test.each([
    "/admin/api/status",
    "/admin/admin.css",
    "/admin/admin.js",
  ])("owner GET %s stays on the old host", async (path) => {
    expect(await answer(OLD, path, signedIn())).toMatchObject({ status: 200, location: null });
  });

  test("an admin POST passes the origin check only with its own host", async () => {
    const post = (origin: string): RequestInit => ({
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        origin,
      },
      body: "{}",
    });

    for (const host of HOSTS) {
      const other = HOSTS.find((h) => h !== host) as string;
      const own = await answer(host, CANDIDATE, post(host));
      expect(own.status).toBe(404);
      expect(JSON.parse(own.body)).toEqual({ error: "Candidate not found" });
      expect(own.location ?? "").toBe("");
      const cross = await answer(host, CANDIDATE, post(other));
      expect(cross.status).toBe(403);
      expect(JSON.parse(cross.body)).toEqual({
        error: "Forbidden: cross-origin mutations not allowed",
      });
      expect(cross.location ?? "").toBe("");
    }
  });

  test("the test worker refuses an absolute URL that would leave this Worker", async () => {
    await expect(worker.fetch("https://diveten.example.invalid/privacy")).rejects.toThrow(
      "test worker fetch refuses non-local URL",
    );
    await expect(worker.fetch("//diveten.example.invalid/privacy")).rejects.toThrow(
      "test worker fetch refuses non-local URL",
    );
  });
});
