// Shards page – docs/CONTRACTS.md's GET /shards (every shard, its credible prices and cheapest
// fusion) and GET /signals?type=fusion (the scored fusion plans). No market logic here (CLAUDE.md
// hard rule 2): the worker prices, searches and scores; this page lays it out, filters and sorts.
import { callWorker, WorkerUnreachableError } from './api.js';
import { renderErrorState, classifyFailure } from './errors.js';
import { mountStatusStrip, itemHref } from './shell.js';
import {
  formatCoins, formatCompact, formatPct, formatPctSigned, formatFillMinutes, formatAge, esc, signClass,
} from './format.js';
import { getSettings, mountSettingsBar, onSettingsChange } from './settings.js';
import { craftTree, checkNote, legName } from './craft-tree.js';
import { perHour } from './plan-card.js';

const RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
const BEST = 6;
const strip = mountStatusStrip(document.getElementById('status-strip'));
const summary = document.getElementById('summary');
const bestSlot = document.getElementById('best');
const tableSlot = document.getElementById('table-slot');
const count = document.getElementById('result-count');
const search = document.getElementById('shard-search');
const fuseOnly = document.getElementById('fuse-only');
const sourceNote = document.getElementById('source-note');
const bestHeading = document.getElementById('best-heading');
const findNote = document.getElementById('find-note');

let table = null; // GET /shards body or { failure }
let fusion = null; // GET /signals?type=fusion body or { failure }
const filter = { rarity: 'all', category: 'all' };
let sortKey = 'score';
let sortDir = -1;
const open = new Set();
const ROWS = 50;
let rowsShown = ROWS;

const byId = () => new Map((table && table.shards ? table.shards : []).map((s) => [s.id, s]));
const nameOf = (id, map) => (map.get(id) ? map.get(id).name : id.replace(/^SHARD_/, '').toLowerCase().replace(/(^|_)(\w)/g, (_, sp, c) => (sp ? ' ' : '') + c.toUpperCase()));

/* --- Search: a shard matches by its own name, id, code, family or skill, or by any shard in its
   recipes – its cheapest fusion, and every fusion in its plan's tree. ----------------------------- */

const query = () => search.value.trim().toLowerCase();
const words = (id, map) => `${id} ${nameOf(id, map)}`.toLowerCase();

/** Every ingredient in a plan's tree. */
function planInputs(signal) {
  return (signal ? signal.steps : []).flatMap((st) => (st.inputs || []).map((i) => i.item));
}

/** 'self' when the shard itself matches, 'recipe' when only an ingredient does, else null. */
function shardMatch(s, q, map, signal) {
  if (!q) return 'self';
  if (`${s.name} ${s.id} ${s.code} ${s.family} ${s.skill}`.toLowerCase().includes(q)) return 'self';
  const ins = [...(s.fusion ? s.fusion.inputs.map((i) => i.item) : []), ...planInputs(signal)];
  return ins.some((id) => words(id, map).includes(q)) ? 'recipe' : null;
}

/* --- Small pieces ----------------------------------------------------------------------------- */

