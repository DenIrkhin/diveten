import { describe, expect, test } from "bun:test";
import { SHEET_NOTE } from "../src/parsers/dive-sheet.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";

// Made-up pages in the layout of Dive Live booklets: every name, meet and mark is invented.
const HEADER = "Ex. Rank   Name                     Group     Club                    Total";
const page = (title: string, lines: readonly string[]) =>
  [
    `                    ${title}`,
    "          Sample Invitation, Plongeon",
    "                 SAMPLEFORD, QC",
    "",
    HEADER,
    "",
    ...lines,
    "",
    "Created using the Dive Live LLC.                 Printed: 2015-05-03 01:19:23",
    "Signature ___________________        Licensed to Dive Live",
  ].join("\n");
const judges = ["Referee: Not Available", "Judge 1: Not Available     Judge 5: Not Available"];
const cover = [
  "          Sample Invitation, Plongeon",
  "                 SAMPLEFORD, QC",
  "                   2015-05-01",
  "                       to",
  "                   2015-05-02",
  "Created using the Dive Live LLC.                 Printed: 2015-05-03 01:18:36",
].join("\n");

const ranking = (title: string, rows: readonly string[]) => page(title, [...judges, ...rows]);
const rank = (place: number, name: string, group: string, total: string) =>
  `${place}          ${name}          ${group} Sample Dive Club          ${total}`;
const entry = (place: number, name: string, total: string) =>
  `${place}          ${name}          Open      Sample Dive Club          ${total}`;

const TITLE = "14-15 Girls Platform FINALS";
// Every way a dive line is broken over lines: height and difficulty around the code, the marks
// above it and the points below it, and a height left over for the next page.
const plum = [
  entry(1, "Plumwood , Ada", "125.70"),
  "                 103B 10M 1.60   7.0 7.0 7.5 6.5 7.0    33.60",
  "                        7.5M",
  "                 403B            6.0 6.0 6.0 6.0 6.0    37.80",
  "                        2.10",
  "                                 10.0 10.0 10.0 10.0 9.0",
  "                 201B 5M 1.60",
  "                                   48.00",
  "                        7.5M",
];
const plumNext = [
  "                 612B 1.80      0.0 0.0 0.0 0.0 0.0     0.00",
  "                 5132D 5M 2.10   1.0 1.0 1.0 1.0 1.0     6.30",
];
const quill = [
  entry(2, "Quillfen, Bea", "31.20"),
  "                 101B 5M 1.30    8.0 8.0 8.0 8.0 8.0    31.20",
];

const divePages = [page(TITLE, [...judges, ...plum]), page(TITLE, [...plumNext, ...quill])];
const booklet = (dives: readonly string[] = divePages) =>
  [
    cover,
    ranking(TITLE, [
      rank(1, "Plumwood , Ada", "B - Group", "125.70"),
      rank(2, "Quillfen, Bea", "C - Group", "31.20"),
    ]),
    ...dives,
  ].join("\n\f");

