// CrashRecast project page: interactive Gaussian-splat viewer (ES module).
//
// Data: static/data/scenes.json (one entry per scene, in display order). Each scene's `splat` (and optional
// `vehicles`) file is SPZ, fetched as bytes and handed to Spark with an explicit file type, so the URL may end in
// anything. Coordinates in the JSON and in the splat files are metric, z up, origin at the impact point.
//
// Nothing heavy happens on page load: the viewer shows the scene's poster and a "Load 3D scene" button. three.js
// and Spark (vendored under static/js/vendor, resolved through the import map in index.html) are imported the first
// time a visitor loads a scene. Switching scenes disposes the previous meshes. Rendering pauses while the viewer is
// off-screen or the tab is hidden.

const SCENES_URL = 'static/data/scenes.json';
const MAX_DPR = 1.75;             // cap the device pixel ratio so laptops and phones stay smooth
const DEFAULT_SKY = ['#9db7d6', '#e9eef2'];
const FLOOR_Z = 0.3;              // the camera never goes below this height (metres above the impact point)
const TWEEN_MS = 1100;

const root = document.getElementById('vx');
if (root) init().catch(() => showSoon());

// ---------------- helpers ----------------
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const okUrl = u => typeof u === 'string' && u.length > 0 && !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//');
const okVec = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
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
function hasWebGL2() {
  try { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); if (gl) { const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } return !!gl; } catch (e) { return false; }
}
// Fetch a file as bytes, reporting progress (0..1) when the size is known.
async function fetchBytes(url, expected, onProgress, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const total = Number(r.headers.get('content-length')) || expected || 0;
  if (!r.body || !r.body.getReader) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader();
  const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress(Math.min(1, got / total));
  }
  const out = new Uint8Array(got); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Keep only well-formed scenes; views without valid vectors are dropped.
function cleanScenes(data) {
  if (!data || !Array.isArray(data.scenes)) return [];
  return data.scenes.filter(s => s && typeof s.slug === 'string' && typeof s.name === 'string' && okUrl(s.splat)).map(s => ({
    slug: s.slug,
    name: s.name,
    splat: s.splat,
    vehicles: okUrl(s.vehicles) ? s.vehicles : null,
    poster: okUrl(s.poster) ? s.poster : null,
    bytes: Number(s.bytes) > 0 ? Number(s.bytes) : 0,
    gaussians: Number(s.gaussians) > 0 ? Number(s.gaussians) : 0,
    bounds: s.bounds && okVec(s.bounds.min) && okVec(s.bounds.max) ? s.bounds : { min: [-60, -60, -5], max: [60, 60, 30] },
    views: (Array.isArray(s.views) ? s.views : []).filter(v => v && okVec(v.position) && okVec(v.target)).map((v, i) => ({
      id: typeof v.id === 'string' ? v.id : 'view' + i,
      label: typeof v.label === 'string' && v.label ? v.label : 'View ' + (i + 1),
      position: v.position, target: v.target,
      fov: Number(v.fov) > 5 && Number(v.fov) < 120 ? Number(v.fov) : 60,
    })),
    sky: Array.isArray(s.sky) && s.sky.length === 2 && s.sky.every(okColor) ? s.sky : DEFAULT_SKY,
  }));
}

// ---------------- UI ----------------
let ui = null;          // DOM references
let scenes = [];
let current = null;     // selected scene
let engine = null;      // three.js / Spark objects, created on the first load
let meshes = { splat: null, vehicles: null, slug: null };
let loadToken = 0;      // increases on every scene switch, so stale loads are discarded
let abortCtl = null;
let interacted = false; // first user interaction stops the auto-orbit and hides the hint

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
  scenes = cleanScenes(data);
  if (!scenes.length) return showSoon();
  document.getElementById('vx-soon').hidden = true;
  buildUI();
  selectScene(scenes[0]);
}

