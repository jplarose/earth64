// The compiled level model (level.js compileLevel) -> glTF 2.0 (JSON + one binary buffer + PNG textures),
// laid out for Blender + Fast64 (export/fast64_script.js finishes the setup inside Blender).
//
// Axes and units: glTF is Y-up like SM64, so a vertex at SM64 (x, y, z) is written as (x, y, z) * scale.
// Blender's importer turns that into Z-up (x, -z, y), which Fast64 turns back into SM64 (x, y, z) when it
// exports with blender_to_sm64_scale = 1 / scale (100 by default: 1 Blender metre = 100 SM64 units).
// Texture coordinates: Fast64 writes s = u * width - 0.5 (bilinear sampling), so u = (s + 0.5) / width.
// Vertex colours: glTF colours are linear; Fast64 gamma-corrects them back to the N64's bytes on export.
import { unpack } from '../texture.js';

export const COLLISION_MATERIAL = 'e64_collision';
export const DEATH_MATERIAL = 'e64_death_plane';

const F32 = 5126, U32 = 5125;
const ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963;
const WRAP = { 0: 10497, 1: 33648, 2: 33071, 3: 33071 }; // G_TX_WRAP, G_TX_MIRROR, G_TX_CLAMP (, both)

// level.js chunk names start with what they hold (the part before the first '_'); Blender gets one
// collection per category
const CATEGORY = {
  ground: ['g', 'h', 'hi', 'gs', 'gb', 'gf'],
  buildings: ['b', 'bs', 'bf', 'bm', 'bma', 'bd', 'bt', 'ba'],
  landmarks: ['m', 'ma', 'lm'],
  vegetation: ['t', 'ta', 'tf', 'tfa', 'fo', 'fof', 'dt', 'tuft', 'veg'],
  water: ['w', 'wf'],
  quays: ['q', 'qd', 'qf', 'deck'],
  cars: ['car', 'carf'],
  signs: ['sn', 'sna'],
  props: ['p', 'pk', 'pka', 'pw'],
};
const CATEGORY_OF = new Map(Object.entries(CATEGORY).flatMap(([cat, list]) => list.map((p) => [p, cat])));
export function categoryOf(chunkName) {
  const prefix = String(chunkName).split('_')[0];
  return CATEGORY_OF.get(prefix) || (/^[a-z]+$/i.test(prefix) ? `other_${prefix}` : 'other');
}

export function safeName(s) { return String(s).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 56) || 'x'; }

const srgbToLinear = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const LIN = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i));

// the chunks Fast64 should get: only the nearest version of everything (chunks with lodNear > 0 are the
// far stand-ins of something drawn closer up), and only chunks with triangles
export function exportChunks(model) {
  return [...model.chunks.values()].filter((c) => !(c.lodNear > 0) && [...c.groups.values()].some((t) => t.length));
}

// a texture of the model -> RGBA8 (CI textures take their palette from the material's TLUT)
export function textureRgba(model, label, palLabel) {
  const t = model.textures.get(label);
  if (!t || !t.w || !t.h) return null;
  let tex = t;
  if ((t.fmt === 'ci8' || t.fmt === 'ci4') && !t.palette) {
    const pal = model.textures.get(palLabel || `${label}_pal`);
    if (!pal) throw new Error(`texture ${label}: no palette ${palLabel || `${label}_pal`}`);
    tex = { ...t, palette: pal.bytes };
  }
  return { w: t.w, h: t.h, fmt: t.fmt, rgba: unpack(tex) };
}

class BinWriter {
  constructor() { this.parts = []; this.length = 0; this.views = []; this.accessors = []; }
  // typed: Float32Array | Uint32Array; -> accessor index
  add(typed, { type, componentType, target, minmax = false }) {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) { this.parts.push(new Uint8Array(pad)); this.length += pad; }
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    this.views.push({ buffer: 0, byteOffset: this.length, byteLength: bytes.length, target });
    this.parts.push(bytes); this.length += bytes.length;
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    const acc = { bufferView: this.views.length - 1, componentType, count: typed.length / n, type };
    if (minmax) {
      const min = new Array(n).fill(Infinity), max = new Array(n).fill(-Infinity);
      for (let i = 0; i < typed.length; i++) { const k = i % n; if (typed[i] < min[k]) min[k] = typed[i]; if (typed[i] > max[k]) max[k] = typed[i]; }
      acc.min = min; acc.max = max;
    }
    this.accessors.push(acc);
    return this.accessors.length - 1;
  }
  bytes() {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const p of this.parts) { out.set(p, at); at += p.length; }
    return out;
  }
}

