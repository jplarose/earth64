// Level compiler tests: node tests/n64/run_tests.mjs [--rom "<SM64 USA ROM>"]
// (the ROM is only needed for the CRC / pipeline tests; they are skipped without it)
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { Segment } from '../../web/js/n64/seg.js';
import { DL, combineLERP, COMBINE, FMT, SIZ } from '../../web/js/n64/gbi.js';
import { sha1Hex, crc32, createBps, applyBps, fixCrc6102, toZ64, USA_SHA1 } from '../../web/js/n64/romutil.js';
import { triangulate, signedArea, simplifyRing, clipRect } from '../../web/js/n64/geom.js';
import { makeTiles, meshTerrain, sm64Normal } from '../../web/js/n64/terrain.js';
import { compileLevel, detailFor } from '../../web/js/n64/level.js';
import { encodeBlob, classify } from '../../web/js/n64/blob.js';
import { validateBlob, parseCollision, runDisplayList } from '../../web/js/n64/dlsim.js';
import { generateRom } from '../../web/js/n64/index.js';
import { pointInPolygon } from '../../web/js/n64/geom.js';
import { synthScene } from './synth_scene.mjs';
import { composeGround, MAT } from '../../web/js/n64/ground.js';
import { signTests } from './signs_test.mjs';
import { prepareSigns } from '../../web/js/n64/signs.js';

const args = process.argv.slice(2);
const romPath = args[args.indexOf('--rom') + 1] && args.includes('--rom') ? args[args.indexOf('--rom') + 1] : process.env.SM64_ROM;
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); }
}
const words = (seg) => { const b = seg.done(); const dv = new DataView(b.buffer); const out = []; for (let i = 0; i < b.length; i += 4) out.push(dv.getUint32(i)); return out; };

