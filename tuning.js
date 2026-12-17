/* ──────────────────────────────────────────────────────────────
   Prototype settings panel — Content tab (display mode, layers) and
   Transition tab (edits canvasApi.tune live).
   Toggle with the sliders button in the zoom control, or the ` key.
   ────────────────────────────────────────────────────────────── */
(() => {
  const { tune, TUNE_DEFAULTS, EASE_PRESETS, easingFn, applyTuning, nextRatio } = window.canvasApi;
  const canvasEl = document.getElementById('canvas');

  const panel = document.createElement('section');
  panel.className = 'tune-panel floating';
  panel.id = 'tunePanel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="tune-scroll">
      <div class="tune-head">
        <div class="gen-head">
          <span class="gen-title">PROTOTYPE SETTINGS</span>
          <button class="icon-btn sm" data-act="close" aria-label="Close tuning">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="m2.5 2.5 9 9m0-9-9 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg>
          </button>
        </div>
        <div class="tune-tabs">
          <button data-tab="content">Content</button>
          <button data-tab="transition">Transition</button>
        </div>
      </div>

      <div class="tune-page" data-page="content"></div>
      <div class="tune-page" data-page="transition">

      <label class="tune-check tune-master"><input type="checkbox" data-key="animate" /> Animate resize (frame, image &amp; camera)</label>
      <p class="tune-note">Off: every scene resize jumps straight to the new size, with no transition.</p>

      <div class="tune-group">SCENE &amp; IMAGE</div>
      <div class="tune-row"><span>Duration</span><span class="tune-val" data-out="duration"></span></div>
      <div class="tune-range"><input type="range" data-key="duration" min="0" max="2000" step="10" /></div>

      <div class="tune-row"><span>Easing</span>
        <select data-key="easing">
          ${Object.entries(EASE_PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('')}
        </select>
      </div>
      <div class="tune-nums" data-show="custom">
        ${[0, 1, 2, 3].map((i) => `<input class="tune-num" type="number" step="0.01" data-custom="${i}" aria-label="${['x1', 'y1', 'x2', 'y2'][i]}" />`).join('')}
      </div>
      <div data-show="spring">
        <div class="tune-row"><span>Bounce</span><span class="tune-val" data-out="bounce"></span></div>
        <div class="tune-range"><input type="range" data-key="bounce" min="0" max="0.9" step="0.01" /></div>
      </div>
      <svg class="tune-curve" viewBox="0 0 264 88" preserveAspectRatio="none" aria-hidden="true"></svg>

      <label class="tune-check"><input type="checkbox" data-key="imageAnim" /> Animate image with frame (Fit / Fill / Mix)</label>
      <div class="tune-row"><span>Overflow fade</span><span class="tune-val" data-out="overflowFade"></span></div>
      <div class="tune-range"><input type="range" data-key="overflowFade" min="0" max="800" step="10" /></div>

      <div class="tune-group">CAMERA</div>
      <div class="tune-seg" data-seg="cameraMode">
        <button data-v="sync">Sync with frame</button>
        <button data-v="follow">Follow</button>
      </div>
      <div data-show="sync">
        <p class="tune-note">Frame, image and camera run on one timeline and scale proportionally, so the on-screen size never bounces.</p>
        <label class="tune-check"><input type="checkbox" data-key="cameraLinked" /> Same duration as frame</label>
        <div class="tune-row"><span>Camera duration</span><span class="tune-val" data-out="cameraDuration"></span></div>
        <div class="tune-range"><input type="range" data-key="cameraDuration" min="0" max="2000" step="10" /></div>
        <div class="tune-row"><span>Camera delay</span><span class="tune-val" data-out="cameraDelay"></span></div>
        <div class="tune-range"><input type="range" data-key="cameraDelay" min="0" max="600" step="10" /></div>
      </div>
      <div data-show="follow">
        <p class="tune-note">CSS frame + independent camera catch-up. Can bounce when zoom changes (e.g. 2K → 4K).</p>
      </div>
      <p class="tune-note" style="margin-top:2px">Follow strength is also used for wheel and button zoom.</p>
      <div class="tune-row"><span>Follow strength</span><span class="tune-val" data-out="follow"></span></div>
      <div class="tune-range"><input type="range" data-key="follow" min="0.04" max="0.6" step="0.01" /></div>
      <label class="tune-check"><input type="checkbox" data-key="frameIndependent" /> Frame-rate independent</label>
      <div class="tune-row"><span>Fit occupancy</span><span class="tune-val" data-out="occupancy"></span></div>
      <div class="tune-range"><input type="range" data-key="occupancy" min="30" max="95" step="1" /></div>

      <div class="tune-group">PLAYBACK</div>
      <div class="tune-row"><span>Slow motion</span></div>
      <div class="tune-seg" data-seg="slowmo">
        <button data-v="1">1×</button><button data-v="2">2×</button><button data-v="4">4×</button><button data-v="10">10×</button>
      </div>
      <div class="tune-buttons">
        <button class="tune-btn primary" data-act="preview">Preview next ratio</button>
        <button class="tune-btn" data-act="cycle">Auto-cycle</button>
      </div>
      <div class="tune-buttons">
        <button class="tune-btn" data-act="reset">Reset defaults</button>
        <button class="tune-btn" data-act="copy">Copy JSON</button>
      </div>
      </div>
    </div>`;
  canvasEl.appendChild(panel);

  // Content tab: the prototype's option toggles live in index.html (#protoOptions, wired up by app.js)
  const opts = document.getElementById('protoOptions');
  panel.querySelector('[data-page="content"]').append(...opts.childNodes);
  opts.remove();

  const TAB_KEY = 'tune-panel-tab';
  function showTab(tab) {
    panel.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    panel.querySelectorAll('[data-page]').forEach((p) => { p.hidden = p.dataset.page !== tab; });
    localStorage.setItem(TAB_KEY, tab);
  }
  showTab(localStorage.getItem(TAB_KEY) || 'content');

  const $ = (sel) => panel.querySelector(sel);
  const $$ = (sel) => [...panel.querySelectorAll(sel)];
  const FORMAT = {
    duration: (v) => `${v} ms`, cameraDuration: (v) => `${v} ms`, cameraDelay: (v) => `${v} ms`,
    overflowFade: (v) => `${v} ms`, bounce: (v) => (+v).toFixed(2), follow: (v) => (+v).toFixed(2),
    occupancy: (v) => `${v}%`, mixThreshold: (v) => `${v}%`,
  };

  function drawCurve() {
    const f = easingFn();
    const W = 264, H = 88, lo = -0.25, hi = 1.35; // y range leaves room for overshoot
    const px = (t) => 8 + t * (W - 16);
    const py = (v) => H - ((v - lo) / (hi - lo)) * H;
    let d = '';
    for (let i = 0; i <= 120; i++) { const t = i / 120; d += `${i ? 'L' : 'M'}${px(t).toFixed(1)},${py(f(t)).toFixed(1)}`; }
    $('.tune-curve').innerHTML = `
      <line x1="0" x2="${W}" y1="${py(0)}" y2="${py(0)}" stroke="#2F2F37" />
      <line x1="0" x2="${W}" y1="${py(1)}" y2="${py(1)}" stroke="#2F2F37" stroke-dasharray="3 3" />
      <path d="${d}" fill="none" stroke="#4570FF" stroke-width="2" vector-effect="non-scaling-stroke" />`;
  }

  /** Reflect `tune` in every control. */
  function sync() {
    $$('[data-key]').forEach((el) => {
      const v = tune[el.dataset.key];
      if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
    });
    $$('[data-out]').forEach((el) => { el.textContent = FORMAT[el.dataset.out](tune[el.dataset.out]); });
    $$('[data-custom]').forEach((el) => { el.value = tune.custom[+el.dataset.custom]; });
    $$('[data-seg]').forEach((seg) => seg.querySelectorAll('button').forEach((b) =>
      b.classList.toggle('active', String(tune[seg.dataset.seg]) === b.dataset.v)));
    $('[data-show="custom"]').hidden = tune.easing !== 'custom';
    $('[data-show="spring"]').hidden = tune.easing !== 'spring';
    $('[data-show="sync"]').hidden = tune.cameraMode !== 'sync';
    $('[data-show="follow"]').hidden = tune.cameraMode !== 'follow';
    $('[data-key="cameraDuration"]').disabled = tune.cameraLinked;
    drawCurve();
  }

  function commit() { applyTuning(); sync(); }

  panel.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.key) {
      const k = el.dataset.key;
      tune[k] = el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? el.value : +el.value;
      // picking Custom starts from the current preset's curve
      if (k === 'easing' && el.value === 'custom' && EASE_PRESETS[prevEasing]?.bezier) tune.custom = [...EASE_PRESETS[prevEasing].bezier];
      prevEasing = tune.easing;
    } else if (el.dataset.custom) {
      const i = +el.dataset.custom, v = parseFloat(el.value);
      if (Number.isFinite(v)) tune.custom[i] = i % 2 === 0 ? Math.min(1, Math.max(0, v)) : v; // x must stay in [0,1]
    }
    commit();
  });
  let prevEasing = tune.easing;

  let cycleTimer = null;
  function stopCycle() { clearInterval(cycleTimer); cycleTimer = null; $('[data-act="cycle"]').classList.remove('on'); $('[data-act="cycle"]').textContent = 'Auto-cycle'; }

  panel.addEventListener('click', (e) => {
    const segBtn = e.target.closest('[data-seg] button');
    if (segBtn) {
      const key = segBtn.parentElement.dataset.seg;
      tune[key] = key === 'slowmo' ? +segBtn.dataset.v : segBtn.dataset.v;
      commit();
      if (cycleTimer) { stopCycle(); startCycle(); } // pick up new timing
      return;
    }
    const tab = e.target.closest('[data-tab]');
    if (tab) { showTab(tab.dataset.tab); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') toggle(false);
    if (act === 'preview') nextRatio();
    if (act === 'cycle') cycleTimer ? stopCycle() : startCycle();
    if (act === 'reset') { Object.assign(tune, structuredClone(TUNE_DEFAULTS)); prevEasing = tune.easing; commit(); }
    if (act === 'copy') {
      navigator.clipboard?.writeText(JSON.stringify(tune, null, 2));
      const b = e.target.closest('[data-act]'); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy JSON'; }, 1200);
    }
  });

  function startCycle() {
    const cam = tune.cameraMode === 'sync' ? (tune.cameraLinked ? tune.duration : tune.cameraDuration) + tune.cameraDelay : 600;
    const period = Math.max(tune.duration, cam) * tune.slowmo + 700;
    nextRatio();
    cycleTimer = setInterval(nextRatio, period);
    const b = $('[data-act="cycle"]'); b.classList.add('on'); b.textContent = 'Stop';
  }

  const btn = document.getElementById('tuneBtn');
  function toggle(show = panel.hidden) {
    panel.hidden = !show;
    btn.classList.toggle('active', show);
    if (!show) stopCycle();
  }
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Backquote' && !e.target.matches('input, textarea, select')) toggle();
  });

  sync();
})();
