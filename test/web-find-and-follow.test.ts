import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { API_V1_IDS, API_V1_SEED } from "./helpers/api-v1-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const { meetA, meetB, meetC, clubY, alice, hugo, chloe, zoe } = API_V1_IDS;

/** The dive-sheet link attributes and text a total shows: its accessible name, the total, a chevron. */
const L = (name: string, total: string) =>
  `aria-label="Plongeons de ${name}\u00A0: ${total}">${total}&nbsp;<span aria-hidden="true">›</span></a>`;

describe("Find and follow on the results pages", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("web-find-and-follow-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    for (const statement of API_V1_SEED) await worker.db.prepare(statement).run();
    // Made-up row: a visitor in event B/4, so it has a V row and no HC row.
    await worker.db.prepare("UPDATE entry SET status = 'visitor' WHERE id = 'en-b4-5'").run();
    // Made-up row: a girls' event in meet C, so it has girls' and boys' events and no mixed one.
    await worker.db
      .prepare(
        "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES ('ev-c2', 'meet-c', 2, 20, 'Filles Open 1 m Finale', 'F', 'Open', '1m', 'final')",
      )
      .run();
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
    return { status: res.status, location: res.headers.get("location"), body: await res.text() };
  };

  test("a total that opens a dive sheet names whose dives it opens", async () => {
    const eventFr = await page(`/meets/${meetA}/1?lang=fr`);
    expect(eventFr.body).toContain(
      `<a href="/meets/${meetA}/1/1" ${L("COURVILLE, Alice", "78.20")}`,
    );
    // A total without dives stays plain text.
    expect(eventFr.body).toContain(
      '<td class="num col-total" role="cell" aria-colindex="4">70.35</td>',
    );

    const eventEn = await page(`/meets/${meetA}/1?lang=en`);
    expect(eventEn.body).toContain(
      'aria-label="Dives by COURVILLE, Alice: 78.20">78.20&nbsp;<span aria-hidden="true">›</span></a>',
    );

    const pair = await page(`/meets/${meetA}/2?lang=fr`);
    expect(pair.body).toContain(
      'aria-label="Plongeons de LANCTÔT, Hugo / BOISJOLI, Zoé\u00A0: 250.08"',
    );

    const link = `<td class="num"><a href="/meets/${meetA}/1/1" ${L("COURVILLE, Alice", "78.20")}</td>`;
    const athlete = await page(`/athletes/${alice}?lang=fr`);
    expect(athlete.body).toContain(link);
    expect(athlete.body).toContain('<td class="num">190.15</td>');

    // The board view links the best total and the 1 m board.
    const board = await page(`/athletes/${alice}?view=board&lang=fr`);
    expect(board.body.split(link)).toHaveLength(3);

    const followed = await page("/athletes?lang=fr", `diveten-follow=${alice}`);
    const section = followed.body.split('class="followed"')[1]?.split("</section>")[0] ?? "";
    expect(section).toContain(
      `<a class="followed-total" href="/meets/${meetA}/1/1" ${L("COURVILLE, Alice", "78.20")}`,
    );
  });

  test("a struck score tells screen readers it does not count", async () => {
    const fr = await page(`/meets/${meetA}/1/1?lang=fr`);
    expect(fr.body).toContain(
      '<span class="score">7.0</span> <span class="score">7.0</span> <s class="score dropped">6.5<span class="sr-only">, ne compte pas</span></s> <span class="score">7.0</span> <s class="score dropped">7.5<span class="sr-only">, ne compte pas</span></s>',
    );
    expect(fr.body).toContain("Les notes barrées ne comptent pas.");

    const en = await page(`/meets/${meetA}/1/1?lang=en`);
    expect(en.body).toContain(
      '<s class="score dropped">7.5<span class="sr-only">, does not count</span></s>',
    );
    expect(en.body).toContain("Struck-through scores do not count.");
  });

  test("an event's count reads as words and its round shows once", async () => {
    const fr = await page(`/meets/${meetA}?lang=fr`);
    expect(fr.body).toContain('<span class="entry-count">3 plongeurs</span>');
    expect(fr.body).toContain('<span class="entry-count">1 duo</span>');
    expect(fr.body).not.toContain('class="badge-round"');
    const en = await page(`/meets/${meetA}?lang=en`);
    expect(en.body).toContain('<span class="entry-count">3 divers</span>');
    expect(en.body).toContain('<span class="entry-count">1 pair</span>');
  });

  test("phones get the language switch in the header", async () => {
    const barOf = (html: string) =>
      html.split('<div class="mobile-bar">')[1]?.split("</header>")[0] ?? "";
    const fr = await page("/meets?lang=fr");
    const frBar = barOf(fr.body);
    expect(frBar).toContain('<nav class="lang-switch" aria-label="Langue">');
    expect(frBar).toContain('hreflang="fr" lang="fr" title="Français" aria-current="true">FR</a>');
    expect(frBar).toContain('hreflang="en" lang="en" title="English">EN</a>');
    // One switch in the rail and one in the phone header.
    expect(fr.body.split('<nav class="lang-switch"')).toHaveLength(3);

    const en = await page("/meets?lang=en");
    expect(en.body).toContain('<html lang="en">');
    const enBar = barOf(en.body);
    expect(enBar).toContain('aria-label="Language"');
    expect(enBar).toContain('title="English" aria-current="true">EN</a>');
  });

  test("the follow toggle keeps one name and shows its state with aria-pressed", async () => {
    const form = (field: "follow" | "unfollow", kept: string) =>
      `<form method="get" action="/athletes/${alice}#follow-${alice}" class="follow-form"><input type="hidden" name="${field}" value="${alice}">${kept}<button type="submit" id="follow-${alice}" class="follow-toggle"`;
    const lang = (code: string) => `<input type="hidden" name="lang" value="${code}">`;

    const plain = await page(`/athletes/${alice}?lang=fr`);
    expect(plain.body).toContain(form("follow", lang("fr")));
    expect(plain.body).toContain(
      `id="follow-${alice}" class="follow-toggle" aria-pressed="false" aria-label="Suivre COURVILLE, Alice">`,
    );
    expect(plain.body.split('class="follow-toggle"')).toHaveLength(2);
    for (const gone of ["follow-status", "follow-link", "Ne plus suivre"]) {
      expect(plain.body).not.toContain(gone);
    }

    const cookie = `diveten-follow=${alice}`;
    const fr = await page(`/athletes/${alice}?lang=fr`, cookie);
    expect(fr.body).toContain(form("unfollow", lang("fr")));
    expect(fr.body).toContain('aria-pressed="true" aria-label="Suivre COURVILLE, Alice">');
    expect(fr.body).toContain("<span>Suivre</span></button></form>");
    expect(fr.body).not.toContain("Ne plus suivre");

    const en = await page(`/athletes/${alice}?lang=en`, cookie);
    expect(en.body).toContain('aria-pressed="true" aria-label="Follow COURVILLE, Alice">');
    expect(en.body).toContain("<span>Follow</span></button></form>");
    expect(en.body).not.toContain("Unfollow");

    // The board view keeps its view through the toggle.
    const board = await page(`/athletes/${alice}?view=board&lang=fr`);
    expect(board.body).toContain(
      form("follow", `<input type="hidden" name="view" value="board">${lang("fr")}`),
    );
    const follow = await page(`/athletes/${alice}?follow=${alice}&view=board`);
    expect(follow.status).toBe(302);
    const target = new URL(follow.location ?? "", "http://localhost");
    expect(target.pathname).toBe(`/athletes/${alice}`);
    expect(target.search).toBe("?view=board");
  });

  test("Suivis, Réglages and search results show the same follow state", async () => {
    const cookie = `diveten-follow=${alice}`;
    const row = (path: string) =>
      `<form method="get" action="${path}#follow-${alice}" class="follow-form"><input type="hidden" name="unfollow" value="${alice}"><input type="hidden" name="lang" value="fr"><button type="submit" id="follow-${alice}" class="follow-toggle" aria-pressed="true" aria-label="Suivre COURVILLE, Alice">`;

    const athletes = await page("/athletes?lang=fr", cookie);
    expect(athletes.body).toContain('<h2 id="followed-title">Suivis (1)</h2>');
    expect(athletes.body).toContain(row("/athletes"));

    const settings = await page("/settings?lang=fr", cookie);
    expect(settings.body).toContain(row("/settings"));
    expect(settings.body).not.toContain("Ne plus suivre");

    const search = await page("/athletes?q=courville&lang=fr", cookie);
    expect(search.body).toContain(
      `<a href="/athletes/${alice}">COURVILLE, Alice</a> <span class="followed-mark">`,
    );
    expect(search.body).toContain('<span class="sr-only">Suivi</span></span>');
    expect((await page("/athletes?q=courville&lang=fr")).body).not.toContain("followed-mark");
  });

  test("the HC and V legend lists only the tags the ranking shows", async () => {
    const fr = await page(`/meets/${meetA}/1?lang=fr`);
    expect(fr.body).toContain('<p class="meta rank-legend">HC = Hors concours · V = Visiteur</p>');
    expect(fr.body.indexOf("rank-legend")).toBeGreaterThan(fr.body.indexOf("</table>"));
    const en = await page(`/meets/${meetA}/1?lang=en`);
    expect(en.body).toContain('<p class="meta rank-legend">EX = Exhibition · V = Visitor</p>');

    const visitorOnly = await page(`/meets/${meetB}/4?lang=fr`);
    expect(visitorOnly.body).toContain('<p class="meta rank-legend">V = Visiteur</p>');
    const neither = await page(`/meets/${meetA}/2?lang=fr`);
    expect(neither.body).not.toContain("rank-legend");

    const legend = '<p class="meta rank-legend">V = Visiteur</p>';
    for (const path of [`/athletes/${chloe}?lang=fr`, `/athletes/${chloe}?view=board&lang=fr`]) {
      const { body } = await page(path);
      expect(body).toContain(legend);
      expect(body.indexOf(legend)).toBeLessThan(body.indexOf("privacy-notice"));
    }
    const exhibition = await page(`/athletes/${zoe}?lang=fr`);
    expect(exhibition.body).toContain('<p class="meta rank-legend">HC = Hors concours</p>');
    const ranked = await page(`/athletes/${hugo}?lang=fr`);
    expect(ranked.body).not.toContain("rank-legend");
  });

  test("every results page shows the unofficial preview line in French and English", async () => {
    const line = {
      fr: '<p class="privacy-notice preview-note">Aperçu non officiel, non affilié à Plongeon Québec ni à Diving Plongeon Canada · <a href="/privacy">Confidentialité</a></p>',
      en: '<p class="privacy-notice preview-note">Unofficial preview, not affiliated with Plongeon Québec or Diving Plongeon Canada · <a href="/privacy#en">Privacy</a></p>',
    };
    const paths = [
      "/meets",
      `/meets/${meetA}`,
      `/meets/${meetA}/1`,
      `/athletes/${alice}`,
      `/clubs/${API_V1_IDS.clubY}`,
      "/calendar",
      "/athletes?q=courville",
    ];
    for (const path of paths) {
      for (const lang of ["fr", "en"] as const) {
        const { status, body } = await page(`${path}${path.includes("?") ? "&" : "?"}lang=${lang}`);
        expect(status).toBe(200);
        expect(body).toContain(line[lang]);
      }
    }
  });

  test("the sex filter offers only the sexes the meet has", async () => {
    const chips = (html: string) => {
      const nav = html.split('<nav class="filter-chips"')[1]?.split("</nav>")[0] ?? "";
      return [...nav.matchAll(/class="chip"[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]);
    };
    expect(chips((await page(`/meets/${meetA}?lang=fr`)).body)).toEqual([
      "Toutes",
      "Filles",
      "Mixte",
    ]);
    expect(chips((await page(`/meets/${meetC}?lang=fr`)).body)).toEqual([
      "Toutes",
      "Filles",
      "Garçons",
    ]);
    // One sex: nothing to filter.
    expect((await page(`/meets/${meetB}?lang=fr`)).body).not.toContain('class="filter-chips"');
    // A stale link that selects a sex the meet lacks still leads back to every event.
    const stale = await page(`/meets/${meetB}?sex=X&lang=fr`);
    expect(chips(stale.body)).toEqual(["Toutes", "Filles"]);
    expect(stale.body).toContain("Aucune épreuve ne correspond à ce filtre.");
    expect(stale.body).not.toContain('aria-current="true">Toutes</a>');
  });

  test("the meets and clubs lists are tables for screen readers", async () => {
    const table = (cols: number) =>
      `<table class="responsive-table compact-list" role="table" aria-colcount="${cols}">`;
    const thead = '<thead role="rowgroup">';
    const sorted = (col: number) =>
      `class="sortable" role="columnheader" aria-colindex="${col}" aria-sort="descending"`;
    const cells = (html: string, cols: Array<[string, number]>) => {
      for (const [cls, n] of cols) {
        expect(html).toContain(`<td class="${cls}" role="cell" aria-colindex="${n}" data-label="`);
      }
    };

    const meets = (await page("/meets?lang=fr&seasons=all")).body;
    expect(meets).toContain(table(4));
    expect(meets).toContain(thead);
    expect(meets).toContain('<tr class="card-row" role="row">');
    expect(meets).toContain(sorted(2));
    expect(meets).toContain(
      '<tr class="month-row" role="row"><th colspan="4" scope="rowgroup" role="rowheader" aria-colindex="1" aria-colspan="4">Février 2026</th></tr>',
    );
    expect(meets.match(/role="columnheader"/g)).toHaveLength(4);
    expect(meets.split('<tbody role="rowgroup">')).toHaveLength(4);
    cells(meets, [
      ["col-meet", 1],
      ["col-dates", 2],
      ["col-events num", 3],
      ["col-athletes num", 4],
    ]);

    const clubs = (await page("/clubs?lang=fr&sort=name&dir=desc")).body;
    expect(clubs).toContain(table(3));
    expect(clubs).toContain(thead);
    expect(clubs).toContain(sorted(1));
    expect(clubs).toContain('<tbody role="rowgroup">');
    expect(clubs.match(/role="columnheader"/g)).toHaveLength(3);
    cells(clubs, [
      ["col-name", 1],
      ["col-athletes num", 2],
      ["col-meets num", 3],
    ]);
    expect(clubs).not.toContain("col-code");
    expect(clubs).toContain(
      'Club de plongeon de Sainte-Ondine</a><div class="club-code">CPSO</div><div class="row-summary"><span>CPSO</span><span> · 1 athlète</span><span> · 1 compétition</span></div>',
    );
  });

  test("a club page counts in words", async () => {
    const fr = await page(`/clubs/${clubY}?lang=fr`);
    expect(fr.body).toContain('<span class="club-code-badge">CPSO</span> · <span>1 athlète</span>');
    expect(fr.body).toContain("<span>1 compétition</span>");
    const en = await page(`/clubs/${clubY}?lang=en`);
    expect(en.body).toContain("<span>1 athlete</span>");
    expect(en.body).toContain("<span>1 meet</span>");
  });

  test("meets, clubs and the calendar sort with one chip row", async () => {
    const meets = (await page("/meets?lang=fr")).body;
    expect(meets).toContain('<nav class="sort-chips" aria-label="Trier par">');
    expect(meets).toContain(
      'href="/meets?lang=fr&amp;sort=dates&amp;dir=asc" class="chip" aria-current="true">Dates ↓</a>',
    );
    expect(meets).toContain(
      'href="/meets?lang=fr&amp;sort=name&amp;dir=asc" class="chip">Compétition</a>',
    );
    const clubs = (await page("/clubs?lang=fr")).body;
    expect(clubs).toContain(
      'href="/clubs?lang=fr&amp;sort=name&amp;dir=desc" class="chip" aria-current="true">Nom ↑</a>',
    );
    expect(clubs).toContain(
      'href="/clubs?lang=fr&amp;sort=meets&amp;dir=asc" class="chip">Compétitions</a>',
    );
    const calendar = (await page("/calendar?lang=fr")).body;
    for (const html of [meets, clubs, calendar]) {
      expect(html).not.toContain("<select");
      expect(html).not.toContain("Appliquer");
      expect(html).not.toContain("mobile-sort-form");
    }
  });

  test("the dives table shows the penalty column only when a dive has one", async () => {
    const path = `/meets/${meetA}/1/1?lang=fr`;
    const without = await page(path);
    expect(without.body).not.toContain("dive-col-penalty");
    expect(without.body).not.toContain("Pénalité");
    expect(without.body).toContain('aria-colcount="7"');
    const bump = "UPDATE data_version SET version = version + 1 WHERE id = 1";
    // Made-up penalty on one dive, removed again below.
    await worker.db
      .prepare("UPDATE dive SET penalty = 2 WHERE entry_id = 'en-a1-1' AND round_no = 2")
      .run();
    await worker.db.prepare(bump).run();
    try {
      const withPenalty = await page(path);
      expect(withPenalty.body).toContain(
        '<th class="dive-col-penalty num" role="columnheader" aria-colindex="5">Pénalité</th>',
      );
      expect(withPenalty.body).toContain('aria-colcount="8"');
    } finally {
      await worker.db.prepare("UPDATE dive SET penalty = NULL WHERE entry_id = 'en-a1-1'").run();
      await worker.db.prepare(bump).run();
    }
  });

  test("each dive row shows the dive's name after its code, in the page's language", async () => {
    const name = '<span class="dive-name"><span class="dive-name-sep"> · </span>';
    const fr = await page(`/meets/${meetA}/1/1?lang=fr`);
    expect(fr.body).toContain(`103B${name}Avant 1½ saut périlleux, carpé</span></a></td>`);
    expect(fr.body).toContain(
      `5132D${name}Avant 1½ saut périlleux avec 1 vrille, libre</span></a></td>`,
    );
    expect(fr.body).toContain(`201C${name}Plongeon arrière, groupé</span></a></td>`);
    const en = await page(`/meets/${meetA}/1/1?lang=en`);
    expect(en.body).toContain(`103B${name}Forward 1½ somersaults, pike</span></a></td>`);
    expect(en.body).toContain(`5132D${name}Forward 1½ somersaults 1 twist, free</span></a></td>`);
    expect(en.body).toContain(`201C${name}Back dive, tuck</span></a></td>`);
  });
});
