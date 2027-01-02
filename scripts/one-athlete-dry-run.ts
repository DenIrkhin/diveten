// Lists what `bun run ingest --merge-existing-names` would merge while DIVETEN_AUTO_MERGE is on
// (otherwise that run only lists those pairs in Duplicates), and what it leaves to a person.
// Reads a copy of the D1 database (SQLite file) and writes Markdown; it changes nothing.
//   bun scripts/one-athlete-dry-run.ts <d1.sqlite> <report.md>

import { Database } from "bun:sqlite";
import { resultsSexSql } from "../src/domain/results-sex.ts";
import type { DiverObservation } from "../src/ingest/types.ts";
import { pickKeptDiver } from "../src/match/french.ts";
import { normalizeName } from "../src/match/names.ts";
import {
  type Athlete,
  type AthleteDoubt,
  type AthleteEntry,
  athleteDoubt,
  athleteNameRelation,
  cleanName,
  type NameRelation,
  pickAthleteName,
  planNameVariantPairs,
  sharedClub,
} from "../src/match/same-athlete.ts";

const [dbPath, reportPath] = Bun.argv.slice(2);
if (!dbPath || !reportPath) {
  console.error("usage: bun scripts/one-athlete-dry-run.ts <d1.sqlite> <report.md>");
  process.exit(1);
}
const db = new Database(dbPath, { readonly: true });

const observations = db
  .query<DiverObservation, []>(
    `SELECT DISTINCT m.source_file_id AS sourceFileId, ed.alias_id AS aliasId,
       da.normalized, da.province, ed.diver_id AS diverId, ${resultsSexSql("d")} AS sex,
       e.club_id AS clubId,
       da.raw_name AS rawName
     FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id JOIN event ev ON ev.id = e.event_id
       JOIN meet m ON m.id = ev.meet_id JOIN diver_alias da ON da.id = ed.alias_id
       JOIN diver d ON d.id = ed.diver_id
     ORDER BY sourceFileId, aliasId`,
  )
  .all();
// The Worker blocks a merge on any decision between the two athletes, whichever spelling it names.
const candidates = db
  .query<{ diverA: string; diverB: string; status: string }, []>(
    `SELECT a.diver_id AS diverA, b.diver_id AS diverB, mc.status FROM merge_candidate mc
       JOIN diver_alias a ON a.id = mc.alias_a JOIN diver_alias b ON b.id = mc.alias_b`,
  )
  .all();

interface Diver extends Athlete {
  id: string;
  displayName: string;
  hidden: number;
  lastDate: string | null;
  entries: (AthleteEntry & { province: string })[];
}
const divers = new Map<string, Diver>();
for (const row of db
  .query<
    AthleteEntry & {
      diverId: string;
      displayName: string;
      sex: Diver["sex"];
      hidden: number;
      date: string | null;
      province: string;
    },
    []
  >(
    `SELECT ed.diver_id AS diverId, d.display_name AS displayName, ${resultsSexSql("d")} AS sex,
       d.hidden,
       ev.id AS eventId, m.id AS meetId, COALESCE(m.end_date, m.start_date) AS date, m.province,
       CAST(substr(COALESCE(m.start_date, m.end_date), 1, 4) AS INTEGER) AS year,
       e.group_name AS "group", ed.raw_name AS rawName, c.id AS clubId, c.name AS clubName
     FROM entry_diver ed JOIN diver d ON d.id = ed.diver_id JOIN entry e ON e.id = ed.entry_id
       JOIN event ev ON ev.id = e.event_id JOIN meet m ON m.id = ev.meet_id
       LEFT JOIN club c ON c.id = e.club_id`,
  )
  .all()) {
  let diver = divers.get(row.diverId);
  if (!diver) {
    diver = {
      id: row.diverId,
      displayName: row.displayName,
      sex: row.sex,
      hidden: row.hidden,
      lastDate: null,
      entries: [],
    };
    divers.set(row.diverId, diver);
  }
  diver.entries.push(row);
  if (row.date !== null && row.date > (diver.lastDate ?? "")) diver.lastDate = row.date;
}

const aliases = new Map(observations.map((o) => [o.aliasId, o]));
const keptOf = new Map<string, string>();
const rootOf = (id: string): Diver => {
  let current = id;
  for (let next = keptOf.get(current); next !== undefined; next = keptOf.get(current)) {
    current = next;
  }
  return divers.get(current) as Diver;
};

