// Editable export (web/js/n64/export): node --test tests/n64/export.test.mjs
// No network, no ROM. The Blender + Fast64 end-to-end check is tests/n64/export_blender.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { makeZip, encodePng } from '../../web/js/n64/export/archive.js';
import { buildGltf, categoryOf, safeName, exportChunks, textureRgba } from '../../web/js/n64/export/gltf.js';
import { exportEditable, exportMarkers, EXPORT_FORMAT } from '../../web/js/n64/export/index.js';
import { decodePng } from '../../tools/scene_io.mjs';
import { crc32 } from '../../web/js/n64/romutil.js';
import { OBJ } from '../../web/js/n64/level.js';
import { synthScene } from './synth_scene.mjs';

// a ZIP reader (central directory), just enough for the writer's output
function readZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const eocd = buf.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50);
  const n = dv.getUint16(eocd + 10, true);
  let at = dv.getUint32(eocd + 16, true);
  const files = new Map();
  for (let i = 0; i < n; i++) {
    assert.equal(dv.getUint32(at, true), 0x02014b50);
    const method = dv.getUint16(at + 10, true), crc = dv.getUint32(at + 16, true);
    const csize = dv.getUint32(at + 20, true), usize = dv.getUint32(at + 24, true);
    const nlen = dv.getUint16(at + 28, true), xlen = dv.getUint16(at + 30, true), clen = dv.getUint16(at + 32, true);
    const off = dv.getUint32(at + 42, true);
    const name = new TextDecoder().decode(buf.subarray(at + 46, at + 46 + nlen));
    const lname = dv.getUint16(off + 26, true), lextra = dv.getUint16(off + 28, true);
    const body = buf.subarray(off + 30 + lname + lextra, off + 30 + lname + lextra + csize);
    const data = method === 8 ? new Uint8Array(zlib.inflateRawSync(body)) : body;
    assert.equal(data.length, usize, name);
    assert.equal(crc32(data), crc, `${name} crc`);
    files.set(name, data);
    at += 46 + nlen + xlen + clen;
  }
  return files;
}

test('makeZip round trip (stored + deflated), rejects bad names', async () => {
  const big = new TextEncoder().encode('earth64 '.repeat(1000));
  const raw = Uint8Array.from({ length: 300 }, (_, i) => (i * 97) & 255);
  const zip = await makeZip([{ name: 'a/b.txt', data: 'hello' }, { name: 'a/big.txt', data: big }, { name: 'a/raw.bin', data: raw, store: true }]);
  const f = readZip(zip);
  assert.equal(new TextDecoder().decode(f.get('a/b.txt')), 'hello');
  assert.deepEqual(f.get('a/big.txt'), big);
  assert.deepEqual(f.get('a/raw.bin'), raw);
  assert.ok(zip.length < big.length, 'repetitive text is deflated');
  await assert.rejects(makeZip([{ name: '../x', data: 'x' }]), /bad file name/);
  await assert.rejects(makeZip([{ name: '/x', data: 'x' }]), /bad file name/);
  await assert.rejects(makeZip([{ name: 'x', data: 'a' }, { name: 'x', data: 'b' }]), /duplicate/);
});

test('encodePng decodes back to the same pixels', async () => {
  const w = 5, h = 3, rgba = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37) & 255);
  const png = await encodePng(w, h, rgba);
  const back = decodePng(Buffer.from(png));
  assert.equal(back.width, w); assert.equal(back.height, h);
  assert.deepEqual([...back.data], [...rgba]);
  await assert.rejects(encodePng(2, 2, new Uint8Array(3)), /bad image/);
});

test('names and categories', () => {
  assert.equal(safeName('facade/vienna'), 'facade_vienna');
  assert.equal(safeName('a b/c'), 'a_b_c');
  assert.ok(!safeName('a/../b').includes('/'));
  assert.equal(categoryOf('g_3_4'), 'ground');
  assert.equal(categoryOf('bm_2_2'), 'buildings');
  assert.equal(categoryOf('ta_h1_2'), 'vegetation');
  assert.equal(categoryOf('carf_0_0'), 'cars');
  assert.equal(categoryOf('zz_1'), 'other_zz');
});

