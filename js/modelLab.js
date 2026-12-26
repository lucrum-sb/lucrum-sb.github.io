// Plain-English, self-animating 6-family model visualiser for web/models/.
// Shows what each real Lucrum model family does using live CSS tokens (dark + light).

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

const FAMILIES = [
  {
    id: 'minerva', name: 'Minerva', type: 'Neural', colorVar: '--accent',
    short: 'Smooth price range',
    badge: 'Predicts the likely price and low-to-high range at once',
    hint: 'Hover the right side to read exact ranges',
    metrics: [
      { k: 'Style', v: 'Neural curve', cls: 'accent' },
      { k: 'Look-ahead', v: '34 steps', cls: 'buy' },
      { k: 'Bands', v: 'Clean range', cls: 'buy' },
    ],
  },
  {
    id: 'janus', name: 'Janus', type: 'Paths', colorVar: '--buy',
    short: '128 price paths',
    badge: 'Simulates 128 possible futures to show upside and risk',
    hint: 'Switch market mood or run a fresh set of paths',
    metrics: [
      { k: 'Simulated', v: '128 paths', cls: 'buy' },
      { k: 'Speed', v: 'Short + long', cls: 'accent' },
      { k: 'Shows', v: 'Tail risk', cls: 'buy' },
    ],
  },
  {
    id: 'faunus', name: 'Faunus', type: 'Trees', colorVar: '--buy',
    short: 'Event decision tree',
    badge: 'Checks mayor timing, demand, and walls step by step',
    hint: 'Click any toggle above to test a different scenario',
    metrics: [
      { k: 'Base', v: '+0.40%', cls: '' },
      { k: 'Forecast', v: '+3.10%', cls: 'buy' },
      { k: 'Path', v: 'Breakout', cls: 'accent' },
    ],
  },
  {
    id: 'diana', name: 'Diana', type: 'Matches', colorVar: '--sell',
    short: 'Similar past weeks',
    badge: 'Finds the 8 closest past weeks and plots what happened next',
    hint: 'Hover any dot on the left to spotlight that past week',
    metrics: [
      { k: 'Matches', v: 'Top 8 weeks', cls: 'sell' },
      { k: 'Method', v: 'Pure history', cls: 'buy' },
      { k: 'Typical', v: '+2.1%', cls: 'accent' },
    ],
  },
  {
    id: 'fortuna', name: 'Fortuna', type: 'Odds', colorVar: '--accent',
    short: 'Target hit odds',
    badge: 'Estimates the chance a price hits your target in 12h or 48h',
    hint: 'Drag the amber target line up or down on the chart',
    metrics: [
      { k: 'Target', v: '+3.2%', cls: 'sell' },
      { k: 'In 12h', v: '28%', cls: 'accent' },
      { k: 'In 48h', v: '68%', cls: 'buy' },
    ],
  },
  {
    id: 'saturn', name: 'Saturn', type: 'Baseline', colorVar: '--text-2',
    short: 'Simple average rule',
    badge: 'Simple mean-reversion benchmark with no event awareness',
    hint: 'Toggle Mayor shock to see why learned models matter',
    metrics: [
      { k: 'Rules', v: 'Own history', cls: '' },
      { k: 'Events', v: 'Not tracked', cls: 'sell' },
      { k: 'Use', v: 'Baseline', cls: '' },
    ],
  },
];

const DIANA_ANALOGS = [
  { x: 0.52, y: 0.44, date: 'Nov 18', dist: 0.06, drift: 0.036, wave: 0.7 },
  { x: 0.44, y: 0.55, date: 'Oct 29', dist: 0.08, drift: 0.024, wave: 1.4 },
  { x: 0.59, y: 0.53, date: 'Sep 14', dist: 0.09, drift: 0.044, wave: 2.1 },
  { x: 0.47, y: 0.38, date: 'Aug 03', dist: 0.11, drift: 0.015, wave: 2.9 },
  { x: 0.62, y: 0.41, date: 'Jul 22', dist: 0.12, drift: 0.029, wave: 3.4 },
  { x: 0.39, y: 0.46, date: 'Jun 11', dist: 0.13, drift: -0.008, wave: 4.1 },
  { x: 0.55, y: 0.62, date: 'May 05', dist: 0.15, drift: 0.019, wave: 4.8 },
  { x: 0.41, y: 0.61, date: 'Apr 17', dist: 0.16, drift: 0.009, wave: 5.5 },
];
const DIANA_BG = Array.from({ length: 42 }, (_, i) => ({
  x: 0.1 + ((i * 37) % 80) / 100,
  y: 0.12 + ((i * 53) % 76) / 100,
}));

