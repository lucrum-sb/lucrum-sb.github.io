// Market browser – every product in GET /market, screened by what it actually earns per order
// slot. Nothing here computes a market figure (CLAUDE.md hard rule 2): the worker returns net per
// unit, net per slot-hour, full-order cost and the rest (quant/market.js); this page thresholds,
// sorts and formats them.
//
// Why the default view is "Worth a slot" and not "everything by volume": one bazaar order carries
// at most 71,680 units, so a 40% margin on a 2-coin item earns about what 0.4% does on a
// 2,000-coin one – while tying up a slot for hours. A list ranked by margin or volume puts exactly
// those trades on top. Net per slot-hour is the number that does not.
import { callWorker, WorkerUnreachableError } from './api.js';
import { renderErrorState, classifyFailure } from './errors.js';
import { mountStatusStrip, itemHref } from './shell.js';
import {
  formatCoins, formatCompact, formatPctSigned, formatInt, itemLabel, esc, signClass,
} from './format.js';
import { getSettings, mountSettingsBar, onSettingsChange, parseCoins, formatCoinsShort } from './settings.js';

const slot = document.getElementById('market-slot');
const searchInput = document.getElementById('market-search');
const countEl = document.getElementById('result-count');
const viewTabs = document.querySelectorAll('#market-views .tab');
const minPriceInput = document.getElementById('f-min-price');
const minSlotInput = document.getElementById('f-min-slot');
const maxRiskSelect = document.getElementById('f-max-risk');
const affordableBox = document.getElementById('f-affordable');

const pageSize = () => (window.innerWidth <= 720 ? 20 : 40);
const PREF_KEY = 'lucrum-market-view';

/** Net per slot-hour a "worth a slot" row must clear. 100k an hour per order is the bottom of
 * what a flipper with 14 slots would bother with; the filter box overrides it. */
const WORTH_A_SLOT = 100_000;

const VIEWS = {
  worth: {
    label: 'Worth a slot',
    sort: 'riskAdjustedNetPerSlotHour',
    test: (r, f) => r.netPerUnit > 0 && r.riskAdjustedNetPerSlotHour >= (f.minSlot ?? WORTH_A_SLOT),
    note: `Flips earning ${formatCompact(WORTH_A_SLOT)}+/slot-hr after tax, risk-adjusted. Expand any row for full order-book metrics.`,
  },
  flips: {
    label: 'All flips',
    sort: 'riskAdjustedNetPerSlotHour',
    test: (r) => r.netPerUnit > 0,
    note: 'Every item where a buy order and sell offer one tick inside the book clear tax.',
  },
  npc: {
    label: 'NPC sells',
    sort: 'npcMarginPct',
    test: (r) => r.npcMarginPct !== null && r.npcMarginPct >= 0.005,
    note: 'Buy orders below NPC sell price (untaxed, subject to the daily NPC cap).',
  },
  all: {
    label: 'All products',
    sort: 'instantSellsPerHour',
    test: () => true,
    note: 'Every product in the latest Bazaar snapshot.',
  },
};

const COLUMNS = [
  { key: null, label: '', num: false },
  { key: 'id', label: 'Item', num: false },
  { key: 'buyOrderPrice', label: 'Buy order', cls: 'buy-c', fmt: formatCoins, title: 'Patient buy order: one tick over best bid (or recent typical bid when repriced).' },
  { key: 'sellOfferPrice', label: 'Sell offer', cls: 'sell-c', fmt: formatCoins, title: 'Patient sell offer: one tick under best ask (or recent typical ask when repriced).' },
  { key: 'netPerUnit', label: 'Net / unit', fmt: formatCoins, signed: true, hide: 'col-md', title: 'Sell offer after tax minus buy order.' },
  { key: 'marginPct', label: 'Margin', fmt: (v) => formatPctSigned(v, 1), signed: true },
  { key: 'riskAdjustedNetPerSlotHour', label: 'Net / slot-hr', fmt: formatCompact, accent: true, title: 'Risk-adjusted coins one order slot earns per hour.' },
  { key: 'npcMarginPct', label: 'NPC', fmt: (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 1)), signed: true, views: ['npc'], title: 'NPC sell price over the buy order.' },
  { key: 'manipulationRisk', label: 'Risk', fmt: (v) => (v === null || v === undefined ? '–' : v.toFixed(2)), asc: true, hide: 'col-lg', title: '0–1 manipulation risk.' },
];

let rows = [];
let view = [];
let shown = pageSize();
let viewKey = 'worth';
let sortKey = VIEWS.worth.sort;
let sortDir = -1;
let query = '';
const filters = { minPrice: null, minSlot: null, maxRisk: null, affordable: false };

try {
  const saved = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
  if (VIEWS[saved.view]) { viewKey = saved.view; sortKey = VIEWS[viewKey].sort; }
} catch (err) { /* defaults */ }
const urlView = new URLSearchParams(location.search).get('view');
if (VIEWS[urlView]) { viewKey = urlView; sortKey = VIEWS[viewKey].sort; }

function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify({ view: viewKey })); } catch (err) { /* ok */ }
}

