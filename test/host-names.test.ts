import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const HOSTS = ["https://diveten.com", "https://diveten.i-den.click"];
const STATE = "0123456789abcdef".repeat(4);
const CANDIDATE = "/admin/api/candidates/00000000-0000-4000-8000-000000000000/reject";

describe("diveten.com and diveten.i-den.click answer the same", () => {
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
    return { status: res.status, location: res.headers.get("location"), body: await res.text() };
  }

  /** Asks both hosts, expects the same answer, and returns it. */
  async function both(path: string, init: RequestInit = {}) {
    const [com, old] = await Promise.all(HOSTS.map((host) => answer(host, path, init)));
    expect(old).toEqual(com);
    expect(com.location ?? "").not.toContain("diveten.com");
    expect(com.location ?? "").not.toContain("i-den.click");
    return com;
  }

  const signedIn = () => ({ headers: { "cf-access-jwt-assertion": token } });

  test.each([
    "/api/health",
    "/privacy",
    "/support",
  ])("%s answers the same under both names", async (path) => {
    const got = await both(path);
    expect(got.status).toBe(200);
    if (path === "/api/health") expect(got.body).toContain('"ok":true');
  });

  test("the API answers the same under both names", async () => {
    const info = await both("/api/v1/info", signedIn());
    expect(info.status).toBe(200);
    expect(info.body).toBe('{"apiVersion":1,"signedInAs":"owner@example.com"}');

    const meets = await both("/api/v1/meets", signedIn());
    expect(meets.status).toBe(200);
    expect(meets.body).toBe('{"meets":[]}');

    const signIn = await both(`/api/v1/app-sign-in?state=${STATE}`, signedIn());
    expect(signIn.status).toBe(302);
    expect(signIn.location).toStartWith(`diveten://signed-in?state=${STATE}&token=`);
  });

  test("/ sends a signed-in viewer to /meets under both names", async () => {
    const got = await both("/", signedIn());
    expect(got.status).toBe(302);
    expect(got.location).toBe("/meets");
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
