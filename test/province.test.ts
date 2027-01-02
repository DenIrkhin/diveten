import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CLUB_HOMES, meetProvince, PROVINCES, type Province } from "../src/domain/province.ts";
import type { ParsedBooklet } from "../src/domain/types.ts";
import { planFrenchMerges } from "../src/match/french.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import { storeBookletAtomic } from "../worker/store.ts";
import {
  applyMigration,
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const URL_UNTOLD = "https://diving.ca/wp-content/uploads/booklet.pdf";

// One event cut from each of a province's public booklets, with made-up names. Newfoundland and
// Labrador has one booklet on diving.ca.
const BOOKLETS: Array<[Province, string, string]> = [
  ["ON", "on-summer-2026", "Ontario Summer Provincials"],
  ["ON", "on-spring-2026", "2026 Ontario Spring Provincial"],
  ["ON", "on-tinnerman-2025", "2025 Tinnerman Invitational"],
  ["BC", "bc-summer-2026", "2026 BC Summer Provincials"],
  ["BC", "bc-winter-2026", "2026 BC Winter Provincials"],
  ["BC", "bc-sting-2026", "2026 Boardworks Sting Invitational"],
  ["AB", "ab-summer-2026", "Alberta Summer Provincials"],
  ["AB", "ab-winter-2025", "2025 Alberta Winter Provincial"],
  ["AB", "ab-summer-2025", "2025 Alberta Summer Provincials"],
  ["SK", "sk-provincials-2026", "SK Provincials"],
  ["SK", "sk-westerns-2026", "Westerns"],
  ["SK", "sk-toon-town-2025", "Toon Town Western Classic, Saskatoon"],
  ["MB", "mb-polar-bear-2026", "Polar Bear Classic"],
  ["MB", "mb-summer-2026", "Dive Manitoba Summer Provincials"],
  ["MB", "mb-provincials-2025", "Manitoba Provincial Championships"],
  ["NL", "nl-provincials-2026", "NL Diving Provincials"],
];

describe("province booklets", () => {
  test.each(BOOKLETS)("%s: %s reads with its printed totals", (province, file, name) => {
    const booklet = parseIssBooklet(
      readFileSync(resolve(__dirname, "fixtures/provinces", `${file}.txt`), "utf-8"),
    );
    expect(booklet.problems).toEqual([]);
    expect(booklet.meet.name).toBe(name);
    expect(meetProvince(booklet.meet, URL_UNTOLD)).toBe(province);
    const entries = booklet.events.flatMap((e) => e.entries);
    expect(entries.length).toBeGreaterThanOrEqual(2);
    for (const entry of entries) {
      expect(entry.dives.length).toBeGreaterThan(0);
      const sum = entry.dives.reduce((n, d) => n + d.points, entry.carriedTotal);
      expect(sum).toBeCloseTo(entry.total, 2);
    }
  });

  test.each([
    ["2026 Junior Development National Championships", "Regina, SK", URL_UNTOLD, "QC"],
    ["Coupe Canada de plongeon 2026", "Windsor, Ontario, Canada", URL_UNTOLD, "QC"],
    ["Invitation", "Ottawa, Ontario", "https://www.plongeon.qc.ca/s/a.pdf", "QC"],
    ["Espoir Blainville 2025", "", URL_UNTOLD, "QC"],
    ["Competition Regionale 2026", "Saint-Jean, Qc", URL_UNTOLD, "QC"],
    ["World Series 3", "London, GBR", URL_UNTOLD, "QC"],
    ["World Series 3", "London, England", URL_UNTOLD, "QC"],
    ["Invitational", "London Aquatics Centre, London (U.K.)", URL_UNTOLD, "QC"],
    ["Invitational", "Windsor England", URL_UNTOLD, "QC"],
    ["Grand Prix", "Victoria, Australia", URL_UNTOLD, "QC"],
    ["London Invitational", "England", URL_UNTOLD, "QC"],
    ["Windsor Open", "Etats-Unis", URL_UNTOLD, "QC"],
    ["Windsor Open", "Windsor, États-Unis", URL_UNTOLD, "QC"],
    ["London Invitational", "United  Kingdom", URL_UNTOLD, "QC"],
    ["Invitational", "London, ON", URL_UNTOLD, "ON"],
    ["Invitational", "London, Canada", URL_UNTOLD, "ON"],
    [
      "FINA/CNSG Diving World Series 2019",
      "London",
      "https://diving.ca/wp-content/uploads/2019/02/FINA-DWS-5-LONDON.pdf",
      "QC",
    ],
    ["Diving World Cup 2018", "London", URL_UNTOLD, "QC"],
    ["World Junior Diving Championships", "London", URL_UNTOLD, "QC"],
    ["London Grand Prix", "", URL_UNTOLD, "ON"],
    ["London World of Diving Open", "", URL_UNTOLD, "ON"],
    [
      "Winter Meet",
      "Aquatic Centre",
      "https://diving.ca/x/Winter-Meet-Winnipeg-Manitoba.pdf",
      "MB",
    ],
    ["Candy Cane 2025", "", "https://www.bcdiving.ca/x/Candy-Cane-2025-Results.pdf", "BC"],
    [
      "Candy Cane 2005",
      "",
      "https://web.archive.org/web/20060101000000id_/http://www.bcdiving.ca:80/pdf/a.pdf",
      "BC",
    ],
    ["Canadian Novice Nationals", "", "https://www.bcdiving.ca/x/a.pdf", "QC"],
    [
      "Canadian Masters/Irene MacDonald Invitational",
      "",
      "https://www.bcdiving.ca/x/Cdn-Masters2011-results.pdf",
      "QC",
    ],
  ] as const)("%s at %s is %s", (name, venue, url, province) => {
    expect(meetProvince({ name, venue }, url)).toBe(province);
  });
});

/** A booklet of one event whose entries are these divers and clubs. */
function meetOf(name: string, venue: string, entries: Array<[string, string]>): ParsedBooklet {
  return {
    meet: { name, venue, startDate: "2026-10-03", endDate: "2026-10-04" },
    events: [
      {
        line: 1,
        title: "Womens A - Group 1 M Finals",
        sex: "F",
        ageGroup: "A",
        apparatus: "1m",
        round: "final",
        judges: 5,
        entries: entries.map(([diver, club], i) => ({
          line: 2 + i,
          rank: i + 1,
          status: "ranked",
          divers: [diver],
          group: "A - Group",
          club,
          total: 100 - i,
          carriedTotal: 0,
          dives: [],
        })),
      },
    ],
    problems: [],
  };
}

describe("provinces in the Worker", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let owner: Record<string, string>;
  let parent: Record<string, string>;
  const meetIds = new Map<string, string>();

  const store = async (hash: string, booklet: ParsedBooklet) => {
    const sha256 = hash.repeat(64);
    await storeBookletAtomic(
      worker.db,
      { url: URL_UNTOLD, sha256, fetchedAt: "2026-10-05T00:00:00Z", parserVersion: "1.12.0" },
      booklet,
    );
    await worker.db.prepare("UPDATE meet SET published = 1 WHERE slug = ?1").bind(sha256).run();
    meetIds.set(hash, sha256);
  };

  const rows = async <T>(sql: string): Promise<T[]> =>
    (await worker.db.prepare(sql).all<T>()).results;

  const get = async (path: string, headers: Record<string, string>) => {
    const res = await worker.fetch(path, { headers });
    return { status: res.status, body: (await res.json()) as Record<string, never> };
  };

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("province-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
      ingestToken: "t",
    });
    owner = { "cf-access-jwt-assertion": await jwtIssuer.signToken() };
    parent = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
    };
    await store(
      "a",
      meetOf("Coupe Agami", "Brossard, Qc", [
        ["ROY, Ana", "NEWCLUB"],
        ["GAGNON, Lea", "CAMO"],
      ]),
    );
    await store(
      "b",
      meetOf("Fall Invitational", "Etobicoke, Ontario", [
        ["ROY, Ana", "NEWCLUB"],
        ["GAGNON, Lea", "CAMO"],
        ["SMITH, Jo", "ONLYON"],
      ]),
    );
    await store("c", meetOf("Senior National Championships", "Regina, SK", [["SMITH, Jo", "CAN"]]));
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test("same-named divers and clubs of two provinces stay apart; a listed club keeps its divers", async () => {
    expect(
      await rows(
        "SELECT a.normalized, a.province, COUNT(ed.entry_id) AS entries FROM diver_alias a JOIN entry_diver ed ON ed.alias_id = a.id GROUP BY a.id ORDER BY a.normalized, a.province",
      ),
    ).toEqual([
      // Another province's meet never adds to a record known only from elsewhere.
      { normalized: "GAGNON, LEA", province: "QC", entries: 1 },
      { normalized: "GAGNON, LEA", province: "QC", entries: 1 },
      { normalized: "ROY, ANA", province: "ON", entries: 1 },
      { normalized: "ROY, ANA", province: "QC", entries: 1 },
      // An unlisted club at a national meet joins the diver already stored under the name.
      { normalized: "SMITH, JO", province: "ON", entries: 2 },
    ]);
    expect(
      await rows("SELECT code, province FROM club WHERE code = 'NEWCLUB' ORDER BY province"),
    ).toEqual([
      { code: "NEWCLUB", province: "ON" },
      { code: "NEWCLUB", province: "QC" },
    ]);
  });

  test("another account reads Quebec only", async () => {
    expect((await get("/api/v1/info", parent)).body.provinces).toEqual(["QC"]);
    const meets = await get("/api/v1/meets", parent);
    expect((meets.body.meets as Array<{ name: string }>).map((m) => m.name).sort()).toEqual([
      "Coupe Agami",
      "Senior National Championships",
    ]);
    const clubs = await get("/api/v1/clubs", parent);
    expect((clubs.body.clubs as Array<{ code: string }>).map((c) => c.code)).not.toContain(
      "ONLYON",
    );
    expect((await get("/api/v1/meets?province=ON", parent)).status).toBe(404);
    expect((await get(`/api/v1/meets/${meetIds.get("b")}`, parent)).status).toBe(404);
    const [ontarian] = await rows<{ diver_id: string }>(
      "SELECT diver_id FROM diver_alias WHERE normalized = 'ROY, ANA' AND province = 'ON'",
    );
    expect((await get(`/api/v1/athletes/${ontarian.diver_id}`, parent)).status).toBe(404);
    const found = await get("/api/v1/athletes?q=roy", parent);
    expect(found.body.athletes).toHaveLength(1);
  });

  test("the owner reads a chosen province and any record by id", async () => {
    expect((await get("/api/v1/info", owner)).body.provinces).toEqual([...PROVINCES]);
    const meets = await get("/api/v1/meets?province=ON", owner);
    expect((meets.body.meets as Array<{ name: string }>).map((m) => m.name)).toEqual([
      "Fall Invitational",
    ]);
    expect((await get("/api/v1/meets", owner)).body.meets).toHaveLength(2);
    expect((await get(`/api/v1/meets/${meetIds.get("b")}`, owner)).status).toBe(200);
    expect((await get("/api/v1/meets?province=XX", owner)).status).toBe(404);
  });

  test("the web keeps the owner's choice in a cookie and ignores another account's", async () => {
    const choose = async (headers: Record<string, string>) => {
      const res = await worker.fetch("/meets?province=ON", { headers, redirect: "manual" });
      expect(res.status).toBe(302);
      return res.headers.get("set-cookie") ?? "";
    };
    expect(await choose(owner)).toContain("diveten-province=ON;");
    expect(await choose(parent)).not.toContain("diveten-province");
    const cookie = "diveten-province=ON";
    const theirs = await (await worker.fetch("/meets", { headers: { ...parent, cookie } })).text();
    expect(theirs).not.toContain("Fall Invitational");
    const mine = await (await worker.fetch("/meets", { headers: { ...owner, cookie } })).text();
    expect(mine).toContain("Fall Invitational");
  });

  test("no duplicate is suggested across provinces", async () => {
    const aliases = await rows<{ id: string }>(
      "SELECT id FROM diver_alias WHERE normalized = 'ROY, ANA' ORDER BY id",
    );
    const res = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify({
        candidates: [{ aliasA: aliases[0].id, aliasB: aliases[1].id, score: 1 }],
      }),
    });
    expect(await res.json()).toMatchObject({ inserted: 0 });
  });

  test("another province's namesake never stops a province's own two spellings from merging", () => {
    const observation = (aliasId: string, normalized: string, province: Province) => ({
      sourceFileId: "f",
      aliasId,
      diverId: `diver-${aliasId}`,
      normalized,
      sex: "F" as const,
      clubId: null,
      province,
    });
    const plan = planFrenchMerges(
      [
        observation("a", "X, ANNE MARIE", "ON"),
        observation("b", "X, ANNE-MARIE", "QC"),
        observation("c", "X, ANNE MARIE", "QC"),
      ],
      [],
    );
    expect(plan.pairs).toEqual([{ aliasA: "b", aliasB: "c" }]);
  });

  test("a re-read keeps the diver who held a name, though the club is another province's", async () => {
    const sha256 = "e".repeat(64);
    const booklet = (total: number) => {
      const b = meetOf("Coupe Printemps", "Laval, Qc", [["MOVED, Kim", "TDA"]]);
      b.events[0].entries[0].total = total;
      return b;
    };
    const read = (b: ParsedBooklet, parserVersion: string, reread: boolean) =>
      storeBookletAtomic(
        worker.db,
        { url: URL_UNTOLD, sha256, fetchedAt: "2026-10-05T00:00:00Z", parserVersion },
        b,
        { reread },
      );
    await read(booklet(50), "1.12.0", false);
    // As the migration leaves an athlete whose newest club is in Quebec.
    await worker.db.batch([
      worker.db.prepare("UPDATE diver_alias SET province = 'QC' WHERE normalized = 'MOVED, KIM'"),
      worker.db.prepare("UPDATE diver SET province = 'QC' WHERE display_name = 'MOVED, Kim'"),
    ]);
    const before = await rows(
      "SELECT diver_id, province FROM diver_alias WHERE normalized = 'MOVED, KIM'",
    );
    await read(booklet(51), "1.13.0", true);
    expect(
      await rows("SELECT diver_id, province FROM diver_alias WHERE normalized = 'MOVED, KIM'"),
    ).toEqual(before);
  });

  test("hiding an athlete hides the stored namesakes of other provinces", async () => {
    const [{ diver_id }] = await rows<{ diver_id: string }>(
      "SELECT diver_id FROM diver_alias WHERE normalized = 'ROY, ANA' AND province = 'QC'",
    );
    const res = await worker.fetch(`/admin/api/divers/${diver_id}/hide`, {
      method: "POST",
      headers: { ...owner, "content-type": "application/json", origin: worker.url.origin },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(
      await rows(
        "SELECT d.hidden, d.hidden_by_reread AS listed, a.province FROM diver d JOIN diver_alias a ON a.diver_id = d.id WHERE a.normalized = 'ROY, ANA' ORDER BY a.province",
      ),
    ).toEqual([
      { hidden: 1, listed: 1, province: "ON" },
      { hidden: 1, listed: 0, province: "QC" },
    ]);
  });

  test("a new namesake of a hidden athlete in another province is hidden too", async () => {
    await worker.db
      .prepare(
        "UPDATE diver SET hidden = 1 WHERE id = (SELECT diver_id FROM diver_alias WHERE normalized = 'GAGNON, LEA')",
      )
      .run();
    await store(
      "d",
      meetOf("Spring Invitational", "Calgary, Alberta", [["GAGNON, Lea", "ALBERTACLUB"]]),
    );
    expect(
      await rows(
        "SELECT d.hidden FROM diver d JOIN diver_alias a ON a.diver_id = d.id WHERE a.normalized = 'GAGNON, LEA' AND a.province = 'AB'",
      ),
    ).toEqual([{ hidden: 1 }]);
  });

  test("a club printed after its tier mark keeps its home province", async () => {
    await store("f", meetOf("Tier Invitational", "Etobicoke, Ontario", [["ROY, Tia", "T1 CAMO"]]));
    expect(await rows("SELECT province FROM diver_alias WHERE normalized = 'ROY, TIA'")).toEqual([
      { province: "QC" },
    ]);
    expect(await rows("SELECT province FROM club WHERE code = 'CAMO'")).toEqual([
      { province: "QC" },
    ]);
  });
});

