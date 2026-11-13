# DiveTen — one-time setup

Account steps that code cannot do. They use the personal Cloudflare account, the one `721probe`
uses. Do them once, in this order, before the first deploy. Only the D1 id goes in git, in
`wrangler.jsonc`; it is not a secret.

The steps use the dashboard, so the wrangler login on this machine stays as it is.

## 1. D1 database

Dashboard → Storage & Databases → D1 SQLite Database → Create → name `diveten`. Copy its Database ID
into `wrangler.jsonc`, under `d1_databases`, as `database_id`.

## 2. R2 bucket

Dashboard → R2 Object Storage. If R2 is off for the account, activate it first: the checkout costs
$0 a month and bills only usage above the free allowance to the payment method on file. Then Create
bucket → name `diveten-raw`, location Automatic, storage class Standard. The bucket stays private:
no public `r2.dev` URL and no custom domain on it.

## 3. API token for CI

Dashboard → My Profile → API Tokens → Create Token → Start from scratch → Start with an Account
policy:

- Name: `GHA 725 diveten deploy`.
- Account: the personal account only (not "All accounts").
- Permissions: Workers Scripts · Edit; D1 · Edit; Workers R2 Storage · Edit.
- Expiration: none.

Keep it separate from `CF_API_TOKEN`, which deploys the Pages projects.

## 4. GitHub secret

```bash
gh secret set DIVETEN_CF_API_TOKEN -R DenIrkhin/diveten
gh secret set CF_ACCOUNT_ID -R DenIrkhin/diveten
```

`CF_ACCOUNT_ID` is the personal Cloudflare account ID (the same value `005ultra` holds). From then
on, every push to `main` runs `.github/workflows/deploy.yml`. The Worker serves the custom domain
`diveten.i-den.click`.
Alternate URLs `workers_dev` and `preview_urls` are disabled to avoid admin authentication bypasses.

Check: `curl -s https://diveten.i-den.click/api/health` prints `"ok":true`.

## 5. Custom domain

A Worker custom domain needs the hostname's zone on Cloudflare. `i-den.click` already uses
Cloudflare name servers (`dig +short NS i-den.click` prints two `*.ns.cloudflare.com` names), so
there is no Route 53 step.

1. Dashboard → Workers & Pages → `diveten` → Domains tab → Add Domain → pick the zone
   `i-den.click` → Subdomain `diveten`, Enable for Production → Add domain. Cloudflare creates the
   DNS record and the certificate.
2. Wait until the dashboard shows the domain as active. For a few minutes the first requests can
   fail with a certificate error while the certificate is issued.

Check: `curl -s https://diveten.i-den.click/api/health` prints `"ok":true`.

## 6. Ingest authentication token

Ingestion endpoints (`/api/ingest`, `/api/ingest/raw/<sha256>`, `/api/ingest/state`,
`/api/ingest/candidates`) require `Authorization: Bearer <INGEST_TOKEN>`. The token lives in two places
only: the Formik macOS Keychain (read by the nightly runner) and the Worker secret. The owner generates a
single strong random token and stores the exact same value in both (owner rotation after deploy is
**pending**; agents never execute token generation, inspect values, or modify secrets). Rotate in this
order, outside the nightly window (05:00 to 08:00 local): a nightly run between steps 2 and 3 fails
authentication, and the next hourly retry or `/schedule run diveten-nightly` recovers.

1. **Generate the token once privately**:
   In a private, unrecorded terminal window, generate a single 32-byte secret:

   ```bash
   openssl rand -hex 32
   ```

2. **Store in Formik macOS Keychain**:
   Run the update-capable Keychain command and paste the generated token at the interactive password prompt (never pass secrets via argv, pipeline, or environment):

   ```bash
   security add-generic-password -U -a "$USER" -s diveten-ingest-token -w
   ```

3. **Reuse the exact same value for the Worker secret**: Cloudflare Worker dashboard secret
   `INGEST_TOKEN` (Zero Trust / Workers & Pages → `diveten` → Settings → Variables and Secrets →
   `INGEST_TOKEN`; never run `wrangler deploy` locally).

Check: `/schedule run diveten-nightly` in the pinned chat reports `ok` or `update`, not an ingest `401`.

## 7. Cloudflare Access for the whole site

