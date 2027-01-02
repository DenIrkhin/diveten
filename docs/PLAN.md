# DiveTen — plan

Setup, infrastructure and app layout for the first version, in milestones. The reasons behind each
choice are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Goal and how the project runs

The goal, set by Den on 2026-11-14:

1. A fully functional DiveTen web app.
2. A fully functional admin site.
3. A native SwiftUI iOS app published on the App Store.

**Standing rule: the project runs autonomously until the goal is done.** This holds across chats,
handovers and compactions. Work runs as `/ultra-cycle` cycles queued back to back in the DiveTen
chat. When a cycle ends, the next one starts without asking Den what is next. A pull request merges
when CI (`ci`, `biome`) and the Claude review are green with no red finding; Den gives no "go". A
pull request that merges or splits divers' records, or makes the import merge more of them, is the
exception: it waits for his yes to the list. Den gets one line per merge.

Den is asked only for steps that only he can take, each as one short question, while all unblocked
work goes on:

- money, such as Workers Paid for M4;
- Apple Developer and App Store Connect sign-ins, and signing certificates;
- the App Store submission and the public release;
- DNS or registrar changes, and Cloudflare dashboard changes;
- a yes to the list of divers' records to merge or split.

Milestones, in order (each one or more cycles, with a brief in `temp/ultra-cycle/<slug>/brief.md`):

