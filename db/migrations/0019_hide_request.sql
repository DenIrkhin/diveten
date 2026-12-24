-- 0019_hide_request.sql
-- DiveTen: a signed-in person can ask from the app to hide a diver's profile, or to have their
-- own sign-in deleted.
--
-- hide_request keeps one row per person (requester, the Access email in lower case) and diver, so
-- asking again adds nothing. A row hides nothing: it waits on /admin/divers until a person closes
-- it (closed_at). diver_id has no foreign key: a later diver merge deletes the row it names, and
-- /admin then follows diver_merge to the kept diver.
--
-- sign_in_removal keeps one row per person who asks to have their Access sign-in deleted. A person
-- does it by hand, and marking it done on /admin/divers deletes the row and that person's closed
-- hide requests, so no answered request keeps the email.
--
-- Two new tables: no existing row is written, and a Worker still running the previous code ignores
-- them. A code revert needs no down migration.

CREATE TABLE hide_request (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester TEXT NOT NULL,
  diver_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  UNIQUE (requester, diver_id)
);

CREATE TABLE sign_in_removal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
