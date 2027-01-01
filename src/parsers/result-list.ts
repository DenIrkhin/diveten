import type {
  Apparatus,
  BookletEntry,
  BookletEvent,
  BookletMeet,
  BookletProblem,
  ParsedBooklet,
  Sex,
} from "../domain/types.ts";

// Reads a hand-made result list (a spreadsheet or word processor export, not a meet management
// booklet), as printed by `pdftotext -layout`: headings that name the sex, age group and board,
// each followed by rows of one diver with a printed place and total. Only the place, the diver,
// the club and the total are read; such lists print no dives.
// Nothing is guessed: a row needs a printed place, one name, one total and a sex, from a heading or
// the row itself. The board is taken from the headings or the row, and left empty when none names
// one. Every other line that prints a decimal number is listed in `problems`, and so
// is every event whose places do not follow its totals. A file where unread lines outnumber one
// in ten of the rows read yields no events at all: it is not a list this reader understands
// (a competition rule book, a results book with dive lines, a score matrix).
// A file whose side-by-side columns hold two lists of rows is read one column at a time.
// A list whose rows print the diver's sex (and age group) needs no heading for them. A list that
// totals its events printed beside them (`1m 3m Cumulatif`) is not stored: a row of both
// springboards, by its heading, its columns or its sum, is listed in `problems`, and so is a row
// whose name cells a header of titles one space apart does not tell apart. A heading that itself
// names one board wins over the word `combined`, over a summed total (rounds added up) and over
// the board columns of a header row above it. A line of only `Combined` or `Cumulatif` makes the
// rows under it both springboards', until a heading that names one board. A file whose rows are
// all left out yields no events and keeps the lines that say why.

/**
 * Longest line read; a longer one is reported. Wider than a booklet's, as a sheet's side-by-side
 * tables are padded to their columns.
 */
export const MAX_LINE_LENGTH = 1024;
/** Unread scored lines allowed per 10 rows read. */
const MAX_UNREAD_PER_TEN = 1;

