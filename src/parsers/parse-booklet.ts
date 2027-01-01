import type { ParsedBooklet } from "../domain/types.ts";
import { parseDiveLive } from "./dive-live.ts";
import { parseDiveSheets } from "./dive-sheets.ts";
import { parseDiveMeetsResults } from "./divemeets-results.ts";
import { parseHighDivingStages } from "./high-diving-stages.ts";
import { parseIssBooklet } from "./iss-booklet.ts";
import { parseRegionalTables } from "./regional-tables.ts";
import { parseResultList } from "./result-list.ts";
import { parseRoundTotals } from "./round-totals.ts";

// The credit of the meet management software `parseIssBooklet` reads. A file that carries it and
// yields no events (a start list, a rule book) is never read as a hand-made list.
const BOOKLET_CREDIT = /\bISS (?:Meet Management Suite|MMS)\b|\bDV Scoring Manager\b/;

/** Reads the `pdftotext -layout` text of one results file, whichever way it was made. */
export function parseBooklet(text: string): ParsedBooklet {
  const booklet = parseIssBooklet(text);
  if (booklet.events.length > 0) return booklet;
  // A high-diving booklet in stages titles no event the booklet reader takes.
  const staged = parseHighDivingStages(text);
  if (staged !== null) return staged;
  if (BOOKLET_CREDIT.test(text)) return booklet;
  // Dive Live prints the dive pages with their own columns, read by its own reader.
  const live = parseDiveLive(text);
  if (live !== null) return live;
  const summary = parseDiveMeetsResults(text);
  if (summary !== null) return summary;
  // A summary with a column for each round is only read by its own reader, which checks every sum.
  const rounds = parseRoundTotals(text);
  if (rounds !== null) return rounds;
  const list = parseResultList(text);
  if (list.events.length > 0) return list;
  // Regional tables with a column or a list per board, read whole or not at all.
  const tables = parseRegionalTables(text);
  if (tables !== null) return tables;
  // Dive-by-dive pages of other software, tried only on a file no reader above takes a result from.
  const sheets = parseDiveSheets(text);
  if (sheets !== null && (sheets.events.length > 0 || list.problems.length === 0)) return sheets;
  // A list whose rows were all left out has no event and still says why.
  return list.problems.length > 0 ? list : booklet;
}
