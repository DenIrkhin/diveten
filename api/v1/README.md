# DiveTen API v1

This is the JSON API the iOS app uses, version 1: reads, plus two requests a person sends
(Requests, below). The files in `fixtures/` are the contract of the reads: the Worker serves every
route below (`worker/api/v1.ts`, since `diveten-api-v1`), and
`test/api-v1.test.ts` checks that each reply equals its fixture, using made-up data; the diver list's `generatedAt`, the time the stored list was built, is checked as a time rather than against the fixture.
`ios/DiveTenKit`'s `ContractTests` decode every fixture.

## Access

Every route except the three public paths below sits behind the same Cloudflare Access application
as the app pages: the same people who can open the site. The app signs in through Access in Safari's
login sheet, gets its Access token from the one-time code at `/api/v1/app-sign-in/exchange` (App
sign-in, below), and sends it as the `cf-access-token` header; Access then adds
`Cf-Access-Jwt-Assertion`, which the Worker checks as for the pages (`worker/admin/auth.ts:44`).
The API answers under `https://diveten.com` and `https://diveten.i-den.click`: both names are in
the same Access application and neither redirects to the other. App versions 1.0.0 to 1.0.2 call
`diveten.i-den.click`; 1.0.3 and later call `diveten.com`.
Three exact paths on `diveten.com` only are public, through a Cloudflare Access bypass:
`/.well-known/apple-app-site-association` (Apple fetches the file without a login),
`/api/v1/app-sign-in/callback` (the universal link must not bounce to a login page) and
`/api/v1/app-sign-in/exchange` (the app holds no token yet at that step). There is no wildcard
bypass. The start, the legacy route and every read stay behind Access, and the app holds no service
token (Den, 2026-11-14). A missing or expired session gets Access's redirect to its login page, or a
401/403; the app shows sign-in.
A request that reaches the Worker without a valid assertion gets `401` JSON, and `503` when the
Worker's Access settings are missing.

## App sign-in

The app's "Se connecter" opens `GET /api/v1/app-sign-in/start` in Safari's login sheet
(`ASWebAuthenticationSession`, ephemeral: no cookies shared with Safari). The query needs exactly one
each of three parameters: `state` (64 lower-case hex digits the app keeps in memory),
`code_challenge` (43 base64url characters: the URL-safe SHA-256 of a secret verifier the app keeps in
memory, the PKCE challenge) and `code_challenge_method=S256`. Other parameters are ignored. A
missing, repeated or malformed one of the three gets `400`
`{ "error": "invalid_request", "params": [ … ] }`, `params` being the sorted parameter names received
(never values), and never a redirect; the Worker logs only those names. Access asks for the login
first, where a passkey or an emailed code both work. A
passkey cannot work in a web view inside the app: its relying party is the Access team domain on
`cloudflareaccess.com`, which cannot name the app as a `webcredentials` app.

The Worker stores the verified Access token encrypted (AES-256-GCM, a key derived from a new
one-time code) and answers `302` to the fixed callback
`https://diveten.com/api/v1/app-sign-in/callback#code=<code>&state=<state>`. The code is 32 random
bytes, base64url without padding (43 characters), valid once, for at most 60 seconds and never past
the Access token's expiry. It travels in the URL fragment, which a browser never sends to a
server; the Worker stores only its hash and never logs it. The callback is a universal link only
DiveTen can claim (associated domains `applinks` and `webcredentials` for `diveten.com`); the sheet
hands it to the app, which checks the scheme, host, path and its own `state`.

The app then sends `POST /api/v1/app-sign-in/exchange` with a JSON body of exactly `code` and
`code_verifier` (43 to 128 characters of `A-Za-z0-9-._~`; the app sends 32 random bytes in
base64url). The Worker answers `200` `{ "token": … }` once. `400` `invalid_request` means a bad
content type, body (over 1 KB, not JSON, other keys) or value, and is answered before any database
call. `400` `invalid_grant` means an unknown, expired or already used code, or a wrong verifier; a
wrong verifier does not use up the code. The reply has `cache-control: no-store` and no CORS
headers.

A browser that opens the callback shows only the page "Open DiveTen to sign in."; nothing from the
request is reflected. The start, the exchange, the callback and
`/.well-known/apple-app-site-association` answer `404` on `diveten.i-den.click`.

