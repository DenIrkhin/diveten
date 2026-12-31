// Runs the real Worker on Cloudflare's local stack, so new booklets can be checked in the app
// (public pages and /admin) before anything reaches Cloudflare.
//
//   bun run dev:local                    serve the local data in .wrangler/state
//   bun run dev:local --fresh            delete .wrangler/state first: empty local D1 and R2
//   bun run dev:local --load             also load every booklet on the source pages with the real
//                                        ingest CLI; PDFs cached by SHA-256 in temp/dev-local/pdfs/
//   bun run dev:local --pdf-dir <dir>    load the PDFs in <dir> instead; no network
//
// The Worker's ingest token is random for each run. Set DEV_LOCAL_INGEST_TOKEN to choose it, for
// example to call the nightly's publish step against http://127.0.0.1:8787.
//
// Everything listens on 127.0.0.1:
//   8786  stand-in for Cloudflare Access, which only runs at Cloudflare's edge: a key pair made at
//         start, its public key at /cdn-cgi/access/certs, and one signed token each for the owner
//         and for the reader
//   8787  `wrangler dev`: workerd with local D1 and R2, Wrangler's default persist path, so
//         `bunx wrangler d1 execute diveten --local` reads the same data
//   8785  the app as a signed-in reader who is not the owner: forwards to 8787 with a second token
//         (viewer@example.com); app pages work, `/admin` answers 403
//   8788  the app as the owner: forwards to 8787 and adds the Access token to every request
//   8789  booklet page for the ingest: links to the PDFs under their original file names
//
// A load writes temp/dev-local/load-report.md, then puts each booklet's original link back in the
// local D1, so the app and /admin show the real site. Nothing is published: loaded meets wait in
// local /admin. The script prints `dev-local ready` once the app answers, then serves until Ctrl-C
// or SIGTERM, which stops every child. It never passes `--remote`.

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, openSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { connect } from "node:net";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { HttpStatusError } from "../ingest/http.ts";
import {
  discoverPdfs,
  downloadPdf,
  expandSeasonIndex,
  type IngestSummary,
} from "../ingest/index.ts";
import { BOOKLET_PARSER_VERSION } from "../src/ingest/booklet.ts";
import {
  DEFAULT_SOURCE_PAGES,
  LISTED_BOOKLETS,
  SEASON_INDEX_PAGE,
} from "../src/ingest/source-pages.ts";
import type { IngestStateResponse } from "../src/ingest/types.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const WORK_DIR = join(REPO_ROOT, "temp", "dev-local");
const PDF_CACHE = join(WORK_DIR, "pdfs");
const CACHE_INDEX = join(PDF_CACHE, "index.json");
const REPORT_FILE = join(WORK_DIR, "load-report.md");
const WRANGLER_LOG = join(WORK_DIR, "wrangler.log");
const WRANGLER_STATE = join(REPO_ROOT, ".wrangler", "state");

const HOST = "127.0.0.1";
const ACCESS_PORT = 8786;
const WORKER_PORT = 8787;
const VIEWER_PORT = 8785;
const OWNER_PORT = 8788;
const BOOKLET_PORT = 8789;
const ACCESS_ISSUER = `http://${HOST}:${ACCESS_PORT}`;
const ACCESS_AUD = "dev-local";
const OWNER_EMAIL = "owner@example.com";
const VIEWER_EMAIL = "viewer@example.com";
const WORKER_ORIGIN = `http://${HOST}:${WORKER_PORT}`;
const OWNER_ORIGIN = `http://${HOST}:${OWNER_PORT}`;
const VIEWER_ORIGIN = `http://${HOST}:${VIEWER_PORT}`;
const BOOKLET_ORIGIN = `http://${HOST}:${BOOKLET_PORT}`;
const BOOKLET_PAGE = `${BOOKLET_ORIGIN}/booklets`;
// High enough that the local load never defers a booklet.
const LOAD_MAX_ROWS = "100000000";
const KEY_ID = "dev-local";

const USAGE = "usage: bun run dev:local [--fresh] [--load] [--pdf-dir <dir>]";

