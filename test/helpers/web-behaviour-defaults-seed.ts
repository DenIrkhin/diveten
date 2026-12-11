// Made-up rows on top of API_V1_SEED for test/web-behaviour-defaults.test.ts and the local proof: a meet of the 2026-2027 season, a meet of the 2024-2025 season, and 30 divers
// with one result each. Every name is invented. Statements carry literal values so they can also be written to a .sql file.
import { API_V1_IDS } from "./api-v1-seed.ts";

const meetE = "e5e5".repeat(16);
const meetF = "f6f6".repeat(16);
const { clubX, chloe } = API_V1_IDS;

export const WEB_DEFAULTS_IDS = { meetE, meetF } as const;

const nn = (n: number) => String(n).padStart(2, "0");
const followedId = (n: number) => `00000000-0000-4000-8000-0000000010${nn(n)}`;

/** Thirty made-up diver ids, `...10NN` for NN = 01..30. */
export const FOLLOWED_30: readonly string[] = Array.from({ length: 30 }, (_, i) =>
  followedId(i + 1),
);

const diverRows = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1;
  return `('${followedId(n)}', 'FICTIF ${nn(n)}, Plongeuse', 'F', 0)`;
}).join(",\n     ");

const aliasRows = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1;
  return `('alias-f${nn(n)}', '${followedId(n)}', 'FICTIF ${nn(n)}, Plongeuse', 'FICTIF ${nn(n)}, PLONGEUSE')`;
}).join(",\n     ");

const entryRows = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1;
  return `('en-e1-${nn(n)}', 'ev-e1', ${n}, ${10 + n}, 'Open', '${clubX}', 'CAVH', ${n}, NULL, ${300 - n}.0, 'ranked')`;
}).join(",\n     ");

const entryDiverRows = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1;
  return `('en-e1-${nn(n)}', 0, '${followedId(n)}', 'alias-f${nn(n)}', 'FICTIF ${nn(n)}, Plongeuse')`;
}).join(",\n     ");

export const WEB_DEFAULTS_SEED: readonly string[] = [
  `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES
     ('${meetE}', 'https://example.org/resultats/coupe-printaniere-lac-aux-ormes-2025.pdf', '${meetE}', '2026-11-14T00:00:00Z', 'iss_booklet', '1.4.0', 'ingested', 'iss_booklet/${meetE}.pdf', '[]')`,
  `INSERT INTO meet (id, slug, name, city, venue, start_date, end_date, published, source_file_id) VALUES
     ('meet-e', '${meetE}', 'Coupe printanière de Lac-aux-Ormes 2025', 'Lac-aux-Ormes', 'Piscine municipale de Lac-aux-Ormes', '2025-03-08', '2025-03-09', 1, '${meetE}')`,
  `INSERT INTO meet_source (meet_id, source_file_id) VALUES
     ('meet-e', '${meetE}')`,
  `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES
     ('ev-e1', 'meet-e', 1, 10, 'Filles Open 1 m Finale', 'F', 'Open', '1m', 'final')`,
  `INSERT INTO diver (id, display_name, sex, hidden) VALUES
     ${diverRows}`,
  `INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES
     ${aliasRows}`,
  `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES
     ${entryRows}`,
  `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES
    ${entryDiverRows}`,
  `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES
     ('${meetF}', 'https://example.org/resultats/omnium-automnal-riviere-aux-saules-2026.pdf', '${meetF}', '2026-11-14T00:00:00Z', 'iss_booklet', '1.4.0', 'ingested', 'iss_booklet/${meetF}.pdf', '[]')`,
  `INSERT INTO meet (id, slug, name, city, venue, start_date, end_date, published, source_file_id) VALUES
     ('meet-f', '${meetF}', 'Omnium automnal de Rivière-aux-Saules 2026', 'Rivière-aux-Saules', 'Centre aquatique de Rivière-aux-Saules', '2026-10-17', '2026-10-18', 1, '${meetF}')`,
  `INSERT INTO meet_source (meet_id, source_file_id) VALUES
     ('meet-f', '${meetF}')`,
  `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES
     ('ev-f1', 'meet-f', 1, 10, 'Filles Open 3 m Finale', 'F', 'Open', '3m', 'final')`,
  `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES
     ('en-f1-1', 'ev-f1', 1, 11, 'Open', '${clubX}', 'CAVH', 1, NULL, 250.0, 'ranked')`,
  `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES
     ('en-f1-1', 0, '${chloe}', 'alias-chloe', 'VERVILLE, Chloé')`,
];
