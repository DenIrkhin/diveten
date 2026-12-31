import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import type { ParsedBooklet } from "../src/domain/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import { ADMIN_TEXT, APP_TEXT } from "../worker/i18n.ts";
import { API_V1_IDS, API_V1_SEED } from "./helpers/api-v1-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const ingestFixtureText = readFileSync(
  resolve(__dirname, "fixtures/iss-booklet-ingest.txt"),
  "utf-8",
);
const adminScript = readFileSync(resolve(__dirname, "../web/public/admin/admin.js"), "utf-8");

/** Runs web/public/admin/admin.js on a stub page in `lang`, with `extra` globals, and returns the value of `last`. */
const runAdminScript = <T>(
  lang: "fr" | "en",
  last: string,
  extra: Record<string, unknown> = {},
): T =>
  runInNewContext(`${adminScript}\n${last};`, {
    document: {
      documentElement: { lang },
      getElementById: (id: string) =>
        id === "admin-text" ? { textContent: JSON.stringify(ADMIN_TEXT[lang]) } : null,
      addEventListener: () => {},
    },
    ...extra,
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
      name: "Omnium de Sainte-Ondine 2026",
      venue: "Centre aquatique de Sainte-Ondine",
      city: "Sainte-Ondine",
      startDate: "2026-02-12",
      endDate: "2026-02-15",
      level: "",
    };
    expect(await editMeet(API_V1_IDS.meetA, stored)).toBe(200);
    expect(await meetRow("meet-a")).toMatchObject({ edited: 0 });

    const levelAndCity = { ...stored, level: "provincial", city: "Val-des-Hérons" };
    expect(await editMeet(API_V1_IDS.meetA, levelAndCity)).toBe(200);
    expect(await meetRow("meet-a")).toEqual({
      edited: 0,
      city: "Val-des-Hérons",
      level: "provincial",
    });

    expect(await editMeet(API_V1_IDS.meetA, { ...levelAndCity, venue: "Piscine Modèle" })).toBe(
      200,
    );
    expect(await meetRow("meet-a")).toMatchObject({ edited: 1 });

    expect(
      await editMeet(API_V1_IDS.meetA, {
        ...levelAndCity,
        venue: "Centre aquatique de Sainte-Ondine",
      }),
    ).toBe(200);
    expect(await meetRow("meet-a")).toMatchObject({ edited: 1 });

    // Saving an already edited meet unchanged, or with only a new level, keeps the flag.
    const savedAsIs = { ...levelAndCity, venue: "Centre aquatique de Sainte-Ondine" };
    expect(await editMeet(API_V1_IDS.meetA, savedAsIs)).toBe(200);
    expect(await meetRow("meet-a")).toMatchObject({ edited: 1 });
    expect(await editMeet(API_V1_IDS.meetA, { ...savedAsIs, level: "national" })).toBe(200);
    expect(await meetRow("meet-a")).toEqual({
      edited: 1,
      city: "Val-des-Hérons",
      level: "national",
    });
  });

  test("a meet saved as is with no venue or dates stays unedited", async () => {
    const values = {
      name: "Championnat régional d'hiver",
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
    expect(same.body).toContain("<title>CPSO · DiveTen</title>");
    const different = await page(`/clubs/${API_V1_IDS.clubX}`);
    expect(different.body).toContain(
      "<title>CAVH — Club aquatique de Val-des-Hérons · DiveTen</title>",
    );
  });

  test("a club whose code is its name shows no code badge", async () => {
    const same = await page(`/clubs/${API_V1_IDS.clubY}`);
    expect(same.status).toBe(200);
    expect(same.body).toContain("<h1>CPSO</h1>");
    expect(same.body).not.toContain('class="club-code-badge"');
    expect(same.body).toMatch(/<div class="meta meta-counts">\s*<span>\d+ athlètes?<\/span> · /);
    const different = await page(`/clubs/${API_V1_IDS.clubX}`);
    expect(different.body).toContain('<span class="club-code-badge">CAVH</span> · <span>');
  });

  test("app pages name their language in Content-Language", async () => {
    const viewer = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
    };
    const fr = await worker.fetch("/meets?lang=fr", { headers: viewer });
    expect(fr.status).toBe(200);
    expect(fr.headers.get("content-language")).toBe("fr");
    await fr.text();
    // The cookie alone, as after a switch made in /admin.
    const en = await worker.fetch(`/clubs/${API_V1_IDS.clubX}`, {
      headers: { ...viewer, cookie: "lang=en" },
    });
    expect(en.status).toBe(200);
    expect(en.headers.get("content-language")).toBe("en");
    expect(await en.text()).toContain('<html lang="en">');
    const missing = await worker.fetch("/nope?lang=en", { headers: viewer });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-language")).toBe("en");
    await missing.text();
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
    expect(aliasLabel(alias)).toBe("ESSAI, Zoé (F, clubs\u00A0: CLUBX, CLUBY)");

    const en = runAdminScript<CardText>("en", "({ similarityText, aliasLabel })");
    expect(en.similarityText(0.955)).toBe("Similarity score: 95.5%");
    expect(en.aliasLabel(alias)).toBe("ESSAI, Zoé (F, clubs: CLUBX, CLUBY)");
  });
});