interface Options {
  fresh: boolean;
  load: boolean;
  pdfDir: string | null;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = { fresh: false, load: false, pdfDir: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--fresh") opts.fresh = true;
    else if (arg === "--load") opts.load = true;
    else if (arg === "--pdf-dir") {
      const dir = argv[++i];
      if (dir === undefined || dir.startsWith("--"))
        throw new Error(`--pdf-dir needs a value\n${USAGE}`);
      opts.pdfDir = resolve(dir);
      opts.load = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`unknown argument ${arg}\n${USAGE}`);
  }
  return opts;
}

/** True when something accepts connections on the port, or it cannot be bound on 127.0.0.1. */
async function portTaken(port: number): Promise<boolean> {
  const { promise: answers, resolve: answered } = Promise.withResolvers<boolean>();
  const socket = connect({ host: HOST, port });
  socket.once("connect", () => {
    socket.destroy();
    answered(true);
  });
  socket.once("error", () => answered(false));
  if (await answers) return true;

  try {
    const probe = Bun.serve({ hostname: HOST, port, fetch: () => new Response("") });
    await probe.stop(true);
    return false;
  } catch {
    return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Children
// ---------------------------------------------------------------------------------------------

/** The environment for Wrangler and the ingest, without Cloudflare credentials. */
function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("CLOUDFLARE_") && !key.startsWith("CF_")) {
      env[key] = value;
    }
  }
  return { ...env, WRANGLER_SEND_METRICS: "false", ...extra };
}

