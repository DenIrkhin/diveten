import { ADMIN_TEXT, type Lang, langSwitchHref } from "../i18n.ts";

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

export const CSP_HEADER =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function renderAdminPage(lang: Lang, url: URL): Response {
  const t = ADMIN_TEXT[lang];
  const frHref = escapeAttr(langSwitchHref(url, "fr"));
  const enHref = escapeAttr(langSwitchHref(url, "en"));
  const textJson = JSON.stringify(t).replace(/</g, "\\u003c");

  const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>DiveTen — Admin</title>
  <link rel="stylesheet" href="/admin.css">
</head>
<body>
  <div class="admin-shell">
    <header class="admin-header">
      <div class="admin-header-top">
        <h1>DiveTen — Admin</h1>
        <nav class="lang-switch" aria-label="${escapeAttr(t.language)}"><a href="${frHref}"${lang === "fr" ? ' aria-current="true"' : ""}>FR</a> <a href="${enHref}"${lang === "en" ? ' aria-current="true"' : ""}>EN</a></nav>
      </div>
      <p class="admin-sub">${t.subtitle}</p>
    </header>

    <main id="app" class="admin-main">
      <div id="notice-container" class="admin-notice-container" role="status" aria-live="polite"></div>

      <section class="admin-card" id="meets-section">
        <h2>${t.meetsTitle}</h2>
        <p class="section-desc">${t.meetsDesc}</p>
        <div id="meets-list"><p class="loading-state">${t.loading}</p></div>
      </section>

      <section class="admin-card" id="candidates-section">
        <h2>${t.candidatesTitle} (<span id="candidates-count">0</span>)</h2>
        <div id="candidates-list" class="candidates-list">
          <p class="loading-state">${t.candidatesLoading}</p>
        </div>
      </section>

      <section class="admin-card" id="clubs-section">
        <h2>${t.clubsTitle}</h2>
        <p class="section-desc">${t.clubsDesc}</p>
        <form id="merge-clubs-form" class="merge-form">
          <div class="form-row">
            <label for="from-club-select">${t.fromClub}</label>
            <select id="from-club-select" required></select>
          </div>
          <div class="form-row">
            <label for="to-club-select">${t.toClub}</label>
            <select id="to-club-select" required></select>
          </div>
          <button type="submit" id="merge-clubs-button" class="btn btn-primary">${t.mergeClubs}</button>
        </form>
      </section>

      <section class="admin-card" id="divers-section">
        <h2>${t.diversTitle}</h2>
        <p class="section-desc">${t.diversDesc}</p>
        <div class="search-row">
          <label for="diver-search-input" class="sr-only">${t.searchLabel}</label>
          <input type="search" id="diver-search-input" placeholder="${escapeAttr(t.searchPlaceholder)}" autocomplete="off">
          <button type="button" id="diver-search-button" class="btn">${t.search}</button>
        </div>
        <div id="divers-results" class="divers-results"></div>
      </section>
    </main>
  </div>
  <script type="application/json" id="admin-text">${textJson}</script>
  <script src="/admin.js" type="module"></script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      "content-security-policy": CSP_HEADER,
    },
  });
}