const F_WORDS =
  /(?<![\p{L}])(?:girls?|filles?|women(?:[`'’]?s)?|woman|femmes?|female)(?![\p{L}])/iu;
const M_WORDS = /(?<![\p{L}])(?:boys?|gar[cç]ons?|gars|men(?:[`'’]?s)?|hommes?|male)(?![\p{L}])/iu;
const X_WORDS = /(?<![\p{L}])(?:mixed|mixte)(?![\p{L}])/iu;
// A heading of both sexes: the two words and what joins them (`Girls & Boys`).
const SEX_PAIR = new RegExp(
  `(?:${F_WORDS.source}|${M_WORDS.source})\\s*(?:&|\\+|/|and(?![\\p{L}])|et(?![\\p{L}]))\\s*(?=${F_WORDS.source}|${M_WORDS.source})`,
  "giu",
);
const SEX_WORDS = new RegExp(`${F_WORDS.source}|${M_WORDS.source}`, "giu");
// Masters age classes written with a sex letter: `M 75-79`, `F80-84`, `W 30-39`, `M50+`.
const AGE_CODE =
  /^(?:(?:masters?)\s+)?([MFW])(?=\s?(?:<\s?\d{2}|-\s?(?:<\s?)?\d{2}|\d{2}(?:\s?-\s?\d{2}|\+|-)(?!\d)))/i;
const BOARD =
  /(?<![\p{L}\d.,])([135]|7[.,]5|10)\s?-?\s?(?:m|metres?|meters?|m[eè]tres?)(?![\p{L}])/iu;
const BOARDS = new RegExp(BOARD, "giu");
const PLATFORM = /(?<![\p{L}])(?:platform|tower|plate-?forme|tour)(?![\p{L}])/iu;
const SYNCHRO = /(?<![\p{L}])synchro\p{L}*/iu;
// Both boards of a combined event: `1 et 3m`, `3m & 1m`, `1-3m`.
const COMBINED_BOARD =
  /(?<![\d.,])(?:1\s?m?\s*(?:et|and|&|\+|\/)\s*3|3\s?m?\s*(?:et|and|&|\+|\/)\s*1|1-3)\s?(?:m|metres?|meters?|m[eè]tres?)(?![\p{L}])/iu;
const COMBINED_BOARDS = new RegExp(COMBINED_BOARD, "giu");
const COMBINED_WORDS = /(?<![\p{L}])(?:combined|combin[eé]e?s?)(?![\p{L}])/giu;
// A line that holds nothing else: the totals under it are of both springboards.
const COMBINED_LINE = /^(?:combined|combin[eé]e?s?|cumulatif)$/iu;
// The words a written age or category adds to its numbers and letters (`13 ans et moins`).
const AGE_WORDS =
  /(?<![\p{L}])(?:ans|years?|yrs?|old|under|over|younger|older|moins|plus|cat[eé]gorie)(?![\p{L}])/giu;
// An age written out (`11 and under`, `13 ans et moins`): a heading's number, not a total.
const WRITTEN_AGE =
  /(?<![\p{L}\d.,])\d{1,2}(?:\s?(?:ans|years?(?: old)?|yrs?)(?![\p{L}])|(?=\s?(?:and|&|et)\s?(?:under|over|younger|older|moins|plus)(?![\p{L}])))/giu;
// Words a heading can carry besides sex and board; what is left of a heading is its age group.
const HEADING_NOISE =
  /(?<![\p{L}])(?:springboard|tremplin|finals?|finales?|results?|r[eé]sultats?|event|cont\.?|name|nom|pr[eé]nom|club|score|place|rank|rang|points?|total)(?![\p{L}])/giu;

const PLACE = /^(\d{1,2})(?:st|nd|rd|th|er|re|e)?[.)]?$/i;
const ORDINAL = /^(\d{1,2})(?:st|nd|rd|th|er|re|e|\.|\))$/i;
const MEDALS: Readonly<Record<string, number>> = {
  or: 1,
  gold: 1,
  argent: 2,
  silver: 2,
  bronze: 3,
};
const TOTAL = /^(\d{1,3}(?:[.,]\d{1,3})?)(?:\s*(?:points?|pts\.?))?$/i;
const DECIMAL = /(?<![\d.,])\d{1,3}[.,]\d{1,3}(?![\d.,])/;
const EXHIBITION = /^(?:\(?ex(?:h|hibition)?\.?\)?)$/i;
// A line under a heading that names the next age group.
const SUBHEADING =
  /^(?:[A-F]|(?:groupe|cat[eé]gorie)\s*«?\s*[\p{L}\p{N}]+(?:\s+et\s+\p{Lu})?\s*»?|[^\d]*\d{1,2}(?:\s?-\s?\d{1,2})?\s?ans(?:\s+et\s+[+-])?)$/iu;
// The words a heading printed on the same line as a row can be made of.
const HEADING_WORD =
  /^(?:[A-F]\d?|[MFW]|[A-F]?[135]\s?m|\d{1,2}(?:\s?-\s?\d{1,2})?\+?|m|met(?:re|er)s?|m[eè]tres?|platform|tower|synchro|open|novice|masters?|tier|t[1-4]|i{1,3}|senior|junior|groupe?|and|et|[-–+/&.]|[MFW]\d{2}[\d+-]*)$/iu;
// Cells a row can carry besides its place, names, club and total.
const IGNORED_CELL = /^(?:X|MIX|CC|1\/3|BE\d|\$\d+|[BGMW][A-F][135]|espoir|provincial|sting)$/i;
// A group column: the age group and the group's sex letter (`12-14 ans Espoir G`).
const GROUP_CELL = /^\d{1,2}\s?-\s?\d{1,2}\s?ans(?: \p{L}+)? [FG]$/u;
// A board printed in a row of its own diver's.
const BOARD_CELL = /^([13])\s?m$/i;
const SEX_CELL = /^(?:M|F|male|female)$/i;
const CATEGORY_CELL =
  /^(?:LTD|novice|masters?|recreational|candy cane|open|elite|tier\s?(?:[1-4]|i{1,3}))$/i;
// A line that opens a division: the same age groups follow again under each.
// Letters or an age (`E`, `60 TO 64`) beside the divisions; `Fun Dive 2/3` has neither.
const NAMES_MORE = /\p{L}|\d{2}/u;
const DIVISIONS =
  /(?<![\p{L}])(?:tier\s?(?:[1-4]|iv|i{1,3})|t[1-4]|novice|masters?|recreational|learn to dive|fun dive|stage\s?[1-4])(?![\p{L}])/giu;
// An age group letter glued to its board: `Girls E1m`.
const GLUED_BOARD = /(?<![\p{L}])([A-F])([135]\s?m)(?![\p{L}])/iu;
// A name: letters, spaces, hyphens, apostrophes and periods, at least two words, or `Last, First`.
// Every word is parted from the next by a comma, a slash or space, which no word holds: a failed
// match is found in one pass.
const NAME =
  /^\p{L}[\p{L}\p{M}'’".-]*(?:(?:,\s*|\s*\/\s*|\s+(?:-\s+)?)[\p{L}(][\p{L}\p{M}'’".()-]*)+$/u;
// A club written as its initials.
const CODE = String.raw`(?:\p{Lu}{2,6}|iDive)`;
const CLUB_CODE = new RegExp(`^${CODE}$`, "u");
const CLUB_LEGEND = /(?<![\p{L}])(\p{Lu}{2,6})\s?=/gu;
// A mixed-case name that ends in a code, after two words or glued: a surname, or a club the file
// prints nowhere else.
const TRAILING_CODE = new RegExp(String.raw`^(?=.*\p{Ll})(?:.+\s.+\s|.*\p{Ll})${CODE}$`, "u");
// A code after two words of a name, one space apart, and one that touches the second word.
const SPACED_CODE = new RegExp(String.raw`^(.+\s.+)\s(${CODE})$`, "u");
// The surname it touches ends in a small letter, whatever its shape (`d'ExampleKSDC`, `McExampleWRD`).
const GLUED_CODE = new RegExp(String.raw`^(.*\s[\p{L}\p{M}'’".-]*\p{Ll})(${CODE})$`, "u");
const NO_CLUBS: ReadonlySet<string> = new Set();
// The titles of name columns; the first one a header row prints says how two are ordered.
const NAME_TITLE = /(?<![\p{L}])(first\s?name|last\s?name|pr[eé]nom|nom)(?![\p{L}])/iu;
const FIRST_TITLE = /(?<![\p{L}])(?:first\s?name|pr[eé]nom)(?![\p{L}])/iu;
const LAST_TITLE = /(?<![\p{L}])(?:last\s?name|nom)(?![\p{L}])/iu;
// Both names under one column title (`Nom, Prénom`, `Nom et prénom`) order no two columns.
const ONE_NAME_COLUMN =
  /(?<![\p{L}])(?:first\s?name|last\s?name|pr[eé]nom|nom)(?: ?[,/&+] ?| (?:et|and) )(?:first\s?name|last\s?name|pr[eé]nom|nom)(?![\p{L}])/iu;
// Titles one space apart (`First Name Last Name`, `Nom Prénom`) head one column or two.
const SPACED_TITLES =
  /(?<![\p{L}])(?:first\s?name|last\s?name|pr[eé]nom|nom) (?:first\s?name|last\s?name|pr[eé]nom|nom)(?![\p{L}])/iu;
// The columns of a header row that say where a row's place and total stand.
const PLACE_WORD = /(?<![\p{L}])(?:place|rank|rang|position|classement)(?![\p{L}])/iu;
// `Final Rank` names the place column, not the score's; `Final` and `Rank` set apart are two columns.
const SCORE_WORD =
  /(?<![\p{L}])(?:scores?|points?|pts|total|cumulatif|results?|r[eé]sultats?|final(?! ?(?:place|rank|rang|position|classement))|pointage)(?![\p{L}])/iu;
const DIVER_COLUMN = /(?<![\p{L}])(?:diver|name|athl[eè]te|nom)(?![\p{L}])/iu;
const CLUB_COLUMN = /(?<![\p{L}])(?:club|team)(?![\p{L}])/iu;
// Column words of a header row (`Place Name Team Score`), in English and French.
const HEADER_WORD =
  /^(?:place|rank|rang|position|classement|name|nom|pr[eé]nom|athl[eè]te|diver'?s?(?: name)?|club|team|score|points?|pts\.?|total|cumulatif|a\/g|event)$/i;

const MONTHS: Readonly<Record<string, number>> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  janvier: 1,
  février: 2,
  fevrier: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  août: 8,
  aout: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  décembre: 12,
  decembre: 12,
};
const MONTH = Object.keys(MONTHS).join("|");
// What stands between the days of a range.
const UNTIL = "(?:-|–|—|to|and|&|à|au|et)";
// `June 16-17, 2012`, `May 23 – May 25, 2003`; `Dec 8th 2012` is not read (abbreviated month).
const DATE_MONTH_FIRST = new RegExp(
  `(?<![\\p{L}])(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*${UNTIL}\\s*(?:(${MONTH})\\s+)?(\\d{1,2})(?:st|nd|rd|th)?)?,?\\s+(20\\d{2})(?!\\d)`,
  "iu",
);
// `21 mai 2022`, `22-23-24 février 2019`, `30 avril au 1er mai 2022`.
const DATE_DAY_FIRST = new RegExp(
  `(?<![\\d])(\\d{1,2})(?:er)?(?:\\s+(${MONTH}))?(?:(?:\\s*${UNTIL}\\s*\\d{1,2}(?:er)?)*?\\s*${UNTIL}\\s*(\\d{1,2})(?:er)?)?\\s+(${MONTH})\\s+(20\\d{2})(?!\\d)`,
  "iu",
);
// Every range on a line: blanked whole, as its first day left behind reads as a row's number.
const DATE_RANGES = [new RegExp(DATE_MONTH_FIRST, "giu"), new RegExp(DATE_DAY_FIRST, "giu")];

const MONTH_WRITTEN = `(?:${MONTH}|(?:janv?|feb|f[eé]vr?|mar|apr|avr|jun|juil?|jul|aug|sept?|oct|nov|d[eé]c)(?![\\p{L}])\\.?)`;
// One day in any form and of any century: `May 3, 1999`, `3-May-99`, `05.03.99`, `1999-05-03`.
const ANY_DATE = new RegExp(
  "(?<![\\p{L}\\d])(?:" +
    `${MONTH_WRITTEN}[ .-]?\\d{1,2}(?:st|nd|rd|th)?(?:, ?|[ ./-])(?:19|20)?\\d{2}` +
    `|\\d{1,2}(?:er)?[ ./-]${MONTH_WRITTEN},?[ ./-](?:19|20)?\\d{2}` +
    `|${MONTH_WRITTEN} (?:19|20)\\d{2}` +
    "|\\d{1,2}([/.-])\\d{1,2}\\1(?:19|20)?\\d{2}" +
    "|(?:19|20)?\\d{2}([/.-])\\d{1,2}\\2\\d{1,2}" +
    "|\\d{1,2}/(?:19|20)\\d{2}" +
    // `10-11-12 ans` lists ages.
    ")(?!\\d|[.,]\\d|\\s?ans(?![\\p{L}]))",
  "giu",
);

/**
 * The line with its dates blanked, its columns where they were. A date in a table is a diver's
 * birth date, which is never read.
 */
function undated(line: string): string {
  return line.replace(ANY_DATE, (date) => " ".repeat(date.length));
}

interface Line {
  no: number;
  text: string;
  /** A row of a sheet or of a document's table, marked `\v`: its cells stand apart. */
  tabled?: boolean;
}

/** A board, `both` for the two springboards together, or null when none is named. */
type Board = Apparatus | "both" | null;

/** The context the next rows are read under. */
interface Heading {
  sex: Sex | null;
  ageGroup: string;
  apparatus: Board;
  /** Set by a heading that names a board and no age group: later age headings keep it. */
  section: Board;
  /** This heading's own line names the one board of its rows, not one above it. */
  ownBoard: boolean;
  /** A line of only `Combined` or `Cumulatif` stands above, with no board heading since. */
  combined: boolean;
  title: string;
}

/** A file, or a section, before its first heading. */
const NO_HEADING: Heading = {
  sex: null,
  ageGroup: "",
  apparatus: null,
  section: null,
  ownBoard: false,
  combined: false,
  title: "",
};

interface Row {
  place: number;
  divers: string[];
  club: string;
  total: number;
  exhibition: boolean;
  /** The place is a bare number, told from the total only by its size. */
  inferred: boolean;
  /** Set by a list that prints each diver's sex; then `group` and `category` can be too. */
  sex: Sex | null;
  group: string;
  category: string;
  board: Board;
  /** The total is the sum of two or more printed beside it. */
  summed: boolean;
  /** Its name cells could be two names, or a name and a club: none is stored. */
  splitName: boolean;
  /** No club was read and the name ends in what may be one. */
  clubInName: boolean;
  /** Read beside a group column. */
  grouped: boolean;
}

const isoDate = (year: string, month: string, day: string): string =>
  `${year}-${String(MONTHS[month.toLowerCase()]).padStart(2, "0")}-${day.padStart(2, "0")}`;

/** A range given by its two days; a first day after the last one is in the year before. */
function dateRange(
  year: string,
  month: string,
  day: string,
  endMonth: string,
  endDay: string,
): Pick<BookletMeet, "startDate" | "endDate"> {
  const endDate = isoDate(year, endMonth, endDay);
  const startDate = isoDate(year, month, day);
  return {
    startDate: startDate > endDate ? isoDate(String(Number(year) - 1), month, day) : startDate,
    endDate,
  };
}

/** Whether a line heads one event or a section of them: rows follow it. */
function opensEvents(line: string): boolean {
  const heading = readHeading(line, NO_HEADING);
  return (
    heading !== null &&
    ((heading.apparatus !== null && heading.apparatus !== "both") ||
      /\d\s?\+|\d\s?-\s?\d|^\S+(?: \S+)?$|[-–]\s?[A-F]$/.test(line))
  );
}

/**
 * The first date range printed above the first table. A date lower down can be a diver's.
 */
export function readDates(lines: readonly Line[]): Pick<BookletMeet, "startDate" | "endDate"> {
  for (const { text } of lines) {
    // A line with a sex cell, or shaped like a row, is a diver's, read or not: its date is not
    // the meet's.
    const diver = cellsOf(text).some((cell) => SEX_CELL.test(cell));
    if (diver || readRow(text) !== null || isHeaderRow(text) || looksLikeRow(text)) break;
    const monthFirst = DATE_MONTH_FIRST.exec(text);
    if (monthFirst !== null) {
      const [, month, first, endMonth, last, year] = monthFirst;
      return dateRange(year, month, first, endMonth ?? month, last ?? first);
    }
    const dayFirst = DATE_DAY_FIRST.exec(text);
    if (dayFirst !== null) {
      const [, first, firstMonth, last, month, year] = dayFirst;
      return dateRange(year, firstMonth ?? month, first, month, last ?? first);
    }
    // Under an event's heading a date can be a diver's, on a line with no total.
    if (opensEvents(text.replace(/\s+/g, " ").trim())) break;
  }
  return { startDate: null, endDate: null };
}

/** The boards a text names: each springboard by its height, any other as the platform. */
function boardsIn(text: string): Set<string> {
  const boards = new Set<string>();
  for (const [, height] of text.matchAll(BOARDS)) {
    boards.add(height === "1" || height === "3" ? height : "platform");
  }
  if (PLATFORM.test(text)) boards.add("platform");
  return boards;
}

/**
 * What says a line's totals are no one board's: both springboards it names, or only the word
 * `combined`, which a heading of one board can mean of its rounds or age groups.
 */
function combinedBy(text: string): "boards" | "word" | null {
  const boards = boardsIn(text);
  if (COMBINED_BOARD.test(text) || (boards.has("1") && boards.has("3"))) return "boards";
  COMBINED_WORDS.lastIndex = 0;
  return COMBINED_WORDS.test(text) ? "word" : null;
}

/** The first board a text names. */
const boardOf = (text: string): { apparatus: Apparatus | null; match: string } | null => {
  const synchro = SYNCHRO.test(text);
  const board = BOARD.exec(text);
  if (board !== null) {
    const height = board[1].replace(",", ".");
    let apparatus: Apparatus;
    if (height === "1") apparatus = "1m";
    else if (height === "3") apparatus = synchro ? "synchro_3m" : "3m";
    else apparatus = synchro ? "synchro_10m" : "platform";
    return { apparatus, match: board[0] };
  }
  const platform = PLATFORM.exec(text);
  if (platform === null) return null;
  return { apparatus: synchro ? "synchro_10m" : "platform", match: platform[0] };
};

/**
 * The heading a line makes of the one before it; null when the line names no sex, age class or
 * board.
 */
function readHeading(text: string, before: Heading): Heading | null {
  const title = text.replace(/\s+/g, " ").trim().replace(GLUED_BOARD, "$1 $2");
  // A line that ends in a total and a place is a row this reader could not read; one that names
  // two columns (`Nom … Classement`) is a header row.
  if (
    title.length > 80 ||
    DECIMAL.test(title.replace(BOARD, "")) ||
    /\d{2,3}\s+\d{1,2}$/.test(title) ||
    (title.split(" ").filter((word) => HEADER_WORD.test(word)).length >= 2 &&
      !F_WORDS.test(title) &&
      !M_WORDS.test(title))
  ) {
    return null;
  }
  let rest = title;
  let sex: Sex | null = null;
  const code = AGE_CODE.exec(rest);
  if (code !== null) {
    sex = code[1].toUpperCase() === "M" ? "M" : "F";
    rest = rest.slice(code[0].length);
  } else if (X_WORDS.test(rest)) {
    sex = "X";
    rest = rest.replace(X_WORDS, " ");
  } else if (F_WORDS.test(rest) && M_WORDS.test(rest)) {
    sex = "X";
    rest = rest.replace(SEX_PAIR, "").replace(SEX_WORDS, " ");
  } else if (F_WORDS.test(rest)) {
    sex = "F";
    rest = rest.replace(F_WORDS, " ");
  } else if (M_WORDS.test(rest)) {
    sex = "M";
    rest = rest.replace(M_WORDS, " ");
  }
  const board = boardOf(rest);
  if (sex === null && board === null) return null;
  const boards = boardsIn(rest);
  const combined = combinedBy(rest);
  const both = combined === "boards" || (combined === "word" && boards.size !== 1);
  const one = !both && boards.size === 1;
  if (both) {
    rest = rest.replace(COMBINED_BOARDS, " ").replace(BOARDS, " ").replace(COMBINED_WORDS, " ");
  } else if (board !== null) rest = rest.replace(board.match, " ");
  if (board !== null) rest = rest.replace(SYNCHRO, " ");
  const ageGroup = rest
    .replace(HEADING_NOISE, " ")
    .replace(/[^\p{L}\p{N}+./ -]+/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s./-]+|[\s./-]+$/g, "");
  // A heading of one board ends the rows of both when it names a sex, or else nothing but an age
  // group or division (`Groupe C 3m`); a note that mentions a board does not.
  const stillCombined =
    before.combined &&
    !(
      one &&
      (sex !== null ||
        ageGroup
          .replace(COMBINED_WORDS, " ")
          .replace(AGE_WORDS, " ")
          .replace(DIVISIONS, " ")
          .split(" ")
          .every((word) => word === "" || HEADING_WORD.test(word)))
    );
  if (board !== null && (ageGroup === "" || code === null)) {
    // `Mens 1 metre`, `1m`, `NOVICE 1 METRE` head a section; `Girls E 3m` heads one event.
    // `3m Combined` is a section too.
    const plain = ageGroup.replace(COMBINED_WORDS, "").trim();
    const section = /^(?:|novice|masters?|open|t[23]|tier (?:2|3|ii|iii))$/i.test(plain)
      ? both
        ? "both"
        : board.apparatus
      : null;
    return {
      sex,
      ageGroup,
      apparatus: both ? "both" : board.apparatus,
      section,
      // A note that only mentions a board (`3m scores include …`) heads nothing.
      ownBoard: one && (sex !== null || section !== null),
      combined: stillCombined,
      title,
    };
  }
  return {
    sex,
    ageGroup,
    apparatus: both ? "both" : (board?.apparatus ?? before.section),
    section: before.section,
    ownBoard: board !== null && one && sex !== null,
    combined: stillCombined,
    title,
  };
}

/**
 * The printed line as cells: split at runs of spaces and tabs, around a club in brackets. A code
 * that touches a name is split off when `clubs` holds it; null splits every one.
 */
function cellsOf(text: string, clubs: ReadonlySet<string> | null = null): string[] {
  const cells: string[] = [];
  for (const part of text.trim().split(/\s{2,}|\t|\s*[()|]\s*|\s+[–\u00ad]\s+|\s+X(?=\s|$)/)) {
    if (part === "") continue;
    let rest = part;
    // A place glued to the name by one space: `1 Anna Example`, `2. Bea Sample`, `1e Carl`.
    const lead = /^(\d{1,2}(?:st|nd|rd|th|er|re|e)?[.)]?)\s+(?=\p{L})(.*)$/iu.exec(rest);
    if (lead !== null) {
      cells.push(lead[1]);
      rest = lead[2];
    } else {
      const glued = /^(\d{1,2}[.)])(?=\p{L})(.*)$/u.exec(rest);
      if (glued !== null) {
        cells.push(glued[1]);
        rest = glued[2];
      }
    }
    // A total followed by the club, or a name followed by its total, one space apart.
    const totalFirst = /^(\d{1,3}(?:[.,]\d{1,3})?)\s+(\p{L}.*)$/u.exec(rest);
    if (totalFirst !== null && !/^(?:points?|pts\.?)$/i.test(totalFirst[2])) {
      cells.push(totalFirst[1], totalFirst[2]);
      continue;
    }
    const totalLast = /^(\p{L}.*?)\s+(\d{1,3}[.,]\d{1,3}(?:\s*(?:points?|pts\.?))?)$/u.exec(rest);
    if (totalLast !== null) cells.push(totalLast[1], totalLast[2]);
    else cells.push(rest);
  }
  // A club that touches a full-width name (`ExampleKSDC`), and a club after an age group's words;
  // an age group that ends in its sex letter is kept, to say the row has a group column.
  return cells.flatMap((cell) => {
    const glued = GLUED_CODE.exec(cell);
    // `McTEST` is a surname unless the file prints `TEST` as a club.
    if (glued !== null && (clubs === null || glued[2] === "iDive" || clubs.has(glued[2]))) {
      return [glued[1], glued[2]];
    }
    const grouped = /^(\d{1,2}\s?-\s?\d{1,2}\s?ans\b.*?)\s+(Club\b.*)$/i.exec(cell);
    if (grouped === null) return [cell];
    return GROUP_CELL.test(grouped[1]) ? [grouped[1], grouped[2]] : [grouped[2]];
  });
}

