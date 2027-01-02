import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BookletProblem, ParsedBooklet } from "../src/domain/types.ts";
import { BOOKLET_PARSER_VERSION, compareParserVersions } from "../src/ingest/booklet.ts";
import {
  CANDIDATE_PAIR_CEILING,
  DAILY_INGEST_ROW_BUDGET,
  INGEST_DAILY_WRITE_BUDGET_CODE,
} from "../src/ingest/budget.ts";
import { DPC_BASE_URL, DPC_MEETS, type DpcMeet, dpcMeetUrl } from "../src/ingest/dpc-meets.ts";
import { problemKind } from "../src/ingest/problems.ts";
import {
  ARCHIVE_SEASON_PAGES,
  type ArchiveSeasonPage,
  DEFAULT_SOURCE_PAGES,
  isBeforeFirstSeason,
  LISTED_BOOKLETS,
  ONTARIO_BOOKLETS,
  REPEATED_FILES,
  SEASON_INDEX_PAGE,
  seasonStartYearBounds,
} from "../src/ingest/source-pages.ts";
import {
  type CalendarRequestBody,
  type CalendarResponse,
  type CandidatesRequestBody,
  type CandidatesResponse,
  INGEST_STEP_HEADER,
  type IngestRequestBody,
  type IngestResponse,
  type IngestStateResponse,
} from "../src/ingest/types.ts";
import { generateCandidates } from "../src/match/names.ts";
import { DPC_CONTENT_BEGIN, parseDpcMeet } from "../src/parsers/dpc-results.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";
import { parseSeasonCalendar } from "./calendar.ts";
import { DPC_MEET_ROWS, DPC_MEETS_PER_RUN, dpcMeetReader } from "./dpc.ts";
import { type FrenchPassResult, runFrenchPass } from "./french-pass.ts";
import {
  ACCESS_CLIENT_ID_HEADER,
  ACCESS_CLIENT_SECRET_HEADER,
  D1_RETRY_DELAYS_MS,
  type HttpRetryOptions,
  HttpStatusError,
  IngestDailyBudgetError,
  IntakeLimitError,
  MAX_HTML_BYTES,
  MAX_PDF_BYTES,
  MAX_PDF_LINKS_PER_PASS,
  NonRetriableError,
  parseJsonObject,
  readCappedBytes,
  requestWithRetry,
  sleepWithSignal,
  wroteNothing,
} from "./http.ts";
import { isZip, officeText } from "./office-text.ts";
import {
  extractPdfLinksFromHtml,
  extractSeasonLinksFromHtml,
  fetchWithBoundedRedirects,
  isHostAllowed,
  OFFICE_FILE,
  type PdfLink,
  seasonStartYearFromHtml,
  seasonStartYearFromPath,
} from "./sources.ts";

export interface IngestCliOptions {
  local: boolean;
  apiUrl: string;
  sourcePages: string[];
  /** A source page to expand into its season pages instead of reading it for PDFs. */
  seasonIndex: string | null;
  /** The federation's results database to read the listed meets of, or null to leave it alone. */
  dpcBase: string | null;
  /** Booklets read after the pages' links: `LISTED_BOOKLETS` on the default sources, else none. */
  listedBooklets: readonly string[];
  token: string;
  /** Re-read stored booklets with an older parser version from the Worker's R2 (the nightly's first pass). */
  reread: boolean;
  /**
   * Also take up a new name form (`GIVEN, FAMILY`, a broken accent) between two records stored
   * before this run: merged while the Worker's `AUTO_MERGE` is on, else only listed in Duplicates.
   * Only by hand, once a person has read the dry-run list; the nightly never sets it.
   */
  mergeExistingNames: boolean;
  /**
   * D1 rows this run may write: before each booklet the run stops (counting it `deferred`) when
   * the rows used so far plus `BOOKLET_ROW_CEILING` would exceed it.
   */
  maxRows: number;
  /**
   * Seconds after the pass starts from which no booklet listed outside Ontario and no database meet
   * is started, and a database meet being read is dropped (both counted `deferred`), so the pass
   * ends in time for the publish step. `DEFAULT_MAX_SECONDS` without `--max-seconds`.
   */
  maxSeconds: number;
  /**
   * Cloudflare Access service-token headers for the production API; empty in `--local` mode or
   * when no token is set.
   */
  accessHeaders: Record<string, string>;
}

export interface IngestSummary {
  ingested: number;
  skipped: number;
  unsupported: number;
  deferred: number;
  failed: number;
  candidatesInserted: number;
  /**
   * D1 rows the run's booklets and season calendar used against `--max-rows`: each acknowledged
   * `rowsWritten`, or `BOOKLET_ROW_CEILING` (`CALENDAR_ROW_CEILING` for the calendar) for an
   * answer that cannot prove its rows (skipped or lost after the POST). A request refused before any
   * write costs none. Candidate writes are not counted.
   */
  rowsWritten: number;
  /** The Worker answered its coded daily-write-budget 429 during this pass. */
  workerBudgetRefused?: boolean;
  /**
   * A pairing write was refused before it saved anything: the pass fails, but no booklet is counted
   * `failed` for it.
   */
  pairingRefused?: true;
  /** Booklets counted `deferred` only because the Worker was full. */
  workerDeferredBooklets?: number;
  /**
   * New booklets whose download was not a PDF (no `%PDF-` at the start, such as a bot-check page):
   * neither read nor uploaded. Absent from summary lines that predate the count.
   */
  notPdf?: number;
}

/**
 * What `runIngest` returns and prints as its last stdout line: the seven counts the nightly reads
 * plus `notPdf` and the two Worker-budget keys (`parseIngestStdout` in scripts/nightly.ts, which
 * ignores other keys), plus `outOfSeason`.
 */
export interface IngestRunSummary extends IngestSummary {
  /** Always set by `runIngest`. */
  notPdf: number;
  /** New booklets whose meet starts before `FIRST_SEASON_START_DATE`: read, never uploaded or stored. */
  outOfSeason: number;
}

/** A pass fails when more than this percent of its counted booklets were not a PDF. */
const NOT_PDF_MAX_PERCENT = 10;

/** Booklets a pass counted: stored, skipped, unsupported, deferred, failed and not a PDF. */
function bookletsCounted(summary: IngestSummary): number {
  return (
    summary.ingested +
    summary.skipped +
    summary.unsupported +
    summary.deferred +
    summary.failed +
    (summary.notPdf ?? 0)
  );
}

/** More than `NOT_PDF_MAX_PERCENT` of the pass's counted booklets were not a PDF. */
export function notPdfOverBound(summary: IngestSummary): boolean {
  return (summary.notPdf ?? 0) * 100 > NOT_PDF_MAX_PERCENT * bookletsCounted(summary);
}

