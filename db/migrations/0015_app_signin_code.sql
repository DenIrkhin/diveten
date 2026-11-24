-- One-time codes for the iOS app's sign-in (worker/api/app-signin.ts). The row id is the SHA-256 of
-- the code; the verified Access token is stored only as AES-256-GCM ciphertext under a key derived
-- from the code itself. expires_at is Unix milliseconds.
CREATE TABLE app_signin_code (
  id TEXT PRIMARY KEY,
  code_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL
);
CREATE INDEX idx_app_signin_code_expires ON app_signin_code(expires_at);
