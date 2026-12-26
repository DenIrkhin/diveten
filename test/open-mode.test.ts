import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const ASSERTION = "cf-access-jwt-assertion";

describe("open mode", () => {
  let jwtIssuer: TestJwtIssuer;
  let open: TestWorker;
  let closed: TestWorker;
  let ownerToken: string;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("open-mode-test-aud");
    const options = {
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
      ingestToken: "fixture-ingest-credential",
    };
    open = await createTestWorker({ ...options, openAccess: "on" });
    closed = await createTestWorker({ ...options, openAccess: "off" });
    ownerToken = await jwtIssuer.signToken();
  });

  afterAll(async () => {
    jwtIssuer.close();
    await Promise.all([open.dispose(), closed.dispose()]);
  });

  /** A request from `address` with no sign-in, unless `headers` carries one. */
  const from = (
    worker: TestWorker,
    path: string,
    address: string,
    init: { method?: string; headers?: Record<string, string> } = {},
  ) =>
    worker.fetch(path, {
      method: init.method,
      redirect: "manual",
      headers: { "cf-connecting-ip": address, ...init.headers },
    });

  test("with the switch off, nobody reads anything without Access", async () => {
    for (const path of ["/meets", "/athletes/index.json", "/robots.txt", "/api/v1/meets"]) {
      expect((await from(closed, path, "192.0.2.1")).status).toBe(401);
    }
    const privacy = await (await from(closed, "/privacy", "192.0.2.1")).text();
    expect(privacy).toContain("only to signed-in people");
  });

  test("with the switch on, the site and the read API answer without a sign-in, noindex", async () => {
    for (const path of ["/meets", "/athletes/index.json", "/api/v1/meets"]) {
      const reply = await from(open, path, "192.0.2.2");
      expect(reply.status).toBe(200);
      expect(reply.headers.get("x-robots-tag")).toBe("noindex");
    }
    const info = await (await from(open, "/api/v1/info", "192.0.2.2")).json();
    expect(info).toMatchObject({ signedInAs: null, provinces: ["QC"] });
    expect((await from(open, "/api/v1/meets?province=ON", "192.0.2.2")).status).toBe(404);
    const robots = await from(open, "/robots.txt", "192.0.2.2");
    expect(await robots.text()).toContain("User-agent: GPTBot");
    const privacy = await (await from(open, "/privacy", "192.0.2.2")).text();
    expect(privacy).toContain("without a sign-in");
    expect(privacy).not.toContain("signed-in people");
    expect(privacy).not.toContain("anyone can sign in");
  });

  test("an Access assertion still names the reader, and a bad one reads as nobody", async () => {
    const owner = await from(open, "/api/v1/info", "192.0.2.3", {
      headers: { [ASSERTION]: ownerToken },
    });
    expect(await owner.json()).toMatchObject({ signedInAs: "owner@example.com" });
    const stale = await from(open, "/api/v1/info", "192.0.2.3", {
      headers: { [ASSERTION]: "not-a-token" },
    });
    expect(stale.status).toBe(200);
    expect(await stale.json()).toMatchObject({ signedInAs: null });
  });

  test("admin, ingest, sign-in and writes stay closed", async () => {
    for (const path of [
      "/admin",
      "/admin/api/meets",
      "/api/ingest/state",
      "/api/v1/app-sign-in",
      "/api/v1/app-sign-in/start",
    ]) {
      expect((await from(open, path, "192.0.2.4")).status).toBe(401);
    }
    for (const path of ["/meets", "/api/v1/meets"]) {
      expect((await from(open, path, "192.0.2.4", { method: "POST" })).status).toBe(405);
    }
  });

  test("the old host keeps its sign-in", async () => {
    const reply = await from(open, "/api/v1/meets", "192.0.2.5", {
      headers: { host: "diveten.i-den.click" },
    });
    expect(reply.status).toBe(401);
  });

  test("one address is stopped after 300 requests a minute, others and signed-in are not", async () => {
    const busy = "192.0.2.6";
    // Files a page load fetches are not counted.
    for (let i = 0; i < 20; i++) expect((await from(open, "/app.css", busy)).status).toBe(200);
    // Two windows' worth: the minute may turn over while the loop runs.
    let answered = 0;
    let refused: Response | undefined;
    while (!refused && answered <= 600) {
      const reply = await from(open, "/api/v1/info", busy);
      if (reply.status === 429) refused = reply;
      else answered++;
    }
    expect(answered).toBeGreaterThanOrEqual(300);
    expect(refused?.headers.get("retry-after")).toBe("60");
    expect((await from(open, "/app.css", busy)).status).toBe(200);
    expect((await from(open, "/api/v1/info", "192.0.2.7")).status).toBe(200);
    const signedIn = await from(open, "/api/v1/info", busy, {
      headers: { [ASSERTION]: ownerToken },
    });
    expect(signedIn.status).toBe(200);
  });
});
