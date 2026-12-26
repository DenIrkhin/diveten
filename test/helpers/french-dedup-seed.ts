// Made-up divers for the French-name pass tests and the local proof. Every name is invented, apart
// from the screenshot pair that test/french-names.test.ts uses. Statements carry literal values so
// they can also be written to a .sql file for `wrangler d1 execute --file`.

import { frenchKeys, sameFrenchName } from "../../src/match/french.ts";
import { normalizeName, oneEditApart } from "../../src/match/names.ts";

export type SeedSex = "F" | "M" | "X";
export interface SeedEntry {
  meet: SeedMeetKey;
  club: SeedClubKey;
}
export interface SeedDiver {
  n: number;
  name: string;
  sex: SeedSex;
  entries: SeedEntry[];
}

export type SeedMeetKey = "M2005" | "M2019" | "M2021" | "M2023" | "M2026";
export type SeedClubKey = "A" | "B" | "C";

export const SEED_MEETS: Record<
  SeedMeetKey,
  { id: string; sha: string; name: string; start: string; end: string }
> = {
  M2005: {
    id: "meet-m2005",
    sha: "2005".repeat(16),
    name: "Défi fictif de Val-Clair 2005",
    start: "2005-05-14",
    end: "2005-05-14",
  },
  M2019: {
    id: "meet-m2019",
    sha: "2019".repeat(16),
    name: "Omnium fictif de Val-Clair 2019",
    start: "2019-06-01",
    end: "2019-06-02",
  },
  M2021: {
    id: "meet-m2021",
    sha: "2021".repeat(16),
    name: "Invitation fictive de Port-Neuf 2021",
    start: "2021-06-05",
    end: "2021-06-06",
  },
  M2023: {
    id: "meet-m2023",
    sha: "2023".repeat(16),
    name: "Coupe fictive d'Argentelle 2023",
    start: "2023-06-03",
    end: "2023-06-04",
  },
  M2026: {
    id: "meet-m2026",
    sha: "2026".repeat(16),
    name: "Championnat fictif de Val-Clair 2026",
    start: "2026-02-07",
    end: "2026-02-08",
  },
};

export const SEED_CLUBS: Record<SeedClubKey, { id: string; code: string; name: string }> = {
  A: { id: "club-a", code: "CAAR", name: "Club aquatique d'Argentelle" },
  B: { id: "club-b", code: "PVCL", name: "Plongeon Val-Clair" },
  C: { id: "club-c", code: "CNPN", name: "Cercle nautique de Port-Neuf" },
};

const q = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** Diver id of seed diver `n`. */
export const diverIdOf = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
/** Alias id of seed diver `n`. */
export const aliasIdOf = (n: number) => `alias-${n}`;

const EVENT_ORDINAL: Record<SeedSex, number> = { F: 1, M: 2, X: 3 };

/** One event per (meet, sex), so divers of one sex in one meet share an event. */
export function seedStatements(divers: SeedDiver[], extra: string[] = []): string[] {
  const meets = Object.entries(SEED_MEETS);
  const sourceRows = meets.map(
    ([, m]) =>
      `(${q(m.sha)}, ${q(`https://example.org/resultats/${m.id}.pdf`)}, ${q(m.sha)}, '2026-11-14T00:00:00Z', 'iss_booklet', '1.4.0', 'ingested', ${q(`iss_booklet/${m.sha}.pdf`)}, '[]')`,
  );
  const events = new Map<string, string>();
  const entryRows: string[] = [];
  const entryDiverRows: string[] = [];
  for (const diver of divers) {
    diver.entries.forEach((entry, index) => {
      const meet = SEED_MEETS[entry.meet];
      const eventKey = `${entry.meet}-${diver.sex}`;
      if (!events.has(eventKey)) {
        events.set(
          eventKey,
          `(${q(`ev-${eventKey}`)}, ${q(meet.id)}, ${EVENT_ORDINAL[diver.sex]}, ${EVENT_ORDINAL[diver.sex]}, ${q(`Open ${diver.sex} 1 m Finale`)}, ${q(diver.sex)}, 'Open', '1m', 'final')`,
        );
      }
      const entryId = `en-${diver.n}-${index}`;
      const club = SEED_CLUBS[entry.club];
      const ordinal = diver.n * 10 + index;
      entryRows.push(
        `(${q(entryId)}, ${q(`ev-${eventKey}`)}, ${ordinal}, ${ordinal}, 'Open', ${q(club.id)}, ${q(club.code)}, NULL, NULL, 100.0, 'ranked')`,
      );
      entryDiverRows.push(
        `(${q(entryId)}, 0, ${q(diverIdOf(diver.n))}, ${q(aliasIdOf(diver.n))}, ${q(diver.name)})`,
      );
    });
  }
  return [
    `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES\n${sourceRows.join(",\n")}`,
    `INSERT INTO meet (id, slug, name, city, venue, start_date, end_date, published, source_file_id) VALUES\n${meets
      .map(
        ([, m]) =>
          `(${q(m.id)}, ${q(m.sha)}, ${q(m.name)}, NULL, NULL, ${q(m.start)}, ${q(m.end)}, 1, ${q(m.sha)})`,
      )
      .join(",\n")}`,
    `INSERT INTO meet_source (meet_id, source_file_id) VALUES\n${meets.map(([, m]) => `(${q(m.id)}, ${q(m.sha)})`).join(", ")}`,
    `INSERT INTO club (id, code, name) VALUES\n${Object.values(SEED_CLUBS)
      .map((c) => `(${q(c.id)}, ${q(c.code)}, ${q(c.name)})`)
      .join(",\n")}`,
    `INSERT INTO diver (id, display_name, sex, hidden) VALUES\n${divers
      .map((d) => `(${q(diverIdOf(d.n))}, ${q(d.name)}, ${q(d.sex)}, 0)`)
      .join(",\n")}`,
    `INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES\n${divers
      .map(
        (d) =>
          `(${q(aliasIdOf(d.n))}, ${q(diverIdOf(d.n))}, ${q(d.name)}, ${q(normalizeName(d.name))})`,
      )
      .join(",\n")}`,
    `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES\n${[...events.values()].join(",\n")}`,
    `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES\n${entryRows.join(",\n")}`,
    `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES\n${entryDiverRows.join(",\n")}`,
    ...extra,
  ];
}