// one primitive from a material's triangles (vertices welded on all attributes)
function primitive(bin, tris, tex, scale) {
  const ids = new Map(), pos = [], uv = [], col = [], idx = [];
  const tw = tex ? tex.w : 1, th = tex ? tex.h : 1;
  for (const tri of tris) {
    const face = tri.map((v) => {
      const a = v.a ?? 255;
      const k = `${v.x},${v.y},${v.z},${v.s},${v.t},${v.r},${v.g},${v.b},${a}`;
      let i = ids.get(k);
      if (i === undefined) {
        i = pos.length / 3; ids.set(k, i);
        pos.push(v.x * scale, v.y * scale, v.z * scale);
        // (s / t on the N64's 1/32-texel grid first, like blob.js: no half-way values for Fast64 to round)
        const q = (x) => Math.max(-32768, Math.min(32767, Math.round((x || 0) * 32))) / 32;
        uv.push((q(v.s) + 0.5) / tw, (q(v.t) + 0.5) / th);
        const c = (x) => LIN[Math.max(0, Math.min(255, Math.round(x)))];
        col.push(c(v.r), c(v.g), c(v.b), Math.max(0, Math.min(255, a)) / 255);
      }
      return i;
    });
    if (face[0] === face[1] || face[1] === face[2] || face[0] === face[2]) continue;
    idx.push(...face);
  }
  if (!idx.length) return null;
  return {
    attributes: {
      POSITION: bin.add(Float32Array.from(pos), { type: 'VEC3', componentType: F32, target: ARRAY_BUFFER, minmax: true }),
      TEXCOORD_0: bin.add(Float32Array.from(uv), { type: 'VEC2', componentType: F32, target: ARRAY_BUFFER }),
      COLOR_0: bin.add(Float32Array.from(col), { type: 'VEC4', componentType: F32, target: ARRAY_BUFFER }),
    },
    indices: bin.add(Uint32Array.from(idx), { type: 'SCALAR', componentType: U32, target: ELEMENT_ARRAY_BUFFER }),
    tris: idx.length / 3,
  };
}

function collisionPrimitive(bin, tris, scale) {
  const ids = new Map(), pos = [], idx = [];
  for (const tri of tris) {
    const face = tri.map((p) => {
      const k = `${Math.round(p[0])},${Math.round(p[1])},${Math.round(p[2])}`;
      let i = ids.get(k);
      if (i === undefined) { i = pos.length / 3; ids.set(k, i); pos.push(Math.round(p[0]) * scale, Math.round(p[1]) * scale, Math.round(p[2]) * scale); }
      return i;
    });
    if (face[0] === face[1] || face[1] === face[2] || face[0] === face[2]) continue;
    idx.push(...face);
  }
  if (!idx.length) return null;
  return {
    attributes: { POSITION: bin.add(Float32Array.from(pos), { type: 'VEC3', componentType: F32, target: ARRAY_BUFFER, minmax: true }) },
    indices: bin.add(Uint32Array.from(idx), { type: 'SCALAR', componentType: U32, target: ELEMENT_ARRAY_BUFFER }),
    tris: idx.length / 3,
  };
}

const yawQuat = (yaw) => { const a = ((yaw || 0) / 65536) * Math.PI * 2; return [0, Math.sin(a / 2), 0, Math.cos(a / 2)]; };

