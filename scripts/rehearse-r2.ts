// Local rehearsal of the R2 booklet upgrade on a verified corpus of stored booklets.
//
//   bun scripts/rehearse-r2.ts --manifest <corpus.json> --output <dir> [--runs 3]
//
// Each run starts from an empty local D1/R2 state. It stores the corpus with the Base (origin/main)
// Worker and CLI, which writes parser 1.0.0, applies sample admin decisions, then upgrades the same
// local state in place: migration 0003, the branch Worker, and the branch CLI with `--reread`.
//
// The script is local only. It has no production mode, no remote option, no token option and no
// credential lookup: every Worker, source and token server binds to 127.0.0.1, the tokens are
// generated for the run, and the child tools get an allowlisted environment and an empty HOME.
// Reports hold counts, hashes, assertions and timings only. PDFs, extracted text and names stay in
// the run's work directory, which is deleted when the run ends.

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { BOOKLET_ROW_CEILING } from "../ingest/index.ts";
import {
  BOOKLET_PARSER_VERSION,
  compareParserVersions,
  resultsFingerprint,
} from "../src/ingest/booklet.ts";
import { DAILY_INGEST_ROW_BUDGET } from "../src/ingest/budget.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";

const BASE_SHA = "03af71712324663e855be73fc7b69cc535566c12";
const CORPUS_DIGEST = "86556fc652fe8bb0ae866021819d3e9ed7261744739198442353ae5e00c9da97";
const CORPUS_SIZE = 26;
const BASELINE_VERSION = "1.0.0";
const LOOPBACK = "127.0.0.1";
const REPO_ROOT = resolve(import.meta.dir, "..");

interface ManifestEntry {
  sha256: string;
  url: string;
  parser_version: string;
  pdfPath: string;
}

interface Options {
  manifest: string;
  output: string;
  runs: number;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** JSON with sorted keys, so equal values always serialize equally. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
      );
    }
    return v;
  });
}

function digestOf(rows: readonly string[]): string {
  const hash = createHash("sha256");
  for (const row of rows) hash.update(`${row}\n`);
  return hash.digest("hex");
}

function parseArgs(argv: string[]): Options {
  let manifest: string | undefined;
  let output: string | undefined;
  let runs = 3;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === "--manifest" && value !== undefined) {
      manifest = value;
      i++;
    } else if (arg === "--output" && value !== undefined) {
      output = value;
      i++;
    } else if (arg === "--runs" && value !== undefined) {
      if (!/^[1-9]\d*$/.test(value)) throw new Error("--runs must be a positive integer");
      runs = Number(value);
      i++;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (manifest === undefined || output === undefined) {
    throw new Error(
      "Usage: bun scripts/rehearse-r2.ts --manifest <corpus.json> --output <dir> [--runs N]",
    );
  }
  return { manifest: resolve(manifest), output: resolve(output), runs };
}

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

async function loadManifest(manifestPath: string): Promise<ManifestEntry[]> {
  const manifestDir = dirname(manifestPath);
  const entries = JSON.parse(await readFile(manifestPath, "utf-8")) as ManifestEntry[];
  if (!Array.isArray(entries) || entries.length !== CORPUS_SIZE) {
    throw new Error(`Manifest must hold exactly ${CORPUS_SIZE} entries`);
  }
  const corpusDir = join(manifestDir, "corpus") + sep;
  for (const entry of entries) {
    const keys = Object.keys(entry).sort().join(",");
    if (keys !== "parser_version,pdfPath,sha256,url")
      throw new Error("Manifest entry has unexpected fields");
    if (!/^[0-9a-f]{64}$/.test(entry.sha256))
      throw new Error("Manifest entry has a malformed hash");
    if (entry.parser_version !== BASELINE_VERSION) throw new Error("Manifest version is not 1.0.0");
    if (!resolve(entry.pdfPath).startsWith(corpusDir))
      throw new Error("Manifest PDF is outside corpus/");
    const bytes = new Uint8Array(await readFile(resolve(entry.pdfPath)));
    if (sha256Hex(bytes) !== entry.sha256) throw new Error("Manifest PDF does not match its hash");
  }
  const sorted = [...entries].sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  if (new Set(sorted.map((e) => e.sha256)).size !== CORPUS_SIZE)
    throw new Error("Manifest has duplicate hashes");
  const digest = sha256Hex(sorted.map((e) => `${e.sha256} ${e.parser_version}`).join("\n"));
  if (digest !== CORPUS_DIGEST)
    throw new Error("Manifest set and versions differ from the inventory digest");
  // The production inventory read of 2026-11-12 sits next to the manifest: source fields only.
  const inventory = JSON.parse(
    await readFile(join(manifestDir, "production-source-inventory.json"), "utf-8"),
  ) as Array<{ sha256: string; url: string; parser_version: string }>;
  const inv = [...inventory].sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  for (const [i, row] of sorted.entries()) {
    if (
      inv[i]?.sha256 !== row.sha256 ||
      inv[i]?.url !== row.url ||
      inv[i]?.parser_version !== row.parser_version
    ) {
      throw new Error("Manifest differs from the production source inventory");
    }
  }
  if (inv.length !== sorted.length)
    throw new Error("Manifest differs from the production source inventory");
  return sorted;
}

interface ParsedFacts {
  events: number;
  entries: number;
  dives: number;
  problems: number;
  fingerprint: string;
}

async function pdftotext(path: string): Promise<string> {
  const proc = Bun.spawn(["pdftotext", "-layout", path, "-"], { stdout: "pipe", stderr: "ignore" });
  const text = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) throw new Error("pdftotext failed");
  return text;
}

/** What the branch parser reads from each corpus file, independent of any database. */
async function parseCorpus(entries: ManifestEntry[]): Promise<Map<string, ParsedFacts>> {
  const facts = new Map<string, ParsedFacts>();
  for (const entry of entries) {
    const booklet = parseIssBooklet(await pdftotext(resolve(entry.pdfPath)));
    facts.set(entry.sha256, {
      events: booklet.events.length,
      entries: booklet.events.reduce((n, e) => n + e.entries.length, 0),
      dives: booklet.events.reduce(
        (n, e) => n + e.entries.reduce((m, en) => m + en.dives.length, 0),
        0,
      ),
      problems: booklet.problems.length,
      fingerprint: await resultsFingerprint(booklet),
    });
  }
  return facts;
}

// ---------------------------------------------------------------------------------------------
// Local processes and servers
// ---------------------------------------------------------------------------------------------

interface RunContext {
  dir: string;
  work: string;
  home: string;
  private: string;
  token: string;
  children: Array<{ stop: () => Promise<void> }>;
  /** Private Worker stdout/stderr files; read for error records, never printed. */
  workerLogs: string[];
}

function assertLoopback(url: string): URL {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" || parsed.hostname !== LOOPBACK) {
    throw new Error("Refusing a non-loopback request");
  }
  return parsed;
}

function redact(text: string, ctx: RunContext): string {
  return text.replaceAll(ctx.token, "[REDACTED]");
}

async function localFetch(ctx: RunContext, url: string, init: RequestInit = {}): Promise<Response> {
  assertLoopback(url);
  try {
    return await fetch(url, { ...init, redirect: "error" });
  } catch (err) {
    throw new Error(
      `Local request failed: ${redact(err instanceof Error ? err.message : String(err), ctx)}`,
    );
  }
}

function childEnv(ctx: RunContext, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "TMPDIR", "LANG", "LC_ALL"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    HOME: ctx.home,
    XDG_CONFIG_HOME: join(ctx.home, ".config"),
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(ctx.private, "wrangler-logs"),
    CI: "1",
    ...extra,
  };
}

/** Runs a finished command; its output goes to a private file, never to the report. */
async function run(
  ctx: RunContext,
  name: string,
  cmd: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderrPath: string }> {
  const stderrPath = join(ctx.private, `${name}.stderr.log`);
  const proc = Bun.spawn(cmd, {
    cwd,
    env: childEnv(ctx, extraEnv),
    stdin: "ignore",
    stdout: "pipe",
    stderr: Bun.file(stderrPath),
  });
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  await writeFile(join(ctx.private, `${name}.stdout.log`), stdout);
  return { code, stdout, stderrPath };
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: LOOPBACK, port: 0, fetch: () => new Response("") });
  const port = probe.port;
  if (port === undefined) throw new Error("No free port");
  await probe.stop(true);
  return port;
}

async function waitForHealth(port: number, seconds = 120): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://${LOOPBACK}:${port}/api/health`, { redirect: "error" });
      if (res.status === 200) {
        const body = (await res.json()) as {
          ok?: boolean;
          d1?: { ok?: boolean };
          r2?: { ok?: boolean };
        };
        if (body.ok === true && body.d1?.ok === true && body.r2?.ok === true) return;
      }
    } catch {
      // not up yet
    }
    await Bun.sleep(500);
  }
  throw new Error("Worker did not become healthy");
}

interface WorkerSettings {
  accessIssuer: string;
  accessAud: string;
  ownerEmail: string;
}

