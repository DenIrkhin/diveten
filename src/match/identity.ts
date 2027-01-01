// Which diver a printed name is. Two children can share a name, so a name alone never joins two
// results: the club must be one the diver has dived for, and the age groups must fit one birth
// year. Anything else is a new diver, offered to the owner as a possible duplicate. A wrong split is
// undone by a merge; a wrong join puts one child's scores on another child's page.

import type { Sex } from "../domain/types.ts";
import {
  type AthleteEntry,
  birthYearConflict,
  clubsApart,
  namedClubs,
  realClubs,
  sameClub,
} from "./same-athlete.ts";

/** One result under a name: from a booklet being read, or already stored for a diver. */
export interface Appearance extends AthleteEntry {
  /** The event's sex; null when the event names none. */
  sex: Sex | null;
  /** The printed club label; empty for none and for a team event's team name. */
  clubName: string;
  /** Their synchro partner printed under the same name: never the same person. */
  partner?: Appearance;
}

/** A stored diver who has the name, with every result of theirs. */
export interface KnownDiver {
  /** An alias of this diver that holds the name. */
  aliasId: string;
  sex: Sex;
  entries: Appearance[];
  /** Their results in the meets being read again: no history, only whose clubs a pair can name. */
  reread?: Appearance[];
  /** Never picked, only offered to the owner: someone else in this booklet, or held apart. */
  taken?: boolean;
  /**
   * Has dived in the booklet's province: wins among namesakes of one club, takes a result without a
   * club, and counts alone for a synchro pair that one athlete's records claim.
   */
  local?: boolean;
}

/** The appearances of one person in one booklet. */
export interface Person {
  appearances: Appearance[];
  /** The stored diver's alias, or null for a new diver. */
  aliasId: string | null;
  /** Stored divers of this name who may be this new diver: for the owner to decide. */
  namesakes: string[];
  /** This booklet's other people, by index, whom this person's results could also be. */
  couldBe: number[];
}

const sexesClash = (a: Sex | null, b: Sex | null) =>
  (a === "F" && b === "M") || (a === "M" && b === "F");

interface Cluster {
  appearances: Appearance[];
  clubs: string[];
  sex: Sex | null;
  couldBe: Cluster[];
  /**
   * Set for results that either of two children can be, never a stored diver's: results with the
   * same value are kept together.
   */
  unsure?: string;
}

/** A result and the one club it names as the diver's own. */
type Clubbed = [Appearance, string[]];

/** What one child of the name has dived. */
export interface Child {
  sex: Sex | null;
  entries: Appearance[];
  local?: boolean;
}

const hasClubOf = (clubs: string[], others: string[]) =>
  clubs.some((club) => others.some((other) => sameClub(club, other)));

/**
 * True when the result can be this person's: not beside them in one entry, one sex, one birth year,
 * no other club.
 */
function fits(appearance: Appearance, cluster: Pick<Cluster, "appearances" | "sex">) {
  return (
    !(appearance.partner && cluster.appearances.includes(appearance.partner)) &&
    !sexesClash(appearance.sex, cluster.sex) &&
    !birthYearConflict([...cluster.appearances, appearance]) &&
    !clubsApart([appearance], cluster.appearances)
  );
}

function add(cluster: Cluster, appearance: Appearance, clubs: string[]) {
  cluster.appearances.push(appearance);
  cluster.clubs.push(...clubs);
  if (cluster.sex !== "F" && cluster.sex !== "M") cluster.sex = appearance.sex;
}

/**
 * True when a label naming two clubs (a synchro pair) names the own club of more than one child of
 * the name, so either can be the one and the other club the partner's. `stored` are separate
 * divers; a result of `read`, from this booklet, may be any of them that shares its club.
 */