// model: compileLevel's output. -> { gltf (object), bin (Uint8Array), images: [{ uri, label, pal }], materials: {name: info},
//   objects: [...], stats }
// opts: { scale (Blender metres per SM64 unit, default 0.01), binName, objects: [{ name, type, x, y, z, yaw, extras }],
//   waterBoxes, deathY }
export function buildGltf(model, opts = {}) {
  const scale = opts.scale ?? 0.01;
  const bin = new BinWriter();
  const gltf = {
    asset: { version: '2.0', generator: 'Earth 64 editable export' },
    scene: 0, scenes: [{ name: opts.sceneName || 'Earth64', nodes: [] }],
    nodes: [], meshes: [], materials: [], textures: [], images: [], samplers: [],
  };
  const root = gltf.scenes[0].nodes;
  const addNode = (node) => { gltf.nodes.push(node); root.push(gltf.nodes.length - 1); return gltf.nodes.length - 1; };

  // ---- images and materials, created on first use
  const images = [], imageIndex = new Map(), samplerIndex = new Map(), materialIndex = new Map(), materials = {};
  const usedNames = new Set();
  const unique = (base) => { let n = base, k = 2; while (usedNames.has(n)) n = `${base}_${k++}`; usedNames.add(n); return n; };
  const texCache = new Map();
  const texOf = (m) => {
    if (!m.tex) return null;
    const key = `${m.tex}|${m.pal || ''}`;
    if (!texCache.has(key)) texCache.set(key, textureRgba(model, m.tex, m.pal));
    return texCache.get(key);
  };
  const imageOf = (m, tex) => {
    const key = `${m.tex}|${m.pal || ''}`;
    if (!imageIndex.has(key)) {
      const uri = `textures/${unique(safeName(m.tex))}.png`;
      images.push({ uri, key, tex });
      gltf.images.push({ uri, name: uri.slice(9, -4) });
      imageIndex.set(key, gltf.images.length - 1);
    }
    return imageIndex.get(key);
  };
  const samplerOf = (cms, cmt) => {
    const key = `${cms}|${cmt}`;
    if (!samplerIndex.has(key)) { gltf.samplers.push({ magFilter: 9729, minFilter: 9729, wrapS: WRAP[cms ?? 0], wrapT: WRAP[cmt ?? 0] }); samplerIndex.set(key, gltf.samplers.length - 1); }
    return samplerIndex.get(key);
  };
  const materialOf = (mk) => {
    if (materialIndex.has(mk)) return materialIndex.get(mk);
    const m = model.materials.get(mk);
    if (!m) throw new Error(`material ${mk} is missing`);
    const tex = texOf(m);
    const name = unique(safeName(mk));
    const info = {
      key: mk, combine: m.combine || (tex ? 'TEX_SHADE' : 'SHADE'), layer: m.layer ?? 1, cull: m.cull !== false,
      texture: null, format: null, clampS: !!((m.cms ?? 0) & 2), mirrorS: !!((m.cms ?? 0) & 1), clampT: !!((m.cmt ?? 0) & 2), mirrorT: !!((m.cmt ?? 0) & 1),
      prim: m.prim ? m.prim.slice(0, 4) : null, env: m.env ? m.env.slice(0, 4) : null,
    };
    const mat = { name, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1 }, doubleSided: m.cull === false, extras: { e64: true } };
    if (tex) {
      const img = imageOf(m, tex);
      gltf.textures.push({ source: img, sampler: samplerOf(m.cms, m.cmt) });
      mat.pbrMetallicRoughness.baseColorTexture = { index: gltf.textures.length - 1 };
      info.texture = gltf.images[img].uri; info.format = tex.fmt; info.width = tex.w; info.height = tex.h;
    }
    if (info.prim && /PA/.test(info.combine)) mat.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, info.prim[3] / 255];
    if (info.layer === 4) { mat.alphaMode = 'MASK'; mat.alphaCutoff = 0.5; } else if (info.layer >= 5 || /PA/.test(info.combine)) mat.alphaMode = 'BLEND';
    gltf.materials.push(mat);
    materials[name] = info;
    materialIndex.set(mk, gltf.materials.length - 1);
    return gltf.materials.length - 1;
  };

  // ---- the visible geometry: one mesh object per chunk
  const stats = { meshes: 0, triangles: 0, collisionTriangles: 0, materials: 0, images: 0, skippedFarChunks: 0 };
  stats.skippedFarChunks = [...model.chunks.values()].filter((c) => c.lodNear > 0).length;
  const meshObjects = [];
  for (const c of exportChunks(model)) {
    const prims = [];
    for (const [mk, tris] of c.groups) {
      if (!tris.length) continue;
      const mi = materialOf(mk);
      const p = primitive(bin, tris, texOf(model.materials.get(mk)), scale);
      if (!p) continue;
      stats.triangles += p.tris; delete p.tris;
      prims.push({ ...p, material: mi });
    }
    if (!prims.length) continue;
    const name = unique(safeName(c.name));
    gltf.meshes.push({ name, primitives: prims });
    addNode({ name, mesh: gltf.meshes.length - 1, extras: { e64_kind: 'visual', e64_category: categoryOf(c.name) } });
    meshObjects.push({ name, category: categoryOf(c.name), layer: c.layer, lodFar: c.lodFar || 0 });
    stats.meshes++;
  }

  // ---- collision: one mesh per kind (ground, wall, roof, ...), render-ignored in Fast64
  const colMat = (name) => { gltf.materials.push({ name, pbrMetallicRoughness: { baseColorFactor: name === DEATH_MATERIAL ? [0.8, 0.1, 0.1, 1] : [0.9, 0.4, 0.9, 1], metallicFactor: 0, roughnessFactor: 1 } }); return gltf.materials.length - 1; };
  const byKind = new Map();
  for (const c of model.collision) {
    const k = safeName(c.kind || 'default');
    if (!byKind.has(k)) byKind.set(k, []);
    byKind.get(k).push(c.tri);
  }
  const collisionObjects = [];
  if (byKind.size) {
    const cm = colMat(COLLISION_MATERIAL);
    for (const [kind, tris] of byKind) {
      const p = collisionPrimitive(bin, tris, scale);
      if (!p) continue;
      stats.collisionTriangles += p.tris; delete p.tris;
      const name = unique(`col_${kind}`);
      gltf.meshes.push({ name, primitives: [{ ...p, material: cm }] });
      addNode({ name, mesh: gltf.meshes.length - 1, extras: { e64_kind: 'collision', e64_surface: 'SURFACE_DEFAULT' } });
      collisionObjects.push({ name, kind, surface: 'SURFACE_DEFAULT' });
    }
  }
  // a death plane under everything (the base adds the same one)
  if (opts.deathPlane) {
    const { y, half } = opts.deathPlane;
    const q = [[-half, y, -half], [half, y, -half], [half, y, half], [-half, y, half]];
    // (counter-clockwise seen from above: the normal points up)
    const p = collisionPrimitive(bin, [[q[0], q[2], q[1]], [q[0], q[3], q[2]]], scale);
    const name = unique('col_death_plane');
    gltf.meshes.push({ name, primitives: [{ ...p, material: colMat(DEATH_MATERIAL) }] });
    addNode({ name, mesh: gltf.meshes.length - 1, extras: { e64_kind: 'collision', e64_surface: 'SURFACE_DEATH_PLANE' } });
    collisionObjects.push({ name, kind: 'death_plane', surface: 'SURFACE_DEATH_PLANE' });
  }

  // ---- markers: Mario's start, objects, water boxes (Blender empties; the setup script gives them their Fast64 type)
  const markers = [];
  for (const o of opts.objects || []) {
    const name = unique(safeName(o.name));
    addNode({ name, translation: [o.x * scale, o.y * scale, o.z * scale], rotation: yawQuat(o.yaw), extras: { e64_kind: o.kind, ...(o.extras || {}) } });
    markers.push({ ...o, name });
  }
  const water = [];
  for (const [i, w] of (opts.waterBoxes || []).entries()) {
    const depth = 500; // (only the top counts in SM64)
    const name = unique(`water_box_${i}`);
    addNode({
      name, translation: [((w.x0 + w.x1) / 2) * scale, (w.y - depth) * scale, ((w.z0 + w.z1) / 2) * scale],
      scale: [Math.max(1, (w.x1 - w.x0) / 2) * scale, depth * scale, Math.max(1, (w.z1 - w.z0) / 2) * scale],
      extras: { e64_kind: 'water_box' },
    });
    water.push({ name, ...w, waterType: w.type === 0x32 ? 'Toxic Haze' : 'Water' });
  }

  const binBytes = bin.bytes();
  gltf.buffers = [{ byteLength: binBytes.length, uri: opts.binName || 'level.bin' }];
  gltf.bufferViews = bin.views;
  gltf.accessors = bin.accessors;
  for (const k of ['textures', 'images', 'samplers']) if (!gltf[k].length) delete gltf[k];
  stats.materials = Object.keys(materials).length; stats.images = images.length;
  return { gltf, bin: binBytes, images, materials, meshObjects, collisionObjects, markers, water, stats };
}
