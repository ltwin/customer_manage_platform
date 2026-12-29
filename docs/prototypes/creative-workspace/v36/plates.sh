#!/bin/bash
# Regenerate the gallery from the production renderer, without an Agent or a provider.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
export EXPO_DEMO=v36 ENGINE=realtime_gi
out="${1:-var/v36/plates}"
mkdir -p "$out"
curl -fsS --max-time 2 http://127.0.0.1:8816/v36.html >/dev/null
for tool in magick cwebp node zip unzip; do
  command -v "$tool" >/dev/null || { echo "需要 $tool" >&2; exit 1; }
done
render() {
  PLATE="$1" SIDE="$2" USE="$3" QA_SHOTS="$out/$4" node frontend/scripts/shoot36-plates.e2e.mjs
}
for pair in portrait modifiers measured duet; do
  render "$pair" 1024 export "plates-$pair"
done
render spill 512 view p3-spill
render shadow 576 view p3-shadow
render mirror 480 view p3-mirror
render mist 448 view p3-mist
render ies 384 view p3-gi
node frontend/scripts/shoot36-measure.mjs "$out"
node frontend/scripts/shoot36-gallery.mjs "$out"
node frontend/scripts/shoot36-export.mjs "$out"
mkdir -p "$out/gallery"
QA_SHOTS="$out/gallery" node frontend/scripts/shoot36-gallery.e2e.mjs
