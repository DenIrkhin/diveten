import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOKLET_PARSER_VERSION } from "../src/ingest/booklet.ts";
import type {
  CandidatesRequestBody,
  CandidatesResponse,
  IngestRequestBody,
  IngestResponse,
  IngestStateResponse,
} from "../src/ingest/types.ts";
import { generateCandidates } from "../src/match/names.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import {
  type HttpRetryOptions,
  NonRetriableError,
  parseJsonObject,
  requestWithRetry,
} from "./http.ts";
import {
  DEFAULT_SOURCE_PAGES,
  extractPdfLinksFromHtml,
  fetchWithBoundedRedirects,
  isHostAllowed,
} from "./sources.ts";

export interface IngestCliOptions {
  local: boolean;
  apiUrl: string;
  sourcePages: string[];
  token: string;
}

export interface IngestSummary {
  ingested: number;
  skipped: number;
  unsupported: number;
  deferred: number;
  failed: number;
  candidatesInserted: number;
}

export function parseCliArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): IngestCliOptions {
  let local = false;
  let apiUrl: string | undefined;
  const sourcePages: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--local") {
      local = true;
    } else if (arg === "--api-url") {
      if (i + 1 >= args.length) {
        throw new Error("--api-url requires a value");
      }
      apiUrl = args[++i];
    } else if (arg === "--source-page") {
      if (i + 1 >= args.length) {
        throw new Error("--source-page requires a value");
      }
      sourcePages.push(args[++i]);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const token = env.INGEST_TOKEN;
  if (!token) {
    throw new Error("Missing required INGEST_TOKEN environment variable");
  }

  if (local) {
    if (sourcePages.length === 0) {
      throw new Error("--local mode requires at least one --source-page");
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

  const finalPages = local
    ? sourcePages
    : sourcePages.length > 0
      ? sourcePages
      : DEFAULT_SOURCE_PAGES;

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
    token,
  };
}

export async function discoverPdfs(
  sourcePages: string[],
  allowLoopback = false,
  http?: HttpRetryOptions,
): Promise<string[]> {
  const discovered = new Set<string>();

  for (const pageUrl of sourcePages) {
    const pdfUrls = await fetchWithBoundedRedirects(
      pageUrl,
      async (res, finalUrl) => {
        if (!res.ok) {
          throw new NonRetriableError(`Failed to fetch source page ${pageUrl}: HTTP ${res.status}`);
        }
        const html = await res.text();
        return extractPdfLinksFromHtml(html, res.url || finalUrl, allowLoopback);
      },
      allowLoopback,
      { http },
    );
    for (const u of pdfUrls) {
      discovered.add(u);
    }
  }

  return Array.from(discovered);
}

export async function downloadPdf(
  url: string,
  destPath: string,
  allowLoopback = false,
  http?: HttpRetryOptions,
): Promise<{ sha256: string }> {
  const bytes = await fetchWithBoundedRedirects(
    url,
    async (res) => {
      if (!res.ok) {
        throw new NonRetriableError(`Failed to download PDF from ${url}: HTTP ${res.status}`);
      }
      return new Uint8Array(await res.arrayBuffer());
    },
    allowLoopback,
    { allowFileHostRedirects: true, http },
  );
  await Bun.write(destPath, bytes);

  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  const sha256 = hasher.digest("hex").toLowerCase();
  return { sha256 };
}

export async function extractTextFromPdf(pdfPath: string): Promise<string> {
  const proc = Bun.spawn(["pdftotext", "-layout", pdfPath, "-"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`pdftotext failed with exit code ${exitCode}: ${stderr}`);
  }
  return stdout;
}

// Workers Free allows 100,000 D1 rows written a day, and one booklet writes up to about 9,000.
export const MAX_NEW_BOOKLETS_PER_RUN = 5;

function parseStateResponse(text: string, context: string): IngestStateResponse {
  const obj = parseJsonObject(text, context);
  if (!Array.isArray(obj.files) || !Array.isArray(obj.observations)) {
    throw new NonRetriableError(`${context}: malformed state payload`);
  }
  return obj as unknown as IngestStateResponse;
}

function formatSafeError(err: unknown, token: string): string {
  const msg = err instanceof Error ? err.message : String(err);
  return token ? msg.replaceAll(token, "[REDACTED]") : msg;
}

export async function runIngest(
  cliArgs: string[],
  options: { maxNewBooklets?: number; http?: HttpRetryOptions } = {},
): Promise<IngestSummary> {
  const maxNewBooklets = options.maxNewBooklets ?? MAX_NEW_BOOKLETS_PER_RUN;
  const http = options.http;
  const opts = parseCliArgs(cliArgs);
  const tempDir = await mkdtemp(join(tmpdir(), "diveten-ingest-"));

  try {
    // 1. Fetch current known state from API
    const stateUrl = new URL("/api/ingest/state", opts.apiUrl).href;
    const state = await requestWithRetry(
      stateUrl,
      {
        redirect: "error",
        headers: {
          authorization: `Bearer ${opts.token}`,
          accept: "application/json",
        },
      },
      async (res) => {
        if (!res.ok) {
          throw new NonRetriableError(`Failed to fetch state from ${stateUrl}: HTTP ${res.status}`);
        }
        const text = await res.text();
        return parseStateResponse(text, "Initial state response");
      },
      http,
    ).catch((err) => {
      throw new Error(
        `Failed to fetch state from ${stateUrl}: ${formatSafeError(err, opts.token)}`,
      );
    });
    const knownShas = new Set<string>((state.files ?? []).map((f) => f.sha256.toLowerCase()));

    // 2. Discover PDFs across sources
    const pdfUrls = await discoverPdfs(opts.sourcePages, opts.local, http);
    if (pdfUrls.length === 0) {
      throw new Error("no supported booklets: zero PDF links discovered");
    }

    let ingestedCount = 0;
    let skippedCount = 0;
    let unsupportedCount = 0;
    let deferredCount = 0;
    let failedCount = 0;
    let newBookletAttempts = 0;
    // 3. Process each PDF
    for (let i = 0; i < pdfUrls.length; i++) {
      if (http?.signal?.aborted) {
        throw new Error("Ingest aborted");
      }
      const pdfUrl = pdfUrls[i];
      const tempPdfPath = join(tempDir, `booklet-${i}.pdf`);

      try {
        const { sha256 } = await downloadPdf(pdfUrl, tempPdfPath, opts.local, http);

        if (knownShas.has(sha256)) {
          skippedCount++;
          continue;
        }

        if (newBookletAttempts >= maxNewBooklets) {
          deferredCount++;
          continue;
        }

        // Extract layout text
        const text = await extractTextFromPdf(tempPdfPath);
        const booklet = parseIssBooklet(text);

        // Unsupported check
        if (booklet.events.length === 0) {
          unsupportedCount++;
          continue;
        }

        // Report parser diagnostics to stderr without names or reasons
        if (booklet.problems.length > 0) {
          const uniqueLines = Array.from(new Set(booklet.problems.map((p) => p.line))).sort(
            (a, b) => a - b,
          );
          const diagnostic = {
            sha256,
            problems: booklet.problems.length,
            lines: uniqueLines,
          };
          console.error(JSON.stringify(diagnostic));
        }

        // Upload raw original through Worker API before calling POST /api/ingest
        const rawUrl = new URL(`/api/ingest/raw/${sha256}`, opts.apiUrl).href;
        const pdfBytes = await Bun.file(tempPdfPath).bytes();
        await requestWithRetry(
          rawUrl,
          {
            method: "PUT",
            redirect: "error",
            headers: {
              authorization: `Bearer ${opts.token}`,
              "content-type": "application/pdf",
              accept: "application/json",
            },
            body: pdfBytes,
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
        );

        // POST parsed booklet to ingest API
        const ingestUrl = new URL("/api/ingest", opts.apiUrl).href;
        const payload: IngestRequestBody = {
          source: {
            url: pdfUrl,
            sha256,
            fetchedAt: new Date().toISOString(),
            parserVersion: BOOKLET_PARSER_VERSION,
          },
          booklet,
        };

        newBookletAttempts++;
        const resJson = await requestWithRetry(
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
              throw new NonRetriableError(`Ingest API failed for ${sha256}: HTTP ${res.status}`);
            }
            const postBodyText = await res.text();
            const parsed = parseJsonObject(postBodyText, `Ingest API response for ${sha256}`);
            if (parsed.status !== "ingested" && parsed.status !== "skipped") {
              throw new NonRetriableError(
                `Unexpected ingest status for ${sha256}: ${String(parsed.status)}`,
              );
            }
            return parsed as unknown as IngestResponse;
          },
          http,
        );

        ingestedCount++;
        knownShas.add(sha256);
        console.log(
          JSON.stringify({
            kind: "booklet",
            sha256,
            problems:
              "problems" in resJson && typeof resJson.problems === "number"
                ? resJson.problems
                : booklet.problems.length,
          }),
        );
      } catch (err) {
        if (http?.signal?.aborted) {
          throw err;
        }
        failedCount++;
        console.error(`Booklet failed (${pdfUrl}): ${formatSafeError(err, opts.token)}`);
      } finally {
        await rm(tempPdfPath, { force: true });
      }
    }

    // Guard: zero readable/previously ingested/failed booklets
    if (ingestedCount === 0 && skippedCount === 0 && deferredCount === 0 && failedCount === 0) {
      throw new Error("no supported booklets: zero readable or previously ingested booklets");
    }

    // 4. Reconciliation: fetch fresh observations and generate candidate pairs
    const freshState = await requestWithRetry(
      stateUrl,
      {
        redirect: "error",
        headers: {
          authorization: `Bearer ${opts.token}`,
          accept: "application/json",
        },
      },
      async (res) => {
        if (!res.ok) {
          throw new NonRetriableError(`Fresh-state request failed: HTTP ${res.status}`);
        }
        const text = await res.text();
        return parseStateResponse(text, "Fresh-state response");
      },
      http,
    ).catch((err) => {
      throw new Error(`Fresh-state request failed: ${formatSafeError(err, opts.token)}`);
    });

    const candidates = generateCandidates(freshState.observations ?? []);
    let candidatesInserted = 0;
    if (candidates.length > 0) {
      const candUrl = new URL("/api/ingest/candidates", opts.apiUrl).href;
      const candReq: CandidatesRequestBody = { candidates };
      const candJson = await requestWithRetry(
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
          if (typeof parsed.inserted !== "number") {
            throw new NonRetriableError("Candidate POST response: missing numeric inserted field");
          }
          return parsed as unknown as CandidatesResponse;
        },
        http,
      ).catch((err) => {
        throw new Error(`Candidate POST failed: ${formatSafeError(err, opts.token)}`);
      });
      candidatesInserted = candJson.inserted;
    }

    const summary: IngestSummary = {
      ingested: ingestedCount,
      skipped: skippedCount,
      unsupported: unsupportedCount,
      deferred: deferredCount,
      failed: failedCount,
      candidatesInserted,
    };

    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  runIngest(process.argv.slice(2))
    .then((summary) => {
      if (summary.failed > 0) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
