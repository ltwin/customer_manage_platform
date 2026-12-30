#!/bin/bash
# Run from this worktree. Each browser gets its own project and closes before
# the next one starts. A failed case leaves its logs and screenshot on disk.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
export EXPO_DEMO=v38 SHOOT_REQUIRE_MODELS=1
unset V38_BASELINE QA_KEEP_FIXTURES QA_PHASE
mkdir -p var/v38/qa
out="$(mktemp -d "$PWD/var/v38/qa/run-$(date +%Y%m%d-%H%M%S)-XXXX")"
echo "本轮证据 $out"
verify_stage() {
  local stage="$1" script
  shift
  for script in "$@"; do
    export QA_SHOTS="$out/$stage/$script"
    mkdir -p "$QA_SHOTS"
    printf '\n%s  %s\n' "$stage" "$script"
    node "frontend/scripts/$script.e2e.mjs" 2>&1 | tee "$QA_SHOTS/result.log"
    printf '%s %s OK\n' "$stage" "$script" >> "$out/passed"
  done
}
verify_core() {
  node --test --test-concurrency=1 --experimental-transform-types \
    frontend/scripts/creative-scene-interaction.test.ts \
    frontend/scripts/creative-scene-{pose-*,rig*,timeline*}.test.ts \
    frontend/scripts/shootpose.test.mjs frontend/scripts/shootbinding.test.mjs \
    frontend/scripts/shoot3[3-8]*.test.mjs 2>&1 | tee "$out/frontend.log"
  (cd frontend && ./node_modules/.bin/tsc -b --pretty false) 2>&1 | tee "$out/types.log"
  (cd frontend && ./node_modules/.bin/oxlint src/shootphoto src/shootbinding src/shootcamera/session.ts \
    src/shootpose/{Inspector.tsx,props.ts} src/shootdirector/App.tsx src/shootdemo/entry.ts \
    src/creative-scene/{SceneEditor.tsx,Viewport.tsx,viewState.ts,rig/{attachmentRuntime,attachments,contactTransform}.ts,transform/modal.ts,input/navigation.ts} \
    src/creative-canvas/editor/documentExtension.ts scripts/shoot{34-harness,34-series.e2e,35-perf.e2e,37-*.e2e,38-*}.mjs) 2>&1 | tee "$out/lint.log"
  (cd backend && GOMAXPROCS=2 go test -tags shootdemo -p 1 ./cmd/shootdemo ./internal/creativeagent \
    -count=1 -parallel=1 -run '^TestShootDemo' -v) 2>&1 | tee "$out/go.log"
  make generate-check 2>&1 | tee "$out/generate.log"
}
if [ "$#" = 0 ]; then set -- core P0 P1 P2 P3 P4 P5 P6 P7 P8; fi
for stage in "$@"; do
  if [ "$stage" = core ]; then verify_core; continue; fi
  curl -fsS --max-time 4 http://127.0.0.1:18818/healthz | grep -q ok
  curl -fsS --max-time 4 http://127.0.0.1:8818/v38.html | grep -q 'Eurika V38'
  case "$stage" in
    P0) verify_stage P0 shoot38-p0 ;;
    P1) verify_stage P1 shoot38-p1 shoot38-align ;;
    P2) verify_stage P2 shoot38-p2 shoot38-joint ;;
    P3) verify_stage P3 shoot38-p3 shoot38-grab shoot38-personal shoot38-hand-off ;;
    P4) verify_stage P4 shoot38-p4 ;;
    P5) verify_stage P5 shoot38-p5 shoot38-p5-overlap ;;
    P6) verify_stage P6 shoot38-p6 shoot38-p6-wall ;;
    P7) verify_stage P7 shoot38-p7 shoot38-p7-parts ;;
    P8) verify_stage P8 shoot38-p8 shoot38-coverage shoot34-history shoot34-series \
      shoot35-perf shoot38-perf shoot37-gear shoot37-meter shoot37-venue shoot37-calibration ;;
    *) echo "可选 core 或 P0 至 P8" >&2; exit 2 ;;
  esac
done
echo "已通过 $*"
echo "$out"
