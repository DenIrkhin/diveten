#!/usr/bin/env bash
# Checks an archived DiveTen app before it can go to App Store Connect: the bundle id, the build and
# version numbers, the export answer, the icon, the privacy manifest, no custom URL scheme, the
# configured associated domains, and no UI-test code in the binary.
# Usage: bash ios/scripts/check-archive.sh <path/to/DiveTen.xcarchive> <build number>
set -euo pipefail

archive=${1:?usage: check-archive.sh <archive> <build number>}
build=${2:?usage: check-archive.sh <archive> <build number>}
app="$archive/Products/Applications/DiveTen.app"
plist="$app/Info.plist"
# The version the app must carry: MARKETING_VERSION in Config/Base.xcconfig, MAJOR.MINOR.PATCH.
config="$(cd "$(dirname "$0")/.." && pwd)/Config/Base.xcconfig"
version=$(awk -F' *= *' '$1 == "MARKETING_VERSION" { print $2 }' "$config")
failed=0

fail() {
  echo "check-archive: $1" >&2
  failed=1
}

# One Info.plist value, or nothing when the key is missing.
value() {
  /usr/libexec/PlistBuddy -c "Print :$1" "$plist" 2>/dev/null || true
}

if [ ! -f "$plist" ]; then
  echo "check-archive: no Info.plist at $plist" >&2
  exit 1
fi

[ "$(value CFBundleIdentifier)" = "click.i-den.diveten" ] ||
  fail "CFBundleIdentifier is '$(value CFBundleIdentifier)', expected click.i-den.diveten"
[ "$(value CFBundleVersion)" = "$build" ] ||
  fail "CFBundleVersion is '$(value CFBundleVersion)', expected the build number $build"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
  fail "MARKETING_VERSION in Config/Base.xcconfig is '$version', expected MAJOR.MINOR.PATCH such as 1.0.0"
[ "$(value CFBundleShortVersionString)" = "$version" ] ||
  fail "CFBundleShortVersionString is '$(value CFBundleShortVersionString)', expected $version from Config/Base.xcconfig"
[ "$(value ITSAppUsesNonExemptEncryption)" = "false" ] ||
  fail "ITSAppUsesNonExemptEncryption is '$(value ITSAppUsesNonExemptEncryption)', expected false"
[ -z "$(value CFBundleURLTypes)" ] ||
  fail "CFBundleURLTypes is in the Info.plist: the app must register no custom URL scheme"
entitlements="$(cd "$(dirname "$0")/.." && pwd)/Config/DiveTen.entitlements"
[ "$(plutil -extract 'com\.apple\.developer\.associated-domains' json -o - "$entitlements" 2>/dev/null)" = '["applinks:diveten.com","webcredentials:diveten.com"]' ] ||
  fail "Config/DiveTen.entitlements must list exactly applinks:diveten.com and webcredentials:diveten.com"
[ "$(value CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName)" = "AppIcon" ] ||
  fail "CFBundleIcons names no AppIcon"
if [ ! -f "$app/PrivacyInfo.xcprivacy" ]; then
  fail "PrivacyInfo.xcprivacy is missing from the app"
elif ! plutil -lint "$app/PrivacyInfo.xcprivacy" >/dev/null; then
  fail "PrivacyInfo.xcprivacy is not a valid property list"
fi
if grep -q -a -- "-ui-testing" "$app/DiveTen"; then
  fail "the binary contains -ui-testing: test-only code is in the Release build"
fi

[ "$failed" -eq 0 ] || exit 1
echo "check-archive: DiveTen.app $(value CFBundleShortVersionString) ($build) passed"