export function parseCliArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): IngestCliOptions {
  let local = false;
  let reread = false;
  let mergeExistingNames = false;
  let maxRows = DAILY_INGEST_ROW_BUDGET;
  let maxSeconds = DEFAULT_MAX_SECONDS;
  let apiUrl: string | undefined;
  const sourcePages: string[] = [];
  let seasonIndexFlag: string | null = null;
  let dpcBaseFlag: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--local") {
      local = true;
    } else if (arg === "--api-url") {
      if (i + 1 >= args.length) {
        throw new Error("--api-url requires a value");
      }
      apiUrl = args[++i];
    } else if (arg === "--reread") {
      reread = true;
    } else if (arg === "--merge-existing-names") {
      mergeExistingNames = true;
    } else if (arg === "--max-rows") {
      if (i + 1 >= args.length) {
        throw new Error("--max-rows requires a value");
      }
      const value = args[++i];
      const parsed = /^(0|[1-9]\d*)$/.test(value) ? Number(value) : Number.NaN;
      if (!Number.isSafeInteger(parsed)) {
        throw new Error("--max-rows must be a non-negative integer");
      }
      maxRows = parsed;
    } else if (arg === "--max-seconds") {
      if (i + 1 >= args.length) {
        throw new Error("--max-seconds requires a value");
      }
      const value = args[++i];
      const parsed = /^(0|[1-9]\d*)$/.test(value) ? Number(value) : Number.NaN;
      if (!Number.isSafeInteger(parsed)) {
        throw new Error("--max-seconds must be a non-negative integer");
      }
      maxSeconds = parsed;
    } else if (arg === "--source-page") {
      if (i + 1 >= args.length) {
        throw new Error("--source-page requires a value");
      }
      sourcePages.push(args[++i]);
    } else if (arg === "--season-index") {
      if (i + 1 >= args.length) {
        throw new Error("--season-index requires a value");
      }
      seasonIndexFlag = args[++i];
    } else if (arg === "--dpc-base") {
      if (i + 1 >= args.length) {
        throw new Error("--dpc-base requires a value");
      }
      dpcBaseFlag = args[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const token = env.INGEST_TOKEN;
  if (!token) {
    throw new Error("Missing required INGEST_TOKEN environment variable");
  }

  if (local) {
    // A re-read takes its files from the Worker's own storage, so it needs no source page.
    if (sourcePages.length === 0 && seasonIndexFlag === null && !reread) {
      throw new Error("--local mode requires at least one --source-page or --season-index");
    }
    if (!apiUrl) {
      throw new Error("--api-url is required in --local mode");
    }
    const apiObj = new URL(apiUrl);
    if (
      apiObj.protocol !== "http:" ||
      (apiObj.hostname !== "127.0.0.1" && apiObj.hostname !== "localhost")
    ) {
      throw new Error(`Refusing non-loopback API URL in --local mode: ${apiUrl}`);
    }
  } else {
    apiUrl = apiUrl || env.INGEST_API_URL;
    if (!apiUrl) {
      throw new Error("Missing INGEST_API_URL environment variable");
    }
    const apiObj = new URL(apiUrl);
    if (apiObj.protocol !== "https:") {
      throw new Error(`Refusing non-HTTPS production API URL: ${apiUrl}`);
    }
  }

  let accessHeaders: Record<string, string> = {};
  if (!local) {
    const accessClientId = env.CF_ACCESS_CLIENT_ID || undefined;
    const accessClientSecret = env.CF_ACCESS_CLIENT_SECRET || undefined;
    if (accessClientId !== undefined && accessClientSecret !== undefined) {
      accessHeaders = {
        [ACCESS_CLIENT_ID_HEADER]: accessClientId,
        [ACCESS_CLIENT_SECRET_HEADER]: accessClientSecret,
      };
    } else if (accessClientId !== undefined) {
      throw new Error(
        "Missing CF_ACCESS_CLIENT_SECRET environment variable: CF_ACCESS_CLIENT_ID is set",
      );
    } else if (accessClientSecret !== undefined) {
      throw new Error(
        "Missing CF_ACCESS_CLIENT_ID environment variable: CF_ACCESS_CLIENT_SECRET is set",
      );
    }
  }

  const seasonIndex =
    seasonIndexFlag ?? (local || sourcePages.length > 0 ? null : SEASON_INDEX_PAGE);
  const basePages = local
    ? sourcePages
    : sourcePages.length > 0
      ? sourcePages
      : DEFAULT_SOURCE_PAGES;
  const finalPages =
    seasonIndexFlag !== null && !basePages.includes(seasonIndexFlag)
      ? [seasonIndexFlag, ...basePages]
      : basePages;

  // Like the season index: on by default only when no source is named.
  const dpcBase = dpcBaseFlag ?? (local || sourcePages.length > 0 ? null : DPC_BASE_URL);
  if (dpcBase !== null) {
    const { protocol, hostname } = new URL(dpcBase);
    if (
      local
        ? protocol !== "http:" || (hostname !== "127.0.0.1" && hostname !== "localhost")
        : protocol !== "https:" || hostname !== new URL(DPC_BASE_URL).hostname
    ) {
      throw new Error(`Refusing database URL: ${dpcBase}`);
    }
  }

  for (const page of finalPages) {
    const pageObj = new URL(page);
    if (local) {
      if (
        pageObj.protocol !== "http:" ||
        (pageObj.hostname !== "127.0.0.1" && pageObj.hostname !== "localhost")
      ) {
        throw new Error(`Refusing non-loopback source page in --local mode: ${page}`);
      }
    } else {
      if (pageObj.protocol !== "https:") {
        throw new Error(`Refusing non-HTTPS source page in production mode: ${page}`);
      }
      if (!isHostAllowed(pageObj.hostname, false)) {
        throw new Error(
          `Refusing non-approved source page host in production mode: ${pageObj.hostname}`,
        );
      }
    }
  }
  return {
    local,
    apiUrl,
    sourcePages: finalPages,
    seasonIndex,
    dpcBase,
    listedBooklets: local || sourcePages.length > 0 ? [] : LISTED_BOOKLETS,
    token,
    reread,
    mergeExistingNames,
    maxRows,
    maxSeconds,
    accessHeaders,
  };
}

/** The text of a capped HTML response from `finalUrl`; refuses a body over `MAX_HTML_BYTES`. */
async function readHtmlText(res: Response, finalUrl: string): Promise<string> {
  const host = new URL(finalUrl).hostname;
  const bytes = await readCappedBytes(
    res,
    MAX_HTML_BYTES,
    () =>
      new IntakeLimitError(
        "html-bytes",
        `HTML response exceeds ${MAX_HTML_BYTES} bytes from ${host}`,
      ),
  );
  return new TextDecoder().decode(bytes);
}

/** Adds the source host to a link-count refusal raised by an extractor. */
function withSourceHost(err: unknown, pageUrl: string): unknown {
  if (err instanceof IntakeLimitError && err.limit !== "html-bytes" && err.limit !== "pdf-bytes") {
    return new IntakeLimitError(err.limit, `${err.message} on ${new URL(pageUrl).hostname}`);
  }
  return err;
}

/**
 * Every PDF link on the pages, each URL once (its first page wins), newest season first: a link on
 * a season page takes the page's start year, any other link the newest year it names; links naming
 * none go last; ties keep page order. `REPEATED_FILES` are left out. An archive season page that
 * answers 404 or 410 is skipped with a line on stderr; any other failure stops the run. The first
 * distinct PDF past `MAX_PDF_LINKS_PER_PASS` stops the pass.
 */
export async function discoverPdfs(
  sourcePages: string[],
  allowLoopback = false,
  http?: HttpRetryOptions,
  seasons: readonly SeasonPage[] = [],
): Promise<string[]> {
  const discovered = new Map<string, number | null>();

  for (const pageUrl of sourcePages) {
    const season = seasons.find((s) => s.url === pageUrl);
    const pageHost = new URL(pageUrl).hostname;
    let links: PdfLink[];
    try {
      links = await fetchWithBoundedRedirects(
        pageUrl,
        async (res, finalUrl) => {
          if (!res.ok) {
            throw new NonRetriableError(
              `Failed to fetch source page from ${pageHost}: HTTP ${res.status}`,
            );
          }
          const html = await readHtmlText(res, finalUrl);
          return extractPdfLinksFromHtml(html, res.url || finalUrl, allowLoopback);
        },
        allowLoopback,
        { http },
      );
    } catch (err) {
      // An archive page the site has removed: nothing new to read there, and the run goes on.
      if (
        season?.archive === true &&
        err instanceof HttpStatusError &&
        (err.status === 404 || err.status === 410)
      ) {
        console.error(`Archive season page gone: HTTP ${err.status} from ${pageHost}`);
        continue;
      }
      throw withSourceHost(err, pageUrl);
    }
    const pageYear = season?.startYear ?? null;
    for (const link of links) {
      if (discovered.has(link.url)) continue;
      if (discovered.size >= MAX_PDF_LINKS_PER_PASS) {
        throw new IntakeLimitError(
          "pass-pdf-links",
          `PDF links exceed ${MAX_PDF_LINKS_PER_PASS} per pass on ${pageHost}`,
        );
      }
      discovered.set(link.url, pageYear ?? link.newestYear);
    }
  }

  for (const url of REPEATED_FILES) discovered.delete(url);

  return Array.from(discovered)
    .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0))
    .map(([url]) => url);
}

