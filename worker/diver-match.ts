// The diver of every name one booklet prints, decided before its rows are written
// (src/match/identity.ts).

import {
  clubHome,
  DEFAULT_PROVINCE,
  isNationalMeet,
  type Province,
} from "../src/domain/province.ts";
import { resultsSexSql } from "../src/domain/results-sex.ts";
import type { BookletEntry, ParsedBooklet } from "../src/domain/types.ts";
import { normalizeClub, withoutTierMark } from "../src/match/clubs.ts";
import {
  type Appearance,
  assignDivers,
  type KnownDiver,
  pairOfTwo,
} from "../src/match/identity.ts";
import { normalizeName } from "../src/match/names.ts";
import { birthYearConflict, clubsApart } from "../src/match/same-athlete.ts";

/** Who held each name in the meets a re-read replaces, one row per result. */
export interface HeldResult {
  alias_id: string;
  normalized: string;
  raw_club: string | null;
  group_name: string;
  total: number;
  apparatus: string | null;
  sex: "F" | "M" | "X" | null;
}

export interface NewDiver {
  diverId: string;
  aliasId: string;
  rawName: string;
  normalized: string;
  province: Province;
  sex: "F" | "M" | "X";
}

export interface DiverMatches {
  /** The alias of each printed diver, by `slotKey`. */
  aliasOf: Map<string, string>;
  newDivers: NewDiver[];
  /** Possible duplicates for the owner to decide: a new alias and a stored namesake's. */
  doubts: Array<{ aliasA: string; aliasB: string }>;
  normalizedNames: string[];
}

export const slotKey = (event: number, entry: number, position: number) =>
  `${event}:${entry}:${position}`;

/**
 * The province whose names each diver of each entry is matched among: the entry club's home; else
 * the home of a listed club the booklet prints beside the same name; else the meet's province, or
 * null at a national meet, where any province's diver can be the one.
 */
function diverPools(booklet: ParsedBooklet, meet: Province) {
  // A label naming two clubs (a synchro pair) says nothing about one diver's home.
  const entryHome = (entry: BookletEntry) =>
    entry.club.includes(",") ? null : clubHome(withoutTierMark(entry.club));
  const homes = new Map<string, Province>();
  for (const event of booklet.events) {
    for (const entry of event.entries) {
      const home = entryHome(entry);
      if (home === null) continue;
      for (const name of entry.divers) {
        const normalized = normalizeName(name);
        if (homes.get(normalized) !== "QC") homes.set(normalized, home);
      }
    }
  }
  const fallback = isNationalMeet(booklet.meet.name) ? null : meet;
  return (entry: BookletEntry, normalized: string): Province | null =>
    entryHome(entry) ?? homes.get(normalized) ?? fallback;
}

interface Printed {
  slot: string;
  normalized: string;
  pool: Province | null;
  total: number;
  appearance: Appearance;
}

interface AliasRow {
  id: string;
  diver_id: string;
  normalized: string;
  province: Province;
  sex: "F" | "M" | "X";
}

interface HistoryRow {
  diver_id: string;
  raw_name: string;
  raw_club: string | null;
  group_name: string;
  event_id: string;
  apparatus: string | null;
  meet_id: string;
  province: Province;
  year: number | null;
}

/**
 * Each stored diver who has one of these names, their results outside `replacedMeets` and the
 * provinces of those meets.
 */
async function storedNamesakes(d1: D1Database, names: string[], replacedMeets: string[]) {
  const aliases = (
    await d1
      .prepare(
        `SELECT a.id, a.diver_id, a.normalized, a.province, ${resultsSexSql("d")} AS sex
         FROM diver_alias a JOIN diver d ON d.id = a.diver_id
         WHERE a.normalized IN (SELECT value FROM json_each(?1)) ORDER BY a.id`,
      )
      .bind(JSON.stringify(names))
      .all<AliasRow>()
  ).results;
  const history = new Map<string, Appearance[]>();
  const provinces = new Map<string, Set<Province>>();
  if (aliases.length > 0) {
    const rows = await d1
      .prepare(
        `SELECT ed.diver_id, ed.raw_name, e.raw_club, e.group_name, ev.id AS event_id, ev.apparatus,
           m.id AS meet_id, m.province,
           CAST(substr(COALESCE(m.start_date, m.end_date), 1, 4) AS INTEGER) AS year
         FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id
           JOIN event ev ON ev.id = e.event_id JOIN meet m ON m.id = ev.meet_id
         WHERE ed.diver_id IN (SELECT value FROM json_each(?1))
           AND m.id NOT IN (SELECT value FROM json_each(?2))`,
      )
      .bind(
        JSON.stringify([...new Set(aliases.map((a) => a.diver_id))]),
        JSON.stringify(replacedMeets),
      )
      .all<HistoryRow>();
    for (const row of rows.results) {
      const list = history.get(row.diver_id) ?? [];
      list.push({
        eventId: row.event_id,
        meetId: row.meet_id,
        year: row.year,
        group: row.group_name,
        rawName: row.raw_name,
        clubId: null,
        clubName: row.apparatus === "team" ? "" : (row.raw_club ?? ""),
        sex: null,
      });
      history.set(row.diver_id, list);
      const held = provinces.get(row.diver_id) ?? new Set();
      provinces.set(row.diver_id, held.add(row.province));
    }
  }
  return { aliases, history, provinces };
}

