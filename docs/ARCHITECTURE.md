# Earth 64: architecture and data formats

Earth 64 turns a rectangle drawn on a satellite map into a playable Super Mario 64 ROM: the
area becomes the level, Mario moves exactly like in SM64 (unchanged decomp movement code), and
there are cars to drive (ported from the Shoggoth World hack).

The tool runs in the browser only (static page, no backend). The user supplies their own
Super Mario 64 (USA) ROM once. The project ships **no Nintendo content**: the base game is a `.bps`
patch against the USA ROM, the way romhacking.com / RHDC distribute hacks.

```
 web/index.html ── map (Leaflet + Google satellite tiles) ── rectangle
        │
        ▼ web/js/geo/      (part B)  area -> SCENE   (imagery, elevation, OSM buildings/roads/water/trees)
        ▼ web/js/n64/      (part C)  SCENE -> LEVEL BLOB (textures, F3DEX2 DLs, collision, objects)
        ▼ web/js/n64/rom.js (part C) user ROM + web/base/earth64-base.bps + blob -> .z64 (CRC fixed)
 base/                     (part A)  the decomp changes that make earth64-base.bps
```

All JS is plain ES modules with no build step. Every module in `web/js/geo` and `web/js/n64`
must run unchanged in Node 22+ too (tests and `tools/generate.mjs` use it): no DOM in them. Image
decoding and fetching go through small injected helpers (`web/js/platform.js`), with a browser
version (canvas, fetch) and a Node version (vendored pure-JS JPEG/PNG decoders, fetch + a disk cache).

## Coordinates and scale

- Local metric frame: origin = rectangle centre, **x = east (m), z = south (m), y = up (m)**.
- Game units: `unit = metres / scene.metersPerUnit`. Real scale is Mario ≈ 1.6 m ≈ 160 units, so
  `metersPerUnit = 0.01` is 1:1. The level fits in **±15000 units** (base uses extended bounds ±16384),
  so the generator chooses `metersPerUnit = max(0.01, maxSideMeters / 30000)` unless the user picks one.
  Building heights use the same scale (nothing is stretched).

## SCENE (B -> C), `web/js/geo/scene.js`

```js
{
  version: 1,
  name: "Stephansplatz",
  bbox: { south, west, north, east },       // degrees
  sizeMeters: { w, h },                      // x extent, z extent
  metersPerUnit,
  ground: {
    gw, gh,                                  // grid cells in x / z
    heights: Float32Array((gw+1)*(gh+1)),    // metres, row-major from north-west (z rows, x cols)
    image: { width, height, data: Uint8ClampedArray RGBA }, // orthophoto covering the whole bbox, north up
  },
  buildings: [{ outline: [[x,z],...] /* CCW seen from above, metres, closed implicitly */,
                holes: [[[x,z],...]], base: m /* ground height */, height: m, roofShape: "flat"|"gabled"|..., 
                wallColor: [r,g,b], roofColor: [r,g,b], id }],
  roads:     [{ points: [[x,z],...], width: m, kind: "primary"|"residential"|"footway"|..., id }],
  water:     [{ outline: [[x,z],...], level: m }],
  trees:     [{ x, z, height: m, radius: m }],
  spawn:     { x, z, yaw },                  // a free spot (not inside a building), near the centre
  carSpots:  [{ x, z, yaw }],                // on drivable roads, up to 6
}
```

## Landmarks (precomputed models), `web/js/n64/lmasset.js`, `lmplace.js`

Famous buildings are modelled offline (`tools/landmarks/`, procedural code per landmark on shared helpers) into
`web/assets/landmarks/<id>.e64lm` (LODs near / mid / far / impostor with albedo + normals + baked AO, CI textures,
collision, footprint, anchor lat/lon + bearing + OSM ids) listed in `index.json`. At generation the page fetches only
the assets inside the rectangle, fits each footprint onto the OSM buildings it replaces, removes those, flattens the
ground and emits the model with the level's light into LOD chunks. docs/knowledge/engineering/landmarks.md.

## LEVEL BLOB (C -> A), `web/js/n64/blob.js`

The blob sits in the ROM at **`BLOB_ROM` (read from `web/base/base.json`, 0x01000000 by default)** and the
base copies all of it into RAM at level load, as segment **0x0E**. Every pointer inside the blob is a
segmented address `0x0E000000 + offset`. Big-endian, all offsets 8-byte aligned.

**Version 2 (streaming, FORMAT_NOTES A7-A10):** only the blob's RAM part (`totalSize`: header, tables,
collision, objects, shared textures, sky) is copied into RAM. The chunks' display lists, vertices and own
textures follow it in the ROM as pages (`imageSize` in all), which the base streams into a page cache and
addresses as segment 0x0D; chunk entries are 24 bytes (+ page, altPage). The layout below is version 1's
with those additions.

