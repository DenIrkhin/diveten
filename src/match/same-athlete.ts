// One athlete, one record: booklets print the same name in ways the French keys keep apart, and
// this says when two such names, with their results, are one person.

import type { Sex } from "../domain/types.ts";
import type { AliasPair, DiverObservation } from "../ingest/types.ts";
import { isCategoryCountClub, normalizeClub, withoutTierMark } from "./clubs.ts";
import { accentCount, frenchKeys } from "./french.ts";
import { byProvince } from "./names.ts";

/**
 * `same`: one French key. `junk`: equal once an age class (`19+`), `(M)`/`(NM)` or a zero typed for
 * O is dropped. `reversed`: `GIVEN, FAMILY` for `FAMILY, GIVEN`. `broken-accent`: the meet software
 * printed an accented letter as another letter (`É` as `I`, `È` as `H`, `Ë` as `K`).
 */
export type NameRelation = "same" | "junk" | "reversed" | "broken-accent";

/** What the eighth bit dropped from a Latin-1 letter leaves: é (0xE9) reads as i (0x69). */
const BROKEN: Record<string, string> = {
  é: "i",
  è: "h",
  ê: "j",
  ë: "k",
  ç: "g",
  î: "n",
  ï: "o",
  ô: "t",
  â: "b",
};

export function cleanName(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\s*(?<!\d)\d{2}\+/gu, "")
    .replace(/\s*\((?:M|NM)\)/giu, "")
    .replace(/(?<=\p{L})0|0(?=\p{L})/gu, "O")
    .trim();
}

/** `GIVEN,FAMILY` for each `FAMILY,GIVEN` key. */
function swapped(keys: string[]): string[] {
  return keys.flatMap((key) => {
    const comma = key.indexOf(",");
    return comma < 0 ? [] : [`${key.slice(comma + 1)},${key.slice(0, comma)}`];
  });
}

interface NameForms {
  printed: string[];
  clean: string[];
  /** Keys of the clean name as software that breaks accents prints it; empty without accents. */
  broken: string[];
}

function nameForms(raw: string): NameForms {
  const clean = cleanName(raw);
  const broken = clean.replace(/[éèêëçîïôâ]/giu, (ch) => BROKEN[ch.toLowerCase()] as string);
  return {
    printed: frenchKeys(raw),
    clean: frenchKeys(clean),
    broken: broken === clean ? [] : frenchKeys(broken),
  };
}

const overlaps = (a: string[], b: string[]) => a.some((key) => b.includes(key));

function relationOf(a: NameForms, b: NameForms): NameRelation | null {
  if (overlaps(a.printed, b.printed)) return "same";
  if (overlaps(a.clean, b.clean)) return "junk";
  const reversedB = swapped(b.clean);
  if (overlaps(a.clean, reversedB)) return "reversed";
  if (overlaps(a.broken, b.clean) || overlaps(a.broken, reversedB)) return "broken-accent";
  if (overlaps(b.broken, a.clean) || overlaps(b.broken, swapped(a.clean))) return "broken-accent";
  return null;
}

/** How two printed names can be one name, or null. */
export function athleteNameRelation(rawA: string, rawB: string): NameRelation | null {
  return relationOf(nameForms(rawA), nameForms(rawB));
}

/** One result of a diver, as far as identity needs it. */
export interface AthleteEntry {
  eventId: string;
  meetId: string;
  /** Year the meet starts; null when the booklet has no date. */
  year: number | null;
  group: string;
  /** The printed name, which can carry an age class (`19+`). */
  rawName: string;
  clubId: string | null;
  clubName: string | null;
}

export interface Athlete {
  sex: Sex;
  entries: AthleteEntry[];
}

/**
 * Youngest and oldest age that plausibly dives in an age group; A to E allow diving up. `FA` and
 * `MB` are the same letters printed with the sex.
 */
