# Earth 64 -> Blender + Fast64 level setup.
#
# Builds an editable Fast64 SM64 level from the files next to this script (level.gltf, level.bin,
# textures/, level.json), all written by Earth 64's "editable export".
#
#   In Blender (with Fast64 installed and enabled): File > New > General, then the Scripting tab >
#   Open > this file > Run Script.
#   Or from a shell:  blender --background --python fast64_setup.py    (saves level.blend here)
#
# What you get: a Level Root empty with one Area Root under it; every chunk of the level as a mesh with
# Fast64 (F3D) materials; the collision as separate meshes (Ignore Render); Mario's start; the coins,
# stars and 1-ups as Fast64 objects; water boxes. Then edit it like any Fast64 level and export it with
# Fast64's SM64 > Level exporter into your HackerSM64 (or sm64 decomp) checkout; see README.md.
import bpy
import json
import os
import sys

FAST64_PRESET = "sm64_vertex_colored_texture"
COLLECTION_PREFIX = "E64 "

# Earth 64's material combiners -> Fast64 colour combiner (A, B, C, D) for colour and for alpha
COMBINERS = {
    "TEX_SHADE": (("TEXEL0", "0", "SHADE", "0"), ("0", "0", "0", "SHADE")),
    "TEX_SHADE_TA": (("TEXEL0", "0", "SHADE", "0"), ("0", "0", "0", "TEXEL0")),
    "TEX_SHADE_PA": (("TEXEL0", "0", "SHADE", "0"), ("0", "0", "0", "PRIMITIVE")),
    "TEX_SHADE_TPA": (("TEXEL0", "0", "SHADE", "0"), ("TEXEL0", "0", "PRIMITIVE", "0")),
    "SHADE_PA": (("0", "0", "0", "SHADE"), ("0", "0", "0", "PRIMITIVE")),
    "WATER": (("TEXEL0", "ENVIRONMENT", "PRIMITIVE", "SHADE"), ("0", "0", "0", "PRIMITIVE")),
    "SHADE": (("0", "0", "0", "SHADE"), ("0", "0", "0", "SHADE")),
}
TEX_FORMATS = {"ci8": "CI8", "ci4": "CI4", "rgba16": "RGBA16", "i8": "I8", "ia16": "IA16", "i4": "I4"}

warnings = []


def warn(msg):
    warnings.append(msg)
    print("[earth64] warning: " + msg)


def here():
    """The export folder: the one holding level.json next to this script.

    From a shell, __file__ is the script's real path. In Blender's text editor, __file__ is only the text
    block's name ("fast64_setup.py", which abspath turns into "/fast64_setup.py"), so the text block's own
    filepath is what points at the folder.
    """
    candidates = []
    try:
        candidates.append(os.path.dirname(os.path.abspath(__file__)))
    except NameError:
        pass
    space = getattr(bpy.context, "space_data", None)
    text = getattr(space, "text", None)
    if text is not None and text.filepath:
        candidates.append(os.path.dirname(bpy.path.abspath(text.filepath)))
    for t in bpy.data.texts:
        if t.filepath:
            candidates.append(os.path.dirname(bpy.path.abspath(t.filepath)))
    if bpy.data.filepath:
        candidates.append(os.path.dirname(bpy.data.filepath))
    candidates.append(os.getcwd())
    for folder in candidates:
        if os.path.isfile(os.path.join(folder, "level.json")):
            return folder
    raise RuntimeError("Cannot find level.json: open fast64_setup.py from the unzipped export folder "
                       "(Scripting tab > Open) and run it there. Looked in: " + ", ".join(dict.fromkeys(candidates)))


def set_prop(owner, path, value):
    """Sets owner.<path> (dotted). Fast64's property names move between versions: a missing one is a warning."""
    parts = path.split(".")
    target = owner
    try:
        for p in parts[:-1]:
            target = getattr(target, p)
        setattr(target, parts[-1], value)
        return True
    except (AttributeError, TypeError, ValueError) as e:
        warn("could not set %s on %s (%s)" % (path, getattr(owner, "name", owner), e))
        return False


def has_fast64():
    return hasattr(bpy.types.Material, "f3d_mat") and hasattr(bpy.types.Object, "sm64_obj_type")


def find_f3d_material_module():
    for name, mod in list(sys.modules.items()):
        if name.endswith("fast64_internal.f3d.f3d_material") and hasattr(mod, "createF3DMat"):
            return mod
    return None


