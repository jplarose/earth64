#!/usr/bin/env python3
# Lists every level's areas in an extended (binary-hacked) SM64 ROM, with what Fast64's
# "SM64 Geolayout Importer" needs: each area's geolayout start address.
#
#   python3 tools/sm64_level_addresses.py <rom.z64> [out.txt]     (out defaults to <rom>.levels.txt)
#
# Walks the level scripts the way Fast64's own parser does (sm64_level_parser.py: same starting
# segments, same pointer table), so the addresses match what its importer computes. Unlike Fast64's,
# this walk stops on loops: hacks often end a level script by jumping back into itself, which makes
# Fast64's parser (and so its importer) spin forever. Levels where that happens are flagged.
#
# ROM Manager hacks: their level script loads segment 0x0E (the area's display lists and collision)
# with a flagged command ("17 0C 01 0E") whose ROM range is not where that data is. Fast64 trusts it
# and imports garbage ("Segment 2 not found ..."). The real start is found here by looking for the
# place where the area's collision pointer lands on a valid collision header, and printed as "0E base";
# tools/fast64_import_rom_level.py feeds it to Fast64's importer.
import os
import sys

# From Fast64 (sm64_constants.py): the vanilla USA ROM's level-script entry points and common segments
MAIN_LEVEL_SCRIPT_SEGMENT = {0x15: (0x2ABCA0, 0x2AC6B0)}
LOAD_SEGMENT_ADDRESSES = {0x03: 0x2ABCAC, 0x04: 0x2ABCA0, 0x13: 0x2ABCD0, 0x16: 0x2ABCC4, 0x17: 0x2ABCB8}
LEVELS = [  # (Fast64's level key, name, pointer to the level's load command)
    ("bob", "Bob-omb Battlefield", 0x2AC0F8), ("wf", "Whomp's Fortress", 0x2AC224),
    ("jrb", "Jolly Roger Bay", 0x2AC134), ("ccm", "Cool Cool Mountain", 0x2AC0A8),
    ("bbh", "Big Boo's Haunt", 0x2AC094), ("hmc", "Hazy Maze Cave", 0x2AC0D0),
    ("lll", "Lethal Lava Land", 0x2AC1FC), ("ssl", "Shifting Sand Land", 0x2AC0E4),
    ("ddd", "Dire Dire Docks", 0x2AC210), ("sl", "Snowman's Land", 0x2AC10C),
    ("wdw", "Wet Dry World", 0x2AC120), ("ttm", "Tall Tall Mountain", 0x2AC2EC),
    ("thi", "Tiny Huge Island", 0x2AC148), ("ttc", "Tick Tock Clock", 0x2AC15C),
    ("rr", "Rainbow Ride", 0x2AC170), ("castle_grounds", "Castle Grounds", 0x2AC184),
    ("castle_inside", "Castle Inside", 0x2AC0BC), ("castle_courtyard", "Castle Courtyard", 0x2AC24C),
    ("totwc", "Tower Of The Wing Cap", 0x2AC288), ("cotmc", "Cavern Of The Metal Cap", 0x2AC274),
    ("vcutm", "Vanish Cap Under The Moat", 0x2AC1AC), ("pss", "Peach's Secret Slide", 0x2AC260),
    ("sa", "Secret Aquarium", 0x2AC1D4), ("wmotr", "Wing Mario Over The Rainbow", 0x2AC2B0),
    ("bitdw", "Bowser In The Dark World", 0x2AC198), ("bowser_1", "Bowser Battle 1", 0x2AC29C),
    ("bitfs", "Bowser In The Fire Sea", 0x2AC1C0), ("bowser_2", "Bowser Battle 2", 0x2AC2C4),
    ("bits", "Bowser In The Sky", 0x2AC1E8), ("bowser_3", "Bowser Battle 3", 0x2AC2D8),
    ("ending", "Cake screen", 0x2AC238),
]
# level script commands (Fast64's sm64_level_constants.py)
L_END, L_JUMP, L_PUSH, L_POP = 0x02, 0x05, 0x06, 0x07
L_LOAD_ROM_SEG, L_LOAD_MIO0_SEG, L_LOAD_MIO0_TEX = 0x17, 0x18, 0x1A
L_AREA_START, L_AREA_END, L_PLACE_OBJECT, L_WARP_CONNECT, L_WARP_PAINTING = 0x1F, 0x20, 0x24, 0x26, 0x27
L_LOAD_COLLISION, L_PLACE_MACRO_OBJECT = 0x2E, 0x39
MAX_STEPS = 20000
SEG_SEARCH = 0x800000  # how far before the declared segment 0x0E start to look for the real one


