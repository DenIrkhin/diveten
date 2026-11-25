import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseFrenchDateRange, parseSeasonCalendar } from "../ingest/calendar.ts";
import {
  BOOKLET_ROW_CEILING,
  CALENDAR_ROW_CEILING,
  discoverPdfs,
  downloadPdf,
  expandSeasonIndex,
  extractTextFromPdf,
  type IngestRunSummary,
  OversizedTextError,
  parseCliArgs,
  problemsLogLine,
  runIngest,
} from "../ingest/index.ts";
import {
  extractPdfLinksFromHtml,
  fetchWithBoundedRedirects,
  isHostAllowed,
} from "../ingest/sources.ts";
import { formatReportOutcomeAndSummary, parseIngestStdout } from "../scripts/nightly.ts";
import { BOOKLET_PARSER_VERSION } from "../src/ingest/booklet.ts";
import { DAILY_INGEST_ROW_BUDGET } from "../src/ingest/budget.ts";
import { DEFAULT_SOURCE_PAGES, SEASON_INDEX_PAGE } from "../src/ingest/source-pages.ts";
import type { CalendarEntry, IngestStateResponse } from "../src/ingest/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import { createTestWorker, resetWorkerBundleCache } from "./helpers/worker.ts";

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

  test("archive year selection on diving.ca keeps links from 2010 on", async () => {
    const html = `
      <html>
        <body>
          <!-- 2026 in pathname -->
          <a href="/wp-content/uploads/2026/02/provincial.pdf">Provincial Results</a>
          <!-- 2025 in anchor text -->
          <a href="/files/championship.pdf">Championnat 2025</a>
          <!-- 2024: kept from the 2023-24 season on -->
          <a href="/wp-content/uploads/2024/03/old.pdf">Old 2024 Meet</a>
          <!-- 2022: kept from the 2010-11 season on -->
          <a href="/wp-content/uploads/2022/05/older.pdf">Old 2022 Meet</a>
          <!-- 2010: kept -->
          <a href="/wp-content/uploads/2010/11/first.pdf">First 2010 Meet</a>
          <!-- 2009: skipped -->
          <a href="/wp-content/uploads/2009/06/oldest.pdf">Old 2009 Meet</a>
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
    ]);

    const later = await extractPdfLinksFromHtml(
      `<a href="/files/worlds.pdf">Mondiaux 2027</a><a href="/uploads/2009/old.pdf">Old</a>`,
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
            headers: { location: "https://worldaquatics.com/forbidden.pdf" },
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
    await expect(
      fetchWithBoundedRedirects(
        `http://127.0.0.1:${server.port}/redirect-to-external`,
        async (res) => res.text(),
        true,
      ),
    ).rejects.toThrow("Redirect target disallowed");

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
    ).rejects.toThrow("Refusing non-HTTPS URL in production mode");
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
      ).rejects.toThrow("Redirect target disallowed: static1.squarespace.com");

      // 4. A booklet redirect to any other host still fails.
      await expect(
        downloadPdf(
          "https://www.plongeon.qc.ca/s/Ailleurs.pdf",
          join(tempDir, "ailleurs.pdf"),
          false,
        ),
      ).rejects.toThrow("Redirect target disallowed: files.example.com");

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
        "Redirect target disallowed: files.example.com",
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
        [
          "--api-url",
          "https://diveten.i-den.click",
          "--source-page",
          "http://plongeon.qc.ca/results",
        ],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Refusing non-HTTPS source page in production mode");

    expect(() =>
      parseCliArgs(
        [
          "--api-url",
          "https://diveten.i-den.click",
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
          "https://diveten.i-den.click",
          "--source-page",
          "https://static1.squarespace.com/static/fictif/t/fictif/3/saison.html",
        ],
        { INGEST_TOKEN: "tok" },
      ),
    ).toThrow("Refusing non-approved source page host in production mode");

    const prodParsed = parseCliArgs(["--api-url", "https://diveten.i-den.click"], {
      INGEST_TOKEN: "tok",
    });
    expect(prodParsed.local).toBe(false);
    expect(prodParsed.apiUrl).toBe("https://diveten.i-den.click");
    // With no --source-page, the nightly expands the results index and reads both diving.ca pages.
    expect(prodParsed.sourcePages).toEqual(DEFAULT_SOURCE_PAGES);
    expect(prodParsed.seasonIndex).toBe(SEASON_INDEX_PAGE);

    // A production --source-page alone reads that page and expands no index.
    const prodSingle = parseCliArgs(
      [
        "--api-url",
        "https://diveten.i-den.click",
        "--source-page",
        "https://www.plongeon.qc.ca/saison-2025-2026",
      ],
      { INGEST_TOKEN: "tok" },
    );
    expect(prodSingle.seasonIndex).toBeNull();
    expect(prodSingle.sourcePages).toEqual(["https://www.plongeon.qc.ca/saison-2025-2026"]);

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
      2025,
    );
    expect(seasons.map((s) => s.startYear)).toEqual([2027, 2026, 2025]);
    expect(seasons.map((s) => s.season)).toEqual(["2027-2028", "2026-2027", "2025-2026"]);
    expect(pages).toEqual([
      `${base}/saison-nouvelle`,
      `${base}/saison-20262027-copie`,
      `${base}/saison-2025-2026`,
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
      { path: "/saison-20092010", startYear: 2009 },
    ];
    const { pages, seasons } = await expandSeasonIndex(
      [`${base}/index`],
      `${base}/index`,
      true,
      undefined,
      2010,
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
      expect(errSpy).toHaveBeenCalledWith(
        `Archive season page gone: HTTP 404 from ${base}/saison-20102011`,
      );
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
            `<a href="/saison-20212022">2021-2022</a><a href="/saison-20222023">2022-2023</a>`,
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
    await expect(expandSeasonIndex([index], index, true, undefined, 2023)).rejects.toThrow(
      "No season page from 2023-2024",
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
          { http: { retryDelaysMs: [1, 1] } },
        ),
      ).rejects.toThrow("Fresh-state request failed: HTTP 500");
    } finally {
      if (origEnv !== undefined) process.env.INGEST_TOKEN = origEnv;
      else delete process.env.INGEST_TOKEN;
    }
  });

  test("runIngest marks its fresh-state read, and rejects when candidate POST returns non-2xx", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic\n%%EOF");
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(pdfBytes);
    const pdfSha = hasher.digest("hex").toLowerCase();

    let stateCallCount = 0;
    const stateSteps: Array<string | null> = [];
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
          stateSteps.push(req.headers.get("x-diveten-ingest-step"));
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
          { http: { retryDelaysMs: [1, 1] } },
        ),
      ).rejects.toThrow("Candidate POST failed: HTTP 500");
      expect(stateSteps).toEqual([null, "reconcile"]);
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
      expect(logged).toHaveLength(3);
      expect(JSON.parse(logged[0])).toMatchObject({
        kind: "booklet",
        sha256: pdfSha,
        problems: 0,
        operation: "inserted",
      });
      expect(JSON.parse(logged[0]).rowsWritten).toBeGreaterThan(0);
      expect(JSON.parse(logged[1])).toMatchObject({ kind: "candidates", inserted: 1 });
      expect(logged[2]).toBe(JSON.stringify(summary));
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
    expect(lines).toHaveLength(3);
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
    const candidateLine = JSON.parse(lines[1]) as { kind: string; inserted: number };
    expect(candidateLine.kind).toBe("candidates");
    expect(candidateLine.inserted).toBe(1);
    const summaryLine = JSON.parse(lines[2]) as {
      ingested: number;
      failed: number;
      candidatesInserted: number;
    };
    expect(summaryLine.ingested).toBe(1);
    expect(summaryLine.failed).toBe(1);
    expect(summaryLine.candidatesInserted).toBe(1);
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
    expect(candidatePosts).toBe(1);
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
      outOfSeason: 0,
      deferred: 0,
      failed: 0,
      candidatesInserted: 0,
      rowsWritten: 0,
      workerBudgetRefused: false,
      workerDeferredBooklets: 0,
    });
    expect(candidatePosts).toBe(1);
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
            "INSERT INTO ingest_write_budget (utc_date, rows_written) VALUES (?1, 500000) " +
              "ON CONFLICT(utc_date) DO UPDATE SET rows_written = 500000",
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
          "INSERT INTO ingest_write_budget (utc_date, rows_written) VALUES (?1, 500000) " +
            "ON CONFLICT(utc_date) DO UPDATE SET rows_written = 500000",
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

    test("booklets dated before 1 September 2010 are read but never stored", async () => {
      const printemps = booklet("Printemps", "2010-08-15", "2010-08-16");
      const rentree = booklet("Rentree", "2010-09-01", "2010-09-02");
      const automne = booklet("Automne", "2010-09-02", "2010-09-03");
      const sansDate = booklet("Sans date", "", "");
      expect(parseIssBooklet(printemps.text).meet.startDate).toBe("2010-08-15");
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
    expect(DAILY_INGEST_ROW_BUDGET).toBe(500_000);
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
});