describe("children who share a name", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let parent: Record<string, string>;
  let owner: Record<string, string>;

  const read = (hash: string, booklet: ParsedBooklet, parserVersion = "1.12.0") =>
    storeBookletAtomic(
      worker.db,
      { url: URL_UNTOLD, sha256: hash.repeat(64), fetchedAt: "", parserVersion },
      booklet,
      { reread: parserVersion !== "1.12.0" },
    );
  const rows = async <T>(sql: string): Promise<T[]> =>
    (await worker.db.prepare(sql).all<T>()).results;
  const pages = () =>
    rows<{ club: string; diver_id: string }>(
      "SELECT en.raw_club AS club, ed.diver_id FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id ORDER BY en.id",
    );
  const athletes = async (q: string) => {
    const res = await worker.fetch(`/api/v1/athletes?q=${q}`, { headers: parent });
    return ((await res.json()) as { athletes: Array<{ name: string }> }).athletes.map(
      (a) => a.name,
    );
  };

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("namesake-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    owner = { "cf-access-jwt-assertion": await jwtIssuer.signToken() };
    parent = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
    };
    await read("a", meetOf("Coupe Agami", "Brossard, Qc", [["CÔTÉ, Léa", "CAMO"]]));
    await read("b", meetOf("Coupe Printemps", "Laval, Qc", [["CÔTÉ, Léa", "PCDC"]]));
    await read("c", meetOf("Coupe Automne", "Laval, Qc", [["CÔTÉ, Léa", "CAMO"]]));
    await worker.db.prepare("UPDATE meet SET published = 1").run();
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test("two clubs are two records, offered to the owner; a club's own diver stays one", async () => {
    const stored = await pages();
    const camo = stored.filter((r) => r.club === "CAMO").map((r) => r.diver_id);
    expect(camo).toHaveLength(2);
    expect(new Set(camo).size).toBe(1);
    expect(stored.find((r) => r.club === "PCDC")?.diver_id).not.toBe(camo[0]);
    expect(await rows("SELECT status FROM merge_candidate")).toEqual([{ status: "open" }]);
  });

  test("a re-read keeps a team result with the diver's own, and hiding covers the namesake", async () => {
    const booklet = () => {
      const b = meetOf("Coupe Équipe", "Laval, Qc", [["ROUX, Mia", "CAMO"]]);
      b.events.push({
        ...meetOf("Coupe Équipe", "Laval, Qc", [["ROUX, Mia", "Équipe 1"]]).events[0],
        line: 20,
        apparatus: "team",
      });
      return b;
    };
    await read("e", booklet());
    const before = await pages();
    const changed = booklet();
    changed.events[0].entries[0].total = 41;
    changed.events[1].entries[0].total = 43;
    await read("e", changed, "1.13.0");
    expect(await pages()).toEqual(before);

    await read("f", meetOf("Coupe Gatineau", "Laval, Qc", [["ROUX, Mia", "PCDC"]]));
    const [{ diver_id }] = await rows<{ diver_id: string }>(
      "SELECT diver_id FROM diver_alias WHERE normalized = 'ROUX, MIA' LIMIT 1",
    );
    const res = await worker.fetch(`/admin/api/divers/${diver_id}/hide`, {
      method: "POST",
      headers: { ...owner, "content-type": "application/json", origin: worker.url.origin },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(
      await rows(
        "SELECT d.hidden FROM diver d JOIN diver_alias a ON a.diver_id = d.id WHERE a.normalized = 'ROUX, MIA'",
      ),
    ).toEqual([{ hidden: 1 }, { hidden: 1 }]);
  });

  test("a re-read gives a newly read result of another club or age to another diver", async () => {
    const booklet = (extra: Array<[string, string]>) => {
      const b = meetOf("Coupe Relecture", "Laval, Qc", [["PARE, Zoe", "CAMO"], ...extra]);
      for (const entry of b.events[0].entries) entry.group = "E - Group";
      return b;
    };
    await read("9", booklet([]));
    const read2 = booklet([["PARE, Zoe", "TDA,WINDSOR"]]);
    read2.events.push({
      ...meetOf("Coupe Relecture", "Laval, Qc", [["PARE, Zoe", "CAN"]]).events[0],
      line: 20,
    });
    await read("9", read2, "1.13.0");
    expect(
      await rows(
        "SELECT COUNT(DISTINCT ed.diver_id) AS divers FROM entry_diver ed JOIN diver_alias a ON a.id = ed.alias_id WHERE a.normalized = 'PARE, ZOE'",
      ),
    ).toEqual([{ divers: 3 }]);
  });

  test("a re-read gives a partner's club no hold on the diver", async () => {
    const booklet = (extra: boolean) => {
      const b = meetOf("Coupe Duo", "Laval, Qc", [
        ["LEDUC, Ema", "CAMO"],
        ["LEDUC, Ema", "CAMO,PCDC"],
      ]);
      if (extra) {
        b.events.push({
          ...meetOf("Coupe Duo", "Laval, Qc", [["LEDUC, Ema", "PCDC"]]).events[0],
          line: 20,
        });
      }
      return b;
    };
    await read("8", booklet(false));
    await read("8", booklet(true), "1.13.0");
    expect(
      await rows(
        "SELECT COUNT(DISTINCT ed.diver_id) AS divers FROM entry_diver ed JOIN diver_alias a ON a.id = ed.alias_id WHERE a.normalized = 'LEDUC, EMA'",
      ),
    ).toEqual([{ divers: 2 }]);
  });

  test("a re-read gives a newly read pair of two namesakes' clubs to neither", async () => {
    const booklet = (extra: Array<[string, string]>) =>
      meetOf("Coupe Deux", "Laval, Qc", [["GIRARD, Lou", "CAMO"], ...extra]);
    await read("6", booklet([]));
    await read("7", meetOf("Coupe Trois", "Laval, Qc", [["GIRARD, Lou", "PCDC"]]));
    await read("6", booklet([["GIRARD, Lou", "CAMO,PCDC"]]), "1.13.0");
    expect(
      await rows(
        "SELECT COUNT(DISTINCT ed.diver_id) AS divers FROM entry_diver ed JOIN diver_alias a ON a.id = ed.alias_id WHERE a.normalized = 'GIRARD, LOU'",
      ),
    ).toEqual([{ divers: 3 }]);
    // Both namesakes against each other, and the pair against each of them.
    expect(
      await rows(
        "SELECT COUNT(*) AS offered FROM merge_candidate c JOIN diver_alias a ON a.id = c.alias_a WHERE a.normalized = 'GIRARD, LOU' AND c.status = 'open'",
      ),
    ).toEqual([{ offered: 3 }]);
  });

  test("a re-read that reads a club differently never gives the pair to the other namesake", async () => {
    const booklet = (...clubs: string[]) =>
      meetOf(
        "Coupe Quatre",
        "Laval, Qc",
        clubs.map((club): [string, string] => ["ROCHON, Eve", club]),
      );
    await read("4", booklet("MUSTA"));
    await read("5", meetOf("Coupe Cinq", "Laval, Qc", [["ROCHON, Eve", "PCDC"]]));
    await read("4", booklet("MUSTANG", "MUSTANG,PCDC"), "1.13.0");
    const stored = await rows<{ club: string; diver_id: string }>(
      "SELECT en.raw_club AS club, ed.diver_id FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id JOIN diver_alias a ON a.id = ed.alias_id WHERE a.normalized = 'ROCHON, EVE'",
    );
    expect(stored).toHaveLength(3);
    expect(new Set(stored.map((r) => r.diver_id)).size).toBe(3);
  });

  test("a namesake's result stays on its page when its club is read as none", async () => {
    const booklet = (second: string) =>
      meetOf("Coupe Six", "Laval, Qc", [
        ["MOREL, Ida", "CAMO"],
        ["MOREL, Ida", second],
      ]);
    await read("3", booklet("PCDC"));
    const before = (await pages()).map((r) => r.diver_id);
    await read("3", booklet("CAN"), "1.13.0");
    expect((await pages()).map((r) => r.diver_id)).toEqual(before);
  });

  test("a re-read never keeps another club's result on a diver because the score is the same", async () => {
    const booklet = (second: string) => {
      const b = meetOf("Coupe Sept", "Laval, Qc", [
        ["BLAIS, Noa", "CAMO"],
        ["BLAIS, Noa", second],
      ]);
      const boys = meetOf("Coupe Sept", "Laval, Qc", [["BLAIS, Noa", "TDA"]]).events[0];
      b.events.push({ ...boys, line: 20, sex: "M" });
      return b;
    };
    const divers = async () =>
      rows<{ divers: number }>(
        "SELECT COUNT(DISTINCT ed.diver_id) AS divers FROM entry_diver ed JOIN diver_alias a ON a.id = ed.alias_id WHERE a.normalized = 'BLAIS, NOA'",
      );
    await read("2", booklet("CAN"));
    expect(await divers()).toEqual([{ divers: 2 }]);
    await read("2", booklet("PCDC"), "1.13.0");
    expect(await divers()).toEqual([{ divers: 3 }]);
  });

  test("a re-read leaves every result on the page it was on", async () => {
    const before = await pages();
    const booklet = meetOf("Coupe Printemps", "Laval, Qc", [["CÔTÉ, Léa", "PCDC"]]);
    booklet.events[0].entries[0].total = 42;
    await read("b", booklet, "1.13.0");
    expect(await pages()).toEqual(before);
  });

  test("the short-name switch cuts an under-14's name, in search too; off, names are whole", async () => {
    await read("d", meetOf("Coupe Hiver", "Laval, Qc", [["ROY, Ana", "CAMO"]]));
    await worker.db.batch([
      worker.db.prepare("UPDATE meet SET published = 1"),
      worker.db.prepare(
        "UPDATE entry SET group_name = 'D - Group' WHERE id IN (SELECT entry_id FROM entry_diver WHERE raw_name = 'ROY, Ana')",
      ),
      worker.db.prepare("UPDATE data_version SET version = version + 1"),
    ]);
    expect(await athletes("roy")).toEqual(["ROY, Ana"]);
    await worker.db.prepare("UPDATE name_display SET short_under14 = 1").run();
    expect(await athletes("roy")).toEqual([]);
    expect(await athletes("ana")).toEqual(["Ana R."]);
    // An A-group diver is 14 or older.
    expect(await athletes("cote")).toHaveLength(2);
  });
});

describe("a record whose stored sex is not its results'", () => {
  // The province split (migration 0023) gave both records of a split the old record's sex.
  test.each([
    ["F", "M", "its own next result"],
    ["X", "F", "a namesake of the other sex"],
  ] as const)("stored %s over %s results decides %s by the results", async (stored, next) => {
    resetWorkerBundleCache();
    const jwtIssuer = await createTestJwtIssuer("sex-aud");
    const worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    const read = (hash: string, sex: "F" | "M") => {
      const booklet = meetOf("Coupe Agami", "Brossard, Qc", [["ROY, Kim", "CAMO"]]);
      booklet.events[0].sex = sex;
      // Two meets, not one file's results printed twice.
      booklet.events[0].entries[0].total = hash === "a" ? 100 : 101;
      return storeBookletAtomic(
        worker.db,
        { url: URL_UNTOLD, sha256: hash.repeat(64), fetchedAt: "", parserVersion: "1.12.0" },
        booklet,
      );
    };
    const divers = async () =>
      (await worker.db.prepare("SELECT DISTINCT diver_id FROM entry_diver").all()).results.length;
    try {
      // The first result is a man's when the record was copied as a woman's, and a woman's when
      // the record was copied as both.
      const first = stored === "F" ? "M" : "F";
      await read("a", first);
      await worker.db.prepare("UPDATE diver SET sex = ?1").bind(stored).run();
      const shown = await worker.fetch("/admin/api/divers?q=ROY", {
        headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken() },
      });
      expect(await shown.json()).toMatchObject({ divers: [{ sex: first }] });
      await read("b", next);
      expect(await divers()).toBe(next === first ? 1 : 2);
    } finally {
      jwtIssuer.close();
      await worker.dispose();
    }
  });
});

