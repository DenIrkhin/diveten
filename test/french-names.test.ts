import { describe, expect, test } from "bun:test";
import type { AliasPair, DiverDates, DiverObservation } from "../src/ingest/types.ts";
import {
  accentCount,
  frenchKeys,
  frenchNearCandidates,
  givenInitialOnly,
  pickKeptDiver,
  planFrenchMerges,
  sameFrenchName,
} from "../src/match/french.ts";
import { normalizeName } from "../src/match/names.ts";

function obs(
  aliasId: string,
  name: string,
  diverId: string,
  sex: "F" | "M" | "X" = "F",
  clubId: string | null = null,
): DiverObservation {
  return {
    sourceFileId: "src",
    aliasId,
    normalized: normalizeName(name),
    diverId,
    sex,
    clubId,
  };
}

describe("French key", () => {
  test("French key: accents and case fold, doubled letters collapse (screenshot pair)", () => {
    expect(frenchKeys("CAVANNAGH, LOÏC")).toEqual(["CAVANAGH,LOIC"]);
    expect(frenchKeys("CAVANAGH, LOIC")).toEqual(["CAVANAGH,LOIC"]);
    expect(sameFrenchName(normalizeName("CAVANNAGH, LOÏC"), normalizeName("Cavanagh, Loic"))).toBe(
      true,
    );
  });

  test("French key: Œ and Æ become OE and AE", () => {
    expect(sameFrenchName("BŒUF, CHLOÉ", "BOEUF, CHLOE")).toBe(true);
    expect(sameFrenchName("LÆTITIA", "LAETITIA")).toBe(true);
  });

  test("French key: name order without a comma matches either order", () => {
    expect(sameFrenchName("LOIC CAVANAGH", "CAVANAGH, LOIC")).toBe(true);
    expect(sameFrenchName("CAVANAGH LOIC", "CAVANAGH, LOIC")).toBe(true);
  });

  test("French key: apostrophes, spaces and periods in a family name read as equal", () => {
    for (const name of [
      "D'AMOURS, ANNE",
      "D’AMOURS, ANNE",
      "DAMOURS, ANNE",
      "D AMOURS, ANNE",
      "D.AMOURS, ANNE",
      "D   AMOURS, ANNE",
    ]) {
      expect(frenchKeys(name)).toEqual(["DAMOURS,ANE"]);
    }
  });

  test("French key: hyphen and space in a given name read as equal", () => {
    expect(sameFrenchName("JEAN-PHILIPPE", "JEAN PHILIPPE")).toBe(true);
    expect(sameFrenchName("TRUDELLE, JEAN-SEBASTIEN", "TRUDELLE, JEAN SEBASTIEN")).toBe(true);
  });

  test("French key: SAINT, SAINTE and ST are equal", () => {
    expect(sameFrenchName("ST-PIERRE", "ST PIERRE")).toBe(true);
    expect(sameFrenchName("ST-PIERRE", "SAINT-PIERRE")).toBe(true);
    expect(sameFrenchName("ST. PIERRE", "SAINT PIERRE")).toBe(true);
    expect(sameFrenchName("STE-ANNE, ZOE", "SAINTE ANNE, ZOE")).toBe(true);
  });

  test("French key: doubled letters", () => {
    expect(sameFrenchName("MATTHIEU", "MATHIEU")).toBe(true);
    expect(sameFrenchName("CARRIGNAN, PERRINE", "CARIGNAN, PERINE")).toBe(true);
  });

  test("French key: different people stay apart", () => {
    expect(sameFrenchName("LEA", "LEO")).toBe(false);
    expect(sameFrenchName("JULIEN", "JULIENNE")).toBe(false);
    expect(frenchKeys("JULIENNE")).toEqual(["JULIENE"]);
    expect(sameFrenchName("MARTIN, THOMAS", "THOMAS, MARTIN")).toBe(false);
  });
});

