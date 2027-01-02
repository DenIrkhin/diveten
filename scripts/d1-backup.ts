// Runs in the deploy job before the live database is migrated, and fails the deploy when the
// database cannot be backed up and the backup proven. `check` (the default) does something only
// when a migration is pending or the run was started by hand:
//   1. prints the Time Travel bookmark: the way back to this moment, and the only backup kept
//      (Cloudflare holds it for 7 days on Workers Free, 30 on Workers Paid);
//   2. exports the database, restores the export into a throwaway SQLite file and compares its
//      row counts with the live ones; the export and the copies are deleted when it ends;
//   3. prints the numbers of scripts/mixed-pages-count.sql, read on that copy, the published flag of
//      a few meets, and a code for each page of scripts/mixed-pages-apart.sql;
//   4. applies the pending migrations to the copy, and fails when a data fix (*_data_fixes.sql)
//      would give a result to another athlete, or split or join athletes.
// `report` prints, after the migrations, how many rows the data fixes changed on the live database,
// and what Ontario's opening is checked on: its meets, and whether one athlete is listed. It also
// counts the published meets outside what was opened and the merges the Duplicates page doubts,
// and gives each of those merges a line: its date, why, and its score.
// With the province split (0023) pending, `check` also prints, on the copy, the numbers the split
// changes or must keep, and `report` prints them again on the live database.
// The repository and its logs are public: this prints numbers, dates, codes, fixed words and meet
// names only, never a person's name, initials or id, what wrangler said (an export prints a
// download address; of a failed command only D1's numeric error code is printed) or what SQLite
// said.
import { Database } from "bun:sqlite";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PROVINCE,
  entryClubHome,
  isNationalMeet,
  PROVINCES,
} from "../src/domain/province.ts";
import type { Sex } from "../src/domain/types.ts";
import { ONTARIO_BOOKLETS } from "../src/ingest/source-pages.ts";
import { sameFrenchName } from "../src/match/french.ts";
import { normalizeName } from "../src/match/names.ts";
import { type AthleteEntry, athleteDoubt, athleteNameRelation } from "../src/match/same-athlete.ts";
import {
  doubtfulFirst,
  duplicateDoubts,
  mergeSides,
  type SideEntry,
} from "../worker/admin/duplicates.ts";

const DATABASE = "diveten";

/** Since then nothing was to be merged before the owner had seen the list. */
const MERGES_PROMISED_AT = "2026-12-23T21:21:00.000Z";

/**
 * One athlete checked before Ontario opens, by name as a code keyed like the page codes, and the
 * days of the Quebec meets looked at.
 */
const WATCHED = { code: "53f8eb5f", days: ["2015-12-12", "2016-02-06", "2016-04-02"] };

/** The tables whose rows the restored copy must hold in the live numbers. */
const COUNTED = [
  "source_file",
  "meet",
  "meet_source",
  "event",
  "entry",
  "entry_diver",
  "dive",
  "club",
  "club_alias",
  "diver",
  "diver_alias",
  "merge_candidate",
];
/** What says which athlete a result belongs to; a data fix leaves every row of it as it was. */
const ATHLETE_LINKS = {
  entry_diver: "entry_id, position, diver_id, alias_id",
  diver_alias: "id, diver_id",
  diver: "id",
};
const DATA_FIX = /_data_fixes\.sql$/;
const PROVINCE_SPLIT = "0023_province_links.sql";
/** Left in `temp` by `check` when the split is pending, for the same job's `report`. */
const SPLIT_MARKER = "d1-province-split";
const COUNT_LABELS: Record<string, true> = {
  "2 mixed athlete pages": true,
  "seen today": true,
  stored: true,
};

/** The six booklets of the meets stored twice (0024), by the start of their digest. */
const TWIN_FILES = ["dc6abaac", "1acd74a7", "f177c6ac", "af2b77d1", "b2f3b49c", "7cdb466f"];

export class BackupError extends Error {}

export interface Deps {
  /** Runs `wrangler <args>`; what it prints is read, never shown. */
  wrangler: (args: string[]) => Promise<{ code: number; stdout: string }>;
  log: (line: string) => void;
  /** The repository's root. */
  root: string;
  /** Where the export and its copy live until the script ends. */
  temp: string;
  now: () => Date;
  /** The run was started by hand: back up and count even with no migration pending. */
  byHand: boolean;
  /** Keys the page codes and the watched athlete's: unset, the log gives the page count alone. */
  codeKey?: string;
}