Legacy route: while `LEGACY_APP_SIGNIN` is `on`, `GET /api/v1/app-sign-in?state=<state>` still
answers `302` to `diveten://signed-in?state=<state>&token=<the Cf-Access-Jwt-Assertion value>` on
both hosts, for builds 1.0.0 to 1.0.3, which sign in only that way. While it is `on`, the risk
remains for every signed-in Access user on both hosts, whatever app version they run: the route
hands the token to whichever app claims `diveten://`, and a signed-in person who accepts the "Open
in …?" prompt gives it away. We propose to retire the route 30 days after the fixed release; the
team then sets `LEGACY_APP_SIGNIN` to `off`. After that the route answers `410` with the page
"Mettez DiveTen à jour pour vous connecter. / Update DiveTen to sign in.", no redirect and no token.
Tokens already stored keep working until they expire. A new-route error never falls back to the
legacy route.

## Conventions

- GET and HEAD only (another method gets `405`), except `POST /api/v1/app-sign-in/exchange`, `POST /api/v1/athletes/{id}/hide-request` and `POST /api/v1/sign-in-removal`; camelCase keys; every key always present, `null` when empty.
- Dates are `YYYY-MM-DD` strings; `updatedAt` and the diver list's `generatedAt` are ISO 8601 UTC times; numbers are JSON numbers.
- `scores` is an array (judges in printed order). `diverPositions` lists, for a team dive, the
  1-based places in the entry's `divers` list of the divers who did it, or is `null` when every
  diver did. `performed` is a boolean.
- An event's or entry's `ordinal` is its number in the booklet, the same number the web URLs use;
  real data counts from 0. A calendar entry's `position` is its place on the season page, also
  from 0.
- A dive's `round` is its number. An event's `round` is `prelim`, `semi`, `final`, `repechage` or
  `null`.
- `apparatus` is `1m`, `3m`, `platform`, `synchro_3m`, `synchro_10m`, `team`, `handstand`,
  `high_diving`, `rip` or `null`, and new values may appear (`worker/db.ts:43-54`).
- Meet `level` is `regional`, `provincial`, `national`, `international` or `null`: the level set in
  /admin, else the one read from the meet's name (`worker/app/level.ts`); new values may appear, as
  for `apparatus`.
- `sex` is `F`, `M`, `X` or `null`.
- Entry `status` is `ranked`, `exhibition` or `visitor`.
- An entry's `hasDives` is `false` when the booklet prints the entry only in the final
  standings, so its entry reply's `dives` is `[]`; else `true`. The event reply's `entries`, the
  entry reply's `entry`, and each athlete result's `entry` carry it.
- Calendar `section` is `provincial`, `other` or `regional`.
- Replies carry `cache-control: no-store`, as the app pages (`worker/app/index.ts:91-96`).

## Rules

- Published meets only. Entries with a hidden diver are left out, and a hidden diver is not found
  (`worker/app/data.ts:3-4`).
- A former meet slug answers with the canonical meet, and a merged diver id answers with the kept
  diver: the reply's `meet.slug` or `athlete.id` shows the change. The web redirects (301)
  instead; a JSON client is simpler with one answer.
- `apiVersion` rises only for a change that breaks the app (a removed or retyped key). A new key
  does not change it.

## Provinces

Codes are `QC`, `ON`, `BC`, `AB`, `SK`, `MB` and `NL`. `info` lists in `provinces` those this
account may read: `["QC"]`, or all seven for the owner and, once `PROVINCES_PUBLIC` is `on`, for
everyone. Offer a choice only when there is more than one.

- `meets`, `rankings`, `clubs`, `athletes`, `athletes/index` and `calendar` take `province`, `QC`
  when absent. A code the account may not read, or any other value, is `404`. `QC` holds national
  and international meets too, and the other provinces' meets that were published before provinces
  existed; only it has a calendar.
- A meet, athlete, club or dive asked for by id needs no `province`: it answers with what the
  account may read.

## Routes

