import type { Province, Provinces } from "../../src/domain/province.ts";
import { droppedScoreIndexes, droppedSynchroScoreIndexes } from "../../src/domain/scoring.ts";
import { DEFAULT_SOURCE_PAGES } from "../../src/ingest/source-pages.ts";
import { normalizeName } from "../../src/match/names.ts";
import type { EventTable } from "../db.ts";
import { decodeDiveCode } from "../dive-code.ts";
import { diveName, POSITIONS } from "../dive-names.ts";
import {
  APP_TEXT,
  APPARATUS_ORDER,
  boardLabel,
  calendarLinkLabel,
  cleanAgeGroup,
  eventLabel,
  fmt,
  formatDateRange,
  formatMonth,
  type Lang,
  langSwitchHref,
  PROVINCE_NAMES,
  sexWord,
} from "../i18n.ts";
import { APP_STORE_BANNER_META, APP_STORE_URL, type PublicPagePath } from "../public-pages.ts";
import {
  type CalendarState,
  calendarMonthRange,
  calendarSpan,
  defaultCalendarDay,
  filterCalendarEntries,
  monthWeeks,
  openingMonth,
  shiftMonth,
  sortCalendarEntries,
  splitCalendarEntries,
} from "./calendar.ts";
import type { ClubStats, Medals } from "./club-stats.ts";
import type { Comparison, TotalsPair } from "./compare.ts";
import type {
  BoardDds,
  CalendarEntryRow,
  CalendarSeasonRow,
  ClubAthleteRow,
  ClubMeetRow,
  ClubRow,
  DiveRow,
  DiverDiveRecord,
  DiverHistoryRow,
  DiverResultRow,
  DiverSearchRow,
  DiverSummaryRow,
  EntryDiverRow,
  EntryRow,
  EventDetail,
  EventRow,
  FollowedResultRow,
  PublishedMeetDetail,
  PublishedMeetRow,
} from "./data.ts";
import { FOLLOW_LIMIT } from "./follow.ts";
import { MEET_LEVELS, type MeetLevel, meetLevel } from "./level.ts";
import {
  BESTS_BOARDS,
  type BestDive,
  type BestsBoard,
  bestsBoard,
  bestsPeriods,
  type PersonalBest,
} from "./personal-best.ts";
import { type BestPlace, type Place, type ProgressSeries, progressSeries } from "./progress.ts";
import { type RankingList, type RankingRow, sortRankingLists } from "./rankings.ts";

export interface AppPageContext {
  lang: Lang;
  url: URL;
  railCollapsed: boolean;
  followedIds: string[];
  /** The province the lists show. */
  province: Province;
  /** The provinces this reader may choose; Quebec alone while the others are closed. */
  provinces: Provinces;
}

export interface MeetsListState {
  query: string;
  sort: "name" | "dates" | "events" | "athletes";
  dir: "asc" | "desc";
  level: MeetLevel | null;
  /** True when the list shows this season only and older or undated meets are left out. */
  earlierSeasons: boolean;
}

export interface ClubsListState {
  query: string;
  sort: "name" | "athletes" | "meets";
  dir: "asc" | "desc";
}

/** The diver page: by meet (the default) or by board (`?view=board`). */
export type AthleteView = "meets" | "board";

const LEVEL_LABELS: Record<
  MeetLevel,
  "levelRegional" | "levelProvincial" | "levelNational" | "levelInternational"
> = {
  regional: "levelRegional",
  provincial: "levelProvincial",
  national: "levelNational",
  international: "levelInternational",
};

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

const ICON_TROPHY = svgIcon(
  16,
  "nav-icon",
  '<path d="M10 14.66v1.626a2 2 0 0 1-.976 1.696A5 5 0 0 0 7 21.978"/><path d="M14 14.66v1.626a2 2 0 0 0 .976 1.696A5 5 0 0 1 17 21.978"/><path d="M18 9h1.5a1 1 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M6 9a6 6 0 0 0 12 0V3a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z"/><path d="M6 9H4.5a1 1 0 0 1 0-5H6"/>',
);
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

const ICON_PANEL_LEFT_CLOSE = svgIcon(
  20,
  "rail-toggle-icon",
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
);

const ICON_PANEL_LEFT_OPEN = svgIcon(
  20,
  "rail-toggle-icon",
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
);

const ICON_CHEVRON_RIGHT = svgIcon(16, "breadcrumb-sep", '<path d="m9 18 6-6-6-6"/>');

const ICON_SETTINGS = svgIcon(
  16,
  "nav-icon",
  '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
);

// The follow star: an outline that CSS fills while the toggle is pressed, and the mark on a
// followed diver in search results.
const STAR_SHAPE =
  '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>';
const ICON_STAR = svgIcon(20, "follow-star", STAR_SHAPE);
const ICON_STAR_MARK = svgIcon(16, "followed-star", STAR_SHAPE);

const NAV_ITEMS: Array<{
  id: "meets" | "calendar" | "athletes" | "clubs" | "settings";
  href: string;
  icon: string;
  label: "navMeets" | "navCalendar" | "navAthletes" | "navClubs" | "navSettings";
}> = [
  { id: "meets", href: "/meets", icon: ICON_TROPHY, label: "navMeets" },
  { id: "calendar", href: "/calendar", icon: ICON_CALENDAR_DAYS, label: "navCalendar" },
  { id: "athletes", href: "/athletes", icon: ICON_USERS, label: "navAthletes" },
  { id: "clubs", href: "/clubs", icon: ICON_BUILDING_2, label: "navClubs" },
  { id: "settings", href: "/settings", icon: ICON_SETTINGS, label: "navSettings" },
];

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

/**
 * The follow toggle: a GET form to `path` that sends `follow` or `unfollow` with the page's other
 * query parameters and returns to the button through `#follow-<id>`. Its name stays
 * "Suivre <name>" / "Follow <name>" in both states; aria-pressed and the filled star show the state.
 */
