// Made-up rows whose /api/v1 replies equal api/v1/fixtures/, for test/api-v1.test.ts and the local
// proof. Every name is invented. Statements carry literal values so they can also be written to a
// .sql file for `wrangler d1 execute --file`.

const A = "5ad1".repeat(16); // Omnium de Sainte-Ondine 2026
const B = "b0a2".repeat(16); // Invitation d'automne de Val-des-Hérons 2025
const C = "c3d4".repeat(16); // Championnat régional d'hiver, no dates
const D = "d".repeat(64); // an unpublished meet
const F = "f".repeat(64); // an earlier file of Omnium de Sainte-Ondine 2026 whose own meet was merged away

export const API_V1_IDS = {
  meetA: A,
  meetB: B,
  meetC: C,
  unpublishedMeet: D,
  formerMeetFile: F,
  alice: "00000000-0000-4000-8000-000000000001",
  hugo: "00000000-0000-4000-8000-000000000002",
  chloe: "00000000-0000-4000-8000-000000000003",
  zoe: "00000000-0000-4000-8000-000000000004",
  hidden: "00000000-0000-4000-8000-000000000005",
  mergedAlice: "00000000-0000-4000-8000-000000000009",
  unknown: "00000000-0000-4000-8000-0000000000ff",
  clubX: "00000000-0000-4000-8000-0000000000c1",
  clubY: "00000000-0000-4000-8000-0000000000c2",
} as const;

const { alice, hugo, chloe, zoe, hidden, mergedAlice, clubX, clubY } = API_V1_IDS;

const source = (sha: string, file: string) =>
  `('${sha}', 'https://example.org/resultats/${file}.pdf', '${sha}', '2026-11-14T00:00:00Z', 'iss_booklet', '1.4.0', 'ingested', 'iss_booklet/${sha}.pdf', '[]')`;

export const API_V1_SEED: readonly string[] = [
  `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES
     ${source(A, "omnium-sainte-ondine-2026")},
     ${source(B, "invitation-automne-val-des-herons-2025")},
     ${source(C, "championnat-regional-hiver")},
     ${source(D, "brouillon-printemps-2026")},
     ${source(F, "omnium-sainte-ondine-2026-premiere-version")}`,
  `INSERT INTO meet (id, slug, name, city, venue, start_date, end_date, published, source_file_id) VALUES
     ('meet-a', '${A}', 'Omnium de Sainte-Ondine 2026', 'Sainte-Ondine', 'Centre aquatique de Sainte-Ondine', '2026-02-12', '2026-02-15', 1, '${A}'),
     ('meet-b', '${B}', 'Invitation d''automne de Val-des-Hérons 2025', 'Val-des-Hérons', 'Piscine régionale de Val-des-Hérons', '2025-11-21', '2025-11-23', 1, '${B}'),
     ('meet-c', '${C}', 'Championnat régional d''hiver', NULL, NULL, NULL, NULL, 1, '${C}'),
     ('meet-d', '${D}', 'Brouillon de printemps 2026', 'Sainte-Ondine', 'Centre aquatique de Sainte-Ondine', '2026-03-01', '2026-03-01', 0, '${D}')`,
  `INSERT INTO meet_source (meet_id, source_file_id) VALUES
     ('meet-a', '${A}'), ('meet-a', '${F}'), ('meet-b', '${B}'), ('meet-c', '${C}'), ('meet-d', '${D}')`,
  `INSERT INTO club (id, code, name) VALUES
     ('${clubX}', 'CAVH', 'Club aquatique de Val-des-Hérons'),
     ('${clubY}', 'CPSO', 'Club de plongeon de Sainte-Ondine')`,
  `INSERT INTO diver (id, display_name, sex, hidden) VALUES
     ('${alice}', 'COURVILLE, Alice', 'F', 0),
     ('${hugo}', 'LANCTÔT, Hugo', 'M', 0),
     ('${chloe}', 'VERVILLE, Chloé', 'F', 0),
     ('${zoe}', 'BOISJOLI, Zoé', 'F', 0),
     ('${hidden}', 'CACHÉ, Léa', 'F', 1)`,
  `INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES
     ('alias-alice', '${alice}', 'COURVILLE, Alice', 'COURVILLE, ALICE'),
     ('alias-hugo', '${hugo}', 'LANCTÔT, Hugo', 'LANCTOT, HUGO'),
     ('alias-chloe', '${chloe}', 'VERVILLE, Chloé', 'VERVILLE, CHLOE'),
     ('alias-zoe', '${zoe}', 'BOISJOLI, Zoé', 'BOISJOLI, ZOE'),
     ('alias-hidden', '${hidden}', 'CACHÉ, Léa', 'CACHE, LEA')`,
  `INSERT INTO diver_merge (discarded_id, kept_id) VALUES ('${mergedAlice}', '${alice}')`,
  `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES
     ('ev-a1', 'meet-a', 1, 10, 'Filles 13-14 ans 1 m Finale', 'F', '13-14', '1m', 'final'),
     ('ev-a2', 'meet-a', 2, 40, 'Mixte Synchro 3 m Finale', 'X', 'Open', 'synchro_3m', 'final'),
     ('ev-b4', 'meet-b', 4, 120, 'Filles 13-14 ans 3 m Préliminaire', 'F', '13-14', '3m', 'prelim'),
     ('ev-c1', 'meet-c', 1, 10, 'Garçons Open 1 m Finale', 'M', 'Open', '1m', 'final')`,
  `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES
     ('en-a1-1', 'ev-a1', 1, 11, 'Filles 13-14 ans', '${clubX}', 'CAVH', 1, NULL, 78.2, 'ranked'),
     ('en-a1-2', 'ev-a1', 2, 12, 'Filles 13-14 ans', NULL, 'PLPM', 2, 31.0, 70.35, 'visitor'),
     ('en-a1-3', 'ev-a1', 3, 13, 'Filles 13-14 ans', '${clubX}', 'CAVH', NULL, NULL, 55.0, 'exhibition'),
     ('en-a1-4', 'ev-a1', 4, 14, 'Filles 13-14 ans', '${clubX}', 'CAVH', 3, NULL, 50.0, 'ranked'),
     ('en-a2-1', 'ev-a2', 1, 41, 'Open', NULL, NULL, 1, NULL, 250.08, 'ranked'),
     ('en-b4-5', 'ev-b4', 5, 125, 'Filles 13-14 ans', '${clubX}', 'CAVH', 2, NULL, 200.5, 'ranked'),
     ('en-b4-6', 'ev-b4', 6, 126, 'Filles 13-14 ans', '${clubX}', 'CAVH', 3, NULL, 190.15, 'ranked'),
     ('en-c1-1', 'ev-c1', 1, 11, 'Open', '${clubY}', 'CPSO', 1, NULL, 300.0, 'ranked')`,
  `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES
     ('en-a1-1', 0, '${alice}', 'alias-alice', 'COURVILLE, Alice'),
     ('en-a1-2', 0, '${chloe}', 'alias-chloe', 'VERVILLE, Chloé'),
     ('en-a1-3', 0, '${zoe}', 'alias-zoe', 'BOISJOLI, Zoé'),
     ('en-a1-4', 0, '${hidden}', 'alias-hidden', 'CACHÉ, Léa'),
     ('en-a2-1', 0, '${hugo}', 'alias-hugo', 'LANCTÔT, Hugo'),
     ('en-a2-1', 1, '${zoe}', 'alias-zoe', 'BOISJOLI, Zoé'),
     ('en-b4-5', 0, '${chloe}', 'alias-chloe', 'VERVILLE, Chloé'),
     ('en-b4-6', 0, '${alice}', 'alias-alice', 'COURVILLE, Alice'),
     ('en-c1-1', 0, '${hugo}', 'alias-hugo', 'LANCTÔT, Hugo')`,
  `INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status) VALUES
     ('en-a1-1', 1, '103B', NULL, NULL, 1.6, '[6.5,7,6.5,7,6.5]', NULL, 32.0, 32.0, 2, 1, 'ok'),
     ('en-a1-1', 2, '5132D', NULL, NULL, 2.2, '[7,7,6.5,7,7.5]', NULL, 46.2, 78.2, 1, 1, 'ok'),
     ('en-a1-1', 3, '201C', NULL, NULL, 1.5, '[0,0,0,0,0]', NULL, 0, 78.2, 1, 0, 'ok'),
     ('en-a2-1', 1, '5231D', NULL, '[1]', 2.0, '[6,6,6,6,6,6,6,6,6]', NULL, 36.0, 36.0, 1, 1, 'ok')`,
];

