#!/bin/bash
# Resource-dependent suite. A green exit must include both the JS and Go real-rig paths.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
export SHOOT_REQUIRE_MODELS=1
test -s var/v9/builtin/catalog.json || { echo "缺少 var/v9/builtin/catalog.json，真实骨架验证未运行" >&2; exit 1; }
mkdir -p var/v13/qa
(cd frontend && node --experimental-transform-types --test --test-concurrency=1 scripts/shoot13.test.mjs scripts/shootbinding.test.mjs scripts/shoot-demo-entry.test.mjs) | tee var/v13/qa/strict.log
grep -Eq 'skipped 0$' var/v13/qa/strict.log
(cd backend && GOMAXPROCS=2 go test -p 1 -tags shootdemo -count=1 -v -run '^TestShootDemoBoneLinkTools$' ./internal/creativeagent) | tee var/v13/qa/strict-go.log
grep -q '^--- PASS: TestShootDemoBoneLinkTools ' var/v13/qa/strict-go.log
