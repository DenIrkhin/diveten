import type {
  Apparatus,
  BookletEntry,
  BookletEvent,
  BookletMeet,
  BookletProblem,
  ParsedBooklet,
  Round,
  Sex,
} from "../domain/types.ts";
import { MAX_LINE_LENGTH, ordered } from "./result-list.ts";

// Reads a meet summary that prints one table per event with a column for each round, as printed by
// `pdftotext -layout`:
//
//   MEN 3M
//   Rank  Name          Country  Preliminaries  Total         Finals     Total
//   1.    EXAMPLE,ADAM  AAA             300.10  300.10[2]     310.20[1]  610.30[1]
//
// A row prints the round's score and the total after it, round by round from the left. Each round
// becomes an event of its own, holding the total and the place in brackets printed for it; such
// tables print no dives.
//
// Nothing is guessed. A row is stored only when every printed total is the sum of the round scores
// that end at it (a final can carry all earlier rounds, the last one, or none), and its table's
// heading gives the sex, the board and, where the meet has age groups, the age group. Everything
// else is listed in `problems`: a table with no totals to check against, a table whose rows do not
// say which rounds they reach, a name not told apart from its club, a name or club printed over two
// lines, and every other line that prints a score.

/** The line under the meet's name: `Date: 2000-02-01-->2000-02-03`. */
const DATES = /^\s*(?:Date:\s*)?(\d{4})-(\d{1,2})-(\d{1,2})-->(\d{4})-(\d{1,2})-(\d{1,2})\s*$/;
const HEADER = /^\s*Rank\s+Name\s+(Club|Country)\s+(\S.*?)\s*$/;
/** The upper line of a column title wrapped as `Semi-` over `Finals`. */
const WRAPPED = /^\s*Semi-\s*$/;
const ROW = /^\s*(\d{1,3})\.\s+(\S.*?)\s*$/;
const SCORE = /(?<!\S)\d{1,4}\.\d{2}(?!\d)/;
const VALUE = /^(\d{1,4})\.(\d{2})(?:\[(\d{1,3})\])?$/;
const EXHIBITION = /^EX:\s*/;
const NAME_PART = String.raw`\p{L}[\p{L}\p{M}'’. -]*`;
const DIVER = new RegExp(`^(${NAME_PART}),\\s*(${NAME_PART})$`, "u");
/** `SURNAME;SURNAME,First;First`; some print a comma between the first names too. */
const PAIR = new RegExp(
  `^(${NAME_PART});\\s*(${NAME_PART}),\\s*(${NAME_PART})[;,]\\s*(${NAME_PART})$`,
  "u",
);
/** Meet names whose events are split by age: a heading of `Men` alone says too little there. */
const AGE_MEET = /(?<![\p{L}])(?:junior|youth|age[ -]?group|masters?|espoir)/iu;

const SEXES: ReadonlyArray<readonly [RegExp, Sex]> = [
  [/(?<![\p{L}])(?:women|girls)(?![\p{L}])/iu, "F"],
  [/(?<![\p{L}])(?:men|boys)(?![\p{L}])/iu, "M"],
];
const BOARDS: ReadonlyArray<readonly [RegExp, "1m" | "3m" | "platform"]> = [
  [/(?<![\p{L}\d])1 ?m(?![\p{L}])(?: springboard(?![\p{L}]))?/iu, "1m"],
  [/(?<![\p{L}\d])3 ?m(?![\p{L}])(?: springboard(?![\p{L}]))?/iu, "3m"],
  [
    /(?<![\p{L}\d])10 ?m(?![\p{L}])(?: platform(?![\p{L}]))?|(?<![\p{L}])platform(?![\p{L}])/iu,
    "platform",
  ],
];
const SYNCHRO = /(?<![\p{L}])synchro(?![\p{L}])/iu;
const AGE = /(?<![\p{L}])(?:([A-F]) group|group ([A-F])|(open|senior))(?![\p{L}])/iu;

