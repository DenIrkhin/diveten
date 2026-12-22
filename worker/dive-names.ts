// Plain names of dive codes such as 103B, in French and English: "Avant 1½ saut périlleux, carpé",
// "Forward 1½ somersaults, pike". The table is the iOS app's bundled file, so the web and the app
// read the same names: every dive number of World Aquatics' tables of degrees of difficulty, with
// the positions those tables list (its `source` and `date` fields).
import table from "../ios/DiveTenKit/Sources/DiveTenKit/dive-names.json" with { type: "json" };
import type { Lang } from "./i18n.ts";

/** Position letters A-D and their words. */
export const POSITIONS = new Map<string, Record<Lang, string>>(Object.entries(table.positions));
const DIVES = new Map<string, Record<Lang, string> & { positions: string }>(
  Object.entries(table.dives),
);

/**
 * The dive's name, a comma, then its position; null for a code the table lacks, such as a
 * handstand 100A, a high dive, or a synchro pair's 401C/201B.
 */
export function diveName(code: string, lang: Lang): string | null {
  const letter = code.slice(-1);
  const dive = DIVES.get(code.slice(0, -1));
  const position = POSITIONS.get(letter);
  if (dive === undefined || position === undefined || !dive.positions.includes(letter)) {
    return null;
  }
  return `${dive[lang]}, ${position[lang]}`;
}
