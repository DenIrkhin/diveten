import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  type DuplicateDoubt,
  duplicateDoubts,
  type SideEntry,
} from "../worker/admin/duplicates.ts";
import {
  aliasIdOf,
  diverIdOf,
  type SeedDiver,
  seedStatements,
} from "./helpers/french-dedup-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

// Every name and club is made up.
const result = (over: Partial<SideEntry> = {}): SideEntry => ({
  aliasId: "alias",
  rawName: "LAMBRY, NOA",
  group: "C - Group",
  year: 2023,
  clubName: "Plongeon Val-Clair",
  ...over,
});

describe("why a merge is doubtful", () => {
  const doubtsOfNames = (a: string, b: string) => duplicateDoubts(a, b, [result()], [result()]);

  test("spelling is no doubt: accents, hyphens, apostrophes, doubled letters, reversed order", () => {
    for (const [a, b] of [
      ["LAMBRY, ÉLOÏSE", "LAMBRY, ELOISE"],
      ["LAMBRY, ANNE-LISE", "LAMBRY, ANNELISE"],
      ["D'ARGENT, MIA", "DARGENT, MIA"],
      ["LAMBRY, ANABELLE", "LAMBRY, ANNABELLE"],
      ["VERCHÈRES, NOËLLE", "NOELLE, VERCHERES"],
      ["Noëlle Verchères", "VERCHÈRES, NOËLLE"],
    ] as const) {
      expect([a, b, doubtsOfNames(a, b)]).toEqual([a, b, []]);
    }
  });

  test("tells a differing first name from a differing family name", () => {
    expect(doubtsOfNames("LAMBRY, ZOE", "LAMBRY, CHLOE")).toEqual(["first_names"]);
    // An accent printed as another letter can also be a sister's name.
    expect(doubtsOfNames("LAMBRY, LÉA", "LAMBRY, LIA")).toEqual(["first_names"]);
    expect(doubtsOfNames("LAMBRY, ZOE", "REDMOND, ZOE")).toEqual(["family_names"]);
    expect(doubtsOfNames("LAMBRY, ZOE", "REDMOND, CHLOE")).toEqual(["first_names", "family_names"]);
    expect(doubtsOfNames("Zoe Lambry", "Zoe Redmond")).toEqual(["first_names", "family_names"]);
  });

  test("names clubs and age groups only when both sides speak against one person", () => {
    const doubts = (a: Partial<SideEntry>, b: Partial<SideEntry>): DuplicateDoubt[] =>
      duplicateDoubts("LAMBRY, NOA", "LAMBRY, NOA", [result(a)], [result(b)]);
    expect(doubts({}, { clubName: "Cercle nautique" })).toEqual(["clubs"]);
    expect(doubts({}, { clubName: null })).toEqual([]);
    // A country printed where the club goes names none.
    expect(doubts({}, { clubName: "CAN" })).toEqual([]);
    // Nine or younger in 2023 cannot have dived in the 16-18 group in 2012.
    expect(doubts({ group: "E - Group" }, { group: "A - Group", year: 2012 })).toEqual(["ages"]);
    expect(doubts({ group: "C - Group" }, { group: "A - Group", year: 2028 })).toEqual([]);
  });
});

interface SideState {
  clubs: string[];
  ageGroups: Array<{ group: string; years: number[] }>;
}

interface State {
  counts: { open: number; held: number };
  held: State["candidates"];
  candidates: Array<{
    id: string;
    doubts: DuplicateDoubt[];
    aliasA: SideState & { name: string };
    aliasB: SideState & { name: string };
  }>;
  merges: Array<{
    keptName: string;
    discardedName: string;
    doubts: DuplicateDoubt[];
    kept: SideState;
    discarded: SideState;
  }>;
}

const CLUB_A = "Club aquatique d'Argentelle";
const CLUB_B = "Plongeon Val-Clair";
const CLUB_C = "Cercle nautique de Port-Neuf";

