#!/bin/bash
# From the dedicated worktree. All browser jobs run serially against V39 only.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
export EXPO_DEMO=v39 SHOOT_REQUIRE_MODELS=1
unset QA_KEEP_FIXTURES V38_BASELINE QA_PHASE QA_INLINE_STRIP QA_ENGINE
mkdir -p var/v39/qa
out="$(mktemp -d "$PWD/var/v39/qa/check-$(date +%Y%m%d-%H%M%S)-XXXX")"
echo "证据目录 $out"
check() {
  local label="$1"
  shift
  export QA_SHOTS="$out/$label"
  mkdir -p "$QA_SHOTS"
  echo "正在验证 $label"
  if python3 docs/prototypes/creative-workspace/v39/guard.py "$@" > "$QA_SHOTS/result.log" 2>&1; then
    tail -2 "$QA_SHOTS/result.log" | cut -c1-230
    echo "$label" >> "$out/passed"
  else
    local code=$?
    tail -18 "$QA_SHOTS/result.log" | cut -c1-250
    return "$code"
  fi
}
sample="${QA_SAMPLE:-}"
require_scene() {
  curl -fsS --max-time 4 http://127.0.0.1:18819/healthz | grep -q ok
  curl -fsS --max-time 4 http://127.0.0.1:8819/v39.html | grep -q 'Eurika V39'
  [ "$(docker inspect -f '{{index .Config.Labels "eurika.shootdemo"}}' eurika-shoot-v39-postgres)" = v39 ]
}
get_sample() {
  if [ -z "$sample" ]; then
    check sample node frontend/scripts/shoot38-sample.mjs
    sample="$(python3 -c 'import sys,json;print(next(json.loads(s)["sample"] for s in open(sys.argv[1]) if s.startswith("{\"blank\"")))' "$out/sample/result.log")"
  fi
}
scenes() {
  for file in "$@"; do
    check "$file" node "frontend/scripts/$file.e2e.mjs"
  done
}
if [ "$#" = 0 ]; then set -- switch; fi
for mode in "$@"; do
  case "$mode" in
    unit)
      check render-unit node --test --test-concurrency=1 --experimental-transform-types \
        frontend/scripts/creative-scene-{camera,exposure,gi,gpu,interaction,lighting,materials,probes,render-capability,screenshot,trace*,workspace-shell}.test.ts
      check pose-unit node --test --test-concurrency=1 --experimental-transform-types \
        frontend/scripts/creative-scene-{pose-*,rig*,timeline*}.test.ts
      check studio-unit node --test --test-concurrency=1 --experimental-transform-types \
        frontend/scripts/shootpose.test.mjs frontend/scripts/shootbinding.test.mjs \
        frontend/scripts/shoot3[3-8]*.test.mjs frontend/scripts/shoot39-viewport.test.mjs
      # The test runner's subprocess does not forward --expose-gc.
      check shadow-unit node --max-old-space-size=192 --expose-gc --experimental-transform-types frontend/scripts/shoot39-shadow.test.mjs ;;
    types)
      check types frontend/node_modules/.bin/tsc -b frontend --pretty false ;;
    lint)
      check lint bash -c 'cd frontend && ./node_modules/.bin/oxlint --threads=1 \
        src/shootphoto src/shootdirector/App.tsx src/shootbinding/version.ts src/shootdemo/{draw.ts,Preview.tsx,entry.ts} \
        src/creative-scene/{SceneEditor.tsx,Viewport.tsx,workspaceViewport.tsx,viewportSession.ts,ViewLooks.tsx,lookOptions.ts,viewState.ts,screenshot.ts,host/render.ts,state/sceneStore.ts,render/{gpu,sceneRenderer,volumes/shadow,lightModel/shadowFilter,canvasTarget,editorialLook,probes/volume,trace/{base,tables,visibility,hit}}.ts} \
        src/creative-canvas/editor/{WorkspacePage.tsx,documentExtension.ts} scripts/creative-scene-{trace,screenshot}.test.ts \
        scripts/shoot{34-harness,34-series.e2e,35-perf.e2e,37-*.e2e,38-perf.e2e,38-sample*,38-studio,39-*}.mjs vite.shoot-v39.ts' ;;
    go)
      check go bash -c 'cd backend && go test -tags shootdemo -p 1 ./cmd/shootdemo ./internal/creativeagent -count=1 -parallel=1 -run "^TestShootDemo" -v' ;;
    schema)
      check schema make generate-check ;;
    switch|gi|endurance)
      require_scene
      get_sample
      count=6
      engine=''
      if [ "$mode" = endurance ]; then count=16; fi
      if [ "$mode" = gi ]; then engine='实时 GI'; fi
      check "$mode" env QA_STAGE=7 QA_ROUNDS="$count" QA_FIRST_IDLE=1200 QA_ENGINE="$engine" node frontend/scripts/shoot39-switch.e2e.mjs "$sample" ;;
    entry|material|recovery)
      require_scene
      scenes "shoot39-$mode" ;;
    sharing|looks|strip|compat|interrupt|download)
      require_scene
      get_sample
      check "$mode" node "frontend/scripts/shoot39-$mode.e2e.mjs" "$sample" ;;
    fallback)
      require_scene
      get_sample
      check fallback env QA_INLINE_STRIP=1 node frontend/scripts/shoot39-strip.e2e.mjs "$sample" ;;
    journey)
      require_scene
      get_sample
      check sample-view node frontend/scripts/shoot38-sample.e2e.mjs "$sample"
      scenes shoot38-p8 shoot38-coverage ;;
    navigation)
      require_scene
      scenes shoot38-align shoot38-p1 shoot38-hand-off ;;
    posing)
      require_scene
      scenes shoot38-p3 shoot38-grab shoot38-personal shoot38-p4 shoot38-p5-overlap ;;
    lighting)
      require_scene
      scenes shoot37-meter shoot37-gear shoot37-venue shoot37-calibration ;;
    history)
      require_scene
      scenes shoot34-history shoot34-series ;;
    motion)
      require_scene
      scenes shoot35-perf shoot38-perf ;;
    *)
      echo "可选 unit types lint go schema switch gi endurance entry material recovery sharing looks strip compat interrupt download fallback journey navigation posing lighting history motion" >&2
      exit 2 ;;
  esac
done
echo "已通过 $*"
echo "$out"
