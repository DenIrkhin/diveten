import { hundredths } from "../domain/scoring.ts";
import {
  AMOUNT,
  CODE,
  type Dive,
  EVENT_DATE,
  JUDGE_LABEL,
  MARK,
  type Page,
  type Row,
  readHeading,
  readNames,
  type Sheet,
  type Table,
} from "./dive-sheet.ts";

// Reads the detailed results pages of a championship timing book, as printed by `pdftotext -layout`:
//
//   Event 106            Men's 3m Springboard                      Final
//   2 MAY 2015 - 18:55
//                               Detailed Results
//                       Dive              Judge's Score       Dive Dive   Total Overall Points
//   Rank Name      NAT         DD
//                        No.       J1  J2  J3  J4  J5  J6  J7  Points Rank Points Rank Behind
//      1 SAMPLE Adam    AAA  407C  3.4  8.5 8.5 8.5 8.5 8.0 9.0 9.0  86.70  1   86.70   1
//                            207C  3.6  8.0 7.5 8.5 7.5 8.5 8.0 8.5  88.20  4  174.90   2
//
// A book's `Results` page ranks each event again; an entry must agree with it.

const DETAILED = /Detailed Results/i;
/** A title line of an event's ranking: `Results` alone. */
const RESULTS = /^\s*Results\s*$/m;
/** `[rank name NAT] code DD marks … points rank total rank …`; a DD of `3.0` can be printed `3`. */
const DIVE_LINE = new RegExp(
  String.raw`^(.*?)(?<![\p{L}\d.])(${CODE})\s+(\d(?:\.\d)?)\s+(\d.*)$`,
  "u",
);
/** A dive code and its difficulty anywhere: a line that has both and is no dive line is a problem. */
const CODE_AND_DD = new RegExp(String.raw`(?<![\p{L}\d.])${CODE}\s+\d\.\d(?![\d.])`, "u");
const PLACE = /^=?(\d{1,3})$/;
/** A balk, printed in the penalty column. */
const PENALTY = /^-?2(?:\.0)?$/;
const ENTRY_START = /^\s*=?(\d{1,3})\s+(\S.*)$/;
/** The second diver's line under a synchro dive: the name on the first such line, then the code. */
const PARTNER_LINE = new RegExp(String.raw`^\s+(?:(\S.*?)\s+)?(${CODE})$`, "u");
/** A name, a first name or a part of one: letters, with the marks names carry. */
const NAME_TEXT = /^(?:(?:van|von|de|del|da|der|den|di|du|la|le) )*\p{Lu}[\p{L}\p{M}'’. -]*$/u;
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** A line that names a meet, unlike the venue lines some books print at the top of a page. */
const MEET_WORD = /championship|world series|world cup|grand prix|\bgames\b|universiade|trials/i;
/** Words of a header line that is no place: the event's heading, or the meet's name again. */
const NOT_PLACE = /(?<![\p{L}])(?:men|women|boys|girls|mixed|final|preliminary|championnats)/iu;

/** One dive line's amounts after its difficulty, or null. */
function readMarks(
  rest: string,
  judges: number,
): (Omit<Dive, "line" | "code" | "dd"> & { after: string[] }) | null {
  const tokens = rest.split(/\s+/);
  if (tokens.length < judges + 2 || !tokens.slice(0, judges).every((t) => MARK.test(t)))
    return null;
  const scores = tokens.slice(0, judges).map(Number);
  let at = judges;
  let penalty = 0;
  if (PENALTY.test(tokens[at]) && AMOUNT.test(tokens[at + 1] ?? "")) {
    penalty = 2;
    at++;
  }
  let points = tokens[at++];
  // `*54.45`: two points off each mark for a restart, as the page's legend says.
  if (points.startsWith("*")) {
    points = points.slice(1);
    penalty = 2;
  }
  if (!AMOUNT.test(points)) return null;
  // The dive's rank, then the running total and the rank after it.
  if (PLACE.test(tokens[at] ?? "")) at++;
  const running = tokens[at++];
  if (running === undefined || !AMOUNT.test(running)) return null;
  const rank = PLACE.exec(tokens[at] ?? "");
  if (rank !== null) at++;
  const after = tokens.slice(at);
  if (!after.every((t) => AMOUNT.test(t)) || after.length > 2) return null;
  return {
    scores,
    penalty,
    points: hundredths(Number(points)),
    running: hundredths(Number(running)),
    cut: /\.\d$/.test(running),
    rankAfter: rank === null ? null : Number(rank[1]),
    after,
  };
}

/** The dive rows of one detailed results page, added to the event's table. */
function readRows(
  page: Page,
  start: number,
  table: Table,
  countryFirst: boolean,
  totalColumn: boolean,
  sheet: Sheet,
): void {
  const { problems } = sheet;
  const synchro = table.apparatus.startsWith("synchro");
  let row: Row | null = null;
  // Name lines printed between two dive lines of the row.
  let pending: string[] = [];
  for (let index = start; index < page.lines.length; index++) {
    const line = page.lines[index];
    const no = page.first + index;
    if (line === "") continue;
    const dive = DIVE_LINE.exec(line);
    if (dive === null) {
      const partner = synchro ? PARTNER_LINE.exec(line) : null;
      const last: Dive | undefined = row?.dives[row.dives.length - 1];
      if (row !== null && last !== undefined && partner !== null) {
        const [, name, code] = partner;
        if (name !== undefined) {
          if (NAME_TEXT.test(name)) row.names.push(name);
          else row.refused = "text beside a dive not understood";
        }
        if (code !== last.code) last.code = `${last.code}/${code}`;
      } else if (CODE_AND_DD.test(line)) {
        problems.push({ line: no, reason: "dive line not understood" });
        if (row !== null) row.refused = "a dive of the row was not understood";
      } else if (row !== null && /^\s{3}/.test(line) && NAME_TEXT.test(line.trim())) {
        pending.push(line.trim());
      } else {
        row = null;
        pending = [];
      }
      continue;
    }
    const [, before, code, dd, rest] = dive;
    const marks = readMarks(rest, table.judges);
    let prefix = before.trim();
    const entry = ENTRY_START.exec(prefix);
    if (entry !== null) {
      prefix = entry[2].trim();
      const country = countryFirst
        ? /^([A-Z]{3})\s+(\S.*)$/.exec(prefix)
        : /^(\S.*?)\s+([A-Z]{3})$/.exec(prefix);
      row = {
        line: no,
        rank: Number(entry[1]),
        club: country === null ? "" : country[countryFirst ? 1 : 2],
        names: [],
        dives: [],
        printed: null,
        refused: country === null ? "name and country not told apart" : null,
      };
      table.rows.push(row);
      pending = [];
      prefix = country === null ? "" : country[countryFirst ? 2 : 1];
    }
    if (row === null) {
      problems.push({ line: no, reason: "dive under no entry" });
      continue;
    }
    row.names.push(...pending);
    pending = [];
    if (prefix !== "") {
      if (NAME_TEXT.test(prefix)) row.names.push(prefix);
      else row.refused = "text beside a dive not understood";
    }
    if (marks === null) {
      problems.push({ line: no, reason: "dive line not understood" });
      row.refused = "a dive of the row was not understood";
      continue;
    }
    const { after, ...amounts } = marks;
    if (totalColumn && row.dives.length === 0 && after.length > 0) {
      row.printed = hundredths(Number(after[after.length - 1]));
    }
    row.dives.push({
      line: no,
      code,
      dd: Number(dd),
      ...amounts,
    });
  }
}

/** Adds the events of a timing book's detailed results and ranking pages to `sheet`. */
export function readTimingBook(pages: readonly Page[], sheet: Sheet): void {
  for (const page of pages) {
    const title = page.lines.findIndex((line) => DETAILED.test(line));
    if (title < 0) {
      const body = page.lines.join("\n");
      const results = RESULTS.exec(body);
      if (results === null) continue;
      const heading = readHeading(body.slice(0, results.index).split("\n"));
      if (typeof heading !== "string") sheet.ranking(heading.title, page);
      continue;
    }
    const header = page.lines.findIndex(
      (line, at) => at > title && (line.match(JUDGE_LABEL)?.length ?? 0) >= 3,
    );
    if (header < 0 || !page.lines.some((line) => DIVE_LINE.test(line))) continue;
    sheet.dived = true;
    const at = page.first + title;
    const top = page.lines.slice(0, title).filter((line) => line !== "");
    const meet = top.find((line) => MEET_WORD.test(line));
    if (meet === undefined) {
      sheet.problems.push({ line: at, reason: "no meet name" });
      continue;
    }
    if (!sheet.meet(meet, at)) return;
    // The place is printed under the meet's name, before or after its days.
    const under = top.indexOf(meet) + 1;
    sheet.venue ||=
      top
        .slice(under, under + 2)
        .find((line) => !/\d/.test(line) && !NOT_PLACE.test(line))
        ?.trim() ?? "";
    for (const line of top) {
      const date = EVENT_DATE.exec(line);
      if (date === null) continue;
      const month = String(MONTHS.indexOf(date[2]) + 1).padStart(2, "0");
      sheet.dates.push(`${date[3]}-${month}-${date[1].padStart(2, "0")}`);
    }
    const judges = page.lines[header].match(JUDGE_LABEL)?.length ?? 0;
    const table = sheet.table(readHeading(top), at, judges, readNames);
    if (table === null) continue;
    const columns = page.lines.slice(title + 1, header + 1);
    // `Rank Name NAT` or `Rank NAT Name`.
    const titles = columns.find((line) => /\bRank\b.*\b(?:Name|NAT|NOC)\b/.test(line));
    const countryAt = titles?.search(/\b(?:NAT|NOC|Code)\b/) ?? -1;
    const nameAt = titles?.search(/\bName\b/) ?? -1;
    if (countryAt < 0 || nameAt < 0) {
      sheet.problems.push({ line: at, reason: "column titles not understood" });
      continue;
    }
    readRows(
      page,
      header + 1,
      table,
      countryAt < nameAt,
      /Behind\s+(?:Total\s*pts|Points|Total)\b/i.test(columns.join("\n")),
      sheet,
    );
  }
}
