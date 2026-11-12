import { droppedScoreIndexes } from "../../src/domain/scoring.ts";
import type { EventTable } from "../db.ts";
import {
  APP_TEXT,
  boardLabel,
  eventLabel,
  fmt,
  formatDateRange,
  type Lang,
  langSwitchHref,
  roundLabel,
} from "../i18n.ts";
import type {
  ClubAthleteRow,
  ClubMeetRow,
  ClubRow,
  DiveRow,
  DiverResultRow,
  DiverSummaryRow,
  EntryDiverRow,
  EntryRow,
  EventDetail,
  EventRow,
  PublishedMeetDetail,
  PublishedMeetRow,
} from "./data.ts";

export interface AppPageContext {
  lang: Lang;
  url: URL;
  railCollapsed: boolean;
}

export interface MeetsListState {
  query: string;
  sort: "name" | "dates" | "events" | "athletes";
  dir: "asc" | "desc";
}

export interface ClubsListState {
  query: string;
  sort: "code" | "name" | "athletes" | "meets";
  dir: "asc" | "desc";
}

const APPARATUS_ORDER: Array<EventTable["apparatus"]> = [
  "1m",
  "3m",
  "platform",
  "synchro_3m",
  "synchro_10m",
  "team",
  null,
];

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function svgIcon(size: number, className: string, body: string): string {
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

const ICON_CALENDAR_DAYS = svgIcon(
  16,
  "nav-icon",
  '<path d="M8 2v3"/><path d="M16 2v3"/><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M8 13h.01"/><path d="M12 13h.01"/><path d="M16 13h.01"/><path d="M8 17h.01"/><path d="M12 17h.01"/><path d="M16 17h.01"/>',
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

const ICON_PANEL_LEFT_CLOSE = svgIcon(
  16,
  "nav-icon rail-toggle-icon",
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
);

const ICON_PANEL_LEFT_OPEN = svgIcon(
  16,
  "nav-icon rail-toggle-icon",
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
);

function railToggleHref(url: URL, collapsed: boolean): string {
  const target = new URL(url.href);
  target.searchParams.set("rail", collapsed ? "expanded" : "collapsed");
  return target.href;
}

export function buildQueryHref(url: URL, updates: Record<string, string | null>): string {
  const target = new URL(url.href);
  for (const [k, v] of Object.entries(updates)) {
    if (v === null) {
      target.searchParams.delete(k);
    } else {
      target.searchParams.set(k, v);
    }
  }
  return `${target.pathname}${target.search}`;
}

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

function renderBreadcrumbs(crumbs: BreadcrumbItem[], t: (typeof APP_TEXT)["fr" | "en"]): string {
  if (crumbs.length === 0) return "";
  const items = crumbs
    .map((c, i) => {
      const isLast = i === crumbs.length - 1;
      if (isLast || !c.href) {
        return `<li class="breadcrumb-item" aria-current="page">${c.label}</li>`;
      }
      return `<li class="breadcrumb-item"><a href="${escapeHtml(c.href)}">${c.label}</a></li>`;
    })
    .join('<li class="breadcrumb-sep" aria-hidden="true">/</li>');
  return `<nav class="breadcrumbs" aria-label="${escapeHtml(t.breadcrumbs)}"><ol class="breadcrumb-list">${items}</ol></nav>`;
}

function rankBadge(
  rank: number | null,
  status: "ranked" | "exhibition",
  t: (typeof APP_TEXT)["fr" | "en"],
): string {
  if (status === "exhibition") {
    return `<abbr title="${escapeHtml(t.exhibitionTitle)}">${escapeHtml(t.exhibition)}</abbr>`;
  }
  if (rank === null) return "";
  if (rank === 1) return '<span class="medal medal-1">1</span>';
  if (rank === 2) return '<span class="medal medal-2">2</span>';
  if (rank === 3) return '<span class="medal medal-3">3</span>';
  return String(rank);
}

export interface LayoutOptions {
  title: string;
  activeNav?: "meets" | "clubs" | "athletes";
  breadcrumbs?: BreadcrumbItem[];
  body: string;
}

export function layout(
  ctx: AppPageContext,
  { title, activeNav, breadcrumbs, body }: LayoutOptions,
): string {
  const { lang, url, railCollapsed } = ctx;
  const t = APP_TEXT[lang];
  const frHref = escapeHtml(langSwitchHref(url, "fr"));
  const enHref = escapeHtml(langSwitchHref(url, "en"));
  const toggleHref = escapeHtml(railToggleHref(url, railCollapsed));
  const toggleLabel = railCollapsed ? t.expandRail : t.collapseRail;
  const toggleIcon = railCollapsed ? ICON_PANEL_LEFT_OPEN : ICON_PANEL_LEFT_CLOSE;
  const breadcrumbsHtml = breadcrumbs ? renderBreadcrumbs(breadcrumbs, t) : "";

  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(title)} · DiveTen</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <a href="#main" class="skip-link">${escapeHtml(t.skipToContent)}</a>
  <div class="app-shell"${railCollapsed ? ' data-rail="collapsed"' : ""}>
    <aside class="app-sidebar" aria-label="${escapeHtml(t.navigation)}">
      <div class="rail-header">
        <a class="rail-brand" href="/meets" aria-label="DiveTen">
          <img class="rail-brand-mark" src="/favicon.svg" width="32" height="32" alt="">
          <span class="rail-brand-text">DiveTen</span>
        </a>
      </div>
      <nav class="rail-nav" aria-label="${escapeHtml(t.navigation)}">
        <a href="/meets" class="nav-item"${activeNav === "meets" ? ' aria-current="page"' : ""}>
          ${ICON_CALENDAR_DAYS}
          <span class="nav-label">${escapeHtml(t.navMeets)}</span>
        </a>
        <a href="/clubs" class="nav-item"${activeNav === "clubs" ? ' aria-current="page"' : ""}>
          ${ICON_BUILDING_2}
          <span class="nav-label">${escapeHtml(t.navClubs)}</span>
        </a>
        <a href="/athletes" class="nav-item"${activeNav === "athletes" ? ' aria-current="page"' : ""}>
          ${ICON_USERS}
          <span class="nav-label">${escapeHtml(t.navAthletes)}</span>
        </a>
      </nav>
      <div class="rail-footer">
        <nav class="lang-switch" aria-label="${escapeHtml(t.language)}">
          <a href="${frHref}"${lang === "fr" ? ' aria-current="true"' : ""}>FR</a>
          <a href="${enHref}"${lang === "en" ? ' aria-current="true"' : ""}>EN</a>
        </nav>
        <a href="${toggleHref}" class="rail-toggle-link" aria-label="${escapeHtml(toggleLabel)}">
          ${toggleIcon}
          <span class="nav-label">${escapeHtml(toggleLabel)}</span>
        </a>
      </div>
    </aside>
    <div class="app-main-wrap">
      <header class="mobile-header">
        <div class="mobile-bar">
          <button type="button" class="menu-btn" popovertarget="app-menu" aria-label="${escapeHtml(t.openMenu)}">${ICON_MENU}</button>
          <a class="mobile-brand" href="/meets">
            <img class="mobile-brand-mark" src="/favicon.svg" width="32" height="32" alt="">
            <span>DiveTen</span>
          </a>
        </div>
      </header>
      <div id="app-menu" class="app-drawer" popover="auto">
        <div class="drawer-header">
          <a class="drawer-brand" href="/meets">
            <img class="drawer-brand-mark" src="/favicon.svg" width="32" height="32" alt="">
            <span>DiveTen</span>
          </a>
          <button type="button" class="menu-btn close-btn" popovertarget="app-menu" popovertargetaction="hide" autofocus aria-label="${escapeHtml(t.closeMenu)}">${ICON_X}</button>
        </div>
        <nav class="drawer-nav" aria-label="${escapeHtml(t.menu)}">
          <a href="/meets" class="drawer-nav-item"${activeNav === "meets" ? ' aria-current="page"' : ""}>
            ${ICON_CALENDAR_DAYS}
            <span>${escapeHtml(t.navMeets)}</span>
          </a>
          <a href="/clubs" class="drawer-nav-item"${activeNav === "clubs" ? ' aria-current="page"' : ""}>
            ${ICON_BUILDING_2}
            <span>${escapeHtml(t.navClubs)}</span>
          </a>
          <a href="/athletes" class="drawer-nav-item"${activeNav === "athletes" ? ' aria-current="page"' : ""}>
            ${ICON_USERS}
            <span>${escapeHtml(t.navAthletes)}</span>
          </a>
        </nav>
        <div class="drawer-footer">
          <nav class="lang-switch" aria-label="${escapeHtml(t.language)}">
            <a href="${frHref}"${lang === "fr" ? ' aria-current="true"' : ""}>FR</a>
            <a href="${enHref}"${lang === "en" ? ' aria-current="true"' : ""}>EN</a>
          </nav>
        </div>
      </div>
      ${breadcrumbsHtml}
      <main id="main" tabindex="-1">
        ${body}
      </main>
    </div>
  </div>
</body>
</html>`;
}

export function renderMeetsPage(
  ctx: AppPageContext,
  meets: PublishedMeetRow[],
  state: MeetsListState,
): string {
  const t = APP_TEXT[ctx.lang];
  const clearHref = escapeHtml(buildQueryHref(ctx.url, { q: null }));

  const buildHeader = (
    key: "name" | "dates" | "events" | "athletes",
    label: string,
    isNum = false,
  ) => {
    const isActive = state.sort === key;
    const nextDir = isActive
      ? state.dir === "asc"
        ? "desc"
        : "asc"
      : key === "dates"
        ? "desc"
        : "asc";
    const ariaSort = isActive
      ? ` aria-sort="${state.dir === "asc" ? "ascending" : "descending"}"`
      : "";
    const href = escapeHtml(buildQueryHref(ctx.url, { sort: key, dir: nextDir }));
    const sortIndicator = isActive ? (state.dir === "asc" ? " ↑" : " ↓") : "";
    return `<th class="sortable${isNum ? " num" : ""}"${ariaSort}><a href="${href}">${escapeHtml(label)}${sortIndicator}</a></th>`;
  };

  const rowsHtml = meets
    .map((m) => {
      const dates = formatDateRange(m.start_date, m.end_date, ctx.lang);
      return `<tr class="card-row">
  <td class="col-meet" data-label="${escapeHtml(t.colMeet)}">
    <a href="/meets/${encodeURIComponent(m.slug)}" class="meet-link">${escapeHtml(m.name)}</a>
    ${m.venue ? `<div class="venue">${escapeHtml(m.venue)}</div>` : ""}
  </td>
  <td class="col-dates" data-label="${escapeHtml(t.colDates)}">${escapeHtml(dates)}</td>
  <td class="col-events num" data-label="${escapeHtml(t.colEvents)}">${m.event_count}</td>
  <td class="col-athletes num" data-label="${escapeHtml(t.colAthletes)}">${m.athlete_count}</td>
</tr>`;
    })
    .join("");

  const tableOrEmpty =
    meets.length === 0
      ? `<p class="empty">${escapeHtml(state.query ? t.noMeetsFound : t.noMeets)}</p>`
      : `<div class="table-wrap">
  <table class="responsive-table">
    <thead>
      <tr>
        ${buildHeader("name", t.colMeet)}
        ${buildHeader("dates", t.colDates)}
        ${buildHeader("events", t.colEvents, true)}
        ${buildHeader("athletes", t.colAthletes, true)}
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</div>`;

  const body = `<h1>${escapeHtml(t.navMeets)}</h1>
<form method="get" action="/meets" class="search-form">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  <label for="q" class="sr-only">${escapeHtml(t.colMeet)}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(state.query)}" placeholder="${escapeHtml(t.searchPlaceholder)}" autocomplete="off">
    <input type="hidden" name="sort" value="${escapeHtml(state.sort)}">
    <input type="hidden" name="dir" value="${escapeHtml(state.dir)}">
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
  ${state.query ? `<a href="${clearHref}" class="clear-search">${escapeHtml(t.clearSearch)}</a>` : ""}
</form>
<form method="get" action="/meets" class="mobile-sort-form">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  ${state.query ? `<input type="hidden" name="q" value="${escapeHtml(state.query)}">` : ""}
  <div class="mobile-sort-controls">
    <label for="m-sort">${escapeHtml(t.sortBy)}</label>
    <select id="m-sort" name="sort">
      <option value="dates"${state.sort === "dates" ? " selected" : ""}>${escapeHtml(t.colDates)}</option>
      <option value="name"${state.sort === "name" ? " selected" : ""}>${escapeHtml(t.colMeet)}</option>
      <option value="events"${state.sort === "events" ? " selected" : ""}>${escapeHtml(t.colEvents)}</option>
      <option value="athletes"${state.sort === "athletes" ? " selected" : ""}>${escapeHtml(t.colAthletes)}</option>
    </select>
    <label for="m-dir">${escapeHtml(t.sortDirection)}</label>
    <select id="m-dir" name="dir">
      <option value="desc"${state.dir === "desc" ? " selected" : ""}>${escapeHtml(t.sortDesc)}</option>
      <option value="asc"${state.dir === "asc" ? " selected" : ""}>${escapeHtml(t.sortAsc)}</option>
    </select>
    <button type="submit">${escapeHtml(t.applySort)}</button>
  </div>
</form>
${tableOrEmpty}`;

  return layout(ctx, {
    title: t.navMeets,
    activeNav: "meets",
    body,
  });
}

export function renderClubsPage(
  ctx: AppPageContext,
  clubs: ClubRow[],
  state: ClubsListState,
): string {
  const t = APP_TEXT[ctx.lang];
  const clearHref = escapeHtml(buildQueryHref(ctx.url, { q: null }));

  const buildHeader = (
    key: "code" | "name" | "athletes" | "meets",
    label: string,
    isNum = false,
  ) => {
    const isActive = state.sort === key;
    const nextDir = isActive ? (state.dir === "asc" ? "desc" : "asc") : "asc";
    const ariaSort = isActive
      ? ` aria-sort="${state.dir === "asc" ? "ascending" : "descending"}"`
      : "";
    const href = escapeHtml(buildQueryHref(ctx.url, { sort: key, dir: nextDir }));
    const sortIndicator = isActive ? (state.dir === "asc" ? " ↑" : " ↓") : "";
    return `<th class="sortable${isNum ? " num" : ""}"${ariaSort}><a href="${href}">${escapeHtml(label)}${sortIndicator}</a></th>`;
  };

  const rowsHtml = clubs
    .map(
      (c) => `<tr class="card-row">
  <td class="col-code" data-label="${escapeHtml(t.colCode)}"><a href="/clubs/${encodeURIComponent(c.id)}">${escapeHtml(c.code)}</a></td>
  <td class="col-name" data-label="${escapeHtml(t.colName)}"><a href="/clubs/${encodeURIComponent(c.id)}">${escapeHtml(c.name)}</a></td>
  <td class="col-athletes num" data-label="${escapeHtml(t.colAthletes)}">${c.athlete_count}</td>
  <td class="col-meets num" data-label="${escapeHtml(t.colMeets)}">${c.meet_count}</td>
</tr>`,
    )
    .join("");

  const tableOrEmpty =
    clubs.length === 0
      ? `<p class="empty">${escapeHtml(t.noClubs)}</p>`
      : `<div class="table-wrap">
  <table class="responsive-table">
    <thead>
      <tr>
        ${buildHeader("code", t.colCode)}
        ${buildHeader("name", t.colName)}
        ${buildHeader("athletes", t.colAthletes, true)}
        ${buildHeader("meets", t.colMeets, true)}
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</div>`;

  const body = `<h1>${escapeHtml(t.navClubs)}</h1>
<form method="get" action="/clubs" class="search-form">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  <label for="q" class="sr-only">${escapeHtml(t.colName)}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(state.query)}" placeholder="${escapeHtml(t.searchPlaceholder)}" autocomplete="off">
    <input type="hidden" name="sort" value="${escapeHtml(state.sort)}">
    <input type="hidden" name="dir" value="${escapeHtml(state.dir)}">
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
  ${state.query ? `<a href="${clearHref}" class="clear-search">${escapeHtml(t.clearSearch)}</a>` : ""}
