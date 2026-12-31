export function normalizeClub(raw: string): string {
  return raw.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().trim().replace(/\s+/g, " ");
}

/**
 * A tier event prints its tier before the club (`T1 CAMO`): the club is what follows. Kept apart
 * from `normalizeClub`, whose keys merges recorded before this reading still hold.
 */
export function withoutTierMark(raw: string): string {
  return raw.trim().replace(/^T\d\s+(?=\S)/i, "");
}

/**
 * `diveCount` null: an entry read from a standings page, which prints no dives, so the group
 * decides alone.
 */
export function isCategoryCountClub(
  rawClub: string,
  group: string,
  diveCount: number | null,
): boolean {
  if (!rawClub || !group) return false;
  // Sex, age group (`C2`, `Open`, `Mixe`), an optional second tier, then the dive count. A tier
  // digit needs `T2` or a space after it: `MA10` is group A with 10 dives.
  const match = rawClub
    .trim()
    .match(/^([FMGO])([A-F](?:\d(?=T2|\s))?|Open|Mixe?)(?:T2)?\s*(\d+)$/i);
  if (!match) return false;

  const clubGroupToken = match[2].toUpperCase().replace(/\d$/, "");
  const count = Number.parseInt(match[3], 10);
  if (diveCount !== null && count !== diveCount) return false;

  const trimmedGroup = group.trim();
  if (clubGroupToken === "OPEN" || clubGroupToken.startsWith("MIX")) {
    return /^(?:Senior|Open|Other|Autre|Mixed?)\b/i.test(trimmedGroup);
  }

  const groupLetterMatch = trimmedGroup.match(/^([A-F])\d?\b/i);
  if (!groupLetterMatch) return false;
  return groupLetterMatch[1].toUpperCase() === clubGroupToken;
}