async function startWorker(
  ctx: RunContext,
  name: string,
  root: string,
  persist: string,
  port: number,
  settings: WorkerSettings,
): Promise<void> {
  const stdoutPath = join(ctx.private, `${name}.stdout.log`);
  ctx.workerLogs.push(stdoutPath, join(ctx.private, `${name}.stderr.log`));
  const proc = Bun.spawn(
    [
      join(root, "node_modules", ".bin", "wrangler"),
      "dev",
      "--config",
      "wrangler.rehearsal.jsonc",
      "--local",
      "--ip",
      LOOPBACK,
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      persist,
      "--var",
      `INGEST_TOKEN:${ctx.token}`,
      "--var",
      `ACCESS_ISSUER:${settings.accessIssuer}`,
      "--var",
      `ACCESS_AUD:${settings.accessAud}`,
      "--var",
      `OWNER_EMAIL:${settings.ownerEmail}`,
      "--var",
      "ACCESS_ADMIN_MODE:shared",
      "--var",
      "LEGACY_APP_SIGNIN:on",
    ],
    {
      cwd: root,
      env: childEnv(ctx),
      stdin: "ignore",
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(join(ctx.private, `${name}.stderr.log`)),
    },
  );
  let stopped = false;
  ctx.children.push({
    stop: async () => {
      if (stopped) return;
      proc.kill("SIGTERM");
      const exited = await Promise.race([proc.exited, Bun.sleep(10_000).then(() => null)]);
      if (exited === null) {
        proc.kill("SIGKILL");
        await proc.exited;
      }
      // workerd can outlive its parent for a moment: wait until the port is closed.
      for (let i = 0; i < 40; i++) {
        try {
          await fetch(`http://${LOOPBACK}:${port}/api/health`, { redirect: "error" });
        } catch {
          stopped = true;
          return;
        }
        await Bun.sleep(250);
      }
      throw new Error(`Worker ${name} did not stop`);
    },
  });
  await waitForHealth(port);
}

async function stopChild(ctx: RunContext, index: number): Promise<void> {
  const child = ctx.children[index];
  if (child !== undefined) await child.stop();
}

const ESCAPE = String.fromCharCode(27);
const TERMINAL_COLOUR = new RegExp(`${ESCAPE}\\[[0-9;]*[A-Za-z]`, "g");

/**
 * Counts error-severity records and uncaught-exception records in the complete private Worker logs,
 * including an error on a request that later succeeded on retry. A Worker error is logged as
 * `[wrangler:error] ...` and Wrangler's own failures as `[ERROR]`. The lines themselves stay in the
 * private files; only the counts leave this function.
 */
async function workerLogErrors(
  ctx: RunContext,
): Promise<{ files: number; errorRecords: number; uncaughtRecords: number }> {
  let errorRecords = 0;
  let uncaughtRecords = 0;
  for (const path of ctx.workerLogs) {
    const text = (await readFile(path, "utf-8")).replace(TERMINAL_COLOUR, "");
    for (const line of text.split("\n")) {
      if (/\[ERROR\]|\[wrangler:error\]/i.test(line)) errorRecords++;
      if (/\buncaught\b/i.test(line)) uncaughtRecords++;
    }
  }
  return { files: ctx.workerLogs.length, errorRecords, uncaughtRecords };
}

interface Counter {
  hits: Map<string, number>;
}

function bump(counter: Counter, key: string): void {
  counter.hits.set(key, (counter.hits.get(key) ?? 0) + 1);
}

function countOf(counter: Counter, pattern: RegExp): number {
  let total = 0;
  for (const [key, n] of counter.hits) if (pattern.test(key)) total += n;
  return total;
}

/** Loopback server that keeps the verified PDFs and one source index; counts every request. */
function startSourceServer(
  ctx: RunContext,
  entries: ManifestEntry[],
  pdfs: Map<string, Uint8Array>,
) {
  const counter: Counter = { hits: new Map() };
  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/source") {
        bump(counter, "index");
        const links = entries.map((e) => `<a href="/pdf/${e.sha256}.pdf">booklet</a>`).join("\n");
        return new Response(`<html><body>${links}</body></html>`, {
          headers: { "content-type": "text/html" },
        });
      }
      const match = path.match(/^\/pdf\/([0-9a-f]{64})\.pdf$/);
      const bytes = match ? pdfs.get(match[1]) : undefined;
      if (bytes === undefined) {
        bump(counter, "other");
        return new Response("Not Found", { status: 404 });
      }
      bump(counter, "pdf");
      return new Response(bytes, { headers: { "content-type": "application/pdf" } });
    },
  });
  ctx.children.push({ stop: async () => void (await server.stop(true)) });
  return { counter, port: server.port as number };
}

/** Loopback proxy in front of the Worker: counts requests by method and path shape, no bodies kept. */
function startProxy(ctx: RunContext, workerPort: number) {
  const counter: Counter = { hits: new Map() };
  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      bump(counter, `${req.method} ${url.pathname.replace(/[0-9a-f]{64}/g, "<sha>")}`);
      const body =
        req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      const res = await fetch(`http://${LOOPBACK}:${workerPort}${url.pathname}${url.search}`, {
        method: req.method,
        headers: req.headers,
        body,
        redirect: "manual",
      });
      // fetch has already decoded the body: the encoding and length headers no longer describe it.
      const headers = new Headers(res.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      return new Response(res.body, { status: res.status, headers });
    },
  });
  ctx.children.push({ stop: async () => void (await server.stop(true)) });
  return { counter, port: server.port as number };
}

async function startJwtIssuer(ctx: RunContext, audience: string, email: string) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "rehearsal-key";
  jwk.alg = "RS256";
  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/cdn-cgi/access/certs")
        return Response.json({ keys: [jwk] });
      return new Response("Not Found", { status: 404 });
    },
  });
  ctx.children.push({ stop: async () => void (await server.stop(true)) });
  const issuer = `http://${LOOPBACK}:${server.port}`;
  const sign = () =>
    new SignJWT({ sub: "rehearsal-owner", email })
      .setProtectedHeader({ alg: "RS256", kid: "rehearsal-key" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
  return { issuer, sign };
}

// ---------------------------------------------------------------------------------------------
// Source trees
// ---------------------------------------------------------------------------------------------

async function git(args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) throw new Error(`git ${args[0]} failed`);
  return out.trim();
}

/** Exports one commit with git archive; Den's checkout is never switched or touched. */
async function exportTree(ctx: RunContext, ref: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  const archive = Bun.spawn(["git", "archive", "--format=tar", ref], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "ignore",
  });
  const tar = Bun.spawn(["tar", "-x", "-C", dest], { stdin: archive.stdout, stderr: "ignore" });
  if ((await tar.exited) !== 0 || (await archive.exited) !== 0) throw new Error("Export failed");
  const tracked = (await git(["ls-tree", "-r", "--name-only", ref])).split("\n").filter(Boolean);
  for (const file of tracked) await stat(join(dest, file)); // every tracked file must be there
  // Installed dependencies are shared read-only; nothing in the checkout changes.
  await symlink(join(REPO_ROOT, "node_modules"), join(dest, "node_modules"));
  const build = await run(ctx, `build-${ref.slice(0, 8)}`, ["bun", "run", "build"], dest);
  if (build.code !== 0) throw new Error("Build failed");
  // A local-only copy of wrangler.jsonc: local D1/R2, no remote flag, no production database id.
  const config = {
    name: "diveten",
    main: "worker/index.ts",
    compatibility_date: "2026-10-01",
    workers_dev: false,
    preview_urls: false,
    assets: { directory: "web/dist", binding: "ASSETS", run_worker_first: true },
    d1_databases: [
      {
        binding: "DB",
        database_name: "diveten",
        database_id: "00000000-0000-4000-8000-000000000000",
        migrations_dir: "db/migrations",
      },
    ],
    r2_buckets: [{ binding: "RAW", bucket_name: "diveten-raw" }],
  };
  const text = JSON.stringify(config, null, 2);
  if (/remote/i.test(text)) throw new Error("Rehearsal config must stay local");
  await writeFile(join(dest, "wrangler.rehearsal.jsonc"), text);
}

async function applyMigrations(
  ctx: RunContext,
  name: string,
  root: string,
  persist: string,
): Promise<string> {
  const result = await run(
    ctx,
    name,
    [
      join(root, "node_modules", ".bin", "wrangler"),
      "d1",
      "migrations",
      "apply",
      "diveten",
      "--local",
      "--persist-to",
      persist,
      "--config",
      "wrangler.rehearsal.jsonc",
    ],
    root,
  );
  if (result.code !== 0) throw new Error(`Migrations failed (${name})`);
  return result.stdout;
}

// ---------------------------------------------------------------------------------------------
// Local D1 reads
// ---------------------------------------------------------------------------------------------

async function openDb(persist: string, readonly = true): Promise<Database> {
  const dir = join(persist, "v3", "d1", "miniflare-D1DatabaseObject");
  for (const name of await readdir(dir)) {
    if (!name.endsWith(".sqlite") || name === "metadata.sqlite") continue;
    const db = new Database(join(dir, name), { readonly });
    const found = db.query("SELECT name FROM sqlite_master WHERE name = 'source_file'").get();
    if (found !== null) return db;
    db.close();
  }
  throw new Error("Local D1 database not found");
}

/** Gives each baseline meet fictional city and level values, so their preservation is tested. */
async function seedMeetRecords(persist: string): Promise<Database> {
  const writable = await openDb(persist, false);
  try {
    writable.run(
      "UPDATE meet SET city = 'REHEARSAL CITY ' || slug, level = 'REHEARSAL LEVEL ' || slug",
    );
  } finally {
    writable.close();
  }
  return openDb(persist);
}