export function pairOfTwo(pair: Appearance, stored: Child[], read: Child[]): boolean {
  const named = namedClubs(pair.clubName, pair.group);
  if (named.length < 2 || realClubs(pair.clubName, pair.group).length > 0) return false;
  const claims = (children: Child[]) =>
    children.flatMap(({ sex, entries, local }) => {
      if (sexesClash(sex, pair.sex) || birthYearConflict([...entries, pair])) return [];
      const own = entries.flatMap((entry) => realClubs(entry.clubName, entry.group));
      return hasClubOf(own, named) ? [{ own, local }] : [];
    });
  const claimed = claims(stored);
  // One athlete can hold a record per province under one club: the one of this province counts.
  const here = claimed.filter((c) => c.local);
  const [only] = here;
  const divers =
    only && here.length === 1 && claimed.every((c) => hasClubOf(c.own, only.own)) ? here : claimed;
  const all = [...divers, ...claims(read)];
  return divers.length > 1 || all.some((a) => all.some((b) => !hasClubOf(a.own, b.own)));
}

/**
 * The people one booklet's results under one name are. Two clubs at one meet are two people, and so
 * are age groups no birth year fits. A result without a club of its own (none printed, a country, a
 * provincial team or a synchro pair's two) goes with the only person it fits, except a pair that
 * two children's clubs are in, or one of `either`. A club's result that fits two results no one
 * child can hold both of (an ageless one beside two age groups) is kept apart from both.
 */
function peopleOf(
  appearances: Appearance[],
  stored: Child[],
  either: ReadonlySet<Appearance>,
): Cluster[] {
  const clubbed: Clubbed[] = [];
  const clubless: Appearance[] = [];
  for (const appearance of appearances) {
    const clubs = realClubs(appearance.clubName, appearance.group);
    if (clubs.length > 0) clubbed.push([appearance, clubs]);
    else clubless.push(appearance);
  }
  const clusters: Cluster[] = [];
  const open = (appearance: Appearance, clubs: string[], couldBe: Cluster[] = []) => {
    const cluster: Cluster = { appearances: [], clubs: [], sex: null, couldBe };
    add(cluster, appearance, clubs);
    clusters.push(cluster);
    return cluster;
  };
  const setApart = (
    appearance: Appearance,
    clubs: string[],
    couldBe: Cluster[],
    unsure: string,
  ) => {
    const same = clusters.find((c) => c.unsure === unsure && fits(appearance, c));
    if (same) add(same, appearance, clubs);
    else open(appearance, clubs, couldBe).unsure = unsure;
  };
  const together = ([a, clubs]: Clubbed, [b, others]: Clubbed) =>
    hasClubOf(clubs, others) && fits(a, { appearances: [b], sex: b.sex });
  // Which results are apart is settled before any is grouped, so print order decides nothing.
  const between: Clubbed[] = [];
  for (const result of clubbed) {
    const mates = clubbed.filter((other) => together(result, other));
    if (mates.some((a) => mates.some((b) => !together(a, b)))) {
      between.push(result);
      continue;
    }
    const [appearance, clubs] = result;
    const home = clusters.find((c) => hasClubOf(clubs, c.clubs) && fits(appearance, c));
    if (home) add(home, appearance, clubs);
    else open(appearance, clubs);
  }
  for (const [appearance, clubs] of between) {
    // Those already set apart are offered too; which results go together depends only on the rest.
    const homes = clusters.filter((c) => hasClubOf(clubs, c.clubs) && fits(appearance, c));
    const settled = homes.filter((c) => c.unsure === undefined);
    setApart(appearance, clubs, homes, `between ${settled.map((home) => clusters.indexOf(home))}`);
  }
  for (const appearance of clubless) {
    const homes = clusters.filter((c) => c.unsure === undefined && fits(appearance, c));
    const read = clusters.map((c) => ({ sex: c.sex, entries: c.appearances }));
    if (either.has(appearance) || pairOfTwo(appearance, stored, read)) {
      const pair = namedClubs(appearance.clubName, appearance.group).sort().join();
      setApart(appearance, [], homes, pair);
    } else if (homes.length === 1) add(homes[0] as Cluster, appearance, []);
    else open(appearance, [], homes);
  }
  return clusters;
}