| Route | Query | Fixture | Reply |
|---|---|---|---|
| `GET /api/v1/info` | | `info.json` | `apiVersion` (1), `signedInAs`, the Access email or `null`, and `provinces` (Provinces, above) |
| `GET /api/v1/app-sign-in/start` | `state` (64 lower-case hex), `code_challenge` (43 base64url), `code_challenge_method=S256`; exactly one of each, others ignored | | `302` to the fixed HTTPS callback with `code` and `state` in the fragment; `400` `invalid_request` (App sign-in) |
| `POST /api/v1/app-sign-in/exchange` | JSON body `code`, `code_verifier`; public | | `200` `{ "token": … }`; `400` `invalid_request` or `invalid_grant`; `405` with `allow: POST` |
| `GET /api/v1/app-sign-in/callback` | public | | `200` page "Open DiveTen to sign in."; nothing from the request is reflected |
| `GET /api/v1/app-sign-in` | `state`, 64 lower-case hex | | Legacy, for builds 1.0.0 to 1.0.3: `302` to `diveten://signed-in?state=…&token=…` while `LEGACY_APP_SIGNIN` is `on`; `410` update page when it is not; `400` `bad_state` |
| `GET /api/v1/meets` | | `meets.json` | Published meets, newest start date first, undated last, each with its `level` |
| `GET /api/v1/meets/{slug}` | | `meet.json` | The meet and its events in booklet order |
| `GET /api/v1/meets/{slug}/events/{ordinal}` | | `event.json`, `event-standings.json` | The event and its visible entries, ranked and visitor by rank, then exhibition |
| `GET /api/v1/meets/{slug}/events/{ordinal}/entries/{ordinal}` | | `entry.json`, `entry-standings.json` | The event, the entry and its dives by round; `dives` is `[]` for an entry the booklet prints only in the final standings; `personalBests` lists the divers whose best total this entry holds (`athleteId`, `dives`) |
| `GET /api/v1/rankings` | `season`, `YYYY-YYYY`, optional | `rankings.json` | The season ranking (Rankings, below) of `season`, else of the newest one; `seasons` lists those with a dated published meet, newest first; `season: null` and no lists when there is none; an unknown season is not found |
| `GET /api/v1/dives/{code}` | `athlete`, a diver id, repeated, at most 4 | `dive.json` | One dive code (`%2F` for the `/` of a synchro pair's two): `parts`, what each World Aquatics number says (`decoded` is `null` for a code outside its groups; `direction` and `position` may be `null`); `dd`, by board (`1M`, `10M`), every DD printed in individual events of published meets with the number of dives; `athletes`, each diver's performed dives of the code in individual and team events: `count`, `best` and `average` points (`null` when `count` is 0) and the same by board |
| `GET /api/v1/calendar` | | `calendar.json`, `calendar-empty.json` | The newest season's calendar in page order; `season: null` and no entries before the first calendar ingest |
| `GET /api/v1/athletes` | `q` | `athletes-search.json` | At most 50 divers whose name contains `q` after normalizing (accents dropped, upper case); `hasMore` when there are more; `q` under 2 letters gives an empty list; each with `club`, the code of the diver's newest visible result outside team events that names a club, or `null`, as the web's search shows |
| `GET /api/v1/athletes/latest` | `ids`, comma-separated, at most 30 | `athletes-latest.json` | Merged ids mapped to the kept diver (listed in `merged`), then each diver's first result in their newest published meet, in the asked order; divers with no visible result are left out; ids that are not UUIDs are ignored |
| `GET /api/v1/athletes/index` | | `athletes-index.json` | The web's stored diver list unchanged: `generatedAt` (when it was built) and `divers`, `[id, name, club, [normalized aliases]]` by name; the app downloads it when Athlètes opens and its copy is over 24 hours old by the device's clock |
| `GET /api/v1/athletes/{id}` | | `athlete.json` | The diver and every visible result, newest meet first; a diver with no visible result is not found. `progress`: the progress chart's lines, each `board`, `mixed`, `dives`, `heights`, `ageGroup` and at least two comparable `results` of dated meets, oldest first |
| `GET /api/v1/athletes/{id}/places/{slug}/{event}/{entry}` | | `athlete-place.json` | `total` (as in `totals` below) and its places among all stored results that compare with it (same board, event kind, sex, age group, number of dives and dive heights): `ageGroup`, and `club` with the club's `name` (`null` when the result names no club), each `place`, `of`, `tied`; `404` when the total cannot be compared |
| `GET /api/v1/athletes/{id}/personal-bests` | | `athlete-bests.json` | `periods`: all time (`year: null`), then each year with a counted total or dive, newest first. `totals`: the best total of each board, event kind (`mixed` synchro apart), age group, number of dives (`dives`, those of a carried prelim included) and dive heights (`heights`), with the `ageGroup` compared (the event title's, else the one on the entry's line), the meet's `city` and the `result` that set it. `dives`: the best score of each dive `code` and `height` from individual events. `board` is `1m`, `3m` (synchro 3 m too), `platform` (synchro 10 m too) or another board. Both lists can be empty; an unknown or hidden diver is not found |
| `GET /api/v1/athletes/{id}/compare/{otherId}` | | `compare.json` | Two divers side by side. `athletes`: the two, in the asked order; every list of two below follows it. `personalBests`: rows of `totals`, each diver's best total (the shape of a `personal-bests` total) or `null`, only totals of the same board, event kind, age group, number of dives and dive heights sharing a row. `seasons`: the same rows per season (from September 1), newest first. `medals`: `gold`, `silver`, `bronze` by `apparatus` and `mixed`, by the club `medals` rule ("Club aggregates"). `meets`: the meets both have a visible result in, newest first; each event with the two divers' `entries` lists. The same diver twice, a hidden or unknown diver, or one with no visible result is not found |
| `GET /api/v1/clubs` | | `clubs.json` | Clubs with at least one visible athlete, by code |
| `GET /api/v1/clubs/{id}` | | `club.json` | The club, its athletes with their latest meet, its meets (newest first, with `city`), its aggregates (Club aggregates, below) and `bestInDiveTen` (Rankings, below) |
| `POST /api/v1/athletes/{id}/hide-request` | | | `201` `{ "status": "received" }` or `200` `{ "status": "already" }` (Requests) |
| `POST /api/v1/sign-in-removal` | | | The same two replies (Requests) |
| Any route, nothing found or a malformed id | | `error.json` | `404` |

## Requests

`POST /api/v1/athletes/{id}/hide-request` asks a person to hide a diver's profile, and
`POST /api/v1/sign-in-removal` asks a person to delete the sender's own sign-in. Both need the same
Access token as the reads, one that names an email (else `403`), and a `content-type` of
`application/json` (else `400` `invalid_request`); the body is ignored. A hide request for a hidden
or unknown diver gets `404`; a merged id means the kept diver.

Neither request does anything by itself. Each is stored once (per email and diver, or per email:
`201` `received`; asking again writes nothing and gets `200` `already`) and listed on
`/admin/divers`. For a hide request the owner hides the profile, answers by email and closes it. For
a sign-in removal the owner revokes and removes the user by hand in Cloudflare (Zero Trust, Team &
Resources, Users), writes to them and marks it done, which deletes the request and their closed hide
requests. Cloudflare keeps the user record itself. A Worker from before these routes answers `405`,
which the app reports as "nothing was sent".

## Rankings

A list in `lists` or `bestInDiveTen` holds totals that compare with each other: one `sex`,
`apparatus`, event kind (`mixed`), `ageGroup`, number of `dives` and dive `heights`. The rule for
which totals count is the personal bests' (published meets, no hidden diver, no exhibition entry or
team event, no total whose dives or dive heights are not known). A final that carries prelim points
counts the prelim's dives; a `C1` or `C2` prelim leads to the `C` final, and that total is in `C`.
`ageGroup` is as printed on the list's top result: the event title's, else the one on the entry's own
line. A result that prints neither is in no list and has no place.

