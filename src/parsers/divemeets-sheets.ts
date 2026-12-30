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
  surnameFirstNames,
  type Table,
} from "./dive-sheet.ts";

// Reads DiveMeets "Event Detailed Results" pages, as printed by `pdftotext -layout`:
//
//   2011 Sample Grand Prix          ( 05/05/11 - 05/08/11 )
//                               Event Detailed Results
//   Women 3m Springboard Preliminary
//     1     353.45       Anna SAMPLE (AAA)
//   Dive          DD Level   J1  J2  J3  J4  J5  J6  J7   Avg   Net   Total Current Place
//    1 405B        3.0   3m  7.5 7.5 8.0 8.0 8.0 7.5 7.5  7.7  23.00  69.00   69.00   2
//
// A report that runs over a page break goes on under no heading of its own.

const DETAILED = /Event Detailed Results/;
const SPAN = /\(\s*(\d\d)\/(\d\d)\/(\d\d)\s*-\s*(\d\d)\/(\d\d)\/(\d\d)/;
/** `place total name (NAT)`, two names for a pair; `Score` heads the column beside it. */
const ENTRY =
  /^\s*(\d{1,3})\s+(\d{2,4}\.\d{2,3})\s*(\S.*?\([A-Z]{0,3}\)(?:\s*\/.*?\([A-Z]{0,3}\))?)(?:\s+Score)?$/;
const DIVE = new RegExp(
  String.raw`^\s*(\d{1,2})\s+(${CODE})\s+(\d\.\d)\s+\d{1,2}(?:\.5)? ?[mM]\s+(\d.*)$`,
  "u",
);
const HEADING = /(?<![\p{L}])(?:women|men|girls|boys|mixed)(?![\p{L}])/iu;
/** Lines between a page's title and its rows that are no event heading. */
const PANEL = /^\s*(?:Referee|Assistant|Panel|Judge|Execution|Syn\w*\.)/;

/** Adds the events of a DiveMeets report to `sheet`. */
export function readDiveMeets(pages: readonly Page[], sheet: Sheet): void {
  // Rows of a page with no heading belong to the event of the page before.
  let table: Table | null = null;
  let row: Row | null = null;
  let judges = 0;
  for (const page of pages) {
    const title = page.lines.findIndex((line) => DETAILED.test(line));
    if (title < 0) continue;
    const at = page.first + title;
    const head = page.lines.slice(0, title + 2).join(" ");
    const span = SPAN.exec(head);
    const meet = page.lines
      .slice(0, title)
      .find((line) => line.trim() !== "")
      ?.replace(/\(.*$/, "")
      .trim();
    if (!meet) {
      sheet.problems.push({ line: at, reason: "no meet name" });
      table = null;
      continue;
    }
    if (!sheet.meet(meet, at)) return;
    if (span !== null && sheet.dates.length === 0) {
      sheet.dates.push(`20${span[3]}-${span[1]}-${span[2]}`, `20${span[6]}-${span[4]}-${span[5]}`);
    }
    for (let index = title + 1; index < page.lines.length; index++) {
      const line = page.lines[index];
      const no = page.first + index;
      if (line === "") continue;
      const columns = line.match(JUDGE_LABEL)?.length ?? 0;
      if (/\bDD\s+Level\b/.test(line)) {
        judges = columns;
        if (table !== null) table.judges = judges;
        continue;
      }
      const dive = DIVE.exec(line);
      if (dive !== null) {
        sheet.dived = true;
        const [, number, code, dd, rest] = dive;
        if (row === null) {
          if (table !== null) sheet.problems.push({ line: no, reason: "dive under no entry" });
          continue;
        }
        // Marks, an average where the report prints one, the counted net, points, total, place.
        const tokens = rest.split(/\s+/);
        const scores = tokens.slice(0, judges);
        let next = judges;
        if (/^\d{1,2}\.\d$/.test(tokens[next] ?? "")) next++;
        const [, points, total, place] = tokens.slice(next);
        if (
          Number(number) !== row.dives.length + 1 ||
          !scores.every((score) => MARK.test(score)) ||
          !AMOUNT.test(points ?? "") ||
          !AMOUNT.test(total ?? "")
        ) {
          sheet.problems.push({ line: no, reason: "dive line not understood" });
          row.refused = "a dive of the row was not understood";
          continue;
        }
        row.dives.push({
          line: no,
          code,
          dd: Number(dd),
          scores: scores.map(Number),
          penalty: 0,
          points: hundredths(Number(points)),
          running: hundredths(Number(total)),
          cut: false,
          rankAfter: /^\d{1,3}$/.test(place ?? "") ? Number(place) : null,
        });
        continue;
      }
      const entry = ENTRY.exec(line);
      if (entry !== null) {
        const people = entry[3]
          .split("/")
          .map((part) => /^\s*(.*?)\s*\(([A-Z]{0,3})\)\s*$/.exec(part));
        const nations = new Set(people.map((person) => person?.[2] ?? ""));
        row = {
          line: no,
          rank: Number(entry[1]),
          club: nations.size === 1 ? [...nations][0] : "",
          names: people.map((person) => person?.[1] ?? ""),
          dives: [],
          printed: hundredths(Number(entry[2])),
          refused: people.every((person) => person !== null) ? null : "name not understood",
        };
        table?.rows.push(row);
        continue;
      }
      // The heading of the next event, printed above its referee and judges.
      if (HEADING.test(line) && !PANEL.test(line) && !/\([A-Z]{3}\)/.test(line)) {
        row = null;
        const cell = line.replace(/^\s*\(\s*\d{4}\)/, "").replace(/^\s*\d{4}\s/, "");
        table = sheet.table(
          readHeading([cell.replace(/\s+/g, " ")]),
          no,
          judges,
          surnameFirstNames,
        );
      }
    }
  }
}
