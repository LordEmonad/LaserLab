#!/bin/bash
# Runs from the launcher's signed resources, in the selected source checkout.
set -euo pipefail
umask 077
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
unset NODE_OPTIONS NODE_PATH DYLD_LIBRARY_PATH DYLD_INSERT_LIBRARIES
progress() { printf 'LL_STEP %s\n' "$1"; }
fail() { printf 'LL_ERROR %s\n' "$1"; exit 1; }
[[ -f start.mjs && -f package-lock.json && -w . ]] || fail "Choose a writable, extracted LaserLab folder."
case "$(uname -m)" in
  arm64) arch=arm64; digest=3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b ;;
  x86_64) arch=x64; digest=c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741 ;;
  *) fail "This Mac needs an Apple silicon or Intel processor." ;;
esac
version=v22.24.0
name="node-$version-darwin-$arch"
cache="$HOME/Library/Application Support/LaserLab/Runtimes"
runtime="$cache/$name"
mkdir -p "$cache"
if [[ ! -x "$runtime/bin/node" || ! -x "$runtime/bin/npm" ]]; then
  progress "Downloading Node.js for this Mac…"
  stage=$(mktemp -d "$cache/install.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 20 --max-time 600 --retry 2 "https://nodejs.org/dist/$version/$name.tar.gz" \
    --output "$stage/node.tar.gz" || fail "Couldn’t download Node.js. Check your connection and try again."
  progress "Checking the Node.js download…"
  actual=$(shasum -a 256 "$stage/node.tar.gz")
  [[ "${actual%% *}" == "$digest" ]] || fail "The Node.js download didn’t match its checksum. Nothing was installed."
  tar -xzf "$stage/node.tar.gz" -C "$stage"
  [[ -x "$stage/$name/bin/node" && -x "$stage/$name/bin/npm" ]] || fail "The Node.js archive was incomplete."
  if [[ ! -e "$runtime" ]]; then mv "$stage/$name" "$runtime"; fi
  rm -rf "$stage"
  trap - EXIT
fi
export PATH="$runtime/bin:$PATH:/opt/homebrew/bin:/usr/local/bin"
[[ "$("$runtime/bin/node" -v)" == "$version" ]] || fail "The local Node.js runtime needs repair."
export npm_config_update_notifier=false
progress "Preparing your workspace…"
node start.mjs --setup-only || fail "Couldn’t prepare LaserLab. Check your internet connection, folder permissions and available disk space."
progress "Preparing Chromium for browser tests…"
node node_modules/playwright/cli.js install chromium || fail "Couldn’t install the browser for tests. Check your connection and try again."
progress "Opening LaserLab…"
exec node start.mjs
