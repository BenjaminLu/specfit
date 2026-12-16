#!/bin/sh
# The banner in README.md, from src/hero.html. src/page.webp is a copy of docs/images/discuss.webp.
set -eu
cd "$(dirname "$0")"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --user-data-dir="$(mktemp -d)" --allow-file-access-from-files --hide-scrollbars --force-device-scale-factor=2 --virtual-time-budget=6000 --window-size=1280,640 --screenshot="$PWD/hero.png" "file://$PWD/src/hero.html" 2>/dev/null