class F3DMaterialFactory:
    """Makes Fast64 F3D materials fast.

    Fast64's createF3DMat links its library .blend with bpy.ops.wm.link on every call, and that gets slower
    with every material already in the file (about 40 ms for the first, 200+ ms by the thousandth, far
    more in the UI, where each link also pushes an undo step). So it is called once, for a template, and
    every material is a copy of the template (a fraction of a millisecond) with its own settings.
    """

    def __init__(self, module):
        self.module = module
        self.template = None

    def new(self, name):
        if self.template is None:
            self.template = self.module.createF3DMat(None, FAST64_PRESET)
            self.template.name = "E64 f3d template"
        mat = self.template.copy()
        mat.name = name
        return mat

    def refresh(self, mat):
        """Rebuilds the material's node preview from its F3D settings (Fast64 skips that for script edits)."""
        update = getattr(self.module, "update_all_node_values", None)
        if update is None:
            set_prop(mat.f3d_mat, "use_default_lighting", mat.f3d_mat.use_default_lighting)
            return
        try:
            with bpy.context.temp_override(material=mat):
                update(mat, bpy.context)
        except Exception as e:  # a Fast64 version with other internals: the material is still right
            warn("could not refresh the node preview of %s (%s)" % (mat.name, e))

    def done(self):
        if self.template is not None and self.template.users == 0:
            bpy.data.materials.remove(self.template)
        self.template = None


def srgb(c):
    return tuple(max(0.0, min(1.0, v / 255.0)) for v in c)


# ------------------------------------------------------------------ geometry
def import_gltf(folder):
    before = set(bpy.data.objects)
    path = os.path.join(folder, "level.gltf")
    if not os.path.exists(path):
        raise RuntimeError("level.gltf is not next to this script (%s)" % folder)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]


def base_name(name):
    # Blender adds .001 when a name is taken
    head, dot, tail = name.rpartition(".")
    return head if dot and tail.isdigit() else name


def fast64_vertex_colours(mesh):
    """The importer's COLOR_0 attribute -> Fast64's corner colour layers "Col" (RGB) and "Alpha" (alpha as grey)."""
    src = None
    for attr in mesh.color_attributes:
        if attr.name not in ("Col", "Alpha"):
            src = attr
            break
    if src is None:
        return False
    n_loops = len(mesh.loops)
    loop_vert = [0] * n_loops
    mesh.loops.foreach_get("vertex_index", loop_vert)
    data = [0.0] * (len(src.data) * 4)
    src.data.foreach_get("color", data)
    if src.domain == "POINT":
        rgba = [0.0] * (n_loops * 4)
        for i, v in enumerate(loop_vert):
            rgba[i * 4:i * 4 + 4] = data[v * 4:v * 4 + 4]
    else:
        rgba = data
    src_name = src.name
    col = mesh.color_attributes.get("Col") or mesh.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
    alpha = mesh.color_attributes.get("Alpha") or mesh.color_attributes.new("Alpha", "BYTE_COLOR", "CORNER")
    rgb = list(rgba)
    for i in range(n_loops):
        rgb[i * 4 + 3] = 1.0
    col.data.foreach_set("color", rgb)
    grey = [0.0] * (n_loops * 4)
    for i in range(n_loops):
        a = rgba[i * 4 + 3]
        # (the "Alpha" layer is read back through the same gamma as colours: store the linear value)
        lin = a / 12.92 if a <= 0.04045 else ((a + 0.055) / 1.055) ** 2.4
        grey[i * 4:i * 4 + 4] = (lin, lin, lin, 1.0)
    alpha.data.foreach_set("color", grey)
    mesh.color_attributes.remove(mesh.color_attributes[src_name])
    mesh.color_attributes.active_color = col
    return True


