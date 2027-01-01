import type { Apparatus, BookletEntry, BookletEvent, ParsedBooklet, Sex } from "../domain/types.ts";
import { MAX_LINE_LENGTH, ordered, readDates } from "./result-list.ts";

// Reads the hand-made tables of Quebec's regional finals and selections, as printed by
// `pdftotext -layout` or by the spreadsheet and document converter:
// - girls' and boys' tables side by side, a column per board beside their sum (`1m 3m Cumulatif`);
// - three lists side by side, one per board and one of the sum, each with its own places;
// - a registration sheet with a score and a place column per board;
// - a document's tables with a column per board and no places;
// - a club's dive-by-dive table, one total beside its dives.
// Each score of a board is one entry. A printed sum is not stored: where it stands on the row of its
// own scores, it checks them. Where a table prints no place for a board, the places follow that
// table's scores. Nothing is guessed: a file with one line that cannot be read exactly, or one such
// sum that does not add up, is not read at all.

type Board = "1m" | "3m";
const BOARDS: readonly Board[] = ["1m", "3m"];

interface Line {
  no: number;
  page: number;
  text: string;
}

/** A run of words one space apart, and where it starts. */
interface Cell {
  text: string;
  at: number;
}

/** What a layout reads of a file. */
interface Read {
  name: string;
  venue: string;
  events: BookletEvent[];
}

