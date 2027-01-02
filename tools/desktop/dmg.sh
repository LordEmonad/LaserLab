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
# Keep both upstream binaries intact. The launcher extracts only the native one.
package_engine() {
  local name="$1" arch="$2" expected="$3"
  local zip="$resources/opencode-$arch.zip"
  curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --retry 3 --connect-timeout 20 --max-time 300 \
    "https://github.com/anomalyco/opencode/releases/download/v2.4.3/opencode-darwin-$name.zip" -o "$zip"
  [[ "$(shasum -a 256 "$zip" | cut -d' ' -f1)" == "$expected" ]]
}
package_engine arm64 arm64 81a7abcf4587e2d48ff814206a41ae9ff3937efec155eb4e74d4ba034e678233
package_engine x64-baseline x86_64 ca22a1deb848ed90fd2bed5536f9ad0257c7273313132f7e3a40bb4461fec098
cp tools/desktop/OpenCode-LICENSE.txt "$resources/"
# The distributed app has its own build number. Keep the signed source launcher intact.
plutil -replace CFBundleVersion -string 6 "$app/Contents/Info.plist"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
cp tools/desktop/download.html "$root/Setup Help.html"
xcrun swift tools/desktop/Background.swift "$root/background.png"
python3 -m venv "$root/venv"
"$root/venv/bin/python" -m pip install --disable-pip-version-check 'dmgbuild==2.0.0'
"$root/venv/bin/dmgbuild" -s tools/desktop/disk.py "LaserLab" "$out"
hdiutil verify "$out"