</form>
<form method="get" action="/clubs" class="mobile-sort-form">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  ${state.query ? `<input type="hidden" name="q" value="${escapeHtml(state.query)}">` : ""}
  <div class="mobile-sort-controls">
    <label for="m-sort">${escapeHtml(t.sortBy)}</label>
    <select id="m-sort" name="sort">
      <option value="code"${state.sort === "code" ? " selected" : ""}>${escapeHtml(t.colCode)}</option>
      <option value="name"${state.sort === "name" ? " selected" : ""}>${escapeHtml(t.colName)}</option>
      <option value="athletes"${state.sort === "athletes" ? " selected" : ""}>${escapeHtml(t.colAthletes)}</option>
      <option value="meets"${state.sort === "meets" ? " selected" : ""}>${escapeHtml(t.colMeets)}</option>
    </select>
    <label for="m-dir">${escapeHtml(t.sortDirection)}</label>
    <select id="m-dir" name="dir">
      <option value="asc"${state.dir === "asc" ? " selected" : ""}>${escapeHtml(t.sortAsc)}</option>
      <option value="desc"${state.dir === "desc" ? " selected" : ""}>${escapeHtml(t.sortDesc)}</option>
    </select>
    <button type="submit">${escapeHtml(t.applySort)}</button>
  </div>
