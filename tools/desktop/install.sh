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
cd "$folder"
[[ "$(readlink .data)" == ../../Data ]]
exec /bin/bash "$resources/setup.sh"
