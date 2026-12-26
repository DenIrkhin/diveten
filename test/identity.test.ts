import { describe, expect, test } from "bun:test";
import {
  type Appearance,
  assignDivers,
  type KnownDiver,
  type Person,
} from "../src/match/identity.ts";
import { athleteDoubt } from "../src/match/same-athlete.ts";

let events = 0;
const result = (clubName: string, group: string, year: number, eventId?: string): Appearance => ({
  eventId: eventId ?? `e${events++}`,
  meetId: `m${year}`,
  year,
  group,
  rawName: "ROY, Ana",
  clubId: null,
  clubName,
  sex: "F",
});
const diver = (aliasId: string, ...entries: Appearance[]): KnownDiver => ({
  aliasId,
  sex: "F",
  entries,
});
const chosen = (appearances: Appearance[], known: KnownDiver[]) =>
  assignDivers(appearances, known).map((p) => [p.aliasId, p.namesakes]);

describe("one name, which diver", () => {
  const ana = diver("a", result("CAMO", "C - Group", 2025));

  test("the club they have dived for, however the booklet spells it", () => {
    expect(chosen([result("CAMO(CAN)", "B - Group", 2026)], [ana])).toEqual([["a", []]]);
    expect(
      chosen(
        [result("GATINEAU Q", "B - Group", 2026)],
        [diver("g", result("GAT", "C - Group", 2025))],
      ),
    ).toEqual([["g", []]]);
  });

  test("another club is a new diver, offered as a possible duplicate", () => {
    expect(chosen([result("PCDC", "B - Group", 2026)], [ana])).toEqual([[null, ["a"]]]);
  });

  test("an age no birth year fits is another child, even at the same club", () => {
    expect(chosen([result("CAMO", "E - Group", 2027)], [ana])).toEqual([[null, []]]);
  });

  test("two clubs at one meet are two children", () => {
    const people = assignDivers(
      [result("CAMO", "B - Group", 2026), result("PCDC", "B - Group", 2026)],
      [],
    );
    expect(people.map((p) => p.appearances.length)).toEqual([1, 1]);
  });

  test("a result without a club joins only the one diver it can be", () => {
    for (const label of ["", "CAN", "TEAM QUEBEC", "MONTREAL", "MC28"]) {
      expect(chosen([result(label, "B - Group", 2026)], [ana])).toEqual([["a", []]]);
    }
    const other = diver("b", result("PCDC", "C - Group", 2025));
    expect(chosen([result("CAN", "B - Group", 2026)], [ana, other])).toEqual([[null, ["a", "b"]]]);
  });

  test("a synchro partner's club is not the diver's own", () => {
    const pair = diver("a", result("CAMO", "B - Group", 2025), result("CAMO,PCDC", "B", 2025));
    expect(chosen([result("PCDC", "B - Group", 2026)], [pair])).toEqual([[null, ["a"]]]);
    expect(chosen([result("CAMO,PCDC", "B - Group", 2026)], [pair])).toEqual([["a", []]]);
    expect(chosen([result("TDA,WINDSOR", "B - Group", 2026)], [pair])).toEqual([[null, ["a"]]]);
  });

  test("labels that share no club are never one diver's", () => {
    const pair = diver("a", result("CAMO,PCDC", "B - Group", 2025));
    expect(chosen([result("TDA", "B - Group", 2026)], [pair])).toEqual([[null, ["a"]]]);
    expect(chosen([result("PCDC", "B - Group", 2026)], [pair])).toEqual([["a", []]]);
    const people = assignDivers(
      [result("TDA", "B - Group", 2026), result("CAMO,PCDC", "B - Group", 2026)],
      [],
    );
    expect(people).toHaveLength(2);
    const athlete = (club: string) => ({
      sex: "F" as const,
      entries: [result(club, "B - Group", 2026)],
    });
    expect(athleteDoubt("same", athlete("TDA"), athlete("CAMO,PCDC"))).toBe("club");
  });

  test("a partner's club does not let another child in, alone or in a pair", () => {
    const stored = diver("a", result("CAMO", "B - Group", 2025), result("CAMO,PCDC", "B", 2025));
    expect(chosen([result("PCDC,TDA", "B - Group", 2026)], [stored])).toEqual([[null, ["a"]]]);
    const entries = (...clubs: string[]) => ({
      sex: "F" as const,
      entries: clubs.map((club) => result(club, "B - Group", 2026)),
    });
    expect(athleteDoubt("same", entries("CAMO", "CAMO,PCDC"), entries("PCDC,TDA"))).toBe("club");
    expect(athleteDoubt("same", entries("CAMO", "CAMO,PCDC"), entries("PCDC"))).toBe("club");
  });

  test("a pair naming two namesakes' clubs is neither's, offered against both", () => {
    const known = [
      diver("a", result("CAMO", "B - Group", 2025)),
      diver("b", result("PCDC", "B - Group", 2025)),
    ];
    for (const own of ["CAMO", "PCDC"]) {
      const people = assignDivers(
        [
          result(own, "B - Group", 2026),
          result("CAMO,PCDC", "B - Group", 2026),
          result("PCDC,CAMO", "B - Group", 2026),
        ],
        known,
      );
      expect(people).toHaveLength(2);
      expect(people[0]?.appearances).toHaveLength(1);
      expect(people[1]).toMatchObject({ aliasId: null, namesakes: ["a", "b"], couldBe: [0] });
    }
  });

  test("a result without a club never goes to a namesake by elimination", () => {
    const a = diver("a", result("CAMO", "B - Group", 2025));
    const b = diver("b", result("PCDC", "B - Group", 2025));
    const team = () => result("TEAM QUEBEC", "B - Group", 2026);
    // Two people of the booklet fit it, and only b is left.
    const people = assignDivers(
      [result("CAMO", "B - Group", 2026), result("MUSTANG", "B - Group", 2026), team()],
      [a, b],
    );
    expect(people[2]).toMatchObject({ aliasId: null, namesakes: ["a", "b"], couldBe: [0, 1] });
    // a already holds another result, read in an earlier pass.
    expect(chosen([team()], [{ ...a, taken: true }, b])).toEqual([[null, ["a", "b"]]]);
    // The booklet's two new children leave the one stored diver unpicked.
    const unseen = assignDivers(
      [result("CAMO", "B - Group", 2026), result("MUSTANG", "B - Group", 2026), team()],
      [b],
    );
    expect(unseen[2]).toMatchObject({ aliasId: null, namesakes: ["b"], couldBe: [0, 1] });
  });

  test("print order never chooses between two people who fit a stored diver alike", () => {
    const booklets = (first: Appearance, second: Appearance) => [
      [first, second],
      [second, first],
    ];
    const newToBoth = (people: Person[]) =>
      expect(people.map((p) => [p.aliasId, p.namesakes])).toEqual([
        [null, ["a"]],
        [null, ["a"]],
      ]);
    // A stored diver with no club history, and a booklet with two clubs.
    const blank = diver("a", result("CAN", "B - Group", 2025));
    for (const read of booklets(
      result("CAMO", "B - Group", 2026),
      result("PCDC", "B - Group", 2026),
    )) {
      newToBoth(assignDivers(read, [blank]));
    }
    // One club, two ages the stored diver's own result cannot tell apart.
    const open = diver("a", result("CAMO", "Open", 2026));
    for (const read of booklets(
      result("CAMO", "E - Group", 2026),
      result("CAMO", "A - Group", 2026),
    )) {
      newToBoth(assignDivers(read, [open]));
    }
    // One goes to a diver by club: that leaves the other no surer of the diver still open.
    const camo = diver("a", result("CAMO", "B - Group", 2025));
    const other = diver("b", result("CAN", "B - Group", 2025));
    for (const read of booklets(
      result("CAMO", "B - Group", 2026),
      result("PCDC", "B - Group", 2026),
    )) {
      const people = assignDivers(read, [camo, other]);
      expect(
        Object.fromEntries(
          people.map((p) => [p.appearances[0]?.clubName, [p.aliasId, p.namesakes]]),
        ),
      ).toEqual({ CAMO: ["a", []], PCDC: [null, ["a", "b"]] });
    }
    // Two results without a club whose ages conflict.
    for (const read of booklets(result("", "E - Group", 2026), result("", "A - Group", 2026))) {
      newToBoth(assignDivers(read, [open]));
    }
  });

  test("an ageless result beside two age groups of a club is neither's, in any order", () => {
    const e = result("CAMO", "E - Group", 2026);
    const a = result("CAMO", "A - Group", 2026);
    const open = result("CAMO", "Open", 2026);
    const final = result("CAMO", "Open", 2026);
    const orders = [
      [e, a, open, final],
      [open, e, final, a],
      [a, open, e, final],
      [final, open, a, e],
    ];
    const stored = diver("a", result("CAMO", "E - Group", 2025));
    for (const read of orders) {
      const people = assignDivers(read, [stored]);
      const groups = people.map((p) => p.appearances.map((r) => r.group));
      expect(groups.map(String).sort()).toEqual(["A - Group", "E - Group", "Open,Open"]);
      const apart = people.find((p) => p.appearances[0]?.group === "Open") as Person;
      expect(apart).toMatchObject({ aliasId: null, namesakes: ["a"] });
      expect(apart.couldBe.map((i) => people[i]?.appearances[0]?.group).sort()).toEqual([
        "A - Group",
        "E - Group",
      ]);
      expect(people.find((p) => p.appearances[0]?.group === "E - Group")?.aliasId).toBe("a");
    }
  });

  test("results set apart are offered against each other, however their club is spelled", () => {
    const spelled = assignDivers(
      [
        result("DIVEVIC", "E - Group", 2026),
        result("DIVEVIC", "A - Group", 2026),
        result("DIVEVIC", "Open", 2026),
        result("DIVE VICTORIA", "Open", 2026),
      ],
      [],
    );
    expect(spelled.map((p) => p.appearances.length)).toEqual([1, 1, 2]);
    // D fits E and B, B fits D and A: both are apart, and may be one child.
    const people = assignDivers(
      ["E", "D", "B", "A"].map((age) => result("CAMO", `${age} - Group`, 2026)),
      [],
    );
    const at = (age: string) =>
      people.findIndex((p) => p.appearances[0]?.group === `${age} - Group`);
    expect(people).toHaveLength(4);
    expect([...(people[at("B")]?.couldBe ?? [])].sort()).toEqual([at("A"), at("D")].sort());
  });

  test("a result that fits two people is offered against both", () => {
    const known = [
      diver("a", result("CAMO", "B - Group", 2025)),
      diver("b", result("PCDC", "B - Group", 2025)),
    ];
    const people = assignDivers(
      [
        result("CAMO", "B - Group", 2026),
        result("PCDC", "B - Group", 2026),
        result("CAN", "B - Group", 2026),
      ],
      known,
    );
    expect(people[2]).toMatchObject({ aliasId: null, namesakes: ["a", "b"], couldBe: [0, 1] });
  });

  test("the same-name merge pass leaves two clubs' records apart", () => {
    const athlete = (club: string) => ({
      sex: "F" as const,
      entries: [result(club, "B - Group", 2026)],
    });
    expect(athleteDoubt("same", athlete("CAMO"), athlete("PCDC"))).toBe("club");
    expect(athleteDoubt("same", athlete("CAMO"), athlete("TEAM QUEBEC"))).toBeNull();
  });
});
