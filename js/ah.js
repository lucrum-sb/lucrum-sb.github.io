// AH Arbitrage – GET /ah/flips. Pure-math live BIN upgrade & craft-cost arbitrage scanner.
// Zero market logic in the browser (CLAUDE.md rule 2): renders worker-computed net profits,
// AH fees, and expandable Bazaar component breakdowns with live local timestamps (rule 12).
import { callWorker, WorkerUnreachableError } from './api.js';
import { renderErrorState, classifyFailure } from './errors.js';
import { mountStatusStrip, itemHref } from './shell.js';
import {
  formatCoins, formatCompact, formatInt, formatPct, formatAge, formatLocalShort, itemLabel, esc,
} from './format.js';
import { parseCoins } from './settings.js';
import { mountAhFactory } from './ahSchematic.js';

const slot = document.getElementById('ah-slot');
const kindTabs = document.querySelectorAll('#ah-kind-tabs .tab');
const categoryEl = document.getElementById('ah-category');
const minNetEl = document.getElementById('ah-min-net');
const maxCostEl = document.getElementById('ah-max-cost');
const searchEl = document.getElementById('ah-search');
const sortEl = document.getElementById('ah-sort');
const refreshBtn = document.getElementById('ah-refresh');
const sweepAnimBtn = document.getElementById('ah-sweep-anim-btn');

const factory = mountAhFactory();
let currentKind = 'all';
let ageTicker = null;

function startAgeTicker() {
  if (ageTicker) clearInterval(ageTicker);
  ageTicker = setInterval(() => {
    const now = Date.now();
    document.querySelectorAll('[data-live-ts]').forEach((el) => {
      const ts = Number(el.dataset.liveTs);
      if (ts > 0) el.textContent = formatAge(ts, now);
    });
  }, 5_000);
}

function renderBreakdown(flip) {
  const rows = (flip.components || []).map((c) => {
    const labelHtml = c.isBazaar && c.id
      ? `<a href="${itemHref(c.id)}">${esc(c.label || itemLabel(c.id))}</a>`
      : esc(c.label || c.id || 'Component');
    return `
      <tr>
        <td class="key">${labelHtml} <span class="type-badge">${esc(c.source || 'bz')}</span></td>
        <td class="num">${formatInt(c.qty)}</td>
        <td class="num">${formatCoins(c.unitCost)}</td>
        <td class="num">${formatCompact(c.totalCost)}</td>
      </tr>`;
  }).join('');

  return `
    <details class="micro-details" style="margin-top:0.35rem;padding-top:0.35rem;border-top:none">
      <summary>Breakdown (${formatInt((flip.components || []).length)} parts · fees ${formatCompact(flip.fees?.totalFees)})</summary>
      <div class="table-wrap" style="margin-top:0.45rem"><div class="table-scroll">
        <table class="ledger book-ladder">
          <thead><tr><th>Component</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Total</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div></div>
      <p class="dimmer" style="font-size:0.74rem;margin:0.45rem 0 0">
        AH listing fee: ${formatCompact(flip.fees?.creationFee)} · Duration fee: ${formatCoins(flip.fees?.durationFee)} ·
        Claim tax: ${formatCompact(flip.fees?.claimTax)} · Net proceeds: ${formatCompact(flip.fees?.netProceeds)}
        ${flip.auctionUuid ? ` · Auction: <code>/viewauction ${esc(flip.auctionUuid)}</code>` : ''}
      </p>
    </details>`;
}

