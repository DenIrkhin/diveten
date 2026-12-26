// The switch that opens the other provinces. Until `PROVINCES_PUBLIC` is "on", only the owner's
// signed-in account reads them; everyone else reads Quebec, as before.

import { PROVINCES, type Provinces, PUBLIC_PROVINCES } from "../src/domain/province.ts";
import type { Bindings } from "./index.ts";

/** The provinces the person with this verified Access email may read. */
export function openProvinces(
  env: Pick<Bindings, "PROVINCES_PUBLIC" | "OWNER_EMAIL">,
  email: string | undefined,
): Provinces {
  if (env.PROVINCES_PUBLIC === "on") return PROVINCES;
  const owner = env.OWNER_EMAIL?.trim().toLowerCase();
  return owner && email?.trim().toLowerCase() === owner ? PROVINCES : PUBLIC_PROVINCES;
}
