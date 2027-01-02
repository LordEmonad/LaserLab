#!/bin/bash
# Use only in a disposable macOS runner with no existing LaserLab installation.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == macOS ]] || exit 1
cd "$(dirname "$0")/../.."
bundle="$1"
key_test="$PWD/tools/desktop/test-key.mjs"
codesign --verify --deep --strict "$bundle"
lipo "$bundle/Contents/MacOS/LaserLab" -verify_arch arm64 x86_64
log="$HOME/Library/Logs/LaserLab/Launcher.log"
test -x "$bundle/Contents/MacOS/LaserLab"
root=${2:-$(dirname "$bundle")}
# A fresh Finder launch should handle installation, browser setup and sign-in.
for pass in 1 2; do
  echo "Launch $pass"
  if [[ -f "$log" ]]; then : > "$log"; fi
  open -n "$bundle"
  for n in {1..210}; do
    if [[ "$n" == 14 && ! -f "$log" ]]; then
      echo "The launcher did not reach setup."
      exit 1
    fi
    if curl -fsS http://127.0.0.1:4288/health 2>/dev/null | grep -q LaserLab; then break; fi
    if [[ -f "$log" ]] && grep -q '^LL_ERROR ' "$log"; then break; fi
    sleep 2
  done
  if ! curl -fsS http://127.0.0.1:4288/health | grep -q LaserLab; then
    if [[ -f "$log" ]]; then tail -40 "$log"; fi
    exit 1
  fi
  curl -fsS http://127.0.0.1:4288/lab | grep -q 'id="root"'
  echo "Workspace ready"
  for n in {1..80}; do
    if grep -q '^Desktop workspace rendered' "$log"; then break; fi
    sleep 1
  done
  grep -q '^Desktop workspace rendered' "$log" || { echo "No authenticated chat in the native window"; exit 1; }
  if grep -qE 'LL_WINDOW |#access=' "$log"; then echo "Private ticket appeared in log"; exit 1; fi
  echo "Authenticated chat rendered inside WKWebView"
  cd "$root"
  [[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4288/api/state)" == 401 ]]
  [[ -f .data/workspace/lab.sqlite ]]
  node "$key_test" "$root" http://127.0.0.1:4288 "$pass"
  if grep -qE 'LL_VAULT|desktop-fixture-' "$log"; then echo 'Unexpected credential data in log'; exit 1; fi
  if [[ "$pass" == 1 ]]; then
    node --input-type=module -e 'import { chromium } from "playwright"; const browser = await chromium.launch(); await browser.close()'
    echo preserved > .data/workspace/launcher-test
  else
    grep -q preserved .data/workspace/launcher-test
    if grep -E 'Downloading Node|Installing locked dependencies|Building LaserLab' "$log"; then
      echo "Setup ran twice"
      exit 1
    fi
  fi
  pid=$(pgrep -x LaserLab)
  echo "Stopping the app"
  [[ "$pid" =~ ^[0-9]+$ ]]
  kill -TERM "$pid"
  for n in {1..30}; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 1
  done
  if kill -0 "$pid" 2>/dev/null || curl -fsS http://127.0.0.1:4288/health 2>/dev/null; then
    echo "Launcher or worker did not stop"
    tail -15 "$log"
    ps -p "$pid" -o pid,pgid,state,comm || true
    ps -ax -o pid,ppid,pgid,state,comm | awk -v pid="$pid" '$2 == pid {print}'
    lsof -nP -iTCP:4288 -sTCP:LISTEN || true
    exit 1
  fi
done