</form>
${tableOrEmpty}`;

  return layout(ctx, {
    title: t.navClubs,
    activeNav: "clubs",
    body,
  });
}

export function renderClubPage(
  ctx: AppPageContext,
  club: ClubRow,
  athletes: ClubAthleteRow[],
  meets: ClubMeetRow[],
): string {
  const t = APP_TEXT[ctx.lang];

  const athletesRows = athletes
    .map(
      (a) => `<tr class="card-row" role="row">
  <td class="col-athlete" role="cell" aria-colindex="1" data-label="${escapeHtml(t.colAthlete)}"><a href="/athletes/${encodeURIComponent(a.id)}">${escapeHtml(a.display_name)}</a></td>
  <td class="col-latest-meet" role="cell" aria-colindex="2" data-label="${escapeHtml(t.latestMeet)}">
    <a href="/meets/${encodeURIComponent(a.latest_meet_slug)}">${escapeHtml(a.latest_meet_name)}</a>
    <div class="meta">${escapeHtml(formatDateRange(a.latest_meet_start_date, a.latest_meet_end_date, ctx.lang))}</div>
  </td>
</tr>`,
    )
    .join("");

  const meetsItems = meets
    .map((m) => {
      const dates = formatDateRange(m.start_date, m.end_date, ctx.lang);
      const meta = m.venue ? `${dates} · ${m.venue}` : dates;
      return `<li><a href="/meets/${encodeURIComponent(m.slug)}">${escapeHtml(m.name)}</a><div class="meta">${escapeHtml(meta)}</div></li>`;
    })
    .join("");

  const body = `<div class="header-card">
  <h1>${escapeHtml(club.name)}</h1>
  <div class="meta meta-counts">
    <span class="club-code-badge">${escapeHtml(club.code)}</span> · 
    <span>${club.athlete_count} ${escapeHtml(t.colAthletes.toLowerCase())}</span> · 
    <span>${club.meet_count} ${escapeHtml(t.colMeets.toLowerCase())}</span>
  </div>
