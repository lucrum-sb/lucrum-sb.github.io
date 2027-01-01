// Item detail – the site's signature surface (docs/BRAND.md): a glowing hairline chart of
// GET /history and GET /predict, plus every field the snapshot, the prediction, the signal list
// and the backtest have to say about one product.
//
// No chart maths beyond drawing and windowing (CLAUDE.md hard rule 2). History range and forecast
// length are separate choices, the window is zoomable and pannable, and a click on the past draws a
// backtest from there – see docs/CONTRACTS.md's chart window contract for what differs from the mod.
import { callWorker, WorkerUnreachableError } from './api.js';
import { computeFor } from './compute.js';
import { renderErrorState, classifyFailure, failureText } from './errors.js';
import { loadSnapshot } from './catalog.js';
import { mountStatusStrip, itemHref } from './shell.js';
import { craftTree } from './craft-tree.js';
import {
  formatCoins, formatCoinsPrecise, formatCompact, formatInt, formatPct, formatPctSigned,
  formatLocalTime, formatLocalShort, formatDuration, formatFillMinutes, formatHoldDays,
  methodLabel, itemLabel, modelName, esc, signClass,
} from './format.js';

const params = new URLSearchParams(window.location.search);
const itemId = (params.get('id') || params.get('item') || '').toUpperCase();

const titleEl = document.getElementById('item-title');
const idEl = document.getElementById('item-id');
const quoteStrip = document.getElementById('quote-strip');
const chartCard = document.getElementById('chart-card');
const microstructureBody = document.getElementById('microstructure-body');
const modelBody = document.getElementById('model-body');
const eventsBody = document.getElementById('events-body');
const signalsSlot = document.getElementById('item-signals');
const backtestSlot = document.getElementById('backtest-slot');
const rangeTabs = document.querySelectorAll('#range-tabs .tab');
const forecastTabs = document.querySelectorAll('#forecast-tabs .tab');
const lineTabs = document.querySelectorAll('#line-tabs .tab');
const modelTabsEl = document.getElementById('model-tabs');
const compareSelect = document.getElementById('compare-model');

/** Fallback window widths when /predict is unavailable and cannot supply futureMs. */
const RANGE_MS = {
  '1h': 3600e3, '1d': 86400e3, '1w': 7 * 86400e3, '1M': 30 * 86400e3,
  '3M': 90 * 86400e3, '6M': 180 * 86400e3,
};

// Mirrors worker/src/ingest/bars.js's RANGE_BAR_MS / RANGE_POINTS (docs/CONTRACTS.md's /history
// point-count table). No shared import across the worker/web boundary on a static, build-step-free
// site, so this is a deliberate duplicate – keep it in lockstep with the worker if that table moves.
const RANGE_BAR_MS = { '1h': 60e3, '1d': 300e3, '1w': 3600e3, '1M': 3600e3, '3M': 28_800e3, '6M': 86_400e3 };
const RANGE_POINTS = { '1h': 60, '1d': 288, '1w': 168, '1M': 372, '3M': 279, '6M': 186 };

/** The actual replay span for a range's stored bars – not always equal to RANGE_MS's calendar
 * shorthand (1M's 372 hourly bars is ~15.5 days, not 30), so the backtest label must derive it
 * from the real bar width and count rather than assume the range name means what it sounds like. */
function rangeWindowMs(r) {
  return RANGE_BAR_MS[r] * RANGE_POINTS[r];
}

// Mirrors api/backtest.js's and api/predict.js's FUTURE_FRACTION – docs/CONTRACTS.md's "the chart
// window puts futureMs at 30% of the range span" is one rule, so this is the same constant those
// derive from, not an independent guess.
const FUTURE_FRACTION = 0.3;

/** How far past `from` a backtest of range `r` actually replays – the worker derives futureMs the
 * same way, and it is what the result footer reports, so the button must name this and not the
 * whole window or the two contradict each other on screen. */
function backtestHorizonMs(r) {
  return rangeWindowMs(r) * FUTURE_FRACTION;
}

// 1w, not 1d: the 1d tier is bars_5m, which ingest/cron.js writes only for the 100 highest-volume
// products (a D1 write-cap decision, not a bug), so it is empty for most of the catalogue. 1w reads
// bars_1h, which covers every product – the default range has to be one that actually has data.
let range = '1w';
// How far ahead the forecast looks, as its own choice: it names one of the worker's model tiers
// (1w = 2 days, 1M = 5 days, 3M = 4 weeks). Changing the history shown never changes the forecast,
// and a longer forecast is a different, separately validated model, not the same line stretched.
// Longer than 4 weeks is not offered: stored history is too short to validate it.
let fc = '1w';
// 'jittery' draws one erratic path per side; 'smooth' draws the average line (what the backtest scores).
const LINE_KEY = 'lucrum.forecastLine';
let lineMode = (() => { try { return localStorage.getItem(LINE_KEY) === 'smooth' ? 'smooth' : 'jittery'; } catch (err) { return 'jittery'; } })();
// Which forecast model draws the chart and the replays (worker quant/models.js), and which one, if
// any, is drawn faintly beside it for comparison.
let model = 'silvanus-2.2';
let compareWith = '';
let view = null; // { min, max } – the visible time window once the reader has zoomed or panned
let backtestAt = null; // { from, body } – a replay drawn on the chart
let interactAbort = null; // removes the previous chart's pointer handlers on a rebuild
let chart = null;
let lastPayload = null; // { history, predict } – kept so a theme flip can repaint without refetching
let backtestHasRun = false; // flips the button's copy from "Run a … backtest" to "Run again"
let nowTicker = null; // interval id for the chart's live "now" marker, cleared on rebuild/pagehide

titleEl.textContent = itemId ? itemLabel(itemId) : 'No item selected';
idEl.textContent = itemId;
document.title = itemId ? `${itemLabel(itemId)} – Lucrum` : 'Item – Lucrum';

const strip = mountStatusStrip(document.getElementById('status-strip'));

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function withAlpha(hex, alpha) {
  const a = Math.round(alpha * 255).toString(16).padStart(2, '0');
  return `${hex}${a}`;
}

/* --- Live quote --------------------------------------------------------------------------------
   The snapshot fields were never shown before; a chart with no current quote beside it is half a
   page. Everything here is verbatim from GET /snapshot. */

function renderQuote(snap) {
  const p = (snap.products || {})[itemId];
  if (!p) {
    quoteStrip.innerHTML = `<p class="dim" style="grid-column:1/-1;margin:0">${esc(failureText('item_not_found', { item: itemId }))}</p>`;
    return;
  }
  const cell = (label, value, cls = '', note = '') => `
    <div class="stat"><span class="label">${label}</span>
      <span class="value ${cls}">${value}</span>
      ${note ? `<p class="note">${note}</p>` : ''}
    </div>`;
  quoteStrip.innerHTML = [
    cell('Instant buy', formatCoins(p.instantBuy), 'buy-c', `best order ${formatCoins(p.bestBuyOrder)}`),
    cell('Instant sell', formatCoins(p.instantSell), 'sell-c', `best offer ${formatCoins(p.bestSellOffer)}`),
    cell('Spread', formatCoins(p.spread), signClass(p.spread), formatPctSigned(p.spreadPct, 2)),
    cell('Buy depth', formatCompact(p.buyVolume), '', `${formatInt(p.buyOrders)} orders`),
    cell('Sell depth', formatCompact(p.sellVolume), '', `${formatInt(p.sellOrders)} orders`),
    cell('Traded / week', formatCompact(p.sellMovingWeek), '', `${formatCompact(p.buyMovingWeek)} bought`),
  ].join('');
  strip.update({ taxRate: snap.taxRate, mayor: snap.mayor });
}

