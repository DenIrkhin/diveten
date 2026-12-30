import type { ParsedBooklet } from "../domain/types.ts";
import { parseIssBooklet } from "./iss-booklet.ts";
import { parseResultList } from "./result-list.ts";
import { parseRoundTotals } from "./round-totals.ts";

// The credit of the meet management software `parseIssBooklet` reads. A file that carries it and
// yields no events (a start list, a rule book) is never read as a hand-made list.
const BOOKLET_CREDIT = /\bISS (?:Meet Management Suite|MMS)\b|\bDV Scoring Manager\b/;

/** Reads the `pdftotext -layout` text of one results file, whichever way it was made. */
export function parseBooklet(text: string): ParsedBooklet {
  const booklet = parseIssBooklet(text);
  if (booklet.events.length > 0 || BOOKLET_CREDIT.test(text)) return booklet;
  // A summary with a column for each round is only read by its own reader, which checks every sum.
  const rounds = parseRoundTotals(text);
  if (rounds !== null) return rounds;
  const list = parseResultList(text);
  // A list whose rows were all left out has no event and still says why.
  return list.events.length > 0 || list.problems.length > 0 ? list : booklet;
}