// A team's name is not a club, on a stored row as on a printed one.
const clubOf = (row: HeldResult) => (row.apparatus === "team" ? "" : (row.raw_club ?? ""));

/**
 * The stored divers of one name a result of `pool` can be, by diver id, with what each held in the
 * meets being read again.
 */
function knownDivers(
  aliases: AliasRow[],
  history: Map<string, Appearance[]>,
  held: Map<string, HeldResult[]>,
  year: number | null,
  pool: Province | null,
  taken: ReadonlySet<string>,
  meet: Province,
  provinces: Map<string, Set<Province>>,
) {
  const known = new Map<string, KnownDiver & { reread: Appearance[] }>();
  // At a national meet namesakes of several home provinces fit, and where they dived says nothing.
  const oneHome = pool !== null || new Set(aliases.map((a) => a.province)).size === 1;
  for (const alias of aliases) {
    if (pool !== null && alias.province !== pool) continue;
    const diver = known.get(alias.diver_id) ?? {
      aliasId: alias.id,
      sex: alias.sex,
      entries: history.get(alias.diver_id) ?? [],
      reread: [],
      taken: taken.has(`${alias.normalized}\n${alias.diver_id}`),
    };
    for (const row of held.get(alias.id) ?? []) {
      diver.reread.push({
        eventId: "held",
        meetId: "held",
        year,
        group: row.group_name,
        rawName: row.normalized,
        clubId: null,
        clubName: clubOf(row),
        sex: row.sex,
      });
    }
    known.set(alias.diver_id, diver);
  }
  for (const [diverId, diver] of known) {
    const seen = provinces.get(diverId);
    // A result in a meet being read again is one of this province's too.
    const here = (seen?.has(meet) ?? false) || diver.reread.length > 0;
    diver.local = here && oneHome;
    // Another province's meet adds nothing to a diver known only from elsewhere: it gets a record
    // of its own, offered as a duplicate until the owner joins the two.
    if (meet !== DEFAULT_PROVINCE && seen !== undefined && !here) diver.taken = true;
  }
  return known;
}

/**
 * The newly read synchro results, by slot, that either of two children of the name can be: a re-read
 * gives these to none of the divers who held the name.
 */
async function eitherPairs(
  d1: D1Database,
  printed: Printed[],
  held: HeldResult[],
  year: number | null,
  replacedMeets: string[],
  meet: Province,
): Promise<Set<string>> {
  const heldNames = new Set(held.map((row) => row.normalized));
  const pairs = printed.filter(
    (p) => heldNames.has(p.normalized) && p.appearance.clubName.includes(","),
  );
  const either = new Set<string>();
  if (pairs.length === 0) return either;
  const names = [...new Set(pairs.map((p) => p.normalized))];
  const { aliases, history, provinces } = await storedNamesakes(d1, names, replacedMeets);
  const byName = Map.groupBy(aliases, (a) => a.normalized);
  const heldBy = Map.groupBy(held, (row) => row.alias_id);
  for (const p of pairs) {
    const known = knownDivers(
      byName.get(p.normalized) ?? [],
      history,
      heldBy,
      year,
      p.pool,
      new Set(),
      meet,
      provinces,
    );
    const stored = [...known.values()].map((d) => ({
      sex: d.sex,
      entries: [...d.entries, ...d.reread],
      local: d.local,
    }));
    const read = printed
      .filter((other) => other.normalized === p.normalized)
      .map((other) => ({ sex: other.appearance.sex, entries: [other.appearance] }));
    if (pairOfTwo(p.appearance, stored, read)) either.add(p.slot);
  }
  return either;
}

