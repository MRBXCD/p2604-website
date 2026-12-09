// CrashRecast project page: interactive 4D Gaussian-splat viewer (ES module).
//
// Data: static/data/scenes.json. `cars` holds the two vehicle splats, each in its own frame (x forward, y left, z up,
// origin at the centre of the vehicle's box); every scene has a street splat and two `actors`, each a car plus a pose
// track (`poses` = [x, y, z, yaw] at `track.hz` poses per second starting at `track.start` seconds, the last pose at
// first contact, t = 0). Coordinates are metric, z up, origin at the impact point. Splat files are SPZ, fetched as
// bytes and handed to Spark with an explicit file type, so the URL may end in anything.
//
// Nothing heavy happens on page load: the viewer shows the scene's poster and a "Load" button. three.js and Spark
// (vendored under static/js/vendor, resolved through the import map in index.html) are imported the first time a
// visitor loads a scene; after that first click, selecting another scene loads it directly. Switching scenes disposes
// the previous meshes. Rendering pauses while the viewer is off-screen or the tab is hidden.
//
// Mounts on #vx wherever it is in the document. With data-chips="hidden" on #vx no scene chips are drawn (an external
// picker drives the viewer through window.CrashRecastViewer instead). Public API:
//   window.CrashRecastViewer = { ready, scenes(), current(), select(slug) }
//     ready      Promise resolving with [{slug, name}] once scenes.json is read (an empty list if it is missing)
//     scenes()   [{slug, name}] in display order
//     current()  slug of the selected scene (null before ready)
//     select(s)  same as clicking that scene's chip; returns false for an unknown slug, true otherwise
//   document events: 'crashrecast:ready' (detail {scenes}) and 'crashrecast:scene' (detail {slug}) on every change of
//   the selected scene, including the initial one.

const SCENES_URL = 'static/data/scenes.json';
const MAX_DPR = 1.75;             // cap the device pixel ratio so laptops and phones stay smooth
const DEFAULT_SKY = ['#9db7d6', '#e9eef2'];
const FLOOR_Z = 0.3;              // in the orbit views the camera never goes below this height (metres above the impact point)
const TWEEN_MS = 1100;
const HOLD_S = 1.2;               // pause at first contact before the loop restarts
const MAX_ZOOM_OUT = 30;          // metres; far and high views of these reconstructions break down
// chase camera, in the followed vehicle's frame (x forward, y left, z up, metres from the centre of its box)
const CHASE = { position: [-8.5, 0, 2.3], target: [5, 0, 0.1], fov: 60 };

const root = document.getElementById('vx');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------- public API (defined before anything can fail) ----------------
let resolveReady;
const readyPromise = new Promise(r => { resolveReady = r; });
let scenes = [];
let current = null;     // selected scene
const publicList = () => scenes.map(s => ({ slug: s.slug, name: s.name }));
window.CrashRecastViewer = {
  ready: readyPromise,
  scenes: publicList,
  current: () => (current ? current.slug : null),
  select(slug) {
    const s = scenes.find(x => x.slug === slug);
    if (!s || !ui) return false;
    selectScene(s);
    return true;
  },
};
function emit(name, detail) {
  try { document.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { /* very old browser */ }
}

if (root) init().catch(() => { showSoon(); finishReady(); });
else finishReady();
let readyDone = false;
function finishReady() {
  if (readyDone) return;
  readyDone = true;
  resolveReady(publicList());
  emit('crashrecast:ready', { scenes: publicList() });
}

// ---------------- helpers ----------------
const okUrl = u => typeof u === 'string' && u.length > 0 && !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//');
const okVec = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const okPose = p => Array.isArray(p) && p.length === 4 && p.every(Number.isFinite);
const okColor = c => typeof c === 'string' && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c);
const fmtMB = b => (b >= 1e7 ? Math.round(b / 1e6) : (b / 1e6).toFixed(1)) + ' MB';
const fmtCount = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' million' : Math.round(n / 1e3) + ' thousand');
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}
function icon(id) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ic'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use'); use.setAttribute('href', '#i-' + id);
  svg.append(use);
  return svg;
}
// small filled icons drawn here, so the viewer does not depend on the page's sprite for them
const PATHS = { play: 'M8 5.5v13l11-6.5z', pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' };
function solidIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ic solid'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path'); p.setAttribute('d', PATHS[name]);
  svg.append(p);
  return svg;
}
function hasWebGL2() {
  try { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); if (gl) { const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } return !!gl; } catch (e) { return false; }
}
// Fetch a file as bytes, reporting the bytes received so far.
async function fetchBytes(url, onBytes, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  if (!r.body || !r.body.getReader) { const b = new Uint8Array(await r.arrayBuffer()); onBytes(b.length); return b; }
  const reader = r.body.getReader();
  const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onBytes(got);
  }
  const out = new Uint8Array(got); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Keep only well-formed scenes; views without valid vectors and actors without a usable track are dropped.
