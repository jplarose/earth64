# Blender side of tests/n64/export_blender.sh: exports the level.blend that fast64_setup.py made to C with
# Fast64's own SM64 level exporter (custom export path), the way a user would press "Export Level".
#   blender --background --addons fast64 level.blend --python export_fast64_c.py -- <out dir>
import bpy
import os
import sys

out = sys.argv[sys.argv.index("--") + 1]
os.makedirs(out, exist_ok=True)
scene = bpy.context.scene
props = scene.fast64.sm64.combined_export
props.non_decomp_level = True
props.custom_level_path = out
props.custom_level_name = "earth64"
scene.saveTextures = True

# headless Blender has no 3D view, which Fast64's unhide step needs (hide_view_clear): unhide directly
for name, mod in list(sys.modules.items()):
    if name.endswith("fast64_internal.utility") or name.endswith("sm64_level_writer"):
        if hasattr(mod, "unhideAllAndGetHiddenState"):
            def unhide(sc):
                for o in sc.objects:
                    o.hide_set(False)
                return ([], [])
            mod.unhideAllAndGetHiddenState = unhide

root = bpy.data.objects["E64 Level Root"]
for o in bpy.context.selected_objects:
    o.select_set(False)
root.select_set(True)
bpy.context.view_layer.objects.active = root
result = bpy.ops.object.sm64_export_level()
print("[earth64-test] fast64 export:", result)
sys.exit(0 if result == {"FINISHED"} else 1)
