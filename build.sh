#!/bin/sh
set -eu
cd "$(dirname "$0")"

BLOOD="${BLOOD_BIN:-$HOME/.blood/bin/blood}"
export PATH="$HOME/.blood/bin:$HOME/.local/bin:$PATH"
if [ -z "${BLOOD_WASM_LD:-}" ] && [ -x "$HOME/.local/bin/wasm-ld" ]; then
  export BLOOD_WASM_LD="$HOME/.local/bin/wasm-ld"
fi
DB="target/blood-store"

mkdir -p target
"$BLOOD" --db "$DB" check --all-errors
"$BLOOD" --db "$DB" test

"$BLOOD" --db "$DB" build gn.root -o target/greatest-ninja.wasm --emit cdylib --target wasm32-unknown-unknown --opt z
mkdir -p worker
cp target/greatest-ninja.wasm worker/game.wasm
"$BLOOD" --db "$DB" build gn_site.main -o target/gn-site-build
rm -rf dist
./target/gn-site-build dist