class Rom:
    def __init__(self, data):
        self.data = data

    def u32(self, at):
        return int.from_bytes(self.data[at:at + 4], "big")

    def cmd(self, at):
        if at < 0 or at + 2 > len(self.data):
            return None
        n = self.data[at + 1]
        return self.data[at:at + n] if n >= 2 else None


def seg_addr(value, segs):
    s = value >> 24
    if s not in segs:
        raise KeyError("segment %02X not loaded" % s)
    return segs[s][0] + (value & 0xFFFFFF)


def common_segments(rom):
    segs = dict(MAIN_LEVEL_SCRIPT_SEGMENT)
    for _, ptr in LOAD_SEGMENT_ADDRESSES.items():
        c = rom.data[ptr:ptr + 12]
        segs[c[3]] = (int.from_bytes(c[4:8], "big"), int.from_bytes(c[8:12], "big"))
    return segs


def valid_collision(data, at):
    """A collision header at `at`: 0x0040, a vertex count, vertices, then a surface type and its triangles."""
    if at < 0 or data[at:at + 2] != b"\x00\x40":
        return False
    n = int.from_bytes(data[at + 2:at + 4], "big")
    if not 3 <= n <= 30000:
        return False
    p = at + 4 + n * 6
    surface, count = int.from_bytes(data[p:p + 2], "big"), int.from_bytes(data[p + 2:p + 4], "big")
    if surface >= 0x100 or not 1 <= count <= 30000:
        return False
    return all(int.from_bytes(data[p + 4 + 2 * k:p + 6 + 2 * k], "big") < n for k in range(3))


# geolayout command lengths (SM64), and where a display-list pointer sits when the command has one
GEO_LEN = {0x00: 8, 0x01: 4, 0x02: 8, 0x03: 4, 0x04: 4, 0x05: 4, 0x08: 12, 0x09: 4, 0x0A: 8, 0x0B: 4, 0x0C: 4,
           0x0D: 8, 0x0E: 8, 0x0F: 20, 0x10: 16, 0x11: 8, 0x12: 8, 0x13: 12, 0x14: 8, 0x15: 8, 0x16: 8, 0x17: 4,
           0x18: 8, 0x19: 8, 0x1A: 8, 0x1C: 12, 0x1D: 8, 0x1E: 8, 0x1F: 16, 0x20: 4}
F3D_OPS = set(range(0xE4, 0x100)) | {0x01, 0x03, 0x04, 0x06, 0xB6, 0xB7, 0xB8, 0xB9, 0xBA, 0xBB, 0xBC, 0xBD, 0xBE, 0xBF, 0xC0}


def geo_display_lists(rom, at, segs):
    """Segmented display-list pointers in a geolayout (follows 0x02 branches/jumps it can resolve)."""
    out, stack, seen = [], [], set()
    for _ in range(4000):
        if at in seen or at + 4 > len(rom.data):
            break
        seen.add(at)
        op, b1 = rom.data[at], rom.data[at + 1]
        n = GEO_LEN.get(op)
        if n is None:
            break
        if op == 0x0A and b1:
            n = 12
        if op in (0x11, 0x12, 0x14, 0x1D) and b1 & 0x80:
            n += 4
            out.append(rom.u32(at + n - 4))
        if op == 0x13 and b1 & 0x80:
            n += 4
            out.append(rom.u32(at + 12))
        if op == 0x15:
            out.append(rom.u32(at + 4))
        if op == 0x01:  # end
            break
        if op == 0x02:  # branch (1 = and return)
            try:
                target = seg_addr(rom.u32(at + 4), segs)
            except KeyError:
                target = None
            if target is not None:
                if b1 == 1:
                    stack.append(at + 8)
                at = target
                continue
        if op == 0x03:  # return
            if not stack:
                break
            at = stack.pop()
            continue
        at += n
    return out