function buildUI() {
  const chips = document.getElementById('vx-chips');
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

  const stage = el('div', 'vx-stage');
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', '3D scene viewer');
  const poster = el('img', 'vx-poster');
  poster.alt = ''; poster.decoding = 'async'; poster.loading = 'lazy';
  poster.addEventListener('error', () => { poster.hidden = true; });
  const canvas = el('canvas', 'vx-canvas');
  canvas.hidden = true;
  canvas.setAttribute('aria-label', 'Interactive 3D view of the reconstructed street. Drag to orbit, scroll to zoom, right-drag to pan.');

  const gate = el('div', 'vx-gate');
  const load = el('button', 'vx-load');
  load.type = 'button';
  load.append(icon('cube'), el('span', 'vx-load-l', 'Load 3D scene'));
  const sub = el('p', 'vx-sub');
  const progress = el('div', 'vx-progress'); progress.hidden = true;
  progress.setAttribute('role', 'progressbar'); progress.setAttribute('aria-valuemin', '0'); progress.setAttribute('aria-valuemax', '100');
  const bar = el('i'); progress.append(bar);
  const msg = el('div', 'vx-msg'); msg.hidden = true; msg.setAttribute('role', 'alert');
  gate.append(load, progress, sub, msg);

  const tag = el('div', 'vx-tag'); tag.hidden = true;
  const hint = el('div', 'vx-hint', 'Drag to orbit · scroll to zoom · right-drag to pan');
  hint.hidden = true;
  if (window.matchMedia('(pointer: coarse)').matches) hint.textContent = 'Drag to orbit \u00b7 pinch to zoom \u00b7 two-finger pan';
  const tools = el('div', 'vx-tools'); tools.hidden = true;
  const reset = el('button', 'vx-tool'); reset.type = 'button'; reset.title = 'Reset view'; reset.setAttribute('aria-label', 'Reset view'); reset.append(icon('reset'));
  const full = el('button', 'vx-tool'); full.type = 'button'; full.title = 'Full screen'; full.setAttribute('aria-label', 'Full screen'); full.append(icon('expand'));
  const canFull = !!(stage.requestFullscreen || stage.webkitRequestFullscreen);
  full.hidden = !canFull;
  tools.append(reset, full);
  stage.append(poster, canvas, gate, tag, hint, tools);

  const barRow = el('div', 'vx-bar');
  const views = el('div', 'vx-views'); views.setAttribute('role', 'group'); views.setAttribute('aria-label', 'Viewpoints');
  const check = el('label', 'vx-check');
  const veh = document.createElement('input'); veh.type = 'checkbox'; veh.checked = true;
  check.append(veh, document.createTextNode('Vehicles at impact'));
  barRow.append(views, check);

  root.append(stage, barRow);
  ui = { chips, stage, poster, canvas, gate, load, sub, progress, bar, msg, tag, hint, tools, reset, full, views, check, veh };

  load.addEventListener('click', () => loadScene(current));
  reset.addEventListener('click', () => { markInteracted(); if (current && current.views[0]) flyTo(current.views[0]); });
  full.addEventListener('click', toggleFullscreen);
  veh.addEventListener('change', () => { if (meshes.vehicles) meshes.vehicles.visible = veh.checked; });
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  document.addEventListener('visibilitychange', updateLoop);
  new IntersectionObserver(entries => { ui.visible = entries[0].isIntersecting; updateLoop(); }, { threshold: 0 }).observe(stage);
}

