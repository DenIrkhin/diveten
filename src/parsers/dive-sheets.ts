import type { ParsedBooklet } from "../domain/types.ts";
import { assemble, pagesOf, Sheet } from "./dive-sheet.ts";
import { readDiveMeets } from "./divemeets-sheets.ts";
import { readDiveRecorder } from "./diverecorder-sheets.ts";
import { readTimingBook } from "./timing-book.ts";
import { readWinDive } from "./windive-sheets.ts";

/**
 * Reads the `pdftotext -layout` text of dive-by-dive pages: a championship timing book or a
 * DiveMeets, WinDive or DiveRecorder report. Null when the text has no such page with dives.
 */
export function parseDiveSheets(text: string): ParsedBooklet | null {
  const read =
    /Event Detailed Results/.test(text) && /\bDD\s+Level\b/.test(text)
      ? readDiveMeets
      : /WinDiv(?:e|ing) \d{4}/.test(text)
        ? readWinDive
        : /Detailed Result/.test(text) && /\bHeight\s+DD\b/.test(text) && /\s--\s/.test(text)
          ? readDiveRecorder
          : /Detailed Results/i.test(text)
            ? readTimingBook
            : null;
  if (read === null) return null;
  const sheet = new Sheet([]);
  read(pagesOf(text, sheet.problems), sheet);
  return sheet.dived ? assemble(sheet) : null;
}