function followToggle(
  ctx: AppPageContext,
  path: string,
  diverId: string,
  name: string,
  following: boolean,
): string {
  const t = APP_TEXT[ctx.lang];
  const anchor = `follow-${encodeURIComponent(diverId)}`;
  const kept = [...ctx.url.searchParams]
    .filter(([key]) => key !== "follow" && key !== "unfollow")
    .map(
      ([key, value]) =>
        `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
    )
    .join("");
  return `<form method="get" action="${escapeHtml(path)}#${anchor}" class="follow-form"><input type="hidden" name="${following ? "unfollow" : "follow"}" value="${escapeHtml(diverId)}">${kept}<button type="submit" id="${anchor}" class="follow-toggle" aria-pressed="${following ? "true" : "false"}" aria-label="${escapeHtml(`${t.follow} ${name}`)}">${ICON_STAR}<span>${escapeHtml(t.follow)}</span></button></form>`;
}

/** "1 compétition" or "12 compétitions": the singular string for one, else the plural with {count}. */
function countText(count: number, single: string, plural: string): string {
  return count === 1 ? single : fmt(plural, { count });
}

/**
 * The muted second line of a meets or clubs row, shown on phones: the parts joined by " · " on one
 * line; only a part marked `shrink` (the venue) is cut with an ellipsis when the line is full.
 */
function rowSummary(parts: Array<{ text: string; shrink?: boolean }>): string {
  const spans = parts
    .filter((part) => part.text !== "")
    .map(
      (part, i) =>
        `<span${part.shrink ? ' class="row-summary-shrink"' : ""}>${i > 0 ? " · " : ""}${escapeHtml(part.text)}</span>`,
    );
  return `<div class="row-summary">${spans.join("")}</div>`;
}

/**
 * Sort chips, the same row at every width: one link per key. The active chip shows its direction
 * and flips it; another chip sorts by its key in that key's first direction. `href` returns an
 * escaped href.
 */
function renderSortChips<K extends string>(
  t: (typeof APP_TEXT)["fr" | "en"],
  keys: ReadonlyArray<{ key: K; label: string; first: "asc" | "desc" }>,
  state: { sort: K; dir: "asc" | "desc" },
  href: (updates: Record<string, string | null>) => string,
): string {
  const chips = keys
    .map(({ key, label, first }) => {
      const active = state.sort === key;
      const next = active ? (state.dir === "asc" ? "desc" : "asc") : first;
      const indicator = active ? (state.dir === "asc" ? " ↑" : " ↓") : "";
      return `<a href="${href({ sort: key, dir: next })}" class="chip"${active ? ' aria-current="true"' : ""}>${escapeHtml(label)}${indicator}</a>`;
    })
    .join("\n  ");
  return `<nav class="sort-chips" aria-label="${escapeHtml(t.sortBy)}">
  <span class="sort-chips-label">${escapeHtml(t.sortBy)}</span>
  ${chips}
</nav>`;
}

/** One step of the breadcrumb trail. `label` is plain text; it is escaped when rendered. */
export interface BreadcrumbItem {
  label: string;
  href?: string;
}

/**
 * Renders the trail. The last crumb is the current page and never a link. On phones only the
 * parent and the current crumb stay visible; the earlier ones are marked collapsible.
 */
function renderBreadcrumbs(crumbs: BreadcrumbItem[], t: (typeof APP_TEXT)["fr" | "en"]): string {
  if (crumbs.length === 0) return "";
  const last = crumbs.length - 1;
  const items = crumbs
    .map((c, i) => {
      const label = escapeHtml(c.label);
      const role =
        i === last
          ? " breadcrumb-current"
          : i === last - 1
            ? " breadcrumb-parent"
            : " breadcrumb-collapsible";
      const sep = i > 0 ? ICON_CHEVRON_RIGHT : "";
      const content =
        i === last || !c.href
          ? `<span class="breadcrumb-text"${i === last ? ' aria-current="page"' : ""} title="${label}">${label}</span>`
          : `<a class="breadcrumb-text" href="${escapeHtml(c.href)}" title="${label}">${label}</a>`;
      return `<li class="breadcrumb-item${role}">${sep}${content}</li>`;
    })
    .join("");
  return `<div class="app-topbar"><nav class="breadcrumbs" aria-label="${escapeHtml(t.breadcrumbs)}"><ol class="breadcrumb-list">${items}</ol></nav></div>`;
}

/** A public page in the reader's language: English readers land on its English half. */
function publicPageHref(path: PublicPagePath, lang: Lang): string {
  return lang === "en" ? `${path}#en` : path;
}

function langOptions(lang: Lang, url: URL): string {
  const option = (code: Lang, name: string) => {
    const current = code === lang ? ' aria-current="true"' : "";
    const href = escapeHtml(langSwitchHref(url, code));
    return `<a href="${href}" hreflang="${code}" lang="${code}" title="${name}"${current}>${code.toUpperCase()}</a>`;
  };
  return `${option("fr", "Français")}${option("en", "English")}`;
}

function renderLangSwitch(lang: Lang, url: URL, t: (typeof APP_TEXT)["fr" | "en"]): string {
  return `<nav class="lang-switch" aria-label="${escapeHtml(t.language)}">${langOptions(lang, url)}</nav>`;
}

function rankBadge(
  rank: number | null,
  status: EntryRow["status"],
  t: (typeof APP_TEXT)["fr" | "en"],
): string {
  if (status === "exhibition") {
    return `<abbr title="${escapeHtml(t.exhibitionTitle)}">${escapeHtml(t.exhibition)}</abbr>`;
  }
  if (rank === null) return "";
  // A visitor keeps the printed rank, which repeats the next diver's: no medal, a `V` tag.
  if (status === "visitor") {
    return `${rank} <abbr class="tag-visitor" title="${escapeHtml(t.visitorTitle)}">${escapeHtml(t.visitor)}</abbr>`;
  }
  if (rank === 1) return '<span class="medal medal-1">1</span>';
  if (rank === 2) return '<span class="medal medal-2">2</span>';
  if (rank === 3) return '<span class="medal medal-3">3</span>';
  return String(rank);
}

/**
 * A total that opens its dive sheet. Screen readers hear whose dives it opens; the total and its
 * chevron never wrap apart.
 */
function divesLink(
  href: string,
  name: string,
  total: number,
  t: (typeof APP_TEXT)["fr" | "en"],
  className?: string,
): string {
  const totalText = total.toFixed(2);
  const label = fmt(t.divesOf, { name, total: totalText });
  const cls = className ? ` class="${className}"` : "";
  return `<a${cls} href="${escapeHtml(href)}" aria-label="${escapeHtml(label)}">${escapeHtml(totalText)}&nbsp;<span aria-hidden="true">›</span></a>`;
}

/**
 * The line under a ranking that explains the HC (EX) and V tags its rows show, as rankBadge shows
 * them: exhibition always, visitor only with a rank. "" when no row shows one.
 */
function rankLegend(
  rows: ReadonlyArray<Pick<EntryRow, "rank" | "status">>,
  t: (typeof APP_TEXT)["fr" | "en"],
): string {
  const parts: string[] = [];
  if (rows.some((r) => r.status === "exhibition")) {
    parts.push(`${t.exhibition} = ${t.exhibitionTitle}`);
  }
  if (rows.some((r) => r.status === "visitor" && r.rank !== null)) {
    parts.push(`${t.visitor} = ${t.visitorTitle}`);
  }
  return parts.length === 0
    ? ""
    : `<p class="meta rank-legend">${escapeHtml(parts.join(" · "))}</p>`;
}

export interface LayoutOptions {
  title: string;
  activeNav?: "meets" | "calendar" | "athletes" | "clubs" | "settings";
  breadcrumbs?: BreadcrumbItem[];
  body: string;
}

export function layout(
  ctx: AppPageContext,
  { title, activeNav, breadcrumbs, body }: LayoutOptions,
): string {
  const { lang, url, railCollapsed } = ctx;
  const t = APP_TEXT[lang];
  const langSwitch = renderLangSwitch(lang, url, t);
  const toggleHref = escapeHtml(railToggleHref(url, railCollapsed));
  const toggleLabel = escapeHtml(railCollapsed ? t.expandRail : t.collapseRail);
  const toggleIcon = railCollapsed ? ICON_PANEL_LEFT_OPEN : ICON_PANEL_LEFT_CLOSE;
  const toggleLink = railCollapsed
    ? `<a href="${toggleHref}" class="rail-toggle-link" aria-label="${toggleLabel}" title="${toggleLabel}">${toggleIcon}</a>`
    : `<a href="${toggleHref}" class="rail-toggle-link">${toggleIcon}<span class="rail-toggle-label">${toggleLabel}</span></a>`;
  const breadcrumbsHtml = breadcrumbs ? renderBreadcrumbs(breadcrumbs, t) : "";
  // Every app page ends with the preview line; English readers land on the policy's English half.
  const previewNote = `<p class="privacy-notice preview-note">${escapeHtml(t.previewNote)} · <a href="${escapeHtml(publicPageHref("/privacy", lang))}">${escapeHtml(t.privacy)}</a></p>`;
  const current = (id: string) => (activeNav === id ? ' aria-current="page"' : "");
  const railItems = NAV_ITEMS.map(
    (item) =>
      `<a href="${item.href}" class="nav-item"${current(item.id)}>
          ${item.icon}
          <span class="nav-label">${escapeHtml(t[item.label])}</span>
        </a>`,
  ).join("\n        ");
  const tabItems = NAV_ITEMS.map(
    (item) =>
      `<a href="${item.href}" class="tab-item"${current(item.id)}>${item.icon}<span class="tab-label">${escapeHtml(t[item.label])}</span></a>`,
  ).join("\n        ");

  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <meta name="robots" content="noindex">
  ${APP_STORE_BANNER_META}
  <title>${escapeHtml(title)} · DiveTen</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/app.css">
  <meta name="description" content="${escapeHtml(t.metaDescription)}">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#164e63">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#083344">
  <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
  <script src="/app.js" defer></script>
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
        ${railItems}
      </nav>
      <div class="rail-footer">
        ${langSwitch}
        ${toggleLink}
      </div>
    </aside>
    <div class="app-main-wrap">
      <header class="mobile-header">
        <div class="mobile-bar">
          <a class="mobile-brand" href="/meets">
            <img class="mobile-brand-mark" src="/favicon.svg" width="32" height="32" alt="">
            <span>DiveTen</span>
          </a>
          ${langSwitch}
        </div>
      </header>
      <nav class="tab-bar" aria-label="${escapeHtml(t.navigation)}">
        ${tabItems}
      </nav>
      ${breadcrumbsHtml}
      <main id="main" tabindex="-1">
        ${body}
        ${previewNote}
      </main>
    </div>
  </div>
</body>
</html>`;
}

/** The empty meets list: a province other than Quebec is named. */
function noMeetsText({ lang, province }: AppPageContext): string {
  const t = APP_TEXT[lang];
  if (province === "QC") return t.noMeets;
  const name = lang === "fr" ? PROVINCE_NAMES[province].inFr : PROVINCE_NAMES[province].en;
  return fmt(t.noMeetsProvince, { province: name });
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
    col: number,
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
    return `<th class="sortable${isNum ? " num" : ""}" role="columnheader" aria-colindex="${col}"${ariaSort}><a href="${href}">${escapeHtml(label)}${sortIndicator}</a></th>`;
  };

  const rowHtml = (m: PublishedMeetRow) => {
    const dates = formatDateRange(m.start_date, m.end_date, ctx.lang);
    const level = meetLevel(m.level, m.name);
    const levelTag = level
      ? ` <span class="level-tag">${escapeHtml(t[LEVEL_LABELS[level]])}</span>`
      : "";
    const summary = rowSummary([
      { text: dates },
      { text: m.venue ?? "", shrink: true },
      { text: countText(m.event_count, t.eventCountSingle, t.eventCountPlural) },
      { text: countText(m.athlete_count, t.athleteCountSingle, t.athleteCountPlural) },
    ]);
    return `<tr class="card-row" role="row">
  <td class="col-meet" role="cell" aria-colindex="1" data-label="${escapeHtml(t.colMeet)}">
    <a href="/meets/${encodeURIComponent(m.slug)}" class="meet-link">${escapeHtml(m.name)}</a>${levelTag}
    ${m.venue ? `<div class="venue">${escapeHtml(m.venue)}</div>` : ""}
    ${summary}
  </td>
  <td class="col-dates" role="cell" aria-colindex="2" data-label="${escapeHtml(t.colDates)}">${escapeHtml(dates)}</td>
  <td class="col-events num" role="cell" aria-colindex="3" data-label="${escapeHtml(t.colEvents)}">${m.event_count}</td>
  <td class="col-athletes num" role="cell" aria-colindex="4" data-label="${escapeHtml(t.colAthletes)}">${m.athlete_count}</td>
</tr>`;
  };

  // Sorted by date, the list has one group per start month and undated meets last (the route
  // sorts them last in both directions). Other sorts keep one group with no heading.
  const groups: Array<{ label: string | null; meets: PublishedMeetRow[] }> = [];
  for (const m of meets) {
    const label = state.sort === "dates" ? (formatMonth(m.start_date, ctx.lang) ?? t.noDate) : null;
    const last = groups[groups.length - 1];
    if (last !== undefined && last.label === label) {
      last.meets.push(m);
    } else {
      groups.push({ label, meets: [m] });
    }
  }
  const bodiesHtml = groups
    .map((g) => {
      const heading =
        g.label === null
          ? ""
          : `<tr class="month-row" role="row"><th colspan="4" scope="rowgroup" role="rowheader" aria-colindex="1" aria-colspan="4">${escapeHtml(g.label)}</th></tr>`;
      return `<tbody role="rowgroup">
      ${heading}${g.meets.map(rowHtml).join("")}
    </tbody>`;
    })
    .join("\n    ");

  const tableOrEmpty =
    meets.length === 0
      ? `<p class="empty">${escapeHtml(state.query || state.level ? t.noMeetsFound : noMeetsText(ctx))}</p>`
      : `<div class="table-wrap">
  <table class="responsive-table compact-list" role="table" aria-colcount="4">
    <thead role="rowgroup">
      <tr role="row">
        ${buildHeader("name", t.colMeet, 1)}
        ${buildHeader("dates", t.colDates, 2)}
        ${buildHeader("events", t.colEvents, 3, true)}
        ${buildHeader("athletes", t.colAthletes, 4, true)}
      </tr>
    </thead>
    ${bodiesHtml}
  </table>
</div>`;

  // Older seasons and undated meets sit one plain link away, so it works without script.
  const earlierHtml = state.earlierSeasons
    ? `<p class="earlier-seasons"><a href="${escapeHtml(buildQueryHref(ctx.url, { seasons: "all" }))}">${escapeHtml(t.showEarlierSeasons)}</a></p>`
    : "";

  // Level chips: links only, so they work without script and offline for each URL opened before.
  const levelInput = state.level
    ? `<input type="hidden" name="level" value="${escapeHtml(state.level)}">`
    : "";
  const levelChip = (level: MeetLevel | null, label: string) =>
    `<a href="${escapeHtml(buildQueryHref(ctx.url, { level }))}" class="chip"${state.level === level ? ' aria-current="true"' : ""}>${escapeHtml(label)}</a>`;
  const levelNav = `<nav class="filter-chips" aria-label="${escapeHtml(t.filterLevel)}">
  ${levelChip(null, t.filterAll)}
  ${MEET_LEVELS.map((level) => levelChip(level, t[LEVEL_LABELS[level]])).join("\n  ")}
</nav>`;

  const sortHref = (updates: Record<string, string | null>) =>
    escapeHtml(buildQueryHref(ctx.url, updates));
  const sortChips = renderSortChips(
    t,
    [
      { key: "dates", label: t.colDates, first: "desc" },
      { key: "name", label: t.colMeet, first: "asc" },
      { key: "events", label: t.colEvents, first: "asc" },
      { key: "athletes", label: t.colAthletes, first: "asc" },
    ],
    state,
    sortHref,
  );

  const body = `<h1>${escapeHtml(t.navMeets)}</h1>
<p class="ranking-link"><a href="/ranking" class="chip">${escapeHtml(t.seasonRanking)}</a></p>
<form method="get" action="/meets" class="search-form">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  ${levelInput}
  <label for="q" class="sr-only">${escapeHtml(t.colMeet)}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(state.query)}" placeholder="${escapeHtml(t.searchPlaceholder)}" autocomplete="off">
    <input type="hidden" name="sort" value="${escapeHtml(state.sort)}">
    <input type="hidden" name="dir" value="${escapeHtml(state.dir)}">
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
  ${state.query ? `<a href="${clearHref}" class="clear-search">${escapeHtml(t.clearSearch)}</a>` : ""}
</form>
${sortChips}
${levelNav}
${tableOrEmpty}
${earlierHtml}`;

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
    key: "name" | "athletes" | "meets",
    label: string,
    col: number,
    isNum = false,
  ) => {
    const isActive = state.sort === key;
    const nextDir = isActive ? (state.dir === "asc" ? "desc" : "asc") : "asc";
    const ariaSort = isActive
      ? ` aria-sort="${state.dir === "asc" ? "ascending" : "descending"}"`
      : "";
    const href = escapeHtml(buildQueryHref(ctx.url, { sort: key, dir: nextDir }));
    const sortIndicator = isActive ? (state.dir === "asc" ? " ↑" : " ↓") : "";
    return `<th class="sortable${isNum ? " num" : ""}" role="columnheader" aria-colindex="${col}"${ariaSort}><a href="${href}">${escapeHtml(label)}${sortIndicator}</a></th>`;
  };

  const rowsHtml = clubs
    .map((c) => {
      const showCode = c.code !== c.name;
      const summary = rowSummary([
        { text: showCode ? c.code : "" },
        { text: countText(c.athlete_count, t.athleteCountSingle, t.athleteCountPlural) },
        { text: countText(c.meet_count, t.meetCountSingle, t.meetCountPlural) },
      ]);
      return `<tr class="card-row" role="row">
    <td class="col-name" role="cell" aria-colindex="1" data-label="${escapeHtml(t.colClub)}"><a href="/clubs/${encodeURIComponent(c.id)}">${escapeHtml(c.name)}</a>${showCode ? `<div class="club-code">${escapeHtml(c.code)}</div>` : ""}${summary}</td>
    <td class="col-athletes num" role="cell" aria-colindex="2" data-label="${escapeHtml(t.colAthletes)}">${c.athlete_count}</td>
    <td class="col-meets num" role="cell" aria-colindex="3" data-label="${escapeHtml(t.colMeets)}">${c.meet_count}</td>
  </tr>`;
    })
    .join("");

  const tableOrEmpty =
    clubs.length === 0
      ? `<p class="empty">${escapeHtml(t.noClubs)}</p>`
      : `<div class="table-wrap">
  <table class="responsive-table compact-list" role="table" aria-colcount="3">
    <thead role="rowgroup">
      <tr role="row">
        ${buildHeader("name", t.colClub, 1)}
        ${buildHeader("athletes", t.colAthletes, 2, true)}
        ${buildHeader("meets", t.colMeets, 3, true)}
      </tr>
    </thead>
    <tbody role="rowgroup">
      ${rowsHtml}
    </tbody>
  </table>
</div>`;

  const sortHref = (updates: Record<string, string | null>) =>
    escapeHtml(buildQueryHref(ctx.url, updates));
  const sortChips = renderSortChips(
    t,
    [
      { key: "name", label: t.colName, first: "asc" },
      { key: "athletes", label: t.colAthletes, first: "asc" },
      { key: "meets", label: t.colMeets, first: "asc" },
    ],
    state,
    sortHref,
  );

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
${sortChips}
${tableOrEmpty}`;

  return layout(ctx, {
    title: t.navClubs,
    activeNav: "clubs",
    body,
  });
}

