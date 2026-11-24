import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ParsedBooklet } from "../src/domain/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import { handleAdmin } from "../worker/admin/index.ts";
import {
  ADMIN_MEET_CHECKS_FORMAT,
  ADMIN_MEET_CHECKS_KEY,
  type AdminMeet,
  CHANGE_ROWS_SQL,
  listAdminMeets,
  MEET_CHECKS_SOME_SQL,
  MEET_CHECKS_SQL,
} from "../worker/admin/meets.ts";
import {
  CLUBS_LIST_FORMAT,
  DIVER_INDEX_FORMAT,
  diverIndexJson,
  formatTag,
  listPublishedMeets,
  listVisibleClubs,
  MEETS_LIST_FORMAT,
  searchVisibleDivers,
} from "../worker/app/data.ts";
import type { Bindings } from "../worker/index.ts";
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
const CLUBS_KEY = "derived/clubs-list.json";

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
  level: string | null;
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
      athletes: { id: string; name: string; club: string | null }[];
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
      athletes: [{ id: id(1), name: "O_BRIEN, Una", club: "CLUBQ" }],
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
        level: "national",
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
        level: "national",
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

  // ---- the clubs list's stored copy ----

  interface ClubItem {
    id: string;
    code: string;
    name: string;
    athleteCount: number;
    meetCount: number;
  }

  const clubs = async () => {
    const res = await worker.fetch("/api/v1/clubs", { headers: await viewerHeaders() });
    expect(res.status).toBe(200);
    const body: { clubs: ClubItem[] } = await res.json();
    return body.clubs;
  };

  const fakeClub = {
    id: id(900),
    code: "CLUBTEST",
    name: "Club Témoin Fictif",
    athlete_count: 1,
    meet_count: 1,
  };

  test("a repeat clubs list serves the stored copy; a stale one is rebuilt", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const first = await clubs();
    expect(first.length).toBeGreaterThan(0);
    expect(await page("/clubs")).toContain(first[0]?.code ?? "");
    expect((await worker.raw.head(CLUBS_KEY))?.customMetadata).toEqual({
      version: String(await dataVersion()),
      format: CLUBS_LIST_FORMAT,
    });
    console.log(`clubs: built copy lists ${first.length} clubs, tagged with the current version`);

    const meta = { version: String(await dataVersion()), format: CLUBS_LIST_FORMAT };
    await worker.raw.put(CLUBS_KEY, JSON.stringify([fakeClub]), { customMetadata: meta });
    expect(await clubs()).toEqual([
      {
        id: fakeClub.id,
        code: "CLUBTEST",
        name: "Club Témoin Fictif",
        athleteCount: 1,
        meetCount: 1,
      },
    ]);
    const html = await page("/clubs");
    expect(html).toContain("Club Témoin Fictif");
    for (const club of first) expect(html).not.toContain(`>${club.code}<`);
    console.log(
      "clubs: a copy under the current version and format answers /clubs and /api/v1/clubs",
    );

    await worker.raw.put(CLUBS_KEY, JSON.stringify([fakeClub]), {
      customMetadata: { version: "-1" },
    });
    expect(await clubs()).toEqual(first);
    expect(await page("/clubs")).not.toContain("Club Témoin Fictif");
    console.log("clubs: a copy under another version is rebuilt on both reads");
  });

  test("a clubs copy from an older format is rebuilt", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const v = String(await dataVersion());
    const first = await clubs();
    await worker.raw.put(CLUBS_KEY, JSON.stringify([fakeClub]), {
      customMetadata: { version: v, format: "0" },
    });
    expect(await page("/clubs")).not.toContain("Club Témoin Fictif");
    expect(await clubs()).toEqual(first);
    expect((await worker.raw.head(CLUBS_KEY))?.customMetadata).toEqual({
      version: v,
      format: CLUBS_LIST_FORMAT,
    });
    console.log("clubs: a copy under format 0 is rebuilt and re-tagged");
  });

  test("a failed R2 read or write of the clubs copy still answers from D1", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const expected = await listVisibleClubs(worker.db, worker.raw);
    expect(expected.length).toBeGreaterThan(0);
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
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await listVisibleClubs(worker.db, readFails)).toEqual(expected);
      expect(errSpy).toHaveBeenCalledWith(
        `Stored copy ${CLUBS_KEY}: R2 read failed, building from D1`,
        down,
      );
      errSpy.mockClear();
      expect(await listVisibleClubs(worker.db, writeFails)).toEqual(expected);
      expect(errSpy).toHaveBeenCalledWith(
        `Stored copy ${CLUBS_KEY}: R2 write failed, serving the built copy`,
        down,
      );
    } finally {
      errSpy.mockRestore();
    }
    console.log(`clubs: R2 read and write failures answered ${expected.length} clubs from D1`);
  });

  test("each write the clubs list reads refreshes it", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    const extra = parseIssBooklet(fixtureText);
    for (const event of extra.events) {
      for (const entry of event.entries) {
        if (entry.club !== "") entry.club = "CLUBZ";
      }
    }

    // Each step moves the data version by exactly 1 and the next read shows the change.
    const step = async (label: string, write: () => Promise<void>) => {
      const before = (await dataVersion()) ?? -1;
      await write();
      expect(await dataVersion()).toBe(before + 1);
      const list = await clubs();
      console.log(`clubs: ${label}: version ${before} -> ${before + 1}, ${list.length} clubs`);
      return list;
    };

    expect(await clubs()).toEqual([]);
    const listed = await step("publish", () => publish(SHA_A, true));
    expect(listed.length).toBeGreaterThan(0);
    expect(await page("/clubs")).toContain(listed[0]?.code ?? "");
    expect(await step("unpublish", () => publish(SHA_A, false))).toEqual([]);
    expect(await step("publish again", () => publish(SHA_A, true))).toEqual(listed);

    const chloe = await diverIdOf("MODELE, CHLOE");
    const hidden = await step("hide", async () => {
      expect((await adminPost(`/admin/api/divers/${chloe}/hide`, {})).status).toBe(200);
    });
    expect(hidden).not.toEqual(listed);
    expect(
      await step("unhide", async () => {
        expect((await adminPost(`/admin/api/divers/${chloe}/unhide`, {})).status).toBe(200);
      }),
    ).toEqual(listed);

    const target = listed[0];
    expect(target).toBeDefined();
    if (target === undefined) return;
    const renamed = await step("club rename", async () => {
      const res = await adminPost(`/admin/api/clubs/${target.id}/rename`, {
        name: "Club Renomme Fictif",
      });
      expect(res.status).toBe(200);
    });
    expect(renamed.find((c) => c.id === target.id)?.name).toBe("Club Renomme Fictif");
    expect(await page("/clubs")).toContain("Club Renomme Fictif");

    const other = renamed.find((c) => c.id !== target.id);
    expect(other).toBeDefined();
    if (other === undefined) return;
    const merged = await step("club merge", async () => {
      const res = await adminPost("/admin/api/clubs/merge", {
        fromClubId: other.id,
        toClubId: target.id,
      });
      expect(res.status).toBe(200);
    });
    expect(merged.some((c) => c.id === other.id)).toBe(false);
    expect(merged.some((c) => c.id === target.id)).toBe(true);

    await step("ingest of a second booklet", () => ingestBooklet(extra, SHA_B));
    const withExtra = await step("publish of the second booklet", () => publish(SHA_B, true));
    expect(withExtra.some((c) => c.code === "CLUBZ")).toBe(true);
  });

  test("a repeat clubs list reads at most the data version row", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    let rowsRead = 0;
    const counted = <T>(res: D1Result<T>) => {
      rowsRead += res.meta.rows_read ?? 0;
      return res;
    };
    // `first` is read through `all`, so every statement reports its rows read.
    interface CountedStatement {
      statement: D1PreparedStatement;
      bind: (...values: unknown[]) => CountedStatement;
      all: <T>() => Promise<D1Result<T>>;
      first: (column?: string) => Promise<unknown>;
    }
    const wrap = (statement: D1PreparedStatement): CountedStatement => ({
      statement,
      bind: (...values) => wrap(statement.bind(...values)),
      all: async <T>() => counted(await statement.all<T>()),
      first: async (column) => {
        const res = counted(await statement.all<Record<string, unknown>>());
        const row = res.results[0] ?? null;
        return column === undefined || row === null ? row : row[column];
      },
    });
    const db = {
      prepare: (query: string) => wrap(worker.db.prepare(query)),
      batch: async (statements: CountedStatement[]) =>
        (await worker.db.batch(statements.map((s) => s.statement))).map(counted),
    } as unknown as D1Database;

    const first = await listVisibleClubs(db, worker.raw);
    const firstRows = rowsRead;
    rowsRead = 0;
    const second = await listVisibleClubs(db, worker.raw);
    const secondRows = rowsRead;
    console.log(`clubs: rows read, first call ${firstRows}, second call ${secondRows}`);
    expect(first.length).toBeGreaterThan(0);
    expect(firstRows).toBeGreaterThan(2);
    expect(secondRows).toBeLessThanOrEqual(2);
    expect(second).toEqual(first);
  });

  // ---- the admin Meets list's stored result checks ----

  const ADMIN_OWNER = "owner@example.com";

  const adminMeets = async (): Promise<AdminMeet[]> => {
    const token = await jwtIssuer.signToken({ email: ADMIN_OWNER });
    const res = await worker.fetch("/admin/api/meets", {
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { meets: AdminMeet[] }).meets;
  };

  const resultsVersion = async () =>
    (
      await worker.db
        .prepare("SELECT results_version FROM data_version")
        .first<{ results_version: number }>()
    )?.results_version ?? -1;

  const storedChecks = async () => {
    const stored = await worker.raw.get(ADMIN_MEET_CHECKS_KEY);
    expect(stored).not.toBeNull();
    return JSON.parse((await stored?.text()) ?? "{}") as Record<string, Record<string, number>>;
  };

  const storedMeta = async () => (await worker.raw.head(ADMIN_MEET_CHECKS_KEY))?.customMetadata;

  const putStored = async (
    body: Record<string, unknown>,
    meta: { version: string; format: string },
  ) => {
    await worker.raw.put(ADMIN_MEET_CHECKS_KEY, JSON.stringify(body), { customMetadata: meta });
  };

  const meetIdOf = async (slug: string) =>
    (
      await worker.db
        .prepare("SELECT id FROM meet WHERE slug = ?")
        .bind(slug)
        .first<{ id: string }>()
    )?.id ?? "";

  const rebuilt = async () => {
    await worker.raw.delete(ADMIN_MEET_CHECKS_KEY);
    return adminMeets();
  };

  const run = (query: string, ...values: unknown[]) =>
    worker.db
      .prepare(query)
      .bind(...values)
      .run();

  // The admin Meets list loaded through a D1 wrapper that records every prepared statement text.
  // `path` is "full" when the all-meets statement ran, "partial" when the change log was read (a
  // partial load whose writes reach no meet, like the linked file, runs no checks statement), and
  // "stored" otherwise.
  const recordedLoad = async (raw: R2Bucket = worker.raw) => {
    const sqls: string[] = [];
    const db = {
      prepare: (query: string) => {
        sqls.push(query);
        return worker.db.prepare(query);
      },
      batch: (statements: D1PreparedStatement[]) => worker.db.batch(statements),
    };
    const token = await jwtIssuer.signToken({ email: ADMIN_OWNER });
    const res = await handleAdmin(
      new Request("http://admin.test/admin/api/meets", {
        headers: { "cf-access-jwt-assertion": token },
      }),
      {
        DB: db,
        RAW: raw,
        ACCESS_ISSUER: jwtIssuer.issuer,
        ACCESS_ADMIN_MODE: "shared",
        ACCESS_AUD: jwtIssuer.audience,
        OWNER_EMAIL: ADMIN_OWNER,
      } as unknown as Bindings,
    );
    expect(res.status).toBe(200);
    const meets = ((await res.json()) as { meets: AdminMeet[] }).meets;
    const path = sqls.includes(MEET_CHECKS_SQL)
      ? "full"
      : sqls.includes(CHANGE_ROWS_SQL)
        ? "partial"
        : "stored";
    return { meets, sqls, path };
  };

  const changeVersions = async () =>
    (
      await worker.db
        .prepare("SELECT version FROM results_change ORDER BY version")
        .all<{ version: number }>()
    ).results.map((row) => row.version);

  const pickMeet = (meets: AdminMeet[], meetSlug: string) => {
    const found = meets.find((m) => m.slug === meetSlug);
    expect(found).toBeDefined();
    return found as AdminMeet;
  };

  // Sets the stored entry of the meet with this slug to `events`, keeping the stored tags unless
  // `meta` is given.
  const forge = async (
    slug: string,
    events: number,
    meta?: { version: string; format: string },
  ) => {
    const id = await meetIdOf(slug);
    const stored = await storedChecks();
    const tags = meta ?? ((await storedMeta()) as { version: string; format: string });
    await putStored({ ...stored, [id]: { ...stored[id], events } }, tags);
  };

  const seedClubs = async (...ids: string[]) => {
    for (const id of ids) {
      const tail = id.slice(2).toUpperCase();
      await run(
        "INSERT INTO club (id, code, name) VALUES (?, ?, ?)",
        id,
        `K${tail}`,
        `Club Fictif ${tail}`,
      );
    }
  };

  // n meets with one result each that no write in the cases below touches.
  const seedFillers = async (n: number) => {
    await seedClubs("k-f");
    for (let i = 0; i < n; i++) {
      const meet = await seedMeet(`f${i}`, `Rencontre Fictive Temoin ${i}`);
      const event = await seedEvent(meet, `ev-f${i}`, "1m");
      await seedDiver(`dv-f${i}`, `BASE, F${i}`);
      await seedResult(event, `en-f${i}`, "k-f", `dv-f${i}`);
    }
  };

  const seedOne = async (code: string, diverId: string, name: string, clubId: string) => {
    const meet = await seedMeet(code, `Rencontre Fictive ${code}`);
    const event = await seedEvent(meet, `ev-${code}`, "1m");
    await seedDiver(diverId, name);
    await seedResult(event, `en-${code}`, clubId, diverId);
    return meet;
  };

  // The all-meets statement and the some-meets statement bound with every meet id return the same
  // rows.
  const sameRows = async () => {
    type Row = Record<string, unknown>;
    const all = await worker.db.prepare(MEET_CHECKS_SQL).all<Row>();
    const ids = all.results.map((row) => row.meet_id as string);
    const some = await worker.db.prepare(MEET_CHECKS_SOME_SQL).bind(JSON.stringify(ids)).all<Row>();
    const normalize = (rows: Row[]) =>
      rows
        .map((row) => ({
          ...row,
          clubs: row.clubs === null ? [] : (JSON.parse(row.clubs as string) as string[]).sort(),
        }))
        .sort((a, b) => ((a.meet_id as string) < (b.meet_id as string) ? -1 : 1));
    expect(ids.length).toBeGreaterThan(0);
    expect(normalize(some.results)).toEqual(normalize(all.results));
  };

  let ordinal = 0;
  const seedMeet = async (code: string, name: string) => {
    const slug = code.repeat(32);
    await run(
      "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      `sf-${code}`,
      `https://results.example.invalid/${slug}.pdf`,
      slug,
      "2026-03-01T00:00:00Z",
      "iss_booklet",
      "1.0.0",
      "ingested",
      `iss_booklet/${slug}.pdf`,
      "[]",
    );
    await run(
      "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
      `m-${code}`,
      slug,
      name,
      "Bassin Fictif",
      "2026-04-01",
      "2026-04-02",
      `sf-${code}`,
    );
    return `m-${code}`;
  };
  const seedEvent = async (meetId: string, eventId: string, apparatus: string) => {
    await run(
      "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES (?, ?, ?, 1, 'Epreuve fictive', 'M', 'Open', ?, 'final')",
      eventId,
      meetId,
      ordinal++,
      apparatus,
    );
    return eventId;
  };
  const diverNames = new Map<string, string>();
  const seedDiver = async (diverId: string, name: string) => {
    diverNames.set(diverId, name);
    await run("INSERT INTO diver (id, display_name, sex) VALUES (?, ?, 'M')", diverId, name);
    await run(
      "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES (?, ?, ?, ?)",
      `al-${diverId}`,
      diverId,
      name,
      `norm-${diverId}`,
    );
  };
  const seedResult = async (eventId: string, entryId: string, clubId: string, diverId: string) => {
    await run(
      "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, carried_total, total, status) VALUES (?, ?, ?, 2, 'Open', ?, NULL, 110, 'ranked')",
      entryId,
      eventId,
      ordinal++,
      clubId,
    );
    let round = 1;
    for (const points of [50, 60]) {
      await run(
        "INSERT INTO dive (entry_id, round_no, code, dd, scores, points, running_total, performed, check_status) VALUES (?, ?, '101C', 1.5, '[7,7,7]', ?, ?, 1, 'ok')",
        entryId,
        round++,
        points,
        points,
      );
    }
    await run(
      "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?, 1, ?, ?, ?)",
      entryId,
      diverId,
      `al-${diverId}`,
      diverNames.get(diverId) ?? diverId,
    );
  };

  const madeUpBooklet = (meet: Partial<ParsedBooklet["meet"]>, eventIndexes: number[]) => {
    const base = parseIssBooklet(meetFixtureText);
    const events = eventIndexes.map((index) => {
      const event = base.events[index];
      if (event === undefined) throw new Error(`The meet fixture has no event ${index}`);
      return { ...event, entries: event.entries.map((entry) => ({ ...entry, club: "CLUBQ" })) };
    });
    return { meet: { ...base.meet, ...meet }, events, problems: [] } satisfies ParsedBooklet;
  };
  const bookletX = madeUpBooklet(
    {
      name: "Rencontre Fictive Ancienne",
      venue: "Piscine Fictive",
      startDate: "2026-01-10",
      endDate: "2026-01-10",
    },
    [2],
  );
  const bookletX2 = madeUpBooklet(
    {
      name: "Rencontre Fictive Ancienne",
      venue: "Piscine Fictive",
      startDate: "2026-01-10",
      endDate: "2026-01-10",
    },
    [2, 3],
  );
  const bookletY = madeUpBooklet(
    {
      name: "Rencontre Fictive Nouvelle",
      venue: "Piscine Fictive",
      startDate: "2026-06-20",
      endDate: "2026-06-21",
    },
    [0, 1],
  );

  test("a repeat admin meets list serves the stored result checks; a stale, older-format or incomplete copy is rebuilt", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    const first = await adminMeets();
    expect(first.map((m) => m.slug)).toEqual([SHA_A]);
    const current = { version: String(await resultsVersion()), format: ADMIN_MEET_CHECKS_FORMAT };
    expect(await storedMeta()).toEqual(current);

    const id = await meetIdOf(SHA_A);
    const stored = await storedChecks();
    expect(Object.keys(stored)).toEqual([id]);
    const forged = { [id]: { ...stored[id], events: 99 } };

    await putStored(forged, current);
    expect(await adminMeets()).toEqual(first.map((m) => ({ ...m, events: 99 })));

    await putStored(forged, { ...current, version: "-1" });
    expect(await adminMeets()).toEqual(first);
    expect(await storedMeta()).toEqual(current);

    await putStored(forged, { ...current, format: "0" });
    expect(await adminMeets()).toEqual(first);
    expect(await storedMeta()).toEqual(current);

    await putStored({}, current);
    expect(await adminMeets()).toEqual(first);
    expect(Object.keys(await storedChecks())).toEqual([id]);
    expect(await storedMeta()).toEqual(current);
  });

  test("each results write makes the next admin meets list show the new count", async () => {
    for (const [clubId, code, name] of [
      ["k-a", "KA", "Club Fictif A"],
      ["k-y", "KY", "Club Fictif Y"],
    ]) {
      await run("INSERT INTO club (id, code, name) VALUES (?, ?, ?)", clubId, code, name);
    }
    const c1 = await seedMeet("c1", "Rencontre Fictive Noms");
    const c2 = await seedMeet("c2", "Rencontre Fictive Doublon");
    const c3 = await seedMeet("c3", "Rencontre Fictive Fusion");
    const c4 = await seedMeet("c4", "Rencontre Fictive Deux Clubs");
    const e1 = await seedEvent(c1, "ev-c1", "1m");
    const e2 = await seedEvent(c2, "ev-c2", "1m");
    const e3 = await seedEvent(c3, "ev-c3", "1m");
    const e4 = await seedEvent(c4, "ev-c4", "1m");
    const e4b = await seedEvent(c4, "ev-c4b", "3m");
    for (const [diverId, name] of [
      ["dv-deux", "BASE, Deux"],
      ["dv-marc", "SANSVIRGULE Marc"],
      ["dv-ana", "DOUBLON, Ana"],
      ["dv-anna", "DOUBLON, Anna"],
      ["dv-rita", "REJET, Rita"],
      ["dv-rina", "REJET, Rina"],
      ["dv-tom", "FUSION, Tom"],
      ["dv-theo", "FUSION, Theo"],
      ["dv-dan", "DEUXCLUBS, Dan"],
    ] as const) {
      await seedDiver(diverId, name);
    }
    await seedResult(e1, "en-deux", "k-a", "dv-deux");
    await seedResult(e1, "en-marc", "k-a", "dv-marc");
    await seedResult(e2, "en-ana", "k-a", "dv-ana");
    await seedResult(e2, "en-anna", "k-a", "dv-anna");
    await seedResult(e2, "en-rita", "k-a", "dv-rita");
    await seedResult(e2, "en-rina", "k-a", "dv-rina");
    await seedResult(e3, "en-tom", "k-a", "dv-tom");
    await seedResult(e3, "en-theo", "k-a", "dv-theo");
    await seedResult(e4, "en-dan-a", "k-a", "dv-dan");
    await seedResult(e4b, "en-dan-y", "k-y", "dv-dan");

    const slug = (code: string) => code.repeat(32);
    const pick = (meets: AdminMeet[], meetSlug: string) => {
      const found = meets.find((m) => m.slug === meetSlug);
      expect(found).toBeDefined();
      return found as AdminMeet;
    };
    // The load after a write: it takes the given path, equals a load rebuilt from D1, the stored
    // copy is tagged with the current results version, and the change log is emptied.
    const load = async (path: "partial" | "full") => {
      const loaded = await recordedLoad();
      expect(loaded.path).toBe(path);
      expect(loaded.meets).toEqual(await rebuilt());
      expect((await storedMeta())?.version).toBe(String(await resultsVersion()));
      expect(await changeVersions()).toEqual([]);
      return loaded.meets;
    };
    const ingestCandidate = async (aliasA: string, aliasB: string) => {
      const res = await worker.fetch("/api/ingest/candidates", {
        method: "POST",
        headers: {
          authorization: `Bearer ${INGEST_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ candidates: [{ aliasA, aliasB, score: 1 }] }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { inserted: number }).inserted).toBe(1);
    };
    const candidateIdOf = async (aliasA: string, aliasB: string) =>
      (
        await worker.db
          .prepare("SELECT id FROM merge_candidate WHERE alias_a = ? AND alias_b = ?")
          .bind(aliasA, aliasB)
          .first<{ id: string }>()
      )?.id ?? "";

    let meets = await load("full");
    await sameRows();
    expect(pick(meets, slug("c1")).checks.nameNoComma).toBe(1);
    expect(pick(meets, slug("c2")).checks.openCandidates).toBe(0);
    expect(pick(meets, slug("c3")).checks.diverTwiceInEvent).toBe(0);
    expect(pick(meets, slug("c4")).checks.diverTwoClubs).toBe(1);

    // 1. rename
    expect(
      (await adminPost("/admin/api/divers/dv-marc/rename", { displayName: "SANSVIRGULE, Marc" }))
        .status,
    ).toBe(200);
    meets = await load("partial");
    expect(pick(meets, slug("c1")).checks.nameNoComma).toBe(0);

    // 2. a candidate is added
    await ingestCandidate("al-dv-rina", "al-dv-rita");
    meets = await load("partial");
    expect(pick(meets, slug("c2")).checks.openCandidates).toBe(1);

    // 3. and rejected
    const rejectId = await candidateIdOf("al-dv-rina", "al-dv-rita");
    expect((await adminPost(`/admin/api/candidates/${rejectId}/reject`, {})).status).toBe(200);
    meets = await load("partial");
    expect(pick(meets, slug("c2")).checks.openCandidates).toBe(0);

    // 4. another one is added
    await ingestCandidate("al-dv-ana", "al-dv-anna");
    meets = await load("partial");
    await sameRows();
    expect(pick(meets, slug("c2")).checks.openCandidates).toBe(1);

    // 5. and merged
    const mergeId = await candidateIdOf("al-dv-ana", "al-dv-anna");
    expect(
      (await adminPost(`/admin/api/candidates/${mergeId}/merge`, { keepDiverId: "dv-ana" })).status,
    ).toBe(200);
    meets = await load("partial");
    await sameRows();
    expect(pick(meets, slug("c2")).checks.openCandidates).toBe(0);
    expect(pick(meets, slug("c2")).checks.diverTwiceInEvent).toBe(1);

    // 6. hand merge
    expect(
      (await adminPost("/admin/api/divers/dv-theo/merge", { keepDiverId: "dv-tom" })).status,
    ).toBe(200);
    meets = await load("partial");
    expect(pick(meets, slug("c3")).checks.diverTwiceInEvent).toBe(1);

    // 7. undo
    const undoId = (
      await worker.db
        .prepare("SELECT id FROM diver_merge_undo WHERE discarded_id = 'dv-theo'")
        .first<{ id: number }>()
    )?.id;
    expect((await adminPost(`/admin/api/merges/${undoId}/undo`, {})).status).toBe(200);
    meets = await load("partial");
    expect(pick(meets, slug("c3")).checks.diverTwiceInEvent).toBe(0);

    // 8. club merge
    expect(
      (await adminPost("/admin/api/clubs/merge", { fromClubId: "k-y", toClubId: "k-a" })).status,
    ).toBe(200);
    // k-a reaches all four meets, more than half
    meets = await load("full");
    expect(pick(meets, slug("c4")).checks.diverTwoClubs).toBe(0);

    // 9. a booklet is ingested
    const shaX = "c5".repeat(32);
    const shaY = "c6".repeat(32);
    await ingestBooklet(bookletX, shaX);
    meets = await load("partial");
    expect(pick(meets, shaX).events).toBe(1);
    expect(pick(meets, shaX).checks.clubOnlyHere).toBe(1);

    // 10. a second booklet shares its club
    await ingestBooklet(bookletY, shaY);
    meets = await load("partial");
    const y = pick(meets, shaY);
    expect(y.events).toBe(2);
    expect(Object.values(y.checks)).toEqual(new Array(16).fill(0));
    expect(pick(meets, shaX).checks.clubOnlyHere).toBe(0);

    // 11. the first booklet is read again with one more event
    expect((await postIngest(bookletX2, shaX, { version: "1.1.0", reread: true })).status).toBe(
      201,
    );
    meets = await load("partial");
    expect(pick(meets, shaX).events).toBe(2);

    // 12. a linked file: a new source for results already stored
    const shaZ = "c7".repeat(32);
    const linked = await postIngest(bookletY, shaZ);
    expect(linked.status).toBe(201);
    expect(((await linked.json()) as { operation: string }).operation).toBe("linked");
    meets = await load("partial");
    expect(meets.some((m) => m.slug === shaZ)).toBe(false);

    // 13. a re-read whose results match another meet merges the two
    expect((await postIngest(bookletY, shaX, { version: "1.2.0", reread: true })).status).toBe(201);
    meets = await load("partial");
    const merged = meets.filter((m) => m.slug === shaX || m.slug === shaY);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.events).toBe(2);
    await sameRows();
  });

  test("several results writes before one admin meets load equal a full rebuild", async () => {
    await seedClubs("k-a", "k-b", "k-c", "k-d");
    await seedFillers(10);
    await seedOne("a1", "dv-a1", "FUSION, Un", "k-b");
    await seedOne("a2", "dv-a2", "FUSION, Deux", "k-a");
    await seedOne("a3", "dv-a3", "FUSION, Trois", "k-a");
    await seedOne("a4", "dv-a4", "CLUB, Quatre", "k-c");
    const shaX = "c5".repeat(32);
    const shaY = "c6".repeat(32);
    await ingestBooklet(bookletX, shaX);
    await ingestBooklet(bookletY, shaY);
    expect((await recordedLoad()).path).toBe("full");

    expect(
      (await adminPost("/admin/api/divers/dv-a1/merge", { keepDiverId: "dv-a2" })).status,
    ).toBe(200);
    expect(
      (await adminPost("/admin/api/divers/dv-a2/merge", { keepDiverId: "dv-a3" })).status,
    ).toBe(200);
    expect(
      (await adminPost("/admin/api/clubs/merge", { fromClubId: "k-b", toClubId: "k-c" })).status,
    ).toBe(200);
    expect(
      (await adminPost("/admin/api/clubs/merge", { fromClubId: "k-c", toClubId: "k-d" })).status,
    ).toBe(200);
    expect((await postIngest(bookletY, shaX, { version: "1.1.0", reread: true })).status).toBe(201);

    const loaded = await recordedLoad();
    expect(loaded.path).toBe("partial");
    expect(loaded.meets).toEqual(await rebuilt());
    expect(loaded.meets.filter((m) => m.slug === shaX || m.slug === shaY)).toHaveLength(1);
    expect(await changeVersions()).toEqual([]);
  });

  test("a partial admin meets load keeps untouched meets, recomputes the touched one and empties the change log", async () => {
    await seedClubs("k-a");
    await seedFillers(3);
    await seedOne("b1", "dv-b1", "SANSVIRGULE Bun", "k-a");
    expect((await recordedLoad()).path).toBe("full");
    await forge("f0".repeat(32), 99);
    await forge("b1".repeat(32), 99);
    expect(
      (await adminPost("/admin/api/divers/dv-b1/rename", { displayName: "SANSVIRGULE, Bun" }))
        .status,
    ).toBe(200);

    const loaded = await recordedLoad();
    expect(loaded.path).toBe("partial");
    expect(pickMeet(loaded.meets, "f0".repeat(32)).events).toBe(99);
    const b1 = pickMeet(loaded.meets, "b1".repeat(32));
    expect(b1.events).toBe(1);
    expect(b1.checks.nameNoComma).toBe(0);
    expect(await changeVersions()).toEqual([]);

    const again = await recordedLoad();
    expect(again.path).toBe("stored");
    expect(again.sqls.some((query) => query.includes("results_change"))).toBe(false);
  });

  test("a results write during an admin meets load is applied by the next load", async () => {
    await seedClubs("k-a");
    await seedFillers(2);
    await seedOne("b1", "dv-b1", "SANSVIRGULE Bun", "k-a");
    await seedOne("b2", "dv-b2", "SANSVIRGULE Bdeux", "k-a");
    await recordedLoad();
    const v0 = await resultsVersion();
    expect(
      (await adminPost("/admin/api/divers/dv-b1/rename", { displayName: "SANSVIRGULE, Bun" }))
        .status,
    ).toBe(200);

    // The load holds right after its meet-row read.
    const rowsRead = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let first = true;
    const heldDb = {
      prepare: (query: string) => worker.db.prepare(query),
      batch: async (statements: D1PreparedStatement[]) => {
        const result = await worker.db.batch(statements);
        if (first) {
          first = false;
          rowsRead.resolve();
          await gate.promise;
        }
        return result;
      },
    } as unknown as D1Database;
    const pending = listAdminMeets(heldDb, worker.raw);
    await rowsRead.promise;
    expect(
      (await adminPost("/admin/api/divers/dv-b2/rename", { displayName: "SANSVIRGULE, Bdeux" }))
        .status,
    ).toBe(200);
    gate.resolve();
    const reply = await pending;

    expect(pickMeet(reply, "b1".repeat(32)).checks.nameNoComma).toBe(0);
    expect(pickMeet(reply, "b2".repeat(32)).checks.nameNoComma).toBe(1);
    expect((await storedMeta())?.version).toBe(String(v0 + 1));
    expect(await changeVersions()).toEqual([v0 + 2]);

    const loaded = await recordedLoad();
    expect(loaded.path).toBe("partial");
    expect(loaded.meets).toEqual(await rebuilt());
    expect(pickMeet(loaded.meets, "b2".repeat(32)).checks.nameNoComma).toBe(0);
  });

  test("touched meets over half and a gap over 1,000 writes rebuild every meet", async () => {
    await seedClubs("k-a", "k-b", "k-x");
    await seedOne("d1", "dv-d1", "BASE, Dun", "k-a");
    await seedOne("d2", "dv-d2", "BASE, Ddeux", "k-a");
    await seedOne("d3", "dv-d3", "BASE, Dtrois", "k-b");
    await recordedLoad();
    await forge("d3".repeat(32), 99);
    expect(
      (await adminPost("/admin/api/clubs/merge", { fromClubId: "k-x", toClubId: "k-a" })).status,
    ).toBe(200);
    let loaded = await recordedLoad();
    // 2 of 3 meets
    expect(loaded.path).toBe("full");
    expect(pickMeet(loaded.meets, "d3".repeat(32)).events).toBe(1);

    await forge("d3".repeat(32), 99, {
      version: String((await resultsVersion()) - 1001),
      format: ADMIN_MEET_CHECKS_FORMAT,
    });
    loaded = await recordedLoad();
    expect(loaded.path).toBe("full");
    expect(loaded.sqls).not.toContain(CHANGE_ROWS_SQL);
    expect(pickMeet(loaded.meets, "d3".repeat(32)).events).toBe(1);
    expect((await storedMeta())?.version).toBe(String(await resultsVersion()));
  });

  test("a missing change row or a copy older than the change log rebuilds every meet", async () => {
    await seedClubs("k-a");
    await seedFillers(2);
    await seedOne("e1", "dv-e1", "BASE, Eun", "k-a");
    await seedOne("e2", "dv-e2", "BASE, Edeux", "k-a");
    await recordedLoad();
    const v = await resultsVersion();
    await forge("f0".repeat(32), 99);
    for (const [diverId, displayName] of [
      ["dv-e1", "ESSAI, Un"],
      ["dv-e2", "ESSAI, Deux"],
    ]) {
      expect((await adminPost(`/admin/api/divers/${diverId}/rename`, { displayName })).status).toBe(
        200,
      );
    }
    expect(await resultsVersion()).toBe(v + 2);
    await run("DELETE FROM results_change WHERE version = ?", v + 1);

    let loaded = await recordedLoad();
    expect(loaded.path).toBe("full");
    expect(pickMeet(loaded.meets, "f0".repeat(32)).events).toBe(1);
    expect((await storedMeta())?.version).toBe(String(v + 2));
    expect(loaded.meets).toEqual(await rebuilt());

    expect(
      (await adminPost("/admin/api/divers/dv-e1/rename", { displayName: "ESSAI, Trois" })).status,
    ).toBe(200);
    expect((await recordedLoad()).path).toBe("partial");

    expect(
      (await adminPost("/admin/api/divers/dv-e2/rename", { displayName: "ESSAI, Quatre" })).status,
    ).toBe(200);
    await forge("f0".repeat(32), 99, {
      version: String(v + 2),
      format: ADMIN_MEET_CHECKS_FORMAT,
    });
    loaded = await recordedLoad();
    expect(loaded.path).toBe("full");
    expect(pickMeet(loaded.meets, "f0".repeat(32)).events).toBe(1);
    expect((await storedMeta())?.version).toBe(String(v + 4));
  });

  test("a refused write of a partial admin meets load keeps the change log for the next load", async () => {
    await seedClubs("k-a");
    await seedFillers(2);
    await seedOne("g1", "dv-g1", "SANSVIRGULE Gun", "k-a");
    await recordedLoad();
    const before = await storedMeta();
    await forge("f0".repeat(32), 99);
    expect(
      (await adminPost("/admin/api/divers/dv-g1/rename", { displayName: "SANSVIRGULE, Gun" }))
        .status,
    ).toBe(200);

    const down = new Error("R2 unavailable");
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const loaded = await recordedLoad({
        get: (key: string) => worker.raw.get(key),
        put: async () => {
          throw down;
        },
      } as unknown as R2Bucket);
      expect(loaded.path).toBe("partial");
      expect(pickMeet(loaded.meets, "g1".repeat(32)).checks.nameNoComma).toBe(0);
      expect(pickMeet(loaded.meets, "f0".repeat(32)).events).toBe(99);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(errSpy).toHaveBeenCalledWith(
        `Stored copy ${ADMIN_MEET_CHECKS_KEY}: R2 write failed, serving the built copy`,
        down,
      );
    } finally {
      errSpy.mockRestore();
    }
    expect(await storedMeta()).toEqual(before);
    expect(await changeVersions()).toHaveLength(1);

    const next = await recordedLoad();
    expect(next.path).toBe("partial");
    expect(pickMeet(next.meets, "f0".repeat(32)).events).toBe(99);
    expect(await changeVersions()).toEqual([]);
  });

  test("publish, bulk publish and edit keep the stored result checks and show at once", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await adminMeets();
    const current = { version: String(await resultsVersion()), format: ADMIN_MEET_CHECKS_FORMAT };
    const id = await meetIdOf(SHA_A);
    await putStored({ [id]: { ...(await storedChecks())[id], events: 99 } }, current);
    const version = await resultsVersion();
    const only = async () => {
      const meets = await adminMeets();
      expect(meets).toHaveLength(1);
      expect(await resultsVersion()).toBe(version);
      expect(await storedMeta()).toEqual(current);
      return meets[0] as AdminMeet;
    };

    await publish(SHA_A, true);
    let meet = await only();
    expect(meet.published).toBe(true);
    expect(meet.events).toBe(99);

    const bulk = await adminPost("/admin/api/meets/publish", { slugs: [SHA_A], published: false });
    expect(bulk.status).toBe(200);
    meet = await only();
    expect(meet.published).toBe(false);
    expect(meet.events).toBe(99);

    const edit = await adminPost(`/admin/api/meets/${SHA_A}/edit`, {
      name: "Rencontre Exemple 2026",
      venue: "",
      city: "",
      startDate: "2026-02-20",
      endDate: "2026-02-21",
      level: "",
    });
    expect(edit.status).toBe(200);
    meet = await only();
    expect(meet.events).toBe(99);
    expect(meet.checks.noVenue).toBe(1);
    expect(meet.checks.datesFromPrint).toBe(0);
    expect(meet.checks.eventsNotImported).toBe(0);
    expect(meet.startDate).toBe("2026-02-20");
  });

  for (const mode of ["read", "write"] as const) {
    test(`admin meets list answers from D1 when R2 refuses the ${mode} of the stored checks`, async () => {
      await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
      const expected = await adminMeets();
      const down = new Error("R2 unavailable");
      const bucket = (mode === "read"
        ? {
            get: async () => {
              throw down;
            },
            put: async () => {},
          }
        : {
            get: async () => null,
            put: async () => {
              throw down;
            },
          }) as unknown as R2Bucket;
      const token = await jwtIssuer.signToken({ email: ADMIN_OWNER });

      const errSpy = spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await handleAdmin(
          new Request("http://admin.test/admin/api/meets", {
            headers: { "cf-access-jwt-assertion": token },
          }),
          {
            DB: worker.db,
            RAW: bucket,
            ACCESS_ISSUER: jwtIssuer.issuer,
            ACCESS_ADMIN_MODE: "shared",
            ACCESS_AUD: jwtIssuer.audience,
            OWNER_EMAIL: ADMIN_OWNER,
          } as unknown as Bindings,
        );
        expect(res.status).toBe(200);
        expect(((await res.json()) as { meets: AdminMeet[] }).meets).toEqual(expected);
        expect(errSpy).toHaveBeenCalledTimes(1);
        expect(errSpy).toHaveBeenCalledWith(
          mode === "read"
            ? `Stored copy ${ADMIN_MEET_CHECKS_KEY}: R2 read failed, building from D1`
            : `Stored copy ${ADMIN_MEET_CHECKS_KEY}: R2 write failed, serving the built copy`,
          down,
        );
      } finally {
        errSpy.mockRestore();
      }
    });
  }
});

test("a stored copy's format follows its SQL text", () => {
  const sql = "SELECT slug FROM meet WHERE published = 1";
  expect(formatTag("1", sql)).toBe(formatTag("1", sql));
  expect(formatTag("1", `${sql} AND level = 'A'`)).not.toBe(formatTag("1", sql));
  expect(formatTag("2", sql)).not.toBe(formatTag("1", sql));
  // Copies stored before this change are tagged "1"; they must be rebuilt.
  expect(MEETS_LIST_FORMAT).not.toBe("1");
  expect(CLUBS_LIST_FORMAT).not.toBe("1");
  expect(DIVER_INDEX_FORMAT).not.toBe("1");
});
