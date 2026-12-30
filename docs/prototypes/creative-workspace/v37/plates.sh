#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../../.."
export EXPO_DEMO=v37 SIDE=960 USE=export
export PLATE_ROOT="${PLATE_ROOT:-var/v37/qa}"
for PLATE in hall axis shape mix record; do
  export PLATE QA_SHOTS="$PLATE_ROOT/plates-$PLATE"
  node frontend/scripts/shoot37-plates.e2e.mjs
done
node frontend/scripts/shoot37-book.mjs
