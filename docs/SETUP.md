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
- Permissions: Workers Scripts · Edit; D1 · Edit; Workers R2 Storage · Edit. These apply to every
  Workers script, D1 database and R2 bucket in that account, not only DiveTen's.
- Expiration: none.

This section records how the token was documented; it does not check the live token's settings.
Its scope, expiry and rotation are for the team to discuss separately.

Keep it separate from `CF_API_TOKEN`, which deploys the Pages projects.

## 4. GitHub secret

```bash
gh secret set DIVETEN_CF_API_TOKEN -R DenIrkhin/diveten
gh secret set CF_ACCOUNT_ID -R DenIrkhin/diveten
```

`CF_ACCOUNT_ID` is the personal Cloudflare account ID (the same value `005ultra` holds). From then
on, every push to `main` runs `.github/workflows/deploy.yml`. The Worker serves the custom domain
`diveten.com`.
Alternate URLs `workers_dev` and `preview_urls` are disabled to avoid admin authentication bypasses.

Check: `GET /api/health` returns `200` JSON with `"ok":true`. Once the API application
uses Service Auth (section 7), the request needs the service-token headers, so the nightly's own run is
the check.

The TestFlight upload (the `testflight` job in `.github/workflows/ios.yml`) reads three more
repository secrets, from an App Store Connect API key. `ios/README.md` "TestFlight" says what each
value is and why the key needs the Admin role. The `.p8` key goes in from its file, because the
interactive prompt takes a single line:

```bash
gh secret set APP_STORE_CONNECT_KEY_ID -R DenIrkhin/diveten
gh secret set APP_STORE_CONNECT_ISSUER_ID -R DenIrkhin/diveten
gh secret set APP_STORE_CONNECT_KEY_P8 -R DenIrkhin/diveten < "<key file>.p8"
```

## 5. Custom domain

A Worker custom domain needs the hostname's zone on Cloudflare. `diveten.com` is registered with
Cloudflare Registrar on the same account, so its zone is already on Cloudflare. Dashboard → Workers
& Pages → `diveten` → Domains tab → Add Domain → `diveten.com` → Add domain (done 2026-11-22).

Check: `curl -s https://diveten.com/api/health` prints `"ok":true`. Once the API application uses Service Auth (section 7), the request needs the service-token headers, so the nightly's own run is the check.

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

The whole prototype site sits behind Cloudflare Access. A dedicated Bypass application keeps only the public privacy policy and support pages, `/privacy` and `/support`, open for the App Store listing and App Review (plus the three `diveten.com` app paths of step 2). A second application, `DiveTen API`, lets one Access service token reach `/api/health` and `/api/ingest*` for Formik nightly ingestion (see the service-token subsection below). The Worker verifies the Access JWT (`Cf-Access-Jwt-Assertion`; RS256, plus the ML-DSA algorithm in `ACCESS_MLDSA_ALG` when set) on every other page and asset, and restricts `/admin*` to `OWNER_EMAIL` (returning `403` to other signed-in viewers). It answers `/privacy` and `/support` (exact paths, `GET` and `HEAD`) before any Access check, so a neighbour such as `/privacyx` still needs Access.

The exact `/privacy` and `/support` paths are public.

1. **Route the support address** (Cloudflare dashboard → `i-den.click` → Email → Email Routing). Both public pages give `support@i-den.click` as their only contact; until routing is on, mail to it bounces.
   - Enable Email Routing. It adds its MX and SPF records to `i-den.click`.
   - Add the owner's inbox as a destination address and verify it from the message Cloudflare sends.
   - Create the custom address `support@i-den.click`, action "Send to an email", destination the owner's inbox.

   Check: `dig +short MX i-den.click` prints three lines for `route1.mx.cloudflare.net`, `route2.mx.cloudflare.net` and `route3.mx.cloudflare.net`, and a test message sent to `support@i-den.click` from another mailbox reaches the owner's inbox.
2. **Add the bypass application before you widen the main one** (Zero Trust → Access controls → Applications → Add an application → Self-hosted):
   - Application name: `DiveTen API bypass`
   - Destinations: `diveten.com` path `privacy` and `diveten.com` path `support`. The API paths `api/health` and `api/ingest*` belong to the `DiveTen API` application, never to this one (see the service-token subsection below).
   - Destinations on `diveten.com`, as exact paths with no wildcard: `.well-known/apple-app-site-association` (Apple fetches the file without a login), `api/v1/app-sign-in/callback` (the universal link must not bounce to a login page) and `api/v1/app-sign-in/exchange` (the app holds no token yet at that step)
   - Policy: Action `Bypass`, include `Everyone`.
3. **Widen the main application** (do not delete and recreate it, so its Audience tag stays unchanged):
   - Rename `DiveTen Admin` to `DiveTen`.
   - Its destination is the whole host `diveten.com` (never a second application).
   - Keep its `Allow` policy restricted to the owner's email until the Worker deploy with `OWNER_EMAIL` is live, then add viewer emails to the `DiveTen` Allow policy.
4. **Stage the separate admin application** (Zero Trust → Access controls → Applications → Add an application → Self-hosted): give it just the exact unused destination `diveten.com/_diveten-admin-access-staging` (no wildcard), so the team can read its own Audience tag. Use the existing admin-only `Allow` policy and path-scoped cookies. Keep the existing `DiveTen` application and its AUD. Do not attach `/admin`, `/admin/*`, or the host root at this step: Access matches the more specific path first, so the Worker, still in `shared` mode, would receive the admin application's token and refuse it. After staging, a logged-out `/admin` request still redirects to the `DiveTen` application. See "Admin cutover" below for the order.
5. **Configure GitHub variables and owner secret**:
   - `DIVETEN_ACCESS_ISSUER`: `https://<team>.cloudflareaccess.com` (no trailing slash)
   - `DIVETEN_ACCESS_AUD`: the Application Audience (AUD) tag from the `DiveTen` application
   - `DIVETEN_ACCESS_ADMIN_MODE`: `shared` at the first deploy, later `separate`
   - `DIVETEN_ACCESS_ADMIN_AUD`: the AUD of the separate admin application; required, and different from `DIVETEN_ACCESS_AUD`, when the mode is `separate`
   - `DIVETEN_LEGACY_APP_SIGNIN`: `on` at the first deploy, `off` at the retirement date
   - `DIVETEN_OWNER_EMAIL`: repository secret holding the owner's Access login email
   - `DIVETEN_PROVINCES_PUBLIC`: leave unset. Only the owner's account then reads Ontario, British Columbia, Alberta, Saskatchewan, Manitoba and Newfoundland and Labrador; everyone else reads Quebec and the meets published before provinces existed. Set it to the codes to open to everyone (`ON,MB`), or `all`, and deploy. The nightly's publish step then also publishes the older meets of those provinces, from 2010-09-01 on. While the site is open without sign-in (section 10), the owner is not recognised outside `/admin`.
   - `DIVETEN_ACCESS_MLDSA_ALG`: leave unset. Access signs its tokens with RS256. As soon as `/cdn-cgi/access/certs` lists an ML-DSA key, set it to that key's algorithm (`ML-DSA-44`, `ML-DSA-65` or `ML-DSA-87`) and deploy; RS256 stays accepted, so setting it before Access signs with it is safe

   ```bash
   gh variable set DIVETEN_ACCESS_ISSUER --body "https://<team>.cloudflareaccess.com" -R DenIrkhin/diveten
   gh variable set DIVETEN_ACCESS_AUD --body "<audience-tag>" -R DenIrkhin/diveten
   gh variable set DIVETEN_ACCESS_ADMIN_MODE --body shared -R DenIrkhin/diveten
   gh variable set DIVETEN_ACCESS_ADMIN_AUD --body "<admin-audience-tag>" -R DenIrkhin/diveten
   gh variable set DIVETEN_LEGACY_APP_SIGNIN --body on -R DenIrkhin/diveten
   gh secret set DIVETEN_OWNER_EMAIL -R DenIrkhin/diveten
   ```

   The deploy uploads the GitHub secret `DIVETEN_OWNER_EMAIL` as the Worker secret `OWNER_EMAIL` through `--secrets-file`. The email never appears on the Wrangler command line. To change it, update the GitHub secret and deploy again. The next deploy overwrites any dashboard edit to `OWNER_EMAIL` because the GitHub secret is the source.

### Service token for the nightly

**What it does.** Access refuses `/api/health` and `/api/ingest*` to everything except the service token
`diveten-nightly`; the Worker still demands the ingest bearer token on `/api/ingest*` (§6). The nightly
and the import send `CF-Access-Client-Id` and `CF-Access-Client-Secret` on every production request,
from the two Keychain items below; the import tool gets them as `CF_ACCESS_CLIENT_ID` and
`CF_ACCESS_CLIENT_SECRET` in its environment. `--local` runs never send them.

1. **Create the token**: Zero Trust → Access controls → Service credentials → Create service token,
   name `diveten-nightly`, duration one year. The secret is shown once.
2. **Store the two values in the Formik Keychain**, each at the interactive prompt (never argv, a
   pipeline or the environment, as in §6):

   ```bash
   security add-generic-password -U -a "$USER" -s diveten-access-client-id -w
   security add-generic-password -U -a "$USER" -s diveten-access-client-secret -w
   ```

   Both absent: the nightly runs without them and logs one line (`Cloudflare Access service token is
   not set`). Only one present: the nightly stops before any request and names the missing item.
3. **Create the application** (Zero Trust → Access controls → Applications → Add an application →
   Self-hosted):
   - Application name: `DiveTen API`
   - Destinations: `api/health` and `api/ingest*` on `diveten.com`
   - Policy: Action `Service Auth`, include the `diveten-nightly` service token.

