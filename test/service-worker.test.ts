import { describe, expect, test } from "bun:test";

const SW_SOURCE = await Bun.file(new URL("../web/public/sw.js", import.meta.url)).text();
const ORIGIN = "https://diveten.test";

type FetchListener = (event: {
  request: Request;
  waitUntil(promise: Promise<unknown>): void;
  respondWith(promise: Promise<Response>): void;
}) => void;

interface Network {
  /** The province the page names; `null` for no network. */
  province: string | null;
  /** The view the saved pages are in. */
  saved: string;
}

/** Runs sw.js once with stub globals: its fetch listener and the caches it deleted. */
function loadWorker({ province, saved }: Network): { listener: FetchListener; deleted: string[] } {
  let listener: FetchListener | undefined;
  const deleted: string[] = [];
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
    match: async (key: unknown) =>
      key === "/__saved-pages-lang" ? new Response(saved) : undefined,
    delete: async (name: string) => deleted.push(name) > 0,
  };
  const stubFetch = async () => {
    if (province === null) throw new TypeError("offline");
    const response = new Response("page", {
      headers: { "content-language": "en", "x-diveten-province": province },
    });
    Object.defineProperty(response, "type", { value: "basic" });
    response.clone = () => response;
    return response;
  };
  new Function("self", "caches", "fetch", SW_SOURCE)(self, caches, stubFetch);
  if (!listener) throw new Error("sw.js registered no fetch listener");
  return { listener, deleted };
}

/** A navigation: whether the worker answered it itself, and the caches it deleted. */
async function navigate(
  path: string,
  referrer: string,
  network: Network = { province: "QC", saved: "en QC" },
): Promise<{ answered: boolean; deleted: string[] }> {
  const { listener, deleted } = loadWorker(network);
  const request = new Request(`${ORIGIN}${path}`, { method: "GET" });
  Object.defineProperty(request, "referrer", { value: referrer });
  Object.defineProperty(request, "mode", { value: "navigate" });
  let answered = false;
  const pending: Promise<unknown>[] = [];
  listener({
    request,
    waitUntil(promise) {
      pending.push(promise);
    },
    respondWith(promise) {
      answered = true;
      pending.push(promise);
    },
  });
  // `waitUntil` is called while the response is still on its way.
  for (let i = 0; i < pending.length; i++) await pending[i];
  return { answered, deleted };
}

async function answered(path: string, referrer: string): Promise<boolean> {
  return (await navigate(path, referrer)).answered;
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

  test("saved pages go only when a page of another province arrives", async () => {
    const referrer = `${ORIGIN}/settings`;
    const chosen = "/settings?province=ON";
    const offline = await navigate(chosen, referrer, { province: null, saved: "en QC" });
    expect(offline.deleted).toEqual([]);
    const elsewhere = await navigate(chosen, "https://other.test/", {
      province: "ON",
      saved: "en QC",
    });
    expect(elsewhere.deleted).toEqual([]);
    const same = await navigate("/meets", referrer, { province: "QC", saved: "en QC" });
    expect(same.deleted).toEqual([]);
    const other = await navigate("/settings", referrer, { province: "ON", saved: "en QC" });
    expect(other.deleted).toEqual(["diveten-pages-v1"]);
  });
});