/**
 * How a file's header row orders first and last names printed in two cells; `-bare` when it has
 * no club column, so two words beside the place are always the two names.
 */
type NameOrder =
  | "first-last"
  | "last-first"
  | "first-last-bare"
  | "last-first-bare"
  | "spaced"
  | "spaced-bare"
  | "unknown";

/** Whether a line names at least two columns. */
function isHeaderRow(line: string): boolean {
  return line.split(/\s+/).filter((word) => HEADER_WORD.test(word)).length >= 2;
}

/**
 * How a line orders the names in the rows under it: by its two name columns, `unknown` for a
 * header row with one name column, null when it says nothing of names.
 */
function nameOrder(line: string, tabled = false): NameOrder | null {
  // Cells stand three spaces apart, so titles one space apart are one cell's and head one column.
  // With no club column that cell may be merged over two, so two cells stay unclear.
  const spaced = SPACED_TITLES.test(line);
  const club = CLUB_COLUMN.test(line);
  if (spaced && !(tabled && club)) return club ? "spaced" : "spaced-bare";
  const first = NAME_TITLE.exec(line)?.[1];
  if (!spaced && first !== undefined && !ONE_NAME_COLUMN.test(line)) {
    const firstName = /^(?:first|pr)/i.test(first);
    if ((firstName ? LAST_TITLE : FIRST_TITLE).test(line)) {
      const bare = CLUB_COLUMN.test(line) ? "" : "-bare";
      return firstName ? `first-last${bare}` : `last-first${bare}`;
    }
  }
  return DIVER_COLUMN.test(line) && isHeaderRow(line) ? "unknown" : null;
}

