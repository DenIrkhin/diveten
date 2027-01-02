import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { generateKeyPair, SignJWT } from "jose";
import type { BookletDive, BookletEntry, ParsedBooklet } from "../src/domain/types.ts";
import { BOOKLET_PARSER_VERSION } from "../src/ingest/booklet.ts";
import {
  countPlannedBookletRows,
  DAILY_INGEST_ROW_BUDGET,
  INGEST_REQUEST_ROW_CEILING,
} from "../src/ingest/budget.ts";
import { DEFAULT_SOURCE_PAGES } from "../src/ingest/source-pages.ts";
import type { DiverObservation } from "../src/ingest/types.ts";
import { generateCandidates } from "../src/match/names.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import { buildAdminStatus } from "../worker/admin/status.ts";
import {
  calendarMonthRange,
  calendarSpan,
  defaultCalendarDay,
  filterCalendarEntries,
  monthWeeks,
  openingMonth,
  parseCalendarState,
  shiftMonth,
  sortCalendarEntries,
  splitCalendarEntries,
  torontoToday,
} from "../worker/app/calendar.ts";
import { getVisibleClub, listEvents } from "../worker/app/data.ts";
import { meetLevel } from "../worker/app/level.ts";
import { ADMIN_TEXT, formatDateRange, formatMonth } from "../worker/i18n.ts";
import { IngestRequestRowCeilingError, storeBookletAtomic } from "../worker/store.ts";
import {
  applyMigration,
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const fixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");
const variantFixtureText = readFileSync(
  resolve(__dirname, "fixtures/iss-booklet-variant.txt"),
  "utf-8",
);
const meetFixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-meet.txt"), "utf-8");
const fixture = (name: string) =>
  readFileSync(resolve(__dirname, `fixtures/iss-booklet-${name}.txt`), "utf-8");

describe("Worker ingest API and atomic persistence", () => {
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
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
    expect(state.observations).toHaveLength(4); // 4 distinct divers across the file observations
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

  test("rejects structurally invalid records with 400 and leaves database untouched", async () => {
    const validBaseBooklet = {
      meet: {
        name: "Valid Meet",
        venue: "Valid Pool",
        startDate: "2026-01-01",
        endDate: "2026-01-02",
      },
      problems: [{ line: 1, reason: "sample problem" }],
      events: [
        {
          line: 1,
          title: "Event 1",
          sex: "F",
          ageGroup: "Open",
          apparatus: "1m",
          round: "final",
          judges: 3,
          entries: [
            {
              line: 2,
              rank: 1,
              status: "ranked",
              divers: ["DOE, JANE"],
              group: "Open",
              club: "CLUB1",
              total: 100,
              carriedTotal: 0,
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  height: "1m",
                  diverIndexes: [],
                  code: "101A",
                  dd: 1.4,
                  scores: [7, 7, 7],
                  penalty: 0,
                  points: 29.4,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok",
                },
              ],
            },
          ],
        },
      ],
    };

    const validSource = {
      url: "https://diving.ca/results/test.pdf",
      sha256: "9".repeat(64),
      fetchedAt: "2026-01-01T00:00:00Z",
      parserVersion: "1.0.0",
    };

    const invalidCases: Array<{ label: string; payload: unknown }> = [
      { label: "top-level null", payload: null },
      { label: "top-level array", payload: [] },
      { label: "null source", payload: { source: null, booklet: validBaseBooklet } },
      { label: "null booklet", payload: { source: validSource, booklet: null } },
      {
        label: "null meet",
        payload: { source: validSource, booklet: { ...validBaseBooklet, meet: null } },
      },
      {
        label: "non-string meet name",
        payload: {
          source: validSource,
          booklet: { ...validBaseBooklet, meet: { ...validBaseBooklet.meet, name: 123 } },
        },
      },
      {
        label: "non-string sha256",
        payload: { source: { ...validSource, sha256: 12345 }, booklet: validBaseBooklet },
      },
      {
        label: "invalid sha256 format",
        payload: { source: { ...validSource, sha256: "not-64-hex" }, booklet: validBaseBooklet },
      },
      {
        label: "empty fetchedAt",
        payload: { source: { ...validSource, fetchedAt: "   " }, booklet: validBaseBooklet },
      },
      {
        label: "empty parserVersion",
        payload: { source: { ...validSource, parserVersion: "" }, booklet: validBaseBooklet },
      },
      {
        label: "null problems item",
        payload: { source: validSource, booklet: { ...validBaseBooklet, problems: [null] } },
      },
      {
        label: "null events array item",
        payload: { source: validSource, booklet: { ...validBaseBooklet, events: [null] } },
      },
      {
        label: "invalid sex enum",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [{ ...validBaseBooklet.events[0], sex: "FEMALE" }],
          },
        },
      },
      {
        label: "invalid apparatus enum",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [{ ...validBaseBooklet.events[0], apparatus: "trampoline" }],
          },
        },
      },
      {
        label: "invalid round enum",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [{ ...validBaseBooklet.events[0], round: "quarterfinal" }],
          },
        },
      },
      {
        label: "null entries item",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [{ ...validBaseBooklet.events[0], entries: [null] }],
          },
        },
      },
      {
        label: "unknown entry status",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [{ ...validBaseBooklet.events[0].entries[0], status: "guest" }],
              },
            ],
          },
        },
      },
      {
        label: "string total",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [{ ...validBaseBooklet.events[0].entries[0], total: "bad" }],
              },
            ],
          },
        },
      },
      {
        label: "five participants in divers",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [
                  {
                    ...validBaseBooklet.events[0].entries[0],
                    divers: ["D1, A", "D2, B", "D3, C", "D4, D", "D5, E"],
                  },
                ],
              },
            ],
          },
        },
      },
      {
        label: "dive diver index outside the entry's divers",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [
                  {
                    ...validBaseBooklet.events[0].entries[0],
                    dives: [
                      { ...validBaseBooklet.events[0].entries[0].dives[0], diverIndexes: [1] },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      {
        label: "zero participants in divers",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [{ ...validBaseBooklet.events[0].entries[0], divers: [] }],
              },
            ],
          },
        },
      },
      {
        label: "null dives item",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [{ ...validBaseBooklet.events[0].entries[0], dives: [null] }],
              },
            ],
          },
        },
      },
      {
        label: "string runningTotal",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [
                  {
                    ...validBaseBooklet.events[0].entries[0],
                    dives: [
                      { ...validBaseBooklet.events[0].entries[0].dives[0], runningTotal: "bad" },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      {
        label: "string performed boolean",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [
                  {
                    ...validBaseBooklet.events[0].entries[0],
                    dives: [
                      { ...validBaseBooklet.events[0].entries[0].dives[0], performed: "true" },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      {
        label: "invalid dive check enum",
        payload: {
          source: validSource,
          booklet: {
            ...validBaseBooklet,
            events: [
              {
                ...validBaseBooklet.events[0],
                entries: [
                  {
                    ...validBaseBooklet.events[0].entries[0],
                    dives: [
                      { ...validBaseBooklet.events[0].entries[0].dives[0], check: "not_a_check" },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    ];

    for (const c of invalidCases) {
      const res = await worker.fetch("/api/ingest", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-secret-token",
          "content-type": "application/json",
        },
        body: JSON.stringify(c.payload),
      });
      expect(res.status).toBe(400);
    }

    const countTable = async (table: string): Promise<number> => {
      const r = await worker.db
        .prepare(`SELECT count(*) AS c FROM ${table}`)
        .first<{ c: number }>();
      return r?.c ?? 0;
    };
    expect(await countTable("source_file")).toBe(0);
    expect(await countTable("meet")).toBe(0);
    expect(await countTable("event")).toBe(0);
    expect(await countTable("entry")).toBe(0);
    expect(await countTable("dive")).toBe(0);
    expect(await countTable("diver")).toBe(0);
  });

  test("accepts valid booklet with nulls, nonzero carried total, diagnostics, and as-printed arithmetic", async () => {
    const validBooklet = {
      meet: { name: "Meet Nulls", venue: "Outdoor Pool", startDate: null, endDate: null },
      problems: [{ line: 42, reason: "Printed point discrepancy on dive 1" }],
      events: [
        {
          line: 10,
          title: "Senior Mixed Platform",
          sex: null,
          ageGroup: "Senior",
          apparatus: null,
          round: null,
          judges: null,
          entries: [
            {
              line: 12,
              rank: 1,
              status: "ranked",
              divers: ["LEBLANC, MARIE"],
              group: "Senior",
              club: "CAMO",
              total: 250.75,
              carriedTotal: 180.5,
              dives: [
                {
                  line: 14,
                  roundNo: 1,
                  height: null,
                  diverIndexes: [],
                  code: "107B",
                  dd: 3.0,
                  scores: [7.5, 8.0, 7.5],
                  penalty: 0,
                  points: 70.0,
                  runningTotal: 250.5,
                  rankAfter: 1,
                  performed: true,
                  check: "failed" as const,
                },
              ],
            },
          ],
        },
      ],
    };

    const sha = "8".repeat(64);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "raw bytes");
    const res = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/valid-nulls.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: validBooklet,
      }),
    });
    expect(res.status).toBe(201);

    const source = await worker.db
      .prepare("SELECT problems FROM source_file WHERE sha256 = ?")
      .bind(sha)
      .first<{ problems: string }>();
    expect(JSON.parse(source?.problems ?? "[]")).toEqual([
      { line: 42, reason: "Printed point discrepancy on dive 1" },
    ]);

    const entry = await worker.db
      .prepare("SELECT carried_total, total FROM entry")
      .first<{ carried_total: number; total: number }>();
    expect(entry?.carried_total).toBe(180.5);
    expect(entry?.total).toBe(250.75);

    const dive = await worker.db
      .prepare("SELECT height, check_status, points FROM dive")
      .first<{ height: string | null; check_status: string; points: number }>();
    expect(dive?.height).toBeNull();
    expect(dive?.check_status).toBe("failed");
    expect(dive?.points).toBe(70.0);
  });

  test("enforces 413 limits on oversized rows, missing content-length envelopes, and statement bounds", async () => {
    // 1. Under-8-MiB request with one oversized multibyte row (> 256 KiB)
    const bigString = "é".repeat(150_000); // 300,000 UTF-8 bytes
    const bookletWithBigRow = {
      meet: { name: "Big Meet", venue: "Pool", startDate: null, endDate: null },
      problems: [],
      events: [
        {
          line: 1,
          title: "Event",
          sex: "F" as const,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          judges: 3,
          entries: [
            {
              line: 2,
              rank: 1,
              status: "ranked",
              divers: ["DOE, JANE"],
              group: "Open",
              club: bigString,
              total: 100,
              carriedTotal: 0,
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  penalty: 0,
                  points: 29.4,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
    };

    const shaBigRow = "31".repeat(32);
    await worker.raw.put(`iss_booklet/${shaBigRow}.pdf`, "bytes");
    const resBigRow = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/bigrow.pdf",
          sha256: shaBigRow,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletWithBigRow,
      }),
    });
    expect(resBigRow.status).toBe(413);

    // 2. Oversized body without Content-Length (> 8 MiB)
    const stream = new ReadableStream({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024);
        chunk.fill(32);
        for (let i = 0; i < 9; i++) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });

    const resStream = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(resStream.status).toBe(413);

    // 3. Prepared source exceeding 40 statements
    const manyEntries: BookletEntry[] = [];
    for (let i = 0; i < 21; i++) {
      manyEntries.push({
        line: i + 10,
        rank: 1,
        status: "ranked",
        divers: [`DIVER, ${i}`],
        group: "Open",
        club: `CLUB_${i}_${"X".repeat(80_000)}`,
        total: 100,
        carriedTotal: 0,
        dives: [
          {
            line: i + 200,
            roundNo: 1,
            code: "101A",
            height: "1m",
            diverIndexes: [],
            dd: 1.4,
            scores: [7, 7, 7],
            penalty: 0,
            points: 29.4,
            runningTotal: 29.4,
            rankAfter: 1,
            performed: true,
            check: "ok" as const,
          },
        ],
      });
    }

    const shaManyEvents = "32".repeat(32);
    await worker.raw.put(`iss_booklet/${shaManyEvents}.pdf`, "bytes");
    const resManyEvents = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/manyevents.pdf",
          sha256: shaManyEvents,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: {
          meet: { name: "Many Events", venue: "Pool", startDate: null, endDate: null },
          problems: [],
          events: [
            {
              line: 1,
              title: "Many Clubs Event",
              sex: "F" as const,
              ageGroup: "Open",
              apparatus: "1m" as const,
              round: "final" as const,
              judges: 3,
              entries: manyEntries,
            },
          ],
        },
      }),
    });
    expect(resManyEvents.status).toBe(413);

    const countTable = async (table: string): Promise<number> => {
      const r = await worker.db
        .prepare(`SELECT count(*) AS c FROM ${table}`)
        .first<{ c: number }>();
      return r?.c ?? 0;
    };
    expect(await countTable("source_file")).toBe(0);

    // 4. Candidate POST limits:
    // a) Oversized candidate body (> 8 MiB stream without Content-Length)
    const candStream = new ReadableStream({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024);
        chunk.fill(32);
        for (let i = 0; i < 9; i++) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    const candStreamRes = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: candStream,
      duplex: "half",
    } as RequestInit);
    expect(candStreamRes.status).toBe(413);

    // b) Indivisible oversized candidate row (> 256 KiB)
    const bigCandRow = {
      candidates: [
        {
          aliasA: "a",
          aliasB: "b".repeat(300_000),
          score: 1.0,
        },
      ],
    };
    const candBigRowRes = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(bigCandRow),
    });
    expect(candBigRowRes.status).toBe(413);

    expect(await countTable("merge_candidate")).toBe(0);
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
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(await res.json()).toEqual({ error: "Internal Server Error" });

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
        status: "ranked",
        divers: [`DIVER_${i}, Name_${i}`],
        group: "A - Groupe",
        club: "CLUBX",
        total: 150.0,
        carriedTotal: 0,
        dives: [1, 2, 3, 4, 5].map((roundNo) => ({
          line: 1000 + i * 5 + roundNo,
          roundNo,
          height: "1M",
          diverIndexes: [],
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

describe("Worker admin API and security", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("m2-test-aud");
    worker = await createTestWorker({
      ingestToken: "valid-secret-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test("JWT authentication and authorization boundaries", async () => {
    // 1. Missing JWT header -> 401
    const noJwtRes = await worker.fetch("/admin");
    expect(noJwtRes.status).toBe(401);

    // 2. Untrusted email header alone grants nothing -> 401
    const emailHeaderRes = await worker.fetch("/admin", {
      headers: { "cf-access-authenticated-user-email": "owner@example.com" },
    });
    expect(emailHeaderRes.status).toBe(401);

    // 3. Forged JWT (signed by untrusted key) -> 401
    const untrustedKey = await generateKeyPair("RS256");
    const forgedToken = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "RS256", kid: "fake-key" })
      .setIssuer(jwtIssuer.issuer)
      .setAudience(jwtIssuer.audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(untrustedKey.privateKey);

    const forgedRes = await worker.fetch("/admin", {
      headers: { "cf-access-jwt-assertion": forgedToken },
    });
    expect(forgedRes.status).toBe(401);

    // 4. Expired JWT -> 401
    const expiredToken = await jwtIssuer.signToken({ exp: -60 });
    const expiredRes = await worker.fetch("/admin", {
      headers: { "cf-access-jwt-assertion": expiredToken },
    });
    expect(expiredRes.status).toBe(401);

    // 5. Wrong audience -> 401
    const wrongAudToken = await jwtIssuer.signToken({ aud: "wrong-aud" });
    const wrongAudRes = await worker.fetch("/admin", {
      headers: { "cf-access-jwt-assertion": wrongAudToken },
    });
    expect(wrongAudRes.status).toBe(401);

    // 6. Wrong issuer -> 401
    const wrongIssToken = await jwtIssuer.signToken({ iss: "http://wrong-issuer.com" });
    const wrongIssRes = await worker.fetch("/admin", {
      headers: { "cf-access-jwt-assertion": wrongIssToken },
    });
    expect(wrongIssRes.status).toBe(401);

    // 7. JWKS fetch/service failure returns 503
    const unreachableWorker = await createTestWorker({
      accessIssuer: "http://127.0.0.1:9998",
      accessAud: "test-aud",
    });
    try {
      const tokenForUnreachable = await new SignJWT({ sub: "user-1" })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" })
        .setIssuer("http://127.0.0.1:9998")
        .setAudience("test-aud")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(jwtIssuer.privateKey);
      const serviceDownRes = await unreachableWorker.fetch("/admin", {
        headers: { "cf-access-jwt-assertion": tokenForUnreachable },
      });
      expect(serviceDownRes.status).toBe(503);
    } finally {
      await unreachableWorker.dispose();
    }
  });

  test("valid JWT serves static admin shell and assets", async () => {
    const validToken = await jwtIssuer.signToken();

    const res = await worker.fetch("/admin", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");

    // /admin/admin.js serves JS asset wrapped with no-store/noindex
    const jsRes = await worker.fetch("/admin/admin.js", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("javascript");
    expect(jsRes.headers.get("cache-control")).toBe("no-store");
    expect(jsRes.headers.get("x-robots-tag")).toBe("noindex");

    // /admin/admin.css serves CSS asset wrapped with no-store/noindex
    const cssRes = await worker.fetch("/admin/admin.css", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toContain("css");
    expect(cssRes.headers.get("cache-control")).toBe("no-store");
    expect(cssRes.headers.get("x-robots-tag")).toBe("noindex");

    // The old /admin.css path no longer exists
    const oldCssRes = await worker.fetch("/admin.css", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(oldCssRes.status).toBe(404);

    // Unknown /admin/api path returns JSON 404, not assets
    const unknownRes = await worker.fetch("/admin/api/nonexistent", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get("content-type")).toContain("application/json");
    expect(await unknownRes.json()).toEqual({ error: "Not Found" });
  });

  test("mutation origin and media-type rejection", async () => {
    const validToken = await jwtIssuer.signToken();

    // 1. GET on a mutation route -> 405
    const getRes = await worker.fetch("/admin/api/candidates/cand-1/reject", {
      method: "GET",
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");
    expect(getRes.headers.get("content-type")).toContain("application/json");
    expect(await getRes.json()).toEqual({ error: "Method Not Allowed" });
    // 2. Non-JSON content-type -> 415
    const textRes = await worker.fetch("/admin/api/candidates/cand-1/reject", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": validToken,
        "content-type": "text/plain",
        origin: worker.url.origin,
      },
      body: "not json",
    });
    expect(textRes.status).toBe(415);

    // Substring media-type (text/application/json) -> 415
    const subRes = await worker.fetch("/admin/api/candidates/cand-1/reject", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": validToken,
        "content-type": "text/application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({}),
    });
    expect(subRes.status).toBe(415);

    // Parameterized media-type (application/json; charset=utf-8) -> passes media-type check
    const paramRes = await worker.fetch("/admin/api/candidates/cand-1/reject", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": validToken,
        "content-type": "application/json; charset=utf-8",
        origin: worker.url.origin,
      },
      body: JSON.stringify({}),
    });
    // Candidate not found (404), meaning it passed the 415 media-type check
    expect(paramRes.status).toBe(404);

    // Wrong method on GET-only /api/ingest/state -> 405 with JSON
    const ingestWrongMethod = await worker.fetch("/api/ingest/state", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token" },
    });
    expect(ingestWrongMethod.status).toBe(405);
    expect(ingestWrongMethod.headers.get("allow")).toBe("GET");
    expect(ingestWrongMethod.headers.get("content-type")).toContain("application/json");
    expect(await ingestWrongMethod.json()).toEqual({ error: "Method Not Allowed" });
    // 3. Cross-origin request -> 403
    const crossRes = await worker.fetch("/admin/api/candidates/cand-1/reject", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": validToken,
        "content-type": "application/json",
        origin: "https://attacker.com",
      },
      body: JSON.stringify({}),
    });
    expect(crossRes.status).toBe(403);
  });

  test("admin candidate merge, reject, and synchro conflict", async () => {
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    // 1. Ingest fixture booklet
    const booklet = parseIssBooklet(fixtureText);
    const sha = "a1".repeat(32);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/merge-test.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });

    // 2. Generate and submit candidates from state
    const stateRes = await worker.fetch("/api/ingest/state", {
      headers: { authorization: "Bearer valid-secret-token" },
    });
    const stateData = (await stateRes.json()) as { observations: DiverObservation[] };
    const candidates = generateCandidates(stateData.observations);
    expect(candidates).toHaveLength(1); // CALQUE, ZOE vs CALQUE, ZO

    await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ candidates }),
    });

    // 3. GET /admin/api/state
    const adminStateRes = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(adminStateRes.status).toBe(200);
    const adminState = (await adminStateRes.json()) as {
      candidates: Array<{
        id: string;
        aliasA: { id: string; name: string; diverId: string };
        aliasB: { id: string; name: string; diverId: string };
      }>;
      counts: { open: number; merged: number; rejected: number };
    };
    expect(adminState.counts.open).toBe(1);
    expect(adminState.candidates).toHaveLength(1);

    const candId = adminState.candidates[0].id;
    const diverA = adminState.candidates[0].aliasA.diverId;
    const diverB = adminState.candidates[0].aliasB.diverId;

    // 4. Merge candidate
    const mergeRes = await worker.fetch(`/admin/api/candidates/${candId}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: diverA }),
    });
    expect(mergeRes.status).toBe(200);

    // Diver count is now 3 (diverB removed)
    const divers = await worker.db
      .prepare("SELECT count(*) as c FROM diver")
      .first<{ c: number }>();
    expect(divers?.c).toBe(3);
    const removedDiver = await worker.db
      .prepare("SELECT id FROM diver WHERE id = ?")
      .bind(diverB)
      .first<{ id: string }>();
    expect(removedDiver).toBeNull();

    // All entry_diver links remain intact (7 links)
    const links = await worker.db
      .prepare("SELECT count(*) as c FROM entry_diver")
      .first<{ c: number }>();
    expect(links?.c).toBe(7);

    const candRow1 = await worker.db
      .prepare("SELECT resolution_key FROM merge_candidate WHERE id = ?")
      .bind(candId)
      .first<{ resolution_key: string }>();

    // Repeating same merge is a no-op -> 200 with unchanged resolution_key
    const repeatMerge = await worker.fetch(`/admin/api/candidates/${candId}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: diverA }),
    });
    expect(repeatMerge.status).toBe(200);

    const candRow2 = await worker.db
      .prepare("SELECT resolution_key FROM merge_candidate WHERE id = ?")
      .bind(candId)
      .first<{ resolution_key: string }>();
    expect(candRow2?.resolution_key).toBe(candRow1?.resolution_key);

    // Contradictory retry keeping discarded diver -> 409
    const oppositeRetry = await worker.fetch(`/admin/api/candidates/${candId}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: diverB }),
    });
    expect(oppositeRetry.status).toBe(409);
    expect(await oppositeRetry.json()).toMatchObject({ code: "candidate_merged" });

    // Retry keeping unrelated diver ID -> 409
    const unrelatedRetry = await worker.fetch(`/admin/api/candidates/${candId}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: "nonexistent-diver-id" }),
    });
    expect(unrelatedRetry.status).toBe(409);
    expect(await unrelatedRetry.json()).toMatchObject({ code: "candidate_merged" });
    // Rejecting already merged candidate -> 409
    const rejectMerged = await worker.fetch(`/admin/api/candidates/${candId}/reject`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(rejectMerged.status).toBe(409);
    expect(await rejectMerged.json()).toMatchObject({ code: "candidate_merged" });

    // 5. Synchro conflict merge rejection:
    // Create candidate between Élodie and Zoé (who are in synchro together)
    const elodieAlias = await worker.db
      .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = 'FICTIF, ELODIE'")
      .first<{ id: string; diver_id: string }>();
    const zoeAlias = await worker.db
      .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = 'CALQUE, ZOE'")
      .first<{ id: string; diver_id: string }>();

    expect(elodieAlias).toBeDefined();
    expect(zoeAlias).toBeDefined();
    if (!elodieAlias || !zoeAlias) throw new Error("Missing aliases");

    const [a1, a2] = [elodieAlias.id, zoeAlias.id].sort();
    const synchroCandId = crypto.randomUUID();
    await worker.db
      .prepare(
        `INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
         VALUES (?, ?, ?, 0.9, 'open')`,
      )
      .bind(synchroCandId, a1, a2)
      .run();

    // Merging divers who share an entry (here a synchro pair) is rejected with 409
    const synchroMergeRes = await worker.fetch(`/admin/api/candidates/${synchroCandId}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: elodieAlias.diver_id }),
    });
    expect(synchroMergeRes.status).toBe(409);
    expect(await synchroMergeRes.json()).toEqual({
      error:
        "Divers share an entry (synchro pair or team); cannot merge without dropping a participant",
      code: "divers_share_entry",
    });

    // 6. Rejecting an open candidate
    const rejectRes = await worker.fetch(`/admin/api/candidates/${synchroCandId}/reject`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(rejectRes.status).toBe(200);

    // Repeating reject is a no-op
    const repeatReject = await worker.fetch(`/admin/api/candidates/${synchroCandId}/reject`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(repeatReject.status).toBe(200);

    // Merging rejected candidate is 409
    const mergeRejected = await worker.fetch(`/admin/api/candidates/${synchroCandId}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: elodieAlias.diver_id }),
    });
    expect(mergeRejected.status).toBe(409);
    expect(await mergeRejected.json()).toMatchObject({ code: "candidate_rejected" });
  });

  test("club merge moves aliases and entries and resolves future observations", async () => {
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    // Ingest fixture
    const booklet = parseIssBooklet(fixtureText);
    const sha = "b1".repeat(32);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/club-merge.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });

    const clubX = await worker.db
      .prepare("SELECT id FROM club WHERE code = 'CLUBX'")
      .first<{ id: string }>();
    const espClub = await worker.db
      .prepare("SELECT id FROM club WHERE code = 'ESPCLUBX'")
      .first<{ id: string }>();

    expect(clubX).toBeDefined();
    expect(espClub).toBeDefined();
    if (!clubX || !espClub) throw new Error("Missing clubs");

    // Merge ESPCLUBX into CLUBX
    const mergeRes = await worker.fetch("/admin/api/clubs/merge", {
      method: "POST",
      headers,
      body: JSON.stringify({
        fromClubId: espClub.id,
        toClubId: clubX.id,
      }),
    });
    expect(mergeRes.status).toBe(200);

    // Verify ESPCLUBX deleted from club table
    const clubCount = await worker.db
      .prepare("SELECT count(*) as c FROM club")
      .first<{ c: number }>();
    expect(clubCount?.c).toBe(1);

    // Both aliases now belong to CLUBX
    const aliases = await worker.db
      .prepare("SELECT club_id FROM club_alias")
      .all<{ club_id: string }>();
    const targetClubId = clubX.id;
    expect(aliases.results.every((a) => a.club_id === targetClubId)).toBe(true);

    // Fresh observations reflect the club merge
    const stateRes = await worker.fetch("/api/ingest/state", {
      headers: { authorization: "Bearer valid-secret-token" },
    });
    const state = (await stateRes.json()) as { observations: DiverObservation[] };

    // With ESPCLUBX merged into CLUBX, Élodie and Elodi share clubId, becoming a candidate pair
    const candidates = generateCandidates(state.observations);
    // Now both Zoé/Zo and Élodie/Elodi are candidates!
    expect(candidates.length).toBeGreaterThanOrEqual(2);
  });

  test("hiding a diver and searching divers", async () => {
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    // Ingest fixture
    const booklet = parseIssBooklet(fixtureText);
    const sha = "c1".repeat(32);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/hide-test.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });

    const elodie = await worker.db
      .prepare(
        "SELECT d.id FROM diver d JOIN diver_alias da ON da.diver_id = d.id WHERE da.normalized = 'FICTIF, ELODIE'",
      )
      .first<{ id: string }>();
    expect(elodie).toBeDefined();
    if (!elodie) throw new Error("Missing diver");

    // Hide diver
    const hideRes = await worker.fetch(`/admin/api/divers/${elodie.id}/hide`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(hideRes.status).toBe(200);

    const diver = await worker.db
      .prepare("SELECT hidden FROM diver WHERE id = ?")
      .bind(elodie.id)
      .first<{ hidden: number }>();
    expect(diver?.hidden).toBe(1);

    // Search diver
    const searchRes = await worker.fetch("/admin/api/divers?q=Elodie", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as {
      divers: Array<{ id: string; displayName: string; hidden: boolean }>;
    };
    expect(searchData.divers).toHaveLength(1);
    expect(searchData.divers[0].hidden).toBe(true);
  });

  test("simultaneous reject and merge resolves exactly one winning action with no partial state", async () => {
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    const booklet = parseIssBooklet(fixtureText);
    const sha = "d1".repeat(32);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/race-test.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });

    const stateRes = await worker.fetch("/api/ingest/state", {
      headers: { authorization: "Bearer valid-secret-token" },
    });
    const stateData = (await stateRes.json()) as { observations: DiverObservation[] };
    const candidates = generateCandidates(stateData.observations);
    expect(candidates).toHaveLength(1);

    await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ candidates }),
    });

    const adminStateRes = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    const adminState = (await adminStateRes.json()) as {
      candidates: Array<{
        id: string;
        aliasA: { id: string; name: string; diverId: string };
        aliasB: { id: string; name: string; diverId: string };
      }>;
    };
    const cand = adminState.candidates[0];

    const rejectCall = worker.fetch(`/admin/api/candidates/${cand.id}/reject`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });

    const mergeCall = worker.fetch(`/admin/api/candidates/${cand.id}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: cand.aliasA.diverId }),
    });

    const [resReject, resMerge] = await Promise.all([rejectCall, mergeCall]);
    const statuses = [resReject.status, resMerge.status].sort();
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBe(409);

    // Check stored state matches winner
    const storedCand = await worker.db
      .prepare("SELECT status FROM merge_candidate WHERE id = ?")
      .bind(cand.id)
      .first<{ status: string }>();

    const divers = await worker.db
      .prepare("SELECT count(*) as c FROM diver")
      .first<{ c: number }>();
    const links = await worker.db
      .prepare("SELECT count(*) as c FROM entry_diver")
      .first<{ c: number }>();

    expect(links?.c).toBe(7); // Links always preserved
    if (storedCand?.status === "merged") {
      expect(divers?.c).toBe(3);
    } else {
      expect(storedCand?.status).toBe("rejected");
      expect(divers?.c).toBe(4);
    }
  });

  test("concurrent opposite merge choices resolve with one 200 and one 409", async () => {
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    const booklet = parseIssBooklet(fixtureText);
    const sha = "e1".repeat(32);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/concurrent-opposite.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });

    const stateRes = await worker.fetch("/api/ingest/state", {
      headers: { authorization: "Bearer valid-secret-token" },
    });
    const stateData = (await stateRes.json()) as { observations: DiverObservation[] };
    const candidates = generateCandidates(stateData.observations);
    await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ candidates }),
    });

    const adminStateRes = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    const adminState = (await adminStateRes.json()) as {
      candidates: Array<{
        id: string;
        aliasA: { id: string; name: string; diverId: string };
        aliasB: { id: string; name: string; diverId: string };
      }>;
    };
    const cand = adminState.candidates[0];

    const mergeA = worker.fetch(`/admin/api/candidates/${cand.id}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: cand.aliasA.diverId }),
    });
    const mergeB = worker.fetch(`/admin/api/candidates/${cand.id}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: cand.aliasB.diverId }),
    });

    const [resA, resB] = await Promise.all([mergeA, mergeB]);
    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);

    // Retained diver consistency
    const candRow = await worker.db
      .prepare("SELECT status, resolution_key FROM merge_candidate WHERE id = ?")
      .bind(cand.id)
      .first<{ status: string; resolution_key: string }>();
    expect(candRow?.status).toBe("merged");

    const divers = await worker.db
      .prepare("SELECT count(*) as c FROM diver")
      .first<{ c: number }>();
    expect(divers?.c).toBe(3);

    const links = await worker.db
      .prepare("SELECT count(*) as c FROM entry_diver")
      .first<{ c: number }>();
    expect(links?.c).toBe(7);
  });

  test("identical concurrent merge choices both return 200 with one committed resolution", async () => {
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    const booklet = parseIssBooklet(fixtureText);
    const sha = "e2".repeat(32);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/concurrent-identical.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });

    const stateRes = await worker.fetch("/api/ingest/state", {
      headers: { authorization: "Bearer valid-secret-token" },
    });
    const stateData = (await stateRes.json()) as { observations: DiverObservation[] };
    const candidates = generateCandidates(stateData.observations);
    await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ candidates }),
    });

    const adminStateRes = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    const adminState = (await adminStateRes.json()) as {
      candidates: Array<{
        id: string;
        aliasA: { id: string; name: string; diverId: string };
        aliasB: { id: string; name: string; diverId: string };
      }>;
    };
    const cand = adminState.candidates[0];

    const merge1 = worker.fetch(`/admin/api/candidates/${cand.id}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: cand.aliasA.diverId }),
    });
    const merge2 = worker.fetch(`/admin/api/candidates/${cand.id}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: cand.aliasA.diverId }),
    });

    const [res1, res2] = await Promise.all([merge1, merge2]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    // One committed resolution in D1
    const candRow = await worker.db
      .prepare("SELECT status, resolution_key FROM merge_candidate WHERE id = ?")
      .bind(cand.id)
      .first<{ status: string; resolution_key: string }>();
    expect(candRow?.status).toBe("merged");
    expect(candRow?.resolution_key).toBeTruthy();

    const divers = await worker.db
      .prepare("SELECT count(*) as c FROM diver")
      .first<{ c: number }>();
    expect(divers?.c).toBe(3);

    const links = await worker.db
      .prepare("SELECT count(*) as c FROM entry_diver")
      .first<{ c: number }>();
    expect(links?.c).toBe(7);
  });

  test("diver sex transitions derived from event evidence across ingest and merge", async () => {
    // 1. null/X-only -> F transition
    const bookletNull = {
      meet: { name: "Meet Null", venue: "Pool", startDate: "2026-01-01", endDate: "2026-01-02" },
      events: [
        {
          title: "Event Null",
          sex: null,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["DOE, JANE"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };

    const shaNull = "11".repeat(32);
    await worker.raw.put(`iss_booklet/${shaNull}.pdf`, "bytes");
    const resNull = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/null.pdf",
          sha256: shaNull,
          fetchedAt: "2026-01-01T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletNull,
      }),
    });
    expect(resNull.status).toBe(201);

    const diverJane1 = await worker.db
      .prepare(
        "SELECT d.id, d.sex FROM diver d JOIN diver_alias da ON da.diver_id = d.id WHERE da.normalized = 'DOE, JANE'",
      )
      .first<{ id: string; sex: string }>();
    expect(diverJane1?.sex).toBe("X");

    // Ingest F event for DOE, JANE
    const bookletF = {
      meet: { name: "Meet F", venue: "Pool", startDate: "2026-01-03", endDate: "2026-01-04" },
      events: [
        {
          title: "Women 1m",
          sex: "F" as const,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["DOE, JANE"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };

    const shaF = "12".repeat(32);
    await worker.raw.put(`iss_booklet/${shaF}.pdf`, "bytes");
    const resF = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/f.pdf",
          sha256: shaF,
          fetchedAt: "2026-01-03T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletF,
      }),
    });
    expect(resF.status).toBe(201);

    const diverJane2 = await worker.db
      .prepare(
        "SELECT d.id, d.sex FROM diver d JOIN diver_alias da ON da.diver_id = d.id WHERE da.normalized = 'DOE, JANE'",
      )
      .first<{ id: string; sex: string }>();
    expect(diverJane2?.id).toBe(diverJane1?.id);
    expect(diverJane2?.sex).toBe("F");

    // 2. F -> unknown stays F
    const bookletUnknown = {
      meet: { name: "Meet Unknown", venue: "Pool", startDate: "2026-01-05", endDate: "2026-01-06" },
      events: [
        {
          title: "Mixed Event",
          sex: "X" as const,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["DOE, JANE"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };

    const shaUnk = "13".repeat(32);
    await worker.raw.put(`iss_booklet/${shaUnk}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/unk.pdf",
          sha256: shaUnk,
          fetchedAt: "2026-01-05T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletUnknown,
      }),
    });

    const diverJane3 = await worker.db
      .prepare(
        "SELECT d.id, d.sex FROM diver d JOIN diver_alias da ON da.diver_id = d.id WHERE da.normalized = 'DOE, JANE'",
      )
      .first<{ id: string; sex: string }>();
    expect(diverJane3?.sex).toBe("F");

    // 3. null/X-only -> M
    const bookletNullM = {
      meet: { name: "Meet Null M", venue: "Pool", startDate: "2026-01-01", endDate: "2026-01-02" },
      events: [
        {
          title: "Event Null",
          sex: null,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["SMITH, BOB"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };
    const shaNullM = "14".repeat(32);
    await worker.raw.put(`iss_booklet/${shaNullM}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/nullm.pdf",
          sha256: shaNullM,
          fetchedAt: "2026-01-01T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletNullM,
      }),
    });
    const diverBob1 = await worker.db
      .prepare(
        "SELECT d.id, d.sex FROM diver d JOIN diver_alias da ON da.diver_id = d.id WHERE da.normalized = 'SMITH, BOB'",
      )
      .first<{ id: string; sex: string }>();
    expect(diverBob1?.sex).toBe("X");

    const bookletM = {
      meet: { name: "Meet M", venue: "Pool", startDate: "2026-01-03", endDate: "2026-01-04" },
      events: [
        {
          title: "Men 1m",
          sex: "M" as const,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["SMITH, BOB"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };
    const shaM = "15".repeat(32);
    await worker.raw.put(`iss_booklet/${shaM}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/m.pdf",
          sha256: shaM,
          fetchedAt: "2026-01-03T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletM,
      }),
    });
    const diverBob2 = await worker.db
      .prepare(
        "SELECT d.id, d.sex FROM diver d JOIN diver_alias da ON da.diver_id = d.id WHERE da.normalized = 'SMITH, BOB'",
      )
      .first<{ id: string; sex: string }>();
    expect(diverBob2?.sex).toBe("M");

    // 4. F -> M -> F stays X
    const shaMF = "16".repeat(32);
    await worker.raw.put(`iss_booklet/${shaMF}.pdf`, "bytes");
    const bookletConflictM = {
      meet: {
        name: "Conflict Meet M",
        venue: "Pool",
        startDate: "2026-01-07",
        endDate: "2026-01-08",
      },
      events: [
        {
          title: "Men 1m",
          sex: "M" as const,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["DOE, JANE"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/conflict.pdf",
          sha256: shaMF,
          fetchedAt: "2026-01-07T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletConflictM,
      }),
    });

    // A men's event under a girl's name is another diver.
    const janeSexes = async () =>
      (
        await worker.db
          .prepare(
            "SELECT d.sex FROM diver d JOIN diver_alias da ON da.diver_id = d.id WHERE da.normalized = 'DOE, JANE' ORDER BY d.sex",
          )
          .all<{ sex: string }>()
      ).results.map((row) => row.sex);
    expect(await janeSexes()).toEqual(["F", "M"]);

    // Another F event
    const shaF2 = "17".repeat(32);
    await worker.raw.put(`iss_booklet/${shaF2}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/f2.pdf",
          sha256: shaF2,
          fetchedAt: "2026-01-09T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletF,
      }),
    });
    expect(await janeSexes()).toEqual(["F", "M"]);

    // 5. Merging unknown-only with F yields F
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    const bookletUnkOnly = {
      meet: {
        name: "Meet Unk Only",
        venue: "Pool",
        startDate: "2026-01-01",
        endDate: "2026-01-02",
      },
      events: [
        {
          title: "Event Unk",
          sex: null,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["MERGE, UNK"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };
    const shaUnkOnly = "18".repeat(32);
    await worker.raw.put(`iss_booklet/${shaUnkOnly}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/unkonly.pdf",
          sha256: shaUnkOnly,
          fetchedAt: "2026-01-01T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletUnkOnly,
      }),
    });

    const bookletFOnly = {
      meet: { name: "Meet F Only", venue: "Pool", startDate: "2026-01-01", endDate: "2026-01-02" },
      events: [
        {
          title: "Event F",
          sex: "F" as const,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["MERGE, FEMALE"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };
    const shaFOnly = "19".repeat(32);
    await worker.raw.put(`iss_booklet/${shaFOnly}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/fonly.pdf",
          sha256: shaFOnly,
          fetchedAt: "2026-01-01T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletFOnly,
      }),
    });

    const unkAlias = await worker.db
      .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = 'MERGE, UNK'")
      .first<{ id: string; diver_id: string }>();
    const fAlias = await worker.db
      .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = 'MERGE, FEMALE'")
      .first<{ id: string; diver_id: string }>();

    expect(unkAlias).toBeDefined();
    expect(fAlias).toBeDefined();
    if (!unkAlias || !fAlias) throw new Error("Missing unkAlias or fAlias");

    const [candAliasA, candAliasB] = [unkAlias.id, fAlias.id].sort();
    const mergeCandId1 = crypto.randomUUID();
    await worker.db
      .prepare(
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, 0.95, 'open')",
      )
      .bind(mergeCandId1, candAliasA, candAliasB)
      .run();

    const mergeRes1 = await worker.fetch(`/admin/api/candidates/${mergeCandId1}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: unkAlias.diver_id }),
    });
    expect(mergeRes1.status).toBe(200);

    const mergedDiver1 = await worker.db
      .prepare("SELECT id, sex FROM diver WHERE id = ?")
      .bind(unkAlias.diver_id)
      .first<{ id: string; sex: string }>();
    expect(mergedDiver1?.sex).toBe("F");

    // 6. Merging F and M yields X
    const bookletMOnly = {
      meet: { name: "Meet M Only", venue: "Pool", startDate: "2026-01-01", endDate: "2026-01-02" },
      events: [
        {
          title: "Event M",
          sex: "M" as const,
          ageGroup: "Open",
          apparatus: "1m" as const,
          round: "final" as const,
          line: 1,
          judges: 3,
          entries: [
            {
              group: "Open",
              rank: 1,
              club: "CLUB1",
              divers: ["MERGE, MALE"],
              line: 2,
              total: 100,
              carriedTotal: 0,
              status: "ranked",
              dives: [
                {
                  line: 3,
                  roundNo: 1,
                  code: "101A",
                  height: "1m",
                  diverIndexes: [],
                  dd: 1.4,
                  scores: [7, 7, 7],
                  points: 29.4,
                  penalty: 0,
                  runningTotal: 29.4,
                  rankAfter: 1,
                  performed: true,
                  check: "ok" as const,
                },
              ],
            },
          ],
        },
      ],
      problems: [],
    };
    const shaMOnly = "20".repeat(32);
    await worker.raw.put(`iss_booklet/${shaMOnly}.pdf`, "bytes");
    await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/monly.pdf",
          sha256: shaMOnly,
          fetchedAt: "2026-01-01T00:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: bookletMOnly,
      }),
    });

    const mAlias = await worker.db
      .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = 'MERGE, MALE'")
      .first<{ id: string; diver_id: string }>();

    expect(mAlias).toBeDefined();
    if (!mAlias) throw new Error("Missing mAlias");

    const [candAlias2A, candAlias2B] = [unkAlias.id, mAlias.id].sort();
    const mergeCandId2 = crypto.randomUUID();
    await worker.db
      .prepare(
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, 0.95, 'open')",
      )
      .bind(mergeCandId2, candAlias2A, candAlias2B)
      .run();

    const mergeRes2 = await worker.fetch(`/admin/api/candidates/${mergeCandId2}/merge`, {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: unkAlias.diver_id }),
    });
    expect(mergeRes2.status).toBe(200);

    const mergedDiver2 = await worker.db
      .prepare("SELECT id, sex FROM diver WHERE id = ?")
      .bind(unkAlias.diver_id)
      .first<{ id: string; sex: string }>();
    expect(mergedDiver2?.sex).toBe("X");
  });

  test("rejects malformed merge and club-merge request bodies with 400", async () => {
    const validToken = await jwtIssuer.signToken();
    const headers = {
      "cf-access-jwt-assertion": validToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    // Candidate merge malformed inputs
    const badMerge1 = await worker.fetch("/admin/api/candidates/c1/merge", {
      method: "POST",
      headers,
      body: JSON.stringify(null),
    });
    expect(badMerge1.status).toBe(400);

    const badMerge2 = await worker.fetch("/admin/api/candidates/c1/merge", {
      method: "POST",
      headers,
      body: JSON.stringify([]),
    });
    expect(badMerge2.status).toBe(400);

    const badMerge3 = await worker.fetch("/admin/api/candidates/c1/merge", {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: "" }),
    });
    expect(badMerge3.status).toBe(400);

    const badMerge4 = await worker.fetch("/admin/api/candidates/c1/merge", {
      method: "POST",
      headers,
      body: JSON.stringify({ keepDiverId: 12345 }),
    });
    expect(badMerge4.status).toBe(400);

    // Club merge malformed inputs
    const badClub1 = await worker.fetch("/admin/api/clubs/merge", {
      method: "POST",
      headers,
      body: JSON.stringify(null),
    });
    expect(badClub1.status).toBe(400);

    const badClub2 = await worker.fetch("/admin/api/clubs/merge", {
      method: "POST",
      headers,
      body: JSON.stringify({ fromClubId: "", toClubId: "c2" }),
    });
    expect(badClub2.status).toBe(400);

    const badClub3 = await worker.fetch("/admin/api/clubs/merge", {
      method: "POST",
      headers,
      body: JSON.stringify({ fromClubId: "same", toClubId: "same" }),
    });
    expect(badClub3.status).toBe(400);
  });

  test("consumer error boundary returns generic JSON 500 on D1 fault without leaking storage details", async () => {
    const validToken = await jwtIssuer.signToken();

    // Trigger an isolated D1 fault by dropping a table in the test database
    await worker.db.prepare("DROP TABLE merge_candidate").run();

    const res = await worker.fetch("/admin/api/state", {
      headers: { "cf-access-jwt-assertion": validToken },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");

    const body = await res.json();
    expect(body).toEqual({ error: "Internal Server Error" });

    // Ensure no storage / SQL / table names leaked in the response body or text
    const text = JSON.stringify(body);
    expect(text).not.toContain("D1");
    expect(text).not.toContain("SQL");
    expect(text).not.toContain("sqlite");
    expect(text).not.toContain("merge_candidate");
  });

  test("only the owner's Access email may use /admin", async () => {
    const viewerToken = await jwtIssuer.signToken({ email: "viewer@example.com" });
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });

    const viewerGetRes = await worker.fetch("/admin", {
      headers: { "cf-access-jwt-assertion": viewerToken },
    });
    expect(viewerGetRes.status).toBe(403);
    expect(await viewerGetRes.json()).toEqual({ error: "Forbidden" });

    const viewerPostRes = await worker.fetch("/admin/api/divers/x/hide", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": viewerToken,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({}),
    });
    expect(viewerPostRes.status).toBe(403);
    expect(await viewerPostRes.json()).toEqual({ error: "Forbidden" });

    const ownerGetRes = await worker.fetch("/admin", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(ownerGetRes.status).toBe(200);

    const missingOwnerWorker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
    });
    try {
      const missingOwnerRes = await missingOwnerWorker.fetch("/admin", {
        headers: { "cf-access-jwt-assertion": ownerToken },
      });
      expect(missingOwnerRes.status).toBe(503);
    } finally {
      await missingOwnerWorker.dispose();
    }
  });

  test("admin sections retain owner, method and unknown-page boundaries", async () => {
    const viewerToken = await jwtIssuer.signToken({ email: "viewer@example.com" });
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });

    for (const path of ["/admin/matches", "/admin/clubs", "/admin/divers", "/admin/status"]) {
      const noTokenRes = await worker.fetch(path);
      expect(noTokenRes.status).toBe(401);

      const viewerRes = await worker.fetch(path, {
        headers: { "cf-access-jwt-assertion": viewerToken },
      });
      expect(viewerRes.status).toBe(403);
      expect(await viewerRes.json()).toEqual({ error: "Forbidden" });

      const ownerGetRes = await worker.fetch(path, {
        headers: { "cf-access-jwt-assertion": ownerToken },
      });
      expect(ownerGetRes.status).toBe(200);
      expect(ownerGetRes.headers.get("content-type")).toContain("text/html");

      const ownerPostRes = await worker.fetch(path, {
        method: "POST",
        headers: {
          "cf-access-jwt-assertion": ownerToken,
          "content-type": "application/json",
          origin: worker.url.origin,
        },
        body: JSON.stringify({}),
      });
      expect(ownerPostRes.status).toBe(405);
      expect(ownerPostRes.headers.get("allow")).toBe("GET");
    }

    const unknownRes = await worker.fetch("/admin/nope", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(unknownRes.status).toBe(404);
    expect(await unknownRes.json()).toEqual({ error: "Not Found" });
  });

  test("owner lists stored meets and publishes one", async () => {
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const headers = {
      "cf-access-jwt-assertion": ownerToken,
      "content-type": "application/json",
      origin: worker.url.origin,
    };

    const booklet = parseIssBooklet(meetFixtureText);
    const sha = "c1".repeat(32);
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "synthetic meet pdf bytes");

    const ingestRes = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://www.plongeon.qc.ca/s/r1-test.pdf",
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(ingestRes.status).toBe(201);

    const expectedDives = booklet.events.reduce(
      (sum, ev) => sum + ev.entries.reduce((es, en) => es + en.dives.length, 0),
      0,
    );

    const listRes1 = await worker.fetch("/admin/api/meets", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(listRes1.status).toBe(200);
    const listBody1 = (await listRes1.json()) as {
      meets: Array<{
        slug: string;
        source: string;
        events: number;
        dives: number;
        problems: number;
        published: boolean;
      }>;
    };
    expect(listBody1.meets).toHaveLength(1);
    expect(listBody1.meets[0]).toMatchObject({
      slug: sha,
      source: "plongeon.qc.ca",
      events: booklet.events.length,
      dives: expectedDives,
      problems: booklet.problems.length,
      published: false,
    });

    const publishRes = await worker.fetch(`/admin/api/meets/${sha}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify({ published: true }),
    });
    expect(publishRes.status).toBe(200);
    expect(await publishRes.json()).toEqual({ status: "published", slug: sha });

    const listRes2 = await worker.fetch("/admin/api/meets", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    const listBody2 = (await listRes2.json()) as { meets: Array<{ published: boolean }> };
    expect(listBody2.meets[0]?.published).toBe(true);

    const badBodyRes = await worker.fetch(`/admin/api/meets/${sha}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify({ published: "yes" }),
    });
    expect(badBodyRes.status).toBe(400);

    const unknownRes = await worker.fetch(`/admin/api/meets/${"0".repeat(64)}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify({ published: true }),
    });
    expect(unknownRes.status).toBe(404);

    const enAdminRes = await worker.fetch("/admin?lang=en", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(enAdminRes.status).toBe(200);
    expect(enAdminRes.headers.get("set-cookie")).toContain("lang=en");
    const enHtml = await enAdminRes.text();
    expect(enHtml).toContain('<html lang="en">');
  });

  test("an admin lang parameter from another site keeps the cookie's language", async () => {
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const crossRes = await worker.fetch("/admin?lang=en", {
      headers: {
        "cf-access-jwt-assertion": ownerToken,
        cookie: "lang=fr",
        "sec-fetch-site": "cross-site",
      },
    });
    expect(crossRes.status).toBe(200);
    expect(crossRes.headers.has("set-cookie")).toBe(false);
    expect(await crossRes.text()).toContain('<html lang="fr"');

    const ownRes = await worker.fetch("/admin?lang=en", {
      headers: {
        "cf-access-jwt-assertion": ownerToken,
        cookie: "lang=fr",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(ownRes.status).toBe(200);
    expect(ownRes.headers.get("set-cookie")).toContain("lang=en");
    expect(await ownRes.text()).toContain('<html lang="en"');
  });

  test("owner meets list reports quality checks for each meet", async () => {
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const run = (sql: string, ...values: unknown[]) =>
      worker.db
        .prepare(sql)
        .bind(...values)
        .run();

    await run("INSERT INTO club (id, code, name) VALUES ('c-q', 'QCLUB', 'Club Fictif')");

    let ordinal = 0;
    const seedMeet = async (
      code: string,
      name: string,
      opts: { venue?: string | null; start?: string | null; problems?: string; published?: number },
    ) => {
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
        opts.problems ?? "[]",
      );
      await run(
        "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        `m-${code}`,
        slug,
        name,
        opts.venue === undefined ? "Bassin Fictif" : opts.venue,
        opts.start === undefined ? "2026-04-01" : opts.start,
        opts.start === undefined ? "2026-04-02" : opts.start,
        opts.published ?? 0,
        `sf-${code}`,
      );
      return `m-${code}`;
    };
    const seedEvent = async (meetId: string, id: string, apparatus: string | null) => {
      await run(
        "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES (?, ?, ?, 1, 'Epreuve fictive', 'M', 'Open', ?, 'final')",
        id,
        meetId,
        ordinal++,
        apparatus,
      );
      return id;
    };
    // dives: one point value per dive; `carried` is the entry's carried_total.
    const seedEntry = async (
      eventId: string,
      id: string,
      opts: { club: boolean; total: number; dives: number[]; carried?: number },
    ) => {
      await run(
        "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, carried_total, total, status) VALUES (?, ?, ?, 2, 'Open', ?, ?, ?, 'ranked')",
        id,
        eventId,
        ordinal++,
        opts.club ? "c-q" : null,
        opts.carried ?? null,
        opts.total,
      );
      let round = 1;
      for (const points of opts.dives) {
        await run(
          "INSERT INTO dive (entry_id, round_no, code, dd, scores, points, running_total, performed, check_status) VALUES (?, ?, '101C', 1.5, '[7,7,7]', ?, ?, 1, 'ok')",
          id,
          round++,
          points,
          points,
        );
      }
    };
    // Every meet other than the one under test holds this good event.
    const seedGoodEvent = async (code: string, meetId: string) => {
      const ev = await seedEvent(meetId, `ev-${code}-ok`, "1m");
      await seedEntry(ev, `en-${code}-ok`, { club: true, total: 110, dives: [50, 60] });
    };

    // a1: clean. Holds the cases that must not count.
    const a1 = await seedMeet("a1", "Rencontre Qualite Propre", {});
    const a1Ev = await seedEvent(a1, "ev-a1-1m", "1m");
    await seedEntry(a1Ev, "en-a1-1", { club: true, total: 110, dives: [50, 60] });
    await seedEntry(a1Ev, "en-a1-2", { club: true, total: 95, dives: [45, 50] });
    await seedEntry(a1Ev, "en-a1-carry", { club: true, total: 70, dives: [40], carried: 30 });
    await seedEntry(a1Ev, "en-a1-cent", { club: true, total: 33.34, dives: [33.33] });
    for (const [apparatus, label] of [
      ["team", "team"],
      ["synchro_3m", "synchro"],
      [null, "none"],
    ] as const) {
      const ev = await seedEvent(a1, `ev-a1-${label}`, apparatus);
      await seedEntry(ev, `en-a1-${label}`, { club: false, total: 80, dives: [80] });
    }

    // a2: one event without any entry.
    const a2 = await seedMeet("a2", "Rencontre Epreuve Vide", { published: 1 });
    await seedGoodEvent("a2", a2);
    await seedEvent(a2, "ev-a2-empty", "3m");

    // a3: an event whose entries have no dive.
    const a3 = await seedMeet("a3", "Rencontre Classement Seul", {});
    const a3Ev = await seedEvent(a3, "ev-a3-standings", "1m");
    await seedEntry(a3Ev, "en-a3-1", { club: true, total: 200, dives: [] });
    await seedEntry(a3Ev, "en-a3-2", { club: true, total: 190, dives: [] });

    // a4: one entry total 10 above its dive sum.
    const a4 = await seedMeet("a4", "Rencontre Total Faux", {});
    const a4Ev = await seedEvent(a4, "ev-a4", "platform");
    await seedEntry(a4Ev, "en-a4", { club: true, total: 120, dives: [50, 60] });

    // a5: a 1m entry with no club.
    const a5 = await seedMeet("a5", "Rencontre Sans Club", {});
    const a5Ev = await seedEvent(a5, "ev-a5", "1m");
    await seedEntry(a5Ev, "en-a5", { club: false, total: 110, dives: [50, 60] });

    // a6: no start date.
    const a6 = await seedMeet("a6", "Rencontre Sans Date", { start: null });
    await seedGoodEvent("a6", a6);

    // a7: venue repeats the name, other case and padded.
    const a7 = await seedMeet("a7", "Rencontre Lieu Nom", { venue: "  RENCONTRE LIEU NOM " });
    await seedGoodEvent("a7", a7);

    // a8: two parse problems.
    const a8 = await seedMeet("a8", "Rencontre Problemes", {
      problems: '[{"message":"un"},{"message":"deux"}]',
    });
    await seedGoodEvent("a8", a8);

    const res = await worker.fetch("/admin/api/meets", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      meets: Array<{
        slug: string;
        events: number;
        dives: number;
        problems: number;
        published: boolean;
        checks: Record<string, number>;
      }>;
    };
    expect(body.meets).toHaveLength(8);
    const bySlug = new Map(body.meets.map((m) => [m.slug, m]));
    const zero = {
      emptyEvents: 0,
      standingsOnlyEvents: 0,
      totalMismatch: 0,
      noClub: 0,
      noStartDate: 0,
      venueIsName: 0,
      nameNoComma: 0,
      diverTwoClubs: 0,
      clubOnlyHere: 0,
      openCandidates: 0,
      diverBothSexes: 0,
      diverTwiceInEvent: 0,
      noVenue: 0,
      twinMeet: 0,
      datesFromPrint: 0,
      eventsNotImported: 0,
    };
    const expectMeet = (
      code: string,
      expected: {
        events: number;
        dives: number;
        problems: number;
        published: boolean;
        checks: Partial<typeof zero>;
      },
    ) => {
      const meet = bySlug.get(code.repeat(32));
      expect(meet).toBeDefined();
      expect({
        events: meet?.events,
        dives: meet?.dives,
        problems: meet?.problems,
        published: meet?.published,
        checks: meet?.checks,
      }).toEqual({ ...expected, checks: { ...zero, ...expected.checks } });
    };
    expectMeet("a1", { events: 4, dives: 9, problems: 0, published: false, checks: {} });
    expectMeet("a2", {
      events: 2,
      dives: 2,
      problems: 0,
      published: true,
      checks: { emptyEvents: 1 },
    });
    expectMeet("a3", {
      events: 1,
      dives: 0,
      problems: 0,
      published: false,
      checks: { standingsOnlyEvents: 1 },
    });
    expectMeet("a4", {
      events: 1,
      dives: 2,
      problems: 0,
      published: false,
      checks: { totalMismatch: 1 },
    });
    expectMeet("a5", {
      events: 1,
      dives: 2,
      problems: 0,
      published: false,
      checks: { noClub: 1 },
    });
    expectMeet("a6", {
      events: 1,
      dives: 2,
      problems: 0,
      published: false,
      checks: { noStartDate: 1 },
    });
    expectMeet("a7", {
      events: 1,
      dives: 2,
      problems: 0,
      published: false,
      checks: { venueIsName: 1 },
    });
    expectMeet("a8", { events: 1, dives: 2, problems: 2, published: false, checks: {} });
  });

  test("owner meets list reports name, club and duplicate checks for each meet", async () => {
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const run = (sql: string, ...values: unknown[]) =>
      worker.db
        .prepare(sql)
        .bind(...values)
        .run();

    for (const [id, code, name] of [
      ["k-a", "KA", "Club Fictif A"],
      ["k-b", "KB", "Club Fictif B"],
      ["k-y", "KY", "Club Fictif Y"],
      ["k-z", "KZ", "Club Fictif Seul"],
      ["k-t", "KT", "Club Fictif Jumeau"],
    ]) {
      await run("INSERT INTO club (id, code, name) VALUES (?, ?, ?)", id, code, name);
    }

    let ordinal = 0;
    const seedMeet = async (
      code: string,
      name: string,
      opts: {
        venue?: string | null;
        start?: string | null;
        printDates?: boolean;
        problems?: string;
      },
    ) => {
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
        opts.problems ?? "[]",
      );
      await run(
        "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id, dates_from_print) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
        `m-${code}`,
        slug,
        name,
        opts.venue === undefined ? "Bassin Fictif" : opts.venue,
        opts.start === undefined ? "2026-04-01" : opts.start,
        opts.start === undefined ? "2026-04-02" : opts.start,
        `sf-${code}`,
        opts.printDates === true ? 1 : 0,
      );
      return `m-${code}`;
    };
    const seedEvent = async (
      meetId: string,
      id: string,
      apparatus: string | null,
      sex: "F" | "M" | "X",
    ) => {
      await run(
        "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES (?, ?, ?, 1, 'Epreuve fictive', ?, 'Open', ?, 'final')",
        id,
        meetId,
        ordinal++,
        sex,
        apparatus,
      );
      return id;
    };
    const diverNames = new Map<string, string>();
    const seedDiver = async (id: string, name: string) => {
      diverNames.set(id, name);
      await run("INSERT INTO diver (id, display_name, sex) VALUES (?, ?, 'M')", id, name);
      await run(
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES (?, ?, ?, ?)",
        `al-${id}`,
        id,
        name,
        `norm-${id}`,
      );
    };
    const seedResult = async (
      eventId: string,
      entryId: string,
      clubId: string | null,
      diverIds: string[],
    ) => {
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
      let position = 1;
      for (const diverId of diverIds) {
        await run(
          "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?, ?, ?, ?, ?)",
          entryId,
          position++,
          diverId,
          `al-${diverId}`,
          diverNames.get(diverId) ?? diverId,
        );
      }
    };
    const seedCandidate = async (id: string, dA: string, dB: string, status: string) => {
      const [a, b] = [`al-${dA}`, `al-${dB}`].sort();
      await run(
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, 0.9, ?)",
        id,
        a,
        b,
        status,
      );
    };

    // d1: clean. Team and synchro results are out of the name and club checks.
    const d1 = await seedMeet("d1", "Rencontre Fictive Propre", {});
    await seedDiver("dv-paul", "PROPRE, Paul");
    await seedDiver("dv-alain", "AUTRE, Alain");
    await seedDiver("dv-eve", "AILLEURS, Eve");
    await seedDiver("dv-equipe", "EQUIPE SANSVIRGULE");
    await seedDiver("dv-una", "SYNCHRO, Una");
    await seedDiver("dv-deux", "SYNCHRO, Deux");
    const d1Ev = await seedEvent(d1, "ev-d1-1m", "1m", "M");
    await seedResult(d1Ev, "en-d1-1", "k-a", ["dv-paul"]);
    await seedResult(d1Ev, "en-d1-2", "k-b", ["dv-alain"]);
    await seedResult(d1Ev, "en-d1-3", "k-a", ["dv-eve"]);
    const d1Team = await seedEvent(d1, "ev-d1-team", "team", "M");
    await seedResult(d1Team, "en-d1-team", null, ["dv-equipe"]);
    const d1Syn = await seedEvent(d1, "ev-d1-syn", "synchro_3m", "M");
    await seedResult(d1Syn, "en-d1-syn", null, ["dv-una", "dv-deux"]);

    // d2: two names without a comma (one in an event with no apparatus), one renamed below.
    const d2 = await seedMeet("d2", "Rencontre Fictive Noms", {});
    await seedDiver("dv-marc", "SANSVIRGULE Marc");
    await seedDiver("dv-pierre", "RENOMME Pierre");
    await seedDiver("dv-luc", "SANS VIRGULE Luc");
    const d2Ev = await seedEvent(d2, "ev-d2-1m", "1m", "M");
    await seedResult(d2Ev, "en-d2-1", "k-a", ["dv-marc"]);
    await seedResult(d2Ev, "en-d2-2", "k-a", ["dv-pierre"]);
    const d2None = await seedEvent(d2, "ev-d2-none", null, "M");
    await seedResult(d2None, "en-d2-3", "k-a", ["dv-luc"]);

    // d3: Dan under two clubs; Fred under two clubs until k-y is merged into k-a.
    const d3 = await seedMeet("d3", "Rencontre Fictive Deux Clubs", {});
    await seedDiver("dv-dan", "DEUXCLUBS, Dan");
    await seedDiver("dv-fred", "FUSION, Fred");
    const d3Ev1 = await seedEvent(d3, "ev-d3-1m", "1m", "M");
    await seedResult(d3Ev1, "en-d3-1", "k-a", ["dv-dan"]);
    await seedResult(d3Ev1, "en-d3-2", "k-a", ["dv-fred"]);
    const d3Ev2 = await seedEvent(d3, "ev-d3-3m", "3m", "M");
    await seedResult(d3Ev2, "en-d3-3", "k-b", ["dv-dan"]);
    await seedResult(d3Ev2, "en-d3-4", "k-y", ["dv-fred"]);

    // d4: a club that no other meet carries.
    const d4 = await seedMeet("d4", "Rencontre Fictive Club Seul", {});
    await seedDiver("dv-quatre", "BASE, Quatre");
    await seedDiver("dv-sam", "SEUL, Sam");
    const d4Ev = await seedEvent(d4, "ev-d4-1m", "1m", "M");
    await seedResult(d4Ev, "en-d4-1", "k-a", ["dv-quatre"]);
    await seedResult(d4Ev, "en-d4-2", "k-z", ["dv-sam"]);

    // d5: one open candidate with both names in the meet; one with a name of d1; one rejected.
    const d5 = await seedMeet("d5", "Rencontre Fictive Doublon", {});
    await seedDiver("dv-ana", "DOUBLON, Ana");
    await seedDiver("dv-anna", "DOUBLON, Anna");
    await seedDiver("dv-rita", "REJET, Rita");
    await seedDiver("dv-rina", "REJET, Rina");
    const d5Ev = await seedEvent(d5, "ev-d5-1m", "1m", "M");
    await seedResult(d5Ev, "en-d5-1", "k-a", ["dv-ana"]);
    await seedResult(d5Ev, "en-d5-2", "k-a", ["dv-anna"]);
    await seedResult(d5Ev, "en-d5-3", "k-a", ["dv-rita"]);
    await seedResult(d5Ev, "en-d5-4", "k-a", ["dv-rina"]);
    await seedCandidate("mc-1", "dv-ana", "dv-anna", "open");
    await seedCandidate("mc-2", "dv-ana", "dv-eve", "open");
    await seedCandidate("mc-3", "dv-rita", "dv-rina", "rejected");

    // d6: Max is in a men's and a women's event; Noa in a men's and a mixed one.
    const d6 = await seedMeet("d6", "Rencontre Fictive Mixte", {});
    await seedDiver("dv-max", "MIXTE, Max");
    await seedDiver("dv-noa", "MIXTE, Noa");
    const d6M = await seedEvent(d6, "ev-d6-m", "1m", "M");
    await seedResult(d6M, "en-d6-1", "k-a", ["dv-max"]);
    await seedResult(d6M, "en-d6-2", "k-a", ["dv-noa"]);
    const d6F = await seedEvent(d6, "ev-d6-f", "1m", "F");
    await seedResult(d6F, "en-d6-3", "k-a", ["dv-max"]);
    const d6X = await seedEvent(d6, "ev-d6-x", "1m", "X");
    await seedResult(d6X, "en-d6-4", "k-a", ["dv-noa"]);

    // d7: one diver with two results in one event.
    const d7 = await seedMeet("d7", "Rencontre Fictive Double", {});
    await seedDiver("dv-dora", "DOUBLE, Dora");
    const d7Ev = await seedEvent(d7, "ev-d7-1m", "1m", "M");
    await seedResult(d7Ev, "en-d7-1", "k-a", ["dv-dora"]);
    await seedResult(d7Ev, "en-d7-2", "k-a", ["dv-dora"]);

    // d8: a venue of spaces.
    const d8 = await seedMeet("d8", "Rencontre Fictive Sans Lieu", { venue: "   " });
    await seedDiver("dv-huit", "BASE, Huit");
    await seedResult(await seedEvent(d8, "ev-d8-1m", "1m", "M"), "en-d8-1", "k-a", ["dv-huit"]);

    // d9 and da: twin booklets, same start date and same name once normalized.
    const d9 = await seedMeet("d9", "Rencontre Fictive Jumelle", { start: "2026-05-10" });
    await seedDiver("dv-jules", "JUMEAU, Jules");
    await seedResult(await seedEvent(d9, "ev-d9-1m", "1m", "M"), "en-d9-1", "k-t", ["dv-jules"]);
    const da = await seedMeet("da", "  rencontre fictive  JUMELLE ", { start: "2026-05-10" });
    await seedDiver("dv-julie", "JUMELLE, Julie");
    await seedResult(await seedEvent(da, "ev-da-1m", "1m", "M"), "en-da-1", "k-t", ["dv-julie"]);

    // db and dc: same name, no start date: not twins.
    const db = await seedMeet("db", "Rencontre Fictive Sans Date", { start: null });
    await seedDiver("dv-onze", "BASE, Onze");
    await seedResult(await seedEvent(db, "ev-db-1m", "1m", "M"), "en-db-1", "k-a", ["dv-onze"]);
    const dc = await seedMeet("dc", "Rencontre Fictive Sans Date", { start: null });
    await seedDiver("dv-douze", "BASE, Douze");
    await seedResult(await seedEvent(dc, "ev-dc-1m", "1m", "M"), "en-dc-1", "k-a", ["dv-douze"]);

    // dd: dates taken from the results pages' print stamps.
    const dd = await seedMeet("dd", "Rencontre Fictive Imprimée", { printDates: true });
    await seedDiver("dv-treize", "BASE, Treize");
    await seedResult(await seedEvent(dd, "ev-dd-1m", "1m", "M"), "en-dd-1", "k-a", ["dv-treize"]);

    // de: two events printed but not imported, and one other parse problem.
    const de = await seedMeet("de", "Rencontre Fictive Incomplète", {
      problems:
        '[{"line":7,"reason":"unrecognized line"},{"line":40,"reason":"event printed, not imported: Garçons A - Groupe 3 M Finales"},{"line":80,"reason":"event printed, not imported: Filles A - Groupe Plate-forme Finales"}]',
    });
    await seedDiver("dv-quatorze", "BASE, Quatorze");
    await seedResult(await seedEvent(de, "ev-de-1m", "1m", "M"), "en-de-1", "k-a", ["dv-quatorze"]);

    const headers = {
      "cf-access-jwt-assertion": ownerToken,
      origin: worker.url.origin,
      "content-type": "application/json",
    };
    const renameRes = await worker.fetch("/admin/api/divers/dv-pierre/rename", {
      method: "POST",
      headers,
      body: JSON.stringify({ displayName: "RENOMME, Pierre" }),
    });
    expect(renameRes.status).toBe(200);
    const mergeRes = await worker.fetch("/admin/api/clubs/merge", {
      method: "POST",
      headers,
      body: JSON.stringify({ fromClubId: "k-y", toClubId: "k-a" }),
    });
    expect(mergeRes.status).toBe(200);

    const res = await worker.fetch("/admin/api/meets", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      meets: Array<{ slug: string; checks: Record<string, number> }>;
    };
    expect(body.meets).toHaveLength(14);
    const bySlug = new Map(body.meets.map((m) => [m.slug, m]));
    const zero = {
      emptyEvents: 0,
      standingsOnlyEvents: 0,
      totalMismatch: 0,
      noClub: 0,
      noStartDate: 0,
      venueIsName: 0,
      nameNoComma: 0,
      diverTwoClubs: 0,
      clubOnlyHere: 0,
      openCandidates: 0,
      diverBothSexes: 0,
      diverTwiceInEvent: 0,
      noVenue: 0,
      twinMeet: 0,
      datesFromPrint: 0,
      eventsNotImported: 0,
    };
    const expected: Record<string, Partial<typeof zero>> = {
      d1: {},
      d2: { nameNoComma: 2 },
      d3: { diverTwoClubs: 1 },
      d4: { clubOnlyHere: 1 },
      d5: { openCandidates: 1 },
      d6: { diverBothSexes: 1 },
      d7: { diverTwiceInEvent: 1 },
      d8: { noVenue: 1 },
      d9: { twinMeet: 1 },
      da: { twinMeet: 1 },
      db: { noStartDate: 1 },
      dc: { noStartDate: 1 },
      dd: { datesFromPrint: 1 },
      de: { eventsNotImported: 2 },
    };
    for (const [code, checks] of Object.entries(expected)) {
      expect(bySlug.get(code.repeat(32))?.checks, code).toEqual({ ...zero, ...checks });
    }
  });

  test("owner meet check detail lists the names behind each Meets check", async () => {
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const run = (sql: string, ...values: unknown[]) =>
      worker.db
        .prepare(sql)
        .bind(...values)
        .run();

    type SeedEntry = {
      club: string | null;
      rawClub?: string | null;
      rank?: number;
      total?: number;
      dives?: number[];
      divers: string[];
    };
    type SeedEvent = { title: string; sex?: "F" | "M"; entries: SeedEntry[] };
    type SeedMeet = {
      code: string;
      name: string;
      venue?: string | null;
      start?: string;
      published?: number;
      problems?: string;
      events: SeedEvent[];
    };
    const one = (
      club: string | null,
      diver: string,
      extra: Partial<SeedEntry> = {},
    ): SeedEntry => ({
      club,
      divers: [diver],
      ...extra,
    });
    const meets: SeedMeet[] = [
      {
        code: "d1",
        name: "Rencontre Fictive Vide",
        events: [{ title: "Épreuve vide", entries: [] }],
      },
      {
        code: "d2",
        name: "Rencontre Fictive Classement",
        events: [
          {
            title: "Épreuve classement",
            entries: [one("k-a", "dv-luc", { total: 100, dives: [] })],
          },
        ],
      },
      {
        code: "d3",
        name: "Rencontre Fictive Total",
        events: [{ title: "Épreuve total", entries: [one("k-a", "dv-remi", { total: 120 })] }],
      },
      {
        code: "d4",
        name: "Rencontre Fictive Sans Club",
        events: [
          {
            title: "Épreuve sans club",
            entries: [one(null, "dv-noe", { rank: 2, rawClub: "XYZ" })],
          },
        ],
      },
      {
        code: "d5",
        name: "Rencontre Fictive Virgule",
        events: [
          { title: "Épreuve A", entries: [one("k-a", "dv-marc")] },
          { title: "Épreuve B", entries: [one("k-a", "dv-marc")] },
        ],
      },
      {
        code: "d6",
        name: "Rencontre Fictive Deux Clubs",
        events: [
          {
            title: "Épreuve A",
            entries: [one("k-a", "dv-leo"), one("k-a", "dv-ines", { rank: 2 })],
          },
          {
            title: "Épreuve B",
            entries: [one("k-b", "dv-leo"), one("k-b", "dv-ines", { rank: 2 })],
          },
        ],
      },
      {
        code: "d7",
        name: "Rencontre Fictive Club Seul",
        events: [{ title: "Épreuve seule", entries: [one("k-z", "dv-hugo")] }],
      },
      {
        code: "d8",
        name: "Rencontre Fictive Doublon",
        events: [
          {
            title: "Épreuve doublon",
            entries: [one("k-a", "dv-ana-1"), one("k-a", "dv-ana-2")],
          },
        ],
      },
      {
        code: "d9",
        name: "Rencontre Fictive Mixte",
        events: [
          { title: "Épreuve filles", sex: "F", entries: [one("k-a", "dv-sam")] },
          { title: "Épreuve garçons", sex: "M", entries: [one("k-a", "dv-sam")] },
        ],
      },
      {
        code: "da",
        name: "Rencontre Fictive Double",
        events: [
          {
            title: "Épreuve double",
            entries: [one("k-a", "dv-tom"), one("k-a", "dv-tom", { rank: 2 })],
          },
        ],
      },
      { code: "db", name: "Coupe Jumelle", start: "2026-05-01", published: 0, events: [] },
      { code: "dc", name: "Coupe Jumelle", start: "2026-05-01", published: 1, events: [] },
      {
        code: "dd",
        name: "Rencontre Fictive Non Importée",
        problems:
          '[{"line":40,"reason":"event printed, not imported: Garçons A - Groupe 3 M Finales"}]',
        events: [],
      },
      {
        code: "de",
        name: "Rencontre Fictive Lecture",
        problems:
          '[{"line":12,"reason":"unrecognized line"},{"line":15,"reason":"unrecognized line"}]',
        events: [],
      },
      {
        code: "e1",
        name: "Coupe Fictive",
        events: [
          { title: "Épreuve A", entries: [one("k-a", "dv-julie")] },
          { title: "Épreuve B", entries: [one("k-a", "dv-zoe")] },
          { title: "Épreuve C", entries: [one("k-b", "dv-zoe")] },
          { title: "Épreuve D", entries: [one("k-a", "dv-eli-1"), one("k-a", "dv-eli-2")] },
        ],
      },
      {
        code: "e2",
        name: "Coupe Cinq",
        problems: '[{"line":7,"reason":"unrecognized line"}]',
        events: [
          { title: "Empty event", entries: [] },
          { title: "Total event", entries: [one("k-a", "dv-cinq-a", { total: 99 })] },
          {
            title: "No club event",
            entries: [one(null, "dv-cinq-b", { rank: 3, rawClub: null })],
          },
          {
            title: "Twice event",
            entries: [one("k-a", "dv-cinq-c"), one("k-a", "dv-cinq-c", { rank: 2 })],
          },
        ],
      },
      { code: "e3", name: "Rencontre Sans Lieu", venue: null, events: [] },
    ];
    const clubs: Array<[string, string, string]> = [
      ["k-a", "KA", "Club Fictif A"],
      ["k-b", "KB", "Club Fictif B"],
      ["k-z", "KZ", "Club Fictif Seul"],
    ];
    const divers: Array<[string, string]> = [
      ["dv-base", "BASE, Paul"],
      ["dv-luc", "CLASSEMENT, Luc"],
      ["dv-remi", "TOTAL, Rémi"],
      ["dv-noe", "SANSCLUB, Noé"],
      ["dv-marc", "Marc Sansvirgule"],
      ["dv-leo", "DEUXCLUBS, Léo"],
      ["dv-ines", "DEUXCLUBS, Inès"],
      ["dv-hugo", "SEUL, Hugo"],
      ["dv-ana-1", "ANA, Fictive"],
      ["dv-ana-2", "ANNA, Fictive"],
      ["dv-sam", "MIXTE, Sam"],
      ["dv-tom", "DOUBLE, Tom"],
      ["dv-julie", "Julie Sansvirgule"],
      ["dv-zoe", "PAIRE, Zoé"],
      ["dv-eli-1", "BRUN, Éli"],
      ["dv-eli-2", "BRUNE, Éli"],
      ["dv-cinq-a", "CINQ, Ana"],
      ["dv-cinq-b", "CINQ, Bea"],
      ["dv-cinq-c", "CINQ, Cal"],
    ];
    for (const [id, code, name] of clubs) {
      await run("INSERT INTO club (id, code, name) VALUES (?, ?, ?)", id, code, name);
    }
    const diverNames = new Map(divers);
    for (const [id, name] of divers) {
      await run("INSERT INTO diver (id, display_name, sex) VALUES (?, ?, 'M')", id, name);
      await run(
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES (?, ?, ?, ?)",
        `al-${id}`,
        id,
        name,
        `norm-${id}`,
      );
    }
    const clubCode = new Map(clubs.map(([id, code]) => [id, code]));

    let ordinal = 0;
    for (const meet of meets) {
      const slug = meet.code.repeat(32);
      const start = meet.start ?? "2026-04-01";
      const end = meet.start ?? "2026-04-02";
      await run(
        "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        `sf-${meet.code}`,
        `https://results.example.invalid/${slug}.pdf`,
        slug,
        "2026-03-01T00:00:00Z",
        "iss_booklet",
        "1.0.0",
        "ingested",
        `iss_booklet/${slug}.pdf`,
        meet.problems ?? "[]",
      );
      await run(
        "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id, dates_from_print) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
        `m-${meet.code}`,
        slug,
        meet.name,
        meet.venue === undefined ? "Bassin Fictif" : meet.venue,
        start,
        end,
        meet.published ?? 0,
        `sf-${meet.code}`,
      );
      const okEvent: SeedEvent = {
        title: "Épreuve fictive",
        entries: [one("k-a", "dv-base")],
      };
      let eventNo = 0;
      for (const event of [okEvent, ...meet.events]) {
        const eventId = `ev-${meet.code}-${eventNo === 0 ? "ok" : eventNo}`;
        eventNo++;
        await run(
          "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES (?, ?, ?, 1, ?, ?, 'Open', '1m', 'final')",
          eventId,
          `m-${meet.code}`,
          ordinal++,
          event.title,
          event.sex ?? "M",
        );
        let entryNo = 0;
        for (const entry of event.entries) {
          const entryId =
            eventId === `ev-${meet.code}-ok` ? `en-${meet.code}-ok` : `en-${eventId}-${entryNo}`;
          entryNo++;
          await run(
            "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES (?, ?, ?, 2, 'Open', ?, ?, ?, NULL, ?, 'ranked')",
            entryId,
            eventId,
            ordinal++,
            entry.club,
            entry.rawClub === undefined
              ? entry.club === null
                ? null
                : (clubCode.get(entry.club) ?? null)
              : entry.rawClub,
            entry.rank ?? 1,
            entry.total ?? 110,
          );
          let round = 1;
          for (const points of entry.dives ?? [50, 60]) {
            await run(
              "INSERT INTO dive (entry_id, round_no, code, dd, scores, points, running_total, performed, check_status) VALUES (?, ?, '101C', 1.5, '[7,7,7]', ?, ?, 1, 'ok')",
              entryId,
              round++,
              points,
              points,
            );
          }
          let position = 1;
          for (const diverId of entry.divers) {
            await run(
              "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?, ?, ?, ?, ?)",
              entryId,
              position++,
              diverId,
              `al-${diverId}`,
              diverNames.get(diverId) ?? diverId,
            );
          }
        }
      }
    }
    for (const [id, a, b] of [
      ["cand-d8", "dv-ana-1", "dv-ana-2"],
      ["cand-e1", "dv-eli-1", "dv-eli-2"],
    ] as const) {
      const [aliasA, aliasB] = [`al-${a}`, `al-${b}`].sort();
      await run(
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, 0.9, 'open')",
        id,
        aliasA,
        aliasB,
      );
    }

    const clubA = { id: "k-a", code: "KA", name: "Club Fictif A" };
    const clubB = { id: "k-b", code: "KB", name: "Club Fictif B" };
    const expected: Record<string, { name: string; checks: Record<string, unknown> }> = {
      d1: { name: "Rencontre Fictive Vide", checks: { emptyEvents: [{ title: "Épreuve vide" }] } },
      d2: {
        name: "Rencontre Fictive Classement",
        checks: { standingsOnlyEvents: [{ title: "Épreuve classement" }] },
      },
      d3: {
        name: "Rencontre Fictive Total",
        checks: {
          totalMismatch: [
            {
              event: "Épreuve total",
              rank: 1,
              names: ["TOTAL, Rémi"],
              printedTotal: 120,
              diveTotal: 110,
            },
          ],
        },
      },
      d4: {
        name: "Rencontre Fictive Sans Club",
        checks: {
          noClub: [
            {
              event: "Épreuve sans club",
              rank: 2,
              names: ["SANSCLUB, Noé"],
              printedClub: "XYZ",
            },
          ],
        },
      },
      d5: {
        name: "Rencontre Fictive Virgule",
        checks: { nameNoComma: [{ id: "dv-marc", name: "Marc Sansvirgule", results: 2 }] },
      },
      d6: {
        name: "Rencontre Fictive Deux Clubs",
        checks: {
          diverTwoClubs: [
            { id: "dv-ines", name: "DEUXCLUBS, Inès", clubs: [clubA, clubB] },
            { id: "dv-leo", name: "DEUXCLUBS, Léo", clubs: [clubA, clubB] },
          ],
        },
      },
      d7: {
        name: "Rencontre Fictive Club Seul",
        checks: { clubOnlyHere: [{ id: "k-z", code: "KZ", name: "Club Fictif Seul" }] },
      },
      d8: {
        name: "Rencontre Fictive Doublon",
        checks: {
          openCandidates: [{ id: "cand-d8", nameA: "ANA, Fictive", nameB: "ANNA, Fictive" }],
        },
      },
      d9: {
        name: "Rencontre Fictive Mixte",
        checks: { diverBothSexes: [{ id: "dv-sam", name: "MIXTE, Sam" }] },
      },
      da: {
        name: "Rencontre Fictive Double",
        checks: {
          diverTwiceInEvent: [
            { title: "Épreuve double", divers: [{ id: "dv-tom", name: "DOUBLE, Tom" }] },
          ],
        },
      },
      db: {
        name: "Coupe Jumelle",
        checks: {
          twinMeet: [
            {
              slug: "dc".repeat(32),
              name: "Coupe Jumelle",
              startDate: "2026-05-01",
              published: true,
            },
          ],
        },
      },
      dc: {
        name: "Coupe Jumelle",
        checks: {
          twinMeet: [
            {
              slug: "db".repeat(32),
              name: "Coupe Jumelle",
              startDate: "2026-05-01",
              published: false,
            },
          ],
        },
      },
      dd: {
        name: "Rencontre Fictive Non Importée",
        checks: {
          eventsNotImported: [{ title: "Garçons A - Groupe 3 M Finales" }],
          problems: [
            {
              line: 40,
              reason: "event printed, not imported: Garçons A - Groupe 3 M Finales",
            },
          ],
        },
      },
      de: {
        name: "Rencontre Fictive Lecture",
        checks: {
          problems: [
            { line: 12, reason: "unrecognized line" },
            { line: 15, reason: "unrecognized line" },
          ],
        },
      },
      e1: {
        name: "Coupe Fictive",
        checks: {
          nameNoComma: [{ id: "dv-julie", name: "Julie Sansvirgule", results: 1 }],
          diverTwoClubs: [{ id: "dv-zoe", name: "PAIRE, Zoé", clubs: [clubA, clubB] }],
          openCandidates: [{ id: "cand-e1", nameA: "BRUN, Éli", nameB: "BRUNE, Éli" }],
        },
      },
      e2: {
        name: "Coupe Cinq",
        checks: {
          emptyEvents: [{ title: "Empty event" }],
          totalMismatch: [
            {
              event: "Total event",
              rank: 1,
              names: ["CINQ, Ana"],
              printedTotal: 99,
              diveTotal: 110,
            },
          ],
          noClub: [{ event: "No club event", rank: 3, names: ["CINQ, Bea"], printedClub: null }],
          diverTwiceInEvent: [
            { title: "Twice event", divers: [{ id: "dv-cinq-c", name: "CINQ, Cal" }] },
          ],
          problems: [{ line: 7, reason: "unrecognized line" }],
        },
      },
      e3: { name: "Rencontre Sans Lieu", checks: {} },
    };
    expect(Object.keys(expected)).toHaveLength(17);

    const listRes = await worker.fetch("/admin/api/meets", {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      meets: Array<{ slug: string; problems: number; checks: Record<string, number> }>;
    };
    const bySlug = new Map(list.meets.map((m) => [m.slug, m]));
    const listable = [
      "emptyEvents",
      "standingsOnlyEvents",
      "totalMismatch",
      "noClub",
      "nameNoComma",
      "diverTwoClubs",
      "clubOnlyHere",
      "openCandidates",
      "diverBothSexes",
      "diverTwiceInEvent",
      "twinMeet",
      "eventsNotImported",
      "problems",
    ];

    for (const [code, want] of Object.entries(expected)) {
      const slug = code.repeat(32);
      const res = await worker.fetch(`/admin/api/meets/${slug}/checks`, {
        headers: { "cf-access-jwt-assertion": ownerToken },
      });
      expect(res.status, code).toBe(200);
      const body = (await res.json()) as {
        slug: string;
        name: string;
        checks: Record<string, Array<{ results?: number }>>;
      };
      expect(body.slug, code).toBe(slug);
      expect(body.name, code).toBe(want.name);
      expect(body.checks, code).toEqual(want.checks);

      const row = bySlug.get(slug);
      expect(row, code).toBeDefined();
      for (const key of listable) {
        const items = body.checks[key] ?? [];
        const listCount = key === "problems" ? row?.problems : row?.checks[key];
        let detailCount = items.length;
        if (key === "nameNoComma") {
          detailCount = items.reduce((sum, item) => sum + (item.results ?? 0), 0);
        } else if (key === "twinMeet") {
          detailCount = items.length > 0 ? 1 : 0;
        }
        expect(detailCount, `${code} ${key}`).toBe(listCount);
      }
      for (const key of ["noStartDate", "venueIsName", "noVenue", "datesFromPrint"]) {
        expect(body.checks, `${code} ${key}`).not.toHaveProperty(key);
      }
    }

    const goneRes = await worker.fetch(`/admin/api/meets/${"ff".repeat(32)}/checks`, {
      headers: { "cf-access-jwt-assertion": ownerToken },
    });
    expect(goneRes.status).toBe(404);
    expect(await goneRes.json()).toEqual({ error: "Meet not found" });

    const e1Url = `/admin/api/meets/${"e1".repeat(32)}/checks`;
    expect((await worker.fetch(e1Url)).status).toBe(401);
    const viewerToken = await jwtIssuer.signToken({ email: "viewer@example.com" });
    const viewerRes = await worker.fetch(e1Url, {
      headers: { "cf-access-jwt-assertion": viewerToken },
    });
    expect(viewerRes.status).toBe(403);
    expect(await viewerRes.json()).toEqual({ error: "Forbidden" });
    const postRes = await worker.fetch(e1Url, {
      method: "POST",
      headers: { "cf-access-jwt-assertion": ownerToken, origin: worker.url.origin },
    });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get("allow")).toBe("GET");
  });

  // POST /admin/api/meets/publish: one test per case, so the test run names each one.
  const bulkSlug = (code: string) => code.repeat(32);
  const unknownSlug = (i: number) => i.toString(16).padStart(64, "0");
  const seedBulkMeet = async (code: string, name: string, published: number) => {
    const slug = bulkSlug(code);
    await worker.db
      .prepare(
        "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        `sf-${code}`,
        `https://results.example.invalid/${slug}.pdf`,
        slug,
        "2026-03-01T00:00:00Z",
        "iss_booklet",
        "1.0.0",
        "ingested",
        `iss_booklet/${slug}.pdf`,
        "[]",
      )
      .run();
    await worker.db
      .prepare(
        "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        `m-${code}`,
        slug,
        name,
        "Bassin Fictif",
        "2026-06-01",
        "2026-06-02",
        published,
        `sf-${code}`,
      )
      .run();
    return slug;
  };
  const dataVersion = async () =>
    (
      await worker.db
        .prepare("SELECT version FROM data_version WHERE id = 1")
        .first<{ version: number }>()
    )?.version ?? -1;
  const resultsVersion = async () =>
    (
      await worker.db
        .prepare("SELECT results_version FROM data_version WHERE id = 1")
        .first<{ results_version: number }>()
    )?.results_version ?? -1;
  const publishedBySlug = async () =>
    Object.fromEntries(
      (
        await worker.db.prepare("SELECT slug, published FROM meet").all<{
          slug: string;
          published: number;
        }>()
      ).results.map((row) => [row.slug, row.published]),
    );
  const postBulk = async (body: unknown) =>
    worker.fetch("/admin/api/meets/publish", {
      method: "POST",
      headers: await ownerHeaders(),
      body: JSON.stringify(body),
    });

  test("bulk publish of 3 slugs changes the 2 known meets in the other state and names the unknown one", async () => {
    const d1 = await seedBulkMeet("d1", "Coupe Fictive Un", 0);
    const d2 = await seedBulkMeet("d2", "Coupe Fictive Deux", 0);
    const d3 = await seedBulkMeet("d3", "Coupe Fictive Trois", 1);
    const unknown = bulkSlug("ee");
    const v0 = await dataVersion();
    const r0 = await resultsVersion();
    const res = await postBulk({ slugs: [d1, d2, unknown], published: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: 2, notFound: [unknown] });
    expect(await publishedBySlug()).toEqual({ [d1]: 1, [d2]: 1, [d3]: 1 });
    expect(await dataVersion()).toBe(v0 + 1);
    expect(await resultsVersion()).toBe(r0);
  });

  test("bulk publish leaves a meet already in the asked state unchanged and still bumps the data version", async () => {
    const d1 = await seedBulkMeet("d1", "Coupe Fictive Un", 1);
    const v0 = await dataVersion();
    const r0 = await resultsVersion();
    const res = await postBulk({ slugs: [d1], published: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: 0, notFound: [] });
    expect(await publishedBySlug()).toEqual({ [d1]: 1 });
    expect(await dataVersion()).toBe(v0 + 1);
    expect(await resultsVersion()).toBe(r0);
  });

  test("bulk publish accepts exactly 100 slugs (200) and names the 99 unknown ones in order", async () => {
    const d3 = await seedBulkMeet("d3", "Coupe Fictive Trois", 1);
    const missing = Array.from({ length: 99 }, (_, i) => unknownSlug(i + 1));
    const v0 = await dataVersion();
    const r0 = await resultsVersion();
    const res = await postBulk({ slugs: [d3, ...missing], published: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: 1, notFound: missing });
    expect(await publishedBySlug()).toEqual({ [d3]: 0 });
    expect(await dataVersion()).toBe(v0 + 1);
    expect(await resultsVersion()).toBe(r0);
  });

  const refusedSlug = bulkSlug("d1");
  const rangeError = "slugs must be an array of 1 to 100 meet slugs";
  const hexError = "each slug must be 64 lowercase hex characters";
  const refusals: Array<{
    name: string;
    method?: "GET";
    origin?: string;
    rawBody?: string;
    body?: unknown;
    status: number;
    error?: string;
  }> = [
    {
      name: "a wrong Origin with 403",
      origin: "https://evil.example.invalid",
      body: { slugs: [refusedSlug], published: true },
      status: 403,
      error: "Forbidden: cross-origin mutations not allowed",
    },
    { name: "a GET with 405", method: "GET", status: 405 },
    {
      name: "a body that is not JSON with 400",
      rawBody: "not json",
      status: 400,
      error: "Invalid JSON body",
    },
    {
      name: "0 slugs with 400",
      body: { slugs: [], published: true },
      status: 400,
      error: rangeError,
    },
    {
      name: "101 slugs with 400",
      body: { slugs: Array.from({ length: 101 }, (_, i) => unknownSlug(i + 1)), published: true },
      status: 400,
      error: rangeError,
    },
    {
      name: "slugs that are not a list with 400",
      body: { slugs: "abc", published: true },
      status: 400,
      error: rangeError,
    },
    {
      name: "a slug that is not 64 hex characters with 400",
      body: { slugs: ["not-a-slug"], published: true },
      status: 400,
      error: hexError,
    },
    {
      name: "an uppercase hex slug with 400",
      body: { slugs: ["AB".repeat(32)], published: true },
      status: 400,
      error: hexError,
    },
    {
      name: "a duplicate slug with 400",
      body: { slugs: [refusedSlug, refusedSlug], published: true },
      status: 400,
      error: "slugs must not repeat",
    },
    {
      name: "published sent as the text yes with 400",
      body: { slugs: [refusedSlug], published: "yes" },
      status: 400,
      error: "published must be a boolean",
    },
    {
      name: "a missing published with 400",
      body: { slugs: [refusedSlug] },
      status: 400,
      error: "published must be a boolean",
    },
  ];
  for (const c of refusals) {
    test(`bulk publish refuses ${c.name} and changes nothing`, async () => {
      await seedBulkMeet("d1", "Coupe Fictive Un", 0);
      const v0 = await dataVersion();
      const r0 = await resultsVersion();
      const headers = await ownerHeaders();
      const res = await worker.fetch(
        "/admin/api/meets/publish",
        c.method === "GET"
          ? { method: "GET", headers }
          : {
              method: "POST",
              headers: c.origin === undefined ? headers : { ...headers, origin: c.origin },
              body: c.rawBody ?? JSON.stringify(c.body),
            },
      );
      expect(res.status).toBe(c.status);
      if (c.error !== undefined) expect(await res.json()).toEqual({ error: c.error });
      else await res.body?.cancel();
      expect(await publishedBySlug()).toEqual({ [refusedSlug]: 0 });
      expect(await dataVersion()).toBe(v0);
      expect(await resultsVersion()).toBe(r0);
    });
  }

  test("each write that can change a Meets result check adds 1 to the results version; publish, edit, hide, unhide and club rename add 0; each 1 leaves one change row with the ids it touched", async () => {
    const versions = async () =>
      (await worker.db
        .prepare("SELECT version, results_version FROM data_version WHERE id = 1")
        .first<{ version: number; results_version: number }>()) ?? {
        version: -1,
        results_version: -1,
      };
    const step = async (
      label: string,
      action: () => Promise<void>,
      [dVersion, dResults]: [number, number],
      touched?: () => Promise<object>,
    ) => {
      const before = await versions();
      await action();
      const after = await versions();
      expect([
        label,
        after.version - before.version,
        after.results_version - before.results_version,
      ]).toEqual([label, dVersion, dResults]);
      const changes = await worker.db
        .prepare("SELECT version, touched FROM results_change WHERE version > ? ORDER BY version")
        .bind(before.results_version)
        .all<{ version: number; touched: string }>();
      if (dResults === 1 && touched === undefined) throw new Error(`${label}: touched is required`);
      expect([label, changes.results.map((r) => [r.version, JSON.parse(r.touched)])]).toEqual([
        label,
        dResults === 1 && touched !== undefined
          ? [[before.results_version + 1, await touched()]]
          : [],
      ]);
    };
    const sha = "e1".repeat(32);
    const post = async (parserVersion: string, reread: boolean) => {
      await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
      return worker.fetch("/api/ingest", {
        method: "POST",
        headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
        body: JSON.stringify({
          source: {
            url: `https://diving.ca/${sha.slice(0, 8)}.pdf`,
            sha256: sha,
            fetchedAt: "2026-03-02T16:00:00Z",
            parserVersion,
          },
          booklet: parseIssBooklet(fixtureText),
          ...(reread ? { reread: true } : {}),
        }),
      });
    };
    const postCandidates = async (nameA: string, nameB: string, inserted: number) => {
      const [a, b] = [(await aliasRow(nameA)).id, (await aliasRow(nameB)).id].sort() as [
        string,
        string,
      ];
      const res = await worker.fetch("/api/ingest/candidates", {
        method: "POST",
        headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
        body: JSON.stringify({ candidates: [{ aliasA: a, aliasB: b, score: 1 }] }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { inserted: number }).inserted).toBe(inserted);
      return { a, b };
    };
    const candidateOf = async (a: string, b: string) =>
      (
        await worker.db
          .prepare("SELECT id FROM merge_candidate WHERE alias_a = ? AND alias_b = ?")
          .bind(a, b)
          .first<{ id: string }>()
      )?.id;
    const route = async (path: string, body: unknown, status = 200) => {
      const res = await worker.fetch(path, {
        method: "POST",
        headers: await ownerHeaders(),
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(status);
    };
    const clubOf = async (rawCode: string) =>
      (
        await worker.db
          .prepare("SELECT club_id FROM club_alias WHERE raw_code = ?")
          .bind(rawCode)
          .first<{ club_id: string }>()
      )?.club_id ?? "";

    await step(
      "ingest",
      async () => expect((await post("1.0.0", false)).status).toBe(201),
      [1, 1],
      async () => ({ meets: [`${sha}:meet`] }),
    );
    await step("same ingest again", async () => {
      const res = await post("1.0.0", false);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { status: string }).status).toBe("skipped");
    }, [0, 0]);
    // The results did not change, so no meet is listed.
    await step(
      "re-read",
      async () => expect((await post("1.1.0", true)).status).toBe(201),
      [1, 1],
      async () => ({ meets: [] }),
    );

    let zoPair = { a: "", b: "" };
    await step(
      "candidate ZOE/ZO added",
      async () => {
        zoPair = await postCandidates("CALQUE, ZOE", "CALQUE, ZO", 1);
      },
      [0, 1],
      async () => ({ candidates: [await candidateOf(zoPair.a, zoPair.b)] }),
    );
    await step("same candidate again", async () => {
      await postCandidates("CALQUE, ZOE", "CALQUE, ZO", 0);
    }, [0, 0]);
    await step(
      "candidate rejected",
      async () =>
        route(`/admin/api/candidates/${await candidateOf(zoPair.a, zoPair.b)}/reject`, {}),
      [0, 1],
      async () => ({ candidates: [await candidateOf(zoPair.a, zoPair.b)] }),
    );

    let elodiePair = { a: "", b: "" };
    await step(
      "candidate ELODIE/ELODI added",
      async () => {
        elodiePair = await postCandidates("FICTIF, ELODIE", "FICTIF, ELODI", 1);
      },
      [0, 1],
      async () => ({ candidates: [await candidateOf(elodiePair.a, elodiePair.b)] }),
    );
    const elodie = (await aliasRow("FICTIF, ELODIE")).diver_id;
    const elodi = (await aliasRow("FICTIF, ELODI")).diver_id;
    await step(
      "candidate merge",
      async () =>
        route(`/admin/api/candidates/${await candidateOf(elodiePair.a, elodiePair.b)}/merge`, {
          keepDiverId: elodie,
        }),
      [1, 1],
      async () => ({ divers: [elodie, elodi] }),
    );

    const zoe = (await aliasRow("CALQUE, ZOE")).diver_id;
    const zo = (await aliasRow("CALQUE, ZO")).diver_id;
    await step(
      "hand merge",
      async () => route(`/admin/api/divers/${zo}/merge`, { keepDiverId: zoe }),
      [1, 1],
      async () => ({ divers: [zoe, zo] }),
    );
    await step(
      "undo",
      async () => {
        const undo = await worker.db
          .prepare("SELECT id FROM diver_merge_undo WHERE discarded_id = ?")
          .bind(zo)
          .first<{ id: number }>();
        await route(`/admin/api/merges/${undo?.id}/undo`, {});
      },
      [1, 1],
      async () => ({ divers: [zoe, zo] }),
    );

    const clubX = await clubOf("CLUBX");
    const espClub = await clubOf("ESPCLUBX");
    await step(
      "club merge",
      async () => route("/admin/api/clubs/merge", { fromClubId: espClub, toClubId: clubX }),
      [1, 1],
      async () => ({ clubs: [clubX] }),
    );
    await step(
      "club merge undo",
      async () => {
        const record = await worker.db
          .prepare("SELECT id FROM club_merge_undo WHERE from_club_id = ?")
          .bind(espClub)
          .first<{ id: number }>();
        await route(`/admin/api/club-merges/${record?.id}/undo`, {});
      },
      [1, 1],
      async () => ({ clubs: [clubX, espClub] }),
    );
    await step(
      "diver rename",
      async () => route(`/admin/api/divers/${elodie}/rename`, { displayName: "FICTIF, Élodie B" }),
      [1, 1],
      async () => ({ divers: [elodie] }),
    );

    await step(
      "publish",
      async () => route(`/admin/api/meets/${sha}/publish`, { published: true }),
      [1, 0],
    );
    await step(
      "edit",
      async () =>
        route(`/admin/api/meets/${sha}/edit`, {
          name: "  Rencontre Démo 2026  ",
          venue: "Piscine Exemple",
          city: "Ville-Exemple",
          startDate: "2026-03-07",
          endDate: "2026-03-08",
          level: "provincial",
        }),
      [1, 0],
    );
    await step("hide", async () => route(`/admin/api/divers/${elodie}/hide`, {}), [1, 0]);
    await step("unhide", async () => route(`/admin/api/divers/${elodie}/unhide`, {}), [1, 0]);
    await step(
      "club rename",
      async () => route(`/admin/api/clubs/${clubX}/rename`, { name: "Club Fictif X" }),
      [1, 0],
    );
  });

  const ownerHeaders = async () => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "owner@example.com" }),
    "content-type": "application/json",
    origin: worker.url.origin,
  });

  const ingestFixture = async (sha: string) => {
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "bytes");
    const res = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: `https://diving.ca/${sha.slice(0, 8)}.pdf`,
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet: parseIssBooklet(fixtureText),
      }),
    });
    expect(res.status).toBe(201);
  };

  const aliasRow = async (normalized: string) => {
    const row = await worker.db
      .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = ?")
      .bind(normalized)
      .first<{ id: string; diver_id: string }>();
    if (row === null) throw new Error(`no alias ${normalized}`);
    return row;
  };

  test("owner edits a meet; the admin list and the meet page show the edit", async () => {
    const sha = "d1".repeat(32);
    await ingestFixture(sha);
    const headers = await ownerHeaders();
    const read = { "cf-access-jwt-assertion": headers["cf-access-jwt-assertion"] };
    const edit = (body: unknown, slug = sha) =>
      worker.fetch(`/admin/api/meets/${slug}/edit`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    const listed = async () =>
      (
        (await (await worker.fetch("/admin/api/meets", { headers: read })).json()) as {
          meets: Array<Record<string, unknown>>;
        }
      ).meets[0];
    const valid = {
      name: "  Rencontre Démo 2026  ",
      venue: "Piscine Exemple",
      city: "Ville-Exemple",
      startDate: "2026-03-07",
      endDate: "2026-03-08",
      level: "provincial",
    };

    for (const bad of [
      [],
      { ...valid, name: "   " },
      { ...valid, venue: 5 },
      { ...valid, level: "county" },
      { ...valid, startDate: "2026-02-30", endDate: "2026-03-01" },
      { ...valid, startDate: "2026-03-09" },
      { ...valid, endDate: "" },
    ]) {
      expect((await edit(bad)).status).toBe(400);
    }
    expect((await edit(valid, "0".repeat(64))).status).toBe(404);
    expect(await listed()).toMatchObject({ edited: false, city: null, level: null });

    const cleared = await edit({
      name: "Rencontre Démo 2026",
      venue: "",
      city: "",
      startDate: "",
      endDate: "",
      level: "",
    });
    expect(cleared.status).toBe(200);
    expect(await listed()).toMatchObject({
      slug: sha,
      name: "Rencontre Démo 2026",
      venue: null,
      city: null,
      startDate: null,
      endDate: null,
      level: null,
      edited: true,
    });

    const saved = await edit(valid);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ status: "edited", slug: sha });
    expect(await listed()).toMatchObject({
      slug: sha,
      name: "Rencontre Démo 2026",
      venue: "Piscine Exemple",
      city: "Ville-Exemple",
      startDate: "2026-03-07",
      endDate: "2026-03-08",
      level: "provincial",
      edited: true,
    });

    const publish = await worker.fetch(`/admin/api/meets/${sha}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify({ published: true }),
    });
    expect(publish.status).toBe(200);
    const page = await worker.fetch(`/meets/${sha}`, {
      headers: {
        "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
      },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Rencontre Démo 2026");
    expect(html).toContain("Piscine Exemple, Ville-Exemple");
  });

  test("owner renames a diver and a club", async () => {
    await ingestFixture("d2".repeat(32));
    const headers = await ownerHeaders();
    const read = { "cf-access-jwt-assertion": headers["cf-access-jwt-assertion"] };
    const post = (path: string, body: unknown) =>
      worker.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    const zoe = await aliasRow("CALQUE, ZOE");
    const club = await worker.db
      .prepare("SELECT id FROM club WHERE code = 'CLUBX'")
      .first<{ id: string }>();
    if (club === null) throw new Error("no CLUBX");

    for (const bad of [
      {},
      { displayName: "  " },
      { displayName: 7 },
      { displayName: "x".repeat(121) },
    ]) {
      expect((await post(`/admin/api/divers/${zoe.diver_id}/rename`, bad)).status).toBe(400);
    }
    expect(
      (await post("/admin/api/divers/no-such-diver/rename", { displayName: "DÉMO, Zoé" })).status,
    ).toBe(404);
    const renamed = await post(`/admin/api/divers/${zoe.diver_id}/rename`, {
      displayName: "  DÉMO, Zoé  ",
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({
      status: "renamed",
      id: zoe.diver_id,
      displayName: "DÉMO, Zoé",
    });
    const search = await worker.fetch(`/admin/api/divers?q=${zoe.diver_id}`, { headers: read });
    expect(
      ((await search.json()) as { divers: Array<{ displayName: string }> }).divers[0]?.displayName,
    ).toBe("DÉMO, Zoé");

    for (const bad of [{}, { name: "" }, { name: "x".repeat(121) }]) {
      expect((await post(`/admin/api/clubs/${club.id}/rename`, bad)).status).toBe(400);
    }
    expect((await post("/admin/api/clubs/no-such-club/rename", { name: "Club Démo" })).status).toBe(
      404,
    );
    const clubRes = await post(`/admin/api/clubs/${club.id}/rename`, { name: "Club Démo" });
    expect(clubRes.status).toBe(200);
    expect(await clubRes.json()).toEqual({ status: "renamed", id: club.id, name: "Club Démo" });
    const state = (await (await worker.fetch("/admin/api/state", { headers: read })).json()) as {
      clubs: Array<{ id: string; code: string; name: string }>;
    };
    expect(state.clubs.find((c) => c.id === club.id)).toMatchObject({
      code: "CLUBX",
      name: "Club Démo",
    });
  });

  test("owner unhides a hidden diver", async () => {
    await ingestFixture("d3".repeat(32));
    const headers = await ownerHeaders();
    const read = { "cf-access-jwt-assertion": headers["cf-access-jwt-assertion"] };
    const post = (path: string) => worker.fetch(path, { method: "POST", headers, body: "{}" });
    const zo = await aliasRow("CALQUE, ZO");

    expect((await post(`/admin/api/divers/${zo.diver_id}/hide`)).status).toBe(200);
    expect((await post("/admin/api/divers/no-such-diver/unhide")).status).toBe(404);
    const res = await post(`/admin/api/divers/${zo.diver_id}/unhide`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "visible", id: zo.diver_id });
    const search = await worker.fetch(`/admin/api/divers?q=${zo.diver_id}`, { headers: read });
    expect(
      ((await search.json()) as { divers: Array<{ hidden: boolean }> }).divers[0]?.hidden,
    ).toBe(false);
  });

  test("a diver merge can be undone while no later merge involves its divers", async () => {
    await ingestFixture("d4".repeat(32));
    const headers = await ownerHeaders();
    const read = { "cf-access-jwt-assertion": headers["cf-access-jwt-assertion"] };
    const post = (path: string, body: unknown) =>
      worker.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    const zoe = await aliasRow("CALQUE, ZOE");
    const zo = await aliasRow("CALQUE, ZO");
    const elodi = await aliasRow("FICTIF, ELODI");
    // A hidden discarded diver: the merge hides the kept one, and the undo must restore both flags.
    expect((await post(`/admin/api/divers/${zo.diver_id}/hide`, {})).status).toBe(200);

    const candidate = async (a: { id: string }, b: { id: string }) => {
      const [aliasA, aliasB] = [a.id, b.id].sort();
      const id = crypto.randomUUID();
      await worker.db
        .prepare(
          "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, 0.9, 'open')",
        )
        .bind(id, aliasA, aliasB)
        .run();
      return id;
    };
    const zoeZo = await candidate(zoe, zo);
    const zoeElodi = await candidate(zoe, elodi);

    const snapshot = async () => {
      const all = async (query: string) => (await worker.db.prepare(query).all()).results;
      return JSON.stringify({
        divers: await all("SELECT id, display_name, sex, hidden FROM diver ORDER BY id"),
        aliases: await all("SELECT id, diver_id FROM diver_alias ORDER BY id"),
        links: await all(
          "SELECT entry_id, position, diver_id, alias_id FROM entry_diver ORDER BY entry_id, position",
        ),
        redirects: await all("SELECT discarded_id, kept_id FROM diver_merge ORDER BY discarded_id"),
        candidates: await all("SELECT id, status, resolution_key FROM merge_candidate ORDER BY id"),
      });
    };
    const merges = async () =>
      (
        (await (await worker.fetch("/admin/api/state", { headers: read })).json()) as {
          merges: Array<{
            id: number;
            mergedAt: string;
            keptId: string;
            keptName: string | null;
            discardedName: string;
          }>;
        }
      ).merges;
    const before = await snapshot();

    // Zo into Zoé, then Zoé into Elodi
    expect(
      (await post(`/admin/api/candidates/${zoeZo}/merge`, { keepDiverId: zoe.diver_id })).status,
    ).toBe(200);
    expect(
      (await post(`/admin/api/candidates/${zoeElodi}/merge`, { keepDiverId: elodi.diver_id }))
        .status,
    ).toBe(200);
    const listed = await merges();
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({
      keptId: elodi.diver_id,
      keptName: "FICTIF, Elodi",
      discardedName: "CALQUE, Zoé",
    });
    // Zoé is merged away since, so the later merge's record still names her
    expect(listed[1]).toMatchObject({
      keptId: zoe.diver_id,
      keptName: "CALQUE, Zoé",
      discardedName: "CALQUE, Zo",
    });
    expect(listed[0].id).toBeGreaterThan(listed[1].id);

    // The older merge waits for the newer one
    const refused = await post(`/admin/api/merges/${listed[1].id}/undo`, {});
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "undo_later_merge" });
    expect((await post("/admin/api/merges/999999/undo", {})).status).toBe(404);

    // Newest first, then the older one: every row is as it was before the merges
    const undoNewest = await post(`/admin/api/merges/${listed[0].id}/undo`, {});
    expect(undoNewest.status).toBe(200);
    expect(await undoNewest.json()).toEqual({
      status: "undone",
      id: listed[0].id,
      keptId: elodi.diver_id,
      restoredId: zoe.diver_id,
    });
    expect((await post(`/admin/api/merges/${listed[1].id}/undo`, {})).status).toBe(200);
    expect(await snapshot()).toBe(before);
    expect(await merges()).toEqual([]);
    expect((await post(`/admin/api/merges/${listed[1].id}/undo`, {})).status).toBe(404);
  });

  test("owner merges one diver into another by hand, and the merge can be undone", async () => {
    await ingestFixture("e5".repeat(32));
    const headers = await ownerHeaders();
    const read = { "cf-access-jwt-assertion": headers["cf-access-jwt-assertion"] };
    const post = (path: string, body: unknown) =>
      worker.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    const zoe = await aliasRow("CALQUE, ZOE");
    const zo = await aliasRow("CALQUE, ZO");
    const elodie = await aliasRow("FICTIF, ELODIE");
    const [aliasA, aliasB] = [zoe.id, zo.id].sort();
    const candidateId = crypto.randomUUID();
    await worker.db
      .prepare(
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, 0.9, 'open')",
      )
      .bind(candidateId, aliasA, aliasB)
      .run();

    expect(
      (await post(`/admin/api/divers/${zo.diver_id}/merge`, { keepDiverId: zo.diver_id })).status,
    ).toBe(400);
    expect((await post(`/admin/api/divers/${zo.diver_id}/merge`, {})).status).toBe(400);
    const shared = await post(`/admin/api/divers/${zoe.diver_id}/merge`, {
      keepDiverId: elodie.diver_id,
    });
    expect(shared.status).toBe(409);
    expect(await shared.json()).toMatchObject({ code: "divers_share_entry" });

    const merged = await post(`/admin/api/divers/${zo.diver_id}/merge`, {
      keepDiverId: zoe.diver_id,
    });
    expect(merged.status).toBe(200);
    expect(await merged.json()).toEqual({
      status: "merged",
      keptId: zoe.diver_id,
      discardedId: zo.diver_id,
    });
    const one = async (query: string, ...binds: string[]) =>
      worker.db
        .prepare(query)
        .bind(...binds)
        .first<Record<string, unknown>>();
    expect(await one("SELECT id FROM diver WHERE id = ?", zo.diver_id)).toBeNull();
    expect((await aliasRow("CALQUE, ZO")).diver_id).toBe(zoe.diver_id);
    expect(
      await one("SELECT kept_id FROM diver_merge WHERE discarded_id = ?", zo.diver_id),
    ).toEqual({ kept_id: zoe.diver_id });
    const undoRows = (await worker.db.prepare("SELECT * FROM diver_merge_undo").all())
      .results as Array<{
      id: number;
      candidate_id: string | null;
      resolution_key: string;
    }>;
    expect(undoRows).toHaveLength(1);
    expect(undoRows[0].candidate_id).toBeNull();
    expect(
      await one("SELECT status, resolution_key FROM merge_candidate WHERE id = ?", candidateId),
    ).toEqual({ status: "merged", resolution_key: undoRows[0].resolution_key });

    const again = await post(`/admin/api/divers/${zo.diver_id}/merge`, {
      keepDiverId: zoe.diver_id,
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "changed" });

    const state = (await (await worker.fetch("/admin/api/state", { headers: read })).json()) as {
      merges: Array<{ id: number; keptId: string; discardedName: string }>;
    };
    expect(state.merges[0]).toMatchObject({
      id: undoRows[0].id,
      discardedName: "CALQUE, Zo",
      keptId: zoe.diver_id,
    });

    const undone = await post(`/admin/api/merges/${undoRows[0].id}/undo`, {});
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ status: "undone" });
    expect(await one("SELECT id FROM diver WHERE id = ?", zo.diver_id)).not.toBeNull();
    expect((await aliasRow("CALQUE, ZO")).diver_id).toBe(zo.diver_id);
    expect(
      await one("SELECT status, resolution_key FROM merge_candidate WHERE id = ?", candidateId),
    ).toEqual({ status: "open", resolution_key: null });
  });

  test("concurrent hand merges of two divers into each other answer one 200 and one 409", async () => {
    await ingestFixture("f6".repeat(32));
    const headers = await ownerHeaders();
    const post = (path: string, body: unknown) =>
      worker.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    const elodie = await aliasRow("FICTIF, ELODIE");
    const elodi = await aliasRow("FICTIF, ELODI");
    const count = async () =>
      (await worker.db.prepare("SELECT count(*) AS n FROM diver").first<{ n: number }>())?.n ?? 0;
    const diversBefore = await count();

    const [first, second] = await Promise.all([
      post(`/admin/api/divers/${elodie.diver_id}/merge`, { keepDiverId: elodi.diver_id }),
      post(`/admin/api/divers/${elodi.diver_id}/merge`, { keepDiverId: elodie.diver_id }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const refused = first.status === 409 ? first : second;
    expect(await refused.json()).toMatchObject({ code: "changed" });
    expect(
      (await worker.db.prepare("SELECT count(*) AS n FROM diver_merge_undo").first<{ n: number }>())
        ?.n,
    ).toBe(1);
    expect(await count()).toBe(diversBefore - 1);
  });

  test("a merge of a club holding one label in two provinces can be undone", async () => {
    await ingestFixture("c4".repeat(32));
    const headers = await ownerHeaders();
    const post = (path: string, body: unknown) =>
      worker.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    await worker.db.batch([
      worker.db.prepare(
        "INSERT INTO club (id, code, name) VALUES ('club-fictif-z', 'CLUBZ', 'Club Fictif Z')",
      ),
      worker.db.prepare(
        "INSERT INTO club_alias (club_id, raw_code, normalized, province) VALUES ('club-fictif-z', 'CLUBZ', 'CLUBZ', 'QC'), ('club-fictif-z', 'CLUBZ (ON)', 'CLUBZ', 'ON')",
      ),
    ]);
    const aliases = async () =>
      (
        await worker.db
          .prepare(
            "SELECT club_id, raw_code, province FROM club_alias WHERE normalized = 'CLUBZ' ORDER BY province",
          )
          .all()
      ).results;
    const before = await aliases();
    const clubX = await worker.db
      .prepare("SELECT id FROM club WHERE code = 'CLUBX'")
      .first<{ id: string }>();
    const merged = await post("/admin/api/clubs/merge", {
      fromClubId: "club-fictif-z",
      toClubId: clubX?.id,
    });
    expect(merged.status).toBe(200);
    const record = await worker.db
      .prepare("SELECT id FROM club_merge_undo")
      .first<{ id: number }>();
    const undone = await post(`/admin/api/club-merges/${record?.id}/undo`, {});
    expect(undone.status).toBe(200);
    expect(await aliases()).toEqual(before);
  });

  test("a club merge is recorded and undone: every club, code and result row is as before", async () => {
    await ingestFixture("c4".repeat(32));
    const headers = await ownerHeaders();
    const read = { "cf-access-jwt-assertion": headers["cf-access-jwt-assertion"] };
    const post = (path: string, body: unknown) =>
      worker.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    await worker.db
      .prepare(
        "INSERT INTO club (id, code, name) VALUES ('club-fictif-z', 'CLUBZ', 'Club Fictif Z')",
      )
      .run();
    await worker.db
      .prepare(
        "INSERT INTO club_alias (club_id, raw_code, normalized) VALUES ('club-fictif-z', 'CLUBZ', 'CLUBZ')",
      )
      .run();
    const snapshot = async () =>
      JSON.stringify({
        clubs: (await worker.db.prepare("SELECT id, code, name FROM club ORDER BY id").all())
          .results,
        aliases: (
          await worker.db
            .prepare("SELECT club_id, raw_code, normalized FROM club_alias ORDER BY normalized")
            .all()
        ).results,
        entries: (await worker.db.prepare("SELECT id, club_id FROM entry ORDER BY id").all())
          .results,
      });
    const budget = async () =>
      JSON.stringify(
        (
          await worker.db
            .prepare("SELECT utc_date, rows_written FROM ingest_write_budget ORDER BY utc_date")
            .all()
        ).results,
      );
    type ClubMergeListItem = {
      id: number;
      mergedAt: string;
      fromCode: string;
      fromName: string;
      toClubId: string;
      toCode: string;
      toName: string;
      entries: number;
    };
    const clubMerges = async (): Promise<ClubMergeListItem[]> => {
      const state = (await (await worker.fetch("/admin/api/state", { headers: read })).json()) as {
        clubMerges: ClubMergeListItem[];
      };
      return state.clubMerges;
    };
    const clubIdOf = async (code: string) =>
      (
        await worker.db
          .prepare("SELECT id FROM club WHERE code = ?")
          .bind(code)
          .first<{ id: string }>()
      )?.id;
    const clubX = await clubIdOf("CLUBX");
    const esp = await clubIdOf("ESPCLUBX");
    const espEntries = (
      await worker.db
        .prepare("SELECT id FROM entry WHERE club_id = ? ORDER BY id")
        .bind(esp ?? "")
        .all<{ id: string }>()
    ).results.map((r) => r.id);
    expect(espEntries).toHaveLength(1);
    const before = await snapshot();
    const budgetBefore = await budget();

    const merged = await post("/admin/api/clubs/merge", { fromClubId: esp, toClubId: clubX });
    expect(merged.status).toBe(200);
    const recordRow = await worker.db
      .prepare("SELECT * FROM club_merge_undo")
      .first<Record<string, unknown>>();
    expect(recordRow).toMatchObject({
      merged_by: "owner@example.com",
      from_club_id: esp,
      from_code: "ESPCLUBX",
      from_name: "ESPCLUBX",
      to_club_id: clubX,
      to_code: "CLUBX",
      to_name: "CLUBX",
    });
    expect(JSON.parse(recordRow?.alias_keys as string)).toEqual(["ESPCLUBX"]);
    expect((JSON.parse(recordRow?.entry_ids as string) as string[]).sort()).toEqual(espEntries);
    expect(Number.isNaN(Date.parse(recordRow?.merged_at as string))).toBe(false);

    const mergedZ = await post("/admin/api/clubs/merge", {
      fromClubId: "club-fictif-z",
      toClubId: clubX,
    });
    expect(mergedZ.status).toBe(200);
    const listed = await clubMerges();
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({
      fromCode: "CLUBZ",
      fromName: "Club Fictif Z",
      toClubId: clubX,
      toCode: "CLUBX",
      toName: "CLUBX",
      entries: 0,
    });
    expect(listed[1]).toMatchObject({
      fromCode: "ESPCLUBX",
      fromName: "ESPCLUBX",
      toClubId: clubX,
      entries: 1,
    });
    expect(listed[0].id).toBeGreaterThan(listed[1].id);

    const blockedRes = await post(`/admin/api/club-merges/${listed[1].id}/undo`, {});
    expect(blockedRes.status).toBe(409);
    const blockedBody = (await blockedRes.json()) as { code: string };
    expect(blockedBody).toMatchObject({ code: "club_undo_later_merge" });
    expect((await post("/admin/api/club-merges/999999/undo", {})).status).toBe(404);

    const undoZ = await post(`/admin/api/club-merges/${listed[0].id}/undo`, {});
    expect(undoZ.status).toBe(200);
    expect(await undoZ.json()).toEqual({
      status: "undone",
      id: listed[0].id,
      fromClubId: "club-fictif-z",
      toClubId: clubX,
    });
    const undoEsp = await post(`/admin/api/club-merges/${listed[1].id}/undo`, {});
    expect(undoEsp.status).toBe(200);

    const after = await snapshot();
    expect(after).toBe(before);
    expect(await clubMerges()).toEqual([]);
    expect((await post(`/admin/api/club-merges/${listed[1].id}/undo`, {})).status).toBe(404);
    const budgetAfter = await budget();
    expect(budgetAfter).toBe(budgetBefore);
    console.log(
      `CHECK A1 rows-as-before=${after === before} later-merge=${blockedBody.code} budget-unchanged=${budgetAfter === budgetBefore}`,
    );
  });

  test("the Clubs page lists the last 20 club merges, newest first", async () => {
    await ingestFixture("c5".repeat(32));
    const headers = await ownerHeaders();
    const read = { "cf-access-jwt-assertion": headers["cf-access-jwt-assertion"] };
    const post = (path: string, body: unknown) =>
      worker.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    for (let n = 0; n <= 21; n++) {
      const code = `CF${String(n).padStart(2, "0")}`;
      await worker.db
        .prepare("INSERT INTO club (id, code, name) VALUES (?, ?, ?)")
        .bind(`club-fictif-${String(n).padStart(2, "0")}`, code, `Club Fictif ${n}`)
        .run();
      await worker.db
        .prepare("INSERT INTO club_alias (club_id, raw_code, normalized) VALUES (?, ?, ?)")
        .bind(`club-fictif-${String(n).padStart(2, "0")}`, code, code)
        .run();
    }
    for (let n = 1; n <= 21; n++) {
      const res = await post("/admin/api/clubs/merge", {
        fromClubId: `club-fictif-${String(n).padStart(2, "0")}`,
        toClubId: "club-fictif-00",
      });
      expect(res.status).toBe(200);
    }
    const state = (await (await worker.fetch("/admin/api/state", { headers: read })).json()) as {
      clubMerges: Array<{ fromCode: string; toCode: string }>;
    };
    const expected: string[] = [];
    for (let n = 21; n >= 2; n--) expected.push(`CF${String(n).padStart(2, "0")}`);
    expect(state.clubMerges.map((m) => m.fromCode)).toEqual(expected);
    expect(state.clubMerges.every((m) => m.toCode === "CF00")).toBe(true);

    const pageRes = await worker.fetch("/admin/clubs", { headers: read });
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain('id="club-merges-list"');
    expect(html).toContain('id="club-undo-dialog"');
    expect(html).toContain(ADMIN_TEXT.fr.clubMergesTitle);
  });

  test("migration 0017 adds an empty club_merge_undo table and keeps every club row", async () => {
    const old = await createTestWorker({
      ingestToken: "m17-token",
      migrationsThrough: "0016_ingest_write_budget.sql",
    });
    try {
      await old.db
        .prepare(
          "INSERT INTO club (id, code, name) VALUES ('club-fictif-a', 'CFA', 'Club Fictif A')",
        )
        .run();
      await old.db
        .prepare(
          "INSERT INTO club_alias (club_id, raw_code, normalized) VALUES ('club-fictif-a', 'CFA', 'CFA')",
        )
        .run();
      const clubsBefore = JSON.stringify(
        (await old.db.prepare("SELECT * FROM club ORDER BY id").all()).results,
      );
      const aliasesBefore = JSON.stringify(
        (await old.db.prepare("SELECT * FROM club_alias ORDER BY normalized").all()).results,
      );
      await applyMigration(old.db, "0017_club_merge_undo.sql");
      const count =
        (await old.db.prepare("SELECT count(*) AS c FROM club_merge_undo").first<{ c: number }>())
          ?.c ?? -1;
      expect(count).toBe(0);
      expect(
        JSON.stringify((await old.db.prepare("SELECT * FROM club ORDER BY id").all()).results),
      ).toBe(clubsBefore);
      expect(
        JSON.stringify(
          (await old.db.prepare("SELECT * FROM club_alias ORDER BY normalized").all()).results,
        ),
      ).toBe(aliasesBefore);
      await expect(
        old.db
          .prepare(
            `INSERT INTO club_merge_undo (merged_at, merged_by, from_club_id, from_code, from_name,
             to_club_id, to_code, to_name, alias_keys, entry_ids)
             VALUES ('2026-12-10T00:00:00.000Z', 'owner@example.com', 'club-fictif-a', 'CFA',
             'Club Fictif A', 'club-fictif-b', 'CFB', 'Club Fictif B', '["CFA"]', 'not json')`,
          )
          .run(),
      ).rejects.toThrow();
    } finally {
      await old.dispose();
    }
  });

  test("the edit routes accept only the owner's same-origin JSON POST", async () => {
    const owner = await jwtIssuer.signToken({ email: "owner@example.com" });
    const viewer = await jwtIssuer.signToken({ email: "viewer@example.com" });
    const json = { "content-type": "application/json", origin: worker.url.origin };
    for (const path of [
      `/admin/api/meets/${"a".repeat(64)}/edit`,
      "/admin/api/divers/some-diver/rename",
      "/admin/api/divers/some-diver/unhide",
      "/admin/api/clubs/some-club/rename",
      "/admin/api/merges/1/undo",
      "/admin/api/club-merges/1/undo",
    ]) {
      const get = await worker.fetch(path, { headers: { "cf-access-jwt-assertion": owner } });
      expect(get.status).toBe(405);
      expect(get.headers.get("allow")).toBe("POST");
      const text = await worker.fetch(path, {
        method: "POST",
        headers: {
          "cf-access-jwt-assertion": owner,
          "content-type": "text/plain",
          origin: worker.url.origin,
        },
        body: "{}",
      });
      expect(text.status).toBe(415);
      expect((await worker.fetch(path, { method: "POST", headers: json, body: "{}" })).status).toBe(
        401,
      );
      const asViewer = await worker.fetch(path, {
        method: "POST",
        headers: { ...json, "cf-access-jwt-assertion": viewer },
        body: "{}",
      });
      expect(asViewer.status).toBe(403);
    }
  });
});

describe("Worker results pages behind Cloudflare Access", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("r1-test-aud");
    worker = await createTestWorker({
      ingestToken: "r1-ingest-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const ingest = async (text: string, sha: string) => ingestBooklet(parseIssBooklet(text), sha);

  const ingestBooklet = async (booklet: ParsedBooklet, sha: string) => {
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "synthetic pdf bytes");
    const res = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer r1-ingest-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: `https://www.plongeon.qc.ca/s/${sha.slice(0, 8)}.pdf`,
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(res.status).toBe(201);
  };

  const publish = async (sha: string, published: boolean) => {
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const res = await worker.fetch(`/admin/api/meets/${sha}/publish`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": ownerToken,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({ published }),
    });
    expect(res.status).toBe(200);
  };

  const viewerHeaders = async (extra: Record<string, string> = {}) => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
    ...extra,
  });

  test("pages need an Access token for this application", async () => {
    expect((await worker.fetch("/meets")).status).toBe(401);

    const wrongAudToken = await jwtIssuer.signToken({
      aud: "wrong-aud",
      email: "viewer@example.com",
    });
    expect(
      (
        await worker.fetch("/meets", {
          headers: { "cf-access-jwt-assertion": wrongAudToken },
        })
      ).status,
    ).toBe(401);

    const headers = await viewerHeaders();
    const meetsRes = await worker.fetch("/meets", { headers });
    expect(meetsRes.status).toBe(200);
    expect(meetsRes.headers.get("x-robots-tag")).toBe("noindex");
    expect(meetsRes.headers.get("content-security-policy")).toContain("default-src 'none'");

    const rootRes = await worker.fetch("/", { headers, redirect: "manual" });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get("location")).toBe("/meets");

    const cssRes = await worker.fetch("/app.css", { headers });
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toContain("css");

    const healthRes = await worker.fetch("/api/health");
    expect(healthRes.status).toBe(200);
  });

  test("only published meets and visible divers appear", async () => {
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    await ingest(meetFixtureText, shaA);
    await ingest(fixtureText, shaB);

    const headers = await viewerHeaders();
    const unpubMeetsHtml = await (await worker.fetch("/meets", { headers })).text();
    expect(unpubMeetsHtml).not.toContain("Rencontre Exemple 2026");
    expect(unpubMeetsHtml).not.toContain("Rencontre Test 2026");

    await publish(shaA, true);

    const pubMeetsHtml = await (await worker.fetch("/meets", { headers })).text();
    expect(pubMeetsHtml).toContain("Rencontre Exemple 2026");
    expect(pubMeetsHtml).not.toContain("Rencontre Test 2026");
    expect((await worker.fetch(`/meets/${shaA}`, { headers })).status).toBe(200);
    expect((await worker.fetch(`/meets/${shaB}`, { headers })).status).toBe(404);

    const calqueSearchHtml = await (await worker.fetch("/athletes?q=calque", { headers })).text();
    expect(calqueSearchHtml).not.toContain("CALQUE");
    const calque = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'CALQUE, ZOE'")
      .first<{ diver_id: string }>();
    expect(calque).not.toBeNull();
    expect((await worker.fetch(`/athletes/${calque?.diver_id}`, { headers })).status).toBe(404);

    const alice = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'EXEMPLE, ALICE'")
      .first<{ diver_id: string }>();
    expect(alice).not.toBeNull();
    const aliceId = alice?.diver_id ?? "";

    const aliceSearchHtml = await (await worker.fetch("/athletes?q=exemple", { headers })).text();
    expect(aliceSearchHtml).toContain(`/athletes/${aliceId}`);

    const aliceRes = await worker.fetch(`/athletes/${aliceId}`, { headers });
    expect(aliceRes.status).toBe(200);
    expect(await aliceRes.text()).toContain("Rencontre Exemple 2026");
    const aliceFr = await (await worker.fetch(`/athletes/${aliceId}?lang=fr`, { headers })).text();
    expect(aliceFr).toContain('<span class="athlete-clubs">Club(s)\u00A0: <a href="/clubs/');
    const aliceEn = await (await worker.fetch(`/athletes/${aliceId}?lang=en`, { headers })).text();
    expect(aliceEn).toContain('<span class="athlete-clubs">Club(s): <a href="/clubs/');

    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const hideRes = await worker.fetch(`/admin/api/divers/${aliceId}/hide`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": ownerToken,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({}),
    });
    expect(hideRes.status).toBe(200);

    expect((await worker.fetch(`/athletes/${aliceId}`, { headers })).status).toBe(404);

    const eventRes = await worker.fetch(`/meets/${shaA}/0`, { headers });
    expect(eventRes.status).toBe(200);
    expect(await eventRes.text()).not.toContain("EXEMPLE");

    const aliceSearchAfterHide = await (
      await worker.fetch("/athletes?q=exemple", { headers })
    ).text();
    expect(aliceSearchAfterHide).not.toContain(`/athletes/${aliceId}`);
  });

  test("visitors, team events and handstand events reach the results pages", async () => {
    const shaV = "7".repeat(64);
    const shaT = "8".repeat(64);
    const shaH = "9".repeat(64);
    await ingest(fixture("visitor"), shaV);
    await ingest(fixture("team"), shaT);
    await ingest(fixture("handstand"), shaH);
    for (const sha of [shaV, shaT, shaH]) await publish(sha, true);
    const headers = await viewerHeaders();

    // A visitor keeps the printed rank with a V tag, in printed order, and takes no medal.
    expect(
      await worker.db
        .prepare("SELECT status, rank FROM entry WHERE event_id = ? ORDER BY source_ordinal")
        .bind(`${shaV}:event:0`)
        .all(),
    ).toMatchObject({
      results: [
        { status: "visitor", rank: 1 },
        { status: "ranked", rank: 1 },
        { status: "ranked", rank: 2 },
        { status: "visitor", rank: 3 },
        { status: "ranked", rank: 3 },
      ],
    });
    const visitorHtml = await (await worker.fetch(`/meets/${shaV}/0`, { headers })).text();
    const tag = '<abbr class="tag-visitor" title="Visiteur">V</abbr>';
    expect(visitorHtml).toContain(`1 ${tag}`);
    expect(visitorHtml).toContain(`3 ${tag}`);
    const order = ["VISITEUR", "EXEMPLE", "FICTIF", "INVITÉE", "MODÈLE"].map((name) =>
      visitorHtml.indexOf(name),
    );
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]))).toBe(true);
    const visitorEntryHtml = await (await worker.fetch(`/meets/${shaV}/0/0`, { headers })).text();
    expect(visitorEntryHtml).toContain(`Rang final\u00A0: 1 ${tag}`);

    // A team stores its four members, who did each dive, and no club named after the team.
    const links = await worker.db
      .prepare("SELECT position, raw_name FROM entry_diver WHERE entry_id = ? ORDER BY position")
      .bind(`${shaT}:event:0:entry:0`)
      .all<{ position: number; raw_name: string }>();
    expect(links.results.map((r) => [r.position, r.raw_name])).toEqual([
      [0, "ALPHA, Ana"],
      [1, "BRAVO, Ben"],
      [2, "CHARLIE, Cléo"],
      [3, "LONGUENOM-DOUBLEBARIL, MAXIMILIE"],
    ]);
    const who = await worker.db
      .prepare("SELECT diver_positions, rank_after FROM dive WHERE entry_id = ? ORDER BY round_no")
      .bind(`${shaT}:event:0:entry:0`)
      .all<{ diver_positions: string; rank_after: number | null }>();
    expect(who.results.map((r) => [r.diver_positions, r.rank_after])).toEqual([
      ["[0]", null],
      ["[1]", null],
      ["[0,2]", null],
      ["[3]", null],
      ["[1]", null],
      ["[2,1]", null],
    ]);
    expect(
      await worker.db.prepare("SELECT count(*) AS c FROM club WHERE code LIKE 'CLUBX - %'").first(),
    ).toEqual({ c: 0 });

    const teamEventHtml = await (await worker.fetch(`/meets/${shaT}/0`, { headers })).text();
    expect(teamEventHtml).toContain("<h1>Équipe mixte</h1>");
    expect(teamEventHtml).toContain('<span class="team-name">CLUBX - CLUBY</span>');
    expect(teamEventHtml).toContain('<table class="event-table" role="table" aria-colcount="3">');
    expect(teamEventHtml).toContain(
      '<th class="col-athlete" role="columnheader" aria-colindex="2">Équipe</th>',
    );
    expect(teamEventHtml).not.toContain('class="col-club"');

    const teamEntryHtml = await (await worker.fetch(`/meets/${shaT}/0/0`, { headers })).text();
    expect(teamEntryHtml).toContain("<h1>CLUBX - CLUBY</h1>");
    expect(teamEntryHtml).toContain(">Plongeur</th>");
    expect(teamEntryHtml).toContain("3 m 201B");
    expect(teamEntryHtml).toMatch(/ALPHA, Ana<\/a> \/ <a [^>]+>CHARLIE, Cléo<\/a><\/td>/);
    expect(teamEntryHtml).not.toContain("dive-col-rank");

    const alpha = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'ALPHA, ANA'")
      .first<{ diver_id: string }>();
    const alphaHtml = await (
      await worker.fetch(`/athletes/${alpha?.diver_id}`, { headers })
    ).text();
    expect(alphaHtml).toContain(
      'Équipe mixte</a> <span class="result-team">· CLUBX - CLUBY</span>',
    );
    expect(alphaHtml).not.toContain("athlete-clubs");

    // The handstand event has its own section and label.
    const handstandMeetHtml = await (await worker.fetch(`/meets/${shaH}`, { headers })).text();
    expect(handstandMeetHtml).toContain("<h2>Équilibre</h2>");
    expect(handstandMeetHtml).toContain("Garçons C Équilibre");
    const handstandEnHtml = await (
      await worker.fetch(`/meets/${shaH}/0?lang=en`, { headers })
    ).text();
    expect(handstandEnHtml).toContain("<h1>Boys C Handstand</h1>");
  });

  test("an event printed only as standings shows its ranked rows and the standings note, with no dive links", async () => {
    const sha = "d".repeat(64);
    await ingest(fixture("standings-only"), sha);
    await publish(sha, true);
    const headers = await viewerHeaders();
    const noteFr = "Le livret ne donne que le classement final de cette épreuve.";
    const noteEn = "The booklet prints only the final standings for this event.";

    // Events in booklet order: 0 is the dive-by-dive event, 1 the standings-only one.
    const rankOne = await worker.db
      .prepare("SELECT source_ordinal FROM entry WHERE event_id = ? AND rank = 1")
      .bind(`${sha}:event:1`)
      .first<{ source_ordinal: number }>();
    expect(rankOne).toEqual({ source_ordinal: 0 });

    const eventRes = await worker.fetch(`/meets/${sha}/1`, { headers });
    expect(eventRes.status).toBe(200);
    const eventHtml = await eventRes.text();
    expect(eventHtml).toContain("Garçons B");
    expect(eventHtml).toContain(noteFr);
    const bodyRows = eventHtml.split("<tbody")[1].match(/<tr[ >]/g) ?? [];
    expect(bodyRows).toHaveLength(3);
    for (const total of ["210.40", "205.00", "198.15"])
      expect(eventHtml).toContain(`>${total}</td>`);
    expect(eventHtml).not.toContain(`href="/meets/${sha}/1/`);
    const eventEn = await (await worker.fetch(`/meets/${sha}/1?lang=en`, { headers })).text();
    expect(eventEn).toContain(noteEn);

    const divesRes = await worker.fetch(`/meets/${sha}/1/0`, { headers });
    expect(divesRes.status).toBe(200);
    const divesHtml = await divesRes.text();
    expect(divesHtml).toContain(noteFr);
    expect(divesHtml).not.toContain("dives-table");

    // The dive-by-dive event has no note and links each total to its dives page.
    const byDiveHtml = await (await worker.fetch(`/meets/${sha}/0`, { headers })).text();
    expect(byDiveHtml).not.toContain(noteFr);
    expect(byDiveHtml).toContain(
      `<a href="/meets/${sha}/0/0" aria-label="Plongeons de EXEMPLE, Alice\u00A0: 94.55">94.55&nbsp;<span aria-hidden="true">›</span></a>`,
    );
    expect(byDiveHtml).toContain(
      `<a href="/meets/${sha}/0/1" aria-label="Plongeons de FICTIF, Béatrice\u00A0: 78.60">78.60&nbsp;<span aria-hidden="true">›</span></a>`,
    );

    const modele = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'MODELE, DENIS'")
      .first<{ diver_id: string }>();
    expect(modele).not.toBeNull();
    const athleteHtml = await (
      await worker.fetch(`/athletes/${modele?.diver_id}`, { headers })
    ).text();
    expect(athleteHtml).toContain("Garçons B");
    expect(athleteHtml).toContain("210.40");
  });

  test("athlete pages and the followed list link a total only when its entry has dives", async () => {
    const sha = "d".repeat(64);
    await ingest(fixture("standings-only"), sha);
    await publish(sha, true);
    const aliceId = await diverIdOf("EXEMPLE, ALICE");
    const denisId = await diverIdOf("MODELE, DENIS");

    const followedHeaders = await viewerHeaders({ cookie: `diveten-follow=${aliceId}.${denisId}` });
    const athletesHtml = await (
      await worker.fetch("/athletes", { headers: followedHeaders })
    ).text();
    const section = athletesHtml.split('class="followed"')[1]?.split("</section>")[0] ?? "";
    expect(section).toContain(
      `<a class="followed-total" href="/meets/${sha}/0/0" aria-label="Plongeons de EXEMPLE, Alice\u00A0: 94.55">94.55&nbsp;<span aria-hidden="true">›</span></a>`,
    );
    expect(section).toContain('<span class="followed-total">210.40</span>');
    expect(section).not.toContain(`href="/meets/${sha}/1/0"`);

    // Give Denis an entry with dives, so his page has one linked and one plain total.
    await worker.db
      .prepare(
        "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) SELECT ?1, 1, diver_id, id, raw_name FROM diver_alias WHERE normalized = 'MODELE, DENIS'",
      )
      .bind(`${sha}:event:0:entry:0`)
      .run();
    const linked = `<td class="num"><a href="/meets/${sha}/0/0" aria-label="Plongeons de MODÈLE, Denis\u00A0: 94.55">94.55&nbsp;<span aria-hidden="true">›</span></a></td>`;
    const plain = '<td class="num">210.40</td>';
    const headers = await viewerHeaders();

    const pageHtml = await (await worker.fetch(`/athletes/${denisId}`, { headers })).text();
    expect(pageHtml).toContain(linked);
    expect(pageHtml).toContain(plain);
    expect(pageHtml).not.toContain(`href="/meets/${sha}/1/0"`);

    const boardHtml = await (
      await worker.fetch(`/athletes/${denisId}?view=board`, { headers })
    ).text();
    expect(boardHtml.split(linked)).toHaveLength(2);
    expect(boardHtml.split(plain)).toHaveLength(2);
    expect(boardHtml).not.toContain(`href="/meets/${sha}/1/0"`);
  });

  test("a booklet with a team event printed only as standings is stored, and a count token on a standings row makes no club", async () => {
    const sha = "e".repeat(64);
    await ingest(fixture("standings-edge"), sha);
    expect(
      await worker.db.prepare("SELECT COUNT(*) AS n FROM club WHERE code LIKE 'FB%'").first(),
    ).toEqual({ n: 0 });
    const rankOne = await worker.db
      .prepare(
        `SELECT en.club_id FROM entry en JOIN event e ON e.id = en.event_id
         WHERE substr(e.id, 1, 64) = ? AND e.title = 'Filles B - Groupe 1 M Finales' AND en.rank = 1`,
      )
      .bind(sha)
      .first<{ club_id: string | null }>();
    expect(rankOne).toEqual({ club_id: null });
    expect(
      await worker.db.prepare("SELECT COUNT(*) AS n FROM club WHERE code = 'CLUBY'").first(),
    ).toEqual({ n: 1 });
  });

  test("high diving, the rip contest, repechage and mixed-club synchro pairs reach the results pages", async () => {
    const sha = "6".repeat(64);
    const dive = (
      line: number,
      roundNo: number,
      code: string,
      dd: number,
      scores: number[],
      points: number,
      runningTotal: number,
      rankAfter: number | null,
    ): BookletDive => ({
      line,
      roundNo,
      height: null,
      diverIndexes: [],
      code,
      dd,
      scores,
      penalty: 0,
      points,
      runningTotal,
      rankAfter,
      performed: true,
      check: "ok",
    });
    const synchroNine = [6.0, 6.5, 7.0, 5.5, 7.0, 7.5, 6.5, 8.0, 6.0];
    const synchroSeven = [6.0, 5.0, 7.0, 8.5, 6.5, 5.5, 7.5];
    const booklet: ParsedBooklet = {
      meet: { name: "Coupe Fictive 2026", venue: "", startDate: "2026-02-14", endDate: null },
      problems: [],
      events: [
        {
          line: 10,
          title: "Womens-Femmes Open Synchro 3 M Final",
          sex: "F",
          ageGroup: "Open",
          apparatus: "synchro_3m",
          round: "final",
          judges: 9,
          entries: [
            {
              line: 12,
              rank: 1,
              status: "ranked",
              // A pair from two clubs: no club is stored for the entry.
              divers: ["EXEMPLE, Alice", "FICTIVE, Béa"],
              group: "",
              club: "",
              total: 80.4,
              carriedTotal: 0,
              dives: [
                dive(13, 1, "401C/201B", 2.0, synchroNine, 40.2, 40.2, null),
                dive(14, 2, "305C", 2.0, synchroNine, 40.2, 80.4, null),
              ],
            },
          ],
        },
        {
          line: 20,
          title: "Mens-Hommes Open Synchro Platform Final",
          sex: "M",
          ageGroup: "Open",
          apparatus: "synchro_10m",
          round: "final",
          judges: 7,
          entries: [
            {
              line: 22,
              rank: 1,
              status: "ranked",
              divers: ["ESSAI, Éric", "MODÈLE, Marc"],
              group: "",
              club: "CLUBX",
              total: 38.4,
              carriedTotal: 0,
              dives: [dive(23, 1, "107B", 2.0, synchroSeven, 38.4, 38.4, 1)],
            },
          ],
        },
        {
          line: 30,
          title: "Girls-Filles High Diving Haut Vol",
          sex: "F",
          ageGroup: "",
          apparatus: "high_diving",
          round: null,
          judges: null,
          entries: [
            {
              line: 32,
              rank: 1,
              status: "ranked",
              divers: ["MODÈLE, Chloé"],
              group: "",
              club: "CLUBX",
              total: 51.6,
              carriedTotal: 0,
              dives: [
                {
                  ...dive(33, 1, "H100A", 2.4, [7.0, 7.5, 7.0, 8.0, 6.5, 7.0, 7.5], 51.6, 51.6, 1),
                  height: "20M",
                },
              ],
            },
          ],
        },
        {
          line: 40,
          title: "Rip Contest - Final",
          sex: "X",
          ageGroup: "",
          apparatus: "rip",
          round: "final",
          judges: 5,
          entries: [
            {
              line: 42,
              rank: 1,
              status: "ranked",
              divers: ["TEST, Dana"],
              group: "Open",
              club: "CLUBY",
              total: 38.4,
              carriedTotal: 0,
              dives: [dive(43, 1, "103B", 2.0, [6.0, 6.5, 7.0, 6.0, 6.5], 38.4, 38.4, 1)],
            },
          ],
        },
        {
          line: 50,
          title: "Mens-Hommes Open 3 M Repechage",
          sex: "M",
          ageGroup: "Open",
          apparatus: "3m",
          round: "repechage",
          judges: 7,
          entries: [
            {
              line: 52,
              rank: 1,
              status: "ranked",
              divers: ["ESSAI, Éric"],
              group: "Open",
              club: "CLUBX",
              total: 30,
              carriedTotal: 0,
              dives: [dive(53, 1, "105B", 2.0, [5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 5.0], 30, 30, 1)],
            },
          ],
        },
        {
          // A roundless individual event: its label is composed, with no round word.
          line: 60,
          title: "Boys-Garçons B 1M",
          sex: "M",
          ageGroup: "B",
          apparatus: "1m",
          round: null,
          judges: 5,
          entries: [
            {
              line: 62,
              rank: 1,
              status: "ranked",
              divers: ["ESSAI, Éric"],
              group: "B",
              club: "CLUBX",
              total: 30,
              carriedTotal: 0,
              dives: [dive(63, 1, "101B", 2.0, [5.0, 5.0, 5.0, 5.0, 5.0], 30, 30, 1)],
            },
          ],
        },
      ],
    };
    await ingestBooklet(booklet, sha);
    await publish(sha, true);
    const headers = await viewerHeaders();

    expect(
      await worker.db
        .prepare("SELECT apparatus, round FROM event WHERE meet_id = ? ORDER BY source_ordinal")
        .bind(`${sha}:meet`)
        .all(),
    ).toMatchObject({
      results: [
        { apparatus: "synchro_3m", round: "final" },
        { apparatus: "synchro_10m", round: "final" },
        { apparatus: "high_diving", round: null },
        { apparatus: "rip", round: "final" },
        { apparatus: "3m", round: "repechage" },
        { apparatus: "1m", round: null },
      ],
    });

    // The mixed-club pair stores no club and makes no club or club alias out of an empty name.
    expect(
      await worker.db
        .prepare("SELECT club_id, raw_club, group_name FROM entry WHERE id = ?")
        .bind(`${sha}:event:0:entry:0`)
        .first(),
    ).toEqual({ club_id: null, raw_club: null, group_name: "" });
    expect(
      (await worker.db.prepare("SELECT code FROM club ORDER BY code").all<{ code: string }>())
        .results,
    ).toEqual([{ code: "CLUBX" }, { code: "CLUBY" }]);
    expect(
      await worker.db.prepare("SELECT count(*) AS c FROM club_alias WHERE normalized = ''").first(),
    ).toEqual({ c: 0 });
    expect(
      await worker.db
        .prepare("SELECT code, rank_after FROM dive WHERE entry_id = ? ORDER BY round_no")
        .bind(`${sha}:event:0:entry:0`)
        .all(),
    ).toMatchObject({
      results: [
        { code: "401C/201B", rank_after: null },
        { code: "305C", rank_after: null },
      ],
    });

    // Each new kind has its own section and label, in both languages.
    const meetHtml = await (await worker.fetch(`/meets/${sha}`, { headers })).text();
    expect(meetHtml).toContain("<h2>Haut vol</h2>");
    expect(meetHtml).toContain("<h2>Concours de rip</h2>");
    expect(meetHtml).toContain("Filles Haut vol");
    expect(meetHtml).toContain("Mixte Concours de rip Finale");
    expect(meetHtml).toContain("Hommes Open 3\u00A0m Repêchage");
    expect(meetHtml).toContain(">Garçons B 1\u00A0m</a>");
    expect(meetHtml).not.toContain("Boys-Garçons B 1M");
    const meetEnHtml = await (await worker.fetch(`/meets/${sha}?lang=en`, { headers })).text();
    expect(meetEnHtml).toContain("<h2>High diving</h2>");
    expect(meetEnHtml).toContain("<h2>Rip contest</h2>");
    expect(meetEnHtml).toContain("Girls High diving");
    expect(meetEnHtml).toContain("Mixed Rip contest Final");
    expect(meetEnHtml).toContain("Men Open 3\u00A0m Repechage");
    expect(meetEnHtml).toContain(">Boys B 1\u00A0m</a>");
    expect(meetEnHtml).not.toContain("Boys-Garçons B 1M");
    const roundlessEnHtml = await (
      await worker.fetch(`/meets/${sha}/5?lang=en`, { headers })
    ).text();
    expect(roundlessEnHtml).toContain("<h1>Boys B 1\u00A0m</h1>");
    const roundlessFrHtml = await (
      await worker.fetch(`/meets/${sha}/5?lang=fr`, { headers })
    ).text();
    expect(roundlessFrHtml).toContain("<h1>Garçons B 1\u00A0m</h1>");

    // The synchro pair shows both divers and an empty club cell.
    const synchroHtml = await (await worker.fetch(`/meets/${sha}/0`, { headers })).text();
    expect(synchroHtml).toContain("<h1>Femmes Open Synchro 3\u00A0m Finale</h1>");
    expect(synchroHtml).toMatch(/EXEMPLE, Alice<\/a> \/ <a [^>]+>FICTIVE, Béa<\/a>/);
    expect(synchroHtml).toContain('<table class="event-table" role="table" aria-colcount="4">');
    expect(synchroHtml).toContain('<td class="col-club" role="cell" aria-colindex="3"></td>');

    // Synchro dive pages mark the scores the synchro panel rules drop.
    const scoreSpans = (scores: number[], dropped: number[]) =>
      scores
        .map((s, i) =>
          dropped.includes(i)
            ? `<s class="score dropped">${s.toFixed(1)}<span class="sr-only">, ne compte pas</span></s>`
            : `<span class="score">${s.toFixed(1)}</span>`,
        )
        .join(" ");
    const synchroDivesHtml = await (await worker.fetch(`/meets/${sha}/0/0`, { headers })).text();
    expect(synchroDivesHtml).toContain("401C/201B</a></td>");
    // 9 judges: execution 1-4 and synchronization 5-9 each drop their highest and lowest.
    expect(synchroDivesHtml).toContain(scoreSpans(synchroNine, [2, 3, 7, 8]));
    const synchroSevenHtml = await (await worker.fetch(`/meets/${sha}/1/0`, { headers })).text();
    // 7 judges: judges 1-2 count, judges 3-7 drop their highest and lowest.
    expect(synchroSevenHtml).toContain(scoreSpans(synchroSeven, [3, 5]));

    const highDivingHtml = await (await worker.fetch(`/meets/${sha}/2/0`, { headers })).text();
    expect(highDivingHtml).toContain("<title>MODÈLE, Chloé — Filles Haut vol");
    expect(highDivingHtml).toContain("20 m H100A</a></td>");
    expect(highDivingHtml).toContain(scoreSpans([7.0, 7.5, 7.0, 8.0, 6.5, 7.0, 7.5], [0, 3, 4, 6]));
    // The note about struck-through scores shows only on a page that strikes one.
    expect(highDivingHtml).toContain("Les notes barrées ne comptent pas.");

    const ripHtml = await (await worker.fetch(`/meets/${sha}/3?lang=en`, { headers })).text();
    expect(ripHtml).toContain("<h1>Mixed Rip contest Final</h1>");
    // A rip contest counts every score: none is marked dropped.
    const ripDivesHtml = await (await worker.fetch(`/meets/${sha}/3/0`, { headers })).text();
    expect(ripDivesHtml).toContain(scoreSpans([6.0, 6.5, 7.0, 6.0, 6.5], []));
    expect(ripDivesHtml).not.toContain("dropped-note");
    const repechageHtml = await (await worker.fetch(`/meets/${sha}/4?lang=en`, { headers })).text();
    expect(repechageHtml).toContain("<h1>Men Open 3\u00A0m Repechage</h1>");
  });

  test("language choice is kept in a cookie", async () => {
    const shaA = "a".repeat(64);
    await ingest(meetFixtureText, shaA);
    await publish(shaA, true);

    const headers = await viewerHeaders();
    const frEventRes = await worker.fetch(`/meets/${shaA}/0`, { headers });
    expect(frEventRes.status).toBe(200);
    const frHtml = await frEventRes.text();
    expect(frHtml).toContain('<html lang="fr">');
    expect(frHtml).toContain("Filles A 1\u00A0m Finale");

    const switchRes = await worker.fetch("/meets?lang=en", { headers });
    expect(switchRes.status).toBe(200);
    expect(switchRes.headers.get("set-cookie")).toContain("lang=en");
    expect(await switchRes.text()).toContain('<html lang="en">');

    const enEventRes = await worker.fetch(`/meets/${shaA}/0`, {
      headers: await viewerHeaders({ cookie: "lang=en" }),
    });
    expect(enEventRes.status).toBe(200);
    const enHtml = await enEventRes.text();
    expect(enHtml).toContain('<html lang="en">');
    expect(enHtml).toContain("Girls A 1\u00A0m Final");
  });

  test("a lang parameter from another site is ignored and sets no cookie", async () => {
    const base = { cookie: "lang=fr" };
    for (const site of ["cross-site", "same-site"]) {
      for (const path of ["/meets", "/"]) {
        const res = await worker.fetch(`${path}?lang=en`, {
          headers: await viewerHeaders({ ...base, "sec-fetch-site": site }),
          redirect: "manual",
        });
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(`${worker.url.origin}${path}`);
        expect(res.headers.has("set-cookie")).toBe(false);
      }
    }
    for (const site of ["same-origin", "none", undefined]) {
      const res = await worker.fetch("/meets?lang=en", {
        headers: await viewerHeaders({ ...base, ...(site ? { "sec-fetch-site": site } : {}) }),
        redirect: "manual",
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toContain("lang=en");
      expect(await res.text()).toContain('<html lang="en"');
    }
  });

  test("canonical athlete and club routes require Access and legacy athlete URLs redirect", async () => {
    // Unauthenticated requests are denied
    expect((await worker.fetch("/athletes", { redirect: "manual" })).status).toBe(401);
    expect((await worker.fetch("/clubs", { redirect: "manual" })).status).toBe(401);
    expect((await worker.fetch("/divers", { redirect: "manual" })).status).toBe(401);
    expect(
      (
        await worker.fetch("/divers/11111111-1111-1111-1111-111111111111", {
          redirect: "manual",
        })
      ).status,
    ).toBe(401);

    const headers = await viewerHeaders();

    // Authenticated legacy list returns 301 preserving query string
    const legacyListGet = await worker.fetch("/divers?q=maquette&lang=en", {
      headers,
      redirect: "manual",
    });
    expect(legacyListGet.status).toBe(301);
    expect(legacyListGet.headers.get("location")).toBe("/athletes?q=maquette&lang=en");

    const legacyListHead = await worker.fetch("/divers?q=maquette&lang=en", {
      method: "HEAD",
      headers,
      redirect: "manual",
    });
    expect(legacyListHead.status).toBe(301);
    expect(legacyListHead.headers.get("location")).toBe("/athletes?q=maquette&lang=en");
    expect(await legacyListHead.text()).toBe("");

    // Authenticated legacy detail returns 301 preserving UUID and query
    const sampleUuid = "12345678-1234-1234-1234-123456789abc";
    const legacyDetailGet = await worker.fetch(`/divers/${sampleUuid}?lang=fr`, {
      headers,
      redirect: "manual",
    });
    expect(legacyDetailGet.status).toBe(301);
    expect(legacyDetailGet.headers.get("location")).toBe(`/athletes/${sampleUuid}?lang=fr`);

    const legacyDetailHead = await worker.fetch(`/divers/${sampleUuid}?lang=fr`, {
      method: "HEAD",
      headers,
      redirect: "manual",
    });
    expect(legacyDetailHead.status).toBe(301);
    expect(legacyDetailHead.headers.get("location")).toBe(`/athletes/${sampleUuid}?lang=fr`);
    expect(await legacyDetailHead.text()).toBe("");

    // Canonical routes are protected and return 200
    const athletesRes = await worker.fetch("/athletes", { headers });
    expect(athletesRes.status).toBe(200);

    const clubsRes = await worker.fetch("/clubs", { headers });
    expect(clubsRes.status).toBe(200);

    // Unknown club and unknown athlete return 404
    expect(
      (await worker.fetch("/athletes/99999999-9999-9999-9999-999999999999", { headers })).status,
    ).toBe(404);
    expect(
      (await worker.fetch("/clubs/99999999-9999-9999-9999-999999999999", { headers })).status,
    ).toBe(404);
  });

  test("club counts and latest meets exclude unpublished and whole hidden entries", async () => {
    const sha1 = "1".repeat(64);
    const sha2 = "2".repeat(64);
    const sha3 = "3".repeat(64);

    const insertSource = async (id: string, sha: string) => {
      await worker.db
        .prepare(
          "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          id,
          `https://results.example.invalid/${sha}.pdf`,
          sha,
          "2026-03-01T00:00:00Z",
          "iss_booklet",
          "1.0.0",
          "ingested",
          `iss_booklet/${sha}.pdf`,
          "[]",
        )
        .run();
    };

    const insertMeet = async (
      id: string,
      slug: string,
      name: string,
      start: string | null,
      end: string | null,
      published: number,
      sourceId: string,
    ) => {
      await worker.db
        .prepare(
          "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id, slug, name, "Bassin Fictif", start, end, published, sourceId)
        .run();
    };

    await insertSource("sf-pub1", sha1);
    await insertSource("sf-pub2", sha2);
    await insertSource("sf-unpub", sha3);

    await insertMeet("m-pub1", sha1, "Meet 1", "2026-06-01", "2026-06-02", 1, "sf-pub1");
    await insertMeet("m-pub2", sha2, "Meet 2", "2026-07-01", "2026-07-02", 1, "sf-pub2");
    await insertMeet(
      "m-unpub",
      sha3,
      "Unpublished Meet",
      "2026-08-01",
      "2026-08-02",
      0,
      "sf-unpub",
    );

    const clubVisId = "11111111-0000-0000-0000-000000000001";
    const clubUnpubId = "11111111-0000-0000-0000-000000000002";
    const clubHidId = "11111111-0000-0000-0000-000000000003";

    await worker.db
      .prepare("INSERT INTO club (id, code, name) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)")
      .bind(
        clubVisId,
        "CLUBVIS",
        "Club Visible",
        clubUnpubId,
        "CLUBUNP",
        "Club Unpublished",
        clubHidId,
        "CLUBHID",
        "Club Masque",
      )
      .run();

    const dAlpha = "22222222-0000-0000-0000-000000000001";
    const dBeta = "22222222-0000-0000-0000-000000000002";
    const dHidden = "22222222-0000-0000-0000-000000000003";
    const dUnpub = "22222222-0000-0000-0000-000000000004";

    await worker.db
      .prepare(
        "INSERT INTO diver (id, display_name, sex, hidden) VALUES (?, ?, 'M', 0), (?, ?, 'M', 0), (?, ?, 'M', 1), (?, ?, 'M', 0)",
      )
      .bind(
        dAlpha,
        "ALPHA, Arthur",
        dBeta,
        "BETA, Boris",
        dHidden,
        "MASQUE, Delta",
        dUnpub,
        "UNPUB, Uma",
      )
      .run();

    await worker.db
      .prepare(
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES ('da1', ?, 'Arthur Alpha', 'ALPHA, ARTHUR'), ('da2', ?, 'Boris Beta', 'BETA, BORIS'), ('da3', ?, 'Delta Masque', 'MASQUE, DELTA'), ('da4', ?, 'Uma Unpub', 'UNPUB, UMA')",
      )
      .bind(dAlpha, dBeta, dHidden, dUnpub)
      .run();

    // Events
    await worker.db
      .prepare(
        "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES ('e1', 'm-pub1', 0, 10, '1m Final', 'M', 'Open', '1m', 'final'), ('e2', 'm-pub1', 1, 20, '3m Final', 'M', 'Open', '3m', 'final'), ('e3', 'm-pub2', 0, 10, 'Platform Final', 'M', 'Open', 'platform', 'final'), ('e4', 'm-unpub', 0, 10, '1m Final', 'M', 'Open', '1m', 'final')",
      )
      .run();

    // Entries
    // en1: dAlpha in e1 (m-pub1)
    await worker.db
      .prepare(
        "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, total, status) VALUES ('en1', 'e1', 0, 11, 'Open', ?, 300.0, 'ranked'), ('en2', 'e1', 1, 12, 'Open', ?, 280.0, 'ranked'), ('en3', 'e1', 2, 13, 'Open', ?, 250.0, 'ranked'), ('en4', 'e2', 0, 21, 'Open', ?, 310.0, 'ranked'), ('en5', 'e3', 0, 11, 'Open', ?, 320.0, 'ranked'), ('en6', 'e3', 1, 12, 'Open', ?, 290.0, 'ranked'), ('en7', 'e4', 0, 11, 'Open', ?, 200.0, 'ranked')",
      )
      .bind(clubVisId, clubVisId, clubHidId, clubVisId, clubVisId, clubVisId, clubUnpubId)
      .run();

    await worker.db
      .prepare(
        "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('en1', 0, ?, 'da1', 'Arthur Alpha'), ('en2', 0, ?, 'da2', 'Boris Beta'), ('en3', 0, ?, 'da3', 'Delta Masque'), ('en4', 0, ?, 'da1', 'Arthur Alpha'), ('en5', 0, ?, 'da1', 'Arthur Alpha'), ('en6', 0, ?, 'da2', 'Boris Beta'), ('en6', 1, ?, 'da3', 'Delta Masque'), ('en7', 0, ?, 'da4', 'Uma Unpub')",
      )
      .bind(dAlpha, dBeta, dHidden, dAlpha, dAlpha, dBeta, dHidden, dUnpub)
      .run();

    const headers = await viewerHeaders();

    // /clubs list: only clubVis appears
    const clubsHtml = await (await worker.fetch("/clubs", { headers })).text();
    expect(clubsHtml).toContain("CLUBVIS");
    expect(clubsHtml).toContain("Club Visible");
    expect(clubsHtml).not.toContain("CLUBUNP");
    expect(clubsHtml).not.toContain("CLUBHID");

    // Detail for clubVis: distinct counts = 2 athletes, 2 meets
    const clubBefore = await getVisibleClub(worker.db, worker.raw, clubVisId);
    expect(clubBefore?.athlete_count).toBe(2);
    expect(clubBefore?.meet_count).toBe(2);
    const clubVisHtml = await (await worker.fetch(`/clubs/${clubVisId}`, { headers })).text();
    expect(clubVisHtml).toContain("ALPHA, Arthur");
    expect(clubVisHtml).toContain("BETA, Boris");
    expect(clubVisHtml).not.toContain("MASQUE, Delta");

    // Latest meet for Alpha is Meet 2
    expect(clubVisHtml).toContain(`/meets/${sha2}`);
    // Latest meet for Beta is Meet 1
    expect(clubVisHtml).toContain(`/meets/${sha1}`);

    // Unpublished-only club and hidden-only club answer 404
    expect((await worker.fetch(`/clubs/${clubUnpubId}`, { headers })).status).toBe(404);
    expect((await worker.fetch(`/clubs/${clubHidId}`, { headers })).status).toBe(404);

    // Hide Boris Beta using real admin action
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const hideRes = await worker.fetch(`/admin/api/divers/${dBeta}/hide`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": ownerToken,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({}),
    });
    expect(hideRes.status).toBe(200);

    // Re-check clubVis: athlete count shrinks to 1, Boris is gone
    const clubVisAfterHide = await (await worker.fetch(`/clubs/${clubVisId}`, { headers })).text();
    const clubAfter = await getVisibleClub(worker.db, worker.raw, clubVisId);
    expect(clubAfter?.athlete_count).toBe(1);
    expect(clubAfter?.meet_count).toBe(2);
    expect(clubVisAfterHide).toContain("ALPHA, Arthur");
    expect(clubVisAfterHide).not.toContain("BETA, Boris");
  });

  test("meets query controls and stored-sex filters select public results", async () => {
    const shaTen = "a".repeat(64);
    const shaTwo = "b".repeat(64);

    const insertSource = async (id: string, sha: string) => {
      await worker.db
        .prepare(
          "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          id,
          `https://results.example.invalid/${sha}.pdf`,
          sha,
          "2026-03-01T00:00:00Z",
          "iss_booklet",
          "1.0.0",
          "ingested",
          `iss_booklet/${sha}.pdf`,
          "[]",
        )
        .run();
    };

    const insertMeet = async (
      id: string,
      slug: string,
      name: string,
      venue: string,
      start: string,
      end: string,
      sourceId: string,
    ) => {
      await worker.db
        .prepare(
          "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
        )
        .bind(id, slug, name, venue, start, end, sourceId)
        .run();
    };

    await insertSource("sf-ten", shaTen);
    await insertSource("sf-two", shaTwo);

    await insertMeet(
      "m-ten",
      shaTen,
      "Meet Ten Events",
      "Grand Bassin",
      "2026-05-01",
      "2026-05-03",
      "sf-ten",
    );
    await insertMeet(
      "m-two",
      shaTwo,
      "Meet Two Events",
      "Petit Bassin",
      "2026-09-01",
      "2026-09-02",
      "sf-two",
    );

    const d1 = "33333333-0000-0000-0000-000000000001";
    const d2 = "33333333-0000-0000-0000-000000000002";
    const d3 = "33333333-0000-0000-0000-000000000003";
    const d4 = "33333333-0000-0000-0000-000000000004";
    const dh = "33333333-0000-0000-0000-000000000005";

    await worker.db
      .prepare(
        "INSERT INTO diver (id, display_name, sex, hidden) VALUES (?, 'Diver 1', 'F', 0), (?, 'Diver 2', 'F', 0), (?, 'Diver 3', 'M', 0), (?, 'Diver 4', 'X', 0), (?, 'Diver Hidden', 'F', 1)",
      )
      .bind(d1, d2, d3, d4, dh)
      .run();

    await worker.db
      .prepare(
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES ('da-1', ?, 'D1', 'DIVER 1'), ('da-2', ?, 'D2', 'DIVER 2'), ('da-3', ?, 'D3', 'DIVER 3'), ('da-4', ?, 'D4', 'DIVER 4'), ('da-h', ?, 'DH', 'DIVER HIDDEN')",
      )
      .bind(d1, d2, d3, d4, dh)
      .run();

    // 2 events in m-two
    await worker.db
      .prepare(
        "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES ('e-two-0', 'm-two', 0, 1, 'Girls 1m', 'F', 'Open', '1m', 'final'), ('e-two-1', 'm-two', 1, 2, 'Boys 3m', 'M', 'Open', '3m', 'final')",
      )
      .run();

    // 10 events in m-ten: 3 F, 3 M, 2 X, 2 null sex
    for (let i = 0; i < 10; i++) {
      const sex = i < 3 ? "F" : i < 6 ? "M" : i < 8 ? "X" : null;
      await worker.db
        .prepare(
          "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES (?, 'm-ten', ?, ?, ?, ?, 'Open', '1m', 'final')",
        )
        .bind(`e-ten-${i}`, i, i + 1, `Event ${i}`, sex)
        .run();
    }

    // Entries in m-two
    await worker.db
      .prepare(
        "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES ('en-two-0', 'e-two-0', 0, 10, 'Open', 100.0, 'ranked'), ('en-two-1', 'e-two-1', 0, 11, 'Open', 110.0, 'ranked')",
      )
      .run();
    await worker.db
      .prepare(
        "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('en-two-0', 0, ?, 'da-1', 'D1'), ('en-two-1', 0, ?, 'da-3', 'D3')",
      )
      .bind(d1, d3)
      .run();

    // Entries in m-ten:
    // in e-ten-0 (sex F):
    // 1 visible entry with d1
    // 1 synchro entry with d2 and dh (hidden partner -> suppressed!)
    await worker.db
      .prepare(
        "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES ('en-ten-0a', 'e-ten-0', 0, 10, 'Open', 200.0, 'ranked'), ('en-ten-0b', 'e-ten-0', 1, 11, 'Open', 210.0, 'ranked'), ('en-ten-3', 'e-ten-3', 0, 12, 'Open', 220.0, 'ranked'), ('en-ten-6', 'e-ten-6', 0, 13, 'Open', 230.0, 'ranked'), ('en-ten-8', 'e-ten-8', 0, 14, 'Open', 240.0, 'ranked')",
      )
      .run();
    await worker.db
      .prepare(
        "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('en-ten-0a', 0, ?, 'da-1', 'D1'), ('en-ten-0b', 0, ?, 'da-2', 'D2'), ('en-ten-0b', 1, ?, 'da-h', 'DH'), ('en-ten-3', 0, ?, 'da-3', 'D3'), ('en-ten-6', 0, ?, 'da-4', 'D4'), ('en-ten-8', 0, ?, 'da-1', 'D1')",
      )
      .bind(d1, d2, dh, d3, d4, d1)
      .run();

    const headers = await viewerHeaders();

    // Default newest-first across every season (`seasons=all`): m-two (September 2026)
    // comes before m-ten (May 2026), which sit in two different seasons.
    const defaultMeetsHtml = await (await worker.fetch("/meets?seasons=all", { headers })).text();
    const posTwo = defaultMeetsHtml.indexOf("Meet Two Events");
    const posTen = defaultMeetsHtml.indexOf("Meet Ten Events");
    expect(posTwo).toBeLessThan(posTen);

    // Search q=Ten
    const searchTenHtml = await (await worker.fetch("/meets?q=Ten", { headers })).text();
    expect(searchTenHtml).toContain("Meet Ten Events");
    expect(searchTenHtml).not.toContain("Meet Two Events");

    // Search venue q=Grand
    const searchVenueHtml = await (await worker.fetch("/meets?q=Grand", { headers })).text();
    expect(searchVenueHtml).toContain("Meet Ten Events");
    expect(searchVenueHtml).not.toContain("Meet Two Events");

    // Numerical sort: events asc (2 before 10)
    const sortEventsAscHtml = await (
      await worker.fetch("/meets?sort=events&dir=asc&seasons=all", { headers })
    ).text();
    expect(sortEventsAscHtml.indexOf("Meet Two Events")).toBeLessThan(
      sortEventsAscHtml.indexOf("Meet Ten Events"),
    );

    // Numerical sort: events desc (10 before 2)
    const sortEventsDescHtml = await (
      await worker.fetch("/meets?sort=events&dir=desc&seasons=all", { headers })
    ).text();
    expect(sortEventsDescHtml.indexOf("Meet Ten Events")).toBeLessThan(
      sortEventsDescHtml.indexOf("Meet Two Events"),
    );

    // Stored-sex filters on Meet Ten
    // All (default): includes all 10 events, including null sex
    const meetAllHtml = await (await worker.fetch(`/meets/${shaTen}`, { headers })).text();
    expect(meetAllHtml).toContain(`/meets/${shaTen}/0`);
    expect(meetAllHtml).toContain(`/meets/${shaTen}/8`); // null-sex event
    expect(meetAllHtml).toContain(`/meets/${shaTen}/9`); // null-sex event

    // Sex F: only 3 events (Event 0, 1, 2)
    const meetFHtml = await (await worker.fetch(`/meets/${shaTen}?sex=F`, { headers })).text();
    expect(meetFHtml).toContain(`/meets/${shaTen}/0`);
    expect(meetFHtml).toContain(`/meets/${shaTen}/1`);
    expect(meetFHtml).toContain(`/meets/${shaTen}/2`);
    expect(meetFHtml).not.toContain(`/meets/${shaTen}/3`);
    expect(meetFHtml).not.toContain(`/meets/${shaTen}/8`); // null-sex excluded

    // Event 0 visible entry count is 1 (en-ten-0b was suppressed because of hidden partner)
    const eventsTen = await listEvents(worker.db, "m-ten");
    const eventZero = eventsTen.find((e) => e.source_ordinal === 0);
    expect(eventZero?.entry_count).toBe(1);

    // Sex M: only 3 events (Event 3, 4, 5)
    const meetMHtml = await (await worker.fetch(`/meets/${shaTen}?sex=M`, { headers })).text();
    expect(meetMHtml).toContain(`/meets/${shaTen}/3`);
    expect(meetMHtml).not.toContain(`/meets/${shaTen}/0`);
    expect(meetMHtml).not.toContain(`/meets/${shaTen}/8`);

    // Sex X: only 2 events (Event 6, 7)
    const meetXHtml = await (await worker.fetch(`/meets/${shaTen}?sex=X`, { headers })).text();
    expect(meetXHtml).toContain(`/meets/${shaTen}/6`);
    expect(meetXHtml).toContain(`/meets/${shaTen}/7`);
    expect(meetXHtml).not.toContain(`/meets/${shaTen}/0`);

    // Sex X on Meet Two has 0 events -> empty state
    const meetTwoXRes = await worker.fetch(`/meets/${shaTwo}?sex=X&lang=fr`, { headers });
    expect(meetTwoXRes.status).toBe(200);
    const meetTwoXHtml = await meetTwoXRes.text();
    expect(meetTwoXHtml).toContain(shaTwo);
    expect(meetTwoXHtml).not.toContain(`/meets/${shaTwo}/0`);
    expect(meetTwoXHtml).not.toContain(`/meets/${shaTwo}/1`);
  });

  test("rail preference redirects preserve page state and remain same-origin", async () => {
    const headers = await viewerHeaders();

    // Valid rail preference 302s and sets cookie, preserving other query parameters
    const res = await worker.fetch("/meets?lang=fr&q=maquette&sort=name&dir=asc&rail=collapsed", {
      headers,
      redirect: "manual",
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("set-cookie")).toContain(
      "diveten-app-rail=collapsed; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax",
    );
    const location = res.headers.get("location") ?? "";
    const parsedLocation = new URL(location);
    expect(parsedLocation.origin).toBe(worker.url.origin);
    expect(parsedLocation.pathname).toBe("/meets");
    expect(parsedLocation.searchParams.get("lang")).toBe("fr");
    expect(parsedLocation.searchParams.get("q")).toBe("maquette");
    expect(parsedLocation.searchParams.get("sort")).toBe("name");
    expect(parsedLocation.searchParams.get("dir")).toBe("asc");
    expect(parsedLocation.searchParams.has("rail")).toBe(false);

    // Double-slash pathname remains same-origin
    const doubleSlashRes = await worker.fetch(`${worker.url.origin}//meets?rail=expanded`, {
      headers,
      redirect: "manual",
    });
    const locStr = doubleSlashRes.headers.get("location");
    expect(locStr).not.toBeNull();
    const doubleLocation = new URL(locStr ?? "");
    expect(doubleLocation.origin).toBe(worker.url.origin);
    expect(doubleSlashRes.headers.get("set-cookie")).toContain("diveten-app-rail=expanded");

    // Invalid rail preference does not set cookie and does not redirect
    const invalidRes = await worker.fetch("/meets?rail=bogus", {
      headers,
      redirect: "manual",
    });
    expect(invalidRes.status).toBe(200);
    expect(invalidRes.headers.get("set-cookie") ?? "").not.toContain("diveten-app-rail");

    // Synthetic double-slash 404 link serialization check
    const doubleSlash404Url = `${worker.url.origin}//outside.invalid/path?keep=1&lang=fr`;
    const res404 = await worker.fetch(doubleSlash404Url, { headers });
    expect(res404.status).toBe(404);
    const html404 = await res404.text();

    const decodeAttr = (val: string) =>
      val
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");

    const frMatch = html404.match(/<a\s+[^>]*href="([^"]*)"[^>]*>\s*FR\s*<\/a>/i);
    const enMatch = html404.match(/<a\s+[^>]*href="([^"]*)"[^>]*>\s*EN\s*<\/a>/i);
    const railMatch = html404.match(/<a\s+[^>]*href="([^"]*[?&](?:amp;)?rail=[^"]*)"/i);

    expect(frMatch).not.toBeNull();
    expect(enMatch).not.toBeNull();
    expect(railMatch).not.toBeNull();

    const frHref = decodeAttr(frMatch?.[1] ?? "");
    const enHref = decodeAttr(enMatch?.[1] ?? "");
    const railHref = decodeAttr(railMatch?.[1] ?? "");

    const frUrl = new URL(frHref);
    const enUrl = new URL(enHref);
    const railUrl = new URL(railHref);

    expect(frUrl.origin).toBe(worker.url.origin);
    expect(frUrl.pathname.replace(/^\/+/, "/")).toBe("/outside.invalid/path");
    expect(frUrl.searchParams.get("keep")).toBe("1");
    expect(frUrl.searchParams.get("lang")).toBe("fr");

    expect(enUrl.origin).toBe(worker.url.origin);
    expect(enUrl.pathname.replace(/^\/+/, "/")).toBe("/outside.invalid/path");
    expect(enUrl.searchParams.get("keep")).toBe("1");
    expect(enUrl.searchParams.get("lang")).toBe("en");

    expect(railUrl.origin).toBe(worker.url.origin);
    expect(railUrl.pathname.replace(/^\/+/, "/")).toBe("/outside.invalid/path");
    expect(railUrl.searchParams.get("keep")).toBe("1");
    expect(railUrl.searchParams.get("lang")).toBe("fr");
    expect(railUrl.searchParams.get("rail")).toBe("collapsed");

    // Follow the verified same-origin rail toggle URL only after same-origin assertion
    const followRes = await worker.fetch(railUrl.href, {
      headers,
      redirect: "manual",
    });
    expect(followRes.status).toBe(302);
    expect(followRes.headers.get("set-cookie")).toContain("diveten-app-rail=collapsed");
    const locAfterFollow = new URL(followRes.headers.get("location") ?? "");
    expect(locAfterFollow.origin).toBe(worker.url.origin);
    expect(locAfterFollow.pathname.replace(/^\/+/, "/")).toBe("/outside.invalid/path");
    expect(locAfterFollow.searchParams.get("keep")).toBe("1");
    expect(locAfterFollow.searchParams.get("lang")).toBe("fr");
    expect(locAfterFollow.searchParams.has("rail")).toBe(false);
  });

  test("a rail parameter from another site sets no rail cookie", async () => {
    for (const site of ["cross-site", "same-site"]) {
      const res = await worker.fetch("/meets?rail=collapsed", {
        headers: await viewerHeaders({ "sec-fetch-site": site }),
        redirect: "manual",
      });
      expect(res.status).toBe(302);
      expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/meets");
      expect(new URL(res.headers.get("location") ?? "").search).toBe("");
      expect(res.headers.has("set-cookie")).toBe(false);
    }
    const own = await worker.fetch("/meets?rail=collapsed", {
      headers: await viewerHeaders({ "sec-fetch-site": "same-origin" }),
      redirect: "manual",
    });
    expect(own.status).toBe(302);
    expect(own.headers.get("set-cookie")).toContain("diveten-app-rail=collapsed");
  });

  test("invalid dates render a readable profile and meet without disclosing owner email", async () => {
    const shaA = `${"d".repeat(63)}1`;
    const shaB = `${"d".repeat(63)}2`;
    const shaC = `${"d".repeat(63)}3`;
    const shaD = `${"d".repeat(63)}4`;

    const insertSource = async (id: string, sha: string) => {
      await worker.db
        .prepare(
          "INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          id,
          `https://results.example.invalid/${sha}.pdf`,
          sha,
          "2026-03-01T00:00:00Z",
          "iss_booklet",
          "1.0.0",
          "ingested",
          `iss_booklet/${sha}.pdf`,
          "[]",
        )
        .run();
    };

    const insertMeet = async (
      id: string,
      slug: string,
      name: string,
      start: string | null,
      end: string | null,
      sourceId: string,
    ) => {
      await worker.db
        .prepare(
          "INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id) VALUES (?, ?, ?, 'Atelier Fictif', ?, ?, 1, ?)",
        )
        .bind(id, slug, name, start, end, sourceId)
        .run();
    };

    await insertSource("sf-da", shaA);
    await insertSource("sf-db", shaB);
    await insertSource("sf-dc", shaC);
    await insertSource("sf-dd", shaD);

    // Invalid start date
    await insertMeet("m-da", shaA, "Rencontre Date Invalide Start", "invalid-start", null, "sf-da");
    // Invalid end date
    await insertMeet(
      "m-db",
      shaB,
      "Rencontre Date Invalide End",
      "2026-06-01",
      "invalid-end",
      "sf-db",
    );
    // Reversed range
    await insertMeet("m-dc", shaC, "Rencontre Date Reversed", "2026-07-20", "2026-07-10", "sf-dc");
    // Valid single date
    await insertMeet("m-dd", shaD, "Rencontre Date Valide", "2026-08-15", "2026-08-15", "sf-dd");

    const diverId = "44444444-0000-0000-0000-000000000001";
    await worker.db
      .prepare(
        "INSERT INTO diver (id, display_name, sex, hidden) VALUES (?, 'ALPHA, TestDates', 'M', 0)",
      )
      .bind(diverId)
      .run();
    await worker.db
      .prepare(
        "INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES ('da-td', ?, 'TestDates Alpha', 'ALPHA, TESTDATES')",
      )
      .bind(diverId)
      .run();

    // Events and entries
    for (const [mId, evId, enId] of [
      ["m-da", "ev-da", "en-da"],
      ["m-db", "ev-db", "en-db"],
      ["m-dc", "ev-dc", "en-dc"],
      ["m-dd", "ev-dd", "en-dd"],
    ]) {
      await worker.db
        .prepare(
          "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES (?, ?, 0, 1, '1m Final', 'M', 'Open', '1m', 'final')",
        )
        .bind(evId, mId)
        .run();
      await worker.db
        .prepare(
          "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES (?, ?, 0, 10, 'Open', 200.0, 'ranked')",
        )
        .bind(enId, evId)
        .run();
      await worker.db
        .prepare(
          "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?, 0, ?, 'da-td', 'TestDates Alpha')",
        )
        .bind(enId, diverId)
        .run();
    }

    const headers = await viewerHeaders();

    // Invalid start: FR "Date inconnue", EN "Date unknown"
    const meetFrA = await (await worker.fetch(`/meets/${shaA}?lang=fr`, { headers })).text();
    expect(meetFrA).toContain("Date inconnue");
    const meetEnA = await (await worker.fetch(`/meets/${shaA}?lang=en`, { headers })).text();
    expect(meetEnA).toContain("Date unknown");

    // Invalid end
    const meetFrB = await (await worker.fetch(`/meets/${shaB}?lang=fr`, { headers })).text();
    expect(meetFrB).toContain("Date inconnue");

    // Reversed range
    const meetFrC = await (await worker.fetch(`/meets/${shaC}?lang=fr`, { headers })).text();
    expect(meetFrC).toContain("Date inconnue");

    // Valid boundaries: extract numeric tokens without pinning localized month/formatting copy
    const meetFrD = await (await worker.fetch(`/meets/${shaD}?lang=fr`, { headers })).text();
    const dTokens = meetFrD.match(/\b\d+\b/g) ?? [];
    expect(dTokens).toContain("2026");
    expect(dTokens).toContain("15");

    for (const lang of ["fr", "en"] as const) {
      const startOnly = formatDateRange("2026-08-15", null, lang).match(/\b\d+\b/g) ?? [];
      expect(startOnly).toContain("2026");
      expect(startOnly).toContain("15");

      const endOnly = formatDateRange(null, "2026-08-15", lang).match(/\b\d+\b/g) ?? [];
      expect(endOnly).toContain("2026");
      expect(endOnly).toContain("15");

      const sameDay = formatDateRange("2026-08-15", "2026-08-15", lang).match(/\b\d+\b/g) ?? [];
      expect(sameDay).toContain("2026");
      expect(sameDay).toContain("15");

      const orderedRange =
        formatDateRange("2026-08-15", "2026-08-17", lang).match(/\b\d+\b/g) ?? [];
      expect(orderedRange).toContain("2026");
      expect(orderedRange).toContain("15");
      expect(orderedRange).toContain("17");
    }

    // Athlete profile renders without error and excludes contact vectors without copying sentence
    const resProfileFr = await worker.fetch(`/athletes/${diverId}?lang=fr`, { headers });
    expect(resProfileFr.status).toBe(200);
    const profileFr = await resProfileFr.text();
    expect(profileFr).toContain("ALPHA, TestDates");
    expect(profileFr).not.toContain("mailto:");
    expect(profileFr).not.toContain("@");
    expect(profileFr).toContain('<a href="/privacy">Politique de confidentialité</a></p>');

    const resProfileEn = await worker.fetch(`/athletes/${diverId}?lang=en`, { headers });
    expect(resProfileEn.status).toBe(200);
    const profileEn = await resProfileEn.text();
    expect(profileEn).toContain("ALPHA, TestDates");
    expect(profileEn).not.toContain("mailto:");
    expect(profileEn).not.toContain("@");
    expect(profileEn).toContain('<a href="/privacy#en">Privacy policy</a></p>');
  });

  test("the page script, service worker, manifest and offline page load only behind Access", async () => {
    const expected: Record<string, string> = {
      "/app.js": "javascript",
      "/sw.js": "javascript",
      "/manifest.webmanifest": "application/manifest+json",
      "/offline.html": "text/html",
      "/icon-192.png": "image/png",
      "/icon-512.png": "image/png",
      "/icon-maskable-512.png": "image/png",
    };
    const headers = await viewerHeaders();
    for (const [path, contentType] of Object.entries(expected)) {
      expect((await worker.fetch(path)).status).toBe(401);
      const res = await worker.fetch(path, { headers });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-type")).toContain(contentType);
      await res.arrayBuffer();
    }

    const meetsRes = await worker.fetch("/meets", { headers });
    const csp = meetsRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("default-src 'none'");
    const html = await meetsRes.text();
    expect(html).toContain(
      '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">',
    );
    expect(html).toContain('<script src="/app.js" defer></script>');
  });

  test("following a diver keeps the list in a cookie and shows it on Athletes", async () => {
    const shaA = "a".repeat(64);
    await ingest(meetFixtureText, shaA);
    await publish(shaA, true);
    const alice = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'EXEMPLE, ALICE'")
      .first<{ diver_id: string }>();
    const aliceId = alice?.diver_id ?? "";
    expect(aliceId).not.toBe("");
    const headers = await viewerHeaders();
    const followed = await viewerHeaders({ cookie: `diveten-follow=${aliceId}` });

    const followRes = await worker.fetch(
      `/athletes/${aliceId}?follow=${aliceId.toUpperCase()}&lang=en`,
      { headers, redirect: "manual" },
    );
    expect(followRes.status).toBe(302);
    expect(followRes.headers.get("location")).toBe(
      `${worker.url.origin}/athletes/${aliceId}?lang=en`,
    );
    const followCookie = followRes.headers.get("set-cookie") ?? "";
    expect(followCookie).toContain(
      `diveten-follow=${aliceId}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`,
    );
    expect(followCookie).toContain("lang=en");
    expect(followCookie).not.toContain("Secure");

    const diverHtml = await (
      await worker.fetch(`/athletes/${aliceId}`, { headers: followed })
    ).text();
    expect(diverHtml).toContain(`<input type="hidden" name="unfollow" value="${aliceId}">`);
    const firstDives = diverHtml.match(/href="(\/meets\/[0-9a-f]{64}\/\d+\/\d+)"/)?.[1];
    expect(firstDives).toBeDefined();
    const notFollowingHtml = await (await worker.fetch(`/athletes/${aliceId}`, { headers })).text();
    expect(notFollowingHtml).toContain(`<input type="hidden" name="follow" value="${aliceId}">`);

    const athletesHtml = await (await worker.fetch("/athletes", { headers: followed })).text();
    const section = athletesHtml.split('class="followed"')[1]?.split("</section>")[0] ?? "";
    expect(section).toContain(`/athletes/${aliceId}`);
    expect(section).toContain(`href="${firstDives}"`);

    const unfollowRes = await worker.fetch(`/athletes/${aliceId}?unfollow=${aliceId}`, {
      headers: followed,
      redirect: "manual",
    });
    expect(unfollowRes.status).toBe(302);
    const unfollowCookie = unfollowRes.headers.get("set-cookie") ?? "";
    expect(unfollowCookie.startsWith("diveten-follow=;")).toBe(true);
    expect(unfollowCookie).toContain("Max-Age=0");

    const doubleRes = await worker.fetch(
      `${worker.url.origin}//outside.invalid/path?follow=${aliceId}`,
      { headers, redirect: "manual" },
    );
    expect(doubleRes.status).toBe(302);
    expect(new URL(doubleRes.headers.get("location") ?? "").origin).toBe(worker.url.origin);
  });

  test("follow and unfollow parameters from another site set no cookie", async () => {
    const shaA = "a".repeat(64);
    await ingest(meetFixtureText, shaA);
    await publish(shaA, true);
    const idOf = async (normalized: string) =>
      (
        await worker.db
          .prepare("SELECT diver_id FROM diver_alias WHERE normalized = ?")
          .bind(normalized)
          .first<{ diver_id: string }>()
      )?.diver_id ?? "";
    const aliceId = await idOf("EXEMPLE, ALICE");
    const bobId = await idOf("MODELE, CHLOE");
    expect(aliceId).not.toBe("");
    expect(bobId).not.toBe("");
    const withSite = (site?: string) =>
      viewerHeaders({
        cookie: `diveten-follow=${aliceId}`,
        ...(site ? { "sec-fetch-site": site } : {}),
      });

    for (const site of ["cross-site", "same-site"]) {
      const follow = await worker.fetch(`/athletes/${bobId}?follow=${bobId}`, {
        headers: await withSite(site),
        redirect: "manual",
      });
      expect(follow.status).toBe(302);
      expect(follow.headers.get("location")).toBe(`${worker.url.origin}/athletes/${bobId}`);
      expect(follow.headers.has("set-cookie")).toBe(false);
      const unfollow = await worker.fetch(`/athletes/${aliceId}?unfollow=${aliceId}`, {
        headers: await withSite(site),
        redirect: "manual",
      });
      expect(unfollow.status).toBe(302);
      expect(unfollow.headers.get("location")).toBe(`${worker.url.origin}/athletes/${aliceId}`);
      expect(unfollow.headers.has("set-cookie")).toBe(false);
    }

    const follow = await worker.fetch(`/athletes/${bobId}?follow=${bobId}`, {
      headers: await withSite("same-origin"),
      redirect: "manual",
    });
    expect(follow.status).toBe(302);
    expect(follow.headers.get("set-cookie")).toContain(
      `diveten-follow=${bobId}.${aliceId}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`,
    );
    const unfollow = await worker.fetch(`/athletes/${aliceId}?unfollow=${aliceId}`, {
      headers: await withSite("same-origin"),
      redirect: "manual",
    });
    expect(unfollow.status).toBe(302);
    const unfollowCookie = unfollow.headers.get("set-cookie") ?? "";
    expect(unfollowCookie).toContain("diveten-follow=;");
    expect(unfollowCookie).toContain("Max-Age=0");
  });

  test("followed divers stop at 30 visible ids, newest first, and drop bad ids on the next write", async () => {
    const shaA = "a".repeat(64);
    await ingest(meetFixtureText, shaA);
    await publish(shaA, true);
    const alice = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'EXEMPLE, ALICE'")
      .first<{ diver_id: string }>();
    const aliceId = alice?.diver_id ?? "";
    const diverId = (n: number) =>
      `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
    for (let n = 1; n <= 30; n++) {
      await worker.db
        .prepare("INSERT INTO diver (id, display_name, sex, hidden) VALUES (?, ?, 'M', 0)")
        .bind(diverId(n), `SUIVI, Test${String(n).padStart(2, "0")}`)
        .run();
    }
    const hiddenId = diverId(99);
    await worker.db
      .prepare(
        "INSERT INTO diver (id, display_name, sex, hidden) VALUES (?, 'SUIVI, Cache', 'M', 1)",
      )
      .bind(hiddenId)
      .run();
    const unknownId = diverId(98);

    // Cap: with 30 followed, a new follow is refused and the cookie is not written.
    const all = Array.from({ length: 30 }, (_, i) => diverId(i + 1));
    const capRes = await worker.fetch(`/athletes?follow=${aliceId}`, {
      headers: await viewerHeaders({ cookie: `diveten-follow=${all.join(".")}` }),
      redirect: "manual",
    });
    expect(capRes.status).toBe(302);
    expect(new URL(capRes.headers.get("location") ?? "").search).toBe("?notice=follow-limit");
    expect(capRes.headers.get("set-cookie") ?? "").not.toContain("diveten-follow");

    // Bad ids: skipped when drawing, dropped on the next write.
    const dirty = await viewerHeaders({
      cookie: `diveten-follow=not-a-uuid.${unknownId}.${hiddenId}.${aliceId}`,
    });
    const athletesHtml = await (await worker.fetch("/athletes", { headers: dirty })).text();
    const section = athletesHtml.split('class="followed"')[1]?.split("</section>")[0] ?? "";
    expect(section).toContain(`/athletes/${aliceId}`);
    expect(section).not.toContain(unknownId);
    expect(section).not.toContain(hiddenId);
    expect(section).not.toContain("not-a-uuid");
    const writeRes = await worker.fetch(`/athletes?follow=${diverId(1)}`, {
      headers: dirty,
      redirect: "manual",
    });
    expect(writeRes.status).toBe(302);
    expect(writeRes.headers.get("set-cookie") ?? "").toContain(
      `diveten-follow=${diverId(1)}.${aliceId}; Path=/;`,
    );

    // A bad parameter is ignored.
    const badRes = await worker.fetch("/athletes?follow=not-a-uuid", {
      headers: await viewerHeaders(),
      redirect: "manual",
    });
    expect(badRes.status).toBe(200);
    expect(badRes.headers.get("set-cookie") ?? "").not.toContain("diveten-follow");
  });

  test("settings page lists language, followed divers, sources, privacy and the App Store in French and English", async () => {
    const shaA = "a".repeat(64);
    await ingest(meetFixtureText, shaA);
    await publish(shaA, true);
    const alice = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'EXEMPLE, ALICE'")
      .first<{ diver_id: string }>();
    const aliceId = alice?.diver_id ?? "";
    expect(aliceId).not.toBe("");

    expect((await worker.fetch("/settings")).status).toBe(401);

    const followed = await viewerHeaders({ cookie: `diveten-follow=${aliceId}` });
    const res = await worker.fetch("/settings", { headers: followed });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<html lang="fr">');
    expect(html).toContain(`/athletes/${aliceId}`);
    expect(html).toContain(
      `<form method="get" action="/settings#follow-${aliceId}" class="follow-form"><input type="hidden" name="unfollow" value="${aliceId}">`,
    );
    for (const page of DEFAULT_SOURCE_PAGES) expect(html).toContain(`href="${page}"`);
    expect(html).not.toContain("mailto:");
    expect(html).toContain("Pour masquer un profil");
    expect(html).not.toContain("ce profil");
    expect(html).toContain('<li><a href="/privacy">Politique de confidentialité</a></li>');
    expect(html).toContain('<li><a href="/support">Aide</a></li>');
    expect(html).toContain(
      '<ul class="settings-list"><li><a href="/privacy">Politique de confidentialité</a></li><li><a href="/support">Aide</a></li><li><a href="https://apps.apple.com/ca/app/diveten/id6835265959">Télécharger DiveTen sur l&#39;App Store</a></li></ul>',
    );
    expect(html.slice(0, html.indexOf("</head>"))).toContain(
      '<meta name="apple-itunes-app" content="app-id=6835265959">',
    );
    expect(html).not.toContain("qui vous a invité");

    const enHtml = await (await worker.fetch("/settings?lang=en", { headers: followed })).text();
    expect(enHtml).toContain('<html lang="en">');
    expect(enHtml).toContain(
      "To hide a profile, write to the address given in the privacy policy.",
    );
    expect(enHtml).toContain('<li><a href="/privacy#en">Privacy policy</a></li>');
    expect(enHtml).toContain('<li><a href="/support#en">Support</a></li>');
    expect(enHtml).toContain(
      '<li><a href="/support#en">Support</a></li><li><a href="https://apps.apple.com/ca/app/diveten/id6835265959">Get DiveTen on the App Store</a></li></ul>',
    );
    expect(enHtml).not.toContain("invited you");

    const emptyHtml = await (
      await worker.fetch("/settings", { headers: await viewerHeaders() })
    ).text();
    expect(emptyHtml).toMatch(/<p class="empty">[^<]*<a href="\/athletes">/);

    const unfollowRes = await worker.fetch(`/settings?unfollow=${aliceId}`, {
      headers: followed,
      redirect: "manual",
    });
    expect(unfollowRes.status).toBe(302);
    expect(unfollowRes.headers.get("location")).toBe(`${worker.url.origin}/settings`);
    expect(unfollowRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
  });

  test("calendar page lists upcoming, undated and past meets in French and English", async () => {
    const headers = await viewerHeaders();
    const empty = await (await worker.fetch("/calendar", { headers })).text();
    expect(empty).toContain("Le calendrier de la saison n&#39;est pas encore chargé.");
    expect((await worker.fetch("/calendar")).status).toBe(401);

    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const meet = (title: string, extra: Record<string, unknown>) => ({
      section: "provincial",
      title,
      dateText: null,
      startDate: null,
      endDate: null,
      place: "Piscine Test",
      sportityCode: null,
      links: [],
      ...extra,
    });
    const put = await worker.fetch("/api/ingest/calendar", {
      method: "PUT",
      headers: { authorization: "Bearer r1-ingest-token", "content-type": "application/json" },
      body: JSON.stringify({
        season: "2026-2027",
        sourceUrl: "https://www.plongeon.qc.ca/saison-20262027-copie",
        entries: [
          meet("Undated meet", {
            section: "other",
            dateText: "À venir",
            links: [
              { label: " RESULTATS ", url: "https://www.plongeon.qc.ca/s/resultats-2.pdf" },
              { label: "HORAIRE", url: "https://www.plongeon.qc.ca/s/horaire.pdf" },
              { label: "Guide des bénévoles", url: "https://www.plongeon.qc.ca/s/benevoles.pdf" },
            ],
          }),
          meet("Past meet", {
            section: "regional",
            dateText: "past",
            startDate: day(-42),
            endDate: day(-40),
            links: [
              {
                label: "Formulaire d’inscription",
                url: "https://www.plongeon.qc.ca/s/form.xlsx",
              },
              { label: "Résultats", url: "https://www.plongeon.qc.ca/s/resultats.pdf" },
              {
                label: "Résultats finaux",
                url: "https://www.plongeon.qc.ca/s/resultats-finaux.pdf",
              },
            ],
            sportityCode: "2026PAST",
          }),
          meet("Upcoming meet", {
            dateText: "soon",
            startDate: day(40),
            endDate: day(42),
            links: [
              { label: "Invitation", url: "https://www.plongeon.qc.ca/s/invitation.pdf" },
              {
                label: "Horaire préliminaire des épreuves",
                url: "https://www.plongeon.qc.ca/s/horaire-preliminaire.pdf",
              },
              { label: "Programme officiel", url: "https://www.plongeon.qc.ca/s/programme.pdf" },
              { label: "Liste d’éligibilité", url: "https://www.plongeon.qc.ca/s/eligibilite.pdf" },
              {
                label: "Devis technique Val-des-Hérons 2026",
                url: "https://www.plongeon.qc.ca/s/devis.pdf",
              },
              { label: "Détails", url: "https://www.plongeon.qc.ca/s/details.pdf" },
            ],
          }),
        ],
      }),
    });
    expect(put.status).toBe(200);

    const fr = await (await worker.fetch("/calendar", { headers })).text();
    expect(fr).toContain("<h1>Calendrier</h1>");
    expect(fr).toContain("Saison 2026-2027");
    expect(fr).toContain('href="https://www.plongeon.qc.ca/saison-20262027-copie"');
    const at = (needle: string) => fr.indexOf(needle);
    expect(at("À venir</h2>")).toBeGreaterThan(-1);
    expect(at("Upcoming meet")).toBeGreaterThan(at("À venir</h2>"));
    expect(at("Undated meet")).toBeGreaterThan(at("Upcoming meet"));
    expect(fr).toContain("Date à venir");
    expect(at("Déjà tenues</h2>")).toBeGreaterThan(at("Undated meet"));
    expect(at("Past meet")).toBeGreaterThan(at("Déjà tenues</h2>"));
    expect(fr).toContain('<span class="calendar-tag">Provincial</span>');
    expect(fr).toContain('<span class="calendar-tag">Autre</span>');
    expect(fr).toContain('<span class="calendar-tag">Régional</span>');
    expect(fr).toContain("Code Sportity\u00A0: 2026PAST");
    expect(fr).toContain(">Formulaire d&#39;inscription</a>");
    expect(fr).toContain(">Invitation</a>");
    expect(fr).toContain(">Résultats</a>");
    expect(fr).toContain(">Horaire</a>");
    expect(fr).toContain(">Horaire préliminaire des épreuves</a>");
    expect(fr).toContain(">Programme officiel</a>");
    expect(fr).toContain(">Liste d&#39;éligibilité</a>");
    expect(fr).toContain(">Devis technique Val-des-Hérons 2026</a>");
    expect(fr).toContain(">Détails</a>");
    expect(fr).toContain(">Guide des bénévoles</a>");
    expect(fr).toContain(">Résultats finaux</a>");

    const en = await (await worker.fetch("/calendar?lang=en", { headers })).text();
    expect(en).toContain("<h1>Calendar</h1>");
    expect(en).toContain("Upcoming</h2>");
    expect(en).toContain("Date TBA");
    expect(en).toContain("Past</h2>");
    expect(en).toContain(">Registration form</a>");
    expect(en.split(">Results</a>").length - 1).toBe(2);
    expect(en).not.toContain(">Résultats</a>");
    expect(en.split(">Schedule</a>").length - 1).toBe(2);
    expect(en).toContain(">Official program</a>");
    expect(en).toContain(">Eligibility list</a>");
    expect(en).toContain(">Technical package</a>");
    expect(en).toContain(">Details</a>");
    expect(en).toContain(">Guide des bénévoles</a>");
    expect(en).toContain(">Résultats finaux</a>");
    for (const french of [
      ">Horaire",
      ">Programme officiel</a>",
      ">Liste d&#39;",
      ">Devis technique",
      ">Détails</a>",
    ]) {
      expect(en).not.toContain(french);
    }

    // Five tabs in order, the calendar one current.
    const tabs = Array.from(fr.matchAll(/<a href="([^"]+)" class="tab-item"([^>]*)>/g));
    expect(tabs.map((m) => m[1])).toEqual([
      "/meets",
      "/calendar",
      "/athletes",
      "/clubs",
      "/settings",
    ]);
    expect(tabs.map((m) => m[2].includes('aria-current="page"'))).toEqual([
      false,
      true,
      false,
      false,
      false,
    ]);
  });

  test("calendar page shows a list or a month with search and sorting", async () => {
    const headers = await viewerHeaders();
    const T = torontoToday(new Date()).slice(0, 7);
    const M1 = shiftMonth(T, 1);
    const M2 = shiftMonth(T, 2);
    const Mp = shiftMonth(T, -2);
    const last = String(
      new Date(Date.UTC(Number(M1.slice(0, 4)), Number(M1.slice(5, 7)), 0)).getUTCDate(),
    );
    const meet = (title: string, extra: Record<string, unknown>) => ({
      section: "provincial",
      title,
      dateText: null,
      startDate: null,
      endDate: null,
      place: null,
      sportityCode: null,
      links: [],
      ...extra,
    });
    const put = await worker.fetch("/api/ingest/calendar", {
      method: "PUT",
      headers: { authorization: "Bearer r1-ingest-token", "content-type": "application/json" },
      body: JSON.stringify({
        season: "2026-2027",
        sourceUrl: "https://www.plongeon.qc.ca/saison-20262027-copie",
        entries: [
          meet("Coupe Élan", {
            place: "Piscine Laval-Nord",
            sportityCode: "2026ELAN",
            startDate: `${M1}-10`,
            endDate: `${M1}-12`,
          }),
          meet("Invitation Zénith", {
            section: "regional",
            place: "Centre Aquatique Test",
            startDate: `${M1}-${last}`,
            endDate: `${M2}-02`,
          }),
          meet("Championnat Alpha", {
            section: "other",
            startDate: `${M1}-10`,
            endDate: `${M1}-10`,
          }),
          meet("Omnium Bêta", { section: "other" }),
          meet("Sélection Delta", {
            section: "regional",
            startDate: `${Mp}-05`,
            endDate: `${Mp}-06`,
          }),
        ],
      }),
    });
    expect(put.status).toBe(200);

    const page = async (q: string) =>
      await (await worker.fetch(`/calendar${q}`, { headers })).text();
    const order = (html: string, titles: string[]) => {
      let from = -1;
      for (const title of titles) {
        const at = html.indexOf(title, from + 1);
        expect(at, `${title} after position ${from}`).toBeGreaterThan(from);
        from = at;
      }
    };
    const A = "Coupe Élan";
    const B = "Invitation Zénith";
    const C = "Championnat Alpha";
    const D = "Omnium Bêta";

    // List view and view chips.
    const list = await page("");
    expect(list).toContain('class="chip" aria-current="true">Liste</a>');
    expect(list).toContain('href="/calendar?view=month" class="chip">Mois</a>');
    order(list, ["À venir</h2>", A, C, B, D]);
    order(list, ["Déjà tenues</h2>", "Sélection Delta"]);
    expect(list).toContain(
      'href="/calendar?sort=dates&amp;dir=desc" class="chip" aria-current="true">Dates ↑</a>',
    );
    expect(list).toContain('href="/calendar?sort=name&amp;dir=asc"');
    expect(list).toContain('href="/calendar?sort=level&amp;dir=asc" class="chip">Niveau</a>');
    expect(list).not.toContain("<select");

    // Search.
    for (const q of ["elan", "LAVAL", "2026elan"]) {
      const html = await page(`?q=${q}`);
      expect(html).toContain(A);
      expect(html).not.toContain(C);
    }
    const none = await page("?q=zzz");
    expect(none).toContain("Aucune compétition trouvée.");
    expect(none).toContain('name="q" value="zzz"');
    expect(none).not.toContain("À venir</h2>");

    // Sorts.
    const sorts: Array<[string, string[]]> = [
      ["dates&dir=desc", [B, C, A, D]],
      ["name&dir=asc", [C, A, B, D]],
      ["name&dir=desc", [D, B, A, C]],
      ["level&dir=asc", [A, B, C, D]],
      ["level&dir=desc", [C, D, B, A]],
    ];
    for (const [q, titles] of sorts) {
      const html = await page(`?sort=${q}`);
      order(html, ["À venir</h2>", ...titles]);
    }

    // Month view.
    const month = await page("?view=month");
    expect(month).toContain(`<h2>${formatMonth(`${M1}-01`, "fr")}</h2>`);
    expect(month).toContain('aria-current="true">Mois</a>');
    const dayHref = (date: string, m = M1) =>
      `href="/calendar?view=month&amp;month=${m}&amp;day=${date}"`;
    const tenth = month.indexOf(dayHref(`${M1}-10`));
    expect(tenth).toBeGreaterThan(-1);
    const tenthCell = month.slice(tenth, month.indexOf("</a>", tenth));
    order(tenthCell, ["calendar-dot is-provincial", "calendar-dot is-other"]);
    expect(month).toContain(dayHref(`${M1}-11`));
    expect(month).toContain(dayHref(`${M1}-12`));
    expect(month).not.toContain(dayHref(`${M1}-13`));
    order(month, [
      `<h2>${formatDateRange(`${M1}-10`, `${M1}-10`, "fr")}</h2>`,
      A,
      C,
      "Date à venir</h2>",
      D,
    ]);
    expect(month).toContain('<input type="hidden" name="view" value="month">');

    // Selected day.
    const twelfth = await page(`?view=month&month=${M1}&day=${M1}-12`);
    expect(twelfth).toContain(A);
    expect(twelfth).not.toContain(C);
    const empty13 = await page(`?view=month&month=${M1}&day=${M1}-13`);
    expect(empty13).toContain(`<h2>${formatDateRange(`${M1}-10`, `${M1}-10`, "fr")}</h2>`);
    const byName = await page(`?view=month&month=${M1}&day=${M1}-10&sort=name`);
    order(byName, [`<h2>${formatDateRange(`${M1}-10`, `${M1}-10`, "fr")}</h2>`, C, A]);

    // Cross-month.
    const next = await page(`?view=month&month=${M2}`);
    for (const date of [`${M2}-01`, `${M2}-02`]) {
      const at = next.indexOf(dayHref(date, M2));
      expect(at).toBeGreaterThan(-1);
      expect(next.slice(at, next.indexOf("</a>", at))).toContain("calendar-dot is-regional");
    }
    order(next, [`<h2>${formatDateRange(`${M2}-01`, `${M2}-01`, "fr")}</h2>`, B]);

    // Limits.
    const first = await page(`?view=month&month=${Mp}`);
    expect(first).toContain("calendar-month-step is-disabled");
    expect(first).not.toContain(`month=${shiftMonth(Mp, -1)}`);
    expect(next).not.toContain(`month=${shiftMonth(M2, 1)}`);
    const clamped = await page("?view=month&month=1999-01");
    expect(clamped).toContain(`<h2>${formatMonth(`${Mp}-01`, "fr")}</h2>`);

    // English.
    const en = await page("?lang=en&view=month");
    expect(en).toContain('aria-current="true">Month</a>');
    expect(en).toContain('aria-label="Next month"');
    expect(en).toContain("Date TBA</h2>");
    expect(en).toContain(">Level</a>");
    expect(await page("?lang=en&q=zzz")).toContain("No meets found.");
  });

  test("splitCalendarEntries keeps today's meets upcoming", () => {
    const row = (position: number, start: string | null, end: string | null) => ({
      position,
      section: "regional",
      title: `Meet ${position}`,
      date_text: null,
      start_date: start,
      end_date: end,
      place: null,
      sportity_code: null,
      links_json: "[]",
    });
    const { upcoming, past } = splitCalendarEntries(
      [
        row(0, null, null),
        row(1, "2026-11-18", "2026-11-19"),
        row(2, "2026-12-01", "2026-12-02"),
        row(3, "2026-11-20", "2026-11-20"),
        row(4, "2026-11-20", "2026-11-22"),
        row(5, null, null),
        row(6, "2026-11-10", "2026-11-12"),
      ],
      "2026-11-20",
    );
    expect(upcoming.map((e) => e.position)).toEqual([3, 4, 2, 0, 5]);
    expect(past.map((e) => e.position)).toEqual([6, 1]);
  });

  test("calendar search, sorting and month helpers follow the app's rules", () => {
    const row = (
      position: number,
      title: string,
      section: string,
      start: string | null,
      end: string | null,
      place: string | null = null,
      sportity: string | null = null,
    ) => ({
      position,
      section,
      title,
      date_text: null,
      start_date: start,
      end_date: end,
      place,
      sportity_code: sportity,
      links_json: "[]",
    });
    const r0 = row(0, "Coupe Élan", "provincial", "2026-12-10", "2026-12-12", "Piscine Laval-Nord");
    const r1 = row(1, "Invitation Zénith", "regional", "2026-12-31", "2027-01-02", null, "2026ZEN");
    const r2 = row(2, "Championnat Alpha", "other", "2026-12-10", "2026-12-10");
    const r3 = row(3, "Omnium Bêta", "other", null, null);
    const r4 = row(4, "Delta Classique", "provincial", "2026-12-20", "2026-12-20");
    const r5 = row(5, "Sélection Gamma", "regional", "2026-09-12", "2026-09-13");
    const rows = [r0, r1, r2, r3, r4];
    const positions = (list: Array<{ position: number }>) => list.map((e) => e.position);

    const sorted = (key: "dates" | "name" | "level", dir: "asc" | "desc") =>
      positions(sortCalendarEntries(rows, key, dir, "fr"));
    expect(sorted("dates", "asc")).toEqual([0, 2, 4, 1, 3]);
    expect(sorted("dates", "desc")).toEqual([1, 4, 2, 0, 3]);
    expect(sorted("name", "asc")).toEqual([2, 0, 4, 1, 3]);
    expect(sorted("name", "desc")).toEqual([3, 1, 4, 0, 2]);
    expect(sorted("level", "asc")).toEqual([0, 4, 1, 2, 3]);
    expect(sorted("level", "desc")).toEqual([2, 3, 1, 0, 4]);

    expect(positions(filterCalendarEntries(rows, "elan"))).toEqual([0]);
    expect(positions(filterCalendarEntries(rows, "LAVAL"))).toEqual([0]);
    expect(positions(filterCalendarEntries(rows, "2026zen"))).toEqual([1]);
    expect(positions(filterCalendarEntries(rows, "  "))).toEqual([0, 1, 2, 3, 4]);
    expect(filterCalendarEntries(rows, "zzz")).toEqual([]);

    const byDates = sortCalendarEntries(rows, "dates", "asc", "fr");
    const dec = monthWeeks("2026-12", byDates);
    expect(dec).toHaveLength(5);
    expect(dec[0]?.slice(0, 2)).toEqual([null, null]);
    const cell = (
      weeks: Array<Array<{ date: string; entries: Array<{ position: number }> } | null>>,
      date: string,
    ) => positions(weeks.flat().find((c) => c?.date === date)?.entries ?? []);
    expect(cell(dec, "2026-12-10")).toEqual([0, 2]);
    expect(cell(dec, "2026-12-11")).toEqual([0]);
    expect(cell(dec, "2026-12-13")).toEqual([]);
    expect(cell(dec, "2026-12-31")).toEqual([1]);
    const jan = monthWeeks("2027-01", byDates);
    expect(jan[0]?.slice(0, 5)).toEqual([null, null, null, null, null]);
    expect(cell(jan, "2027-01-02")).toEqual([1]);

    expect(calendarSpan(row(9, "x", "other", "2026-12-10", "2026-12-01"))).toEqual({
      start: "2026-12-10",
      end: "2026-12-10",
    });
    expect(calendarSpan(row(9, "x", "other", "2026-02-30", null))).toBeNull();

    expect(calendarMonthRange([...rows, r5], "2026-11-17")).toEqual({
      first: "2026-09",
      last: "2027-01",
    });
    expect(calendarMonthRange([r3], "2026-11-17")).toEqual({ first: "2026-11", last: "2026-11" });

    expect(openingMonth(rows, "2026-11-17")).toBe("2026-12");
    expect(openingMonth(rows, "2026-12-15")).toBe("2026-12");
    expect(openingMonth([r3], "2026-11-17")).toBe("2026-11");

    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");

    const decRows = monthWeeks("2026-12", rows);
    expect(defaultCalendarDay(decRows, "2026-11-17")).toBe("2026-12-10");
    expect(defaultCalendarDay(decRows, "2026-12-15")).toBe("2026-12-20");
    expect(defaultCalendarDay(decRows, "2027-01-05")).toBe("2026-12-10");
    expect(defaultCalendarDay(monthWeeks("2026-11", rows), "2026-11-17")).toBeNull();

    expect(
      parseCalendarState(
        new URLSearchParams(
          "view=month&month=2026-13&day=2026-02-30&sort=bogus&dir=up&q=%20%20elan%20",
        ),
      ),
    ).toEqual({
      view: "month",
      query: "elan",
      sort: "dates",
      dir: "asc",
      month: null,
      day: null,
    });
  });

  test("a follow of a merged-away diver follows the kept diver", async () => {
    const sha = "b".repeat(64);
    await ingest(meetFixtureText, sha);
    await publish(sha, true);
    const diverOf = async (normalized: string) => {
      const row = await worker.db
        .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = ?")
        .bind(normalized)
        .first<{ id: string; diver_id: string }>();
      if (!row) throw new Error(`no alias ${normalized}`);
      return row;
    };
    const kept = await diverOf("EXEMPLE, ALICE");
    const discarded = await diverOf("FICTIF, BEATRICE");
    const [aliasA, aliasB] = [kept.id, discarded.id].sort();
    const candidateId = crypto.randomUUID();
    await worker.db
      .prepare(
        "INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES (?, ?, ?, 0.95, 'open')",
      )
      .bind(candidateId, aliasA, aliasB)
      .run();

    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const merge = await worker.fetch(`/admin/api/candidates/${candidateId}/merge`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": ownerToken,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({ keepDiverId: kept.diver_id }),
    });
    expect(merge.status).toBe(200);
    expect(
      await worker.db
        .prepare("SELECT discarded_id, kept_id FROM diver_merge")
        .all<{ discarded_id: string; kept_id: string }>(),
    ).toMatchObject({ results: [{ discarded_id: discarded.diver_id, kept_id: kept.diver_id }] });

    // The old cookie holds the discarded diver (twice over: the kept one too).
    const cookie = `diveten-follow=${discarded.diver_id}.${kept.diver_id}`;
    const settings = await (
      await worker.fetch("/settings", { headers: await viewerHeaders({ cookie }) })
    ).text();
    expect(
      settings.split(
        `<form method="get" action="/settings#follow-${kept.diver_id}" class="follow-form"><input type="hidden" name="unfollow" value="${kept.diver_id}">`,
      ),
    ).toHaveLength(2);
    expect(settings).not.toContain(discarded.diver_id);
    const athletes = await (
      await worker.fetch("/athletes", { headers: await viewerHeaders({ cookie }) })
    ).text();
    expect(athletes).toContain(`/athletes/${kept.diver_id}`);
    expect(athletes).not.toContain(discarded.diver_id);

    // The old diver page answers 301 to the kept diver.
    const old = await worker.fetch(`/athletes/${discarded.diver_id}?lang=en`, {
      headers: await viewerHeaders(),
      redirect: "manual",
    });
    expect(old.status).toBe(301);
    expect(old.headers.get("location")).toBe(`/athletes/${kept.diver_id}?lang=en`);

    // Unfollowing the old id unfollows the kept diver: neither id stays in the cookie.
    const unfollow = await worker.fetch(`/athletes?unfollow=${discarded.diver_id}`, {
      headers: await viewerHeaders({ cookie }),
      redirect: "manual",
    });
    expect(unfollow.status).toBe(302);
    const setCookie = unfollow.headers.get("set-cookie") ?? "";
    expect(setCookie).not.toContain(discarded.diver_id);
    expect(setCookie).not.toContain(kept.diver_id);
  });

  const diverIdOf = async (normalized: string) => {
    const row = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = ?")
      .bind(normalized)
      .first<{ diver_id: string }>();
    expect(row).not.toBeNull();
    return row?.diver_id ?? "";
  };

  const hideDiver = async (id: string) => {
    const ownerToken = await jwtIssuer.signToken({ email: "owner@example.com" });
    const res = await worker.fetch(`/admin/api/divers/${id}/hide`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": ownerToken,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
  };

  test("the diver index lists exactly the divers search finds, each with a club", async () => {
    const shaA = "a".repeat(64); // Rencontre Exemple 2026, 14 February 2026
    const shaB = "b".repeat(64); // Rencontre Test 2026, never published
    const shaC = "c".repeat(64); // a team meet in July 2026
    const shaD = "d".repeat(64); // April 2026: MODÈLE, Chloé under another club
    const shaE = "e".repeat(64); // May 2026: a synchro pair whose partner gets hidden
    await ingest(meetFixtureText, shaA);
    await ingest(fixtureText, shaB);
    const team = parseIssBooklet(fixture("team"));
    team.meet = { ...team.meet, name: "Rencontre Équipe 2026" };
    team.events[0].entries[1].divers = ["DELTA, Dora", "ECHO, Eli", "EXEMPLE, Alice"];
    await ingestBooklet(team, shaC);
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
    await ingestBooklet(april, shaD);
    const pair = parseIssBooklet(fixtureText);
    pair.meet = {
      ...pair.meet,
      name: "Rencontre Synchro 2026",
      startDate: "2026-05-09",
      endDate: "2026-05-09",
    };
    pair.events = [pair.events[1]];
    pair.events[0].entries[0].divers = ["PAIRE, Uma", "PAIRE, Vic"];
    await ingestBooklet(pair, shaE);
    for (const sha of [shaA, shaC, shaD, shaE]) await publish(sha, true);

    const alice = await diverIdOf("EXEMPLE, ALICE");
    const chloe = await diverIdOf("MODELE, CHLOE");
    const ana = await diverIdOf("ALPHA, ANA");
    const damien = await diverIdOf("TESTEUR, DAMIEN");
    const uma = await diverIdOf("PAIRE, UMA");
    const vic = await diverIdOf("PAIRE, VIC");
    const zoe = await diverIdOf("CALQUE, ZOE");
    await hideDiver(damien);
    await hideDiver(vic);

    expect((await worker.fetch("/athletes/index.json")).status).toBe(401);
    const headers = await viewerHeaders();
    const post = await worker.fetch("/athletes/index.json", { method: "POST", headers });
    expect(post.status).toBe(405);
    const res = await worker.fetch("/athletes/index.json", { headers });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("content-type")).toContain("application/json");
    const index = (await res.json()) as {
      generatedAt: string;
      divers: Array<[string, string, string | null, string[]]>;
    };
    expect(Math.abs(Date.now() - Date.parse(index.generatedAt))).toBeLessThan(60_000);
    const names = index.divers.map((d) => d[1]);
    expect(names).toEqual([...names].sort());
    const byId = new Map(index.divers.map((d) => [d[0], d]));
    // The July team result is skipped: a team's name is not a club.
    expect(byId.get(alice)?.[2]).toBe("CLUBX");
    expect(byId.get(alice)?.[3]).toContain("EXEMPLE, ALICE");
    // April's label, newer than February's CLUBY.
    expect(byId.get(chloe)?.[2]).toBe("CLUBY(CAN)");
    // Only a team result: no club.
    expect(byId.get(ana)?.[2]).toBeNull();
    // Hidden; only an entry with a hidden partner; only in an unpublished meet.
    for (const id of [damien, vic, uma, zoe]) expect(byId.has(id)).toBe(false);

    // Search finds the same divers, in the same order.
    for (const q of ["ex", "mo", "al", "pa", "te"]) {
      const html = await (await worker.fetch(`/athletes?q=${q}`, { headers })).text();
      const list = html.match(/<ul class="athlete-list">([\s\S]*?)<\/ul>/)?.[1] ?? "";
      const found = [...list.matchAll(/href="\/athletes\/([0-9a-f-]{36})"/g)].map((m) => m[1]);
      const wanted = q.toUpperCase();
      const expected = index.divers
        .filter((d) => d[3].some((alias) => alias.includes(wanted)))
        .map((d) => d[0]);
      expect(found).toEqual(expected);
      if (q === "ex" || q === "mo") expect(found.length).toBeGreaterThan(0);
    }
    const modele = await (await worker.fetch("/athletes?q=modele", { headers })).text();
    expect(modele).toContain(`/athletes/${chloe}"`);
    expect(modele).toContain(' <span class="athlete-club">· CLUBY(CAN)</span></li>');
    const alpha = await (await worker.fetch("/athletes?q=alpha", { headers })).text();
    expect(alpha).toMatch(new RegExp(`/athletes/${ana}">[^<]+</a></li>`));
  });

  test("the meets list groups meets by start month and filters them by level", async () => {
    const shaA = "a".repeat(64); // Rencontre Exemple 2026, 14 February 2026
    const shaP = "c".repeat(64); // provincial by its name, April 2026
    const shaU = "d".repeat(64); // no dates
    await ingest(meetFixtureText, shaA);
    const provincial = parseIssBooklet(meetFixtureText);
    provincial.meet = {
      ...provincial.meet,
      name: "Championnat provincial Démo",
      startDate: "2026-04-11",
      endDate: "2026-04-12",
    };
    provincial.events = [provincial.events[0]];
    await ingestBooklet(provincial, shaP);
    const undated = parseIssBooklet(meetFixtureText);
    undated.meet = { ...undated.meet, name: "Rencontre Sans Date", startDate: null, endDate: null };
    undated.events = [undated.events[1]];
    await ingestBooklet(undated, shaU);
    for (const sha of [shaA, shaP, shaU]) await publish(sha, true);
    await worker.db.prepare("UPDATE meet SET level = 'national' WHERE slug = ?").bind(shaA).run();

    const headers = await viewerHeaders();
    const page = async (query: string) =>
      (await worker.fetch(`/meets${query}`, { headers })).text();
    const month = (label: string) =>
      `<tr class="month-row" role="row"><th colspan="4" scope="rowgroup" role="rowheader" aria-colindex="1" aria-colspan="4">${label}</th></tr>`;
    const inOrder = (html: string, parts: string[]) => {
      const at = parts.map((part) => html.indexOf(part));
      expect(at.every((p) => p >= 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    };

    // Newest month first, undated meets last, one <tbody> per group.
    const fr = await page("?lang=fr&seasons=all");
    inOrder(fr, [
      month("Avril 2026"),
      "Championnat provincial Démo",
      month("Février 2026"),
      "Rencontre Exemple 2026",
      month("Date inconnue"),
      "Rencontre Sans Date",
    ]);
    expect(fr.split('<tbody role="rowgroup">').length - 1).toBe(3);
    expect(fr).toContain(
      '<a href="/meets?lang=fr&amp;seasons=all" class="chip" aria-current="true">Toutes</a>',
    );
    expect(fr).toContain(
      '<a href="/meets?lang=fr&amp;seasons=all&amp;level=national" class="chip">National</a>',
    );
    expect(fr).toContain('>Rencontre Exemple 2026</a> <span class="level-tag">National</span>');
    expect(fr).toContain(
      '>Championnat provincial Démo</a> <span class="level-tag">Provincial</span>',
    );
    expect(fr).not.toContain('>Rencontre Sans Date</a> <span class="level-tag">');
    const asc = await page("?lang=en&sort=dates&dir=asc&seasons=all");
    inOrder(asc, [month("February 2026"), month("April 2026"), month("Date unknown")]);
    expect(await page("?lang=fr&sort=name")).not.toContain("month-row");

    // The level from /admin, then the level read from the name.
    const national = await page("?lang=fr&level=national");
    expect(national).toContain("Rencontre Exemple 2026");
    expect(national).not.toContain("Championnat provincial Démo");
    expect(national).not.toContain("Rencontre Sans Date");
    expect(national).toContain('class="chip" aria-current="true">National</a>');
    expect(national).toContain('<input type="hidden" name="level" value="national">');
    const byName = await page("?lang=fr&level=provincial&sort=name");
    expect(byName).toContain("Championnat provincial Démo");
    expect(byName).not.toContain("Rencontre Exemple 2026");
    expect(byName).toContain('href="/meets?lang=fr&amp;level=national&amp;sort=name"');
    expect(await page("?lang=fr&level=regional")).toContain("Aucune compétition trouvée.");
    // Any other value is ignored.
    const ignored = await page("?lang=fr&level=county&seasons=all");
    for (const name of [
      "Rencontre Exemple 2026",
      "Championnat provincial Démo",
      "Rencontre Sans Date",
    ]) {
      expect(ignored).toContain(name);
    }
    expect(ignored).toContain('class="chip" aria-current="true">Toutes</a>');
  });

  test("personal bests: the diver page row, the page, and the mark on the result that set one", async () => {
    const shaA = "a".repeat(64); // Rencontre Exemple 2026, 14 February 2026
    const shaM = "c".repeat(64); // May 2026: EXEMPLE, Alice beats her 1 m total and dives 3 m
    await ingest(meetFixtureText, shaA);
    const may = parseIssBooklet(meetFixtureText);
    may.meet = {
      ...may.meet,
      name: "Rencontre Mai 2026",
      startDate: "2026-05-09",
      endDate: "2026-05-10",
    };
    // 4.75 more points on the last dive, on the same number of dives.
    const oneMetre = structuredClone(may.events[0].entries[0]);
    const last = oneMetre.dives[oneMetre.dives.length - 1];
    last.points += 130.5 - oneMetre.total;
    last.runningTotal = 130.5;
    oneMetre.total = 130.5;
    may.events = [{ ...may.events[0], entries: [oneMetre] }];
    await ingestBooklet(may, shaM);
    await publish(shaA, true);
    await publish(shaM, true);
    const alice = await diverIdOf("EXEMPLE, ALICE");
    const headers = await viewerHeaders();
    const view = async (path: string) => (await worker.fetch(path, { headers })).text();

    const athlete = await view(`/athletes/${alice}?lang=fr`);
    expect(athlete).toContain(`href="/athletes/${alice}/bests"`);
    expect(athlete).toContain("Records personnels");

    const bests = await view(`/athletes/${alice}/bests?lang=fr`);
    const totals = bests.split('id="best-totals-title"')[1].split("</section>")[0];
    expect(totals).toContain(`href="/athletes/${alice}/bests/${shaM}/0/0"`);
    expect(totals).toContain("Rencontre Mai 2026");
    expect(totals).toContain(`${oneMetre.dives.length} plongeons`);
    expect(totals).toContain('<span class="best-points">130.50 ');
    expect(totals).not.toContain(`/bests/${shaA}/`);
    expect(bests).toContain('id="best-dives-title">Meilleur par plongeon</h2>');
    expect(bests).toContain('class="chip" aria-current="true">Depuis toujours</a>');

    const mark = '<span class="badge-round">Record personnel</span>';
    expect(await view(`/meets/${shaM}/0/0?lang=fr`)).toContain(mark);
    expect(await view(`/meets/${shaA}/0/0?lang=fr`)).not.toContain(mark);
    expect(await view(`/meets/${shaM}/0/0?lang=en`)).toContain(">Personal best</span>");
  });
});

describe("Meet levels on the results pages", () => {
  test("meetLevel uses the level set in /admin, else the meet name", () => {
    const cases: Array<[string, string | null]> = [
      ["Competition Regionale Agami 2026", "regional"],
      ["FRJQ Capitale-Nationale, Chaudiere-Appalaches", "regional"],
      ["Qualification des Jeux du Québec 2026 Rive-Sud et Richelieu-Yamaska", "regional"],
      ["2025 Canada Cup of Diving", "international"],
      ["Coupe Canada de plongeon 2026 Canada Cup of Diving", "international"],
      ["2024 International Diving & High Diving Winter Festival Invitational", "international"],
      ["2026 Winter National Championships", "national"],
      ["2025 Canada Games / Diving", "national"],
      ["Sask Provincials 2025", "provincial"],
      ["Championnat provincial Espoir", "provincial"],
      ["Jeux du Québec, Sherbrooke 2024", "provincial"],
      ["Westerns", null],
      ["Polar Bear Classic", null],
      ["2025 Tinnerman Invitational", null],
      ["Super Finale Espoir 2026", null],
    ];
    for (const [name, level] of cases) expect(meetLevel(null, name)).toBe(level);
    expect(meetLevel("national", "Westerns")).toBe("national");
    expect(meetLevel("provincial", "2025 Canada Cup of Diving")).toBe("provincial");
    expect(meetLevel("county", "Sask Provincials 2025")).toBe("provincial");
    expect(meetLevel("", "Westerns")).toBeNull();
  });
});

describe("Worker calendar ingest route (/api/ingest/calendar)", () => {
  let worker: TestWorker;
  const auth = { authorization: "Bearer valid-secret-token", "content-type": "application/json" };

  const entry = (title: string, extra: Record<string, unknown> = {}) => ({
    section: "provincial",
    title,
    dateText: "4 au 6 décembre 2026",
    startDate: "2026-12-04",
    endDate: "2026-12-06",
    place: "Piscine Test",
    sportityCode: null,
    links: [{ label: "Invitation", url: "https://www.plongeon.qc.ca/s/invitation.pdf" }],
    ...extra,
  });
  const body = (entries: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      season: "2026-2027",
      sourceUrl: "https://www.plongeon.qc.ca/saison-20262027-copie",
      entries,
      ...extra,
    });
  const put = (payload: string, headers: Record<string, string> = auth) =>
    worker.fetch("/api/ingest/calendar", { method: "PUT", headers, body: payload });

  beforeEach(async () => {
    resetWorkerBundleCache();
    worker = await createTestWorker({ ingestToken: "valid-secret-token" });
  });

  afterEach(async () => {
    await worker.dispose();
  });

  test("needs the ingest token and the PUT method", async () => {
    expect((await put(body([entry("A")]), { "content-type": "application/json" })).status).toBe(
      401,
    );
    const get = await worker.fetch("/api/ingest/calendar", { headers: auth });
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("PUT");
  });

  test("rejects a bad season, date, link or entry count", async () => {
    const bad = [
      body([entry("A")], { season: "2026-2028" }),
      body([entry("A", { startDate: "2027-02-31", endDate: "2027-02-31" })]),
      body([entry("A", { links: [{ label: "x", url: "javascript:alert(1)" }] })]),
      body(Array.from({ length: 101 }, (_, i) => entry(`Meet ${i}`))),
      body([]),
      "not json",
    ];
    for (const payload of bad) expect((await put(payload)).status).toBe(400);
    const count = await worker.db.prepare("SELECT COUNT(*) AS n FROM calendar_season").first<{
      n: number;
    }>();
    expect(count?.n).toBe(0);
  });

  test("refuses a season outside the supported start-year range before any lookup or budget charge", async () => {
    // Expected bounds from the test's own UTC date: 1996 through the start year of the season
    // that begins on 1 September of the current UTC year, or the one after once that day has passed.
    const clock = new Date();
    const maxStart = clock.getUTCMonth() >= 8 ? clock.getUTCFullYear() + 1 : clock.getUTCFullYear();
    const seasonFrom = (startYear: number) => `${startYear}-${startYear + 1}`;
    const tables = async () => {
      const one = async (sql: string) =>
        (await worker.db.prepare(sql).first<{ n: number }>())?.n ?? -1;
      return {
        seasons: await one("SELECT COUNT(*) AS n FROM calendar_season"),
        entries: await one("SELECT COUNT(*) AS n FROM calendar_entry"),
        counter: await one("SELECT COALESCE(SUM(rows_written), 0) AS n FROM ingest_write_budget"),
      };
    };
    const refusal = '{"error":"Invalid season: start year outside supported range"}';

    const low = await put(body([entry("Lowest")], { season: seasonFrom(1996) }));
    const high = await put(body([entry("Highest")], { season: seasonFrom(maxStart) }));
    expect([low.status, high.status]).toEqual([200, 200]);
    const before = await tables();
    expect(before.seasons).toBe(2);

    const below = await put(body([entry("Too early")], { season: seasonFrom(1995) }));
    expect(below.status).toBe(400);
    expect(await below.text()).toBe(refusal);
    expect(await tables()).toEqual(before);

    const above = await put(body([entry("Too late")], { season: seasonFrom(maxStart + 1) }));
    expect(above.status).toBe(400);
    expect(await above.text()).toBe(refusal);
    expect(await tables()).toEqual(before);

    // A season that is not two consecutive years keeps its own message.
    const malformed = await put(body([entry("A")], { season: "2026-2028" }));
    expect(malformed.status).toBe(400);
    expect(await malformed.text()).toBe(
      '{"error":"Invalid season: expected YYYY-YYYY with consecutive years"}',
    );
    expect(await tables()).toEqual(before);

    const after = await tables();
    console.log(
      `CHECK A5 worker maxStart=${maxStart} workerInRange=${low.status},${high.status} ` +
        `workerBelow=${below.status} workerAbove=${above.status} ` +
        `rejectedCalendarRows=${after.entries - before.entries} budgetCharged=${after.counter - before.counter}`,
    );
  });

  test("stores the calendar, then reports the same body unchanged, then replaces a change", async () => {
    const first = await put(body([entry("A"), entry("B", { section: "regional" })]));
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { status: string; rowsWritten: number };
    expect(firstJson.status).toBe("replaced");
    expect(firstJson.rowsWritten).toBeGreaterThan(0);

    const same = await put(body([entry("A"), entry("B", { section: "regional" })]));
    expect(await same.json()).toEqual({
      status: "unchanged",
      season: "2026-2027",
      entries: 2,
      rowsWritten: 0,
    });

    const changed = await put(body([entry("A changed")]));
    expect(((await changed.json()) as { status: string }).status).toBe("replaced");
    const rows = await worker.db
      .prepare("SELECT position, title, links_json FROM calendar_entry ORDER BY position")
      .all<{ position: number; title: string; links_json: string }>();
    expect(rows.results).toEqual([
      {
        position: 0,
        title: "A changed",
        links_json: JSON.stringify([
          { label: "Invitation", url: "https://www.plongeon.qc.ca/s/invitation.pdf" },
        ]),
      },
    ]);
  });
});

describe("ingest write budget", () => {
  let worker: TestWorker;
  const auth = { authorization: "Bearer budget-ingest-token", "content-type": "application/json" };
  const BUDGET_REFUSAL = {
    code: "ingest_daily_write_budget",
    error: "Daily ingest write budget exceeded",
  };
  const CEILING_REFUSAL = {
    code: "ingest_request_row_ceiling",
    error: "Ingest request exceeds 50000 planned rows",
  };
  const SHA_A = "a1".repeat(32);
  const SHA_B = "b2".repeat(32);
  const SHA_C = "c3".repeat(32);
  const DUMP_TABLES = [
    "source_file",
    "meet",
    "meet_source",
    "club",
    "club_alias",
    "diver",
    "diver_alias",
    "event",
    "entry",
    "entry_diver",
    "dive",
    "merge_candidate",
    "calendar_season",
    "calendar_entry",
    "data_version",
    "results_change",
    "ingest_write_budget",
    "ingest_row_ceiling_guard",
  ];
  // Refusal snapshots include the audit log because a coded refusal must not write one.
  const AUDIT_DUMP_TABLES = [...DUMP_TABLES, "ingest_log"];

  const today = () => new Date().toISOString().slice(0, 10);
  const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const fresh = (): ParsedBooklet => parseIssBooklet(fixtureText);
  // Same printed results laid out differently: a different file with equal results.
  const shifted = (booklet: ParsedBooklet): ParsedBooklet => {
    const copy = structuredClone(booklet);
    for (const event of copy.events) {
      event.line += 40;
      for (const entry of event.entries) {
        entry.line += 40;
        for (const dive of entry.dives) dive.line += 40;
      }
    }
    return copy;
  };
  // One event of generated entries cloned from the fixture's first event, entry and dive.
  const synthetic = (
    tag: string,
    entries: number,
    diversPerEntry: number,
    divesPerEntry: number,
  ): ParsedBooklet => {
    const booklet = fresh();
    const event = booklet.events[0];
    const entryTemplate = event.entries[0];
    const diveTemplate = entryTemplate.dives[0];
    event.entries = Array.from({ length: entries }, (_, i) => ({
      ...entryTemplate,
      line: i + 1,
      rank: i + 1,
      club: "CLUBX",
      group: "",
      divers: Array.from({ length: diversPerEntry }, (_, j) => `Budget Diver ${tag} ${i} ${j}`),
      dives: Array.from({ length: divesPerEntry }, (_, r) => ({
        ...diveTemplate,
        line: r + 1,
        roundNo: r + 1,
        diverIndexes: [0],
      })),
    }));
    booklet.events = [event];
    booklet.problems = [];
    return booklet;
  };

  const setBudget = (date: string, rows: number) =>
    worker.db
      .prepare(
        "INSERT INTO ingest_write_budget (utc_date, rows_written) VALUES (?1, ?2) " +
          "ON CONFLICT(utc_date) DO UPDATE SET rows_written = excluded.rows_written",
      )
      .bind(date, rows)
      .run();
  const budgetRows = async (date: string): Promise<number | null> =>
    (
      await worker.db
        .prepare("SELECT rows_written FROM ingest_write_budget WHERE utc_date = ?1")
        .bind(date)
        .first<{ rows_written: number }>()
    )?.rows_written ?? null;
  const calendarEntry = (title: string) => ({
    section: "provincial",
    title,
    dateText: "4 au 6 décembre 2026",
    startDate: "2026-12-04",
    endDate: "2026-12-06",
    place: "Piscine Test",
    sportityCode: null,
    links: [{ label: "Invitation", url: "https://www.plongeon.qc.ca/s/invitation.pdf" }],
  });
  const putCalendar = (season: string, title: string) =>
    worker.fetch("/api/ingest/calendar", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify({
        season,
        sourceUrl: "https://www.plongeon.qc.ca/saison-copie",
        entries: [calendarEntry(title)],
      }),
    });
  const postBooklet = async (
    sha: string,
    booklet: ParsedBooklet,
    options: { reread?: boolean; version?: string } = {},
  ) => {
    await worker.raw.put(`iss_booklet/${sha}.pdf`, `bytes ${sha}`);
    return worker.fetch("/api/ingest", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        source: {
          url: `https://diving.ca/${sha.slice(0, 8)}.pdf`,
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: options.version ?? BOOKLET_PARSER_VERSION,
        },
        booklet,
        ...(options.reread === undefined ? {} : { reread: options.reread }),
      }),
    });
  };
  const postCandidates = (candidates: unknown[]) =>
    worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ candidates }),
    });
  const dumpTables = async (tables: string[] = DUMP_TABLES): Promise<string> => {
    const hasher = new Bun.CryptoHasher("sha256");
    for (const table of tables) {
      const rows = (await worker.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;
      hasher.update(`${table}:${JSON.stringify(rows)}\n`);
    }
    return hasher.digest("hex");
  };
  const count = async (table: string, where = "1 = 1"): Promise<number> =>
    (
      await worker.db.prepare(`SELECT count(*) AS c FROM ${table} WHERE ${where}`).first<{
        c: number;
      }>()
    )?.c ?? -1;
  const rowsOf = async (res: Response): Promise<number> =>
    ((await res.json()) as { rowsWritten: number }).rowsWritten;

  beforeEach(async () => {
    resetWorkerBundleCache();
    worker = await createTestWorker({ ingestToken: "budget-ingest-token" });
  });

  afterEach(async () => {
    await worker.dispose();
  });

  test("calendar crossing the daily budget commits, the next change is refused, an unchanged resend still succeeds", async () => {
    await setBudget(today(), 999_999);
    const first = await putCalendar("2025-2026", "Alpha");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { status: string; rowsWritten: number };
    expect(firstBody.status).toBe("replaced");
    expect(firstBody.rowsWritten).toBeGreaterThan(0);
    const counter = await budgetRows(today());
    expect(counter).toBe(999_999 + firstBody.rowsWritten);
    expect(counter).toBeGreaterThan(1_000_000);

    const dumpBefore = await dumpTables([
      "calendar_season",
      "calendar_entry",
      "ingest_write_budget",
    ]);
    const logBefore = await count("ingest_log");
    const refused = await putCalendar("2025-2026", "Alpha changed");
    expect(refused.status).toBe(429);
    const refusedBody = (await refused.json()) as Record<string, unknown>;
    expect(refusedBody).toEqual(BUDGET_REFUSAL);
    const dumpAfter = await dumpTables([
      "calendar_season",
      "calendar_entry",
      "ingest_write_budget",
    ]);
    expect(dumpAfter).toBe(dumpBefore);
    const logAfterRefusal = await count("ingest_log");
    expect(logAfterRefusal).toBe(logBefore);

    const again = await putCalendar("2025-2026", "Alpha");
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { status: string; rowsWritten: number };
    expect(againBody).toMatchObject({ status: "unchanged", rowsWritten: 0 });

    console.log(
      `CHECK A1 statuses=${first.status},${refused.status},${again.status} crossed=${(counter ?? 0) > 1_000_000} ` +
        `charged=${counter === 999_999 + firstBody.rowsWritten ? "reported" : "mismatch"} ` +
        `body=${refusedBody.code === "ingest_daily_write_budget" ? "daily-budget" : String(refusedBody.code)} ` +
        `refused-writes=${logAfterRefusal - logBefore} ` +
        `calendar=${dumpAfter === dumpBefore ? "unchanged" : "changed"} zero=${againBody.rowsWritten}`,
    );
  });

  test("two calendars admitted under the daily budget both charge the counter", async () => {
    await setBudget(today(), 999_990);
    const [one, two] = await Promise.all([
      putCalendar("2025-2026", "Alpha"),
      putCalendar("2026-2027", "Beta"),
    ]);
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    const rowsOne = ((await one.json()) as { rowsWritten: number }).rowsWritten;
    const rowsTwo = ((await two.json()) as { rowsWritten: number }).rowsWritten;
    expect(await count("calendar_season")).toBe(2);
    expect(await budgetRows(today())).toBe(999_990 + rowsOne + rowsTwo);

    console.log(
      `CHECK A2 statuses=${one.status},${two.status} seasons=${await count("calendar_season")} ` +
        `charged=${(await budgetRows(today())) === 999_990 + rowsOne + rowsTwo ? "sum-of-both" : "mismatch"}`,
    );
  });

  test("a full day refuses new and re-read booklets and leaves stored results untouched", async () => {
    expect((await postBooklet(SHA_A, fresh())).status).toBe(201);
    const older = fresh();
    older.events[0].entries[0].total += 1;
    expect((await postBooklet(SHA_B, older, { version: "1.0.0" })).status).toBe(201);
    await setBudget(today(), 1_000_000);

    const before = await dumpTables(AUDIT_DUMP_TABLES);
    const auditBefore = await count("ingest_log");
    const changed = fresh();
    changed.events[0].entries[0].total += 2;
    const newRes = await postBooklet(SHA_C, changed);
    expect(newRes.status).toBe(429);
    const newBody = await newRes.json();
    expect(newBody).toEqual(BUDGET_REFUSAL);
    const rereadRes = await postBooklet(SHA_B, changed, { reread: true });
    expect(rereadRes.status).toBe(429);
    const rereadBody = await rereadRes.json();
    expect(rereadBody).toEqual(BUDGET_REFUSAL);
    const after = await dumpTables(AUDIT_DUMP_TABLES);
    const auditAfter = await count("ingest_log");
    expect(auditAfter).toBe(auditBefore);
    expect(await count("source_file", `id = '${SHA_C}'`)).toBe(0);
    expect(after).toBe(before);
    expect(await count("source_file", "parser_version = '1.0.0'")).toBe(1);

    const known = await postBooklet(SHA_A, fresh());
    expect(known.status).toBe(200);
    const knownBody = (await known.json()) as { status: string; rowsWritten: number };
    expect(knownBody).toMatchObject({ status: "skipped", rowsWritten: 0 });

    console.log(
      `CHECK A3 new=${newRes.status} reread=${rereadRes.status} refused-writes=${auditAfter - auditBefore} ` +
        `snapshots=${after === before ? "unchanged" : "changed"} known=${known.status} zero=${knownBody.rowsWritten} count=${await budgetRows(today())}`,
    );
  });

  test("a full day refuses candidates and over-large candidate requests are refused by pair count", async () => {
    expect((await postBooklet(SHA_A, fresh())).status).toBe(201);
    const aliases = (
      await worker.db
        .prepare("SELECT id FROM diver_alias GROUP BY diver_id ORDER BY id LIMIT 2")
        .all<{ id: string }>()
    ).results.map((row) => row.id);
    expect(aliases).toHaveLength(2);
    const [aliasA, aliasB] = aliases.sort();
    await setBudget(today(), 1_000_000);

    const before = await dumpTables(AUDIT_DUMP_TABLES);
    const auditBefore = await count("ingest_log");
    const refused = await postCandidates([{ aliasA, aliasB, score: 0.9 }]);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual(BUDGET_REFUSAL);
    expect(await count("merge_candidate")).toBe(0);
    const after = await dumpTables(AUDIT_DUMP_TABLES);
    expect(after).toBe(before);

    const tooMany = await postCandidates(
      Array.from({ length: 19_001 }, () => ({ aliasA: "a", aliasB: "b", score: 1 })),
    );
    expect(tooMany.status).toBe(413);
    expect(await tooMany.json()).toEqual({
      code: "ingest_candidate_pair_ceiling",
      error: "Candidate request exceeds 19000 pairs",
    });
    const auditAfterAll = await count("ingest_log");
    expect(auditAfterAll).toBe(auditBefore);

    const writes = (await count("merge_candidate")) + (auditAfterAll - auditBefore);
    expect(writes).toBe(0);

    console.log(
      `CHECK A4 candidates=${refused.status} over-pairs=${tooMany.status} writes=${writes} ` +
        `snapshots=${after === before ? "unchanged" : "changed"} count=${await budgetRows(today())}`,
    );
  });

  test("booklets over the planned-row ceiling are refused before and inside the batch", async () => {
    // Over-new: refused before any statement is compiled.
    const huge = synthetic("new", 4_500, 4, 1);
    expect(countPlannedBookletRows(huge).incomingRows + 5).toBeGreaterThan(
      INGEST_REQUEST_ROW_CEILING,
    );
    const emptySnapshot = await dumpTables(AUDIT_DUMP_TABLES);
    const auditBeforeNew = await count("ingest_log");
    const overNew = await postBooklet(SHA_A, huge);
    expect(overNew.status).toBe(413);
    expect(await overNew.json()).toEqual(CEILING_REFUSAL);
    const auditAfterNew = await count("ingest_log");
    const overNewUnchanged = (await dumpTables(AUDIT_DUMP_TABLES)) === emptySnapshot;
    expect(overNewUnchanged).toBe(true);
    expect(await worker.raw.head(`iss_booklet/${SHA_A}.pdf`)).not.toBeNull();

    // Over-re-read by deletions: the incoming rows fit, the incoming rows plus the stored rows do not.
    const stored = synthetic("old", 800, 1, 20);
    expect((await postBooklet(SHA_B, stored, { version: "1.0.0" })).status).toBe(201);
    const storedResultRows =
      (await count("event")) +
      (await count("entry")) +
      (await count("entry_diver")) +
      (await count("dive"));
    const replacement = synthetic("new", 2_200, 4, 1);
    const oldAliases = await count("diver_alias");
    const fixed = countPlannedBookletRows(replacement).incomingRows + oldAliases + 4;
    expect(fixed).toBeLessThanOrEqual(INGEST_REQUEST_ROW_CEILING);
    expect(fixed + storedResultRows).toBeGreaterThan(INGEST_REQUEST_ROW_CEILING);
    const storedSnapshot = await dumpTables(AUDIT_DUMP_TABLES);
    const auditBeforeReread = await count("ingest_log");
    const overReread = await postBooklet(SHA_B, replacement, { reread: true });
    expect(overReread.status).toBe(413);
    expect(await overReread.json()).toEqual(CEILING_REFUSAL);
    const auditAfterReread = await count("ingest_log");
    const overRereadUnchanged = (await dumpTables(AUDIT_DUMP_TABLES)) === storedSnapshot;
    expect(overRereadUnchanged).toBe(true);
    expect(await count("source_file", "parser_version = '1.0.0'")).toBe(1);

    // In-batch: a re-read that fit when planned meets rows linked to its loser meet before the batch runs.
    await worker.dispose();
    worker = await createTestWorker({ ingestToken: "budget-ingest-token" });
    expect((await postBooklet(SHA_A, fresh(), { version: "1.0.0" })).status).toBe(201);
    const other = fresh();
    other.events[0].entries[0].total += 1;
    expect((await postBooklet(SHA_B, other, { version: "1.0.0" })).status).toBe(201);
    await worker.db.prepare("UPDATE meet SET results_fingerprint = NULL").run();
    expect((await postBooklet(SHA_A, fresh(), { version: "1.1.0", reread: true })).status).toBe(
      201,
    );
    const incoming = shifted(fresh());
    const source = {
      url: `https://diving.ca/${SHA_B.slice(0, 8)}.pdf`,
      sha256: SHA_B,
      fetchedAt: "2026-03-02T16:00:00Z",
      parserVersion: "1.1.0",
    };
    const atBatch = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const heldDb = {
      prepare: (query: string) => worker.db.prepare(query),
      batch: async (statements: D1PreparedStatement[]) => {
        atBatch.resolve();
        await gate.promise;
        return worker.db.batch(statements);
      },
    } as unknown as D1Database;
    const pending = storeBookletAtomic(heldDb, source, incoming, { reread: true });
    // The rejection is awaited below; attach a handler now so it is never reported unhandled.
    const outcome = pending.then(
      () => null,
      (error: unknown) => error,
    );
    await atBatch.promise;
    const affected = `('${SHA_A}:meet', '${SHA_B}:meet')`;
    const entryIds = `SELECT en.id FROM entry en JOIN event ev ON ev.id = en.event_id WHERE ev.meet_id IN ${affected}`;
    const aliasCount = await count(
      "(SELECT DISTINCT ed.alias_id FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id JOIN event ev ON ev.id = en.event_id" +
        ` WHERE ev.meet_id IN ${affected})`,
    );
    const deletions =
      (await count("dive", `entry_id IN (${entryIds})`)) +
      (await count("entry_diver", `entry_id IN (${entryIds})`)) +
      (await count("entry", `event_id IN (SELECT id FROM event WHERE meet_id IN ${affected})`)) +
      (await count("event", `meet_id IN ${affected}`)) +
      (await count("meet_source", `meet_id = '${SHA_B}:meet'`));
    const fixedMerge = countPlannedBookletRows(incoming).incomingRows + aliasCount + 6;
    const extra = INGEST_REQUEST_ROW_CEILING + 1 - (fixedMerge + deletions);
    expect(extra).toBeGreaterThan(0);
    expect(fixedMerge).toBeLessThanOrEqual(INGEST_REQUEST_ROW_CEILING);
    // The survivor/loser pick compares MIN(fetched_at) per meet. Date the extras after the
    // booklets so SHA_B's meet stays the loser on replay and its links trip the in-batch guard.
    await worker.db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
         INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems)
         SELECT 'extra-' || i, 'https://diving.ca/extra', 'extra-' || i, '2026-03-02T17:00:00Z',
                'iss_booklet', '1.1.0', 'ingested', 'iss_booklet/extra-' || i || '.pdf', '[]'
         FROM n`,
      )
      .bind(extra)
      .run();
    await worker.db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
         INSERT INTO meet_source (meet_id, source_file_id)
         SELECT ?2, 'extra-' || i FROM n`,
      )
      .bind(extra, `${SHA_B}:meet`)
      .run();
    const linkedSnapshot = await dumpTables(AUDIT_DUMP_TABLES);
    gate.resolve();
    const inBatchError = await outcome;
    expect(inBatchError).toBeInstanceOf(IngestRequestRowCeilingError);
    const inBatchUnchanged = (await dumpTables(AUDIT_DUMP_TABLES)) === linkedSnapshot;
    expect(inBatchUnchanged).toBe(true);

    // The same in-batch guard through the route: the extra links are now stored, so the Worker's
    // own batch trips the same CHECK and the coded 413 is observed as a real HTTP response (a test
    // cannot hold the Worker's D1 batch; worker.db is the test-side handle only).
    const auditBeforeHttp = await count("ingest_log");
    const inBatchHttp = await postBooklet(SHA_B, incoming, { version: "1.1.0", reread: true });
    expect(inBatchHttp.status).toBe(413);
    expect(await inBatchHttp.json()).toEqual(CEILING_REFUSAL);
    const auditAfterHttp = await count("ingest_log");
    const inBatchHttpUnchanged = (await dumpTables(AUDIT_DUMP_TABLES)) === linkedSnapshot;
    expect(inBatchHttpUnchanged).toBe(true);
    const refusedWrites =
      auditAfterNew -
      auditBeforeNew +
      (auditAfterReread - auditBeforeReread) +
      (auditAfterHttp - auditBeforeHttp);
    expect(refusedWrites).toBe(0);

    // The small booklet still goes through and is charged what it reports.
    const chargedBefore = (await budgetRows(today())) ?? 0;
    const small = await postBooklet(SHA_C, synthetic("small", 3, 1, 1));
    expect(small.status).toBe(201);
    const smallRows = await rowsOf(small);
    expect(smallRows).toBeGreaterThan(0);
    expect(await budgetRows(today())).toBe(chargedBefore + smallRows);

    console.log(
      `CHECK A5 over-booklet=${overNew.status} over-reread=${overReread.status} ` +
        `in-batch=${inBatchHttp.status} refused-writes=${refusedWrites} ` +
        `snapshots=${overNewUnchanged && overRereadUnchanged && inBatchUnchanged && inBatchHttpUnchanged ? "unchanged" : "changed"} small=${small.status} ` +
        `charged=${(await budgetRows(today())) === chargedBefore + smallRows ? "reported" : "mismatch"}`,
    );
  }, 120_000);

  test("yesterday's full budget does not block today", async () => {
    await setBudget(yesterday(), 1_000_000);
    const res = await putCalendar("2025-2026", "Alpha");
    expect(res.status).toBe(200);
    const reported = (await res.json()) as { rowsWritten: number };
    expect(reported.rowsWritten).toBeGreaterThan(0);
    expect(await budgetRows(today())).toBe(reported.rowsWritten);
    expect(await budgetRows(yesterday())).toBe(1_000_000);

    console.log(
      `CHECK A7 status=${res.status} prior=${await budgetRows(yesterday())} ` +
        `current=${(await budgetRows(today())) === reported.rowsWritten ? "reported" : "mismatch"}`,
    );
  });

  test("a failed budget charge reports 500 once and the resend is unchanged", async () => {
    expect((await putCalendar("2025-2026", "Alpha")).status).toBe(200);
    await worker.db
      .prepare(
        "CREATE TRIGGER fail_budget_insert BEFORE INSERT ON ingest_write_budget BEGIN SELECT RAISE(ABORT, 'budget charge blocked'); END",
      )
      .run();
    await worker.db
      .prepare(
        "CREATE TRIGGER fail_budget_update BEFORE UPDATE ON ingest_write_budget BEGIN SELECT RAISE(ABORT, 'budget charge blocked'); END",
      )
      .run();
    await worker.db
      .prepare("DELETE FROM ingest_write_budget WHERE utc_date = ?1")
      .bind(today())
      .run();

    const failed = await putCalendar("2025-2026", "Alpha changed");
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "Internal Server Error" });
    expect(await count("calendar_season")).toBe(1);
    const committed = await count("calendar_entry", "title = 'Alpha changed'");
    expect(committed).toBe(1);
    expect(await count("calendar_entry")).toBe(1);
    const counter = await budgetRows(today());
    expect(counter).toBeNull();
    const audit = await worker.db
      .prepare("SELECT status FROM ingest_log WHERE kind = 'calendar' ORDER BY id DESC LIMIT 1")
      .first<{ status: number }>();
    expect(audit?.status).toBe(500);

    const retry = await putCalendar("2025-2026", "Alpha changed");
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as { status: string };
    expect(retryBody.status).toBe("unchanged");

    console.log(
      `CHECK A9 status=${failed.status} committed=${committed} counter=${counter === null && (await budgetRows(today())) === null ? "unchanged" : "changed"} ` +
        `audit=${audit?.status} retry=${retryBody.status}`,
    );
  });

  test("migration 0016 seeds today's counter from successful ingest log rows", async () => {
    const old = await createTestWorker({
      ingestToken: "budget-ingest-token",
      migrationsThrough: "0015_app_signin_code.sql",
    });
    try {
      const seeded: Array<[string, string, number, number]> = [
        [`${today()}T01:00:00.000Z`, "booklet", 201, 100],
        [`${today()}T01:01:00.000Z`, "calendar", 200, 20],
        [`${today()}T01:02:00.000Z`, "candidates", 200, 3],
        [`${today()}T01:03:00.000Z`, "booklet", 500, 999],
        [`${today()}T01:04:00.000Z`, "state", 200, 888],
        [`${yesterday()}T01:05:00.000Z`, "booklet", 200, 777],
      ];
      for (const [at, kind, status, rows] of seeded) {
        await old.db
          .prepare(
            "INSERT INTO ingest_log (at, kind, status, rows_written) VALUES (?1, ?2, ?3, ?4)",
          )
          .bind(at, kind, status, rows)
          .run();
      }
      await applyMigration(old.db, "0016_ingest_write_budget.sql");
      const rows = (
        await old.db
          .prepare("SELECT utc_date, rows_written FROM ingest_write_budget ORDER BY utc_date")
          .all<{ utc_date: string; rows_written: number }>()
      ).results;
      expect(rows).toEqual([{ utc_date: today(), rows_written: 123 }]);
      const guard = await old.db
        .prepare("SELECT count(*) AS c FROM ingest_row_ceiling_guard")
        .first<{ c: number }>();
      expect(guard?.c).toBe(0);

      console.log(
        `CHECK A10 seeded=${rows[0]?.rows_written === 123 ? "sum-today-2xx" : String(rows[0]?.rows_written)} ` +
          `excluded=${rows.length === 1 && rows[0].utc_date === today() ? "error,state,yesterday" : "leaked"}`,
      );
    } finally {
      await old.dispose();
    }
  });

  test("admin status shows the enforcement counter and limit apart from the audit history", async () => {
    await setBudget(yesterday(), 600_000);
    await setBudget(today(), 500_001);
    await worker.db
      .prepare(
        "INSERT INTO ingest_log (at, kind, status, outcome, rows_written) VALUES (?1, 'booklet', 201, 'inserted', 12)",
      )
      .bind(new Date().toISOString())
      .run();
    const sqls: string[] = [];
    const batchSizes: number[] = [];
    const spy = {
      prepare: (query: string) => {
        sqls.push(query);
        return worker.db.prepare(query);
      },
      batch: (statements: D1PreparedStatement[]) => {
        batchSizes.push(statements.length);
        return worker.db.batch(statements);
      },
    } as unknown as D1Database;
    const status = await buildAdminStatus(spy, new Date());
    expect(status.budget).toEqual({
      utcDate: today(),
      rowsWritten: 500_001,
      dailyLimit: 1_000_000,
    });
    expect(status.days[0].rowsWritten).toBe(12);
    const budgetSqls = sqls.filter((query) => query.includes("ingest_write_budget"));
    expect(budgetSqls).toEqual([
      "SELECT rows_written FROM ingest_write_budget WHERE utc_date = ?1",
    ]);
    expect(batchSizes).toEqual([9]);
    const counterReads = budgetSqls.length;

    console.log(
      `CHECK A12 today=${status.budget.rowsWritten} limit=${status.budget.dailyLimit} ` +
        `history=${status.days[0].rowsWritten} counter-reads=${counterReads}`,
    );
  });

  test("synchro partners printed under one surname are two divers, also after a re-read", async () => {
    const booklet = fresh();
    booklet.events[0].apparatus = "synchro_3m";
    booklet.events[0].entries[0].divers = ["Duval", "Duval"];
    const partners = async () =>
      (
        await worker.db
          .prepare(
            "SELECT DISTINCT diver_id FROM entry_diver WHERE raw_name = 'Duval' ORDER BY diver_id",
          )
          .all<{ diver_id: string }>()
      ).results.map((row) => row.diver_id);

    expect((await postBooklet(SHA_A, booklet)).status).toBe(201);
    const first = await partners();
    expect(first).toHaveLength(2);

    const again = await postBooklet(SHA_A, booklet, { reread: true, version: "99.0.0" });
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ status: "ingested", operation: "reread" });
    expect(await partners()).toEqual(first);
  });

  test("a re-read that finds the second partner gives them a diver of their own", async () => {
    const booklet = fresh();
    booklet.events[0].apparatus = "synchro_3m";
    booklet.events[0].entries[0].divers = ["Duval"];
    expect((await postBooklet(SHA_A, booklet)).status).toBe(201);

    booklet.events[0].entries[0].divers = ["Duval", "Duval"];
    const again = await postBooklet(SHA_A, booklet, { reread: true, version: "99.0.0" });

    expect(again.status).toBe(201);
    expect(await count("entry_diver", "raw_name = 'Duval'")).toBe(2);
    expect(await count("diver", "display_name = 'Duval'")).toBe(2);
  });

  test("a booklet repeating a round or a diver name in one entry is refused before any write", async () => {
    const sendRaw = (booklet: ParsedBooklet) =>
      worker.fetch("/api/ingest", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          source: {
            url: "https://diving.ca/dup.pdf",
            sha256: SHA_A,
            fetchedAt: "2026-03-02T16:00:00Z",
            parserVersion: BOOKLET_PARSER_VERSION,
          },
          booklet,
        }),
      });
    // The known file makes a later request skip with 200 if any database read ran first.
    expect((await postBooklet(SHA_A, fresh())).status).toBe(201);
    const sumRows = async (): Promise<number> => {
      let total = 0;
      for (const table of DUMP_TABLES.filter((name) => name !== "data_version")) {
        total += await count(table);
      }
      return total;
    };
    // ingest_log is left out on purpose: a 400 gets its audit row only after the response is
    // built (worker/ingest.ts:1217), and the brief counts domain writes.
    const before = await dumpTables();
    const writesBefore = await sumRows();

    // The route validates (worker/ingest.ts:689) before its first database read, the known-file
    // select (:700); had that read run first, the known SHA_A would have skipped with 200
    // instead of returning these 400s.
    const sameRound = fresh();
    const dives = sameRound.events[0].entries[0].dives;
    dives.push({ ...structuredClone(dives[0]), line: dives[0].line + 1 });
    const roundRes = await sendRaw(sameRound);
    expect(roundRes.status).toBe(400);
    expect(await roundRes.json()).toEqual({ error: "Entry dives must not repeat a roundNo" });

    const sameName = fresh();
    const entry = sameName.events[0].entries[0];
    entry.divers = [entry.divers[0], entry.divers[0]];
    const nameRes = await sendRaw(sameName);
    expect(nameRes.status).toBe(400);
    expect(await nameRes.json()).toEqual({
      error: "Entry divers must not repeat a normalized diver name",
    });

    const after = await dumpTables();
    expect(after).toBe(before);
    const writes = (await sumRows()) - writesBefore;
    expect(writes).toBe(0);

    // Control: the known-file path is live, so it would have masked the validation.
    const control = await sendRaw(fresh());
    expect(control.status).toBe(200);
    expect(await control.json()).toMatchObject({ status: "skipped", rowsWritten: 0 });

    console.log(
      `CHECK A13 duplicate-round=${roundRes.status} duplicate-name=${nameRes.status} domain-writes=${writes}`,
    );
  });
});

describe("Worker raw PDF upload (/api/ingest/raw/:sha256)", () => {
  let worker: TestWorker;

  function shaHex(bytes: Uint8Array): string {
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(bytes);
    return hasher.digest("hex").toLowerCase();
  }

  beforeEach(async () => {
    resetWorkerBundleCache();
    worker = await createTestWorker({ ingestToken: "valid-secret-token" });
  });

  afterEach(async () => {
    await worker.dispose();
  });

  test("rejects missing or wrong auth before reading body or writing R2", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%auth-test\n%%EOF");
    const sha = shaHex(pdfBytes);

    const noAuth = await worker.fetch(`/api/ingest/raw/${sha}`, {
      method: "PUT",
      body: pdfBytes,
    });
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("cache-control")).toBe("no-store");
    expect(noAuth.headers.get("x-robots-tag")).toBe("noindex");

    const wrongAuth = await worker.fetch(`/api/ingest/raw/${sha}`, {
      method: "PUT",
      headers: { authorization: "Bearer wrong-token" },
      body: pdfBytes,
    });
    expect(wrongAuth.status).toBe(401);
    expect(await worker.raw.head(`iss_booklet/${sha}.pdf`)).toBeNull();
  });

  test("rejects non-PUT methods with 405 and invalid or mismatched hashes with 400", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%digest-test\n%%EOF");
    const validSha = shaHex(pdfBytes);
    const wrongSha = "f".repeat(64);

    const wrongMethod = await worker.fetch(`/api/ingest/raw/${validSha}`, {
      method: "POST",
      headers: { authorization: "Bearer valid-secret-token" },
      body: pdfBytes,
    });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("GET, PUT");

    for (const badPath of [
      "/api/ingest/raw",
      "/api/ingest/raw/",
      "/api/ingest/raw/not-hex",
      `/api/ingest/raw/${validSha}/extra`,
    ]) {
      const badRes = await worker.fetch(badPath, {
        method: "PUT",
        headers: { authorization: "Bearer valid-secret-token" },
        body: pdfBytes,
      });
      expect(badRes.status).toBe(400);
    }

    const mismatch = await worker.fetch(`/api/ingest/raw/${wrongSha}`, {
      method: "PUT",
      headers: { authorization: "Bearer valid-secret-token" },
      body: pdfBytes,
    });
    expect(mismatch.status).toBe(400);
    expect(await worker.raw.head(`iss_booklet/${wrongSha}.pdf`)).toBeNull();
    expect(await worker.raw.head(`iss_booklet/${validSha}.pdf`)).toBeNull();
  });

  test("accepts exactly 25 MiB and rejects 25 MiB + 1 (chunked and declared)", async () => {
    const maxBytes = 25 * 1024 * 1024;
    const exactPayload = new Uint8Array(maxBytes);
    exactPayload[0] = 0x25; // %
    exactPayload[1] = 0x50; // P
    exactPayload[2] = 0x44; // D
    exactPayload[3] = 0x46; // F
    const exactSha = shaHex(exactPayload);

    const okRes = await worker.fetch(`/api/ingest/raw/${exactSha}`, {
      method: "PUT",
      headers: { authorization: "Bearer valid-secret-token" },
      body: exactPayload,
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { status: string; sha256: string };
    expect(okBody).toEqual({ status: "stored", sha256: exactSha });
    const storedObj = await worker.raw.get(`iss_booklet/${exactSha}.pdf`);
    expect(storedObj).not.toBeNull();
    expect(storedObj?.size).toBe(maxBytes);

    // Declared oversized body -> 413
    const overPayload = new Uint8Array(maxBytes + 1);
    const overSha = shaHex(overPayload);
    const overRes = await worker.fetch(`/api/ingest/raw/${overSha}`, {
      method: "PUT",
      headers: { authorization: "Bearer valid-secret-token" },
      body: overPayload,
    });
    expect(overRes.status).toBe(413);
    expect(await worker.raw.head(`iss_booklet/${overSha}.pdf`)).toBeNull();

    // Chunked/undeclared oversized stream (25 MiB + 1) -> 413
    const overStreamSha = "e".repeat(64);
    const stream = new ReadableStream({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024);
        for (let i = 0; i < 25; i++) {
          controller.enqueue(chunk);
        }
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    });
    const streamRes = await worker.fetch(`/api/ingest/raw/${overStreamSha}`, {
      method: "PUT",
      headers: { authorization: "Bearer valid-secret-token" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(streamRes.status).toBe(413);
    expect(await worker.raw.head(`iss_booklet/${overStreamSha}.pdf`)).toBeNull();
  });

  test("normalizes key to lowercase, preserves bytes without overwrite on repeat, and keeps POST raw guard", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%repeat-raw-check\n%%EOF");
    const sha = shaHex(pdfBytes);
    const upperSha = sha.toUpperCase();

    const first = await worker.fetch(`/api/ingest/raw/${upperSha}`, {
      method: "PUT",
      headers: { authorization: "Bearer valid-secret-token" },
      body: pdfBytes,
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "stored", sha256: sha });

    const key = `iss_booklet/${sha}.pdf`;
    const headBefore = await worker.raw.head(key);
    expect(headBefore).not.toBeNull();
    expect(headBefore?.httpMetadata?.contentType).toBe("application/pdf");
    const firstObj = await worker.raw.get(key);
    if (!firstObj) throw new Error("Expected raw object to exist");
    const storedBytes = new Uint8Array(await firstObj.arrayBuffer());
    expect(storedBytes).toEqual(pdfBytes);

    // Repeat with wrong digest still rejected with 400
    const badRepeat = await worker.fetch(`/api/ingest/raw/${sha}`, {
      method: "PUT",
      headers: { authorization: "Bearer valid-secret-token" },
      body: new TextEncoder().encode("corrupted"),
    });
    expect(badRepeat.status).toBe(400);

    // Valid repeat returns 200 exists and does not overwrite R2 object
    const repeat = await worker.fetch(`/api/ingest/raw/${sha}`, {
      method: "PUT",
      headers: { authorization: "Bearer valid-secret-token" },
      body: pdfBytes,
    });
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ status: "exists", sha256: sha });
    const headAfter = await worker.raw.head(key);
    expect(headAfter?.etag).toBe(headBefore?.etag);
    const repeatObj = await worker.raw.get(key);
    if (!repeatObj) throw new Error("Expected raw object to remain");
    const bytesAfter = new Uint8Array(await repeatObj.arrayBuffer());
    expect(bytesAfter).toEqual(pdfBytes);

    // POST /api/ingest still refuses missing raw object with 409
    const missingSha = "d".repeat(64);
    const booklet = parseIssBooklet(fixtureText);
    const postMissing = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer valid-secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "https://diving.ca/results/missing-raw.pdf",
          sha256: missingSha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(postMissing.status).toBe(409);
  });
});

describe("Worker re-read of stored booklets and one meet per set of results", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  const SHA_A = "a1".repeat(32);
  const SHA_B = "b2".repeat(32);
  const ingestHeaders = {
    authorization: "Bearer r2-ingest-token",
    "content-type": "application/json",
  };
  const DECISION_TABLES = ["diver_alias", "club", "club_alias", "merge_candidate"];
  const ALL_TABLES = [
    "source_file",
    "meet",
    "meet_source",
    "event",
    "entry",
    "entry_diver",
    "dive",
    "diver",
    "diver_alias",
    "club",
    "club_alias",
    "merge_candidate",
  ];

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("r2-test-aud");
    worker = await createTestWorker({
      ingestToken: "r2-ingest-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const fresh = (): ParsedBooklet => parseIssBooklet(fixtureText);
  // What the 1.0.0 parser stored: the first event had no sex.
  const legacy = (): ParsedBooklet => {
    const booklet = fresh();
    booklet.events[0].sex = null;
    return booklet;
  };
  // The same printed results in a differently laid-out file.
  const shifted = (booklet: ParsedBooklet): ParsedBooklet => {
    const copy = structuredClone(booklet);
    for (const event of copy.events) {
      event.line += 40;
      for (const entry of event.entries) {
        entry.line += 40;
        for (const dive of entry.dives) dive.line += 40;
      }
    }
    copy.problems = [{ line: 3, reason: "unrecognized line" }];
    return copy;
  };

  const post = async (
    sha: string,
    booklet: ParsedBooklet,
    options: { version?: string; reread?: unknown; fetchedAt?: string; url?: string } = {},
  ) => {
    await worker.raw.put(`iss_booklet/${sha}.pdf`, `bytes ${sha}`);
    return worker.fetch("/api/ingest", {
      method: "POST",
      headers: ingestHeaders,
      body: JSON.stringify({
        source: {
          url: options.url ?? `https://diving.ca/${sha.slice(0, 8)}.pdf`,
          sha256: sha,
          fetchedAt: options.fetchedAt ?? "2026-03-02T16:00:00Z",
          parserVersion: options.version ?? "1.1.0",
        },
        booklet,
        ...(options.reread === undefined ? {} : { reread: options.reread }),
      }),
    });
  };

  const adminPost = async (path: string, body: unknown) => {
    const token = await jwtIssuer.signToken({ email: "owner@example.com" });
    return worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify(body),
    });
  };

  const publish = async (sha: string) => {
    expect((await adminPost(`/admin/api/meets/${sha}/publish`, { published: true })).status).toBe(
      200,
    );
  };

  const viewer = async () => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
  });

  const dump = async (tables: string[]): Promise<string> => {
    const out: Record<string, unknown[]> = {};
    for (const table of tables) {
      out[table] = (await worker.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;
    }
    return JSON.stringify(out);
  };

  const count = async (table: string, where = "1 = 1"): Promise<number> =>
    (
      await worker.db.prepare(`SELECT count(*) AS c FROM ${table} WHERE ${where}`).first<{
        c: number;
      }>()
    )?.c ?? -1;

  const aliasOf = async (normalized: string) => {
    const row = await worker.db
      .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = ?")
      .bind(normalized)
      .first<{ id: string; diver_id: string }>();
    if (row === null) throw new Error(`no alias ${normalized}`);
    return row;
  };

  test("an older-version re-read replaces results in place and keeps every admin decision", async () => {
    expect((await post(SHA_A, legacy(), { version: "1.0.0" })).status).toBe(201);

    const elodie = await aliasOf("FICTIF, ELODIE");
    const elodi = await aliasOf("FICTIF, ELODI");
    const zoe = await aliasOf("CALQUE, ZOE");
    const zo = await aliasOf("CALQUE, ZO");
    const pair = (a: { id: string }, b: { id: string }) =>
      a.id < b.id
        ? { aliasA: a.id, aliasB: b.id, score: 1 }
        : { aliasA: b.id, aliasB: a.id, score: 1 };
    const candRes = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: ingestHeaders,
      body: JSON.stringify({ candidates: [pair(elodie, elodi), pair(zoe, zo)] }),
    });
    expect(candRes.status).toBe(200);
    expect(((await candRes.json()) as { inserted: number }).inserted).toBe(2);
    const candidateFor = async (a: { id: string }, b: { id: string }) =>
      (
        await worker.db
          .prepare(
            "SELECT id FROM merge_candidate WHERE alias_a IN (?1, ?2) AND alias_b IN (?1, ?2)",
          )
          .bind(a.id, b.id)
          .first<{ id: string }>()
      )?.id;
    const merge = await adminPost(
      `/admin/api/candidates/${await candidateFor(elodie, elodi)}/merge`,
      { keepDiverId: elodie.diver_id },
    );
    expect(merge.status).toBe(200);
    const reject = await adminPost(
      `/admin/api/candidates/${await candidateFor(zoe, zo)}/reject`,
      {},
    );
    expect(reject.status).toBe(200);
    expect((await adminPost(`/admin/api/divers/${zo.diver_id}/hide`, {})).status).toBe(200);
    await publish(SHA_A);

    const before = await dump(DECISION_TABLES);
    const hiddenBefore = JSON.stringify(
      (await worker.db.prepare("SELECT id, display_name, hidden FROM diver ORDER BY id").all())
        .results,
    );
    const sourceBefore = await worker.db
      .prepare("SELECT url, fetched_at FROM source_file WHERE id = ?")
      .bind(SHA_A)
      .first<{ url: string; fetched_at: string }>();
    // The old parse had no sex evidence for CALQUE, ZO (first event only).
    expect(
      (
        await worker.db.prepare("SELECT sex FROM diver WHERE id = ?").bind(zo.diver_id).first<{
          sex: string;
        }>()
      )?.sex,
    ).toBe("X");

    const res = await post(SHA_A, fresh(), {
      version: "1.1.0",
      reread: true,
      fetchedAt: "2099-01-01T00:00:00Z",
      url: "https://other.example.org/x.pdf",
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { status: string; operation: string; rowsWritten: number };
    expect(body).toMatchObject({ status: "ingested", operation: "reread" });
    expect(body.rowsWritten).toBeGreaterThan(0);

    // Old rows are gone, new ones carry the new parse under the same meet id and slug.
    expect(await count("meet")).toBe(1);
    expect(await count("event")).toBe(2);
    expect(await count("event", `substr(id, 1, 71) = '${SHA_A}:event:'`)).toBe(2);
    expect(await count("entry")).toBe(6);
    expect(await count("dive")).toBe(6);
    const first = await worker.db
      .prepare("SELECT sex FROM event WHERE meet_id = ? AND source_ordinal = 0")
      .bind(`${SHA_A}:meet`)
      .first<{ sex: string }>();
    expect(first?.sex).toBe("F");
    expect(
      (
        await worker.db.prepare("SELECT sex FROM diver WHERE id = ?").bind(zo.diver_id).first<{
          sex: string;
        }>()
      )?.sex,
    ).toBe("F");

    const meetRow = await worker.db
      .prepare("SELECT slug, published, source_file_id, results_fingerprint FROM meet")
      .first<{
        slug: string;
        published: number;
        source_file_id: string;
        results_fingerprint: string;
      }>();
    expect(meetRow).toMatchObject({ slug: SHA_A, published: 1, source_file_id: SHA_A });
    expect(meetRow?.results_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const source = await worker.db
      .prepare("SELECT url, fetched_at, parser_version FROM source_file WHERE id = ?")
      .bind(SHA_A)
      .first<{ url: string; fetched_at: string; parser_version: string }>();
    expect(source).toEqual({ ...sourceBefore, parser_version: "1.1.0" });

    // Divers, aliases, clubs, hidden flags and merge decisions are untouched.
    expect(await dump(DECISION_TABLES)).toBe(before);
    expect(
      JSON.stringify(
        (await worker.db.prepare("SELECT id, display_name, hidden FROM diver ORDER BY id").all())
          .results,
      ),
    ).toBe(hiddenBefore);

    // The same version again, even with a different body, writes nothing; an older one too.
    const settled = await dump(ALL_TABLES);
    const different = fresh();
    different.events[0].entries[0].total += 5;
    for (const version of ["1.1.0", "1.0.5", "1.0.0"]) {
      const skipped = await post(SHA_A, different, { version, reread: true });
      expect(skipped.status).toBe(200);
      expect(await skipped.json()).toEqual({ status: "skipped", sha256: SHA_A, rowsWritten: 0 });
    }
    const ordinary = await post(SHA_A, different, { version: "1.2.0" });
    expect(ordinary.status).toBe(200);
    expect(await dump(ALL_TABLES)).toBe(settled);
  });

  // A booklet whose printed `from` name reads `to` everywhere.
  const renamed = (from: string, to: string): ParsedBooklet => {
    const booklet = fresh();
    for (const event of booklet.events) {
      for (const entry of event.entries) {
        entry.divers = entry.divers.map((name) => (name === from ? to : name));
      }
    }
    return booklet;
  };
  const flagsOf = async (normalized: string) => {
    const alias = await aliasOf(normalized);
    return worker.db
      .prepare("SELECT hidden, hidden_by_reread FROM diver WHERE id = ?")
      .bind(alias.diver_id)
      .first<{ hidden: number; hidden_by_reread: number }>();
  };
  interface RereadStatus {
    hiddenByReread: Array<{
      id: string;
      displayName: string;
      meets: Array<{ slug: string; name: string }>;
    }>;
  }
  const rereadStatus = async () => {
    const token = await jwtIssuer.signToken({ email: "owner@example.com" });
    const res = await worker.fetch("/admin/api/status", {
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(res.status).toBe(200);
    const body: RereadStatus = await res.json();
    return body.hiddenByReread;
  };

  test("a re-read that renames a hidden diver creates the new diver hidden and flagged", async () => {
    expect((await post(SHA_A, fresh(), { version: "1.0.0" })).status).toBe(201);
    await publish(SHA_A);
    const zo = await aliasOf("CALQUE, ZO");
    expect((await adminPost(`/admin/api/divers/${zo.diver_id}/hide`, {})).status).toBe(200);

    const res = await post(SHA_A, renamed("CALQUE, Zo", "CALQUE, Zora"), {
      version: "1.1.0",
      reread: true,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ operation: "reread" });

    expect(await flagsOf("CALQUE, ZORA")).toEqual({ hidden: 1, hidden_by_reread: 1 });
    expect(await flagsOf("CALQUE, ZO")).toEqual({ hidden: 1, hidden_by_reread: 0 });

    const headers = await viewer();
    for (const path of [`/meets/${SHA_A}`, `/meets/${SHA_A}/0`, "/athletes/index.json"]) {
      const page = await worker.fetch(path, { headers });
      expect(page.status).toBe(200);
      expect((await page.text()).toLowerCase()).not.toContain("zora");
    }
    // The search page echoes the query, so it is checked for its empty result instead.
    const search = await worker.fetch("/athletes?q=zora", { headers });
    expect(await search.text()).toContain("Aucun athlète trouvé.");
    const api = await worker.fetch("/api/v1/athletes?q=zora", { headers });
    const apiBody: { athletes: unknown[] } = await api.json();
    expect(apiBody.athletes).toEqual([]);
    const eventHtml = await (await worker.fetch(`/meets/${SHA_A}/0`, { headers })).text();
    expect(eventHtml).toContain("FICTIF");

    const listed = await rereadStatus();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: (await aliasOf("CALQUE, ZORA")).diver_id,
      displayName: "CALQUE, Zora",
    });
    expect(listed[0].meets).toEqual([{ slug: SHA_A, name: "Rencontre Test 2026" }]);
  });

  test("a re-read that renames a diver in a meet with nobody hidden shows the new diver", async () => {
    expect((await post(SHA_A, fresh(), { version: "1.0.0" })).status).toBe(201);
    await publish(SHA_A);
    expect(
      (await post(SHA_A, renamed("CALQUE, Zo", "CALQUE, Zora"), { version: "1.1.0", reread: true }))
        .status,
    ).toBe(201);
    expect(await flagsOf("CALQUE, ZORA")).toEqual({ hidden: 0, hidden_by_reread: 0 });
    const eventHtml = await (
      await worker.fetch(`/meets/${SHA_A}/0`, { headers: await viewer() })
    ).text();
    expect(eventHtml).toContain("CALQUE, Zora");
    expect(await rereadStatus()).toEqual([]);
  });

  test("a re-read that adds a name to a meet holding a hidden diver hides the new diver", async () => {
    expect((await post(SHA_A, fresh(), { version: "1.0.0" })).status).toBe(201);
    await publish(SHA_A);
    const zo = await aliasOf("CALQUE, ZO");
    expect((await adminPost(`/admin/api/divers/${zo.diver_id}/hide`, {})).status).toBe(200);

    const added = fresh();
    const extra = structuredClone(added.events[0].entries[0]);
    extra.divers = ["NOUVEAU, Alex"];
    extra.rank = 6;
    added.events[0].entries.push(extra);
    expect((await post(SHA_A, added, { version: "1.1.0", reread: true })).status).toBe(201);

    expect(await flagsOf("NOUVEAU, ALEX")).toEqual({ hidden: 1, hidden_by_reread: 1 });
    expect(await flagsOf("CALQUE, ZO")).toEqual({ hidden: 1, hidden_by_reread: 0 });
    const listed = await rereadStatus();
    expect(listed.map((d) => d.displayName)).toEqual(["NOUVEAU, Alex"]);
  });

  test("a re-read that merges two meets, one holding a hidden diver, creates and flags no diver", async () => {
    await seedLegacyPair();
    const zo = await aliasOf("CALQUE, ZO");
    expect((await adminPost(`/admin/api/divers/${zo.diver_id}/hide`, {})).status).toBe(200);
    await publish(SHA_B);
    const divers = () =>
      worker.db.prepare("SELECT id, hidden, hidden_by_reread FROM diver ORDER BY id").all();
    const before = JSON.stringify((await divers()).results);
    const countBefore = await count("diver");

    expect((await post(SHA_A, fresh(), { version: "1.1.0", reread: true })).status).toBe(201);
    expect((await post(SHA_B, shifted(fresh()), { version: "1.1.0", reread: true })).status).toBe(
      201,
    );
    expect(await count("meet")).toBe(1);
    expect(await count("diver")).toBe(countBefore);
    expect(JSON.stringify((await divers()).results)).toBe(before);
    expect(await rereadStatus()).toEqual([]);
  });

  test("a tier-marked club is stored without its tier and a merge of it can still be undone", async () => {
    // The booklet that prints the tier comes first: the club must not be named after it.
    const tiered = fresh();
    for (const event of tiered.events) {
      for (const entry of event.entries) {
        if (entry.club === "ESPCLUBX") entry.club = "T1 ESPCLUBX";
      }
    }
    expect((await post(SHA_A, tiered, { version: "1.0.0" })).status).toBe(201);
    const clubs = await worker.db
      .prepare("SELECT id, code, name FROM club WHERE code IN ('CLUBX', 'ESPCLUBX', 'T1 ESPCLUBX')")
      .all<{ id: string; code: string; name: string }>();
    expect(clubs.results.map((club) => club.name).sort()).toEqual(["CLUBX", "ESPCLUBX"]);
    const id = (code: string) => clubs.results.find((club) => club.code === code)?.id;
    const printed = () =>
      count("entry", `raw_club = 'T1 ESPCLUBX' AND club_id = '${id("ESPCLUBX")}'`);
    const joined = await printed();
    expect(joined).toBeGreaterThan(0);

    expect(
      (
        await adminPost("/admin/api/clubs/merge", {
          fromClubId: id("ESPCLUBX"),
          toClubId: id("CLUBX"),
        })
      ).status,
    ).toBe(200);
    const record = await worker.db
      .prepare("SELECT id FROM club_merge_undo WHERE from_club_id = ?")
      .bind(id("ESPCLUBX") ?? "")
      .first<{ id: number }>();
    expect((await adminPost(`/admin/api/club-merges/${record?.id}/undo`, {})).status).toBe(200);
    expect(await printed()).toBe(joined);
  });

  test("a merge of a club left with its tier in the name can be undone", async () => {
    // The older reading left a club named `T1 ESPCLUBX` holding one result; the newer one stores
    // the same print under `ESPCLUBX`.
    const tiered = fresh();
    for (const event of tiered.events) {
      for (const entry of event.entries) {
        if (entry.club === "ESPCLUBX") entry.club = "T1 ESPCLUBX";
      }
    }
    expect((await post(SHA_A, tiered, { version: "1.0.0" })).status).toBe(201);
    const bare = await worker.db
      .prepare("SELECT id FROM club WHERE code = 'ESPCLUBX'")
      .first<{ id: string }>();
    await worker.db
      .prepare("INSERT INTO club (id, code, name) VALUES ('old-tier', 'T1 ESPCLUBX', 'Old')")
      .run();
    await worker.db
      .prepare(
        "INSERT INTO club_alias (club_id, raw_code, normalized) VALUES ('old-tier', 'T1 ESPCLUBX', 'T1 ESPCLUBX')",
      )
      .run();
    await worker.db
      .prepare(
        "UPDATE entry SET club_id = 'old-tier', raw_club = 'T1 ESPCLUBX' WHERE id = (SELECT id FROM entry WHERE raw_club = 'CLUBX' LIMIT 1)",
      )
      .run();

    expect(
      (await adminPost("/admin/api/clubs/merge", { fromClubId: "old-tier", toClubId: bare?.id }))
        .status,
    ).toBe(200);
    const record = await worker.db
      .prepare("SELECT id FROM club_merge_undo WHERE from_club_id = 'old-tier'")
      .first<{ id: number }>();
    expect((await adminPost(`/admin/api/club-merges/${record?.id}/undo`, {})).status).toBe(200);
    expect(await count("entry", "club_id = 'old-tier'")).toBe(1);
  });

  test("a club merge undo survives a re-read of the same booklet and is refused once a re-read adds a result under the source club's code", async () => {
    expect((await post(SHA_A, fresh(), { version: "1.0.0" })).status).toBe(201);
    const clubIdOf = async (code: string) =>
      (
        await worker.db
          .prepare("SELECT id FROM club WHERE code = ?")
          .bind(code)
          .first<{ id: string }>()
      )?.id;
    const clubX = await clubIdOf("CLUBX");
    const esp = await clubIdOf("ESPCLUBX");
    const recordId = async () =>
      (
        await worker.db
          .prepare("SELECT id FROM club_merge_undo WHERE from_club_id = ?")
          .bind(esp ?? "")
          .first<{ id: number }>()
      )?.id;
    const espClubs = async () =>
      (
        await worker.db
          .prepare("SELECT club_id FROM entry WHERE raw_club = 'ESPCLUBX' ORDER BY id")
          .all<{ club_id: string }>()
      ).results.map((r) => r.club_id);

    expect(
      (await adminPost("/admin/api/clubs/merge", { fromClubId: esp, toClubId: clubX })).status,
    ).toBe(200);
    expect((await post(SHA_A, fresh(), { version: "1.1.0", reread: true })).status).toBe(201);
    expect((await adminPost(`/admin/api/club-merges/${await recordId()}/undo`, {})).status).toBe(
      200,
    );
    expect(await espClubs()).toEqual([esp]);

    expect(
      (await adminPost("/admin/api/clubs/merge", { fromClubId: esp, toClubId: clubX })).status,
    ).toBe(200);
    const second = await recordId();
    const added = fresh();
    const event = added.events.find((e) => e.entries.some((entry) => entry.club === "ESPCLUBX"));
    if (!event) throw new Error("fixture has no ESPCLUBX entry");
    const sourceEntry = event.entries.find((entry) => entry.club === "ESPCLUBX");
    if (!sourceEntry) throw new Error("fixture has no ESPCLUBX entry");
    const extra = structuredClone(sourceEntry);
    extra.divers = ["NOUVEAU, Alex"];
    extra.rank = event.entries.length + 1;
    event.entries.push(extra);
    expect((await post(SHA_A, added, { version: "1.2.0", reread: true })).status).toBe(201);

    const undoRes = await adminPost(`/admin/api/club-merges/${second}/undo`, {});
    const status = undoRes.status;
    const body = (await undoRes.json()) as { error: string; code: string };
    expect(status).toBe(409);
    expect(body).toEqual({
      error: "Results of these clubs changed since the merge; it can no longer be undone",
      code: "club_undo_rows_changed",
    });
    expect(
      await worker.db
        .prepare("SELECT id FROM club WHERE id = ?")
        .bind(esp ?? "")
        .first(),
    ).toBeNull();
    expect(await recordId()).toBe(second);
    expect(await espClubs()).toEqual([clubX, clubX]);
    console.log(
      `CHECK A2 status=${status} code=${body.code} error=${body.error} | page fr=${ADMIN_TEXT.fr.conflictClubUndoRowsChanged} | page en=${ADMIN_TEXT.en.conflictClubUndoRowsChanged}`,
    );
  });

  test("migration 0005 empties the results, keeps every decision, and a re-read restores the meet", async () => {
    // A database at schema 0004, the shape production has before 0005.
    await worker.dispose();
    worker = await createTestWorker({
      ingestToken: "r2-ingest-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
      migrationsThrough: "0004_visitor_team_handstand.sql",
    });
    // 0006, 0007 and 0008 only add tables and a column, but the merge and the diver page below
    // read diver_merge, the merge writes diver_merge_undo, the re-read reads meet.edited, and
    // every ingest request writes ingest_log. 0011 only adds `data_version.results_version` and 0012
    // `meet.dates_from_print`, which every ingest and merge writes. 0013 only adds the
    // `results_change` table, which every ingest and merge fills. 0017 only adds
    // `club_merge_undo`, which the club merge below writes. 0018 only adds
    // `diver_alias.unmatched`, which every ingest writes. 0020 adds the province columns every
    // ingest writes. 0024 adds `data_fix_log`, which every /admin publish writes; with no row
    // stored yet its fixes change nothing.
    await applyMigration(worker.db, "0018_diver_alias_unmatched.sql");
    await applyMigration(worker.db, "0006_calendar_diver_merge.sql");
    await applyMigration(worker.db, "0007_admin_edits.sql");
    await applyMigration(worker.db, "0008_ingest_log.sql");
    await applyMigration(worker.db, "0009_data_version.sql");
    await applyMigration(worker.db, "0011_results_version.sql");
    await applyMigration(worker.db, "0012_dates_from_print.sql");
    await applyMigration(worker.db, "0013_results_change.sql");
    await applyMigration(worker.db, "0014_hidden_by_reread.sql");
    await applyMigration(worker.db, "0016_ingest_write_budget.sql");
    await applyMigration(worker.db, "0017_club_merge_undo.sql");
    await applyMigration(worker.db, "0020_province.sql");
    await applyMigration(worker.db, "0024_booklet_data_fixes.sql");
    const eventSql = async () =>
      (
        await worker.db
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'event'")
          .first<{ sql: string }>()
      )?.sql ?? "";
    expect(await eventSql()).toContain("'handstand'");

    expect((await post(SHA_A, fresh(), { version: "1.2.0" })).status).toBe(201);
    const elodie = await aliasOf("FICTIF, ELODIE");
    const elodi = await aliasOf("FICTIF, ELODI");
    const zoe = await aliasOf("CALQUE, ZOE");
    const zo = await aliasOf("CALQUE, ZO");
    const pair = (a: { id: string }, b: { id: string }) =>
      a.id < b.id
        ? { aliasA: a.id, aliasB: b.id, score: 1 }
        : { aliasA: b.id, aliasB: a.id, score: 1 };
    const candRes = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: ingestHeaders,
      body: JSON.stringify({ candidates: [pair(elodie, elodi), pair(zoe, zo)] }),
    });
    expect(((await candRes.json()) as { inserted: number }).inserted).toBe(2);
    const candidateFor = async (a: { id: string }, b: { id: string }) =>
      (
        await worker.db
          .prepare(
            "SELECT id FROM merge_candidate WHERE alias_a IN (?1, ?2) AND alias_b IN (?1, ?2)",
          )
          .bind(a.id, b.id)
          .first<{ id: string }>()
      )?.id;
    expect(
      (
        await adminPost(`/admin/api/candidates/${await candidateFor(elodie, elodi)}/merge`, {
          keepDiverId: elodie.diver_id,
        })
      ).status,
    ).toBe(200);
    expect(
      (await adminPost(`/admin/api/candidates/${await candidateFor(zoe, zo)}/reject`, {})).status,
    ).toBe(200);
    expect((await adminPost(`/admin/api/divers/${zo.diver_id}/hide`, {})).status).toBe(200);
    const clubId = async (code: string) =>
      (
        await worker.db
          .prepare("SELECT id FROM club WHERE code = ?")
          .bind(code)
          .first<{ id: string }>()
      )?.id;
    const clubX = await clubId("CLUBX");
    expect(
      (
        await adminPost("/admin/api/clubs/merge", {
          fromClubId: await clubId("ESPCLUBX"),
          toClubId: clubX,
        })
      ).status,
    ).toBe(200);
    await publish(SHA_A);

    const RESULT_TABLES = ["event", "entry", "entry_diver", "dive"];
    const KEPT_TABLES = [
      "meet_source",
      "diver",
      "diver_alias",
      "club",
      "club_alias",
      "merge_candidate",
    ];
    const meetAndFile = async () =>
      JSON.stringify({
        meet: (
          await worker.db
            .prepare(
              "SELECT id, slug, name, city, venue, start_date, end_date, level, source_file_id, published FROM meet ORDER BY id",
            )
            .all()
        ).results,
        source_file: (
          await worker.db
            .prepare(
              "SELECT id, url, sha256, fetched_at, kind, status, raw_key, problems FROM source_file ORDER BY id",
            )
            .all()
        ).results,
      });
    const resultCounts = async () => Promise.all(RESULT_TABLES.map((table) => count(table)));
    const keptBefore = await dump(KEPT_TABLES);
    const meetAndFileBefore = await meetAndFile();
    const countsBefore = await resultCounts();
    expect(countsBefore.every((n) => n > 0)).toBe(true);

    await applyMigration(worker.db, "0005_reload_results.sql");
    // The pages read below are today's, which read the short-name switch.
    await applyMigration(worker.db, "0022_short_names.sql");

    // The four results tables are empty and have no value list on apparatus or round.
    expect(await resultCounts()).toEqual([0, 0, 0, 0]);
    expect(await eventSql()).not.toContain("'handstand'");
    // Meets (with publication), files, divers (with hidden flags), aliases, clubs, club aliases
    // and merge decisions are kept; only the two reload markers change.
    expect(await dump(KEPT_TABLES)).toBe(keptBefore);
    expect(await meetAndFile()).toBe(meetAndFileBefore);
    expect(await count("meet", "published = 1")).toBe(1);
    expect(await count("meet", "results_fingerprint IS NULL")).toBe(1);
    expect(await count("source_file", "parser_version = '0.0.0'")).toBe(1);
    expect(await count("diver", `id = '${zo.diver_id}' AND hidden = 1`)).toBe(1);
    const emptyMeet = await worker.fetch(`/meets/${SHA_A}`, { headers: await viewer() });
    expect(emptyMeet.status).toBe(200);
    expect(await emptyMeet.text()).not.toContain(`/meets/${SHA_A}/0"`);

    // The re-read of the stored booklet writes its results again under the same meet.
    const res = await post(SHA_A, fresh(), { version: "1.3.0", reread: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ status: "ingested", operation: "reread" });
    expect(await resultCounts()).toEqual(countsBefore);
    expect(await count("meet", "published = 1 AND results_fingerprint IS NOT NULL")).toBe(1);
    expect(await count("source_file", "parser_version = '1.3.0'")).toBe(1);
    const restoredMeet = await worker.fetch(`/meets/${SHA_A}`, { headers: await viewer() });
    expect(await restoredMeet.text()).toContain(`/meets/${SHA_A}/0"`);

    // The decisions still hold: same rows, the merged spelling counts for the kept diver, the
    // merged club's entries point at the kept club, and the hidden diver stays hidden.
    expect(await dump(KEPT_TABLES)).toBe(keptBefore);
    expect(
      await count(
        "entry_diver",
        `alias_id IN ('${elodie.id}', '${elodi.id}') AND diver_id <> '${elodie.diver_id}'`,
      ),
    ).toBe(0);
    expect(await count("entry_diver", `alias_id = '${elodi.id}'`)).toBeGreaterThan(0);
    expect(await count("entry", "raw_club = 'ESPCLUBX'")).toBeGreaterThan(0);
    expect(await count("entry", `raw_club = 'ESPCLUBX' AND club_id IS NOT '${clubX}'`)).toBe(0);
    expect(
      (await worker.fetch(`/athletes/${zo.diver_id}`, { headers: await viewer() })).status,
    ).toBe(404);
  });

  test("migration 0010 keeps every merge snapshot, and a merge made before it can still be undone", async () => {
    // A database at schema 0009, the shape production has before 0010.
    await worker.dispose();
    worker = await createTestWorker({
      ingestToken: "r2-ingest-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
      migrationsThrough: "0009_data_version.sql",
    });
    // 0011 only adds a column to data_version, 0012 one to meet and 0013 the `results_change` table;
    // the ingest and merge below write all three. 0017 only adds `club_merge_undo`, which the
    // state list below reads. 0018 only adds `diver_alias.unmatched`, which every ingest writes.
    await applyMigration(worker.db, "0018_diver_alias_unmatched.sql");
    await applyMigration(worker.db, "0011_results_version.sql");
    await applyMigration(worker.db, "0012_dates_from_print.sql");
    await applyMigration(worker.db, "0013_results_change.sql");
    await applyMigration(worker.db, "0014_hidden_by_reread.sql");
    await applyMigration(worker.db, "0016_ingest_write_budget.sql");
    await applyMigration(worker.db, "0017_club_merge_undo.sql");
    await applyMigration(worker.db, "0020_province.sql");
    expect((await post(SHA_A, fresh(), { version: "1.2.0" })).status).toBe(201);
    const zoe = await aliasOf("CALQUE, ZOE");
    const zo = await aliasOf("CALQUE, ZO");
    const [aliasA, aliasB] = zoe.id < zo.id ? [zoe.id, zo.id] : [zo.id, zoe.id];
    const candRes = await worker.fetch("/api/ingest/candidates", {
      method: "POST",
      headers: ingestHeaders,
      body: JSON.stringify({ candidates: [{ aliasA, aliasB, score: 1 }] }),
    });
    expect(((await candRes.json()) as { inserted: number }).inserted).toBe(1);
    const candidate = await worker.db
      .prepare("SELECT id FROM merge_candidate WHERE alias_a = ? AND alias_b = ?")
      .bind(aliasA, aliasB)
      .first<{ id: string }>();
    expect(
      (
        await adminPost(`/admin/api/candidates/${candidate?.id}/merge`, {
          keepDiverId: zoe.diver_id,
        })
      ).status,
    ).toBe(200);
    const undoRows = async () =>
      (await worker.db.prepare("SELECT id, candidate_id FROM diver_merge_undo").all()).results;
    const before = await undoRows();
    expect(before).toHaveLength(1);

    await applyMigration(worker.db, "0010_hand_merge_undo.sql");
    // 0023 adds `diver_split`, which an undo reads.
    await applyMigration(worker.db, "0023_province_links.sql");

    expect(await undoRows()).toEqual(before);
    expect(
      (
        await worker.db
          .prepare(
            "SELECT \"notnull\" AS n FROM pragma_table_info('diver_merge_undo') WHERE name = 'candidate_id'",
          )
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
    const stored = await worker.db
      .prepare("SELECT id FROM diver_merge_undo")
      .first<{ id: number }>();
    const id = stored?.id;
    const ownerRead = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "owner@example.com" }),
    };
    const state = (await (
      await worker.fetch("/admin/api/state", { headers: ownerRead })
    ).json()) as { merges: Array<{ id: number }> };
    expect(state.merges.map((m) => m.id)).toContain(id);
    const undone = await adminPost(`/admin/api/merges/${id}/undo`, {});
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ status: "undone" });
  });

  test("a re-read of an unknown hash or with malformed fields is refused", async () => {
    expect((await post(SHA_A, fresh(), { reread: true })).status).toBe(409);
    expect(await count("source_file")).toBe(0);
    expect((await post(SHA_A, fresh(), { reread: "yes" })).status).toBe(400);
    expect((await post(SHA_A, fresh(), { version: "banana" })).status).toBe(400);
    expect((await post(SHA_A, fresh(), { version: "1.0" })).status).toBe(400);
  });

  test("a meet dated from print stamps is stored with its dates; a flag that is not true is refused", async () => {
    const stamped = fresh();
    stamped.meet = {
      ...stamped.meet,
      startDate: "2026-03-14",
      endDate: "2026-03-16",
      datesFromPrintStamps: true,
    };
    expect((await post(SHA_A, stamped)).status).toBe(201);
    expect(
      await worker.db
        .prepare("SELECT start_date, end_date FROM meet WHERE id = ?")
        .bind(`${SHA_A}:meet`)
        .first(),
    ).toEqual({ start_date: "2026-03-14", end_date: "2026-03-16" });

    for (const flag of [false, "yes"]) {
      const bad = structuredClone(stamped);
      (bad.meet as unknown as Record<string, unknown>).datesFromPrintStamps = flag;
      const res = await post(SHA_B, bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: "meet.datesFromPrintStamps must be true when present",
      });
    }
    expect(await count("source_file")).toBe(1);
  });

  test("two print-stamp exports of the same results printed on different days share one meet", async () => {
    const printedOn = (startDate: string, endDate: string): ParsedBooklet => {
      const booklet = fresh();
      booklet.meet = { ...booklet.meet, startDate, endDate, datesFromPrintStamps: true };
      return booklet;
    };
    expect((await post(SHA_A, printedOn("2026-03-14", "2026-03-16"))).status).toBe(201);

    const res = await post(SHA_B, printedOn("2026-04-14", "2026-04-16"), {
      url: "https://www.plongeon.qc.ca/s/b.pdf",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ status: "ingested", operation: "linked" });
    expect(await count("source_file")).toBe(2);
    expect(await count("meet")).toBe(1);
    expect(await count("meet_source", `meet_id = '${SHA_A}:meet'`)).toBe(2);
    expect(
      await worker.db
        .prepare("SELECT start_date, end_date FROM meet WHERE id = ?")
        .bind(`${SHA_A}:meet`)
        .first(),
    ).toEqual({ start_date: "2026-03-14", end_date: "2026-03-16" });
  });

  test("the state endpoint reports every file's parser version", async () => {
    await post(SHA_A, legacy(), { version: "1.0.0" });
    const res = await worker.fetch("/api/ingest/state", { headers: ingestHeaders });
    const state = (await res.json()) as {
      files: Array<{ sha256: string; url: string; parser_version: string }>;
    };
    expect(state.files).toEqual([
      { sha256: SHA_A, url: `https://diving.ca/${SHA_A.slice(0, 8)}.pdf`, parser_version: "1.0.0" },
    ]);
  });

  test("identical results from another file become a second source of the same meet", async () => {
    expect((await post(SHA_A, fresh())).status).toBe(201);
    const stateBefore = (await (
      await worker.fetch("/api/ingest/state", { headers: ingestHeaders })
    ).json()) as { observations: unknown[] };
    const resultsBefore = await dump([
      "event",
      "entry",
      "entry_diver",
      "dive",
      "diver",
      "diver_alias",
    ]);

    const res = await post(SHA_B, shifted(fresh()), { url: "https://www.plongeon.qc.ca/s/b.pdf" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ status: "ingested", operation: "linked" });
    expect(await count("source_file")).toBe(2);
    expect(await count("meet")).toBe(1);
    expect(await count("meet_source", `meet_id = '${SHA_A}:meet'`)).toBe(2);
    expect(await dump(["event", "entry", "entry_diver", "dive", "diver", "diver_alias"])).toBe(
      resultsBefore,
    );
    const stateAfter = (await (
      await worker.fetch("/api/ingest/state", { headers: ingestHeaders })
    ).json()) as { observations: unknown[] };
    expect(stateAfter.observations).toEqual(stateBefore.observations);

    // Posting that second file again is an ordinary skip.
    const again = await post(SHA_B, shifted(fresh()));
    expect(await again.json()).toEqual({ status: "skipped", sha256: SHA_B, rowsWritten: 0 });

    await publish(SHA_A);
    const headers = await viewer();
    const page = await worker.fetch(`/meets/${SHA_A}`, { headers });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(`https://diving.ca/${SHA_A.slice(0, 8)}.pdf`);
    expect(html).not.toContain("www.plongeon.qc.ca/s/b.pdf");
    for (const suffix of ["", "/0", "/0/1"]) {
      const old = await worker.fetch(`/meets/${SHA_B}${suffix}?sex=F`, {
        headers,
        redirect: "manual",
      });
      expect(old.status).toBe(301);
      expect(old.headers.get("location")).toBe(`/meets/${SHA_A}${suffix}?sex=F`);
    }
  });

  const seedLegacyPair = async () => {
    expect(
      (
        await post(SHA_A, legacy(), {
          version: "1.0.0",
          fetchedAt: "2026-03-01T00:00:00Z",
          url: "https://diving.ca/a.pdf",
        })
      ).status,
    ).toBe(201);
    const other = legacy();
    other.events[0].entries[0].total += 1;
    expect(
      (
        await post(SHA_B, other, {
          version: "1.0.0",
          fetchedAt: "2026-03-05T00:00:00Z",
          url: "https://www.plongeon.qc.ca/s/b.pdf",
        })
      ).status,
    ).toBe(201);
    // Legacy meets have no fingerprint yet.
    await worker.db.prepare("UPDATE meet SET results_fingerprint = NULL").run();
  };

  test("two legacy meets that read equal merge into the older one with publication kept", async () => {
    await seedLegacyPair();
    await publish(SHA_B);

    const first = await post(SHA_A, fresh(), { version: "1.1.0", reread: true });
    expect(first.status).toBe(201);
    expect(await count("meet")).toBe(2);
    const second = await post(SHA_B, shifted(fresh()), { version: "1.1.0", reread: true });
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({ operation: "reread" });

    const meets = await worker.db
      .prepare("SELECT id, slug, published, source_file_id FROM meet")
      .all<{ id: string; slug: string; published: number; source_file_id: string }>();
    expect(meets.results).toEqual([
      { id: `${SHA_A}:meet`, slug: SHA_A, published: 1, source_file_id: SHA_B },
    ]);
    expect(await count("meet_source", `meet_id = '${SHA_A}:meet'`)).toBe(2);
    expect(await count("event")).toBe(2);
    expect(await count("event", `substr(id, 1, 71) = '${SHA_A}:event:'`)).toBe(2);
    expect(await count("entry")).toBe(6);
    expect(await count("dive")).toBe(6);
    expect(await count("source_file", "parser_version = '1.1.0'")).toBe(2);

    const headers = await viewer();
    const canonical = await worker.fetch(`/meets/${SHA_A}`, { headers });
    expect(canonical.status).toBe(200);
    // The displayed result set came from the second file, so its original is the one linked.
    expect(await canonical.text()).toContain("www.plongeon.qc.ca/s/b.pdf");
    const old = await worker.fetch(`/meets/${SHA_B}/1?x=1`, { headers, redirect: "manual" });
    expect(old.status).toBe(301);
    expect(old.headers.get("location")).toBe(`/meets/${SHA_A}/1?x=1`);
    const state = (await (
      await worker.fetch("/api/ingest/state", { headers: ingestHeaders })
    ).json()) as { observations: Array<{ sourceFileId: string }> };
    expect(new Set(state.observations.map((o) => o.sourceFileId))).toEqual(new Set([SHA_B]));
  });

  /** The mark migration 0031 gave an Ontario meet stored unpublished, or a data fix a second copy. */
  const mark = async (sha: string, fix: "owner" | "0024") => {
    await worker.db
      .prepare("INSERT INTO data_fix_log (fix, kind, id, old, new) VALUES (?1, 'hide', ?2, ?3, 0)")
      .bind(fix, `${sha}:meet`, fix === "owner" ? 0 : 1)
      .run();
  };
  /** The re-read that makes the two seeded meets one; returns what it warned. */
  const mergePair = async () => {
    await post(SHA_A, fresh(), { version: "1.1.0", reread: true });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await storeBookletAtomic(
        worker.db,
        {
          url: "https://www.plongeon.qc.ca/s/b.pdf",
          sha256: SHA_B,
          fetchedAt: "2026-03-05T00:00:00Z",
          parserVersion: "1.1.0",
        },
        shifted(fresh()),
        { reread: true },
      );
      return warn.mock.calls.map(([line]) => String(line));
    } finally {
      warn.mockRestore();
    }
  };
  const meetStates = async () =>
    (await worker.db.prepare("SELECT id, published FROM meet").all()).results;

  test.each([
    ["the kept meet", [SHA_A, SHA_B], null, SHA_A],
    ["the dropped meet", [SHA_A, SHA_B], null, SHA_B],
    ["a meet held for Ontario, then unpublished by hand", [SHA_A], SHA_B, SHA_B],
    ["the kept meet over a hold on the other, neither public", [], SHA_B, SHA_A],
  ])("a merge keeps the owner's unpublish of %s", async (_, shown, held, hidden) => {
    await seedLegacyPair();
    for (const sha of shown) await publish(sha);
    if (held !== null) await mark(held, "owner");
    expect(
      (await adminPost(`/admin/api/meets/${hidden}/publish`, { published: false })).status,
    ).toBe(200);
    const warned = await mergePair();
    expect(await meetStates()).toEqual([{ id: `${SHA_A}:meet`, published: 0 }]);
    // The person's mark stays with the kept meet, over a hold on the other one.
    expect(
      (await worker.db.prepare("SELECT id, old FROM data_fix_log WHERE fix = 'owner'").all())
        .results,
    ).toContainEqual({ id: `${SHA_A}:meet`, old: "1" });
    expect(warned).toEqual(
      shown.some((sha) => sha !== hidden) ? [expect.stringContaining(SHA_A)] : [],
    );
    const page = await worker.fetch(`/meets/${SHA_A}`, {
      headers: await viewer(),
      redirect: "manual",
    });
    expect(page.status).toBe(404);
  });

  test.each([
    ["the Ontario hold", "owner", SHA_A],
    ["the Ontario hold", "owner", SHA_B],
    ["a second copy's mark", "0024", SHA_A],
    ["a second copy's mark", "0024", SHA_B],
  ] as const)("a public meet stays public when merged with %s (%s) on %s", async (_, fix, marked) => {
    await seedLegacyPair();
    await publish(marked === SHA_A ? SHA_B : SHA_A);
    await mark(marked, fix);
    expect(await mergePair()).toEqual([]);
    expect(await meetStates()).toEqual([{ id: `${SHA_A}:meet`, published: 1 }]);
  });

  test("merged meets that were never published stay inaccessible under every URL", async () => {
    await seedLegacyPair();
    await post(SHA_A, fresh(), { version: "1.1.0", reread: true });
    await post(SHA_B, shifted(fresh()), { version: "1.1.0", reread: true });
    expect(await count("meet")).toBe(1);
    expect(await count("meet", "published = 1")).toBe(0);
    const headers = await viewer();
    for (const sha of [SHA_A, SHA_B]) {
      expect((await worker.fetch(`/meets/${sha}`, { headers, redirect: "manual" })).status).toBe(
        404,
      );
      expect((await worker.fetch(`/meets/${sha}/0`, { headers, redirect: "manual" })).status).toBe(
        404,
      );
    }
  });

  const editMeet = (sha: string) =>
    adminPost(`/admin/api/meets/${sha}/edit`, {
      name: "Rencontre Démo 2026",
      venue: "Piscine Exemple",
      city: "Ville-Exemple",
      startDate: "2026-03-07",
      endDate: "2026-03-08",
      level: "regional",
    });
  const EDITED = {
    name: "Rencontre Démo 2026",
    venue: "Piscine Exemple",
    city: "Ville-Exemple",
    start_date: "2026-03-07",
    end_date: "2026-03-08",
    level: "regional",
    edited: 1,
  };
  const meetRows = async () =>
    (
      await worker.db
        .prepare(
          "SELECT id, name, venue, city, start_date, end_date, level, edited, source_file_id, results_fingerprint FROM meet ORDER BY id",
        )
        .all<Record<string, unknown>>()
    ).results;

  test("a re-read with new results keeps an edited meet's name, venue and dates", async () => {
    expect((await post(SHA_A, legacy(), { version: "1.0.0" })).status).toBe(201);
    expect((await editMeet(SHA_A)).status).toBe(200);
    const [before] = await meetRows();

    const reread = await post(SHA_A, fresh(), { version: "1.1.0", reread: true });
    expect(reread.status).toBe(201);
    expect(await reread.json()).toMatchObject({ operation: "reread" });

    const rows = await meetRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...EDITED, source_file_id: SHA_A });
    expect(rows[0].results_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].results_fingerprint).not.toBe(before.results_fingerprint);
    expect(await count("source_file", "parser_version = '1.1.0'")).toBe(1);
  });

  test("when a re-read merges two meets, the kept meet takes the edited meet's fields", async () => {
    await seedLegacyPair();
    expect((await editMeet(SHA_B)).status).toBe(200);

    expect((await post(SHA_A, fresh(), { version: "1.1.0", reread: true })).status).toBe(201);
    expect((await meetRows()).find((row) => row.id === `${SHA_A}:meet`)).toMatchObject({
      name: "Rencontre Test 2026",
      venue: "Piscine Test",
      edited: 0,
    });

    expect((await post(SHA_B, shifted(fresh()), { version: "1.1.0", reread: true })).status).toBe(
      201,
    );
    const rows = await meetRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...EDITED, id: `${SHA_A}:meet`, source_file_id: SHA_B });
  });

  const printed = (booklet: ParsedBooklet): ParsedBooklet => ({
    ...booklet,
    meet: { ...booklet.meet, datesFromPrintStamps: true },
  });
  const flag = async (id: string) =>
    (
      await worker.db
        .prepare("SELECT dates_from_print AS f FROM meet WHERE id = ?")
        .bind(id)
        .first<{ f: number }>()
    )?.f;

  test("the print-date flag follows the dates through insert and a re-read with new results", async () => {
    expect((await post(SHA_A, printed(legacy()), { version: "1.0.0" })).status).toBe(201);
    expect(await flag(`${SHA_A}:meet`)).toBe(1);
    expect((await post(SHA_A, fresh(), { version: "1.1.0", reread: true })).status).toBe(201);
    expect(await flag(`${SHA_A}:meet`)).toBe(0);
  });

  test("a re-read with unchanged results sets the flag once and then writes no meet row", async () => {
    // Dates read from print stamps hash as null, so the file is first stored with no dates: the
    // print-stamp re-reads below then hold the same results.
    const undated = { ...fresh(), meet: { ...fresh().meet, startDate: null, endDate: null } };
    expect((await post(SHA_A, undated, { version: "1.0.0" })).status).toBe(201);
    expect(await flag(`${SHA_A}:meet`)).toBe(0);

    const first = await post(SHA_A, printed(fresh()), { version: "1.1.0", reread: true });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { operation: string; rowsWritten: number };
    expect(firstBody.operation).toBe("reread");
    expect(await flag(`${SHA_A}:meet`)).toBe(1);

    const second = await post(SHA_A, printed(fresh()), { version: "1.2.0", reread: true });
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as { operation: string; rowsWritten: number };
    expect(await flag(`${SHA_A}:meet`)).toBe(1);
    expect(firstBody.rowsWritten).toBe(secondBody.rowsWritten + 1);
  });

  test("a linked booklet's re-read leaves the flag its meet's own booklet set", async () => {
    const own = { ...fresh(), meet: { ...fresh().meet, startDate: null, endDate: null } };
    expect((await post(SHA_A, own, { version: "1.0.0" })).status).toBe(201);
    expect(await flag(`${SHA_A}:meet`)).toBe(0);
    const linked = await post(SHA_B, printed(shifted(fresh())), { version: "1.0.0" });
    expect(linked.status).toBe(201);
    expect(await linked.json()).toMatchObject({ operation: "linked" });

    const reread = await post(SHA_B, printed(shifted(fresh())), { version: "1.1.0", reread: true });
    expect(reread.status).toBe(201);
    expect(await flag(`${SHA_A}:meet`)).toBe(0);
  });

  test("an edited meet's re-read keeps its flag", async () => {
    expect((await post(SHA_A, legacy(), { version: "1.0.0" })).status).toBe(201);
    expect((await editMeet(SHA_A)).status).toBe(200);
    await worker.db
      .prepare("UPDATE meet SET dates_from_print = 1 WHERE id = ?")
      .bind(`${SHA_A}:meet`)
      .run();

    const reread = await post(SHA_A, fresh(), { version: "1.1.0", reread: true });
    expect(reread.status).toBe(201);
    expect(await reread.json()).toMatchObject({ operation: "reread" });
    expect(await flag(`${SHA_A}:meet`)).toBe(1);
    expect((await meetRows())[0]).toMatchObject(EDITED);
  });

  test("when a re-read merges two meets, the kept meet takes the edited meet's flag", async () => {
    await seedLegacyPair();
    expect((await editMeet(SHA_B)).status).toBe(200);

    expect((await post(SHA_A, printed(fresh()), { version: "1.1.0", reread: true })).status).toBe(
      201,
    );
    expect(await flag(`${SHA_A}:meet`)).toBe(1);

    expect(
      (await post(SHA_B, printed(shifted(fresh())), { version: "1.1.0", reread: true })).status,
    ).toBe(201);
    const rows = await meetRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...EDITED, id: `${SHA_A}:meet` });
    expect(await flag(`${SHA_A}:meet`)).toBe(0);
  });

  test("any save of the edit form clears the flag and marks a flagged meet edited", async () => {
    expect((await post(SHA_A, printed(fresh()), { version: "1.0.0" })).status).toBe(201);
    expect(await flag(`${SHA_A}:meet`)).toBe(1);
    const [row] = await meetRows();
    expect(row.edited).toBe(0);

    const save = await adminPost(`/admin/api/meets/${SHA_A}/edit`, {
      name: row.name,
      venue: row.venue ?? "",
      city: "",
      startDate: row.start_date ?? "",
      endDate: row.end_date ?? "",
      level: "",
    });
    expect(save.status).toBe(200);
    expect(await flag(`${SHA_A}:meet`)).toBe(0);
    expect((await meetRows())[0].edited).toBe(1);
  });

  test("a failing replacement rolls back version, links, fingerprint, results and publication", async () => {
    expect((await post(SHA_A, legacy(), { version: "1.0.0" })).status).toBe(201);
    await publish(SHA_A);
    const before = await dump(ALL_TABLES);
    await worker.db
      .prepare(
        `CREATE TRIGGER test_abort_reread BEFORE INSERT ON dive
         WHEN NEW.round_no = 1
         BEGIN
           SELECT RAISE(ABORT, 'test-trigger-abort');
         END;`,
      )
      .run();

    const res = await post(SHA_A, fresh(), { version: "1.1.0", reread: true });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal Server Error" });
    expect(await dump(ALL_TABLES)).toBe(before);

    await worker.db.prepare("DROP TRIGGER test_abort_reread").run();
    const retry = await post(SHA_A, fresh(), { version: "1.1.0", reread: true });
    expect(retry.status).toBe(201);
    expect(await count("source_file", "parser_version = '1.1.0'")).toBe(1);
  });

  test("two simultaneous re-reads of one source commit once and lose no results", async () => {
    expect((await post(SHA_A, legacy(), { version: "1.0.0" })).status).toBe(201);
    const [one, two] = await Promise.all([
      post(SHA_A, fresh(), { version: "1.1.0", reread: true }),
      post(SHA_A, fresh(), { version: "1.1.0", reread: true }),
    ]);
    const statuses = [one.status, two.status];
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200 || s === 409)).toHaveLength(1);
    expect(await count("source_file", "parser_version = '1.1.0'")).toBe(1);
    expect(await count("meet")).toBe(1);
    expect(await count("event")).toBe(2);
    expect(await count("entry")).toBe(6);
    expect(await count("dive")).toBe(6);
  });

  // A re-read replaces booklet A's entries while an admin merge folds the old entry owner into
  // another diver. The batch must refresh the diver that owns the old aliases at commit time.
  describe("with an admin merge racing the batch", () => {
    const OLD_ALIAS = "MERGE, OLD";
    const KEPT_ALIAS = "MERGE, KEPT";
    const bookletOf = (meet: string, sex: "F" | "M" | null, diver: string): ParsedBooklet => {
      const booklet = structuredClone(fresh());
      const event = booklet.events[0];
      event.sex = sex;
      event.entries = [{ ...event.entries[0], divers: [diver], club: "CLUBX" }];
      booklet.meet.name = meet;
      booklet.events = [event];
      booklet.problems = [];
      return booklet;
    };

    // The kept diver's own results sit in a second meet; its event sex is the only evidence it has.
    async function seed(w: TestWorker, keptEventSex: "M" | null) {
      const store = async (sha: string, booklet: ParsedBooklet, version: string) => {
        await w.raw.put(`iss_booklet/${sha}.pdf`, `bytes ${sha}`);
        const res = await w.fetch("/api/ingest", {
          method: "POST",
          headers: ingestHeaders,
          body: JSON.stringify({
            source: {
              url: `https://diving.ca/${sha.slice(0, 8)}.pdf`,
              sha256: sha,
              fetchedAt: "2026-03-02T16:00:00Z",
              parserVersion: version,
            },
            booklet,
          }),
        });
        expect(res.status).toBe(201);
      };
      await store(SHA_A, bookletOf("Race Meet One", "F", OLD_ALIAS), "1.0.0");
      await store(SHA_B, bookletOf("Race Meet Two", keptEventSex, KEPT_ALIAS), "1.1.0");
    }

    async function merge(w: TestWorker) {
      const row = async (normalized: string) => {
        const found = await w.db
          .prepare("SELECT id, diver_id FROM diver_alias WHERE normalized = ?")
          .bind(normalized)
          .first<{ id: string; diver_id: string }>();
        if (found === null) throw new Error(`no alias ${normalized}`);
        return found;
      };
      const old = await row(OLD_ALIAS);
      const kept = await row(KEPT_ALIAS);
      const [aliasA, aliasB] = old.id < kept.id ? [old.id, kept.id] : [kept.id, old.id];
      const created = await w.fetch("/api/ingest/candidates", {
        method: "POST",
        headers: ingestHeaders,
        body: JSON.stringify({ candidates: [{ aliasA, aliasB, score: 1 }] }),
      });
      expect(created.status).toBe(200);
      const candidate = await w.db
        .prepare("SELECT id FROM merge_candidate WHERE alias_a = ? AND alias_b = ?")
        .bind(aliasA, aliasB)
        .first<{ id: string }>();
      const token = await jwtIssuer.signToken({ email: "owner@example.com" });
      const res = await w.fetch(`/admin/api/candidates/${candidate?.id}/merge`, {
        method: "POST",
        headers: {
          "cf-access-jwt-assertion": token,
          "content-type": "application/json",
          origin: w.url.origin,
        },
        body: JSON.stringify({ keepDiverId: kept.diver_id }),
      });
      expect(res.status).toBe(200);
      return { old, kept };
    }

    // The incoming results omit both the old and the kept diver.
    const incoming = () => bookletOf("Race Meet One", "F", "OTHER, PERSON");
    const source = {
      url: `https://diving.ca/${SHA_A.slice(0, 8)}.pdf`,
      sha256: SHA_A,
      fetchedAt: "2026-03-02T16:00:00Z",
      parserVersion: "1.1.0",
    };

    async function businessState(w: TestWorker) {
      const q = async (sql: string) => JSON.stringify((await w.db.prepare(sql).all()).results);
      return {
        aliases: await q(
          "SELECT da.normalized, d.display_name, d.sex FROM diver_alias da JOIN diver d ON d.id = da.diver_id ORDER BY da.normalized",
        ),
        candidates: await q("SELECT status FROM merge_candidate"),
        versions: await q("SELECT sha256, parser_version FROM source_file ORDER BY sha256"),
        results: await q(
          "SELECT ev.sex, da.normalized FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id JOIN event ev ON ev.id = en.event_id JOIN diver_alias da ON da.id = ed.alias_id ORDER BY da.normalized, ev.sex",
        ),
      };
    }

    async function raceAndAssert(keptEventSex: "M" | null, expectedSex: "M" | "X") {
      await seed(worker, keptEventSex);
      // A promise barrier on the real D1 batch: the store's reads are done, the batch is held.
      const atBatch = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const heldDb = {
        prepare: (query: string) => worker.db.prepare(query),
        batch: async (statements: D1PreparedStatement[]) => {
          atBatch.resolve();
          await gate.promise;
          return worker.db.batch(statements);
        },
      } as unknown as D1Database;
      const pending = storeBookletAtomic(heldDb, source, incoming(), { reread: true });
      await atBatch.promise;
      const { old, kept } = await merge(worker);
      gate.resolve();
      expect(await pending).toMatchObject({ status: "ingested", operation: "reread" });

      // The old diver stays deleted; its alias and the decision belong to the kept diver.
      expect(await count("diver", `id = '${old.diver_id}'`)).toBe(0);
      expect((await aliasOf(OLD_ALIAS)).diver_id).toBe(kept.diver_id);
      expect(await count("merge_candidate", "status = 'merged'")).toBe(1);
      expect(await count("source_file", "parser_version = '1.1.0'")).toBe(2);
      const keptDiver = await worker.db
        .prepare("SELECT sex FROM diver WHERE id = ?")
        .bind(kept.diver_id)
        .first<{ sex: string }>();
      expect(keptDiver?.sex).toBe(expectedSex);

      // The Worker's canonical observation of the kept diver agrees with the stored sex.
      const state = await worker.fetch("/api/ingest/state", {
        headers: { authorization: ingestHeaders.authorization },
      });
      const body: { observations: DiverObservation[] } = await state.json();
      const keptRows = body.observations.filter((o) => o.diverId === kept.diver_id);
      expect(keptRows.map((o) => o.sex)).toEqual([expectedSex]);

      // A merge that completes before the re-read ends in the same business state.
      const control = await createTestWorker({
        ingestToken: "r2-ingest-token",
        accessIssuer: jwtIssuer.issuer,
        accessAud: jwtIssuer.audience,
        ownerEmail: "owner@example.com",
      });
      try {
        await seed(control, keptEventSex);
        await merge(control);
        const controlResult = await storeBookletAtomic(control.db, source, incoming(), {
          reread: true,
        });
        expect(controlResult).toMatchObject({ status: "ingested", operation: "reread" });
        expect(await businessState(worker)).toEqual(await businessState(control));
      } finally {
        await control.dispose();
      }
    }

    test("a re-read refreshes a concurrently merged old entry owner", async () => {
      await raceAndAssert("M", "M");
    });

    test("a re-read clears sex when a concurrently merged owner loses its last F/M evidence", async () => {
      await raceAndAssert(null, "X");
    });
  });

  test("raw originals can be read back only with the ingest token", async () => {
    const bytes = new TextEncoder().encode("%PDF-1.4 stored original");
    const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const put = await worker.fetch(`/api/ingest/raw/${digest}`, {
      method: "PUT",
      headers: { authorization: "Bearer r2-ingest-token", "content-type": "application/pdf" },
      body: bytes,
    });
    expect(put.status).toBe(200);

    const ok = await worker.fetch(`/api/ingest/raw/${digest}`, {
      headers: { authorization: "Bearer r2-ingest-token" },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(bytes);

    const missing = await worker.fetch(`/api/ingest/raw/${"0".repeat(64)}`, {
      headers: { authorization: "Bearer r2-ingest-token" },
    });
    expect(missing.status).toBe(404);
    expect((await worker.fetch(`/api/ingest/raw/${digest}`)).status).toBe(401);
    expect(
      (
        await worker.fetch(`/api/ingest/raw/${digest}`, {
          headers: { authorization: "Bearer wrong-token" },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await worker.fetch("/api/ingest/raw/not-a-hash", {
          headers: { authorization: "Bearer r2-ingest-token" },
        })
      ).status,
    ).toBe(400);
    const wrongMethod = await worker.fetch(`/api/ingest/raw/${digest}`, {
      method: "DELETE",
      headers: { authorization: "Bearer r2-ingest-token" },
    });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("GET, PUT");

    const unconfigured = await createTestWorker({});
    try {
      const res = await unconfigured.fetch(`/api/ingest/raw/${digest}`, {
        headers: { authorization: "Bearer anything" },
      });
      expect(res.status).toBe(503);
    } finally {
      await unconfigured.dispose();
    }
  });
});

describe("Worker ingest log and the admin status page", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  const SHA = "d4".repeat(32);
  const ingestHeaders = {
    authorization: "Bearer status-ingest-token",
    "content-type": "application/json",
  };
  const calendarBody = (title: string) =>
    JSON.stringify({
      season: "2026-2027",
      sourceUrl: "https://www.plongeon.qc.ca/saison-20262027-copie",
      entries: [
        {
          section: "provincial",
          title,
          dateText: "4 au 6 décembre 2026",
          startDate: "2026-12-04",
          endDate: "2026-12-06",
          place: "Piscine Test",
          sportityCode: null,
          links: [{ label: "Invitation", url: "https://www.plongeon.qc.ca/s/invitation.pdf" }],
        },
      ],
    });
  const withProblems = (): ParsedBooklet => {
    const booklet = parseIssBooklet(fixtureText);
    booklet.problems = [
      { line: 40, reason: "points mismatch: expected 1.0, printed 2.0" },
      { line: 12, reason: "points mismatch: expected 3.0, printed 4.0" },
      { line: 7, reason: "unrecognized line" },
    ];
    return booklet;
  };
  const postBooklet = async (booklet: ParsedBooklet) => {
    await worker.raw.put(`iss_booklet/${SHA}.pdf`, `bytes ${SHA}`);
    return worker.fetch("/api/ingest", {
      method: "POST",
      headers: ingestHeaders,
      body: JSON.stringify({
        source: {
          url: `https://diving.ca/${SHA.slice(0, 8)}.pdf`,
          sha256: SHA,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.1.0",
        },
        booklet,
      }),
    });
  };
  const putCalendar = (title: string) =>
    worker.fetch("/api/ingest/calendar", {
      method: "PUT",
      headers: ingestHeaders,
      body: calendarBody(title),
    });
  const getState = (headers: Record<string, string> = ingestHeaders) =>
    worker.fetch("/api/ingest/state", { headers });
  const getReconcileState = () =>
    worker.fetch("/api/ingest/state", {
      headers: { ...ingestHeaders, "x-diveten-ingest-step": "reconcile" },
    });
  const rowsOf = async (res: Response) =>
    ((await res.json()) as { rowsWritten: number }).rowsWritten;
  const logRows = async () =>
    (
      await worker.db
        .prepare(
          "SELECT kind, status, outcome, rows_written, ref FROM ingest_log WHERE kind <> 'start' ORDER BY id",
        )
        .all()
    ).results;
  const owner = async () => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "owner@example.com" }),
  });
  const utcDay = (daysAgo: number) =>
    new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("status-test-aud");
    worker = await createTestWorker({
      ingestToken: "status-ingest-token",
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test("records each authenticated ingest request with its outcome, rows and reference", async () => {
    expect((await getState()).status).toBe(200);
    expect((await getReconcileState()).status).toBe(200);
    const inserted = await postBooklet(withProblems());
    expect(inserted.status).toBe(201);
    const insertedRows = await rowsOf(inserted);
    expect((await postBooklet(withProblems())).status).toBe(200);
    const replaced = await putCalendar("Rencontre Démo");
    expect(replaced.status).toBe(200);
    const replacedRows = await rowsOf(replaced);
    expect((await putCalendar("Rencontre Démo")).status).toBe(200);
    // Neither a wrong token nor the public health probe writes a row.
    expect((await getState({ authorization: "Bearer wrong-token" })).status).toBe(401);
    await worker.fetch("/api/health");

    expect(insertedRows).toBeGreaterThan(0);
    expect(replacedRows).toBeGreaterThan(0);
    expect(await logRows()).toEqual([
      { kind: "state", status: 200, outcome: null, rows_written: 0, ref: null },
      { kind: "state", status: 200, outcome: "reconcile", rows_written: 0, ref: null },
      { kind: "booklet", status: 201, outcome: "inserted", rows_written: insertedRows, ref: SHA },
      { kind: "booklet", status: 200, outcome: "skipped", rows_written: 0, ref: SHA },
      {
        kind: "calendar",
        status: 200,
        outcome: "replaced",
        rows_written: replacedRows,
        ref: "2026-2027",
      },
      { kind: "calendar", status: 200, outcome: "unchanged", rows_written: 0, ref: "2026-2027" },
    ]);
  });

  test("prunes rows older than 15 days but keeps the start row, and a failed log write keeps the reply", async () => {
    await worker.db
      .prepare("UPDATE ingest_log SET at = '2000-01-01T00:00:00.000Z' WHERE kind = 'start'")
      .run();
    await worker.db
      .prepare(
        "INSERT INTO ingest_log (at, kind, status, rows_written) VALUES ('2000-01-02T00:00:00.000Z', 'state', 200, 0)",
      )
      .run();
    expect((await getState()).status).toBe(200);
    const old = await worker.db
      .prepare("SELECT kind, at FROM ingest_log WHERE at < '2001' ORDER BY id")
      .all();
    expect(old.results).toEqual([{ kind: "start", at: "2000-01-01T00:00:00.000Z" }]);
    expect((await logRows()).map((row) => row.kind)).toEqual(["state"]);

    await worker.db.prepare("DROP TABLE ingest_log").run();
    const state = await getState();
    expect(state.status).toBe(200);
    expect(Array.isArray(((await state.json()) as { files: unknown }).files)).toBe(true);
    expect((await postBooklet(withProblems())).status).toBe(201);
  });

  test("GET /admin/api/status reports today's rows, 14 days, the calendar and each booklet's problems", async () => {
    // Logging began five days ago; three days ago a pass re-read one booklet,
    // read state again before candidates, and one request failed.
    await worker.db
      .prepare("UPDATE ingest_log SET at = ?1 WHERE kind = 'start'")
      .bind(`${utcDay(5)}T00:00:00.000Z`)
      .run();
    const old = `${utcDay(3)}T05:`;
    const seeded: Array<[string, string, number, string | null, number]> = [
      [`${old}00:00.000Z`, "state", 200, null, 0],
      [`${old}00:04.000Z`, "booklet", 201, "reread", 1200],
      [`${old}00:06.000Z`, "state", 200, "reconcile", 0],
      [`${old}10:00.000Z`, "booklet", 500, null, 0],
    ];
    for (const [at, kind, status, outcome, rows] of seeded) {
      await worker.db
        .prepare(
          "INSERT INTO ingest_log (at, kind, status, outcome, rows_written) VALUES (?1, ?2, ?3, ?4, ?5)",
        )
        .bind(at, kind, status, outcome, rows)
        .run();
    }
    // Today's enforcement counter starts apart from the audit rows, so the two stay distinguishable.
    await worker.db
      .prepare("INSERT INTO ingest_write_budget (utc_date, rows_written) VALUES (?1, 1000)")
      .bind(utcDay(0))
      .run();
    expect((await getState()).status).toBe(200);
    expect((await getReconcileState()).status).toBe(200);
    const insertedRows = await rowsOf(await postBooklet(withProblems()));
    const replacedRows = await rowsOf(await putCalendar("Rencontre Démo"));

    const res = await worker.fetch("/admin/api/status", { headers: await owner() });
    expect(res.status).toBe(200);
    const status = (await res.json()) as {
      budget: Record<string, unknown>;
      days: Array<Record<string, unknown>>;
      calendar: Record<string, unknown>;
      booklets: { files: number; withProblems: number; list: Array<Record<string, unknown>> };
      hiddenByReread: unknown[];
    };
    expect(status.budget).toEqual({
      utcDate: utcDay(0),
      rowsWritten: 1000 + insertedRows + replacedRows,
      dailyLimit: DAILY_INGEST_ROW_BUDGET,
    });
    expect(status.days.map((day) => day.date)).toEqual(
      Array.from({ length: 14 }, (_, i) => utcDay(i)),
    );
    expect(status.days.map((day) => day.recorded)).toEqual(
      Array.from({ length: 14 }, (_, i) => i <= 5),
    );
    expect(status.days[0]).toMatchObject({
      requests: 4,
      passes: 1,
      booklets: { inserted: 1, reread: 0, linked: 0, skipped: 0 },
      calendar: "replaced",
      errors: 0,
      rowsWritten: insertedRows + replacedRows,
    });
    expect(status.days[1]).toMatchObject({ requests: 0, firstAt: null, lastAt: null });
    expect(status.days[3]).toMatchObject({
      requests: 4,
      firstAt: `${old}00:00.000Z`,
      lastAt: `${old}10:00.000Z`,
      passes: 1,
      booklets: { inserted: 0, reread: 1, linked: 0, skipped: 0 },
      calendar: null,
      errors: 1,
      rowsWritten: 1200,
    });
    expect(status.calendar).toMatchObject({
      season: "2026-2027",
      entries: 1,
      checkedOutcome: "replaced",
      lastFailureAt: null,
      lastFailureStatus: null,
    });
    expect(status.booklets).toMatchObject({ files: 1, withProblems: 1 });
    expect(status.booklets.list).toHaveLength(1);
    expect(status.booklets.list[0]).toMatchObject({
      sha256: SHA,
      parserVersion: "1.1.0",
      problems: 3,
      kinds: [
        { kind: "points mismatch", count: 2, lines: [12, 40] },
        { kind: "unrecognized line", count: 1, lines: [7] },
      ],
    });
    expect(status.hiddenByReread).toEqual([]);
  });

  test("status lists a diver hidden by a re-read until the owner keeps or unhides it", async () => {
    expect((await postBooklet(parseIssBooklet(fixtureText))).status).toBe(201);
    const alias = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = 'CALQUE, ZO'")
      .first<{ diver_id: string }>();
    const diverId = alias?.diver_id ?? "";
    expect(diverId).not.toBe("");
    const listed = async () => {
      const res = await worker.fetch("/admin/api/status", { headers: await owner() });
      const body: {
        hiddenByReread: Array<{
          id: string;
          displayName: string;
          meets: Array<{ slug: string; name: string }>;
        }>;
      } = await res.json();
      return body.hiddenByReread;
    };
    const flagIt = () =>
      worker.db
        .prepare("UPDATE diver SET hidden = 1, hidden_by_reread = 1 WHERE id = ?")
        .bind(diverId)
        .run();
    const flags = () =>
      worker.db
        .prepare("SELECT hidden, hidden_by_reread FROM diver WHERE id = ?")
        .bind(diverId)
        .first<{ hidden: number; hidden_by_reread: number }>();
    const route = async (name: "hide" | "unhide") =>
      worker.fetch(`/admin/api/divers/${diverId}/${name}`, {
        method: "POST",
        headers: {
          ...(await owner()),
          "content-type": "application/json",
          origin: worker.url.origin,
        },
        body: "{}",
      });

    await flagIt();
    expect(await listed()).toEqual([
      {
        id: diverId,
        displayName: "CALQUE, Zo",
        meets: [{ slug: SHA, name: "Rencontre Test 2026" }],
      },
    ]);

    expect((await route("hide")).status).toBe(200);
    expect(await flags()).toEqual({ hidden: 1, hidden_by_reread: 0 });
    expect(await listed()).toEqual([]);

    await flagIt();
    expect((await route("unhide")).status).toBe(200);
    expect(await flags()).toEqual({ hidden: 0, hidden_by_reread: 0 });
    expect(await listed()).toEqual([]);
  });

  test("the status API is owner-only and GET-only", async () => {
    expect((await worker.fetch("/admin/api/status")).status).toBe(401);
    const viewer = await worker.fetch("/admin/api/status", {
      headers: {
        "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
      },
    });
    expect(viewer.status).toBe(403);
    const post = await worker.fetch("/admin/api/status", {
      method: "POST",
      headers: {
        ...(await owner()),
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: "{}",
    });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");
  });
});

describe("Admin status counts take the singular or the plural", () => {
  type CountText = (key: string, n: number, vars?: Record<string, string>) => string;
  const adminScript = readFileSync(resolve(__dirname, "../web/public/admin/admin.js"), "utf-8");
  /** Runs web/public/admin/admin.js on a stub page in `lang` and returns its `countText`. */
  const countTextIn = (lang: "fr" | "en"): CountText =>
    runInNewContext(`${adminScript}\ncountText;`, {
      document: {
        documentElement: { lang },
        getElementById: (id: string) =>
          id === "admin-text" ? { textContent: JSON.stringify(ADMIN_TEXT[lang]) } : null,
        addEventListener: () => {},
      },
    });
  const forms = (countText: CountText, key: string, vars: Record<string, string> = {}) =>
    [0, 1, 2].map((n) => countText(key, n, vars));

  test("French takes the singular for 0 and 1", () => {
    const fr = countTextIn("fr");
    expect(forms(fr, "statusInserted")).toEqual(["0 nouveau", "1 nouveau", "2 nouveaux"]);
    expect(forms(fr, "statusReread")).toEqual(["0 relu", "1 relu", "2 relus"]);
    expect(forms(fr, "statusLinked")).toEqual(["0 lié", "1 lié", "2 liés"]);
    expect(forms(fr, "statusSkipped")).toEqual(["0 ignoré", "1 ignoré", "2 ignorés"]);
    expect(forms(fr, "statusUploads")).toEqual(["0 PDF reçu", "1 PDF reçu", "2 PDF reçus"]);
    expect(forms(fr, "statusProblemsSummary", { files: "3" })).toEqual([
      "0 livret sur 3 a des problèmes.",
      "1 livret sur 3 a des problèmes.",
      "2 livrets sur 3 ont des problèmes.",
    ]);
    expect(forms(fr, "statusProblemCount")).toEqual(["0 problème", "1 problème", "2 problèmes"]);
    expect(forms(fr, "statusKindTimes")).toEqual(["0 fois", "1 fois", "2 fois"]);
    expect(forms(fr, "statusKindLines", { lines: "7" })).toEqual([
      "ligne 7",
      "ligne 7",
      "lignes 7",
    ]);
    expect(forms(fr, "statusBudgetLine", { ceiling: "100", date: "2026-11-15" })).toEqual([
      "0 ligne sur 100 (jour UTC 2026-11-15)",
      "1 ligne sur 100 (jour UTC 2026-11-15)",
      "2 lignes sur 100 (jour UTC 2026-11-15)",
    ]);
  });

  test("English takes the singular for 1 only", () => {
    const en = countTextIn("en");
    expect(forms(en, "statusInserted")).toEqual(["0 new", "1 new", "2 new"]);
    expect(forms(en, "statusReread")).toEqual(["0 re-read", "1 re-read", "2 re-read"]);
    expect(forms(en, "statusLinked")).toEqual(["0 linked", "1 linked", "2 linked"]);
    expect(forms(en, "statusSkipped")).toEqual(["0 skipped", "1 skipped", "2 skipped"]);
    expect(forms(en, "statusUploads")).toEqual([
      "0 PDFs received",
      "1 PDF received",
      "2 PDFs received",
    ]);
    expect(forms(en, "statusProblemsSummary", { files: "3" })).toEqual([
      "0 of 3 booklets have problems.",
      "1 of 3 booklets has problems.",
      "2 of 3 booklets have problems.",
    ]);
    expect(forms(en, "statusProblemCount")).toEqual(["0 problems", "1 problem", "2 problems"]);
    expect(forms(en, "statusKindTimes")).toEqual(["0 times", "1 time", "2 times"]);
    expect(forms(en, "statusKindLines", { lines: "7" })).toEqual(["lines 7", "line 7", "lines 7"]);
    expect(forms(en, "statusBudgetLine", { ceiling: "100", date: "2026-11-15" })).toEqual([
      "0 of 100 rows (UTC day 2026-11-15)",
      "1 of 100 rows (UTC day 2026-11-15)",
      "2 of 100 rows (UTC day 2026-11-15)",
    ]);
  });
});

describe("Admin meets season and pasted slugs", () => {
  const adminScript = readFileSync(resolve(__dirname, "../web/public/admin/admin.js"), "utf-8");
  type MeetRecord = {
    slug: string;
    name: string;
    problems: number;
    checks: Record<string, number>;
  };
  const helpers: {
    meetSeason: (startDate: string | null) => string;
    slugsInText: (text: string) => string[];
    meetReviewCount: (m: MeetRecord) => number;
    meetCheckLines: (m: MeetRecord) => string[];
    meetPassesChecks: (m: MeetRecord, checks: string) => boolean;
    meetHasCheckDetails: (m: MeetRecord) => boolean;
    meetCheckDetailView: (reply: {
      slug: string;
      name: string;
      checks: Record<string, unknown[]>;
    }) => {
      title: string;
      sections: Array<{
        key: string;
        heading: string;
        items: Array<{
          text: string;
          href: string | null;
          note: string | null;
          children: Array<{ text: string; href: string }>;
        }>;
      }>;
      empty: string | null;
    };
  } = runInNewContext(
    `${adminScript}\n({ meetSeason, slugsInText, meetReviewCount, meetCheckLines, meetPassesChecks, meetHasCheckDetails, meetCheckDetailView });`,
    {
      document: {
        documentElement: { lang: "fr" },
        getElementById: (id: string) =>
          id === "admin-text" ? { textContent: JSON.stringify(ADMIN_TEXT.fr) } : null,
        addEventListener: () => {},
      },
    },
  );

  const zeroChecks = {
    emptyEvents: 0,
    standingsOnlyEvents: 0,
    totalMismatch: 0,
    noClub: 0,
    noStartDate: 0,
    venueIsName: 0,
    nameNoComma: 0,
    diverTwoClubs: 0,
    clubOnlyHere: 0,
    openCandidates: 0,
    diverBothSexes: 0,
    diverTwiceInEvent: 0,
    noVenue: 0,
    twinMeet: 0,
    datesFromPrint: 0,
    eventsNotImported: 0,
  };
  const cleanMeet: MeetRecord = {
    slug: "a1".repeat(32),
    name: "Rencontre Propre",
    problems: 0,
    checks: zeroChecks,
  };
  const mixedMeet: MeetRecord = {
    slug: "a2".repeat(32),
    name: "Rencontre Mixte",
    problems: 3,
    checks: {
      ...zeroChecks,
      emptyEvents: 2,
      totalMismatch: 1,
      noStartDate: 1,
      nameNoComma: 2,
      twinMeet: 1,
      datesFromPrint: 1,
      eventsNotImported: 2,
    },
  };

  // A fresh script context whose `document` answers only the ids in `elements`.
  const loadMeetsClient = (
    elements: Record<string, unknown>,
    href: string,
    onReplace: (url: string) => void,
  ) => {
    type MeetsClient = {
      meetsState: {
        checks: string;
        loaded: boolean;
        records: MeetRecord[];
        selected: Set<string>;
        status: string;
        season: string;
      };
      meetsBulk: { publish: { disabled: boolean } | null; unpublish: { disabled: boolean } | null };
      reconcileMeetsFromLocation: () => void;
      applyPastedSlugs: () => void;
      updateBulkBar: () => void;
      initMeetsFiltersToggle: () => void;
      renderMeets: () => void;
    };
    return runInNewContext(
      `${adminScript}\n({ meetsState, meetsBulk, reconcileMeetsFromLocation, applyPastedSlugs, updateBulkBar, initMeetsFiltersToggle, renderMeets });`,
      {
        URL,
        location: { href },
        history: { replaceState: (_: unknown, __: unknown, url: string) => onReplace(url) },
        document: {
          documentElement: { lang: "fr" },
          getElementById: (id: string) =>
            id === "admin-text"
              ? { textContent: JSON.stringify(ADMIN_TEXT.fr) }
              : (elements[id] ?? null),
          querySelectorAll: () => [],
          addEventListener: () => {},
        },
      },
    ) as MeetsClient;
  };

  test("a clean meet has no check to review, a mixed one counts each failing check", () => {
    expect(helpers.meetReviewCount(cleanMeet)).toBe(0);
    expect(helpers.meetCheckLines(cleanMeet)).toEqual([]);
    expect(helpers.meetReviewCount(mixedMeet)).toBe(8);
    expect(helpers.meetCheckLines(mixedMeet)).toEqual([
      "2 épreuves sans résultat",
      "1 total différent des plongeons",
      "Pas de date de début",
      "2 résultats dont le nom n’est pas écrit «\u00A0NOM, Prénom\u00A0»",
      "Une autre compétition a le même nom et la même date",
      "Date de début tirée de la date d’impression",
      "2 épreuves imprimées mais pas importées",
      "3 problèmes de lecture",
    ]);
  });

  test("the checks filter keeps all, clean or review meets", () => {
    const names = (checks: string) =>
      [cleanMeet, mixedMeet].filter((m) => helpers.meetPassesChecks(m, checks)).map((m) => m.name);
    expect(names("")).toEqual(["Rencontre Propre", "Rencontre Mixte"]);
    expect(names("clean")).toEqual(["Rencontre Propre"]);
    expect(names("review")).toEqual(["Rencontre Mixte"]);
  });

  test("the check detail view heads each list with its own count and links each name", () => {
    const clubA = { id: "k-a", code: "KA", name: "Club Fictif A" };
    const clubB = { id: "k-b", code: "KB", name: "Club Fictif B" };
    const decimals = new Intl.NumberFormat("fr-CA", { minimumFractionDigits: 2 });
    const view = helpers.meetCheckDetailView({
      slug: "e1".repeat(32),
      name: "Coupe Fictive",
      checks: {
        totalMismatch: [
          {
            event: "Épreuve total",
            rank: 1,
            names: ["TOTAL, Rémi"],
            printedTotal: 120,
            diveTotal: 110,
          },
        ],
        noClub: [
          {
            event: "Épreuve sans club",
            rank: null,
            names: ["SANSCLUB, Noé"],
            printedClub: null,
          },
        ],
        nameNoComma: [{ id: "dv-julie", name: "Julie Sansvirgule", results: 2 }],
        diverTwoClubs: [{ id: "dv-zoe", name: "PAIRE, Zoé", clubs: [clubA, clubB] }],
        openCandidates: [{ id: "cand-e1", nameA: "BRUN, Éli", nameB: "BRUNE, Éli" }],
        twinMeet: [
          {
            slug: "dc".repeat(32),
            name: "Coupe Jumelle",
            startDate: "2026-05-01",
            published: true,
          },
        ],
        problems: [{ line: 12, reason: "unrecognized line" }],
      },
    });
    expect(view.title).toBe("Vérifications\u00A0: Coupe Fictive");
    expect(view.sections.map((s) => s.heading)).toEqual([
      "1 total différent des plongeons",
      "1 résultat sans club",
      "2 résultats dont le nom n’est pas écrit «\u00A0NOM, Prénom\u00A0»",
      "1 plongeur sous deux clubs",
      "1 doublon possible à vérifier",
      "Une autre compétition a le même nom et la même date",
      "1 problème de lecture",
    ]);
    const item = (key: string) => view.sections.find((s) => s.key === key)?.items[0];
    expect(item("totalMismatch")?.text).toBe(
      `Épreuve total · Rang 1 · TOTAL, Rémi · Total imprimé ${decimals.format(120)}, total des plongeons ${decimals.format(110)}`,
    );
    expect(item("noClub")?.text).toBe(
      "Épreuve sans club · SANSCLUB, Noé · Club imprimé\u00A0: Aucun",
    );
    expect(item("nameNoComma")).toMatchObject({
      text: "Julie Sansvirgule",
      href: "/admin/divers?q=dv-julie",
      note: "2 résultats",
    });
    expect(item("diverTwoClubs")?.children).toMatchObject([
      { text: "Club Fictif A (KA)", href: "/admin/clubs?club=k-a" },
      { text: "Club Fictif B (KB)", href: "/admin/clubs?club=k-b" },
    ]);
    expect(item("openCandidates")).toMatchObject({
      text: "BRUN, Éli / BRUNE, Éli",
      href: "/admin/matches?candidate=cand-e1",
    });
    expect(item("twinMeet")).toMatchObject({
      text: "Coupe Jumelle",
      href: "/admin?q=Coupe%20Jumelle&season=2025-2026",
      note: "Publiée",
    });
    expect(item("problems")?.text).toBe("Ligne 12\u00A0: unrecognized line");
    expect(view.empty).toBeNull();

    const empty = helpers.meetCheckDetailView({
      slug: "e3".repeat(32),
      name: "Rencontre Sans Lieu",
      checks: {},
    });
    expect(empty.sections).toEqual([]);
    expect(empty.empty).toBe("Rien à lister.");
  });

  test("only a meet failing a listable check gets the details button", () => {
    const onlyMeetRow: MeetRecord = {
      ...cleanMeet,
      checks: { ...zeroChecks, noStartDate: 1, venueIsName: 1, noVenue: 1, datesFromPrint: 1 },
    };
    expect(helpers.meetHasCheckDetails(mixedMeet)).toBe(true);
    expect(helpers.meetHasCheckDetails(cleanMeet)).toBe(false);
    expect(helpers.meetHasCheckDetails(onlyMeetRow)).toBe(false);
  });

  test("the checks URL parameter accepts clean and review only", () => {
    const read = (query: string) => {
      const client = loadMeetsClient(
        { "meets-search-input": {} },
        `http://127.0.0.1/admin/meets${query}`,
        () => {},
      );
      client.reconcileMeetsFromLocation();
      return client.meetsState.checks;
    };
    expect(read("?checks=review")).toBe("review");
    expect(read("?checks=clean")).toBe("clean");
    expect(read("?checks=bogus")).toBe("");
    expect(read("")).toBe("");
  });

  test("pasting slugs clears the checks filter and its URL parameter", () => {
    let last = "";
    const client = loadMeetsClient(
      {
        "meets-paste-input": { value: cleanMeet.slug },
        "meets-paste-result": { textContent: "" },
      },
      "http://127.0.0.1/admin/meets?checks=review",
      (url) => {
        last = url;
      },
    );
    client.meetsState.loaded = true;
    client.meetsState.records = [cleanMeet];
    client.meetsState.checks = "review";
    client.applyPastedSlugs();
    expect(client.meetsState.checks).toBe("");
    expect(last).toBe("/admin/meets");
    expect(last).not.toContain("checks");
  });

  test("the filters button counts the filters set and opens and closes the fields", () => {
    const attrs: Record<string, string> = {};
    const clicks: Array<() => void> = [];
    const toggle = {
      textContent: "",
      setAttribute: (name: string, value: string) => {
        attrs[name] = value;
      },
      addEventListener: (type: string, fn: () => void) => {
        if (type === "click") clicks.push(fn);
      },
    };
    const classes = new Set<string>();
    const filters = {
      classList: {
        contains: (name: string) => classes.has(name),
        toggle: (name: string, force: boolean) => {
          if (force) classes.add(name);
          else classes.delete(name);
          return force;
        },
      },
    };
    const client = loadMeetsClient(
      { "meets-search-input": {}, "meets-filters-toggle": toggle, "meets-filters": filters },
      "http://127.0.0.1/admin?status=unpublished&checks=review",
      () => {},
    );
    client.reconcileMeetsFromLocation();
    expect(toggle.textContent).toBe("Filtres et tri (2)");
    client.meetsState.status = "";
    client.meetsState.checks = "";
    client.renderMeets();
    expect(toggle.textContent).toBe("Filtres et tri");
    client.initMeetsFiltersToggle();
    expect(clicks).toHaveLength(1);
    clicks[0]();
    expect(attrs["aria-expanded"]).toBe("true");
    expect(classes.has("is-open")).toBe(true);
    clicks[0]();
    expect(attrs["aria-expanded"]).toBe("false");
    expect(classes.has("is-open")).toBe(false);
  });

  test("the selection bar shows only while a meet is selected", () => {
    const bar = { hidden: true };
    const count = { textContent: "" };
    const client = loadMeetsClient(
      {
        "meets-bulk-bar": bar,
        "meets-selected-count": count,
        "meets-too-many": { hidden: true },
      },
      "http://127.0.0.1/admin/meets",
      () => {},
    );
    client.meetsBulk.publish = { disabled: true };
    client.meetsBulk.unpublish = { disabled: true };
    client.meetsState.records = [cleanMeet];
    client.updateBulkBar();
    expect(bar.hidden).toBe(true);
    client.meetsState.selected.add(cleanMeet.slug);
    client.updateBulkBar();
    expect(bar.hidden).toBe(false);
    expect(count.textContent).toBe("1 sélectionnée");
    expect(client.meetsBulk.publish?.disabled).toBe(false);
    client.meetsState.selected.delete(cleanMeet.slug);
    client.updateBulkBar();
    expect(bar.hidden).toBe(true);
  });

  test("a meet starting in September opens the next season", () => {
    expect(helpers.meetSeason("2025-08-31")).toBe("2024-2025");
    expect(helpers.meetSeason("2025-09-01")).toBe("2025-2026");
    expect(helpers.meetSeason("2026-01-10")).toBe("2025-2026");
    expect(helpers.meetSeason(null)).toBe("none");
    expect(helpers.meetSeason("")).toBe("none");
  });

  test("pasted text gives each 64-hex slug once", () => {
    const a = "a1".repeat(32);
    const b = "b2".repeat(32);
    const text = [
      `2024-25\t${a}\tCoupe Fictive`,
      `2023-24\t${b.toUpperCase()}\tDéfi Fictif`,
      a,
      "c3".repeat(32) + "c",
      "d4".repeat(31) + "d",
    ].join("\n");
    expect([...helpers.slugsInText(text)]).toEqual([a, b]);
  });
});
