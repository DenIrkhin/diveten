#!/usr/bin/env bash
# Checks an archived DiveTen app before it can go to App Store Connect: the bundle id, the build and
# version numbers, the export answer, the icon, the privacy manifest, and no UI-test code in the
# binary.
# Usage: bash ios/scripts/check-archive.sh <path/to/DiveTen.xcarchive> <build number>
set -euo pipefail

archive=${1:?usage: check-archive.sh <archive> <build number>}
build=${2:?usage: check-archive.sh <archive> <build number>}
app="$archive/Products/Applications/DiveTen.app"
plist="$app/Info.plist"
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
[ "$(value CFBundleShortVersionString)" = "1.0" ] ||
  fail "CFBundleShortVersionString is '$(value CFBundleShortVersionString)', expected 1.0"
[ "$(value ITSAppUsesNonExemptEncryption)" = "false" ] ||
  fail "ITSAppUsesNonExemptEncryption is '$(value ITSAppUsesNonExemptEncryption)', expected false"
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
