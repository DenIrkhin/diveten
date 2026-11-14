import type { CalendarEntry, CalendarLink, CalendarSection } from "../src/ingest/types.ts";
import { decodeHtmlEntities } from "./sources.ts";

const MONTHS = [
  "janvier",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "decembre",
];
const MONTH_PATTERN = MONTHS.join("|");

// Text limits match the Worker's `validateCalendarPayload`.
const MAX_TITLE = 200;
const MAX_DATE_TEXT = 100;
const MAX_PLACE = 300;
const MAX_SPORTITY = 50;
const MAX_LABEL = 100;
const MAX_URL = 2000;
const MAX_LINKS = 10;

function isoDate(year: number, month: number, day: number): string | null {
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthNumber(name: string): number {
  return MONTHS.indexOf(name) + 1;
}

/** Parses the French date forms Plongeon Québec prints; anything else (`À venir`) gives null. */
export function parseFrenchDateRange(text: string): { startDate: string; endDate: string } | null {
  const s = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\u00a0/g, " ")
    .replace(/\b1er\b/g, "1")
    .replace(/\s*[-–]\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();

  const day = "(\\d{1,2})";
  const month = `(${MONTH_PATTERN})`;
  const year = "(\\d{4})";
  const sep = "(?:au|-)";

  let startYear: number;
  let startMonth: number;
  let startDay: number;
  let endYear: number;
  let endMonth: number;
  let endDay: number;

  const full = new RegExp(`^${day} ${month} ${year} ${sep} ${day} ${month} ${year}$`).exec(s);
  const crossMonth = new RegExp(`^${day} ${month} ${sep} ${day} ${month} ${year}$`).exec(s);
  const sameMonth = new RegExp(`^${day} (?:au|et|-) ${day} ${month} ${year}$`).exec(s);
  const single = new RegExp(`^${day} ${month} ${year}$`).exec(s);
  if (full) {
    startDay = Number(full[1]);
    startMonth = monthNumber(full[2]);
    startYear = Number(full[3]);
    endDay = Number(full[4]);
    endMonth = monthNumber(full[5]);
    endYear = Number(full[6]);
  } else if (crossMonth) {
    startDay = Number(crossMonth[1]);
    startMonth = monthNumber(crossMonth[2]);
    endDay = Number(crossMonth[3]);
    endMonth = monthNumber(crossMonth[4]);
    endYear = Number(crossMonth[5]);
    startYear = startMonth > endMonth ? endYear - 1 : endYear;
  } else if (sameMonth) {
    startDay = Number(sameMonth[1]);
    endDay = Number(sameMonth[2]);
    startMonth = endMonth = monthNumber(sameMonth[3]);
    startYear = endYear = Number(sameMonth[4]);
  } else if (single) {
    startDay = endDay = Number(single[1]);
    startMonth = endMonth = monthNumber(single[2]);
    startYear = endYear = Number(single[3]);
  } else {
    return null;
  }

  const startDate = isoDate(startYear, startMonth, startDay);
  const endDate = isoDate(endYear, endMonth, endDay);
  if (startDate === null || endDate === null || startDate > endDate) return null;
  return { startDate, endDate };
}

interface RawBlock {
  kind: "h2" | "p";
  inLi: boolean;
  text: string;
  strong: string;
  links: Array<{ href: string; text: string }>;
}

function clean(raw: string): string {
  return decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
}

function cut(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

function sectionOf(heading: string): CalendarSection {
  const h = heading.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (h.startsWith("competitions provinciales")) return "provincial";
  if (h.startsWith("competitions regionales")) return "regional";
  return "other";
}

async function readBlocks(html: string): Promise<RawBlock[]> {
  const blocks: RawBlock[] = [];
  let liDepth = 0;
  let current: RawBlock | null = null;
  let strongDepth = 0;
  let linkHref: string | null = null;
  let linkText = "";

  const rewriter = new HTMLRewriter()
    .on("li", {
      element(el) {
        liDepth++;
        el.onEndTag(() => {
          liDepth--;
        });
      },
    })
    .on("h2, p", {
      element(el) {
        const block: RawBlock = {
          kind: el.tagName === "h2" ? "h2" : "p",
          inLi: liDepth > 0,
          text: "",
          strong: "",
          links: [],
        };
        current = block;
        el.onEndTag(() => {
          blocks.push(block);
          if (current === block) current = null;
        });
      },
      text(chunk) {
        if (current) current.text += chunk.text;
      },
    })
    .on("strong", {
      element(el) {
        strongDepth++;
        el.onEndTag(() => {
          strongDepth--;
        });
      },
      text(chunk) {
        if (current && strongDepth > 0) current.strong += chunk.text;
      },
    })
    .on("a", {
      element(el) {
        const href = el.getAttribute("href");
        if (!current || !href) return;
        const block = current as RawBlock;
        linkHref = href;
        linkText = "";
        el.onEndTag(() => {
          block.links.push({ href: linkHref ?? href, text: linkText });
          linkHref = null;
        });
      },
      text(chunk) {
        if (linkHref !== null) linkText += chunk.text;
      },
    });

  await rewriter.transform(new Response(html)).text();
  return blocks;
}

/** Reads the season page's meets, in page order. */
export async function parseSeasonCalendar(
  html: string,
  pageUrl: string,
  allowLoopback = false,
): Promise<CalendarEntry[]> {
  const blocks = await readBlocks(html);
  const entries: CalendarEntry[] = [];
  let section: CalendarSection = "other";
  let seenHeading = false;
  let entry: CalendarEntry | null = null;
  let hasDetail = false;

  const finish = () => {
    if (entry && hasDetail) entries.push(entry);
    entry = null;
    hasDetail = false;
  };

  const linkUrl = (href: string): string | null => {
    try {
      const url = new URL(clean(href), pageUrl);
      if (url.protocol === "https:") return url.href;
      if (
        allowLoopback &&
        url.protocol === "http:" &&
        (url.hostname === "127.0.0.1" || url.hostname === "localhost")
      ) {
        return url.href;
      }
    } catch {
      // Ignore invalid URLs
    }
    return null;
  };

  for (const block of blocks) {
    const text = clean(block.text);
    if (block.kind === "h2") {
      finish();
      seenHeading = true;
      section = sectionOf(text);
      continue;
    }
    if (!seenHeading) continue;

    if (!block.inLi) {
      if (text !== "" && text === clean(block.strong)) {
        finish();
        entry = {
          section,
          title: cut(text, MAX_TITLE),
          dateText: null,
          startDate: null,
          endDate: null,
          place: null,
          sportityCode: null,
          links: [],
        };
      }
      continue;
    }

    if (!entry) continue;
    const dates = /^dates?\s*:\s*(.*)$/i.exec(text);
    const place = /^lieu\s*:\s*(.*)$/i.exec(text);
    const sportity = /^code sportity\s*:\s*(.*)$/i.exec(text);
    if (dates) {
      entry.dateText = dates[1] === "" ? null : cut(dates[1], MAX_DATE_TEXT);
      const range = parseFrenchDateRange(dates[1]);
      entry.startDate = range?.startDate ?? null;
      entry.endDate = range?.endDate ?? null;
      hasDetail = true;
    } else if (place) {
      entry.place = place[1] === "" ? null : cut(place[1], MAX_PLACE);
      hasDetail = true;
    } else if (sportity) {
      entry.sportityCode = sportity[1] === "" ? null : cut(sportity[1], MAX_SPORTITY);
    } else {
      for (const link of block.links) {
        if (entry.links.length >= MAX_LINKS) break;
        const label = clean(link.text);
        if (label === "") continue;
        const url = linkUrl(link.href);
        if (url === null || url.length > MAX_URL) continue;
        const item: CalendarLink = { label: cut(label, MAX_LABEL), url };
        entry.links.push(item);
      }
    }
  }
  finish();
  return entries;
}