/* --- Chart -------------------------------------------------------------------------------------
   Two plugins: `glow` gives every stroked series a halo in its own hue (the signature element,
   scaled by the --glow token so the light theme switches it off), `chrome` draws the now-line and
   the event marks. No annotation plugin, so the visual weight stays exactly what BRAND.md says. */

function glowPlugin() {
  const strength = Number(cssVar('--glow')) || 0; // read once per build – see chromePlugin
  return {
    id: 'lucrumGlow',
    beforeDatasetDraw(c, args) {
      const ds = c.data.datasets[args.index];
      if (!ds.glow) return;
      if (!strength) return;
      c.ctx.shadowColor = ds.borderColor;
      c.ctx.shadowBlur = ds.glow * strength;
    },
    afterDatasetDraw(c) {
      c.ctx.shadowBlur = 0;
      c.ctx.shadowColor = 'transparent';
    },
  };
}

// nowRef is a mutable { value } box, not a plain timestamp: CLAUDE.md rule 12 requires anything
// that counts up or down to re-render on a tick, and this plugin instance is baked into the
// chart at construction time, so the only way for the marker to keep moving after that is for the
// draw call to read a value the ticker below can update in place.
function chromePlugin(nowRef, events, btRef) {
  // Theme colours read once per chart build, not on every frame: getComputedStyle is the most
  // expensive call in this plugin and the marker redraws every second. A theme flip rebuilds the
  // chart (buildChart), so the cache cannot go stale.
  const colours = { accent: cssVar('--accent'), lineStrong: cssVar('--line-strong'), text3: cssVar('--text-3') };
  return {
    id: 'lucrumChrome',
    afterDatasetsDraw(c) {
      const { ctx, chartArea, scales } = c;
      const x = scales.x;
      if (!x || !chartArea) return;
      ctx.save();
      ctx.shadowBlur = 0;

      const nowPx = x.getPixelForValue(nowRef.value);
      if (nowPx >= chartArea.left && nowPx <= chartArea.right) {
        ctx.strokeStyle = colours.accent;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(nowPx, chartArea.top);
        ctx.lineTo(nowPx, chartArea.bottom);
        ctx.stroke();
        ctx.fillStyle = colours.accent;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText('now', nowPx + 4, chartArea.bottom - 4);
      }

      if (btRef.from !== null) {
        const bx = x.getPixelForValue(btRef.from);
        if (bx >= chartArea.left && bx <= chartArea.right) {
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = colours.accent;
          ctx.beginPath();
          ctx.moveTo(bx, chartArea.top);
          ctx.lineTo(bx, chartArea.bottom);
          ctx.stroke();
          ctx.fillStyle = colours.accent;
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText('replay from here', bx + 4, chartArea.top + 11);
        }
      }

      ctx.setLineDash([3, 3]);
      ctx.font = '10px "JetBrains Mono", monospace';
      for (const ev of events) {
        const px = x.getPixelForValue(ev.t);
        if (px < chartArea.left || px > chartArea.right) continue;
        ctx.strokeStyle = colours.lineStrong;
        ctx.beginPath();
        ctx.moveTo(px, chartArea.top);
        ctx.lineTo(px, chartArea.bottom);
        ctx.stroke();
        ctx.fillStyle = colours.text3;
        ctx.fillText(ev.fitted === false ? `${ev.label} (unfitted)` : ev.label, px + 4, chartArea.top + 11);
      }
      ctx.setLineDash([]);
      ctx.restore();
    },
  };
}

function tickFormat(ts, spanMs) {
  const d = new Date(ts);
  if (spanMs <= 26 * 3600000) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (spanMs <= 40 * 86400000) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
}

/** The forecast as drawn: one erratic path per side (quant/predict.js examplePaths()) – the smooth
 * average plus this item's own kind of moves, so it looks like a real price would. */
function pathSets(paths, buyCurve, sellCurve, at, buy, sell, prefix) {
  const p = (paths || [])[0];
  if (!p) return [];
  const style = { borderWidth: 1.5, pointRadius: 0, tension: 0, borderDash: prefix ? [2, 3] : [5, 4], glow: prefix ? 0 : 10 };
  return [
    { label: `${prefix}${prefix ? 'buy' : 'Buy'} forecast`, data: p.buy.map((y, i) => ({ x: at(buyCurve[i]), y })), borderColor: buy, ...style },
    { label: `${prefix}${prefix ? 'sell' : 'Sell'} forecast`, data: p.sell.map((y, i) => ({ x: at(sellCurve[i]), y })), borderColor: sell, ...style },
  ];
}
function pushPaths(datasets, ...args) { datasets.push(...pathSets(...args)); }

// One tooltip row per line, each taken at the point nearest the pointer on that line's own time
// axis. The built-in 'index' mode pairs points by array position, which is wrong the moment lines
// (history, forecast, a replay) do not share their time points.
if (window.Chart && Chart.Interaction) {
  Chart.Interaction.modes.lucrumX = (c, e) => {
    const xv = c.scales.x.getValueForPixel(e.x);
    const items = [];
    c.data.datasets.forEach((ds, di) => {
      const pts = ds.data;
      if (!c.isDatasetVisible(di) || !pts.length) return;
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const d = Math.abs(pts[i].x - xv);
        if (d < bd) { bd = d; best = i; }
      }
      const tol = pts.length > 1 ? 1.5 * Math.abs(pts[1].x - pts[0].x) : Infinity;
      if (bd <= tol) items.push({ element: c.getDatasetMeta(di).data[best], datasetIndex: di, index: best });
    });
    return items;
  };
}

/** Fits the price axis to what is in the visible time window, so zooming in shows the detail. */
function fitY() {
  const sx = chart.options.scales.x;
  let lo = Infinity;
  let hi = -Infinity;
  for (const ds of chart.data.datasets) {
    if (ds.label.includes('range band')) continue;
    for (const p of ds.data) {
      if (p.x < sx.min || p.x > sx.max || !Number.isFinite(p.y)) continue;
      if (p.y < lo) lo = p.y;
      if (p.y > hi) hi = p.y;
    }
  }
  const sy = chart.options.scales.y;
  if (lo === Infinity) { delete sy.min; delete sy.max; return; }
  const pad = (hi - lo || hi * 0.02 || 1) * 0.06;
  sy.min = lo - pad;
  sy.max = hi + pad;
}

/** Wheel / pinch zooms, drag pans, double-click resets, and a click (no drag) on the past runs a
 * backtest from there. Pointer events cover mouse, pen and touch; the canvas leaves vertical
 * swipes to the page (touch-action: pan-y) so scrolling past the chart still works on a phone. */