/**
 * The aliases a re-read keeps, so a stored page stays as it is: who held this name under this club
 * label, and among several namesakes the one with this group and total, also under a label read
 * differently; else who alone held the name, unless another of its results keeps its label and this
 * one's club, sex or age says it is
 * someone else's. A result under no old label that is in `either` is nobody's.
 */
function keptAliases(printed: Printed[], held: HeldResult[], either: ReadonlySet<string>) {
  const byLabel = Map.groupBy(held, (row) => `${row.normalized}\n${normalizeClub(clubOf(row))}`);
  const byName = Map.groupBy(held, (row) => row.normalized);
  const labelled = (p: Printed) =>
    byLabel.get(`${p.normalized}\n${normalizeClub(p.appearance.clubName)}`);
  const known = new Set(printed.filter((p) => labelled(p)).map((p) => p.normalized));
  const kept = new Map<string, string>();
  const keptFor = new Map<Appearance, string>();
  const matched = new Set<HeldResult>();
  const keep = (p: Printed, row: HeldResult) => {
    matched.add(row);
    kept.set(p.slot, row.alias_id);
    keptFor.set(p.appearance, row.alias_id);
  };
  // Synchro partners under one name never keep one diver between them.
  const partners = (p: Printed, row: HeldResult) =>
    p.appearance.partner !== undefined && keptFor.get(p.appearance.partner) === row.alias_id;
  // The stored results read again first: each stays where it was, whatever else the read finds.
  for (const p of printed) {
    const row = labelled(p)?.find(
      (r) =>
        !matched.has(r) &&
        !partners(p, r) &&
        r.group_name === p.appearance.group &&
        r.total === p.total,
    );
    if (row) keep(p, row);
  }
  // Several divers held the name: a result under a label read differently is still the one stored
  // result with its group and total, when only one of each is left.
  const alike = (p: Printed, name: string, group: string, total: number) =>
    !labelled(p) && name === p.normalized && group === p.appearance.group && total === p.total;
  const unread = printed.filter((p) => !kept.has(p.slot) && !either.has(p.slot));
  for (const p of unread) {
    const named = byName.get(p.normalized) ?? [];
    if (new Set(named.map((r) => r.alias_id)).size < 2) continue;
    const rows = named.filter(
      (r) => !matched.has(r) && alike(p, r.normalized, r.group_name, r.total),
    );
    const twin = unread.some((o) => o !== p && alike(p, o.normalized, o.appearance.group, o.total));
    const row = rows[0];
    if (rows.length !== 1 || !row || twin || partners(p, row)) continue;
    // Every result that diver had in the meet must allow it, not only the matched one.
    const theirs = named.filter((r) => r.alias_id === row.alias_id);
    if (!anothers(p.appearance, theirs)) keep(p, row);
  }
  for (const p of printed) {
    if (kept.has(p.slot)) continue;
    const label = labelled(p);
    const rows = label ?? byName.get(p.normalized);
    if (!rows) continue;
    // Without the old label, namesakes can't be told apart.
    const one = new Set(rows.map((r) => r.alias_id)).size === 1;
    if (!label) {
      if (!one || either.has(p.slot)) continue;
      if (known.has(p.normalized) && anothers(p.appearance, rows)) continue;
    }
    const row = one ? rows[0] : label?.find((r) => !matched.has(r) && !partners(p, r));
    if (row && !partners(p, row)) keep(p, row);
  }
  return kept;
}

/** True when a result cannot be the diver's who holds these rows of the meet being read again. */
function anothers(mine: Appearance, rows: HeldResult[]) {
  const theirs = rows.map((r) => ({ clubName: clubOf(r), group: r.group_name }));
  if (clubsApart([mine], theirs)) return true;
  if (rows.some((r) => `${r.sex}${mine.sex}` === "FM" || `${r.sex}${mine.sex}` === "MF")) {
    return true;
  }
  const stored = rows.map((r) => ({ ...mine, group: r.group_name, rawName: r.normalized }));
  return birthYearConflict([mine, ...stored]);
}