type Row = Record<string, string | number | null>;

function rows(db: Database, sql: string, ...params: Array<string | number>): Row[] {
  return db.query(sql).all(...params) as Row[];
}

function tableExists(db: Database, table: string): boolean {
  return (
    db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== null
  );
}

function scalar(db: Database, sql: string): number {
  const row = db.query(sql).get() as Record<string, number> | null;
  return Number(Object.values(row ?? { n: 0 })[0]);
}

const STATE_TABLES = [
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

/** Ordered digest of every row of every relevant table. Real strings count here and go nowhere. */
function stateDigest(db: Database): string {
  const hash = createHash("sha256");
  for (const table of STATE_TABLES) {
    if (!tableExists(db, table)) continue;
    hash.update(`## ${table}\n`);
    for (const row of db.query(`SELECT * FROM ${table} ORDER BY rowid`).all()) {
      hash.update(`${stable(row)}\n`);
    }
  }
  return hash.digest("hex");
}

interface FileFacts {
  sha256: string;
  version: string;
  fetchedAt: string;
  url: string;
  events: number;
  entries: number;
  dives: number;
  problems: number;
  meetSlug: string;
}

function normalizeUrl(url: string): string {
  return url.replace(/127\.0\.0\.1:\d+/, "127.0.0.1:PORT");
}

/** Per stored file: its parse record and the counts of the meet that holds its results. */
function fileFacts(db: Database): FileFacts[] {
  const link = tableExists(db, "meet_source")
    ? "JOIN meet_source ms ON ms.source_file_id = sf.id JOIN meet m ON m.id = ms.meet_id"
    : "JOIN meet m ON m.source_file_id = sf.id";
  return rows(
    db,
    `SELECT sf.id AS sha256, sf.parser_version AS version, sf.fetched_at AS fetchedAt, sf.url AS url,
            json_array_length(sf.problems) AS problems, m.slug AS meetSlug,
            (SELECT count(*) FROM event e WHERE e.meet_id = m.id) AS events,
            (SELECT count(*) FROM entry en JOIN event e ON e.id = en.event_id WHERE e.meet_id = m.id) AS entries,
            (SELECT count(*) FROM dive dv JOIN entry en ON en.id = dv.entry_id
               JOIN event e ON e.id = en.event_id WHERE e.meet_id = m.id) AS dives
     FROM source_file sf ${link} ORDER BY sf.id`,
  ).map((r) => ({
    sha256: String(r.sha256),
    version: String(r.version),
    fetchedAt: String(r.fetchedAt),
    url: String(r.url),
    events: Number(r.events),
    entries: Number(r.entries),
    dives: Number(r.dives),
    problems: Number(r.problems),
    meetSlug: String(r.meetSlug),
  }));
}

/** Identity decisions, with generated ids replaced by keys that do not change between runs. */
interface Decisions {
  divers: string[];
  aliases: string[];
  clubs: string[];
  candidates: string[];
  resolved: string[];
  resolvedRaw: string[];
  hidden: string[];
  published: string[];
}

class IdKeys {
  readonly map = new Map<string, string>();

  learn(db: Database): void {
    const aliasesByDiver = new Map<string, string[]>();
    for (const r of rows(db, "SELECT diver_id, normalized FROM diver_alias")) {
      const list = aliasesByDiver.get(String(r.diver_id)) ?? [];
      list.push(String(r.normalized));
      aliasesByDiver.set(String(r.diver_id), list);
    }
    for (const [id, names] of aliasesByDiver)
      this.map.set(id, `diver:${sha256Hex(names.sort().join("\n"))}`);
    for (const r of rows(db, "SELECT id, normalized FROM diver_alias")) {
      this.map.set(String(r.id), `alias:${sha256Hex(String(r.normalized))}`);
    }
    const aliasesByClub = new Map<string, string[]>();
    for (const r of rows(db, "SELECT club_id, normalized FROM club_alias")) {
      const list = aliasesByClub.get(String(r.club_id)) ?? [];
      list.push(String(r.normalized));
      aliasesByClub.set(String(r.club_id), list);
    }
    for (const r of rows(db, "SELECT id, code FROM club")) {
      const names = aliasesByClub.get(String(r.id)) ?? [String(r.code)];
      this.map.set(String(r.id), `club:${sha256Hex(names.sort().join("\n"))}`);
    }
  }

  key(id: string | number | null): string {
    return id === null ? "null" : (this.map.get(String(id)) ?? `unknown:${sha256Hex(String(id))}`);
  }

  /** Replaces every known id inside a text, such as a resolution key. */
  replaceIn(text: string | null): string {
    if (text === null) return "null";
    let out = text;
    for (const [id, key] of this.map) out = out.replaceAll(id, key);
    // A resolution key is a generated id of its own: only its presence can be compared.
    return out.replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      "<generated-id>",
    );
  }
}

function readDecisions(db: Database, keys: IdKeys): Decisions {
  keys.learn(db);
  const hiddenFlag = (r: Row) => String(r.hidden);
  const resolvedStatus = (r: Row) => r.status === "merged" || r.status === "rejected";
  const candidates = rows(
    db,
    "SELECT alias_a, alias_b, score, status, resolution_key FROM merge_candidate",
  ).map((r) => ({
    row: `${[keys.key(r.alias_a), keys.key(r.alias_b)].sort().join("|")}|${r.score}|${r.status}|${keys.replaceIn(
      r.resolution_key === null ? null : String(r.resolution_key),
    )}`,
    resolved: resolvedStatus(r),
  }));
  const published = tableExists(db, "meet")
    ? rows(db, "SELECT slug FROM meet WHERE published = 1 ORDER BY slug").map((r) => String(r.slug))
    : [];
  return {
    divers: rows(db, "SELECT id, display_name, hidden FROM diver")
      .map((r) => `${keys.key(r.id)}|${r.display_name}|${hiddenFlag(r)}`)
      .sort(),
    aliases: rows(db, "SELECT id, diver_id, raw_name FROM diver_alias")
      .map((r) => `${keys.key(r.id)}|${keys.key(r.diver_id)}|${r.raw_name}`)
      .sort(),
    clubs: rows(db, "SELECT id, code, name FROM club")
      .map((r) => `${keys.key(r.id)}|${r.code}|${r.name}`)
      .concat(
        rows(db, "SELECT club_id, raw_code, normalized FROM club_alias").map(
          (r) => `${keys.key(r.club_id)}|${r.raw_code}|${r.normalized}`,
        ),
      )
      .sort(),
    candidates: candidates.map((c) => c.row).sort(),
    resolved: candidates
      .filter((c) => c.resolved)
      .map((c) => c.row)
      .sort(),
    // Raw ids and resolution keys: compared inside one run, never reported.
    resolvedRaw: rows(
      db,
      "SELECT id, alias_a, alias_b, status, resolution_key FROM merge_candidate WHERE status != 'open' ORDER BY id",
    ).map((r) => stable(r)),
    hidden: rows(db, "SELECT id FROM diver WHERE hidden = 1")
      .map((r) => keys.key(r.id))
      .sort(),
    published,
  };
}

interface ProtectedTable {
  table: string;
  assertion: string;
  select: (db: Database) => string;
  key: (r: Row) => string;
}

const byId = (r: Row) => String(r.id);

/** Records an upgrade must keep as they are, in real primary-key order. */
const PROTECTED_TABLES: ProtectedTable[] = [
  {
    table: "diver",
    assertion: "rawDiverRecordsKept",
    select: () => "SELECT id, display_name, hidden FROM diver ORDER BY id",
    key: byId,
  },
  {
    table: "diver_alias",
    assertion: "rawDiverAliasRecordsKept",
    select: () => "SELECT id, diver_id, raw_name, normalized FROM diver_alias ORDER BY id",
    key: byId,
  },
  {
    table: "club",
    assertion: "rawClubRecordsKept",
    select: () => "SELECT id, code, name FROM club ORDER BY id",
    key: byId,
  },
  {
    table: "club_alias",
    assertion: "rawClubAliasRecordsKept",
    select: () => "SELECT club_id, raw_code, normalized FROM club_alias ORDER BY club_id, raw_code",
    key: (r) => `${r.club_id}|${r.raw_code}`,
  },
  {
    table: "merge_candidate",
    assertion: "rawMergeCandidateRecordsKept",
    select: () => "SELECT * FROM merge_candidate ORDER BY id",
    key: byId,
  },
  {
    // Every column except the two a re-read updates on purpose.
    table: "source_file",
    assertion: "rawSourceRecordsKept",
    select: (db) =>
      `SELECT ${rows(db, "PRAGMA table_info(source_file)")
        .map((c) => String(c.name))
        .filter((name) => name !== "parser_version" && name !== "problems")
        .join(", ")} FROM source_file ORDER BY id`,
    key: byId,
  },
];

type ProtectedRecords = Map<string, Map<string, string>>;

/** Raw records by real key. They stay in memory for one run and are never reported. */
function readProtected(db: Database): ProtectedRecords {
  const out: ProtectedRecords = new Map();
  for (const spec of PROTECTED_TABLES) {
    const records = new Map<string, string>();
    for (const r of rows(db, spec.select(db))) records.set(spec.key(r), stable(r));
    out.set(spec.table, records);
  }
  return out;
}

