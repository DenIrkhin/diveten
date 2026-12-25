#!/usr/bin/env bash
# Checks an archived DiveTen app before it can go to App Store Connect: the bundle id, the build and
# version numbers, the export answer, the icon, the privacy manifest, no custom URL scheme, the
# configured associated domains and age range capability, the widget extension, and no UI-test code
# in the binary.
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

# One value of the app's Info.plist (or of the plist in $2), or nothing when the key is missing.
value() {
  /usr/libexec/PlistBuddy -c "Print :$1" "${2:-$plist}" 2>/dev/null || true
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
[ -n "$(value NSPhotoLibraryAddUsageDescription)" ] ||
  fail "NSPhotoLibraryAddUsageDescription is missing or empty: the share sheet's Save Image needs it"
entitlements="$(cd "$(dirname "$0")/.." && pwd)/Config/DiveTen.entitlements"
[ "$(plutil -extract 'com\.apple\.developer\.associated-domains' json -o - "$entitlements" 2>/dev/null)" = '["applinks:diveten.com","webcredentials:diveten.com"]' ] ||
  fail "Config/DiveTen.entitlements must list exactly applinks:diveten.com and webcredentials:diveten.com"
[ "$(plutil -extract 'com\.apple\.developer\.declared-age-range' raw -o - "$entitlements" 2>/dev/null)" = "true" ] ||
  fail "Config/DiveTen.entitlements must set com.apple.developer.declared-age-range: the launch's age check needs it"
[ "$(value CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName)" = "AppIcon" ] ||
  fail "CFBundleIcons names no AppIcon"
if [ ! -f "$app/PrivacyInfo.xcprivacy" ]; then
  fail "PrivacyInfo.xcprivacy is missing from the app"
elif ! plutil -lint "$app/PrivacyInfo.xcprivacy" >/dev/null; then
  fail "PrivacyInfo.xcprivacy is not a valid property list"
fi
widget="$app/PlugIns/DiveTenWidget.appex"
widget_plist="$widget/Info.plist"
[ "$(value CFBundleIdentifier "$widget_plist")" = "click.i-den.diveten.widget" ] ||
  fail "PlugIns/DiveTenWidget.appex is missing or its bundle id is not click.i-den.diveten.widget"
[ "$(value CFBundleVersion "$widget_plist")" = "$build" ] &&
  [ "$(value CFBundleShortVersionString "$widget_plist")" = "$version" ] ||
  fail "the widget's version is not the app's $version ($build)"
[ "$(value NSExtension:NSExtensionPointIdentifier "$widget_plist")" = "com.apple.widgetkit-extension" ] ||
  fail "the widget is not a WidgetKit extension"
[ -f "$widget/PrivacyInfo.xcprivacy" ] ||
  fail "PrivacyInfo.xcprivacy is missing from the widget"
widget_entitlements="$(cd "$(dirname "$0")/.." && pwd)/Config/DiveTenWidget.entitlements"
[ "$(plutil -extract keychain-access-groups json -o - "$widget_entitlements" 2>/dev/null)" = '["$(AppIdentifierPrefix)$(DIVETEN_BUNDLE_ID_PREFIX).diveten"]' ] ||
  fail "Config/DiveTenWidget.entitlements must list exactly the app's Keychain access group"
if grep -q -a -- "-ui-testing" "$app/DiveTen"; then
  fail "the binary contains -ui-testing: test-only code is in the Release build"
fi

[ "$failed" -eq 0 ] || exit 1
echo "check-archive: DiveTen.app $(value CFBundleShortVersionString) ($build) passed"
