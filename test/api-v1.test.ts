import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { API_V1_CALENDAR_SEED, API_V1_SEED, API_V1_IDS as ids } from "./helpers/api-v1-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(__dirname, "../api/v1/fixtures", name), "utf-8"));

const HOSTS = ["diveten.com", "diveten.i-den.click"];

describe("GET /api/v1, the iOS app's API", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let headers: Record<string, string>;
  let suiteStart = 0;

  const get = async (path: string, host?: string): Promise<{ status: number; body: unknown }> => {
    const res = host
      ? await fetch(new URL(path, worker.url), {
          headers: { ...headers, host, "x-forwarded-proto": "https" },
          redirect: "manual",
        })
      : await worker.fetch(path, { headers });
    if (host) expect(res.headers.get("location")).toBeNull();
    return { status: res.status, body: await res.json() };
  };

  beforeAll(async () => {
    suiteStart = Date.now();
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("api-v1-test-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
    });
    for (const statement of API_V1_SEED) await worker.db.prepare(statement).run();
    headers = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
    };
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test.each([
    ["/api/v1/info", "info.json"],
    ["/api/v1/meets", "meets.json"],
    [`/api/v1/meets/${ids.meetA}`, "meet.json"],
    [`/api/v1/meets/${ids.meetA}/events/1`, "event.json"],
    [`/api/v1/meets/${ids.meetA}/events/1/entries/1`, "entry.json"],
    [`/api/v1/meets/${ids.meetB}/events/4/entries/5`, "entry-standings.json"],
    [`/api/v1/meets/${ids.meetB}/events/4`, "event-standings.json"],
    ["/api/v1/athletes?q=le", "athletes-search.json"],
    [
      `/api/v1/athletes/latest?ids=${ids.mergedAlice},${ids.hugo},${ids.hidden},${ids.unknown},not-a-uuid`,
      "athletes-latest.json",
    ],
    [`/api/v1/athletes/${ids.alice}`, "athlete.json"],
    [`/api/v1/athletes/${ids.alice}/personal-bests`, "athlete-bests.json"],
    [`/api/v1/athletes/${ids.alice}/places/${ids.meetA}/1/1`, "athlete-place.json"],
    [`/api/v1/athletes/${ids.alice}/compare/${ids.chloe}`, "compare.json"],
    ["/api/v1/clubs", "clubs.json"],
    [`/api/v1/clubs/${ids.clubX}`, "club.json"],
    // A merged id answers with the kept diver, once; a hidden diver is left out.
    [
      `/api/v1/dives/103B?athlete=${ids.mergedAlice}&athlete=${ids.alice}&athlete=${ids.hidden}`,
      "dive.json",
    ],
  ])("%s answers %s", async (path, name) => {
    const body = fixture(name);
    for (const host of HOSTS) {
      expect(await get(path, host)).toEqual({ status: 200, body });
    }
  });

  test("GET /api/v1/athletes/index answers the stored diver list", async () => {
    const { divers } = fixture("athletes-index.json") as { divers: unknown[] };
    for (const host of HOSTS) {
      const { status, body } = await get("/api/v1/athletes/index", host);
      expect(status).toBe(200);
      const list = body as { generatedAt: string; divers: unknown[] };
      expect(list.divers).toEqual(divers);
      const generatedAt = Date.parse(list.generatedAt);
      expect(generatedAt).toBeGreaterThanOrEqual(suiteStart);
      expect(generatedAt).toBeLessThanOrEqual(Date.now());
    }
  });

  test("the diver list: HEAD has no body, POST gets 405, no token gets 401", async () => {
    const res = await worker.fetch("/api/v1/athletes/index", { headers });
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    await res.body?.cancel();

    const head = await worker.fetch("/api/v1/athletes/index", { method: "HEAD", headers });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");

    const post = await worker.fetch("/api/v1/athletes/index", { method: "POST", headers });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
    expect(await post.json()).toEqual({ error: "method_not_allowed" });

    const anonymous = await worker.fetch("/api/v1/athletes/index");
    expect(anonymous.status).toBe(401);
    await anonymous.body?.cancel();
  });

  test("the calendar is empty before the first calendar ingest, then shows the newest season", async () => {
    const empty = fixture("calendar-empty.json");
    for (const host of HOSTS) {
      expect(await get("/api/v1/calendar", host)).toEqual({ status: 200, body: empty });
    }
    for (const statement of API_V1_CALENDAR_SEED) await worker.db.prepare(statement).run();
    const seeded = fixture("calendar.json");
    for (const host of HOSTS) {
      expect(await get("/api/v1/calendar", host)).toEqual({ status: 200, body: seeded });
    }
  });

  test("a former meet file and a merged diver id answer with the record that was kept", async () => {
    expect(await get(`/api/v1/meets/${ids.formerMeetFile}`)).toEqual({
      status: 200,
      body: fixture("meet.json"),
    });
    expect(await get(`/api/v1/meets/${ids.formerMeetFile}/events/1`)).toEqual({
      status: 200,
      body: fixture("event.json"),
    });
    expect(await get(`/api/v1/athletes/${ids.mergedAlice}`)).toEqual({
      status: 200,
      body: fixture("athlete.json"),
    });
    expect(await get(`/api/v1/athletes/${ids.alice.toUpperCase()}`)).toEqual({
      status: 200,
      body: fixture("athlete.json"),
    });
  });

  test("a comparison needs two different visible divers; a merged id is the kept diver", async () => {
    for (const other of [ids.alice, ids.mergedAlice, ids.hidden, ids.unknown, "not-a-uuid"]) {
      expect(await get(`/api/v1/athletes/${ids.alice}/compare/${other}`)).toEqual({
        status: 404,
        body: fixture("error.json"),
      });
    }
    expect(await get(`/api/v1/athletes/${ids.mergedAlice}/compare/${ids.chloe}`)).toEqual({
      status: 200,
      body: fixture("compare.json"),
    });
  });

  test("the compare pages: pick by name, side by side in French and English, no hidden diver", async () => {
    const page = async (path: string) => {
      const res = await worker.fetch(path, { headers, redirect: "manual" });
      return {
        status: res.status,
        location: res.headers.get("location"),
        html: await res.text(),
      };
    };
    const base = `/athletes/${ids.alice}/compare`;

    expect((await page(`/athletes/${ids.alice}`)).html).toContain(`href="${base}"`);
    const pick = await page(`${base}?q=le`);
    expect(pick.html).toContain(`href="${base}/${ids.chloe}"`);
    expect(pick.html).not.toContain(`href="${base}/${ids.alice}"`);
    expect((await page(`${base}?q=cach`)).html).not.toContain(ids.hidden);

    const fr = await page(`${base}/${ids.chloe}?lang=fr`);
    expect(fr.status).toBe(200);
    expect(fr.html).toContain("Meilleurs de la saison · Saison 2025-2026");
    expect(fr.html).toContain("Compétitions communes");
    // Chloé's only total comes from the standings: no dives, so a dash beside Alice's.
    expect(fr.html).toContain("Aucun résultat");
    expect(fr.html).toContain(`href="/meets/${ids.meetA}/1/1"`);
    expect(fr.html).not.toContain("CACHÉ");
    expect(fr.html).not.toContain("Brouillon");
    const en = await page(`${base}/${ids.chloe}?lang=en`);
    expect(en.html).toContain("Meets they both dived in");
    expect(en.html).toContain("Gold: 1 · Silver: 0 · Bronze: 0");

    expect(await page(`${base}/${ids.alice}`)).toMatchObject({ status: 302, location: base });
    expect(await page(`/athletes/${ids.mergedAlice}/compare/${ids.chloe}`)).toMatchObject({
      status: 302,
      location: `${base}/${ids.chloe}`,
    });
    for (const id of [ids.hidden, ids.unknown]) {
      expect((await page(`${base}/${id}`)).status).toBe(404);
      expect((await page(`/athletes/${id}/compare`)).status).toBe(404);
    }
  });

  test("a team dive names its divers by their 1-based place in the entry", async () => {
    const { status, body } = await get(`/api/v1/meets/${ids.meetA}/events/2/entries/1`);
    expect(status).toBe(200);
    const reply = body as {
      entry: { divers: Array<{ name: string }> };
      dives: Array<{ diverPositions: number[] | null }>;
    };
    expect(reply.entry.divers.map((d) => d.name)).toEqual(["LANCTÔT, Hugo", "BOISJOLI, Zoé"]);
    expect(reply.dives.map((d) => d.diverPositions)).toEqual([[2]]);
  });

  test("a diver's record on a dive leaves out synchro dives and dives not performed", async () => {
    for (const [code, athlete] of [
      // Hugo and Zoé's synchro dive; Alice's dive marked not performed.
      ["5231D", ids.zoe],
      ["201C", ids.alice],
    ]) {
      const { body } = await get(`/api/v1/dives/${code}?athlete=${athlete}`);
      expect(body).toMatchObject({
        athletes: [{ count: 0, best: null, average: null, heights: [] }],
      });
    }
  });

  test("a diver's record on a dive leaves out a team dive done in synchro", async () => {
    await worker.db
      .prepare(
        `INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
         VALUES ('en-a2-1', 9, '405C', NULL, '[0,1]', 2.7, '[6,6,6]', NULL, 48.6, 84.6, 1, 1, 'ok')`,
      )
      .run();
    // The same rows under a team event, where two names on a dive are a pair.
    await worker.db.prepare("UPDATE event SET apparatus = 'team' WHERE id = 'ev-a2'").run();
    try {
      const { body } = await get(`/api/v1/dives/405C?athlete=${ids.zoe}`);
      expect(body).toMatchObject({ athletes: [{ count: 0 }] });
    } finally {
      await worker.db.prepare("UPDATE event SET apparatus = 'synchro_3m' WHERE id = 'ev-a2'").run();
      await worker.db.prepare("DELETE FROM dive WHERE code = '405C'").run();
    }
  });

  test("a diver with no result in a published meet is not named on a dive", async () => {
    await worker.db.prepare("UPDATE meet SET published = 0 WHERE id = 'meet-b'").run();
    await worker.db.prepare("UPDATE meet SET published = 0 WHERE id = 'meet-a'").run();
    try {
      // Alice's results are all in those two meets.
      const { body } = await get(`/api/v1/dives/103B?athlete=${ids.alice}`);
      expect(body).toMatchObject({ athletes: [] });
    } finally {
      await worker.db
        .prepare("UPDATE meet SET published = 1 WHERE id IN ('meet-a','meet-b')")
        .run();
    }
  });

  test("unpublished meets, hidden divers, unknown ids and unknown paths answer not_found", async () => {
    const paths = [
      `/api/v1/meets/${ids.unpublishedMeet}`,
      `/api/v1/meets/${ids.meetA}/events/99`,
      // The hidden diver's ranked entry.
      `/api/v1/meets/${ids.meetA}/events/1/entries/4`,
      `/api/v1/athletes/${ids.hidden}`,
      `/api/v1/athletes/${ids.unknown}`,
      "/api/v1/athletes/not-a-uuid",
      "/api/v1/dives/abc",
      "/api/v1/dives/%E0",
      `/api/v1/clubs/${ids.unknown}`,
      "/api/v1/meets/not-a-slug",
      "/api/v1/meets/",
      "/api/v1/nope",
      "/api/v1",
    ];
    for (const path of paths) {
      expect({ path, ...(await get(path)) }).toEqual({
        path,
        status: 404,
        body: fixture("error.json"),
      });
    }
    expect(await get("/api/v1/athletes?q=l")).toEqual({
      status: 200,
      body: { athletes: [], hasMore: false },
    });
  });

  test("replies are private JSON; HEAD has no body; other methods and bad tokens are refused", async () => {
    const res = await worker.fetch("/api/v1/meets", { headers });
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    await res.body?.cancel();

    const head = await worker.fetch("/api/v1/meets", { method: "HEAD", headers });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");

    const post = await worker.fetch("/api/v1/meets", { method: "POST", headers });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
    expect(await post.json()).toEqual({ error: "method_not_allowed" });

    const anonymous = await worker.fetch("/api/v1/meets");
    expect(anonymous.status).toBe(401);
    await anonymous.body?.cancel();

    const otherApp = await worker.fetch("/api/v1/meets", {
      headers: { "cf-access-jwt-assertion": await jwtIssuer.signToken({ aud: "another-app" }) },
    });
    expect(otherApp.status).toBe(401);
    await otherApp.body?.cancel();
  });

  test("app-sign-in hands the Access token to the app's URL scheme; a bad state gets 400", async () => {
    const state = "0123456789abcdef".repeat(4);
    const signIn = (query: string, init: RequestInit = { headers }) =>
      worker.fetch(`/api/v1/app-sign-in${query}`, { ...init, redirect: "manual" });

    const res = await signIn(`?state=${state}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `diveten://signed-in?state=${state}&token=${headers["cf-access-jwt-assertion"]}`,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    await res.body?.cancel();

    const badQueries = [
      "",
      "?state=",
      `?state=${state.toUpperCase()}`,
      `?state=${state.slice(1)}`,
      `?state=${state}0`,
      `?state=${"g".repeat(64)}`,
    ];
    for (const query of badQueries) {
      const bad = await signIn(query);
      expect({ query, status: bad.status, body: await bad.json() }).toEqual({
        query,
        status: 400,
        body: { error: "bad_state" },
      });
    }

    const anonymous = await signIn(`?state=${state}`, {});
    expect(anonymous.status).toBe(401);
    await anonymous.body?.cancel();
  });
});

describe("GET /api/v1 without the Access settings", () => {
  test("answers 503", async () => {
    const worker = await createTestWorker({});
    try {
      const res = await worker.fetch("/api/v1/info");
      expect(res.status).toBe(503);
      await res.body?.cancel();
    } finally {
      await worker.dispose();
    }
  });
});