type Row = Record<string, unknown>;

/** The numeric code of a failed `--json` command, when it printed one; nothing else it printed. */
function errorCode(stdout: string): number | undefined {
  try {
    const code: unknown = JSON.parse(stdout)?.error?.code;
    return Number.isInteger(code) ? (code as number) : undefined;
  } catch {
    return undefined;
  }
}

async function wrangler(deps: Deps, step: string, args: string[]): Promise<string> {
  const { code, stdout } = await deps.wrangler(args);
  if (code !== 0) {
    const d1 = errorCode(stdout);
    throw new BackupError(
      `${step}: wrangler ended with exit ${code}${d1 === undefined ? "" : `, D1 error code ${d1}`}`,
    );
  }
  return stdout;
}

/** The rows a `wrangler … --json` command answered with. */
function parsed(step: string, stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new BackupError(`${step}: the answer is not JSON`);
  }
}

async function remoteRows(deps: Deps, step: string, sql: string): Promise<Row[]> {
  const answer = parsed(
    step,
    await wrangler(deps, step, ["d1", "execute", DATABASE, "--remote", "--json", "--command", sql]),
  );
  const first: unknown = Array.isArray(answer) ? answer[0] : undefined;
  if (typeof first !== "object" || first === null || !("results" in first)) {
    throw new BackupError(`${step}: the answer has no results`);
  }
  return Array.isArray(first.results) ? first.results : [];
}

async function pendingMigrations(deps: Deps): Promise<string[]> {
  const applied = new Set(
    (await remoteRows(deps, "applied migrations", "SELECT name FROM d1_migrations")).map(
      (row) => row.name,
    ),
  );
  return readdirSync(join(deps.root, "db/migrations"))
    .filter((name) => name.endsWith(".sql") && !applied.has(name))
    .sort();
}

async function bookmark(deps: Deps): Promise<string> {
  const answer = parsed(
    "bookmark",
    await wrangler(deps, "bookmark", ["d1", "time-travel", "info", DATABASE, "--json"]),
  );
  if (
    typeof answer !== "object" ||
    answer === null ||
    !("bookmark" in answer) ||
    typeof answer.bookmark !== "string" ||
    !/^[0-9a-f-]+$/.test(answer.bookmark)
  ) {
    throw new BackupError("bookmark: none in the answer");
  }
  return answer.bookmark;
}

/** Runs `work` on the database file; SQLite's own words stay out of the log. */
function onCopy<T>(step: string, file: string, work: (db: Database) => T): T {
  const db = new Database(file);
  try {
    return work(db);
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError(`${step}: SQLite refused it`);
  } finally {
    db.close();
  }
}

function restore(exportFile: string, copy: string): void {
  onCopy("restore", copy, (db) => {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("PRAGMA synchronous = OFF");
    // D1's export opens no transaction: without one, every row is written to disk by itself and
    // the restore of the live database takes most of an hour.
    db.transaction(() => db.exec(readFileSync(exportFile, "utf8")))();
    const check = db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get();
    if (check?.integrity_check !== "ok") throw new BackupError("restore: the copy is damaged");
  });
}

async function compareRowCounts(deps: Deps, copy: string): Promise<void> {
  const sql = `SELECT ${COUNTED.map((table) => `(SELECT COUNT(*) FROM ${table}) AS ${table}`).join(", ")}`;
  const [live] = await remoteRows(deps, "live row counts", sql);
  const restored = onCopy("row counts", copy, (db) => db.query<Row, []>(sql).get());
  const off = COUNTED.filter((table) => live?.[table] !== restored?.[table]);
  if (off.length > 0) {
    const numbers = off.map(
      (table) => `${table} ${Number(restored?.[table])} of ${Number(live?.[table])}`,
    );
    throw new BackupError(`row counts: the restored copy differs: ${numbers.join(", ")}`);
  }
  const total = COUNTED.reduce((sum, table) => sum + Number(restored?.[table]), 0);
  deps.log(`restored copy: ${COUNTED.length} tables, ${total} rows, as many as the live ones`);
}

