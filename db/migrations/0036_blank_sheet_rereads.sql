-- Five stored booklets print blank score sheets after a results page, and the sheets were stored as
-- the results, every total 0.00. The reader now keeps the printed rows. Only these files are read
-- again: version 0.0.0 makes the next re-read pass take them and replace their meet's results.
-- The list holds every file of the saved booklet collection whose reading changed; a file that is
-- not stored is not touched, and on an empty database this changes nothing.
UPDATE source_file SET parser_version = '0.0.0'
WHERE sha256 IN (
  'ff288523b6403a4e89d2ce8e1bba818068ee98f71ad5542ea398eb4ac4d81dee',
  '70b014788c254fcc80d3f79c60cb5f2e8e7ecfb3e3f6eeef1687e716c07d08a3',
  'eed76572b45d0eb7fe7556afd411a634ef1c091bac1adf9db9987de90e530084',
  'c4d3ead776ee0c07393bbc0ce9d6b93381ae01f1e7a49bf8ff39000b90d0d89f',
  '6a69c0dcca319e5c5a882a095ef4c5f6577ed9064311e0bbc3d61f935842339e'
);