`rows` come best first: `rank` (equal totals share it, the next one skips it), `athletes` (one, or
the two divers of a synchro pair), `total`, the meet's `city` and the `result`, shaped as an
athlete result. Each athlete or pair is in a list once, with their best total, the earliest of
equal ones. A season runs from 1 September to 31 August.

`bestInDiveTen` is the same over every result of the club's entries in all seasons, cut to each
list's first place (every holder of an equal total).

## Club aggregates

All four come from the club's entries in published meets, without hidden divers.

- `medals`: `gold`, `silver`, `bronze` are ranks 1 to 3 of `ranked` entries (no visitor, no
  exhibition) in the round that decides the event: the `final`, or a `prelim` or unnamed round when
  its meet has no final of the same sex, board and age group (`C1` and `C2` prelims share the `C`
  final) and the diver did not go on to a final of that sex, board and age letter. A synchro or
  team entry is one medal for the club.
- `seasons`: per season (`YYYY-YYYY`, September opens one), newest first, `meetCount`,
  `athleteCount` and `medals`. An undated meet belongs to no season.
- `ageGroups`: `ageGroup` (`Senior`, `Open`, `A` to `F`, or a range such as `12-14`; halves such as
  `C1` and tiers count as their letter) with `athleteCount`, the divers who entered an event of
  that group in any season.
- `bestByApparatus`: per `apparatus` except `team`, at most three `athletes`, ranked by gold,
  silver, bronze, then name. `medals` are the diver's own on that apparatus, one for each
  diver of a synchro pair. Only medalists are listed; an apparatus with no medal has no entry.