interface PreservationReport {
  records: number;
  newRecords: number;
  equal: boolean;
  beforeHash: string;
  afterHash: string;
}

/** The original records must all be there, unchanged; records created since are only counted. */
function comparePreserved(
  before: ProtectedRecords,
  after: ProtectedRecords,
): Record<string, PreservationReport> {
  const out: Record<string, PreservationReport> = {};
  for (const spec of PROTECTED_TABLES) {
    const was = before.get(spec.table) ?? new Map<string, string>();
    const now = after.get(spec.table) ?? new Map<string, string>();
    const beforeLines = [...was].map(([key, value]) => `${key}=${value}`);
    const afterLines = [...was.keys()].map((key) => `${key}=${now.get(key) ?? "<missing>"}`);
    out[spec.table] = {
      records: was.size,
      newRecords: [...now.keys()].filter((key) => !was.has(key)).length,
      equal: was.size > 0 && stable(beforeLines) === stable(afterLines),
      beforeHash: digestOf(beforeLines),
      afterHash: digestOf(afterLines),
    };
  }
  return out;
}

/** Digests of the stored results with generated ids replaced, for comparing runs. */
function resultsDigests(db: Database, keys: IdKeys): Record<string, string> {
  keys.learn(db);
  const hasFingerprint = rows(db, "PRAGMA table_info(meet)").some(
    (c) => c.name === "results_fingerprint",
  );
  const out: Record<string, string> = {};
  out.meets = digestOf(
    rows(
      db,
      `SELECT slug, name, city, venue, start_date, end_date, level, published, source_file_id${
        hasFingerprint ? ", results_fingerprint" : ""
      } FROM meet ORDER BY slug`,
    ).map((r) => stable(r)),
  );
  out.events = digestOf(
    rows(
      db,
      `SELECT m.slug, e.source_ordinal, e.source_line, e.title, e.sex, e.age_group, e.apparatus, e.round, e.judges
       FROM event e JOIN meet m ON m.id = e.meet_id ORDER BY m.slug, e.source_ordinal`,
    ).map((r) => stable(r)),
  );
  out.entries = digestOf(
    rows(
      db,
      `SELECT m.slug, e.source_ordinal AS event_ordinal, en.source_ordinal, en.source_line, en.group_name,
              en.club_id, en.raw_club, en.rank, en.carried_total, en.total, en.status
       FROM entry en JOIN event e ON e.id = en.event_id JOIN meet m ON m.id = e.meet_id
       ORDER BY m.slug, e.source_ordinal, en.source_ordinal`,
    ).map((r) => stable({ ...r, club_id: keys.key(r.club_id) })),
  );
  out.entryDivers = digestOf(
    rows(
      db,
      `SELECT m.slug, e.source_ordinal AS event_ordinal, en.source_ordinal AS entry_ordinal, ed.position,
              ed.alias_id, ed.diver_id, ed.raw_name
       FROM entry_diver ed JOIN entry en ON en.id = ed.entry_id JOIN event e ON e.id = en.event_id
       JOIN meet m ON m.id = e.meet_id ORDER BY m.slug, e.source_ordinal, en.source_ordinal, ed.position`,
    ).map((r) => stable({ ...r, alias_id: keys.key(r.alias_id), diver_id: keys.key(r.diver_id) })),
  );
  out.dives = digestOf(
    rows(
      db,
      `SELECT m.slug, e.source_ordinal AS event_ordinal, en.source_ordinal AS entry_ordinal, dv.*
       FROM dive dv JOIN entry en ON en.id = dv.entry_id JOIN event e ON e.id = en.event_id
       JOIN meet m ON m.id = e.meet_id ORDER BY m.slug, e.source_ordinal, en.source_ordinal, dv.round_no`,
    ).map((r) => stable({ ...r, entry_id: undefined })),
  );
  out.divers = digestOf(
    rows(db, "SELECT id, display_name, sex, hidden FROM diver")
      .map((r) => `${keys.key(r.id)}|${r.display_name}|${r.sex}|${r.hidden}`)
      .sort(),
  );
  // Every source column, including kind, status, raw key and the complete stored problems text.
  // Only the loopback port and the run-created fetch time are replaced, before hashing.
  out.sources = digestOf(
    rows(db, "SELECT * FROM source_file ORDER BY id").map((r) =>
      stable({ ...r, url: normalizeUrl(String(r.url)), fetched_at: "<run-time>" }),
    ),
  );
  if (tableExists(db, "meet_source")) {
    out.meetSources = digestOf(
      rows(
        db,
        "SELECT m.slug, ms.source_file_id FROM meet_source ms JOIN meet m ON m.id = ms.meet_id ORDER BY m.slug, ms.source_file_id",
      ).map((r) => stable(r)),
    );
  }
  return out;
}

/** Every diver shows the sex its F/M events give: one kind of sex is that sex, none or both is X. */
function derivedSexMismatches(db: Database): { checked: number; mismatches: number } {
  const divers = rows(
    db,
    `SELECT d.id, d.sex, count(DISTINCT ev.sex) AS kinds, max(ev.sex) AS only
     FROM diver d LEFT JOIN entry_diver ed ON ed.diver_id = d.id
     LEFT JOIN entry en ON en.id = ed.entry_id
     LEFT JOIN event ev ON ev.id = en.event_id AND ev.sex IN ('F', 'M')
     GROUP BY d.id`,
  );
  let mismatches = 0;
  for (const r of divers) {
    const expected = Number(r.kinds) === 1 ? String(r.only) : "X";
    if (r.sex !== expected) mismatches++;
  }
  return { checked: divers.length, mismatches };
}

// ---------------------------------------------------------------------------------------------
// CLI and admin calls
// ---------------------------------------------------------------------------------------------

interface CliLines {
  booklets: Array<{
    sha256: string;
    operation: string;
    rowsWritten: number | null;
    elapsedSeconds: number;
    problems: number;
  }>;
  candidates: Array<{ inserted: number; rowsWritten: number; elapsedSeconds: number }>;
  summary: {
    ingested: number;
    skipped: number;
    unsupported: number;
    deferred: number;
    failed: number;
    candidatesInserted: number;
  };
}

async function runCli(
  ctx: RunContext,
  name: string,
  root: string,
  args: string[],
): Promise<CliLines> {
  const result = await run(ctx, name, [process.execPath, "ingest/index.ts", ...args], root, {
    INGEST_TOKEN: ctx.token,
  });
  const lines: CliLines = {
    booklets: [],
    candidates: [],
    summary: {
      ingested: 0,
      skipped: 0,
      unsupported: 0,
      deferred: 0,
      failed: 0,
      candidatesInserted: 0,
    },
  };
  let summarySeen = false;
  for (const line of result.stdout.split("\n").filter(Boolean)) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (parsed.kind === "booklet") {
      lines.booklets.push({
        sha256: String(parsed.sha256),
        operation: String(parsed.operation ?? "inserted"),
        rowsWritten: typeof parsed.rowsWritten === "number" ? parsed.rowsWritten : null,
        elapsedSeconds: Number(parsed.elapsedSeconds ?? 0),
        problems: Number(parsed.problems ?? 0),
      });
    } else if (parsed.kind === "candidates") {
      lines.candidates.push({
        inserted: Number(parsed.inserted),
        rowsWritten: Number(parsed.rowsWritten),
        elapsedSeconds: Number(parsed.elapsedSeconds ?? 0),
      });
    } else if (typeof parsed.ingested === "number") {
      lines.summary = parsed as unknown as CliLines["summary"];
      summarySeen = true;
    }
  }
  if (result.code !== 0 || !summarySeen) {
    throw new Error(
      `CLI run ${name} failed (exit ${result.code}, summary ${summarySeen ? "seen" : "missing"})`,
    );
  }
  return lines;
}

async function getJson<T>(
  ctx: RunContext,
  url: string,
  headers: Record<string, string>,
): Promise<T> {
  const res = await localFetch(ctx, url, { headers });
  if (!res.ok) throw new Error(`GET ${new URL(url).pathname} answered ${res.status}`);
  return (await res.json()) as T;
}

interface StateFiles {
  files: Array<{ sha256: string; url: string; parser_version?: string }>;
}

// ---------------------------------------------------------------------------------------------
// One rehearsal
// ---------------------------------------------------------------------------------------------

interface BookletCost {
  sha256: string;
  operation: string;
  rowsWritten: number;
}