/** The numbers are for the reader of the log: a query that no longer runs stops nothing. */
function printCounts(deps: Deps, copy: string): void {
  const sql = readFileSync(join(deps.root, "scripts/mixed-pages-count.sql"), "utf8");
  let rows: Row[];
  try {
    rows = onCopy("page counts", copy, (db) => db.query<Row, []>(sql).all());
  } catch {
    deps.log("::warning::page counts: the query no longer runs on this database");
    return;
  }
  deps.log(`page counts: ${rows.length} rows (a scope with no row counts zero)`);
  for (const row of rows) {
    const cells = Object.entries(row).map(([column, value]) => {
      // Only numbers and the query's own two labels leave the runner.
      if (typeof value !== "number" && !Object.hasOwn(COUNT_LABELS, String(value))) {
        throw new BackupError("page counts: the query answered with something else than a number");
      }
      return `${column}=${value}`;
    });
    deps.log(cells.join(" "));
  }
}

/**
 * The code of one page of mixed-pages-apart.sql: the same page gives it on any copy. Keyed, because
 * initials and clubs are few enough to try them all against a plain digest.
 */
export function pageCode(key: string, initials: string, ...sides: string[]): string {
  const clubs = sides.map((side) => [...new Set(side.split(",").map((s) => s.trim()))].sort());
  return new Bun.CryptoHasher("sha256", key)
    .update(JSON.stringify([initials, ...clubs]))
    .digest("hex")
    .slice(0, 8);
}

/** Whether each twin meet is published, and which pages with no club in common are seen today. */
function printPages(deps: Deps, copy: string): void {
  const flags = `SELECT substr(f.sha256, 1, 8) AS file, m.published FROM meet m
    JOIN source_file f ON f.id = m.source_file_id
    WHERE substr(f.sha256, 1, 8) IN (${TWIN_FILES.map((file) => `'${file}'`).join()})`;
  const apart = readFileSync(join(deps.root, "scripts/mixed-pages-apart.sql"), "utf8");
  let meets: Row[];
  let pages: Row[];
  try {
    [meets, pages] = onCopy("pages", copy, (db) => [
      db.query<Row, []>(flags).all(),
      db.query<Row, []>(apart).all(),
    ]);
  } catch {
    deps.log("::warning::pages: a query no longer runs on this database");
    return;
  }
  for (const file of TWIN_FILES) {
    const meet = meets.find((row) => row.file === file);
    deps.log(`meet of file ${file}: published=${meet ? Number(meet.published) : "not stored"}`);
  }
  deps.log(`pages seen today with no club in common: ${pages.length}`);
  const key = deps.codeKey;
  if (!key) return;
  const codes = pages.map((page) =>
    pageCode(
      key,
      String(page.initials),
      String(page.quebec_or_national),
      String(page.other_province),
    ),
  );
  for (const code of codes.sort()) deps.log(`page code ${code}`);
}

/** Applies the pending migrations to `copy` and compares it with the untouched `original`. */
function dryRun(deps: Deps, original: string, copy: string, pending: string[]): void {
  onCopy("dry run", copy, (db) => {
    db.exec("PRAGMA foreign_keys = ON");
    db.query("ATTACH DATABASE ?1 AS original").run(original);
    const count = (sql: string): number => db.query<{ n: number }, []>(sql).get()?.n ?? 0;
    for (const migration of pending) {
      const sql = readFileSync(join(deps.root, "db/migrations", migration), "utf8");
      try {
        db.transaction(() => db.exec(sql))();
      } catch {
        throw new BackupError(`dry run: ${migration} fails on the copy`);
      }
      deps.log(`dry run: ${migration} applies to the copy`);
    }
    if (count("SELECT COUNT(*) AS n FROM pragma_foreign_key_check") > 0) {
      throw new BackupError("dry run: a foreign key points nowhere");
    }
    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM original.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
      )
      .all();
    for (const { name } of tables) {
      // A migration may rebuild a table with other columns: its row count is then what compares.
      const [after, before] = ["main", "original"].map((schema) =>
        db
          .query<{ name: string }, []>(`PRAGMA ${schema}.table_info("${name}")`)
          .all()
          .map((column) => column.name)
          .join(),
      );
      if (after !== before) {
        deps.log(`dry run: ${name}: columns changed`);
        continue;
      }
      const gone = count(
        `SELECT COUNT(*) AS n FROM (SELECT * FROM original."${name}" EXCEPT SELECT * FROM main."${name}")`,
      );
      const added = count(
        `SELECT COUNT(*) AS n FROM (SELECT * FROM main."${name}" EXCEPT SELECT * FROM original."${name}")`,
      );
      if (gone > 0 || added > 0) deps.log(`dry run: ${name}: ${gone} rows out, ${added} rows in`);
    }
    if (!pending.some((migration) => DATA_FIX.test(migration))) return;
    let moved = 0;
    for (const [table, columns] of Object.entries(ATHLETE_LINKS)) {
      for (const [from, to] of [
        ["original", "main"],
        ["main", "original"],
      ]) {
        moved += count(
          `SELECT COUNT(*) AS n FROM (SELECT ${columns} FROM ${from}.${table} EXCEPT SELECT ${columns} FROM ${to}.${table})`,
        );
      }
    }
    if (moved > 0) throw new BackupError(`dry run: ${moved} athlete links would change`);
    deps.log("dry run: athlete links changed: 0 (no athlete split or joined)");
  });
}

