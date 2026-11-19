export function normalizeClub(raw: string): string {
  return raw.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().trim().replace(/\s+/g, " ");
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
  const match = rawClub.trim().match(/^([FMG])([A-F]|Open)\s*(\d+)$/i);
  if (!match) return false;

  const clubGroupToken = match[2].toUpperCase();
  const count = Number.parseInt(match[3], 10);
  if (diveCount !== null && count !== diveCount) return false;

  const trimmedGroup = group.trim();
  if (clubGroupToken === "OPEN") {
    return /^(?:Senior|Open)\b/i.test(trimmedGroup);
  }

  const groupLetterMatch = trimmedGroup.match(/^([A-F])\b/i);
  if (!groupLetterMatch) return false;
  return groupLetterMatch[1].toUpperCase() === clubGroupToken;
}