describe("Refused admin actions", () => {
  type Refusal = { message: string; status: number };

  /** Posts through admin.js with a stub fetch that answers `status` and `body`, and returns the rejection. */
  const refused = async (lang: "fr" | "en", status: number, body: string): Promise<Refusal> => {
    const { postJson } = runAdminScript<{
      postJson: (url: string, data?: unknown) => Promise<unknown>;
    }>(lang, "({ postJson })", {
      fetch: async () =>
        new Response(body, { status, headers: { "content-type": "application/json" } }),
    });
    try {
      await postJson("/admin/api/candidates/x/reject", {});
    } catch (err) {
      return err as Refusal;
    }
    throw new Error("postJson resolved; expected a refusal");
  };

  const sentences: Record<string, { fr: string; en: string }> = {
    candidate_merged: {
      fr: "Ce candidat a déjà été fusionné. La liste a été rechargée.",
      en: "This candidate was already merged. The list has been reloaded.",
    },
    candidate_rejected: {
      fr: "Ce candidat a déjà été rejeté. La liste a été rechargée.",
      en: "This candidate was already rejected. The list has been reloaded.",
    },
    divers_share_entry: {
      fr: "Ces deux plongeurs ont plongé ensemble (synchro ou équipe), ce sont donc deux personnes. Rejetez plutôt ce candidat.",
      en: "These two divers dove together (synchro or team), so they are two people. Reject this candidate instead.",
    },
    undo_later_merge: {
      fr: "Une fusion plus récente touche l’un de ces plongeurs. Annulez-la d’abord, puis celle-ci.",
      en: "A later merge involves one of these divers. Undo that merge first, then this one.",
    },
    undo_kept_gone: {
      fr: "Le plongeur conservé par cette fusion n’existe plus, donc la fusion ne peut pas être annulée.",
      en: "The diver this merge kept no longer exists, so the merge cannot be undone.",
    },
    club_undo_later_merge: {
      fr: "Une fusion de clubs plus récente touche l’un de ces clubs. Annulez-la d’abord, puis celle-ci.",
      en: "A later club merge involves one of these clubs. Undo that merge first, then this one.",
    },
    club_undo_rows_changed: {
      fr: "Des résultats de ces clubs ont changé depuis la fusion (un livret a été relu ou ajouté), donc la fusion ne peut plus être annulée.",
      en: "Results of these clubs changed since the merge (a booklet was read again or added), so the merge can no longer be undone.",
    },
    changed: {
      fr: "Ces données ont changé depuis l’ouverture de la page, peut-être dans un autre onglet. La liste a été rechargée\u00A0: vérifiez-la et réessayez.",
      en: "This changed after the page opened, maybe in another tab. The list has been reloaded: check it and try again.",
    },
    not_saved: {
      fr: "Rien n’a été enregistré. La liste a été rechargée\u00A0: réessayez.",
      en: "Nothing was saved. The list has been reloaded: try again.",
    },
  };

  test("each 409 code reads as a sentence in the page language", async () => {
    for (const [code, text] of Object.entries(sentences)) {
      for (const lang of ["fr", "en"] as const) {
        const err = await refused(lang, 409, JSON.stringify({ error: "Made-up reason", code }));
        expect(err.message).toBe(text[lang]);
        expect(err.status).toBe(409);
      }
    }
  });

  test("an unknown code, a body that is not JSON, or another status keeps the HTTP error text", async () => {
    const unknown = await refused("fr", 409, JSON.stringify({ error: "x", code: "other" }));
    expect(unknown.message).toBe("Erreur HTTP 409");
    const html = await refused("en", 409, "<html>");
    expect(html.message).toBe("HTTP error 409");
    const other = await refused("en", 500, JSON.stringify({ code: "changed" }));
    expect(other.message).toBe("HTTP error 500");
  });
});

describe("French punctuation spaces", () => {
  const french = [...Object.entries(ADMIN_TEXT.fr), ...Object.entries(APP_TEXT.fr)];

  test("no French text breaks a line before : ; ? or !", () => {
    const plain = french.filter(([, text]) => / [:;?!]/.test(text)).map(([key]) => key);
    expect(plain).toEqual([]);
    expect(ADMIN_TEXT.fr.aliasLine).toContain("clubs\u00A0:");
    expect(APP_TEXT.fr.finalRank).toBe("Rang final\u00A0: {rank}");
    expect(ADMIN_TEXT.fr.confirm).toBe("Confirmer\u202F?");
  });

  test("no French number breaks a line between digit groups", () => {
    const plain = french.filter(([, text]) => /\d \d{3}/.test(text)).map(([key]) => key);
    expect(plain).toEqual([]);
    expect(ADMIN_TEXT.fr.statusBudgetDesc).toContain("atteint 1\u202F000\u202F000 lignes");
    expect(ADMIN_TEXT.fr.statusBudgetDesc).not.toContain("100\u202F000");
  });
});

