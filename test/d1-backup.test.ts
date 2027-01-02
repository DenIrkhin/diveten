import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BackupError, check, type Deps, pageCode, report } from "../scripts/d1-backup.ts";
import { LISTED_BOOKLETS, ONTARIO_BOOKLETS } from "../src/ingest/source-pages.ts";

const REPO = resolve(__dirname, "..");
const ADDRESS = "https://signed.example/export?key=abc";
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The statements that rebuild `db`, as `wrangler d1 export` writes them. */
function dump(db: Database): string {
  const objects = db
    .query<{ type: string; name: string; sql: string }, []>(
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type <> 'table'",
    )
    .all();
  const rows = objects
    .filter((object) => object.type === "table")
    .flatMap(({ name }) => {
      const columns = db
        .query<{ name: string }, []>(`PRAGMA table_info("${name}")`)
        .all()
        .map((column) => `quote("${column.name}")`);
      return db
        .query<{ v: string }, []>(`SELECT ${columns.join(" || ',' || ")} AS v FROM "${name}"`)
        .all()
        .map((row) => `INSERT INTO "${name}" VALUES(${row.v});`);
    });
  return [...objects.map((object) => `${object.sql};`), ...rows].join("\n");
}

/**
 * A repository with one migration more than the live database, `0099_<migration>`, and a fake
 * wrangler over that database: one meet with one result of one athlete. `unapplied` names a
 * migration of the repository that the live database has not had.
 */
function setUp(migration?: { name: string; sql: string }, unapplied?: string) {
  const dir = mkdtempSync(join(tmpdir(), "d1-backup-"));
  made.push(dir);
  cpSync(join(REPO, "db/migrations"), join(dir, "db/migrations"), { recursive: true });
  for (const file of ["mixed-pages-count.sql", "mixed-pages-apart.sql"]) {
    cpSync(join(REPO, "scripts", file), join(dir, "scripts", file));
  }
  const temp = join(dir, "temp");
  mkdirSync(temp);

  const live = new Database(":memory:");
  live.exec("CREATE TABLE d1_migrations (name TEXT)");
  for (const name of [...new Bun.Glob("*.sql").scanSync(join(dir, "db/migrations"))].sort()) {
    if (name === unapplied) continue;
    live.exec(readFileSync(join(dir, "db/migrations", name), "utf8"));
    live.query("INSERT INTO d1_migrations VALUES (?1)").run(name);
  }
  live.exec(`
    INSERT INTO source_file VALUES ('s1','u','h','2026-01-01','iss_booklet','1','ingested','k','[]');
    INSERT INTO meet (id, slug, name, source_file_id) VALUES ('m1','m','M','s1');
    INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
      VALUES ('e1','m1',1,1,'T','A');
    INSERT INTO diver (id, display_name, sex) VALUES ('d1','SEEDNAME, A','F'), ('d2','OTHERNAME, B','F');
    INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
      VALUES ('a1','d1','SEEDNAME, A','seedname a'), ('a2','d2','OTHERNAME, B','othername b');
    INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status)
      VALUES ('n1','e1',1,2,'G',10,'ranked');
    INSERT INTO entry_diver VALUES ('n1',0,'d1','a1','SEEDNAME, A');
  `);
  if (migration) writeFileSync(join(dir, "db/migrations", `0099_${migration.name}`), migration.sql);

  const calls: string[] = [];
  const lines: string[] = [];
  const answers: Record<string, number> = {};
  const deps: Deps = {
    root: dir,
    temp,
    byHand: false,
    now: () => new Date("2026-01-02T03:04:05Z"),
    log: (line) => lines.push(line),
    wrangler: async (args) => {
      const command = args.slice(0, 3).join(" ");
      calls.push(command);
      const code = answers[command] ?? 0;
      if (code !== 0) return { code, stdout: ADDRESS };
      if (command === "d1 execute diveten") {
        const rows = live.query(args.at(-1) ?? "").all();
        return { code, stdout: JSON.stringify([{ results: rows }]) };
      }
      if (command === "d1 time-travel info") return { code, stdout: '{"bookmark":"0001-ab"}' };
      if (command === "d1 export diveten") writeFileSync(args.at(-1) ?? "", dump(live));
      return { code, stdout: ADDRESS };
    },
  };
  const leftovers = () =>
    ["d1-export.sql", "d1-original.sqlite", "d1-copy.sqlite"].filter((file) =>
      existsSync(join(temp, file)),
    );
  return { deps, live, calls, lines, answers, leftovers };
}