/** Runs a command to completion with its output on this terminal. */
async function mustRun(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, {
    cwd: REPO_ROOT,
    env: childEnv(),
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd.join(" ")} exited with code ${code}`);
}

const children = new Set<ChildProcess>();

/** Starts a child in its own process group, so stopping it also stops what it started. */
function startChild(
  cmd: string[],
  stdio: Array<"ignore" | "pipe" | number>,
  env: Record<string, string>,
): ChildProcess {
  const child = spawn(cmd[0], cmd.slice(1), { cwd: REPO_ROOT, env, stdio, detached: true });
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
}

async function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
}

async function stopChildren(): Promise<void> {
  const running = [...children];
  for (const child of running) signalGroup(child, "SIGTERM");
  const all = Promise.all(running.map(exited));
  const late = await Promise.race([all.then(() => false), Bun.sleep(10_000).then(() => true)]);
  if (late) {
    for (const child of running) signalGroup(child, "SIGKILL");
    await all;
  }
}

// ---------------------------------------------------------------------------------------------
// Booklets
// ---------------------------------------------------------------------------------------------

interface Booklet {
  sha256: string;
  /** The original file name; the served link ends in it. */
  name: string;
  path: string;
  /** The link on the booklet page, as the ingest resolves it. */
  url: string;
  /** Where the booklet was published; null for a PDF from --pdf-dir. */
  sourceUrl: string | null;
}

function fileNameOf(url: string): string {
  const name = basename(new URL(url).pathname);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function bookletUrl(sha256: string, name: string): string {
  return new URL(`/pdfs/${sha256}/${encodeURIComponent(name)}`, BOOKLET_ORIGIN).href;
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
async function bookletsFromSourcePages(): Promise<Booklet[]> {
  await mkdir(PDF_CACHE, { recursive: true });
  const index = await readCacheIndex();
  const { pages } = await expandSeasonIndex(DEFAULT_SOURCE_PAGES, SEASON_INDEX_PAGE);
  const urls = [...new Set([...(await discoverPdfs(pages)), ...LISTED_BOOKLETS])];
  console.log(
    `Discovered ${urls.length} PDFs on ${DEFAULT_SOURCE_PAGES.length} source pages and the listed booklets`,
  );
  const listed = new Set(LISTED_BOOKLETS);
  const booklets: Booklet[] = [];
  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  try {
    for (const url of urls) {
      let sha256 = index[url];
      if (sha256 === undefined || !existsSync(join(PDF_CACHE, `${sha256}.pdf`))) {
        const partial = join(PDF_CACHE, "download.partial");
        try {
          sha256 = (await downloadPdf(url, partial)).sha256;
        } catch (err) {
          await rm(partial, { force: true });
          const reason = err instanceof Error ? err.message : err;
          // As in the nightly, a listed booklet its site removed, or an archived copy that does
          // not download, does not stop the load.
          const gone = err instanceof HttpStatusError && (err.status === 404 || err.status === 410);
          if (listed.has(url) && (gone || new URL(url).hostname === "web.archive.org")) {
            skipped++;
            console.error(`Listed booklet skipped (${url}): ${reason}`);
            continue;
          }
          failed++;
          console.error(`Download failed (${url}): ${reason}`);
          continue;
        }
        await rename(partial, join(PDF_CACHE, `${sha256}.pdf`));
        index[url] = sha256;
        downloaded++;
      }
      const name = fileNameOf(url);
      booklets.push({
        sha256,
        name,
        path: join(PDF_CACHE, `${sha256}.pdf`),
        url: bookletUrl(sha256, name),
        sourceUrl: url,
      });
    }
  } finally {
    await Bun.write(CACHE_INDEX, `${JSON.stringify(index, null, 2)}\n`);
  }
  console.log(
    `Downloaded ${downloaded}, reused ${booklets.length - downloaded} cached, skipped ${skipped} listed`,
  );
  // A partial load must not look complete.
  if (failed > 0) throw new Error(`${failed} PDFs could not be downloaded (see above)`);
  return booklets;
}

async function bookletsFromDir(dir: string): Promise<Booklet[]> {
  // The ingest reads a workbook or document only when its name says it holds results.
  const names = (await readdir(dir)).filter((n) => /\.(?:pdf|xlsx|docx)$/i.test(n)).sort();
  const booklets: Booklet[] = [];
  for (const name of names) {
    const path = join(dir, name);
    const sha256 = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(path).bytes())
      .digest("hex");
    booklets.push({ sha256, name, path, url: bookletUrl(sha256, name), sourceUrl: null });
  }
  console.log(`Found ${booklets.length} PDFs in ${dir}`);
  return booklets;
}

/** One booklet per SHA-256: the same file published twice is read once. */
function uniqueBySha(booklets: Booklet[]): Booklet[] {
  const seen = new Map<string, Booklet>();
  for (const booklet of booklets) {
    if (!seen.has(booklet.sha256)) seen.set(booklet.sha256, booklet);
  }
  const duplicates = booklets.length - seen.size;
  if (duplicates > 0) console.log(`Skipped ${duplicates} duplicate PDFs (same SHA-256)`);
  return [...seen.values()];
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---------------------------------------------------------------------------------------------
// Servers
// ---------------------------------------------------------------------------------------------

type Server = Bun.Server<undefined>;

/** The Access stand-in; returns the server, the owner's token and a signed-in reader's token. */
async function startAccess(): Promise<{
  server: Server;
  token: string;
  viewerToken: string;
}> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: KEY_ID, alg: "RS256" };
  const sign = (sub: string, email: string) =>
    new SignJWT({ sub, email })
      .setProtectedHeader({ alg: "RS256", kid: KEY_ID })
      .setIssuer(ACCESS_ISSUER)
      .setAudience(ACCESS_AUD)
      .setIssuedAt()
      .setExpirationTime("30d")
      .sign(privateKey);
  const token = await sign("dev-local-owner", OWNER_EMAIL);
  const viewerToken = await sign("dev-local-viewer", VIEWER_EMAIL);
  const server = Bun.serve({
    hostname: HOST,
    port: ACCESS_PORT,
    fetch(req) {
      if (new URL(req.url).pathname === "/cdn-cgi/access/certs") {
        return Response.json({ keys: [jwk] });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  return { server, token, viewerToken };
}

/** The app seen through `origin` on `port`: every request reaches the Worker with `token`. */
function startProxy(token: string, port: number, origin: string): Server {
  return Bun.serve({
    hostname: HOST,
    port,
    async fetch(req) {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      headers.set("cf-access-jwt-assertion", token);
      headers.delete("host");
      const body =
        req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      let res: Response;
      try {
        res = await fetch(`${WORKER_ORIGIN}${url.pathname}${url.search}`, {
          method: req.method,
          headers,
          body,
          redirect: "manual",
        });
      } catch {
        return new Response("wrangler dev is not answering", { status: 502 });
      }
      const out = new Headers(res.headers);
      // wrangler dev points a redirect at the upstream back to its own port; keep the browser on
      // the proxy, where the Access token is added.
      const location = out.get("location");
      if (location?.startsWith(WORKER_ORIGIN)) {
        out.set("location", origin + location.slice(WORKER_ORIGIN.length));
      }
      // fetch already decoded the body.
      out.delete("content-encoding");
      out.delete("content-length");
      return new Response(res.body, { status: res.status, headers: out });
    },
  });
}

/** One page linking every booklet, and the PDFs behind the links. */
function startBookletServer(booklets: readonly Booklet[]): Server {
  const bySha = new Map(booklets.map((b) => [b.sha256, b]));
  const page = `<!doctype html><html><body>${booklets
    .map((b) => `<a href="${escapeHtml(b.url)}">${escapeHtml(b.name)}</a>`)
    .join("<br>\n")}</body></html>`;
  return Bun.serve({
    hostname: HOST,
    port: BOOKLET_PORT,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/booklets") {
        return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      const booklet = bySha.get(path.match(/^\/pdfs\/([0-9a-f]{64})\//)?.[1] ?? "");
      if (booklet !== undefined) {
        return new Response(Bun.file(booklet.path), {
          headers: { "content-type": "application/pdf" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
}

async function waitForOwnerApp(wrangler: ChildProcess): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (wrangler.exitCode !== null || wrangler.signalCode !== null) {
      throw new Error(`wrangler dev stopped; see ${WRANGLER_LOG}`);
    }
    try {
      const res = await fetch(`${OWNER_ORIGIN}/admin`, { redirect: "manual" });
      await res.body?.cancel();
      if (res.status === 200) return;
    } catch {
      // not up yet
    }
    await Bun.sleep(500);
  }
  throw new Error(
    `the app did not answer on ${OWNER_ORIGIN}/admin within 120 s; see ${WRANGLER_LOG}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------------------------

interface BookletResult {
  operation: string;
  rowsWritten: number | null;
  problems: number | null;
  lines: number[];
  reasons: Record<string, number>;
  error: string | null;
}

interface LoadResult {
  summary: IngestSummary;
  results: Map<string, BookletResult>;
}

/** Any JSON line the ingest CLI prints: a booklet, a problems line, or the run's summary. */
interface IngestLine {
  kind?: string;
  sha256?: string;
  operation?: string;
  rowsWritten?: number | null;
  problems?: number;
  lines?: number[];
  reasons?: Record<string, number>;
  ingested?: number;
}

function parseJsonLine(line: string): IngestLine | null {
  if (!line.startsWith("{")) return null;
  try {
    return JSON.parse(line) as IngestLine;
  } catch {
    return null;
  }
}

/** SHA-256 of every booklet the local D1 already holds. */
async function storedShas(token: string): Promise<Set<string>> {
  const res = await fetch(`${WORKER_ORIGIN}/api/ingest/state`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
  });
  if (!res.ok) throw new Error(`/api/ingest/state answered HTTP ${res.status}`);
  const state = (await res.json()) as IngestStateResponse;
  return new Set(state.files.map((f) => f.sha256));
}

