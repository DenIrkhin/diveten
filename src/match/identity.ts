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
}

/** A stored diver who has the name, with every result of theirs. */
export interface KnownDiver {
  /** An alias of this diver that holds the name. */
  aliasId: string;
  sex: Sex;
  entries: Appearance[];
  /** Never picked, only offered to the owner: someone else in this booklet, or held apart. */
  taken?: boolean;
  /** Has results in the booklet's province: wins among namesakes of one club. */
  local?: boolean;
}

/** The appearances of one person in one booklet. */
export interface Person {
  appearances: Appearance[];
  /** The stored diver's alias, or null for a new diver. */
  aliasId: string | null;
  /** Stored divers of this name who may be this new diver: for the owner to decide. */
  namesakes: string[];
  /** This booklet's other people, by index, whom a result without a club could also be. */
  couldBe: number[];
}

const sexesClash = (a: Sex | null, b: Sex | null) =>
  (a === "F" && b === "M") || (a === "M" && b === "F");

interface Cluster {
  appearances: Appearance[];
  clubs: string[];
  sex: Sex | null;
  couldBe: Cluster[];
}

const hasClubOf = (clubs: string[], others: string[]) =>
  clubs.some((club) => others.some((other) => sameClub(club, other)));

const namedBy = (appearances: Appearance[]) =>
  appearances.flatMap((a) => namedClubs(a.clubName, a.group));

/** True when the result can be this person's: one sex, one birth year, no other club. */
function fits(appearance: Appearance, cluster: Cluster) {
  return (
    !sexesClash(appearance.sex, cluster.sex) &&
    !birthYearConflict([...cluster.appearances, appearance]) &&
    !clubsApart(namedBy([appearance]), namedBy(cluster.appearances))
  );
}

function add(cluster: Cluster, appearance: Appearance, clubs: string[]) {
  cluster.appearances.push(appearance);
  cluster.clubs.push(...clubs);
  if (cluster.sex !== "F" && cluster.sex !== "M") cluster.sex = appearance.sex;
}

/**
 * The people one booklet's results under one name are. Two clubs at one meet are two people, and so
 * are age groups no birth year fits. A result without a club of its own (none printed, a country, a
 * provincial team or a synchro pair's two) goes with the only person it fits.
 */
function peopleOf(appearances: Appearance[]): Cluster[] {
  const clubbed: Array<[Appearance, string[]]> = [];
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
  };
  for (const [appearance, clubs] of clubbed) {
    const home = clusters.find((c) => hasClubOf(clubs, c.clubs) && fits(appearance, c));
    if (home) add(home, appearance, clubs);
    else open(appearance, clubs);
  }
  for (const appearance of clubless) {
    const homes = clusters.filter((c) => fits(appearance, c));
    if (homes.length === 1) add(homes[0] as Cluster, appearance, []);
    else open(appearance, [], homes);
  }
  return clusters;
}

/**
 * Matches one booklet's results under one name to the stored divers who have it. A diver is taken
 * when exactly one of those the results fit has dived for the club; or, when either side prints no
 * club, when exactly one diver fits at all. Each stored diver is at most one person of a booklet.
 * A label naming two clubs (a synchro pair) is neither's history, but results whose labels share no
 * club are never one diver's.
 */
export function assignDivers(appearances: Appearance[], known: KnownDiver[]): Person[] {
  const knownClubs = known.map((diver) =>
    diver.entries.flatMap((entry) => realClubs(entry.clubName, entry.group)),
  );
  const clusters = peopleOf(appearances);
  const fitting = clusters.map((cluster) =>
    known.flatMap((diver, i) => {
      if (sexesClash(diver.sex, cluster.sex)) return [];
      return birthYearConflict([...diver.entries, ...cluster.appearances]) ? [] : [i];
    }),
  );
  const taken = new Set<number>();
  const chosen = clusters.map((cluster, c) => {
    const free = (fitting[c] as number[]).filter((i) => !taken.has(i) && !known[i]?.taken);
    let sameHistory = free.filter((i) => hasClubOf(cluster.clubs, knownClubs[i] as string[]));
    const local = sameHistory.filter((i) => known[i]?.local);
    if (local.length === 1) sameHistory = local;
    let pick: number | undefined;
    if (sameHistory.length === 1) pick = sameHistory[0];
    else if (sameHistory.length === 0 && free.length === 1) {
      const only = free[0] as number;
      const own = cluster.clubs.length === 0 || (knownClubs[only] as string[]).length === 0;
      const stored = (known[only] as KnownDiver).entries;
      if (own && !clubsApart(namedBy(cluster.appearances), namedBy(stored))) pick = only;
    }
    if (pick !== undefined) taken.add(pick);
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
