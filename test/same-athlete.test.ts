import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runFrenchPass } from "../ingest/french-pass.ts";
import { INGEST_DAILY_WRITE_BUDGET_CODE } from "../src/ingest/budget.ts";
import type { IngestStateResponse } from "../src/ingest/types.ts";
import {
  type Athlete,
  type AthleteEntry,
  athleteDoubt,
  athleteNameRelation,
} from "../src/match/same-athlete.ts";
import { aliasIdOf, type SeedDiver, seedStatements } from "./helpers/french-dedup-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

// Every name is made up.
describe("one name printed two ways", () => {
  test("relates reversed, broken-accent and marked names, and nothing else", () => {
    expect(athleteNameRelation("VERCHÈRES, NOËLLE", "NOELLE, VERCHERES")).toBe("reversed");
    expect(athleteNameRelation("LAMBRY, ÉLOISE", "LAMBRY, ILOISE")).toBe("broken-accent");
    expect(athleteNameRelation("LAMBRY, ADÈLE", "LAMBRY, ADHLE")).toBe("broken-accent");
    expect(athleteNameRelation("VERCHÈRES, NOËLLE 19+", "VERCHERES, NOELLE")).toBe("junk");
    expect(athleteNameRelation("D0NAT, GIULIA", "DONAT, GIULIA")).toBe("junk");
    // Without an accent on either side, I and E are two names.
    expect(athleteNameRelation("LAMBRY, LIA", "LAMBRY, LEA")).toBeNull();
    expect(athleteNameRelation("LAMBRY, JADE", "LAMBRY-REDMOND, JADE")).toBeNull();
    expect(athleteNameRelation("LAMBRY, ZOE", "LAMBRY, CHLOE")).toBeNull();
  });

  const entry = (over: Partial<AthleteEntry>): AthleteEntry => ({
    eventId: "e1",
    meetId: "m1",
    year: 2023,
    group: "C - Group",
    rawName: "LAMBRY, NOA",
    clubId: "club-a",
    clubName: "Plongeon Val-Clair",
    ...over,
  });
  const athlete = (over: Partial<AthleteEntry>, sex: Athlete["sex"] = "F"): Athlete => ({
    sex,
    entries: [entry(over)],
  });

  test("keeps two people apart on sex, a shared event, age, club and a shared meet", () => {
    const first = athlete({});
    const later = athlete({ eventId: "e2", meetId: "m2" });
    expect(athleteDoubt("reversed", first, later)).toBeNull();
    expect(athleteDoubt("reversed", first, { ...later, sex: "M" })).toBe("sex");
    expect(athleteDoubt("reversed", first, athlete({ meetId: "m2" }))).toBe("same-event");
    // Nine or younger in 2023 cannot have dived in the 16-18 group in 2012.
    const older = athlete({ eventId: "e2", meetId: "m2", year: 2012, group: "A - Group" });
    expect(athleteDoubt("same", athlete({ group: "E - Group" }), older)).toBe("age");
    const elsewhere = athlete({
      eventId: "e2",
      meetId: "m2",
      clubId: "club-b",
      clubName: "Cercle nautique",
    });
    expect(athleteDoubt("reversed", first, elsewhere)).toBe("club");
    expect(athleteDoubt("broken-accent", first, athlete({ eventId: "e2" }))).toBe("same-meet");
  });

  test("counts one club under its spellings", () => {
    const a = athlete({ clubId: "x", clubName: "L`Envol" });
    const b = athlete({ eventId: "e2", clubId: "y", clubName: "ENVOL (CAN)" });
    expect(athleteDoubt("reversed", a, b)).toBeNull();
  });
});

const TOKEN = "same-athlete-ingest-token";

const diver = (
  n: number,
  name: string,
  meet: SeedDiver["entries"][number]["meet"],
  club: SeedDiver["entries"][number]["club"],
): SeedDiver => ({ n, name, sex: "F", entries: [{ meet, club }] });

// 1 and 3 give the family name `VERCHÈRES` and the given name `NOËLLE` their usual places.
const DIVERS: SeedDiver[] = [
  diver(1, "VERCHÈRES, ROSE", "M2019", "A"),
  diver(2, "NOËLLE, VERCHÈRES", "M2023", "B"),
  diver(3, "LAMBRY, NOËLLE", "M2019", "A"),
  diver(4, "VERCHERES, NOELLE", "M2021", "B"),
  diver(5, "LAMBRY, OCTAVIE", "M2021", "A"),
  diver(6, "OCTAVIE, LAMBRY", "M2026", "C"),
];

describe("name variants in the ingest pass", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("same-athlete-aud");
    worker = await createTestWorker({
      ingestToken: TOKEN,
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    for (const statement of seedStatements(DIVERS)) await worker.db.prepare(statement).run();
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const runPass = async (settled: number[]) => {
    const res = await worker.fetch("/api/ingest/state?dedup=1", {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    return runFrenchPass((await res.json()) as IngestStateResponse, {
      settledAliases: new Set(settled.map(aliasIdOf)),
      apiUrl: worker.url.href,
      token: TOKEN,
      accessHeaders: {},
      accessProtected: false,
      http: { dailyBudgetCode: INGEST_DAILY_WRITE_BUDGET_CODE },
    });
  };
  const names = async () =>
    (
      await worker.db
        .prepare("SELECT display_name FROM diver ORDER BY display_name")
        .all<{ display_name: string }>()
    ).results.map((row) => row.display_name);

  test("leaves two records stored before the pass alone", async () => {
    const before = await names();
    expect(await runPass([1, 2, 3, 4, 5, 6])).toMatchObject({ merged: 0 });
    expect(await names()).toEqual(before);
  });

  test("merges a new reversed name under the usual order, asks about a doubtful one, and undoes", async () => {
    const before = await names();
    // 2 and 4 share club B. 5 and 6 share no club.
    expect(await runPass([1, 3, 4, 5])).toMatchObject({ merged: 1 });
    expect(await names()).toEqual(before.filter((name) => name !== "NOËLLE, VERCHÈRES"));
    const doubt = await worker.db
      .prepare("SELECT score, status FROM merge_candidate WHERE alias_a = ? AND alias_b = ?")
      .bind(aliasIdOf(5), aliasIdOf(6))
      .first();
    expect(doubt).toEqual({ score: 0.7, status: "open" });

    const token = await jwtIssuer.signToken();
    const state = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": token },
    });
    const { merges } = (await state.json()) as { merges: Array<{ id: number }> };
    const undo = await worker.fetch(`/admin/api/merges/${merges[0]?.id}/undo`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: "{}",
    });
    expect(undo.status).toBe(200);
    expect(await names()).toEqual(before);

    expect(await runPass([])).toMatchObject({ merged: 0 });
    expect(await names()).toEqual(before);
  });
});
