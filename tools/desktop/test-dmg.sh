#!/bin/bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == macOS ]] || exit 1
cd "$(dirname "$0")/../.."
image="$1"
mount="$RUNNER_TEMP/Install LaserLab"
dest="$RUNNER_TEMP/Mock Applications"
mkdir "$mount" "$dest"
base="$HOME/Library/Application Support/LaserLab/Desktop"
[[ ! -e "$base" ]] || exit 1
# Reproduce a previous per-user install, including its old version and its data link.
mkdir -p "$base/Data/workspace" "$base/Versions/previous"
ln -s ../../Data "$base/Versions/previous/.data"
echo old-copy > "$base/Versions/previous/.data/workspace/upgrade-test"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount"' EXIT
[[ -e "$mount/.DS_Store" && "$(readlink "$mount/Applications")" == /Applications ]]
grep -q 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension' "$mount/Setup Help.html"
cmp "$mount/Setup Help.html" tools/desktop/download.html
ditto "$mount/LaserLab.app" "$dest/LaserLab.app"
hdiutil detach "$mount"
trap - EXIT
app="$dest/LaserLab.app"
fingerprint=$(cat "$app/Contents/Resources/workspace.sha256")
bash tools/macos/smoke.sh "$app" "$base/Versions/$fingerprint"
grep -q old-copy "$base/Versions/$fingerprint/.data/workspace/upgrade-test"
echo "Desktop upgrade retained previous workspace"
[[ -f "$app/Contents/Resources/OpenCode-LICENSE.txt" ]]
[[ -f "$app/Contents/Resources/opencode-arm64.zip" && -f "$app/Contents/Resources/opencode-x86_64.zip" ]]
[[ -f "$base/Data/workspace/launcher-test" && ! -d "$app/Contents/Resources/node_modules" ]]
codesign --verify --deep --strict "$app"
# Check that Launch Services knows the pane on this macOS version. No preference changes.
open 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension'
echo "Privacy & Security link dispatched on $(sw_vers -productVersion)."
