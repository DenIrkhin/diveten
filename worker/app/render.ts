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
} from "../i18n.ts";
import type {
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

export function layout({
  lang,
  url,
  title,
  activeNav,
  body,
}: {
  lang: Lang;
  url: URL;
  title: string;
  activeNav?: "meets" | "divers";
  body: string;
}): string {
  const t = APP_TEXT[lang];
  const frHref = escapeHtml(langSwitchHref(url, "fr"));
  const enHref = escapeHtml(langSwitchHref(url, "en"));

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
  <header class="site-header">
    <div class="header-inner">
      <a class="brand" href="/meets">DiveTen</a>
      <nav class="main-nav">
        <a href="/meets"${activeNav === "meets" ? ' aria-current="page"' : ""}>${escapeHtml(t.navMeets)}</a>
        <a href="/divers"${activeNav === "divers" ? ' aria-current="page"' : ""}>${escapeHtml(t.navDivers)}</a>
      </nav>
      <nav class="lang-switch" aria-label="${escapeHtml(t.language)}">
        <a href="${frHref}"${lang === "fr" ? ' aria-current="true"' : ""}>FR</a>
        <a href="${enHref}"${lang === "en" ? ' aria-current="true"' : ""}>EN</a>
      </nav>
    </div>
  </header>
  <main>
    ${body}
  </main>
</body>
</html>`;
}

export function renderMeetsPage(lang: Lang, url: URL, meets: PublishedMeetRow[]): string {
  const t = APP_TEXT[lang];
  const listHtml =
    meets.length === 0
      ? `<p class="empty">${escapeHtml(t.noMeets)}</p>`
      : `<ul class="meet-list">${meets
          .map((m) => {
            const dates = formatDateRange(m.start_date, m.end_date, lang);
            const meta = m.venue ? `${dates} · ${m.venue}` : dates;
            return `<li><a href="/meets/${encodeURIComponent(m.slug)}">${escapeHtml(m.name)}</a><div class="meta">${escapeHtml(meta)}</div></li>`;
          })
          .join("")}</ul>`;

  return layout({
    lang,
    url,
    title: t.navMeets,
    activeNav: "meets",
    body: `<h1>${escapeHtml(t.navMeets)}</h1>${listHtml}`,
  });
}

export function renderMeetPage(
  lang: Lang,
  url: URL,
  meet: PublishedMeetDetail,
  events: EventRow[],
): string {
  const t = APP_TEXT[lang];
  const dates = formatDateRange(meet.start_date, meet.end_date, lang);
  const meta = meet.venue ? `${dates} · ${meet.venue}` : dates;

  let pdfLink = "";
  try {
    const parsed = new URL(meet.source_url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      pdfLink = `<p><a href="${escapeHtml(parsed.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.originalPdf)}</a></p>`;
    }
  } catch {
    pdfLink = "";
  }

  const byApparatus = new Map<EventTable["apparatus"], EventRow[]>();
  for (const ev of events) {
    const list = byApparatus.get(ev.apparatus) ?? [];
    list.push(ev);
    byApparatus.set(ev.apparatus, list);
  }

  const groupsHtml = APPARATUS_ORDER.filter((app) => (byApparatus.get(app)?.length ?? 0) > 0)
    .map((app) => {
      const groupEvents = byApparatus.get(app) ?? [];
      const items = groupEvents
        .map(
          (ev) =>
            `<li><a href="/meets/${encodeURIComponent(meet.slug)}/${ev.source_ordinal}">${escapeHtml(eventLabel(ev, lang))}</a></li>`,
        )
        .join("");
      return `<section><h2>${escapeHtml(boardLabel(app, lang))}</h2><ul class="event-list">${items}</ul></section>`;
    })
    .join("");

  return layout({
    lang,
    url,
    title: meet.name,
    activeNav: "meets",
    body: `<h1>${escapeHtml(meet.name)}</h1><p class="meta">${escapeHtml(meta)}</p>${pdfLink}${groupsHtml}`,
  });
}

