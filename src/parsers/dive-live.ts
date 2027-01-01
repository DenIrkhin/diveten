import { expectedPoints, formatHundredths, hundredths } from "../domain/scoring.ts";
import type {
  Apparatus,
  BookletDive,
  BookletEntry,
  BookletEvent,
  BookletMeet,
  BookletProblem,
  ParsedBooklet,
  Round,
  Sex,
} from "../domain/types.ts";
import { pagesOf, SHEET_NOTE } from "./dive-sheet.ts";
import { ordered } from "./result-list.ts";

// Reads a results booklet of the Dive Live software. Each event is printed twice under the same
// title: a ranking page (`Ex. Rank Name Group Club Total`), then dive pages that repeat each entry
// over one line per dive, `code height DD marks points`, with no running total. The height or the
// marks can be set on a line of their own above the code, the difficulty or the points below it.
//
// Nothing is guessed. An entry is stored only when every dive's points follow from its marks and
// difficulty, the points add up to the printed total, and the ranking page prints the same rank,
// name and total. The dive pages name every diver `Open`, so the age group of the entry is the
// ranking page's. A title printed twice is read only for the one printing that holds dives no other
// printing of its event holds: the other ranks a part of those dives again.

const CREDIT = /Created using the Dive Live LLC\./;
const HEADER = /^\s*Ex\. Rank\s+Name\s+Group\s+Club\s+Total$/;
const SKIP = /^\s*(?:Created using the |Signature _|Referee:)/;
const JUDGE_LINE = /^\s*Judge \d+\s*:/;
const JUDGE_NUMBER = /Judge (\d+)\s*:/g;
const DATE = /^\s*(\d{4}-\d{2}-\d{2})$/;
const TITLE =
  /^(\d{1,2}-\d{1,2}|Open) (Girls|Boys|Women's|Men's) (1M|3M|Platform|High Dive)(?: (PRELIMS|FINALS))?$/;
const APPARATUS: Readonly<Record<string, Apparatus>> = {
  "1M": "1m",
  "3M": "3m",
  Platform: "platform",
  "High Dive": "high_diving",
};
const ENTRY = /^\s*(\d{1,3})\s+(\S.*?)\s+([A-F] - Group|Open)\s+(\S.*?)\s+(\d{1,4}\.\d{2})$/;
/** A place, then a name: a line shaped like this is an entry's, whether it is read or not. */
const ENTRY_LIKE = /^\s*\d{1,3}\s+\p{L}/u;
// Marks have one decimal, a difficulty and points two: no one of them is read as another.
const MARKS = String.raw`\d{1,2}\.\d(?!\d)(?:\s+\d{1,2}\.\d(?!\d))+`;
const CODE_LINE = new RegExp(
  String.raw`^\s*([1-6]\d{2,3}[A-D])(?:\s+(\d{1,2}(?:\.5)?M))?(?:\s+(\d\.\d{2}))?(?:\s+(${MARKS}))?(?:\s+(\d{1,3}\.\d{2}))?$`,
);
const HEIGHT_LINE = /^\s*(\d{1,2}(?:\.5)?M)$/;
const MARKS_LINE = new RegExp(String.raw`^\s*(${MARKS})$`);
const AMOUNT_LINE = /^\s*(\d{1,3}\.\d{2})$/;

interface Dive {
  line: number;
  code: string;
  height: string | null;
  dd: string | null;
  scores: number[] | null;
  points: string | null;
}

interface Row {
  line: number;
  rank: number;
  name: string;
  group: string;
  club: string;
  total: number;
  dives: Dive[];
  refused: string | null;
}

/** One printing of a title: its first page carries the judges, the next ones continue it. */
interface Block {
  line: number;
  title: string;
  judges: number | null;
  rows: Row[];
}