describe("D1 backup before a migration", () => {
  test("leaves the database alone when nothing is pending", async () => {
    const { deps, calls } = setUp();
    await check(deps);
    expect(calls).toEqual(["d1 execute diveten"]);
  });

  test("proves the export and the data fix, printing no name and keeping no file", async () => {
    const { deps, lines, leftovers } = setUp({
      name: "a_data_fixes.sql",
      sql: "UPDATE entry SET total = 11 WHERE id = 'n1' AND total = 10;",
    });
    await check(deps);
    const log = lines.join("\n");
    expect(log).toContain("0001-ab");
    expect(log).toContain("entry: 1 rows out, 1 rows in");
    expect(log).toContain("athlete links changed: 0");
    expect(log).not.toContain("NAME");
    expect(log).not.toContain(ADDRESS);
    expect(leftovers()).toEqual([]);
  });

  test("codes a page with no club in common and flags the twin meets, printing no initials", async () => {
    const { deps, live, lines } = setUp();
    deps.byHand = true;
    deps.codeKey = "test-key";
    // The athlete dived for CAMO in Quebec and for TDA at a public Ontario meet.
    live.exec(`
      UPDATE source_file SET sha256 = 'dc6abaac' || substr(sha256, 9);
      UPDATE meet SET published = 1;
      UPDATE entry SET raw_club = 'CAMO';
      INSERT INTO source_file VALUES ('s2','u2','h2','2026-01-01','iss_booklet','1','ingested','k','[]');
      INSERT INTO meet (id, slug, name, source_file_id, province, kept_public, published)
        VALUES ('m2','n','N','s2','ON',1,1);
      INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
        VALUES ('e2','m2',1,1,'T','A');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status, raw_club)
        VALUES ('n2','e2',1,2,'G',10,'ranked','TDA');
      INSERT INTO entry_diver VALUES ('n2',0,'d1','a1','SEEDNAME, A');
    `);
    await check(deps);
    expect(lines).toContain("meet of file dc6abaac: published=1");
    expect(lines).toContain("meet of file 1acd74a7: published=not stored");
    expect(lines).toContain("pages seen today with no club in common: 1");
    expect(lines).toContain(`page code ${pageCode("test-key", "S. A.", "CAMO", "ON TDA")}`);
    expect(lines.join("\n")).not.toContain("S. A.");
    expect(lines.join("\n")).not.toContain("NAME");

    // With no key, the count alone: a plain digest of initials and clubs could be reversed.
    lines.length = 0;
    deps.codeKey = undefined;
    await check(deps);
    expect(lines).toContain("pages seen today with no club in common: 1");
    expect(lines.join("\n")).not.toContain("page code");
  });

  test("prints the province split's numbers before it on the copy and after it on the live database", async () => {
    const split = "0023_province_links.sql";
    const { deps, live, lines, leftovers } = setUp(undefined, split);
    // The athlete's page holds a Quebec result and an Ontario one.
    live.exec(`
      INSERT INTO source_file VALUES ('s2','u2','h2','2026-01-01','iss_booklet','1','ingested','k','[]');
      INSERT INTO meet (id, slug, name, source_file_id, province) VALUES ('m2','n','N','s2','ON');
      INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
        VALUES ('e2','m2',1,1,'T','A');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status)
        VALUES ('n2','e2',1,2,'G',10,'ranked');
      INSERT INTO entry_diver VALUES ('n2',0,'d1','a1','SEEDNAME, A');
      INSERT INTO dive (entry_id, round_no, code, dd, scores, points, running_total, performed, check_status)
        VALUES ('n2',1,'101B',1.5,'[]',10,10,1,'ok');
    `);
    await check(deps);
    expect(lines).toContain(
      "province split before: divers=2 entry_diver=2 dive=1 mixed_pages=1 diver_split=0",
    );
    expect(lines.join("\n")).not.toContain("NAME");

    live.exec(readFileSync(join(deps.root, "db/migrations", split), "utf8"));
    lines.length = 0;
    await report(deps);
    expect(lines[0]).toBe(
      "province split after, live: divers=3 entry_diver=2 dive=1 mixed_pages=0 diver_split=1",
    );
    expect(lines.join("\n")).not.toContain("NAME");
    expect(leftovers()).toEqual([]);
  });

  test("stops a data fix that gives a result to another athlete", async () => {
    const { deps, lines, leftovers } = setUp({
      name: "a_data_fixes.sql",
      sql: "UPDATE entry_diver SET diver_id = 'd2', alias_id = 'a2' WHERE entry_id = 'n1';",
    });
    await expect(check(deps)).rejects.toThrow("athlete links would change");
    expect(lines.join("\n")).not.toContain("NAME");
    expect(leftovers()).toEqual([]);
  });

  test("stops when the restored copy holds other row counts than the live database", async () => {
    const { deps, live, leftovers } = setUp({ name: "a.sql", sql: "SELECT 1;" });
    const run = deps.wrangler;
    deps.wrangler = async (args) => {
      const answer = await run(args);
      // A row that the export, already written, does not hold.
      if (args[1] === "export") {
        live.exec("INSERT INTO diver (id, display_name, sex) VALUES ('d3','LATE, C','F')");
      }
      return answer;
    };
    await expect(check(deps)).rejects.toThrow("diver 2 of 3");
    expect(leftovers()).toEqual([]);
  });

  test("reads back how many rows each data fix changed", async () => {
    const { deps, live, lines } = setUp();
    live.exec(
      "INSERT INTO data_fix_log VALUES ('0024','entry','n1','c1','c2'), ('0024','entry','n2','c1','c2')",
    );
    await report(deps);
    expect(lines).toContain("live data fix 0024: entry rows changed: 2");
  });

  /** The seeded meet made a published Quebec one, and the athlete also in a listed booklet's meet. */
  function withListedMeet(province: "ON" | "QC") {
    const set = setUp();
    set.live.exec(`
      UPDATE meet SET start_date = '2016-02-06', published = 1;
      INSERT INTO source_file VALUES ('s2','${ONTARIO_BOOKLETS[0]}','h2','2026-01-01','iss_booklet','1','ingested','k','[]');
      INSERT INTO meet (id, slug, name, source_file_id, province, start_date)
        VALUES ('m2','n','Ontario Open','s2','${province}','2024-01-27');
      INSERT INTO meet_source VALUES ('m2','s2');
      INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
        VALUES ('e2','m2',1,1,'T','A');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status)
        VALUES ('n2','e2',1,2,'G',10,'ranked');
      INSERT INTO entry_diver VALUES ('n2',0,'d1','a1','SEEDNAME, A');
    `);
    set.deps.codeKey = "test-key";
    return set;
  }

  const seeded = (...days: string[]) => ({ code: pageCode("test-key", "SEEDNAME, A"), days });
  const JOINS_LINE = "listed booklets: athletes otherwise known only outside Ontario";
  const WATCHED_LINE =
    "watched athlete: in every Quebec meet looked at, published, with Ontario results on the same record (no while they are on a record not yet merged)";

  test("lists a listed booklet's meet and answers once for the watched athlete, naming nobody", async () => {
    const { deps, lines } = withListedMeet("ON");
    await report(deps, seeded("2016-02-06"));
    expect(lines).toEqual([
      "published meets outside Quebec and Ontario, not public before the provinces: 0 (national by name: 0; the rest: BC 0, AB 0, SK 0, MB 0, NL 0)",
      "published meets dated before 2010: 0 (QC 0, ON 0, BC 0, AB 0, SK 0, MB 0, NL 0); published with no date: 0",
      "meet: ON | 2024-01-27 | Ontario Open | published=0 | results=1 | listed booklet",
      `listed booklets stored: 1 of ${ONTARIO_BOOKLETS.length}, results on their meets: 1`,
      `${WATCHED_LINE}: yes`,
      `${JOINS_LINE}: 1 (clubs from outside Ontario: 0, Ontario or unknown club: 1)`,
    ]);

    // One of the days missing: the same single answer, no.
    lines.length = 0;
    await report(deps, seeded("2016-02-06", "2016-04-02"));
    expect(lines.at(-2)).toBe(`${WATCHED_LINE}: no`);
  });

  test("counts visiting clubs' athletes apart from those under an Ontario or unknown club", async () => {
    const { deps, live, lines } = withListedMeet("ON");
    // Three athletes with a Quebec result and a listed one: a Quebec club's visitor (printed with
    // its tier, and also in a synchro pair of two clubs), an Ontario club's, and one of a club
    // DiveTen does not know.
    live.exec(`
      UPDATE entry SET raw_club = 'T1 CAMO' WHERE id = 'n2';
      INSERT INTO diver (id, display_name, sex) VALUES ('d3','THIRDNAME, C','F');
      INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
        VALUES ('a3','d3','THIRDNAME, C','thirdname c');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status, raw_club)
        VALUES ('n3','e1',2,3,'G',10,'ranked',NULL), ('n4','e2',2,3,'G',10,'ranked','TDA'),
          ('n5','e1',3,4,'G',10,'ranked',NULL), ('n6','e2',3,4,'G',10,'ranked','NOWHERE DC'),
        ('n7','e2',4,5,'G',10,'ranked','CAMO,PCDC');
      INSERT INTO entry_diver VALUES ('n3',0,'d2','a2','OTHERNAME, B'), ('n4',0,'d2','a2','OTHERNAME, B'),
        ('n5',0,'d3','a3','THIRDNAME, C'), ('n6',0,'d3','a3','THIRDNAME, C'),
        ('n7',0,'d1','a1','SEEDNAME, A');
    `);
    await report(deps);
    expect(lines).toContain(
      `${JOINS_LINE}: 3 (clubs from outside Ontario: 1, Ontario or unknown club: 2)`,
    );
    expect(lines.join("\n")).not.toContain("NAME");
  });

  test.each([
    [
      "D1's code",
      JSON.stringify({ error: { text: "SEEDNAME, A failed", code: 7429 } }),
      ", D1 error code 7429",
    ],
    ["no code", JSON.stringify({ error: { text: "SEEDNAME, A [code: 7429]" } }), ""],
    ["a code that is not a number", JSON.stringify({ error: { code: "SEEDNAME, A" } }), ""],
    ["no JSON", "SEEDNAME, A [code: 7429]", ""],
  ])("warns of a failed read with %s and nothing else, then reads on", async (_, stdout, code) => {
    const { deps, lines } = withListedMeet("ON");
    const run = deps.wrangler;
    deps.wrangler = async (args) =>
      args.at(-1)?.startsWith("SELECT DISTINCT date") ? { code: 1, stdout } : run(args);
    await report(deps, seeded("2016-02-06"));
    expect(lines.at(-2)).toBe(`::warning::watched athlete: wrangler ended with exit 1${code}`);
    expect(lines.at(-1)).toStartWith(JOINS_LINE);
    expect(lines.join("\n")).not.toContain("NAME");
  });

  test("answers no when two records under one name share the days between them", async () => {
    const { deps, live, lines } = withListedMeet("ON");
    live.exec(`
      INSERT INTO diver (id, display_name, sex) VALUES ('d3','SEEDNAME, A','F');
      INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
        VALUES ('a3','d3','SEEDNAME, A','seedname a 2');
      INSERT INTO source_file VALUES ('s3','u3','h3','2026-01-01','iss_booklet','1','ingested','k','[]');
      INSERT INTO meet (id, slug, name, source_file_id, start_date, published)
        VALUES ('m3','o','O','s3','2016-04-02',1);
      INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
        VALUES ('e3','m3',1,1,'T','A');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status)
        VALUES ('n3','e3',1,2,'G',10,'ranked');
      INSERT INTO entry_diver VALUES ('n3',0,'d3','a3','SEEDNAME, A');
    `);
    await report(deps, seeded("2016-02-06", "2016-04-02"));
    expect(lines.at(-2)).toBe(`${WATCHED_LINE}: no`);
  });

  test("answers yes for a split athlete only once the two records are merged", async () => {
    const split = "0023_province_links.sql";
    const { deps, live, lines } = setUp(undefined, split);
    live.exec(`
      UPDATE meet SET start_date = '2016-02-06', published = 1;
      INSERT INTO source_file VALUES ('s2','u2','h2','2026-01-01','iss_booklet','1','ingested','k','[]');
      INSERT INTO meet (id, slug, name, source_file_id, province) VALUES ('m2','n','N','s2','ON');
      INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
        VALUES ('e2','m2',1,1,'T','A');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status)
        VALUES ('n2','e2',1,2,'G',10,'ranked');
      INSERT INTO entry_diver VALUES ('n2',0,'d1','a1','SEEDNAME, A');
    `);
    live.exec(readFileSync(join(deps.root, "db/migrations", split), "utf8"));
    deps.codeKey = "test-key";

    // The split leaves a pair waiting, so a line about it follows the last report's answers.
    await report(deps, seeded("2016-02-06"));
    expect(lines.filter((line) => line.startsWith(WATCHED_LINE)).at(-1)).toBe(
      `${WATCHED_LINE}: no`,
    );

    live.exec("UPDATE entry_diver SET diver_id = 'd1' WHERE entry_id = 'n2'");
    await report(deps, seeded("2016-02-06"));
    expect(lines.filter((line) => line.startsWith(WATCHED_LINE)).at(-1)).toBe(
      `${WATCHED_LINE}: yes`,
    );
  });

  test("counts the meets published outside what was opened", async () => {
    const { deps, live, lines } = setUp();
    live.exec(`
      UPDATE meet SET published = 1, start_date = '2016-02-06';
      INSERT INTO source_file SELECT 's' || value, 'u' || value, 'h' || value, '2026-01-01',
        'iss_booklet', '1', 'ingested', 'k', '[]' FROM json_each('[2,3,4,5,6]');
      INSERT INTO meet (id, slug, name, source_file_id, province, start_date, published, kept_public)
        VALUES ('m2','n','Open Example','s2','BC','2009-12-31',1,0),
          ('m3','o','Canadian Nationals','s3','AB','2024-01-27',1,0),
          ('m4','p','Older Public','s4','MB','2024-01-27',1,1),
          ('m5','q','Hidden Example','s5','SK','2008-01-01',0,0),
          ('m6','r','Undated Example','s6','ON',NULL,1,0);
    `);
    await report(deps);
    expect(lines).toContain(
      "published meets outside Quebec and Ontario, not public before the provinces: 2 (national by name: 1; the rest: BC 1, AB 0, SK 0, MB 0, NL 0)",
    );
    expect(lines).toContain(
      "published meets dated before 2010: 1 (QC 0, ON 0, BC 1, AB 0, SK 0, MB 0, NL 0); published with no date: 1",
    );
  });

  test("counts the merges the Duplicates page doubts, and those the import would let through", async () => {
    const { deps, live, lines } = setUp();
    // One diver kept two merged names: one from another club, one from the same.
    live.exec(`
      INSERT INTO club (id, code, name) VALUES ('c1','AAA','AAA'), ('c2','BBB','BBB');
      UPDATE entry SET club_id = 'c1';
      INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
        VALUES ('a3','d1','SEEDNAME, A ','seedname a 2'), ('a4','d1','SEEDNAME,  A','seedname a 3');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status, club_id)
        VALUES ('n3','e1',2,3,'G',10,'ranked','c2'), ('n4','e1',3,4,'G',10,'ranked','c1');
      INSERT INTO entry_diver VALUES ('n3',0,'d1','a3','SEEDNAME, A'), ('n4',0,'d1','a4','SEEDNAME, A');
      INSERT INTO merge_candidate (id, alias_a, alias_b, score, status, resolution_key)
        VALUES ('k3','a1','a3',1,'merged','r3'), ('k4','a1','a4',0.7,'merged','r4'),
          ('k5','a1','a2',0.7,'open',NULL);
      INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
          discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
        VALUES ('k3','r3','2026-12-31T02:00:00.000Z','d1','x3','SEEDNAME, A','F',0,'F',0,'["a3"]','[]'),
          ('k4','r4','2026-12-31T20:00:00.000Z','d1','x4','SEEDNAME, A','F',0,'F',0,'["a4"]','[]');
    `);
    // A reversed name whose only shared label is a country: the import lets it through, and the
    // page doubts it, for the two sides dive for two clubs.
    live.exec(`
      INSERT INTO club (id, code, name) VALUES ('c3','BOARDWORK','BOARDWORK'), ('c4','CAMO','CAMO'),
        ('c5','CAN','CAN');
      UPDATE diver_alias SET normalized = 'othername, b' WHERE id = 'a2';
      INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES ('a5','d2','B, OTHERNAME','b, othername');
      INSERT INTO source_file SELECT 's' || value, 'u' || value, 'h' || value, '2026-01-01',
        'iss_booklet', '1', 'ingested', 'k', '[]' FROM json_each('[7,8]');
      INSERT INTO meet (id, slug, name, source_file_id) VALUES ('m7','s','S','s7'), ('m8','t','T','s8');
      INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
        VALUES ('e7','m7',1,1,'T','A'), ('e8','m8',1,1,'T','A');
      INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status, club_id)
        VALUES ('n7','e7',1,2,'G',10,'ranked','c3'), ('n8','e7',2,3,'G',10,'ranked','c5'),
          ('n9','e8',1,2,'G',10,'ranked','c4'), ('n10','e8',2,3,'G',10,'ranked','c5');
      INSERT INTO entry_diver VALUES ('n7',0,'d2','a2','OTHERNAME, B'), ('n8',0,'d2','a2','OTHERNAME, B'),
        ('n9',0,'d2','a5','B, OTHERNAME'), ('n10',0,'d2','a5','B, OTHERNAME');
      INSERT INTO merge_candidate (id, alias_a, alias_b, score, status, resolution_key)
        VALUES ('k6','a2','a5',1,'merged','r6');
      INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
          discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
        VALUES ('k6','r6','2026-12-31T21:00:00.000Z','d2','x6','B, OTHERNAME','F',0,'F',0,'["a5"]','[]');
    `);
    await report(deps);
    expect(lines).toContain(
      "diver merges listed in Duplicates: 3, doubtful: 2 (first_names 0, family_names 0, clubs 2, ages 0)",
    );
    // Two same names under unrelated clubs are the import's doubt too; the reversed pair is not.
    expect(lines).toContain(
      "merges with a score of 1 since 2026-12-23 4:21 PM Toronto (the import's, and any pair approved at that score): 2, doubtful: 2, of those the import's checks let through today: 1",
    );
    expect(lines).toContain("merges with a score of 1 on 2026-12-30: 1, doubtful: 1");
    expect(lines).toContain("merges with a score of 1 on 2026-12-31: 1, doubtful: 1");
    // The page's order: newest first, each on its Toronto day.
    expect(lines.filter((line) => line.startsWith("doubtful merge "))).toEqual([
      "doubtful merge 1 of 2: merged 2026-12-31, by clubs, score 1",
      "doubtful merge 2 of 2: merged 2026-12-30, by clubs, score 1",
    ]);
    expect(lines).toContain("pairs waiting in Duplicates: 1");
    expect(lines.join("\n")).not.toContain("NAME");
  });

  test("counts a listed booklet linked to a meet first stored from another file", async () => {
    const { deps, live, lines } = setUp();
    live.exec(`
      INSERT INTO source_file VALUES ('s2','${ONTARIO_BOOKLETS[0]}','h2','2026-01-01','iss_booklet','1','ingested','k','[]');
      INSERT INTO meet_source VALUES ('m1','s2');
    `);
    await report(deps);
    expect(lines).toContain(
      `listed booklets stored: 1 of ${ONTARIO_BOOKLETS.length}, results on their meets: 1`,
    );
  });

  test("still counts a listed booklet stored as a Quebec meet, and not as elsewhere", async () => {
    const { deps, live, lines } = withListedMeet("QC");
    live.exec("DELETE FROM entry_diver WHERE entry_id = 'n1'");
    await report(deps, seeded("2016-02-06"));
    expect(lines).toContain(
      "meet: QC | 2024-01-27 | Ontario Open | published=0 | results=1 | listed booklet",
    );
    expect(lines).toContain(
      `${JOINS_LINE}: 0 (clubs from outside Ontario: 0, Ontario or unknown club: 0)`,
    );
  });

  test("leaves a booklet listed for another province out of Ontario's check", async () => {
    const { deps, live, lines } = setUp();
    live.exec(`
      INSERT INTO source_file VALUES ('s2','${LISTED_BOOKLETS[ONTARIO_BOOKLETS.length]}','h2','2026-01-01','iss_booklet','1','ingested','k','[]');
      INSERT INTO meet (id, slug, name, source_file_id, province, start_date)
        VALUES ('m2','n','Western Open','s2','BC','2016-05-07');
      INSERT INTO meet_source VALUES ('m2','s2');
    `);
    await report(deps);
    expect(lines.some((line) => line.includes("Western Open"))).toBe(false);
    expect(lines).toContain(
      `listed booklets stored: 0 of ${ONTARIO_BOOKLETS.length}, results on their meets: 0`,
    );
  });

  test("stops when the export fails, without repeating what wrangler printed", async () => {
    const { deps, answers, leftovers } = setUp({ name: "a.sql", sql: "SELECT 1;" });
    answers["d1 export diveten"] = 1;
    const error = await check(deps).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(BackupError);
    expect(String(error)).not.toContain(ADDRESS);
    expect(leftovers()).toEqual([]);
  });
});

