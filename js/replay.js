// Replay – the model trading a stretch of the bazaar's past, played back sped up (worker
// POST /replay, quant/replay.js). The worker does all the trading; this page only asks for 12-hour
// chunks ahead of the playback clock and shows what had happened by that moment. Every time is the
// reader's local time (CLAUDE.md rule 12).
import { callWorker } from './api.js';
import { formatCoins as coinsExact, formatLocalShort, formatPctSigned, itemLabel, modelName, esc, signClass } from './format.js';
import { itemHref } from './shell.js';
import { getSettings, parseCoins, formatCoinsShort } from './settings.js';

const HOUR = 3_600_000;
/** Whole coins from 1,000 up – a tenth of a coin means nothing on a 100m worth – exact below. */
const formatCoins = (n) => coinsExact(Number.isFinite(n) && Math.abs(n) >= 1000 ? Math.round(n) : n);
const DAY = 24 * HOUR;
const $ = (id) => document.getElementById(id);

let run = null; // the replay in progress
let chart = null;

// --- Setup -------------------------------------------------------------------------------------

const toLocalInput = (ms) => {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
};
// Default start: a week ago at the top of the hour, far enough back for a 3-day run to fit.
$('r-start').value = toLocalInput(Date.now() - 7 * DAY);
$('r-start').max = toLocalInput(Date.now() - DAY);
const s = getSettings();
$('r-capital').value = formatCoinsShort(s.capital > 0 ? s.capital : 100_000_000);
$('r-flipper').value = String(s.flipper || 0);

(async () => {
  try {
    const { status, body } = await callWorker('/models');
    if (status !== 200 || !Array.isArray(body?.models)) return;
    $('r-model').innerHTML = body.models.map((m) => `<option value="${esc(m.id)}"${m.isDefault ? ' selected' : ''}>${esc(modelName(m.id))}${m.isDefault ? ' (default)' : ''}</option>`).join('');
  } catch { /* the built-in default stays */ }
})();

$('r-go').addEventListener('click', start);
$('r-pause').addEventListener('click', () => {
  if (!run) return;
  run.playing = !run.playing;
  $('r-pause').textContent = run.playing ? 'Pause' : 'Resume';
});
$('r-speed').addEventListener('change', () => { if (run) run.minPerDay = Number($('r-speed').value); });

function start() {
  const from = Math.floor(new Date($('r-start').value).getTime() / HOUR) * HOUR;
  const days = Number($('r-days').value);
  const capital = parseCoins($('r-capital').value);
  const note = $('r-note');
  if (!Number.isFinite(from)) { note.textContent = 'Pick a start time.'; return; }
  if (!(capital > 0)) { note.textContent = 'Enter your capital, e.g. 100m.'; return; }
  const end = Math.min(from + days * DAY, Math.floor((Date.now() - HOUR) / HOUR) * HOUR);
  if (end - from < 6 * HOUR) { note.textContent = 'That is too recent – the replay needs past hours to trade through.'; return; }
  note.textContent = '';
  if (run) run.stopped = true;
  run = {
    from, end, capital, flipper: Number($('r-flipper').value), model: $('r-model').value,
    minPerDay: Number($('r-speed').value), clock: from, loadedTo: from, next: from,
    state: null, universe: null, events: [], equity: [], shown: 0, playing: true, fetching: false,
    stopped: false, error: null, open: new Map(), trades: [], mayors: [], slots: 14, lastFrame: performance.now(),
  };
  $('replay-body').hidden = false;
  $('r-pause').hidden = false;
  $('r-pause').textContent = 'Pause';
  $('r-go').textContent = 'Start again';
  $('r-feed').innerHTML = '';
  setupChart();
  fetchChunk(run);
  requestAnimationFrame((t) => frame(run, t));
}

// --- Data --------------------------------------------------------------------------------------