function cleanCars(data) {
  const cars = {};
  const src = data && data.cars && typeof data.cars === 'object' ? data.cars : {};
  for (const [id, c] of Object.entries(src)) {
    if (!c || !okUrl(c.splat)) continue;
    cars[id] = { id, splat: c.splat, bytes: Number(c.bytes) > 0 ? Number(c.bytes) : 0,
      size: okVec(c.size) ? c.size : [4.6, 1.9, 1.5] };
  }
  return cars;
}
function cleanScenes(data, cars) {
  if (!data || !Array.isArray(data.scenes)) return [];
  return data.scenes.filter(s => s && typeof s.slug === 'string' && typeof s.name === 'string' && okUrl(s.splat)).map(s => {
    const tr = s.track || {};
    const hz = Number(tr.hz) > 0 ? Number(tr.hz) : 10;
    const actors = (Array.isArray(s.actors) ? s.actors : []).filter(a => a && cars[a.car] && Array.isArray(a.poses) && a.poses.length >= 2 && a.poses.every(okPose))
      .map((a, i) => ({ id: typeof a.id === 'string' ? a.id : 'v' + i, label: typeof a.label === 'string' ? a.label : 'Vehicle ' + (i + 1), car: cars[a.car], poses: a.poses }));
    const n = actors.length ? Math.min(...actors.map(a => a.poses.length)) : 0;
    const views = (Array.isArray(s.views) ? s.views : []).filter(v => v && okVec(v.position) && okVec(v.target)).map((v, i) => ({
      id: typeof v.id === 'string' ? v.id : 'view' + i,
      label: typeof v.label === 'string' && v.label ? v.label : 'View ' + (i + 1),
      position: v.position, target: v.target,
      fov: Number(v.fov) > 5 && Number(v.fov) < 120 ? Number(v.fov) : 60,
    }));
    return {
      slug: s.slug,
      name: s.name,
      splat: s.splat,
      poster: okUrl(s.poster) ? s.poster : null,
      bytes: Number(s.bytes) > 0 ? Number(s.bytes) : 0,
      gaussians: Number(s.gaussians) > 0 ? Number(s.gaussians) : 0,
      bounds: s.bounds && okVec(s.bounds.min) && okVec(s.bounds.max) ? s.bounds : { min: [-60, -60, -5], max: [60, 60, 30] },
      views,
      actors: n >= 2 ? actors : [],
      track: { hz, start: Number.isFinite(Number(tr.start)) ? Number(tr.start) : -(n - 1) / hz, frames: n },
      defaultView: typeof s.default_view === 'string' ? s.default_view : null,
      sky: Array.isArray(s.sky) && s.sky.length === 2 && s.sky.every(okColor) ? s.sky : DEFAULT_SKY,
    };
  });
}

// ---------------- state ----------------
let ui = null;          // DOM references
let engine = null;      // three.js / Spark objects, created on the first load
let meshes = { splat: null, actors: [], slug: null };
let loadToken = 0;      // increases on every scene switch, so stale loads are discarded
let abortCtl = null;
let interacted = false; // first user interaction hides the hint
let optedIn = false;    // the visitor clicked Load once: later scene changes load directly
const carBytes = {};    // car id -> Uint8Array (the two car files are shared by all scenes)
// playback: t in [start, 0] seconds relative to first contact; after reaching 0 it holds HOLD_S, then loops
const play = { t: 0, hold: 0, playing: false, speed: 1, scrubbing: false, wasPlaying: false };
let follow = null;      // { i: actor index, pos: THREE.Vector3, yaw } while a follow view is active
let activeView = null;  // id of the highlighted view button

function showSoon() {
  const s = document.getElementById('vx-soon');
  if (s) s.hidden = false;
}

async function init() {
  let data = null;
  try {
    const r = await fetch(SCENES_URL, { cache: 'no-cache' });
    if (r.ok) data = await r.json();
  } catch (e) { data = null; }
  const cars = cleanCars(data);
  scenes = cleanScenes(data, cars);
  if (!scenes.length) { showSoon(); finishReady(); return; }
  const soon = document.getElementById('vx-soon');
  if (soon) soon.hidden = true;
  buildUI();
  selectScene(scenes[0], true);
  finishReady();                                   // 'crashrecast:ready' first, then the initial scene event
  emit('crashrecast:scene', { slug: current.slug });
}