/** Rarity as five pips – grey, not SeyVault's rarity colours (docs/BRAND.md). */
function pips(rarity) {
  const n = RARITIES.indexOf(rarity) + 1;
  return `<span class="pips" title="${esc(rarity)}" aria-label="${esc(rarity)}">${
    RARITIES.map((_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;
}

function shardChip(shard) {
  return `<span class="shard-code">${esc(shard.code)}</span>`;
}

/** One side's credible price with the board's struck through where it was not believed. */
function priceCell(check, side) {
  if (!check) return '<span class="dimmer">no book</span>';
  const tag = check.basis === 'instant' ? `<span class="why-line">${side === 'buy' ? 'instant buy – orders don\'t fill' : 'instant sell – offers don\'t sell'}</span>` : '';
  return `${formatCoins(check.price)}${checkNote(check, side)}${tag}`;
}

/** "5 Chill + 5 Solar → 2" – a fusion's ingredients in their fusion amounts. */
function equation(f, map) {
  if (!f) return '<span class="dimmer">–</span>';
  const q = query();
  const ins = f.inputs.map((i) => `<span class="eq-in${q && words(i.item, map).includes(q) ? ' eq-hit' : ''}"><span class="num">${i.qty}</span> <a href="${itemHref(i.item)}">${esc(nameOf(i.item, map))}</a></span>`);
  return `<span class="eq">${ins.join('<span class="eq-op">+</span>')}<span class="eq-op">&rarr;</span><span class="num">${f.outputQty}</span></span>`;
}

function evidence(check, side) {
  if (!check) return '<p class="dimmer">No order book on this side.</p>';
  const what = side === 'buy' ? 'Buy orders' : 'Sell offers';
  const filled = Number.isFinite(check.filledAt)
    ? `${what} filled at ${formatCoins(check.filledAt)} (median of ${check.filledHours} hours, ${formatCompact(check.filledUnits)} units).`
    : Number.isFinite(check.filledHours) ? `${what} filled in only ${check.filledHours} hour${check.filledHours === 1 ? '' : 's'} – too few to believe a price.` : 'No fill history yet.';
  return `<p><span class="num">${formatCoins(check.price)}</span> as ${esc(legName(check, side))} · board ${formatCoins(check.quote)}</p><p class="dimmer">${filled}</p>`;
}

/* --- Summary ---------------------------------------------------------------------------------- */

function stat(label, value, note = '') {
  return `<div class="stat card card-tight"><span class="label">${label}</span><span class="value">${value}</span>${note ? `<p class="note">${note}</p>` : ''}</div>`;
}

function renderSummary() {
  if (!table || table.failure) { summary.innerHTML = ''; return; }
  const shards = table.shards;
  const fuse = shards.filter((s) => s.cheapest === 'fuse').length;
  const adjusted = shards.filter((s) => [s.buy, s.sell].some((c) => c && c.basis && c.basis !== 'quote')).length;
  const signals = fusion && !fusion.failure ? fusion.signals : [];
  const best = signals.reduce((b, s) => (!b || s.score > b.score ? s : b), null);
  const map = byId();
  summary.innerHTML = [
    stat('Shards', formatCompact(shards.length), 'every one on the bazaar'),
    stat('Cheaper to fuse', formatCompact(fuse), 'than to buy outright'),
    stat('Top fusion per hour', best ? formatCompact(perHour(best)) : '–', best ? `${esc(nameOf(best.item, map))} · score ${best.score.toFixed(2)}` : ''),
    stat('Board prices not believed', formatCompact(adjusted), 'repriced to what fills'),
  ].join('');
  sourceNote.innerHTML = `Fusions: ${esc(table.source || 'SkyShards')}${table.dataFetchedAt ? `, fetched ${esc(formatAge(table.dataFetchedAt))}` : ''}.
    The Crocodile attribute's extra Reptile output is not counted. Margins are after tax.`;
}

/* --- Best fusions ----------------------------------------------------------------------------- */