**Switch order for the existing setup**, where `DiveTen API bypass` still lists the API paths:

1. The code that sends the headers is merged and deployed.
2. Create the token and store both Keychain items (steps 1 and 2 above).
3. Run `/schedule run diveten-nightly` once, still under Bypass, and expect `ok` or `update`.
4. Outside the nightly window (05:00 to 08:00 local), remove the `api/health` and `api/ingest*`
   destinations from `DiveTen API bypass`, and add `DiveTen API` (step 3 above) straight
   after.
5. Run the nightly again and expect `ok` or `update`.
6. Check that `GET /api/health` without the token no longer answers `200`, and that
   `/privacy` and `/support` still answer `200`.

Before step 2 the nightly runs without a token. Never remove the Bypass destinations before the
Keychain items exist.

**Renewal.** The token lasts one year; Zero Trust shows its expiry. Renew it before then (Service
credentials → Refresh, or create a new token and point `DiveTen API` at it) and store the new values
with the two commands above (`-U` replaces them). An expired or wrong token makes the nightly fail at
its health wait with `Cloudflare Access refused the request … the service token is missing, wrong or
expired`.

### Test mail address

`test@diveten.com` lets an agent sign in through Access with a one-time PIN without anyone's inbox.
In the Cloudflare dashboard → `diveten.com` → Email → Email Routing, enable Email Routing (it adds its
MX, SPF and DKIM records) and create the custom address `test@diveten.com` with the action "Send to a
Worker" → `diveten`. Add no other address and leave the catch-all off. The address can sign in only
while an Access `Allow` policy includes it.

The Worker keeps only Access mail (from `noreply@notify.cloudflare.com`) sent to that address: it
rejects other recipients, other senders and any message over 256 KiB. It returns the newest message
at `GET /api/ingest/test-mail` (`sender`, `subject`, `text`, `receivedAt`; `404` when there is none).
It keeps at most five in D1; after one hour a message is no longer returned, and it is deleted at the
next mail or read.

Reading takes the same Access service token and ingest token as the other `/api/ingest*` routes.
Those can write production data, and cycle agents never read them (`AGENTS.md`): only the owner, or a
run the owner has given the two keys to, reads this route.

### Admin cutover

The first deploy keeps `ACCESS_ADMIN_MODE=shared` and `LEGACY_APP_SIGNIN=on`: nothing changes for the site, the app or `/admin`, except that the admin stylesheet and script now live at `/admin/admin.css` and `/admin/admin.js`. Then, in this order:

1. Set `DIVETEN_ACCESS_ADMIN_MODE=separate` and `DIVETEN_ACCESS_ADMIN_AUD=<the new AUD>`, and run the deploy workflow on `main`.
2. On the **same** admin Access application from step 4, replace the staging destination with exactly `/admin` and `/admin/*` on `diveten.com` (the wildcard alone excludes the parent path).
3. Check `/admin`, `/admin/admin.css` and `/admin/admin.js`, signed in as the administrator.

Admin can be unavailable between the Worker deploy (step 1) and the edge update (step 2); the site and the app keep working.

A mismatch denies admin while the site and the app keep working. Never accept both AUDs as a bridge. The rollback for an admin lockout, if the team agrees it in advance, restores `shared` and the previous edge routing together; that brings back the pre-split exposure. Retirement of the old app sign-in route: at the date the team agrees (proposed: 30 days after the fixed app release), set `DIVETEN_LEGACY_APP_SIGNIN=off` and run the deploy; old builds then see the `410` update page.

Live checks after deploy:

- Logged out: `/` and `/meets` return `302` to Cloudflare Access login with
  `kid=<DIVETEN_ACCESS_AUD>`. `/admin` returns `302` with that site audience before the edge
  update and with `kid=<DIVETEN_ACCESS_ADMIN_AUD>` after it. While the API paths are still in the
  Bypass application, `GET /api/health` returns `200` JSON and `GET /api/ingest/state` without a
  token returns `401` JSON from the Worker. After the switch to `DiveTen API` (Service Auth),
  `GET /api/health` and `GET /api/ingest/state` without the service token no longer answer `200` or
  the Worker's `401`: Access refuses them first.
- On `diveten.com`, `/privacy` and `/support` return `200` HTML without sign-in. With the
  bypass in step 2, `/.well-known/apple-app-site-association` returns `200` JSON and
  `/api/v1/app-sign-in/callback` returns its static page.

### Installable app behind Access

- The manifest link sends credentials (`crossorigin="use-credentials"`), so Chrome's manifest request carries the Access cookie.
- Every app file (`/app.js`, `/sw.js`, `/manifest.webmanifest`, `/offline.html`, the icons) stays behind Access, with no bypass.
- When the session expires, page loads reach the Access login. A service worker update fails until the next sign-in, and the old worker keeps serving.
- Saved pages stay on the device until its site data is cleared. A page that now answers 404 (a hidden athlete, an unpublished meet) loses its saved copy the next time it is opened online.
- Saved pages are all in one language. After a language switch, made on any page or in `/admin`, the first page that opens online in the new language clears them: the service worker compares each page's `Content-Language` with the language of the saved pages. Offline then shows only pages opened online since the switch.
- Athlètes saves the diver index (Cache Storage `diveten-index-v1`) for offline search: downloaded the first time Athlètes opens online, then at most once a day. The Worker builds that index once per data change and keeps it in R2 (`derived/athletes-index.json`), so a download between two changes reads the stored copy and one D1 row, the data version.
- Den's phone check, after the deploy (iOS home-screen apps keep their own cookies, so this can't be proved locally):
  1. Log in through Access on the phone.
  2. Open a published meet that shows events.
  3. Add the site to the home screen.
  4. From the home-screen app, open Athlètes once while online.
  5. Switch to airplane mode and reopen that meet from the home-screen app: it shows.
  6. Open Athlètes and search two letters of a diver's name: the results show with clubs, under "Recherche hors ligne, liste du …".
  7. Open a page never opened before: the offline page shows.
  8. Come back online and confirm the Access login still works from the home-screen app.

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
  The `ci` and `biome` workflows run on `formik-diveten`, a fresh runner pod on formik for each
  job (503infra/formik-runners), for every pull request, Renovate's included. Before
  `bun test`, `ci` checks that `pdftotext` is installed, so booklet-import regression tests use the
  real extractor. The formik-runner image installs it (Debian's `poppler-utils`). That
  is separate from the nightly's `.poppler-version` pin (`26.10`), which is unchanged. On any other
  runner without it, the check fails with a hint naming the image.
- **Runner split**: the `ci`, `biome` and `ios` check jobs skip Dependabot and require a pull
  request head from this repository and an author who is an owner, member or collaborator.
  Eligible pull requests, Renovate's included, run `ci`, `biome`, the review guard and the
  review on `formik-diveten`. The review starts when a pull request opens, reopens or leaves draft,
  not on a push: a `/claude-review delta-since <sha>` comment asks for the re-check. A Renovate pull request skips the `ios` test job even when it
  changes `ios.yml`. An ordinary eligible pull request that changes `ios.yml` still gets the
  Xcode checks in a throwaway macOS VM on the Mac mini Mixik.
  The reviewer separately checks that the pull request is from this repository and checks the
  comment author's association for `/claude-review` requests. The comment guard and the review
  run on `formik-diveten` too. GitHub runs
  comment workflows from `main`, so they use its action pins. A Renovate pull request that changes
  the reviewer workflow gets no automatic review; it takes a trusted `/claude-review` comment.
  The reviewer reads its checklist from the default branch. Its file tools are scoped to the
  checkout and the generated review files in the runner's temporary directory.
  When a review finishes, the `Post claude-review for the reviewed head` job posts a `claude-review`
  commit status on the head the review read: green for `red=0 yellow=0`, red otherwise. That puts a
  comment-triggered review on the pull request, which its own check run (on `main`) never does. A
  review with no finished footer posts no status.
  The scheduled Renovate job (`.github/workflows/renovate.yml`) runs on `formik-diveten`: npm
  installs Renovate with install scripts off in a step with no secrets, and the next step runs it
  with the token (no Docker).
  If a dependency update needs iOS app or API changes, the team reviews those on an ordinary
  branch. Ordinary pull request steps still execute pull request code as the runner user, so
  repository push access and fork pull request workflow settings still matter.
- **Reviewer logins**: the review job tries its credentials in order and moves to the next one
  when a login is out of usage or answers 401. Every credential is a repository secret; each
  `gh secret set` prompts for the value, so none appears in a command line:

  ```bash
  gh secret set CLAUDE_CODE_OAUTH_TOKEN       # token1, from `claude setup-token`
  gh secret set CLAUDE_CODE_OAUTH_TOKEN_2     # token2
  gh secret set CLAUDE_CODE_OAUTH_TOKEN_3     # token3
  gh secret set REVIEWER_ANTHROPIC_API_KEY    # key, a metered Anthropic API key
  ```

  The repository variable `REVIEWER_RUNG_ORDER` sets the order. Unset or empty, it is
  `token1,token2,token3,key`. A rung whose secret is empty is skipped. The run logs
  `Review served by rung: <name>`. To drill the key alone, set `REVIEWER_FORCE_FALLBACK` to
  `true` (the token rungs are skipped; with no key secret the run fails at once), and delete it
  afterwards:

  ```bash
  gh variable set REVIEWER_RUNG_ORDER --body "token1,token2,token3,key"
  gh variable set REVIEWER_FORCE_FALLBACK --body "true"
  gh variable delete REVIEWER_FORCE_FALLBACK
  ```

  To test the rungs without a pull request, start the workflow by hand (Actions tab, "Run
  workflow", or the command below). With `force_fallback=0` each rung gets one tool-less call and
  the log says `Probe rung <name>: ok` or `Probe rung <name>: failed <class>` (`usage-limit`,
  `auth`, `credit`, `missing-secret` or `other`). With `force_fallback=1`, `2` or `3` the probe
  walks the rung chain with that many rungs skipped and logs `Credential chain`,
  `Skipped by force_fallback` and `Probe served by rung <i> of <n> (<name>)`. The probe reads
  `REVIEWER_RUNG_ORDER` but not `REVIEWER_FORCE_FALLBACK`, and posts nothing.

  ```bash
  gh workflow run pr-claude-reviewer.yml -f rung=all -f force_fallback=0
  ```

  Do not enable Actions debug logging on the reviewer workflow.
- **Production deploy**:
  Worker deploy and TestFlight stay on Formik with unchanged path rules. Both jobs wipe the
  workspace before checkout and use read-only GitHub credentials that checkout does not persist.
  The iOS test job also uses a read-only GitHub credential without persisting it. Deploy removes
  the runner-home Bun binaries before reinstalling pinned Bun and uses a Bun install cache in the
  runner's temporary directory. TestFlight writes DerivedData, Xcode's build data, to that job's
  runner temporary directory.
  `deploy.yml` applies remote migrations (`--remote`) before running
  `wrangler deploy`. If a migration fails, deployment halts. Deployments do not cancel in-progress runs.
  Before that step, `bun scripts/d1-backup.ts` runs when a migration is pending, and on every
  manual run: it prints the database's Time Travel bookmark (the only backup kept: Cloudflare holds
  it for 7 days on Workers Free and 30 on Workers Paid), exports the
  database, restores the export into a throwaway SQLite file, compares the row counts with the
  live ones, prints the
  numbers of `scripts/mixed-pages-count.sql` (a warning if that query no longer runs), whether each
  twin meet of migration `0024` is published, and how many pages of `scripts/mixed-pages-apart.sql`
  there are (with a code for each when the repository secret `DIVETEN_PAGE_CODE_KEY` is set), and
  applies the pending migrations to a copy. A
  migration named `*_data_fixes.sql` fails the deploy if it would move any result to another
  athlete. The database answers nothing else while it is exported, so merge a migration at a quiet
  hour. The export holds personal data: it serves that restore only, is deleted when the job ends
  and is never stored elsewhere, uploaded or printed. To go back to the bookmark:
  `bunx wrangler d1 time-travel restore diveten --bookmark=<bookmark>` (the owner's decision: it
  also undoes everything written since).
  After the deploy, `bun scripts/d1-backup.ts report` reads the live database and prints how many
  rows each data fix changed; every Ontario meet by date and name, with its result count and whether it
  is published; how many of the listed Ontario booklets are stored; one yes or no for a watched
  athlete, matched by a code keyed with `DIVETEN_PAGE_CODE_KEY` (left out without the secret); and
  how many athletes of the listed booklets are otherwise known only outside Ontario, visiting clubs'
  athletes counted apart. It also counts the published meets of provinces other than Quebec and
  Ontario that were not public before the provinces, and the published meets dated before 2010; the
  pairs waiting in Duplicates; and the diver merges that page marks doubtful, with those of score 1
  since 2026-12-23 split by day, then one line for each doubtful merge in the page's order (its
  Toronto date, the reasons and whether its score is 1). A score of 1 is the import's, but a waiting
  pair approved at that score carries it too. A read that fails names D1's numeric error code, when
  there is one.
  Before the migration step it validates the Access variables, including a distinct admin AUD in
  separate mode, so a bad variable stops the deploy with production untouched.
  It runs on every push to `main`. A manual run needs `main` too: the job's `if` skips any other
  ref. Older branches carry no guard until they merge `main`; only a production environment, and
  deploy credentials, limited to `main` close that gap, which is for a later change.
