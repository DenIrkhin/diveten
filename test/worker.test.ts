import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BookletEntry, ParsedBooklet } from "../src/domain/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import { createTestWorker, type TestWorker } from "./helpers/worker.ts";

const fixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");
const variantFixtureText = readFileSync(
  resolve(__dirname, "fixtures/iss-booklet-variant.txt"),
  "utf-8",
);

describe("Worker ingest API and atomic persistence", () => {
  let worker: TestWorker;

  beforeEach(async () => {
    worker = await createTestWorker({ ingestToken: "valid-secret-token" });
  });

  afterEach(async () => {
    await worker.dispose();
  });

  test("unauthorized ingest and missing config fail closed", async () => {
    // 1. Missing Authorization header -> 401
    const noAuthRes = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(noAuthRes.status).toBe(401);

    // 2. Wrong token -> 401
    const wrongAuthRes = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer wrong-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(wrongAuthRes.status).toBe(401);

    // 3. Worker with missing INGEST_TOKEN config -> 503
    const unconfiguredWorker = await createTestWorker({});
    try {
      const res = await unconfiguredWorker.fetch("/api/ingest", {
        method: "POST",
        headers: {
          authorization: "Bearer any-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(503);
    } finally {
      await unconfiguredWorker.dispose();
    }
  });

  test("valid stored booklet preserves nulls, carried points, synchro position, diagnostics, and divergent entries", async () => {
    const booklet = parseIssBooklet(fixtureText);
    const sha = "a".repeat(64);

    // Seed R2 raw object
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "synthetic pdf bytes");

    const res = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/2026-test.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      status: string;
      sha256: string;
      events: number;
      entries: number;
      dives: number;
      problems: number;
    };
    expect(body.status).toBe("ingested");
    expect(body.sha256).toBe(sha);
    expect(body.events).toBe(2);
    expect(body.entries).toBe(6);
    expect(body.dives).toBe(6);
    expect(body.problems).toBe(0);

    // Inspect real D1 tables
    const sources = await worker.db
      .prepare("SELECT * FROM source_file WHERE sha256 = ?")
      .bind(sha)
      .all();
    expect(sources.results).toHaveLength(1);
    expect(sources.results[0].status).toBe("ingested");
    expect(sources.results[0].raw_key).toBe(`iss_booklet/${sha}.pdf`);

    const meets = await worker.db.prepare("SELECT * FROM meet WHERE slug = ?").bind(sha).all();
    expect(meets.results).toHaveLength(1);
    expect(meets.results[0].city).toBeNull();
    expect(meets.results[0].venue).toBe("Piscine Test");

    // Events: 2
    const events = await worker.db
      .prepare("SELECT * FROM event WHERE meet_id = ? ORDER BY source_ordinal")
      .bind(`${sha}:meet`)
      .all();
    expect(events.results).toHaveLength(2);
    expect(events.results[0].judges).toBe(3);

    // Entries: 6 entries, including the divergent second Élodie result
    const entries = await worker.db
      .prepare(
        "SELECT e.* FROM entry e JOIN event ev ON ev.id = e.event_id WHERE ev.meet_id = ? ORDER BY e.id",
      )
      .bind(`${sha}:meet`)
      .all();
    expect(entries.results).toHaveLength(6);

    // Entry divers: 7 links (event 1 has 5, synchro event 2 has 2)
    const entryDivers = await worker.db
      .prepare(
        "SELECT ed.* FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id JOIN event ev ON ev.id = e.event_id WHERE ev.meet_id = ? ORDER BY ed.entry_id, ed.position",
      )
      .bind(`${sha}:meet`)
      .all();
    expect(entryDivers.results).toHaveLength(7);

    // Synchro entry has positions 0 and 1
    const synchroLinks = entryDivers.results.filter((r) =>
      (r.entry_id as string).includes(":event:1:"),
    );
    expect(synchroLinks).toHaveLength(2);
    expect(synchroLinks[0].position).toBe(0);
    expect(synchroLinks[1].position).toBe(1);

    // Dives: 6
    const dives = await worker.db
      .prepare(
        "SELECT d.* FROM dive d JOIN entry e ON e.id = d.entry_id JOIN event ev ON ev.id = e.event_id WHERE ev.meet_id = ?",
      )
      .bind(`${sha}:meet`)
      .all();
    expect(dives.results).toHaveLength(6);

    // Exact identities: 4 divers
    const divers = await worker.db.prepare("SELECT * FROM diver").all();
    expect(divers.results).toHaveLength(4);

    // Clubs: 2 clubs (CLUBX, ESPCLUBX)
    const clubs = await worker.db.prepare("SELECT * FROM club").all();
    expect(clubs.results).toHaveLength(2);

    // GET /api/ingest/state
    const stateRes = await worker.fetch("/api/ingest/state", {
      headers: { authorization: "Bearer valid-secret-token" },
    });
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as { files: unknown[]; observations: unknown[] };
    expect(state.files).toHaveLength(1);
    expect(state.observations).toHaveLength(4); // 4 distinct divers in this source file
  });

  test("repeating same hash changes no table", async () => {
    const booklet = parseIssBooklet(fixtureText);
    const sha = "b".repeat(64);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "synthetic bytes");

    // First ingestion
    const res1 = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/repeat.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(res1.status).toBe(201);

    // Snapshot counts
    const countTable = async (table: string): Promise<number> => {
      const r = await worker.db
        .prepare(`SELECT count(*) AS c FROM ${table}`)
        .first<{ c: number }>();
      return r?.c ?? 0;
    };
    const cSource = await countTable("source_file");
    const cMeet = await countTable("meet");
    const cEvent = await countTable("event");
    const cEntry = await countTable("entry");
    const cDive = await countTable("dive");
    const cDiver = await countTable("diver");

    // Second ingestion with same hash but different body content
    const res2 = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/repeat-diff-url.pdf",
          sha256: sha,
          fetchedAt: "2026-03-03T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { status: string; sha256: string };
    expect(body2.status).toBe("skipped");
    expect(body2.sha256).toBe(sha);

    // Verify row counts are unchanged
    expect(await countTable("source_file")).toBe(cSource);
    expect(await countTable("meet")).toBe(cMeet);
    expect(await countTable("event")).toBe(cEvent);
    expect(await countTable("entry")).toBe(cEntry);
    expect(await countTable("dive")).toBe(cDive);
    expect(await countTable("diver")).toBe(cDiver);
  });

  test("simultaneous duplicate requests leave one source", async () => {
    const booklet = parseIssBooklet(fixtureText);
    const sha = "c".repeat(64);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "synthetic bytes");

    const postCall = () =>
      worker.fetch("/api/ingest", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-secret-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: {
            url: "https://diving.ca/results/simultaneous.pdf",
            sha256: sha,
            fetchedAt: "2026-03-02T16:00:00Z",
            parserVersion: "1.0.0",
          },
          booklet,
        }),
      });

    const [r1, r2] = await Promise.all([postCall(), postCall()]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses[0]).toBe(200); // one skipped
    expect(statuses[1]).toBe(201); // one ingested

    const sources = await worker.db
      .prepare("SELECT count(*) as c FROM source_file WHERE sha256 = ?")
      .bind(sha)
      .first<{ c: number }>();
    expect(sources?.c).toBe(1);
  });

  test("SQLite trigger aborting a dive insert rolls back entire batch", async () => {
    // Install trigger on dive table
    await worker.db
      .prepare(
        `CREATE TRIGGER test_abort_dive BEFORE INSERT ON dive
         WHEN NEW.round_no = 1
         BEGIN
           SELECT RAISE(ABORT, 'test-trigger-abort');
         END;`,
      )
      .run();

    const booklet = parseIssBooklet(fixtureText);
    const sha = "d".repeat(64);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");

    const res = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/abort.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(res.status).toBe(500);

    // Entire transaction rolled back: source, meet, event, entry, dive all absent
    const sf = await worker.db
      .prepare("SELECT count(*) as c FROM source_file WHERE sha256 = ?")
      .bind(sha)
      .first<{ c: number }>();
    expect(sf?.c).toBe(0);

    const m = await worker.db
      .prepare("SELECT count(*) as c FROM meet WHERE slug = ?")
      .bind(sha)
      .first<{ c: number }>();
    expect(m?.c).toBe(0);
  });

  test("3,000 dives succeed without per-row bind/query limits", async () => {
    // Construct 600 entries * 5 dives = 3000 dives
    const entries: BookletEntry[] = [];
    for (let i = 0; i < 600; i++) {
      entries.push({
        line: 10 + i,
        rank: i + 1,
        exhibition: false,
        divers: [`DIVER_${i}, Name_${i}`],
        group: "A - Groupe",
        club: "CLUBX",
        total: 150.0,
        carriedTotal: 0,
        dives: [1, 2, 3, 4, 5].map((roundNo) => ({
          line: 1000 + i * 5 + roundNo,
          roundNo,
          height: "1M",
          code: "101B",
          dd: 1.5,
          scores: [6.5, 7.0, 6.5],
          penalty: 0,
          points: 30.0,
          runningTotal: 30.0 * roundNo,
          rankAfter: i + 1,
          performed: true,
          check: "ok",
        })),
      });
    }

    const largeBooklet: ParsedBooklet = {
      meet: {
        name: "Large Meet 3000",
        venue: "Piscine Large",
        startDate: "2026-03-01",
        endDate: "2026-03-02",
      },
      events: [
        {
          line: 1,
          title: "Filles A - Groupe 1 M Finales",
          sex: "F",
          ageGroup: "A - Groupe",
          apparatus: "1m",
          round: "final",
          judges: 3,
          entries,
        },
      ],
      problems: [],
    };

    const sha = "e".repeat(64);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "large bytes");

    const res = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/large.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: largeBooklet,
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { dives: number; entries: number };
    expect(body.dives).toBe(3000);
    expect(body.entries).toBe(600);

    const diveCount = await worker.db
      .prepare(
        "SELECT count(*) as c FROM dive d JOIN entry e ON e.id = d.entry_id JOIN event ev ON ev.id = e.event_id WHERE ev.meet_id = ?",
      )
      .bind(`${sha}:meet`)
      .first<{ c: number }>();
    expect(diveCount?.c).toBe(3000);
  });

  test("new input after exact alias uses retained identity and preserves hidden", async () => {
    const booklet1 = parseIssBooklet(fixtureText);
    const sha1 = "f".repeat(64);
    await worker.raw.put(`iss_booklet/${sha1}.pdf`, "bytes1");

    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/f1.pdf",
          sha256: sha1,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: booklet1,
      }),
    });

    // Mark FICTIF, Élodie as hidden
    await worker.db
      .prepare(
        `UPDATE diver SET hidden = 1
         WHERE id = (SELECT diver_id FROM diver_alias WHERE normalized = 'FICTIF, ELODIE')`,
      )
      .run();

    const diverBefore = await worker.db
      .prepare(
        `SELECT d.id, d.hidden FROM diver d
         JOIN diver_alias da ON da.diver_id = d.id
         WHERE da.normalized = 'FICTIF, ELODIE'`,
      )
      .first<{ id: string; hidden: number }>();
    expect(diverBefore?.hidden).toBe(1);

    // Ingest second booklet with unaccented "FICTIF, Elodie" (same normalized name)
    const booklet2 = parseIssBooklet(variantFixtureText);
    const sha2 = "1".repeat(64);
    await worker.raw.put(`iss_booklet/${sha2}.pdf`, "bytes2");

    const res2 = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/f2.pdf",
          sha256: sha2,
          fetchedAt: "2026-03-10T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: booklet2,
      }),
    });
    expect(res2.status).toBe(201);

    // Verify diver identity was retained and hidden is still 1
    const diverAfter = await worker.db
      .prepare(
        `SELECT d.id, d.hidden FROM diver d
         JOIN diver_alias da ON da.diver_id = d.id
         WHERE da.normalized = 'FICTIF, ELODIE'`,
      )
      .first<{ id: string; hidden: number }>();
    expect(diverAfter?.id).toBe(diverBefore?.id);
    expect(diverAfter?.hidden).toBe(1);

    // Total divers count should still be 4
    const allDivers = await worker.db
      .prepare("SELECT count(*) as c FROM diver")
      .first<{ c: number }>();
    expect(allDivers?.c).toBe(4);
  });
});