const SCORE = /^\d{1,3}(?:[.,]\d{1,3})?$/;
const DECIMAL = /\d[.,]\d/;
const NAME = /^\p{L}[\p{L}\p{M}'’. -]*$/u;

const cellOf = (match: RegExpExecArray): Cell => ({ text: match[0], at: match.index });
const wordsIn = (line: string): Cell[] => Array.from(line.matchAll(/\S+/g), cellOf);
const cellsIn = (line: string): Cell[] => Array.from(line.matchAll(/\S+(?: \S+)*/g), cellOf);

/** The cells of a row, with numbers set one space from their neighbours taken apart. */
const valuesIn = (line: string): Cell[] =>
  cellsIn(line).flatMap((cell) =>
    /^\d/.test(cell.text)
      ? wordsIn(cell.text).map((word) => ({ text: word.text, at: cell.at + word.at }))
      : [cell],
  );

const spaced = (line: string): string => line.trim().replace(/\s+/g, " ");
const value = (text: string): number => Number(text.replace(",", "."));
const adds = (parts: number, total: number): boolean => Math.abs(parts - total) < 0.005;
const sexOf = (word: string): Sex => (/^(?:filles|femmes|f)$/i.test(word) ? "F" : "M");
/**
 * The board of a row's only score: that of the nearer column among rows that print both scores, by
 * where a score starts or ends. Null when no such row says.
 */
function boardOf(score: Cell, pairs: ReadonlyArray<readonly [Cell, Cell]>): Board | null {
  const end = (cell: Cell): number => cell.at + cell.text.length;
  const [one, three] = [0, 1].map((i) =>
    Math.min(
      ...pairs.map((pair) =>
        Math.min(Math.abs(score.at - pair[i].at), Math.abs(end(score) - end(pair[i]))),
      ),
    ),
  );
  if (one === three) return null;
  return one < three ? "1m" : "3m";
}

function entry(
  line: number,
  rank: number,
  diver: string,
  total: number,
  group: string,
  club = "",
): BookletEntry {
  return {
    line,
    rank,
    status: "ranked",
    divers: [diver],
    group,
    club,
    total,
    carriedTotal: 0,
    dives: [],
  };
}

/** Adds the event when it has an entry. */
function addEvent(
  events: BookletEvent[],
  title: string,
  sex: Sex,
  ageGroup: string,
  apparatus: Apparatus,
  entries: BookletEntry[],
): void {
  if (entries.length === 0) return;
  events.push({
    line: Math.min(...entries.map((e) => e.line)),
    title,
    sex,
    ageGroup,
    apparatus,
    round: null,
    judges: null,
    entries,
  });
}

/** The entries by total, each with its place among them; equal totals share one. */
function placed(entries: BookletEntry[]): BookletEntry[] {
  entries.sort((a, b) => b.total - a.total);
  for (const [i, one] of entries.entries()) {
    one.rank = i > 0 && one.total === entries[i - 1].total ? entries[i - 1].rank : i + 1;
  }
  return entries;
}

const PAIRED_TITLE =
  /^((?:Résultats )?Finale régionale des Jeux du Québec(?: \d{4})?)(?:\s+(.*))?$/iu;
const PAIRED_GROUP = /^(Filles|Garçons) (\d{1,2}-\d{1,2} ans)$/iu;
const PAIRED_HEADER = /^(?:Nom Prénom 1m 3m Cumulatif Classement Catégorie ?)+$/iu;
const CATEGORY = /^(?:Espoir|Provincial)$/iu;

interface Group {
  sex: Sex;
  ageGroup: string;
  heading: string;
}

/** A diver's row of a table: one or both boards' scores. */
interface PairedRow {
  line: number;
  diver: string;
  scores: Cell[];
}

/** One table of a header row: where it starts and what it holds. */
interface Table extends Group {
  region: string;
  /** The page and the side it stands on: its score columns are those of the tables above it. */
  columns: string;
  at: number;
  rows: PairedRow[];
}

/** The names and numbers of one table's part of a row. */
interface Part {
  names: Cell[];
  numbers: Cell[];
  closed: boolean;
}

/** A row cut into the parts of its tables; null when a category stands alone. */
function partsOf(cells: readonly Cell[]): Part[] | null {
  const parts: Part[] = [];
  let part: Part | undefined;
  for (const cell of cells) {
    if (CATEGORY.test(cell.text)) {
      if (part === undefined) return null;
      part.closed = true;
      continue;
    }
    const number = SCORE.test(cell.text);
    if (part === undefined || part.closed || (!number && part.numbers.length > 0)) {
      part = { names: [], numbers: [], closed: false };
      parts.push(part);
    }
    (number ? part.numbers : part.names).push(cell);
  }
  return parts;
}

/** Girls' and boys' tables side by side: last name, first name, 1m, 3m, their sum and a place. */
function pairedTables(lines: readonly Line[]): Read | null {
  const all: Table[] = [];
  let name = "";
  let region = "";
  let regionNext = false;
  let groups: Group[] = [];
  let tables: Table[] = [];
  for (const { no, page, text } of lines) {
    const joined = spaced(text);
    const title = PAIRED_TITLE.exec(joined);
    if (title !== null) {
      tables = [];
      // Each page names its own age groups.
      groups = [];
      name ||= title[1];
      region = title[2] ?? "";
      regionNext = region === "";
      continue;
    }
    const headings = cellsIn(text).map((cell) => PAIRED_GROUP.exec(cell.text));
    const grouping = headings.every((found) => found !== null);
    if (regionNext) {
      regionNext = false;
      if (!grouping) {
        region = joined;
        continue;
      }
    }
    if (grouping) {
      tables = [];
      groups = headings.map(([heading, who, ageGroup]) => ({
        sex: sexOf(who),
        ageGroup,
        heading,
      }));
      continue;
    }
    if (PAIRED_HEADER.test(joined)) {
      const starts = wordsIn(text).filter((word) => /^nom$/i.test(word.text));
      if (groups.length !== starts.length) return null;
      tables = groups.map((group, i) => ({
        ...group,
        region,
        columns: `${page} ${i}`,
        at: starts[i].at,
        rows: [],
      }));
      all.push(...tables);
      continue;
    }
    if (tables.length === 0) {
      if (DECIMAL.test(joined)) return null;
      continue;
    }
    const cells = valuesIn(text);
    if (!cells.some((cell) => SCORE.test(cell.text))) {
      // A legend or a subtitle holds no number; a row run into one cell does.
      if (/\d/.test(joined)) return null;
      continue;
    }
    const parts = partsOf(cells);
    if (parts === null) return null;
    for (const { names, numbers } of parts) {
      const values = numbers.map((cell) => value(cell.text));
      // A row left empty prints a sum of nothing.
      if (names.length === 0 && values[0] === 0) continue;
      if (names.length !== 2 || values.length < 3 || values.length > 4) return null;
      const [last, first] = names;
      if (!NAME.test(last.text) || !NAME.test(first.text)) return null;
      let table = tables[0];
      for (const other of tables) {
        if (Math.abs(other.at - last.at) < Math.abs(table.at - last.at)) table = other;
      }
      const sum = values.slice(0, -2).reduce((all, score) => all + score, 0);
      if (!adds(sum, values[values.length - 2])) return null;
      table.rows.push({
        line: no,
        diver: `${last.text}, ${first.text}`,
        scores: numbers.slice(0, -2),
      });
    }
  }
  const pairs = new Map<string, Array<[Cell, Cell]>>();
  for (const { columns, rows } of all) {
    for (const { scores } of rows) {
      if (scores.length !== 2) continue;
      const known = pairs.get(columns) ?? [];
      known.push([scores[0], scores[1]]);
      pairs.set(columns, known);
    }
  }
  const events: BookletEvent[] = [];
  for (const table of all) {
    const entries: Record<Board, BookletEntry[]> = { "1m": [], "3m": [] };
    for (const { line, diver, scores } of table.rows) {
      for (const [i, score] of scores.entries()) {
        // One score beside the sum says which board by where it stands.
        const board =
          scores.length === 2 ? BOARDS[i] : boardOf(score, pairs.get(table.columns) ?? []);
        if (board === null) return null;
        const total = value(score.text);
        if (total !== 0) entries[board].push(entry(line, 0, diver, total, table.ageGroup));
      }
    }
    for (const board of BOARDS) {
      const title = `${table.heading} ${board}${table.region === "" ? "" : `, ${table.region}`}`;
      addEvent(events, title, table.sex, table.ageGroup, board, placed(entries[board]));
    }
  }
  return events.length === 0 ? null : { name, venue: "", events };
}

const LIST_TITLE = /^Finale régionale des Jeux du Québec$/iu;
const LIST_HEADING = /^(Filles|Garçons) (\d{1,2}-\d{1,2} (?:Espoir|Provincial))$/iu;
const LIST_HEADER = /^Athlète Total 1m Rang Athlète Total 3m Rang Athlète Total Rang$/iu;

/**
 * Three lists side by side under a heading: 1m, 3m and their sum, each with its own places. The sum
 * list is not used: a sheet can add the 1m and 3m scores of two divers on one line of it.
 */
function boardLists(lines: readonly Line[]): Read | null {
  const events: BookletEvent[] = [];
  let name = "";
  let region = "";
  let regionNext = false;
  let group: Group | null = null;
  let headed = false;
  let entries: Record<Board, BookletEntry[]> = { "1m": [], "3m": [] };
  let delegations = false;
  const close = (): void => {
    if (group === null) return;
    for (const board of BOARDS) {
      const title = `${group.heading} ${board}, ${region}`;
      addEvent(events, title, group.sex, group.ageGroup, board, entries[board]);
    }
    group = null;
    headed = false;
    entries = { "1m": [], "3m": [] };
  };
  for (const { no, text } of lines) {
    const joined = spaced(text);
    // The delegations named after the results; no results may follow them.
    delegations ||= /^Délégation /iu.test(joined);
    if (delegations) {
      if (LIST_TITLE.test(joined) || LIST_HEADER.test(joined)) return null;
      continue;
    }
    if (LIST_TITLE.test(joined)) {
      close();
      name ||= joined;
      regionNext = true;
      continue;
    }
    if (regionNext) {
      region = joined;
      regionNext = false;
      continue;
    }
    const heading = LIST_HEADING.exec(joined);
    if (heading !== null) {
      close();
      group = { sex: sexOf(heading[1]), ageGroup: heading[2], heading: joined };
      continue;
    }
    if (LIST_HEADER.test(joined)) {
      if (group === null) return null;
      headed = true;
      continue;
    }
    const cells = valuesIn(text);
    if (!cells.some((cell) => SCORE.test(cell.text))) {
      if (/\d/.test(joined)) return null;
      continue;
    }
    if (group === null || !headed || cells.length !== 9) return null;
    for (const [i, board] of BOARDS.entries()) {
      const [diver, total, place] = cells.slice(i * 3, i * 3 + 3).map((cell) => cell.text);
      if (!NAME.test(diver) || !SCORE.test(total) || !/^\d{1,2}$/.test(place)) return null;
      // A diver who missed a board is listed with no score and no place.
      if (value(total) === 0) continue;
      if (Number(place) === 0) return null;
      entries[board].push(entry(no, Number(place), diver, value(total), group.ageGroup));
    }
  }
  close();
  return events.length === 0 ? null : { name, venue: "", events };
}

const SHEET_NAMES = /^NOM PRÉNOM Sexe/iu;
const SHEET_HEADER = /^1m Rg 3m Rg$/iu;
const SHEET_CATEGORY = /^(?:Espoir|Provincial) \d{1,2}-\d{1,2} ans$/iu;

/** A registration sheet: a numbered row per diver, with a score and a place for each board. */
function registrationSheet(lines: readonly Line[]): Read | null {
  const header = lines.findIndex((line) => SHEET_HEADER.test(spaced(line.text)));
  if (header < 0) return null;
  const above = lines.slice(0, header).map((line) => spaced(line.text));
  const title = above.findIndex((line) => /Jeux du Québec/iu.test(line));
  if (title < 0 || !above.some((line) => SHEET_NAMES.test(line))) return null;
  const season = above.slice(title + 1).find((line) => /(?<!\d)20\d{2}(?!\d)/.test(line));
  const rows: Array<{ line: number; diver: string; sex: Sex; ageGroup: string; cells: Cell[] }> =
    [];
  for (const { no, text } of lines.slice(header + 1)) {
    const joined = spaced(text);
    // Coaches and judges follow, with their telephone numbers.
    if (/certification/iu.test(joined)) break;
    if (!/^\d{1,2}(?: |$)/.test(joined)) {
      if (DECIMAL.test(joined)) return null;
      continue;
    }
    const cells = valuesIn(text);
    // An empty numbered row.
    if (cells.length === 1) continue;
    const [, last, first, sex, ...rest] = cells;
    // The birth date (three numbers) is passed over.
    const scores = rest.slice(3, -1);
    const category = rest.at(-1)?.text ?? "";
    if (
      first === undefined ||
      !NAME.test(last.text) ||
      !NAME.test(first.text) ||
      !/^[MF]$/.test(sex?.text ?? "") ||
      !rest.slice(0, 3).every((cell) => /^\d{1,4}$/.test(cell.text)) ||
      (scores.length !== 2 && scores.length !== 4) ||
      !SHEET_CATEGORY.test(category)
    ) {
      return null;
    }
    // Each score is followed by its place.
    if (!scores.every((cell, i) => (i % 2 === 0 ? SCORE : /^[1-9]\d?$/).test(cell.text))) {
      return null;
    }
    rows.push({
      line: no,
      diver: `${last.text}, ${first.text}`,
      sex: sexOf(sex.text),
      ageGroup: category,
      cells: scores,
    });
  }
  const pairs = rows.flatMap(
    ({ cells }): Array<[Cell, Cell]> => (cells.length === 4 ? [[cells[0], cells[2]]] : []),
  );
  const groups = new Map<
    string,
    { sex: Sex; ageGroup: string; board: Board; entries: BookletEntry[] }
  >();
  for (const { line, diver, sex, ageGroup, cells } of rows) {
    for (let i = 0; i < cells.length; i += 2) {
      const board = cells.length === 4 ? BOARDS[i / 2] : boardOf(cells[i], pairs);
      if (board === null) return null;
      const title = `${sex} ${ageGroup} ${board}`;
      let group = groups.get(title);
      if (group === undefined) {
        group = { sex, ageGroup, board, entries: [] };
        groups.set(title, group);
      }
      const place = Number(cells[i + 1].text);
      group.entries.push(entry(line, place, diver, value(cells[i].text), ageGroup));
    }
  }
  const events: BookletEvent[] = [];
  for (const [title, { sex, ageGroup, board, entries }] of groups) {
    entries.sort((a, b) => a.rank - b.rank);
    addEvent(events, title, sex, ageGroup, board, entries);
  }
  const name = season === undefined ? above[title] : `${above[title]} ${season}`;
  return { name, venue: "", events };
}

const SELECTION_HEADER = "Athlète|Résultats tremplin 1m|Résultats tremplin 3m";
const SELECTION_HEADING = /^Résultats athlètes? (Espoirs \d{1,2}-\d{1,2} ans) ([FM])$/iu;
const SELECTION_SCORE = /^(\d{1,3}(?:[.,]\d{1,2})?) points$/u;

/** A document's tables: a diver a row, a column of points for each board, `-` for none. */
function selectionTables(lines: readonly Line[]): Read | null {
  const events: BookletEvent[] = [];
  let venue = "";
  let group: Group | null = null;
  let headed = false;
  let entries: Record<Board, BookletEntry[]> = { "1m": [], "3m": [] };
  const close = (): void => {
    if (group === null) return;
    for (const board of BOARDS) {
      const title = `${group.heading} ${board}`;
      addEvent(events, title, group.sex, group.ageGroup, board, placed(entries[board]));
    }
    group = null;
    headed = false;
    entries = { "1m": [], "3m": [] };
  };
  for (const { no, text } of lines) {
    const joined = spaced(text);
    const heading = SELECTION_HEADING.exec(joined);
    if (heading !== null) {
      close();
      group = { sex: sexOf(heading[2]), ageGroup: heading[1], heading: joined };
      continue;
    }
    const cells = cellsIn(text).map((cell) => cell.text);
    if (cells.join("|") === SELECTION_HEADER) {
      if (group === null) return null;
      headed = true;
      continue;
    }
    if (!headed || group === null) {
      venue ||= /^Lieu ?: (.+)$/iu.exec(joined)?.[1] ?? "";
      if (DECIMAL.test(joined)) return null;
      continue;
    }
    const [diver, ...scores] = cells;
    if (scores.length !== 2 || !NAME.test(diver)) return null;
    for (const [i, board] of BOARDS.entries()) {
      if (scores[i] === "-") continue;
      const total = SELECTION_SCORE.exec(scores[i])?.[1];
      if (total === undefined) return null;
      entries[board].push(entry(no, 0, diver, value(total), group.ageGroup));
    }
  }
  close();
  return events.length === 0 ? null : { name: spaced(lines[0].text), venue, events };
}

const DIVE_HEADER = /^Nom Groupe Club No\. de Plongeon Cotes total$/iu;
const DIVE_HEADING = /^(Femmes|Hommes|Filles|Garçons) (groupe [A-F]) ([13]m)$/iu;
const DIVE_CODE = /^\d{3,4} [A-F] \d\.\d$/;
const AWARDS = /^\d{1,2}\.\d(?: \d{1,2}\.\d)+$/;

/** One diver of a dive table: the total beside the first dive, and the points of each. */
interface DiveRow {
  line: number;
  diver: string;
  club: string;
  total: number;
  points: number;
}

/** A club's table: a diver's dives a line each, with the awards and points, and one total. */
function diveTable(lines: readonly Line[]): Read | null {
  if (!lines.some((line) => DIVE_HEADER.test(spaced(line.text)))) return null;
  const events: BookletEvent[] = [];
  let heading: RegExpExecArray | null = null;
  let headed = false;
  let rows: DiveRow[] = [];
  /** Adds the table's event; false when a total is not the sum of its dives' points. */
  const close = (): boolean => {
    if (heading === null) return true;
    const [title, who, group, board] = heading;
    if (rows.some((row) => !adds(row.points, row.total))) return false;
    const entries = rows.map((row) => entry(row.line, 0, row.diver, row.total, group, row.club));
    addEvent(events, title, sexOf(who), group, board === "1m" ? "1m" : "3m", placed(entries));
    heading = null;
    headed = false;
    rows = [];
    return true;
  };
  for (const { no, text } of lines) {
    const joined = spaced(text);
    const next = DIVE_HEADING.exec(joined);
    if (next !== null) {
      if (!close()) return null;
      heading = next;
      continue;
    }
    if (DIVE_HEADER.test(joined)) {
      if (heading === null) return null;
      headed = true;
      continue;
    }
    const cells = cellsIn(text).map((cell) => cell.text);
    const code = cells.findIndex((cell) => DIVE_CODE.test(cell));
    if (code < 0) {
      if (DECIMAL.test(joined)) return null;
      continue;
    }
    const [awards, points, total] = cells.slice(code + 1);
    if (!headed || !AWARDS.test(awards ?? "") || !SCORE.test(points ?? "")) return null;
    if (total !== undefined) {
      const [diver, , club] = cells;
      if (code !== 3 || cells.length !== 7 || !NAME.test(diver) || !SCORE.test(total)) return null;
      rows.push({ line: no, diver, club, total: value(total), points: value(points) });
      continue;
    }
    const row = rows.at(-1);
    if (row === undefined || code > 1) return null;
    // The rest of a club's name, wrapped under it.
    if (code === 1) row.club += row.club.endsWith("-") ? cells[0] : ` ${cells[0]}`;
    row.points += value(points);
  }
  if (!close()) return null;
  const name = lines.slice(0, 2).map((line) => spaced(line.text));
  return { name: name.join(" "), venue: "", events };
}

/**
 * Reads the text of one file of regional tables. Null when the text is none of them, or holds a line
 * that cannot be read exactly.
 */
export function parseRegionalTables(text: string): ParsedBooklet | null {
  const lines: Line[] = [];
  let page = 0;
  for (const [i, raw] of text.split("\n").entries()) {
    if (raw.startsWith("\f")) page++;
    const line = raw.replace(/^[\f\v]+/, "").trimEnd();
    if (line.length > MAX_LINE_LENGTH) return null;
    if (line !== "") lines.push({ no: i + 1, page, text: line });
  }
  const read =
    pairedTables(lines) ??
    boardLists(lines) ??
    registrationSheet(lines) ??
    selectionTables(lines) ??
    diveTable(lines);
  if (read === null || read.events.length === 0 || read.name === "") return null;
  const { name, venue, events } = read;
  return {
    meet: { name, venue, ...readDates(lines) },
    events,
    problems: events
      .filter((event) => !ordered(event.entries))
      .map((event) => ({ line: event.line, reason: "places do not follow totals" })),
  };
}
