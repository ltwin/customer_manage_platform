#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../../.."
mkdir -p var/v15
envfile="${1:-$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.env}"
start_job() {
  local key="$1" label="local.eurika.v15.$1"
  shift
  if launchctl list "$label" >/dev/null 2>&1; then
    launchctl remove "$label"
    sleep 1
  fi
  launchctl submit -l "$label" -o "$PWD/var/v15/$key.log" -e "$PWD/var/v15/$key.err" \
    -- /bin/bash -c 'cd "$1"; export PATH="$2" EXPO_DEMO=v15; shift 2; exec "$@"' launch "$PWD" "$PATH" "$@"
}
if [ ! -x frontend/node_modules/.bin/vite ]; then (cd frontend && npm ci); fi
if ! curl -fsS --max-time 2 http://127.0.0.1:18795/healthz >/dev/null 2>&1; then
  (cd backend && GOMAXPROCS=2 go build -p 1 -ldflags="-s -w" -tags shootdemo -o bin/shootdemo-v15 ./cmd/shootdemo)
  start_job api node docs/prototypes/creative-workspace/v8/serve.mjs "$envfile" v15
fi
url=http://127.0.0.1:8795/v15.html
if ! curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
  (cd frontend && npm run build:sandbox)
  start_job ui frontend/node_modules/.bin/vite frontend --config frontend/vite.shoot-demo.ts
fi
for i in {1..60}; do
  if curl -fsS --max-time 2 http://127.0.0.1:18795/healthz 2>/dev/null | grep -q ok && \
    curl -fsS --max-time 2 "$url" 2>/dev/null | grep -q '/src/shootpose/main.tsx'; then
    echo "$url"
    exit 0
  fi
  sleep 1
done
echo "请检查 var/v15/api.err 和 var/v15/ui.err" >&2
exit 1
