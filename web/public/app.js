// Registers the service worker that keeps opened pages for offline viewing. A failed attempt
// (an expired Access session, a private window) changes nothing on the page; the next load retries.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  });
}

// Athlètes keeps the diver index (/athletes/index.json) in Cache Storage, downloaded once and then
// at most once a day, and searches it when the network is gone: on a submit while offline, or when
// the service worker answered a search with the saved Athlètes page (the URL's `q` is not the query
// the page was rendered with). Online searches stay the server's.
const INDEX_CACHE = "diveten-index-v1";
const INDEX_URL = "/athletes/index.json";
const INDEX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const RESULT_LIMIT = 50;

function isDiverIndex(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.generatedAt === "string" &&
    !Number.isNaN(Date.parse(value.generatedAt)) &&
    Array.isArray(value.divers)
  );
}

async function readIndex(indexUrl) {
  try {
    const saved = await (await caches.open(INDEX_CACHE)).match(indexUrl);
    if (!saved) return null;
    const value = await saved.json();
    return isDiverIndex(value) ? value : null;
  } catch {
    return null;
  }
}

// Downloads the index when none is saved, or the saved one is over a day old, and the browser is
// online. An expired Access session answers with a redirect, which is never saved.
async function refreshIndex(current, indexUrl) {
  if (!navigator.onLine) return current;
  if (current && Date.now() - Date.parse(current.generatedAt) < INDEX_MAX_AGE_MS) return current;
  try {
    const response = await fetch(indexUrl, {
      credentials: "same-origin",
      redirect: "manual",
      headers: { accept: "application/json" },
    });
    if (response.status !== 200) return current;
    const value = await response.clone().json();
    if (!isDiverIndex(value)) return current;
    await (await caches.open(INDEX_CACHE)).put(indexUrl, response);
    return value;
  } catch {
    return current;
  }
}

// The server's rule: normalizeName (src/match/names.ts) and searchVisibleDivers (worker/app/data.ts).
function normalizeName(raw) {
  return raw.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().trim().replace(/\s+/g, " ");
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Fills the results with the same markup the server renders, built with DOM calls.
function showOfflineResults(form, results, index, query) {
  const text = form.dataset;
  const nodes = [];
  if (!index) {
    nodes.push(element("p", "meta", text.offlineMissing));
  } else {
    const date = new Intl.DateTimeFormat(
      document.documentElement.lang === "en" ? "en-CA" : "fr-CA",
      { day: "numeric", month: "long", year: "numeric" },
    ).format(new Date(index.generatedAt));
    nodes.push(element("p", "meta offline-search-note", text.offlineNote.replace("{date}", date)));
    const normalized = normalizeName(query);
    if (normalized.length < 2) {
      nodes.push(element("p", "meta", text.hint));
    } else {
      // The index is sorted by display name like the server's search, so its order stands.
      const hits = [];
      for (const diver of index.divers) {
        if (diver[3].some((alias) => alias.includes(normalized))) {
          hits.push(diver);
          if (hits.length > RESULT_LIMIT) break;
        }
      }
      if (hits.length === 0) {
        nodes.push(element("p", "empty", text.none));
      } else {
        const list = element("ul", "athlete-list");
        for (const [id, name, club] of hits.slice(0, RESULT_LIMIT)) {
          const item = element("li");
          const link = element("a", "", name);
          link.href = `/athletes/${encodeURIComponent(id)}`;
          item.append(link);
          if (club) item.append(" ", element("span", "athlete-club", `· ${club}`));
          list.append(item);
        }
        nodes.push(list);
        if (hits.length > RESULT_LIMIT) nodes.push(element("p", "meta", text.more));
      }
    }
  }
  results.replaceChildren(...nodes);
}

if (location.pathname === "/athletes" && "caches" in window) {
  window.addEventListener("load", async () => {
    const form = document.getElementById("athlete-search");
    const results = document.getElementById("athlete-results");
    if (!form || !results) return;
    const input = form.querySelector('input[name="q"]');
    // Each province has its own list, named by the page when the reader may choose one.
    const indexUrl = form.dataset.index || INDEX_URL;
    let index = await readIndex(indexUrl);
    const urlQuery = (new URLSearchParams(location.search).get("q") ?? "").trim();
    if (urlQuery !== form.dataset.query) {
      if (input) input.value = urlQuery;
      showOfflineResults(form, results, index, urlQuery);
    }
    form.addEventListener("submit", (event) => {
      // With no saved index the form submits as usual: the service worker answers it.
      if (navigator.onLine || !index) return;
      event.preventDefault();
      const query = input ? input.value.trim() : "";
      const next = new URL(location.href);
      next.searchParams.set("q", query);
      history.replaceState(null, "", next);
      showOfflineResults(form, results, index, query);
    });
    index = await refreshIndex(index, indexUrl);
  });
}
