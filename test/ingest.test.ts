import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseFrenchDateRange, parseSeasonCalendar } from "../ingest/calendar.ts";
import { DPC_MEET_ROWS } from "../ingest/dpc.ts";
import {
  type HttpRetryOptions,
  IntakeLimitError,
  MAX_HTML_BYTES,
  MAX_PDF_BYTES,
} from "../ingest/http.ts";
import {
  BOOKLET_ROW_CEILING,
  CALENDAR_ROW_CEILING,
  CONVERTER_TIMEOUT_MS,
  discoverPdfs,
  downloadPdf,
  expandSeasonIndex,
  extractTextFromPdf,
  type IngestRunOptions,
  type IngestRunSummary,
  MAX_BOOKLET_TEXT_BYTES,
  OversizedTextError,
  parseCliArgs,
  problemsLogLine,
  runIngest,
  unreadListedBooklets,
} from "../ingest/index.ts";
import {
  extractPdfLinksFromHtml,
  extractSeasonLinksFromHtml,
  fetchWithBoundedRedirects,
  isHostAllowed,
} from "../ingest/sources.ts";
import { formatReportOutcomeAndSummary, parseIngestStdout } from "../scripts/nightly.ts";
import { BOOKLET_PARSER_VERSION } from "../src/ingest/booklet.ts";
import { DAILY_INGEST_ROW_BUDGET } from "../src/ingest/budget.ts";
import type { DpcMeet } from "../src/ingest/dpc-meets.ts";
import {
  DEFAULT_SOURCE_PAGES,
  LISTED_BOOKLETS,
  ONTARIO_BOOKLETS,
  SEASON_INDEX_PAGE,
} from "../src/ingest/source-pages.ts";
import type { CalendarEntry, IngestStateResponse } from "../src/ingest/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import { publishReadyMeets } from "../worker/auto-publish.ts";
import type { Bindings } from "../worker/index.ts";
import { createTestWorker, resetWorkerBundleCache } from "./helpers/worker.ts";

// Made-up Cloudflare Access service-token values; tests record and print only a hash prefix.
const ACCESS_ID = "test-access-id-0001";
const ACCESS_SECRET = "test-access-secret-0001";

/** The first 12 hex characters of a value's SHA-256: what the Access checks record and print. */
function accessHash(value: string | null): string {
  return value === null
    ? "absent"
    : new Bun.CryptoHasher("sha256").update(value).digest("hex").slice(0, 12);
}