/**
 * Athlete records, results, dives, the pages that hold both Quebec (or national) and other
 * provinces' results, and `diver_split`'s rows; `splitRows` is 0 before 0023, which adds that table.
 */
function splitNumbersSql(splitRows: string): string {
  return `SELECT (SELECT COUNT(*) FROM diver) AS divers,
    (SELECT COUNT(*) FROM entry_diver) AS entry_diver,
    (SELECT COUNT(*) FROM dive) AS dive,
    (SELECT COUNT(*) FROM (
      SELECT ed.diver_id FROM entry_diver ed
      JOIN entry en ON en.id = ed.entry_id
      JOIN event e ON e.id = en.event_id
      JOIN meet m ON m.id = e.meet_id
      GROUP BY ed.diver_id
      HAVING MAX(m.province = 'QC') = 1 AND MIN(m.province = 'QC') = 0
    )) AS mixed_pages,
    ${splitRows} AS diver_split`;
}

function splitLine(when: string, row: Row | null | undefined): string {
  const numbers = ["divers", "entry_diver", "dive", "mixed_pages", "diver_split"].map(
    (column) => `${column}=${Number(row?.[column])}`,
  );
  return `province split ${when}: ${numbers.join(" ")}`;
}

export async function check(deps: Deps): Promise<void> {
  const pending = await pendingMigrations(deps);
  if (pending.length === 0 && !deps.byHand) {
    deps.log("no migration is pending: the database is not backed up and not touched");
    return;
  }
  deps.log(`pending migrations: ${pending.length === 0 ? "none" : pending.join(", ")}`);
  const stamp = deps.now().toISOString().replaceAll(":", "-");
  deps.log(`Time Travel bookmark before this run (${stamp}): ${await bookmark(deps)}`);
  const exportFile = join(deps.temp, "d1-export.sql");
  const original = join(deps.temp, "d1-original.sqlite");
  const copy = join(deps.temp, "d1-copy.sqlite");
  const remove = () => {
    for (const file of [exportFile, original, copy]) rmSync(file, { force: true });
  };
  remove();
  try {
    // The database answers nothing else while the export runs.
    await wrangler(deps, "export", [
      "d1",
      "export",
      DATABASE,
      "--remote",
      "--skip-confirmation",
      "--output",
      exportFile,
    ]);
    deps.log(`export written: ${Math.round(statSync(exportFile).size / 1e6)} MB`);
    restore(exportFile, original);
    await compareRowCounts(deps, original);
    printCounts(deps, original);
    printPages(deps, original);
    if (pending.includes(PROVINCE_SPLIT)) {
      writeFileSync(join(deps.temp, SPLIT_MARKER), "");
      try {
        const row = onCopy("province split", original, (db) =>
          db.query<Row, []>(splitNumbersSql("0")).get(),
        );
        deps.log(splitLine("before", row));
      } catch {
        deps.log("::warning::province split: the query does not run on this database");
      }
    }
    copyFileSync(original, copy);
    dryRun(deps, original, copy, pending);
  } finally {
    remove();
  }
}

/** A read that fails is a warning: the reads after it still run. */
async function orWarn(deps: Deps, read: () => Promise<void>): Promise<void> {
  try {
    await read();
  } catch (error) {
    if (!(error instanceof BackupError)) throw error;
    deps.log(`::warning::${error.message}`);
  }
}

