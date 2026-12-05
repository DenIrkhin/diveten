import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { API_V1_IDS, API_V1_SEED } from "./helpers/api-v1-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const { meetA, meetB, alice, hugo, chloe, zoe } = API_V1_IDS;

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

  test("an event count is labelled for screen readers", async () => {
    const fr = await page(`/meets/${meetA}?lang=fr`);
    expect(fr.body).toContain(
      '<span class="entry-count"><span class="sr-only">Participants\u00A0: </span>1</span>',
    );
    const en = await page(`/meets/${meetA}?lang=en`);
    expect(en.body).toContain(
      '<span class="entry-count"><span class="sr-only">Entries: </span>1</span>',
    );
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

  test("a followed athlete shows that it is followed", async () => {
    const cookie = `diveten-follow=${alice}`;
    const fr = await page(`/athletes/${alice}?lang=fr`, cookie);
    expect(fr.body).toContain(
      '<span class="follow-status"><span aria-hidden="true">★</span> Suivi</span>',
    );
    expect(fr.body).toContain(
      `<a class="follow-link" href="/athletes/${alice}?unfollow=${alice}" rel="nofollow">Ne plus suivre</a>`,
    );

    const en = await page(`/athletes/${alice}?lang=en`, cookie);
    expect(en.body).toContain('<span aria-hidden="true">★</span> Following</span>');
    expect(en.body).toContain('rel="nofollow">Unfollow</a>');

    const plain = await page(`/athletes/${alice}?lang=fr`);
    expect(plain.body).toContain(
      `<a class="follow-link" href="/athletes/${alice}?follow=${alice}" rel="nofollow">Suivre</a>`,
    );
    expect(plain.body).not.toContain("follow-status");

    const follow = await page(`/athletes/${alice}?follow=${alice}`);
    expect(follow.status).toBe(302);
    expect(new URL(follow.location ?? "", "http://localhost").pathname).toBe(`/athletes/${alice}`);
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
});
