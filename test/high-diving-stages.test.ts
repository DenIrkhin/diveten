import { describe, expect, test } from "bun:test";
import { SHEET_NOTE } from "../src/parsers/dive-sheet.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";

// Made-up pages of a high-diving booklet printed in stages: every name, meet and mark is invented.
const credit =
  "Created using the ISS MMS integratedsports.net          Printed: 03/05/2015 3:40:33 PM";
const page = (stage: string, rows: readonly string[]) =>
  [
    `                    ${stage}`,
    "          2015 Sample High Diving Challenge",
    "                 Sampleford, AA",
    "",
    " Ex. Rank     Name                        Group        Club                 Total",
    "",
    " Referee: SAMPLE, REFEREE",
    " Judge 1: SAMPLE, ONE                     Judge 5: SAMPLE, FIVE",
    "",
    ...rows,
    "",
    credit,
  ].join("\n");
const entry = (rank: number, name: string, total: string) =>
  `      ${rank}.   ${name}          A - Group         SAMPLE CLUB          ${total}`;
const ada = "PLUMWOOD, ADA";
const bea = "QUILLFEN, BEA";

const first = page("Junior Elite Girls Rounds 1-2", [
  entry(1, ada, "129.00"),
  "                 20M     202A        2.5       6.0 6.0 6.0 6.0 6.0     45.00",
  "                 15M     5461C       4.0       7.0 7.0 7.0 7.0 7.0     84.00",
  entry(2, bea, "117.00"),
  "                 20M     202A        2.5       6.0 6.0 6.0 6.0 6.0     45.00",
  "                 10M     5461C       4.0       6.0 6.0 6.0 6.0 6.0     72.00",
]);
const third = page("Junior Elite Girls Round 3", [
  entry(1, bea, "189.50"),
  // A mark of 10.0 touches the one before it.
  "                 15M     5141C       2.5       10.0 9.010.010.0 9.0 72.50",
  entry(2, ada, "174.00"),
  "                 15M     5141C       2.5       6.0 6.0 6.0 6.0 6.0     45.00",
]);
// The fourth round counts every mark: three of these five would give 102.90.
const fourth = page("Junior Elite Girls Round 4", [
  entry(1, ada, "275.43"),
  "                 20M     208C        4.9       6.0 7.0 7.5 6.5 7.5    101.43",
  entry(2, bea, "266.00"),
  "                 27M     51101B      5.1       5.0 5.0 5.0 5.0 5.0     76.50",
]);
const cover = [
  "2015 Sample High Diving Challenge",
  "        2015-05-01",
  "            to",
  "        2015-05-02",
  credit,
].join("\n");
// The same stage ranked with no dives, as the booklet also prints it.
const standings = page("Junior Elite Girls Round 4", [
  entry(1, ada, "275.43"),
  entry(2, bea, "266.00"),
]);
const booklet = (stages: readonly string[] = [first, third, fourth]) =>
  [cover, standings, ...stages].join("\n\f");

describe("high-diving booklets printed in stages", () => {
  test("reads the stages of an event as one, with the place after each", () => {
    const read = parseBooklet(booklet());

    expect(read.meet).toEqual({
      name: "2015 Sample High Diving Challenge",
      venue: "Sampleford, AA",
      startDate: "2015-05-01",
      endDate: "2015-05-02",
    });
    expect(
      read.events.map((e) => [e.title, e.sex, e.ageGroup, e.apparatus, e.round, e.judges]),
    ).toEqual([["Junior Elite Girls", "F", "Junior Elite", "high_diving", null, 5]]);
    expect(
      read.events[0].entries.map((e) => [e.rank, e.divers[0], e.club, e.total, e.dives.length]),
    ).toEqual([
      [1, ada, "SAMPLE CLUB", 275.43, 4],
      [2, bea, "SAMPLE CLUB", 266, 4],
    ]);
    const dives = read.events[0].entries[1].dives;
    expect(dives.map((d) => [d.code, d.runningTotal, d.rankAfter])).toEqual([
      ["202A", 45, null],
      ["5461C", 117, 2],
      ["5141C", 189.5, 1],
      ["51101B", 266, 2],
    ]);
    expect(dives[2].scores).toEqual([10, 9, 10, 10, 9]);
    // The note holds the meet from every publish step: it waits for the owner.
    expect(read.problems.map((p) => p.reason)).toEqual([SHEET_NOTE]);
  });

  test("leaves out a diver whose totals or rounds do not add up, and a stage no rule bears out", () => {
    const read = (stages: readonly string[]) => parseBooklet(booklet(stages));
    const names = (stages: readonly string[]) =>
      read(stages).events.flatMap((e) => e.entries.map((x) => x.divers[0]));

    expect(names([first, third.replace("189.50", "199.50"), fourth])).toEqual([ada]);
    // Neither three marks nor all five give this: nobody of the stage is read.
    expect(names([first, third, fourth.replace("101.43", "111.43")])).toEqual([]);
    expect(names([first, fourth])).toEqual([]);
    expect(read([first, fourth]).problems.map((p) => p.reason)).toEqual([
      "event rounds do not follow on: Junior Elite Girls",
    ]);
  });

  test("leaves out an event whose ranked last round has no dives, and says a diver on none", () => {
    // Round 4 is ranked, and its dive page is missing or not read: round 3's places are not final.
    for (const last of [[], [fourth.replaceAll("M     ", "X     ")]]) {
      const read = parseBooklet(booklet([first, third, ...last]));

      expect(read.events).toEqual([]);
      expect(read.problems.map((p) => p.reason)).toContain(
        "event round has no dives: Junior Elite Girls",
      );
    }
    const extra = page("Junior Elite Girls Round 4", [
      entry(1, ada, "275.43"),
      entry(2, bea, "266.00"),
      entry(3, "HARROW, CY", "10.00"),
    ]);
    const read = parseBooklet([cover, extra, first, third, fourth].join("\n\f"));

    expect(read.events[0].entries.map((e) => e.divers[0])).toEqual([ada, bea]);
    expect(read.problems.map((p) => p.reason)).toContain("not printed once in every round");
  });
});
