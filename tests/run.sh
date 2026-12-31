#!/usr/bin/env bash
# Runs every regression suite against the working tree, on both designs.
#
#   npm install playwright && npx playwright install chromium   (once)
#   bash tests/run.sh                       every suite, Classic then New
#   bash tests/run.sh new test-list         one design, or some suites, or both
#
# JOBS suites run at a time (default 4). PORT picks the server port (default
# 8099). KEEP=<dir> keeps each suite's output there.
#
# Each suite boots the real app from a local static server and talks to a fake
# AniList that answers the way the real one does — MediaListCollection split
# per status, server-side truth that writes actually change, and failure modes
# on demand. Every one of these exists because something shipped broken.
set -u
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

if ! node -e "require('playwright')" 2>/dev/null; then
  echo "playwright not installed — run: npm install playwright"; exit 1
fi

UIS=""; SUITES=""
for a in "$@"; do
  case "$a" in
    classic|new) UIS="$UIS $a" ;;
    *) a="${a%.js}"; [ -f "tests/$a.js" ] || { echo "No such suite: $a"; exit 2; }
       SUITES="$SUITES $a" ;;
  esac
done
# Every suite there is, so a new file can't be forgotten.
[ -n "$SUITES" ] || SUITES="regress $(cd tests && ls test-*.js | sed 's/\.js$//')"

# PORT, so several checkouts — git worktrees, say — can each test their OWN
# files at once. A server already on that port is reused only if it serves this
# checkout; reusing one that serves another tree would quietly test the wrong
# code.
PORT="${PORT:-8099}"
export ANILOG_BASE="http://localhost:$PORT"
if curl -s -o /dev/null "$ANILOG_BASE/index.html" 2>/dev/null; then
  if [ "$(curl -s "$ANILOG_BASE/tests/run.sh" | md5sum)" = "$(md5sum < tests/run.sh)" ] \
     && [ "$(curl -s "$ANILOG_BASE/index.html" | md5sum)" = "$(md5sum < index.html)" ]; then
    echo "(using the static server already on :$PORT)"
  else
    echo "Port $PORT is serving a different checkout. Run with PORT=<free port>."; exit 1
  fi
else
  ROOT="$ROOT" PORT="$PORT" node tests/static.js & SERVER=$!
  sleep 2
fi
OUT="${KEEP:-$(mktemp -d)}"; mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"; export OUT
cleanup() { [ -z "${SERVER:-}" ] || kill "$SERVER" 2>/dev/null; [ -n "${KEEP:-}" ] || rm -rf "$OUT"; }
trap cleanup EXIT

one() {
  ui=$1; t=$2; log="$OUT/$ui-$t.txt"; s=$(date +%s)
  # test-new picks its own designs, so it isn't preloaded.
  if [ "$t" = test-new ]; then pre=(); else pre=(--require ./ui.js); fi
  (cd tests && ANILOG_UI=$ui timeout 400 node "${pre[@]}" "$t.js") > "$log" 2>&1; rc=$?
  took=$(( $(date +%s) - s ))
  if [ $rc = 0 ]; then printf '%-8s %-20s ok      %3ss\n' "$ui" "$t" $took
  else
    # One printf: suites finish side by side, and their output mustn't mix.
    [ $rc = 124 ] && why="FAILED  timed out" || why="FAILED"
    lines=$(grep -E '^ *FAIL' "$log" | cut -c1-300); [ -n "$lines" ] || lines=$(tail -12 "$log")
    printf '%-8s %-20s %s\n%s\n' "$ui" "$t" "$why" "$lines"; exit 1
  fi
}
export -f one

for ui in ${UIS:-classic new}; do
  for t in $SUITES; do
    # New's own suite. It covers the switch from Classic too.
    [ "$ui $t" = "classic test-new" ] || echo "$ui $t"
  done
done | xargs -r -P "${JOBS:-4}" -L1 bash -c 'one "$0" "$1"'
# xargs answers 123 when any suite failed.
[ "${PIPESTATUS[1]}" = 0 ]