function selectScene(scene) {
  if (scene === current) return;
  current = scene;
  loadToken++;
  if (abortCtl) { abortCtl.abort(); abortCtl = null; }
  unloadMeshes();
  for (const b of ui.chips.children) b.setAttribute('aria-pressed', String(b.dataset.slug === scene.slug));

  // back to the poster + gate for the new scene
  ui.stage.style.background = `linear-gradient(${scene.sky[0]}, ${scene.sky[1]})`;
  ui.poster.hidden = !scene.poster;
  if (scene.poster) { ui.poster.src = scene.poster; ui.poster.alt = 'Preview of the 3D scene, ' + scene.name; }
  ui.canvas.hidden = true;
  ui.gate.hidden = false;
  ui.load.hidden = false;
  ui.load.querySelector('.vx-load-l').textContent = 'Load 3D scene' + (scene.bytes ? ' (≈' + fmtMB(scene.bytes) + ')' : '');
  ui.sub.textContent = scene.name + (scene.gaussians ? ' · ' + fmtCount(scene.gaussians) + ' Gaussians' : '');
  ui.sub.hidden = false;
  ui.progress.hidden = true;
  ui.msg.hidden = true;
  ui.tag.hidden = true;
  ui.hint.hidden = true;
  ui.tools.hidden = true;

  // view presets (enabled once the scene is loaded)
  ui.views.replaceChildren(...scene.views.map(v => {
    const b = el('button', 'vx-view', v.label);
    b.type = 'button'; b.disabled = true; b.dataset.view = v.id; b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => { markInteracted(); flyTo(v); });
    return b;
  }));
  ui.check.hidden = !scene.vehicles;
  ui.veh.disabled = true;
  ui.veh.checked = true;
  updateLoop();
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
  if (meshes.slug === scene.slug) return; // already shown
  const token = ++loadToken;
  unloadMeshes();
  ui.load.hidden = true;
  ui.msg.hidden = true;
  if (!hasWebGL2()) {
    showError('This browser cannot show the 3D scenes: it does not support WebGL 2. The crash videos further down show the same streets.', false);
    return;
  }
  try {
    setProgress(0, 'Loading the viewer…');
    if (!engine) engine = await createEngine();
    if (token !== loadToken) return;

    abortCtl = new AbortController();
    const signal = abortCtl.signal;
    const bytes = await fetchBytes(scene.splat, scene.bytes, f => setProgress(f, 'Downloading ' + scene.name + '… ' + Math.round(100 * f) + '%'), signal);
    if (token !== loadToken) return;
    setProgress(1, 'Preparing the Gaussians…');
    const mesh = new engine.SplatMesh({ fileBytes: bytes, fileType: 'spz' });
    await mesh.initialized;
    if (token !== loadToken) { mesh.dispose(); return; }
    engine.world.add(mesh);
    meshes = { splat: mesh, vehicles: null, slug: scene.slug };

    applyScene(scene);
    ui.gate.hidden = true;
    ui.poster.hidden = true;
    ui.canvas.hidden = false;
    ui.tools.hidden = false;
    ui.tag.textContent = scene.name;
    ui.tag.hidden = false;
    ui.hint.hidden = false;
    ui.hint.classList.toggle('gone', interacted);
    for (const b of ui.views.children) b.disabled = false;
    engine.resize();
    updateLoop();

    if (scene.vehicles) await loadVehicles(scene, token, signal);
  } catch (err) {
    if (token !== loadToken || (err && err.name === 'AbortError')) return;
    unloadMeshes();
    ui.canvas.hidden = true;
    ui.poster.hidden = !(ui.poster.complete && ui.poster.naturalWidth > 0); // never show a broken poster
    const why = err && /^HTTP \d+$/.test(err.message) ? ' (' + err.message + ')' : '';
    showError('The 3D scene could not be loaded' + why + '.', true);
  } finally {
    if (token === loadToken) abortCtl = null;
  }
}

// The vehicles file is optional: a failure here leaves the street in place and disables the toggle.
async function loadVehicles(scene, token, signal) {
  try {
    ui.tag.textContent = scene.name + ' · loading vehicles…';
    const bytes = await fetchBytes(scene.vehicles, 0, () => {}, signal);
    if (token !== loadToken) return;
    const mesh = new engine.SplatMesh({ fileBytes: bytes, fileType: 'spz' });
    await mesh.initialized;
    if (token !== loadToken) { mesh.dispose(); return; }
    mesh.visible = ui.veh.checked;
    engine.world.add(mesh);
    meshes.vehicles = mesh;
    ui.veh.disabled = false;
    ui.tag.textContent = scene.name;
  } catch (err) {
    if (token !== loadToken || (err && err.name === 'AbortError')) return;
    ui.tag.textContent = scene.name + ' · vehicles unavailable';
    ui.check.hidden = true;
  }
}

function unloadMeshes() {
  for (const key of ['splat', 'vehicles']) {
    const m = meshes[key];
    if (!m) continue;
    if (m.parent) m.parent.remove(m);
    try { m.dispose(); } catch (e) { /* already released */ }
  }
  meshes = { splat: null, vehicles: null, slug: null };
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
  // data (x, y, z) -> three.js (x, z, -y). T() applies the same mapping to camera positions and targets.
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  scene.add(world);
  const T = v => new THREE.Vector3(v[0], v[2], -v[1]);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;
  controls.screenSpacePanning = false;    // pan along the ground, not the screen plane
  controls.minDistance = 1;
  controls.maxPolarAngle = Math.PI * 0.53; // a little above the horizon at most; FLOOR_Z keeps the camera above ground
  controls.autoRotateSpeed = 0.5;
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
    showError('The 3D view was interrupted by the browser.', true);
    ui.canvas.hidden = true;
  });

  return { THREE, renderer, scene, camera, controls, spark, world, T, SplatMesh, skyCanvas, skyTex, resize, tween: null, floorY: FLOOR_Z, bounds: null, last: 0 };
}