| # | Milestone | Done when |
|---|---|---|
| 1 | Season calendar and M3 follow-ups (`diveten-season-calendar`), done | The 2026-27 calendar shows in a fifth tab; the nightly reads every season page from 2025-26 on, found from the results index. |
| 2 | Past seasons (`diveten-past-seasons`), done | The 2024-25 and 2023-24 booklets from Plongeon Québec and diving.ca are stored, unpublished, within the daily write limit. |
| 3 | Parser fixes from the past-seasons census (`diveten-census-parse`), done with parser 1.4.0 | Every ISS booklet the census lists is read, or listed with its reason. |
| 4 | M7, the API for the iOS app (`diveten-api-v1`), done | See [M7](#m7--the-api-for-the-ios-app). |
| 5 | M8 parts 1–3, the SwiftUI app's screens (`diveten-ios-kit`, `diveten-ios-app-shell`, `diveten-ios-screens`), done | See [M8](#m8--the-swiftui-ios-app). |
| 6 | M6 part 1, admin edits (`diveten-admin-edits`), done | Meet edits, diver and club renames, unhide and merge undo work in `/admin`. |
| 7 | M6 part 2, the admin status page (`diveten-admin-status`), done | See [M6](#m6--the-admin-site-complete). After it M6 is done. |
| 8 | M5 part 1, the web app complete (`diveten-web-complete`), done | See [M5](#m5--the-web-app-complete). |
| 9 | M8 part 4, App Store readiness with no owner step (`diveten-ios-release-prep`), done | The app has its icon, privacy manifest and version numbers, and CI builds an unsigned release archive. |
| 10 | M8 part 5, TestFlight (`diveten-testflight`), done | Every merge that changes the app uploads a build to TestFlight; internal testers get it automatically, the external group after Apple's beta review. |
| 11 | Archive seasons (`diveten-archive-seasons`), done with parser 1.5.0 | Every season from 2010-11 that Plongeon Québec and diving.ca still publish is read, unpublished; what stays unread is listed with its reason. |
| 12 | M8 part 6, the App Store submission, done | 1.0.0 released on 2026-11-19 (UTC), 1.0.1 on 2026-11-20. See [M8](#m8--the-swiftui-ios-app). |
| 13 | M4, live meets | See [M4](#m4--live-meets). Owner step: Workers Paid (done 2026-11-22). |

Order set by Den on 2026-11-14: the API and the iOS app come right after milestone 3; M4 waits for
Workers Paid. On 2026-11-15 the queue after `diveten-admin-edits` became rows 7–9: the rest of M6,
then M5, then the iOS work that needs no owner step, so the queue does not run dry while the
TestFlight steps wait for Den.

## Repo layout

DiveTen is its own repository, `DenIrkhin/diveten`, with one `package.json` and `bun.lock` at the
root. Until 2026-11-11 it was the folder `725perfect10` in `005ultra`, not a root workspace there.

```text
diveten/
  package.json         bun scripts: dev, build, typecheck, test, ingest, db:migrate:local
  tsconfig.json        root baseline (ESNext, NodeNext, strict)
  wrangler.jsonc       Worker "diveten": static assets, D1, R2, Durable Object, cron
  docs/                ARCHITECTURE.md, PLAN.md, SETUP.md (one-time account steps, written in M0)
  db/migrations/       0001_init.sql, ...
  src/
    domain/            types, dive-code and DD helpers, score sum check
    parsers/           iss-booklet.ts, rezman-html.ts, iss-live.ts
    match/             name normalizing, duplicate scoring
  ingest/              Bun CLI run nightly on Formik
  api/v1/              the iOS app's API: README and JSON fixtures (the contract)
  ios/                 DiveTenKit, the iOS app's Swift package
  worker/              index.ts (fetch + scheduled), live-meet.ts (Durable Object), api/
  web/                 Vite + Preact app, i18n/fr.json and en.json
  test/fixtures/       made-up booklets and live fragments
  temp/                research notes, gitignored
```

## M0 — setup

Done when CI deploys a placeholder page to `diveten.i-den.click` and `/api/health` reads D1.

Local:

- [x] `package.json`, `tsconfig.json`; Biome uses the root `biome.json`.
- [x] `wrangler.jsonc`: Worker `diveten`, static assets from `web/dist`, D1 binding `DB`, R2 binding
  `RAW`, `workers.dev` URL on, observability on.
- [x] `worker/index.ts`: `GET /api/health` runs `SELECT 1` on D1 and reads one R2 key; 200 when
  both work, else 503 naming the part that failed. Every other path serves `web/dist`.
- [x] Placeholder page in `web/public/`, French first; `bun run build` copies it to `web/dist`.
- [x] Add a `725perfect10` row to the checks table in `005ultra/AGENTS.md`.

Cloudflare (the personal account used by `721probe`; steps in [SETUP.md](SETUP.md)):

- [x] D1 database `diveten`.
- [x] R2 bucket `diveten-raw`, private.
- [x] A CI API token limited to Workers scripts, D1 and R2 (edit). Keep it separate from the
  existing `CF_API_TOKEN`, which deploys Pages projects.
- [x] Custom domain `diveten.i-den.click`, added in the Cloudflare dashboard. `i-den.click` uses
  Cloudflare name servers, so Cloudflare creates the DNS record; no Route 53 step.

GitHub (in `005ultra` at the time; since the split the workflows are in `.github/workflows/` here):

- [x] `ci.yml`, on pull requests and pushes to `main`:
  install, build, Biome, typecheck.
- [x] `deploy.yml`, on push to `main` or manual (the job runs only on `main`): build, then
  `wrangler deploy`. Deploy from CI only, never locally, as for `717ai-prod`.
- [x] Secret `DIVETEN_CF_API_TOKEN`. `CF_ACCOUNT_ID` already exists.

## M1 — booklet parser

Done when every 2025–26 Plongeon Québec booklet parses and every dive line passes the sum check, or
each failing line is listed.

- [x] Read `pdftotext -layout` output into meet, event, entry and dive records.
- [x] Sum check on every dive line: 3, 5 and 7 judges, penalties, dives not performed.
- [x] Synchro pairs (`LAST1;LAST2,FIRST1;FIRST2`) into two divers per entry.
- [x] Fixtures copy the real layout with made-up names and scores. Real PDFs stay in R2 or `temp/`.
- [x] A `test` script, and a `bun test` step in `ci.yml`.

Checked on 2026-11-09 against the 11 ISS booklets on the 2025–26 season page: all 13,712 readable dive
lines pass the sum check, and 36 finals entries start from carried prelim points. The parser lists
4 lines: 3 misprinted dive lines and 1 entry total that misses one of them. The season's 3 other
results files are one-page Excel or Word tables, not ISS booklets. One booklet prints the
dive-by-dive pages of 2 events twice; their 10 repeated entries are read once.

## M2 — store, ingest, matching

Done when re-running ingest on the same files changes nothing, and spelling duplicates inside one
booklet show up as merge candidates.

- [x] Migrations for the data model in ARCHITECTURE.md.
- [x] `/api/ingest`: token check; a file already stored (same SHA-256) is skipped.
- [x] Matching: strip accents, upper-case, collapse spaces. An exact match is the same diver. A close
  match (one edit apart, same sex, same club after aliases) becomes a `merge_candidate`. Across
  booklets, a name printed without a comma that equals another diver's `LAST, First` name at a word
  break (words in place or turned around) is also a candidate, unless one is F and the other M.
- [x] `/admin`: list candidates, merge or reject, hide a diver.
- [x] Migrations on a local D1 in `ci.yml`; remote migrations before `wrangler deploy`
  in `deploy.yml`.
- [x] Worker secret `INGEST_TOKEN`, with the same value in Formik's Keychain. (Owner setup; see SETUP.md)
- [x] Nightly ingest on Formik (`scripts/nightly.ts`): a re-read pass of outdated stored booklets,
  then `bun run ingest` for new booklets, ping Healthchecks.io.
- [x] Healthchecks.io check `diveten-ingest`, daily. (Owner setup; see SETUP.md)
- [x] Cloudflare Access application on `diveten.i-den.click/admin*`, allowing only your email. (Owner setup; see SETUP.md)

## Rounds

Meet results are published in four rounds after M2, keeping daily D1 writes within Workers Free limits and exposing only reliably parsed meets:

- **R1, this cycle.** The 13 fully read Québec meets (`meet.published = 0` by default until published in `/admin`), the private Worker-rendered HTML app behind Cloudflare Access, French default with English toggle, and nightly ingest limited to Plongeon Québec with a five-new-booklet cap per run. Gate: Den publishes the 13 meets and reads them in the app.
- **R2 (code done; Den's steps open).** Diving Canada bilingual titles (`Mens-Hommes` / `Womens-Femmes`), a re-read of stored booklets when the parser version rises, and one meet per set of results. Built and rehearsed three times on a local copy of the 26 stored booklets (`scripts/rehearse-r2.ts`, all assertions passed, equal reports). The nightly run re-reads outdated booklets on its own, inside its daily row budget. Still Den's after deploy: once the nightly report shows `0 still outdated` (failed re-reads count as still outdated), publish the 6 bilingual meets that are already almost fully read (2025 and 2026 Summer Senior Nationals, 2026 Winter Nationals, 2025 Junior Development Nationals, 2026 Speedo Junior Elite, and BC Summer Provincials 2025) in `/admin`.
- **JDN fix, parser 1.2.0 (code done; re-read runs nightly).** Everything the 2026 Junior Development Nationals prints is read: 1,782 of 1,782 dive lines, 0 problems. `[V]` visitor entries keep their printed rank and show a `V` tag (entry status `visitor`, DPC rule 1.3.3); before, a `[V]` diver's dives were dropped or added to the diver above (7 meets). Mixed Team pages are read: a team, its 3–4 members, who did each dive (two for a synchro dive), the height, a computed running total and a team total check (432 lines in 6 meets). The Handstand skill event is its own event kind, scored by 2 judges (sum × 1.5 × DD). Migration `0004` adds the `visitor` status, the `handstand` kind, team positions and `dive.diver_positions`. After deploy the nightly run re-reads the 26 stored booklets inside its daily row budget until the report shows `0 still outdated` (failed re-reads count as still outdated).
- **R3 and R4, parser 1.3.0 (one cycle; merge gate: Den).** Every ISS results booklet on the Plongeon Québec season page and the two diving.ca result pages is read; three short Plongeon Québec sheets with totals only, and no meet name or date, are not. New in the parser:
  - pages with only the English header (22 booklets), the `ISS MMS` footer, `Mens`/`Womens`, `H` dive codes, a page that belongs to another meet;
  - points-only dive lines (no running total or rank after), a dive code wrapped onto the next line, entries without an age group;
  - synchro pairs printed on two lines, two dive codes on one synchro line (stored `401C/201B`), and a pair from two clubs stored with no club;
  - synchro sum checks: World Aquatics' 9-judge rule and a 7-judge rule (judges 1–2 count, judges 3–7 drop their highest and lowest, × DD × 0.6);
  - new event kinds `high_diving` (Winter Festival) and `rip` (Edmonton Rip Contest, all scores × 3 / judges × DD) and the round `repechage` (Canada Cups).

  Migration `0005` removes the value lists on `event.apparatus` and `event.round`; the Worker checks both, so later kinds need no table rebuild. Copying the stored results into rebuilt tables would have written 134,707 D1 rows (over the 100,000 a day on Workers Free), so `0005` empties the four results tables (71 rows written) and the nightly re-reads every stored booklet from the Worker's own copy, in about 4 nights; until then a meet shows no events. The nightly also reads the two diving.ca pages (42 booklets). One row budget replaces the old caps (5 new and 7 re-read booklets a night): about 90,000 D1 rows a UTC day, shared by the re-read pass and then the new-booklet pass, each booklet attempted only while 13,000 rows (the largest booklet seen) still fit. Re-reads go first so the published meets come back on the first nights, before new, unpublished booklets use the day's writes. Before anything is merged, `bun run dev:local --fresh --load` loads every booklet into the Worker running on Wrangler's local D1 and R2, and Den checks the meets in the local app and `/admin`.

## M3 — app

Done when a parent on a phone reaches a diver's last result in three taps, the viewed meet opens
offline, and Lighthouse passes the same budget as `717ai-prod`.

A diver's last result means their newest meet. Events carry no date or time, and booklets don't
print events in the order they were held, so within a meet results keep the booklet's order and
the three-tap path ends on the first result the diver page lists.

Tabs below 1280 px: **Compétitions** (meets), **Calendrier** (season calendar), **Athlètes** (divers),
**Clubs**, **Réglages** (settings); the left rail from 1280 px has the same five items. **Direct** (live)
comes with M4.
French by default, English toggle.

| Screen | Shows | Route |
|---|---|---|
| Meets | This season's meets, earlier seasons behind a link; sortable and searchable (a search covers every season); sorted by date it is grouped by month. A level filter (Régional, Provincial, National, International) uses the level set in /admin or read from the meet name | `/meets` |
| Meet | Events by board | `/meets/:meet` |
| Event | Ranking: rank, diver, club, total. Tap a row for the dives. | `/meets/:meet/:event` |
| Dives | One entry: each dive's code, DD, judges' scores (dropped ones greyed), points, rank after the round | `/meets/:meet/:event/:entry` |
| Calendar | The season's meets from Plongeon Québec, as a list (upcoming first, undated last, then past) or a month grid; search by title, place or Sportity code; sort by dates, name or level | `/calendar` |
| Athletes | Followed divers, each with the first result of their newest meet (the diver page's first row), then name search with each diver's club, which also works offline | `/athletes` |
| Athlete | Club, meets, results, by meet or by board (`?view=board`: the best total per board and age group, then each board's results); Follow / Unfollow | `/athletes/:athlete` |
| Clubs | Clubs and their athletes and meets | `/clubs`, `/clubs/:club` |
| Settings | Where the language switch is, followed divers (kept on the device), offline note, data sources, privacy notice | `/settings` |

Offline viewing: a service worker keeps the pages you open on the device (network first, newest 200
pages) and shows an offline page for pages never opened. Diver search works offline too: Athlètes keeps the diver index on the device, downloaded the first time it opens online and then at most once a day.

Later: the Live tab and `/live` (M4); the rest is in M5.

## Season calendar

Source: the newest Plongeon Québec season page, found from the results index
(`https://www.plongeon.qc.ca/competitions-resultats`). Refresh: the nightly's new-booklet pass sends the
page's meets with `PUT /api/ingest/calendar`; the Worker replaces the season's rows only when the page
changed, and those rows count in the day's row budget. Shown in the fifth tab, **Calendrier**
(`/calendar`), as a list (upcoming meets first, undated ones last, then past meets) or a month grid,
with a search box and a sort menu (on the website and in the iOS app). A page layout change that
leaves no entries counts as one `failed` in the nightly's summary, so the nightly report and
Healthchecks flag it.

## Past seasons

The nightly reads the season pages the Plongeon Québec results index links, the older season pages it no
longer links (`ARCHIVE_SEASON_PAGES`, 2010-11 to 2021-22) and the diving.ca links from
1996-97 on (`FIRST_SEASON_START_YEAR = 1996`). A season runs 1 September to 31 August: a new booklet whose
meet starts before 1996-09-01 is read but never stored, and counts as `outOfSeason` in the ingest
summary; a booklet with no date is kept. No meet that starts before 2010-09-01 publishes by itself,
in any province (`NEVER_AUTO_PUBLISH_BEFORE`): the owner publishes those in /admin. New booklets are tried newest season first, so the current
season gets each night's rows and the backfill uses what is left.

Census of what the 2023 floor adds (2026-11-14, parser 1.3.0): 119 PDFs (33 on the 2024-25 page, 43
on 2023-24, 43 diving.ca links naming 2023 or 2024); 43 results booklets (39 new files stored, 4
repeat a file already stored), 54 unsupported (invitations, timetables, lists), 22 out of season, 0
failed. They write 208,740 D1 rows: 3 nights at the Workers Free budget of 90,000 rows a night, once the nightly has finished
the parser re-read and the diving.ca booklets from 2025 on. The local copy of the database grows
from 35.7 MB to 61.6 MB (Workers Free allows 500 MB). 12 stored booklets printed sum-check problems
under parser 1.3.0. Parser 1.4.0 (milestone 3) reads them; see Census results.

Census results (parser 1.4.0, 2026-11-14): the 197 distinct PDFs of the census, 91 of them storable
(in season, at least one event), go from 763 to 219 problems, 3,776 to 3,780 events, 21,210 to 21,227
entries and 135,498 to 135,574 dives. Problems before → after, by booklet file:

- Read now:
  - Finals that carry prelim points: Sherbrooke 2024 (`Jeux-du-Quebec-Sherbrooke-2024-…`, the whole
    prelim total) 126 → 0; Windsor 2024 trials (half of it) 46 → 0; Speedo 2024 (the first dives)
    61 → 0; Jr-Elites 2024 (the first dives) 130 → 3. Only finals whose booklet prints the matching
    prelim carry points; the 3 left in Jr-Elites are divers with no entry in the prelim.
  - `Open` titles naming no sex, read as mixed: Levis (2 events, 7 entries), Dive Manitoba (an `Open A -
    Group 3 M Synchro Prelims`, 3 entries), BC 2024 Winter Provincials (an `Open Open 3 M Synchro
    Finals`, 5 entries). `Open Other` stays dropped.
  - The `Mixed`/`Mixe` entry group and the `E` position letter: Dive Manitoba's `Open Mixed High Diving
    Prelims` (11 entries) and its `202E` dive. Dive Manitoba goes 46 → 4 (with the `Nom`/`Name` slots).
  - A synchro event scored with the individual rule (one problem): BC 2024 Winter Provincials, 1 → 9;
    the 8 new problems are code-less dive lines of two named pairs, a booklet defect.
  - `Nom`/`Name` slots skipped, one problem per event: Levis 146 → 1, Dive Manitoba (2 events).
  - An all-zero copy of a final page dropped: Jr-Elites (5 entries), and one entry each in the
    Terrebonne 2024 Espoir, the 2025 BC Summer Provincials and one more 2026 booklet.
  - A relay of team names printed under the group `Mixe` skipped: Repentigny 2024, 6 → 1 (one entry
    lost, `Garçons Mixe Plate-forme Prélims`).
- Listed, not read:
  - The CAMO International November 2023 booklet: Dive Live, not ISS, a second dialect.
  - The 2023 CANAMEX high-diving booklet: ISS, one page per round and a high-diving points rule the
    parser does not know.
  - The totals-only tables: the CAMO Dive Live summary, Mauricie 2023, Outaouais 2024, the 2024
    delegations table.
  - The misprints left as problems: letterless codes in SFEA 2025 (2), Saskatchewan Winter 2024 (2) and
    Alberta Summer 2024 (2); Western Canadian 2024's three synchro dives printed with DD 1.5 and scored
    with 2.0 (3).
  - The problems left in Jr-Elites (3, divers with no prelim entry), Levis (1, the count of skipped
    slots), BC (9, above) and Manitoba (4: 2 slot counts, 1 unrecognized line and 1 points mismatch in
    the newly read synchro event), by kind.
- Re-read cost, on a local copy of the 91 stored booklets: 82,798 rows in all, 1 night at the Workers Free budget of 90,000 rows.
  11 booklets rewrote their results (the largest 14,351 rows) and 80 only their parse record (1 row
  each). A second run wrote 0 rows.

### Archive seasons (2010-11 to 2022-23)

Census of 2026-11-16 at parser 1.5.0. Links, on the archive season pages: 367 PDF links (356 distinct
files). 185 lead to booklets the parser reads, 14 of them linked straight at Squarespace's file host
under Plongeon Québec's own site id. 28 lead to results it cannot read and 154 to invitations, rules,
schedules and other non-results files. Booklets stored: the backfill wrote 1,005,004 rows for 176 new
booklets in 14 nights at the Workers Free budget of 90,000 rows a night on a local copy, plus 91 rows to re-read the 91 stored
booklets at 1.5.0 (night 1; a 15th night wrote 0 rows in both passes). The 14 booklets of 2014-15 then
wrote 72,566 rows in 1 more night. The largest booklet wrote 18,400 rows (the 2023 Junior National
Diving Festival, so `BOOKLET_ROW_CEILING` is 19,000). Size and meets: the database grew from 61.8 MB to
182.4 MB (Workers Free allows 500 MB), then to 191.2 MB. 87 unpublished meets became 263, then 277; the
3 published meets are unchanged. Downloads: each night fetches 569 PDFs (674.6 MB) instead of 202
(291.4 MB), about 120 s more at the sites' rate. Parser 1.6.0 then reads the `Combiné` rankings that
stand alone: 4 events, 16 entries and 80 dives in the two Vaudreuil-Dorion regional booklets of 2017-18
and 2018-19, which the table counts. Its re-read of the 286 stored booklets wrote 10,656 rows in 1 night
on the local copy: the two Vaudreuil-Dorion booklets rewrote their results and the rest only their parse
record.
Parser 1.7.0 reads three more ISS layouts (Edge cases learned, below): over the 550 distinct PDFs, events
go from 10,658 to 10,673, entries from 66,680 to 66,778, dives from 431,151 to 431,535 and problems from
1,359 to 1,290, in 7 booklets, with no entry or dive lost. Its re-read of the 286 stored booklets wrote
53,862 rows in 1 night on the local copy: 5 booklets rewrote their results and the rest only their parse
record. The Agami regional booklet of 2023, read for the first time, adds 1,942 rows. The table counts
parser 1.6.0.

| Season | Booklets read | Entries | Dives | Rows written | Problems left |
|---|---|---|---|---|---|
| 2023-24 | 22 | 456 | 3,355 | 125,312 | 46 |
| 2022-23 | 28 | 5,674 | 37,255 | 140,720 | 27 |
| 2021-22 | 13 | 2,629 | 17,371 | 64,363 | 45 |
| 2020-21 | 2 | 136 | 747 | 3,080 | 0 |
| 2019-20 | 39 | 10,063 | 70,943 | 259,035 | 85 |
| 2018-19 | 11 | 2,759 | 15,972 | 63,391 | 3 |
| 2017-18 | 10 | 2,605 | 14,294 | 59,536 | 15 |
| 2016-17 | 14 | 2,871 | 16,941 | 67,177 | 14 |
| 2015-16 | 14 | 3,322 | 18,752 | 75,607 | 1 |
| 2014-15 | 14 | 3,048 | 18,960 | 72,566 | 5 |
| 2013-14 | 9 | 2,357 | 14,938 | 56,960 | 15 |
| 2012-13 | 9 | 2,443 | 15,962 | 59,906 | 2 |
| 2010-11 | 5 | 1,201 | 7,899 | 29,917 | 18 |
| **Total** | 190 | 39,564 | 253,389 | 1,077,570 | 276 |

A booklet takes the start year of the season page that links it; a diving.ca link takes the newest year
its path or text names, so the rows are sort keys, not the meets' own seasons. The 2023-24 row holds the
22 spring and summer 2023 meets that the 2023 floor skipped. The 2011-12 page was listed after this count,
so it has no row. The
2014-15 page links 14 of its booklets straight at Squarespace's file host; they are read under the
Plongeon Québec file rule (`docs/SETUP.md`, acquisition modes).

Stay unread:

- High-diving totals carried over several days (2 booklets, 33 problems): a dialect of its own.
- A carry from semifinals into finals (1 booklet, 11 problems): below the common rule.
- Western Canada Summer Games 2019 (1 booklet, 520 problems): no entry totals, one-decimal points.
- `points: expected N, printed N` (6 booklets, 29 problems): misprints and one-off scoring.
- `page of another meet` (5 booklets, 277 problems): compiled PDFs or a stale meet line, by design.
- A synchro event scored with the individual rule (3 booklets, 7 problems) and entries without names
  (2 booklets, 3 problems): by design.
- Zero events: 14 booklets with dive-by-dive results from other software (FINA/Omega and DiveRecorder
  ones are read since, where their rows add up, and so are Dive Live booklets and the 2023 CANAMEX
  high diving), 15 with totals only (from 1.9.0 the ISS booklets among them that
  print standings pages are read; see the edge case below), 10 scanned with no text layer.
- The rest, each a misprint or a one-booklet word: `unrecognized line` (15 booklets, 45 problems), `entry
  total` (7, 39; 33 of them are the high-diving carry above) and `dive line without an entry` (1, 8).

Edge cases learned (parsers 1.5.0 to 1.12.0):

- An entry group printed as a bare letter (`1. LAST, First   B   CLUB   424.40`) or `Autre`: read as the
  entry's group; a middle initial stays in the name (14 booklets).
- A balk printed as the word `Balk` after the points: read as a penalty of 2 off each counted score (118).
- A print stamp (`Printed/Imprimé: …`) alone under the credit: skipped, and still dates the booklet (5).
- `PANEL A` or `PANEL B` alone on its line: skipped (7).
- The `Created using the DV Scoring Manager software` credit on ISS-layout pages: read as the page footer
  (2).
- A platform height alone on its line, the dive on the next line: joined to that dive (10).
- A synchro pair on one entry line (`LAST, First / LAST, First CLUB   366.48`): split into two divers (16).
- A final carrying prelim points whose prelim has no round word in its title: the events of the same sex,
  age group and apparatus are searched for the prelim (13).
- The title words `Semis`, `Semi-A`, `Semi-B`, `Tier I`, `Tier II`, `Senior Espoir` and a roundless `Mixed`:
  read as round, group and sex words (14).
- A `Combiné` ranking (1.6.0): read as a mixed event when the booklet prints no women's or men's
  event of its age group and apparatus (2 booklets, 4 events, 16 entries). A ranking that repeats
  those events or copies them with all-zero totals is dropped with no problem (2 booklets).
- A first results page that prints the venue where the meet line goes (1.7.0): the meet name and
  venue come from the first page that prints both, and a page printing the venue alone reads as the
  same meet (1 booklet, the Agami regional of 2023: 15 events, 96 entries, 360 dives; 35 problems
  gone).
- A DD glued to the dive code by the text extraction (`1.6401C`, 1.7.0): read as DD 1.6 and dive 401C
  (4 booklets, 10 dives; 15 problems gone).
- An entry group printed `MB` or `FA` with a number in the club column (1.7.0): read as that group,
  with no club (2 booklets; 2 entries and 14 dives in SFEA 2011; 19 problems gone).
- A venue line that only repeats the meet name (26 booklets), holds the ISS template text
  `Competition, Location` (7) or holds only a date (`13-14 avril 2013`, 4) (1.8.0): the venue is
  left empty, so the meet page shows the dates alone instead of that text.
- A synchro dive line printed with no dive code (2 booklets, 19 lines): left as problems; the pair's
  entry is not stored, since none of its dives can be.
- An event printed only as standings, with no dive-by-dive pages (1.9.0): its rows are read as
  entries with their printed rank, divers, club and total and no dives, and the event page says the
  booklet prints only the final standings (22 of the 293 reviewed booklets, 258 events; 11 more
  booklets printed nothing else). 1.9.1 leaves a team event printed only as standings unread, since its
  rows name no divers, and keeps a category-count token on a standings row out of the clubs.
- The entry group `High Dive` and the title words `High Dive Platform` (1.11.0): read as high diving
  (1 booklet, the Nations Challenge 2021: 2 events, 4 entries, 16 dives).
- Platform events of one sex and age group with a dive printed above 10 m (1.12.0): read as high
  diving (2 booklets, the FINA World Junior Diving Championships 2022 and the 2022 Junior Diving
  Trials: 8 events, 49 entries).
- A roundless title printed again with the same divers, whose totals carry the first page's
  (1.12.0): read as the final, a new event (1 booklet, the 2023 Junior National Diving Festival:
  2 events, 6 entries; no diver twice in one event).
- High-diving totals over several days, semifinal-to-final carries and the Western Canada Summer Games
  export: left as problems or unsupported (a dialect each).
- A first score glued to the DD, a code with no position letter, and a scoreless dive with a dot for
  the DD (its code sometimes cut): read in new and changed booklets; stored booklets are not re-read
  (no version rise).
- Other pdftotext collisions, void dives, other cut codes and one-booklet group words: left as
  problems.

Backfilled meets stay unpublished until Den publishes them in `/admin`.

## M4 — live meets

Done when, at a real meet, a dive reaches the phone within 20 s of appearing on ISS-Live.

- [x] Switch to Workers Paid ($5/month) before this meet. Done 2026-11-22.
- [ ] At the next ISS-Live meet, record the live fragment URL and the event PDF paths.
- [ ] LiveMeet Durable Object (SQLite-backed) and the cron that wakes it (`*/5 * * * *`) in
  `wrangler.jsonc`, the snapshot endpoint, the Live tab.
- [ ] Healthchecks.io check `diveten-live`, every minute while a meet is live; paused between
  meets.

## M5 — the web app complete

Done when every screen in the M3 table, the calendar and the Live tab works in French and English,
on a phone and a desktop, offline for pages already opened, within the Lighthouse budget, and:

- [x] The diver name index downloaded once, so diver search works offline.
- [x] Meets by month, with a level filter (levels set in M6 or read from the meet name).
- [ ] Events grouped by day: parked. Only 20 of the 292 booklets from 2010 to 2026 print a timetable page, and the parser's row pattern reads 9 of them; none of the 13 published meets and none of the 35 booklets of 2025-26 has one. Reopen when a published booklet prints a timetable.
- [x] On the diver page: best total per event type and results by board.

## M6 — the admin site complete

Done when Den makes every data fix in `/admin`, on a phone or a desktop, without SQL or `wrangler`:

- [x] Publish or unpublish a meet; merge or reject candidates; merge any two divers by hand; merge clubs; hide a diver.
- [x] Publish or unpublish up to 100 meets at once, picked by status, season or a pasted list of
  slugs.
- [x] See each meet's quality checks (empty events, standings-only events, totals, missing clubs,
  start date, venue, names not written LAST, First, divers under two clubs, clubs seen in no other
  meet, open duplicate candidates, divers in women's and men's events, divers entered twice, another
  meet with the same name and date, a start date taken from the print date, events printed but not
  imported) and filter the Meets list by them, and open the names behind a meet's checks with links
  to the page that fixes each.
- [x] Edit a meet's name, dates, city and level.
- [x] Rename a diver or a club; unhide a diver; undo a diver merge, from a candidate or by hand.
- [x] See each booklet's parse problems, the nightly's last runs and its row budget, and when the
  calendar was last refreshed.

## M7 — the API for the iOS app

Done when a versioned, read-only JSON API under `/api/v1/` serves what the iOS app shows (meets,
events, dives, divers, clubs, calendar; the live snapshot once M4 is built) with the web app's
published and hidden rules, documented and covered by tests. Who may read it (Den, 2026-11-14): the
same people who can open the site. The app signs in through Cloudflare Access in Safari's login sheet
and sends its Access token (from `/api/v1/app-sign-in`) as the `cf-access-token` header; there is no
public path and no service token in the app. Any change to who can see the data is Den's decision,
and a Cloudflare Access change is his step. The replies are fixed first as JSON fixtures in
`api/v1/fixtures/`, described in `api/v1/README.md` (`diveten-ios-kit`); the Worker routes follow
(`diveten-api-v1`).

Done in `diveten-api-v1`: the Worker serves every route in `api/v1/README.md` behind the same
Access check as the pages, and `test/api-v1.test.ts` checks each reply against its fixture. App
Review used the app's sample data, so the Access policy has no test login for it. A longer Access
session, so the app asks to sign in less often, stays an option (a Cloudflare dashboard change).

## M8 — the SwiftUI iOS app

Replaces the earlier "App Store and Google Play through Capacitor" line (Den, 2026-11-14).

- [x] Design: the web app's tabs and screens in native SwiftUI, French and English, followed divers
  kept on the device, results kept for offline viewing (`diveten-ios-screens`).
- [x] The `DiveTenKit` Swift package in `ios/DiveTenKit`: models, API client, the web's list and
  filter rules, follow list, offline store, French and English error messages, tested with
  `swift test` in `.github/workflows/ios.yml` (`diveten-ios-kit`).
- [x] The app in `ios/`, built in GitHub Actions on a macOS runner: `swift test`, the Debug
  Simulator build and an unsigned Release archive checked for the App Store keys. The UI tests run
  on a Mac (`diveten-ios-app-shell`, `diveten-ios-screens`, `diveten-ios-release-prep`).
- [x] TestFlight builds uploaded from CI on every merge that changes the app; internal testers get
  each one automatically, and the external group "Testeurs externes" after Apple's beta review.
  Xcode signs with an Apple-managed certificate through the App Store Connect API key, kept as
  three GitHub secrets; no certificate is stored (`diveten-testflight`).
- [ ] Notifications for followed divers through Apple Push Notification service (owner step: the
  push key).
- [x] App Store listing: description, screenshots, privacy details, live since 1.0.0 (released on
  2026-11-19 (UTC)). The first draft, in French and English, is `ios/AppStore/listing.md`
  (`diveten-ios-release-prep`).
- [x] The app shows standings-only results, the athlete page by board, meets by month and the meet's city, as the web does (`diveten-ios-web-parity`).
- [x] The app filters meets by level and shows each diver's club in name search (diveten-ios-levels-search).
- [x] Name search in the app works offline from a diver list kept on the device, as the web's does (diveten-ios-offline-search).

## After the goal

- RezMan archive backfill (international meets 2014–2025).
- Diver profiles with rankings.
- More sources: Jeux du Québec, DiveRecorder, DiveMeets.

## Risks and open questions

- **Name.** The public name is DiveTen. On 2026-11-08 `diveten.app`, `diveten.ca` and `diveten.com`
  were unregistered, and no app or brand used the name. On 2026-11-22 the team registered
  `diveten.com` (Cloudflare Registrar, zone on the same account); it is the public site name since
  then. The old name `diveten.i-den.click` was retired on 2026-12-29; app versions 1.0.0 to 1.0.2
  must be updated.
  "Perfect 10" was dropped: Perfect 10, Inc. was an adult magazine known for copyright and
  trademark suits, and the name says nothing about diving. "Dive" also means scuba, so the app shows
  the subtitle "Springboard & platform results" next to the name. The folder was `725perfect10`
  until 2026-11-11, when DiveTen moved to its own repository `diveten`, cloned locally as `725diveten`.
- **ISS-Live URLs** are unknown until a meet runs.
- **Format changes or blocking.** ISS or Plongeon Québec can change layouts or block the fetcher. A
  short note to both (open project, link, removal contact) lowers that risk.
- **Going open source.** Done 2026-11-30: `diveten` is public under the MIT license, with pull
  requests limited to collaborators. It was extracted from `005ultra` with its history, as
  `505side-proj` was extracted from `500mono`. Data stays out of git, so that history was safe to publish.
