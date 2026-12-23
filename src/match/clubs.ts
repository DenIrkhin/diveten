export function normalizeClub(raw: string): string {
  const name = raw
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .trim()
    .replace(/\s+/g, " ");
  // A tier event prints its tier before the club (`T1 CAMO`): the club is what follows.
  return name.replace(/^T\d (?=\S)/, "");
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
  // Sex, age group (`C2`, `Open`, `Mixe`), an optional second tier, then the dive count.
  const match = rawClub.trim().match(/^([FMGO])([A-F]\d?|Open|Mixe?)(?:T2)?\s*(\d+)$/i);
  if (!match) return false;

  const clubGroupToken = match[2].toUpperCase().replace(/\d$/, "");
  const count = Number.parseInt(match[3], 10);
  if (diveCount !== null && count !== diveCount) return false;

  const trimmedGroup = group.trim();
  if (clubGroupToken === "OPEN" || clubGroupToken.startsWith("MIX")) {
    return /^(?:Senior|Open|Other|Autre|Mixed?)\b/i.test(trimmedGroup);
  }

  const groupLetterMatch = trimmedGroup.match(/^([A-F])\b/i);
  if (!groupLetterMatch) return false;
  return groupLetterMatch[1].toUpperCase() === clubGroupToken;
}