function buildUI() {
  const chipsHidden = root.dataset.chips === 'hidden';
  let chips = document.getElementById('vx-chips');
  if (chips && chipsHidden) chips.hidden = true;
  if (!chipsHidden) {
    if (!chips) { chips = el('div', 'chips'); chips.id = 'vx-chips'; chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Scene'); root.prepend(chips); }
    // two scenes can share a city name: number the chips of such scenes so they stay distinguishable
    const count = {}, seen = {};
    scenes.forEach(s => { count[s.name] = (count[s.name] || 0) + 1; });
    for (const s of scenes) {
      seen[s.name] = (seen[s.name] || 0) + 1;
      const b = el('button', 'chip', count[s.name] > 1 ? s.name + ' (' + seen[s.name] + ')' : s.name);
      b.type = 'button'; b.dataset.slug = s.slug; b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => selectScene(s));
      chips.append(b);
    }
  }

  const stage = el('div', 'vx-stage');
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', '4D scene viewer');
  const poster = el('img', 'vx-poster');
  poster.alt = ''; poster.decoding = 'async'; poster.loading = 'lazy';
  poster.addEventListener('error', () => { poster.hidden = true; });
  const canvas = el('canvas', 'vx-canvas');
  canvas.hidden = true;
  canvas.setAttribute('aria-label', 'Interactive view of the reconstructed street with both vehicles driving to the crash. Drag to orbit, scroll to zoom, right-drag to pan.');

  const gate = el('div', 'vx-gate');
  const load = el('button', 'vx-load');
  load.type = 'button';
  load.append(icon('cube'), el('span', 'vx-load-l', 'Load 4D scene'));
  const sub = el('p', 'vx-sub');
  const progress = el('div', 'vx-progress'); progress.hidden = true;
  progress.setAttribute('role', 'progressbar'); progress.setAttribute('aria-valuemin', '0'); progress.setAttribute('aria-valuemax', '100');
  const bar = el('i'); progress.append(bar);
  const msg = el('div', 'vx-msg'); msg.hidden = true; msg.setAttribute('role', 'alert');
  gate.append(load, progress, sub, msg);

  const tag = el('div', 'vx-tag'); tag.hidden = true;
  const hint = el('div', 'vx-hint', 'Drag to orbit · scroll to zoom · right-drag to pan');
  hint.hidden = true;
  if (window.matchMedia('(pointer: coarse)').matches) hint.textContent = 'Drag to orbit · pinch to zoom · two-finger pan';
  const tools = el('div', 'vx-tools'); tools.hidden = true;
  const reset = el('button', 'vx-tool'); reset.type = 'button'; reset.title = 'Reset view'; reset.setAttribute('aria-label', 'Reset view'); reset.append(icon('reset'));
  const full = el('button', 'vx-tool'); full.type = 'button'; full.title = 'Full screen'; full.setAttribute('aria-label', 'Full screen'); full.append(icon('expand'));
  const canFull = !!(stage.requestFullscreen || stage.webkitRequestFullscreen);
  full.hidden = !canFull;
  tools.append(reset, full);

  // timeline, overlaid on the bottom of the stage so it stays available in full screen
  const time = el('div', 'vx-time'); time.hidden = true;
  time.setAttribute('role', 'group'); time.setAttribute('aria-label', 'Playback');
  const pp = el('button', 'vx-pp'); pp.type = 'button';
  const scrub = document.createElement('input');
  scrub.type = 'range'; scrub.className = 'vx-scrub'; scrub.min = '0'; scrub.max = '1000'; scrub.step = '1'; scrub.value = '1000';
  scrub.setAttribute('aria-label', 'Time before impact');
  const clock = el('span', 'vx-clock'); clock.setAttribute('aria-live', 'off');
  const speed = el('button', 'vx-speed', '1×'); speed.type = 'button'; speed.title = 'Playback speed'; speed.setAttribute('aria-label', 'Playback speed: normal');
  time.append(pp, scrub, clock, speed);
  stage.append(poster, canvas, gate, tag, hint, tools, time);

  const barRow = el('div', 'vx-bar');
  const views = el('div', 'vx-views'); views.setAttribute('role', 'group'); views.setAttribute('aria-label', 'Viewpoints');
  barRow.append(views);

  root.append(stage, barRow);
  ui = { chips, stage, poster, canvas, gate, load, sub, progress, bar, msg, tag, hint, tools, reset, full, views, time, pp, scrub, clock, speed };
  setPlayIcon();

  load.addEventListener('click', () => { optedIn = true; loadScene(current); });
  reset.addEventListener('click', () => { markInteracted(); if (current) showView(defaultViewOf(current)); });
  full.addEventListener('click', toggleFullscreen);
  pp.addEventListener('click', () => { markInteracted(); togglePlay(); });
  speed.addEventListener('click', () => {
    play.speed = play.speed === 1 ? 0.5 : 1;
    speed.textContent = play.speed === 1 ? '1×' : '½×';
    speed.setAttribute('aria-label', 'Playback speed: ' + (play.speed === 1 ? 'normal' : 'half'));
  });
  const startScrub = () => { if (!play.scrubbing) { play.scrubbing = true; play.wasPlaying = play.playing; } };
  const endScrub = () => { if (play.scrubbing) { play.scrubbing = false; play.hold = 0; } };
  scrub.addEventListener('pointerdown', startScrub);
  scrub.addEventListener('pointerup', endScrub);
  scrub.addEventListener('pointercancel', endScrub);
  scrub.addEventListener('blur', endScrub);
  scrub.addEventListener('input', () => {
    markInteracted();
    const tr = current && current.track;
    if (!tr) return;
    play.t = tr.start * (1 - Number(scrub.value) / 1000);
    play.hold = 0;
    updateClock();
    if (!play.playing) applyPoses();
  });
  scrub.addEventListener('change', endScrub);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  document.addEventListener('visibilitychange', updateLoop);
  new IntersectionObserver(entries => { ui.visible = entries[0].isIntersecting; updateLoop(); }, { threshold: 0 }).observe(stage);
}

