// Craft page – docs/CONTRACTS.md's GET /signals?type=craft as recipe-tree cards. No market logic
// here (CLAUDE.md hard rule 2): the worker prices, sizes and scores; this page filters and sorts.
import { callWorker, WorkerUnreachableError } from './api.js';
import { renderErrorState, classifyFailure } from './errors.js';
import { mountStatusStrip } from './shell.js';
import { formatCompact, formatPct, itemLabel, esc } from './format.js';
import { getSettings, mountSettingsBar, onSettingsChange } from './settings.js';
import { planCard, perHour } from './plan-card.js';

const PAGE = 30;
const slot = document.getElementById('plans');
const summary = document.getElementById('summary');
const count = document.getElementById('result-count');
const search = document.getElementById('plan-search');
const sortSel = document.getElementById('plan-sort');
const depthTabs = document.querySelectorAll('#depth-tabs .tab');

let data = null; // { signals, taxRate, generatedAt } or { failure }
let depth = 'all';
let shown = PAGE;
const strip = mountStatusStrip(document.getElementById('status-strip'));

const SORTS = {
  perHour: (s) => perHour(s) ?? -Infinity,
  score: (s) => s.score,
  marginPct: (s) => s.marginPct,
  netPerUnit: (s) => s.netPerUnit,
  fill: (s) => -(s.fillHours ? s.fillHours.total : Infinity),
};

/** Every item a plan touches, for the filter box – the output and each ingredient. */
const words = (id) => `${id} ${itemLabel(id)}`.toLowerCase();

/** 'self' when the plan's own item matches the search, 'recipe' when only an ingredient anywhere
 * in its tree does, else null. */
function planMatch(s, q) {
  if (!q || words(s.item).includes(q)) return 'self';
  const ins = (s.steps || []).flatMap((st) => (st.inputs || [{ item: st.input }]).map((i) => i.item));
  return ins.some((id) => words(id).includes(q)) ? 'recipe' : null;
}

function stat(label, value, note = '') {
  return `<div class="stat card card-tight"><span class="label">${label}</span><span class="value">${value}</span>${note ? `<p class="note">${note}</p>` : ''}</div>`;
}

function renderSummary() {
  if (!data || data.failure) { summary.innerHTML = ''; return; }
  const list = data.signals;
  const best = list.reduce((b, s) => (!b || s.score > b.score ? s : b), null);
  const margins = list.map((s) => s.marginPct).sort((a, b) => a - b);
  const multi = list.filter((s) => (s.steps || []).length > 1).length;
  summary.innerHTML = [
    stat('Plans', formatCompact(list.length), 'clear the scoring bar now'),
    stat('Top plan per hour', best ? formatCompact(perHour(best)) : '–', best ? `${esc(itemLabel(best.item))} · score ${best.score.toFixed(2)}` : ''),
    stat('Median margin', margins.length ? formatPct(margins[margins.length >> 1]) : '–', 'after tax'),
    stat('Multi-tier', formatCompact(multi), 'craft an ingredient first'),
  ].join('');
}

function render() {
  if (!data) return;
  if (data.failure) { renderErrorState(slot, data.failure, { what: 'Craft plans' }); count.textContent = ''; return; }
  const q = search.value.trim().toLowerCase();
  const key = SORTS[sortSel.value] || SORTS.score;
  // The searched item's own plans first, then every plan that uses it somewhere in its tree.
  const matched = data.signals
    .filter((s) => depth === 'all' || (depth === 'multi') === ((s.steps || []).length > 1))
    .map((s) => ({ s, hit: planMatch(s, q) }))
    .filter((x) => x.hit)
    .sort((x, y) => (x.hit !== y.hit ? (x.hit === 'self' ? -1 : 1) : 0) || (key(y.s) - key(x.s)) || (x.s.item < y.s.item ? -1 : 1));
  const list = matched.map((x) => x.s);
  const uses = matched.filter((x) => x.hit === 'recipe').length;
  count.textContent = `${list.length} of ${data.signals.length}${q && uses ? ` · ${uses} use it as an ingredient` : ''}`;
  if (!list.length) {
    slot.innerHTML = `<p class="empty-state">${data.signals.length ? 'No craft plan matches these filters.' : 'No craft plan currently clears the worker\'s scoring bar.'}</p>`;
    return;
  }
  slot.innerHTML = `<div class="plan-list">${list.slice(0, shown).map((s, i) => planCard(s, { open: i < 6 || Boolean(q), taxRate: data.taxRate, highlight: q })).join('')}</div>
    ${list.length > shown ? `<p style="text-align:center;margin-top:1rem"><button class="btn load-more" type="button" id="more">Show ${Math.min(PAGE, list.length - shown)} more</button></p>` : ''}`;
  const more = document.getElementById('more');
  if (more) more.addEventListener('click', () => { shown += PAGE; render(); });
}

async function load() {
  try {
    const { capital } = getSettings();
    const { status, body } = await callWorker(`/signals?type=craft&limit=250${capital > 0 ? `&capital=${capital}` : ''}`);
    data = status === 200
      ? { signals: body.signals || [], taxRate: body.taxRate, generatedAt: body.generatedAt }
      : { failure: classifyFailure(null, body) || 'unknown' };
    if (status === 200) strip.update({ taxRate: body.taxRate, generatedAt: body.generatedAt });
  } catch (err) {
    data = { failure: err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown' };
  }
  renderSummary();
  render();
}

search.addEventListener('input', () => { shown = PAGE; render(); });
sortSel.addEventListener('change', () => { shown = PAGE; render(); });
depthTabs.forEach((btn) => btn.addEventListener('click', () => {
  depth = btn.dataset.depth;
  depthTabs.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
  shown = PAGE;
  render();
}));
mountSettingsBar(document.getElementById('settings-bar'));
let lastCapital = getSettings().capital;
onSettingsChange((s) => { if (s.capital !== lastCapital) { lastCapital = s.capital; load(); } });
load();