describe("results of another province's meets", () => {
  test("stay off a known diver's page, then follow their own record until the owner joins them", async () => {
    resetWorkerBundleCache();
    // Merging on, so the route's refusal below is the province rule's, not the switch's.
    const worker = await createTestWorker({ ingestToken: "t", autoMerge: "on" });
    const read = (hash: string, booklet: ParsedBooklet) =>
      storeBookletAtomic(
        worker.db,
        { url: URL_UNTOLD, sha256: hash.repeat(64), fetchedAt: "", parserVersion: "1.12.0" },
        booklet,
      );
    const diversOf = async (meet: string) =>
      (
        await worker.db
          .prepare(
            `SELECT ed.diver_id FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id
               JOIN event e ON e.id = en.event_id JOIN meet m ON m.id = e.meet_id
             WHERE m.slug = ?1`,
          )
          .bind(meet.repeat(64))
          .all<{ diver_id: string }>()
      ).results.map((r) => r.diver_id);
    const meet = (name: string, venue: string) => meetOf(name, venue, [["ROY, Kim", "CAMO"]]);
    try {
      await read("a", meet("Coupe Agami", "Brossard, Qc"));
      await read("b", meet("Summer Provincials", "Etobicoke, Ontario"));
      await read("c", meet("Spring Provincials", "Etobicoke, Ontario"));
      await read("d", meet("Coupe Automne", "Laval, Qc"));
      const [quebec] = await diversOf("a");
      const [ontario] = await diversOf("b");
      expect(ontario).not.toBe(quebec);
      expect(await diversOf("c")).toEqual([ontario]);
      expect(await diversOf("d")).toEqual([quebec]);
      const candidates = await worker.db.prepare("SELECT status FROM merge_candidate").all();
      expect(candidates.results).toEqual([{ status: "open" }]);

      // The pair's alias has lost its results to another spelling: the reconcile pass still reads
      // the pair on both divers, so it cannot merge them.
      const [held] = (
        await worker.db
          .prepare("SELECT DISTINCT alias_id FROM entry_diver WHERE diver_id = ?1")
          .bind(quebec)
          .all<{ alias_id: string }>()
      ).results;
      await worker.db.batch([
        worker.db.prepare(
          `INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province)
           SELECT 'other', diver_id, raw_name, 'ROY, KIMM', province FROM diver_alias
           WHERE id = '${held?.alias_id}'`,
        ),
        worker.db.prepare(
          `UPDATE entry_diver SET alias_id = 'other' WHERE alias_id = '${held?.alias_id}'`,
        ),
      ]);
      const state = await worker.fetch("/api/ingest/state?dedup=1", {
        headers: { authorization: "Bearer t" },
      });
      const { candidatePairs } = (await state.json()) as {
        candidatePairs: Array<{ aliasA: string; aliasB: string }>;
      };
      const ontarioAlias = (
        await worker.db
          .prepare("SELECT alias_id FROM entry_diver WHERE diver_id = ?1")
          .bind(ontario)
          .first<{ alias_id: string }>()
      )?.alias_id;
      expect(candidatePairs.map((p) => [p.aliasA, p.aliasB].sort())).toEqual([
        ["other", ontarioAlias].sort(),
      ]);

      // A result that prints no club of its own follows the record that has dived in the province.
      await read("e", meetOf("Coupe Printemps", "Laval, Qc", [["ROY, Kim", "CAN"]]));
      expect(await diversOf("e")).toEqual([quebec]);

      // Two spellings of one name, one seen only in Quebec and one only in Ontario: the reconcile
      // pass leaves them to the owner.
      await read("f", meetOf("Coupe Hiver", "Laval, Qc", [["CÔTÉ, Anne Marie", "CAMO"]]));
      await read(
        "9",
        meetOf("Fall Provincials", "Etobicoke, Ontario", [["CÔTÉ, Anne-Marie", "CAMO"]]),
      );
      const spellings = await worker.db
        .prepare("SELECT id FROM diver_alias WHERE raw_name LIKE 'CÔTÉ%'")
        .all<{ id: string }>();
      const [first, second] = spellings.results.map((a) => a.id).sort();
      const merged = await worker.fetch("/api/ingest/merges", {
        method: "POST",
        headers: { authorization: "Bearer t", "content-type": "application/json" },
        body: JSON.stringify({ pairs: [{ aliasA: first, aliasB: second }] }),
      });
      expect(await merged.json()).toMatchObject({
        results: [{ status: "skipped", reason: "doubt" }],
      });

      // A synchro pair naming the club goes to the record that has dived in the province.
      await read("8", meetOf("Coupe Été", "Laval, Qc", [["ROY, Kim", "CAMO,PCDC"]]));
      expect(await diversOf("8")).toEqual([quebec]);

      // At a national meet, a result without a club cannot choose between namesakes of two homes.
      await read("7", meetOf("Coupe Sud", "Laval, Qc", [["LAVOIE, Max", "CAMO"]]));
      await read("6", meetOf("Winter Provincials", "Etobicoke, Ontario", [["LAVOIE, Max", "TDA"]]));
      await read(
        "5",
        meetOf("Senior National Championships", "Regina, SK", [["LAVOIE, Max", "CAN"]]),
      );
      const [national] = await diversOf("5");
      expect([...(await diversOf("7")), ...(await diversOf("6"))]).not.toContain(national);
    } finally {
      await worker.dispose();
    }
  });
});

