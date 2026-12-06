// Models – GET /models: every forecast model the worker runs, the live scoreboard (each published
// model forecasting the same items every 6 hours, scored once the real price is in – the fair
// comparison of the models people actually get), each model's pre-release test, what it reads and
// how it was trained (docs/CONTRACTS.md). Like the Status page it states results as they are: a tie
// is called a tie, and a model that loses somewhere says where. Built to stay readable with many
// models: models are rows in the comparisons, and the wide tables scroll inside their card.
import { callWorker } from './api.js';
import './shell.js'; // the header: theme toggle, search, table labels on phones
import { renderErrorState, classifyFailure } from './errors.js';
import { formatInt, formatCompact, formatLocalTime, formatPct, formatPctSigned, signClass, modelName, esc } from './format.js';

const body = document.getElementById('models-body');
const PICK_KEY = 'lucrum.models.picked';
let chart = null;
let compChart = null;
let payload = null;
const view = { picked: [], tier: 'all', fair: true, a: null, b: null, numbersId: null };

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** A colour (and, past the fifth, a dash) per picked model, by position. */
function seriesStyle(ids) {
  const palette = [cssVar('--accent'), cssVar('--buy'), cssVar('--sell'), cssVar('--loss'), cssVar('--text-2')];
  const out = {};
  ids.forEach((id, k) => {
    out[id] = id === 'saturn-1.0'
      ? { color: cssVar('--text-3'), dash: [4, 3] }
      : { color: palette[k % palette.length], dash: k >= palette.length ? [6, 3] : [] };
  });
  return out;
}

const day = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '–');
const shortDay = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: '2-digit', month: 'short', day: 'numeric' }) : '–');
const pct = (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 1));
/**
 * The text of the best of `vals` as the page shows it (`fmt`), or null with fewer than two values to
 * compare – or, with `positive`, when even the best is not above zero (blue on the least bad of
 * models that all lose to a flat price would read as a good result). Cells are marked by comparing
 * their shown text with this, so two cells that read the same are marked together and a cell is
 * never marked for a difference too small to show.
 */
const bestText = (vals, fmt, { positive = false } = {}) => {
  const ok = vals.filter((v) => Number.isFinite(v));
  if (ok.length < 2) return null;
  const top = Math.max(...ok);
  return positive && (!(top > 0) || fmt(top) === fmt(0)) ? null : fmt(top); // "+0.0%" is not a win
};

// --- Which models are compared -------------------------------------------------------------------

function loadPicked(ids) {
  const read = (key) => { try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) ? v : null; } catch (err) { return null; } };
  const saved = read(PICK_KEY);
  if (!saved) return ids.slice(); // first visit: every model
  // Models published since the last visit are added, so nothing new stays hidden.
  const known = read(`${PICK_KEY}.known`) ?? ids;
  return ids.filter((id) => saved.includes(id) || !known.includes(id));
}

function savePicked() {
  try {
    localStorage.setItem(PICK_KEY, JSON.stringify(view.picked));
    localStorage.setItem(`${PICK_KEY}.known`, JSON.stringify(payload.models.map((m) => m.id)));
  } catch (err) { /* no persistence available */ }
}

function pickerHtml(models) {
  return `
    <div class="model-picker" role="group" aria-label="Models to compare">
      <span class="label">Compare</span>
      <div class="tabs">${models.map((m) => `
        <button class="tab" type="button" data-pick="${esc(m.id)}" aria-pressed="${view.picked.includes(m.id)}">${esc(modelName(m.id))}${m.isDefault ? ' <span class="dimmer">·&nbsp;default</span>' : ''}</button>`).join('')}
      </div>
    </div>`;
}

// --- The live scoreboard -------------------------------------------------------------------------

const BUCKETS = [['upTo12h', 'Up to 12h'], ['12hTo2d', '12h–2d'], ['2dTo5d', '2–5d'], ['over5d', 'Over 5d'], ['all', 'All']];
const TIERS = [['all', 'All'], ['liquid', 'Liquid'], ['mid', 'Mid'], ['thin', 'Thin']];
const add = (acc, a) => { if (a) for (let i = 0; i < 5; i++) acc[i] += a[i] ?? 0; return acc; };
const skillOf = (a) => (a && a[1] > 0 ? 1 - a[0] / a[1] : null);