/** Meets a club page lists before the "show all" disclosure. */
const CLUB_RECENT_MEETS = 10;

const MEDAL_KINDS = [
  { key: "gold", place: 1, label: "medalGold" },
  { key: "silver", place: 2, label: "medalSilver" },
  { key: "bronze", place: 3, label: "medalBronze" },
] as const;

/** The medals won as pills in their colours, each named; a dash when there is none. */
function medalTally(medals: Medals, t: (typeof APP_TEXT)["fr" | "en"]): string {
  const pills = MEDAL_KINDS.filter(({ key }) => medals[key] > 0).map(({ key, place, label }) => {
    const name = escapeHtml(t[label]);
    return `<span class="medal medal-${place}" title="${name}"><span class="sr-only">${name} </span>${medals[key]}</span>`;
  });
  return pills.length === 0 ? "—" : `<span class="medal-tally">${pills.join("")}</span>`;
}

function renderClubBest(ctx: AppPageContext, best: ClubStats["bestByApparatus"]): string {
  const t = APP_TEXT[ctx.lang];
  if (best.length === 0) return "";
  const boards = best
    .map(({ apparatus, athletes }) => {
      const rows = athletes
        .map(
          (a) => `<tr>
  <td><a href="/athletes/${encodeURIComponent(a.id)}">${escapeHtml(a.name)}</a></td>
  <td>${medalTally(a.medals, t)}</td>
</tr>`,
        )
        .join("");
      return `<h3>${escapeHtml(boardLabel(apparatus, ctx.lang))}</h3>
  <div class="table-wrap">
    <table class="board-table club-best-table">
      <thead>
        <tr>
          <th>${escapeHtml(t.colAthlete)}</th>
          <th>${escapeHtml(t.medals)}</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </div>`;
    })
    .join("\n  ");
  return `<section class="content-section">
  <h2>${escapeHtml(t.clubBest)}</h2>
  <p class="meta">${escapeHtml(t.clubBestNote)}</p>
  ${boards}
</section>`;
}

function renderClubAgeGroups(
  ageGroups: ClubStats["ageGroups"],
  t: (typeof APP_TEXT)["fr" | "en"],
): string {
  if (ageGroups.length === 0) return "";
  const items = ageGroups
    .map(({ ageGroup, athleteCount }) => {
      const name = ageGroup.length === 1 ? fmt(t.clubAgeGroup, { group: ageGroup }) : ageGroup;
      const count = countText(athleteCount, t.athleteCountSingle, t.athleteCountPlural);
      return `<li><strong>${escapeHtml(name)}</strong> · ${escapeHtml(count)}</li>`;
    })
    .join("");
  return `<section class="content-section">
  <h2>${escapeHtml(t.clubAgeGroups)}</h2>
  <ul class="club-age-groups">${items}</ul>
</section>`;
}

function renderClubSeasons(
  seasons: ClubStats["seasons"],
  t: (typeof APP_TEXT)["fr" | "en"],
): string {
  if (seasons.length === 0) return "";
  const rows = seasons
    .map(
      (s) => `<tr>
  <td>${escapeHtml(s.season)}</td>
  <td class="num">${s.meetCount}</td>
  <td class="num">${s.athleteCount}</td>
  <td>${medalTally(s.medals, t)}</td>
</tr>`,
    )
    .join("");
  return `<section class="content-section">
  <h2>${escapeHtml(t.clubSeasons)}</h2>
  <div class="table-wrap">
    <table class="board-table">
      <thead>
        <tr>
          <th>${escapeHtml(t.colSeason)}</th>
          <th class="num">${escapeHtml(t.colMeets)}</th>
          <th class="num">${escapeHtml(t.colAthletes)}</th>
          <th>${escapeHtml(t.medals)}</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </div>
</section>`;
}

function renderClubMeets(ctx: AppPageContext, meets: ClubMeetRow[]): string {
  const t = APP_TEXT[ctx.lang];
  const list = (items: ClubMeetRow[]) => `<ul class="meet-list club-meet-list">
    ${items
      .map((m) => {
        const dates = formatDateRange(m.start_date, m.end_date, ctx.lang);
        // A venue often names its city already.
        const city = m.city && !m.venue?.includes(m.city) ? m.city : null;
        const place = [m.venue, city].filter(Boolean).join(", ");
        const meta = place ? `${dates} · ${place}` : dates;
        return `<li><a href="/meets/${encodeURIComponent(m.slug)}">${escapeHtml(m.name)}</a><div class="meta">${escapeHtml(meta)}</div></li>`;
      })
      .join("")}
  </ul>`;
  const earlier = meets.slice(CLUB_RECENT_MEETS);
  const more =
    earlier.length === 0
      ? ""
      : `<details class="club-more-meets">
    <summary>${escapeHtml(fmt(t.clubAllMeets, { count: meets.length }))}</summary>
    ${list(earlier)}
  </details>`;
  return `<section class="content-section">
  <h2>${escapeHtml(t.clubMeets)}</h2>
  ${list(meets.slice(0, CLUB_RECENT_MEETS))}
  ${more}
</section>`;
}

