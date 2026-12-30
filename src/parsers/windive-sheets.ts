import { hundredths } from "../domain/scoring.ts";
import {
  AMOUNT,
  CODE,
  JUDGE_LABEL,
  MARK,
  type Page,
  type Row,
  readHeading,
  type Sheet,
  type Table,
} from "./dive-sheet.ts";

// Reads the detail reports of the WinDive scoring software, as printed by `pdftotext -layout`:
//
//                        International Youth Diving Meet
//                             2012-04-26 - 2012-04-29
//   DETAIL REPORT
//   COMPETITION: 2.2      SPRINGBOARD 1M GIRLS GROUP B FINAL            Youth B
//    RA NAME            NAT    DIVE   DD    J1  J2  J3  J4  J5      PE   PKT      TDD   TOTAL
//     1. Sample, Anna   AAA    105C   2.4   7.5 7.5 7.5 7.0 7.0         52.80 2.  7.2   338.25
//                              403B   2.4   7.0 7.0 7.0 7.0 7.0         50.40 2. (103.20)
//
// The report's `RESULT` page ranks the event again; an entry must agree with it.

const DATES =
  /^\s*(?:(\d{4})-(\d\d)-(\d\d)|(\d\d)-(\d\d)-(\d{4}))\s+-\s+(?:(\d{4})-(\d\d)-(\d\d)|(\d\d)-(\d\d)-(\d{4}))\s*$/;
/** The event and, in a cell of its own, its age group. */
const COMPETITION = /^\s*COMPETITION:\s*[\d.]+\s+(\S.*)$/;
/** `[rank. Name NAT] code DD …`; a country's second entry is printed `AAA 2`. */
const DIVE = new RegExp(
  String.raw`^\s*(?:(\d{1,3})\.\s+(\S.*?)\s+([A-Z]{3,5})(?: \d)?\s+)?(${CODE})\s+(\d\.\d)\s+(\d.*)$`,
  "u",
);
const PLACED = /^\s*\d{1,3}\.\s/;
const NAME = /^([^,]+),\s*([^,]+)$/;

/** `Sample, Anna`, or two such names for a pair. */
function divers(parts: readonly string[], pair: boolean): string[] | null {
  if (parts.length !== (pair ? 2 : 1)) return null;
  const read: string[] = [];
  for (const part of parts) {
    const name = NAME.exec(part.trim());
    if (name === null) return null;
    read.push(`${name[1].trim().toUpperCase()}, ${name[2].trim()}`);
  }
  return read;
}

/** Adds the events of a WinDive report to `sheet`. */
export function readWinDive(pages: readonly Page[], sheet: Sheet): void {
  for (const page of pages) {
    const competition = page.lines.findIndex((line) => COMPETITION.test(line));
    const event = COMPETITION.exec(page.lines[competition] ?? "");
    const kind = page.lines.find((line) => /^\s*(?:RESULT|DETAIL REPORT)(?:\s|$)/.test(line));
    if (event === null || kind === undefined) continue;
    const at = page.first + competition;
    const heading = readHeading([event[1]]);
    if (/^\s*RESULT/.test(kind)) {
      if (typeof heading !== "string") sheet.ranking(heading.title, page);
      continue;
    }
    const header = page.lines.findIndex((line) => /\bDIVE\s+DD\b/.test(line));
    if (header < 0) continue;
    sheet.dived = true;
    const top = page.lines.slice(0, competition).filter((line) => line !== "");
    const dated = top.findIndex((line) => DATES.test(line));
    const span = DATES.exec(top[dated] ?? "");
    if (dated < 1 || span === null) {
      sheet.problems.push({ line: at, reason: "no meet name" });
      continue;
    }
    if (!sheet.meet(top[0], at)) return;
    if (sheet.dates.length === 0) {
      for (const from of [1, 7]) {
        const [y, m, d, month, day, year] = span.slice(from, from + 6);
        sheet.dates.push(y === undefined ? `${year}-${month}-${day}` : `${y}-${m}-${d}`);
      }
      // The line above the dates is the city, when it is not the meet's own name.
      if (dated > 1) sheet.venue = top[dated - 1].trim();
    }
    const judges = page.lines[header].match(JUDGE_LABEL)?.length ?? 0;
    const table: Table | null = sheet.table(heading, at, judges, divers);
    if (table === null) continue;
    let row: Row | null = null;
    for (let index = header + 1; index < page.lines.length; index++) {
      const line = page.lines[index];
      const no = page.first + index;
      const dive = DIVE.exec(line);
      if (dive === null) {
        // The dives under a row that is not read are not the row above's.
        if (PLACED.test(line)) {
          sheet.problems.push({ line: no, reason: "row not understood" });
          row = null;
        }
        continue;
      }
      const [, rank, name, country, code, dd, rest] = dive;
      const tokens = rest.split(/\s+/);
      const scores = tokens.slice(0, judges);
      let next = judges;
      // Platform reports print the level (`10m`), and an `x` marks two points off each mark.
      if (/^\d{1,2}(?:\.\d)?m$/.test(tokens[next] ?? "")) next++;
      let penalty = 0;
      if (tokens[next] === "x") {
        penalty = 2;
        next++;
      }
      const [points, place, ...after] = tokens.slice(next);
      if (rank !== undefined) {
        row = {
          line: no,
          rank: Number(rank),
          club: country,
          names: name.split(" / "),
          dives: [],
          printed: null,
          refused: null,
        };
        table.rows.push(row);
      }
      if (row === null) {
        sheet.problems.push({ line: no, reason: "dive under no entry" });
        continue;
      }
      // The first dive's line ends with the total difficulty and the entry's total; each later
      // one with the running total in brackets.
      const first = row.dives.length === 0;
      const running = first ? points : /^\((\d{1,4}\.\d{2})\)$/.exec(after[0] ?? "")?.[1];
      if (
        !scores.every((score) => MARK.test(score)) ||
        !AMOUNT.test(points ?? "") ||
        !/^\d{1,3}\.$/.test(place ?? "") ||
        running === undefined ||
        after.length !== (first ? 2 : 1) ||
        (first && !AMOUNT.test(after[1]))
      ) {
        sheet.problems.push({ line: no, reason: "dive line not understood" });
        row.refused = "a dive of the row was not understood";
        continue;
      }
      if (first) row.printed = hundredths(Number(after[1]));
      row.dives.push({
        line: no,
        code,
        dd: Number(dd),
        scores: scores.map(Number),
        penalty,
        points: hundredths(Number(points)),
        running: hundredths(Number(running)),
        cut: false,
        rankAfter: null,
      });
    }
  }
}
