import { hundredths } from "../domain/scoring.ts";
import {
  AMOUNT,
  CELL_GAP,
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

// Reads DiveRecorder detailed results, as printed by `pdftotext -layout`:
//
//   Sample Diving World Series
//   Sampletown, AAA
//   15 April 2011 ~ 16 April 2011
//   Detailed Results
//   Mens 3m Final
//       Dive                               Height DD    J1  J2  J3  J4  J5  J6  J7  Total Points  Score Pen
//   1        SAMPLE, Adam -- AAA
//    205B    Back 2½ Somersaults              3   3.0   8.5 8.0 8.5 8.5 8.5 8.5 8.0  25.5  76.50  76.50
//
// The `Rankings` page ranks each event again; an entry must agree with it. An entry that runs over a
// page break prints its name line again.

const DETAILED = /^\s*Detailed Results?(?![\p{L}])/u;
const RANKINGS = /^\s*Rankings(?![\p{L}])/u;
/** `[rank] name -- country`; a birth year in brackets is never read. */
const NAME_LINE =
  /^\s*(?:(\d{1,3})=?\s+|\s{2,})(\p{L}[^\d]*?)(?:\s+\(\d{4}\))?\s+--\s+(\p{L}[^\d]*?)\s*$/u;
/** `code [description] height DD marks …`; a synchro report prints no description. */
const DIVE = new RegExp(
  String.raw`^\s*(${CODE})\s+(?:\D.*?\s{2,})?(?:1|3|5|7\.5|10)\s+(\d\.\d)\s+(\d.*)$`,
  "u",
);
const HEADING = /(?<![\p{L}])(?:women|womens|men|mens|girls|boys|mixed)(?![\p{L}])/iu;
const DAY =
  /(?<!\d)(\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December) ((?:19|20)\d{2})(?!\d)/g;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The meet's name, venue and days, from the lines above the first title of a page. */
function readMeet(page: Page, title: number, sheet: Sheet): boolean {
  const top = page.lines
    .slice(0, title)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (top.length === 0) return true;
  // A long name runs onto a second line of `CHAMPIONSHIPS` alone.
  const name = top[1] === "CHAMPIONSHIPS" ? `${top[0]} ${top[1]}` : top[0];
  if (!sheet.meet(name, page.first + title)) return false;
  const dated = top.findIndex((line) => new RegExp(DAY.source).test(line));
  for (const [, day, month, year] of top.join(" ").matchAll(DAY)) {
    const number = String(MONTHS.indexOf(month) + 1).padStart(2, "0");
    sheet.dates.push(`${year}-${number}-${day.padStart(2, "0")}`);
  }
  // The place stands above the dates.
  if (dated > 1) sheet.venue ||= top[dated - 1].split(CELL_GAP)[0];
  return true;
}

/** Adds the events of a DiveRecorder report to `sheet`. */
export function readDiveRecorder(pages: readonly Page[], sheet: Sheet): void {
  let mode: "detail" | "ranking" | null = null;
  let table: Table | null = null;
  let row: Row | null = null;
  let ranked: string | null = null;
  let judges = 0;
  for (const page of pages) {
    const title = page.lines.findIndex((line) => DETAILED.test(line) || RANKINGS.test(line));
    if (title >= 0 && !readMeet(page, title, sheet)) return;
    for (let index = Math.max(0, title); index < page.lines.length; index++) {
      const line = page.lines[index];
      const no = page.first + index;
      if (line === "") continue;
      if (DETAILED.test(line)) {
        mode = "detail";
        continue;
      }
      if (RANKINGS.test(line)) {
        mode = "ranking";
        continue;
      }
      if (mode === null) continue;
      const person = NAME_LINE.exec(line);
      if (person === null && HEADING.test(line) && !/\d\.\d{2}/.test(line)) {
        // `Boys A - 1 Metre` and `A Boys 1 m` name the group as `Group A`.
        const cell = line
          .trim()
          .split(CELL_GAP)[0]
          .replace(/^([A-E]) (Boys|Girls)(?![\p{L}])/u, "Group $1 $2")
          .replace(/^(Boys|Girls) ([A-E])(?![\p{L}])/u, "Group $2 $1");
        const heading = readHeading([cell]);
        if (mode === "ranking") {
          ranked = typeof heading === "string" ? null : heading.title;
          continue;
        }
        const next = sheet.table(heading, no, judges, surnameFirstNames);
        // A page repeats its event's heading; the entry before it can go on.
        if (next !== table) row = null;
        table = next;
        continue;
      }
      if (mode === "ranking") {
        if (ranked !== null) sheet.ranking(ranked, { first: no, lines: [line] });
        continue;
      }
      const columns = line.match(JUDGE_LABEL)?.length ?? 0;
      if (columns >= 3) {
        judges = columns;
        if (table !== null) table.judges = judges;
        continue;
      }
      if (person !== null) {
        const [, rank, name, country] = person;
        if (rank === undefined) {
          // The second diver of a pair; one from two countries has no club.
          if (row !== null && row.dives.length === 0) {
            row.names.push(name);
            if (row.club !== country) row.club = "";
          }
          continue;
        }
        const before: Row | undefined = table?.rows[table.rows.length - 1];
        if (before?.rank === Number(rank) && before.names[0] === name) {
          row = before;
          continue;
        }
        row = {
          line: no,
          rank: Number(rank),
          club: country,
          names: [name],
          dives: [],
          printed: null,
          refused: null,
        };
        table?.rows.push(row);
        continue;
      }
      const dive = DIVE.exec(line);
      if (dive === null) {
        // The dives under a row that is not read are not the row above's.
        if (/\s--(?:\s|$)/.test(line)) {
          sheet.problems.push({ line: no, reason: "row not understood" });
          row = null;
        }
        continue;
      }
      sheet.dived = true;
      if (row === null) {
        if (table !== null) sheet.problems.push({ line: no, reason: "dive under no entry" });
        continue;
      }
      // Marks, their counted sum, points and running total; a lone digit after them names a penalty.
      const tokens = dive[3].split(/\s+/);
      if (/^[1-4]$/.test(tokens[tokens.length - 1])) tokens.pop();
      const scores = tokens.slice(0, -3);
      const [, points, running] = tokens.slice(-3);
      if (
        scores.length < 3 ||
        !scores.every((score) => MARK.test(score)) ||
        !AMOUNT.test(points) ||
        !AMOUNT.test(running)
      ) {
        sheet.problems.push({ line: no, reason: "dive line not understood" });
        row.refused = "a dive of the row was not understood";
        continue;
      }
      // The columns a smaller panel leaves empty are not judges.
      if (table !== null) table.judges = scores.length;
      row.dives.push({
        line: no,
        code: dive[1],
        dd: Number(dive[2]),
        scores: scores.map(Number),
        penalty: 0,
        points: hundredths(Number(points)),
        running: hundredths(Number(running)),
        cut: false,
        rankAfter: null,
      });
    }
  }
}