test("0024 changes a listed result's club only while the result is as it was listed", () => {
  const db = new Database(":memory:");
  const migrations = join(REPO, "db/migrations");
  const files = [...new Bun.Glob("*.sql").scanSync(migrations)].sort();
  for (const name of files.filter((file) => file < "0024")) {
    db.exec(readFileSync(join(migrations, name), "utf8"));
  }
  // The first listed result, as it was stored, and a second one whose total has changed since.
  db.exec(`
    INSERT INTO source_file VALUES ('s1','u',
      'a6494d41e4e6152ae4abaff59ef1c889b66cdd12815f6c7f9e41df9014760192',
      '2026-01-01','iss_booklet','1','ingested','k','[]');
    INSERT INTO meet (id, slug, name, source_file_id) VALUES ('m1','m','M','s1');
    INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
      VALUES ('e1','m1',1,1,'T','A');
    INSERT INTO club (id, code, name) VALUES ('c1','T1 FR VALLEY','x'), ('c2','FR VALLEY','y'),
      ('c3','T1 BOARDWORKS','z'), ('c4','BOARDWORKS','w');
    INSERT INTO club_alias (club_id, raw_code, normalized)
      VALUES ('c1','T1 FR VALLEY','T1 FR VALLEY'), ('c2','FR VALLEY','FR VALLEY'),
      ('c3','T1 BOARDWORKS','T1 BOARDWORKS'), ('c4','BOARDWORKS','BOARDWORKS');
    INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, total, status)
      VALUES ('n1','e1',1,3507,'G','c1','T1 FR VALLEY',241.1,'ranked'),
             ('n2','e1',2,4435,'G','c3','T1 BOARDWORKS',1,'ranked');
  `);
  db.exec(readFileSync(join(migrations, "0024_booklet_data_fixes.sql"), "utf8"));
  expect(db.query("SELECT id, club_id FROM entry ORDER BY id").all()).toEqual([
    { id: "n1", club_id: "c2" },
    { id: "n2", club_id: "c3" },
  ]);
  expect(db.query("SELECT id, old, new FROM data_fix_log WHERE kind = 'entry'").all()).toEqual([
    { id: "n1", old: "c1", new: "c2" },
  ]);
  db.close();
});

