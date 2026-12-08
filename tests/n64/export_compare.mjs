// tests/n64/export_blender.sh: the level Fast64 wrote (model.inc.c, script.c, collision.inc.c) against the
// model Earth 64 exported. Every visible vertex must come back with the same position, colour, alpha and
// texture coordinates; the objects, Mario's start and the collision triangle count too.
//   node tests/n64/export_compare.mjs <scene dir> <fast64 level dir> [export options JSON]
import fs from 'node:fs';
import path from 'node:path';
import { readScene } from '../../tools/scene_io.mjs';
import { buildExportModel, prepareExportAssets, exportMarkers } from '../../web/js/n64/export/index.js';
import { exportChunks } from '../../web/js/n64/export/gltf.js';

const [sceneDir, levelDir, optJson] = process.argv.slice(2);
const scene = await readScene(sceneDir);
const opts = JSON.parse(optJson || '{}');
const model = buildExportModel(scene, await prepareExportAssets(scene, opts)).model;

const orig = new Set(), origPos = new Set();
for (const c of exportChunks(model)) for (const [mk, tris] of c.groups) {
  const tex = model.textures.get(model.materials.get(mk).tex);
  for (const tri of tris) for (const v of tri) {
    const k = [v.x, v.y, v.z].map(Math.round);
    origPos.add(k.join(','));
    orig.add([...k, tex ? Math.round(v.s * 32) : '-', tex ? Math.round(v.t * 32) : '-', ...[v.r, v.g, v.b, v.a ?? 255].map(Math.round)].join(','));
  }
}
const src = fs.readFileSync(path.join(levelDir, 'model.inc.c'), 'utf8');
const re = /\{\{\s*\{\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\s*\},\s*0,\s*\{\s*(-?\d+),\s*(-?\d+)\s*\},\s*\{\s*(\w+),\s*(\w+),\s*(\w+),\s*(\w+)\s*\}/g;
const got = new Set(), gotPos = new Set();
for (const m of src.matchAll(re)) {
  const n = m.slice(1).map((x) => Number(x));
  gotPos.add(n.slice(0, 3).join(','));
  got.add(n.join(','));
  got.add([...n.slice(0, 3), '-', '-', ...n.slice(5)].join(',')); // (untextured: s / t don't matter)
}
const missing = [...orig].filter((k) => !got.has(k));
const missingPos = [...origPos].filter((k) => !gotPos.has(k));
console.log(`vertices: ${origPos.size} positions, ${orig.size} position+uv+colour; missing ${missingPos.length} / ${missing.length}`);

const script = fs.readFileSync(path.join(levelDir, 'script.c'), 'utf8');
const objects = [...script.matchAll(/OBJECT\((\w+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),.*?,\s*(\w+)\)/g)].length;
const want = exportMarkers(model).filter((m) => m.kind === 'object').length;
const mario = /MARIO_POS\(/.test(script);
console.log(`objects: ${objects} in script.c, ${want} exported; Mario start: ${mario}`);

const colFile = fs.readdirSync(levelDir, { recursive: true }).find((f) => String(f).endsWith('collision.inc.c'));
const col = fs.readFileSync(path.join(levelDir, colFile), 'utf8');
const tris = [...col.matchAll(/COL_TRI_INIT\((\w+),\s*(\d+)\)/g)].reduce((a, m) => a + (m[1] === 'SURFACE_DEATH_PLANE' ? 0 : Number(m[2])), 0);
console.log(`collision: ${tris} triangles (model ${model.collision.length}; degenerate ones are dropped)`);

if (missing.length) console.log('missing (x,y,z,s,t,r,g,b,a):', missing.slice(0, 8));
const ok = missing.length === 0 && missingPos.length === 0 && objects === want && mario && tris > 0 && tris <= model.collision.length && tris >= model.collision.length * 0.98;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