// a tiny hand-made model: one textured quad (CI4 + palette), one far-LOD chunk, collision, objects
function tinyModel() {
  const pal = new Uint8Array(32); pal[2] = 0xF8; pal[3] = 0x01; // entry 1: red, opaque
  const tex = { fmt: 'ci4', w: 4, h: 4, bytes: new Uint8Array(8).fill(0x11) };
  const V = (x, y, z, s, t, r = 200, g = 100, b = 50, a = 255) => ({ x, y, z, s, t, r, g, b, a });
  const quad = [[V(0, 0, 0, 0, 0), V(100, 0, 0, 3, 0), V(100, 0, 100, 3, 3)], [V(0, 0, 0, 0, 0), V(100, 0, 100, 3, 3), V(0, 0, 100, 0, 3)]];
  return {
    textures: new Map([['t1', tex], ['p1', { fmt: 'tlut', w: 0, h: 0, bytes: pal }]]),
    materials: new Map([['m1', { key: 'm1', tex: 't1', pal: 'p1', layer: 1, combine: 'TEX_SHADE', cms: 2, cmt: 0, cull: true }]]),
    chunks: new Map([
      ['g_0_0', { name: 'g_0_0', layer: 1, lodFar: 0, groups: new Map([['m1', quad]]) }],
      ['bf_0_0', { name: 'bf_0_0', layer: 1, lodFar: 0, lodNear: 8, groups: new Map([['m1', quad]]) }],
    ]),
    collision: [{ tri: [[0, 0, 0], [100, 0, 100], [100, 0, 0]], type: 0, kind: 'ground' }, { tri: [[0, 0, 0], [0, 100, 0], [0, 0, 100]], type: 0, kind: 'wall' }],
    objects: [{ type: OBJ.COIN, x: 10, y: 20, z: 30, yaw: 0 }, { type: OBJ.STAR, x: 1, y: 2, z: 3, yaw: 0, param: 2 }, { type: OBJ.CAR, x: 5, y: 5, z: 5, yaw: 16384 }],
    spawn: { x: 50, y: 10, z: 50, yaw: 0 },
    waterBoxes: [{ x0: -100, z0: -200, x1: 100, z1: 200, y: -50, type: 0 }],
  };
}
const accessor = (g, bin, i) => {
  const a = g.gltf.accessors[i], v = g.gltf.bufferViews[a.bufferView];
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const Arr = a.componentType === 5126 ? Float32Array : Uint32Array;
  return new Arr(bin.buffer.slice(bin.byteOffset + v.byteOffset, bin.byteOffset + v.byteOffset + a.count * n * 4));
};

test('glTF: nearest LOD only, exact units / UVs / colours, collision, markers', () => {
  const model = tinyModel();
  assert.deepEqual(exportChunks(model).map((c) => c.name), ['g_0_0']);
  const tex = textureRgba(model, 't1', 'p1');
  assert.deepEqual([...tex.rgba.slice(0, 4)], [255, 0, 0, 255]);
  const g = buildGltf(model, { scale: 0.01, objects: exportMarkers(model), waterBoxes: model.waterBoxes, deathPlane: { y: -1000, half: 500 } });
  assert.equal(g.stats.meshes, 1); assert.equal(g.stats.triangles, 2); assert.equal(g.stats.skippedFarChunks, 1);
  const prim = g.gltf.meshes[0].primitives[0];
  const pos = accessor(g, g.bin, prim.attributes.POSITION), uv = accessor(g, g.bin, prim.attributes.TEXCOORD_0), col = accessor(g, g.bin, prim.attributes.COLOR_0);
  assert.equal(pos.length / 3, 4, 'welded to 4 vertices');
  // (100, 0, 100) with s = t = 3 on a 4x4 texture: Fast64 writes s = u * 4 - 0.5
  const k = [...Array(4).keys()].find((i) => pos[i * 3] > 0.99 && pos[i * 3 + 2] > 0.99);
  assert.ok(Math.abs(pos[k * 3] - 1) < 1e-6 && Math.abs(pos[k * 3 + 2] - 1) < 1e-6);
  assert.ok(Math.abs(uv[k * 2] * 4 - 0.5 - 3) < 1e-6 && Math.abs(uv[k * 2 + 1] * 4 - 0.5 - 3) < 1e-6);
  // linear colour that gamma-encodes back to the byte
  const enc = (l) => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055));
  assert.deepEqual([enc(col[k * 4]), enc(col[k * 4 + 1]), enc(col[k * 4 + 2]), Math.round(col[k * 4 + 3] * 255)], [200, 100, 50, 255]);
  const info = Object.values(g.materials)[0];
  assert.equal(info.format, 'ci4'); assert.equal(info.clampS, true); assert.equal(info.clampT, false);
  assert.equal(g.gltf.samplers[0].wrapS, 33071); assert.equal(g.gltf.samplers[0].wrapT, 10497);
  // collision by kind + the death plane facing up
  assert.deepEqual(g.collisionObjects.map((c) => c.surface), ['SURFACE_DEFAULT', 'SURFACE_DEFAULT', 'SURFACE_DEATH_PLANE']);
  const dp = g.gltf.meshes.find((m) => m.name === 'col_death_plane').primitives[0];
  const dpos = accessor(g, g.bin, dp.attributes.POSITION), didx = accessor(g, g.bin, dp.indices);
  const P = (i) => [dpos[i * 3], dpos[i * 3 + 1], dpos[i * 3 + 2]];
  const [a, b, c] = [P(didx[0]), P(didx[1]), P(didx[2])];
  const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  assert.ok(ny > 0, 'death plane normal points up (glTF counter-clockwise front faces)');
  // markers
  const m = Object.fromEntries(g.markers.map((x) => [x.name, x]));
  assert.equal(m.mario_start.kind, 'mario_start');
  assert.equal(m.coin_1.behaviour, 'bhvYellowCoin');
  assert.equal(m.star_1.bparams, '0x02000000');
  assert.equal(m.car_spot_1.kind, 'car_spot');
  const carNode = g.gltf.nodes.find((n) => n.name === 'car_spot_1');
  assert.ok(Math.abs(carNode.rotation[1] - Math.sin(Math.PI / 4)) < 1e-9, 'yaw 0x4000 = 90 degrees about Y');
  // water box: Fast64 reads centre +- scale (x / z) and centre + scale (top)
  const wn = g.gltf.nodes.find((n) => n.name === 'water_box_0');
  assert.ok(Math.abs(wn.translation[0] - wn.scale[0] - -1) < 1e-9 && Math.abs(wn.translation[0] + wn.scale[0] - 1) < 1e-9);
  assert.ok(Math.abs(wn.translation[1] + wn.scale[1] - -0.5) < 1e-9);
  // buffer layout
  for (const v of g.gltf.bufferViews) assert.equal(v.byteOffset % 4, 0);
  assert.equal(g.gltf.buffers[0].byteLength, g.bin.length);
});