function attachInteractions(canvas, limits, home) {
  if (interactAbort) interactAbort.abort();
  interactAbort = new AbortController();
  const opts = { signal: interactAbort.signal };
  const pts = new Map();
  let drag = null;
  let pinch = null;

  const current = () => ({ min: chart.options.scales.x.min, max: chart.options.scales.x.max });
  const clamp = (min, max) => {
    const span = Math.min(Math.max(max - min, limits.minSpan), limits.max - limits.min);
    let lo = min;
    if (lo < limits.min) lo = limits.min;
    if (lo + span > limits.max) lo = limits.max - span;
    return { min: lo, max: lo + span };
  };
  const apply = (v) => {
    view = v;
    chart.options.scales.x.min = v.min;
    chart.options.scales.x.max = v.max;
    fitY();
    chart.update('none');
  };
  const zoomAround = (t, factor, base) => {
    const lo = t - (t - base.min) * factor;
    apply(clamp(lo, lo + (base.max - base.min) * factor));
  };
  const timeAt = (clientX) => chart.scales.x.getValueForPixel(clientX - canvas.getBoundingClientRect().left);
  const msPerPx = (v) => (v.max - v.min) / chart.chartArea.width;

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const v = current();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const d = (e.deltaX || e.deltaY) * msPerPx(v);
      apply(clamp(v.min + d, v.max + d));
      return;
    }
    zoomAround(timeAt(e.clientX), Math.exp(Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 100) * 0.002), v);
  }, { ...opts, passive: false });

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX });
    if (pts.size === 1) {
      drag = { x0: e.clientX, base: current(), moved: false };
      pinch = null;
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d0: Math.abs(a.x - b.x) || 1, base: current(), t: timeAt((a.x + b.x) / 2) };
      drag = null;
    }
  }, opts);

  canvas.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      zoomAround(pinch.t, pinch.d0 / (Math.abs(a.x - b.x) || 1), pinch.base);
    } else if (drag) {
      const dx = e.clientX - drag.x0;
      if (Math.abs(dx) > 5) drag.moved = true;
      if (drag.moved) {
        const d = -dx * msPerPx(drag.base);
        apply(clamp(drag.base.min + d, drag.base.max + d));
      }
    }
  }, opts);

  const end = (e) => {
    const wasClick = drag && !drag.moved && pts.size === 1 && e.type === 'pointerup';
    pts.delete(e.pointerId);
    if (wasClick) onChartClick(timeAt(e.clientX));
    if (pts.size === 0) { drag = null; pinch = null; }
  };
  canvas.addEventListener('pointerup', end, opts);
  canvas.addEventListener('pointercancel', end, opts);

  canvas.addEventListener('dblclick', () => {
    view = null;
    apply(home);
    view = null;
  }, opts);
}