describe("kept diver", () => {
  const a = { id: "a", displayName: "VERCHERES, NOELE", lastDate: "2023-06-04" };
  const b = { id: "b", displayName: "VERCHÈRES, NOËLLE", lastDate: "2019-06-02" };

  test("more accents wins", () => {
    expect(accentCount("VERCHÈRES, NOËLLE")).toBe(2);
    expect(pickKeptDiver(a, b).keep.id).toBe("b");
  });

  test("tie: later last meet wins, null is lowest", () => {
    const plain = { ...b, displayName: "VERCHERES, NOELLE" };
    expect(pickKeptDiver(a, plain).keep.id).toBe("a");
    expect(pickKeptDiver({ ...a, lastDate: null }, plain).keep.id).toBe("b");
  });

  test("tie: smaller id wins", () => {
    const same = { ...a, id: "z", lastDate: "2023-06-04" };
    expect(pickKeptDiver(same, a).keep.id).toBe("a");
    expect(pickKeptDiver(a, same).discard.id).toBe("z");
  });
});

describe("French merge plan", () => {
  test("a group of three gives two pairs", () => {
    const plan = planFrenchMerges(
      [
        obs("a1", "D'ARGENSON, MAÉLIS", "d1"),
        obs("a2", "DARGENSON, MAELIS", "d2"),
        obs("a3", "D ARGENSON, MAELIS", "d3"),
      ],
      [],
    );
    expect(plan.pairs).toHaveLength(2);
    expect(plan.spare).toHaveLength(1);
    expect(plan.blocked).toEqual([]);
    expect(plan.skipped).toBe(0);
  });

  test("F with M gives no pair", () => {
    const plan = planFrenchMerges(
      [obs("a1", "MARCOUX, DOMINIQUE", "d1", "F"), obs("a2", "MARCOUX, DOMINIQUE.", "d2", "M")],
      [],
    );
    expect(plan).toEqual({ pairs: [], spare: [], blocked: [], skipped: 1 });
  });

  test("X with F gives one pair", () => {
    const plan = planFrenchMerges(
      [obs("a1", "MARCOUX, DOMINIQUE", "d1", "F"), obs("a2", "MARCOUX, DOMINIQUE", "d2", "X")],
      [],
    );
    expect(plan.pairs).toEqual([{ aliasA: "a1", aliasB: "a2" }]);
    expect(plan.skipped).toBe(0);
  });

  test("two F, two M and one X of one key give one F pair, one M pair, skipped 2", () => {
    const plan = planFrenchMerges(
      [
        obs("a1", "RIVARD, CAMILLE", "d1", "F"),
        obs("a2", "RIVARD, CAMILLE", "d2", "F"),
        obs("a3", "RIVARD, CAMILLE", "d3", "M"),
        obs("a4", "RIVARD, CAMILLE", "d4", "M"),
        obs("a5", "RIVARD, CAMILLE", "d5", "X"),
      ],
      [],
    );
    expect(plan.pairs).toEqual([
      { aliasA: "a1", aliasB: "a2" },
      { aliasA: "a3", aliasB: "a4" },
    ]);
    expect(plan.skipped).toBe(2);
  });

  test("a decided pair is left to /admin", () => {
    const plan = planFrenchMerges(
      [obs("a1", "RIVARD, CAMILLE", "d1"), obs("a2", "RIVARD, CAMILLE", "d2")],
      [{ aliasA: "a1", aliasB: "a2" }],
    );
    expect(plan).toEqual({ pairs: [], spare: [], blocked: [], skipped: 1 });
  });

  test("a name without a comma that matches two different comma names is ambiguous", () => {
    const plan = planFrenchMerges(
      [
        obs("a1", "OCTAVE VALOIS", "d1", "M"),
        obs("a2", "VALOIS, OCTAVE", "d2", "M"),
        obs("a3", "OCTAVE, VALOIS", "d3", "M"),
      ],
      [],
    );
    expect(plan).toEqual({ pairs: [], spare: [], blocked: [], skipped: 1 });
  });
});

