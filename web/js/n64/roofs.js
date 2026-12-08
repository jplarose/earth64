// Roof geometry: polygon insets (mitred offsets with a depth per edge) and the roof forms built from
// them. A "band" roof rises from every eave edge inwards by its depth (a hipped / pyramidal roof when
// the inset collapses to a ridge, a mansard when a flat top is left); edges shared with a neighbour of
// similar height get depth 0 (a vertical fire wall, the roof continues over the row). All faces are
// planar, start exactly on the wall tops (no gaps at the eaves) and are floors for SM64.
import { signedArea, triangulate } from './geom.js';

const EPS = 1e-6;

// line i: points p with n_i . p = c_i (n_i = inward unit normal of edge i, shifted inwards by d_i)
function edgeLines(ring, dArr) {
  const n = ring.length, L = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len; // inward (left of a->b for a positive-area outer; into the building for holes)
    L.push({ nx, nz, c: nx * a[0] + nz * a[1] + dArr[i], ux: dx / len, uz: dz / len, len });
  }
  return L;
}

// the inset ring: vertex i = intersection of the shifted lines of edges i-1 and i
export function insetRing(ring, dArr) {
  const n = ring.length;
  const L = edgeLines(ring, dArr);
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = L[(i + n - 1) % n], B = L[i];
    const det = A.nx * B.nz - A.nz * B.nx;
    if (Math.abs(det) < 1e-4) {
      // (nearly) collinear edges: move the vertex along the common normal
      const d = (dArr[i] + dArr[(i + n - 1) % n]) / 2;
      out.push([ring[i][0] + B.nx * d, ring[i][1] + B.nz * d]);
    } else {
      out.push([(A.c * B.nz - A.nz * B.c) / det, (A.nx * B.c - A.c * B.nx) / det]);
    }
  }
  return out;
}

function segsCross(p, q, r, s) {
  const o = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = o(r, s, p), d2 = o(r, s, q), d3 = o(p, q, r), d4 = o(p, q, s);
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
}

// valid when no inset edge flipped (except collapsing ones within `tol`), the rings stay simple and
// apart, and the vertices moved inwards (not past the opposite side)
function insetValid(rings, insets, tolLen) {
  const segs = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r], ins = insets[r], n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n], c = ins[i], d = ins[(i + 1) % n];
      const ox = b[0] - a[0], oz = b[1] - a[1];
      const dot = (d[0] - c[0]) * ox + (d[1] - c[1]) * oz;
      const ol = Math.hypot(ox, oz);
      if (dot < -tolLen * ol) return false;
      if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) return false;
      segs.push([c, d, r, i, n]);
    }
    if (r === 0 && signedArea(ins) <= 0) return false;
    if (r > 0 && signedArea(ins) >= 0 && Math.abs(signedArea(ins)) > 1) return false;
  }
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const A = segs[i], B = segs[j];
    if (A[2] === B[2]) { const n = A[4]; const di = Math.abs(A[3] - B[3]); if (di <= 1 || di === n - 1) continue; }
    if (segsCross(A[0], A[1], B[0], B[1])) return false;
  }
  return true;
}

// the largest k in (0, 1] so that every ring inset by k * depths is valid (binary search) -> { k, insets }
export function maxInset(rings, depths, { iters = 10, minK = 0.02 } = {}) {
  const at = (k) => rings.map((r, ri) => insetRing(r, depths[ri].map((d) => d * k)));
  const tol = 1e-3;
  let ins = at(1);
  if (insetValid(rings, ins, tol)) return { k: 1, insets: ins };
  let lo = 0, hi = 1, best = null;
  for (let it = 0; it < iters; it++) {
    const m = (lo + hi) / 2;
    ins = at(m);
    if (insetValid(rings, ins, tol)) { lo = m; best = ins; } else hi = m;
  }
  if (!best || lo < minK) return null;
  return { k: lo, insets: best };
}

