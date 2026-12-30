#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../../.."
mkdir -p var/v40 backend/bin
envfile="${1:-$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.env}"
start_job() {
  local key="$1" label="local.eurika.v40.$1"
  shift
  if launchctl list "$label" >/dev/null 2>&1; then
    launchctl remove "$label"
    sleep 1
  fi
  launchctl submit -l "$label" -o "$PWD/var/v40/$key.log" -e "$PWD/var/v40/$key.err" \
    -- /bin/bash -c 'cd "$1"; export PATH="$2" EXPO_DEMO=v40 RAYON_NUM_THREADS=2 GOMAXPROCS=2; shift 2; exec /usr/bin/nice -n 8 "$@"' launch "$PWD" "$PATH" "$@"
}
if [ ! -x frontend/node_modules/.bin/vite ]; then
  QA_MAX_RSS_MIB=1400 python3 docs/prototypes/creative-workspace/v40/guard.py npm --prefix frontend ci
fi
if [ "${V40_REFRESH_API:-}" = 1 ] || ! curl -fsS --max-time 2 http://127.0.0.1:18820/healthz >/dev/null 2>&1; then
  # A machine restart should not trigger a cold rebuild when the demo binary
  # still matches the sources. The browser/API setup uses a single V40 job.
  if [ ! -x backend/bin/shootdemo-v40 ] || [ -n "$(find backend/cmd/shootdemo backend/internal backend/go.mod backend/go.sum -newer backend/bin/shootdemo-v40 -type f -print -quit)" ]; then
    QA_MAX_RSS_MIB=1700 python3 docs/prototypes/creative-workspace/v40/guard.py /bin/bash -c 'cd backend && GIT_DIR="$(git rev-parse --absolute-git-dir)" GIT_WORK_TREE="$(git rev-parse --show-toplevel)" GOMAXPROCS=2 GOMEMLIMIT=640MiB nice -n 10 go build -p 1 -ldflags="-s -w" -tags shootdemo -o bin/shootdemo-v40 ./cmd/shootdemo'
  fi
  start_job api node docs/prototypes/creative-workspace/v8/serve.mjs "$envfile" v40
fi
url=http://127.0.0.1:8820/v40.html
if ! curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
  QA_MAX_RSS_MIB=850 python3 docs/prototypes/creative-workspace/v40/guard.py npm --prefix frontend run build:sandbox
  start_job ui node --max-old-space-size=768 frontend/node_modules/.bin/vite frontend --config frontend/vite.shoot-v40.ts
fi
for i in {1..60}; do
  if curl -fsS --max-time 2 http://127.0.0.1:18820/healthz 2>/dev/null | grep -q ok && \
    curl -fsS --max-time 2 "$url" 2>/dev/null | grep -q '/src/shootbook/main.tsx'; then
    echo "$url"
    exit 0
  fi
  sleep 1
done
echo "请检查 var/v40/api.err 和 var/v40/ui.err" >&2
exit 1
