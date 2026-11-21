import type { BookletDive, BookletEntry, BookletEvent, ParsedBooklet } from "../domain/types.ts";

/** Stamped on every booklet the CLI parses; a stored file with a lower version can be re-read. */
export const BOOKLET_PARSER_VERSION = "1.11.0";

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** Reads a dotted-triple parser version. Throws on anything else: no version is "old by default". */
export function parseParserVersion(version: string): [number, number, number] {
  const match = VERSION.exec(version);
  if (match === null) throw new Error(`Invalid parser version: ${JSON.stringify(version)}`);
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (!parts.every((part) => Number.isSafeInteger(part))) {
    throw new Error(`Invalid parser version: ${JSON.stringify(version)}`);
  }
  return [parts[0], parts[1], parts[2]];
}

/** Numeric comparison of two dotted-triple versions: negative, zero or positive. */
export function compareParserVersions(a: string, b: string): number {
  const left = parseParserVersion(a);
  const right = parseParserVersion(b);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

type DiveProjection = Omit<BookletDive, "line">;
type EntryProjection = Omit<BookletEntry, "line" | "dives"> & { dives: DiveProjection[] };
type EventProjection = Omit<BookletEvent, "line" | "entries"> & { entries: EntryProjection[] };

// Every projection below lists each printed field by name. `line` and the `problems` list are
// left out on purpose: they describe where the text sat in one file, not what the results are.
// The typed literals fail to compile when a field is added to a domain type and not listed here.
function projectDive(dive: BookletDive): DiveProjection {
  return {
    roundNo: dive.roundNo,
    height: dive.height,
    diverIndexes: [...dive.diverIndexes],
    code: dive.code,
    dd: dive.dd,
    scores: [...dive.scores],
    penalty: dive.penalty,
    points: dive.points,
    runningTotal: dive.runningTotal,
    rankAfter: dive.rankAfter,
    performed: dive.performed,
    check: dive.check,
  };
}

function projectEntry(entry: BookletEntry): EntryProjection {
  return {
    rank: entry.rank,
    status: entry.status,
    divers: [...entry.divers],
    group: entry.group,
    club: entry.club,
    total: entry.total,
    carriedTotal: entry.carriedTotal,
    dives: entry.dives.map(projectDive),
  };
}

function projectEvent(event: BookletEvent): EventProjection {
  return {
    title: event.title,
    sex: event.sex,
    ageGroup: event.ageGroup,
    apparatus: event.apparatus,
    round: event.round,
    judges: event.judges,
    entries: event.entries.map(projectEntry),
  };
}

/**
 * SHA-256 (lowercase hex) of the parsed results: meet fields and every event, entry and dive field
 * in printed order. Source line numbers and parser diagnostics are not part of it, so two files that
 * print the same results hash the same, however they were laid out. Dates read from print stamps
 * hash as null: two exports of the same undated results printed on different days still match.
 */
export async function resultsFingerprint(
  booklet: Pick<ParsedBooklet, "meet" | "events">,
): Promise<string> {
  const { name, venue, datesFromPrintStamps } = booklet.meet;
  const startDate = datesFromPrintStamps === true ? null : booklet.meet.startDate;
  const endDate = datesFromPrintStamps === true ? null : booklet.meet.endDate;
  const projection = {
    meet: { name, venue, startDate, endDate },
    events: booklet.events.map(projectEvent),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(projection));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
