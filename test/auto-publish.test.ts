import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import type { ParsedBooklet } from "../src/domain/types.ts";
import type { AdminMeet } from "../worker/admin/meets.ts";
import {
  AUTO_PUBLISH_FROM,
  heldReasons,
  NEVER_AUTO_PUBLISH_BEFORE,
  PUBLISH_BATCH,
  type PublishReply,
  publishReadyMeets,
  scopeReason,
} from "../worker/auto-publish.ts";
import { ADMIN_TEXT } from "../worker/i18n.ts";
import type { Bindings } from "../worker/index.ts";
import { storeBookletAtomic } from "../worker/store.ts";
import {
  applyMigration,
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const adminScript = readFileSync(resolve(__dirname, "../web/public/admin/admin.js"), "utf-8");

/** The value `meetReviewCount` (the admin page's "clean" rule) returns for `meet`. */
const adminReviewCount = (meet: AdminMeet): number =>
  runInNewContext(`${adminScript}\nmeetReviewCount(meet);`, {
    meet,
    document: {
      documentElement: { lang: "en" },
      getElementById: (id: string) =>
        id === "admin-text" ? { textContent: JSON.stringify(ADMIN_TEXT.en) } : null,
      addEventListener: () => {},
    },
  });

/** Asserts `actual` equals `expected` and logs the observed value, for the proof file. */
const check = <T>(label: string, actual: T, expected: T) => {
  console.log(
    `CHECK ${label} observed=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`,
  );
  expect(actual).toEqual(expected);
};

const TOKEN = "valid-secret-token";
const OWNER = "owner@example.com";
const slugOf = (n: number) => n.toString(16).padStart(8, "0").repeat(8);
const fingerprintOf = (n: number) => `${n.toString(16).padStart(8, "0").repeat(7)}ffffffff`;

interface SeedMeet {
  n: number;
  /** ISO date, or null for a meet with no start date. */
  startDate: string | null;
  published?: 0 | 1;
  /** A meet with no venue fails the admin's noVenue check. */
  venue?: string | null;
  /** False leaves results_fingerprint NULL (a meet not parsed since the last reload). */
  parsed?: boolean;
  /** `none`: no event row; `empty`: a second event with no result row; `full`: one complete event. */
  events?: "none" | "empty" | "full";
  /** The source file's URL; a made-up booklet's when unset. */
  url?: string;
}

interface Snapshot {
  /** Every `meet` row, by slug. */
  meets: Array<Record<string, unknown>>;
  /** The full rows of every table but `data_version`, each row as a JSON string, sorted. */
  tables: Record<string, string[]>;
  versions: { version: number; results_version: number };
}

const SHARED_CLUB = "club-shared";
const NO_STORED_ROWS = { ownerHidden: 0, hiddenPublic: 0, splitRecords: 0, splitSexMismatch: 0 };
const sqlText = (value: string | null) => (value === null ? "NULL" : `'${value}'`);

/** A made-up complete booklet of one event: each diver and total, one dive each, all for one club. */
const bookletOf = (name: string, results: Array<[string, number]>): ParsedBooklet => ({
  meet: {
    name,
    venue: "Bassin Fictif, Laval, Qc",
    startDate: "2026-10-03",
    endDate: "2026-10-04",
  },
  events: [
    {
      line: 1,
      title: "Womens A - Group 1 M Finals",
      sex: "F",
      ageGroup: "A",
      apparatus: "1m",
      round: "final",
      judges: 5,
      entries: results.map(([diver, total], i) => ({
        line: 2 + i,
        rank: i + 1,
        status: "ranked",
        divers: [diver],
        group: "A - Group",
        club: "CFIC",
        total,
        carriedTotal: 0,
        dives: [
          {
            roundNo: 1,
            height: null,
            diverIndexes: [],
            code: "101A",
            dd: 2,
            scores: [5, 5, 5],
            penalty: 0,
            points: total,
            runningTotal: total,
            rankAfter: i + 1,
            performed: true,
            check: "ok",
          },
        ],
      })),
    },
  ],
  problems: [],
});

/**
 * Made-up complete meets, as literal multi-row inserts. Each `full` meet has one event, one result
 * of one diver ("Fictif, Anne") for the shared club, and one dive whose points equal the total, so
 * the admin's result checks are all 0 once another meet holds the shared club (the anchor meet that
 * `beforeEach` seeds). A statement with no row to insert is left out.
 */
const seedStatements = (db: D1Database, meets: SeedMeet[]): D1PreparedStatement[] => {
  const rows = <T>(items: T[], row: (item: T) => string) => items.map(row).join(",\n");
  const full = meets.filter((m) => (m.events ?? "full") !== "none");
  const empty = meets.filter((m) => m.events === "empty");
  const statements = [
    `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES
${rows(meets, (m) => `('sf-${m.n}', '${m.url ?? `https://results.example.invalid/${m.n}.pdf`}', '${slugOf(m.n)}', '2026-09-01T00:00:00Z', 'iss_booklet', '1.0.0', 'ingested', 'iss_booklet/${slugOf(m.n)}.pdf', '[]')`)}`,
    `INSERT INTO meet (id, slug, name, venue, start_date, end_date, published, source_file_id, results_fingerprint) VALUES
${rows(
  meets,
  (m) =>
    `('m-${m.n}', '${slugOf(m.n)}', 'Coupe Fictive ${m.n}', ${sqlText(m.venue === undefined ? "Bassin Fictif" : m.venue)}, ${sqlText(m.startDate)}, ${sqlText(m.startDate)}, ${m.published ?? 0}, 'sf-${m.n}', ${m.parsed === false ? "NULL" : `'${fingerprintOf(m.n)}'`})`,
)}`,
    `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES
${rows(full, (m) => `('ev-${m.n}-1', 'm-${m.n}', 1, 10, 'Filles Open 3 m Finale', 'F', 'Open', '3m', 'final')`)}`,
    `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES
${rows(empty, (m) => `('ev-${m.n}-2', 'm-${m.n}', 2, 20, 'Garçons Open 3 m Finale', 'M', 'Open', '3m', 'final')`)}`,
    `INSERT INTO diver (id, display_name, sex, hidden) VALUES
${rows(full, (m) => `('dv-${m.n}', 'Fictif, Anne', 'F', 0)`)}`,
    `INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES
${rows(full, (m) => `('al-${m.n}', 'dv-${m.n}', 'Fictif, Anne', 'FICTIF ANNE ${m.n}')`)}`,
    `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES
${rows(full, (m) => `('en-${m.n}-1', 'ev-${m.n}-1', 1, 11, 'Open', '${SHARED_CLUB}', 'CFIC', 1, NULL, 30.0, 'ranked')`)}`,
    `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES
${rows(full, (m) => `('en-${m.n}-1', 0, 'dv-${m.n}', 'al-${m.n}', 'Fictif, Anne')`)}`,
    `INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status) VALUES
${rows(full, (m) => `('en-${m.n}-1', 1, '101A', NULL, NULL, 2.0, '[6,6,6,6,6]', NULL, 30.0, 30.0, 1, 1, 'ok')`)}`,
  ];
  return statements
    .filter((statement) => !statement.trimEnd().endsWith("VALUES"))
    .map((statement) => db.prepare(statement));
};

describe("Publishing the ready fall 2026 meets", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("auto-publish-aud");
    worker = await createTestWorker({
      ingestToken: TOKEN,
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: OWNER,
    });
    // The shared club needs a second meet with a result, so no ready meet fails clubOnlyHere.
    await worker.db
      .prepare("INSERT INTO club (id, code, name) VALUES (?, ?, ?)")
      .bind(SHARED_CLUB, "CFIC", "Club fictif")
      .run();
    await seed([{ n: 1, startDate: "2020-01-15", published: 1 }]);
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const seed = async (meets: SeedMeet[]) => {
    await worker.db.batch(seedStatements(worker.db, meets));
  };

  const publish = async (init: RequestInit = { method: "POST" }) =>
    worker.fetch("/api/ingest/publish", {
      ...init,
      headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) },
    });

  const adminMeets = async (): Promise<AdminMeet[]> => {
    const res = await worker.fetch("/admin/api/meets", {
      headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: OWNER }) },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { meets: AdminMeet[] }).meets;
  };

  const versions = async () =>
    (await worker.db
      .prepare("SELECT version, results_version FROM data_version WHERE id = 1")
      .first<{ version: number; results_version: number }>()) as {
      version: number;
      results_version: number;
    };

  /** Every table of the schema (SQLite's own, Cloudflare's and the migration log left out). */
  const tableNames = async (): Promise<string[]> =>
    (
      await worker.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all<{ name: string }>()
    ).results
      .map((row) => row.name)
      .filter(
        (name) =>
          !name.startsWith("sqlite_") && !name.startsWith("_cf_") && name !== "d1_migrations",
      );

  /** Every meet row, the full rows of every other table and the data versions. */
  const snapshot = async (): Promise<Snapshot> => {
    const meets = (await worker.db.prepare("SELECT * FROM meet ORDER BY slug").all())
      .results as Array<Record<string, unknown>>;
    const tables: Record<string, string[]> = {};
    for (const table of await tableNames()) {
      if (table === "data_version") continue;
      const rows = (await worker.db.prepare(`SELECT * FROM "${table}"`).all()).results;
      tables[table] = rows.map((row) => JSON.stringify(row)).sort();
    }
    return { meets, tables, versions: await versions() };
  };

  /**
   * After a publish of `slugs`: every table but `meet`, `ingest_log` and `data_version` holds
   * identical rows; `meet` differs only in `published` on `slugs`; `ingest_log` holds its earlier
   * rows plus the request's audit row when `auditRow` is true (none for a direct call). Returns
   * the new `ingest_log` rows.
   */
  const expectOnlyPublishedChanged = (
    before: Snapshot,
    after: Snapshot,
    slugs: string[],
    label: string,
    auditRow = true,
  ): string[] => {
    const changed = after.meets.flatMap((row, i) =>
      Object.keys(row)
        .filter((column) => row[column] !== before.meets[i]?.[column])
        .map((column) => ({
          slug: row.slug,
          column,
          to: row[column],
        })),
    );
    check(`${label} meet rows before/after`, after.meets.length, before.meets.length);
    check(
      `${label} changed meet cells (only published, to 1)`,
      {
        cells: changed.length,
        columns: [...new Set(changed.map((cell) => cell.column))],
        values: [...new Set(changed.map((cell) => cell.to))],
        slugsMatch:
          changed
            .map((cell) => cell.slug)
            .sort()
            .join() === [...slugs].sort().join(),
      },
      {
        cells: slugs.length,
        columns: slugs.length > 0 ? ["published"] : [],
        values: slugs.length > 0 ? [1] : [],
        slugsMatch: true,
      },
    );
    for (const [table, rows] of Object.entries(before.tables)) {
      if (table === "ingest_log" || table === "meet") continue;
      check(
        `${label} table ${table} rows=${rows.length}, identical`,
        after.tables[table]?.join("\n") === rows.join("\n"),
        true,
      );
    }
    const logBefore = before.tables.ingest_log ?? [];
    const logAfter = after.tables.ingest_log ?? [];
    const added = logAfter.filter((row) => !logBefore.includes(row));
    check(
      `${label} table ingest_log earlier rows=${logBefore.length} kept, new rows`,
      [logBefore.every((row) => logAfter.includes(row)), added.length],
      [true, auditRow ? 1 : 0],
    );
    if (auditRow) {
      const row = JSON.parse(added[0] as string) as Record<string, unknown>;
      check(
        `${label} new ingest_log row kind/status/rows_written`,
        [row.kind, row.status, row.rows_written],
        ["other", 200, 0],
      );
    }
    check(
      `${label} results_version`,
      after.versions.results_version,
      before.versions.results_version,
    );
    return added;
  };

  const published = async () =>
    (
      await worker.db
        .prepare("SELECT slug FROM meet WHERE published = 1 ORDER BY slug")
        .all<{ slug: string }>()
    ).results.map((row) => row.slug);

  test("a ready fall 2026 meet is published, the data version moves once and nothing else changes", async () => {
    await seed([{ n: 2, startDate: "2026-09-12" }]);
    const ready = (await adminMeets()).find((meet) => meet.slug === slugOf(2)) as AdminMeet;
    check(
      "a1 ready meet admin checks",
      Object.values(ready.checks).filter((c) => c > 0),
      [],
    );
    check("a1 ready meet problems/events", [ready.problems, ready.events], [0, 1]);

    const before = await snapshot();
    const res = await publish();
    expect(res.status).toBe(200);
    const body = (await res.json()) as PublishReply;
    check("a1 ready reply", body, {
      published: 1,
      publishedMeets: [{ slug: slugOf(2), name: "Coupe Fictive 2" }],
      held: 0,
      outOfScope: 0,
      alreadyPublished: 0,
      outOfScopeReasons: {},
      reasons: {},
      heldMeets: [],
      storedRows: NO_STORED_ROWS,
    });
    const after = await snapshot();
    check("a1 ready meet.published", (await published()).includes(slugOf(2)), true);
    check("a1 ready data_version.version", after.versions.version, before.versions.version + 1);
    expectOnlyPublishedChanged(before, after, [slugOf(2)], "a1 ready");
  });

  test("the reply counts hidden meets that are public and split records with another sex", async () => {
    await seed([
      { n: 2, startDate: "2026-09-12", published: 1 },
      { n: 3, startDate: "2026-09-13" },
      { n: 4, startDate: "2026-09-14", published: 1 },
    ]);
    await worker.db.batch([
      // A person unpublished meets 2 and 3, and meet 2 is public all the same. Meet 4 only carries
      // a province's hold (old 0), which may stay on a public meet.
      worker.db.prepare(
        "INSERT INTO data_fix_log (fix, kind, id, old, new) VALUES ('owner', 'hide', 'm-2', 1, 0), ('owner', 'hide', 'm-3', 1, 0), ('owner', 'hide', 'm-4', 0, 0)",
      ),
      // dv-3 was split from dv-2, whose results are women's while its record says a man.
      worker.db.prepare(
        "INSERT INTO diver_split (alias_id, from_alias_id, diver_id, undo_through) VALUES ('al-3', 'al-2', 'dv-3', 0)",
      ),
      worker.db.prepare("UPDATE diver SET sex = 'M' WHERE id = 'dv-2'"),
    ]);

    const body = (await (await publish()).json()) as PublishReply;

    expect(body.published).toBe(0);
    expect(body.storedRows).toEqual({
      ownerHidden: 2,
      hiddenPublic: 1,
      splitRecords: 2,
      splitSexMismatch: 1,
    });
  });

  test("a meet read from the results database waits for the owner", async () => {
    await seed([
      {
        n: 2,
        startDate: "2026-09-12",
        url: "https://www.integratedsports.net/dpc/dpc/mresults.asp?id=%209001&meet=700",
      },
    ]);
    const body = (await (await publish()).json()) as PublishReply;
    check(
      "database meet reply",
      [body.published, body.outOfScopeReasons],
      [0, { "results database": 1 }],
    );
    check("database meet published", (await published()).includes(slugOf(2)), false);
  });

  // One test per held case: the meet stays unpublished, nothing is bumped, the reason is reported.
  const outOfScopeCases: Array<[string, string | null, string]> = [
    ["before 2026-08-15", "2026-08-14", `starts before ${AUTO_PUBLISH_FROM}`],
    ["no start date", null, "no start date"],
  ];
  for (const [name, startDate, why] of outOfScopeCases) {
    test(`a meet with ${name} is never touched and is only counted as out of scope`, async () => {
      await seed([{ n: 2, startDate }]);
      const before = await snapshot();
      const body = (await (await publish()).json()) as PublishReply;
      check(`a1 reason=${name} reply`, body, {
        published: 0,
        publishedMeets: [],
        held: 0,
        outOfScope: 1,
        alreadyPublished: 0,
        outOfScopeReasons: { [why]: 1 },
        reasons: {},
        heldMeets: [],
        storedRows: NO_STORED_ROWS,
      });
      const meet = (await adminMeets()).find((m) => m.slug === slugOf(2)) as AdminMeet;
      check(`a1 reason=${name} scopeReason`, scopeReason(meet), why);
      const after = await snapshot();
      check(`a1 reason=${name} published`, (await published()).includes(slugOf(2)), false);
      check(
        `a1 reason=${name} data_version.version`,
        after.versions.version,
        before.versions.version,
      );
      expectOnlyPublishedChanged(before, after, [], `a1 reason=${name}`);
    });
  }

  const heldCases: Array<[string, SeedMeet, string[]]> = [
    ["unparsed", { n: 2, startDate: "2026-09-12", parsed: false }, ["unparsed"]],
    ["no events", { n: 2, startDate: "2026-09-12", events: "none" }, ["no events"]],
    ["emptyEvents", { n: 2, startDate: "2026-09-12", events: "empty" }, ["emptyEvents"]],
    ["noVenue", { n: 2, startDate: "2026-09-12", venue: null }, ["noVenue"]],
  ];
  for (const [name, meet, reasons] of heldCases) {
    test(`a meet held for ${name} stays unpublished and the reason is reported`, async () => {
      await seed([meet]);
      const before = await snapshot();
      const body = (await (await publish()).json()) as PublishReply;
      check(`a1 reason=${name} reply`, body, {
        published: 0,
        publishedMeets: [],
        held: 1,
        outOfScope: 0,
        alreadyPublished: 0,
        outOfScopeReasons: {},
        reasons: Object.fromEntries(reasons.map((reason) => [reason, 1])),
        heldMeets: [{ slug: slugOf(2), name: "Coupe Fictive 2", reasons }],
        storedRows: NO_STORED_ROWS,
      });
      const after = await snapshot();
      check(`a1 reason=${name} published`, (await published()).includes(slugOf(2)), false);
      check(
        `a1 reason=${name} data_version.version`,
        after.versions.version,
        before.versions.version,
      );
      expectOnlyPublishedChanged(before, after, [], `a1 reason=${name}`);
    });
  }

  test("meets outside the window are counted by reason next to a ready one", async () => {
    await seed([
      { n: 2, startDate: "2026-09-12" },
      { n: 3, startDate: "2026-08-14" },
      { n: 4, startDate: null },
    ]);
    const body = (await (await publish()).json()) as PublishReply;
    check("a1 mixed reply", body, {
      published: 1,
      publishedMeets: [{ slug: slugOf(2), name: "Coupe Fictive 2" }],
      held: 0,
      outOfScope: 2,
      alreadyPublished: 0,
      outOfScopeReasons: { [`starts before ${AUTO_PUBLISH_FROM}`]: 1, "no start date": 1 },
      reasons: {},
      heldMeets: [],
      storedRows: NO_STORED_ROWS,
    });
    check(
      "a1 mixed reasons add up to outOfScope",
      Object.values(body.outOfScopeReasons).reduce((sum, n) => sum + n, 0),
      body.outOfScope,
    );
  });

  test("a published meet is never changed", async () => {
    await seed([{ n: 2, startDate: "2026-09-12", published: 1, venue: null }]);
    const meet = (await adminMeets()).find((m) => m.slug === slugOf(2)) as AdminMeet;
    check("a1 published meet fails noVenue", meet.checks.noVenue, 1);
    const before = await snapshot();
    const body = (await (await publish()).json()) as PublishReply;
    check("a1 published meet reply", body, {
      published: 0,
      publishedMeets: [],
      held: 0,
      outOfScope: 0,
      alreadyPublished: 1,
      outOfScopeReasons: {},
      reasons: {},
      heldMeets: [],
      storedRows: NO_STORED_ROWS,
    });
    const after = await snapshot();
    check("a1 published meet still published", (await published()).includes(slugOf(2)), true);
    check(
      "a1 published meet data_version.version",
      after.versions.version,
      before.versions.version,
    );
    expectOnlyPublishedChanged(before, after, [], "a1 published meet");
  });

  test("published meets in scope are counted as already published and never changed", async () => {
    await seed([
      { n: 2, startDate: "2026-09-12", published: 1 },
      { n: 3, startDate: "2026-03-01", published: 1 },
      { n: 4, startDate: null, published: 1 },
      { n: 5, startDate: "2026-10-03" },
    ]);
    const before = await snapshot();
    const body = (await (await publish()).json()) as PublishReply;
    check("a1 already published first reply", body, {
      published: 1,
      publishedMeets: [{ slug: slugOf(5), name: "Coupe Fictive 5" }],
      held: 0,
      outOfScope: 0,
      alreadyPublished: 1,
      outOfScopeReasons: {},
      reasons: {},
      heldMeets: [],
      storedRows: NO_STORED_ROWS,
    });
    check(
      "a1 already published meets still published",
      (await published()).filter((slug) => slug !== slugOf(5)),
      [slugOf(1), slugOf(2), slugOf(3), slugOf(4)].sort(),
    );
    const after = await snapshot();
    expectOnlyPublishedChanged(before, after, [slugOf(5)], "a1 already published");

    const second = (await (await publish()).json()) as PublishReply;
    check("a1 already published second reply", [second.alreadyPublished, second.published], [2, 0]);
  });

  test("an unpublished held meet is not counted as already published", async () => {
    await seed([{ n: 2, startDate: "2026-09-12", venue: null }]);
    const body = (await (await publish()).json()) as PublishReply;
    check("a1 held not already published", [body.alreadyPublished, body.held], [0, 1]);
  });

  test("nothing ready leaves the data version alone", async () => {
    const before = await snapshot();
    const body = (await (await publish()).json()) as PublishReply;
    check("a1 nothing ready reply", body.published, 0);
    const after = await snapshot();
    check("a1 nothing ready version", after.versions, before.versions);
  });

  test("a retried run still names the meets its first call published; another run does not", async () => {
    await seed([{ n: 2, startDate: "2026-09-12" }]);
    const call = async (run: string) => {
      const res = await publish({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ run }),
      });
      const reply = (await res.json()) as PublishReply;
      return [reply.published, reply.publishedMeets];
    };
    const first = crypto.randomUUID();
    const named = [1, [{ slug: slugOf(2), name: "Coupe Fictive 2" }]];
    check("first call", await call(first), named);
    check("its retry", await call(first), named);
    check("the next run", await call(crypto.randomUUID()), [0, []]);
  });

  test("R2 that fails keeps no names for a retry and still publishes", async () => {
    await seed([{ n: 2, startDate: "2026-09-12" }]);
    const down = async () => {
      throw new Error("R2 down");
    };

    const reply = await publishReadyMeets(
      { DB: worker.db, RAW: { get: down, put: down, head: down, delete: down } } as unknown as Pick<
        Bindings,
        "DB" | "RAW"
      >,
      crypto.randomUUID(),
    );

    expect(reply.publishedMeets).toEqual([{ slug: slugOf(2), name: "Coupe Fictive 2" }]);
    expect((await published()).includes(slugOf(2))).toBe(true);
  });

  test("more than 100 ready meets publish in batches of at most 100", async () => {
    const total = 230;
    const meets: SeedMeet[] = Array.from({ length: total }, (_, i) => ({
      n: 100 + i,
      startDate: "2026-10-03",
    }));
    await seed(meets);
    check("a3 batch size", PUBLISH_BATCH, 100);
    const before = await snapshot();
    const res = await publish();
    expect(res.status).toBe(200);
    const body = (await res.json()) as PublishReply;
    check("a3 batch reply", [body.published, body.held, body.outOfScope], [total, 0, 0]);
    const after = await snapshot();
    check(
      "a3 batch data_version.version +3 (100, 100, 30)",
      after.versions.version - before.versions.version,
      3,
    );
    check("a3 batch published meets", (await published()).length, total + 1);
    expectOnlyPublishedChanged(
      before,
      after,
      meets.map((m) => slugOf(m.n)),
      "a3 batch",
    );
  });

  test("the publish step alone writes only meet.published and the data version", async () => {
    const meets: SeedMeet[] = [
      { n: 2, startDate: "2026-09-12" },
      { n: 3, startDate: "2026-09-13" },
      { n: 4, startDate: "2026-10-03" },
      { n: 5, startDate: "2026-09-20", venue: null },
    ];
    await seed(meets);
    // Five change rows and a results_version of 5: the first admin load builds the checks copy
    // tagged 5 and, unless told to keep it, deletes the change rows up to 5.
    await worker.db.batch([
      ...[1, 2, 3, 4, 5].map((v) =>
        worker.db
          .prepare("INSERT INTO results_change (version, touched) VALUES (?, ?)")
          .bind(v, '{"meets":[]}'),
      ),
      worker.db.prepare("UPDATE data_version SET results_version = 5 WHERE id = 1"),
    ]);
    const changeRows = async () =>
      (
        await worker.db
          .prepare("SELECT version FROM results_change ORDER BY version")
          .all<{ version: number }>()
      ).results.map((row) => row.version);
    const copyBefore = await worker.raw.head("derived/admin-meet-checks.json");
    check("a3 direct call R2 derived copy before", copyBefore !== null, false);
    check("a3 direct call results_change before", await changeRows(), [1, 2, 3, 4, 5]);

    const before = await snapshot();
    const reply = await publishReadyMeets({ DB: worker.db, RAW: worker.raw } as unknown as Pick<
      Bindings,
      "DB" | "RAW"
    >);
    check(
      "a3 direct call reply [published, held, outOfScope]",
      [reply.published, reply.held, reply.outOfScope],
      [3, 1, 0],
    );
    const after = await snapshot();
    check("a3 direct call results_change after", await changeRows(), [1, 2, 3, 4, 5]);
    check(
      "a3 direct call R2 derived copy written",
      (await worker.raw.head("derived/admin-meet-checks.json")) !== null,
      true,
    );
    check(
      "a3 direct call data_version.version +1",
      after.versions.version - before.versions.version,
      1,
    );
    expectOnlyPublishedChanged(
      before,
      after,
      [slugOf(2), slugOf(3), slugOf(4)],
      "a3 direct call",
      false,
    );
  });

  test("an opened province publishes every season; Quebec and closed provinces keep the window", async () => {
    await seed([
      { n: 2, startDate: "2019-02-08" },
      { n: 3, startDate: "2019-02-09" },
      { n: 4, startDate: "2019-02-10" },
      { n: 5, startDate: null },
      { n: 6, startDate: "2019-02-11", venue: null },
      { n: 7, startDate: "2019-02-12" },
    ]);
    // 2, 5, 6 and 7 are Manitoba's, 3 is Ontario's, 4 stays Quebec's; a data fix unpublished 7 as a
    // second copy.
    await worker.db.batch([
      worker.db.prepare("UPDATE meet SET province = 'MB' WHERE id IN ('m-2', 'm-5', 'm-6', 'm-7')"),
      worker.db.prepare("UPDATE meet SET province = 'ON' WHERE id = 'm-3'"),
      worker.db.prepare(
        "INSERT INTO data_fix_log (fix, kind, id, old, new) VALUES ('0024', 'hide', 'm-7', 1, 0)",
      ),
    ]);
    const reply = await publishReadyMeets({
      DB: worker.db,
      RAW: worker.raw,
      PROVINCES_PUBLIC: "MB",
    } as unknown as Pick<Bindings, "DB" | "RAW" | "PROVINCES_PUBLIC">);
    check("opened province published", reply.published, 1);
    check("opened province held", reply.reasons, { noVenue: 1 });
    check("opened province left alone", reply.outOfScopeReasons, {
      [`starts before ${AUTO_PUBLISH_FROM}`]: 2,
      "no start date": 1,
      "second copy": 1,
    });
    check("opened province meets", await published(), [slugOf(1), slugOf(2)]);
  });

  test("no meet from before September 2010 publishes by itself, in an opened province either", async () => {
    await seed([
      { n: 2, startDate: "2010-08-31" },
      { n: 3, startDate: "1999-03-05" },
      { n: 4, startDate: "2010-09-01" },
    ]);
    await worker.db.prepare("UPDATE meet SET province = 'ON' WHERE id <> 'm-1'").run();
    for (const PROVINCES_PUBLIC of ["ON", "all"]) {
      const reply = await publishReadyMeets({
        DB: worker.db,
        RAW: worker.raw,
        PROVINCES_PUBLIC,
      } as unknown as Pick<Bindings, "DB" | "RAW" | "PROVINCES_PUBLIC">);
      check(`${PROVINCES_PUBLIC} left alone`, reply.outOfScopeReasons, {
        [`starts before ${NEVER_AUTO_PUBLISH_BEFORE}`]: 2,
      });
    }
    check("meets published", await published(), [slugOf(1), slugOf(4)]);
  });

  /** An /admin publish or unpublish, as the owner's page sends it. */
  const byHand = async (path: string, body: object) => {
    const res = await worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: OWNER }),
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
  };
  const setOne = (slug: string, value: boolean) =>
    byHand(`/admin/api/meets/${slug}/publish`, { published: value });
  const setMany = (slugs: string[], value: boolean) =>
    byHand("/admin/api/meets/publish", { slugs, published: value });
  const publishStep = async () => (await (await publish()).json()) as PublishReply;
  const ownerMarks = async () =>
    (
      await worker.db
        .prepare("SELECT id FROM data_fix_log WHERE fix = 'owner' AND kind = 'hide' ORDER BY id")
        .all<{ id: string }>()
    ).results.map((row) => row.id);

  test("a meet unpublished in either route stays so until it is published by hand", async () => {
    await seed([
      { n: 2, startDate: "2026-09-12" },
      { n: 3, startDate: "2026-09-13" },
    ]);
    expect((await publishStep()).published).toBe(2);

    await setOne(slugOf(2), false);
    await setMany([slugOf(3)], false);
    const hidden = await publishStep();
    check(
      "hidden meets stay unpublished",
      [hidden.published, hidden.outOfScopeReasons],
      [0, { "unpublished by the owner": 2 }],
    );
    check("hidden meets", await published(), [slugOf(1)]);

    await setOne(slugOf(2), true);
    await setMany([slugOf(3)], true);
    check("publishing by hand lifts the mark", await ownerMarks(), []);
    check("published again", await published(), [slugOf(1), slugOf(2), slugOf(3)]);
  });

  test("0030 marks the meets unpublished before the mark existed, and only those", async () => {
    await seed([
      { n: 2, startDate: "2026-09-12" },
      { n: 3, startDate: "2026-09-13" },
      { n: 4, startDate: "2026-09-14", published: 1 },
      { n: 5, startDate: "2026-09-15" },
    ]);
    // 2, 4 and 5 were public when provinces came; a data fix unpublished 5 since, a person 2.
    await worker.db.batch([
      worker.db.prepare("UPDATE meet SET kept_public = 1 WHERE id IN ('m-2', 'm-4', 'm-5')"),
      worker.db.prepare(
        "INSERT INTO data_fix_log (fix, kind, id, old, new) VALUES ('0024', 'hide', 'm-5', 1, 0)",
      ),
    ]);
    await applyMigration(worker.db, "0030_unpublished_meet_marks.sql");
    check("marked meets", await ownerMarks(), ["m-2"]);

    const reply = await publishStep();
    check(
      "the nightly after it",
      [reply.published, reply.outOfScopeReasons],
      [1, { "unpublished by the owner": 1, "second copy": 1 }],
    );
    check("only the never-public meet is new", await published(), [
      slugOf(1),
      slugOf(3),
      slugOf(4),
    ]);
  });

  test("0031 holds the Ontario meets stored unpublished, and no other", async () => {
    await seed([
      { n: 2, startDate: "2026-09-12" },
      { n: 3, startDate: "2026-09-13", published: 1 },
      { n: 4, startDate: "2026-09-14" },
    ]);
    await worker.db.batch([
      worker.db.prepare("UPDATE meet SET province = 'ON' WHERE id IN ('m-2', 'm-3')"),
    ]);
    await applyMigration(worker.db, "0031_ontario_hold.sql");
    check("marked meets", await ownerMarks(), ["m-2"]);

    await publishStep();
    check("the Ontario one stays held", await published(), [slugOf(1), slugOf(3), slugOf(4)]);
  });

  const read = (
    file: string,
    booklet: ParsedBooklet,
    { parserVersion = "1.12.0", fetchedAt = "2026-10-05T00:00:00Z" } = {},
  ) =>
    storeBookletAtomic(
      worker.db,
      {
        url: `https://results.example.invalid/${file}.pdf`,
        sha256: file.repeat(64),
        fetchedAt,
        parserVersion,
      },
      booklet,
      { reread: parserVersion !== "1.12.0" },
    );
  /** A published meet of the club, so no later booklet fails clubOnlyHere. */
  const readAnchor = async () => {
    await read("a", bookletOf("Coupe Ancre", [["ANCRE, Zoe", 40]]));
    await setOne("a".repeat(64), true);
  };

  test("no later import brings back a meet the owner unpublished, nor a second copy of it", async () => {
    await readAnchor();
    await read(
      "b",
      bookletOf("Coupe Jaune", [
        ["FICTIF, Ada", 50],
        ["FICTIF, Bea", 45],
        ["FICTIF, Cleo", 41],
      ]),
    );
    expect((await publishStep()).published).toBe(1);
    await setOne("b".repeat(64), false);

    // The same file read again by a newer parser.
    await read(
      "b",
      bookletOf("Coupe Jaune", [
        ["FICTIF, Ada", 51],
        ["FICTIF, Bea", 45],
        ["FICTIF, Cleo", 41],
      ]),
      { parserVersion: "1.13.0" },
    );
    check("re-read meet stays unpublished", (await publishStep()).published, 0);

    // Another file of the same meet, under another name and without one of the results.
    await read(
      "c",
      bookletOf("Coupe Jaune - Resultats", [
        ["FICTIF, Ada", 51],
        ["FICTIF, Bea", 45],
      ]),
    );
    const copy = await publishStep();
    check(
      "second copy stays unpublished",
      [copy.published, copy.outOfScopeReasons],
      [0, { "unpublished by the owner": 1, "copy of a meet the owner unpublished": 1 }],
    );

    // The same divers at another meet: other totals, so it is no copy.
    await read(
      "d",
      bookletOf("Coupe Verte", [
        ["FICTIF, Ada", 60],
        ["FICTIF, Bea", 55],
      ]),
    );
    expect((await publishStep()).published).toBe(1);
    check("only the other meets are public", await published(), [
      slugOf(1),
      "a".repeat(64),
      "d".repeat(64),
    ]);
  });

  test("a re-read that turns an unpublished meet into an earlier one keeps it unpublished", async () => {
    await readAnchor();
    await read("e", bookletOf("Coupe Bleue", [["FICTIF, Ada", 70]]), {
      fetchedAt: "2026-10-01T00:00:00Z",
    });
    await read("f", bookletOf("Coupe Rouge", [["FICTIF, Bea", 72]]));
    await setMany(["f".repeat(64)], false);

    // The newer parser reads the results the earlier file holds: the two meets become the earlier one.
    await read("f", bookletOf("Coupe Bleue", [["FICTIF, Ada", 70]]), { parserVersion: "1.13.0" });
    const reply = await publishStep();
    check(
      "merged meet stays unpublished",
      [reply.published, reply.outOfScopeReasons],
      [0, { "unpublished by the owner": 1 }],
    );
    const [kept] = (
      await worker.db
        .prepare("SELECT id FROM meet WHERE slug = ?")
        .bind("e".repeat(64))
        .all<{ id: string }>()
    ).results;
    check("the mark moved to the meet that stays", await ownerMarks(), [kept.id]);
  });

  test("the route needs the ingest token and POST", async () => {
    const noToken = await worker.fetch("/api/ingest/publish", { method: "POST" });
    check("a1 route without token", noToken.status, 401);
    const get = await publish({ method: "GET" });
    check("a1 route GET status", get.status, 405);
    check("a1 route GET allow", get.headers.get("allow"), "POST");
  });

  test("heldReasons agrees with the admin's clean rule", () => {
    const clean: AdminMeet = {
      slug: slugOf(9),
      name: "Coupe Fictive 9",
      venue: "Bassin Fictif",
      city: null,
      level: null,
      edited: false,
      startDate: "2026-09-12",
      endDate: "2026-09-12",
      source: "results.example.invalid",
      events: 1,
      dives: 1,
      problems: 0,
      published: false,
      checks: {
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
      },
    };
    check("a1 parity all-zero", [heldReasons(clean, true), adminReviewCount(clean)], [[], 0]);
    for (const key of Object.keys(clean.checks) as Array<keyof AdminMeet["checks"]>) {
      const meet = { ...clean, checks: { ...clean.checks, [key]: 2 } };
      check(
        `a1 parity check=${key}`,
        [heldReasons(meet, true), adminReviewCount(meet)],
        [[key], 1],
      );
    }
    const withProblems = { ...clean, problems: 3 };
    check(
      "a1 parity problems=3",
      [heldReasons(withProblems, true), adminReviewCount(withProblems)],
      [["parse problems"], 1],
    );
    check(
      "a1 order",
      heldReasons(
        { ...clean, events: 0, problems: 1, checks: { ...clean.checks, noVenue: 1 } },
        false,
      ),
      ["unparsed", "no events", "noVenue", "parse problems"],
    );
  });
});