// A band roof on rings (outer positive area, holes negative), eave height y0. depths[ri][i] = depth
// of edge i (units, 0 = vertical fire wall), rise = height gained over `refDepth` of depth.
// -> { faces: [{ pts: [[x, y, z]...] (planar, CCW from above), edge: { ring, i, a, b, ux, uz, nx, nz, d },
//      slope (rise per horizontal unit) , wall: bool }], top: { rings, y } | null, k, rise }
export function bandRoof(rings, depths, y0, slope, { maxRise = Infinity } = {}) {
  const r = maxInset(rings, depths);
  if (!r) return null;
  // depths scaled by k; heights: y = y0 + slope * depth
  let kd = depths.map((ds) => ds.map((d) => d * r.k));
  const dmax = Math.max(...kd.flat());
  let s = slope;
  if (dmax * s > maxRise) s = maxRise / Math.max(EPS, dmax);
  const faces = [];
  // inset vertex j sits on the shifted lines of edges j-1 and j: its height is the higher of the two
  // (a fire wall edge (depth 0) takes the height of the sloped face next to it)
  // (a corner between two fire walls: the top's height, so the top stays flat)
  const dTop = Math.max(...kd.flat());
  const hts = kd.map((ds) => ds.map((d, j) => s * (Math.max(d, ds[(j + ds.length - 1) % ds.length]) || dTop)));
  rings.forEach((ring, ri) => {
    const ins = r.insets[ri], n = ring.length;
    const L = edgeLines(ring, kd[ri]);
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n], c = ins[(i + 1) % n], d = ins[i];
      const pts = [[a[0], y0, a[1]], [b[0], y0, b[1]], [c[0], y0 + hts[ri][(i + 1) % n], c[1]], [d[0], y0 + hts[ri][i], d[1]]];
      const wall = kd[ri][i] < 0.5;
      // drop the collapsed point of a hip triangle (sloped faces only: a fire wall's points differ in y)
      const clean = [];
      const same = (p, q) => Math.hypot(p[0] - q[0], p[2] - q[2]) <= 0.5 && Math.abs(p[1] - q[1]) <= 0.5;
      for (const p of pts) if (!clean.length || !same(p, clean[clean.length - 1])) clean.push(p);
      if (clean.length > 3 && same(clean[0], clean[clean.length - 1])) clean.pop();
      if (clean.length < 3) continue;
      const Li = L[i];
      faces.push({ pts: clean, wall, depth: kd[ri][i], rise: Math.max(hts[ri][i], hts[ri][(i + 1) % n]), slope: s, edge: { ring: ri, i, ux: Li.ux, uz: Li.uz, nx: Li.nx, nz: Li.nz, ax: a[0], az: a[1] } });
    }
  });
  // the flat top (when the inset did not collapse)
  const area = signedArea(r.insets[0]) + r.insets.slice(1).reduce((acc, h) => acc + signedArea(h), 0);
  const topY = y0 + Math.max(...hts.flat());
  // a flat top only when every inset vertex has the same height
  const flatTop = hts.flat().every((h) => Math.abs(h - (topY - y0)) < 1);
  const top = area > 4 && flatTop ? { rings: r.insets, y: topY - y0 } : null;
  // (not flat: the inset polygon as triangles between its vertices' heights, so the roof has no hole)
  let topTris = null;
  if (area > 4 && !flatTop) {
    const flat = [], hs = [];
    r.insets.forEach((ring, ri) => ring.forEach((p, j) => { flat.push(p); hs.push(hts[ri][j]); }));
    const { pts, tris } = triangulate(r.insets[0], r.insets.slice(1), { improve: false }); // heights per vertex: keep its diagonals
    const hAt = (q) => { let bi = 0, bd = Infinity; flat.forEach((p, i) => { const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; if (d < bd) { bd = d; bi = i; } }); return hs[bi]; };
    topTris = tris.map((t) => t.map((k) => [pts[k][0], y0 + hAt(pts[k]), pts[k][1]]));
  }
  return { faces, top, topTris, k: r.k, slope: s, topY };
}

// a convex-ish planar polygon (3D, CCW seen from above) -> triangles (indices into pts) via the xz
// triangulation
export function triangulate3(pts) {
  const ring = pts.map((p) => [p[0], p[2]]);
  if (signedArea(ring) <= 0) return [];
  const { pts: tp, tris } = triangulate(ring, []);
  // map triangulated points back (triangulate keeps the input points first)
  const map = tp.map((q) => { let bi = 0, bd = Infinity; ring.forEach((r, i) => { const d = (r[0] - q[0]) ** 2 + (r[1] - q[1]) ** 2; if (d < bd) { bd = d; bi = i; } }); return bi; });
  return tris.map((t) => t.map((k) => map[k]));
}

// the y of a planar face at (x, z) (plane through its first three non-collinear points)
export function planeOf(pts) {
  for (let i = 1; i + 1 < pts.length; i++) {
    const p0 = pts[0], p1 = pts[i], p2 = pts[i + 1];
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (Math.abs(ny) > 1e-6) return (x, z) => p0[1] - (nx * (x - p0[0]) + nz * (z - p0[2])) / ny;
  }
  return () => pts[0][1];
}

// clip a polygon (3D points, planar) to the half-plane u . (x, z) <= c
export function clipHalf(pts, ux, uz, c) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const dp = ux * p[0] + uz * p[2] - c, dq = ux * q[0] + uz * q[2] - c;
    if (dp <= 0) out.push(p);
    if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
    }
  }
  return out;
}
