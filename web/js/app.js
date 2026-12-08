// Earth 64 front page: map, area rectangle, options, ROM, generate + downloads, 3D preview.
/* global L */
import { bboxSizeMeters, chooseMetersPerUnit, describeScale } from './geo/proj.js';
import { buildScene, STEPS, MAX_SIDE_METERS } from './geo/scene.js';
import { browserPlatform } from './platform.js';
import { checkRom, storeRom, loadStoredRom, forgetRom } from './rom.js';
import { loadGenerator } from './generate_stub.js';

const $ = (id) => document.getElementById(id);
const LS = 'earth64.state.v1';
const DEFAULT = { bounds: [[48.2073, 16.3700], [48.2096, 16.3743]], name: 'Stephansplatz' };

const state = {
  rom: null, scene: null, sceneKey: null, busy: false, nameEdited: false,
  scale: 'auto', drawing: false, urls: [],
};
let saved = {};
try { saved = JSON.parse(localStorage.getItem(LS) || '{}'); } catch { saved = {}; }

// ------------------------------------------------------------------ map
const map = L.map('map', { zoomControl: false, worldCopyJump: true, maxZoom: 21, attributionControl: true });
L.control.zoom({ position: 'bottomleft' }).addTo(map);
const googleAttr = 'Imagery &copy; Google';
const layers = {
  'Google hybrid': L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 20, attribution: googleAttr }),
  'Google satellite': L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 20, attribution: googleAttr }),
  'Esri World Imagery': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 21, maxNativeZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }),
  'OpenStreetMap': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 21, maxNativeZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }),
};
const baseName = layers[saved.layer] ? saved.layer : 'Google hybrid';
layers[baseName].addTo(map);
L.control.layers(layers, null, { position: 'bottomright', collapsed: true }).addTo(map);
map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a> · Map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (tiles: <a href="https://openfreemap.org">OpenFreeMap</a>) · Buildings: <a href="https://overturemaps.org">Overture Maps</a> (ODbL; incl. Microsoft, Google, Esri footprints) · Land cover: ESA WorldCover 2021 (CC BY 4.0) · Terrain: AWS Terrain Tiles');
map.on('baselayerchange', (e) => { saved.layer = e.name; persist(); });

// ------------------------------------------------------------------ area rectangle
let bounds = L.latLngBounds(saved.bounds || DEFAULT.bounds);
const rect = L.rectangle(bounds, { color: '#e52521', weight: 3, fillColor: '#ffd21f', fillOpacity: 0.08, interactive: false }).addTo(map);
const mk = (cls, size) => L.divIcon({ className: 'e64-handle ' + cls, iconSize: [size, size] });
const handles = {};
for (const k of ['nw', 'ne', 'sw', 'se']) handles[k] = L.marker([0, 0], { icon: mk('corner', 18), draggable: true, keyboard: false, zIndexOffset: 1000 }).addTo(map);
for (const k of ['n', 's', 'e', 'w']) handles[k] = L.marker([0, 0], { icon: mk('edge', 14), draggable: true, keyboard: false, zIndexOffset: 900 }).addTo(map);
handles.c = L.marker([0, 0], { icon: mk('move', 28), draggable: true, keyboard: false, zIndexOffset: 1100, title: 'Drag to move the area' }).addTo(map);
const label = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="e64-label" id="rect-label"></div>', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(map);