function fusionCard(s, i, map) {
  const shard = map.get(s.item) || { name: s.item, code: '', rarity: '' };
  const last = s.steps[s.steps.length - 1];
  const q = query();
  const ins = (last.inputs || []).map((inp) => {
    const crafted = inp.from === 'craft';
    return `<div class="fx-in${crafted ? ' fx-fused' : ''}${q && words(inp.item, map).includes(q) ? ' fx-hit' : ''}">
        <span class="fx-q num">${inp.qty}&times;</span>
        <a href="${itemHref(inp.item)}">${esc(nameOf(inp.item, map))}</a>
        <span class="fx-p num">${crafted ? `${formatCompact(inp.unitCost)} fused` : `${formatCompact(inp.unitCost)}${checkNote(inp.check, 'buy', formatCompact)}`}</span>
      </div>`;
  }).join('<span class="fx-op">+</span>');
  const fill = s.fillHours;
  return `
    <article class="fx-card">
      <div class="fx-top">
        <span class="fx-rank num">${String(i + 1).padStart(2, '0')}</span>
        <div class="fx-title">
          <a href="${itemHref(s.item)}">${esc(shard.name)}</a>
          <span class="fx-sub">${shard.code ? shardChip(shard) : ''}${pips(shard.rarity)}<span>${esc([shard.family, shard.category].filter(Boolean).join(' · '))}</span></span>
        </div>
        <div class="fx-hour"><span class="label">Per hour</span><span class="num ${signClass(perHour(s))}">${formatCompact(perHour(s))}</span></div>
      </div>
      <div class="fx-eq">
        ${ins}
        <span class="fx-op">&rarr;</span>
        <div class="fx-in fx-out">
          <span class="fx-q num">${last.outputQty}&times;</span>
          <a href="${itemHref(s.item)}">${esc(shard.name)}</a>
          <span class="fx-p num">${formatCompact(s.exit.price)}${checkNote(s.exit.check, 'sell', formatCompact)}</span>
        </div>
      </div>
      <div class="fx-kpis">
        <span><span class="label">Net / unit</span><span class="num ${signClass(s.netPerUnit)}">${formatCoins(s.netPerUnit)}</span></span>
        <span><span class="label">Margin</span><span class="num ${signClass(s.marginPct)}">${formatPctSigned(s.marginPct)}</span></span>
        <span><span class="label">Fills</span><span class="num">${fill ? esc(formatFillMinutes(fill.total * 60)) : '–'}</span></span>
        <span><span class="label">Qty</span><span class="num">${formatCompact(s.suggestedQty)}</span></span>
      </div>
      <details class="fx-tree"><summary>${s.steps.length > 1 ? `Full tree – ${s.steps.length} fusions` : 'Plan and why'}</summary>
        <p class="plan-why">${esc(s.why)}</p>
        ${craftTree(s, { highlight: query() })}
      </details>
    </article>`;
}

function renderBest() {
  if (!fusion) return;
  if (fusion.failure) { renderErrorState(bestSlot, fusion.failure, { what: 'Fusion plans' }); return; }
  const map = byId();
  // The worker's score, not raw coins an hour: it already discounts a margin too big to be what
  // actually trades and a book that looks manipulated.
  // A search shows every fusion plan that makes the shard or uses it anywhere in its tree.
  const q = query();
  const hits = fusion.signals.filter((s) => !q || [s.item, ...planInputs(s)].some((id) => words(id, map).includes(q)));
  const list = hits.sort((a, b) => (b.score - a.score) || (a.item < b.item ? -1 : 1)).slice(0, q ? 24 : BEST);
  bestHeading.textContent = q ? `Fusions making or using “${search.value.trim()}”` : 'Best fusions now';
  findNote.textContent = q
    ? `${hits.length} fusion plan${hits.length === 1 ? '' : 's'}${hits.length > list.length ? `, best ${list.length} shown` : ''} – the table below lists every shard that matches or uses it.`
    : 'Matches the shard itself and every shard in its recipes.';
  bestSlot.innerHTML = list.length
    ? `<div class="fx-grid">${list.map((s, i) => fusionCard(s, i, map)).join('')}</div>`
    : `<p class="empty-state">${q ? 'No current fusion plan makes or uses that shard.' : 'No fusion currently clears the worker\'s scoring bar.'}</p>`;
}

/* --- Every shard ------------------------------------------------------------------------------ */

const COLUMNS = [
  { key: null, label: '' },
  { key: 'name', label: 'Shard', get: (s) => s.name },
  { key: 'rarity', label: 'Rarity', get: (s) => RARITIES.indexOf(s.rarity) },
  { key: 'buy', label: 'Buy', num: true, get: (s) => (s.buy ? s.buy.price : null) },
  { key: 'sell', label: 'Sell', num: true, get: (s) => (s.sell ? s.sell.price : null) },
  { key: 'fusion', label: 'Cheapest fusion', get: (s) => (s.fusion ? s.fusion.cost : null) },
  { key: 'fuseCost', label: 'Fuse cost', num: true, get: (s) => (s.fusion ? s.fusion.cost : null) },
  { key: 'netPerUnit', label: 'Net / unit', num: true, get: (s) => s.netPerUnit },
  { key: 'marginPct', label: 'Margin', num: true, get: (s) => s.marginPct },
  { key: 'score', label: 'Plan score', num: true, get: (s) => s.score ?? null },
];