/** What sets a ranking list apart within its age group: board, sex, dive count and heights. */
function rankingListLabel(list: RankingList, lang: Lang, withBoard: boolean): string {
  return [
    withBoard ? boardLabel(list.apparatus, lang) : "",
    // As the top result's booklet calls them ("Filles", "Femmes"); names mixed synchro too.
    sexWord(list.rows[0].result.title, list.sex, lang),
    diveCount(list.dives, APP_TEXT[lang]),
    list.heights.map(heightLabel).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One ranked athlete or pair: the whole row opens the result. */
function rankingRow(row: RankingRow, lang: Lang, label: string | null): string {
  const t = APP_TEXT[lang];
  const r = row.result;
  const names = row.athletes.map((a) => a.name).join(" / ");
  const date = formatDateRange(r.start_date, r.end_date, lang);
  const meta = [label === null ? "" : names, r.club ?? "", r.name, date].filter(Boolean);
  const rank =
    label === null
      ? `<span class="best-rank"><span class="sr-only">${escapeHtml(t.colRank)} </span>${row.rank}</span>`
      : "";
  return `<li><a class="best-row" href="/meets/${encodeURIComponent(r.slug)}/${r.event_ordinal}/${r.entry_ordinal}">
  ${rank}<span class="best-main"><strong>${escapeHtml(label ?? names)}</strong> <span class="meta">${escapeHtml(meta.join(" · "))}</span></span>
  <span class="best-points">${escapeHtml(row.total.toFixed(2))} <span aria-hidden="true">›</span></span>
</a></li>`;
}

export interface SeasonRankingState {
  /** The seasons with a published dated meet, newest first. */
  seasons: string[];
  /** null when there is none. */
  season: string | null;
  lists: RankingList[];
}

/**
 * The season ranking: one age group and board at a time (`?season=&group=&board=`), with a list per
 * sex, number of dives and dive heights.
 */
export function renderSeasonRankingPage(ctx: AppPageContext, state: SeasonRankingState): string {
  const t = APP_TEXT[ctx.lang];
  const lists = sortRankingLists(state.lists, ctx.lang);
  const groupKey = (list: RankingList) => normalizeName(cleanAgeGroup(list.ageGroup, "en"));
  const groups = new Map<string, string>();
  for (const list of lists) {
    if (!groups.has(groupKey(list))) {
      groups.set(groupKey(list), cleanAgeGroup(list.ageGroup, ctx.lang));
    }
  }
  const askedGroup = ctx.url.searchParams.get("group");
  const group =
    askedGroup !== null && groups.has(askedGroup) ? askedGroup : groups.keys().next().value;
  const inGroup = lists.filter((list) => groupKey(list) === group);
  const boards = APPARATUS_ORDER.filter((b) => inGroup.some((list) => list.apparatus === b));
  const askedBoard = ctx.url.searchParams.get("board");
  const board = boards.find((b) => b === askedBoard) ?? boards[0];

  const chip = (updates: Record<string, string | null>, label: string, current: boolean) =>
    `<a href="${escapeHtml(buildQueryHref(ctx.url, updates))}" class="chip"${current ? ' aria-current="true"' : ""}>${escapeHtml(label)}</a>`;
  const chips = (label: string, items: string[]) =>
    items.length === 0
      ? ""
      : `<nav class="filter-chips" aria-label="${escapeHtml(label)}">
  ${items.join("\n  ")}
</nav>`;

  const cards = inGroup
    .filter((list) => list.apparatus === board)
    .map((list, index) => {
      const id = `ranking-list-${index}`;
      return `<section class="board-card" aria-labelledby="${id}">
  <h2 id="${id}">${escapeHtml(rankingListLabel(list, ctx.lang, false))}</h2>
  <ol class="event-list">
    ${list.rows.map((row) => rankingRow(row, ctx.lang, null)).join("\n")}
  </ol>
</section>`;
    })
    .join("\n");

  const body = `<h1>${escapeHtml(t.seasonRanking)}</h1>
<p class="meta ranking-note">${escapeHtml(t.seasonRankingNote)}</p>
${chips(
  t.colSeason,
  state.seasons.map((s) => chip({ season: s, group: null, board: null }, s, s === state.season)),
)}
${chips(
  t.clubAgeGroups,
  [...groups].map(([key, label]) => chip({ group: key, board: null }, label, key === group)),
)}
${chips(
  t.board,
  boards.map((b) => chip({ board: b }, boardLabel(b, ctx.lang), b === board)),
)}
${cards || `<p class="empty">${escapeHtml(t.noRanking)}</p>`}`;

  return layout(ctx, {
    title: t.seasonRanking,
    activeNav: "meets",
    breadcrumbs: [{ label: t.navMeets, href: "/meets" }, { label: t.seasonRanking }],
    body,
  });
}

/** The club's best result in each list, age group by age group ("best in DiveTen"). */
function renderBestInDiveTen(bests: RankingList[], lang: Lang): string {
  if (bests.length === 0) return "";
  const t = APP_TEXT[lang];
  const groups = new Map<string, string[]>();
  for (const list of sortRankingLists(bests, lang)) {
    const group = cleanAgeGroup(list.ageGroup, lang);
    let rows = groups.get(group);
    if (!rows) {
      rows = [];
      groups.set(group, rows);
    }
    const label = rankingListLabel(list, lang, true);
    rows.push(...list.rows.map((row) => rankingRow(row, lang, label)));
  }
  const sections = [...groups]
    .map(
      ([group, rows], index) => `<details class="best-group"${index === 0 ? " open" : ""}>
    <summary><h3>${escapeHtml(group)}</h3></summary>
    <ul class="event-list">
      ${rows.join("\n")}
    </ul>
  </details>`,
    )
    .join("\n  ");
  return `<section class="content-section">
  <h2>${escapeHtml(t.bestInDiveTen)}</h2>
  <p class="meta">${escapeHtml(t.bestInDiveTenNote)}</p>
  ${sections}
</section>`;
}

export function renderClubPage(
  ctx: AppPageContext,
  club: ClubRow,
  athletes: ClubAthleteRow[],
  meets: ClubMeetRow[],
  stats: ClubStats,
  bests: RankingList[],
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

  const medalCounts = MEDAL_KINDS.map(
    ({ key, place, label }) =>
      `<span><span class="medal-tally"><span class="medal medal-${place}">${stats.medals[key]}</span></span> ${escapeHtml(t[label])}</span>`,
  ).join("\n    ");

  // A club whose code is its name is named once: no code badge, and the title as in `layout`.
  const showCode = club.code !== club.name;
  const codeBadge = showCode
    ? `<span class="club-code-badge">${escapeHtml(club.code)}</span> · `
    : "";

  const body = `<div class="header-card">
  <h1>${escapeHtml(club.name)}</h1>
  <div class="meta meta-counts">
    ${codeBadge}<span>${escapeHtml(countText(club.athlete_count, t.athleteCountSingle, t.athleteCountPlural))}</span> · 
    <span>${escapeHtml(countText(club.meet_count, t.meetCountSingle, t.meetCountPlural))}</span>
  </div>
  <div class="club-medals">
    <strong>${escapeHtml(t.medals)}</strong>
    ${medalCounts}
  </div>
  <p class="meta">${escapeHtml(t.medalsNote)}</p>
</div>
${renderClubBest(ctx, stats.bestByApparatus)}
${renderBestInDiveTen(bests, ctx.lang)}
${renderClubMeets(ctx, meets)}
${renderClubAgeGroups(stats.ageGroups, t)}
${renderClubSeasons(stats.seasons, t)}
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
</section>`;

  return layout(ctx, {
    title: showCode ? `${club.code} — ${club.name}` : club.name,
    activeNav: "clubs",
    breadcrumbs: [{ label: t.navClubs, href: "/clubs" }, { label: club.name }],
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
  const place = [meet.venue, meet.city].filter(Boolean).join(", ");
  const meta = place ? `${dates} · ${place}` : dates;

  let pdfLink = "";
  try {
    const parsed = new URL(meet.source_url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      // The federation's results database links a meet's page, not a PDF.
      const label = parsed.pathname.endsWith(".asp") ? t.originalPages : t.originalPdf;
      pdfLink = `<p class="pdf-link-wrap"><a href="${escapeHtml(parsed.href)}" class="btn-pdf" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a></p>`;
    }
  } catch {
    pdfLink = "";
  }

  // Chips for the sexes this meet's events have. With fewer than two there is nothing to filter,
  // unless the URL already selects one: then Toutes leads back to every event.
  const sexChips = (
    [
      ["F", t.filterGirls],
      ["M", t.filterBoys],
      ["X", t.filterMixed],
    ] as const
  ).filter(([sex]) => events.some((ev) => ev.sex === sex));
  const sexChip = (sex: "F" | "M" | "X" | null, label: string) =>
    `<a href="${escapeHtml(buildQueryHref(ctx.url, { sex }))}" class="chip"${selectedSex === sex ? ' aria-current="true"' : ""}>${escapeHtml(label)}</a>`;
  const filterNav =
    sexChips.length < 2 && selectedSex === null
      ? ""
      : `<nav class="filter-chips" aria-label="${escapeHtml(t.filterEvents)}">
  ${sexChip(null, t.filterAll)}
  ${sexChips.map(([sex, label]) => sexChip(sex, label)).join("\n  ")}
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
                const [single, plural] =
                  ev.apparatus === "team"
                    ? [t.teamCountSingle, t.teamCountPlural]
                    : ev.apparatus === "synchro_3m" || ev.apparatus === "synchro_10m"
                      ? [t.pairCountSingle, t.pairCountPlural]
                      : [t.diverCountSingle, t.diverCountPlural];
                return `<li>
  <a href="/meets/${encodeURIComponent(meet.slug)}/${ev.source_ordinal}" class="event-title-link">${escapeHtml(eventLabel(ev, ctx.lang))}</a>
  <span class="entry-count">${escapeHtml(countText(ev.entry_count, single, plural))}</span>
  </li>`;
              })
              .join("");
            return `<section class="board-card"><h2>${escapeHtml(boardLabel(app, ctx.lang))}</h2><ul class="event-list">${items}</ul></section>`;
          })
          .join("");

  return layout(ctx, {
    title: meet.name,
    activeNav: "meets",
    breadcrumbs: [{ label: t.navMeets, href: "/meets" }, { label: meet.name }],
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
  // A team row shows the team's name with its members under it, and no club column.
  const team = event.apparatus === "team";
  const diversByEntry = new Map<string, EntryDiverRow[]>();
  for (const d of entryDivers) {
    const list = diversByEntry.get(d.entry_id) ?? [];
    list.push(d);
    diversByEntry.set(d.entry_id, list);
  }
  const standingsOnly = entries.length > 0 && entries.every((en) => en.has_dives === 0);

  const rowsHtml = entries
    .map((en) => {
      const rankHtml = rankBadge(en.rank, en.status, t);
      const divers = diversByEntry.get(en.id) ?? [];
      const diverLinks = divers
        .map(
          (d) =>
            `<a href="/athletes/${encodeURIComponent(d.diver_id)}">${escapeHtml(d.display_name)}</a>`,
        )
        .join(" / ");
      // Whose dives the total opens: a team's name, else the divers' names as the row prints them.
      const entryName = team && en.club ? en.club : divers.map((d) => d.display_name).join(" / ");
      const totalHref = `/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}/${en.source_ordinal}`;
      const rowClass = en.status === "exhibition" ? ' class="exhibition"' : "";
      const totalText = escapeHtml(en.total.toFixed(2));
      const totalCell = `<td class="num col-total" role="cell" aria-colindex="${team ? 3 : 4}">${en.has_dives === 1 ? divesLink(totalHref, entryName, en.total, t) : totalText}</td>`;
      if (team) {
        return `<tr${rowClass} role="row">
  <td class="col-rank" role="cell" aria-colindex="1">${rankHtml}</td>
  <td class="col-athlete" role="cell" aria-colindex="2"><span class="team-name">${escapeHtml(en.club ?? "")}</span><span class="team-members">${diverLinks}</span></td>
  ${totalCell}
</tr>`;
      }
      const clubHtml = en.club
        ? en.club_id
          ? `<a href="/clubs/${encodeURIComponent(en.club_id)}">${escapeHtml(en.club)}</a>`
          : escapeHtml(en.club)
        : "";
      return `<tr${rowClass} role="row">
  <td class="col-rank" role="cell" aria-colindex="1">${rankHtml}</td>
  <td class="col-athlete" role="cell" aria-colindex="2">${diverLinks}</td>
  <td class="col-club" role="cell" aria-colindex="3"${en.club ? ` title="${escapeHtml(en.club)}"` : ""}>${clubHtml}</td>
  ${totalCell}
</tr>`;
    })
    .join("");

  const body = `<header class="event-header">
  <h1>${escapeHtml(label)}</h1>
  <p class="meta"><a href="/meets/${encodeURIComponent(meet.slug)}">${escapeHtml(meet.name)}</a></p>
  ${standingsOnly ? `<p class="meta standings-note">${escapeHtml(t.standingsOnlyNote)}</p>` : ""}
</header>
<table class="event-table" role="table" aria-colcount="${team ? 3 : 4}">
  <thead role="rowgroup">
    <tr role="row">
      <th class="col-rank" role="columnheader" aria-colindex="1">${escapeHtml(t.colRank)}</th>
      <th class="col-athlete" role="columnheader" aria-colindex="2">${escapeHtml(team ? t.colTeam : t.colAthlete)}</th>
      ${team ? "" : `<th class="col-club" role="columnheader" aria-colindex="3">${escapeHtml(t.colClub)}</th>`}
      <th class="num col-total" role="columnheader" aria-colindex="${team ? 3 : 4}">${escapeHtml(t.colTotal)}</th>
    </tr>
  </thead>
  <tbody role="rowgroup">
    ${rowsHtml}
  </tbody>
</table>
${rankLegend(entries, t)}`;

  return layout(ctx, {
    title: `${label} — ${meet.name}`,
    activeNav: "meets",
    breadcrumbs: [
      { label: t.navMeets, href: "/meets" },
      { label: meet.name, href: `/meets/${encodeURIComponent(meet.slug)}` },
      { label },
    ],
    body,
  });
}

/** `10M` as printed beside a dive: `10 m`, kept on one line. */
function boardHeight(height: string | null): string {
  return height === null ? "-" : escapeHtml(height.replace(/m$/i, "\u00A0m"));
}

export function renderDivePage(
  ctx: AppPageContext,
  code: string,
  { dd, athletes }: { dd: BoardDds[]; athletes: DiverDiveRecord[] },
): string {
  const t = APP_TEXT[ctx.lang];
  const directions = {
    forward: t.diveForward,
    back: t.diveBack,
    reverse: t.diveReverse,
    inward: t.diveInward,
  };
  const groups = { ...directions, twisting: t.diveTwisting, armstand: t.diveArmstand };
  // Halves as dive names write them: 0, ½, 1, 1½.
  const halves = (n: number) => (Number.isInteger(n) ? String(n) : `${Math.floor(n) || ""}½`);

  const parts = decodeDiveCode(code);
  const partsHtml = parts
    .map(({ code: part, decoded }) => {
      const name = diveName(part, ctx.lang);
      const heading = parts.length > 1 ? `<h2>${escapeHtml(part)}</h2>` : "";
      const nameHtml = name === null ? "" : `<p class="meta">${escapeHtml(name)}</p>`;
      if (decoded === null) return heading + nameHtml;
      const facts: Array<[string, string | undefined]> = [
        [
          t.diveGroup,
          decoded.flying ? `${groups[decoded.group]}, ${t.diveFlying}` : groups[decoded.group],
        ],
        [t.diveDirection, decoded.direction === null ? undefined : directions[decoded.direction]],
        [t.diveSomersaults, halves(decoded.somersaults)],
        [t.diveTwists, halves(decoded.twists)],
        [t.divePosition, POSITIONS.get(part.slice(-1))?.[ctx.lang]],
      ];
      const factsHtml = facts
        .filter((fact): fact is [string, string] => fact[1] !== undefined)
        .map(
          ([term, value]) => `<div><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value)}</dd></div>`,
        )
        .join("");
      return `${heading}${nameHtml}<dl class="dive-facts">${factsHtml}</dl>`;
    })
    .join("");

  const ddHtml =
    dd.length === 0
      ? ""
      : `<h2>${escapeHtml(t.diveDdByBoard)}</h2>
<div class="table-wrap">
  <table class="dive-dd-table">
    <thead><tr><th>${escapeHtml(t.diveBoard)}</th><th>${escapeHtml(t.colDd)}</th></tr></thead>
    <tbody>
      ${dd
        .map(
          (board) =>
            `<tr><th scope="row">${boardHeight(board.height)}</th><td>${board.values
              .map(
                (v) =>
                  `<span class="dive-dd-value">${v.dd.toFixed(1)} <span class="dive-dd-count">(${v.count})</span></span>`,
              )
              .join(" ")}</td></tr>`,
        )
        .join("")}
    </tbody>
  </table>
</div>
<p class="meta dive-note">${escapeHtml(t.diveDdNote)}</p>`;

  const athletesHtml = athletes
    .map((athlete) => {
      const heading = `<h2><a href="/athletes/${encodeURIComponent(athlete.id)}">${escapeHtml(athlete.name)}</a></h2>`;
      if (athlete.best === null || athlete.average === null) {
        return `${heading}<p class="meta">${escapeHtml(t.diveNeverDone)}</p>`;
      }
      const row = (label: string, count: number, best: number, average: number) =>
        `<tr><th scope="row">${label}</th><td class="num">${count}</td><td class="num">${best.toFixed(2)}</td><td class="num">${average.toFixed(2)}</td></tr>`;
      const boards =
        athlete.heights.length > 1
          ? athlete.heights
              .map((h) => row(boardHeight(h.height), h.count, h.best, h.average))
              .join("")
          : "";
      const overallLabel =
        athlete.heights.length > 1
          ? escapeHtml(t.diveAllBoards)
          : boardHeight(athlete.heights[0].height);
      return `${heading}
<div class="table-wrap">
  <table class="dive-record-table">
    <thead><tr><th>${escapeHtml(t.diveBoard)}</th><th class="num">${escapeHtml(t.diveTimes)}</th><th class="num">${escapeHtml(t.diveBest)}</th><th class="num">${escapeHtml(t.diveAverage)}</th></tr></thead>
    <tbody>
      ${boards}${row(overallLabel, athlete.count, athlete.best, athlete.average)}
    </tbody>
  </table>
</div>`;
    })
    .join("");

  const recordNote =
    athletes.length === 0 ? "" : `<p class="meta dive-note">${escapeHtml(t.diveRecordNote)}</p>`;

  return layout(ctx, {
    title: code,
    activeNav: "meets",
    body: `<div class="header-card">
  <h1>${escapeHtml(code)}</h1>
  ${partsHtml}
</div>
${athletesHtml}
${recordNote}
${ddHtml}`,
  });
}

export function renderDivesPage(
  ctx: AppPageContext,
  meet: PublishedMeetDetail,
  event: EventDetail,
  entry: EntryRow,
  divers: EntryDiverRow[],
  dives: DiveRow[],
  personalBest: Array<{ diver: EntryDiverRow; dives: number }>,
): string {
  const t = APP_TEXT[ctx.lang];
  const label = eventLabel(event, ctx.lang);
  // A team entry prints who did each dive and no rank after it.
  const team = event.apparatus === "team";
  // Synchro panels drop scores within the execution and synchronization groups; a rip contest
  // counts every score.
  const synchro = event.apparatus === "synchro_3m" || event.apparatus === "synchro_10m";
  const rip = event.apparatus === "rip";
  const diverLink = (d: EntryDiverRow) =>
    `<a href="/athletes/${encodeURIComponent(d.diver_id)}">${escapeHtml(d.display_name)}</a>`;
  const diverLinks = divers.map(diverLink).join(" / ");

  const rankHtml =
    entry.status === "exhibition"
      ? escapeHtml(t.exhibition)
      : entry.rank === null
        ? "-"
        : entry.status === "visitor"
          ? rankBadge(entry.rank, entry.status, t)
          : String(entry.rank);

  const clubHtml =
    entry.club && !team
      ? entry.club_id
        ? `<p class="meta"><a href="/clubs/${encodeURIComponent(entry.club_id)}">${escapeHtml(entry.club)}</a></p>`
        : `<p class="meta">${escapeHtml(entry.club)}</p>`
      : "";

  const carriedHtml =
    entry.carried_total !== null
      ? `<p class="meta">${escapeHtml(fmt(t.carried, { points: entry.carried_total.toFixed(2) }))}</p>`
      : "";

  // Who set a personal best with this entry, and on how many dives. A pair names the diver.
  const personalBestHtml = personalBest
    .map(({ diver, dives: count }) => {
      const mark =
        divers.length === 1 ? t.personalBest : fmt(t.personalBestOf, { name: diver.display_name });
      const href = `/athletes/${encodeURIComponent(diver.diver_id)}/bests/${encodeURIComponent(meet.slug)}/${event.source_ordinal}/${entry.source_ordinal}`;
      return `<p class="meta personal-best"><a href="${href}"><span class="badge-round">${escapeHtml(mark)}</span></a> ${escapeHtml(diveCount(count, t))}</p>`;
    })
    .join("");

  // The penalty column only when a dive on this page has one.
  const anyPenalty = dives.some((dv) => dv.penalty !== null && dv.penalty !== 0);

  const columns = [
    { cls: "dive-col-round", head: t.colRound },
    ...(team ? [{ cls: "dive-col-diver", head: t.colDiver }] : []),
    { cls: "dive-col-code", head: t.colDive },
    { cls: "dive-col-dd num", head: t.colDd },
    { cls: "dive-col-scores", head: t.colScores },
    ...(anyPenalty ? [{ cls: "dive-col-penalty num", head: t.colPenalty }] : []),
    { cls: "dive-col-points num", head: t.colPoints },
    { cls: "dive-col-running num", head: t.colRunning },
    ...(team ? [] : [{ cls: "dive-col-rank num", head: t.colRankAfter }]),
  ];
  const byPosition = new Map(divers.map((d) => [d.position, d]));

  // The note about struck-through scores shows only when this page strikes one.
  let anyDropped = false;
  const rowsHtml = dives
    .map((dv) => {
      const codeText = dv.height ? `${dv.height.replace(/m$/i, " m")} ${dv.code}` : dv.code;
      const nameText = diveName(dv.code, ctx.lang);
      let parsedScores: number[] = [];
      try {
        const raw = JSON.parse(dv.scores);
        if (Array.isArray(raw)) {
          parsedScores = raw.filter((v): v is number => typeof v === "number");
        }
      } catch {
        parsedScores = [];
      }
      let positions: number[] = [];
      try {
        const raw = dv.diver_positions === null ? [] : JSON.parse(dv.diver_positions);
        if (Array.isArray(raw)) positions = raw.filter((v): v is number => typeof v === "number");
      } catch {
        positions = [];
      }
      const who = positions
        .map((p) => byPosition.get(p))
        .filter((d): d is EntryDiverRow => d !== undefined);
      const whoHtml = who.map(diverLink).join(" / ");
      // The dive's page shows the record of who did it: the named members, else every diver.
      const athleteQuery = (dv.diver_positions === null ? divers : who)
        .map((d) => `athlete=${encodeURIComponent(d.diver_id)}`)
        .join("&amp;");
      const diveHref = `/dives/${encodeURIComponent(dv.code)}${athleteQuery && `?${athleteQuery}`}`;
      const dropped = rip
        ? new Set<number>()
        : synchro
          ? droppedSynchroScoreIndexes(parsedScores)
          : droppedScoreIndexes(parsedScores);
      if (dropped !== null && dropped.size > 0) anyDropped = true;
      const scoresHtml = parsedScores
        .map((s, idx) =>
          dropped?.has(idx)
            ? `<s class="score dropped">${s.toFixed(1)}<span class="sr-only">, ${escapeHtml(t.scoreNotCounted)}</span></s>`
            : `<span class="score">${s.toFixed(1)}</span>`,
        )
        .join(" ");
      const penaltyText = dv.penalty !== null && dv.penalty !== 0 ? `-${Math.abs(dv.penalty)}` : "";
      const pointsText = dv.performed === 0 ? t.notPerformed : dv.points.toFixed(2);
      const rowClass = dv.performed === 0 ? ' class="not-performed"' : "";
      const cells: Record<string, string> = {
        "dive-col-round": `<span class="dive-cell-label">${escapeHtml(t.scoreRound)} </span>${dv.round_no}`,
        "dive-col-diver": whoHtml,
        "dive-col-code": `<a class="dive-link" href="${diveHref}">${
          nameText === null
            ? escapeHtml(codeText)
            : `${escapeHtml(codeText)}<span class="dive-name"><span class="dive-name-sep"> · </span>${escapeHtml(nameText)}</span>`
        }</a>`,
        "dive-col-dd num": `<span class="dive-cell-label">${escapeHtml(t.scoreDd)} </span>${dv.dd.toFixed(1)}`,
        "dive-col-scores": scoresHtml
          ? `<span class="dive-cell-label">${escapeHtml(t.colScores)} </span><div class="scores-wrap">${scoresHtml}</div>`
          : "",
        "dive-col-penalty num": penaltyText
          ? `<span class="dive-cell-label">${escapeHtml(t.scorePenalty)} </span>${escapeHtml(penaltyText)}`
          : "",
        "dive-col-points num": `<span class="dive-cell-label">${escapeHtml(t.scorePoints)} </span>${escapeHtml(pointsText)}`,
        "dive-col-running num": `<span class="dive-cell-label">${escapeHtml(t.scoreTotal)} </span>${dv.running_total.toFixed(2)}`,
        "dive-col-rank num": `<span class="dive-cell-label">${escapeHtml(t.scoreRank)} </span>${dv.rank_after !== null ? String(dv.rank_after) : "-"}`,
      };
      const cellsHtml = columns
        .map(
          (c, i) =>
            `  <td class="${c.cls}" role="cell" aria-colindex="${i + 1}">${cells[c.cls]}</td>`,
        )
        .join("\n");
      return `<tr${rowClass} role="row">\n${cellsHtml}\n</tr>`;
    })
    .join("");

  const headsHtml = columns
    .map(
      (c, i) =>
        `<th class="${c.cls}" role="columnheader" aria-colindex="${i + 1}">${escapeHtml(c.head)}</th>`,
    )
    .join("\n        ");
  const heading = team ? escapeHtml(entry.club ?? "") : diverLinks;
  const membersHtml = team ? `<p class="meta team-members">${diverLinks}</p>` : "";

  const body = `<div class="header-card">
  <h1>${heading}</h1>
  ${membersHtml}
  <p class="meta"><a href="/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}">${escapeHtml(label)}</a> · <a href="/meets/${encodeURIComponent(meet.slug)}">${escapeHtml(meet.name)}</a></p>
  ${clubHtml}
  <p class="rank-summary">${escapeHtml(t.finalRank).replace("{rank}", rankHtml)} — ${escapeHtml(entry.total.toFixed(2))}</p>
  ${carriedHtml}
  ${personalBestHtml}
  ${anyDropped ? `<p class="meta dropped-note">${escapeHtml(t.droppedNote)}</p>` : ""}
</div>
${
  dives.length === 0
    ? `<p class="meta standings-note">${escapeHtml(t.standingsOnlyNote)}</p>`
    : `<div class="table-wrap">
  <table class="dives-table${team ? " team-dives" : ""}" role="table" aria-colcount="${columns.length}">
    <thead role="rowgroup">
      <tr role="row">
        ${headsHtml}
      </tr>
    </thead>
    <tbody role="rowgroup">
      ${rowsHtml}
    </tbody>
  </table>
</div>`
}`;

  const titleNames = team ? (entry.club ?? "") : divers.map((d) => d.display_name).join(" / ");
  return layout(ctx, {
    title: `${titleNames} — ${label}`,
    activeNav: "meets",
    breadcrumbs: [
      { label: t.navMeets, href: "/meets" },
      { label: meet.name, href: `/meets/${encodeURIComponent(meet.slug)}` },
      { label, href: `/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}` },
      { label: titleNames },
    ],
    body,
  });
}

export function renderAthletesPage(
  ctx: AppPageContext,
  followed: FollowedResultRow[],
  query: string,
  tooShort: boolean,
  athletes: DiverSearchRow[],
  hasMore: boolean,
): string {
  const t = APP_TEXT[ctx.lang];
  let resultsHtml = "";
  if (tooShort) {
    resultsHtml = `<p class="meta">${escapeHtml(t.searchHint)}</p>`;
  } else if (athletes.length === 0) {
    resultsHtml = `<p class="empty">${escapeHtml(t.noAthletes)}</p>`;
  } else {
    // Each name with its club, and a star on a followed diver;
    // app.js builds the same markup for offline results, without the star (the follow cookie is
    // HttpOnly).
    const followedIds = new Set(ctx.followedIds);
    const items = athletes
      .map(
        (d) =>
          `<li><a href="/athletes/${encodeURIComponent(d.id)}">${escapeHtml(d.display_name)}</a>${followedIds.has(d.id) ? ` <span class="followed-mark">${ICON_STAR_MARK}<span class="sr-only">${escapeHtml(t.followingStatus)}</span></span>` : ""}${d.club ? ` <span class="athlete-club">· ${escapeHtml(d.club)}</span>` : ""}</li>`,
      )
      .join("");
    const moreHtml = hasMore ? `<p class="meta">${escapeHtml(t.tooMany)}</p>` : "";
    resultsHtml = `<ul class="athlete-list">${items}</ul>${moreHtml}`;
  }

  const followedItems = followed
    .map((r) => {
      const divesHref = `/meets/${encodeURIComponent(r.slug)}/${r.event_ordinal}/${r.entry_ordinal}`;
      const totalText = escapeHtml(r.total.toFixed(2));
      const latest = [
        escapeHtml(r.name),
        escapeHtml(eventLabel(r, ctx.lang)),
        rankBadge(r.rank, r.status, t),
      ];
      if (r.apparatus === "team" && r.club) latest.push(escapeHtml(r.club));
      return `<li><a class="followed-name" href="/athletes/${encodeURIComponent(r.diver_id)}">${escapeHtml(r.display_name)}</a>
        <span class="followed-latest">${latest.filter((part) => part !== "").join(" · ")}</span>
        ${r.has_dives === 1 ? divesLink(divesHref, r.display_name, r.total, t, "followed-total") : `<span class="followed-total">${totalText}</span>`}
        ${followToggle(ctx, "/athletes", r.diver_id, r.display_name, true)}</li>`;
    })
    .join("");
  const followedHtml =
    followed.length > 0
      ? `<section class="followed" aria-labelledby="followed-title">
  <h2 id="followed-title">${escapeHtml(t.following)} (${followed.length})</h2>
  <ul class="followed-list">${followedItems}</ul>
</section>
`
      : "";

  // The data attributes give app.js the query this page was rendered with, the messages for an
  // offline search of the diver index and, for a reader who may choose a province, the URL of the
  // index of the one shown.
  const indexAttribute =
    ctx.provinces.length > 1 ? ` data-index="/athletes/index.json?province=${ctx.province}"` : "";
  const body = `<h1>${escapeHtml(t.navAthletes)}</h1>
${followedHtml}<form method="get" action="/athletes" class="search-form" id="athlete-search"${indexAttribute} data-query="${escapeHtml(query)}" data-hint="${escapeHtml(t.searchHint)}" data-none="${escapeHtml(t.noAthletes)}" data-more="${escapeHtml(t.tooMany)}" data-offline-note="${escapeHtml(t.offlineSearchNote)}" data-offline-missing="${escapeHtml(t.offlineSearchMissing)}">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  <label for="q">${escapeHtml(t.searchLabel)}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(query)}" autocomplete="off">
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
</form>
<div id="athlete-results" aria-live="polite">${resultsHtml}</div>`;

  return layout(ctx, {
    title: t.navAthletes,
    activeNav: "athletes",
    body,
  });
}

export function renderAthletePage(
  ctx: AppPageContext,
  athlete: DiverSummaryRow,
  results: DiverHistoryRow[],
  view: AthleteView,
): string {
  const t = APP_TEXT[ctx.lang];

  // Distinct clubs. A team's name is not a club.
  const clubLinks: string[] = [];
  const seenClubs = new Set<string>();
  for (const r of results) {
    if (r.club && r.apparatus !== "team" && !seenClubs.has(r.club)) {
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
      ? `<span class="athlete-clubs">${fmt(escapeHtml(t.clubsLine), { clubs: clubLinks.join(", ") })}</span>`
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
          const totalText = escapeHtml(r.total.toFixed(2));
          const rankHtml = rankBadge(r.rank, r.status, t);
          const rowClass = r.status === "exhibition" ? ' class="exhibition"' : "";
          return `<tr${rowClass}>
  <td><a href="${eventHref}">${escapeHtml(eventLabel(r, ctx.lang))}</a>${r.apparatus === "team" && r.club ? ` <span class="result-team">· ${escapeHtml(r.club)}</span>` : ""}</td>
  <td class="col-rank">${rankHtml}</td>
  <td class="num">${r.has_dives === 1 ? divesLink(divesHref, athlete.display_name, r.total, t) : totalText}</td>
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

  const privacyHtml = `<p class="privacy-notice">${escapeHtml(t.privacyNotice)} <a href="${escapeHtml(publicPageHref("/privacy", ctx.lang))}">${escapeHtml(t.privacyPolicyLink)}</a></p>`;

  const following = ctx.followedIds.includes(athlete.id);
  const followHtml = followToggle(
    ctx,
    `/athletes/${encodeURIComponent(athlete.id)}`,
    athlete.id,
    athlete.display_name,
    following,
  );

  // After a refused follow (worker/app/index.ts) and only while 30 divers are still followed.
  const noticeHtml =
    !following &&
    ctx.followedIds.length >= FOLLOW_LIMIT &&
    ctx.url.searchParams.get("notice") === "follow-limit"
      ? `<p class="follow-notice">${escapeHtml(fmt(t.followLimitReached, { count: FOLLOW_LIMIT }))} <a href="/athletes#followed-title">${escapeHtml(t.followLimitLink)}</a></p>`
      : "";

  const viewChip = (value: AthleteView, label: string) =>
    `<a href="${escapeHtml(buildQueryHref(ctx.url, { view: value === "board" ? "board" : null }))}" class="chip"${view === value ? ' aria-current="true"' : ""}>${escapeHtml(label)}</a>`;

  const series = progressSeries(results, ctx.lang);
  const progressHtml =
    series.length === 0
      ? ""
      : `<details class="board-card progress">
  <summary>${escapeHtml(t.progress)}</summary>
  ${series.map((s) => progressFigure(s, ctx.lang)).join("\n")}
</details>`;

  const body = `<div class="header-card">
  <div class="header-title">
    <h1>${escapeHtml(athlete.display_name)}</h1>
    ${followHtml}
  </div>
  ${noticeHtml}
  <div class="meta meta-counts">
    ${clubsHtml ? `${clubsHtml} · ` : ""}
    <span class="meet-count">${escapeHtml(meetCountLabel)}</span>
  </div>
</div>
<section class="board-card">
  <ul class="event-list">
    <li><a class="best-row" href="/athletes/${encodeURIComponent(athlete.id)}/bests"><span class="event-title-link">${escapeHtml(t.personalBests)}</span><span aria-hidden="true">›</span></a></li>
    <li><a class="best-row" href="/athletes/${encodeURIComponent(athlete.id)}/compare"><span class="event-title-link">${escapeHtml(t.compare)}</span><span aria-hidden="true">›</span></a></li>
  </ul>
</section>
${progressHtml}
<nav class="filter-chips" aria-label="${escapeHtml(t.resultsView)}">
  ${viewChip("meets", t.viewByMeet)}
  ${viewChip("board", t.viewByBoard)}
</nav>
${view === "board" ? renderBoardView(ctx, results, athlete.display_name) : meetsHtml}
${rankLegend(results, t)}
${privacyHtml}`;

  return layout(ctx, {
    title: athlete.display_name,
    activeNav: "athletes",
    breadcrumbs: [{ label: t.navAthletes, href: "/athletes" }, { label: athlete.display_name }],
    body,
  });
}