# ------------------------------------------------------------------ materials
def make_f3d_material(factory, name, info, folder):
    mat = factory.new(name)
    f3d = mat.f3d_mat
    mat.f3d_update_flag = True
    colour, alpha = COMBINERS.get(info.get("combine"), COMBINERS["TEX_SHADE"])
    for comb in ("combiner1", "combiner2"):
        for k, v in zip(("A", "B", "C", "D"), colour):
            set_prop(f3d, "%s.%s" % (comb, k), v)
        for k, v in zip(("A_alpha", "B_alpha", "C_alpha", "D_alpha"), alpha):
            set_prop(f3d, "%s.%s" % (comb, k), v)
    set_prop(f3d, "rdp_settings.g_lighting", False)
    set_prop(f3d, "rdp_settings.g_shade", True)
    set_prop(f3d, "rdp_settings.g_cull_back", bool(info.get("cull", True)))
    set_prop(f3d, "rdp_settings.g_fog", False)
    set_prop(f3d, "set_fog", False)
    set_prop(f3d, "draw_layer.sm64", str(info.get("layer", 1)))
    set_prop(f3d, "tex1.tex_set", False)
    if info.get("prim"):
        set_prop(f3d, "set_prim", True)
        set_prop(f3d, "prim_color", srgb(info["prim"]))
    else:
        set_prop(f3d, "set_prim", False)
    if info.get("env"):
        set_prop(f3d, "set_env", True)
        set_prop(f3d, "env_color", srgb(info["env"]))
    if info.get("texture"):
        path = os.path.join(folder, info["texture"])
        img = bpy.data.images.load(path, check_existing=True)
        set_prop(f3d, "tex0.tex", img)
        set_prop(f3d, "tex0.tex_set", True)
        set_prop(f3d, "tex0.tex_format", TEX_FORMATS.get(info.get("format"), "RGBA16"))
        if (info.get("format") or "").startswith("ci"):
            set_prop(f3d, "tex0.ci_format", "RGBA16")
        set_prop(f3d, "tex0.S.clamp", bool(info.get("clampS")))
        set_prop(f3d, "tex0.S.mirror", bool(info.get("mirrorS")))
        set_prop(f3d, "tex0.T.clamp", bool(info.get("clampT")))
        set_prop(f3d, "tex0.T.mirror", bool(info.get("mirrorT")))
    else:
        set_prop(f3d, "tex0.tex_set", False)
    mat.f3d_update_flag = False
    factory.refresh(mat)
    return mat


def collision_material(name, surface):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    if surface == "SURFACE_DEFAULT":
        set_prop(mat, "collision_all_options", False)
        set_prop(mat, "collision_type_simple", "SURFACE_DEFAULT")
    else:
        set_prop(mat, "collision_all_options", True)
        if not set_prop(mat, "collision_type", surface):
            set_prop(mat, "collision_type", "Custom")
            set_prop(mat, "collision_custom", surface)
    return mat


def replace_materials(objects, mapping):
    for obj in objects:
        if obj.type != "MESH":
            continue
        for slot in obj.material_slots:
            if slot.material and slot.material.name in mapping:
                slot.material = mapping[slot.material.name]


# ------------------------------------------------------------------ level structure
def collection(name, parent):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        parent.children.link(col)
    return col


def move_to(obj, col):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)


def empty(name, col, display="PLAIN_AXES", size=1.0):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = display
    obj.empty_display_size = size
    col.objects.link(obj)
    return obj


def parent_keep(child, parent):
    m = child.matrix_world.copy()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()
    child.matrix_world = m


def setup_object(obj, marker, fast64):
    kind = marker.get("kind")
    if not fast64:
        return
    if kind == "mario_start":
        set_prop(obj, "sm64_obj_type", "Mario Start")
        set_prop(obj, "sm64_obj_mario_start_area", "0x01")
    elif kind == "object":
        set_prop(obj, "sm64_obj_type", "Object")
        set_prop(obj, "sm64_model_enum", "Custom")
        set_prop(obj, "sm64_obj_model", marker["model"])
        set_prop(obj, "sm64_behaviour_enum", "Custom")
        set_prop(obj, "sm64_obj_behaviour", marker["behaviour"])
        if marker.get("bparams"):
            set_prop(obj, "fast64.sm64.game_object.bparams", marker["bparams"])
    # (anything else, e.g. the drivable cars' spots, stays a plain empty: a marker for your own objects)