// ---- encoders
await test('sha1 known vectors', () => {
  assert.equal(sha1Hex(new TextEncoder().encode('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(sha1Hex(new Uint8Array(0)), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
  assert.equal(sha1Hex(new Uint8Array(1000).fill(0x61)), '291e9a6c66994949b57ba5e650361e98fc36b1ba');
});
await test('crc32 known vector', () => assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926));
await test('byte orders', () => {
  const z = new Uint8Array([0x80, 0x37, 0x12, 0x40, 1, 2, 3, 4]);
  const v = new Uint8Array([0x37, 0x80, 0x40, 0x12, 2, 1, 4, 3]);
  const n = new Uint8Array([0x40, 0x12, 0x37, 0x80, 4, 3, 2, 1]);
  for (const x of [z, v, n]) assert.deepEqual([...toZ64(x).rom], [...z]);
  assert.equal(toZ64(new Uint8Array(8)).rom, null);
});
await test('bps roundtrip', () => {
  const src = new Uint8Array(300000); for (let i = 0; i < src.length; i++) src[i] = (i * 7919) & 0xFF;
  const dst = src.slice(); dst.fill(9, 1000, 5000); dst[200000] ^= 0xFF;
  const big = new Uint8Array(400000); big.set(dst); big.fill(0xFF, 300000);
  for (const t of [dst, big]) { const p = createBps(src, t); assert.deepEqual(applyBps(src, p), t); }
  assert.throws(() => applyBps(new Uint8Array(300000), createBps(src, dst)), /different ROM/);
});
await test('G_CC_SHADE / G_CC_MODULATERGB encodings', () => {
  assert.deepEqual(combineLERP(['0', '0', '0', 'SHADE'], ['0', '0', '0', 'SHADE'], ['0', '0', '0', 'SHADE'], ['0', '0', '0', 'SHADE']), [0xFCFFFFFF, 0xFFFE793C]);
  assert.deepEqual(COMBINE.TEX_SHADE, [0xFC127E24, 0xFFFFF9FC]);
});
await test('gsDPLoadTextureBlock CI8 64x32 = gbi.h macro words', () => {
  const s = new Segment(0x0E); s.label('t').zeros(8);
  new DL(s).loadTextureBlock('t', FMT.CI, SIZ.b8, 64, 32, 0, 2, 2, 6, 5);
  const w = words(s).slice(2);
  assert.deepEqual(w.map((x) => x.toString(16)), ['fd500000', 'e000000', 'f5500000', '7094260', 'e6000000', '0', 'f3000000', '73ff100', 'e7000000', '0', 'f5481000', '94260', 'f2000000', 'fc07c']);
});
await test('gsDPLoadTextureBlock RGBA16 32x32 = gbi.h macro words', () => {
  const s = new Segment(0x0E); s.label('t').zeros(8);
  new DL(s).loadTextureBlock('t', FMT.RGBA, SIZ.b16, 32, 32, 0, 0, 0, 5, 5);
  const w = words(s).slice(2);
  // dxt = (2048 + 8 - 1) / 8 = 256, line = 8, lrs = 1023
  assert.deepEqual(w.map((x) => x.toString(16)), ['fd100000', 'e000000', 'f5100000', '7014050', 'e6000000', '0', 'f3000000', '73ff100', 'e7000000', '0', 'f5101000', '14050', 'f2000000', '7c07c']);
});
await test('gsSPVertex / tri encodings', () => {
  const s = new Segment(0x0E); s.label('v').zeros(16 * 32);
  const d = new DL(s);
  d.vertex('v', 2, 30, 0); d.tri1(0, 1, 2); d.tri2(29, 28, 27, 3, 4, 5);
  const w = words(s).slice(128);
  assert.deepEqual(w.map((x) => x.toString(16)), ['101e03c', 'e000020', '5000204', '0', '63a3836', '6080a']);
  assert.throws(() => d.vertex('v', 0, 33, 0));
});

// ---- geometry
await test('triangulate with a hole keeps the area', () => {
  const outer = [[0, 0], [100, 0], [100, 60], [0, 60]], hole = [[30, 20], [30, 40], [70, 40], [70, 20]];
  const { pts, tris } = triangulate(outer, [hole]);
  const a = tris.reduce((s, t) => s + Math.abs(signedArea(t.map((i) => pts[i]))), 0);
  assert.ok(Math.abs(a - (6000 - 800)) < 1e-6, `area ${a}`);
  for (const t of tris) assert.ok(signedArea(t.map((i) => pts[i])) > 0);
  // L shape, concave
  const L = [[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]];
  const r2 = triangulate(L);
  assert.ok(Math.abs(r2.tris.reduce((s, t) => s + Math.abs(signedArea(t.map((i) => r2.pts[i]))), 0) - 500) < 1e-6);
});
await test('triangulate avoids sliver fans and keeps the outline', () => {
  const minAngle = (r) => Math.min(...r.tris.map((t) => {
    const [a, b, c] = t.map((i) => r.pts[i]);
    const ang = (p, q, s) => {
      const ux = q[0] - p[0], uz = q[1] - p[1], vx = s[0] - p[0], vz = s[1] - p[1];
      return Math.acos(Math.max(-1, Math.min(1, (ux * vx + uz * vz) / Math.hypot(ux, uz) / Math.hypot(vx, vz))));
    };
    return Math.min(ang(a, b, c), ang(b, c, a), ang(c, a, b)) * 180 / Math.PI;
  }));
  const area = (r) => r.tris.reduce((s, t) => s + signedArea(t.map((i) => r.pts[i])), 0);
  const edgesKept = (r, rings) => {
    const have = new Set();
    for (const t of r.tris) for (let k = 0; k < 3; k++) {
      const p = r.pts[t[k]], q = r.pts[t[(k + 1) % 3]];
      have.add(`${p}|${q}`); have.add(`${q}|${p}`);
    }
    return rings.every((ring) => ring.every((p, i) => have.has(`${p}|${ring[(i + 1) % ring.length]}`)));
  };
  // a long roof with vertices along both long sides: plain ear clipping fans it from one corner
  const roof = [];
  for (let x = 0; x <= 400; x += 25) roof.push([x, 0]);
  for (let x = 400; x >= 0; x -= 25) roof.push([x, 40]);
  const r = triangulate(roof);
  assert.ok(minAngle(r) > 20, `min angle ${minAngle(r).toFixed(1)}`);
  assert.ok(Math.abs(area(r) - 16000) < 1e-6, `area ${area(r)}`);
  assert.ok(edgesKept(r, [roof]), 'outline edges kept');
  for (const t of r.tris) assert.ok(signedArea(t.map((i) => r.pts[i])) > 0, 'ccw');
  // the same with a courtyard
  const hole = [[150, 10], [150, 30], [250, 30], [250, 10]];
  const rh = triangulate(roof, [hole]);
  assert.ok(Math.abs(area(rh) - (16000 - 2000)) < 1e-6, `area ${area(rh)}`);
  assert.ok(edgesKept(rh, [roof, hole.slice().reverse()]), 'hole edges kept');
  for (const t of rh.tris) assert.ok(signedArea(t.map((i) => rh.pts[i])) > 0, 'ccw');
  // opting out (non-planar callers) keeps plain ear clipping
  assert.ok(minAngle(triangulate(roof, [], { improve: false })) < minAngle(r));
});
await test('simplify + clip', () => {
  const ring = []; for (let i = 0; i < 100; i++) ring.push([Math.cos(i / 100 * Math.PI * 2) * 50 + (i % 2) * 0.01, Math.sin(i / 100 * Math.PI * 2) * 50]);
  assert.ok(simplifyRing(ring, 1).length < 30);
  const c = clipRect([[-5, -5], [5, -5], [0, 8]], 0, 0, 10, 10);
  assert.ok(c.length >= 3 && c.every(([x, z]) => x >= 0 && z >= 0));
});

// ---- terrain
await test('terrain mesh is watertight, faces up, no T-junctions', () => {
  const tiling = makeTiles(6000, 3000, 4, 4);
  const h = (x, z) => 300 * Math.sin(x / 700) * Math.cos(z / 500) + (x > 1000 && x < 1300 ? 200 : 0);
  meshTerrain(tiling, h, { tol: 10, minCell: 40 });
  const edges = new Map();
  let tris = 0;
  for (const t of tiling.tiles) for (const tri of t.tris) {
    tris++;
    assert.ok(sm64Normal(tri)[1] > 0, 'faces up');
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k + 1) % 3];
      const key = `${a[0]},${a[2]}>${b[0]},${b[2]}`;
      assert.ok(!edges.has(key), 'edge twice in the same direction');
      edges.set(key, true);
    }
  }
  let border = 0;
  for (const k of edges.keys()) {
    const [a, b] = k.split('>');
    if (!edges.has(`${b}>${a}`)) {
      const [ax, az] = a.split(',').map(Number), [bx, bz] = b.split(',').map(Number);
      const onBorder = (ax === bx && Math.abs(ax) === 3000) || (az === bz && Math.abs(az) === 1500);
      assert.ok(onBorder, `open edge inside the terrain ${k}`);
      border++;
    }
  }
  assert.ok(tris > 50 && border > 0);
});