/** "6 dives": the number of dives a compared total is made of. */
function diveCount(dives: number, t: (typeof APP_TEXT)["fr" | "en"]): string {
  return fmt(dives === 1 ? t.diveCountSingle : t.diveCountPlural, { count: dives });
}

/** A printed height ("7.5M") with a no-break space before its m. */
function heightLabel(height: string): string {
  return height.replace(/m$/i, "\u00A0m");
}

/** One row of the Personal Bests page: the whole row opens the result it was set in. */
function bestRow(href: string, name: string, meta: string[], points: number): string {
  return `<li><a class="best-row" href="${href}">
  <span class="best-main"><strong>${escapeHtml(name)}</strong> <span class="meta">${escapeHtml(meta.filter(Boolean).join(" · "))}</span></span>
  <span class="best-points">${escapeHtml(points.toFixed(2))} <span aria-hidden="true">›</span></span>
</a></li>`;
}

/** A compared total's event: board, mixed synchro, age group, then the dive heights. */
function totalName({ result: r, ageGroup, heights, mixed }: PersonalBest, lang: Lang): string {
  return [
    boardLabel(r.apparatus, lang),
    mixed ? APP_TEXT[lang].mixedSynchro : "",
    cleanAgeGroup(ageGroup, lang),
    heights.map(heightLabel).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
}

function entryHref(r: DiverResultRow): string {
  return `/meets/${encodeURIComponent(r.slug)}/${r.event_ordinal}/${r.entry_ordinal}`;
}

function bestTotalRow(best: PersonalBest, athleteId: string, lang: Lang): string {
  const t = APP_TEXT[lang];
  const { result: r, dives } = best;
  const date = formatDateRange(r.start_date, r.end_date, lang);
  // A tap on a personal best opens the places of its total.
  return bestRow(
    `/athletes/${encodeURIComponent(athleteId)}/bests/${encodeURIComponent(r.slug)}/${r.event_ordinal}/${r.entry_ordinal}`,
    totalName(best, lang),
    [r.name, date, r.city ?? "", diveCount(dives, t)],
    r.total,
  );
}

function bestDiveRow({ result: r, code, height, points }: BestDive, lang: Lang): string {
  const name = height ? `${code} · ${heightLabel(height)}` : code;
  return bestRow(
    entryHref(r),
    name,
    [r.name, formatDateRange(r.start_date, r.end_date, lang)],
    points,
  );
}

/**
 * One line of the progress chart: comparable totals over time. The dots and line are drawn in a
 * fixed box with time across and points up; every number and date is HTML text beside it, so it
 * grows with the text size, and the list under it gives each result.
 */
function progressFigure({ best, totals }: ProgressSeries, lang: Lang): string {
  const t = APP_TEXT[lang];
  const label = `${totalName(best, lang)} · ${diveCount(best.dives, t)}`;
  const times = totals.map((p) => Date.parse(p.result.start_date ?? ""));
  const points = totals.map((p) => p.result.total);
  const min = Math.min(...points);
  const max = Math.max(...points);
  const from = times[0];
  const span = times[times.length - 1] - from;
  const dots = totals.map((_, i) => {
    const x = span === 0 ? 150 : 8 + ((times[i] - from) / span) * 284;
    const y = max === min ? 40 : 72 - ((points[i] - min) / (max - min)) * 64;
    return [x.toFixed(1), y.toFixed(1)] as const;
  });
  const first = totals[0].result;
  const last = totals[totals.length - 1].result;
  const date = (r: DiverResultRow) => formatDateRange(r.start_date, r.end_date, lang);
  const summary = fmt(t.progressSummary, {
    label,
    count: totals.length,
    first: first.total.toFixed(2),
    firstDate: date(first),
    last: last.total.toFixed(2),
    lastDate: date(last),
    max: max.toFixed(2),
  });
  return `<figure class="progress-figure">
  <figcaption><strong>${escapeHtml(label)}</strong></figcaption>
  <p class="meta progress-range">${escapeHtml(min === max ? max.toFixed(2) : `${min.toFixed(2)} – ${max.toFixed(2)}`)}</p>
  <svg viewBox="0 0 300 80" role="img" aria-label="${escapeHtml(summary)}">
    <polyline points="${dots.map((d) => d.join(",")).join(" ")}" />
    ${dots.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" />`).join("")}
  </svg>
  <p class="meta progress-dates"><span>${escapeHtml(date(first))}</span><span>${escapeHtml(date(last))}</span></p>
  <details>
    <summary>${escapeHtml(t.progressResults)}</summary>
    <ul class="event-list">
      ${totals.map(({ result: r }) => bestRow(entryHref(r), r.name, [date(r)], r.total)).join("\n")}
    </ul>
  </details>
