-- One athlete stored as two records: a booklet printed the given name first without a comma, or
-- spelled a family name two ways between a preliminary and a final. Each of the 25 pairs was checked
-- in its booklets. A pair is joined only while each listed result (booklet, line, total) is stored
-- as it was listed, each side is one record, the record that goes holds no other result, the two
-- were never in one event, and /admin holds no rejected candidate between them: that says they are
-- two people. A pair whose two records' results, taken together, are of meets of more than one
-- province (national and international meets are Quebec's) stays two pages: a doubtful pair is
-- never one public page. The join writes what a merge by hand in /admin writes, so /admin can undo
-- each one, and data_fix_log keeps which record went into which. No name is in this migration.
-- On an empty database this changes nothing.
CREATE TABLE fix_result (pair INTEGER, side TEXT, file TEXT, line INTEGER, total REAL);
INSERT INTO fix_result VALUES
  (30, 'goes', '83d899ff123611e5b307f30332916d3342febd09ec247f5cd260f8db397f69e3', 2077, 201.2),
  (30, 'goes', '83d899ff123611e5b307f30332916d3342febd09ec247f5cd260f8db397f69e3', 2169, 193.1),
  (30, 'keep', '83d899ff123611e5b307f30332916d3342febd09ec247f5cd260f8db397f69e3', 2233, 189.6),
  (30, 'keep', '509eb1aeef7f13f32ce96e68d7b5b0ed262d17243263e68765b2193f6a785eab', 1630, 168.4),
  (33, 'goes', '96b6bc49bdd91fa2bed241fb64d160d1a17df89b8caf8b5a554f2669f6fce3c6', 5564, 272.65),
  (33, 'goes', '96b6bc49bdd91fa2bed241fb64d160d1a17df89b8caf8b5a554f2669f6fce3c6', 5636, 280.05),
  (33, 'keep', '931c34abc3b8c7521bb5dc12e21bbaf51230c747c5080f2057102be06d383367', 2343, 312.05),
  (33, 'keep', '37665d52791008901bec744e9396d51941b23d8ba80d7a704100a87824ac47dd', 2621, 279.4),
  (41, 'goes', '7f98845472c7d5e1def535a025167e735bee6c031130dd76b9f1c5b9da7cb778', 14078, 254.4),
  (41, 'keep', '1343963e3f06244eb7dff1c68c6018616a6b1e001ed970c88469c9a0e91889d0', 2347, 391.6),
  (41, 'keep', '3b6565b16bebd52da6a471b1c654d6a00f0b2dc61a6d5c857e7177ff7d0db89c', 2799, 430.0),
  (42, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 1767, 143.25),
  (42, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 1924, 142.5),
  (42, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 2053, 153.8),
  (42, 'keep', '1343963e3f06244eb7dff1c68c6018616a6b1e001ed970c88469c9a0e91889d0', 4583, 385.35),
  (42, 'keep', '1acd74a72d49ff2a9dbf439d27a0ac72836348118fab42654e80322f49b62dea', 1305, 362.5),
  (59, 'goes', '2d6727d154e4e84a38acffe908dd79222003fa64517b5e037ab9753442e9d48f', 2926, 180.4),
  (59, 'goes', '2d6727d154e4e84a38acffe908dd79222003fa64517b5e037ab9753442e9d48f', 3031, 193.3),
  (59, 'goes', '2d6727d154e4e84a38acffe908dd79222003fa64517b5e037ab9753442e9d48f', 3143, 163.45),
  (59, 'goes', '4b4ecea1608f3ac072403a9217a5513d6a6ef23e6c7d57525cef95d36e2d1f09', 1800, 173.5),
  (59, 'goes', '4b4ecea1608f3ac072403a9217a5513d6a6ef23e6c7d57525cef95d36e2d1f09', 1872, 181.35),
  (59, 'goes', '610e65daeb9df8d3bf13f1e405263aabaa135a38f8cb12bc44cf5645d6cade50', 3064, 167.6),
  (59, 'goes', '610e65daeb9df8d3bf13f1e405263aabaa135a38f8cb12bc44cf5645d6cade50', 3190, 104.35),
  (59, 'goes', '610e65daeb9df8d3bf13f1e405263aabaa135a38f8cb12bc44cf5645d6cade50', 3236, 163.45),
  (59, 'goes', '832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 4639, 147.85),
  (59, 'goes', '832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 4686, 244.5),
  (59, 'goes', '832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 4726, 191.25),
  (59, 'goes', '832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 4782, 281.2),
  (59, 'goes', 'd0c91a5b77cc596211ea527c6d08aa12dd9f0b261020a90cbecf088bcfe8a9c3', 6103, 185.85),
  (59, 'goes', 'd0c91a5b77cc596211ea527c6d08aa12dd9f0b261020a90cbecf088bcfe8a9c3', 6139, 237.3),
  (59, 'keep', 'd0c91a5b77cc596211ea527c6d08aa12dd9f0b261020a90cbecf088bcfe8a9c3', 5634, 210.9),
  (59, 'keep', '83d899ff123611e5b307f30332916d3342febd09ec247f5cd260f8db397f69e3', 3667, 292.0),
  (71, 'goes', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 7463, 174.4),
  (71, 'goes', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 7634, 149.5),
  (71, 'goes', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 7750, 132.6),
  (71, 'keep', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 7789, 149.6),
  (71, 'keep', '0ba4561ac64708d99d7a130a7608c14530cdb5df369a3c69141580e3187ea6f4', 4122, 206.05),
  (72, 'goes', 'a357603328bb3740276503ccacf43f3cf4f4019cbd31769060cfd4a07f1d915b', 2071, 315.15),
  (72, 'goes', 'a357603328bb3740276503ccacf43f3cf4f4019cbd31769060cfd4a07f1d915b', 2138, 308.1),
  (72, 'goes', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 6467, 311.2),
  (72, 'goes', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 6632, 347.6),
  (72, 'goes', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 6775, 307.35),
  (72, 'keep', 'a357603328bb3740276503ccacf43f3cf4f4019cbd31769060cfd4a07f1d915b', 2324, 277.05),
  (72, 'keep', 'f0d17f24d906bc0620fe59dc7cf9a915f0d6757fcc8e3705b6262dcd34047520', 7188, 259.1),
  (79, 'goes', 'c84e26585d20c8a51ec91fc6352404ce18b3e611e8f4b4d7340ed85cfc60c780', 5693, 403.45),
  (79, 'keep', '2987ac23b5c220307257fad067d19640f201bb4c2f2c89b4514478bef1263bb5', 1199, 369.65),
  (79, 'keep', '5ed228540b79ebfe6ba5d145a1aadace0463e21acdb351028835bbca5c21d4a7', 1355, 400.05),
  (80, 'goes', 'a74193874739936fadb8e96d486d0ed4abc375b5df0f894d67495476a657f081', 2677, 175.2),
  (80, 'goes', 'a74193874739936fadb8e96d486d0ed4abc375b5df0f894d67495476a657f081', 2880, 169.8),
  (80, 'goes', 'af2b77d17905e297209d2f3bc5a4ce6430a4c3155af4686206a6f3b576a09d72', 5222, 167.2),
  (80, 'goes', 'af2b77d17905e297209d2f3bc5a4ce6430a4c3155af4686206a6f3b576a09d72', 5315, 164.95),
  (80, 'goes', 'af2b77d17905e297209d2f3bc5a4ce6430a4c3155af4686206a6f3b576a09d72', 2132, 150.5),
  (80, 'goes', 'f177c6ac59a9cd0a7068107bb1da8d54830db5aeeb8855ee383f5aa7b219d02a', 5476, 167.2),
  (80, 'goes', 'f177c6ac59a9cd0a7068107bb1da8d54830db5aeeb8855ee383f5aa7b219d02a', 5569, 164.95),
  (80, 'goes', 'f177c6ac59a9cd0a7068107bb1da8d54830db5aeeb8855ee383f5aa7b219d02a', 2386, 150.5),
  (80, 'keep', 'a74193874739936fadb8e96d486d0ed4abc375b5df0f894d67495476a657f081', 2932, 145.6),
  (80, 'keep', 'af2b77d17905e297209d2f3bc5a4ce6430a4c3155af4686206a6f3b576a09d72', 5353, 144.8),
  (83, 'goes', 'a74193874739936fadb8e96d486d0ed4abc375b5df0f894d67495476a657f081', 4908, 136.0),
  (83, 'goes', 'a74193874739936fadb8e96d486d0ed4abc375b5df0f894d67495476a657f081', 4944, 122.4),
  (83, 'goes', 'a74193874739936fadb8e96d486d0ed4abc375b5df0f894d67495476a657f081', 4980, 124.0),
  (83, 'keep', 'a74193874739936fadb8e96d486d0ed4abc375b5df0f894d67495476a657f081', 4699, 156.8),
  (83, 'keep', '19719e81e1e068e9a4633fdb7626356aee361c93d8191b1e403375437a4c8d35', 7027, 175.65),
  (88, 'goes', '786f86b3c0153f349566f4b2b36a7c0a91cbfbbe7d29c2b6b06b441b03afbda0', 6327, 309.25),
  (88, 'goes', '786f86b3c0153f349566f4b2b36a7c0a91cbfbbe7d29c2b6b06b441b03afbda0', 6542, 313.85),
  (88, 'goes', '786f86b3c0153f349566f4b2b36a7c0a91cbfbbe7d29c2b6b06b441b03afbda0', 6755, 269.5),
  (88, 'keep', '786f86b3c0153f349566f4b2b36a7c0a91cbfbbe7d29c2b6b06b441b03afbda0', 6898, 277.0),
  (88, 'keep', '17e7365cbe0eb65f44e682ba71d0c7bfcde2aacd45ef69d602916f83535d4ecf', 2021, 298.0),
  (96, 'goes', '9a9ba191faad3226f7821aff683358c09dffde80490ebfe8d33f85de8c3c7bf5', 4330, 162.8),
  (96, 'keep', '9a9ba191faad3226f7821aff683358c09dffde80490ebfe8d33f85de8c3c7bf5', 4568, 173.6),
  (96, 'keep', '0284f2f14a7d6ecdf1e775b1bba08df70d930ce07d54c1cc806086840ff1207d', 4059, 162.9),
  (104, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 2358, 138.15),
  (104, 'keep', '18a9d6e87b29c01a64be40f765b735da842aca763f5042264249c0dabb0abc81', 3883, 162.9),
  (104, 'keep', '69452b5fe4e26eaddef9765e0599ae89fcedfcdd7bd11d5fa8218a63f62fe4d4', 3181, 123.45),
  (105, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 1014, 148.6),
  (105, 'keep', '18a9d6e87b29c01a64be40f765b735da842aca763f5042264249c0dabb0abc81', 1880, 139.35),
  (105, 'keep', 'd8f18ee3e1d439647d298132ca8b70c1fd3b17c5ba79b2a83b962dee01ef8717', 216, 132.95),
  (106, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 750, 231.9),
  (106, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 838, 213.8),
  (106, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 878, 214.4),
  (106, 'keep', 'cdbffd06c46bacbb1f55663e7f758e07e4152ca5275d1d35701651fe9f27a9ec', 3672, 241.6),
  (106, 'keep', 'da9f870704ad5ee9f5e9c41e220c9d51b47911828c806903333d341f3e60b381', 2028, 201.1),
  (107, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 3217, 121.6),
  (107, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 3262, 118.4),
  (107, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 3307, 111.2),
  (107, 'keep', '18a9d6e87b29c01a64be40f765b735da842aca763f5042264249c0dabb0abc81', 4561, 114.55),
  (107, 'keep', 'd080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 3183, 83.0),
  (108, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 970, 183.35),
  (108, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 1101, 207.7),
  (108, 'keep', '18a9d6e87b29c01a64be40f765b735da842aca763f5042264249c0dabb0abc81', 1888, 134.05),
  (108, 'keep', '69452b5fe4e26eaddef9765e0599ae89fcedfcdd7bd11d5fa8218a63f62fe4d4', 1063, 167.2),
  (109, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 926, 223.85),
  (109, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 1145, 127.95),
  (109, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 1212, 175.85),
  (109, 'keep', '18a9d6e87b29c01a64be40f765b735da842aca763f5042264249c0dabb0abc81', 1794, 204.3),
  (109, 'keep', '69452b5fe4e26eaddef9765e0599ae89fcedfcdd7bd11d5fa8218a63f62fe4d4', 1016, 216.1),
  (110, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 778, 214.45),
  (110, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 847, 203.2),
  (110, 'keep', '18a9d6e87b29c01a64be40f765b735da842aca763f5042264249c0dabb0abc81', 1708, 224.9),
  (110, 'keep', '69452b5fe4e26eaddef9765e0599ae89fcedfcdd7bd11d5fa8218a63f62fe4d4', 884, 191.45),
  (111, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 2306, 210.9),
  (111, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 2397, 158.45),
  (111, 'keep', '18a9d6e87b29c01a64be40f765b735da842aca763f5042264249c0dabb0abc81', 3668, 225.3),
  (111, 'keep', '69452b5fe4e26eaddef9765e0599ae89fcedfcdd7bd11d5fa8218a63f62fe4d4', 2830, 194.15),
  (112, 'goes', '15827874542d9bb6472f81743e43713a1986cc958a8accf77d38167f09c8008b', 2366, 133.85),
  (112, 'keep', 'e40a13a8e0df05137c7f9cc98ad4420e0b01d644abf2a5f7fa3ecffb969a2de9', 19, 93.7),
  (114, 'goes', '6f5becd67eae31c3e26e47458a4fe5f93758eb5ac9716039f09185cf46c6daa6', 909, 0.0),
  (114, 'keep', '0a9041c8225c31439084756f547c2fbbd66bb529787948cacdc8b8c499b3ead5', 625, 139.65),
  (114, 'keep', '1c6fa191d9be6352bd7d867614a8ebacd2f5966197e05fcbd0832260e4f8a107', 2300, 159.65),
  (115, 'goes', '6f5becd67eae31c3e26e47458a4fe5f93758eb5ac9716039f09185cf46c6daa6', 2249, 0.0),
  (115, 'keep', '0a9041c8225c31439084756f547c2fbbd66bb529787948cacdc8b8c499b3ead5', 1376, 130.9),
  (115, 'keep', '0335790cb410b7e66ec4b13732e965ca80e168dc1c6a077342d1dd2e6113949c', 741, 95.3),
  (122, 'goes', '70487afa1195d40aaef6a628bf4e89bd086a428f440892f9427239ced0560ae0', 2040, 290.95),
  (122, 'keep', '70487afa1195d40aaef6a628bf4e89bd086a428f440892f9427239ced0560ae0', 1550, 282.8),
  (122, 'keep', 'c5b3f3b904e5a3796452bb5a2f5590f09b7421bbe99b8ee0bb7759b55101af09', 2256, 310.5),
  (126, 'goes', '70487afa1195d40aaef6a628bf4e89bd086a428f440892f9427239ced0560ae0', 2341, 480.15),
  (126, 'keep', '70487afa1195d40aaef6a628bf4e89bd086a428f440892f9427239ced0560ae0', 2415, 528.35),
  (126, 'keep', '025d287c617789abf4e481afd53abbd2599d001b2e2661f983c88c0a4158e40e', 9388, 415.4);

CREATE TABLE fix_side AS
SELECT l.pair, l.side, MIN(h.diver_id) AS diver_id
FROM (SELECT pair, side, COUNT(*) AS listed FROM fix_result GROUP BY pair, side) l
JOIN (
  SELECT f.pair, f.side, ed.diver_id
  FROM fix_result f
  JOIN source_file sf ON sf.sha256 = f.file
  JOIN meet m ON m.source_file_id = sf.id
  JOIN event ev ON ev.meet_id = m.id
  JOIN entry en ON en.event_id = ev.id AND en.source_line = f.line AND en.total = f.total
  JOIN entry_diver ed ON ed.entry_id = en.id
  WHERE (SELECT COUNT(*) FROM entry_diver x WHERE x.entry_id = en.id) = 1
) h ON h.pair = l.pair AND h.side = l.side
GROUP BY l.pair, l.side
HAVING COUNT(*) = l.listed AND COUNT(DISTINCT h.diver_id) = 1;

CREATE TABLE fix_join AS
SELECT g.pair, '0028-' || g.pair AS resolution_key, g.diver_id AS goes, k.diver_id AS keeps
FROM fix_side g
JOIN fix_side k ON k.pair = g.pair AND k.side = 'keep'
JOIN diver gone ON gone.id = g.diver_id
JOIN diver kept ON kept.id = k.diver_id
WHERE g.side = 'goes' AND g.diver_id <> k.diver_id
  AND (SELECT COUNT(*) FROM entry_diver WHERE diver_id = g.diver_id)
    = (SELECT COUNT(*) FROM fix_result f WHERE f.pair = g.pair AND f.side = 'goes')
  AND NOT (gone.sex = 'F' AND kept.sex = 'M') AND NOT (gone.sex = 'M' AND kept.sex = 'F')
  AND NOT EXISTS (
    SELECT 1 FROM entry_diver ea
    JOIN entry xa ON xa.id = ea.entry_id
    JOIN entry xb ON xb.event_id = xa.event_id
    JOIN entry_diver eb ON eb.entry_id = xb.id
    WHERE ea.diver_id = g.diver_id AND eb.diver_id = k.diver_id)
  AND (SELECT COUNT(DISTINCT m.province) FROM entry_diver ed
    JOIN entry en ON en.id = ed.entry_id
    JOIN event ev ON ev.id = en.event_id
    JOIN meet m ON m.id = ev.meet_id
    WHERE ed.diver_id IN (g.diver_id, k.diver_id)) = 1
  AND NOT EXISTS (
    SELECT 1 FROM merge_candidate mc
    JOIN diver_alias a ON a.id = mc.alias_a
    JOIN diver_alias b ON b.id = mc.alias_b
    WHERE mc.status = 'rejected'
      AND ((a.diver_id = g.diver_id AND b.diver_id = k.diver_id)
        OR (a.diver_id = k.diver_id AND b.diver_id = g.diver_id)));

-- The statements of a merge by hand (worker/diver-merge.ts), in its order, for every joined pair.
INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
  discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
SELECT NULL, j.resolution_key, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), k.id, d.id,
  d.display_name, d.sex, d.hidden, k.sex, k.hidden,
  (SELECT json_group_array(id) FROM diver_alias WHERE diver_id = d.id),
  (SELECT json_group_array(discarded_id) FROM diver_merge WHERE kept_id = d.id)
FROM fix_join j JOIN diver k ON k.id = j.keeps JOIN diver d ON d.id = j.goes
ORDER BY j.pair;
UPDATE merge_candidate SET status = 'merged', resolution_key = (
  SELECT j.resolution_key FROM fix_join j
  JOIN diver_alias a ON a.id = merge_candidate.alias_a
  JOIN diver_alias b ON b.id = merge_candidate.alias_b
  WHERE (a.diver_id = j.keeps AND b.diver_id = j.goes) OR (a.diver_id = j.goes AND b.diver_id = j.keeps))
WHERE status = 'open' AND EXISTS (
  SELECT 1 FROM fix_join j
  JOIN diver_alias a ON a.id = merge_candidate.alias_a
  JOIN diver_alias b ON b.id = merge_candidate.alias_b
  WHERE (a.diver_id = j.keeps AND b.diver_id = j.goes) OR (a.diver_id = j.goes AND b.diver_id = j.keeps));
UPDATE diver_alias SET diver_id = (SELECT keeps FROM fix_join WHERE goes = diver_alias.diver_id)
WHERE diver_id IN (SELECT goes FROM fix_join);
UPDATE entry_diver SET diver_id = (SELECT keeps FROM fix_join WHERE goes = entry_diver.diver_id)
WHERE diver_id IN (SELECT goes FROM fix_join);
UPDATE diver SET hidden = 1
WHERE id IN (SELECT j.keeps FROM fix_join j JOIN diver d ON d.id = j.goes WHERE d.hidden = 1);
UPDATE diver SET sex = (
  SELECT CASE
    WHEN count(DISTINCT ev.sex) = 1 AND max(ev.sex) = 'F' THEN 'F'
    WHEN count(DISTINCT ev.sex) = 1 AND max(ev.sex) = 'M' THEN 'M'
    ELSE 'X'
  END
  FROM entry_diver ed
  JOIN entry e ON e.id = ed.entry_id
  JOIN event ev ON ev.id = e.event_id
  WHERE ed.diver_id = diver.id AND ev.sex IN ('F', 'M'))
WHERE id IN (SELECT keeps FROM fix_join);
UPDATE diver_merge SET kept_id = (SELECT keeps FROM fix_join WHERE goes = diver_merge.kept_id)
WHERE kept_id IN (SELECT goes FROM fix_join);
INSERT INTO diver_merge (discarded_id, kept_id)
SELECT goes, keeps FROM fix_join WHERE true
ON CONFLICT (discarded_id) DO UPDATE SET kept_id = excluded.kept_id;
DELETE FROM diver WHERE id IN (SELECT goes FROM fix_join);
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0028', 'join-diver', goes, goes, keeps FROM fix_join;
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM fix_join);
INSERT INTO results_change (version, touched)
SELECT results_version, json_object('divers', (SELECT json_group_array(diver) FROM (
  SELECT goes AS diver FROM fix_join UNION ALL SELECT keeps FROM fix_join)))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM fix_join);

DROP TABLE fix_join;
DROP TABLE fix_side;
DROP TABLE fix_result;
