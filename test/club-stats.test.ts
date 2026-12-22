// The club page's aggregates (worker/app/club-stats.ts). Every name is invented. The SQL that feeds
// them is checked through /api/v1/clubs/{id} in test/api-v1.test.ts.
import { describe, expect, test } from "bun:test";
import { ageGroupOf, type ClubStatsRow, clubStats } from "../worker/app/club-stats.ts";

let entries = 0;

/** One diver of a club entry; by default a ranked winner of an Open 3 m final. */
function row(patch: Partial<ClubStatsRow> = {}): ClubStatsRow {
  entries += 1;
  return {
    entry_id: `entry-${entries}`,
    rank: 1,
    total: 200,
    carried_total: null,
    status: "ranked",
    diver_id: "diver-a",
    display_name: "ALPHA, Anne",
    meet_id: "meet-1",
    slug: "slug-1",
    name: "Coupe d'essai",
    start_date: "2026-02-01",
    end_date: "2026-02-03",
    event_ordinal: 1,
    entry_ordinal: 1,
    sex: "F",
    age_group: "Open",
    apparatus: "3m",
    round: "final",
    ...patch,
  };
}

const finalOf = (r: ClubStatsRow) => ({
  meet_id: r.meet_id,
  sex: r.sex,
  age_group: r.age_group,
  apparatus: r.apparatus,
  diver_id: null as string | null,
});

describe("club medals", () => {
  test("only the deciding round gives medals", () => {
    const final = { ...finalOf(row()), age_group: "C - Group" };
    const stats = clubStats(
      [
        // Birth-year halves share the letter's final, so their prelims give none.
        row({ round: "prelim", age_group: "C1 - Group" }),
        row({ round: "prelim", age_group: "C2 - Group" }),
        row({ round: "semi", age_group: "D" }),
        row({ round: "repechage", age_group: "D" }),
        // The other tier of the same letter has no final, so its only round decides.
        row({ round: "prelim", age_group: "C - Group Tier II", rank: 2 }),
        // Same event at another meet, with no final there.
        row({ round: "prelim", age_group: "C - Group", meet_id: "meet-2", rank: 3 }),
        row({ round: null, apparatus: "1m" }),
      ],
      [final],
    );
    expect(stats.medals).toEqual({ gold: 1, silver: 1, bronze: 1 });
  });

  test("a preliminary whose diver went on to the group's final gives none, whatever its tier words", () => {
    const final = { ...finalOf(row()), age_group: "D - Groupe", diver_id: "diver-a" };
    const stats = clubStats(
      [
        row({ round: "prelim", age_group: "D - Groupe Espoir" }),
        // Another diver of that preliminary never dived the final: a separate division.
        row({ round: "prelim", age_group: "D - Groupe Espoir", diver_id: "diver-b", rank: 2 }),
        // An Open final does not decide a group D preliminary.
        row({ round: "prelim", age_group: "D", meet_id: "meet-2", rank: 3 }),
      ],
      [final, { ...final, meet_id: "meet-2", age_group: "Open" }],
    );
    expect(stats.medals).toEqual({ gold: 0, silver: 1, bronze: 1 });
  });

  test("visitors, exhibition entries and ranks past third give none", () => {
    const stats = clubStats(
      [row({ status: "visitor" }), row({ status: "exhibition", rank: null }), row({ rank: 4 })],
      [],
    );
    expect(stats.medals).toEqual({ gold: 0, silver: 0, bronze: 0 });
  });

  test("a synchro pair wins one medal for the club and one for each diver", () => {
    const pair = { entry_id: "pair", apparatus: "synchro_3m" as const };
    const stats = clubStats(
      [row(pair), row({ ...pair, diver_id: "diver-b", display_name: "BRAVO, Bea" })],
      [],
    );
    expect(stats.medals).toEqual({ gold: 1, silver: 0, bronze: 0 });
    expect(stats.seasons[0]?.medals).toEqual({ gold: 1, silver: 0, bronze: 0 });
    expect(stats.bestByApparatus[0]?.athletes.map((a) => a.medals.gold)).toEqual([1, 1]);
  });
});

describe("club seasons and age groups", () => {
  test("September opens a season; an undated meet belongs to none", () => {
    const stats = clubStats(
      [
        row({ meet_id: "sep", start_date: "2026-09-01" }),
        row({ meet_id: "aug", start_date: "2026-08-31", rank: 2 }),
        row({ meet_id: "aug", start_date: "2026-08-31", diver_id: "diver-b", rank: 5 }),
        row({ meet_id: "undated", start_date: null, end_date: null, diver_id: "diver-c" }),
      ],
      [],
    );
    expect(stats.seasons).toEqual([
      {
        season: "2026-2027",
        meetCount: 1,
        athleteCount: 1,
        medals: { gold: 1, silver: 0, bronze: 0 },
      },
      {
        season: "2025-2026",
        meetCount: 1,
        athleteCount: 2,
        medals: { gold: 0, silver: 1, bronze: 0 },
      },
    ]);
    expect(stats.medals).toEqual({ gold: 2, silver: 1, bronze: 0 });
  });

  test("age groups merge halves and tiers, count each diver once, and list oldest first", () => {
    const stats = clubStats(
      [
        row({ age_group: "C1" }),
        row({ age_group: "C - Group Tier II" }),
        row({ age_group: "C2", diver_id: "diver-b" }),
        row({ age_group: "Open Tier II" }),
        row({ age_group: "A - Groupe Espoir" }),
        row({ age_group: "12-14 Espoir" }),
        row({ age_group: "Other Tier II" }),
        row({ age_group: "" }),
      ],
      [],
    );
    expect(stats.ageGroups).toEqual([
      { ageGroup: "Open", athleteCount: 1 },
      { ageGroup: "A", athleteCount: 1 },
      { ageGroup: "C", athleteCount: 2 },
      { ageGroup: "12-14", athleteCount: 1 },
    ]);
    expect(ageGroupOf("Artistic")).toBeNull();
    expect(ageGroupOf("Senior Espoir")).toBe("Senior");
  });
});

describe("best athletes by apparatus", () => {
  const diver = (n: number, patch: Partial<ClubStatsRow>) =>
    row({ diver_id: `diver-${n}`, display_name: `DIVER ${n}`, rank: 9, ...patch });

  test("medals rank before totals, three per apparatus, and team events have no list", () => {
    const stats = clubStats(
      [
        diver(1, { total: 400 }),
        diver(2, { total: 150, rank: 1 }),
        diver(3, { total: 300 }),
        diver(4, { total: 250 }),
        diver(5, { apparatus: "team" }),
        diver(6, { apparatus: "1m", total: 100 }),
      ],
      [],
    );
    expect(stats.bestByApparatus.map((b) => [b.apparatus, b.athletes.map((a) => a.name)])).toEqual([
      ["1m", ["DIVER 6"]],
      ["3m", ["DIVER 2", "DIVER 1", "DIVER 3"]],
    ]);
  });

  test("a best total leaves out carried points and exhibition dives, and keeps the newer of two equals", () => {
    const stats = clubStats(
      [
        row({ total: 210, slug: "newer", event_ordinal: 7 }),
        row({ total: 210, slug: "older" }),
        row({ total: 500, carried_total: 250 }),
        row({ total: 600, status: "exhibition", rank: null }),
      ],
      [],
    );
    const best = stats.bestByApparatus[0]?.athletes[0]?.best;
    expect([best?.total, best?.meet.slug, best?.eventOrdinal]).toEqual([210, "newer", 7]);
  });
});
