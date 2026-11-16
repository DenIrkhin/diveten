import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ParsedBooklet } from "../src/domain/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import {
  DIVER_INDEX_FORMAT,
  diverIndexJson,
  formatTag,
  listPublishedMeets,
  MEETS_LIST_FORMAT,
  searchVisibleDivers,
} from "../worker/app/data.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const fixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");
const meetFixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-meet.txt"), "utf-8");

const INDEX_KEY = "derived/athletes-index.json";
const INGEST_TOKEN = "page-reads-ingest-token";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_F = "f".repeat(64);
const MEETS_KEY = "derived/meets-list.json";

type IndexTuple = [string, string, string | null, string[]];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface MeetItem {
  slug: string;
  name: string;
  venue: string | null;
  city: string | null;
  startDate: string | null;
  endDate: string | null;
  eventCount: number;
  athleteCount: number;
}

describe("Pages read from stored copies", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("page-reads-aud");
    worker = await createTestWorker({
      ingestToken: INGEST_TOKEN,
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
        authorization: `Bearer ${INGEST_TOKEN}`,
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
    return res;
  };

  const publish = async (sha: string, published: boolean) => {
    expect((await adminPost(`/admin/api/meets/${sha}/publish`, { published })).status).toBe(200);
  };

  const viewerHeaders = async () => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
  });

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

  const putIndex = (divers: IndexTuple[], version: string, format = DIVER_INDEX_FORMAT) =>
    worker.raw.put(INDEX_KEY, JSON.stringify({ generatedAt: "2000-01-01T00:00:00.000Z", divers }), {
      customMetadata: { version, format },
    });

  const search = async (q: string) => {
    const res = await worker.fetch(`/api/v1/athletes?q=${encodeURIComponent(q)}`, {
      headers: await viewerHeaders(),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      athletes: { id: string; name: string }[];
      hasMore: boolean;
    };
  };

  const page = async (path: string) => {
    const res = await worker.fetch(path, { headers: await viewerHeaders() });
    expect(res.status).toBe(200);
    return res.text();
  };

  test("search answers from the stored diver index, matching as LIKE did", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const v = await dataVersion();
    const divers: IndexTuple[] = [
      [id(1), "O_BRIEN, Una", "CLUBQ", ["O_BRIEN, UNA"]],
      [id(2), "OXBRIEN, Vera", null, ["OXBRIEN, VERA", "VERA OXBRIEN"]],
    ];
    await putIndex(divers, String(v));

    expect(await search("o_b")).toEqual({
      athletes: [{ id: id(1), name: "O_BRIEN, Una" }],
      hasMore: false,
    });
    expect((await search("brien")).athletes.map((a) => a.id)).toEqual([id(1), id(2)]);
    expect((await search("véra")).athletes.map((a) => a.id)).toEqual([id(2)]);
    expect((await search("o%b")).athletes).toEqual([]);
    const html = await page("/athletes?q=una");
    expect(html).toContain("O_BRIEN, Una");
    expect(html).toContain("CLUBQ");

    await putIndex([], String(v));
    expect((await search("brien")).athletes.map((a) => a.id)).toEqual([id(1), id(2)]);
    await worker.db.prepare("UPDATE data_version SET version = version + 1 WHERE id = 1").run();
    expect((await search("brien")).athletes).toEqual([]);
    expect((await worker.raw.head(INDEX_KEY))?.customMetadata?.version).toBe(
      String(await dataVersion()),
    );
  });

  test("search returns 50 and flags more", async () => {
    const v = await dataVersion();
    const tuples = (count: number): IndexTuple[] =>
      Array.from({ length: count }, (_, i) => {
        const n = i + 1;
        const nn = String(n).padStart(2, "0");
        return [id(n), `ZED, Diver ${nn}`, null, [`ZED, DIVER ${nn}`]];
      });
    await putIndex(tuples(52), String(v));
    const found = await search("zed");
    expect(found.athletes).toHaveLength(50);
    expect(found.athletes[0]?.id).toBe(id(1));
    expect(found.athletes[49]?.id).toBe(id(50));
    expect(found.hasMore).toBe(true);
    const html = await page("/athletes?q=zed");
    expect(html).toContain("ZED, Diver 50");
    expect(html).not.toContain("ZED, Diver 51");

    await worker.db.prepare("UPDATE data_version SET version = version + 1 WHERE id = 1").run();
    await putIndex(tuples(50), String(await dataVersion()));
    const fewer = await search("zed");
    expect(fewer.athletes).toHaveLength(50);
    expect(fewer.hasMore).toBe(false);
  });

  test("search follows a write", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const alice = await diverIdOf("EXEMPLE, ALICE");
    const ids = async () => (await search("exemple")).athletes.map((a) => a.id);

    expect(await ids()).toContain(alice);
    expect((await adminPost(`/admin/api/divers/${alice}/hide`, {})).status).toBe(200);
    expect(await ids()).not.toContain(alice);
    expect((await adminPost(`/admin/api/divers/${alice}/unhide`, {})).status).toBe(200);
    expect(await ids()).toContain(alice);
  });

  const meets = async () => {
    const res = await worker.fetch("/api/v1/meets", { headers: await viewerHeaders() });
    expect(res.status).toBe(200);
    const body: { meets: MeetItem[] } = await res.json();
    return body.meets;
  };

  const meetOf = async (slug: string) => (await meets()).find((m) => m.slug === slug);

  test("a repeat meets list serves the stored copy; a stale one is rebuilt", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const first = await meets();
    expect(first.map((m) => m.slug)).toEqual([SHA_A]);
    expect((await worker.raw.head(MEETS_KEY))?.customMetadata).toEqual({
      version: String(await dataVersion()),
      format: MEETS_LIST_FORMAT,
    });

    const fake = JSON.stringify([
      {
        slug: SHA_F,
        name: "Rencontre Fictive 2026",
        venue: null,
        city: "Ville-Test",
        start_date: "2026-01-01",
        end_date: "2026-01-01",
        level: null,
        event_count: 3,
        athlete_count: 7,
      },
    ]);
    await worker.raw.put(MEETS_KEY, fake, {
      customMetadata: { version: String(await dataVersion()), format: MEETS_LIST_FORMAT },
    });
    expect(await meets()).toEqual([
      {
        slug: SHA_F,
        name: "Rencontre Fictive 2026",
        venue: null,
        city: "Ville-Test",
        startDate: "2026-01-01",
        endDate: "2026-01-01",
        eventCount: 3,
        athleteCount: 7,
      },
    ]);
    expect(await page("/meets")).toContain("Rencontre Fictive 2026");

    await worker.raw.put(MEETS_KEY, fake, { customMetadata: { version: "-1" } });
    expect(await meets()).toEqual(first);
  });

  test("a stored copy from an older format is rebuilt", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const alice = await diverIdOf("EXEMPLE, ALICE");
    const v = String(await dataVersion());

    const first = await meets();
    await worker.raw.put(MEETS_KEY, "[]", { customMetadata: { version: v, format: "0" } });
    expect(await meets()).toEqual(first);
    expect((await worker.raw.head(MEETS_KEY))?.customMetadata).toEqual({
      version: v,
      format: MEETS_LIST_FORMAT,
    });

    await putIndex([[id(1), "O_BRIEN, Una", "CLUBQ", ["O_BRIEN, UNA"]]], v, "0");
    expect((await search("o_b")).athletes).toEqual([]);
    expect((await search("exemple")).athletes.map((a) => a.id)).toContain(alice);
    expect((await worker.raw.head(INDEX_KEY))?.customMetadata).toEqual({
      version: v,
      format: DIVER_INDEX_FORMAT,
    });
  });

  test("a failed R2 read or write still answers from D1", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const alice = await diverIdOf("EXEMPLE, ALICE");
    const expectedMeets = await listPublishedMeets(worker.db, worker.raw);
    const expectedDivers = (
      JSON.parse(await diverIndexJson(worker.db, worker.raw)) as {
        divers: IndexTuple[];
      }
    ).divers;
    expect(expectedMeets.map((m) => m.slug)).toEqual([SHA_A]);
    const down = new Error("R2 unavailable");
    const readFails = {
      get: async () => {
        throw down;
      },
      put: async () => {},
    } as unknown as R2Bucket;
    const writeFails = {
      get: async () => null,
      put: async () => {
        throw down;
      },
    } as unknown as R2Bucket;
    const divers = async (raw: R2Bucket) =>
      (JSON.parse(await diverIndexJson(worker.db, raw)) as { divers: IndexTuple[] }).divers;

    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await listPublishedMeets(worker.db, readFails)).toEqual(expectedMeets);
      expect(await divers(readFails)).toEqual(expectedDivers);
      expect(
        (await searchVisibleDivers(worker.db, readFails, "EXEMPLE")).map((r) => r.id),
      ).toContain(alice);
      expect(errSpy).toHaveBeenCalledTimes(3);
      expect(errSpy).toHaveBeenCalledWith(
        `Stored copy ${MEETS_KEY}: R2 read failed, building from D1`,
        down,
      );
      expect(errSpy).toHaveBeenCalledWith(
        `Stored copy ${INDEX_KEY}: R2 read failed, building from D1`,
        down,
      );
      errSpy.mockClear();
      expect(await listPublishedMeets(worker.db, writeFails)).toEqual(expectedMeets);
      expect(await divers(writeFails)).toEqual(expectedDivers);
      expect(errSpy).toHaveBeenCalledTimes(2);
      expect(errSpy).toHaveBeenCalledWith(
        `Stored copy ${MEETS_KEY}: R2 write failed, serving the built copy`,
        down,
      );
      expect(errSpy).toHaveBeenCalledWith(
        `Stored copy ${INDEX_KEY}: R2 write failed, serving the built copy`,
        down,
      );
    } finally {
      errSpy.mockRestore();
    }
  });

  test("search keeps one index per database", async () => {
    const other = await createTestWorker({ ingestToken: INGEST_TOKEN });
    try {
      const v = String(await dataVersion());
      const otherV = (
        await other.db.prepare("SELECT version FROM data_version").first<{ version: number }>()
      )?.version;
      expect(String(otherV)).toBe(v);
      await putIndex([[id(1), "O_BRIEN, Una", "CLUBQ", ["O_BRIEN, UNA"]]], v);
      await other.raw.put(
        INDEX_KEY,
        JSON.stringify({
          generatedAt: "2000-01-01T00:00:00.000Z",
          divers: [[id(2), "OXBRIEN, Vera", null, ["OXBRIEN, VERA"]]],
        }),
        { customMetadata: { version: v, format: DIVER_INDEX_FORMAT } },
      );
      const ids = async (db: D1Database, raw: R2Bucket) =>
        (await searchVisibleDivers(db, raw, "BRIEN")).map((r) => r.id);
      expect(await ids(worker.db, worker.raw)).toEqual([id(1)]);
      expect(await ids(other.db, other.raw)).toEqual([id(2)]);
      expect(await ids(worker.db, worker.raw)).toEqual([id(1)]);
    } finally {
      await other.dispose();
    }
  });

  test("each write the meets list reads refreshes it", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await ingestBooklet(parseIssBooklet(fixtureText), SHA_B);
    await publish(SHA_A, true);
    const alice = await diverIdOf("EXEMPLE, ALICE");
    const chloe = await diverIdOf("MODELE, CHLOE");
    const base = await meetOf(SHA_A);
    expect(base).toBeDefined();
    if (base === undefined) return;

    await publish(SHA_B, true);
    expect(await meetOf(SHA_B)).toBeDefined();
    await publish(SHA_B, false);
    expect(await meetOf(SHA_B)).toBeUndefined();

    const venue =
      (
        await worker.db
          .prepare("SELECT venue FROM meet WHERE slug = ?")
          .bind(SHA_A)
          .first<{ venue: string | null }>()
      )?.venue ?? "";
    const edited = await adminPost(`/admin/api/meets/${SHA_A}/edit`, {
      name: "Rencontre Modifiee 2026",
      venue,
      city: "Ville-Test",
      startDate: "2026-01-10",
      endDate: "2026-01-11",
      level: "national",
    });
    expect(edited.status).toBe(200);
    const renamed = await meetOf(SHA_A);
    expect(renamed?.name).toBe("Rencontre Modifiee 2026");
    expect(renamed?.city).toBe("Ville-Test");
    expect(renamed?.startDate).toBe("2026-01-10");
    expect(renamed?.endDate).toBe("2026-01-11");
    expect(await page("/meets?level=national")).toContain("Rencontre Modifiee 2026");

    expect((await adminPost(`/admin/api/divers/${alice}/hide`, {})).status).toBe(200);
    expect((await meetOf(SHA_A))?.athleteCount).toBe(base.athleteCount - 1);
    expect((await adminPost(`/admin/api/divers/${alice}/unhide`, {})).status).toBe(200);
    expect((await meetOf(SHA_A))?.athleteCount).toBe(base.athleteCount);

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
        authorization: `Bearer ${INGEST_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ candidates: [{ aliasA, aliasB, score: 0.9 }] }),
    });
    expect(added.status).toBe(200);
    const candidateId = (
      await worker.db.prepare("SELECT id FROM merge_candidate").first<{ id: string }>()
    )?.id;
    const merged = await adminPost(`/admin/api/candidates/${candidateId}/merge`, {
      keepDiverId: alice,
    });
    expect(merged.status).toBe(200);
    expect(chloe).not.toBe(alice);
    expect((await meetOf(SHA_A))?.athleteCount).toBe(base.athleteCount - 1);
    const undoId = (
      await worker.db.prepare("SELECT id FROM diver_merge_undo").first<{ id: number }>()
    )?.id;
    expect((await adminPost(`/admin/api/merges/${undoId}/undo`, {})).status).toBe(200);
    expect((await meetOf(SHA_A))?.athleteCount).toBe(base.athleteCount);

    const reread = parseIssBooklet(meetFixtureText);
    reread.events = reread.events.slice(1);
    expect((await postIngest(reread, SHA_A, { version: "1.1.0", reread: true })).status).toBe(201);
    expect((await meetOf(SHA_A))?.eventCount).toBe(base.eventCount - 1);
  });
});

test("a stored copy's format follows its SQL text", () => {
  const sql = "SELECT slug FROM meet WHERE published = 1";
  expect(formatTag("1", sql)).toBe(formatTag("1", sql));
  expect(formatTag("1", `${sql} AND level = 'A'`)).not.toBe(formatTag("1", sql));
  expect(formatTag("2", sql)).not.toBe(formatTag("1", sql));
  // Copies stored before this change are tagged "1"; they must be rebuilt.
  expect(MEETS_LIST_FORMAT).not.toBe("1");
  expect(DIVER_INDEX_FORMAT).not.toBe("1");
});
