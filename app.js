/* ──────────────────────────────────────────────────────────────
   Infinite canvas: camera, smooth zoom, pan, tools
   screen = world * z + (x, y)
   ────────────────────────────────────────────────────────────── */
const canvas = document.getElementById('canvas');
const world = document.getElementById('world');

/* ───────── Scenes on the canvas ─────────
   Scene 1: the image only · Scene 2: + text & shape layers · Scene 3: + stickers & selection boxes.
   Scenes 2 and 3 are copies of Scene 1's markup, laid out to its right, starting outside edit mode.
   One scene is "active" (the one being edited, or the last one edited): it sits centred on the world
   origin, owns the size pill and the global scene state; the others keep their state in sceneStates. */
const SCENE_SETUP = [
  { id: 'scene-1', name: 'Scene 1', cls: '' },
  { id: 'scene-2', name: 'Scene 2', cls: 'show-layers' },
  { id: 'scene-3', name: 'Scene 3', cls: 'show-stickers' },
];
{
  const tpl = document.getElementById('scene-1');
  let prev = tpl;
  for (const def of SCENE_SETUP.slice(1)) {
    const el = tpl.cloneNode(true);
    el.id = def.id;
    el.classList.remove('editing', 'selected');
    if (def.cls) el.classList.add(def.cls);
    el.querySelector('.scene-name').textContent = def.name;
    el.querySelector('.scene-size')?.remove();   // the size pill lives in the active scene only
    prev.after(el);
    prev = el;
  }
}
const baseScenes = SCENE_SETUP.map((def) => document.getElementById(def.id));
/* Extra scenes for testing the Overlap / Hide neighbour options: a grid around the row (a column left and right of
   it, a row above and below). Only shown in those modes. Grid cells as [column, row], the base row being row 0. */
const EXTRA_CELLS = [[-1, -1], [0, -1], [1, -1], [2, -1], [3, -1], [-1, 0], [3, 0], [-1, 1], [0, 1], [1, 1], [2, 1], [3, 1]];
const extraScenes = [];
{
  const tpl = document.getElementById('scene-1');
  let prev = baseScenes[baseScenes.length - 1];
  const kinds = ['', 'show-layers', 'show-stickers'];
  EXTRA_CELLS.forEach(([c, r], i) => {
    const el = tpl.cloneNode(true);
    el.id = `scene-x${i + 1}`;
    el.classList.remove('editing', 'selected');
    el.classList.add('extra-scene', 'extra-off');
    if (kinds[i % 3]) el.classList.add(kinds[i % 3]);
    el.querySelector('.scene-name').textContent = `Scene ${SCENE_SETUP.length + i + 1}`;
    el.querySelector('.scene-size')?.remove();
    el._cell = [c, r];
    prev.after(el);
    prev = el;
    extraScenes.push(el);
  });
}
const allScenes = [...baseScenes, ...extraScenes];
const sceneStates = new Map(); // inactive scene → its saved size / mode / selection state
const zoomLabel = document.getElementById('zoomLabel');

const MIN_Z = 0.1;
const MAX_Z = 8;
const GRID = 24;            // dot spacing in world px at 100%

/* ──────────────────────────────────────────────────────────────
   Transition tuning (edited live from the Tuning panel, see tuning.js)
   ────────────────────────────────────────────────────────────── */
const TUNE_DEFAULTS = {
  animate: false,         // master switch: off (default) = every scene resize jumps to the new size (no transition)
  duration: 350,          // ms — scene frame (and image) resize
  easing: 'easeOut',      // key of EASE_PRESETS, 'spring' or 'custom'
  custom: [0.2, 0.7, 0.2, 1],
  bounce: 0.3,            // spring only, 0 = no overshoot
  imageAnim: true,        // animate the image with the frame (Fit image mode)
  overflowFade: 150,      // ms — dimmed overflow fade in/out
  cameraMode: 'sync',     // 'sync' = frame, image & camera on one timeline; 'follow' = CSS frame + exponential camera
  cameraLinked: true,     // sync: use the frame duration
  cameraDuration: 350,    // sync: own duration when not linked
  cameraDelay: 0,         // sync: ms before the camera starts
  follow: 0.22,           // follow: fraction of remaining distance per 60fps frame
  frameIndependent: true, // follow: same feel at 60/120Hz
  occupancy: 60,          // % of the viewport the auto-fitted scene fills
  mixThreshold: 5,        // % — Mix display mode: max frame-ratio difference that still fills (crops) instead of fitting
  slowmo: 1,              // playback multiplier for all of the above
};
const TUNE_KEY = 'scene-transition-tuning-v2'; // v2: new default camera mode
const tune = { ...TUNE_DEFAULTS, ...JSON.parse(localStorage.getItem(TUNE_KEY) || '{}') };
// One-time switch to the new default (Animate resize off), even if an older saved tuning had it on
if (!localStorage.getItem('animate-default-off')) { tune.animate = false; localStorage.setItem('animate-default-off', '1'); }

const EASE_PRESETS = {
  easeOut:   { label: 'Ease out (default)', bezier: [0.2, 0.7, 0.2, 1] },
  easeInOut: { label: 'Ease in-out',        bezier: [0.65, 0, 0.35, 1] },
  expoOut:   { label: 'Expo out',           bezier: [0.16, 1, 0.3, 1] },
  backOut:   { label: 'Back out (overshoot)', bezier: [0.34, 1.56, 0.64, 1] },
  linear:    { label: 'Linear',             bezier: [0, 0, 1, 1] },
  spring:    { label: 'Spring' },
  custom:    { label: 'Custom bezier' },
};

/** CSS-compatible cubic-bezier as a JS function (Newton + bisection on x). */
function cubicBezier(x1, y1, x2, y2) {
  const bx = (t) => 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3;
  const by = (t) => 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;
  const dx = (t) => 3 * x1 * (1 - t) ** 2 + 6 * (x2 - x1) * t * (1 - t) + 3 * (1 - x2) * t * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      const nt = t - (bx(t) - x) / d;
      if (nt < 0 || nt > 1) break;
      t = nt;
    }
    if (Math.abs(bx(t) - x) > 1e-4) { // fall back to bisection
      let lo = 0, hi = 1;
      for (let i = 0; i < 30; i++) { t = (lo + hi) / 2; if (bx(t) < x) lo = t; else hi = t; }
    }
    return by(t);
  };
}

/** Damped spring that settles by t = 1. bounce 0 → critically damped. */
function springEase(bounce) {
  const zeta = Math.max(0.08, 1 - bounce);
  const w = 6.9 / zeta;                       // envelope ≈ 0.1% at t = 1
  if (zeta >= 0.999) return (t) => (t >= 1 ? 1 : 1 - Math.exp(-w * t) * (1 + w * t));
  const wd = w * Math.sqrt(1 - zeta * zeta);
  return (t) => (t >= 1 ? 1 : 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t)));
}

function easingFn(t = tune) {
  if (t.easing === 'spring') return springEase(t.bounce);
  const b = t.easing === 'custom' ? t.custom : EASE_PRESETS[t.easing]?.bezier || EASE_PRESETS.easeOut.bezier;
  return cubicBezier(...b);
}

function easingCss(t = tune) {
  if (t.easing === 'spring') {
    const f = springEase(t.bounce);
    const pts = Array.from({ length: 61 }, (_, i) => f(i / 60).toFixed(4));
    return `linear(${pts.join(', ')})`;
  }
  const b = t.easing === 'custom' ? t.custom : EASE_PRESETS[t.easing]?.bezier || EASE_PRESETS.easeOut.bezier;
  return `cubic-bezier(${b.join(', ')})`;
}

/** Push tuning into CSS variables and persist it. */
function applyTuning() {
  const root = document.documentElement.style;
  root.setProperty('--scene-dur', `${tune.duration * tune.slowmo}ms`);
  root.setProperty('--scene-ease', easingCss());
  root.setProperty('--overflow-dur', `${tune.overflowFade * tune.slowmo}ms`);
  localStorage.setItem(TUNE_KEY, JSON.stringify(tune));
}
applyTuning();

const cam = { x: 0, y: 0, z: 1 };   // rendered
const target = { x: 0, y: 0, z: 1 }; // where we're easing to
let raf = null;
let tween = null;     // timed camera move (sync mode)
let sizeTween = null; // timed scene/image resize driven from the same rAF (sync mode)
let lastT = 0;        // last rAF timestamp, for frame-rate independent follow

const clampZ = (z) => Math.min(MAX_Z, Math.max(MIN_Z, z));
// World point the dot grid is anchored to. Cropping re-centres the scene by moving the content and
// the camera in opposite directions; this absorbs that move so the dots stay still on screen.
const gridOrigin = { x: 0, y: 0 };

function render() {
  world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;
  world.style.setProperty('--z', cam.z);
  world.style.setProperty('--iz', 1 / cam.z);

  // Dot grid: double spacing when dots get too dense so it stays calm when zoomed out
  let step = GRID * cam.z;
  while (step < 14) step *= 2;
  canvas.style.backgroundSize = `${step}px ${step}px`;
  canvas.style.backgroundPosition = `${cam.x + gridOrigin.x * cam.z - step / 2}px ${cam.y + gridOrigin.y * cam.z - step / 2}px`;

  zoomLabel.textContent = `${Math.round(cam.z * 100)}%`;
}

function tick(now) {
  const dt = lastT ? Math.min(64, now - lastT) : 1000 / 60;
  lastT = now;

  // Scene/image size first, so frame and camera land on the same frame
  const sizeBusy = stepSizeTween(now);
  let camBusy;

  if (tween) {
    // Timed move: keep the focus point's world position interpolated linearly
    // around a fixed screen anchor, and zoom in log space
    const p = Math.min(1, Math.max(0, (now - tween.t0) / tween.dur));
    const e = tween.ease(p);
    const z = Math.exp(tween.lz0 + (tween.lz1 - tween.lz0) * e);
    const cx = tween.c0.x + (tween.c1.x - tween.c0.x) * e;
    const cy = tween.c0.y + (tween.c1.y - tween.c0.y) * e;
    cam.z = z;
    cam.x = tween.anchor.x - cx * z;
    cam.y = tween.anchor.y - cy * z;
    if (p >= 1) { Object.assign(cam, target); tween = null; }
    camBusy = !!tween;
  } else {
    // Exponential follow; k is per 60fps frame, optionally corrected for the real frame time
    const k = tune.frameIndependent
      ? 1 - Math.pow(1 - tune.follow, dt / (1000 / 60) / tune.slowmo)
      : tune.follow / tune.slowmo;
    const lz = Math.log(cam.z), ltz = Math.log(target.z);
    cam.z = Math.exp(lz + (ltz - lz) * k);
    cam.x += (target.x - cam.x) * k;
    cam.y += (target.y - cam.y) * k;
    const done =
      Math.abs(target.x - cam.x) < 0.1 &&
      Math.abs(target.y - cam.y) < 0.1 &&
      Math.abs(ltz - Math.log(cam.z)) < 0.0005;
    if (done) Object.assign(cam, target);
    camBusy = !done;
  }

  render();
  if (sizeBusy || camBusy) raf = requestAnimationFrame(tick);
  else { raf = null; lastT = 0; }
}

/** Timed camera move on the tuning curve (sync mode). */
function tweenTo(x, y, z, focus = { x: 0, y: 0 }, startTime = performance.now()) {
  const dur = (tune.cameraLinked ? tune.duration : tune.cameraDuration) * tune.slowmo;
  Object.assign(target, { x, y, z });
  if (dur <= 0) { tween = null; Object.assign(cam, target); render(); return; }
  // Anchor = where the focus point (scene center) ends up on screen. If it is already
  // there, it stays perfectly still for the whole move — no drift.
  const anchor = { x: x + focus.x * z, y: y + focus.y * z };
  tween = {
    anchor,
    c0: { x: (anchor.x - cam.x) / cam.z, y: (anchor.y - cam.y) / cam.z },
    c1: { x: focus.x, y: focus.y },
    lz0: Math.log(cam.z), lz1: Math.log(z),
    t0: startTime + tune.cameraDelay * tune.slowmo,
    dur,
    ease: easingFn(),
  };
  animate();
}

/** User input takes over from a running timed move. */
function cancelTween() {
  if (!tween) return;
  tween = null;
  Object.assign(target, cam);
}

function animate() {
  if (!raf) raf = requestAnimationFrame(tick);
}

function jumpTo(x, y, z) {
  Object.assign(target, { x, y, z });
  Object.assign(cam, target);
  render();
}

/** Zoom the target camera to `z`, keeping screen point (sx, sy) fixed. */
function zoomAt(sx, sy, z) {
  cancelTween();
  z = clampZ(z);
  // anchor relative to the *target* so successive wheel events compose correctly
  const wx = (sx - target.x) / target.z;
  const wy = (sy - target.y) / target.z;
  target.z = z;
  target.x = sx - wx * z;
  target.y = sy - wy * z;
  animate();
}

