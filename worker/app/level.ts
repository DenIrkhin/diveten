import { normalizeName } from "../../src/match/names.ts";

/** The levels a meet can have; `meet.level` holds one of them or NULL (set in /admin). */
export const MEET_LEVELS = ["regional", "provincial", "national", "international"] as const;

export type MeetLevel = (typeof MEET_LEVELS)[number];

export function isMeetLevel(value: string | null | undefined): value is MeetLevel {
  return (MEET_LEVELS as readonly string[]).includes(value ?? "");
}

// Read from the normalized meet name when /admin set no level; the first match wins. Regional goes
// first: "FRJQ Capitale-Nationale, …" names a region, not a national meet.
const NAME_RULES: ReadonlyArray<readonly [MeetLevel, RegExp]> = [
  ["regional", /\bREGION|\bFRJQ\b|QUALIFICATION DES JEUX DU QUEBEC/],
  ["international", /INTERNATIONAL|CANADA CUP|COUPE CANADA/],
  ["national", /\bNATIONA|CANADA GAMES|JEUX DU CANADA/],
  ["provincial", /\bPROVINCIA|JEUX DU QUEBEC/],
];

/** A meet's level: `meet.level` when /admin set one, else the name rule, else null. */
export function meetLevel(level: string | null, name: string): MeetLevel | null {
  if (isMeetLevel(level)) return level;
  const normalized = normalizeName(name);
  for (const [rule, pattern] of NAME_RULES) {
    if (pattern.test(normalized)) return rule;
  }
  return null;
}
