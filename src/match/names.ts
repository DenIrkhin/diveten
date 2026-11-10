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

export function generateCandidates(observations: DiverObservation[]): CandidatePairInput[] {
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
