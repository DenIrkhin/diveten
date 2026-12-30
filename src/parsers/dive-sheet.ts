import {
  expectedPoints,
  expectedRipPoints,
  expectedSynchroPoints,
  formatHundredths,
  hundredths,
} from "../domain/scoring.ts";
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
import { MAX_LINE_LENGTH, ordered } from "./result-list.ts";

// What the readers of dive-by-dive pages share: event headings, dive codes, and the checks every
// entry passes before it is stored. Each layout has its own file.
//
// Nothing is guessed. An entry is stored only when its running totals are the sum of its dive points,
// every dive's points follow from its marks and difficulty, it has as many dives as the others of its
// event, its total agrees with the total printed for the entry and on the event's ranking page where
// the file prints them, and the heading gives the sex, the board, the phase and, where the meet has
// age groups, the age group. Everything else is listed in `problems`.
//
// A meet read here always carries one problem, so no run publishes it before the owner has seen it.

/** Small words that open a surname. */
const PARTICLE = /^(?:van|von|de|del|da|der|den|di|du|la|le)$/;

/** A surname's word: capitals, or capitals after `Mc`, `De` and the like. */
function isCapitals(word: string): boolean {
  return !/\p{Ll}/u.test(word.replace(/^(?:Mc|Mac|De|Di|O['’])(?=\p{Lu})/u, ""));
}

/**
 * Surname in capitals, then the first names: `SAMPLE Adam`, `McSAMPLE Anna Lee`, `van SAMPLE Eva`.
 * Null when the two are not told apart. `parts` are the lines a long name was printed over.
 */
export function readNames(parts: readonly string[], pair: boolean): string[] | null {
  const names: { last: string[]; first: string[] }[] = [];
  // Small words that open the next surname.
  let particles: string[] = [];
  for (const word of parts.join(" ").split(/\s+/)) {
    if (word === "") continue;
    if (PARTICLE.test(word)) {
      particles.push(word);
      continue;
    }
    const current = names[names.length - 1];
    // A lone letter after a surname is a middle initial, not the next surname.
    if (isCapitals(word) && !(current !== undefined && /^\p{Lu}\.?$/u.test(word))) {
      if (current === undefined || current.first.length > 0) {
        names.push({ last: [...particles, word], first: [] });
      } else current.last.push(...particles, word);
    } else if (current === undefined) return null;
    else current.first.push(...particles, word);
    particles = [];
  }
  if (particles.length > 0 || names.length !== (pair ? 2 : 1)) return null;
  if (names.some((name) => name.first.length === 0)) return null;
  return names.map((name) => `${name.last.join(" ")}, ${name.first.join(" ")}`);
}

/**
 * The divers of names printed one each as `SAMPLE, Anna`, `SAMPLE Anna` or `Anna SAMPLE`, the
 * surname in capitals. Null when a name does not say which part is the surname.
 */
export function surnameFirstNames(parts: readonly string[], pair: boolean): string[] | null {
  if (parts.length !== (pair ? 2 : 1)) return null;
  const surname = (word: string) => word.length > 1 && isCapitals(word);
  const turned: string[] = [];
  for (const part of parts) {
    const words = part.replace(",", " ").trim().split(/\s+/);
    const from = surname(words[0]) ? 0 : words.findIndex(surname);
    if (from < 0 || (from > 0 && !words.slice(from).every(surname))) return null;
    turned.push([...words.slice(from), ...words.slice(0, from)].join(" "));
  }
  return readNames(turned, pair);
}

/** Why a meet read by these readers waits for the owner. */
export const SHEET_NOTE = "read from dive-by-dive pages, not checked by a person yet";

/** One dive code, or the two a synchro pair did printed as one: `201301B`. */
export const CODE = String.raw`(?:[1-6]\d{2}(?=[1-6]\d{2}[A-D]))?[1-6]\d{2,3}[A-D]`;
/** Such a pair of codes, stored as `201B/301B`. */
const GLUED_CODES = /^(\d{3})(\d{3})([A-D])$/;
export const MARK = /^(?:10(?:\.0?)?|\d(?:\.[05])?)$/;
export const AMOUNT = /^\d{1,4}\.\d{1,3}$/;
/** `J1`, `E3`, `S5`: one label per judge column. */
export const JUDGE_LABEL = /(?<![\p{L}\d])[JES]\d{1,2}(?![\p{L}\d])/gu;
/** Meet names whose events are split by age: a heading of `Men` alone says too little there. */
const AGE_MEET = /(?<![\p{L}])(?:junior|youth|age[ -]?group|masters?|espoir)/iu;
/** Children's events are always split by age. */
const CHILD_EVENT = /(?<![\p{L}])(?:boys|girls)(?![\p{L}])/iu;

const SEX_WORD = /(?<![\p{L}])(?:(womens?|girls)|(mens?|boys)|(mixed))(?:['’`´]s)?(?![\p{L}])/iu;
const AGE_WORD = /(?<![\p{L}])(?:group ([A-E])|([A-E]) group)(?![\p{L}])/iu;
/** An age range beside a group, as in `Group A Girls 1m (16-18)` or `(11 & Under)`. */
const AGE_RANGE = /\(\d{1,2}\s*(?:-\s*\d{1,2}|& (?:Under|Over))\)/i;
/** A group named in a cell of its own, beside the event. */
const AGE_CELL = /^(?:youth|group) ([A-E])$/i;
const BOARD_WORD = /(?<![\p{L}\d])(1|3|5|7\.5|10) ?m(?:et(?:re|er)s?)?(?![\p{L}])/iu;
const KIND_WORD = /(?<![\p{L}])(?:(springboard)|(platform))(?![\p{L}])/iu;
const SYNCHRO_WORD = /(?<![\p{L}])synchro(?:ni[sz]ed)?(?![\p{L}])/iu;
/** Words a heading can carry that say nothing about the event. */
const FILLER = /(?<![\p{L}])(?:youth [a-e]|event)(?![\p{L}])/giu;
const PHASES: ReadonlyArray<readonly [RegExp, Round | null, string]> = [
  [
    /(?<![\p{L}\d])(?:(1st|2nd) )?semi-? ?finals?(?: \(?(?:group )?([AB])\)?)?(?![\p{L}])/iu,
    "semi",
    "Semifinal",
  ],
  [/(?<![\p{L}])prelim(?:inar(?:y|ies)|s)?(?![\p{L}])/iu, "prelim", "Preliminary"],
  [/(?<![\p{L}-])finals?(?![\p{L}])/iu, "final", "Final"],
  [/(?<![\p{L}])dive-? ?off(?![\p{L}])/iu, null, "Diveoff"],
];
/** The pieces of a line are set apart by two or more spaces. */
export const CELL_GAP = /\s{2,}/;
export const EVENT_DATE =
  /(?<![\d\p{L}])(\d{1,2})\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+((?:19|20)\d{2})(?!\d)/u;

export interface Dive {
  line: number;
  code: string;
  dd: number;
  scores: number[];
  penalty: number;
  /** Whole hundredths. */
  points: number;
  running: number;
  /** The running total was printed with one decimal, its second one cut off. */
  cut: boolean;
  rankAfter: number | null;
}

export interface Row {
  line: number;
  rank: number;
  club: string;
  /** The printed name, or the lines it was printed over. */
  names: string[];
  dives: Dive[];
  /** The total printed for the entry as a whole, where the file has one. */
  printed: number | null;
  /** Why the row is left out. */
  refused: string | null;
}

export interface Heading {
  title: string;
  sex: Sex;
  apparatus: Apparatus;
  ageGroup: string;
  round: Round;
}

export interface Table extends Heading {
  line: number;
  judges: number;
  rows: Row[];
  /** The divers of a row as `LAST, First`, or null when the printed name does not say. */
  divers: (parts: readonly string[], pair: boolean) => string[] | null;
}

export interface Page {
  /** 1-based number of the page's first line. */
  first: number;
  lines: string[];
}

/** What one file's pages give before the entries are checked. */
export class Sheet {
  name = "";
  venue = "";
  readonly dates: string[] = [];
  /** By event title. */
  readonly tables = new Map<string, Table>();
  /** `rank total` of each line of an event's ranking page, by event title. */
  readonly rankings = new Map<string, Set<string>>();
  /** A page with dives was seen: the file is this reader's. */
  dived = false;
  /** Set when the file holds two meets: nothing of it is stored. */
  mixed: number | null = null;
  constructor(readonly problems: BookletProblem[]) {}

  /** Notes the meet a page names; false when the page is of another meet. */
  meet(name: string, line: number): boolean {
    const short = name.replace(/\s+/g, " ").trim().slice(0, 200);
    if (this.name === "") this.name = short;
    else if (this.name !== short) this.mixed ??= line;
    return this.mixed === null;
  }

  /** The event's table, or null with a problem when the heading says too little for this meet. */
  table(
    heading: Heading | string,
    line: number,
    judges: number,
    divers: Table["divers"],
  ): Table | null {
    if (typeof heading === "string") {
      this.problems.push({ line, reason: heading });
      return null;
    }
    if (heading.ageGroup === "" && (AGE_MEET.test(this.name) || CHILD_EVENT.test(heading.title))) {
      this.problems.push({ line, reason: "event heading names no age group" });
      return null;
    }
    const table = this.tables.get(heading.title) ?? { ...heading, line, judges, rows: [], divers };
    this.tables.set(heading.title, table);
    table.judges = judges;
    return table;
  }

  /** The rank and total of each line of a ranking page; a birth year can stand before the total. */
  ranking(title: string, page: Page): void {
    const found = this.rankings.get(title) ?? new Set<string>();
    this.rankings.set(title, found);
    for (const line of page.lines) {
      const row = /^\s*=?(\d{1,3})\.?\s.*?(?<![\d.])(\d{1,4}\.\d{2})(?!\d)/.exec(line);
      if (row !== null) found.add(`${row[1]} ${hundredths(Number(row[2]))}`);
    }
  }
}

/** The text's pages, each line numbered from the file's first; a line too long is left out. */
export function pagesOf(text: string, problems: BookletProblem[]): Page[] {
  const pages: Page[] = [{ first: 1, lines: [] }];
  for (const [index, raw] of text.split("\n").entries()) {
    const breaks = raw.startsWith("\f");
    // Some books set every hyphen as a soft hyphen or a minus sign.
    let line = raw
      .replace(/\f/g, "")
      .replace(/[\u00ad\u2212]/g, "-")
      .trimEnd();
    if (line.length > MAX_LINE_LENGTH) {
      problems.push({ line: index + 1, reason: `line too long: ${line.length} characters` });
      line = "";
    }
    if (breaks) pages.push({ first: index + 1, lines: [] });
    pages[pages.length - 1].lines.push(line);
  }
  return pages;
}

/** The event a heading's lines name, or why it is not read. */
export function readHeading(lines: readonly string[]): Heading | string {
  const all = lines.flatMap((line) => line.trim().split(CELL_GAP));
  const named = all.find(
    (cell) => SEX_WORD.test(cell) && (KIND_WORD.test(cell) || BOARD_WORD.test(cell)),
  );
  if (named === undefined) return "page heading names no event";
  const printed = named.replace(/^\(?\s*\d{4}\)\s*|^Event\s+\d+\s+|^\d{4}\s+/i, "");
  let rest = printed.replace(AGE_RANGE, " ").replace(FILLER, " ");
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const found = pattern.exec(rest);
    if (found !== null)
      rest = `${rest.slice(0, found.index)} ${rest.slice(found.index + found[0].length)}`;
    return found;
  };
  // The phase stands in the event's own cell or in one of its own, never in the meet's name.
  const rounds = new Map<string, Round | null>();
  let title = printed;
  for (const [pattern, round, word] of PHASES) {
    // Which of two semifinals: `Semifinal A`, `1ST SEMIFINAL`.
    const half = (found: RegExpExecArray) => {
      const mark = found[1] ?? found[2];
      return mark === undefined ? word : `${word} ${mark}`;
    };
    const inTitle = take(pattern);
    if (inTitle !== null) {
      rounds.set(half(inTitle), round);
      title = title.replace(pattern, "");
    }
    for (const cell of all) {
      const found = pattern.exec(cell);
      if (found === null) continue;
      const others = cell.replace(found[0], "").replace(EVENT_DATE, "");
      if (/^[^\p{L}]*(?:MON|TUE|WED|THU|FRI|SAT|SUN)?[^\p{L}]*$/u.test(others)) {
        rounds.set(half(found), round);
      }
    }
  }
  const sex = take(SEX_WORD);
  const age = take(AGE_WORD);
  const board = take(BOARD_WORD)?.[1];
  const kind = take(KIND_WORD);
  const synchro = take(SYNCHRO_WORD) !== null;
  if (sex === null || /\S/.test(rest.replace(/[-–—,]/g, " ")))
    return "event heading not understood";
  let apparatus: Apparatus;
  if (kind?.[2] === undefined && (board === "1" || board === "3")) {
    apparatus = board === "1" ? "1m" : "3m";
  } else if (
    kind?.[2] !== undefined ||
    (kind === null && board !== undefined && board !== "1" && board !== "3")
  ) {
    apparatus = "platform";
  } else return "event heading gives no board";
  if (synchro) {
    if (apparatus === "1m") return "event heading not understood";
    apparatus = apparatus === "3m" ? "synchro_3m" : "synchro_10m";
  }
  // A semifinal of two groups is printed as `Semifinal A`; a plain `Semifinal` cell beside it adds
  // nothing.
  const phases = [...rounds.keys()].filter(
    (word) => ![...rounds.keys()].some((other) => other.startsWith(`${word} `)),
  );
  if (phases.length !== 1) return "event heading gives no one phase";
  const round = rounds.get(phases[0]);
  if (round === null || round === undefined) return "dive-off not read";
  const own = all.map((cell) => AGE_CELL.exec(cell)?.[1]).find((found) => found !== undefined);
  const group = age?.[1] ?? age?.[2];
  const ageGroup = (group ?? own ?? "").toUpperCase();
  return {
    // Two groups' events can be printed under the same words.
    title: `${title.replace(/\s+/g, " ").trim()} ${phases[0]}${group === undefined && ageGroup !== "" ? ` ${ageGroup}` : ""}`,
    sex: sex[1] !== undefined ? "F" : sex[2] !== undefined ? "M" : "X",
    apparatus,
    ageGroup,
    round,
  };
}

/** The marks from `from` to `to` without the highest and lowest of them. */
function middle(scores: readonly number[], from: number, to: number): number[] {
  return scores
    .slice(from, to)
    .sort((a, b) => a - b)
    .slice(1, -1);
}

/**
 * A synchro dive scored by 11 judges (three for each diver's execution, then five for the pair, the
 * ends of each group dropped) or by 5, who all count; other panels as in the booklets. The five
 * marks that count are brought to three marks' worth.
 */
const sheetSynchroPoints: typeof expectedPoints = (scores, dd, penalty) => {
  if (scores.length === 5) return expectedRipPoints(scores, dd, penalty);
  if (scores.length !== 11) return expectedSynchroPoints(scores, dd, penalty);
  const counted = [...middle(scores, 0, 3), ...middle(scores, 3, 6), ...middle(scores, 6, 11)];
  return expectedRipPoints(counted, dd, penalty);
};

/**
 * The rules an individual dive can be scored by: three of the marks, or, as the 2005 world
 * championships did with seven judges, all but the highest and lowest, brought to three marks'
 * worth.
 */
const INDIVIDUAL_RULES: ReadonlyArray<typeof expectedPoints> = [
  expectedPoints,
  (scores, dd, penalty) =>
    scores.length === 7 ? expectedRipPoints(middle(scores, 0, 7), dd, penalty) : null,
];

/**
 * True when `carried` is what the first dives of an earlier round made, all of them included. An
 * earlier round's running total counts what that round itself carried.
 */
function carries(carried: number, earlier: ReadonlyArray<readonly BookletDive[]>): boolean {
  return earlier.some((dives) => dives.some((dive) => hundredths(dive.runningTotal) === carried));
}

/**
 * One stored entry, or why the row is left out. `earlier` holds each diver's dives of the rounds
 * before, by event: a later round's total can carry some of them.
 */
function readEntry(
  row: Row,
  table: Table,
  dives: number,
  ranking: ReadonlySet<string> | undefined,
  earlier: ReadonlyMap<string, ReadonlyArray<readonly BookletDive[]>>,
): BookletEntry | string {
  if (row.refused !== null) return row.refused;
  const synchro = table.apparatus.startsWith("synchro");
  const divers = table.divers(row.names, synchro);
  if (divers === null) return "surname and first name not told apart";
  if (row.dives.length !== dives) return "row has fewer dives than others of its event";
  // Every dive of the entry follows the same rule.
  const follows = (synchro ? [sheetSynchroPoints] : INDIVIDUAL_RULES).some((expect) =>
    row.dives.every((dive) => expect(dive.scores, dive.dd, dive.penalty) === dive.points),
  );
  if (!follows) return "dive points do not follow from its marks and difficulty";
  const before = table.round === "prelim" ? [] : (earlier.get(eventKey(table, divers)) ?? []);
  // Points carried in from an earlier round, where the running totals count them.
  const opening = row.dives[0].running - row.dives[0].points;
  let sum = opening > 0 && !row.dives[0].cut && carries(opening, before) ? opening : 0;
  let carried = sum;
  // A running total short of its second decimal proves nothing alone: an exact total must too.
  let cut = false;
  const read: BookletDive[] = [];
  for (const [at, dive] of row.dives.entries()) {
    sum += dive.points;
    if (dive.running !== sum) {
      const short = sum - dive.running;
      if (!dive.cut || short < 0 || short > 9) return "dive points do not add up to the total";
      cut = true;
    }
    read.push({
      line: dive.line,
      roundNo: at + 1,
      height: null,
      diverIndexes: [],
      code: dive.code.replace(GLUED_CODES, "$1$3/$2$3"),
      dd: dive.dd,
      scores: dive.scores,
      penalty: dive.penalty,
      points: dive.points / 100,
      runningTotal: sum / 100,
      rankAfter: dive.rankAfter,
      performed: dive.points > 0 || dive.scores.some((score) => score > 0),
      check: "ok",
    });
  }
  let total = sum;
  if (row.printed !== null && row.printed !== sum) {
    // Or the running totals leave the carried points out and the entry's total counts them.
    if (carried > 0 || !carries(row.printed - sum, before)) {
      return `dive points do not add up to the total: ${formatHundredths(sum)} against ${formatHundredths(row.printed)}`;
    }
    carried = row.printed - sum;
    total = row.printed;
    for (const dive of read) dive.runningTotal = (hundredths(dive.runningTotal) + carried) / 100;
  }
  if (ranking !== undefined && !ranking.has(`${row.rank} ${total}`)) {
    return "ranking page does not print this rank and total";
  }
  if (cut && row.printed === null && ranking === undefined) {
    return "dive points do not add up to the total";
  }
  return {
    line: row.line,
    rank: row.rank,
    status: "ranked",
    divers,
    group: table.ageGroup,
    club: row.club,
    total: total / 100,
    carriedTotal: carried / 100,
    dives: read,
  };
}

const ROUND_ORDER: Readonly<Record<Round, number>> = {
  prelim: 0,
  repechage: 1,
  semi: 2,
  final: 3,
};

/** One diver's or pair's event of a meet, whatever the round. */
function eventKey(table: Table, divers: readonly string[]): string {
  return `${table.sex} ${table.apparatus} ${table.ageGroup} ${divers.join("/")}`;
}

/** The checked events of what a file's pages gave. */
export function assemble(sheet: Sheet): ParsedBooklet {
  const { problems, name, venue, dates } = sheet;
  if (sheet.mixed !== null) {
    return {
      meet: { name, venue, startDate: null, endDate: null },
      events: [],
      problems: [{ line: sheet.mixed, reason: "a second meet in the file" }],
    };
  }
  dates.sort();
  const meet = {
    name,
    venue,
    startDate: dates[0] ?? null,
    endDate: dates[dates.length - 1] ?? null,
  };
  const years: string[] = name.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? [];
  if (
    meet.startDate !== null &&
    years.length > 0 &&
    !years.includes(meet.startDate.slice(0, 4)) &&
    !years.includes(meet.endDate?.slice(0, 4) ?? "")
  ) {
    problems.push({ line: 1, reason: "the meet name's year is not the year of its dates" });
  }

  const events: BookletEvent[] = [];
  const earlier = new Map<string, Array<readonly BookletDive[]>>();
  // Rounds in the order they are dived: a later one's total can carry an earlier one's dives.
  const tables = [...sheet.tables.values()].sort(
    (a, b) => ROUND_ORDER[a.round] - ROUND_ORDER[b.round],
  );
  for (const table of tables) {
    const dives = Math.max(0, ...table.rows.map((row) => row.dives.length));
    const ranking = sheet.rankings.get(table.title);
    const entries: BookletEntry[] = [];
    const seen = new Set<string>();
    for (const row of table.rows) {
      const entry = readEntry(row, table, dives, ranking?.size ? ranking : undefined, earlier);
      if (typeof entry === "string") {
        problems.push({ line: row.line, reason: entry });
        continue;
      }
      const names = entry.divers.join("/");
      if (seen.has(names)) {
        problems.push({ line: row.line, reason: "entry printed twice" });
        continue;
      }
      seen.add(names);
      entries.push(entry);
      const key = eventKey(table, entry.divers);
      const rounds = earlier.get(key);
      if (rounds === undefined) earlier.set(key, [entry.dives]);
      else rounds.push(entry.dives);
    }
    if (entries.length === 0) continue;
    if (!ordered(entries)) {
      problems.push({ line: table.line, reason: "places do not follow totals" });
    }
    events.push({
      line: table.line,
      title: table.title,
      sex: table.sex,
      ageGroup: table.ageGroup,
      apparatus: table.apparatus,
      round: table.round,
      judges: table.judges,
      entries,
    });
  }
  events.sort((a, b) => a.line - b.line);
  // Never publishes by itself: the note is a parse problem, which every publish step holds.
  if (events.length > 0) problems.push({ line: events[0].line, reason: SHEET_NOTE });
  return { meet, events, problems: problems.sort((a, b) => a.line - b.line) };
}