describe("Dive Live booklets", () => {
  test("stores each entry's dives with the ranking page's age group", () => {
    const read = parseBooklet(booklet());

    expect(read.meet).toEqual({
      name: "Sample Invitation, Plongeon",
      venue: "SAMPLEFORD, QC",
      startDate: "2015-05-01",
      endDate: "2015-05-02",
    });
    expect(
      read.events.map((e) => [e.title, e.sex, e.ageGroup, e.apparatus, e.round, e.judges]),
    ).toEqual([[TITLE, "F", "14-15", "platform", "final", 5]]);
    expect(
      read.events[0].entries.map((e) => [e.rank, e.divers[0], e.group, e.club, e.total]),
    ).toEqual([
      [1, "Plumwood, Ada", "B - Group", "Sample Dive Club", 125.7],
      [2, "Quillfen, Bea", "C - Group", "Sample Dive Club", 31.2],
    ]);
    expect(
      read.events[0].entries[0].dives.map((d) => [
        d.code,
        d.height,
        d.dd,
        d.points,
        d.runningTotal,
      ]),
    ).toEqual([
      ["103B", "10M", 1.6, 33.6, 33.6],
      ["403B", "7.5M", 2.1, 37.8, 71.4],
      ["201B", "5M", 1.6, 48, 119.4],
      ["612B", "7.5M", 1.8, 0, 119.4],
      ["5132D", "5M", 2.1, 6.3, 125.7],
    ]);
    expect(read.events[0].entries[0].dives[2].scores).toEqual([10, 10, 10, 10, 9]);
    // The note holds the meet from every publish step: it waits for the owner.
    expect(read.problems.map((p) => p.reason)).toEqual([SHEET_NOTE]);
  });

  test("leaves out an entry whose marks or total do not bear out its dives", () => {
    for (const [printed, changed, reason] of [
      ["8.0    31.20", "8.0    32.20", "dive points do not follow from its marks and difficulty"],
      ["48.00", "58.00", "dive points do not follow from its marks and difficulty"],
      [
        "6.30",
        "6.30\n                 101B 5M 1.30    8.0 8.0 8.0 8.0 8.0    31.20",
        "dive points do not add up to the total: 156.90 against 125.70",
      ],
    ]) {
      const read = parseBooklet(booklet(divePages.map((text) => text.replace(printed, changed))));

      expect(read.events[0].entries).toHaveLength(1);
      expect(read.problems.map((p) => p.reason)).toContain(reason);
    }
  });

  test("says what it leaves out, and keeps no height that is no dive's", () => {
    const whole = booklet();
    const reasons = (text: string) =>
      parseBooklet(text)
        .problems.map((p) => p.reason)
        .filter((reason) => reason !== SHEET_NOTE);

    // The ranking page prints another total for one entry.
    expect(reasons(whole.replace("Dive Club          31.20", "Dive Club          31.30"))).toEqual([
      "ranked entry has no dive page",
      "ranking page does not print this rank and total",
    ]);
    // An entry line not read takes no dive from the entry above it, and is said at its own line.
    const unread = parseBooklet(whole.replaceAll("Open      Sample Dive Club          31.20", ""));
    expect(unread.events[0].entries.map((e) => e.total)).toEqual([125.7]);
    expect(unread.problems.map((p) => p.reason)).toContain("unrecognized line");
    // A dive not read, worth nothing, would leave the total right: its diver is left out.
    const failed = parseBooklet(
      whole.replace(
        "1.80      0.0 0.0 0.0 0.0 0.0     0.00",
        "1.80      Failed                  0.00",
      ),
    );
    expect(failed.events[0].entries.map((e) => e.total)).toEqual([31.2]);
    // A dive whose height was lost.
    expect(reasons(whole.replace("101B 5M 1.30", "101B    1.30"))).toContain("dive has no height");
    // A height with no dive under it.
    expect(
      reasons(whole.replace("                 612B 1.80", "     5M\n                 612B 1.80")),
    ).toContain("height line of no dive");
    expect(reasons(whole.replaceAll(TITLE, "14-15 Girls Tower FINALS"))).toEqual([
      "event heading not understood",
    ]);
    const last = [page(TITLE, [...judges, ...plum]), page(TITLE, [...plumNext, ...quill])];
    last[1] = last[1].replace("Sample Invitation", "Other Invitation");
    expect(reasons(booklet(last))).toContain("page of another meet");
  });

  test("reads a title printed twice once, not the printing that ranks a part of its dives again", () => {
    // The second printing repeats some of the first one's dives, the judges in another order.
    const again = [
      cover,
      ranking(TITLE, [rank(1, "Plumwood , Ada", "B - Group", "125.70")]),
      ranking(TITLE, [rank(1, "Plumwood , Ada", "B - Group", "33.60")]),
      page(TITLE, [...judges, ...plum]),
      page(TITLE, plumNext),
      page(TITLE, [
        ...judges,
        entry(1, "Plumwood , Ada", "33.60"),
        "                 103B 10M 1.60   7.5 7.0 7.0 7.0 6.5    33.60",
        "                 403B 10M 2.10   0.0 0.0 0.0 0.0 0.0     0.00",
      ]),
    ].join("\n\f");
    const read = parseBooklet(again);

    expect(read.events.map((e) => e.entries.map((x) => x.total))).toEqual([[125.7]]);
    expect(read.problems.map((p) => p.reason).filter((r) => r !== SHEET_NOTE)).toEqual([
      `event printed twice: ${TITLE}`,
    ]);
  });
});