/** Runs the real ingest CLI against the local Worker and collects its JSON lines. */
async function runLoad(booklets: readonly Booklet[], ingestToken: string): Promise<LoadResult> {
  const known = await storedShas(ingestToken);
  const results = new Map<string, BookletResult>();
  for (const booklet of booklets) {
    results.set(booklet.sha256, {
      operation: known.has(booklet.sha256) ? "already loaded" : "unsupported",
      rowsWritten: null,
      problems: null,
      lines: [],
      reasons: {},
      error: null,
    });
  }
  const byUrl = new Map(booklets.map((b) => [b.url, b.sha256]));

  console.log(`\nLoading ${booklets.length} booklets with parser ${BOOKLET_PARSER_VERSION}`);
  const cmd = [
    "bun",
    "run",
    "ingest",
    "--local",
    "--api-url",
    WORKER_ORIGIN,
    "--source-page",
    BOOKLET_PAGE,
    "--max-rows",
    LOAD_MAX_ROWS,
  ];
  const child = startChild(
    cmd,
    ["ignore", "pipe", "pipe"],
    childEnv({ INGEST_TOKEN: ingestToken }),
  );
  let summary: IngestSummary | null = null;

  const stdout = createInterface({ input: child.stdout as NodeJS.ReadableStream });
  stdout.on("line", (line) => {
    console.log(line);
    const record = parseJsonLine(line);
    if (record === null) return;
    if (record.kind === "booklet") {
      const result = results.get(record.sha256 ?? "");
      if (result === undefined) return;
      result.operation = record.operation ?? "?";
      result.rowsWritten = record.rowsWritten ?? null;
      result.problems = record.problems ?? null;
    } else if (record.ingested !== undefined) {
      summary = record as unknown as IngestSummary;
    }
  });
  const stderr = createInterface({ input: child.stderr as NodeJS.ReadableStream });
  stderr.on("line", (line) => {
    console.error(line);
    const record = parseJsonLine(line);
    if (record !== null) {
      const result = results.get(record.sha256 ?? "");
      if (result === undefined) return;
      result.lines = record.lines ?? [];
      result.reasons = record.reasons ?? {};
      return;
    }
    for (const [url, sha256] of byUrl) {
      const prefix = `Booklet failed (${url}): `;
      if (line.startsWith(prefix)) {
        const result = results.get(sha256);
        if (result === undefined) continue;
        result.operation = "failed";
        result.error = line.slice(prefix.length);
      }
    }
  });

  await Promise.all([exited(child), once(stdout, "close"), once(stderr, "close")]);
  if (summary === null) {
    throw new Error(`the ingest stopped without a summary (exit code ${child.exitCode})`);
  }
  return { summary, results };
}