function placeHandles() {
  const n = bounds.getNorth(), s = bounds.getSouth(), e = bounds.getEast(), w = bounds.getWest();
  const cy = (n + s) / 2, cx = (e + w) / 2;
  handles.nw.setLatLng([n, w]); handles.ne.setLatLng([n, e]); handles.sw.setLatLng([s, w]); handles.se.setLatLng([s, e]);
  handles.n.setLatLng([n, cx]); handles.s.setLatLng([s, cx]); handles.e.setLatLng([cy, e]); handles.w.setLatLng([cy, w]);
  handles.c.setLatLng([cy, cx]);
  label.setLatLng([n, cx]);
}
function setBounds(b, { fit = false, fromUser = true } = {}) {
  bounds = L.latLngBounds(b);
  rect.setBounds(bounds);
  placeHandles();
  updateArea();
  if (fit) map.fitBounds(bounds, { padding: [60, 60], maxZoom: 19 });
  saved.bounds = [[bounds.getSouth(), bounds.getWest()], [bounds.getNorth(), bounds.getEast()]];
  persist();
  if (fromUser) scheduleReverseName();
}
let dragStart = null;
for (const [k, m] of Object.entries(handles)) {
  m.on('dragstart', () => { dragStart = { b: L.latLngBounds(bounds.getSouthWest(), bounds.getNorthEast()), p: m.getLatLng() }; });
  m.on('drag', () => {
    const p = m.getLatLng();
    let n = dragStart.b.getNorth(), s = dragStart.b.getSouth(), e = dragStart.b.getEast(), w = dragStart.b.getWest();
    if (k === 'c') { const dy = p.lat - dragStart.p.lat, dx = p.lng - dragStart.p.lng; n += dy; s += dy; e += dx; w += dx; }
    else {
      if (k.includes('n')) n = p.lat; if (k.includes('s')) s = p.lat;
      if (k.includes('e')) e = p.lng; if (k.includes('w')) w = p.lng;
    }
    bounds = L.latLngBounds([[Math.min(n, s), Math.min(e, w)], [Math.max(n, s), Math.max(e, w)]]);
    rect.setBounds(bounds);
    if (k !== 'c') { // keep the other handles in place while dragging one
      const keep = m.getLatLng(); placeHandles(); m.setLatLng(keep);
    } else placeHandles();
    updateArea();
  });
  m.on('dragend', () => setBounds(bounds));
}

// draw mode: drag on the map to draw a new rectangle (mouse + touch through pointer events)
const mapEl = $('map');
function setDrawing(on) {
  state.drawing = on;
  mapEl.classList.toggle('drawing', on);
  $('btn-draw').classList.toggle('active', on);
  $('draw-hint').hidden = !on;
  if (on) map.dragging.disable(); else map.dragging.enable();
}
$('btn-draw').addEventListener('click', () => setDrawing(!state.drawing));
$('btn-fit').addEventListener('click', () => map.fitBounds(bounds, { padding: [60, 60], maxZoom: 19 }));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setDrawing(false); closePreview(); } });
let drawFrom = null;
mapEl.addEventListener('pointerdown', (e) => {
  if (!state.drawing || e.button > 0) return;
  if (e.target.closest('.leaflet-control')) return;
  drawFrom = map.mouseEventToLatLng(e);
  mapEl.setPointerCapture(e.pointerId);
  e.preventDefault(); e.stopPropagation();
}, true);
mapEl.addEventListener('pointermove', (e) => {
  if (!drawFrom) return;
  const p = map.mouseEventToLatLng(e);
  bounds = L.latLngBounds(drawFrom, p); rect.setBounds(bounds); placeHandles(); updateArea();
}, true);
mapEl.addEventListener('pointerup', (e) => {
  if (!drawFrom) return;
  const p = map.mouseEventToLatLng(e);
  const b = L.latLngBounds(drawFrom, p);
  drawFrom = null;
  setDrawing(false);
  const sz = bboxSizeMeters({ south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() });
  if (sz.w < 20 || sz.h < 20) { // a click, not a drag: centre a 250 m square there
    const c = b.getCenter(); setBounds(squareAround(c.lat, c.lng, 250));
  } else setBounds(b);
}, true);

function squareAround(lat, lng, meters) {
  const dLat = meters / 2 / 111320, dLng = meters / 2 / (111320 * Math.cos(lat * Math.PI / 180));
  return [[lat - dLat, lng - dLng], [lat + dLat, lng + dLng]];
}