/** The split's numbers on the live database, when this job's `check` found the split pending. */
async function reportSplit(deps: Deps): Promise<void> {
  if (!existsSync(join(deps.temp, SPLIT_MARKER))) return;
  const sql = splitNumbersSql("(SELECT COUNT(*) FROM diver_split)");
  const [row] = await remoteRows(deps, "province split", sql);
  deps.log(splitLine("after, live", row));
}

/** Every result with its meet. */
const RESULTS =
  "entry_diver ed JOIN entry e ON e.id = ed.entry_id JOIN event ev ON ev.id = e.event_id " +
  "JOIN meet m ON m.id = ev.meet_id";

/**
 * The results of chosen meets, read from the meets down: `CROSS JOIN` keeps SQLite to that order.
 * Left to choose, it walks every stored result to spare a sort, and D1 refuses the report's next
 * read as too much work at once (error 7429).
 */
const MEET_RESULTS =
  "meet m CROSS JOIN event ev ON ev.meet_id = m.id CROSS JOIN entry e ON e.event_id = ev.id " +
  "CROSS JOIN entry_diver ed ON ed.entry_id = e.id";

/** The listed Ontario booklets stored; their addresses are a fixed list, none with a quote. */
const LISTED_FILES = `meet_source ms JOIN source_file f ON f.id = ms.source_file_id
  WHERE f.url IN (${ONTARIO_BOOKLETS.map((url) => `'${url}'`).join(", ")})`;
const LISTED_MEETS = `SELECT ms.meet_id FROM ${LISTED_FILES}`;

/**
 * Every Ontario meet and every meet a listed Ontario booklet went to, whatever its province.
 * Booklets listed for other provinces are no part of it.
 */
async function reportMeets(deps: Deps): Promise<void> {
  const meets = await remoteRows(
    deps,
    "Ontario meets",
    `SELECT o.name, o.start_date AS day, o.province, o.published, o.id IN (${LISTED_MEETS}) AS listed,
       (SELECT COUNT(*) FROM ${RESULTS} WHERE m.id = o.id) AS results
     FROM meet o WHERE o.province = 'ON' OR o.id IN (${LISTED_MEETS}) ORDER BY day, o.name`,
  );
  for (const meet of meets) {
    deps.log(
      `meet: ${meet.province} | ${meet.day} | ${meet.name} | published=${meet.published} | results=${meet.results}${meet.listed ? " | listed booklet" : ""}`,
    );
  }
  const [stored] = await remoteRows(deps, "booklets", `SELECT COUNT(*) AS n FROM ${LISTED_FILES}`);
  const results = meets.reduce((sum, meet) => sum + (meet.listed ? Number(meet.results) : 0), 0);
  deps.log(
    `listed booklets stored: ${Number(stored?.n)} of ${ONTARIO_BOOKLETS.length}, results on their meets: ${results}`,
  );
}

/**
 * Athletes with a listed booklet's result on a record otherwise known only outside Ontario, counted
 * by the clubs on their listed results: visiting clubs' athletes, and Ontario or unknown clubs', who
 * are the ones to look into. Neither count is a fault by itself: a Quebec or national booklet read
 * after the Ontario one, or a merge, can rightly leave either on such a record. Only the records with
 * a listed result are read, each through its own results. A heavy read, so only the merge counts,
 * which are heavier, run after it.
 */
async function reportJoins(deps: Deps): Promise<void> {
  const athletes = await remoteRows(
    deps,
    "joins",
    `SELECT json_group_array(club) FILTER (WHERE listed) AS clubs FROM (
       SELECT d.diver_id, COALESCE(e.raw_club, '') AS club, m.province,
         m.id IN (${LISTED_MEETS}) AS listed
       FROM (SELECT DISTINCT ed.diver_id FROM ${MEET_RESULTS} WHERE m.id IN (${LISTED_MEETS})) d
         CROSS JOIN entry_diver ed ON ed.diver_id = d.diver_id
         CROSS JOIN entry e ON e.id = ed.entry_id
         CROSS JOIN event ev ON ev.id = e.event_id
         CROSS JOIN meet m ON m.id = ev.meet_id)
     GROUP BY diver_id HAVING MAX(NOT listed AND province <> 'ON') = 1
       AND MAX(NOT listed AND province = 'ON') = 0`,
  );
  const visitors = athletes.filter((athlete) => {
    // As in matching, a label that gives no home (a synchro pair, no club) leaves it to the others.
    const homes = (JSON.parse(String(athlete.clubs)) as string[])
      .map(entryClubHome)
      .filter((home) => home !== null);
    return homes.length > 0 && !homes.includes("ON");
  }).length;
  deps.log(
    `listed booklets: athletes otherwise known only outside Ontario: ${athletes.length} (clubs from outside Ontario: ${visitors}, Ontario or unknown club: ${athletes.length - visitors})`,
  );
}