/** One model's sums on one day for the chosen tier: { bucket: [error, flat, rightDir, dirCounted, n] }. */
function daySums(dayEntry, id, tier) {
  const byTier = dayEntry.m?.[id];
  const out = Object.fromEntries(BUCKETS.map(([b]) => [b, [0, 0, 0, 0, 0]]));
  if (!byTier) return out;
  for (const [t, byBucket] of Object.entries(byTier)) {
    if (tier !== 'all' && t !== tier) continue;
    for (const [b, a] of Object.entries(byBucket)) { add(out[b], a); add(out.all, a); }
  }
  return out;
}

/** Sums per model over the days in view – with `fair`, only days every compared model was scored. */
function aggregate(sb, ids, tier, fair) {
  const days = (sb?.days ?? []).filter((d) => !fair || ids.every((id) => daySums(d, id, tier).all[4] > 0));
  const out = {};
  for (const id of ids) {
    out[id] = Object.fromEntries(BUCKETS.map(([b]) => [b, [0, 0, 0, 0, 0]]));
    for (const d of days) { const s = daySums(d, id, tier); for (const [b] of BUCKETS) add(out[id][b], s[b]); }
  }
  return { days, sums: out };
}

/** A over B on the days both were scored: the skill difference, and a 90% range from resampling days. */
function headToHead(sb, a, b, tier) {
  const rows = [];
  for (const d of sb?.days ?? []) {
    const sa = daySums(d, a, tier).all; const sbb = daySums(d, b, tier).all;
    if (sa[4] > 0 && sbb[4] > 0) rows.push([sa[0], sa[1], sbb[0], sbb[1]]);
  }
  if (!rows.length) return null;
  const diff = (rs) => {
    const s = rs.reduce((acc, r) => { for (let i = 0; i < 4; i++) acc[i] += r[i]; return acc; }, [0, 0, 0, 0]);
    return s[1] > 0 && s[3] > 0 ? (1 - s[0] / s[1]) - (1 - s[2] / s[3]) : 0;
  };
  // Deterministic resampling, so the page shows the same range on every load.
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const draws = [];
  for (let k = 0; k < 2000; k++) draws.push(diff(rows.map(() => rows[Math.floor(rnd() * rows.length)])));
  draws.sort((x, y) => x - y);
  return { diff: diff(rows), lo: draws[100], hi: draws[1899], days: rows.length };
}