export async function matchDivers(
  d1: D1Database,
  booklet: ParsedBooklet,
  province: Province,
  held: HeldResult[] = [],
  replacedMeets: string[] = [],
): Promise<DiverMatches> {
  const poolOf = diverPools(booklet, province);
  const year = Number((booklet.meet.startDate || booklet.meet.endDate || "").slice(0, 4)) || null;
  const printed: Printed[] = [];
  booklet.events.forEach((event, i) => {
    event.entries.forEach((entry, j) => {
      const named = new Map<string, Appearance>();
      entry.divers.forEach((rawName, position) => {
        const normalized = normalizeName(rawName);
        if (!normalized) return;
        const appearance: Appearance = {
          eventId: `new:${i}`,
          meetId: "new",
          year,
          group: entry.group,
          rawName,
          clubId: null,
          clubName: event.apparatus === "team" ? "" : entry.club.trim(),
          sex: event.sex ?? null,
        };
        const namesake = named.get(normalized);
        if (namesake) {
          appearance.partner = namesake;
          namesake.partner = appearance;
        }
        named.set(normalized, appearance);
        printed.push({
          slot: slotKey(i, j, position),
          normalized,
          pool: poolOf(entry, normalized),
          total: entry.total,
          appearance,
        });
      });
    });
  });

  const normalizedNames = [...new Set(printed.map((p) => p.normalized))];
  const either = await eitherPairs(d1, printed, held, year, replacedMeets, province);
  const aliasOf = keptAliases(printed, held, either);
  const matches: DiverMatches = { aliasOf, newDivers: [], doubts: [], normalizedNames };
  const unmatched = printed.filter((p) => !aliasOf.has(p.slot));
  if (unmatched.length === 0) return matches;

  const { aliases, history, provinces } = await storedNamesakes(
    d1,
    [...new Set(unmatched.map((p) => p.normalized))],
    replacedMeets,
  );
  const byName = Map.groupBy(aliases, (a) => a.normalized);
  const byId = new Map(aliases.map((a) => [a.id, a]));
  // Who a name is already, by "name diver": a diver is one person under each of their names, so
  // spellings merged onto one diver can both be theirs.
  const taken = new Set<string>();
  const take = (aliasId: string) => {
    const alias = byId.get(aliasId);
    if (alias) taken.add(`${alias.normalized}\n${alias.diver_id}`);
  };
  for (const aliasId of aliasOf.values()) take(aliasId);
  const doubts = new Set<string>();
  const heldBy = Map.groupBy(held, (row) => row.alias_id);
  // Namesakes of another province are never offered as duplicates.
  const doubt = (created: NewDiver, other: string) => {
    const province =
      byId.get(other)?.province ?? matches.newDivers.find((d) => d.aliasId === other)?.province;
    if (province !== created.province || other === created.aliasId) return;
    const [aliasA, aliasB] =
      created.aliasId < other ? [created.aliasId, other] : [other, created.aliasId];
    if (doubts.has(`${aliasA}\n${aliasB}`)) return;
    doubts.add(`${aliasA}\n${aliasB}`);
    matches.doubts.push({ aliasA, aliasB });
  };
  // Results whose province is known are matched first, so a national meet's cannot take their diver.
  const groups = [...Map.groupBy(unmatched, (p) => `${p.pool} ${p.normalized}`).values()].sort(
    (a, b) => Number(a[0]?.pool === null) - Number(b[0]?.pool === null),
  );
  for (const group of groups) {
    const { pool, normalized } = group[0] as Printed;
    const known = knownDivers(
      byName.get(normalized) ?? [],
      history,
      heldBy,
      year,
      pool,
      taken,
      province,
      provinces,
    );
    const slots = new Map(group.map((p) => [p.appearance, p.slot]));
    const people = assignDivers(
      [...slots.keys()],
      [...known.values()],
      new Set(group.filter((p) => either.has(p.slot)).map((p) => p.appearance)),
    );
    const aliasIds: string[] = [];
    const created: Array<[NewDiver, number[], string[]]> = [];
    for (const person of people) {
      let aliasId = person.aliasId;
      if (aliasId === null) {
        aliasId = crypto.randomUUID();
        const sexes = new Set(person.appearances.map((a) => a.sex));
        const female = sexes.has("F");
        const diver: NewDiver = {
          diverId: crypto.randomUUID(),
          aliasId,
          rawName: (person.appearances[0] as Appearance).rawName,
          normalized,
          province: pool ?? "QC",
          sex: female === sexes.has("M") ? "X" : female ? "F" : "M",
        };
        matches.newDivers.push(diver);
        created.push([diver, person.couldBe, person.namesakes]);
      } else {
        take(aliasId);
      }
      aliasIds.push(aliasId);
      for (const appearance of person.appearances) {
        aliasOf.set(slots.get(appearance) as string, aliasId);
      }
    }
    for (const [diver, couldBe, namesakes] of created) {
      for (const other of namesakes) doubt(diver, other);
      for (const i of couldBe) doubt(diver, aliasIds[i] as string);
    }
  }
  return matches;
}
