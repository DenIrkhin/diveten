import type { Sex } from "../domain/types.ts";
import type {
  AliasPair,
  CandidatePairInput,
  DiverDates,
  DiverObservation,
} from "../ingest/types.ts";
import { byProvince, normalizeName, oneEditApart } from "./names.ts";

/** Whitespace, commas, periods, apostrophes and hyphens all separate words (hyphen last in the class). */
const BREAKS = /[\s,.'’‘ʼ`‐‑–—-]+/u;

/** Longest meet span (years) for which two divers can plausibly be one person. */
export const CAREER_YEARS = 12;

/** Splits on breaks, writes SAINT/SAINTE as ST/STE, joins the words and collapses repeated letters. */
function foldPart(text: string): string {
  const words = text
    .split(BREAKS)
    .filter((word) => word !== "")
    .map((word) => (word === "SAINT" ? "ST" : word === "SAINTE" ? "STE" : word));
  return words.join("").replace(/(.)\1+/gu, "$1");
}

/** Every French matching key of a name: one for `FAMILY, GIVEN`, one per word break otherwise. */
export function frenchKeys(raw: string): string[] {
  const base = normalizeName(raw).replace(/Œ/gu, "OE").replace(/Æ/gu, "AE");
  const comma = base.indexOf(",");
  if (comma >= 0) {
    const family = foldPart(base.slice(0, comma));
    const given = foldPart(base.slice(comma + 1));
    return [given === "" ? family : `${family},${given}`];
  }
  const words = base.split(BREAKS).filter((word) => word !== "");
  if (words.length <= 1) return [foldPart(base)];
  const keys = new Set<string>();
  for (let i = 1; i < words.length; i++) {
    const before = foldPart(words.slice(0, i).join(" "));
    const after = foldPart(words.slice(i).join(" "));
    keys.add(`${before},${after}`);
    keys.add(`${after},${before}`);
  }
  return [...keys];
}

/** True when the two names share a French key. */
export function sameFrenchName(a: string, b: string): boolean {
  const keysB = new Set(frenchKeys(b));
  return frenchKeys(a).some((key) => keysB.has(key));
}

/** Number of accent marks in a name. */
export function accentCount(name: string): number {
  return (name.normalize("NFD").match(/\p{M}/gu) ?? []).length;
}

export interface DiverChoice {
  id: string;
  displayName: string;
  lastDate: string | null;
}

/** The diver to keep: more accent marks, then the later latest meet, then the smaller id. */
export function pickKeptDiver<T extends DiverChoice>(a: T, b: T): { keep: T; discard: T } {
  const accentsA = accentCount(a.displayName);
  const accentsB = accentCount(b.displayName);
  let keepA: boolean;
  if (accentsA !== accentsB) keepA = accentsA > accentsB;
  else if (a.lastDate !== b.lastDate) keepA = (a.lastDate ?? "") > (b.lastDate ?? "");
  else keepA = a.id < b.id;
  return keepA ? { keep: a, discard: b } : { keep: b, discard: a };
}

/** True when both keys are `FAMILY,GIVEN` with one family and the given names differ only at the first letter. */
export function givenInitialOnly(keyA: string, keyB: string): boolean {
  const commaA = keyA.indexOf(",");
  const commaB = keyB.indexOf(",");
  if (commaA < 0 || commaB < 0) return false;
  if (keyA.slice(0, commaA) !== keyB.slice(0, commaB)) return false;
  const ga = Array.from(keyA.slice(commaA + 1));
  const gb = Array.from(keyB.slice(commaB + 1));
  return (
    (ga.length === gb.length && ga.slice(1).join("") === gb.slice(1).join("")) ||
    ga.join("") === gb.slice(1).join("") ||
    gb.join("") === ga.slice(1).join("")
  );
}

export interface FrenchMergePlan {
  pairs: AliasPair[];
  // The other undecided pairs of one key, among divers the plan could join, for a pass that lists
  // pairs instead of merging them:
  /** those the tree does not need, in a group of three or more that no decision holds back; */
  spare: AliasPair[];
  /** and those of a group that a decision holds back. */
  blocked: AliasPair[];
  skipped: number;
}

interface AliasRecord {
  aliasId: string;
  diverId: string;
  sex: Sex;
  keys: string[];
  hasComma: boolean;
}

function firstRecords(observations: DiverObservation[]): Map<string, AliasRecord> {
  const records = new Map<string, AliasRecord>();
  for (const obs of observations) {
    if (records.has(obs.aliasId)) continue;
    records.set(obs.aliasId, {
      aliasId: obs.aliasId,
      diverId: obs.diverId,
      sex: obs.sex,
      keys: frenchKeys(obs.normalized),
      hasComma: obs.normalized.includes(","),
    });
  }
  return records;
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function decidedDiverPairs(
  candidatePairs: AliasPair[],
  diverOf: (aliasId: string) => string | undefined,
): Set<string> {
  const decided = new Set<string>();
  for (const pair of candidatePairs) {
    const a = diverOf(pair.aliasA);
    const b = diverOf(pair.aliasB);
    if (a !== undefined && b !== undefined && a !== b) decided.add(pairKey(a, b));
  }
  return decided;
}

interface Edge {
  a: string;
  b: string;
  pair: AliasPair;
}

/** Same-key diver merges to run: a spanning tree of alias pairs per group, and the divers left out. */
export function planFrenchMerges(
  observations: DiverObservation[],
  candidatePairs: AliasPair[],
): FrenchMergePlan {
  const plans = byProvince(observations).map((group) => provinceMerges(group, candidatePairs));
  return {
    pairs: plans.flatMap((plan) => plan.pairs),
    spare: plans.flatMap((plan) => plan.spare),
    blocked: plans.flatMap((plan) => plan.blocked),
    skipped: plans.reduce((n, plan) => n + plan.skipped, 0),
  };
}

function provinceMerges(
  observations: DiverObservation[],
  candidatePairs: AliasPair[],
): FrenchMergePlan {
  const records = firstRecords(observations);
  let skipped = 0;

  const commaKeyHolders = new Set<string>();
  for (const rec of records.values()) {
    if (rec.hasComma) for (const key of rec.keys) commaKeyHolders.add(key);
  }
  const byKey = new Map<string, AliasRecord[]>();
  for (const rec of records.values()) {
    if (!rec.hasComma && rec.keys.filter((key) => commaKeyHolders.has(key)).length >= 2) {
      skipped += 1;
      continue;
    }
    for (const key of rec.keys) {
      const list = byKey.get(key);
      if (list) list.push(rec);
      else byKey.set(key, [rec]);
    }
  }

  /** Star edges per key, limited to the divers in `only` when given; the first edge per diver pair wins. */
  const buildEdges = (only?: ReadonlySet<string>): Map<string, Edge> => {
    const found = new Map<string, Edge>();
    for (const key of [...byKey.keys()].sort()) {
      const aliases = (byKey.get(key) as AliasRecord[])
        .filter((rec) => only === undefined || only.has(rec.diverId))
        .sort((x, y) => (x.aliasId < y.aliasId ? -1 : x.aliasId > y.aliasId ? 1 : 0));
      const a0 = aliases[0];
      if (!a0) continue;
      for (const x of aliases.slice(1)) {
        if (x.diverId === a0.diverId) continue;
        const id = pairKey(a0.diverId, x.diverId);
        if (found.has(id)) continue;
        const [aliasA, aliasB] =
          a0.aliasId < x.aliasId ? [a0.aliasId, x.aliasId] : [x.aliasId, a0.aliasId];
        found.set(id, { a: a0.diverId, b: x.diverId, pair: { aliasA, aliasB } });
      }
    }
    return found;
  };
  const edges = buildEdges();

  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== undefined && parent.get(root) !== root) {
      root = parent.get(root) as string;
    }
    return root;
  };
  for (const edge of edges.values()) {
    for (const id of [edge.a, edge.b]) if (!parent.has(id)) parent.set(id, id);
    const ra = find(edge.a);
    const rb = find(edge.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const components = new Map<string, string[]>();
  for (const id of parent.keys()) {
    const root = find(id);
    const list = components.get(root);
    if (list) list.push(id);
    else components.set(root, [id]);
  }

  const sexOf = new Map<string, Sex>();
  for (const rec of records.values()) if (!sexOf.has(rec.diverId)) sexOf.set(rec.diverId, rec.sex);
  const decided = decidedDiverPairs(candidatePairs, (aliasId) => records.get(aliasId)?.diverId);

  const adjacencyOf = (setEdges: Map<string, Edge>): Map<string, Edge[]> => {
    const adjacency = new Map<string, Edge[]>();
    for (const edge of setEdges.values()) {
      for (const id of [edge.a, edge.b]) {
        const list = adjacency.get(id);
        if (list) list.push(edge);
        else adjacency.set(id, [edge]);
      }
    }
    return adjacency;
  };

  const globalAdjacency = adjacencyOf(edges);
  const pairs: AliasPair[] = [];
  /** Diver pairs already decided or in `pairs`. */
  const covered = new Set(decided);
  const setOf = new Map<string, string[]>();
  const heldBack = new Set<string[]>();
  const ordered = [...components.values()]
    .map((divers) => divers.sort())
    .filter((divers) => divers.length >= 2)
    .sort((x, y) => ((x[0] as string) < (y[0] as string) ? -1 : 1));

  for (const divers of ordered) {
    const female = divers.filter((id) => sexOf.get(id) === "F");
    const male = divers.filter((id) => sexOf.get(id) === "M");
    const sets = female.length > 0 && male.length > 0 ? [female, male] : [divers];
    let planned = 0;
    for (const set of sets) {
      if (set.length < 2) continue;
      for (const id of set) setOf.set(id, set);
      let blocked = false;
      for (let i = 0; i < set.length && !blocked; i++) {
        for (let j = i + 1; j < set.length; j++) {
          if (decided.has(pairKey(set[i] as string, set[j] as string))) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) {
        heldBack.add(set);
        continue;
      }
      const inSet = new Set(set);
      const adjacency = sets.length === 1 ? globalAdjacency : adjacencyOf(buildEdges(inSet));
      const seen = new Set<string>([set[0] as string]);
      const queue = [set[0] as string];
      while (queue.length > 0) {
        const current = queue.shift() as string;
        const neighbours = (adjacency.get(current) ?? [])
          .map((edge) => ({ edge, other: edge.a === current ? edge.b : edge.a }))
          .filter(({ other }) => inSet.has(other) && !seen.has(other))
          .sort((x, y) => (x.other < y.other ? -1 : x.other > y.other ? 1 : 0));
        for (const { edge, other } of neighbours) {
          if (seen.has(other)) continue;
          seen.add(other);
          queue.push(other);
          pairs.push(edge.pair);
          covered.add(pairKey(edge.a, edge.b));
          planned += 1;
        }
      }
    }
    skipped += divers.length - 1 - planned;
  }
  const spare: AliasPair[] = [];
  const blocked: AliasPair[] = [];
  for (const aliases of byKey.values()) {
    for (const [i, x] of aliases.entries()) {
      const set = setOf.get(x.diverId);
      if (set === undefined) continue;
      for (const y of aliases.slice(i + 1)) {
        if (y.diverId === x.diverId || setOf.get(y.diverId) !== set) continue;
        const id = pairKey(x.diverId, y.diverId);
        if (covered.has(id)) continue;
        covered.add(id);
        (heldBack.has(set) ? blocked : spare).push(
          x.aliasId < y.aliasId
            ? { aliasA: x.aliasId, aliasB: y.aliasId }
            : { aliasA: y.aliasId, aliasB: x.aliasId },
        );
      }
    }
  }
  return { pairs, spare, blocked, skipped };
}

export interface FrenchNearInput {
  observations: DiverObservation[];
  divers: DiverDates[];
  candidatePairs: AliasPair[];
  /** Discarded diver id → kept diver id, from this run's merges. */
  keptOf: ReadonlyMap<string, string>;
}

interface NearAlias {
  aliasId: string;
  diver: string;
  sex: Sex;
  keys: string[];
}

/** Near-match candidates: two divers one edit apart in any meets (D3), scored 0.6, 0.8 or 1. */
export function frenchNearCandidates(input: FrenchNearInput): CandidatePairInput[] {
  return byProvince(input.observations).flatMap((observations) =>
    provinceNearCandidates({ ...input, observations }),
  );
}

function provinceNearCandidates(input: FrenchNearInput): CandidatePairInput[] {
  const root = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    for (
      let next = input.keptOf.get(current);
      next !== undefined;
      next = input.keptOf.get(current)
    ) {
      if (seen.has(current)) break;
      seen.add(current);
      current = next;
    }
    return current;
  };

  const aliases = new Map<string, NearAlias>();
  const aliasDiver = new Map<string, string>();
  const clubs = new Map<string, Set<string>>();
  const seenAlias = new Set<string>();
  for (const obs of input.observations) {
    const diver = root(obs.diverId);
    if (obs.clubId !== null) {
      const set = clubs.get(diver);
      if (set) set.add(obs.clubId);
      else clubs.set(diver, new Set([obs.clubId]));
    }
    if (seenAlias.has(obs.aliasId)) continue;
    seenAlias.add(obs.aliasId);
    aliasDiver.set(obs.aliasId, diver);
    if (obs.sex !== "F" && obs.sex !== "M") continue;
    aliases.set(obs.aliasId, {
      aliasId: obs.aliasId,
      diver,
      sex: obs.sex,
      keys: frenchKeys(obs.normalized),
    });
  }

  const span = new Map<string, { first: number; last: number }>();
  for (const row of input.divers) {
    if (row.firstDate === null || row.lastDate === null) continue;
    const first = Number(row.firstDate.slice(0, 4));
    const last = Number(row.lastDate.slice(0, 4));
    const diver = root(row.diverId);
    const current = span.get(diver);
    if (current) {
      current.first = Math.min(current.first, first);
      current.last = Math.max(current.last, last);
    } else span.set(diver, { first, last });
  }

  const decided = decidedDiverPairs(input.candidatePairs, (aliasId) => aliasDiver.get(aliasId));

  const buckets = new Map<string, Array<{ alias: NearAlias; key: string }>>();
  const add = (bucket: string, entry: { alias: NearAlias; key: string }) => {
    const list = buckets.get(bucket);
    if (list) list.push(entry);
    else buckets.set(bucket, [entry]);
  };
  for (const alias of aliases.values()) {
    for (const key of alias.keys) {
      const entry = { alias, key };
      add(key, entry);
      const chars = Array.from(key);
      for (let i = 0; i < chars.length; i++) {
        add(
          chars
            .slice(0, i)
            .concat(chars.slice(i + 1))
            .join(""),
          entry,
        );
      }
    }
  }

  const best = new Map<string, CandidatePairInput>();
  for (const entries of buckets.values()) {
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const x = entries[i] as { alias: NearAlias; key: string };
        const y = entries[j] as { alias: NearAlias; key: string };
        if (x.alias.aliasId === y.alias.aliasId) continue;
        if (x.alias.diver === y.alias.diver) continue;
        if (x.alias.sex !== y.alias.sex) continue;
        if (x.key === y.key) continue;
        if (!oneEditApart(x.key, y.key)) continue;
        if (givenInitialOnly(x.key, y.key)) continue;
        if (x.alias.keys.some((key) => y.alias.keys.includes(key))) continue;
        const diverPair = pairKey(x.alias.diver, y.alias.diver);
        if (decided.has(diverPair)) continue;
        const sharedClub = [...(clubs.get(x.alias.diver) ?? [])].some((club) =>
          clubs.get(y.alias.diver)?.has(club),
        );
        const spanX = span.get(x.alias.diver);
        const spanY = span.get(y.alias.diver);
        const careerFits =
          spanX !== undefined &&
          spanY !== undefined &&
          Math.max(spanX.last, spanY.last) - Math.min(spanX.first, spanY.first) <= CAREER_YEARS;
        const score = (6 + (sharedClub ? 2 : 0) + (careerFits ? 2 : 0)) / 10;
        const [aliasA, aliasB] =
          x.alias.aliasId < y.alias.aliasId
            ? [x.alias.aliasId, y.alias.aliasId]
            : [y.alias.aliasId, x.alias.aliasId];
        const found = best.get(diverPair);
        if (
          !found ||
          score > found.score ||
          (score === found.score &&
            (aliasA < found.aliasA || (aliasA === found.aliasA && aliasB < found.aliasB)))
        ) {
          best.set(diverPair, { aliasA, aliasB, score });
        }
      }
    }
  }
  return [...best.values()].sort((p, q) =>
    p.aliasA !== q.aliasA ? (p.aliasA < q.aliasA ? -1 : 1) : p.aliasB < q.aliasB ? -1 : 1,
  );
}
