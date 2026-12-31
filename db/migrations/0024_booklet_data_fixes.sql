-- One-off corrections to results read from booklets before the fuller reading: each is printed in the
-- booklet. A row changes only while it holds exactly the value it had when the list was made, so a row
-- that has changed since is left alone. What did change is kept in data_fix_log, old and new, for a
-- reverse migration. No result, club or meet is deleted; a second copy of a meet is unpublished.
-- On an empty database this changes nothing.
CREATE TABLE data_fix_log (fix TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, old TEXT, new TEXT, PRIMARY KEY (fix, kind, id));

-- 1. A result's club: a tier mark or an age-group code read as part of it, or one club written two ways.
CREATE TABLE fix_club (file TEXT, line INTEGER, total REAL, raw_club TEXT, from_code TEXT, to_key TEXT);
INSERT INTO fix_club VALUES
  ('a6494d41e4e6152ae4abaff59ef1c889b66cdd12815f6c7f9e41df9014760192', 3507, 241.1, 'T1 FR VALLEY', 'T1 FR VALLEY', 'FR VALLEY'),
  ('a6494d41e4e6152ae4abaff59ef1c889b66cdd12815f6c7f9e41df9014760192', 4435, 134.55, 'T1 BOARDWORKS', 'T1 BOARDWORKS', 'BOARDWORKS'),
  ('a6494d41e4e6152ae4abaff59ef1c889b66cdd12815f6c7f9e41df9014760192', 4441, 108.95, 'T1 BOARDWORKS', 'T1 BOARDWORKS', 'BOARDWORKS'),
  ('a6494d41e4e6152ae4abaff59ef1c889b66cdd12815f6c7f9e41df9014760192', 7315, 200.05, 'T1 BOARDWORKS', 'T1 BOARDWORKS', 'BOARDWORKS'),
  ('a6494d41e4e6152ae4abaff59ef1c889b66cdd12815f6c7f9e41df9014760192', 7323, 176.8, 'T1 BOARDWORKS', 'T1 BOARDWORKS', 'BOARDWORKS'),
  ('a6494d41e4e6152ae4abaff59ef1c889b66cdd12815f6c7f9e41df9014760192', 4447, 93.0, 'T1 WHITE ROCK', 'T1 WHITE ROCK', 'WHITE ROCK'),
  ('0a9041c8225c31439084756f547c2fbbd66bb529787948cacdc8b8c499b3ead5', 1232, 182.85, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('0a9041c8225c31439084756f547c2fbbd66bb529787948cacdc8b8c499b3ead5', 1275, 196.85, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 2140, 321.2, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 4035, 304.95, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1687, 294.4, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1716, 290.8, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2005, 340.45, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2015, 321.8, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2099, 308.7, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3886, 311.4, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3954, 255.55, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2277, 200.7, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2371, 162.2, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2517, 163.85, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2557, 195.0, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2569, 181.35, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 3787, 122.3, 'T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2291, 186.85, 'T1 TROIS', 'T1 TROIS', 'TROIS'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2411, 138.25, 'T1 TROIS', 'T1 TROIS', 'TROIS'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2477, 183.85, 'T1 TROIS', 'T1 TROIS', 'TROIS'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 2168, 260.1, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 2184, 240.55, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 2192, 223.45, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('4914a483c3bded4fbce2b5dbc99d3e40274e6ae4e3a555eb49d08f4a03223c57', 2177, 262.95, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1041, 286.9, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1066, 310.05, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1093, 301.75, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1094, 261.6, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 4443, 233.55, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2025, 275.2, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2079, 357.7, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2089, 336.0, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2153, 267.3, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2161, 241.4, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2317, 175.75, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2331, 168.3, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2357, 162.3, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2397, 159.5, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2491, 178.2, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2531, 144.95, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2581, 148.15, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 3707, 271.35, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 3721, 213.7, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 3747, 80.5, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 3761, 218.2, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 2055, 297.15, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 3358, 285.45, 'T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2437, 116.5, 'T1 VARENNES', 'T1 VARENNES', 'VARENNES'),
  ('d080a3ef0c5bb760cb22c0ec8d244bbf03b0c9b654e3af5658de7b9d90e9eacb', 2451, 91.95, 'T1 CPVD', 'T1 CPVD', 'CPVD'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1068, 229.65, 'T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 4383, 271.8, 'T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 4418, 254.2, 'T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2049, 260.1, 'T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 2123, 247.45, 'T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 4169, 267.4, 'T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 4197, 257.6, 'T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 2176, 244.3, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1686, 307.15, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1715, 313.7, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1722, 261.15, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2515, 306.9, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2525, 302.4, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2560, 284.45, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2615, 301.25, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2640, 291.5, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2717, 222.55, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3782, 310.1, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3826, 287.55, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3836, 241.55, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3866, 343.5, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3910, 287.95, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3930, 275.8, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3964, 237.3, 'T1 ARO', 'T1 ARO', 'ARO'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1685, 346.55, 'T1 GATINEAU', 'T1 GATINEAU', 'GATINEAU'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1714, 347.25, 'T1 GATINEAU', 'T1 GATINEAU', 'GATINEAU'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2595, 343.05, 'T1 GATINEAU', 'T1 GATINEAU', 'GATINEAU'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3792, 306.55, 'T1 GATINEAU', 'T1 GATINEAU', 'GATINEAU'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3876, 322.55, 'T1 GATINEAU', 'T1 GATINEAU', 'GATINEAU'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1067, 267.75, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1688, 264.7, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1717, 285.3, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1718, 279.55, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1719, 270.45, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1720, 268.1, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2535, 293.9, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2605, 320.2, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2650, 285.15, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2684, 275.0, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 4373, 276.9, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 4408, 270.65, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3802, 302.2, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('ba6ba1f0f5c8bf341ede9da7eadbe8beb0cc392115f9087cde600012da8114a4', 3920, 281.85, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 2017, 276.45, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 2045, 298.15, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 2065, 293.25, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 2123, 224.25, 'T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 2130, 333.6, 'T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('4914a483c3bded4fbce2b5dbc99d3e40274e6ae4e3a555eb49d08f4a03223c57', 1265, 355.15, 'T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1689, 259.75, 'T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('5119cc58e8ff3f5bcca083152a21727c0583fc8784ce00d883c5cbedaf221ef7', 1721, 264.35, 'T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2570, 274.9, 'T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2660, 275.7, 'T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('53ec30f0324f8508658ac13062c367a4ff13a506a84690178a8e987c2fcbea0c', 2709, 230.25, 'T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 5347, 300.9, 'FAT2 8', 'FAT2 8', NULL),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 5391, 209.25, 'FAT2 7', 'FAT2 7', NULL),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 5440, 188.9, 'FAT2 6', 'FAT2 6', NULL),
  ('ba33278d716c74c20040074ac9b482bfe4cc1f980fee519719fdb48843607324', 5920, 143.9, 'FCT2 5', 'FCT2 5', NULL),
  ('22a770f921a0cb50b5513efb60b3f765a35682ba8a9591701065a24bde921522', 2938, 167.6, 'GOpen 5', 'GOpen 5', NULL),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 2087, 276.6, 'T1 ONDC', 'T1 ONDC', 'ONDC'),
  ('e03b81dccd5f26fad44d1ce160e17eab7df82f46ea07234f64bcb3484c5aeaaf', 2115, 283.5, 'T1 ONDC', 'T1 ONDC', 'ONDC'),
  ('415bc62dbf697a7ab5f1cddef140f6963c941d3a6e2acb8a3af1eac300aa59fd', 4063, 241.85, 'T1 KWDC', 'T1 KWDC', 'KWDC'),
  ('4914a483c3bded4fbce2b5dbc99d3e40274e6ae4e3a555eb49d08f4a03223c57', 2545, 272.25, 'T1 CYGNUS', 'T1 CYGNUS', 'CYGNUS'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 1737, 301.25, 'AGAMI(CAN)', 'AGAMI(CAN)', 'AGAMI'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2692, 230.25, 'AGAMI(CAN)', 'AGAMI(CAN)', 'AGAMI'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 1713, 374.8, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2255, 291.65, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2389, 298.05, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2504, 270.75, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2741, 202.9, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2869, 309.85, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3229, 294.0, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3411, 298.4, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3658, 263.8, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3850, 270.1, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 4001, 211.35, 'IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2826, 327.6, 'TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2879, 300.95, 'TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3268, 271.65, 'TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3498, 267.8, 'TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3674, 245.75, 'TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 3877, 257.8, 'TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 4056, 183.0, 'TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2237, 326.75, 'WFLA(USA)', 'WFLA(USA)', 'WFLA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2371, 344.7, 'WFLA(USA)', 'WFLA(USA)', 'WFLA'),
  ('22a66ac2e2e8c23799d5ac5a31de0f32e7871271411982b57cf24e5a5a4bc11e', 2496, 280.15, 'WFLA(USA)', 'WFLA(USA)', 'WFLA'),
  ('2adc92049daccda0a14134b06abec1db1dfac023b85e201d4aa6cf42c8058ba2', 1632, 128.5, '.PCDC', '.PCDC', 'PCDC'),
  ('2adc92049daccda0a14134b06abec1db1dfac023b85e201d4aa6cf42c8058ba2', 1659, 117.4, '.PCDC', '.PCDC', 'PCDC'),
  ('3c08a7d3eccd28cf621231eca0483cef1d6f26cb5bf12ddf92b72d1de940eb32', 1316, 194.8, 'CPVD.', 'CPVD.', 'CPVD'),
  ('3c08a7d3eccd28cf621231eca0483cef1d6f26cb5bf12ddf92b72d1de940eb32', 1352, 193.5, 'CPVD.', 'CPVD.', 'CPVD'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 2242, 162.85, 'ARO.', 'ARO.', 'ARO'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 2314, 150.35, 'ARO.', 'ARO.', 'ARO'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 2353, 139.7, 'ARO.', 'ARO.', 'ARO'),
  ('5ddac6cbd709599625d914001b300615be9e4a05f0ff8efdf8c80b76150f05d8', 1274, 202.5, 'PCDC..', 'PCDC..', 'PCDC'),
  ('5ddac6cbd709599625d914001b300615be9e4a05f0ff8efdf8c80b76150f05d8', 1306, 136.15, 'PCDC..', 'PCDC..', 'PCDC'),
  ('35fe130a48d7ac906e64a31b51c99acb3bf5cd22c29872c05c4f18b27a8071e7', 3397, 186.05, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('762e88bc88e21bed6f06b4d053aa508187906f35274761dce28158c13e63be05', 1933, 88.35, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('762e88bc88e21bed6f06b4d053aa508187906f35274761dce28158c13e63be05', 2079, 68.05, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 133, 297.4, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 135, 271.6, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 159, 183.15, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 263, 199.8, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 286, 218.65, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 513, 266.65, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 568, 227.3, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 569, 215.95, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 600, 266.4, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('7bae967c50c8e69cb942e853eff24539003c197da0da10358be8f75a34c074d3', 601, 253.25, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('8de56ca539cc394d4e2c271e297598aceb54b72bfeecbcc27dac35f8e489cacd', 4471, 389.5, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('8de56ca539cc394d4e2c271e297598aceb54b72bfeecbcc27dac35f8e489cacd', 4512, 362.35, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 647, 311.65, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 651, 261.2, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 658, 228.9, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 694, 338.25, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 695, 322.6, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 703, 256.05, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 2678, 347.9, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 2737, 281.9, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f', 2817, 219.2, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('d6840c4fd2035db366ecaf4e33e4ea741ffe635a0a95a82913ec7ddcd0c0438f', 2791, 167.2, 'L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('3c08a7d3eccd28cf621231eca0483cef1d6f26cb5bf12ddf92b72d1de940eb32', 633, 171.5, 'PCDC.', 'PCDC.', 'PCDC'),
  ('3c08a7d3eccd28cf621231eca0483cef1d6f26cb5bf12ddf92b72d1de940eb32', 1169, 125.45, 'PCDC.', 'PCDC.', 'PCDC'),
  ('3c08a7d3eccd28cf621231eca0483cef1d6f26cb5bf12ddf92b72d1de940eb32', 1202, 125.2, 'PCDC.', 'PCDC.', 'PCDC'),
  ('5ddac6cbd709599625d914001b300615be9e4a05f0ff8efdf8c80b76150f05d8', 1823, 130.0, 'PCDC.', 'PCDC.', 'PCDC'),
  ('5ddac6cbd709599625d914001b300615be9e4a05f0ff8efdf8c80b76150f05d8', 1879, 220.6, 'PCDC.', 'PCDC.', 'PCDC'),
  ('5ddac6cbd709599625d914001b300615be9e4a05f0ff8efdf8c80b76150f05d8', 1955, 136.9, 'PCDC.', 'PCDC.', 'PCDC'),
  ('5ddac6cbd709599625d914001b300615be9e4a05f0ff8efdf8c80b76150f05d8', 2050, 124.7, 'PCDC.', 'PCDC.', 'PCDC'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 694, 183.3, 'PCDC.', 'PCDC.', 'PCDC'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 1559, 102.15, 'PCDC.', 'PCDC.', 'PCDC'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 1598, 135.5, 'PCDC.', 'PCDC.', 'PCDC'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 1637, 108.6, 'PCDC.', 'PCDC.', 'PCDC'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 1665, 178.95, 'PCDC.', 'PCDC.', 'PCDC'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 2248, 146.5, 'PCDC.', 'PCDC.', 'PCDC'),
  ('cc3b6430fed269173caa7312272bad77114d658020d2acadaacf5b0e9d530869', 2320, 120.25, 'PCDC.', 'PCDC.', 'PCDC');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0024', 'entry', en.id, en.club_id,
  -- The club of the same province; a tier mark's own entry may be an unlisted club of this province,
  -- so then the one club that carries the name, as a new reading of the booklet would choose.
  (SELECT a.club_id FROM club_alias a WHERE a.normalized = f.to_key ORDER BY a.province <> c.province LIMIT 1)
FROM fix_club f
JOIN source_file sf ON sf.sha256 = f.file
JOIN meet m ON m.source_file_id = sf.id
JOIN event ev ON ev.meet_id = m.id
JOIN entry en ON en.event_id = ev.id AND en.source_line = f.line
JOIN club c ON c.id = en.club_id
WHERE en.total = f.total AND en.raw_club IS f.raw_club AND c.code = f.from_code COLLATE NOCASE
  AND (f.to_key IS NULL OR EXISTS (SELECT 1 FROM club_alias a
    WHERE a.normalized = f.to_key AND a.club_id <> c.id AND (a.province = c.province
      OR (f.from_code LIKE 'T1 %' AND (SELECT COUNT(*) FROM club_alias b WHERE b.normalized = f.to_key) = 1))));
DROP TABLE fix_club;

-- 2. The other spelling's club code now points at the one club, so a later booklet joins it too.
CREATE TABLE fix_alias (alias TEXT, from_code TEXT, to_key TEXT);
INSERT INTO fix_alias VALUES
  ('T1 FR VALLEY', 'T1 FR VALLEY', 'FR VALLEY'),
  ('T1 BOARDWORKS', 'T1 BOARDWORKS', 'BOARDWORKS'),
  ('T1 WHITE ROCK', 'T1 WHITE ROCK', 'WHITE ROCK'),
  ('T1 PCDC', 'T1 PCDC', 'PCDC'),
  ('T1 TROIS', 'T1 TROIS', 'TROIS'),
  ('T1 CAMO', 'T1 CAMO', 'CAMO'),
  ('T1 VARENNES', 'T1 VARENNES', 'VARENNES'),
  ('T1 CPVD', 'T1 CPVD', 'CPVD'),
  ('T1 NEPEAN OTT', 'T1 NEPEAN OTT', 'NEPEAN OTT'),
  ('T1 ARO', 'T1 ARO', 'ARO'),
  ('T1 GATINEAU', 'T1 GATINEAU', 'GATINEAU'),
  ('T1 ENVOL', 'T1 ENVOL', 'ENVOL'),
  ('T1 AGAMI', 'T1 AGAMI', 'AGAMI'),
  ('T1 ONDC', 'T1 ONDC', 'ONDC'),
  ('T1 KWDC', 'T1 KWDC', 'KWDC'),
  ('T1 CYGNUS', 'T1 CYGNUS', 'CYGNUS'),
  ('AGAMI(CAN)', 'AGAMI(CAN)', 'AGAMI'),
  ('IDIVE(CAN)', 'IDIVE(CAN)', 'IDIVE'),
  ('TDA(CAN)', 'TDA(CAN)', 'TDA'),
  ('WFLA(USA)', 'WFLA(USA)', 'WFLA'),
  ('.PCDC', '.PCDC', 'PCDC'),
  ('CPVD.', 'CPVD.', 'CPVD'),
  ('ARO.', 'ARO.', 'ARO'),
  ('PCDC..', 'PCDC..', 'PCDC'),
  ('L''ENVOL', 'L''ENVOL', 'L`ENVOL'),
  ('PCDC.', 'PCDC.', 'PCDC');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0024', 'alias', json_array(a.normalized, a.province), a.club_id, t.club_id
FROM fix_alias f
JOIN club_alias a ON a.normalized = f.alias
JOIN club c ON c.id = a.club_id AND c.code = f.from_code COLLATE NOCASE
JOIN club_alias t ON t.normalized = f.to_key AND t.province = a.province AND t.club_id <> a.club_id;
DROP TABLE fix_alias;

-- 3. Printed dives that were not read. The entry's dives are replaced only while they are exactly the
--    listed old ones.
CREATE TABLE fix_dive_entry (n INTEGER, file TEXT, line INTEGER, total REAL);
INSERT INTO fix_dive_entry VALUES
  (1, '7ac2e9ead7ff028b306ca4c3166ac335955dbcb4ad718147db4b6a8741a6f033', 847, 184.85),
  (2, '5a049332c09e6d2281612cb754e12666864df6aa28f1afc99f30340ff852da4b', 8390, 296.3),
  (3, '5a049332c09e6d2281612cb754e12666864df6aa28f1afc99f30340ff852da4b', 8630, 202.6),
  (4, 'd089036cd0df0869340a213c8178fb8aeb642a2fecb90d62cac2edf9aeec725f', 3405, 101.2),
  (5, '6899117a298daeadc1b79fb04c058cb6e5c2f39af80e1c94f8ca478ab66fd2a0', 4204, 245.8),
  (6, '22a770f921a0cb50b5513efb60b3f765a35682ba8a9591701065a24bde921522', 2938, 167.6),
  (7, '2f2f4ef149d504985b2d7c44df55384d87f2c45162b39b5443adf42927c90b27', 2184, 180.65),
  (8, 'c5b3f3b904e5a3796452bb5a2f5590f09b7421bbe99b8ee0bb7759b55101af09', 3547, 231.65);
CREATE TABLE fix_dive (n INTEGER, state TEXT, round_no INTEGER, code TEXT, height TEXT, diver_positions TEXT, dd REAL,
  scores TEXT, penalty REAL, points REAL, running_total REAL, rank_after INTEGER, performed INTEGER, check_status TEXT);
INSERT INTO fix_dive VALUES
  (1, 'old', 1, '101B', '3M', NULL, 1.3, '[6,5.5,5.5,5.5,5.5,6,6.5]', NULL, 22.1, 22.1, 6, 1, 'ok'),
  (1, 'old', 2, '401B', '3M', NULL, 1.5, '[6.5,6.5,6,6,6.5,6,6.5]', NULL, 28.5, 50.6, 5, 1, 'ok'),
  (1, 'old', 3, '201B', '3M', NULL, 1.6, '[5,5.5,6,5.5,6,5.5,5]', NULL, 26.4, 77.0, 6, 1, 'ok'),
  (1, 'old', 4, '301C', '3M', NULL, 1.6, '[5.5,6.5,5.5,6,6.5,6,6]', NULL, 28.8, 105.8, 4, 1, 'ok'),
  (1, 'old', 5, '302C', '3M', NULL, 1.6, '[6.5,6,6,5.5,5.5,5.5,6]', NULL, 28.0, 133.8, 4, 1, 'ok'),
  (1, 'old', 6, '103C', '3M', NULL, 1.6, '[5.5,6,5,4.5,5.5,5.5,5.5]', NULL, 26.4, 184.85, 5, 1, 'failed'),
  (1, 'new', 1, '101B', '3M', NULL, 1.3, '[6,5.5,5.5,5.5,5.5,6,6.5]', NULL, 22.1, 22.1, 6, 1, 'ok'),
  (1, 'new', 2, '401B', '3M', NULL, 1.5, '[6.5,6.5,6,6,6.5,6,6.5]', NULL, 28.5, 50.6, 5, 1, 'ok'),
  (1, 'new', 3, '201B', '3M', NULL, 1.6, '[5,5.5,6,5.5,6,5.5,5]', NULL, 26.4, 77, 6, 1, 'ok'),
  (1, 'new', 4, '301C', '3M', NULL, 1.6, '[5.5,6.5,5.5,6,6.5,6,6]', NULL, 28.8, 105.8, 4, 1, 'ok'),
  (1, 'new', 5, '302C', '3M', NULL, 1.6, '[6.5,6,6,5.5,5.5,5.5,6]', NULL, 28, 133.8, 4, 1, 'ok'),
  (1, 'new', 6, '5221', '3M', NULL, 1.7, '[4.5,4,5.5,5,5,5,4.5]', NULL, 24.65, 158.45, 6, 1, 'ok'),
  (1, 'new', 7, '103C', '3M', NULL, 1.6, '[5.5,6,5,4.5,5.5,5.5,5.5]', NULL, 26.4, 184.85, 5, 1, 'ok'),
  (2, 'old', 1, '201B', NULL, NULL, 1.6, '[7,5.5,6.5,6.5,7,7,6.5]', NULL, 32.0, 32.0, NULL, 1, 'ok'),
  (2, 'old', 2, '301B', NULL, NULL, 1.7, '[5,5,5.5,5.5,5,6,5.5]', NULL, 27.2, 59.2, NULL, 1, 'ok'),
  (2, 'old', 3, '401A', NULL, NULL, 1.8, '[6,6,6.5,6.5,7,6.5,6.5]', NULL, 35.1, 94.3, NULL, 1, 'ok'),
  (2, 'old', 4, '103B', NULL, NULL, 1.7, '[6.5,7,7,6.5,7,6.5,7]', NULL, 34.85, 129.15, NULL, 1, 'ok'),
  (2, 'old', 5, '5231D', NULL, NULL, 2.1, '[5.5,6.5,6,6,6.5,6,7]', NULL, 38.85, 168.0, NULL, 1, 'ok'),
  (2, 'old', 6, '403B', NULL, NULL, 2.4, '[7,7,7,6.5,6.5,6.5,6.5]', NULL, 48.0, 216.0, NULL, 1, 'ok'),
  (2, 'new', 1, '201B', NULL, NULL, 1.6, '[7,5.5,6.5,6.5,7,7,6.5]', NULL, 32, 32, NULL, 1, 'ok'),
  (2, 'new', 2, '301B', NULL, NULL, 1.7, '[5,5,5.5,5.5,5,6,5.5]', NULL, 27.2, 59.2, NULL, 1, 'ok'),
  (2, 'new', 3, '401A', NULL, NULL, 1.8, '[6,6,6.5,6.5,7,6.5,6.5]', NULL, 35.1, 94.3, NULL, 1, 'ok'),
  (2, 'new', 4, '103B', NULL, NULL, 1.7, '[6.5,7,7,6.5,7,6.5,7]', NULL, 34.85, 129.15, NULL, 1, 'ok'),
  (2, 'new', 5, '5231D', NULL, NULL, 2.1, '[5.5,6.5,6,6,6.5,6,7]', NULL, 38.85, 168, NULL, 1, 'ok'),
  (2, 'new', 6, '403B', NULL, NULL, 2.4, '[7,7,7,6.5,6.5,6.5,6.5]', NULL, 48, 216, NULL, 1, 'ok'),
  (2, 'new', 7, '105B', NULL, NULL, 2.6, '[5.5,6.5,6.5,6,6,5.5,6.5]', NULL, 48.1, 264.1, NULL, 1, 'ok'),
  (2, 'new', 8, '203B', NULL, NULL, 2.3, '[5.5,4.5,4.5,4.5,5.5,4.5,5]', NULL, 32.2, 296.3, NULL, 1, 'ok'),
  (3, 'old', 1, '401B', NULL, NULL, 1.5, '[5,5.5,5,5,5.5,5,5]', NULL, 22.5, 22.5, NULL, 1, 'ok'),
  (3, 'old', 2, '201B', NULL, NULL, 1.6, '[4,5.5,5,5,5.5,5.5,5]', NULL, 24.8, 47.3, NULL, 1, 'ok'),
  (3, 'old', 3, '301B', NULL, NULL, 1.7, '[4.5,4,4,4,3.5,4,4]', NULL, 20.4, 67.7, NULL, 1, 'ok'),
  (3, 'old', 4, '103B', NULL, NULL, 1.7, '[6,6,6.5,5.5,6,5.5,5.5]', NULL, 29.75, 97.45, NULL, 1, 'ok'),
  (3, 'old', 5, '5231D', NULL, NULL, 2.1, '[4,4,4,3.5,4,3.5,3.5]', NULL, 24.15, 121.6, NULL, 1, 'ok'),
  (3, 'old', 6, '403B', NULL, NULL, 2.4, '[3.5,4.5,4.5,3.5,4,4.5,4]', NULL, 30.0, 151.6, NULL, 1, 'ok'),
  (3, 'new', 1, '401B', NULL, NULL, 1.5, '[5,5.5,5,5,5.5,5,5]', NULL, 22.5, 22.5, NULL, 1, 'ok'),
  (3, 'new', 2, '201B', NULL, NULL, 1.6, '[4,5.5,5,5,5.5,5.5,5]', NULL, 24.8, 47.3, NULL, 1, 'ok'),
  (3, 'new', 3, '301B', NULL, NULL, 1.7, '[4.5,4,4,4,3.5,4,4]', NULL, 20.4, 67.7, NULL, 1, 'ok'),
  (3, 'new', 4, '103B', NULL, NULL, 1.7, '[6,6,6.5,5.5,6,5.5,5.5]', NULL, 29.75, 97.45, NULL, 1, 'ok'),
  (3, 'new', 5, '5231D', NULL, NULL, 2.1, '[4,4,4,3.5,4,3.5,3.5]', NULL, 24.15, 121.6, NULL, 1, 'ok'),
  (3, 'new', 6, '403B', NULL, NULL, 2.4, '[3.5,4.5,4.5,3.5,4,4.5,4]', NULL, 30, 151.6, NULL, 1, 'ok'),
  (3, 'new', 7, '203C', NULL, NULL, 2, '[2.5,1.5,2.5,2.5,2.5,3,3]', NULL, 15, 166.6, NULL, 1, 'ok'),
  (3, 'new', 8, '105C', NULL, NULL, 2.4, '[5,4,5,5,5.5,5,5]', NULL, 36, 202.6, NULL, 1, 'ok'),
  (4, 'old', 1, '101C', NULL, NULL, 1.2, '[5,6,5.5]', NULL, 19.8, 19.8, NULL, 1, 'ok'),
  (4, 'old', 2, '401C', NULL, NULL, 1.4, '[5,5.5,5.5]', NULL, 22.4, 42.2, NULL, 1, 'ok'),
  (4, 'old', 3, '201C', NULL, NULL, 1.5, '[5,5,5]', NULL, 22.5, 64.7, NULL, 1, 'ok'),
  (4, 'old', 4, '102C', NULL, NULL, 1.4, '[4,5.5,4]', NULL, 18.9, 83.6, NULL, 1, 'ok'),
  (4, 'new', 1, '101C', NULL, NULL, 1.2, '[5,6,5.5]', NULL, 19.8, 19.8, NULL, 1, 'ok'),
  (4, 'new', 2, '401C', NULL, NULL, 1.4, '[5,5.5,5.5]', NULL, 22.4, 42.2, NULL, 1, 'ok'),
  (4, 'new', 3, '201C', NULL, NULL, 1.5, '[5,5,5]', NULL, 22.5, 64.7, NULL, 1, 'ok'),
  (4, 'new', 4, '102C', NULL, NULL, 1.4, '[4,5.5,4]', NULL, 18.9, 83.6, NULL, 1, 'ok'),
  (4, 'new', 5, '402', NULL, NULL, 1.6, '[4,4,3]', NULL, 17.6, 101.2, NULL, 1, 'ok'),
  (5, 'old', 1, '401B', NULL, NULL, 1.6, '[6.5,7.5,7.5,8,7]', NULL, 35.2, 35.2, NULL, 1, 'ok'),
  (5, 'old', 2, '101B', NULL, NULL, 1.6, '[7.5,7,7,6.5,6.5]', NULL, 32.8, 68.0, NULL, 1, 'ok'),
  (5, 'old', 3, '201C', NULL, NULL, 1.6, '[7,6.5,6.5,7,7]', NULL, 32.8, 100.8, NULL, 1, 'ok'),
  (5, 'old', 4, '301C', NULL, NULL, 1.6, '[7,6,6.5,6.5,6.5]', NULL, 31.2, 132.0, NULL, 1, 'ok'),
  (5, 'old', 5, '103B', NULL, NULL, 1.6, '[6.5,6.5,6,6,6]', NULL, 29.6, 161.6, NULL, 1, 'ok'),
  (5, 'old', 6, '402C', NULL, NULL, 1.6, '[6,6,6,6,6]', NULL, 28.8, 190.4, NULL, 1, 'ok'),
  (5, 'old', 7, '203C', NULL, NULL, 1.9, '[4.5,4.5,5,4.5,5]', NULL, 26.6, 217.0, NULL, 1, 'ok'),
  (5, 'new', 1, '401B', NULL, NULL, 1.6, '[6.5,7.5,7.5,8,7]', NULL, 35.2, 35.2, NULL, 1, 'ok'),
  (5, 'new', 2, '101B', NULL, NULL, 1.6, '[7.5,7,7,6.5,6.5]', NULL, 32.8, 68, NULL, 1, 'ok'),
  (5, 'new', 3, '201C', NULL, NULL, 1.6, '[7,6.5,6.5,7,7]', NULL, 32.8, 100.8, NULL, 1, 'ok'),
  (5, 'new', 4, '301C', NULL, NULL, 1.6, '[7,6,6.5,6.5,6.5]', NULL, 31.2, 132, NULL, 1, 'ok'),
  (5, 'new', 5, '5221', NULL, NULL, 1.6, '[6,6,6,6.5,6]', NULL, 28.8, 160.8, NULL, 1, 'ok'),
  (5, 'new', 6, '103B', NULL, NULL, 1.6, '[6.5,6.5,6,6,6]', NULL, 29.6, 190.4, NULL, 1, 'ok'),
  (5, 'new', 7, '402C', NULL, NULL, 1.6, '[6,6,6,6,6]', NULL, 28.8, 219.2, NULL, 1, 'ok'),
  (5, 'new', 8, '203C', NULL, NULL, 1.9, '[4.5,4.5,5,4.5,5]', NULL, 26.6, 245.8, NULL, 1, 'ok'),
  (6, 'old', 1, '201A', NULL, NULL, 1.7, '[8,8,7,0,10]', NULL, 39.1, 39.1, 1, 1, 'ok'),
  (6, 'old', 2, '402A', NULL, NULL, 2.0, '[9,8.5,8,0,10]', NULL, 51.0, 90.1, 2, 1, 'ok'),
  (6, 'old', 3, '303B', NULL, NULL, 2.4, '[2.5,2.5,4,0,10]', NULL, 21.6, 111.7, 2, 1, 'ok'),
  (6, 'old', 4, '105B', NULL, NULL, 2.6, '[6.5,7.5,7.5,0,10]', NULL, 55.9, 167.6, 2, 1, 'ok'),
  (6, 'new', 1, '201A', NULL, NULL, 1.7, '[8,8,7,0,10]', NULL, 39.1, 39.1, 1, 1, 'ok'),
  (6, 'new', 2, '402A', NULL, NULL, 2, '[9,8.5,8,0,10]', NULL, 51, 90.1, 2, 1, 'ok'),
  (6, 'new', 3, '303B', NULL, NULL, 2.4, '[2.5,2.5,4,0,10]', NULL, 21.6, 111.7, 2, 1, 'ok'),
  (6, 'new', 4, '105B', NULL, NULL, 2.6, '[6.5,7.5,7.5,0,10]', NULL, 55.9, 167.6, 2, 1, 'ok'),
  (6, 'new', 5, '31B', NULL, NULL, 0, '[10,10,10,0,10]', NULL, 0, 167.6, 2, 1, 'skipped'),
  (7, 'old', 1, '103B', NULL, NULL, 1.7, '[8,8.5,8.5,8,8]', NULL, 41.65, 41.65, NULL, 1, 'ok'),
  (7, 'old', 2, '201B', NULL, NULL, 1.6, '[6,7,7,6,7.5]', NULL, 32.0, 73.65, NULL, 1, 'ok'),
  (7, 'old', 3, '105C', NULL, NULL, 2.4, '[7.5,7.5,8,7.5,7.5]', NULL, 54.0, 127.65, NULL, 1, 'ok'),
  (7, 'old', 4, '203C', NULL, NULL, 2.0, '[9,8.5,9,9.5,8.5]', NULL, 53.0, 180.65, NULL, 1, 'ok'),
  (7, 'new', 1, '103B', NULL, NULL, 1.7, '[8,8.5,8.5,8,8]', NULL, 41.65, 41.65, NULL, 1, 'ok'),
  (7, 'new', 2, '201B', NULL, NULL, 1.6, '[6,7,7,6,7.5]', NULL, 32, 73.65, NULL, 1, 'ok'),
  (7, 'new', 3, '5132A', NULL, NULL, 0, '[8,8,8,9,8]', NULL, 0, 73.65, NULL, 1, 'skipped'),
  (7, 'new', 4, '105C', NULL, NULL, 2.4, '[7.5,7.5,8,7.5,7.5]', NULL, 54, 127.65, NULL, 1, 'ok'),
  (7, 'new', 5, '203C', NULL, NULL, 2, '[9,8.5,9,9.5,8.5]', NULL, 53, 180.65, NULL, 1, 'ok'),
  (8, 'old', 1, '103B', '10M', NULL, 1.6, '[7,7.5,8,7.5,7]', NULL, 35.2, 35.2, NULL, 1, 'ok'),
  (8, 'old', 2, '403B', '10M', NULL, 2.0, '[6,6,5.5,5,5.5]', NULL, 34.0, 69.2, NULL, 1, 'ok'),
  (8, 'old', 3, '301B', '10M', NULL, 1.9, '[6.5,5.5,7.5,6.5,6.5]', NULL, 37.05, 106.25, NULL, 1, 'ok'),
  (8, 'old', 4, '5231D', '10M', NULL, 2.0, '[6.5,7,7.5,6.5,6.5]', NULL, 40.0, 146.25, NULL, 1, 'ok'),
  (8, 'old', 5, '405B', '10M', NULL, 2.8, '[5.5,5.5,5.5,5.5,6.5]', NULL, 46.2, 192.45, NULL, 1, 'ok'),
  (8, 'old', 6, '205C', '7.5M', NULL, 2.8, '[5,5.5,4.5,4.5,4.5]', NULL, 39.2, 231.65, NULL, 1, 'ok'),
  (8, 'new', 1, '103B', '10M', NULL, 1.6, '[7,7.5,8,7.5,7]', NULL, 35.2, 35.2, NULL, 1, 'ok'),
  (8, 'new', 2, '403B', '10M', NULL, 2, '[6,6,5.5,5,5.5]', NULL, 34, 69.2, NULL, 1, 'ok'),
  (8, 'new', 3, '301B', '10M', NULL, 1.9, '[6.5,5.5,7.5,6.5,6.5]', NULL, 37.05, 106.25, NULL, 1, 'ok'),
  (8, 'new', 4, '5231D', '10M', NULL, 2, '[6.5,7,7.5,6.5,6.5]', NULL, 40, 146.25, NULL, 1, 'ok'),
  (8, 'new', 5, '405B', '10M', NULL, 2.8, '[5.5,5.5,5.5,5.5,6.5]', NULL, 46.2, 192.45, NULL, 1, 'ok'),
  (8, 'new', 6, '205C', '7.5M', NULL, 2.8, '[5,5.5,4.5,4.5,4.5]', NULL, 39.2, 231.65, NULL, 1, 'ok'),
  (8, 'new', 7, '5251D', '10M', NULL, 0, '[5.5,5.5,7,6.5,6]', NULL, 0, 231.65, NULL, 1, 'skipped');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0024', 'dives', en.id,
  (SELECT json_group_array(json_array(round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)) FROM (SELECT * FROM dive WHERE entry_id = en.id ORDER BY round_no)),
  (SELECT json_group_array(json_array(round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)) FROM (SELECT * FROM fix_dive WHERE n = f.n AND state = 'new' ORDER BY round_no))
FROM fix_dive_entry f
JOIN source_file sf ON sf.sha256 = f.file
JOIN meet m ON m.source_file_id = sf.id
JOIN event ev ON ev.meet_id = m.id
JOIN entry en ON en.event_id = ev.id AND en.source_line = f.line
WHERE en.total = f.total
  AND (SELECT COUNT(*) FROM dive WHERE entry_id = en.id) = (SELECT COUNT(*) FROM fix_dive WHERE n = f.n AND state = 'old')
  AND (SELECT COUNT(*) FROM dive d JOIN fix_dive o ON o.n = f.n AND o.state = 'old' AND o.round_no IS d.round_no AND o.code IS d.code AND o.height IS d.height AND o.diver_positions IS d.diver_positions AND o.dd IS d.dd AND o.scores IS d.scores AND o.penalty IS d.penalty AND o.points IS d.points AND o.running_total IS d.running_total AND o.rank_after IS d.rank_after AND o.performed IS d.performed AND o.check_status IS d.check_status
       WHERE d.entry_id = en.id) = (SELECT COUNT(*) FROM fix_dive WHERE n = f.n AND state = 'old');
DROP TABLE fix_dive_entry;
DROP TABLE fix_dive;

-- 4. A meet published twice: the second copy is unpublished while the first is published and holds
--    every one of its results (same diver, same total). All three start before 2026-08-15, so the
--    nightly never publishes them again (worker/auto-publish.ts).
CREATE TABLE fix_hide (file TEXT, keep TEXT);
INSERT INTO fix_hide VALUES
  ('dc6abaac1583b1ef96f05d3cf0a20273a8f5ef6651c5823ef0d2eab09491caee', '1acd74a72d49ff2a9dbf439d27a0ac72836348118fab42654e80322f49b62dea'),
  ('f177c6ac59a9cd0a7068107bb1da8d54830db5aeeb8855ee383f5aa7b219d02a', 'af2b77d17905e297209d2f3bc5a4ce6430a4c3155af4686206a6f3b576a09d72'),
  ('b2f3b49cbec10581a3c956d7b05a8222e4b56e9a419bbfa7c091f4c28b490490', '7cdb466fc1c1850bc32db5243149e3cf7017988b24405bcf00a318f4bbeeaf47');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0024', 'hide', m.id, 1, 0
FROM fix_hide f
JOIN source_file sf ON sf.sha256 = f.file
JOIN meet m ON m.source_file_id = sf.id AND m.published = 1
JOIN source_file ksf ON ksf.sha256 = f.keep
JOIN meet k ON k.source_file_id = ksf.id AND k.published = 1 AND k.id <> m.id
WHERE NOT EXISTS (
  SELECT 1 FROM event hv
  JOIN entry h ON h.event_id = hv.id
  JOIN entry_diver hd ON hd.entry_id = h.id
  WHERE hv.meet_id = m.id AND NOT EXISTS (
    SELECT 1 FROM entry_diver kd
    JOIN entry ke ON ke.id = kd.entry_id
    JOIN event kv ON kv.id = ke.event_id
    WHERE kd.diver_id = hd.diver_id AND kv.meet_id = k.id AND ke.total = h.total));
DROP TABLE fix_hide;

-- 5. Two meets stored with day and month swapped. `edited` keeps a later reading from undoing it.
CREATE TABLE fix_date (file TEXT, old_start TEXT, old_end TEXT, new_start TEXT, new_end TEXT);
INSERT INTO fix_date VALUES
  ('62421f0de578ded0956bbb2951bc7e79bcc4c36e5e05835afb45bc29a661b9e1', '2012-14-12', '2012-16-12', '2012-12-14', '2012-12-16'),
  ('70487afa1195d40aaef6a628bf4e89bd086a428f440892f9427239ced0560ae0', '2010-17-12', '2010-19-12', '2010-12-17', '2010-12-19');
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0024', 'dates', m.id, json_array(m.start_date, m.end_date, m.edited), json_array(f.new_start, f.new_end, 1)
FROM fix_date f
JOIN source_file sf ON sf.sha256 = f.file
JOIN meet m ON m.source_file_id = sf.id
WHERE m.start_date = f.old_start AND m.end_date = f.old_end AND m.edited = 0;
DROP TABLE fix_date;

-- Apply what was selected above.
UPDATE entry SET club_id = (SELECT new FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND id = entry.id)
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0024' AND kind = 'entry')
  AND club_id IS (SELECT old FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND id = entry.id);
UPDATE club_alias SET club_id = (SELECT new FROM data_fix_log
  WHERE fix = '0024' AND kind = 'alias' AND id = json_array(club_alias.normalized, club_alias.province))
WHERE EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0024' AND kind = 'alias'
  AND id = json_array(club_alias.normalized, club_alias.province) AND old = club_alias.club_id);
DELETE FROM dive WHERE entry_id IN (SELECT id FROM data_fix_log WHERE fix = '0024' AND kind = 'dives');
INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
SELECT l.id, json_extract(v.value, '$[0]'), json_extract(v.value, '$[1]'), json_extract(v.value, '$[2]'), json_extract(v.value, '$[3]'), json_extract(v.value, '$[4]'), json_extract(v.value, '$[5]'), json_extract(v.value, '$[6]'), json_extract(v.value, '$[7]'), json_extract(v.value, '$[8]'), json_extract(v.value, '$[9]'), json_extract(v.value, '$[10]'), json_extract(v.value, '$[11]')
FROM data_fix_log l, json_each(l.new) v WHERE l.fix = '0024' AND l.kind = 'dives';
UPDATE meet SET published = 0
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0024' AND kind = 'hide') AND published = 1;
UPDATE meet SET (start_date, end_date, edited) = (SELECT json_extract(new, '$[0]'), json_extract(new, '$[1]'), json_extract(new, '$[2]')
  FROM data_fix_log WHERE fix = '0024' AND kind = 'dates' AND id = meet.id)
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0024' AND kind = 'dates');

-- The site's stored copies are rebuilt only when something changed.
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0024');
INSERT INTO results_change (version, touched)
SELECT results_version, json_object(
  'meets', (SELECT json_group_array(meet) FROM (
    SELECT ev.meet_id AS meet FROM data_fix_log l JOIN entry en ON en.id = l.id JOIN event ev ON ev.id = en.event_id
      WHERE l.fix = '0024' AND l.kind IN ('entry', 'dives')
    UNION SELECT id FROM data_fix_log WHERE fix = '0024' AND kind IN ('hide', 'dates'))),
  'clubs', (SELECT json_group_array(club) FROM (
    SELECT old AS club FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND old IS NOT NULL
    UNION SELECT new FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND new IS NOT NULL)))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0024');
