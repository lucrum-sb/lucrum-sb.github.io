// Sleek, self-animating launch visualisations for web/index.html.
// Gently auto-demonstrates each module until the user interacts (pauses cleanly on user input
// or prefers-reduced-motion). Adapts automatically to both Dark and Light themes.
import { getSettings, saveSettings } from './settings.js';

const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function tokens() {
  const cs = getComputedStyle(document.documentElement);
  const g = (k) => cs.getPropertyValue(k).trim();
  return {
    bg: g('--bg') || '#0A0B0D',
    surface: g('--surface') || '#101216',
    surface2: g('--surface-2') || '#171A1F',
    line: g('--line') || '#22262D',
    lineStrong: g('--line-strong') || '#333944',
    text: g('--text') || '#E7EAEE',
    text2: g('--text-2') || '#98A1AD',
    text3: g('--text-3') || '#68707C',
    accent: g('--accent') || '#6EA8FE',
    buy: g('--buy') || '#2EE6A8',
    sell: g('--sell') || '#FFB13D',
    loss: g('--loss') || '#FF6B6B',
    glow: Number(g('--glow')) || 0,
    isLight: document.documentElement.getAttribute('data-theme') === 'light',
  };
}

export function mountLaunchShowcase() {
  // Hero quick-start budget selector -> jumps straight to Plan with budget preloaded
  const qs = document.getElementById('hero-quickstart');
  if (qs) {
    const btns = [...qs.querySelectorAll('[data-budget]')];
    const goBtn = document.getElementById('hero-start-plan');
    const saved = getSettings().capital;
    let chosen = saved > 0 ? saved : 50_000_000;
    const syncPressed = () => {
      btns.forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.budget) === chosen)));
    };
    syncPressed();
    btns.forEach((b) => {
      b.addEventListener('click', () => {
        chosen = Number(b.dataset.budget);
        syncPressed();
      });
    });
    if (goBtn) {
      goBtn.addEventListener('click', () => {
        saveSettings({ capital: chosen });
        window.location.href = 'plan/';
      });
    }
  }

  const scrollBar = document.getElementById('scroll-progress');
  if (scrollBar) {
    const updateScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      scrollBar.style.width = max > 0 ? `${Math.min(100, (window.scrollY / max) * 100)}%` : '0%';
    };
    window.addEventListener('scroll', updateScroll, { passive: true });
    updateScroll();
  }

  // Tabbed engine showcase switcher (single compact stage instead of 4 stacked bento cards)
  const showcaseTabs = document.querySelectorAll('#showcase-tabs [data-pane]');
  const showcasePanes = document.querySelectorAll('.showcase-pane[data-pane]');
  if (showcaseTabs.length && showcasePanes.length) {
    const activatePane = (pane) => {
      showcaseTabs.forEach((b) => {
        const active = b.dataset.pane === pane;
        b.setAttribute('aria-pressed', String(active));
        b.setAttribute('aria-selected', String(active));
      });
      showcasePanes.forEach((el) => {
        el.hidden = el.dataset.pane !== pane;
      });
      // Immediately repaint newly visible canvases so there is never a blank frame
      requestAnimationFrame(() => {
        const tk = tokens();
        if (pane === 'election') drawElection(tk);
        if (pane === 'janus') drawJanus(tk);
        if (pane === 'flow') drawFlow(performance.now(), tk);
      });
    };
    showcaseTabs.forEach((btn) => {
      btn.addEventListener('click', () => activatePane(btn.dataset.pane));
    });
  }

  document.querySelectorAll('[data-spot]').forEach((card) => {
    card.addEventListener('mousemove', (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    });
  });

  // ── 1. Hero Ambient Oscilloscope ──
  const heroCanvas = document.getElementById('launch-hero-canvas');
  const heroSection = document.getElementById('launch-hero');
  const cursorReadout = document.getElementById('launch-cursor-readout');
  const hCtx = heroCanvas ? heroCanvas.getContext('2d') : null;
  const heroMouse = { x: -1, y: -1 };

  function resizeHero() {
    if (!heroCanvas || !hCtx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = heroCanvas.parentElement.clientWidth;
    const h = heroCanvas.parentElement.clientHeight;
    heroCanvas.width = Math.max(1, Math.floor(w * dpr));
    heroCanvas.height = Math.max(1, Math.floor(h * dpr));
    hCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  if (heroSection && heroCanvas) {
    heroSection.addEventListener('mousemove', (e) => {
      const r = heroCanvas.getBoundingClientRect();
      heroMouse.x = e.clientX - r.left;
      heroMouse.y = e.clientY - r.top;
      if (cursorReadout && r.width > 0) {
        cursorReadout.textContent = 'Live';
      }
    });
    heroSection.addEventListener('mouseleave', () => {
      heroMouse.x = -1;
      if (cursorReadout) cursorReadout.textContent = 'Updating live';
    });
  }

  function drawHero(t, tk) {
    if (!heroCanvas || !hCtx) return;
    const w = heroCanvas.parentElement.clientWidth;
    const h = heroCanvas.parentElement.clientHeight;
    if (w <= 0 || h <= 0) return;
    hCtx.clearRect(0, 0, w, h);

    hCtx.strokeStyle = tk.isLight ? 'rgba(20, 22, 26, 0.05)' : 'rgba(34, 38, 45, 0.45)';
    hCtx.lineWidth = 1;
    const step = 68;
    for (let x = 0; x < w; x += step) {
      hCtx.beginPath(); hCtx.moveTo(x + 0.5, 0); hCtx.lineTo(x + 0.5, h); hCtx.stroke();
    }
    for (let y = 0; y < h; y += step) {
      hCtx.beginPath(); hCtx.moveTo(0, y + 0.5); hCtx.lineTo(w, y + 0.5); hCtx.stroke();
    }

    const time = reducedMotion() ? 0 : t * 0.00045;
    const N = 120;
    const baseY = h * 0.74;

    function waveY(i, phase, amp) {
      const u = i / (N - 1);
      const x = u * w;
      let warp = 0;
      if (heroMouse.x >= 0) {
        const dist = Math.abs(x - heroMouse.x);
        warp = Math.exp(-(dist * dist) / 30000) * (heroMouse.y - baseY) * 0.2;
      }
      return baseY
        - Math.pow(u, 1.15) * h * 0.42
        + Math.sin(u * 4.8 + time + phase) * amp
        + Math.sin(u * 10.5 - time * 1.3 + phase) * (amp * 0.3)
        + warp;
    }

    const streams = [
      { phase: 0.55, amp: 16, color: tk.sell, alpha: tk.isLight ? 0.46 : 0.40, width: 1.35 },
      { phase: 0.0,  amp: 18, color: tk.buy,  alpha: tk.isLight ? 0.72 : 0.68, width: 1.7 },
    ];
    for (const s of streams) {
      hCtx.save();
      hCtx.beginPath();
      for (let i = 0; i < N; i++) {
        const x = (i / (N - 1)) * w;
        const y = waveY(i, s.phase, s.amp);
        if (i === 0) hCtx.moveTo(x, y); else hCtx.lineTo(x, y);
      }
      hCtx.strokeStyle = s.color;
      hCtx.globalAlpha = s.alpha;
      hCtx.lineWidth = s.width;
      if (tk.glow) { hCtx.shadowColor = s.color; hCtx.shadowBlur = 14; }
      hCtx.stroke();
      hCtx.restore();
    }

    if (heroMouse.x >= 0) {
      const idx = Math.round((heroMouse.x / w) * (N - 1));
      const sy = waveY(idx, 0, 18);
      hCtx.save();
      hCtx.strokeStyle = tk.accent;
      hCtx.globalAlpha = 0.28;
      hCtx.beginPath(); hCtx.moveTo(heroMouse.x, 0); hCtx.lineTo(heroMouse.x, h); hCtx.stroke();
      hCtx.globalAlpha = 1;
      hCtx.fillStyle = tk.buy;
      if (tk.glow) { hCtx.shadowColor = tk.buy; hCtx.shadowBlur = 10; }
      hCtx.fillRect(heroMouse.x - 3, sy - 3, 6, 6);
      hCtx.restore();
    }

    const bgRgba = tk.isLight ? '250, 250, 251' : '10, 11, 13';
    const vig = hCtx.createLinearGradient(0, 0, w * 0.56, 0);
    vig.addColorStop(0, `rgba(${bgRgba}, 0.94)`);
    vig.addColorStop(0.68, `rgba(${bgRgba}, 0.65)`);
    vig.addColorStop(1, `rgba(${bgRgba}, 0)`);
    hCtx.fillStyle = vig;
    hCtx.fillRect(0, 0, w * 0.58, h);
  }

  // ── 2. Module 1: Price Paths (Auto re-rolls softly every 6.5s) ──
  const janusCanvas = document.getElementById('launch-janus-canvas');
  const jCtx = janusCanvas ? janusCanvas.getContext('2d') : null;
  let janusPaths = [];
  let janusProg = 1;
  let janusSeed = 42;
  let janusManual = false;

  function genJanus(seed) {
    let s = seed >>> 0;
    const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const g = () => Math.sqrt(-2 * Math.log(Math.max(1e-6, r()))) * Math.cos(2 * Math.PI * r());
    const paths = [];
    const finals = [];
    let hits = 0;
    for (let p = 0; p < 128; p++) {
      const arr = [0];
      let v = 0;
      let touched = false;
      for (let i = 1; i <= 40; i++) {
        v += 0.00062 + g() * 0.0045;
        if (v >= 0.03) touched = true;
        arr.push(v);
      }
      if (touched) hits++;
      finals.push(v);
      paths.push({ arr, touched });
    }
    finals.sort((a, b) => a - b);
    const p50 = finals[64] * 100;
    const p90 = finals[115] * 100;
    const el50 = document.getElementById('launch-janus-p50');
    const el90 = document.getElementById('launch-janus-p90');
    const elT = document.getElementById('launch-janus-touch');
    if (el50) el50.textContent = `${p50 >= 0 ? '+' : ''}${p50.toFixed(1)}%`;
    if (el90) el90.textContent = `${p90 >= 0 ? '+' : ''}${p90.toFixed(1)}%`;
    if (elT) elT.textContent = `${Math.round((hits / 128) * 100)}%`;
    janusPaths = paths;
    janusProg = reducedMotion() ? 1 : 0;
  }

  function drawJanus(tk) {
    if (!janusCanvas || !jCtx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = janusCanvas.parentElement.clientWidth - 32;
    const h = janusCanvas.parentElement.clientHeight - 24;
    if (w <= 0 || h <= 0) return;
    if (janusCanvas.width !== Math.floor(w * dpr) || janusCanvas.height !== Math.floor(h * dpr)) {
      janusCanvas.width = Math.max(1, Math.floor(w * dpr));
      janusCanvas.height = Math.max(1, Math.floor(h * dpr));
    }
    jCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    jCtx.clearRect(0, 0, w, h);

    if (janusProg < 1) janusProg = Math.min(1, janusProg + 0.038);

    const histW = w * 0.23;
    const histBoxX = w - 50;
    const plotW = histBoxX - histW - 8;
    const padY = 18;
    const plotH = h - padY * 2;
    const minV = -0.075;
    const maxV = 0.11;
    const yOf = (v) => padY + plotH * (1 - (v - minV) / (maxV - minV));

    jCtx.strokeStyle = tk.line;
    jCtx.lineWidth = 1;
    jCtx.beginPath(); jCtx.moveTo(0, yOf(0)); jCtx.lineTo(histBoxX - 4, yOf(0)); jCtx.stroke();

    jCtx.save();
    jCtx.strokeStyle = tk.sell;
    jCtx.globalAlpha = 0.6;
    jCtx.setLineDash([3, 3]);
    jCtx.beginPath(); jCtx.moveTo(histW, yOf(0.03)); jCtx.lineTo(histBoxX - 4, yOf(0.03)); jCtx.stroke();
    jCtx.globalAlpha = 1;
    jCtx.fillStyle = tk.sell;
    jCtx.font = '10px "JetBrains Mono", monospace';
    jCtx.fillText('+3% target', histW + 6, yOf(0.03) - 5);
    jCtx.restore();

    jCtx.save();
    jCtx.strokeStyle = tk.buy;
    jCtx.lineWidth = 1.6;
    if (tk.glow) { jCtx.shadowColor = tk.buy; jCtx.shadowBlur = 8; }
    jCtx.beginPath();
    for (let i = 0; i <= 18; i++) {
      const x = (i / 18) * histW;
      const y = yOf(-0.012 * (1 - i / 18) + Math.sin(i * 0.6) * 0.004 * (1 - i / 18));
      if (i === 0) jCtx.moveTo(x, y); else jCtx.lineTo(x, y);
    }
    jCtx.stroke();
    jCtx.restore();

    jCtx.strokeStyle = tk.accent;
    jCtx.setLineDash([2, 3]);
    jCtx.beginPath(); jCtx.moveTo(histW, padY); jCtx.lineTo(histW, h - padY); jCtx.stroke();
    jCtx.setLineDash([]);

    const steps = 40;
    const maxStep = Math.max(1, Math.floor(steps * janusProg));
    const bins = new Array(16).fill(0);

    for (let p = 0; p < janusPaths.length; p++) {
      const path = janusPaths[p];
      jCtx.beginPath();
      for (let i = 0; i <= maxStep; i++) {
        const x = histW + (i / steps) * plotW;
        const y = yOf(path.arr[i]);
        if (i === 0) jCtx.moveTo(x, y); else jCtx.lineTo(x, y);
      }
      jCtx.strokeStyle = path.touched
        ? (tk.isLight ? 'rgba(15, 157, 118, 0.14)' : 'rgba(46, 230, 168, 0.14)')
        : (tk.isLight ? 'rgba(37, 99, 235, 0.09)' : 'rgba(110, 168, 254, 0.09)');
      jCtx.lineWidth = 1;
      jCtx.stroke();

      if (janusProg >= 0.95) {
        const endV = path.arr[steps];
        const bi = Math.max(0, Math.min(15, Math.floor(((endV - minV) / (maxV - minV)) * 16)));
        bins[bi]++;
      }
    }

    jCtx.save();
    jCtx.beginPath();
    for (let i = 0; i <= maxStep; i++) {
      const vals = janusPaths.map((p) => p.arr[i]).sort((a, b) => a - b);
      const x = histW + (i / steps) * plotW;
      const y = yOf(vals[64]);
      if (i === 0) jCtx.moveTo(x, y); else jCtx.lineTo(x, y);
    }
    jCtx.strokeStyle = tk.buy;
    jCtx.lineWidth = 1.8;
    if (tk.glow) { jCtx.shadowColor = tk.buy; jCtx.shadowBlur = 10; }
    jCtx.stroke();
    jCtx.restore();

    const maxBin = Math.max(1, ...bins);
    const binH = plotH / 16;
    for (let i = 0; i < 16; i++) {
      const bw = (bins[i] / maxBin) * 42;
      const by = padY + plotH - (i + 1) * binH;
      jCtx.fillStyle = i >= 9
        ? (tk.isLight ? 'rgba(15, 157, 118, 0.45)' : 'rgba(46, 230, 168, 0.45)')
        : (tk.isLight ? 'rgba(37, 99, 235, 0.28)' : 'rgba(110, 168, 254, 0.30)');
      jCtx.fillRect(histBoxX, by + 1, bw, binH - 2);
    }
  }

  const rerollBtn = document.getElementById('launch-reroll-btn');
  if (rerollBtn) {
    rerollBtn.addEventListener('click', () => {
      janusManual = true;
      janusSeed += 7919;
      genJanus(janusSeed);
    });
  }

  // ── 3. Module 2: Mayor Timing (Gently breathes until user drags slider) ──
  const elCanvas = document.getElementById('launch-election-canvas');
  const eCtx = elCanvas ? elCanvas.getContext('2d') : null;
  const elSlider = document.getElementById('launch-election-slider');
  let electionVal = 68;
  let electionManual = false;

  function drawElection(tk) {
    if (!elCanvas || !eCtx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = elCanvas.parentElement.clientWidth - 32;
    const h = elCanvas.parentElement.clientHeight - 24;
    if (w <= 0 || h <= 0) return;
    if (elCanvas.width !== Math.floor(w * dpr) || elCanvas.height !== Math.floor(h * dpr)) {
      elCanvas.width = Math.max(1, Math.floor(w * dpr));
      elCanvas.height = Math.max(1, Math.floor(h * dpr));
    }
    eCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    eCtx.clearRect(0, 0, w, h);

    const shock = electionVal / 100;
    const hrs = Math.round(48 - shock * 44);
    const mTag = document.getElementById('launch-mayor-tag');
    const fErr = document.getElementById('launch-faunus-err');
    const sErr = document.getElementById('launch-saturn-err');
    if (mTag) mTag.textContent = `Election in ${hrs}h`;
    if (fErr) fErr.textContent = `${(0.7 + shock * 0.4).toFixed(1)}% off`;
    if (sErr) sErr.textContent = `${(1.4 + shock * 5.2).toFixed(1)}% off`;

    const padT = 22;
    const padB = 22;
    const padL = 6;
    const padR = 8;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const N = 64;
    const nowIdx = 30;
    const xOf = (i) => padL + (i / (N - 1)) * plotW;
    const yOf = (v) => padT + plotH * (1 - (v + 0.05) / 0.22);

    eCtx.strokeStyle = tk.line;
    eCtx.lineWidth = 1;
    for (let k = 0; k <= 3; k++) {
      const y = Math.round(padT + (plotH * k) / 3) + 0.5;
      eCtx.beginPath(); eCtx.moveTo(padL, y); eCtx.lineTo(w - padR, y); eCtx.stroke();
    }

    const elecX = xOf(42);
    eCtx.fillStyle = tk.isLight ? 'rgba(181, 115, 20, 0.09)' : 'rgba(255, 177, 61, 0.08)';
    eCtx.fillRect(elecX - 10, padT, 20, plotH);
    eCtx.fillStyle = tk.sell;
    eCtx.font = '10px "JetBrains Mono", monospace';
    eCtx.textAlign = 'center';
    eCtx.fillText('Mayor swap', elecX, padT - 6);

    const actual = [];
    const faunus = [];
    const saturn = [];
    for (let i = 0; i < N; i++) {
      const base = 0.02 + Math.sin(i * 0.24) * 0.012;
      const spike = shock * 0.115 * Math.exp(-Math.pow((i - 44) / 8.5, 2));
      actual.push(base + spike);
      faunus.push(base + spike * 0.93 + Math.sin(i * 0.4) * 0.004);
      saturn.push(base + (i > 44 ? spike * 0.35 : 0.005));
    }

    eCtx.strokeStyle = tk.accent;
    eCtx.setLineDash([2, 3]);
    eCtx.beginPath(); eCtx.moveTo(xOf(nowIdx), padT); eCtx.lineTo(xOf(nowIdx), padT + plotH); eCtx.stroke();
    eCtx.setLineDash([]);

    eCtx.beginPath();
    for (let i = 0; i < N; i++) {
      const x = xOf(i); const y = yOf(actual[i]);
      if (i === 0) eCtx.moveTo(x, y); else eCtx.lineTo(x, y);
    }
    eCtx.strokeStyle = tk.text3;
    eCtx.lineWidth = 1.4;
    eCtx.stroke();

    eCtx.save();
    eCtx.beginPath();
    for (let i = nowIdx; i < N; i++) {
      const x = xOf(i); const y = yOf(saturn[i]);
      if (i === nowIdx) eCtx.moveTo(x, y); else eCtx.lineTo(x, y);
    }
    eCtx.strokeStyle = tk.sell;
    eCtx.setLineDash([4, 4]);
    eCtx.lineWidth = 1.6;
    eCtx.stroke();
    eCtx.restore();

    eCtx.save();
    eCtx.beginPath();
    for (let i = nowIdx; i < N; i++) {
      const x = xOf(i); const y = yOf(faunus[i]);
      if (i === nowIdx) eCtx.moveTo(x, y); else eCtx.lineTo(x, y);
    }
    eCtx.strokeStyle = tk.buy;
    eCtx.lineWidth = 1.9;
    if (tk.glow) { eCtx.shadowColor = tk.buy; eCtx.shadowBlur = 10; }
    eCtx.stroke();
    eCtx.restore();

    eCtx.textAlign = 'left';
    eCtx.fillStyle = tk.text3;
    eCtx.fillText('Actual', padL + 4, padT + plotH + 15);
    eCtx.fillStyle = tk.buy;
    eCtx.fillText('Lucrum', padL + 60, padT + plotH + 15);
    eCtx.fillStyle = tk.sell;
    eCtx.fillText('Simple rule', padL + 118, padT + plotH + 15);
  }

  if (elSlider) {
    elSlider.addEventListener('input', (e) => {
      electionManual = true;
      electionVal = Number(e.target.value);
      drawElection(tokens());
    });
  }

  // ── 4. Module 3: Wall Protection (Auto-demos every 4.5s until clicked) ──
  let wallInjected = false;
  let wallManual = false;
  function renderMiniBook() {
    const host = document.getElementById('launch-mini-book');
    if (!host) return;
    const rows = [
      { side: 'ask', p: '12,276,000', q: 48, w: 22, note: '' },
      { side: 'ask', p: '12,270,100', q: wallInjected ? 312 : 62, w: wallInjected ? 94 : 28, wall: wallInjected, note: wallInjected ? 'Big wall – trimmed' : '' },
      { side: 'ask', p: '12,268,400', q: 51, w: 24, step: wallInjected, note: wallInjected ? 'Sell just under' : 'Best sell' },
      { side: 'bid', p: '12,221,900', q: 84, w: 40, note: 'Best buy' },
      { side: 'bid', p: '12,216,500', q: 118, w: 56, note: '' },
      { side: 'bid', p: '12,210,000', q: 142, w: 66, note: '' },
    ];
    host.innerHTML = rows.map((r) => `
      <div class="k-mb-row ${r.side} ${r.wall ? 'wall-hit' : ''} ${r.step ? 'step-under' : ''}">
        <div class="k-mb-bar" style="width:${r.w}%"></div>
        <span class="p">${r.p}</span>
        <span class="q">${r.q}</span>
        <span class="n">${r.note}</span>
      </div>`).join('');
    const tag = document.getElementById('launch-wall-policy');
    const ratio = document.getElementById('launch-wall-ratio');
    const cap = document.getElementById('launch-wall-cap');
    const btn = document.getElementById('launch-wall-btn');
    if (tag) tag.textContent = wallInjected ? 'Wall found – size halved' : 'Normal book';
    if (ratio) ratio.textContent = wallInjected ? '74%' : '31%';
    if (cap) cap.textContent = wallInjected ? '50%' : '100%';
    if (btn) {
      btn.textContent = wallInjected ? 'Clear wall' : 'Test big wall';
      btn.classList.toggle('is-sell', wallInjected);
    }
  }
  const wallBtn = document.getElementById('launch-wall-btn');
  if (wallBtn) {
    wallBtn.addEventListener('click', () => {
      wallManual = true;
      wallInjected = !wallInjected;
      renderMiniBook();
    });
  }

  // ── 5. Module 4: Smart Capital Split (Auto-cycles modes gently until clicked) ──
  const flowCanvas = document.getElementById('launch-flow-canvas');
  const fCtx = flowCanvas ? flowCanvas.getContext('2d') : null;
  const FLOW_MODES = {
    active:      { tag: 'Active mode', net: 'Fast flips',  weights: [0.34, 0.28, 0.22, 0.16], labels: ['Booster Cookie', 'Recombobulator', 'Stock of Stonks', 'Ench. Diamond'] },
    directional: { tag: 'Hold mode',   net: '2-day holds', weights: [0.46, 0.30, 0.16, 0.08], labels: ['Stock of Stonks', 'Booster Cookie', 'Recombobulator', 'Catalyst'] },
    away:        { tag: 'Away mode',   net: 'Overnight',   weights: [0.26, 0.26, 0.25, 0.23], labels: ['Ench. Diamond', 'Booster Cookie', 'Recombobulator', 'Hyper Catalyst'] },
  };
  const MODE_ORDER = ['active', 'directional', 'away'];
  let curMode = 'active';
  let modeManual = false;
  const animWeights = [...FLOW_MODES.active.weights];

  function applyMode(mode) {
    curMode = mode;
    document.querySelectorAll('#launch-mode-btns button').forEach((x) => {
      x.classList.toggle('is-active', x.dataset.mode === curMode);
    });
    const tag = document.getElementById('launch-mode-tag');
    const net = document.getElementById('launch-flow-net');
    if (tag) tag.textContent = FLOW_MODES[curMode].tag;
    if (net) net.textContent = FLOW_MODES[curMode].net;
  }

  function drawFlow(t, tk) {
    if (!flowCanvas || !fCtx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = flowCanvas.parentElement.clientWidth - 32;
    const h = flowCanvas.parentElement.clientHeight - 24;
    if (w <= 0 || h <= 0) return;
    if (flowCanvas.width !== Math.floor(w * dpr) || flowCanvas.height !== Math.floor(h * dpr)) {
      flowCanvas.width = Math.max(1, Math.floor(w * dpr));
      flowCanvas.height = Math.max(1, Math.floor(h * dpr));
    }
    fCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fCtx.clearRect(0, 0, w, h);

    const target = FLOW_MODES[curMode].weights;
    for (let i = 0; i < 4; i++) {
      animWeights[i] += (target[i] - animWeights[i]) * (reducedMotion() ? 1 : 0.12);
    }

    const srcX = 82;
    const srcY = h / 2;
    const dstX = w - 152;
    const ys = [h * 0.16, h * 0.39, h * 0.62, h * 0.85];
    const cols = [tk.buy, tk.accent, tk.sell, tk.text2];

    fCtx.fillStyle = tk.surface2;
    fCtx.strokeStyle = tk.lineStrong;
    fCtx.lineWidth = 1;
    fCtx.beginPath();
    fCtx.roundRect(4, srcY - 24, 76, 48, 4);
    fCtx.fill();
    fCtx.stroke();
    fCtx.fillStyle = tk.text3;
    fCtx.font = '10px "Inter", sans-serif';
    fCtx.fillText('Budget', 13, srcY - 5);
    fCtx.fillStyle = tk.text;
    fCtx.font = '600 12.5px "JetBrains Mono", monospace';
    fCtx.fillText('500M', 13, srcY + 12);

    for (let i = 0; i < 4; i++) {
      const wt = animWeights[i];
      const dy = ys[i];
      const cx1 = srcX + (dstX - srcX) * 0.45;
      const cx2 = srcX + (dstX - srcX) * 0.55;

      fCtx.save();
      fCtx.beginPath();
      fCtx.moveTo(srcX, srcY);
      fCtx.bezierCurveTo(cx1, srcY, cx2, dy, dstX, dy);
      fCtx.strokeStyle = cols[i];
      fCtx.globalAlpha = 0.24 + wt * 0.62;
      fCtx.lineWidth = 1.5 + wt * 13;
      fCtx.stroke();
      fCtx.restore();

      if (!reducedMotion()) {
        const u = ((t * 0.00042) + i * 0.23) % 1;
        const inv = 1 - u;
        const px = inv * inv * inv * srcX + 3 * inv * inv * u * cx1 + 3 * inv * u * u * cx2 + u * u * u * dstX;
        const py = inv * inv * inv * srcY + 3 * inv * inv * u * srcY + 3 * inv * u * u * dy + u * u * u * dy;
        fCtx.save();
        fCtx.fillStyle = cols[i];
        if (tk.glow) { fCtx.shadowColor = cols[i]; fCtx.shadowBlur = 8; }
        fCtx.fillRect(px - 2.5, py - 2.5, 5, 5);
        fCtx.restore();
      }

      const lbl = FLOW_MODES[curMode].labels[i];
      const amt = Math.round(500 * wt);
      fCtx.fillStyle = tk.surface2;
      fCtx.strokeStyle = tk.line;
      fCtx.beginPath();
      fCtx.roundRect(dstX + 6, dy - 15, 142, 30, 4);
      fCtx.fill();
      fCtx.stroke();
      fCtx.fillStyle = cols[i];
      fCtx.fillRect(dstX + 6, dy - 15, 2, 30);

      fCtx.fillStyle = tk.text;
      fCtx.font = '500 10.5px "Inter", sans-serif';
      fCtx.fillText(lbl, dstX + 14, dy - 2);
      fCtx.fillStyle = tk.text2;
      fCtx.font = '9.5px "JetBrains Mono", monospace';
      fCtx.fillText(`${amt}M (${Math.round(wt * 100)}%)`, dstX + 14, dy + 10);
    }
  }

  document.querySelectorAll('#launch-mode-btns button').forEach((b) => {
    b.addEventListener('click', () => {
      modeManual = true;
      applyMode(b.dataset.mode || 'active');
    });
  });

  // ── Gentle automatic showcase timers (pause instantly if user interacts) ──
  const autoTimers = [];
  if (!reducedMotion()) {
    autoTimers.push(setInterval(() => {
      if (document.hidden || janusManual) return;
      janusSeed += 7919;
      genJanus(janusSeed);
    }, 6500));

    autoTimers.push(setInterval(() => {
      if (document.hidden || wallManual) return;
      wallInjected = !wallInjected;
      renderMiniBook();
    }, 4800));

    autoTimers.push(setInterval(() => {
      if (document.hidden || modeManual) return;
      const nextIdx = (MODE_ORDER.indexOf(curMode) + 1) % MODE_ORDER.length;
      applyMode(MODE_ORDER[nextIdx]);
    }, 5200));
  }

  let rafId = null;
  function tick(t) {
    if (!document.hidden) {
      const tk = tokens();
      if (!electionManual && !reducedMotion()) {
        electionVal = Math.round(52 + Math.sin(t * 0.00055) * 34);
        if (elSlider) elSlider.value = String(electionVal);
        drawElection(tk);
      }
      drawHero(t, tk);
      drawJanus(tk);
      drawFlow(t, tk);
    }
    rafId = requestAnimationFrame(tick);
  }

  window.addEventListener('resize', () => {
    resizeHero();
    drawElection(tokens());
  });
  window.addEventListener('pagehide', () => {
    if (rafId) cancelAnimationFrame(rafId);
    autoTimers.forEach((id) => clearInterval(id));
  });

  new MutationObserver(() => drawElection(tokens())).observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-theme'],
  });

  resizeHero();
  genJanus(janusSeed);
  drawElection(tokens());
  renderMiniBook();
  rafId = requestAnimationFrame(tick);
}