/**
 * Puts each booklet's original link back in the local D1. The ingest stores the loopback link it
 * downloaded from in `source_file.url`, which the app and /admin show and link. Returns the number
 * of rows changed.
 */
export async function restoreSourceUrls(
  booklets: ReadonlyArray<Pick<Booklet, "sha256" | "sourceUrl">>,
): Promise<number> {
  const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
  const values = booklets.flatMap((b) =>
    b.sourceUrl === null ? [] : [`(${quote(b.sha256)}, ${quote(b.sourceUrl)})`],
  );
  if (values.length === 0) return 0;
  // Local D1 reports no change count, so RETURNING lists the rows changed.
  const sql =
    `UPDATE source_file SET url = v.column2 FROM (VALUES ${values.join(", ")}) AS v ` +
    "WHERE source_file.sha256 = v.column1 AND source_file.url <> v.column2 RETURNING sha256";
  const proc = Bun.spawn(
    ["bunx", "wrangler", "d1", "execute", "diveten", "--local", "--json", "--command", sql],
    { cwd: REPO_ROOT, env: childEnv(), stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`restoring the source links failed: ${err.trim() || out.trim()}`);
  const [result] = JSON.parse(out) as Array<{ results?: unknown[] }>;
  return result?.results?.length ?? 0;
}

function summaryLine(s: IngestSummary): string {
  const n = (value: number) => value.toLocaleString("en-US");
  return (
    `${n(s.ingested)} ingested, ${n(s.skipped)} skipped, ${n(s.unsupported)} unsupported, ` +
    `${n(s.deferred)} deferred, ${n(s.failed)} failed, ${n(s.rowsWritten)} rows written, ` +
    `${n(s.candidatesInserted)} duplicate candidates`
  );
}

function reasonsText(reasons: Record<string, number>): string {
  return Object.entries(reasons)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind, count]) => `${kind} ${count}`)
    .join(", ");
}

