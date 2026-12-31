import { describe, expect, test } from "bun:test";
import type { DiverObservation } from "../src/ingest/types.ts";
import { isCategoryCountClub, normalizeClub, withoutTierMark } from "../src/match/clubs.ts";
import {
  codePointLength,
  generateCandidates,
  nameOrderCandidates,
  normalizeName,
  oneEditApart,
  oneEditCandidates,
} from "../src/match/names.ts";

describe("match names", () => {
  test("normalization and exact identity inputs", () => {
    expect(normalizeName("  Élodie   TREMBLAY  ")).toBe("ELODIE TREMBLAY");
    expect(normalizeName("Zoé   Calque")).toBe("ZOE CALQUE");
    expect(normalizeName("Tremblay, Élodie-Anne")).toBe("TREMBLAY, ELODIE-ANNE");
    expect(normalizeName("FICTIF, Jean-Noël")).toBe("FICTIF, JEAN-NOEL");

    // Exact identity across sources
    const nameA = normalizeName("FICTIF, Élodie");
    const nameB = normalizeName("FICTIF, Elodie");
    expect(nameA).toBe("FICTIF, ELODIE");
    expect(nameA).toBe(nameB);
  });

  test("each one-edit operation vs transposition and two edits", () => {
    // Insertion
    expect(oneEditApart("CALQUE, ZOE", "CALQUE, ZO")).toBe(true);
    // Deletion
    expect(oneEditApart("CALQUE, ZO", "CALQUE, ZOE")).toBe(true);
    // Substitution
    expect(oneEditApart("FICTIF, ELODIA", "FICTIF, ELODIE")).toBe(true);

    // Exact match is not one edit apart
    expect(oneEditApart("FICTIF, ELODIE", "FICTIF, ELODIE")).toBe(false);

    // Transposition counts as two edits
    expect(oneEditApart("AB", "BA")).toBe(false);
    expect(oneEditApart("FICTIF, EOLID", "FICTIF, ELOID")).toBe(false);

    // Two edits (two deletions / insertions / substitutions)
    expect(oneEditApart("CALQUE, ZOE", "CALQUE, Z")).toBe(false);
    expect(oneEditApart("FICTIF, ELODIE", "FICTIF, ALODIA")).toBe(false);
  });

  test("candidate generation respects sex, club, diver id, and deduplication", () => {
    const obsElodie1: DiverObservation = {
      sourceFileId: "sha-1",
      aliasId: "alias-1",
      normalized: "FICTIF, ELODIE",
      diverId: "diver-1",
      sex: "F",
      clubId: "club-x",
    };
    const obsElodi1: DiverObservation = {
      sourceFileId: "sha-1",
      aliasId: "alias-2",
      normalized: "FICTIF, ELODI",
      diverId: "diver-2",
      sex: "F",
      clubId: "club-x",
    };

    // 1. Same club, same sex (F), different diver -> candidate generated
    const candidates = generateCandidates([obsElodie1, obsElodi1]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].aliasA).toBe("alias-1");
    expect(candidates[0].aliasB).toBe("alias-2");
    const expectedScore = 1 - 1 / codePointLength("FICTIF, ELODIE");
    expect(candidates[0].score).toBeCloseTo(expectedScore, 5);

    // 2. Same name repeated across events does not create extra or duplicate candidates
    const obsElodieEvent2: DiverObservation = {
      ...obsElodie1,
    };
    const candidatesRepeated = generateCandidates([obsElodie1, obsElodieEvent2, obsElodi1]);
    expect(candidatesRepeated).toHaveLength(1);

    // 3. Same canonical diver (already merged) -> skipped
    const obsSameDiver: DiverObservation = {
      sourceFileId: "sha-1",
      aliasId: "alias-3",
      normalized: "FICTIF, ELODIA",
      diverId: "diver-1", // same as obsElodie1
      sex: "F",
      clubId: "club-x",
    };
    const candidatesSameDiver = generateCandidates([obsElodie1, obsSameDiver]);
    expect(candidatesSameDiver).toHaveLength(0);

    // 4. Different clubs -> skipped
    const obsDifferentClub: DiverObservation = {
      ...obsElodi1,
      clubId: "club-y",
    };
    expect(generateCandidates([obsElodie1, obsDifferentClub])).toHaveLength(0);

    // 5. Unknown / null club -> skipped
    const obsNullClub: DiverObservation = {
      ...obsElodi1,
      clubId: null,
    };
    expect(generateCandidates([obsElodie1, obsNullClub])).toHaveLength(0);

    // 6. Sex: F vs M -> skipped; mixed/unknown (X) -> skipped
    const obsMale: DiverObservation = {
      ...obsElodi1,
      sex: "M",
    };
    expect(generateCandidates([obsElodie1, obsMale])).toHaveLength(0);

    const obsMixedX: DiverObservation = {
      ...obsElodie1,
      sex: "X",
    };
    expect(generateCandidates([obsMixedX, obsElodi1])).toHaveLength(0);

    // 7. Stable canonical alias ordering (aliasA < aliasB)
    const reversedInput = generateCandidates([obsElodi1, obsElodie1]);
    expect(reversedInput[0].aliasA).toBe("alias-1");
    expect(reversedInput[0].aliasB).toBe("alias-2");
  });

  test("name-order candidates pair a comma-less name with LAST, First across booklets and clubs", () => {
    const make = (
      aliasId: string,
      normalized: string,
      diverId: string,
      sex: DiverObservation["sex"],
      sourceFileId: string,
      clubId: string | null,
    ): DiverObservation => ({ sourceFileId, aliasId, normalized, diverId, sex, clubId });

    // 1. Across booklets and clubs
    const across = generateCandidates([
      make("alias-1", "JANE DOE", "diver-1", "F", "sha-1", "club-x"),
      make("alias-2", "DOE, JANE", "diver-2", "F", "sha-2", "club-y"),
    ]);
    expect(across).toEqual([{ aliasA: "alias-1", aliasB: "alias-2", score: 1 }]);

    // 2. In place
    expect(
      generateCandidates([
        make("alias-1", "DOE JANE", "diver-1", "F", "sha-1", null),
        make("alias-2", "DOE, JANE", "diver-2", "F", "sha-2", null),
      ]),
    ).toHaveLength(1);

    // 3. Three words, turned around and in place
    expect(
      generateCandidates([
        make("alias-1", "MARIE CLAIRE DOE", "diver-1", "F", "sha-1", null),
        make("alias-2", "DOE, MARIE CLAIRE", "diver-2", "F", "sha-2", null),
      ]),
    ).toHaveLength(1);
    expect(
      generateCandidates([
        make("alias-1", "DOE MARIE CLAIRE", "diver-1", "F", "sha-1", null),
        make("alias-2", "DOE, MARIE CLAIRE", "diver-2", "F", "sha-2", null),
      ]),
    ).toHaveLength(1);

    // 4. F never pairs with M; X pairs with either
    expect(
      generateCandidates([
        make("alias-1", "SAM ROE", "diver-1", "M", "sha-1", null),
        make("alias-2", "ROE, SAM", "diver-2", "F", "sha-2", null),
      ]),
    ).toHaveLength(0);
    for (const other of ["F", "M"] as const) {
      expect(
        generateCandidates([
          make("alias-1", "SAM ROE", "diver-1", "X", "sha-1", null),
          make("alias-2", "ROE, SAM", "diver-2", other, "sha-2", null),
        ]),
      ).toHaveLength(1);
    }

    // 5. Same diver, a single word, and two comma names pair with nothing
    expect(
      generateCandidates([
        make("alias-1", "JANE DOE", "diver-1", "F", "sha-1", null),
        make("alias-2", "DOE, JANE", "diver-1", "F", "sha-2", null),
      ]),
    ).toHaveLength(0);
    expect(
      generateCandidates([
        make("alias-1", "DOE", "diver-1", "F", "sha-1", null),
        make("alias-2", "DOE, DOE", "diver-2", "F", "sha-2", null),
      ]),
    ).toHaveLength(0);
    expect(
      nameOrderCandidates([
        make("alias-1", "DOE, JANE", "diver-1", "F", "sha-1", null),
        make("alias-2", "JANE, DOE", "diver-2", "F", "sha-2", null),
      ]),
    ).toHaveLength(0);

    // 6. Two hits: both spellings are different divers
    expect(
      generateCandidates([
        make("alias-1", "JANE DOE", "diver-1", "F", "sha-1", null),
        make("alias-2", "DOE, JANE", "diver-2", "F", "sha-2", null),
        make("alias-3", "JANE, DOE", "diver-3", "F", "sha-3", null),
      ]),
    ).toHaveLength(2);

    // 7. A pair both rules find keeps its one-edit score
    const overlap = [
      make("alias-1", "DOE JANE", "diver-1", "F", "sha-1", "club-x"),
      make("alias-2", "DOE, JANE", "diver-2", "F", "sha-1", "club-x"),
    ];
    const expectedScore = 1 - 1 / codePointLength("DOE, JANE");
    const combined = generateCandidates(overlap);
    expect(combined).toHaveLength(1);
    expect(combined[0].score).toBeCloseTo(expectedScore, 5);
    expect(oneEditCandidates(overlap)).toEqual(combined);

    // 8. Repeated observations of one alias still give one pair
    const repeated = make("alias-1", "JANE DOE", "diver-1", "F", "sha-1", null);
    expect(
      generateCandidates([
        repeated,
        { ...repeated, sourceFileId: "sha-3" },
        make("alias-2", "DOE, JANE", "diver-2", "F", "sha-2", null),
      ]),
    ).toHaveLength(1);
  });
});