/** Runs `fn` with `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET` set to `values`, then restores both. */
async function withAccessEnv<T>(
  values: { id?: string; secret?: string },
  fn: () => Promise<T>,
): Promise<T> {
  const saved = {
    CF_ACCESS_CLIENT_ID: process.env.CF_ACCESS_CLIENT_ID,
    CF_ACCESS_CLIENT_SECRET: process.env.CF_ACCESS_CLIENT_SECRET,
  };
  const next = { CF_ACCESS_CLIENT_ID: values.id, CF_ACCESS_CLIENT_SECRET: values.secret };
  for (const [name, value] of Object.entries(next)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe("ingest sources discovery and download", () => {
  let server: ReturnType<typeof Bun.serve>;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "test-ingest-"));
  });

  afterEach(async () => {
    if (server) server.stop();
    await rm(tempDir, { recursive: true, force: true });
  });

  test("host allowlist and loopback validation", () => {
    expect(isHostAllowed("plongeon.qc.ca")).toBe(true);
    expect(isHostAllowed("www.plongeon.qc.ca")).toBe(true);
    expect(isHostAllowed("diving.ca")).toBe(true);
    expect(isHostAllowed("www.diving.ca")).toBe(true);

    // Disallowed by default
    expect(isHostAllowed("worldaquatics.com")).toBe(false);
    expect(isHostAllowed("example.com")).toBe(false);
    expect(isHostAllowed("127.0.0.1")).toBe(false);
    expect(isHostAllowed("constructor")).toBe(false);
    expect(isHostAllowed("__proto__")).toBe(false);
    expect(isHostAllowed("127.0.0.1", true)).toBe(true);
    expect(isHostAllowed("localhost", true)).toBe(true);
  });

  test("a listed booklet downloads from its own host, which is not otherwise a source", async () => {
    // Exact addresses, as the request check compares them.
    for (const url of LISTED_BOOKLETS) {
      // An archive address answers the file itself only with the `id_` form.
      if (new URL(url).hostname === "web.archive.org") expect(url).toMatch(/\/web\/\d{14}id_\//);
      expect(new URL(url).href).toBe(url);
      expect(url.startsWith("https://")).toBe(true);
    }
    expect(new Set(LISTED_BOOKLETS).size).toBe(LISTED_BOOKLETS.length);

    const listed = LISTED_BOOKLETS.find((url) => !isHostAllowed(new URL(url).hostname)) as string;
    const requested: string[] = [];
    const http = {
      fetch: async (input: string | URL | Request) => {
        requested.push(String(input));
        return new Response("%PDF-1.7 made up");
      },
    };
    const dest = join(tempDir, "listed.pdf");
    await downloadPdf(listed, dest, false, http);
    expect(requested).toEqual([listed]);
    await expect(downloadPdf(`${listed}?other`, dest, false, http)).rejects.toThrow(
      "Disallowed host",
    );
    expect(requested).toEqual([listed]);
  });

  test("only listed booklets that no page links and that are not stored are fetched", () => {
    expect(
      unreadListedBooklets(
        ["https://a.invalid/linked.pdf"],
        [
          "https://a.invalid/linked.pdf",
          "https://b.invalid/stored.pdf",
          "https://b.invalid/new.pdf",
        ],
        [{ url: "https://b.invalid/stored.pdf" }],
      ),
    ).toEqual(["https://b.invalid/new.pdf"]);
  });

  test("relative and duplicate links deduplication and HTTP-to-HTTPS upgrade", async () => {
    const html = `
      <html>
        <body>
          <a href="/docs/meet1.pdf">Meet 1</a>
          <a href="docs/meet1.pdf">Duplicate Meet 1</a>
          <a href="http://plongeon.qc.ca/docs/meet1.pdf#fragment">HTTP Meet 1 with fragment</a>
          <a href="/docs/meet2.pdf">Meet 2</a>
          <a href="/other/page.html">Not a PDF</a>
          <a href="ftp://plongeon.qc.ca/ftp.pdf">FTP scheme forbidden</a>
          <a href="javascript:alert(1)">JavaScript pseudo-protocol</a>
        </body>
      </html>
    `;

    const links = (await extractPdfLinksFromHtml(html, "https://plongeon.qc.ca/season", false)).map(
      (l) => l.url,
    );
    expect(links).toHaveLength(2);
    expect(links).toContain("https://plongeon.qc.ca/docs/meet1.pdf");
    expect(links).toContain("https://plongeon.qc.ca/docs/meet2.pdf");
  });

  test("local mode extracts only loopback HTTP PDF links", async () => {
    const html = `
      <html>
        <body>
          <a href="/local.pdf">Local relative PDF</a>
          <a href="http://127.0.0.1:8791/explicit.pdf#anchor">Explicit loopback PDF</a>
          <a href="https://plongeon.qc.ca/remote.pdf">Remote approved host forbidden in local mode</a>
          <a href="http://remote.example.com/other.pdf">Remote plain HTTP forbidden</a>
        </body>
      </html>
    `;

    const links = (await extractPdfLinksFromHtml(html, "http://127.0.0.1:8791/season", true)).map(
      (l) => l.url,
    );
    expect(links).toHaveLength(2);
    expect(links).toContain("http://127.0.0.1:8791/local.pdf");
    expect(links).toContain("http://127.0.0.1:8791/explicit.pdf");
  });

  test("archive year selection on diving.ca keeps links from 1996 on", async () => {
    const html = `
      <html>
        <body>
          <!-- 2026 in pathname -->
          <a href="/wp-content/uploads/2026/02/provincial.pdf">Provincial Results</a>
          <!-- 2025 in anchor text -->
          <a href="/files/championship.pdf">Championnat 2025</a>
          <!-- 2024: kept from the 2023-24 season on -->
          <a href="/wp-content/uploads/2024/03/old.pdf">Old 2024 Meet</a>
          <!-- 2022: kept from the 1996-97 season on -->
          <a href="/wp-content/uploads/2022/05/older.pdf">Old 2022 Meet</a>
          <!-- 2010: kept -->
          <a href="/wp-content/uploads/2010/11/first.pdf">First 2010 Meet</a>
          <!-- 1996: kept -->
          <a href="/wp-content/uploads/1996/10/oldest.pdf">First 1996 Meet</a>
          <!-- 1995: skipped -->
          <a href="/wp-content/uploads/1995/06/before.pdf">Old 1995 Meet</a>
          <!-- No year: skipped -->
          <a href="/files/rules.pdf">Rules</a>
        </body>
      </html>
    `;

    const links = await extractPdfLinksFromHtml(html, "https://diving.ca/archive", false);
    expect(links).toEqual([
      { url: "https://diving.ca/wp-content/uploads/2026/02/provincial.pdf", newestYear: 2026 },
      { url: "https://diving.ca/files/championship.pdf", newestYear: 2025 },
      { url: "https://diving.ca/wp-content/uploads/2024/03/old.pdf", newestYear: 2024 },
      { url: "https://diving.ca/wp-content/uploads/2022/05/older.pdf", newestYear: 2022 },
      { url: "https://diving.ca/wp-content/uploads/2010/11/first.pdf", newestYear: 2010 },
      { url: "https://diving.ca/wp-content/uploads/1996/10/oldest.pdf", newestYear: 1996 },
    ]);

    const later = await extractPdfLinksFromHtml(
      `<a href="/files/worlds.pdf">Mondiaux 2027</a><a href="/uploads/1995/old.pdf">Old</a>`,
      "https://diving.ca/archive",
      false,
    );
    expect(later).toEqual([{ url: "https://diving.ca/files/worlds.pdf", newestYear: 2027 }]);
  });

  test("disallowed external hosts are filtered out", async () => {
    const html = `
      <html>
        <body>
          <a href="https://worldaquatics.com/results.pdf">World Aquatics forbidden</a>
          <a href="https://other-domain.org/meet.pdf">Untrusted domain</a>
          <a href="https://constructor/inherited.pdf">Constructor host</a>
          <a href="https://__proto__/inherited.pdf">Proto host</a>
          <a href="https://plongeon.qc.ca/legit.pdf">Legit PQ Booklet</a>
        </body>
      </html>
    `;

    const links = (await extractPdfLinksFromHtml(html, "https://plongeon.qc.ca/", false)).map(
      (l) => l.url,
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toBe("https://plongeon.qc.ca/legit.pdf");
  });

  test("failed HTTP download propagates error", async () => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/not-found.pdf") {
          return new Response("Not Found", { status: 404 });
        }
        return new Response("OK", { status: 200 });
      },
    });

    const fileUrl = `http://127.0.0.1:${server.port}/not-found.pdf`;
    const dest = join(tempDir, "failed.pdf");

    await expect(downloadPdf(fileUrl, dest, true)).rejects.toThrow("HTTP 404");
  });

  test("bounded redirects follow allowlist and reject disallowed redirect targets", async () => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/start") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${server.port}/final` },
          });
        }
        if (url.pathname === "/redirect-to-external") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://worldaquatics.com/forbidden.pdf?SRC-REDIRECT-MARKER=1" },
          });
        }
        if (url.pathname === "/final") {
          return new Response("final destination", { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    // 1. Follows valid redirect within loopback allowlist
    const validRes = await fetchWithBoundedRedirects(
      `http://127.0.0.1:${server.port}/start`,
      async (res) => ({ status: res.status, text: await res.text() }),
      true,
    );
    expect(validRes.status).toBe(200);
    expect(validRes.text).toBe("final destination");

    // 2. Reject redirect pointing to non-allowlisted host
    const refusedRedirect: unknown = await fetchWithBoundedRedirects(
      `http://127.0.0.1:${server.port}/redirect-to-external`,
      async (res) => res.text(),
      true,
    ).catch((err: unknown) => err);
    expect((refusedRedirect as Error).message).toBe(
      "Source redirect from 127.0.0.1 (HTTP 302): target not allowed",
    );
    expect((refusedRedirect as Error).message).not.toContain("SRC-REDIRECT-MARKER");

    // 3. Reject inherited properties on initial request and redirect
    await expect(
      fetchWithBoundedRedirects("https://constructor/test.pdf", async (res) => res.text()),
    ).rejects.toThrow("Disallowed host");
    await expect(
      fetchWithBoundedRedirects("https://__proto__/test.pdf", async (res) => res.text()),
    ).rejects.toThrow("Disallowed host");

    // 4. Reject production downgrades (HTTP)
    await expect(
      fetchWithBoundedRedirects("http://plongeon.qc.ca/meet.pdf", async (res) => res.text(), false),
    ).rejects.toThrow("Refusing non-HTTPS source request in production mode: plongeon.qc.ca");
  });
  test("booklet downloads may follow a publisher redirect to the Squarespace file host only", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic-squarespace-redirect\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const expectedSha = hasher.digest("hex").toLowerCase();

    const bookletLink = "https://www.plongeon.qc.ca/s/Exemple-Fictif-2026.pdf";
    const fileUrl =
      "https://static1.squarespace.com/static/fictif/t/fictif/1/Exemple-Fictif-2026.pdf";
    const directFileUrl = "https://static1.squarespace.com/static/fictif/t/fictif/2/Direct.pdf";
    const pageFileUrl = "https://static1.squarespace.com/static/fictif/t/fictif/3/saison.html";
    const elsewhereUrl = "https://files.example.com/Exemple-Fictif-2026.pdf";
    const requested: string[] = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const href = input instanceof Request ? input.url : String(input);
      requested.push(href);
      if (href === bookletLink) {
        return new Response(null, { status: 302, headers: { location: fileUrl } });
      }
      if (href === fileUrl) {
        return new Response(pdfBytes, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      if (href === "https://www.plongeon.qc.ca/saison-fictive") {
        return new Response(null, { status: 302, headers: { location: pageFileUrl } });
      }
      if (href === "https://www.plongeon.qc.ca/s/Ailleurs.pdf") {
        return new Response(null, { status: 302, headers: { location: elsewhereUrl } });
      }
      return new Response("unexpected request", { status: 500 });
    });

    try {
      // 1. A booklet link that redirects to the file host downloads the original bytes.
      const { sha256 } = await downloadPdf(bookletLink, join(tempDir, "squarespace.pdf"), false);
      expect(sha256).toBe(expectedSha);
      expect(requested).toEqual([bookletLink, fileUrl]);

      // 2. The file host is refused as a first request.
      await expect(downloadPdf(directFileUrl, join(tempDir, "direct.pdf"), false)).rejects.toThrow(
        "Disallowed host in redirect or request: static1.squarespace.com",
      );

      // 3. A source page may not redirect to the file host.
      await expect(
        discoverPdfs(["https://www.plongeon.qc.ca/saison-fictive"], false),
      ).rejects.toThrow("Source redirect from www.plongeon.qc.ca (HTTP 302): target not allowed");

      // 4. A booklet redirect to any other host still fails.
      await expect(
        downloadPdf(
          "https://www.plongeon.qc.ca/s/Ailleurs.pdf",
          join(tempDir, "ailleurs.pdf"),
          false,
        ),
      ).rejects.toThrow("Source redirect from www.plongeon.qc.ca (HTTP 302): target not allowed");

      // No refused target was ever requested.
      for (const refused of [directFileUrl, pageFileUrl, elsewhereUrl]) {
        expect(requested).not.toContain(refused);
      }

      // 5. A file-host link on a source page is not a booklet link.
      const links = (
        await extractPdfLinksFromHtml(
          `<a href="${directFileUrl}">Direct</a><a href="/s/Exemple-Fictif-2026.pdf">Livret</a>`,
          "https://www.plongeon.qc.ca/saison-2025-2026",
          false,
        )
      ).map((l) => l.url);
      expect(links).toEqual([bookletLink]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("a Plongeon Québec page may link its own files on the Squarespace file host only", async () => {
    const PQ = "533f0549e4b0a3ebd0e568a2";
    const own1 = `https://static1.squarespace.com/static/${PQ}/t/0123456789abcdef01234567/1400000000000/Exemple+Fictif+2015.pdf`;
    const own0 = `https://static.squarespace.com/static/${PQ}/t/89abcdef0123456789abcdef/1400000000001/Exemple-Fictif-2014.pdf`;
    const ownMoved = `https://static1.squarespace.com/static/${PQ}/t/fedcba9876543210fedcba98/1400000000002/Deplace-2015.pdf`;
    const otherSite = own1.replace(PQ, "0123456789abcdef01234567");
    const otherHost = own1.replace("static1.squarespace.com", "static2.squarespace.com");
    const ownHtml = `https://static1.squarespace.com/static/${PQ}/t/0123456789abcdef01234567/1400000000000/saison.html`;
    const plainHttp = own1.replace("https:", "http:");
    const withQuery = `${own1}?format=original`;
    const moved = "https://files.example.com/Deplace-2015.pdf";

    const bytes1 = Buffer.from("%PDF-1.4\n%synthetic-own-one\n%%EOF");
    const bytes0 = Buffer.from("%PDF-1.4\n%synthetic-own-zero\n%%EOF");
    const sha = (b: Buffer) => {
      const hasher = new Bun.CryptoHasher("sha256");
      hasher.update(b);
      return hasher.digest("hex").toLowerCase();
    };

    const requested: string[] = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const href = input instanceof Request ? input.url : String(input);
      requested.push(href);
      if (href === own1) {
        return new Response(bytes1, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      if (href === own0) {
        return new Response(bytes0, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      if (href === ownMoved) {
        return new Response(null, { status: 302, headers: { location: moved } });
      }
      return new Response("unexpected request", { status: 500 });
    });

    try {
      const html = [own1, own0, otherSite, otherHost, ownHtml, plainHttp, withQuery]
        .map((href) => `<a href="${href}">Fictif</a>`)
        .join("");

      // 1. A Plongeon Québec page discovers its own files, and only those.
      for (const page of [
        "https://www.plongeon.qc.ca/saison-2014-2015",
        "https://plongeon.qc.ca/saison-2014-2015",
      ]) {
        const links = (await extractPdfLinksFromHtml(html, page, false)).map((l) => l.url);
        expect(links).toEqual([own1, own0]);
      }

      // 2. The same links on a diving.ca page are refused.
      const divingLinks = await extractPdfLinksFromHtml(
        html,
        "https://diving.ca/provincial-and-local-events/",
        false,
      );
      expect(divingLinks).toEqual([]);

      // 3. A booklet download may start at such a file.
      expect((await downloadPdf(own1, join(tempDir, "own1.pdf"), false)).sha256).toBe(sha(bytes1));
      expect((await downloadPdf(own0, join(tempDir, "own0.pdf"), false)).sha256).toBe(sha(bytes0));
      expect(requested).toEqual([own1, own0]);

      // 4. A file under another site's id is refused.
      await expect(downloadPdf(otherSite, join(tempDir, "other.pdf"), false)).rejects.toThrow(
        "Disallowed host in redirect or request: static1.squarespace.com",
      );

      // 5. A source page fetch may not start at such a file.
      await expect(
        fetchWithBoundedRedirects(own1, async (res) => res.text(), false),
      ).rejects.toThrow("Disallowed host in redirect or request: static1.squarespace.com");

      // 6. A redirect from such a file to any other host fails.
      await expect(downloadPdf(ownMoved, join(tempDir, "moved.pdf"), false)).rejects.toThrow(
        "Source redirect from static1.squarespace.com (HTTP 302): target not allowed",
      );

      // 7. No refused target was ever requested.
      expect(requested).not.toContain(otherSite);
      expect(requested).not.toContain(moved);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("relative PDF links resolve against final redirected page URL", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic-relative-redirect\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const expectedSha = hasher.digest("hex").toLowerCase();

    let wrongRootHits = 0;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/entry") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${server.port}/season/results/` },
          });
        }
        if (url.pathname === "/season/results/") {
          return new Response(
            `<html>
              <body>
                <a href="booklet.pdf">Booklet</a>
                <a href="booklet.pdf#fragment">Booklet Fragment Duplicate</a>
              </body>
            </html>`,
            { headers: { "content-type": "text/html" } },
          );
        }
        if (url.pathname === "/season/results/booklet.pdf") {
          return new Response(pdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname === "/booklet.pdf") {
          wrongRootHits++;
          return new Response("Not Found", { status: 404 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const discovered = await discoverPdfs([`http://127.0.0.1:${server.port}/entry`], true);
    expect(discovered).toEqual([`http://127.0.0.1:${server.port}/season/results/booklet.pdf`]);

    const dest = join(tempDir, "relative-resolved.pdf");
    const { sha256 } = await downloadPdf(discovered[0], dest, true);
    expect(sha256).toBe(expectedSha);
    expect(wrongRootHits).toBe(0);
  });

  test("CLI argument parsing validates local and production rules", () => {
    // 1. Missing INGEST_TOKEN
    expect(() => parseCliArgs([], {})).toThrow("Missing required INGEST_TOKEN");

    // 2. Missing source page in local mode
    expect(() =>
      parseCliArgs(["--local", "--api-url", "http://127.0.0.1:8787"], {
        INGEST_TOKEN: "tok",
      }),
    ).toThrow("--local mode requires at least one --source-page");

    // 3. Local mode with non-loopback API URL is rejected
    expect(() =>
      parseCliArgs(
        [
          "--local",
          "--api-url",
          "https://remote.example.com",
          "--source-page",
          "http://127.0.0.1:8791/season",
        ],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Refusing non-loopback API URL");
    // 3. Local mode with non-loopback source page is rejected
    expect(() =>
      parseCliArgs(
        [
          "--local",
          "--api-url",
          "http://127.0.0.1:8787",
          "--source-page",
          "https://remote.example.com",
        ],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Refusing non-loopback source page");

    // 4. Valid local flags pass; obsolete --persist-to flag is rejected
    const localParsed = parseCliArgs(
      [
        "--local",
        "--api-url",
        "http://127.0.0.1:8787",
        "--source-page",
        "http://127.0.0.1:8791/season",
      ],
      { INGEST_TOKEN: "tok" },
    );
    expect(localParsed.local).toBe(true);
    expect(localParsed.apiUrl).toBe("http://127.0.0.1:8787");
    expect(localParsed.sourcePages).toEqual(["http://127.0.0.1:8791/season"]);

    expect(() =>
      parseCliArgs(
        [
          "--local",
          "--api-url",
          "http://127.0.0.1:8787",
          "--source-page",
          "http://127.0.0.1:8791/season",
          "--persist-to",
          "/tmp/state",
        ],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Unknown argument: --persist-to");

    // 6. Production mode requires HTTPS and needs no Cloudflare tokens
    expect(() =>
      parseCliArgs(["--api-url", "http://insecure.example.com"], {
        INGEST_TOKEN: "tok",
      }),
    ).toThrow("Refusing non-HTTPS production API URL");

    // 7. Production mode refuses non-HTTPS or unapproved source page
    expect(() =>
      parseCliArgs(
        ["--api-url", "https://diveten.com", "--source-page", "http://plongeon.qc.ca/results"],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Refusing non-HTTPS source page in production mode");

    expect(() =>
      parseCliArgs(
        [
          "--api-url",
          "https://diveten.com",
          "--source-page",
          "https://unapproved.example.com/results",
        ],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Refusing non-approved source page host in production mode");

    expect(() =>
      parseCliArgs(
        [
          "--api-url",
          "https://diveten.com",
          "--source-page",
          "https://static1.squarespace.com/static/fictif/t/fictif/3/saison.html",
        ],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Refusing non-approved source page host in production mode");

    const prodParsed = parseCliArgs(["--api-url", "https://diveten.com"], {
      INGEST_TOKEN: "tok",
    });
    expect(prodParsed.local).toBe(false);
    expect(prodParsed.apiUrl).toBe("https://diveten.com");
    // With no --source-page, the nightly expands the results index and reads both diving.ca pages.
    expect(prodParsed.sourcePages).toEqual(DEFAULT_SOURCE_PAGES);
    expect(prodParsed.seasonIndex).toBe(SEASON_INDEX_PAGE);

    // A production --source-page alone reads that page and expands no index.
    const prodSingle = parseCliArgs(
      [
        "--api-url",
        "https://diveten.com",
        "--source-page",
        "https://www.plongeon.qc.ca/saison-2025-2026",
      ],
      { INGEST_TOKEN: "tok" },
    );
    expect(prodSingle.seasonIndex).toBeNull();
    expect(prodSingle.sourcePages).toEqual(["https://www.plongeon.qc.ca/saison-2025-2026"]);
    // The listed booklets go with the default sources only.
    expect(prodParsed.listedBooklets).toEqual(LISTED_BOOKLETS);
    expect(prodSingle.listedBooklets).toEqual([]);

    // --season-index alone satisfies local mode and goes first in the page list.
    const localIndex = parseCliArgs(
      [
        "--local",
        "--api-url",
        "http://127.0.0.1:8787",
        "--season-index",
        "http://127.0.0.1:8791/index",
      ],
      { INGEST_TOKEN: "tok" },
    );
    expect(localIndex.seasonIndex).toBe("http://127.0.0.1:8791/index");
    expect(localIndex.sourcePages).toEqual(["http://127.0.0.1:8791/index"]);
    expect(() =>
      parseCliArgs(["--local", "--api-url", "http://127.0.0.1:8787", "--season-index"], {
        INGEST_TOKEN: "tok",
      }),
    ).toThrow("--season-index requires a value");
  });

  test("Access service token: parseCliArgs turns both variables into the two headers in production only", () => {
    const prod = ["--api-url", "https://diveten.com"];
    const local = ["--local", "--api-url", "http://127.0.0.1:8787", "--reread"];
    const id = ACCESS_ID;
    const secret = ACCESS_SECRET;

    const both = parseCliArgs(prod, {
      INGEST_TOKEN: "tok",
      CF_ACCESS_CLIENT_ID: id,
      CF_ACCESS_CLIENT_SECRET: secret,
    });
    expect(both.accessHeaders).toEqual({
      "CF-Access-Client-Id": id,
      "CF-Access-Client-Secret": secret,
    });

    expect(parseCliArgs(prod, { INGEST_TOKEN: "tok" }).accessHeaders).toEqual({});
    expect(
      parseCliArgs(prod, {
        INGEST_TOKEN: "tok",
        CF_ACCESS_CLIENT_ID: "",
        CF_ACCESS_CLIENT_SECRET: "",
      }).accessHeaders,
    ).toEqual({});

    const onlyId = (() => {
      try {
        parseCliArgs(prod, { INGEST_TOKEN: "tok", CF_ACCESS_CLIENT_ID: id });
        return "";
      } catch (err) {
        return (err as Error).message;
      }
    })();
    expect(onlyId).toContain("CF_ACCESS_CLIENT_SECRET");
    expect(onlyId).not.toContain(id);

    const onlySecret = (() => {
      try {
        parseCliArgs(prod, { INGEST_TOKEN: "tok", CF_ACCESS_CLIENT_SECRET: secret });
        return "";
      } catch (err) {
        return (err as Error).message;
      }
    })();
    expect(onlySecret).toContain("CF_ACCESS_CLIENT_ID");
    expect(onlySecret).not.toContain(secret);

    const localBoth = parseCliArgs(local, {
      INGEST_TOKEN: "tok",
      CF_ACCESS_CLIENT_ID: id,
      CF_ACCESS_CLIENT_SECRET: secret,
    });
    expect(localBoth.accessHeaders).toEqual({});

    process.stdout.write(
      `CHECK A1 parse production both headers=${Object.entries(both.accessHeaders)
        .map(([name, value]) => `${name}:sha256[:12]=${accessHash(value)}`)
        .join(",")}\n`,
    );
    process.stdout.write(
      `CHECK A2 parse production neither headers=${Object.keys(parseCliArgs(prod, { INGEST_TOKEN: "tok" }).accessHeaders).length}\n`,
    );
    process.stdout.write(
      `CHECK A3 parse onlyId error="${onlyId}" leaksId=${onlyId.includes(id)} onlySecret error="${onlySecret}" leaksSecret=${onlySecret.includes(secret)}\n`,
    );
    process.stdout.write(
      `CHECK A4 parse local both headers=${Object.keys(localBoth.accessHeaders).length}\n`,
    );
  });

  test("season index expansion keeps seasons from the floor, newest first", async () => {
    const seen: string[] = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        seen.push(url.pathname);
        if (url.pathname === "/index") {
          return new Response(
            `<html><body>
              <a href="/saison-20262027-copie"><img src="/s/a.jpg" alt=""></a>
              <a href="/saison-20262027-copie">SAISON 2026-2027</a>
              <a href="/saison-2025-2026">SAISON 2025-2026</a>
              <a href="/saison-20242025">SAISON 2024-2025</a>
              <a href="saison-20222023">SAISON 2022-2023</a>
              <a href="/saison-nouvelle">Prochaine saison</a>
              <a href="/archives">Archives</a>
            </body></html>`,
            { headers: { "content-type": "text/html" } },
          );
        }
        if (url.pathname === "/saison-nouvelle") {
          return new Response("<html><body><h1>SAISON 2027-2028</h1></body></html>", {
            headers: { "content-type": "text/html" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    const base = `http://127.0.0.1:${server.port}`;
    const other = `${base}/other-source`;
    const { pages, seasons } = await expandSeasonIndex(
      [`${base}/index`, other],
      `${base}/index`,
      true,
      undefined,
      new Date("2026-11-25T12:00:00Z"),
      [],
    );
    expect(seasons.map((s) => s.startYear)).toEqual([2027, 2026, 2025, 2024, 2022]);
    expect(seasons.map((s) => s.season)).toEqual([
      "2027-2028",
      "2026-2027",
      "2025-2026",
      "2024-2025",
      "2022-2023",
    ]);
    expect(pages).toEqual([
      `${base}/saison-nouvelle`,
      `${base}/saison-20262027-copie`,
      `${base}/saison-2025-2026`,
      `${base}/saison-20242025`,
      `${base}/saison-20222023`,
      other,
    ]);
    expect(seen).toEqual(["/index", "/saison-nouvelle"]);

    // Not the index: the pages come back untouched.
    const plain = await expandSeasonIndex([other], null, true);
    expect(plain).toEqual({ pages: [other], seasons: [] });
  });

  test("archive season pages join the index's seasons, newest first, and a gone one is skipped", async () => {
    const seen: string[] = [];
    const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        seen.push(url.pathname);
        if (url.pathname === "/index") {
          return html(
            `<a href="/saison-20262027-copie">SAISON 2026-2027</a><a href="/saison-2025-2026">SAISON 2025-2026</a>`,
          );
        }
        if (url.pathname === "/saison-20262027-copie") {
          return html(`<a href="/s/courant.pdf">Résultats</a>`);
        }
        if (url.pathname === "/saison-2025-2026")
          return html(`<a href="/s/passe.pdf">Résultats</a>`);
        if (url.pathname === "/saison-20212022")
          return html(`<a href="/s/ancien.pdf">Résultats</a>`);
        return new Response("Not Found", { status: 404 });
      },
    });
    const base = `http://127.0.0.1:${server.port}`;
    const archive = [
      { path: "/saison-20212022", startYear: 2021 },
      { path: "/saison-2025-ancienne", startYear: 2025 },
      { path: "/saison-20102011", startYear: 2010 },
      { path: "/saison-19951996", startYear: 1995 },
      { path: "/saison-20282029", startYear: 2028 },
    ];
    const { pages, seasons } = await expandSeasonIndex(
      [`${base}/index`],
      `${base}/index`,
      true,
      undefined,
      new Date("2026-11-25T12:00:00Z"),
      archive,
    );
    expect(seasons).toEqual([
      { url: `${base}/saison-20262027-copie`, startYear: 2026, season: "2026-2027" },
      { url: `${base}/saison-2025-2026`, startYear: 2025, season: "2025-2026" },
      { url: `${base}/saison-20212022`, startYear: 2021, season: "2021-2022", archive: true },
      { url: `${base}/saison-20102011`, startYear: 2010, season: "2010-2011", archive: true },
    ]);
    expect(pages).toEqual(seasons.map((s) => s.url));
    expect(seen).toEqual(["/index"]);

    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const urls = await discoverPdfs(pages, true, undefined, seasons);
      expect(urls.map((u) => new URL(u).pathname)).toEqual([
        "/s/courant.pdf",
        "/s/passe.pdf",
        "/s/ancien.pdf",
      ]);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(errSpy).toHaveBeenCalledWith("Archive season page gone: HTTP 404 from 127.0.0.1");
    } finally {
      errSpy.mockRestore();
    }

    // The same page as a plain source page still stops the run.
    await expect(discoverPdfs([`${base}/saison-20102011`], true)).rejects.toThrow("HTTP 404");
  });

  test("season index failures stop the run", async () => {
    let mode: "error" | "old" = "error";
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/index") {
          if (mode === "error") return new Response("Boom", { status: 500 });
          return new Response(
            `<a href="/saison-19941995">1994-1995</a><a href="/saison-20282029">2028-2029</a>`,
            { headers: { "content-type": "text/html" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    const index = `http://127.0.0.1:${server.port}/index`;
    // requestWithRetry turns a 5xx into its own HttpStatusError before the page reader sees it.
    await expect(expandSeasonIndex([index], index, true, { retryDelaysMs: [] })).rejects.toThrow(
      "HTTP 500 from",
    );
    mode = "old";
    await expect(
      expandSeasonIndex([index], index, true, undefined, new Date("2026-11-25T12:00:00Z")),
    ).rejects.toThrow(
      "No season page in supported range 1996-1997 to 2027-2028 found on 127.0.0.1",
    );
  });

  test("discoverPdfs tries links newest season first", async () => {
    const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        switch (new URL(req.url).pathname) {
          case "/saison-20232024":
            return html(`<a href="/s/Ancien-2026.pdf">Résultats 2026</a>`);
          case "/national":
            return html(
              `<a href="/files/coupe.pdf">Coupe 2026</a><a href="/files/vieux.pdf">Provincial 2023</a>`,
            );
          case "/saison-20262027-copie":
            return html(
              `<a href="/s/Courant.pdf">Résultats</a><a href="/files/coupe.pdf">Coupe</a>`,
            );
          case "/plain":
            return html(`<a href="/files/sans-annee.pdf">Règlements</a>`);
          default:
            return new Response("Not Found", { status: 404 });
        }
      },
    });
    const base = `http://127.0.0.1:${server.port}`;
    const saison2023 = `${base}/saison-20232024`;
    const national = `${base}/national`;
    const saison2026 = `${base}/saison-20262027-copie`;
    const plain = `${base}/plain`;
    const urls = await discoverPdfs([saison2023, national, saison2026, plain], true, undefined, [
      { url: saison2026, startYear: 2026, season: "2026-2027" },
      { url: saison2023, startYear: 2023, season: "2023-2024" },
    ]);
    expect(urls.map((u) => new URL(u).pathname)).toEqual([
      "/files/coupe.pdf",
      "/s/Courant.pdf",
      "/s/Ancien-2026.pdf",
      "/files/vieux.pdf",
      "/files/sans-annee.pdf",
    ]);
  });

  test("discoverPdfs leaves out a file whose results another file gives", async () => {
    const repeated = "/s/Tableau-des-resultats-et-delegations-2026.xlsx";
    const http = injectedHttp(
      () =>
        new Response(
          `<a href="${repeated}">Résultats</a><a href="/s/Resultats-exemple.xlsx">Résultats</a>`,
          { headers: { "content-type": "text/html" } },
        ),
    );
    const urls = await discoverPdfs(["https://www.plongeon.qc.ca/saison-fictive"], false, http);
    expect(urls).toEqual(["https://www.plongeon.qc.ca/s/Resultats-exemple.xlsx"]);
  });

  test("calendar parser reads a made-up season page", async () => {
    const html = `<html><body><div class="sqs-html-content">
      <h1>SAISON 2026-2027</h1><p class="" data-rte-preserve-empty="true"></p>
      <h2><strong>Compétitions provinciales (par ordre chronologique)</strong></h2>
      <p><strong>Championnat provincial Test 1</strong></p>
      <ul><li><p><strong>Dates: </strong>4 au 6 décembre 2026</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Piscine Test &amp; Fils, Club Exemple</p></li>
      <li><p><strong>Code Sportity :</strong> 2026TEST</p></li>
      <li><p><a href="/s/Invitation-Test.pdf" target="_blank">Invitation</a></p></li>
      <li><p><a href="/s/FORM-TEST.xlsx">Formulaire d’inscription</a></p></li></ul>
      <p><strong>Championnat provincial Test 2</strong></p>
      <ul><li><p><strong>Dates: </strong>5 au 7 février 2027</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Piscine B</p></li><li><p><strong>Code Sportity :</strong> </p></li></ul>
      <p><strong>Annonce sans détails</strong></p>
      <h2><strong>Autres événements avec implication de Plongeon Québec</strong></h2>
      <p><strong>Événement Autre</strong></p>
      <ul><li><p><strong>Dates: </strong>À venir</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Piscine C</p></li></ul>
      <h2><strong>Compétitions régionales (par ordre chronologique) </strong></h2>
      <p><strong>Régionale Test A</strong></p>
      <ul><li><p><strong>Dates: </strong>12-13 décembre 2026</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Ville A</p></li></ul>
      <p><strong>Régionale Test B</strong></p>
      <ul><li><p><strong>Dates: </strong>13 décembre 2026</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Ville B</p></li></ul>
      <p><strong>Régionale Test C</strong></p>
      <ul><li><p><strong>Dates: </strong>1er et 2 février 2027</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Ville C</p></li></ul>
    </div></body></html>`;
    const page = "https://www.plongeon.qc.ca/saison-20262027-copie";
    const entry = (e: Partial<CalendarEntry> & Pick<CalendarEntry, "section" | "title">) => ({
      dateText: null,
      startDate: null,
      endDate: null,
      place: null,
      sportityCode: null,
      links: [],
      ...e,
    });
    expect(await parseSeasonCalendar(html, page)).toEqual([
      entry({
        section: "provincial",
        title: "Championnat provincial Test 1",
        dateText: "4 au 6 décembre 2026",
        startDate: "2026-12-04",
        endDate: "2026-12-06",
        place: "Piscine Test & Fils, Club Exemple",
        sportityCode: "2026TEST",
        links: [
          { label: "Invitation", url: "https://www.plongeon.qc.ca/s/Invitation-Test.pdf" },
          {
            label: "Formulaire d’inscription",
            url: "https://www.plongeon.qc.ca/s/FORM-TEST.xlsx",
          },
        ],
      }),
      entry({
        section: "provincial",
        title: "Championnat provincial Test 2",
        dateText: "5 au 7 février 2027",
        startDate: "2027-02-05",
        endDate: "2027-02-07",
        place: "Piscine B",
      }),
      entry({
        section: "other",
        title: "Événement Autre",
        dateText: "À venir",
        place: "Piscine C",
      }),
      entry({
        section: "regional",
        title: "Régionale Test A",
        dateText: "12-13 décembre 2026",
        startDate: "2026-12-12",
        endDate: "2026-12-13",
        place: "Ville A",
      }),
      entry({
        section: "regional",
        title: "Régionale Test B",
        dateText: "13 décembre 2026",
        startDate: "2026-12-13",
        endDate: "2026-12-13",
        place: "Ville B",
      }),
      entry({
        section: "regional",
        title: "Régionale Test C",
        dateText: "1er et 2 février 2027",
        startDate: "2027-02-01",
        endDate: "2027-02-02",
        place: "Ville C",
      }),
    ]);
  });

  test("French date ranges", () => {
    const range = (startDate: string, endDate: string) => ({ startDate, endDate });
    expect(parseFrenchDateRange("4 au 6 décembre 2026")).toEqual(range("2026-12-04", "2026-12-06"));
    expect(parseFrenchDateRange("12-13 décembre 2026")).toEqual(range("2026-12-12", "2026-12-13"));
    expect(parseFrenchDateRange("13 décembre 2026")).toEqual(range("2026-12-13", "2026-12-13"));
    expect(parseFrenchDateRange("29 novembre au 1er décembre 2026")).toEqual(
      range("2026-11-29", "2026-12-01"),
    );
    expect(parseFrenchDateRange("1er et 2 février 2027")).toEqual(
      range("2027-02-01", "2027-02-02"),
    );
    expect(parseFrenchDateRange("30 décembre au 2 janvier 2027")).toEqual(
      range("2026-12-30", "2027-01-02"),
    );
    expect(parseFrenchDateRange("À venir")).toBeNull();
    expect(parseFrenchDateRange("à confirmer")).toBeNull();
    expect(parseFrenchDateRange("31 février 2027")).toBeNull();
  });

  test("runIngest rejects when fresh-state fetch returns non-2xx", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    let stateCallCount = 0;
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/test.pdf">PDF</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/test.pdf") {
          return new Response(pdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname === "/api/ingest/state") {
          stateCallCount++;
          if (stateCallCount === 1) {
            return Response.json({
              files: [
                {
                  sha256: pdfSha,
                  url: `http://127.0.0.1:${server.port}/test.pdf`,
                  parser_version: "1.0.0",
                },
              ],
              observations: [],
            });
          }
          return new Response("Internal Server Error", { status: 500 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      await expect(
        runIngest(
          [
            "--local",
            "--api-url",
            `http://127.0.0.1:${server.port}`,
            "--source-page",
            `http://127.0.0.1:${server.port}/source-page`,
          ],
          { http: { sleep } },
        ),
      ).rejects.toThrow("Fresh-state request failed: HTTP 500");
      // No retry sooner than the 10 seconds D1 counts an overload over.
      expect(waits).toEqual([10_000, 20_000, 40_000]);
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("runIngest pairs names across the pages of its fresh-state read; a candidate POST that may have written rejects, a refused one fails the pass", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    let stateCallCount = 0;
    const stateSteps: Array<string | null> = [];
    const stateAfter: Array<string | null> = [];
    let posted = "";
    let candidateStatus = 500;
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/test.pdf">PDF</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/test.pdf") {
          return new Response(pdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname === "/api/ingest/state") {
          stateCallCount++;
          stateSteps.push(req.headers.get("x-diveten-ingest-step"));
          stateAfter.push(url.searchParams.get("after"));
          if (stateCallCount === 1) {
            return Response.json({
              files: [
                {
                  sha256: pdfSha,
                  url: `http://127.0.0.1:${server.port}/test.pdf`,
                  parser_version: "1.0.0",
                },
              ],
              observations: [],
            });
          }
          const observation = { normalized: "ZOE, CALQUE", sex: "F", clubId: "c1" };
          if (!url.searchParams.has("after")) {
            return Response.json({
              files: [],
              observations: [{ ...observation, sourceFileId: "s1", aliasId: "a1", diverId: "d1" }],
              next: "s1",
            });
          }
          return Response.json({
            files: [],
            observations: [
              {
                ...observation,
                sourceFileId: "s1",
                aliasId: "a2",
                normalized: "ZO, CALQUE",
                diverId: "d2",
              },
            ],
          });
        }
        if (url.pathname === "/api/ingest/candidates") {
          posted = await req.text();
          return new Response("Internal Server Error", { status: candidateStatus });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      await expect(
        runIngest(
          [
            "--local",
            "--api-url",
            `http://127.0.0.1:${server.port}`,
            "--source-page",
            `http://127.0.0.1:${server.port}/source-page`,
          ],
          { http: { retryDelaysMs: [1, 1], sleep } },
        ),
      ).rejects.toThrow("Candidate POST failed: HTTP 500");
      // One pause between the two pages of the fresh read, then the two retries of the candidate POST.
      expect(waits).toHaveLength(3);
      expect(waits[0]).toBeGreaterThan(0);
      expect(waits[0]).toBeLessThanOrEqual(10_000);
      expect(waits.slice(1)).toEqual([1, 1]);
      expect(stateSteps).toEqual([null, "reconcile", "reconcile"]);
      expect(stateAfter).toEqual([null, null, "s1"]);
      expect(JSON.parse(posted).candidates).toMatchObject([{ aliasA: "a1", aliasB: "a2" }]);

      // Refused before any write: the pass fails but keeps its summary, so its rows stay known.
      candidateStatus = 400;
      const refused = await runIngest(
        [
          "--local",
          "--api-url",
          `http://127.0.0.1:${server.port}`,
          "--source-page",
          `http://127.0.0.1:${server.port}/source-page`,
        ],
        { http: { retryDelaysMs: [1, 1], sleep } },
      );
      // Only the unreadable booklet counts as failed: the refused pairs are no booklet.
      expect(refused).toMatchObject({ failed: 1, pairingRefused: true, candidatesInserted: 0 });
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("runIngest rejects when initial state GET redirects", async () => {
    let destHits = 0;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/ingest/state") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${server.port}/destination` },
          });
        }
        if (url.pathname === "/destination") {
          destHits++;
          return Response.json({ files: [], observations: [] });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      await expect(
        runIngest([
          "--local",
          "--api-url",
          `http://127.0.0.1:${server.port}`,
          "--source-page",
          `http://127.0.0.1:${server.port}/source-page`,
        ]),
      ).rejects.toThrow();
      expect(destHits).toBe(0);
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("runIngest rejects when fresh-state GET redirects after known-hash skip", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    let stateCallCount = 0;
    let destHits = 0;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/test.pdf">PDF</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/test.pdf") {
          return new Response(pdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname === "/api/ingest/state") {
          stateCallCount++;
          if (stateCallCount === 1) {
            return Response.json({
              files: [
                {
                  sha256: pdfSha,
                  url: `http://127.0.0.1:${server.port}/test.pdf`,
                  parser_version: "1.0.0",
                },
              ],
              observations: [],
            });
          }
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${server.port}/destination` },
          });
        }
        if (url.pathname === "/destination") {
          destHits++;
          return Response.json({ files: [], observations: [] });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      await expect(
        runIngest([
          "--local",
          "--api-url",
          `http://127.0.0.1:${server.port}`,
          "--source-page",
          `http://127.0.0.1:${server.port}/source-page`,
        ]),
      ).rejects.toThrow();
      expect(destHits).toBe(0);
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("runIngest rejects when candidate POST redirects with 307 after known-hash skip", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    let stateCallCount = 0;
    let destHits = 0;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/test.pdf">PDF</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/test.pdf") {
          return new Response(pdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname === "/api/ingest/state") {
          stateCallCount++;
          if (stateCallCount === 1) {
            return Response.json({
              files: [
                {
                  sha256: pdfSha,
                  url: `http://127.0.0.1:${server.port}/test.pdf`,
                  parser_version: "1.0.0",
                },
              ],
              observations: [],
            });
          }
          return Response.json({
            files: [
              {
                sha256: pdfSha,
                url: `http://127.0.0.1:${server.port}/test.pdf`,
                parser_version: "1.0.0",
              },
            ],
            observations: [
              {
                sourceFileId: "s1",
                aliasId: "a1",
                normalized: "ZOE, CALQUE",
                diverId: "d1",
                sex: "F",
                clubId: "c1",
              },
              {
                sourceFileId: "s1",
                aliasId: "a2",
                normalized: "ZO, CALQUE",
                diverId: "d2",
                sex: "F",
                clubId: "c1",
              },
            ],
          });
        }
        if (url.pathname === "/api/ingest/candidates") {
          return new Response(null, {
            status: 307,
            headers: { location: `http://127.0.0.1:${server.port}/destination` },
          });
        }
        if (url.pathname === "/destination") {
          destHits++;
          return Response.json({ inserted: 1, rowsWritten: 3 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      await expect(
        runIngest([
          "--local",
          "--api-url",
          `http://127.0.0.1:${server.port}`,
          "--source-page",
          `http://127.0.0.1:${server.port}/source-page`,
        ]),
      ).rejects.toThrow();
      expect(destHits).toBe(0);
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("runIngest all-skipped positive reconciliation with real Worker and D1", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });

    const fixturePath = resolve(__dirname, "fixtures/iss-booklet-ingest.txt");
    const fixtureText = readFileSync(fixturePath, "utf-8");
    const booklet = parseIssBooklet(fixtureText);

    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    await worker.raw.put(`iss_booklet/${pdfSha}.pdf`, pdfBytes);
    const seedRes = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/booklet.pdf",
          sha256: pdfSha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(seedRes.status).toBe(201);

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/booklet.pdf">Booklet</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/booklet.pdf") {
          return new Response(pdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      const summary = await runIngest([
        "--local",
        "--api-url",
        `http://127.0.0.1:${server.port}`,
        "--source-page",
        `http://127.0.0.1:${server.port}/source-page`,
      ]);

      expect(summary.ingested).toBe(0);
      expect(summary.skipped).toBe(1);
      expect(summary.unsupported).toBe(0);
      expect(summary.candidatesInserted).toBe(1);

      const candRows = await worker.db.prepare("SELECT * FROM merge_candidate").all();
      expect(candRows.results).toHaveLength(1);
      expect(candRows.results[0].status).toBe("open");
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
      await worker.dispose();
    }
  });

  test("runIngest defers a new booklet when the row budget has no room for its ceiling", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });

    const fixturePath = resolve(__dirname, "fixtures/iss-booklet-ingest.txt");
    const fixtureText = readFileSync(fixturePath, "utf-8");
    const booklet = parseIssBooklet(fixtureText);

    const knownPdfBytes = Buffer.from("%PDF-1.4\n%synthetic-known\n%%EOF");
    const newPdfBytes = Buffer.from("%PDF-1.4\n%synthetic-new\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(knownPdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    await worker.raw.put(`iss_booklet/${pdfSha}.pdf`, knownPdfBytes);
    const seedRes = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/booklet.pdf",
          sha256: pdfSha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(seedRes.status).toBe(201);

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(
            `<a href="/booklet.pdf">Known</a><a href="/new-booklet.pdf">New</a>`,
            { headers: { "content-type": "text/html" } },
          );
        }
        if (url.pathname === "/booklet.pdf") {
          return new Response(knownPdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname === "/new-booklet.pdf") {
          return new Response(newPdfBytes, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    const spawnSpy = spyOn(Bun, "spawn");
    try {
      const summary = await runIngest([
        "--local",
        "--api-url",
        `http://127.0.0.1:${server.port}`,
        "--source-page",
        `http://127.0.0.1:${server.port}/source-page`,
        "--max-rows",
        String(BOOKLET_ROW_CEILING - 1),
      ]);

      expect(summary.ingested).toBe(0);
      expect(summary.skipped).toBe(1);
      expect(summary.unsupported).toBe(0);
      expect(summary.deferred).toBe(1);
      expect(summary.rowsWritten).toBe(0);
      expect(spawnSpy).not.toHaveBeenCalled();

      const sourceCount = await worker.db
        .prepare("SELECT count(*) AS c FROM source_file")
        .first<{ c: number }>();
      expect(sourceCount?.c).toBe(1);
    } finally {
      spawnSpy.mockRestore();
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
      await worker.dispose();
    }
  });
});

function buildCourierPdf(text: string): Uint8Array {
  const pages = text.split("\f");
  const objects: Array<{ id: number; body: string | Uint8Array }> = [];
  let nextId = 1;
  const catalogId = nextId++;
  const pagesId = nextId++;
  const fontId = nextId++;
  const pageIds: number[] = [];

  for (const pageText of pages) {
    const lines = pageText.split(/\r?\n/);
    let longest = 0;
    for (const line of lines) {
      if (line.length > longest) longest = line.length;
    }
    const width = Math.max(612, 72 + 6 * longest);
    const height = 72 + 12 * Math.max(1, lines.length);

    const contentLines = ["BT", "/F1 10 Tf", "12 TL", `36 ${height - 36} Td`];
    lines.forEach((line, idx) => {
      const escaped = line.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
      contentLines.push(idx === 0 ? `(${escaped}) Tj` : `T* (${escaped}) Tj`);
    });
    contentLines.push("ET");
    const streamBytes = Buffer.from(`${contentLines.join("\n")}\n`, "latin1");

    const contentId = nextId++;
    const pageId = nextId++;
    pageIds.push(pageId);

    objects.push({
      id: contentId,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${streamBytes.length} >>\nstream\n`, "ascii"),
        streamBytes,
        Buffer.from("endstream", "ascii"),
      ]),
    });
    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    });
  }

  objects.unshift(
    { id: catalogId, body: `<< /Type /Catalog /Pages ${pagesId} 0 R >>` },
    {
      id: pagesId,
      body: `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
    },
    {
      id: fontId,
      body: "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
    },
  );
  objects.sort((a, b) => a.id - b.id);

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
  let offset = chunks[0].length;
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(offset);
    const head = Buffer.from(`${obj.id} 0 obj\n`, "ascii");
    const mid =
      typeof obj.body === "string" ? Buffer.from(obj.body, "latin1") : Buffer.from(obj.body);
    const tail = Buffer.from("\nendobj\n", "ascii");
    chunks.push(head, mid, tail);
    offset += head.length + mid.length + tail.length;
  }

  const xrefStart = offset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  xrefLines.push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`,
  );
  chunks.push(Buffer.from(xrefLines.join(""), "ascii"));
  return new Uint8Array(Buffer.concat(chunks));
}

describe("parser diagnostics line", () => {
  test("counts problems per kind of reason, without the printed numbers", () => {
    const line = problemsLogLine("a".repeat(64), [
      { line: 9, reason: "points: expected 33.60, printed 33.00" },
      { line: 4, reason: "unrecognized line" },
      { line: 9, reason: "running total: expected 110.80, printed 109.80" },
      { line: 12, reason: "points: expected 63.00, printed 64.00" },
    ]);
    expect(JSON.parse(line)).toEqual({
      sha256: "a".repeat(64),
      problems: 4,
      lines: [4, 9, 12],
      reasons: { points: 2, "unrecognized line": 1, "running total": 1 },
    });
  });
});

/** A made-up bot-check page a booklet link may answer with instead of the PDF. */
const BLOCKED_PAGE =
  "<!DOCTYPE html>\n<html lang=en><head><title>One moment, please...</title></head><body>Made-up check page</body></html>";
/** How the log line shows the page's first 64 bytes (the newline becomes `.`). */
const BLOCKED_PAGE_HEAD = '"<!DOCTYPE html>.<html lang=en><head><title>One moment, please..."';
const blockedPageResponse = () =>
  new Response(BLOCKED_PAGE, { headers: { "content-type": "text/html; charset=UTF-8" } });

describe("ingest resilience, raw PUT upload, and failure isolation", () => {
  let server: ReturnType<typeof Bun.serve> | undefined;

  afterEach(() => {
    if (server) {
      server.stop(true);
      server = undefined;
    }
  });

  test("download fails twice then succeeds and stores booklet via PUT /api/ingest/raw/:sha256", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });
    const fixtureText = readFileSync(
      resolve(__dirname, "fixtures/iss-booklet-ingest.txt"),
      "utf-8",
    );
    const pdfBytes = buildCourierPdf(fixtureText);
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    let pdfHits = 0;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/booklet.pdf">Booklet</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/booklet.pdf") {
          pdfHits++;
          if (pdfHits <= 2) {
            return new Response("temporary outage", { status: 503 });
          }
          return new Response(pdfBytes, { headers: { "content-type": "application/pdf" } });
        }
        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const logged: string[] = [];
    const logSpy = spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logged.push(String(msg ?? ""));
    });
    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      const summary = await runIngest(
        [
          "--local",
          "--api-url",
          `http://127.0.0.1:${server.port}`,
          "--source-page",
          `http://127.0.0.1:${server.port}/source-page`,
        ],
        { http: { retryDelaysMs: [1, 1] } },
      );
      expect(pdfHits).toBe(3);
      const bookletRows = JSON.parse(logged[0]).rowsWritten as number;
      expect(summary).toEqual({
        ingested: 1,
        skipped: 0,
        unsupported: 0,
        notPdf: 0,
        outOfSeason: 0,
        deferred: 0,
        failed: 0,
        candidatesInserted: 1,
        rowsWritten: bookletRows,
        workerBudgetRefused: false,
        workerDeferredBooklets: 0,
      });
      const rawObj = await worker.raw.get(`iss_booklet/${pdfSha}.pdf`);
      expect(rawObj).not.toBeNull();
      if (rawObj) {
        expect(new Uint8Array(await rawObj.arrayBuffer())).toEqual(pdfBytes);
      }
      expect(logged).toHaveLength(4);
      expect(JSON.parse(logged[0])).toMatchObject({
        kind: "booklet",
        sha256: pdfSha,
        problems: 0,
        operation: "inserted",
      });
      expect(JSON.parse(logged[0]).rowsWritten).toBeGreaterThan(0);
      expect(JSON.parse(logged[1])).toMatchObject({ kind: "french-names", merged: 0 });
      expect(JSON.parse(logged[2])).toMatchObject({ kind: "candidates", inserted: 1 });
      expect(logged[3]).toBe(JSON.stringify(summary));
    } finally {
      logSpy.mockRestore();
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
      await worker.dispose();
    }
  });

  test("isolates permanently failing booklet, stores next valid booklet, and CLI exits 1", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });
    const fixtureText = readFileSync(
      resolve(__dirname, "fixtures/iss-booklet-ingest.txt"),
      "utf-8",
    );
    const pdfBytes = buildCourierPdf(fixtureText);

    let brokenHits = 0;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/broken-404.pdf">Broken</a><a href="/good.pdf">Good</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/broken-404.pdf") {
          brokenHits++;
          return new Response("Missing", { status: 404 });
        }
        if (url.pathname === "/good.pdf") {
          return new Response(pdfBytes, { headers: { "content-type": "application/pdf" } });
        }
        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const cliProc = Bun.spawn(
      [
        process.execPath,
        "ingest/index.ts",
        "--local",
        "--api-url",
        `http://127.0.0.1:${server.port}`,
        "--source-page",
        `http://127.0.0.1:${server.port}/source-page`,
      ],
      {
        env: { ...process.env, INGEST_TOKEN: "test-token" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(cliProc.stdout).text(),
      new Response(cliProc.stderr).text(),
      cliProc.exited,
    ]);
    await worker.dispose();

    expect(exitCode).toBe(1);
    expect(brokenHits).toBe(1); // 404 attempted once
    expect(stderrText).toContain("broken-404.pdf");
    const lines = stdoutText.trim().split("\n");
    expect(lines).toHaveLength(4);
    const bookletLine = JSON.parse(lines[0]) as {
      kind: string;
      problems: number;
      operation: string;
      rowsWritten: number;
    };
    expect(bookletLine.kind).toBe("booklet");
    expect(bookletLine.problems).toBe(0);
    expect(bookletLine.operation).toBe("inserted");
    expect(bookletLine.rowsWritten).toBeGreaterThan(0);
    expect(JSON.parse(lines[1])).toMatchObject({ kind: "french-names", merged: 0 });
    const candidateLine = JSON.parse(lines[2]) as { kind: string; inserted: number };
    expect(candidateLine.kind).toBe("candidates");
    expect(candidateLine.inserted).toBe(1);
    const summaryLine = JSON.parse(lines[3]) as {
      ingested: number;
      failed: number;
      candidatesInserted: number;
    };
    expect(summaryLine.ingested).toBe(1);
    expect(summaryLine.failed).toBe(1);
    expect(summaryLine.candidatesInserted).toBe(1);
  });

  test("a real PDF beside a web page is still stored; over 10% not a PDF exits 1", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });
    const fixtureText = readFileSync(
      resolve(__dirname, "fixtures/iss-booklet-ingest.txt"),
      "utf-8",
    );
    const pdfBytes = buildCourierPdf(fixtureText);

    let blockedHits = 0;
    const rawPuts: string[] = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/blocked.pdf">Blocked</a><a href="/good.pdf">Good</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/blocked.pdf") {
          blockedHits++;
          return blockedPageResponse();
        }
        if (url.pathname === "/good.pdf") {
          return new Response(pdfBytes, { headers: { "content-type": "application/pdf" } });
        }
        if (url.pathname.startsWith("/api/")) {
          if (req.method === "PUT" && url.pathname.startsWith("/api/ingest/raw/")) {
            rawPuts.push(url.pathname.slice("/api/ingest/raw/".length));
          }
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    const port = server.port;

    const cliProc = Bun.spawn(
      [
        process.execPath,
        "ingest/index.ts",
        "--local",
        "--api-url",
        `http://127.0.0.1:${port}`,
        "--source-page",
        `http://127.0.0.1:${port}/source-page`,
      ],
      {
        env: { ...process.env, INGEST_TOKEN: "test-token" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(cliProc.stdout).text(),
      new Response(cliProc.stderr).text(),
      cliProc.exited,
    ]);
    await worker.dispose();

    const lastLine = stdoutText.trim().split("\n").at(-1) ?? "";
    expect(exitCode).toBe(1);
    expect(JSON.parse(lastLine) as IngestRunSummary).toMatchObject({
      ingested: 1,
      notPdf: 1,
      failed: 0,
      unsupported: 0,
    });
    expect(blockedHits).toBe(1);
    expect(rawPuts).toEqual([sha256Hex(pdfBytes)]);
    expect(stderrText).toContain(
      `Booklet not a PDF (http://127.0.0.1:${port}/blocked.pdf): HTTP 200, content type text/html; charset=UTF-8, first bytes ${BLOCKED_PAGE_HEAD}`,
    );
    expect(stderrText).toContain("Booklets not a PDF: 1 of 2, over 10%");
    expect(stderrText).not.toContain("Booklet failed");
    console.log(
      `CHECK NOTPDF-BOUND exit=${exitCode} summary=${lastLine} rawPuts=${rawPuts.length}`,
    );
  }, 120_000);

  test("Access service token: a --local CLI run with both variables set sends no service-token header and exits 0", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });
    const fixtureText = readFileSync(
      resolve(__dirname, "fixtures/iss-booklet-ingest.txt"),
      "utf-8",
    );
    const pdfBytes = buildCourierPdf(fixtureText);
    // Every request the local server saw: `METHOD /path` and its header names.
    const requestLog: Array<{ key: string; headerNames: string[] }> = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        requestLog.push({
          key: `${req.method} ${url.pathname}`,
          headerNames: [...req.headers.keys()].map((name) => name.toLowerCase()),
        });
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/good.pdf">Good</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/good.pdf") {
          return new Response(pdfBytes, { headers: { "content-type": "application/pdf" } });
        }
        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const cliProc = Bun.spawn(
      [
        process.execPath,
        "ingest/index.ts",
        "--local",
        "--api-url",
        `http://127.0.0.1:${server.port}`,
        "--source-page",
        `http://127.0.0.1:${server.port}/source-page`,
      ],
      {
        env: {
          ...process.env,
          INGEST_TOKEN: "test-token",
          CF_ACCESS_CLIENT_ID: ACCESS_ID,
          CF_ACCESS_CLIENT_SECRET: ACCESS_SECRET,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdoutText, , exitCode] = await Promise.all([
      new Response(cliProc.stdout).text(),
      new Response(cliProc.stderr).text(),
      cliProc.exited,
    ]);
    await worker.dispose();

    expect(exitCode).toBe(0);
    const apiRequests = requestLog.filter((entry) => entry.key.includes(" /api/"));
    expect(apiRequests.map((entry) => entry.key)).toEqual(
      expect.arrayContaining(["GET /api/ingest/state", "POST /api/ingest"]),
    );
    const accessHeaderCount = requestLog.filter((entry) =>
      entry.headerNames.some((name) => name.startsWith("cf-access-client-")),
    ).length;
    expect(accessHeaderCount).toBe(0);
    const summaryLine = JSON.parse(stdoutText.trim().split("\n").at(-1) ?? "{}") as {
      ingested: number;
      failed: number;
    };
    expect(summaryLine).toMatchObject({ ingested: 1, failed: 0 });
    process.stdout.write(
      `CHECK A4 local cli exit=${exitCode} requests=${requestLog.length} api=${apiRequests.map((entry) => entry.key).join(",")} cfAccessHeaders=${accessHeaderCount} ingested=${summaryLine.ingested} failed=${summaryLine.failed}\n`,
    );
  });

  test("preserves summary when all downloads fail and counts body-read timeout as failure", async () => {
    let timeoutHits = 0;
    let stallController: ReadableStreamDefaultController<Uint8Array> | undefined;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/ingest/state") {
          return Response.json({ files: [], observations: [] });
        }
        if (url.pathname === "/source-page") {
          return new Response(
            `<a href="/stall.pdf">Stall</a><a href="/not-found.pdf">Missing</a>`,
            { headers: { "content-type": "text/html" } },
          );
        }
        if (url.pathname === "/stall.pdf") {
          timeoutHits++;
          return new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                stallController = c;
                c.enqueue(new TextEncoder().encode("%PDF-1.4\n"));
              },
            }),
            { headers: { "content-type": "application/pdf" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      const summary = await runIngest(
        [
          "--local",
          "--api-url",
          `http://127.0.0.1:${server.port}`,
          "--source-page",
          `http://127.0.0.1:${server.port}/source-page`,
        ],
        { http: { timeoutMs: 30, retryDelaysMs: [1, 1] } },
      );
      expect(timeoutHits).toBe(3);
      expect(summary).toEqual({
        ingested: 0,
        skipped: 0,
        unsupported: 0,
        notPdf: 0,
        outOfSeason: 0,
        deferred: 0,
        failed: 2,
        candidatesInserted: 0,
        rowsWritten: 0,
        workerBudgetRefused: false,
        workerDeferredBooklets: 0,
      });
    } finally {
      try {
        stallController?.close();
      } catch {}
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("state or source-page exhaustion prevents ingestion after retries", async () => {
    let stateHits = 0;
    let sourceHits = 0;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/ingest/state") {
          stateHits++;
          return new Response("Down", { status: 503 });
        }
        if (url.pathname === "/source-page") {
          sourceHits++;
          return new Response("Down", { status: 502 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      await expect(
        runIngest(
          [
            "--local",
            "--api-url",
            `http://127.0.0.1:${server.port}`,
            "--source-page",
            `http://127.0.0.1:${server.port}/source-page`,
          ],
          { http: { retryDelaysMs: [1, 1] } },
        ),
      ).rejects.toThrow("HTTP 503");
      expect(stateHits).toBe(3);
      expect(sourceHits).toBe(0);

      // Now make state succeed and exhaust source page
      server.stop(true);
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/api/ingest/state") {
            return Response.json({ files: [], observations: [] });
          }
          if (url.pathname === "/source-page") {
            sourceHits++;
            return new Response("Down", { status: 502 });
          }
          return new Response("Not Found", { status: 404 });
        },
      });

      await expect(
        runIngest(
          [
            "--local",
            "--api-url",
            `http://127.0.0.1:${server.port}`,
            "--source-page",
            `http://127.0.0.1:${server.port}/source-page`,
          ],
          { http: { retryDelaysMs: [1, 1] } },
        ),
      ).rejects.toThrow("HTTP 502");
      expect(sourceHits).toBe(3);
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("row budget counts the ceiling for lost and exhausted POST answers and stops before crossing it", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });
    const fixturePath = resolve(__dirname, "fixtures/iss-booklet-ingest.txt");
    const baseFixture = readFileSync(fixturePath, "utf-8");

    const booklets: Array<{ id: number; sha256: string; pdfBytes: Uint8Array }> = [];
    for (let i = 0; i < 6; i++) {
      const text = baseFixture.replaceAll("Rencontre Test 2026", `Rencontre Test 2026 - Meet ${i}`);
      const pdfBytes = buildCourierPdf(text);
      const hasher = new Bun.CryptoHasher("sha256");
      hasher.update(pdfBytes);
      const sha256 = hasher.digest("hex").toLowerCase();
      booklets.push({ id: i, sha256, pdfBytes });
    }

    const postAttemptsBySha: Record<string, number> = {};
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);

        if (url.pathname === "/source-page") {
          const html = booklets
            .map((b) => `<a href="/booklet-${b.id}.pdf">Booklet ${b.id}</a>`)
            .join("\n");
          return new Response(html, { headers: { "content-type": "text/html" } });
        }

        const bookletMatch = url.pathname.match(/^\/booklet-(\d+)\.pdf$/);
        if (bookletMatch) {
          const id = parseInt(bookletMatch[1], 10);
          const b = booklets.find((item) => item.id === id);
          if (b) {
            return new Response(b.pdfBytes, { headers: { "content-type": "application/pdf" } });
          }
        }

        if (url.pathname === "/api/ingest" && req.method === "POST") {
          const bodyText = await req.text();
          const payload = JSON.parse(bodyText);
          const sha256 = String(payload?.source?.sha256 ?? "");
          postAttemptsBySha[sha256] = (postAttemptsBySha[sha256] ?? 0) + 1;
          const attempt = postAttemptsBySha[sha256];

          const workerRes = await worker.fetch("/api/ingest", {
            method: "POST",
            headers: req.headers,
            body: bodyText,
          });

          if (sha256 === booklets[0].sha256 && attempt === 1) {
            await workerRes.arrayBuffer();
            return new Response("Simulated response loss", { status: 503 });
          }

          if (sha256 === booklets[1].sha256 && attempt <= 3) {
            await workerRes.arrayBuffer();
            return new Response("Simulated exhausted response loss", { status: 503 });
          }

          return workerRes;
        }

        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    const loggedBookletLines: string[] = [];
    const logSpy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      const line = args
        .map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a)))
        .join(" ");
      if (line.includes('"kind":"booklet"') || line.includes('"kind": "booklet"')) {
        loggedBookletLines.push(line);
      }
    });

    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";

    try {
      // Room for three ceilings: the two uncertain answers take one ceiling each, the third booklet
      // fits exactly, and after its acknowledged rows no fourth ceiling fits.
      const summary = await runIngest(
        [
          "--local",
          "--api-url",
          `http://127.0.0.1:${server.port}`,
          "--source-page",
          `http://127.0.0.1:${server.port}/source-page`,
          "--max-rows",
          String(3 * BOOKLET_ROW_CEILING),
        ],
        { http: { retryDelaysMs: [1, 2] } },
      );

      const d1Rows = await worker.db.prepare("SELECT id, sha256 FROM source_file").all();
      const storedShas = new Set(
        d1Rows.results.map((r: Record<string, unknown>) => String(r.sha256).toLowerCase()),
      );
      expect(storedShas).toEqual(new Set([0, 1, 2].map((i) => booklets[i].sha256)));

      expect(summary.ingested).toBe(2);
      expect(summary.skipped).toBe(0);
      expect(summary.unsupported).toBe(0);
      expect(summary.deferred).toBe(3);
      expect(summary.failed).toBe(1);

      const records = loggedBookletLines.map((l) => JSON.parse(l));
      expect(records.map((r) => r.sha256)).toEqual([booklets[0].sha256, booklets[2].sha256]);
      // Booklet 0's retry was answered `skipped`: its rows are unknown and count the ceiling.
      expect(records[0].rowsWritten).toBeNull();
      expect(typeof records[0].problems).toBe("number");
      const acknowledged = records[1].rowsWritten as number;
      expect(acknowledged).toBeGreaterThan(0);
      expect(summary.rowsWritten).toBe(2 * BOOKLET_ROW_CEILING + acknowledged);
    } finally {
      logSpy.mockRestore();
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
      if (server) server.stop(true);
      await worker.dispose();
    }
  });
});

describe("ingest ends a pass the store does not take writes from", () => {
  const fixture = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");
  const meetPdf = (name: string) =>
    buildCourierPdf(fixture.replaceAll("Rencontre Test 2026", `Rencontre Test 2026 - ${name}`));

  /**
   * Runs passes over one source page linking `files` in order (null: the source fails with HTTP
   * 500), with a real Worker and D1. `post` may answer a booklet's POST in the Worker's place.
   */
  async function withSource(
    files: Record<string, Uint8Array | string | null>,
    run: (pass: (post?: (name: string) => Response | undefined) => Promise<Pass>) => Promise<void>,
  ): Promise<void> {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });
    const downloads: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/source-page") {
          const html = Object.keys(files).map((name) => `<a href="/${name}.pdf">${name}</a>`);
          return new Response(html.join("\n"), { headers: { "content-type": "text/html" } });
        }
        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        const name = url.pathname.slice(1, -".pdf".length);
        downloads.push(name);
        const body = files[name];
        return body == null ? new Response("down", { status: 500 }) : new Response(body);
      },
    });
    const origin = `http://127.0.0.1:${server.port}`;
    const errors: string[] = [];
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = spyOn(console, "error").mockImplementation((msg?: unknown) => {
      errors.push(String(msg));
    });
    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      await run(async (post) => {
        downloads.length = 0;
        errors.length = 0;
        const summary = await runIngest(
          ["--local", "--api-url", origin, "--source-page", `${origin}/source-page`],
          {
            http: {
              retryDelaysMs: [1, 1],
              fetch: async (input, init) => {
                if (init?.method === "POST" && String(input) === `${origin}/api/ingest`) {
                  const { source } = JSON.parse(String(init.body)) as { source: { url: string } };
                  const answer = post?.(source.url.slice(origin.length + 1, -".pdf".length));
                  if (answer) return answer;
                }
                return fetch(input, init);
              },
            },
          },
        );
        return { summary, downloads: [...downloads], errors: [...errors] };
      });
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
      server.stop(true);
      await worker.dispose();
    }
  }

  interface Pass {
    summary: IngestRunSummary;
    downloads: string[];
    errors: string[];
  }

  test("three booklets in a row not saved end the pass, and the next pass stores all of them", async () => {
    const names = ["a", "b", "c", "d", "e"];
    await withSource(
      Object.fromEntries(names.map((name) => [name, meetPdf(name)])),
      async (pass) => {
        // Each upload is taken; the POST after it gets a 5xx or no connection.
        const stopped = await pass((name) => {
          if (name === "b") throw new TypeError("Unable to connect");
          return new Response("down", { status: name === "a" ? 500 : 503 });
        });

        expect(stopped.downloads).toEqual(["a", "b", "c"]);
        expect(stopped.summary).toMatchObject({
          ingested: 0,
          skipped: 0,
          unsupported: 0,
          failed: 3,
          deferred: 2,
          candidatesInserted: 0,
          rowsWritten: 3 * BOOKLET_ROW_CEILING,
          workerBudgetRefused: false,
        });
        expect(stopped.errors.filter((line) => line.includes("not accepting writes"))).toHaveLength(
          1,
        );

        const next = await pass();
        expect(next.summary).toMatchObject({ ingested: 5, skipped: 0, failed: 0, deferred: 0 });
      },
    );
  }, 120_000);

  test("a refused booklet costs no rows; one refused after a lost answer costs the ceiling", async () => {
    await withSource({ refused: meetPdf("refused"), lost: meetPdf("lost") }, async (pass) => {
      let lostAttempts = 0;
      const { summary } = await pass((name) => {
        if (name === "lost" && ++lostAttempts === 1) return new Response("down", { status: 503 });
        return Response.json({ error: "Entry rank must be an integer" }, { status: 400 });
      });

      expect(summary).toMatchObject({ failed: 2, rowsWritten: BOOKLET_ROW_CEILING });
    });
  }, 120_000);

  test("unreadable files, refusals and failures between saved booklets do not end the pass", async () => {
    const files = {
      down1: meetPdf("down1"),
      down2: meetPdf("down2"),
      saved1: meetPdf("saved1"),
      down3: meetPdf("down3"),
      "source-500": null,
      "web-page": "<html>Checking your browser</html>",
      invitation: buildCourierPdf("Invitation to a meet"),
      refused: meetPdf("refused"),
      down4: meetPdf("down4"),
      saved2: meetPdf("saved2"),
    };
    await withSource(files, async (pass) => {
      const { summary, errors } = await pass((name) => {
        if (name === "refused") return new Response("bad input", { status: 400 });
        if (name.startsWith("down")) return new Response("down", { status: 500 });
        return undefined;
      });

      expect(summary).toMatchObject({
        ingested: 2,
        unsupported: 1,
        notPdf: 1,
        failed: 6,
        deferred: 0,
      });
      expect(errors.filter((line) => line.includes("not accepting writes"))).toEqual([]);
    });
  }, 120_000);
});