interface Heading {
  title: string;
  sex: Sex;
  apparatus: Apparatus;
  synchro: boolean;
  ageGroup: string;
}

/** A heading is made of a sex, a board and at most an age group and `Synchro`, and nothing else. */
function readHeading(text: string): Heading | null {
  const title = text.replace(/\s+/g, " ").trim();
  let rest = title.replace(/[–—]/g, "-").replace(/^results\s*-/i, "");
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const found = pattern.exec(rest);
    if (found !== null)
      rest = `${rest.slice(0, found.index)} ${rest.slice(found.index + found[0].length)}`;
    return found;
  };
  const sex = SEXES.find(([pattern]) => take(pattern) !== null)?.[1];
  const age = take(AGE);
  const board = BOARDS.find(([pattern]) => take(pattern) !== null)?.[1];
  const synchro = take(SYNCHRO) !== null;
  if (sex === undefined || board === undefined || /[^\s-]/.test(rest)) return null;
  const letter = age?.[1] ?? age?.[2];
  const word = age?.[3];
  const ageGroup =
    letter !== undefined
      ? letter.toUpperCase()
      : word !== undefined
        ? word[0].toUpperCase() + word.slice(1).toLowerCase()
        : "";
  let apparatus: Apparatus = board;
  if (synchro) {
    if (board === "1m") return null;
    apparatus = board === "3m" ? "synchro_3m" : "synchro_10m";
  }
  return { title, sex, apparatus, synchro, ageGroup };
}

const ROUND_TITLES: Readonly<Record<string, readonly [Round, number]>> = {
  Preliminaries: ["prelim", 0],
  "Semi-Finals": ["semi", 1],
  Finals: ["final", 2],
};

/**
 * The rounds a header row's columns name, left to right. `synchro` is the one column of a synchro
 * table, whose round is not said. A string says why the table cannot be read.
 */
function readColumns(
  header: string,
  above: string | undefined,
): { rounds: (Round | null)[]; synchro: boolean } | string {
  // After `Rank`, `Name` and `Club` or `Country`.
  const words = [...header.matchAll(/\S+/g)]
    .slice(3)
    .map((match) => ({ word: match[0], at: match.index }));
  if (above !== undefined && WRAPPED.test(above)) {
    const at = above.indexOf("Semi-");
    const wrapped = words.find(
      ({ word, at: start }) => word === "Finals" && Math.abs(start - at) <= 6,
    );
    if (wrapped === undefined) return "column titles not understood";
    wrapped.word = "Semi-Finals";
  }
  const titles = words.map(({ word }) => word).filter((word) => word !== "Total");
  if (titles.some((word) => word === "Semi-A" || word === "Semi-B")) {
    return "the table prints no totals to check its scores against";
  }
  if (words[words.length - 1]?.word !== "Total") return "column titles not understood";
  if (titles.length === 1 && titles[0] === "Synchro") return { rounds: [null], synchro: true };
  const rounds: Round[] = [];
  let last = -1;
  for (const title of titles) {
    const known = ROUND_TITLES[title];
    if (known === undefined || known[1] <= last) return "column titles not understood";
    rounds.push(known[0]);
    last = known[1];
  }
  return rounds.length === 0 ? "column titles not understood" : { rounds, synchro: false };
}

interface Total {
  total: number;
  /** Points the total holds from earlier rounds. */
  carried: number;
  rank: number;
}

interface Row {
  line: number;
  place: number;
  exhibition: boolean;
  divers: string[];
  club: string;
  /** One per round reached, from the first. */
  totals: Total[];
}

/**
 * The totals of a row's numbers, or why they cannot be trusted. All amounts are compared in whole
 * cents. A synchro row prints `score total` with no places; any other prints the first round as
 * `score total[place]` and each later one as `score[place] total[place]`.
 */