/** Which side of the total a header row puts the place column; `unknown` when it names none. */
type PlaceSide = "before" | "after" | "unknown";

/** What a file's header rows say of the columns of the rows under them. */
interface Layout {
  order: NameOrder;
  side: PlaceSide;
  /** The club column stands left of the diver's. */
  clubFirst: boolean;
  /** The codes the file prints as clubs. */
  clubs: ReadonlySet<string>;
}

/** A line read before, or without, any header row. */
const NO_HEADER: Layout = { order: "unknown", side: "unknown", clubFirst: false, clubs: NO_CLUBS };

/** The codes a file prints as clubs: in cells of their own, or in a legend (`WRD=White Rock`). */
function clubsOf(lines: readonly Line[]): ReadonlySet<string> {
  const clubs = new Set<string>();
  for (const { text } of lines) {
    for (const cell of cellsOf(undated(text), NO_CLUBS)) if (CLUB_CODE.test(cell)) clubs.add(cell);
    for (const legend of text.matchAll(CLUB_LEGEND)) clubs.add(legend[1]);
  }
  return clubs;
}

/**
 * The place among numbers that are not the total: a list can print each event's total beside the
 * sum of them (`1m 3m Cumulatif Classement`), or meet points after the total.
 */
function placeAndTotal(
  numbers: string[],
  placed: boolean,
  side: PlaceSide,
): [number[], string, summed?: boolean] | null {
  const values = numbers.map((n) => Number(n.replace(",", ".")));
  if (numbers.length >= 3) {
    const total = Math.max(...values);
    // A diver of one event prints its total twice (`45 45 1`): the place is beside the outer one.
    const at = side === "after" ? values.lastIndexOf(total) : values.indexOf(total);
    // A header row says which number is the place: the one after the total, or the row's first.
    const placeAt = side === "after" ? at + 1 : side === "before" ? 0 : null;
    const places: number[] = [];
    const parts: number[] = [];
    for (const [i, value] of values.entries()) {
      if (i === at) continue;
      if (!placed && PLACE.test(numbers[i]) && (placeAt === null || placeAt === i))
        places.push(value);
      else parts.push(value);
    }
    // A diver of one event only prints it again as the total.
    const sum = parts.reduce((all, value) => all + value, 0);
    return Math.abs(sum - total) < 0.011 ? [places, numbers[at], parts.length > 1] : null;
  }
  if (numbers.length === 2) {
    // Meet points follow the total (`229,90   16`).
    if (placed) {
      return /[.,]/.test(numbers[0]) && /^\d{1,2}$/.test(numbers[1]) ? [[], numbers[0]] : null;
    }
    // Two small whole numbers are told apart only by a header row.
    const found = numbers.filter((n) => PLACE.test(n)).length;
    const at =
      side === "before" ? 0 : side === "after" ? 1 : numbers.findIndex((n) => PLACE.test(n));
    if (found === 0 || !PLACE.test(numbers[at]) || (side === "unknown" && found === 2)) return null;
    return [[values[at]], numbers[1 - at]];
  }
  return numbers.length === 1 ? [[], numbers[0]] : null;
}

