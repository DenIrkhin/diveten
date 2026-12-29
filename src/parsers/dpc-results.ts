// Diving Plongeon Canada's results database on Integrated Sports prints one HTML page per event:
// names, clubs, totals and each dive's code, DD and points, with no judge marks. A meet's bundle is
// the content part of its event pages, one after the other; `line` fields count in that bundle.

import type {
  Apparatus,
  BookletDive,
  BookletEntry,
  BookletEvent,
  BookletProblem,
  ParsedBooklet,
  Round,
  Sex,
} from "../domain/types.ts";
import { normalizeName } from "../match/names.ts";

/** The first and last lines of a page's content part. */
export const DPC_CONTENT_BEGIN = "<!-- Content Begin -->";
export const DPC_CONTENT_END = "<!-- Content End -->";
/** The results table every event page holds. */
export const DPC_EVENT_TABLE = '<table width="700px" class="bodyCopy">';

const HEADER =
  /<b>([^<]*)<br>\s*(?:&nbsp;)?\s*(?:(\d{4}-\d{2}-\d{2})-->(\d{4}-\d{2}-\d{2}))?\s*<\/b><br>([^<]*)<table width="700px" class="bodyCopy">/;
const ENTRY =
  /<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><td align="right">([^<]*)<\/td><\/tr>([\s\S]*?)(?=<input type='button'|$)/g;
const DIVE = /<td>\s*\d+-\s*<\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>/g;

const SEXES: Record<string, Sex> = { Mens: "M", Womens: "F", Mixed: "X" };
// Trials split their semifinals into `Semi-A` and `Semi-B`.
const ROUNDS: ReadonlyArray<readonly [RegExp, Round]> = [
  [/^Finals?$/, "final"],
  [/^(?:Preliminaries|Preliminary|Prelims?)$/, "prelim"],
  [/^Semi(?:-Finals|-[A-Z])$/, "semi"],
];
const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
};