def valid_dl(data, at, segs, depth=0):
    """An F3D display list at `at`: known opcodes, vertex loads from loaded segments, ends with ENDDL."""
    for _ in range(4000):
        if at < 0 or at + 8 > len(data):
            return False
        op = data[at]
        if op not in F3D_OPS:
            return False
        if op == 0x04:
            seg = data[at + 4]
            if seg not in segs or data[at + 1] >> 4 >= 16:
                return False
        if op == 0xB8:
            return True
        if op == 0x06 and data[at + 1] == 1:  # branch, no return
            return True
        at += 8
    return False


def segment_0e_base(rom, segs, area):
    """The ROM address segment 0x0E really starts at for one area: the declared start when the area's
    collision and display lists resolve there, else the start (within SEG_SEARCH before it) where they
    do. (ROM Manager gives every area its own block of 0x0E data.)"""
    if 0x0E not in segs:
        return None, False
    cols = [area["col"] & 0xFFFFFF] if area.get("col") is not None and area["col"] >> 24 == 0x0E else []
    dls = []
    if area["geo_rom"] is not None:
        dls = [v & 0xFFFFFF for v in geo_display_lists(rom, area["geo_rom"], segs) if v >> 24 == 0x0E]
    if not cols and not dls:
        return segs[0x0E][0], True

    def score(base):
        """-1 when the collision does not fit, else how many display lists do."""
        if base < 0 or base % 2 or not all(valid_collision(rom.data, base + o) for o in cols):
            return -1
        trial = dict(segs)
        trial[0x0E] = (base, base + 0x1000000)
        return sum(valid_dl(rom.data, base + o, trial) for o in dls)

    declared = segs[0x0E][0]
    if score(declared) == len(dls):
        return declared, True
    best, best_score = None, 0
    if cols:  # candidates: every collision header the area's collision offset could land on
        first, at = cols[0], declared + cols[0]
        lo = max(0, at - SEG_SEARCH)
        while True:
            at = rom.data.rfind(b"\x00\x40", lo, at + 1)
            if at < 0:
                break
            sc = score(at - first)
            if sc == len(dls):
                return at - first, True
            if sc > best_score:
                best, best_score = at - first, sc
            at -= 1
    # (no start fits everything -- ROM Manager leaves old copies of edited data behind: the best one)
    return best, False


def parse_level(rom, pointer):
    """-> (areas, note, segs). Each area: dict(num, geo_seg, geo_rom, objects, macros, warps, col)."""
    segs = common_segments(rom)
    c = rom.data[pointer:pointer + 16]
    segs[c[3]] = (int.from_bytes(c[4:8], "big"), int.from_bytes(c[8:12], "big"))
    at = seg_addr(int.from_bytes(c[12:16], "big"), segs)
    stack, areas, area, seen_jumps, note = [at], [], None, set(), ""
    for _ in range(MAX_STEPS):
        cmd = rom.cmd(at)
        if cmd is None:
            note = "bad command at %s" % hex(at)
            break
        op = cmd[0]
        if op == L_END:
            break
        if op in (L_JUMP, L_PUSH):
            target = seg_addr(int.from_bytes(cmd[4:8], "big"), segs)
            if op == L_JUMP:
                if (at, target) in seen_jumps:
                    note = "script loops (Fast64's importer hangs on this level)"
                    break
                seen_jumps.add((at, target))
            else:
                stack.append(at)
            at = target
            continue
        if op == L_POP:
            if len(stack) <= 1:
                break
            at = stack.pop()
            at += rom.data[at + 1]
            continue
        if op in (L_LOAD_ROM_SEG, L_LOAD_MIO0_SEG, L_LOAD_MIO0_TEX):
            segs[cmd[3]] = (int.from_bytes(cmd[4:8], "big"), int.from_bytes(cmd[8:12], "big"))
        elif op == L_AREA_START:
            geo = int.from_bytes(cmd[4:8], "big")
            try:
                geo_rom = seg_addr(geo, segs)
            except KeyError:
                geo_rom = None
            area = {"num": cmd[2], "geo_seg": geo, "geo_rom": geo_rom, "objects": 0, "macros": 0, "warps": 0, "col": None}
        elif op == L_AREA_END and area is not None:
            areas.append(area)
            area = None
        elif area is not None:
            if op == L_PLACE_OBJECT:
                area["objects"] += 1
            elif op == L_PLACE_MACRO_OBJECT:
                area["macros"] += 1
            elif op in (L_WARP_CONNECT, L_WARP_PAINTING):
                area["warps"] += 1
            elif op == L_LOAD_COLLISION:
                area["col"] = int.from_bytes(cmd[4:8], "big")
        at += cmd[1]
    else:
        note = "stopped after %d commands" % MAX_STEPS
    return areas, note, segs


