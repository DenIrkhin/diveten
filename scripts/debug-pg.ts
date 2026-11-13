// Local Postgres debug load: reads every results booklet and loads the parse into a private local
// Postgres, so a parse can be checked before anything reaches Cloudflare.
//
//   bun run debug:pg                     PDFs from the source pages, cached in temp/debug-pg/pdfs/
//   bun run debug:pg --pdf-dir <dir>     the PDFs in <dir> instead; no network
//   bun run debug:pg --pg-url <url>      another loopback Postgres instead of the script's own cluster
//   bun run debug:pg --stop              stops the script's own cluster
//
// The script's own cluster uses Homebrew postgresql@18, data in temp/debug-pg/data, port 5499,
// trust auth, listening on 127.0.0.1 only. Port 5432 belongs to another project and is refused.
// Each run drops and recreates schema `diveten` in one transaction. Nothing is sent to Cloudflare.

import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { SQL } from "bun";
import { discoverPdfs, downloadPdf, extractTextFromPdf } from "../ingest/index.ts";
import { DEFAULT_SOURCE_PAGES } from "../ingest/sources.ts";
import type { ParsedBooklet } from "../src/domain/types.ts";
import { BOOKLET_PARSER_VERSION } from "../src/ingest/booklet.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const WORK_DIR = join(REPO_ROOT, "temp", "debug-pg");
const DATA_DIR = join(WORK_DIR, "data");
const PDF_CACHE = join(WORK_DIR, "pdfs");
const CACHE_INDEX = join(PDF_CACHE, "index.json");
const LOG_FILE = join(WORK_DIR, "postgres.log");
const HOST = "127.0.0.1";
const PORT = 5499;
const DATABASE = "diveten_debug";
// Another project's port-forward listens here.
const FORBIDDEN_PORT = 5432;
const LOOPBACK_HOSTS: Record<string, true> = {
  "127.0.0.1": true,
  localhost: true,
  "::1": true,
  "[::1]": true,
};
const HOMEBREW_BIN = "/opt/homebrew/opt/postgresql@18/bin";
const INSERT_BATCH = 5000;

interface Options {
  pdfDir: string | null;
  pgUrl: string | null;
  stop: boolean;
}

const USAGE =
  "usage: bun run debug:pg [--pdf-dir <dir>] [--pg-url <postgres://127.0.0.1:PORT/db>] [--stop]";

function parseArgs(argv: string[]): Options {
  const opts: Options = { pdfDir: null, pgUrl: null, stop: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string => {
      const next = argv[++i];
      if (next === undefined || next.startsWith("--"))
        throw new Error(`${arg} needs a value\n${USAGE}`);
      return next;
    };
    if (arg === "--pdf-dir") opts.pdfDir = resolve(value());
    else if (arg === "--pg-url") opts.pgUrl = value();
    else if (arg === "--stop") opts.stop = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`unknown argument ${arg}\n${USAGE}`);
  }
  if (opts.stop && (opts.pdfDir !== null || opts.pgUrl !== null)) {
    throw new Error(`--stop takes no other option\n${USAGE}`);
  }
  return opts;
}

/** Accepts only a loopback Postgres URL with an explicit port other than 5432. */
function checkPgUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`--pg-url is not a URL: ${raw}`);
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("--pg-url must start with postgres:// or postgresql://");
  }
  if (!Object.hasOwn(LOOPBACK_HOSTS, url.hostname.toLowerCase())) {
    throw new Error(`--pg-url must use a loopback host, not ${url.hostname}`);
  }
  if (url.port === "") throw new Error("--pg-url must name its port (the default 5432 is refused)");
  if (Number(url.port) === FORBIDDEN_PORT) throw new Error("--pg-url may not use port 5432");
  if (url.search !== "") throw new Error("--pg-url may not carry query options");
  return url.href;
}

// ---------------------------------------------------------------------------------------------
// The script's own cluster
// ---------------------------------------------------------------------------------------------

/** The environment for Postgres tools, without PG* variables that could point them elsewhere. */
function pgEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("PG")) env[key] = value;
  }
  return env;
}