/** The listed booklets a pass still has to fetch: neither linked by a source page nor stored. */
export function unreadListedBooklets(
  linked: readonly string[],
  listed: readonly string[],
  stored: readonly { url: string }[],
): string[] {
  const seen = new Set([...linked, ...stored.map((file) => file.url)]);
  return listed.filter((url) => !seen.has(url));
}

/** The source pages after the season index is expanded, and the seasons found, newest first. */
export interface ExpandedSeasons {
  pages: string[];
  seasons: SeasonPage[];
}

export interface SeasonPage {
  url: string;
  startYear: number;
  /** E.g. "2026-2027". */
  season: string;
  /** Set on a page from `ARCHIVE_SEASON_PAGES`, which the index no longer links. */
  archive?: true;
}

/**
 * Replaces the season index in `sourcePages` with the season pages it links (start year from the
 * slug, else the page's `<h1>`) and the archive season pages it no longer links, keeping seasons
 * whose start year is within `seasonStartYearBounds(now)`, newest first. The index must link at
 * least one such season.
 */
export async function expandSeasonIndex(
  sourcePages: string[],
  seasonIndex: string | null,
  allowLoopback = false,
  http?: HttpRetryOptions,
  now = new Date(),
  archivePages: readonly ArchiveSeasonPage[] = ARCHIVE_SEASON_PAGES,
): Promise<ExpandedSeasons> {
  if (seasonIndex === null || !sourcePages.includes(seasonIndex)) {
    return { pages: sourcePages, seasons: [] };
  }
  const { min, max } = seasonStartYearBounds(now);
  const indexHost = new URL(seasonIndex).hostname;

  const indexHtml = await fetchWithBoundedRedirects(
    seasonIndex,
    async (res, finalUrl) => {
      if (!res.ok) {
        throw new NonRetriableError(
          `Failed to fetch season index from ${indexHost}: HTTP ${res.status}`,
        );
      }
      return { html: await readHtmlText(res, finalUrl), url: res.url || finalUrl };
    },
    allowLoopback,
    { http },
  );
  let links: string[];
  try {
    links = await extractSeasonLinksFromHtml(indexHtml.html, indexHtml.url, allowLoopback);
  } catch (err) {
    throw withSourceHost(err, indexHtml.url);
  }

  const found: SeasonPage[] = [];
  for (const link of links) {
    let startYear = seasonStartYearFromPath(new URL(link).pathname);
    // A slug naming a season outside the range is skipped without reading its page.
    if (startYear !== null && (startYear < min || startYear > max)) continue;
    if (startYear === null) {
      const linkHost = new URL(link).hostname;
      const html = await fetchWithBoundedRedirects(
        link,
        async (res, finalUrl) => {
          if (!res.ok) {
            throw new NonRetriableError(
              `Failed to fetch season page from ${linkHost}: HTTP ${res.status}`,
            );
          }
          return readHtmlText(res, finalUrl);
        },
        allowLoopback,
        { http },
      );
      startYear = await seasonStartYearFromHtml(html);
    }
    if (startYear === null || startYear < min || startYear > max) continue;
    if (found.some((s) => s.startYear === startYear)) continue;
    found.push({ url: link, startYear, season: `${startYear}-${startYear + 1}` });
  }
  if (found.length === 0) {
    throw new NonRetriableError(
      `No season page in supported range ${min}-${min + 1} to ${max}-${max + 1} found on ${indexHost}`,
    );
  }
  for (const archive of archivePages) {
    if (archive.startYear < min || archive.startYear > max) continue;
    if (found.some((s) => s.startYear === archive.startYear)) continue;
    found.push({
      url: new URL(archive.path, indexHtml.url).href,
      startYear: archive.startYear,
      season: `${archive.startYear}-${archive.startYear + 1}`,
      archive: true,
    });
  }
  found.sort((a, b) => b.startYear - a.startYear);

  return {
    pages: [...found.map((s) => s.url), ...sourcePages.filter((p) => p !== seasonIndex)],
    seasons: found,
  };
}

/** Writes the bytes to `destPath` and returns their lowercase SHA-256. */
async function saveWithHash(bytes: Uint8Array, destPath: string): Promise<{ sha256: string }> {
  await Bun.write(destPath, bytes);

  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  const sha256 = hasher.digest("hex").toLowerCase();
  return { sha256 };
}

/** The five bytes every PDF starts with. */
const PDF_SIGNATURE = new TextEncoder().encode("%PDF-");
/** Bytes of a refused body that its log line shows. */
const NOT_PDF_HEAD_BYTES = 64;

function startsWithPdfSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= PDF_SIGNATURE.length && PDF_SIGNATURE.every((byte, i) => bytes[i] === byte)
  );
}

/** The first bytes as text: printable ASCII kept, every other byte shown as `.`. */
function printableHead(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes.subarray(0, NOT_PDF_HEAD_BYTES)) {
    text += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".";
  }
  return text;
}

/**
 * A booklet link answered with a body that is not a PDF (no `%PDF-` at the start), such as a
 * bot-check page. The message carries no URL, so the retry layer keeps this class.
 */
class NotPdfError extends NonRetriableError {
  constructor(status: number, contentType: string | null, bytes: Uint8Array) {
    super(
      `HTTP ${status}, content type ${contentType ?? "none"}, first bytes ${JSON.stringify(printableHead(bytes))}`,
    );
    this.name = "NotPdfError";
  }
}

/**
 * Downloads a results file; a body that is not a PDF, or for a `.xlsx` or `.docx` link not a zip,
 * throws `NotPdfError` before any write.
 */
export async function downloadPdf(
  url: string,
  destPath: string,
  allowLoopback = false,
  http?: HttpRetryOptions,
): Promise<{ sha256: string }> {
  const { hostname: host, pathname } = new URL(url);
  const office = OFFICE_FILE.test(pathname);
  const bytes = await fetchWithBoundedRedirects(
    url,
    async (res, finalUrl) => {
      if (!res.ok) {
        throw new NonRetriableError(`Failed to download PDF from ${host}: HTTP ${res.status}`);
      }
      const finalHost = new URL(finalUrl).hostname;
      const bytes = await readCappedBytes(
        res,
        MAX_PDF_BYTES,
        () =>
          new IntakeLimitError(
            "pdf-bytes",
            `PDF response exceeds ${MAX_PDF_BYTES} bytes from ${finalHost}`,
          ),
      );
      if (office ? !isZip(bytes) : !startsWithPdfSignature(bytes)) {
        throw new NotPdfError(res.status, res.headers.get("content-type"), bytes);
      }
      return bytes;
    },
    allowLoopback,
    { allowFileHostRedirects: true, http },
  );
  return saveWithHash(bytes, destPath);
}

/** A request to the Worker API: adds the Access service-token headers and explains an Access refusal. */
function apiRequest<T>(
  opts: Pick<IngestCliOptions, "local" | "accessHeaders">,
  url: string,
  init: RequestInit & { headers: Record<string, string> },
  consume: (res: Response) => Promise<T>,
  http?: HttpRetryOptions,
): Promise<T> {
  return requestWithRetry(
    url,
    { ...init, headers: { ...init.headers, ...opts.accessHeaders } },
    consume,
    { ...http, accessProtected: !opts.local, reportRefusal: true },
  );
}

/**
 * Reads a stored original from the Worker's private raw route. This request carries the bearer
 * token to the Worker only: it never follows a redirect and never touches the source site.
 */
async function downloadStoredPdf(
  opts: IngestCliOptions,
  sha256: string,
  destPath: string,
  http?: HttpRetryOptions,
): Promise<void> {
  const rawUrl = new URL(`/api/ingest/raw/${sha256}`, opts.apiUrl).href;
  const bytes = await apiRequest(
    opts,
    rawUrl,
    {
      redirect: "error",
      headers: { authorization: `Bearer ${opts.token}`, accept: "application/pdf" },
    },
    async (res) => {
      if (!res.ok) {
        throw new NonRetriableError(`Stored PDF request failed for ${sha256}: HTTP ${res.status}`);
      }
      return readCappedBytes(
        res,
        MAX_PDF_BYTES,
        () =>
          new IntakeLimitError(
            "pdf-bytes",
            `PDF response exceeds ${MAX_PDF_BYTES} bytes for stored ${sha256}`,
          ),
      );
    },
    http,
  );
  const saved = await saveWithHash(bytes, destPath);
  if (saved.sha256 !== sha256) {
    throw new NonRetriableError(`Stored PDF for ${sha256} does not match its SHA-256`);
  }
}

