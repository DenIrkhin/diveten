-- Mail to the test address (worker/test-mail.ts): the newest few messages, kept for one hour.
-- received_at is Unix milliseconds.
CREATE TABLE test_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  text TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