function viewportCenter() {
  return { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
}

function localPoint(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

/* ───────── Wheel: pinch / ctrl+wheel zooms, two-finger scroll pans ───────── */
canvas.addEventListener('wheel', (e) => {
  // Let floating panels scroll natively (pinch-zoom is still blocked page-wide below)
  if (!e.ctrlKey && !e.metaKey && e.target.closest('.floating, .zoom-menu')) return;
  e.preventDefault();
  cancelTween();
  const p = localPoint(e);
  let dx = e.deltaX, dy = e.deltaY;
  if (e.deltaMode === 1) { dx *= 16; dy *= 16; } // lines → px

  if (e.ctrlKey || e.metaKey) {
    // Trackpad pinch arrives as ctrl+wheel with small deltas; mouse wheel has large ones
    const intensity = Math.abs(dy) < 50 ? 0.01 : 0.0025;
    zoomAt(p.x, p.y, target.z * Math.exp(-dy * intensity));
  } else {
    if (e.shiftKey && dx === 0) { dx = dy; dy = 0; }
    target.x -= dx;
    target.y -= dy;
    // panning should track the fingers 1:1, no easing lag
    cam.x = target.x; cam.y = target.y;
    if (!raf) render();
  }
}, { passive: false });

/* Safari gesture events (pinch on trackpad) */
let gestureStartZ = 1;
canvas.addEventListener('gesturestart', (e) => { e.preventDefault(); gestureStartZ = target.z; });
canvas.addEventListener('gesturechange', (e) => {
  e.preventDefault();
  const p = localPoint(e);
  zoomAt(p.x, p.y, gestureStartZ * e.scale);
});
canvas.addEventListener('gestureend', (e) => e.preventDefault());

/* ───────── Drag to pan: hand tool, space+drag, or middle mouse ───────── */
let tool = 'select';
let spaceDown = false;
let pan = null;

canvas.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.toolbar, .zoom-ctrl, .floating')) return;
  const wantsPan = e.button === 1 || (e.button === 0 && (tool === 'hand' || spaceDown));
  if (wantsPan) {
    e.preventDefault();
    cancelTween();
    pan = { sx: e.clientX, sy: e.clientY, ox: target.x, oy: target.y };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('panning');
    return;
  }
  if (cropSwallow) { cropSwallow = false; return; } // this click only ended the cropping state
  if (e.target.closest('.scene-size')) return;       // size pill / bar handle their own clicks
  if (e.button === 0 && crop && e.target.closest('.crop-box')) return startCropDrag(e);
  if (e.button === 0 && tool === 'select' && !crop && cropTrigger === 'cmd') {
    const hit = borderHit(e);
    if (hit && (e.metaKey || e.ctrlKey)) { hideCropTip(); enterCrop(hit.scene); return startCropDrag(e, hit.h); }
    if (hit) { e.preventDefault(); return showCropTip(e); } // border without ⌘: explain right away
  }
  if (e.button === 0 && tool === 'select') {
    const scene = e.target.closest('.scene');
    const onImage = !!e.target.closest('.image-hit, .image-target');
    document.querySelectorAll('.scene').forEach((s) => {
      if (s === scene) return;
      s.classList.remove('image-selected');
      if (!s.classList.contains('editing')) s.classList.remove('selected'); // in edit mode the scene stays selected until ×
    });
    // Outside editing the scene is view-only: no image / frame selection (the options menu still works)
    if (scene && !e.target.closest('button') && scene.classList.contains('editing')) {
      // Clicking the image selects the image (bounding box); clicking frame area outside it selects the scene
      scene.classList.toggle('image-selected', onImage);
      scene.classList.add('selected'); // edit mode: the scene stays selected, the image selection comes on top
      if (onImage) startImageDrag(e, scene);
    }
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (cropDrag) return moveCropDrag(e);
  if (!imgDrag && !pan) hoverBorder(e);
  if (imgDrag) return moveImageDrag(e);
  if (!pan) return;
  target.x = pan.ox + (e.clientX - pan.sx);
  target.y = pan.oy + (e.clientY - pan.sy);
  cam.x = target.x; cam.y = target.y;
  if (!raf) render();
});

function endPan(e) {
  if (cropDrag) return endCropDrag(e);
  if (imgDrag) return endImageDrag(e);
  if (!pan) return;
  pan = null;
  canvas.classList.remove('panning');
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
}
canvas.addEventListener('pointerup', endPan);
canvas.addEventListener('pointercancel', endPan);

/* ───────── Tools ───────── */
const toolButtons = document.querySelectorAll('.tool[data-tool]'); // not the toolbar crop button
function setTool(name) {
  tool = name;
  canvas.dataset.tool = name;
  toolButtons.forEach((b) => b.classList.toggle('active', b.dataset.tool === name));
}
toolButtons.forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

/* ───────── Zoom menu ───────── */
const zoomBtn = document.getElementById('zoomBtn');
const zoomMenu = document.getElementById('zoomMenu');
zoomBtn.addEventListener('click', (e) => { e.stopPropagation(); zoomMenu.hidden = !zoomMenu.hidden; });
document.addEventListener('click', () => { zoomMenu.hidden = true; });
zoomMenu.addEventListener('click', (e) => {
  const action = e.target.closest('button')?.dataset.zoom;
  if (action) runZoom(action);
});

/** Free screen area for content: between the floating panels, above the toolbar. */
function freeArea() {
  const cw = canvas.clientWidth, ch = canvas.clientHeight;
  const panelsOn = !taskbar.classList.contains('is-hidden');
  const left = panelsOn ? 16 + 180 + 40 : 48;
  const right = panelsOn && !genPanel.classList.contains('is-hidden') ? cw - 16 - 320 - 40 : cw - 48;
  return { left, right, top: 16 + 40 + 24, bottom: ch - 96 - 40 };
}

/** Fit world rect {x, y, w, h} into the free area. `instant` skips the easing. */
function fitRect(r, instant = false, startTime, occupancy = tune.occupancy) {
  const a = freeArea();
  // Zoom so the scene's limiting side is 60% of the viewport's matching side
  const z = clampZ((occupancy / 100) * Math.min(canvas.clientWidth / r.w, canvas.clientHeight / r.h));
  const x = (a.left + a.right) / 2 - (r.x + r.w / 2) * z;
  const y = (a.top + a.bottom) / 2 - (r.y + r.h / 2) * z;
  if (instant) { tween = null; jumpTo(x, y, z); }
  else if (tune.cameraMode === 'sync') tweenTo(x, y, z, { x: r.x + r.w / 2, y: r.y + r.h / 2 }, startTime);
  else { tween = null; Object.assign(target, { x, y, z }); animate(); }
}

function zoomToFit() {
  fitRect(sceneRect());
}

function runZoom(action) {
  const c = viewportCenter();
  if (action === 'in') zoomAt(c.x, c.y, target.z * 1.5);
  if (action === 'out') zoomAt(c.x, c.y, target.z / 1.5);
  if (action === '100') zoomAt(c.x, c.y, 1);
  if (action === 'fit') zoomToFit();
}

/* ───────── Keyboard ───────── */
const TOOL_KEYS = { v: 'select', h: 'hand', b: 'brush', e: 'eraser', t: 'text', r: 'shape' };
window.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select, [contenteditable]')) return;
  if (crop && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); return exitCrop(); }
  if (e.key === 'Escape') {
    document.querySelectorAll('.scene').forEach((s) => {
      s.classList.remove('image-selected');
      if (!s.classList.contains('editing')) s.classList.remove('selected');
    });
    return;
  }
  const mod = e.metaKey || e.ctrlKey;

  if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); return runZoom('in'); }
  if (mod && e.key === '-') { e.preventDefault(); return runZoom('out'); }
  if (mod && e.key === '0') { e.preventDefault(); return runZoom('100'); }
  if (e.shiftKey && e.code === 'Digit1') { e.preventDefault(); return runZoom('fit'); }

  if (e.code === 'Space' && !spaceDown) {
    e.preventDefault();
    spaceDown = true;
    canvas.classList.add('space-pan');
    return;
  }
  if (!mod && !e.altKey && TOOL_KEYS[e.key.toLowerCase()]) setTool(TOOL_KEYS[e.key.toLowerCase()]);
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') { spaceDown = false; canvas.classList.remove('space-pan'); }
});

/* Block browser page-zoom on pinch outside the canvas too */
document.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

/* ───────── Drop an image onto a scene ───────── */
canvas.addEventListener('dragover', (e) => {
  e.preventDefault();
  const scene = e.target.closest('.scene');
  document.querySelectorAll('.scene.drop-target').forEach((s) => s !== scene && s.classList.remove('drop-target'));
  scene?.classList.add('drop-target');
});
canvas.addEventListener('dragleave', (e) => {
  if (!canvas.contains(e.relatedTarget)) document.querySelectorAll('.scene.drop-target').forEach((s) => s.classList.remove('drop-target'));
});
canvas.addEventListener('drop', (e) => {
  e.preventDefault();
  const scene = e.target.closest('.scene');
  document.querySelectorAll('.scene.drop-target').forEach((s) => s.classList.remove('drop-target'));
  const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
  if (!scene || !file) return;
  const url = URL.createObjectURL(file);
  const probe = new Image();
  probe.onload = () => {
    // Original size (1 image px = 1 scene px). Bigger than the frame → scale down to fit (contain);
    // smaller → keep as is. That size is kept from then on.
    const fw = scene.offsetWidth, fh = scene.offsetHeight;
    const k = Math.min(1, fw / probe.naturalWidth, fh / probe.naturalHeight);
    setImage(scene, url, Math.round(probe.naturalWidth * k), Math.round(probe.naturalHeight * k));
    scene._sample = null; // your own image: presets no longer swap samples
  };
  probe.src = url;
});

/* ───────── Init: center the world origin in the canvas, nudged up ───────── */

// Keep the view centered on the same world point when the window resizes
let lastSize = { w: canvas.clientWidth, h: canvas.clientHeight };
new ResizeObserver(() => {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const dx = (w - lastSize.w) / 2, dy = (h - lastSize.h) / 2;
  target.x += dx; target.y += dy; cam.x += dx; cam.y += dy;
  lastSize = { w, h };
  render();
}).observe(canvas);

/* ───────── Floating panels ───────── */
const taskbar = document.getElementById('taskbar');
const genPanel = document.getElementById('genPanel');

function setPanelsVisible(show) {
  taskbar.classList.toggle('is-hidden', !show);
  genPanel.classList.toggle('is-hidden', !show);
}

/* ───────── Generate: a new scene on the right, linked to the current one ─────────
   Click Generate → the current scene leaves edit mode (back to its original size), the panels hide,
   and a new scene appears to the right in the selected output size, linked by a line. It shows a
   loading state for 5 s, then the result at full opacity. The camera eases to frame both. */
let quietMix = false; // entering / leaving edit mode resizes without the Mix hint
let editImageSnapshot = null; // image box in the edit-mode frame, saved when edit mode is left
let restoreImage = null;      // set while re-entering edit mode: the image goes back to this box

/** Entering / leaving edit mode: jump to the new frame size with no animation (frame, image, camera).
    `box` = the image box to restore (re-entering) or 'original' (preview: the image as first placed). */
function snapSceneSize(box) {
  if (sizeTween) { sizeTween.t0 = -Infinity; stepSizeTween(performance.now()); } // finish a running resize
  const r = sceneRect();
  syncSampleImage(r);
  scene.dataset.size = `${r.w}×${r.h}`;
  scene.classList.add('no-anim');
  scene.classList.remove('img-anim');
  setSceneBox(r.w, r.h);
  const m = images.get(scene);
  if (box === 'original') box = originalImages.get(scene); // read after a possible sample swap
  if (box) Object.assign(m, box);
  else if (gen.display !== 'keep') Object.assign(m, imageFitTarget(m, r));
  applyImage(scene);
  if (zoomOnResize === 'fit') fitRect(r, true);
  requestAnimationFrame(() => requestAnimationFrame(() => scene.classList.remove('no-anim')));
}
const genScenes = []; // { el, line, src, x, y, w, h } — src: the scene it was generated from; x, y: left / top edge
const GEN_GAP = 600;   // world px before a generated scene
const SCENE_GAP = 400; // world px between the base scenes
const GEN_LOAD_MS = 5000;
let genCount = SCENE_SETUP.length + EXTRA_CELLS.length;

/** Row order on the canvas: each base scene, then the scenes generated from it. */
function sceneRow() {
  const row = [];
  for (const el of extrasOn ? allScenes : baseScenes) {   // the extra scenes, when shown
    row.push({ el });
    for (const g of genScenes) if (g.src === el) row.push({ el: g.el, g });
  }
  return row;
}
/** Lay every scene out in one row around the active scene, which stays centred on the world origin
    (setSceneBox places it). Each item is centred on y = 0 and the gaps are kept, so scenes never overlap:
    a resize pushes the neighbours outwards (or pulls them in), and cropping one edge moves only the scenes
    on that side. Neighbours jump to their new place, with no animation. */
/* Prototype option: what the neighbour scenes do when the editing scene changes size —
   'shift' (default): they move (no animation) to keep their gaps · 'overlap': they stay put and the scene may overlap
   them (the others dim while editing) · 'hide': they stay put, and the ones the editing scene overlaps are hidden
   until it leaves edit mode */
let neighbourMode = 'shift';   // the first layout is a Shift grid; the default option (Overlap) is set right after it
const neighboursStay = () => neighbourMode !== 'shift';
/** The extra scenes (and their results) are only on the canvas while "Extra scenes" is on. */
function showExtraScenes(on) {
  for (const el of extraScenes) el.classList.toggle('extra-off', !on);
  for (const g of genScenes) if (extraScenes.includes(g.src)) { g.el.classList.toggle('extra-off', !on); g.line.classList.toggle('extra-off', !on); }
}
/** Lay the extra scenes out in a grid around the (Shift-aligned) row: columns from the base scenes, plus one left of
    the row and one right of everything in it; rows SCENE_GAP above and below it. */
function placeExtraScenes() {
  const box = (el) => (el === scene
    ? { l: -sceneCur.w / 2, t: -sceneCur.h / 2, w: sceneCur.w, h: sceneCur.h }
    : { l: parseFloat(el.style.left), t: parseFloat(el.style.top), w: parseFloat(el.style.width), h: parseFloat(el.style.height) });
  const row = [...baseScenes.map(box), ...genScenes.filter((g) => baseScenes.includes(g.src)).map((g) => box(g.el))];
  const top = Math.min(...row.map((b) => b.t)), bottom = Math.max(...row.map((b) => b.t + b.h));
  const right = Math.max(...row.map((b) => b.l + b.w));
  for (const el of extraScenes) {
    const { w, h } = sceneStates.get(el)?.cur || sceneCur;
    const [c, r] = el._cell;
    const x = c === -1 ? box(baseScenes[0]).l - SCENE_GAP - w : c === 3 ? right + SCENE_GAP : box(baseScenes[c]).l;
    const y = r === -1 ? top - SCENE_GAP - h : r === 1 ? bottom + SCENE_GAP : -h / 2;
    el.style.transition = 'none';
    Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  }
}
/** While the active scene is in edit mode, mark the scenes / results it overlaps: Hide mode hides them
    (ov-hidden), Overlap mode dims them further (ov-under, 20% vs 50% for the rest; styles.css). */