async function run(
  cmd: string[],
  stdio: "pipe" | "inherit" = "pipe",
): Promise<{ code: number; output: string }> {
  const proc = Bun.spawn(cmd, { stdin: "ignore", stdout: stdio, stderr: stdio, env: pgEnv() });
  const [stdout, stderr] =
    stdio === "pipe"
      ? await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
      : ["", ""];
  const code = await proc.exited;
  return { code, output: `${stdout}${stderr}`.trim() };
}

async function mustRun(cmd: string[], stdio: "pipe" | "inherit" = "pipe"): Promise<void> {
  const { code, output } = await run(cmd, stdio);
  if (code !== 0) throw new Error(`${basename(cmd[0])} failed (exit ${code})\n${output}`);
}

/** Homebrew postgresql@18's bin directory, or `pg_config --bindir` when it is version 18. */
async function findPgBin(): Promise<string> {
  const candidates = [HOMEBREW_BIN];
  const pgConfig = Bun.which("pg_config");
  if (pgConfig !== null) {
    const { code, output } = await run([pgConfig, "--bindir"]);
    if (code === 0 && output !== "") candidates.push(output);
  }
  for (const dir of candidates) {
    const pgCtl = join(dir, "pg_ctl");
    if (!existsSync(pgCtl)) continue;
    const { code, output } = await run([pgCtl, "--version"]);
    if (code === 0 && /\(PostgreSQL\) 18\b/.test(output)) return dir;
  }
  throw new Error(
    `PostgreSQL 18 not found (looked in ${candidates.join(", ")}): brew install postgresql@18`,
  );
}

async function isRunning(bin: string): Promise<boolean> {
  if (!existsSync(join(DATA_DIR, "PG_VERSION"))) return false;
  const { code } = await run([join(bin, "pg_ctl"), "-D", DATA_DIR, "status"]);
  return code === 0;
}

async function ensureCluster(bin: string): Promise<void> {
  await mkdir(WORK_DIR, { recursive: true });
  if (!existsSync(join(DATA_DIR, "PG_VERSION"))) {
    console.log(`Creating the debug cluster in ${DATA_DIR}`);
    await mustRun([
      join(bin, "initdb"),
      "-D",
      DATA_DIR,
      "--auth=trust",
      "--encoding=UTF8",
      "--no-locale",
    ]);
    // In the config file, so a manual `pg_ctl start` uses the same port, address and socket.
    const conf = Bun.file(join(DATA_DIR, "postgresql.conf"));
    await Bun.write(
      conf,
      `${await conf.text()}
# diveten debug cluster (scripts/debug-pg.ts)
port = ${PORT}
listen_addresses = '${HOST}'
unix_socket_directories = '${WORK_DIR}'
`,
    );
  }
  if (await isRunning(bin)) return;
  console.log(`Starting the debug cluster on ${HOST}:${PORT} (log ${LOG_FILE})`);
  await mustRun(
    [join(bin, "pg_ctl"), "-D", DATA_DIR, "-l", LOG_FILE, "-w", "-t", "30", "start"],
    "inherit",
  );
}

async function stopCluster(): Promise<void> {
  const bin = await findPgBin();
  if (!(await isRunning(bin))) {
    console.log("The debug cluster is not running.");
    return;
  }
  await mustRun([join(bin, "pg_ctl"), "-D", DATA_DIR, "-m", "fast", "-w", "stop"], "inherit");
}

function clusterUrl(database: string): string {
  const user = encodeURIComponent(userInfo().username);
  return `postgres://${user}@${HOST}:${PORT}/${database}`;
}

