#!/usr/bin/env bash
# Regenerate the three dashboard screenshots from a built out/ directory.
# Usage: bash scripts/screenshot.sh [out-dir] [chrome-binary]
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-out}"
CHROME="${2:-${CHROME:-/opt/meta-chromium/chrome}}"
mkdir -p screenshots
BASE="file://$PWD/$OUT/dashboard/index.html"
shot() { # name, query
  "$CHROME" --headless=new --disable-gpu --no-sandbox --hide-scrollbars \
    --window-size=1440,900 --virtual-time-budget=4000 \
    --screenshot="screenshots/$1" "$BASE$2" >/dev/null 2>&1
  echo "screenshots/$1"
}
shot 1-board.png ""
shot 2-detail.png "?detail=steakhouse-financial"
shot 3-filtered.png "?cat=RWA"
ls -lh screenshots/