</div>
<section class="content-section">
  <h2>${escapeHtml(t.clubAthletes)}</h2>
  <div class="table-wrap">
    <table class="responsive-table club-athletes-table" role="table" aria-colcount="2">
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" aria-colindex="1">${escapeHtml(t.colAthlete)}</th>
          <th role="columnheader" aria-colindex="2">${escapeHtml(t.latestMeet)}</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        ${athletesRows}
      </tbody>
    </table>
  </div>
</section>
<section class="content-section">
  <h2>${escapeHtml(t.clubMeets)}</h2>
  <ul class="meet-list club-meet-list">
    ${meetsItems}
  </ul>
</section>`;

  return layout(ctx, {
    title: `${club.code} — ${club.name}`,
    activeNav: "clubs",
    breadcrumbs: [
      { label: escapeHtml(t.navClubs), href: "/clubs" },
      { label: escapeHtml(club.name) },
    ],
    body,
  });
}

export function renderMeetPage(
  ctx: AppPageContext,
  meet: PublishedMeetDetail,
  events: EventRow[],
  selectedSex: "F" | "M" | "X" | null,
): string {
  const t = APP_TEXT[ctx.lang];
  const dates = formatDateRange(meet.start_date, meet.end_date, ctx.lang);
  const meta = meet.venue ? `${dates} · ${meet.venue}` : dates;

  let pdfLink = "";
  try {
    const parsed = new URL(meet.source_url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      pdfLink = `<p class="pdf-link-wrap"><a href="${escapeHtml(parsed.href)}" class="btn-pdf" target="_blank" rel="noopener noreferrer">${escapeHtml(t.originalPdf)}</a></p>`;
    }
  } catch {
    pdfLink = "";
  }

  const allHref = escapeHtml(buildQueryHref(ctx.url, { sex: null }));
  const fHref = escapeHtml(buildQueryHref(ctx.url, { sex: "F" }));
  const mHref = escapeHtml(buildQueryHref(ctx.url, { sex: "M" }));
  const xHref = escapeHtml(buildQueryHref(ctx.url, { sex: "X" }));

  const filterNav = `<nav class="filter-chips" aria-label="${escapeHtml(t.filterEvents)}">
  <a href="${allHref}" class="chip"${selectedSex === null ? ' aria-current="true"' : ""}>${escapeHtml(t.filterAll)}</a>
  <a href="${fHref}" class="chip"${selectedSex === "F" ? ' aria-current="true"' : ""}>${escapeHtml(t.filterGirls)}</a>
  <a href="${mHref}" class="chip"${selectedSex === "M" ? ' aria-current="true"' : ""}>${escapeHtml(t.filterBoys)}</a>
  <a href="${xHref}" class="chip"${selectedSex === "X" ? ' aria-current="true"' : ""}>${escapeHtml(t.filterMixed)}</a>
