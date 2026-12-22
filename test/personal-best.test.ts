import { describe, expect, test } from "bun:test";
import type { DiverHistoryRow } from "../worker/app/data.ts";
import { bestDives, bestsPeriods, personalBests } from "../worker/app/personal-best.ts";

/** A result whose total is its dives' points: one `[points, height, code]` each. */
function row(
  slug: string,
  dives: Array<[number, (string | null)?, string?]>,
  over: Partial<DiverHistoryRow> = {},
): DiverHistoryRow {
  let running = over.carried_total ?? 0;
  const stored = dives.map(([points, height, code], index) => {
    running += points;
    return [index + 1, running, points, height ?? null, code ?? `10${index + 1}C`];
  });
  return {
    slug,
    name: `Rencontre ${slug}`,
    city: "Ville",
    start_date: "2026-02-14",
    end_date: "2026-02-14",
    event_ordinal: 0,
    title: "Filles Junior 3 M Finale",
    sex: "F",
    age_group: "Junior",
    apparatus: "3m",
    round: "final",
    entry_ordinal: 0,
    rank: 1,
    total: running,
    status: "ranked",
    club: "CLUBX",
    club_id: null,
    has_dives: dives.length > 0 ? 1 : 0,
    group_name: "",
    carried_total: null,
    event_dives: dives.length,
    dives: JSON.stringify(stored),
    ...over,
  };
}

const summary = (history: DiverHistoryRow[]) =>
  personalBests(history, "en").map((b) => [b.result.slug, b.result.total, b.dives, b.heights]);

