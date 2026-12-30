import { describe, expect, test } from "bun:test";
import type { BookletEvent, ParsedBooklet } from "../src/domain/types.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";
import { parseRoundTotals } from "../src/parsers/round-totals.ts";

// The layout of published meet summaries with a column for each round; every name and score is
// made up.

const TITLE = `2004 Sample Grand Prix
Sampletown
Date: 2004-03-18-->2004-03-21`;

const THREE = `   Rank   Name                 Country    Preliminaries    Total    Semi-Finals    Total     Finals      Total`;

const read = (body: string, title = TITLE): ParsedBooklet => {
  const booklet = parseRoundTotals(`${title}\n${body}`);
  if (booklet === null) throw new Error("not read as a summary by rounds");
  return booklet;
};
const rows = (event: BookletEvent) =>
  event.entries.map((e) => [e.rank, e.divers.join(" / "), e.club, e.total, e.carriedTotal]);
const reasons = (booklet: ParsedBooklet) => booklet.problems.map((p) => p.reason);

describe("summaries with a column for each round", () => {
  test("stores each round with its own total and place, and what a total carries", () => {
    const booklet = read(`MEN 3M
${THREE}
   1.     EXAMPLE,ADAM         AAA          300.00   300.00[2]   200.00[1]   500.00[2]   400.00[1]   600.00[1]
   2.     SAMPLE,BEN           BBB          310.00   310.00[1]   195.00[2]   505.00[1]   390.00[2]   585.00[2]
   3.     MADEUP,CARL          CCC          290.00   290.00[3]   150.00[3]   440.00[3]`);

    expect(booklet.meet).toEqual({
      name: "2004 Sample Grand Prix",
      venue: "Sampletown",
      startDate: "2004-03-18",
      endDate: "2004-03-21",
    });
    expect(booklet.problems).toEqual([]);
    expect(booklet.events.map((e) => [e.sex, e.apparatus, e.ageGroup, e.round])).toEqual([
      ["M", "3m", "", "prelim"],
      ["M", "3m", "", "semi"],
      ["M", "3m", "", "final"],
    ]);
    expect(rows(booklet.events[0])).toEqual([
      [2, "EXAMPLE, ADAM", "AAA", 300, 0],
      [1, "SAMPLE, BEN", "BBB", 310, 0],
      [3, "MADEUP, CARL", "CCC", 290, 0],
    ]);
    // The semi total carries the preliminary; the final total carries the semi alone.
    expect(rows(booklet.events[2])).toEqual([
      [1, "EXAMPLE, ADAM", "AAA", 600, 200],
      [2, "SAMPLE, BEN", "BBB", 585, 195],
    ]);
  });

  test("leaves out a row whose round scores do not add up to a total", () => {
    const booklet = read(`Boys – C Group 1m
   Rank   Name              Club     Preliminaries       Total      Finals       Total
   1.     EXAMPLE,ADAM      AAA             200.10    200.10[1]   150.20[1]   350.30[1]
   2.     SAMPLE,BEN        BBB             190.00    190.00[2]   140.00[2]  1330.00[2]`);

    expect(booklet.events.map((e) => [e.ageGroup, e.entries.length])).toEqual([
      ["C", 1],
      ["C", 1],
    ]);
    expect(booklet.problems).toEqual([
      { line: 7, reason: "round scores do not add up to the total" },
    ]);
  });

  test("goes on with a table over a page break, and takes no other event's rows", () => {
    const booklet = read(`Women 10m
   Rank   Name              Country     Finals       Total
   1.     EXAMPLE,ANNA      AAA         300.00    300.00[1]
\f${TITLE}
   2.     SAMPLE,BEA        BBB         280.00    280.00[2]
\f${TITLE}
   1.     MADEUP,CLEO       CCC         270.00    270.00[1]`);

    expect(booklet.events).toHaveLength(1);
    expect(booklet.events[0].entries.map((e) => e.divers[0])).toEqual([
      "EXAMPLE, ANNA",
      "SAMPLE, BEA",
    ]);
    expect(reasons(booklet)).toEqual(["row under no table that can be read"]);
  });

  test("goes on with a table whose header is printed again, and drops one printed twice", () => {
    const table = (rows: string) => `Women 10m
   Rank   Name              Country     Finals       Total
${rows}`;
    const first = `   1.     EXAMPLE,ANNA      AAA         300.00    300.00[1]`;
    const second = `   2.     SAMPLE,BEA        BBB         280.00    280.00[2]`;

    const continued = read(`${table(first)}\n\f${TITLE}\n${table(second)}`);
    expect(continued.problems).toEqual([]);
    expect(continued.events.map((e) => e.entries.map((entry) => entry.rank))).toEqual([[1, 2]]);

    const twice = read(
      `${table(`${first}\n${second}`)}\n\f${TITLE}\n${table(`${first}\n${second}`)}`,
    );
    expect(twice.events).toHaveLength(1);
    expect(reasons(twice)).toEqual(["event printed twice"]);
  });

  test("reads a synchro pair only under a heading that says synchro", () => {
    const table = `   Rank   Name                               Country     Synchro     Total
   1.     EXAMPLE;SAMPLE,ADAM;BEN            AAA          410.10    410.10
   2.     MADEUP;INVENTED,CARL;DAN           BBB;CCC      400.00    400.00`;
    const synchro = read(`Men 3m Synchro\n${table}`);
    expect(synchro.events.map((e) => [e.apparatus, e.round])).toEqual([["synchro_3m", null]]);
    expect(rows(synchro.events[0])).toEqual([
      [1, "EXAMPLE, ADAM / SAMPLE, BEN", "AAA", 410.1, 0],
      [2, "MADEUP, CARL / INVENTED, DAN", "", 400, 0],
    ]);

    const unsaid = read(`Men 3m\n${table}`);
    expect(unsaid.events).toEqual([]);
    expect(reasons(unsaid)).toEqual(["synchro columns under another event"]);
  });

  test("stores nothing from a table that prints no totals", () => {
    const booklet = read(`Men 1m
   Rank   Name             Country    Preliminaries      Semi-A      Semi-B     Finals
   1.     EXAMPLE,ADAM     AAA          430.32[2]                   439.62[1]   458.58
   2.     SAMPLE,BEN       BBB          446.10[1]     441.06[1]                 445.74`);

    expect(booklet.events).toEqual([]);
    expect(reasons(booklet)).toEqual(["the table prints no totals to check its scores against"]);
  });

  test("reads a column title wrapped over the header row as the semi-final", () => {
    const booklet = read(`WOMEN 3M
                                                                Semi-
   Rank   Name             Club     Preliminaries     Total     Finals      Total     Finals     Total
   1.     EXAMPLE,ANNA     AAA             300.00  300.00[1]  200.00[1]  500.00[1]  310.00[1]  510.00[1]`);

    expect(booklet.events.map((e) => [e.round, e.entries[0].total])).toEqual([
      ["prelim", 300],
      ["semi", 500],
      ["final", 510],
    ]);
  });

  test("leaves out rows it cannot tell whole", () => {
    const booklet = read(`MEN 1M
   Rank   Name                       Club                 Preliminaries       Total
   1.     EXAMPLE,ADAM               AAA                         300.00    300.00[1]
                                     LONG NAMED
   2.     SAMPLE,BEN                 DIVING CLUB                 290.00    290.00[2]
   3.     MADEUP-INVENTED,CARL CCC                               280.00    280.00[3]
   4.     NOBODY,DAN                 DDD               -600.00    270.00[4]
   5.     ABSENT,EMIL                EEE                           0.00      0.00[5]`);

    expect(booklet.events[0].entries.map((e) => e.divers[0])).toEqual(["EXAMPLE, ADAM"]);
    expect(reasons(booklet)).toEqual([
      "name or club printed over two lines",
      "name and club not told apart",
      "name and club not told apart",
      "row has a total of zero",
    ]);
  });

  test("stores no table whose rows do not say which rounds they reached", () => {
    const booklet = read(`Men 3m
${THREE}
   1.     EXAMPLE,ADAM         AAA          300.00   300.00[1]   400.00[1]   700.00[1]`);

    expect(booklet.events).toEqual([]);
    expect(reasons(booklet)).toEqual(["no row says which round the totals belong to"]);
  });

  test("says when the title names another year than its dates", () => {
    const booklet = read(
      `Men 3m
   Rank   Name              Country     Finals       Total
   1.     EXAMPLE,ADAM      AAA         300.00    300.00[1]`,
      TITLE.replace("2004 Sample", "2007 Sample"),
    );

    expect(booklet.events).toHaveLength(1);
    expect(reasons(booklet)).toEqual(["the meet name's year is not the year of its dates"]);
  });

  test("wants an age group in a heading of a meet that has age groups", () => {
    const booklet = read(
      `Men 3m
   Rank   Name              Country     Finals       Total
   1.     EXAMPLE,ADAM      AAA         300.00    300.00[1]`,
      TITLE.replace("Grand Prix", "Junior Championships"),
    );

    expect(booklet.events).toEqual([]);
    expect(reasons(booklet)).toEqual(["event heading names no age group"]);
  });

  test("is the reader of such a file, and of no file without its dated title", () => {
    const table = `Men 3m
   Rank   Name              Country     Finals       Total
   1.     EXAMPLE,ADAM      AAA         300.00    300.00[1]`;

    expect(parseBooklet(`${TITLE}\n${table}`).events.map((e) => e.round)).toEqual(["final"]);
    expect(parseRoundTotals(`2004 Sample Grand Prix\n${table}`)).toBeNull();
  });
});
