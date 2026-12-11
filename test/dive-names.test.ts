import { describe, expect, test } from "bun:test";
import table from "../ios/DiveTenKit/Sources/DiveTenKit/dive-names.json" with { type: "json" };
import { diveName } from "../worker/dive-names.ts";

// One code of each kind across the six groups, in both languages.
const SAMPLES: [code: string, en: string, fr: string][] = [
  ["101A", "Forward dive, straight", "Plongeon avant, droit"],
  ["103B", "Forward 1½ somersaults, pike", "Avant 1½ saut périlleux, carpé"],
  ["113C", "Forward flying 1½ somersaults, tuck", "Avant 1½ saut périlleux pris au vol, groupé"],
  ["1011C", "Forward 5½ somersaults, tuck", "Avant 5½ sauts périlleux, groupé"],
  ["201C", "Back dive, tuck", "Plongeon arrière, groupé"],
  ["205B", "Back 2½ somersaults, pike", "Arrière 2½ sauts périlleux, carpé"],
  ["305C", "Reverse 2½ somersaults, tuck", "Renversé 2½ sauts périlleux, groupé"],
  ["402A", "Inward 1 somersault, straight", "Retourné 1 saut périlleux, droit"],
  ["5132D", "Forward 1½ somersaults 1 twist, free", "Avant 1½ saut périlleux avec 1 vrille, libre"],
  ["5211A", "Back dive ½ twist, straight", "Plongeon arrière avec ½ vrille, droit"],
  [
    "5253B",
    "Back 2½ somersaults 1½ twists, pike",
    "Arrière 2½ sauts périlleux avec 1½ vrille, carpé",
  ],
  [
    "5337D",
    "Reverse 1½ somersaults 3½ twists, free",
    "Renversé 1½ saut périlleux avec 3½ vrilles, libre",
  ],
  ["5412B", "Inward dive 1 twist, pike", "Plongeon retourné avec 1 vrille, carpé"],
  [
    "610A",
    "Armstand dive, back to the water, straight",
    "Plongeon en équilibre, dos à l’eau, droit",
  ],
  ["612B", "Armstand forward 1 somersault, pike", "Équilibre avant 1 saut périlleux, carpé"],
  ["626C", "Armstand back 3 somersaults, tuck", "Équilibre arrière 3 sauts périlleux, groupé"],
  ["633C", "Armstand reverse 1½ somersaults, tuck", "Équilibre renversé 1½ saut périlleux, groupé"],
  [
    "6243D",
    "Armstand back 2 somersaults 1½ twists, free",
    "Équilibre arrière 2 sauts périlleux avec 1½ vrille, libre",
  ],
];

describe("dive names", () => {
  test("a code of each kind reads its name and position in both languages", () => {
    for (const [code, en, fr] of SAMPLES) {
      expect([code, diveName(code, "en"), diveName(code, "fr")]).toEqual([code, en, fr]);
    }
  });

  test("a code the table lacks has no name", () => {
    for (const code of ["H100A", "100A", "401C/201B", "5441B", "101D", "103E", "103b", "103", ""]) {
      expect([code, diveName(code, "en"), diveName(code, "fr")]).toEqual([code, null, null]);
    }
  });

  test("the table holds every World Aquatics number with positions A to D", () => {
    const dives = Object.entries(table.dives);
    expect(dives.length).toBe(142);
    for (const [number, dive] of dives) {
      expect(number).toMatch(/^[1-6]\d{2,3}$/);
      expect(dive.positions).toMatch(/^A?B?C?D?$/);
      expect(dive.positions.length).toBeGreaterThan(0);
      expect(dive.en.length).toBeGreaterThan(0);
      expect(dive.fr.length).toBeGreaterThan(0);
    }
    expect(Object.keys(table.positions)).toEqual(["A", "B", "C", "D"]);
  });
});