def main():
    folder = here()
    with open(os.path.join(folder, "level.json"), "r", encoding="utf-8") as f:
        level = json.load(f)
    fast64 = has_fast64()
    f3d_module = find_f3d_material_module() if fast64 else None
    factory = F3DMaterialFactory(f3d_module) if f3d_module is not None else None
    if not fast64:
        warn("Fast64 is not enabled: importing the geometry only (no F3D materials, no level root). "
             "Install Fast64 (https://github.com/Fast-64/fast64), enable it and run this script again in a new file.")
    elif factory is None:
        warn("Fast64's createF3DMat was not found: materials stay as imported")

    scene = bpy.context.scene
    if fast64:
        set_prop(scene, "gameEditorMode", "SM64")
        set_prop(scene, "fast64.sm64.blender_to_sm64_scale", float(level["blenderToSm64Scale"]))

    print("[earth64] importing level.gltf ...")
    imported = import_gltf(folder)
    by_name = {base_name(o.name): o for o in imported}

    # Fast64 levels: Level Root > Area Root > everything
    top = collection(COLLECTION_PREFIX + level["name"], scene.collection)
    root = empty("E64 Level Root", top, "SPHERE", 2.0)
    area = empty("E64 Area 1", top, "CUBE", 1.0)
    area.parent = root
    a = level["area"]
    if fast64:
        set_prop(root, "sm64_obj_type", "Level Root")
        set_prop(root, "useBackgroundColor", True)
        set_prop(root, "backgroundColor", srgb(a["skyColor"]) + (1.0,))
        set_prop(area, "sm64_obj_type", "Area Root")
        set_prop(area, "areaIndex", 1)
        set_prop(area, "music_seq", a["music"])
        set_prop(area, "terrain_type", a["terrain"])
        set_prop(area, "area_fog_color", srgb(a["fogColor"]) + (1.0,))
        set_prop(area, "area_fog_position", (a["fogNear"], a["fogFar"]))
        set_prop(area, "clipPlanes", (100, 30000))

    # visible meshes: Fast64 vertex colours + materials, no collision of their own
    mats = {}
    if factory is not None:
        total = len(level["materials"])
        print("[earth64] creating %d Fast64 materials ..." % total)
        for i, (name, info) in enumerate(level["materials"].items(), 1):
            old = bpy.data.materials.get(name)
            mats[name] = make_f3d_material(factory, name + "_f3d", info, folder)
            if old is not None and old.users == 0:
                bpy.data.materials.remove(old)
            if i % 100 == 0 and i < total:
                print("[earth64]   %d / %d materials" % (i, total))
        factory.done()
    cats = {}
    for m in level["meshes"]:
        obj = by_name.get(m["name"])
        if obj is None:
            warn("mesh %s was not imported" % m["name"])
            continue
        fast64_vertex_colours(obj.data)
        if fast64:
            set_prop(obj, "ignore_collision", True)
        col = cats.get(m["category"]) or collection(COLLECTION_PREFIX + m["category"], top)
        cats[m["category"]] = col
        move_to(obj, col)
        parent_keep(obj, area)
    if mats:
        replace_materials([by_name[m["name"]] for m in level["meshes"] if m["name"] in by_name], mats)
        for name, mat in mats.items():
            old = bpy.data.materials.get(name)
            if old is not None and old.users == 0:
                bpy.data.materials.remove(old)
            mat.name = name

    # collision meshes: Ignore Render, collision type on their material
    col_col = collection(COLLECTION_PREFIX + "collision", top)
    for c in level["collision"]:
        obj = by_name.get(c["name"])
        if obj is None:
            warn("collision mesh %s was not imported" % c["name"])
            continue
        if fast64:
            set_prop(obj, "ignore_render", True)
        mat = collision_material("e64_col_" + c["surface"].lower(), c["surface"])
        obj.data.materials.clear()
        obj.data.materials.append(mat)
        obj.display_type = "WIRE"
        move_to(obj, col_col)
        parent_keep(obj, area)

    # Mario's start, objects, water boxes
    obj_col = collection(COLLECTION_PREFIX + "objects", top)
    for mk in level["markers"]:
        obj = by_name.get(mk["name"])
        if obj is None:
            warn("marker %s was not imported" % mk["name"])
            continue
        obj.empty_display_type = "ARROWS" if mk["kind"] == "mario_start" else "SPHERE"
        obj.empty_display_size = 0.5
        setup_object(obj, mk, fast64)
        move_to(obj, obj_col)
        parent_keep(obj, area)
    for w in level["water"]:
        obj = by_name.get(w["name"])
        if obj is None:
            warn("water box %s was not imported" % w["name"])
            continue
        obj.empty_display_type = "CUBE"
        obj.empty_display_size = 1.0
        if fast64:
            set_prop(obj, "sm64_obj_type", "Water Box")
            set_prop(obj, "waterBoxType", w["waterType"])
        move_to(obj, obj_col)
        parent_keep(obj, area)

    # leftovers of the import (its own collection, empty now)
    for c in list(bpy.data.collections):
        if not c.objects and not c.children and not c.name.startswith(COLLECTION_PREFIX):
            bpy.data.collections.remove(c)

    for line in level.get("notes", []):
        print("[earth64] note: " + line)
    if bpy.app.background:
        out = os.path.join(folder, "level.blend")
        bpy.ops.wm.save_as_mainfile(filepath=out)
        print("[earth64] saved " + out)
    print("[earth64] done: %d meshes, %d materials, %d collision meshes, %d objects, %d water boxes, %d warnings"
          % (len(level["meshes"]), len(mats), len(level["collision"]), len(level["markers"]), len(level["water"]), len(warnings)))


main()
