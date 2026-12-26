-- Second batch of one-off corrections to results read from booklets: a club left off some of a
-- diver's results in one meet, one club stored under two labels, two meets' venues, and five rows of
-- a region team event that were stored as athletes. A row changes only while it holds what it held
-- when the list was made. What did change is kept in data_fix_log, old and new, for a reverse
-- migration. No result belongs to another athlete afterwards. A merged club's row is removed, as an
-- /admin club merge removes it; the log holds it whole. On an empty database this changes nothing.

-- 1. A result printed without a club (a blank or a group code), of a diver whose other results in
--    that meet print one. The new club is the one those results hold.
CREATE TABLE fix_result (file TEXT, line INTEGER, total REAL, raw_club TEXT, club TEXT);
INSERT INTO fix_result VALUES
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 3684, 446.2, 'MA 11', 'SASKATOON'),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 3774, 483.7, 'MA 11', 'SASKATOON'),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 7713, 296.65, 'MOpen 6', 'SASKATOON'),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 7766, 271.45, 'MOpen 6', 'SASKATOON'),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 4935, 301.9, 'FA 10', 'SASKATOON'),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 5120, 343.8, 'FA 10', 'SASKATOON'),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 8121, 194.95, 'FOpen 5', 'SASKATOON'),
  ('7ac2e9ead7ff028b306ca4c3166ac335955dbcb4ad718147db4b6a8741a6f033', 433, 152.7, 'FB 7', 'GATINEAU'),
  ('7ac2e9ead7ff028b306ca4c3166ac335955dbcb4ad718147db4b6a8741a6f033', 536, 91.9, 'FB 7', 'GATINEAU'),
  ('e03f1cd7f24ce88b0fe676a11f2aaf583c86b4042f49b1e8141d672505bfa2c3', 3055, 164.65, NULL, 'ENVOL'),
  ('503c889c40ed2981e9d193acbb1f0c83e4de482446d70006ab7d3789db45fabc', 3097, 164.6, NULL, 'ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 49, 446.75, NULL, 'CYGNUS'),
  ('87940b05b1f00ad8338a517be2e87d0031d2ee14e36dd9e9dd692abb3059a149', 2771, 153.65, NULL, 'CAMO'),
  ('87940b05b1f00ad8338a517be2e87d0031d2ee14e36dd9e9dd692abb3059a149', 2871, 206.65, NULL, 'CAMO'),
  ('70487afa1195d40aaef6a628bf4e89bd086a428f440892f9427239ced0560ae0', 3574, 343.5, NULL, 'CAMO'),
  ('70487afa1195d40aaef6a628bf4e89bd086a428f440892f9427239ced0560ae0', 3588, 292.9, NULL, 'CAMO');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0026', 'result-club', en.id, NULL, MIN(oc.id)
FROM fix_result f
JOIN source_file sf ON sf.sha256 = f.file
JOIN meet m ON m.source_file_id = sf.id
JOIN event ev ON ev.meet_id = m.id
JOIN entry en ON en.event_id = ev.id AND en.source_line = f.line
JOIN entry_diver ed ON ed.entry_id = en.id
JOIN entry_diver od ON od.diver_id = ed.diver_id
JOIN entry other ON other.id = od.entry_id
JOIN event oe ON oe.id = other.event_id AND oe.meet_id = m.id
JOIN club oc ON oc.id = other.club_id AND oc.code = f.club COLLATE NOCASE
WHERE en.total = f.total AND en.raw_club IS f.raw_club AND en.club_id IS NULL
GROUP BY en.id;
DROP TABLE fix_result;

-- 2. One club under two labels. The first label's club is the one with a result in a booklet the
--    pair was read from. It joins the other label's club of its province. Else it joins the other
--    label's only club, when the booklets read show one club under the first label: a label
--    DiveTen did not know got a province from the meets alone. `only_file` moves that meet's
--    results and nothing else.
CREATE TABLE fix_merge (from_code TEXT, to_code TEXT, only_file TEXT);
INSERT INTO fix_merge VALUES
  ('DIVE VICTO', 'DIVE VIC', NULL),
  ('SS/WR', 'WHITE ROCK', NULL),
  ('DIVE CALGA', 'CALGARY', '1343963e3f06244eb7dff1c68c6018616a6b1e001ed970c88469c9a0e91889d0'),
  ('DIVE CALGARY', 'CALGARY', NULL),
  ('POINTE CLA', 'PCDC', NULL),
  ('BAD(USA)', 'BOSTON ARE', NULL),
  ('MOSS(USA)', 'MOSS FARMS', NULL),
  ('OPT(CAN)', 'OPTIMAL', NULL),
  ('REV(CAN)', 'REVOLUTION', NULL),
  ('PER', 'PERU', NULL),
  ('CBSO BRASIL', 'CBSO BRASI', NULL),
  ('BAD', 'BOSTON ARE', NULL),
  ('GREAT BRIT', 'GBR', NULL),
  ('NDC', 'NEBRASKA D', NULL),
  ('AMERICAN FLYERS', 'AMERICAN F', NULL),
  ('SWISS DIVING', 'SWISS DIVI', NULL),
  ('NODC', 'NEPEAN OTT', NULL),
  ('CYGNUS DIV', 'CYGNUS', NULL),
  ('SOARING EA', 'EAGLES', NULL),
  ('TEAM JAPAN', 'JAPAN', NULL),
  ('PACIFIC NO', 'PNW', NULL),
  ('STANFORD', 'STANFORD D', NULL),
  ('BDA', 'BOARDWORKS', NULL),
  ('CUBA', 'CUB', NULL),
  ('FRA', 'FRANCE', NULL),
  ('GERMANY', 'GER', NULL),
  ('KGTC DIVIN', 'KGTC', NULL),
  ('OPTIMAL DI', 'OPTIMAL', NULL),
  ('SSWRD', 'WHITE ROCK', NULL),
  ('THUNDER BA', 'TBDC', NULL),
  ('UNATTACHED', 'IND', NULL);
CREATE TABLE fix_merge_file (from_code TEXT, file TEXT);
INSERT INTO fix_merge_file VALUES
  ('DIVE VICTO', '7afa4cec8e2b7b3c66fb00e0aaa583f552b61307da5316d2da5ef148abaaa9dd'),
  ('DIVE VICTO', '0ba4561ac64708d99d7a130a7608c14530cdb5df369a3c69141580e3187ea6f4'),
  ('DIVE VICTO', '2b7cc9ca59d5438a1ef2430d6f14d911c0c3f3234483cd4f8fb4dde091be654c'),
  ('DIVE VICTO', 'c47607248e706fae953a5004b4467adf76a2245e69fdb6dd6a7961f03f2d7eff'),
  ('DIVE VICTO', '37c150c33b83644c298205098ed913656d53885b064a5e9dd972e52a45f15d01'),
  ('SS/WR', '7afa4cec8e2b7b3c66fb00e0aaa583f552b61307da5316d2da5ef148abaaa9dd'),
  ('SS/WR', '1ef8666adceff26655d7cc787c05d0ecc3603269006d84b2acf7a0218e1a61fe'),
  ('SS/WR', '37c150c33b83644c298205098ed913656d53885b064a5e9dd972e52a45f15d01'),
  ('SS/WR', '931c34abc3b8c7521bb5dc12e21bbaf51230c747c5080f2057102be06d383367'),
  ('SS/WR', '0ba4561ac64708d99d7a130a7608c14530cdb5df369a3c69141580e3187ea6f4'),
  ('SS/WR', '2b7cc9ca59d5438a1ef2430d6f14d911c0c3f3234483cd4f8fb4dde091be654c'),
  ('SS/WR', '4ce3dd52a54ff3df3461b54c7829b9411f62a5e8e81d39932ff726993d4ddfe7'),
  ('SS/WR', '68b5c292542be5245b8c3bc185f4aa5436316f58f90023d8845e251db77d83fd'),
  ('SS/WR', 'a921590f795c5f008da93a6f54964f4b7634e932a43f3aa9a3f8b79566bb215c'),
  ('SS/WR', 'dee08eb038503a99d9cc658ea4c6d6e8db2e39bbd8f8a4a75ae0f4ff4352f134'),
  ('SS/WR', '7f98845472c7d5e1def535a025167e735bee6c031130dd76b9f1c5b9da7cb778'),
  ('SS/WR', 'fdff00f68f54a050a743400604cfe33d83b5d9ff453862c622471a721b46bf2e'),
  ('SS/WR', 'd24e288228e6a132d5c598d26d6a93fd305a052fc3e90d658c68625cbb5cccaa'),
  ('DIVE CALGA', '1343963e3f06244eb7dff1c68c6018616a6b1e001ed970c88469c9a0e91889d0'),
  ('DIVE CALGARY', '1343963e3f06244eb7dff1c68c6018616a6b1e001ed970c88469c9a0e91889d0'),
  ('POINTE CLA', '53ad703f72c978b0fdfa5718d711d6bfb8b6daa83125f6fcef2cbbb0a2bbe15d'),
  ('POINTE CLA', '60cb1066dba69c29517149455f489d1b7bf6341e7969b1b66c29eaee05b43d0a'),
  ('POINTE CLA', '0443265b9800f546df55038c10fc924b8d56ac8d38f0cf72c5a23a6a4278c431'),
  ('POINTE CLA', '3436aa0b50ef778e8010d9d335cab9ac347c7537bc4fed7d418e33ac0d9e93c4'),
  ('POINTE CLA', 'b865249bd99237072f4453fbc05638d0754761d8b30bd424bac34c2dd0befb79'),
  ('POINTE CLA', '5cd047b740ae9ce6bd08e32fe467d2db8ff0aa597b3eddbafb0f2db81a227ae2'),
  ('POINTE CLA', 'e24766a4124e1240e2380b3cdecb1137a18340409247036d5d0f5ffa9a51bd57'),
  ('POINTE CLA', '1acd74a72d49ff2a9dbf439d27a0ac72836348118fab42654e80322f49b62dea'),
  ('POINTE CLA', 'dc6abaac1583b1ef96f05d3cf0a20273a8f5ef6651c5823ef0d2eab09491caee'),
  ('POINTE CLA', '221133f598911d1597d462b33dbc944f3dcddf4dee04140ac63b5e7170435fde'),
  ('POINTE CLA', '7d49ed417815d458c8886dbf7780e7fb14dca16a1315b5aa304f084a17211ef0'),
  ('POINTE CLA', '161a9cdbc08a7c4ccc7b9000e400593bde7e7090728568112a71d043d9da5c43'),
  ('BAD(USA)', '22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e'),
  ('MOSS(USA)', '22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e'),
  ('OPT(CAN)', '22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e'),
  ('REV(CAN)', '22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e'),
  ('PER', '5a049332c09e6d2281612cb754e12666864df6aa28f1afc99f30340ff852da4b'),
  ('CBSO BRASIL', '8de56ca539cc394d4e2c271e297598aceb54b72bfeecbcc27dac35f8e489cacd'),
  ('BAD', '8de56ca539cc394d4e2c271e297598aceb54b72bfeecbcc27dac35f8e489cacd'),
  ('GREAT BRIT', '8de56ca539cc394d4e2c271e297598aceb54b72bfeecbcc27dac35f8e489cacd'),
  ('NDC', '5e29173c25719322274b6b59b43b98bc8fd2aee9a40e0eb28711751442dbc0fe'),
  ('AMERICAN FLYERS', '5e29173c25719322274b6b59b43b98bc8fd2aee9a40e0eb28711751442dbc0fe'),
  ('SWISS DIVING', 'c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f'),
  ('NODC', 'c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f'),
  ('NODC', 'be2fb85f02f236f7a30b047b224c7c5f10362683ef697975d103a43a4d000589'),
  ('NODC', 'e6ac110d84e2328a10e56cebb2715f5e6aecd2ef1de63be5aff9efead2d6cf01'),
  ('NODC', 'bba40946bf1d62d3de4d0e075323ba63f78b2ded0454112502e4fa472ecf8f09'),
  ('NODC', 'cfca58876c6f5a39e664f9b5cbd6ea647190f7e99b9b3490b61a2895764d1ef0'),
  ('NODC', 'ffea8c9252a83594655e74934c14c8ef09563c385d59e85e80fb4c4cdfceb55a'),
  ('CYGNUS DIV', 'be2fb85f02f236f7a30b047b224c7c5f10362683ef697975d103a43a4d000589'),
  ('SOARING EA', '96b6bc49bdd91fa2bed241fb64d160d1a17df89b8caf8b5a554f2669f6fce3c6'),
  ('TEAM JAPAN', '96b6bc49bdd91fa2bed241fb64d160d1a17df89b8caf8b5a554f2669f6fce3c6'),
  ('PACIFIC NO', '23b58f9a1a291b822180238413f6f3b68f734c2c807550e2944605185b175208'),
  ('STANFORD', 'cfca58876c6f5a39e664f9b5cbd6ea647190f7e99b9b3490b61a2895764d1ef0'),
  ('BDA', '3a72a1538eb7c0df6e61e3261eacb5eff2a20cca40a9b3cbcd21df5c2fe8e999'),
  ('BDA', '1ef8666adceff26655d7cc787c05d0ecc3603269006d84b2acf7a0218e1a61fe'),
  ('BDA', '0ba4561ac64708d99d7a130a7608c14530cdb5df369a3c69141580e3187ea6f4'),
  ('BDA', '7afa4cec8e2b7b3c66fb00e0aaa583f552b61307da5316d2da5ef148abaaa9dd'),
  ('BDA', '2b7cc9ca59d5438a1ef2430d6f14d911c0c3f3234483cd4f8fb4dde091be654c'),
  ('BDA', '37c150c33b83644c298205098ed913656d53885b064a5e9dd972e52a45f15d01'),
  ('BDA', '4ce3dd52a54ff3df3461b54c7829b9411f62a5e8e81d39932ff726993d4ddfe7'),
  ('BDA', '931c34abc3b8c7521bb5dc12e21bbaf51230c747c5080f2057102be06d383367'),
  ('BDA', 'a921590f795c5f008da93a6f54964f4b7634e932a43f3aa9a3f8b79566bb215c'),
  ('BDA', 'dee08eb038503a99d9cc658ea4c6d6e8db2e39bbd8f8a4a75ae0f4ff4352f134'),
  ('BDA', '7f98845472c7d5e1def535a025167e735bee6c031130dd76b9f1c5b9da7cb778'),
  ('BDA', 'c260db69c432c5a9846738cf63271f269d94606c062eecd2a24c1581bc4793b1'),
  ('BDA', '1343963e3f06244eb7dff1c68c6018616a6b1e001ed970c88469c9a0e91889d0'),
  ('CUBA', 'c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f'),
  ('CUBA', '206117f04df1b47194ee7d86d7249529b3dc07774985eefd2314ded06f10c0c2'),
  ('CUBA', '96b6bc49bdd91fa2bed241fb64d160d1a17df89b8caf8b5a554f2669f6fce3c6'),
  ('CUBA', '5e29173c25719322274b6b59b43b98bc8fd2aee9a40e0eb28711751442dbc0fe'),
  ('CUBA', 'cfca58876c6f5a39e664f9b5cbd6ea647190f7e99b9b3490b61a2895764d1ef0'),
  ('FRA', '5a049332c09e6d2281612cb754e12666864df6aa28f1afc99f30340ff852da4b'),
  ('FRA', '8902c026064b2370a245e4e40a08d30777ec9d47a37ce094b7432249b654f09c'),
  ('GERMANY', '8de56ca539cc394d4e2c271e297598aceb54b72bfeecbcc27dac35f8e489cacd'),
  ('GERMANY', '206117f04df1b47194ee7d86d7249529b3dc07774985eefd2314ded06f10c0c2'),
  ('GERMANY', 'bba40946bf1d62d3de4d0e075323ba63f78b2ded0454112502e4fa472ecf8f09'),
  ('GERMANY', 'cfca58876c6f5a39e664f9b5cbd6ea647190f7e99b9b3490b61a2895764d1ef0'),
  ('KGTC DIVIN', '1ef8666adceff26655d7cc787c05d0ecc3603269006d84b2acf7a0218e1a61fe'),
  ('KGTC DIVIN', '0ba4561ac64708d99d7a130a7608c14530cdb5df369a3c69141580e3187ea6f4'),
  ('KGTC DIVIN', '7f98845472c7d5e1def535a025167e735bee6c031130dd76b9f1c5b9da7cb778'),
  ('KGTC DIVIN', 'c260db69c432c5a9846738cf63271f269d94606c062eecd2a24c1581bc4793b1'),
  ('OPTIMAL DI', '5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7'),
  ('OPTIMAL DI', '206117f04df1b47194ee7d86d7249529b3dc07774985eefd2314ded06f10c0c2'),
  ('OPTIMAL DI', 'a4511c1b731073aae80adf963fe8897ed098d3ffee21a146e20bc106c45f6b72'),
  ('OPTIMAL DI', 'bba40946bf1d62d3de4d0e075323ba63f78b2ded0454112502e4fa472ecf8f09'),
  ('OPTIMAL DI', '23b58f9a1a291b822180238413f6f3b68f734c2c807550e2944605185b175208'),
  ('OPTIMAL DI', 'c5b3f3b904e5a3796452bb5a2f5590f09b7421bbe99b8ee0bb7759b55101af09'),
  ('SSWRD', '3a72a1538eb7c0df6e61e3261eacb5eff2a20cca40a9b3cbcd21df5c2fe8e999'),
  ('SSWRD', 'c3e056c5a225faa83e0becf5e112696bd5c9f6269dad49dfd143041df1d1c384'),
  ('THUNDER BA', 'f249d16b75d49149c9898cf19e0224f242a2b16a7b318d03c1e0021ef83e2c43'),
  ('THUNDER BA', '23a8b8475a55cd5f543dd319dd2269069a973fcdbc2962dfeecb87ee49f891c2'),
  ('THUNDER BA', '17e7365cbe0eb65f44e682ba71d0c7bfcde2aacd45ef69d602916f83535d4ecf'),
  ('THUNDER BA', 'ba69a24b64b4f727385fb1fce4b4b0d25164e54d1f66442a80b6ac8e45139edb'),
  ('UNATTACHED', '53ad703f72c978b0fdfa5718d711d6bfb8b6daa83125f6fcef2cbbb0a2bbe15d'),
  ('UNATTACHED', 'ec5b7d08093ed1a78039c0ab088e8cbb04fe8a5419647c07f0a5fcbba6617516'),
  ('UNATTACHED', '025d287c617789abf4e481afd53abbd2599d001b2e2661f983c88c0a4158e40e');
CREATE TABLE fix_source AS
SELECT s.id AS from_id, s.province AS province, g.from_code, g.to_code, g.only_file
FROM fix_merge g
JOIN club s ON s.code = g.from_code COLLATE NOCASE
WHERE EXISTS (
  SELECT 1 FROM entry en
  JOIN event ev ON ev.id = en.event_id
  JOIN meet m ON m.id = ev.meet_id
  JOIN source_file sf ON sf.id = m.source_file_id
  JOIN fix_merge_file f ON f.file = sf.sha256 AND f.from_code = g.from_code
  WHERE en.club_id = s.id);
CREATE TABLE fix_pair AS
SELECT x.from_id, x.only_file,
  (SELECT t.id FROM club t
   WHERE t.code = x.to_code COLLATE NOCASE AND t.id <> x.from_id
     AND (t.province = x.province OR (
       (SELECT COUNT(*) FROM club u WHERE u.code = x.to_code COLLATE NOCASE) = 1 AND
       (SELECT COUNT(*) FROM fix_source y WHERE y.from_code = x.from_code) = 1))
   ORDER BY t.province <> x.province LIMIT 1) AS to_id
FROM fix_source x;
DROP TABLE fix_source;
DELETE FROM fix_pair WHERE to_id IS NULL;
-- A club holds a printed label once: a pair whose label the other club already holds is left.
DELETE FROM fix_pair WHERE only_file IS NULL AND EXISTS (
  SELECT 1 FROM club_alias a
  JOIN club_alias held ON held.raw_code = a.raw_code
  WHERE a.club_id = fix_pair.from_id AND held.club_id = fix_pair.to_id);
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0026', 'merge-result', en.id, p.from_id, p.to_id
FROM fix_pair p
JOIN entry en ON en.club_id = p.from_id
WHERE p.only_file IS NULL OR EXISTS (
  SELECT 1 FROM event ev
  JOIN meet m ON m.id = ev.meet_id
  JOIN source_file sf ON sf.id = m.source_file_id
  WHERE ev.id = en.event_id AND sf.sha256 = p.only_file);
-- The label's alias follows, so a later booklet of the alias's province joins the one club too.
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0026', 'merge-alias', json_array(a.normalized, a.province), p.from_id, p.to_id
FROM fix_pair p
JOIN club_alias a ON a.club_id = p.from_id
WHERE p.only_file IS NULL;
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0026', 'merge-club', c.id, json_array(c.code, c.name, c.province), p.to_id
FROM fix_pair p
JOIN club c ON c.id = p.from_id
WHERE p.only_file IS NULL;
DROP TABLE fix_pair;
DROP TABLE fix_merge;
DROP TABLE fix_merge_file;

-- 3. A venue printed in the meet's title only. `edited` keeps a later reading from undoing it.
CREATE TABLE fix_venue (file TEXT, venue TEXT);
INSERT INTO fix_venue VALUES
  ('60cb1066dba69c29517149455f489d1b7bf6341e7969b1b66c29eaee05b43d0a', 'Parc Jean-Drapeau'),
  ('1a0ddaafc322b570c129be8e12333a3307f82411742f4e947506db95cf2389f7', 'Centre Claude-Robillard');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0026', 'venue', m.id, json_array(m.venue, m.edited), json_array(f.venue, 1)
FROM fix_venue f
JOIN source_file sf ON sf.sha256 = f.file
JOIN meet m ON m.source_file_id = sf.id
WHERE m.venue IS NULL AND m.edited = 0;
DROP TABLE fix_venue;

-- 4. A region team's row stored as an athlete: hidden, as /admin hides one. Only while that row is
--    all the athlete holds.
CREATE TABLE fix_region (file TEXT, line INTEGER, total REAL, name TEXT);
INSERT INTO fix_region VALUES
  ('832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 3708, 223.95, 'LAURENTIDES,'),
  ('832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 3720, 223.7, 'MONTRÉAL,'),
  ('832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 3756, 219.7, 'OUTAOUAIS,'),
  ('832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 3744, 223.55, 'RIVE-SUD,'),
  ('832e423c8c44b6c76d17166c8ca2dfb1242e0c75b116a1cd85f930eb2c4de62a', 3840, 171.05, 'SUD-OUEST,');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0026', 'hide-region', d.id, json_array(d.hidden, d.hidden_by_reread), json_array(1, 0)
FROM fix_region f
JOIN source_file sf ON sf.sha256 = f.file
JOIN meet m ON m.source_file_id = sf.id
JOIN event ev ON ev.meet_id = m.id
JOIN entry en ON en.event_id = ev.id AND en.source_line = f.line
JOIN entry_diver ed ON ed.entry_id = en.id
JOIN diver d ON d.id = ed.diver_id
WHERE en.total = f.total AND d.display_name = f.name AND d.hidden = 0
  AND NOT EXISTS (SELECT 1 FROM entry_diver o WHERE o.diver_id = d.id AND o.entry_id <> en.id);
DROP TABLE fix_region;

-- Apply what was selected above.
UPDATE entry SET club_id = (SELECT new FROM data_fix_log
  WHERE fix = '0026' AND kind IN ('result-club', 'merge-result') AND id = entry.id)
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0026' AND kind IN ('result-club', 'merge-result'));
UPDATE club_alias SET club_id = (SELECT new FROM data_fix_log
  WHERE fix = '0026' AND kind = 'merge-alias' AND id = json_array(club_alias.normalized, club_alias.province))
WHERE EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026' AND kind = 'merge-alias'
  AND id = json_array(club_alias.normalized, club_alias.province) AND old = club_alias.club_id);
DELETE FROM club WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0026' AND kind = 'merge-club');
UPDATE meet SET (venue, edited) = (SELECT json_extract(new, '$[0]'), json_extract(new, '$[1]')
  FROM data_fix_log WHERE fix = '0026' AND kind = 'venue' AND id = meet.id)
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0026' AND kind = 'venue');
UPDATE diver SET hidden = 1, hidden_by_reread = 0
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0026' AND kind = 'hide-region');

-- The site's stored copies are rebuilt only when something changed.
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026');
INSERT INTO results_change (version, touched)
SELECT results_version, json_object(
  'meets', (SELECT json_group_array(meet) FROM (
    SELECT ev.meet_id AS meet FROM data_fix_log l JOIN entry en ON en.id = l.id JOIN event ev ON ev.id = en.event_id
      WHERE l.fix = '0026' AND l.kind IN ('result-club', 'merge-result')
    UNION SELECT id FROM data_fix_log WHERE fix = '0026' AND kind = 'venue')),
  'divers', (SELECT json_group_array(id) FROM data_fix_log WHERE fix = '0026' AND kind = 'hide-region'),
  'clubs', (SELECT json_group_array(club) FROM (
    SELECT old AS club FROM data_fix_log WHERE fix = '0026' AND kind = 'merge-result'
    UNION SELECT new FROM data_fix_log WHERE fix = '0026' AND kind IN ('result-club', 'merge-result'))))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026');
