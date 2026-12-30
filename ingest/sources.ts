import { FIRST_SEASON_START_YEAR, LISTED_BOOKLETS } from "../src/ingest/source-pages.ts";
import {
  cancelResponseBody,
  type FetchLike,
  type HttpRetryOptions,
  IntakeLimitError,
  MAX_PDF_LINKS_PER_PAGE,
  MAX_SEASON_LINKS,
  NonRetriableError,
  requestWithRetry,
} from "./http.ts";

export const ALLOWED_HOSTS: Record<string, true> = {
  "plongeon.qc.ca": true,
  "www.plongeon.qc.ca": true,
  "diving.ca": true,
  "www.diving.ca": true,
};

// Plongeon Québec's site runs on Squarespace: every booklet link (`/s/<file>.pdf`) answers 302
// to this file host. A booklet download may follow such a redirect. A source page, a discovered
// link or a first request may never use it, except a Plongeon Québec file (`isPlongeonQuebecFile`):
// every Squarespace site serves its files there.
const REDIRECT_ONLY_FILE_HOSTS: Record<string, true> = {
  "static1.squarespace.com": true,
};

// Plongeon Québec's own Squarespace site id: its `/s/` links redirect to
// `static1.squarespace.com/static/<this id>/t/<file id>/<ms>/<name>`, and its 2014-15 season page
// links 17 booklets straight at that path, on `static1` and on the older `static` host. The file
// host answers 404 to a file asked under another site's id, so such a path holds a file Plongeon
// Québec uploaded.
const PLONGEON_QUEBEC_FILE_PATH =
  /^\/static\/533f0549e4b0a3ebd0e568a2\/t\/[0-9a-f]{24}\/\d+\/[^/]+\.(?:pdf|xlsx|docx)$/i;

/** A link to an Excel workbook or a Word document. */
export const OFFICE_FILE = /\.(?:xlsx|docx)$/i;
// Sites link registration workbooks too: a workbook or document is read only when its link names
// results (`Results`, `Résultats`, however the accent is encoded).
const NAMES_RESULTS = /res[uy]lt/i;
const SQUARESPACE_FILE_HOSTS: Record<string, true> = {
  "static.squarespace.com": true,
  "static1.squarespace.com": true,
};

const LISTED_BOOKLET_URLS: ReadonlySet<string> = new Set(LISTED_BOOKLETS);

/** A file Plongeon Québec stored on Squarespace's file host. */
function isPlongeonQuebecFile(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    Object.hasOwn(SQUARESPACE_FILE_HOSTS, url.hostname.toLowerCase()) &&
    PLONGEON_QUEBEC_FILE_PATH.test(url.pathname)
  );
}

export function isHostAllowed(hostname: string, allowLoopback = false): boolean {
  const lower = hostname.toLowerCase();
  if (Object.hasOwn(ALLOWED_HOSTS, lower)) return true;
  if (allowLoopback && (lower === "127.0.0.1" || lower === "localhost")) {
    return true;
  }
  return false;
}

/** The largest 4-digit year a string names, or null. */
function newestYearNamed(s: string): number | null {
  let newest: number | null = null;
  for (const m of s.toLowerCase().matchAll(/\b(\d{4})\b/g)) {
    const y = Number(m[1]);
    if (newest === null || y > newest) newest = y;
  }
  return newest;
}

/**
 * The newest 4-digit year the link's path or anchor text names, over every anchor kept for that
 * URL; null when none.
 */
export interface PdfLink {
  url: string;
  newestYear: number | null;
}

