// Small file-format writers for the editable export (export/index.js): PNG and ZIP.
// Plain ES module, no DOM: compression goes through node:zlib in Node and CompressionStream in browsers.
import { crc32 } from '../romutil.js';

const isNode = typeof process !== 'undefined' && !!process.versions?.node && typeof window === 'undefined';

// format: 'deflate' (zlib wrapper, what PNG wants) or 'deflate-raw' (what ZIP wants)
export async function compress(bytes, format) {
  if (isNode) {
    const zlib = await import('node:zlib');
    const out = format === 'deflate' ? zlib.deflateSync(bytes, { level: 6 }) : zlib.deflateRawSync(bytes, { level: 6 });
    return new Uint8Array(out.buffer, out.byteOffset, out.length);
  }
  if (typeof CompressionStream === 'undefined') throw new Error('This browser cannot compress files (no CompressionStream).');
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  out.set(be32(data.length), 0);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  out.set(be32(crc32(out, 4, 8 + data.length)), 8 + data.length);
  return out;
}

// rgba: Uint8Array / Uint8ClampedArray of w*h*4 -> PNG file bytes (8-bit RGBA, no filter)
export async function encodePng(w, h, rgba) {
  if (!(w > 0 && h > 0) || rgba.length !== w * h * 4) throw new Error(`encodePng: bad image ${w}x${h} (${rgba.length} bytes)`);
  const raw = new Uint8Array(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const ihdr = new Uint8Array([...be32(w), ...be32(h), 8, 6, 0, 0, 0]);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', await compress(raw, 'deflate')), pngChunk('IEND', new Uint8Array(0))];
  return concat(parts);
}

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const ZIP_TIME = 0, ZIP_DATE = (2026 - 1980) << 9 | 1 << 5 | 1; // a fixed stamp: the same level gives the same archive

// files: [{ name: 'dir/file.ext', data: Uint8Array | string, store?: true }] -> ZIP bytes.
// Already-compressed data (PNG) is stored; the rest is deflated when that makes it smaller.
export async function makeZip(files) {
  const enc = new TextEncoder();
  const local = [], central = [];
  let offset = 0;
  const seen = new Set();
  for (const f of files) {
    if (!f.name || f.name.startsWith('/') || f.name.split('/').includes('..')) throw new Error(`makeZip: bad file name ${f.name}`);
    if (seen.has(f.name)) throw new Error(`makeZip: duplicate file ${f.name}`);
    seen.add(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const name = enc.encode(f.name);
    const crc = crc32(data);
    let body = data, method = 0;
    if (!f.store && data.length > 64) {
      const z = await compress(data, 'deflate-raw');
      if (z.length < data.length) { body = z; method = 8; }
    }
    if (offset > 0xFFFFFFFF - body.length - 30 - name.length) throw new Error('makeZip: the archive would be bigger than 4 GB');
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
    h.setUint16(10, ZIP_TIME, true); h.setUint16(12, ZIP_DATE, true); h.setUint32(14, crc, true);
    h.setUint32(18, body.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    local.push(new Uint8Array(h.buffer), name, body);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
    c.setUint16(12, ZIP_TIME, true); c.setUint16(14, ZIP_DATE, true); c.setUint32(16, crc, true);
    c.setUint32(20, body.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + body.length;
  }
  if (files.length > 0xFFFF) throw new Error('makeZip: too many files');
  const cdSize = central.reduce((a, p) => a + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
  return concat([...local, ...central, new Uint8Array(e.buffer)]);
}