/** The text of a booklet's PDF is over the cap: the converter's output is cut off and refused. */
export class OversizedTextError extends Error {
  constructor(readonly maxBytes: number) {
    super(`extracted text over ${maxBytes} bytes`);
    this.name = "OversizedTextError";
  }
}

const STDERR_KEEP_BYTES = 64 * 1024;

/** Longest one `pdftotext` run may take, from spawn through exit and both pipes draining. */
export const CONVERTER_TIMEOUT_MS = 120_000;

/** The converter ran past its deadline and was killed. */
class ConverterTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`pdftotext timed out after ${timeoutMs} ms`);
    this.name = "ConverterTimeoutError";
  }
}

/** What `drainStderr` needs of a stream reader. */
interface ByteReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}

/** Reads a stream to its end, keeping its first 64 KiB as text; never rejects. */
async function drainStderr(reader: ByteReader): Promise<string> {
  const kept: Uint8Array[] = [];
  let keptBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      if (keptBytes < STDERR_KEEP_BYTES) {
        const part = value.subarray(0, STDERR_KEEP_BYTES - keptBytes);
        kept.push(part);
        keptBytes += part.byteLength;
      }
    }
  } catch {
    // A broken pipe ends the drain; what was read is the message.
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream already closed.
    }
  }
  return new TextDecoder().decode(Buffer.concat(kept));
}

/**
 * The text of a downloaded or stored results file: a workbook or document is unpacked here, any
 * other file goes to `pdftotext`. A zip that cannot be unpacked has no text: the file is counted
 * unsupported, not failed. `source` names the file in the log.
 */
export async function extractResultsText(
  path: string,
  timeoutMs: number,
  source: string,
): Promise<string> {
  const file = Bun.file(path);
  if (!isZip(await file.slice(0, 4).bytes())) {
    return extractTextFromPdf(path, undefined, timeoutMs);
  }
  let text: string;
  try {
    text = officeText(await file.bytes());
  } catch (err) {
    console.error(
      `Office file not read (${source}): ${err instanceof Error ? err.message : String(err)}`,
    );
    return "";
  }
  if (Buffer.byteLength(text) > MAX_BOOKLET_TEXT_BYTES) {
    throw new OversizedTextError(MAX_BOOKLET_TEXT_BYTES);
  }
  return text;
}

/**
 * Runs `pdftotext -layout` with only `PATH` in its environment and no standard input. One deadline
 * covers spawn through exit and both pipes draining: at `timeoutMs` the converter gets SIGKILL,
 * both pipes are cancelled, and the call throws `ConverterTimeoutError`.
 */
export async function extractTextFromPdf(
  pdfPath: string,
  maxBytes = MAX_BOOKLET_TEXT_BYTES,
  timeoutMs = CONVERTER_TIMEOUT_MS,
): Promise<string> {
  const proc = Bun.spawn(["pdftotext", "-layout", pdfPath, "-"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
  });
  const stdout = proc.stdout.getReader();
  const stderrReader = proc.stderr.getReader();
  const stderrDrain = drainStderr(stderrReader);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGKILL");
    } catch {
      // The converter already exited.
    }
    stdout.cancel().catch(() => undefined);
    stderrReader.cancel().catch(() => undefined);
  }, timeoutMs);
  const chunks: Uint8Array[] = [];
  let total = 0;
  let oversized = false;
  let readFailure: unknown;
  try {
    try {
      for (;;) {
        const { done, value } = await stdout.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          oversized = true;
          break;
        }
        chunks.push(value);
      }
    } catch (err) {
      readFailure = err;
    }
    if (oversized || readFailure !== undefined) {
      stdout.cancel().catch(() => undefined);
      proc.kill();
    }
    // The deadline stays armed until the process has exited and stderr has drained.
    const exitCode = await proc.exited;
    const stderr = await stderrDrain;
    if (timedOut) throw new ConverterTimeoutError(timeoutMs);
    if (oversized) throw new OversizedTextError(maxBytes);
    if (readFailure !== undefined) throw readFailure;
    if (exitCode !== 0) {
      throw new Error(`pdftotext failed with exit code ${exitCode}: ${stderr}`);
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
  } finally {
    clearTimeout(timer);
    try {
      stdout.releaseLock();
    } catch {
      // The stream already closed.
    }
  }
}

/** Reads a stored original: a results file, or the bundle of a database meet's pages. */
async function readStoredOriginal(
  path: string,
  converterTimeoutMs: number,
  sha256: string,
): Promise<ParsedBooklet> {
  const file = Bun.file(path);
  if ((await file.slice(0, DPC_CONTENT_BEGIN.length).text()) === DPC_CONTENT_BEGIN) {
    return parseDpcMeet(await file.text());
  }
  return parseBooklet(await extractResultsText(path, converterTimeoutMs, `sha256 ${sha256}`));
}

// Largest extracted booklet text the ingest parses (bytes of `pdftotext` standard output). A larger
// text is refused before upload and counted unsupported.
export const MAX_BOOKLET_TEXT_BYTES = 8 * 1024 * 1024;

// The pass's time limit when the caller names none. It ends well inside 45 minutes: a nightly that
// started from a checkout with that run limit passes no `--max-seconds` to the ingest it updates.
export const DEFAULT_MAX_SECONDS = 30 * 60;

// D1 rows one booklet can write, rounded up from the largest booklet seen (18,400 rows, the 2023
// Junior National Diving Festival). The run keeps this much room before each attempt, so one more
// booklet never takes it past `--max-rows`.
export const BOOKLET_ROW_CEILING = 19_000;
// D1 rows the season calendar can write: up to 100 entries deleted and inserted, plus the season row.
export const CALENDAR_ROW_CEILING = 500;

// Booklet writes in a row the store may fail to take before the pass ends.
const STORE_FAILURE_LIMIT = 3;

// The Internet Archive takes seconds to minutes per copy, and the nightly stops a run after 120
// minutes: once a pass has spent this long on archived copies, the rest wait for the next run.
const ARCHIVE_TIME_LIMIT_MS = 30 * 60_000;

function parseStateResponse(text: string, context: string): IngestStateResponse {
  const obj = parseJsonObject(text, context);
  if (!Array.isArray(obj.files) || !Array.isArray(obj.observations)) {
    throw new NonRetriableError(`${context}: malformed state payload`);
  }
  for (const file of obj.files) {
    if (
      typeof file !== "object" ||
      file === null ||
      typeof (file as { sha256?: unknown }).sha256 !== "string" ||
      typeof (file as { url?: unknown }).url !== "string" ||
      typeof (file as { parser_version?: unknown }).parser_version !== "string"
    ) {
      throw new NonRetriableError(`${context}: malformed state file entry`);
    }
  }
  for (const field of [obj.divers, obj.candidatePairs]) {
    if (field !== undefined && !Array.isArray(field)) {
      throw new NonRetriableError(`${context}: malformed state payload`);
    }
  }
  if (obj.next !== undefined && typeof obj.next !== "string") {
    throw new NonRetriableError(`${context}: malformed state payload`);
  }
  return obj as unknown as IngestStateResponse;
}

/**
 * One page of the state. `failure` starts the error of a refused page, `context` that of an
 * unreadable one.
 */
function fetchStatePage(
  opts: Pick<IngestCliOptions, "local" | "accessHeaders">,
  url: URL,
  headers: Record<string, string>,
  failure: string,
  context: string,
  http: HttpRetryOptions | undefined,
): Promise<IngestStateResponse> {
  return apiRequest(
    opts,
    url.href,
    { redirect: "error", headers },
    async (res) => {
      if (!res.ok) throw new NonRetriableError(`${failure}: HTTP ${res.status}`);
      return parseStateResponse(await res.text(), context);
    },
    { retryDelaysMs: D1_RETRY_DELAYS_MS, ...http },
  );
}

