-- 0019_hide_request.sql
-- DiveTen: a signed-in person can ask from the app to hide a diver's profile.
--
-- hide_request keeps one row per person (requester, the Access email in lower case) and diver, so
-- asking again adds nothing. A row hides nothing: it waits on /admin/divers until a person closes
-- it (closed_at). remove_sign_in is 1 when the requester also asks to have their own Access
-- sign-in removed, which the same person does by hand. diver_id has no foreign key: a later diver
-- merge deletes the row it names, and /admin then follows diver_merge to the kept diver.
--
-- One CREATE TABLE: no existing row is written, and a Worker still running the previous code
-- ignores the table. A code revert needs no down migration.

CREATE TABLE hide_request (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester TEXT NOT NULL,
  diver_id TEXT NOT NULL,
  remove_sign_in INTEGER NOT NULL DEFAULT 0 CHECK (remove_sign_in IN (0, 1)),
  created_at TEXT NOT NULL,
  closed_at TEXT,
  UNIQUE (requester, diver_id)
);