/**
 * Matches one booklet's results under one name to the stored divers who have it. A diver is taken
 * when exactly one of those the results fit has dived for the club; or, when either side prints no
 * club, when exactly one diver fits at all and the result fits no two people of the booklet. Each
 * stored diver is at most one person of a booklet, and nobody's when two of its people fit them as
 * well as each other: print order never chooses.
 * A label naming two clubs (a synchro pair) is neither's history, but results whose labels share no
 * club are never one diver's. A pair that either of two children can be, and a club's result that
 * fits two people of the booklet, is a diver of its own, for the owner to place; `either` are the
 * pairs the caller already found to be such, from results not passed here.
 */
export function assignDivers(
  appearances: Appearance[],
  known: KnownDiver[],
  either: ReadonlySet<Appearance> = new Set(),
): Person[] {
  const knownClubs = known.map((diver) =>
    diver.entries.flatMap((entry) => realClubs(entry.clubName, entry.group)),
  );
  const clusters = peopleOf(
    appearances,
    known.map(({ sex, entries, reread = [], local }) => ({
      sex,
      entries: [...entries, ...reread],
      local,
    })),
    either,
  );
  const fitting = clusters.map((cluster) =>
    known.flatMap((diver, i) => {
      if (sexesClash(diver.sex, cluster.sex)) return [];
      return birthYearConflict([...diver.entries, ...cluster.appearances]) ? [] : [i];
    }),
  );
  // True when another person of the booklet has as good a claim to diver `i`: it has dived for one
  // of their clubs, or, where no club history decides, it has no diver of its own club and could be
  // them.
  const rivalled = (c: number, i: number, byClub: boolean) =>
    clusters.some((other, o) => {
      if (o === c || other.unsure !== undefined || !fitting[o]?.includes(i)) return false;
      if (hasClubOf(other.clubs, knownClubs[i] as string[])) return true;
      if (byClub) return false;
      const elsewhere = fitting[o].some((j) => hasClubOf(other.clubs, knownClubs[j] as string[]));
      return !elsewhere && !clubsApart(other.appearances, (known[i] as KnownDiver).entries);
    });
  // Each person is matched alone: what another picked never narrows their choice, and `rivalled`
  // keeps two of them off one diver.
  const chosen = clusters.map((cluster, c) => {
    const free = (fitting[c] as number[]).filter((i) => !known[i]?.taken);
    let sameHistory = free.filter((i) => hasClubOf(cluster.clubs, knownClubs[i] as string[]));
    const local = sameHistory.filter((i) => known[i]?.local);
    if (local.length === 1) sameHistory = local;
    let pick: number | undefined;
    if (cluster.unsure !== undefined) return pick;
    const byClub = sameHistory.length === 1;
    if (byClub) pick = sameHistory[0];
    // Never by elimination: a result that fits two people of the booklet, or a second stored diver
    // who already has another result of it, is not the last one's.
    else if (sameHistory.length === 0 && cluster.couldBe.length === 0) {
      // With no club to tell namesakes apart, only those who have dived in this province stay.
      const fits = fitting[c] as number[];
      const stay =
        cluster.clubs.length === 0 && fits.length > 1 ? fits.filter((i) => known[i]?.local) : fits;
      const open = free.filter((i) => stay.includes(i));
      const possible = stay.filter(
        (i) => !clubsApart(cluster.appearances, (known[i] as KnownDiver).entries),
      );
      const [only] = open;
      if (
        only !== undefined &&
        open.length === 1 &&
        possible.length === 1 &&
        possible[0] === only
      ) {
        if (cluster.clubs.length === 0 || (knownClubs[only] as string[]).length === 0) pick = only;
      }
    }
    if (pick !== undefined && rivalled(c, pick, byClub)) pick = undefined;
    return pick;
  });
  return clusters.map((cluster, c) => {
    const pick = chosen[c];
    return {
      appearances: cluster.appearances,
      aliasId: pick === undefined ? null : (known[pick] as KnownDiver).aliasId,
      namesakes:
        pick === undefined
          ? (fitting[c] as number[]).map((i) => (known[i] as KnownDiver).aliasId)
          : [],
      couldBe: pick === undefined ? cluster.couldBe.map((other) => clusters.indexOf(other)) : [],
    };
  });
}
