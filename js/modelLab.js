// Interactive 6-family model architecture visualiser for web/models/ (Choice B).
// Visualises how each real Lucrum model family works (Minerva, Janus, Faunus, Diana, Fortuna, Saturn)
// using live CSS tokens from main.css (dark default + light theme) and prefers-reduced-motion.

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
    short: '34-horizon quantile net',
    badge: 'NEURAL · 34 HORIZONS · NON-CROSSING QUANTILES',
    hint: 'Hover right side to inspect exact q10..q90 spread',
    metrics: [
      { k: 'Architecture', v: 'Multi-horizon MLP', cls: 'accent' },
      { k: 'Non-Crossing', v: 'Enforced', cls: 'buy' },
      { k: 'Outputs', v: '34 horizons', cls: 'buy' },
    ],
  },
  {
    id: 'janus', name: 'Janus', type: 'Simulator', colorVar: '--buy',
    short: '128-path Monte Carlo',
    badge: 'PATH SIMULATOR · 5M + 2H TWO-CLOCK MONTE CARLO',
    hint: 'Re-roll or switch volatility regime to inspect tail risk',
    metrics: [
      { k: 'Rollout', v: '128 joint paths', cls: 'buy' },
      { k: 'Clocks', v: '5m + 2h', cls: 'accent' },
      { k: 'Output', v: 'Terminal dist.', cls: 'buy' },
    ],
  },
  {
    id: 'faunus', name: 'Faunus', type: 'Trees', colorVar: '--buy',
    short: '511-leaf election GBDT',
    badge: 'GRADIENT TREES · 511 LEAVES · ELECTION LEAD SAFETY',
    hint: 'Toggle flags above to re-route live path',
    metrics: [
      { k: 'Base Rate', v: '+0.40%', cls: '' },
      { k: 'Leaf Output', v: '+3.10%', cls: 'buy' },
      { k: 'Branch', v: 'Expansion', cls: 'accent' },
    ],
  },
  {
    id: 'diana', name: 'Diana', type: 'Vector', colorVar: '--sell',
    short: 'FAISS analog retrieval',
    badge: 'VECTOR SEARCH · ZERO WEIGHTS · K=8 NEAREST ANALOGS',
    hint: 'Hover any star in the left embedding space to isolate its trajectory',
    metrics: [
      { k: 'Neighbors', v: 'K = 8', cls: 'sell' },
      { k: 'Weights', v: '0 (empirical)', cls: 'buy' },
      { k: 'Index', v: 'FAISS cosine', cls: 'accent' },
    ],
  },
  {
    id: 'fortuna', name: 'Fortuna', type: 'Odds', colorVar: '--accent',
    short: 'Barrier touch classifier',
    badge: 'TOUCH PROBABILITY · P(HIT TARGET WITHIN 12H / 48H)',
    hint: 'Drag the amber target barrier up or down directly on the chart',
    metrics: [
      { k: 'Barrier', v: '+3.2%', cls: 'sell' },
      { k: 'P(Touch 12h)', v: '28%', cls: 'accent' },
      { k: 'P(Touch 48h)', v: '68%', cls: 'buy' },
    ],
  },
  {
    id: 'saturn', name: 'Saturn', type: 'Rules', colorVar: '--text-2',
    short: 'Own-history baseline',
    badge: 'RULE BASELINE · ZERO LEARNED WEIGHTS · MEAN REVERSION',
    hint: 'Toggle Mayor Shock to compare pure mean-reversion vs learned models',
    metrics: [
      { k: 'Weights', v: '0', cls: '' },
      { k: 'Regime', v: 'Mean reversion', cls: '' },
      { k: 'Shock Gap', v: 'Visible on right', cls: 'sell' },
    ],
  },
];

