import { splitDiverNames } from "../domain/names.ts";
import {
  expectedPoints,
  expectedRipPoints,
  formatHundredths,
  hundredths,
} from "../domain/scoring.ts";
import type {
  BookletDive,
  BookletEntry,
  BookletEvent,
  BookletMeet,
  BookletProblem,
  ParsedBooklet,
  Sex,
} from "../domain/types.ts";
import { pagesOf, SHEET_NOTE } from "./dive-sheet.ts";
import { ordered } from "./result-list.ts";

// Reads an ISS high-diving booklet that prints each event in stages: `Junior Elite Boys Rounds 1-2`,
// `… Round 3`, `… Round 4`, each with its own results pages. A stage's page repeats each diver
// over the dives of that stage only, and its total counts the stages before. The stages are one
// event: an entry has every dive, the last stage's place and total, and after each stage's last
// dive the place that stage's page prints.
//
// Nothing is guessed. A stage's dive points follow from the marks by one rule for the whole page:
// the highest and lowest left out, or, as a fourth round was scored, every mark counted and brought
// to three marks' worth. An entry is stored only when each stage's total is the one before plus its
// own dives, it has the dives of every round, and its event's stages run from round 1 without a gap.
// A stage can also be ranked on a page with no dives: an event with a ranked stage whose dives are
// not read is left out, as its places would be those of an earlier round.

const CREDIT = /Created using the ISS MMS\b/;
const HEADER = /^\s*Ex\.\s+Rank\s+Name\s+Group\s+Club\s+Total$/;
const TITLE = /^(\S.*?) (Girls|Boys|Men|Women) Rounds? (\d)(?:-(\d))?$/;
const SKIP = /^\s*(?:Created using the |Licensed to |Referee:)/;
const JUDGE_LINE = /^\s*Judge \d+:/;
const JUDGE_NUMBER = /Judge (\d+):/g;
const DATE = /^\s*(\d{4}-\d{2}-\d{2})$/;
const ENTRY = /^\s*(\d{1,3})\.\s+(\S.*?)\s+([A-F] - Group|Open)\s+(\S.*?)\s+(\d{1,4}\.\d{2})$/;
// `height code DD marks points`; a mark of 10.0 can touch the one before it.
const DIVE =
  /^\s*(\d{1,2}(?:\.5)?M)\s+(\d{3,5}[A-F])\s+(\d\.\d)\s+((?:(?:10\.0|\d\.\d)\s*)+?)\s+(\d{1,3}\.\d{2})$/;
const MARK = /10\.0|\d\.\d/g;
const RULES = [expectedPoints, expectedRipPoints] as const;

interface Row {
  line: number;
  rank: number;
  name: string;
  group: string;
  club: string;
  total: number;
  dives: Omit<BookletDive, "roundNo" | "runningTotal" | "rankAfter">[];
  refused: string | null;
}

/** One stage's results pages. */
interface Stage {
  line: number;
  event: string;
  ageGroup: string;
  sex: Sex;
  from: number;
  to: number;
  judges: number | null;
  rows: Row[];
}

