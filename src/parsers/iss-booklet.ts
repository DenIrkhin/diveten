import { splitDiverNames } from "../domain/names.ts";
import {
  expectedPoints,
  expectedRipPoints,
  expectedSynchroPoints,
  formatHundredths,
  hundredths,
} from "../domain/scoring.ts";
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
// "results by rank" pages are read: individual and synchro pages (column header `Ex. Range Nom`,
// or `Ex. Rank Name` alone in English-only booklets) and team pages (`Ex. Rank Total` over
// `Ex. # Total`). Start lists, dive sheets and competitor lists repeat the dives without scores.
// Every non-blank line of a results page is either understood or listed in `problems` with its
// 1-based line number. These rules skip printed data with one problem each: an individual event
// whose title names no sex is dropped (`event title names no sex`); a page whose meet line names
// another meet is skipped (`page of another meet`; that meet's own booklet reads it); a relay of
// teams printed as entries under the group `Mixed`/`Mixe` is skipped (`team event skipped`); slots
// printed `Nom` or `Name` with a total are skipped (`<n> entries without names skipped`).
// Each title of an own-meet results page that no returned event carries adds
// `event printed, not imported: <title>` on its first title line, besides any problem
// above; a `Combiné` dropped for its girls' and boys' events is not reported (1.10.0).
// A booklet whose first results page prints no meet line, only the venue, takes its meet line
// from the first page that prints that venue under one.
// The venue is left empty when the venue line only repeats the meet name, holds the ISS template
// text (`Competition, Location`) or holds only a date (`13-14 avril 2013`).
// A `Combiné` ranking is read as a mixed event only when no girls' or boys' event of its age group
// and apparatus is printed; otherwise it is dropped with no problem.
// An event printed only as standings (no entry has dive lines, and no line under an entry was left
// unread) keeps its standings rows as entries: rank, divers, club and printed total, with no dives
// (1.9.0).
// A score sheet printed unfilled (every dive not performed, total 0) never replaces a printed
// standings row with a total: the row is the entry. With no sheet of the event filled in and such
// rows printed, no unfilled sheet is read at all.
// An event for which the booklet prints no result (every total 0 and no dive performed: blank
// sheets, or a results page printed before the event) is left out, and reported as printed, not
// imported unless another event carries its title. It is never read as 0.00.
// A results page that repeats a roundless title, whose entries name the same divers as that title's
// earlier pages and print totals above their dives (the prelim carried), starts the event's final:
// that page and the later pages of the title are read as a new event, round `final` (1.12.0).
// Platform events of one sex and age group with a dive printed above 10 m are high diving (1.12.0).
// A line over 512 characters, once leading form feeds and trailing blanks are cut, is skipped with
// one `line too long: <n> characters` problem at its line; its form feeds still break pages. A
// skipped line that starts like a ranked entry heading still ends the entry before it.

const RESULTS_HEADER = /^\s*Ex\.\s+Range\s+Nom\b/;
// Bilingual booklets print the English column header next to the French one; English-only
// booklets print it alone.
const ENGLISH_HEADER = /^\s*Ex\.\s+Rank\s+Name\b/;
// Team pages print `Ex. Rank [Club] Total` over `Ex. # [Club] Total`.
const TEAM_HEADER = /^\s*Ex\.\s+Rank\s+(?:Club\s+)?Total$/;
const TEAM_SECOND_HEADER = /^\s*Ex\.\s+#\s+(?:Club\s+)?Total$/;
// The credit names the software: `ISS Meet Management Suite`, `ISS MMS`, or `DV Scoring Manager`
// (`Created using the DV Scoring Manager software   Printed: 05/12/2014 8:30:34 AM`), which prints
// the same pages.
const FOOTER =
  /(?:Créé avec le(?:\s+\/\s+Created using the)?|Created using the)\s+(?:ISS (?:Meet Management Suite|MMS)|DV Scoring Manager)\b|Licensed to .*Page:\s*\d+$/;
