# DiveTen iOS

## What is here

`DiveTenKit` is the Swift package the iOS app builds on:

- models for the `/api/v1` replies;
- `APIClient`, which sends the Access token header and turns failures into plain French and English
  sentences;
- the web's list rules (search, sorts, sex filter, calendar order);
- `FollowList`, the divers a family follows;
- `OfflineStore`, the last good replies on disk.

The app project arrives in `diveten-ios-app-shell`.

## Test

From the repo root:

```sh
swift test --package-path ios/DiveTenKit
```

This needs Xcode 27 (Swift 6.2 or later) on macOS 26 or later. CI runs the same command in
`.github/workflows/ios.yml` when `ios/`, `api/` or that file changes.

## Contract

The replies are the JSON files in `api/v1/fixtures/`, described in `api/v1/README.md`.
`ContractTests` fails when a fixture has no model or a model has no fixture.

## Sign-in

The app signs in through Cloudflare Access in a web view and sends the `CF_Authorization` cookie's
value as the `cf-access-token` header. There is no service token in the app.