</nav>`;

  const filteredEvents =
    selectedSex === null ? events : events.filter((ev) => ev.sex === selectedSex);

  const byApparatus = new Map<EventTable["apparatus"], EventRow[]>();
  for (const ev of filteredEvents) {
    const list = byApparatus.get(ev.apparatus) ?? [];
    list.push(ev);
    byApparatus.set(ev.apparatus, list);
  }

  const groupsHtml =
    filteredEvents.length === 0
      ? `<p class="empty">${escapeHtml(t.noEventsMatching)}</p>`
      : APPARATUS_ORDER.filter((app) => (byApparatus.get(app)?.length ?? 0) > 0)
          .map((app) => {
            const groupEvents = byApparatus.get(app) ?? [];
            const items = groupEvents
              .map((ev) => {
                const rLbl = ev.round ? roundLabel(ev.round, ctx.lang) : null;
                const roundBdg = rLbl ? `<span class="badge-round">${escapeHtml(rLbl)}</span>` : "";
                const entryCount = `<span class="entry-count">${ev.entry_count}</span>`;
                return `<li>
  <a href="/meets/${encodeURIComponent(meet.slug)}/${ev.source_ordinal}" class="event-title-link">${escapeHtml(eventLabel(ev, ctx.lang))}</a>
  <div class="event-badges">${roundBdg}${entryCount}</div>
