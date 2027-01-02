#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=${1:?Supply a new absolute path for the disk image}
[[ "$out" == /*.dmg && ! -e "$out" ]]
export LASERLAB_IMAGE_ROOT=$(mktemp -d)
root="$LASERLAB_IMAGE_ROOT"
trap 'rm -rf "$root"' EXIT
app="$root/LaserLab.app"
bash tools/macos/build.sh "$app"
resources="$app/Contents/Resources"
node tools/desktop/payload.mjs "$resources/workspace.zip"
shasum -a 256 "$resources/workspace.zip" | cut -d' ' -f1 > "$resources/workspace.sha256"
cp tools/desktop/install.sh "$resources/install.sh"
# The distributed app has its own build number. Keep the signed source launcher intact.
plutil -replace CFBundleVersion -string 4 "$app/Contents/Info.plist"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
cp tools/desktop/download.html "$root/Setup Help.html"
xcrun swift tools/desktop/Background.swift "$root/background.png"
python3 -m venv "$root/venv"
"$root/venv/bin/python" -m pip install --disable-pip-version-check 'dmgbuild==2.0.0'
"$root/venv/bin/dmgbuild" -s tools/desktop/disk.py "LaserLab" "$out"
hdiutil verify "$out"