describe("the public switch", () => {
  test("a province it lists opens to every account, the others stay the owner's", async () => {
    const jwtIssuer = await createTestJwtIssuer("province-list-aud");
    const worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      provincesPublic: "ON, MB",
    });
    try {
      const res = await worker.fetch("/api/v1/info", {
        headers: {
          "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
        },
      });
      expect(((await res.json()) as { provinces: string[] }).provinces).toEqual(["QC", "ON", "MB"]);
    } finally {
      jwtIssuer.close();
      await worker.dispose();
    }
  });
  test("on, every account may read every province", async () => {
    const jwtIssuer = await createTestJwtIssuer("province-on-aud");
    const worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      provincesPublic: "all",
    });
    try {
      const res = await worker.fetch("/api/v1/info", {
        headers: {
          "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
        },
      });
      expect(((await res.json()) as { provinces: string[] }).provinces).toEqual([...PROVINCES]);
    } finally {
      jwtIssuer.close();
      await worker.dispose();
    }
  });
});

describe("meets published before provinces", () => {
  test("stay visible to everyone; another province's meet published later is the owner's only", async () => {
    resetWorkerBundleCache();
    const jwtIssuer = await createTestJwtIssuer("kept-aud");
    const worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
      migrationsThrough: "0018_test_mail.sql",
    });
    try {
      const owner = { "cf-access-jwt-assertion": await jwtIssuer.signToken() };
      const parent = {
        "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
      };
      const run = (sql: string, ...values: unknown[]) =>
        worker.db
          .prepare(sql)
          .bind(...values)
          .run();
      const [shown, unshown, later, moved] = ["a", "b", "c", "d"].map((c) => c.repeat(64));
      // The last meet names no place, so it is Quebec's until a re-read finds one.
      for (const [sha, name, venue, published] of [
        [shown, "Polar Bear Winter Provincials", "Winnipeg, MB", 1],
        [unshown, "Manitoba Spring Provincials", "Winnipeg, MB", 0],
        [moved, "Fall Open", "", 1],
      ] as const) {
        await run(
          "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?1, ?2, ?1, '', 'iss_booklet', '1.12.0', 'ingested', '', '[]')",
          sha,
          URL_UNTOLD,
        );
        await run(
          "INSERT INTO meet (id, slug, name, venue, start_date, source_file_id, published) VALUES (?1, ?1, ?2, ?3, '2026-10-03', ?1, ?4)",
          sha,
          name,
          venue,
          published,
        );
        await run("INSERT INTO meet_source (meet_id, source_file_id) VALUES (?1, ?1)", sha);
      }
      await run(
        "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group) VALUES ('e', ?1, 0, 1, 't', 'A')",
        shown,
      );
      const diver = "11111111-1111-4111-8111-111111111111";
      await run("INSERT INTO diver (id, display_name, sex) VALUES (?1, 'OLD, Sam', 'F')", diver);
      await run(
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES (?1, ?1, 'OLD, Sam', 'OLD, SAM')",
        diver,
      );
      await run(
        "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, raw_club, total, status) VALUES ('n', 'e', 0, 1, 'A', 'REV', 1, 'ranked')",
      );
      await run(
        "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('n', 0, ?1, ?1, 'OLD, Sam')",
        diver,
      );

      await applyMigration(worker.db, "0020_province.sql");
      await applyMigration(worker.db, "0021_namesakes.sql");
      await applyMigration(worker.db, "0022_short_names.sql");
      await storeBookletAtomic(
        worker.db,
        { url: URL_UNTOLD, sha256: later, fetchedAt: "", parserVersion: "1.12.0" },
        meetOf("Manitoba Summer Provincials", "Winnipeg, MB", [["NEW, Pat", "REV"]]),
      );
      await storeBookletAtomic(
        worker.db,
        { url: URL_UNTOLD, sha256: moved, fetchedAt: "", parserVersion: "1.13.0" },
        meetOf("Fall Open", "Ottawa, Ontario", [["NEW, Lou", "TDA"]]),
        { reread: true },
      );
      await run("UPDATE meet SET published = 1 WHERE slug IN (?1, ?2)", unshown, later);

      const read = async (path: string, headers: Record<string, string>) => {
        const res = await worker.fetch(path, { headers });
        return { status: res.status, body: (await res.json()) as Record<string, never> };
      };
      const names = async (path: string, headers: Record<string, string>) =>
        ((await read(path, headers)).body.meets as Array<{ name: string }>).map((m) => m.name);

      const before = ["Fall Open", "Polar Bear Winter Provincials"];
      expect((await names("/api/v1/meets", parent)).sort()).toEqual(before);
      expect((await read(`/api/v1/meets/${shown}`, parent)).status).toBe(200);
      expect((await read(`/api/v1/meets/${moved}`, parent)).status).toBe(200);
      expect(await names("/api/v1/meets?province=ON", owner)).toEqual(["Fall Open"]);
      expect((await read(`/api/v1/athletes/${diver}`, parent)).status).toBe(200);
      for (const id of [unshown, later]) {
        expect((await read(`/api/v1/meets/${id}`, parent)).status).toBe(404);
      }
      expect((await names("/api/v1/meets?province=MB", owner)).sort()).toEqual([
        "Manitoba Spring Provincials",
        "Manitoba Summer Provincials",
        "Polar Bear Winter Provincials",
      ]);
      expect((await names("/api/v1/meets", owner)).sort()).toEqual(before);
    } finally {
      jwtIssuer.close();
      await worker.dispose();
    }
  });
});