/**
 * One row: a place, a name (or first and last name in two cells), at most one club, one total,
 * and in some lists the diver's sex, age group and category. Null when the line is not exactly
 * that.
 */
function readRow(text: string, layout: Layout = NO_HEADER): Row | null {
  const { side } = layout;
  const spaced = layout.order === "spaced" || layout.order === "spaced-bare";
  const order = spaced ? "unknown" : layout.order;
  const places: number[] = [];
  const numbers: string[] = [];
  let words: string[] = [];
  let exhibition = false;
  let medal: number | null = null;
  let sex: Sex | null = null;
  let group = "";
  let category = "";
  let board: Board = null;
  let grouped = false;
  const cells = cellsOf(undated(text), layout.clubs);
  // `1 Name …`: the leading number is the place.
  if (cells.length > 1 && /^\d{1,2}$/.test(cells[0]) && /^\p{L}/u.test(cells[1])) cells[0] += ".";
  const sexed = cells.some((cell) => SEX_CELL.test(cell));
  for (const cell of cells) {
    if (IGNORED_CELL.test(cell)) continue;
    if (GROUP_CELL.test(cell)) {
      grouped = true;
      continue;
    }
    if (sexed && SEX_CELL.test(cell)) {
      // A second letter `F` is the age group.
      if (sex === null) sex = /^m/i.test(cell) ? "M" : "F";
      else group = cell.toUpperCase();
    } else if (sexed && BOARD_CELL.test(cell)) {
      const named: Board = cell.startsWith("1") ? "1m" : "3m";
      board = board === null || board === named ? named : "both";
    } else if (sexed && /^(?:[A-E]|\d{2}\s?-\s?\d{2}|\d{2}\+)$/.test(cell)) group = cell;
    else if (sexed && CATEGORY_CELL.test(cell)) category = cell;
    else if (EXHIBITION.test(cell)) exhibition = true;
    else if (ORDINAL.test(cell)) places.push(Number(ORDINAL.exec(cell)?.[1]));
    else if (TOTAL.test(cell)) numbers.push(TOTAL.exec(cell)?.[1] ?? "");
    else if (Object.hasOwn(MEDALS, cell.toLowerCase()) && words.length > 0) {
      medal = MEDALS[cell.toLowerCase()];
    } else if (/\p{L}/u.test(cell)) words.push(cell);
    else return null;
  }
  const inferred = places.length === 0;
  const scored = placeAndTotal(numbers, !inferred, side);
  if (scored === null) return null;
  places.push(...scored[0]);
  if (places.length === 0 && medal !== null) places.push(medal);
  if (places.length !== 1 || places[0] === 0) return null;
  if (words.length === 0 || words.length > 3) return null;
  // Two cells under split name columns are the two names: their club is blank.
  if (layout.clubFirst && words.length > (order === "unknown" ? 1 : 2)) {
    words = [...words.slice(1), words[0]];
  }
  // Values in two cells under titles one space apart are stored only as a whole name and a club
  // code, beside a club column, in a row that is not all capitals.
  const splitName =
    spaced &&
    words.length > 1 &&
    !(
      layout.order === "spaced" &&
      words.length === 2 &&
      /[\s,]/.test(words[0]) &&
      /\p{Ll}/u.test(words[0]) &&
      (words[1] === "iDive" || layout.clubs.has(words[1]))
    );
  const row: Row = {
    place: places[0],
    divers: [],
    club: "",
    total: Number(scored[1].replace(",", ".")),
    exhibition,
    sex,
    group,
    category,
    board,
    inferred: inferred && medal === null,
    summed: scored[2] === true,
    splitName,
    clubInName: false,
    grouped,
  };
  if (splitName) return row;
  let name = words[0];
  // Three words under a header that orders two name columns: first, last and club.
  const bare = order.endsWith("-bare");
  // With no club column, two cells are the two names; with one, three are, the club last.
  const split = order !== "unknown" && words.length === (bare ? 2 : 3) && (bare || sexed);
  // Two cells beside a club column are two names or a name and a club: a cell of two words does
  // not say which, so the row is reported.
  if (order !== "unknown" && !bare && words.length === 2 && words.some((w) => /\s/.test(w))) {
    return null;
  }
  // `Last,First` is a whole name, and a lone code beside a lone word is a club, not a last name.
  const apart =
    words.length >= 2 &&
    !/\s/.test(name) &&
    !/\s/.test(words[1]) &&
    !name.includes(",") &&
    !(order === "unknown" && words.length === 2 && CLUB_CODE.test(words[1]));
  if (split || apart) {
    // First and last name in two columns.
    name = order.startsWith("last-first")
      ? `${words[0]}, ${words[1]}`
      : order.startsWith("first-last")
        ? `${words[1]}, ${words[0]}`
        : `${words[0]} ${words[1]}`;
    words = [name, ...words.slice(2)];
  }
  let club = words[1] ?? "";
  // A full-width name leaves one space before its club: `Anna Example WRD`.
  const tight = words.length === 1 ? SPACED_CODE.exec(name) : null;
  // `iDive` is no surname. An all-capitals name ends in a surname, not a code, and so does a code
  // printed nowhere else.
  if (
    tight !== null &&
    (tight[2] === "iDive" || (/\p{Ll}/u.test(tight[1]) && layout.clubs.has(tight[2])))
  ) {
    [, name, club] = tight;
  }
  // No club is written with a number: one may be a birth year or a date in a form not listed above.
  if (/\d/.test(club)) club = "";
  if (words.length > 2 || name.length > 80 || club.length > 64 || !NAME.test(name)) return null;
  if (name.split(/\s+/).every((word) => HEADER_WORD.test(word))) return null;
  const last = name.slice(name.lastIndexOf(" ") + 1);
  row.divers = name.split(/\s*\/\s*/);
  row.club = club;
  row.clubInName =
    club === "" && (TRAILING_CODE.test(name) || (last !== name && layout.clubs.has(last)));
  return row;
}