function selectScene(scene, quiet) {
  if (scene === current) return;
  current = scene;
  loadToken++;
  if (abortCtl) { abortCtl.abort(); abortCtl = null; }
  unloadMeshes();
  if (ui.chips) for (const b of ui.chips.children) b.setAttribute('aria-pressed', String(b.dataset.slug === scene.slug));

  // back to the poster + gate for the new scene
  ui.stage.style.background = `linear-gradient(${scene.sky[0]}, ${scene.sky[1]})`;
  ui.poster.hidden = !scene.poster;
  if (scene.poster) { ui.poster.src = scene.poster; ui.poster.alt = 'Preview of the 4D scene, ' + scene.name; }
  ui.canvas.hidden = true;
  ui.gate.hidden = false;
  ui.load.hidden = false;
  const total = sceneBytes(scene);
  ui.load.querySelector('.vx-load-l').textContent = 'Load 4D scene' + (total ? ' (≈' + fmtMB(total) + ')' : '');
  ui.sub.textContent = scene.name + (scene.gaussians ? ' · ' + fmtCount(scene.gaussians) + ' Gaussians' : '');
  ui.sub.hidden = false;
  ui.progress.hidden = true;
  ui.msg.hidden = true;
  ui.tag.hidden = true;
  ui.hint.hidden = true;
  ui.tools.hidden = true;
  ui.time.hidden = true;
  follow = null;

  // viewpoints (enabled once the scene is loaded): the scene's orbit presets, then one follow view per vehicle
  const buttons = scene.views.map(v => viewButton(v.id, v.label, v.label));
  scene.actors.forEach((a, i) => buttons.push(viewButton('follow-' + a.id, 'Follow ' + a.label.replace(/^Vehicle /, ''), 'Follow ' + a.label + ' (camera rides along)', i)));
  ui.views.replaceChildren(...buttons);
  if (!quiet) emit('crashrecast:scene', { slug: scene.slug });
  updateLoop();
  if (optedIn) loadScene(scene);
}

function viewButton(id, label, title, actorIndex) {
  const b = el('button', 'vx-view' + (actorIndex !== undefined ? ' vx-follow' : ''), label);
  b.type = 'button'; b.disabled = true; b.dataset.view = id; b.setAttribute('aria-pressed', 'false');
  if (title !== label) b.title = title;
  b.addEventListener('click', () => { markInteracted(); showView(id); });
  return b;
}

// bytes still to download for a scene (cars already in memory are free)
function sceneBytes(scene) {
  const cars = new Set(scene.actors.map(a => a.car));
  let n = scene.bytes;
  for (const c of cars) if (!carBytes[c.id]) n += c.bytes;
  return n;
}

function setProgress(fraction, text) {
  ui.progress.hidden = false;
  const pct = Math.round(100 * fraction);
  ui.bar.style.width = pct + '%';
  ui.progress.setAttribute('aria-valuenow', String(pct));
  ui.sub.textContent = text;
}

