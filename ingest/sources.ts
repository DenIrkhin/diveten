import {
  cancelResponseBody,
  type HttpRetryOptions,
  NonRetriableError,
  requestWithRetry,
} from "./http.ts";

// diving.ca pages list every year; `extractPdfLinksFromHtml` keeps their 2025 and 2026 links.
export const DEFAULT_SOURCE_PAGES = [
  "https://www.plongeon.qc.ca/saison-2025-2026",
  "https://diving.ca/international-and-national-event-results/",
  "https://diving.ca/provincial-and-local-events/",
];

export const ALLOWED_HOSTS: Record<string, true> = {
  "plongeon.qc.ca": true,
  "www.plongeon.qc.ca": true,
  "diving.ca": true,
  "www.diving.ca": true,
};

// Plongeon Québec's site runs on Squarespace: every booklet link (`/s/<file>.pdf`) answers 302
// to this file host. A booklet download may follow such a redirect. A source page, a discovered
// link or a first request may never use it: every Squarespace site serves its files there.
const REDIRECT_ONLY_FILE_HOSTS: Record<string, true> = {
  "static1.squarespace.com": true,
};

export function isHostAllowed(hostname: string, allowLoopback = false): boolean {
  const lower = hostname.toLowerCase();
  if (Object.hasOwn(ALLOWED_HOSTS, lower)) return true;
  if (allowLoopback && (lower === "127.0.0.1" || lower === "localhost")) {
    return true;
  }
  return false;
}

export async function extractPdfLinksFromHtml(
  html: string,
  pageUrl: string,
  allowLoopback = false,
): Promise<string[]> {
  const pageObj = new URL(pageUrl);
  const isDivingCa = pageObj.hostname === "diving.ca" || pageObj.hostname === "www.diving.ca";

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

  const results = new Set<string>();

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
      } else {
        if (resolved.protocol === "http:" && isHostAllowed(resolved.hostname, false)) {
          resolved.protocol = "https:";
        }
        if (resolved.protocol !== "https:" || !isHostAllowed(resolved.hostname, false)) {
          continue;
        }
      }

      if (!resolved.pathname.toLowerCase().endsWith(".pdf")) {
        continue;
      }

      if (isDivingCa) {
        // On archive pages, select PDF links whose link path/text identifies 2025 or 2026
        const pathOrText = `${resolved.pathname} ${item.text}`.toLowerCase();
        const matchesYear = /\b(?:2025|2026)\b/.test(pathOrText);
        if (!matchesYear) {
          continue;
        }
      }

      results.add(resolved.href);
    } catch {
      // Ignore invalid URLs
    }
  }

  return Array.from(results);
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
      throw new NonRetriableError(`Refusing non-HTTPS URL in production mode: ${url.href}`);
    }
    const fileHostRedirect =
      isRedirect &&
      allowFileHostRedirects &&
      Object.hasOwn(REDIRECT_ONLY_FILE_HOSTS, url.hostname.toLowerCase());
    if (!isHostAllowed(url.hostname, false) && !fileHostRedirect) {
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
            throw new NonRetriableError(`Redirect status ${res.status} missing Location header`);
          }
          let nextUrlObj: URL;
          try {
            nextUrlObj = new URL(location, currentUrl);
          } catch {
            throw new NonRetriableError(`Invalid redirect Location header: ${location}`);
          }
          validateRequestUrl(nextUrlObj, allowLoopback, true, allowFileHostRedirects);
          return { kind: "redirect", nextUrl: nextUrlObj.href };
        }
        return { kind: "final", value: await consume(res, currentUrl) };
      },
      http,
    );

    if (hop.kind === "final") {
      return hop.value;
    }

    currentUrl = hop.nextUrl;
    redirects++;
  }

  throw new NonRetriableError(`Too many redirects (exceeded ${maxRedirects})`);
}
