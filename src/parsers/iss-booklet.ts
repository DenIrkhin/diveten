import { splitDiverNames } from "../domain/names.ts";
import { expectedPoints, formatHundredths, hundredths } from "../domain/scoring.ts";
import type {
  Apparatus,
  BookletDive,
  BookletEntry,
  BookletEvent,
  BookletMeet,
  BookletProblem,
  EntryStatus,
  ParsedBooklet,
  Round,
  Sex,
} from "../domain/types.ts";
import { normalizeName } from "../match/names.ts";

// Reads one ISS Meet Management Suite results booklet, as printed by `pdftotext -layout`. Only
// "results by rank" pages are read: individual and synchro pages (column header `Ex. Range Nom`)
// and team pages (`Ex. Rank Total` over `Ex. # Total`). Start lists, dive sheets and competitor
// lists repeat the dives without scores. Every non-blank line of a results page is either
// understood or listed in `problems` with its 1-based line number.

const RESULTS_HEADER = /^\s*Ex\.\s+Range\s+Nom\b/;
// Bilingual booklets print the English column header next to the French one.
const ENGLISH_HEADER = /^\s*Ex\.\s+Rank\s+Name\b/;
// Team pages print `Ex. Rank [Club] Total` over `Ex. # [Club] Total`.
const TEAM_HEADER = /^\s*Ex\.\s+Rank\s+(?:Club\s+)?Total$/;
const TEAM_SECOND_HEADER = /^\s*Ex\.\s+#\s+(?:Club\s+)?Total$/;
const FOOTER =
  /(?:Créé avec le(?:\s+\/\s+Created using the)?|Created using the)\s+ISS Meet Management Suite|Licensed to .*Page:\s*\d+$/;
const REFEREE = /^\s*Referee:/;
const JUDGE_LINE = /^\s*Judge \d+:/;
const JUDGE_NUMBER = /Judge (\d+):/g;
// [height] code DD scores points [penalty] running-total (rank after). pdftotext glues a 10.0 to
// the score before it (`9.510.0`) and sometimes prints a dot before the code (`.201C`).
const DIVE =
  /^\s*(?:(\d+(?:\.\d)?M)\s+)?\.?(\d{3,4}[A-DF])\s+(\d\.\d)\s+((?:\d{1,2}\.\d\s*)+?)\s+(\d{1,3}\.\d{2})(?:\s+(-\d+(?:\.\d+)?))?\s+(\d{1,4}\.\d{2})\s+\((\d+)\)$/;
const SCORE = /\d{1,2}\.\d/g;
// `[EX]` (exhibition) or `[V]` (visitor) before the rank.
const MARKS: Readonly<Record<string, EntryStatus>> = { "[EX]": "exhibition", "[V]": "visitor" };
// [mark]rank. name group [club] total. The group is matched by its shape because one space can
// separate it from the name or the club; the club can be empty or two words (`RIVE SUD`).
const ENTRY =
  /^\s*(\[EX\]|\[V\])?\s*(\d+)\.\s+(\S.*?)\s+((?:[A-F]\d? - Groupe?(?: T2| ES)?|(?:Senior|Junior|Open|Other)(?: T2| ESP)?|\d{1,2}-\d{1,2} (?:ESP|PROV)))(?:\s+(\S.*?))?\s+(\d{1,4}\.\d{2})$/;
const ENTRY_LIKE = /^\s*(?:\[EX\]|\[V\])?\s*\d+\.\s/;
// Team pages: `[mark]rank. TEAM total`, then one line per dive `LAST, First height code DD scores
// points [penalty]` with no running total and no rank. A long name can touch the height with one
// space. A synchro dive prints the partner's name alone on the next line.
const TEAM_ENTRY = /^\s*(\[EX\]|\[V\])?\s*(\d+)\.\s+(\S.*?)\s+(\d{1,4}\.\d{2})$/;
const TEAM_DIVE =
  /^\s*(\S[^,]*,.*?)\s+(\d+(?:\.\d)?M)\s+\.?(\d{3,4}[A-DF])\s+(\d\.\d)\s+((?:\d{1,2}\.\d\s*)+?)\s+(\d{1,3}\.\d{2})(?:\s+(-\d+(?:\.\d+)?))?$/;
