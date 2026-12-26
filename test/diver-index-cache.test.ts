import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ParsedBooklet } from "../src/domain/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const fixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");
const meetFixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-meet.txt"), "utf-8");
const fixture = (name: string) =>
  readFileSync(resolve(__dirname, `fixtures/iss-booklet-${name}.txt`), "utf-8");

const INDEX_KEY = "derived/athletes-index.json";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const SHA_D = "d".repeat(64);
const SHA_E = "e".repeat(64);

type IndexTuple = [string, string, string | null, string[]];
interface DiverIndex {
  generatedAt: string;
  divers: IndexTuple[];
}

describe("The stored diver index", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("index-cache-aud");
    worker = await createTestWorker({
      ingestToken: "index-cache-ingest-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const postIngest = async (
    booklet: ParsedBooklet,
    sha: string,
    options: { version?: string; reread?: boolean } = {},
  ) => {
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "synthetic pdf bytes");
    return worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer index-cache-ingest-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: `https://www.plongeon.qc.ca/s/${sha.slice(0, 8)}.pdf`,
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: options.version ?? "1.0.0",
        },
        booklet,
        ...(options.reread === undefined ? {} : { reread: options.reread }),
      }),
    });
  };

  const ingestBooklet = async (booklet: ParsedBooklet, sha: string) => {
    expect((await postIngest(booklet, sha)).status).toBe(201);
  };

  const adminPost = async (path: string, body: unknown) => {
    const token = await jwtIssuer.signToken({ email: "owner@example.com" });
    const res = await worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify(body),
    });
    // A rebuilt index must carry a later generatedAt (millisecond clock).
    await Bun.sleep(5);
    return res;
  };

  const publish = async (sha: string, published: boolean) => {
    expect((await adminPost(`/admin/api/meets/${sha}/publish`, { published })).status).toBe(200);
  };

  const viewerHeaders = async () => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
  });

  const fetchIndex = async (method = "GET") =>
    worker.fetch("/athletes/index.json", { method, headers: await viewerHeaders() });

  const index = async (): Promise<DiverIndex> => {
    const res = await fetchIndex();
    expect(res.status).toBe(200);
    return (await res.json()) as DiverIndex;
  };

  const dataVersion = async () =>
    (await worker.db.prepare("SELECT version FROM data_version").first<{ version: number }>())
      ?.version;

  const diverIdOf = async (normalized: string) => {
    const row = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = ?")
      .bind(normalized)
      .first<{ diver_id: string }>();
    expect(row).not.toBeNull();
    return row?.diver_id ?? "";
  };

  const listed = (idx: DiverIndex, id: string) => idx.divers.find((d) => d[0] === id);

  test("a repeat download serves the stored index; a stale one is rebuilt", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);

    const first = await index();
    const second = await index();
    expect(second.generatedAt).toBe(first.generatedAt);
    expect(second.divers).toEqual(first.divers);
    expect(first.divers.length).toBeGreaterThan(0);

    const stored = await worker.raw.head(INDEX_KEY);
    expect(stored?.customMetadata?.version).toBe(String(await dataVersion()));

    await worker.raw.put(INDEX_KEY, '{"generatedAt":"2000-01-01T00:00:00.000Z","divers":[]}', {
      customMetadata: { version: "-1" },
    });
    const res = await fetchIndex();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("content-type")).toContain("application/json");
    const rebuilt = (await res.json()) as DiverIndex;
    expect(rebuilt.divers).toEqual(first.divers);
    expect(Math.abs(Date.now() - Date.parse(rebuilt.generatedAt))).toBeLessThan(60_000);

    const head = await fetchIndex("HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  test("an ingest that changes a published meet refreshes the index", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const before = await index();
    expect(before.divers.some((d) => d[3].includes("NOUVEAU, NORA"))).toBe(false);
    await Bun.sleep(5);

    const reread = parseIssBooklet(meetFixtureText);
    reread.events[0].entries[0].divers = ["NOUVEAU, Nora"];
    expect((await postIngest(reread, SHA_A, { version: "1.1.0", reread: true })).status).toBe(201);

    const after = await index();
    expect(after.divers.some((d) => d[3].includes("NOUVEAU, NORA"))).toBe(true);
    expect(Date.parse(after.generatedAt)).toBeGreaterThan(Date.parse(before.generatedAt));
  });

  test("each admin write the index reads refreshes it", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await ingestBooklet(parseIssBooklet(fixtureText), SHA_B);
    const team = parseIssBooklet(fixture("team"));
    team.meet = { ...team.meet, name: "Rencontre Équipe 2026" };
    team.events[0].entries[1].divers = ["DELTA, Dora", "ECHO, Eli", "EXEMPLE, Alice"];
    await ingestBooklet(team, SHA_C);
    const april = parseIssBooklet(meetFixtureText);
    april.meet = {
      ...april.meet,
      name: "Rencontre Avril 2026",
      startDate: "2026-04-11",
      endDate: "2026-04-12",
    };
    april.events = [april.events[0]];
    // The same club under another label, so it is still her.
    april.events[0].entries = [{ ...april.events[0].entries[2], club: "CLUBY(CAN)" }];
    await ingestBooklet(april, SHA_D);
    const pair = parseIssBooklet(fixtureText);
    pair.meet = {
      ...pair.meet,
      name: "Rencontre Synchro 2026",
      startDate: "2026-05-09",
      endDate: "2026-05-09",
    };
    pair.events = [pair.events[1]];
    pair.events[0].entries[0].divers = ["PAIRE, Uma", "PAIRE, Vic"];
    await ingestBooklet(pair, SHA_E);
    for (const sha of [SHA_A, SHA_C, SHA_D, SHA_E]) await publish(sha, true);

    const alice = await diverIdOf("EXEMPLE, ALICE");
    const chloe = await diverIdOf("MODELE, CHLOE");
    const zoe = await diverIdOf("CALQUE, ZOE");

    // Publish and unpublish a meet.
    let idx = await index();
    expect(listed(idx, zoe)).toBeUndefined();
    await publish(SHA_B, true);
    idx = await index();
    expect(listed(idx, zoe)).toBeDefined();
    await publish(SHA_B, false);
    idx = await index();
    expect(listed(idx, zoe)).toBeUndefined();

    // Edit a meet's dates: Chloé's newest club is now February's.
    expect(listed(idx, chloe)?.[2]).toBe("CLUBY(CAN)");
    const meet = await worker.db
      .prepare("SELECT name, venue FROM meet WHERE slug = ?")
      .bind(SHA_D)
      .first<{ name: string; venue: string | null }>();
    const edit = await adminPost(`/admin/api/meets/${SHA_D}/edit`, {
      name: meet?.name,
      venue: meet?.venue ?? "",
      city: "",
      startDate: "2026-01-10",
      endDate: "2026-01-11",
      level: "",
    });
    expect(edit.status).toBe(200);
    idx = await index();
    expect(listed(idx, chloe)?.[2]).toBe("CLUBY");

    // Rename a diver.
    expect(listed(idx, alice)?.[1]).toBe("EXEMPLE, Alice");
    const renamed = await adminPost(`/admin/api/divers/${alice}/rename`, {
      displayName: "EXEMPLE, Alicia",
    });
    expect(renamed.status).toBe(200);
    idx = await index();
    expect(listed(idx, alice)?.[1]).toBe("EXEMPLE, Alicia");

    // Hide and unhide a diver.
    expect((await adminPost(`/admin/api/divers/${alice}/hide`, {})).status).toBe(200);
    idx = await index();
    expect(listed(idx, alice)).toBeUndefined();
    expect((await adminPost(`/admin/api/divers/${alice}/unhide`, {})).status).toBe(200);
    idx = await index();
    expect(listed(idx, alice)).toBeDefined();

    // A club rename changes no index row (it lists codes) but still refreshes the stored copy.
    const clubX = await worker.db
      .prepare("SELECT id FROM club WHERE code = 'CLUBX'")
      .first<{ id: string }>();
    const versionBefore = await dataVersion();
    const generatedBefore = idx.generatedAt;
    const clubRes = await adminPost(`/admin/api/clubs/${clubX?.id}/rename`, { name: "Club Démo" });
    expect(clubRes.status).toBe(200);
    expect(await dataVersion()).toBe((versionBefore ?? 0) + 1);
    const afterClub = await index();
    expect(Date.parse(afterClub.generatedAt)).toBeGreaterThan(Date.parse(generatedBefore));
    expect(afterClub.divers).toEqual(idx.divers);
  });

  test("merges and their undo refresh the index", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const alice = await diverIdOf("EXEMPLE, ALICE");
    const chloe = await diverIdOf("MODELE, CHLOE");
    expect(listed(await index(), chloe)).toBeDefined();

    const aliasOf = async (normalized: string) =>
      (
        await worker.db
          .prepare("SELECT id FROM diver_alias WHERE normalized = ?")
          .bind(normalized)
          .first<{ id: string }>()
      )?.id ?? "";
    const [aliasA, aliasB] = [
      await aliasOf("EXEMPLE, ALICE"),
      await aliasOf("MODELE, CHLOE"),
    ].sort();
    const added = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: {
        authorization: "Bearer index-cache-ingest-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ candidates: [{ aliasA, aliasB, score: 0.9 }] }),
    });
    expect(added.status).toBe(200);
    const candidateId = (
      await worker.db.prepare("SELECT id FROM merge_candidate").first<{ id: string }>()
    )?.id;

    // Merge Chloé into Alice.
    const merged = await adminPost(`/admin/api/candidates/${candidateId}/merge`, {
      keepDiverId: alice,
    });
    expect(merged.status).toBe(200);
    let idx = await index();
    expect(listed(idx, chloe)).toBeUndefined();
    expect(listed(idx, alice)?.[3]).toEqual(
      expect.arrayContaining(["EXEMPLE, ALICE", "MODELE, CHLOE"]),
    );

    // Undo it.
    const undoId = (
      await worker.db.prepare("SELECT id FROM diver_merge_undo").first<{ id: number }>()
    )?.id;
    expect((await adminPost(`/admin/api/merges/${undoId}/undo`, {})).status).toBe(200);
    idx = await index();
    expect(listed(idx, chloe)).toBeDefined();

    // Merge CLUBX into CLUBY: Alice's club follows.
    expect(listed(idx, alice)?.[2]).toBe("CLUBX");
    const clubId = async (code: string) =>
      (
        await worker.db
          .prepare("SELECT id FROM club WHERE code = ?")
          .bind(code)
          .first<{ id: string }>()
      )?.id;
    const clubMerge = await adminPost("/admin/api/clubs/merge", {
      fromClubId: await clubId("CLUBX"),
      toClubId: await clubId("CLUBY"),
    });
    expect(clubMerge.status).toBe(200);
    idx = await index();
    expect(listed(idx, alice)?.[2]).toBe("CLUBY");
  });

  test("the API's diver list is the body /athletes/index.json serves", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const web = await fetchIndex();
    expect(web.status).toBe(200);
    const webBody = await web.text();
    expect((JSON.parse(webBody) as DiverIndex).divers.length).toBeGreaterThan(0);
    await Bun.sleep(5);
    const api = await worker.fetch("/api/v1/athletes/index", { headers: await viewerHeaders() });
    expect(api.status).toBe(200);
    expect(await api.text()).toBe(webBody);
  });
});