/**
 * One answer for the watched athlete, so the public log says no more than that: is the athlete's
 * record in a published Quebec meet of every day looked at, with Ontario results on it too? A name
 * printed another way, or another key, reads as "no". So do Ontario results still on a record of
 * their own (the province split, 0023, and the ingest keep them apart): only after the owner merges
 * the two does the answer turn "yes".
 */
async function reportWatched(deps: Deps, watched: typeof WATCHED): Promise<void> {
  const key = deps.codeKey;
  if (!key) {
    deps.log("watched athlete: not checked (no key)");
    return;
  }
  const days = watched.days.map((day) => `'${day}'`).join(", ");
  const rows = await remoteRows(
    deps,
    "watched athlete",
    `SELECT DISTINCT date(m.start_date) AS day, ed.diver_id AS diver, ed.raw_name AS name
     FROM ${MEET_RESULTS} WHERE m.province = 'QC' AND m.published = 1 AND date(m.start_date) IN (${days})`,
  );
  // The days of each record under that name: one record must hold them all, not two between them.
  const held = new Map<string, Set<string>>();
  for (const row of rows) {
    if (pageCode(key, normalizeName(String(row.name))) !== watched.code) continue;
    const diver = String(row.diver);
    held.set(diver, (held.get(diver) ?? new Set()).add(String(row.day)));
  }
  // Ids from the database, to count on; none is printed.
  const divers = [...held]
    .filter(([, seen]) => watched.days.every((day) => seen.has(day)))
    .map(([diver]) => `'${diver}'`);
  let yes = false;
  if (divers.length > 0) {
    const [ontario] = await remoteRows(
      deps,
      "watched athlete",
      `SELECT COUNT(*) AS n FROM ${RESULTS} WHERE m.province = 'ON' AND ed.diver_id IN (${divers.join(", ")})`,
    );
    yes = Number(ontario?.n) > 0;
  }
  deps.log(
    `watched athlete: in every Quebec meet looked at, published, with Ontario results on the same record (no while they are on a record not yet merged): ${yes ? "yes" : "no"}`,
  );
}

async function reportDataFixes(deps: Deps): Promise<void> {
  const [table] = await remoteRows(
    deps,
    "data fixes",
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'data_fix_log'",
  );
  if (table?.n !== 1) return;
  const rows = await remoteRows(
    deps,
    "data fixes",
    "SELECT fix, kind, COUNT(*) AS n FROM data_fix_log WHERE fix <> 'owner' GROUP BY fix, kind ORDER BY fix, kind",
  );
  for (const row of rows) {
    const fix = /^\d{4}$/.test(String(row.fix)) ? String(row.fix) : "?";
    deps.log(`live data fix ${fix}: ${String(row.kind)} rows changed: ${Number(row.n)}`);
  }
}

/** `QC 1, ON 2` for the named provinces, in their fixed order. */
function byProvince(provinces: readonly string[], meets: Row[]): string {
  return provinces
    .map((province) => `${province} ${meets.filter((meet) => meet.province === province).length}`)
    .join(", ");
}

/**
 * Published meets of the provinces not opened beyond Quebec and Ontario, apart from those public
 * before the provinces existed, and published meets from before 2010. Counts only.
 */
async function reportPublished(deps: Deps): Promise<void> {
  const meets = await remoteRows(
    deps,
    "published meets",
    `SELECT province, name, COALESCE(start_date, end_date) AS day, kept_public AS kept
     FROM meet WHERE published = 1`,
  );
  const others = PROVINCES.filter((province) => province !== DEFAULT_PROVINCE && province !== "ON");
  const added = meets.filter((meet) => meet.kept !== 1 && others.some((p) => p === meet.province));
  const provincial = added.filter((meet) => !isNationalMeet(String(meet.name)));
  deps.log(
    `published meets outside Quebec and Ontario, not public before the provinces: ${added.length} (national by name: ${added.length - provincial.length}; the rest: ${byProvince(others, provincial)})`,
  );
  const old = meets.filter((meet) => meet.day !== null && String(meet.day) < "2010-01-01");
  deps.log(
    `published meets dated before 2010: ${old.length} (${byProvince(PROVINCES, old)}); published with no date: ${meets.filter((meet) => meet.day === null).length}`,
  );
}