function buildChart({ history, predict, compare }) {
  const bars = history.bars || [];
  const now = predict ? predict.now : Date.now();
  const futureMs = predict ? predict.futureMs : backtestHorizonMs(fc);
  const windowStart = now - rangeWindowMs(range);
  const windowEnd = now + futureMs;
  const limits = {
    min: bars.length ? Math.min(bars[0].t, windowStart) : windowStart,
    max: windowEnd,
    minSpan: RANGE_BAR_MS[range] * 8,
  };
  const visibleSpan = () => (view ? view.max - view.min : windowEnd - windowStart);

  const buy = cssVar('--buy');
  const sell = cssVar('--sell');
  const line = cssVar('--line');
  const lineStrong = cssVar('--line-strong');
  const text = cssVar('--text');
  const textDim = cssVar('--text-3');
  const surface = cssVar('--surface');

  // Each bar's high-low range, faint behind the lines: a resting order fills only if the range reached it.
  const hl = { pointRadius: 0, borderWidth: 0, borderColor: 'transparent', tension: 0.1, spanGaps: true };
  const datasets = [
    { label: 'Buy range band hi', data: bars.map((b) => ({ x: b.t, y: b.bh })), ...hl },
    { label: 'Buy range band lo', data: bars.map((b) => ({ x: b.t, y: b.bl })), ...hl, fill: '-1', backgroundColor: withAlpha(buy, 0.07) },
    { label: 'Sell range band hi', data: bars.map((b) => ({ x: b.t, y: b.sh })), ...hl },
    { label: 'Sell range band lo', data: bars.map((b) => ({ x: b.t, y: b.sl })), ...hl, fill: '-1', backgroundColor: withAlpha(sell, 0.07) },
    {
      label: 'Buy', data: bars.map((b) => ({ x: b.t, y: b.bc })),
      borderColor: buy, borderWidth: 1.5, pointRadius: 0, tension: 0.1, glow: 10,
    },
    {
      label: 'Sell', data: bars.map((b) => ({ x: b.t, y: b.sc })),
      borderColor: sell, borderWidth: 1.5, pointRadius: 0, tension: 0.1, glow: 10,
    },
  ];

  if (predict) {
    const band = { pointRadius: 0, borderWidth: 0, borderColor: 'transparent', tension: 0.15, spanGaps: true };
    const at = (p) => now + p.t;
    datasets.push(
      { label: 'Buy band hi', data: predict.buy.map((p) => ({ x: at(p), y: p.hi })), ...band },
      { label: 'Buy band lo', data: predict.buy.map((p) => ({ x: at(p), y: p.lo })), ...band, fill: '-1', backgroundColor: withAlpha(buy, 0.1) },
      { label: 'Sell band hi', data: predict.sell.map((p) => ({ x: at(p), y: p.hi })), ...band },
      { label: 'Sell band lo', data: predict.sell.map((p) => ({ x: at(p), y: p.lo })), ...band, fill: '-1', backgroundColor: withAlpha(sell, 0.1) },
    );
    if (lineMode === 'smooth' || !(predict.paths || []).length) {
      const style = { borderWidth: 1.5, pointRadius: 0, tension: 0.15, borderDash: [5, 4], glow: 10 };
      datasets.push(
        { label: 'Buy forecast', data: predict.buy.map((p) => ({ x: at(p), y: p.p })), borderColor: buy, ...style },
        { label: 'Sell forecast', data: predict.sell.map((p) => ({ x: at(p), y: p.p })), borderColor: sell, ...style },
      );
    } else {
      pushPaths(datasets, predict.paths, predict.buy, predict.sell, at, buy, sell, '');
    }
  }

  // Another model's average line, faint, for comparison – from the same moment, same horizon.
  const legendCompare = document.getElementById('legend-compare');
  if (legendCompare) {
    legendCompare.hidden = !(compare && compare.buy);
    if (compare) document.getElementById('legend-compare-name').textContent = modelName(compare.modelVersion);
  }
  if (compare && compare.buy) {
    const at = (p) => compare.now + p.t;
    const faint = { borderWidth: 1.25, pointRadius: 0, tension: 0.15, borderDash: [2, 2] };
    datasets.push(
      { label: `${modelName(compare.modelVersion)} buy forecast`, data: compare.buy.map((p) => ({ x: at(p), y: p.p })), borderColor: withAlpha(buy, 0.45), ...faint },
      { label: `${modelName(compare.modelVersion)} sell forecast`, data: compare.sell.map((p) => ({ x: at(p), y: p.p })), borderColor: withAlpha(sell, 0.45), ...faint },
    );
  }

  const bt = backtestAt;
  if (bt) {
    // The replayed forecast, dotted, from the clicked moment – next to the real lines that followed
    // it, and the flat "price stays put" baseline it is scored against.
    const b = bt.body;
    const atb = (p) => b.from + p.t;
    const flat = (y) => [{ x: b.from, y }, { x: b.from + b.futureMs, y }];
    const dot = { pointRadius: 0, borderWidth: 1.75, borderDash: [2, 3], tension: 0.15 };
    if (bt.compare && bt.compare.predicted) {
      const c = bt.compare;
      const atc = (p) => c.from + p.t;
      const faint = { borderWidth: 1.25, pointRadius: 0, tension: 0.15, borderDash: [1, 2] };
      datasets.push(
        { label: `Backtest ${modelName(c.modelVersion)} buy forecast`, data: c.predicted.buy.map((p) => ({ x: atc(p), y: p.p })), borderColor: withAlpha(buy, 0.45), ...faint },
        { label: `Backtest ${modelName(c.modelVersion)} sell forecast`, data: c.predicted.sell.map((p) => ({ x: atc(p), y: p.p })), borderColor: withAlpha(sell, 0.45), ...faint },
      );
    }
    datasets.push(
      { label: 'Backtest buy band hi', data: b.predicted.buy.map((p) => ({ x: atb(p), y: p.hi })), ...hl },
      { label: 'Backtest buy band lo', data: b.predicted.buy.map((p) => ({ x: atb(p), y: p.lo })), ...hl, fill: '-1', backgroundColor: withAlpha(buy, 0.07) },
      { label: 'Backtest sell band hi', data: b.predicted.sell.map((p) => ({ x: atb(p), y: p.hi })), ...hl },
      { label: 'Backtest sell band lo', data: b.predicted.sell.map((p) => ({ x: atb(p), y: p.lo })), ...hl, fill: '-1', backgroundColor: withAlpha(sell, 0.07) },
      ...(lineMode === 'smooth' || !(b.paths || []).length ? [
        { label: 'Backtest buy forecast', data: b.predicted.buy.map((p) => ({ x: atb(p), y: p.p })), borderColor: buy, ...dot, borderWidth: 1.5 },
        { label: 'Backtest sell forecast', data: b.predicted.sell.map((p) => ({ x: atb(p), y: p.p })), borderColor: sell, ...dot, borderWidth: 1.5 },
      ] : pathSets(b.paths, b.predicted.buy, b.predicted.sell, atb, buy, sell, 'Backtest ')),
      { label: 'Flat baseline buy', data: flat(b.naive.buy), borderColor: textDim, pointRadius: 0, borderWidth: 1, borderDash: [1, 3] },
      { label: 'Flat baseline sell', data: flat(b.naive.sell), borderColor: textDim, pointRadius: 0, borderWidth: 1, borderDash: [1, 3] },
    );
  }

  const events = predict ? (predict.events || []) : [];

  // buildTime anchors the ticker below: it advances `now` by wall-clock time elapsed since this
  // chart was built, rather than re-reading Date.now() outright, so a client/worker clock skew
  // shows up as a constant (harmless) offset instead of a jump each time the marker ticks.
  const buildTime = Date.now();
  const nowRef = { value: now };

  // Where the pointer is, so the tooltip can tell the past from the future. Index-mode picks the
  // nearest point on every line, so without this a past date also listed the first forecast point.
  let hoverX = null;

  const btRef = { from: bt ? bt.body.from : null };
  if (chart) chart.destroy();
  if (nowTicker) { clearInterval(nowTicker); nowTicker = null; }
  const canvas = document.getElementById('chart');
  chart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: { datasets },
    options: {
      animation: false,
      // Every dataset is already {x, y} points in ascending x (built above), so Chart.js can skip
      // its parse pass and its sort/uniqueness checks – the Phase 9 performance pass.
      parsing: false,
      normalized: true,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'lucrumX', intersect: false },
      onHover: (event) => { hoverX = event.x; },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: surface,
          titleColor: text,
          bodyColor: textDim,
          borderColor: lineStrong,
          borderWidth: 1,
          titleFont: { family: 'Inter, system-ui, sans-serif', weight: '600' },
          bodyFont: { family: '"JetBrains Mono", monospace' },
          padding: 10,
          callbacks: {
            title: (items) => (items[0] ? formatLocalTime(items[0].parsed.x) : ''),
            label: (item) => `${item.dataset.label}: ${formatCoins(item.parsed.y)}`,
          },
          // History lines only up to "now", forecast lines only after it, a replay only after the
          // moment it started from, and never the band edges.
          filter: (item) => {
            const label = item.dataset.label;
            if (label.includes('band')) return false;
            const at = hoverX === null ? null : item.chart.scales.x.getValueForPixel(hoverX);
            if (at === null || at === undefined) return true;
            if (label.startsWith('Backtest') || label.startsWith('Flat baseline')) return btRef.from !== null && at >= btRef.from;
            return label.includes('forecast') || label.includes('average') ? at >= nowRef.value : at <= nowRef.value;
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: view ? view.min : windowStart,
          max: view ? view.max : windowEnd,
          grid: { color: line, drawTicks: false },
          border: { color: line },
          ticks: {
            color: textDim,
            maxTicksLimit: window.innerWidth <= 640 ? 4 : 7,
            autoSkip: true,
            padding: 6,
            font: { family: '"JetBrains Mono", monospace', size: 10 },
            callback: (v) => tickFormat(v, visibleSpan()),
          },
        },
        y: {
          grid: { color: line, drawTicks: false },
          border: { color: line },
          afterBuildTicks: (scale) => {
            // Drop extreme min/max boundary ticks that sit right on the X-axis corner and collide with dates.
            if (scale.ticks.length > 4) {
              const span = scale.max - scale.min || 1;
              if ((scale.ticks[0].value - scale.min) / span < 0.04) scale.ticks.shift();
              if (scale.ticks.length > 3 && (scale.max - scale.ticks.at(-1).value) / span < 0.04) scale.ticks.pop();
            }
          },
          ticks: {
            color: textDim,
            maxTicksLimit: window.innerWidth <= 640 ? 5 : 7,
            padding: 6,
            font: { family: '"JetBrains Mono", monospace', size: 10 },
            callback: (v, i, ticks) => {
              const span = ticks.length > 1 ? Math.abs(ticks.at(-1).value - ticks[0].value) : Math.abs(v);
              const abs = Math.abs(v);
              if (abs >= 1e9) return `${(v / 1e9).toFixed(span < 1e8 ? 2 : 1)}B`;
              if (abs >= 1e6) return `${(v / 1e6).toFixed(span < 5e5 ? 2 : 1)}M`;
              if (abs >= 1e4) return `${(v / 1e3).toFixed(span < 5e3 ? 1 : 0)}k`;
              return formatCoins(v);
            },
          },
        },
      },
    },
    plugins: [glowPlugin(), chromePlugin(nowRef, events, btRef)],
  });
  fitY();
  chart.update('none');
  attachInteractions(canvas, limits, { min: windowStart, max: windowEnd });

  // Retick the "now" marker every second so it keeps advancing through the fixed window instead
  // of freezing at page-load time (CLAUDE.md rule 12). This is purely local redrawing – no worker
  // call of any kind – because 2026-09-06 already burned the whole day's D1 free-tier row-read
  // budget once; an auto-refresh loop on an open item page would reintroduce exactly that outage.
  // `chart.draw()` repaints with the existing layout: the axes are fixed to the window, so the
  // full `update()` this used to call – re-parsing every dataset and re-laying-out both scales
  // once a second – bought nothing. A hidden tab skips the repaint entirely; the marker is
  // recomputed from the clock on the next visible tick, so it never shows a stale position.
  nowTicker = setInterval(() => {
    if (document.hidden) return;
    nowRef.value = now + (Date.now() - buildTime);
    chart.draw();
  }, 1000);
}

/* --- Model + events panels ---------------------------------------------------------------------- */

