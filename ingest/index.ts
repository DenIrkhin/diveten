import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  DEFAULT_SOURCE_PAGES,
  extractPdfLinksFromHtml,
  fetchWithBoundedRedirects,
  isHostAllowed,
} from "./sources.ts";

export interface IngestCliOptions {
  local: boolean;
  apiUrl: string;
  sourcePages: string[];
  persistTo?: string;
  token: string;
}

export function parseCliArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): IngestCliOptions {
  let local = false;
  let apiUrl: string | undefined;
  const sourcePages: string[] = [];
  let persistTo: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--local") {
      local = true;
    } else if (arg === "--api-url" && i + 1 < args.length) {
      apiUrl = args[++i];
    } else if (arg === "--source-page" && i + 1 < args.length) {
      sourcePages.push(args[++i]);
    } else if (arg === "--persist-to" && i + 1 < args.length) {
      persistTo = args[++i];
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

    if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) {
      throw new Error("Missing CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID in production mode");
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
    persistTo,
    token,
  };
}

export async function discoverPdfs(
  sourcePages: string[],
  allowLoopback = false,
): Promise<string[]> {
  const discovered = new Set<string>();

  for (const pageUrl of sourcePages) {
    const res = await fetchWithBoundedRedirects(pageUrl, allowLoopback);
    if (!res.ok) {
      throw new Error(`Failed to fetch source page ${pageUrl}: HTTP ${res.status}`);
    }
    const html = await res.text();
    const pdfUrls = await extractPdfLinksFromHtml(html, res.url, allowLoopback);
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
): Promise<{ sha256: string }> {
  const res = await fetchWithBoundedRedirects(url, allowLoopback, {
    allowFileHostRedirects: true,
  });
  if (!res.ok) {
    throw new Error(`Failed to download PDF from ${url}: HTTP ${res.status}`);
  }
  const bytes = await res.arrayBuffer();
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

export async function uploadRawToR2(
  sha256: string,
  filePath: string,
  options: { local: boolean; persistTo?: string },
): Promise<void> {
  const key = `diveten-raw/iss_booklet/${sha256}.pdf`;
  const args = ["bunx", "wrangler", "r2", "object", "put", key, "--file", filePath];

  if (options.local) {
    args.push("--local");
    if (options.persistTo) {
      args.push("--persist-to", options.persistTo);
    }
  } else {
    args.push("--remote");
  }

  const proc = Bun.spawn(args, {
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`Wrangler R2 upload failed with exit code ${exitCode}: ${stderr}`);
  }
}

// Workers Free allows 100,000 D1 rows written a day, and one booklet writes up to about 9,000.
export const MAX_NEW_BOOKLETS_PER_RUN = 5;

export async function runIngest(
  cliArgs: string[],
  limits: { maxNewBooklets: number } = { maxNewBooklets: MAX_NEW_BOOKLETS_PER_RUN },
): Promise<{
  ingested: number;
  skipped: number;
  unsupported: number;
  deferred: number;
  candidatesInserted: number;
}> {
  const opts = parseCliArgs(cliArgs);
  const tempDir = await mkdtemp(join(tmpdir(), "diveten-ingest-"));

  try {
    // 1. Fetch current known state from API
    const stateUrl = new URL("/api/ingest/state", opts.apiUrl).href;
    const stateRes = await fetch(stateUrl, {
      redirect: "error",
      headers: {
        authorization: `Bearer ${opts.token}`,
        accept: "application/json",
      },
    });

    if (!stateRes.ok) {
      throw new Error(`Failed to fetch state from ${stateUrl}: HTTP ${stateRes.status}`);
    }
    const state = (await stateRes.json()) as IngestStateResponse;
    const knownShas = new Set<string>((state.files ?? []).map((f) => f.sha256.toLowerCase()));

    // 2. Discover PDFs across sources
    const pdfUrls = await discoverPdfs(opts.sourcePages, opts.local);
    if (pdfUrls.length === 0) {
      throw new Error("no supported booklets: zero PDF links discovered");
    }

    let ingestedCount = 0;
    let skippedCount = 0;
    let unsupportedCount = 0;
    let deferredCount = 0;

    // 3. Process each PDF
    for (let i = 0; i < pdfUrls.length; i++) {
      const pdfUrl = pdfUrls[i];
      const tempPdfPath = join(tempDir, `booklet-${i}.pdf`);

      try {
        const { sha256 } = await downloadPdf(pdfUrl, tempPdfPath, opts.local);

        if (knownShas.has(sha256)) {
          skippedCount++;
          continue;
        }

        if (ingestedCount >= limits.maxNewBooklets) {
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
        // Upload raw original to R2 before calling API
        await uploadRawToR2(sha256, tempPdfPath, {
          local: opts.local,
          persistTo: opts.persistTo,
        });

        // POST parsed booklet to ingest API
        const ingestUrl = new URL("/api/ingest", opts.apiUrl).href;
        const payload: IngestRequestBody = {
          source: {
            url: pdfUrl,
            sha256,
            fetchedAt: new Date().toISOString(),
            parserVersion: "1.0.0",
          },
          booklet,
        };

        const postRes = await fetch(ingestUrl, {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${opts.token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(payload),
        });

        if (!postRes.ok) {
          throw new Error(`Ingest API failed for ${sha256}: HTTP ${postRes.status}`);
        }

        const resJson = (await postRes.json()) as IngestResponse;
        if (resJson.status === "ingested") {
          ingestedCount++;
          knownShas.add(sha256);
        } else if (resJson.status === "skipped") {
          skippedCount++;
        }
      } finally {
        await rm(tempPdfPath, { force: true });
      }
    }

    // Guard: zero readable/previously ingested booklets
    if (ingestedCount === 0 && skippedCount === 0 && deferredCount === 0) {
      throw new Error("no supported booklets: zero readable or previously ingested booklets");
    }

    // 4. Reconciliation: fetch fresh observations and generate candidate pairs
    const freshStateRes = await fetch(stateUrl, {
      redirect: "error",
      headers: {
        authorization: `Bearer ${opts.token}`,
        accept: "application/json",
      },
    });

    if (!freshStateRes.ok) {
      throw new Error(`Fresh-state request failed: HTTP ${freshStateRes.status}`);
    }

    const freshState = (await freshStateRes.json()) as IngestStateResponse;
    const candidates = generateCandidates(freshState.observations ?? []);
    let candidatesInserted = 0;
    if (candidates.length > 0) {
      const candUrl = new URL("/api/ingest/candidates", opts.apiUrl).href;
      const candReq: CandidatesRequestBody = { candidates };
      const candRes = await fetch(candUrl, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${opts.token}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(candReq),
      });

      if (!candRes.ok) {
        throw new Error(`Candidate POST failed: HTTP ${candRes.status}`);
      }

      const candJson = (await candRes.json()) as CandidatesResponse;
      candidatesInserted = candJson.inserted;
    }

    const summary = {
      ingested: ingestedCount,
      skipped: skippedCount,
      unsupported: unsupportedCount,
      deferred: deferredCount,
      candidatesInserted,
    };

    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  runIngest(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
