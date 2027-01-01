// Overview – the first screen. Real state only: the best-scoring signal the worker currently has,
// the rest of the leaderboard, the busiest products, and where to go next. No marketing copy
// standing in for data (docs/BRAND.md's copy register).
import { callWorker } from './api.js';
import { classifyFailure, failureText } from './errors.js';
import { loadSnapshot } from './catalog.js';
import { mountStatusStrip, itemHref, startAgeTicker } from './shell.js';
import { mountLaunchShowcase } from './launch.js';
import {
  formatCoins, formatCompact, formatInt, formatPct, formatPctSigned, formatAge,
  formatFillMinutes, formatHoldDays, methodLabel, itemLabel, esc, signClass,
} from './format.js';

const TYPES = ['position', 'spread', 'craft', 'event'];
const heroSlot = document.getElementById('hero-slot');
const topSlot = document.getElementById('top-slot');
const moversSlot = document.getElementById('movers-slot');
const moversAllLink = document.getElementById('movers-all-link');

const strip = mountStatusStrip(document.getElementById('status-strip'));
mountLaunchShowcase();

/* --- Signals ---------------------------------------------------------------------------------- */

async function loadSignals() {
  const out = { all: [], meta: null, failures: {} };
  await Promise.all(TYPES.map(async (type) => {
    try {
      const { status, body } = await callWorker(`/signals?type=${type}&limit=10`);
      if (status === 200) {
        out.all.push(...(body.signals || []));
        if (!out.meta || body.generatedAt > out.meta.generatedAt) out.meta = body;
      } else {
        out.failures[type] = classifyFailure(null, body) || 'unknown';
      }
    } catch (err) {
      out.failures[type] = 'unreachable';
    }
  }));
  out.all.sort((a, b) => b.score - a.score);
  return out;
}

function renderHero(best) {
  if (!best) {
    heroSlot.innerHTML = `<p class="empty-state">${esc(failureText('upstream_unavailable', { what: 'Signal scoring' }))}</p>`;
    return;
  }
  heroSlot.innerHTML = `
    <section class="hero-signal">
      <div class="hero-top">
        <div>
          <span class="label">Top opportunity right now</span>
          <h2 style="margin-top:0.2rem"><a href="${itemHref(best.item)}">${esc(itemLabel(best.item))}</a></h2>
        </div>
        <div class="tabs">
          <span class="type-badge">${esc(best.type)}</span>
          ${best.direction ? `<span class="type-badge ${esc(best.direction)}">${esc(best.direction)}</span>` : ''}
        </div>
      </div>
      <p class="thesis">${esc(best.thesis || best.why)}</p>
      <div class="hero-figures">
        <div class="stat"><span class="label">Score</span><span class="value lg accent">${best.score.toFixed(2)}</span></div>
        <div class="stat"><span class="label">Net / unit</span><span class="value lg ${signClass(best.netPerUnit)}">${formatCoins(best.netPerUnit)}</span></div>
        <div class="stat"><span class="label">Margin</span><span class="value lg ${signClass(best.marginPct)}">${formatPctSigned(best.marginPct)}</span></div>
        <div class="stat"><span class="label">Entry</span><span class="value buy-c">${formatCoins(best.entry.price)}</span><p class="note">${esc(methodLabel(best.entry.method))} · ${esc(formatFillMinutes(best.entry.estFillMinutes))}</p></div>
        <div class="stat"><span class="label">Exit</span><span class="value sell-c">${formatCoins(best.exit.price)}</span><p class="note">${esc(methodLabel(best.exit.method))} · ${esc(formatFillMinutes(best.exit.estFillMinutes))}</p></div>
        <div class="stat"><span class="label">${best.holdDays ? 'Hold' : 'Suggested qty'}</span><span class="value">${best.holdDays ? esc(formatHoldDays(best.holdDays)) : formatInt(best.suggestedQty)}</span></div>
      </div>
    </section>`;
}

