import { describe, expect, test } from "bun:test";
import type { BookletEvent, ParsedBooklet } from "../src/domain/types.ts";
import { SHEET_NOTE } from "../src/parsers/dive-sheet.ts";
import { parseDiveSheets } from "../src/parsers/dive-sheets.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";

// Made-up pages in the layouts of the published ones: every name, meet and mark is invented.
const fixture = (name: string) =>
  Bun.file(`${import.meta.dir}/fixtures/dive-sheets-${name}.txt`).text();

const rows = (event: BookletEvent) =>
  event.entries.map((e) => [e.rank, e.divers.join(" / "), e.club, e.total, e.dives.length]);
const events = (booklet: ParsedBooklet) =>
  booklet.events.map((e) => [e.sex, e.apparatus, e.round, e.judges, e.entries.length]);
/** The parse problems other than the note every meet of these readers carries. */
const refusals = (booklet: ParsedBooklet) =>
  booklet.problems.map((p) => p.reason).filter((reason) => reason !== SHEET_NOTE);

const read = (text: string): ParsedBooklet => {
  const booklet = parseDiveSheets(text);
  if (booklet === null) throw new Error("not read as dive-by-dive pages");
  return booklet;
};

describe("championship timing books", () => {
  test("stores each dive of the detailed results, individual and synchro", async () => {
    const booklet = parseBooklet(await fixture("timing-book"));

    expect(booklet.meet).toEqual({
      name: "Sample Diving World Series 2015",
      venue: "Sampleford, AAA",
      startDate: "2015-05-01",
      endDate: "2015-05-02",
    });
    expect(events(booklet)).toEqual([
      ["M", "3m", "final", 7, 3],
      ["M", "synchro_10m", "final", 9, 3],
    ]);
    expect(rows(booklet.events[0])[0]).toEqual([1, "PLUMWOOD, Arvid", "AAA", 529.35, 6]);
    expect(rows(booklet.events[1])[0]).toEqual([
      1,
      "VANTREE, Ilo / OAKHELM, Pim",
      "CCC",
      467.46,
      6,
    ]);
    expect(booklet.events[0].entries[0].dives[0]).toMatchObject({
      code: "407C",
      dd: 3.4,
      scores: [8.5, 8, 9, 8.5, 8.5, 8.5, 9],
      points: 86.7,
      runningTotal: 86.7,
      check: "ok",
    });
    expect(refusals(booklet)).toEqual([]);
    // A parse problem holds the meet from every publish step: it waits for the owner.
    expect(booklet.problems.map((p) => p.reason)).toEqual([SHEET_NOTE]);
  });

  test("leaves out a row whose dive points do not add up to its running total", async () => {
    const text = (await fixture("timing-book")).replace("178.50", "179.50");
    const booklet = read(text);

    expect(rows(booklet.events[0]).map((row) => row[1])).toEqual([
      "QUILLFEN, Bastian",
      "ZEPHRIN, Olo",
    ]);
    expect(refusals(booklet)).toEqual(["dive points do not add up to the total"]);
  });

  test("takes a running total cut to one decimal, but not one further off", async () => {
    const text = await fixture("timing-book");
    const cut = read(text.replace("267.75", " 267.7"));
    const off = read(text.replace("267.75", " 267.6"));

    expect(cut.events[0].entries[0].dives[2].runningTotal).toBe(267.75);
    expect(refusals(cut)).toEqual([]);
    expect(refusals(off)).toEqual(["dive points do not add up to the total"]);
  });

  test("leaves out a row the results page totals differently", async () => {
    const text = (await fixture("timing-book")).replace("476.35     53.00", "466.35     53.00");
    const booklet = read(text);

    expect(rows(booklet.events[0]).map((row) => row[1])).toEqual([
      "PLUMWOOD, Arvid",
      "ZEPHRIN, Olo",
    ]);
    expect(refusals(booklet)).toEqual(["ranking page does not print this rank and total"]);
  });

  test("stores nothing of an event whose heading names no board", async () => {
    const text = (await fixture("timing-book")).replaceAll("Men's 3m Springboard", "Men's Event");
    const booklet = read(text);

    expect(booklet.events.map((e) => e.apparatus)).toEqual(["synchro_10m"]);
  });
});

