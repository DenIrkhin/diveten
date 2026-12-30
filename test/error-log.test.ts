import { describe, expect, spyOn, test } from "bun:test";
import worker, { type Bindings } from "../worker/index.ts";

const ID = "4f9d2c1a-7b3e-4a5d-9c8f-1e2d3c4b5a6f";
const QUERY = "Zephyrine";

// Every binding throws, with the request's words and id in the message, as a database error might.
const failingEnv = new Proxy(
  {},
  {
    get() {
      throw new TypeError(`no such row: ${QUERY} ${ID}`);
    },
  },
) as Bindings;

describe("handler error log", () => {
  test.each([
    "D1_ERROR: D1 DB's isolate exceeded its memory limit and was reset.",
    "D1_ERROR: D1 DB exceeded its CPU time limit and was reset.",
  ])("a database limit is named: %s", async (message) => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const env = new Proxy(
      {},
      {
        get() {
          throw new Error(message);
        },
      },
    ) as Bindings;
    try {
      await worker.fetch(new Request(`https://diveten.com/api/ingest/raw/${ID}`), env);
      expect(log.mock.calls).toEqual([
        [`Private ingest handler error: Error on /api/ingest/raw/:sha (${message})`],
      ]);
    } finally {
      log.mockRestore();
    }
  });
  test.each([
    [`/admin/api/divers/${ID}/rename`, "admin", "/admin/api/divers/:id/rename"],
    [`/api/ingest/raw/${ID}`, "ingest", "/api/ingest/raw/:sha"],
    [`/api/v1/athletes/${ID}`, "API", "/api/v1/athletes/:id"],
    [`/athletes/${ID}/compare`, "app", "/athletes/:id/compare"],
    ["/sw.js", "app", "/sw.js"],
    [`/${QUERY}/${ID}`, "app", "unmatched"],
  ])("%s logs the error's name and the route pattern only", async (path, handler, route) => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const request = new Request(`https://diveten.com${path}?q=${QUERY}`);
      const response = await worker.fetch(request, failingEnv);
      expect(response.status).toBe(500);
      // The whole of what was logged, so a query, id or message can reach no argument of any call.
      expect(log.mock.calls).toEqual([[`Private ${handler} handler error: TypeError on ${route}`]]);
    } finally {
      log.mockRestore();
    }
  });
});