export async function extractPdfLinksFromHtml(
  html: string,
  pageUrl: string,
  allowLoopback = false,
): Promise<PdfLink[]> {
  const pageObj = new URL(pageUrl);
  const isDivingCa = pageObj.hostname === "diving.ca" || pageObj.hostname === "www.diving.ca";
  const isPlongeonQuebecPage =
    pageObj.hostname === "plongeon.qc.ca" || pageObj.hostname === "www.plongeon.qc.ca";

  const rawLinks: Array<{ href: string; text: string }> = [];
  let currentHref = "";
  let currentText = "";

  const rewriter = new HTMLRewriter().on("a", {
    element(el) {
      currentHref = el.getAttribute("href") || "";
      currentText = "";
      el.onEndTag(() => {
        if (currentHref) {
          rawLinks.push({ href: currentHref, text: currentText.trim() });
        }
      });
    },
    text(chunk) {
      currentText += chunk.text;
    },
  });

  await rewriter.transform(new Response(html)).text();

  const results = new Map<string, number | null>();

  for (const item of rawLinks) {
    try {
      const resolved = new URL(item.href, pageUrl);
      resolved.hash = "";

      if (allowLoopback) {
        if (
          resolved.protocol !== "http:" ||
          (resolved.hostname !== "127.0.0.1" && resolved.hostname !== "localhost")
        ) {
          continue;
        }
      } else if (!(isPlongeonQuebecPage && isPlongeonQuebecFile(resolved))) {
        if (resolved.protocol === "http:" && isHostAllowed(resolved.hostname, false)) {
          resolved.protocol = "https:";
        }
        if (resolved.protocol !== "https:" || !isHostAllowed(resolved.hostname, false)) {
          continue;
        }
      }

      if (!resolved.pathname.toLowerCase().endsWith(".pdf")) {
        if (!OFFICE_FILE.test(resolved.pathname)) continue;
        let name = resolved.pathname;
        try {
          name = decodeURIComponent(name);
        } catch {
          // A Latin-1 escape (`R%E9sultats`) is not UTF-8: match the path as it is written.
        }
        if (!NAMES_RESULTS.test(`${name} ${item.text}`.normalize("NFD").replace(/\p{M}/gu, ""))) {
          continue;
        }
      }

      const year = newestYearNamed(`${resolved.pathname} ${item.text}`);

      if (isDivingCa) {
        // On archive pages, keep links whose path or text names a year from the first season on.
        if (year === null || year < FIRST_SEASON_START_YEAR) continue;
      }

      const stored = results.get(resolved.href);
      if (stored === undefined) {
        if (results.size >= MAX_PDF_LINKS_PER_PAGE) {
          throw new IntakeLimitError(
            "page-pdf-links",
            `PDF links exceed ${MAX_PDF_LINKS_PER_PAGE} per page`,
          );
        }
        results.set(resolved.href, year);
      } else if (year !== null && (stored === null || year > stored)) {
        results.set(resolved.href, year);
      }
    } catch (err) {
      if (err instanceof IntakeLimitError) throw err;
      // Ignore invalid URLs
    }
  }

  return Array.from(results, ([url, newestYear]) => ({ url, newestYear }));
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/** Decode the HTML entities a page can hold in text and attribute values. */
export function decodeHtmlEntities(s: string): string {
  return s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+)|#39);/g, (whole, dec, hex, name) => {
    if (whole === "&#39;") return "'";
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
    const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return whole;
    try {
      return String.fromCodePoint(code);
    } catch {
      return whole;
    }
  });
}

/** Every same-host link on a season index whose path contains `saison`, in page order. */
export async function extractSeasonLinksFromHtml(
  html: string,
  indexUrl: string,
  allowLoopback = false,
): Promise<string[]> {
  const indexHost = new URL(indexUrl).hostname;
  const hrefs: string[] = [];
  const rewriter = new HTMLRewriter().on("a", {
    element(el) {
      const href = el.getAttribute("href");
      if (href) hrefs.push(href);
    },
  });
  await rewriter.transform(new Response(html)).text();

  const results = new Set<string>();
  for (const href of hrefs) {
    try {
      const resolved = new URL(decodeHtmlEntities(href), indexUrl);
      resolved.hash = "";
      resolved.search = "";
      if (allowLoopback) {
        if (
          resolved.protocol !== "http:" ||
          (resolved.hostname !== "127.0.0.1" && resolved.hostname !== "localhost")
        ) {
          continue;
        }
      } else {
        if (resolved.protocol === "http:" && isHostAllowed(resolved.hostname, false)) {
          resolved.protocol = "https:";
        }
        if (resolved.protocol !== "https:" || !isHostAllowed(resolved.hostname, false)) {
          continue;
        }
      }
      if (resolved.hostname !== indexHost) continue;
      if (!resolved.pathname.toLowerCase().includes("saison")) continue;
      if (!results.has(resolved.href)) {
        if (results.size >= MAX_SEASON_LINKS) {
          throw new IntakeLimitError(
            "season-links",
            `Season links exceed ${MAX_SEASON_LINKS} per index`,
          );
        }
        results.add(resolved.href);
      }
    } catch (err) {
      if (err instanceof IntakeLimitError) throw err;
      // Ignore invalid URLs
    }
  }
  return Array.from(results);
}

/** The season start year in a slug: `/saison-20262027-copie` gives 2026. */
export function seasonStartYearFromPath(pathname: string): number | null {
  const m = /(\d{4})-?(\d{4})/.exec(pathname);
  if (!m) return null;
  const first = Number(m[1]);
  return Number(m[2]) === first + 1 ? first : null;
}

