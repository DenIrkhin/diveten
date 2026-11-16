import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

describe("public /privacy and /support pages", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("public-pages-test-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
    });
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test.each([
    ["/privacy", "Politique de confidentialité</h1>", "Privacy policy</h2>"],
    ["/support", "Aide</h1>", "Support</h2>"],
  ])("GET %s answers public HTML, French then English", async (path, frHeading, enHeading) => {
    const res = await worker.fetch(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const body = await res.text();
    const fr = body.indexOf(frHeading);
    const en = body.indexOf(enHeading);
    expect(fr).toBeGreaterThanOrEqual(0);
    expect(en).toBeGreaterThan(fr);
    expect(body).toContain('href="mailto:support@i-den.click"');
    expect(body).not.toContain("<script");
    expect(body).not.toMatch(/(?:src|href)="(?:https?:)?\/\//);
  });

  test.each(["/privacy", "/support"])("HEAD %s answers headers without a body", async (path) => {
    const res = await worker.fetch(path, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe("");
  });

  describe.each(["/privacy", "/support"])("%s", (path) => {
    test.each(["POST", "PUT", "DELETE"])("%s gets 405", async (method) => {
      const res = await worker.fetch(path, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
    });
  });

  test.each([
    "/privacyx",
    "/privacy/",
    "/support/faq",
    "/",
    "/meets",
  ])("%s still needs Access", async (path) => {
    const res = await worker.fetch(path, { redirect: "manual" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Missing Cf-Access-Jwt-Assertion header" });
  });
});
