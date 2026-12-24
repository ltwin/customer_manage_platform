#!/bin/bash
# macOS entry point. Jobs are scoped to the current login session.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
mkdir -p var/v8

address=http://127.0.0.1:8788/v8.html
envfile="${1:-$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.env}"
if [ ! -f "$envfile" ]; then
  echo "没有找到 $envfile，内置人体和助手需要本机的 OSS 与 DeepSeek 配置。" >&2
fi
start_job() {
  local key="$1" label="local.eurika.v8.$1"
  shift
  if launchctl list "$label" >/dev/null 2>&1; then
    launchctl start "$label"
  else
    launchctl submit -l "$label" -o "$PWD/var/v8/$key.log" -e "$PWD/var/v8/$key.err" \
      -- /bin/bash -c 'cd "$1"; export PATH="$2"; shift 2; exec "$@"' launch "$PWD" "$PATH" "$@"
  fi
}
if ! curl -fsS --max-time 2 http://127.0.0.1:18788/healthz >/dev/null 2>&1; then
  (cd backend && go build -p 3 -tags shootdemo -o bin/shootdemo ./cmd/shootdemo)
  start_job api node docs/prototypes/creative-workspace/v8/serve.mjs "$envfile"
fi
if ! curl -fsS --max-time 2 "$address" >/dev/null 2>&1; then
  if [ ! -x frontend/node_modules/.bin/vite ]; then (cd frontend && npm ci); fi
  (cd frontend && npm run build:sandbox)
  start_job ui frontend/node_modules/.bin/vite frontend --config frontend/vite.shoot-demo.ts
fi
for i in {1..60}; do
  if curl -fsS --max-time 2 http://127.0.0.1:18788/healthz >/dev/null 2>&1 && \
    curl -fsS --max-time 2 "$address" 2>/dev/null | grep -q '/src/shootdemo/main.tsx'; then
    printf '%s\n' "$address"
    exit 0
  fi
  sleep 1
done
echo "启动未完成，请检查 var/v8/api.err 和 var/v8/ui.err" >&2
exit 1