async function ensureDatabase(): Promise<void> {
  const admin = new SQL(clusterUrl("postgres"));
  try {
    const found = await admin`select 1 from pg_database where datname = ${DATABASE}`;
    if (found.length === 0) await admin.unsafe(`create database ${DATABASE}`);
  } finally {
    await admin.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

interface PdfSource {
  path: string;
  sha256: string;
  url: string | null;
  fileName: string;
}

function fileNameOf(url: string): string {
  const name = basename(new URL(url).pathname);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Source URL → SHA-256 of the PDF last downloaded from it. */
async function readCacheIndex(): Promise<Record<string, string>> {
  const file = Bun.file(CACHE_INDEX);
  if (!(await file.exists())) return {};
  const parsed: unknown = JSON.parse(await file.text());
  const index: Record<string, string> = {};
  if (parsed !== null && typeof parsed === "object") {
    for (const [url, sha] of Object.entries(parsed)) {
      if (typeof sha === "string" && /^[0-9a-f]{64}$/.test(sha)) index[url] = sha;
    }
  }
  return index;
}

/** Discovers the PDFs on the source pages; downloads only those missing from the cache. */
async function pdfsFromSourcePages(): Promise<{ sources: PdfSource[]; failed: number }> {
  await mkdir(PDF_CACHE, { recursive: true });
  const index = await readCacheIndex();
  const urls = await discoverPdfs(DEFAULT_SOURCE_PAGES);
  console.log(`Discovered ${urls.length} PDFs on ${DEFAULT_SOURCE_PAGES.length} source pages`);
  const sources: PdfSource[] = [];
  let downloaded = 0;
  let failed = 0;
  try {
    for (const url of urls) {
      let sha256 = index[url];
      if (sha256 === undefined || !existsSync(join(PDF_CACHE, `${sha256}.pdf`))) {
        const partial = join(PDF_CACHE, "download.partial");
        try {
          sha256 = (await downloadPdf(url, partial)).sha256;
        } catch (err) {
          failed++;
          await rm(partial, { force: true });
          console.error(`Download failed (${url}): ${err instanceof Error ? err.message : err}`);
          continue;
        }
        await rename(partial, join(PDF_CACHE, `${sha256}.pdf`));
        index[url] = sha256;
        downloaded++;
      }
      sources.push({
        path: join(PDF_CACHE, `${sha256}.pdf`),
        sha256,
        url,
        fileName: fileNameOf(url),
      });
    }
  } finally {
    await Bun.write(CACHE_INDEX, `${JSON.stringify(index, null, 2)}\n`);
  }
  console.log(`Downloaded ${downloaded}, reused ${sources.length - downloaded} cached`);
  return { sources, failed };
}

async function pdfsFromDir(dir: string): Promise<PdfSource[]> {
  const names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith(".pdf")).sort();
  const sources: PdfSource[] = [];
  for (const fileName of names) {
    const path = join(dir, fileName);
    sources.push({
      path,
      sha256: new Bun.CryptoHasher("sha256").update(await Bun.file(path).bytes()).digest("hex"),
      url: null,
      fileName,
    });
  }
  console.log(`Found ${sources.length} PDFs in ${dir}`);
  return sources;
}

/** One booklet per SHA-256: the same file published twice is read once. */
function uniqueBySha(sources: PdfSource[]): PdfSource[] {
  const seen = new Map<string, PdfSource>();
  for (const source of sources) {
    if (!seen.has(source.sha256)) seen.set(source.sha256, source);
  }
  const duplicates = sources.length - seen.size;
  if (duplicates > 0) console.log(`Skipped ${duplicates} duplicate PDFs (same SHA-256)`);
  return [...seen.values()];
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

type Value = string | number | boolean | null | Array<string | number>;
type RowOf<T extends Table> = Record<T["columns"][number][0], Value>;

interface Table {
  name: string;
  /** Name, type for `jsonb_to_recordset`, and constraints for `create table`. */
  columns: ReadonlyArray<readonly [string, string, string?]>;
}

const BOOKLET = {
  name: "booklet",
  columns: [
    ["id", "integer", "primary key"],
    ["sha256", "text", "not null unique"],
    ["source_url", "text"],
    ["file_name", "text", "not null"],
    ["parser_version", "text", "not null"],
    ["meet_name", "text"],
    ["venue", "text"],
    ["start_date", "date"],
    ["end_date", "date"],
    ["events", "integer", "not null"],
    ["entries", "integer", "not null"],
    ["dives", "integer", "not null"],
    ["failed_checks", "integer", "not null"],
    ["skipped_checks", "integer", "not null"],
    ["problems", "integer", "not null"],
    ["supported", "boolean", "not null"],
    ["error", "text"],
  ],
} as const satisfies Table;

const EVENT = {
  name: "event",
  columns: [
    ["id", "integer", "primary key"],
    ["booklet_id", "integer", "not null references diveten.booklet"],
    ["ordinal", "integer", "not null"],
    ["line", "integer", "not null"],
    ["title", "text", "not null"],
    ["sex", "text"],
    ["age_group", "text", "not null"],
    ["apparatus", "text"],
    ["round", "text"],
    ["judges", "integer"],
  ],
} as const satisfies Table;

const ENTRY = {
  name: "entry",
  columns: [
    ["id", "integer", "primary key"],
    ["event_id", "integer", "not null references diveten.event"],
    ["ordinal", "integer", "not null"],
    ["line", "integer", "not null"],
    ["rank", "integer"],
    ["status", "text", "not null"],
    ["divers", "text[]", "not null"],
    // `group` is a reserved word.
    ["age_group", "text", "not null"],
    ["club", "text", "not null"],
    ["total", "numeric", "not null"],
    ["carried_total", "numeric", "not null"],
  ],
} as const satisfies Table;

const DIVE = {
  name: "dive",
  columns: [
    ["id", "integer", "primary key"],
    ["entry_id", "integer", "not null references diveten.entry"],
    ["round_no", "integer", "not null"],
    ["line", "integer", "not null"],
    ["diver_indexes", "integer[]", "not null"],
    ["code", "text", "not null"],
    ["height", "text"],
    ["dd", "numeric", "not null"],
    ["scores", "numeric[]", "not null"],
    ["penalty", "numeric", "not null"],
    ["points", "numeric", "not null"],
    ["running_total", "numeric", "not null"],
    ["rank_after", "integer"],
    ["performed", "boolean", "not null"],
    // `check` is a reserved word.
    ["check_result", "text", "not null"],
  ],
} as const satisfies Table;

const PROBLEM = {
  name: "problem",
  columns: [
    ["id", "integer", "primary key"],
    ["booklet_id", "integer", "not null references diveten.booklet"],
    ["line", "integer", "not null"],
    ["reason", "text", "not null"],
    ["source_text", "text"],
  ],
} as const satisfies Table;

const TABLES: readonly Table[] = [BOOKLET, EVENT, ENTRY, DIVE, PROBLEM];

const VIEWS = [
  `create view diveten.booklet_summary as
  select b.id as booklet_id, b.file_name, b.meet_name, b.start_date, b.supported, b.events,
    b.entries, b.dives, b.failed_checks, b.skipped_checks, b.problems, b.error, b.parser_version,
    left(b.sha256, 12) as sha256_prefix, b.source_url
  from diveten.booklet b
  order by (b.error is not null) desc, b.failed_checks + b.problems desc, b.supported, b.file_name`,
  `create view diveten.failed_checks as
  select b.file_name, e.title as event, e.judges, n.rank, n.divers, n.club, d.line, d.round_no,
    d.code, d.dd, d.scores, d.penalty, d.points, d.running_total, b.id as booklet_id,
    e.id as event_id, n.id as entry_id, d.id as dive_id
  from diveten.dive d
  join diveten.entry n on n.id = d.entry_id
  join diveten.event e on e.id = n.event_id
  join diveten.booklet b on b.id = e.booklet_id
  where d.check_result = 'failed'
  order by b.file_name, d.line`,
  `create view diveten.problems_by_reason as
  select p.reason, count(*) as problems, count(distinct p.booklet_id) as booklets,
    min(b.file_name || ':' || p.line) as example
  from diveten.problem p
  join diveten.booklet b on b.id = p.booklet_id
  group by p.reason
  order by problems desc, p.reason`,
];

function schemaStatements(): string[] {
  const tables = TABLES.map(
    (t) =>
      `create table diveten.${t.name} (\n  ${t.columns
        .map(([name, type, extra]) => `${name} ${type}${extra === undefined ? "" : ` ${extra}`}`)
        .join(",\n  ")}\n)`,
  );
  return [
    "drop schema if exists diveten cascade",
    "create schema diveten",
    ...tables,
    "create index on diveten.event (booklet_id)",
    "create index on diveten.entry (event_id)",
    "create index on diveten.dive (entry_id)",
    "create index on diveten.problem (booklet_id)",
    ...VIEWS,
  ];
}

interface Rows {
  booklet: RowOf<typeof BOOKLET>[];
  event: RowOf<typeof EVENT>[];
  entry: RowOf<typeof ENTRY>[];
  dive: RowOf<typeof DIVE>[];
  problem: RowOf<typeof PROBLEM>[];
}

/** Adds one booklet and its children; ids run across the whole load. */
function addBooklet(
  rows: Rows,
  source: PdfSource,
  read: { booklet: ParsedBooklet; text: string } | { error: string },
): void {
  const bookletId = rows.booklet.length + 1;
  const counts = { events: 0, entries: 0, dives: 0, failed: 0, skipped: 0, problems: 0 };
  let meet: ParsedBooklet["meet"] | null = null;
  if ("booklet" in read) {
    const { booklet, text } = read;
    meet = booklet.meet;
    const lines = text.split("\n");
    for (const [eventOrdinal, event] of booklet.events.entries()) {
      const eventId = rows.event.length + 1;
      rows.event.push({
        id: eventId,
        booklet_id: bookletId,
        ordinal: eventOrdinal + 1,
        line: event.line,
        title: event.title,
        sex: event.sex,
        age_group: event.ageGroup,
        apparatus: event.apparatus,
        round: event.round,
        judges: event.judges,
      });
      for (const [entryOrdinal, entry] of event.entries.entries()) {
        const entryId = rows.entry.length + 1;
        rows.entry.push({
          id: entryId,
          event_id: eventId,
          ordinal: entryOrdinal + 1,
          line: entry.line,
          rank: entry.rank,
          status: entry.status,
          divers: entry.divers,
          age_group: entry.group,
          club: entry.club,
          total: entry.total,
          carried_total: entry.carriedTotal,
        });
        for (const dive of entry.dives) {
          rows.dive.push({
            id: rows.dive.length + 1,
            entry_id: entryId,
            round_no: dive.roundNo,
            line: dive.line,
            diver_indexes: dive.diverIndexes,
            code: dive.code,
            height: dive.height,
            dd: dive.dd,
            scores: dive.scores,
            penalty: dive.penalty,
            points: dive.points,
            running_total: dive.runningTotal,
            rank_after: dive.rankAfter,
            performed: dive.performed,
            check_result: dive.check,
          });
          if (dive.check === "failed") counts.failed++;
          if (dive.check === "skipped") counts.skipped++;
        }
        counts.dives += entry.dives.length;
      }
      counts.entries += event.entries.length;
    }
    counts.events = booklet.events.length;
    counts.problems = booklet.problems.length;
    for (const problem of booklet.problems) {
      rows.problem.push({
        id: rows.problem.length + 1,
        booklet_id: bookletId,
        line: problem.line,
        reason: problem.reason,
        source_text: lines[problem.line - 1]?.replace(/^\f+/, "").trimEnd() ?? null,
      });
    }
  }
  rows.booklet.push({
    id: bookletId,
    sha256: source.sha256,
    source_url: source.url,
    file_name: source.fileName,
    parser_version: BOOKLET_PARSER_VERSION,
    meet_name: meet?.name ?? null,
    venue: meet?.venue ?? null,
    start_date: meet?.startDate ?? null,
    end_date: meet?.endDate ?? null,
    events: counts.events,
    entries: counts.entries,
    dives: counts.dives,
    failed_checks: counts.failed,
    skipped_checks: counts.skipped,
    problems: counts.problems,
    supported: counts.events > 0,
    error: "error" in read ? read.error : null,
  });
}

/** Batched inserts: each batch is one JSON parameter expanded by `jsonb_to_recordset`. */
async function insertRows(tx: SQL, table: Table, rows: ReadonlyArray<object>): Promise<void> {
  const names = table.columns.map(([name]) => name).join(", ");
  const record = table.columns.map(([name, type]) => `${name} ${type}`).join(", ");
  const query = `insert into diveten.${table.name} (${names})
    select ${names} from jsonb_to_recordset($1::text::jsonb) as r(${record})`;
  for (let start = 0; start < rows.length; start += INSERT_BATCH) {
    await tx.unsafe(query, [JSON.stringify(rows.slice(start, start + INSERT_BATCH))]);
  }
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

interface SummaryRow {
  file_name: string;
  start_date: string | null;
  supported: boolean;
  events: number;
  entries: number;
  dives: number;
  failed_checks: number;
  skipped_checks: number;
  problems: number;
  error: string | null;
}

function printSummary(summary: readonly SummaryRow[]): void {
  const header = [
    "booklet",
    "date",
    "events",
    "entries",
    "dives",
    "failed",
    "skipped",
    "problems",
    "status",
  ];
  const body = summary.map((r) => [
    r.file_name.length > 48 ? `${r.file_name.slice(0, 47)}…` : r.file_name,
    r.start_date ?? "",
    String(r.events),
    String(r.entries),
    String(r.dives),
    String(r.failed_checks),
    String(r.skipped_checks),
    String(r.problems),
    r.error !== null ? "error" : r.supported ? "" : "unsupported",
  ]);
  const total = (
    key: "events" | "entries" | "dives" | "failed_checks" | "skipped_checks" | "problems",
  ) => String(summary.reduce((sum, r) => sum + r[key], 0));
  const footer = [
    `${summary.length} booklets`,
    "",
    total("events"),
    total("entries"),
    total("dives"),
    total("failed_checks"),
    total("skipped_checks"),
    total("problems"),
    `${summary.filter((r) => !r.supported).length} unsupported`,
  ];
  const all = [header, ...body, footer];
  const widths = header.map((_, c) => Math.max(...all.map((row) => row[c].length)));
  const format = (row: string[]) =>
    row
      .map((cell, c) => (c < 2 || c === 8 ? cell.padEnd(widths[c]) : cell.padStart(widths[c])))
      .join("  ")
      .trimEnd();
  const rule = widths.map((w) => "-".repeat(w)).join("  ");
  console.log(["", format(header), rule, ...body.map(format), rule, format(footer)].join("\n"));
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const opts = parseArgs(Bun.argv.slice(2));
  if (opts.stop) {
    await stopCluster();
    return;
  }

  let url: string;
  if (opts.pgUrl !== null) {
    url = checkPgUrl(opts.pgUrl);
  } else {
    await ensureCluster(await findPgBin());
    await ensureDatabase();
    url = clusterUrl(DATABASE);
  }

  let downloadFailures = 0;
  let sources: PdfSource[];
  if (opts.pdfDir !== null) {
    sources = await pdfsFromDir(opts.pdfDir);
  } else {
    const found = await pdfsFromSourcePages();
    sources = found.sources;
    downloadFailures = found.failed;
  }
  sources = uniqueBySha(sources);
  if (sources.length === 0) throw new Error("no PDFs to load");

  console.log(`Reading ${sources.length} booklets with parser ${BOOKLET_PARSER_VERSION}`);
  const rows: Rows = { booklet: [], event: [], entry: [], dive: [], problem: [] };
  for (const source of sources) {
    try {
      const text = await extractTextFromPdf(source.path);
      addBooklet(rows, source, { booklet: parseIssBooklet(text), text });
    } catch (err) {
      addBooklet(rows, source, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  const sql = new SQL(url);
  try {
    await sql.begin(async (tx) => {
      for (const statement of schemaStatements()) await tx.unsafe(statement);
      await insertRows(tx, BOOKLET, rows.booklet);
      await insertRows(tx, EVENT, rows.event);
      await insertRows(tx, ENTRY, rows.entry);
      await insertRows(tx, DIVE, rows.dive);
      await insertRows(tx, PROBLEM, rows.problem);
    });
    const summary: SummaryRow[] = await sql`
      select file_name, start_date::text as start_date, supported, events, entries, dives, failed_checks,
        skipped_checks, problems, error
      from diveten.booklet_summary`;
    printSummary(summary);
  } finally {
    await sql.close();
  }

  const target = opts.pgUrl === null ? `psql -h ${HOST} -p ${PORT} ${DATABASE}` : `psql '${url}'`;
  console.log(`\nLoaded into schema diveten. Connect with:\n  ${target}`);
  console.log("Views: diveten.booklet_summary, diveten.failed_checks, diveten.problems_by_reason");
  if (opts.pgUrl === null) console.log("Stop the cluster with: bun run debug:pg --stop");

  // A partial load must not look complete.
  const readErrors = rows.booklet.filter((b) => b.error !== null).length;
  if (downloadFailures > 0) {
    console.error(`\n${downloadFailures} PDFs could not be downloaded (see above).`);
  }
  if (readErrors > 0) {
    console.error(
      `${readErrors} booklets could not be read: see the error column of booklet_summary.`,
    );
  }
  if (downloadFailures > 0 || readErrors > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