function updateOverlapHide() {
  const editing = scene.classList.contains('editing');
  const hide = neighbourMode === 'hide' && editing, under = neighbourMode === 'overlap' && editing;
  const a = { l: -sceneCur.w / 2, t: -sceneCur.h / 2, r: sceneCur.w / 2, b: sceneCur.h / 2 };
  const hits = (el) => {
    const l = parseFloat(el.style.left), t = parseFloat(el.style.top);
    return l < a.r && l + parseFloat(el.style.width) > a.l && t < a.b && t + parseFloat(el.style.height) > a.t;
  };
  const hit = new Set();
  for (const el of [...sceneStates.keys(), ...genScenes.map((g) => g.el)]) if ((hide || under) && hits(el)) hit.add(el);
  for (const el of [...sceneStates.keys(), ...genScenes.map((g) => g.el)]) {
    el.classList.toggle('ov-hidden', hide && hit.has(el));
    el.classList.toggle('ov-under', under && hit.has(el));
  }
  // a connection line goes with its result
  for (const g of genScenes) {
    g.line.classList.toggle('ov-hidden', hide && hit.has(g.el));
    g.line.classList.toggle('ov-under', under && hit.has(g.el));
  }
}
/* Prototype option: show the 12 extra test scenes around the 3 key scenes (all three neighbour modes) */
let extrasOn = true;
function setExtrasOn(on) {
  if (!on && extraScenes.includes(scene)) { // an extra scene was active: hand over to Scene 1
    if (scene.classList.contains('editing')) setEditing(baseScenes[0], true); else activateScene(baseScenes[0]);
  }
  extrasOn = on;
  document.getElementById('extrasToggle').checked = on;
  if (on && neighboursStay()) placeExtraScenes(); // Overlap / Hide: around the row as it is now
  showExtraScenes(on);
  layoutGenScenes();                              // Shift: the grid re-aligns with or without them
  updateOverlapHide();
}
document.getElementById('extrasToggle').addEventListener('change', (e) => setExtrasOn(e.target.checked));
// Prototype option: contact layer under the Overlap lift shadow (styles.css, body.shadow-contact)
document.getElementById('shadowContactToggle').addEventListener('change', (e) => document.body.classList.toggle('shadow-contact', e.target.checked));

function setNeighbourMode(m) {
  if (m === neighbourMode) return;
  neighbourMode = m;
  document.body.dataset.neighbour = m; // Overlap: the other scenes dim while the active one is edited (styles.css)
  document.querySelectorAll('#neighbourSeg button').forEach((b) => b.classList.toggle('active', b.dataset.neighbour === m));
  if (m === 'shift') layoutGenScenes(); // re-align straight away
  updateOverlapHide();
}
document.getElementById('neighbourSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setNeighbourMode(b.dataset.neighbour);
});

/** Lay the row out around the active scene (Shift mode). While cropping, and in Overlap mode, the neighbours stay
    put (see shiftNeighbours); Overlap only places a new generated scene, right of the scene before it. */
