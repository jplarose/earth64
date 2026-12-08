// Editable export: SCENE -> a ZIP for Blender + Fast64 (the SM64 decomp / HackerSM64 level workflow).
//
//   <name>/level.gltf, level.bin   the level's meshes (one per chunk), collision meshes, markers (glTF 2.0)
//   <name>/textures/*.png          every texture, decoded from its N64 format to RGBA
//   <name>/level.json              what Fast64 needs and glTF can't say: materials, objects, area settings
//   <name>/fast64_setup.py         run in Blender: builds the Fast64 level (export/fast64_setup.py)
//   <name>/README.md               how to edit it and build it into HackerSM64
//
// No Nintendo content and no ROM are needed or written: the coins, stars and Mario are references to the
// decomp's own models and behaviours.
// Plain ES module, no DOM: runs in the browser (app.js) and in Node (tools/generate.mjs --export).
import { buildBlob, prepareSigns, preparePropKit, prepareLandmarks, loadLibrary } from '../index.js';
import { OBJ } from '../level.js';
import { buildGltf, safeName } from './gltf.js';
import { encodePng, makeZip } from './archive.js';
import { readmeText } from './readme.js';

export const EXPORT_FORMAT = 'earth64-fast64';
export const EXPORT_VERSION = 1;

// SM64 has no limit we could check here (Fast64 + HackerSM64 are configurable), so the export aims at what a
// HackerSM64 level comfortably loads into RAM; the options override it
export const EXPORT_DEFAULTS = {
  maxTriangles: 90000,   // visible triangles (all chunks)
  maxSurfaces: 45000,    // collision triangles
  maxTiles: 500,         // ground texture tiles (each ~2.5 KB)
  scale: 0.01,           // Blender metres per SM64 unit (Fast64's blender_to_sm64_scale = 1 / scale)
};

// level.js object types -> the decomp's model + behaviour (Fast64 object fields)
const OBJECT_MAP = {
  [OBJ.COIN]: { name: 'coin', model: 'MODEL_YELLOW_COIN', behaviour: 'bhvYellowCoin' },
  [OBJ.RED_COIN]: { name: 'red_coin', model: 'MODEL_RED_COIN', behaviour: 'bhvRedCoin' },
  [OBJ.STAR]: { name: 'star', model: 'MODEL_STAR', behaviour: 'bhvStar', bparams: (p) => `0x${((p & 0xFF) << 24 >>> 0).toString(16).padStart(8, '0').toUpperCase()}` },
  // (Earth 64's blue coins are its own always-visible kind; the decomp's free-standing blue coins hide until a
  // switch is pressed, so these become yellow-coin behaviour with the blue model: change the behaviour to taste)
  [OBJ.BLUE_COIN]: { name: 'blue_coin', model: 'MODEL_BLUE_COIN', behaviour: 'bhvYellowCoin' },
  [OBJ.ONE_UP]: { name: 'one_up', model: 'MODEL_1UP', behaviour: 'bhv1Up' },
  [OBJ.RED_COIN_STAR]: { name: 'red_coin_star', model: 'MODEL_NONE', behaviour: 'bhvHiddenRedCoinStar' },
};
// (SM64 keeps at most 20 water levels: gEnvironmentLevels[20])
const MAX_WATER_BOXES = 20;
const TERRAIN = ['TERRAIN_GRASS', 'TERRAIN_STONE', 'TERRAIN_SNOW', 'TERRAIN_SAND', 'TERRAIN_SPOOKY', 'TERRAIN_WATER', 'TERRAIN_SLIDE'];