</figure>`;
}

/** The places of one personal best's total: in the diver's club and in the age group. */
export function renderPlacePage(
  ctx: AppPageContext,
  athlete: DiverSummaryRow,
  { best, ageGroup, club }: BestPlace,
): string {
  const t = APP_TEXT[ctx.lang];
  const r = best.result;
  const row = (label: string, { place, of, tied }: Place) =>
    `<li><span>${escapeHtml(label)}</span> <strong>${escapeHtml(fmt(t.placeValue, { place, of }))}${tied ? ` · ${escapeHtml(t.placeTied)}` : ""}</strong></li>`;
  const athleteHref = `/athletes/${encodeURIComponent(athlete.id)}`;
  const body = `<div class="header-card">
  <h1>${escapeHtml(t.placeTitle)}</h1>
  <p class="meta"><a href="${athleteHref}">${escapeHtml(athlete.display_name)}</a></p>
  <p><strong>${escapeHtml(totalName(best, ctx.lang))} · ${escapeHtml(diveCount(best.dives, t))} · ${escapeHtml(r.total.toFixed(2))}</strong></p>
  <p class="meta">${escapeHtml(`${r.name} · ${formatDateRange(r.start_date, r.end_date, ctx.lang)}`)}</p>
</div>
<section class="board-card">
  <ul class="event-list place-list">
    ${club ? row(fmt(t.placeClub, { club: club.name }), club) : ""}
    ${row(t.placeAgeGroup, ageGroup)}
  </ul>
  <p class="meta">${escapeHtml(t.placeScope)}</p>
  <ul class="event-list">
    <li><a class="best-row" href="${entryHref(r)}"><span class="event-title-link">${escapeHtml(t.placeDives)}</span><span aria-hidden="true">›</span></a></li>
  </ul>
</section>
<p class="privacy-notice">${escapeHtml(t.privacyNotice)} <a href="${escapeHtml(publicPageHref("/privacy", ctx.lang))}">${escapeHtml(t.privacyPolicyLink)}</a></p>`;

  return layout(ctx, {
    title: `${t.placeTitle} — ${athlete.display_name}`,
    activeNav: "athletes",
    breadcrumbs: [
      { label: t.navAthletes, href: "/athletes" },
      { label: athlete.display_name, href: athleteHref },
      { label: t.personalBests, href: `${athleteHref}/bests` },
      { label: t.placeTitle },
    ],
    body,
  });
}

/**
 * A diver's Personal Bests: for all time or one year (`?year=`) and one board (`?board=`), the best
 * total of each event and age group on the same number of dives, then the best score of each dive.
 * Each row opens the result it was set in.
 */
export function renderPersonalBestsPage(
  ctx: AppPageContext,
  athlete: DiverSummaryRow,
  results: DiverHistoryRow[],
): string {
  const t = APP_TEXT[ctx.lang];
  const periods = bestsPeriods(results, ctx.lang);
  const asked = ctx.url.searchParams.get("year");
  const period = periods.find((p) => String(p.year) === asked) ?? periods[0];
  const boards = BESTS_BOARDS.filter(
    (board) =>
      period.totals.some((b) => bestsBoard(b.result.apparatus) === board) ||
      period.dives.some((d) => d.board === board),
  );
  const askedBoard = ctx.url.searchParams.get("board") as BestsBoard | null;
  const board = askedBoard && boards.includes(askedBoard) ? askedBoard : boards[0];

  const chip = (updates: Record<string, string | null>, label: string, current: boolean) =>
    `<a href="${escapeHtml(buildQueryHref(ctx.url, updates))}" class="chip"${current ? ' aria-current="true"' : ""}>${escapeHtml(label)}</a>`;
  const chips = (label: string, items: string[]) =>
    items.length === 0
      ? ""
      : `<nav class="filter-chips" aria-label="${escapeHtml(label)}">
  ${items.join("\n  ")}
