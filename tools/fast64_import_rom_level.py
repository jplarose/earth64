# Imports one area of a level from an SM64 ROM (vanilla or a binary ROM hack) into Blender with Fast64's
# own geolayout importer, after fixing what stops that importer on ROM Manager hacks: the real ROM start
# of segment 0x0E (the area's display lists), found by tools/sm64_level_addresses.py.
#
#   In Blender (Fast64 enabled): Scripting tab > Open this file > set ROM, LEVEL and AREA below > Run Script.
#   Or:  blender --python tools/fast64_import_rom_level.py -- <rom.z64> <level key> <area> [out.blend]
#
# LEVEL is the key column of `python3 tools/sm64_level_addresses.py <rom>` (bob, wf, jrb, castle_grounds, ...).
# Imports the visible geometry (Fast64's importer does not bring collision or objects).
import importlib.util
import os
import sys

import bpy

ROM = "~/Games/N64/Star Road Retooled (Old Engine 1.1.1).z64"
LEVEL = "bob"
AREA = 1


def script_dir():
    """This file's folder. In Blender's text editor __file__ is only the text block's name."""
    try:
        if os.path.isfile(__file__):
            return os.path.dirname(os.path.abspath(__file__))
    except NameError:
        pass
    text = getattr(getattr(bpy.context, "space_data", None), "text", None)
    candidates = [text] if text is not None else []
    candidates += list(bpy.data.texts)
    for t in candidates:
        if t.filepath and os.path.basename(t.filepath) == "fast64_import_rom_level.py":
            return os.path.dirname(bpy.path.abspath(t.filepath))
    raise RuntimeError("Open fast64_import_rom_level.py from the earth64 tools/ folder (next to sm64_level_addresses.py) and run it there.")


def load_addresses_module():
    path = os.path.join(script_dir(), "sm64_level_addresses.py")
    spec = importlib.util.spec_from_file_location("sm64_level_addresses", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def fast64_module(suffix):
    for name, mod in list(sys.modules.items()):
        if name.endswith(suffix):
            return mod
    raise RuntimeError("Fast64 is not enabled (Edit > Preferences > Add-ons).")


def import_area(rom_path, level, area_num):
    rom_path = os.path.abspath(os.path.expanduser(rom_path))
    addresses = load_addresses_module()
    with open(rom_path, "rb") as f:
        data = f.read()
    rom = addresses.Rom(data)
    name, areas, note, _ = addresses.level_info(rom, level)
    if "loops" in note:
        raise RuntimeError("%s: its level script loops; Fast64's importer would hang on it." % name)
    area = next((a for a in areas if a["num"] == area_num), None)
    if area is None:
        raise RuntimeError("%s has no area %d (it has: %s)" % (name, area_num, ", ".join(str(a["num"]) for a in areas)))
    if area["geo_rom"] is None:
        raise RuntimeError("%s area %d: its geolayout's segment is not loaded by the level script" % (name, area_num))
    if not area["base_0e_full"]:
        print("[import] warning: %s area %d: segment 0x0E only partly resolved; some pieces may come in wrong" % (name, area_num))

    geo_parser = fast64_module("fast64_internal.sm64.sm64_geolayout_parser")
    original = geo_parser.parse_level_binary
    base = area["base_0e"]

    def parse_with_fixed_0e(romfile, key):
        parsed = original(romfile, key)
        if base is not None:
            parsed.segmentData[0x0E] = (base, base + 0x1000000)
        return parsed

    scene = bpy.context.scene
    scene.gameEditorMode = "SM64"
    scene.fast64.sm64.import_rom = rom_path
    scene.levelGeoImport = level
    scene.geoImportAddr = "%08X" % area["geo_rom"]
    scene.geoIsSegPtr = False
    if bpy.context.object is not None and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    # a display list that cannot be read (a partly resolved 0x0E, a pointer into code) is skipped, not fatal
    original_dl = geo_parser.parseF3DBinary
    skipped = []

    def parse_dl_or_skip(romfile, startAddress, *args, **kwargs):
        try:
            return original_dl(romfile, startAddress, *args, **kwargs)
        except Exception as e:
            skipped.append((startAddress, e))
            return None

    before = set(bpy.data.objects)
    geo_parser.parse_level_binary = parse_with_fixed_0e
    geo_parser.parseF3DBinary = parse_dl_or_skip
    try:
        result = bpy.ops.object.sm64_import_geolayout()
    finally:
        geo_parser.parse_level_binary = original
        geo_parser.parseF3DBinary = original_dl
    for at, e in skipped:
        print("[import] skipped the display list at 0x%08X (%s)" % (at, e))
    new = [o for o in bpy.data.objects if o not in before and o.library is None]
    for o in new:
        o.name = "%s area %d %s" % (level, area_num, o.name)
    faces = sum(len(o.data.polygons) for o in new if o.type == "MESH")
    print("[import] %s area %d: %s, %d objects, %d faces, %d display lists skipped (geo 0x%08X, 0E base %s)" % (
        name, area_num, result, len(new), faces, len(skipped), area["geo_rom"], "0x%08X" % base if base is not None else "?"))
    return new


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if argv:
        rom, level, area = argv[0], argv[1], int(argv[2])
        import_area(rom, level, area)
        if len(argv) > 3:
            bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(argv[3]))
            print("[import] saved " + argv[3])
    else:
        import_area(ROM, LEVEL, AREA)


main()