function normalise(s) {
  return s.trim().toUpperCase().replace(/[\s-]+/g, '_');
}

function applyFilters() {
  const q = normalise(query);
  const capital = getSettings().capital;
  const test = VIEWS[viewKey].test;
  view = rows.filter((r) => {
    if (q && !r.id.includes(q)) return false;
    if (!test(r, filters)) return false;
    if (filters.minPrice && !(r.buyOrderPrice >= filters.minPrice)) return false;
    if (filters.minSlot && viewKey !== 'worth' && !(r.riskAdjustedNetPerSlotHour >= filters.minSlot)) return false;
    if (filters.maxRisk !== null && !(r.manipulationRisk <= filters.maxRisk)) return false;
    // "Fits my capital": an hour's worth of the order (the size every column is quoted at) is
    // fundable – a threshold on the worker's own hourOrderCoins.
    if (filters.affordable && capital > 0 && !(r.hourOrderCoins <= capital)) return false;
    return true;
  });
  view.sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];
    if (sortKey === 'id') return av.localeCompare(bv) * sortDir;
    return ((av ?? -Infinity) - (bv ?? -Infinity)) * sortDir;
  });
  shown = pageSize();
  render();
}

function fmtUnitsH(v) {
  if (v === null || v === undefined) return '–';
  return v < 10 ? v.toFixed(1) : formatCompact(v);
}

function marketDetailPanel(r) {
  const notes = [];
  if (r.repriced) notes.push('Repriced: book has a momentary hole, so quotes use the recent typical level.');
  if (r.manipulationRisk >= 0.3) notes.push('Elevated manipulation risk: thin volume, walls, or wide spread.');
  return `
    <div class="detail-grid">
      <div><span class="label">Product ID</span><span class="value">${esc(r.id)}</span></div>
      <div><span class="label">Net / unit</span><span class="value ${signClass(r.netPerUnit)}">${formatCoins(r.netPerUnit)}</span></div>
      <div><span class="label">Undiscounted / slot-hr</span><span class="value">${formatCompact(r.netPerSlotHour)}</span></div>
      <div><span class="label">Units / hour (1 order)</span><span class="value">${fmtUnitsH(r.unitsPerHourOrder)}</span></div>
      <div><span class="label">Hour's order cost</span><span class="value">${formatCompact(r.hourOrderCoins)}</span></div>
      <div><span class="label">NPC margin</span><span class="value ${signClass(r.npcMarginPct)}">${r.npcMarginPct == null ? '–' : formatPctSigned(r.npcMarginPct, 1)}</span></div>
      <div><span class="label">Instant-sold / hr</span><span class="value">${formatCompact(r.instantSellsPerHour)}</span></div>
      <div><span class="label">Instant-bought / hr</span><span class="value">${formatCompact(r.instantBuysPerHour)}</span></div>
      <div><span class="label">Manipulation risk</span><span class="value ${r.manipulationRisk >= 0.3 ? 'neg' : ''}">${r.manipulationRisk == null ? '–' : r.manipulationRisk.toFixed(2)}</span></div>
    </div>
    ${notes.length ? `<p class="caveat">${esc(notes.join(' '))}</p>` : ''}
    <p style="margin:0.75rem 0 0;display:flex;gap:0.9rem;flex-wrap:wrap;align-items:center;font-size:0.82rem">
      <a class="btn btn-sm" href="${itemHref(r.id)}">Open chart &amp; forecast &rarr;</a>
      <a class="btn btn-sm" href="../alerts/?item=${encodeURIComponent(r.id)}">Watch price alert</a>
    </p>`;
}