async function fetchChunk(r) {
  if (r.fetching || r.next >= r.end || r.stopped) return;
  r.fetching = true;
  const hours = Math.min(12, Math.round((r.end - r.next) / HOUR));
  const body = r.state
    ? { from: r.next, hours, state: r.state, universe: r.universe, model: r.model }
    : { from: r.next, hours, capital: r.capital, flipper: r.flipper, model: r.model };
  try {
    const res = await callWorker('/replay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.stopped) return;
    if (res.status !== 200) {
      r.error = res.body?.message || `The worker said ${res.status}.`;
      return;
    }
    const d = res.body;
    r.state = d.state;
    r.universe = d.universe;
    r.slots = d.slots;
    r.next = d.next;
    r.loadedTo = d.to;
    r.events.push(...d.events);
    r.equity.push(...d.equity);
    for (const m of d.mayors || []) if (!r.mayors.some((x) => x.termStart === m.termStart)) r.mayors.push(m);
  } catch (err) {
    r.error = 'The worker did not respond – check your connection and start again.';
  } finally {
    r.fetching = false;
  }
}

// --- Playback ----------------------------------------------------------------------------------

function frame(r, now) {
  if (r.stopped) return;
  const dt = now - r.lastFrame;
  r.lastFrame = now;
  if (r.playing && r.clock < r.end) {
    const simPerReal = DAY / (r.minPerDay * 60_000);
    r.clock = Math.min(r.clock + dt * simPerReal, r.loadedTo, r.end);
  }
  // Ask for the next 12 hours well before the clock reaches the end of what is loaded.
  if (!r.fetching && !r.error && r.next < r.end && r.loadedTo - r.clock < 8 * HOUR) fetchChunk(r);
  apply(r);
  render(r);
  requestAnimationFrame((t) => frame(r, t));
}

/** Fold every event up to the clock into the open books, the feed and the finished trades. */
function apply(r) {
  const feed = $('r-feed');
  const lines = [];
  while (r.shown < r.events.length && r.events[r.shown].t <= r.clock) {
    const e = r.events[r.shown++];
    const tr = r.open.get(e.id) || { id: e.id, item: e.item };
    if (e.kind === 'buy-order') Object.assign(tr, { stage: 'buying', qty: e.qty, done: 0, entry: e.price, target: e.target, expectPct: e.expectPct, placedT: e.t });
    if (e.kind === 'buy-fill') tr.done = e.done;
    if (e.kind === 'sell-offer') Object.assign(tr, { stage: 'selling', qty: e.qty, done: 0, offerT: e.t });
    if (e.kind === 'sell-fill' || e.kind === 'forced-sale') tr.done = e.done;
    if (e.kind === 'relist') tr.target = e.price;
    if (e.kind === 'buy-cancel' && e.none) r.open.delete(e.id);
    else if (e.kind === 'closed') { r.open.delete(e.id); r.trades.unshift(e); }
    else r.open.set(e.id, tr);
    lines.push(feedLine(e));
  }
  if (lines.length) {
    feed.insertAdjacentHTML('afterbegin', lines.reverse().join(''));
    while (feed.children.length > 300) feed.lastElementChild.remove();
  }
}

const name = (item) => `<a href="${esc(itemHref(item))}">${esc(itemLabel(item))}</a>`;
const units = (n) => Number(n).toLocaleString();

function feedLine(e) {
  const when = `<span class="replay-when">${esc(formatLocalShort(e.t))}</span>`;
  let text = '';
  switch (e.kind) {
    case 'buy-order': text = `Buy order: ${units(e.qty)} × ${name(e.item)} at ${formatCoins(e.price)} (${formatCoins(e.coins)} held) – forecast says ${formatPctSigned(e.expectPct / 100, 1)} after tax within ${e.peakAtH}h, selling at ${formatCoins(e.target)}`; break;
    case 'buy-fill': text = `Bought ${units(e.qty)} ${name(e.item)} – ${units(e.done)} of ${units(e.of)} filled`; break;
    case 'buy-cancel': text = e.none ? `Cancelled the ${name(e.item)} order – nothing filled in 12h, ${formatCoins(e.refund)} back` : `Cancelled the unfilled ${units(e.qty)} ${name(e.item)} – ${formatCoins(e.refund)} back, keeping what filled`; break;
    case 'sell-offer': text = `Flipped to a sell offer: ${units(e.qty)} ${name(e.item)} at ${formatCoins(e.price)}`; break;
    case 'relist': text = `Forecast cooled – moved the ${name(e.item)} sell offer from ${formatCoins(e.from)} down to ${formatCoins(e.price)}`; break;
    case 'sell-fill': text = `Sold ${units(e.qty)} ${name(e.item)} at ${formatCoins(e.price)} – ${units(e.done)} of ${units(e.of)}`; break;
    case 'forced-sale': text = `<span class="neg">Held 48h without reaching the target – sold ${units(e.qty)} ${name(e.item)} at the market, ${formatCoins(e.price)}</span>`; break;
    case 'closed': text = `<b class="${signClass(e.net)}">${e.net >= 0 ? 'Profit' : 'Loss'} ${formatCoins(Math.abs(e.net))}</b> on ${name(e.item)} (${formatPctSigned(e.pct / 100, 1)}, tax ${formatCoins(e.tax)}) – filled in ${e.fillHours}h, held ${e.holdHours}h`; break;
    default: text = esc(e.kind);
  }
  return `<div class="replay-line replay-${esc(e.kind)}">${when}<span>${text}</span></div>`;
}

let lastRender = 0;
function render(r) {
  const now = performance.now();
  if (now - lastRender < 120) return; // ~8 redraws a second is plenty
  lastRender = now;
  const done = r.clock >= r.end;
  $('r-clock').textContent = new Date(r.clock).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  $('r-bar').style.width = `${(100 * (r.clock - r.from)) / (r.end - r.from)}%`;
  const mayor = r.mayors.find((m) => m.termStart <= r.clock && r.clock < m.termEnd);
  $('r-mayor').textContent = mayor?.name ? `Mayor ${mayor.name}` : '';
  $('r-status').textContent = r.error ? r.error
    : done ? 'Finished.'
    : r.clock >= r.loadedTo - 1 && r.fetching ? 'The model is trading the next 12 hours…'
    : r.playing ? '' : 'Paused.';
  if (done) $('r-pause').hidden = true;

  const eq = r.equity.filter((p) => p.t <= r.clock);
  const last = eq.at(-1);
  const worth = last ? last.value : r.capital;
  const closed = r.trades;
  const wins = closed.filter((t) => t.net > 0).length;
  const realised = closed.reduce((n, t) => n + t.net, 0);
  const tax = closed.reduce((n, t) => n + t.tax, 0);
  const avg = (k) => (closed.length ? closed.reduce((n, t) => n + t[k], 0) / closed.length : null);
  const tile = (label, value, note = '', cls = '') => `<div class="stat"><span class="label">${esc(label)}</span><span class="value ${cls}">${value}</span><p class="note">${note}</p></div>`;
  $('r-stats').innerHTML = [
    tile('Worth', formatCoins(worth), `started with ${formatCoins(r.capital)}`),
    tile('Profit', `${worth - r.capital >= 0 ? '+' : ''}${formatCoins(worth - r.capital)}`, formatPctSigned((worth - r.capital) / r.capital, 2), signClass(worth - r.capital)),
    tile('Banked', `${realised >= 0 ? '+' : ''}${formatCoins(realised)}`, `from ${closed.length} finished trade${closed.length === 1 ? '' : 's'}`, signClass(realised)),
    tile('Trades won', closed.length ? `${wins} of ${closed.length}` : '–', closed.length ? `${Math.round((100 * wins) / closed.length)}%` : ''),
    tile('Typical fill', avg('fillHours') === null ? '–' : `${avg('fillHours').toFixed(1)}h`, 'from buy order to filled'),
    tile('Typical hold', avg('holdHours') === null ? '–' : `${avg('holdHours').toFixed(1)}h`, 'from filled to sold'),
    tile('Tax paid', formatCoins(tax), 'on every sale'),
    tile('Slots in use', `${r.open.size} of ${r.slots}`, `coins free: ${last ? formatCoins(last.cash) : '–'}`),
  ].join('');

  chart.data.labels = eq.map((p) => p.t);
  chart.data.datasets[0].data = eq.map((p) => p.value);
  chart.data.datasets[1].data = eq.map(() => r.capital);
  chart.update('none');

  const open = [...r.open.values()];
  $('r-open').innerHTML = open.length ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th>Item</th><th>Stage</th><th class="num">Filled</th><th class="num">Bought at</th><th class="num">Selling at</th><th class="num">Waiting</th></tr></thead>
      <tbody>${open.map((tr) => `<tr>
        <td>${name(tr.item)}</td>
        <td>${tr.stage === 'buying' ? 'Buy order' : 'Sell offer'}</td>
        <td class="num">${units(tr.done)} / ${units(tr.qty)}</td>
        <td class="num">${formatCoins(tr.entry)}</td>
        <td class="num">${formatCoins(tr.target)}</td>
        <td class="num">${Math.max(0, Math.round((r.clock - (tr.stage === 'buying' ? tr.placedT : tr.offerT)) / HOUR))}h</td></tr>`).join('')}</tbody>
    </table></div></div>` : `<p class="dim" style="margin:0">${r.shown ? 'Nothing on the books right now – waiting for a trade worth a slot.' : 'Looking for its first trade…'}</p>`;

  $('r-trades').innerHTML = closed.length ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th>Item</th><th class="num">Units</th><th class="num">Bought</th><th class="num">Sold for</th><th class="num">Net</th><th class="num">Expected</th><th class="num">Fill</th><th class="num">Held</th></tr></thead>
      <tbody>${closed.slice(0, 100).map((t) => `<tr>
        <td>${name(t.item)}</td><td class="num">${units(t.qty)}</td><td class="num">${formatCoins(t.entry)}</td>
        <td class="num">${formatCoins(t.proceeds / t.qty)}</td>
        <td class="num ${signClass(t.net)}">${t.net >= 0 ? '+' : ''}${formatCoins(t.net)} (${formatPctSigned(t.pct / 100, 1)})</td>
        <td class="num dim">${formatPctSigned(t.expectPct / 100, 1)}</td><td class="num">${t.fillHours}h</td><td class="num">${t.holdHours}h</td></tr>`).join('')}</tbody>
    </table></div></div>` : '<p class="dim" style="margin:0">None yet.</p>';
}

function setupChart() {
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  if (chart) chart.destroy();
  chart = new window.Chart($('r-chart'), {
    type: 'line',
    data: { labels: [], datasets: [
      { label: 'Worth', data: [], borderColor: css('--accent'), backgroundColor: css('--accent'), borderWidth: 2, pointRadius: 0, tension: 0.15 },
      { label: 'Starting capital', data: [], borderColor: css('--text-3'), borderDash: [4, 4], borderWidth: 1, pointRadius: 0 },
    ] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: css('--text-2'), boxWidth: 12 } },
        tooltip: { callbacks: { title: (items) => formatLocalShort(Number(items[0].label)), label: (c) => `${c.dataset.label}: ${formatCoins(c.parsed.y)}` } },
      },
      scales: {
        x: { ticks: { color: css('--text-3'), maxTicksLimit: 8, callback: (v, i, ticks) => formatLocalShort(Number(chart.data.labels[i])) }, grid: { color: css('--line') } },
        y: { ticks: { color: css('--text-3'), callback: (v) => formatCoinsShort(v) }, grid: { color: css('--line') } },
      },
    },
  });
}