export function renderEventPage(
  lang: Lang,
  url: URL,
  meet: PublishedMeetDetail,
  event: EventDetail,
  entries: EntryRow[],
  entryDivers: EntryDiverRow[],
): string {
  const t = APP_TEXT[lang];
  const label = eventLabel(event, lang);
  const diversByEntry = new Map<string, EntryDiverRow[]>();
  for (const d of entryDivers) {
    const list = diversByEntry.get(d.entry_id) ?? [];
    list.push(d);
    diversByEntry.set(d.entry_id, list);
  }

  const rowsHtml = entries
    .map((en) => {
      const rankHtml =
        en.status === "exhibition"
          ? `<abbr title="${escapeHtml(t.exhibitionTitle)}">${escapeHtml(t.exhibition)}</abbr>`
          : en.rank !== null
            ? String(en.rank)
            : "";
      const diverLinks = (diversByEntry.get(en.id) ?? [])
        .map(
          (d) =>
            `<a href="/divers/${encodeURIComponent(d.diver_id)}">${escapeHtml(d.display_name)}</a>`,
        )
        .join(" / ");
      const totalHref = `/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}/${en.source_ordinal}`;
      const rowClass = en.status === "exhibition" ? ' class="exhibition"' : "";
      return `<tr${rowClass}><td>${rankHtml}</td><td>${diverLinks}</td><td>${escapeHtml(en.club ?? "")}</td><td class="num"><a href="${totalHref}">${escapeHtml(en.total.toFixed(2))}</a></td></tr>`;
    })
    .join("");

  const body = `<h1>${escapeHtml(label)}</h1>
<p class="meta"><a href="/meets/${encodeURIComponent(meet.slug)}">${escapeHtml(meet.name)}</a></p>
<div class="table-scroll">
  <table>
    <thead><tr><th>${escapeHtml(t.colRank)}</th><th>${escapeHtml(t.colDiver)}</th><th>${escapeHtml(t.colClub)}</th><th class="num">${escapeHtml(t.colTotal)}</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`;

  return layout({
    lang,
    url,
    title: `${label} — ${meet.name}`,
    activeNav: "meets",
    body,
  });
}

export function renderDivesPage(
  lang: Lang,
  url: URL,
  meet: PublishedMeetDetail,
  event: EventDetail,
  entry: EntryRow,
  divers: EntryDiverRow[],
  dives: DiveRow[],
): string {
  const t = APP_TEXT[lang];
  const label = eventLabel(event, lang);
  const diverLinks = divers
    .map(
      (d) =>
        `<a href="/divers/${encodeURIComponent(d.diver_id)}">${escapeHtml(d.display_name)}</a>`,
    )
    .join(" / ");

  const rankText =
    entry.status === "exhibition" ? t.exhibition : entry.rank !== null ? String(entry.rank) : "-";

  const clubHtml = entry.club ? `<p class="meta">${escapeHtml(entry.club)}</p>` : "";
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
      return `<tr${rowClass}><td>${dv.round_no}</td><td>${escapeHtml(codeText)}</td><td class="num">${dv.dd.toFixed(1)}</td><td class="scores">${scoresHtml}</td><td class="num">${escapeHtml(penaltyText)}</td><td class="num">${escapeHtml(pointsText)}</td><td class="num">${dv.running_total.toFixed(2)}</td><td class="num">${dv.rank_after !== null ? String(dv.rank_after) : ""}</td></tr>`;
    })
    .join("");

  const body = `<h1>${diverLinks}</h1>
<p class="meta"><a href="/meets/${encodeURIComponent(meet.slug)}/${event.source_ordinal}">${escapeHtml(label)}</a> · <a href="/meets/${encodeURIComponent(meet.slug)}">${escapeHtml(meet.name)}</a></p>
${clubHtml}
<p>${escapeHtml(fmt(t.finalRank, { rank: rankText }))} — ${escapeHtml(entry.total.toFixed(2))}</p>
${carriedHtml}
<p class="meta">${escapeHtml(t.droppedNote)}</p>
<div class="table-scroll">
  <table>
    <thead><tr><th>${escapeHtml(t.colRound)}</th><th>${escapeHtml(t.colCode)}</th><th class="num">${escapeHtml(t.colDd)}</th><th>${escapeHtml(t.colScores)}</th><th class="num">${escapeHtml(t.colPenalty)}</th><th class="num">${escapeHtml(t.colPoints)}</th><th class="num">${escapeHtml(t.colRunning)}</th><th class="num">${escapeHtml(t.colRankAfter)}</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`;

  const titleNames = divers.map((d) => d.display_name).join(" / ");
  return layout({
    lang,
    url,
    title: `${titleNames} — ${label}`,
    activeNav: "meets",
    body,
  });
}