function renderTop(signals, failures) {
  const rows = signals.slice(1, 6);
  const failed = Object.keys(failures);
  const note = failed.length
    ? `<p class="dimmer" style="font-size:0.74rem;margin-top:0.5rem">Pending pass: ${esc(failed.join(', '))}.</p>`
    : '';
  if (!rows.length) {
    topSlot.innerHTML = `<p class="empty-state">Nothing else clears the scoring threshold right now.</p>${note}`;
    return;
  }
  topSlot.innerHTML = `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger">
      <thead><tr>
        <th>Item</th><th class="num">Net / unit</th>
        <th class="num">Margin</th><th class="num">Score</th>
      </tr></thead>
      <tbody>${rows.map((s) => `
        <tr>
          <td class="key">
            <a href="${itemHref(s.item)}" title="${esc(s.item)}">${esc(itemLabel(s.item))}</a>
            <span class="row-flag">${esc(s.type)}</span>
            <span class="why-line why-clamp" title="${esc(s.why)}">${esc(s.why)}</span>
          </td>
          <td class="num ${signClass(s.netPerUnit)}">${formatCoins(s.netPerUnit)}</td>
          <td class="num ${signClass(s.marginPct)}">${formatPctSigned(s.marginPct)}</td>
          <td class="num strong">${s.score.toFixed(2)}</td>
        </tr>`).join('')}
      </tbody>
    </table></div></div>
    ${note}`;
}

/* --- Market ------------------------------------------------------------------------------------ */

function fmtSpreadClean(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  if (Math.abs(v) >= 5) return `${v > 0 ? '>' : '<-'}500%`;
  return formatPctSigned(v, 1);
}

function renderMarket(snap) {
  const products = snap.products || {};
  const ids = Object.keys(products);
  strip.update({ taxRate: snap.taxRate, mayor: snap.mayor });
  if (moversAllLink) moversAllLink.textContent = `Browse all ${formatInt(ids.length)} →`;

  const movers = ids
    .map((id) => ({ id, ...products[id] }))
    .sort((a, b) => (b.sellMovingWeek || 0) - (a.sellMovingWeek || 0))
    .slice(0, 5);

  moversSlot.innerHTML = `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger">
      <thead><tr>
        <th>Item</th><th class="num">Buy</th><th class="num">Sell</th>
        <th class="num col-md">Spread</th><th class="num">Sold / wk</th>
      </tr></thead>
      <tbody>${movers.map((p) => `
        <tr>
          <td class="key"><a href="${itemHref(p.id)}" title="${esc(p.id)}">${esc(itemLabel(p.id))}</a></td>
          <td class="num buy-c">${formatCoins(p.instantBuy)}</td>
          <td class="num sell-c">${formatCoins(p.instantSell)}</td>
          <td class="num col-md ${signClass(p.spreadPct)}" title="${esc(formatPctSigned(p.spreadPct, 2))}">${fmtSpreadClean(p.spreadPct)}</td>
          <td class="num">${formatCompact(p.sellMovingWeek)}</td>
        </tr>`).join('')}
      </tbody>
    </table></div></div>`;
}

/* --- Init --------------------------------------------------------------------------------------- */

loadSignals().then(({ all, meta, failures }) => {
  if (meta) strip.update({ taxRate: meta.taxRate, generatedAt: meta.generatedAt });
  renderHero(all[0]);
  renderTop(all, failures);
});

loadSnapshot().then((snap) => {
  renderMarket(snap);
  const bzEl = document.getElementById('tele-bz-count');
  const mEl = document.getElementById('tele-mayor');
  const tEl = document.getElementById('tele-tax');
  if (bzEl) bzEl.textContent = formatInt(Object.keys(snap.products || {}).length);
  if (mEl) mEl.textContent = snap.mayor && snap.mayor.name ? snap.mayor.name : 'Base';
  if (tEl) tEl.textContent = `Bazaar tax ${formatPct(snap.taxRate, 2)}`;
}).catch(() => {
  moversSlot.innerHTML = `<p class="error-state">${esc(failureText('unreachable'))}</p>`;
});

// Load live AH scan stats; if /ah/status lacks a live count, fall back to /ah/flips stats.
Promise.allSettled([callWorker('/ah/status'), callWorker('/ah/flips?limit=1')]).then(([stRes, flRes]) => {
  const ahEl = document.getElementById('tele-ah-count');
  const subEl = document.getElementById('tele-ah-sub');
  const st = stRes.status === 'fulfilled' && stRes.value.status === 200 ? stRes.value.body : null;
  const fl = flRes.status === 'fulfilled' && flRes.value.status === 200 ? flRes.value.body : null;
  const liveCount = st?.latestLive?.auctionsCount || fl?.stats?.binAuctions || st?.totals?.uniqueRawArchived || 0;
  const pages = st?.latestLive?.pagesFetched || fl?.pagesScanned || 0;
  const totalPages = st?.latestLive?.totalPages || fl?.totalPages || 0;
  if (ahEl && liveCount > 0) ahEl.textContent = formatInt(liveCount);
  if (subEl && totalPages > 0) {
    subEl.textContent = `${formatInt(pages)}/${formatInt(totalPages)} pages · 5m scan`;
  }
});