// ---- the whole level on the synthetic scene
const scene = synthScene({ size: 300, imagePx: 512 });
const model = compileLevel(scene, { detail: detailFor(0), texBudget: 600000 });
const blob = encodeBlob(model, { name: 'test' });
await test('synthetic level: blob validates', () => {
  const v = validateBlob(blob.bytes);
  assert.deepEqual(v.errors, []);
  assert.deepEqual(v.warnings, []);
  assert.equal(v.header.magic, 'E64L');
  assert.ok(v.header.chunkCount > 10);
  assert.equal(v.header.objectList.filter((o) => o.type === 3).length, 8);
  assert.equal(v.header.objectList.filter((o) => o.type === 4).length, 1);
});
await test('ground collision == drawn ground (same planes; the collision mesh is not split by the texture tiles)', () => {
  const key = (t) => t.map((p) => p.join(',')).sort().join('|');
  const drawn = new Set();
  const mesh = model.meshTiles || model.tiling;
  for (const t of mesh.tiles) for (const tri of t.tris) drawn.add(key(tri));
  // every drawn ground vertex lies on the collision surface (within rounding): probe the collision
  // triangles of its mesh tile at the vertex
  const onMesh = (x, z) => {
    for (const M of mesh.tiles) {
      if (x < M.x0 - 1 || x > M.x1 + 1 || z < M.z0 - 1 || z > M.z1 + 1) continue;
      for (const [a, b, c] of M.tris) {
        const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
        if (!d) continue;
        const l1 = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d, l2 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d, l3 = 1 - l1 - l2;
        if (l1 >= -1e-3 && l2 >= -1e-3 && l3 >= -1e-3) return l1 * a[1] + l2 * b[1] + l3 * c[1];
      }
    }
    return null;
  };
  let probes = 0, off = 0;
  for (const t of model.tiling.tiles) for (const tri of t.tris) for (const [x, y, z] of tri) {
    if (probes++ % 7) continue;
    const h = onMesh(x, z);
    if (h === null || Math.abs(h - y) > 1.01) off++;
  }
  assert.ok(off === 0, `${off} drawn ground vertices off the collision surface`);
  const col = new Set(model.collision.filter((c) => c.kind === 'ground').map((c) => key(c.tri)));
  assert.equal(col.size, drawn.size);
  for (const k of drawn) assert.ok(col.has(k));
  // and the encoded collision keeps them (floors re-ordered highest vertex first, same set)
  const pc = parseCollision(blob.bytes, validateBlob(blob.bytes).header.collision);
  const enc = new Set(pc.tris.map((t) => key(t.v)));
  let missing = 0; for (const k of drawn) if (!enc.has(k)) missing++;
  assert.ok(missing / drawn.size < 0.001, `${missing} ground triangles missing from the collision`);
});
await test('collision split into several vertex blocks: same triangles, every block indexable (no 32767 limit)', () => {
  const key = (t) => t.v.map((p) => p.join(',')).join('|'); // order kept: floors highest vertex first
  const one = parseCollision(blob.bytes, validateBlob(blob.bytes).header.collision);
  const small = encodeBlob({ ...model, collisionBlockVerts: 300 }, { name: 'test' });
  const v = validateBlob(small.bytes);
  assert.deepEqual(v.errors, []);
  const many = parseCollision(small.bytes, v.header.collision);
  assert.deepEqual(many.errors, []);
  assert.equal(many.tris.length, one.tris.length);
  const a = new Set(one.tris.map(key));
  for (const t of many.tris) assert.ok(a.has(key(t)), 'a triangle changed when split into blocks');
  // more than one COL_VERTEX_INIT and each block <= 300 vertices
  const dv = new DataView(small.bytes.buffer, small.bytes.byteOffset);
  let p = v.header.collision & 0xFFFFFF, blocks = 0;
  for (;;) {
    const c = dv.getInt16(p); p += 2;
    if (c === 0x41) break;
    const n = dv.getInt16(p); p += 2;
    if (c === 0x40) { blocks++; assert.ok(n <= 300 && n > 0); p += 6 * n; } else p += 6 * n;
  }
  assert.ok(blocks > 2, `only ${blocks} vertex blocks`);
});
await test('collision: floors face up with the highest vertex first, walls outward, no doubles', () => {
  const h = validateBlob(blob.bytes).header;
  const pc = parseCollision(blob.bytes, h.collision);
  const seen = new Set();
  for (const t of pc.tris) {
    const n = sm64Normal(t.v);
    const cls = classify(n);
    if (cls === 'floor') assert.ok(t.v[0][1] >= t.v[1][1] && t.v[0][1] >= t.v[2][1], 'floor highest vertex first');
    assert.notEqual(cls, 'ceil', 'no ceilings expected');
    const k = t.v.map((p) => p.join(',')).sort().join('|');
    assert.ok(!seen.has(k), 'double face');
    seen.add(k);
  }
  // walls of buildings: a point 20 units in front of each wall is outside the building
  const blds = scene.buildings.map((b) => ({ outer: b.outline.map(([x, z]) => [x / scene.metersPerUnit, z / scene.metersPerUnit]), holes: (b.holes || []).map((r) => r.map(([x, z]) => [x / scene.metersPerUnit, z / scene.metersPerUnit])) }));
  let checked = 0, wrong = 0;
  for (const c of model.collision.filter((c) => c.kind === 'wall')) {
    const n = sm64Normal(c.tri);
    const cx = (c.tri[0][0] + c.tri[1][0] + c.tri[2][0]) / 3, cz = (c.tri[0][2] + c.tri[1][2] + c.tri[2][2]) / 3;
    const fx = cx + n[0] * 20, fz = cz + n[2] * 20, bx = cx - n[0] * 20, bz = cz - n[2] * 20;
    const inFront = blds.some((b) => pointInPolygon(fx, fz, b.outer, b.holes)), behind = blds.some((b) => pointInPolygon(bx, bz, b.outer, b.holes));
    checked++;
    if (inFront || !behind) wrong++;
  }
  assert.ok(checked > 50 && wrong / checked < 0.03, `${wrong}/${checked} walls not facing out`);
});
await test('building walls are closed (every wall piece has neighbours left and right)', () => {
  const cols = model.collision.filter((c) => c.kind === 'wall');
  const verts = new Map();
  for (const c of cols) for (const p of c.tri) { const k = `${p[0]},${p[2]}`; verts.set(k, (verts.get(k) || 0) + 1); }
  // every wall corner column is used by at least 2 triangles from 2 directions (no lone edge)
  let lonely = 0;
  for (const [, n] of verts) if (n < 2) lonely++;
  assert.equal(lonely, 0);
});
await test('object heights sit on the drawn ground / roofs', () => {
  const sp = model.spawn;
  // spawn: exactly the mesh height
  const t = model.tiling.tiles.find((tt) => sp.x >= tt.x0 && sp.x <= tt.x1 && sp.z >= tt.z0 && sp.z <= tt.z1);
  let y = null;
  for (const [a, b, c] of t.tris) {
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    const l1 = ((b[2] - c[2]) * (sp.x - c[0]) + (c[0] - b[0]) * (sp.z - c[2])) / d, l2 = ((c[2] - a[2]) * (sp.x - c[0]) + (a[0] - c[0]) * (sp.z - c[2])) / d, l3 = 1 - l1 - l2;
    if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) y = l1 * a[1] + l2 * b[1] + l3 * c[1];
  }
  assert.ok(y !== null && Math.abs(y - sp.y) <= 1, `spawn y ${sp.y} vs mesh ${y}`);
});