interface RunReport {
  reportVersion: 1;
  pass: boolean;
  parserVersion: string;
  corpus: { files: number; digest: string };
  baseline: {
    sources: number;
    meets: number;
    versions: Record<string, number>;
    cliRuns: number;
    files: Array<
      Pick<
        FileFacts,
        | "sha256"
        | "version"
        | "url"
        | "fetchedAt"
        | "events"
        | "entries"
        | "dives"
        | "problems"
        | "meetSlug"
      >
    >;
    totals: { events: number; entries: number; dives: number; problems: number };
    results: Record<string, string>;
  };
  decisions: {
    sampleHidden: number;
    sampleMerged: number;
    sampleRejected: number;
    publishedBefore: string[];
    publishedAfter: string[];
    before: Record<string, string>;
    after: Record<string, string>;
    added: { divers: number; aliases: number; clubs: number };
  };
  upgrade: {
    invocations: Array<{
      booklets: BookletCost[];
      candidateRowsWritten: number;
      summary: CliLines["summary"];
    }>;
    bookletRowsWritten: number;
    candidateRowsWritten: number;
    totalRowsWritten: number;
    largestSingleFileRowsWritten: number;
    migrationApplied: string[];
    sourceFetchesDuringUpgrade: number;
    storedFileReads: number;
    rawUploads: number;
    meetsBefore: number;
    meetsAfter: number;
    sourcesAfter: number;
    versionsAfter: Record<string, number>;
    files: Array<
      Pick<
        FileFacts,
        | "sha256"
        | "version"
        | "fetchedAt"
        | "url"
        | "events"
        | "entries"
        | "dives"
        | "problems"
        | "meetSlug"
      > & {
        before: { events: number; entries: number; dives: number; problems: number };
      }
    >;
    totalsBefore: { events: number; entries: number; dives: number; problems: number };
    totalsAfter: { events: number; entries: number; dives: number; problems: number };
    results: Record<string, string>;
    derivedSex: { checked: number; mismatches: number };
  };
  noop: {
    summary: CliLines["summary"];
    requests: Record<string, number>;
    stateDigestEqual: boolean;
  };
  rawPreservation: Record<string, PreservationReport>;
  workerLogs: { files: number; errorRecords: number; uncaughtRecords: number };
  assertions: Record<string, boolean>;
  timing: {
    startedAt: string;
    finishedAt: string;
    totalSeconds: number;
    baselineSeconds: number;
    upgradeSeconds: number;
    noopSeconds: number;
    perFileSeconds: Record<string, number>;
    perInvocationSeconds: number[];
  };
}

const sumCounts = (
  files: Array<{ events: number; entries: number; dives: number; problems: number }>,
) => ({
  events: files.reduce((n, f) => n + f.events, 0),
  entries: files.reduce((n, f) => n + f.entries, 0),
  dives: files.reduce((n, f) => n + f.dives, 0),
  problems: files.reduce((n, f) => n + f.problems, 0),
});

