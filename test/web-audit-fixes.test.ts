import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { ADMIN_TEXT } from "../worker/i18n.ts";
import { API_V1_IDS, API_V1_SEED } from "./helpers/api-v1-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const adminScript = readFileSync(resolve(__dirname, "../web/public/admin.js"), "utf-8");

/** Runs web/public/admin.js on a stub page in `lang` and returns the value of `last`. */
const runAdminScript = <T>(lang: "fr" | "en", last: string): T =>
  runInNewContext(`${adminScript}\n${last};`, {
    document: {
      documentElement: { lang },
      getElementById: (id: string) =>
        id === "admin-text" ? { textContent: JSON.stringify(ADMIN_TEXT[lang]) } : null,
      addEventListener: () => {},
    },
  });

describe("Meet edits in /admin", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("web-audit-fixes-admin-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    for (const statement of API_V1_SEED) await worker.db.prepare(statement).run();
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const editMeet = async (slug: string, values: Record<string, string>) => {
    const res = await worker.fetch(`/admin/api/meets/${slug}/edit`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "owner@example.com" }),
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify(values),
    });
    return res.status;
  };

  const meetRow = (id: string) =>
    worker.db
      .prepare("SELECT edited, city, level FROM meet WHERE id = ?")
      .bind(id)
      .first<{ edited: number; city: string | null; level: string | null }>();

  test("only a name, venue or date change marks a meet edited", async () => {
    const stored = {
      name: "Rencontre Test 2026",
      venue: "Piscine Exemple",
      city: "Villefictive",
      startDate: "2026-02-12",
      endDate: "2026-02-15",
      level: "",
    };
    expect(await editMeet(API_V1_IDS.meetA, stored)).toBe(200);
    expect(await meetRow("meet-a")).toMatchObject({ edited: 0 });

    const levelAndCity = { ...stored, level: "provincial", city: "Bourg-Essai" };
    expect(await editMeet(API_V1_IDS.meetA, levelAndCity)).toBe(200);
    expect(await meetRow("meet-a")).toEqual({
      edited: 0,
      city: "Bourg-Essai",
      level: "provincial",
    });

    expect(await editMeet(API_V1_IDS.meetA, { ...levelAndCity, venue: "Piscine Modèle" })).toBe(
      200,
    );
    expect(await meetRow("meet-a")).toMatchObject({ edited: 1 });

    expect(await editMeet(API_V1_IDS.meetA, { ...levelAndCity, venue: "Piscine Exemple" })).toBe(
      200,
    );
    expect(await meetRow("meet-a")).toMatchObject({ edited: 1 });
  });

  test("a meet saved as is with no venue or dates stays unedited", async () => {
    const values = {
      name: "Championnat Maquette",
      venue: "",
      city: "",
      startDate: "",
      endDate: "",
      level: "",
    };
    expect(await editMeet(API_V1_IDS.meetC, values)).toBe(200);
    expect(await meetRow("meet-c")).toMatchObject({ edited: 0 });
  });
});

describe("The meet edit dialog", () => {
  type Unchanged = (meet: Record<string, string | null>, values: Record<string, string>) => boolean;

  test("sends nothing when no field changed", () => {
    const meetEditUnchanged = runAdminScript<Unchanged>("fr", "meetEditUnchanged");
    const meet = {
      name: "Rencontre Test 2026",
      venue: "Piscine Exemple",
      city: null,
      startDate: null,
      endDate: null,
      level: null,
    };
    const values = {
      name: "Rencontre Test 2026",
      venue: "Piscine Exemple",
      city: "",
      startDate: "",
      endDate: "",
      level: "",
    };
    expect(meetEditUnchanged(meet, values)).toBe(true);
    expect(meetEditUnchanged(meet, { ...values, level: "regional" })).toBe(false);
  });
});

describe("Public page text", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("web-audit-fixes-pages-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    for (const statement of API_V1_SEED) await worker.db.prepare(statement).run();
    await worker.db.prepare("UPDATE dive SET rank_after = NULL WHERE entry_id = 'en-a2-1'").run();
    await worker.db
      .prepare("UPDATE club SET name = code WHERE id = ?")
      .bind(API_V1_IDS.clubY)
      .run();
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const page = async (path: string) => {
    const res = await worker.fetch(path, {
      headers: {
        "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
      },
    });
    return { status: res.status, body: await res.text() };
  };

  test("a dive with no rank after the round shows a dash", async () => {
    const fr = await page(`/meets/${API_V1_IDS.meetA}/2/1?lang=fr`);
    expect(fr.status).toBe(200);
    expect(fr.body).toContain('<span class="dive-cell-label">Rang </span>-</td>');
    const en = await page(`/meets/${API_V1_IDS.meetA}/2/1?lang=en`);
    expect(en.status).toBe(200);
    expect(en.body).toContain('<span class="dive-cell-label">Rank </span>-</td>');
  });

  test("the 404 page explains and links to the meets", async () => {
    const fr = await page("/nope?lang=fr");
    expect(fr.status).toBe(404);
    expect(fr.body).toContain("<title>Page introuvable · DiveTen</title>");
    expect(fr.body).toContain("<h1>Page introuvable</h1>");
    expect(fr.body).toContain("<p>Cette page n&#39;existe pas ou n&#39;est pas publiée.</p>");
    expect(fr.body).toContain('<a href="/meets">Voir les compétitions</a>');
    const en = await page("/nope?lang=en");
    expect(en.status).toBe(404);
    expect(en.body).toContain("<title>Page not found · DiveTen</title>");
    expect(en.body).toContain("<h1>Page not found</h1>");
    expect(en.body).toContain("<p>This page does not exist or is not published.</p>");
    expect(en.body).toContain('<a href="/meets">See meets</a>');
  });

  test("a club whose code is its name is named once in the title", async () => {
    const same = await page(`/clubs/${API_V1_IDS.clubY}`);
    expect(same.status).toBe(200);
    expect(same.body).toContain("<title>CLUBY · DiveTen</title>");
    const different = await page(`/clubs/${API_V1_IDS.clubX}`);
    expect(different.body).toContain("<title>CLUBX — Club Exemple · DiveTen</title>");
  });
});

describe("Duplicate cards in /admin/matches", () => {
  type CardText = {
    similarityText: (score: number) => string;
    aliasLabel: (alias: { name: string; sex: string; clubs: string[] }) => string;
  };
  const alias = { name: "ESSAI, Zoé", sex: "F", clubs: ["CLUBX", "CLUBY"] };

  test("French cards use French spacing and decimal comma", () => {
    const { similarityText, aliasLabel } = runAdminScript<CardText>(
      "fr",
      "({ similarityText, aliasLabel })",
    );
    expect(similarityText(0.955).replace(/\s/g, " ")).toBe("Score de similarité : 95,5 %");
    expect(aliasLabel(alias)).toBe("ESSAI, Zoé (F, clubs : CLUBX, CLUBY)");

    const en = runAdminScript<CardText>("en", "({ similarityText, aliasLabel })");
    expect(en.similarityText(0.955)).toBe("Similarity score: 95.5%");
    expect(en.aliasLabel(alias)).toBe("ESSAI, Zoé (F, clubs: CLUBX, CLUBY)");
  });
});