const TEAM_PARTNER = /^\s*(\p{L}[^,\d]*,[^\d]*\S)$/u;
const DATE = /^\s*(\d{4}-\d{2}-\d{2})$/;

// A complete bilingual prefix (`Boys-Garçons`, `Garçons-Boys`, `Mens-Hommes`, …) comes before the
// single-language words so that no `-Garçons` is left in the age group. `Open Mixed` comes before
// `Mixed` so that no `Open` is left behind.
const SEX_WORDS: ReadonlyArray<readonly [RegExp, Sex]> = [
  [
    /^(?:(?:Boys|Mens?)\s*-\s*(?:Garçons|Hommes)|(?:Garçons|Hommes)\s*-\s*(?:Boys|Mens?))(?![\p{L}-])/u,
    "M",
  ],
  [
    /^(?:(?:Girls|Womens?)\s*-\s*(?:Filles|Femmes)|(?:Filles|Femmes)\s*-\s*(?:Girls|Womens?))(?![\p{L}-])/u,
    "F",
  ],
  [/^Open Mixed\b/, "X"],
  [/^(?:Filles|Femmes|Girls|Women)\b/, "F"],
  [/^(?:Garçons|Hommes|Boys|Men)\b/, "M"],
  [/^(?:Mixte|Mixed|Gender inclusive)\b/, "X"],
];
const ROUND_WORDS: ReadonlyArray<readonly [RegExp, Round]> = [
  [/\s(?:Finales|Finale|Finals|Final)$/, "final"],
  [/\s(?:Prélims|Prélim|Prelims|Prelim|Préliminaires|Preliminaries)$/, "prelim"],
  [/\s(?:Demi-finales|Demi-finale|Semi-finals|Semifinals|Semi-final)$/, "semi"],
];
const SYNCHRO = /\bSynchro\S*/i;
const BOARD = /\b([13]) ?[Mm]\b/;
const PLATFORM = /\b(?:Plate-?forme|Platform)\b|\b(?:5|7\.5|10) ?M\b/i;
// Event kinds with no board in the title and no round: `Mixed Team Event`, `Boys C Handstand Event`.
const EVENT_KINDS: ReadonlyArray<readonly [RegExp, Apparatus]> = [
  [/\bTeam(?:\s+Event)?\b/i, "team"],
  [/\bHandstand(?:\s+Event)?\b/i, "handstand"],
];
/** Event kinds whose title prints no round. */
const ROUNDLESS: Partial<Record<Apparatus, true>> = { team: true, handstand: true };

export interface EventTitle {
  sex: Sex | null;
  ageGroup: string;
  apparatus: Apparatus | null;
  round: Round | null;
}

/** Splits an event title such as `Filles A - Groupe 1 M Finales` into its fields. */
export function parseEventTitle(title: string): EventTitle {
  let rest = title.trim();
  let sex: Sex | null = null;
  for (const [pattern, value] of SEX_WORDS) {
    if (pattern.test(rest)) {
      sex = value;
      rest = rest.replace(pattern, "");
      break;
    }
  }
  let round: Round | null = null;
  for (const [pattern, value] of ROUND_WORDS) {
    if (pattern.test(rest)) {
      round = value;
      rest = rest.replace(pattern, "");
      break;
    }
  }
  let apparatus: Apparatus | null = null;
  const kind = EVENT_KINDS.find(([pattern]) => pattern.test(rest));
  if (kind !== undefined) {
    rest = rest.replace(kind[0], "");
    apparatus = kind[1];
  }
  const synchro = SYNCHRO.test(rest);
  rest = rest.replace(SYNCHRO, "");
  const board = apparatus === null ? BOARD.exec(rest) : null;
  const platform = apparatus === null && board === null ? PLATFORM.exec(rest) : null;
  if (board !== null) {
    rest = rest.replace(board[0], "");
    if (!synchro) apparatus = board[1] === "1" ? "1m" : "3m";
    else if (board[1] === "3") apparatus = "synchro_3m";
  } else if (platform !== null) {
    rest = rest.replace(platform[0], "");
    apparatus = synchro ? "synchro_10m" : "platform";
  }
  const ageGroup = rest
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*-\s*Groupe?$/, "");
  return { sex, ageGroup, apparatus, round };
}

interface Line {
  no: number;
  text: string;
}

