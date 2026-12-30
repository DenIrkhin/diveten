import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DPC_MEETS_PER_RUN } from "../ingest/dpc.ts";
import { runIngest } from "../ingest/index.ts";
import { DPC_MEETS, type DpcMeet } from "../src/ingest/dpc-meets.ts";
import { createTestWorker, resetWorkerBundleCache, type TestWorker } from "./helpers/worker.ts";

/** Made-up pages shaped like the federation's results database. */
const page = (name: string) =>
  readFileSync(resolve(__dirname, `fixtures/dpc/${name}.html`), "utf8");
/** The database serves windows-1252. */
const served = (html: string) =>
  new Response(Buffer.from(html, "latin1"), { headers: { "content-type": "text/html" } });

const EMPTY_LIST = page("meet").replace(/<tr bgcolor='#9CC5E0'>[\s\S]*<\/tr>/, "");
const MEET: DpcMeet = [700, 9001, "2024-03-01"];
const EMPTY_MEET: DpcMeet = [701, 9002, "2024-02-01"];
const OLD_MEET: DpcMeet = [12, 40, "1995-05-01"];
/** A meet whose one event page is gone. */
const BROKEN_MEET: DpcMeet = [702, 9003, "2024-04-01"];
const BROKEN_LIST = page("meet").replace("id=11", "id=13");

test("no database meet is listed twice: one event list under two numbers would be read every night", () => {
  const ids = DPC_MEETS.map(([, id]) => id);
  expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
});