function readTotals(values: string[], place: number, synchro: boolean): Total[] | string {
  if (values.length % 2 !== 0) return "row scores not understood";
  const scores: number[] = [];
  const totals: Total[] = [];
  for (let i = 0; i < values.length; i += 2) {
    const score = VALUE.exec(values[i]);
    const total = VALUE.exec(values[i + 1]);
    const ranked = !synchro && i > 0;
    if (
      score === null ||
      total === null ||
      (score[3] !== undefined) !== ranked ||
      (total[3] !== undefined) === synchro
    ) {
      return "row scores not understood";
    }
    scores.push(Number(score[1]) * 100 + Number(score[2]));
    const cents = Number(total[1]) * 100 + Number(total[2]);
    let sum = 0;
    let added = false;
    for (let from = scores.length - 1; from >= 0 && !added; from--) {
      sum += scores[from];
      added = sum === cents;
    }
    if (!added) return "round scores do not add up to the total";
    if (cents === 0) return "row has a total of zero";
    totals.push({
      total: cents / 100,
      carried: (cents - scores[scores.length - 1]) / 100,
      rank: total[3] === undefined ? place : Number(total[3]),
    });
  }
  return totals;
}

/** One row, or why it is not stored. */
function readRow(
  line: number,
  place: number,
  text: string,
  country: boolean,
  synchro: boolean,
  pair: boolean,
): Row | string {
  const exhibition = EXHIBITION.test(text);
  const body = exhibition ? text.replace(EXHIBITION, "") : text;
  const scored = SCORE.exec(body);
  if (scored === null) return "row prints no score";
  const cells = body
    .slice(0, scored.index)
    .trim()
    .split(/\s{2,}/);
  const [name, club = ""] = cells;
  // One cell with a space after the comma can hold the club behind the first name.
  if (cells.length > 2 || (cells.length === 1 && (country || /,.*\s/.test(name)))) {
    return "name and club not told apart";
  }
  let divers: string[];
  if (pair) {
    const found = PAIR.exec(name);
    if (found === null) return "pair names not understood";
    divers = [`${found[1].trim()}, ${found[3].trim()}`, `${found[2].trim()}, ${found[4].trim()}`];
  } else {
    const found = DIVER.exec(name);
    if (found === null) return "name not understood";
    divers = [`${found[1].trim()}, ${found[2].trim()}`];
  }
  const totals = readTotals(body.slice(scored.index).split(/\s+/), place, synchro);
  if (typeof totals === "string") return totals;
  // A pair of two clubs or countries (`PUR;BRA`) has none of its own.
  return { line, place, exhibition, divers, club: pair && club.includes(";") ? "" : club, totals };
}

interface Table {
  line: number;
  heading: Heading;
  rounds: (Round | null)[];
  synchro: boolean;
  country: boolean;
  rows: Row[];
  /** Row lines seen and the last one's place. */
  seen: number;
  last: number;
}

/** Why a table's rows cannot be put to its rounds, or null. */
function unclearRounds({ rounds, rows }: Table): string | null {
  // One total is always the first round's; two or more need a row that reaches every round.
  if (
    rows.some((row) => row.totals.length > 1) &&
    !rows.some((row) => row.totals.length === rounds.length)
  ) {
    return "no row says which round the totals belong to";
  }
  // Divers who reach more rounds are placed first; anything else skipped a round somewhere.
  let reached = rounds.length;
  for (const row of rows) {
    if (row.totals.length > rounds.length) return "more totals than rounds";
    if (row.exhibition) {
      if (row.totals.length > 1 && row.totals.length < rounds.length) {
        return "rows are not in order of the rounds reached";
      }
      continue;
    }
    if (row.totals.length > reached) return "rows are not in order of the rounds reached";
    reached = row.totals.length;
  }
  return null;
}