function text(raw: string): string {
  return raw
    .replace(/&(?:nbsp|amp|quot|#39);/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A printed number in hundredths, or null. The pages print a whole number under 10 as two digits:
 * `00` is 0.0 and `90` is 9.0.
 */
function hundredths(raw: string): number | null {
  const value = raw.trim();
  if (/^\d0$/.test(value)) return Number(value[0]) * 100;
  return /^\d*\.\d+$/.test(value) ? Math.round(Number(value) * 100) : null;
}

/** The pages print names in capitals; booklets print `FAMILY, Given`. */
function givenName(printed: string): string {
  if (/\p{Ll}/u.test(printed)) return printed;
  return printed
    .toLowerCase()
    .replace(/(^|[\s\-'’.(])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());
}

/**
 * `FAMILY&nbsp;GIVEN`, or `FAMILY;FAMILY&nbsp;GIVEN;GIVEN` for a synchro pair; null when unclear.
 * Some pages separate a pair's given names with a comma, or only with a space.
 */
function diverNames(printed: string): string[] | null {
  const parts = printed.split("&nbsp;");
  if (parts.length !== 2) return null;
  const families = parts[0].split(";").map(text);
  let givens = parts[1].split(families.length > 1 ? /[;,]/ : ";").map(text);
  // With no separator, a pair's two given names are clear only when there are two words.
  if (families.length === 2 && givens.length === 1) givens = givens[0].split(" ");
  if (families.length !== givens.length || families.some((family) => family === "")) return null;
  const names = families.map((family, i) =>
    givens[i] === "" ? family : `${family}, ${givenName(givens[i])}`,
  );
  // The store refuses a whole meet whose entry names one diver twice.
  return new Set(names.map(normalizeName)).size === names.length ? names : null;
}

/** The three heading lines: `Womens`, `3 Meter` or `Platform`, then group and round. */
function eventHeading(
  heading: string,
  line: number,
  problems: BookletProblem[],
): Omit<BookletEvent, "entries"> {
  const lines = heading
    .split("\n")
    .map((part) => part.replace(/^(?:\s|&nbsp;)+|(?:\s|&nbsp;)+$/g, ""))
    .filter((part) => part !== "");
  const [sexWord = "", board = "", groupRound = ""] = lines.length === 3 ? lines : [];
  const [group = "", roundWord = ""] = groupRound.split("&nbsp;").map(text);
  // `Synchro Finals`, or `Synchro` alone for an event printed without a round.
  const synchro = /^Synchro\b/.test(roundWord);
  const printedRound = synchro ? roundWord.slice("Synchro".length).trim() : roundWord;
  const meters = /^(\d+(?:\.5)?)&nbsp;Meter$/.exec(board)?.[1];
  let apparatus: Apparatus | null = null;
  if (board === "Platform" || meters === "5" || meters === "7.5" || meters === "10") {
    apparatus = synchro ? "synchro_10m" : "platform";
  } else if (meters === "3") {
    apparatus = synchro ? "synchro_3m" : "3m";
  } else if (meters === "1" && !synchro) {
    apparatus = "1m";
  }
  const event: Omit<BookletEvent, "entries"> = {
    line,
    title: lines.map(text).join(" "),
    sex: SEXES[sexWord] ?? null,
    ageGroup: group.replace(/'/g, "").replace(/\s*\bGroup\b/, ""),
    apparatus,
    round: ROUNDS.find(([pattern]) => pattern.test(printedRound))?.[1] ?? null,
    judges: null,
  };
  if (event.sex === null || event.apparatus === null || (event.round === null && printedRound)) {
    problems.push({ line, reason: `event heading not understood: ${event.title}` });
  }
  return event;
}

function readEntry(
  match: RegExpExecArray,
  lineOf: (offset: number) => number,
  offset: number,
  problems: BookletProblem[],
): BookletEntry | null {
  const [, names, club, totalText, rows] = match;
  const line = lineOf(offset + match.index);
  const divers = diverNames(names);
  const total = hundredths(totalText);
  if (divers === null || total === null) {
    problems.push({ line, reason: divers === null ? "name not understood" : "total not a number" });
    return null;
  }
  const rowsOffset = offset + match.index + match[0].length - rows.length;
  const read: Array<{ line: number; code: string; dd: number; points: number }> = [];
  let sum = 0;
  for (const row of rows.matchAll(DIVE)) {
    const diveLine = lineOf(rowsOffset + row.index);
    const dd = hundredths(row[2]);
    const points = hundredths(row[3]);
    if (dd === null || points === null) {
      // The total could not be split into carried points and dives: the entry is left out.
      problems.push({ line: diveLine, reason: "dive not a number" });
      return null;
    }
    sum += points;
    read.push({
      line: diveLine,
      code: text(row[1]).replaceAll("O", "0"),
      dd: dd / 100,
      points,
    });
  }
  // A final's total can include points carried from an earlier round, which the page does not print.
  let carried = total - sum;
  if (carried < 0) {
    problems.push({ line, reason: "dives add up to more than the total" });
    carried = 0;
  }
  let running = carried;
  const dives: BookletDive[] = read.map((dive, i) => {
    running += dive.points;
    return {
      line: dive.line,
      roundNo: i + 1,
      height: null,
      diverIndexes: [],
      code: dive.code,
      dd: dive.dd,
      scores: [],
      penalty: 0,
      points: dive.points / 100,
      runningTotal: running / 100,
      rankAfter: null,
      performed: dive.points > 0,
      check: "skipped",
    };
  });
  return {
    line,
    rank: 0,
    status: "ranked",
    divers,
    group: "",
    club: text(club),
    total: total / 100,
    carriedTotal: carried / 100,
    dives,
  };
}

/**
 * Reads a meet's bundle into the shape the booklet parser returns. The pages list entries in no
 * fixed order and print no rank: an entry's rank is its place by total, equal totals sharing it.
 */
export function parseDpcMeet(bundle: string): ParsedBooklet {
  const problems: BookletProblem[] = [];
  const events: BookletEvent[] = [];
  const meet: ParsedBooklet["meet"] = { name: "", venue: "", startDate: null, endDate: null };
  let counted = 0;
  let line = 1;
  // Offsets only ever grow, so each newline is counted once.
  const lineOf = (offset: number): number => {
    for (let at = bundle.indexOf("\n", counted); at !== -1 && at < offset; ) {
      line++;
      counted = at + 1;
      at = bundle.indexOf("\n", counted);
    }
    return line;
  };

  for (let start = bundle.indexOf(DPC_CONTENT_BEGIN), next = 0; start !== -1; start = next) {
    next = bundle.indexOf(DPC_CONTENT_BEGIN, start + DPC_CONTENT_BEGIN.length);
    const page = bundle.slice(start, next === -1 ? bundle.length : next);
    const header = HEADER.exec(page);
    if (header === null) {
      problems.push({ line: lineOf(start), reason: "page has no event heading" });
      continue;
    }
    const [whole, nameAndPlace, startDate, endDate, heading] = header;
    if (events.length === 0) {
      const [name, venue = ""] = nameAndPlace.split("&nbsp;");
      meet.name = text(name);
      meet.venue = text(venue);
      meet.startDate = startDate ?? null;
      meet.endDate = endDate ?? null;
    }
    const eventLine = lineOf(start + header.index);
    const event = eventHeading(heading, eventLine, problems);
    const entries: BookletEntry[] = [];
    const tableOffset = start + header.index + whole.length;
    const table = page.slice(header.index + whole.length);
    for (const match of table.matchAll(ENTRY)) {
      const entry = readEntry(match, lineOf, tableOffset, problems);
      if (entry !== null) entries.push(entry);
    }
    if (entries.length === 0) {
      problems.push({ line: eventLine, reason: "event with no entries" });
      continue;
    }
    entries.sort((a, b) => b.total - a.total);
    for (const [i, entry] of entries.entries()) {
      entry.rank = i > 0 && entries[i - 1].total === entry.total ? entries[i - 1].rank : i + 1;
    }
    events.push({ ...event, entries });
  }
  return { meet, events, problems };
}