function showError(text, retry) {
  ui.gate.hidden = false;
  ui.load.hidden = true;
  ui.progress.hidden = true;
  ui.sub.hidden = true;
  ui.msg.replaceChildren(document.createTextNode(text));
  if (retry) {
    const b = el('button', '', 'Try again');
    b.type = 'button';
    b.addEventListener('click', () => { ui.sub.hidden = false; ui.load.hidden = false; ui.msg.hidden = true; loadScene(current); });
    ui.msg.append(el('br'), b);
  }
  ui.msg.hidden = false;
}

// ---------------- loading ----------------
async function loadScene(scene) {
  if (!scene || meshes.slug === scene.slug) return; // already shown
  const token = ++loadToken;
  unloadMeshes();
  ui.load.hidden = true;
  ui.msg.hidden = true;
  if (!hasWebGL2()) {
    showError('This browser cannot show the 4D scenes: it does not support WebGL 2. The crash videos show the same streets.', false);
    return;
  }
  try {
    setProgress(0, 'Loading the viewer…');
    if (!engine) engine = await createEngine();
    if (token !== loadToken) return;

    abortCtl = new AbortController();
    const signal = abortCtl.signal;
    // one progress bar over the street and any car files not yet in memory
    const needCars = [...new Set(scene.actors.map(a => a.car))].filter(c => !carBytes[c.id]);
    const total = scene.bytes + needCars.reduce((s, c) => s + c.bytes, 0);
    let done = 0;
    const report = got => { if (total) setProgress(Math.min(1, (done + got) / total), 'Downloading ' + scene.name + '… ' + Math.round(100 * Math.min(1, (done + got) / total)) + '%'); };
    const bytes = await fetchBytes(scene.splat, report, signal);
    if (token !== loadToken) return;
    done += scene.bytes || bytes.length;
    let carsOk = true;
    try {
      for (const c of needCars) {
        const b = await fetchBytes(c.splat, report, signal);
        if (token !== loadToken) return;
        carBytes[c.id] = b; done += c.bytes || b.length;
      }
    } catch (err) {
      if (token !== loadToken || (err && err.name === 'AbortError')) throw err;
      carsOk = false; // the street alone is still worth showing
    }
    setProgress(1, 'Preparing the Gaussians…');
    const mesh = new engine.SplatMesh({ fileBytes: bytes, fileType: 'spz' });
    const actorMeshes = carsOk ? scene.actors.map(a => new engine.SplatMesh({ fileBytes: carBytes[a.car.id].slice(), fileType: 'spz' })) : [];
    await Promise.all([mesh.initialized, ...actorMeshes.map(m => m.initialized)]);
    if (token !== loadToken) { mesh.dispose(); actorMeshes.forEach(m => m.dispose()); return; }
    engine.world.add(mesh, ...actorMeshes);
    meshes = { splat: mesh, actors: actorMeshes, slug: scene.slug };

    applyScene(scene);
    ui.gate.hidden = true;
    ui.poster.hidden = true;
    ui.canvas.hidden = false;
    ui.tools.hidden = false;
    ui.tag.textContent = scene.name + (carsOk || !scene.actors.length ? '' : ' · vehicles unavailable');
    ui.tag.hidden = false;
    ui.hint.hidden = false;
    ui.hint.classList.toggle('gone', interacted);
    const has4D = actorMeshes.length > 0;
    ui.time.hidden = !has4D;
    for (const b of ui.views.children) { b.disabled = false; if (b.classList.contains('vx-follow')) b.hidden = !has4D; }
    engine.resize();
    updateLoop();
  } catch (err) {
    if (token !== loadToken || (err && err.name === 'AbortError')) return;
    unloadMeshes();
    ui.canvas.hidden = true;
    ui.poster.hidden = !(ui.poster.complete && ui.poster.naturalWidth > 0); // never show a broken poster
    const why = err && /^HTTP \d+$/.test(err.message) ? ' (' + err.message + ')' : '';
    showError('The 4D scene could not be loaded' + why + '.', true);
  } finally {
    if (token === loadToken) abortCtl = null;
  }
}

function unloadMeshes() {
  for (const m of [meshes.splat, ...meshes.actors]) {
    if (!m) continue;
    if (m.parent) m.parent.remove(m);
    try { m.dispose(); } catch (e) { /* already released */ }
  }
  meshes = { splat: null, actors: [], slug: null };
  follow = null;
  if (engine) engine.tween = null;
  updateLoop();
}

