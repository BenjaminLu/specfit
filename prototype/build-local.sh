#!/bin/sh
# Wrap the Artifact page (design-loop.html) in a minimal document so it opens straight from disk.
# The reset matches what the Artifact host adds around the page.
set -e
cd "$(dirname "$0")"
{
  printf '%s' '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>/* same reset as the host: */ body{margin:0;font:14px system-ui} img{max-width:100%} [hidden]{display:none!important}</style></head><body>'
  cat design-loop.html
  printf '%s\n' '</body></html>'
} > index.html
echo "wrote $(pwd)/index.html ($(wc -c < index.html | tr -d ' ') bytes)"