test("0026 merges only the club a listed booklet shows, into the one club of the other label", () => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrations = join(REPO, "db/migrations");
  const files = [...new Bun.Glob("*.sql").scanSync(migrations)].sort();
  for (const name of files.filter((file) => file < "0026")) {
    db.exec(readFileSync(join(migrations, name), "utf8"));
  }
  const fix = readFileSync(join(migrations, "0026_club_data_fixes.sql"), "utf8");
  // A booklet the NODC pair was read from, taken from the migration's own list.
  const listed = /\('NODC', '([0-9a-f]{64})'\)/.exec(fix)?.[1];
  expect(listed).toBeDefined();
  // NODC of Quebec was read there; NEPEAN OTT is Ontario's only. A same-named club of another
  // province has no result in a listed booklet.
  db.query(
    "INSERT INTO source_file VALUES ('s1','u',?1,'2026-01-01','iss_booklet','1','ingested','k','[]')",
  ).run(listed as string);
  db.exec(`
    INSERT INTO source_file VALUES ('s2','u2','other','2026-01-01','iss_booklet','1','ingested','k','[]');
    INSERT INTO meet (id, slug, name, source_file_id) VALUES ('m1','m1','M','s1'), ('m2','m2','N','s2');
    INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
      VALUES ('e1','m1',1,1,'T','A'), ('e2','m2',1,1,'T','A');
    INSERT INTO club (id, code, name, province)
      VALUES ('from','NODC','NODC','QC'), ('to','NEPEAN OTT','NEPEAN OTT','ON'), ('other','NODC','NODC','BC');
    INSERT INTO club_alias (club_id, raw_code, normalized, province)
      VALUES ('from','NODC','NODC','QC'), ('to','NEPEAN OTT','NEPEAN OTT','ON'), ('other','NODC','NODC','BC');
    INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, total, status)
      VALUES ('n1','e1',1,2,'G','from','NODC',10,'ranked'),
             ('n2','e2',1,2,'G','from','NODC',11,'ranked'),
             ('n3','e2',2,3,'G','other','NODC',12,'ranked');
  `);
  db.exec(fix);
  expect(db.query("SELECT id, club_id FROM entry ORDER BY id").all()).toEqual([
    { id: "n1", club_id: "to" },
    { id: "n2", club_id: "to" },
    { id: "n3", club_id: "other" },
  ]);
  expect(db.query("SELECT club_id, province FROM club_alias ORDER BY province").all()).toEqual([
    { club_id: "other", province: "BC" },
    { club_id: "to", province: "ON" },
    { club_id: "to", province: "QC" },
  ]);
  expect(db.query("SELECT id FROM club ORDER BY id").all()).toEqual([
    { id: "other" },
    { id: "to" },
  ]);
  db.close();
});

