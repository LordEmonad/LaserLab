#!/bin/bash
# Invoked by the DMG build only, from the dedicated Application Support folder.
set -euo pipefail
umask 077
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
resources=$(dirname "$0")
payload="$resources/workspace.zip"
digest=$(shasum -a 256 "$payload")
version=${digest%% *}
[[ "$version" == "$(cat "$resources/workspace.sha256")" ]] || {
  echo 'LL_ERROR The application is incomplete. Download a new copy from the project page.'
  exit 1
}
mkdir -p Data Versions
folder="$PWD/Versions/$version"
if [[ ! -d "$folder" ]]; then
  echo 'LL_STEP Preparing LaserLab…'
  stage=$(mktemp -d "$PWD/Versions/install.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  ditto -x -k "$payload" "$stage"
  [[ -f "$stage/start.mjs" && -f "$stage/package-lock.json" && ! -e "$stage/.data" ]]
  ln -s ../../Data "$stage/.data"
  mv "$stage" "$folder"
  trap - EXIT
fi
# Use the right binary even when moving a workspace between Mac architectures.
arch=$(uname -m)
case "$arch" in
  arm64) expected=2e6df47d81d3e5783a4d559ae9d502efe6f62c0a29a9497daa931106366c10f8 ;;
  x86_64) expected=85572417bc4a9a33251826c4d03f17ba3bd0871e28b2f0b0ddf02b2630c61e74 ;;
  *) echo 'LL_ERROR This Mac needs an Apple silicon or Intel processor.'; exit 1 ;;
esac
engine="$PWD/Engines/$expected"
mkdir -p "$engine"
export LASERLAB_BUNDLED_OPENCODE="$engine/opencode"
if [[ ! -x "$engine/opencode" || -L "$engine/opencode" ]] ||
   [[ "$(shasum -a 256 "$engine/opencode" | cut -d' ' -f1)" != "$expected" ]]; then
  echo 'LL_STEP Preparing the OpenCode engine...'
  tmp=$(mktemp "$engine/install.XXXXXXXX")
  trap 'rm -f "$tmp"' EXIT
  unzip -p "$resources/opencode-$arch.zip" opencode > "$tmp"
  [[ "$(shasum -a 256 "$tmp" | cut -d' ' -f1)" == "$expected" ]] || {
    echo 'LL_ERROR OpenCode verification failed. Download a fresh copy of LaserLab.'
    exit 1
  }
  chmod 755 "$tmp"
  mv -f "$tmp" "$engine/opencode"
  trap - EXIT
fi
cd "$folder"
[[ "$(readlink .data)" == ../../Data ]]
exec /bin/bash "$resources/setup.sh"