describe("personalBests", () => {
  test("a first result is a personal best", () => {
    expect(summary([row("a", [[30], [40]])])).toEqual([["a", 70, 2, []]]);
  });

  test("a total of 0.00 is not compared", () => {
    expect(summary([row("a", [[0], [0]])])).toEqual([]);
  });

  test("a total with fewer dives than the event's others is not compared", () => {
    // A six-dive list with one slot printed with no dive code: five dives are stored.
    const blank = row("m", [[10], [10], [10], [10], [10]], { event_dives: 6 });
    const five = row("x", [[8], [8], [8], [8], [8]]);
    expect(summary([blank, five])).toEqual([["x", 40, 5, []]]);
    // Nor is a final that carries the dives of such a prelim.
    const prelim = row("p", [[10], [20]], { round: "prelim", event_dives: 3 });
    const final = row("p", [[40]], { carried_total: 30, event_ordinal: 1 });
    expect(summary([prelim, final])).toEqual([]);
  });

  test("totals on different numbers of dives are not compared", () => {
    expect(
      summary([
        row("a", [[30], [40], [50]]),
        row("b", [[60], [61]]),
        row("c", [[10], [20], [30]], { age_group: "Junior - Groupe" }),
      ]),
    ).toEqual([
      ["b", 121, 2, []],
      ["a", 120, 3, []],
    ]);
  });

  test("totals from different heights, boards, age groups or event kinds are not compared", () => {
    const platform = { apparatus: "platform" as const };
    const synchro = { apparatus: "synchro_3m" as const };
    expect(
      summary([
        row("low", [[50, "5M"]], platform),
        row("mix", [[40, "5M"]], { ...platform, age_group: "Junior", event_ordinal: 1 }),
        row("high", [[30, "7.5M"]], platform),
        row(
          "both",
          [
            [20, "7.5M"],
            [20, "5M"],
          ],
          platform,
        ),
        row("a", [[10]], { age_group: "A" }),
        row("one", [[5]], { apparatus: "1m" }),
        row("women", [[90]], synchro),
        row("mixed", [[80]], { ...synchro, sex: "X" }),
      ]).map(([slug]) => slug),
    ).toEqual(["one", "a", "low", "high", "both", "women", "mixed"]);
  });

  test("of equal totals the earliest one set the best, whatever the order", () => {
    const first = row("z", [[60]], { start_date: "2026-02-14" });
    const later = row("a", [[60]], { start_date: "2026-05-09" });
    const undated = row("b", [[60]], { start_date: null });
    expect(summary([later, first, undated])).toEqual([["z", 60, 1, []]]);
    expect(summary([undated, first, later])).toEqual([["z", 60, 1, []]]);
    // In one meet the preliminary came before the final.
    const prelim = row("m", [[60]], { round: "prelim", event_ordinal: 5 });
    const final = row("m", [[60]], { event_ordinal: 2 });
    expect(personalBests([final, prelim], "en")[0].result.event_ordinal).toBe(5);
  });

  test("a final with carried points counts the prelim dives it carries", () => {
    const prelim = row("m", [[10], [20], [30]], { round: "prelim" });
    // Carries the first two prelim dives (30), so four dives in all.
    const final = row("m", [[40], [50]], { carried_total: 30, event_ordinal: 1 });
    const four = row("x", [[1], [2], [3], [4]]);
    const two = row("y", [[5], [6]]);
    expect(summary([prelim, final, four, two])).toEqual([
      ["y", 11, 2, []],
      ["m", 60, 3, []],
      ["m", 120, 4, []],
    ]);
  });

  test("a C final carries the dives of a C1 prelim or of a prelim printed with no round", () => {
    const final = { age_group: "C - Groupe", carried_total: 30, event_ordinal: 1 };
    expect(
      summary([
        row("m", [[10], [20]], { age_group: "C1", round: "prelim" }),
        row("m", [[40]], final),
        row("n", [[10], [20]], { age_group: "C", round: null }),
        row("n", [[50]], final),
        // Another group's prelim is never the source.
        row("o", [[10], [20]], { age_group: "B", round: "prelim" }),
        row("o", [[90]], final),
      ]),
    ).toEqual([
      ["o", 30, 2, []],
      ["n", 30, 2, []],
      ["n", 80, 3, []],
      ["m", 30, 2, []],
    ]);
  });

  test("a final carrying a semifinal that itself carried points is not compared", () => {
    // The semifinal's running total (60) holds 30 points of prelim dives it does not list.
    const semi = row("m", [[10], [20]], { round: "semi", carried_total: 30 });
    const final = row("m", [[40]], { carried_total: 60, event_ordinal: 1 });
    expect(summary([semi, final])).toEqual([]);
  });

  test("a dive with no printed height counts only where the event gives the height", () => {
    const pair = { apparatus: "synchro_10m" as const };
    expect(
      summary([
        row("ten", [[40]], { ...pair, title: "Mens-Hommes Open 10 M Synchro Finals" }),
        row("any", [[90]], { ...pair, title: "Filles A - Groupe Plate-forme Synchro Finales" }),
        row("high", [[90]], { apparatus: "high_diving" }),
        row("hand", [[90]], { apparatus: "handstand" }),
        row("rip", [[90]], { apparatus: "rip" }),
      ]),
    ).toEqual([["ten", 40, 1, []]]);
  });

  test("a title with no age group takes the entry's printed one; with neither nothing compares", () => {
    const untitled = { age_group: "" };
    const totals = personalBests(
      [
        row("titled", [[50]], { age_group: "Open" }),
        row("entry", [[60]], { ...untitled, group_name: "Open" }),
        row("tier", [[20]], { ...untitled, group_name: "Open T2" }),
        row("tier-title", [[10]], { age_group: "Open Tier II" }),
        // The title's group wins over the entry's.
        row("junior", [[5]], { group_name: "Open" }),
        row("none", [[90]], untitled),
        row("kind", [[90]], { ...untitled, group_name: "Mixed" }),
      ],
      "en",
    );
    expect(totals.map((b) => [b.result.slug, b.ageGroup])).toEqual([
      ["junior", "Junior"],
      ["entry", "Open"],
      ["tier", "Open Tier II"],
    ]);
  });

  test("a total whose dives are not all known is not compared", () => {
    expect(
      summary([
        // A standings row: no dives.
        row("a", [], { total: 200 }),
        // A final printed with its prelim's total added, unmarked.
        row("b", [[40], [50]], { total: 190 }),
        // A carry with no prelim in the same meet to count its dives.
        row("c", [[40]], { carried_total: 30 }),
        // A platform dive whose height is not printed.
        row("d", [[40, "5M"], [50]], { apparatus: "platform" }),
      ]),
    ).toEqual([]);
  });

  test("exhibition and team results do not count; visitors do", () => {
    expect(
      summary([
        row("a", [[99]], { status: "exhibition" }),
        row("b", [[99]], { apparatus: "team" }),
        row("c", [[99]], { apparatus: null }),
        row("d", [[50]], { status: "visitor" }),
      ]),
    ).toEqual([["d", 50, 1, []]]);
  });
});

describe("Personal Bests page data", () => {
  test("the best score of each dive is per board and height, from individual events", () => {
    const platform = { apparatus: "platform" as const };
    const history = [
      row("a", [
        [30, null, "401C"],
        [0, null, "101B"],
      ]),
      row("b", [[35.2, null, "401C"]], { start_date: "2026-05-09" }),
      row("c", [[35.2, null, "401C"]], { start_date: "2026-06-09" }),
      row("p", [[20, "7.5M", "401C"]], platform),
      row("q", [[25, "5M", "401C"]], platform),
      row("s", [[99, null, "401C"]], { apparatus: "synchro_3m" }),
    ];
    expect(
      bestDives(history).map((d) => [d.board, d.code, d.height, d.points, d.result.slug]),
    ).toEqual([
      ["3m", "401C", null, 35.2, "b"],
      ["platform", "401C", "5M", 25, "q"],
      ["platform", "401C", "7.5M", 20, "p"],
    ]);
  });

  test("each year has its own bests, after all time", () => {
    const periods = bestsPeriods(
      [
        row("old", [[50]], { start_date: "2025-03-01" }),
        row("new", [[40]], { start_date: "2026-03-01" }),
        row("none", [], { start_date: "2024-03-01", total: 90 }),
      ],
      "en",
    );
    expect(periods.map((p) => [p.year, p.totals.map((b) => b.result.slug)])).toEqual([
      [null, ["old"]],
      [2026, ["new"]],
      [2025, ["old"]],
    ]);
  });
});