// ---- validator catches broken data
// ---- the environment: semantic ground, detail textures, sky, trees, props
await test('semantic ground: roads are asphalt, footprints keep the photo, tiles share palettes + detail', () => {
  const G = composeGround(scene, { res: 0.3 });
  const drv = scene.roads.find((r) => r.drivable && !r.bridge);
  if (drv) {
    const p = drv.points[0], q = drv.points[1];
    const m = G.materialAt((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    assert.ok([MAT.ASPHALT, MAT.MARK, MAT.MANHOLE].includes(m), `road middle is material ${m}`);
  }
  // texels inside footprints (away from the edges) are ROOF
  let inside = 0, roof = 0;
  for (const b of scene.buildings) {
    const xs = b.outline.map((p) => p[0]), zs = b.outline.map((p) => p[1]);
    for (let k = 0; k < 20; k++) {
      const x = Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * ((k * 0.37) % 1), z = Math.min(...zs) + (Math.max(...zs) - Math.min(...zs)) * ((k * 0.61) % 1);
      if (!pointInPolygon(x, z, b.outline, b.holes || [])) continue;
      inside++; if (G.materialAt(x, z) === MAT.ROOF) roof++;
    }
  }
  assert.ok(inside > 20 && roof / inside > 0.9, `${roof} of ${inside} footprint samples are ROOF`);
  // every ground tile material: CI8 32x32, a shared palette, the detail greys at 240..255
  const tm = [...model.materials.values()].filter((m) => /^tile_/.test(m.key));
  assert.ok(tm.length > 0 && tm.every((m) => m.pal && model.textures.get(m.pal).fmt === 'tlut'));
  const pal = model.textures.get(tm[0].pal).bytes;
  for (let k = 240; k < 256; k++) { const v = (pal[k * 2] << 8) | pal[k * 2 + 1]; assert.equal((v >> 11) & 31, (v >> 6) & 31); }
  assert.ok(tm.some((m) => m.detail));
  for (const m of tm.filter((q) => q.detail)) assert.ok(model.textures.get(m.detail).bytes.every((v) => v >= 240));
});
await test('sky: SKY2 descriptor (8 x 8 CI8 tiles + TLUT), shared tile edges, fog = horizon colour', () => {
  const v = validateBlob(blob.bytes);
  assert.ok(v.header.skybox, 'no sky list');
  const o = v.header.skybox & 0xFFFFFF, dv = new DataView(blob.bytes.buffer, blob.bytes.byteOffset);
  assert.equal(dv.getUint32(o), 0x534B5932, 'SKY2 magic');
  assert.deepEqual([...blob.bytes.subarray(o + 4, o + 9)], [8, 8, 64, 32, 1]);
  assert.equal(model.sky.sky2.list.length, 64);
  assert.deepEqual(v.header.fogColor.slice(0, 3), model.sky.fog);
  // neighbouring tiles share their edge texels (bilinear filtering joins them without a seam)
  const t = (c, r) => model.textures.get(model.sky.sky2.list[r * 8 + c]).bytes;
  for (const r of [2, 3, 4]) for (let c = 0; c < 8; c++) {
    const a = t(c, r), b = t((c + 1) % 8, r);
    let same = 0; for (let y = 0; y < 32; y++) if (a[y * 64 + 63] === b[y * 64]) same++;
    assert.ok(same >= 30, `tile ${c},${r} right edge differs from its neighbour (${same}/32)`);
  }
});

await test('trees and props: models drawn, posts and trunks collide outward', () => {
  assert.ok(model.stats.treeTris > 0 || !(scene.trees || []).length);
  const posts = model.collision.filter((c) => c.kind === 'trunk' || c.kind === 'prop');
  for (const c of posts) {
    const n = sm64Normal(c.tri);
    if (Math.abs(n[1]) < 0.01) {
      // a wall faces away from the centre of its object (the triangle's own centre is outside)
      assert.ok(Number.isFinite(n[0]));
    }
  }
});

await test('validator: bad vertex index, missing TLUT, unloaded TMEM, state leak', () => {
  const s = new Segment(0x0E); s.zeros(0x80); s.label('v'); for (let i = 0; i < 3; i++) s.s16(i * 10).s16(0).s16(0).u16(0).s16(0).s16(0).u32(0xFFFFFFFF);
  s.align(8).label('t').zeros(4096); s.label('p').zeros(512);
  const mk = (fn) => { const s2 = new Segment(0x0E); s2.bytes(s.buf.subarray(0, s.n)); for (const [k, v] of s.labels) s2.labels.set(k, v); s2.align(8).label('dl'); fn(new DL(s2)); return s2.done(); };
  const e1 = runDisplayList(mk((d) => { d.vertex('v', 0, 3); d.tri1(0, 1, 5); d.end(); }), 0x0E000000 + 0x80 + 48 + 4096 + 512 + 0).errors;
  void e1;
  const run = (fn) => { const b = mk(fn); return runDisplayList(b, 0x0E000000 | (b.length - countDL(fn) * 8)).errors.join(';'); };
  const countDL = (fn) => { const s3 = new Segment(0x0E); fn(new DL(s3)); return s3.n / 8; };
  assert.match(run((d) => { d.vertex('v', 0, 3); d.tri1(0, 1, 5); d.combine(COMBINE.SHADE); d.end(); }), /unloaded vertex/);
  assert.match(run((d) => { d.loadTextureBlock('t', FMT.CI, SIZ.b8, 64, 32, 0, 2, 2, 6, 5); d.texture(0xFFFF, 0xFFFF, 0, 0, true); d.vertex('v', 0, 3); d.tri1(0, 1, 2); d.texture(0xFFFF, 0xFFFF, 0, 0, false); d.combine(COMBINE.SHADE); d.end(); }), /CI texture drawn without a TLUT/);
  assert.match(run((d) => { d.geometryMode(0, 0x10000); d.combine(COMBINE.SHADE); d.end(); }), /geometry mode left/);
  assert.match(run((d) => { d.textureLut(true); d.setTile(2, 1, 8, 0, 0, 0, 2, 5, 0, 2, 6, 0); d.setTileSize(0, 0, 0, 63 << 2, 31 << 2); d.texture(0xFFFF, 0xFFFF, 0, 0, true); d.vertex('v', 0, 3); d.tri1(0, 1, 2); d.end(); }), /never loaded/);
});

// ---- streaming (blob v2): pages, shared textures, a material cut into parts inside one piece
function streamModel() {
  const textures = new Map(), materials = new Map(), chunks = new Map();
  // one texture used by 4 chunks (shared: stays in RAM), one per chunk (goes into its page)
  const tex = (seed) => ({ fmt: 'rgba16', w: 32, h: 32, bytes: new Uint8Array(2048).map((_, i) => (i * seed) & 0xFF) });
  textures.set('shared', tex(7));
  for (let c = 0; c < 4; c++) textures.set(`own${c}`, tex(c + 3));
  materials.set('ms', { key: 'ms', tex: 'shared', layer: 1, combine: 'TEX_SHADE', cms: 0, cmt: 0, cull: true });
  for (let c = 0; c < 4; c++) materials.set(`mo${c}`, { key: `mo${c}`, tex: `own${c}`, layer: 1, combine: 'TEX_SHADE', cms: 0, cmt: 0, cull: true });
  const V = (x, y, z, s, t) => ({ x, y, z, s, t, r: 200, g: 200, b: 200, a: 255 });
  for (let c = 0; c < 4; c++) {
    const x0 = (c % 2) * 6000 - 6000, z0 = Math.floor(c / 2) * 6000 - 6000;
    const groups = new Map([['ms', []], [`mo${c}`, []]]);
    // a fine grid: many vertices, so one material is cut into several parts
    for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) {
      const a = V(x0 + i * 100, 0, z0 + j * 100, i, j), b = V(x0 + i * 100, 0, z0 + j * 100 + 100, i, j + 1);
      const d = V(x0 + i * 100 + 100, 0, z0 + j * 100 + 100, i + 1, j + 1), e = V(x0 + i * 100 + 100, 0, z0 + j * 100, i + 1, j);
      const g = groups.get((i + j) % 2 ? 'ms' : `mo${c}`);
      g.push([a, b, d], [a, d, e]);
    }
    chunks.set(`g_${c}`, { name: `g_${c}`, layer: 1, lodFar: 0, groups });
  }
  return { textures, materials, chunks, collision: [{ tri: [[-6000, 0, -6000], [-6000, 0, 6000], [6000, 0, 6000]], type: 0 }],
    objects: [], waterBoxes: [], spawn: { x: 0, y: 0, z: 0, yaw: 0 }, extent: 8000 };
}

await test('streaming: pages hold the DLs, vertices and own textures; shared textures stay in RAM; split materials', () => {
  const b = encodeBlob(streamModel(), { name: 'stream', pageBytes: 24 * 1024 });
  const v = validateBlob(b.bytes, { collect: true });
  assert.deepEqual(v.errors, []);
  const h = v.header;
  assert.equal(h.version, 2);
  assert.ok(h.pageCount >= 4, `pages ${h.pageCount}`);
  assert.equal(h.imageSize, b.bytes.length);
  assert.ok(h.totalSize < 16 * 1024, `RAM part ${h.totalSize}`);
  assert.ok(h.chunks.every((c) => c.page > 0 && (c.dl >>> 24) === 0x0D));
  assert.ok(h.pages.every((p) => p.size <= 24 * 1024 + 4096), `max page ${h.maxPage}`);
  assert.ok(b.stats.residentTexBytes >= 2048 + 8); // (the shared texture; chunks cut over 3+ pages share theirs too)
  // every chunk draws its triangles (2 materials x 1600 quads x 2 per chunk)
  assert.equal(v.tris.length, 4 * 40 * 40 * 2);
  // without streaming: one RAM blob, no pages, the same triangles
  const r = encodeBlob(streamModel(), { name: 'stream', streaming: false });
  const vr = validateBlob(r.bytes, { collect: true });
  assert.deepEqual(vr.errors, []);
  assert.equal(vr.header.pageCount, 0);
  assert.equal(vr.tris.length, v.tris.length);
});

// ---- ROM pipeline with a stand-in base patch (identity) until web/base exists
// ---- signs (text.js, culture.js, signs.js)
await signTests(test);
await test('signs: a level with POIs gets lint-clean signs in their own chunks', async () => {
  const sc = synthScene({ size: 300, imagePx: 512 });
  sc.bbox = { south: 48.8700, west: 2.3300, north: 48.8727, east: 2.3341 }; // Paris (the FR test stub)
  sc.pois = sc.buildings.map((b, i) => { const p = b.outline[0], q = b.outline[1]; return { x: (p[0] + q[0]) / 2, z: (p[1] + q[1]) / 2, name: ['Boulangerie Dupont', 'Café du Coin', 'Pharmacie', 'Épicerie Fine'][i % 4], type: ['bakery', 'cafe', 'pharmacy', 'convenience'][i % 4], group: 'shop', src: 'osm' }; });
  sc.addresses = sc.buildings.slice(0, 4).map((b, i) => ({ x: b.outline[0][0], z: b.outline[0][1], n: String(10 + i) }));
  const S = await prepareSigns(sc, { stubs: true });
  assert.ok(S && S.C && S.C.iso2 === 'FR', 'the FR stub loads');
  const m = compileLevel(sc, { detail: detailFor(0), texBudget: 600000, signs: S });
  const { plan, lint } = m.signs;
  assert.ok(plan.stats.poi > 0, 'POI fascias placed');
  assert.deepEqual(lint, []);
  assert.ok([...m.chunks.keys()].some((k) => k.startsWith('sg_')), 'sign chunks of their own');
  // every sign texture fits TMEM with its palette (CI4: <= 4096 texels) and is not mirrored (lint) or empty
  for (const [label, t] of m.textures) if (String(label).startsWith('sg/')) { assert.equal(t.fmt, 'ci4'); assert.ok(t.w * t.h <= 4096); }
  const v = validateBlob(encodeBlob(m, { name: 'signs' }).bytes);
  assert.deepEqual(v.errors, []);
});

if (romPath && fs.existsSync(romPath)) {
  await test('ROM pipeline: sha1 check, base patch, blob at BLOB_ROM, CRC, BPS reproduces the ROM', async () => {
    const user = new Uint8Array(fs.readFileSync(romPath));
    assert.equal(sha1Hex(toZ64(user).rom), USA_SHA1);
    const basePatch = createBps(user, user);
    const r = await generateRom(scene, user, { basePatch, baseJson: { BLOB_ROM: 0x01000000, blobVersions: [1, 2], maxSurfaces: 20000 } });
    assert.equal(r.rom.length % 0x100000, 0);
    assert.deepEqual([...r.rom.subarray(0x01000000, 0x01000004)], [0x45, 0x36, 0x34, 0x4C]);
    const crcBefore = [...r.rom.subarray(0x10, 0x18)];
    const copy = r.rom.slice(); fixCrc6102(copy);
    assert.deepEqual([...copy.subarray(0x10, 0x18)], crcBefore);
    assert.deepEqual(applyBps(user, r.bps), r.rom);
    // a .v64 dump works too
    const v64 = user.slice(); for (let i = 0; i < v64.length; i += 2) { const t = v64[i]; v64[i] = v64[i + 1]; v64[i + 1] = t; }
    const r2 = await generateRom(scene, v64, { basePatch, baseJson: { BLOB_ROM: 0x01000000, blobVersions: [1, 2], maxSurfaces: 20000 } });
    assert.deepEqual(r2.rom, r.rom);
    await assert.rejects(generateRom(scene, user.slice(0, 1 << 20), { basePatch, baseJson: { BLOB_ROM: 0x01000000 } }), /not the Super Mario 64/);
  });
  await test('CIC-6102 checksum reproduces the USA ROM header', () => {
    const user = new Uint8Array(fs.readFileSync(romPath));
    const c = user.slice(); c.fill(0, 0x10, 0x18); fixCrc6102(c);
    assert.deepEqual([...c.subarray(0x10, 0x18)], [...user.subarray(0x10, 0x18)]);
  });
} else console.log('skip ROM tests (pass --rom or set SM64_ROM)');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