describe("Re-read merges keep /admin level and city", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  const SHA_A = "a1".repeat(32);
  const SHA_B = "b2".repeat(32);

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("web-audit-fixes-merge-aud");
    worker = await createTestWorker({
      ingestToken: "merge-ingest-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const fresh = (): ParsedBooklet => parseIssBooklet(ingestFixtureText);
  // What the 1.0.0 parser stored: the first event had no sex.
  const legacy = (): ParsedBooklet => {
    const booklet = fresh();
    booklet.events[0].sex = null;
    return booklet;
  };
  // The same printed results in a differently laid-out file.
  const shifted = (booklet: ParsedBooklet): ParsedBooklet => {
    const copy = structuredClone(booklet);
    for (const event of copy.events) {
      event.line += 40;
      for (const entry of event.entries) {
        entry.line += 40;
        for (const dive of entry.dives) dive.line += 40;
      }
    }
    copy.problems = [{ line: 3, reason: "unrecognized line" }];
    return copy;
  };

  const post = async (
    sha: string,
    booklet: ParsedBooklet,
    options: { version?: string; reread?: unknown; fetchedAt?: string; url?: string } = {},
  ) => {
    await worker.raw.put(`iss_booklet/${sha}.pdf`, `bytes ${sha}`);
    return worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer merge-ingest-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: options.url ?? `https://diving.ca/${sha.slice(0, 8)}.pdf`,
          sha256: sha,
          fetchedAt: options.fetchedAt ?? "2026-03-02T16:00:00Z",
          parserVersion: options.version ?? "1.1.0",
        },
        booklet,
        ...(options.reread === undefined ? {} : { reread: options.reread }),
      }),
    });
  };

  const adminPost = async (path: string, body: unknown) => {
    const token = await jwtIssuer.signToken({ email: "owner@example.com" });
    return worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify(body),
    });
  };

  const seedLegacyPair = async () => {
    expect(
      (
        await post(SHA_A, legacy(), {
          version: "1.0.0",
          fetchedAt: "2026-03-01T00:00:00Z",
          url: "https://diving.ca/a.pdf",
        })
      ).status,
    ).toBe(201);
    const other = legacy();
    other.events[0].entries[0].total += 1;
    expect(
      (
        await post(SHA_B, other, {
          version: "1.0.0",
          fetchedAt: "2026-03-05T00:00:00Z",
          url: "https://www.plongeon.qc.ca/s/b.pdf",
        })
      ).status,
    ).toBe(201);
    // Legacy meets have no fingerprint yet.
    await worker.db.prepare("UPDATE meet SET results_fingerprint = NULL").run();
  };

  // The fixture's stored values, overridden by `changes`.
  const editMeet = async (sha: string, changes: Record<string, string>) => {
    const res = await adminPost(`/admin/api/meets/${sha}/edit`, {
      name: "Rencontre Test 2026",
      venue: "Piscine Test",
      city: "",
      startDate: "2026-03-01",
      endDate: "2026-03-02",
      level: "",
      ...changes,
    });
    expect(res.status).toBe(200);
  };

  // Meet A survives: its file was fetched first.
  const mergeByReread = async () => {
    expect((await post(SHA_A, fresh(), { version: "1.1.0", reread: true })).status).toBe(201);
    expect((await post(SHA_B, shifted(fresh()), { version: "1.1.0", reread: true })).status).toBe(
      201,
    );
  };

  const merged = async () => {
    const rows = (
      await worker.db
        .prepare("SELECT id, name, venue, city, start_date, end_date, level, edited FROM meet")
        .all<Record<string, unknown>>()
    ).results;
    expect(rows).toHaveLength(1);
    return rows[0];
  };

  test("a level and city set on the merged-away meet survive the merge", async () => {
    await seedLegacyPair();
    await editMeet(SHA_B, { city: "Ville-Exemple", level: "provincial" });
    const before = await worker.db
      .prepare("SELECT edited FROM meet WHERE id = ?")
      .bind(`${SHA_B}:meet`)
      .first<{ edited: number }>();
    expect(before?.edited).toBe(0);

    await mergeByReread();
    expect(await merged()).toMatchObject({
      id: `${SHA_A}:meet`,
      name: "Rencontre Test 2026",
      city: "Ville-Exemple",
      level: "provincial",
      edited: 0,
    });
  });

  test("the edited meet's name wins and the other meet's level stays", async () => {
    await seedLegacyPair();
    await editMeet(SHA_A, { level: "regional" });
    await editMeet(SHA_B, {
      name: "Rencontre Démo 2026",
      venue: "Piscine Exemple",
      startDate: "2026-03-07",
      endDate: "2026-03-08",
    });

    await mergeByReread();
    expect(await merged()).toMatchObject({
      id: `${SHA_A}:meet`,
      name: "Rencontre Démo 2026",
      venue: "Piscine Exemple",
      start_date: "2026-03-07",
      end_date: "2026-03-08",
      level: "regional",
      city: null,
      edited: 1,
    });
  });
});