function renderModel(predict, historyMeta) {
  if (!predict) return;
  const lastBuy = predict.buy[0];
  const endBuy = predict.buy[predict.buy.length - 1];
  const lastSell = predict.sell[0];
  const endSell = predict.sell[predict.sell.length - 1];
  const move = (a, b) => (a && b && a.p ? (b.p - a.p) / a.p : null);

  const basisText = (b) => {
    if (!b) return '–';
    if (b.shape === 'flat') return 'Flat baseline (no pattern beat flat on past windows)';
    if (b.shape === 'learned') return `Market-wide model blended with item history${b.events ? ' + events' : ''} (${formatPct(b.improvement, 1)} less 5d error vs flat)`;
    const what = b.shape === 'reversion' ? 'Reversion to recent median' : 'Fitted cycles & drift';
    return `${what} (${formatPct(b.weight, 0)} weight · ${formatPct(b.improvement, 0)} better than flat)`;
  };
  const buyBasis = basisText(predict.basis && predict.basis.buy);
  const sellBasis = basisText(predict.basis && predict.basis.sell);

  const rows = [
    ['Model', esc(modelName(predict.modelVersion) || '–')],
    ['Confidence', formatPct(predict.confidence)],
    ['Buy at horizon', `${formatCoins(endBuy && endBuy.p)} <span class="${signClass(move(lastBuy, endBuy))}">${formatPctSigned(move(lastBuy, endBuy))}</span>`],
    ['Sell at horizon', `${formatCoins(endSell && endSell.p)} <span class="${signClass(move(lastSell, endSell))}">${formatPctSigned(move(lastSell, endSell))}</span>`],
    ['Horizon / step', `${formatDuration(predict.futureMs)} · ${formatDuration(predict.stepMs)}`],
    ['Bars loaded', historyMeta ? `${formatInt((historyMeta.bars || []).length)} (${formatDuration(historyMeta.barMs)})` : 'none stored'],
  ];

  const basisHtml = buyBasis === sellBasis
    ? `<p class="dim" style="font-size:0.8rem;margin:0.8rem 0 0"><span class="label" style="display:inline;margin-right:0.4rem">Basis</span>${esc(buyBasis)}</p>`
    : `<div class="detail-grid" style="margin-top:0.75rem">
        <div><span class="label">Buy basis</span><span class="value" style="font-family:var(--sans);font-size:0.8rem">${esc(buyBasis)}</span></div>
        <div><span class="label">Sell basis</span><span class="value" style="font-family:var(--sans);font-size:0.8rem">${esc(sellBasis)}</span></div>
      </div>`;

  modelBody.innerHTML = `
    <div class="detail-grid">
      ${rows.map(([l, v]) => `<div><span class="label">${l}</span><span class="value">${v}</span></div>`).join('')}
    </div>
    ${basisHtml}
    <details class="micro-details">
      <summary>How this forecast is built</summary>
      <p class="dim" style="font-size:0.79rem;margin:0.55rem 0 0;line-height:1.5">
        The drawn line combines a smooth average with this item's typical jump profile (switch to Smooth in Model &amp; compare to see the scored average).
        It blends market-wide patterns (12h–30d levels, momentum, volatility, spread, book depth, volume, time of day, and upcoming SkyBlock events) with this item's own history.
        The shaded band marks the middle 50% of outcomes after similar moments; items with under four days of history fall back to own-history rules.
      </p>
    </details>`;
}

function renderEvents(predict) {
  const events = predict ? (predict.events || []) : [];
  if (!events.length) {
    eventsBody.innerHTML = `<p class="dim" style="margin:0">No modelled event moves this product over the next ${
      predict ? esc(formatDuration(predict.futureMs)) : 'horizon'
    }. The full schedule is on the <a href="../calendar/">calendar</a>.</p>`;
    return;
  }
  eventsBody.innerHTML = `
    <ul class="event-list">
      ${events.map((e) => `
        <li class="event-row" style="padding-left:0;padding-right:0">
          <div>
            <span class="event-name">${esc(e.label)}</span>
            <span class="event-source">${esc(e.id)}${e.fitted === false ? ' · unfitted placeholder' : ' · fitted from history'}</span>
          </div>
          <div class="event-when">
            <span class="event-countdown ${signClass(e.effect)}">${formatPctSigned(e.effect, 1)}</span>
            <span class="event-time">${esc(formatLocalShort(e.t))}</span>
          </div>
        </li>`).join('')}
    </ul>
    ${events.some((e) => e.fitted === false) ? `<p class="caveat">${
      esc(events.filter((e) => e.fitted === false).map((e) => e.label).join(', '))
    }: modelled with a conservative placeholder magnitude, not one measured from stored history.</p>` : ''}`;
}

/* --- Signals on this item ------------------------------------------------------------------------ */

async function renderItemSignals() {
  const types = ['position', 'spread', 'craft', 'event', ...(itemId.startsWith('SHARD_') ? ['fusion'] : [])];
  const results = await Promise.all(types.map(async (t) => {
    try {
      // Craft and fusion plans for this item may rank anywhere in the published 250.
      const { status, body } = await callWorker(`/signals?type=${t}&limit=${t === 'craft' || t === 'fusion' ? 250 : 50}`);
      return status === 200 ? (body.signals || []).filter((s) => s.item === itemId) : [];
    } catch (err) {
      return [];
    }
  }));
  const found = results.flat();
  if (!found.length) {
    signalsSlot.innerHTML = `<p class="empty-state">No current signal on ${esc(itemLabel(itemId))}. <a href="../signals/">Browse everything the model does like &rarr;</a></p>`;
    return;
  }
  signalsSlot.innerHTML = `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger">
      <thead><tr>
        <th>Type</th><th class="num">Entry</th><th class="num">Exit</th>
        <th class="num">Net / unit</th><th class="num">Margin</th><th class="num">Qty</th><th class="num">Score</th>
      </tr></thead>
      <tbody>${found.map((s) => `
        <tr>
          <td class="key">${esc(s.type)}${s.direction ? ` <span class="type-badge ${esc(s.direction)}">${esc(s.direction)}</span>` : ''}
            <span class="why-line">${esc(s.thesis || s.why)}</span>
            ${s.holdDays ? `<span class="why-line">Hold ${esc(formatHoldDays(s.holdDays))}</span>` : ''}</td>
          <td class="num buy-c">${formatCoins(s.entry.price)}<span class="why-line">${esc(methodLabel(s.entry.method))} · ${esc(formatFillMinutes(s.entry.estFillMinutes))}</span></td>
          <td class="num sell-c">${formatCoins(s.exit.price)}<span class="why-line">${esc(methodLabel(s.exit.method))} · ${esc(formatFillMinutes(s.exit.estFillMinutes))}</span></td>
          <td class="num ${signClass(s.netPerUnit)}">${formatCoinsPrecise(s.netPerUnit)}</td>
          <td class="num ${signClass(s.marginPct)}">${formatPctSigned(s.marginPct)}</td>
          <td class="num">${formatCompact(s.suggestedQty)}</td>
          <td class="num">${s.score.toFixed(2)}</td>
        </tr>${(s.type === 'craft' || s.type === 'fusion') && s.steps && s.steps.length ? `
        <tr class="craft-row"><td colspan="7">${craftTree(s)}</td></tr>` : ''}`).join('')}
      </tbody>
    </table></div></div>`;
}

/* --- Backtest ------------------------------------------------------------------------------------
   On demand: docs/CONTRACTS.md's /backtest replays the model with a clock that hides everything at
   or after `from`, so it is the most expensive call the worker serves. A negative skill is a
   failing result and is stated as one. */

// The button's copy names the horizon it will actually replay forward over, which is what the
// result footer then reports back as body.futureMs – naming the whole range window instead would
// have the button and its own result contradicting each other. A fixed "24 hours" was wrong for
// every range but 1d, since the horizon is a property of the selected range, not a constant.
function backtestButtonLabel(again) {
  const horizon = formatDuration(backtestHorizonMs(fc));
  return again ? `Run again – ${horizon}` : `Run a ${horizon} backtest`;
}

/** Keeps the visible button's copy in step with the range tabs even before a run – skipped while
 * a request is in flight (`disabled`) so it does not clobber the "Running…" text. */
function refreshBacktestButtonLabel() {
  const btn = document.getElementById('backtest-btn');
  if (btn && !btn.disabled) btn.textContent = backtestButtonLabel(backtestHasRun);
}