function tableRows(booklets: readonly Booklet[], load: LoadResult): string[][] {
  const rows: string[][] = [];
  let rowsTotal = 0;
  let problemsTotal = 0;
  let failedTotal = 0;
  for (const booklet of booklets) {
    const r = load.results.get(booklet.sha256);
    if (r === undefined) continue;
    rowsTotal += r.rowsWritten ?? 0;
    problemsTotal += r.problems ?? 0;
    if (r.error !== null) failedTotal++;
    rows.push([
      booklet.name,
      r.operation,
      r.rowsWritten === null ? "" : String(r.rowsWritten),
      r.problems === null ? "" : String(r.problems),
      r.error ?? "",
    ]);
  }
  rows.push([
    `${booklets.length} booklets`,
    "",
    String(rowsTotal),
    String(problemsTotal),
    failedTotal === 0 ? "" : `${failedTotal} failed`,
  ]);
  return rows;
}

const HEADER = ["booklet", "operation", "rows", "problems", "failed"];

function printTable(rows: string[][]): void {
  const clip = (cell: string, max: number) =>
    cell.length > max ? `${cell.slice(0, max - 1)}…` : cell;
  const clipped = rows.map((row) => row.map((cell, c) => clip(cell, c === 0 ? 56 : 40)));
  const all = [HEADER, ...clipped];
  const widths = HEADER.map((_, c) => Math.max(...all.map((row) => row[c].length)));
  const format = (row: string[]) =>
    row
      .map((cell, c) => (c === 2 || c === 3 ? cell.padStart(widths[c]) : cell.padEnd(widths[c])))
      .join("  ")
      .trimEnd();
  const rule = widths.map((w) => "-".repeat(w)).join("  ");
  const body = clipped.slice(0, -1).map(format);
  const footer = format(clipped[clipped.length - 1]);
  console.log(["", format(HEADER), rule, ...body, rule, footer].join("\n"));
}

/** Problems per kind of reason over every booklet of the load. */
function allReasons(load: LoadResult): string {
  const total: Record<string, number> = {};
  for (const r of load.results.values()) {
    for (const [kind, count] of Object.entries(r.reasons)) total[kind] = (total[kind] ?? 0) + count;
  }
  return reasonsText(total);
}