</li>`;
              })
              .join("");
            return `<section class="board-card"><h2>${escapeHtml(boardLabel(app, ctx.lang))}</h2><ul class="event-list">${items}</ul></section>`;
          })
          .join("");

  return layout(ctx, {
    title: meet.name,
    activeNav: "meets",
    breadcrumbs: [
      { label: escapeHtml(t.navMeets), href: "/meets" },
      { label: escapeHtml(meet.name) },
    ],
    body: `<div class="header-card">
  <h1>${escapeHtml(meet.name)}</h1>
  <p class="meta">${escapeHtml(meta)}</p>
  ${pdfLink}
</div>
${filterNav}
${groupsHtml}`,
  });
}

export function renderEventPage(
  ctx: AppPageContext,
  meet: PublishedMeetDetail,
  event: EventDetail,
  entries: EntryRow[],
  entryDivers: EntryDiverRow[],
): string {
  const t = APP_TEXT[ctx.lang];
  const label = eventLabel(event, ctx.lang);
  const diversByEntry = new Map<string, EntryDiverRow[]>();
  for (const d of entryDivers) {
    const list = diversByEntry.get(d.entry_id) ?? [];
    list.push(d);
    diversByEntry.set(d.entry_id, list);
  }

  const rowsHtml = entries
    .map((en) => {
      const rankHtml = rankBadge(en.rank, en.status, t);
      const diverLinks = (diversByEntry.get(en.id) ?? [])
        .map(
          (d) =>
            `<a href="/athletes/${encodeURIComponent(d.diver_id)}">${escapeHtml(d.display_name)}</a>`,
        )
        .join(" / ");
      const totalHref = `/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}/${en.source_ordinal}`;
      const rowClass = en.status === "exhibition" ? ' class="exhibition"' : "";
      const clubHtml = en.club
        ? en.club_id
          ? `<a href="/clubs/${encodeURIComponent(en.club_id)}">${escapeHtml(en.club)}</a>`
          : escapeHtml(en.club)
        : "";
      return `<tr${rowClass}>
  <td class="col-rank">${rankHtml}</td>
  <td class="col-athlete">${diverLinks}</td>
  <td class="col-club">${clubHtml}</td>
  <td class="num col-total"><a href="${totalHref}">${escapeHtml(en.total.toFixed(2))}</a></td>
</tr>`;
    })
    .join("");

  const body = `<header class="event-header">
  <h1>${escapeHtml(label)}</h1>
  <p class="meta"><a href="/meets/${encodeURIComponent(meet.slug)}">${escapeHtml(meet.name)}</a></p>
</header>
<table class="event-table">
  <thead>
    <tr>
      <th class="col-rank">${escapeHtml(t.colRank)}</th>
      <th class="col-athlete">${escapeHtml(t.colAthlete)}</th>
      <th class="col-club">${escapeHtml(t.colClub)}</th>
      <th class="num col-total">${escapeHtml(t.colTotal)}</th>
    </tr>
  </thead>
  <tbody>
    ${rowsHtml}
  </tbody>
</table>`;

  return layout(ctx, {
    title: `${label} — ${meet.name}`,
    activeNav: "meets",
    breadcrumbs: [
      { label: escapeHtml(t.navMeets), href: "/meets" },
      { label: escapeHtml(meet.name), href: `/meets/${encodeURIComponent(meet.slug)}` },
      { label: escapeHtml(label) },
    ],
    body,
  });
}

export function renderDivesPage(
  ctx: AppPageContext,
  meet: PublishedMeetDetail,
  event: EventDetail,
  entry: EntryRow,
  divers: EntryDiverRow[],
  dives: DiveRow[],
): string {
  const t = APP_TEXT[ctx.lang];
  const label = eventLabel(event, ctx.lang);
  const diverLinks = divers
    .map(
      (d) =>
        `<a href="/athletes/${encodeURIComponent(d.diver_id)}">${escapeHtml(d.display_name)}</a>`,
    )
    .join(" / ");

  const rankText =
    entry.status === "exhibition" ? t.exhibition : entry.rank !== null ? String(entry.rank) : "-";

  const clubHtml = entry.club
    ? entry.club_id
      ? `<p class="meta"><a href="/clubs/${encodeURIComponent(entry.club_id)}">${escapeHtml(entry.club)}</a></p>`
      : `<p class="meta">${escapeHtml(entry.club)}</p>`
    : "";

  const carriedHtml =
    entry.carried_total !== null
      ? `<p class="meta">${escapeHtml(fmt(t.carried, { points: entry.carried_total.toFixed(2) }))}</p>`
      : "";

  const rowsHtml = dives
    .map((dv) => {
      const codeText = dv.height ? `${dv.height.replace(/m$/i, " m")} ${dv.code}` : dv.code;
      let parsedScores: number[] = [];
      try {
        const raw = JSON.parse(dv.scores);
        if (Array.isArray(raw)) {
          parsedScores = raw.filter((v): v is number => typeof v === "number");
        }
      } catch {
        parsedScores = [];
      }
      const dropped = droppedScoreIndexes(parsedScores);
      const scoresHtml = parsedScores
        .map(
          (s, idx) =>
            `<span class="score${dropped?.has(idx) ? " dropped" : ""}">${s.toFixed(1)}</span>`,
        )
        .join(" ");
      const penaltyText = dv.penalty !== null && dv.penalty !== 0 ? `-${Math.abs(dv.penalty)}` : "";
      const pointsText = dv.performed === 0 ? t.notPerformed : dv.points.toFixed(2);
      const rowClass = dv.performed === 0 ? ' class="not-performed"' : "";
      return `<tr${rowClass} role="row">
  <td class="dive-col-round" role="cell" aria-colindex="1"><span class="dive-cell-label">${escapeHtml(t.scoreRound)} </span>${dv.round_no}</td>
  <td class="dive-col-code" role="cell" aria-colindex="2">${escapeHtml(codeText)}</td>
  <td class="dive-col-dd num" role="cell" aria-colindex="3"><span class="dive-cell-label">${escapeHtml(t.scoreDd)} </span>${dv.dd.toFixed(1)}</td>
  <td class="dive-col-scores" role="cell" aria-colindex="4"><span class="dive-cell-label">${escapeHtml(t.colScores)} </span><div class="scores-wrap">${scoresHtml}</div></td>
  <td class="dive-col-penalty num" role="cell" aria-colindex="5">${penaltyText ? `<span class="dive-cell-label">${escapeHtml(t.scorePenalty)} </span>${escapeHtml(penaltyText)}` : ""}</td>
  <td class="dive-col-points num" role="cell" aria-colindex="6"><span class="dive-cell-label">${escapeHtml(t.scorePoints)} </span>${escapeHtml(pointsText)}</td>
  <td class="dive-col-running num" role="cell" aria-colindex="7"><span class="dive-cell-label">${escapeHtml(t.scoreTotal)} </span>${dv.running_total.toFixed(2)}</td>
  <td class="dive-col-rank num" role="cell" aria-colindex="8"><span class="dive-cell-label">${escapeHtml(t.scoreRank)} </span>${dv.rank_after !== null ? String(dv.rank_after) : ""}</td>