const isNode = typeof process !== 'undefined' && !!process.versions?.node && typeof window === 'undefined';
async function loadText(rel) {
  const url = new URL(rel, import.meta.url);
  if (isNode) {
    const fs = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    return fs.readFileSync(fileURLToPath(url), 'utf8');
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${rel} (${res.status})`);
  return res.text();
}

// the markers: Mario's start, the objects, the drivable cars' spots (no SM64 equivalent: plain empties)
export function exportMarkers(model) {
  const out = [];
  const sp = model.spawn || { x: 0, y: 0, z: 0, yaw: 0 };
  out.push({ name: 'mario_start', kind: 'mario_start', x: sp.x, y: sp.y, z: sp.z, yaw: sp.yaw || 0 });
  const count = new Map();
  for (const o of model.objects || []) {
    const n = (count.get(o.type) || 0) + 1;
    count.set(o.type, n);
    if (o.type === OBJ.CAR) { out.push({ name: `car_spot_${n}`, kind: 'car_spot', x: o.x, y: o.y, z: o.z, yaw: o.yaw || 0 }); continue; }
    const m = OBJECT_MAP[o.type];
    if (!m) continue;
    out.push({ name: `${m.name}_${n}`, kind: 'object', x: o.x, y: o.y, z: o.z, yaw: o.yaw || 0, model: m.model, behaviour: m.behaviour, bparams: m.bparams ? m.bparams(o.param || 0) : null });
  }
  return out;
}

// the fonts / props / landmark models / texture library the compiler uses (the same as generateRom); never fatal
export async function prepareExportAssets(scene, opts = {}) {
  const out = { ...opts };
  if (out.library === undefined) { try { out.library = await loadLibrary({ log: opts.log }); } catch { out.library = null; } }
  if (out.signs === undefined) out.signs = await prepareSigns(scene, { log: opts.log });
  if (out.propkit === undefined) out.propkit = await preparePropKit(scene, { log: opts.log });
  if (out.landmarks === undefined) out.landmarks = await prepareLandmarks(scene, { log: opts.log });
  return out;
}

// SCENE -> the level model at a detail that suits a Fast64 level (no streaming, no far LODs to swap)
export function buildExportModel(scene, opts = {}, onProgress = () => {}) {
  const o = { ...EXPORT_DEFAULTS, ...opts };
  for (const k of ['maxTriangles', 'maxSurfaces', 'maxTiles']) if (!(Number(o[k]) > 0)) throw new Error(`export option ${k} must be a positive number`);
  // (no streaming here: the RAM, page and ROM rules of the base don't apply, only the triangle counts)
  const limits = { maxTriangles: o.maxTriangles, maxSurfaces: o.maxSurfaces, ramBudget: 1e12, minPageCache: 1e9, maxRomSize: 1e12 };
  const built = buildBlob(scene, limits, {
    ...o,
    maxTiles: o.maxTiles, texBudget: o.maxTiles * 2560,
    farGround: false, map: false, pvs: false,
    // the near ground's per-tile LOD swap needs Earth 64's renderer: one ground everywhere instead
    detail: { ...(o.detail || {}), groundHi: 'off' },
  }, onProgress);
  return built;
}

// -> { zip: Uint8Array, folder, files: [{ name, data }], stats, warnings }
// opts: buildExportModel's (maxTriangles, maxSurfaces, maxTiles, detail, ...) + { name, music, log }
export async function exportEditable(scene, opts = {}, onProgress = () => {}) {
  const progress = (fraction, message) => onProgress({ step: 'export', fraction, message });
  const log = opts.log || (() => {});
  progress(0, 'Preparing');
  const prepared = await prepareExportAssets(scene, opts);
  const built = buildExportModel(scene, prepared, (p) => progress(Math.min(0.6, (p.fraction ?? 0) * 0.9), p.message));
  const model = built.model;
  const scale = opts.scale ?? EXPORT_DEFAULTS.scale;
  const name = String(opts.name || scene.name || 'Earth 64').slice(0, 31);
  const folder = safeName(name.normalize('NFKD').replace(/[^\x20-\x7e]/g, '')).toLowerCase() || 'earth64';

  progress(0.62, 'Meshes');
  const minY = model.collision.reduce((a, c) => Math.min(a, c.tri[0][1], c.tri[1][1], c.tri[2][1]), Infinity);
  const extent = Math.round(model.extent || 15000);
  const deathPlane = { y: Math.max(-16000, Math.round((Number.isFinite(minY) ? minY : 0) - 1200)), half: Math.min(16000, extent + 1500) };
  const g = buildGltf(model, { scale, sceneName: name, objects: exportMarkers(model), waterBoxes: (model.waterBoxes || []).slice(0, MAX_WATER_BOXES), deathPlane });

  progress(0.7, `Textures (${g.images.length})`);
  const files = [];
  for (let i = 0; i < g.images.length; i++) {
    const im = g.images[i];
    files.push({ name: im.uri, data: await encodePng(im.tex.w, im.tex.h, im.tex.rgba), store: true });
    if (i % 200 === 199) progress(0.7 + (0.2 * i) / g.images.length, `Textures (${i + 1} of ${g.images.length})`);
  }

  const view = model.view || {};
  const sky = model.sky ? model.sky.zenith : [140, 186, 236];
  const fogColor = (model.sky && model.sky.fog) || [196, 214, 236];
  const music = Number(opts.music || 0);
  const textureBytes = g.images.reduce((a, im) => a + ({ ci4: 0.5, i4: 0.5, ci8: 1, i8: 1 }[im.tex.fmt] ?? 2) * im.tex.w * im.tex.h, 0);
  const stats = {
    meshes: g.stats.meshes, triangles: g.stats.triangles, collisionTriangles: g.stats.collisionTriangles,
    materials: g.stats.materials, textures: g.stats.images, textureBytes: Math.round(textureBytes),
    objects: g.markers.filter((m) => m.kind === 'object').length, waterBoxes: g.water.length,
    extent, metersPerUnit: model.P.mpu, detailLevel: built.level, skippedFarChunks: g.stats.skippedFarChunks,
  };
  const worldScale = extent <= 8000 ? 1 : extent <= 16000 ? 2 : 4;
  const notes = [
    worldScale > 1 ? `The level reaches +-${extent} units: past vanilla SM64's +-8192 bounds. Build it with HackerSM64's WORLD_SCALE ${worldScale} (config/config_world.h) or scale it down in Blender.` : null,
    (model.waterBoxes || []).length > MAX_WATER_BOXES ? `${model.waterBoxes.length} water boxes in the level, SM64 takes ${MAX_WATER_BOXES}: the first ${MAX_WATER_BOXES} are in, add or merge the rest by hand.` : null,
    `${stats.collisionTriangles} collision triangles: raise your base's surface pools if it has fixed ones.`,
    g.markers.some((m) => m.kind === 'car_spot') ? 'The drivable cars need Earth 64\'s own engine code: their spots are plain empties (car_spot_*) for your own objects.' : null,
    'Fog is off in the materials (Earth 64 sets it per display list); the area\'s fog colour and range are filled in, turn fog on per material in Fast64 if you want it.',
  ].filter(Boolean);
  const level = {
    format: EXPORT_FORMAT, version: EXPORT_VERSION, name,
    source: { bbox: scene.bbox || null, metersPerUnit: model.P.mpu },
    blenderToSm64Scale: Math.round(1 / scale),
    area: {
      skyColor: sky.slice(0, 3), fogColor: fogColor.slice(0, 3), fogNear: view.fogNear ?? 900, fogFar: view.fogFar ?? 1000,
      music: music ? `0x${music.toString(16).padStart(2, '0').toUpperCase()}` : 'SEQ_LEVEL_GRASS',
      terrain: TERRAIN[model.terrainSound || 0] || 'TERRAIN_GRASS',
    },
    hackersm64: { worldScale },
    materials: g.materials,
    meshes: g.meshObjects,
    collision: g.collisionObjects,
    markers: g.markers.map(({ extras, ...m }) => m),
    water: g.water,
    stats, notes,
  };

  progress(0.92, 'Archive');
  files.unshift(
    { name: 'README.md', data: readmeText({ name, stats, notes, worldScale, blenderScale: level.blenderToSm64Scale }) },
    { name: 'fast64_setup.py', data: await loadText('./fast64_setup.py') },
    { name: 'level.json', data: JSON.stringify(level, null, 1) },
    { name: 'level.gltf', data: JSON.stringify(g.gltf) },
    { name: 'level.bin', data: g.bin },
  );
  const zipFiles = files.map((f) => ({ ...f, name: `${folder}/${f.name}` }));
  const zip = await makeZip(zipFiles);
  log(`export: ${stats.meshes} meshes, ${stats.triangles} triangles, ${stats.collisionTriangles} collision triangles, ${stats.textures} textures, ${(zip.length / 1048576).toFixed(1)} MB`);
  progress(1, 'Done');
  return { zip, folder, files, level, stats, warnings: [...(built.warnings || []), ...notes] };
}