/** pdftotext starts every page after the first with a form feed. */
function splitPages(text: string): Line[][] {
  const pages: Line[][] = [[]];
  for (const [index, raw] of text.split("\n").entries()) {
    let rest = raw;
    while (rest.startsWith("\f")) {
      pages.push([]);
      rest = rest.slice(1);
    }
    pages[pages.length - 1].push({ no: index + 1, text: rest.trimEnd() });
  }
  return pages;
}

/** The cover prints the first and last day on their own lines (`2026-03-27`, `à`, `2026-03-29`). */
function readDates(page: readonly Line[]): Pick<BookletMeet, "startDate" | "endDate"> {
  const dates: string[] = [];
  for (const line of page) {
    const date = DATE.exec(line.text);
    if (date !== null) dates.push(date[1]);
  }
  return { startDate: dates[0] ?? null, endDate: dates[1] ?? dates[0] ?? null };
}

function readEntry(match: RegExpExecArray, line: number): BookletEntry {
  const [, mark, rank, name, group, club, total] = match;
  return {
    line,
    rank: Number(rank),
    status: mark === undefined ? "ranked" : MARKS[mark],
    divers: splitDiverNames(name),
    group,
    club: (club ?? "").replace(/\s+/g, " "),
    total: Number(total),
    carriedTotal: 0,
    dives: [],
  };
}

/** A team: its members are added as its dive lines name them. */
function readTeamEntry(match: RegExpExecArray, line: number): BookletEntry {
  const [, mark, rank, name, total] = match;
  return {
    line,
    rank: Number(rank),
    status: mark === undefined ? "ranked" : MARKS[mark],
    divers: [],
    group: "",
    club: name.replace(/\s+/g, " "),
    total: Number(total),
    carriedTotal: 0,
    dives: [],
  };
}

/** Index of a team member in the entry's divers, added on first sight. */
function memberIndex(entry: BookletEntry, raw: string): number {
  const name = raw.replace(/\s+/g, " ").trim();
  const key = normalizeName(name);
  const at = entry.divers.findIndex((diver) => normalizeName(diver) === key);
  if (at !== -1) return at;
  entry.divers.push(name);
  return entry.divers.length - 1;
}

/** One team dive line: the sum check only; the running total is computed. */
function readTeamDive(
  match: RegExpExecArray,
  line: number,
  entry: BookletEntry,
  problems: BookletProblem[],
): BookletDive {
  const [, name, height, code, dd, scoresText, points, penalty] = match;
  const scores = (scoresText.match(SCORE) ?? []).map(Number);
  const before = entry.dives.at(-1)?.runningTotal ?? 0;
  const dive: BookletDive = {
    line,
    roundNo: entry.dives.length + 1,
    height,
    diverIndexes: [memberIndex(entry, name)],
    code,
    dd: Number(dd),
    scores,
    penalty: penalty === undefined ? 0 : Math.abs(Number(penalty)),
    points: Number(points),
    runningTotal: (hundredths(before) + hundredths(Number(points))) / 100,
    rankAfter: null,
    performed: !(scores.every((score) => score === 0) && hundredths(Number(points)) === 0),
    check: "ok",
  };
  const expected = expectedPoints(scores, dive.dd, dive.penalty);
  let failure: string | null = null;
  if (expected === null) failure = `panel of ${scores.length} judges has no rule`;
  else if (expected !== hundredths(dive.points)) {
    failure = `points: expected ${formatHundredths(expected)}, printed ${points}`;
  }
  if (failure !== null) {
    problems.push({ line, reason: failure });
    dive.check = "failed";
  }
  return dive;
}