describe("ingest bounds on extracted booklet text", () => {
  let server: ReturnType<typeof Bun.serve> | undefined;
  let tempDir: string;
  const fixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "diveten-bounds-"));
  });

  afterEach(async () => {
    if (server) {
      server.stop(true);
      server = undefined;
    }
    await rm(tempDir, { recursive: true, force: true });
  });

  test("extractTextFromPdf refuses text over its cap and returns the converter's text otherwise", async () => {
    const path = join(tempDir, "repeated.pdf");
    await Bun.write(path, buildCourierPdf(Array(200).fill(fixtureText).join("\f")));
    const expected = await new Response(
      Bun.spawn(["pdftotext", "-layout", path, "-"], { stdout: "pipe" }).stdout,
    ).text();
    expect(Buffer.byteLength(expected)).toBeGreaterThan(256 * 1024);
    await expect(extractTextFromPdf(path, 4096)).rejects.toBeInstanceOf(OversizedTextError);
    const text = await extractTextFromPdf(path);
    expect(text).toBe(expected);
    console.log(
      `CHECK A3 extract bytes=${Buffer.byteLength(expected)} capped=OversizedTextError@4096 default=identical`,
    );
  });

  test("runIngest refuses a booklet whose text is over 8 MiB: unsupported, no upload, no POST", async () => {
    resetWorkerBundleCache();
    const worker = await createTestWorker({ ingestToken: "test-token" });
    const booklet = parseIssBooklet(fixtureText);
    const knownPdfBytes = Buffer.from("%PDF-1.4\n%synthetic-known\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(knownPdfBytes);
    const knownSha = hasher.digest("hex").toLowerCase();
    await worker.raw.put(`iss_booklet/${knownSha}.pdf`, knownPdfBytes);
    const seedRes = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: "http://127.0.0.1/booklet.pdf",
          sha256: knownSha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(seedRes.status).toBe(201);

    // 1,500 pages of 60 ordinary 100-character lines: over 8.5 MiB once extracted.
    const filler: string[] = [];
    for (let page = 0; page < 1500; page++) {
      const lines: string[] = [];
      for (let line = 0; line < 60; line++) {
        lines.push(`Filler page ${page} line ${line}`.padEnd(100, "."));
      }
      filler.push(lines.join("\n"));
    }
    const bigPdf = buildCourierPdf(filler.join("\f"));
    const bigHasher = new Bun.CryptoHasher("sha256");
    bigHasher.update(bigPdf);
    const bigSha = bigHasher.digest("hex").toLowerCase();

    const requests: string[] = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        requests.push(`${req.method} ${url.pathname}`);
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/known.pdf">Known</a><a href="/oversized.pdf">Big</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/known.pdf") {
          return new Response(knownPdfBytes, { headers: { "content-type": "application/pdf" } });
        }
        if (url.pathname === "/oversized.pdf") {
          return new Response(bigPdf, { headers: { "content-type": "application/pdf" } });
        }
        if (url.pathname.startsWith("/api/")) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.body,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const errors: string[] = [];
    const errorSpy = spyOn(console, "error").mockImplementation((msg?: unknown) => {
      errors.push(String(msg ?? ""));
    });
    const logSpy = spyOn(console, "log").mockImplementation(() => undefined);
    const origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    try {
      const started = performance.now();
      const summary = await runIngest([
        "--local",
        "--api-url",
        `http://127.0.0.1:${server.port}`,
        "--source-page",
        `http://127.0.0.1:${server.port}/source-page`,
      ]);
      const ms = performance.now() - started;
      expect(summary.skipped).toBe(1);
      expect(summary.unsupported).toBe(1);
      expect(summary.failed).toBe(0);
      expect(summary.ingested).toBe(0);
      expect(errors).toContain(
        `Booklet refused (http://127.0.0.1:${server.port}/oversized.pdf): extracted text over 8388608 bytes, sha256 ${bigSha}`,
      );
      expect(requests.filter((request) => request.startsWith("PUT /api/ingest/raw/"))).toEqual([]);
      expect(requests).not.toContain("POST /api/ingest");
      const sourceCount = await worker.db
        .prepare("SELECT count(*) AS c FROM source_file")
        .first<{ c: number }>();
      expect(sourceCount?.c).toBe(1);
      logSpy.mockRestore();
      console.log(
        `CHECK A3 skipped=${summary.skipped} unsupported=${summary.unsupported} failed=${summary.failed} ingested=${summary.ingested} ms=${ms.toFixed(0)}`,
      );
      console.log(
        `CHECK A3 refusal log=${errors.find((line) => line.startsWith("Booklet refused")) ?? "missing"}`,
      );
      console.log(
        `CHECK A3 requests raw_puts=${requests.filter((request) => request.startsWith("PUT /api/ingest/raw/")).length} ingest_posts=${requests.filter((request) => request === "POST /api/ingest").length}`,
      );
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
      await worker.dispose();
    }
  });
});