const diver = (
  n: number,
  name: string,
  meet: SeedDiver["entries"][number]["meet"],
  club: SeedDiver["entries"][number]["club"],
): SeedDiver => ({ n, name, sex: "F", entries: [{ meet, club }] });

const DIVERS: SeedDiver[] = [
  diver(1, "LAMBRY, ÉLOÏSE", "M2019", "A"),
  diver(2, "LAMBRY, ELOISE", "M2021", "A"),
  diver(3, "VERCHÈRES, ROSE", "M2021", "A"),
  diver(4, "VERCHÈRES, RITA", "M2023", "B"),
  diver(5, "DUVAL, NOA", "M2005", "C"),
  diver(6, "DUVAL, NOA", "M2026", "C"),
  diver(7, "LAMBRY, ELOÏSE", "M2023", "B"),
  diver(8, "PORT-ROY, ANNE-LISE", "M2019", "A"),
  diver(9, "PORTROY, ANNELISE", "M2021", "A"),
  diver(10, "ARGENT, LUCIE", "M2019", "A"),
  diver(11, "ARGENT, LOUISE", "M2021", "B"),
];

describe("the Duplicates page's data", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("duplicates-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    for (const statement of seedStatements(DIVERS)) await worker.db.prepare(statement).run();
    await worker.db.prepare("UPDATE entry SET group_name = 'A - Group' WHERE id = 'en-5-0'").run();
    await worker.db.prepare("UPDATE entry SET group_name = 'E - Group' WHERE id = 'en-6-0'").run();
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const merge = async (discard: number, keep: number) => {
    const res = await worker.fetch(`/admin/api/divers/${diverIdOf(discard)}/merge`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": await jwtIssuer.signToken(),
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({ keepDiverId: diverIdOf(keep) }),
    });
    expect(res.status).toBe(200);
  };
  const state = async (query = "") => {
    const res = await worker.fetch(`/admin/api/state${query}`, {
      headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken() },
    });
    return (await res.json()) as State;
  };

  test("lists doubtful merges first, newest first, each side as it was when merged", async () => {
    await merge(4, 3);
    await merge(2, 1);
    await merge(6, 5);
    await merge(7, 1);

    const { merges } = await state();
    expect(merges.map((m) => [m.discardedName, m.doubts])).toEqual([
      ["LAMBRY, ELOÏSE", ["clubs"]],
      ["DUVAL, NOA", ["ages"]],
      ["VERCHÈRES, RITA", ["first_names", "clubs"]],
      ["LAMBRY, ELOISE", []],
    ]);
    // The later merge into the same diver is not part of the earlier one's kept side.
    const first = merges.at(-1);
    expect(first?.kept).toEqual({
      clubs: [CLUB_A],
      ageGroups: [{ group: "Open", years: [2019] }],
    });
    expect(first?.discarded).toEqual({
      clubs: [CLUB_A],
      ageGroups: [{ group: "Open", years: [2021] }],
    });
    expect(merges[0]?.kept).toEqual({
      clubs: [CLUB_A],
      ageGroups: [{ group: "Open", years: [2019, 2021] }],
    });
    expect(merges[0]?.discarded).toEqual({
      clubs: [CLUB_B],
      ageGroups: [{ group: "Open", years: [2023] }],
    });
    expect(merges[1]?.kept).toEqual({
      clubs: [CLUB_C],
      ageGroups: [{ group: "A - Group", years: [2005] }],
    });
  });

  test("carries 200 pairs for each section and the linked one, and counts them all", async () => {
    await worker.db
      .prepare(
        `INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
         SELECT 'extra-' || value, ?1, 'EXTRA, ' || value, 'extra, ' || value FROM json_each(?2)`,
      )
      .bind(diverIdOf(1), JSON.stringify([...Array(30).keys()]))
      .run();
    // 205 pairs; the first five by id score lowest.
    await worker.db
      .prepare(
        `INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
         SELECT printf('pair-%03d', n), a, b, CASE WHEN n <= 5 THEN 0.6 ELSE 0.8 END, 'open'
         FROM (SELECT x.id AS a, y.id AS b, row_number() OVER (ORDER BY x.id, y.id) AS n
               FROM diver_alias x JOIN diver_alias y ON x.id < y.id) WHERE n <= 205`,
      )
      .run();
    const best = [...Array(200).keys()].map((i) => `pair-${String(i + 6).padStart(3, "0")}`);
    const ids = (reply: State) => reply.candidates.map((c) => c.id).sort();

    const plain = await state();
    expect(plain.counts.open).toBe(205);
    expect(ids(plain)).toEqual(best);
    expect(ids(await state("?candidate=pair-001"))).toEqual(["pair-001", ...best]);

    // 205 pairs the import would have merged, filed after the others; their section has its own
    // 200, the newest.
    await worker.db
      .prepare(
        `INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
         SELECT printf('held-%03d', n), a, b, 0.71, 'open'
         FROM (SELECT x.id AS a, y.id AS b, row_number() OVER (ORDER BY x.id, y.id) AS n
               FROM diver_alias x JOIN diver_alias y ON x.id < y.id)
         WHERE n > 205 AND n <= 410 ORDER BY n`,
      )
      .run();
    const newest = [...Array(200).keys()].map((i) => `held-${i + 211}`);
    const heldIds = (reply: State) => reply.held.map((c) => c.id).sort();

    const both = await state();
    expect(both.counts).toMatchObject({ open: 410, held: 205 });
    expect(heldIds(both)).toEqual(newest);
    expect(ids(both)).toEqual(best);

    const linkedHeld = await state("?candidate=held-206");
    expect(heldIds(linkedHeld)).toEqual(["held-206", ...newest]);
    expect(ids(linkedHeld)).toEqual(best);
    const linkedOther = await state("?candidate=pair-001");
    expect(heldIds(linkedOther)).toEqual(newest);
    expect(ids(linkedOther)).toEqual(["pair-001", ...best]);

    // The newest held pair has nothing to doubt, so the doubtful ones stay ahead of it.
    await worker.db
      .prepare(
        `INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
         SELECT 'same-' || value, ?1, 'SAME, Name', 'same, name ' || value FROM json_each('[1,2]')`,
      )
      .bind(diverIdOf(1))
      .run();
    await worker.db
      .prepare(
        `INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
         VALUES ('held-clean', 'same-1', 'same-2', 0.71, 'open')`,
      )
      .run();
    const { held } = await state();
    const doubted = held.map((c) => c.doubts.length > 0);
    expect(held.map((c) => c.id)).toContain("held-clean");
    expect(doubted[0]).toBe(true);
    expect(doubted).toEqual([...doubted].sort((a, b) => Number(b) - Number(a)));
  });

  test("shows both sides of a waiting pair, doubtful pairs before a higher score", async () => {
    for (const [id, a, b, score] of [
      ["plain", 8, 9, 1],
      ["doubtful", 10, 11, 0.6],
    ] as const) {
      const [aliasA, aliasB] = [aliasIdOf(a), aliasIdOf(b)].sort();
      await worker.db
        .prepare(
          "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, ?, 'open')",
        )
        .bind(id, aliasA, aliasB, score)
        .run();
    }

    const { candidates } = await state();
    expect(candidates.map((c) => [c.id, c.doubts])).toEqual([
      ["doubtful", ["first_names", "clubs"]],
      ["plain", []],
    ]);
    const [pair] = candidates;
    const sides = [pair?.aliasA, pair?.aliasB].map((side) => [
      side?.name,
      side?.clubs,
      side?.ageGroups,
    ]);
    expect(sides).toEqual([
      ["ARGENT, LUCIE", [CLUB_A], [{ group: "Open", years: [2019] }]],
      ["ARGENT, LOUISE", [CLUB_B], [{ group: "Open", years: [2021] }]],
    ]);
  });
});