// ---------------- three.js + Spark ----------------
async function createEngine() {
  const [THREE, { OrbitControls }, { SparkRenderer, SplatMesh }] = await Promise.all([
    import('three'),
    import('three/addons/controls/OrbitControls.js'),
    import('@sparkjsdev/spark'),
  ]);
  const canvas = ui.canvas;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 3000);
  const spark = new SparkRenderer({ renderer });
  scene.add(spark);
  // The data are z-up; rotating the group by -90 degrees about x makes them y-up for three.js:
  // data (x, y, z) -> three.js (x, z, -y). T() applies the same mapping to camera positions and targets; a heading
  // (yaw about data +z) is the same angle about three.js +y.
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  scene.add(world);
  const T = v => new THREE.Vector3(v[0], v[2], -v[1]);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;
  controls.screenSpacePanning = false;    // pan along the ground, not the screen plane
  controls.minDistance = 1;
  controls.maxPolarAngle = Math.PI * 0.53; // a little above the horizon at most; the floor keeps the camera above ground
  controls.addEventListener('start', markInteracted);

  // background: vertical sky gradient drawn into a tiny texture
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = 2; skyCanvas.height = 256;
  const skyTex = new THREE.CanvasTexture(skyCanvas);
  skyTex.colorSpace = THREE.SRGBColorSpace;
  scene.background = skyTex;

  function resize() {
    const r = ui.stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(() => { resize(); }).observe(ui.stage);

  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    renderer.setAnimationLoop(null);
    showError('The 4D view was interrupted by the browser.', true);
    ui.canvas.hidden = true;
  });

  return { THREE, renderer, scene, camera, controls, spark, world, T, SplatMesh, skyCanvas, skyTex, resize, tween: null,
    floorY: FLOOR_Z, maxTargetRadius: Infinity, last: 0, up: new THREE.Vector3(0, 1, 0), q: new THREE.Quaternion(), v: new THREE.Vector3() };
}

// Set sky, limits, the playback state and the first viewpoint for a freshly loaded scene.
function applyScene(scene) {
  const { controls, skyCanvas, skyTex, T } = engine;
  const g = skyCanvas.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, skyCanvas.height);
  grad.addColorStop(0, scene.sky[0]); grad.addColorStop(1, scene.sky[1]);
  g.fillStyle = grad; g.fillRect(0, 0, skyCanvas.width, skyCanvas.height);
  skyTex.needsUpdate = true;

  // limits: the orbit target stays within the scene's footprint (plus a margin); the camera stays close and above
  // the ground
  const { min, max } = scene.bounds;
  const center = T([(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, 0]);
  const halfDiag = Math.hypot(max[0] - min[0], max[1] - min[1]) / 2;
  controls.cursor.copy(center);
  engine.maxTargetRadius = halfDiag + 10;
  controls.maxTargetRadius = engine.maxTargetRadius;
  controls.maxDistance = MAX_ZOOM_OUT;
  const lowest = scene.views.reduce((m, v) => Math.min(m, v.position[2]), Infinity);
  engine.floorY = Math.min(FLOOR_Z, Number.isFinite(lowest) ? lowest - 0.2 : FLOOR_Z);

  // playback: autoplay from the start of the track; reduced motion: paused at first contact
  const tr = scene.track;
  play.hold = 0;
  play.scrubbing = false;
  if (reduceMotion) { play.t = 0; play.playing = false; } else { play.t = tr.start; play.playing = scene.actors.length > 0; }
  setPlayIcon();
  applyPoses();
  updateClock();
  showView(defaultViewOf(scene), true);
}

function defaultViewOf(scene) {
  const ids = scene.views.map(v => v.id).concat(scene.actors.map(a => 'follow-' + a.id));
  if (scene.defaultView && ids.includes(scene.defaultView) && (meshes.actors.length || !scene.defaultView.startsWith('follow-'))) return scene.defaultView;
  return scene.views.length ? scene.views[0].id : (ids[0] || null);
}

// ---------------- playback ----------------
// pose of actor i at time t: [x, y, z, yaw] in the data frame (linear in position, shortest-arc in heading)
function poseAt(scene, i, t) {
  const tr = scene.track, P = scene.actors[i].poses;
  const f = Math.min(tr.frames - 1, Math.max(0, (t - tr.start) * tr.hz));
  const k = Math.min(tr.frames - 2, Math.floor(f)), u = f - k;
  const a = P[k], b = P[k + 1];
  let dy = b[3] - a[3];
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + dy * u];
}

function applyPoses() {
  if (!engine || !current) return;
  meshes.actors.forEach((m, i) => {
    const p = poseAt(current, i, play.t);
    m.position.set(p[0], p[1], p[2]);       // inside the z-up world group
    m.rotation.set(0, 0, p[3]);
  });
}

