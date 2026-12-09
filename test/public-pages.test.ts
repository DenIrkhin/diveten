import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const NOTE_FR = "(diveten.i-den.click dans les versions de l'application avant 1.0.3)";
const NOTE_EN = "(diveten.i-den.click in app versions before 1.0.3)";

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
    expect(body).not.toMatch(/src="(?:https?:)?\/\//);
    // Links off the site: the Quebec privacy commission on /privacy, the App Store on /support.
    const offSite = new Set(body.match(/href="(?:https?:)?\/\/[^"]*"/g) ?? []);
    expect([...offSite]).toEqual(
      path === "/privacy"
        ? ['href="https://www.cai.gouv.qc.ca"']
        : ['href="https://apps.apple.com/ca/app/diveten/id6835265959"'],
    );
  });

  test("/privacy names the site diveten.com, never the old host", async () => {
    const body = await (await worker.fetch("/privacy")).text();
    expect(body).toContain("sur le site diveten.com");
    expect(body).toContain("on the diveten.com website");
    expect(body).not.toContain("diveten.i-den.click");
  });

  test("/support opens diveten.com; the old name shows only in the note for apps before 1.0.3", async () => {
    const body = await (await worker.fetch("/support")).text();
    expect(body).toContain('Ouvrez <a href="/">diveten.com</a>');
    expect(body).toContain('Open <a href="/">diveten.com</a>');
    expect(body).toContain(`à utiliser diveten.com ${NOTE_FR}`);
    expect(body).toContain(`allow iOS to use diveten.com ${NOTE_EN}`);
    // The note strings are removed first, because support@i-den.click also contains i-den.click.
    expect(body.replaceAll(NOTE_FR, "").replaceAll(NOTE_EN, "")).not.toContain(
      "diveten.i-den.click",
    );
  });

  test.each([
    "/privacy",
    "/support",
  ])("%s carries Safari's App Store banner tag in its head", async (path) => {
    const body = await (await worker.fetch(path)).text();
    const head = body.slice(0, body.indexOf("</head>"));
    expect(head).toContain('<meta name="apple-itunes-app" content="app-id=6835265959">');
  });

  test("/support links the iPhone app on the App Store, in French and English", async () => {
    const body = await (await worker.fetch("/support")).text();
    const split = body.indexOf('<section id="en"');
    expect(split).toBeGreaterThan(0);
    const href = 'href="https://apps.apple.com/ca/app/diveten/id6835265959"';
    expect(body.slice(0, split)).toContain("<h2>Application iPhone</h2>");
    expect(body.slice(0, split)).toContain(`<a ${href}>Télécharger DiveTen sur l'App Store</a>`);
    expect(body.slice(split)).toContain("<h3>iPhone app</h3>");
    expect(body.slice(split)).toContain(`<a ${href}>Get DiveTen on the App Store</a>`);
  });

  test.each(["/privacy", "/support"])("HEAD %s answers headers without a body", async (path) => {
    const res = await worker.fetch(path, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe("");
  });

  test.each([
    "/privacy",
    "/support",
  ])("%s says what hiding an athlete does, in French and English", async (path) => {
    const body = await (await worker.fetch(path)).text();
    const split = body.indexOf('<section id="en"');
    expect(split).toBeGreaterThan(0);
    const fr = body.slice(0, split);
    const en = body.slice(split);
    expect(fr).toContain("disparaît aussitôt du site et de l'application");
    expect(fr).toContain("jusqu'à ce que cet appareil les mette à jour en ligne");
    expect(fr).toContain("livret original de l'organisateur");
    expect(en).toContain("disappears at once from the site and the app");
    expect(en).toContain("until that device next updates them online");
    expect(en).toContain("organizer's original booklet");
    expect(body).not.toContain("nulle part");
    expect(body).not.toContain("anywhere");
  });

  test("/privacy lists the diver index saved for offline search", async () => {
    const body = await (await worker.fetch("/privacy")).text();
    const split = body.indexOf('<section id="en"');
    expect(body.slice(0, split)).toContain(
      "la liste des noms et des clubs des plongeurs pour la recherche hors ligne",
    );
    expect(body.slice(split)).toContain("the list of divers' names and clubs for offline search");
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