describe("DiveMeets reports", () => {
  test("stores each dive under the entry's printed total", async () => {
    const booklet = read(await fixture("divemeets"));

    expect(booklet.meet).toMatchObject({ name: "2011 Sample Diving Grand Prix" });
    expect([booklet.meet.startDate, booklet.meet.endDate]).toEqual(["2011-05-05", "2011-05-08"]);
    expect(events(booklet)).toEqual([["F", "3m", "prelim", 7, 3]]);
    expect(rows(booklet.events[0])).toEqual([
      [1, "PLUM, Ada", "CCC", 380.5, 5],
      [2, "FERNSBY, Nell M", "BBB", 329.2, 5],
      [3, "DUNMERE, Ottilie M", "BBB", 292.85, 5],
    ]);
  });

  test("leaves out a row whose printed total or name cannot be trusted", async () => {
    const text = (await fixture("divemeets"))
      .replace("1     380.50", "1     390.50")
      .replace("Nell M FERNSBY", "Nell Fernsby");
    const booklet = read(text);

    expect(rows(booklet.events[0]).map((row) => row[1])).toEqual(["DUNMERE, Ottilie M"]);
    expect(refusals(booklet)).toEqual([
      "dive points do not add up to the total: 380.50 against 390.50",
      "surname and first name not told apart",
    ]);
  });
});

describe("WinDive reports", () => {
  test("stores the rows that agree with the report and leaves out a short one", async () => {
    const booklet = read(await fixture("windive"));

    expect(booklet.meet).toEqual({
      name: "7th Sample Divers Day",
      venue: "Sampleton",
      startDate: "2010-02-26",
      endDate: "2010-02-28",
    });
    expect(events(booklet)).toEqual([["M", "3m", "prelim", 5, 2]]);
    expect(rows(booklet.events[0])).toEqual([
      [1, "PLUMWOOD, Arvid", "CCC", 498, 6],
      [2, "QUILLFEN, Bastian", "BBB", 431.8, 6],
    ]);
    // The third entry is cut off after three of its six dives.
    expect(refusals(booklet)).toEqual(["row has fewer dives than others of its event"]);
  });

  test("leaves out a row whose points do not follow from five marks", async () => {
    const text = (await fixture("windive")).replace(
      "8.5   8.0   9.0   9.0   8.0",
      "5.5   8.0   9.0   9.0   8.0",
    );
    const booklet = read(text);

    expect(rows(booklet.events[0]).map((row) => row[1])).toEqual(["QUILLFEN, Bastian"]);
    expect(refusals(booklet)).toContain("dive points do not follow from its marks and difficulty");
  });

  test("takes the marks of a dive flagged `x` as they stand", async () => {
    const text = (await fixture("windive")).replace("       72.00", " x     72.00");
    const booklet = read(text);

    expect(booklet.events[0].entries[0].dives[1]).toMatchObject({ points: 72, penalty: 0 });
    expect(booklet.events[0].entries).toHaveLength(2);
  });
});