- **Renovate pull requests**: nothing merges automatically (`.github/renovate.json`), and
  GitHub Actions are pinned to commit hashes with a version comment. A person merges a Renovate
  pull request with a merge commit after green checks in the `formik-diveten` pods, the advisory
  Claude review where it is eligible, and team review of the release notes, the manifest and
  lockfile diff and any action pin. A new digest with an unchanged version comment means the tag
  moved: reject it unless upstream explains it. The Claude review never replaces the team
  review. Renovate pull requests never go through `/ultra-ship` or its merge gate. Until the team
  agrees who reviews and merges, how often, and how quickly for security updates, they stay open
  on the Dependency Dashboard.
- **Order**: `0001_booklet_store`, `0002_meet_published`, `0003_results_fingerprint`,
  `0004_visitor_team_handstand`, `0005_reload_results`, `0006_calendar_diver_merge`,
  `0007_admin_edits`, `0008_ingest_log`, `0009_data_version`, `0010_hand_merge_undo`, `0011_results_version`, `0012_dates_from_print`, `0013_results_change`, then
  `0014_hidden_by_reread`, `0015_app_signin_code`, `0016_ingest_write_budget`, `0017_club_merge_undo`,
  `0018_test_mail` (only adds the `test_mail` table), then `0020_province` (adds the province of
  each meet, club and diver from the stored names, and rebuilds `club_alias`, `diver_alias`,
  `entry_diver` and `merge_candidate` so a name is unique within one province; every id is kept, and
  every meet already published is marked to stay visible to everyone), then `0021_namesakes` (rebuilds
  `diver_alias`, `entry_diver` and `merge_candidate` so two divers of a province can share a name;
  every id and result is kept), `0022_short_names` (the short-name switch, off; to turn it on, run
  `UPDATE name_display SET short_under14 = 1 WHERE id = 1` in the D1 console),
  `0023_province_links`, which rewrites stored results once: another province's results, those of meets
  public before provinces included, leave the record of a diver known elsewhere for a new one, offered in admin > Duplicates, and merging the pair
  undoes it (note the database's restore point first: `wrangler d1 time-travel info diveten`;
  restoring that bookmark also erases the record that `0023` ran, so revert pull request #195 on
  `main` before any redeploy, or the redeploy splits the pages again;
  `diver_split` keeps what was copied from what, so undoing an older merge still returns every
  result), `0024_booklet_data_fixes` (corrects listed stored results, club links, dives and two
  meets' dates, and unpublishes three second copies of meets, each only where the row still holds its
  old value; records old and new values in `data_fix_log`, from which a later migration can take them
  back; changes nothing on an empty database), then `0026_club_data_fixes` (gives listed results without a
  club the one their athlete's other results of the meet print, merges listed clubs stored under two
  labels and removes the emptied club row, sets two meets' venues and hides five region team rows
  stored as athletes; logged the same way, and it changes nothing on an empty database),
  `0028_diver_joins` (joins 25 listed pairs of one athlete's records as a merge in /admin would, so
  /admin can undo each; a pair is joined only while its listed results are as they were, and never
  when /admin rejected it, or when the two records' results together are of meets of more than one
  province, national and international meets counting as Quebec's. It is not named
  `*_data_fixes.sql`, whose check forbids a join. It changes nothing on an empty database), then
  `0030_unpublished_meet_marks` (marks as unpublished by you, in `data_fix_log`, every meet that was
  public when provinces came and is unpublished without a data fix's mark, so the nightly leaves it
  so; changes no meet. A meet you unpublished before `0020`, or first published after it and
  unpublished before the mark existed, gets none: select it in `/admin` and use the bulk
  **Unpublish**, which marks it though it is already unpublished), then `0031_ontario_hold` (gives the
  same mark to every Ontario meet stored unpublished, so it waits for you; publishing one in `/admin`
  lifts it), then `0032_ontario_repairs` (repairs four meets of the first Ontario booklets: sets the
  venue one booklet prints only in its title; clears the problem list of a booklet that ends with
  another meet's pages, while that meet's own booklet is stored, though a later re-read lists those
  pages again; and joins two pairs of one athlete's records as `0028` joins, which /admin can undo.
  It is not named `*_data_fixes.sql`, and changes nothing on an empty database), then
  `0033_thunder_bay_data_fixes` (moves the results of an Ontario `THUNDER BA` club stored after
  `0026` to the TBDC club `0026` joined that label to, with its Ontario label, written
  `THUNDER BA (ON)` beside the Quebec one the club keeps; it changes nothing on an empty
  database), then `0034_ontario_fcdc_join` (joins one more pair of one athlete's records in a first
  Ontario booklet, as `0032` joins; /admin can undo it, and it changes nothing on an empty
  database), then `0035_ontario_fcdc_join_all_results` (makes that join where `0034` did not
  because the record that goes holds results of another meet too, as `0028` joins), then
  `0036_blank_sheet_rereads` (marks five stored booklets whose blank score sheets were stored as 0.00,
  so the next re-read pass reads them again; it changes nothing on an empty database), then
  `0037_blank_event_rereads` (marks the stored booklets that held an event with every total 0.00,
  which the reader now leaves out; it changes nothing on an empty database). `0003` adds
  `meet.results_fingerprint` (NULL until a real parse supplies it) and the `meet_source` table, and
  links every existing meet to its file. `0004` rebuilds `event`, `entry`, `entry_diver` and `dive` to
  allow the `handstand` event kind, the `visitor` entry status and team members past position 1, and
  adds `dive.diver_positions` (NULL for existing rows). `0001`–`0004` neither reparse nor delete any
  data. `0009` only adds the one-row `data_version` table (version 0) that the stored diver index is
  checked against. `0010` rebuilds `diver_merge_undo` with a nullable `candidate_id` (NULL for a merge
  picked by hand) and keeps every row and id. `0011` only adds `data_version.results_version` (0), which the admin
  Meets list's stored result checks are checked against. `0012` only adds `meet.dates_from_print` (0); the next re-read of each
  booklet dated by print stamps sets it. `0013` only adds the empty `results_change` table, the change log the admin
  Meets list reads to recompute only the meets a results write touched. `0014` adds `diver.hidden_by_reread`: a re-read that creates a diver in a meet that held a hidden athlete inserts it hidden with the flag set, and /admin/status lists it until the owner keeps it hidden or unhides it. Applying the migrations twice leaves the second run with nothing to apply.
  `0016` adds `ingest_write_budget` (one row per UTC date with the rows the Worker charged that day, seeded for the migration day from the successful booklet, calendar and candidate rows of `ingest_log`) and the always-empty `ingest_row_ceiling_guard` table that a re-read batch uses to abort itself over 50,000 planned rows; no existing row is rewritten or deleted. `0017` only adds the empty `club_merge_undo` table: each later /admin club merge writes one row to it so the merge can be undone; no existing row is rewritten.
