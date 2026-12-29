// The switch that opens the other provinces, one by one: `PROVINCES_PUBLIC` lists those every
// account reads (`ON,MB`), or "all" opens all. A province it does not name, a newly loaded one
// included, is read by the owner's signed-in account alone; Quebec is always everyone's.

import { PROVINCES, type Provinces, PUBLIC_PROVINCES } from "../src/domain/province.ts";
import type { Bindings } from "./index.ts";

/** The provinces the person with this verified Access email may read. */
export function openProvinces(
  env: Pick<Bindings, "PROVINCES_PUBLIC" | "OWNER_EMAIL">,
  email: string | undefined,
): Provinces {
  if (env.PROVINCES_PUBLIC === "all") return PROVINCES;
  const owner = env.OWNER_EMAIL?.trim().toLowerCase();
  if (owner && email?.trim().toLowerCase() === owner) return PROVINCES;
  const listed = env.PROVINCES_PUBLIC?.split(",").map((code) => code.trim()) ?? [];
  const open = PROVINCES.filter((p) => PUBLIC_PROVINCES.includes(p) || listed.includes(p));
  return open.length === PUBLIC_PROVINCES.length ? PUBLIC_PROVINCES : open;
}