The whole prototype site sits behind Cloudflare Access, while `/api/health` and `/api/ingest*` remain reachable to Formik nightly ingestion via a dedicated Bypass application. The Worker verifies the Access JWT (`Cf-Access-Jwt-Assertion`, RS256) on every page and asset, and restricts `/admin*` to `OWNER_EMAIL` (returning `403` to other signed-in viewers).

1. **Add the bypass application first** (Zero Trust → Access controls → Applications → Add an application → Self-hosted):
   - Application name: `DiveTen API bypass`
   - Destinations: `diveten.i-den.click` path `api/health`, and `diveten.i-den.click` path `api/ingest*`
   - Policy: Action `Bypass`, include `Everyone`.
2. **Widen the main application** (do not delete and recreate it, so its Audience tag stays unchanged):
   - Rename `DiveTen Admin` to `DiveTen`.
   - Clear the `admin*` destination path so it covers the whole hostname `diveten.i-den.click`.
   - Keep its `Allow` policy restricted to the owner's email until the Worker deploy with `OWNER_EMAIL` is live, then add viewer emails to the `DiveTen` Allow policy.
3. **Configure GitHub variables and owner secret**:
   - `DIVETEN_ACCESS_ISSUER`: `https://<team>.cloudflareaccess.com` (no trailing slash)
   - `DIVETEN_ACCESS_AUD`: the Application Audience (AUD) tag from the `DiveTen` application
   - `DIVETEN_OWNER_EMAIL`: repository secret holding the owner's Access login email

   ```bash
   gh variable set DIVETEN_ACCESS_ISSUER --body "https://<team>.cloudflareaccess.com" -R DenIrkhin/diveten
   gh variable set DIVETEN_ACCESS_AUD --body "<audience-tag>" -R DenIrkhin/diveten
   gh secret set DIVETEN_OWNER_EMAIL -R DenIrkhin/diveten
   ```

Check (logged out): `/`, `/meets`, and `/admin` each return `302` to Cloudflare Access login with `kid=<DIVETEN_ACCESS_AUD>`, `/api/health` returns `200` JSON, and `GET /api/ingest/state` without a token returns `401` JSON from the Worker.

## 8. Healthchecks.io monitoring

The Formik nightly runner pings Healthchecks.io (`/start`, base URL on success, `/fail` on failure).
Missing monitoring configuration or failed notification pings fail the run.

1. Configure check `diveten-ingest` on Healthchecks.io (**pending owner update** for the Formik schedule):
   - Schedule: daily at **05:00 local time** in Formik's named timezone (never set an hourly period)
   - Grace time: **3 hours** (10,800 seconds)
   - Connected channel: Owner Telegram notifications
2. Store the check's ping URL privately in Formik macOS Keychain item `diveten-hc-ingest-url`
   (**pending owner setup**):

   ```bash
   security add-generic-password -U -a "$USER" -s diveten-hc-ingest-url -w
   ```

## 9. Migration and deployment order

Migrations live in `db/migrations/*.sql` and are applied before running code:

- **Local development / CI**:
  `bunx wrangler d1 migrations apply diveten --local`
  Applies migrations to local D1 SQLite before `bun test` runs.
  The Ubuntu continuous-integration job installs `poppler-utils` before `bun test`, so booklet-import regression tests use the real `pdftotext` extractor.
- **Production deploy**:
  `deploy.yml` applies remote migrations (`--remote`) before running
  `wrangler deploy`. If a migration fails, deployment halts. Deployments do not cancel in-progress runs.
- **Order**: `0001_booklet_store`, `0002_meet_published`, `0003_results_fingerprint`, then
  `0004_visitor_team_handstand`. `0003` adds `meet.results_fingerprint` (NULL until a real parse
  supplies it) and the `meet_source` table, and links every existing meet to its file. `0004` rebuilds
  `event`, `entry`, `entry_diver` and `dive` to allow the `handstand` event kind, the `visitor` entry
  status and team members past position 1, and adds `dive.diver_positions` (NULL for existing rows).
  Neither reparses or deletes any data. Applying the migrations twice leaves the second run with
  nothing to apply.

## 10. Ingest semantics and limits

- **Immutable sources**: A PDF's lowercase SHA-256 is its unique identifier and `source_file.id`.
  An ordinary ingest of an existing hash returns `{ "status": "skipped" }` with no database
  modifications. A modified PDF or reprint with a new hash is a separate source, unless its parsed
  results equal those of a stored meet (same `results_fingerprint`): then it is recorded as another
  file of that meet in `meet_source` and no results are written. A stored file is re-parsed only by a
  re-read pass (below).
