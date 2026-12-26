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
 * wrangler over that database: one meet with one result of one athlete.
 */
function setUp(migration?: { name: string; sql: string }) {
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
    expect(lines).toEqual(["live data fix 0024: entry rows changed: 2"]);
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
