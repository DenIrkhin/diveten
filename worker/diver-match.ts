// The diver of every name one booklet prints, decided before its rows are written
// (src/match/identity.ts).

import { clubHome, isNationalMeet, type Province } from "../src/domain/province.ts";
import type { BookletEntry, ParsedBooklet } from "../src/domain/types.ts";
import { normalizeClub } from "../src/match/clubs.ts";
import { type Appearance, assignDivers, type KnownDiver } from "../src/match/identity.ts";
import { normalizeName } from "../src/match/names.ts";

/** Who held each name in the meets a re-read replaces, one row per result. */
export interface HeldResult {
  alias_id: string;
  normalized: string;
  raw_club: string | null;
  group_name: string;
  total: number;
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
    entry.club.includes(",") ? null : clubHome(entry.club);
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
  year: number | null;
}

/** Each stored diver who has one of these names, and their results outside `replacedMeets`. */
async function storedNamesakes(d1: D1Database, names: string[], replacedMeets: string[]) {
  const aliases = (
    await d1
      .prepare(
        `SELECT a.id, a.diver_id, a.normalized, a.province, d.sex
         FROM diver_alias a JOIN diver d ON d.id = a.diver_id
         WHERE a.normalized IN (SELECT value FROM json_each(?1)) ORDER BY a.id`,
      )
      .bind(JSON.stringify(names))
      .all<AliasRow>()
  ).results;
  const history = new Map<string, Appearance[]>();
  if (aliases.length > 0) {
    const rows = await d1
      .prepare(
        `SELECT ed.diver_id, ed.raw_name, e.raw_club, e.group_name, ev.id AS event_id, ev.apparatus,
           m.id AS meet_id, CAST(substr(COALESCE(m.start_date, m.end_date), 1, 4) AS INTEGER) AS year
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
    }
  }
  return { aliases, history };
}

/**
 * The aliases a re-read keeps, so a stored page stays as it is: who held this name under this club
 * label, and among several namesakes the one with this group and total; or, when the new read prints
 * none of the name's old labels, who alone held the name.
 */
function keptAliases(printed: Printed[], held: HeldResult[]) {
  const byLabel = Map.groupBy(
    held,
    (row) => `${row.normalized}\n${normalizeClub(row.raw_club ?? "")}`,
  );
  const byName = Map.groupBy(held, (row) => row.normalized);
  const labelled = (p: Printed) =>
    byLabel.get(`${p.normalized}\n${normalizeClub(p.appearance.clubName)}`);
  const known = new Set(printed.filter((p) => labelled(p)).map((p) => p.normalized));
  const kept = new Map<string, string>();
  const matched = new Set<HeldResult>();
  const inEvent = new Set<string>();
  const keep = (p: Printed, row: HeldResult) => {
    matched.add(row);
    inEvent.add(`${p.appearance.eventId}\n${row.alias_id}`);
    kept.set(p.slot, row.alias_id);
  };
  // The stored results read again first: each stays where it was, whatever else the read finds.
  for (const p of printed) {
    const row = labelled(p)?.find(
      (r) => !matched.has(r) && r.group_name === p.appearance.group && r.total === p.total,
    );
    if (row) keep(p, row);
  }
  for (const p of printed) {
    if (kept.has(p.slot)) continue;
    const label = labelled(p);
    const rows = label ?? (known.has(p.normalized) ? undefined : byName.get(p.normalized));
    // One diver dives once in an event; and without the old label, namesakes can't be told apart.
    const row = rows?.find((r) => !inEvent.has(`${p.appearance.eventId}\n${r.alias_id}`));
    if (row && (label || new Set(rows?.map((r) => r.alias_id)).size === 1)) keep(p, row);
  }
  return kept;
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
      entry.divers.forEach((rawName, position) => {
        const normalized = normalizeName(rawName);
        if (!normalized) return;
        printed.push({
          slot: slotKey(i, j, position),
          normalized,
          pool: poolOf(entry, normalized),
          total: entry.total,
          appearance: {
            // One diver can dive a synchro event twice, with two partners; an individual one once.
            eventId: entry.divers.length > 1 ? `new:${i}:${j}` : `new:${i}`,
            meetId: "new",
            year,
            group: entry.group,
            rawName,
            clubId: null,
            clubName: event.apparatus === "team" ? "" : entry.club.trim(),
            sex: event.sex ?? null,
          },
        });
      });
    });
  });

  const normalizedNames = [...new Set(printed.map((p) => p.normalized))];
  const aliasOf = keptAliases(printed, held);
  const matches: DiverMatches = { aliasOf, newDivers: [], doubts: [], normalizedNames };
  const unmatched = printed.filter((p) => !aliasOf.has(p.slot));
  if (unmatched.length === 0) return matches;

  const { aliases, history } = await storedNamesakes(
    d1,
    [...new Set(unmatched.map((p) => p.normalized))],
    replacedMeets,
  );
  const byName = Map.groupBy(aliases, (a) => a.normalized);
  const byId = new Map(aliases.map((a) => [a.id, a]));
  const takenDivers = new Set<string>();
  const take = (aliasId: string) => {
    const diver = byId.get(aliasId)?.diver_id;
    if (diver !== undefined) takenDivers.add(diver);
  };
  for (const aliasId of aliasOf.values()) take(aliasId);
  // Results whose province is known are matched first, so a national meet's cannot take their diver.
  const groups = [...Map.groupBy(unmatched, (p) => `${p.pool} ${p.normalized}`).values()].sort(
    (a, b) => Number(a[0]?.pool === null) - Number(b[0]?.pool === null),
  );
  for (const group of groups) {
    const { pool, normalized } = group[0] as Printed;
    const known = new Map<string, KnownDiver>();
    for (const alias of byName.get(normalized) ?? []) {
      if (pool !== null && alias.province !== pool) continue;
      if (takenDivers.has(alias.diver_id) || known.has(alias.diver_id)) continue;
      known.set(alias.diver_id, {
        aliasId: alias.id,
        sex: alias.sex,
        entries: history.get(alias.diver_id) ?? [],
      });
    }
    const slots = new Map(group.map((p) => [p.appearance, p.slot]));
    for (const person of assignDivers([...slots.keys()], [...known.values()])) {
      let aliasId = person.aliasId;
      if (aliasId === null) {
        aliasId = crypto.randomUUID();
        const sexes = new Set(person.appearances.map((a) => a.sex));
        const female = sexes.has("F");
        const created: NewDiver = {
          diverId: crypto.randomUUID(),
          aliasId,
          rawName: (person.appearances[0] as Appearance).rawName,
          normalized,
          province: pool ?? "QC",
          sex: female === sexes.has("M") ? "X" : female ? "F" : "M",
        };
        matches.newDivers.push(created);
        // Namesakes of another province are never offered as duplicates.
        for (const other of person.namesakes) {
          if (byId.get(other)?.province !== created.province) continue;
          const [aliasA, aliasB] = aliasId < other ? [aliasId, other] : [other, aliasId];
          matches.doubts.push({ aliasA, aliasB });
        }
      } else {
        take(aliasId);
      }
      for (const appearance of person.appearances) {
        aliasOf.set(slots.get(appearance) as string, aliasId);
      }
    }
  }
  return matches;
}
