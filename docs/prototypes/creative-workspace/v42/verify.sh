#!/bin/bash
# Run one phase at a time, from the dedicated worktree.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
base=docs/prototypes/creative-workspace/v42
mkdir -p var/v42/qa
check() {
  local name="$1" limit="$2"
  shift 2
  export QA_SHOTS="$(mktemp -d "$PWD/var/v42/qa/$name-XXXX")"
  echo "$QA_SHOTS"
  QA_MAX_RSS_MIB="$limit" python3 "$base/guard.py" "$@" 2>&1 | tee "$QA_SHOTS/log"
}
unset QA_KEEP_FIXTURES V38_BASELINE
export QA_WEBGL=1 QA_LIGHT_BROWSER=1
for mode in "${@:-unit}"; do
  case "$mode" in
    geometry) check geometry 250 node --experimental-transform-types --v8-pool-size=1 --max-old-space-size=90 frontend/scripts/shoot42-geometry.mjs ;;
    sample) check "$mode" 1600 node --experimental-transform-types frontend/scripts/shoot38-sample.mjs ;;
    empty|studio|general|album|legacy|handoff|compare|story|export)
      export QA_PHASE="$mode"
      check "$mode" 2050 node --experimental-transform-types --max-old-space-size=200 frontend/scripts/shoot42-studio.e2e.mjs ;;
    unit) check "$mode" 350 node --experimental-transform-types --test --test-isolation=none frontend/scripts/shoot42-{shots,export}.test.mjs frontend/scripts/shoot41-commands.test.mjs frontend/scripts/shoot40-{equipment,motion}.test.mjs frontend/scripts/creative-scene-pick-lines.test.ts ;;
    types) check "$mode" 1980 node --v8-pool-size=1 --max-semi-space-size=2 --max-old-space-size=1620 frontend/node_modules/typescript/bin/tsc -b frontend --pretty false ;;
    route) check "$mode" 1300 /bin/bash -c 'cd backend && go test -p 1 -tags shootdemo ./cmd/shootdemo -run "TestShootDemoV4[012]Workspace" -count=1' ;;
    schema) check "$mode" 1300 make generate-check ;;
    add|context|edit|remove|group|model|import|library|roundtrip|pointer|hover)
      export QA_PHASE="$mode"
      check "$mode" 2050 node --experimental-transform-types --max-old-space-size=200 frontend/scripts/shoot41-edit.e2e.mjs ;;
    switch)
      : "${QA_SAMPLE:?请先运行 sample，将 sample 网址设为 QA_SAMPLE}"
      QA_LIGHT_BROWSER=0 QA_WEBGL=0 QA_STAGE=7 QA_ROUNDS=2 QA_FIRST_IDLE=1000 check switch 2100 node --experimental-transform-types frontend/scripts/shoot39-switch.e2e.mjs "$QA_SAMPLE" ;;
    *) echo "未知验证项目 $mode" >&2; exit 1 ;;
  esac
done
