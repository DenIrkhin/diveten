import { describe, expect, test } from "bun:test";

const SW_SOURCE = await Bun.file(new URL("../web/public/sw.js", import.meta.url)).text();
const ORIGIN = "https://diveten.test";

type FetchListener = (event: {
  request: Request;
  waitUntil(promise: Promise<unknown>): void;
  respondWith(promise: Promise<Response>): void;
}) => void;

/** Runs sw.js once with stub globals and returns its captured fetch listener. */
function loadWorker(): FetchListener {
  let listener: FetchListener | undefined;
  const self = {
    location: { origin: ORIGIN },
    addEventListener(type: string, fn: FetchListener) {
      if (type === "fetch") listener = fn;
    },
    skipWaiting() {},
    clients: { claim() {} },
  };
  const cache = { addAll: async () => {}, put: async () => {}, keys: async () => [] };
  const caches = {
    open: async () => cache,
    keys: async () => [],
    match: async () => undefined,
    delete: async () => true,
  };
  const stubFetch = async () => new Response("page", { status: 200 });
  new Function("self", "caches", "fetch", SW_SOURCE)(self, caches, stubFetch);
  if (!listener) throw new Error("sw.js registered no fetch listener");
  return listener;
}

/** True when the worker answered the navigation itself (called respondWith). */
async function answered(path: string, referrer: string): Promise<boolean> {
  const listener = loadWorker();
  const request = new Request(`${ORIGIN}${path}`, { method: "GET" });
  Object.defineProperty(request, "referrer", { value: referrer });
  Object.defineProperty(request, "mode", { value: "navigate" });
  let called = false;
  let pending: Promise<Response> | undefined;
  listener({
    request,
    waitUntil() {},
    respondWith(promise) {
      called = true;
      pending = promise;
    },
  });
  if (pending) await pending;
  return called;
}

describe("service worker fetch handler", () => {
  test("a lang link from another site or with no referrer is left to the browser", async () => {
    expect(await answered("/meets?lang=en", "https://other.test/")).toBe(false);
    expect(await answered("/meets?lang=en", "")).toBe(false);
  });

  test("a lang link from a DiveTen page is answered by the worker", async () => {
    expect(await answered("/meets?lang=en", `${ORIGIN}/athletes`)).toBe(true);
  });

  test("a plain page from another site is still answered by the worker", async () => {
    expect(await answered("/meets", "https://other.test/")).toBe(true);
  });

  for (const name of ["follow", "unfollow", "rail", "province"]) {
    test(`a ${name} link follows the same referrer rule`, async () => {
      expect(await answered(`/meets?${name}=x`, "https://other.test/")).toBe(false);
      expect(await answered(`/meets?${name}=x`, `${ORIGIN}/meets`)).toBe(true);
    });
  }
});