describe("ingest --reread of stored booklets", () => {
  let server: ReturnType<typeof Bun.serve> | undefined;
  let worker: Awaited<ReturnType<typeof createTestWorker>>;
  let origEnv: string | undefined;
  let logged: string[];
  let logSpy: ReturnType<typeof spyOn>;
  let sourceSiteHits: number;
  // Made-up pages the source site serves: path to HTML text or PDF bytes.
  let sitePages: Map<string, string | Uint8Array>;
  let rawPuts: number;
  let candidatePosts: number;
  // Every request that reached the Worker, in order; `coded` marks its daily-write-budget 429.
  let workerLog: Array<{ key: string; coded: boolean }>;
  let postHook: ((req: Request, bodyText: string) => Promise<Response | null>) | undefined;

  const baseFixture = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");

  interface Stored {
    sha256: string;
    bytes: Uint8Array;
    text: string;
  }

  function sha256Of(bytes: Uint8Array): string {
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(bytes);
    return hasher.digest("hex").toLowerCase();
  }

  // Seeds a stored file as an old parser read it: first event without a sex, version 1.0.0.
  async function seedOld(name: string): Promise<Stored> {
    const text = baseFixture.replaceAll("Rencontre Test 2026", `Rencontre Test 2026 - ${name}`);
    const bytes = buildCourierPdf(text);
    const sha256 = sha256Of(bytes);
    await worker.raw.put(`iss_booklet/${sha256}.pdf`, bytes);
    const booklet = parseIssBooklet(text);
    booklet.events[0].sex = null;
    const res = await worker.fetch("/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: {
          url: `https://diving.ca/${name}.pdf`,
          sha256,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: "1.0.0",
        },
        booklet,
      }),
    });
    expect(res.status).toBe(201);
    return { sha256, bytes, text };
  }

  async function versions(): Promise<Record<string, string>> {
    const rows = await worker.db.prepare("SELECT sha256, parser_version FROM source_file").all<{
      sha256: string;
      parser_version: string;
    }>();
    return Object.fromEntries(rows.results.map((r) => [r.sha256, r.parser_version]));
  }

  async function reread(extra: string[] = [], http = { retryDelaysMs: [1, 1] }) {
    if (!server) throw new Error("no server");
    return runIngest(
      ["--local", "--reread", "--api-url", `http://127.0.0.1:${server.port}`, ...extra],
      { http },
    );
  }

  function bookletLines(): Array<Record<string, unknown>> {
    return logged
      .filter((line) => line.includes('"kind":"booklet"'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  beforeEach(async () => {
    resetWorkerBundleCache();
    worker = await createTestWorker({ ingestToken: "test-token" });
    sourceSiteHits = 0;
    rawPuts = 0;
    candidatePosts = 0;
    postHook = undefined;
    logged = [];
    workerLog = [];
    sitePages = new Map();
    logSpy = spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logged.push(String(msg ?? ""));
    });
    origEnv = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (!url.pathname.startsWith("/api/")) {
          const page = sitePages.get(url.pathname);
          if (page !== undefined) {
            return new Response(page, {
              headers: {
                "content-type": url.pathname.endsWith(".pdf") ? "application/pdf" : "text/html",
              },
            });
          }
          sourceSiteHits++;
          return new Response("Not Found", { status: 404 });
        }
        if (req.method === "PUT" && url.pathname.startsWith("/api/ingest/raw/")) rawPuts++;
        if (url.pathname === "/api/ingest/candidates") candidatePosts++;
        const bodyText = req.method === "POST" ? await req.text() : null;
        if (bodyText !== null && url.pathname === "/api/ingest" && postHook) {
          const hooked = await postHook(req, bodyText);
          if (hooked) return hooked;
        }
        const forwarded = await worker.fetch(url.pathname + url.search, {
          method: req.method,
          headers: req.headers,
          body: bodyText ?? req.body,
        });
        let coded = false;
        if (forwarded.status === 429) {
          const refusal = (await forwarded
            .clone()
            .json()
            .catch(() => null)) as { code?: string } | null;
          coded = refusal?.code === "ingest_daily_write_budget";
        }
        workerLog.push({ key: `${req.method} ${url.pathname}`, coded });
        return forwarded;
      },
    });
  });

  afterEach(async () => {
    logSpy.mockRestore();
    if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
    else delete process.env.INGEST_TOKEN;
    server?.stop(true);
    server = undefined;
    await worker.dispose();
  });

  test("re-reads stored bytes without a source page, source-site request or raw upload, within the row budget", async () => {
    const stored = [await seedOld("A"), await seedOld("B"), await seedOld("C")];
    const order = stored.map((s) => s.sha256).sort();

    // Room for exactly one booklet's ceiling.
    const first = await reread(["--max-rows", String(BOOKLET_ROW_CEILING)]);
    expect(first).toMatchObject({ ingested: 1, skipped: 0, deferred: 2, failed: 0 });
    const afterFirst = await versions();
    expect(afterFirst[order[0]]).toBe(BOOKLET_PARSER_VERSION);
    expect(afterFirst[order[1]]).toBe("1.0.0");
    expect(afterFirst[order[2]]).toBe("1.0.0");
    const line = bookletLines()[0];
    expect(line).toMatchObject({ kind: "booklet", sha256: order[0], operation: "reread" });
    expect(line.rowsWritten as number).toBeGreaterThan(0);
    expect(first.rowsWritten).toBe(line.rowsWritten as number);
    expect(typeof line.elapsedSeconds).toBe("number");

    // The old parse had no sex on the first event; the stored bytes now give it back.
    const ev = await worker.db
      .prepare("SELECT sex FROM event WHERE meet_id = ? AND source_ordinal = 0")
      .bind(`${order[0]}:meet`)
      .first<{ sex: string | null }>();
    expect(ev?.sex).toBe("F");

    const second = await reread();
    expect(second).toMatchObject({ ingested: 2, skipped: 1, deferred: 0, failed: 0 });
    expect(Object.values(await versions()).every((v) => v === BOOKLET_PARSER_VERSION)).toBe(true);

    expect(sourceSiteHits).toBe(0);
    expect(rawPuts).toBe(0);
  });

  test("a second run changes nothing, sends no candidate write and reports zero counts", async () => {
    await seedOld("A");
    await seedOld("B");
    await reread();
    const snapshot = async () =>
      JSON.stringify(
        (await worker.db.prepare("SELECT * FROM source_file ORDER BY id").all()).results,
      );
    const stateBefore = await snapshot();
    const postsBefore = candidatePosts;
    logged.length = 0;

    const summary = await reread();
    expect(summary).toEqual({
      ingested: 0,
      skipped: 2,
      unsupported: 0,
      notPdf: 0,
      outOfSeason: 0,
      deferred: 0,
      failed: 0,
      candidatesInserted: 0,
      rowsWritten: 0,
      workerBudgetRefused: false,
      workerDeferredBooklets: 0,
    });
    expect(candidatePosts).toBe(postsBefore);
    expect(bookletLines()).toEqual([]);
    expect(await snapshot()).toBe(stateBefore);
  });

  test("corrupt stored bytes cannot update a version", async () => {
    const a = await seedOld("A");
    await worker.raw.put(`iss_booklet/${a.sha256}.pdf`, buildCourierPdf("not the stored booklet"));
    const errors: string[] = [];
    const errSpy = spyOn(console, "error").mockImplementation((msg?: unknown) => {
      errors.push(String(msg ?? ""));
    });
    try {
      const summary = await reread();
      // A failure before the POST writes nothing and costs no rows.
      expect(summary).toMatchObject({ ingested: 0, failed: 1, deferred: 0, rowsWritten: 0 });
    } finally {
      errSpy.mockRestore();
    }
    expect(errors.join("\n")).toContain("does not match its SHA-256");
    expect((await versions())[a.sha256]).toBe("1.0.0");
    expect(sourceSiteHits).toBe(0);
    expect(rawPuts).toBe(0);
    expect(candidatePosts).toBe(0);
  });

  test("a failure before the POST costs no rows; a lost answer costs the ceiling", async () => {
    const stored = [await seedOld("A"), await seedOld("B"), await seedOld("C")];
    const order = stored.map((s) => s.sha256).sort();
    await worker.raw.delete(`iss_booklet/${order[0]}.pdf`);
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      // The first file has no bytes: it fails before its POST. The other POSTs commit but every
      // answer is lost, so each counts the ceiling: room for two ceilings less one row leaves
      // the third file deferred.
      postHook = async (req, bodyText) => {
        const forwarded = await worker.fetch("/api/ingest", {
          method: "POST",
          headers: req.headers,
          body: bodyText,
        });
        await forwarded.arrayBuffer();
        return new Response("lost answer", { status: 503 });
      };
      const lost = await reread(["--max-rows", String(2 * BOOKLET_ROW_CEILING - 1)]);
      expect(lost).toMatchObject({
        ingested: 0,
        failed: 2,
        deferred: 1,
        rowsWritten: BOOKLET_ROW_CEILING,
      });
      expect(sourceSiteHits).toBe(0);
      const v = await versions();
      expect(v[order[0]]).toBe("1.0.0");
      expect(v[order[1]]).toBe(BOOKLET_PARSER_VERSION);
      expect(v[order[2]]).toBe("1.0.0");

      // The next run finds the committed file current and re-reads the deferred one.
      postHook = undefined;
      logged.length = 0;
      expect(await reread()).toMatchObject({ ingested: 1, skipped: 1, failed: 1, deferred: 0 });
    } finally {
      errSpy.mockRestore();
    }
    expect(rawPuts).toBe(0);
  });

  test("a skipped answer for an outdated file leaves its row cost unknown, not zero", async () => {
    const a = await seedOld("A");
    const noCandidates = await worker.db.prepare("SELECT 1 FROM merge_candidate").all();
    expect(noCandidates.results).toHaveLength(0);
    let bookletPosts = 0;
    postHook = async (req, bodyText) => {
      bookletPosts++;
      if (bookletPosts > 1) return null;
      // The first POST commits at the Worker, but its answer is replaced by a retryable 503;
      // the retry then finds the file already current and is skipped.
      const committed = await worker.fetch("/api/ingest", {
        method: "POST",
        headers: req.headers,
        body: bodyText,
      });
      expect(committed.status).toBe(201);
      await committed.arrayBuffer();
      return new Response("lost answer", { status: 503 });
    };
    const summary = await reread();
    expect(bookletPosts).toBe(2);
    expect(summary).toMatchObject({
      ingested: 0,
      skipped: 1,
      failed: 0,
      deferred: 0,
      candidatesInserted: 1,
      rowsWritten: BOOKLET_ROW_CEILING,
    });
    // The French pass sends the one-event pair (the Worker refuses it), then the old step inserts it.
    expect(candidatePosts).toBe(2);
    expect(bookletLines()).toEqual([
      expect.objectContaining({
        sha256: a.sha256,
        operation: "skipped",
        rowsWritten: null,
      }),
    ]);
    expect((await versions())[a.sha256]).toBe(BOOKLET_PARSER_VERSION);
    const stored = await worker.db.prepare("SELECT status FROM merge_candidate").all();
    expect(stored.results).toHaveLength(1);
    const state = await worker.fetch("/api/ingest/state", {
      headers: { authorization: "Bearer test-token" },
    });
    const observations = ((await state.json()) as IngestStateResponse).observations;
    expect(observations.filter((o) => o.sex === "F")).toHaveLength(4);

    // The next invocation finds everything current: no write, no candidate request.
    const snapshot = async () =>
      JSON.stringify([
        (await worker.db.prepare("SELECT * FROM source_file ORDER BY id").all()).results,
        (await worker.db.prepare("SELECT * FROM merge_candidate ORDER BY id").all()).results,
      ]);
    const before = await snapshot();
    logged.length = 0;
    expect(await reread()).toEqual({
      ingested: 0,
      skipped: 1,
      unsupported: 0,
      notPdf: 0,
      outOfSeason: 0,
      deferred: 0,
      failed: 0,
      candidatesInserted: 0,
      rowsWritten: 0,
      workerBudgetRefused: false,
      workerDeferredBooklets: 0,
    });
    expect(candidatePosts).toBe(2); // unchanged: this run sent nothing
    expect(bookletLines()).toEqual([]);
    expect(await snapshot()).toBe(before);
  });

  describe("season calendar", () => {
    // The real markup: a title in <p><strong>, its details in <li><p> items under an <h2>.
    const provincial = `<h2><strong>Compétitions provinciales (par ordre chronologique)</strong></h2>
      <p><strong>Championnat provincial Test 1</strong></p>
      <ul><li><p><strong>Dates: </strong>4 au 6 décembre 2026</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Piscine Test</p></li>
      <li><p><strong>Code Sportity :</strong> 2026TEST</p></li>
      <li><p><a href="/files/formulaire.xlsx">Formulaire d’inscription</a></p></li></ul>
      <p><a href="/results/booklet.pdf">Résultats</a></p>`;

    async function serveSite(calendarBody: string): Promise<Stored> {
      const text = baseFixture.replaceAll(
        "Rencontre Test 2026",
        "Rencontre Test 2026 - Calendrier",
      );
      const bytes = buildCourierPdf(text);
      sitePages.set(
        "/competitions-resultats",
        `<a href="/saison-20262027-copie">SAISON 2026-2027</a>`,
      );
      sitePages.set(
        "/saison-20262027-copie",
        `<html><body><div><h1>SAISON 2026-2027</h1><p data-rte-preserve-empty="true"></p>${calendarBody}</div></body></html>`,
      );
      sitePages.set("/results/booklet.pdf", bytes);
      return { sha256: sha256Of(bytes), bytes, text };
    }

    function ingest(extra: string[] = []) {
      if (!server) throw new Error("no server");
      const base = `http://127.0.0.1:${server.port}`;
      return runIngest(
        [
          "--local",
          "--api-url",
          base,
          "--season-index",
          `${base}/competitions-resultats`,
          ...extra,
        ],
        { http: { retryDelaysMs: [1, 1] } },
      );
    }

    const calendarLines = () =>
      logged
        .filter((line) => line.includes('"kind":"calendar"'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    async function storedEntries() {
      return (
        await worker.db
          .prepare(
            "SELECT position, section, title, start_date, end_date, sportity_code FROM calendar_entry ORDER BY position",
          )
          .all()
      ).results;
    }

    test("runIngest sends the season calendar, then reports it unchanged", async () => {
      await serveSite(provincial);
      const first = await ingest();
      expect(first).toMatchObject({ ingested: 1, failed: 0 });
      const [line] = calendarLines();
      expect(line).toMatchObject({
        kind: "calendar",
        season: "2026-2027",
        entries: 1,
        status: "replaced",
      });
      expect(line.rowsWritten as number).toBeGreaterThan(0);
      expect(first.rowsWritten).toBeGreaterThanOrEqual(line.rowsWritten as number);
      expect(await storedEntries()).toEqual([
        {
          position: 0,
          section: "provincial",
          title: "Championnat provincial Test 1",
          start_date: "2026-12-04",
          end_date: "2026-12-06",
          sportity_code: "2026TEST",
        },
      ]);

      logged.length = 0;
      const second = await ingest();
      expect(second).toMatchObject({ ingested: 0, skipped: 1, failed: 0 });
      expect(calendarLines()).toMatchObject([{ status: "unchanged", rowsWritten: 0 }]);
    });

    test("a season page with no entries counts one failure and stores no calendar", async () => {
      await serveSite(
        `<h2><strong>Compétitions provinciales</strong></h2><p><a href="/results/booklet.pdf">Résultats</a></p>`,
      );
      const summary = await ingest();
      expect(summary).toMatchObject({ ingested: 1, failed: 1 });
      expect(calendarLines()).toEqual([
        { kind: "calendar", season: "2026-2027", status: "failed" },
      ]);
      expect(await storedEntries()).toEqual([]);
      expect(
        (
          await worker.db
            .prepare("SELECT COUNT(*) AS n FROM calendar_season")
            .first<{ n: number }>()
        )?.n,
      ).toBe(0);
    });

    test("--max-rows 0 defers the calendar", async () => {
      await serveSite(provincial);
      const summary = await ingest(["--max-rows", "0"]);
      expect(summary).toMatchObject({ ingested: 0, deferred: 1, failed: 0 });
      expect(calendarLines()).toEqual([
        { kind: "calendar", season: "2026-2027", status: "deferred" },
      ]);
      expect(await storedEntries()).toEqual([]);
    });

    test("a full Worker day defers the rest of every pass after one coded refusal", async () => {
      const base = () => `http://127.0.0.1:${server?.port}`;
      const today = () => new Date().toISOString().slice(0, 10);
      const fullDay = () =>
        worker.db
          .prepare(
            "INSERT INTO ingest_write_budget (utc_date, rows_written) VALUES (?1, 1000000) " +
              "ON CONFLICT(utc_date) DO UPDATE SET rows_written = 1000000",
          )
          .bind(today())
          .run();
      const fresh = async () => {
        await worker.dispose();
        worker = await createTestWorker({ ingestToken: "test-token" });
        logged.length = 0;
        workerLog.length = 0;
        sitePages.clear();
      };
      const withAuth = { authorization: "Bearer test-token", "content-type": "application/json" };
      const bookletFiles = ["Un", "Deux"].map((name) => {
        const text = baseFixture.replaceAll("Rencontre Test 2026", `Rencontre Test 2026 - ${name}`);
        return { text, bytes: buildCourierPdf(text), sha256: "" };
      });
      for (const file of bookletFiles) file.sha256 = sha256Of(file.bytes);
      const servePages = () => {
        sitePages.set(
          "/competitions-resultats",
          `<a href="/saison-20262027-copie">SAISON 2026-2027</a>`,
        );
        sitePages.set(
          "/saison-20262027-copie",
          `<html><body><div><h1>SAISON 2026-2027</h1><p data-rte-preserve-empty="true"></p>${provincial}` +
            `<p><a href="/results/booklet2.pdf">Résultats 2</a></p></div></body></html>`,
        );
        sitePages.set("/results/booklet.pdf", bookletFiles[0].bytes);
        sitePages.set("/results/booklet2.pdf", bookletFiles[1].bytes);
      };
      const storeCalendarLikeTheCli = async () => {
        const pageUrl = `${base()}/saison-20262027-copie`;
        const html = sitePages.get("/saison-20262027-copie") as string;
        const entries = await parseSeasonCalendar(html, pageUrl, true);
        const res = await worker.fetch("/api/ingest/calendar", {
          method: "PUT",
          headers: withAuth,
          body: JSON.stringify({ season: "2026-2027", sourceUrl: pageUrl, entries }),
        });
        expect(res.status).toBe(200);
      };
      const storeBooklet = async (file: (typeof bookletFiles)[number]) => {
        await worker.raw.put(`iss_booklet/${file.sha256}.pdf`, file.bytes);
        const res = await worker.fetch("/api/ingest", {
          method: "POST",
          headers: withAuth,
          body: JSON.stringify({
            source: {
              url: "https://diving.ca/stored.pdf",
              sha256: file.sha256,
              fetchedAt: "2026-03-02T16:00:00Z",
              parserVersion: BOOKLET_PARSER_VERSION,
            },
            booklet: parseIssBooklet(file.text),
          }),
        });
        expect(res.status).toBe(201);
      };
      const guarded = (key: string) =>
        key === "POST /api/ingest" ||
        key === "PUT /api/ingest/calendar" ||
        key === "POST /api/ingest/candidates" ||
        key.startsWith("PUT /api/ingest/raw/") ||
        key.startsWith("GET /api/ingest/raw/");
      const kindLines = (kind: string) =>
        logged
          .filter((line) => line.includes(`"kind":"${kind}"`))
          .map((line) => JSON.parse(line) as Record<string, unknown>);
      const observe = (summary: IngestRunSummary) => {
        const first = workerLog.findIndex((entry) => entry.coded);
        const refused = workerLog.filter((entry) => entry.coded).length;
        const after = workerLog.slice(first + 1).filter((entry) => guarded(entry.key)).length;
        expect(refused).toBe(1);
        expect(after).toBe(0);
        expect(summary).toMatchObject({ failed: 0, rowsWritten: 0, workerBudgetRefused: true });
        const candidates = kindLines("candidates");
        expect(candidates).toEqual([
          { kind: "candidates", status: "deferred", inserted: 0, rowsWritten: 0 },
        ]);
        return { refused, after, summary };
      };
      const results: Array<{ refused: number; after: number; summary: IngestRunSummary }> = [];

      // (a) re-read pass: the first POST is refused, the second file is never downloaded.
      await fresh();
      const oldOnes = [await seedOld("A"), await seedOld("B")];
      await fullDay();
      workerLog.length = 0;
      const runA = await reread();
      results.push(observe(runA));
      expect(runA).toMatchObject({ deferred: 2, workerDeferredBooklets: 2, ingested: 0 });
      expect(Object.values(await versions())).toEqual(["1.0.0", "1.0.0"]);
      expect(
        workerLog.filter((entry) => entry.key.startsWith("GET /api/ingest/raw/")),
      ).toHaveLength(1);
      expect(oldOnes).toHaveLength(2);

      // (b) new pass: the calendar is refused, both booklets are deferred before any upload.
      await fresh();
      servePages();
      await fullDay();
      const runB = await ingest();
      results.push(observe(runB));
      expect(runB).toMatchObject({ deferred: 2, workerDeferredBooklets: 2, ingested: 0 });
      const calendarB = kindLines("calendar");
      expect(calendarB).toEqual([{ kind: "calendar", season: "2026-2027", status: "deferred" }]);
      expect(await storedEntries()).toEqual([]);
      expect(workerLog.some((entry) => entry.key.startsWith("PUT /api/ingest/raw/"))).toBe(false);
      expect(await versions()).toEqual({});

      // (c) new pass, calendar already stored: the first booklet POST is refused after its raw upload.
      await fresh();
      servePages();
      await storeCalendarLikeTheCli();
      await fullDay();
      workerLog.length = 0;
      const runC = await ingest();
      results.push(observe(runC));
      expect(runC).toMatchObject({ deferred: 2, workerDeferredBooklets: 2, ingested: 0 });
      expect(kindLines("calendar")).toMatchObject([{ status: "unchanged", rowsWritten: 0 }]);
      expect(
        workerLog.filter((entry) => entry.key.startsWith("PUT /api/ingest/raw/")),
      ).toHaveLength(1);
      expect(await versions()).toEqual({});

      // (d) new pass, everything known: the candidate POST is the one refusal.
      await fresh();
      servePages();
      await storeCalendarLikeTheCli();
      for (const file of bookletFiles) await storeBooklet(file);
      await fullDay();
      workerLog.length = 0;
      const runD = await ingest();
      results.push(observe(runD));
      expect(runD).toMatchObject({ skipped: 2, deferred: 0, workerDeferredBooklets: 0 });
      expect(kindLines("calendar")).toMatchObject([{ status: "unchanged", rowsWritten: 0 }]);
      expect(candidatePosts).toBeGreaterThan(0);
      expect(
        (
          await worker.db
            .prepare("SELECT count(*) AS c FROM merge_candidate")
            .first<{ c: number }>()
        )?.c,
      ).toBe(0);

      logSpy.mockRestore();
      console.log(
        `CHECK A6 refused=${results.map((r) => r.refused).join(",")} ` +
          `after-refusal-requests=${results.map((r) => r.after).join(",")} ` +
          `booklet-deferrals=${results.map((r) => r.summary.workerDeferredBooklets).join(",")} ` +
          `calendar=${String(calendarB[0]?.status)} candidates=deferred ` +
          `failed=${results.map((r) => r.summary.failed).join(",")} ` +
          `rows=${results.map((r) => r.summary.rowsWritten).join(",")}`,
      );
    }, 60_000);

    test("real CLI summaries produce the nightly daily-limit report", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await seedOld("A");
      await seedOld("B");
      await worker.db
        .prepare(
          "INSERT INTO ingest_write_budget (utc_date, rows_written) VALUES (?1, 1000000) " +
            "ON CONFLICT(utc_date) DO UPDATE SET rows_written = 1000000",
        )
        .bind(today)
        .run();
      workerLog.length = 0;
      const refused = await reread();
      expect(refused).toMatchObject({
        deferred: 2,
        failed: 0,
        workerBudgetRefused: true,
        workerDeferredBooklets: 2,
      });

      await worker.db
        .prepare("UPDATE ingest_write_budget SET rows_written = 0 WHERE utc_date = ?1")
        .bind(today)
        .run();
      workerLog.length = 0;
      const allowance = await reread(["--max-rows", "0"]);
      expect(allowance).toMatchObject({
        deferred: 2,
        failed: 0,
        workerBudgetRefused: false,
        workerDeferredBooklets: 0,
      });
      expect(workerLog.filter((entry) => entry.coded)).toHaveLength(0);

      // Parse the printed final summaries exactly as the nightly does.
      const refusedSummary = parseIngestStdout(JSON.stringify(refused)).summary;
      const allowanceSummary = parseIngestStdout(JSON.stringify(allowance)).summary;
      if (!refusedSummary || !allowanceSummary) throw new Error("summary did not parse");

      const phrase = "Worker daily write limit reached; 2 booklets deferred";
      const mixed = formatReportOutcomeAndSummary({
        summary: allowanceSummary,
        booklets: [],
        reread: refusedSummary,
      });
      expect(mixed.summaryText.split(phrase)).toHaveLength(2);
      expect(mixed.outcome).toBe("update");

      const localOnly = formatReportOutcomeAndSummary({
        summary: allowanceSummary,
        booklets: [],
        reread: allowanceSummary,
      });
      expect(localOnly.summaryText).not.toContain("Worker daily write limit");

      logSpy.mockRestore();
      // Healthchecks ping rule (scripts/nightly.ts:1595-1620): success when summaries parsed and
      // failed === 0; the actual ping is asserted in test/nightly.test.ts.
      console.log(
        `CHECK A11 phrase=${mixed.summaryText.includes(phrase) ? phrase : "missing"} ` +
          `outcome=${mixed.outcome} ` +
          `healthchecks=${refusedSummary.failed === 0 && allowanceSummary.failed === 0 ? "success" : "fail"} ` +
          `local-only-phrase=${localOnly.summaryText.includes("Worker daily write limit") ? "present" : "absent"}`,
      );
    }, 60_000);
  });

  describe("past seasons", () => {
    function booklet(name: string, start: string, end: string) {
      const text = baseFixture
        .replaceAll("Rencontre Test 2026", `Rencontre Test 2026 - ${name}`)
        .replace("2026-03-01", start)
        .replace("2026-03-02", end);
      const bytes = buildCourierPdf(text);
      return { sha256: sha256Of(bytes), bytes, text };
    }

    function ingest(pages: string[], extra: string[] = []) {
      if (!server) throw new Error("no server");
      const base = `http://127.0.0.1:${server.port}`;
      return runIngest(
        [
          "--local",
          "--api-url",
          base,
          ...pages.flatMap((p) => ["--source-page", `${base}${p}`]),
          ...extra,
        ],
        { http: { retryDelaysMs: [1, 1] } },
      );
    }

    test("new booklets are tried newest season first within the row budget", async () => {
      const provincial = booklet("Provincial", "2023-09-02", "2023-09-03");
      const coupe = booklet("Coupe", "2026-03-01", "2026-03-02");
      sitePages.set("/files/provincial-2023.pdf", provincial.bytes);
      sitePages.set("/files/coupe-2026.pdf", coupe.bytes);
      sitePages.set("/archive-old", `<a href="/files/provincial-2023.pdf">Provincial 2023</a>`);
      sitePages.set("/archive-new", `<a href="/files/coupe-2026.pdf">Coupe 2026</a>`);

      const first = await ingest(
        ["/archive-old", "/archive-new"],
        ["--max-rows", String(BOOKLET_ROW_CEILING)],
      );
      expect(first).toMatchObject({ ingested: 1, deferred: 1, failed: 0 });
      expect(Object.keys(await versions())).toEqual([coupe.sha256]);

      const second = await ingest(["/archive-old", "/archive-new"]);
      expect(second).toMatchObject({ ingested: 1, skipped: 1, deferred: 0, failed: 0 });
      expect(Object.keys(await versions()).sort()).toEqual(
        [coupe.sha256, provincial.sha256].sort(),
      );
    });

    test("an archive season booklet never goes ahead of the current season's under a budget that fits one", async () => {
      const courant = booklet("Courant", "2026-03-01", "2026-03-02");
      const ancien = booklet("Ancien", "2010-11-20", "2010-11-21");
      sitePages.set(
        "/competitions-resultats",
        `<a href="/saison-20262027-copie">SAISON 2026-2027</a>`,
      );
      sitePages.set(
        "/saison-20262027-copie",
        `<html><body><div><h1>SAISON 2026-2027</h1><p data-rte-preserve-empty="true"></p><h2><strong>Compétitions provinciales (par ordre chronologique)</strong></h2>
      <p><strong>Championnat provincial Test 1</strong></p>
      <ul><li><p><strong>Dates: </strong>4 au 6 décembre 2026</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Piscine Test</p></li>
      <li><p><strong>Code Sportity :</strong> 2026TEST</p></li></ul>
      <p><a href="/s/courant-2026.pdf">Résultats</a></p></div></body></html>`,
      );
      sitePages.set("/saison-20102011", `<a href="/s/ancien-2010.pdf">Résultats</a>`);
      sitePages.set("/s/courant-2026.pdf", courant.bytes);
      sitePages.set("/s/ancien-2010.pdf", ancien.bytes);
      const index = ["--season-index", `http://127.0.0.1:${server?.port}/competitions-resultats`];
      const errSpy = spyOn(console, "error").mockImplementation(() => {});
      try {
        const first = await ingest([], [...index, "--max-rows", String(CALENDAR_ROW_CEILING)]);
        expect(first).toMatchObject({ ingested: 0, deferred: 2, failed: 0 });

        const second = await ingest([], [...index, "--max-rows", String(BOOKLET_ROW_CEILING)]);
        expect(second).toMatchObject({ ingested: 1, deferred: 1, failed: 0, outOfSeason: 0 });
        expect(Object.keys(await versions())).toEqual([courant.sha256]);

        const third = await ingest([], index);
        expect(third).toMatchObject({
          ingested: 1,
          skipped: 1,
          deferred: 0,
          failed: 0,
          outOfSeason: 0,
        });
        expect(Object.keys(await versions()).sort()).toEqual(
          [courant.sha256, ancien.sha256].sort(),
        );
      } finally {
        errSpy.mockRestore();
      }
    });

    test("an Ontario meet from before September 2010 found on a source page is stored, not published", async () => {
      const ontario = (name: string, start: string, end: string) =>
        buildCourierPdf(booklet(name, start, end).text.replaceAll("Piscine Test", "Toronto, ON"));
      sitePages.set("/s/ontario-2009.pdf", ontario("Ancien", "2009-03-01", "2009-03-02"));
      sitePages.set("/s/ontario-2012.pdf", ontario("Recent", "2012-03-01", "2012-03-02"));
      sitePages.set(
        "/source-page",
        `<a href="/s/ontario-2009.pdf">2009</a><a href="/s/ontario-2012.pdf">2012</a>`,
      );
      expect(await ingest(["/source-page"])).toMatchObject({ ingested: 2, outOfSeason: 0 });

      const reply = await publishReadyMeets({
        DB: worker.db,
        RAW: worker.raw,
        PROVINCES_PUBLIC: "ON",
      } as unknown as Pick<Bindings, "DB" | "RAW" | "PROVINCES_PUBLIC">);
      // The 2012 meet is in the step's scope; the 2009 one is not, whatever its checks say.
      expect(reply.outOfScopeReasons).toEqual({ "starts before 2010-09-01": 1 });
      expect(reply.published + reply.held).toBe(1);
      const { results } = await worker.db
        .prepare(
          "SELECT province, published FROM meet WHERE start_date = '2009-03-01' ORDER BY start_date",
        )
        .all();
      expect(results).toEqual([{ province: "ON", published: 0 }]);
    });

    test("booklets dated before 1 September 1996 are read but never stored", async () => {
      const printemps = booklet("Printemps", "1996-08-15", "1996-08-16");
      const rentree = booklet("Rentree", "1996-09-01", "1996-09-02");
      const automne = booklet("Automne", "1996-09-02", "1996-09-03");
      const sansDate = booklet("Sans date", "", "");
      expect(parseIssBooklet(printemps.text).meet.startDate).toBe("1996-08-15");
      expect(parseIssBooklet(sansDate.text).meet.startDate).toBeNull();
      sitePages.set("/s/hors-saison.pdf", printemps.bytes);
      sitePages.set("/s/premier-jour.pdf", rentree.bytes);
      sitePages.set("/s/en-saison.pdf", automne.bytes);
      sitePages.set("/s/sans-date.pdf", sansDate.bytes);
      sitePages.set(
        "/source-page",
        ["/s/hors-saison.pdf", "/s/premier-jour.pdf", "/s/en-saison.pdf", "/s/sans-date.pdf"]
          .map((href) => `<a href="${href}">Livret</a>`)
          .join(""),
      );

      const first = await ingest(["/source-page"]);
      expect(first).toMatchObject({
        ingested: 3,
        outOfSeason: 1,
        unsupported: 0,
        deferred: 0,
        failed: 0,
      });
      expect(rawPuts).toBe(3);
      expect(Object.keys(await versions()).sort()).toEqual(
        [rentree.sha256, automne.sha256, sansDate.sha256].sort(),
      );

      const second = await ingest(["/source-page"]);
      expect(second).toMatchObject({ ingested: 0, skipped: 3, outOfSeason: 1, failed: 0 });
      expect(rawPuts).toBe(3);
    });
  });

  test("validates --max-rows for both passes", () => {
    const env = { INGEST_TOKEN: "tok" };
    const local = ["--local", "--api-url", "http://127.0.0.1:8787"];
    const parsed = parseCliArgs([...local, "--reread"], env);
    expect(parsed).toMatchObject({
      reread: true,
      maxRows: DAILY_INGEST_ROW_BUDGET,
      sourcePages: [],
    });
    expect(DAILY_INGEST_ROW_BUDGET).toBe(1_000_000);
    expect(parseCliArgs([...local, "--reread", "--max-rows", "26000"], env).maxRows).toBe(26000);
    expect(parseCliArgs([...local, "--reread", "--max-rows", "0"], env).maxRows).toBe(0);
    const pages = ["--source-page", "http://127.0.0.1:8793/season"];
    expect(parseCliArgs([...local, ...pages, "--max-rows", "500"], env).maxRows).toBe(500);
    for (const bad of ["-1", "1.5", "abc", "", "01", "9007199254740993"]) {
      expect(() => parseCliArgs([...local, "--reread", "--max-rows", bad], env)).toThrow(
        "--max-rows must be a non-negative integer",
      );
    }
    expect(() => parseCliArgs([...local, "--reread", "--max-rows"], env)).toThrow(
      "--max-rows requires a value",
    );
    // Local rereads stay on loopback, and an explicit source page is still checked.
    expect(() =>
      parseCliArgs(["--local", "--reread", "--api-url", "https://remote.example.com"], env),
    ).toThrow("Refusing non-loopback API URL");
    expect(() =>
      parseCliArgs([...local, "--reread", "--source-page", "https://remote.example.com"], env),
    ).toThrow("Refusing non-loopback source page");
    // Ordinary local ingest still needs a source page.
    expect(() => parseCliArgs(local, env)).toThrow("--local mode requires at least one");
  });

  describe("Access service token in production mode", () => {
    const API_HOST = "diveten-api.invalid";
    const SITE_HOST = "www.plongeon.qc.ca";

    interface SeenRequest {
      host: string;
      key: string;
      headerNames: string[];
      idHash: string;
      secretHash: string;
      authorization: boolean;
    }

    /**
     * An injected fetch: requests to `API_HOST` go to the test Worker, `SITE_HOST` pages come from
     * `sitePages`. Each request is recorded with its header names and hash prefixes only.
     */
    function stubFetch(seen: SeenRequest[]): HttpRetryOptions["fetch"] {
      return async (input, init) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        const headerNames = [...req.headers.keys()].map((name) => name.toLowerCase());
        seen.push({
          host: url.hostname,
          key: `${req.method} ${url.pathname}`,
          headerNames,
          idHash: accessHash(req.headers.get("cf-access-client-id")),
          secretHash: accessHash(req.headers.get("cf-access-client-secret")),
          authorization: req.headers.has("authorization"),
        });
        if (url.hostname === API_HOST) {
          return worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: req.headers,
            body: req.method === "GET" ? undefined : await req.arrayBuffer(),
          });
        }
        const page = url.hostname === SITE_HOST ? sitePages.get(url.pathname) : undefined;
        if (page === undefined) return new Response("Not Found", { status: 404 });
        return new Response(page, {
          headers: {
            "content-type": url.pathname.endsWith(".pdf") ? "application/pdf" : "text/html",
          },
        });
      };
    }

    function describeSeen(seen: SeenRequest[]): string {
      return seen
        .map(
          (r) =>
            `${r.host}:${r.key.replace(/\/raw\/[0-9a-f]{64}$/, "/raw/<sha>")}[${r.headerNames
              .filter((name) => name.startsWith("cf-access-client-") || name === "authorization")
              .join("+")}]`,
        )
        .join(" ");
    }

    test("an archived copy the Internet Archive does not serve waits for the next run; another host's fails", async () => {
      const linked = buildCourierPdf(
        baseFixture.replaceAll("Rencontre Test 2026", "Rencontre Test 2026 - Archive"),
      );
      sitePages.set(
        "/competitions-resultats",
        `<a href="/saison-20262027-copie">SAISON 2026-2027</a>`,
      );
      sitePages.set(
        "/saison-20262027-copie",
        `<html><body><h1>SAISON 2026-2027</h1><h2><strong>Compétitions provinciales (par ordre chronologique)</strong></h2>
      <p><strong>Championnat provincial Test 1</strong></p>
      <ul><li><p><strong>Dates: </strong>4 au 6 décembre 2026</p></li></ul>
      <p><a href="/s/archive-2026.pdf">Résultats</a></p></body></html>`,
      );
      sitePages.set("/s/archive-2026.pdf", linked);
      const unserved = new Set(
        ["web.archive.org", "www.bcdiving.ca"].map(
          (host) => LISTED_BOOKLETS.find((url) => new URL(url).hostname === host) as string,
        ),
      );
      const site = stubFetch([]) as NonNullable<HttpRetryOptions["fetch"]>;
      const fetch: HttpRetryOptions["fetch"] = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (unserved.has(url)) return new Response("busy", { status: 503 });
        if (new URL(url).hostname === "diving.ca") return new Response("<html></html>");
        return site(input, init);
      };
      // Every other listed booklet and the archive season pages answer 404 here.
      const errSpy = spyOn(console, "error").mockImplementation(() => {});
      const summary = await withAccessEnv({}, () =>
        runIngest(["--api-url", `https://${API_HOST}`], {
          http: { retryDelaysMs: [1, 1], fetch },
          dpcMeets: [],
        }),
      ).finally(() => errSpy.mockRestore());
      expect(summary).toMatchObject({ ingested: 1, deferred: 1, failed: 1 });
    });

    test("no archived copy is asked for once its time is used up, and no listed booklet without rows", async () => {
      const linked = buildCourierPdf(
        baseFixture.replaceAll("Rencontre Test 2026", "Rencontre Test 2026 - Limits"),
      );
      sitePages.set(
        "/competitions-resultats",
        `<a href="/saison-20262027-copie">SAISON 2026-2027</a>`,
      );
      sitePages.set(
        "/saison-20262027-copie",
        `<html><body><h1>SAISON 2026-2027</h1><h2><strong>Compétitions provinciales (par ordre chronologique)</strong></h2>
      <p><strong>Championnat provincial Test 1</strong></p>
      <ul><li><p><strong>Dates: </strong>4 au 6 décembre 2026</p></li></ul>
      <p><a href="/s/limits-2026.pdf">Résultats</a></p></body></html>`,
      );
      sitePages.set("/s/limits-2026.pdf", linked);
      const listed = new Set(LISTED_BOOKLETS);
      const archived = LISTED_BOOKLETS.filter((url) => new URL(url).hostname === "web.archive.org");
      const site = stubFetch([]) as NonNullable<HttpRetryOptions["fetch"]>;
      let asked: string[] = [];
      const fetch: HttpRetryOptions["fetch"] = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (listed.has(url)) asked.push(url);
        if (new URL(url).hostname === "diving.ca") return new Response("<html></html>");
        return site(input, init);
      };
      const run = (args: string[], archiveTimeLimitMs?: number, dpcMeets: DpcMeet[] = []) =>
        withAccessEnv({}, () =>
          runIngest(["--api-url", `https://${API_HOST}`, ...args], {
            http: { retryDelaysMs: [1, 1], fetch },
            archiveTimeLimitMs,
            dpcMeets,
          }),
        );
      const errSpy = spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await run([], 0)).toMatchObject({
          ingested: 1,
          deferred: archived.length,
          failed: 0,
        });
        expect(asked.some((url) => archived.includes(url))).toBe(false);
        expect(asked.length).toBeGreaterThan(0);

        asked = [];
        const noRows = await run(["--max-rows", "0"]);
        expect(noRows).toMatchObject({ skipped: 1, deferred: LISTED_BOOKLETS.length, failed: 0 });
        expect(asked).toEqual([]);

        // Past the pass's time the source pages and Ontario's listed booklets are still read; no
        // other listed booklet is.
        const backlog = LISTED_BOOKLETS.length - ONTARIO_BOOKLETS.length;
        const late = await run(["--max-seconds", "0"]);
        expect(late).toMatchObject({ skipped: 1, deferred: backlog, failed: 0 });
        expect(asked).toEqual([...ONTARIO_BOOKLETS]);

        // Rows a waiting database meet needs stay free of the other provinces' booklets, not of
        // Ontario's: with room for one booklet and half a meet, only Ontario's are asked for.
        asked = [];
        const kept = await run(
          ["--max-rows", String(BOOKLET_ROW_CEILING + DPC_MEET_ROWS / 2)],
          undefined,
          [[700, 9001, "2024-03-01"]],
        );
        expect(kept).toMatchObject({ skipped: 1, deferred: backlog });
        expect(asked).toEqual([...ONTARIO_BOOKLETS]);
      } finally {
        errSpy.mockRestore();
      }
    });

    test("Access service token: both variables set, every production API request carries both headers next to authorization", async () => {
      const stored = await seedOld("A");
      const rereadSeen: SeenRequest[] = [];
      const rereadSummary = await withAccessEnv({ id: ACCESS_ID, secret: ACCESS_SECRET }, () =>
        runIngest(["--reread", "--api-url", `https://${API_HOST}`], {
          http: { retryDelaysMs: [1, 1], fetch: stubFetch(rereadSeen) },
        }),
      );
      expect(rereadSummary).toMatchObject({ ingested: 1, failed: 0 });
      expect(rereadSeen.map((r) => r.key)).toEqual([
        "GET /api/ingest/state",
        `GET /api/ingest/raw/${stored.sha256}`,
        "POST /api/ingest",
        "GET /api/ingest/state",
        "POST /api/ingest/candidates", // the French-name pass's near candidates
        "POST /api/ingest/matched",
        "POST /api/ingest/candidates",
      ]);

      // A new-booklet pass: the source-site requests, the raw PUT and the calendar PUT.
      const fresh = buildCourierPdf(
        baseFixture.replaceAll("Rencontre Test 2026", "Rencontre Test 2026 - Access"),
      );
      sitePages.set(
        "/competitions-resultats",
        `<a href="/saison-20262027-copie">SAISON 2026-2027</a>`,
      );
      sitePages.set(
        "/saison-20262027-copie",
        `<html><body><div><h1>SAISON 2026-2027</h1><h2><strong>Compétitions provinciales (par ordre chronologique)</strong></h2>
      <p><strong>Championnat provincial Test 1</strong></p>
      <ul><li><p><strong>Dates: </strong>4 au 6 décembre 2026</p></li></ul>
      <ul><li><p><strong>Lieu : </strong>Piscine Test</p></li></ul>
      <p><a href="/s/access-2026.pdf">Résultats</a></p></div></body></html>`,
      );
      sitePages.set("/s/access-2026.pdf", fresh);
      const newSeen: SeenRequest[] = [];
      const index = `https://${SITE_HOST}/competitions-resultats`;
      // The production index also lists the archive season pages, which this stub answers 404.
      const errSpy = spyOn(console, "error").mockImplementation(() => {});
      const newSummary = await withAccessEnv({ id: ACCESS_ID, secret: ACCESS_SECRET }, () =>
        runIngest(
          ["--api-url", `https://${API_HOST}`, "--season-index", index, "--source-page", index],
          { http: { retryDelaysMs: [1, 1], fetch: stubFetch(newSeen) } },
        ),
      ).finally(() => errSpy.mockRestore());
      expect(newSummary).toMatchObject({ ingested: 1, failed: 0 });
      const newApiKeys = newSeen.filter((r) => r.host === API_HOST).map((r) => r.key);
      expect(newApiKeys).toEqual(
        expect.arrayContaining([
          "PUT /api/ingest/calendar",
          `PUT /api/ingest/raw/${sha256Of(fresh)}`,
          "POST /api/ingest",
        ]),
      );

      const all = [...rereadSeen, ...newSeen];
      const api = all.filter((r) => r.host === API_HOST);
      const other = all.filter((r) => r.host !== API_HOST);
      expect(other.length).toBeGreaterThan(0);
      for (const r of api) {
        expect(r.idHash, r.key).toBe(accessHash(ACCESS_ID));
        expect(r.secretHash, r.key).toBe(accessHash(ACCESS_SECRET));
        expect(r.authorization, r.key).toBe(true);
      }
      for (const r of other) {
        expect(
          r.headerNames.filter((name) => name.startsWith("cf-access-client-")),
          r.key,
        ).toEqual([]);
      }
      const apiKinds = new Set(api.map((r) => r.key.replace(/\/raw\/[0-9a-f]{64}$/, "/raw/<sha>")));
      process.stdout.write(
        `CHECK A1 ingest production api requests=${api.length} kinds=${[...apiKinds].sort().join(",")} CF-Access-Client-Id sha256[:12]=${[...new Set(api.map((r) => r.idHash))].join(",")} CF-Access-Client-Secret sha256[:12]=${[...new Set(api.map((r) => r.secretHash))].join(",")} authorization=${api.every((r) => r.authorization) ? "present" : "missing"}\n`,
      );
      process.stdout.write(
        `CHECK A1 ingest production other-host requests=${other.length} hosts=${[...new Set(other.map((r) => r.host))].join(",")} cfAccessHeaders=${other.filter((r) => r.headerNames.some((name) => name.startsWith("cf-access-client-"))).length}\n`,
      );
      process.stdout.write(`CHECK A1 ingest production seen ${describeSeen(all)}\n`);
    });

    test("Access service token: neither variable set, the production run sends no service-token header and completes", async () => {
      await seedOld("B");
      const seen: SeenRequest[] = [];
      const summary = await withAccessEnv({}, () =>
        runIngest(["--reread", "--api-url", `https://${API_HOST}`], {
          http: { retryDelaysMs: [1, 1], fetch: stubFetch(seen) },
        }),
      );
      expect(summary).toMatchObject({ ingested: 1, failed: 0 });
      expect(seen.length).toBe(7);
      for (const r of seen) {
        expect(
          r.headerNames.filter((name) => name.startsWith("cf-access-client-")),
          r.key,
        ).toEqual([]);
        expect(r.authorization, r.key).toBe(true);
      }
      process.stdout.write(
        `CHECK A2 ingest production neither requests=${seen.length} cfAccessHeaders=${seen.filter((r) => r.headerNames.some((name) => name.startsWith("cf-access-client-"))).length} authorization=${seen.every((r) => r.authorization) ? "present" : "missing"} ingested=${summary.ingested} failed=${summary.failed}\n`,
      );
    });

    test("Access service token: a 403 or a login redirect from Access fails the run with the refusal wording", async () => {
      const cases: Array<[string, () => Response]> = [
        ["403", () => new Response("Forbidden", { status: 403 })],
        [
          "redirect",
          () => {
            throw Object.assign(new TypeError("Unexpected redirect"), {
              code: "UnexpectedRedirect",
            });
          },
        ],
      ];
      for (const [label, answer] of cases) {
        let calls = 0;
        const message = await withAccessEnv({ id: ACCESS_ID, secret: ACCESS_SECRET }, () =>
          runIngest(["--reread", "--api-url", `https://${API_HOST}`], {
            http: {
              retryDelaysMs: [1, 1],
              fetch: async () => {
                calls++;
                return answer();
              },
            },
          }),
        ).then(
          () => "resolved",
          (err: unknown) => (err instanceof Error ? err.message : String(err)),
        );
        expect(
          message.startsWith(`Failed to fetch state from https://${API_HOST}/api/ingest/state`),
        ).toBe(true);
        expect(message).toContain("Cloudflare Access refused");
        expect(message).toContain("service token is missing, wrong or expired");
        expect(message).not.toContain(ACCESS_ID);
        expect(message).not.toContain(ACCESS_SECRET);
        expect(calls).toBe(1);
        process.stdout.write(`CHECK A5 ingest ${label} attempts=${calls} message="${message}"\n`);
      }
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Source intake limits, converter bounds and the season range (A2 to A5)
// ---------------------------------------------------------------------------------------------

const REPO_ROOT = resolve(__dirname, "..");
const HTML_CAP = 2_097_152;
const PDF_CAP = 26_214_400;
const CHUNK = 65_536;
const FAKE_BASE = "http://127.0.0.1:9";
const FIXED_NOW = new Date("2026-11-25T12:00:00Z");
const FIXTURE_TEXT = readFileSync(resolve(__dirname, "fixtures/iss-booklet-ingest.txt"), "utf-8");
const encode = (text: string) => new TextEncoder().encode(text);

function sha256Hex(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return hasher.digest("hex").toLowerCase();
}

// Observed values for the CHECK lines, filled by the tests below and printed by the last of each row.
const a2: Record<string, string | number> = {};
const a3: Record<string, string | number> = {};
const a4: Record<string, string | number> = {};
const a5: Record<string, string | number> = {};

type Variant = "exact" | "declared" | "streamed";

interface BodyStats {
  pulls: number;
  delivered: number;
  cancelled: boolean;
  closed: boolean;
}

/**
 * A response whose body the test can observe. `exact` is `cap` bytes with a matching
 * `Content-Length`; `declared` announces `cap + 1` and must never be read; `streamed` is
 * `cap + 1` bytes with no length, followed by one more chunk, so a reader that refuses at the
 * crossing byte cancels before the stream ends.
 */
function cappedResponse(
  variant: Variant,
  cap: number,
  head: Uint8Array,
  pad: number,
  stats: BodyStats,
  contentType: string,
): Response {
  const sizes: number[] = Array(cap / CHUNK).fill(CHUNK);
  if (variant !== "exact") sizes.push(1);
  if (variant === "streamed") sizes.push(CHUNK);
  let next = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        stats.pulls++;
        if (next >= sizes.length) {
          stats.closed = true;
          controller.close();
          return;
        }
        const chunk = new Uint8Array(sizes[next]).fill(pad);
        if (next === 0) chunk.set(head);
        next++;
        stats.delivered += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const headers: Record<string, string> = { "content-type": contentType };
  if (variant === "exact") headers["content-length"] = String(cap);
  if (variant === "declared") headers["content-length"] = String(cap + 1);
  return new Response(stream, { status: 200, headers });
}

function newStats(): BodyStats {
  return { pulls: 0, delivered: 0, cancelled: false, closed: false };
}

/** The same bytes `cappedResponse` serves for `exact`, for hashing. */
function exactBytes(cap: number, head: Uint8Array, pad: number): Uint8Array {
  const bytes = new Uint8Array(cap).fill(pad);
  bytes.set(head);
  return bytes;
}

interface FakeApi {
  /** Every request that reached the API, as `METHOD /path`. */
  calls: string[];
  rawPuts: string[];
  posted: string[];
  stateFiles: Array<{ sha256: string; url: string; parser_version: string }>;
  rawGet: (sha256: string) => Response;
}

function newApi(): FakeApi {
  return {
    calls: [],
    rawPuts: [],
    posted: [],
    stateFiles: [],
    rawGet: () => new Response("Not Found", { status: 404 }),
  };
}

/** The Worker's ingest routes, as far as the client uses them; null for any other path. */
async function apiResponse(api: FakeApi, req: Request): Promise<Response | null> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/api/")) return null;
  api.calls.push(`${req.method} ${url.pathname}`);
  if (url.pathname === "/api/ingest/state") {
    return Response.json({ files: api.stateFiles, observations: [] });
  }
  if (url.pathname.startsWith("/api/ingest/raw/")) {
    const sha256 = url.pathname.slice("/api/ingest/raw/".length);
    if (req.method === "GET") return api.rawGet(sha256);
    api.rawPuts.push(sha256);
    return Response.json({ status: "stored" });
  }
  if (url.pathname === "/api/ingest") {
    const body = (await req.json()) as { source: { sha256: string } };
    api.posted.push(body.source.sha256);
    return Response.json({
      status: "ingested",
      operation: "inserted",
      rowsWritten: 7,
      problems: 0,
    });
  }
  if (url.pathname === "/api/ingest/calendar") {
    return Response.json({ status: "replaced", rowsWritten: 5 });
  }
  if (url.pathname === "/api/ingest/candidates") {
    return Response.json({ inserted: 0, rowsWritten: 0 });
  }
  return new Response("Not Found", { status: 404 });
}

function injectedHttp(router: (req: Request) => Response | Promise<Response>): HttpRetryOptions {
  return {
    retryDelaysMs: [1, 1],
    fetch: async (input, init) => router(new Request(input, init)),
  };
}

/** `runIngest` with its output captured and a fake credential in the environment. */
async function runCaptured(args: string[], options: IngestRunOptions) {
  const logs: string[] = [];
  const errors: string[] = [];
  const logSpy = spyOn(console, "log").mockImplementation((msg?: unknown) => {
    logs.push(String(msg ?? ""));
  });
  const errSpy = spyOn(console, "error").mockImplementation((msg?: unknown) => {
    errors.push(String(msg ?? ""));
  });
  const origEnv = process.env.INGEST_TOKEN;
  process.env.INGEST_TOKEN = "test-token";
  try {
    const summary = await runIngest(args, options);
    return { summary, logs, errors };
  } finally {
    logSpy.mockRestore();
    errSpy.mockRestore();
    if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
    else delete process.env.INGEST_TOKEN;
  }
}

const CALENDAR_HTML = `<html><body><div><h1>SAISON 2026-2027</h1><h2><strong>Compétitions provinciales (par ordre chronologique)</strong></h2>
  <p><strong>Championnat provincial Test 1</strong></p>
  <ul><li><p><strong>Dates: </strong>4 au 6 décembre 2026</p></li></ul>
  <ul><li><p><strong>Lieu : </strong>Piscine Test</p></li></ul>
  <p><a href="/results/booklet.pdf">Résultats</a></p></div>`;

interface Probe {
  refused: boolean;
  error: string;
  fetches: number;
  stats: BodyStats;
}

function isCapRefusal(err: unknown, kind: "html-bytes" | "pdf-bytes"): boolean {
  return err instanceof IntakeLimitError && err.limit === kind;
}

/** One of the four HTML reads, answered with `variant` bytes at the cap. */
async function probeHtml(
  path: "discover" | "index" | "heading" | "calendar",
  variant: Variant,
): Promise<Probe> {
  const api = newApi();
  const stats = newStats();
  let fetches = 0;
  const targetPath = {
    discover: "/page",
    index: "/index",
    heading: "/saison-nouvelle",
    calendar: "/saison-20262027-copie",
  }[path];
  const heads = {
    discover: `<a href="/s/a.pdf">A</a>`,
    index: `<a href="/saison-20262027">S</a>`,
    heading: `<h1>SAISON 2026-2027</h1>`,
    calendar: CALENDAR_HTML,
  };
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
  const router = async (req: Request): Promise<Response> => {
    const apiRes = await apiResponse(api, req);
    if (apiRes) return apiRes;
    const pathname = new URL(req.url).pathname;
    if (pathname === targetPath) {
      fetches++;
      return cappedResponse(variant, HTML_CAP, encode(heads[path]), 0x20, stats, "text/html");
    }
    if (pathname === "/index" && path === "heading") {
      return html(`<a href="/saison-nouvelle">Prochaine saison</a>`);
    }
    if (pathname === "/index" && path === "calendar") {
      return html(`<a href="/saison-20262027-copie">SAISON 2026-2027</a>`);
    }
    return new Response("Not Found", { status: 404 });
  };
  const http = injectedHttp(router);
  let error = "";
  let accepted = false;
  let refused = false;
  try {
    if (path === "discover") {
      accepted = (await discoverPdfs([`${FAKE_BASE}/page`], true, http)).length === 1;
    } else if (path === "index" || path === "heading") {
      const result = await expandSeasonIndex(
        [`${FAKE_BASE}/index`],
        `${FAKE_BASE}/index`,
        true,
        http,
        FIXED_NOW,
        [],
      );
      accepted = result.seasons.map((s) => s.startYear).join() === "2026";
    } else {
      const { summary, errors } = await runCaptured(
        ["--local", "--api-url", FAKE_BASE, "--season-index", `${FAKE_BASE}/index`],
        { http },
      );
      accepted = api.calls.includes("PUT /api/ingest/calendar");
      refused =
        summary.failed === 1 && errors.some((line) => line.includes("HTML response exceeds"));
      if (refused) {
        error = errors.find((line) => line.includes("HTML response exceeds")) ?? "";
        expect(api.calls).not.toContain("PUT /api/ingest/calendar");
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    refused = isCapRefusal(err, "html-bytes");
  }
  if (variant === "exact") expect(accepted).toBe(true);
  return { refused, error, fetches, stats };
}

/** One of the two PDF reads, answered with `variant` bytes at the cap. */
async function probePdf(
  path: "source" | "stored",
  variant: Variant,
  tempDir: string,
): Promise<Probe> {
  const api = newApi();
  const stats = newStats();
  let fetches = 0;
  const head = encode("%PDF-1.4\n%made-up-intake-probe\n");
  const exactSha = sha256Hex(exactBytes(PDF_CAP, head, 0x0a));
  const storedSha = variant === "exact" ? exactSha : "d".repeat(64);
  const respond = () => {
    fetches++;
    return cappedResponse(variant, PDF_CAP, head, 0x0a, stats, "application/pdf");
  };
  let error = "";
  let refused = false;
  if (path === "source") {
    const http = injectedHttp((req) =>
      new URL(req.url).pathname === "/booklet.pdf"
        ? respond()
        : new Response("Not Found", { status: 404 }),
    );
    const dest = join(tempDir, `probe-${variant}.pdf`);
    try {
      const { sha256 } = await downloadPdf(`${FAKE_BASE}/booklet.pdf`, dest, true, http);
      expect(sha256).toBe(exactSha);
      expect(statSync(dest).size).toBe(PDF_CAP);
      rmSync(dest);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      refused = isCapRefusal(err, "pdf-bytes");
      expect(existsSync(dest)).toBe(false);
    }
  } else {
    api.stateFiles = [{ sha256: storedSha, url: `${FAKE_BASE}/x.pdf`, parser_version: "0.0.1" }];
    api.rawGet = respond;
    const { summary, errors } = await runCaptured(["--local", "--api-url", FAKE_BASE, "--reread"], {
      http: injectedHttp(
        async (req) => (await apiResponse(api, req)) ?? new Response("", { status: 404 }),
      ),
    });
    expect(summary.failed).toBe(1);
    const line = errors.find((entry) => entry.startsWith("Stored booklet failed")) ?? "";
    error = line;
    refused = line.includes("PDF response exceeds 26214400 bytes");
  }
  return { refused, error, fetches, stats };
}

describe("source intake byte caps (A2)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "test-intake-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("the four HTML reads and both PDF reads accept the exact cap and refuse cap + 1, declared or streamed", async () => {
    expect([MAX_HTML_BYTES, MAX_PDF_BYTES]).toEqual([HTML_CAP, PDF_CAP]);
    const observed: Record<string, Probe> = {};
    for (const path of ["discover", "index", "heading", "calendar"] as const) {
      for (const variant of ["exact", "declared", "streamed"] as const) {
        observed[`${path}/${variant}`] = await probeHtml(path, variant);
      }
    }
    for (const path of ["source", "stored"] as const) {
      for (const variant of ["exact", "declared", "streamed"] as const) {
        observed[`${path}/${variant}`] = await probePdf(path, variant, tempDir);
      }
    }

    let cancelled = 0;
    let maxAttempts = 0;
    for (const [key, probe] of Object.entries(observed)) {
      const variant = key.split("/")[1];
      if (variant === "exact") {
        expect(probe.refused, key).toBe(false);
        expect(probe.stats.closed, key).toBe(true);
        expect(probe.stats.cancelled, key).toBe(false);
        expect(probe.stats.delivered, key).toBeGreaterThan(0);
      } else {
        expect(probe.refused, `${key}: ${probe.error}`).toBe(true);
        expect(probe.stats.cancelled, key).toBe(true);
        // One attempt: a cap refusal is never retried.
        expect(probe.fetches, key).toBe(1);
        maxAttempts = Math.max(maxAttempts, probe.fetches);
        cancelled++;
        if (variant === "declared") expect(probe.stats.pulls, key).toBe(0);
        if (variant === "streamed") {
          expect(probe.stats.closed, key).toBe(false);
          expect(probe.stats.delivered, key).toBeLessThanOrEqual(
            (key.startsWith("source") || key.startsWith("stored") ? PDF_CAP : HTML_CAP) + 1 + CHUNK,
          );
        }
      }
    }
    expect(cancelled).toBe(12);
    expect(Object.keys(observed)).toHaveLength(18);
    a2.htmlPaths = 4;
    a2.htmlCap = HTML_CAP;
    a2.pdfPaths = 2;
    a2.pdfCap = PDF_CAP;
    a2.exact = Object.entries(observed).every(([k, p]) => !k.endsWith("/exact") || !p.refused)
      ? "accepted"
      : "refused";
    a2.declaredOver = Object.entries(observed).every(
      ([k, p]) => !k.endsWith("/declared") || p.refused,
    )
      ? "refused"
      : "accepted";
    a2.streamedOver = Object.entries(observed).every(
      ([k, p]) => !k.endsWith("/streamed") || p.refused,
    )
      ? "refused"
      : "accepted";
    a2.cancelled = cancelled === 12 ? 1 : 0;
    a2.attempts = maxAttempts;
  }, 120_000);
});

describe("source diagnostics carry a hostname, a status and a fixed reason", () => {
  const LEAK = "SRC-MARKER-DIAG";
  const http = (
    fetch: HttpRetryOptions["fetch"],
    extra: HttpRetryOptions = {},
  ): HttpRetryOptions => ({
    retryDelaysMs: [1, 1],
    fetch,
    ...extra,
  });

  test("a failed request, a status, a timeout and every redirect failure name no URL, query or Location", async () => {
    const page = `${FAKE_BASE}/path/${LEAK}?q=${LEAK}`;
    let attempts = 0;
    const networkFailure = await fetchWithBoundedRedirects(page, async (res) => res.text(), true, {
      http: http(async () => {
        attempts++;
        throw new TypeError(`fetch failed for ${page} (${LEAK})`);
      }),
    }).catch((err: Error) => err);
    expect((networkFailure as Error).message).toBe(
      "Source request to 127.0.0.1 failed: network error",
    );
    // A network failure is still retried like before: three attempts.
    expect(attempts).toBe(3);

    const status = await fetchWithBoundedRedirects(page, async (res) => res.text(), true, {
      http: http(async () => new Response("gone", { status: 404 })),
    }).catch((err: Error) => err);
    expect((status as Error).message).toBe("HTTP 404 from 127.0.0.1");

    const timeout = await fetchWithBoundedRedirects(page, async (res) => res.text(), true, {
      http: http(
        (_input, init) => {
          const { promise, reject } = Promise.withResolvers<Response>();
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
          return promise;
        },
        { timeoutMs: 20, retryDelaysMs: [] },
      ),
    }).catch((err: Error) => err);
    expect((timeout as Error).message).toBe("Request to 127.0.0.1 timed out after 20 ms");

    const redirect = (location: string | null) =>
      fetchWithBoundedRedirects(page, async (res) => res.text(), true, {
        http: http(
          async () =>
            new Response(null, {
              status: 302,
              headers: location === null ? {} : { location },
            }),
        ),
      }).catch((err: Error) => err);
    expect(((await redirect(null)) as Error).message).toBe(
      "Source redirect from 127.0.0.1 (HTTP 302): no Location header",
    );
    expect(((await redirect(`http://[bad host/${LEAK}`)) as Error).message).toBe(
      "Source redirect from 127.0.0.1 (HTTP 302): invalid Location header",
    );
    expect(((await redirect(`https://worldaquatics.com/${LEAK}?x=${LEAK}`)) as Error).message).toBe(
      "Source redirect from 127.0.0.1 (HTTP 302): target not allowed",
    );
    for (const result of [networkFailure, status, timeout]) {
      expect((result as Error).message).not.toContain(LEAK);
    }
  });
});

/** The ingest CLI as the nightly runs it, with a private temp root and only the variables it needs. */
async function runCli(args: string[], tmpRoot: string) {
  const proc = Bun.spawn([process.execPath, "ingest/index.ts", ...args], {
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: process.env.HOME ?? "",
      TMPDIR: tmpRoot,
      INGEST_TOKEN: "test-token",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const lastLine = stdout.trim().split("\n").at(-1) ?? "";
  return { code, stdout, stderr, summary: JSON.parse(lastLine) as IngestRunSummary, lastLine };
}

describe("intake stops and capped PDFs through the CLI (A2, A3)", () => {
  let tmpRoot: string;
  let server: ReturnType<typeof Bun.serve>;
  let api: FakeApi;
  let requested: string[];
  let pages: Map<string, (req: Request) => Response | Promise<Response>>;
  const base = () => `http://127.0.0.1:${server.port}`;
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
  const pdfRequests = () => requested.filter((entry) => entry.endsWith(".pdf")).length;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "test-intake-cli-"));
    api = newApi();
    requested = [];
    pages = new Map();
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        requested.push(`${req.method} ${url.pathname}`);
        const apiRes = await apiResponse(api, req);
        if (apiRes) return apiRes;
        const handler = pages.get(url.pathname);
        return handler ? handler(req) : new Response("Not Found", { status: 404 });
      },
    });
  });

  afterEach(async () => {
    server.stop(true);
    await rm(tmpRoot, { recursive: true, force: true });
  });

  /** Over the cap by one byte with a length header: the client refuses before reading. */
  const declaredOver = (cap: number, pad: number) => () =>
    new Response(new Uint8Array(cap + 1).fill(pad));

  /** Over the cap by one byte with no length header; the stream goes on until the client cancels. */
  const streamedOver = (cap: number, pad: number) => () => {
    const sizes: number[] = [...Array(cap / CHUNK).fill(CHUNK), 1, ...Array(40).fill(CHUNK)];
    let next = 0;
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (next >= sizes.length) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(sizes[next++]).fill(pad));
          },
        },
        { highWaterMark: 0 },
      ),
    );
  };

  /** The files in the ingest's private temp directory while it is running. */
  const ingestTempFiles = () =>
    readdirSync(tmpRoot)
      .filter((name) => name.startsWith("diveten-ingest-"))
      .flatMap((name) => readdirSync(join(tmpRoot, name)));

  test("a capped season index, heading page, list page or calendar page stops the pass with one failure", async () => {
    const cases: Array<{ name: string; setup: () => void; reason: string; calendar: boolean }> = [
      {
        name: "index",
        setup: () => pages.set("/index", declaredOver(HTML_CAP, 0x20)),
        reason: "HTML response exceeds 2097152 bytes",
        calendar: false,
      },
      {
        name: "fallback",
        setup: () => {
          pages.set("/index", () => html(`<a href="/saison-nouvelle">Prochaine saison</a>`));
          pages.set("/saison-nouvelle", streamedOver(HTML_CAP, 0x20));
        },
        reason: "HTML response exceeds 2097152 bytes",
        calendar: false,
      },
      {
        name: "list",
        setup: () => {
          pages.set("/index", () => html(`<a href="/saison-20262027-copie">SAISON 2026-2027</a>`));
          let reads = 0;
          // The calendar read gets the page; the later list read gets an over-limit body.
          pages.set("/saison-20262027-copie", () =>
            ++reads === 1 ? html(CALENDAR_HTML) : declaredOver(HTML_CAP, 0x20)(),
          );
        },
        reason: "HTML response exceeds 2097152 bytes",
        calendar: true,
      },
      {
        name: "calendar",
        setup: () => {
          pages.set("/index", () => html(`<a href="/saison-20262027-copie">SAISON 2026-2027</a>`));
          pages.set("/saison-20262027-copie", streamedOver(HTML_CAP, 0x20));
        },
        reason: "HTML response exceeds 2097152 bytes",
        calendar: false,
      },
    ];

    let stopped = 0;
    for (const item of cases) {
      api = newApi();
      requested.length = 0;
      pages.clear();
      item.setup();
      const run = await runCli(
        ["--local", "--api-url", base(), "--season-index", `${base()}/index`],
        tmpRoot,
      );
      expect(run.code, item.name).toBe(1);
      expect(run.stderr, item.name).toContain(`Source intake stopped: ${item.reason}`);
      expect(run.summary, item.name).toMatchObject({
        ingested: 0,
        skipped: 0,
        unsupported: 0,
        deferred: 0,
        failed: 1,
        candidatesInserted: 0,
        workerBudgetRefused: false,
      });
      expect(JSON.parse(run.lastLine)).toEqual(run.summary);
      expect(pdfRequests(), item.name).toBe(0);
      expect(
        api.calls.filter((call) => call === "GET /api/ingest/state"),
        item.name,
      ).toHaveLength(1);
      expect(api.calls, item.name).not.toContain("POST /api/ingest/candidates");
      expect(api.calls.includes("PUT /api/ingest/calendar"), item.name).toBe(item.calendar);
      // Rows the acknowledged calendar already used stay in the summary.
      expect(run.summary.rowsWritten, item.name).toBe(item.calendar ? 5 : 0);
      stopped++;
    }
    a2.pageFailed = stopped === 4 ? 1 : 0;
  }, 120_000);

  test("a capped source PDF counts one unsupported and the pass exits 0; the next booklet is processed", async () => {
    const known = encode("%PDF-1.4\n%made-up-known-booklet\n%%EOF");
    const knownSha = sha256Hex(known);
    const results: Record<string, { code: number; unsupported: number; skipped: number }> = {};
    for (const variant of ["declared", "streamed"] as const) {
      api = newApi();
      api.stateFiles = [{ sha256: knownSha, url: `${base()}/known.pdf`, parser_version: "1.12.0" }];
      requested.length = 0;
      pages.clear();
      let leftovers: string[] | undefined;
      pages.set("/source", () => html(`<a href="/big.pdf">Big</a><a href="/known.pdf">Known</a>`));
      pages.set("/big.pdf", (variant === "declared" ? declaredOver : streamedOver)(PDF_CAP, 0x0a));
      pages.set("/known.pdf", () => {
        leftovers = ingestTempFiles();
        return new Response(known);
      });
      const run = await runCli(
        ["--local", "--api-url", base(), "--source-page", `${base()}/source`],
        tmpRoot,
      );
      expect(run.stderr, variant).toContain(
        `Booklet refused (${base()}/big.pdf): PDF response exceeds 26214400 bytes from 127.0.0.1`,
      );
      expect(run.summary, variant).toMatchObject({
        ingested: 0,
        skipped: 1,
        unsupported: 1,
        failed: 0,
      });
      expect(run.code, variant).toBe(0);
      // No temporary PDF was left when handling moved on, and nothing was uploaded or stored.
      expect(leftovers, variant).toEqual([]);
      expect(api.rawPuts, variant).toEqual([]);
      expect(api.posted, variant).toEqual([]);
      expect(
        requested.filter((entry) => entry.startsWith("PUT")),
        variant,
      ).toEqual([]);
      results[variant] = {
        code: run.code,
        unsupported: run.summary.unsupported,
        skipped: run.summary.skipped,
      };
      a2.overLimitTempPdfs = leftovers?.length ?? -1;
      a2.overLimitWrites = api.rawPuts.length + api.posted.length;
    }
    expect(results.declared).toEqual(results.streamed);
    a2.sourcePdfUnsupported = results.declared.unsupported;
    a2.sourcePdfExit = results.declared.code;
  }, 120_000);

  test("a booklet link that answers 200 with a web page counts one not a PDF; nothing is uploaded and the pass exits 0", async () => {
    const known: Uint8Array[] = [];
    api.stateFiles = [];
    for (let k = 0; k < 9; k++) {
      known[k] = encode(`%PDF-1.4\n%made-up-known-booklet-${k}\n%%EOF`);
      api.stateFiles.push({
        sha256: sha256Hex(known[k]),
        url: `${base()}/known-${k}.pdf`,
        parser_version: BOOKLET_PARSER_VERSION,
      });
    }
    let blockedHits = 0;
    let links = `<a href="/blocked.pdf">Blocked</a>`;
    for (let k = 0; k < 9; k++) {
      links += `<a href="/known-${k}.pdf">Known ${k}</a>`;
      pages.set(`/known-${k}.pdf`, () => new Response(known[k]));
    }
    pages.set("/source", () => html(links));
    pages.set("/blocked.pdf", () => {
      blockedHits++;
      return blockedPageResponse();
    });
    const run = await runCli(
      ["--local", "--api-url", base(), "--source-page", `${base()}/source`],
      tmpRoot,
    );
    const line = `Booklet not a PDF (${base()}/blocked.pdf): HTTP 200, content type text/html; charset=UTF-8, first bytes ${BLOCKED_PAGE_HEAD}`;
    expect(run.summary).toMatchObject({
      ingested: 0,
      skipped: 9,
      unsupported: 0,
      notPdf: 1,
      failed: 0,
    });
    expect(run.code).toBe(0);
    expect(run.stderr).toContain(line);
    expect(run.stderr).not.toContain("Booklet failed");
    expect(run.stderr).not.toContain("Booklets not a PDF:");
    expect(blockedHits).toBe(1);
    expect(api.rawPuts).toEqual([]);
    expect(api.posted).toEqual([]);
    console.log(
      `CHECK NOTPDF exit=${run.code} summary=${run.lastLine} uploads=${api.rawPuts.length + api.posted.length} log=${line}`,
    );
  }, 120_000);

  test("a capped stored PDF counts one failed re-read; the next stored booklet is re-read", async () => {
    const good = buildCourierPdf(FIXTURE_TEXT);
    const goodSha = sha256Hex(good);
    const cappedSha = "0".repeat(64);
    api.stateFiles = [
      { sha256: goodSha, url: "https://diving.ca/good.pdf", parser_version: "0.0.1" },
      { sha256: cappedSha, url: "https://diving.ca/capped.pdf", parser_version: "0.0.1" },
    ];
    let leftovers: string[] | undefined;
    api.rawGet = (sha256) => {
      if (sha256 === cappedSha) return declaredOver(PDF_CAP, 0x0a)();
      leftovers = ingestTempFiles();
      return new Response(good);
    };
    const run = await runCli(["--local", "--api-url", base(), "--reread"], tmpRoot);
    expect(run.stderr).toContain(
      `Stored booklet failed (${cappedSha}): PDF response exceeds 26214400 bytes for stored ${cappedSha}`,
    );
    expect(run.summary).toMatchObject({ ingested: 1, failed: 1, unsupported: 0 });
    expect(run.code).toBe(1);
    // Only the later booklet was written; the capped one left no file or parser-version write.
    expect(api.posted).toEqual([goodSha]);
    expect(leftovers).toEqual([]);
    expect(readdirSync(tmpRoot)).toEqual([]);
    a2.storedPdfFailed = run.summary.failed;
    a2.overLimitWrites = api.posted.filter((sha) => sha === cappedSha).length;
    console.log(
      `CHECK A2 htmlPaths=${a2.htmlPaths} htmlCap=${a2.htmlCap} pdfPaths=${a2.pdfPaths} pdfCap=${a2.pdfCap} ` +
        `exact=${a2.exact} declaredOver=${a2.declaredOver} streamedOver=${a2.streamedOver} ` +
        `cancelled=${a2.cancelled} attempts=${a2.attempts} pageFailed=${a2.pageFailed} ` +
        `sourcePdfUnsupported=${a2.sourcePdfUnsupported} sourcePdfExit=${a2.sourcePdfExit} ` +
        `storedPdfFailed=${a2.storedPdfFailed} overLimitTempPdfs=${a2.overLimitTempPdfs} ` +
        `overLimitWrites=${a2.overLimitWrites}`,
    );
  }, 120_000);

  test("link limits: 64 season links and 512 PDF links per page pass with repeats ignored, one more is refused", async () => {
    const seasonLinks = (count: number, repeats: boolean) =>
      Array.from({ length: count }, (_, i) => `<a href="/saison-20262027-${i}">S</a>`)
        .concat(
          repeats
            ? [`<a href="/saison-20262027-3?x=1">r</a>`, `<a href="/saison-20262027-0#f">r</a>`]
            : [],
        )
        .join("");
    const index = `${FAKE_BASE}/index`;
    const at64 = await extractSeasonLinksFromHtml(seasonLinks(64, true), index, true);
    expect(at64).toEqual(Array.from({ length: 64 }, (_, i) => `${FAKE_BASE}/saison-20262027-${i}`));
    const over = extractSeasonLinksFromHtml(seasonLinks(65, true), index, true);
    await expect(over).rejects.toBeInstanceOf(IntakeLimitError);
    await expect(over).rejects.toThrow("Season links exceed 64 per index");
    // A repeat after the 64th distinct link takes no slot.
    expect(
      await extractSeasonLinksFromHtml(
        `${seasonLinks(64, false)}<a href="/saison-20262027-63?y=2">r</a>`,
        index,
        true,
      ),
    ).toHaveLength(64);

    const pdfLinks = (count: number, repeats: boolean) =>
      Array.from({ length: count }, (_, i) => `<a href="/s/p${i}.pdf">P</a>`)
        .concat(repeats ? [`<a href="/s/p1.pdf#again">r</a>`, `<a href="./s/p2.pdf">r</a>`] : [])
        .join("");
    const page = `${FAKE_BASE}/page`;
    const pdfsAt512 = await extractPdfLinksFromHtml(pdfLinks(512, true), page, true);
    expect(pdfsAt512.map((link) => link.url)).toEqual(
      Array.from({ length: 512 }, (_, i) => `${FAKE_BASE}/s/p${i}.pdf`),
    );
    const overPdfs = extractPdfLinksFromHtml(pdfLinks(513, true), page, true);
    await expect(overPdfs).rejects.toBeInstanceOf(IntakeLimitError);
    await expect(overPdfs).rejects.toThrow("PDF links exceed 512 per page");
    // The newest year is kept across repeated anchors, with no extra slot.
    expect(
      await extractPdfLinksFromHtml(
        `${pdfLinks(511, false)}<a href="/s/year.pdf">2019</a><a href="/s/year.pdf">2025</a><a href="/s/year.pdf">2021</a>`,
        page,
        true,
      ).then((links) => links.at(-1)),
    ).toEqual({ url: `${FAKE_BASE}/s/year.pdf`, newestYear: 2025 });
    a3.seasonPage = 64;
    a3.pdfPage = 512;
    a3.duplicates = "ignored";
  });

  test("2,048 distinct PDFs across pages pass, repeats use no slot, and distinct PDF 2,049 is refused", async () => {
    const pageHtml = (page: number, count: number) =>
      Array.from({ length: count }, (_, i) => `<a href="/s/page${page}-${i}.pdf">P</a>`).join("");
    const pageUrls = [1, 2, 3, 4, 5].map((n) => `${FAKE_BASE}/page${n}`);
    const served = new Map<string, string>([
      ["/page1", pageHtml(1, 512)],
      ["/page2", pageHtml(2, 512)],
      ["/page3", pageHtml(3, 512)],
      ["/page4", pageHtml(4, 512)],
      // Page 5 repeats page 1's links: no slot.
      ["/page5", pageHtml(1, 512)],
    ]);
    const http = injectedHttp((req) => {
      const body = served.get(new URL(req.url).pathname);
      return body === undefined ? new Response("Not Found", { status: 404 }) : html(body);
    });
    const found = await discoverPdfs(pageUrls, true, http);
    expect(found).toHaveLength(2048);
    expect(found[0]).toBe(`${FAKE_BASE}/s/page1-0.pdf`);
    expect(found[2047]).toBe(`${FAKE_BASE}/s/page4-511.pdf`);

    served.set("/page5", `${pageHtml(1, 511)}<a href="/s/page5-new.pdf">N</a>`);
    const refused = discoverPdfs(pageUrls, true, http);
    await expect(refused).rejects.toBeInstanceOf(IntakeLimitError);
    await expect(refused).rejects.toThrow("PDF links exceed 2048 per pass");
  });

  test("an index of 64 distinct links works; 65, 513 PDFs on a page and 2,049 across pages each stop with one failure and no PDF request", async () => {
    const sources: Array<{
      name: string;
      args: () => string[];
      reason: string;
      setup: () => void;
    }> = [
      {
        name: "season65",
        args: () => ["--season-index", `${base()}/index`],
        reason: "Season links exceed 64 per index",
        setup: () => {
          pages.set("/index", () =>
            html(
              Array.from({ length: 65 }, (_, i) => `<a href="/saison-20262027-${i}">S</a>`).join(
                "",
              ),
            ),
          );
        },
      },
      {
        name: "pdfPage513",
        args: () => ["--source-page", `${base()}/page`],
        reason: "PDF links exceed 512 per page",
        setup: () => {
          pages.set("/page", () =>
            html(Array.from({ length: 513 }, (_, i) => `<a href="/s/p${i}.pdf">P</a>`).join("")),
          );
        },
      },
      {
        name: "pdfPass2049",
        args: () => [1, 2, 3, 4, 5].flatMap((n) => ["--source-page", `${base()}/page${n}`]),
        reason: "PDF links exceed 2048 per pass",
        setup: () => {
          for (const n of [1, 2, 3, 4]) {
            pages.set(`/page${n}`, () =>
              html(
                Array.from({ length: 512 }, (_, i) => `<a href="/s/page${n}-${i}.pdf">P</a>`).join(
                  "",
                ),
              ),
            );
          }
          pages.set("/page5", () => html(`<a href="/s/page5-new.pdf">N</a>`));
        },
      },
    ];
    let failures = 0;
    let pdfs = 0;
    for (const item of sources) {
      api = newApi();
      requested.length = 0;
      pages.clear();
      item.setup();
      const run = await runCli(["--local", "--api-url", base(), ...item.args()], tmpRoot);
      expect(run.code, item.name).toBe(1);
      expect(run.stderr, item.name).toContain(`Source intake stopped: ${item.reason}`);
      expect(run.summary, item.name).toMatchObject({
        failed: 1,
        ingested: 0,
        candidatesInserted: 0,
      });
      expect(api.calls, item.name).not.toContain("POST /api/ingest/candidates");
      expect(pdfRequests(), item.name).toBe(0);
      failures += run.summary.failed;
      pdfs += pdfRequests();
    }
    expect(failures).toBe(3);

    // 64 distinct links (a supported season among them, repeats included) reach discovery.
    api = newApi();
    requested.length = 0;
    pages.clear();
    const known = encode("%PDF-1.4\n%made-up-known-season-booklet\n%%EOF");
    api.stateFiles = [
      { sha256: sha256Hex(known), url: `${base()}/results/booklet.pdf`, parser_version: "1.12.0" },
    ];
    pages.set("/index", () =>
      html(
        Array.from({ length: 64 }, (_, i) => `<a href="/saison-20262027-${i}">S</a>`)
          .concat([`<a href="/saison-20262027-5?x=1">r</a>`])
          .join(""),
      ),
    );
    pages.set("/saison-20262027-0", () => html(CALENDAR_HTML));
    pages.set("/results/booklet.pdf", () => new Response(known));
    const ok = await runCli(
      ["--local", "--api-url", base(), "--season-index", `${base()}/index`],
      tmpRoot,
    );
    expect(ok.code).toBe(0);
    expect(ok.summary).toMatchObject({ skipped: 1, failed: 0 });
    expect(api.calls).toContain("PUT /api/ingest/calendar");
    a3.excess = "refused";
    a3.failuresEach = failures / 3;
    a3.pdfRequests = pdfs;
    a3.pdfPass = 2048;
    console.log(
      `CHECK A3 seasonPage=${a3.seasonPage} pdfPage=${a3.pdfPage} pdfPass=${a3.pdfPass} ` +
        `duplicates=${a3.duplicates} excess=${a3.excess} failuresEach=${a3.failuresEach} pdfRequests=${a3.pdfRequests}`,
    );
  }, 120_000);
});