describe("match clubs", () => {
  test("normalizeClub trims, removes accents, and collapses spaces", () => {
    expect(normalizeClub("  Club   X  ")).toBe("CLUB X");
    expect(normalizeClub("Équipe  D")).toBe("EQUIPE D");
    expect(normalizeClub("ESPCLUBX")).toBe("ESPCLUBX");
    // The key keeps a tier mark: merges recorded with it must still undo.
    expect(normalizeClub("T1 CLUBX")).toBe("T1 CLUBX");
  });

  test("withoutTierMark drops the tier printed before a club", () => {
    expect(withoutTierMark("T1 CLUBX")).toBe("CLUBX");
    expect(withoutTierMark(" t2  Club North ")).toBe("Club North");
    for (const club of ["T1", "T1CLUBX", "CLUBX T1"]) expect(withoutTierMark(club)).toBe(club);
  });

  test("isCategoryCountClub recognizes tiered and mixed group codes", () => {
    expect(isCategoryCountClub("FC2 5", "C - Groupe", 5)).toBe(true);
    expect(isCategoryCountClub("FC2 5", "C2 - Groupe", 5)).toBe(true);
    expect(isCategoryCountClub("FC2T2 5", "C2 - Groupe", 5)).toBe(true);
    expect(isCategoryCountClub("OMixe 5", "Mixed", 5)).toBe(true);
    // Group A with 10 dives, not tier A1 with none.
    expect(isCategoryCountClub("MA10", "A - Groupe", 10)).toBe(true);
    expect(isCategoryCountClub("FC2 5", "B - Groupe", 5)).toBe(false);
  });

  test("isCategoryCountClub recognizes count tokens with group context", () => {
    // Matching category and count
    expect(isCategoryCountClub("FB 5", "B - Groupe", 5)).toBe(true);
    expect(isCategoryCountClub("ME 3", "E - Groupe", 3)).toBe(true);
    expect(isCategoryCountClub("MOpen 5", "Senior", 5)).toBe(true);
    expect(isCategoryCountClub("GOpen 5", "Open", 5)).toBe(true);
    expect(isCategoryCountClub("GOpen 5", "Senior ESP", 5)).toBe(true);

    // Mismatched group
    expect(isCategoryCountClub("FB 5", "C - Groupe", 5)).toBe(false);
    expect(isCategoryCountClub("MOpen 5", "A - Groupe", 5)).toBe(false);

    // Mismatched dive count
    expect(isCategoryCountClub("FB 5", "B - Groupe", 4)).toBe(false);
    expect(isCategoryCountClub("ME 3", "E - Groupe", 2)).toBe(false);

    // An entry read from a standings page has no dives: the group decides alone
    expect(isCategoryCountClub("FB 5", "B - Groupe", null)).toBe(true);
    expect(isCategoryCountClub("FB 5", "C - Groupe", null)).toBe(false);
    expect(isCategoryCountClub("CLUBX", "B - Groupe", null)).toBe(false);

    // Ordinary multi-word club or non-count club
    expect(isCategoryCountClub("CLUBX NORTH", "B - Groupe", 5)).toBe(false);
    expect(isCategoryCountClub("CLUBX", "Senior", 5)).toBe(false);
    expect(isCategoryCountClub("ESPCLUBX", "Senior", 5)).toBe(false);
    expect(isCategoryCountClub("", "B - Groupe", 5)).toBe(false);
  });
});
