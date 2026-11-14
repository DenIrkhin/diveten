# DiveTen API v1

This is the read-only JSON API the iOS app uses, version 1. The files in `fixtures/` are the
contract: the Worker routes (`diveten-api-v1`) must answer with the same shapes, and
`ios/DiveTenKit`'s `ContractTests` decode every fixture.

## Access

Every route sits behind the same Cloudflare Access application as the app pages: the same people
who can open the site. The app signs in through Access in a web view and sends the
`CF_Authorization` cookie's value as the `cf-access-token` header; Access then adds
`Cf-Access-Jwt-Assertion`, which the Worker checks as for the pages (`worker/admin/auth.ts:44`).
No route is public, and the app holds no service token (Den, 2026-11-14). A missing or expired
session gets Access's redirect to its login page, or a 401/403; the app shows sign-in.

## Conventions

- GET only; camelCase keys; every key always present, `null` when empty.
- Dates are `YYYY-MM-DD` strings; `updatedAt` is an ISO 8601 UTC time; numbers are JSON numbers.
- `scores` is an array (judges in printed order). `diverPositions` is an array of 1-based entry
  diver positions who did a team dive, or `null` when every diver did. `performed` is a boolean.
- A dive's `round` is its number. An event's `round` is `prelim`, `semi`, `final`, `repechage` or
  `null`.
- `apparatus` is `1m`, `3m`, `platform`, `synchro_3m`, `synchro_10m`, `team`, `handstand`,
  `high_diving`, `rip` or `null`, and new values may appear (`worker/db.ts:43-54`).
- `sex` is `F`, `M`, `X` or `null`.
- Entry `status` is `ranked`, `exhibition` or `visitor`.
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
| `GET /api/v1/meets` | | `meets.json` | Published meets, newest start date first, undated last |
| `GET /api/v1/meets/{slug}` | | `meet.json` | The meet and its events in booklet order |
| `GET /api/v1/meets/{slug}/events/{ordinal}` | | `event.json` | The event and its visible entries, ranked and visitor by rank, then exhibition |
| `GET /api/v1/meets/{slug}/events/{ordinal}/entries/{ordinal}` | | `entry.json` | The event, the entry and its dives by round |
| `GET /api/v1/calendar` | | `calendar.json`, `calendar-empty.json` | The newest season's calendar in page order; `season: null` and no entries before the first calendar ingest |
| `GET /api/v1/athletes` | `q` | `athletes-search.json` | At most 50 divers whose name contains `q` after normalizing (accents dropped, upper case); `hasMore` when there are more; `q` under 2 letters gives an empty list |
| `GET /api/v1/athletes/latest` | `ids`, comma-separated, at most 30 | `athletes-latest.json` | Merged ids mapped to the kept diver (listed in `merged`), then each diver's first result in their newest published meet, in the asked order; divers with no visible result are left out |
| `GET /api/v1/athletes/{id}` | | `athlete.json` | The diver and every visible result, newest meet first |
| `GET /api/v1/clubs` | | `clubs.json` | Clubs with at least one visible athlete, by code |
| `GET /api/v1/clubs/{id}` | | `club.json` | The club, its athletes with their latest meet, its meets |
| Any route, nothing found or a malformed id | | `error.json` | `404` |