/**
 * A row with the heading of its event, or of its block of events, printed before it on the same
 * line (`Girls E 3m   1.   Name   WR   116.35`). Null when the line is not that.
 */
function readHeadedRow(
  text: string,
  before: Heading,
  layout: Layout,
): { heading: Heading; row: Row } | null {
  const trimmed = text.trimStart();
  for (const gap of trimmed.matchAll(/\s{2,}/g)) {
    const label = trimmed.slice(0, gap.index);
    const words = label
      .replace(F_WORDS, " ")
      .replace(M_WORDS, " ")
      .split(/\s+/)
      .filter((word) => word !== "");
    if (!words.every((word) => HEADING_WORD.test(word))) continue;
    const heading = readHeading(label, before);
    if (heading === null) continue;
    const row = readRow(trimmed.slice(gap.index), layout);
    if (row !== null) return { heading, row };
  }
  return null;
}

// What a second list on the same line starts with: a placed name, a heading or a header.
const SECOND =
  /(?<=\S)\s{3,}(?=\d{1,2}[.)]?\s+\p{Lu}\p{L}|(?:(?:masters?|novice)\s)?(?:girls|boys|women|men|filles|gar[cç]ons)(?![\p{L}])|(?:nom|name)\s{2,})/giu;

/** Where a page printed in columns starts its second list; `headed` when a header row says so. */
interface Gutter {
  cut: number;
  headed: boolean;
}

// The event a table's left margin names for the rows of every table beside it.
const MARGIN_LABEL = /^\s*((?:girls|boys|women|men|filles|gar[cç]ons)\s+[A-F])(?=\s{2,}|$)/i;

/** How far from a header's column a row of that list can start. */
const HEADER_SLACK = 8;

/**
 * The column of the second list: where a header row repeats itself, else the leftmost place that
 * follows a whole row, on a page where at least three lines hold two rows. Null when the page is
 * one column.
 */
function gutter(page: readonly Line[]): Gutter | null {
  // A header row printed once per list says where the second one starts.
  let repeated = 0;
  for (const { text } of page) {
    const header =
      /^(\s*(?:(?:girls|boys|women|men|filles|gar[cç]ons)\s+[A-F]\s+)?(place|name|nom)(?![\p{L}]).*?\s{3,})\2(?![\p{L}])/iu.exec(
        text,
      );
    if (header !== null && (repeated === 0 || header[1].length < repeated)) {
      repeated = header[1].length;
    }
  }
  if (repeated > 0) return { cut: repeated, headed: true };
  const starts: number[] = [];
  for (const { text } of page) {
    for (const second of text.matchAll(SECOND)) {
      // Only after a whole row: a heading or a place column before a name is not a second list.
      if (readRow(text.slice(0, second.index)) === null) continue;
      starts.push(second.index + second[0].length);
      break;
    }
  }
  return starts.length < 3 ? null : { cut: Math.min(...starts), headed: false };
}

/** Where one line of a page in columns divides: its length when it holds the left list only. */
function divide(text: string, { cut, headed }: Gutter): number {
  if (headed) {
    // The gap whose right side starts nearest the header's column.
    let at = text.search(/\S/) >= cut - HEADER_SLACK ? 0 : text.length;
    let off = HEADER_SLACK + 1;
    for (const gap of text.matchAll(/(?<=\S)\s{2,}(?=\S)/g)) {
      const distance = Math.abs(gap.index + gap[0].length - cut);
      if (distance < off) {
        off = distance;
        at = gap.index;
      }
    }
    // A list whose rows hold almost nothing here still starts at its column.
    if (at === text.length && text.length > cut && text.slice(cut - 2, cut) === "  ") at = cut - 2;
    // A place column headed by nothing stands left of the header's column: where the left list
    // already prints its places before its names, a number that ends it is the next list's.
    const place = /(?<=\d)\s{2,}\d{1,2}[.)]?$/.exec(text.slice(0, at));
    return place !== null &&
      /^\s*\p{L}/u.test(text.slice(at)) &&
      /(?:^|\s)\d{1,2}[.)]?\s+\p{L}/u.test(text.slice(0, place.index))
      ? place.index
      : at;
  }
  // A right-hand heading can start some way left of its rows.
  const low = Math.floor(cut * 0.7);
  for (const second of text.matchAll(SECOND)) {
    if (second.index + second[0].length >= low) return second.index;
  }
  // A line that ends in no number is a pair of headings: any wide gap divides it.
  if (!/\d$/.test(text)) {
    for (const gap of text.matchAll(/(?<=\S)\s{3,}(?=\S)/g)) {
      if (gap.index + gap[0].length >= low) return gap.index;
    }
  }
  if (text.search(/\S/) >= low) return 0;
  // A row whose next list starts exactly at the cut.
  return text.length > cut && text.slice(cut - 2, cut) === "  " ? cut - 2 : text.length;
}

/** Each page as its lists side by side, left first; a one-column page is itself. */
function columnsOf(page: readonly Line[]): (readonly Line[])[] {
  const columns = gutter(page);
  if (columns === null) return [page];
  const left: Line[] = [];
  const right: Line[] = [];
  for (const line of page) {
    const { no, text } = line;
    const at = divide(text, columns);
    if (at > 0) left.push(at === text.length ? line : { ...line, text: text.slice(0, at) });
    const label = columns.headed ? MARGIN_LABEL.exec(text.slice(0, at))?.[1] : undefined;
    const rest = at < text.length ? text.slice(at) : "";
    if (label !== undefined && !F_WORDS.test(rest) && !M_WORDS.test(rest)) {
      right.push({ no, text: label });
    }
    // Padding keeps every column where the page printed it, for a third list.
    if (rest !== "") right.push({ ...line, text: " ".repeat(at) + rest });
  }
  return [left, ...columnsOf(right)];
}

// The `X` that marks a matrix column.
const MARK = /(?<=\s)X(?=\s)/;

/** Where a header row prints the columns a matrix row marks its board in. */
type BoardColumns = ReadonlyArray<readonly [number, Apparatus | null]>;

function boardColumns(line: string): BoardColumns | null {
  const one = /(?<![\p{L}\d])1M(?![\p{L}])/u.exec(line);
  const three = /(?<![\p{L}\d])3M(?![\p{L}])/u.exec(line);
  if (one === null || three === null || !/(?<![\p{L}])club(?![\p{L}])/iu.test(line)) return null;
  const columns: Array<[number, Apparatus | null]> = [
    [one.index, "1m"],
    [three.index, "3m"],
  ];
  const mix = /(?<![\p{L}])MIX(?![\p{L}])/u.exec(line);
  if (mix !== null) columns.push([mix.index, null]);
  return columns;
}

