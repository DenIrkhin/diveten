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

describe("requests to hide a profile", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let parent: string;
  let owner: string;

  const ask = (
    id: string,
    removeSignIn = false,
    token = parent,
    init: { body?: string; headers?: Record<string, string> } = {},
  ) =>
    worker.fetch(`/api/v1/athletes/${id}/hide-request`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        ...init.headers,
      },
      body: init.body ?? JSON.stringify({ removeSignIn }),
    });

  const answer = async (res: Response) => ({ status: res.status, body: await res.json() });

  const openRequests = async () => {
    const res = await worker.fetch("/admin/api/hide-requests", {
      headers: { "cf-access-jwt-assertion": owner },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      requests: Array<{
        id: number;
        email: string;
        removeSignIn: boolean;
        diverId: string;
        displayName: string;
        hidden: boolean;
      }>;
    };
    return body.requests;
  };

  const adminPost = (path: string) =>
    worker.fetch(path, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": owner,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: "{}",
    });

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("hide-request-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: OWNER,
    });
    parent = await jwtIssuer.signToken({ email: "Parent@Example.com" });
    owner = await jwtIssuer.signToken({ email: OWNER });
  });

  beforeEach(async () => {
    await worker.db.batch([
      worker.db.prepare("DELETE FROM hide_request"),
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
      expect(await answer(await ask(id, false, again))).toEqual({
        status: 200,
        body: { status: "already" },
      });
    }
    const coach = await jwtIssuer.signToken({ email: "coach@example.com" });
    expect((await ask(VISIBLE, false, coach)).status).toBe(201);

    expect(await openRequests()).toMatchObject([
      {
        email: "parent@example.com",
        diverId: VISIBLE,
        displayName: "FICTIF, Alice",
        removeSignIn: false,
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

  test("adding the sign-in removal reopens the same request, once", async () => {
    await ask(VISIBLE);
    const [first] = await openRequests();
    await adminPost(`/admin/api/hide-requests/${first.id}/close`);

    expect(await answer(await ask(VISIBLE))).toEqual({ status: 200, body: { status: "already" } });
    expect(await openRequests()).toEqual([]);
    expect(await answer(await ask(VISIBLE, true))).toEqual({
      status: 201,
      body: { status: "received" },
    });
    expect(await openRequests()).toMatchObject([{ id: first.id, removeSignIn: true }]);
    expect((await ask(VISIBLE, true)).status).toBe(200);
  });

  test("a hidden or unknown diver, a bad body, or no sign-in stores nothing", async () => {
    for (const id of [HIDDEN, "00000000-0000-4000-8000-000000000404", "not-a-uuid"]) {
      expect((await ask(id)).status).toBe(404);
    }
    for (const body of ["", "[]", "{}", '{"removeSignIn":1}', '{"removeSignIn":true,"x":1}']) {
      expect((await ask(VISIBLE, false, parent, { body })).status).toBe(400);
    }
    // What another site's form could send with the visitor's cookie.
    const form = await ask(VISIBLE, false, parent, { headers: { "content-type": "text/plain" } });
    expect(form.status).toBe(400);
    expect((await ask(VISIBLE, false, "not-a-token")).status).toBe(401);
    const noEmail = await jwtIssuer.signToken({ email: "" });
    expect((await ask(VISIBLE, false, noEmail)).status).toBe(403);
    const get = await worker.fetch(`/api/v1/athletes/${VISIBLE}/hide-request`, {
      headers: { "cf-access-jwt-assertion": parent },
    });
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    expect(await openRequests()).toEqual([]);
  });

  test("only the owner reads or closes requests", async () => {
    await ask(VISIBLE);
    const list = await worker.fetch("/admin/api/hide-requests", {
      headers: { "cf-access-jwt-assertion": parent },
    });
    expect(list.status).toBe(403);
    const [request] = await openRequests();
    const close = await worker.fetch(`/admin/api/hide-requests/${request.id}/close`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": parent,
        "content-type": "application/json",
        origin: worker.url.origin,
      },
      body: "{}",
    });
    expect(close.status).toBe(403);
    expect(await openRequests()).toHaveLength(1);
  });
});