function layoutGenScenes() {
  if (crop) return linkActiveScene();
  if (neighboursStay()) { placeNewGenScenes(); return linkActiveScene(); }
  // Shift: a grid. Columns -1…3 (the key scenes are columns 0–2 of row 0, the extra scenes fill the cells around
  // them), each followed by one column per result of its scenes; rows -1, 0, 1. Every column is as wide as its widest
  // scene and every row as tall as its tallest; scenes are centred in their cells, with SCENE_GAP between cells and
  // GEN_GAP before a result. The active scene's cell is centred on the origin, so a resize grows from its centre.
  // With only the key row this is the old row layout exactly.
  // The active scene counts at its final size, so the neighbours jump straight there even while it animates
  const size = (it) => (it.g ? { w: it.g.w, h: it.g.h } : it.el === scene ? (sizeTween ? sizeTween.to : sceneCur) : sceneStates.get(it.el).cur);
  const cellOf = (el) => { const i = baseScenes.indexOf(el); return i >= 0 ? [i, 0] : el._cell; };
  const scenes = extrasOn ? allScenes : baseScenes;
  const cols = [];
  for (let c = -1; c <= 3; c++) {
    const members = scenes.filter((el) => cellOf(el)[0] === c);
    if (!members.length) continue;
    cols.push({ gen: false, items: members.map((el) => ({ el, r: cellOf(el)[1] })) });
    const lists = members.map((el) => genScenes.filter((g) => g.src === el));
    const n = Math.max(0, ...lists.map((l) => l.length));
    for (let k = 0; k < n; k++) {
      cols.push({ gen: true, items: members.flatMap((el, j) => (lists[j][k] ? [{ el: lists[j][k].el, g: lists[j][k], r: cellOf(el)[1], k }] : [])) });
    }
  }
  const all = cols.flatMap((col, ci) => col.items.map((it) => Object.assign(it, { ci }, size(it))));
  const colW = cols.map((col) => Math.max(...col.items.map((it) => it.w)));
  const rows = [...new Set(all.map((it) => it.r))].sort((a, b) => a - b);
  const rowH = Object.fromEntries(rows.map((r) => [r, Math.max(...all.filter((it) => it.r === r).map((it) => it.h))]));
  const act = all.find((it) => it.el === scene);
  const cx = [];   // column centres
  cx[act.ci] = 0;
  for (let i = act.ci + 1; i < cols.length; i++) cx[i] = cx[i - 1] + colW[i - 1] / 2 + (cols[i].gen ? GEN_GAP : SCENE_GAP) + colW[i] / 2;
  for (let i = act.ci - 1; i >= 0; i--) cx[i] = cx[i + 1] - colW[i + 1] / 2 - (cols[i + 1].gen ? GEN_GAP : SCENE_GAP) - colW[i] / 2;
  const cy = {};   // row centres
  const ri = rows.indexOf(act.r);
  cy[act.r] = 0;
  for (let i = ri + 1; i < rows.length; i++) cy[rows[i]] = cy[rows[i - 1]] + rowH[rows[i - 1]] / 2 + SCENE_GAP + rowH[rows[i]] / 2;
  for (let i = ri - 1; i >= 0; i--) cy[rows[i]] = cy[rows[i + 1]] - rowH[rows[i + 1]] / 2 - SCENE_GAP - rowH[rows[i]] / 2;
  for (const it of all) { it.x = cx[it.ci] - it.w / 2; it.y = cy[it.r] - it.h / 2; }
  for (const it of all) {
    if (it.el === scene) continue;
    it.el.style.transition = 'none';   // neighbours jump to their new place, no animation
    Object.assign(it.el.style, { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px`, height: `${it.h}px` });
    if (it.g) {
      it.g.x = it.x; it.g.y = it.y;
      // linked to the scene (or result) before it in the same row
      const prev = all.find((q) => q.r === it.r && (it.k === 0 ? q.el === it.g.src : q.g && q.g.src === it.g.src && q.k === it.k - 1));
      const prevRight = prev.x + prev.w;
      Object.assign(it.g.line.style, { left: `${prevRight}px`, top: `${prev.y + prev.h / 2}px`, width: `${Math.max(0, it.x - prevRight)}px` });
    }
  }
}

/** Cropping: the world shifts under the camera to keep the active scene centred, so the neighbours shift
    the same amount and stay where they are on screen; they are not re-aligned to the new size. */
function shiftNeighbours(dx, dy) {
  for (const el of sceneStates.keys()) {
    el.style.left = `${parseFloat(el.style.left) + dx}px`;
    el.style.top = `${parseFloat(el.style.top) + dy}px`;
  }
  for (const g of genScenes) {
    g.x += dx; g.y += dy;
    Object.assign(g.el.style, { left: `${g.x}px`, top: `${g.y}px` });
    g.line.style.left = `${parseFloat(g.line.style.left) + dx}px`;
    g.line.style.top = `${parseFloat(g.line.style.top) + dy}px`;
  }
  linkActiveScene();
}
/** The connection line from the active scene to its first result starts at the scene's right edge. */
/** Overlap mode: a new generated scene goes GEN_GAP right of the scene before it; nothing else moves. */
function placeNewGenScenes() {
  const row = sceneRow();
  row.forEach((it, i) => {
    if (!it.g || it.g.x !== undefined) return;
    const prev = row[i - 1];
    const pw = prev.el === scene ? sceneCur.w : prev.g ? prev.g.w : sceneStates.get(prev.el).cur.w;
    const ph = prev.el === scene ? sceneCur.h : prev.g ? prev.g.h : sceneStates.get(prev.el).cur.h;
    const pl = prev.el === scene ? -sceneCur.w / 2 : parseFloat(prev.el.style.left);
    const pcy = (prev.el === scene ? -sceneCur.h / 2 : parseFloat(prev.el.style.top)) + ph / 2;
    const { w, h } = it.g;
    Object.assign(it.g, { x: pl + pw + GEN_GAP, y: pcy - h / 2 });
    it.el.style.transition = 'none';
    Object.assign(it.el.style, { left: `${it.g.x}px`, top: `${it.g.y}px`, width: `${w}px`, height: `${h}px` });
    Object.assign(it.g.line.style, { left: `${pl + pw}px`, top: `${pcy}px`, width: `${GEN_GAP}px` });
  });
}

function linkActiveScene() {
  updateOverlapHide();
  const g = genScenes.find((q) => q.src === scene);
  if (!g) return;
  const left = sceneCur.w / 2;
  Object.assign(g.line.style, { left: `${left}px`, width: `${Math.max(0, g.x - left)}px` });
}

function generate() {
  const src = scene.querySelector('.scene-img')?.getAttribute('src');
  // The result fills the whole output frame (a generated image has no empty bars): the scene's
  // image as placed by hand (Mix anchor), scaled to cover the output size, centred
  const r = sceneRect();
  if (!mixAnchor) setMixAnchor();
  const out = gen.custom ? { w: Math.round(r.w), h: Math.round(r.h) } : (([w, h]) => ({ w, h }))(dims(gen.ratio, gen.res));
  const img = imageFitTarget(mixAnchor.img, out, 'fill');

  if (crop) exitCrop();
  setEditing(scene, false);               // panels hide, scene returns to its original size
  const s1 = sceneRect();

  const g = { src: scene, w: out.w, h: out.h }; // placed after this scene's earlier results; the rest of the row moves over
  const n = ++genCount;
  g.el = document.createElement('div');
  g.el.className = 'gen-scene loading entering';
  g.el.innerHTML = `
    <div class="gs-head"><span class="scene-name">${scene.querySelector('.scene-name').textContent} - generating</span></div>
    <div class="gen-stack">${'<span></span>'.repeat(Math.min(3, Math.max(0, gen.count - 1)))}</div>
    <div class="gen-frame">
      ${src ? `<img class="gen-img" src="${src}" alt="" draggable="false" style="left:calc(50% + ${img.x - img.w / 2}px);top:calc(50% + ${img.y - img.h / 2}px);width:${img.w}px;height:${img.h}px" />` : ''}
      <div class="gen-loading"><img src="icon/loading.svg" alt="" /><b>Generating</b><span>It should take around 1 minute</span></div>
    </div>`;
  g.line = document.createElement('div');
  g.line.className = 'gen-link entering';
  world.prepend(g.line);
  world.appendChild(g.el);
  genScenes.push(g);
  layoutGenScenes();
  requestAnimationFrame(() => requestAnimationFrame(() => { g.el.classList.remove('entering'); g.line.classList.remove('entering'); }));

  // Push the current scene to the left: frame it + every scene generated from it
  const mine = genScenes.filter((q) => q.src === scene);
  const x0 = -s1.w / 2, x1 = g.x + g.w;
  const y0 = Math.min(s1.y, ...mine.map((q) => q.y)), y1 = Math.max(s1.y + s1.h, ...mine.map((q) => q.y + q.h));
  fitRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, !tune.animate, undefined, 80);

  setTimeout(() => {
    g.el.classList.remove('loading');
    g.el.querySelector('.scene-name').textContent = `Scene ${n}`;
  }, GEN_LOAD_MS);
}
document.querySelector('.generate-main').addEventListener('click', (e) => { e.stopPropagation(); generate(); });

/** Editing state: task bar + generation settings open and the scene's × shown. Leaving it hides
    the panels; the scene then shows its options menu on hover, whose Edit button comes back here. */
function setEditing(sceneEl, on) {
  if (on && sceneEl !== scene) {          // editing another scene: the current one leaves edit mode first
    if (scene.classList.contains('editing')) setEditing(scene, false);
    activateScene(sceneEl);
  }
  if (!on && crop) exitCrop();            // confirm a crop in progress before leaving
  // Preview mode toolbar: Select, Hand, Annotate, Section (edit tools come back in edit mode)
  document.body.classList.toggle('preview-mode', !on);
  if (on && (tool === 'annotate' || tool === 'section')) setTool('select');
  if (!on && !['select', 'hand', 'annotate', 'section'].includes(tool)) setTool('select');
  const was = sceneEl.classList.contains('editing');
  sceneEl.classList.toggle('editing', on);
  // Outside edit mode the scene shows its original size; edit mode shows the resized one
  if (sceneEl === scene && was !== on) {
    // Leaving: remember how the image sits in the edit-mode frame. Coming back: put it back exactly
    // as it was, instead of working the display rule out again.
    if (!on) editImageSnapshot = { ...images.get(scene) };
    // Each scene keeps its own mode and size (sceneStates): a scene opened for the first time starts in
    // Auto-adapt; going back to a scene, after editing others or not, brings back the mode it had.
    // Preview (not editing): the image exactly as originally placed, none of the user's edits
    snapSceneSize(on ? editImageSnapshot : 'original');
  }
  sceneEl.classList.toggle('selected', on); // edit mode = scene selected, until ×
  if (!on) sceneEl.classList.remove('image-selected');
  setPanelsVisible(on);
  updateOverlapHide(); // Hide mode: the overlapped scenes come back when editing ends
  // Opening edit mode zooms so the scene fills ~60% of the view (Fit occupancy), centred between the panels.
  // Instant: the view jumps there, no zoom animation
  if (on && !was) fitRect(sceneRect(), true);
}
// Scene × leaves editing: closes both the task bar and the generation settings
document.querySelectorAll('.scene-close').forEach((btn) =>
  btn.addEventListener('click', (e) => { e.stopPropagation(); setEditing(btn.closest('.scene'), false); })
);
// Options menu → Edit (3rd, blue) opens editing again
document.querySelectorAll('.sm-edit').forEach((btn) =>
  btn.addEventListener('click', (e) => { e.stopPropagation(); setEditing(btn.closest('.scene'), true); })
);
// Panel's own × closes only the settings panel
document.getElementById('genClose').addEventListener('click', () => genPanel.classList.add('is-hidden'));

// Task selection
document.querySelectorAll('.task').forEach((t) =>
  t.addEventListener('click', () => {
    document.querySelectorAll('.task.active').forEach((a) => a.classList.remove('active'));
    t.classList.add('active');
  })
);

/* Resolution + aspect ratio */
const RATIOS = [
  { name: 'Square', w: 1, h: 1 },
  { name: 'Portrait', w: 3, h: 4 },
  { name: 'Landscape', w: 4, h: 3 },
  { name: 'Story', w: 9, h: 16 },
  { name: 'Widescreen', w: 16, h: 9 },
  // Banners: exact pixel sizes (not affected by 1K/2K/4K); the list shows their ratio after the name
  { name: 'Banner', px: [5632, 704], showRatio: true },
  { name: 'Vertical Banner', px: [704, 5632], showRatio: true },
  // Model presets: exact pixel sizes, not affected by 1K/2K/4K
  { name: 'Widescreen', model: 'Nano Banana Pro', px: [3072, 1344], image: 'long' },
  { name: 'Widescreen', model: 'Nano Banana 2.1', px: [3168, 1344], image: 'long' },
  { name: 'Landscape', model: 'Nano Banana Pro', px: [2688, 1536] },
  { name: 'Landscape', model: 'Nano Banana 2.1', px: [2752, 1536] },
  { name: 'Classic', model: 'Nano Banana Pro', px: [2368, 1728] },
  { name: 'Classic', model: 'Qwen', px: [2048, 1536] },
];
for (const r of RATIOS) if (r.px) [r.w, r.h] = r.px;
const gen = { res: 2, ratio: RATIOS[0], count: 4, display: 'mix', liveScene: true, custom: false }; // display: keep | fit | fill | mix
// liveScene (= size pill Auto mode): on → the current scene shows the selected ratio/size;
// off → the current scene goes back to its original size, the selection only applies to newly generated scenes.

/** Name in the ratio list / field: banners add their ratio ("Banner 8:1"). */
function ratioMenuName(r) {
  if (!r.showRatio) return r.name;
  const g = (a, b) => (b ? g(b, a % b) : a), k = g(r.w, r.h);
  return `${r.name} ${r.w / k}:${r.h / k}`;
}
function dims(r, res) {
  if (r.px) return [...r.px]; // fixed-size preset (model sizes, banners)
  // long edge = res × 1024, rounded to multiples of 64
  const long = res * 1024;
  const s = long / Math.max(r.w, r.h);
  const snap = (v) => Math.round(v / 64) * 64;
  return [snap(r.w * s), snap(r.h * s)];
}
function shapeStyle(r, box = 18) {
  const k = box / Math.max(r.w, r.h);
  // at least 4px thick, so very long ratios (banners) still read as an outlined box
  return `width:${Math.max(4, Math.round(r.w * k))}px;height:${Math.max(4, Math.round(r.h * k))}px`;
}
function renderGen() {
  renderCustom();
  if (typeof renderCropMode === 'function' && document.getElementById('iconFixMode')) renderCropMode();
  if (gen.custom) return;
  const [w, h] = dims(gen.ratio, gen.res);
  document.getElementById('ratioName').innerHTML = ratioMenuName(gen.ratio) + (gen.ratio.model ? ` <span class="ratio-model">${gen.ratio.model}</span>` : '');
  document.getElementById('resSeg').classList.toggle('is-fixed', !!gen.ratio.px);
  document.getElementById('ratioDims').textContent = `${w}x${h}`;
  // Centre the shape in a fixed 18px slot so the name (and the note under it) always start at the same x
  const sw = 18 * gen.ratio.w / Math.max(gen.ratio.w, gen.ratio.h);
  document.getElementById('ratioShape').style.cssText = `${shapeStyle(gen.ratio)};margin:0 ${(18 - Math.round(sw)) / 2}px`;
  document.querySelectorAll('#resSeg button').forEach((b) => b.classList.toggle('active', +b.dataset.res === gen.res));
  document.getElementById('countVal').textContent = gen.count;
  document.getElementById('countDec').disabled = gen.count <= 1;
  document.getElementById('countInc').disabled = gen.count >= 8;
}

document.getElementById('resSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && !gen.custom) { gen.res = +b.dataset.res; renderGen(); syncSceneToSelection(); }
});
document.getElementById('countDec').addEventListener('click', () => { gen.count = Math.max(1, gen.count - 1); renderGen(); });
document.getElementById('countInc').addEventListener('click', () => { gen.count = Math.min(8, gen.count + 1); renderGen(); });

/** Resize the current scene to the selection, unless the scene has its own size (Fix mode). */
function syncSceneToSelection() {
  if (gen.liveScene) { sceneCustom = null; applySceneSize(); }
  renderGen(); // a picked preset clears the "custom size" note
}

const ratioMenu = document.getElementById('ratioMenu');
document.body.appendChild(ratioMenu); // escape the panel: backdrop-filter traps position:fixed
document.getElementById('ratioBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  ratioMenu.innerHTML = RATIOS.map((r, i) => {
    const [w, h] = dims(r, gen.res);
    // One flat list: no "Model sizes" header / divider, and no model name under the ratio name
    return `<button data-i="${i}" class="${r === gen.ratio && !gen.custom ? 'active' : ''}">
      <span style="width:18px;display:flex;justify-content:center"><span class="ratio-shape" style="${shapeStyle(r, 16)}"></span></span>
      <span class="ratio-name">${ratioMenuName(r)}</span><span class="ratio-dims">${w}x${h}</span></button>`;
  }).join('') + `<button data-custom="1" class="ratio-custom${gen.custom ? ' active' : ''}"><span class="ratio-name">Custom</span></button>`;
  const r = e.currentTarget.getBoundingClientRect();
  Object.assign(ratioMenu.style, { left: `${r.left}px`, top: `${r.bottom + 6}px`, width: `${r.width}px` });
  ratioMenu.style.setProperty('--menu-top', `${r.bottom + 6}px`); // cap the height to the viewport, scroll the rest
  ratioMenu.hidden = !ratioMenu.hidden;
});
document.querySelector('.gen-scroll').addEventListener('scroll', () => { ratioMenu.hidden = true; });
ratioMenu.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.custom) return enterCustom();
  if (b) { gen.custom = false; gen.ratio = RATIOS[+b.dataset.i]; renderGen(); syncSceneToSelection(); }
});
document.addEventListener('click', () => { ratioMenu.hidden = true; });
/* ───────── Scene size follows the selected output size ───────── */
let scene = document.getElementById('scene-1'); // the active scene (see activateScene)

/* The scene's own size: what it was created with (Square 2K here). "Show scene in output ratio"
   previews the selection on it; turning the toggle off returns it to this original size. */
const sceneOrigin = { ratio: gen.ratio, res: gen.res };
/** Ratio + resolution the scene should show right now. */
function sceneSpec() {
  return gen.liveScene ? { ratio: gen.ratio, res: gen.res } : sceneOrigin;
}

let sceneCustom = null;    // { w, h } the scene shows a hand-set size (cleared by the next ratio / size change)
let sceneOwnCustom = null; // { w, h } the size you last cropped to: the scene's own size from then on, so
                           // "Show scene in output ratio" off returns to it (instead of the original Square 2K)

function sceneRect() {
  if (!scene.classList.contains('editing')) {   // view mode: the scene's original size (before any resize)
    const [w, h] = dims(sceneOrigin.ratio, sceneOrigin.res);
    return { x: -w / 2, y: -h / 2, w, h };
  }
  if (sceneCustom) return { x: -sceneCustom.w / 2, y: -sceneCustom.h / 2, ...sceneCustom };
  const { ratio, res } = sceneSpec();
  const [w, h] = dims(ratio, res);
  return { x: -w / 2, y: -h / 2, w, h };   // scene stays centered on the world origin
}

let sceneCur = { w: 0, h: 0 }; // rendered scene size (world px)

function setSceneBox(w, h) {
  sceneCur = { w, h };
  if (scene.classList.contains('no-image')) layoutLayers(scene); // the layer group follows the frame, not an image
  if (typeof layoutGenScenes === 'function') layoutGenScenes(); // connection line starts at the frame's right edge
  Object.assign(scene.style, { left: `${-w / 2}px`, top: `${-h / 2}px`, width: `${w}px`, height: `${h}px` });
  const pw = scene.querySelector('.sp-w'), ph = scene.querySelector('.sp-h'); // size pill text
  if (pw) { pw.textContent = Math.round(w); ph.textContent = Math.round(h); }
}

/* Sample images: some presets bring their own sample (the widescreen model sizes use the long one).
   Only swaps while the scene shows a sample — an image you dropped in is never replaced. */
const SAMPLE_IMAGES = {
  square: { src: 'assets/scene-sample.jpg', w: 1, h: 1 },
  long: { src: 'assets/long%20sample.png', w: 3072, h: 1344 },
};
new Image().src = SAMPLE_IMAGES.long.src; // preload, so the swap doesn't flash
scene._sample = 'square';

function syncSampleImage(r) {
  const want = scene.classList.contains('editing') ? sceneSpec().ratio.image || 'square' : 'square'; // preview: the original sample
  if (!scene._sample || scene._sample === want) return;
  const img = SAMPLE_IMAGES[want];
  const k = Math.max(r.w / img.w, r.h / img.h); // new image covers the new frame, centered
  setImage(scene, img.src, img.w * k, img.h * k);
  scene._sample = want;
}

/* Prototype option: re-fit the zoom when the scene size changes ('fit', default) or keep it ('keep') */
let zoomOnResize = 'keep';
function setZoomOnResize(m) {
  zoomOnResize = m;
  document.querySelectorAll('#zoomOnResizeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.zoomresize === m));
}
/* Prototype option: size pill style — 'compact' (icon + value) or 'labeled' (icon + mode name + value) */
function setPillStyle(v) {
  document.body.dataset.pill = v;
  document.querySelectorAll('#pillStyleSeg button').forEach((b) => b.classList.toggle('active', b.dataset.pill === v));
  if (typeof sizeAnchored !== 'undefined') sizeAnchored = false; // re-centre the pill at its new width
}
document.getElementById('pillStyleSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setPillStyle(b.dataset.pill);
});
document.getElementById('zoomOnResizeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setZoomOnResize(b.dataset.zoomresize);
});
/** Camera follow for a scene resize: skipped in Keep zoom (the initial instant layout still fits). */
function fitRectOnResize(r, instant, startTime, snap = instant) {
  if (zoomOnResize === 'keep' && !instant) return;
  fitRect(r, instant || snap, startTime);
}

/** The user changed the scene's ratio or size: from now on it lifts off the others with a drop shadow while it's
    edited (Overlap; styles.css .resized). Kept per scene. */
function markResized() { scene.classList.add('resized'); }

function applySceneSize(instant = false) {
  if (!instant) markResized();
  const r = sceneRect();
  syncSampleImage(r);
  scene.dataset.size = `${r.w}×${r.h}`;

  const snap = instant || !tune.animate; // animation switched off in Transition settings → jump
  if (snap || tune.cameraMode !== 'sync') {
    // Follow mode / instant: CSS transition on the frame, camera eases on its own
    sizeTween = null;
    scene.classList.toggle('no-anim', snap);
    setSceneBox(r.w, r.h);
    if (restoreImage) fitImageToScene(scene, r, restoreImage);
    else if (gen.display !== 'keep' && !instant) fitImageToScene(scene, r);
    fitRectOnResize(r, instant, undefined, snap);
    if (snap) requestAnimationFrame(() => requestAnimationFrame(() => scene.classList.remove('no-anim')));
    return;
  }

  // Sync mode: frame, image and camera share one JS timeline. Sizes interpolate
  // geometrically, like the zoom, so on-screen size = size × zoom changes monotonically
  // (and stays constant when it should, e.g. 2K → 4K at the same ratio).
  scene.classList.add('no-anim');
  scene.classList.remove('img-anim');
  const m = images.get(scene);
  let img = null;
  if (restoreImage || gen.display !== 'keep') {
    img = { from: { ...m }, to: restoreImage ? { ...restoreImage } : imageFitTarget(m, r) };
    if (!tune.imageAnim) { Object.assign(m, img.to); applyImage(scene); img = null; }
  }
  const t0 = performance.now(); // one shared start time for frame, image and camera
  sizeTween = {
    from: { ...sceneCur }, to: { w: r.w, h: r.h }, img,
    t0, dur: Math.max(1, tune.duration * tune.slowmo), ease: easingFn(),
  };
  fitRectOnResize(r, false, t0);
  animate();
}

function stepSizeTween(now) {
  const t = sizeTween;
  if (!t) return false;
  const p = Math.min(1, Math.max(0, (now - t.t0) / t.dur));
  const e = t.ease(p);
  const geo = (a, b) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * e);
  const lin = (a, b) => a + (b - a) * e;
  setSceneBox(geo(t.from.w, t.to.w), geo(t.from.h, t.to.h));
  if (t.img) {
    const m = images.get(scene), f = t.img.from, g = t.img.to;
    Object.assign(m, { w: geo(f.w, g.w), h: geo(f.h, g.h), x: lin(f.x, g.x), y: lin(f.y, g.y) });
    applyImage(scene);
  }
  if (p < 1) return true;
  setSceneBox(t.to.w, t.to.h);
  if (t.img) { Object.assign(images.get(scene), t.img.to); applyImage(scene); }
  sizeTween = null;
  scene.classList.remove('no-anim');
  return false;
}

/* ───────── Image inside a scene ─────────
   Own world size (w, h) and offset (x, y) of its center from the scene center.
   Independent of the frame: resizing the scene never moves or scales the image. */
const images = new WeakMap(); // scene element → { x, y, w, h }

function applyImage(sceneEl) {
  const m = images.get(sceneEl);
  sceneEl.style.setProperty('--img-w', `${m.w}px`);
  sceneEl.style.setProperty('--img-h', `${m.h}px`);
  sceneEl.style.setProperty('--img-x', `${m.x}px`);
  sceneEl.style.setProperty('--img-y', `${m.y}px`);
  layoutLayers(sceneEl);
}

const originalImages = new WeakMap(); // scene → the image box as first placed (preview mode shows this)
function setImage(sceneEl, src, w, h) {
  images.set(sceneEl, { x: 0, y: 0, w, h });
  originalImages.set(sceneEl, { x: 0, y: 0, w, h });
  relinkLayers(sceneEl); // layers stay where they are, now attached to the new image
  if (sceneEl === scene) setMixAnchor(sceneEl); // a newly placed image is Mix's new original
  else if (sceneStates.has(sceneEl)) Object.assign(sceneStates.get(sceneEl), { anchor: null, snap: null });
  applyImage(sceneEl);
  if (src) {
    sceneEl.querySelectorAll('.scene-img').forEach((img) => { img.src = src; });
    sceneEl.style.setProperty('--thumb', `url("${src}")`); // "Generate more" button thumbnail
  }
}

/** Image size/position for the current display mode, centered in rect r, proportions kept.
    fit  — the whole image is visible (contain): scale = min(frame / image)
    fill — the image covers the whole frame (cover): scale = max(frame / image) */
function imageFitTarget(m, r, mode = gen.display) {
  if (mode === 'mix') return mixTarget(r).box;
  const sx = r.w / m.w, sy = r.h / m.h;
  const k = mode === 'fill' ? Math.max(sx, sy) : Math.min(sx, sy);
  return { x: 0, y: 0, w: m.w * k, h: m.h * k };
}

function fitImageToScene(sceneEl, r = sceneRect(), box = null) {
  const m = images.get(sceneEl);
  Object.assign(m, box ? { ...box } : imageFitTarget(m, r));
  if (tune.imageAnim && tune.animate) sceneEl.classList.add('img-anim');
  applyImage(sceneEl);
  clearTimeout(sceneEl._imgAnimT);
  sceneEl._imgAnimT = setTimeout(() => sceneEl.classList.remove('img-anim'), tune.duration * tune.slowmo + 40);
}

/* ───────── Mix display mode ─────────
   Always worked out from the ANCHOR: the image as it was when it was last placed or edited by hand
   (not from the result of the previous ratio switch), so switching back restores it exactly.
   Rules, checked in this order against the new scene size:
   1. Image smaller than the scene on both sides (w < W and h < H) → keep: no resize, same size and position.
   2. Image ratio and scene ratio differ by ≤ threshold             → fill: cover the scene, centered (small edge crop, no gap).
   3. Otherwise (image bigger, or touching one side with a big ratio change) → fit: whole image visible, centered.
   "Smaller on both sides" is strict, so an image that already spans the scene on one side
   (e.g. 3072×1344 in 3168×1344) still gets the near-ratio fill instead of a thin gap. */
let mixAnchor = null; // { img: {x,y,w,h} }

function setMixAnchor(sceneEl = scene) {
  mixAnchor = { img: { ...images.get(sceneEl) } };
}

function mixTarget(r) {
  if (!mixAnchor) setMixAnchor();
  const a = mixAnchor.img;
  const ra = a.w / a.h, rb = r.w / r.h;
  const diff = (Math.max(ra, rb) / Math.min(ra, rb) - 1) * 100; // % ratio difference, image vs scene
  if (a.w < r.w - 0.5 && a.h < r.h - 0.5) return { mode: 'keep', diff, box: { ...a } };
  if (diff <= tune.mixThreshold + 1e-9) return { mode: 'fill', diff, box: imageFitTarget(a, r, 'fill') };
  return { mode: 'fit', diff, box: imageFitTarget(a, r, 'fit') };
}

/** Briefly show which rule Mix picked, next to the scene name. */
function showMixHint(r) {
  const t = mixTarget(r), a = mixAnchor.img, hint = scene.querySelector('.scene-hint');
  const size = `${Math.round(a.w)}×${Math.round(a.h)}`;
  const why = t.mode === 'fill' ? `ratio diff ${t.diff.toFixed(1)}% ≤ ${tune.mixThreshold}%`
    : t.mode === 'keep' ? `image ${size} is smaller than the scene`
    : `image ${size} is bigger, ratio diff ${t.diff.toFixed(1)}%`;
  hint.textContent = `Mix → ${t.mode[0].toUpperCase() + t.mode.slice(1)} · ${why}`;
  hint.classList.add('show');
  clearTimeout(hint._t);
  hint._t = setTimeout(() => hint.classList.remove('show'), 2500);
}

function setDisplayMode(mode) {
  gen.display = mode;
  if (mode === 'mix') setMixAnchor(); // the current state becomes the original to work from
  document.querySelectorAll('#displaySeg button').forEach((b) => b.classList.toggle('active', b.dataset.display === mode));
  if (mode !== 'keep') fitImageToScene(scene); // apply right away to the current scene
}
document.getElementById('displaySeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setDisplayMode(b.dataset.display);
});

/* ───────── Extra layers on top of the image ─────────
   Every layer has a world box { x, y, w, h }: its center offset from the scene center (like the
   image) and its size. Each one belongs to a group (toggled together) and follows a resize rule:
   · keep    — the box never changes when the scene or image changes.
   · scale   — position and size are stored as fractions of the image, so it moves and stretches
               with every image change (Fit image, drag, handle resize).
   · uniform — position follows the image; size scales by the image's scale, proportions kept.
   · move    — center keeps its relative spot on the image; size never changes (stickers: fixed on screen at any zoom).
   · edges   — size never changes; the gaps to the image borders keep their proportion
               (left : right and top : bottom), so a layer near a corner stays near that corner.
   Text & shape use the "On resize" setting (keep | edges | scale). Selection boxes are uniform, stickers move. */
const LAYER_DEFS = [
  // Placed to match the reference layouts on the 2048×2048 sample image
  { id: 'text', group: 'design', cls: 'layer-text', label: 'Text layer', x: -333, y: -745, w: 1027, h: 284, fs: 200 },
  { id: 'shape', group: 'design', cls: 'layer-shape', label: 'NEW', x: 584, y: 650, w: 449, h: 449, fs: 148 },
  { id: 'sel-jar', group: 'stickers', rule: 'uniform', cls: 'layer-sel', x: 1, y: 38, w: 1014, h: 1166 },
  { id: 'sel-lemon', group: 'stickers', rule: 'uniform', cls: 'layer-sel blue', x: 710, y: 266, w: 454, h: 457 },
  // Stickers: w/h are SCREEN px (the SVGs' native size) — constant at every zoom level
  { id: 'sticker1', group: 'stickers', rule: 'move', cls: 'layer-sticker', src: 'assets/sticker1.svg', x: 199, y: 235, w: 106, h: 101 },
  { id: 'sticker2', group: 'stickers', rule: 'move', cls: 'layer-sticker', src: 'assets/sticker2.svg', x: 732, y: 301, w: 174, h: 152 },
];
const layerState = { show: false, mode: 'edges', stickers: false }; // text & shape keep their size, gaps to the image borders keep proportion
const sceneLayers = new WeakMap(); // scene → [{ def, box, rel, els }]

function initLayers(sceneEl) {
  const roots = sceneEl.querySelectorAll('.layer-root');
  const list = LAYER_DEFS.map((def) => {
    const els = [...roots].map((root) => {
      const el = document.createElement('div');
      el.className = `layer g-${def.group} ${def.cls}`;
      el.dataset.layer = def.id;
      if (def.src) el.innerHTML = `<img src="${def.src}" alt="" draggable="false" />`;
      else if (def.label) el.textContent = def.label;
      root.appendChild(el);
      return el;
    });
    return { def, box: { x: def.x, y: def.y, w: def.w, h: def.h }, rel: null, els };
  });
  sceneLayers.set(sceneEl, list);
  relinkLayers(sceneEl);
}

/** Attach every layer to the current image where it is right now. */
function relinkLayers(sceneEl) {
  const list = sceneLayers.get(sceneEl), m = images.get(sceneEl);
  if (!list || !m) return;
  for (const L of list) {
    const b = L.box;
    // gx/gy: share of the free space (image size − layer size) that lies before the layer,
    // i.e. leftGap / (leftGap + rightGap) and topGap / (topGap + bottomGap)
    const share = (pos, size, mPos, mSize) => {
      const free = mSize - size;
      return Math.abs(free) < 1e-6 ? 0.5 : (pos - size / 2 - (mPos - mSize / 2)) / free;
    };
    L.rel = {
      u: (b.x - m.x) / m.w, v: (b.y - m.y) / m.h, w: b.w, h: b.h, mw: m.w, mh: m.h,
      gx: share(b.x, b.w, m.x, m.w), gy: share(b.y, b.h, m.y, m.h),
    };
  }
}

const layerRule = (L) => L.def.rule || layerState.mode;

/* ───────── Scenes without an image (text & shape only) ─────────
   The text & shape layers move as ONE group, placed against the scene frame (there is no image to follow):
   the group box (all of them together) is never resized, and the gaps between it and the frame borders keep
   their proportion (left : right, top : bottom) — like "Keep size", with the group as the box and the frame
   as the reference. Inside the group the layers keep their exact positions. If the group is bigger than the
   frame it overflows (and is clipped by the frame). */
function frameOf(el) {
  return el === scene ? sceneCur : sceneStates.get(el)?.cur || { w: parseFloat(el.style.width), h: parseFloat(el.style.height) };
}
function linkLayerGroup(sceneEl) {
  const list = (sceneLayers.get(sceneEl) || []).filter((L) => L.def.group === 'design');
  if (!list.length) return;
  const F = frameOf(sceneEl);
  const l = Math.min(...list.map((L) => L.box.x - L.box.w / 2)), t = Math.min(...list.map((L) => L.box.y - L.box.h / 2));
  const gw = Math.max(...list.map((L) => L.box.x + L.box.w / 2)) - l, gh = Math.max(...list.map((L) => L.box.y + L.box.h / 2)) - t;
  // share of the free space (frame − group) before the group; the frame is centred on 0, 0
  const share = (pos, size, frame) => (Math.abs(frame - size) < 1e-6 ? 0.5 : (pos + frame / 2) / (frame - size));
  sceneEl._grp = { gx: share(l, gw, F.w), gy: share(t, gh, F.h), gw, gh, offs: new Map(list.map((L) => [L.def.id, { dx: L.box.x - l, dy: L.box.y - t }])) };
}

function layoutLayers(sceneEl) {
  const list = sceneLayers.get(sceneEl), m = images.get(sceneEl);
  if (!list || !m) return;
  const grp = sceneEl.classList.contains('no-image') && sceneEl._grp;
  let gl = 0, gt = 0;
  if (grp) { const F = frameOf(sceneEl); gl = -F.w / 2 + grp.gx * (F.w - grp.gw); gt = -F.h / 2 + grp.gy * (F.h - grp.gh); }
  for (const L of list) {
    const r = L.rel, rule = layerRule(L);
    const o = grp && grp.offs.get(L.def.id);
    if (o) {
      L.box = { x: gl + o.dx, y: gt + o.dy, w: L.box.w, h: L.box.h }; // no-image scene: the group moves, never resizes
    } else if (r && rule === 'edges') {
      // Fixed size; the gaps to the image borders keep the same proportion (left : right, top : bottom)
      L.box = {
        x: m.x - m.w / 2 + r.gx * (m.w - r.w) + r.w / 2,
        y: m.y - m.h / 2 + r.gy * (m.h - r.h) + r.h / 2,
        w: r.w, h: r.h,
      };
    } else if (r && rule !== 'keep') {
      const sx = m.w / r.mw, sy = m.h / r.mh;
      const k = rule === 'uniform' ? Math.sqrt(sx * sy) : 1; // same factor both ways keeps proportions
      L.box = {
        x: m.x + r.u * m.w, y: m.y + r.v * m.h,
        w: rule === 'scale' ? r.w * sx : r.w * k,
        h: rule === 'scale' ? r.h * sy : r.h * k,
      };
    }
    const b = L.box;
    for (const el of L.els) {
      el.style.setProperty('--lx', `${b.x}px`);
      el.style.setProperty('--ly', `${b.y}px`);
      el.style.setProperty('--lw', `${b.w}px`);
      el.style.setProperty('--lh', `${b.h}px`);
      if (L.def.fs) el.style.setProperty('--lfs', `${L.def.fs * (b.h / L.def.h)}px`);
    }
  }
}

function setLayersVisible(on) {
  layerState.show = on;
  scene.classList.toggle('show-layers', on);
  document.getElementById('layersToggle').checked = on;
  document.getElementById('layersModeRow').hidden = !on;
}

function setLayerMode(mode) {
  layerState.mode = mode;
  // Switching to a following mode attaches the text & shape to the image where they are right now
  if (mode !== 'keep') relinkLayers(scene);
  document.querySelectorAll('#layerModeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
}

/** Stickers & selection boxes. Their rule is "image fits, overlays follow", so this switches Keep to Fit. */
function setStickersVisible(on) {
  layerState.stickers = on;
  scene.classList.toggle('show-stickers', on);
  document.getElementById('stickersToggle').checked = on;
  if (on && gen.display === 'keep') setDisplayMode('fit'); // Fill also works: overlays follow the image either way
}

document.getElementById('layersToggle').addEventListener('change', (e) => setLayersVisible(e.target.checked));
document.getElementById('stickersToggle').addEventListener('change', (e) => setStickersVisible(e.target.checked));
document.getElementById('layerModeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setLayerMode(b.dataset.mode);
});

/* Drag: body moves; edge handles stretch one axis; corners scale proportionally (Shift = free) */
const HANDLE_DIR = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };
let imgDrag = null;

function startImageDrag(e, sceneEl) {
  sceneEl.classList.remove('img-anim');
  const handle = e.target.closest('.handle')?.dataset.h;
  imgDrag = {
    scene: sceneEl,
    mode: handle ? 'resize' : 'move',
    dir: handle ? HANDLE_DIR[handle] : null,
    sx: e.clientX, sy: e.clientY,
    start: { ...images.get(sceneEl) },
    cursor: getComputedStyle(e.target).cursor,
  };
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  canvas.style.cursor = imgDrag.mode === 'move' ? 'move' : imgDrag.cursor;
  canvas.classList.add('dragging-image');
}

function moveImageDrag(e) {
  const d = imgDrag, s = d.start, m = images.get(d.scene);
  const dx = (e.clientX - d.sx) / cam.z;   // screen → world
  const dy = (e.clientY - d.sy) / cam.z;

  if (d.mode === 'move') {
    m.x = s.x + dx;
    m.y = s.y + dy;
  } else {
    const [hx, hy] = d.dir;
    const minSize = 16 / cam.z;
    let w = hx ? Math.max(minSize, s.w + hx * dx) : s.w;
    let h = hy ? Math.max(minSize, s.h + hy * dy) : s.h;
    if (hx && hy && !e.shiftKey) {
      // proportional: follow whichever axis moved further, relative to its size
      const k = Math.max(w / s.w, h / s.h);
      w = Math.max(minSize, s.w * k);
      h = w * (s.h / s.w);
    }
    // keep the opposite edge / corner fixed
    m.x = s.x - (hx * s.w) / 2 + (hx * w) / 2;
    m.y = s.y - (hy * s.h) / 2 + (hy * h) / 2;
    m.w = w;
    m.h = h;
  }
  applyImage(d.scene);
}

function endImageDrag(e) {
  if (imgDrag) setMixAnchor(imgDrag.scene); // a manual edit becomes Mix's new original
  imgDrag = null;
  canvas.style.cursor = '';
  canvas.classList.remove('dragging-image');
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
}

/* ───────── Scene name: click selects the scene, double-click crops it ─────────
   Cropping resizes the scene frame by hand. The image (and its layers) stay where they are on the
   canvas; only the frame moves. The scene is always kept centred on the world origin (the rest of
   the code relies on that), so every crop step shifts the image, layers and camera by the opposite
   amount — on screen nothing moves except the edge you drag. */
let crop = null;        // cropping state is on
let cropDrag = null;    // { mode: 'resize' | 'image', dir, sx, sy, start: {w, h}, applied: {x, y}, moved }
let cropSwallow = false;

function selectScene(sceneEl) {
  document.querySelectorAll('.scene').forEach((s) => s.classList.remove('selected', 'image-selected'));
  sceneEl.classList.add('selected');
}

document.querySelectorAll('.scene-name').forEach((name) => {
  name.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || tool !== 'select' || spaceDown) return;
    e.stopPropagation();          // not an image / frame click
    if (crop || !name.closest('.scene').classList.contains('editing')) return;
    selectScene(name.closest('.scene'));
  });
  name.addEventListener('dblclick', (e) => { e.stopPropagation(); if (cropTrigger === 'dblclick') enterCrop(name.closest('.scene')); });
});

function enterCrop(sceneEl) {
  if (crop || !sceneEl.classList.contains('editing')) return; // frame editing only in edit mode
  if (sizeTween) { sizeTween.t0 = -Infinity; stepSizeTween(performance.now()); } // finish a running resize
  selectScene(sceneEl);
  sceneEl.classList.remove('img-anim');
  crop = { scene: sceneEl, shift: { x: 0, y: 0 } };
  // Revert point: size + content as they are when cropping starts
  crop.start = {
    size: { w: Math.round(sceneCur.w), h: Math.round(sceneCur.h) },
    custom: sceneCustom && { ...sceneCustom }, own: sceneOwnCustom && { ...sceneOwnCustom },
    img: { ...images.get(sceneEl) }, anchor: mixAnchor && { img: { ...mixAnchor.img } },
    layers: (sceneLayers.get(sceneEl) || []).map((L) => ({ ...L.box })),
  };
  if (!resetPoint) captureResetPoint();
  sceneEl.classList.add('cropping', 'no-anim');
  updateRevert();
}

// Double-click on empty frame area (where the image doesn't reach) also starts cropping
document.querySelectorAll('.scene').forEach((s) => s.addEventListener('dblclick', (e) => {
  if (cropTrigger !== 'dblclick' || tool !== 'select' || e.target.closest('.image-target, .image-hit, .crop-box, button')) return;
  if (e.target.closest('.scene-frame')) enterCrop(s);
}));

function exitCrop() {
  if (!crop) return;
  const resized = crop.resized;
  crop.scene.classList.remove('cropping', 'no-anim', 'size-open');
  crop = null;
  document.body.classList.remove('tb-open');
  updateToolbarCrop();
  // Crop confirmed after a resize: the scene keeps its size, the ratio selection stays as it is,
  // and a tooltip under the ratio field says the output uses that ratio
  if (resized) { setLiveSceneOff(); showCustomTip(); markResized(); }
}

/** A customized scene keeps its own size: switch to Fix mode (without resizing). */
function setLiveSceneOff() {
  gen.liveScene = false;
  cropMode = 'fix';
  renderCropMode();
}

// Click anywhere outside the crop box (panels included) ends cropping. Inside the canvas that
// click does nothing else; panning (space / hand / middle mouse) keeps the cropping state.
document.addEventListener('pointerdown', (e) => {
  if (!crop || e.target.closest('.crop-box, .custom-size, .size-bar, .tb-bar, .tb-crop')) return; // typing W / H keeps cropping
  if (e.button === 1 || spaceDown || (tool === 'hand' && canvas.contains(e.target))) return;
  exitCrop();
  if (canvas.contains(e.target) && !e.target.closest('.toolbar, .zoom-ctrl, .floating')) cropSwallow = true;
}, true);

/** Move the whole scene content by (dx, dy) world px, and the camera the other way, so nothing moves on screen. */
function shiftSceneContent(sceneEl, dx, dy) {
  if (!dx && !dy) return;
  if (crop) { crop.shift.x += dx; crop.shift.y += dy; }
  const m = images.get(sceneEl);
  m.x += dx; m.y += dy;
  if (mixAnchor) { mixAnchor.img.x += dx; mixAnchor.img.y += dy; }
  for (const L of sceneLayers.get(sceneEl) || []) { L.box.x += dx; L.box.y += dy; }
  applyImage(sceneEl);
  cancelTween();
  cam.x -= dx * cam.z; cam.y -= dy * cam.z;
  target.x -= dx * cam.z; target.y -= dy * cam.z;
  gridOrigin.x += dx; gridOrigin.y += dy; // background dots don't move
  if (crop) markResized();               // dragging a crop edge resizes the scene
  if (crop || neighboursStay()) shiftNeighbours(dx, dy); // cropping / Overlap / Hide: the other scenes stay put on screen
  else layoutGenScenes();
  render();
}

/** Is the pointer over the (unclipped) image of the scene being cropped? */
function overCropImage(e) {
  const r = scene.querySelector('.scene-overflow').getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}
// Cropping: the move cursor only over the image (it can be dragged); the empty area has the default cursor
canvas.addEventListener('pointermove', (e) => {
  if (!crop || cropDrag) return;
  const box = scene.querySelector('.crop-box');
  box.style.cursor = overCropImage(e) ? 'move' : 'default';
});

function startCropDrag(e, handle) {
  e.preventDefault();
  if (document.activeElement?.matches('.size-bar input, .tb-bar input, .custom-size input')) document.activeElement.blur(); // let W / H follow the drag
  const h = handle || e.target.closest('.crop-h')?.dataset.h;
  // Inside the box: on the image → move the image under the box; on empty area → nothing (the box itself
  // doesn't move; only its edges and corners resize it)
  if (!h && !overCropImage(e)) { e.preventDefault(); return; }
  cropDrag = {
    mode: h ? 'resize' : 'image', dir: h ? HANDLE_DIR[h] : null,
    sx: e.clientX, sy: e.clientY, start: { ...sceneCur }, img: { ...images.get(scene) },
    applied: { x: 0, y: 0 }, moved: false,
  };
  canvas.setPointerCapture(e.pointerId);
  canvas.style.cursor = getComputedStyle(e.target).cursor;
  canvas.classList.add('dragging-image');
}

function moveCropDrag(e) {
  const d = cropDrag, s = d.start;
  if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) {
    d.moved = true;
    if (d.mode === 'image') document.body.classList.add('crop-dragging'); // moving the image: hide the size bars until release
    // resizing / moving the box: the pill stays on screen, W / H follow live
  }
  if (!d.moved) return;
  const dx = (e.clientX - d.sx) / cam.z, dy = (e.clientY - d.sy) / cam.z; // screen → world
  if (d.mode === 'image') {
    // The box stays; the image (and the layers that follow it) slides underneath
    const m = images.get(scene);
    m.x = d.img.x + dx; m.y = d.img.y + dy;
    return applyImage(scene);
  }
  // New frame rect in the coordinates the drag started in (frame was centred on 0, 0)
  let x0 = -s.w / 2, y0 = -s.h / 2, x1 = s.w / 2, y1 = s.h / 2;
  {
    const [hx, hy] = d.dir, min = 64; // smallest frame, world px
    if (hx < 0) x0 = Math.min(x0 + dx, x1 - min);
    if (hx > 0) x1 = Math.max(x1 + dx, x0 + min);
    if (hy < 0) y0 = Math.min(y0 + dy, y1 - min);
    if (hy > 0) y1 = Math.max(y1 + dy, y0 + min);
  }
  // Output size is whole pixels
  const w = Math.round(x1 - x0), h = Math.round(y1 - y0);
  if (d.mode === 'resize') {
    if (d.dir[0] < 0) x0 = x1 - w; else x1 = x0 + w;
    if (d.dir[1] < 0) y0 = y1 - h; else y1 = y0 + h;
  }
  // Re-centre: the content moves by -(new centre), minus what earlier steps already moved
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  shiftSceneContent(scene, -cx - d.applied.x, -cy - d.applied.y);
  d.applied = { x: -cx, y: -cy };
  sceneCustom = { w, h };
  sceneOwnCustom = sceneCustom; // a hand-set size becomes the scene's own size
  setSceneBox(w, h);
  scene.dataset.size = `${w}×${h}`;
  if (d.mode === 'resize') crop.resized = true; // the selection is matched when cropping ends
  if (gen.custom) renderCustom();                // Custom: W / H follow the drag live
  renderSizeControl();
}

function endCropDrag(e) {
  const moved = cropDrag.moved;
  updateRevert();
  document.body.classList.remove('crop-dragging'); // show the size bars again
  if (moved && cropDrag.mode === 'image') setMixAnchor(scene); // a manual image move is Mix's new original
  cropDrag = null;
  canvas.style.cursor = '';
  canvas.classList.remove('dragging-image');
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  if (!moved) exitCrop(); // a plain click (no drag) inside the box also ends cropping
}

/* ───────── Crop triggers (Prototype settings → Crop trigger) ─────────
   dblclick — double-click the scene name or empty frame area
   pill     — in edit mode, hovering the scene (no image selected) shows a Crop button next to ×
   cmd      — in edit mode, hold ⌘ (Ctrl) and drag the frame border; that drag resizes the crop right away.
              Hovering the border for 1s shows a hint. */
let cropTrigger = 'size';
function setCropTrigger(t) {
  cropTrigger = t;
  document.body.dataset.cropTrigger = t;
  document.querySelectorAll('#cropTriggerSeg button').forEach((b) => b.classList.toggle('active', b.dataset.trigger === t));
  clearBorderHover();
  updateToolbarCrop();
}
document.getElementById('cropTriggerSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setCropTrigger(b.dataset.trigger);
});
document.querySelectorAll('.crop-pill').forEach((btn) =>
  btn.addEventListener('click', (e) => { e.stopPropagation(); enterCrop(btn.closest('.scene')); })
);

const BORDER_ZONE = 6; // screen px on either side of the frame edge
const EDGE_CURSOR = { n: 'ns', s: 'ns', e: 'ew', w: 'ew', nw: 'nwse', se: 'nwse', ne: 'nesw', sw: 'nesw' };
/** Which frame edge / corner (n, ne, e, …) the pointer is on, for a scene in edit mode. */
function borderHit(e) {
  if (e.target.closest('.handle, button, .floating, .toolbar, .zoom-ctrl, .scene-size')) return null;
  if (!scene.classList.contains('editing') || scene.classList.contains('cropping')) return null;
  const r = scene.querySelector('.scene-frame').getBoundingClientRect(), x = e.clientX, y = e.clientY, z = BORDER_ZONE;
  if (x < r.left - z || x > r.right + z || y < r.top - z || y > r.bottom + z) return null;
  const v = Math.abs(y - r.top) <= z ? 'n' : Math.abs(y - r.bottom) <= z ? 's' : '';
  const h = Math.abs(x - r.left) <= z ? 'w' : Math.abs(x - r.right) <= z ? 'e' : '';
  return v || h ? { scene, h: v + h } : null;
}

/* Double-click the frame edge (any crop trigger): Auto-adapt → Resize scene mode, which starts cropping.
   Already in Resize scene mode → just start cropping. Capture phase, so it wins over other dblclicks. */
document.addEventListener('dblclick', (e) => {
  if (tool !== 'select' || !borderHit(e)) return;
  e.stopPropagation(); e.preventDefault();
  scene.classList.remove('image-selected');
  if (cropMode === 'auto') setCropMode('fix');
  else { enterCrop(scene); openSizeBar(); }
}, true);

const cropTip = document.getElementById('cropTip');
let tipTimer = null, tipEdge = null;
function showCropTip(e) {
  Object.assign(cropTip.style, { left: `${e.clientX - 84}px`, top: `${e.clientY + 20}px` }); // centred below the cursor
  cropTip.hidden = false;
}
function hideCropTip() { cropTip.hidden = true; }
function clearBorderHover() {
  clearTimeout(tipTimer); tipTimer = null; tipEdge = null;
  canvas.dataset.edge = '';
  hideCropTip();
}
function hoverBorder(e) {
  const hit = cropTrigger === 'cmd' && !crop && tool === 'select' && !spaceDown ? borderHit(e) : null;
  if (!hit) return tipEdge && clearBorderHover();
  canvas.dataset.edge = EDGE_CURSOR[hit.h];
  if (!cropTip.hidden) showCropTip(e);                      // follow the cursor once shown
  if (!tipEdge) { const ev = { clientX: e.clientX, clientY: e.clientY }; tipTimer = setTimeout(() => showCropTip(lastPointer || ev), 1000); }
  tipEdge = hit.h;
}
let lastPointer = null;
window.addEventListener('pointermove', (e) => { lastPointer = { clientX: e.clientX, clientY: e.clientY }; }, { passive: true });
canvas.addEventListener('pointerleave', clearBorderHover);

/* ───────── Aspect ratio → Custom ─────────
   Opens W / H fields with the scene's current size and puts the scene in the cropping state.
   Cropping on the canvas updates the fields live; typing in the fields resizes the frame
   (around its centre; the image stays where it is). Once the size differs from where Custom
   started, a note says the output will be the closest supported match. */
let customStart = null; // scene size when Custom was opened

function enterCustom() {
  ratioMenu.hidden = true;
  gen.custom = true;
  customStart = { w: Math.round(sceneCur.w), h: Math.round(sceneCur.h) };
  sceneCustom = { ...customStart };
  renderGen();
  const s = scene;
  if (!s.classList.contains('editing')) setEditing(s, true);
  enterCrop(s);
}

function renderCustom() {
  const on = gen.custom;
  document.getElementById('customSize').hidden = !on;
  document.getElementById('ratioBtn').classList.toggle('is-custom', on);
  document.getElementById('resSeg').classList.toggle('is-custom', on);
  genPanel.classList.toggle('is-custom', on);
  if (!on) {
    updateCustomTip();
    return;
  }
  document.getElementById('ratioName').textContent = 'Custom';
  const w = Math.round(sceneCur.w), h = Math.round(sceneCur.h);
  for (const [id, v] of [['customW', w], ['customH', h]]) {
    const el = document.getElementById(id);
    if (document.activeElement !== el) el.value = v; // don't fight the user's typing
  }
  updateCustomTip();
}

/* "Custom size" note under the aspect ratio field: shown while the scene is a custom size that doesn't match the
   selected output size (not while cropping, not with Aspect ratio → Custom). */
const customTip = document.getElementById('customTip');
let customTipOn = false; // kept in per-scene state; the note itself follows the scene size
function showCustomTip() { customTipOn = true; updateCustomTip(); }
function updateCustomTip() {
  const [pw, ph] = dims(gen.ratio, gen.res);
  const off = !gen.custom && !crop && !!sceneCustom && (Math.round(sceneCustom.w) !== pw || Math.round(sceneCustom.h) !== ph);
  customTip.hidden = !off;
  genPanel.classList.toggle('has-note', off);
}

function applyCustomInput() {
  const read = (id) => Math.round(+document.getElementById(id).value);
  const w = read('customW'), h = read('customH');
  if (!(w >= 64 && h >= 64 && w <= 8192 && h <= 8192)) return; // wait for a valid number
  sceneCustom = { w, h };
  sceneOwnCustom = sceneCustom; // a hand-set size becomes the scene's own size
  scene.classList.add('no-anim');
  setSceneBox(w, h);                 // resizes around the centre; image and layers stay put
  scene.dataset.size = `${w}×${h}`;
  if (crop) crop.resized = true;
  renderCustom();
  renderSizeControl();
  updateRevert();
  markResized();
  if (!crop) { setLiveSceneOff(); showCustomTip(); requestAnimationFrame(() => scene.classList.remove('no-anim')); }
}

/* ───────── Size pill / selection bar (Crop trigger "Size pill") ─────────
   Pill shows the scene's W x H. Click → it expands to the bar and the scene starts cropping.
   Dragging the crop updates W / H; typing W / H resizes the frame (around its centre).
   Lock keeps the W:H proportion while typing. Crop (or any click outside / Enter) finishes. */
let sizeLock = false;
const sizeEls = { pw: scene.querySelector('.sp-w'), ph: scene.querySelector('.sp-h') };
// Two bars share this logic: the size pill's bar under the scene, and the toolbar crop's bar
const sizeBars = [scene.querySelector('.size-bar'), document.querySelector('.tb-bar')].map((root) => ({
  root, w: root.querySelector('.sb-w'), h: root.querySelector('.sb-h'), lock: root.querySelector('.sb-lock'), crop: root.querySelector('.sb-crop'),
}));
function renderSizeControl() {
  const w = Math.round(sceneCur.w), h = Math.round(sceneCur.h);
  sizeEls.pw.textContent = w; sizeEls.ph.textContent = h;
  for (const bar of sizeBars) {
    if (document.activeElement !== bar.w) bar.w.value = w;
    if (document.activeElement !== bar.h) bar.h.value = h;
  }
}
function setSceneSizeManual(w, h) {
  sceneCustom = { w, h };
  sceneOwnCustom = sceneCustom; // a hand-set size becomes the scene's own size
  scene.classList.add('no-anim');
  setSceneBox(w, h);
  scene.dataset.size = `${w}×${h}`;
  if (crop) crop.resized = true;
  renderCustom();
  renderSizeControl();
  updateRevert();
  markResized();
  if (!crop) { setLiveSceneOff(); showCustomTip(); requestAnimationFrame(() => scene.classList.remove('no-anim')); }
}
/* Scene size mode, set from the size pill / bar (replaces the old "Show scene in output ratio" toggle):
   auto — the scene follows the output ratio selected in Generation settings (no cropping); pill + bar show its name
   fix  — the scene has its own size: the bar has W / H / Crop and the scene is in the cropping state.
   Any confirmed hand resize (crop, size bar, Custom W / H) switches to fix. */
var cropMode = 'auto';
const MODE_INFO = { fix: { name: 'Resize scene', tpl: 'iconFixMode' }, auto: { name: 'Auto-adapt scene size', tpl: 'iconAutoMode' } };
const modeIcon = (m) => document.getElementById(MODE_INFO[m].tpl).innerHTML;
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
function ratioLabel() {
  if (gen.custom) return 'Custom';
  const r = gen.ratio;
  if (r.model) return `${r.name} · ${r.model}`;   // model sizes have odd exact ratios (e.g. 37:27): name the model instead
  const g = gcd(r.w, r.h);
  return `${r.name} ${r.w / g}:${r.h / g}`;
}
function renderCropMode() {
  const sw = scene.querySelector('.sb-mode'), other = cropMode === 'fix' ? 'auto' : 'fix';
  sw.querySelector('.sb-mode-cur').innerHTML = modeIcon(cropMode);
  sw.querySelector('.sb-mode-next').innerHTML = modeIcon(other);
  sw.querySelector('.sb-mode-tip').textContent = MODE_INFO[other].name;
  scene.classList.toggle('crop-auto', cropMode === 'auto');
  scene.querySelector('.sp-ratio').textContent = ratioLabel();
  scene.querySelector('.sp-mode-name').textContent = cropMode === 'auto' ? 'Auto ratio' : 'Custom ratio';
}
/* Collapsed → fixed-active: the pill grows to the right (left edge anchored by --aw), body clipped. */
const sizeBarEl = scene.querySelector('.size-bar');
function openSizeBar() {
  if (scene.classList.contains('size-open')) return;
  const w0 = sizeBarEl.offsetWidth || sizeBarEl._cw || 0; // collapsed width (last seen, if cropping already hid it)
  endCloseSizeBar();
  scene.classList.add('size-open');
  growSizeBar(w0);
}
/** Animate the bar from width w0 to its natural width now (it grows to the right). */
function growSizeBar(w0) {
  const w1 = sizeBarEl.offsetWidth;
  if (!w0 || !w1 || w0 === w1) return;
  sizeBarEl.style.transition = 'none';
  sizeBarEl.style.width = `${w0}px`;
  void sizeBarEl.offsetWidth;
  sizeBarEl.style.transition = 'width 280ms cubic-bezier(.2, .7, .2, 1), background-color 160ms ease';
  sizeBarEl.style.width = `${w1}px`;
  sizeBarEl.classList.add('growing');
  clearTimeout(sizeBarEl._growT);
  sizeBarEl._growT = setTimeout(() => { sizeBarEl.style.width = ''; sizeBarEl.style.transition = ''; sizeBarEl.classList.remove('growing'); }, 300);
}
// --aw anchors the pill's left edge (left = frame centre − --aw / 2). It is set from the collapsed width
// when the pill appears (centred under the frame), then kept while it stays on screen, so switching
// modes, opening the active state and collapsing back never moves the left edge.
let sizeAnchored = false;
const sceneSizeEl = scene.querySelector('.scene-size');
new ResizeObserver(() => {
  const w = sizeBarEl.offsetWidth;
  if (!w) { sizeAnchored = false; return; }            // hidden: re-centre next time it shows
  if (scene.classList.contains('size-open') && !sizeBarEl.classList.contains('growing')) {
    sizeBarEl._ow = w;                                 // active width + reset state, for the collapse animation
    sizeBarEl._owReset = sizeBarEl.classList.contains('has-reset');
  }
  if (!scene.classList.contains('size-open') && !sizeBarEl.classList.contains('closing')) sizeBarEl._cw = w;
  if (!sizeAnchored && !scene.classList.contains('size-open')) {
    sceneSizeEl.style.setProperty('--aw', `${w}px`);
    sizeAnchored = true;
  }
}).observe(sizeBarEl);
let sizeWasOpen = false;
const sizeOpenObserver = new MutationObserver(() => {
  const open = scene.classList.contains('size-open');
  const wasOpen = sizeWasOpen; sizeWasOpen = open;
  if (open) return;
  clearTimeout(sizeBarEl._growT); sizeBarEl.classList.remove('growing');   // drop any in-flight grow
  if (wasOpen) closeSizeBarAnim();
  else if (!sizeBarEl.classList.contains('closing')) { sizeBarEl.style.width = ''; sizeBarEl.style.transition = ''; }
});
for (const el of allScenes) sizeOpenObserver.observe(el, { attributes: true, attributeFilter: ['class'] });
/** Active → default: the bar shrinks back (the right side is clipped first) while W / H / reset fade out. */
function closeSizeBarAnim() {
  sizeBarEl.style.transition = 'none'; sizeBarEl.style.width = '';
  const w1 = sizeBarEl.offsetWidth, w0 = sizeBarEl._ow;
  if (!w1 || !w0 || w0 <= w1) { sizeBarEl.style.transition = ''; return; }   // hidden (e.g. left edit mode) or nothing to shrink
  sizeBarEl.classList.add('closing');
  sizeBarEl.classList.toggle('closing-reset', !!sizeBarEl._owReset);
  sizeBarEl.style.width = `${w0}px`;
  void sizeBarEl.offsetWidth;
  sizeBarEl.style.transition = 'width 170ms cubic-bezier(.4, 0, .2, 1), background-color 160ms ease';
  sizeBarEl.style.width = `${w1}px`;
  clearTimeout(sizeBarEl._closeT); clearTimeout(sizeBarEl._swapT);
  // Partway through the shrink, swap W / H out for the pixel label so it shows up early (fading in)
  sizeBarEl._swapT = setTimeout(() => sizeBarEl.classList.add('closing-label'), 70);
  sizeBarEl._closeT = setTimeout(endCloseSizeBar, 190);
}
function endCloseSizeBar() {
  clearTimeout(sizeBarEl._closeT); clearTimeout(sizeBarEl._swapT);
  if (!sizeBarEl.classList.contains('closing')) return;
  sizeBarEl.classList.remove('closing', 'closing-reset', 'closing-label');
  sizeBarEl.style.width = ''; sizeBarEl.style.transition = '';
}

function setCropMode(m, { enter = true } = {}) {
  if (m === 'auto') {
    if (crop) exitCrop();             // confirm any crop in progress first
    cropMode = 'auto';
    resetPoint = null;
    gen.custom = false;
    gen.liveScene = true;             // the scene follows the output ratio again
    sceneCustom = null;
    applySceneSize();
    renderGen();
  } else {
    captureResetPoint();              // Reset goes back to the size the scene had before customising
    cropMode = 'fix';
    gen.liveScene = false;            // keep the current size as the scene's own, and start cropping
    sceneCustom = sceneOwnCustom = { w: Math.round(sceneCur.w), h: Math.round(sceneCur.h) };
    renderSizeControl();
    if (enter) enterCrop(scene);
  }
  renderCropMode();
  if (m === 'fix' && enter) openSizeBar(); // fixed → active state with W / H, cropping
}
const modeSwitch = scene.querySelector('.sb-mode');
// Hover preview is tracked from the real pointer position (CSS :hover goes stale when the bar
// resizes under the cursor on a mode switch). After a click it stays off until the pointer leaves.
let modeHoverArmed = true;
function updateModeHover(x, y) {
  const r = modeSwitch.getBoundingClientRect();
  const inside = r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  if (!inside) modeHoverArmed = true;
  modeSwitch.classList.toggle('is-hover', inside && modeHoverArmed);
}
document.addEventListener('pointermove', (e) => updateModeHover(e.clientX, e.clientY));
modeSwitch.addEventListener('click', (e) => {
  e.stopPropagation();
  // Swap without replaying the slide; show the new mode's resting state until the pointer leaves
  modeHoverArmed = false;
  modeSwitch.classList.remove('is-hover');
  modeSwitch.classList.add('no-anim-swap');
  // Auto → Custom goes straight to the active state (W / H) and starts cropping
  setCropMode(cropMode === 'fix' ? 'auto' : 'fix');
  requestAnimationFrame(() => modeSwitch.classList.remove('no-anim-swap'));
});
renderCropMode();

// Click the fixed pill (anywhere but the circle) → fixed-active + cropping. Auto has no active state.
sizeBarEl.addEventListener('click', (e) => {
  e.stopPropagation();
  if (cropMode !== 'fix' || scene.classList.contains('size-open') || e.target.closest('.sb-mode')) return;
  renderSizeControl();
  scene.classList.remove('image-selected');
  enterCrop(scene);
  openSizeBar();
});
// Auto mode bar (not cropping): click outside or Enter / Esc closes it back to the pill
document.addEventListener('pointerdown', (e) => {
  if (crop || !scene.classList.contains('size-open') || e.target.closest('.size-bar')) return;
  scene.classList.remove('size-open');
}, true);
window.addEventListener('keydown', (e) => {
  if (!crop && scene.classList.contains('size-open') && (e.key === 'Enter' || e.key === 'Escape')) scene.classList.remove('size-open');
});
/* Reset (size bar): back to the scene's original size — the size it had before the user customised it
   (captured when Resize scene mode starts) — with the image and layers as they were. Available as soon
   as the size differs from it, across crop sessions; cropping stays open. */
const revertBtn = scene.querySelector('.sb-revert');
var resetPoint = null;
function captureResetPoint() {
  resetPoint = {
    size: { w: Math.round(sceneCur.w), h: Math.round(sceneCur.h) },
    img: { ...images.get(scene) }, anchor: mixAnchor && { img: { ...mixAnchor.img } },
    layers: (sceneLayers.get(scene) || []).map((L) => ({ ...L.box })),
  };
}
function updateRevert() {
  if (!revertBtn) return;
  const s = resetPoint, m = images.get(scene);
  revertBtn.disabled = !crop || !s || (Math.round(sceneCur.w) === s.size.w && Math.round(sceneCur.h) === s.size.h
    && m.x === s.img.x && m.y === s.img.y && m.w === s.img.w);
  // Compact pill: divider + Reset appear only once there is something to reset — the bar grows, then they pop in
  const show = !revertBtn.disabled;
  if (show !== sizeBarEl.classList.contains('has-reset')) {
    const w0 = sizeBarEl.offsetWidth;
    sizeBarEl.classList.toggle('has-reset', show);
    sizeBarEl.classList.toggle('reset-pop', show && !!w0 && scene.classList.contains('size-open'));
    if (show && document.body.dataset.pill === 'compact') growSizeBar(w0);
  }
}
function revertCrop() {
  if (!crop || !resetPoint) return;
  const s = resetPoint;
  shiftSceneContent(scene, -crop.shift.x, -crop.shift.y);   // undo the centring shifts (camera, grid, generated scenes)
  setSceneSizeManual(s.size.w, s.size.h);
  Object.assign(images.get(scene), s.img);
  if (s.anchor) mixAnchor = { img: { ...s.anchor.img } };
  (sceneLayers.get(scene) || []).forEach((L, i) => { L.box = { ...s.layers[i] }; });
  relinkLayers(scene);
  applyImage(scene);
  sceneCustom = sceneOwnCustom = { ...s.size };
  crop.resized = true;                 // confirming re-matches the output selection to this size
  crop.shift = { x: 0, y: 0 };
  renderCustom(); renderSizeControl(); updateRevert();
}
revertBtn?.addEventListener('click', (e) => { e.stopPropagation(); revertCrop(); });

for (const bar of sizeBars) {
bar.crop.addEventListener('click', (e) => { e.stopPropagation(); exitCrop(); });
bar.lock?.addEventListener('click', (e) => {
  e.stopPropagation();
  sizeLock = !sizeLock;
  for (const b of sizeBars) {                         // one lock state, shown on both bars
    b.lock?.setAttribute('aria-pressed', sizeLock);
    if (b.lock) b.lock.title = sizeLock ? 'Unlock aspect ratio' : 'Lock aspect ratio';
  }
});
for (const [el, other, isW] of [[bar.w, bar.h, true], [bar.h, bar.w, false]]) {
  const apply = () => {
    const v = Math.round(+el.value);
    if (!(v >= 64 && v <= 8192)) return;              // wait for a valid number
    let w = isW ? v : Math.round(sceneCur.w), h = isW ? Math.round(sceneCur.h) : v;
    if (sizeLock) {                                   // keep the current proportion
      if (isW) h = Math.round(v * sceneCur.h / sceneCur.w); else w = Math.round(v * sceneCur.w / sceneCur.h);
      other.value = isW ? h : w;
    }
    setSceneSizeManual(w, h);
  };
  // Typing only previews (the locked partner value follows); the scene resizes on Enter or blur
  el.addEventListener('input', () => {
    const v = Math.round(+el.value);
    if (sizeLock && v >= 64 && v <= 8192) other.value = isW ? Math.round(v * sceneCur.h / sceneCur.w) : Math.round(v * sceneCur.w / sceneCur.h);
  });
  el.addEventListener('change', () => { el.value = Math.min(8192, Math.max(64, Math.round(+el.value) || 64)); apply(); });
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') el.blur();                 // commit → change → resize (cropping stays open)
    if (e.key === 'Escape') { el.value = isW ? Math.round(sceneCur.w) : Math.round(sceneCur.h); renderSizeControl(); el.blur(); }
  });
  // Scrub: drag left / right on the field to decrease / increase (2 px per pixel, Shift ×10).
  // A click without dragging focuses the field for typing.
  const field = el.closest('.sb-field');
  field?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || document.activeElement === el) return;   // already typing: normal text editing
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, v0 = Math.round(+el.value) || 64;
    let scrubbing = false;
    field.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - x0;
      if (!scrubbing && Math.abs(dx) < 3) return;
      if (!scrubbing) { scrubbing = true; document.body.classList.add('scrubbing'); field.classList.add('scrubbing'); }
      const v = Math.min(8192, Math.max(64, v0 + Math.round(dx) * (ev.shiftKey ? 20 : 2)));
      if (v !== Math.round(+el.value)) { el.value = v; apply(); }
    };
    const up = () => {
      field.removeEventListener('pointermove', move);
      field.removeEventListener('pointerup', up);
      field.removeEventListener('pointercancel', up);
      document.body.classList.remove('scrubbing'); field.classList.remove('scrubbing');
      if (!scrubbing) { el.focus(); el.select(); }
    };
    field.addEventListener('pointermove', move);
    field.addEventListener('pointerup', up);
    field.addEventListener('pointercancel', up);
  });
  field?.addEventListener('click', (e) => { e.stopPropagation(); if (document.activeElement !== el) e.preventDefault(); });   // focus is handled on pointerup
}
}

/* Crop trigger "Toolbar": a crop tool at the right end of the toolbar while the scene is selected
   in edit mode and no image is selected. Click → cropping + the size bar above the toolbar. */
const tbCrop = document.querySelector('.tb-crop');
function updateToolbarCrop() {
  const s = scene.classList;
  const show = cropTrigger === 'toolbar' && s.contains('editing') && s.contains('selected') && !s.contains('image-selected');
  document.getElementById('toolbar').classList.toggle('has-crop', show);
  tbCrop.classList.toggle('active', show && !!crop && document.body.classList.contains('tb-open'));
}
{
  const obs = new MutationObserver(updateToolbarCrop);
  for (const el of allScenes) obs.observe(el, { attributes: true, attributeFilter: ['class'] });
}
tbCrop.addEventListener('click', (e) => {
  e.stopPropagation();
  if (crop) return exitCrop();                        // second click confirms, like Crop
  renderSizeControl();
  enterCrop(scene);
  document.body.classList.add('tb-open');
  updateToolbarCrop();
});
for (const id of ['customW', 'customH']) {
  const el = document.getElementById(id);
  // Resize on commit only (Enter or blur), not while typing
  el.addEventListener('change', () => {               // clamp on commit
    el.value = Math.min(8192, Math.max(64, Math.round(+el.value) || 64));
    applyCustomInput();
    el.blur();
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); e.stopPropagation(); });
}

/* ───────── Active scene ─────────
   The active scene owns the global scene state (size, mode, reset point, Mix anchor, output selection…).
   Switching saves it for the old scene, loads the new scene's, moves the size pill over and re-centres
   the world on the new scene; the camera moves the opposite way, so nothing jumps on screen. */
function captureSceneState() {
  return {
    cur: { ...sceneCur }, custom: sceneCustom, own: sceneOwnCustom, reset: resetPoint, mode: cropMode,
    anchor: mixAnchor, snap: editImageSnapshot, tip: customTipOn,
    gen: { ratio: gen.ratio, res: gen.res, custom: gen.custom, liveScene: gen.liveScene },
  };
}
function defaultSceneState() {
  return {
    cur: { w: 2048, h: 2048 }, custom: null, own: null, reset: null, mode: 'auto', anchor: null, snap: null, tip: false,
    gen: { ratio: sceneOrigin.ratio, res: sceneOrigin.res, custom: false, liveScene: true },
  };
}
function activateScene(el) {
  if (el === scene || !sceneStates.has(el)) return;
  if (crop) exitCrop();
  if (sizeTween) { sizeTween.t0 = -Infinity; stepSizeTween(performance.now()); }
  const st = sceneStates.get(el);
  const cx = parseFloat(el.style.left) + st.cur.w / 2, cy = parseFloat(el.style.top) + st.cur.h / 2; // its centre now
  sceneStates.set(scene, captureSceneState());
  sceneStates.delete(el);
  el.appendChild(sceneSizeEl);   // the size pill moves to the active scene
  sizeAnchored = false;
  scene.classList.remove('active-scene');
  scene = el;
  el.classList.add('active-scene'); // stacks above the other scenes (Overlap mode)
  el.style.transition = '';      // the active scene animates its own resizes again
  el.classList.add('no-anim');   // …but not this move to the origin (the camera compensates)
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('no-anim')));
  ({ custom: sceneCustom, own: sceneOwnCustom, reset: resetPoint, mode: cropMode, anchor: mixAnchor, snap: editImageSnapshot, tip: customTipOn } = st);
  sceneCur = { ...st.cur };
  Object.assign(gen, st.gen);
  if (neighboursStay()) { // nothing is re-laid out: move the rest with the world re-centring
    for (const o of sceneStates.keys()) o.style.transition = 'none';
    shiftNeighbours(-cx, -cy);
  }
  cancelTween();
  cam.x += cx * cam.z; cam.y += cy * cam.z;
  target.x += cx * cam.z; target.y += cy * cam.z;
  gridOrigin.x -= cx; gridOrigin.y -= cy;
  setSceneBox(sceneCur.w, sceneCur.h); // centres it on the origin and lays the rest out around it
  render();
  // Panels and settings follow the active scene
  layerState.show = el.classList.contains('show-layers');
  layerState.stickers = el.classList.contains('show-stickers');
  document.getElementById('layersToggle').checked = layerState.show;
  document.getElementById('layersModeRow').hidden = !layerState.show;
  document.getElementById('stickersToggle').checked = layerState.stickers;
  renderGen();
  updateRevert();
}

renderGen();
for (const el of allScenes) {
  el._sample = 'square';
  setImage(el, null, 2048, 2048); // sample image fills the default 2K square
  initLayers(el);
  layoutLayers(el);
  el.style.setProperty('--thumb', 'url("assets/scene-sample.jpg")');
  if (el !== scene) sceneStates.set(el, defaultSceneState());
}
/* Scene 12: no image, only the text & shape layers (they move as a group against the frame) */
{
  const el = document.getElementById('scene-x9');
  el.classList.remove('show-stickers');
  el.classList.add('show-layers', 'no-image');
  linkLayerGroup(el);
  layoutLayers(el);
}
/* Scenes 11 and 13: their own image instead of the sample (no layers / stickers), filling the 2K frame
   (cover: scaled to the frame's longer need, centred, the overflow cropped). */
for (const [id, src, iw, ih] of [['scene-x8', 'assets/light.png', 2400, 1792], ['scene-x10', 'assets/black.png', 973, 1200]]) {
  const el = document.getElementById(id);
  el.classList.remove('show-layers', 'show-stickers');
  el._sample = null; // its own image: presets don't swap samples
  const k = Math.max(2048 / iw, 2048 / ih);
  setImage(el, src, Math.round(iw * k), Math.round(ih * k));
  if (id === 'scene-x8') { // mirrored (styles.css): keep the products whole — image's left edge on the frame's left edge
    const dx = (images.get(el).w - 2048) / 2;
    images.get(el).x = dx; originalImages.get(el).x = dx;
    applyImage(el);
  }
  sceneStates.get(el).snap = { ...images.get(el) }; // edit mode opens with the same fill (not the display rule's fit)
}
applySceneSize(true);
scene.classList.add('active-scene');
document.body.dataset.neighbour = neighbourMode;
showExtraScenes(extrasOn);
layoutGenScenes(); // Scenes 2 and 3 to the right of Scene 1 (the first view stays on Scene 1, in edit mode)
setNeighbourMode('overlap'); // default neighbour option: the scenes stay put, the edited one covers them

/* Flow lines between test scenes: #757575, 1px on screen, slightly curved, from the centre of a scene's bottom edge to the centre of
   another's top edge. Scene 4 → Scenes 9, 1, 2, 3, 10; Scene 9 → Scenes 11–15. Redrawn whenever a scene moves. */
const FLOW_LINKS = [
  ['scene-x1', ['scene-x6', 'scene-1', 'scene-2', 'scene-3', 'scene-x7']],
  ['scene-x6', ['scene-x8', 'scene-x9', 'scene-x10', 'scene-x11', 'scene-x12']],
].flatMap(([from, tos]) => tos.map((to) => [document.getElementById(from), document.getElementById(to)]));
const flowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
flowSvg.setAttribute('class', 'flow-links');
world.prepend(flowSvg); // under the scenes
let flowKey = '';
(function drawFlowLinks() {
  const box = (el) => ({ l: parseFloat(el.style.left), t: parseFloat(el.style.top), w: parseFloat(el.style.width), h: parseFloat(el.style.height) });
  const shown = (el) => !el.classList.contains('extra-off') && !el.classList.contains('ov-hidden');
  const segs = FLOW_LINKS.filter(([a, b]) => shown(a) && shown(b)).map(([a, b]) => {
    const A = box(a), B = box(b);
    // gentle S-curve: leaves and arrives vertically, control points half the height apart
    const x1 = A.l + A.w / 2, y1 = A.t + A.h, x2 = B.l + B.w / 2, y2 = B.t, k = Math.max(40, (y2 - y1) / 2);
    return `M${x1},${y1}C${x1},${y1 + k} ${x2},${y2 - k} ${x2},${y2}`;
  }).join('');
  if (segs !== flowKey) {
    flowKey = segs;
    flowSvg.innerHTML = segs ? `<path d="${segs}" stroke="#757575" stroke-width="1" fill="none" vector-effect="non-scaling-stroke" />` : '';
  }
  drawFrameDots();
  requestAnimationFrame(drawFlowLinks);
})();

// Scene background: the same dot grid as the canvas, lined up with it, so a scene reads as a window onto the
// canvas but still covers whatever sits underneath (e.g. neighbours in Overlap). The frame lives inside the zoomed
// world, so the canvas grid (screen px) is converted into the frame's own px: divide by the zoom.
function drawFrameDots() {
  const c = canvas.getBoundingClientRect(), cs = canvas.style;
  const step = parseFloat(cs.backgroundSize), [px, py] = cs.backgroundPosition.split(' ').map(parseFloat);
  if (!step) return;
  const z = cam.z, size = `${step / z}px ${step / z}px`;
  for (const f of document.querySelectorAll('.scene-frame')) {
    const r = f.getBoundingClientRect();
    if (!r.width) continue;
    const pos = `${(c.left + px - r.left) / z}px ${(c.top + py - r.top) / z}px`;
    if (f._dotPos !== pos || f._dotSize !== size) {
      f._dotPos = pos; f._dotSize = size;
      f.style.backgroundSize = size; f.style.backgroundPosition = pos;
    }
  }
}

// Expose for console experiments
/** Step to the next aspect ratio — used by the Tuning panel's preview. */
function nextRatio() {
  gen.ratio = RATIOS[(RATIOS.indexOf(gen.ratio) + 1) % RATIOS.length];
  renderGen();
  sceneCustom = null;
  applySceneSize();
}

window.canvasApi = {
  setDisplayMode, setCropTrigger, layerState, activateScene, baseScenes, setEditing, sceneLayers, setLayersVisible, setLayerMode, setStickersVisible,
  cam, target, zoomAt, zoomToFit, setZoomOnResize, setPillStyle, setTool, jumpTo, setPanelsVisible, gen, applySceneSize, setImage, images,
  tune, TUNE_DEFAULTS, EASE_PRESETS, easingFn, applyTuning, nextRatio,
};