// Set sky, limits and the first viewpoint for a freshly loaded scene.
function applyScene(scene) {
  const { controls, skyCanvas, skyTex, T } = engine;
  const g = skyCanvas.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, skyCanvas.height);
  grad.addColorStop(0, scene.sky[0]); grad.addColorStop(1, scene.sky[1]);
  g.fillStyle = grad; g.fillRect(0, 0, skyCanvas.width, skyCanvas.height);
  skyTex.needsUpdate = true;

  // limits: the orbit target stays within the scene's footprint (plus a margin); the camera stays within a few
  // scene diameters and above the ground
  const { min, max } = scene.bounds;
  const center = T([(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, 0]);
  const halfDiag = Math.hypot(max[0] - min[0], max[1] - min[1]) / 2;
  controls.cursor.copy(center);
  controls.maxTargetRadius = halfDiag + 10;
  const farthestView = scene.views.reduce((m, v) => Math.max(m, Math.hypot(v.position[0] - v.target[0], v.position[1] - v.target[1], v.position[2] - v.target[2])), 0);
  controls.maxDistance = Math.max(farthestView * 1.2, 30); // quality falls off quickly away from the street, so keep the camera close
  const lowest = scene.views.reduce((m, v) => Math.min(m, v.position[2]), Infinity);
  engine.floorY = Math.min(FLOOR_Z, Number.isFinite(lowest) ? lowest - 0.2 : FLOOR_Z);

  const first = scene.views[0] || { position: [0, -45, 30], target: [0, 0, 0], fov: 55 };
  flyTo(first, true);
  controls.autoRotate = !interacted && !reduceMotion;
}

const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function flyTo(view, instant) {
  if (!engine) return;
  const { camera, controls, T } = engine;
  for (const b of ui.views.children) b.setAttribute('aria-pressed', String(b.dataset.view === view.id));
  const to = { pos: T(view.position), target: T(view.target), fov: view.fov || 60 };
  if (instant || reduceMotion) {
    camera.position.copy(to.pos); controls.target.copy(to.target);
    camera.fov = to.fov; camera.updateProjectionMatrix();
    controls.update();
    engine.tween = null;
    return;
  }
  engine.tween = { t0: performance.now(), from: { pos: camera.position.clone(), target: controls.target.clone(), fov: camera.fov }, to };
  controls.enableDamping = false; // damping would fight the tween; restored when it ends
}

function markInteracted() {
  if (interacted) { if (engine) engine.controls.autoRotate = false; return; }
  interacted = true;
  if (engine) engine.controls.autoRotate = false;
  if (ui) ui.hint.classList.add('gone');
}

// A user drag during a tween cancels the tween.
function cancelTween() {
  if (engine && engine.tween) { engine.tween = null; engine.controls.enableDamping = true; }
}

function frame(now) {
  const e = engine;
  const dt = e.last ? Math.min(0.1, (now - e.last) / 1000) : 1 / 60;
  e.last = now;
  if (e.tween) {
    const k = Math.min(1, (now - e.tween.t0) / TWEEN_MS), s = ease(k);
    const { from, to } = e.tween;
    e.camera.position.lerpVectors(from.pos, to.pos, s);
    e.controls.target.lerpVectors(from.target, to.target, s);
    e.camera.fov = from.fov + (to.fov - from.fov) * s;
    e.camera.updateProjectionMatrix();
    if (k >= 1) { e.tween = null; e.controls.enableDamping = true; }
  }
  e.controls.update(dt);
  if (e.camera.position.y < e.floorY) e.camera.position.y = e.floorY;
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

// Test hook, only with ?vxdebug in the URL: exposes read-only state for automated checks.
if (new URLSearchParams(location.search).has('vxdebug')) {
  window.__vx = {
    state: () => ({
      scene: current && current.slug, loaded: meshes.slug, hasVehicles: !!meshes.vehicles, running: !!(engine && engine.running),
      camera: engine ? engine.camera.position.toArray().map(x => +x.toFixed(2)) : null,
      target: engine ? engine.controls.target.toArray().map(x => +x.toFixed(2)) : null,
      worldChildren: engine ? engine.world.children.length : 0,
      gl: engine ? Object.assign({}, engine.renderer.info.memory) : null,
      frames: engine ? engine.renderer.info.render.frame : 0,
      tweening: !!(engine && engine.tween), autoRotate: !!(engine && engine.controls.autoRotate),
    }),
    // resolves with a PNG data URL of the next rendered frame (taken right after rendering it)
    capture: () => new Promise(r => captureWaiters.push(r)),
  };
}
