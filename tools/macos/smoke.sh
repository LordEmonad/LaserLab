#!/bin/bash
# Use only in a disposable macOS runner with no existing LaserLab installation.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == macOS ]] || exit 1
cd "$(dirname "$0")/../.."
bundle="$1"
codesign --verify --deep --strict "$bundle"
lipo -verify_arch arm64 x86_64 "$bundle/Contents/MacOS/LaserLab"
log="$HOME/Library/Logs/LaserLab/Launcher.log"
test -x "$bundle/Contents/MacOS/LaserLab"
root=$(dirname "$bundle")
cd "$root"
# A fresh Finder launch should handle installation, browser setup and sign-in.
for pass in 1 2; do
  echo "Launch $pass"
  open -n "$bundle"
  for n in {1..210}; do
    if curl -fsS http://127.0.0.1:4288/health 2>/dev/null | grep -q LaserLab; then break; fi
    if [[ -f "$log" ]] && grep -q '^LL_ERROR ' "$log"; then break; fi
    sleep 2
  done
  if ! curl -fsS http://127.0.0.1:4288/health | grep -q LaserLab; then
    if [[ -f "$log" ]]; then tail -40 "$log"; fi
    exit 1
  fi
  curl -fsS http://127.0.0.1:4288/lab | grep -q 'id="root"'
  [[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4288/api/state)" == 401 ]]
  [[ -f .data/workspace/lab.sqlite ]]
  if [[ "$pass" == 1 ]]; then
    node --input-type=module -e 'import { chromium } from "playwright"; const browser = await chromium.launch(); await browser.close()'
    echo preserved > .data/workspace/launcher-test
  else
    grep -q preserved .data/workspace/launcher-test
    ! grep -E 'Downloading Node|Installing locked dependencies|Building LaserLab' "$log"
  fi
  pid=$(pgrep -x LaserLab)
  [[ "$pid" =~ ^[0-9]+$ ]]
  kill -TERM "$pid"
  for n in {1..30}; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 1
  done
  if kill -0 "$pid" 2>/dev/null || curl -fsS http://127.0.0.1:4288/health 2>/dev/null; then
    echo "Launcher or worker did not stop"
    exit 1
  fi
done
