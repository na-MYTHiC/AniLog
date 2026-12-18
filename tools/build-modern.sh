#!/usr/bin/env bash
# Expands styles/modern.src.css into styles/modern.css: `$M` becomes the scope
# selector :root[data-design="modern"], so every Modern rule applies only with
# Modern chosen. No other processing. Run after editing the source.
set -eu
cd "$(dirname "$0")/.."
{
  echo '/* GENERATED from styles/modern.src.css by tools/build-modern.sh — edit the source. */'
  sed 's/\$M/:root[data-design="modern"]/g' styles/modern.src.css
} > styles/modern.css
echo "wrote styles/modern.css"
