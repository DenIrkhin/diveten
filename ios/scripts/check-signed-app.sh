#!/usr/bin/env bash
# Checks the signed app inside an exported DiveTen .ipa: its entitlements list exactly the two
# associated domains and allow the age range request, its application identifier is the one
# web/public/.well-known/apple-app-site-association lists, its Info.plist registers no custom URL
# scheme, and its widget may read the app's Keychain access group. The ios workflow runs this on the
# exported artifact before it uploads that same artifact.
# Usage: bash ios/scripts/check-signed-app.sh <path/to/DiveTen.ipa>
set -euo pipefail

ipa=${1:?usage: check-signed-app.sh <DiveTen.ipa>}
expected_domains='["applinks:diveten.com","webcredentials:diveten.com"]'
expected_id="HXL56ACCD7.click.i-den.diveten"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q "$ipa" -d "$work"
app=$(find "$work/Payload" -maxdepth 1 -name '*.app' | head -1)
if [ -z "$app" ]; then
  echo "check-signed-app: no Payload/*.app in $ipa" >&2
  exit 1
fi

failed=0
fail() {
  echo "check-signed-app: $1" >&2
  failed=1
}

# The entitlements the signature carries, as a property list.
entitlements="$work/entitlements.plist"
codesign -d --entitlements :- "$app" >"$entitlements" 2>/dev/null || true

[ "$(plutil -extract 'com\.apple\.developer\.associated-domains' json -o - "$entitlements" 2>/dev/null || true)" = "$expected_domains" ] ||
  fail "com.apple.developer.associated-domains must be exactly $expected_domains"
[ "$(plutil -extract 'com\.apple\.developer\.declared-age-range' raw -o - "$entitlements" 2>/dev/null || true)" = "true" ] ||
  fail "com.apple.developer.declared-age-range must be true: turn the Declared Age Range capability on for the App ID"
[ "$(plutil -extract application-identifier raw -o - "$entitlements" 2>/dev/null || true)" = "$expected_id" ] ||
  fail "application-identifier must be $expected_id, the id in the association file"
if /usr/libexec/PlistBuddy -c "Print :CFBundleURLTypes" "$app/Info.plist" >/dev/null 2>&1; then
  fail "CFBundleURLTypes is in the Info.plist: the app must register no custom URL scheme"
fi

widget_entitlements="$work/widget-entitlements.plist"
codesign -d --entitlements :- "$app/PlugIns/DiveTenWidget.appex" >"$widget_entitlements" 2>/dev/null || true
[ "$(plutil -extract application-identifier raw -o - "$widget_entitlements" 2>/dev/null || true)" = "$expected_id.widget" ] ||
  fail "the widget's application-identifier must be $expected_id.widget"
[ "$(plutil -extract keychain-access-groups json -o - "$widget_entitlements" 2>/dev/null || true)" = "[\"$expected_id\"]" ] ||
  fail "the widget's keychain-access-groups must be exactly [\"$expected_id\"], the app's group"

[ "$failed" -eq 0 ] || exit 1
echo "check-signed-app: $expected_id passed"
