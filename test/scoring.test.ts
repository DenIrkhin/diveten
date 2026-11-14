import { describe, expect, test } from "bun:test";
import {
  droppedSynchroScoreIndexes,
  expectedPoints,
  expectedRipPoints,
  expectedSynchroPoints,
} from "../src/domain/scoring.ts";

describe("expectedSynchroPoints (hundredths)", () => {
  test("9 judges: execution 1-4 and synchronisation 5-9 each drop their highest and lowest", () => {
    expect(expectedSynchroPoints([8.0, 8.0, 8.0, 9.0, 8.5, 8.0, 8.0, 8.5, 7.5], 2.0, 0)).toBe(4860);
  });

  test("9 judges: a penalty comes off each counted score", () => {
    expect(expectedSynchroPoints([6.5, 7.0, 7.5, 7.0, 8.0, 7.5, 8.0, 7.5, 8.0], 3.2, 2)).toBe(5280);
  });

  test("7 judges: judges 1-2 count, judges 3-7 drop their highest and lowest", () => {
    expect(expectedSynchroPoints([8.0, 7.5, 8.0, 8.5, 9.5, 9.0, 8.5], 2.0, 0)).toBe(4980);
    expect(expectedSynchroPoints([5.0, 5.0, 6.0, 5.5, 6.0, 6.5, 6.0], 2.0, 0)).toBe(3360);
  });

  test("7 judges: a dive printed with another dive's DD fails the rule", () => {
    // A booklet printed 31.59, the rule at DD 2.7, for a dive listed at DD 2.4.
    const scores = [4.0, 4.0, 4.0, 3.5, 4.0, 4.5, 3.5];
    expect(expectedSynchroPoints(scores, 2.4, 0)).toBe(2808);
    expect(expectedSynchroPoints(scores, 2.7, 0)).toBe(3159);
  });

  test("other panel sizes have no synchro rule", () => {
    expect(expectedSynchroPoints([7.0, 7.0, 7.0, 7.0, 7.0], 2.0, 0)).toBeNull();
    expect(expectedSynchroPoints([7.0, 7.0, 7.0, 7.0, 7.0, 7.0, 7.0, 7.0], 2.0, 0)).toBeNull();
  });
});

describe("droppedSynchroScoreIndexes", () => {
  test("9 judges: one score at each end of judges 1-4 and of judges 5-9", () => {
    const dropped = droppedSynchroScoreIndexes([8.0, 8.0, 8.0, 9.0, 8.5, 8.0, 8.0, 8.5, 7.5]);
    expect(dropped).toEqual(new Set([0, 3, 7, 8]));
  });

  test("7 judges: judges 1-2 are kept, one score at each end of judges 3-7", () => {
    expect(droppedSynchroScoreIndexes([8.0, 7.5, 8.0, 8.5, 9.5, 9.0, 8.5])).toEqual(
      new Set([2, 4]),
    );
  });

  test("other panel sizes return null", () => {
    expect(droppedSynchroScoreIndexes([7.0, 7.0, 7.0, 7.0, 7.0])).toBeNull();
  });
});

describe("expectedRipPoints (hundredths)", () => {
  test("every score counts, brought to three judges' worth, times the DD", () => {
    expect(expectedRipPoints([9.5, 9.5, 9.0, 9.5, 9.5], 2.0, 0)).toBe(5640);
    expect(expectedRipPoints([5.5, 6.0, 6.5, 5.5, 7.5], 2.0, 0)).toBe(3720);
  });

  test("differs from the drop-one-at-each-end rule", () => {
    expect(expectedPoints([9.5, 9.5, 9.0, 9.5, 9.5], 2.0, 0)).toBe(5700);
  });

  test("a dive not performed scores 0; no scores has no rule", () => {
    expect(expectedRipPoints([0, 0, 0, 0, 0], 2.0, 0)).toBe(0);
    expect(expectedRipPoints([], 2.0, 0)).toBeNull();
  });
});
