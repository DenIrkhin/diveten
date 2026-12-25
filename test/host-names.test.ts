import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const COM = "https://diveten.com";
const OTHER = "https://other.example";
const CANDIDATE = "/admin/api/candidates/00000000-0000-4000-8000-000000000000/reject";

describe("diveten.com routing", () => {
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

  const signedIn = () => ({ headers: { "cf-access-jwt-assertion": token } });

  test("/ still sends a signed-in viewer to /meets and /calendar still checks Access", async () => {
    expect(await answer(COM, "/", signedIn())).toMatchObject({ status: 302, location: "/meets" });
    expect(await answer(COM, "/calendar")).toMatchObject({ status: 401, location: null });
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

    const own = await answer(COM, CANDIDATE, post(COM));
    expect(own.status).toBe(404);
    expect(JSON.parse(own.body)).toEqual({ error: "Candidate not found" });
    expect(own.location ?? "").toBe("");
    const cross = await answer(COM, CANDIDATE, post(OTHER));
    expect(cross.status).toBe(403);
    expect(JSON.parse(cross.body)).toEqual({
      error: "Forbidden: cross-origin mutations not allowed",
    });
    expect(cross.location ?? "").toBe("");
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