function scoreboardHtml(d) {
  const sb = d.scoreboard;
  const ids = view.picked;
  const live = (sb?.models ?? []).map((m) => m.id);
  const scored = sb && Object.values(sb.totals ?? {}).some((t) => t?.all?.all?.n > 0);
  const intro = `
    <p class="dim card-lede">
      Every 6 hours each model forecasts the same ${formatInt(120)} items, scored 2 hours to 14 days
      later against the real price. Only forecasts made after release count. Skill: how much less
      error than a flat price.
    </p>`;
  if (!scored) {
    return `${intro}<p class="dimmer" style="margin:0">${sb?.snapshots
      ? `${formatInt(sb.snapshots)} round${sb.snapshots === 1 ? '' : 's'} since ${esc(day(sb.since))}; first scores at the next round.`
      : 'First round at the next 6-hour mark.'} Give it a week or two.</p>`;
  }
  const inView = ids.filter((id) => live.includes(id));
  const { days, sums } = aggregate(sb, inView, view.tier, view.fair);
  const notLive = ids.filter((id) => !live.includes(id));
  const order = [...inView].sort((x, y) => (skillOf(sums[y].all) ?? -9) - (skillOf(sums[x].all) ?? -9));
  const best = Object.fromEntries(BUCKETS.map(([b]) => [b, bestText(order.map((id) => skillOf(sums[id][b])), pct, { positive: true })]));
  const since = Object.fromEntries((sb.models ?? []).map((m) => [m.id, m.since]));
  const rows = order.map((id) => {
    const s = sums[id];
    const dir = s.all[3] > 0 ? s.all[2] / s.all[3] : null;
    return `<tr>
      <td class="key"><span class="swatch" style="--c:${seriesStyle(view.picked)[id].color}"></span>${esc(modelName(id))}${id === d.default ? ' <span class="chip chip-accent">default</span>' : ''}</td>
      ${BUCKETS.map(([b, label]) => { const v = skillOf(s[b]); return `<td class="num ${signClass(v ?? 0)}${v !== null && pct(v) === best[b] ? ' best' : ''}" data-label="${label}">${pct(v)}</td>`; }).join('')}
      <td class="num" data-label="Direction">${dir === null ? '–' : formatPct(dir, 0)}</td>
      <td class="num dim" data-label="Scored">${formatCompact(s.all[4])}</td>
      <td class="num dimmer" data-label="Since">${esc(shortDay(since[id]))}</td>
    </tr>`;
  }).join('');
  const span = days.length ? `${esc(shortDay(days[0].day * 86_400_000))} – ${esc(shortDay(days.at(-1).day * 86_400_000))}` : 'no day yet';
  const pairOptions = (sel) => inView.map((id) => `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${esc(modelName(id))}</option>`).join('');
  if (!inView.includes(view.a)) view.a = inView[0] ?? null;
  if (!inView.includes(view.b) || view.b === view.a) view.b = inView.find((id) => id !== view.a) ?? null;
  const h = view.a && view.b ? headToHead(sb, view.a, view.b, view.tier) : null;
  const verdict = !h ? 'Not enough shared days yet.'
    : h.days < 5 ? 'Too early to call.'
    : h.lo > 0 ? `${esc(modelName(view.a))} ahead.` : h.hi < 0 ? `${esc(modelName(view.b))} ahead.` : 'A tie so far.';
  return `${intro}
    <div class="toolbar">
      <div class="tabs" role="group" aria-label="Which items">${TIERS.map(([k, label]) => `<button class="tab" type="button" data-tier="${k}" aria-pressed="${view.tier === k}">${label}</button>`).join('')}</div>
      <label class="filter-check"><input type="checkbox" id="fair-days"${view.fair ? ' checked' : ''} /><span>Same days only</span></label>
    </div>
    ${inView.length ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr><th>Model</th>${BUCKETS.map(([, label]) => `<th class="num">${label}</th>`).join('')}<th class="num">Direction</th><th class="num">Scored</th><th class="num">Since</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>
    <p class="dimmer table-note">${view.fair ? `${formatInt(days.length)} day${days.length === 1 ? '' : 's'} all shown were scored (${span})` : 'Since each went live – periods differ'}. Blue: best. Direction: calls of a move over 1% that got the direction right.</p>`
    : '<p class="dimmer" style="margin:0">None of the models picked above has been scored yet.</p>'}
    ${notLive.length ? `<p class="dimmer table-note">Joining at the next round: ${notLive.map((id) => esc(modelName(id))).join(', ')}.</p>` : ''}
    ${inView.length > 1 ? `
    <div class="h2h">
      <div class="h2h-pick">
        <select class="input" id="h2h-a" aria-label="First model">${pairOptions(view.a)}</select>
        <span class="dimmer">against</span>
        <select class="input" id="h2h-b" aria-label="Second model">${pairOptions(view.b)}</select>
      </div>
      ${h ? `<p class="h2h-result"><span class="value ${signClass(h.diff)}">${formatPctSigned(h.diff, 2)}</span> skill over ${formatInt(h.days)} day${h.days === 1 ? '' : 's'}
        <span class="dimmer">(90% ${formatPctSigned(h.lo, 2)} to ${formatPctSigned(h.hi, 2)})</span> – ${verdict}</p>` : `<p class="dimmer h2h-result">${verdict}</p>`}
    </div>` : ''}
    <h3 class="sub-heading">Skill by how far ahead</h3>
    <div class="chart-wrap" style="height:300px"><canvas id="score-chart"></canvas></div>
    <p class="dimmer table-note">${view.tier === 'all' ? 'All items' : `${TIERS.find(([k]) => k === view.tier)[1]} items`}, since each went live. Short look-aheads score low for every model – prices barely move in hours.</p>`;
}

// --- Same 14-day historical comparison (Nov 1 – Nov 15) ------------------------------------------

function comparisonHtml(d) {
  const c = d.comparison;
  if (!c?.buckets || !c?.models?.length) return '';
  const ids = view.picked.filter((id) => c.models.includes(id));
  if (!ids.length) return '<p class="dimmer" style="margin:0">None of the models picked above is in this comparison.</p>';
  const cols = [
    ['Up to 12 hours', 'Up to 12h'],
    ['12 hours to 2 days', '12h–2d'],
    ['2 to 5 days', '2–5d'],
    ['Over 5 days', 'Over 5d'],
    ['All look-aheads', 'All'],
    ['Top 80 traded items', 'Top 80'],
    ['Liquid items', 'Liquid'],
    ['Mid items', 'Mid'],
    ['Thin items', 'Thin'],
  ];
  const skill = (b, id) => c.buckets[b]?.[id]?.skill ?? null;
  const order = [...ids].sort((x, y) => (skill('All look-aheads', y) ?? -9) - (skill('All look-aheads', x) ?? -9));
  const best = Object.fromEntries(cols.map(([b]) => [b, bestText(order.map((id) => skill(b, id)), pct, { positive: true })]));
  const bestDir = bestText(order.map((id) => c.buckets['All look-aheads']?.[id]?.direction ?? null), (v) => formatPct(v, 0));
  const style = seriesStyle(view.picked);
  const rows = order.map((id) => {
    const all = c.buckets['All look-aheads']?.[id];
    const dir = all?.direction ?? null;
    return `<tr>
      <td class="key"><span class="swatch" style="--c:${style[id]?.color || cssVar('--text-2')}"></span>${esc(modelName(id))}${id === d.default ? ' <span class="chip chip-accent">default</span>' : ''}</td>
      ${cols.map(([b, label]) => { const v = skill(b, id); return `<td class="num ${signClass(v ?? 0)}${v !== null && pct(v) === best[b] ? ' best' : ''}" data-label="${label}">${pct(v)}</td>`; }).join('')}
      <td class="num${dir !== null && formatPct(dir, 0) === bestDir ? ' best' : ''}" data-label="Direction">${dir === null ? '–' : formatPct(dir, 0)}</td>
    </tr>`;
  }).join('');
  const h = c.headToHead;
  const h2hLine = h ? `<p class="dimmer table-note">${esc(modelName(h.a))} vs ${esc(modelName(h.b))}: <span class="${signClass(h.diff)}">${formatPctSigned(h.diff, 2)}</span> skill over ${formatInt(h.days)} days (90% ${formatPctSigned(h.lo90, 2)} to ${formatPctSigned(h.hi90, 2)}).</p>` : '';
  const spanLabel = c.from && c.to ? `${shortDay(Date.parse(c.from))} – ${shortDay(Date.parse(c.to))}` : 'Nov 1 – Nov 15';
  const spanDays = c.from && c.to ? Math.round((Date.parse(c.to) - Date.parse(c.from)) / 86_400_000) : 14;
  return `
    <p class="dim card-lede">${esc(c.note || '')}</p>
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr><th>Model</th>${cols.map(([, label]) => `<th class="num">${label}</th>`).join('')}<th class="num">Direction</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>
    ${h2hLine}
    <p class="dimmer table-note">${formatCompact(c.rows)} scored forecasts across the same ${formatInt(spanDays)} days (${esc(spanLabel)}). Blue: best.</p>
    ${c.byHorizon?.length ? `<h3 class="sub-heading">Skill by how far ahead</h3><div class="chart-wrap" style="height:300px"><canvas id="comparison-chart"></canvas></div>` : ''}`;
}

// --- The release tests ---------------------------------------------------------------------------

/** Every learned model on the same 28-day window (comp.release when present, else each model's own holdout). */
function releaseHtml(models, comp) {
  const cols = [['upTo2d', 'Up to 2d'], ['upTo5d', 'Up to 5d'], ['over5d', 'Over 5d'], ['top5d', 'Top 80, to 5d'], ['direction', 'Direction']];
  const shared = comp?.release?.models ?? null;
  const rows = models.filter((m) => (shared ? shared[m.id] : m.training?.holdout));
  const without = models.filter((m) => !(shared ? shared[m.id] : m.training?.holdout));
  if (!rows.length) return '<p class="dimmer" style="margin:0">None of the picked models has a release test.</p>';
  const fmt = (k, v) => (v === null || v === undefined ? '–' : k === 'direction' ? formatPct(v, 0) : pct(v));
  const recOf = (m) => (shared ? shared[m.id] : m.training.holdout);
  const itemsOf = (m) => (shared ? (shared[m.id]?.items ?? comp.release.items) : m.training?.items);
  const best = {};
  if (shared) {
    const sharedBest = Object.fromEntries(cols.map(([k]) => [k, bestText(rows.map((o) => recOf(o)[k]), (v) => fmt(k, v), { positive: k !== 'direction' })]));
    for (const m of rows) best[m.id] = sharedBest;
  } else {
    const testOf = (m) => `${m.training.items}:${m.training.testExamples ?? ''}`;
    for (const m of rows) {
      const group = rows.filter((o) => testOf(o) === testOf(m));
      best[m.id] = Object.fromEntries(cols.map(([k]) => [k, bestText(group.map((o) => o.training.holdout[k]), (v) => fmt(k, v), { positive: k !== 'direction' })]));
    }
  }
  const lede = shared
    ? `Same 28 days (${esc(shortDay(Date.parse(comp.release.from)))} – ${esc(shortDay(Date.parse(comp.release.to)))}) on the same ${formatInt(comp.release.items)} stratified items for every model, so blue marks the best across all of them. Note: Faunus 3.1's final weights were trained up to Dec 6.`
    : 'Trained up to a cut-off, scored on the 28 unseen days after it. Faunus 2 on are tested on every item, earlier models on the top 271, so blue marks the best within each group; the scoreboard compares across them.';
  return `
    <p class="dim card-lede">${lede}</p>
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench">
      <thead><tr><th>Model</th>${cols.map(([, label]) => `<th class="num">${label}</th>`).join('')}<th class="num">Items</th></tr></thead>
      <tbody>${rows.map((m) => { const h = recOf(m); const nItems = itemsOf(m); return `<tr><td class="key">${esc(modelName(m.id))}</td>${cols.map(([k, label]) => `<td class="num ${k === 'direction' ? '' : signClass(h[k] ?? 0)}${Number.isFinite(h[k]) && fmt(k, h[k]) === best[m.id][k] ? ' best' : ''}" data-label="${label}">${fmt(k, h[k])}</td>`).join('')}<td class="num dimmer" data-label="Items">${nItems ? formatInt(nItems) : '–'}</td></tr>`; }).join('')}</tbody>
    </table></div></div>
    ${without.length ? `<p class="dimmer table-note">No test (nothing learned): ${without.map((m) => esc(modelName(m.id))).join(', ')}.</p>` : ''}`;
}

