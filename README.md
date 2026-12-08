# Earth 64

**Any place on Earth as a Super Mario 64 level.** Draw a rectangle on a satellite map and Earth 64
builds that area (its buildings, streets, trees, water and terrain, textured with the satellite
photo) into a Super Mario 64 ROM that plays in any N64 emulator. Mario moves exactly like in the
original game (the movement code is untouched), and there are cars to drive.

Everything runs in your browser. Nothing is installed and nothing is uploaded.

[![Watch the trailer on YouTube](docs/img/trailer.jpg)](https://youtu.be/_BILyU660Hs)

▶ **[Watch the trailer on YouTube](https://youtu.be/_BILyU660Hs)** · **[Try it in your browser](https://supermochi64.github.io/earth64/)**

| | |
|---|---|
| ![Manhattan: the Empire State Building](docs/img/manhattan.jpg) | ![Mario at the Taj Mahal](docs/img/taj_mahal.jpg) |
| ![The Statue of Liberty](docs/img/liberty.jpg) | ![Barcelona: the Sagrada Família](docs/img/barcelona.jpg) |

## Use it in 3 steps

1. **Start it**: open the online version at <https://supermochi64.github.io/earth64/>, or run it on your
   computer:
   - Linux / macOS: double-click or run `./start.sh`
   - Windows: double-click `start.bat`

   The script serves the page on <http://localhost:8064> and opens your browser. It needs Python 3
   or Node.js, which most computers already have.
2. **Mark an area**: search for a place, click **Draw area** and drag a rectangle on the map. Drag
   the handles to move or resize it. 150–600 m works best; up to about 300 m everything is at real
   scale (Mario is 1.6 m tall), bigger areas are scaled down to fit.
3. **Generate**: drop your *Super Mario 64 (USA)* ROM file onto the page (only the first time, it
   is remembered in your browser), press **Generate ROM**, then **Download .z64**. Open it in
   Project64, simple64, RMG, ares, mupen64plus or RetroArch. Walk up to a car and press B to drive.

Use **3D preview** to look at the area before you generate it.

## Edit the level in Blender (Fast64)

Want to change the level instead of just playing it? Press **Export editable level for Blender +
Fast64** (no ROM needed) and you get a `.zip` of editable assets for the usual SM64 level-making
workflow, [Fast64](https://github.com/Fast-64/fast64) in Blender, building into
[HackerSM64](https://github.com/HackerN64/HackerSM64) or the SM64 decomp:

- `level.gltf` / `level.bin`: the meshes (one per map chunk), separate collision meshes, and empties
  for Mario's start, coins, stars, 1-ups and water boxes;
- `textures/*.png`: every texture, decoded from its N64 format;
- `level.json` + `fast64_setup.py`: run the script in Blender (Scripting tab, or
  `blender --background --python fast64_setup.py`) and it builds a ready Fast64 level: Level Root and
  Area Root, F3D materials with the right formats and draw layers, vertex colours, collision
  (*Ignore Render*), objects with the decomp's models and behaviours.

Edit it like any Fast64 level, then use Fast64's *Export Level*. The README in the zip covers
the limits (the level is bigger than a vanilla course: HackerSM64 `WORLD_SCALE 2`, bigger surface pools)
and what stays out (Earth 64's streaming far LODs, sky panorama, radar and drivable cars).

```sh
node tools/generate.mjs --scene out/scenes/stephansplatz --export out/export/stephansplatz.zip \
     [--export-max-tris 90000] [--export-max-surfaces 45000] [--export-tiles 500]
```

## Bring your own ROM

Earth 64 does not contain any part of Nintendo's game, and it can't ship it. You supply your own
copy of *Super Mario 64 (USA)* (`.z64`, `.v64` or `.n64`; SHA-1
`9bef1128717f958171a4afac3ed78ee2bb4e86ce`). It never leaves your computer: the page checks it, keeps a
copy in the browser's own storage so you're asked only once, and adds the level to it locally.

Besides the finished `.z64`, the page also gives you a `.bps` patch of the hack (the format
romhacking.com and RHDC use), which anyone with the same USA ROM can apply.

## How it works

```
map rectangle ─► web/js/geo   satellite image + terrain heights + OpenStreetMap  ─► SCENE
SCENE         ─► web/js/n64   textures, display lists, collision, objects        ─► level data
your ROM      ─► + web/base/earth64-base.bps + level data                          ─► .z64 / .bps
```

- **Imagery:** Google satellite tiles (Esri World Imagery as fallback), stitched at zoom 17–20,
  reprojected to a north-up metric image of exactly the rectangle, lightly colour-corrected.
- **Terrain:** AWS Terrain Tiles; despeckled, building bumps removed, smoothed; flattened under every
  building, across roads and under water.
- **OpenStreetMap** (OpenFreeMap vector tiles, Overpass API for details): buildings with heights, levels,
  roof shapes and building parts; roads; water; trees and woods. Where OSM has few buildings, Overture
  Maps' machine-learned footprints fill in; ESA WorldCover says what the ground is (forest, grass, rock ...). Outlines are repaired, de-duplicated, simplified and clipped.
  Building colours come from the satellite photo unless OSM has them.
- **Famous landmarks** (`web/assets/landmarks`): 140 hand-made models of world-famous buildings (Eiffel Tower, Taj Mahal,
  Empire State Building, Sagrada Família, Sydney Opera House, Hagia Sophia, Gateway of India ...), built offline by
  `tools/landmarks/`, replace the generic OSM building at their exact place; only those inside the rectangle are
  downloaded.
- **Base game** (`base/`): the Super Mario 64 decompilation with a map-level loader, bigger level
  bounds and the drivable car, distributed only as a BPS patch.

See `docs/ARCHITECTURE.md` for the data formats.

## Command line

```sh
# area -> scene files (scene.json, ground.png, heights.bin); downloads are cached in out/cache
node tools/fetch_scene.mjs --bbox 48.2073,16.3700,48.2096,16.3743 --name Stephansplatz --out out/scenes/stephansplatz

# scene -> ROM
node tools/generate.mjs --scene out/scenes/stephansplatz --rom "Super Mario 64 (USA).z64" --out out/roms/stephansplatz.z64
```

## Hosting

`web/` is a static site with relative paths only; publish it as-is (e.g. GitHub Pages from the `web`
folder). Opening `web/index.html` straight from disk does not work, because browsers block JavaScript
modules on `file://`, so use the start scripts.

## Tests

```sh
node --test tests/geo/                      # geodata: projections, polygons, OSM parsing, scene invariants
node tests/geo/browser_check.mjs [--real]   # the page in headless Chrome (needs Playwright + Chrome)
node tests/n64/run_tests.mjs --rom <USA ROM> # level compiler: blob layout, collision, RAM budget
node --test tests/n64/export.test.mjs        # editable export: ZIP, PNG, glTF units / UVs / colours, archive
FAST64=<fast64 checkout> tests/n64/export_blender.sh  # export -> Blender + Fast64 -> C, every vertex compared
```

The emulator tests (`tests/base`, `tests/n64/emu`, `tests/world`) play the generated ROMs in mupen64plus
(driven in-process by `tests/harness/harness.py`) and ares. They need a mupen64plus 2.6 bundle (`M64_BUNDLE`),
the MIPS toolchain for symbols (`MIPS_NM`, `E64_MIPS`), Python with Pillow, and your ROM in `E64_ROM`; see
`docs/WORLD_QA.md` and `base/README.md`.

## Known limits

- Where OpenStreetMap has no buildings, the area is just the textured ground (and trees).
- Satellite photos are not true orthophotos: tall buildings lean, so their roofs in the photo can be
  offset from their footprints.
- Sea coastlines are not turned into water yet; lakes, rivers and harbour basins are.

## Credits and license

Earth 64's own code is released under the **MIT license**.

Map data © OpenStreetMap contributors (ODbL), served as vector tiles by OpenFreeMap (OpenMapTiles schema).
Building footprints: Overture Maps Foundation (ODbL). Land cover: ESA WorldCover 2021 (CC BY 4.0) via Overture
Maps. Imagery © Google and © Esri, Maxar, Earthstar Geographics. Terrain: AWS Terrain Tiles (Mapzen; SRTM, USGS 3DEP, GMTED, EU-DEM and others). Place
search: Nominatim. Downloaded map data is only used to build your level and is not redistributed.

Bundled libraries (`web/vendor/`): Leaflet (BSD-2-Clause), three.js (MIT), jpeg-js (BSD-3-Clause /
Apache-2.0), harfbuzzjs (MIT / HarfBuzz Old MIT), licenses next to each. Sign text uses Noto fonts (SIL Open
Font License 1.1, `web/assets/fonts/OFL.txt`). The drivable car comes from the Shoggoth World hack by the same
author.

Super Mario 64 is a trademark of Nintendo. Earth 64 is an unofficial fan project, not affiliated with
or endorsed by Nintendo, and contains no Nintendo content.