const FAMILIES = [
  "ALDOUIN",
  "BERTHENOT",
  "CALVIGNY",
  "DESMARQUET",
  "ELOUARD",
  "FAUBERTIN",
  "GIRODAT",
  "HUBERDEAU",
  "IRONDELAN",
  "JARDOUIN",
  "KERVILEC",
  "LAFOUINE",
  "MONTBARON",
  "NOIRFALAISE",
  "OUELVAIN",
  "PERDRISAT",
  "QUENTAULT",
  "RAVAUDET",
  "SOUBIRAN",
  "TOUPINEL",
];
const GIVENS = [
  "BASILE",
  "CELESTINE",
  "DAMIEN",
  "EUGENIE",
  "FABRICE",
  "GWENAEL",
  "HONORINE",
  "ISIDORE",
  "JOCASTE",
  "KILIAN",
];
const BASE_MEETS: SeedMeetKey[] = ["M2019", "M2021", "M2023", "M2026"];
const BASE_CLUBS: SeedClubKey[] = ["A", "B", "C"];

/** 200 base divers: 20 family names × 10 given names, the first five given names F, the rest M. */
function baseDivers(): SeedDiver[] {
  const divers: SeedDiver[] = [];
  FAMILIES.forEach((family, f) => {
    GIVENS.forEach((given, g) => {
      divers.push({
        n: divers.length + 1,
        name: `${family}, ${given}`,
        sex: g < 5 ? "F" : "M",
        entries: [
          {
            meet: BASE_MEETS[(f + g) % BASE_MEETS.length] as SeedMeetKey,
            club: BASE_CLUBS[f % BASE_CLUBS.length] as SeedClubKey,
          },
        ],
      });
    });
  });
  return divers;
}

/** One planted case: its divers, the kind of expectation and how its pairs relate. */
export interface PlantedCase {
  code: string;
  /** `same`: every pair shares a French key; `near`: the pairs are one edit apart or share a key. */
  relation: "same" | "near";
  divers: SeedDiver[];
}

let nextN = 201;
const planted = (
  code: string,
  relation: "same" | "near",
  rows: Array<[string, SeedSex, SeedMeetKey, SeedClubKey]>,
): PlantedCase => ({
  code,
  relation,
  divers: rows.map(([name, sex, meet, club]) => ({
    n: nextN++,
    name,
    sex,
    entries: [{ meet, club }],
  })),
});