describe("DiveRecorder reports", () => {
  test("stores each dive and agrees every total with the rankings", async () => {
    const booklet = read(await fixture("diverecorder"));

    expect(booklet.meet).toEqual({
      name: "Sample Diving World Series 2011",
      venue: "Sampletown, AAA",
      startDate: "2011-04-15",
      endDate: "2011-04-16",
    });
    expect(events(booklet)).toEqual([["M", "3m", "final", 7, 3]]);
    expect(rows(booklet.events[0])[0]).toEqual([1, "PLUMWOOD, Arvid", "CCC", 522, 6]);
    expect(refusals(booklet)).toEqual([]);
  });

  // The layout of a junior report, whose finals carry preliminary dives.
  const junior = (heading: string, carried: string) => `Sample Junior Championships
Sampletown
22 July 2018 ~ 29 July 2018
Detailed Results
${heading}, Preliminary
    Dive                                        Height DD     J1    J2    J3    J4    J5    Total  Points  Score
1          SAMPLE Adam (2001) -- Canada
 101B Forward Dive                                  1   1.3    5.0   5.0   5.0   5.0   5.0    15.0   19.50   19.50
 201B Back Dive                                     1   1.6    5.0   5.0   5.0   5.0   5.0    15.0   24.00   43.50
${heading}, Final
    Dive                                        Height DD     J1    J2    J3    J4    J5    Total  Points  Score
1          SAMPLE Adam (2001) -- Canada
 301B Reverse Dive                                  1   2.0    6.0   6.0   6.0   6.0   6.0    18.0   36.00   ${carried}
`;

  test("adds the preliminary dives a final's running total starts from", () => {
    const booklet = read(junior("A Boys 1 m", "55.50"));
    const final = booklet.events.find((e) => e.round === "final");

    expect(booklet.events.map((e) => e.ageGroup)).toEqual(["A", "A"]);
    expect(final?.entries[0]).toMatchObject({ total: 55.5, carriedTotal: 19.5 });
    expect(refusals(booklet)).toEqual([]);
  });

  test("leaves out a final whose total starts from points no earlier round made", () => {
    const booklet = read(junior("A Boys 1 m", "60.00"));

    expect(booklet.events.map((e) => e.round)).toEqual(["prelim"]);
    expect(refusals(booklet)).toEqual(["dive points do not add up to the total"]);
  });

  test("stores nothing of a junior meet's event that names no age group", () => {
    const booklet = read(junior("Mens 1 m", "55.50"));

    expect(booklet.events).toEqual([]);
    expect(refusals(booklet)).toEqual([
      "event heading names no age group",
      "event heading names no age group",
    ]);
  });

  test("stores nothing of a girls' event that names no age group, whatever the meet", () => {
    const text = junior("Girls 1 m", "55.50").replace("Junior Championships", "Diving Meet");
    const booklet = read(text);

    expect(booklet.events).toEqual([]);
    expect(refusals(booklet)).toEqual([
      "event heading names no age group",
      "event heading names no age group",
    ]);
  });

  test("stores nothing of a file that holds two meets", () => {
    const first = junior("A Boys 1 m", "55.50");
    const booklet = read(`${first}\f${first.replace("Sample Junior", "Other Junior")}`);

    expect(booklet.events).toEqual([]);
    expect(refusals(booklet)).toEqual(["a second meet in the file"]);
  });

  test("stores a pair from two countries with no club and each diver's code", () => {
    const booklet = read(`Sample Diving Meet
Sampletown
22 July 2018 ~ 23 July 2018
Detailed Results
Mens 3m Synchro Final
    Dive                                        Height DD     J1    J2    J3    J4    J5    J6    J7    Total  Points  Score
1          SAMPLE Adam -- AAA
           SAMPLE Bert -- BBB
101301B                                            3   2.0    8.0   8.0   8.0   8.0   8.0   8.0   8.0    40.0   48.00   48.00
 201B                                              3   2.0    9.0   8.0   7.0   6.0   7.0   8.0   5.0   6.0   7.0   8.0   9.0    36.0   43.20   91.20
`);

    // The second dive is by 11 judges: the middle mark of each diver's three, three of the last five.
    expect(rows(booklet.events[0])).toEqual([[1, "SAMPLE, Adam / SAMPLE, Bert", "", 91.2, 2]]);
    expect(booklet.events[0].entries[0].dives.map((dive) => dive.code)).toEqual([
      "101B/301B",
      "201B",
    ]);
  });
});
