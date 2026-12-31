// What a World Aquatics dive number says about the dive (Part Four, Article 2): its group, take-off
// direction, somersaults, twists and position. Only the number is read; a code outside that
// numbering (a jump `001B`, a `H100A`) is not decoded.

export type DiveDirection = "forward" | "back" | "reverse" | "inward";

export type DiveGroup = DiveDirection | "twisting" | "armstand";

export type DivePosition = "straight" | "pike" | "tuck" | "free";

export interface DecodedDive {
  group: DiveGroup;
  /** Take-off direction; null for the armstand dive without a somersault (600). */
  direction: DiveDirection | null;
  flying: boolean;
  somersaults: number;
  twists: number;
  /** Null for a position letter the numbering does not define (E, F). */
  position: DivePosition | null;
}

const DIRECTIONS: Record<string, DiveDirection> = {
  "1": "forward",
  "2": "back",
  "3": "reverse",
  "4": "inward",
};

const POSITIONS: Record<string, DivePosition> = { A: "straight", B: "pike", C: "tuck", D: "free" };

// The most half somersaults a number states: 5½ somersaults (1011).
const MAX_HALF_SOMERSAULTS = 11;

/** One dive code such as `401C` or `5231D`; null when its number is not one of the six groups. */
export function decodeDive(code: string): DecodedDive | null {
  const match = /^(\d{3,4})([A-Z])$/.exec(code);
  if (match === null) return null;
  const [, number, letter] = match;
  const [first, second, third, fourth] = number;
  const position = POSITIONS[letter] ?? null;
  const dive = (
    group: DiveGroup,
    direction: DiveDirection | null,
    halfSomersaults: number,
    halfTwists: number,
    flying = false,
  ): DecodedDive => ({
    group,
    direction,
    flying,
    somersaults: halfSomersaults / 2,
    twists: halfTwists / 2,
    position,
  });

  // Twisting: 5, direction, half somersaults, half twists.
  if (first === "5") {
    const direction = DIRECTIONS[second];
    if (fourth === undefined || direction === undefined || fourth === "0") return null;
    return dive("twisting", direction, Number(third), Number(fourth));
  }
  // Armstand: 6, direction (forward, back, reverse), half somersaults, then half twists if any.
  if (first === "6") {
    const direction = second === "4" ? undefined : DIRECTIONS[second];
    if (direction === undefined && !(second === "0" && third === "0" && fourth === undefined)) {
      return null;
    }
    return dive("armstand", direction ?? null, Number(third), Number(fourth ?? 0));
  }
  // Forward, back, reverse, inward: group, flying (1) or not (0), half somersaults. Only the
  // 5½ somersaults take two digits for them.
  const direction = DIRECTIONS[first];
  if (direction === undefined || (second !== "0" && second !== "1")) return null;
  const halves = Number(number.slice(2));
  if (halves > MAX_HALF_SOMERSAULTS || (fourth !== undefined && (second !== "0" || halves < 10))) {
    return null;
  }
  return dive(direction, direction, halves, 0, second === "1");
}

/**
 * A dives-table code: one dive, or a synchro pair's two (`401C/201B`). Every code the parser
 * stores has a page, so one printed with no position letter (`5221`) or short a digit (`31B`) too.
 */
const DIVE_CODE = /^H?\d{2,4}[A-Z]?(?:\/H?\d{2,4}[A-Z]?)?$/;

/** The code a `/dives/{code}` path segment names (a pair's `/` is sent as `%2F`); null if none. */
export function diveCodeFromPath(segment: string): string | null {
  try {
    const code = decodeURIComponent(segment);
    return DIVE_CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

export function decodeDiveCode(code: string): Array<{ code: string; decoded: DecodedDive | null }> {
  return code.split("/").map((part) => ({ code: part, decoded: decodeDive(part) }));
}