function rowDetail(s, map, signal) {
  return `
    <div class="shard-detail">
      <div class="detail-section"><span class="label">Buying it</span>${evidence(s.buy, 'buy')}</div>
      <div class="detail-section"><span class="label">Selling it</span>${evidence(s.sell, 'sell')}</div>
      <div class="detail-section"><span class="label">Cheapest fusion into it</span>
        ${s.fusion ? `<p>${equation(s.fusion, map)} ${esc(s.name)} · ${formatCoins(s.fusion.cost)} each</p>
          <p class="dimmer">${s.cheapest === 'fuse' ? 'Cheaper than buying it.' : 'Buying it is cheaper.'} One fusion uses ${s.fuse} of this shard as an ingredient.</p>` : '<p class="dimmer">No fusion makes this shard.</p>'}
      </div>
    </div>
    ${signal ? `<div class="detail-section"><span class="label">Fusion plan</span><p class="plan-why">${esc(signal.why)}</p>${craftTree(signal)}</div>` : ''}
    <p style="margin:0.6rem 0 0"><a href="${itemHref(s.id)}">Chart and forecast for ${esc(s.name)} &rarr;</a></p>`;
}

function renderTable() {
  if (!table) return;
  if (table.failure) { renderErrorState(tableSlot, table.failure, { what: 'The shard table' }); count.textContent = ''; return; }
  const map = byId();
  const signals = new Map((fusion && !fusion.failure ? fusion.signals : []).map((s) => [s.item, s]));
  const q = query();
  const col = COLUMNS.find((c) => c.key === sortKey) || COLUMNS[COLUMNS.length - 1];
  const rows = table.shards
    .filter((s) => filter.rarity === 'all' || s.rarity === filter.rarity)
    .filter((s) => filter.category === 'all' || s.category === filter.category)
    .filter((s) => !fuseOnly.checked || s.cheapest === 'fuse')
    .map((s) => ({ s, hit: shardMatch(s, q, map, signals.get(s.id)) }))
    .filter((x) => x.hit)
    .sort((x, y) => {
      // The searched shard itself first, then the shards that use it.
      if (x.hit !== y.hit) return x.hit === 'self' ? -1 : 1;
      const a = x.s;
      const b = y.s;
      const av = col.get(a);
      const bv = col.get(b);
      if (typeof av === 'string' || typeof bv === 'string') return String(av).localeCompare(String(bv)) * sortDir;
      return ((av ?? -Infinity) - (bv ?? -Infinity)) * sortDir || (a.name < b.name ? -1 : 1);
    })
    .map((x) => x.s);
  count.textContent = `${rows.length} of ${table.shards.length}`;

  const head = COLUMNS.map((c) => {
    if (!c.key) return '<th style="width:1.6rem"></th>';
    const sorted = c.key === sortKey;
    return `<th class="${c.num ? 'num ' : ''}sortable" data-key="${c.key}"${sorted ? ` aria-sort="${sortDir === -1 ? 'descending' : 'ascending'}"` : ''}>${c.label}<span class="arrow">${sorted && sortDir === 1 ? '↑' : '↓'}</span></th>`;
  }).join('');
  const body = rows.slice(0, rowsShown).map((s) => {
    const isOpen = open.has(s.id);
    const fuse = s.cheapest === 'fuse';
    return `
    <tr class="signal-row${fuse ? ' is-fuse' : ''}">
      <td><button class="expand-btn" type="button" aria-expanded="${isOpen}" data-id="${esc(s.id)}" aria-label="Show prices and fusion">&#9656;</button></td>
      <td class="key"><a href="${itemHref(s.id)}">${esc(s.name)}</a> ${shardChip(s)}
        <span class="why-line">${esc([s.family, s.category, s.skill].filter(Boolean).join(' · '))}${signals.has(s.id) ? ' · <span class="accent-c">fusion plan</span>' : ''}</span></td>
      <td>${pips(s.rarity)}</td>
      <td class="num buy-c">${priceCell(s.buy, 'buy')}</td>
      <td class="num sell-c">${priceCell(s.sell, 'sell')}</td>
      <td class="eq-cell">${equation(s.fusion, map)}</td>
      <td class="num${fuse ? ' accent-c' : ''}">${s.fusion ? formatCoins(s.fusion.cost) : '–'}</td>
      <td class="num ${signClass(s.netPerUnit)}">${fuse ? formatCoins(s.netPerUnit) : '<span class="dimmer">–</span>'}</td>
      <td class="num ${signClass(s.marginPct)}">${fuse ? formatPctSigned(s.marginPct) : '<span class="dimmer">–</span>'}</td>
      <td class="num">${Number.isFinite(s.score) ? s.score.toFixed(2) : '<span class="dimmer">–</span>'}</td>
    </tr>
    <tr class="detail-row"${isOpen ? '' : ' hidden'}><td colspan="${COLUMNS.length}">${isOpen ? rowDetail(s, map, signals.get(s.id)) : ''}</td></tr>`;
  }).join('');

  tableSlot.innerHTML = `
    <div class="table-wrap"><div class="table-scroll">
      <table class="ledger dense shard-table"><thead><tr>${head}</tr></thead><tbody>${body || ''}</tbody></table>
    </div></div>
    ${rows.length ? '' : '<p class="empty-state">No shard matches these filters.</p>'}
    ${rows.length > rowsShown ? `<p style="text-align:center;margin-top:0.9rem"><button class="btn load-more" type="button" id="more-rows">Show all ${rows.length}</button></p>` : ''}`;
  const more = document.getElementById('more-rows');
  if (more) more.addEventListener('click', () => { rowsShown = Infinity; renderTable(); });

  tableSlot.querySelectorAll('th.sortable').forEach((th) => th.addEventListener('click', () => {
    const key = th.dataset.key;
    if (key === sortKey) sortDir = -sortDir;
    else { sortKey = key; sortDir = key === 'name' ? 1 : -1; }
    rowsShown = ROWS;
    renderTable();
  }));
  tableSlot.querySelectorAll('.expand-btn').forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.dataset.id;
    if (open.has(id)) open.delete(id); else open.add(id);
    renderTable();
  }));
}