/**
 * A PATH directory holding a made-up `pdftotext` that records what it sees. It is a single Bun
 * process, so the pid it records is the process that holds the converter's pipes. In HOLD-OPEN mode
 * it traps every signal it can and appends the name to `<pidFile>.signals`, so only SIGKILL can
 * end it without leaving a name there.
 */
async function installFakeConverter(binDir: string, pidFile: string): Promise<void> {
  const real = Bun.which("pdftotext");
  if (!real) throw new Error("pdftotext is not installed");
  await mkdir(binDir, { recursive: true });
  const script = `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const pidFile = ${JSON.stringify(pidFile)};
const real = ${JSON.stringify(real)};
const pdf = process.argv[3];
const dir = dirname(pdf);
let marker = "";
try {
  marker = readFileSync(pdf, "latin1");
} catch {}

if (marker.includes("HOLD-OPEN")) {
  const pgid = Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(process.pid)])
    .stdout.toString()
    .trim();
  appendFileSync(pidFile, process.pid + " " + pgid + "\\n");
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT", "SIGPIPE"]) {
    process.on(name, () => appendFileSync(pidFile + ".signals", name + "\\n"));
  }
  setInterval(() => {}, 1_000_000);
} else if (marker.includes("ENV-PROBE")) {
  writeFileSync(dir + "/env-names.txt", Object.keys(process.env).sort().join("\\n") + "\\n");
  const stdin = await Bun.stdin.text();
  writeFileSync(dir + "/stdin.txt", stdin === "" ? "eof\\n" : "open\\n");
  console.log("made-up text");
  process.exit(0);
} else {
  const child = Bun.spawn([real, ...process.argv.slice(2)], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(await child.exited);
}
`;
  const path = join(binDir, "pdftotext");
  await writeFile(path, script);
  await chmod(path, 0o755);
}