// The longest wait between two pages of the state: the time D1 counts an overload over.
const STATE_PAUSE_LIMIT_MS = 10_000;

/** The whole `?dedup=1` state: the first page with every later page's observations and dates. */
async function fetchFreshState(
  opts: Pick<IngestCliOptions, "local" | "accessHeaders" | "apiUrl" | "token">,
  http: HttpRetryOptions | undefined,
): Promise<IngestStateResponse> {
  const url = new URL("/api/ingest/state?dedup=1", opts.apiUrl);
  const headers = {
    authorization: `Bearer ${opts.token}`,
    accept: "application/json",
    [INGEST_STEP_HEADER]: "reconcile",
  };
  let state: IngestStateResponse | undefined;
  let after = "";
  const pause = http?.sleep ?? sleepWithSignal;
  for (;;) {
    const startedAt = performance.now();
    const page = await fetchStatePage(
      opts,
      url,
      headers,
      "Fresh-state request failed",
      "Fresh-state response",
      http,
    );
    if (state === undefined) state = page;
    else {
      for (const observation of page.observations) state.observations.push(observation);
      for (const diver of page.divers ?? []) state.divers?.push(diver);
    }
    if (page.next === undefined) return state;
    if (page.next <= after) throw new NonRetriableError("Fresh-state pages do not advance");
    after = page.next;
    url.searchParams.set("after", after);
    // Pages asked for back to back overload D1: it gets twice a page's time to serve others.
    await pause(Math.min(2 * (performance.now() - startedAt), STATE_PAUSE_LIMIT_MS), http?.signal);
  }
}

function formatSafeError(err: unknown, token: string): string {
  const msg = err instanceof Error ? err.message : String(err);
  return token ? msg.replaceAll(token, "[REDACTED]") : msg;
}

/**
 * The per-booklet parser diagnostics line: problem count, the lines, and a count per kind of reason
 * (`problemKind`). It never holds names.
 */
export function problemsLogLine(sha256: string, problems: readonly BookletProblem[]): string {
  const lines = Array.from(new Set(problems.map((p) => p.line))).sort((a, b) => a - b);
  const reasons: Record<string, number> = {};
  for (const { reason } of problems) {
    const kind = problemKind(reason);
    reasons[kind] = (reasons[kind] ?? 0) + 1;
  }
  return JSON.stringify({ sha256, problems: problems.length, lines, reasons });
}

/**
 * A write the store did not take, after the request's own retries: HTTP 5xx, a timeout or no
 * connection. A refusal or an unreadable answer is not one.
 */
function isStoreFailure(err: unknown): boolean {
  if (err instanceof HttpStatusError) return err.status >= 500;
  return !(err instanceof NonRetriableError);
}

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt) / 1000;
}

/** What a caller of `runIngest` can inject. */
export interface IngestRunOptions {
  http?: HttpRetryOptions;
  /** Longest one `pdftotext` run may take; defaults to `CONVERTER_TIMEOUT_MS`. */
  converterTimeoutMs?: number;
  /** The database meets to read; defaults to `DPC_MEETS`. */
  dpcMeets?: readonly DpcMeet[];
  /** Time a pass may spend downloading archived copies; defaults to `ARCHIVE_TIME_LIMIT_MS`. */
  archiveTimeLimitMs?: number;
}