/* --- Load ------------------------------------------------------------------------------------- */

async function get(path) {
  try {
    const { status, body } = await callWorker(path);
    return status === 200 ? body : { failure: classifyFailure(null, body) || 'unknown' };
  } catch (err) {
    return { failure: err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown' };
  }
}

async function load() {
  const { capital } = getSettings();
  [table, fusion] = await Promise.all([
    get('/shards'),
    get(`/signals?type=fusion&limit=250${capital > 0 ? `&capital=${capital}` : ''}`),
  ]);
  if (fusion && !fusion.failure) fusion.signals = fusion.signals || [];
  if (table && !table.failure) strip.update({ taxRate: table.taxRate, generatedAt: table.generatedAt });
  renderSummary();
  renderBest();
  renderTable();
}

function tabGroup(id, key) {
  const tabs = document.querySelectorAll(`#${id} .tab`);
  tabs.forEach((btn) => btn.addEventListener('click', () => {
    filter[key] = btn.dataset.v;
    tabs.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    rowsShown = ROWS;
    renderTable();
  }));
}
tabGroup('rarity-tabs', 'rarity');
tabGroup('category-tabs', 'category');
search.addEventListener('input', () => { rowsShown = ROWS; renderBest(); renderTable(); });
fuseOnly.addEventListener('change', renderTable);
mountSettingsBar(document.getElementById('settings-bar'));
let lastCapital = getSettings().capital;
onSettingsChange((s) => { if (s.capital !== lastCapital) { lastCapital = s.capital; load(); } });
load();