function renderBacktest(body) {
  backtestHasRun = true;
  const m = body.metrics || {};
  const skillNote = m.skill === null || m.skill === undefined
    ? 'Skill is undefined here – the flat baseline made no error to improve on.'
    : m.skill > 0
      ? 'Positive skill: the model beat holding the last price flat over this window.'
      : 'Negative skill: over this window the model was worse than assuming the price does not move.';
  const cell = (label, value, cls = '', note = '') => `
    <div class="stat"><span class="label">${label}</span><span class="value ${cls}">${value}</span>
    ${note ? `<p class="note">${note}</p>` : ''}</div>`;

  backtestSlot.innerHTML = `
    <div class="card">
      <div class="grid grid-4">
        ${cell('Skill', m.skill === null || m.skill === undefined ? '–' : formatPctSigned(m.skill), signClass(m.skill), 'vs flat baseline')}
        ${cell('MAE', formatCoinsPrecise(m.mae), '', `baseline ${formatCoinsPrecise(m.maeNaive)}`)}
        ${cell('Directional', m.directionalAccuracy === null || m.directionalAccuracy === undefined ? '–' : formatPct(m.directionalAccuracy), '', 'right direction')}
        ${cell('Net / unit', formatCoinsPrecise(m.netPnlPerUnit), signClass(m.netPnlPerUnit), 'simulated fills')}
        ${cell('Trades', formatInt(m.trades), '', m.winRate === null || m.winRate === undefined ? 'no win rate' : `${formatPct(m.winRate)} won`)}
        ${cell('Scored points', formatInt(body.points), '', `qty ${formatCompact(body.quantity)}`)}
      </div>
      <p class="dim" style="font-size:0.82rem;margin:1rem 0 0">${esc(skillNote)}</p>
      <p class="dimmer" style="font-size:0.78rem;margin:0.4rem 0 0">
        Replayed from ${esc(formatLocalTime(body.from))} over ${esc(formatDuration(body.futureMs))},
        model ${esc(modelName(body.modelVersion) || '–')}. Net per unit assumes both legs reach the top of
        book, so read it alongside skill, not instead of it.
      </p>
      <p style="margin:0.9rem 0 0"><button class="btn btn-sm" id="backtest-btn" type="button">${esc(backtestButtonLabel(true))}</button></p>
    </div>`;
  wireBacktest();
}

function wireBacktest() {
  const btn = document.getElementById('backtest-btn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    // One forecast length back from now; the replay always runs to the present.
    runBacktestAt(Date.now() - backtestHorizonMs(fc));
  });
}

/** Replays the forecast from `t` (a moment the reader clicked, or the latest scoreable one) and
 * draws it on the chart. `range=fc` names the same model tier the live forecast uses. */