function advance(dt) {
  const tr = current && current.track;
  if (!tr || !meshes.actors.length || !play.playing || play.scrubbing) return;
  if (play.t >= 0) {
    play.hold += dt;
    if (play.hold >= HOLD_S) { play.t = tr.start; play.hold = 0; }
  } else {
    play.t = Math.min(0, play.t + dt * play.speed);
  }
  applyPoses();
  updateClock();
}

function togglePlay() {
  if (!current || !meshes.actors.length) return;
  if (!play.playing && play.t >= 0) { play.t = current.track.start; play.hold = 0; applyPoses(); }
  play.playing = !play.playing;
  setPlayIcon();
  updateClock();
}

function setPlayIcon() {
  if (!ui) return;
  ui.pp.replaceChildren(solidIcon(play.playing ? 'pause' : 'play'));
  ui.pp.title = play.playing ? 'Pause' : 'Play';
  ui.pp.setAttribute('aria-label', ui.pp.title);
}

let lastClock = '';
function updateClock() {
  if (!ui || !current) return;
  const t = play.t;
  const text = t > -0.05 ? 'Impact' : (-t).toFixed(1) + ' s before impact';
  if (text !== lastClock) { ui.clock.textContent = text; lastClock = text; }
  const v = String(Math.round(1000 * (1 - t / current.track.start)));
  if (!play.scrubbing && ui.scrub.value !== v) ui.scrub.value = v;
  ui.scrub.setAttribute('aria-valuetext', text);
  ui.clock.classList.toggle('hit', t > -0.05);
}

// ---------------- views ----------------
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// three.js position + heading of actor i now
function actorFrame(i) {
  const p = poseAt(current, i, play.t);
  return { pos: engine.T(p), yaw: p[3] };
}
// a point given in actor i's frame (x forward, y left, z up) -> three.js coordinates
function fromActor(i, local) {
  const { pos, yaw } = actorFrame(i);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return engine.T([local[0] * c - local[1] * s, local[0] * s + local[1] * c, local[2]]).add(pos);
}

function showView(id, instant) {
  if (!engine || !current || !id) return;
  const { camera, controls, T } = engine;
  activeView = id;
  for (const b of ui.views.children) b.setAttribute('aria-pressed', String(b.dataset.view === id));
  let to;
  if (id.startsWith('follow-')) {
    const i = current.actors.findIndex(a => 'follow-' + a.id === id);
    if (i < 0 || !meshes.actors.length) return;
    const f = actorFrame(i);
    follow = { i, pos: f.pos, yaw: f.yaw };
    controls.maxTargetRadius = Infinity;   // the followed car may drive outside the orbit footprint
    to = { follow: i, fov: CHASE.fov };
  } else {
    const v = current.views.find(x => x.id === id);
    if (!v) return;
    follow = null;
    controls.maxTargetRadius = engine.maxTargetRadius;
    to = { pos: T(v.position), target: T(v.target), fov: v.fov || 60 };
  }
  if (instant || reduceMotion) {
    const dest = resolveTo(to);
    camera.position.copy(dest.pos); controls.target.copy(dest.target);
    camera.fov = to.fov; camera.updateProjectionMatrix();
    controls.update();
    engine.tween = null;
    controls.enableDamping = true;
    return;
  }
  engine.tween = { t0: performance.now(), from: { pos: camera.position.clone(), target: controls.target.clone(), fov: camera.fov }, to };
  controls.enableDamping = false; // damping would fight the tween; restored when it ends
}
function resolveTo(to) {
  if (to.follow === undefined) return to;
  return { pos: fromActor(to.follow, CHASE.position), target: fromActor(to.follow, CHASE.target), fov: to.fov };
}

function markInteracted() {
  if (interacted) return;
  interacted = true;
  if (ui) ui.hint.classList.add('gone');
}

// A user drag during a tween cancels the tween (a follow view keeps following from wherever the camera is).
function cancelTween() {
  if (engine && engine.tween) { engine.tween = null; engine.controls.enableDamping = true; }
}