def level_info(rom, key):
    """-> (name, areas, note, segs) for a Fast64 level key; each area gets "base_0e"."""
    for k, name, pointer in LEVELS:
        if k == key:
            areas, note, segs = parse_level(rom, pointer)
            for a in areas:
                a["base_0e"], a["base_0e_full"] = segment_0e_base(rom, segs, a)
            return name, areas, note, segs
    raise KeyError("unknown level key %r (one of: %s)" % (key, ", ".join(k for k, _, _ in LEVELS)))


def main():
    if len(sys.argv) < 2:
        sys.exit("usage: python3 tools/sm64_level_addresses.py <rom.z64> [out.txt]")
    rom_path = os.path.abspath(sys.argv[1])
    out_path = sys.argv[2] if len(sys.argv) > 2 else os.path.splitext(rom_path)[0] + ".levels.txt"
    with open(rom_path, "rb") as f:
        data = f.read()
    if data[:4] != b"\x80\x37\x12\x40":
        sys.exit("not a .z64 (big-endian) ROM: %s" % rom_path)
    rom = Rom(data)
    lines = [
        "Areas in %s" % os.path.basename(rom_path),
        "",
        "To look at an area in Blender: tools/fast64_import_rom_level.py (Scripting tab; set LEVEL and AREA).",
        "By hand in Fast64's SM64 Geolayout Importer: Level = the level, Start Address = 'geo rom',",
        "'Is Segmented Address' unticked. That only works where '0E base' says 'as declared'.",
        "Levels marked 'loops' hang Fast64's importer.",
        "",
        "%-18s %-26s %-4s  %-10s  %-10s  %-12s  %7s  %6s  %5s  %s" % ("key", "level", "area", "geo rom", "geo seg", "0E base", "objects", "macros", "warps", "note"),
    ]
    for key, name, pointer in LEVELS:
        try:
            areas, note, segs = parse_level(rom, pointer)
        except (KeyError, IndexError) as e:
            lines.append("%-18s %-26s %s" % (key, name, "could not parse: %s" % e))
            continue
        if not areas:
            lines.append("%-18s %-26s %-4s  %-10s  %-10s  %-12s  %7s  %6s  %5s  %s" % (key, name, "-", "", "", "", "", "", "", note or "no areas"))
        for a in areas:
            base, full = segment_0e_base(rom, segs, a)
            if base is None:
                base_s = "?"
            elif 0x0E in segs and base == segs[0x0E][0]:
                base_s = "as declared"
            else:
                base_s = "0x%08X" % base
            row_note = note
            if base is not None and not full:
                row_note = (note + "; " if note else "") + "0E base partial: some display lists may import wrong"
            geo_rom = "0x%08X" % a["geo_rom"] if a["geo_rom"] is not None else "?"
            lines.append("%-18s %-26s %-4d  %-10s  0x%08X  %-12s  %7d  %6d  %5d  %s" % (
                key, name, a["num"], geo_rom, a["geo_seg"], base_s, a["objects"], a["macros"], a["warps"], row_note))
    text = "\n".join(lines) + "\n"
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(text)
    print(text, end="")
    print("wrote " + out_path)


if __name__ == "__main__":
    main()