</tr>`;
    })
    .join("");

  const body = `<div class="header-card">
  <h1>${diverLinks}</h1>
  <p class="meta"><a href="/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}">${escapeHtml(label)}</a> · <a href="/meets/${encodeURIComponent(meet.slug)}">${escapeHtml(meet.name)}</a></p>
  ${clubHtml}
  <p class="rank-summary">${escapeHtml(fmt(t.finalRank, { rank: rankText }))} — ${escapeHtml(entry.total.toFixed(2))}</p>
  ${carriedHtml}
  <p class="meta dropped-note">${escapeHtml(t.droppedNote)}</p>
</div>
<div class="table-wrap">
  <table class="dives-table" role="table" aria-colcount="8">
    <thead role="rowgroup">
      <tr role="row">
        <th class="dive-col-round" role="columnheader" aria-colindex="1">${escapeHtml(t.colRound)}</th>
        <th class="dive-col-code" role="columnheader" aria-colindex="2">${escapeHtml(t.colDive)}</th>
        <th class="dive-col-dd num" role="columnheader" aria-colindex="3">${escapeHtml(t.colDd)}</th>
        <th class="dive-col-scores" role="columnheader" aria-colindex="4">${escapeHtml(t.colScores)}</th>
        <th class="dive-col-penalty num" role="columnheader" aria-colindex="5">${escapeHtml(t.colPenalty)}</th>
        <th class="dive-col-points num" role="columnheader" aria-colindex="6">${escapeHtml(t.colPoints)}</th>
        <th class="dive-col-running num" role="columnheader" aria-colindex="7">${escapeHtml(t.colRunning)}</th>
        <th class="dive-col-rank num" role="columnheader" aria-colindex="8">${escapeHtml(t.colRankAfter)}</th>
      </tr>
    </thead>
    <tbody role="rowgroup">
      ${rowsHtml}
    </tbody>
  </table>
</div>`;

  const titleNames = divers.map((d) => d.display_name).join(" / ");
  return layout(ctx, {
    title: `${titleNames} — ${label}`,
    activeNav: "meets",
    breadcrumbs: [
      { label: escapeHtml(t.navMeets), href: "/meets" },
      { label: escapeHtml(meet.name), href: `/meets/${encodeURIComponent(meet.slug)}` },
      {
        label: escapeHtml(label),
        href: `/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}`,
      },
      { label: diverLinks },
    ],
    body,
  });
}

export function renderAthletesPage(
  ctx: AppPageContext,
  query: string,
  tooShort: boolean,
  athletes: DiverSummaryRow[],
  hasMore: boolean,
): string {
  const t = APP_TEXT[ctx.lang];
  let resultsHtml = "";
  if (tooShort) {
    resultsHtml = `<p class="meta">${escapeHtml(t.searchHint)}</p>`;
  } else if (athletes.length === 0) {
    resultsHtml = `<p class="empty">${escapeHtml(t.noAthletes)}</p>`;
  } else {
    const items = athletes
      .map(
        (d) =>
          `<li><a href="/athletes/${encodeURIComponent(d.id)}">${escapeHtml(d.display_name)}</a></li>`,
      )
      .join("");
    const moreHtml = hasMore ? `<p class="meta">${escapeHtml(t.tooMany)}</p>` : "";
    resultsHtml = `<ul class="athlete-list">${items}</ul>${moreHtml}`;
  }

  const body = `<h1>${escapeHtml(t.navAthletes)}</h1>
