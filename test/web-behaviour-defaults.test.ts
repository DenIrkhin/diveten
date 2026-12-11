import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { API_V1_IDS, API_V1_SEED } from "./helpers/api-v1-seed.ts";
import {
  FOLLOWED_30,
  WEB_DEFAULTS_IDS,
  WEB_DEFAULTS_SEED,
} from "./helpers/web-behaviour-defaults-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const { meetA, meetB, meetC, alice } = API_V1_IDS;
const { meetE, meetF } = WEB_DEFAULTS_IDS;

describe("Web behaviour defaults", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("web-behaviour-defaults-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    for (const statement of API_V1_SEED) await worker.db.prepare(statement).run();
    for (const statement of WEB_DEFAULTS_SEED) await worker.db.prepare(statement).run();
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const page = async (path: string, cookie?: string) => {
    const headers: Record<string, string> = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
    };
    if (cookie) headers.cookie = cookie;
    const res = await worker.fetch(path, { headers, redirect: "manual" });
    return {
      status: res.status,
      location: res.headers.get("location"),
      setCookie: res.headers.get("set-cookie"),
      body: await res.text(),
    };
  };

  const cookie30 = `diveten-follow=${FOLLOWED_30.join(".")}`;
  const cookie29 = `diveten-follow=${FOLLOWED_30.slice(0, 29).join(".")}`;

  test("a 31st follow is refused and the diver page says why", async () => {
    const fr = await page(`/athletes/${alice}?lang=fr&follow=${alice}`, cookie30);
    expect(fr.status).toBe(302);
    const frUrl = new URL(fr.location ?? "");
    expect(`${frUrl.pathname}${frUrl.search}`).toBe(
      `/athletes/${alice}?lang=fr&notice=follow-limit`,
    );
    expect(fr.setCookie ?? "").not.toContain("diveten-follow");

    const en = await page(`/athletes/${alice}?lang=en&follow=${alice}`, cookie30);
    expect(en.status).toBe(302);
    const enUrl = new URL(en.location ?? "");
    expect(`${enUrl.pathname}${enUrl.search}`).toBe(
      `/athletes/${alice}?lang=en&notice=follow-limit`,
    );
    expect(en.setCookie ?? "").not.toContain("diveten-follow");

    const frNotice = await page(`/athletes/${alice}?lang=fr&notice=follow-limit`, cookie30);
    expect(frNotice.status).toBe(200);
    expect(frNotice.body).toContain(
      `<p class="follow-notice">Vous suivez déjà 30 plongeurs. Cessez d&#39;en suivre un pour en ajouter un autre. <a href="/athletes#followed-title">Voir les plongeurs suivis</a></p>`,
    );
    expect(frNotice.body).toContain('aria-pressed="false"');

    const enNotice = await page(`/athletes/${alice}?lang=en&notice=follow-limit`, cookie30);
    expect(enNotice.status).toBe(200);
    expect(enNotice.body).toContain(
      `<p class="follow-notice">You already follow 30 divers. Unfollow one to add another. <a href="/athletes#followed-title">See followed divers</a></p>`,
    );

    const frList = await page("/athletes?lang=fr", cookie30);
    expect(frList.body).toContain(`<h2 id="followed-title">Suivis (30)</h2>`);
    const enList = await page("/athletes?lang=en", cookie30);
    expect(enList.body).toContain(`<h2 id="followed-title">Following (30)</h2>`);
  });

  test("a follow under the limit or of a diver already followed goes through", async () => {
    for (const lang of ["fr", "en"] as const) {
      const under = await page(`/athletes/${alice}?lang=${lang}&follow=${alice}`, cookie29);
      expect(under.status).toBe(302);
      expect(new URL(under.location ?? "").search).toBe(`?lang=${lang}`);
      expect(under.setCookie ?? "").toContain(
        `diveten-follow=${alice}.${FOLLOWED_30.slice(0, 29).join(".")}`,
      );

      const again = await page(
        `/athletes/${FOLLOWED_30[29]}?lang=${lang}&follow=${FOLLOWED_30[29]}`,
        cookie30,
      );
      expect(again.status).toBe(302);
      expect(new URL(again.location ?? "").search).toBe(`?lang=${lang}`);
      expect(again.setCookie ?? "").toContain(
        `diveten-follow=${FOLLOWED_30[29]}.${FOLLOWED_30.slice(0, 29).join(".")}`,
      );
    }
  });

  test("a notice left in the URL shows nothing once a place is free", async () => {
    for (const lang of ["fr", "en"] as const) {
      const res = await page(`/athletes/${alice}?lang=${lang}&notice=follow-limit`, cookie29);
      expect(res.status).toBe(200);
      expect(res.body).not.toContain(`class="follow-notice"`);
    }
  });

  test("/meets opens on this season and links to the earlier ones", async () => {
    const link = (slug: string) => `href="/meets/${slug}" class="meet-link"`;
    const fr = await page("/meets?lang=fr");
    expect(fr.body).toContain(link(meetF));
    expect(fr.body).not.toContain(link(meetA));
    expect(fr.body).not.toContain(link(meetB));
    expect(fr.body).not.toContain(link(meetC));
    expect(fr.body).not.toContain(link(meetE));
    expect(fr.body).toContain('aria-colspan="4">Octobre 2026</th>');
    expect(fr.body).toContain(
      `<p class="earlier-seasons"><a href="/meets?lang=fr&amp;seasons=all">Afficher les saisons précédentes</a></p>`,
    );

    const en = await page("/meets?lang=en");
    expect(en.body).toContain(link(meetF));
    expect(en.body).not.toContain(link(meetA));
    expect(en.body).not.toContain(link(meetB));
    expect(en.body).not.toContain(link(meetC));
    expect(en.body).not.toContain(link(meetE));
    expect(en.body).toContain('aria-colspan="4">October 2026</th>');
    expect(en.body).toContain(
      `<p class="earlier-seasons"><a href="/meets?lang=en&amp;seasons=all">Show earlier seasons</a></p>`,
    );

    for (const lang of ["fr", "en"] as const) {
      const all = await page(`/meets?lang=${lang}&seasons=all`);
      expect(all.body).toContain(link(meetA));
      expect(all.body).toContain(link(meetB));
      expect(all.body).toContain(link(meetC));
      expect(all.body).toContain(link(meetE));
      expect(all.body).toContain(link(meetF));
      expect(all.body).not.toContain("earlier-seasons");
    }
  });

  test("a search, a level and a meet link still reach every season", async () => {
    const search = await page("/meets?lang=fr&q=printani");
    expect(search.body).toContain(`href="/meets/${meetE}" class="meet-link"`);
    expect(search.body).not.toContain("earlier-seasons");

    const level = await page("/meets?lang=fr&level=regional");
    expect(level.body).toContain("Aucune compétition trouvée.");
    expect(level.body).toContain(`<a href="/meets?lang=fr&amp;level=regional&amp;seasons=all">`);

    const meet = await page(`/meets/${meetE}?lang=fr`);
    expect(meet.status).toBe(200);
  });

  test("Réglages points to the one language switch", async () => {
    const fr = await page("/settings?lang=fr");
    expect(fr.body.split('class="lang-switch"')).toHaveLength(3);
    expect(fr.body).not.toContain("settings-lang");
    expect(fr.body).toContain(
      `<p>Changez de langue avec FR ou EN, dans la barre du haut ou en bas du menu latéral.</p>`,
    );

    const en = await page("/settings?lang=en");
    expect(en.body.split('class="lang-switch"')).toHaveLength(3);
    expect(en.body).not.toContain("settings-lang");
    expect(en.body).toContain(
      `<p>Change the language with FR or EN, in the top bar or at the bottom of the side menu.</p>`,
    );
  });
});
