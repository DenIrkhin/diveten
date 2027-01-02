# DiveTen — architecture

DiveTen, shown with the subtitle "Springboard & platform results", is a mobile results viewer for
springboard and platform diving, Quebec first, then Canada. It collects published results, stores
them as structured data and shows them on a phone, including meets in progress. Sport data only: no
accounts, comments, photos or feeds.

- **Status:** M2 implemented. Store, ingest, job-side reconciliation and Access-protected administration are in place; live meets and public app remain planned.
- **Repository:** `DenIrkhin/diveten` (public), split on 2026-11-11 from the `725perfect10` folder of `005ultra` with its history. The browser origin is `https://diveten.com`.
- **Plan:** [PLAN.md](PLAN.md). Research notes stay local in `../temp/` (gitignored).

## Sources

Checked 2026-11-08. No source below has terms of use that forbid collecting results, except World
Aquatics.

| Source | Covers | Format | Fetched by | Rules found |
|---|---|---|---|---|
| plongeon.qc.ca season pages from 2010-11 on, found from the results index and a list of older season pages it no longer links (`/s/*.pdf`, each redirecting to Squarespace's file host `static1.squarespace.com`, and on the 2014-15 page 17 links straight to Plongeon Québec's own files on `static.squarespace.com` and `static1.squarespace.com`) | Quebec provincial and regional meets | ISS MMS results booklet (PDF), dive by dive | Nightly ingest job | No terms page. `robots.txt` allows `/s/`; `static1.squarespace.com` has no `robots.txt` (404); `static.squarespace.com` has none (404). |
| diving.ca results page | National and international meets since 2017; links naming 1996 or later are read | PDF links, mostly ISS booklets | Nightly ingest job | No terms page. `robots.txt` allows everything. |
| Listed booklets (`LISTED_BOOKLETS`): diveontario.com, bcdiving.ca, divesask.ca, espdive.com, plongeon.qc.ca and diving.ca uploads, and web.archive.org copies of removed diving.ca and bcdiving.ca files | Provincial, invitational and national meets that no results page links: from 2010-11 on, and older ones outside Ontario | ISS MMS results booklets and hand-made lists (PDF) and workbooks (`.xlsx`), exact addresses only | Nightly ingest job, until stored | Read 2026-12-29: the `robots.txt` of diveontario.com, bcdiving.ca and divesask.ca blocks only admin and sign-in paths; espdive.com and web.archive.org have none (404). |
| ISS RezMan archive (`integratedsports.net/diving/results.asp`) | International meets 2014–2025 | Framed HTML, one page per event (rank, name, nation, round scores, total) | Backfill once, then nightly | No terms page. `robots.txt` blocks only `/oca/`. |
| Diving Plongeon Canada results database (`integratedsports.net/dpc/dpc/`) | 662 meets 1999–2025, of which `src/ingest/dpc-meets.ts` lists those no booklet was found for (before 2010-09 without the Ontario meets and the meets with no result); those from 1996-97 on are read | HTML, one page per event (name, club, total, each dive's code, DD and points; no judge marks, no rank) | Nightly ingest job, newest first, at most 45 meets a run, one request every 2 s; a stored meet is never asked for again | No terms page seen. `robots.txt` blocks only `/oca/`. |
| ISS-Live (`integratedsports.net/diving/live/`) | National meets in progress | One PDF per event (start list, dive list, results), plus an HTML fragment that its own page re-fetches every 10 s | Live poller | Same as above. Poll no faster than every 10 s. |
| World Aquatics | International senior and junior | JSON (`api.worldaquatics.com`) | **Not used** | Terms §3 forbid robots and data mining. Link out instead. |

Not looked at yet: Jeux du Québec results site, DiveRecorder Meet Explorer (UK/Europe), DiveMeets (US).

## Shape

```mermaid
flowchart LR
  PQ["plongeon.qc.ca season pages<br/>(from the results index)"] --> JOB
  DC["diving.ca PDFs"] --> JOB
  RZ["ISS RezMan HTML"] --> JOB
  DB["DPC results database HTML"] --> JOB
  JOB["Ingest job<br/>Formik pinned chat, nightly<br/>Bun + pdftotext"] -->|"raw PDF + parsed JSON + token"| API
  ISSL["ISS-Live"] --> LIVE
  subgraph W["Worker: diveten"]
    API["/api/* read, ingest, admin"]
    CRON["Cron, every 5 min:<br/>find live meets"]
    LIVE["LiveMeet Durable Object<br/>one per live meet, alarm every 10 s"]
    WEB["Static assets: the web app"]
  end
  CRON --> LIVE
  API --> D1[("D1: diveten")]
  LIVE --> D1
  API --> R2[("R2: diveten-raw")]
  PHONE["Phone: installable web app"] --> WEB
  PHONE --> API
  ADMIN["/admin* five owner pages<br/>behind Cloudflare Access"] --> API
```

One Worker holds the API, the cron handler, the Durable Object class and the web app's static files.
That is one deploy unit and one `wrangler.jsonc`.

A database meet is stored like a booklet: its original in R2 is the content of its event pages (under
the booklet's `.pdf` key, which a re-read recognises by its content), and `source_file.url` is the
meet's page. An entry's rank is its place by total, a dive holds no scores (`check_status` `skipped`),
and the publish step leaves such a meet to the owner.

The newest season page on plongeon.qc.ca also gives the season calendar: the ingest job sends its meets
with `PUT /api/ingest/calendar` and the app shows them in the Calendrier tab.

## Parts

| Part | Job | Tech |
|---|---|---|
| `src/parsers/` | Turn one source file into typed records: ISS MMS results booklets dive by dive, dive-by-dive pages of championship timing books (FINA and Omega detailed results) and of DiveMeets, WinDive and DiveRecorder reports (each row's dive points checked against its totals; every such meet waits for the owner, as a parse problem of its own says), Dive Live booklets dive by dive (points checked against the marks, totals against the ranking pages; held the same way), DiveMeets event summaries (places and totals; no dives), high-diving booklets printed in stages (one event over its round pages, each round's total checked; held the same way), meet summaries with a column for each round (each row's sums checked; no dives), and hand-made result lists (place, diver, club, total; no dives), whose text also comes from `.xlsx` and `.docx` files (unpacked in `ingest/`), and Quebec's regional tables with a column or a list for each board (one entry a board; where no place is printed for a board, it follows that table's scores; a file is read whole or not at all). No network or disk access. | TypeScript |
| `src/match/` | Normalize diver and club names, score candidate duplicates | TypeScript |
| `ingest/` | Discover results PDFs (and `.xlsx` or `.docx` files whose link names results) from the 1996–97 season on, newest season first, skip booklets whose meet starts before 1 September 1996, skip known SHA-256 hashes, set aside downloads that are not the format their link names (counted `notPdf`, logged, never stored; more than 10% of a pass fails the nightly), upload originals via `PUT /api/ingest/raw/<sha256>`, parse, POST to `/api/ingest`, isolate failures, run matching. With `--reread` (the nightly's first pass): re-read stored originals with an older parser version from the Worker | Bun CLI via `scripts/nightly.ts` on Formik, `pdftotext -layout` (pinned poppler) |
| `scripts/dev-local.ts` | Local check before anything reaches Cloudflare: serve the real Worker with local D1 and R2, load every booklet on the source pages with the real ingest, and open the app and `/admin` as the owner, and the app as a signed-in reader who is not the owner (port 8785: app pages work, `/admin` answers 403) (`bun run dev:local`) | `wrangler dev` (workerd, state in `.wrangler/state`), a loopback stand-in for Cloudflare Access, Bun |
| `worker/` API | Token-checked `/api/ingest/raw/<sha256>` (`PUT` upload, `GET` stored original), `/api/ingest`, `/api/ingest/state` (files with their `parser_version` and the results' observations, 40 source files a request: `next` in an answer is the `after` of the following page, each page reading only its own meets' results, and only the first page carries the files; with `?dedup=1` every page also carries the first and last meet date of its divers on that page, and the first page every candidate's alias pair, an alias left without results replaced by another of its diver's), `/api/ingest/candidates`, `/api/ingest/merges` (same-name merges), `/api/ingest/publish` (`POST`: publishes every unpublished meet that starts on or after 2026-08-15 (on any date from 2010-09-01 on for a province listed in `PROVINCES_PUBLIC`, Quebec aside), is parsed, has events and passes the admin Meets list's checks, in batches of at most 100; changes only `meet.published` and the data version in D1, the request's own ingest_log row aside; the reply names the meets the run published in `publishedMeets`, kept for its retries in R2 as `publish/last-run.json` (the caller sends `run`, a UUID); the reply counts the meets it leaves alone, such as those before 2026-08-15, with no start date or read from the results database, by reason in `outOfScopeReasons`; it also counts the published meets of fall 2026 it leaves as they are, in `alreadyPublished`, and in `storedRows` the public meets a person had unpublished and the province-split records whose stored sex differs from their results), health probe; every request that passes the token check is recorded in ingest_log (kept 15 days) for /admin/status, except `GET /api/ingest/test-mail` (the newest Access mail that `email()` received for `test@diveten.com`, see `docs/SETUP.md`) | Cloudflare Worker, Kysely on D1, R2 |
| `worker/` LiveMeet | One per live meet: fetch ISS-Live every 10 s, parse, write changes to D1, keep a snapshot for phones. Stops when the meet ends. | Durable Object with an alarm (planned) |
| `worker/` cron | Every 5 min: read the ISS-Live schedule and wake the LiveMeet for an active meet | Cron Trigger (planned) |
| `worker/app/` | Published meets, clubs, and athletes as Worker-rendered HTML in French and English, and the diver index `/athletes/index.json` that Athlètes saves for offline search, behind Cloudflare Access | Same Worker, `lang` cookie + `worker/i18n.ts`; the diver index, the meets list and the clubs list are built once per data change and stored in R2 |
| `worker/api/` | `/api/v1/*`: the iOS app's read-only JSON API (meets, events, dives, divers, clubs, calendar) with the same published and hidden rules as `worker/app/`; each reply has the shape of its fixture in `api/v1/fixtures/` (`api/v1/README.md`); `/api/v1/app-sign-in/start` hands a one-time code to the fixed HTTPS callback after Safari's login sheet, and the app exchanges the code for its Access token | Same Worker, behind Cloudflare Access |
| `ios/` | The iPhone and iPad app: Access sign-in in Safari's login sheet (a passkey or an emailed code), the web app's five tabs in French and English, follows, the newest 200 replies and the diver list for offline name search kept on the device (sign out deletes the replies and the list), and `DiveTenKit`, its Swift package. Its privacy manifest declares the email address and no tracking | SwiftUI, Xcode 27; `.github/workflows/ios.yml` runs `swift test`, a Simulator build and an unsigned Release archive, then, on a push to `main` that changes `ios/` (Markdown aside) or `api/`, or a run the owner starts by hand on `main`, its `testflight` job signs a build and uploads it to TestFlight only when `DIVETEN_HOLD_TESTFLIGHT` is exactly `0` (unset or any other value holds the upload; the checks still run) (`ios/README.md`, "TestFlight") |
| `/admin`, `/admin/matches`, `/admin/clubs`, `/admin/divers`, `/admin/status` | Owner-only admin pages: Compétitions / Meets (publish or unpublish one meet or up to 100 at once, filter by status, season and checks, edit, see the names behind a meet's checks), Doublons / Duplicates (merge, reject, undo a merge), Clubs (merge, undo a merge, rename), Plongeurs / Divers (rename, hide, unhide, merge into another diver), État / Status (the nightly's last 14 days as the Worker received them, today's rows against the 1,000,000 budget, the calendar's last change and check, each booklet's parse problems, and the athletes a re-read hid, waiting on a keep-hidden or unhide click) | Same Worker, behind Cloudflare Access + `OWNER_EMAIL` |
| Alerts | The ingest job and the live poller ping Healthchecks.io; silence sends a Telegram message | Same pattern as `503infra/formik-cam` |

## Data model

D1 (SQLite). Migrations in `db/migrations/*.sql`, applied with `wrangler d1 migrations apply`; the deploy first backs the database up and proves the backup (`scripts/d1-backup.ts`, see SETUP.md). A data fix records each value it changes in `data_fix_log (fix, kind, id, old, new)`, from which it can be taken back.

```text
source_file      id (sha256), url, sha256, fetched_at, kind, parser_version, status, raw_key, problems
meet             id, slug (sha256), name, city, venue, start_date, end_date, level, source_file_id (the file whose result rows are shown), published (0|1), results_fingerprint (sha256 of the parsed results, NULL until a parse supplies it), edited (0|1, 1 once an /admin edit changes name, venue, start_date or end_date: a re-read then keeps name, venue and dates; a save that changes nothing, or only level or city, leaves it as it was), dates_from_print (0|1, 1 when the dates are the shown file's print stamps; a re-read writes it with the dates, never on an edited meet; any /admin save sets it to 0 and marks a meet that had it edited)
meet_source      meet_id, source_file_id (every file that printed the meet's results; source_file_id is unique)
(province)       meet.province (where the meet is held; QC for national and international meets), club.province and diver.province (the club's home), club_alias.province (unique with normalized) and diver_alias.province (not unique, migration 0021): QC, ON, BC, AB, SK, MB or NL (migration 0020; rules in src/domain/province.ts). A province other than QC is read by the owner alone until PROVINCES_PUBLIC lists it (`ON,MB`) or is `all`
(kept_public)    meet.kept_public (0|1): 1 for a meet that was published when migration 0020 ran; every account keeps reading it in the default (QC) view, even if a re-read moves it to another province
event            id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus (1m | 3m | platform | synchro_3m | synchro_10m | team | handstand | high_diving | rip), round (prelim | semi | final | repechage), judges
club             id, code, name
club_alias       club_id, raw_code, normalized
diver            id, display_name, sex, hidden, hidden_by_reread
diver_alias      id, diver_id, raw_name, normalized
entry            id, event_id, source_ordinal, source_line, group_name, club_id, raw_club (a team's name), rank, carried_total, total, status (ranked | exhibition | visitor)
entry_diver      entry_id, position (0, 0–1 for a synchro pair, 0–3 for a team), diver_id, alias_id, raw_name
dive             entry_id, round_no, code, height, diver_positions (JSON positions of who did a team dive; NULL when every diver did), dd, scores (JSON text), penalty, points, running_total, rank_after, performed, check_status
merge_candidate  id, alias_a, alias_b, score, status (open | merged | rejected), resolution_key
diver_merge      discarded_id, kept_id (a diver merged away in /admin: follows and old links reach the kept diver)
diver_merge_undo id, candidate_id (NULL for a merge picked by hand on the Divers page, migration 0010, or a join by migration 0028, 0032, 0034 or 0035), resolution_key, merged_at, kept_id, discarded_id, discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids (JSON), redirected_ids (JSON): what an /admin diver merge removed, so it can be undone
diver_split      alias_id, from_alias_id, diver_id (the new record), undo_through (the newest diver merge the split is later than): what the one-time province split (migration 0023) copied from which alias; undoing an older merge reads it, so the results the split moved come back too. A row goes with its alias
club_merge_undo  id, merged_at, merged_by (the Access email), from_club_id, from_code, from_name, to_club_id, to_code, to_name, alias_keys (JSON club_alias.normalized), entry_ids (JSON): what an /admin club merge re-pointed, so it can be undone (migration 0017)
test_mail        id, sender, subject, text, received_at: the newest five Access mails to the test address, each readable for one hour (migration 0018)
ingest_log       id, at, kind (start | state | raw_get | raw_put | booklet | candidates | calendar | other), status, outcome, rows_written, ref: one row per ingest request that passed the token check (test-mail reads aside), kept 15 days; the start row marks when logging began; outcome reconcile marks the ingest CLI's second state read of a pass and every page of a state read after the first
data_version     id (always 1), version: counts the writes that can change any stored copy (the diver index, which search also keeps in memory, and the meets list); each adds 1 in the same D1 batch as the write (migration 0009). results_version (migration 0011) counts the writes that can change the Meets list's result checks. A migration or a hand-run SQL that changes result rows, divers' names, club ids or candidates must also add 1 to it. A hand-run SQL that adds 1 to `results_version` without a `results_change` row makes the next Meets load rebuild every meet.
results_change   version (the results_version a write reached), touched (JSON lists meets, divers, clubs, candidates: the ids the write touched): one row per added 1 to results_version, in the same D1 batch (migration 0013); the admin Meets list recomputes only the meets those ids reach and deletes the rows its stored copy includes
```

`event.apparatus` and `event.round` have no value list in the database since migration `0005`. The
Worker accepts only the values above (`VALID_APPARATUS` and `VALID_ROUND` in `worker/ingest.ts`), so
a new event kind or round is a code change. SQLite cannot change a value list without rebuilding the
table, and copying the stored results into rebuilt tables wrote 134,707 D1 rows on the 26 stored
booklets, over Workers Free's 100,000 a day. So `0005` drops the four results tables and creates them
empty (71 rows written), and the nightly re-read pass rebuilds every stored booklet from the Worker's
own copy of the PDF. Meets, files, divers, aliases, clubs, hidden flags and merge decisions are kept.

One booklet entry, with a made-up diver and made-up scores:

```text
3.   TREMBLAY, ÉMILIE                  A - Groupe       CLUBX              245.10
        401B    1.5    7.0 6.5 7.0 6.5 7.0 6.5 7.0    30.75     30.75 (3)
        103B    1.7    6.0 6.5 6.5 6.0 7.0 6.5 6.0    32.30     63.05 (2)
```

Each dive line is: dive code, DD (degree of difficulty), judges' scores, points, running total, and
rank after that round. With 7 judges, the two highest and two lowest scores are dropped and the middle
three are multiplied by the DD: 401B keeps 6.5 + 7.0 + 7.0 = 20.5, × 1.5 = 30.75. The parser checks
this sum on every line it reads.

Parser rules taken from real booklets:

- A penalty follows the points: `17.85 -2`. The printed scores are before the penalty; 2 comes off
  each counted score: (5.5 + 5.5 + 5.5 − 3 × 2) × 1.7 = 17.85.
- The booklet parser skips any line over 512 characters (after leading form feeds and trailing blanks
  are cut; the readers of dive-by-dive pages, summaries by rounds and hand-made lists allow 1,024) with a `line too long: <n> characters` problem; its form feeds still break pages. A skipped
  line that starts like a ranked entry heading still ends the previous entry, so the next dives
  cannot be assigned to it. The entry patterns cap a name at 120 characters and a club at 64, and
  end each name or club on a non-space. Team and individual dive patterns take padding inside the
  judge scores only before another score, with a separate gap before points. The footer (FOOTER)
  and synchro partner (SYNCHRO_PARTNER) patterns can still take more than linear work on some
  lines; the 512-character cap bounds that work. The ingest client refuses extracted text over 8
  MiB before parsing.
- A line of all `0.0` with an unchanged total is a dive not performed. Store `performed = 0`; it is
  not a failed dive.
- Panels of 2, 3, 5 and 7 judges appear, often in the same booklet. With 3 judges every score counts;
  with 5, drop one highest and one lowest; with 7, two of each; the middle three count either way.
  A 3-judge meet scored on a 5-seat panel fills the empty seats with `0.0` and `10.0`, which the
  drop removes. The Handstand skill event (`Boys C Handstand Event`, junior development meets) has 2
  judges scoring out of 10: both count and their sum is scaled to three judges, × 1.5 × DD
  (`9.5 9.5` at DD 1.0 = 28.50). Its title has no board or round; it is its own event kind,
  `handstand`. High diving (`Girls-Filles High Diving Haut Vol`, 12 to 20 m; also printed
  `Womens High Dive Platform Prelims`, entry group `High Dive`) is its own kind, `high_diving`; its
  title carries a round word or none, and its points follow the panel rules above (3 judges in the
  Nations Challenge 2021 booklet, 5 or 7 elsewhere). Platform events of one sex and age group with
  a dive printed above 10 m are high diving too (FINA World Junior Diving Championships 2022,
  `… Platform Finals` at 12 and 15 m; 2022 Junior Diving Trials, `Tier II Platform` at 20 m). The
  Edmonton Rip Contest is
  the kind `rip`: every score counts, × 3 / number of judges × DD, and the app marks no score dropped.
- Synchro panels split their judges. With 9 judges (World Aquatics), judges 1–4 score execution and
  drop their highest and lowest, judges 5–9 score synchronization and drop theirs; the 5 kept
  scores × DD × 0.6 are the points. With 7 judges, judges 1–2 (execution) both count and judges 3–7
  drop their highest and lowest, × DD × 0.6. Other synchro panel sizes are not checked
  (`skipped`). The dive page marks the dropped scores by the same rules.
- Synchro pairs come as `LAST1;LAST2,FIRST1;FIRST2`, or on two lines: the entry line with the first
  diver, then the partner's `LAST, First` alone (the club, if printed, repeats or is blank). A pair
  from two clubs is stored with no club (`raw_club` NULL, no club made). A synchro line can print two
  dive codes, one per diver; they are stored as one code, `401C/201B`.
- Platform dives start with the height (`5M`, `7.5M`, `10M`). `pdftotext` glues a `10.0` to the
  score before it (`9.510.0`) and sometimes prints a dot before the dive code.
- A dive code printed without its position letter (`5221`) is stored as printed. A failed dive whose
  DD is a lone dot (`5132A .`), its code sometimes short a digit (`31B`), is read when it scored
  0.00, with DD 0 (`skipped`); its running total and a final's carry are checked as on any dive. A
  first score glued to the DD (`2.65.5`) is read as DD 2.6 and score 5.5. Every stored code has a
  `/dives/{code}` page; its DD table leaves out a DD of 0.
- A tier event prints its tier before the club (`T1 CAMO`): the club is stored under the code and
  name without it, and `entry.raw_club` keeps the print.
- Each event prints twice: dive by dive, then a standings page with only rank, name, club and total.
  The dive-by-dive pages are read and the standings page is skipped; an event printed only as
  standings keeps its standings rows as entries with their printed totals and no dives (parser
  1.9.0). Start lists, dive sheets and competitor lists are skipped.
  A booklet can also print an event's dive-by-dive pages twice: an entry that repeats an earlier
  one of its event exactly is read once.
- A junior or senior final can start from the diver's prelim compulsory dives: its first running
  total is that carried amount plus the first dive's points.
  A roundless title printed again with the same divers, whose totals carry the first page's
  (2023 Junior National Diving Festival, `Womens-Femmes B - Group High Diving`), is the final: that
  page and the later pages of the title are a new event, round final, and the first stays the prelim.
- `[EX]` before the rank marks an exhibition diver and `[V]` a visitor (Diving Canada rule 1.3.3:
  "designated as Visitor in all results"). Both repeat the next diver's rank (rule 4.2.5.3); the app
  shows a visitor's printed rank with a `V` tag, in printed order. The group is read by its shape
  (`B - Groupe`, `C - Group T2`, `Senior`, `12-14 ESP`): one space can separate it from the name or
  the club, and the club can be two words or empty.
- Team events (`Mixed Team Event`) print their own pages, headed `Ex. Rank [Club] Total` over
  `Ex. # [Club] Total`: `rank. TEAM total`, then one line per dive, `LAST, First height code DD scores
  points [penalty]`, with no running total and no rank after. The page header, not the title, makes
  the event a team event; a `Team` title on an individual results page, or a team page under another
  title, is listed as an "unrecognized event title" problem. A synchro dive prints the partner's
  name alone on the next line; a long name can touch the height with one space. A team entry keeps
  the team's name as `raw_club` (no club is made from it), its members (every diver named on its dive
  lines, 3–4) as `entry_diver` rows, and who did each dive as `dive.diver_positions`. Its running
  total is computed, and its total must equal the sum of its dives.
- The same diver can appear twice in one booklet with a different spelling or club code (with and
  without an accent, `CLUBX` and `ESPCLUBX`). One source file is one immutable transaction identified
  by its lowercase SHA-256. Nonempty normalized names (`Unicode NFKD`, stripped combining marks, upper-cased,
  trimmed, collapsed spaces) find the divers a result can be, across booklets of one province: the
  province is the home of the entry's club (`src/domain/province.ts`). A name alone never joins two
  results (see Children who share a name below).
- Effective individual sex is derived from preserved event evidence across all ingested booklets (F only => F, M only => M, both => X, neither => X). Mixed and null event sexes contribute neither, preserving a known sex when later events are ungendered. Value X represents either no known gender evidence or conflicting evidence, distinguished by preserved event history. Matching, both halves of the same-name merge pass (the pairing and the merge) and `/admin` read it from the results and fall back to `diver.sex` only when no result names one: the province split (migration 0023) copied the old record's value to both records.
- Category/count tokens in the club column (`FB 5`, `ME 3`, `MOpen 5`, `GOpen 5`, also with a second
  tier, `FC2 5`, `FC2T2 5`, or `Mixe`) are detected by group letter, Open or Mixed and dive count (an
  entry read from a standings page has no dives and is matched on the group alone), preserved as
  `raw_club` with a null `club_id` rather than inventing bogus clubs.
- Matching runs in the Bun ingest job, comparing observations in the same source file, known F/M sex and
  canonical club. Candidates with distance 1 (substitutions, insertions, deletions) are created; transpositions
  count as two edits. A second rule, across all files and clubs, pairs a name printed without a comma
  with another diver's `LAST, First` name at any word break (in place or turned around), score 1,
  unless one diver is F and the other M; a pair both rules find keeps its one-edit score.
  French names (`src/match/french.ts`) read accents, `Œ`/`Æ`, hyphens, apostrophes, periods, repeated
  spaces, `SAINT`/`SAINTE` as `ST`/`STE` and doubled letters as equal, and a name without a comma
  matches in either order. Two divers with the same French name, sexes that agree (or one unknown),
  no shared event and no candidate between them are a pair the Worker judges
  (`POST /api/ingest/merges`). Automatic merging is a switch, off by default: unless the repository
  variable `DIVETEN_AUTO_MERGE` (Worker `AUTO_MERGE`) is `on`, the Worker merges nothing: a pair
  nothing speaks against is refused as held and the pass lists it scored 0.71, in its own section at
  the top of Duplicates, and a doubtful one is listed scored 0.7 among the other pairs, for the owner
  to merge or reject. While it is `on`, the Worker merges the pair, keeps the spelling with more accents (then
  the latest meet) and records it like an /admin merge, so Duplicates can undo it; an undone pair
  stays a candidate. A pair with a candidate of any status is never merged by the pass. With the
  switch off, every undecided pair of one name is listed. A pair waiting at 0.71 does not block its
  group, so the Worker judges every pair of a group, a later record's too; the pairs of a group that
  a rejected or doubtful pair blocks (in either mode) are listed scored 0.7 without being judged. Two divers one edit apart in any meets,
  same F/M sex, become a candidate scored 0.6, 0.8 with a shared club or a meet span of 12 years or
  less, 1 with both; never when only the given name's first letter differs or when both dived in one
  event. Admin decides merges and rejections in `/admin`.
  Name variants (`src/match/same-athlete.ts`) are one name too: `GIVEN, FAMILY` for `FAMILY, GIVEN`,
  an age class (`19+`), `(M)`/`(NM)` or a zero for O added to it, and an accent the meet software
  printed as another letter (`É` as `I`). The same pass takes them up only for a name no pass has
  matched yet (`diver_alias.unmatched`), or with `--merge-existing-names`; a new name that fits two
  stored athletes merges neither. The Worker merges no pair, of either kind, whose age groups fit no
  one birth year, and a variant also needs a shared club (reversed names also no shared meet). A
  broken accent is never merged: `LÉA` and `LIA` are also two names. Every refused pair becomes a
  candidate scored 0.7. Reversed names keep the order that other stored names support. Every rule
  pairs names of one province only; same-named divers of two provinces are not even candidates.
  Two divers whose results share no meet province are never merged by the pass, only offered.
- **Children who share a name** (`src/match/identity.ts`, decided as a booklet is read): a name alone
  never joins two results. A stored diver is taken when exactly one of those whose sex and age
  groups fit has dived for the printed club. A result without a club (none, a country, a
  provincial team, a Jeux du Québec region, a category count) goes with the only other results of
  its booklet it fits; else it joins a stored diver only when it fits no two people of the booklet
  and one diver of the name fits at all, or only one of those who fit has dived in the meet's
  province (at a national meet, when the namesakes share a home province), never one that is merely
  the last left. A stored diver whom two people of the booklet fit as well as each other is
  neither's: print order never chooses. A synchro pair printed with two clubs does not say which is
  the diver's own: when each is the own club of a different child of the name in that province (two
  stored divers, or one and another child in the booklet), it is a diver of its own; of one diver's
  records under that club, only the one that has dived in the meet's province counts. Two clubs at
  one meet are two people, and so are age groups no birth year fits; a club's result that fits two
  of those people (an ageless one beside two age groups) is a diver of its own. Such a record keeps
  its club, so until the owner merges it, a later result of that club that fits it and another diver
  is a new record too: more records to merge, never a guess. Anything else is a new diver with an
  open
  candidate against each namesake it could be, so a diver who changes club waits for the owner in
  `/admin`. At a meet of a province other than Quebec, a diver with results elsewhere and none in
  that province is offered, never taken: the results start their own record, later ones of that
  province join it (it wins among namesakes of one club), and the owner joins the two in `/admin`.
  Migration 0023 splits the links stored before this rule: each record keeps one province's results
  (Quebec and national ones, or without any, its home province's, else its largest one's), and each
  other province's move to a record of their own, those of meets public before provinces too; the
  meets stay public.
  The same-name merge pass also leaves two records with unrelated clubs apart. A re-read
  keeps each result on the diver who held it, except a synchro result whose label now reads
  differently and that either of two children can be. Booklets print no birth date, so two children
  of one name, club and age cannot be told apart, even when one event lists both; only two synchro
  partners printed under one name are always two divers.
- **Short names** (`worker/app/shown-name.ts`, migration 0022): `name_display.short_under14`, 0 by
  default. At 1, a diver whose age groups say they may be under 14 is shown outside `/admin` as
  `Léa T.`, and search finds only that. Changing it raises the data version.
- The whole site sits behind one Cloudflare Access application (`DiveTen`), with a Bypass application covering the public `/privacy` and `/support` pages, which the Worker answers before any Access check (`worker/public-pages.ts`: French then English, inline CSS, no script), and a Service Auth application, `DiveTen API`, covering `/api/health` and `/api/ingest*`, so Formik nightly ingestion reaches them with one Access service token instead of a login. On `diveten.com` only, the bypass also covers three exact app sign-in paths: `/.well-known/apple-app-site-association`, `/api/v1/app-sign-in/callback` and `/api/v1/app-sign-in/exchange`. Every other page and asset—including the shared pool-blue `"10"` mark at `/favicon.svg`, `/favicon.png` (32×32), and `/apple-touch-icon.png` (180×180)—checks the Cloudflare Access JWT assertion (RS256, plus the ML-DSA algorithm named in `ACCESS_MLDSA_ALG` when set, keys from `/cdn-cgi/access/certs`), and `/admin*` additionally requires the JWT `email` claim to match `OWNER_EMAIL` (returning 403 for other signed-in viewers, or 503 if unset). In `separate` mode (`ACCESS_ADMIN_MODE`) `/admin*` requires a distinct admin audience (`ACCESS_ADMIN_AUD`) instead of the site's, so a site token is not an admin credential; a missing or unknown mode, or a bad admin audience, answers 503. The iOS app's JSON API under `/api/v1/*` sits under the main application too (no bypass except the three paths above): the app signs in through Access in Safari's login sheet, gets a one-time code on the HTTPS callback, exchanges it at `/api/v1/app-sign-in/exchange` for its Access token, and sends it as the `cf-access-token` header, which Access turns into the `Cf-Access-Jwt-Assertion` the Worker checks.
- Open mode (`worker/open-mode.ts`) is a switch, off by default: `DIVETEN_OPEN=on` lets the app pages and the read API on `diveten.com` also answer a request with no valid Access assertion, as a reader with no email (Quebec only while the other provinces are closed). Such requests are limited to 300 a minute per IP address (the Workers rate limiting binding `OPEN_LIMIT`; style, script and icon files are not counted), every reply stays `noindex`, `/robots.txt` refuses data-collecting crawlers, and `/privacy` and `/support` describe a site without sign-in. `/admin`, `/api/ingest*` and the app sign-in start and legacy routes still need Access. The switch alone opens nothing while Access stands in front of the site ([SETUP.md](SETUP.md), section 10). The iOS app opens its tabs without a token when `/api/v1/info` answers it.
- Language defaults to French, controlled by `?lang=fr|en` and stored in an `HttpOnly` `lang` cookie, with one French/English dictionary per surface (`APP_TEXT` and `ADMIN_TEXT` in `worker/i18n.ts`). A `?lang=` from another site is ignored (see the follow cookie below): the cookie's language stands and no cookie is set. Document titles end with the suffix `· DiveTen Admin` (after a space) in admin (`img-src 'self'` added to its strict CSP) and `· DiveTen` in the results app.
- Admin mutations are restricted to same-origin JSON POST requests. HTML, JSON, and static asset responses are marked `no-store` with `X-Robots-Tag: noindex`. A refused admin action answers 409 with `{ error, code }`: `error` is an English reason for logs, `code` one of `candidate_merged`, `candidate_rejected`, `divers_share_entry`, `undo_later_merge`, `undo_kept_gone`, `club_undo_later_merge`, `club_undo_rows_changed`, `changed` or `not_saved`. `web/public/admin/admin.js` shows the matching French or English sentence and reloads the list; an unknown code shows the HTTP error.
- Admin edits (migration `0007`):
  - **Meets.** Edit opens a form (`POST /admin/api/meets/<slug>/edit`, `worker/admin/index.ts`).
    A save sets `meet.edited = 1` only when it changes the name, venue, start date or end date; a
    save that changes nothing, or only the level or city, leaves `edited` as it was. On an edited
    meet, a re-read with new results keeps the name, venue and dates, and still replaces its
    results; ingest never writes city or level. When a re-read merges two meets, the kept meet
    takes the edited one's fields.
  - **Renames and unhide.** `POST /admin/api/divers/<id>/rename`, `…/divers/<id>/unhide` and
    `…/clubs/<id>/rename`. Ingest never rewrites a diver's or a club's name, so a rename stays.
  - **Merge snapshot.** Each diver merge, from a candidate or picked by hand
    (`POST /admin/api/divers/<id>/merge`), writes a `diver_merge_undo` row in its own batch; both
    routes share the same statements.
  - **Undo.** Duplicates lists every merge, and `POST /admin/api/merges/<id>/undo` puts back:
    - the discarded diver, with its aliases and entry rows;
    - the kept diver's sex and hidden flag;
    - the earlier redirects;
    - the candidates that merge closed, reopened.
  - **Limits.** Undo answers 409 (`undo_later_merge`) once a later merge involves either diver, and the page says to undo that one first. Merges made before `0007` cannot be undone.
- Club merges (migration `0017`):
  - **Record.** Each club merge (`POST /admin/api/clubs/merge`) first writes one
    `club_merge_undo` row in its own batch: when, the Access email, the source club's row, the
    target club, and the club codes and result rows it re-points. The record and the moves run
    only while both clubs exist; a merge that lost a race writes nothing and answers 409
    (`changed`).
  - **Undo.** Clubs lists the last 20 club merges, newest first. Undo asks first, naming both
    clubs; `POST /admin/api/club-merges/<id>/undo` re-creates the source club and re-points
    exactly the recorded codes and results in one batch, then deletes the row.
  - **Limits.** Undo answers 409 `club_undo_later_merge` while a later club merge involves either
    club, and `club_undo_rows_changed` once the target club's results under the recorded codes
    are not exactly the recorded rows (a booklet read again or added). A tier print (`T1 CAMO`) the
    merge did not record stays on the target without blocking the undo when the target has that
    exact code, or the code without the tier, of its own. Neither the merge nor the
    undo is charged to `ingest_write_budget`. Club merges made before `0017` cannot be undone.
- Status page (migration `0008`): `/admin/status` reads `GET /admin/api/status`.
  - **Nightly runs.** The Worker writes one `ingest_log` row per ingest request that passes the
    token check (test-mail reads aside), in a best-effort write that never changes the reply, and deletes rows older than
    15 days in the same batch. The page groups them by UTC day for the last 14 days. A pass counts
    at the first page of its first state read. Its later pages, and every page of the second read,
    before duplicate candidates (the ingest CLI marks that one with
    `x-diveten-ingest-step: reconcile`), are logged with outcome `reconcile` and not counted. A day
    with no row means the run never reached the Worker; the nightly's log and Healthchecks say why.
  - **Row budget.** Today's enforcement counter (`ingest_write_budget`, the rows the Worker charged
    to today's UTC date) against the Worker's 1,000,000 daily limit (`DAILY_INGEST_ROW_BUDGET` in
    `src/ingest/budget.ts`). The day rows above stay the audit history, so the counter and a day's
    `rows_written` total can differ. The nightly also charges a ceiling for an unanswered request, so
    its own count can be higher. The log's own writes, about 4 D1 rows per request with the index and
    the pruning, are not counted in it.
  - **Calendar.** `calendar_season.updated_at` is the last change; the newest `calendar` row in
    `ingest_log` is the last check.
  - **Parse problems.** Each `source_file` with problems, grouped by `problemKind`
    (`src/ingest/problems.ts`, the same rule as the ingest CLI's diagnostics line), with line
    numbers.
- Admin UI routes serve five owner-only pages (`/admin` and `/admin/` for Compétitions / Meets, `/admin/matches` for Doublons / Duplicates, `/admin/clubs` for Clubs, `/admin/divers` for Plongeurs / Divers, and `/admin/status` for État / Status; non-GET page requests return `405` and other `/admin/*` paths return `404` JSON). Breakpoints stay at `640 px` and `1280 px`: below `640 px` the sticky top bar holds only the menu button and brand, meet/diver cards stack, and a descriptor-driven Sort by select and direction button stand in for the table header (table `thead` uses `display: none`); on Meets, Statut / Status, Saison / Season, Contrôles / Checks and the sort fold under a **Filtres et tri / Filters and sort** button that shows the count of active filters, such as **Filtres et tri (1)**; from `640` to `1279 px` the menu button, brand, and visible tabs share one sticky top bar above sortable tables; below `1280 px` the menu button opens the unchanged native `popover="auto"` left drawer holding the five links, View results (`/meets`), and the account footer (email, initials tile, FR/EN language switch, and Sign out linking to `/cdn-cgi/access/logout`). From `1280 px`, the left rail toggles between `240 px` (expanded) and `64 px` (collapsed with the 32 px mark, centered icons, screen-reader-only labels, hover/focus fixed tooltips, and an icon footer ordered initials-expand button, View results, other-language link, and Sign out). The toggle writes `diveten-admin-rail=collapsed|expanded` (`Path=/admin; Max-Age=31536000; SameSite=Lax`, plus `Secure` over HTTPS), which the Worker reads on GET for matching first-paint state.
- Admin notices render in a bottom-right fixed toast stack (at most 3 visible, newest at the bottom, backed by a FIFO pending queue that never evicts errors). Success toasts (`role="status"`) expire after 10 s of unpaused time with a synchronized 2 px life stripe; error toasts (`role="alert"`) have no timer or stripe and remain until closed. Non-touch hover and contained keyboard focus pause remaining time and stripe animation together without resetting either; `prefers-reduced-motion: reduce` removes the 8 px entrance translation and freezes the stripe while keeping the 10 s timer. Close buttons stay at least 44×44 px below `1280 px` or on coarse pointers, and 28×28 px on fine-pointer desktop.
- On Meets, a live search input filters locally across name, venue, source hostname, ISO dates, and formatted dates using case- and accent-insensitive Unicode NFD folding, displaying an `n of m` / `n sur m` counter and one full-span empty row/card when nothing matches. Both Meets and Divers sort locally on their currently loaded records (using `Intl.Collator` for text/status, numeric comparison for counts, and ISO start dates for Meets dates with missing start dates kept last in both directions; Divers retains its existing explicit Search/Enter 50-row server query without paging or live search). Hide refetches the committed query and does not submit an unfinished input draft. Active `q`, `sort`, and `dir` parameters sync via `history.replaceState`, restore on load, `popstate`, and `pageshow`, and propagate to language-switch links; history restoration invalidates pending Divers searches even when cached rows are reused. Admin dates format via `Intl.DateTimeFormat` (`fr-CA`/`en-CA`, `timeZone: "UTC"`, `month: "short"`, `formatRange`), while the results app retains its long-month UTC formatter.
- Clubs reads `club=<id>` and Doublons `candidate=<id>` once, after the first load, to scroll to and outline that row. Doublons also sends `candidate=<id>` to `/admin/api/state` on every load, so that pair is returned even past the 200 shown. Nothing rewrites those URLs.
- Ingest envelope size is capped at 8 MiB and prepared batches at 40 statements.
  Raw original PDFs are uploaded via authenticated `PUT /api/ingest/raw/<sha256>` (25 MiB cap) into private bucket `diveten-raw/iss_booklet/<sha256>.pdf` and never re-hosted.
- Parser diagnostics (printed point/total arithmetic discrepancies or unrecognized lines) are stored
  in `source_file.problems` and reported to stderr as structured summaries (`{sha256, problems, lines}`)
  without diver names, problem reasons, or raw source text; /admin/status lists them per booklet.
- Parser version `1.1.0` reads the bilingual Diving Canada titles (`Boys-Garçons`, `Girls-Filles`,
  `Mens-Hommes`, `Womens-Femmes`, their reversed forms, `Open Mixed`) and the English column header and
  footers printed next to the French ones. Version `1.2.0` adds `[V]` visitor entries, Mixed Team pages
  and the 2-judge Handstand event (all three above). Version `1.3.0` reads pages with only the English
  header (and the `ISS MMS` footer), entries without an age group, points-only dive lines (no running
  total or rank after, so `rank_after` is NULL), synchro pairs on two lines, the synchro panel rules,
  high diving, the rip contest and the repechage round (all above). Two `1.3.0` rules skip printed
  data, with one problem each: an individual event whose title names no sex is dropped (`event title
  names no sex`; the Westerns 2026 novelty pairs), and a page whose meet line names another meet is
  skipped (`page of another meet`; that meet's own booklet reads it). A `1.3.0` booklet with no cover
  dates takes the first and last day of its timetable rows, else of its results pages' `Imprimé:` print
  stamps; print-stamp dates are left out of the results fingerprint, so two exports of the same
  undated results printed on different days still link. Version `1.4.0` works out a final's carried
  prelim points when its dive lines print points only and the booklet prints the matching prelim (all
  of the prelim total, half of it, or its first dives; with no matching prelim the entry total is
  checked as before), reads titles that start with `Open` and name no sex as mixed (`Open Other` stays
  dropped), the `Mixed`/`Mixe` entry group and the `E` position letter, and checks a synchro event
  scored with the individual rule by that rule (one problem). It skips, with one problem each, a relay
  of teams printed as entries under the group `Mixed`/`Mixe` and slots printed `Nom` or `Name`, and
  drops an all-zero copy of an entry. Version `1.5.0` reads the older ISS
  layouts of the archive seasons: an entry group printed as a bare letter or `Autre`, a balk
  printed as `Balk` (a penalty of 2), a print stamp or `PANEL A` alone on its line, the DV Scoring
  Manager credit, a platform height alone on its line, a synchro pair on one line (`A / B`), a
  final's carried points from a prelim titled with no round word, and the title words `Semis`,
  `Semi-A`, `Tier I`, `Senior Espoir` and a roundless `Mixed`. Version `1.6.0` reads a `Combiné`
  ranking as a mixed event when the booklet prints no women's or men's event of its age group and
  apparatus; otherwise the ranking repeats those events, or copies them with all-zero totals, and is
  dropped with no problem. Version `1.7.0` reads a first results page that prints the venue where the
  meet line goes (the meet name and venue come from the first page that prints both, and a page that
  prints the venue alone reads as the same meet), a DD glued to the dive code by the text extraction
  (`1.6401C` is DD 1.6 and dive 401C), and an entry group printed as a sex and a group letter (`MB`,
  `FA`) with a number in the club column, read as that group with no club; the same two letters with
  no number after them stay a club. Version `1.8.0` leaves the venue empty when its line only
  repeats the meet name, holds the ISS template text (`Competition, Location`) or holds only a date
  (`13-14 avril 2013`). Version `1.9.0` reads an event printed only as standings: rank, divers, club
  and printed total, with no dives. Version `1.9.1` leaves a team event printed only as standings
  unread. Version `1.10.0` adds the problem `event printed, not imported: <title>` on the
  first title line of each own-meet results page whose title no returned event carries (a
  `Combiné` dropped for its girls' and boys' events excepted). Version `1.11.0` reads the entry
  group `High Dive` and the title words `High Dive Platform` as high diving
  (`Womens High Dive Platform Prelims`). Version `1.12.0` reads the platform events of one sex and
  age group with a dive printed above 10 m as high diving, and a roundless title printed again with
  the same divers, whose totals carry the first page's, as that event's final. A score sheet printed
  unfilled (every dive not performed, total 0) never replaces a standings row that prints a total; this
  was added without a version rise, and migration `0036` marks the stored files it changes for one
  re-read. An event with every total 0 and no dive performed is left out; migration `0037` marks the
  stored files that held one. The version is
  `BOOKLET_PARSER_VERSION` in
  `src/ingest/booklet.ts`; the CLI stamps it on every parse. Unknown lines stay in `problems`.
  The tier mark, the tiered and mixed group codes, and the dive lines with no position letter, a dot
  for the DD or a glued first score were added without a version rise, so stored booklets are not
  re-read: they apply to new and changed booklets. So were, in hand-made lists, a club code glued to a
  surname with an apostrophe or a second capital, the Masters and Novice headings that divide two
  lists, and Canadian Masters, World Series, World Cup, world championship and FINA meets as national or
  international ones. A new file that reprints a stored meet holding
  one of those lines has another results fingerprint and becomes a second meet, and `parser_version`
  `1.12.0` does not show which of the two readings a file had.
- The nightly run re-reads stored booklets first, then stores new booklets with the rows left, so after
  a reload migration the published meets come back before new, unpublished booklets use the day's
  writes. `scripts/nightly.ts` runs `bun run ingest --reread --max-rows <left>`, where `<left>` is what
  the UTC day's 1,000,000-row budget still holds (it resets at 00:00 UTC); the new-booklet
  pass follows whenever the re-read printed its summary. The re-read fetches each stored file whose
  `parser_version` is older than the current one from the authenticated
  `GET /api/ingest/raw/<sha256>` route, checks its SHA-256, parses it and POSTs it with `reread: true`.
  It never visits a source site and never uploads a stored file again. An equal or newer stored version
  is a skip that writes nothing. Both passes attempt a booklet only while 19,000 rows
  (`BOOKLET_ROW_CEILING`) still fit in `--max-rows`.
- The Worker enforces that same 1,000,000 rows per UTC day for every ingest caller, not only the
  nightly. Before each mutation (`POST /api/ingest`, `PUT /api/ingest/calendar`,
  `POST /api/ingest/candidates`, `POST /api/ingest/merges`) it reads today's `ingest_write_budget` row. At 1,000,000 or more it
  answers 429 `ingest_daily_write_budget` and writes nothing; otherwise it runs the batch and adds the
  `rowsWritten` the route returns with one additive upsert. A batch that throws charges nothing.
  The read and the add are separate, so concurrent calls can both read a total below 1,000,000; the
  serial nightly normally has one admitted batch at the threshold, assuming its charge succeeds. A
  full-size booklet is about 250,000 metered rows, estimated at one written row per index entry (the
  Cloudflare pricing FAQ says "at least one"), not a proven provider maximum. Concurrent requests
  multiply that estimate by the number in flight, including several requests from one credential, so
  the overshoot is bounded by the admitted in-flight batches at roughly n × 250,000 metered rows: the
  cap does not serialize callers. A failed post-commit charge returns 500 and leaves the counter low
  while the batch stays committed; the batch is never rerun and the add is never retried blindly. The
  counted total excludes the audit log, the counter row, admin rows and R2 storage, and the provider's
  metering of a rolled-back batch is unknown (including an `entry_diver` unique failure caused by an
  admin merge). A booklet request is also capped at 50,000 planned table rows
  (`INGEST_REQUEST_ROW_CEILING`; 413 `ingest_request_row_ceiling`) and a candidate request at 19,000
  pairs (413 `ingest_candidate_pair_ceiling`). On the coded 429 the nightly defers the rest of the
  pass and reports `Worker daily write limit reached; <n> booklets deferred`.
- A meet is identified by its results. `meet.results_fingerprint` is the SHA-256 of the parsed meet and
  events with every printed field in order, without source line numbers and without the problem list.
  Equal fingerprints are the same meet: a new file with equal results becomes a second row of
  `meet_source` and writes no results. `meet_source` lists every file that printed a meet.
  `meet.source_file_id` is the one file whose result rows are shown (with its line numbers).
  When a re-read makes two meets equal, the one whose files were fetched first keeps its id and slug, the
  publication flags are combined (a meet is published if either was, unless a person unpublished either
  in `/admin`, a `data_fix_log` mark with `old` 1: then it stays unpublished, keeps that mark, and the
  Worker logs a warning when one of the two was public; the Ontario hold of migration `0031` and a data
  fix's second-copy mark never hide a public meet), and the other slug redirects to it
  with a `301`; an unpublished meet stays inaccessible under every slug.
- One changed booklet is one atomic D1 batch of at most 40 statements. It replaces the result rows and the
  `source_file` parse record together, or not at all; a guard in the first statement aborts the whole
  batch when the version, the file-to-meet link or the fingerprints changed since they were read. Divers,
  aliases, clubs, hidden flags and merge decisions are never touched. Derived sex is recomputed from the
  preserved evidence for the names in the new results and for the current owner of every alias the old
  entries used; that owner is resolved inside the batch, so an admin merge that moved the alias to
  another diver in the meantime is still refreshed. The response reports the batch's D1 `rows_written`.
- Private handler failures log the handler, the error's name and the route pattern (`/athletes/:id`, or `unmatched`) only, never the error's message, stack or database diagnostics, the path, the query or personal data; the one exception is the database's own message about a limit or reset of itself, which names no data. Handled failures return generic error payloads marked `no-store` with `X-Robots-Tag: noindex`.

## Live meets

```mermaid
sequenceDiagram
  participant C as Cron (5 min)
  participant L as LiveMeet DO
  participant I as ISS-Live
  participant D as D1
  participant P as Phones
  C->>L: start(meet)
  loop alarm every 10 s
    L->>I: GET live fragment
    L->>L: parse, diff with last snapshot
    L->>D: write changed dives and ranks
  end
  P->>L: GET /api/live/:meet (every 10 s)
  L-->>P: snapshot JSON
  I-->>L: meet marked complete
  L->>I: GET final event PDFs
  L->>D: write final results
  L->>L: stop alarm
```

- The fragment URL only appears while a meet is running. Capture it at the next ISS-Live meet (M4 in
  the plan). Its page script re-fetches `<page>.aspx?s={random}&w=<area>` every 10 s.
- Phones poll every 10 s. No WebSockets until polling proves too slow. Sepay made the same call
  (decision 29).

- Only published meets (`meet.published = 1`) and non-hidden entries (`NOT_HIDDEN`: entry has no participant with `hidden = 1`) appear in results. A meet that starts on or after 2026-08-15 (`AUTO_PUBLISH_FROM` in `worker/auto-publish.ts`) is published by the nightly's publish step once it is parsed, has events and passes every check the admin Meets list shows, and so is a meet of any date in a province other than Quebec that `PROVINCES_PUBLIC` lists; a meet read from the results database, any meet that starts before 2010-09-01 (`NEVER_AUTO_PUBLISH_BEFORE`), any other meet before 2026-08-15, a meet with no start date and a meet that fails a check wait for the owner, who also unpublishes: a meet unpublished in `/admin` is recorded in `data_fix_log` (`owner`, `hide`), and it and a second copy of it under another file stay unpublished through every import until the owner publishes it; the nightly report names the reason of each meet it leaves alone and says how many fall 2026 meets are already published. A whole entry is suppressed if any participant (including a synchronised partner) is hidden. A re-read that creates a diver in a meet that held a hidden athlete inserts that diver hidden with `hidden_by_reread = 1`; /admin/status lists it until the owner keeps it hidden or unhides it, and either click clears the flag.
- Club and meet counts represent distinct participants and distinct published meets through visible entries only; private-only clubs answer 404.
- Results app pages and API responses send `Cache-Control: no-store` and `X-Robots-Tag: noindex`, under strict CSP (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`).
- Public athlete profile pages end with the note "To hide this profile, write to the address given in the privacy policy." / "Pour masquer ce profil, écrivez à l'adresse donnée dans la politique de confidentialité." and a link to `/privacy` (`/privacy#en` in English); no `mailto:` or email address is exposed. `/settings` shows the same note for any profile and links `/privacy` and `/support` (`#en` in English). A hidden athlete (`diver.hidden = 1`), or an athlete seen only in unpublished meets, appears nowhere in the public app, search or the diver index (`/athletes/index.json`). A phone that saved such a page for offline viewing deletes its copy the next time it opens that page online; other saved pages that listed the athlete refresh only when they are opened online. A phone's saved diver index, the web page's or the app's, drops such an athlete at its next daily refresh.
- Results app UI uses a responsive cyan shell (`#164e63` light / `#083344` dark, active `#155e75` / `#164e63`, indicator `#67e8f9`):
  - At `1280 px` and above: a `240 px` left rail collapsible to `64 px` via cookie `diveten-app-rail=collapsed|expanded` (`Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`). The collapse/expand link (`rail=collapsed|expanded`) is consumed and 302-redirected to the resulting absolute URL with other query parameters intact. Generated preference/language links and the rail redirect retain the original origin, pathname (including a double-slash pathname), and unrelated query parameters. Both language controls remain reachable in the collapsed rail state, and the brand link retains its accessible name when collapsed. The `rail` parameter counts only on a request from DiveTen itself, like `follow`, `unfollow`, `lang` and `province`.
  - Below `1280 px`: a sticky `56 px` mobile bar painted in the cyan rail colour (`#164e63` light / `#083344` dark) with the shared local blue/white 10 brand mark, and a fixed bottom tab bar with five tabs (Compétitions, Calendrier, Athlètes, Clubs, Réglages; at least 44 px targets, `padding-bottom: env(safe-area-inset-bottom)`, `viewport-fit=cover`). No drawer, no tablet tabs.
  - The rail footer stacks a FR/EN segmented control (two equal 44 px options, the current one filled and marked `aria-current`) above the collapse link (20 px icon plus a one-line label; icon-only with `aria-label` and `title` when collapsed). On phones the language switch is in the top bar; `/settings` has no switch of its own, only a line saying where it is. Detail pages open with a top bar holding the breadcrumbs: `64 px` tall from `1280 px` (level with the rail brand block), `48 px` below, inset like the page content. Ancestors are muted links and chevrons separate the steps; the current page is plain text in the text colour. Every crumb stays on one line and ends with an ellipsis when too long, with the full text in `title`. Below `640 px` only the parent and the current page show.
  - Below `640 px`: the meets and clubs lists show two-line rows: the name (with the meet's level), then one muted line (a meet's dates, venue, events and athletes, the venue cut short when the line is full; a club's code when it differs from its name, then its athletes and meets); the whole row opens the meet or club, and a month group of meets renders only near the screen (`content-visibility: auto`). Club-detail athlete and meet lists render as readable cards, and dives display a 3-group card layout (row 1: round, dive code, degree of difficulty; row 2: wrapping judge scores with struck-through dropped scores; row 3: penalty, points, running total, and rank with per-cell wrapping, where each phone footer cell stacks its label over its wrapping value while all footer cells remain in the third card group). A team entry's dive card puts who dived (one diver, or the synchro pair) on its own first row, then round, dive code and degree of difficulty, then the judge scores, then penalty, points and running total; it has no rank cell, since team pages print no rank after a dive. At `640 px` and above dives remain a semantic table: 7 columns, 8 when a dive on the page has a penalty (the Pénalité column shows only then), or for a team a Diver column after the round and no rank column.
  - Result table column headers, not the page title, stick beneath the 56 px mobile bar on viewports below 1280 px or to the top of the viewport on desktop (1280 px and above).
  - Event-table numeric total links stay on one line, and the table reserves their intrinsic width.
  - Canonical routes: `/meets`, `/meets/:slug`, `/meets/:slug/:eventOrdinal`, `/meets/:slug/:eventOrdinal/:entryOrdinal`, `/clubs`, `/clubs/:id`, `/calendar`, `/athletes`, `/athletes/:id` (`?view=board` for results by board), `/athletes/index.json`, `/settings`. Legacy `/divers` and `/divers/:id` return `301` to `/athletes` and `/athletes/:id` with query string intact.
  - Server search and sort: `/meets` supports `q` (name/venue) and sort (`name`, `dates`, `events`, `athletes`; default `dates desc`) and `level` (`regional`, `provincial`, `national`, `international`; any other value is ignored). Without `q` the list shows only this season, the season (1 September to 31 August) of the newest published meet with a start date; older seasons and undated meets sit behind « Afficher les saisons précédentes », a link to the same URL plus `seasons=all`. A search covers every season. Sorted by date, the list opens a heading per start month, undated meets last under "Date inconnue"; `/clubs` supports `q` (code/name) and sort (`name`, `athletes`, `meets`; default `name asc`) and lists one Club column, the code under the name only when they differ; dates sort uses valid UTC start dates with missing/invalid dates kept last in both directions. `/calendar` supports `view` (`list`, the default, or `month`), `q` (title, place or Sportity code, accents and case ignored), `sort` (`dates`, `name`, `level`; default `dates asc`) and `dir` (`asc`, `desc`). The month view also takes `month` (`YYYY-MM`, kept between the season's first and last months and today's) and `day` (`YYYY-MM-DD`, the day listed under the grid). Weeks start on Sunday. Each of the three pages sorts from one row of chips at every width (Trier par / Sort by): a chip sorts by its key, `dates` newest first on `/meets` and every other key ascending, and the active chip shows ↑ or ↓ and flips the direction. Explicit language (`lang=fr|en`) is retained across search form submissions and sort links.
  - **Meet level.** `meet.level` when set in `/admin`, else read from the normalized meet name, first match wins: regional (`\bREGION`, `FRJQ`, `QUALIFICATION DES JEUX DU QUEBEC`), international (`INTERNATIONAL`, `CANADA CUP`, `COUPE CANADA`), national (`\bNATIONA`, `CANADA GAMES`, `JEUX DU CANADA`), provincial (`\bPROVINCIA`, `JEUX DU QUEBEC`); otherwise none, and the meet shows only under Toutes (`worker/app/level.ts`). `/api/v1/meets` sends the same level.
  - Interactive navigation links, shell and brand controls, breadcrumbs, search controls, sort and filter chips, and standalone content links (table and list rows, followed divers, settings rows) provide a minimum touch target size of 44×44 px. Links inside running text (paragraphs, meta lines, the diver's club line, the privacy and preview notes) stay inline, as WCAG 2.5.8 allows, so the text around them keeps its spacing.
  - **Page script.** `/app.js` registers the service worker. On `/athletes` it saves the diver index in Cache Storage `diveten-index-v1`, downloading it when none is saved, or when the saved one is over 24 hours old and the browser is online. It searches that index when a search is submitted offline, or when the page served is the saved Athlètes page for a different query. It runs the server's rule: a normalized query of at least 2 characters, found anywhere in an alias, sorted by display name, 50 shown. It builds the results with DOM calls, under a note giving the index's date.
  - **Service worker.** `/sw.js`, scope `/`: network first, never `/admin*` or `/api/*`, stores only 200 same-origin responses, keeps the newest 200 pages, precache `diveten-v1`, pages `diveten-pages-v1`, and it keeps the page's `diveten-index-v1` when it activates. Every page names its language and province (`Content-Language`, `X-DiveTen-Province`): one that differs from the saved pages drops them first. `/athletes/index.json` passes through untouched, so it never lands in the page cache. A failed navigation to `/athletes` with a `q` and no saved copy gets the saved `/athletes?lang=<lang>` or `/athletes` page, whose script searches the saved index; failing that, the offline page. Redirects and 401s pass through. A page that answers 404 or 410 online, such as a hidden athlete or an unpublished meet, has its saved copy deleted; a phone that doesn't open it online again keeps the copy until its site data is cleared. A navigation carrying `follow`, `unfollow`, `lang`, `rail` or `province` whose referrer is not DiveTen itself (or is empty) is left to the browser, with no `respondWith`, so the Worker sees the browser's real `Sec-Fetch-Site`.
  - **Diver index.** `GET /athletes/index.json` answers `{"generatedAt", "divers": [[id, displayName, club, [normalized aliases]], …]}`. It is sorted by display name and lists exactly the divers search can find: not hidden, with a visible entry in a published meet. `club` is the club code of the diver's newest visible result outside team events that names one, or null; search results, on the web and from `/api/v1/athletes`, show the same club. It is `no-store` and `noindex` behind Access. `GET /api/v1/athletes/index` sends the same stored body unchanged, with the API's headers. Each province has its own list: the page asks for the one it shows (`?province=`, the cookie's otherwise), and the Worker stores the meets, clubs and diver lists of another province apart from Quebec's in R2. The iOS app keeps its own copy of each (`diver-index.json` in its caches for Quebec, `diver-index-ON.json` and so on) and downloads it again when Athlètes opens and that copy is over 24 hours old by the device's clock. `generatedAt` moves only when the data changes, so the app does not use it for that rule. The body is built once per data change and stored in R2 under `derived/athletes-index.json`, its custom metadata `version` set to the `data_version.version` it was built from and `format` set to `DIVER_INDEX_FORMAT` (`diverIndexJson` in `worker/app/data.ts`). A read whose stored copy carries both the current version and the current format returns that copy; otherwise (no stored copy, another version or another format) the Worker reads the version and the divers in one D1 batch, replaces the stored copy and returns the new body. Every write that can change the list adds 1 to the version in the same D1 batch (`bumpDataVersion` in `worker/db.ts`): each booklet `/api/ingest` stores, and each /admin publish or unpublish, meet edit, diver or club rename, hide, unhide, diver or club merge, and merge undo. The route writes nothing to D1. Diver search (`/athletes?q=`, `/api/v1/athletes`) reads the same stored copy, and each Worker isolate keeps one parsed copy of it in memory, tagged with the database, format and data version it was built for (`searchVisibleDivers`). Every search reads the version row; while the database, format and version all match, it reads nothing else, and when one of them changes the isolate parses the stored copy again, rebuilding it first if it is out of date. A cold isolate builds its copy on its first search. The meets list (`/meets`, `/api/v1/meets`) is stored the same way under `derived/meets-list.json` with format `MEETS_LIST_FORMAT` (`listPublishedMeets`); no copy of it is kept in memory. The clubs list (`/clubs`, `/api/v1/clubs`) is stored the same way under `derived/clubs-list.json` with format `CLUBS_LIST_FORMAT` (`listVisibleClubs`); no copy of it is kept in memory. A format is the copy's encoding number, a hyphen and an 8-digit hex hash of the copy's SQL (`formatTag`): a deploy that changes the SQL changes the format by itself, and the encoding (`DIVER_INDEX_ENCODING`, `MEETS_LIST_ENCODING`, `CLUBS_LIST_ENCODING`) is raised by hand only when the copy's JSON layout changes; either way the first read after that deploy rebuilds the copy. When R2 fails, these routes still answer from D1: a failed read counts as a miss and a failed store is skipped, and both log the R2 error with the copy's key (`R2 read failed, building from D1`, `R2 write failed, serving the built copy`).
  - **Manifest.** Requested with `crossorigin="use-credentials"` because Access covers it.
  - **Province cookie.** `diveten-province`: a province code, `Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`. Set only by `?province=` (answers 302), only for a province the reader may choose, and only on a request from DiveTen itself; without it, or once the province is closed to the reader, the lists show Quebec.
  - **Follow cookie.** `diveten-follow`: dot-separated UUIDs, newest first, at most 30, `Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly` (+ `Secure` on https). A follow while 30 divers are followed is refused: the 302 adds `notice=follow-limit` and sets no cookie, and the diver page then says « Vous suivez déjà 30 plongeurs. Cessez d'en suivre un pour en ajouter un autre. » with a link to the Suivis list. Nobody is dropped to make room; a successful follow or unfollow drops `notice`. It is set only by `?follow=` / `?unfollow=` (both answer 302), and only on a request from DiveTen itself: when `Sec-Fetch-Site` is a value other than `same-origin` or `none`, the Worker answers 302 to the same URL without `follow`, `unfollow`, `lang`, `rail` and `province` and sets no cookie. It writes nothing to D1. A diver merged away in `/admin` is recorded in `diver_merge`: the app maps an id in the cookie to the diver that was kept, and `/athletes/<discarded id>` answers 301 to the kept diver. `/athletes` lists each followed diver with the first result of their newest published meet, the same row the diver page lists first; events carry no date or time, so within a meet the booklet's order stands. Pages send `follow` and `unfollow` from one toggle button: a GET form to the page's own path that carries the page's other query parameters (such as `view=board`) and ends in `#follow-<id>`, so the reader lands back on the button. It sits at the top right of the diver page's header card, on each Suivis row of `/athletes` (whose heading counts them, "Suivis (2)") and on each followed row of `/settings`. Its name stays "Suivre <name>" / "Follow <name>" in both states; `aria-pressed` and a filled amber star show that the diver is followed. Search results mark a followed diver with a filled star and the screen-reader text "Suivi" / "Following"; the offline search `/app.js` builds has no mark, since the cookie is HttpOnly.
- Original files and parsed data live in R2 and D1, never in git. Tests and docs use made-up names.
- Link to the original PDF; do not re-host it.
- Nothing is fetched from World Aquatics' site or API (its terms forbid collection). A result book of a
  FINA meet is read only where an approved publisher links it.

## Costs and limits

| Item | Limit | Fit |
|---|---|---|
| Worker requests | Free: 100k/day. Paid ($5/month): 10M/month included. | Phone polling goes through the Worker. One live day with 200 phones polling every 10 s for 6 h is about 432k requests, so live meets need Paid. |
| Worker CPU | Free: 10 ms per request | Too tight for parsing in the LiveMeet object. Another reason for Paid before the first live meet. |
| D1 | Free: 500 MB per database, daily row read and write caps (enforced since 2026-09-01). Paid: 10 GB per database; 50 million rows written and 25 billion read a month included. | A Quebec season is roughly 70k dive rows (estimate). Re-reading all 26 stored booklets once (parser 1.1.0) wrote about 195,000 rows in the local rehearsal, and the archive backfill (2014-15 included) wrote 1,077,570 rows on a local copy: each is more than one Free day (100,000 rows); under Workers Free the nightly wrote at most 90,000 rows a UTC day. On Workers Paid (since 2026-11-22) it writes at most 1,000,000 rows a UTC day across both passes and both of the day's runs, at most 31 million a month (62% of the 50 million included, which every database of the account shares), and a full reload spreads over a few nights. The largest single booklet wrote 18,400 rows, and the backfill grew the database to about 191.2 MB (Workers Free allowed 500 MB; Paid allows 10 GB). These are local measurements, not a quota guarantee. One load of the admin Meets list on the local copy of the 304 old-meet booklets (298 meets) read 1,319,636 rows before the stored checks (26.39% of the 5,000,000 rows a Free day reads). Now the first load with no stored copy reads 1,279,163 rows (25.58%), and a load with no results change, such as after a publish or a meet edit, reads 951 rows (0.02%). The first load after renaming a diver with results in 1 meet reads 9,277 rows (0.19%); after renaming one with results in 60 meets, 439,068 rows (8.78%); and after the 304-booklet re-read at parser 1.11.0 (one meet's results changed), 3,544 rows (0.07%). A write whose ids reach more than half the meets, or a copy more than 1,000 writes behind, rebuilds every meet. One check-detail request (`GET /admin/api/meets/<slug>/checks`) on the same copy read at most 25,118 rows (the largest of 298 meets) and 2,433,157 rows for all 298 together. |
| R2 | Free: 10 GB storage | Original PDFs and HTML, and stored copies, one JSON file each: the season ranking, one per season (`derived/season-ranking/<season>.json`), a club's best results, one per club (`derived/club-bests/<id>.json`), the rest of a club page (athletes, meets and stats), one per club (`derived/club-page/<id>.json`), the totals a personal best is placed among, one per board, sex and age group (`derived/place-pool/<apparatus>/<sex>/<age group>.json`, totals and clubs, no names), all built on the first read after a data change and checked against `data_version.version` like the diver index, the DDs booklets print by dive code (`derived/dive-dds.json`, rebuilt at most once an hour because its query reads every published dive row), the diver index (`derived/athletes-index.json`, which diver search also reads and `/api/v1/athletes/index` sends), the meets list (`derived/meets-list.json`), the clubs list (`derived/clubs-list.json`) and the admin Meets list's result checks (`derived/admin-meet-checks.json`, checked against `results_version`, with each meet's club ids for the "club printed in no other meet" count); also the names of the last publish run's meets (`publish/last-run.json`). |
| Durable Objects | Available on Free and Paid | One object per live meet. |
| GitHub Actions | `diveten` is public; its jobs run on self-hosted formik runners and throwaway macOS VMs on the Mac mini Mixik, and pull requests are limited to collaborators | CI and deploy run on pushes/PRs. No ingest runs on GitHub Actions. |

Pilot: $0. Since 2026-11-22: Workers Paid, $5/month plus usage beyond the included amounts.

## Decisions

| Choice | Why | Instead of |
|---|---|---|
| Cloudflare, the personal account already used by `717ai-prod`, `721probe` and `723atlas` | $0–5/month, no server, deploys from CI | Render (Taiichi), EC2 + RDS (Sepay, about $46/month) |
| Ingest only on Formik, from a pinned chat's schedule, re-reads included | GitHub schedules ran ~8 hours late and apt mirrors flaked, so the GitHub Actions ingest workflow was removed; Formik already has `bun` and pinned `pdftotext`, while Workers Free allows 10 ms CPU per request. | A GitHub Actions ingest workflow (cron or manual), or parsing inside a Worker |
| D1 | No connection pool to manage (`721probe` had to cap Hyperdrive under Aiven's 20 connections) | Postgres |
| Fuzzy name matching in TypeScript, in the ingest job | D1 has no `pg_trgm`. A few thousand divers fit in memory. | Database-side matching |
| Durable Object for live polling | One timer per meet, nothing runs between meets | pg-boss on a server (Sepay), BullMQ on Redis (Taiichi) |
| Kysely for SQL | Typed SQL with no ORM layer; same tool as Sepay | Prisma, Drizzle |
| Installable web app first, then a native SwiftUI iOS app for the App Store (Den, 2026-11-14) | The web app works on any phone with no store review; the iOS app reads the same data through `/api/v1` | A Capacitor wrapper around the web app |
| Cloudflare Access on `/admin` | No login code to write | Kinde, Cognito |

Not used: Next.js and OpenNext, Redis, BullMQ, Datadog, OpenTelemetry, Terraform, CDK, Kubernetes.

Exit path: parsers and domain logic are plain TypeScript, and SQL goes through Kysely. If the project
outgrows Cloudflare, move to Sepay's shape: Fastify, Postgres and pg-boss on one server behind a
Cloudflare Tunnel, switching the Kysely dialect.

## Later

| Feature | Added piece |
|---|---|
| Diver profiles, personal bests, rankings | SQL views or tables rebuilt after each ingest |
| More sources (Jeux du Québec, DiveRecorder, DiveMeets) | One parser per source, same ingest batch format |
| Push alerts for a followed diver | Web Push sent from LiveMeet. On iPhone this needs the app on the home screen (iOS 16.4 or later). |
| App Store | Done as the native SwiftUI app in `ios/` (M8 in `PLAN.md`), reading `/api/v1`. No Google Play app is planned. |
| Scoring at the pool | LiveMeet becomes the single writer for a meet. Pool Wi-Fi is the risk. |
