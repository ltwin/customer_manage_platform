#!/bin/bash
# From the dedicated worktree. All browser jobs run serially against V40 only.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
export EXPO_DEMO=v40 SHOOT_REQUIRE_MODELS=1
unset QA_KEEP_FIXTURES V38_BASELINE QA_PHASE QA_INLINE_STRIP QA_ENGINE
mkdir -p var/v40/qa
out="$(mktemp -d "$PWD/var/v40/qa/check-$(date +%Y%m%d-%H%M%S)-XXXX")"
echo "证据目录 $out"
check() {
  local label="$1"
  shift
  export QA_SHOTS="$out/$label"
  mkdir -p "$QA_SHOTS"
  echo "正在验证 $label"
  if python3 docs/prototypes/creative-workspace/v40/guard.py "$@" > "$QA_SHOTS/result.log" 2>&1; then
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
  curl -fsS --max-time 4 http://127.0.0.1:18820/healthz | grep -q ok
  curl -fsS --max-time 4 http://127.0.0.1:8820/v40.html | grep -q 'Eurika V40'
  [ "$(docker inspect -f '{{index .Config.Labels "eurika.shootdemo"}}' eurika-shoot-v40-postgres)" = v40 ]
}
get_sample() {
  if [ -z "$sample" ]; then
    check sample node frontend/scripts/shoot38-sample.mjs
    sample="$(python3 -c 'import sys,json;print(next(json.loads(s)["sample"] for s in open(sys.argv[1]) if s.startswith("{\"blank\"")))' "$out/sample/result.log")"
  fi
}
if [ "$#" = 0 ]; then set -- core; fi
limit() {
  export QA_MAX_RSS_MIB="$1"
  if [ -n "$budget" ] && [ "$budget" -lt "$1" ]; then export QA_MAX_RSS_MIB="$budget"; fi
}
budget="${QA_MAX_RSS_MIB:-}"
for mode in "$@"; do
  case "$mode" in
    core)
      limit 650
      check core node --test --test-concurrency=1 --experimental-transform-types frontend/scripts/shoot40-*.test.mjs ;;
    scene)
      require_scene
      limit 1500
      get_sample
      check scene node frontend/scripts/shoot40-scene.e2e.mjs "$sample" ;;
    dual|light|camera|scope|empty)
      require_scene
      limit 1800
      file="shoot40-$mode"
      if [ "$mode" = empty ]; then file=shoot39-entry; fi
      check "$mode" env QA_COMPACT=1 QA_LIGHT_BROWSER=1 QA_WEBGL=1 node "frontend/scripts/$file.e2e.mjs" ;;
    equipment)
      require_scene
      limit 350
      check equipment-unit node --test --test-isolation=none --experimental-transform-types frontend/scripts/shoot40-equipment.test.mjs frontend/scripts/creative-scene-pick-lines.test.ts
      limit 2100
      check equipment-views env QA_COMPACT=1 QA_LIMIT_BROWSER=1 QA_PHASE=views QA_WEBGL=0 QA_LIGHT_BROWSER=0 node frontend/scripts/shoot40-equipment.e2e.mjs
      check equipment-props env QA_COMPACT=1 QA_LIMIT_BROWSER=1 QA_PHASE=props QA_WEBGL=1 QA_LIGHT_BROWSER=1 node frontend/scripts/shoot40-equipment.e2e.mjs
      limit 1500
      check equipment-output env QA_COMPACT=1 QA_LIMIT_BROWSER=1 QA_WEBGL=0 QA_LIGHT_BROWSER=0 node frontend/scripts/shoot40-equipment-output.e2e.mjs ;;
    motion)
      require_scene
      limit 2150
      check motion env QA_COMPACT=1 QA_WEBGL=0 QA_LIGHT_BROWSER=0 node frontend/scripts/shoot40-motion.e2e.mjs ;;
    view|download|journey)
      require_scene
      limit 2510
      get_sample
      case "$mode" in
        view) file=shoot40-surface ;;
        journey) file=shoot38-sample ;;
        download) file=shoot39-download ;;
      esac
      check "$mode" node "frontend/scripts/$file.e2e.mjs" "$sample" ;;
    go)
      limit 1500
      check scene-go bash -c 'cd backend && go test -p 1 -parallel=1 ./internal/creativescene -run "^Test(Tracking|BoneLink|KeyframeVectors|EvaluateAt|Fingerprint|AgentShot)" -count=1'
      check agent-go bash -c 'cd backend && go test -tags shootdemo -p 1 -parallel=1 -run "^Test(V40TrackingCommand|V3[467]Studio|ShootDemoV40Workspace|V34WorkContext)" -count=1 ./cmd/shootdemo ./internal/creativeagent' ;;
    schema)
      limit 1350
      check schema make generate-check ;;
    types)
      limit 1990
      check types frontend/node_modules/.bin/tsc -b frontend --pretty false ;;
    lint)
      limit 760
      check lint bash -c 'cd frontend && ./node_modules/.bin/oxlint --threads=1 src/shootphoto src/shootbinding/{version,native}.ts src/shootdemo/entry.ts src/shootdirector/App.tsx src/shootpose/{Inspector.tsx,layout.ts} src/shootcamera/session.ts src/creative-canvas/editor/documentExtension.ts src/creative-scene/{SceneEditor.tsx,Viewport.tsx,fixtures/{FixtureHelper.tsx,equipment*.ts},objects/SceneObjects.tsx,render/sceneRenderer.ts,viewportSession.ts,workspaceViewport.tsx,editing.ts,panels/Properties.tsx,rig/{tracking,trackEdit,attachmentRuntime,contactTransform}.ts,rig/{TrackGuide,TrackingPanel}.tsx,state/{apply,workingFrame,sceneStore}.ts,timeline/{channels,keys}.ts} scripts/shoot40-*.mjs scripts/{studio-track,studio-tools,scene-grip,shoot34-harness,shoot38-sample,shoot38-studio,shoot38-sample.e2e,shoot39-download.e2e,shoot39-entry.e2e,shoot39-switch.e2e}.mjs vite.shoot-v40.ts' ;;
    unit)
      limit 930
      check timeline node --test --test-concurrency=1 --experimental-transform-types frontend/scripts/creative-scene-{camera,interaction,lighting,rig*,timeline*,pose-*,workspace-shell}.test.ts
      check gesture node --test --test-concurrency=1 --experimental-transform-types frontend/scripts/shoot{pose,binding}.test.mjs frontend/scripts/shoot3[3-8]*.test.mjs frontend/scripts/shoot39-viewport.test.mjs frontend/scripts/shoot40-*.test.mjs ;;
    switch|gi)
      require_scene
      limit 2600
      get_sample
      engine=''
      if [ "$mode" = gi ]; then engine='实时 GI'; fi
      check "$mode" env QA_STAGE=7 QA_ROUNDS=3 QA_FIRST_IDLE=1200 QA_ENGINE="$engine" node frontend/scripts/shoot39-switch.e2e.mjs "$sample" ;;
    *)
      echo "可选 core scene dual light camera scope empty equipment motion view download journey go schema types lint unit switch gi" >&2
      exit 2 ;;
  esac
done
echo "已通过 $*"
echo "$out"