function countBy(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

async function rehearse(
  opts: Options,
  entries: ManifestEntry[],
  parsed: Map<string, ParsedFacts>,
  index: number,
): Promise<RunReport> {
  const dir = join(opts.output, `run-${index}`);
  try {
    await stat(dir);
    throw new Error(`Run directory already exists: run-${index}`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Run directory")) throw err;
  }
  const work = join(dir, "work");
  const ctx: RunContext = {
    dir,
    work,
    home: join(work, "home"),
    private: join(work, "private"),
    token: `rehearsal-${crypto.randomUUID()}`,
    children: [],
    workerLogs: [],
  };
  await mkdir(ctx.home, { recursive: true });
  await mkdir(ctx.private, { recursive: true });
  const persist = join(work, "persist");
  if (!resolve(persist).startsWith(`${opts.output}${sep}`))
    throw new Error("Persist path must stay under the output directory");
  await mkdir(persist, { recursive: true });

  const assertions: Record<string, boolean> = {};
  const check = (name: string, ok: boolean) => {
    assertions[name] = ok;
  };
  const startedAt = new Date();
  const t0 = performance.now();
  const seconds = (since: number) => Math.round(performance.now() - since) / 1000;
  let db: Database | undefined;
  let finished: RunReport | undefined;
  let cleanupFailure: string | undefined;

  try {
    // Sources: the Base tree, and the branch tree at HEAD.
    const head = await git(["rev-parse", "HEAD"]);
    await git(["cat-file", "-e", `${BASE_SHA}^{commit}`]);
    await git(["merge-base", "--is-ancestor", BASE_SHA, head]);
    const baseRoot = join(work, "baseline");
    const branchRoot = join(work, "branch");
    await exportTree(ctx, BASE_SHA, baseRoot);
    await exportTree(ctx, head, branchRoot);
    const baseMigrations = (await readdir(join(baseRoot, "db", "migrations"))).sort();
    check(
      "baselineOwnsMigrations0001And0002",
      baseMigrations.join(",") === "0001_booklet_store.sql,0002_meet_published.sql",
    );

    const pdfs = new Map<string, Uint8Array>();
    for (const e of entries) pdfs.set(e.sha256, new Uint8Array(await readFile(resolve(e.pdfPath))));
    const source = startSourceServer(ctx, entries, pdfs);
    const owner = "owner@example.invalid";
    const jwt = await startJwtIssuer(ctx, "rehearsal-aud", owner);
    const settings: WorkerSettings = {
      accessIssuer: jwt.issuer,
      accessAud: "rehearsal-aud",
      ownerEmail: owner,
    };
    const workerPort = await freePort();
    const proxy = startProxy(ctx, workerPort);
    const api = `http://${LOOPBACK}:${proxy.port}`;
    const sourcePage = `http://${LOOPBACK}:${source.port}/source`;
    const tokenHeader = { authorization: `Bearer ${ctx.token}` };
    const keys = new IdKeys();

    // 1. Baseline: Base migrations and Worker, the original CLI and parser, parser 1.0.0.
    const baselineStart = performance.now();
    await applyMigrations(ctx, "migrate-baseline", baseRoot, persist);
    await startWorker(ctx, "worker-baseline", baseRoot, persist, workerPort, settings);
    const workerChild = ctx.children.length - 1;
    db = await openDb(persist);

    let cliRuns = 0;
    for (; cliRuns < 12; ) {
      const state = await getJson<StateFiles>(ctx, `${api}/api/ingest/state`, tokenHeader);
      if (state.files.length >= entries.length) break;
      await runCli(ctx, `baseline-cli-${cliRuns}`, baseRoot, [
        "--local",
        "--api-url",
        api,
        "--source-page",
        sourcePage,
      ]);
      cliRuns++;
    }
    const baseState = await getJson<StateFiles>(ctx, `${api}/api/ingest/state`, tokenHeader);
    check(
      "baselineStateHashesEqualManifest",
      stable(baseState.files.map((f) => f.sha256).sort()) === stable(entries.map((e) => e.sha256)),
    );
    const baseFacts = fileFacts(db);
    const baselineVersions = countBy(baseFacts.map((f) => f.version));
    check(
      "baselineSources26",
      baseFacts.length === CORPUS_SIZE &&
        scalar(db, "SELECT count(*) FROM source_file") === CORPUS_SIZE,
    );
    const baselineMeets = scalar(db, "SELECT count(*) FROM meet");
    check("baselineMeets26", baselineMeets === CORPUS_SIZE);
    check("baselineAllVersion100", baselineVersions[BASELINE_VERSION] === CORPUS_SIZE);
    check("baselineNoMeetSourceTable", !tableExists(db, "meet_source"));
    const baselineSeconds = seconds(baselineStart);

    // 2. Sample decisions, made through the real local admin routes.
    const fetchedAtOf = new Map(baseFacts.map((f) => [f.sha256, f.fetchedAt]));
    const groups = new Map<string, string[]>();
    for (const e of entries) {
      const fp = parsed.get(e.sha256)?.fingerprint ?? "";
      groups.set(fp, [...(groups.get(fp) ?? []), e.sha256]);
    }
    const duplicateGroups = [...groups.values()].filter((g) => g.length > 1);
    check(
      "oneDuplicateGroupOfTwo",
      duplicateGroups.length === 1 && duplicateGroups[0].length === 2,
    );
    const survivorOf = new Map<string, string>();
    for (const e of entries) survivorOf.set(e.sha256, e.sha256);
    let laterDuplicate: string | undefined;
    for (const group of duplicateGroups) {
      const byTime = [...group].sort((a, b) => {
        const ta = Date.parse(fetchedAtOf.get(a) ?? "");
        const tb = Date.parse(fetchedAtOf.get(b) ?? "");
        return ta === tb ? (a < b ? -1 : 1) : ta - tb;
      });
      for (const sha of byTime) survivorOf.set(sha, byTime[0]);
      laterDuplicate = byTime[byTime.length - 1];
    }
    const expectedMeetsAfter = new Set(survivorOf.values()).size;

    const synchroDivers = new Set(
      rows(db, "SELECT DISTINCT diver_id FROM entry_diver WHERE position = 1").map((r) =>
        String(r.diver_id),
      ),
    );
    const eligible = rows(
      db,
      `SELECT da.id AS alias_id, da.diver_id, da.normalized FROM diver_alias da
       WHERE da.diver_id IN (SELECT diver_id FROM entry_diver)`,
    )
      .filter((r) => !synchroDivers.has(String(r.diver_id)))
      .sort((a, b) => {
        const ka = sha256Hex(String(a.normalized));
        const kb = sha256Hex(String(b.normalized));
        return ka < kb ? -1 : 1;
      });
    const chosen: Row[] = [];
    for (const r of eligible) {
      if (chosen.length === 4) break;
      if (chosen.some((c) => c.diver_id === r.diver_id)) continue;
      chosen.push(r);
    }
    check("fourDistinctDiversChosen", chosen.length === 4);
    const sharesEntry = (a: Row, b: Row) =>
      scalar(
        db as Database,
        `SELECT count(*) FROM entry_diver x JOIN entry_diver y ON x.entry_id = y.entry_id
         WHERE x.diver_id = '${String(a.diver_id)}' AND y.diver_id = '${String(b.diver_id)}'`,
      ) > 0;
    check(
      "pairsShareNoEntry",
      !sharesEntry(chosen[0], chosen[1]) && !sharesEntry(chosen[2], chosen[3]),
    );
    const pair = (a: Row, b: Row) =>
      String(a.alias_id) < String(b.alias_id)
        ? { aliasA: String(a.alias_id), aliasB: String(b.alias_id), score: 1 }
        : { aliasA: String(b.alias_id), aliasB: String(a.alias_id), score: 1 };
    const pairs = [pair(chosen[0], chosen[1]), pair(chosen[2], chosen[3])];
    const seed = await localFetch(ctx, `${api}/api/ingest/candidates`, {
      method: "POST",
      headers: { ...tokenHeader, "content-type": "application/json" },
      body: JSON.stringify({ candidates: pairs }),
    });
    check("sampleCandidatesSeeded", seed.ok);
    const adminHeaders = async (): Promise<Record<string, string>> => ({
      "cf-access-jwt-assertion": await jwt.sign(),
      "content-type": "application/json",
      origin: api,
    });
    const admin = await getJson<{
      candidates: Array<{ id: string; aliasA: { id: string }; aliasB: { id: string } }>;
    }>(ctx, `${api}/admin/api/state`, await adminHeaders());
    const candidateOf = (p: { aliasA: string; aliasB: string }) =>
      admin.candidates.find((c) => c.aliasA.id === p.aliasA && c.aliasB.id === p.aliasB)?.id;
    const [mergeId, rejectId] = [candidateOf(pairs[0]), candidateOf(pairs[1])];
    check("sampleCandidatesOpen", mergeId !== undefined && rejectId !== undefined);
    let adminOk = true;
    const post = async (path: string, body: unknown): Promise<void> => {
      const res = await localFetch(ctx, `${api}${path}`, {
        method: "POST",
        headers: await adminHeaders(),
        body: JSON.stringify(body),
      });
      if (!res.ok) adminOk = false;
    };
    if (mergeId !== undefined && rejectId !== undefined) {
      await post(`/admin/api/candidates/${mergeId}/merge`, {
        keepDiverId: String(chosen[0].diver_id),
      });
      await post(`/admin/api/candidates/${rejectId}/reject`, {});
      await post(`/admin/api/divers/${String(chosen[0].diver_id)}/hide`, {});
    }
    const otherSources = entries
      .map((e) => e.sha256)
      .filter((s) => !duplicateGroups.flat().includes(s));
    const toPublish = [laterDuplicate as string, otherSources[0], otherSources[1]];
    for (const sha of toPublish) await post(`/admin/api/meets/${sha}/publish`, { published: true });
    check("sampleDecisionsApplied", adminOk && laterDuplicate !== undefined);
    // The baseline Worker stops first: its private database is seeded and read at rest.
    await stopChild(ctx, workerChild);
    db.close();
    db = await seedMeetRecords(persist);
    const meetRowsBefore = rows(db, "SELECT id, slug, city, level FROM meet ORDER BY id");
    check(
      "baselineMeetsSeeded",
      meetRowsBefore.length === baselineMeets &&
        meetRowsBefore.every(
          (r) => r.city === `REHEARSAL CITY ${r.slug}` && r.level === `REHEARSAL LEVEL ${r.slug}`,
        ),
    );
    // The sample state must be what the decisions claim before it becomes the baseline.
    const sampleMerged = rows(db, "SELECT id FROM merge_candidate WHERE status = 'merged'");
    const sampleRejected = rows(db, "SELECT id FROM merge_candidate WHERE status = 'rejected'");
    const sampleHidden = rows(db, "SELECT id FROM diver WHERE hidden = 1");
    check(
      "sampleMergeCandidateMerged",
      mergeId !== undefined && sampleMerged.length === 1 && sampleMerged[0].id === mergeId,
    );
    check(
      "sampleRejectCandidateRejected",
      rejectId !== undefined && sampleRejected.length === 1 && sampleRejected[0].id === rejectId,
    );
    check(
      "sampleHiddenIsTheKeptMergedDiver",
      sampleHidden.length === 1 && sampleHidden[0].id === String(chosen[0].diver_id),
    );
    const discardedDiverId = String(chosen[1].diver_id);
    check(
      "sampleDiscardedDiverRemovedByMerge",
      rows(db, "SELECT id FROM diver WHERE id = ?", discardedDiverId).length === 0,
    );
    check(
      "sampleCountsAreOneMergedOneRejectedOneHidden",
      sampleMerged.length === 1 && sampleRejected.length === 1 && sampleHidden.length === 1,
    );
    const decisionsBefore = readDecisions(db, keys);
    const resultsBefore = resultsDigests(db, keys);
    check("oneMergedOneRejected", decisionsBefore.resolved.length === 2);
    check("oneHiddenDiver", decisionsBefore.hidden.length === 1);
    check("threeMeetsPublished", decisionsBefore.published.length === 3);
    const factsBefore = fileFacts(db);
    const filesBefore = new Map(factsBefore.map((f) => [f.sha256, f]));
    const protectedBefore = readProtected(db);

    // 3. Upgrade the same local state in place.
    db.close();
    const migrationOutput = await applyMigrations(ctx, "migrate-branch", branchRoot, persist);
    const applied = [
      "0001_booklet_store.sql",
      "0002_meet_published.sql",
      "0003_results_fingerprint.sql",
    ];
    const migrationApplied = applied.filter((name) => migrationOutput.includes(name));
    // The table lists every migration; 0003 and later are new for this database.
    check("migration0003Applied", migrationOutput.includes("0003_results_fingerprint.sql"));
    await startWorker(ctx, "worker-branch", branchRoot, persist, workerPort, settings);
    const branchChild = ctx.children.length - 1;
    db = await openDb(persist);
    const branchMigrations = (await readdir(join(branchRoot, "db", "migrations"))).filter((name) =>
      name.endsWith(".sql"),
    ).length;
    check(
      "branchMigrationsCompleteAfterUpgrade",
      scalar(db, "SELECT count(*) FROM d1_migrations") === branchMigrations,
    );
    check("meetSourceBackfilled", scalar(db, "SELECT count(*) FROM meet_source") === CORPUS_SIZE);

    const upgradeStart = performance.now();
    const sourceHitsBefore = countOf(source.counter, /^(index|pdf|other)$/);
    proxy.counter.hits.clear();
    const invocations: RunReport["upgrade"]["invocations"] = [];
    const perFileSeconds: Record<string, number> = {};
    const perInvocationSeconds: number[] = [];
    const costs: BookletCost[] = [];
    let unknownCost = false;
    let failedFiles = 0;
    for (let i = 0; i < CORPUS_SIZE + 4; i++) {
      const state = await getJson<StateFiles>(ctx, `${api}/api/ingest/state`, tokenHeader);
      if (
        state.files.every(
          (f) =>
            f.parser_version !== undefined &&
            compareParserVersions(f.parser_version, BOOKLET_PARSER_VERSION) >= 0,
        )
      )
        break;
      const t = performance.now();
      // Room for one booklet's ceiling: each invocation re-reads one file, so its cost is measured.
      const lines = await runCli(ctx, `reread-${i}`, branchRoot, [
        "--local",
        "--reread",
        "--api-url",
        api,
        "--max-rows",
        String(BOOKLET_ROW_CEILING),
      ]);
      perInvocationSeconds.push(seconds(t));
      failedFiles += lines.summary.failed;
      const booklets: BookletCost[] = [];
      for (const b of lines.booklets) {
        perFileSeconds[b.sha256] = b.elapsedSeconds;
        if (b.rowsWritten === null || b.operation === "skipped") unknownCost = true;
        booklets.push({
          sha256: b.sha256,
          operation: b.operation,
          rowsWritten: b.rowsWritten ?? 0,
        });
      }
      costs.push(...booklets);
      invocations.push({
        booklets,
        candidateRowsWritten: lines.candidates.reduce((n, c) => n + c.rowsWritten, 0),
        summary: lines.summary,
      });
    }
    const upgradeSeconds = seconds(upgradeStart);
    check("noUnknownRowCost", !unknownCost);
    check(
      "noFailedOrDeferredFile",
      failedFiles === 0 && invocations.at(-1)?.summary.deferred === 0,
    );
    const afterState = await getJson<StateFiles>(ctx, `${api}/api/ingest/state`, tokenHeader);
    check(
      "allFilesCurrent",
      afterState.files.length === CORPUS_SIZE &&
        afterState.files.every((f) => f.parser_version === BOOKLET_PARSER_VERSION),
    );
    const sourceFetches = countOf(source.counter, /^(index|pdf|other)$/) - sourceHitsBefore;
    const storedReads = countOf(proxy.counter, /^GET \/api\/ingest\/raw\/<sha>$/);
    const rawUploads = countOf(proxy.counter, /^PUT \/api\/ingest\/raw\//);
    check("noSourceSiteRequest", sourceFetches === 0);
    check("noRawUpload", rawUploads === 0);
    check("oneStoredReadPerFile", storedReads === CORPUS_SIZE);
    check("oneBookletPostPerFile", countOf(proxy.counter, /^POST \/api\/ingest$/) === CORPUS_SIZE);
    check(
      "everyFileReread",
      costs.length === CORPUS_SIZE && new Set(costs.map((c) => c.sha256)).size === CORPUS_SIZE,
    );

    // 4. What the upgrade left behind.
    const factsAfter = fileFacts(db);
    const versionsAfter = countBy(factsAfter.map((f) => f.version));
    const meetsAfter = scalar(db, "SELECT count(*) FROM meet");
    check("sources26After", scalar(db, "SELECT count(*) FROM source_file") === CORPUS_SIZE);
    check("meets25After", meetsAfter === expectedMeetsAfter && meetsAfter === CORPUS_SIZE - 1);
    check("meetSourceKeeps26", scalar(db, "SELECT count(*) FROM meet_source") === CORPUS_SIZE);
    check("allVersion110", versionsAfter[BOOKLET_PARSER_VERSION] === CORPUS_SIZE);
    check(
      "originalFetchedAtAndUrlKept",
      factsAfter.every((f) => {
        const before = filesBefore.get(f.sha256);
        return before !== undefined && before.fetchedAt === f.fetchedAt && before.url === f.url;
      }),
    );
    check(
      "canonicalSlugIsEarliestFile",
      factsAfter.every((f) => f.meetSlug === survivorOf.get(f.sha256)),
    );
    check(
      "countsMatchIndependentParse",
      factsAfter.every((f) => {
        const p = parsed.get(f.sha256);
        return (
          p !== undefined &&
          p.events === f.events &&
          p.entries === f.entries &&
          p.dives === f.dives &&
          p.problems === f.problems
        );
      }),
    );
    check(
      "meetFingerprintsMatchIndependentParse",
      rows(db, "SELECT m.slug, m.results_fingerprint AS fp FROM meet m").every(
        (r) => parsed.get(String(r.slug))?.fingerprint === r.fp,
      ),
    );
    const decisionsAfter = readDecisions(db, keys);
    const subset = (before: string[], after: string[]) =>
      before.every((row) => after.includes(row));
    check("diverIdentitiesKept", subset(decisionsBefore.divers, decisionsAfter.divers));
    check("aliasesKept", subset(decisionsBefore.aliases, decisionsAfter.aliases));
    check("clubsKept", subset(decisionsBefore.clubs, decisionsAfter.clubs));
    check("everyCandidateKept", subset(decisionsBefore.candidates, decisionsAfter.candidates));
    check(
      "mergedAndRejectedKept",
      stable(decisionsBefore.resolvedRaw) === stable(decisionsAfter.resolvedRaw),
    );
    check("hiddenFlagKept", stable(decisionsBefore.hidden) === stable(decisionsAfter.hidden));
    const expectedPublished = [
      ...new Set(toPublish.map((s) => survivorOf.get(s) as string)),
    ].sort();
    check("publicationIsTheUnion", stable(decisionsAfter.published) === stable(expectedPublished));
    check(
      "noRecreatedDiscardedIdentity",
      rows(db, "SELECT id FROM diver WHERE id = ?", discardedDiverId).length === 0 &&
        rows(db, "SELECT id FROM diver_alias WHERE diver_id = ?", discardedDiverId).length === 0 &&
        decisionsAfter.aliases.length === decisionsBefore.aliases.length &&
        decisionsAfter.divers.length === decisionsBefore.divers.length,
    );
    const survivorSlugs = new Set(survivorOf.values());
    const survivorsBefore = meetRowsBefore.filter((r) => survivorSlugs.has(String(r.slug)));
    const meetRowsAfter = new Map(
      rows(db, "SELECT id, slug, city, level FROM meet").map((r) => [String(r.id), stable(r)]),
    );
    check(
      "survivingMeetsKeepIdSlugCityLevel",
      survivorsBefore.length === expectedMeetsAfter &&
        survivorsBefore.every((r) => meetRowsAfter.get(String(r.id)) === stable(r)),
    );
    check(
      "discardedMeetsRemoved",
      meetRowsBefore
        .filter((r) => !survivorSlugs.has(String(r.slug)))
        .every((r) => !meetRowsAfter.has(String(r.id))),
    );
    const rawPreservation = comparePreserved(protectedBefore, readProtected(db));
    for (const spec of PROTECTED_TABLES) check(spec.assertion, rawPreservation[spec.table].equal);
    const sex = derivedSexMismatches(db);
    check(
      "derivedSexMatchesEvidence",
      sex.mismatches === 0 && sex.checked === scalar(db, "SELECT count(*) FROM diver"),
    );
    const resultsAfter = resultsDigests(db, keys);

    const bookletRows = costs.reduce((n, c) => n + c.rowsWritten, 0);
    const candidateRows = invocations.reduce((n, inv) => n + inv.candidateRowsWritten, 0);
    const largest = Math.max(
      ...invocations.map(
        (inv) => inv.booklets.reduce((n, b) => n + b.rowsWritten, 0) + inv.candidateRowsWritten,
      ),
    );
    check("largestSingleFileBelowDailyLimit", largest < DAILY_INGEST_ROW_BUDGET);

    // 5. A second re-read changes nothing.
    const digestBefore = stateDigest(db);
    proxy.counter.hits.clear();
    const noopStart = performance.now();
    const noop = await runCli(ctx, "reread-noop", branchRoot, [
      "--local",
      "--reread",
      "--api-url",
      api,
    ]);
    const noopSeconds = seconds(noopStart);
    const noopRequests = Object.fromEntries(proxy.counter.hits);
    const digestAfter = stateDigest(db);
    check(
      "secondRereadAllZero",
      noop.summary.ingested === 0 &&
        noop.summary.deferred === 0 &&
        noop.summary.failed === 0 &&
        noop.summary.candidatesInserted === 0 &&
        noop.summary.skipped === CORPUS_SIZE &&
        noop.booklets.length === 0 &&
        noop.candidates.length === 0,
    );
    check(
      "secondRereadReadsStateOnly",
      stable(noopRequests) === stable({ "GET /api/ingest/state": 1 }),
    );
    check("secondRereadStateDigestEqual", digestBefore === digestAfter);
    check(
      "noSourceSiteRequestAfterNoop",
      countOf(source.counter, /^(index|pdf|other)$/) === sourceHitsBefore,
    );

    // 6. Stop the branch Worker, then read both Workers' complete logs before accepting the run.
    await stopChild(ctx, branchChild);
    const workerLogs = await workerLogErrors(ctx);
    check(
      "zeroWorkerErrors",
      workerLogs.files === 4 && workerLogs.errorRecords === 0 && workerLogs.uncaughtRecords === 0,
    );

    // Reports hold counts and hashes only.
    const baselineFiles = baseFacts.map(
      ({ sha256, version, url, fetchedAt, events, entries: e, dives, problems, meetSlug }) => ({
        sha256,
        version,
        url: normalizeUrl(url),
        fetchedAt,
        events,
        entries: e,
        dives,
        problems,
        meetSlug,
      }),
    );
    const report: RunReport = {
      reportVersion: 1,
      pass: false,
      parserVersion: BOOKLET_PARSER_VERSION,
      corpus: { files: CORPUS_SIZE, digest: CORPUS_DIGEST },
      baseline: {
        sources: baseFacts.length,
        meets: baselineMeets,
        versions: baselineVersions,
        cliRuns,
        files: baselineFiles,
        totals: sumCounts(baseFacts),
        results: resultsBefore,
      },
      decisions: {
        sampleHidden: sampleHidden.length,
        sampleMerged: sampleMerged.length,
        sampleRejected: sampleRejected.length,
        publishedBefore: [...decisionsBefore.published].sort(),
        publishedAfter: decisionsAfter.published,
        before: {
          divers: digestOf(decisionsBefore.divers),
          aliases: digestOf(decisionsBefore.aliases),
          clubs: digestOf(decisionsBefore.clubs),
          candidates: digestOf(decisionsBefore.candidates),
          resolved: digestOf(decisionsBefore.resolved),
        },
        after: {
          divers: digestOf(decisionsAfter.divers),
          aliases: digestOf(decisionsAfter.aliases),
          clubs: digestOf(decisionsAfter.clubs),
          candidates: digestOf(decisionsAfter.candidates),
          resolved: digestOf(decisionsAfter.resolved),
        },
        added: {
          divers: decisionsAfter.divers.length - decisionsBefore.divers.length,
          aliases: decisionsAfter.aliases.length - decisionsBefore.aliases.length,
          clubs: decisionsAfter.clubs.length - decisionsBefore.clubs.length,
        },
      },
      upgrade: {
        invocations,
        bookletRowsWritten: bookletRows,
        candidateRowsWritten: candidateRows,
        totalRowsWritten: bookletRows + candidateRows,
        largestSingleFileRowsWritten: largest,
        migrationApplied,
        sourceFetchesDuringUpgrade: sourceFetches,
        storedFileReads: storedReads,
        rawUploads,
        meetsBefore: meetRowsBefore.length,
        meetsAfter,
        sourcesAfter: factsAfter.length,
        versionsAfter,
        files: factsAfter.map((f) => {
          const before = filesBefore.get(f.sha256);
          return {
            sha256: f.sha256,
            version: f.version,
            fetchedAt: f.fetchedAt,
            url: normalizeUrl(f.url),
            events: f.events,
            entries: f.entries,
            dives: f.dives,
            problems: f.problems,
            meetSlug: f.meetSlug,
            before: {
              events: before?.events ?? -1,
              entries: before?.entries ?? -1,
              dives: before?.dives ?? -1,
              problems: before?.problems ?? -1,
            },
          };
        }),
        totalsBefore: sumCounts(factsBefore),
        // Aggregate totals count the merged meet once.
        totalsAfter: {
          ...sumCounts(
            [...new Map(factsAfter.map((f) => [f.meetSlug, f])).values()].map((f) => ({
              ...f,
              problems: 0,
            })),
          ),
          problems: factsAfter.reduce((n, f) => n + f.problems, 0),
        },
        results: resultsAfter,
        derivedSex: sex,
      },
      noop: {
        summary: noop.summary,
        requests: noopRequests,
        stateDigestEqual: digestBefore === digestAfter,
      },
      rawPreservation,
      workerLogs,
      assertions,
      timing: {
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        totalSeconds: seconds(t0),
        baselineSeconds,
        upgradeSeconds,
        noopSeconds,
        perFileSeconds,
        perInvocationSeconds,
      },
    };
    report.pass = Object.values(assertions).every(Boolean);
    finished = report;
  } finally {
    db?.close();
    // Every child gets its stop, whatever happened to the others; a failed stop is kept.
    for (const child of [...ctx.children].reverse()) {
      try {
        await child.stop();
      } catch (err) {
        cleanupFailure ??= err instanceof Error ? err.message : String(err);
      }
    }
    // Real PDFs, extracted text, databases and logs do not outlive the run.
    try {
      await rm(work, { recursive: true, force: true });
    } catch (err) {
      cleanupFailure ??= err instanceof Error ? err.message : String(err);
    }
  }
  if (cleanupFailure !== undefined) throw new Error(`Cleanup failed: ${cleanupFailure}`);
  if (finished === undefined) throw new Error("Rehearsal produced no report");
  return finished;
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

/**
 * The report without anything that varies between runs: times, run-created timestamps and the hashes
 * of raw records, which hold generated ids and local ports and are only compared inside one run.
 */
function normalizedReport(report: RunReport): unknown {
  const { timing: _timing, rawPreservation, ...rest } = report;
  const preservation = Object.fromEntries(
    Object.entries(rawPreservation).map(([table, { beforeHash: _b, afterHash: _a, ...kept }]) => [
      table,
      kept,
    ]),
  );
  const text = stable({ ...rest, rawPreservation: preservation });
  // Run-created timestamps (fetchedAt of the baseline load) differ per run; their order does not.
  return JSON.parse(text.replace(/"fetchedAt":"[^"]*"/g, '"fetchedAt":"<run-time>"'));
}

function renderMarkdown(report: RunReport, digest: string): string {
  const t = report.upgrade;
  const lines: string[] = [];
  lines.push(`# R2 rehearsal: ${report.pass ? "PASS" : "FAIL"}`);
  lines.push("");
  lines.push(`Normalized report digest: \`${digest}\``);
  lines.push(`Parser version after upgrade: \`${report.parserVersion}\``);
  lines.push("");
  lines.push("| | Before | After |");
  lines.push("|---|---|---|");
  lines.push(`| Source files | ${report.baseline.sources} | ${t.sourcesAfter} |`);
  lines.push(`| Meets | ${t.meetsBefore} | ${t.meetsAfter} |`);
  lines.push(
    `| Events (files counted once each) | ${t.totalsBefore.events} | ${t.totalsAfter.events} |`,
  );
  lines.push(`| Entries | ${t.totalsBefore.entries} | ${t.totalsAfter.entries} |`);
  lines.push(`| Dives | ${t.totalsBefore.dives} | ${t.totalsAfter.dives} |`);
  lines.push(
    `| Parser problems (sum over files) | ${t.totalsBefore.problems} | ${t.totalsAfter.problems} |`,
  );
  lines.push("");
  lines.push("## D1 rows written by the upgrade");
  lines.push("");
  lines.push(`- Booklet batches: ${t.bookletRowsWritten}`);
  lines.push(`- Candidate reconciliation: ${t.candidateRowsWritten}`);
  lines.push(`- Total: ${t.totalRowsWritten}`);
  lines.push(
    `- Largest single file with its reconciliation: ${t.largestSingleFileRowsWritten} (the nightly writes at most ${DAILY_INGEST_ROW_BUDGET} a UTC day)`,
  );
  lines.push("");
  lines.push("## Timing");
  lines.push("");
  lines.push(`- Baseline load: ${report.timing.baselineSeconds} s`);
  lines.push(`- Upgrade: ${report.timing.upgradeSeconds} s over ${t.invocations.length} CLI runs`);
  lines.push(`- Second re-read: ${report.timing.noopSeconds} s`);
  lines.push(
    `- Whole run: ${report.timing.totalSeconds} s (${report.timing.startedAt} to ${report.timing.finishedAt})`,
  );
  lines.push("");
  lines.push("## Per file");
  lines.push("");
  lines.push(
    "| File | Operation | Rows written | Seconds | Events | Entries | Dives | Problems before | after |",
  );
  lines.push("|---|---|---|---|---|---|---|---|---|");
  const cost = new Map(t.invocations.flatMap((inv) => inv.booklets).map((b) => [b.sha256, b]));
  for (const f of t.files) {
    const c = cost.get(f.sha256);
    lines.push(
      `| \`${f.sha256.slice(0, 12)}\` | ${c?.operation ?? "?"} | ${c?.rowsWritten ?? "?"} | ${report.timing.perFileSeconds[f.sha256] ?? "?"} | ${f.events} | ${f.entries} | ${f.dives} | ${f.before.problems} | ${f.problems} |`,
    );
  }
  lines.push("");
  lines.push("## Raw record preservation (inside this run)");
  lines.push("");
  lines.push("| Table | Original records | New records | Original records unchanged |");
  lines.push("|---|---|---|---|");
  for (const [table, p] of Object.entries(report.rawPreservation))
    lines.push(`| ${table} | ${p.records} | ${p.newRecords} | ${p.equal ? "true" : "FALSE"} |`);
  lines.push("");
  lines.push(
    `Derived sex: ${t.derivedSex.checked} divers checked, ${t.derivedSex.mismatches} mismatches.`,
  );
  lines.push("");
  lines.push(
    `Worker logs: ${report.workerLogs.files} private log files read, ${report.workerLogs.errorRecords} error records, ${report.workerLogs.uncaughtRecords} uncaught-exception records.`,
  );
  lines.push("");
  lines.push("## Assertions");
  lines.push("");
  lines.push("| Assertion | Result |");
  lines.push("|---|---|");
  for (const [name, ok] of Object.entries(report.assertions))
    lines.push(`| ${name} | ${ok ? "true" : "FALSE"} |`);
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const entries = await loadManifest(opts.manifest);
  const parsed = await parseCorpus(entries);
  await mkdir(opts.output, { recursive: true });

  const digests: string[] = [];
  const reports: RunReport[] = [];
  let allPass = true;
  for (let n = 1; n <= opts.runs; n++) {
    const report = await rehearse(opts, entries, parsed, n);
    const digest = sha256Hex(stable(normalizedReport(report)));
    digests.push(digest);
    reports.push(report);
    allPass = allPass && report.pass;
    const dir = join(opts.output, `run-${n}`);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "report.json"),
      `${JSON.stringify({ ...report, normalizedDigest: digest }, null, 2)}\n`,
    );
    await writeFile(join(dir, "report.md"), renderMarkdown(report, digest));
    console.log(`run ${n}: ${report.pass ? "PASS" : "FAIL"} digest=${digest}`);
  }

  const identical = new Set(digests).size === 1;
  const baselineIdentical =
    new Set(
      reports.map((r) =>
        stable(r.baseline.files.map((f) => [f.sha256, f.events, f.entries, f.dives, f.problems])),
      ),
    ).size === 1;
  const pass = allPass && identical && baselineIdentical && reports.length === opts.runs;
  const aggregate = {
    pass,
    runs: reports.length,
    normalizedDigests: digests,
    allDigestsEqual: identical,
    baselineCountsEqual: baselineIdentical,
    totalRowsWritten: reports.map((r) => r.upgrade.totalRowsWritten),
    totalSeconds: reports.map((r) => r.timing.totalSeconds),
  };
  await writeFile(join(opts.output, "aggregate.json"), `${JSON.stringify(aggregate, null, 2)}\n`);
  const md = [
    `# R2 rehearsal aggregate: ${pass ? "PASS" : "FAIL"}`,
    "",
    `Runs: ${reports.length}. Normalized report digests equal: ${identical}. Baseline counts equal: ${baselineIdentical}.`,
    "",
    "| Run | Result | Normalized digest | Rows written by upgrade | Seconds |",
    "|---|---|---|---|---|",
    ...reports.map(
      (r, i) =>
        `| ${i + 1} | ${r.pass ? "PASS" : "FAIL"} | \`${digests[i]}\` | ${r.upgrade.totalRowsWritten} | ${r.timing.totalSeconds} |`,
    ),
    "",
  ].join("\n");
  await writeFile(join(opts.output, "aggregate.md"), md);
  console.log(`aggregate: ${pass ? "PASS" : "FAIL"}`);
  if (!pass) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
