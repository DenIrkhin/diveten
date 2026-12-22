import { describe, expect, test } from "bun:test";
import type { FinalRow } from "../worker/app/club-stats.ts";
import { compareDivers, type TotalsPair } from "../worker/app/compare.ts";
import type { DiverHistoryRow } from "../worker/app/data.ts";

/** A result of `dives` 30-point dives unless `over` says otherwise. */
function row(slug: string, dives: number, over: Partial<DiverHistoryRow> = {}): DiverHistoryRow {
  const stored = Array.from({ length: dives }, (_, i) => [i + 1, 30 * (i + 1), 30, null, "101B"]);
  return {
    slug,
    name: slug,
    city: null,
    start_date: "2026-02-12",
    end_date: "2026-02-12",
    event_ordinal: 1,
    title: "Event",
    sex: "F",
    age_group: "13-14",
    apparatus: "1m",
    round: "final",
    entry_ordinal: 1,
    rank: 4,
    total: 30 * dives,
    status: "ranked",
    club: null,
    club_id: null,
    has_dives: dives > 0 ? 1 : 0,
    group_name: "",
    carried_total: null,
    event_dives: dives,
    dives: JSON.stringify(stored),
    ...over,
  };
}

const compare = (a: DiverHistoryRow[], b: DiverHistoryRow[], finals: FinalRow[] = []) =>
  compareDivers(
    { athlete: { id: "a" }, results: a },
    { athlete: { id: "b" }, results: b },
    finals,
    "en",
  );

const sides = (pairs: TotalsPair[]) =>
  pairs.map((pair) =>
    pair.map((best) => (best ? `${best.result.slug}:${best.result.apparatus}:${best.dives}` : "-")),
  );

describe("compareDivers", () => {
  test("totals on different dive counts, age groups or boards are never side by side", () => {
    const { totals } = compare(
      [row("a", 6), row("b", 5, { apparatus: "3m" })],
      [row("c", 5), row("d", 5, { apparatus: "3m", age_group: "15-16" })],
    );
    expect(sides(totals)).toEqual([
      ["-", "c:1m:5"],
      ["a:1m:6", "-"],
      ["b:3m:5", "-"],
      ["-", "d:3m:5"],
    ]);
  });

  test("the same key pairs up; a synchro total never pairs with a mixed or individual one", () => {
    const synchro = (slug: string, sex: "F" | "X") =>
      row(slug, 5, { apparatus: "synchro_3m", sex });
    const { totals } = compare(
      [row("a", 6, { age_group: "13-14 - Groupe" }), synchro("s", "F")],
      [row("b", 6), synchro("x", "X"), row("i", 5, { apparatus: "3m" })],
    );
    expect(sides(totals)).toEqual([
      ["a:1m:6", "b:1m:6"],
      ["-", "i:3m:5"],
      ["s:synchro_3m:5", "-"],
      ["-", "x:synchro_3m:5"],
    ]);
  });

  test("exhibition, team and totals with unknown dives are left out of totals", () => {
    const { totals, seasons } = compare(
      [row("a", 6, { status: "exhibition" }), row("t", 6, { apparatus: "team" })],
      [row("b", 0, { total: 200 })],
    );
    expect(totals).toEqual([]);
    expect(seasons).toEqual([]);
  });

  test("a season opens on September 1; an undated meet is in none", () => {
    const { seasons } = compare(
      [row("aug", 6, { start_date: "2026-08-31" }), row("none", 6, { start_date: null })],
      [row("sep", 6, { start_date: "2026-09-01" })],
    );
    expect(seasons.map((s) => [s.season, sides(s.totals)])).toEqual([
      ["2026-2027", [["-", "sep:1m:6"]]],
      ["2025-2026", [["aug:1m:6", "-"]]],
    ]);
  });

  test("medals follow the club page's rule: a prelim counts only when it decides", () => {
    // Meet "p" has a final of its prelim's event; "q" has none.
    const final: FinalRow = {
      slug: "p",
      sex: "F",
      age_group: "13-14",
      apparatus: "1m",
      diver_id: null,
    };
    const { medals } = compare(
      [
        row("f", 6, { rank: 1 }),
        row("p", 6, { rank: 1, round: "prelim" }),
        row("q", 6, { rank: 1, round: "prelim" }),
        row("s", 6, { rank: 1, round: "semi" }),
        row("v", 6, { rank: 2, status: "visitor" }),
        row("e", 6, { rank: null, status: "exhibition" }),
        row("h", 6, { rank: 3, round: null }),
        row("four", 6),
      ],
      [row("g", 6, { rank: 2, apparatus: "3m" })],
      [final],
    );
    expect(medals).toEqual([
      {
        apparatus: "1m",
        mixed: false,
        counts: [
          { gold: 2, silver: 0, bronze: 1 },
          { gold: 0, silver: 0, bronze: 0 },
        ],
      },
      {
        apparatus: "3m",
        mixed: false,
        counts: [
          { gold: 0, silver: 0, bronze: 0 },
          { gold: 0, silver: 1, bronze: 0 },
        ],
      },
    ]);
  });

  test("shared meets list each diver's results event by event, in booklet order", () => {
    const { meets } = compare(
      [row("m", 6, { event_ordinal: 3, total: 1 }), row("only-a", 6)],
      [row("only-b", 6), row("m", 6, { event_ordinal: 2 }), row("m", 6, { event_ordinal: 3 })],
    );
    expect(
      meets.map((m) => [
        m.slug,
        m.events.map((e) => [e.event.event_ordinal, e.results.map((r) => r.map((x) => x.total))]),
      ]),
    ).toEqual([
      [
        "m",
        [
          [2, [[], [180]]],
          [3, [[1], [180]]],
        ],
      ],
    ]);
  });
});