function renderFlips(data) {
  const st = data.stats || {};
  const derpy = Array.isArray(data.mayor?.perks) && data.mayor.perks.includes('QUAD_TAXES');
  const head = `
    <div class="card card-tight" style="margin-bottom:1rem">
      <div class="hero-figures">
        <div class="stat"><span class="label">Flips matched</span><span class="value lg accent">${formatInt(data.totalMatched)}</span><p class="note">${formatInt(st.upgradeFlips)} upgrade · ${formatInt(st.craftFlips)} craft</p></div>
        <div class="stat"><span class="label">BINs scanned</span><span class="value lg">${formatInt(st.binAuctions)}</span><p class="note">${formatInt(data.pagesScanned)} / ${formatInt(data.totalPages)} live pages${data.fullSweep ? ' · full AH' : ''}</p></div>
        <div class="stat"><span class="label">Outliers filtered</span><span class="value lg">${formatInt(st.rejectedOutliers)}</span><p class="note">manipulation &amp; thin-book guard</p></div>
        <div class="stat"><span class="label">Scan freshness</span><span class="value lg" data-live-ts="${data.scannedAt}">${esc(formatAge(data.scannedAt))}</span><p class="note">${esc(formatLocalShort(data.scannedAt))}${data.stale ? ' · stale cache' : ''}</p></div>
      </div>
      ${derpy ? '<p class="caveat" style="margin:0.6rem 0 0">Derpy QUAD_TAXES active – 4% AH claim tax applied on sales over 1M coins.</p>' : ''}
    </div>`;

  factory.setFlips(data.flips || []);

  if (!data.flips || !data.flips.length) {
    slot.innerHTML = `${head}<p class="empty-state">No AH arbitrage flips match these filters right now.</p>`;
    startAgeTicker();
    return;
  }

  const rows = data.flips.map((f, idx) => {
    const kindLabel = f.kind === 'craft_to_ah' ? 'craft' : 'upgrade';
    const inspectBtn = ` <button class="btn-link" type="button" data-inspect-flip="${idx}" style="font-size:0.72rem;margin-left:0.35rem">Inspect</button>`;
    const copyBtn = f.auctionUuid
      ? ` <button class="btn-link" type="button" data-copy-auc="${esc(f.auctionUuid)}" style="font-size:0.72rem;margin-left:0.35rem">Copy /viewauction</button>`
      : '';
    return `
      <tr>
        <td class="key">
          <span>${esc(f.itemName || f.itemTag)}</span>${inspectBtn}${copyBtn}
          <span class="why-line">
            <span class="type-badge">${esc(kindLabel)}</span>
            <span class="type-badge">${esc(f.category || 'misc')}</span>
            <span>${esc(f.summary || '')}</span>
            ${f.auctionEnd ? ` · ends <span data-live-ts="${f.auctionEnd}">${esc(formatAge(f.auctionEnd))}</span>` : ''}
          </span>
          ${renderBreakdown(f)}
        </td>
        <td class="num">${formatCompact(f.buyCost)}<span class="why-line">base ${formatCompact(f.baseBinPrice)}</span></td>
        <td class="num sell-c">${formatCompact(f.targetSellPrice)}<span class="why-line">after ${formatCompact(f.fees?.totalFees)} fees</span></td>
        <td class="num strong pos">+${formatCompact(f.netProfit)}</td>
        <td class="num pos">${formatPct(f.netRoi, 1)}</td>
        <td class="num">${formatInt(f.listingsCount)}<span class="why-line">${formatPct(f.bzBackedShare, 0)} BZ</span></td>
      </tr>`;
  }).join('');

  slot.innerHTML = `
    ${head}
    <div class="table-wrap"><div class="table-scroll">
      <table class="ledger">
        <thead><tr>
          <th>Item &amp; component breakdown</th>
          <th class="num">Buy / craft cost</th>
          <th class="num">Target BIN</th>
          <th class="num">Net profit</th>
          <th class="num">Net ROI</th>
          <th class="num">Listings</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div></div>`;
  startAgeTicker();
}

async function load() {
  const qs = new URLSearchParams({
    kind: currentKind,
    category: categoryEl.value,
    sort: sortEl.value,
  });
  const minNet = parseCoins(minNetEl.value);
  if (minNet) qs.set('minNet', String(minNet));
  const maxCost = parseCoins(maxCostEl.value);
  if (maxCost) qs.set('maxCost', String(maxCost));
  if (searchEl.value.trim()) qs.set('q', searchEl.value.trim());

  slot.innerHTML = '<p class="loading-state">Scanning live BIN auctions&hellip;</p>';
  try {
    const { status, body } = await callWorker(`/ah/flips?${qs.toString()}`);
    if (status !== 200) {
      renderErrorState(slot, classifyFailure(null, body) || 'unknown', { what: 'The AH scanner' });
      return;
    }
    renderFlips(body);
  } catch (err) {
    renderErrorState(slot, err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown', { what: 'The AH scanner' });
  }
}

kindTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    currentKind = btn.dataset.kind || 'all';
    kindTabs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === currentKind)));
    load();
  });
});

[categoryEl, minNetEl, maxCostEl, searchEl, sortEl].forEach((el) => {
  el.addEventListener('change', load);
});
refreshBtn.addEventListener('click', () => {
  factory.animateSweep();
  load();
  loadAhStatus();
});
if (sweepAnimBtn) sweepAnimBtn.addEventListener('click', () => factory.animateSweep());

slot.addEventListener('click', (e) => {
  const inspect = e.target.closest('[data-inspect-flip]');
  if (inspect) {
    factory.selectFlip(Number(inspect.dataset.inspectFlip));
    return;
  }
  const btn = e.target.closest('[data-copy-auc]');
  if (!btn) return;
  const cmd = `/viewauction ${btn.dataset.copyAuc}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(cmd).then(() => {
      const orig = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = orig; }, 1400);
    }).catch(() => {});
  }
});
window.addEventListener('pagehide', () => { if (ageTicker) clearInterval(ageTicker); });

async function loadAhStatus() {
  try {
    const { status, body } = await callWorker('/ah/status');
    if (status === 200 && body) factory.setStatus(body);
  } catch {}
}

mountStatusStrip(document.getElementById('status-strip'));
load();
loadAhStatus();