```
Header (0x80 bytes)
0x00 char[4]  magic "E64L"
0x04 u32      version = 1
0x08 u32      totalSize (bytes, whole blob incl. header)
0x0C u32      chunkTable   seg addr of E64Chunk[chunkCount]
0x10 u32      chunkCount
0x14 u32      collision    seg addr of standard SM64 collision data (COL_INIT ... COL_END, no special objects)
0x18 u32      surfaceCount number of collision triangles (base sizes its surface pool from this)
0x1C u32      objects      seg addr of E64Object[objectCount]
0x20 u32      objectCount
0x24 s16[3]   spawn x,y,z (units)     0x2A s16 spawn yaw (SM64 angle units, 0x10000 = 360°)
0x2C u8[4]    sky colour RGBA (clear colour / horizon)      0x30 u8[4] fog colour RGBA
0x34 s16      fog near (0..1000 like gSPFogPosition)        0x36 s16 fog far
0x38 s16      level half-extent (units)                     0x3A s16 death plane y (units)
0x3C u8       music (SEQ_* id, 0 = default)                 0x3D u8 terrain sound type (TERRAIN_GRASS etc.)
0x3E u16      flags (bit0: has water)
0x40 u32      waterBoxes   seg addr of s16[6] boxes (x0,z0,x1,z1,y,type) or 0     0x44 u32 waterBoxCount
0x48 u32      reserved[6]
0x60 char[32] level name (ASCII, NUL padded, shown under the boot logo and on the pause screen)
(version 3, header 0x100: 0x80 u32 pvs, 0x8C u32 map -- the radar's / pause map's tiles, FORMAT_NOTES M1)

E64Chunk (16 bytes)          drawn by the base's GEO_ASM renderer with frustum + distance culling
  s16 minX, minZ, maxX, maxZ   (xz bounds; y is unbounded)
  s16 minY, maxY
  u8  layer                    (LAYER_OPAQUE 1, LAYER_ALPHA 4, LAYER_TRANSPARENT 5)
  u8  lodFar                   (0 = always; else drawn only within lodFar*256 units of the camera)
  u16 pad
  u32 displayList              seg addr of an F3DEX2 display list ending in gsSPEndDisplayList

E64Object (12 bytes)
  u16 type   (1 car, 2 yellow coin, 3 red coin, 4 power star, 5 blue coin, 6 1-up)
  s16 x, y, z, yaw
  u16 param  (car: colour/model variant; star: star index)
```

Display lists: F3DEX2 (base is built with GRUCODE=f3dex2), 32-vertex buffer, vertices `Vtx` 16 bytes.
Each display list sets up its own combiner / texture / geometry mode (`G_LIGHTING` off, vertex colours
for shading) and must not rely on state left by another chunk. Textures live in the blob.

Collision rules (cost hours before, see m64 memory): floors are triangles with normal.y > 0.01,
walls in between, ceilings < -0.01; SM64 can't step up >~30 units; walls push to their front side, so
building walls face outward and are closed; terrain collision equals the visible ground (same
triangles) so Mario never floats or sinks; triangles bigger than the 0x400-unit... cells are fine but
keep long thin triangles out (split long walls into ≤ 1000-unit pieces).

## Editable export (Blender + Fast64), `web/js/n64/export/`

A second output beside the ROM, needing no ROM: the level as assets for Fast64 (SM64 decomp / HackerSM64).
`exportEditable(scene, opts)` runs the same `buildBlob` (so landmarks, signs, props and the detail fitting are
the same) with export limits (`EXPORT_DEFAULTS`: visible triangles, collision triangles, ground tiles; no
streaming RAM rules), the near ground only (`groundHi: 'off'`), no far ground / map / PVS. Then
`gltf.js` writes only the nearest LOD of every chunk (chunks with `lodNear > 0` are skipped):

- glTF positions = SM64 units x 0.01 (Y-up); Fast64's `blender_to_sm64_scale` 100 gives the units back.
- UVs: `u = (s + 0.5) / width` with `s` on the 1/32-texel grid (Fast64 writes `u * width - 0.5`).
- COLOR_0 is linear (sRGB-decoded bytes); Fast64 gamma-encodes it back. The setup script moves it into
  Fast64's `Col` / `Alpha` corner layers.
- collision: one mesh per `kind`, plus the death plane; markers and water boxes are glTF nodes.

`level.json` carries the per-material N64 settings (combiner, layer, format, clamp / mirror, prim / env), the
objects' decomp models / behaviours and the area settings; `fast64_setup.py` (run inside Blender) builds the
Fast64 level from it. `tests/n64/export_blender.sh` proves the round trip: Fast64's own C export of the result
has every vertex (position, colour, alpha, s / t) of the model bit for bit.

## Base ROM (part A), `base/`

- Upstream n64decomp/sm64 at `9921382a68bb0c865e5e45eb594d9c64db59b1af`, VERSION=us, GRUCODE=f3dex2,
  COMPILER=gcc, EXT_RAM (8 MB; all common emulators default to the Expansion Pak).
- Mario's movement / camera / object code is **unchanged** (it must play 100 % like SM64).
- Changes: boot -> the EARTH 64 logo -> straight into the map level with save file A (LEVEL_BOB slot, no Mario head,
  no file select, no castle, no
  act select); death / exit warps back into the map level; extended bounds ±16384 (collision cells,
  find_floor checks, object culling); surface pool sized from the header; GEO_ASM chunk renderer; blob
  DMA from BLOB_ROM; E64Object spawner; the drivable car (Shoggoth `newyork_car.c` + `car_core.inc.c`,
  model from `tools/shoggoth/courses/car/`) as resident code: walk up + press B to get in/out.
- Output: `web/base/earth64-base.bps` (patch from the USA ROM, sha1 9bef1128717f958171a4afac3ed78ee2bb4e86ce)
  and `web/base/base.json` `{ version, baseRomSize, BLOB_ROM, maxBlobSize, maxSurfaces, crcCic: 6102 }`.
- `base/build.sh` reproduces it from the pristine decomp + `base/patches/` + `base/src/`.