/** Two stored seasons; the API shows only the newest, in page order (not date order). */
export const API_V1_CALENDAR_SEED: readonly string[] = [
  `INSERT INTO calendar_season (season, source_url, content_sha256, updated_at) VALUES
     ('2025-2026', 'https://example.org/saison-2025-2026', '${"a".repeat(64)}', '2025-11-14T08:00:00.000Z'),
     ('2026-2027', 'https://example.org/saison-2026-2027', '${"b".repeat(64)}', '2026-11-14T08:00:00.000Z')`,
  `INSERT INTO calendar_entry (season, position, section, title, date_text, start_date, end_date, place, sportity_code, links_json) VALUES
     ('2025-2026', 1, 'provincial', 'Ancienne Invitation', '5 décembre 2025', '2025-12-05', '2025-12-05', 'Sainte-Ondine', NULL, '[]'),
     ('2026-2027', 1, 'provincial', 'Invitation de Noël de Sainte-Ondine', '4 au 6 décembre 2026', '2026-12-04', '2026-12-06', 'Sainte-Ondine', 'ONDINE26', '[{"label":"Invitation","url":"https://example.org/invitation-noel-sainte-ondine.pdf"}]'),
     ('2026-2027', 2, 'regional', 'Régionale de printemps', 'À venir', NULL, NULL, NULL, NULL, '[]'),
     ('2026-2027', 3, 'other', 'Coupe d''automne de Val-des-Hérons', '18 octobre 2026', '2026-10-18', '2026-10-18', 'Val-des-Hérons', NULL, '[{"label":"Résultats","url":"https://example.org/resultats-coupe-automne-val-des-herons.pdf"},{"label":"Horaire préliminaire des épreuves","url":"https://example.org/horaire-coupe-automne-val-des-herons.pdf"},{"label":"Programme officiel","url":"https://example.org/programme-coupe-automne-val-des-herons.pdf"},{"label":"Liste d’éligibilité","url":"https://example.org/eligibilite-coupe-automne-val-des-herons.pdf"},{"label":"Devis technique","url":"https://example.org/devis-coupe-automne-val-des-herons.pdf"},{"label":"Détails","url":"https://example.org/details-coupe-automne-val-des-herons.pdf"},{"label":"Formulaire d’inscription","url":"https://example.org/inscription-coupe-automne-val-des-herons.xlsx"},{"label":"Guide des bénévoles","url":"https://example.org/benevoles-coupe-automne-val-des-herons.pdf"}]')`,
];