describe("undoing a merge made after migration 0023", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let split: string;

  const post = async (path: string, body: unknown) =>
    worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": await jwtIssuer.signToken(),
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify(body),
    });
  const all = async (sql: string) => (await worker.db.prepare(sql).all()).results;
  /** Who holds which result and name, and which pairs are offered. */
  const stored = async () => ({
    divers: await all("SELECT id, display_name, sex, hidden, province FROM diver ORDER BY id"),
    aliases: await all("SELECT id, diver_id FROM diver_alias ORDER BY id"),
    results: await all(
      "SELECT entry_id, diver_id, alias_id FROM entry_diver ORDER BY entry_id, position",
    ),
    pairs: await all(
      "SELECT alias_a, alias_b, status FROM merge_candidate ORDER BY alias_a, alias_b",
    ),
  });

  beforeAll(async () => {
    jwtIssuer = await createTestJwtIssuer("split-undo-aud");
    worker = await createTestWorker({
      migrationsThrough: "0022_short_names.sql",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    const statements = ["QC", "ON"].flatMap((province) => [
      `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES ('${province}', '${province}', '${province}', '', 'iss_booklet', '1.12.0', 'ingested', '', '[]')`,
      `INSERT INTO meet (id, slug, name, source_file_id, province) VALUES ('${province}', '${province}', '${province}', '${province}', '${province}')`,
      `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group) VALUES ('${province}', '${province}', 0, 1, 't', 'A')`,
      `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES ('${province}', '${province}', 0, 1, 'A', 1, 'ranked')`,
    ]);
    statements.push(
      "INSERT INTO diver (id, display_name, sex, hidden, province) VALUES ('known', 'ROY, Kim', 'F', 0, 'QC')",
      "INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province) VALUES ('ka', 'known', 'ROY, Kim', 'ROY, KIM', 'QC')",
      "INSERT INTO diver (id, display_name, sex, hidden, province) VALUES ('unrelated', 'CÔTÉ, Sam', 'F', 0, 'QC')",
      "INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province) VALUES ('ua', 'unrelated', 'CÔTÉ, Sam', 'COTE, SAM', 'QC')",
      "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('QC', 0, 'known', 'ka', 'ROY, Kim')",
      "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('ON', 0, 'known', 'ka', 'ROY, Kim')",
      // A merge from before the split: the merges below are numbered after it.
      `INSERT INTO diver_merge_undo (resolution_key, merged_at, kept_id, discarded_id, discarded_name,
         discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
       VALUES ('k', '', 'unrelated', 'gone', 'CÔTÉ, Sam', 'F', 0, 'F', 0, '[]', '[]')`,
    );
    await worker.db.batch(statements.map((sql) => worker.db.prepare(sql)));
    await applyMigration(worker.db, "0023_province_links.sql");
    split =
      (await worker.db
        .prepare("SELECT diver_id FROM entry_diver WHERE entry_id = 'ON'")
        .first<string>("diver_id")) ?? "";
    expect(split).not.toBe("known");
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test.each([
    ["its split record", () => split],
    ["an unrelated diver", () => "unrelated"],
  ])("the old record merged into %s comes back without the split's results", async (_, keep) => {
    const before = await stored();
    expect((await post("/admin/api/divers/known/merge", { keepDiverId: keep() })).status).toBe(200);
    const merge = await worker.db
      .prepare("SELECT max(id) AS id FROM diver_merge_undo")
      .first<number>("id");
    expect((await post(`/admin/api/merges/${merge}/undo`, {})).status).toBe(200);
    expect(await stored()).toEqual(before);
  });
});

describe("migration 0023 on stored links", () => {
  test("another province's results leave a known diver's record for one of their own", async () => {
    const jwtIssuer = await createTestJwtIssuer("split-aud");
    const worker = await createTestWorker({
      migrationsThrough: "0022_short_names.sql",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    try {
      // 'known' has Quebec results, Ontario ones (one meet public before provinces), Manitoba and
      // Saskatchewan ones; 'away' has Ontario and Manitoba ones only, and is hidden.
      const meets: Array<[string, Province, 0 | 1]> = [
        ["qc", "QC", 0],
        ["on", "ON", 0],
        ["kept", "ON", 1],
        ["on2", "ON", 0],
        ["mb", "MB", 0],
        ["sk", "SK", 0],
      ];
      const statements = meets.flatMap(([id, province, kept]) => [
        `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES ('${id}', '${id}', '${id}', '', 'iss_booklet', '1.12.0', 'ingested', '', '[]')`,
        `INSERT INTO meet (id, slug, name, source_file_id, province, kept_public) VALUES ('${id}', '${id}', '${id}', '${id}', '${province}', ${kept})`,
        `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group) VALUES ('${id}', '${id}', 0, 1, 't', 'A')`,
      ]);
      statements.push(
        "INSERT INTO diver (id, display_name, sex, hidden, province) VALUES ('known', 'ROY, Kim', 'F', 0, 'QC')",
        "INSERT INTO diver (id, display_name, sex, hidden, province) VALUES ('away', 'CÔTÉ, Sam', 'M', 1, 'ON')",
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province) VALUES ('ka', 'known', 'ROY, Kim', 'ROY, KIM', 'QC')",
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province) VALUES ('aw', 'away', 'CÔTÉ, Sam', 'COTE, SAM', 'ON')",
        // The owner once refused that 'known' is this namesake, and once merged a spelling into it.
        "INSERT INTO diver (id, display_name, sex, hidden, province) VALUES ('other', 'ROY, Kim', 'F', 0, 'QC')",
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province) VALUES ('zz', 'other', 'ROY, Kim', 'ROY, KIM', 'QC')",
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES ('no', 'ka', 'zz', 1, 'rejected')",
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province) VALUES ('kb', 'known', 'ROY, Kym', 'ROY, KYM', 'QC')",
        `INSERT INTO diver_merge_undo (resolution_key, merged_at, kept_id, discarded_id, discarded_name,
           discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
         VALUES ('k', '', 'known', 'gone', 'ROY, Kym', 'F', 0, 'F', 0, '["kb"]', '[]')`,
      );
      const results: Array<[string, string, string]> = [
        ["qc", "known", "ka"],
        ["on", "known", "ka"],
        ["kept", "known", "ka"],
        ["on", "away", "aw"],
        ["on2", "away", "aw"],
        ["mb", "away", "aw"],
        ["mb", "known", "ka"],
        ["sk", "known", "ka"],
        ["on2", "known", "ka"],
        ["mb", "known", "kb"],
      ];
      for (const [i, [meet, diver, alias]] of results.entries()) {
        statements.push(
          `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES ('r${i}', '${meet}', ${i}, 1, 'A', 1, 'ranked')`,
          `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('r${i}', 0, '${diver}', '${alias}', 'x')`,
        );
      }
      // The Ontario and Saskatchewan results are an Alberta club's, once printed after a tier mark.
      statements.push(
        "INSERT INTO club (id, code, name, province) VALUES ('c', 'CALGARY', 'CALGARY', 'AB')",
        "INSERT INTO club_alias (club_id, raw_code, normalized, province) VALUES ('c', 'CALGARY', 'CALGARY', 'AB')",
        "UPDATE entry SET club_id = 'c', raw_club = 'T1 CALGARY' WHERE id IN ('r1', 'r7')",
      );
      await worker.db.batch(statements.map((sql) => worker.db.prepare(sql)));

      await applyMigration(worker.db, "0023_province_links.sql");

      const all = async <T>(sql: string) => (await worker.db.prepare(sql).all<T>()).results;
      const links = await all<{ meet: string; diver: string; alias: string; owner: string }>(
        `SELECT en.event_id AS meet, ed.diver_id AS diver, ed.alias_id AS alias, a.diver_id AS owner
         FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id
           JOIN diver_alias a ON a.id = ed.alias_id ORDER BY en.id`,
      );
      expect(links.every((l) => l.owner === l.diver)).toBe(true);
      const [qc, on, kept, awayOn, awayOn2, awayMb, mb, sk, laterOn, spelled] = links;
      // Quebec results stay; each other province's moved to a record of its own, whole, the meet
      // public before provinces with it.
      expect(qc.diver).toBe("known");
      expect([kept.diver, laterOn.diver]).toEqual([on.diver, on.diver]);
      expect(spelled.diver).toBe(mb.diver);
      expect(new Set([on.diver, mb.diver, sk.diver, "known"]).size).toBe(4);
      // A new record's home is its listed club's, else its meet's province, under which the next
      // booklet finds it.
      expect(
        await all(
          `SELECT home, alias FROM (
             SELECT DISTINCT d.id, d.province AS home, a.province AS alias FROM diver d
               JOIN diver_alias a ON a.diver_id = d.id
             WHERE d.id IN ('${on.diver}', '${mb.diver}', '${sk.diver}')
           ) ORDER BY 1`,
        ),
      ).toEqual([
        { home: "AB", alias: "AB" },
        { home: "AB", alias: "AB" },
        { home: "MB", alias: "MB" },
      ]);
      // A record with no Quebec result keeps its home province's.
      expect([awayOn.diver, awayOn2.diver]).toEqual(["away", "away"]);
      expect(awayMb.diver).not.toBe("away");
      expect(await all(`SELECT hidden FROM diver WHERE id IN ('away', '${awayMb.diver}')`)).toEqual(
        [{ hidden: 1 }, { hidden: 1 }],
      );
      // Each pair by its two divers: the new records are offered, and the refusal follows them.
      const pairs = await all<{ status: string; a: string; b: string }>(
        `SELECT c.status, a.diver_id AS a, b.diver_id AS b FROM merge_candidate c
           JOIN diver_alias a ON a.id = c.alias_a JOIN diver_alias b ON b.id = c.alias_b`,
      );
      expect([...new Set(pairs.map((p) => `${p.status} ${[p.a, p.b].sort()}`))].sort()).toEqual(
        [
          ...[
            ["known", on.diver],
            ["known", mb.diver],
            ["known", sk.diver],
            [on.diver, sk.diver],
            ["away", awayMb.diver],
          ].map((pair) => `open ${pair.sort()}`),
          ...[
            ["other", "known"],
            ["other", on.diver],
            ["other", mb.diver],
            ["other", sk.diver],
          ].map((pair) => `rejected ${pair.sort()}`),
        ].sort(),
      );

      // Undoing the older merge still gives the spelling's diver the result the split moved.
      const undo = await worker.fetch("/admin/api/merges/1/undo", {
        method: "POST",
        headers: {
          "cf-access-jwt-assertion": await jwtIssuer.signToken(),
          "content-type": "application/json",
          origin: worker.url.origin,
        },
        body: "{}",
      });
      expect(undo.status).toBe(200);
      expect(
        await all(
          `SELECT ed.diver_id AS diver, a.diver_id AS owner FROM entry_diver ed
             JOIN diver_alias a ON a.id = ed.alias_id WHERE ed.entry_id = 'r9'`,
        ),
      ).toEqual([{ diver: "gone", owner: "gone" }]);
      // No pair is left inside the restored diver, and the split record is offered to both.
      const after = await all<{ a: string; b: string }>(
        `SELECT a.diver_id AS a, b.diver_id AS b FROM merge_candidate c
           JOIN diver_alias a ON a.id = c.alias_a JOIN diver_alias b ON b.id = c.alias_b
         WHERE c.status = 'open'`,
      );
      expect(after.filter((pair) => pair.a === pair.b)).toEqual([]);
      expect(after.map((pair) => `${[pair.a, pair.b].sort()}`)).toEqual(
        expect.arrayContaining([`${["known", mb.diver].sort()}`, `${["gone", mb.diver].sort()}`]),
      );
      expect(await all("SELECT * FROM pragma_foreign_key_check")).toEqual([]);
    } finally {
      jwtIssuer.close();
      await worker.dispose();
    }
  });
});