/** `NAME` (club, years, results). */
function describe(diver: Diver): string {
  const clubs = [...new Set(diver.entries.flatMap((e) => (e.clubName ? [e.clubName] : [])))];
  const years = diver.entries.flatMap((e) => (e.year === null ? [] : [e.year]));
  const span =
    years.length === 0
      ? "no date"
      : [...new Set([Math.min(...years), Math.max(...years)])].join("–");
  return `**${diver.displayName}** (${clubs.slice(0, 3).join(" / ") || "no club"}, ${span}, ${diver.entries.length} result${diver.entries.length === 1 ? "" : "s"})`;
}

type Doubt = AthleteDoubt | "province";

/** The Worker's doubt: one province's results never join a diver known only from others. */
function doubtOf(relation: NameRelation, a: Diver, b: Diver): Doubt | null {
  const provinces = new Set(a.entries.map((entry) => entry.province));
  const apart =
    provinces.size > 0 &&
    b.entries.length > 0 &&
    !b.entries.some((entry) => provinces.has(entry.province));
  return apart ? "province" : athleteDoubt(relation, a, b);
}

type Variant = Exclude<NameRelation, "same">;
const RELATION: Record<Variant, string> = {
  reversed: "First and family name printed the other way round",
  "broken-accent": "French accent printed as another letter",
  junk: "Extra mark in the name (19+, 49+, zero for O)",
};
const DOUBT: Record<Doubt, string> = {
  province: "no meet province in common",
  sex: "one is a woman, one a man",
  "same-event": "both dived in one event, so two people",
  age: "age groups do not fit one birth year",
  accent: "an accent may be printed as another letter, or two real first names",
  club: "no club in common",
  "same-meet": "both were at one meet (could be two club mates)",
};

const stored = db
  .query<{ normalized: string }, []>("SELECT normalized FROM diver_alias")
  .all()
  .map((row) => row.normalized);
/** As the Worker counts it: stored names that share this name's family or given name, in place. */
function orderVotes(name: string): number {
  const [family, given] = normalizeName(cleanName(name)).split(", ");
  if (given === undefined) return 0;
  return (
    stored.filter((other) => other.startsWith(`${family}, `)).length +
    stored.filter((other) => other.endsWith(`, ${given}`)).length
  );
}

const merged: Record<Variant, string[]> = {
  reversed: [],
  "broken-accent": [],
  junk: [],
};
const doubtful: string[] = [];
const waitingInAdmin: string[] = [];
const seenPair = new Set<string>();
for (const pair of planNameVariantPairs({
  observations,
  candidatePairs: [],
  newAliases: null,
  keptOf,
}).pairs) {
  const x = aliases.get(pair.aliasA) as DiverObservation;
  const y = aliases.get(pair.aliasB) as DiverObservation;
  const a = rootOf(x.diverId);
  const b = rootOf(y.diverId);
  const rawA = x.rawName as string;
  const rawB = y.rawName as string;
  const id = [a.id, b.id].sort().join();
  if (a.id === b.id || seenPair.has(id)) continue;
  const relation = athleteNameRelation(rawA, rawB);
  if (relation === null || relation === "same") continue;
  seenPair.add(id);
  const doubt = doubtOf(relation, a, b);
  const earlier = candidates.filter((c) => {
    const ids = [rootOf(c.diverA).id, rootOf(c.diverB).id];
    return ids.includes(a.id) && ids.includes(b.id);
  });
  if (earlier.length > 0) {
    // A rejected pair stays apart and is not listed.
    if (earlier.some((c) => c.status === "open")) {
      const verdict = doubt === null ? "looks like one person" : DOUBT[doubt];
      waitingInAdmin.push(`| ${describe(a)} | ${describe(b)} | ${verdict} |`);
    }
    continue;
  }
  if (doubt !== null) {
    doubtful.push(`| ${describe(a)} | ${describe(b)} | ${DOUBT[doubt]} |`);
    continue;
  }
  const shown = athleteNameRelation(a.displayName, b.displayName) ?? relation;
  const [namedA, namedB] = [a, b].map((diver) => ({
    id: diver.id,
    displayName: diver.displayName,
    lastDate: diver.lastDate,
    entries: diver.entries.length,
    orderVotes: shown === "reversed" ? orderVotes(diver.displayName) : 0,
    diver,
  }));
  const { keep, discard } =
    shown === "same" ? pickKeptDiver(namedA, namedB) : pickAthleteName(shown, namedA, namedB);
  const club = sharedClub(a, b) ?? "no common club";
  merged[relation].push(`| ${describe(keep.diver)} | ${describe(discard.diver)} | ${club} |`);
  keep.diver.entries.push(...discard.diver.entries);
  keptOf.set(discard.id, keep.id);
}