</nav>`;

  const yearChips =
    periods.length === 1
      ? []
      : periods.map((p) =>
          chip(
            { year: p.year === null ? null : String(p.year) },
            p.year === null ? t.allTime : String(p.year),
            p === period,
          ),
        );
  const boardChips = boards.map((b) => chip({ board: b }, boardLabel(b, ctx.lang), b === board));

  const list = (id: string, title: string, rows: string[]) =>
    rows.length === 0
      ? ""
      : `<section class="board-card" aria-labelledby="${id}">
  <h2 id="${id}">${escapeHtml(title)}</h2>
  <ul class="event-list">
    ${rows.join("\n")}
  </ul>
</section>`;

  const athleteHref = `/athletes/${encodeURIComponent(athlete.id)}`;
  const body = `<div class="header-card">
  <h1>${escapeHtml(t.personalBests)}</h1>
  <p class="meta"><a href="${athleteHref}">${escapeHtml(athlete.display_name)}</a></p>
</div>
${chips(t.year, yearChips)}
${chips(t.board, boardChips)}
${
  board === undefined
    ? `<p class="empty">${escapeHtml(t.noPersonalBests)}</p>`
    : `${list(
        "best-totals-title",
        t.bestTotals,
        period.totals
          .filter((b) => bestsBoard(b.result.apparatus) === board)
          .map((b) => bestTotalRow(b, athlete.id, ctx.lang)),
      )}
${list(
  "best-dives-title",
  t.bestPerDive,
  period.dives.filter((d) => d.board === board).map((d) => bestDiveRow(d, ctx.lang)),
)}`
}
<p class="privacy-notice">${escapeHtml(t.privacyNotice)} <a href="${escapeHtml(publicPageHref("/privacy", ctx.lang))}">${escapeHtml(t.privacyPolicyLink)}</a></p>`;

  return layout(ctx, {
    title: `${t.personalBests} — ${athlete.display_name}`,
    activeNav: "athletes",
    breadcrumbs: [
      { label: t.navAthletes, href: "/athletes" },
      { label: athlete.display_name, href: athleteHref },
      { label: t.personalBests },
    ],
    body,
  });
}

/** The first diver's page, then Compare: a name search for the second diver. */
export function renderComparePickPage(
  ctx: AppPageContext,
  athlete: DiverSummaryRow,
  query: string,
  /** null while the query is under 2 letters. */
  found: DiverSearchRow[] | null,
  hasMore: boolean,
): string {
  const t = APP_TEXT[ctx.lang];
  const athleteHref = `/athletes/${encodeURIComponent(athlete.id)}`;
  const action = `${athleteHref}/compare`;
  let resultsHtml: string;
  if (found === null) {
    resultsHtml = `<p class="meta">${escapeHtml(t.searchHint)}</p>`;
  } else if (found.length === 0) {
    resultsHtml = `<p class="empty">${escapeHtml(t.noAthletes)}</p>`;
  } else {
    const items = found
      .map(
        (d) =>
          `<li><a href="${action}/${encodeURIComponent(d.id)}">${escapeHtml(d.display_name)}</a>${d.club ? ` <span class="athlete-club">· ${escapeHtml(d.club)}</span>` : ""}</li>`,
      )
      .join("");
    resultsHtml = `<ul class="athlete-list">${items}</ul>${hasMore ? `<p class="meta">${escapeHtml(t.tooMany)}</p>` : ""}`;
  }
  const body = `<div class="header-card">
  <h1>${escapeHtml(t.compare)}</h1>
  <p class="meta"><a href="${athleteHref}">${escapeHtml(athlete.display_name)}</a></p>
</div>
<form method="get" action="${action}" class="search-form">
  <input type="hidden" name="lang" value="${escapeHtml(ctx.lang)}">
  <label for="q">${escapeHtml(fmt(t.compareWith, { name: athlete.display_name }))}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(query)}" autocomplete="off">
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
</form>
<div>${resultsHtml}</div>`;

  return layout(ctx, {
    title: `${t.compare} — ${athlete.display_name}`,
    activeNav: "athletes",
    breadcrumbs: [
      { label: t.navAthletes, href: "/athletes" },
      { label: athlete.display_name, href: athleteHref },
      { label: t.compare },
    ],
    body,
  });
}

/**
 * Two divers side by side: personal bests and season bests on the same event, heights, age group and
 * number of dives, medals by board, and the meets both dived in. A diver without a value shows a
 * dash. Each value opens its result. Every cell names its diver, so the two columns still read when
 * large text stacks them.
 */
export function renderComparePage(
  ctx: AppPageContext,
  athletes: [DiverSummaryRow, DiverSummaryRow],
  { totals, seasons, medals, meets }: Comparison,
): string {
  const { lang } = ctx;
  const t = APP_TEXT[lang];
  const none = `<span class="compare-none"><span aria-hidden="true">—</span><span class="sr-only">${escapeHtml(t.noResult)}</span></span>`;
  const side = (i: number, value: string) =>
    `<div class="compare-side"><span class="compare-name">${escapeHtml(athletes[i].display_name)}</span>${value}</div>`;
  const row = (title: string, values: string[]) => `<li class="compare-row">
  <h3>${title}</h3>
  <div class="compare-sides">${values.map((value, i) => side(i, value)).join("")}</div>
</li>`;
  const resultHref = (r: DiverResultRow) =>
    `/meets/${encodeURIComponent(r.slug)}/${r.event_ordinal}${r.has_dives === 1 ? `/${r.entry_ordinal}` : ""}`;

  const totalRow = (pair: TotalsPair) => {
    const either = (pair[0] ?? pair[1]) as PersonalBest;
    return row(
      `${escapeHtml(totalName(either, lang))} <span class="meta">${escapeHtml(diveCount(either.dives, t))}</span>`,
      pair.map((best) =>
        best === null
          ? none
          : `<a class="compare-value" href="${resultHref(best.result)}"><span class="best-points">${escapeHtml(best.result.total.toFixed(2))} <span aria-hidden="true">›</span></span><span class="meta">${escapeHtml(`${best.result.name} · ${formatDateRange(best.result.start_date, best.result.end_date, lang)}`)}</span></a>`,
      ),
    );
  };

  const section = (id: string, title: string, content: string) =>
    `<section class="board-card" aria-labelledby="${id}">
  <h2 id="${id}">${escapeHtml(title)}</h2>
  ${content}
</section>`;
  const list = (rows: string[]) => `<ul class="compare-list">${rows.join("\n")}</ul>`;
  const empty = (text: string) => `<p class="empty">${escapeHtml(text)}</p>`;

  const meetSections = meets.map((meet, index) =>
    section(
      `meet-${index}`,
      meet.name,
      `<p class="meta"><a href="/meets/${encodeURIComponent(meet.slug)}">${escapeHtml(formatDateRange(meet.start_date, meet.end_date, lang))}</a></p>
  ${list(
    meet.events.map(({ event, results }) =>
      row(
        escapeHtml(eventLabel(event, lang)),
        results.map((own) =>
          own.length === 0
            ? none
            : own
                .map(
                  (r) =>
                    `<a class="compare-value" href="${resultHref(r)}"><span class="best-points">${escapeHtml(r.total.toFixed(2))} <span aria-hidden="true">›</span></span><span>${r.rank !== null && r.status !== "exhibition" ? `<span class="sr-only">${escapeHtml(t.colRank)} </span>` : ""}${rankBadge(r.rank, r.status, t)}</span></a>`,
                )
                .join(""),
        ),
      ),
    ),
  )}`,
    ),
  );

  const [a, b] = athletes.map((d) => `/athletes/${encodeURIComponent(d.id)}`);
  const body = `<div class="header-card">
  <h1>${escapeHtml(t.compare)}</h1>
  <p class="meta"><a href="${a}">${escapeHtml(athletes[0].display_name)}</a> · <a href="${b}">${escapeHtml(athletes[1].display_name)}</a></p>
  <p class="meta"><a href="${a}/compare">${escapeHtml(t.compareOther)}</a></p>
</div>
${section("compare-bests", t.personalBests, totals.length === 0 ? empty(t.noPersonalBests) : `<p class="meta">${escapeHtml(t.compareNote)}</p>\n  ${list(totals.map(totalRow))}`)}
${seasons
  .map(({ season, totals: rows }) =>
    section(
      `season-${season}`,
      `${t.seasonBests} · ${fmt(t.calendarSeason, { season })}`,
      list(rows.map(totalRow)),
    ),
  )
  .join("\n")}
${section(
  "compare-medals",
  t.medals,
  medals.length === 0
    ? empty(t.noMedals)
    : list(
        medals.map((m) =>
          row(
            escapeHtml(
              [boardLabel(m.apparatus, lang), m.mixed ? t.mixedSynchro : ""]
                .filter(Boolean)
                .join(" · "),
            ),
            m.counts.map((count) => `<span>${escapeHtml(fmt(t.medalCounts, { ...count }))}</span>`),
          ),
        ),
      ),
)}
<h2>${escapeHtml(t.sharedMeets)}</h2>
${meets.length === 0 ? empty(t.noSharedMeets) : meetSections.join("\n")}
${rankLegend(
  meets.flatMap((m) => m.events.flatMap((e) => e.results.flat())),
  t,
)}
<p class="privacy-notice">${escapeHtml(t.privacyNotice)} <a href="${escapeHtml(publicPageHref("/privacy", lang))}">${escapeHtml(t.privacyPolicyLink)}</a></p>`;

  return layout(ctx, {
    title: `${t.compare} — ${athletes[0].display_name} · ${athletes[1].display_name}`,
    activeNav: "athletes",
    breadcrumbs: [
      { label: t.navAthletes, href: "/athletes" },
      { label: athletes[0].display_name, href: a },
      { label: t.compare },
    ],
    body,
  });
}

/** The diver page by board: each board's results, newest meet first. */
function renderBoardView(
  ctx: AppPageContext,
  results: DiverResultRow[],
  athleteName: string,
): string {
  const t = APP_TEXT[ctx.lang];
  const meetHref = (r: DiverResultRow) => `/meets/${encodeURIComponent(r.slug)}`;
  const meetCell = (r: DiverResultRow) =>
    `<td><a href="${meetHref(r)}">${escapeHtml(r.name)}</a><div class="meta">${escapeHtml(formatDateRange(r.start_date, r.end_date, ctx.lang))}</div></td>`;
  // `results` come newest meet first (listDiverResults), so each board keeps that order.
  const boardsHtml = APPARATUS_ORDER.map((apparatus) => ({
    apparatus,
    rows: results.filter((r) => r.apparatus === apparatus),
  }))
    .filter((group) => group.rows.length > 0)
    .map(
      ({ apparatus, rows }) => `<section class="content-section">
  <h2>${escapeHtml(boardLabel(apparatus, ctx.lang))}</h2>
  <div class="table-wrap">
    <table class="board-table">
      <thead>
        <tr>
          <th>${escapeHtml(t.colMeet)}</th>
          <th>${escapeHtml(t.colEventType)}</th>
          <th class="col-rank">${escapeHtml(t.colRank)}</th>
          <th class="num">${escapeHtml(t.colTotal)}</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((r) => {
            const eventHref = `${meetHref(r)}/${r.event_ordinal}`;
            const totalText = escapeHtml(r.total.toFixed(2));
            return `<tr${r.status === "exhibition" ? ' class="exhibition"' : ""}>
  ${meetCell(r)}
  <td><a href="${eventHref}">${escapeHtml(eventLabel(r, ctx.lang))}</a>${r.apparatus === "team" && r.club ? ` <span class="result-team">· ${escapeHtml(r.club)}</span>` : ""}</td>
  <td class="col-rank">${rankBadge(r.rank, r.status, t)}</td>
  <td class="num">${r.has_dives === 1 ? divesLink(`${eventHref}/${r.entry_ordinal}`, athleteName, r.total, t) : totalText}</td>
</tr>`;
          })
          .join("")}
      </tbody>
    </table>
  </div>
</section>`,
    )
    .join("");

  return boardsHtml;
}

function isSafeCalendarUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" &&
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost"))
    );
  } catch {
    return false;
  }
}

function renderCalendarEntry(entry: CalendarEntryRow, lang: Lang): string {
  const t = APP_TEXT[lang];
  const date =
    entry.start_date === null
      ? t.calendarDateTba
      : formatDateRange(entry.start_date, entry.end_date, lang);
  const meta = entry.place ? `${date} · ${entry.place}` : date;
  const sectionLabel =
    entry.section === "provincial"
      ? t.calendarSectionProvincial
      : entry.section === "regional"
        ? t.calendarSectionRegional
        : t.calendarSectionOther;
  const sportity = entry.sportity_code
    ? `<span>${escapeHtml(fmt(t.calendarSportity, { code: entry.sportity_code }))}</span>`
    : "";

  let links: Array<{ label: string; url: string }> = [];
  try {
    const parsed: unknown = JSON.parse(entry.links_json);
    if (Array.isArray(parsed)) {
      links = parsed.filter(
        (l): l is { label: string; url: string } =>
          typeof l === "object" &&
          l !== null &&
          typeof l.label === "string" &&
          typeof l.url === "string" &&
          isSafeCalendarUrl(l.url),
      );
    }
  } catch {
    links = [];
  }
  const linksHtml =
    links.length > 0
      ? `<ul class="calendar-links">${links
          .map(
            (l) =>
              `<li><a href="${escapeHtml(l.url)}" rel="noreferrer">${escapeHtml(calendarLinkLabel(l.label, lang))}</a></li>`,
          )
          .join("")}</ul>`
      : "";

  return `<li class="calendar-entry">