/** The stages of the results pages; null when a results page is of no stage. */
function readStages(text: string, meet: BookletMeet, problems: BookletProblem[]): Stage[] | null {
  const stages: Stage[] = [];
  const dates: string[] = [];
  let stage: Stage | null = null;
  let row: Row | null = null;
  for (const page of pagesOf(text, problems)) {
    const headerAt = page.lines.findIndex((line) => HEADER.test(line));
    if (headerAt === -1) {
      if (stages.length === 0) {
        for (const line of page.lines) {
          const date = DATE.exec(line);
          if (date !== null) dates.push(date[1]);
        }
      }
      continue;
    }
    const head = page.lines
      .slice(0, headerAt)
      .map((line) => line.trim().replace(/\s+/g, " "))
      .filter((line) => line !== "");
    const title = TITLE.exec(head[0] ?? "");
    if (title === null) return null;
    const [, ageGroup, sexWord, first, last] = title;
    const event = `${ageGroup} ${sexWord}`;
    const from = Number(first);
    const body = page.lines.slice(headerAt + 1);
    const name = head[1] ?? "";
    if (meet.name === "") {
      meet.name = name;
      meet.venue = head[2] ?? "";
    } else if (meet.name !== name) {
      problems.push({ line: page.first, reason: "page of another meet" });
      continue;
    }
    // A page with no referee goes on with the stage before it.
    if (
      stage === null ||
      stage.event !== event ||
      stage.from !== from ||
      body.some((line) => /^\s*Referee:/.test(line))
    ) {
      row = null;
      stage = {
        line: page.first,
        event,
        ageGroup,
        sex: sexWord === "Girls" || sexWord === "Women" ? "F" : "M",
        from,
        to: Number(last ?? first),
        judges: null,
        rows: [],
      };
      stages.push(stage);
    }
    for (const [at, line] of body.entries()) {
      const no = page.first + headerAt + 1 + at;
      if (line === "" || SKIP.test(line)) continue;
      if (JUDGE_LINE.test(line)) {
        for (const judge of line.matchAll(JUDGE_NUMBER)) {
          stage.judges = Math.max(stage.judges ?? 0, Number(judge[1]));
        }
        continue;
      }
      const dive = DIVE.exec(line);
      if (dive !== null && row !== null) {
        const [, height, code, dd, marks, points] = dive;
        const scores = (marks.match(MARK) ?? []).map(Number);
        row.dives.push({
          line: no,
          height,
          diverIndexes: [],
          code,
          dd: Number(dd),
          scores,
          penalty: 0,
          points: Number(points),
          performed: Number(points) > 0 || scores.some((score) => score > 0),
          check: "ok",
        });
        continue;
      }
      const entry = ENTRY.exec(line);
      if (entry !== null) {
        const [, rank, diver, group, club, total] = entry;
        row = {
          line: no,
          rank: Number(rank),
          name: diver.replace(/\s+/g, " "),
          group,
          club: club.replace(/\s+/g, " "),
          total: Number(total),
          dives: [],
          refused: null,
        };
        stage.rows.push(row);
        continue;
      }
      if (row === null) problems.push({ line: no, reason: "unrecognized line" });
      else row.refused ??= "unrecognized line";
    }
  }
  dates.sort();
  meet.startDate = dates[0] ?? null;
  meet.endDate = dates.at(-1) ?? null;
  return stages;
}

/** One diver's entry over an event's stages, or why it is left out and where. */
function readEntry(
  stages: readonly Stage[],
  name: string,
  line: number,
): BookletEntry | BookletProblem {
  const dives: BookletDive[] = [];
  let sum = 0;
  let last: Row | null = null;
  for (const stage of stages) {
    const rows = stage.rows.filter((row) => row.name === name);
    if (rows.length !== 1) return { line, reason: "not printed once in every round" };
    const [row] = rows;
    if (row.refused !== null) return { line: row.line, reason: row.refused };
    if (row.dives.length !== stage.to - stage.from + 1) {
      return { line: row.line, reason: "row has not a dive for each round" };
    }
    for (const [at, dive] of row.dives.entries()) {
      sum += hundredths(dive.points);
      dives.push({
        ...dive,
        roundNo: dives.length + 1,
        runningTotal: sum / 100,
        rankAfter: at === row.dives.length - 1 ? row.rank : null,
      });
    }
    if (sum !== hundredths(row.total)) {
      return {
        line: row.line,
        reason: `dive points do not add up to the total: ${formatHundredths(sum)} against ${row.total.toFixed(2)}`,
      };
    }
    last = row;
  }
  if (last === null) return { line, reason: "not printed once in every round" };
  return {
    line: last.line,
    rank: last.rank,
    status: "ranked",
    divers: splitDiverNames(name),
    group: last.group,
    club: last.club,
    total: last.total,
    carriedTotal: 0,
    dives,
  };
}

