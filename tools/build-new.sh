#!/usr/bin/env bash
# Expands styles/new.src.css into styles/new.css: `$N` becomes the scope
# selector :root[data-ui="new"], which out-ranks Classic. No
# other processing. Run after editing the source.
set -eu
cd "$(dirname "$0")/.."
{
  echo '/* GENERATED from styles/new.src.css by tools/build-new.sh — edit the source. */'
  sed 's/\$N/:root[data-ui="new"]/g' styles/new.src.css
} > styles/new.css
echo "wrote styles/new.css"