// Lookalikes no rule merges: a second family name or middle name on one record only.
const BREAKS = /[\s.'’`-]+/u;
const subset = (a: string[], b: string[]) => a.every((word) => b.includes(word));
const byFamilyWord = new Map<string, Array<{ diver: Diver; family: string[]; given: string[] }>>();
for (const diver of divers.values()) {
  if (keptOf.has(diver.id)) continue;
  const [family, given] = normalizeName(cleanName(diver.displayName)).split(",");
  if (given === undefined) continue;
  const record = {
    diver,
    family: (family as string).split(BREAKS).filter(Boolean),
    given: given.split(BREAKS).filter(Boolean),
  };
  for (const word of record.family) {
    const list = byFamilyWord.get(word);
    if (list) list.push(record);
    else byFamilyWord.set(word, [record]);
  }
}
const lookalikes: string[] = [];
for (const list of byFamilyWord.values()) {
  for (const [i, a] of list.entries()) {
    for (const b of list.slice(i + 1)) {
      const id = [a.diver.id, b.diver.id].sort().join();
      if (seenPair.has(id)) continue;
      const family = subset(a.family, b.family) || subset(b.family, a.family);
      const given = subset(a.given, b.given) || subset(b.given, a.given);
      if (!family || !given || a.given.length === 0 || b.given.length === 0) continue;
      if (doubtOf("junk", a.diver, b.diver) !== null) continue;
      seenPair.add(id);
      lookalikes.push(
        `| ${describe(a.diver)} | ${describe(b.diver)} | ${sharedClub(a.diver, b.diver)} |`,
      );
    }
  }
}

const total = Object.values(merged).reduce((sum, list) => sum + list.length, 0);
const open = candidates.filter((c) => c.status === "open").length;
const table = (head: string, rows: string[]) =>
  rows.length === 0 ? ["None.", ""] : [head, "| --- | --- | --- |", ...rows.sort(), ""];
const lines = [
  "# One athlete, one record: dry run",
  "",
  `Nothing has been changed. Built from a full local copy: ${divers.size} athlete records.`,
  "",
  `- **Would merge: ${total}** (${(Object.keys(merged) as Variant[])
    .filter((key) => merged[key].length > 0)
    .map((key) => `${merged[key].length} ${RELATION[key].toLowerCase()}`)
    .join("; ")})`,
  `- **Not merged, look yourself: ${doubtful.length}** with matching names, **${lookalikes.length}** lookalikes`,
  `- **Already waiting in diveten.com/admin > Doublons: ${open}** candidates (decide there, one by one); ${waitingInAdmin.length} of them are the name forms listed below`,
  "",
  "Every merge can be undone in admin > Doublons (Fusions récentes).",
  "",
];
for (const key of Object.keys(merged) as Variant[]) {
  if (merged[key].length === 0) continue;
  lines.push(
    `## Would merge: ${RELATION[key]} (${merged[key].length})`,
    "",
    ...table("| Name kept | Added to it | Common club |", merged[key]),
  );
}
lines.push(
  `## Waiting in admin > Doublons: merge or reject there (${waitingInAdmin.length})`,
  "",
  ...table("| Record | Record | The rule's view |", waitingInAdmin),
  `## Not merged: matching names, doubt (${doubtful.length})`,
  "",
  ...table("| Record | Record | Why not |", doubtful),
  `## Not merged: second family name or middle name on one record (${lookalikes.length})`,
  "",
  "Same club, ages fit, never in the same event. If it is one person, merge by hand in admin > Plongeurs (Fusionner dans…).",
  "",
  ...table("| Record | Record | Common club |", lookalikes),
);
await Bun.write(reportPath, lines.join("\n"));
console.log(
  JSON.stringify({
    divers: divers.size,
    merge: Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, v.length])),
    total,
    doubtful: doubtful.length,
    waitingInAdmin: waitingInAdmin.length,
    lookalikes: lookalikes.length,
    openCandidates: open,
  }),
);
