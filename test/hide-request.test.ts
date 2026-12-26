import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const OWNER = "owner@example.com";
const VISIBLE = "00000000-0000-4000-8000-000000000001";
const HIDDEN = "00000000-0000-4000-8000-000000000002";
const MERGED_AWAY = "00000000-0000-4000-8000-000000000009";
const INGEST_TOKEN = "requests-test-ingest-token";

describe("requests a person sends from the app", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let parent: string;
  let owner: string;

  const post = (path: string, token: string, headers: Record<string, string> = {}) =>
    worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        ...headers,
      },
      body: "{}",
    });

  const ask = (id: string, token = parent) => post(`/api/v1/athletes/${id}/hide-request`, token);

  const askRemoval = (token = parent) => post("/api/v1/sign-in-removal", token);

  const answer = async (res: Response) => ({ status: res.status, body: await res.json() });

  const list = async <T>(path: string) => {
    const res = await worker.fetch(path, { headers: { "cf-access-jwt-assertion": owner } });
    expect(res.status).toBe(200);
    return ((await res.json()) as { requests: T[] }).requests;
  };

  const openRequests = () =>
    list<{ id: number; email: string; diverId: string; displayName: string; hidden: boolean }>(
      "/admin/api/hide-requests",
    );

  const removals = () => list<{ id: number; email: string }>("/admin/api/sign-in-removals");

  const adminPost = (path: string) => post(path, owner, { origin: worker.url.origin });

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("hide-request-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: OWNER,
      ingestToken: INGEST_TOKEN,
    });
    parent = await jwtIssuer.signToken({ email: "Parent@Example.com" });
    owner = await jwtIssuer.signToken({ email: OWNER });
  });

  beforeEach(async () => {
    await worker.db.batch([
      worker.db.prepare("DELETE FROM hide_request"),
      worker.db.prepare("DELETE FROM sign_in_removal"),
      worker.db.prepare("DELETE FROM diver_merge"),
      worker.db.prepare("DELETE FROM diver"),
      worker.db.prepare(
        `INSERT INTO diver (id, display_name, sex, hidden) VALUES
           ('${VISIBLE}', 'FICTIF, Alice', 'F', 0), ('${HIDDEN}', 'FICTIF, Hugo', 'M', 1)`,
      ),
      worker.db.prepare(
        `INSERT INTO diver_merge (discarded_id, kept_id) VALUES ('${MERGED_AWAY}', '${VISIBLE}')`,
      ),
    ]);
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test("a request hides nothing and waits for the owner, once per person and profile", async () => {
    expect(await answer(await ask(VISIBLE))).toEqual({
      status: 201,
      body: { status: "received" },
    });
    // The same person again, also under the id merged into this diver and in other letters.
    const again = await jwtIssuer.signToken({ email: "parent@example.com" });
    for (const id of [VISIBLE, MERGED_AWAY, VISIBLE.toUpperCase()]) {
      expect(await answer(await ask(id, again))).toEqual({
        status: 200,
        body: { status: "already" },
      });
    }
    const coach = await jwtIssuer.signToken({ email: "coach@example.com" });
    expect((await ask(VISIBLE, coach)).status).toBe(201);

    expect(await openRequests()).toMatchObject([
      {
        email: "parent@example.com",
        diverId: VISIBLE,
        displayName: "FICTIF, Alice",
        hidden: false,
      },
      { email: "coach@example.com", diverId: VISIBLE },
    ]);
    const diver = await worker.db
      .prepare("SELECT hidden FROM diver WHERE id = ?1")
      .bind(VISIBLE)
      .first<{ hidden: number }>();
    expect(diver?.hidden).toBe(0);
  });

  test("the owner hides with the existing action and closes; asking again stays closed", async () => {
    await ask(VISIBLE);
    const [request] = await openRequests();
    expect((await adminPost(`/admin/api/divers/${VISIBLE}/hide`)).status).toBe(200);
    expect(await openRequests()).toMatchObject([{ id: request.id, hidden: true }]);

    expect((await adminPost(`/admin/api/hide-requests/${request.id}/close`)).status).toBe(200);
    expect(await openRequests()).toEqual([]);
    expect((await adminPost(`/admin/api/hide-requests/${request.id}/close`)).status).toBe(404);
  });

  test("a sign-in removal waits once per person; done erases it and their closed requests", async () => {
    await ask(VISIBLE);
    const coach = await jwtIssuer.signToken({ email: "coach@example.com" });
    await ask(VISIBLE, coach);
    const [mine] = await openRequests();
    await adminPost(`/admin/api/hide-requests/${mine.id}/close`);

    expect(await answer(await askRemoval())).toEqual({ status: 201, body: { status: "received" } });
    const again = await jwtIssuer.signToken({ email: "parent@example.com" });
    expect(await answer(await askRemoval(again))).toEqual({
      status: 200,
      body: { status: "already" },
    });
    const [removal] = await removals();
    expect(removal.email).toBe("parent@example.com");

    expect((await adminPost(`/admin/api/sign-in-removals/${removal.id}/done`)).status).toBe(200);
    expect(await removals()).toEqual([]);
    const kept = await worker.db
      .prepare("SELECT requester FROM hide_request")
      .all<{ requester: string }>();
    expect(kept.results).toEqual([{ requester: "coach@example.com" }]);
    expect((await adminPost(`/admin/api/sign-in-removals/${removal.id}/done`)).status).toBe(404);
  });

  test("done keeps a request to hide that still waits for its answer", async () => {
    await ask(VISIBLE);
    await askRemoval();
    const [removal] = await removals();
    await adminPost(`/admin/api/sign-in-removals/${removal.id}/done`);
    expect(await openRequests()).toMatchObject([{ email: "parent@example.com" }]);
  });

  test("a hidden or unknown diver, a form post, or no sign-in stores nothing", async () => {
    for (const id of [HIDDEN, "00000000-0000-4000-8000-000000000404", "not-a-uuid"]) {
      expect((await ask(id)).status).toBe(404);
    }
    const noEmail = await jwtIssuer.signToken({ email: "" });
    for (const path of [`/api/v1/athletes/${VISIBLE}/hide-request`, "/api/v1/sign-in-removal"]) {
      // What another site's form could send with the visitor's cookie.
      const form = await post(path, parent, { "content-type": "text/plain" });
      expect(form.status).toBe(400);
      expect((await post(path, "not-a-token")).status).toBe(401);
      expect((await post(path, noEmail)).status).toBe(403);
      const get = await worker.fetch(path, { headers: { "cf-access-jwt-assertion": parent } });
      expect(get.status).toBe(405);
      expect(get.headers.get("allow")).toBe("POST");
    }
    expect(await openRequests()).toEqual([]);
    expect(await removals()).toEqual([]);
  });

  test("the nightly reads the open requests as kind and time, with no email", async () => {
    await ask(VISIBLE);
    await askRemoval();
    const coach = await jwtIssuer.signToken({ email: "coach@example.com" });
    await ask(VISIBLE, coach);
    const [first] = await openRequests();
    await adminPost(`/admin/api/hide-requests/${first.id}/close`);

    const read = (token: string) =>
      worker.fetch("/api/ingest/requests", { headers: { authorization: `Bearer ${token}` } });
    expect((await read("wrong")).status).toBe(401);
    const res = await read(INGEST_TOKEN);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { requests: Record<string, string>[] };
    expect(body.requests.map((r) => Object.keys(r).sort())).toEqual([
      ["createdAt", "kind"],
      ["createdAt", "kind"],
    ]);
    expect(body.requests.map((r) => r.kind).sort()).toEqual(["hide", "sign-in"]);
  });

  test("only the owner reads or closes requests", async () => {
    await ask(VISIBLE);
    await askRemoval();
    const [request] = await openRequests();
    const [removal] = await removals();
    for (const path of ["/admin/api/hide-requests", "/admin/api/sign-in-removals"]) {
      const res = await worker.fetch(path, { headers: { "cf-access-jwt-assertion": parent } });
      expect(res.status).toBe(403);
    }
    for (const path of [
      `/admin/api/hide-requests/${request.id}/close`,
      `/admin/api/sign-in-removals/${removal.id}/done`,
    ]) {
      expect((await post(path, parent, { origin: worker.url.origin })).status).toBe(403);
    }
    expect(await openRequests()).toHaveLength(1);
    expect(await removals()).toHaveLength(1);
  });
});