- **Provenance & divergent entries**: Original raw PDFs are uploaded via authenticated
  `PUT /api/ingest/raw/<sha256>` (25 MiB cap, SHA-256 verified against the path, idempotent `stored`
  or `exists` without overwriting) into private bucket `diveten-raw/iss_booklet/<sha256>.pdf` before
  calling `POST /api/ingest`. `bun run ingest` requires only `INGEST_TOKEN` and `INGEST_API_URL`,
  never Cloudflare tokens. Different printed results for the same diver in an event both survive
  with their respective line numbers and scores.
- **Batch limits**: Maximum JSON envelope size is 8 MiB and prepared statements are capped at 40
  statements per batch; raw PDF uploads on `/api/ingest/raw/<sha256>` are capped at 25 MiB. Large
  tables use compact JSON parameterization with `json_each` chunks under 256 KiB. Requests return
  413 Payload Too Large when a cap is exceeded (enforced with or without Content-Length), when a
  prepared batch exceeds 40 statements, or when an indivisible row exceeds the 256 KiB JSON
  parameter bound.
- **Acquisition modes**: The API endpoint (`--api-url`, or `INGEST_API_URL`) is the separately configured DiveTen origin (`https://diveten.i-den.click` in production). Production API requests require HTTPS, while local mode (`--local`) requires HTTP loopback (`127.0.0.1` or `localhost`). All API requests reject redirects (`redirect: "error"`); any redirect fails immediately to prevent cross-origin data exposure or protocol downgrades. Outbound HTTP calls use a shared 30-second attempt timeout and retry up to three attempts (5 s then 15 s) only for network errors, timeouts, 429, and 5xx; non-429 4xx, syntax errors, and non-retriable policy errors fail immediately on the first attempt, and URL cleanup does not turn permanent HTTP or parse/policy failures into retries. Failed booklets are isolated in the summary `failed` count so later valid booklets still ingest. Publisher acquisition is governed separately: production source pages, discovered PDFs, and source redirects are restricted to approved publisher hosts (`plongeon.qc.ca`, `diving.ca`) and must use HTTPS. One exception: a booklet download may follow a redirect from an approved host to Squarespace's file host `static1.squarespace.com`, because every Plongeon Québec booklet link (`/s/<file>.pdf`) answers with a redirect there. That host is never accepted as a source page, a discovered PDF link or a first request, and a source page may not redirect to it. Source redirects remain bounded (up to 5 redirects) and allowlisted. Relative PDF links in source pages are resolved against the final fetched page URL after following redirects. Discovered HTTP PDF links on approved hosts are upgraded to HTTPS and stripped of fragments before deduplication. In local mode, at least one `--source-page` is required, and all source page and PDF link targets must be HTTP loopback (`127.0.0.1` or `localhost`).
- **Parser diagnostics**: Discrepancies or unrecognized lines are preserved in `source_file.problems`. Newly parsed booklets with problems output an anonymized diagnostic record to stderr (`{sha256, problems, lines}`) without diver names or reasons. A known hash is not reparsed unless a re-read pass asks for it (below).
- **Local command** (after running `bunx wrangler d1 migrations apply diveten --local --persist-to <dir>` and starting `wrangler dev --persist-to <dir>`):

  ```bash
  INGEST_TOKEN=m2-local-token bun run ingest --local --api-url http://127.0.0.1:8787 --source-page http://127.0.0.1:8791/season
  ```

- **Default source and per-run cap**: `DEFAULT_SOURCE_PAGES` defaults to `https://www.plongeon.qc.ca/saison-2025-2026` until R2–R4 add diving.ca pages back. `runIngest` caps new booklets at `MAX_NEW_BOOKLETS_PER_RUN = 5` per run to stay inside Workers Free's 100,000 D1 row writes per day. An attempted new parsed-booklet POST reserves a slot even if its final result is uncertain, because the transaction may have committed on the server before an acknowledgement was lost in transit; a validated idempotent acknowledgement (`ingested` or `skipped`) counts as confirmed ingestion. Under this safety tradeoff, an unconfirmed or exhausted POST error can leave fewer than five confirmed booklets in the run while still consuming budget. Once the budget of five attempted new booklets is reached, additional unseen PDFs are counted as `deferred` before PDF text extraction or raw upload and wait for the next night.

