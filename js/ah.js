// Auction House Flips – GET /ah/flips + GET /ah/status.
// Live-as-you-type filtering, one-click budget/profit presets, automatic 60s refresh while visible,
// and direct schematic inspection.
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
const presetBtns = document.querySelectorAll('#ah-quick-filters [data-preset]');

const pageSize = () => (window.innerWidth <= 720 ? 15 : 30);

const factory = mountAhFactory();
let currentKind = 'all';
let lastData = null;
let shown = pageSize();
let ageTicker = null;
let autoRefreshTimer = null;
let debounceTimer = null;

/** Strips Minecraft color codes and Private Use Area icon glyphs that render as empty boxes,
 * and turns raw snake_case / UPPER_SNAKE_CASE part names into readable title case. */
function cleanAhText(raw) {
  let cleaned = String(raw || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  cleaned = cleaned.replace(/\b[A-Z0-9]+(?:_[A-Z0-9]+)+\b/g, (tok) => itemLabel(tok));
  if (/^[a-z][a-z0-9_ ]*(?:\s+\d+)?$/.test(cleaned)) {
    return cleaned.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return cleaned;
}

function openInspector() {
  const panel = document.getElementById('ah-factory-panel');
  const toggle = document.getElementById('ah-inspector-toggle');
  if (panel && panel.hidden) {
    panel.hidden = false;
    if (toggle) toggle.setAttribute('aria-expanded', 'true');
  }
}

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
    const label = cleanAhText(c.label || c.id || 'Part');
    const labelHtml = c.isBazaar && c.id
      ? `<a href="${itemHref(c.id)}">${esc(label)}</a>`
      : esc(label);
    return `
      <tr>
        <td class="key">${labelHtml} <span class="row-flag">${esc(c.isBazaar ? 'Bazaar' : 'Auction')}</span></td>
        <td class="num">${formatInt(c.qty)}</td>
        <td class="num">${formatCoins(c.unitCost)}</td>
        <td class="num">${formatCompact(c.totalCost)}</td>
      </tr>`;
  }).join('');

  return `
    <div class="table-wrap"><div class="table-scroll">
      <table class="ledger book-ladder">
        <thead><tr><th>Part</th><th class="num">Qty</th><th class="num">Each</th><th class="num">Total</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div></div>
    <p class="dimmer mono" style="font-size:0.72rem;margin:0.55rem 0 0">
      Listing fee ${formatCompact(flip.fees?.creationFee)} · Claim tax ${formatCompact(flip.fees?.claimTax)} · Net proceeds ${formatCompact(flip.fees?.netProceeds)}
      ${flip.auctionUuid ? ` · <code>/viewauction ${esc(flip.auctionUuid)}</code>` : ''}
    </p>`;
}

