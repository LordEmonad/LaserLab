#!/bin/bash
# Build from checked-in sources on macOS. Use a new destination outside the checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
out=${1:?Pass a new absolute path ending in /LaserLab.app}
[[ "$out" == /*/LaserLab.app && ! -e "$out" ]] || exit 1
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources" "$temp/LaserLab.iconset"
cp tools/macos/Info.plist "$out/Contents/"
cp tools/macos/setup.sh "$out/Contents/Resources/"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    name="${size}x${size}"
    if [[ "$scale" == 2 ]]; then name="${name}@2x"; fi
    sips -z "$((size * scale))" "$((size * scale))" public/icon-512.png \
      --out "$temp/LaserLab.iconset/icon_${name}.png" >/dev/null
  done
done
iconutil -c icns -o "$out/Contents/Resources/LaserLab.icns" "$temp/LaserLab.iconset"
cp tools/macos/Launcher.swift "$temp/main.swift"
for arch in arm64 x86_64; do
  xcrun swiftc -swift-version 5 -O -whole-module-optimization -target "$arch-apple-macos14.0" \
    -framework AppKit -framework WebKit -framework Security "$temp/main.swift" tools/macos/Workspace.swift tools/macos/Fortytwo.swift -o "$temp/$arch"
done
lipo -create "$temp/arm64" "$temp/x86_64" -output "$out/Contents/MacOS/LaserLab"
chmod 755 "$out/Contents/MacOS/LaserLab"
plutil -lint "$out/Contents/Info.plist"
codesign --force --sign - --timestamp=none "$out"
codesign --verify --deep --strict "$out"
