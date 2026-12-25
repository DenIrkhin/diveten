// DiveTen service worker: network first; saved copies only when the network fails.
const STATIC_CACHE = "diveten-v1";
const PAGE_CACHE = "diveten-pages-v1";
// The diver index the Athlètes page saves for offline search (web/public/app.js).
const INDEX_CACHE = "diveten-index-v1";
const INDEX_URL = "/athletes/index.json";
const PAGE_LIMIT = 200;
// The language of the saved pages: one entry of PAGE_CACHE that the page limit never trims.
const PAGE_LANG_KEY = "/__saved-pages-lang";
const PRECACHE = [
  "/app.css",
  "/app.js",
  "/favicon.svg",
  "/offline.html",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter(
              (name) =>
                name.startsWith("diveten-") &&
                name !== STATIC_CACHE &&
                name !== PAGE_CACHE &&
                name !== INDEX_CACHE,
            )
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // `?province=` changes the province every page shows: the saved pages are the last one's.
  if (url.searchParams.has("province") && url.pathname !== INDEX_URL) {
    event.waitUntil(caches.delete(PAGE_CACHE));
  }
  // A navigation carrying a follow, unfollow, lang, rail or province parameter that was not started
  // from one of DiveTen's own pages is left to the browser: only then does the Worker see
  // the browser's real Sec-Fetch-Site. (Safari and Firefox report "same-origin" for a
  // cross-site navigation this worker passes through with fetch(request).) An empty
  // referrer (a typed URL, a bookmark) takes the same path; the Worker honors its
  // parameter as the reader's own.
  if (
    ["follow", "unfollow", "lang", "rail", "province"].some((name) => url.searchParams.has(name)) &&
    !request.referrer.startsWith(self.location.origin + "/")
  ) {
    return;
  }
  // Owner pages, the ingest API and Cloudflare's `/cdn-cgi/` endpoints (Access login, challenges)
  // never go through the worker (the Worker routes `/admin*`). The diver index goes straight to
  // the network too: the page keeps its own copy in INDEX_CACHE, never in the page cache.
  if (
    url.pathname.startsWith("/admin") ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/cdn-cgi/") ||
    url.pathname === INDEX_URL
  ) {
    return;
  }
  event.respondWith(networkFirst(event, request, url));
});

async function networkFirst(event, request, url) {
  const cacheName =
    PRECACHE.includes(url.pathname) && url.search === "" ? STATIC_CACHE : PAGE_CACHE;
  let response;
  try {
    // The request goes out unchanged, so a navigation keeps redirect mode "manual": an expired
    // Access session comes back as an opaque redirect and the browser follows it to the login.
    response = await fetch(request);
  } catch {
    const saved = await caches.match(request, { cacheName });
    if (saved) return saved;
    if (request.mode === "navigate") {
      // A search on Athlètes with no saved copy opens the saved Athlètes page, whose script
      // searches the saved diver index.
      if (url.pathname === "/athletes" && url.searchParams.has("q")) {
        const athletes = await savedAthletesPage(url);
        if (athletes) return athletes;
      }
      const offline = await caches.match("/offline.html", { cacheName: STATIC_CACHE });
      if (offline) return offline;
    }
    return Response.error();
  }
  if (response.status === 200 && response.type === "basic") {
    const copy = response.clone();
    // Pages are saved by URL, but the language is a cookie that `?lang=` on any page sets,
    // `/admin` included, which this worker never sees. Each page names its language in
    // Content-Language: one in another language than the saved pages drops them first, so
    // offline never shows the old language.
    const lang = request.mode === "navigate" ? response.headers.get("content-language") : null;
    const ready = lang === "fr" || lang === "en" ? keepPagesIn(lang) : Promise.resolve();
    event.waitUntil(ready.then(() => store(cacheName, request, copy)));
  } else if (response.status === 404 || response.status === 410) {
    // A hidden athlete or an unpublished meet now answers 404: forget the copy saved earlier.
    event.waitUntil(caches.open(PAGE_CACHE).then((cache) => cache.delete(request)));
  }
  return response;
}

async function store(cacheName, request, response) {
  const cache = await caches.open(cacheName);
  await cache.put(request, response);
  if (cacheName !== PAGE_CACHE) return;
  // `put` appends: keys come back oldest first. Keep the newest PAGE_LIMIT pages.
  const keys = (await cache.keys()).filter((key) => new URL(key.url).pathname !== PAGE_LANG_KEY);
  await Promise.all(
    keys.slice(0, Math.max(0, keys.length - PAGE_LIMIT)).map((key) => cache.delete(key)),
  );
}

/** Before a page is saved: drop the saved pages when they are in another language. */
async function keepPagesIn(lang) {
  const marker = await caches.match(PAGE_LANG_KEY, { cacheName: PAGE_CACHE });
  if (marker && (await marker.text()) === lang) return;
  await caches.delete(PAGE_CACHE);
  const cache = await caches.open(PAGE_CACHE);
  await cache.put(PAGE_LANG_KEY, new Response(lang));
}

async function savedAthletesPage(url) {
  const lang = url.searchParams.get("lang");
  const paths =
    lang === "fr" || lang === "en" ? [`/athletes?lang=${lang}`, "/athletes"] : ["/athletes"];
  for (const path of paths) {
    const page = await caches.match(path, { cacheName: PAGE_CACHE, ignoreVary: true });
    if (page) return page;
  }
  return null;
}
