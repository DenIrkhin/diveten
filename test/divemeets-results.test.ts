import { describe, expect, test } from "bun:test";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";

// Made-up pages in the layout of the DiveMeets summary: every name, meet and total is invented.
const page = (heading: string, rows: readonly string[]) =>
  [
    "    2015 Sample Junior Championship                 ( 05/05/15 - 05/08/15 )",
    "                                                                   05/09/15",
    "    DiveMeets.Com                              Event Results          15:36:56",
    "",
    `       1160 Event : ${heading}`,
    "    Referee : Sample REFEREE",
    "                  Judge J1 SAMPLE, Judge (AAA)",
    "",
    "    Place Diver                                                  DD                  Total",
    ...rows,
    "",
    "     www.divemeets.com                   Meet Sponsored By                     Page    2/3",
    "                                           Sample Diving",
  ].join("\n");

const report = [
  page("Group D Girls 1m (11 & Under) (Final)", [
    "1     Ada PLUMWOOD OAKHELM (Canada)                   11.50         236.60",
    "2     Bea QUILLFEN (Sampleland)                       11.20         213.55",
  ]),
  page("Group A/B Synchronized Boys Platform (Final)", [
    "1     Olo ZEPHRIN (CAN) / Pim VANTREE (CAN)           11.90         250.23",
    "2     Ilo BRACKEN (CAN) / Tov MARLSTONE (AAA)         10.70         232.05",
    "3     N. HARROW (BBB) / J. FENWICK (BBB)              10.70         222.72",
  ]),
].join("\n\f");

describe("DiveMeets event results", () => {
  test("stores each event's places, names, countries and totals", () => {
    const read = parseBooklet(report);

    expect(read.meet).toEqual({
      name: "2015 Sample Junior Championship",
      venue: "",
      startDate: "2015-05-05",
      endDate: "2015-05-08",
    });
    expect(read.events.map((e) => [e.sex, e.ageGroup, e.apparatus, e.round])).toEqual([
      ["F", "D", "1m", "final"],
      ["M", "A/B", "synchro_10m", "final"],
    ]);
    expect(
      read.events.map((e) => e.entries.map((x) => [x.rank, x.divers, x.club, x.total])),
    ).toEqual([
      [
        [1, ["PLUMWOOD OAKHELM, Ada"], "Canada", 236.6],
        [2, ["QUILLFEN, Bea"], "Sampleland", 213.55],
      ],
      [
        [1, ["ZEPHRIN, Olo", "VANTREE, Pim"], "CAN", 250.23],
        [2, ["BRACKEN, Ilo", "MARLSTONE, Tov"], "", 232.05],
      ],
    ]);
    // A pair printed by initials says no first name: it is left out, not stored under a letter.
    expect(read.problems.map((p) => p.reason)).toEqual(["surname and first name not told apart"]);
  });

  test("says when a row or a heading is not understood", () => {
    const read = parseBooklet(
      report
        .replace("11.20         213.55", "11.20         --")
        .replace("Synchronized Boys Platform", "Synchronized Boys 1m"),
    );

    expect(read.events.map((e) => e.entries.length)).toEqual([1]);
    expect(read.problems.map((p) => p.reason)).toEqual([
      "unrecognized line",
      "event heading not understood",
    ]);
  });
});