function ageRange(entry: AgeEntry): { min: number; max: number | null } {
  const masters = /(?<!\d)(\d{2})\+/u.exec(`${entry.rawName} ${entry.group}`);
  if (masters) return { min: Number(masters[1]), max: null };
  const letter = /^[FM]?([A-E])\d?(?=$|\s)/u.exec(entry.group)?.[1];
  if (letter === "A") return { min: 12, max: 18 };
  if (letter === "B") return { min: 10, max: 15 };
  if (letter === "C") return { min: 8, max: 13 };
  if (letter === "D") return { min: 7, max: 11 };
  if (letter === "E") return { min: 5, max: 9 };
  const range = /^\d{1,2}-(\d{1,2})(?!\d)/u.exec(entry.group);
  return { min: 5, max: range ? Number(range[1]) : null };
}

/** What an age group says about a birth year. */
type AgeEntry = Pick<AthleteEntry, "year" | "group" | "rawName">;

/** True when no birth year fits every result. */
export function birthYearConflict(entries: AgeEntry[]): boolean {
  let notBefore = Number.NEGATIVE_INFINITY;
  let notAfter = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    if (entry.year === null) continue;
    const { min, max } = ageRange(entry);
    if (max !== null) notBefore = Math.max(notBefore, entry.year - max);
    notAfter = Math.min(notAfter, entry.year - min);
  }
  return notBefore > notAfter;
}