- **Re-reading stored booklets (nightly second pass)**: when `BOOKLET_PARSER_VERSION` (`src/ingest/booklet.ts`,
  now `1.2.0`) rises, stored files keep their older `parser_version` until they are re-read. The nightly
  runner re-reads them on its own (§11); by hand, the same pass is
  `INGEST_TOKEN=<token> bun run ingest --reread --api-url https://diveten.i-den.click`. It reads each
  outdated file from `GET /api/ingest/raw/<sha256>`, checks its SHA-256, parses it and POSTs it with
  `reread: true`. It never opens a source page, never downloads from a source site and never uploads a
  stored file again. The server replaces a meet's result rows only when the stored version is older; an
  equal or newer version is a skip that writes nothing. Divers, aliases, clubs, hidden flags, merge
  decisions and publication are kept. A file whose results now equal another meet's merges into the older
  meet (the one fetched first), and the former URL redirects to it.
  `--reread` attempts **one** booklet per run. `--max-booklets N` (only valid with `--reread`, a
  positive integer) sets the number of attempts: one per outdated file in hash order, and an attempt counts
  even when it fails. Re-reading is complete when a pass shows `deferred 0` and `failed 0`. A booklet cap
  is not a daily-quota meter. In the local rehearsal one booklet wrote up to about 12,600 rows (12,603 for
  the largest stored booklet) and all 26 stored booklets about 195,000 (the 1.2.0 re-read of the 2026
  Junior Development Nationals wrote 9,422 locally). On Workers Free (100,000 rows per UTC day) the
  nightly pass uses `--max-booklets 7` (7 × 12,603 = 88,221 rows in the worst case) once per UTC day, so
  the 26 stored booklets take at least 4 nights. A hand run spends the same daily quota and the runner
  does not know about it. A manual `/schedule run` later the same UTC day, after the nightly already
  re-read, can still store up to 5 new booklets and pass the free daily write limit. If that happens, D1
  refuses writes until 00:00 UTC, the run reports failed, nothing half-written is kept (each booklet is
  one batch), and the next night retries. Each booklet's stdout line carries `operation`, `rowsWritten` (D1 `meta.rows_written`) and
  `elapsedSeconds`; a `candidates` line reports the reconciliation writes. If a POST for a file that was
  outdated comes back `skipped`, its `rowsWritten` is `null`: that answer cannot prove an earlier
  request (whose acknowledgement was lost) wrote nothing, so never read it as zero. The final summary keeps
  the six counters of the nightly. Candidate reconciliation also runs after an uncertain booklet POST (a
  lost or `skipped` answer may hide a committed write), and a re-read that attempted no booklet POST, or
  an invocation where every file is already current, sends no candidate request.
- **Local rehearsal of the upgrade**:
  `bun scripts/rehearse-r2.ts --manifest <corpus.json> --output <dir> --runs 3`. The manifest lists the 26
  stored booklets (`sha256`, `url`, `parser_version`, `pdfPath`) and sits beside the matching PDFs and the
  production source inventory; all of it stays outside git, and the script refuses any other set. The
  script has no production mode: every server binds to 127.0.0.1, tokens are generated per run, and the
  child tools get an empty `HOME` and an allowlisted environment. Each run stores the corpus with the Base
  (`03af717`) Worker and CLI (parser 1.0.0) into an empty local D1/R2, makes sample admin decisions, then
  upgrades that same state in place (migration 0003, the branch Worker, `--reread` one booklet at a time),
  checks the invariants, and finishes with a second `--reread` that must change nothing. Inside each run
  the checks compare raw records: the original divers (id, name, hidden flag), aliases, clubs, club
  aliases, merge candidates and the immutable `source_file` columns must all still be there with their
  exact values, and the sample meets keep their raw id, slug, city and level; the discarded sample diver
  must not come back, and every diver's sex (including divers without F/M results) must match its
  evidence. Between runs only normalized values are compared, because generated ids and local ports
  differ; that comparison includes the complete stored `source_file` metadata (kind, status, raw key,
  hash, version) and the full stored parser diagnostics, not only their count. It writes
  `run-<n>/report.json` and `report.md` (counts, hashes, assertions, timings; no names or PDF text) and an
  `aggregate.md` that says PASS only when every assertion held and the three normalized reports have the
  same digest. Only run-specific values are left out of that comparison: times, run-created timestamps,
  ports and the hashes of raw records. Each run stops both Workers and reads their complete private logs
  before it is accepted: any Worker error record, even one the CLI recovered from by retrying, fails the
  run, and so does a child process that cannot be stopped or private work that cannot be removed (the
  command then exits nonzero and writes no PASS). Row-write figures
  are what the local D1 reported; they are not a production quota guarantee.

