// Factory-esque live AH decomposition schematic & 47-page collector matrix for web/ah/ (Choice D).
// Driven 100% by real Worker data from GET /ah/flips and GET /ah/status – zero browser market math.
import { itemHref } from './shell.js';
import { formatCompact, formatInt, formatPct, itemLabel, esc } from './format.js';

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

function truncate(str, max) {
  const s = String(str || '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function normalizeLegs(flip, tk) {
  const raw = Array.isArray(flip?.components) ? flip.components : [];
  const sorted = [...raw]
    .filter((c) => Number(c.totalCost) > 0)
    .sort((a, b) => Number(b.totalCost) - Number(a.totalCost));

  const legs = [];
  const maxVisible = 6;
  const head = sorted.length > maxVisible ? sorted.slice(0, maxVisible - 1) : sorted;
  const tail = sorted.length > maxVisible ? sorted.slice(maxVisible - 1) : [];

  const palette = [tk.text2, tk.buy, tk.accent, tk.buy, tk.accent, tk.sell];
  head.forEach((c, idx) => {
    legs.push({
      label: truncate(c.label || itemLabel(c.id || 'Component'), 26),
      cost: Number(c.totalCost) || 0,
      src: c.isBazaar ? 'BAZAAR' : String(c.source || 'AH/BASE').toUpperCase(),
      id: c.isBazaar ? c.id : null,
      color: c.isBazaar ? palette[idx % palette.length] : tk.text2,
    });
  });

  if (tail.length) {
    const restCost = tail.reduce((s, c) => s + (Number(c.totalCost) || 0), 0);
    legs.push({
      label: `+${tail.length} smaller parts`,
      cost: restCost,
      src: 'MIXED',
      id: null,
      color: tk.text3,
    });
  }

  if (!legs.length && flip && Number(flip.buyCost) > 0) {
    legs.push({
      label: truncate(flip.itemName || flip.itemTag || 'Base item', 26),
      cost: Number(flip.buyCost),
      src: 'AH BASE',
      id: null,
      color: tk.accent,
    });
  }

  return legs;
}

export function mountAhFactory() {
  const wrap = document.getElementById('ah-schematic-wrap');
  const canvas = document.getElementById('ah-schematic-canvas');
  const tabsEl = document.getElementById('ah-factory-tabs');
  const stripEl = document.getElementById('ah-factory-strip');
  const matrixEl = document.getElementById('ah-page-matrix');
  const matrixMetaEl = document.getElementById('ah-collector-meta');

  if (!wrap || !canvas) {
    return { setFlips() {}, selectFlip() {}, setStatus() {}, animateSweep() {} };
  }

  const ctx = canvas.getContext('2d');
  let flips = [];
  let activeIdx = 0;
  let hoverLeg = -1;
  let legBoxes = [];
  const mouse = { x: -1, y: -1 };
  let totalPages = 47;
  let pagesDone = 47;

  function renderMatrix(scanningIdx = -1) {
    if (!matrixEl) return;
    const count = Math.max(1, Math.min(96, totalPages || 47));
    if (matrixEl.children.length !== count) {
      matrixEl.innerHTML = Array.from({ length: count }, (_, i) => (
        `<div class="ah-pg-cell" data-pg="${i}">${String(i + 1).padStart(2, '0')}</div>`
      )).join('');
    }
    Array.from(matrixEl.children).forEach((cell, i) => {
      if (i === scanningIdx) cell.className = 'ah-pg-cell scanning';
      else if (i < pagesDone) cell.className = 'ah-pg-cell done';
      else cell.className = 'ah-pg-cell';
    });
  }

  function renderTabs() {
    if (!tabsEl) return;
    if (!flips.length) {
      tabsEl.innerHTML = '<span class="ah-factory-sub">No matching live flips</span>';
      return;
    }
    const shown = flips.slice(0, 4);
    tabsEl.innerHTML = shown.map((f, i) => `
      <button class="k-btn ${i === activeIdx ? 'is-buy' : ''}" data-flip-idx="${i}" type="button">
        ${esc(truncate(f.itemName || f.itemTag, 20))}
      </button>`).join('');
    tabsEl.querySelectorAll('[data-flip-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        activeIdx = Number(b.dataset.flipIdx) || 0;
        renderTabs();
        renderStrip();
      });
    });
  }

  function renderStrip() {
    if (!stripEl) return;
    const f = flips[activeIdx];
    if (!f) {
      stripEl.innerHTML = '<span>Waiting for live BIN flips from worker…</span><span>ZERO ML · PURE MATH</span>';
      return;
    }
    const net = Number(f.netProfit) || 0;
    const roi = Number(f.netRoi) || 0;
    const fees = Number(f.fees?.totalFees) || 0;
    const bzShare = Number(f.bzBackedShare) || 0;
    stripEl.innerHTML = `
      <div class="k-stat-row">
        <span>Buy / Craft <strong class="accent">${esc(formatCompact(f.buyCost))}</strong></span>
        <span>Target BIN <strong class="sell">${esc(formatCompact(f.targetSellPrice))}</strong></span>
        <span>AH Fees <strong>${esc(formatCompact(fees))}</strong></span>
        <span>Net <strong class="${net >= 0 ? 'buy' : 'sell'}">${net >= 0 ? '+' : ''}${esc(formatCompact(net))} (${esc(formatPct(roi, 1))})</strong></span>
      </div>
      <span class="dimmer">BZ-backed: ${esc(formatPct(bzShare, 0))} · click any Bazaar leg to inspect item</span>`;
  }

  function draw(t) {
    const tk = tokens();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w <= 0 || h <= 0) return;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const f = flips[activeIdx];
    if (!f) {
      ctx.fillStyle = tk.text3;
      ctx.font = '12px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('No live AH flip selected – adjust filters or wait for next sweep', w / 2, h / 2);
      legBoxes = [];
      return;
    }

    const legs = normalizeLegs(f, tk);
    const totalPartsCost = legs.reduce((s, l) => s + l.cost, 0) || Number(f.buyCost) || 1;
    const net = Number(f.netProfit) || 0;
    const roi = Number(f.netRoi) || 0;
    const fees = Number(f.fees?.totalFees) || 0;

    const leftX = 22;
    const leftW = Math.min(204, Math.max(150, Math.floor(w * 0.18)));
    const hubX = Math.floor(w * 0.275);
    const legX = Math.floor(w * 0.40);
    const legW = Math.min(254, Math.max(190, Math.floor(w * 0.23)));
    const outX = Math.floor(w * 0.72);
    const outW = Math.max(176, w - outX - 22);
    const midY = h / 2;

    const legH = legs.length >= 6 ? 40 : 44;
    const legGap = 10;
    const totalLegH = legs.length * legH + (legs.length - 1) * legGap;
    const legStartY = (h - totalLegH) / 2;

    hoverLeg = -1;
    legBoxes = [];
    legs.forEach((leg, i) => {
      const ly = legStartY + i * (legH + legGap);
      legBoxes.push({ x: legX, y: ly, w: legW, h: legH, id: leg.id });
      if (mouse.x >= legX && mouse.x <= legX + legW && mouse.y >= ly && mouse.y <= ly + legH) {
        hoverLeg = i;
      }
    });
    wrap.style.cursor = (hoverLeg >= 0 && legs[hoverLeg]?.id) ? 'pointer' : 'default';

    // 1. Left Card -> Hub Trace
    ctx.strokeStyle = tk.lineStrong;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(leftX + leftW, midY);
    ctx.lineTo(hubX - 46, midY);
    ctx.stroke();

    if (!reducedMotion()) {
      const uIn = (t * 0.0008) % 1;
      const pxIn = (leftX + leftW) + (hubX - 46 - (leftX + leftW)) * uIn;
      ctx.fillStyle = tk.accent;
      ctx.fillRect(pxIn - 2.5, midY - 2.5, 5, 5);
    }

    // 2. Hub -> Legs -> Verdict Orthogonal Circuit Traces
    const busX1 = hubX + 68;
    const busX2 = legX + legW + 28;

    legs.forEach((leg, i) => {
      const ly = legStartY + i * (legH + legGap) + legH / 2;
      const hl = hoverLeg === -1 || hoverLeg === i;
      const share = Math.max(0, Math.min(1, leg.cost / totalPartsCost));

      ctx.save();
      ctx.strokeStyle = hl ? leg.color : tk.line;
      ctx.globalAlpha = hoverLeg === i ? 0.95 : (hl ? 0.48 : 0.22);
      ctx.lineWidth = hoverLeg === i ? 2 : 1.25;
      ctx.beginPath();
      ctx.moveTo(hubX + 46, midY);
      ctx.lineTo(busX1, midY);
      ctx.lineTo(busX1, ly);
      ctx.lineTo(legX, ly);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(legX + legW, ly);
      ctx.lineTo(busX2, ly);
      ctx.lineTo(busX2, midY);
      ctx.lineTo(outX, midY);
      ctx.stroke();

      if (hl && !reducedMotion()) {
        const u = ((t * 0.00055) + i * 0.16) % 1;
        const sx = legX + legW;
        const ex = outX;
        const px = u < 0.35 ? sx + (busX2 - sx) * (u / 0.35)
          : (u < 0.7 ? busX2 : busX2 + (ex - busX2) * ((u - 0.7) / 0.3));
        const py = u < 0.35 ? ly
          : (u < 0.7 ? ly + (midY - ly) * ((u - 0.35) / 0.35) : midY);
        ctx.globalAlpha = 1;
        ctx.fillStyle = leg.color;
        ctx.fillRect(px - 2, py - 2, 4, 4);
      }
      ctx.restore();

      // Modifier Leg Box
      ctx.fillStyle = hoverLeg === i ? tk.surface2 : tk.surface;
      ctx.strokeStyle = hoverLeg === i ? leg.color : tk.line;
      ctx.lineWidth = hoverLeg === i ? 1.4 : 1;
      ctx.beginPath();
      ctx.roundRect(legX, ly - legH / 2, legW, legH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = leg.color;
      ctx.fillRect(legX, ly - legH / 2, 2.5, legH);

      ctx.fillStyle = tk.isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
      ctx.fillRect(legX + 10, ly + 10, legW - 20, 3);
      ctx.fillStyle = leg.color;
      ctx.fillRect(legX + 10, ly + 10, (legW - 20) * share, 3);

      ctx.fillStyle = tk.text;
      ctx.font = '500 10.5px "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(truncate(leg.label, 22), legX + 10, ly - 3);

      ctx.fillStyle = tk.text3;
      ctx.font = '9.5px "JetBrains Mono", monospace';
      ctx.fillText(`${leg.src} · ${Math.round(share * 100)}%`, legX + 10, ly + 7);

      ctx.fillStyle = leg.color;
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(formatCompact(leg.cost), legX + legW - 9, ly - 2);
    });

    // 3. Left Live Auction Card
    ctx.fillStyle = tk.surface;
    ctx.strokeStyle = tk.lineStrong;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(leftX, midY - 56, leftW, 112, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = tk.accent;
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    const strat = f.kind === 'craft_to_ah' ? 'CRAFT TO AH' : 'UPGRADE ARB';
    ctx.fillText(strat, leftX + 12, midY - 34);

    ctx.fillStyle = tk.text;
    ctx.font = '600 13px "Inter", sans-serif';
    ctx.fillText(truncate(f.itemName || f.itemTag, 20), leftX + 12, midY - 12);

    ctx.fillStyle = tk.sell;
    ctx.font = '600 20px "JetBrains Mono", monospace';
    ctx.fillText(formatCompact(f.targetSellPrice), leftX + 12, midY + 18);

    ctx.fillStyle = tk.text3;
    ctx.font = '9.5px "JetBrains Mono", monospace';
    ctx.fillText(`${formatInt(f.listingsCount || 1)} LIVE BIN LISTINGS`, leftX + 12, midY + 38);

    // 4. Central NBT / Recipe Decomposer Hub
    ctx.fillStyle = tk.surface2;
    ctx.strokeStyle = tk.accent;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(hubX - 46, midY - 26, 92, 52, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = tk.accent;
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('DECOMPOSE', hubX, midY - 4);
    ctx.fillStyle = tk.text2;
    ctx.font = '9.5px "JetBrains Mono", monospace';
    ctx.fillText(`${legs.length} legs`, hubX, midY + 11);

    // 5. Right Arbitrage Verdict Box
    ctx.fillStyle = tk.surface;
    ctx.strokeStyle = net >= 0 ? tk.buy : tk.loss;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(outX, midY - 80, outW, 160, 5);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = tk.text2;
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.fillText('ARBITRAGE VERDICT', outX + 13, midY - 56);

    const rows = [
      ['Target BIN', formatCompact(f.targetSellPrice), tk.sell],
      ['Buy / Craft', `-${formatCompact(f.buyCost)}`, tk.accent],
      ['AH Fees', `-${formatCompact(fees)}`, tk.loss],
    ];
    rows.forEach(([k, v, col], idx) => {
      const ry = midY - 30 + idx * 23;
      ctx.fillStyle = tk.text2;
      ctx.font = '10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(k, outX + 13, ry);
      ctx.fillStyle = col;
      ctx.textAlign = 'right';
      ctx.fillText(v, outX + outW - 13, ry);
    });

    ctx.strokeStyle = tk.line;
    ctx.beginPath();
    ctx.moveTo(outX + 13, midY + 32);
    ctx.lineTo(outX + outW - 13, midY + 32);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = tk.text3;
    ctx.font = '9.5px "JetBrains Mono", monospace';
    ctx.fillText('NET PROFIT', outX + 13, midY + 55);

    ctx.textAlign = 'right';
    ctx.fillStyle = net >= 0 ? tk.buy : tk.loss;
    ctx.font = '600 17px "JetBrains Mono", monospace';
    ctx.fillText(`${net >= 0 ? '+' : ''}${formatCompact(net)}`, outX + outW - 13, midY + 55);

    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillText(`ROI ${formatPct(roi, 1)} · SANITY PASS`, outX + outW - 13, midY + 70);
  }

  wrap.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
  });
  wrap.addEventListener('mouseleave', () => { mouse.x = -1; mouse.y = -1; });
  wrap.addEventListener('click', () => {
    if (hoverLeg >= 0 && legBoxes[hoverLeg]?.id) {
      window.location.href = itemHref(legBoxes[hoverLeg].id);
    }
  });

  let rafId = null;
  function loop(t) {
    if (!document.hidden) draw(t);
    rafId = requestAnimationFrame(loop);
  }
  window.addEventListener('pagehide', () => { if (rafId) cancelAnimationFrame(rafId); });

  renderMatrix();
  rafId = requestAnimationFrame(loop);

  return {
    setFlips(list) {
      flips = Array.isArray(list) ? list : [];
      activeIdx = 0;
      renderTabs();
      renderStrip();
    },
    selectFlip(index) {
      if (index >= 0 && index < flips.length) {
        activeIdx = index;
        renderTabs();
        renderStrip();
        wrap.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
      }
    },
    setStatus(statusBody) {
      if (!statusBody) return;
      totalPages = statusBody.latestLive?.totalPages || 47;
      pagesDone = statusBody.latestLive?.pagesFetched || totalPages;
      renderMatrix();
      if (matrixMetaEl) {
        const liveCnt = statusBody.latestLive?.auctionsCount || 0;
        const archCnt = statusBody.totals?.uniqueRawArchived || 0;
        matrixMetaEl.textContent = `${formatInt(pagesDone)}/${formatInt(totalPages)} pages · ${formatInt(liveCnt)} live BINs · ${formatInt(archCnt)} archived`;
      }
    },
    animateSweep() {
      if (reducedMotion()) { renderMatrix(); return; }
      let idx = 0;
      const count = Math.max(1, Math.min(96, totalPages || 47));
      pagesDone = 0;
      const iv = setInterval(() => {
        pagesDone = idx;
        renderMatrix(idx < count ? idx : -1);
        idx++;
        if (idx > count) {
          clearInterval(iv);
          pagesDone = count;
          renderMatrix(-1);
        }
      }, 18);
    },
  };
}