function frame(now) {
  const e = engine;
  const dt = e.last ? Math.min(0.1, (now - e.last) / 1000) : 1 / 60;
  e.last = now;
  advance(dt);
  if (e.tween) {
    const k = Math.min(1, (now - e.tween.t0) / TWEEN_MS), s = ease(k);
    const { from } = e.tween, to = resolveTo(e.tween.to);
    e.camera.position.lerpVectors(from.pos, to.pos, s);
    e.controls.target.lerpVectors(from.target, to.target, s);
    e.camera.fov = from.fov + (to.fov - from.fov) * s;
    e.camera.updateProjectionMatrix();
    if (k >= 1) { e.tween = null; e.controls.enableDamping = true; }
  }
  if (follow) {
    // carry the camera and its target along with the car: same offset in the car's frame as in the last frame
    const f = actorFrame(follow.i);
    if (!e.tween) {
      e.q.setFromAxisAngle(e.up, f.yaw - follow.yaw);
      for (const p of [e.camera.position, e.controls.target]) p.sub(follow.pos).applyQuaternion(e.q).add(f.pos);
    }
    follow.pos = f.pos; follow.yaw = f.yaw;
  }
  e.controls.update(dt);
  // keep the camera above the ground: the impact point's level in the orbit views, the followed car's wheels otherwise
  const floor = follow ? follow.pos.y - current.actors[follow.i].car.size[2] / 2 + 0.4 : e.floorY;
  if (e.camera.position.y < floor) e.camera.position.y = floor;
  e.renderer.render(e.scene, e.camera);
  if (captureWaiters.length) { const url = e.renderer.domElement.toDataURL('image/png'); captureWaiters.splice(0).forEach(r => r(url)); }
}
const captureWaiters = []; // used by the ?vxdebug test hook only

// Render only while there is something to show, the viewer is on screen and the tab is visible.
function updateLoop() {
  if (!engine) return;
  const run = !!meshes.splat && ui.visible !== false && !document.hidden && !ui.canvas.hidden;
  if (run === !!engine.running) return;
  engine.running = run;
  engine.last = 0;
  engine.renderer.setAnimationLoop(run ? frame : null);
}

async function toggleFullscreen() {
  markInteracted();
  const s = ui.stage;
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  try {
    if (fsEl) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else await (s.requestFullscreen || s.webkitRequestFullscreen).call(s);
  } catch (e) { /* refused: stay inline */ }
}
function onFullscreenChange() {
  const on = (document.fullscreenElement || document.webkitFullscreenElement) === ui.stage;
  ui.full.replaceChildren(icon(on ? 'shrink' : 'expand'));
  ui.full.title = on ? 'Exit full screen' : 'Full screen';
  ui.full.setAttribute('aria-label', ui.full.title);
  if (engine) engine.resize();
}

// pointer-down on the canvas cancels a running camera tween (the drag then takes over)
document.addEventListener('pointerdown', e => { if (ui && e.target === ui.canvas) cancelTween(); }, true);
document.addEventListener('wheel', e => { if (ui && e.target === ui.canvas) cancelTween(); }, { capture: true, passive: true });

// Test hook, only with ?vxdebug in the URL: exposes state and a few controls for automated checks.
if (new URLSearchParams(location.search).has('vxdebug')) {
  window.__vx = {
    state: () => ({
      scene: current && current.slug, loaded: meshes.slug, hasVehicles: meshes.actors.length > 0, actors: meshes.actors.length,
      running: !!(engine && engine.running), playing: play.playing, t: +play.t.toFixed(3), hold: +play.hold.toFixed(2), speed: play.speed,
      view: activeView, follow: follow ? current.actors[follow.i].id : null, optedIn,
      camera: engine ? engine.camera.position.toArray().map(x => +x.toFixed(2)) : null,
      target: engine ? engine.controls.target.toArray().map(x => +x.toFixed(2)) : null,
      cars: engine ? meshes.actors.map(m => [m.position.x, m.position.y, m.position.z, m.rotation.z].map(x => +x.toFixed(3))) : [],
      worldChildren: engine ? engine.world.children.length : 0,
      gl: engine ? Object.assign({}, engine.renderer.info.memory) : null,
      frames: engine ? engine.renderer.info.render.frame : 0,
      tweening: !!(engine && engine.tween),
    }),
    seek: t => { play.t = Math.max(current.track.start, Math.min(0, t)); play.hold = 0; applyPoses(); updateClock(); },
    pause: () => { if (play.playing) togglePlay(); },
    play: () => { if (!play.playing) togglePlay(); },
    view: id => showView(id, true),
    // place the camera directly (data frame: z up, metres); leaves any follow view
    setCam: (pos, target, fov) => {
      follow = null; engine.tween = null; activeView = null;
      engine.camera.position.copy(engine.T(pos)); engine.controls.target.copy(engine.T(target));
      engine.camera.fov = fov || 60; engine.camera.updateProjectionMatrix(); engine.controls.update();
    },
    showActor: (i, on) => { if (meshes.actors[i]) meshes.actors[i].visible = !!on; },
    // resolves with a PNG data URL of the next rendered frame (taken right after rendering it)
    capture: () => new Promise(r => captureWaiters.push(r)),
  };
}