// ------------------------------------------------------------------ area readout
function bboxObj() { return { south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() }; }
function fmtM(m) { return m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 2) + ' km' : Math.round(m) + ' m'; }
function updateArea() {
  const sz = bboxSizeMeters(bboxObj());
  $('rect-label') && ($('rect-label').textContent = `${fmtM(sz.w)} × ${fmtM(sz.h)}`);
  $('area-size').textContent = `${fmtM(sz.w)} × ${fmtM(sz.h)}`;
  const mpu = chooseMetersPerUnit(sz, state.scale);
  const d = describeScale(mpu);
  let txt;
  if (Math.abs(d.ratio - 1) < 0.02) txt = 'Real size: Mario is 1.6 m tall, a storey is 320 units.';
  else if (d.ratio > 1) txt = `Shrunk ${d.ratio.toFixed(1)}× to fit: Mario is as tall as ${d.marioMeters.toFixed(1)} m here.`;
  else txt = `Enlarged ${(1 / d.ratio).toFixed(1)}×: Mario is as tall as ${d.marioMeters.toFixed(2)} m here.`;
  if (state.scale === 'real' && d.ratio > 1.02) txt = 'Too big for real size (max ~300 m): ' + txt;
  $('area-scale').textContent = txt;
  const warn = $('area-warning');
  const side = Math.max(sz.w, sz.h);
  warn.classList.remove('bad');
  if (side > MAX_SIDE_METERS) { warn.hidden = false; warn.classList.add('bad'); warn.textContent = `This area is too big (max ${MAX_SIDE_METERS / 1000} km per side). Make it smaller.`; }
  else if (Math.min(sz.w, sz.h) < 20) { warn.hidden = false; warn.classList.add('bad'); warn.textContent = 'This area is too small (min 20 m).'; }
  else if (d.level === 'bad') { warn.hidden = false; warn.classList.add('bad'); warn.textContent = 'Very large area: buildings will be tiny compared to Mario and the ground texture blurry. Under 1 km works best.'; }
  else if (d.level === 'warn') { warn.hidden = false; warn.textContent = 'Large area: buildings get small compared to Mario. 150–600 m feels best.'; }
  else warn.hidden = true;
  $('btn-generate').disabled = state.busy || side > MAX_SIDE_METERS || Math.min(sz.w, sz.h) < 20;
  $('btn-preview').disabled = $('btn-generate').disabled;
  $('btn-export').disabled = $('btn-generate').disabled;
}

// ------------------------------------------------------------------ search (Nominatim)
let searchCtl = null;
$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('search-input').value.trim();
  if (!q) return;
  const ul = $('search-results');
  const ll = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (ll) { pick({ lat: +ll[1], lon: +ll[2], name: q }); return; }
  searchCtl && searchCtl.abort(); searchCtl = new AbortController();
  ul.hidden = false; ul.innerHTML = '<li><small>Searching…</small></li>';
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(q)}`, { signal: searchCtl.signal, headers: { 'Accept-Language': navigator.language || 'en' } });
    const res = await r.json();
    ul.innerHTML = '';
    if (!res.length) { ul.innerHTML = '<li><small>Nothing found.</small></li>'; return; }
    for (const it of res) {
      const li = document.createElement('li');
      const nm = it.name || it.display_name.split(',')[0];
      li.innerHTML = `<b></b><small></small>`;
      li.querySelector('b').textContent = nm;
      li.querySelector('small').textContent = it.display_name;
      li.addEventListener('click', () => pick({ lat: +it.lat, lon: +it.lon, name: nm, bbox: it.boundingbox }));
      ul.appendChild(li);
    }
  } catch (err) { if (err.name !== 'AbortError') ul.innerHTML = '<li><small>Search failed, check your connection.</small></li>'; }
});
document.addEventListener('click', (e) => { if (!e.target.closest('#search')) $('search-results').hidden = true; });
function pick(p) {
  $('search-results').hidden = true;
  let size = 300;
  if (p.bbox) { // small things (a square, a building): fit them; big ones (a city): 300 m at the centre
    const sz = bboxSizeMeters({ south: +p.bbox[0], north: +p.bbox[1], west: +p.bbox[2], east: +p.bbox[3] });
    const s = Math.max(sz.w, sz.h);
    if (s > 80 && s < 600) size = s * 1.15;
  }
  if (!state.nameEdited) $('opt-name').value = String(p.name).slice(0, 31);
  setBounds(squareAround(p.lat, p.lon, size), { fit: true, fromUser: false });
}

// reverse geocode a name for the area (debounced, Nominatim policy: max 1 request / s)
let revTimer = null;
function scheduleReverseName() {
  if (state.nameEdited) return;
  clearTimeout(revTimer);
  revTimer = setTimeout(async () => {
    const c = bounds.getCenter();
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=${c.lat}&lon=${c.lng}`, { headers: { 'Accept-Language': navigator.language || 'en' } });
      const j = await r.json();
      const a = j.address || {};
      const nm = j.name || a.square || a.pedestrian || a.road || a.neighbourhood || a.suburb || a.village || a.town || a.city || '';
      if (nm && !state.nameEdited) { $('opt-name').value = nm.slice(0, 31); saved.name = $('opt-name').value; persist(); }
    } catch { /* offline: keep the name */ }
  }, 1500);
}