/** The blocks of the results pages, ranking pages and dive pages alike, in printed order. */
function readBlocks(text: string, meet: BookletMeet, problems: BookletProblem[]): Block[] {
  const blocks: Block[] = [];
  const dates: string[] = [];
  let block: Block | null = null;
  let row: Row | null = null;
  // What is printed of a dive before its code line, and the dive still short of a value.
  let height: string | null = null;
  let scores: number[] | null = null;
  let open: Dive | null = null;
  const refuse = (line: number, reason: string): void => {
    if (row === null) problems.push({ line, reason });
    else row.refused ??= reason;
  };
  // A height or marks set above a dive that never came belong to no dive of the row.
  const endRow = (line: number): void => {
    if (height !== null || scores !== null || open !== null) refuse(line, "dive cut short");
    height = null;
    scores = null;
    open = null;
  };
  for (const page of pagesOf(text, problems)) {
    const headerAt = page.lines.findIndex((line) => HEADER.test(line));
    if (headerAt === -1) {
      if (blocks.length === 0) {
        for (const line of page.lines) {
          const date = DATE.exec(line);
          if (date !== null) dates.push(date[1]);
        }
      }
      continue;
    }
    const head = page.lines.slice(0, headerAt).flatMap((line, at) => {
      const printed = line.trim().replace(/\s+/g, " ");
      return printed === "" ? [] : [{ printed, no: page.first + at }];
    });
    const title = head[0]?.printed ?? "";
    const name = head[1]?.printed ?? "";
    if (meet.name === "") {
      meet.name = name;
      meet.venue = head[2]?.printed ?? "";
    } else if (meet.name !== name) {
      problems.push({ line: page.first, reason: "page of another meet" });
      continue;
    }
    const body = page.lines.slice(headerAt + 1);
    if (block === null || block.title !== title || body.some((line) => /^\s*Referee:/.test(line))) {
      endRow(page.first);
      row = null;
      block = { line: head[0]?.no ?? page.first, title, judges: null, rows: [] };
      blocks.push(block);
    }
    for (const [at, line] of body.entries()) {
      const no = page.first + headerAt + 1 + at;
      if (line.trim() === "" || SKIP.test(line)) continue;
      if (JUDGE_LINE.test(line)) {
        for (const judge of line.matchAll(JUDGE_NUMBER)) {
          block.judges = Math.max(block.judges ?? 0, Number(judge[1]));
        }
        continue;
      }
      const dive = CODE_LINE.exec(line);
      if (dive !== null) {
        const [, code, own, dd, marks, points] = dive;
        const judged = marks?.split(/\s+/).map(Number);
        if (open !== null || row === null) {
          refuse(no, row === null ? "dive line without an entry" : "dive cut short");
        }
        if (own !== undefined && height !== null) refuse(no, "height line of no dive");
        open = {
          line: no,
          code,
          height: own ?? height,
          dd: dd ?? null,
          scores: judged ?? scores,
          points: points ?? null,
        };
        row?.dives.push(open);
        height = null;
        scores = null;
        if (open.dd !== null && open.scores !== null && open.points !== null) open = null;
        continue;
      }
      const lone = HEIGHT_LINE.exec(line);
      if (lone !== null) {
        if (height !== null) refuse(no, "height line of no dive");
        height = lone[1];
        continue;
      }
      const marks = MARKS_LINE.exec(line);
      if (marks !== null) {
        scores = marks[1].split(/\s+/).map(Number);
        continue;
      }
      const amount = AMOUNT_LINE.exec(line);
      if (amount !== null && open !== null && (open.dd === null) !== (open.points === null)) {
        if (open.dd === null) open.dd = amount[1];
        else open.points = amount[1];
        open = null;
        continue;
      }
      const entry = ENTRY.exec(line);
      if (entry !== null) {
        endRow(no);
        const [, rank, diver, group, club, total] = entry;
        row = {
          line: no,
          rank: Number(rank),
          name: diver.replace(/\s+/g, " ").replace(/ ,/g, ","),
          group,
          club: club.replace(/\s+/g, " "),
          total: Number(total),
          dives: [],
          refused: null,
        };
        block.rows.push(row);
        continue;
      }
      problems.push({ line: no, reason: "unrecognized line" });
      // An entry not read ends the row above. Anything else can be a dive of it, even one worth
      // nothing, which no total would miss.
      if (ENTRY_LIKE.test(line)) {
        endRow(no);
        row = null;
      } else if (row !== null) row.refused ??= "unrecognized line";
    }
  }
  endRow(block?.line ?? 1);
  dates.sort();
  meet.startDate = dates[0] ?? null;
  meet.endDate = dates.at(-1) ?? null;
  return blocks;
}

const rankingKey = (title: string, row: Row): string =>
  `${title}\n${row.rank}\n${row.name}\n${hundredths(row.total)}`;

/**
 * The performed dives of a printing, whatever the round. The marks are put in order: two printings
 * of one dive can list the judges differently.
 */
const diveKeys = (block: Block): string[] => {
  const event = block.title.replace(/ (?:PRELIMS|FINALS)$/, "");
  return block.rows.flatMap((row) =>
    row.dives
      .filter((dive) => Number(dive.points) > 0)
      .map((dive) => {
        const marks = dive.scores?.toSorted((a, b) => a - b);
        return `${event}\n${row.name}\n${dive.code}\n${marks}\n${dive.points}`;
      }),
  );
};

/** The dive blocks to read: each title once, the rest listed as problems. */
function chosen(blocks: readonly Block[], problems: BookletProblem[]): Block[] {
  const titles = Map.groupBy(blocks, (block) => block.title);
  return [...titles.values()].flatMap((printings) => {
    if (printings.length === 1) return printings;
    const own = printings.filter((printing) => {
      const others = new Set(blocks.filter((block) => block !== printing).flatMap(diveKeys));
      return diveKeys(printing).some((key) => !others.has(key));
    });
    for (const printing of printings) {
      if (own.length === 1 && own[0] === printing) continue;
      problems.push({ line: printing.line, reason: `event printed twice: ${printing.title}` });
    }
    return own.length === 1 ? own : [];
  });
}

