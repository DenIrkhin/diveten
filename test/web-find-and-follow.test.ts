import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { API_V1_IDS, API_V1_SEED } from "./helpers/api-v1-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const { meetA, alice } = API_V1_IDS;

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
});
