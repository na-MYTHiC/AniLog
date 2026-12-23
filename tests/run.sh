#!/usr/bin/env bash
# Runs every regression suite against the working tree.
#
#   npm install playwright   (once)
#   bash tests/run.sh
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

# PORT picks the server port (default 8099), so several checkouts — git
# worktrees, say — can each test their OWN files at once. A server already on
# that port is reused only if it serves this checkout; reusing one that serves
# another tree would quietly test the wrong code.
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
  trap 'kill $SERVER 2>/dev/null' EXIT
  sleep 2
fi

fail=0
for t in regress test-mylist test-mylist-fresh test-realflow test-ratelimit \
         test-poisoned test-addtolist test-stampede test-failstates test-newviews \
         test-mobile test-home test-api \
         test-core test-security test-nav test-visual \
         test-list test-browse test-shell \
         test-detail-social test-modern test-new; do
  printf '%-24s ' "$t"
  # Every suite but New's own covers Classic (see ui.js).
  pre='--require ./ui.js'; [ "$t" = test-new ] && pre=''
  if out=$(cd tests && timeout 300 node $pre "$t.js" 2>&1); then echo ok
  else echo FAILED; echo "$out" | tail -12; fail=1; fi
done
exit $fail