async function runBacktestAt(t) {
  const note = document.getElementById('bt-note');
  const btn = document.getElementById('backtest-btn');
  const step = RANGE_BAR_MS[fc];
  const from = Math.floor(t / step) * step; // bar-aligned, so nearby clicks share a cached run
  const to = Math.floor(Date.now() / step) * step; // always replayed up to the present
  if (to - from < 3 * step) {
    if (note) note.textContent = 'That is too close to now to replay – click further back.';
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Running…'; }
  if (note) note.textContent = `Replaying the forecast from ${formatLocalTime(from)}…`;
  try {
    const { status, body } = await callWorker(`/backtest?item=${encodeURIComponent(itemId)}&from=${from}&to=${to}&range=${fc}&model=${model}`, { compute: computeFor(model) });
    if (status !== 200) {
      const kind = classifyFailure(null, body) || 'unknown';
      if (note) note.textContent = failureText(kind, { item: itemId, range: fc });
      return;
    }
    // The Compare model replayed from the same moment, drawn faintly beside it and scored too.
    let other = null;
    if (compareWith && compareWith !== model) {
      try {
        const res = await callWorker(`/backtest?item=${encodeURIComponent(itemId)}&from=${from}&to=${to}&range=${fc}&model=${compareWith}`, { compute: computeFor(compareWith) });
        if (res.status === 200) other = res.body;
      } catch (err) { other = null; }
    }
    backtestAt = { from: body.from, body, compare: other };
    if (lastPayload) buildChart(lastPayload);
    const m = body.metrics || {};
    const om = other ? other.metrics || {} : null;
    if (note) {
      note.innerHTML = `Replay from <strong>${esc(formatLocalTime(body.from))}</strong> over ${esc(formatDuration(body.futureMs))}: ${
        m.skill === null || m.skill === undefined ? 'skill undefined' : `${esc(modelName(body.modelVersion || model))}'s average line scored <span class="${signClass(m.skill)}">${esc(formatPctSigned(m.skill))}</span> vs staying flat`
      }${om && om.skill !== null && om.skill !== undefined ? `, ${esc(modelName(other.modelVersion))} <span class="${signClass(om.skill)}">${esc(formatPctSigned(om.skill))}</span>` : ''}. <button class="btn btn-sm" id="bt-clear" type="button">Clear</button>`;
      document.getElementById('bt-clear').addEventListener('click', clearBacktest);
    }
    renderBacktest(body);
  } catch (err) {
    if (note) note.textContent = failureText('unreachable');
  } finally {
    const b2 = document.getElementById('backtest-btn');
    if (b2) { b2.disabled = false; b2.textContent = backtestButtonLabel(backtestHasRun); }
  }
}

function clearBacktest() {
  backtestAt = null;
  const note = document.getElementById('bt-note');
  if (note) note.textContent = '';
  if (lastPayload) buildChart(lastPayload);
}

/** A click on the chart: only the past can be replayed. */
function onChartClick(t) {
  const note = document.getElementById('bt-note');
  if (!lastPayload || !lastPayload.predict) return;
  if (t >= lastPayload.predict.now) {
    if (note) note.textContent = 'Click a point in the past – a replay needs what happened after it.';
    return;
  }
  runBacktestAt(t);
}

/* --- Load ---------------------------------------------------------------------------------------- */

function setRangePressed() {
  rangeTabs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === range)));
  forecastTabs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fc === fc)));
}

function chartShell() {
  chartCard.innerHTML = `
    <div class="chart-wrap"><canvas id="chart"></canvas></div>
    <div class="chart-legend">
      <span class="buy-c"><span class="swatch" style="background:var(--buy)"></span>Buy</span>
      <span class="sell-c"><span class="swatch" style="background:var(--sell)"></span>Sell</span>
      <span style="color:var(--accent)"><span class="swatch dashed"></span>Forecast</span>
      <span><span class="swatch" style="background:var(--line-strong)"></span>50% band</span>
      <span id="legend-compare" hidden><span class="swatch dashed"></span><span id="legend-compare-name"></span></span>
      <span><span class="swatch" style="background:var(--text-3)"></span>Bar range</span>
    </div>
    <p class="chart-hint">Zoom/pan with scroll, pinch, or drag · double-click to reset · tap any past point to replay.</p>
    <p class="bt-note" id="bt-note"></p>`;
}

/** The comparison model's forecast, or null when none is picked or it is the one already drawn. */
async function loadCompare() {
  if (!compareWith || compareWith === model) return null;
  try {
    const res = await callWorker(`/predict?item=${encodeURIComponent(itemId)}&range=${fc}&model=${compareWith}`, { compute: computeFor(compareWith) });
    return res.status === 200 ? res.body : null;
  } catch (err) {
    return null;
  }
}

async function loadChart() {
  if (!itemId) {
    renderErrorState(chartCard, 'item_not_found', { item: '(none given)' });
    return;
  }
  let historyRes;
  let predictRes;
  try {
    [historyRes, predictRes] = await Promise.all([
      callWorker(`/history?item=${encodeURIComponent(itemId)}&range=${range}`),
      callWorker(`/predict?item=${encodeURIComponent(itemId)}&range=${fc}&model=${model}`, { compute: computeFor(model) }),
    ]);
  } catch (err) {
    if (err instanceof WorkerUnreachableError) {
      renderErrorState(chartCard, 'unreachable');
      modelBody.innerHTML = '';
      return;
    }
    throw err;
  }

  // A missing prediction is not a missing page: the history still draws, and the model panel says
  // in plain words why there is no curve. CLAUDE.md rule 6.
  const predict = predictRes.status === 200 ? predictRes.body : null;
  const history = historyRes.status === 200 ? historyRes.body : null;
  const historyKind = history ? null : (classifyFailure(null, historyRes.body) || 'unknown');

  // Nor is missing history: /history now returns whatever part of the window is actually stored
  // (docs/CONTRACTS.md's coverage object) rather than refusing the whole request the moment the
  // window reaches back further than storage does. INSUFFICIENT_HISTORY only survives for the
  // genuinely empty case – zero stored bars anywhere in the window – where nothing but the
  // forecast can be drawn. A trimmed-but-nonempty series still charts, against the real time
  // axis, with the blank stretch on the left named rather than hidden or stretched to fill it.
  if (!history && !predict) {
    renderErrorState(chartCard, historyKind, { item: itemId, range });
    modelBody.innerHTML = `<p class="dim" style="margin:0">${esc(failureText(historyKind, { item: itemId, range }))}</p>`;
    eventsBody.innerHTML = '';
    return;
  }

  chartShell();
  if (!history) {
    const caveat = document.createElement('p');
    caveat.className = 'caveat';
    caveat.textContent = `${failureText(historyKind, { item: itemId, range })} Only the forecast is drawn – the line left of now is missing, not flat.`;
    chartCard.insertBefore(caveat, chartCard.firstChild);
  } else if (history.coverage && history.coverage.truncated) {
    // Real bars, just fewer than the range asks for – state where they begin instead of implying
    // the whole window is covered. CLAUDE.md rule 12: the time shown is the reader's local clock.
    const caveat = document.createElement('p');
    caveat.className = 'caveat';
    caveat.textContent = `Stored history for ${itemLabel(itemId)} begins ${formatLocalTime(history.coverage.from)} – the range before that is blank, not flat.`;
    chartCard.insertBefore(caveat, chartCard.firstChild);
  }
  lastPayload = { history: history || { bars: [] }, predict, compare: await loadCompare() };
  buildChart(lastPayload);

  if (predict) {
    renderModel(predict, history);
    renderEvents(predict);
  } else {
    const kind = classifyFailure(null, predictRes.body) || 'unknown';
    modelBody.innerHTML = `<p class="dim" style="margin:0">${esc(failureText(kind, { item: itemId, range: fc }))}</p>`;
    eventsBody.innerHTML = '<p class="dim" style="margin:0">Event marks come with the prediction, which is unavailable for this range.</p>';
  }
}

rangeTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    range = btn.dataset.range;
    view = null;
    backtestAt = null;
    setRangePressed();
    loadChart();
  });
});
forecastTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    fc = btn.dataset.fc;
    view = null;
    backtestAt = null;
    setRangePressed();
    refreshBacktestButtonLabel();
    loadChart();
  });
});
// Model choice refetches the forecast (and drops a replay made with the old one); the comparison
// line is fetched on its own and only redraws.
let userPickedModel = false;
const optionsToggle = document.getElementById('chart-options-toggle');
const syncOptionsBadge = () => {
  if (!optionsToggle) return;
  const label = modelName(model);
  optionsToggle.innerHTML = `Model: <span class="mono" style="color:var(--text)">${esc(label)}</span>${compareWith ? ' · compare' : ''}`;
};
const setModelPressed = () => {
  modelTabsEl.querySelectorAll('.tab').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.model === model)));
  syncOptionsBadge();
};
modelTabsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn || btn.dataset.model === model) return;
  userPickedModel = true;
  model = btn.dataset.model;
  backtestAt = null;
  setModelPressed();
  loadChart();
});

// The model list comes from the worker (GET /models), so a model published to R2 shows up here
// without a site change; the buttons in the HTML are the fallback until it answers.
async function loadModelChoices() {
  let body;
  try {
    const res = await callWorker('/models');
    if (res.status !== 200 || !Array.isArray(res.body?.models) || !res.body.models.length) return;
    body = res.body;
  } catch (err) {
    return;
  }
  const list = body.models;
  const short = (m) => (m.isDefault ? 'the default – ' : '') + (m.summary || '').split(/[.:]/)[0].toLowerCase();
  modelTabsEl.innerHTML = list.map((m) => `<button class="tab" data-model="${esc(m.id)}" type="button" aria-pressed="false" title="${esc(short(m))}">${esc(modelName(m.id))}</button>`).join('');
  compareSelect.innerHTML = '<option value="">None</option>' + list.map((m) => `<option value="${esc(m.id)}">${esc(modelName(m.id))}</option>`).join('');
  compareSelect.value = list.some((m) => m.id === compareWith) ? compareWith : '';
  if (!userPickedModel && body.default && body.default !== model) {
    model = body.default;
    loadChart();
  } else if (!list.some((m) => m.id === model) && body.default) {
    model = body.default;
    loadChart();
  }
  setModelPressed();
}
syncOptionsBadge();
loadModelChoices();
compareSelect.addEventListener('change', async () => {
  compareWith = compareSelect.value;
  syncOptionsBadge();
  if (!lastPayload) return;
  lastPayload.compare = await loadCompare();
  buildChart(lastPayload);
  if (backtestAt) runBacktestAt(backtestAt.from);
});

// Smooth or jittery forecast line: a redraw of what is already loaded, remembered for next time.
const setLinePressed = () => lineTabs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.line === lineMode)));
setLinePressed();
lineTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    lineMode = btn.dataset.line;
    try { localStorage.setItem(LINE_KEY, lineMode); } catch (err) { /* no persistence available */ }
    setLinePressed();
    if (lastPayload) buildChart(lastPayload);
  });
});

// A canvas reads CSS variables at draw time, so it cannot re-theme the way the DOM does – repaint
// from the payload already in hand rather than refetching.
window.LucrumTheme.onChange(() => { if (lastPayload) buildChart(lastPayload); });

// Matches the pattern in shell.js's mountStatusStrip and calendar.js: reads whichever ticker is
// current at unload time rather than a snapshot, so a range change earlier in the session (which
// swaps nowTicker for a fresh one) cannot leave the old interval running past pagehide.
window.addEventListener('pagehide', () => { if (nowTicker) clearInterval(nowTicker); });

/* --- Order book microstructure (GET /item/:id) ---------------------------------------------------
   Top-10 imbalance, whale wall concentration warning, and 10M-coin instant slippage – all 24
   features computed by worker/src/quant/bookFeatures.js (parity with tools/cofl/book_features.py). */

function fmtBps(bps) {
  if (bps === null || bps === undefined || Number.isNaN(bps)) return '–';
  return `${bps.toFixed(1)} bps (${(bps / 100).toFixed(2)}%)`;
}

function fmtSignedRatio(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  const s = (v * 100).toFixed(1);
  if (Number(s) === 0) return '0.0%';
  return `${v > 0 ? '+' : ''}${s}%`;
}

function fmtNum(v, dp = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  return v.toFixed(dp);
}

function renderMicrostructure(body) {
  if (!microstructureBody) return;
  const f = body?.bookFeatures || {};
  const m = body?.microstructure || {};
  const book = body?.book || { bids: [], asks: [] };

  if (!m.hasBook || f.has_book !== 1) {
    microstructureBody.innerHTML = '<p class="dim" style="margin:0">No live top-10 order book snapshot is available for this item yet.</p>';
    return;
  }

  const imbL10 = Number.isFinite(f.imb_l10) ? f.imb_l10 : 0;
  const bidShare = Math.max(0, Math.min(100, Math.round(((imbL10 + 1) / 2) * 100)));
  const askShare = 100 - bidShare;
  const imbClass = imbL10 > 0.05 ? 'buy-c' : imbL10 < -0.05 ? 'sell-c' : '';

  let wallBanner = '';
  if (m.whaleWallLevel === 'high' || m.whaleWallLevel === 'elevated') {
    const askTxt = f.ask_wall_ratio != null ? `${formatPct(f.ask_wall_ratio, 0)} on asks` : '';
    const bidTxt = f.bid_wall_ratio != null ? `${formatPct(f.bid_wall_ratio, 0)} on bids` : '';
    const sideDesc = m.whaleWallSide === 'both'
      ? `both sides (${bidTxt}, ${askTxt})`
      : m.whaleWallSide === 'ask'
        ? `sell offers (${askTxt} on a single level – heavy resting supply may cap upside)`
        : `buy orders (${bidTxt} on a single level – large resting demand supporting bid)`;
    const label = m.whaleWallLevel === 'high' ? 'High whale-wall concentration' : 'Elevated whale-wall concentration';
    wallBanner = `<p class="caveat micro-wall-warn">${esc(label)}: ${esc(sideDesc)}.</p>`;
  }

  const buyImpactText = m.thinBuy10m
    ? 'Thin book (<25% fillable)'
    : fmtBps(f.impact_buy_10m_bps);
  const sellImpactText = m.thinSell10m
    ? 'Thin book (<25% fillable)'
    : fmtBps(f.impact_sell_10m_bps);

  const extraFields = [
    ['Mid price', formatCoins(f.mid_price)],
    ['Spread', fmtBps(f.spread_bps)],
    ['Microprice skew', fmtSignedRatio(f.microprice_skew)],
    ['Imbalance L1 / L3 / L5', `${fmtSignedRatio(f.imb_l1)} / ${fmtSignedRatio(f.imb_l3)} / ${fmtSignedRatio(f.imb_l5)}`],
    ['Weighted L10 imbalance', fmtSignedRatio(f.imb_w10)],
    ['Order-count imbalance', fmtSignedRatio(f.imb_orders_l10)],
    ['Depth imbalance (1% / 5%)', `${fmtSignedRatio(f.depth_imb_1pct)} / ${fmtSignedRatio(f.depth_imb_5pct)}`],
    ['Log depth 1% (bid / ask)', `${fmtNum(f.log_bid_d1)} / ${fmtNum(f.log_ask_d1)}`],
    ['Log depth 5% (bid / ask)', `${fmtNum(f.log_bid_d5)} / ${fmtNum(f.log_ask_d5)}`],
    ['L1–L2 gap (bid / ask)', `${fmtBps(f.bid_gap_l1_l2_bps)} / ${fmtBps(f.ask_gap_l1_l2_bps)}`],
    ['Book slope (bid / ask)', `${fmtBps(f.bid_slope_bps)} / ${fmtBps(f.ask_slope_bps)}`],
    ['Snapshot time', formatLocalTime(body.lastUpdated)],
  ].map(([l, v]) => `<div><span class="label">${esc(l)}</span><span class="value num">${esc(v)}</span></div>`).join('');

  const ladderRows = Array.from({ length: Math.max(book.bids.length, book.asks.length) }, (_, i) => {
    const b = book.bids[i];
    const a = book.asks[i];
    return `
      <tr>
        <td class="num dim">${i + 1}</td>
        <td class="num buy-c">${b ? formatCoins(b[0]) : '–'}</td>
        <td class="num">${b ? formatInt(b[1]) : '–'}</td>
        <td class="num dim">${b ? formatInt(b[2]) : '–'}</td>
        <td class="num sell-c">${a ? formatCoins(a[0]) : '–'}</td>
        <td class="num">${a ? formatInt(a[1]) : '–'}</td>
        <td class="num dim">${a ? formatInt(a[2]) : '–'}</td>
      </tr>`;
  }).join('');

  microstructureBody.innerHTML = `
    ${wallBanner}
    <div class="micro-grid">
      <div class="stat">
        <span class="label">Top-10 imbalance</span>
        <span class="value lg num ${imbClass}">${esc(fmtSignedRatio(f.imb_l10))}</span>
        <div class="micro-bar" aria-label="Bid share ${bidShare}% vs ask share ${askShare}%">
          <div class="micro-bar-bid" style="width:${bidShare}%"></div>
          <div class="micro-bar-ask" style="width:${askShare}%"></div>
        </div>
        <p class="note">weighted ${esc(fmtSignedRatio(f.imb_w10))} · L1 ${esc(fmtSignedRatio(f.imb_l1))} · microprice ${esc(fmtSignedRatio(f.microprice_skew))}</p>
      </div>
      <div class="stat">
        <span class="label">Whale wall ratio</span>
        <span class="value lg num ${m.whaleWallLevel === 'high' ? 'neg' : m.whaleWallLevel === 'elevated' ? 'sell-c' : ''}">${esc(m.whaleWallRatio != null ? formatPct(m.whaleWallRatio, 0) : '–')}</span>
        <p class="note">bid max ${esc(formatPct(f.bid_wall_ratio, 0))} · ask max ${esc(formatPct(f.ask_wall_ratio, 0))}</p>
      </div>
      <div class="stat">
        <span class="label">10M instant buy slippage</span>
        <span class="value num ${m.thinBuy10m ? 'dim' : 'sell-c'}">${esc(buyImpactText)}</span>
        <p class="note">walking top-10 sell offers</p>
      </div>
      <div class="stat">
        <span class="label">10M instant sell slippage</span>
        <span class="value num ${m.thinSell10m ? 'dim' : 'buy-c'}">${esc(sellImpactText)}</span>
        <p class="note">walking top-10 buy orders</p>
      </div>
    </div>
    <details class="micro-details">
      <summary>All 24 features &amp; top-10 book ladder</summary>
      <div class="detail-grid" style="margin-top:0.75rem">${extraFields}</div>
      ${ladderRows ? `
        <div class="table-wrap" style="margin-top:0.85rem"><div class="table-scroll">
          <table class="ledger book-ladder">
            <thead><tr>
              <th class="num">#</th>
              <th class="num">Bid price</th><th class="num">Bid qty</th><th class="num">Orders</th>
              <th class="num">Ask price</th><th class="num">Ask qty</th><th class="num">Orders</th>
            </tr></thead>
            <tbody>${ladderRows}</tbody>
          </table>
        </div></div>` : ''}
    </details>`;
}

async function loadItemMicrostructure() {
  if (!itemId || !microstructureBody) return;
  try {
    const { status, body } = await callWorker(`/item/${encodeURIComponent(itemId)}`);
    if (status !== 200) {
      microstructureBody.innerHTML = `<p class="dim" style="margin:0">${esc(failureText(classifyFailure(null, body) || 'unknown', { item: itemId }))}</p>`;
      return;
    }
    renderMicrostructure(body);
  } catch (err) {
    microstructureBody.innerHTML = `<p class="dim" style="margin:0">${esc(failureText(err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown'))}</p>`;
  }
}

setRangePressed();
wireBacktest();
refreshBacktestButtonLabel(); // the static HTML label names 1d/24h; correct it to the default range
loadChart();
renderItemSignals();
loadItemMicrostructure();
loadSnapshot().then(renderQuote).catch(() => {
  quoteStrip.innerHTML = `<p class="dim" style="grid-column:1/-1;margin:0">${esc(failureText('unreachable'))}</p>`;
});