/** `2026-12-26`: the Toronto day of a stored instant. */
const torontoDay = (instant: string) =>
  new Date(instant).toLocaleDateString("en-CA", { timeZone: "America/Toronto" });

/** One result of a merged record, as the page's rule and the import's own read it. */
type MergedEntry = SideEntry & AthleteEntry & { diverId: string; province: string };

/**
 * True when the import's checks on a pair still let this merge through on today's results, so a
 * doubt the page raises is the page's alone. As the import does, it reads the pair's two stored
 * names (`a_…`, `b_…` of the merge's row), not the names the records show.
 */
function importPasses(merge: Row, a: MergedEntry[], b: MergedEntry[]): boolean {
  if (merge.a_name === null || merge.b_name === null || merge.a_province !== merge.b_province) {
    return false;
  }
  const relation = sameFrenchName(String(merge.a_normalized), String(merge.b_normalized))
    ? "same"
    : athleteNameRelation(String(merge.a_name), String(merge.b_name));
  const provinces = new Set(a.map((entry) => entry.province));
  const apart =
    provinces.size > 0 && b.length > 0 && !b.some((entry) => provinces.has(entry.province));
  return (
    relation !== null &&
    !apart &&
    athleteDoubt(
      relation,
      { sex: merge.discarded_sex as Sex, entries: a },
      { sex: merge.kept_sex as Sex, entries: b },
    ) === null
  );
}

/**
 * Diver merges the Duplicates page puts on top, by that page's own rule, and the pairs waiting
 * there. Counts, and each doubtful merge's date, reasons and score; no name or id. The heaviest read
 * of the report, so it runs last.
 */