## 11. Formik nightly runner

Nightly ingestion runs on Formik via `scripts/nightly.ts` from a pinned `omp` chat command schedule (no `launchd` job). It is the only ingest job: there is no GitHub Actions ingest workflow.

1. **Dedicated clone and provisioned chat schedule (already provisioned)**:
   - Clone path: `/Users/Shared/01dev/724diveten-nightly` (kept clean; any dirty `git status --porcelain` refuses the run before `git fetch origin` and `git checkout --detach origin/main`).
   - Pinned chat: `diveten-nightly`, kept open in `cmux` (chat schedules run only while the chat is open in an `omp` TUI, plus once on open if missed).
   - Config file: `~/.config/diveten-nightly/config.json`, containing `{"sessionId":"<pinned-chat-session-id>"}` (already provisioned for the pinned chat; state and lock live beside it as `state.json` and `run.lock`, and logs live in `~/Library/Logs/diveten-nightly/<UTC-timestamp>-<run-id>.log`).
   - Command schedule: id `diveten-nightly`, `everyMinutes: 60`, command `bun scripts/nightly.ts --schedule`, cwd `/Users/Shared/01dev/724diveten-nightly`.
2. **Pending post-deploy owner steps**:
   - Pin poppler (`brew pin poppler`) matching `.poppler-version` (`26.10`). A major.minor mismatch fails before ingest and reports observed vs required versions; never update `.poppler-version` without re-running parser reference checks.
   - Rotate `INGEST_TOKEN` across Keychain item `diveten-ingest-token` and the Cloudflare Worker secret following the single-generation procedure and order in §6 (both receive the exact same value), and store `diveten-hc-ingest-url` in Keychain (§8). Approve the first macOS Keychain access prompt with **Always Allow**.
   - Update Healthchecks `diveten-ingest` to **05:00 local time** with a **3-hour grace**.
   - Run `/schedule run diveten-nightly` once in the pinned chat after deploy.
3. **Schedule rules, manual trigger, and limits**:
   - `bun scripts/nightly.ts --schedule` checks eligibility, claims `run.lock` exclusively, spawns a detached `--run` child, hands off the lock atomically to the child's PID, and exits within 5 seconds with one stdout line (`started <run-id> log=<absolute-path>`, `skipped <reason>`, or `failed <safe error>`).
   - Clock triggers use the OS local calendar date and hour: skip before 05:00 local time; run once per local day on success; retry failed runs on subsequent hourly ticks up to 3 attempts per local day (never twice in the same local hour). Skipped ticks consume no budget and send no report.
   - `/schedule run diveten-nightly` sets `CHAT_SCHEDULE_TRIGGER=manual` and starts immediately regardless of 05:00, earlier success today, same-hour suppression, or the 3-attempt cap, while still respecting a held `run.lock` (`skipped run in progress`). The chat displays the one-line answer.
   - Hard run limit is 45 minutes for the whole run, both ingest passes included (44m30s work budget, 30s cleanup reserve for process-group termination, Healthchecks `/fail`, reporting, and lock/state finalization). Cancellation force-terminates command descendants immediately before releasing the run lock; no child-process grace period is provided.
   - **Re-read pass**: after the new-booklet pass `bun run ingest` exits `0` with `failed 0` and stores nothing (`ingested 0`), the runner runs a second pass, `bun run ingest --reread --max-booklets 7` (`REREAD_BOOKLETS_PER_DAY`), with the same environment. It re-reads at most 7 stored booklets whose `parser_version` is older than the current parser. The rule is one pass per **UTC** day, because the D1 write quota resets at 00:00 UTC: `state.json` records the spent day as `rereadUtcDate` (`YYYY-MM-DD`) before the pass starts, keeps it across the local-day reset, and a later run the same UTC day (clock or `/schedule run`) skips the pass. A new-booklet pass that may have stored booklets (it printed a booklet line, reported `failed > 0`, or printed no summary) skips the re-read and spends that UTC day before the run fails or ends, since those booklets used part of its writes; a retry the same UTC day never re-reads. A failed or interrupted pass still spends the day. The run log holds both passes (`ingest stdout:` and `reread stdout:`).