// Older footers print the stamp alone on the line under the credit:
// `Printed/Imprimé: 07/11/2012 8:46:45 AM`.
const PRINT_STAMP = /^\s*(?:Printed\/)?Imprimé:\s+\S+\s+\d{1,2}:\d{2}:\d{2}(?:\s+[AP]M)?$/;
const REFEREE = /^\s*Referee:/;
// An event judged by more than one panel names each panel's rounds: `PANEL A Rounds (1 ,2 ,3)`.
// Older booklets print `PANEL A` alone.
const PANEL = /^\s*PANEL [A-Z](?: Rounds \(|$)/;
const JUDGE_LINE = /^\s*Judge \d+:/;
const JUDGE_NUMBER = /Judge (\d+):/g;
// [height] code DD scores points [penalty] [running-total (rank after)]. Some booklets print the
// points only, with no running total and no rank. pdftotext glues a 10.0 to the score before it
// (`9.510.0`) and sometimes prints a dot or a backtick before the code. The code can start with
// `H` (a handstand dive) or hold a letter `O` typed for a zero. A synchro pair whose divers did
// different dives prints both codes (`401C   201B`). The DD can lose its last digit (`1.`), or be
// blank on a not-performed line, whose first 0.0 is then read as the DD. The position letter can be
// `E` (a high-diving position). Older booklets print a balk as the word after the points
// (`401C   1.3   6.0 5.5 5.0 5.0 5.0   12.35 Balk`).
// A code can be printed without its position letter (`5221`).
const DIVE =
  /^\s*(?:(\d+(?:\.\d)?M)\s+)?[.`]?(H?[\dO]{3,4}[A-F]?(?:\s+[\dO]{3,4}[A-F])?)\s+(\d\.\d?)\s+(\d{1,2}\.\d(?:\s*\d{1,2}\.\d)*?)\s+(\d{1,3}\.\d{2})(?:\s+(-\d+(?:\.\d+)?|Balk))?(?:\s+(\d{1,4}\.\d{2})\s+\((\d+)\))?$/;
// A failed dive whose DD is printed as a lone dot (`5132A .   10.0 … 0.00`). The code can have
// lost a digit (`31B`). Read only when it scored nothing, with DD 0. Captures match `DIVE`'s.
const UNRATED_DIVE =
  /^\s*(?:(\d+(?:\.\d)?M)\s+)?[.`]?([\dO]{2,4}[A-F]?)\s+(\.)\s+(\d{1,2}\.\d(?:\s*\d{1,2}\.\d)*?)\s+(0\.00)(?:\s+(-\d+(?:\.\d+)?|Balk))?(?:\s+(\d{1,4}\.\d{2})\s+\((\d+)\))?$/;
// pdftotext can glue the first score to the DD before it: `105B 2.65.5 …` is DD 2.6, score 5.5.
const GLUED_DD_SCORE = /^(.*[\dO]{3,4}[A-F]?\s+\d\.\d)(\d{1,2}\.\d.*)$/;
// A balk takes 2 points off each counted score; the printed points already have it off.
const BALK_PENALTY = 2;
// pdftotext can glue the DD to the code after it: `1.6401C   5.0 4.5 …` is DD 1.6, code 401C.
const GLUED_DD_CODE = /^(\s*)(\d\.\d)(H?[\dO]{3,4}[A-F])(\s.*)$/;
// A dive code alone on its line: the rest of the dive is wrapped onto the next line.
const LONE_CODE = /^\s*(?:\d+(?:\.\d)?M\s+)?[.`]?H?[\dO]{3,4}[A-F]$/;
// A platform height alone on its line (`10M`), the dive wrapped onto the next line.
const LONE_HEIGHT = /^\s*\d+(?:\.\d)?M$/;
// A dive slot with no dive code: 0.0 scores and 0 or 0.00 points, sometimes behind a DD or the
// clipped words of "Not performed" (`Not`, `. No 10M t F`), with or without a running total.
const NOT_PERFORMED =
  /^\s*(?:(?:\d+(?:\.\d)?M|Not|\.|No|t|F|\d\.\d)\s+){0,16}?(?:0\.0\s+){1,40}(?:0|0\.00)(?:\s+(\d{1,4}\.\d{2})\s+\(\d+\))?$/;
const SCORE = /\d{1,2}\.\d/g;
// `[EX]` (exhibition) or `[V]` (visitor) before the rank.
const MARKS: Readonly<Record<string, EntryStatus>> = { "[EX]": "exhibition", "[V]": "visitor" };
// The four entry patterns below keep every capture index and avoid backtracking blowups: the mark
// sits inside its optional group (`^\s*(?:(mark)\s*)?`), and each lazy name or club capture that
// a whitespace delimiter follows must end on a non-space (`(?<=\S)`), which only drops split
// points the old pattern could never return. ENTRY and ENTRY_LETTER_GROUP also cap a name at 120
// characters and a club at 64; longer ones fall to `unrecognized line`.
// [mark]rank. name group [club] total. The group is matched by its shape because one space can
// separate it from the name or the club; the club can be empty or two words (`RIVE SUD`).
// `Mixed`/`Mixe` is a group too (Manitoba high diving, a Repentigny relay), and `Autre` is the
// French `Other` (`1.   LAST, First   Autre ESP   CLUB   205.40`).
// `High Dive` is the group of the Nations Challenge 2021 high-dive entries
// (`1.   LAST, First   High Dive   CAN   134.60`).
const ENTRY =
  /^\s*(?:(\[EX\]|\[V\])\s*)?(\d+)\.\s+(\S.{0,119}?)(?<=\S)\s+((?:[A-F]\d? - Groupe?(?: T2| ES)?|(?:Senior|Junior|Open|Other|Autre|Mixed?|High Dive)(?: T2| ESP)?|\d{1,2}-\d{1,2} (?:ESP|PROV)))(?:\s+(\S.{0,63}?)(?<=\S))?\s+(\d{1,4}\.\d{2})$/;
// Older booklets print the group as a bare letter: `1. LAST, First   B   CLUB   424.40`. The letter
// stands between gaps of 2+ spaces, so a name's middle initial (`LAST, First A   CLUB`) is not
// taken for it. Some print the sex before the letter and a number in the club column
// (`4.   LAST, First   MB   7   153.65`): the group is kept as printed, the number read as no club.
// Two such letters with no number after them are a club (`1. LAST, First   MA   300.00`), read
// by ENTRY_NO_GROUP below.
const ENTRY_LETTER_GROUP =
  /^\s*(?:(\[EX\]|\[V\])\s*)?(\d+)\.\s+(\S.{0,119}?)(?<=\S)\s{2,}([A-F]|[MF][A-F](?=\s{2,}\d+\s{2,}\d{1,4}\.\d{2}$))(?:\s{2,}(?:\d+|(\S.{0,63}?)(?<=\S)))?\s{2,}(\d{1,4}\.\d{2})$/;
// An entry printed without a group (synchro pairs, Canada Games, an Edmonton final):
// `[mark]rank. LAST, First  CLUB  total`. The name holds `, `; a club written with commas has no
// space after them (`CAMO,ARO`). Name and club split at the first run of 2+ spaces, and a name of
// the full ISS name width touches the club with one space.
const ENTRY_NO_GROUP =
  /^\s*(?:(\[EX\]|\[V\])\s*)?(\d+)\.\s+([^,\s][^,]*, \S.*?)(?<=\S)\s+(\d{1,4}\.\d{2})$/;
// Longest printed line the parser reads, after leading form feeds and trailing blanks are cut.
const MAX_LINE_LENGTH = 512;
const NAME_WIDTH = 28;
// A synchro pair on one line: `1.  LAST, First / LAST, First CAMO   366.48`. The pair's names are
// cut to 40 characters and touch the club with one space, on either side of the cut.
const PAIR_SEPARATOR = " / ";
const PAIR_WIDTH = 40;
const ENTRY_LIKE = /^\s*(?:(?:\[EX\]|\[V\])\s*)?\d+\.\s/;
// A diver as printed: a last name, a comma, a first name. Checked only in events under the group
// `Mixed`/`Mixe`, where a relay's team names (`4 SANS 2,`) fail it; other events print some divers
// without a first name (`LAST` or `LAST,`), and those are read as printed.
const PERSON_NAME = /^\p{L}[^,]*,\s*\p{L}/u;
const MIXED_GROUP = /^Mixed?$/;
// The second diver of a synchro pair, alone on the line after the entry: `LAST, First [club]`.
const SYNCHRO_PARTNER = /^\s*(\p{L}[^,\d]*,.*?)(?:\s{2,}(\S.*?))?$/u;
// An empty synchro slot: `19. Name  Club  0.00`, then a `Name` line and not-performed lines.
const PLACEHOLDER_ENTRY = /^\s*\d+\.\s+Name\s+Club\s+0\.00$/;
const PLACEHOLDER_NAME = /^\s*(?:Name|Nom)$/;
// A slot printed with no diver but a total: `1. Nom   226.20` or `1. Name   157.80`, then a
// `Nom`/`Name` line and dive lines with no code.
const PLACEHOLDER_SCORED =
  /^\s*(?:(?:\[EX\]|\[V\])\s*)?\d+\.\s+(?:Name|Nom)(?:\s+Club)?\s+\d{1,4}\.\d{2}$/;
const CODELESS_DIVE =
  /^\s*(?:\d+(?:\.\d)?M\s+)?\d{1,2}\.\d(?:\s*\d{1,2}\.\d)*\s+\d{1,3}\.\d{2}(?:\s+\d{1,4}\.\d{2}\s+\(\d+\))?$/;
// Team pages: `[mark]rank. TEAM total`, then one line per dive `LAST, First height code DD scores
// points [penalty]` with no running total and no rank. A long name can touch the height with one
// space. A synchro dive prints the partner's name alone on the next line.
const TEAM_ENTRY = /^\s*(?:(\[EX\]|\[V\])\s*)?(\d+)\.\s+(\S.*?)(?<=\S)\s+(\d{1,4}\.\d{2})$/;
const TEAM_DIVE =
  /^\s*(\S[^,]*,.*?)(?<=\S)\s+(\d+(?:\.\d)?M)\s+\.?(\d{3,4}[A-DF])\s+(\d\.\d)\s+(\d{1,2}\.\d(?:\s*\d{1,2}\.\d)*?)\s+(\d{1,3}\.\d{2})(?:\s+(-\d+(?:\.\d+)?))?$/;
const TEAM_PARTNER = /^\s*(\p{L}[^,\d]*,[^\d]*\S)$/u;
const DATE = /^\s*(\d{4}-\d{2}-\d{2})$/;
// A timetable row: `1-1     2025-05-23      10:00    F     Open    1 M    Prelims`.
const TIMETABLE_ROW = /^\s*\d+-\d+\s+(\d{4}-\d{2}-\d{2})\s+\d{1,2}:\d{2}\s/;
// The footer's print stamp: `Imprimé: 28/11/2025 6:54:36 PM`, `Printed/Imprimé: 2025-02-09 …`.
const PRINTED = /Imprimé:\s+(?:(\d{2})\/(\d{2})\/(\d{4})|(\d{4}-\d{2}-\d{2}))\s/;

// `Combiné` ranks the girls and boys of one age group and apparatus together (Plongeon Québec,
// 2016-2019): read as mixed, then kept only when the booklet prints no per-sex event of them.
const COMBINED_TITLE = /^Combiné(?!\p{L})/u;
// A complete bilingual prefix (`Boys-Garçons`, `Garçons-Boys`, `Mens-Hommes`, `Men`s-Hommes`, …)
// comes before the single-language words so that no `-Garçons` is left in the age group.
// `Open Mixed` comes before `Mixed` so that no `Open` is left behind.
const SEX_WORDS: ReadonlyArray<readonly [RegExp, Sex]> = [
  [
    /^(?:(?:Boys|Mens?|Men[`'’]s)\s*-\s*(?:Garçons|Hommes)|(?:Garçons|Hommes)\s*-\s*(?:Boys|Mens?))(?![\p{L}-])/u,
    "M",
  ],
  [
    /^(?:(?:Girls|Womens?|Women[`'’]s)\s*-\s*(?:Filles|Femmes)|(?:Filles|Femmes)\s*-\s*(?:Girls|Womens?))(?![\p{L}-])/u,
    "F",
  ],
  [/^Open Mixed\b/, "X"],
  [/^(?:Filles|Femmes|Girls|Womens?)\b/, "F"],
  [/^(?:Garçons|Hommes|Boys|Mens?)\b/, "M"],
  [COMBINED_TITLE, "X"],
  [/^(?:Mixte|Mixed|Gender inclusive)\b/, "X"],
];
const OPEN_TITLE = /^Open\s+/;
const NAMED_SEX =
  /\b(?:Filles|Femmes|Girls|Womens?|Women[`'’]s|Garçons|Hommes|Boys|Mens?|Men[`'’]s|Mixte|Mixed|Gender inclusive|Other)\b/u;
// The round word ends the title, sometimes after ` - ` (`Rip Contest - Final`). The Canada Games
// team event prints its stages as `Rd 1-3`, `Rd 4` and `Rd 5`. Trials print their semifinals as
// `Semis`, or split them into `Semi-A` and `Semi-B`.
const ROUND_WORDS: ReadonlyArray<readonly [RegExp, Round]> = [
  [/\s(?:-\s+)?(?:Finales|Finale|Finals|Final|Rd 5)$/, "final"],
  [
    /\s(?:-\s+)?(?:Prélims|Prélim|Prelims|Prelim|Préliminaires|Preliminaries|Preliminary|Rd 1-3)$/,
    "prelim",
  ],
  [
    /\s(?:-\s+)?(?:Demi-finales|Demi-finale|Semi-finals|Semifinals|Semi-final|Semis|Semi-[A-Z]|Rd 4)$/,
    "semi",
  ],
  [/\s(?:-\s+)?(?:Repêchage|Repechage)$/, "repechage"],
];
// Canada Games 2025 prints the apparatus in both languages (`1m springboard - 1m tremplin`,
// `Platform - Plateforme`) and the team event's French name after the English one.
const BILINGUAL_COPIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b([13])m springboard - \1m tremplin(?: artistique)?(?!\p{L})/iu, "$1 M"],
  [/\bPlatform - Plate-?forme(?!\p{L})/iu, "Platform"],
  [/(?<!\s)\s+-\s+Epreuve par equipe mixte(?!\p{L})/iu, ""],
];
const SYNCHRO = /\bSynchro\S*/i;
const BOARD = /\b([13]) ?[Mm]\b/;
const PLATFORM = /\b(?:Plate-?forme|Platform(?:\(e\))?)(?!\p{L})|\b(?:5|7\.5|10) ?M\b/iu;
// Event kinds with no board in the title: `Mixed Team Event`, `Boys C Handstand Event`,
// `Girls-Filles High Diving Haut Vol`, `Womens High Dive Platform Prelims`,
// `Rip Contest - Final`. Platform events with a dive above 10 m become high diving once the pages
// are read (1.12.0).
const EVENT_KINDS: ReadonlyArray<readonly [RegExp, Apparatus]> = [
  [/\bTeam(?:\s+Event)?\b/i, "team"],
  [/\bHandstand(?:\s+Event)?\b/i, "handstand"],
  [/\bHigh Div(?:ing(?:\s+Haut Vol)?|e(?:\s+Platform)?)\b/i, "high_diving"],
  [/\bRip Contest\b/i, "rip"],
];
/** Event kinds whose title prints no round. */
const ROUNDLESS: Partial<Record<Apparatus, true>> = {
  team: true,
  handstand: true,
  high_diving: true,
};
// Age groups whose events print no round (`Garçons A - Groupe Espoir Plate-forme`, `Women`s-Femmes
// Artistic 3m …`, `Femmes Senior Espoir Plate-forme`, `Womens-Femmes Mixed 10 M Synchro`), some
// split into tiers (`Mens-Hommes B - Group Tier II Platform`, high diving when its dives are above
// 10 m). Anything else left over in a
// roundless title is a word the parser does not know.
const ROUNDLESS_GROUP =
  /^(?:(?:[A-F]\d?|Open|Senior(?: Espoir)?|Junior|Artistic|Mixed)(?: - Groupe?(?: Espoir)?)?(?: Tier II?)?)?$/;

export interface EventTitle {
  sex: Sex | null;
  ageGroup: string;
  apparatus: Apparatus | null;
  round: Round | null;
}

/** Splits an event title such as `Filles A - Groupe 1 M Finales` into its fields. */
export function parseEventTitle(title: string): EventTitle {
  let rest = title.trim();
  for (const [pattern, replacement] of BILINGUAL_COPIES) rest = rest.replace(pattern, replacement);
  let sex: Sex | null = null;
  for (const [pattern, value] of SEX_WORDS) {
    if (pattern.test(rest)) {
      sex = value;
      rest = rest.replace(pattern, "");
      break;
    }
  }
  // A title that starts with `Open` and names no sex is open to both sexes (`Open Senior
  // Plate-forme Finales`, `Open Open 3 M Synchro Finals`). `Open Other` stays unread: the
  // Westerns 2026 novelty pairs, whose "divers" are not people.
  if (sex === null && OPEN_TITLE.test(rest) && !NAMED_SEX.test(rest)) {
    sex = "X";
    rest = rest.replace(OPEN_TITLE, "");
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
    // The rip contest mixes girls and boys and its title names neither.
    if (apparatus === "rip" && sex === null) sex = "X";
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
function splitPages(lines: readonly string[]): Line[][] {
  const pages: Line[][] = [[]];
  for (const [index, raw] of lines.entries()) {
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

/** First and last of some `YYYY-MM-DD` dates; both null when there are none. */
function dateSpan(dates: readonly string[]): Pick<BookletMeet, "startDate" | "endDate"> {
  const sorted = [...dates].sort();
  return { startDate: sorted[0] ?? null, endDate: sorted.at(-1) ?? null };
}

/** Days of the timetable rows, in `YYYY-MM-DD`. */
function timetableDates(pages: readonly (readonly Line[])[]): string[] {
  const dates: string[] = [];
  for (const page of pages) {
    for (const line of page) {
      const row = TIMETABLE_ROW.exec(line.text);
      if (row !== null) dates.push(row[1]);
    }
  }
  return dates;
}

/** The print stamp of a page, in `YYYY-MM-DD`, or null. */
function printDate(page: readonly Line[]): string | null {
  for (const line of page) {
    const stamp = PRINTED.exec(line.text);
    if (stamp !== null) return stamp[4] ?? `${stamp[3]}-${stamp[2]}-${stamp[1]}`;
  }
  return null;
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

/**
 * An entry printed without a group. Null when name and club cannot be told apart: what follows
 * the first 2+ space gap holds another gap (an unknown group, then a club), or a single space
 * sits elsewhere than after a full-width name or pair.
 */
function readEntryNoGroup(match: RegExpExecArray, line: number): BookletEntry | null {
  const [, mark, rank, middle, total] = match;
  const gap = /\s{2,}/.exec(middle);
  let name: string;
  let club: string;
  if (gap !== null) {
    name = middle.slice(0, gap.index);
    club = middle.slice(gap.index + gap[0].length);
    if (/\s{2,}/.test(club)) return null;
  } else if (
    middle.includes(PAIR_SEPARATOR) &&
    (middle[PAIR_WIDTH] === " " || middle[PAIR_WIDTH - 1] === " ")
  ) {
    name = middle.slice(0, PAIR_WIDTH);
    club = middle.slice(PAIR_WIDTH).trim();
  } else if (middle[NAME_WIDTH] === " ") {
    name = middle.slice(0, NAME_WIDTH);
    club = middle.slice(NAME_WIDTH + 1);
  } else return null;
  if (!name.includes(", ")) return null;
  // A pair's divers, an empty slot (`LAST, First / Nom`) left out.
  const divers = name.includes(PAIR_SEPARATOR)
    ? name
        .split(PAIR_SEPARATOR)
        .map((diver) => diver.trim())
        .filter((diver) => !PLACEHOLDER_NAME.test(diver))
    : splitDiverNames(name);
  return {
    line,
    rank: Number(rank),
    status: mark === undefined ? "ranked" : MARKS[mark],
    divers,
    group: "",
    club,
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
function memberIndex(
  entry: BookletEntry,
  raw: string,
  memberMaps: Map<BookletEntry, Map<string, number>>,
): number {
  const name = raw.replace(/\s+/g, " ").trim();
  const key = normalizeName(name);
  let byKey = memberMaps.get(entry);
  if (byKey === undefined) {
    const seeded = new Map<string, number>();
    for (const [at, diver] of entry.divers.entries()) {
      const seedKey = normalizeName(diver);
      if (!seeded.has(seedKey)) seeded.set(seedKey, at);
    }
    byKey = seeded;
    memberMaps.set(entry, byKey);
  }
  const at = byKey.get(key);
  if (at !== undefined) return at;
  entry.divers.push(name);
  byKey.set(key, entry.divers.length - 1);
  return entry.divers.length - 1;
}

/** One team dive line: the sum check only; the running total is computed. */
function readTeamDive(
  match: RegExpExecArray,
  line: number,
  entry: BookletEntry,
  problems: BookletProblem[],
  memberMaps: Map<BookletEntry, Map<string, number>>,
): BookletDive {
  const [, name, height, code, dd, scoresText, points, penalty] = match;
  const scores = (scoresText.match(SCORE) ?? []).map(Number);
  const before = entry.dives.at(-1)?.runningTotal ?? 0;
  const dive: BookletDive = {
    line,
    roundNo: entry.dives.length + 1,
    height,
    diverIndexes: [memberIndex(entry, name, memberMaps)],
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

const isSynchroEvent = (event: BookletEvent): boolean =>
  event.apparatus === "synchro_3m" || event.apparatus === "synchro_10m";

interface SynchroMiss {
  dive: BookletDive;
  problem: BookletProblem;
  alone: boolean;
}

function readDive(
  match: RegExpExecArray,
  line: number,
  event: BookletEvent,
  entry: BookletEntry,
  problems: BookletProblem[],
  synchroMisses: Map<BookletEvent, SynchroMiss[]>,
): BookletDive {
  const [, height, code, dd, scoresText, points, penalty, runningTotal, rankAfter] = match;
  const scores = (scoresText.match(SCORE) ?? []).map(Number);
  // A lone dot for the DD (`UNRATED_DIVE`): the dive scored nothing and has no DD to check.
  const unrated = dd === ".";
  // A blank DD: the first 0.0 score was read as the DD.
  if (Number(dd) === 0) scores.unshift(0);
  const previous = entry.dives.at(-1);
  // A points-only line prints no running total: it is the sum of the points so far.
  const printedTotal = runningTotal !== undefined;
  const dive: BookletDive = {
    line,
    roundNo: entry.dives.length + 1,
    height: height ?? null,
    diverIndexes: [],
    code: code.replaceAll("O", "0").replace(/\s+/, "/"),
    dd: unrated ? 0 : Number(dd),
    scores,
    penalty:
      penalty === undefined ? 0 : penalty === "Balk" ? BALK_PENALTY : Math.abs(Number(penalty)),
    points: Number(points),
    runningTotal: printedTotal
      ? Number(runningTotal)
      : (hundredths(previous?.runningTotal ?? 0) + hundredths(Number(points))) / 100,
    rankAfter: printedTotal ? Number(rankAfter) : null,
    performed: !(scores.every((score) => score === 0) && hundredths(Number(points)) === 0),
    check: unrated ? "skipped" : "ok",
  };
  const synchro = isSynchroEvent(event) || entry.divers.length === 2;
  const failures: string[] = [];
  let synchroReason: string | null = null;
  let synchroProblem: BookletProblem | null = null;
  const expected = unrated
    ? 0
    : synchro
      ? expectedSynchroPoints(scores, dive.dd, dive.penalty)
      : event.apparatus === "rip"
        ? expectedRipPoints(scores, dive.dd, dive.penalty)
        : expectedPoints(scores, dive.dd, dive.penalty);
  if (expected === null) {
    // A synchro panel of another size than 7 or 9 judges has no rule yet.
    if (synchro) dive.check = "skipped";
    else failures.push(`panel of ${scores.length} judges has no rule`);
  } else if (expected !== hundredths(dive.points)) {
    synchroReason = `points: expected ${formatHundredths(expected)}, printed ${points}`;
    failures.push(synchroReason);
    if (!isSynchroEvent(event)) synchroReason = null;
  }
  // A computed running total (points-only line) is checked by the entry total at the end.
  if (printedTotal && previous !== undefined) {
    const total = hundredths(previous.runningTotal) + hundredths(dive.points);
    if (total !== hundredths(dive.runningTotal)) {
      failures.push(`running total: expected ${formatHundredths(total)}, printed ${runningTotal}`);
    }
  } else if (printedTotal) {
    // A junior or senior final can start from the diver's carried prelim points.
    const carried = hundredths(dive.runningTotal) - hundredths(dive.points);
    if (carried > 0 && event.round === "final") entry.carriedTotal = carried / 100;
    else if (carried !== 0) {
      failures.push(`running total: expected ${points}, printed ${runningTotal}`);
    }
  }
  for (const reason of failures) {
    const problem = { line, reason };
    problems.push(problem);
    if (reason === synchroReason) synchroProblem = problem;
  }
  if (synchroProblem !== null) {
    const misses = synchroMisses.get(event) ?? [];
    misses.push({ dive, problem: synchroProblem, alone: failures.length === 1 });
    synchroMisses.set(event, misses);
  }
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

/** The divers of an entry, names normalized: the same divers give the same key. */
function diversKey(entry: BookletEntry): string {
  return entry.divers.map(normalizeName).join("|");
}

/** The earlier entries of one event that `startsFinal` has already counted (the first `counted`). */
interface FinalCache {
  counted: number;
  performedDivers: Set<string>;
  prints: Set<string>;
}

/**
 * Whether a results page that repeats a roundless title starts that event's final (1.12.0).
 * `firstNew` is the index of the page's first entry, `firstDive` the line of the page's first dive
 * line (null: none). The page's entries with a performed dive must name the same divers as an
 * earlier-page entry with one, none may reprint an earlier entry exactly, each must print a total
 * above the sum of its dives' points (the prelim carried), and no dive line may come before the
 * page's first entry (a page that continues an entry from the page before).
 */
function startsFinal(
  entries: readonly BookletEntry[],
  firstNew: number,
  firstDive: number | null,
  cache: FinalCache,
): boolean {
  const added = entries.slice(firstNew);
  if (added.length === 0) return false;
  if (firstDive !== null && firstDive < added[0].line) return false;
  const performed = (entry: BookletEntry): boolean => entry.dives.some((dive) => dive.performed);
  const scored = added.filter(performed);
  if (scored.length === 0) return false;
  // Earlier entries are settled by now: a page that continues the entry before it returned above.
  for (let at = cache.counted; at < firstNew; at++) {
    const earlier = entries[at];
    if (performed(earlier)) cache.performedDivers.add(diversKey(earlier));
    cache.prints.add(printedContent(earlier));
  }
  cache.counted = firstNew;
  return scored.every(
    (entry) =>
      cache.performedDivers.has(diversKey(entry)) &&
      !cache.prints.has(printedContent(entry)) &&
      hundredths(entry.total) > entry.dives.reduce((sum, dive) => sum + hundredths(dive.points), 0),
  );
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

// The ISS template's venue text, printed when the meet's venue was never filled in;
// `Compétition, Lieu` is read the same way for a French template.
const VENUE_TEMPLATE = /^comp[ée]tition\s*,\s*(?:location|lieu)$/i;
// Month names, linking words and French ordinals (`1er`) of a printed date: `13-14 avril 2013`,
// `30 décembre et 1er décembre`.
const DATE_WORDS =
  /(?<!\p{L})(?:janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre|january|february|march|april|may|june|july|august|september|october|november|december|au|à|to|du|de|the|et|and|\d+er)(?!\p{L})/gu;

/**
 * The venue a page top's venue line names, or "" when the line is not a venue: it only repeats
 * the meet name (spaces collapsed, case ignored), holds the ISS template text, or holds only a
 * date or a date range.
 */
function venueOf(line: string, meetName: string): string {
  const text = line.trim().replace(/\s+/g, " ");
  if (text.toLowerCase() === meetName.trim().replace(/\s+/g, " ").toLowerCase()) return "";
  if (VENUE_TEMPLATE.test(text)) return "";
  const rest = text
    .toLowerCase()
    .replace(DATE_WORDS, " ")
    .replace(/[\d\s,./–-]+/g, "");
  if (/\d/.test(text) && rest === "") return "";
  return line;
}

/** Words of a meet line, lower case, years left out. */
function meetWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .split(/[^\p{L}\d]+/u);
  return new Set(words.filter((word) => word !== ""));
}

/**
 * Two meet lines name the same meet when the words of one hold the words of the other
 * (`2025 Alberta Winter Provincial` and `Alberta Winter Provincial, Calgary AB`). A booklet can
 * bind in pages of another meet, which are read in that meet's own booklet.
 */
function sameMeet(a: string, b: string): boolean {
  const left = meetWords(a);
  const right = meetWords(b);
  const [small, big] = left.size <= right.size ? [left, right] : [right, left];
  return [...small].every((word) => big.has(word));
}

/** Reads the `pdftotext -layout` text of one ISS results booklet. */
export function parseIssBooklet(text: string): ParsedBooklet {
  const lines = text.split("\n");
  // Lines over MAX_LINE_LENGTH are never matched: each is replaced by its form feeds alone. A
  // skipped line whose first MAX_LINE_LENGTH characters look like an entry heading is remembered
  // by printed line number, so it still ends the entry before it.
  const problems: BookletProblem[] = [];
  let skippedEntries: Set<number> | null = null;
  for (const [index, raw] of lines.entries()) {
    if (raw.length <= MAX_LINE_LENGTH) continue;
    let feeds = 0;
    while (raw.startsWith("\f", feeds)) feeds++;
    const length = raw.slice(feeds).trimEnd().length;
    if (length <= MAX_LINE_LENGTH) continue;
    problems.push({ line: index + 1, reason: `line too long: ${length} characters` });
    if (ENTRY_LIKE.test(raw.slice(feeds).trimStart().slice(0, MAX_LINE_LENGTH))) {
      skippedEntries ??= new Set<number>();
      skippedEntries.add(index + 1);
    }
    lines[index] = raw.slice(0, feeds);
  }
  const pages = splitPages(lines);
  const meet: BookletMeet = { name: "", venue: "", ...readDates(pages[0]) };
  // Events in order of their first printed line, keyed by title; a final that a repeated roundless
  // title starts (1.12.0) is keyed `${title}\n1`, which no one-line title can equal.
  const events = new Map<string, BookletEvent>();
  // Per title: the event its later pages go to (the first event, or the final the title started).
  const current = new Map<string, BookletEvent>();
  let previousTitle: string | null = null;
  let entry: BookletEntry | null = null;
  // The last team dive, until the next line: a lone name right under it is the synchro partner.
  let partnerFor: BookletDive | null = null;
  // After an empty synchro slot (`Name  Club  0.00`): its `Name` and not-performed lines.
  let emptySlot = false;
  // Per event: the distinct printed lines of slots with no diver name (`1. Nom   226.20`).
  const placeholderSlots = new Map<BookletEvent, Set<string>>();
  // Per team entry: normalized member name -> index in its divers.
  const memberMaps = new Map<BookletEntry, Map<string, number>>();
  // Per event: the earlier entries startsFinal has already counted.
  const finalCaches = new Map<BookletEvent, FinalCache>();
  // Per event: the dive lines that failed the synchro rule, for the individual-rule switch.
  const synchroMisses = new Map<BookletEvent, SynchroMiss[]>();
  const teamEntries = new Set<BookletEntry>();
  // Entries under which a line was left unread: such an entry is never taken for a standings row.
  const unreadUnder = new Set<BookletEntry>();
  // Entries with a dive slot that names no dive under them: a sheet, though it may hold no dive.
  const slotUnder = new Set<BookletEntry>();
  const unread = (no: number): void => {
    problems.push({ line: no, reason: "unrecognized line" });
    if (entry !== null) unreadUnder.add(entry);
  };
  // Individual events whose title names no sex: novelty events whose "divers" are not people.
  const droppedTitles = new Set<string>();
  // The title line of the first own-meet results page of each title: a title no returned event
  // carries is reported as printed, not imported.
  const printedTitles = new Map<string, number>();
  // Print stamps of the results pages, for a booklet that prints no meet dates.
  const printDates: string[] = [];
  // The booklet's venue line as printed, before `venueOf`: the first results page's, or the one a
  // later page's meet line took over (the swap below). It decides the swap and venue-only pages.
  let printedVenue = "";

  // Reads the lines under a results page's header into `event`. Returns the line number of the
  // page's first dive line (a dive or a not-performed slot), or null when it prints none.
  const readPageLines = (
    page: readonly Line[],
    headerAt: number,
    secondAt: number,
    teamPage: boolean,
    event: BookletEvent,
  ): number | null => {
    let firstDive: number | null = null;
    // A dive code alone on its line, until the next line completes it.
    let wrapped: Line | null = null;
    for (const [at, printed] of page.entries()) {
      if (at <= headerAt || at === secondAt) continue;
      if (skippedEntries?.has(printed.no)) {
        // The skipped heading ends the entry before it; it is not an unread line under that entry.
        if (wrapped !== null) {
          unread(wrapped.no);
          wrapped = null;
        }
        entry = null;
        partnerFor = null;
        emptySlot = false;
        continue;
      }
      let line = printed;
      if (line.text.trim() === "" || FOOTER.test(line.text) || REFEREE.test(line.text)) continue;
      if (PRINT_STAMP.test(line.text) || PANEL.test(line.text)) continue;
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
            partnerFor = readTeamDive(teamDive, line.no, entry, problems, memberMaps);
            entry.dives.push(partnerFor);
          }
          continue;
        }
        const partner = TEAM_PARTNER.exec(line.text);
        if (partner !== null && entry !== null && partnerFor !== null) {
          partnerFor.diverIndexes.push(memberIndex(entry, partner[1], memberMaps));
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
        if (wrapped !== null) {
          const joined = { no: wrapped.no, text: `${wrapped.text} ${line.text.trim()}` };
          if (DIVE.test(joined.text)) line = joined;
          else unread(wrapped.no);
          wrapped = null;
        }
        if (LONE_CODE.test(line.text) || LONE_HEIGHT.test(line.text)) {
          wrapped = line;
          continue;
        }
        if (
          emptySlot &&
          (PLACEHOLDER_NAME.test(line.text) ||
            NOT_PERFORMED.test(line.text) ||
            CODELESS_DIVE.test(line.text))
        ) {
          continue;
        }
        emptySlot = false;
        const glued = GLUED_DD_CODE.exec(line.text);
        const gluedScore = GLUED_DD_SCORE.exec(line.text);
        const dive =
          DIVE.exec(line.text) ??
          (glued === null ? null : DIVE.exec(`${glued[1]}${glued[3]} ${glued[2]}${glued[4]}`)) ??
          (gluedScore === null ? null : DIVE.exec(`${gluedScore[1]} ${gluedScore[2]}`)) ??
          UNRATED_DIVE.exec(line.text);
        if (dive !== null) {
          firstDive ??= line.no;
          if (entry === null)
            problems.push({ line: line.no, reason: "dive line without an entry" });
          // Two codes are one per diver of a synchro pair.
          else if (/\s/.test(dive[2]) && !isSynchroEvent(event)) {
            unread(line.no);
          } else {
            entry.dives.push(readDive(dive, line.no, event, entry, problems, synchroMisses));
          }
          continue;
        }
        // A slot with no dive code adds no dive; a printed running total must not move.
        const notPerformed = NOT_PERFORMED.exec(line.text);
        if (notPerformed !== null) {
          firstDive ??= line.no;
          if (entry !== null) slotUnder.add(entry);
          const before = entry?.dives.at(-1)?.runningTotal ?? 0;
          if (entry === null)
            problems.push({ line: line.no, reason: "dive line without an entry" });
          else if (
            notPerformed[1] !== undefined &&
            hundredths(Number(notPerformed[1])) !== hundredths(before)
          ) {
            problems.push({
              line: line.no,
              reason: `running total: expected ${before.toFixed(2)}, printed ${notPerformed[1]}`,
            });
          }
          continue;
        }
        if (PLACEHOLDER_ENTRY.test(line.text)) {
          entry = null;
          emptySlot = true;
          continue;
        }
        if (PLACEHOLDER_SCORED.test(line.text)) {
          entry = null;
          emptySlot = true;
          const slots = placeholderSlots.get(event) ?? new Set<string>();
          slots.add(line.text.trim().replace(/ +/g, " "));
          placeholderSlots.set(event, slots);
          continue;
        }
        const entryMatch = ENTRY.exec(line.text);
        if (entryMatch !== null) {
          entry = readEntry(entryMatch, line.no);
          event.entries.push(entry);
          continue;
        }
        const letterGroup = ENTRY_LETTER_GROUP.exec(line.text);
        if (letterGroup !== null) {
          entry = readEntry(letterGroup, line.no);
          event.entries.push(entry);
          continue;
        }
        const noGroup = ENTRY_NO_GROUP.exec(line.text);
        const noGroupEntry = noGroup === null ? null : readEntryNoGroup(noGroup, line.no);
        if (noGroupEntry !== null) {
          entry = noGroupEntry;
          event.entries.push(entry);
          continue;
        }
        // A synchro pair printed on two lines: the partner follows the entry line.
        const partner = SYNCHRO_PARTNER.exec(line.text);
        if (
          partner !== null &&
          entry !== null &&
          isSynchroEvent(event) &&
          entry.divers.length === 1 &&
          entry.dives.length === 0
        ) {
          entry.divers.push(partner[1].replace(/\s+/g, " ").trim());
          const club = (partner[2] ?? "").replace(/\s+/g, " ");
          // A pair from two clubs: no one club is claimed for it.
          if (club !== "" && club !== entry.club) entry.club = "";
          continue;
        }
      }
      // An entry line we cannot read: its dives must not land on the entry before it.
      if (ENTRY_LIKE.test(line.text)) entry = null;
      unread(line.no);
    }
    if (wrapped !== null) unread(wrapped.no);
    return firstDive;
  };

  for (const page of pages) {
    let headerAt = page.findIndex(
      (line) => RESULTS_HEADER.test(line.text) || TEAM_HEADER.test(line.text),
    );
    const englishOnly = headerAt === -1;
    if (englishOnly) headerAt = page.findIndex((line) => ENGLISH_HEADER.test(line.text));
    if (headerAt === -1) {
      previousTitle = null;
      entry = null;
      partnerFor = null;
      continue;
    }
    const teamPage = TEAM_HEADER.test(page[headerAt].text);
    const secondAt = englishOnly
      ? -1
      : adjacentHeader(page, headerAt, teamPage ? TEAM_SECOND_HEADER : ENGLISH_HEADER);
    const top = page
      .slice(0, headerAt)
      .filter((line, at) => at !== secondAt && line.text.trim() !== "");
    // Title and meet, then the venue when the booklet prints one.
    if (top.length < 2) {
      problems.push({ line: page[headerAt].no, reason: "unrecognized line" });
      previousTitle = null;
      entry = null;
      partnerFor = null;
      continue;
    }
    const [titleLine, meetLine, venueLine, ...extra] = top;
    const meetText = meetLine.text.trim().replace(/\s+/g, " ");
    if (meet.name === "") {
      meet.name = meetLine.text.trim();
      printedVenue = venueLine?.text.trim() ?? "";
      meet.venue = venueOf(printedVenue, meet.name);
    } else if (
      printedVenue === "" &&
      venueLine?.text.trim().replace(/\s+/g, " ") === meet.name.replace(/\s+/g, " ")
    ) {
      // The first results page printed no meet line, so its venue was read as the meet: this
      // page's meet line is the meet, and pages that print the venue alone stay the booklet's.
      printedVenue = meet.name;
      meet.name = meetLine.text.trim();
      meet.venue = venueOf(printedVenue, meet.name);
    } else if (
      !sameMeet(meet.name, meetLine.text) &&
      !(venueLine === undefined && meetText === printedVenue.replace(/\s+/g, " "))
    ) {
      problems.push({ line: meetLine.no, reason: "page of another meet" });
      previousTitle = null;
      entry = null;
      partnerFor = null;
      continue;
    }
    const printed = printDate(page);
    if (printed !== null) printDates.push(printed);
    for (const line of extra) problems.push({ line: line.no, reason: "unrecognized line" });
    const title = titleLine.text.trim();
    if (!printedTitles.has(title)) printedTitles.set(title, titleLine.no);
    if (title !== previousTitle) {
      entry = null;
      partnerFor = null;
      emptySlot = false;
    }
    previousTitle = title;
    if (droppedTitles.has(title)) continue;
    let event = current.get(title);
    const readBefore = event !== undefined;
    if (event === undefined) {
      const fields = parseEventTitle(title);
      if (!teamPage && fields.sex === null) {
        problems.push({ line: titleLine.no, reason: "event title names no sex" });
        droppedTitles.add(title);
        continue;
      }
      // The page header decides a team event: a title that says `Team` on an individual results
      // page, or a team page under another title, is reported and read by its header.
      const titleSaysTeam = fields.apparatus === "team";
      const apparatus = teamPage ? "team" : titleSaysTeam ? null : fields.apparatus;
      event = { line: titleLine.no, title, ...fields, apparatus, judges: null, entries: [] };
      if (
        teamPage !== titleSaysTeam ||
        event.sex === null ||
        event.apparatus === null ||
        (event.round === null &&
          ROUNDLESS[event.apparatus] !== true &&
          !ROUNDLESS_GROUP.test(event.ageGroup))
      ) {
        problems.push({ line: titleLine.no, reason: "unrecognized event title" });
      }
      events.set(title, event);
      current.set(title, event);
    } else if (teamPage !== (event.apparatus === "team")) {
      // A title read before on the other kind of page.
      problems.push({ line: titleLine.no, reason: "unrecognized event title" });
      if (teamPage) event.apparatus = "team";
    }

    const entriesBefore = event.entries.length;
    const problemsBefore = problems.length;
    const judgesBefore = event.judges;
    const slotsSizeBefore = placeholderSlots.get(event)?.size ?? 0;
    let finalCache = finalCaches.get(event);
    if (finalCache === undefined) {
      finalCache = { counted: 0, performedDivers: new Set<string>(), prints: new Set<string>() };
      finalCaches.set(event, finalCache);
    }
    const emptySlotBefore: boolean = emptySlot;
    const firstDive = readPageLines(page, headerAt, secondAt, teamPage, event);
    if (
      readBefore &&
      !teamPage &&
      event.round === null &&
      event.apparatus !== "synchro_3m" &&
      event.apparatus !== "synchro_10m" &&
      startsFinal(event.entries, entriesBefore, firstDive, finalCache)
    ) {
      // The repeated title's page is the final (1.12.0): undo the page and read it again into a
      // new event, so its first-dive carry and its judges are the final's.
      event.entries.length = entriesBefore;
      problems.length = problemsBefore;
      event.judges = judgesBefore;
      if (slotsSizeBefore === 0) placeholderSlots.delete(event);
      else {
        // Drop the slots this page added; a Set keeps its insertion order.
        let kept = 0;
        for (const slot of placeholderSlots.get(event) ?? []) {
          if (kept++ >= slotsSizeBefore) placeholderSlots.get(event)?.delete(slot);
        }
      }
      const final: BookletEvent = {
        line: titleLine.no,
        title,
        sex: event.sex,
        ageGroup: event.ageGroup,
        apparatus: event.apparatus,
        round: "final",
        judges: null,
        entries: [],
      };
      events.set(`${title}\n1`, final);
      current.set(title, final);
      entry = null;
      partnerFor = null;
      emptySlot = emptySlotBefore;
      readPageLines(page, headerAt, secondAt, teamPage, final);
    }
  }
  if (meet.name === "") problems.push({ line: 1, reason: "no results pages" });
  // No cover dates: the timetable's first and last day, else the results pages' print stamps.
  // The print date approximates the meet date because results are printed at the pool.
  if (meet.startDate === null) {
    const timetable = timetableDates(pages);
    if (timetable.length > 0) Object.assign(meet, dateSpan(timetable));
    else if (printDates.length > 0) {
      Object.assign(meet, dateSpan(printDates), { datesFromPrintStamps: true });
    }
  }
  // Platform heights are 5, 7.5 and 10 m: the platform events of a sex and age group with a dive
  // printed above 10 m are high diving (1.12.0). All of them change, so a prelim and its final stay
  // the same kind for the carry below. Synchro platform prints no height and is not touched.
  const highGroups = new Set<string>();
  for (const event of events.values()) {
    if (
      event.apparatus === "platform" &&
      event.entries.some((candidate) =>
        candidate.dives.some((dive) => dive.height !== null && Number.parseFloat(dive.height) > 10),
      )
    ) {
      highGroups.add(`${event.sex}\n${event.ageGroup}`);
    }
  }
  for (const event of events.values()) {
    if (event.apparatus === "platform" && highGroups.has(`${event.sex}\n${event.ageGroup}`)) {
      event.apparatus = "high_diving";
    }
  }
  // A `Combiné` ranking of an age group and apparatus that the booklet also prints as a girls' or
  // boys' event repeats those results, or copies them with all-zero totals: it is dropped, so no
  // result is read twice. With no such event it is the only print of the results: a mixed event.
  const droppedCombined = new Set<string>();
  const perSexKinds = new Set<string>();
  for (const other of events.values()) {
    if (other.sex === "F" || other.sex === "M") {
      perSexKinds.add(`${other.ageGroup}\n${other.apparatus}`);
    }
  }
  for (const [key, event] of events) {
    if (!COMBINED_TITLE.test(event.title)) continue;
    if (perSexKinds.has(`${event.ageGroup}\n${event.apparatus}`)) {
      events.delete(key);
      droppedCombined.add(event.title);
    }
  }

  const parsed: BookletEvent[] = [];
  const dropProblems = new Set<BookletProblem>();
  // Pass 1, every event: which entries stay, the synchro rule, the slots printed without names.
  for (const event of events.values()) {
    // Entries without dive lines are the standings printed after each event and are dropped,
    // unless the event has no entry with dive lines and no entry with an unread line under it:
    // then they are its entries. A team page printed only as standings is not read: its rows name
    // no divers. A booklet can also print an event's dive-by-dive pages twice: an
    // exact repeat of an earlier entry is read once, and a page of the same divers with every dive
    // not performed is a zero copy of the real one. Such a page can also be a blank score sheet
    // of divers whose only printed result is their standings row.
    // A page that repeated a roundless title as the final was read into its own event (1.12.0).
    const performedDivers = new Set<string>();
    const scoredRows = new Set<string>();
    for (const candidate of event.entries) {
      if (teamEntries.has(candidate)) continue;
      if (candidate.dives.some((dive) => dive.performed)) {
        performedDivers.add(diversKey(candidate));
      } else if (candidate.dives.length === 0 && candidate.total > 0) {
        if (!unreadUnder.has(candidate)) scoredRows.add(diversKey(candidate));
      }
    }
    // Divers whose unfilled sheet gave way to their standings row.
    const rowStands = new Set<string>();
    const noSheetFilled = performedDivers.size === 0 && scoredRows.size > 0;
    const read = event.entries.filter((candidate) => {
      if (teamEntries.has(candidate) || candidate.dives.some((dive) => dive.performed)) return true;
      // A standings row, which is never set aside here. A sheet can hold no dive either.
      if (candidate.dives.length === 0 && !slotUnder.has(candidate)) return true;
      const key = diversKey(candidate);
      if (performedDivers.has(key)) return false;
      if (candidate.total !== 0) return true;
      if (scoredRows.has(key)) {
        rowStands.add(key);
        return false;
      }
      return !noSheetFilled;
    });
    const printed = new Set<string>();
    const standingsOnly =
      read.length > 0 &&
      read.every((c) => c.dives.length === 0 && !unreadUnder.has(c) && !teamEntries.has(c));
    event.entries = read.filter((candidate) => {
      if (
        candidate.dives.length === 0 &&
        !standingsOnly &&
        (teamEntries.has(candidate) || !rowStands.has(diversKey(candidate)))
      ) {
        return false;
      }
      const content = printedContent(candidate);
      if (printed.has(content)) return false;
      printed.add(content);
      return true;
    });
    if (isSynchroEvent(event)) {
      const kept = new Set(event.entries.flatMap((candidate) => candidate.dives));
      const misses = synchroMisses.get(event) ?? [];
      // A booklet can score a synchro event with the individual rule (BC 2024 open synchro).
      if (
        misses.some((miss) => kept.has(miss.dive)) &&
        event.entries.every((candidate) =>
          candidate.dives.every(
            (dive) =>
              expectedPoints(dive.scores, dive.dd, dive.penalty) === hundredths(dive.points),
          ),
        )
      ) {
        for (const miss of misses) {
          dropProblems.add(miss.problem);
          if (miss.alone) miss.dive.check = "ok";
        }
        problems.push({
          line: event.line,
          reason: "synchro event scored with the individual rule",
        });
      }
    }
    const slots = placeholderSlots.get(event)?.size ?? 0;
    if (slots > 0)
      problems.push({ line: event.line, reason: `${slots} entries without names skipped` });
  }
  // Pass 2, events with entries: team events, carried points, entry totals.
  // Per sex, age group and apparatus, built once in event order: the prelims a final's carry reads,
  // and the roundless events that stand in when a kind has no prelim.
  const byKind = new Map<string, { prelims: BookletEvent[]; roundless: BookletEvent[] }>();
  for (const other of events.values()) {
    if (other.round !== "prelim" && other.round !== null) continue;
    const kindKey = `${other.sex}\n${other.ageGroup}\n${other.apparatus}`;
    let bucket = byKind.get(kindKey);
    if (bucket === undefined) {
      bucket = { prelims: [], roundless: [] };
      byKind.set(kindKey, bucket);
    }
    if (other.round === "prelim") bucket.prelims.push(other);
    else bucket.roundless.push(other);
  }
  // Per prelim list of a kind: divers key -> its first entry with dives, in event then entry
  // order, built when first needed.
  const carryMaps = new Map<BookletEvent[], Map<string, BookletEntry>>();
  // Per prelim entry: the set of its running sums in hundredths, built when first needed.
  const runningSums = new Map<BookletEntry, Set<number>>();
  for (const event of events.values()) {
    if (event.entries.length === 0) continue;
    // A relay of teams prints its team names as entries under the group `Mixed`/`Mixe`: such an
    // event is skipped. Elsewhere a name without a first name is a diver.
    if (
      event.apparatus !== "team" &&
      event.entries.some((candidate) => MIXED_GROUP.test(candidate.group)) &&
      event.entries.some((candidate) => candidate.divers.some((name) => !PERSON_NAME.test(name)))
    ) {
      problems.push({ line: event.line, reason: `team event skipped: ${event.title}` });
      continue;
    }
    const unexplained = new Set<BookletEntry>();
    // With no prelim of the same sex, age group and apparatus there is nothing a carry could
    // come from: the entry total is checked as before. Older booklets title the prelim with no
    // round word (`Womens-Femmes A - Group Platform`, then `… Platform Finals`): with no prelim,
    // such a roundless event is the prelim.
    const kind = byKind.get(`${event.sex}\n${event.ageGroup}\n${event.apparatus}`);
    const prelims =
      kind === undefined ? [] : kind.prelims.length > 0 ? kind.prelims : kind.roundless;
    if (event.round === "final" && prelims.length > 0) {
      for (const candidate of event.entries) {
        const { dives } = candidate;
        if (dives.length === 0) continue;
        const last = dives[dives.length - 1];
        if (
          teamEntries.has(candidate) ||
          candidate.carriedTotal !== 0 ||
          dives.some((dive) => dive.rankAfter !== null) ||
          hundredths(candidate.total) <= hundredths(last.runningTotal)
        ) {
          continue;
        }
        const carry = hundredths(candidate.total) - hundredths(last.runningTotal);
        const key = diversKey(candidate);
        // A standings row is never the source of a carry: a final reads as in 1.8.0.
        let byDivers = carryMaps.get(prelims);
        if (byDivers === undefined) {
          byDivers = new Map<string, BookletEntry>();
          for (const other of prelims) {
            for (const found of other.entries) {
              if (found.dives.length === 0) continue;
              const foundKey = diversKey(found);
              if (!byDivers.has(foundKey)) byDivers.set(foundKey, found);
            }
          }
          carryMaps.set(prelims, byDivers);
        }
        const prelim: BookletEntry | undefined = byDivers.get(key);
        let explained = false;
        if (prelim !== undefined) {
          const printedTotal = hundredths(prelim.total);
          explained =
            Math.abs(carry - printedTotal) <= 1 || Math.abs(2 * carry - printedTotal) <= 2;
          let sums = runningSums.get(prelim);
          if (sums === undefined) {
            sums = new Set<number>();
            let sum = 0;
            for (const dive of prelim.dives) {
              sum += hundredths(dive.points);
              sums.add(sum);
            }
            runningSums.set(prelim, sums);
          }
          // `hundredths` gives whole numbers: a running sum within 1 of the carry is one of three.
          explained ||= sums.has(carry - 1) || sums.has(carry) || sums.has(carry + 1);
        }
        if (explained) {
          candidate.carriedTotal = carry / 100;
          for (const dive of dives) {
            dive.runningTotal = (hundredths(dive.runningTotal) + carry) / 100;
          }
        } else {
          problems.push({
            line: candidate.line,
            reason: `carried points not explained: dives ${last.runningTotal.toFixed(2)}, printed ${candidate.total.toFixed(2)}`,
          });
          unexplained.add(candidate);
        }
      }
    }
    for (const candidate of event.entries) {
      if (unexplained.has(candidate) || candidate.dives.length === 0) continue;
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
    // Last, so that the events read above still see it: a final's carry looks up its prelim.
    if (
      event.entries.every(
        (candidate) => candidate.total === 0 && candidate.dives.every((dive) => !dive.performed),
      )
    ) {
      continue;
    }
    parsed.push(event);
  }
  // A results page whose title no returned event carries: the meet is missing that event. A
  // `Combiné` dropped for its girls' and boys' events above is not missing.
  const carried = new Set(parsed.map((event) => event.title));
  for (const [title, line] of printedTitles) {
    if (carried.has(title) || droppedCombined.has(title)) continue;
    problems.push({ line, reason: `event printed, not imported: ${title}` });
  }
  const reported = problems.filter((problem) => !dropProblems.has(problem));
  reported.sort((a, b) => a.line - b.line);
  return { meet, events: parsed, problems: reported };
}
