import { DEFAULT_PROVINCE, type Province } from "../domain/province.ts";
import type { CandidatePairInput, DiverObservation } from "../ingest/types.ts";

export function normalizeName(raw: string): string {
  return raw.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().trim().replace(/\s+/g, " ");
}

export function codePointLength(str: string): number {
  return Array.from(str).length;
}

export function oneEditApart(a: string, b: string): boolean {
  if (a === b) return false;
  const charsA = Array.from(a);
  const charsB = Array.from(b);
  const lenA = charsA.length;
  const lenB = charsB.length;
  const diff = Math.abs(lenA - lenB);
  if (diff > 1) return false;

  if (lenA === lenB) {
    let mismatches = 0;
    for (let i = 0; i < lenA; i++) {
      if (charsA[i] !== charsB[i]) {
        mismatches++;
        if (mismatches > 1) return false;
      }
    }
    return mismatches === 1;
  }

  // Insertion or deletion: len diff is 1
  const longer = lenA > lenB ? charsA : charsB;
  const shorter = lenA > lenB ? charsB : charsA;
  let i = 0;
  let j = 0;
  let skipped = false;

  while (i < shorter.length && j < longer.length) {
    if (shorter[i] !== longer[j]) {
      if (skipped) return false;
      skipped = true;
      j++; // skip one in longer
    } else {
      i++;
      j++;
    }
  }

  return true;
}

/** Pairs one edit apart inside one booklet, same F/M sex, same club. */
export function oneEditCandidates(observations: DiverObservation[]): CandidatePairInput[] {
  // Group by sourceFileId, sex (F or M only), and canonical non-null clubId
  const buckets = new Map<string, Map<string, DiverObservation>>();

  for (const obs of observations) {
    if (obs.sex !== "F" && obs.sex !== "M") continue;
    if (!obs.clubId) continue;
    const bucketKey = `${obs.sourceFileId}::${obs.sex}::${obs.clubId}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = new Map();
      buckets.set(bucketKey, bucket);
    }
    // Deduplicate by aliasId within the bucket
    if (!bucket.has(obs.aliasId)) {
      bucket.set(obs.aliasId, obs);
    }
  }

  const candidateMap = new Map<string, CandidatePairInput>();

  for (const bucket of buckets.values()) {
    const list = Array.from(bucket.values());
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        // Skip same diver
        if (a.diverId === b.diverId) continue;
        // Skip same alias or exact normalized name
        if (a.aliasId === b.aliasId || a.normalized === b.normalized) continue;

        if (oneEditApart(a.normalized, b.normalized)) {
          const [aliasA, aliasB] =
            a.aliasId < b.aliasId ? [a.aliasId, b.aliasId] : [b.aliasId, a.aliasId];
          const pairKey = `${aliasA}::${aliasB}`;
          if (!candidateMap.has(pairKey)) {
            const maxLen = Math.max(codePointLength(a.normalized), codePointLength(b.normalized));
            const score = maxLen > 0 ? 1 - 1 / maxLen : 0;
            candidateMap.set(pairKey, { aliasA, aliasB, score });
          }
        }
      }
    }
  }

  return Array.from(candidateMap.values());
}

/** The observations of each province apart: names are paired within one province only. */
export function byProvince(observations: DiverObservation[]): DiverObservation[][] {
  const groups = new Map<Province, DiverObservation[]>();
  for (const obs of observations) {
    const province = obs.province ?? DEFAULT_PROVINCE;
    const group = groups.get(province);
    if (group) group.push(obs);
    else groups.set(province, [obs]);
  }
  return [...groups.values()];
}

/**
 * Pairs a name printed without a comma (`JANE DOE`, `DOE JANE`) with another diver's
 * `LAST, FIRST` name across all booklets: at every word break, the name with `, ` at the break,
 * in place or with the words before it moved after it. F never pairs with M; X pairs with either.
 */
export function nameOrderCandidates(observations: DiverObservation[]): CandidatePairInput[] {
  // normalized name -> its first observation; a namesake of the same name is not paired here
  const byName = new Map<string, DiverObservation>();
  for (const obs of observations) {
    if (!byName.has(obs.normalized)) byName.set(obs.normalized, obs);
  }
  const pairs = new Map<string, CandidatePairInput>();
  for (const obs of byName.values()) {
    if (obs.normalized.includes(",")) continue;
    const words = obs.normalized.split(" ");
    if (words.length < 2) continue;
    for (let i = 1; i < words.length; i++) {
      const before = words.slice(0, i).join(" ");
      const after = words.slice(i).join(" ");
      for (const form of [`${before}, ${after}`, `${after}, ${before}`]) {
        const hit = byName.get(form);
        if (!hit || hit.diverId === obs.diverId) continue;
        if ((obs.sex === "F" && hit.sex === "M") || (obs.sex === "M" && hit.sex === "F")) continue;
        const [aliasA, aliasB] =
          obs.aliasId < hit.aliasId ? [obs.aliasId, hit.aliasId] : [hit.aliasId, obs.aliasId];
        const key = `${aliasA}::${aliasB}`;
        if (!pairs.has(key)) pairs.set(key, { aliasA, aliasB, score: 1 });
      }
    }
  }
  return Array.from(pairs.values());
}

/** Every candidate pair: the one-edit pairs as before, then name-order pairs not already among them. */
export function generateCandidates(observations: DiverObservation[]): CandidatePairInput[] {
  return byProvince(observations).flatMap(provinceCandidates);
}

function provinceCandidates(observations: DiverObservation[]): CandidatePairInput[] {
  const pairs = oneEditCandidates(observations);
  const seen = new Set(pairs.map((p) => `${p.aliasA}::${p.aliasB}`));
  for (const p of nameOrderCandidates(observations)) {
    const key = `${p.aliasA}::${p.aliasB}`;
    if (!seen.has(key)) {
      seen.add(key);
      pairs.push(p);
    }
  }
  return pairs;
}
