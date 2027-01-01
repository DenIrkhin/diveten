import type {
  Apparatus,
  BookletEntry,
  BookletEvent,
  BookletMeet,
  BookletProblem,
  ParsedBooklet,
} from "../domain/types.ts";
import { pagesOf, surnameFirstNames } from "./dive-sheet.ts";
import { ordered } from "./result-list.ts";

// Reads DiveMeets "Event Results" pages, as printed by `pdftotext -layout`: one page per event with
// each diver's place, name, country, summed difficulty and total, and no dives.
//
//   2015 Sample Junior Championship                ( 05/05/15 - 05/08/15 )
//   DiveMeets.Com                Event Results
//        1160 Event : Group D Girls 1m (11 & Under) (Final)
//   Place Diver                                                  DD                  Total
//   1     Anna SAMPLE (Canada)                                 11.50                 236.60
//
// A synchro pair is one row: `A. SAMPLE (CAN) / B. SAMPLE (CAN)`. The country stands in the club's
// place, and a pair of two countries has none. Nothing is guessed: a heading, row or name not read
// whole is listed in `problems`.

const PAGE = /DiveMeets\.Com\s+Event Results/;
const HEADER = /^\s*Place\s+Diver\s+DD\s+Total$/;
const SPAN = /^\s*(\S.*?)\s+\(\s*(\d\d)\/(\d\d)\/(\d\d)\s*-\s*(\d\d)\/(\d\d)\/(\d\d)\s*\)$/;
const EVENT = /^\s*\d+\s+Event\s*:\s*(\S.*)$/;
const HEADING =
  /^Group ([A-E](?:\/[A-E])?) (Synchro\.|Synchronized )?(Girls|Boys) (1m|3m|Platform)(?: Springboard)?(?: \((?:\d\d? & Under|\d\d?-\d\d?)\))? \((Preliminary|Final)\)$/;
const ROW = /^\s*(\d{1,3})\s+(\S.*\))\s+\d{1,3}\.\d{2}\s+(\d{1,4}\.\d{2})$/;
const DIVER = /^(.*?) \(([^()]+)\)$/;
/** The foot of a page: nothing under it is a row. */
const FOOT = /^\s*www\.divemeets\.com\b/;

/** The event a heading names, its entries still to come; null when it is not understood. */
function readEvent(heading: string, line: number): BookletEvent | null {
  const title = heading.replace(/\s+/g, " ").trim();
  const match = HEADING.exec(title);
  if (match === null) return null;
  const [, ageGroup, synchro, sex, board, phase] = match;
  let apparatus: Apparatus = board === "Platform" ? "platform" : board === "1m" ? "1m" : "3m";
  if (synchro !== undefined) {
    if (apparatus === "1m") return null;
    apparatus = apparatus === "3m" ? "synchro_3m" : "synchro_10m";
  }
  return {
    line,
    title,
    sex: sex === "Girls" ? "F" : "M",
    ageGroup,
    apparatus,
    round: phase === "Final" ? "final" : "prelim",
    judges: null,
    entries: [],
  };
}

/** One row of an event, or why it is left out. */
function readRow(row: RegExpExecArray, event: BookletEvent, line: number): BookletEntry | string {
  const [, rank, printed, total] = row;
  const people = printed.split(" / ").map((part) => DIVER.exec(part.replace(/\s+/g, " ").trim()));
  const divers = surnameFirstNames(
    people.map((person) => person?.[1] ?? ""),
    event.apparatus === "synchro_3m" || event.apparatus === "synchro_10m",
  );
  if (divers === null) return "surname and first name not told apart";
  const countries = new Set(people.map((person) => person?.[2]));
  return {
    line,
    rank: Number(rank),
    status: "ranked",
    divers,
    group: event.ageGroup,
    club: countries.size === 1 ? (people[0]?.[2] ?? "") : "",
    total: Number(total),
    carriedTotal: 0,
    dives: [],
  };
}

/**
 * Reads the `pdftotext -layout` text of a DiveMeets "Event Results" report. Null when the text is
 * no such report.
 */
export function parseDiveMeetsResults(text: string): ParsedBooklet | null {
  if (!PAGE.test(text)) return null;
  const meet: BookletMeet = { name: "", venue: "", startDate: null, endDate: null };
  const problems: BookletProblem[] = [];
  const events = new Map<string, BookletEvent>();
  for (const page of pagesOf(text, problems)) {
    const headerAt = page.lines.findIndex((line) => HEADER.test(line));
    if (headerAt === -1) continue;
    let name = "";
    let event: BookletEvent | null = null;
    for (const [at, line] of page.lines.slice(0, headerAt).entries()) {
      const span = SPAN.exec(line);
      if (span !== null) {
        name = span[1].replace(/\s+/g, " ");
        meet.startDate ??= `20${span[4]}-${span[2]}-${span[3]}`;
        meet.endDate ??= `20${span[7]}-${span[5]}-${span[6]}`;
        continue;
      }
      const heading = EVENT.exec(line);
      if (heading !== null) event = readEvent(heading[1], page.first + at);
    }
    if (name === "" || (meet.name !== "" && meet.name !== name)) {
      const reason = name === "" ? "no meet name" : "page of another meet";
      problems.push({ line: page.first, reason });
      continue;
    }
    meet.name = name;
    if (event === null) {
      problems.push({ line: page.first + headerAt, reason: "event heading not understood" });
      continue;
    }
    // A long event goes on to the next page under the same heading.
    const kept = events.get(event.title) ?? event;
    for (let at = headerAt + 1; at < page.lines.length; at++) {
      const line = page.lines[at];
      if (FOOT.test(line)) break;
      if (line === "") continue;
      const no = page.first + at;
      const row = ROW.exec(line);
      const entry = row === null ? "unrecognized line" : readRow(row, kept, no);
      if (typeof entry === "string") problems.push({ line: no, reason: entry });
      else kept.entries.push(entry);
    }
    if (kept.entries.length > 0) events.set(kept.title, kept);
  }
  for (const event of events.values()) {
    if (!ordered(event.entries)) {
      problems.push({ line: event.line, reason: "places do not follow totals" });
    }
  }
  return { meet, events: [...events.values()], problems };
}