// ------------------------------------------------------------------ options
$('opt-name').value = saved.name || DEFAULT.name;
state.nameEdited = !!saved.nameEdited;
$('opt-name').addEventListener('input', () => { state.nameEdited = true; saved.name = $('opt-name').value; saved.nameEdited = true; persist(); });
for (const b of $('opt-scale').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    state.scale = b.dataset.v; saved.scale = state.scale; persist();
    for (const o of $('opt-scale').querySelectorAll('button')) { o.classList.toggle('on', o === b); o.setAttribute('aria-checked', o === b); }
    updateArea();
  });
  if (saved.scale && b.dataset.v === saved.scale) b.click();
}
for (const id of ['opt-cars', 'opt-coins', 'opt-music']) {
  const el = $(id);
  if (saved[id] !== undefined) { if (el.type === 'checkbox') el.checked = saved[id]; else el.value = saved[id]; }
  el.addEventListener('change', () => { saved[id] = el.type === 'checkbox' ? el.checked : el.value; persist(); });
}
function persist() { try { localStorage.setItem(LS, JSON.stringify(saved)); } catch { /* private mode */ } }

// ------------------------------------------------------------------ ROM
function showRom(ok, text) {
  $('rom-drop').hidden = ok; $('rom-ok').hidden = !ok;
  if (ok) $('rom-ok-text').textContent = text || 'Super Mario 64 (USA)';
}
async function acceptRomFile(file) {
  $('rom-error').hidden = true;
  if (!file) return;
  if (file.size > 64 * 1024 * 1024) { $('rom-error').hidden = false; $('rom-error').textContent = 'That file is far too big for an N64 ROM.'; return; }
  const res = await checkRom(new Uint8Array(await file.arrayBuffer()));
  if (!res.ok) { $('rom-error').hidden = false; $('rom-error').textContent = res.message; return; }
  state.rom = res.bytes;
  const stored = await storeRom(res.bytes);
  showRom(true, res.message);
  if (!stored) $('rom-ok').querySelector('span').textContent = 'Could not remember it in this browser (private mode?)';
}
const drop = $('rom-drop');
drop.addEventListener('click', () => $('rom-file').click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('rom-file').click(); } });
$('rom-file').addEventListener('change', (e) => acceptRomFile(e.target.files[0]));
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); acceptRomFile(e.dataTransfer.files[0]); });
// dropping anywhere on the page also works
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0] && !state.rom) acceptRomFile(e.dataTransfer.files[0]); });
$('rom-forget').addEventListener('click', async () => { await forgetRom(); state.rom = null; showRom(false); });
loadStoredRom().then((b) => { if (b) { state.rom = b; showRom(true); } });

// ------------------------------------------------------------------ steps UI
const N64_STEP = { id: 'n64', label: 'Building the N64 level and ROM' };
function initSteps(list) {
  const ol = $('steps'); ol.innerHTML = ''; ol.hidden = false;
  for (const s of list) {
    const li = document.createElement('li'); li.dataset.step = s.id;
    li.innerHTML = '<span class="ic"></span><div><span class="t"></span><small></small><div class="bar"><i></i></div></div>';
    li.querySelector('.t').textContent = s.label;
    ol.appendChild(li);
  }
}
function stepUpdate(id, fraction, message, status) {
  const li = $('steps').querySelector(`li[data-step="${id}"]`);
  if (!li) return;
  li.className = status || (fraction >= 1 ? 'done' : 'run');
  if (message != null) li.querySelector('small').textContent = message;
  li.querySelector('.bar i').style.width = Math.round(Math.max(0, Math.min(1, fraction || 0)) * 100) + '%';
  li.querySelector('.bar').hidden = li.className === 'done';
}
function failRunning(msg) {
  for (const li of $('steps').querySelectorAll('li.run')) { li.className = 'fail'; li.querySelector('small').textContent = msg; }
}