/** One stored entry, or why the row is left out. */
function readEntry(row: Row, group: string | undefined): BookletEntry | string {
  if (row.refused !== null) return row.refused;
  if (group === undefined) return "ranking page does not print this rank and total";
  let sum = 0;
  const dives: BookletDive[] = [];
  for (const [at, dive] of row.dives.entries()) {
    const { dd, scores, points } = dive;
    if (dd === null || scores === null || points === null) return "dive cut short";
    // Every dive line prints its height: one without lost it.
    if (dive.height === null) return "dive has no height";
    if (expectedPoints(scores, Number(dd), 0) !== hundredths(Number(points))) {
      return "dive points do not follow from its marks and difficulty";
    }
    sum += hundredths(Number(points));
    dives.push({
      line: dive.line,
      roundNo: at + 1,
      height: dive.height,
      diverIndexes: [],
      code: dive.code,
      dd: Number(dd),
      scores,
      penalty: 0,
      points: Number(points),
      runningTotal: sum / 100,
      rankAfter: null,
      performed: Number(points) > 0 || scores.some((score) => score > 0),
      check: "ok",
    });
  }
  if (sum !== hundredths(row.total)) {
    return `dive points do not add up to the total: ${formatHundredths(sum)} against ${row.total.toFixed(2)}`;
  }
  return {
    line: row.line,
    rank: row.rank,
    status: "ranked",
    divers: [row.name],
    group,
    club: row.club,
    total: row.total,
    carriedTotal: 0,
    dives,
  };
}

/**
 * Reads the `pdftotext -layout` text of a Dive Live results booklet. Null when the text is of
 * other software or prints no dive.
 */
export function parseDiveLive(text: string): ParsedBooklet | null {
  if (!CREDIT.test(text)) return null;
  const meet: BookletMeet = { name: "", venue: "", startDate: null, endDate: null };
  const problems: BookletProblem[] = [];
  const blocks = readBlocks(text, meet, problems);
  const dived = (block: Block): boolean => block.rows.some((row) => row.dives.length > 0);
  if (!blocks.some(dived)) return null;
  // The age group each ranking page prints, and the ranked entries no dive page has repeated yet.
  const ranking = new Map<string, string>();
  const unread = new Map<string, number>();
  for (const block of blocks.filter((block) => !dived(block))) {
    for (const row of block.rows) {
      ranking.set(rankingKey(block.title, row), row.group);
      unread.set(rankingKey(block.title, row), row.line);
    }
  }
  const events: BookletEvent[] = [];
  for (const block of chosen(blocks.filter(dived), problems)) {
    const heading = TITLE.exec(block.title);
    if (heading === null) {
      problems.push({ line: block.line, reason: "event heading not understood" });
      for (const row of block.rows) unread.delete(rankingKey(block.title, row));
      continue;
    }
    const [, ageGroup, sexWord, board, roundWord] = heading;
    const sex: Sex = sexWord === "Girls" || sexWord === "Women's" ? "F" : "M";
    const round: Round | null =
      roundWord === undefined ? null : roundWord === "PRELIMS" ? "prelim" : "final";
    const entries: BookletEntry[] = [];
    for (const row of block.rows) {
      const key = rankingKey(block.title, row);
      const entry = readEntry(row, ranking.get(key));
      unread.delete(key);
      if (typeof entry === "string") problems.push({ line: row.line, reason: entry });
      else entries.push(entry);
    }
    if (entries.length === 0) continue;
    if (!ordered(entries)) {
      problems.push({ line: block.line, reason: "places do not follow totals" });
    }
    events.push({
      line: block.line,
      title: block.title,
      sex,
      ageGroup,
      apparatus: APPARATUS[board],
      round,
      judges: block.judges,
      entries,
    });
  }
  // A ranking of a title read once has every entry on the dive pages; one of a title printed twice
  // can belong to the printing left out.
  const twice = new Set(
    [...Map.groupBy(blocks.filter(dived), (block) => block.title)]
      .filter(([, printings]) => printings.length > 1)
      .map(([title]) => title),
  );
  for (const [key, line] of unread) {
    if (!twice.has(key.slice(0, key.indexOf("\n")))) {
      problems.push({ line, reason: "ranked entry has no dive page" });
    }
  }
  events.sort((a, b) => a.line - b.line);
  // Never publishes by itself: the note is a parse problem, which every publish step holds.
  if (events.length > 0) problems.push({ line: events[0].line, reason: SHEET_NOTE });
  return { meet, events, problems: problems.sort((a, b) => a.line - b.line) };
}
