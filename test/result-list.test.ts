import { describe, expect, test } from "bun:test";
import type { BookletEvent } from "../src/domain/types.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";
import { parseResultList } from "../src/parsers/result-list.ts";

// Layouts of published hand-made result lists; every name and total is made up.

const rows = (event: BookletEvent) =>
  event.entries.map((e) => [e.rank, e.divers.join(" / "), e.club, e.total]);
const heads = (events: BookletEvent[]) => events.map((e) => [e.sex, e.apparatus, e.ageGroup]);

describe("hand-made result lists", () => {
  test("reads headings, places, clubs, totals with a decimal comma and the printed dates", () => {
    const booklet = parseResultList(`
        2003 SAMPLE SUMMER CHAMPIONSHIPS
              MAY 23 TO MAY 25, 2003
                   Girls E - 3 Metre
Place Name                        Team           Score
  1   ANNA EXAMPLE                WHITE ROCK     229,90   16
  2   BEA SAMPLE                  BOARDWORKS     220,40   14
                   Mens 1 metre
M 75-79
                    1 Carl Invented        N. Somewhere          188.9
                    2 Dan Madeup           Elsewhere             131.5
`);

    expect(booklet.meet).toEqual({
      name: "2003 SAMPLE SUMMER CHAMPIONSHIPS",
      venue: "",
      startDate: "2003-05-23",
      endDate: "2003-05-25",
    });
    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([
      ["F", "3m", "E"],
      ["M", "1m", "75-79"],
    ]);
    expect(rows(booklet.events[0])).toEqual([
      [1, "ANNA EXAMPLE", "WHITE ROCK", 229.9],
      [2, "BEA SAMPLE", "BOARDWORKS", 220.4],
    ]);
    expect(rows(booklet.events[1])[0]).toEqual([1, "Carl Invented", "N. Somewhere", 188.9]);
  });

  test("reads a heading printed before its first row, and columns in another order", () => {
    const booklet = parseResultList(`
2014 Sample Winter Provincials
Tier 2 Results
Event          Place Name               Club    Score

Girls E 3m   1.     Anna Example        WR      116.35
             2.     Bea Sample          WR      106.05

Girls D 3m   1.     Cleo Invented       WR      152.40

Name                         Place          Club    Points
Boys D 1m
Carl Madeup                      1      NSD       195.1
`);

    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([
      ["F", "3m", "E Tier 2"],
      ["F", "3m", "D Tier 2"],
      ["M", "1m", "D Tier 2"],
    ]);
    expect(rows(booklet.events[2])).toEqual([[1, "Carl Madeup", "NSD", 195.1]]);
  });

  test("reads side-by-side lists one column at a time", () => {
    const booklet = parseResultList(`
Sample Memorial Meet
Girls E - 1 metre                                Girls E - 3 metre
         1 Anna Example      iDive      132.4            1 Bea Sample        WRD        120.5
         2 Bea Sample        KGTC      131.55            2 Cleo Invented     WRD        113.6
         3 Cleo Invented     WRD       119.95            3 Anna Example      iDive        112
`);

    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "E"],
      ["F", "3m", "E"],
    ]);
    expect(rows(booklet.events[1]).map((r) => r[1])).toEqual([
      "Bea Sample",
      "Cleo Invented",
      "Anna Example",
    ]);
  });

  test("splits tables where their header row repeats, with places headed by nothing", () => {
    const booklet = parseResultList(`
Sample Spring Invitational 2015
              1m                                             3m
Girls F       Name                    Club      Score        Name                    Club      Score
          1   Anna Example            FVD       114          1   Bea Sample          FVD       85
          2   Bea Sample              FVD       86                                         
          3   Cleo Invented           WRD       83           2   Anna Example        FVD       60
`);

    // The list names no place column, so only places that stand before a name are read.
    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "F"],
      ["F", "3m", "F"],
    ]);
    expect(rows(booklet.events[1])).toEqual([
      [1, "Bea Sample", "FVD", 85],
      [2, "Anna Example", "FVD", 60],
    ]);
  });

  test("reads rows that print the diver's sex, age group and marked board", () => {
    const booklet = parseResultList(`
Sample Cane 2024

 Divers First Name    Divers Last Name      M/F   Age Group      Club     Event   MIX   1M   3M     Results   Place
Anna                 Example             Female   A           FVD       NOVICE           X          161.5         2
Bea                  Sample              Female   A           NSD       NOVICE           X          270.25        1
Anna                 Example             Female   A           FVD       NOVICE                X     190.35        1
`);

    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "A NOVICE"],
      ["F", "3m", "A NOVICE"],
    ]);
    expect(rows(booklet.events[0])).toEqual([
      [2, "Example, Anna", "FVD", 161.5],
      [1, "Sample, Bea", "NSD", 270.25],
    ]);
  });

  test("stores no total of both springboards, by its heading, its columns or its sum", () => {
    for (const combined of [
      `                     Filles 1m et 3m
Nom         Prénom      1m         3m      Cumulatif Classement
Example     Anna       224,9      246,3        471,2        1`,
      `Girls E 1m-3m
Place Name              Club      Score
1     Anna Example      KEL       222.0`,
      `Girls E 1m-3m
  1   Anna Example      KEL       222.0`,
      `Girls E  Name              Club     1m       3m       Total    Place
         Anna Example      KEL      101.5    120.5    222      1`,
      `Girls E
Name              Club     1m       3m       Total    Place
Anna Example      KEL               222      222      1`,
      `Girls E Combined
  1   Anna Example      KEL       222.0`,
      `Girls E
  1   Anna Example      KEL       101.5     120.5     222.0`,
    ]) {
      const booklet = parseResultList(`
Sample Regional Final 2024
Girls C 3m
Place Name              Club      Score
1     Bea Sample        KEL       201.5
${combined}
`);

      expect(heads(booklet.events)).toEqual([["F", "3m", "C"]]);
      expect(rows(booklet.events[0])).toEqual([[1, "Bea Sample", "KEL", 201.5]]);
      expect(booklet.problems.map((p) => p.reason)).toEqual(["combined 1m and 3m result"]);
    }
  });

  test("reports a row it cannot read and places that do not follow the totals", () => {
    const listed = Array.from(
      { length: 20 },
      (_, i) => `  ${i + 1}   Diver Number${"abcdefghijklmnopqrst"[i]}      Club     ${300 - i}.50`,
    );
    const booklet = parseResultList(
      [
        "Sample Invitational 2019",
        "Girls C - 3 metre",
        ...listed,
        "      Anna Unplaced      Club     101.50",
        "Boys C - 3 metre",
        "  1   Carl Invented      Club     100.50",
        "  2   Dan Madeup         Club     200.50",
      ].join("\n"),
    );

    expect(booklet.problems).toEqual([
      { line: 23, reason: "unrecognized line" },
      { line: 25, reason: "places do not follow totals" },
    ]);
  });

  test("takes the place from the column the header names, for small whole totals too", () => {
    const booklet = parseResultList(`
Sample Riptech 2019
Girls E 1m
Name                 Club      Score    Place
Anna Example         RIP       60       1
Bea Sample           KEL       45       4
Cleo Invented        KEL       3        5
Dana Madeup          KEL       2
`);

    expect(rows(booklet.events[0])).toEqual([
      [1, "Anna Example", "RIP", 60],
      [4, "Bea Sample", "KEL", 45],
      [5, "Cleo Invented", "KEL", 3],
    ]);
    // A row with no place prints no decimal; it is reported all the same.
    expect(booklet.problems).toEqual([{ line: 8, reason: "unrecognized line" }]);
  });

  test("reports a line too long to read, and reads no one-word or endless name", () => {
    const listed = Array.from(
      { length: 20 },
      (_, i) => `  ${i + 1}   Diver Number${"abcdefghijklmnopqrst"[i]}      Club     ${300 - i}.50`,
    );
    const booklet = parseResultList(
      [
        "Sample Invitational 2019",
        "Girls C - 3 metre",
        ...listed,
        `  21   ${"a".repeat(60)}*      Club     100.50`,
        `  22   Anna Example${" ".repeat(1100)}Club     99.50`,
      ].join("\n"),
    );

    expect(booklet.events[0].entries).toHaveLength(20);
    expect(booklet.problems).toEqual([
      { line: 24, reason: "line too long: 1133 characters" },
      { line: 23, reason: "unrecognized line" },
    ]);
  });

  test("reads a club column that stands before the diver's", () => {
    const booklet = parseResultList(`
Sample Games Trials 2015
Girls C 1m
EVENT    GENDER    CLUB    DIVER              SCORE     PLACE
C 1M     F         IDIVE   Anna Example       262.95    1
C 1M     F         NSD     Bea Sample         241.15    2
`);

    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([["F", "1m", "C"]]);
    expect(rows(booklet.events[0])).toEqual([
      [1, "Anna Example", "IDIVE", 262.95],
      [2, "Bea Sample", "NSD", 241.15],
    ]);
  });

  test("puts a leading club back when the names stand in two columns", () => {
    const booklet = parseResultList(`
Sample Games Trials 2016
Girls C 1m
Club    Last Name    First Name    Score    Place
KEL     Sample       Bea           45.5     1
`);

    expect(rows(booklet.events[0])).toEqual([[1, "Sample, Bea", "KEL", 45.5]]);
  });

  test("never takes a row for a heading, nor a lone word and a club code for a name", () => {
    const listed = Array.from(
      { length: 20 },
      (_, i) => `  ${i + 1}   Diver Number${"abcdefghijklmnopqrst"[i]}      Club     ${300 - i}.50`,
    );
    const booklet = parseResultList(
      [
        "Sample Invitational 2019",
        "Girls E 3m",
        ...listed,
        "Girls E 3m   Anna Unplaced   WR   116",
        "  21   Anna        WRD     99.50",
        "  22   MARIE EVE ROY       98.50",
      ].join("\n"),
    );

    expect(booklet.problems).toEqual([
      { line: 23, reason: "unrecognized line" },
      { line: 24, reason: "unrecognized line" },
    ]);
    expect(booklet.events).toHaveLength(1);
    expect(rows(booklet.events[0]).at(-1)).toEqual([22, "MARIE EVE ROY", "", 98.5]);
  });

  test("keeps a heading's own division from the events after it", () => {
    const booklet = parseResultList(`
2019 Novice & Masters Sample Invitational
Novice Girls E 1m
  1   Anna Example      WRD     101.50
Girls A 3m
  1   Bea Sample        WRD     201.50
`);

    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "Novice E"],
      ["F", "3m", "A"],
    ]);
  });

  test("reads ranges across months and years, and no diver's birth date", () => {
    const sheet = (dates: string) =>
      parseResultList(`
Sample Open   ${dates}
Girls C 3m
  1   Anna Example      May 3, 2009     45.5
`);

    expect(sheet("30 avril au 1er mai 2022").meet).toMatchObject({
      name: "Sample Open",
      startDate: "2022-04-30",
      endDate: "2022-05-01",
    });
    expect(sheet("December 30 - January 2, 2020").meet.startDate).toBe("2019-12-30");
    expect(sheet("").meet.startDate).toBeNull();
    expect(sheet("").events[0].entries[0].club).toBe("");
  });

  test("keeps no birth date, in whatever form or century it is printed", () => {
    const booklet = parseResultList(`
Sample Open   May 3, 2019
Girls C 3m   born 12/04/1999
  1   Anna Example      May 3, 1999     45.5
  2   Bea Sample        3-May-99        WRD     44.5
  3   Cleo Invented     WRD 1999-05-03  43.5
  4   Dana Madeup 3 mai 1998 WRD        42.5
  5   Elle Pretend      05/03/97        41.5
  6   Faye Notreal      WRD 3 May 99    40.5
  7   Gwen Fictive      May 3, 99       39.5
  8   Hope Fabled       3.5.99          38.5
  9   Iris Unreal       Born 1999       37.5
`);

    expect(rows(booklet.events[0])).toEqual([
      [1, "Anna Example", "", 45.5],
      [2, "Bea Sample", "WRD", 44.5],
      [3, "Cleo Invented", "WRD", 43.5],
      [4, "Dana Madeup", "WRD", 42.5],
      [5, "Elle Pretend", "", 41.5],
      [6, "Faye Notreal", "WRD", 40.5],
      [7, "Gwen Fictive", "", 39.5],
      [8, "Hope Fabled", "", 38.5],
      [9, "Iris Unreal", "", 37.5],
    ]);
    expect(booklet.meet.startDate).toBe("2019-05-03");
    expect(JSON.stringify(booklet)).not.toMatch(/199\d|May|mai|\d\/\d/);
  });

  test("reports an unplaced row under the first heading, and one that prints a birth date", () => {
    const listed = Array.from(
      { length: 20 },
      (_, i) => `  ${i + 1}   Diver Number${"abcdefghijklmnopqrst"[i]}      Club     ${300 - i}.50`,
    );
    const booklet = parseResultList(
      [
        "Sample Invitational 2019",
        "Girls E 3m   Anna Unplaced   WR   116",
        "Girls E 3m",
        ...listed,
        "  Bea Unplaced   May 3, 2009   WRD   116",
      ].join("\n"),
    );

    expect(booklet.problems).toEqual([
      { line: 2, reason: "unrecognized line" },
      { line: 24, reason: "unrecognized line" },
    ]);
    expect(heads(booklet.events)).toEqual([["F", "3m", "E"]]);
  });

  test("takes a heading with a written age or both boards for no row", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls A 3m
  1   Anna Example      WRD     101.50
Girls – 11 and under – 3m
  1   Bea Sample        WRD     91.50
Filles – 13 ans et moins – 3m
  1   Cleo Invented     WRD     81.50
Girls C – 1 et 3m
  1   Dana Madeup       WRD     71.50
`);

    expect(booklet.problems).toEqual([{ line: 10, reason: "combined 1m and 3m result" }]);
    expect(heads(booklet.events)).toEqual([
      ["F", "3m", "A"],
      ["F", "3m", "11 and under"],
      ["F", "3m", "13 ans et moins"],
    ]);
  });

  test("keeps a section's division through a heading that repeats it", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Tier 2
Tier 2 Girls E 1m
  1   Anna Example      WRD     101.50
Girls D 1m
  1   Bea Sample        WRD     201.50
`);

    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "Tier 2 E"],
      ["F", "1m", "D Tier 2"],
    ]);
  });

  test("reads Final Rank as the place column, not the score's", () => {
    const booklet = parseResultList(`
Sample Riptech 2019
Girls E 1m
Name                 Club      Final Rank    Score
Anna Example         WRD       1             45
Bea Sample           WRD       2             44
`);

    expect(rows(booklet.events[0])).toEqual([
      [1, "Anna Example", "WRD", 45],
      [2, "Bea Sample", "WRD", 44],
    ]);
  });

  test("reads the first day of a range written with a dash or `to`", () => {
    const meet = (dates: string) =>
      parseResultList(`
${dates} - Sample Open
Girls C 3m
  1   Anna Example      WRD     45.5
`).meet;

    for (const dates of ["3 – 5 mai 2022", "May 3 – 5, 2022", "May 3 – May 5, 2022"]) {
      expect(meet(dates)).toMatchObject({
        name: "Sample Open",
        startDate: "2022-05-03",
        endDate: "2022-05-05",
      });
    }
    expect(meet("3 to 5 May 2022").startDate).toBe("2022-05-03");
  });

  test("takes no date for the meet's from a row it cannot read or from under a heading", () => {
    const meet = (first: string) =>
      parseResultList(`
Sample Open
${first}
  1   Bea Sample        WRD     45.5
`).meet;

    expect(meet("Anna Example      May 3, 2009     WRD     45.5\nGirls C 3m").startDate).toBeNull();
    expect(meet("Girls C 3m\nAnna Example      May 3, 2009").startDate).toBeNull();
    expect(meet("May 3, 2019\nGirls C 3m").startDate).toBe("2019-05-03");
  });

  test("keeps a title beside a date under a sheet title", () => {
    const booklet = parseResultList(`
Results 2019
Sample Meet   May 3, 2019
Girls C 3m
  1   Anna Example      WRD     45.5
`);

    expect(booklet.meet.name).toContain("Sample Meet");
    expect(booklet.events).toHaveLength(1);
  });

  test("cuts a capitalised surname only at a code the file prints as a club", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls C 3m
  1   Anna McTEST      101.5
  2   Anna Marie TEST      91.5
  3   Bea Sample WRD      81.5
  4   Cleo InventedKSDC      71.5
  5   Dana Madeup      WRD     61.5
  6   Elle Pretend      KSDC     51.5
`);

    expect(rows(booklet.events[0]).map((r) => [r[1], r[2]])).toEqual([
      ["Anna McTEST", ""],
      ["Anna Marie TEST", ""],
      ["Bea Sample", "WRD"],
      ["Cleo Invented", "KSDC"],
      ["Dana Madeup", "WRD"],
      ["Elle Pretend", "KSDC"],
    ]);
  });

  test("asks the owner about a code left in a name, glued or after one space", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls C 3m
  1   Anna Example WRD      101.5
  2   Cleo InventedKSDC      91.5
  3   Bea LEE      81.5
  4   DANA MARIE ROY      71.5
  5   Elle Marie ROY      WRDS      61.5
`);

    expect(rows(booklet.events[0]).map((r) => r[1])).toEqual([
      "Anna Example WRD",
      "Cleo InventedKSDC",
      "Bea LEE",
      "DANA MARIE ROY",
      "Elle Marie ROY",
    ]);
    expect(booklet.problems).toEqual([
      { line: 4, reason: "club may be part of the name" },
      { line: 5, reason: "club may be part of the name" },
    ]);
  });

  test("asks about short, long and iDive codes, and splits one the file prints as a club", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls C 3m
  1   Anna Example WR      101.5
  2   Bea Sample WRDIVE      91.5
  3   Anna WR      81.5
  4   Cleo InventedKC      71.5
  5   Dana Madeup iDive      61.5
  6   ELLE PRETEND iDive      51.5
  7   Faye Notreal      WR      41.5
  8   Gwen Fictive GO      31.5
`);

    expect(rows(booklet.events[0]).map((r) => [r[1], r[2]])).toEqual([
      ["Anna Example", "WR"],
      ["Bea Sample WRDIVE", ""],
      ["Anna WR", ""],
      ["Cleo InventedKC", ""],
      ["Dana Madeup", "iDive"],
      ["ELLE PRETEND", "iDive"],
      ["Faye Notreal", "WR"],
      ["Gwen Fictive GO", ""],
    ]);
    expect(booklet.problems.map((p) => p.line)).toEqual([5, 6, 7, 11]);
  });

  test("never takes a two-word surname for the diver and the first name for the club", () => {
    const sheet = (header: string, row: string) =>
      parseResultList(`
Sample Regional Final 2024
Filles 1m
${header}
Van Example   Anna        471          1
${row}
`);

    for (const header of [
      "Nom         Prénom      Cumulatif    Classement",
      "Nom         Prénom      Team      Cumulatif    Classement",
    ]) {
      const booklet = sheet(header, "Sample        Bea         462          2");
      const bare = !header.includes("Team");
      expect(rows(booklet.events[0])).toEqual([
        ...(bare ? [[1, "Van Example, Anna", "", 471]] : []),
        [2, "Sample, Bea", "", 462],
      ]);
      expect(booklet.problems.map((p) => p.line)).toEqual(bare ? [] : [5]);
    }
  });

  test("files a heading of both sexes as neither girls nor boys", () => {
    for (const title of ["Girls & Boys E 1m", "Men's and Women's E 1m", "Filles et garçons E 1m"]) {
      const booklet = parseResultList(`
Sample Invitational 2019
${title}
  1   Anna Example      WRD     101.50
`);

      expect(heads(booklet.events)).toEqual([["X", "1m", "E"]]);
    }
  });

  test("stores split values under titles one space apart only as a whole name and a club", () => {
    const sheet = (titles: string, row: string) =>
      parseResultList(`
Sample Invitational 2019
Girls C 3m
Place  ${titles}
1      Bea Sample             WRD          201.5
2      ${row}
`);

    for (const [titles, row] of [
      ["First Name Last Name   Club         Score", "Van Example   Anna                   101.5"],
      ["Last Name First Name   Club         Score", "Sample        Bea          WRD       101.5"],
      [
        "Nom Prénom             Club         Résultat",
        "VAN EXAMPLE   ANNA                   101.5",
      ],
      ["First Name Last Name   Club         Score", "Anna Example           Kelowna Divers  101.5"],
    ]) {
      const booklet = sheet(titles, row);

      expect(rows(booklet.events[0])).toEqual([[1, "Bea Sample", "WRD", 201.5]]);
      expect(booklet.problems).toEqual([{ line: 6, reason: "name columns unclear" }]);
    }
    // With no club column any second cell is a name's; a whole name alone is read.
    const bare = sheet("Last Name First Name                Score", "Van Example   Anna   101.5");
    expect(bare.events).toEqual([]);
    expect(bare.problems).toEqual([
      { line: 5, reason: "name columns unclear" },
      { line: 6, reason: "name columns unclear" },
    ]);
    const whole = sheet(
      "First Name Last Name                Score",
      "Anna Example           101.5",
    );
    expect(rows(whole.events[0])).toEqual([[2, "Anna Example", "", 101.5]]);
  });

  test("reads a heading before its first row under name titles one space apart", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls A 3m
Place        First Name Last Name   Club   Score
1            Bea Sample             WRD    201.5
Boys C 1m   1.   Carl Invented      WRD    101.5
            2.   Dan Madeup         WRD    95
`);

    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([
      ["F", "3m", "A"],
      ["M", "1m", "C"],
    ]);
    expect(rows(booklet.events[1])).toEqual([
      [1, "Carl Invented", "WRD", 101.5],
      [2, "Dan Madeup", "WRD", 95],
    ]);
  });

  test("keeps the problem lines of a list whose rows are all left out", () => {
    for (const [list, reason] of [
      ["Girls E 1m et 3m\n  1   Anna Example      KEL       222.0", "combined 1m and 3m result"],
      ["Fun Dive 3m\n  1   Anna Example      KEL       222.0", "event heading names no sex"],
    ]) {
      const booklet = parseBooklet(`Sample Regional Final 2024\n${list}\n`);

      expect(booklet.events).toEqual([]);
      expect(booklet.problems).toEqual([{ line: 3, reason }]);
    }
  });

  test("lets a heading of one board win over `combined`, a sum and earlier columns", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls E
Name              Club     1m       3m       Total    Place
Anna Example      KEL      101.5    120.5    222      1
Girls A/B Combined 3m
  1   Bea Sample        KEL       201.5
Girls C 3m
Name              Club     Prelim   Final    Total    Place
Cleo Invented     KEL      101.5    100      201.5    1
Girls D 1m
  1   Dana Madeup       KEL       50.5     45       95.5
`);

    expect(booklet.problems).toEqual([{ line: 5, reason: "combined 1m and 3m result" }]);
    expect(heads(booklet.events)).toEqual([
      ["F", "3m", "A/B Combined"],
      ["F", "3m", "C"],
      ["F", "1m", "D"],
    ]);
    expect(booklet.events.map((e) => e.entries[0].total)).toEqual([201.5, 201.5, 95.5]);
  });

  test("takes no sum for the board of an earlier section line", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
3m
Girls E
  1   Anna Example      KEL       120.5
Cumulatif
Girls E
  1   Anna Example      KEL       101.5     120.5     222.0
`);

    expect(booklet.events.map((e) => e.entries.length)).toEqual([1]);
    expect(booklet.problems).toEqual([{ line: 8, reason: "combined 1m and 3m result" }]);
  });

  test("takes the rows under a line of only `Combined` or `Cumulatif` for both boards", () => {
    for (const list of [
      // A sum under an age letter of an event's own heading.
      `Girls 3m
A
  1   Anna Example      KEL       120.5
Cumulatif
A
  1   Anna Example      KEL       101.5     120.5     222.0`,
      // A total alone under a board section.
      `3 Metre
Girls E
  1   Anna Example      KEL       120.5
Combined
Girls E
  1   Anna Example      KEL       222.0`,
    ]) {
      const booklet = parseResultList(`Sample Invitational 2019\n${list}\n`);

      expect(booklet.events.map((e) => e.entries.map((row) => row.total))).toEqual([[120.5]]);
      expect(booklet.problems).toEqual([{ line: 7, reason: "combined 1m and 3m result" }]);
    }
  });

  test("ends the rows of both boards at the next heading of one board", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Cumulatif
Girls E
  1   Anna Example      KEL       222.0
Boys C 1m
  1   Carl Invented     KEL       101.5
`);

    expect(heads(booklet.events)).toEqual([["M", "1m", "C"]]);
    expect(booklet.problems).toEqual([{ line: 5, reason: "combined 1m and 3m result" }]);
  });

  test("ends the rows of both boards at an age group's board, not at a note or a division", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Cumulatif
3m scores include a penalty
Girls E
  1   Anna Example      KEL       222.0
Novice
Girls E
  1   Cleo Invented     KEL       212.0
Groupe C 3m
  1   Bea Sample        F      WRD     101.5
`);

    expect(heads(booklet.events)).toEqual([["F", "3m", "Groupe C Novice"]]);
    expect(booklet.problems).toEqual([
      { line: 6, reason: "combined 1m and 3m result" },
      { line: 9, reason: "combined 1m and 3m result" },
    ]);
  });

  test("ends the rows of both boards at a written age, a category or `3m Combined`", () => {
    for (const heading of [
      "11-12 ans 3m",
      "13 ans et moins – 3m",
      "11 and under 3m",
      "Catégorie C 3m",
      "3m Combined",
      "Novice 3m Combined",
    ]) {
      const booklet = parseResultList(`
Sample Invitational 2019
Cumulatif
${heading}
  1   Bea Sample        F      WRD     101.5
`);

      expect(booklet.events.map((e) => e.apparatus)).toEqual(["3m"]);
      expect(booklet.problems).toEqual([]);
    }
  });

  test("keeps `3m Combined` a section of 3m", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
3m Combined
Girls E
  1   Anna Example      KEL       120.5
`);

    expect(heads(booklet.events)).toEqual([["F", "3m", "E"]]);
  });

  test("reads a marked board when the heading gives the sex", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls A
Name              Club      1M     3M     Score    Place
Anna Example      KEL        X            101.5    1
Bea Sample        KEL               X     91.5     1
Cleo Invented     KEL        X      X     201.5    1
`);

    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "A"],
      ["F", "3m", "A"],
    ]);
    expect(booklet.problems).toEqual([{ line: 7, reason: "combined 1m and 3m result" }]);
  });

  test("keeps the board columns of a header row printed under a heading of one board", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls C 1m
  1   Bea Sample        KEL       201.5
Girls E 3m
Name              Club     1m       3m       Total    Place
Anna Example      KEL      101.5    120.5    222      1
`);

    expect(heads(booklet.events)).toEqual([["F", "1m", "C"]]);
    expect(booklet.problems).toEqual([{ line: 7, reason: "combined 1m and 3m result" }]);
  });

  test("gives rows that print their sex the age group of a heading of both sexes", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls & Boys E 1m
  1   Anna Example      F      WRD     101.50
  1   Carl Invented     M      WRD     91.50
`);

    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "E"],
      ["M", "1m", "E"],
    ]);
  });

  test("reads the name order anew at each header row", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls E 1m
First Name   Last Name                   Score      Place
Anna         Example                     101.5      1
Girls D 1m
Name                  Club               Score      Place
Bea Sample            Kelowna Divers     45.5       1
`);

    expect(booklet.problems).toEqual([]);
    expect(rows(booklet.events[0])).toEqual([[1, "Example, Anna", "", 101.5]]);
    expect(rows(booklet.events[1])).toEqual([[1, "Bea Sample", "Kelowna Divers", 45.5]]);
  });

  test("swaps a leading club back when one column holds the whole name", () => {
    for (const column of ["Last Name, First Name", "Nom et prénom"]) {
      const booklet = parseResultList(`
Sample Games Trials 2016
Girls C 1m
Club              ${column}    Score    Place
Sample Divers     Example, Bea             45.5     1
`);

      expect(rows(booklet.events[0])).toEqual([[1, "Example, Bea", "Sample Divers", 45.5]]);
    }
  });

  test("yields nothing for dive lists, entry forms and results with dive lines", () => {
    const booklet = parseResultList(`
Sample Invitational 2020
Girls C - 3 metre
 1   Anna Example      Club     101.50
   101 C 1.2           6.0 5.5 5.5    20.4    104.10
   401 C 1.4           4.0 4.0 4.5    17.5
Entry Fees: $50.00 per diver
`);

    expect(booklet.events).toEqual([]);
    expect(booklet.problems).toEqual([]);
  });

  test("splits a club code glued to a surname with an apostrophe or a second capital", () => {
    const booklet = parseResultList(`
Sample Invitational 2019
Girls C 3m
  1   Anna Example         BWX      101.5
  2   Bea d'InventedBWX      91.5
  3   Cleo McMadeupBWX      81.5
`);

    expect(rows(booklet.events[0]).map((r) => [r[1], r[2]])).toEqual([
      ["Anna Example", "BWX"],
      ["Bea d'Invented", "BWX"],
      ["Cleo McMadeup", "BWX"],
    ]);
    expect(booklet.problems).toEqual([]);
  });

  test("divides two lists at a Masters heading that ends in an age", () => {
    const booklet = parseResultList(`
Sample Memorial 2019
Masters Men                                  Masters Elite Men
   1 Carl Invented      BWX    202.25           1 Dan Madeup          WRD     243.8
   2 Evan Pretend       NSD    198.00           2 Finn Notreal        NSD     221.0
   3 Gus Fictive        BWX    150.25           3 Hal Fabled          WRD     120.5

Masters Womens Under 50
   1 Jacquie Sample WRD      147.6      Masters Women Over 50
                                                1 Margie Unreal       WRD     223.1
`);

    expect(
      booklet.events.flatMap((e) => e.entries.map((n) => [e.sex, n.divers[0], n.club])),
    ).toEqual(
      expect.arrayContaining([
        ["F", "Jacquie Sample", "WRD"],
        ["F", "Margie Unreal", "WRD"],
      ]),
    );
    expect(booklet.problems).toEqual([]);
  });

  test("takes no bare number for a place in a file that names no place column", () => {
    const booklet = parseResultList(`
Sample Registration Sheet
Girls C - 3 metre
Anna Example      Club     25      30
Bea Sample        Club     20      30
`);

    expect(booklet.events).toEqual([]);
  });

  test("leaves a meet management file that yields no events to its own reader", () => {
    const text = `Sample Open 2024
Girls C - 3 metre
  1   Anna Example      Club     101.50
Created using the ISS MMS integratedsports.net        Printed: 09/12/2023 3:40:33 PM
`;

    expect(parseBooklet(text).events).toEqual([]);
    expect(parseBooklet(text.replace("ISS MMS", "word processor")).events).toHaveLength(1);
  });
});