export async function runIngest(
  cliArgs: string[],
  options: IngestRunOptions = {},
): Promise<IngestRunSummary> {
  const http = options.http;
  const converterTimeoutMs = options.converterTimeoutMs ?? CONVERTER_TIMEOUT_MS;
  const archiveTimeLimitMs = options.archiveTimeLimitMs ?? ARCHIVE_TIME_LIMIT_MS;
  const opts = parseCliArgs(cliArgs);
  // When the backlog and the database meets stop being started (`--max-seconds`).
  const endsAt = performance.now() + opts.maxSeconds * 1000;
  const tempDir = await mkdtemp(join(tmpdir(), "diveten-ingest-"));

  try {
    // 1. Fetch current known state from API
    // Only the stored files are used from this read, and the first page holds them all.
    const stateUrl = new URL("/api/ingest/state", opts.apiUrl);
    const state = await fetchStatePage(
      opts,
      stateUrl,
      { authorization: `Bearer ${opts.token}`, accept: "application/json" },
      `Failed to fetch state from ${stateUrl}`,
      "Initial state response",
      http,
    ).catch((err) => {
      throw new Error(
        `Failed to fetch state from ${stateUrl}: ${formatSafeError(err, opts.token)}`,
      );
    });

    let ingestedCount = 0;
    let skippedCount = 0;
    let unsupportedCount = 0;
    let notPdfCount = 0;
    let deferredCount = 0;
    let failedCount = 0;
    let outOfSeasonCount = 0;
    // D1 rows used against `--max-rows`; see `IngestSummary.rowsWritten`. A booklet is attempted
    // only while the rows used plus `BOOKLET_ROW_CEILING` stay within `--max-rows`.
    let rowsUsed = 0;
    // The first coded daily-budget refusal from the Worker sets `workerFull`: nothing after it
    // downloads, uploads or mutates through the Worker. `workerDeferredBooklets` counts the booklets
    // deferred for that reason alone.
    let workerFull = false;
    let workerDeferredBooklets = 0;
    // Uploads and booklet POSTs the store failed to take since the last booklet it stored. At
    // `STORE_FAILURE_LIMIT` the pass ends: nothing more is downloaded or written, and what is left
    // is deferred. An upload alone does not reset the count: the POST after it may still fail.
    let storeFailures = 0;
    const storeStopped = () => storeFailures >= STORE_FAILURE_LIMIT;
    const countStoreFailure = (err: unknown): never => {
      if (!http?.signal?.aborted && isStoreFailure(err)) {
        storeFailures++;
        if (storeFailures === STORE_FAILURE_LIMIT) {
          console.error(
            `The store is not accepting writes: ${STORE_FAILURE_LIMIT} failed in a row. The pass ends here and the rest waits for the next run.`,
          );
        }
      }
      throw err;
    };

    let pairingRefused = false;
    const emitSummary = (candidatesInserted: number): IngestRunSummary => {
      const summary: IngestRunSummary = {
        ingested: ingestedCount,
        skipped: skippedCount,
        unsupported: unsupportedCount,
        notPdf: notPdfCount,
        outOfSeason: outOfSeasonCount,
        deferred: deferredCount,
        failed: failedCount,
        candidatesInserted,
        rowsWritten: rowsUsed,
        workerBudgetRefused: workerFull,
        workerDeferredBooklets,
        ...(pairingRefused ? { pairingRefused } : {}),
      };
      console.log(JSON.stringify(summary));
      return summary;
    };

    // A source page, link list or PDF-list intake went over its limit: one failure, a fixed reason,
    // and the run ends with its summary before any PDF is read or reconciliation starts.
    const stopIntake = (err: IntakeLimitError): IngestRunSummary => {
      failedCount++;
      console.error(`Source intake stopped: ${err.message}`);
      return emitSummary(0);
    };
    const mutationHttp: HttpRetryOptions = {
      ...http,
      dailyBudgetCode: INGEST_DAILY_WRITE_BUDGET_CODE,
    };
    // The pairing writes follow the long fresh read, when D1 is likeliest to refuse.
    const pairingHttp: HttpRetryOptions = {
      retryDelaysMs: D1_RETRY_DELAYS_MS,
      ...mutationHttp,
    };

    // Parser diagnostics go to stderr: line numbers and reason counts, never names.
    const reportProblems = (sha256: string, booklet: ParsedBooklet) => {
      if (booklet.problems.length === 0) return;
      console.error(problemsLogLine(sha256, booklet.problems));
    };

    // POST one parsed booklet to the ingest API.
    const postBooklet = (
      source: IngestRequestBody["source"],
      booklet: ParsedBooklet,
      reread: boolean,
    ): Promise<IngestResponse> => {
      const ingestUrl = new URL("/api/ingest", opts.apiUrl).href;
      const payload: IngestRequestBody = reread ? { source, booklet, reread } : { source, booklet };
      return apiRequest(
        opts,
        ingestUrl,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${opts.token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(payload),
        },
        async (res) => {
          if (!res.ok) {
            throw new NonRetriableError(
              `Ingest API failed for ${source.sha256}: HTTP ${res.status}`,
            );
          }
          const postBodyText = await res.text();
          const parsed = parseJsonObject(postBodyText, `Ingest API response for ${source.sha256}`);
          if (parsed.status !== "ingested" && parsed.status !== "skipped") {
            throw new NonRetriableError(
              `Unexpected ingest status for ${source.sha256}: ${String(parsed.status)}`,
            );
          }
          return parsed as unknown as IngestResponse;
        },
        mutationHttp,
      ).then((result) => {
        storeFailures = 0;
        return result;
      }, countStoreFailure);
    };

    const logBooklet = (
      sha256: string,
      booklet: ParsedBooklet,
      result: IngestResponse,
      startedAt: number,
    ) => {
      console.log(
        JSON.stringify({
          kind: "booklet",
          sha256,
          problems:
            "problems" in result && typeof result.problems === "number"
              ? result.problems
              : booklet.problems.length,
          operation: result.status === "ingested" ? result.operation : "skipped",
          // A skipped answer cannot prove what an earlier unacknowledged request wrote.
          rowsWritten: result.status === "ingested" ? result.rowsWritten : null,
          elapsedSeconds: elapsedSince(startedAt),
        }),
      );
    };

    // Stores the original through the Worker API; `POST /api/ingest` follows.
    const uploadOriginal = (sha256: string, bytes: Uint8Array): Promise<void> =>
      apiRequest(
        opts,
        new URL(`/api/ingest/raw/${sha256}`, opts.apiUrl).href,
        {
          method: "PUT",
          redirect: "error",
          headers: {
            authorization: `Bearer ${opts.token}`,
            "content-type": "application/pdf",
            accept: "application/json",
          },
          body: bytes,
        },
        async (res) => {
          if (!res.ok) {
            throw new NonRetriableError(`Raw upload failed for ${sha256}: HTTP ${res.status}`);
          }
          const rawBodyText = await res.text();
          const parsed = parseJsonObject(rawBodyText, `Raw upload response for ${sha256}`);
          if (parsed.status !== "stored" && parsed.status !== "exists") {
            throw new NonRetriableError(
              `Unexpected raw upload status for ${sha256}: ${String(parsed.status)}`,
            );
          }
        },
        http,
      ).catch(countStoreFailure);

    // Set once a stored booklet's POST is attempted: even a lost answer may have committed rows.
    let rereadPostAttempted = false;
    if (opts.reread) {
      // 2. Stored files with an older parser version, in hash order, from the Worker's own storage
      const outdated: Array<{ sha256: string; url: string }> = [];
      for (const file of [...state.files].sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1))) {
        if (compareParserVersions(file.parser_version, BOOKLET_PARSER_VERSION) < 0) {
          outdated.push(file);
        } else {
          skippedCount++;
        }
      }

      for (const file of outdated) {
        if (http?.signal?.aborted) {
          throw new Error("Ingest aborted");
        }
        if (storeStopped() || workerFull || rowsUsed + BOOKLET_ROW_CEILING > opts.maxRows) {
          deferredCount++;
          if (workerFull) workerDeferredBooklets++;
          continue;
        }
        const sha256 = file.sha256.toLowerCase();
        const tempPdfPath = join(tempDir, `stored-${sha256}.pdf`);
        const startedAt = performance.now();
        // Set while a POST is unanswered: a lost answer may hide committed rows.
        let postUnanswered = false;
        try {
          await downloadStoredPdf(opts, sha256, tempPdfPath, http);
          const booklet = await readStoredOriginal(tempPdfPath, converterTimeoutMs, sha256);
          if (booklet.events.length === 0) {
            reportProblems(sha256, booklet);
            throw new Error(`Re-read of ${sha256} produced no events`);
          }
          reportProblems(sha256, booklet);
          rereadPostAttempted = true;
          postUnanswered = true;
          const result = await postBooklet(
            {
              url: file.url,
              sha256,
              fetchedAt: new Date().toISOString(),
              parserVersion: BOOKLET_PARSER_VERSION,
            },
            booklet,
            true,
          );
          postUnanswered = false;
          // A skipped answer cannot prove what an earlier unacknowledged request wrote.
          rowsUsed += result.status === "ingested" ? result.rowsWritten : BOOKLET_ROW_CEILING;
          if (result.status === "skipped") skippedCount++;
          else ingestedCount++;
          logBooklet(sha256, booklet, result, startedAt);
        } catch (err) {
          if (err instanceof IngestDailyBudgetError) {
            // The Worker answered with its refusal: nothing was written, so no rows are charged.
            workerFull = true;
            deferredCount++;
            workerDeferredBooklets++;
          } else {
            if (postUnanswered && !wroteNothing(err)) rowsUsed += BOOKLET_ROW_CEILING;
            if (http?.signal?.aborted) {
              throw err;
            }
            failedCount++;
            console.error(`Stored booklet failed (${sha256}): ${formatSafeError(err, opts.token)}`);
          }
        } finally {
          await rm(tempPdfPath, { force: true });
        }
      }
    } else {
      const knownShas = new Set<string>((state.files ?? []).map((f) => f.sha256.toLowerCase()));

      // 2. Find the season pages on the results index, store the newest one's calendar, then
      // discover PDFs across sources
      let expanded: ExpandedSeasons;
      try {
        expanded = await expandSeasonIndex(opts.sourcePages, opts.seasonIndex, opts.local, http);
      } catch (err) {
        if (err instanceof IntakeLimitError && !http?.signal?.aborted) return stopIntake(err);
        throw err;
      }
      const { pages, seasons } = expanded;
      if (seasons.length > 0) {
        const newest = seasons[0];
        if (workerFull || rowsUsed + CALENDAR_ROW_CEILING > opts.maxRows) {
          console.log(
            JSON.stringify({ kind: "calendar", season: newest.season, status: "deferred" }),
          );
        } else {
          const startedAt = performance.now();
          // Set while the PUT is unanswered: a lost answer may hide committed rows.
          let putUnanswered = false;
          try {
            const { html, url: pageUrl } = await fetchWithBoundedRedirects(
              newest.url,
              async (res, finalUrl) => {
                if (!res.ok) {
                  throw new NonRetriableError(
                    `Failed to fetch season page from ${new URL(newest.url).hostname}: HTTP ${res.status}`,
                  );
                }
                return { html: await readHtmlText(res, finalUrl), url: res.url || finalUrl };
              },
              opts.local,
              { http },
            );
            const entries = await parseSeasonCalendar(html, pageUrl, opts.local);
            if (entries.length === 0) {
              throw new Error(`no calendar entries on ${pageUrl}`);
            }
            const calendarUrl = new URL("/api/ingest/calendar", opts.apiUrl).href;
            const body: CalendarRequestBody = {
              season: newest.season,
              sourceUrl: pageUrl,
              entries,
            };
            putUnanswered = true;
            const result = await apiRequest(
              opts,
              calendarUrl,
              {
                method: "PUT",
                redirect: "error",
                headers: {
                  authorization: `Bearer ${opts.token}`,
                  "content-type": "application/json",
                  accept: "application/json",
                },
                body: JSON.stringify(body),
              },
              async (res) => {
                if (!res.ok) {
                  throw new NonRetriableError(`Calendar PUT failed: HTTP ${res.status}`);
                }
                const parsed = parseJsonObject(await res.text(), "Calendar PUT response");
                if (
                  (parsed.status !== "replaced" && parsed.status !== "unchanged") ||
                  typeof parsed.rowsWritten !== "number"
                ) {
                  throw new NonRetriableError(
                    "Calendar PUT response: missing status or numeric rowsWritten",
                  );
                }
                return parsed as unknown as CalendarResponse;
              },
              mutationHttp,
            );
            putUnanswered = false;
            rowsUsed += result.rowsWritten;
            console.log(
              JSON.stringify({
                kind: "calendar",
                season: newest.season,
                entries: entries.length,
                status: result.status,
                rowsWritten: result.rowsWritten,
                elapsedSeconds: elapsedSince(startedAt),
              }),
            );
          } catch (err) {
            // An over-limit calendar page stops the whole intake, not just the calendar.
            if (err instanceof IntakeLimitError && !http?.signal?.aborted) {
              return stopIntake(err);
            }
            if (err instanceof IngestDailyBudgetError) {
              // Refused, not failed: the calendar is retried on the next run.
              workerFull = true;
              console.log(
                JSON.stringify({ kind: "calendar", season: newest.season, status: "deferred" }),
              );
            } else {
              if (putUnanswered && !wroteNothing(err)) rowsUsed += CALENDAR_ROW_CEILING;
              if (http?.signal?.aborted) {
                throw err;
              }
              failedCount++;
              console.error(`Calendar failed (${newest.url}): ${formatSafeError(err, opts.token)}`);
              console.log(
                JSON.stringify({ kind: "calendar", season: newest.season, status: "failed" }),
              );
            }
          }
        }
      }
      let pdfUrls: string[];
      try {
        pdfUrls = await discoverPdfs(pages, opts.local, http, seasons);
      } catch (err) {
        if (err instanceof IntakeLimitError && !http?.signal?.aborted) return stopIntake(err);
        throw err;
      }
      if (pdfUrls.length === 0) {
        throw new Error("no supported booklets: zero PDF links discovered");
      }
      pdfUrls.push(...unreadListedBooklets(pdfUrls, opts.listedBooklets, state.files));
      const listed = new Set(opts.listedBooklets);
      const ontario = new Set(ONTARIO_BOOKLETS);
      // Database meets this run still has to read, newest first. A stored meet's pages are never
      // asked for again.
      const { dpcBase } = opts;
      const knownUrls = new Set(state.files.map((file) => file.url));
      const waiting =
        dpcBase === null
          ? []
          : (options.dpcMeets ?? DPC_MEETS)
              .filter(([, , startDate]) => !isBeforeFirstSeason(startDate))
              .map((meet) => dpcMeetUrl(dpcBase, meet))
              .filter((url) => !knownUrls.has(url));
      // Rows the booklets listed outside Ontario leave free for this run's database meets.
      const databaseRows = Math.min(waiting.length, DPC_MEETS_PER_RUN) * DPC_MEET_ROWS;
      // Time this pass has spent downloading archived copies.
      let archiveMs = 0;

      // 3. Process each PDF, newest season first (see discoverPdfs)
      for (let i = 0; i < pdfUrls.length; i++) {
        if (http?.signal?.aborted) {
          throw new Error("Ingest aborted");
        }
        const pdfUrl = pdfUrls[i];
        const tempPdfPath = join(tempDir, `booklet-${i}.pdf`);
        const isListed = listed.has(pdfUrl);
        const isArchived = isListed && new URL(pdfUrl).hostname === "web.archive.org";
        // Listed for another province: it gives way to the database meets and to the time limit.
        const isBacklog = isListed && !ontario.has(pdfUrl);
        const rowLimit = opts.maxRows - (isBacklog ? databaseRows : 0);
        const outOfRows = workerFull || rowsUsed + BOOKLET_ROW_CEILING > rowLimit;

        // Set while a POST is unanswered: a lost answer may hide committed rows.
        let postUnanswered = false;
        // Set once the PDF is downloaded: the refusal log names it.
        let sha256 = "";
        try {
          // A listed booklet is asked for only until stored, so with no rows or time left, or the
          // time for archived copies used up, it waits for the next run without a download.
          if (
            storeStopped() ||
            (isListed && outOfRows) ||
            (isBacklog && performance.now() >= endsAt) ||
            (isArchived && archiveMs >= archiveTimeLimitMs)
          ) {
            deferredCount++;
            if (workerFull) workerDeferredBooklets++;
            continue;
          }

          const requestedAt = performance.now();
          ({ sha256 } = await downloadPdf(pdfUrl, tempPdfPath, opts.local, http).finally(() => {
            if (isArchived) archiveMs += performance.now() - requestedAt;
          }));

          if (knownShas.has(sha256)) {
            skippedCount++;
            continue;
          }

          if (outOfRows) {
            deferredCount++;
            if (workerFull) workerDeferredBooklets++;
            continue;
          }

          // Extract layout text
          const text = await extractResultsText(
            tempPdfPath,
            converterTimeoutMs,
            `${pdfUrl}, sha256 ${sha256}`,
          );
          const booklet = parseBooklet(text);

          // Unsupported check
          if (booklet.events.length === 0) {
            // Every file with no booklet page says only that: an invitation, a timetable.
            if (booklet.problems.some((p) => p.reason !== "no results pages")) {
              reportProblems(sha256, booklet);
            }
            unsupportedCount++;
            continue;
          }

          // A meet before the oldest season read (a diving.ca link naming 2023 can be a spring 2023
          // meet): read, never uploaded or stored.
          if (isBeforeFirstSeason(booklet.meet.startDate)) {
            outOfSeasonCount++;
            continue;
          }

          reportProblems(sha256, booklet);
          const startedAt = performance.now();

          // The original goes in before `POST /api/ingest`.
          await uploadOriginal(sha256, await Bun.file(tempPdfPath).bytes());

          postUnanswered = true;
          const resJson = await postBooklet(
            {
              url: pdfUrl,
              sha256,
              fetchedAt: new Date().toISOString(),
              parserVersion: BOOKLET_PARSER_VERSION,
            },
            booklet,
            false,
          );
          postUnanswered = false;
          rowsUsed += resJson.status === "ingested" ? resJson.rowsWritten : BOOKLET_ROW_CEILING;

          ingestedCount++;
          knownShas.add(sha256);
          logBooklet(sha256, booklet, resJson, startedAt);
        } catch (err) {
          if (err instanceof IngestDailyBudgetError) {
            // The Worker answered with its refusal: nothing was written, so no rows are charged.
            workerFull = true;
            deferredCount++;
            workerDeferredBooklets++;
          } else {
            if (postUnanswered && !wroteNothing(err)) rowsUsed += BOOKLET_ROW_CEILING;
            if (http?.signal?.aborted) {
              throw err;
            }
            // A listed booklet its site has removed: nothing to read there, and nothing to fix nightly.
            if (
              err instanceof HttpStatusError &&
              (err.status === 404 || err.status === 410) &&
              isListed
            ) {
              console.error(`Listed booklet gone: HTTP ${err.status} (${pdfUrl})`);
              continue;
            }
            if (err instanceof NotPdfError) {
              console.error(`Booklet not a PDF (${pdfUrl}): ${err.message}`);
              notPdfCount++;
              continue;
            }
            if (err instanceof IntakeLimitError && err.limit === "pdf-bytes") {
              console.error(`Booklet refused (${pdfUrl}): ${err.message}`);
              unsupportedCount++;
              continue;
            }
            if (err instanceof OversizedTextError) {
              console.error(
                `Booklet refused (${pdfUrl}): extracted text over ${MAX_BOOKLET_TEXT_BYTES} bytes, sha256 ${sha256}`,
              );
              unsupportedCount++;
              continue;
            }
            // An archived copy that did not download: nothing is stored. A timeout, a network
            // error, a 429 or a 5xx can pass, so it counts as deferred; a refusal is only logged.
            if (isArchived && sha256 === "") {
              const refused =
                err instanceof NonRetriableError ||
                (err instanceof HttpStatusError && !err.retriable);
              if (!refused) deferredCount++;
              console.error(
                `Archived booklet ${refused ? "refused" : "not served"} (${pdfUrl}): ${formatSafeError(err, opts.token)}`,
              );
              continue;
            }
            failedCount++;
            console.error(
              `Booklet failed (${pdfUrl}): ${formatSafeError(err, opts.token)}${
                err instanceof ConverterTimeoutError ? `, sha256 ${sha256}` : ""
              }`,
            );
          }
        } finally {
          await rm(tempPdfPath, { force: true });
        }
      }

      // Guard: zero readable/previously ingested/failed/not-a-PDF booklets
      if (
        ingestedCount === 0 &&
        skippedCount === 0 &&
        deferredCount === 0 &&
        failedCount === 0 &&
        notPdfCount === 0 &&
        outOfSeasonCount === 0
      ) {
        throw new Error("no supported booklets: zero readable or previously ingested booklets");
      }

      // 4. Meets of the federation's database that no booklet holds, newest first, up to a number a
      // run.
      if (waiting.length > 0) {
        // Ends a meet being read when the pass's time is up.
        const timeUp = AbortSignal.timeout(Math.max(0, Math.floor(endsAt - performance.now())));
        const readMeet = dpcMeetReader({
          ...http,
          signal: http?.signal ? AbortSignal.any([http.signal, timeUp]) : timeUp,
        });
        // Meets whose pages were read; one that lists no event costs a single request.
        let taken = 0;
        for (const [at, meetUrl] of waiting.entries()) {
          if (http?.signal?.aborted) {
            throw new Error("Ingest aborted");
          }
          // Every meet still waiting is deferred, those over the number a run reads too: the
          // daytime run goes by that count.
          const left = waiting.length - at;
          if (taken === DPC_MEETS_PER_RUN || performance.now() >= endsAt) {
            deferredCount += left;
            break;
          }
          if (storeStopped() || workerFull || rowsUsed + BOOKLET_ROW_CEILING > opts.maxRows) {
            deferredCount += left;
            if (workerFull) workerDeferredBooklets += left;
            break;
          }

          let bundle: string;
          try {
            bundle = await readMeet(meetUrl);
          } catch (err) {
            if (http?.signal?.aborted) throw err;
            if (timeUp.aborted) {
              deferredCount += left;
              break;
            }
            failedCount++;
            console.error(`Database meet failed (${meetUrl}): ${formatSafeError(err, opts.token)}`);
            // One bad page fails its meet only. A refusal, or a host that does not answer, is left
            // alone for the rest of the run.
            const badPage =
              err instanceof NonRetriableError ||
              (err instanceof HttpStatusError && err.status !== 403 && err.status !== 429);
            if (!badPage) break;
            taken++;
            continue;
          }
          if (bundle !== "") taken++;
          const booklet = parseDpcMeet(bundle);
          if (booklet.events.length === 0) {
            unsupportedCount++;
            continue;
          }

          const bytes = new TextEncoder().encode(bundle);
          const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
          reportProblems(sha256, booklet);
          const startedAt = performance.now();
          let postUnanswered = false;
          try {
            await uploadOriginal(sha256, bytes);
            postUnanswered = true;
            const result = await postBooklet(
              {
                url: meetUrl,
                sha256,
                fetchedAt: new Date().toISOString(),
                parserVersion: BOOKLET_PARSER_VERSION,
              },
              booklet,
              false,
            );
            postUnanswered = false;
            rowsUsed += result.status === "ingested" ? result.rowsWritten : BOOKLET_ROW_CEILING;
            ingestedCount++;
            logBooklet(sha256, booklet, result, startedAt);
          } catch (err) {
            if (err instanceof IngestDailyBudgetError) {
              workerFull = true;
              deferredCount++;
              workerDeferredBooklets++;
              continue;
            }
            if (postUnanswered && !wroteNothing(err)) rowsUsed += BOOKLET_ROW_CEILING;
            if (http?.signal?.aborted) throw err;
            failedCount++;
            console.error(`Database meet failed (${meetUrl}): ${formatSafeError(err, opts.token)}`);
          }
        }
      }
    }

    // 5. Reconciliation: fetch fresh observations and generate candidate pairs. A re-read that
    // changed nothing sends nothing. This second state read of the pass carries
    // INGEST_STEP_HEADER, so the Worker's ingest log counts each pass once (/admin/status).
    let candidatesInserted = 0;
    let frenchCandidates = 0;
    let candidateRowsWritten = 0;
    if (!opts.reread || rereadPostAttempted) {
      if (workerFull || storeStopped()) {
        console.log(
          JSON.stringify({ kind: "candidates", status: "deferred", inserted: 0, rowsWritten: 0 }),
        );
      } else {
        const freshState = await fetchFreshState(opts, http).catch((err) => {
          throw new Error(`Fresh-state request failed: ${formatSafeError(err, opts.token)}`);
        });

        // A pairing write refused before any write fails the pass and still ends it with its summary:
        // without one the nightly counts the whole day's rows as spent.
        let frenchResult: FrenchPassResult | null;
        try {
          frenchResult = await runFrenchPass(freshState, {
            mergeExistingNames: opts.mergeExistingNames,
            apiUrl: opts.apiUrl,
            token: opts.token,
            accessHeaders: opts.accessHeaders,
            accessProtected: !opts.local,
            http: pairingHttp,
          });
        } catch (err) {
          throw new Error(`French-name pass failed: ${formatSafeError(err, opts.token)}`);
        }
        frenchCandidates = frenchResult?.candidates ?? 0;

        if (frenchResult?.refusal) {
          // Nothing more is posted.
          pairingRefused = true;
          console.error(
            `French-name pass failed: ${formatSafeError(frenchResult.refusal, opts.token)}`,
          );
        } else if (frenchResult?.deferred) {
          workerFull = true;
          console.log(
            JSON.stringify({ kind: "candidates", status: "deferred", inserted: 0, rowsWritten: 0 }),
          );
        } else {
          const candidates = generateCandidates(freshState.observations ?? []);
          const candUrl = new URL("/api/ingest/candidates", opts.apiUrl).href;
          const startedAt = performance.now();
          for (let start = 0; start < candidates.length; start += CANDIDATE_PAIR_CEILING) {
            const candReq: CandidatesRequestBody = {
              candidates: candidates.slice(start, start + CANDIDATE_PAIR_CEILING),
            };
            try {
              const candJson = await apiRequest(
                opts,
                candUrl,
                {
                  method: "POST",
                  redirect: "error",
                  headers: {
                    authorization: `Bearer ${opts.token}`,
                    "content-type": "application/json",
                    accept: "application/json",
                  },
                  body: JSON.stringify(candReq),
                },
                async (res) => {
                  if (!res.ok) {
                    throw new NonRetriableError(`Candidate POST failed: HTTP ${res.status}`);
                  }
                  const text = await res.text();
                  const parsed = parseJsonObject(text, "Candidate POST response");
                  if (
                    typeof parsed.inserted !== "number" ||
                    typeof parsed.rowsWritten !== "number"
                  ) {
                    throw new NonRetriableError(
                      "Candidate POST response: missing numeric inserted or rowsWritten field",
                    );
                  }
                  return parsed as unknown as CandidatesResponse;
                },
                pairingHttp,
              );
              candidatesInserted += candJson.inserted;
              candidateRowsWritten += candJson.rowsWritten;
            } catch (err) {
              if (err instanceof IngestDailyBudgetError) {
                workerFull = true;
                console.log(
                  JSON.stringify({
                    kind: "candidates",
                    status: "deferred",
                    inserted: candidatesInserted,
                    rowsWritten: candidateRowsWritten,
                  }),
                );
                break;
              }
              const failure = `Candidate POST failed: ${formatSafeError(err, opts.token)}`;
              if (!wroteNothing(err)) throw new Error(failure);
              pairingRefused = true;
              console.error(failure);
              console.log(
                JSON.stringify({
                  kind: "candidates",
                  status: "failed",
                  inserted: candidatesInserted,
                  rowsWritten: candidateRowsWritten,
                }),
              );
              break;
            }
          }
          if (!workerFull && !pairingRefused && candidates.length > 0) {
            console.log(
              JSON.stringify({
                kind: "candidates",
                inserted: candidatesInserted,
                rowsWritten: candidateRowsWritten,
                elapsedSeconds: elapsedSince(startedAt),
              }),
            );
          }
        }
      }
    }

    return emitSummary(candidatesInserted + frenchCandidates);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  runIngest(process.argv.slice(2))
    .then((summary) => {
      const notPdfOver = notPdfOverBound(summary);
      if (notPdfOver) {
        console.error(
          `Booklets not a PDF: ${summary.notPdf} of ${bookletsCounted(summary)}, over ${NOT_PDF_MAX_PERCENT}%`,
        );
      }
      if (summary.failed > 0 || summary.pairingRefused || notPdfOver) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