/**
 * The board of the column a matrix row marks with `X`: `both` when it marks both springboards,
 * null when it marks none, or several that do not.
 */
function markedBoard(line: string, columns: BoardColumns): Board {
  const marked: (Apparatus | null)[] = [];
  for (const { index } of line.matchAll(new RegExp(MARK, "g"))) {
    let nearest = columns[0];
    for (const column of columns) {
      if (Math.abs(column[0] - index) < Math.abs(nearest[0] - index)) nearest = column;
    }
    marked.push(nearest[1]);
  }
  if (marked.includes("1m") && marked.includes("3m")) return "both";
  return marked.length === 1 ? marked[0] : null;
}

/**
 * Whether every event's places follow its totals: a better place never has a lower total, and one
 * place is shared only by equal totals. Two events read as one fail this.
 */
export function ordered(entries: readonly BookletEntry[]): boolean {
  const ranked = entries
    .filter((entry) => entry.status === "ranked")
    .sort((a, b) => a.rank - b.rank || b.total - a.total);
  return ranked.every((entry, at) => {
    if (at === 0) return true;
    const above = ranked[at - 1];
    return entry.rank === above.rank ? entry.total === above.total : entry.total <= above.total;
  });
}

// Words that title a sheet, not a meet: a name made of these and a year alone goes on to the
// next line.
const SHEET_WORDS =
  /(?<![\p{L}])(?:team|meet|final|results?|r[eé]s[uy]?lt?ats?|novice|masters?|recreational|tier\s?(?:[1-4]|i{1,3})|20\d{2})(?![\p{L}])/giu;

/**
 * The meet's name: the first lines of the file up to a row, a board heading, a header or a date.
 * Legends (`WRD=White Rock Divers`) and bare sheet titles are left out. Empty when none is left.
 */
function readName(lines: readonly Line[]): string {
  const parts: string[] = [];
  // Whether a part holds more than a sheet title.
  let named = false;
  for (const { text } of lines) {
    const line = text
      .split(/\s{3,}/)
      .filter((part) => !part.includes("="))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (line === "") continue;
    if (readRow(text) !== null || opensEvents(line)) break;
    // A header row of the columns.
    if (
      line.split(" ").filter((word) => HEADER_WORD.test(word) || /^gender$/i.test(word)).length >= 2
    ) {
      break;
    }
    // A date ends the name; a title printed on its line is kept.
    const dated = DATE_MONTH_FIRST.exec(line) ?? DATE_DAY_FIRST.exec(line);
    if (dated !== null) {
      const beside = line.replace(dated[0], " ").replace(/^[\s,|–—-]+|[\s,|–—-]+$/g, "");
      if (!named && beside.replace(SHEET_WORDS, "").trim() !== "") parts.push(beside);
      break;
    }
    const real = line.replace(SHEET_WORDS, "").trim() !== "";
    if (real || /20\d{2}/.test(line)) parts.push(line);
    named ||= real;
    if ((named && /(?:19|20)\d{2}/.test(line)) || parts.length === 3) break;
  }
  const name = undated(parts.join(" ")).replace(/\s+/g, " ").trim();
  return name.replace(SHEET_WORDS, "").trim() === "" ? "" : name.slice(0, 200);
}

/**
 * What a header row says of the place column: its side of the total, or null for a fee table, whose
 * numbers are never places. Undefined when the line is no header row or names no place: a list can
 * leave its place column unheaded under a later header.
 */
function headerSide(line: string): PlaceSide | null | undefined {
  if (!isHeaderRow(line)) return undefined;
  if (/(?<![\p{L}])fees?(?![\p{L}])/iu.test(line)) return null;
  const place = PLACE_WORD.exec(line);
  if (place === null) return undefined;
  const score = SCORE_WORD.exec(line);
  if (score === null) return "unknown";
  return score.index < place.index ? "after" : "before";
}

/**
 * Whether a line holds what a row does: two short cells of words (a name, a club) and a number.
 * A sentence is not one. Dates are blanked first, so that a birth date does not keep a row from
 * being one.
 */
function looksLikeRow(line: string): boolean {
  let rest = line;
  for (const range of DATE_RANGES) rest = rest.replace(range, "  ");
  // A board's height (`Boys D – 1 Metre`) and a written age are not a row's number.
  const cells = cellsOf(
    undated(rest).replace(COMBINED_BOARDS, " ").replace(BOARDS, " ").replace(WRITTEN_AGE, " "),
  );
  return (
    cells.every((cell) => cell.length <= 40) &&
    cells.filter((cell) => /\p{L}{2}/u.test(cell)).length >= 2 &&
    cells.some((cell) => TOTAL.test(cell))
  );
}

