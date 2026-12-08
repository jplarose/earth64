#!/usr/bin/env bash
# End-to-end check of the editable export: synthetic scene -> export ZIP -> Blender + Fast64 (fast64_setup.py)
# -> Fast64's own SM64 level export to C -> every vertex, object and collision triangle compared with Earth 64's model.
#   FAST64=/path/to/fast64 [BLENDER=blender] tests/n64/export_blender.sh [work dir]
# FAST64 is a checkout of https://github.com/Fast-64/fast64 (the add-on folder).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BLENDER="${BLENDER:-blender}"
: "${FAST64:?set FAST64 to a Fast64 checkout (https://github.com/Fast-64/fast64)}"
WORK="${1:-$(mktemp -d)}"
mkdir -p "$WORK/scripts/addons"
ln -sfn "$(cd "$FAST64" && pwd)" "$WORK/scripts/addons/fast64"

node "$ROOT/tests/n64/synth_scene.mjs" "$WORK/scene" >/dev/null
node "$ROOT/tools/generate.mjs" --scene "$WORK/scene" --export "$WORK/level.zip" --name "Export Test" --quiet
rm -rf "$WORK/unzipped" && mkdir "$WORK/unzipped" && (cd "$WORK/unzipped" && unzip -q ../level.zip)
LEVEL="$WORK/unzipped/export_test"
export BLENDER_USER_SCRIPTS="$WORK/scripts"
(cd "$LEVEL" && "$BLENDER" --background --factory-startup --addons fast64 --python fast64_setup.py 2>&1 | grep '\[earth64\]')
"$BLENDER" --background --factory-startup --addons fast64 "$LEVEL/level.blend" --python "$ROOT/tests/n64/export_fast64_c.py" -- "$WORK/fast64" 2>&1 | grep '\[earth64-test\]'
node "$ROOT/tests/n64/export_compare.mjs" "$WORK/scene" "$WORK/fast64/earth64"