function render() {
  countEl.textContent = `${formatInt(view.length)} of ${formatInt(rows.length)} products`;
  const note = `<p class="view-note dim">${esc(VIEWS[viewKey].note)}</p>`;

  if (view.length === 0) {
    slot.innerHTML = `${note}<p class="empty-state">No product matches ${query ? `“${esc(query)}”` : 'these filters'}.</p>`;
    return;
  }

  const activeCols = COLUMNS.filter((c) => !c.views || c.views.includes(viewKey));
  const head = activeCols.map((c) => {
    if (!c.key) return '<th style="width:1.8rem"></th>';
    const sorted = c.key === sortKey;
    const cls = [c.key !== 'id' ? 'num' : '', 'sortable', c.hide || ''].filter(Boolean).join(' ');
    return `<th class="${cls}" data-key="${c.key}"${c.title ? ` title="${esc(c.title)}"` : ''}${
      sorted ? ` aria-sort="${sortDir === -1 ? 'descending' : 'ascending'}"` : ''
    }>${c.label}<span class="arrow">${sorted && sortDir === 1 ? '↑' : '↓'}</span></th>`;
  }).join('');

  const body = view.slice(0, shown).map((r, i) => {
    const cells = activeCols.slice(2).map((c) => {
      const v = r[c.key];
      const cls = c.signed ? signClass(v) : (c.cls || '');
      return `<td class="num ${cls}${c.accent ? ' strong' : ''}${c.hide ? ` ${c.hide}` : ''}">${c.fmt(v)}</td>`;
    }).join('');
    const flags = [];
    if (r.repriced) flags.push('<span class="row-flag is-warn" title="Book has a momentary hole – priced off recent typical level">Repriced</span>');
    if (r.manipulationRisk >= 0.3) flags.push('<span class="row-flag is-loss" title="Elevated manipulation risk">Risk</span>');
    return `<tr>
      <td class="expand-cell"><button class="expand-btn" type="button" aria-expanded="false" aria-controls="md${i}" aria-label="Show full metrics">&#9656;</button></td>
      <td class="key"><a href="${itemHref(r.id)}" title="${esc(r.id)}">${esc(itemLabel(r.id))}</a>${flags.join('')}</td>
      ${cells}
    </tr>
    <tr class="detail-row" id="md${i}" hidden><td colspan="${activeCols.length}">${marketDetailPanel(r)}</td></tr>`;
  }).join('');

  const step = pageSize();
  slot.innerHTML = `
    ${note}
    <div class="table-wrap"><div class="table-scroll">
      <table class="ledger"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
    </div></div>
    ${view.length > shown ? `<div class="load-more"><button class="btn" id="more-btn" type="button">Show ${formatInt(Math.min(step, view.length - shown))} more</button></div>` : ''}
    <p class="dimmer" style="font-size:0.74rem;margin-top:0.65rem">
      Figures reflect a plain flip one tick inside the book at your Bazaar Flipper tax rate. See <a href="../signals/">Signals</a> for holds or <a href="../plan/">Plan</a> to pack your slots.
    </p>
  `;

  slot.querySelectorAll('th.sortable').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.key;
      const col = COLUMNS.find((c) => c.key === key);
      if (key === sortKey) sortDir = -sortDir;
      else { sortKey = key; sortDir = key === 'id' || col?.asc ? 1 : -1; }
      applyFilters();
    });
  });

  slot.querySelectorAll('.expand-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      document.getElementById(btn.getAttribute('aria-controls')).hidden = open;
    });
  });

  const more = document.getElementById('more-btn');
  if (more) more.addEventListener('click', () => { shown += step; render(); });
}

function syncTabs() {
  viewTabs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === viewKey)));
}

viewTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    viewKey = btn.dataset.view;
    sortKey = VIEWS[viewKey].sort;
    sortDir = -1;
    syncTabs();
    savePrefs();
    applyFilters();
  });
});

let debounce = null;
searchInput.addEventListener('input', () => {
  query = searchInput.value;
  clearTimeout(debounce);
  debounce = setTimeout(applyFilters, 90);
});

function readCoinsInput(input) {
  if (input.value.trim() === '') { input.removeAttribute('aria-invalid'); return null; }
  const v = parseCoins(input.value);
  if (v === null) { input.setAttribute('aria-invalid', 'true'); return undefined; }
  input.removeAttribute('aria-invalid');
  return v;
}
minPriceInput.addEventListener('change', () => {
  const v = readCoinsInput(minPriceInput);
  if (v !== undefined) { filters.minPrice = v; applyFilters(); }
});
minSlotInput.addEventListener('change', () => {
  const v = readCoinsInput(minSlotInput);
  if (v !== undefined) { filters.minSlot = v; applyFilters(); }
});
maxRiskSelect.addEventListener('change', () => {
  filters.maxRisk = maxRiskSelect.value === '' ? null : Number(maxRiskSelect.value);
  applyFilters();
});
affordableBox.addEventListener('change', () => { filters.affordable = affordableBox.checked; applyFilters(); });

const strip = mountStatusStrip(document.getElementById('status-strip'));
mountSettingsBar(document.getElementById('settings-bar'));
syncTabs();

async function load() {
  const { flipper } = getSettings();
  slot.innerHTML = '<p class="loading-state">Loading the market&hellip;</p>';
  try {
    const { status, body } = await callWorker(`/market?flipper=${flipper}`);
    if (status !== 200) {
      renderErrorState(slot, classifyFailure(null, body) || 'unknown', { what: 'The market screen' });
      countEl.textContent = '';
      return;
    }
    const items = body.items || {};
    rows = Object.keys(items).map((id) => ({ id, ...items[id] }));
    strip.update({ taxRate: body.taxRate, mayor: body.mayor });
    applyFilters();
  } catch (err) {
    renderErrorState(slot, err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown', { what: 'The market screen' });
    countEl.textContent = '';
  }
}

let lastFlipper = getSettings().flipper;
onSettingsChange((s) => {
  if (s.flipper !== lastFlipper) { lastFlipper = s.flipper; load(); }
  else applyFilters(); // capital only changes the "affordable" filter
});

load();

function describeAffordable() {
  const cap = getSettings().capital;
  affordableBox.parentElement.title = cap > 0
    ? `Hide items where an hour's order costs more than ${formatCoinsShort(cap)}.`
    : 'Set your capital above to use this filter.';
  affordableBox.disabled = !(cap > 0);
}
describeAffordable();
onSettingsChange(describeAffordable);
