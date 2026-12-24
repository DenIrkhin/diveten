import { ADMIN_TEXT, type Lang, langSwitchHref } from "../i18n.ts";

export type AdminPage = "meets" | "matches" | "clubs" | "divers" | "status";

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
    case "/admin/status":
      return "status";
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
 * (calendar-days, git-merge, building-complex [Building2], users, activity, menu, x, log-out,
 *  panel-left-close, panel-left-open, external-link).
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

const ICON_ACTIVITY = svgIcon(
  16,
  "nav-icon",
  '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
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

const ICON_PANEL_LEFT_CLOSE = svgIcon(
  16,
  "nav-icon rail-toggle-icon-collapse",
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
);

const ICON_PANEL_LEFT_OPEN = svgIcon(
  16,
  "nav-icon rail-toggle-icon-expand",
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
);

const ICON_EXTERNAL_LINK = svgIcon(
  16,
  "nav-icon",
  '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
);

interface AdminNavDescriptor {
  readonly page: AdminPage;
  readonly href: string;
  readonly key: "navMeets" | "navMatches" | "navClubs" | "navDivers" | "navStatus";
  readonly icon: string;
}

const ADMIN_NAV_ITEMS: readonly AdminNavDescriptor[] = [
  { page: "meets", href: "/admin", key: "navMeets", icon: ICON_CALENDAR_DAYS },
  { page: "matches", href: "/admin/matches", key: "navMatches", icon: ICON_GIT_MERGE },
  { page: "clubs", href: "/admin/clubs", key: "navClubs", icon: ICON_BUILDING_2 },
  { page: "divers", href: "/admin/divers", key: "navDivers", icon: ICON_USERS },
  { page: "status", href: "/admin/status", key: "navStatus", icon: ICON_ACTIVITY },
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
  withTooltips = false,
): string {
  return ADMIN_NAV_ITEMS.map((item) => {
    const current = item.page === activePage ? ' aria-current="page"' : "";
    const iconHtml = withIcons ? item.icon : "";
    const labelHtml = withTooltips
      ? `<span class="rail-label">${escapeHtml(t[item.key])}</span><span class="rail-tooltip" aria-hidden="true">${escapeHtml(t[item.key])}</span>`
      : `<span>${escapeHtml(t[item.key])}</span>`;
    return `<a class="${linkClass}" href="${item.href}"${current}>${iconHtml}${labelHtml}</a>`;
  }).join("");
}

function renderAccountBlock(
  lang: Lang,
  url: URL,
  email: string,
  variant: "desktop" | "drawer",
): string {
  const t = ADMIN_TEXT[lang];
  const frHref = escapeHtml(langSwitchHref(url, "fr"));
  const enHref = escapeHtml(langSwitchHref(url, "en"));
  const initials = escapeHtml(identityInitials(email));
  const emailHtml = renderEmailLines(email);

  const expandedFoot = `<a class="rail-results" href="/meets">${escapeHtml(t.viewResults)}</a>
        <div class="account-block">
          <div class="account-identity-row">
            <div class="account-tile" aria-hidden="true">${initials}</div>
            <p class="account-email">${emailHtml}</p>
          </div>
          <nav class="lang-switch" aria-label="${escapeHtml(t.language)}">
            <a href="${frHref}"${lang === "fr" ? ' aria-current="true"' : ""}>FR</a>
            <a href="${enHref}"${lang === "en" ? ' aria-current="true"' : ""}>EN</a>
          </nav>
          <a class="sign-out-link" href="/cdn-cgi/access/logout">${ICON_LOG_OUT}<span>${escapeHtml(t.signOut)}</span></a>
        </div>`;

  if (variant === "drawer") {
    return `<div class="rail-foot">
        ${expandedFoot}
      </div>`;
  }

  const otherLang: Lang = lang === "fr" ? "en" : "fr";
  const otherLabel = otherLang.toUpperCase();
  const otherHref = escapeHtml(langSwitchHref(url, otherLang));
  const langLabel = `${t.language}: ${otherLabel}`;

  return `<div class="rail-foot">
        <div class="rail-foot-expanded">
          ${expandedFoot}
        </div>
        <div class="rail-foot-collapsed">
          <button type="button" id="rail-initials-expand" class="rail-collapsed-btn account-tile-btn" aria-label="${escapeHtml(t.expandRail)}">
            <span class="account-tile" aria-hidden="true">${initials}</span>
            <span class="rail-tooltip" aria-hidden="true">${escapeHtml(t.expandRail)}</span>
          </button>
          <a class="rail-collapsed-link rail-results-icon" href="/meets" aria-label="${escapeHtml(t.viewResults)}">
            ${ICON_EXTERNAL_LINK}
            <span class="rail-tooltip" aria-hidden="true">${escapeHtml(t.viewResults)}</span>
          </a>
          <a class="rail-collapsed-link rail-lang-btn" href="${otherHref}" aria-label="${escapeHtml(langLabel)}" data-lang="${otherLang}">
            <span>${otherLabel}</span>
            <span class="rail-tooltip" aria-hidden="true">${escapeHtml(langLabel)}</span>
          </a>
          <a class="rail-collapsed-link sign-out-icon-link" href="/cdn-cgi/access/logout" aria-label="${escapeHtml(t.signOut)}">
            ${ICON_LOG_OUT}
            <span class="rail-tooltip" aria-hidden="true">${escapeHtml(t.signOut)}</span>
          </a>
        </div>
      </div>`;
}

function renderMeetEditDialog(t: (typeof ADMIN_TEXT)[Lang]): string {
  const levels: Array<[string, string]> = [
    ["", t.levelNone],
    ["regional", t.levelRegional],
    ["provincial", t.levelProvincial],
    ["national", t.levelNational],
    ["international", t.levelInternational],
  ];
  const options = levels
    .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`)
    .join("");
  return `<dialog id="meet-edit-dialog" class="edit-dialog" aria-labelledby="meet-edit-title">
          <form id="meet-edit-form" class="edit-form" novalidate>
            <h2 id="meet-edit-title">${escapeHtml(t.editMeetTitle)}</h2>
            <div class="form-row">
              <label for="meet-edit-name">${escapeHtml(t.fieldMeetName)}</label>
              <input type="text" id="meet-edit-name" autocomplete="off">
            </div>
            <div class="form-row">
              <label for="meet-edit-venue">${escapeHtml(t.fieldVenue)}</label>
              <input type="text" id="meet-edit-venue" autocomplete="off">
            </div>
            <div class="form-row">
              <label for="meet-edit-city">${escapeHtml(t.fieldCity)}</label>
              <input type="text" id="meet-edit-city" autocomplete="off">
            </div>
            <div class="form-row-pair">
              <div class="form-row">
                <label for="meet-edit-start">${escapeHtml(t.fieldStartDate)}</label>
                <input type="date" id="meet-edit-start">
              </div>
              <div class="form-row">
                <label for="meet-edit-end">${escapeHtml(t.fieldEndDate)}</label>
                <input type="date" id="meet-edit-end">
              </div>
            </div>
            <div class="form-row">
              <label for="meet-edit-level">${escapeHtml(t.fieldLevel)}</label>
              <select id="meet-edit-level">${options}</select>
            </div>
            <p class="form-hint">${escapeHtml(t.editMeetHint)}</p>
            <p id="meet-edit-error" class="form-error" role="alert" hidden></p>
            <div class="dialog-actions">
              <button type="button" id="meet-edit-cancel" class="btn btn-secondary">${escapeHtml(t.cancel)}</button>
              <button type="submit" id="meet-edit-save" class="btn btn-primary">${escapeHtml(t.save)}</button>
            </div>
          </form>
        </dialog>`;
}

function renderMeetChecksDialog(t: (typeof ADMIN_TEXT)[Lang]): string {
  return `<dialog id="meet-checks-dialog" class="edit-dialog meet-checks-dialog" aria-labelledby="meet-checks-title">
          <div class="edit-form">
            <h2 id="meet-checks-title"></h2>
            <div id="meet-checks-body" class="meet-checks-body"></div>
            <div class="dialog-actions">
              <button type="button" id="meet-checks-close" class="btn btn-secondary">${escapeHtml(t.close)}</button>
            </div>
          </div>
        </dialog>`;
}

function renderClubMergeDialog(t: (typeof ADMIN_TEXT)[Lang]): string {
  return `<dialog id="merge-clubs-dialog" class="edit-dialog" aria-labelledby="merge-clubs-title" aria-describedby="merge-clubs-from merge-clubs-to">
          <div class="edit-form">
            <h2 id="merge-clubs-title"></h2>
            <p id="merge-clubs-from"></p>
            <p id="merge-clubs-to"></p>
            <div class="dialog-actions">
              <button type="button" id="merge-clubs-cancel" class="btn btn-secondary" commandfor="merge-clubs-dialog" command="close" autofocus>${escapeHtml(t.cancel)}</button>
              <button type="button" id="merge-clubs-confirm" class="btn btn-danger">${escapeHtml(t.mergeClubs)}</button>
            </div>
          </div>
        </dialog>`;
}

function renderClubUndoDialog(t: (typeof ADMIN_TEXT)[Lang]): string {
  return `<dialog id="club-undo-dialog" class="edit-dialog" aria-labelledby="club-undo-title" aria-describedby="club-undo-from club-undo-to">
          <div class="edit-form">
            <h2 id="club-undo-title"></h2>
            <p id="club-undo-from"></p>
            <p id="club-undo-to"></p>
            <div class="dialog-actions">
              <button type="button" id="club-undo-cancel" class="btn btn-secondary" commandfor="club-undo-dialog" command="close" autofocus>${escapeHtml(t.cancel)}</button>
              <button type="button" id="club-undo-confirm" class="btn btn-danger">${escapeHtml(t.yesUndo)}</button>
            </div>
          </div>
        </dialog>`;
}

function renderMeetUnpublishDialog(t: (typeof ADMIN_TEXT)[Lang]): string {
  return `<dialog id="meet-unpublish-dialog" class="edit-dialog" aria-labelledby="meet-unpublish-title" aria-describedby="meet-unpublish-name">
          <div class="edit-form">
            <h2 id="meet-unpublish-title"></h2>
            <p id="meet-unpublish-name"></p>
            <div class="dialog-actions">
              <button type="button" id="meet-unpublish-cancel" class="btn btn-secondary" commandfor="meet-unpublish-dialog" command="close" autofocus>${escapeHtml(t.cancel)}</button>
              <button type="button" id="meet-unpublish-confirm" class="btn btn-danger">${escapeHtml(t.meetsYesUnpublish)}</button>
            </div>
          </div>
        </dialog>`;
}

function renderRenameDialog(t: (typeof ADMIN_TEXT)[Lang]): string {
  return `<dialog id="rename-dialog" class="edit-dialog" aria-labelledby="rename-dialog-title">
          <form id="rename-form" class="edit-form" novalidate>
            <h2 id="rename-dialog-title"></h2>
            <div class="form-row">
              <label for="rename-input">${escapeHtml(t.newName)}</label>
              <input type="text" id="rename-input" maxlength="120" autocomplete="off">
            </div>
            <p id="rename-error" class="form-error" role="alert" hidden></p>
            <div class="dialog-actions">
              <button type="button" id="rename-cancel" class="btn btn-secondary">${escapeHtml(t.cancel)}</button>
              <button type="submit" id="rename-save" class="btn btn-primary">${escapeHtml(t.save)}</button>
            </div>
          </form>
        </dialog>`;
}

function renderSection(t: (typeof ADMIN_TEXT)[Lang], page: AdminPage): string {
  switch (page) {
    case "meets":
      return `<section class="admin-card" id="meets-section">
          <p class="section-desc">${escapeHtml(t.meetsDesc)}</p>
          <div class="table-toolbar" id="meets-toolbar">
            <div class="table-search-field">
              <label for="meets-search-input">${escapeHtml(t.meetsSearchLabel)}</label>
              <input type="search" id="meets-search-input" placeholder="${escapeHtml(t.meetsSearchPlaceholder)}" autocomplete="off">
            </div>
            <button type="button" id="meets-filters-toggle" class="btn btn-secondary filters-toggle" aria-expanded="false" aria-controls="meets-filters">${escapeHtml(t.meetsFiltersToggle)}</button>
            <div id="meets-filters" class="toolbar-filters">
              <div class="table-filter-field">
                <label for="meets-status-filter">${escapeHtml(t.meetsStatusFilterLabel)}</label>
                <select id="meets-status-filter">
                  <option value="">${escapeHtml(t.meetsStatusAll)}</option>
                  <option value="published">${escapeHtml(t.published)}</option>
                  <option value="unpublished">${escapeHtml(t.unpublished)}</option>
                </select>
              </div>
              <div class="table-filter-field">
                <label for="meets-season-filter">${escapeHtml(t.meetsSeasonFilterLabel)}</label>
                <select id="meets-season-filter"><option value="">${escapeHtml(t.meetsSeasonAll)}</option></select>
              </div>
              <div class="table-filter-field">
                <label for="meets-checks-filter">${escapeHtml(t.meetsChecksLabel)}</label>
                <select id="meets-checks-filter">
                  <option value="">${escapeHtml(t.meetsChecksAll)}</option>
                  <option value="clean">${escapeHtml(t.meetsChecksFilterClean)}</option>
                  <option value="review">${escapeHtml(t.meetsChecksFilterReview)}</option>
                </select>
              </div>
              <div id="meets-mobile-sort" class="mobile-sort-slot"></div>
            </div>
            <div class="table-toolbar-meta">
              <label class="select-all-field"><input type="checkbox" id="meets-select-all" disabled> <span>${escapeHtml(t.meetsSelectAllShown)}</span></label>
              <p id="meets-result-count" class="result-count" aria-live="polite"></p>
            </div>
            <details id="meets-paste" class="bulk-paste">
              <summary>${escapeHtml(t.meetsPasteLabel)}</summary>
              <textarea id="meets-paste-input" rows="3" aria-label="${escapeHtml(t.meetsPasteLabel)}" placeholder="${escapeHtml(t.meetsPastePlaceholder)}" spellcheck="false" autocomplete="off"></textarea>
              <button type="button" id="meets-paste-apply" class="btn btn-secondary btn-sm">${escapeHtml(t.meetsPasteApply)}</button>
              <p id="meets-paste-result" class="result-count" aria-live="polite"></p>
            </details>
          </div>
          <div id="meets-list"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
          <div id="meets-bulk-bar" class="bulk-bar" role="region" aria-label="${escapeHtml(t.meetsBulkBarLabel)}" hidden>
            <div class="bulk-bar-row">
              <p id="meets-selected-count" class="bulk-count" aria-live="polite"></p>
              <div id="meets-bulk-actions" class="bulk-actions">
                <button type="button" id="meets-bulk-publish" class="btn btn-primary btn-sm" disabled>${escapeHtml(t.publish)}</button>
                <button type="button" id="meets-bulk-unpublish" class="btn btn-secondary btn-sm" disabled>${escapeHtml(t.unpublish)}</button>
              </div>
            </div>
            <p id="meets-too-many" class="form-error" hidden>${escapeHtml(t.meetsSelectionTooMany)}</p>
          </div>
          ${renderMeetEditDialog(t)}
          ${renderMeetChecksDialog(t)}
          ${renderMeetUnpublishDialog(t)}
        </section>`;
    case "matches":
      return `<section class="admin-card" id="candidates-section">
          <h2>${escapeHtml(t.candidatesTitle)} (<span id="candidates-count">0</span>)</h2>
          <div id="candidates-list" class="candidates-list">
            <p class="loading-state">${escapeHtml(t.candidatesLoading)}</p>
          </div>
        </section>
        <section class="admin-card" id="merges-section">
          <h2>${escapeHtml(t.mergesTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.mergesDesc)}</p>
          <div id="merges-list"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>`;
    case "clubs":
      return `<section class="admin-card" id="clubs-section">
          <h2>${escapeHtml(t.clubsTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.clubsDesc)}</p>
          <form id="merge-clubs-form" class="merge-form">
            <div class="form-row">
              <label for="from-club-input">${escapeHtml(t.fromClub)}</label>
              <input type="text" id="from-club-input" list="merge-clubs-options" placeholder="${escapeHtml(t.chooseSource)}" autocomplete="off">
            </div>
            <div class="form-row">
              <label for="to-club-input">${escapeHtml(t.toClub)}</label>
              <input type="text" id="to-club-input" list="merge-clubs-options" placeholder="${escapeHtml(t.chooseTarget)}" autocomplete="off">
            </div>
            <datalist id="merge-clubs-options"></datalist>
            <button type="button" id="merge-clubs-button" class="btn btn-primary" commandfor="merge-clubs-dialog" command="show-modal">${escapeHtml(t.mergeClubs)}</button>
          </form>
          ${renderClubMergeDialog(t)}
        </section>
        <section class="admin-card" id="club-merges-section">
          <h2>${escapeHtml(t.clubMergesTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.clubMergesDesc)}</p>
          <div id="club-merges-list"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
          ${renderClubUndoDialog(t)}
        </section>
        <section class="admin-card" id="club-names-section">
          <h2>${escapeHtml(t.clubsListTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.clubsListDesc)}</p>
          <div id="clubs-list"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
          ${renderRenameDialog(t)}
        </section>`;
    case "divers":
      return `<section class="admin-card" id="hide-requests-section">
          <h2>${escapeHtml(t.hideRequestsTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.hideRequestsDesc)}</p>
          <div id="hide-requests-list"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>
        <section class="admin-card" id="sign-in-removals-section">
          <h2>${escapeHtml(t.signInRemovalsTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.signInRemovalsDesc)}</p>
          <div id="sign-in-removals-list"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>
        <section class="admin-card" id="divers-section">
          <h2>${escapeHtml(t.diversTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.diversDesc)}</p>
          <div class="search-row">
            <label for="diver-search-input" class="sr-only">${escapeHtml(t.searchLabel)}</label>
            <input type="search" id="diver-search-input" placeholder="${escapeHtml(t.searchPlaceholder)}" autocomplete="off">
            <button type="button" id="diver-search-button" class="btn btn-secondary">${escapeHtml(t.search)}</button>
          </div>
          <div id="divers-mobile-sort" class="mobile-sort-slot"></div>
          <div id="divers-results" class="divers-results"></div>
          ${renderRenameDialog(t)}
        </section>`;
    case "status":
      return `<section class="admin-card" id="status-budget-section">
          <h2>${escapeHtml(t.statusBudgetTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.statusBudgetDesc)}</p>
          <div id="status-budget"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>
        <section class="admin-card" id="status-calendar-section">
          <h2>${escapeHtml(t.statusCalendarTitle)}</h2>
          <div id="status-calendar"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>
        <section class="admin-card" id="status-runs-section">
          <h2>${escapeHtml(t.statusRunsTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.statusRunsDesc)}</p>
          <div id="status-runs"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>
        <section class="admin-card" id="status-problems-section">
          <h2>${escapeHtml(t.statusProblemsTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.statusProblemsDesc)}</p>
          <div id="status-problems"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>
        <section class="admin-card" id="status-hidden-section">
          <h2>${escapeHtml(t.statusHiddenTitle)}</h2>
          <p class="section-desc">${escapeHtml(t.statusHiddenDesc)}</p>
          <div id="status-hidden"><p class="loading-state">${escapeHtml(t.loading)}</p></div>
        </section>`;
  }
}

export const CSP_HEADER =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function renderAdminPage(
  lang: Lang,
  url: URL,
  page: AdminPage,
  email: string,
  railCollapsed: boolean,
): Response {
  const t = ADMIN_TEXT[lang];
  const activeDescriptor = ADMIN_NAV_ITEMS.find((item) => item.page === page) ?? ADMIN_NAV_ITEMS[0];
  const sectionTitle = t[activeDescriptor.key];
  const textJson = JSON.stringify(t).replace(/</g, "\\u003c");
  const railLinks = renderRailLinks(t, page, "rail-link", true, true);
  const drawerLinks = renderRailLinks(t, page, "rail-link", true, false);
  const tabLinks = renderRailLinks(t, page, "tab-link", false, false);
  const desktopFooter = renderAccountBlock(lang, url, email, "desktop");
  const drawerFooter = renderAccountBlock(lang, url, email, "drawer");
  const frameClass =
    page === "meets" || page === "status" ? "page-frame" : "page-frame page-frame-compact";
  const railState = railCollapsed ? "collapsed" : "expanded";
  const toggleLabel = railCollapsed ? t.expandRail : t.collapseRail;

  const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(sectionTitle)} · DiveTen Admin</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/admin/admin.css">
</head>
<body>
  <a href="#main" class="skip-link">${escapeHtml(t.skipContent)}</a>
  <div class="admin-shell" data-rail="${railState}">
    <aside id="admin-sidebar" class="admin-sidebar">
      <div class="rail-header">
        <a class="rail-brand" href="/admin">
          <img class="rail-brand-mark" src="/favicon.svg" width="32" height="32" alt="">
          <span class="rail-brand-text">DiveTen Admin</span>
          <span class="rail-tooltip" aria-hidden="true">DiveTen Admin</span>
        </a>
        <button type="button" id="rail-toggle-btn" class="rail-toggle" aria-controls="admin-sidebar" aria-expanded="${railCollapsed ? "false" : "true"}" aria-label="${escapeHtml(toggleLabel)}">
          ${ICON_PANEL_LEFT_CLOSE}${ICON_PANEL_LEFT_OPEN}
          <span class="rail-tooltip" aria-hidden="true">${escapeHtml(toggleLabel)}</span>
        </button>
      </div>
      <nav class="rail-nav" aria-label="${escapeHtml(t.navigation)}">
        ${railLinks}
      </nav>
      ${desktopFooter}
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
        ${drawerLinks}
      </nav>
      ${drawerFooter}
    </div>

    <main id="main" tabindex="-1" class="admin-main">
      <div class="${frameClass}">
        <h1 class="page-title">${escapeHtml(sectionTitle)}</h1>
        ${renderSection(t, page)}
      </div>
    </main>
  </div>
  <div id="notice-container" class="toast-stack"></div>
  <script type="application/json" id="admin-text">${textJson}</script>
  <script src="/admin/admin.js" type="module"></script>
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