test("0028 leaves a pair that gained a result, was rejected, or spans two provinces", () => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrations = join(REPO, "db/migrations");
  const files = [...new Bun.Glob("*.sql").scanSync(migrations)].sort();
  for (const name of files.filter((file) => file < "0028")) {
    db.exec(readFileSync(join(migrations, name), "utf8"));
  }
  const fix = readFileSync(join(migrations, "0028_diver_joins.sql"), "utf8");
  // Four pairs from the migration's own list, each stored as listed. Since then the second pair's
  // record that goes has gained one more result, the third pair was rejected in /admin, and the
  // fourth pair's kept record holds a result of an Ontario meet beside its Quebec ones.
  const listed = [
    ...fix.matchAll(/\((41|79|104|105), '(goes|keep)', '([0-9a-f]{64})', (\d+), ([\d.]+)\)/g),
  ];
  expect(listed).toHaveLength(12);
  const meets = new Map<string, string>();
  db.exec(`INSERT INTO diver (id, display_name, sex) VALUES
    ('goes41','A','M'), ('keep41','B','M'), ('goes79','C','M'), ('keep79','D','M'),
    ('goes104','E','M'), ('keep104','F','M'), ('goes105','G','M'), ('keep105','H','M');
    INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
    SELECT 'a-' || id, id, display_name, display_name FROM diver`);
  const meetOf = (sha: string) => {
    const known = meets.get(sha);
    if (known) return known;
    const id = `m${meets.size}`;
    meets.set(sha, id);
    db.query(
      "INSERT INTO source_file VALUES (?1,?1,?2,'2026-01-01','iss_booklet','1','ingested','k','[]')",
    ).run(id, sha);
    db.query("INSERT INTO meet (id, slug, name, source_file_id) VALUES (?1,?1,'M',?1)").run(id);
    return id;
  };
  let results = 0;
  const addResult = (sha: string, line: number, total: number, diver: string) => {
    const meet = meetOf(sha);
    const id = `n${++results}`;
    db.query(
      "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group) VALUES (?1,?2,?3,1,'T','A')",
    ).run(id, meet, results);
    db.query(
      "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES (?1,?1,1,?2,'G',?3,'ranked')",
    ).run(id, line, total);
    db.query(
      "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?1,0,?2,'a-' || ?2,'N')",
    ).run(id, diver);
  };
  for (const [, pair, side, sha, line, total] of listed) {
    addResult(sha as string, Number(line), Number(total), `${side}${pair}`);
  }
  addResult("other", 1, 10, "goes79");
  addResult("ontario", 1, 10, "keep105");
  db.query("UPDATE meet SET province = 'ON' WHERE id = ?1").run(meetOf("ontario"));
  db.exec(`INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
    VALUES ('c1','a-goes104','a-keep104',1,'rejected')`);
  db.exec(fix);
  expect(db.query("SELECT id FROM diver ORDER BY id").all()).toEqual([
    { id: "goes104" },
    { id: "goes105" },
    { id: "goes79" },
    { id: "keep104" },
    { id: "keep105" },
    { id: "keep41" },
    { id: "keep79" },
  ]);
  expect(db.query("SELECT kept_id, discarded_id FROM diver_merge_undo").all()).toEqual([
    { kept_id: "keep41", discarded_id: "goes41" },
  ]);
  expect(db.query("SELECT COUNT(*) AS n FROM entry_diver WHERE diver_id = 'keep41'").get()).toEqual(
    {
      n: 3,
    },
  );
  db.close();
});