<form method="get" action="/athletes" class="search-form">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  <label for="q">${escapeHtml(t.searchLabel)}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(query)}" autocomplete="off">
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
</form>
${resultsHtml}`;

  return layout(ctx, {
    title: t.navAthletes,
    activeNav: "athletes",
    body,
  });
}

export function renderAthletePage(
  ctx: AppPageContext,
  athlete: DiverSummaryRow,
  results: DiverResultRow[],
): string {
  const t = APP_TEXT[ctx.lang];

  // Distinct clubs
  const clubLinks: string[] = [];
  const seenClubs = new Set<string>();
  for (const r of results) {
    if (r.club && !seenClubs.has(r.club)) {
      seenClubs.add(r.club);
      if (r.club_id) {
        clubLinks.push(
          `<a href="/clubs/${encodeURIComponent(r.club_id)}">${escapeHtml(r.club)}</a>`,
        );
      } else {
        clubLinks.push(escapeHtml(r.club));
      }
    }
  }

  const clubsHtml =
    clubLinks.length > 0
      ? `<span class="athlete-clubs">${escapeHtml(t.clubs)} : ${clubLinks.join(", ")}</span>`
      : "";

  const meetGroups = new Map<
    string,
    {
      slug: string;
      name: string;
      start_date: string | null;
      end_date: string | null;
      rows: DiverResultRow[];
    }
  >();
  for (const r of results) {
    let group = meetGroups.get(r.slug);
    if (!group) {
      group = {
        slug: r.slug,
        name: r.name,
        start_date: r.start_date,
        end_date: r.end_date,
        rows: [],
      };
      meetGroups.set(r.slug, group);
    }
    group.rows.push(r);
  }

  const distinctMeetCount = meetGroups.size;
  const meetCountLabel =
    distinctMeetCount === 1
      ? t.meetCountSingle
      : fmt(t.meetCountPlural, { count: distinctMeetCount });

  const meetsHtml = Array.from(meetGroups.values())
    .map((m) => {
      const rowsHtml = m.rows
        .map((r) => {
          const eventHref = `/meets/${encodeURIComponent(m.slug)}/${r.event_ordinal}`;
          const divesHref = `${eventHref}/${r.entry_ordinal}`;
          const rankHtml = rankBadge(r.rank, r.status, t);
          const rowClass = r.status === "exhibition" ? ' class="exhibition"' : "";
          return `<tr${rowClass}>
  <td><a href="${eventHref}">${escapeHtml(eventLabel(r, ctx.lang))}</a></td>
  <td class="col-rank">${rankHtml}</td>
  <td class="num"><a href="${divesHref}">${escapeHtml(r.total.toFixed(2))}</a></td>
</tr>`;
        })
        .join("");

      return `<section class="content-section">
  <h2><a href="/meets/${encodeURIComponent(m.slug)}">${escapeHtml(m.name)}</a></h2>
  <p class="meta">${escapeHtml(formatDateRange(m.start_date, m.end_date, ctx.lang))}</p>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>${escapeHtml(t.results)}</th>
          <th class="col-rank">${escapeHtml(t.colRank)}</th>
          <th class="num">${escapeHtml(t.colTotal)}</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  </div>
</section>`;
    })
    .join("");

  const privacyHtml = `<p class="privacy-notice">${escapeHtml(t.privacyNotice)}</p>`;

  const body = `<div class="header-card">
  <h1>${escapeHtml(athlete.display_name)}</h1>
  <div class="meta meta-counts">
    ${clubsHtml ? `${clubsHtml} · ` : ""}
    <span class="meet-count">${escapeHtml(meetCountLabel)}</span>
  </div>
</div>
${meetsHtml}
${privacyHtml}`;

  return layout(ctx, {
    title: athlete.display_name,
    activeNav: "athletes",
    breadcrumbs: [
      { label: escapeHtml(t.navAthletes), href: "/athletes" },
      { label: escapeHtml(athlete.display_name) },
    ],
    body,
  });
}

export function renderNotFoundPage(ctx: AppPageContext): string {
  const t = APP_TEXT[ctx.lang];
  return layout(ctx, {
    title: t.notFound,
    body: `<h1>${escapeHtml(t.notFound)}</h1>`,
  });
}