export function renderDiversPage(
  lang: Lang,
  url: URL,
  query: string,
  tooShort: boolean,
  divers: DiverSummaryRow[],
  hasMore: boolean,
): string {
  const t = APP_TEXT[lang];
  let resultsHtml = "";
  if (tooShort) {
    resultsHtml = `<p class="meta">${escapeHtml(t.searchHint)}</p>`;
  } else if (divers.length === 0) {
    resultsHtml = `<p class="empty">${escapeHtml(t.noDivers)}</p>`;
  } else {
    const items = divers
      .map(
        (d) =>
          `<li><a href="/divers/${encodeURIComponent(d.id)}">${escapeHtml(d.display_name)}</a></li>`,
      )
      .join("");
    const moreHtml = hasMore ? `<p class="meta">${escapeHtml(t.tooMany)}</p>` : "";
    resultsHtml = `<ul class="diver-list">${items}</ul>${moreHtml}`;
  }

  const body = `<h1>${escapeHtml(t.navDivers)}</h1>
<form method="get" action="/divers" class="search-form">
  <label for="q">${escapeHtml(t.searchLabel)}</label>
  <div class="search-controls">
    <input id="q" type="search" name="q" value="${escapeHtml(query)}" autocomplete="off">
    <button type="submit">${escapeHtml(t.search)}</button>
  </div>
</form>
${resultsHtml}`;

  return layout({
    lang,
    url,
    title: t.navDivers,
    activeNav: "divers",
    body,
  });
}

export function renderDiverPage(
  lang: Lang,
  url: URL,
  diver: DiverSummaryRow,
  results: DiverResultRow[],
  ownerEmail: string | null,
): string {
  const t = APP_TEXT[lang];
  const clubs: string[] = [];
  const seenClubs = new Set<string>();
  for (const r of results) {
    if (r.club && !seenClubs.has(r.club)) {
      seenClubs.add(r.club);
      clubs.push(r.club);
    }
  }

  const clubsHtml =
    clubs.length > 0
      ? `<p class="meta">${escapeHtml(t.clubs)}: ${escapeHtml(clubs.join(", "))}</p>`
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

  const meetsHtml = Array.from(meetGroups.values())
    .map((m) => {
      const rowsHtml = m.rows
        .map((r) => {
          const eventHref = `/meets/${encodeURIComponent(m.slug)}/${r.event_ordinal}`;
          const divesHref = `${eventHref}/${r.entry_ordinal}`;
          const rankHtml =
            r.status === "exhibition"
              ? `<abbr title="${escapeHtml(t.exhibitionTitle)}">${escapeHtml(t.exhibition)}</abbr>`
              : r.rank !== null
                ? String(r.rank)
                : "";
          const rowClass = r.status === "exhibition" ? ' class="exhibition"' : "";
          return `<tr${rowClass}><td><a href="${eventHref}">${escapeHtml(eventLabel(r, lang))}</a></td><td>${rankHtml}</td><td class="num"><a href="${divesHref}">${escapeHtml(r.total.toFixed(2))}</a></td></tr>`;
        })
        .join("");

      return `<section>
  <h2><a href="/meets/${encodeURIComponent(m.slug)}">${escapeHtml(m.name)}</a></h2>
  <p class="meta">${escapeHtml(formatDateRange(m.start_date, m.end_date, lang))}</p>
  <div class="table-scroll">
    <table>
      <thead><tr><th>${escapeHtml(t.results)}</th><th>${escapeHtml(t.colRank)}</th><th class="num">${escapeHtml(t.colTotal)}</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</section>`;
    })
    .join("");

  let hideHtml = "";
  if (ownerEmail) {
    const mailHref = `mailto:${ownerEmail}?subject=${encodeURIComponent(t.hideSubject)}&body=${encodeURIComponent(fmt(t.hideBody, { name: diver.display_name, id: diver.id }))}`;
    hideHtml = `<p class="hide-request"><a href="${escapeHtml(mailHref)}">${escapeHtml(t.hideRequest)}</a></p>`;
  }

  return layout({
    lang,
    url,
    title: diver.display_name,
    activeNav: "divers",
    body: `<h1>${escapeHtml(diver.display_name)}</h1>${clubsHtml}${meetsHtml}${hideHtml}`,
  });
}

export function renderNotFoundPage(lang: Lang, url: URL): string {
  const t = APP_TEXT[lang];
  return layout({
    lang,
    url,
    title: t.notFound,
    body: `<h1>${escapeHtml(t.notFound)}</h1>`,
  });
}