const DIANA_ANALOGS = [
  { x: 0.52, y: 0.44, date: '2026-11-18', dist: 0.06, drift: 0.036, wave: 0.7 },
  { x: 0.44, y: 0.55, date: '2026-10-29', dist: 0.08, drift: 0.024, wave: 1.4 },
  { x: 0.59, y: 0.53, date: '2026-09-14', dist: 0.09, drift: 0.044, wave: 2.1 },
  { x: 0.47, y: 0.38, date: '2026-08-03', dist: 0.11, drift: 0.015, wave: 2.9 },
  { x: 0.62, y: 0.41, date: '2026-07-22', dist: 0.12, drift: 0.029, wave: 3.4 },
  { x: 0.39, y: 0.46, date: '2026-06-11', dist: 0.13, drift: -0.008, wave: 4.1 },
  { x: 0.55, y: 0.62, date: '2026-05-05', dist: 0.15, drift: 0.019, wave: 4.8 },
  { x: 0.41, y: 0.61, date: '2026-04-17', dist: 0.16, drift: 0.009, wave: 5.5 },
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
  let dianaHover = -1;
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
        { k: 'Base Rate', v: '+0.40%', cls: '' },
        { k: 'Leaf Prediction', v: `${out >= 0 ? '+' : ''}${out.toFixed(2)}%`, cls: out >= 0 ? 'buy' : 'sell' },
        { k: 'Branch', v: faunusFlags.wall ? 'Capped' : 'Expansion', cls: 'accent' },
      ];
    } else if (activeFam === 'fortuna') {
      const probAt = (hr) => Math.min(0.98, (1 - Math.exp(-hr / (16 + fortunaBarrier * 420))) * Math.exp(-fortunaBarrier * 5.2));
      metrics = [
        { k: 'Barrier', v: `+${(fortunaBarrier * 100).toFixed(1)}%`, cls: 'sell' },
        { k: 'P(Touch 12h)', v: `${Math.round(probAt(12) * 100)}%`, cls: 'accent' },
        { k: 'P(Touch 48h)', v: `${Math.round(probAt(48) * 100)}%`, cls: 'buy' },
      ];
    }
    stripMetrics.innerHTML = metrics.map((m) => `<span>${m.k} <strong class="${m.cls}">${m.v}</strong></span>`).join('');
  }

  function renderStageHeader() {
    const f = FAMILIES.find((x) => x.id === activeFam);
    stageTitle.textContent = f.name;
    stageBadge.textContent = f.badge;
    stageBadge.style.color = `var(${f.colorVar})`;
    stripHint.textContent = f.hint;

    if (activeFam === 'minerva') {
      stageControls.innerHTML = `
        <button class="k-btn ${minervaTemp === 0.7 ? 'is-accent' : ''}" data-temp="0.7" type="button">Tight</button>
        <button class="k-btn ${minervaTemp === 1.0 ? 'is-accent' : ''}" data-temp="1.0" type="button">Standard</button>
        <button class="k-btn ${minervaTemp === 1.5 ? 'is-accent' : ''}" data-temp="1.5" type="button">High Vol</button>`;
      stageControls.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        minervaTemp = Number(b.dataset.temp);
        renderStageHeader();
      }));
    } else if (activeFam === 'janus') {
      stageControls.innerHTML = `
        <button class="k-btn ${janusVol === 0.7 ? 'is-buy' : ''}" data-vol="0.7" type="button">Calm</button>
        <button class="k-btn ${janusVol === 1.0 ? 'is-buy' : ''}" data-vol="1.0" type="button">Normal</button>
        <button class="k-btn ${janusVol === 1.65 ? 'is-buy' : ''}" data-vol="1.65" type="button">Mayor Shock</button>
        <button class="k-btn" id="obs-reroll-janus" type="button">Re-roll 128</button>`;
      stageControls.querySelectorAll('[data-vol]').forEach((b) => b.addEventListener('click', () => {
        janusVol = Number(b.dataset.vol);
        buildJanus();
        renderStageHeader();
      }));
      const rBtn = document.getElementById('obs-reroll-janus');
      if (rBtn) rBtn.addEventListener('click', () => { janusSeed += 997; buildJanus(); });
    } else if (activeFam === 'faunus') {
      stageControls.innerHTML = `
        <button class="k-btn ${faunusFlags.derpy ? 'is-buy' : ''}" data-flag="derpy" type="button">Derpy Lead &lt;=18h</button>
        <button class="k-btn ${faunusFlags.imb ? 'is-buy' : ''}" data-flag="imb" type="button">Imb L5 &gt; +0.20</button>
        <button class="k-btn ${faunusFlags.wall ? 'is-accent' : ''}" data-flag="wall" type="button">Ask Wall &gt;=65%</button>`;
      stageControls.querySelectorAll('[data-flag]').forEach((b) => b.addEventListener('click', () => {
        faunusFlags[b.dataset.flag] = !faunusFlags[b.dataset.flag];
        renderStageHeader();
      }));
    } else if (activeFam === 'diana') {
      stageControls.innerHTML = `<button class="k-btn is-sell" id="obs-diana-clear" type="button">${dianaHover >= 0 ? `Match: ${DIANA_ANALOGS[dianaHover].date}` : 'All 8 Analogs'}</button>`;
      const cBtn = document.getElementById('obs-diana-clear');
      if (cBtn) cBtn.addEventListener('click', () => { dianaHover = -1; renderStageHeader(); });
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
      stageControls.innerHTML = `<button class="k-btn ${saturnShock ? 'is-accent' : ''}" id="obs-saturn-shock" type="button">${saturnShock ? 'Mayor Shock: ON' : 'Calm Regime'}</button>`;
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
    const w = stageWrap.clientWidth - 32;
    const h = stageWrap.clientHeight - 20;
    if (w <= 0 || h <= 0) return { w: 0, h: 0 };
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function drawMinerva(w, h, t, tk) {
    const splitX = Math.floor(w * 0.35);
    ctx.strokeStyle = tk.line;
    ctx.beginPath(); ctx.moveTo(splitX + 0.5, 8); ctx.lineTo(splitX + 0.5, h - 8); ctx.stroke();

    const layers = [
      { x: 64, labels: ['Price', 'Spread', 'Imb L5', 'Mayor', 'Vol', 'Recov'] },
      { x: (64 + (splitX - 52)) / 2, labels: ['', '', '', '', ''] },
      { x: splitX - 52, labels: ['q10', 'q25', 'q50', 'q75', 'q90'] },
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
            ? (tk.isLight ? 'rgba(37, 99, 235, 0.26)' : 'rgba(110, 168, 254, 0.24)')
            : (tk.isLight ? 'rgba(90, 98, 112, 0.18)' : 'rgba(50, 56, 68, 0.35)');
          ctx.lineWidth = active ? 1.1 : 0.8;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

          if (!reducedMotion() && active && ((i * 3 + j) % 3 === 0)) {
            const u = ((t * 0.0007) + l * 0.45 + (i + j) * 0.13) % 1;
            ctx.fillStyle = tk.accent;
            ctx.fillRect(a.x + (b.x - a.x) * u - 1.5, a.y + (b.y - a.y) * u - 1.5, 3, 3);
          }
        });
      });
    }

    ctx.font = '10px "JetBrains Mono", monospace';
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

    const x0 = splitX + 24;
    const x1 = w - 54;
    const y0 = 24;
    const y1 = h - 28;
    const pW = x1 - x0;
    const pH = y1 - y0;
    const H = 34;
    const xOf = (i) => x0 + (i / (H - 1)) * pW;
    const yOf = (v) => y0 + pH * (1 - (v + 0.055) / 0.145);

    ctx.strokeStyle = tk.line;
    ctx.lineWidth = 1;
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
      ctx.fillText(`H${idx + 1} · q10 ${(q10[idx] * 100).toFixed(1)}% · q50 ${(q50[idx] * 100).toFixed(1)}% · q90 +${(q90[idx] * 100).toFixed(1)}%`, x0 + 6, y0 + 12);
    }
  }

  function drawJanusStage(w, h, tk) {
    if (janusAnim < 1) janusAnim = Math.min(1, janusAnim + 0.038);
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
    const splitX = Math.floor(w * 0.55);
    ctx.strokeStyle = tk.line;
    ctx.beginPath(); ctx.moveTo(splitX + 0.5, 8); ctx.lineTo(splitX + 0.5, h - 8); ctx.stroke();

    const nodes = [
      { id: 'r',   x: splitX * 0.50, y: 36,  lbl: 'Mayor Lead <= 18h', active: true },
      { id: 'l1',  x: splitX * 0.32, y: 122, lbl: 'Imb L5 > +0.20', active: faunusFlags.derpy },
      { id: 'r1',  x: splitX * 0.82, y: 122, lbl: 'Mean Reversion', active: !faunusFlags.derpy },
      { id: 'l2',  x: splitX * 0.22, y: 210, lbl: 'Ask Wall >= 65%', active: faunusFlags.derpy && faunusFlags.imb },
      { id: 'm2',  x: splitX * 0.58, y: 210, lbl: 'Thin Depth', active: faunusFlags.derpy && !faunusFlags.imb },
      { id: 'r2',  x: splitX * 0.84, y: 210, lbl: 'Quiet Regime', active: !faunusFlags.derpy },
      { id: 'lf1', x: splitX * 0.12, y: 300, lbl: 'CAP +1.75%', leaf: true, active: faunusFlags.derpy && faunusFlags.imb && faunusFlags.wall },
      { id: 'lf2', x: splitX * 0.36, y: 300, lbl: 'UP +3.10%', leaf: true, active: faunusFlags.derpy && faunusFlags.imb && !faunusFlags.wall },
      { id: 'lf3', x: splitX * 0.61, y: 300, lbl: 'DRIFT +1.65%', leaf: true, active: faunusFlags.derpy && !faunusFlags.imb },
      { id: 'lf4', x: splitX * 0.86, y: 300, lbl: 'FLAT +0.15%', leaf: true, active: !faunusFlags.derpy },
    ];
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
    const edges = [
      ['r', 'l1', 'YES'], ['r', 'r1', 'NO'],
      ['l1', 'l2', 'YES'], ['l1', 'm2', 'NO'], ['r1', 'r2', 'ALL'],
      ['l2', 'lf1', 'YES'], ['l2', 'lf2', 'NO'], ['m2', 'lf3', ''], ['r2', 'lf4', ''],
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
        const u = ((t * 0.0009) + idx * 0.17) % 1;
        ctx.fillStyle = tk.text;
        ctx.fillRect(a.x + (b.x - a.x) * u - 2, a.y + 13 + (b.y - a.y - 26) * u - 2, 4, 4);
      }
      ctx.restore();
      if (tag) {
        ctx.fillStyle = on ? tk.buy : tk.text3;
        ctx.font = '9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(tag, (a.x + b.x) / 2, (a.y + b.y) / 2 - 3);
      }
    });

    nodes.forEach((n) => {
      const bw = n.leaf ? 92 : 118;
      const bh = 26;
      ctx.fillStyle = n.active ? (n.leaf ? (tk.isLight ? 'rgba(15, 157, 118, 0.14)' : 'rgba(46, 230, 168, 0.16)') : tk.surface2) : tk.surface;
      ctx.strokeStyle = n.active ? tk.buy : tk.line;
      ctx.lineWidth = n.active ? 1.4 : 1;
      ctx.beginPath();
      ctx.roundRect(n.x - bw / 2, n.y - bh / 2, bw, bh, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = n.active ? tk.text : tk.text3;
      ctx.font = '500 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(n.lbl, n.x, n.y + 3.5);
    });

    const wx = splitX + 24;
    const numColX = w - 12;
    const barMaxX = w - 74;
    const barAreaW = barMaxX - wx;
    const steps = [
      { lbl: 'Base Rate', val: 0.40 },
      { lbl: 'Election Lead', val: faunusFlags.derpy ? 1.65 : -0.15 },
      { lbl: 'Book Imb L5', val: faunusFlags.imb ? 0.80 : -0.35 },
      { lbl: 'Ask Wall Guard', val: faunusFlags.wall ? -1.10 : 0.25 },
    ];
    const total = steps.reduce((s, x) => s + x.val, 0);
    steps.push({ lbl: 'Final Forecast', val: total, isTotal: true });

    ctx.fillStyle = tk.text2;
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('FEATURE ATTRIBUTION WATERFALL', wx, 22);

    const zeroX = wx + barAreaW * 0.28;
    const scale = (barAreaW * 0.66) / 3.4;
    ctx.strokeStyle = tk.lineStrong;
    ctx.beginPath(); ctx.moveTo(zeroX, 38); ctx.lineTo(zeroX, h - 22); ctx.stroke();

    let running = 0;
    steps.forEach((st, i) => {
      const y = 60 + i * 56;
      const xStart = st.isTotal ? zeroX : zeroX + running * scale;
      const xEnd = st.isTotal ? zeroX + st.val * scale : zeroX + (running + st.val) * scale;
      if (!st.isTotal) running += st.val;

      const col = st.isTotal ? tk.accent : (st.val >= 0 ? tk.buy : tk.loss);
      ctx.fillStyle = tk.text2;
      ctx.font = '10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(st.lbl, wx, y - 7);

      const bx1 = Math.max(wx, Math.min(barMaxX, Math.min(xStart, xEnd)));
      const bx2 = Math.max(wx, Math.min(barMaxX, Math.max(xStart, xEnd)));
      ctx.fillStyle = col;
      ctx.globalAlpha = st.isTotal ? 0.88 : 0.72;
      ctx.fillRect(bx1, y, Math.max(3, bx2 - bx1), 20);
      ctx.globalAlpha = 1;

      ctx.fillStyle = col;
      ctx.textAlign = 'right';
      ctx.fillText(`${st.val >= 0 ? '+' : ''}${st.val.toFixed(2)}%`, numColX, y + 14);
    });
  }

  function drawDiana(w, h, tk) {
    const splitX = Math.floor(w * 0.44);
    ctx.strokeStyle = tk.line;
    ctx.beginPath(); ctx.moveTo(splitX + 0.5, 8); ctx.lineTo(splitX + 0.5, h - 8); ctx.stroke();

    const qx = splitX * 0.50;
    const qy = h * 0.49;
    ctx.fillStyle = tk.text3;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('FAISS LATENT EMBEDDING (K=8)', 8, 18);

    ctx.strokeStyle = tk.line;
    [48, 96, 144].forEach((rad) => {
      ctx.beginPath(); ctx.arc(qx, qy, rad, 0, Math.PI * 2); ctx.stroke();
    });

    ctx.fillStyle = tk.lineStrong;
    DIANA_BG.forEach((p) => ctx.fillRect(p.x * (splitX - 24) + 12, p.y * (h - 48) + 28, 3, 3));

    let newHover = -1;
    DIANA_ANALOGS.forEach((a, i) => {
      const ax = a.x * (splitX - 24) + 12;
      const ay = a.y * (h - 48) + 28;
      if (mouse.x >= 0 && Math.hypot(mouse.x - ax, mouse.y - ay) < 16) newHover = i;
    });
    if (newHover !== dianaHover) {
      dianaHover = newHover;
      const btn = document.getElementById('obs-diana-clear');
      if (btn) btn.textContent = dianaHover >= 0 ? `Match: ${DIANA_ANALOGS[dianaHover].date}` : 'All 8 Analogs';
    }

    DIANA_ANALOGS.forEach((a, i) => {
      const ax = a.x * (splitX - 24) + 12;
      const ay = a.y * (h - 48) + 28;
      const hl = dianaHover === -1 || dianaHover === i;
      ctx.strokeStyle = tk.sell;
      ctx.globalAlpha = hl ? 0.52 : 0.1;
      ctx.lineWidth = dianaHover === i ? 1.8 : 1;
      ctx.beginPath(); ctx.moveTo(qx, qy); ctx.lineTo(ax, ay); ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.fillStyle = hl ? tk.sell : tk.lineStrong;
      ctx.fillRect(ax - 3.5, ay - 3.5, 7, 7);
      if (dianaHover === i) {
        ctx.fillStyle = tk.text;
        ctx.fillText(`${a.date} (d=${a.dist})`, ax + 9, ay + 3);
      }
    });

    ctx.save();
    ctx.fillStyle = tk.accent;
    if (tk.glow) { ctx.shadowColor = tk.accent; ctx.shadowBlur = 12; }
    ctx.fillRect(qx - 4.5, qy - 4.5, 9, 9);
    ctx.restore();

    const rx = splitX + 24;
    const rw = w - rx - 36;
    const ry0 = 26;
    const ry1 = h - 26;
    const yOf = (v) => ry0 + (ry1 - ry0) * (1 - (v + 0.03) / 0.095);
    ctx.strokeStyle = tk.line;
    ctx.beginPath(); ctx.moveTo(rx, yOf(0)); ctx.lineTo(rx + rw, yOf(0)); ctx.stroke();
    ctx.fillStyle = tk.text3;
    ctx.fillText('MATCHED FORWARD TRAJECTORIES (+48H)', rx, 18);

    const steps = 40;
    DIANA_ANALOGS.forEach((a, idx) => {
      const hl = dianaHover === -1 || dianaHover === idx;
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
      ctx.globalAlpha = dianaHover === idx ? 1 : (hl ? 0.45 : 0.08);
      ctx.lineWidth = dianaHover === idx ? 2.2 : 1.25;
      if (dianaHover === idx && tk.glow) { ctx.shadowColor = tk.sell; ctx.shadowBlur = 10; }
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
    ctx.fillText('DRAG TARGET BARRIER', padL + 8, by - 7);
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

    ctx.font = '10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = tk.buy;
    ctx.textAlign = 'left';
    ctx.fillText('ACTUAL PRICE', padL + 8, padT + 14);
    ctx.fillStyle = tk.text2;
    ctx.fillText('SATURN 1 RULE BASELINE (ZERO WEIGHTS)', padL + 112, padT + 14);
  }

  stageWrap.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
  });
  stageWrap.addEventListener('mousedown', () => { mouse.down = true; });
  window.addEventListener('mouseup', () => { mouse.down = false; });
  stageWrap.addEventListener('mouseleave', () => { mouse.x = -1; mouse.y = -1; });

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

  window.addEventListener('pagehide', () => { if (rafId) cancelAnimationFrame(rafId); });

  buildJanus();
  renderRail();
  renderStageHeader();
  rafId = requestAnimationFrame(loop);
}