function processGroupOf(pid: number): number {
  const out = Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(pid)])
    .stdout.toString()
    .trim();
  return Number(out);
}

describe("converter environment, deadline and process cleanup (A4)", () => {
  let tempDir: string;
  let origPath: string | undefined;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "test-converter-"));
    origPath = process.env.PATH;
  });

  afterEach(async () => {
    process.env.PATH = origPath;
    delete process.env.FAKE_CRED_VAR;
    delete process.env.UNRELATED_SETTING;
    await rm(tempDir, { recursive: true, force: true });
  });

  test("the default deadline is 120,000 ms; a made-up booklet converts under it, in extraction and in a run", async () => {
    expect(CONVERTER_TIMEOUT_MS).toBe(120_000);
    expect(MAX_BOOKLET_TEXT_BYTES).toBe(8_388_608);
    const good = buildCourierPdf(FIXTURE_TEXT);
    const path = join(tempDir, "good.pdf");
    await Bun.write(path, good);

    const delays: unknown[] = [];
    const timerSpy = spyOn(globalThis, "setTimeout");
    try {
      const text = await extractTextFromPdf(path);
      expect(parseIssBooklet(text).events.length).toBeGreaterThan(0);
      expect(timerSpy.mock.calls.map((call) => call[1])).toContain(120_000);
      timerSpy.mockClear();

      const api = newApi();
      const router = async (req: Request) => {
        const apiRes = await apiResponse(api, req);
        if (apiRes) return apiRes;
        const pathname = new URL(req.url).pathname;
        if (pathname === "/source") {
          return new Response(`<a href="/good.pdf">G</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (pathname === "/good.pdf") return new Response(good);
        return new Response("Not Found", { status: 404 });
      };
      const { summary } = await runCaptured(
        ["--local", "--api-url", FAKE_BASE, "--source-page", `${FAKE_BASE}/source`],
        { http: injectedHttp(router) },
      );
      expect(summary).toMatchObject({ ingested: 1, failed: 0 });
      delays.push(...timerSpy.mock.calls.map((call) => call[1]));
      expect(delays).toContain(120_000);
    } finally {
      timerSpy.mockRestore();
    }
    a4.defaultTimeoutMs = CONVERTER_TIMEOUT_MS;
    a4.normal = "ok";
    a4.outputCap = MAX_BOOKLET_TEXT_BYTES;
  });

  test("the converter inherits only PATH and has no standard input", async () => {
    await installFakeConverter(join(tempDir, "bin"), join(tempDir, "pids.txt"));
    process.env.PATH = `${join(tempDir, "bin")}:${origPath}`;
    process.env.FAKE_CRED_VAR = "fake-credential-value";
    process.env.UNRELATED_SETTING = "unrelated";
    const probe = join(tempDir, "probe.pdf");
    await Bun.write(probe, "%PDF-1.4\n%ENV-PROBE\n");
    const text = await extractTextFromPdf(probe);
    expect(text).toBe("made-up text\n");
    const names = readFileSync(join(tempDir, "env-names.txt"), "utf-8").split("\n").filter(Boolean);
    expect(names).toContain("PATH");
    expect(names).not.toContain("FAKE_CRED_VAR");
    expect(names).not.toContain("UNRELATED_SETTING");
    expect(names).not.toContain("HOME");
    expect(readFileSync(join(tempDir, "stdin.txt"), "utf-8").trim()).toBe("eof");
    a4.converterEnv =
      names.includes("PATH") && !names.includes("FAKE_CRED_VAR") ? "path-only" : "other";
    a4.envNames = names.join(",");
  });

  test("a converter past the deadline is killed in both passes, counts one failed booklet and the next one runs", async () => {
    const pidFile = join(tempDir, "pids.txt");
    await installFakeConverter(join(tempDir, "bin"), pidFile);
    process.env.PATH = `${join(tempDir, "bin")}:${origPath}`;
    const good = buildCourierPdf(FIXTURE_TEXT);
    const goodSha = sha256Hex(good);
    // A held booklet that sorts before the good one, so the re-read pass has one left to run.
    let hold = encode("%PDF-1.4\n%HOLD-OPEN 0\n");
    for (let n = 1; sha256Hex(hold) > goodSha; n++) hold = encode(`%PDF-1.4\n%HOLD-OPEN ${n}\n`);
    const holdSha = sha256Hex(hold);
    const errSink: string[] = [];
    const elapsed: number[] = [];

    // New-booklet pass
    const newApiState = newApi();
    const sourceRouter = async (req: Request) => {
      const apiRes = await apiResponse(newApiState, req);
      if (apiRes) return apiRes;
      const pathname = new URL(req.url).pathname;
      if (pathname === "/source") {
        return new Response(`<a href="/hold.pdf">H</a><a href="/good.pdf">G</a>`, {
          headers: { "content-type": "text/html" },
        });
      }
      if (pathname === "/hold.pdf") return new Response(hold);
      if (pathname === "/good.pdf") return new Response(good);
      return new Response("Not Found", { status: 404 });
    };
    let started = performance.now();
    const fresh = await runCaptured(
      ["--local", "--api-url", FAKE_BASE, "--source-page", `${FAKE_BASE}/source`],
      { http: injectedHttp(sourceRouter), converterTimeoutMs: 1000 },
    );
    elapsed.push(performance.now() - started);
    errSink.push(...fresh.errors);
    expect(fresh.summary).toMatchObject({ ingested: 1, failed: 1, unsupported: 0 });
    expect(
      fresh.errors.some((line) =>
        line.includes(
          `Booklet failed (${FAKE_BASE}/hold.pdf): pdftotext timed out after 1000 ms, sha256 ${holdSha}`,
        ),
      ),
    ).toBe(true);
    expect(newApiState.rawPuts).toEqual([goodSha]);
    expect(newApiState.posted).toEqual([goodSha]);

    // Re-read pass
    const rereadApi = newApi();
    rereadApi.stateFiles = [
      { sha256: holdSha, url: "https://diving.ca/hold.pdf", parser_version: "0.0.1" },
      { sha256: goodSha, url: "https://diving.ca/good.pdf", parser_version: "0.0.1" },
    ];
    rereadApi.rawGet = (sha256) => new Response(sha256 === holdSha ? hold : good);
    started = performance.now();
    const reread = await runCaptured(["--local", "--api-url", FAKE_BASE, "--reread"], {
      http: injectedHttp(
        async (req) => (await apiResponse(rereadApi, req)) ?? new Response("", { status: 404 }),
      ),
      converterTimeoutMs: 1000,
    });
    elapsed.push(performance.now() - started);
    expect(reread.summary).toMatchObject({ ingested: 1, failed: 1 });
    expect(
      reread.errors.some((line) =>
        line.startsWith(`Stored booklet failed (${holdSha}): pdftotext timed out after 1000 ms`),
      ),
    ).toBe(true);
    // The held booklet's parser version is left alone: only the good one was posted.
    expect(rereadApi.posted).toEqual([goodSha]);
    expect(rereadApi.rawPuts).toEqual([]);

    // Each timeout left no process behind and ran in our own process group.
    const entries = readFileSync(pidFile, "utf-8")
      .trim()
      .split("\n")
      .map((line) => line.split(" ").map(Number));
    expect(entries).toHaveLength(2);
    const ourGroup = processGroupOf(process.pid);
    let gone = 0;
    for (const [pid, group] of entries) {
      expect(group).toBe(ourGroup);
      expect(group).not.toBe(pid);
      try {
        process.kill(pid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") gone++;
      }
    }
    expect(gone).toBe(2);
    // No trappable signal reached either converter, yet both are gone: SIGKILL, the one
    // terminating signal the converter's handlers cannot record, ended them.
    const signalsFile = `${pidFile}.signals`;
    const trapped = existsSync(signalsFile)
      ? readFileSync(signalsFile, "utf-8").split("\n").filter(Boolean)
      : [];
    expect(trapped).toEqual([]);
    expect(Math.max(...elapsed)).toBeLessThan(45_000);
    expect(Math.min(...elapsed)).toBeGreaterThanOrEqual(1000);

    a4.injectedTimeoutMs = 1000;
    a4.elapsedUnder45s = Math.max(...elapsed) < 45_000 ? 1 : 0;
    a4.childExited = gone === 2 ? 1 : 0;
    a4.newFailed = fresh.summary.failed;
    a4.rereadFailed = reread.summary.failed;
    a4.timedOutWrites =
      newApiState.posted.filter((s) => s === holdSha).length +
      newApiState.rawPuts.filter((s) => s === holdSha).length +
      rereadApi.posted.filter((s) => s === holdSha).length;
    a4.elapsedMs = Math.round(Math.max(...elapsed));
    a4.trappedSignals = trapped.length === 0 ? "none" : trapped.join(",");
    a4.killSignal = gone === 2 && trapped.length === 0 ? "SIGKILL" : "other";
    console.log(
      `CHECK A4 converterEnv=${a4.converterEnv} defaultTimeoutMs=${a4.defaultTimeoutMs} injectedTimeoutMs=${a4.injectedTimeoutMs} ` +
        `elapsedUnder45s=${a4.elapsedUnder45s} childExited=${a4.childExited} newFailed=${a4.newFailed} ` +
        `rereadFailed=${a4.rereadFailed} timedOutWrites=${a4.timedOutWrites} normal=${a4.normal} outputCap=${a4.outputCap}`,
    );
    console.log(`OBSERVED A4 elapsedMs=${a4.elapsedMs}`);
    console.log(`OBSERVED A4 envNames=${a4.envNames} stdin=eof`);
    console.log(`CHECK A4 killSignal=${a4.killSignal} trappedSignals=${a4.trappedSignals}`);
  }, 120_000);
});

describe("calendar season range at index expansion (A5)", () => {
  const SEP_1 = new Date("2026-09-01T00:00:00Z");
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });

  function indexRouter(body: Record<string, string>, requested: string[]) {
    return (req: Request) => {
      const pathname = new URL(req.url).pathname;
      requested.push(pathname);
      const found = body[pathname];
      return found === undefined ? new Response("Not Found", { status: 404 }) : html(found);
    };
  }

  test("1 September 2026 keeps 1996-1997 and 2027-2028 and skips 1995-1996 and 2028-2029, by slug and by heading", async () => {
    const requested: string[] = [];
    const bySlug = await expandSeasonIndex(
      [`${FAKE_BASE}/index`],
      `${FAKE_BASE}/index`,
      true,
      injectedHttp(
        indexRouter(
          {
            "/index": ["19951996", "19961997", "20272028", "20282029"]
              .map((slug) => `<a href="/saison-${slug}">S</a>`)
              .join(""),
          },
          requested,
        ),
      ),
      SEP_1,
      [],
    );
    expect(bySlug.seasons.map((s) => s.season)).toEqual(["2027-2028", "1996-1997"]);
    // Out-of-range slugs got no request at all; the slugs needed none.
    expect(requested).toEqual(["/index"]);
    const slugOutOfRangeRequests = requested.filter(
      (p) => p.includes("1995") || p.includes("2028-2029") || p.includes("20282029"),
    ).length;

    const headingRequested: string[] = [];
    const headings: Record<string, string> = {
      "/saison-p-a": "<h1>SAISON 1995-1996</h1>",
      "/saison-p-b": "<h1>SAISON 1996-1997</h1>",
      "/saison-p-c": "<h1>SAISON 2027-2028</h1>",
      "/saison-p-d": "<h1>SAISON 2028-2029</h1>",
    };
    const byHeading = await expandSeasonIndex(
      [`${FAKE_BASE}/index`],
      `${FAKE_BASE}/index`,
      true,
      injectedHttp(
        indexRouter(
          {
            "/index": Object.keys(headings)
              .map((p) => `<a href="${p}">S</a>`)
              .join(""),
            ...headings,
          },
          headingRequested,
        ),
      ),
      SEP_1,
      [],
    );
    expect(byHeading.seasons.map((s) => s.season)).toEqual(["2027-2028", "1996-1997"]);
    // Heading pages are read to learn their year; rejected ones are not kept.
    expect(headingRequested.sort()).toEqual(["/index", ...Object.keys(headings)].sort());
    const headingsOutOfRangeKept = byHeading.seasons.filter(
      (s) => s.startYear < 1996 || s.startYear > 2027,
    ).length;
    expect(headingsOutOfRangeKept).toBe(0);

    // Archive entries respect both bounds too.
    const archive = await expandSeasonIndex(
      [`${FAKE_BASE}/index`],
      `${FAKE_BASE}/index`,
      true,
      injectedHttp(indexRouter({ "/index": `<a href="/saison-20262027">S</a>` }, [])),
      SEP_1,
      [
        { path: "/a-2028", startYear: 2028 },
        { path: "/a-2027", startYear: 2027 },
        { path: "/a-1996", startYear: 1996 },
        { path: "/a-1995", startYear: 1995 },
      ],
    );
    expect(archive.seasons.map((s) => s.startYear)).toEqual([2027, 2026, 1996]);

    a5.min = 1996;
    a5.maxAtSep2026 = Math.max(...bySlug.seasons.map((s) => s.startYear));
    a5.slugOutOfRangeRequests = slugOutOfRangeRequests;
    a5.headingsOutOfRangeKept = headingsOutOfRangeKept;
  });

  test("2027-2028 is refused at 23:59:59.999 UTC on 31 August and accepted at midnight on 1 September", async () => {
    const attempt = (now: Date) =>
      expandSeasonIndex(
        [`${FAKE_BASE}/index`],
        `${FAKE_BASE}/index`,
        true,
        injectedHttp(
          indexRouter(
            { "/index": `<a href="/saison-20262027">S</a><a href="/saison-20272028">S</a>` },
            [],
          ),
        ),
        now,
        [],
      );
    const august = await attempt(new Date("2026-08-31T23:59:59.999Z"));
    expect(august.seasons.map((s) => s.season)).toEqual(["2026-2027"]);
    const september = await attempt(new Date("2026-09-01T00:00:00.000Z"));
    expect(september.seasons.map((s) => s.season)).toEqual(["2027-2028", "2026-2027"]);
    a5.maxAtAug2026 = Math.max(...august.seasons.map((s) => s.startYear));
  });

  test("an index with only rejected seasons fails before any calendar request", async () => {
    const api = newApi();
    const requested: string[] = [];
    const router = async (req: Request) => {
      const apiRes = await apiResponse(api, req);
      if (apiRes) return apiRes;
      return indexRouter(
        { "/index": `<a href="/saison-19941995">S</a><a href="/saison-20282029">S</a>` },
        requested,
      )(req);
    };
    const failure = runCaptured(
      ["--local", "--api-url", FAKE_BASE, "--season-index", `${FAKE_BASE}/index`],
      { http: injectedHttp(router) },
    );
    await expect(failure).rejects.toThrow("No season page in supported range 1996-1997 to");
    expect(api.calls).not.toContain("PUT /api/ingest/calendar");
    expect(requested).toEqual(["/index"]);
    a5.noValidSeason = "failed";
    console.log(
      `CHECK A5 ingest min=${a5.min} maxAtSep2026=${a5.maxAtSep2026} maxAtAug2026=${a5.maxAtAug2026} ` +
        `slugOutOfRangeRequests=${a5.slugOutOfRangeRequests} headingsOutOfRangeKept=${a5.headingsOutOfRangeKept} ` +
        `noValidSeason=${a5.noValidSeason}`,
    );
  });
});