async function writeReport(
  booklets: readonly Booklet[],
  load: LoadResult,
  rows: string[][],
  source: string,
): Promise<void> {
  const cell = (text: string) => text.replaceAll("|", "\\|");
  const lines = [
    "# dev-local load report",
    "",
    `- When: ${new Date().toISOString()}`,
    `- Source: ${source}`,
    `- Parser: ${BOOKLET_PARSER_VERSION}`,
    `- Ingest: ${summaryLine(load.summary)}`,
    `- Problems by reason: ${allReasons(load) || "none"}`,
    "",
    `| ${HEADER.join(" | ")} |`,
    `| ${HEADER.map((_, c) => (c === 2 || c === 3 ? "---:" : "---")).join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
    "",
    "## Problems by booklet",
    "",
  ];
  let any = false;
  for (const booklet of booklets) {
    const r = load.results.get(booklet.sha256);
    if (r === undefined || r.lines.length === 0) continue;
    any = true;
    const reasons = reasonsText(r.reasons);
    lines.push(
      `- ${booklet.name} (${booklet.sha256.slice(0, 12)}): problems ${r.problems ?? "?"}` +
        `${reasons === "" ? "" : ` (${reasons})`}; lines ${r.lines.join(", ")}`,
    );
  }
  if (!any) lines.push("None.");
  await Bun.write(REPORT_FILE, `${lines.join("\n")}\n`);
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const opts = parseArgs(Bun.argv.slice(2));

  for (const port of [ACCESS_PORT, WORKER_PORT, OWNER_PORT, VIEWER_PORT, BOOKLET_PORT]) {
    if (await portTaken(port)) {
      throw new Error(`port ${port} on ${HOST} is taken; stop what uses it and start again`);
    }
  }
  await mkdir(WORK_DIR, { recursive: true });

  let booklets: Booklet[] = [];
  if (opts.load) {
    booklets = uniqueBySha(
      opts.pdfDir !== null ? await bookletsFromDir(opts.pdfDir) : await bookletsFromSourcePages(),
    );
    if (booklets.length === 0) throw new Error("no PDFs to load");
  }

  if (opts.fresh) {
    await rm(WRANGLER_STATE, { recursive: true, force: true });
    console.log(`Deleted ${WRANGLER_STATE}`);
  }
  await mustRun(["bun", "run", "build"]);
  await mustRun(["bunx", "wrangler", "d1", "migrations", "apply", "diveten", "--local"]);

  const servers: Server[] = [];
  let stopping = false;
  const shutdown = async (code: number) => {
    if (stopping) return;
    stopping = true;
    await stopChildren();
    for (const server of servers) await server.stop(true);
    console.log("dev-local stopped");
    process.exit(code);
  };
  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));

  try {
    const access = await startAccess();
    servers.push(
      access.server,
      startProxy(access.token, OWNER_PORT, OWNER_ORIGIN),
      startProxy(access.viewerToken, VIEWER_PORT, VIEWER_ORIGIN),
    );
    if (opts.load) servers.push(startBookletServer(booklets));

    const ingestToken =
      process.env.DEV_LOCAL_INGEST_TOKEN?.trim() ||
      new Bun.CryptoHasher("sha256")
        .update(crypto.getRandomValues(new Uint8Array(32)))
        .digest("hex");
    const log = openSync(WRANGLER_LOG, "w");
    const wrangler = startChild(
      [
        "bunx",
        "wrangler",
        "dev",
        "--ip",
        HOST,
        "--port",
        String(WORKER_PORT),
        // Another Worker's debugger may hold the default 9229.
        "--inspector-port",
        "0",
        // The Worker sees every request as addressed to 8788, so its absolute links (language
        // switch, rail toggle) and its same-origin check for admin POSTs match the owner proxy.
        "--local-upstream",
        `${HOST}:${OWNER_PORT}`,
        "--var",
        `ACCESS_ISSUER:${ACCESS_ISSUER}`,
        "--var",
        `ACCESS_AUD:${ACCESS_AUD}`,
        "--var",
        `OWNER_EMAIL:${OWNER_EMAIL}`,
        "--var",
        "ACCESS_ADMIN_MODE:shared",
        "--var",
        "LEGACY_APP_SIGNIN:on",
        "--var",
        `INGEST_TOKEN:${ingestToken}`,
      ],
      ["ignore", log, log],
      childEnv(),
    );
    console.log(`wrangler dev started; its log is ${WRANGLER_LOG}`);
    await waitForOwnerApp(wrangler);

    if (opts.load) {
      const load = await runLoad(booklets, ingestToken);
      const rows = tableRows(booklets, load);
      printTable(rows);
      console.log(`\nIngest: ${summaryLine(load.summary)}`);
      console.log(`Problems by reason: ${allReasons(load) || "none"}`);
      await writeReport(
        booklets,
        load,
        rows,
        opts.pdfDir ?? `the default source pages (${DEFAULT_SOURCE_PAGES.join(", ")})`,
      );
      console.log(`Report: ${REPORT_FILE}`);
      if (opts.pdfDir === null) {
        const restored = await restoreSourceUrls(booklets);
        console.log(`Restored the original source link on ${restored} booklets`);
      }
      if (load.summary.failed > 0) {
        console.error(`${load.summary.failed} booklets failed; see the report`);
      }
    }

    console.log(
      [
        "",
        `App as the owner:  ${OWNER_ORIGIN}/  (admin: ${OWNER_ORIGIN}/admin)`,
        `App as a reader:   ${VIEWER_ORIGIN}/  (signed in, not the owner: app pages work, /admin answers 403)`,
        `Worker, no login:  ${WORKER_ORIGIN}/`,
        `Local D1:          bunx wrangler d1 execute diveten --local --command "SELECT ..."`,
        "Stop with Ctrl-C.",
        "",
        "dev-local ready",
      ].join("\n"),
    );

    wrangler.once("exit", () => {
      if (stopping) return;
      console.error(`wrangler dev stopped; see ${WRANGLER_LOG}`);
      void shutdown(1);
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    await shutdown(1);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