export function clubKey(name: string): string {
  return normalizeClub(withoutTierMark(name))
    .replace(/\([A-Z]+\)/gu, "")
    .replace(/^L['`’]/u, "")
    .replace(/[^A-Z0-9]/gu, "")
    .replace(/S$/u, "");
}

/** The club, under one spelling, of every result of both that names it. */
export function sharedClub(a: Athlete, b: Athlete): string | null {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of a.entries) {
    if (entry.clubId !== null) ids.add(entry.clubId);
    if (entry.clubName !== null) names.add(clubKey(entry.clubName));
  }
  names.delete("");
  for (const entry of b.entries) {
    if (
      (entry.clubId !== null && ids.has(entry.clubId)) ||
      (entry.clubName !== null && names.has(clubKey(entry.clubName)))
    ) {
      return entry.clubName;
    }
  }
  return null;
}

// Printed where a club goes, but naming none, by `clubKey`: a country, a Jeux du Québec region
// (their qualifying meets print it for the club), or a name cut before it says which club. A label
// starting with `TEAM` and a category count (`MC28`, `FC1 8`) name none either.
const NOT_CLUBS = new Set(
  (
    "AUS AUT BEL BRA CAN CDA CHN COL CUB CZE DEN ESP FIN FRA GBR GER GRE HKG HUN IND IRL ITA " +
    "JAM JPN KOR MAS MEX NED NOR NZL PHI POL PUR ROU RSA SGP SUI SWE TPE UKR USA VEN " +
    "BOURASSA CAPITALE CHAUDIERE LANAUDIERE LAURENTIDE LAVAL LSL MONTREAL OUTAOUAI RICHELIEU " +
    "RIVESUD CLUBDEPL"
  ).split(" "),
);

/** Spellings booklets print for one club, by `clubKey`. */
const CLUB_SPELLINGS: Record<string, string> = {
  BDA: "BOARDWORK",
  BOI: "BOISFRANC",
  CLUBMUSTA: "MUSTANG",
  DIVECALGA: "CALGARY",
  DIVECALGARY: "CALGARY",
  FCDC: "FORESTCTY",
  GATINEAU: "GAT",
  GATINEAUQ: "GAT",
  KGTCDIVIN: "KGTC",
  OPTIMAL: "OPT",
  POINTECLA: "PCDC",
  REVOLUTION: "REV",
  SSWRD: "SSWR",
  VICTORIAD: "DIVEVIC",
  WHITEROCK: "SSWR",
  WRD: "SSWR",
};

/**
 * The one club a printed label says the diver dives for, as keys; none for a non-club, or for a
 * label naming two clubs (a synchro pair), which says nothing about which is whose.
 */
export function realClubs(label: string, group: string): string[] {
  const clubs = [...new Set(namedClubs(label, group))];
  return clubs.length === 1 ? clubs : [];
}

/** Every club a printed label names, as keys. */
export function namedClubs(label: string, group: string): string[] {
  if (isCategoryCountClub(label, group, null)) return [];
  return label.split(",").flatMap((part) => {
    if (/^\s*TEAM\b|^\s*[FMG][A-F]\s*\d[\d\s]*$/iu.test(part)) return [];
    const key = clubKey(part);
    if (!key || NOT_CLUBS.has(key)) return [];
    return [CLUB_SPELLINGS[key] ?? key];
  });
}

/** One club; booklets cut a long name short, so six letters in common at the start are enough. */
export function sameClub(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 6 && long.startsWith(short);
}

const noneShared = (a: string[], b: string[]) =>
  a.length > 0 && b.length > 0 && !a.some((club) => b.some((other) => sameClub(club, other)));

/**
 * True when the club labels of two sets of results say they are two people's: they name no club in
 * common, or one side's own club (not a synchro partner's) is none the other side names.
 */
export function clubsApart(a: ClubLabel[], b: ClubLabel[]): boolean {
  const named = (results: ClubLabel[]) =>
    results.flatMap((r) => namedClubs(r.clubName ?? "", r.group));
  const own = (results: ClubLabel[]) =>
    results.flatMap((r) => realClubs(r.clubName ?? "", r.group));
  return (
    noneShared(named(a), named(b)) || noneShared(own(a), named(b)) || noneShared(named(a), own(b))
  );
}

/** One result's printed club label. */
export interface ClubLabel {
  clubName: string | null;
  group: string;
}

export type AthleteDoubt = "sex" | "same-event" | "age" | "accent" | "club" | "same-meet";

/**
 * Why two records with related names may be two people, or null. A broken accent is always a
 * doubt: `LIA` for `LÉA` are also two real first names, of two sisters. One name under two
 * unrelated clubs is two people until the owner says otherwise. The other variants need a
 * shared club, and reversed names must never be at one meet, where `MARTIN, THOMAS` and
 * `THOMAS, MARTIN` would both be.
 */
export function athleteDoubt(relation: NameRelation, a: Athlete, b: Athlete): AthleteDoubt | null {
  if ((a.sex === "F" && b.sex === "M") || (a.sex === "M" && b.sex === "F")) return "sex";
  const events = new Set(a.entries.map((entry) => entry.eventId));
  if (b.entries.some((entry) => events.has(entry.eventId))) return "same-event";
  if (birthYearConflict([...a.entries, ...b.entries])) return "age";
  if (relation === "same") return clubsApart(a.entries, b.entries) ? "club" : null;
  if (relation === "broken-accent") return "accent";
  if (sharedClub(a, b) === null) return "club";
  if (relation === "reversed") {
    const meets = new Set(a.entries.map((entry) => entry.meetId));
    if (b.entries.some((entry) => meets.has(entry.meetId))) return "same-meet";
  }
  return null;
}

export interface NamedDiver {
  id: string;
  displayName: string;
  entries: number;
  lastDate: string | null;
  /**
   * For reversed names: how many stored names use this one's family name as a family name and its
   * given name as a given name. 0 otherwise.
   */
  orderVotes: number;
}

/**
 * The record that keeps its name when the names differ: a name without junk; for reversed names the
 * order other names support, then more results; then more accents, more results, the later meet and
 * the smaller id.
 */
export function pickAthleteName<T extends NamedDiver>(
  relation: NameRelation,
  a: T,
  b: T,
): { keep: T; discard: T } {
  const clean = (d: T) => Number(cleanName(d.displayName) === d.displayName.normalize("NFC"));
  const order =
    clean(a) - clean(b) ||
    a.orderVotes - b.orderVotes ||
    (relation === "reversed" ? a.entries - b.entries : 0) ||
    accentCount(a.displayName) - accentCount(b.displayName) ||
    a.entries - b.entries ||
    (a.lastDate ?? "").localeCompare(b.lastDate ?? "") ||
    (a.id < b.id ? 1 : -1);
  return order > 0 ? { keep: a, discard: b } : { keep: b, discard: a };
}

export interface VariantPlanInput {
  /** Observations with `rawName`; the first one of an alias stands for it. */
  observations: DiverObservation[];
  candidatePairs: AliasPair[];
  /** Aliases no earlier pass has matched; null to plan every stored pair too. */
  newAliases: ReadonlySet<string> | null;
  /** Discarded diver id → kept diver id, from this run's merges. */
  keptOf: ReadonlyMap<string, string>;
}

export interface VariantPlan {
  /** Pairs for the Worker to decide and merge. */
  pairs: AliasPair[];
  /** Pairs of a new name that relates, directly or through others, to two stored athletes. */
  ambiguous: AliasPair[];
}

/** Alias pairs of two divers whose names are variants, at least one of the two new. */
export function planNameVariantPairs(input: VariantPlanInput): VariantPlan {
  const plans = byProvince(input.observations).map((observations) =>
    provinceVariantPairs({ ...input, observations }),
  );
  return {
    pairs: plans.flatMap((plan) => plan.pairs),
    ambiguous: plans.flatMap((plan) => plan.ambiguous),
  };
}

function provinceVariantPairs(input: VariantPlanInput): VariantPlan {
  const root = (id: string): string => {
    const seen = new Set<string>();
    let current = id;
    while (!seen.has(current)) {
      seen.add(current);
      current = input.keptOf.get(current) ?? current;
    }
    return current;
  };
  const records = new Map<string, { id: string; diver: string; sex: Sex; forms: NameForms }>();
  for (const obs of input.observations) {
    if (records.has(obs.aliasId) || obs.rawName === undefined) continue;
    records.set(obs.aliasId, {
      id: obs.aliasId,
      diver: root(obs.diverId),
      sex: obs.sex,
      forms: nameForms(obs.rawName),
    });
  }
  const sorted = [...records.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const buckets = new Map<string, typeof sorted>();
  for (const record of sorted) {
    const { clean, broken } = record.forms;
    for (const key of new Set([...clean, ...swapped(clean), ...broken, ...swapped(broken)])) {
      const list = buckets.get(key);
      if (list) list.push(record);
      else buckets.set(key, [record]);
    }
  }
  const diverPair = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  const planned = new Set<string>();
  for (const pair of input.candidatePairs) {
    const a = records.get(pair.aliasA);
    const b = records.get(pair.aliasB);
    if (a && b) planned.add(diverPair(a.diver, b.diver));
  }
  // Athletes joined by related names, so no chain of merges joins two stored ones.
  const parent = new Map<string, string>();
  const group = (diver: string): string => {
    let current = diver;
    for (let next = parent.get(current); next !== undefined; next = parent.get(current)) {
      current = next;
    }
    return current;
  };
  const found: Array<{ diver: string; pair: AliasPair }> = [];
  for (const record of sorted) {
    const { clean, broken } = record.forms;
    for (const key of [...clean, ...swapped(clean), ...broken, ...swapped(broken)]) {
      for (const other of buckets.get(key) as typeof sorted) {
        if (other.diver === record.diver) continue;
        if (
          (record.sex === "F" && other.sex === "M") ||
          (record.sex === "M" && other.sex === "F")
        ) {
          continue;
        }
        const relation = relationOf(record.forms, other.forms);
        if (relation === null) continue;
        const from = group(record.diver);
        const to = group(other.diver);
        if (from !== to) parent.set(from, to);
        // One French key is the French pass's own merge, with its own guard on ambiguous names.
        if (relation === "same") continue;
        if (input.newAliases && !input.newAliases.has(record.id)) continue;
        const id = diverPair(record.diver, other.diver);
        if (planned.has(id)) continue;
        planned.add(id);
        found.push({
          diver: record.diver,
          pair:
            record.id < other.id
              ? { aliasA: record.id, aliasB: other.id }
              : { aliasA: other.id, aliasB: record.id },
        });
      }
    }
  }
  const stored = new Map<string, Set<string>>();
  if (input.newAliases) {
    for (const record of sorted) {
      if (input.newAliases.has(record.id)) continue;
      const key = group(record.diver);
      const divers = stored.get(key);
      if (divers) divers.add(record.diver);
      else stored.set(key, new Set([record.diver]));
    }
  }
  const plan: VariantPlan = { pairs: [], ambiguous: [] };
  for (const { diver, pair } of found) {
    const several = (stored.get(group(diver))?.size ?? 0) > 1;
    (several ? plan.ambiguous : plan.pairs).push(pair);
  }
  return plan;
}