// Spellings of one name merge only when their clubs don't clash, so each "same" group shares one.
export const PLANTED: PlantedCase[] = [
  planted("S1", "same", [
    ["VERCHÈRES, NOËLLE", "F", "M2019", "A"],
    ["VERCHERES, NOELE", "F", "M2023", "A"],
  ]),
  planted("S2", "same", [
    ["CŒURDEROY, ANAÏS", "F", "M2021", "A"],
    ["COEURDEROY, ANAIS", "F", "M2026", "A"],
  ]),
  planted("S3", "same", [
    ["TRUDELLE, JEAN-SÉBASTIEN", "M", "M2019", "B"],
    ["TRUDELLE, JEAN SEBASTIEN", "M", "M2026", "B"],
  ]),
  planted("S4", "same", [
    ["D'ARGENSON, MAÉLIS", "F", "M2019", "A"],
    ["DARGENSON, MAELIS", "F", "M2023", "A"],
    ["D ARGENSON, MAELIS", "F", "M2026", "A"],
  ]),
  planted("S5", "same", [
    ["ST. AUBERTIN, LUDOVIC", "M", "M2021", "C"],
    ["ST AUBERTIN, LUDOVIC", "M", "M2026", "C"],
  ]),
  planted("S6", "same", [
    ["SAINT-VALLIER, OCTAVE", "M", "M2019", "A"],
    ["ST-VALLIER, OCTAVE", "M", "M2023", "A"],
  ]),
  planted("S7", "same", [
    ["CARRIGNAN, PERRINE", "F", "M2021", "B"],
    ["CARIGNAN, PERINE", "F", "M2026", "B"],
  ]),
  planted("S8", "same", [
    ["FALARDEAU, ZÉPHIR", "M", "M2019", "C"],
    ["ZEPHIR FALARDEAU", "M", "M2023", "C"],
  ]),
  planted("N1", "near", [
    ["LAMONTAGNE, ROSALIE", "F", "M2005", "A"],
    ["LAMONTAGNI, ROSALIE", "F", "M2026", "B"],
  ]),
  planted("N2", "near", [
    ["GRONDIN, MATTÉO", "M", "M2019", "A"],
    ["GRONDINE, MATEO", "M", "M2023", "B"],
  ]),
  planted("N3", "near", [
    ["PELLERIN, JOSÉPHINE", "F", "M2021", "C"],
    ["PELLERIN, JOSEPHIN", "F", "M2026", "C"],
  ]),
  planted("N4", "near", [
    ["VACHON, ALEXIS", "M", "M2005", "B"],
    ["VACHOT, ALEXIS", "M", "M2026", "B"],
  ]),
  planted("E1", "near", [
    ["CHAMBERLAND, MAËLLE", "F", "M2019", "A"],
    ["CHAMBERLAND, NAËLLE", "F", "M2023", "B"],
  ]),
  planted("E2", "near", [
    ["LORTIE, AMÉLIA", "F", "M2021", "A"],
    ["LORTIE, AMÉLIE", "F", "M2021", "B"],
  ]),
  planted("E3", "near", [
    ["GAUVREAU, LÉA", "F", "M2019", "A"],
    ["GAUVREAU, LÉO", "M", "M2023", "A"],
  ]),
  planted("K1", "same", [
    ["MARCOUX, DOMINIQUE", "F", "M2019", "B"],
    ["MARCOUX, DOMMINIQUE", "M", "M2023", "B"],
  ]),
  planted("K2", "same", [
    ["RIOUX, ANNABELLE", "F", "M2023", "A"],
    ["RIOUX, ANABELLE", "F", "M2023", "C"],
  ]),
  planted("K3", "same", [
    ["THIBODEAU, MARGOT", "F", "M2019", "A"],
    ["THIBODDEAU, MARGOT", "F", "M2026", "A"],
  ]),
];

/** The planted case with this code. */
export function plantedCase(code: string): PlantedCase {
  const found = PLANTED.find((p) => p.code === code);
  if (!found) throw new Error(`No planted case ${code}`);
  return found;
}

/** The rejected candidate row between the two K3 divers. */
export function rejectedK3Statement(): string {
  const [a, b] = plantedCase("K3").divers.map((d) => aliasIdOf(d.n)) as [string, string];
  const [low, high] = a < b ? [a, b] : [b, a];
  return `INSERT INTO merge_candidate (id, alias_a, alias_b, score, status) VALUES ('cand-k3', ${q(low)}, ${q(high)}, 0.9, 'rejected')`;
}

export const FRENCH_DEDUP_DIVERS: SeedDiver[] = [
  ...baseDivers(),
  ...PLANTED.flatMap((p) => p.divers),
];
export const FRENCH_DEDUP_SEED: string[] = seedStatements(FRENCH_DEDUP_DIVERS, [
  rejectedK3Statement(),
]);
export const FRENCH_DEDUP_EXPECT = { merged: 9, candidates: 4, skipped: 3 };

function nearKeys(a: string, b: string): boolean {
  const keysB = frenchKeys(b);
  return frenchKeys(a).some((x) => keysB.some((y) => oneEditApart(x, y)));
}

/**
 * Over every two names of the set, "same key" or "near" holds exactly for the planted pairs and
 * groups. Throws naming the first offending pair.
 */
export function assertOnlyPlantedRelations(): void {
  const related = new Map<string, "same" | "near">();
  const pairId = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`;
  for (const p of PLANTED) {
    for (let i = 0; i < p.divers.length; i++) {
      for (let j = i + 1; j < p.divers.length; j++) {
        related.set(pairId((p.divers[i] as SeedDiver).n, (p.divers[j] as SeedDiver).n), p.relation);
      }
    }
  }
  const all = FRENCH_DEDUP_DIVERS;
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i] as SeedDiver;
      const b = all[j] as SeedDiver;
      const nameA = normalizeName(a.name);
      const nameB = normalizeName(b.name);
      const actual = sameFrenchName(nameA, nameB) ? "same" : nearKeys(nameA, nameB) ? "near" : null;
      const expected = related.get(pairId(a.n, b.n)) ?? null;
      // A near-kind case may hold a same-key pair (E2 is one edit apart, never the same key), so
      // only a missing or extra relation is an error.
      if ((expected === null) !== (actual === null) || (expected === "same" && actual !== "same")) {
        throw new Error(
          `Unplanned relation for "${a.name}" and "${b.name}": expected ${expected}, found ${actual}`,
        );
      }
    }
  }
}
