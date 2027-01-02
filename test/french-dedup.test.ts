import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runFrenchPass } from "../ingest/french-pass.ts";
import { INGEST_DAILY_WRITE_BUDGET_CODE } from "../src/ingest/budget.ts";
import { type IngestStateResponse, STATE_PAGE_FILES } from "../src/ingest/types.ts";
import {
  aliasIdOf,
  assertOnlyPlantedRelations,
  diverIdOf,
  FRENCH_DEDUP_DIVERS,
  FRENCH_DEDUP_EXPECT,
  FRENCH_DEDUP_SEED,
  plantedCase,
  rejectedK3Statement,
  SEED_CLUBS,
  SEED_MEETS,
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

const TOKEN = "french-dedup-ingest-token";

describe("French-name pass", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  const startWorker = (autoMerge?: string) =>
    createTestWorker({
      ingestToken: TOKEN,
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
      autoMerge,
    });

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("french-dedup-aud");
    worker = await startWorker("on");
  });

  /** An empty Worker with the automatic-merge switch at `autoMerge` instead of "on". */
  const restart = async (autoMerge?: string) => {
    await worker.dispose();
    worker = await startWorker(autoMerge);
  };

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const seed = async (statements: string[]) => {
    for (const statement of statements) await worker.db.prepare(statement).run();
  };
  const authHeaders = { authorization: `Bearer ${TOKEN}` };
  const fetchState = async (): Promise<IngestStateResponse> => {
    const res = await worker.fetch("/api/ingest/state?dedup=1", { headers: authHeaders });
    expect(res.status).toBe(200);
    return (await res.json()) as IngestStateResponse;
  };
  const runPass = async () =>
    runFrenchPass(await fetchState(), {
      apiUrl: worker.url.href,
      token: TOKEN,
      accessHeaders: {},
      accessProtected: false,
      http: { dailyBudgetCode: INGEST_DAILY_WRITE_BUDGET_CODE },
    });
  const count = async (query: string) =>
    (await worker.db.prepare(query).first<{ n: number }>())?.n ?? -1;
  const pairOf = (a: number, b: number) =>
    aliasIdOf(a) < aliasIdOf(b)
      ? { aliasA: aliasIdOf(a), aliasB: aliasIdOf(b) }
      : { aliasA: aliasIdOf(b), aliasB: aliasIdOf(a) };
  const postMerges = (pairs: unknown) =>
    worker.fetch("/api/ingest/merges", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ pairs }),
    });
  const adminHeaders = async () => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken(),
    "content-type": "application/json",
    origin: worker.url.origin,
  });

  test("the state comes in pages of source files that add up to every result once", async () => {
    // One diver stored as female whose results are all men's, one result in each of 45 meets.
    const meets = Array.from({ length: STATE_PAGE_FILES + 5 }, (_, i) =>
      String(i).padStart(3, "0"),
    );
    await seed([
      "INSERT INTO diver (id, display_name, sex, hidden) VALUES ('d', 'PAGE, Paul', 'F', 0)",
      "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES ('a', 'd', 'PAGE, Paul', 'PAGE, PAUL')",
    ]);
    for (const n of meets) {
      await seed([
        `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES ('s${n}', 'https://example.org/${n}.pdf', 's${n}', '2026-11-14T00:00:00Z', 'iss_booklet', '1.4.0', 'ingested', 'raw/${n}', '[]')`,
        `INSERT INTO meet (id, slug, name, start_date, published, source_file_id) VALUES ('m${n}', 'm${n}', 'Meet ${n}', '2${n}-05-01', 1, 's${n}')`,
        `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES ('ev${n}', 'm${n}', 1, 1, 'Open M 1 m Final', 'M', 'Open', '1m', 'final')`,
        `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES ('en${n}', 'ev${n}', 1, 1, 'Open', 100.0, 'ranked')`,
        `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('en${n}', 0, 'd', 'a', 'PAGE, Paul')`,
      ]);
    }

    const first = await fetchState();
    expect(first.files).toHaveLength(meets.length);
    expect(first.divers).toEqual([
      { diverId: "d", firstDate: "2000-05-01", lastDate: "2039-05-01" },
    ]);
    expect(first.next).toBeDefined();

    const res = await worker.fetch(`/api/ingest/state?dedup=1&after=${first.next}`, {
      headers: authHeaders,
    });
    const second = (await res.json()) as IngestStateResponse;
    expect(second.files).toEqual([]);
    expect(second.divers).toEqual([
      { diverId: "d", firstDate: "2040-05-01", lastDate: "2044-05-01" },
    ]);
    expect(second.candidatePairs).toBeUndefined();
    expect(second.next).toBeUndefined();

    const observations = [...first.observations, ...second.observations];
    expect(observations.map((o) => o.sourceFileId)).toEqual(meets.map((n) => `s${n}`));
    expect(new Set(observations.map((o) => o.sex))).toEqual(new Set(["M"]));
    expect(await count("SELECT count(*) AS n FROM ingest_log WHERE outcome = 'reconcile'")).toBe(1);
  });

  test("same-key divers merge into the accented spelling with all results, and an /admin undo keeps them apart on the next pass", async () => {
    await seed(seedStatements(plantedCase("S1").divers));
    const result = await runPass();
    expect(result).toMatchObject({ merged: 1, candidates: 0, skipped: 0 });

    const divers = await worker.db.prepare("SELECT id, display_name FROM diver").all();
    expect(divers.results).toHaveLength(1);
    expect((divers.results[0] as { display_name: string }).display_name).toBe("VERCHÈRES, NOËLLE");
    expect(await count("SELECT count(*) AS n FROM diver_alias")).toBe(2);
    expect(await count("SELECT count(DISTINCT diver_id) AS n FROM entry_diver")).toBe(1);
    expect(await count("SELECT count(*) AS n FROM entry_diver")).toBe(2);
    console.log("CHECK test1 merged=1 divers=1 aliases=2 entry_diver=2");

    const stateRes = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken() },
    });
    const adminState = (await stateRes.json()) as { merges: Array<{ id: number }> };
    expect(adminState.merges).toHaveLength(1);
    console.log("CHECK test1 admin merges listed=1");

    const undo = await worker.fetch(`/admin/api/merges/${adminState.merges[0]?.id}/undo`, {
      method: "POST",
      headers: await adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(undo.status).toBe(200);
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(2);
    expect(await count("SELECT count(*) AS n FROM merge_candidate WHERE status = 'open'")).toBe(1);
    console.log("CHECK test1 undo status=200 divers=2 openCandidates=1");

    const second = await runPass();
    expect(second).toMatchObject({ merged: 0, candidates: 0, skipped: 1 });
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(2);
    console.log("CHECK test1 second pass merged=0 skipped=1 divers=2");
  });

  test("with the switch unset, a clear pair is filed apart from a doubtful one, once across two passes, and stays two records until the owner merges it", async () => {
    await restart();
    const [first, second] = plantedCase("S1").divers as [SeedDiver, SeedDiver];
    // The same name under two unrelated clubs may be two people.
    const apart: SeedDiver[] = [
      {
        n: 901,
        name: "LANTERNE, ÉLODIE",
        sex: "F",
        entries: [{ meet: "M2019", club: "A" }],
      },
      {
        n: 902,
        name: "LANTERNE, ELODIE",
        sex: "F",
        entries: [{ meet: "M2023", club: "B" }],
      },
    ];
    await seed(seedStatements([first, second, ...apart]));
    const clear = pairOf(first.n, second.n);
    const doubtful = pairOf(901, 902);

    expect(await runPass()).toMatchObject({ merged: 0, candidates: 2, skipped: 2 });
    expect(await runPass()).toMatchObject({ merged: 0, candidates: 0, skipped: 2 });
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(4);
    expect(await count("SELECT count(DISTINCT diver_id) AS n FROM entry_diver")).toBe(4);
    expect(await count("SELECT count(*) AS n FROM diver_merge_undo")).toBe(0);
    const rows = await worker.db
      .prepare("SELECT alias_a, alias_b, score, status FROM merge_candidate ORDER BY score DESC")
      .all();
    expect(rows.results).toEqual([
      { alias_a: clear.aliasA, alias_b: clear.aliasB, score: 0.71, status: "open" },
      { alias_a: doubtful.aliasA, alias_b: doubtful.aliasB, score: 0.7, status: "open" },
    ]);

    const adminState = async () =>
      (await (
        await worker.fetch("/admin/api/state", { headers: await adminHeaders() })
      ).json()) as {
        held: Array<{ id: string; aliasA: { diverId: string } }>;
        candidates: unknown[];
        merges: Array<{ id: number }>;
      };
    const { held: listed, candidates } = await adminState();
    expect(listed).toHaveLength(1);
    expect(candidates).toHaveLength(1);
    const merge = await worker.fetch(`/admin/api/candidates/${listed[0]?.id}/merge`, {
      method: "POST",
      headers: await adminHeaders(),
      body: JSON.stringify({ keepDiverId: listed[0]?.aliasA.diverId }),
    });
    expect(merge.status).toBe(200);
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(3);
    expect(await count("SELECT count(DISTINCT diver_id) AS n FROM entry_diver")).toBe(3);

    const done = (await adminState()).merges[0]?.id;
    const undo = await worker.fetch(`/admin/api/merges/${done}/undo`, {
      method: "POST",
      headers: await adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(undo.status).toBe(200);
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(4);
  });

  /** The S4 name's three records; the third one's results only once `arrive` runs. */
  const seedThree = async () => {
    const [first, second, third] = plantedCase("S4").divers as [SeedDiver, SeedDiver, SeedDiver];
    await seed(seedStatements([first, second, third]));
    await seed([
      `CREATE TABLE later AS SELECT * FROM entry_diver WHERE alias_id = '${aliasIdOf(third.n)}'`,
      `DELETE FROM entry_diver WHERE alias_id = '${aliasIdOf(third.n)}'`,
    ]);
    return {
      arrive: () => seed(["INSERT INTO entry_diver SELECT * FROM later"]),
      pairs: {
        firstSecond: pairOf(first.n, second.n),
        firstThird: pairOf(first.n, third.n),
        secondThird: pairOf(second.n, third.n),
      },
    };
  };
  const filed = async () =>
    (
      await worker.db
        .prepare(
          "SELECT alias_a AS aliasA, alias_b AS aliasB, score, status FROM merge_candidate ORDER BY 1, 2",
        )
        .all()
    ).results;

  test("with the switch unset, clear third and fourth records are filed to the top section though earlier pairs still wait", async () => {
    await restart();
    const fourth: SeedDiver = {
      n: 903,
      name: "DARGENSON, MAËLIS",
      sex: "F",
      entries: [{ meet: "M2021", club: "A" }],
    };
    const late = [plantedCase("S4").divers[2] as SeedDiver, fourth];
    await seed(seedStatements([...plantedCase("S4").divers, fourth]));
    const lateIds = late.map((diver) => `'${aliasIdOf(diver.n)}'`).join(", ");
    await seed([
      `CREATE TABLE later AS SELECT * FROM entry_diver WHERE alias_id IN (${lateIds})`,
      `DELETE FROM entry_diver WHERE alias_id IN (${lateIds})`,
    ]);
    const scores = async () =>
      (
        await worker.db.prepare("SELECT score FROM merge_candidate").all<{ score: number }>()
      ).results.map((row) => row.score);

    expect(await runPass()).toMatchObject({ merged: 0, candidates: 1 });
    // Each arrival is paired with every earlier record, all as pairs the import would merge.
    for (const [diver, added, total] of [
      [late[0], 2, 3],
      [late[1], 3, 6],
    ] as const) {
      await seed([
        `INSERT INTO entry_diver SELECT * FROM later WHERE alias_id = '${aliasIdOf(diver?.n ?? 0)}'`,
      ]);
      expect(await runPass()).toMatchObject({ merged: 0, candidates: added });
      expect(await scores()).toEqual(Array(total).fill(0.71));
    }
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(4);
  });

  test("with the switch unset, a third record beside a rejected pair is not filed as one the import would merge", async () => {
    await restart();
    const { arrive, pairs } = await seedThree();
    await runPass();
    const waiting = await worker.db
      .prepare("SELECT id FROM merge_candidate")
      .first<{ id: string }>();
    const reject = await worker.fetch(`/admin/api/candidates/${waiting?.id}/reject`, {
      method: "POST",
      headers: await adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(reject.status).toBe(200);
    await arrive();
    expect(await runPass()).toMatchObject({ merged: 0, candidates: 2 });
    expect(await filed()).toEqual([
      { ...pairs.firstSecond, score: 0.71, status: "rejected" },
      { ...pairs.firstThird, score: 0.7, status: "open" },
      { ...pairs.secondThird, score: 0.7, status: "open" },
    ]);
  });

  test("with the switch on, nothing merges beside a pair the owner has not answered", async () => {
    const { arrive, pairs } = await seedThree();
    await arrive();
    await seed([
      `INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
       VALUES ('waiting', '${pairs.firstSecond.aliasA}', '${pairs.firstSecond.aliasB}', 0.71, 'open')`,
    ]);
    expect(await runPass()).toMatchObject({ merged: 0, candidates: 0 });
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(3);
    expect(await filed()).toEqual([{ ...pairs.firstSecond, score: 0.71, status: "open" }]);
  });

  test("with the switch off, the merge endpoint holds a clear pair and writes nothing", async () => {
    await restart("off");
    const [first, second] = plantedCase("S1").divers as [SeedDiver, SeedDiver];
    await seed(seedStatements([first, second]));
    const pair = pairOf(first.n, second.n);

    const res = await postMerges([pair]);
    expect(await res.json()).toEqual({
      results: [{ ...pair, status: "skipped", reason: "held" }],
      merged: 0,
      skipped: 1,
      rowsWritten: 0,
    });
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(2);
    expect(await count("SELECT count(*) AS n FROM merge_candidate")).toBe(0);
  });

  test("the merge endpoint refuses names that differ, F with M, a shared event and a decided pair", async () => {
    const k1 = plantedCase("K1").divers;
    const k2 = plantedCase("K2").divers;
    const k3 = plantedCase("K3").divers;
    const divers: SeedDiver[] = [...k1, ...k2, ...k3];
    await seed(seedStatements(divers, [rejectedK3Statement()]));
    // A stored value that hides the clash, as the province split could leave: the results decide.
    await seed([`UPDATE diver SET sex = 'X' WHERE id = '${diverIdOf(k2[0]?.n ?? 0)}'`]);
    const [k1a, k1b] = k1 as [SeedDiver, SeedDiver];
    const [k2a, k2b] = k2 as [SeedDiver, SeedDiver];
    const [k3a, k3b] = k3 as [SeedDiver, SeedDiver];

    const res = await postMerges([
      pairOf(k1a.n, k2a.n),
      pairOf(k1a.n, k1b.n),
      pairOf(k2a.n, k2b.n),
      pairOf(k3a.n, k3b.n),
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      results: Array<{ status: string; reason?: string }>;
      merged: number;
      skipped: number;
    };
    expect(body.results.map((r) => r.reason)).toEqual([
      "names_differ",
      "sex",
      "same_event",
      "decided",
    ]);
    expect(body.merged).toBe(0);
    expect(body.skipped).toBe(4);
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(6);
    console.log("CHECK test2 reasons=names_differ,sex,same_event,decided merged=0 divers=6");

    expect((await postMerges([])).status).toBe(400);
    const six = Array.from({ length: 6 }, () => pairOf(k1a.n, k1b.n));
    expect((await postMerges(six)).status).toBe(400);
    expect((await postMerges([{ aliasA: "b", aliasB: "a" }])).status).toBe(400);
    expect((await postMerges([{ aliasA: "a", aliasB: "a" }])).status).toBe(400);
    const get = await worker.fetch("/api/ingest/merges", { headers: authHeaders });
    expect(get.status).toBe(405);
    console.log("CHECK test2 400 for 0 pairs, 6 pairs, aliasA>=aliasB; 405 for GET");
  });

  test("near: two divers in different meets one edit apart become one candidate; same event and given initial make none", async () => {
    const divers = [
      ...plantedCase("N2").divers,
      ...plantedCase("E1").divers,
      ...plantedCase("E2").divers,
    ];
    await seed(seedStatements(divers));
    // A stored value that would hide the near pair, as the province split could leave.
    const n2a = plantedCase("N2").divers[0]?.n ?? 0;
    await seed([`UPDATE diver SET sex = 'X' WHERE id = '${diverIdOf(n2a)}'`]);
    const result = await runPass();
    expect(result).toMatchObject({ merged: 0, candidates: 1, skipped: 0 });

    const rows = await worker.db
      .prepare("SELECT alias_a, alias_b, score, status FROM merge_candidate")
      .all<{ alias_a: string; alias_b: string; score: number; status: string }>();
    const n2 = plantedCase("N2").divers;
    expect(rows.results).toEqual([
      {
        ...(({ aliasA, aliasB }) => ({ alias_a: aliasA, alias_b: aliasB }))(
          pairOf((n2[0] as SeedDiver).n, (n2[1] as SeedDiver).n),
        ),
        score: 0.8,
        status: "open",
      },
    ]);
    console.log(
      "CHECK test3 candidates=1 score=0.8 (N2); E1 given initial and E2 same event: none",
    );

    const bad = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ candidates: [], rule: "nope" }),
    });
    expect(bad.status).toBe(400);
    console.log("CHECK test3 rule=nope status=400");
  });

  test("existing-data pass over 237 seeded divers merges every planted same-key group, proposes every planted near pair and changes nothing else", async () => {
    assertOnlyPlantedRelations();
    await seed(FRENCH_DEDUP_SEED);
    expect(FRENCH_DEDUP_DIVERS).toHaveLength(237);
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(237);
    console.log("CHECK a4 divers before=237");

    const first = await runPass();
    expect(first).toMatchObject(FRENCH_DEDUP_EXPECT);
    expect(await count("SELECT count(*) AS n FROM diver")).toBe(228);
    console.log("CHECK a4 divers after=228 merged=9 candidates=4 skipped=3");

    const keptNames: Record<string, string> = {
      S1: "VERCHÈRES, NOËLLE",
      S2: "CŒURDEROY, ANAÏS",
      S3: "TRUDELLE, JEAN-SÉBASTIEN",
      S4: "D'ARGENSON, MAÉLIS",
      S5: "ST AUBERTIN, LUDOVIC",
      S6: "ST-VALLIER, OCTAVE",
      S7: "CARIGNAN, PERINE",
      S8: "FALARDEAU, ZÉPHIR",
    };
    const aliasRows = await worker.db
      .prepare(
        "SELECT da.id AS alias_id, da.diver_id, d.display_name FROM diver_alias da JOIN diver d ON d.id = da.diver_id",
      )
      .all<{ alias_id: string; diver_id: string; display_name: string }>();
    const byAlias = new Map(aliasRows.results.map((r) => [r.alias_id, r]));
    const grouped = new Set<string>();
    for (const [code, expectedName] of Object.entries(keptNames)) {
      const rows = plantedCase(code).divers.map((d) => byAlias.get(aliasIdOf(d.n)));
      const ids = new Set(rows.map((r) => r?.diver_id));
      expect(ids.size).toBe(1);
      expect(rows[0]?.display_name).toBe(expectedName);
      for (const d of plantedCase(code).divers) grouped.add(aliasIdOf(d.n));
    }
    for (const diver of FRENCH_DEDUP_DIVERS) {
      if (grouped.has(aliasIdOf(diver.n))) continue;
      expect(byAlias.get(aliasIdOf(diver.n))?.diver_id).toBe(diverIdOf(diver.n));
    }
    console.log("CHECK a4 S1-S8 each on one diver with the kept name; every other alias unmoved");

    const open = await worker.db
      .prepare(
        "SELECT alias_a, alias_b, score FROM merge_candidate WHERE status = 'open' ORDER BY score, alias_a",
      )
      .all<{ alias_a: string; alias_b: string; score: number }>();
    const expectedOpen = [
      ["N1", 0.6],
      ["N2", 0.8],
      ["N3", 1],
      ["N4", 0.8],
    ] as const;
    const toRow = (code: string, score: number) => {
      const [a, b] = plantedCase(code).divers as [SeedDiver, SeedDiver];
      const pair =
        aliasIdOf(a.n) < aliasIdOf(b.n)
          ? [aliasIdOf(a.n), aliasIdOf(b.n)]
          : [aliasIdOf(b.n), aliasIdOf(a.n)];
      return { alias_a: pair[0] as string, alias_b: pair[1] as string, score };
    };
    const sortRows = (rows: Array<{ alias_a: string; score: number }>) =>
      [...rows].sort((x, y) => x.score - y.score || x.alias_a.localeCompare(y.alias_a));
    expect(open.results).toEqual(sortRows(expectedOpen.map(([code, score]) => toRow(code, score))));
    console.log("CHECK a4 open candidates N1=0.6 N2=0.8 N3=1 N4=0.8");

    const rejected = await worker.db
      .prepare("SELECT status FROM merge_candidate WHERE id = 'cand-k3'")
      .first<{ status: string }>();
    expect(rejected?.status).toBe("rejected");
    console.log("CHECK a4 K3 candidate row still rejected");

    const dump = async () =>
      JSON.stringify(
        await Promise.all(
          [
            "SELECT * FROM diver ORDER BY id",
            "SELECT * FROM diver_alias ORDER BY id",
            "SELECT * FROM entry_diver ORDER BY entry_id, position",
            "SELECT * FROM merge_candidate ORDER BY id",
            "SELECT * FROM diver_merge ORDER BY discarded_id",
          ].map(async (q) => (await worker.db.prepare(q).all()).results),
        ),
      );
    const before = await dump();
    const second = await runPass();
    expect(second).toMatchObject({ merged: 0, candidates: 0, skipped: 3 });
    expect(await dump()).toBe(before);
    console.log("CHECK a4 second pass merged=0 candidates=0 skipped=3, no row changed");
  });

  test("the /admin candidate view shows both spellings, each diver's clubs and latest meet with dates", async () => {
    const [josephine, josephin] = plantedCase("N3").divers as [SeedDiver, SeedDiver];
    await seed(
      seedStatements([
        { ...josephine, entries: [...josephine.entries, { meet: "M2023", club: "A" }] },
        josephin,
      ]),
    );
    expect(await runPass()).toMatchObject({ merged: 0, candidates: 1, skipped: 0 });

    const adminState = (await (
      await worker.fetch("/admin/api/state", {
        headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken() },
      })
    ).json()) as {
      candidates: Array<{
        score: number;
        aliasA: SideView;
        aliasB: SideView;
      }>;
    };
    interface SideView {
      name: string;
      clubs: string[];
      latestMeet: { name: string; startDate: string; endDate: string } | null;
    }
    expect(adminState.candidates).toHaveLength(1);
    const sides = [
      adminState.candidates[0]?.aliasA,
      adminState.candidates[0]?.aliasB,
    ] as SideView[];
    const long = sides.find((s) => s.name === "PELLERIN, JOSÉPHINE");
    const short = sides.find((s) => s.name === "PELLERIN, JOSEPHIN");
    expect(long?.clubs).toEqual([SEED_CLUBS.C.name, SEED_CLUBS.A.name].sort());
    expect(short?.clubs).toEqual([SEED_CLUBS.C.name]);
    expect(long?.latestMeet).toEqual({
      name: SEED_MEETS.M2023.name,
      startDate: SEED_MEETS.M2023.start,
      endDate: SEED_MEETS.M2023.end,
    });
    expect(short?.latestMeet).toEqual({
      name: SEED_MEETS.M2026.name,
      startDate: SEED_MEETS.M2026.start,
      endDate: SEED_MEETS.M2026.end,
    });
    console.log(
      `CHECK test5 JOSEPHINE clubs=${long?.clubs.join(" | ")} latest=${long?.latestMeet?.name} ${long?.latestMeet?.startDate}..${long?.latestMeet?.endDate}`,
    );
    console.log(
      `CHECK test5 JOSEPHIN clubs=${short?.clubs.join(" | ")} latest=${short?.latestMeet?.name} ${short?.latestMeet?.startDate}..${short?.latestMeet?.endDate}`,
    );

    const page = await worker.fetch("/admin/matches?lang=en", {
      headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken() },
    });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Latest meet: {meet}, {dates}");
    console.log("CHECK test5 /admin/matches?lang=en contains the Latest meet template");
  });

  test("/admin lists every merge beyond the first 20", async () => {
    for (let i = 1; i <= 21; i++) {
      await worker.db
        .prepare(
          `INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
             discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
           VALUES (NULL, ?1, '2026-12-01T00:00:00.000Z', ?2, ?3, ?4, 'F', 0, 'F', 0, '[]', '[]')`,
        )
        .bind(`res-${i}`, `kept-${i}`, `discarded-${i}`, `DISCARDED, NUMBER ${i}`)
        .run();
    }
    const res = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken() },
    });
    const state = (await res.json()) as { merges: unknown[] };
    expect(state.merges).toHaveLength(21);
    console.log(`CHECK test6 merges listed=${state.merges.length}`);
  });
});
