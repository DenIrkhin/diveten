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

Ingestion endpoints (`/api/ingest`, `/api/ingest/state`, `/api/ingest/candidates`) require
`Authorization: Bearer <INGEST_TOKEN>`. Generate a strong random token (at least 32 bytes)
and configure it in both locations from the exact same value:

1. Worker secret on Cloudflare:

   ```bash
   bunx wrangler secret put INGEST_TOKEN
   ```

2. GitHub Actions repository secret:

   ```bash
   gh secret set DIVETEN_INGEST_TOKEN -R DenIrkhin/diveten
   ```

Check: `bunx wrangler secret list` displays `INGEST_TOKEN`; `gh secret list -R DenIrkhin/diveten`
displays `DIVETEN_INGEST_TOKEN`.

## 7. Cloudflare Access for the whole site

The whole prototype site sits behind Cloudflare Access, while `/api/health` and `/api/ingest*` remain reachable to the nightly ingest workflow via a dedicated Bypass application. The Worker verifies the Access JWT (`Cf-Access-Jwt-Assertion`, RS256) on every page and asset, and restricts `/admin*` to `OWNER_EMAIL` (returning `403` to other signed-in viewers).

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

The nightly ingestion workflow requires Healthchecks.io monitoring to succeed. The `DIVETEN_HC_INGEST_URL` repository secret is validated before health checks or ingestion run; missing monitoring configuration or failed notification pings fail the job.

1. Create check `diveten-ingest` on Healthchecks.io:
   - Period: 86400 seconds (1 day)
   - Grace time: 7200 seconds (2 hours)
   - Connected channel: Owner Telegram notifications
2. Add secret to GitHub:

   ```bash
   gh secret set DIVETEN_HC_INGEST_URL -R DenIrkhin/diveten
   ```

## 9. Migration and deployment order

Migrations live in `db/migrations/*.sql` and are applied before running code:

- **Local development / CI**:
  `bunx wrangler d1 migrations apply diveten --local`
  Applies migrations to local D1 SQLite before `bun test` runs.
- **Production deploy**:
  `deploy.yml` applies remote migrations (`--remote`) before running
  `wrangler deploy`. If a migration fails, deployment halts. Deployments do not cancel in-progress runs.

## 10. Ingest semantics and limits

- **Immutable sources**: A PDF's lowercase SHA-256 is its unique identifier and `source_file.id`.
  Re-ingesting an existing hash returns `{ "status": "skipped" }` with no database modifications.
  A modified PDF or reprint with a new hash is a separate source.
- **Provenance & divergent entries**: Original raw PDFs are uploaded to private bucket
  `diveten-raw/iss_booklet/<sha256>.pdf` before calling `/api/ingest`. Different printed results
  for the same diver in an event both survive with their respective line numbers and scores.
- **Batch limits**: Maximum envelope size is 8 MiB and prepared statements are capped at 40 statements
  per batch. Large tables use compact JSON parameterization with `json_each` chunks under 256 KiB.
  Both `/api/ingest` and `/api/ingest/candidates` return 413 Payload Too Large when an envelope exceeds
  8 MiB (enforced with or without Content-Length), when a prepared batch exceeds 40 statements, or when
  an indivisible row exceeds the 256 KiB JSON parameter bound.
- **Acquisition modes**: The API endpoint (`--api-url`, default `https://diveten.i-den.click`) is the separately configured DiveTen origin. Production API requests require HTTPS, while local mode (`--local`) requires HTTP loopback (`127.0.0.1` or `localhost`). All API requests reject redirects (`redirect: "error"`); any redirect fails the run immediately to prevent cross-origin data exposure or protocol downgrades. Publisher acquisition is governed separately: production source pages, discovered PDFs, and source redirects are restricted to approved publisher hosts (`plongeon.qc.ca`, `diving.ca`) and must use HTTPS. One exception: a booklet download may follow a redirect from an approved host to Squarespace's file host `static1.squarespace.com`, because every Plongeon Québec booklet link (`/s/<file>.pdf`) answers with a redirect there. That host is never accepted as a source page, a discovered PDF link or a first request, and a source page may not redirect to it. Source redirects remain bounded (up to 5 redirects) and allowlisted. Relative PDF links in source pages are resolved against the final fetched page URL after following redirects. Discovered HTTP PDF links on approved hosts are upgraded to HTTPS and stripped of fragments before deduplication. In local mode, at least one `--source-page` is required, and all source page and PDF link targets must be HTTP loopback (`127.0.0.1` or `localhost`).
- **Parser diagnostics**: Discrepancies or unrecognized lines are preserved in `source_file.problems`. Newly parsed booklets with problems output an anonymized diagnostic record to stderr (`{sha256, problems, lines}`) without diver names or reasons. Existing-hash skips do not reparse.
- **Local command**:

  ```bash
  INGEST_TOKEN=m2-local-token bun run ingest --local --api-url http://127.0.0.1:8787 --source-page http://127.0.0.1:8791/season --persist-to <dir>
  ```

- **Nightly workflow**: Runs at 08:23 UTC via `.github/workflows/ingest.yml`.
- **Default source and per-run cap**: `DEFAULT_SOURCE_PAGES` defaults to `https://www.plongeon.qc.ca/saison-2025-2026` until R2–R4 add diving.ca pages back. `runIngest` caps new booklets at `MAX_NEW_BOOKLETS_PER_RUN = 5` per run to stay inside Workers Free's 100,000 D1 row writes per day; once five new booklets are ingested in a run, additional unseen PDFs are counted as `deferred` before PDF text extraction or R2 upload and wait for the next night.

## 11. Admin decisions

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