test('fast64_setup.py compiles', () => {
  const py = fileURLToPath(new URL('../../web/js/n64/export/fast64_setup.py', import.meta.url));
  try { execFileSync('python3', ['-c', 'import sys,ast; ast.parse(open(sys.argv[1]).read())', py]); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
});

test('exportEditable on the synthetic scene: a complete, consistent archive', { timeout: 300000 }, async () => {
  const scene = { ...synthScene({ size: 150, imagePx: 256, cell: 3 }), name: 'Export Test' };
  const r = await exportEditable(scene, { name: 'Export Test', signs: null, propkit: null, landmarks: null, library: null, maxTiles: 120 });
  assert.equal(r.folder, 'export_test');
  const files = readZip(r.zip);
  for (const f of ['README.md', 'fast64_setup.py', 'level.json', 'level.gltf', 'level.bin']) assert.ok(files.has(`export_test/${f}`), f);
  const level = JSON.parse(new TextDecoder().decode(files.get('export_test/level.json')));
  const gltf = JSON.parse(new TextDecoder().decode(files.get('export_test/level.gltf')));
  assert.equal(level.format, EXPORT_FORMAT);
  assert.equal(level.blenderToSm64Scale, 100);
  assert.equal(gltf.buffers[0].byteLength, files.get('export_test/level.bin').length);
  // every image the glTF and the materials name is in the archive and is a PNG of the stated size
  for (const im of gltf.images) assert.ok(files.has(`export_test/${im.uri}`), im.uri);
  for (const mat of Object.values(level.materials)) if (mat.texture) {
    const png = decodePng(Buffer.from(files.get(`export_test/${mat.texture}`)));
    assert.equal(png.width, mat.width); assert.equal(png.height, mat.height);
  }
  // every mesh / collision / marker the setup script looks up is a glTF node
  const nodes = new Set(gltf.nodes.map((n) => n.name));
  for (const list of [level.meshes, level.collision, level.markers, level.water]) for (const x of list) assert.ok(nodes.has(x.name), x.name);
  assert.ok(level.markers.some((m) => m.kind === 'mario_start'));
  assert.ok(level.stats.triangles > 0 && level.stats.collisionTriangles > 0);
  // all positions inside SM64's s16 range once Fast64 scales them back
  for (const a of gltf.accessors) if (a.min && a.type === 'VEC3') for (const v of [...a.min, ...a.max]) assert.ok(Math.abs(v * 100) <= 32767);
});