/** Reads the `pdftotext -layout` text of one hand-made result list. */
export function parseResultList(text: string): ParsedBooklet {
  const pages: Line[][] = [[]];
  // The pages holding rows of cells (`\v`), a workbook's sheets: nothing above one heads its rows.
  // A document is one page, so its tables are headed as before.
  const sheets = new Set<Line[]>();
  const problems: BookletProblem[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    let rest = raw;
    while (rest.startsWith("\f")) {
      pages.push([]);
      rest = rest.slice(1);
    }
    const tabled = rest.startsWith("\v");
    if (tabled) {
      sheets.add(pages[pages.length - 1]);
      rest = rest.slice(1);
    }
    rest = rest.trimEnd();
    if (rest.length > MAX_LINE_LENGTH) {
      problems.push({ line: index + 1, reason: `line too long: ${rest.length} characters` });
    } else pages[pages.length - 1].push({ no: index + 1, text: rest, tabled });
  }
  const events: BookletEvent[] = [];
  // Per sex, board and age group: the event its next rows go to, and the heading that opened it.
  const current = new Map<string, BookletEvent>();
  const headedBy = new Map<BookletEvent, Heading>();
  let rows = 0;
  // Rows read and not stored, each with a problem line of its own or of its heading.
  let leftOut = 0;
  let unread = 0;
  // Headings with rows and no sex, by title: the first such row's line.
  const unsexed = new Map<string, number>();
  // Per column: a heading carries over to the next page's same column.
  const headings: Heading[] = [];
  let division = "";
  let columns: BoardColumns | null = null;
  // The last header row titled a column for each springboard, or a combined total.
  let combinedColumns: "boards" | "word" | null = null;
  const all = pages.flat();
  const clubs = clubsOf(all);
  // As with the place column below, the first header row that titles names stands for the rows
  // above it.
  let order: NameOrder = "unknown";
  for (const { text: line, tabled } of all) {
    const named = nameOrder(line, tabled);
    if (named === null) continue;
    order = named;
    break;
  }
  // Without a column named for places, a bare number beside a total can be a fee or a count.
  // Until a header row is met, the first one that names places stands for the rows above it.
  let side: PlaceSide | null = null;
  let clubFirst = false;
  for (const { text: line } of all) {
    side = headerSide(line) ?? null;
    if (side !== null) break;
  }
  for (const page of pages) {
    if (sheets.has(page)) {
      headings.length = 0;
      division = "";
      columns = null;
      combinedColumns = null;
    }
    for (const [column, lines] of columnsOf(page).entries()) {
      let heading = headings[column] ?? headings[0] ?? NO_HEADING;
      for (const { no, text: printed, tabled } of lines) {
        const line = undated(printed);
        if (line.trim() === "") continue;
        columns = boardColumns(line) ?? columns;
        const header = headerSide(line);
        if (header !== undefined) side = header;
        order = nameOrder(line, tabled) ?? order;
        if (isHeaderRow(line)) combinedColumns = combinedBy(line);
        const diverAt = DIVER_COLUMN.exec(line)?.index;
        const clubAt = CLUB_COLUMN.exec(line)?.index;
        if (diverAt !== undefined && clubAt !== undefined && isHeaderRow(line)) {
          clubFirst = clubAt < diverAt;
        }
        const layout: Layout = { order, side: side ?? "unknown", clubFirst, clubs };
        let row = readRow(line, layout);
        // Under name titles one space apart, a heading before a row reads as one more name cell.
        if (row === null || row.splitName) {
          const headed = readHeadedRow(line, heading, layout);
          if (headed !== null) {
            ({ row, heading } = headed);
            if (heading.ownBoard) combinedColumns = null;
          } else if (row === null) {
            const trimmed = line.trim();
            if (COMBINED_LINE.test(trimmed)) {
              heading = { ...heading, combined: true };
              continue;
            }
            // A line shaped like a row is never taken for a heading. Whole totals print no
            // decimal, and such a row must not go missing unsaid; only a decimal counts against
            // the file, as entry sheets are full of the rest.
            const sexed =
              heading.sex !== null ||
              F_WORDS.test(line) ||
              M_WORDS.test(line) ||
              X_WORDS.test(line) ||
              cellsOf(line).some((cell) => SEX_CELL.test(cell));
            if (sexed && looksLikeRow(printed)) {
              if (DECIMAL.test(line)) unread++;
              problems.push({ line: no, reason: "unrecognized line" });
              continue;
            }
            // A line with two divisions and other words is a title, not a division.
            const labels = line.match(DIVISIONS);
            const label =
              labels !== null &&
              (labels.length === 1 || !NAMES_MORE.test(line.replace(DIVISIONS, "")))
                ? labels.join(" ").replace(/\s+/g, " ")
                : null;
            const next = readHeading(line, heading);
            if (next !== null) {
              heading = next;
              // The columns of an earlier table head nothing under a heading of one board.
              if (next.ownBoard) combinedColumns = null;
              // A heading that names its own age group too keeps the division to itself.
              // One that repeats its section's division leaves it standing.
              if (labels !== null && label?.toLowerCase() !== division.toLowerCase()) {
                const own = NAMES_MORE.test(next.ageGroup.replace(DIVISIONS, ""));
                division = label === null || own ? "" : label;
              }
            } else if (DECIMAL.test(line)) {
              unread++;
              problems.push({ line: no, reason: "unrecognized line" });
            } else if (label !== null && trimmed.length <= 60) {
              division = label;
              heading = { ...NO_HEADING, combined: heading.combined };
            } else if (heading.sex !== null && SUBHEADING.test(trimmed)) {
              heading = { ...heading, ageGroup: trimmed, title: `${heading.title} ${trimmed}` };
            }
            continue;
          }
        }
        if (row.inferred && side === null) {
          unread++;
          problems.push({ line: no, reason: "no column names the place" });
          continue;
        }
        const sex = row.sex ?? heading.sex;
        // A matrix row marks its own board; its header names them all. A row with no sex of its own
        // has its mark read only under that header, with a heading that gives the sex.
        const matrix = row.sex !== null || (combinedColumns === "boards" && heading.sex !== null);
        const marked = matrix && columns !== null && MARK.test(line) ? columns : null;
        const apparatus =
          row.board ?? (marked !== null ? markedBoard(line, marked) : heading.apparatus);
        // The row marks no board of its own, and its own heading names the one it is on.
        const boardNamed = heading.ownBoard && marked === null && row.board === null;
        // What could be another board's, or name another diver, is reported and not stored.
        if (
          apparatus === "both" ||
          (row.summed && !boardNamed) ||
          (marked === null &&
            row.board === null &&
            (heading.combined ||
              combinedColumns === "boards" ||
              (combinedColumns === "word" && !boardNamed)))
        ) {
          leftOut++;
          problems.push({ line: no, reason: "combined 1m and 3m result" });
          continue;
        }
        if (row.splitName) {
          leftOut++;
          problems.push({ line: no, reason: "name columns unclear" });
          continue;
        }
        if (sex === null) {
          // A mixed fun dive or open list: its rows are read and left out, as a booklet's are.
          leftOut++;
          if (!unsexed.has(heading.title)) unsexed.set(heading.title, no);
          continue;
        }
        rows++;
        if (row.clubInName) problems.push({ line: no, reason: "club may be part of the name" });
        // A row that prints its sex may leave the age group to its heading.
        // A heading of both sexes, or a mixed one, gives its age group to either.
        const shared = heading.sex === null || heading.sex === "X" || heading.sex === row.sex;
        const inherited = shared ? heading.ageGroup : "";
        const named = row.sex === null ? heading.ageGroup : row.group || inherited;
        const part = row.category === "" ? division : row.category;
        const ageGroup = named.toLowerCase().includes(part.toLowerCase())
          ? named
          : `${named} ${part}`.trim();
        const key = `${sex}\n${apparatus}\n${ageGroup.toLowerCase()}`;
        // A list with a group column that prints a diver twice on one board has mislabelled one of
        // its tables: the later row is not stored.
        if (
          row.grouped &&
          events.some(
            (other) =>
              `${other.sex}\n${other.apparatus}\n${other.ageGroup.toLowerCase()}` === key &&
              other.entries.some((e) => e.divers.join() === row.divers.join()),
          )
        ) {
          rows--;
          leftOut++;
          problems.push({ line: no, reason: "diver listed twice on one board" });
          continue;
        }
        let event = current.get(key);
        // A heading printed again that restarts at first place is another event (a second region).
        if (
          event === undefined ||
          (row.place === 1 &&
            headedBy.get(event) !== heading &&
            event.entries.some((entry) => entry.rank === 1 && entry.total !== row.total))
        ) {
          event = {
            line: no,
            title: row.sex === null ? heading.title : `${sex} ${ageGroup}`,
            sex,
            ageGroup,
            apparatus,
            round: null,
            judges: null,
            entries: [],
          };
          current.set(key, event);
          headedBy.set(event, heading);
          events.push(event);
        }
        event.entries.push({
          line: no,
          rank: row.place,
          status: row.exhibition ? "exhibition" : "ranked",
          divers: row.divers,
          group: named,
          club: row.club,
          total: row.total,
          carriedTotal: 0,
          dives: [],
        });
      }
      headings[column] = heading;
    }
  }
  const meet: BookletMeet = { name: readName(all), venue: "", ...readDates(all) };
  for (const line of unsexed.values()) {
    problems.push({ line, reason: "event heading names no sex" });
  }
  if (meet.name === "" || rows === 0 || unread * 10 > rows * MAX_UNREAD_PER_TEN) {
    // Not plainly a list: nothing is said of it, unless it is one whose rows were left out.
    const listed = leftOut > 0 && unread * 10 <= (rows + leftOut) * MAX_UNREAD_PER_TEN;
    return { meet, events: [], problems: listed ? problems : [] };
  }
  for (const event of events) {
    if (!ordered(event.entries)) {
      problems.push({ line: event.line, reason: "places do not follow totals" });
    }
  }
  return { meet, events, problems };
}