// ------------------------------------------------------------------ scene + generate
const platform = browserPlatform();
function sceneKeyNow() { const b = bboxObj(); return [b.south, b.west, b.north, b.east].map((v) => v.toFixed(7)).join(','); }

async function getScene() {
  const key = sceneKeyNow();
  if (state.scene && state.sceneKey === key) {
    for (const s of STEPS) stepUpdate(s.id, 1, 'ready');
    return state.scene;
  }
  const scene = await buildScene({ bbox: bboxObj(), name: $('opt-name').value || 'Earth 64', platform, options: { scale: state.scale } },
    (p) => stepUpdate(p.step, p.fraction, p.message));
  state.scene = scene; state.sceneKey = key;
  return scene;
}
function sceneForGeneration(scene) {
  const sz = scene.sizeMeters;
  return {
    ...scene,
    name: ($('opt-name').value || scene.name || 'Earth 64').slice(0, 31),
    metersPerUnit: chooseMetersPerUnit(sz, state.scale),
    carSpots: $('opt-cars').checked ? scene.carSpots : [],
  };
}
function setBusy(b) {
  state.busy = b;
  $('btn-generate').textContent = b ? 'Working…' : 'Generate ROM';
  updateArea();
}
function showError(e) {
  console.error(e);
  $('error').hidden = false;
  $('error').classList.add('bad');
  $('error').textContent = (e && e.message) || String(e);
}
function slug(s) { return (s || 'earth64').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_').slice(0, 40) || 'earth64'; }

$('btn-generate').addEventListener('click', async () => {
  if (state.busy) return;
  $('error').hidden = true; $('result').hidden = true;
  if (!state.rom) {
    $('rom-error').hidden = false; $('rom-error').textContent = 'Add your Super Mario 64 (USA) ROM first.';
    $('rom-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  setBusy(true);
  initSteps([...STEPS, N64_STEP]);
  try {
    const scene = await getScene();
    const gen = await loadGenerator();
    stepUpdate('n64', 0, gen.stub ? 'level compiler not installed (test stub)' : 'starting');
    const name = $('opt-name').value || scene.name, music = Number($('opt-music').value) || 0;
    // top-level fields per docs/FORMAT_NOTES.md; `env` is what the level compiler reads today
    const opts = { name, music, cars: $('opt-cars').checked, coins: $('opt-coins').checked, env: { name, music } };
    const onProgress = (p, msg) => {
      if (typeof p === 'number') stepUpdate('n64', p, msg);
      else if (typeof p === 'string') stepUpdate('n64', 0.5, p);
      else if (p) stepUpdate('n64', p.fraction ?? p.progress ?? 0.5, p.message ?? p.label ?? p.step);
    };
    const res = await gen.generateRom(sceneForGeneration(scene), new Uint8Array(state.rom), opts, onProgress);
    stepUpdate('n64', 1, gen.stub ? 'stub: ROM unchanged' : 'done');
    showResult(res, opts, gen.stub);
  } catch (e) {
    failRunning('failed');
    showError(e);
  } finally { setBusy(false); }
});

function showResult(res, opts, stub) {
  for (const u of state.urls) URL.revokeObjectURL(u);
  state.urls = [];
  const name = slug(opts.name);
  const romUrl = URL.createObjectURL(new Blob([res.rom], { type: 'application/octet-stream' }));
  state.urls.push(romUrl);
  $('dl-rom').href = romUrl; $('dl-rom').download = `${name}.z64`;
  if (res.bps && res.bps.length) {
    const bpsUrl = URL.createObjectURL(new Blob([res.bps], { type: 'application/octet-stream' }));
    state.urls.push(bpsUrl);
    $('dl-bps').href = bpsUrl; $('dl-bps').download = `${name}.bps`; $('dl-bps').hidden = false;
  } else $('dl-bps').hidden = true;
  const sc = state.scene;
  const bits = [`${(res.rom.length / 1048576).toFixed(0)} MB`];
  if (sc) bits.push(`${sc.buildings.length} buildings`, `${sc.trees.length} trees`);
  if (res.stats) {
    if (res.stats.triangles) bits.push(`${res.stats.triangles} triangles`);
    if (res.stats.imageBytes || res.stats.blobBytes) bits.push(`level ${((res.stats.imageBytes || res.stats.blobBytes) / 1048576).toFixed(1)} MB`);
  }
  $('result-stats').textContent = bits.join(' · ');
  $('result-title').textContent = stub ? 'Test run finished' : 'Your level is ready';
  const w = $('result-warning');
  const notes = (sc && sc.meta && sc.meta.notes) || [];
  const msgs = [...notes];
  if (stub) msgs.unshift('The level compiler (web/js/n64) is not part of this build yet, so this download is your unchanged ROM.');
  if (res.stats && Array.isArray(res.stats.warnings)) msgs.push(...res.stats.warnings);
  w.hidden = !msgs.length; w.textContent = msgs.join(' ');
  $('result').hidden = false;
  $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ------------------------------------------------------------------ 3D preview
let preview = null;
$('btn-preview').addEventListener('click', async () => {
  if (state.busy) return;
  $('error').hidden = true;
  setBusy(true);
  initSteps(STEPS);
  try {
    const scene = await getScene();
    const { Preview } = await import('./preview.js');
    $('preview').hidden = false;
    if (!preview) preview = new Preview($('preview-canvas'));
    const sc = sceneForGeneration(scene);
    preview.show(sc);
    $('preview-title').textContent = sc.name;
    $('preview-info').textContent = `${Math.round(sc.sizeMeters.w)} × ${Math.round(sc.sizeMeters.h)} m · ${sc.buildings.length} buildings · ${sc.roads.length} roads · ${sc.trees.length} trees · relief ${sc.meta.elevation.relief.toFixed(0)} m`;
  } catch (e) { failRunning('failed'); showError(e); } finally { setBusy(false); }
});
// ------------------------------------------------------------------ editable export (Blender + Fast64; no ROM needed)
const EXPORT_STEP = { id: 'export', label: 'Building the editable level (Blender + Fast64)' };
$('btn-export').addEventListener('click', async () => {
  if (state.busy) return;
  $('error').hidden = true; $('export-result').hidden = true;
  setBusy(true);
  initSteps([...STEPS, EXPORT_STEP]);
  try {
    const scene = await getScene();
    stepUpdate('export', 0, 'starting');
    const { exportEditable } = await import('./n64/export/index.js');
    const name = $('opt-name').value || scene.name, music = Number($('opt-music').value) || 0;
    const opts = { name, music, cars: $('opt-cars').checked, coins: $('opt-coins').checked };
    const res = await exportEditable(sceneForGeneration(scene), opts, (p) => stepUpdate('export', p.fraction ?? 0.5, p.message));
    stepUpdate('export', 1, 'done');
    showExport(res);
  } catch (e) {
    failRunning('failed');
    showError(e);
  } finally { setBusy(false); }
});

function showExport(res) {
  if (state.exportUrl) URL.revokeObjectURL(state.exportUrl);
  state.exportUrl = URL.createObjectURL(new Blob([res.zip], { type: 'application/zip' }));
  $('dl-export').href = state.exportUrl; $('dl-export').download = `${res.folder}.zip`;
  const s = res.stats;
  $('export-stats').textContent = [`${(res.zip.length / 1048576).toFixed(1)} MB`, `${s.meshes} meshes`, `${s.triangles} triangles`, `${s.textures} textures`, `${s.objects} objects`].join(' · ');
  const w = $('export-warning');
  w.hidden = !res.warnings.length; w.textContent = res.warnings.join(' ');
  $('export-result').hidden = false;
  $('export-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closePreview() { $('preview').hidden = true; }
$('preview-close').addEventListener('click', closePreview);

// ------------------------------------------------------------------ phone bottom sheet
$('panel-handle').addEventListener('click', () => $('panel').classList.toggle('expanded'));

// ------------------------------------------------------------------ start
if (saved.view) map.setView(saved.view.c, saved.view.z); else map.fitBounds(bounds, { padding: [60, 60], maxZoom: 19 });
setBounds(bounds, { fromUser: false });
map.on('moveend', () => { saved.view = { c: map.getCenter(), z: map.getZoom() }; persist(); });

// test / console hooks
window.earth64 = { map, state, setBounds: (b) => setBounds(b), getScene, bbox: bboxObj };