export function mountModelLab() {
  const railList = document.getElementById('obs-family-list');
  const stageTitle = document.getElementById('obs-stage-title');
  const stageBadge = document.getElementById('obs-stage-badge');
  const stageControls = document.getElementById('obs-stage-controls');
  const stripMetrics = document.getElementById('obs-strip-metrics');
  const stripHint = document.getElementById('obs-strip-hint');
  const stageWrap = document.getElementById('obs-canvas-wrap');
  const canvas = document.getElementById('obs-canvas');
  if (!railList || !canvas) return;

  const ctx = canvas.getContext('2d');
  let activeFam = 'minerva';
  const mouse = { x: -1, y: -1, down: false };

  let minervaTemp = 1.0;
  let janusVol = 1.0;
  let janusSeed = 101;
  let janusPaths = [];
  let janusAnim = 1;
  const faunusFlags = { derpy: true, imb: true, wall: false };
  let faunusManual = false;
  let dianaHover = -1;
  let dianaAutoIdx = 0;
  let fortunaBarrier = 0.032;
  let saturnShock = true;

  function buildJanus() {
    let s = janusSeed >>> 0;
    const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const g = () => Math.sqrt(-2 * Math.log(Math.max(1e-6, r()))) * Math.cos(2 * Math.PI * r());
    janusPaths = [];
    for (let p = 0; p < 128; p++) {
      const arr = [0];
      let v = 0;
      for (let i = 1; i <= 48; i++) {
        v += 0.00052 + g() * 0.0042 * janusVol;
        arr.push(v);
      }
      janusPaths.push(arr);
    }
    janusAnim = reducedMotion() ? 1 : 0;
  }

  function renderRail() {
    railList.innerHTML = FAMILIES.map((f) => `
      <button class="obs-fam-btn ${f.id === activeFam ? 'active' : ''}" data-fam="${f.id}" style="--fam-color:var(${f.colorVar})" type="button">
        <div class="obs-fam-top">
          <span class="obs-fam-name"><span class="obs-fam-dot"></span>${f.name}</span>
          <span class="obs-fam-type">${f.type}</span>
        </div>
        <div class="obs-fam-sub">${f.short}</div>
      </button>`).join('');
    railList.querySelectorAll('.obs-fam-btn').forEach((b) => {
      b.addEventListener('click', () => selectFamily(b.dataset.fam));
    });
  }

  function updateStripMetrics() {
    const f = FAMILIES.find((x) => x.id === activeFam);
    let metrics = f.metrics;
    if (activeFam === 'faunus') {
      const out = 0.4 + (faunusFlags.derpy ? 1.65 : -0.15) + (faunusFlags.imb ? 0.80 : -0.35) + (faunusFlags.wall ? -1.10 : 0.25);
      metrics = [
        { k: 'Starting point', v: '+0.40%', cls: '' },
        { k: 'Forecast', v: `${out >= 0 ? '+' : ''}${out.toFixed(2)}%`, cls: out >= 0 ? 'buy' : 'sell' },
        { k: 'Result', v: faunusFlags.wall ? 'Trimmed for wall' : (faunusFlags.derpy ? 'Strong buy' : 'Flat'), cls: 'accent' },
      ];
    } else if (activeFam === 'fortuna') {
      const probAt = (hr) => Math.min(0.98, (1 - Math.exp(-hr / (16 + fortunaBarrier * 420))) * Math.exp(-fortunaBarrier * 5.2));
      metrics = [
        { k: 'Target', v: `+${(fortunaBarrier * 100).toFixed(1)}%`, cls: 'sell' },
        { k: 'In 12h', v: `${Math.round(probAt(12) * 100)}%`, cls: 'accent' },
        { k: 'In 48h', v: `${Math.round(probAt(48) * 100)}%`, cls: 'buy' },
      ];
    }
    stripMetrics.innerHTML = metrics.map((m) => `<span>${m.k} <strong class="${m.cls}">${m.v}</strong></span>`).join('');
  }

  function renderStageHeader() {
    const f = FAMILIES.find((x) => x.id === activeFam);
    stageTitle.textContent = f.name;
    stageBadge.textContent = f.badge;
    stripHint.textContent = f.hint;

    if (activeFam === 'minerva') {
      stageControls.innerHTML = `
        <button class="k-btn ${minervaTemp === 0.7 ? 'is-accent' : ''}" data-temp="0.7" type="button">Calm</button>
        <button class="k-btn ${minervaTemp === 1.0 ? 'is-accent' : ''}" data-temp="1.0" type="button">Normal</button>
        <button class="k-btn ${minervaTemp === 1.5 ? 'is-accent' : ''}" data-temp="1.5" type="button">Volatile</button>`;
      stageControls.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        minervaTemp = Number(b.dataset.temp);
        renderStageHeader();
      }));
    } else if (activeFam === 'janus') {
      stageControls.innerHTML = `
        <button class="k-btn ${janusVol === 0.7 ? 'is-buy' : ''}" data-vol="0.7" type="button">Calm</button>
        <button class="k-btn ${janusVol === 1.0 ? 'is-buy' : ''}" data-vol="1.0" type="button">Normal</button>
        <button class="k-btn ${janusVol === 1.65 ? 'is-buy' : ''}" data-vol="1.65" type="button">Event</button>
        <button class="k-btn" id="obs-reroll-janus" type="button">Run again</button>`;
      stageControls.querySelectorAll('[data-vol]').forEach((b) => b.addEventListener('click', () => {
        janusVol = Number(b.dataset.vol);
        buildJanus();
        renderStageHeader();
      }));
      const rBtn = document.getElementById('obs-reroll-janus');
      if (rBtn) rBtn.addEventListener('click', () => { janusSeed += 997; buildJanus(); });
    } else if (activeFam === 'faunus') {
      stageControls.innerHTML = `
        <button class="k-btn ${faunusFlags.derpy ? 'is-buy' : ''}" data-flag="derpy" type="button">Mayor soon</button>
        <button class="k-btn ${faunusFlags.imb ? 'is-buy' : ''}" data-flag="imb" type="button">Strong demand</button>
        <button class="k-btn ${faunusFlags.wall ? 'is-sell' : ''}" data-flag="wall" type="button">Big sell wall</button>`;
      stageControls.querySelectorAll('[data-flag]').forEach((b) => b.addEventListener('click', () => {
        faunusManual = true;
        faunusFlags[b.dataset.flag] = !faunusFlags[b.dataset.flag];
        renderStageHeader();
      }));
    } else if (activeFam === 'diana') {
      const idx = dianaHover >= 0 ? dianaHover : dianaAutoIdx;
      stageControls.innerHTML = `<span class="k-mod-tag" id="obs-diana-label">Highlighting: ${DIANA_ANALOGS[idx].date}</span>`;
    } else if (activeFam === 'fortuna') {
      stageControls.innerHTML = `
        <button class="k-btn" data-bar="0.02" type="button">+2%</button>
        <button class="k-btn" data-bar="0.032" type="button">+3.2%</button>
        <button class="k-btn" data-bar="0.05" type="button">+5%</button>
        <button class="k-btn" data-bar="0.08" type="button">+8%</button>`;
      stageControls.querySelectorAll('[data-bar]').forEach((b) => b.addEventListener('click', () => {
        fortunaBarrier = Number(b.dataset.bar);
        updateStripMetrics();
      }));
    } else {
      stageControls.innerHTML = `<button class="k-btn ${saturnShock ? 'is-accent' : ''}" id="obs-saturn-shock" type="button">${saturnShock ? 'Mayor shock: On' : 'Calm market'}</button>`;
      const sBtn = document.getElementById('obs-saturn-shock');
      if (sBtn) sBtn.addEventListener('click', () => { saturnShock = !saturnShock; renderStageHeader(); });
    }
    updateStripMetrics();
  }

  function selectFamily(id) {
    activeFam = id;
    dianaHover = -1;
    if (id === 'janus') buildJanus();
    renderRail();
    renderStageHeader();
  }

  function setupCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = stageWrap.clientWidth - 36;
    const h = stageWrap.clientHeight - 24;
    if (w <= 0 || h <= 0) return { w: 0, h: 0 };
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function drawMinerva(w, h, t, tk) {
    const compact = w < 540;
    const splitX = compact ? 0 : Math.floor(w * 0.35);
    if (!compact) {
      ctx.strokeStyle = tk.line;
      ctx.beginPath(); ctx.moveTo(splitX + 0.5, 8); ctx.lineTo(splitX + 0.5, h - 8); ctx.stroke();

      const layers = [
        { x: 66, labels: ['Price', 'Spread', 'Demand', 'Mayor', 'Volume', 'Trend'] },
        { x: (66 + (splitX - 54)) / 2, labels: ['', '', '', '', ''] },
        { x: splitX - 54, labels: ['Low', 'Low-mid', 'Likely', 'High-mid', 'High'] },
      ];
      const nodePos = layers.map((L) => L.labels.map((lbl, i) => ({
        x: L.x,
        y: 38 + ((h - 76) * i) / (L.labels.length - 1),
        lbl,
      })));

      for (let l = 0; l < 2; l++) {
        const A = nodePos[l];
        const B = nodePos[l + 1];
        A.forEach((a, i) => {
          B.forEach((b, j) => {
            const active = ((i + j) % 2 === 0);
            ctx.strokeStyle = active
              ? (tk.isLight ? 'rgba(37, 99, 235, 0.25)' : 'rgba(110, 168, 254, 0.22)')
              : (tk.isLight ? 'rgba(90, 98, 112, 0.16)' : 'rgba(50, 56, 68, 0.32)');
            ctx.lineWidth = active ? 1.1 : 0.8;
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

            if (!reducedMotion() && active && ((i * 3 + j) % 3 === 0)) {
              const u = ((t * 0.00065) + l * 0.45 + (i + j) * 0.13) % 1;
              ctx.fillStyle = tk.accent;
              ctx.fillRect(a.x + (b.x - a.x) * u - 1.5, a.y + (b.y - a.y) * u - 1.5, 3, 3);
            }
          });
        });
      }

      ctx.font = '10px "Inter", sans-serif';
      nodePos.forEach((col, ci) => {
        col.forEach((n) => {
          ctx.fillStyle = tk.surface;
          ctx.strokeStyle = ci === 2 ? tk.accent : tk.lineStrong;
          ctx.lineWidth = 1.4;
          ctx.fillRect(n.x - 4, n.y - 4, 8, 8);
          ctx.strokeRect(n.x - 4, n.y - 4, 8, 8);
          if (n.lbl) {
            ctx.fillStyle = ci === 2 ? tk.accent : tk.text2;
            ctx.textAlign = ci === 0 ? 'right' : 'left';
            ctx.fillText(n.lbl, ci === 0 ? n.x - 10 : n.x + 10, n.y + 3.5);
          }
        });
      });
    }

    const x0 = compact ? 8 : splitX + 24;
    const x1 = w - 50;
    const y0 = 24;
    const y1 = h - 28;
    const pW = x1 - x0;
    const pH = y1 - y0;
    const H = 34;
    const xOf = (i) => x0 + (i / (H - 1)) * pW;
    const yOf = (v) => y0 + pH * (1 - (v + 0.055) / 0.145);

    ctx.strokeStyle = tk.line;
    ctx.lineWidth = 1;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = tk.text3;
    ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const y = Math.round(y0 + (pH * k) / 4) + 0.5;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      const pct = (0.09 - (0.145 * k) / 4) * 100;
      ctx.fillText(`${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`, w - 4, y + 3);
    }

    const q50 = []; const q10 = []; const q25 = []; const q75 = []; const q90 = [];
    for (let i = 0; i < H; i++) {
      const s = i / (H - 1);
      const med = 0.026 * Math.pow(s, 0.85) + Math.sin(s * 5) * 0.003;
      const spread = (0.008 + Math.pow(s, 0.72) * 0.042) * minervaTemp;
      q50.push(med);
      q25.push(med - spread * 0.48);
      q75.push(med + spread * 0.52);
      q10.push(med - spread);
      q90.push(med + spread * 1.12);
    }

    const fillBand = (upper, lower, color) => {
      ctx.beginPath();
      for (let i = 0; i < H; i++) { const x = xOf(i); const y = yOf(upper[i]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
      for (let i = H - 1; i >= 0; i--) ctx.lineTo(xOf(i), yOf(lower[i]));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    fillBand(q90, q10, tk.isLight ? 'rgba(37, 99, 235, 0.09)' : 'rgba(110, 168, 254, 0.09)');
    fillBand(q75, q25, tk.isLight ? 'rgba(37, 99, 235, 0.16)' : 'rgba(110, 168, 254, 0.16)');

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < H; i++) { const x = xOf(i); const y = yOf(q50[i]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    ctx.strokeStyle = tk.accent;
    ctx.lineWidth = 2;
    if (tk.glow) { ctx.shadowColor = tk.accent; ctx.shadowBlur = 12; }
    ctx.stroke();
    ctx.restore();

    if (mouse.x > x0 && mouse.x < x1) {
      const idx = Math.max(0, Math.min(H - 1, Math.round(((mouse.x - x0) / pW) * (H - 1))));
      const hx = xOf(idx);
      ctx.strokeStyle = tk.lineStrong;
      ctx.beginPath(); ctx.moveTo(hx, y0); ctx.lineTo(hx, y1); ctx.stroke();
      ctx.fillStyle = tk.accent;
      ctx.fillRect(hx - 3, yOf(q50[idx]) - 3, 6, 6);
      ctx.fillStyle = tk.text;
      ctx.textAlign = 'left';
      ctx.fillText(`Low ${(q10[idx] * 100).toFixed(1)}% · Likely ${(q50[idx] * 100).toFixed(1)}% · High +${(q90[idx] * 100).toFixed(1)}%`, x0 + 6, y0 + 12);
    }
  }

  function drawJanusStage(w, h, tk) {
    if (janusAnim < 1) janusAnim = Math.min(1, janusAnim + 0.036);
    const histW = w * 0.21;
    const histBoxX = w - 108;
    const plotW = histBoxX - histW - 10;
    const padY = 22;
    const plotH = h - padY * 2;
    const minV = -0.09;
    const maxV = 0.13;
    const yOf = (v) => padY + plotH * (1 - (v - minV) / (maxV - minV));

    ctx.strokeStyle = tk.line;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = tk.text3;
    ctx.textAlign = 'right';
    for (let v = -0.06; v <= 0.10; v += 0.04) {
      const y = Math.round(yOf(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(histBoxX - 8, y); ctx.stroke();
      ctx.fillText(`${v >= 0 ? '+' : ''}${(v * 100).toFixed(0)}%`, w - 4, y + 3);
    }

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const x = (i / 24) * histW;
      const y = yOf(-0.015 * (1 - i / 24) + Math.sin(i * 0.5) * 0.005 * (1 - i / 24));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = tk.buy;
    ctx.lineWidth = 1.8;
    if (tk.glow) { ctx.shadowColor = tk.buy; ctx.shadowBlur = 10; }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = tk.accent;
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(histW, padY); ctx.lineTo(histW, h - padY); ctx.stroke();
    ctx.setLineDash([]);

    const steps = 48;
    const curStep = Math.max(1, Math.floor(steps * janusAnim));
    const bins = new Array(20).fill(0);

    janusPaths.forEach((arr) => {
      ctx.beginPath();
      for (let i = 0; i <= curStep; i++) {
        const x = histW + (i / steps) * plotW;
        const y = yOf(arr[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      const endV = arr[steps];
      ctx.strokeStyle = endV > 0.03
        ? (tk.isLight ? 'rgba(15, 157, 118, 0.16)' : 'rgba(46, 230, 168, 0.14)')
        : (endV < -0.02
          ? (tk.isLight ? 'rgba(209, 67, 67, 0.14)' : 'rgba(255, 107, 107, 0.12)')
          : (tk.isLight ? 'rgba(37, 99, 235, 0.10)' : 'rgba(110, 168, 254, 0.09)'));
      ctx.lineWidth = 1;
      ctx.stroke();
      if (janusAnim > 0.9) {
        const bi = Math.max(0, Math.min(19, Math.floor(((endV - minV) / (maxV - minV)) * 20)));
        bins[bi]++;
      }
    });

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= curStep; i++) {
      const vals = janusPaths.map((a) => a[i]).sort((a, b) => a - b);
      const x = histW + (i / steps) * plotW;
      const y = yOf(vals[64]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = tk.buy;
    ctx.lineWidth = 2;
    if (tk.glow) { ctx.shadowColor = tk.buy; ctx.shadowBlur = 12; }
    ctx.stroke();
    ctx.restore();

    const maxB = Math.max(1, ...bins);
    const bh = plotH / 20;
    for (let i = 0; i < 20; i++) {
      const bw = (bins[i] / maxB) * 52;
      const by = padY + plotH - (i + 1) * bh;
      ctx.fillStyle = i >= 11 ? tk.buy : (i < 7 ? tk.loss : tk.accent);
      ctx.globalAlpha = 0.45;
      ctx.fillRect(histBoxX, by + 1, bw, bh - 2);
    }
    ctx.globalAlpha = 1;
  }

  function drawFaunus(w, h, t, tk) {
    const compact = w < 540;
    const splitX = compact ? 0 : Math.floor(w * 0.55);
    if (!compact) {
      ctx.strokeStyle = tk.line;
      ctx.beginPath(); ctx.moveTo(splitX + 0.5, 8); ctx.lineTo(splitX + 0.5, h - 8); ctx.stroke();

      const nodes = [
        { id: 'r',   x: splitX * 0.50, y: 36,  lbl: 'Mayor soon?', active: true },
        { id: 'l1',  x: splitX * 0.32, y: 122, lbl: 'Strong demand?', active: faunusFlags.derpy },
        { id: 'r1',  x: splitX * 0.82, y: 122, lbl: 'Normal week', active: !faunusFlags.derpy },
        { id: 'l2',  x: splitX * 0.22, y: 210, lbl: 'Big sell wall?', active: faunusFlags.derpy && faunusFlags.imb },
        { id: 'm2',  x: splitX * 0.58, y: 210, lbl: 'Light volume', active: faunusFlags.derpy && !faunusFlags.imb },
        { id: 'r2',  x: splitX * 0.84, y: 210, lbl: 'Steady price', active: !faunusFlags.derpy },
        { id: 'lf1', x: splitX * 0.12, y: 300, lbl: 'Trim +1.8%', leaf: true, active: faunusFlags.derpy && faunusFlags.imb && faunusFlags.wall },
        { id: 'lf2', x: splitX * 0.36, y: 300, lbl: 'Buy +3.1%', leaf: true, active: faunusFlags.derpy && faunusFlags.imb && !faunusFlags.wall },
        { id: 'lf3', x: splitX * 0.61, y: 300, lbl: 'Slow +1.7%', leaf: true, active: faunusFlags.derpy && !faunusFlags.imb },
        { id: 'lf4', x: splitX * 0.86, y: 300, lbl: 'Flat +0.2%', leaf: true, active: !faunusFlags.derpy },
      ];
      const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
      const edges = [
        ['r', 'l1', 'Yes'], ['r', 'r1', 'No'],
        ['l1', 'l2', 'Yes'], ['l1', 'm2', 'No'], ['r1', 'r2', ''],
        ['l2', 'lf1', 'Yes'], ['l2', 'lf2', 'No'], ['m2', 'lf3', ''], ['r2', 'lf4', ''],
      ];

      edges.forEach(([aId, bId, tag], idx) => {
        const a = byId[aId]; const b = byId[bId];
        const on = a.active && b.active;
        ctx.save();
        ctx.strokeStyle = on ? tk.buy : tk.lineStrong;
        ctx.lineWidth = on ? 2 : 1.1;
        if (on && tk.glow) { ctx.shadowColor = tk.buy; ctx.shadowBlur = 10; }
        ctx.beginPath();
        ctx.moveTo(a.x, a.y + 13);
        ctx.bezierCurveTo(a.x, (a.y + b.y) / 2, b.x, (a.y + b.y) / 2, b.x, b.y - 13);
        ctx.stroke();
        if (on && !reducedMotion()) {
          const u = ((t * 0.00085) + idx * 0.17) % 1;
          ctx.fillStyle = tk.text;
          ctx.fillRect(a.x + (b.x - a.x) * u - 2, a.y + 13 + (b.y - a.y - 26) * u - 2, 4, 4);
        }
        ctx.restore();
        if (tag) {
          ctx.fillStyle = on ? tk.buy : tk.text3;
          ctx.font = '10px "Inter", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(tag, (a.x + b.x) / 2, (a.y + b.y) / 2 - 3);
        }
      });

      nodes.forEach((n) => {
        const bw = n.leaf ? 92 : 114;
        const bh = 27;
        ctx.fillStyle = n.active ? (n.leaf ? (tk.isLight ? 'rgba(15, 157, 118, 0.14)' : 'rgba(46, 230, 168, 0.16)') : tk.surface2) : tk.surface;
        ctx.strokeStyle = n.active ? tk.buy : tk.line;
        ctx.lineWidth = n.active ? 1.4 : 1;
        ctx.beginPath();
        ctx.roundRect(n.x - bw / 2, n.y - bh / 2, bw, bh, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = n.active ? tk.text : tk.text3;
        ctx.font = n.leaf ? '500 10px "JetBrains Mono", monospace' : '500 10.5px "Inter", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(n.lbl, n.x, n.y + 3.5);
      });
    }

    const wx = compact ? 8 : splitX + 24;
    const numColX = w - 8;
    const barMaxX = w - 70;
    const barAreaW = Math.max(80, barMaxX - wx);
    const steps = [
      { lbl: 'Starting point', val: 0.40 },
      { lbl: 'Mayor coming', val: faunusFlags.derpy ? 1.65 : -0.15 },
      { lbl: 'Buyer demand', val: faunusFlags.imb ? 0.80 : -0.35 },
      { lbl: 'Sell wall check', val: faunusFlags.wall ? -1.10 : 0.25 },
    ];
    const total = steps.reduce((s, x) => s + x.val, 0);
    steps.push({ lbl: 'Final forecast', val: total, isTotal: true });

    ctx.fillStyle = tk.text2;
    ctx.font = '500 11px "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Why this forecast', wx, 22);

    const zeroX = wx + barAreaW * 0.28;
    const scale = (barAreaW * 0.66) / 3.4;
    const rowStep = compact ? Math.min(50, (h - 56) / 5) : 56;
    ctx.strokeStyle = tk.lineStrong;
    ctx.beginPath(); ctx.moveTo(zeroX, 38); ctx.lineTo(zeroX, h - 18); ctx.stroke();

    let running = 0;
    steps.forEach((st, i) => {
      const y = (compact ? 54 : 60) + i * rowStep;
      const xStart = st.isTotal ? zeroX : zeroX + running * scale;
      const xEnd = st.isTotal ? zeroX + st.val * scale : zeroX + (running + st.val) * scale;
      if (!st.isTotal) running += st.val;

      const col = st.isTotal ? tk.accent : (st.val >= 0 ? tk.buy : tk.loss);
      ctx.fillStyle = tk.text2;
      ctx.font = '11px "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(st.lbl, wx, y - 6);

      const bx1 = Math.max(wx, Math.min(barMaxX, Math.min(xStart, xEnd)));
      const bx2 = Math.max(wx, Math.min(barMaxX, Math.max(xStart, xEnd)));
      ctx.fillStyle = col;
      ctx.globalAlpha = st.isTotal ? 0.88 : 0.72;
      ctx.fillRect(bx1, y, Math.max(3, bx2 - bx1), 18);
      ctx.globalAlpha = 1;

      ctx.fillStyle = col;
      ctx.font = '500 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`${st.val >= 0 ? '+' : ''}${st.val.toFixed(2)}%`, numColX, y + 13);
    });
  }

  function drawDiana(w, h, tk) {
    const compact = w < 540;
    const splitX = compact ? 0 : Math.floor(w * 0.44);
    let newHover = -1;

    if (!compact) {
      ctx.strokeStyle = tk.line;
      ctx.beginPath(); ctx.moveTo(splitX + 0.5, 8); ctx.lineTo(splitX + 0.5, h - 8); ctx.stroke();

      const qx = splitX * 0.50;
      const qy = h * 0.49;
      ctx.fillStyle = tk.text2;
      ctx.font = '500 11px "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('Closest past weeks', 8, 18);

      ctx.strokeStyle = tk.line;
      [48, 96, 144].forEach((rad) => {
        ctx.beginPath(); ctx.arc(qx, qy, rad, 0, Math.PI * 2); ctx.stroke();
      });

      ctx.fillStyle = tk.lineStrong;
      DIANA_BG.forEach((p) => ctx.fillRect(p.x * (splitX - 24) + 12, p.y * (h - 48) + 28, 3, 3));

      DIANA_ANALOGS.forEach((a, i) => {
        const ax = a.x * (splitX - 24) + 12;
        const ay = a.y * (h - 48) + 28;
        if (mouse.x >= 0 && Math.hypot(mouse.x - ax, mouse.y - ay) < 16) newHover = i;
      });
    }
    dianaHover = newHover;
    const focusIdx = dianaHover >= 0 ? dianaHover : dianaAutoIdx;
    const lblEl = document.getElementById('obs-diana-label');
    if (lblEl) lblEl.textContent = `Showing match: ${DIANA_ANALOGS[focusIdx].date}`;

    if (!compact) {
      const qx = splitX * 0.50;
      const qy = h * 0.49;
      ctx.font = '10px "JetBrains Mono", monospace';
      DIANA_ANALOGS.forEach((a, i) => {
        const ax = a.x * (splitX - 24) + 12;
        const ay = a.y * (h - 48) + 28;
        const isFocus = focusIdx === i;
        ctx.strokeStyle = tk.sell;
        ctx.globalAlpha = isFocus ? 0.85 : 0.22;
        ctx.lineWidth = isFocus ? 1.8 : 1;
        ctx.beginPath(); ctx.moveTo(qx, qy); ctx.lineTo(ax, ay); ctx.stroke();
        ctx.globalAlpha = 1;

        ctx.fillStyle = isFocus ? tk.sell : tk.lineStrong;
        ctx.fillRect(ax - 3.5, ay - 3.5, 7, 7);
        if (isFocus) {
          ctx.fillStyle = tk.text;
          ctx.fillText(a.date, ax + 9, ay + 3);
        }
      });

      ctx.save();
      ctx.fillStyle = tk.accent;
      if (tk.glow) { ctx.shadowColor = tk.accent; ctx.shadowBlur = 12; }
      ctx.fillRect(qx - 4.5, qy - 4.5, 9, 9);
      ctx.restore();
    }

    const rx = compact ? 8 : splitX + 24;
    const rw = Math.max(100, w - rx - (compact ? 16 : 36));
    const ry0 = 28;
    const ry1 = h - 26;
    const yOf = (v) => ry0 + (ry1 - ry0) * (1 - (v + 0.03) / 0.095);
    ctx.strokeStyle = tk.line;
    ctx.beginPath(); ctx.moveTo(rx, yOf(0)); ctx.lineTo(rx + rw, yOf(0)); ctx.stroke();
    ctx.fillStyle = tk.text2;
    ctx.font = '500 11px "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('What happened next (+48h)', rx, 18);

    const steps = 40;
    DIANA_ANALOGS.forEach((a, idx) => {
      const isFocus = focusIdx === idx;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const v = a.drift * Math.pow(u, 0.85) + Math.sin(u * 7 + a.wave) * 0.006 * u;
        const x = rx + u * rw;
        const y = yOf(v);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = tk.sell;
      ctx.globalAlpha = isFocus ? 1 : 0.20;
      ctx.lineWidth = isFocus ? 2.2 : 1.2;
      if (isFocus && tk.glow) { ctx.shadowColor = tk.sell; ctx.shadowBlur = 10; }
      ctx.stroke();
      ctx.restore();
    });

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const avg = DIANA_ANALOGS.reduce((s, a) => s + a.drift * Math.pow(u, 0.85), 0) / DIANA_ANALOGS.length;
      const x = rx + u * rw;
      const y = yOf(avg);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = tk.buy;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.restore();
  }

  function drawFortuna(w, h, tk) {
    const padL = 46;
    const padR = 74;
    const padT = 26;
    const padB = 32;
    const pW = w - padL - padR;
    const pH = h - padT - padB;
    const minB = 0.005;
    const maxB = 0.10;
    const yOfBarrier = (v) => padT + pH * (1 - (v - minB) / (maxB - minB));
    const bOfY = (y) => minB + (1 - (y - padT) / pH) * (maxB - minB);

    if (mouse.down && mouse.y >= padT && mouse.y <= padT + pH) {
      fortunaBarrier = Math.max(0.01, Math.min(0.095, bOfY(mouse.y)));
      updateStripMetrics();
    }

    ctx.strokeStyle = tk.line;
    ctx.font = '10px "JetBrains Mono", monospace';
    for (let i = 0; i <= 4; i++) {
      const y = Math.round(padT + (pH * i) / 4) + 0.5;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = tk.accent;
      ctx.textAlign = 'right';
      ctx.fillText(`${100 - i * 25}%`, padL - 8, y + 3);
      ctx.fillStyle = tk.text3;
      ctx.textAlign = 'left';
      const bv = maxB - ((maxB - minB) * i) / 4;
      ctx.fillText(`+${(bv * 100).toFixed(0)}%`, w - padR + 10, y + 3);
    }

    ctx.fillStyle = tk.text3;
    ctx.textAlign = 'center';
    [0, 12, 24, 36, 48].forEach((hr) => {
      ctx.fillText(`${hr}h`, padL + (hr / 48) * pW, padT + pH + 18);
    });

    const probAt = (hr) => Math.min(0.98, (1 - Math.exp(-hr / (16 + fortunaBarrier * 420))) * Math.exp(-fortunaBarrier * 5.2));
    const N = 64;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(padL, padT + pH);
    for (let i = 0; i < N; i++) {
      const hr = (i / (N - 1)) * 48;
      ctx.lineTo(padL + (i / (N - 1)) * pW, padT + pH * (1 - probAt(hr)));
    }
    ctx.lineTo(padL + pW, padT + pH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + pH);
    grad.addColorStop(0, tk.isLight ? 'rgba(37, 99, 235, 0.18)' : 'rgba(110, 168, 254, 0.22)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const hr = (i / (N - 1)) * 48;
      const x = padL + (i / (N - 1)) * pW;
      const y = padT + pH * (1 - probAt(hr));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = tk.accent;
    ctx.lineWidth = 2;
    if (tk.glow) { ctx.shadowColor = tk.accent; ctx.shadowBlur = 12; }
    ctx.stroke();
    ctx.restore();

    [12, 48].forEach((hr) => {
      const p = probAt(hr);
      const x = padL + (hr / 48) * pW;
      const y = padT + pH * (1 - p);
      ctx.fillStyle = tk.buy;
      ctx.fillRect(x - 3, y - 3, 6, 6);
      ctx.fillStyle = tk.text;
      ctx.textAlign = hr === 48 ? 'right' : 'left';
      ctx.fillText(`${hr}h: ${Math.round(p * 100)}%`, hr === 48 ? x - 8 : x + 8, y - 8);
    });

    const by = yOfBarrier(fortunaBarrier);
    ctx.save();
    ctx.strokeStyle = tk.sell;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(padL, by); ctx.lineTo(w - padR, by); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = tk.sell;
    ctx.beginPath(); ctx.roundRect(w - padR + 4, by - 10, 66, 20, 3); ctx.fill();
    ctx.fillStyle = tk.isLight ? '#FFFFFF' : '#14110A';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`+${(fortunaBarrier * 100).toFixed(1)}%`, w - padR + 37, by + 3.5);
    ctx.fillStyle = tk.sell;
    ctx.textAlign = 'left';
    ctx.fillText('Drag target', padL + 8, by - 7);
    ctx.restore();
  }

  function drawSaturn(w, h, tk) {
    const padL = 12;
    const padR = 54;
    const padT = 24;
    const padB = 26;
    const pW = w - padL - padR;
    const pH = h - padT - padB;
    const N = 84;
    const xOf = (i) => padL + (i / (N - 1)) * pW;
    const yOf = (v) => padT + pH * (1 - (v + 0.05) / 0.18);

    ctx.strokeStyle = tk.line;
    for (let k = 0; k <= 3; k++) {
      const y = Math.round(padT + (pH * k) / 3) + 0.5;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    }

    ctx.fillStyle = tk.isLight ? 'rgba(90, 98, 112, 0.08)' : 'rgba(152, 161, 173, 0.08)';
    ctx.fillRect(padL, yOf(0.045), pW, yOf(-0.005) - yOf(0.045));

    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const shock = saturnShock ? 0.082 * Math.exp(-Math.pow((i - 58) / 10, 2)) : 0;
      const v = 0.02 + Math.sin(i * 0.25) * 0.015 + shock;
      if (i === 0) ctx.moveTo(xOf(i), yOf(v)); else ctx.lineTo(xOf(i), yOf(v));
    }
    ctx.strokeStyle = tk.buy;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const v = 0.02 + Math.sin(i * 0.25) * 0.005;
      if (i === 0) ctx.moveTo(xOf(i), yOf(v)); else ctx.lineTo(xOf(i), yOf(v));
    }
    ctx.strokeStyle = tk.text2;
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '500 11px "Inter", sans-serif';
    ctx.fillStyle = tk.buy;
    ctx.textAlign = 'left';
    ctx.fillText('Actual price', padL + 8, padT + 14);
    ctx.fillStyle = tk.text2;
    ctx.fillText('Simple baseline', padL + 104, padT + 14);
  }

  stageWrap.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
  });
  stageWrap.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
    mouse.down = true;
  });
  window.addEventListener('pointerup', () => { mouse.down = false; });
  stageWrap.addEventListener('pointerleave', () => { mouse.x = -1; mouse.y = -1; mouse.down = false; });

  // Gentle auto-highlight timers when idle
  const autoTimers = [];
  if (!reducedMotion()) {
    autoTimers.push(setInterval(() => {
      if (document.hidden) return;
      if (activeFam === 'diana' && dianaHover < 0) {
        dianaAutoIdx = (dianaAutoIdx + 1) % DIANA_ANALOGS.length;
      } else if (activeFam === 'faunus' && !faunusManual) {
        faunusFlags.wall = !faunusFlags.wall;
        renderStageHeader();
      }
    }, 3200));
  }

  let rafId = null;
  function loop(t) {
    if (!document.hidden) {
      const { w, h } = setupCanvas();
      if (w > 0 && h > 0) {
        const tk = tokens();
        ctx.clearRect(0, 0, w, h);
        if (activeFam === 'minerva') drawMinerva(w, h, t, tk);
        else if (activeFam === 'janus') drawJanusStage(w, h, tk);
        else if (activeFam === 'faunus') drawFaunus(w, h, t, tk);
        else if (activeFam === 'diana') drawDiana(w, h, tk);
        else if (activeFam === 'fortuna') drawFortuna(w, h, tk);
        else drawSaturn(w, h, tk);
      }
    }
    rafId = requestAnimationFrame(loop);
  }

  window.addEventListener('pagehide', () => {
    if (rafId) cancelAnimationFrame(rafId);
    autoTimers.forEach((id) => clearInterval(id));
  });

  buildJanus();
  renderRail();
  renderStageHeader();
  rafId = requestAnimationFrame(loop);
}