describe("results database ingest", () => {
  let worker: TestWorker;
  let server: ReturnType<typeof Bun.serve>;
  /** Database pages asked for, as `page?query`. */
  let asked: string[];
  let listStatus: number;
  /** The database answers no event page: the request hangs until its caller gives up. */
  let hangEventPages: boolean;
  let origToken: string | undefined;
  const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic\n%%EOF");
  const pdfSha = new Bun.CryptoHasher("sha256").update(pdfBytes).digest("hex");

  beforeEach(async () => {
    resetWorkerBundleCache();
    worker = await createTestWorker({ ingestToken: "test-token" });
    asked = [];
    listStatus = 200;
    hangEventPages = false;
    origToken = process.env.INGEST_TOKEN;
    process.env.INGEST_TOKEN = "test-token";
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.startsWith("/api/")) {
          const res = await worker.fetch(url.pathname + url.search, {
            method: req.method,
            headers: Object.fromEntries(req.headers),
            body: req.method === "GET" ? undefined : new Uint8Array(await req.arrayBuffer()),
          });
          // One booklet the store already holds, so the booklet pass has nothing to convert.
          if (url.pathname === "/api/ingest/state") {
            const state = (await res.json()) as { files: unknown[] };
            state.files.push({
              sha256: pdfSha,
              url: `http://127.0.0.1:${server.port}/test.pdf`,
              parser_version: "99.0.0",
            });
            return Response.json(state);
          }
          return new Response(await res.arrayBuffer(), res);
        }
        if (url.pathname === "/source-page") {
          return new Response(`<a href="/test.pdf">PDF</a>`, {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/test.pdf") return new Response(pdfBytes);
        asked.push(url.pathname.slice("/dpc/".length) + url.search);
        if (url.pathname === "/dpc/mresults.asp") {
          if (listStatus !== 200) return new Response("Forbidden", { status: listStatus });
          const meet = url.searchParams.get("meet");
          if (meet === "702") return served(BROKEN_LIST);
          return served(meet === "700" ? page("meet") : EMPTY_LIST);
        }
        const id = url.searchParams.get("id");
        if (id === "13") return new Response("Not Found", { status: 404 });
        if (hangEventPages) {
          await new Promise((gone) => req.signal.addEventListener("abort", gone, { once: true }));
        }
        return served(page(id === "11" ? "final" : "synchro"));
      },
    });
  });

  afterEach(async () => {
    server.stop(true);
    await worker.dispose();
    if (origToken !== undefined) process.env.INGEST_TOKEN = origToken;
    else delete process.env.INGEST_TOKEN;
  });

  const ingest = (dpcMeets: DpcMeet[], ...extra: string[]) => {
    const origin = `http://127.0.0.1:${server.port}`;
    return runIngest(
      [
        "--local",
        "--api-url",
        origin,
        "--source-page",
        `${origin}/source-page`,
        "--dpc-base",
        `${origin}/dpc/`,
        ...extra,
      ],
      { dpcMeets, http: { retryDelaysMs: [1], sleep: async () => {} } },
    );
  };

  const rows = async (query: string) => (await worker.db.prepare(query).all()).results;

  test("stores a listed meet once, ranked by total, and never asks for its pages again", async () => {
    const first = await ingest([MEET, EMPTY_MEET, OLD_MEET]);
    expect([first.ingested, first.unsupported, first.failed]).toEqual([1, 1, 0]);
    // The id goes out padded to 10 characters; a meet before the first season is never asked for.
    expect(asked).toEqual([
      "mresults.asp?id=%20%20%20%20%20%209001&meet=700",
      "vresults.asp?meetnum=%20%20%20%20%20%209001&refnum=%20%20%20%20%20%209101&id=11",
      "vresults.asp?meetnum=%20%20%20%20%20%209001&refnum=%20%20%20%20%20%209102&id=12",
      "mresults.asp?id=%20%20%20%20%20%209002&meet=701",
    ]);

    expect(await rows("SELECT name, venue, start_date, end_date, province FROM meet")).toEqual([
      {
        name: "Coupe Fictive 2024",
        venue: "Victoria, BC",
        start_date: "2024-03-01",
        end_date: "2024-03-03",
        province: "BC",
      },
    ]);
    expect(
      await rows("SELECT sex, age_group, apparatus, round FROM event ORDER BY source_ordinal"),
    ).toEqual([
      { sex: "M", age_group: "A", apparatus: "1m", round: "final" },
      { sex: "F", age_group: "Open", apparatus: "synchro_3m", round: null },
    ]);
    expect(
      await rows(
        `SELECT en.rank, ed.raw_name, en.total, en.carried_total FROM entry en
         JOIN entry_diver ed ON ed.entry_id = en.id JOIN event ev ON ev.id = en.event_id
         ORDER BY ev.source_ordinal, en.source_ordinal, ed.position`,
      ),
    ).toEqual([
      { rank: 1, raw_name: "EXEMPLE-CROQUIS, Jean Paul", total: 150, carried_total: 100 },
      { rank: 2, raw_name: "ESSAI, Éloi", total: 100.4, carried_total: 68 },
      { rank: 2, raw_name: "GABARIT, Noé", total: 100.4, carried_total: 75.05 },
      { rank: 1, raw_name: "ESSAI, Anne", total: 82.2, carried_total: null },
      { rank: 1, raw_name: "EXEMPLE, Marie-Ève", total: 82.2, carried_total: null },
    ]);
    // `90` is 9.0 and `00` a dive not performed; no page prints judge marks.
    expect(
      await rows(
        `SELECT d.code, d.points, d.running_total, d.performed, d.scores, d.check_status
         FROM dive d JOIN entry_diver ed ON ed.entry_id = d.entry_id
         WHERE ed.raw_name = 'ESSAI, Éloi' ORDER BY d.round_no`,
      ),
    ).toEqual(
      [
        ["101B", 23.4, 91.4, 1],
        ["201C", 9, 100.4, 1],
        ["5132D", 0, 100.4, 0],
      ].map(([code, points, running_total, performed]) => ({
        code,
        points,
        running_total,
        performed,
        scores: "[]",
        check_status: "skipped",
      })),
    );

    asked = [];
    const second = await ingest([MEET]);
    expect([second.ingested, second.failed, asked]).toEqual([0, 0, []]);

    // A parser bump reads the meet again from the stored pages, not from the site.
    await worker.db.prepare("UPDATE source_file SET parser_version = '1.0.0'").run();
    const reread = await ingest([MEET], "--reread");
    expect([reread.ingested, reread.failed, asked]).toEqual([1, 0, []]);
  });

  test("a meet with a gone page fails alone: the next one is still read", async () => {
    const summary = await ingest([BROKEN_MEET, MEET]);
    expect([summary.ingested, summary.failed]).toEqual([1, 1]);
  });

  test("meets over the number a run reads count as deferred: the daytime run goes by it", async () => {
    const meets = Array.from(
      { length: DPC_MEETS_PER_RUN + 1 },
      (_, at): DpcMeet => [702, 9100 + at, "2024-04-01"],
    );
    const summary = await ingest(meets);
    expect([summary.failed, summary.deferred]).toEqual([DPC_MEETS_PER_RUN, 1]);
  });

  test("starts no meet once the pass's time is up, and still ends with its summary", async () => {
    const summary = await ingest([MEET, EMPTY_MEET], "--max-seconds", "0");
    expect([summary.ingested, summary.failed, summary.deferred, asked]).toEqual([0, 0, 2, []]);
  });

  test("drops a meet still being read when the time is up: nothing of it is stored", async () => {
    hangEventPages = true;
    // The limit is read from the real clock: three seconds cover the loopback requests before it.
    const summary = await ingest([MEET], "--max-seconds", "3");
    expect([summary.ingested, summary.failed, summary.deferred]).toEqual([0, 0, 1]);
    expect(asked.length).toBeGreaterThan(0);
    expect(await rows("SELECT id FROM meet")).toEqual([]);
  });

  test("stops asking the database after a refusal", async () => {
    listStatus = 403;
    const summary = await ingest([MEET, EMPTY_MEET]);
    expect([summary.ingested, summary.failed, asked.length]).toEqual([0, 1, 1]);
  });
});
