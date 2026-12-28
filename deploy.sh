#!/bin/sh
set -eu
cd "$(dirname "$0")"

if [ ! -f dist/index.html ]; then
  sh build.sh
fi

WRANGLER_HIDE_BANNER=true npx --yes wrangler@latest deploy
