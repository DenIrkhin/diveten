// The provinces DiveTen covers. Quebec is the default view and also holds the meets that are no
// one province's: national and international ones. A meet's province is where it is held; a
// diver's and a club's is the club's home. Names are matched within one province only, so
// same-named divers or clubs of two provinces stay two records.

import { normalizeClub, withoutTierMark } from "../match/clubs.ts";

export const PROVINCES = ["QC", "ON", "BC", "AB", "SK", "MB", "NL"] as const;
export type Province = (typeof PROVINCES)[number];
/** A set of provinces a request reads. */
export type Provinces = readonly Province[];
export const DEFAULT_PROVINCE: Province = "QC";
/** What everyone reads while the other provinces are not open. */
export const PUBLIC_PROVINCES: Provinces = [DEFAULT_PROVINCE];

export function parseProvince(value: string | null): Province | null {
  return PROVINCES.find((p) => p === value) ?? null;
}

// Each club code booklets print, by the province the club is from. Booklets name visiting clubs by
// the same codes, so a listed club keeps its province wherever it dives. Migration 0020 holds the
// same list for the rows stored before it.
export const CLUB_HOMES: Record<Province, readonly string[]> = {
  QC: [
    "AGAMI",
    "ARO",
    "BOIS",
    "BOIS FRANC",
    "BOURASSA",
    "CAMO",
    "CAPITALE",
    "CASO",
    "CHAUDIERE",
    "CLUB AQUAT",
    "CLUB MUSTA",
    "CPVD",
    "DRUMMONDVI",
    "EAULAVAL",
    "ENVOL",
    "GAT",
    "GATINEAU",
    "GATINEAU Q",
    "LANAUDIERE",
    "LAURENTIDE",
    "LAVAL",
    "LSL",
    "MONTREAL",
    "MUSTANG",
    "PCDC",
    "POINTE CLA",
    "REPENTIGNY",
    "RICHELIEU",
    "RIVE SUD",
    "TEAM QUEBEC",
    "TROIS",
  ],
  ON: [
    "6IX",
    "ETOBICOKE",
    "FCDC",
    "FOREST CTY",
    "GATQUATIC",
    "KWDC",
    "NEPEAN OTT",
    "ONDC",
    "OPT",
    "OPTIMAL",
    "SUNSHINE D",
    "TBDC",
    "TDA",
    "TEAM ONTARIO",
    "WINDSOR",
  ],
  BC: [
    "BDA",
    "BOARDWORKS",
    "DIVE VIC",
    "DIVE VICTO",
    "EMERALD",
    "FR VALLEY",
    "IDIVE",
    "KELOWNA",
    "KGTC",
    "KGTC DIVIN",
    "KSDC",
    "NORTH SHOR",
    "SS/WR",
    "SSWR",
    "SSWRD",
    "TEAM BRITISH COLUMBIA",
    "VICTORIA D",
    "WHITE ROCK",
    "WRD",
  ],
  AB: ["CALGARY", "DIVE CALGA", "DIVE CALGARY", "EKDC", "ESPDC", "SFEC", "TEAM ALBERTA"],
  SK: ["REGINA", "SASKATOON", "TEAM SASKATCHEWAN"],
  MB: ["REV", "REVOLUTION", "TEAM MANITOBA"],
  NL: ["EDGE", "TEAM NEWFOUNDLAND AND LAB"],
};

const HOME_BY_CLUB: ReadonlyMap<string, Province> = new Map(
  PROVINCES.flatMap((p) => CLUB_HOMES[p].map((code) => [code, p] as const)),
);

/**
 * The home province of a printed club label; null when DiveTen does not know the club. A label
 * naming several clubs (`REGINA,YEL`) reads as its first.
 */
export function clubHome(rawClub: string): Province | null {
  const first = normalizeClub(rawClub).split(",")[0].replace("(CAN)", "").trim();
  return HOME_BY_CLUB.get(first) ?? null;
}

/**
 * The home province an entry's club label gives one diver, as matching reads it: null for a club
 * DiveTen does not know, and for a label naming two clubs (a synchro pair), which says nothing
 * about one diver's home.
 */
export function entryClubHome(label: string): Province | null {
  return label.includes(",") ? null : clubHome(withoutTierMark(label));
}

// A national or international meet, wherever it is held. World and FINA meets are international by
// name: many print a bare city (`London`) as their place. A bare `Grand Prix` or `World` says
// nothing, as local meets use them.
const NATIONAL =
  /\b(national|nationals|nationaux|(canadian|cdn) masters|canada cup|coupe canada|canada games|jeux du canada|international|invitation internationale|world series|world cup|world (?:(?:junior|diving|aquatics) )*championships?|fina)\b/i;

export function isNationalMeet(name: string): boolean {
  return NATIONAL.test(name);
}