// --- Model cards and the detail tables -----------------------------------------------------------

function card(m) {
  const t = m.training;
  return `
    <div class="card model-card${m.isDefault ? ' is-default' : ''}">
      <div class="model-card-head">
        <h2>${esc(modelName(m.id))}</h2>
        ${m.isDefault ? '<span class="chip chip-accent">Default</span>' : ''}
      </div>
      <p class="dimmer model-meta">Released ${esc(day(Date.parse(m.released)))}${t ? ` · ${formatInt(t.inputs)} inputs · ${formatInt(t.trees)} trees · ${formatCompact(t.parameters)} parameters` : ' · no learned trees'}</p>
      ${m.summary ? `<p class="model-summary">${esc(m.summary)}</p>` : ''}
      ${m.strengths || m.weaknesses ? `<dl class="model-notes">
        ${m.strengths ? `<dt>Better at</dt><dd>${esc(m.strengths)}</dd>` : ''}
        ${m.weaknesses ? `<dt>Worse at</dt><dd>${esc(m.weaknesses)}</dd>` : ''}
      </dl>` : ''}
    </div>`;
}

function inputsTable(inputs, ids) {
  const cell = (v) => (v === true ? '<span class="pos">✓</span>' : v === false || v === undefined ? '<span class="dimmer">–</span>' : `<span class="dim">${esc(v)}</span>`);
  return `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th>Reads</th>${ids.map((id) => `<th class="num">${esc(modelName(id))}</th>`).join('')}</tr></thead>
      <tbody>${inputs.map((r) => `<tr><td class="key">${esc(r.label)}</td>${ids.map((id) => `<td class="num" data-label="${esc(modelName(id))}">${cell(r.by[id])}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div></div>`;
}

const historyDays = (t) => Math.round((t.to - t.from) / 86_400_000);
const formatBytes = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
const duration = (sec) => (sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m` : `${Math.round(sec / 60)}m`);

function trainingTable(models) {
  const rows = [
    ['Items', (t) => formatInt(t.items), null, (t) => t.items],
    ['Examples', (t) => formatCompact(t.examples), null, (t) => t.examples],
    ['History', (t) => `${esc(shortDay(t.from))} – ${esc(shortDay(t.to))}`],
    ['Days', (t) => formatInt(historyDays(t)), null, historyDays],
    ['Inputs', (t) => formatInt(t.inputs)],
    ['Trees', (t) => `${formatInt(t.trees)}${t.sets > 1 ? ` (${t.sets} sets)` : ''}`],
    ['Look-aheads', (t) => formatInt(t.lookaheads)],
    ['Per item', (t) => formatCompact(t.examples / t.items), null, (t) => t.examples / t.items],
    ['Held out', (t) => (t.testExamples ? formatCompact(t.testExamples) : '–')],
    ['Parameters', (t) => formatCompact(t.parameters)],
    ['Splits', (t) => formatCompact(t.splits)],
    ['Deepest', (t) => formatInt(t.deepest), 'splits'],
    ['Decisions', (t) => formatCompact(t.decisionsPerForecast), 'per forecast'],
    ['File', (t) => formatBytes(t.bytes)],
    ['Learning rate', (t) => (t.params ? String(t.params.learningRate) : '–')],
    ['Leaves', (t) => (t.params ? formatInt(t.params.numLeaves) : '–'), 'per tree'],
    ['Saturn weight', (t) => (t.blend !== null && t.blend !== undefined ? formatPct(t.blend, 0) : '–'), '3.0+: per tier'],
    ['Train time', (t) => (t.trainSeconds ? duration(t.trainSeconds) : '–')],
  ];
  return `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th></th>${models.map((m) => `<th class="num">${esc(modelName(m.id))}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(([label, f, note, more]) => {
        // Rows where more means more to learn from (items, examples, history) mark the most; inputs,
        // look-aheads and test size are facts, not merits, so they are not marked.
        // Shown text is compared, as above: `f` formats a training record, so the most is formatted
        // through the record that holds it.
        const trained = models.filter((m) => m.training && more && more(m.training) > 0);
        const most = trained.length > 1 ? trained.reduce((a, b) => (more(b.training) > more(a.training) ? b : a)) : null;
        const top = most ? f(most.training) : null;
        return `<tr><td class="key">${label}${note ? `<span class="dimmer row-note">${esc(note)}</span>` : ''}</td>${models.map((m) => `<td class="num${top !== null && trained.includes(m) && f(m.training) === top ? ' best' : ''}" data-label="${esc(modelName(m.id))}">${m.training ? f(m.training) : '<span class="dimmer">–</span>'}</td>`).join('')}</tr>`;
      }).join('')}</tbody>
    </table></div></div>`;
}

/** The default model in a handful of big numbers. */
function numbers(m) {
  const t = m.training;
  if (!t) return '';
  const tile = (label, value, note) => `<div class="stat"><span class="label">${esc(label)}</span><span class="value lg">${value}</span><p class="note">${esc(note)}</p></div>`;
  return `
    <div class="grid grid-3">
      ${tile('Parameters', formatCompact(t.parameters), `${formatCompact(t.splits)} splits, ${formatCompact(t.leaves)} leaves`)}
      ${tile('Training examples', formatCompact(t.examples), `${formatInt(t.items)} items, ${formatInt(historyDays(t))} days`)}
      ${tile('Decisions per forecast', formatCompact(t.decisionsPerForecast), t.band === 'paths' ? `${formatInt(t.trees)} trees, every step of ${formatInt(t.paths)} simulated paths` : `${formatInt(t.trees)} trees × ${formatInt(t.lookaheads)} look-aheads × 2 sides`)}
      ${tile('Inputs', formatInt(t.inputs), 'price, book, flow, calendar, mayor')}
      ${tile('Deepest path', formatInt(t.deepest), `splits, ${t.meanDepth} on average`)}
      ${tile('Model file', formatBytes(t.bytes), 'run by the worker')}
    </div>`;
}

// Plain-English names for the inputs a model splits on most; anything else shows its code.
const INPUT_NAMES = {
  h: 'how far ahead', lprice: 'price level', spread: 'buy–sell spread', spgap: 'spread vs usual', act: 'trading activity',
  flowimb: 'buy vs sell flow', bookimb: 'order book lean', side: 'buy or sell side', tod: 'time of day ahead', tod0: 'time of day now',
  dow: 'day of week', seasw: 'SkyBlock season', revDn: 'bounce after a drop', revUp: 'fall after a spike', nDn: 'drops seen', nUp: 'spikes seen',
  mrBeta: 'pull back to normal', rng12: '12h range', vol12: '12h volatility', vol84: '3.5-day volatility', z1: 'last hour vs normal',
  termAge: 'mayor term so far', termLeft: 'mayor term left', evPress: 'event pressure ahead', evDelta: 'event change ahead',
  holT: 'holiday ahead', schT: 'school break ahead', hol0: 'holiday now', sch0: 'school break now', nextSign: 'next mayor', elNear: 'election close',
  dmax84: 'off the 3.5-day high', dmin84: 'off the 3.5-day low', ogap36: 'other side vs 36h', omom6: 'other side 6h move',
  spH: 'hours to a special mayor',
};
const inputName = (n) => INPUT_NAMES[n] ?? (/^gap(\d+)$/.test(n) ? `vs ${n.slice(3)}h average` : /^mom(\d+)$/.test(n) ? `${n.slice(3)}h move` : n);

/** For each learned model, the inputs its trees split on most. */
function leansOn(models) {
  const learned = models.filter((m) => m.training && m.training.topInputs && m.training.topInputs.length);
  if (!learned.length) return '<p class="dimmer" style="margin:0">None of the models picked has learned trees.</p>';
  return `
    <div class="grid model-grid">${learned.map((m) => {
      const top = m.training.topInputs;
      const max = top[0].share;
      return `<div>
        <p class="label" style="margin:0 0 0.5rem;font-family:var(--mono)">${esc(modelName(m.id))}</p>
        <div class="factor-bars">${top.map((x) => `
          <span class="factor-label" data-code="${esc(x.name)}" tabindex="0">${esc(inputName(x.name))}</span>
          <span class="bar"><span style="width:${((100 * x.share) / max).toFixed(0)}%"></span></span>
          <span class="num dim">${formatPct(x.share, 1)}</span>`).join('')}
        </div>
      </div>`;
    }).join('')}</div>
    <p class="dimmer table-note">Share of all splits testing each input. Hover for its code.</p>`;
}

// --- Chart ---------------------------------------------------------------------------------------

function lineChartConfig(el, rows, ids, highlightId) {
  const style = seriesStyle(view.picked);
  const label = (h) => (h < 48 ? `${h}h` : `${Math.round((h / 24) * 10) / 10}d`);
  return new window.Chart(el, {
    type: 'line',
    data: {
      labels: rows.map((r) => label(r.hours)),
      datasets: ids.map((id) => ({
        label: modelName(id),
        data: rows.map((r) => (r[id] === null || r[id] === undefined ? null : r[id] * 100)),
        borderColor: style[id]?.color || cssVar('--text-2'),
        backgroundColor: style[id]?.color || cssVar('--text-2'),
        borderDash: style[id]?.dash || [],
        borderWidth: id === highlightId ? 2.25 : 1.5,
        pointRadius: 2,
        pointHoverRadius: 5,
        pointHoverBorderWidth: 2,
        tension: 0.2,
        spanGaps: false,
      })),
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      animation: { duration: 180 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: cssVar('--text-2'), boxWidth: 12 } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y === null ? '–' : `${c.parsed.y >= 0 ? '+' : ''}${c.parsed.y.toFixed(1)}%`}` } },
      },
      scales: {
        x: { title: { display: true, text: 'How far ahead', color: cssVar('--text-3') }, ticks: { color: cssVar('--text-3'), autoSkip: true, maxRotation: 0 }, grid: { color: cssVar('--line') } },
        y: { title: { display: true, text: 'Skill vs flat (%)', color: cssVar('--text-3') }, ticks: { color: cssVar('--text-3') }, grid: { color: cssVar('--line') } },
      },
    },
  });
}

function drawChart(sb) {
  const el = document.getElementById('score-chart');
  if (chart) { chart.destroy(); chart = null; }
  const byHour = view.tier === 'all' ? sb?.byHour : sb?.byHourTier?.[view.tier] ?? sb?.byHour;
  if (!el || !window.Chart || !byHour?.length) return;
  const ids = view.picked.filter((id) => byHour.some((r) => r[id] !== null && r[id] !== undefined));
  chart = lineChartConfig(el, byHour, ids, payload.default);
}

function drawComparisonChart(c) {
  const el = document.getElementById('comparison-chart');
  if (compChart) { compChart.destroy(); compChart = null; }
  const byHour = c?.byHorizon;
  if (!el || !window.Chart || !byHour?.length) return;
  const ids = view.picked.filter((id) => byHour.some((r) => r[id] !== null && r[id] !== undefined));
  compChart = lineChartConfig(el, byHour, ids, ids[0] ?? payload.default);
}

function numbersCardHtml(d) {
  const trained = d.models.filter((m) => m.training);
  if (!trained.length) return '';
  if (!trained.some((m) => m.id === view.numbersId)) view.numbersId = trained[0].id;
  const active = trained.find((m) => m.id === view.numbersId) ?? trained[0];
  return `
    <div class="toolbar">
      <div class="tabs" role="group" aria-label="Model numbers">${trained.map((m) => `
        <button class="tab" type="button" data-num="${esc(m.id)}" aria-pressed="${m.id === active.id}">${esc(modelName(m.id))}${m.isDefault ? ' <span class="dimmer">·&nbsp;default</span>' : ''}</button>`).join('')}
      </div>
    </div>
    ${numbers(active)}`;
}

// --- Page ----------------------------------------------------------------------------------------

function render(d) {
  const picked = d.models.filter((m) => view.picked.includes(m.id));
  const trained = d.models.filter((m) => m.training);
  if (!trained.some((m) => m.id === view.numbersId)) view.numbersId = trained[0]?.id ?? null;
  const activeNum = trained.find((m) => m.id === view.numbersId);
  body.innerHTML = `
    ${pickerHtml(d.models)}

    <h2 class="section-heading">Live scoreboard</h2>
    <div class="card" id="scoreboard">${scoreboardHtml(d)}</div>

    ${d.comparison?.buckets ? `<h2 class="section-heading">${d.comparison.from && d.comparison.to ? `${formatInt(Math.round((Date.parse(d.comparison.to) - Date.parse(d.comparison.from)) / 86_400_000))}-day comparison (${esc(shortDay(Date.parse(d.comparison.from)))} – ${esc(shortDay(Date.parse(d.comparison.to)))})` : 'Comparison'}</h2><div class="card">${comparisonHtml(d)}</div>` : ''}

    <h2 class="section-heading">Release tests</h2>
    <div class="card">${releaseHtml(picked, d.comparison)}</div>

    <h2 class="section-heading">The models</h2>
    <div class="grid model-grid">${d.models.map(card).join('')}</div>

    ${activeNum ? `<h2 class="section-heading" id="numbers-heading">${esc(modelName(activeNum.id))} by the numbers</h2><div class="card" id="numbers-card">${numbersCardHtml(d)}</div>` : ''}

    <h2 class="section-heading">What each model reads</h2>
    <div class="card">${picked.length ? inputsTable(d.inputs, picked.map((m) => m.id)) : '<p class="dimmer" style="margin:0">Pick a model above.</p>'}</div>

    <h2 class="section-heading">Training</h2>
    <div class="card">${picked.length ? trainingTable(picked) : '<p class="dimmer" style="margin:0">Pick a model above.</p>'}</div>

    <h2 class="section-heading">What each model leans on most</h2>
    <div class="card">${leansOn(picked)}</div>
    ${d.scoreboard?.computedAt ? `<p class="dimmer table-note">Scoreboard updated ${esc(formatLocalTime(d.scoreboard.computedAt))}.</p>` : ''}`;
  drawChart(d.scoreboard);
  drawComparisonChart(d.comparison);
}

/** Re-draws only the scoreboard card (tier, same-days and pair changes), keeping scroll position. */
function renderScoreboard() {
  const el = document.getElementById('scoreboard');
  if (!el) return;
  el.innerHTML = scoreboardHtml(payload);
  drawChart(payload.scoreboard);
}

function renderNumbers() {
  const cardEl = document.getElementById('numbers-card');
  const headEl = document.getElementById('numbers-heading');
  const active = payload.models.find((m) => m.id === view.numbersId);
  if (headEl && active) headEl.textContent = `${modelName(active.id)} by the numbers`;
  if (cardEl) cardEl.innerHTML = numbersCardHtml(payload);
}

body.addEventListener('click', (e) => {
  const pick = e.target.closest('[data-pick]');
  if (pick) {
    const id = pick.dataset.pick;
    view.picked = view.picked.includes(id) ? view.picked.filter((x) => x !== id) : payload.models.map((m) => m.id).filter((x) => x === id || view.picked.includes(x));
    savePicked();
    render(payload);
    return;
  }
  const tier = e.target.closest('[data-tier]');
  if (tier) { view.tier = tier.dataset.tier; renderScoreboard(); return; }
  const num = e.target.closest('[data-num]');
  if (num) { view.numbersId = num.dataset.num; renderNumbers(); }
});
body.addEventListener('change', (e) => {
  if (e.target.id === 'fair-days') { view.fair = e.target.checked; renderScoreboard(); }
  if (e.target.id === 'h2h-a') { view.a = e.target.value; if (view.b === view.a) view.b = null; renderScoreboard(); }
  if (e.target.id === 'h2h-b') { view.b = e.target.value; if (view.a === view.b) view.a = null; renderScoreboard(); }
});

async function load() {
  let res;
  try {
    res = await callWorker('/models');
  } catch (err) {
    renderErrorState(body, 'unreachable');
    return;
  }
  if (res.status !== 200) {
    renderErrorState(body, classifyFailure(null, res.body) || 'unknown');
    return;
  }
  payload = res.body;
  view.picked = loadPicked(payload.models.map((m) => m.id));
  render(payload);
}

window.LucrumTheme.onChange(() => { if (payload) { drawChart(payload.scoreboard); drawComparisonChart(payload.comparison); } });
load();