function renderFlips(data, { resetShown = true } = {}) {
  lastData = data;
  if (resetShown) shown = pageSize();
  const st = data.stats || {};
  const derpy = Array.isArray(data.mayor?.perks) && data.mayor.perks.includes('QUAD_TAXES');
  const head = `
    <div class="card card-tight" style="margin-bottom:0.9rem">
      <div class="hero-figures" style="margin-top:0;padding-top:0;border-top:none">
        <div class="stat"><span class="label">Flips found</span><span class="value lg accent">${formatInt(data.totalMatched)}</span><p class="note">${formatInt(st.upgradeFlips)} upgrades · ${formatInt(st.craftFlips)} crafts</p></div>
        <div class="stat"><span class="label">Auctions scanned</span><span class="value lg">${formatInt(st.binAuctions)}</span><p class="note">${formatInt(data.pagesScanned)} / ${formatInt(data.totalPages)} pages · 5m scan</p></div>
        <div class="stat"><span class="label">Filtered out</span><span class="value lg">${formatInt(st.rejectedOutliers)}</span><p class="note">outliers &amp; thin items skipped</p></div>
        <div class="stat"><span class="label">Updated</span><span class="value lg" data-live-ts="${data.scannedAt}">${esc(formatAge(data.scannedAt))}</span><p class="note">${esc(formatLocalShort(data.scannedAt))}${data.stale ? ' · cached' : ''}</p></div>
      </div>
      ${derpy ? '<p class="caveat" style="margin:0.6rem 0 0">Derpy tax is active – higher AH fees are already included in profit.</p>' : ''}
    </div>`;

  const allFlips = data.flips || [];
  factory.setFlips(allFlips);

  if (!allFlips.length) {
    slot.innerHTML = `${head}<p class="empty-state">No flips match these filters right now.</p>`;
    startAgeTicker();
    return;
  }

  const visible = allFlips.slice(0, shown);
  const rows = visible.map((f, idx) => {
    const kindLabel = f.kind === 'craft_to_ah' ? 'craft' : 'upgrade';
    const name = cleanAhText(f.itemName || f.itemTag);
    const summary = cleanAhText(f.summary || '');
    return `
      <tr>
        <td class="expand-cell"><button class="expand-btn" type="button" aria-expanded="false" aria-controls="ahd${idx}" aria-label="Show parts breakdown">&#9656;</button></td>
        <td class="key">
          <div style="display:flex;align-items:baseline;justify-content:space-between;gap:0.5rem;flex-wrap:wrap">
            <span>${esc(name)}</span>
            <span class="pick-actions">
              <button class="btn-link" type="button" data-inspect-flip="${idx}">Inspect</button>
              ${f.auctionUuid ? `<button class="btn-link" type="button" data-copy-auc="${esc(f.auctionUuid)}">Copy</button>` : ''}
            </span>
          </div>
          <span class="why-line why-clamp" title="${esc(summary)}">
            <span class="type-badge">${esc(kindLabel)}</span>
            <span class="type-badge">${esc(f.category || 'misc')}</span>
            ${summary ? `<span>${esc(summary)}</span>` : ''}
            ${f.auctionEnd ? ` · ends <span data-live-ts="${f.auctionEnd}">${esc(formatAge(f.auctionEnd))}</span>` : ''}
          </span>
        </td>
        <td class="num">${formatCompact(f.buyCost)}<span class="why-line">base ${formatCompact(f.baseBinPrice)}</span></td>
        <td class="num sell-c">${formatCompact(f.targetSellPrice)}<span class="why-line">fees ${formatCompact(f.fees?.totalFees)}</span></td>
        <td class="num strong pos">+${formatCompact(f.netProfit)}</td>
        <td class="num pos">${formatPct(f.netRoi, 1)}</td>
        <td class="num col-md">${formatInt(f.listingsCount)}<span class="why-line">${formatPct(f.bzBackedShare, 0)} BZ</span></td>
      </tr>
      <tr class="detail-row" id="ahd${idx}" hidden><td colspan="7">${renderBreakdown(f)}</td></tr>`;
  }).join('');

  const step = pageSize();
  slot.innerHTML = `
    ${head}
    <div class="table-wrap"><div class="table-scroll">
      <table class="ledger">
        <thead><tr>
          <th style="width:1.8rem"></th>
          <th>Item</th>
          <th class="num">Cost</th>
          <th class="num">Sell price</th>
          <th class="num">Profit</th>
          <th class="num">Return</th>
          <th class="num col-md">Listings</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div></div>
    ${allFlips.length > shown ? `<div class="load-more"><button class="btn" id="ah-more-btn" type="button">Show ${formatInt(Math.min(step, allFlips.length - shown))} more</button></div>` : ''}`;

  slot.querySelectorAll('.expand-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      document.getElementById(btn.getAttribute('aria-controls')).hidden = open;
    });
  });

  const moreBtn = document.getElementById('ah-more-btn');
  if (moreBtn) {
    moreBtn.addEventListener('click', () => {
      shown += step;
      renderFlips(lastData, { resetShown: false });
    });
  }
  startAgeTicker();
}

async function load({ silent = false } = {}) {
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

  if (!silent) slot.innerHTML = '<p class="loading-state">Scanning live auctions&hellip;</p>';
  try {
    const { status, body } = await callWorker(`/ah/flips?${qs.toString()}`);
    if (status !== 200) {
      if (!silent) renderErrorState(slot, classifyFailure(null, body) || 'unknown', { what: 'Auction House flips' });
      return;
    }
    renderFlips(body, { resetShown: !silent });
  } catch (err) {
    if (!silent) {
      renderErrorState(slot, err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown', { what: 'Auction House flips' });
    }
  }
}

function scheduleLoad() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => load(), 240);
}

kindTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    currentKind = btn.dataset.kind || 'all';
    kindTabs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === currentKind)));
    load();
  });
});

[categoryEl, sortEl].forEach((el) => el.addEventListener('change', () => load()));
[minNetEl, maxCostEl, searchEl].forEach((el) => el.addEventListener('input', () => {
  presetBtns.forEach((b) => b.classList.remove('is-active'));
  scheduleLoad();
}));

presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    presetBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
    const p = btn.dataset.preset;
    minNetEl.value = '';
    maxCostEl.value = '';
    if (p === 'under25m') maxCostEl.value = '25m';
    else if (p === 'under100m') maxCostEl.value = '100m';
    else if (p === 'profit1m') minNetEl.value = '1m';
    else if (p === 'profit5m') minNetEl.value = '5m';
    load();
  });
});

slot.addEventListener('click', (e) => {
  const inspect = e.target.closest('[data-inspect-flip]');
  if (inspect) {
    openInspector();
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

autoRefreshTimer = setInterval(() => {
  if (document.hidden) return;
  load({ silent: true });
}, 60_000);

window.addEventListener('pagehide', () => {
  if (ageTicker) clearInterval(ageTicker);
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  clearTimeout(debounceTimer);
});

mountStatusStrip(document.getElementById('status-strip'));
load();