// The province a venue line ends with: "Victoria, BC", "St Johns, NL", "Etobicoke, Ontario".
const VENUE_SUFFIX: readonly (readonly [Province, RegExp])[] = [
  ["QC", /,\s*(qc|qu[eé]bec)\b/i],
  ["ON", /,\s*(on|ont\.?|ontario)\b/i],
  ["BC", /,\s*(bc|b\.c\.|british columbia)(?![a-z])/i],
  ["AB", /,\s*(ab|alberta)\b/i],
  ["SK", /,\s*(sk|sask\.?|saskatchewan)\b/i],
  ["MB", /,\s*(mb|manitoba)\b/i],
  ["NL", /,\s*(nl|newfoundland)\b/i],
];

// A venue ending in another country's three-letter code (`London, GBR`).
const ABROAD = /,\s*(?!CAN\b)[A-Z]{3}\s*$/;

// Country names the runtime's region list spells otherwise or lacks.
const MORE_COUNTRIES = [
  "England",
  "Scotland",
  "Wales",
  "Northern Ireland",
  "Great Britain",
  "USA",
  "United States of America",
  "Czech Republic",
  "Hong Kong",
  "Turkey",
  "Angleterre",
  "Écosse",
  "Pays de Galles",
  "Grande-Bretagne",
];

// Lower case without dots, accents or doubled spaces, so `États-Unis`, `Etats-Unis` and `U.K.`
// read as the region list spells them.
const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll(".", "")
    .replaceAll("&", "and")
    .replace(/\s+/g, " ");

let countries: ReadonlySet<string> | undefined;

/** Every country but Canada, in English and French. */
function otherCountries(): ReadonlySet<string> {
  if (countries) return countries;
  const names = new Set(MORE_COUNTRIES.map(plain));
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const language of ["en", "fr"]) {
    for (const style of ["long", "short"] as const) {
      const regions = new Intl.DisplayNames(language, { type: "region", style, fallback: "none" });
      for (const a of letters) {
        for (const b of letters) {
          const name = a + b === "CA" ? undefined : regions.of(a + b);
          if (name) names.add(plain(name));
        }
      }
    }
  }
  countries = names;
  return names;
}

/** Whether a venue is or ends with another country's name: `England`, `London (U.K.)`. */
function endsAbroad(venue: string): boolean {
  const text = plain(venue).replace(/^[\s(]+|[\s),]+$/g, "");
  const names = otherCountries();
  return (
    names.has(text) ||
    Array.from(text.matchAll(/[\s,(/]/g)).some((m) => names.has(text.slice(m.index + 1)))
  );
}

// A province or one of its pool cities named anywhere in the meet's name, venue or file name.
const NAMED: readonly (readonly [Province, RegExp])[] = [
  [
    "ON",
    /\b(ontario|etobicoke|toronto|scarborough|ottawa|nepean|windsor|london|thunder bay|kitchener|waterloo|mississauga|markham)\b/i,
  ],
  [
    "BC",
    /\b(bc|british columbia|victoria|surrey|vancouver|kelowna|kamloops|white rock|saanich)\b/i,
  ],
  ["AB", /\b(alberta|calgary|edmonton)\b/i],
  ["SK", /\b(sk|sask|saskatchewan|regina|saskatoon)\b/i],
  ["MB", /\b(manitoba|winnipeg)\b/i],
  ["NL", /\b(nl|newfoundland|st\.? john'?s)\b/i],
];

/**
 * Where a booklet's meet belongs. Plongeon Québec's own files and national or international meets
 * are Quebec's (the default view). Otherwise the venue line's province, Quebec for a venue abroad
 * (ending in another country's code or name), then a province or pool city named in the meet's name,
 * venue or file name. When none is named:
 * British Columbia for a file of BC Diving's site, live or archived, else Quebec.
 */
export function meetProvince(
  meet: { name: string; venue: string | null },
  sourceUrl: string,
): Province {
  const url = new URL(sourceUrl);
  if (url.hostname.endsWith("plongeon.qc.ca") || url.hostname.endsWith("squarespace.com")) {
    return "QC";
  }
  if (isNationalMeet(meet.name)) return "QC";
  const venue = meet.venue ?? "";
  const suffix = VENUE_SUFFIX.find(([, re]) => re.test(venue));
  if (suffix) return suffix[0];
  if (ABROAD.test(venue) || endsAbroad(venue)) return "QC";
  const file = url.pathname.slice(url.pathname.lastIndexOf("/") + 1).replace(/[-_.]|%20/g, " ");
  const text = `${meet.name} ${venue} ${file}`;
  const named = NAMED.find(([, re]) => re.test(text));
  if (named) return named[0];
  // An archived copy's address holds the original one.
  return /\/\/(www\.)?bcdiving\.ca[:/]/i.test(sourceUrl) ? "BC" : "QC";
}