function readDive(
  match: RegExpExecArray,
  line: number,
  event: BookletEvent,
  entry: BookletEntry,
  problems: BookletProblem[],
): BookletDive {
  const [, height, code, dd, scoresText, points, penalty, runningTotal, rankAfter] = match;
  const scores = (scoresText.match(SCORE) ?? []).map(Number);
  const dive: BookletDive = {
    line,
    roundNo: entry.dives.length + 1,
    height: height ?? null,
    diverIndexes: [],
    code,
    dd: Number(dd),
    scores,
    penalty: penalty === undefined ? 0 : Math.abs(Number(penalty)),
    points: Number(points),
    runningTotal: Number(runningTotal),
    rankAfter: Number(rankAfter),
    performed: !(scores.every((score) => score === 0) && hundredths(Number(points)) === 0),
    check: "ok",
  };
  const synchro =
    event.apparatus === "synchro_3m" ||
    event.apparatus === "synchro_10m" ||
    entry.divers.length === 2;
  if (synchro) {
    dive.check = "skipped";
    return dive;
  }
  const failures: string[] = [];
  const expected = expectedPoints(scores, dive.dd, dive.penalty);
  if (expected === null) failures.push(`panel of ${scores.length} judges has no rule`);
  else if (expected !== hundredths(dive.points)) {
    failures.push(`points: expected ${formatHundredths(expected)}, printed ${points}`);
  }
  const previous = entry.dives.at(-1);
  if (previous !== undefined) {
    const total = hundredths(previous.runningTotal) + hundredths(dive.points);
    if (total !== hundredths(dive.runningTotal)) {
      failures.push(`running total: expected ${formatHundredths(total)}, printed ${runningTotal}`);
    }
  } else {
    // A junior or senior final can start from the diver's carried prelim points.
    const carried = hundredths(dive.runningTotal) - hundredths(dive.points);
    if (carried > 0 && event.round === "final") entry.carriedTotal = carried / 100;
    else if (carried !== 0) {
      failures.push(`running total: expected ${points}, printed ${runningTotal}`);
    }
  }
  for (const reason of failures) problems.push({ line, reason });
  if (failures.length > 0) dive.check = "failed";
  return dive;
}

/** What an entry prints, line numbers left out: an entry and its reprint give the same string. */
function printedContent(entry: BookletEntry): string {
  const { rank, status, divers, group, club, total, dives } = entry;
  return JSON.stringify([
    rank,
    status,
    divers,
    group,
    club,
    total,
    dives.map(
      ({ height, diverIndexes, code, dd, scores, penalty, points, runningTotal, rankAfter }) => [
        height,
        diverIndexes,
        code,
        dd,
        scores,
        penalty,
        points,
        runningTotal,
        rankAfter,
      ],
    ),
  ]);
}

/**
 * Index of the second column header (`Ex. Rank Name …` next to `Ex. Range Nom`, `Ex. # Total`
 * under `Ex. Rank Total`) printed in the header block, above or below the first with only blank
 * lines between. Only that one line is header.
 */
function adjacentHeader(page: readonly Line[], headerAt: number, pattern: RegExp): number {
  for (const step of [-1, 1]) {
    let at = headerAt + step;
    while (page[at] !== undefined && page[at].text.trim() === "") at += step;
    if (page[at] !== undefined && pattern.test(page[at].text)) return at;
  }
  return -1;
}