test("0026 leaves a label two provinces both read to the club of its own province", () => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrations = join(REPO, "db/migrations");
  const files = [...new Bun.Glob("*.sql").scanSync(migrations)].sort();
  for (const name of files.filter((file) => file < "0026")) {
    db.exec(readFileSync(join(migrations, name), "utf8"));
  }
  const fix = readFileSync(join(migrations, "0026_club_data_fixes.sql"), "utf8");
  const listed = /\('NODC', '([0-9a-f]{64})'\)/.exec(fix)?.[1];
  db.query(
    "INSERT INTO source_file VALUES ('s1','u',?1,'2026-01-01','iss_booklet','1','ingested','k','[]')",
  ).run(listed as string);
  // Both NODC clubs have a result in the listed booklet; NEPEAN OTT is Ontario's only.
  db.exec(`
    INSERT INTO meet (id, slug, name, source_file_id) VALUES ('m1','m1','M','s1');
    INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
      VALUES ('e1','m1',1,1,'T','A');
    INSERT INTO club (id, code, name, province)
      VALUES ('qc','NODC','NODC','QC'), ('on','NODC','NODC','ON'), ('to','NEPEAN OTT','NEPEAN OTT','ON');
    INSERT INTO club_alias (club_id, raw_code, normalized, province)
      VALUES ('qc','NODC','NODC','QC'), ('on','NODC','NODC','ON'), ('to','NEPEAN OTT','NEPEAN OTT','ON');
    INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, total, status)
      VALUES ('n1','e1',1,2,'G','qc','NODC',10,'ranked'), ('n2','e1',2,3,'G','on','NODC',11,'ranked');
  `);
  db.exec(fix);
  expect(db.query("SELECT id, club_id FROM entry ORDER BY id").all()).toEqual([
    { id: "n1", club_id: "qc" },
    { id: "n2", club_id: "to" },
  ]);
  expect(db.query("SELECT id FROM club ORDER BY id").all()).toEqual([{ id: "qc" }, { id: "to" }]);
  db.close();
});
