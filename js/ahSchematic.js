// Sleek, plain-English factory breakdown & live AH scan strip for web/ah/.
// Driven 100% by real Worker data from GET /ah/flips and GET /ah/status.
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
      label: truncate(c.label || itemLabel(c.id || 'Part'), 26),
      cost: Number(c.totalCost) || 0,
      src: c.isBazaar ? 'Bazaar' : 'Auction',
      id: c.isBazaar ? c.id : null,
      color: c.isBazaar ? palette[idx % palette.length] : tk.text2,
    });
  });

  if (tail.length) {
    const restCost = tail.reduce((s, c) => s + (Number(c.totalCost) || 0), 0);
    legs.push({
      label: `+${tail.length} smaller parts`,
      cost: restCost,
      src: 'Mixed',
      id: null,
      color: tk.text3,
    });
  }

  if (!legs.length && flip && Number(flip.buyCost) > 0) {
    legs.push({
      label: truncate(flip.itemName || flip.itemTag || 'Base item', 26),
      cost: Number(flip.buyCost),
      src: 'Auction',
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
  let autoLeg = -1;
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
      tabsEl.innerHTML = '<span class="ah-factory-sub">No matching flips</span>';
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
      stripEl.innerHTML = '<span>Waiting for live auctions…</span><span>Auto-refreshes every minute</span>';
      return;
    }
    const net = Number(f.netProfit) || 0;
    const roi = Number(f.netRoi) || 0;
    const fees = Number(f.fees?.totalFees) || 0;
    stripEl.innerHTML = `
      <div class="k-stat-row">
        <span>Cost <strong class="accent">${esc(formatCompact(f.buyCost))}</strong></span>
        <span>Sell <strong class="sell">${esc(formatCompact(f.targetSellPrice))}</strong></span>
        <span>Fees <strong>${esc(formatCompact(fees))}</strong></span>
        <span>Profit <strong class="${net >= 0 ? 'buy' : 'sell'}">${net >= 0 ? '+' : ''}${esc(formatCompact(net))} (${esc(formatPct(roi, 1))})</strong></span>
      </div>
      <span class="dimmer">Click any Bazaar part to open its item page</span>`;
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
      ctx.font = '12.5px "Inter", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No matching flips right now – try clearing a filter below', w / 2, h / 2);
      legBoxes = [];
      return;
    }

    const legs = normalizeLegs(f, tk);
    const totalPartsCost = legs.reduce((s, l) => s + l.cost, 0) || Number(f.buyCost) || 1;
    const net = Number(f.netProfit) || 0;
    const roi = Number(f.netRoi) || 0;
    const fees = Number(f.fees?.totalFees) || 0;

    // Compact vertical layout for phones and narrow tablets so zero labels ever collide
    if (w < 780) {
      const pad = 12;
      const cardW = w - pad * 2;
      const headH = 56;
      const sumH = 74;
      const availH = Math.max(80, h - headH - sumH - pad * 4);
      const maxRows = Math.min(legs.length, Math.max(2, Math.floor(availH / 40)));
      const visLegs = legs.slice(0, maxRows);
      const rowGap = 6;
      const rowH = Math.min(40, Math.floor((availH - rowGap * Math.max(0, visLegs.length - 1)) / Math.max(1, visLegs.length)));

      // Top item header card
      ctx.fillStyle = tk.surface;
      ctx.strokeStyle = tk.lineStrong;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(pad, pad, cardW, headH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = tk.accent;
      ctx.font = '500 10px "Inter", sans-serif';
      ctx.fillText(f.kind === 'craft_to_ah' ? 'Craft flip' : 'Upgrade flip', pad + 11, pad + 18);

      ctx.fillStyle = tk.text;
      ctx.font = '600 13px "Inter", sans-serif';
      ctx.fillText(truncate(f.itemName || f.itemTag, 24), pad + 11, pad + 39);

      ctx.textAlign = 'right';
      ctx.fillStyle = tk.sell;
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillText(formatCompact(f.targetSellPrice), pad + cardW - 11, pad + 29);

      ctx.fillStyle = tk.text3;
      ctx.font = '9.5px "Inter", sans-serif';
      ctx.fillText(`${formatInt(f.listingsCount || 1)} live`, pad + cardW - 11, pad + 44);

      // Middle tappable part rows
      const listY = pad + headH + pad;
      hoverLeg = -1;
      legBoxes = [];
      visLegs.forEach((leg, i) => {
        const ry = listY + i * (rowH + rowGap);
        legBoxes.push({ x: pad, y: ry, w: cardW, h: rowH, id: leg.id });
        if (mouse.x >= pad && mouse.x <= pad + cardW && mouse.y >= ry && mouse.y <= ry + rowH) {
          hoverLeg = i;
        }
      });
      wrap.style.cursor = (hoverLeg >= 0 && visLegs[hoverLeg]?.id) ? 'pointer' : 'default';
      const activeLeg = hoverLeg >= 0 ? hoverLeg : (autoLeg >= 0 && autoLeg < visLegs.length ? autoLeg : -1);

      visLegs.forEach((leg, i) => {
        const ry = listY + i * (rowH + rowGap);
        const isFocus = activeLeg === i;
        const share = Math.max(0, Math.min(1, leg.cost / totalPartsCost));

        ctx.fillStyle = isFocus ? tk.surface2 : tk.surface;
        ctx.strokeStyle = isFocus ? leg.color : tk.line;
        ctx.lineWidth = isFocus ? 1.3 : 1;
        ctx.beginPath();
        ctx.roundRect(pad, ry, cardW, rowH, 4);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = leg.color;
        ctx.fillRect(pad, ry, 2.5, rowH);

        ctx.fillStyle = tk.isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
        ctx.fillRect(pad + 10, ry + rowH - 7, cardW - 20, 3);
        ctx.fillStyle = leg.color;
        ctx.fillRect(pad + 10, ry + rowH - 7, (cardW - 20) * share, 3);

        ctx.textAlign = 'left';
        ctx.fillStyle = tk.text;
        ctx.font = '500 11px "Inter", sans-serif';
        ctx.fillText(truncate(leg.label, 24), pad + 10, ry + 15);

        ctx.fillStyle = tk.text3;
        ctx.font = '9.5px "JetBrains Mono", monospace';
        ctx.fillText(`${leg.src} · ${Math.round(share * 100)}%`, pad + 10, ry + 27);

        ctx.textAlign = 'right';
        ctx.fillStyle = leg.color;
        ctx.font = '600 11.5px "JetBrains Mono", monospace';
        ctx.fillText(formatCompact(leg.cost), pad + cardW - 10, ry + 18);
      });

      // Bottom profit summary card
      const sumY = h - sumH - pad;
      ctx.fillStyle = tk.surface;
      ctx.strokeStyle = net >= 0 ? tk.buy : tk.loss;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.roundRect(pad, sumY, cardW, sumH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = tk.text2;
      ctx.font = '10.5px "Inter", sans-serif';
      ctx.fillText(`Buy & parts -${formatCompact(f.buyCost)}  ·  Fees -${formatCompact(fees)}`, pad + 11, sumY + 21);

      ctx.fillStyle = tk.text3;
      ctx.font = '500 11px "Inter", sans-serif';
      ctx.fillText('Net profit', pad + 11, sumY + 52);

      ctx.textAlign = 'right';
      ctx.fillStyle = net >= 0 ? tk.buy : tk.loss;
      ctx.font = '600 17px "JetBrains Mono", monospace';
      ctx.fillText(`${net >= 0 ? '+' : ''}${formatCompact(net)}`, pad + cardW - 11, sumY + 49);

      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(`${formatPct(roi, 1)} return`, pad + cardW - 11, sumY + 64);
      return;
    }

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
    const activeLeg = hoverLeg >= 0 ? hoverLeg : (autoLeg >= 0 && autoLeg < legs.length ? autoLeg : -1);

    // 1. Left Card -> Hub Trace
    ctx.strokeStyle = tk.lineStrong;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(leftX + leftW, midY);
    ctx.lineTo(hubX - 46, midY);
    ctx.stroke();

    if (!reducedMotion()) {
      const uIn = (t * 0.00075) % 1;
      const pxIn = (leftX + leftW) + (hubX - 46 - (leftX + leftW)) * uIn;
      ctx.fillStyle = tk.accent;
      ctx.fillRect(pxIn - 2.5, midY - 2.5, 5, 5);
    }

    // 2. Hub -> Legs -> Summary Orthogonal Traces
    const busX1 = hubX + 68;
    const busX2 = legX + legW + 28;

    legs.forEach((leg, i) => {
      const ly = legStartY + i * (legH + legGap) + legH / 2;
      const isFocus = activeLeg === i;
      const hl = activeLeg === -1 || isFocus;
      const share = Math.max(0, Math.min(1, leg.cost / totalPartsCost));

      ctx.save();
      ctx.strokeStyle = hl ? leg.color : tk.line;
      ctx.globalAlpha = isFocus ? 0.92 : (hl ? 0.44 : 0.20);
      ctx.lineWidth = isFocus ? 1.9 : 1.2;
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
        const u = ((t * 0.0005) + i * 0.16) % 1;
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

      ctx.fillStyle = isFocus ? tk.surface2 : tk.surface;
      ctx.strokeStyle = isFocus ? leg.color : tk.line;
      ctx.lineWidth = isFocus ? 1.35 : 1;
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
    ctx.font = '500 10px "Inter", sans-serif';
    ctx.textAlign = 'left';
    const strat = f.kind === 'craft_to_ah' ? 'Craft flip' : 'Upgrade flip';
    ctx.fillText(strat, leftX + 13, midY - 34);

    ctx.fillStyle = tk.text;
    ctx.font = '600 13px "Inter", sans-serif';
    ctx.fillText(truncate(f.itemName || f.itemTag, 20), leftX + 13, midY - 12);

    ctx.fillStyle = tk.sell;
    ctx.font = '600 20px "JetBrains Mono", monospace';
    ctx.fillText(formatCompact(f.targetSellPrice), leftX + 13, midY + 18);

    ctx.fillStyle = tk.text3;
    ctx.font = '10px "Inter", sans-serif';
    ctx.fillText(`${formatInt(f.listingsCount || 1)} live listings`, leftX + 13, midY + 38);

    // 4. Central Breakdown Hub
    ctx.fillStyle = tk.surface2;
    ctx.strokeStyle = tk.accent;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.roundRect(hubX - 46, midY - 26, 92, 52, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = tk.accent;
    ctx.font = '500 10.5px "Inter", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Breakdown', hubX, midY - 4);
    ctx.fillStyle = tk.text2;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillText(`${legs.length} parts`, hubX, midY + 11);

    // 5. Right Profit Summary Card
    ctx.fillStyle = tk.surface;
    ctx.strokeStyle = net >= 0 ? tk.buy : tk.loss;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.roundRect(outX, midY - 80, outW, 160, 5);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = tk.text2;
    ctx.font = '500 10.5px "Inter", sans-serif';
    ctx.fillText('Profit summary', outX + 14, midY - 56);

    const rows = [
      ['Sell price', formatCompact(f.targetSellPrice), tk.sell],
      ['Buy & parts', `-${formatCompact(f.buyCost)}`, tk.accent],
      ['AH fees', `-${formatCompact(fees)}`, tk.loss],
    ];
    rows.forEach(([k, v, col], idx) => {
      const ry = midY - 30 + idx * 23;
      ctx.fillStyle = tk.text2;
      ctx.font = '11px "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(k, outX + 14, ry);
      ctx.fillStyle = col;
      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(v, outX + outW - 14, ry);
    });

    ctx.strokeStyle = tk.line;
    ctx.beginPath();
    ctx.moveTo(outX + 14, midY + 32);
    ctx.lineTo(outX + outW - 14, midY + 32);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = tk.text3;
    ctx.font = '10.5px "Inter", sans-serif';
    ctx.fillText('Net profit', outX + 14, midY + 55);

    ctx.textAlign = 'right';
    ctx.fillStyle = net >= 0 ? tk.buy : tk.loss;
    ctx.font = '600 17px "JetBrains Mono", monospace';
    ctx.fillText(`${net >= 0 ? '+' : ''}${formatCompact(net)}`, outX + outW - 14, midY + 55);

    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillText(`${formatPct(roi, 1)} return`, outX + outW - 14, midY + 70);
  }

  wrap.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
  });
  wrap.addEventListener('mouseleave', () => { mouse.x = -1; mouse.y = -1; });
  wrap.addEventListener('click', (e) => {
    const r = canvas.getBoundingClientRect();
    const cx = e.clientX - r.left;
    const cy = e.clientY - r.top;
    const hit = legBoxes.find((b) => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h);
    if (hit?.id) {
      window.location.href = itemHref(hit.id);
    }
  });

  // Gentle auto-highlight cycling through parts when idle
  let autoTimer = null;
  if (!reducedMotion()) {
    autoTimer = setInterval(() => {
      if (document.hidden || hoverLeg >= 0 || !legBoxes.length) return;
      autoLeg = (autoLeg + 1) % (legBoxes.length + 1);
      if (autoLeg === legBoxes.length) autoLeg = -1;
    }, 2600);
  }

  let rafId = null;
  function loop(t) {
    if (!document.hidden) draw(t);
    rafId = requestAnimationFrame(loop);
  }
  window.addEventListener('pagehide', () => {
    if (rafId) cancelAnimationFrame(rafId);
    if (autoTimer) clearInterval(autoTimer);
  });

  renderMatrix();
  rafId = requestAnimationFrame(loop);

  return {
    setFlips(list) {
      flips = Array.isArray(list) ? list : [];
      activeIdx = 0;
      autoLeg = -1;
      renderTabs();
      renderStrip();
    },
    selectFlip(index) {
      if (index >= 0 && index < flips.length) {
        activeIdx = index;
        autoLeg = -1;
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
        matrixMetaEl.textContent = `${formatInt(pagesDone)}/${formatInt(totalPages)} pages · ${formatInt(liveCnt)} auctions · updates every 5m`;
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
      }, 16);
    },
  };
}