4. **Reports and recovery**:
   - Reports post via `bun /Users/Shared/01dev/omp-sessions/report.ts --session <sessionId> --job diveten-nightly --outcome <ok|update|failed> --summary <words> --details <absolute-run-log>`. `failed` wins on any stage error, nonzero exit of either ingest pass, `failed > 0` in either pass, missing summary, timeout, or failed ping/reporter; otherwise `update` when `ingested > 0 || deferred > 0` in the new-booklet pass or the re-read pass re-read anything, else `ok`. Summaries report all six counts of the new-booklet pass in words (`<n> stored; <n> skipped; <n> unsupported; <n> deferred; <n> failed; <n> candidate pairs added`), then, when the re-read pass ran, `; re-read <n>, <m> still outdated` (`<n>` is its `ingested`, `<m>` its `deferred + failed`, since a failed re-read keeps its old parser version; `, <k> failed` is added when a re-read failed), plus each newly stored booklet's SHA-256 and problem count. Example: `0 stored; 26 skipped; 0 unsupported; 0 deferred; 0 failed; 0 candidate pairs added; re-read 7, 12 still outdated.`
   - Handled interrupt or termination signals (SIGINT/SIGTERM) remain failed attempts through reporting and release the owned lock after stopping command descendants. A termination signal received during final-state persistence is also failed, corrects an already-delivered success through the bounded failure pass, and persists a failed current result before owned-lock release when the state path is writable. A failed final-state save fails the run, names the state error in its log, stdout, and correction report, pings Healthchecks `/fail`, releases the lock, and leaves the faulted state path untouched; repair the filesystem cause without deleting state or resetting the attempt cap. Hard crashes still require confirming the recorded PID and any child processes are gone before removing a stale `run.lock`. Never delete a live lock or reset `state.json` to bypass the daily attempt cap.
   - For isolated testing, `bun scripts/nightly.ts --local` reads `$HOME/.config/diveten-nightly/config.json` requiring a `local` object (`apiUrl`, `sourcePages`, `ingestToken`, `healthchecksUrl`, `reportCommand`), enforces loopback HTTP URLs, ignores production env vars/Keychain, and passes `--local` to both ingest passes (the re-read pass gets no `--source-page`). Production mode rejects any config containing `local`.

## 12. Admin decisions

Access the owner-only admin interface across four pages under `https://diveten.i-den.click`:

- **Compétitions / Meets** (`/admin`, also `/admin/`): publish or unpublish stored meets.
- **Doublons / Duplicates** (`/admin/matches`): review, merge, or reject open duplicate-diver candidates.
- **Clubs** (`/admin/clubs`): merge a source club into a target club.
- **Plongeurs / Divers** (`/admin/divers`): search divers and hide a diver from public results.

On desktop screens (`1280 px` and wider), a sticky `240 px` left sidebar lists the four pages, `View results` (`/meets`), and an account footer with the signed-in email, FR/EN switch, and **Sign out** (`/cdn-cgi/access/logout`). On phone (`< 640 px`) and tablet (`640–1279 px`) widths, all four page links stay visible as tabs in the sticky top bar, and the menu button opens a left drawer holding those destinations, `View results`, the FR/EN switch, and **Sign out**.

- **Merge candidate**: Generated when two distinct diver aliases have distance 1 (1 insertion,
  deletion, or substitution), same F/M sex, and the same canonical club. Transpositions count as 2 edits.
- **Merge action**: Atomically moves all aliases and entry links to the selected retained diver,
  unions hidden flags, and deletes the source identity. Auto-closes other open candidates between the pair.
- **Conflict and retry semantics**: Retrying a completed merge returns 200 only if both aliases currently resolve to the requested `keepDiverId`. A retry with a discarded, unrelated, or stale diver ID returns 409 Conflict. Concurrent opposite merge choices resolve with one winner (200) and one conflict (409); identical concurrent choices both return 200 with a single committed resolution.
- **Reject action**: Marks candidate `rejected`. Preserved across all future nightly ingestion runs.
- **Hide diver**: Idempotently sets `hidden = 1` for a diver. The public view excludes hidden divers.
- **Publish a meet**: New meets arrive with `published = 0` and remain hidden from the results pages until published. On Compétitions / Meets (`/admin`), each stored meet lists its source, dates, event/dive/problem counts, status, and a Publish / Unpublish toggle (`POST /admin/api/meets/<slug>/publish`).
