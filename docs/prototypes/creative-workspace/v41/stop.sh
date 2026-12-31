#!/bin/bash
# Optional local teardown. Keep the demo DB, media, samples and all other versions.
set -euo pipefail
for role in ui api; do
  name="local.eurika.v41.$role"
  if launchctl list "$name" >/dev/null 2>&1; then launchctl remove "$name"; fi
done
container=eurika-shoot-v41-postgres
if [ "$(docker inspect -f '{{index .Config.Labels "eurika.shootdemo"}} {{.State.Running}}' "$container" 2>/dev/null || true)" = "v41 true" ]; then
  docker stop --time 15 "$container"
fi