function readMeet(lines: readonly string[], dated: number, above: readonly string[]): BookletMeet {
  const [, y1, m1, d1, y2, m2, d2] = DATES.exec(lines[dated]) ?? [];
  const start = `${y1}-${m1.padStart(2, "0")}-${d1.padStart(2, "0")}`;
  const end = `${y2}-${m2.padStart(2, "0")}-${d2.padStart(2, "0")}`;
  return {
    name: (above[0] ?? "").slice(0, 200),
    venue: above.length === 2 ? above[1].slice(0, 200) : "",
    startDate: start <= end ? start : null,
    endDate: start <= end ? end : null,
  };
}

/**
 * Reads the `pdftotext -layout` text of a summary with a column for each round. Null when the text
 * is not one: it lacks the dated title or the `Rank Name Club|Country` header such a file prints.
 */
export function parseRoundTotals(text: string): ParsedBooklet | null {
  const tooLong: BookletProblem[] = [];
  const lines = text.split("\n").map((raw, index) => {
    const line = raw.replace(/\f/g, "").trimEnd();
    if (line.length <= MAX_LINE_LENGTH) return line;
    tooLong.push({ line: index + 1, reason: `line too long: ${line.length} characters` });
    return "";
  });
  const dated = lines.findIndex((line) => DATES.test(line));
  if (dated < 0 || !lines.some((line) => HEADER.test(line))) return null;
  // The title lines every page prints over its dates.
  const titles = lines
    .slice(0, dated)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");
  const meet = readMeet(lines, dated, titles);
  const problems: BookletProblem[] = [...tooLong];
  const events: BookletEvent[] = [];
  if (meet.name === "") {
    return { meet, events, problems: [{ line: dated + 1, reason: "no meet name" }] };
  }

  // Some summaries are titled with another season's meet.
  const years: string[] = meet.name.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? [];
  if (
    meet.startDate !== null &&
    years.length > 0 &&
    !years.includes(meet.startDate.slice(0, 4)) &&
    !years.includes(meet.endDate?.slice(0, 4) ?? "")
  ) {
    problems.push({ line: dated + 1, reason: "the meet name's year is not the year of its dates" });
  }

  const tables: Table[] = [];
  // `refused`: a table left out as a whole, under the one problem line at its header.
  let table: Table | "refused" | null = null;
  // The line numbers of rows next to a wrapped cell, which holds part of one of them.
  const wrapped = new Set<number>();
  for (const [index, line] of lines.entries()) {
    const no = index + 1;
    if (line === "") continue;
    const date = DATES.test(line);
    if (date && line.trim() !== lines[dated].trim()) {
      return { meet, events, problems: [{ line: no, reason: "a second meet in the file" }] };
    }
    // A table can run on under the next page's title.
    if (date || titles.includes(line.replace(/\s+/g, " ").trim())) continue;
    const header = HEADER.exec(line);
    if (header !== null) {
      table = "refused";
      let above = index - 1;
      while (above >= 0 && lines[above] === "") above--;
      let title = above;
      if (above >= 0 && WRAPPED.test(lines[above])) {
        title = above - 1;
        while (title >= 0 && lines[title] === "") title--;
      }
      const heading = title >= 0 ? readHeading(lines[title]) : null;
      const columns = readColumns(line, lines[above]);
      if (heading === null) {
        problems.push({ line: no, reason: "event heading gives no board and sex" });
      } else if (typeof columns === "string") {
        problems.push({ line: no, reason: columns });
      } else if (
        heading.ageGroup === "" &&
        (/boys|girls/i.test(heading.title) || AGE_MEET.test(meet.name))
      ) {
        problems.push({ line: no, reason: "event heading names no age group" });
      } else if (columns.synchro && !heading.synchro) {
        problems.push({ line: no, reason: "synchro columns under another event" });
      } else {
        const country = header[1] === "Country";
        table = { line: no, heading, ...columns, country, rows: [], seen: 0, last: 0 };
        tables.push(table);
      }
      continue;
    }
    const row = ROW.exec(line);
    if (row !== null) {
      if (table === "refused") continue;
      if (table === null) {
        problems.push({ line: no, reason: "row under no table that can be read" });
        continue;
      }
      const place = Number(row[1]);
      // A page that prints the header again goes on with the table before it: the same heading and
      // columns, and the next place.
      if (table.seen === 0 && place > 1) {
        const before: Table | undefined = tables[tables.length - 2];
        if (
          before?.heading.title === table.heading.title &&
          before.rounds.join() === table.rounds.join() &&
          place >= before.last &&
          place <= before.seen + 1
        ) {
          tables.pop();
          table = before;
        }
      }
      // Places run on down a table, over a page break too. Another event's rows start over.
      if (place < table.last || place > table.seen + 1) {
        problems.push({ line: no, reason: "row under no table that can be read" });
        table = null;
        continue;
      }
      table.seen++;
      table.last = place;
      const read = readRow(no, place, row[2], table.country, table.synchro, table.heading.synchro);
      if (typeof read === "string") problems.push({ line: no, reason: read });
      else table.rows.push(read);
      continue;
    }
    // Part of a cell printed over two lines: indented words beside a row. The numbers are printed on
    // the lower line, so the words above a row are its own.
    if (/^\s{4}/.test(line) && !/\d/.test(line) && !WRAPPED.test(line) && !readHeading(line)) {
      if (ROW.test(lines[index + 1] ?? "")) wrapped.add(no + 1);
      else if (ROW.test(lines[index - 1] ?? "")) wrapped.add(no - 1);
      continue;
    }
    if (SCORE.test(line)) problems.push({ line: no, reason: "unrecognized line" });
    table = null;
  }

  // Per sex, board, age group and round: the event a later table of the same one goes on.
  const current = new Map<string, BookletEvent>();
  for (const found of tables) {
    const rows = found.rows.filter((row) => {
      if (!wrapped.has(row.line)) return true;
      problems.push({ line: row.line, reason: "name or club printed over two lines" });
      return false;
    });
    if (rows.length === 0) continue;
    const unclear = unclearRounds({ ...found, rows });
    if (unclear !== null) {
      problems.push({ line: found.line, reason: unclear });
      continue;
    }
    const { heading } = found;
    for (const [i, round] of found.rounds.entries()) {
      const entries: BookletEntry[] = [];
      for (const row of rows) {
        const reached = row.totals[i];
        if (reached === undefined) continue;
        entries.push({
          line: row.line,
          rank: reached.rank,
          status: row.exhibition ? "exhibition" : "ranked",
          divers: row.divers,
          group: heading.ageGroup,
          club: row.club,
          total: reached.total,
          carriedTotal: reached.carried,
          dives: [],
        });
      }
      if (entries.length === 0) continue;
      // A table that starts over is another event of the same kind, unless it prints the same rows.
      const key = `${heading.sex} ${heading.apparatus} ${heading.ageGroup} ${round}`;
      const before = current.get(key);
      if (
        before?.entries.length === entries.length &&
        entries.every(
          (entry, at) =>
            entry.rank === before.entries[at].rank &&
            entry.total === before.entries[at].total &&
            entry.divers.join("/") === before.entries[at].divers.join("/"),
        )
      ) {
        problems.push({ line: found.line, reason: "event printed twice" });
      } else {
        const event: BookletEvent = {
          line: found.line,
          title: heading.title,
          sex: heading.sex,
          ageGroup: heading.ageGroup,
          apparatus: heading.apparatus,
          round,
          judges: null,
          entries,
        };
        current.set(key, event);
        events.push(event);
      }
    }
  }
  for (const event of events) {
    if (!ordered(event.entries)) {
      problems.push({ line: event.line, reason: "places do not follow totals" });
    }
  }
  return { meet, events, problems: problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)) };
}