describe("migration 0023 on a meet public before provinces", () => {
  test("leaves no page with two provinces, and both pages stay readable", async () => {
    resetWorkerBundleCache();
    const jwtIssuer = await createTestJwtIssuer("apart-aud");
    const worker = await createTestWorker({
      migrationsThrough: "0022_short_names.sql",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    try {
      // One name under two clubs: perhaps two children. Both meets were public before provinces.
      const statements = [
        ["qc", "QC", "SRI"],
        ["on", "ON", "TDA"],
      ].flatMap(([id, province, club]) => [
        `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES ('${id}', '${id}', '${id}', '', 'iss_booklet', '1.12.0', 'ingested', '', '[]')`,
        `INSERT INTO meet (id, slug, name, source_file_id, province, kept_public, published) VALUES ('${id}', '${id}', '${id}', '${id}', '${province}', 1, 1)`,
        `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group) VALUES ('${id}', '${id}', 0, 1, 't', 'A')`,
        `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, raw_club, total, status) VALUES ('${id}', '${id}', 0, 1, 'A', '${club}', 1, 'ranked')`,
      ]);
      const known = "11111111-1111-4111-8111-111111111111";
      statements.push(
        `INSERT INTO diver (id, display_name, sex, province) VALUES ('${known}', 'B., A.', 'F', 'QC')`,
        `INSERT INTO diver_alias (id, diver_id, raw_name, normalized, province) VALUES ('ka', '${known}', 'B., A.', 'B., A.', 'QC')`,
        `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('qc', 0, '${known}', 'ka', 'B., A.')`,
        `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('on', 0, '${known}', 'ka', 'B., A.')`,
      );
      await worker.db.batch(statements.map((sql) => worker.db.prepare(sql)));

      await applyMigration(worker.db, "0023_province_links.sql");

      const all = async <T>(sql: string) => (await worker.db.prepare(sql).all<T>()).results;
      expect(
        await all(
          `SELECT ed.diver_id FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id
             JOIN event e ON e.id = en.event_id JOIN meet m ON m.id = e.meet_id
           GROUP BY ed.diver_id HAVING COUNT(DISTINCT m.province) > 1`,
        ),
      ).toEqual([]);
      const pairs = await all<{ status: string; a: string; b: string }>(
        `SELECT c.status, a.diver_id AS a, b.diver_id AS b FROM merge_candidate c
           JOIN diver_alias a ON a.id = c.alias_a JOIN diver_alias b ON b.id = c.alias_b`,
      );
      expect(pairs.map((p) => p.status)).toEqual(["open"]);
      const other = [pairs[0]?.a, pairs[0]?.b].find((id) => id !== known);

      // An account that is not the owner's still reads both results, one on each page.
      const parent = {
        "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
      };
      const meetsOf = async (id: string | undefined) => {
        const res = await worker.fetch(`/api/v1/athletes/${id}`, { headers: parent });
        const body = (await res.json()) as { results: Array<{ meet: { slug: string } }> };
        return body.results.map((r) => r.meet.slug);
      };
      expect(await meetsOf(known)).toEqual(["qc"]);
      expect(await meetsOf(other)).toEqual(["on"]);
    } finally {
      jwtIssuer.close();
      await worker.dispose();
    }
  });
});

describe("migrations 0020 and 0021 on stored rows", () => {
  // [meet name, venue, address]
  const MEETS: Array<[string, string, string]> = [
    ...BOOKLETS.map(([, file]): [string, string, string] => {
      const { meet } = parseIssBooklet(
        readFileSync(resolve(__dirname, "fixtures/provinces", `${file}.txt`), "utf-8"),
      );
      return [meet.name, meet.venue, URL_UNTOLD];
    }),
    ["2026 Junior Development National Championships", "Regina, SK", URL_UNTOLD],
    ["Coupe Canada de plongeon 2026", "Windsor, Ontario, Canada", URL_UNTOLD],
    ["Invitation", "Ottawa, Ontario", "https://www.plongeon.qc.ca/s/a.pdf"],
    ["Championnat provincial Espoir", "Terrebonne, 2026", URL_UNTOLD],
    ["2025 Marc LePoole Sting", "Victoria, Canada", URL_UNTOLD],
    ["Winter Meet", "", "https://diving.ca/x/Winter-Meet-St-Johns-NL.pdf"],
    ["Canada Cup/Coupe Canada", "Windsor, Ontario", URL_UNTOLD],
    ["St. John's Open", "Aquatic Centre", URL_UNTOLD],
    ["Winter Meet", "Aquatic Centre,BC", URL_UNTOLD],
    ["Autumn Meet", "", "https://diving.ca/ontario/Autumn%20Meet.pdf"],
    ["Autumn Meet", "", "https://diving.ca/x/Autumn%20Meet%20Regina.pdf"],
  ];

  test("0020 gives meets, clubs and divers the Worker's province; 0021 splits and joins no stored record", async () => {
    const worker = await createTestWorker({ migrationsThrough: "0018_test_mail.sql" });
    try {
      const run = (sql: string, ...values: unknown[]) =>
        worker.db
          .prepare(sql)
          .bind(...values)
          .run();
      for (const [i, [name, venue, url]] of MEETS.entries()) {
        const sha = String(i).padStart(64, "0");
        await run(
          "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?1, ?2, ?1, '', 'iss_booklet', '1.12.0', 'ingested', '', '[]')",
          sha,
          url,
        );
        await run(
          "INSERT INTO meet (id, slug, name, venue, source_file_id) VALUES (?1, ?1, ?2, ?3, ?4)",
          `m${i}`,
          name,
          venue,
          sha,
        );
      }
      // Every listed club, all dived at the first (Ontario) meet, plus one unlisted club; the
      // diver of the unlisted club also has an alias and a duplicate candidate to carry over.
      await run(
        "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group) VALUES ('e', 'm0', 0, 1, 't', 'A')",
      );
      const clubs = [...Object.values(CLUB_HOMES).flat(), "UNLISTED"];
      for (const [i, code] of clubs.entries()) {
        await run("INSERT INTO club (id, code, name) VALUES (?1, ?1, ?1)", code);
        await run(
          "INSERT INTO club_alias (club_id, raw_code, normalized) VALUES (?1, ?1, ?1)",
          code,
        );
        await run(
          "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, total, status) VALUES (?1, 'e', ?2, 1, 'A', ?1, ?1, 1, 'ranked')",
          code,
          i,
        );
      }
      for (const [diver, club] of [
        ["listed", "REGINA"],
        ["unlisted", "UNLISTED"],
      ]) {
        await run("INSERT INTO diver (id, display_name, sex) VALUES (?1, ?1, 'F')", diver);
        await run(
          "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES (?1, ?1, ?1, ?1)",
          diver,
        );
        await run(
          "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?1, 0, ?2, ?2, ?2)",
          club,
          diver,
        );
      }
      await run(
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES ('c', 'listed', 'unlisted', 1, 'open')",
      );

      await applyMigration(worker.db, "0020_province.sql");

      const all = async <T>(sql: string) => (await worker.db.prepare(sql).all<T>()).results;
      const meets = await all<{ id: string; province: string }>("SELECT id, province FROM meet");
      const provinceOf = new Map(meets.map((m) => [m.id, m.province]));
      expect(MEETS.map((_, i) => provinceOf.get(`m${i}`))).toEqual(
        MEETS.map(([name, venue, url]) => meetProvince({ name, venue }, url)),
      );
      const stored = await all<{ code: string; province: string }>(
        "SELECT c.code, c.province FROM club c JOIN club_alias a ON a.club_id = c.id AND a.province = c.province",
      );
      expect(new Map(stored.map((c) => [c.code, c.province]))).toEqual(
        new Map([
          ...Object.entries(CLUB_HOMES).flatMap(([p, codes]) =>
            codes.map((code): [string, string] => [code, p]),
          ),
          ["UNLISTED", "ON"],
        ]),
      );
      expect(
        await all(
          "SELECT d.id, d.province, a.province AS alias_province FROM diver d JOIN diver_alias a ON a.diver_id = d.id ORDER BY d.id",
        ),
      ).toEqual([
        { id: "listed", province: "SK", alias_province: "SK" },
        { id: "unlisted", province: "ON", alias_province: "ON" },
      ]);
      expect(await all("SELECT id FROM merge_candidate")).toEqual([{ id: "c" }]);
      expect(await all("SELECT * FROM pragma_foreign_key_check")).toEqual([]);

      const links = "SELECT entry_id, diver_id, alias_id FROM entry_diver ORDER BY entry_id";
      const before = await all(links);
      await applyMigration(worker.db, "0021_namesakes.sql");
      expect(await all(links)).toEqual(before);
      expect(await all("SELECT id FROM merge_candidate")).toEqual([{ id: "c" }]);
      expect(await all("SELECT * FROM pragma_foreign_key_check")).toEqual([]);
    } finally {
      await worker.dispose();
    }
  });
});