/** Reads the `pdftotext -layout` text of one ISS results booklet. */
export function parseIssBooklet(text: string): ParsedBooklet {
  const pages = splitPages(text);
  const meet: BookletMeet = { name: "", venue: "", ...readDates(pages[0]) };
  const events = new Map<string, BookletEvent>();
  const problems: BookletProblem[] = [];
  let previousTitle: string | null = null;
  let entry: BookletEntry | null = null;
  // The last team dive, until the next line: a lone name right under it is the synchro partner.
  let partnerFor: BookletDive | null = null;
  const teamEntries = new Set<BookletEntry>();

  for (const page of pages) {
    const headerAt = page.findIndex(
      (line) => RESULTS_HEADER.test(line.text) || TEAM_HEADER.test(line.text),
    );
    if (headerAt === -1) {
      previousTitle = null;
      entry = null;
      partnerFor = null;
      continue;
    }
    const teamPage = TEAM_HEADER.test(page[headerAt].text);
    const secondAt = adjacentHeader(page, headerAt, teamPage ? TEAM_SECOND_HEADER : ENGLISH_HEADER);
    const top = page
      .slice(0, headerAt)
      .filter((line, at) => at !== secondAt && line.text.trim() !== "");
    if (top.length < 3) {
      problems.push({ line: page[headerAt].no, reason: "unrecognized line" });
      previousTitle = null;
      entry = null;
      partnerFor = null;
      continue;
    }
    const [titleLine, meetLine, venueLine, ...extra] = top;
    for (const line of extra) problems.push({ line: line.no, reason: "unrecognized line" });
    if (meet.name === "") {
      meet.name = meetLine.text.trim();
      meet.venue = venueLine.text.trim();
    }
    const title = titleLine.text.trim();
    let event = events.get(title);
    if (event === undefined) {
      const fields = parseEventTitle(title);
      // The page header decides a team event: a title that says `Team` on an individual results
      // page, or a team page under another title, is reported and read by its header.
      const titleSaysTeam = fields.apparatus === "team";
      const apparatus = teamPage ? "team" : titleSaysTeam ? null : fields.apparatus;
      event = { line: titleLine.no, title, ...fields, apparatus, judges: null, entries: [] };
      if (
        teamPage !== titleSaysTeam ||
        event.sex === null ||
        event.apparatus === null ||
        (event.round === null && ROUNDLESS[event.apparatus] !== true)
      ) {
        problems.push({ line: titleLine.no, reason: "unrecognized event title" });
      }
      events.set(title, event);
    } else if (teamPage !== (event.apparatus === "team")) {
      // A title read before on the other kind of page.
      problems.push({ line: titleLine.no, reason: "unrecognized event title" });
      if (teamPage) event.apparatus = "team";
    }
    if (title !== previousTitle) {
      entry = null;
      partnerFor = null;
    }
    previousTitle = title;

    for (const [at, line] of page.entries()) {
      if (at <= headerAt || at === secondAt) continue;
      if (line.text.trim() === "" || FOOTER.test(line.text) || REFEREE.test(line.text)) continue;
      if (JUDGE_LINE.test(line.text)) {
        for (const judge of line.text.matchAll(JUDGE_NUMBER)) {
          event.judges = Math.max(event.judges ?? 0, Number(judge[1]));
        }
        continue;
      }
      if (teamPage) {
        const teamDive = TEAM_DIVE.exec(line.text);
        if (teamDive !== null) {
          partnerFor = null;
          if (entry === null)
            problems.push({ line: line.no, reason: "dive line without an entry" });
          else {
            partnerFor = readTeamDive(teamDive, line.no, entry, problems);
            entry.dives.push(partnerFor);
          }
          continue;
        }
        const partner = TEAM_PARTNER.exec(line.text);
        if (partner !== null && entry !== null && partnerFor !== null) {
          partnerFor.diverIndexes.push(memberIndex(entry, partner[1]));
          partnerFor = null;
          continue;
        }
        partnerFor = null;
        const teamEntry = TEAM_ENTRY.exec(line.text);
        if (teamEntry !== null) {
          entry = readTeamEntry(teamEntry, line.no);
          teamEntries.add(entry);
          event.entries.push(entry);
          continue;
        }
      } else {
        const dive = DIVE.exec(line.text);
        if (dive !== null) {
          if (entry === null)
            problems.push({ line: line.no, reason: "dive line without an entry" });
          else entry.dives.push(readDive(dive, line.no, event, entry, problems));
          continue;
        }
        const entryMatch = ENTRY.exec(line.text);
        if (entryMatch !== null) {
          entry = readEntry(entryMatch, line.no);
          event.entries.push(entry);
          continue;
        }
      }
      // An entry line we cannot read: its dives must not land on the entry before it.
      if (ENTRY_LIKE.test(line.text)) entry = null;
      problems.push({ line: line.no, reason: "unrecognized line" });
    }
  }
  if (meet.name === "") problems.push({ line: 1, reason: "no results pages" });

  const parsed: BookletEvent[] = [];
  for (const event of events.values()) {
    // Entries without dive lines are the standings printed after each event. A booklet can also
    // print an event's dive-by-dive pages twice: an exact repeat of an earlier entry is read once.
    const printed = new Set<string>();
    event.entries = event.entries.filter((candidate) => {
      if (candidate.dives.length === 0) return false;
      const content = printedContent(candidate);
      if (printed.has(content)) return false;
      printed.add(content);
      return true;
    });
    if (event.entries.length === 0) continue;
    for (const candidate of event.entries) {
      const { line, total, dives } = candidate;
      const last = dives[dives.length - 1];
      if (hundredths(last.runningTotal) !== hundredths(total)) {
        // A team prints no running total: its total is checked against the sum of its dives.
        const what = teamEntries.has(candidate) ? "team total" : "entry total";
        problems.push({
          line,
          reason: `${what}: expected ${last.runningTotal.toFixed(2)}, printed ${total.toFixed(2)}`,
        });
      }
    }
    parsed.push(event);
  }
  problems.sort((a, b) => a.line - b.line);
  return { meet, events: parsed, problems };
}