- **Way back from `0023`.** The deploy log prints `province split before` (read on the restored
  copy) and `province split after, live`: athlete records, result links (`entry_diver`), dives,
  pages holding both Quebec or national and other provinces' results, and `diver_split` rows.
  `entry_diver` and `dive` stay as they were and `mixed_pages` ends at 0. To join one athlete again,
  merge the pair in admin > Duplicates: every result returns to that record, under the split's copy
  of the name. To take the whole split back, merging every pair does the same one pair at a time;
  restoring the Time Travel bookmark the run printed (`bunx wrangler d1 time-travel restore diveten
  --bookmark=<bookmark>`, the owner's decision) does it at once and also drops everything written
  after it.
- **`0005` empties the results and the nightly reloads them.** `0005` creates `event`, `entry`,
  `entry_diver` and `dive` again with no value list on `event.apparatus` and `event.round` (for
  `high_diving`, `rip` and `repechage`); from then on the Worker checks both, and a new kind needs no
  migration. Copying the stored results into the new tables, as `0004` did, wrote 134,707 rows on a
  local copy of the 26 stored booklets, more than the 100,000 rows a UTC day on Workers Free. So `0005`
  drops the four tables and creates them empty instead: 71 rows written on that copy. It also clears
  every `meet.results_fingerprint` and sets every `source_file.parser_version` to `0.0.0`, so the
  nightly re-read pass rebuilds each stored booklet from the Worker's own copy of the PDF (§10). Meets,
  files, divers, aliases, clubs, hidden flags, merge decisions and publication are kept. Until its
  booklet is re-read, a meet is listed but shows no events, and athlete and club pages that only it
  fed answer 404. New booklets and re-reads shared the nightly's write budget of 90,000 rows a night
  under Workers Free, so the full reload took about 4 nights.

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
  calling `POST /api/ingest`. `bun run ingest` requires `INGEST_TOKEN` and `INGEST_API_URL`, plus
  `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` once the API paths use Service Auth (§7), and
  never Cloudflare API tokens. Different printed results for the same diver in an event both survive
  with their respective line numbers and scores.
- **Batch limits**: Maximum JSON envelope size is 8 MiB and prepared statements are capped at 40
  statements per batch; raw PDF uploads on `/api/ingest/raw/<sha256>` are capped at 25 MiB. Large
  tables use compact JSON parameterization with `json_each` chunks under 256 KiB. Requests return
  413 Payload Too Large when a cap is exceeded (enforced with or without Content-Length), when a
  prepared batch exceeds 40 statements, or when an indivisible row exceeds the 256 KiB JSON
  parameter bound. The ingest client also caps the converter's extracted text at 8 MiB
  (`MAX_BOOKLET_TEXT_BYTES`): a new booklet over it is refused before upload, counted unsupported
  (so `/admin/status` does not show it), and logged to stderr with its source URL and SHA-256. The
  booklet parser skips any printed line over 512 characters with a `line too long` problem, and the
  readers of dive-by-dive pages and hand-made lists any line over 1,024. An `.xlsx` or `.docx` link is read only when it names
  results; such a file is unpacked by the ingest CLI itself, not by `pdftotext`. A linked file in `REPEATED_FILES`
  (`src/ingest/source-pages.ts`) is never read: it prints results another file already gives. A file of regional
  tables with a line over 1,024 characters is not read at all.
- **Acquisition modes**: The API endpoint (`--api-url`, or `INGEST_API_URL`) is the separately configured DiveTen origin (`https://diveten.com` in production). Production API requests require HTTPS, while local mode (`--local`) requires HTTP loopback (`127.0.0.1` or `localhost`). All API requests reject redirects (`redirect: "error"`); any redirect fails immediately to prevent cross-origin data exposure or protocol downgrades. Outbound HTTP calls use a shared 30-second attempt timeout and retry up to three attempts (5 s then 15 s) only for network errors, timeouts, 429, and 5xx; non-429 4xx, syntax errors, and non-retriable policy errors fail immediately on the first attempt, and URL cleanup does not turn permanent HTTP or parse/policy failures into retries. The calls that follow or make up a long read of D1 (the stored state, the name-pairing writes and the publish step) wait 10 s, 20 s and 40 s instead, four attempts in all, because D1 refuses as overloaded by what it served over the last 10 seconds. Between two pages of the fresh state the client also waits twice as long as the page took, at most 10 s. The federation's results database (`www.integratedsports.net/dpc/dpc/`) is read after the booklets when no `--source-page` is given, or from `--dpc-base <url>` (loopback in local mode): at most 45 meets a run (`DPC_MEETS_PER_RUN`) from the list in `src/ingest/dpc-meets.ts`, one request every 2 s with a 10-second timeout and up to four attempts (5 s, 15 s, then 45 s), no redirect followed. A page that fails fails its meet only; a 403, a 429 or a host that does not answer stops the database for that run. Failed booklets are isolated in the summary `failed` count so later valid booklets still ingest, unless the store stops taking writes: when 3 booklets in a row fail at the original upload or `POST /api/ingest` with a 5xx, a timeout or no connection (after the retries), the pass ends, nothing more is downloaded or written, and what is left is counted `deferred`. Only a successful POST resets the count, not the upload before it. Source download and read failures, 4xx refusals and the daily-write-budget `429` do not count. Publisher acquisition is governed separately: production source pages, discovered PDFs, and source redirects are restricted to approved publisher hosts (`plongeon.qc.ca`, `diving.ca`) and must use HTTPS. Three exceptions. A booklet download may start at an exact address of `LISTED_BOOKLETS` (`src/ingest/source-pages.ts`), whatever its host, over HTTPS. The other two are on Squarespace's file host. A booklet download may follow a redirect from an approved host to `static1.squarespace.com`, because every Plongeon Québec booklet link (`/s/<file>.pdf`) answers with a redirect there. And a Plongeon Québec page (`plongeon.qc.ca`, `www.plongeon.qc.ca`) may link a PDF straight on `static.squarespace.com` or `static1.squarespace.com` whose path is `/static/533f0549e4b0a3ebd0e568a2/t/<file id>/<number>/<name>.pdf` (or `.xlsx`, `.docx`). That id is Plongeon Québec's own Squarespace site, the one its `/s/` links redirect to, and the file host answers 404 to a file asked under another site's id. The 2014-15 season page links 14 booklets this way. Such a link is discovered and downloaded with no redirect. The same link on a diving.ca page, a file of any other Squarespace site, and a source page or source redirect on that host are refused. Source redirects remain bounded (up to 5 redirects) and allowlisted. Relative PDF links in source pages are resolved against the final fetched page URL after following redirects. Discovered HTTP PDF links on approved hosts are upgraded to HTTPS and stripped of fragments before deduplication. In local mode, at least one `--source-page` or `--season-index` is required, and all source page and PDF link targets must be HTTP loopback (`127.0.0.1` or `localhost`).
- **Parser diagnostics**: Discrepancies or unrecognized lines (including `line too long`, for a printed line over 512 characters in a booklet or 1,024 in dive-by-dive pages, a hand-made list or a summary by rounds) are preserved in `source_file.problems`. Newly parsed booklets with problems output an anonymized diagnostic record to stderr (`{sha256, problems, lines}`) without diver names or reasons. A known hash is not reparsed unless a re-read pass asks for it (below).
- **Intake limits and converter**: a source HTML page (season index, a season page read for its heading or its calendar, a PDF-list page) is read up to 2 MiB (2,097,152 bytes), and a source or stored PDF up to 25 MiB (26,214,400 bytes, the Worker's raw upload limit). A decimal `Content-Length` over the limit is refused before the body is read, and the delivered bytes are counted too, so a longer body with no length or a wrong one is refused at the first byte past the limit; exactly the limit passes. The refused stream is cancelled, nothing partial is kept, and the refusal is never retried (one attempt). The daily-budget `429` is still answered first and stays `deferred`. A page may hold at most 64 distinct season links per index, 512 distinct eligible PDF links per page and 2,048 distinct eligible PDFs across the pages of one pass (repeats after normalizing take no slot); the first link past a limit refuses the whole page, never a prefix. Outcomes: a refused index, heading page, PDF-list page, calendar page or link count stops the pass with one `failed`, one stderr line `Source intake stopped: <reason>` (`HTML response exceeds 2097152 bytes from <host>`, `Season links exceed 64 per index`, `PDF links exceed 512 per page`, `PDF links exceed 2048 per pass`), no PDF request, no candidate step, the summary line printed as usual and exit 1; calendar rows already acknowledged and the row total stay in it. A refused source PDF counts one `unsupported` (log line `Booklet refused`) and the pass goes on; a refused stored PDF counts one `failed` re-read and keeps its parser version. Neither leaves a temporary file or writes anything. Source errors name the host, the HTTP status and a fixed reason, never a full URL, query or redirect `Location`. `pdftotext` starts with no standard input and only `PATH` in its environment, and runs at most 120,000 ms from spawn through exit and both pipes closing (`CONVERTER_TIMEOUT_MS` in `ingest/index.ts`; `runIngest`'s `converterTimeoutMs` option exists for tests, there is no environment or command-line override). At the deadline the converter gets `SIGKILL` and the log says `pdftotext timed out after <ms> ms` with the booklet's SHA-256; each pass counts one `failed` for it, attempts no write, and a re-read keeps the older parser version. The extracted-text cap stays 8 MiB (8,388,608 bytes). The nightly's process-group kill at the run deadline is unchanged. The environment and deadline do not isolate the converter from files or network the host user can reach.
- **Season range**: a calendar season is accepted when its start year is from `FIRST_SEASON_START_YEAR` (1996) through the current season's start year plus one; a season starts at 00:00 UTC on 1 September (`seasonStartYearBounds` in `src/ingest/source-pages.ts`). In November 2026 that is 1996-1997 through 2027-2028; 2027-2028 became acceptable at 00:00 UTC on 1 September 2026 and was refused before it. The index expansion applies the range to slug years before it reads any page, to heading years after the fallback read, and to the archive list; an index with no season in range stops the run before any calendar request (`No season page in supported range <first> to <last>`). `PUT /api/ingest/calendar` answers `400 {"error":"Invalid season: start year outside supported range"}` for a well-formed season outside the range, before any database read or budget charge. Rows already stored for an out-of-range season are not touched.
- **Local command** (after running `bunx wrangler d1 migrations apply diveten --local --persist-to <dir>` and starting `wrangler dev --persist-to <dir>`):

  ```bash
  INGEST_TOKEN=m2-local-token bun run ingest --local --api-url http://127.0.0.1:8787 --season-index http://127.0.0.1:8791/competitions-resultats
  ```

- **Default sources and row budget**: `DEFAULT_SOURCE_PAGES` (`src/ingest/source-pages.ts`) is the Plongeon Québec results index `https://www.plongeon.qc.ca/competitions-resultats` and the two diving.ca result pages `https://diving.ca/international-and-national-event-results/` and `https://diving.ca/provincial-and-local-events/`. The CLI expands the index into its season pages: every same-host link whose path contains `saison`, with the season's start year taken from the slug digits (`/saison-20262027-copie` is 2026), else from the page's `<h1>` (`SAISON 2027-2028`). It keeps seasons whose start year is within the season range above (1996 through the current season's start year plus one, so 1996-1997 through 2027-2028 in November 2026), newest first, and reads those pages for PDFs; an index that lists none in range, or a failed fetch, stops the run. It adds the older season pages the index no longer links, `ARCHIVE_SEASON_PAGES` in `src/ingest/source-pages.ts` (2010-11 to 2021-22, each with its start year, resolved against the index's URL, kept only within the same range); the index's own page wins for a year. An archive page that answers 404 or 410 is skipped with a line on stderr; any other failure stops the run. The diving.ca pages list every season; links whose path or text names a year of 1996 or later are kept (95 links on 2026-11-16, counted once when both pages list them). New booklets are tried newest season first: a link on a season page takes that season's start year, any other link the newest year its path or text names, links naming none go last, and ties keep page order. A run over the default sources then fetches the `LISTED_BOOKLETS` not yet stored: booklets no page links, such as federation and club uploads and archived copies: the Ontario ones (`ONTARIO_BOOKLETS`, the only ones the deploy log reports on) first, then the other provinces' booklets, BC Diving's lists and workbooks, the seasons before 2010-11 and the archived lists, in that order. A listed address that answers 404 or 410 is skipped with a line on stderr. A listed web.archive.org copy that does not download because of a timeout, a network error, a 429 or a 5xx is counted `deferred`, not `failed`, and asked for again on the next run; one the archive refuses (another 4xx, or a redirect to another address) is logged and skipped. A listed booklet is not downloaded when the run has no rows left for it, and once a pass has spent 30 minutes downloading web.archive.org copies the rest are `deferred` without a request, so a slow archive cannot use up the nightly's 120 minutes. Seasons run 1 September to 31 August: a new booklet whose meet starts before `FIRST_SEASON_START_DATE` (1 September of `FIRST_SEASON_START_YEAR`, so 1996-09-01) is read but never uploaded or stored and counts as `outOfSeason` on the summary line, a key the nightly report does not show; a booklet with no date is kept. The calendar step: in the new-booklet pass, the CLI parses the newest season page into entries (title, section, dates, place, Sportity code, links) and sends them with `PUT /api/ingest/calendar`; the Worker replaces that season's rows only when the content hash changed. The calendar counts its acknowledged `rowsWritten` against `--max-rows`, and it needs room for `CALENDAR_ROW_CEILING = 500` rows: without it the step logs `"status":"deferred"` and waits for the next run. A page with zero entries, or a failed PUT, counts as one `failed` in the summary, so the CLI exits 1 and the nightly report and Healthchecks flag a layout change. `runIngest` writes at most `--max-rows` D1 rows a run (default `DAILY_INGEST_ROW_BUDGET = 1,000,000` in `src/ingest/budget.ts`, the Worker's daily limit; the nightly passes what is left of its UTC day, §11). Before each booklet it needs room for `BOOKLET_ROW_CEILING = 19,000` rows, rounded up from the largest booklet seen (18,400, the 2023 Junior National Diving Festival booklet): when the rows used so far plus 19,000 would pass `--max-rows`, that booklet and every later one count as `deferred`, before PDF text extraction or raw upload, and wait for the next run. Rows used are the Worker's acknowledged `rowsWritten` for each booklet. An answer that cannot prove its rows counts the full 19,000: a `skipped` answer (an earlier, unacknowledged request may have written them) and a POST whose answer was lost or never came (the transaction may have committed before the acknowledgement was lost). A write the Worker or Access refused before saving anything counts nothing: every attempt was answered with a status under 500. A refused name-pairing write stops the pairing, fails the run and is reported with `pairingRefused` on the summary line, not as a failed booklet. A failure before the POST costs nothing. Candidate writes are not counted against `--max-rows`, but they do count toward the Worker's daily limit; the CLI sends candidates in batches of at most 19,000 pairs (`CANDIDATE_PAIR_CEILING`). The final summary line carries the rows used as `rowsWritten`. With the ceiling, a 1,000,000-row run always fits at least 52 booklets; new English booklets measured 782 to 11,029 rows each; archive booklets 36 to 18,400 rows (the local backfills of 2026-11-16, 2014-15 included).

- **Re-reading stored booklets (the nightly's first pass)**: when `BOOKLET_PARSER_VERSION` (`src/ingest/booklet.ts`,
  now `1.12.0`) rises, stored files keep their older `parser_version` until they are re-read. A migration
  can also mark listed files for a re-read with no version rise (`0036` and `0037` do). The nightly
  runner re-reads them on its own (§11); by hand, the same pass is
  `INGEST_TOKEN=$(security find-generic-password -s diveten-ingest-token -w) bun run ingest --reread --api-url https://diveten.com`; once the API application uses Service Auth (§7), add `CF_ACCESS_CLIENT_ID=$(security find-generic-password -s diveten-access-client-id -w)` and `CF_ACCESS_CLIENT_SECRET=$(security find-generic-password -s diveten-access-client-secret -w)` next to `INGEST_TOKEN=$(…)`. Never type the production token on a command line. It reads each
  outdated file from `GET /api/ingest/raw/<sha256>`, checks its SHA-256, parses it and POSTs it with
  `reread: true`. It never opens a source page, never downloads from a source site and never uploads a
  stored file again. The server replaces a meet's result rows only when the stored version is older; an
  equal or newer version is a skip that writes nothing. Divers, aliases, clubs, hidden flags, merge
  decisions and publication are kept. A file whose results now equal another meet's merges into the older
  meet (the one fetched first), and the former URL redirects to it.
  A re-read takes the outdated files in hash order inside the same row budget (`--max-rows` works
  for both passes). Re-reading is complete when a pass shows `deferred 0` and `failed 0`. After
  migration `0005` empties the results tables, re-reads measured 6,673 and 9,680 rows on a local copy,
  and the reload of every booklet (about 52, about 300,000 rows) took about 4 nights at 90,000 rows a
  night under Workers Free. The 1.4.0 re-read of the 91 booklets on a local copy of the current season and the backfill
  wrote 82,798 rows: 11 booklets rewrote their results (largest 14,351 rows) and the rest only
  their parse record. The 1.5.0
  re-read of the same booklets on a local copy wrote 91 rows (none rewrote their results). The 1.6.0
  re-read of the 286 booklets on a local copy of the backfilled archive wrote 10,656 rows in 1 night:
  2 booklets rewrote their results (the larger 5,514 rows) and the rest only their parse record. The
  1.7.0 re-read of the same 286 booklets wrote 53,862 rows in 1 night: 5 booklets rewrote their
  results and the rest only their parse record. The 1.10.0 re-read of the 304 booklets on a local copy of the archive
  wrote 323 rows: no booklet rewrote its results; each wrote its parse record and the 19 meets dated
  by print stamps also their flag. The 1.11.0 re-read of the same 304 booklets wrote 2,390 rows: one
  booklet rewrote its results (2,087 rows) and the rest only their parse record. The 1.12.0 re-read
  of the same 304 booklets wrote 6,341 rows: three booklets rewrote their results (4,954, 664 and 422
  rows) and the rest only their parse record. Each of those writes
  also writes one `results_change` row, outside these counts; the next admin Meets load that
  rebuilds deletes them (one per booklet stored or re-read, not counted in the nightly's budget). A hand run
  is not counted in the nightly's saved state, and the runner does not know about it, yet it charges the same
  Worker counter as every other ingest client, so a hand run can meet the Worker's 429 even when the nightly's
  state shows room; a manual `/schedule run` only gets what is left of the nightly's UTC-day budget. If D1 refuses writes, the run reports failed,
  nothing half-written is kept (each booklet is one
  batch), and the next night retries. Each booklet's stdout line carries `operation`, `rowsWritten` (D1 `meta.rows_written`) and
  `elapsedSeconds`; a `candidates` line reports the reconciliation writes. If a POST for a file that was
  outdated comes back `skipped`, its `rowsWritten` is `null`: that answer cannot prove an earlier
  request (whose acknowledgement was lost) wrote nothing, so never read it as zero. The final summary keeps
  the six counters of the nightly. Candidate reconciliation also runs after an uncertain booklet POST (a
  lost or `skipped` answer may hide a committed write), and a re-read that attempted no booklet POST, or
  an invocation where every file is already current, sends no candidate request. A pass ended by 3 failed
  writes in a row (above) sends none either.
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
   - Pin poppler (`brew pin poppler`) matching `.poppler-version` (`26.10`); next pin review 2026-12-23. A major.minor mismatch fails before ingest and reports observed vs required versions; never update `.poppler-version` without re-running parser reference checks.
   - Rotate `INGEST_TOKEN` across Keychain item `diveten-ingest-token` and the Cloudflare Worker secret following the single-generation procedure and order in §6 (both receive the exact same value), and store `diveten-hc-ingest-url` in Keychain (§8). Store the two Cloudflare Access service-token items `diveten-access-client-id` and `diveten-access-client-secret` as in §7 (its service-token subsection); both or neither must exist. The setup in §6 and §8 uses `security add-generic-password`, which trusts `security` to read the items it creates. With that setup, the nightly read and the hand re-read in §10 run without a Keychain prompt. Any process in the same macOS account can read the items the same way. Security finding #78 tracks separating the Actions runner into its own macOS account. If macOS prompts for access to any of these items, choose **Allow**, never **Always Allow**, and tell the team.
   - Update Healthchecks `diveten-ingest` to **05:00 local time** with a **3-hour grace**.
   - After the parser 1.3.0 merge, before the next nightly run: `git -C /Users/Shared/01dev/724diveten-nightly fetch origin && git -C /Users/Shared/01dev/724diveten-nightly checkout --detach origin/main`. A run loads `scripts/nightly.ts` before it updates the clone, so without this the first run after the merge is still the old runner: it skips the re-read and gives new booklets the whole day. For the same reason, a budget change applies from the second run after its merge.
   - Runner cutover for the intake and report hardening: the first scheduled invocation that checks out the merged `origin/main` runs the new ingest command, but `scripts/nightly.ts` is already loaded, so that invocation (and a same-day retry) still has the old report formatter and launch environment; the new ones apply from the following invocation. During that one invocation, an ingest pass that exits nonzero with no summary, or with `failed: 0`, can still put its standard error, including source URLs, in the chat report. No manual run is needed.
   - Run `/schedule run diveten-nightly` once in the pinned chat after deploy.
3. **Schedule rules, manual trigger, and limits**:
   - `bun scripts/nightly.ts --schedule` checks eligibility, claims `run.lock` exclusively, spawns a detached `--run` child, hands off the lock atomically to the child's PID, and exits within 5 seconds with one stdout line (`started <run-id> log=<absolute-path>`, `skipped <reason>`, or `failed <safe error>`).
   - Clock triggers use the OS local calendar date and hour: skip before 05:00 local time; run once per local day on success (the daytime run below comes on top); retry failed runs on subsequent hourly ticks up to 3 attempts per local day (never twice in the same local hour). Skipped ticks consume no budget and send no report.
   - **Daytime run**: the same hourly command starts one more run a local day in the hours 14:00 to 16:00, once the morning is over (it succeeded, or used its 3 attempts). It is skipped (`skipped nothing left to load`) when the last run's new-booklet pass left nothing `deferred`. It takes the same steps with the same publish rules, on what the UTC day's row budget still holds, writes its own log (`Started daytime run=…`) and reports to the chat. It does not ping Healthchecks, which watches the morning run, and it leaves the morning's attempts and success as they are. It ends before 00:00 UTC (19:00 Eastern standard time), and the lock a crashed daytime run leaves is removed once it is 6 hours old.
   - `/schedule run diveten-nightly` sets `CHAT_SCHEDULE_TRIGGER=manual` and starts immediately regardless of 05:00, earlier success today, same-hour suppression, or the 3-attempt cap, while still respecting a held `run.lock` (`skipped run in progress`). The chat displays the one-line answer. A manual run that starts before 05:00 uses none of the day's 3 attempts and does not count as the day's success, so the 05:00 scheduled run still runs, pings Healthchecks and reports; its rows still count toward the day's row budget.
   - Hard run limit is 120 minutes for the whole run, both ingest passes included (119m30s work budget, 30s cleanup reserve for process-group termination, Healthchecks `/fail`, reporting, and lock/state finalization). Cancellation force-terminates command descendants immediately before releasing the run lock; no child-process grace period is provided.
   - **Time for the publish step**: the nightly passes the new-booklet pass `--max-seconds`, what is left of the work budget less 15 minutes; without the flag the pass takes 30 minutes (`DEFAULT_MAX_SECONDS`), which fits a run started from a checkout with the earlier 45-minute limit. After that many seconds the pass starts no booklet listed outside Ontario and no database meet, drops a database meet it is reading, counts them `deferred` and goes on to reconciliation, so the publish step still runs. The booklets on the source pages and the listed Ontario booklets are not limited.
   - **Rows for database meets**: the booklets listed outside Ontario leave 6,000 rows of the day free for each database meet the run has still to read (`DPC_MEET_ROWS`, at most 45 meets), so the listed backlog cannot use up the day before the database. The source pages' booklets and the listed Ontario booklets are not limited by this.
   - **Daily row budget**: each run first runs the re-read pass, `bun run ingest --reread --max-rows <left>`, then the new-booklet pass, `bun run ingest --max-rows <left>`, with the same environment. Re-reads go first so that after a reload migration the published meets come back on the first nights, before new, unpublished booklets use the day's writes. The new-booklet pass runs whenever the re-read pass printed its summary, even with failed re-reads: the budget already charged them, so one bad stored file must not block new results. It is skipped only when the re-read pass printed no summary (that pass spent the rest of the day) or hit the run deadline or a signal. When both passes fail, the re-read's failure is the stage the report names. Failed booklets in either pass still make the run `failed` and ping Healthchecks `/fail`. Both share one budget, `DAILY_INGEST_ROW_BUDGET = 1,000,000` D1 rows per **UTC** day (`src/ingest/budget.ts`; it resets at 00:00 UTC; admin and log writes are not counted, and candidate writes count only against the Worker's limit below), and `<left>` is what the pass's UTC day has not used yet, so new booklets get what the re-reads left. `state.json` keeps `budgetUtcDate` (`YYYY-MM-DD`) and `rowsWrittenToday`; a state saved by the old runner with a `rereadUtcDate` of today counts the whole day as spent, since that runner may have re-read up to 88,221 rows; they survive the local-day reset, and every later run the same UTC day (an hourly retry or `/schedule run`) starts from what is left. The runner reads the UTC date again before and after each pass: a pass that starts before 00:00 UTC and ends after it counts all its rows for the new day, since it may have written them all after midnight, and the next pass gets the new day's rest. While a pass runs, the state counts the whole budget as spent on the UTC day of the run's 120-minute deadline, so a crash never lets a later run write more that day, even past 00:00 UTC; a `budgetUtcDate` later than today counts today as spent too and stays until its day. When the pass ends, it adds that pass's `rowsWritten` (uncertain booklets at their 19,000-row ceiling) and saves the state before any failure is reported. A pass that ends without a summary may have written rows it cannot count and spends the rest of the UTC day. The run log holds both passes (`reread stdout:`, then `ingest stdout:`) and a `pass started` line with the rows each pass got. The Worker enforces the same 1,000,000 rows per UTC day for every ingest client, the nightly and hand runs alike: once today's counter (`ingest_write_budget`) reaches 1,000,000 it answers `POST /api/ingest`, `PUT /api/ingest/calendar`, `POST /api/ingest/candidates` and `POST /api/ingest/merges` with `429 {"code":"ingest_daily_write_budget"}` and writes nothing; an unchanged calendar or an already stored booklet is still answered `200` first. The nightly's saved state tracks only its own runs, so a hand run or another client can fill the Worker's day while the state still shows room. On that coded 429 the CLI stops mutating for the rest of the pass: the refused booklet and every later one count as `deferred` (never `failed`, and no rows are charged), nothing more is downloaded from the Worker, uploaded or sent, a refused calendar logs `"status":"deferred"`, and the candidate step logs `"status":"deferred"` with the rows written so far. Candidates go out in batches of at most 19,000 pairs. The pass summary carries `workerBudgetRefused` and `workerDeferredBooklets`. Per-request ceilings: one booklet request may plan at most 50,000 table rows (`INGEST_REQUEST_ROW_CEILING`, answered `413 ingest_request_row_ceiling`) and one candidate request at most 19,000 pairs (`413 ingest_candidate_pair_ceiling`).
   - **Publish step**: after the new-booklet pass, and also after a failed booklet, the run calls `POST /api/ingest/publish` once. The Worker publishes every stored, unpublished meet that starts on or after 2026-08-15 (on any date from 2010-09-01 on for a province listed in `PROVINCES_PUBLIC`, Quebec aside; a meet that starts before 2010-09-01 is never published by this step, in any province), is parsed (`results_fingerprint` set), has at least one event and passes every check and parse-problem count of the admin Meets list (the "Clean" badge), through the same SQL as the bulk publish in `/admin`, at most 100 meets per batch and one data version bump per batch. The first run after the deploy therefore covers every stored fall 2026 meet. It never unpublishes, never touches a Quebec or unlisted-province meet before 2026-08-15, any meet read from the results database, any meet with no start date, a second copy that a data fix unpublished, a meet unpublished in `/admin` or a second copy of it (another file sharing more than half of the results, same diver and total), and never changes hiding; it sends no notice. The report reads `<n> published, <m> held (<reasons>)`, then `; <k> fall 2026 meets already published` (the published meets of fall 2026 the step left as they are; left out when none), then `; <j> left alone (<reasons>)` (the five most frequent reasons of each list, such as `noVenue 2` and `starts before 2026-08-15 38`, then `+<n> more`; the last clause is left out when no meet is left alone), the run log names each meet the run published (`Published <slug> (<meet name>)`, also when the call was retried, from `publish/last-run.json` in R2), lists each held meet with its reasons and adds one `Left alone:` line, and held meets never fail the run. A `Stored rows:` line counts, with no names, the public meets a person had unpublished and the province-split records whose stored sex differs from their results; `unverified` there means the counts were missing or could not be read, which does not fail the run. The step changes only `meet.published` and the data version in D1: the admin checks copy in R2 may be refreshed, but the change log rows are kept for the next admin load. A failed call (HTTP error, timeout, malformed reply) fails the run at the stage `publish`.
   - **Status page**: /admin/status shows each of the last 14 UTC days as the Worker received them (passes, booklets, calendar, errors, rows written) and today's enforcement counter against the Worker's 1,000,000 daily limit (`ingest_write_budget`, the rows the Worker charged to today; the day rows stay the audit history). A day with no request means the run never reached the Worker; the run log and Healthchecks say why. A pass is counted at its first state read: the ingest CLI marks its second read of a pass (before duplicate candidates) with the header x-diveten-ingest-step: reconcile, and the first nightly after a merge already runs the new CLI, because the runner checks out origin/main before it starts the ingest passes.
4. **Reports and recovery**:
   - Reports post via `bun /Users/Shared/01dev/omp-sessions/report.ts --session <sessionId> --job diveten-nightly --outcome <ok|update|failed> --summary <words> --details <absolute-run-log>`. `failed` wins on any stage error, nonzero exit of either ingest pass, `failed > 0` in either pass, booklets that are not a PDF above 10% of a pass's booklets (`notPdf` against stored, skipped, unsupported, deferred, failed and not-a-PDF booklets together), missing summary, timeout, or failed ping/reporter; otherwise `update` when `ingested > 0 || deferred > 0` in the new-booklet pass or the re-read pass re-read anything or the publish step published a meet, else `ok`. Summaries report all six counts of the new-booklet pass in words (`<n> stored; <n> skipped; <n> unsupported; <n> deferred; <n> failed; <n> candidate pairs added`, with `<n> not a PDF;` between `<n> unsupported;` and `<n> deferred;` when a booklet link answered with something other than a PDF, such as a bot-check web page: its body does not start with `%PDF-`, so the pass neither reads nor uploads it, logs its URL, HTTP status, content type and first 64 bytes, and still succeeds unless the 10% bound is passed), then, when the re-read pass ran, `; re-read <n>, <m> still outdated` (`<n>` is its `ingested`, `<m>` its `deferred + failed`, since a failed re-read keeps its old parser version; `, <k> failed` is added when a re-read failed), then `; <n> published, <m> held (<reasons>)` (the publish step's counts; no parenthesis when nothing is held), `; <k> fall 2026 meets already published` (left out when none) and `; <j> left alone (<reasons>)` (the meets it never touches: before 2026-08-15, with no start date, read from the results database, a second copy, or unpublished by you; left out when none), then `; <rows> rows written today of 1,000,000` (the UTC day's `rowsWrittenToday` after this run), plus each newly stored booklet's SHA-256 and problem count. Example: `2 stored; 26 skipped; 0 unsupported; 0 deferred; 0 failed; 0 candidate pairs added; re-read 3, 20 still outdated; 50,000 rows written today of 1,000,000.`
   - **Fixed report wording**: chat reports carry no free text. A stage failure reads `Nightly failed at <stage>. See run log.` followed by the counts and booklet hashes that are known; `<stage>` is one of `secrets`, `git-status`, `git-fetch`, `git-checkout`, `install`, `poppler`, `health`, `healthchecks-start`, `healthchecks-success`, `healthchecks-fail`, `reread`, `ingest`, `publish`, `state`, `signal`, `deadline`, `cleanup`, `runner`, and any other stage, or none, reads `runner`. Counts must be nonnegative safe integers (a summary with another value counts as missing, an unsafe daily total or sum is left out), a booklet record needs a 64-character lowercase hexadecimal hash, at most the first 32 valid records are listed and the rest are counted as `; <n> more` inside the `New booklets:` sentence. The foreground failure line is `failed at <stage> log=<absolute-run-log>`. Error messages, standard error and source URLs stay in the private run log (`--details`, the absolute log path). The ingest passes get a fresh environment of `PATH`, `HOME`, `TMPDIR`, `LANG` and `LC_ALL` (when set), plus `INGEST_TOKEN` and, in production, `INGEST_API_URL` and, when both Keychain items are stored, `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`; the `pdftotext -v` check gets only `PATH` (default `/usr/bin:/bin`).
   - **Worker daily limit in the report**: when the Worker refused a pass for its daily limit, the summary adds `; Worker daily write limit reached; <n> booklets deferred` once for both passes (`<n>` sums only the booklets deferred because the Worker was full, not those deferred by the run's own allowance). A run whose only unusual result is that refusal reports `update` and still pings Healthchecks success, since a refusal is a deferral and never a failure; an unrelated failure keeps its usual precedence.
   - Handled interrupt or termination signals (SIGINT/SIGTERM) remain failed attempts through reporting and release the owned lock after stopping command descendants. A termination signal received during final-state persistence is also failed, corrects an already-delivered success through the bounded failure pass, and persists a failed current result before owned-lock release when the state path is writable. A failed final-state save fails the run, names the state error in its log, stdout, and correction report, pings Healthchecks `/fail`, releases the lock, and leaves the faulted state path untouched; repair the filesystem cause without deleting state or resetting the attempt cap. Hard crashes still require confirming the recorded PID and any child processes are gone before removing a stale `run.lock`. Never delete a live lock or reset `state.json` to bypass the daily attempt cap.
   - For isolated testing, `bun scripts/nightly.ts --local` reads `$HOME/.config/diveten-nightly/config.json` requiring a `local` object (`apiUrl`, `sourcePages`, `ingestToken`, `healthchecksUrl`, `reportCommand`), enforces loopback HTTP URLs, ignores production env vars/Keychain, and passes `--local` to both ingest passes (the re-read pass gets no `--source-page`). Production mode rejects any config containing `local`.

## 12. Admin decisions

Access the owner-only admin interface across five pages under `https://diveten.com`:

- **Compétitions / Meets** (`/admin`, also `/admin/`): publish or unpublish stored meets one at a time or up to 100 at once (filter by status and season, tick rows or paste a list of slugs), and edit a meet's name, venue, city, dates and level; a meet whose checks name divers, clubs, duplicates, events, results or twin meets has a Voir le détail / Show details button that lists them.
- **Doublons / Duplicates** (`/admin/matches`): review, merge, or reject open duplicate-diver candidates, and undo any diver merge, automatic ones included. At the top, while some are open, are the pairs the import would have merged, with their number; then the merges; then the other waiting pairs. Each of the two lists of pairs shows at most 200 (the newest the import left; the most similar of the others) and counts them all; the next ones appear as these are decided. Each candidate and each merge shows both sides with their names, clubs and age groups with years; a candidate also shows each diver's latest meet, a merge its time. Doubtful ones come first with the reason: first or family names that differ by more than spelling (accents, hyphens, apostrophes, doubled letters and reversed order are spelling), different clubs, or age groups that fit no one birth year. The merges are then newest first; the import's waiting pairs stay ahead of the others, which go by similarity. When an action is refused, for example a candidate already merged in another tab, the page says why in its language and reloads the list. Opening `/admin/matches?candidate=<id>` scrolls to that duplicate and outlines it, or says it is no longer open.
- **Clubs** (`/admin/clubs`): merge a source club into a target club, and rename a club. Opening `/admin/clubs?club=<id>` scrolls to that club and outlines it, or says it no longer exists.
- **Plongeurs / Divers** (`/admin/divers`): search divers, rename a diver, hide or unhide a diver, and merge a diver into another (Fusionner dans… / Merge into…).
- **État / Status** (`/admin/status`): the last 14 UTC days of ingest requests as the Worker received them, today's enforcement counter against the Worker's daily limit of 1,000,000 rows (the counter, not the audit total of the day rows), when the calendar last changed and was last checked, each booklet's parse problems, and each athlete a re-read hid, with Keep hidden and Unhide buttons.

On desktop screens (`1280 px` and wider), a sticky `240 px` left sidebar lists the five pages, `View results` (`/meets`), and an account footer with the signed-in email, FR/EN switch, and **Sign out** (`/cdn-cgi/access/logout`). On phone widths (`< 640 px`), the sticky top bar holds only the menu button and `DiveTen Admin`; the menu button opens a left drawer holding the five pages, `View results`, the FR/EN switch, and **Sign out**. On tablet widths (`640–1279 px`), all five page links stay visible as tabs beside the brand in the sticky top bar, and the menu button opens the same drawer.

- **Merge candidate**: Generated when two distinct diver aliases have distance 1 (1 insertion,
  deletion, or substitution), same F/M sex, and the same canonical club. Transpositions count as 2 edits.
  A second rule, across all files and clubs, pairs a name printed without a comma with another
  diver's `LAST, First` name at any word break (in place or turned around), score 1, unless one
  diver is F and the other M; a pair both rules find keeps its one-edit score.
  An import merges no diver records: each pair it would have merged waits at the top of Duplicates,
  scored 0.71; a same-name pair it doubts waits further down, scored 0.7.
  Only the repository variable `DIVETEN_AUTO_MERGE` set to `on`, followed by a deploy, lets an
  import merge on its own; unset or `off` it does not. With it `on`, name variants (a reversed
  `GIVEN, FAMILY`, `19+` in the name) merge only when one of the two names is new, and a broken
  accent still waits in Duplicates. To take up the variants already
  stored, first read the list. Make it from a copy of the database, under the ignored `temp/`
  folder because it names athletes: `bunx wrangler d1 export diveten --remote --output
  temp/diveten.sql`, `sqlite3 temp/diveten.sqlite < temp/diveten.sql`, then
  `bun scripts/one-athlete-dry-run.ts temp/diveten.sqlite temp/merge-dry-run.md`. Note a restore
  point (`bunx wrangler d1 time-travel info diveten`), then run the ingest once with
  `--merge-existing-names`. That run merges only while the switch is `on`; otherwise it lists the
  pairs in Duplicates, and no later import merges a listed pair.
  A third rule, French names, pairs two divers with the same French name (listed in Duplicates, or
  merged and undoable there while the switch is `on`) and proposes two divers one edit apart in any
  meets, same F/M sex, scored 0.6 to 1; see `docs/ARCHITECTURE.md`.
- **Merge action**: Atomically moves all aliases and entry links to the selected retained diver,
  unions hidden flags, and deletes the source identity. Auto-closes other open candidates between the pair.
  A hand merge from Divers (`POST /admin/api/divers/<id>/merge` with `keepDiverId`) does the same;
  it refuses the same diver twice (400) and two divers who share a synchro or team entry (409
  `divers_share_entry`).
- **Conflict and retry semantics**: Retrying a completed merge returns 200 only if both aliases currently resolve to the requested `keepDiverId`. A retry with a discarded, unrelated, or stale diver ID returns 409 Conflict. Concurrent opposite merge choices resolve with one winner (200) and one conflict (409); identical concurrent choices both return 200 with a single committed resolution.
  A hand merge retried after it succeeded answers 409 `changed`, because the discarded diver no longer exists.
- **Reject action**: Marks candidate `rejected`. Preserved across all future nightly ingestion runs.
- **Hide diver**: Idempotently sets `hidden = 1` for a diver. The public view excludes hidden divers. It also clears `hidden_by_reread`.
- **Publish a meet**: New meets arrive with `published = 0` and remain hidden from the results pages until published. The nightly publishes by itself every meet that starts on or after 2026-08-15 once it is complete and passes the checks below (the nightly's publish step); and, on any date from 2010-09-01 on, every such meet of a province other than Quebec that `PROVINCES_PUBLIC` lists; a meet read from the results database, any meet that starts before 2010-09-01, any other meet before 2026-08-15, a meet with no start date and a meet that fails a check wait for you to publish it here. A meet you unpublish here stays unpublished: it is recorded in `data_fix_log` (`fix` `owner`, `kind` `hide`), and neither an import nor the nightly publishes it again, nor a second copy of it under another file, until you publish it here. On Compétitions / Meets (`/admin`), each stored meet lists its source, dates, event/dive/problem counts, a Checks badge, status, and a Publish / Unpublish toggle (`POST /admin/api/meets/<slug>/publish`). The Checks column says "Clean" or "N to review" and lists each failing check (events with no results, standings-only events, totals not matching the dives, results with no club, no start date, venue repeating the name, results whose diver name is not written "LAST, First", divers under two clubs, clubs seen in no other meet, open duplicate candidates with both names in the meet, divers in women's and men's events, events with a diver entered twice, no venue, another meet with the same name and start date, a start date taken from the results pages' print date, events printed in the booklet but not imported (each counted once per title), parse problems; team events are left out of the diver and club checks); `GET /admin/api/meets` returns the counts as `checks`. Filters for status (all, published, unpublished), season (September to August, or no date) and checks (all, clean, to review) stay in the URL (`status`, `season`, `checks`); on phones they sit under **Filtres et tri / Filters and sort**, which shows how many are set. Ticking rows, **Select all shown**, or **Select from list** (paste any text holding meet slugs, such as a review's pass list; it clears the filters, `checks` included) selects up to 100 meets; the bar at the bottom, shown while at least one meet is selected, publishes or unpublishes them after an inline confirmation (`POST /admin/api/meets/publish` with `{ "slugs": [...], "published": true | false }`, answering `{ "changed", "notFound" }`; a meet already in the asked state counts in neither).
  The checks that read results are kept as a stored copy. After a write that changes results, divers, clubs or duplicate candidates, the next load recomputes only the meets that write touched (every meet when the change log misses a write, the copy is more than 1,000 writes behind, or the writes reach more than half the meets); publishing, unpublishing and editing a meet show at once without a rebuild.
  Voir le détail / Show details opens a dialog that reads `GET /admin/api/meets/<slug>/checks` live: the divers, clubs, duplicates, events, results, twin meets and parse problems behind each check (the four checks about the meet itself have no list), linked to Plongeurs (`?q=<diver id>`), Clubs (`?club=<id>`), Doublons (`?candidate=<id>`) and, for a twin, the Meets list filtered to it.
- **Edit a meet**: Modifier / Edit on a meet's row opens a form (`POST /admin/api/meets/<slug>/edit`).
  - The name is required.
  - Give both dates or neither; the start comes on or before the end.
  - The level is regional, provincial, national, international, or not set.

  The row shows Modifiée / Edited once a save changes the name, the venue or a date; a save that
  changes nothing, or only the level or city, leaves the row as it was. Any save also clears
  the print-date check: the team has confirmed or entered the real date. On a meet that had that
  check, the save marks the row Modifiée / Edited, so re-reads keep the confirmed dates. A re-read of an edited
  meet's booklet keeps its name, venue and dates and still replaces its results. When a re-read
  merges two meets, the kept meet takes the edited one's values.
- **Rename**: a diver (`POST /admin/api/divers/<id>/rename`) or a club (`POST /admin/api/clubs/<id>/rename`), 1 to 120 characters. Ingest never rewrites these names, so a rename stays.
- **Unhide diver**: sets `hidden = 0` (`POST /admin/api/divers/<id>/unhide`). It also clears `hidden_by_reread`.
- **Undo a merge**: Duplicates lists every diver merge, from candidates or by hand. Undo
  (`POST /admin/api/merges/<id>/undo`):
  - brings the merged diver back with its name, sex, hidden flag, aliases and results, those a
    province split moved since (migration `0023`) included unless their record was merged elsewhere;
  - restores the kept diver's sex and hidden flag;
  - reopens the candidates the merge closed.

  Undo answers 409 once a later merge involves either diver, and the page says to undo that one
  first. Merges made before migration `0007` cannot be undone.

## 10. Open without sign-in

Off by default, and opened only on the owner's decision. Open, anyone reads the published results,
with divers' names and clubs, without signing in; `/admin`, `/api/health` and `/api/ingest*` stay
behind Access. What the switch changes is in [ARCHITECTURE.md](ARCHITECTURE.md). Open, the owner
reads as anyone else on the site and in the app, because Access no longer names them there: Quebec
only until `DIVETEN_PROVINCES_PUBLIC` opens them. `/admin` shows everything as before.

**Open:**

1. Turn the switch on and deploy. Nothing changes for readers while Access is in front, except the
   text of `/privacy` and `/support`, so do step 2 right after.

   ```bash
   gh variable set DIVETEN_OPEN --body on -R DenIrkhin/diveten
   gh workflow run deploy.yml -R DenIrkhin/diveten
   ```

2. Zero Trust → Access controls → Applications → `DiveTen` → replace the destination `diveten.com`
   (the whole host) with the two paths `diveten.com/api/v1/app-sign-in/start` and
   `diveten.com/api/v1/app-sign-in`, and save. Keep the application itself, so its Audience tag
   stays. The two paths keep sign-in working for app versions already installed (1.0.3 uses the
   second one; drop it once `DIVETEN_LEGACY_APP_SIGNIN` is `off`).

Check, logged out: `https://diveten.com/meets` answers `200`, `/admin` still redirects to the
Access login, and `GET /api/ingest/state` is still refused.

**Close:** put `diveten.com` back as a destination of `DiveTen`. It takes effect at once, with no
deploy. Then set the variable to `off` and run the deploy, so `/privacy` and `/support` describe
the sign-in again.

The App Store description and review notes mention the sign-in: update them when opening.