describe("French near candidates", () => {
  const dates = (id: string, first: string, last: string): DiverDates => ({
    diverId: id,
    firstDate: first,
    lastDate: last,
  });
  const none: AliasPair[] = [];
  const noMap = new Map<string, string>();

  test("near: one edit apart in different meets, same sex gives one candidate", () => {
    const out = frenchNearCandidates({
      observations: [
        obs("a1", "GRONDIN, MATTÉO", "d1", "M", "c1"),
        obs("a2", "GRONDINE, MATEO", "d2", "M", "c2"),
      ],
      divers: [dates("d1", "2019-06-01", "2019-06-02"), dates("d2", "2023-06-03", "2023-06-04")],
      candidatePairs: none,
      keptOf: noMap,
    });
    expect(out).toEqual([{ aliasA: "a1", aliasB: "a2", score: 0.8 }]);
  });

  test("near: a pair that differs only at the given initial makes none", () => {
    expect(givenInitialOnly("CHAMBERLAND,MAELE", "CHAMBERLAND,NAELE")).toBe(true);
    const out = frenchNearCandidates({
      observations: [
        obs("a1", "CHAMBERLAND, MAËLLE", "d1"),
        obs("a2", "CHAMBERLAND, NAËLLE", "d2"),
      ],
      divers: [],
      candidatePairs: none,
      keptOf: noMap,
    });
    expect(out).toEqual([]);
  });

  test("near: different sex or the same key makes none", () => {
    const sex = frenchNearCandidates({
      observations: [obs("a1", "GAUVREAU, LÉA", "d1", "F"), obs("a2", "GAUVREAU, LÉO", "d2", "M")],
      divers: [],
      candidatePairs: none,
      keptOf: noMap,
    });
    const same = frenchNearCandidates({
      observations: [obs("a1", "GAUVREAU, LÉA", "d1"), obs("a2", "GAUVREAU, LEA", "d2")],
      divers: [],
      candidatePairs: none,
      keptOf: noMap,
    });
    expect(sex).toEqual([]);
    expect(same).toEqual([]);
  });

  test("near: scores 0.6, 0.8 and 1", () => {
    const pair = (clubA: string, clubB: string, spanA: string, spanB: string) =>
      frenchNearCandidates({
        observations: [
          obs("a1", "VACHON, ALEXIS", "d1", "M", clubA),
          obs("a2", "VACHOT, ALEXIS", "d2", "M", clubB),
        ],
        divers: [dates("d1", spanA, spanA), dates("d2", spanB, spanB)],
        candidatePairs: none,
        keptOf: noMap,
      })[0]?.score;
    expect(pair("c1", "c2", "2005-05-14", "2026-02-07")).toBe(0.6);
    expect(pair("c1", "c1", "2005-05-14", "2026-02-07")).toBe(0.8);
    expect(pair("c1", "c2", "2021-06-05", "2026-02-07")).toBe(0.8);
    expect(pair("c1", "c1", "2021-06-05", "2026-02-07")).toBe(1);
  });

  test("near: one candidate per diver pair, the best one", () => {
    const out = frenchNearCandidates({
      observations: [
        obs("a1", "VACHON, ALEXIS", "d1", "M"),
        obs("a2", "VACHOT, ALEXIS", "d2", "M"),
        obs("a3", "VACHOU, ALEXIS", "d2", "M"),
      ],
      divers: [],
      candidatePairs: none,
      keptOf: noMap,
    });
    expect(out).toEqual([{ aliasA: "a1", aliasB: "a2", score: 0.6 }]);
  });

  test("near: a decided pair makes none", () => {
    const out = frenchNearCandidates({
      observations: [
        obs("a1", "VACHON, ALEXIS", "d1", "M"),
        obs("a2", "VACHOT, ALEXIS", "d2", "M"),
      ],
      divers: [],
      candidatePairs: [{ aliasA: "a1", aliasB: "a2" }],
      keptOf: noMap,
    });
    expect(out).toEqual([]);
  });

  test("near: keptOf maps a merged-away diver to its kept diver", () => {
    const observations = [
      obs("a1", "VACHON, ALEXIS", "d1", "M"),
      obs("a2", "VACHOT, ALEXIS", "d2", "M"),
      obs("a3", "VACHOT, ALEXIS", "d3", "M"),
    ];
    const merged = frenchNearCandidates({
      observations,
      divers: [],
      candidatePairs: none,
      keptOf: new Map([["d3", "d1"]]),
    });
    // a3 now belongs to d1, so a1/a3 stay together and only d1/d2 pair.
    expect(merged).toEqual([{ aliasA: "a1", aliasB: "a2", score: 0.6 }]);
    const oneDiver = frenchNearCandidates({
      observations: [observations[0] as DiverObservation, observations[2] as DiverObservation],
      divers: [],
      candidatePairs: none,
      keptOf: new Map([["d3", "d1"]]),
    });
    expect(oneDiver).toEqual([]);
  });
});
