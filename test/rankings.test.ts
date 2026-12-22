// The season ranking and a club's "best in DiveTen" (worker/app/rankings.ts). Every name is
// invented. The SQL that leaves out unpublished meets, hidden divers and other seasons is checked
// through the pages and the API in test/rankings-worker.test.ts.
import { describe, expect, test } from "bun:test";
import {
  type RankingList,
  type RankingSourceRow,
  rankingLists,
  sortRankingLists,
  topOfEach,
} from "../worker/app/rankings.ts";

let entries = 0;

/** One diver's row; its total is its dives' points (`[points, height]` each). */
function row(
  diver: string,
  dives: Array<[number, string?]>,
  over: Partial<RankingSourceRow> = {},
): RankingSourceRow {
  entries += 1;
  let running = over.carried_total ?? 0;
  const stored = dives.map(([points, height], index) => {
    running += points;
    return [index + 1, running, points, height ?? null, `10${index + 1}C`];
  });
  return {
    entry_id: `entry-${entries}`,
    diver_id: diver,
    display_name: diver.toUpperCase(),
    slug: "meet-1",
    name: "Coupe d'essai",
    city: "Ville",
    start_date: "2026-02-14",
    end_date: "2026-02-14",
    event_ordinal: 0,
    title: "Filles Junior 3 M Finale",
    sex: "F",
    age_group: "Junior",
    apparatus: "3m",
    round: "final",
    entry_ordinal: entries,
    rank: 1,
    total: running,
    status: "ranked",
    club: "CLUBX",
    club_id: null,
    has_dives: 1,
    group_name: "",
    carried_total: null,
    event_dives: dives.length,
    dives: JSON.stringify(stored),
    ...over,
  };
}

const later = { slug: "meet-2", start_date: "2026-03-14" };

const summary = (list: RankingList) =>
  list.rows.map((r) => [r.rank, r.athletes.map((a) => a.id).join("+"), r.total, r.result.slug]);

describe("rankingLists", () => {
  test("one row per athlete, their best; equal totals share a rank, the earlier first", () => {
    const [list, ...others] = rankingLists([
      row("a", [[30], [30]]),
      row("a", [[40], [40]], later),
      row("b", [[50], [40]], later),
      row("c", [[45], [45]]),
      row("d", [[10], [10]]),
      // An equal later total does not replace the first one.
      row("d", [[10], [10]], later),
    ]);
    expect(others).toEqual([]);
    expect(summary(list)).toEqual([
      [1, "c", 90, "meet-1"],
      [1, "b", 90, "meet-2"],
      [3, "a", 80, "meet-2"],
      [4, "d", 20, "meet-1"],
    ]);
  });

  test("dive counts, heights, sexes, age groups and boards are ranked apart", () => {
    const platform = { apparatus: "platform" as const };
    const lists = rankingLists([
      row("a", [[30], [30]]),
      row("b", [[30], [30], [30]]),
      row("c", [[99], [99]], { sex: "M" }),
      row("d", [[99], [99]], { age_group: "A" }),
      row("e", [[99], [99]], { apparatus: "1m" }),
      row("f", [[20, "5M"]], platform),
      row("g", [[20, "7.5M"]], platform),
    ]);
    expect(lists.map((l) => l.rows.length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  test("exhibition, team, unknown board and unexplained totals are left out; visitors count", () => {
    const [list, ...others] = rankingLists([
      row("a", [[90]], { status: "exhibition" }),
      row("b", [[90]], { apparatus: "team" }),
      row("c", [[90]], { apparatus: null }),
      row("d", [[90]], { total: 120 }),
      row("e", []),
      row("f", [[50]], { status: "visitor" }),
    ]);
    expect(others).toEqual([]);
    expect(summary(list)).toEqual([[1, "f", 50, "meet-1"]]);
  });

  test("an entry's printed group places it when the title names none; no group, no list", () => {
    const lists = rankingLists([
      row("a", [[50]], { age_group: "", group_name: "Open" }),
      row("b", [[40]], { age_group: "Open" }),
      row("c", [[99]], { age_group: "" }),
    ]);
    expect(lists.map((l) => [l.ageGroup, l.rows.map((r) => r.athletes[0].id)])).toEqual([
      ["Open", ["a", "b"]],
    ]);
  });

  test("a carried final counts its preliminary dives", () => {
    const lists = rankingLists([
      row("a", [[30], [30]], { round: "prelim" }),
      row("a", [[40]], { round: "final", carried_total: 60, event_ordinal: 1 }),
    ]);
    expect(lists.map((l) => [l.dives, l.rows[0].total])).toEqual([
      [2, 60],
      [3, 100],
    ]);
  });

  test("a synchro pair is one row; another partner makes another pair", () => {
    const synchro = { apparatus: "synchro_3m" as const, sex: "X" as const };
    const pair = (entry_id: string, a: string, b: string, points: number) =>
      [a, b].map((diver) => row(diver, [[points]], { ...synchro, entry_id }));
    const [list] = rankingLists([
      ...pair("p1", "a", "b", 50),
      ...pair("p2", "a", "b", 40),
      ...pair("p3", "a", "c", 45),
    ]);
    expect(list.mixed).toBe(true);
    expect(summary(list)).toEqual([
      [1, "a+b", 50, "meet-1"],
      [2, "a+c", 45, "meet-1"],
    ]);
  });

  test("a club's best keeps every holder of the top total, and lists sort Senior and Open first", () => {
    const lists = sortRankingLists(
      topOfEach(
        rankingLists([
          row("a", [[50]]),
          row("b", [[50]], later),
          row("c", [[40]]),
          row("d", [[10]], { age_group: "Open" }),
          row("e", [[10]], { age_group: "A" }),
        ]),
      ),
      "fr",
    );
    expect(lists.map((l) => [l.ageGroup, l.rows.map((r) => r.athletes[0].id)])).toEqual([
      ["Open", ["d"]],
      ["A", ["e"]],
      ["Junior", ["a", "b"]],
    ]);
  });
});
