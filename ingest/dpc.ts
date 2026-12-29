// Reads one meet of the database at integratedsports.net: its event list, then each event page, one
// request at a time. robots.txt there closes only `/oca/`.

import { DPC_CONTENT_BEGIN, DPC_CONTENT_END, DPC_EVENT_TABLE } from "../src/parsers/dpc-results.ts";
import {
  type HttpRetryOptions,
  IntakeLimitError,
  MAX_HTML_BYTES,
  NonRetriableError,
  readCappedBytes,
  requestWithRetry,
} from "./http.ts";

/** Meets with events one run reads at most: about half an hour of requests inside the nightly's 90. */
export const DPC_MEETS_PER_RUN = 30;
/** D1 rows the booklets listed outside Ontario leave free for each of those meets. */
export const DPC_MEET_ROWS = 6_000;
/** Pause before every request to the database after a run's first. */
export const DPC_REQUEST_INTERVAL_MS = 2_000;
// The host drops about one connection in ten, so a request gives up sooner and gets one try more
// than other sources. A page normally answers within a second.
const DPC_TIMEOUT_MS = 10_000;
const DPC_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 45_000];
const USER_AGENT = "DiveTen-ingest (+https://github.com/DenIrkhin/diveten)";

const EVENT_LINK = /href='(vresults\.asp\?[^']*)'/g;

/** A page's content part; a page without it, or another kind of page, throws. */
async function fetchContent(
  url: string,
  expected: string,
  http: HttpRetryOptions | undefined,
): Promise<string> {
  const { hostname } = new URL(url);
  return requestWithRetry(
    url,
    // No redirect is followed: the database answers its own pages or nothing.
    { redirect: "manual", headers: { "user-agent": USER_AGENT } },
    async (res) => {
      if (res.status !== 200) {
        throw new NonRetriableError(`Database request to ${hostname}: HTTP ${res.status}`);
      }
      const bytes = await readCappedBytes(
        res,
        MAX_HTML_BYTES,
        () =>
          new IntakeLimitError(
            "html-bytes",
            `Database page from ${hostname} is over ${MAX_HTML_BYTES} bytes`,
          ),
      );
      const html = new TextDecoder("windows-1252").decode(bytes);
      const start = html.indexOf(DPC_CONTENT_BEGIN);
      const end = html.indexOf(DPC_CONTENT_END, start);
      const content = start === -1 || end === -1 ? "" : html.slice(start, end);
      if (!content.includes(expected)) {
        throw new NonRetriableError(`Database page from ${hostname} is not a results page`);
      }
      return content;
    },
    { timeoutMs: DPC_TIMEOUT_MS, retryDelaysMs: DPC_RETRY_DELAYS_MS, ...http, safeUrl: hostname },
  );
}

/**
 * A reader of meets that pauses between all its requests. It returns a meet's bundle: the content
 * of its event pages in the meet page's order, empty when the meet page lists no event.
 */
export function dpcMeetReader(http?: HttpRetryOptions): (meetUrl: string) => Promise<string> {
  const sleep = http?.sleep ?? ((ms: number) => Bun.sleep(ms));
  let requested = false;
  const content = async (url: string, expected: string): Promise<string> => {
    if (requested) await sleep(DPC_REQUEST_INTERVAL_MS, http?.signal);
    requested = true;
    return fetchContent(url, expected, http);
  };
  return async (meetUrl) => {
    const list = await content(meetUrl, "<b>Event</b>");
    let bundle = "";
    for (const [, href] of list.matchAll(EVENT_LINK)) {
      // Ids are padded with spaces, which must reach the server as they are.
      const eventUrl = new URL(href.replaceAll(" ", "%20"), meetUrl).href;
      bundle += `${await content(eventUrl, DPC_EVENT_TABLE)}\n`;
    }
    return bundle;
  };
}