async function reportMerges(deps: Deps): Promise<void> {
  const [open] = await remoteRows(
    deps,
    "waiting pairs",
    "SELECT COUNT(*) AS n FROM merge_candidate WHERE status = 'open'",
  );
  const waiting = Number(open?.n);
  const rows = await remoteRows(
    deps,
    "diver merges",
    `SELECT u.id, u.merged_at, u.kept_id, k.display_name AS kept_name, u.discarded_id,
       u.discarded_name, u.discarded_sex, u.kept_sex, u.alias_ids, c.score,
       x.raw_name AS a_name, x.normalized AS a_normalized, x.province AS a_province,
       y.raw_name AS b_name, y.normalized AS b_normalized, y.province AS b_province
     FROM diver_merge_undo u LEFT JOIN diver k ON k.id = u.kept_id
       LEFT JOIN merge_candidate c ON c.id = u.candidate_id
       LEFT JOIN diver_alias x ON x.id = c.alias_a
       LEFT JOIN diver_alias y ON y.id = c.alias_b
     ORDER BY u.id DESC`,
  );
  if (rows.length === 0 && waiting === 0) return;
  deps.log(`pairs waiting in Duplicates: ${waiting}`);
  if (rows.length === 0) return;
  const entries = await remoteRows(
    deps,
    "merged results",
    `SELECT ed.diver_id AS diverId, ed.alias_id AS aliasId, ed.raw_name AS rawName,
       e.group_name AS "group",
       CAST(substr(COALESCE(m.start_date, m.end_date), 1, 4) AS INTEGER) AS year,
       c.id AS clubId, c.name AS clubName, ev.id AS eventId, m.id AS meetId, m.province
     FROM (SELECT DISTINCT kept_id FROM diver_merge_undo) k
       CROSS JOIN entry_diver ed ON ed.diver_id = k.kept_id
       CROSS JOIN entry e ON e.id = ed.entry_id
       CROSS JOIN event ev ON ev.id = e.event_id
       CROSS JOIN meet m ON m.id = ev.meet_id
       LEFT JOIN club c ON c.id = e.club_id`,
  );
  const results = new Map<string, MergedEntry[]>();
  for (const row of entries) {
    // The query selects exactly a merged entry's columns.
    const entry = row as unknown as MergedEntry;
    const list = results.get(entry.diverId);
    if (list) list.push(entry);
    else results.set(entry.diverId, [entry]);
  }
  const reviewed = mergeSides(
    rows.map((row) => ({
      id: Number(row.id),
      mergedAt: String(row.merged_at),
      keptId: String(row.kept_id),
      keptName: row.kept_name === null ? null : String(row.kept_name),
      discardedId: String(row.discarded_id),
      discardedName: String(row.discarded_name),
      aliasIds: JSON.parse(String(row.alias_ids)) as string[],
    })),
    results,
  ).map(({ merge, keptName, merged, kept }, index) => {
    // The same order as the rows they were made from.
    const row = rows[index] as Row;
    const doubts = duplicateDoubts(merge.discardedName, keptName, merged, kept);
    return {
      score: row.score,
      mergedAt: merge.mergedAt,
      doubts,
      pageAlone: doubts.length > 0 && importPasses(row, merged, kept),
    };
  });
  // The page's own ordering function, on a copy that holds the doubtful ones alone.
  const doubtful = doubtfulFirst(reviewed.filter((merge) => merge.doubts.length > 0));
  const reasons = (["first_names", "family_names", "clubs", "ages"] as const)
    .map((reason) => `${reason} ${doubtful.filter((m) => m.doubts.includes(reason)).length}`)
    .join(", ");
  deps.log(
    `diver merges listed in Duplicates: ${reviewed.length}, doubtful: ${doubtful.length} (${reasons})`,
  );

  // The import records its merges with a score of 1. A waiting pair can carry that score too and
  // keeps it when the owner approves it, and nothing stored tells the two apart: the lines say so.
  const since = reviewed.filter(
    (merge) => merge.score === 1 && merge.mergedAt >= MERGES_PROMISED_AT,
  );
  const days = new Map<string, { merged: number; doubtful: number }>();
  for (const merge of since) {
    const day = torontoDay(merge.mergedAt);
    const count = days.get(day) ?? { merged: 0, doubtful: 0 };
    count.merged++;
    if (merge.doubts.length > 0) count.doubtful++;
    days.set(day, count);
  }
  deps.log(
    `merges with a score of 1 since 2026-12-23 4:21 PM Toronto (the import's, and any pair approved at that score): ${since.length}, doubtful: ${since.filter((m) => m.doubts.length > 0).length}, of those the import's checks let through today: ${since.filter((m) => m.pageAlone).length}`,
  );
  for (const [day, count] of [...days].sort()) {
    deps.log(`merges with a score of 1 on ${day}: ${count.merged}, doubtful: ${count.doubtful}`);
  }
  // One line each, in the page's order, so the owner knows what to look for there.
  for (const [index, merge] of doubtful.entries()) {
    const why = merge.doubts.map((doubt) => doubt.replace("_", " ")).join(" and ");
    deps.log(
      `doubtful merge ${index + 1} of ${doubtful.length}: merged ${torontoDay(merge.mergedAt)}, by ${why}, ${merge.score === 1 ? "score 1" : "not score 1"}`,
    );
  }
}

export async function report(deps: Deps, watched = WATCHED): Promise<void> {
  await orWarn(deps, () => reportSplit(deps));
  await reportDataFixes(deps);
  await orWarn(deps, () => reportPublished(deps));
  await reportMeets(deps);
  await orWarn(deps, () => reportWatched(deps, watched));
  await orWarn(deps, () => reportJoins(deps));
  await orWarn(deps, () => reportMerges(deps));
}

if (import.meta.main) {
  const deps: Deps = {
    wrangler: async (args) => {
      const child = Bun.spawn(["bunx", "wrangler", ...args], { stdout: "pipe", stderr: "ignore" });
      const stdout = await new Response(child.stdout).text();
      return { code: await child.exited, stdout };
    },
    log: (line) => console.log(line),
    root: join(import.meta.dir, ".."),
    temp: process.env.RUNNER_TEMP ?? join(import.meta.dir, "..", "temp"),
    now: () => new Date(),
    byHand: process.env.GITHUB_EVENT_NAME === "workflow_dispatch",
    codeKey: process.env.DIVETEN_PAGE_CODE_KEY,
  };
  try {
    await (process.argv[2] === "report" ? report(deps) : check(deps));
  } catch (error) {
    console.log(`::error::${error instanceof BackupError ? error.message : "the backup failed"}`);
    process.exitCode = 1;
  }
}