/** Refuses every row of a stage whose page no one scoring rule bears out. */
function checkPoints(stage: Stage): void {
  const dives = stage.rows.flatMap((row) => row.dives);
  const borne = RULES.some((rule) =>
    dives.every((dive) => rule(dive.scores, dive.dd, 0) === hundredths(dive.points)),
  );
  if (borne) return;
  for (const row of stage.rows) {
    row.refused ??= "dive points do not follow from its marks and difficulty";
  }
}

/**
 * Reads the `pdftotext -layout` text of a staged high-diving booklet. Null when the text is no such
 * booklet.
 */
export function parseHighDivingStages(text: string): ParsedBooklet | null {
  if (!CREDIT.test(text)) return null;
  const meet: BookletMeet = { name: "", venue: "", startDate: null, endDate: null };
  const problems: BookletProblem[] = [];
  const stages = readStages(text, meet, problems);
  const dived = (stage: Stage): boolean => stage.rows.some((row) => row.dives.length > 0);
  if (stages === null || !stages.some(dived)) return null;
  const events: BookletEvent[] = [];
  for (const [title, printed] of Map.groupBy(stages, (stage) => stage.event)) {
    const ordinal = printed.filter(dived).sort((a, b) => a.from - b.from);
    // The pages that only rank a stage say nothing the dive pages of that stage do not.
    const ranked = printed.filter((stage) => !dived(stage));
    for (const row of ranked.flatMap((stage) => stage.rows)) {
      if (row.refused !== null) problems.push({ line: row.line, reason: row.refused });
    }
    const unread = ranked.find(
      (stage) => !ordinal.some((own) => own.from === stage.from && own.to === stage.to),
    );
    if (unread !== undefined) {
      problems.push({ line: unread.line, reason: `event round has no dives: ${title}` });
      continue;
    }
    const [first] = ordinal;
    if (ordinal.some((stage, at) => stage.from !== (at === 0 ? 1 : ordinal[at - 1].to + 1))) {
      problems.push({ line: first.line, reason: `event rounds do not follow on: ${title}` });
      continue;
    }
    const heights = ordinal.flatMap((stage) =>
      stage.rows.flatMap((row) => row.dives.map((dive) => Number.parseFloat(dive.height ?? ""))),
    );
    // As for the booklets: a platform event with a dive from above 10 m is high diving.
    if (!heights.some((height) => height > 10)) {
      problems.push({ line: first.line, reason: `not a high-diving event: ${title}` });
      continue;
    }
    for (const stage of ordinal) checkPoints(stage);
    // Every diver any page of the event names: one on no dive page is said, not lost.
    const named = new Map(
      printed.flatMap((stage) => stage.rows.map((row) => [row.name, row.line] as const)),
    );
    const entries: BookletEntry[] = [];
    for (const [name, line] of named) {
      const entry = readEntry(ordinal, name, line);
      if ("reason" in entry) problems.push(entry);
      else entries.push(entry);
    }
    if (entries.length === 0) continue;
    entries.sort((a, b) => a.rank - b.rank);
    if (!ordered(entries)) {
      problems.push({ line: first.line, reason: "places do not follow totals" });
    }
    events.push({
      line: first.line,
      title,
      sex: first.sex,
      ageGroup: first.ageGroup,
      apparatus: "high_diving",
      round: null,
      judges: ordinal.reduce<number | null>(
        (most, stage) => (stage.judges === null ? most : Math.max(most ?? 0, stage.judges)),
        null,
      ),
      entries,
    });
  }
  events.sort((a, b) => a.line - b.line);
  // Never publishes by itself: the note is a parse problem, which every publish step holds.
  if (events.length > 0) problems.push({ line: events[0].line, reason: SHEET_NOTE });
  return { meet, events, problems: problems.sort((a, b) => a.line - b.line) };
}
