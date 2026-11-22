# DiveTen API v1

This is the read-only JSON API the iOS app uses, version 1. The files in `fixtures/` are the
contract: the Worker serves every route below (`worker/api/v1.ts`, since `diveten-api-v1`), and
`test/api-v1.test.ts` checks that each reply equals its fixture, using made-up data; the diver list's `generatedAt`, the time the stored list was built, is checked as a time rather than against the fixture.
`ios/DiveTenKit`'s `ContractTests` decode every fixture.

## Access

Every route sits behind the same Cloudflare Access application as the app pages: the same people
who can open the site. The app signs in through Access in Safari's login sheet, gets its Access
token from `/api/v1/app-sign-in` (App sign-in, below), and sends it as the `cf-access-token`
header; Access then adds `Cf-Access-Jwt-Assertion`, which the Worker checks as for the pages
(`worker/admin/auth.ts:44`).
The API answers under `https://diveten.com` and `https://diveten.i-den.click`: both names are in
the same Access application and neither redirects to the other. App versions 1.0.0 to 1.0.2 call
`diveten.i-den.click`; 1.0.3 and later call `diveten.com`.
No route is public, and the app holds no service token (Den, 2026-11-14). A missing or expired
session gets Access's redirect to its login page, or a 401/403; the app shows sign-in.
A request that reaches the Worker without a valid assertion gets `401` JSON, and `503` when the
Worker's Access settings are missing.

## App sign-in

The app's "Se connecter" opens `GET /api/v1/app-sign-in?state=<state>` in Safari's login sheet
(`ASWebAuthenticationSession`, sharing Safari's cookies), with a new `state` of 64 lower-case hex
digits that the app keeps in memory. Access asks for the login first, where a passkey or an emailed
code both work. A passkey cannot work in a web view inside the app: its relying party is the Access
team domain on `cloudflareaccess.com`, which cannot name the app as a `webcredentials` app. The
Worker then answers `302` to `diveten://signed-in?state=<state>&token=<the Cf-Access-Jwt-Assertion
value>` with `cache-control: no-store`. The sheet hands that URL to the app, which keeps the token
only when `state` is the one it sent. A missing or malformed `state` gets `400`
`{ "error": "bad_state" }`; a request without a valid assertion gets the `401` or `503` above.

Known risk: only the app checks `state`. The Worker hands the token to any request that Access lets
through with a well-formed `state`, so a page or a link that sends a signed-in person here makes the
browser offer the token to whichever app claims `diveten://`. A hostile app that claims the scheme
gets that person's Access token if they accept the "Open in …?" prompt, and the owner's token also
opens `/admin`. Signing in from the app leaves an Access session in Safari, so this works in Safari
afterwards too. An `https` callback that only this app can claim would close the gap. It needs an
associated-domains entitlement, an `apple-app-site-association` file, and an Access bypass for that
file. This change keeps the custom scheme and adds no entitlement, so the risk stays until the owner
decides on that.

## Conventions

- GET and HEAD only (another method gets `405`); camelCase keys; every key always present, `null` when empty.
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

## Routes

| Route | Query | Fixture | Reply |
|---|---|---|---|
| `GET /api/v1/info` | | `info.json` | `apiVersion` (1) and `signedInAs`, the Access email or `null` |
| `GET /api/v1/app-sign-in` | `state`, 64 lower-case hex | | `302` to `diveten://signed-in?state=…&token=…` (App sign-in); `400` `bad_state` |
| `GET /api/v1/meets` | | `meets.json` | Published meets, newest start date first, undated last, each with its `level` |
| `GET /api/v1/meets/{slug}` | | `meet.json` | The meet and its events in booklet order |
| `GET /api/v1/meets/{slug}/events/{ordinal}` | | `event.json`, `event-standings.json` | The event and its visible entries, ranked and visitor by rank, then exhibition |
| `GET /api/v1/meets/{slug}/events/{ordinal}/entries/{ordinal}` | | `entry.json`, `entry-standings.json` | The event, the entry and its dives by round; `dives` is `[]` for an entry the booklet prints only in the final standings |
| `GET /api/v1/calendar` | | `calendar.json`, `calendar-empty.json` | The newest season's calendar in page order; `season: null` and no entries before the first calendar ingest |
| `GET /api/v1/athletes` | `q` | `athletes-search.json` | At most 50 divers whose name contains `q` after normalizing (accents dropped, upper case); `hasMore` when there are more; `q` under 2 letters gives an empty list; each with `club`, the code of the diver's newest visible result outside team events that names a club, or `null`, as the web's search shows |
| `GET /api/v1/athletes/latest` | `ids`, comma-separated, at most 30 | `athletes-latest.json` | Merged ids mapped to the kept diver (listed in `merged`), then each diver's first result in their newest published meet, in the asked order; divers with no visible result are left out; ids that are not UUIDs are ignored |
| `GET /api/v1/athletes/index` | | `athletes-index.json` | The web's stored diver list unchanged: `generatedAt` (when it was built) and `divers`, `[id, name, club, [normalized aliases]]` by name; the app downloads it when Athlètes opens and its copy is over 24 hours old by the device's clock |
| `GET /api/v1/athletes/{id}` | | `athlete.json` | The diver and every visible result, newest meet first; a diver with no visible result is not found |
| `GET /api/v1/clubs` | | `clubs.json` | Clubs with at least one visible athlete, by code |
| `GET /api/v1/clubs/{id}` | | `club.json` | The club, its athletes with their latest meet, its meets |
| Any route, nothing found or a malformed id | | `error.json` | `404` |
