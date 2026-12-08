#!/usr/bin/env node
// Applies a BPS patch (e.g. a ROM hack's release) to a base ROM and writes the patched ROM.
//   node tools/apply_bps.mjs <patch.bps | release.zip> <base ROM (.z64/.v64/.n64)> [out.z64]
// A .zip is searched for its one .bps (needs `unzip`). The base ROM may be in any byte order; it is
// converted to .z64 first, which is what BPS patches for SM64 are made against. The output defaults to
// the patch's name with .z64, next to the base ROM.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { applyBps, toZ64, sha1Hex, USA_SHA1 } from '../web/js/n64/romutil.js';

function fail(msg) {
  console.error(`apply_bps: ${msg}`);
  process.exit(1);
}

function readPatch(file) {
  if (!file.toLowerCase().endsWith('.zip')) return { name: path.basename(file, path.extname(file)), bytes: fs.readFileSync(file) };
  let list;
  try {
    list = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).split('\n').filter((n) => n.toLowerCase().endsWith('.bps'));
  } catch (e) {
    fail(`could not list ${file} (is unzip installed?): ${e.message}`);
  }
  if (list.length !== 1) fail(`${file} holds ${list.length} .bps files; extract the one you want and pass it directly`);
  const bytes = execFileSync('unzip', ['-p', file, list[0]], { maxBuffer: 256 * 1024 * 1024 });
  return { name: path.basename(list[0], '.bps'), bytes };
}

const [patchPath, basePath, outArg] = process.argv.slice(2);
if (!patchPath || !basePath) fail('usage: node tools/apply_bps.mjs <patch.bps | release.zip> <base ROM> [out.z64]');
for (const f of [patchPath, basePath]) if (!fs.existsSync(f)) fail(`not found: ${f}`);

const patch = readPatch(patchPath);
const { rom, order } = toZ64(fs.readFileSync(basePath));
if (!rom) fail(`${basePath} is not an N64 ROM (unknown byte order)`);
const sha = sha1Hex(rom);
console.log(`base: ${basePath} (${order}${order !== 'z64' ? ', converted to z64' : ''}, sha1 ${sha}${sha === USA_SHA1 ? ', SM64 USA' : ''})`);

let out;
try {
  out = applyBps(rom, new Uint8Array(patch.bytes.buffer, patch.bytes.byteOffset, patch.bytes.length));
} catch (e) {
  fail(e.message);
}
const outPath = outArg || path.join(path.dirname(basePath), `${patch.name}.z64`);
if (fs.existsSync(outPath)) fail(`${outPath} already exists; pass another output path`);
fs.writeFileSync(outPath, out);
console.log(`wrote ${outPath} (${(out.length / 1048576).toFixed(1)} MB)`);
