import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ParsedBooklet } from "../src/domain/types.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const meetFixtureText = readFileSync(resolve(__dirname, "fixtures/iss-booklet-meet.txt"), "utf-8");

const INDEX_KEY = "derived/athletes-index.json";
const INGEST_TOKEN = "page-reads-ingest-token";
const SHA_A = "a".repeat(64);

type IndexTuple = [string, string, string | null, string[]];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("Pages read from stored copies", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;

  beforeEach(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("page-reads-aud");
    worker = await createTestWorker({
      ingestToken: INGEST_TOKEN,
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
  });

  afterEach(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  const postIngest = async (
    booklet: ParsedBooklet,
    sha: string,
    options: { version?: string; reread?: boolean } = {},
  ) => {
    await worker.raw.put(`iss_booklet/${sha}.pdf`, "synthetic pdf bytes");
    return worker.fetch("/api/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${INGEST_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: {
          url: `https://www.plongeon.qc.ca/s/${sha.slice(0, 8)}.pdf`,
          sha256: sha,
          fetchedAt: "2026-03-02T16:00:00Z",
          parserVersion: options.version ?? "1.0.0",
        },
        booklet,
        ...(options.reread === undefined ? {} : { reread: options.reread }),
      }),
    });
  };

  const ingestBooklet = async (booklet: ParsedBooklet, sha: string) => {
    expect((await postIngest(booklet, sha)).status).toBe(201);
  };

  const adminPost = async (path: string, body: unknown) => {
    const token = await jwtIssuer.signToken({ email: "owner@example.com" });
    const res = await worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: JSON.stringify(body),
    });
    return res;
  };

  const publish = async (sha: string, published: boolean) => {
    expect((await adminPost(`/admin/api/meets/${sha}/publish`, { published })).status).toBe(200);
  };

  const viewerHeaders = async () => ({
    "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "viewer@example.com" }),
  });

  const dataVersion = async () =>
    (await worker.db.prepare("SELECT version FROM data_version").first<{ version: number }>())
      ?.version;

  const diverIdOf = async (normalized: string) => {
    const row = await worker.db
      .prepare("SELECT diver_id FROM diver_alias WHERE normalized = ?")
      .bind(normalized)
      .first<{ diver_id: string }>();
    expect(row).not.toBeNull();
    return row?.diver_id ?? "";
  };

  const putIndex = (divers: IndexTuple[], version: string) =>
    worker.raw.put(INDEX_KEY, JSON.stringify({ generatedAt: "2000-01-01T00:00:00.000Z", divers }), {
      customMetadata: { version },
    });

  const search = async (q: string) => {
    const res = await worker.fetch(`/api/v1/athletes?q=${encodeURIComponent(q)}`, {
      headers: await viewerHeaders(),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      athletes: { id: string; name: string }[];
      hasMore: boolean;
    };
  };

  const page = async (path: string) => {
    const res = await worker.fetch(path, { headers: await viewerHeaders() });
    expect(res.status).toBe(200);
    return res.text();
  };

  test("search answers from the stored diver index, matching as LIKE did", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const v = await dataVersion();
    const divers: IndexTuple[] = [
      [id(1), "O_BRIEN, Una", "CLUBQ", ["O_BRIEN, UNA"]],
      [id(2), "OXBRIEN, Vera", null, ["OXBRIEN, VERA", "VERA OXBRIEN"]],
    ];
    await putIndex(divers, String(v));

    expect(await search("o_b")).toEqual({
      athletes: [{ id: id(1), name: "O_BRIEN, Una" }],
      hasMore: false,
    });
    expect((await search("brien")).athletes.map((a) => a.id)).toEqual([id(1), id(2)]);
    expect((await search("véra")).athletes.map((a) => a.id)).toEqual([id(2)]);
    expect((await search("o%b")).athletes).toEqual([]);
    const html = await page("/athletes?q=una");
    expect(html).toContain("O_BRIEN, Una");
    expect(html).toContain("CLUBQ");

    await putIndex(divers, "-1");
    expect((await search("brien")).athletes).toEqual([]);
    expect((await worker.raw.head(INDEX_KEY))?.customMetadata?.version).toBe(String(v));
  });

  test("search returns 50 and flags more", async () => {
    const v = await dataVersion();
    const tuples = (count: number): IndexTuple[] =>
      Array.from({ length: count }, (_, i) => {
        const n = i + 1;
        const nn = String(n).padStart(2, "0");
        return [id(n), `ZED, Diver ${nn}`, null, [`ZED, DIVER ${nn}`]];
      });
    await putIndex(tuples(52), String(v));
    const found = await search("zed");
    expect(found.athletes).toHaveLength(50);
    expect(found.athletes[0]?.id).toBe(id(1));
    expect(found.athletes[49]?.id).toBe(id(50));
    expect(found.hasMore).toBe(true);
    const html = await page("/athletes?q=zed");
    expect(html).toContain("ZED, Diver 50");
    expect(html).not.toContain("ZED, Diver 51");

    await putIndex(tuples(50), String(v));
    const fewer = await search("zed");
    expect(fewer.athletes).toHaveLength(50);
    expect(fewer.hasMore).toBe(false);
  });

  test("search follows a write", async () => {
    await ingestBooklet(parseIssBooklet(meetFixtureText), SHA_A);
    await publish(SHA_A, true);
    const alice = await diverIdOf("EXEMPLE, ALICE");
    const ids = async () => (await search("exemple")).athletes.map((a) => a.id);

    expect(await ids()).toContain(alice);
    expect((await adminPost(`/admin/api/divers/${alice}/hide`, {})).status).toBe(200);
    expect(await ids()).not.toContain(alice);
    expect((await adminPost(`/admin/api/divers/${alice}/unhide`, {})).status).toBe(200);
    expect(await ids()).toContain(alice);
  });
});