/** The season start year in the page's first `<h1>` (`SAISON 2027-2028`). */
export async function seasonStartYearFromHtml(html: string): Promise<number | null> {
  let text = "";
  let seen = false;
  let open = false;
  const rewriter = new HTMLRewriter().on("h1", {
    element(el) {
      if (seen) return;
      seen = true;
      open = true;
      el.onEndTag(() => {
        open = false;
      });
    },
    text(chunk) {
      if (open) text += chunk.text;
    },
  });
  await rewriter.transform(new Response(html)).text();
  const m = /saison\s+(\d{4})\s*[-–]\s*(\d{4})/i.exec(decodeHtmlEntities(text));
  if (!m) return null;
  const first = Number(m[1]);
  return Number(m[2]) === first + 1 ? first : null;
}

function validateRequestUrl(
  url: URL,
  allowLoopback: boolean,
  isRedirect = false,
  allowFileHostRedirects = false,
): void {
  if (allowLoopback) {
    if (
      url.protocol !== "http:" ||
      (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
    ) {
      throw new NonRetriableError(
        isRedirect
          ? `Redirect target disallowed: ${url.hostname}`
          : `Disallowed host in redirect or request: ${url.hostname}`,
      );
    }
  } else {
    if (url.protocol !== "https:") {
      throw new NonRetriableError(
        `Refusing non-HTTPS source request in production mode: ${url.hostname}`,
      );
    }
    // A booklet download may follow a redirect to the file host, start at a Plongeon Québec file,
    // or start at a listed booklet.
    const bookletFileHost =
      allowFileHostRedirects &&
      (isRedirect
        ? Object.hasOwn(REDIRECT_ONLY_FILE_HOSTS, url.hostname.toLowerCase())
        : isPlongeonQuebecFile(url) || LISTED_BOOKLET_URLS.has(url.href));
    if (!isHostAllowed(url.hostname, false) && !bookletFileHost) {
      throw new NonRetriableError(
        isRedirect
          ? `Redirect target disallowed: ${url.hostname}`
          : `Disallowed host in redirect or request: ${url.hostname}`,
      );
    }
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface RedirectFetchOptions {
  maxRedirects?: number;
  /** A booklet download: may follow a redirect to Squarespace's file host, or start at a Plongeon Québec file there or at a listed booklet. */
  allowFileHostRedirects?: boolean;
  http?: HttpRetryOptions;
}

export async function fetchWithBoundedRedirects<T>(
  urlStr: string,
  consume: (res: Response, finalUrl: string) => Promise<T>,
  allowLoopback = false,
  { maxRedirects = 5, allowFileHostRedirects = false, http }: RedirectFetchOptions = {},
): Promise<T> {
  let currentUrl = urlStr;
  let redirects = 0;

  while (redirects <= maxRedirects) {
    const urlObj = new URL(currentUrl);
    validateRequestUrl(urlObj, allowLoopback, redirects > 0, allowFileHostRedirects);

    const host = urlObj.hostname;
    const baseFetch: FetchLike = http?.fetch ?? globalThis.fetch;
    // A failed request gets a fixed message: a generic fetch exception can quote the URL.
    const hopFetch: FetchLike = async (input, init) => {
      try {
        return await baseFetch(input, init);
      } catch (err) {
        if (init?.signal?.aborted) throw err;
        throw new Error(`Source request to ${host} failed: network error`);
      }
    };

    const hop = await requestWithRetry<
      { kind: "redirect"; nextUrl: string } | { kind: "final"; value: T }
    >(
      currentUrl,
      { redirect: "manual" },
      async (res) => {
        if (REDIRECT_STATUSES.has(res.status)) {
          const location = res.headers.get("location");
          await cancelResponseBody(res);
          if (!location) {
            throw new NonRetriableError(
              `Source redirect from ${host} (HTTP ${res.status}): no Location header`,
            );
          }
          let nextUrlObj: URL;
          try {
            nextUrlObj = new URL(location, currentUrl);
          } catch {
            throw new NonRetriableError(
              `Source redirect from ${host} (HTTP ${res.status}): invalid Location header`,
            );
          }
          try {
            validateRequestUrl(nextUrlObj, allowLoopback, true, allowFileHostRedirects);
          } catch {
            throw new NonRetriableError(
              `Source redirect from ${host} (HTTP ${res.status}): target not allowed`,
            );
          }
          return { kind: "redirect", nextUrl: nextUrlObj.href };
        }
        return { kind: "final", value: await consume(res, currentUrl) };
      },
      { ...http, fetch: hopFetch, safeUrl: host },
    );

    if (hop.kind === "final") {
      return hop.value;
    }

    currentUrl = hop.nextUrl;
    redirects++;
  }

  throw new NonRetriableError(`Too many redirects (exceeded ${maxRedirects})`);
}
