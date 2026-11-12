import { describe, expect, test } from "bun:test";
import { splitDiverNames } from "../src/domain/names.ts";
import { droppedScoreIndexes, expectedPoints } from "../src/domain/scoring.ts";

describe("expectedPoints (hundredths)", () => {
  test("7 judges: the two highest and the two lowest scores are dropped", () => {
    expect(expectedPoints([7.0, 6.5, 7.0, 6.5, 7.0, 6.5, 7.0], 1.5, 0)).toBe(3075);
  });

  test("5 judges: the highest and the lowest score are dropped", () => {
    expect(expectedPoints([7.5, 8.0, 8.0, 7.5, 7.0], 1.7, 0)).toBe(3910);
  });

  test("3 judges: every score counts", () => {
    expect(expectedPoints([4.5, 4.5, 4.5], 1.5, 0)).toBe(2025);
  });

  test("a 0.0 and a 10.0 filling empty judge seats are dropped like any score", () => {
    expect(expectedPoints([6.5, 6.0, 6.0, 0.0, 10.0], 1.6, 0)).toBe(2960);
  });

  test("a penalty comes off each counted score", () => {
    expect(expectedPoints([5.5, 5.5, 5.5, 5.5, 6.0, 5.5, 5.5], 1.7, 2)).toBe(1785);
  });

  test("a penalty never takes a counted score below 0", () => {
    expect(expectedPoints([1.0, 1.5, 2.0, 2.5, 3.0], 2.0, 2)).toBe(100);
  });

  test("2 judges (handstand): both scores count and their sum is scaled by 1.5", () => {
    expect(expectedPoints([8.0, 7.5], 1.0, 0)).toBe(2325);
    expect(expectedPoints([10.0, 10.0], 1.0, 0)).toBe(3000);
    expect(expectedPoints([5.5, 5.0], 1.0, 0)).toBe(1575);
  });

  test("a panel size with no rule has no expected points", () => {
    expect(expectedPoints([6.0, 6.0, 6.0, 6.0], 1.6, 0)).toBeNull();
  });
});

describe("splitDiverNames", () => {
  test("one diver keeps the printed name", () => {
    expect(splitDiverNames("EXEMPLE, Alice")).toEqual(["EXEMPLE, Alice"]);
  });

  test("a synchro pair becomes two divers", () => {
    expect(splitDiverNames("ESQUISSE;CROQUIS,Léa;Maude")).toEqual([
      "ESQUISSE, Léa",
      "CROQUIS, Maude",
    ]);
  });
});

describe("droppedScoreIndexes", () => {
  test("7 judges: returns the sorted indexes of the two lowest and two highest scores", () => {
    const dropped = droppedScoreIndexes([7.0, 6.5, 7.0, 6.5, 7.0, 6.5, 7.0]);
    expect(dropped).not.toBeNull();
    expect([...(dropped ?? [])].sort((a, b) => a - b)).toEqual([1, 3, 4, 6]);
  });

  test("2 judges: nothing is dropped", () => {
    expect(droppedScoreIndexes([8.0, 7.5])).toEqual(new Set());
  });

  test("panel size without a rule returns null", () => {
    expect(droppedScoreIndexes([6.0, 6.0, 6.0, 6.0])).toBeNull();
  });
});
