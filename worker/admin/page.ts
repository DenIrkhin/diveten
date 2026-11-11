import { ADMIN_TEXT, type Lang, langSwitchHref } from "../i18n.ts";

export type AdminPage = "meets" | "matches" | "clubs" | "divers";

export function adminPageForPath(pathname: string): AdminPage | null {
  switch (pathname) {
    case "/admin":
    case "/admin/":
      return "meets";
    case "/admin/matches":
      return "matches";
    case "/admin/clubs":
      return "clubs";
    case "/admin/divers":
      return "divers";
    default:
      return null;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/*
 * Inline SVG icon geometry copied from lucide-react v1.70.0
 * (calendar-days, git-merge, building-complex [Building2], users, menu, x, log-out).
 *
 * ISC License
 *
 * Copyright (c) 2026 Lucide Icons and Contributors
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 *
 * ---
 *
 * The following Lucide icons used here are derived from the Feather project (x, log-out):
 *
 * The MIT License (MIT) (for the icons listed above)
 *
 * Copyright (c) 2013-present Cole Bemis
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
function svgIcon(size: number, className: string, body: string): string {
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

const ICON_CALENDAR_DAYS = svgIcon(
  16,
  "nav-icon",
  '<path d="M8 2v3"/><path d="M16 2v3"/><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M8 13h.01"/><path d="M12 13h.01"/><path d="M16 13h.01"/><path d="M8 17h.01"/><path d="M12 17h.01"/><path d="M16 17h.01"/>',
);

const ICON_GIT_MERGE = svgIcon(
  16,
  "nav-icon",
  '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
);

const ICON_BUILDING_2 = svgIcon(
  16,
  "nav-icon",
  '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
);

const ICON_USERS = svgIcon(
  16,
  "nav-icon",
  '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
);

const ICON_MENU = svgIcon(
  20,
  "menu-icon",
  '<path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/>',
);

const ICON_X = svgIcon(20, "menu-icon", '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');

const ICON_LOG_OUT = svgIcon(
  16,
  "nav-icon",
  '<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
);

interface AdminNavDescriptor {
  readonly page: AdminPage;
  readonly href: string;
  readonly key: "navMeets" | "navMatches" | "navClubs" | "navDivers";
  readonly icon: string;
}

const ADMIN_NAV_ITEMS: readonly AdminNavDescriptor[] = [
  { page: "meets", href: "/admin", key: "navMeets", icon: ICON_CALENDAR_DAYS },
  { page: "matches", href: "/admin/matches", key: "navMatches", icon: ICON_GIT_MERGE },
  { page: "clubs", href: "/admin/clubs", key: "navClubs", icon: ICON_BUILDING_2 },
  { page: "divers", href: "/admin/divers", key: "navDivers", icon: ICON_USERS },
];

const NON_ALPHANUMERIC_PATTERN = /[^A-Za-z0-9]+/;

function identityInitials(email: string): string {
  const at = email.lastIndexOf("@");
  const [first = "", second = ""] = (at > 0 ? email.slice(0, at) : email)
    .split(NON_ALPHANUMERIC_PATTERN)
    .filter(Boolean);
  const letters = second === "" ? first.slice(0, 2) : `${first.charAt(0)}${second.charAt(0)}`;
  return letters.toUpperCase() || "DA";
}

function renderEmailLines(email: string): string {
  const at = email.lastIndexOf("@");
  if (at > 0) {
    return `<span class="account-email-line">${escapeHtml(email.slice(0, at))}</span><span class="account-email-line">${escapeHtml(email.slice(at))}</span>`;
  }
  return `<span class="account-email-line">${escapeHtml(email)}</span>`;
}

function renderRailLinks(
  t: (typeof ADMIN_TEXT)[Lang],
  activePage: AdminPage,
  linkClass: string,
  withIcons: boolean,
): string {
  return ADMIN_NAV_ITEMS.map((item) => {
    const current = item.page === activePage ? ' aria-current="page"' : "";
    const iconHtml = withIcons ? item.icon : "";
    return `<a class="${linkClass}" href="${item.href}"${current}>${iconHtml}<span>${escapeHtml(t[item.key])}</span></a>`;
  }).join("");
}

function renderAccountBlock(lang: Lang, url: URL, email: string): string {
  const t = ADMIN_TEXT[lang];
  const frHref = escapeHtml(langSwitchHref(url, "fr"));
  const enHref = escapeHtml(langSwitchHref(url, "en"));
  const initials = escapeHtml(identityInitials(email));

  return `<div class="account-block">
          <div class="account-identity-row">
            <div class="account-tile" aria-hidden="true">${initials}</div>
            <p class="account-email">${renderEmailLines(email)}</p>
          </div>
          <nav class="lang-switch" aria-label="${escapeHtml(t.language)}">
            <a href="${frHref}"${lang === "fr" ? ' aria-current="true"' : ""}>FR</a>
            <a href="${enHref}"${lang === "en" ? ' aria-current="true"' : ""}>EN</a>
          </nav>
          <a class="sign-out-link" href="/cdn-cgi/access/logout">${ICON_LOG_OUT}<span>${escapeHtml(t.signOut)}</span></a>
        </div>`;
}

function renderSection(t: (typeof ADMIN_TEXT)[Lang], page: AdminPage): string {
  switch (page) {
    case "meets":
      return `<section class="admin-card" id="meets-section">
          <p class="section-desc">${escapeHtml(t.meetsDesc)}</p>
          <div id="meets-list"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>`;
    case "matches":
      return `<section class="admin-card" id="candidates-section">
          <h2>${escapeHtml(t.candidatesTitle)} (<span id="candidates-count">0</span>)</h2>
          <div id="candidates-list" class="candidates-list">
            <p class="loading-state">${escapeHtml(t.candidatesLoading)}</p>
          </div>
        </section>`;
    case "clubs":
      return `<section class="admin-card" id="clubs-section">
          <h2>${escapeHtml(t.clubsTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.clubsDesc)}</p>
          <form id="merge-clubs-form" class="merge-form">
            <div class="form-row">
              <label for="from-club-select">${escapeHtml(t.fromClub)}</label>
              <select id="from-club-select" required></select>
            </div>
            <div class="form-row">
              <label for="to-club-select">${escapeHtml(t.toClub)}</label>
              <select id="to-club-select" required></select>
            </div>
            <button type="submit" id="merge-clubs-button" class="btn btn-primary">${escapeHtml(t.mergeClubs)}</button>
          </form>
        </section>`;
    case "divers":
      return `<section class="admin-card" id="divers-section">
          <h2>${escapeHtml(t.diversTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.diversDesc)}</p>
          <div class="search-row">
            <label for="diver-search-input" class="sr-only">${escapeHtml(t.searchLabel)}</label>
            <input type="search" id="diver-search-input" placeholder="${escapeHtml(t.searchPlaceholder)}" autocomplete="off">
            <button type="button" id="diver-search-button" class="btn btn-secondary">${escapeHtml(t.search)}</button>
          </div>
          <div id="divers-results" class="divers-results"></div>
        </section>`;
  }
}

export const CSP_HEADER =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function renderAdminPage(lang: Lang, url: URL, page: AdminPage, email: string): Response {
  const t = ADMIN_TEXT[lang];
  const activeDescriptor = ADMIN_NAV_ITEMS.find((item) => item.page === page) ?? ADMIN_NAV_ITEMS[0];
  const sectionTitle = t[activeDescriptor.key];
  const textJson = JSON.stringify(t).replace(/</g, "\\u003c");
  const railLinks = renderRailLinks(t, page, "rail-link", true);
  const tabLinks = renderRailLinks(t, page, "tab-link", false);
  const accountBlock = renderAccountBlock(lang, url, email);
  const frameClass = page === "meets" ? "page-frame" : "page-frame page-frame-compact";

  const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(sectionTitle)} — DiveTen Admin</title>
  <link rel="stylesheet" href="/admin.css">
</head>
<body>
  <a href="#main" class="skip-link">${escapeHtml(t.skipContent)}</a>
  <div class="admin-shell">
    <aside class="admin-sidebar">
      <div class="rail-header">
        <a class="rail-brand" href="/admin">DiveTen Admin</a>
      </div>
      <nav class="rail-nav" aria-label="${escapeHtml(t.navigation)}">
        ${railLinks}
      </nav>
      <div class="rail-foot">
        <a class="rail-results" href="/meets">${escapeHtml(t.viewResults)}</a>
        ${accountBlock}
      </div>
    </aside>

    <header class="mobile-header">
      <div class="mobile-bar">
        <button type="button" class="menu-btn" popovertarget="admin-menu" aria-label="${escapeHtml(t.openMenu)}">${ICON_MENU}</button>
        <a class="rail-brand" href="/admin">DiveTen Admin</a>
      </div>
      <nav class="tab-strip" aria-label="${escapeHtml(t.navigation)}">
        ${tabLinks}
      </nav>
    </header>

    <div id="admin-menu" class="admin-drawer" popover="auto">
      <div class="drawer-header">
        <a class="rail-brand" href="/admin">DiveTen Admin</a>
        <button type="button" class="menu-btn" popovertarget="admin-menu" popovertargetaction="hide" autofocus aria-label="${escapeHtml(t.closeMenu)}">${ICON_X}</button>
      </div>
      <nav class="drawer-nav" aria-label="${escapeHtml(t.menu)}">
        ${railLinks}
      </nav>
      <div class="rail-foot">
        <a class="rail-results" href="/meets">${escapeHtml(t.viewResults)}</a>
        ${accountBlock}
      </div>
    </div>

    <main id="main" tabindex="-1" class="admin-main">
      <div class="${frameClass}">
        <h1 class="page-title">${escapeHtml(sectionTitle)}</h1>
        <div id="notice-container" class="admin-notice-container" role="status" aria-live="polite"></div>
        ${renderSection(t, page)}
      </div>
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
