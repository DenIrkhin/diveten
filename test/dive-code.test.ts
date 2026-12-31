import { describe, expect, test } from "bun:test";
import { type DecodedDive, decodeDive, diveCodeFromPath } from "../worker/dive-code.ts";

const dive = (
  group: DecodedDive["group"],
  direction: DecodedDive["direction"],
  somersaults: number,
  twists: number,
  position: DecodedDive["position"],
  flying = false,
): DecodedDive => ({ group, direction, flying, somersaults, twists, position });

describe("decodeDive", () => {
  // Every shape in the stored results: the four simple groups, flying, two-digit half
  // somersaults, twisting, armstand with and without twists, jumps with no somersault.
  test.each<[string, DecodedDive]>([
    ["101B", dive("forward", "forward", 0.5, 0, "pike")],
    ["107C", dive("forward", "forward", 3.5, 0, "tuck")],
    ["1011C", dive("forward", "forward", 5.5, 0, "tuck")],
    ["113B", dive("forward", "forward", 1.5, 0, "pike", true)],
    ["201A", dive("back", "back", 0.5, 0, "straight")],
    ["305C", dive("reverse", "reverse", 2.5, 0, "tuck")],
    ["401C", dive("inward", "inward", 0.5, 0, "tuck")],
    ["412C", dive("inward", "inward", 1, 0, "tuck", true)],
    ["5122D", dive("twisting", "forward", 1, 1, "free")],
    ["5231D", dive("twisting", "back", 1.5, 0.5, "free")],
    ["5337D", dive("twisting", "reverse", 1.5, 3.5, "free")],
    ["5461B", dive("twisting", "inward", 3, 0.5, "pike")],
    ["600A", dive("armstand", null, 0, 0, "straight")],
    ["612B", dive("armstand", "forward", 1, 0, "pike")],
    ["626C", dive("armstand", "back", 3, 0, "tuck")],
    ["633C", dive("armstand", "reverse", 1.5, 0, "tuck")],
    ["6243D", dive("armstand", "back", 2, 1.5, "free")],
    ["100A", dive("forward", "forward", 0, 0, "straight")],
    ["101F", dive("forward", "forward", 0.5, 0, null)],
    ["302E", dive("reverse", "reverse", 1, 0, null)],
  ])("%s", (code, expected) => {
    expect(decodeDive(code)).toEqual(expected);
  });

  test("a number outside the six groups is not decoded", () => {
    for (const code of ["001D", "012A", "H100A", "1141B", "121C", "5130D", "640A", "401c", ""]) {
      expect([code, decodeDive(code)]).toEqual([code, null]);
    }
  });

  test("a path segment names a code or a synchro pair's two codes", () => {
    expect(diveCodeFromPath("401C%2F201B")).toBe("401C/201B");
    expect(diveCodeFromPath("H100A")).toBe("H100A");
    // The parser stores a code printed with no position letter or short a digit: it has a page too.
    expect(diveCodeFromPath("5221")).toBe("5221");
    expect(diveCodeFromPath("31B")).toBe("31B");
    for (const segment of ["%E0", "401C%2F", "<b>"]) expect(diveCodeFromPath(segment)).toBeNull();
  });
});