<h3>${escapeHtml(entry.title)}</h3>
<p class="meta">${escapeHtml(meta)}</p>
<p class="calendar-details"><span class="calendar-tag">${escapeHtml(sectionLabel)}</span>${sportity}</p>
${linksHtml}
</li>`;
}

export function renderCalendarPage(
  ctx: AppPageContext,
  calendar: { season: CalendarSeasonRow; entries: CalendarEntryRow[] } | null,
  today: string,
  state: CalendarState,
): string {
  const t = APP_TEXT[ctx.lang];
  const lang = ctx.lang;
  const href = (updates: Record<string, string | null>) =>
    escapeHtml(buildQueryHref(ctx.url, updates));
  const list = (items: CalendarEntryRow[]) =>
    `<ul class="calendar-list">${items.map((e) => renderCalendarEntry(e, lang)).join("")}</ul>`;
  let content: string;
  if (!calendar) {
    content = `<p class="empty">${escapeHtml(ctx.province === "QC" ? t.calendarEmpty : t.calendarNoProvince)}</p>`;
  } else {
    const isMonth = state.view === "month";
    const shown = filterCalendarEntries(calendar.entries, state.query);
    const noMatch = state.query !== "" && shown.length === 0;
    const range = calendarMonthRange(calendar.entries, today);
    let current = state.month ?? openingMonth(calendar.entries, today);
    if (current < range.first) current = range.first;
    if (current > range.last) current = range.last;

    const viewChip = (active: boolean, updates: Record<string, string | null>, label: string) =>
      `<a href="${href(updates)}" class="chip"${active ? ' aria-current="true"' : ""}>${escapeHtml(label)}</a>`;
    const viewNav = `<nav class="filter-chips" aria-label="${escapeHtml(t.calendarView)}">
  ${viewChip(!isMonth, { view: null, month: null, day: null }, t.calendarViewList)}
  ${viewChip(isMonth, { view: "month", month: null, day: null }, t.calendarViewMonth)}
</nav>`;

    const hidden = (name: string, value: string) =>
      `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
    const searchForm = `<form method="get" action="/calendar" class="search-form">
  ${hidden("lang", lang)}
  ${isMonth ? `${hidden("view", "month")}${hidden("month", current)}` : ""}
  <label for="q" class="sr-only">${escapeHtml(t.colMeet)}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(state.query)}" placeholder="${escapeHtml(t.searchPlaceholder)}" autocomplete="off">
    ${hidden("sort", state.sort)}
    ${hidden("dir", state.dir)}
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
  ${state.query ? `<a href="${href({ q: null, day: null })}" class="clear-search">${escapeHtml(t.clearSearch)}</a>` : ""}
</form>`;

    const sortNav = renderSortChips(
      t,
      [
        { key: "dates", label: t.colDates, first: "asc" },
        { key: "name", label: t.colName, first: "asc" },
        { key: "level", label: t.calendarSortLevel, first: "asc" },
      ],
      state,
      href,
    );

    let view: string;
    if (!isMonth) {
      if (noMatch) {
        view = `<p class="empty">${escapeHtml(t.noMeetsFound)}</p>`;
      } else {
        const split = splitCalendarEntries(shown, today);
        const upcoming = sortCalendarEntries(split.upcoming, state.sort, state.dir, lang);
        const past = sortCalendarEntries(split.past, state.sort, state.dir, lang);
        const pastHtml =
          past.length > 0
            ? `<section class="content-section">
  <h2>${escapeHtml(t.calendarPast)}</h2>
  ${list(past)}
</section>`
            : "";
        view = `<section class="content-section">
  <h2>${escapeHtml(t.calendarUpcoming)}</h2>
  ${upcoming.length > 0 ? list(upcoming) : `<p class="empty">${escapeHtml(t.calendarNoUpcoming)}</p>`}
</section>
${pastHtml}`;
      }
    } else {
      const sorted = sortCalendarEntries(shown, state.sort, state.dir, lang);
      const weeks = monthWeeks(current, sorted);
      const cells = weeks.flat();
      const selectedCell = state.day?.startsWith(`${current}-`)
        ? cells.find((c) => c !== null && c.date === state.day && c.entries.length > 0)
        : undefined;
      const selected = selectedCell?.date ?? defaultCalendarDay(weeks, today);
      const selectedEntries = cells.find((c) => c !== null && c.date === selected)?.entries ?? [];
      const undated = sorted.filter((e) => calendarSpan(e) === null);

      const step = (target: string, atLimit: boolean, label: string, glyph: string) =>
        atLimit
          ? `<span class="calendar-month-step is-disabled" aria-hidden="true">${glyph}</span>`
          : `<a class="calendar-month-step" href="${href({ view: "month", month: target, day: null })}" aria-label="${escapeHtml(label)}"><span aria-hidden="true">${glyph}</span></a>`;
      const prev = step(shiftMonth(current, -1), current <= range.first, t.calendarPrevMonth, "‹");
      const next = step(shiftMonth(current, 1), current >= range.last, t.calendarNextMonth, "›");

      const weekday = (style: "narrow" | "long") => {
        const fmtDay = new Intl.DateTimeFormat(lang === "fr" ? "fr-CA" : "en-CA", {
          weekday: style,
          timeZone: "UTC",
        });
        return Array.from({ length: 7 }, (_, i) =>
          fmtDay.format(new Date(Date.UTC(2026, 10, 1 + i))),
        );
      };
      const narrow = weekday("narrow");
      const long = weekday("long");
      const head = narrow
        .map((n, i) => `<th scope="col" abbr="${escapeHtml(long[i] ?? "")}">${escapeHtml(n)}</th>`)
        .join("");

      const cellHtml = (cell: (typeof cells)[number]): string => {
        if (cell === null) return "<td></td>";
        const todayCls = today === cell.date ? " is-today" : "";
        if (cell.entries.length === 0) {
          return `<td><span class="calendar-day is-empty${todayCls}"><span class="calendar-day-number">${cell.day}</span></span></td>`;
        }
        const dots = cell.entries
          .slice(0, 3)
          .map((e) => {
            const cls =
              e.section === "provincial"
                ? "provincial"
                : e.section === "regional"
                  ? "regional"
                  : "other";
            return `<span class="calendar-dot is-${cls}"></span>`;
          })
          .join("");
        const count =
          cell.entries.length === 1
            ? t.calendarDayOne
            : fmt(t.calendarDayMany, { count: cell.entries.length });
        return `<td><a class="calendar-day${todayCls}" href="${href({ view: "month", month: current, day: cell.date })}"${cell.date === selected ? ' aria-current="true"' : ""}><span class="calendar-day-number" aria-hidden="true">${cell.day}</span><span class="calendar-dots" aria-hidden="true">${dots}</span><span class="sr-only">${escapeHtml(formatDateRange(cell.date, cell.date, lang))}, ${escapeHtml(count)}</span></a></td>`;
      };
      const body = weeks.map((week) => `<tr>${week.map(cellHtml).join("")}</tr>`).join("\n      ");

      const below = noMatch
        ? `<p class="empty">${escapeHtml(t.noMeetsFound)}</p>`
        : selected !== null
          ? `<section class="content-section">
  <h2>${escapeHtml(formatDateRange(selected, selected, lang))}</h2>
  ${list(selectedEntries)}
</section>`
          : `<p class="empty">${escapeHtml(t.calendarMonthEmpty)}</p>`;
      const undatedHtml =
        undated.length > 0
          ? `<section class="content-section">
  <h2>${escapeHtml(t.calendarDateTba)}</h2>
  ${list(undated)}
</section>`
          : "";
      view = `<div class="calendar-month">
  <div class="calendar-month-nav">
    ${prev}
    <h2>${escapeHtml(formatMonth(`${current}-01`, lang) ?? current)}</h2>
    ${next}
  </div>
  <table class="calendar-grid">
    <thead><tr>${head}</tr></thead>
    <tbody>
      ${body}
    </tbody>
  </table>
</div>
${below}
${undatedHtml}`;
    }

    content = `<p class="meta">${escapeHtml(fmt(t.calendarSeason, { season: calendar.season.season }))} · <a href="${escapeHtml(calendar.season.source_url)}" rel="noreferrer">${escapeHtml(t.calendarSourceLink)}</a></p>
${viewNav}
${searchForm}
${sortNav}
${view}`;
  }

  const body = `<h1>${escapeHtml(t.navCalendar)}</h1>
${content}`;
  return layout(ctx, { title: t.navCalendar, activeNav: "calendar", body });
}

export function renderSettingsPage(ctx: AppPageContext, followed: FollowedResultRow[]): string {
  const t = APP_TEXT[ctx.lang];

  const followedHtml =
    followed.length > 0
      ? `<ul class="settings-list">${followed
          .map((r) => {
            return `<li><a href="/athletes/${encodeURIComponent(r.diver_id)}">${escapeHtml(r.display_name)}</a>${followToggle(ctx, "/settings", r.diver_id, r.display_name, true)}</li>`;
          })
          .join("")}</ul>`
      : `<p class="empty">${escapeHtml(t.noFollowed)} <a href="/athletes">${escapeHtml(t.navAthletes)}</a></p>`;

  const sourcesHtml = `<ul class="settings-list">${DEFAULT_SOURCE_PAGES.map((page) => {
    const { host, pathname } = new URL(page);
    return `<li><a href="${escapeHtml(page)}" rel="noreferrer">${escapeHtml(host + pathname.replace(/\/$/, ""))}</a></li>`;
  }).join("")}</ul>`;

  // Only an account the server lets pick has more than one province.
  const provinceHtml =
    ctx.provinces.length > 1
      ? `<section class="content-section">
  <h2>${escapeHtml(t.province)}</h2>
  <nav class="filter-chips" aria-label="${escapeHtml(t.province)}">${ctx.provinces
    .map(
      (code) =>
        `<a href="${escapeHtml(buildQueryHref(ctx.url, { province: code }))}" class="chip"${code === ctx.province ? ' aria-current="true"' : ""}>${escapeHtml(PROVINCE_NAMES[code][ctx.lang])}</a>`,
    )
    .join("")}</nav>
</section>
`
      : "";

  const body = `<h1>${escapeHtml(t.navSettings)}</h1>
<section class="content-section">
  <h2>${escapeHtml(t.language)}</h2>
  <p>${escapeHtml(t.languageHint)}</p>
</section>
${provinceHtml}
<section class="content-section">
  <h2>${escapeHtml(t.followedDivers)}</h2>
  ${followedHtml}
</section>
<section class="content-section">
  <h2>${escapeHtml(t.offline)}</h2>
  <p>${escapeHtml(t.offlineNote)}</p>
</section>
<section class="content-section">
  <h2>${escapeHtml(t.dataSources)}</h2>
  ${sourcesHtml}
</section>
<section class="content-section">
  <h2>${escapeHtml(t.privacy)}</h2>
  <p class="settings-privacy">${escapeHtml(t.privacyNoticeSettings)}</p>
  <ul class="settings-list"><li><a href="${escapeHtml(publicPageHref("/privacy", ctx.lang))}">${escapeHtml(t.privacyPolicyLink)}</a></li><li><a href="${escapeHtml(publicPageHref("/support", ctx.lang))}">${escapeHtml(t.supportLink)}</a></li><li><a href="${escapeHtml(APP_STORE_URL)}">${escapeHtml(t.appStoreLink)}</a></li></ul>
</section>`;

  return layout(ctx, { title: t.navSettings, activeNav: "settings", body });
}

export function renderNotFoundPage(ctx: AppPageContext): string {
  const t = APP_TEXT[ctx.lang];
  return layout(ctx, {
    title: t.notFound,
    body: `<h1>${escapeHtml(t.notFound)}</h1>
<p>${escapeHtml(t.notFoundDetail)}</p>
<p><a href="/meets">${escapeHtml(t.notFoundMeetsLink)}</a></p>`,
  });
}
