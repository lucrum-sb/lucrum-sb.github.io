// Replay – the model trading a stretch of the bazaar's past, played back sped up (worker
// POST /replay, quant/replay.js). The worker does all the trading; this page only asks for 12-hour
// chunks ahead of the playback clock and shows what had happened by that moment. Every time is the
// reader's local time (CLAUDE.md rule 12).
//
// Several models can trade the same stretch side by side: each is its own chain of /replay calls
// (one "lane"), all with the same start, capital, slots and item list – the first lane's universe is
// handed to the others – so the chart and the summary compare like with like. The clock only moves
// as far as every lane has loaded.
import { callWorker } from './api.js';
import { computeFor, pcOriginFor } from './compute.js';
import { formatCoins as coinsExact, formatLocalShort, formatPctSigned, itemLabel, modelName, esc, signClass } from './format.js';
import { itemHref } from './shell.js';
import { getSettings, parseCoins, formatCoinsShort } from './settings.js';
import { morph } from './morph.js';

const HOUR = 3_600_000;
/** Whole coins from 1,000 up – a tenth of a coin means nothing on a 100m worth – exact below. */
const formatCoins = (n) => coinsExact(Number.isFinite(n) && Math.abs(n) >= 1000 ? Math.round(n) : n);
const DAY = 24 * HOUR;
const $ = (id) => document.getElementById(id);

// The live parts of the page are redrawn several times a second while a replay plays: each is
// updated in place (morph.js), so what is under the pointer keeps its hover and takes its click.
const written = new WeakMap();
function setHtml(el, html) {
  if (written.get(el) === html) return;
  morph(el, html);
  written.set(el, html);
}

let run = null; // the replay in progress
let chart = null;
let models = []; // GET /models: { id, isDefault, training }
let picked = [];
const PICK_KEY = 'lucrum-replay-models';
const MAX_MODELS = 8;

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
    models = body.models;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(PICK_KEY) || 'null'); } catch { /* no storage */ }
    const ids = models.map((m) => m.id);
    picked = Array.isArray(saved) ? saved.filter((id) => ids.includes(id)) : [];
    if (!picked.length) picked = [models.find((m) => m.isDefault)?.id ?? ids[0]];
    renderPicker();
  } catch { /* the built-in default stays */ }
})();

function renderPicker() {
  $('r-models').innerHTML = models.map((m) => `
    <button class="tab" type="button" data-pick="${esc(m.id)}" aria-pressed="${picked.includes(m.id)}">${esc(modelName(m.id))}${m.isDefault ? ' <span class="dimmer">·&nbsp;default</span>' : ''}</button>`).join('');
}

$('r-models').addEventListener('click', (e) => {
  const id = e.target.closest('[data-pick]')?.dataset.pick;
  if (!id) return;
  if (picked.includes(id)) { if (picked.length > 1) picked = picked.filter((x) => x !== id); }
  else if (picked.length < MAX_MODELS) picked = [...picked, id];
  // Keep the /models order so a model's colour does not depend on the order it was clicked in.
  picked = models.map((m) => m.id).filter((x) => picked.includes(x));
  try { localStorage.setItem(PICK_KEY, JSON.stringify(picked)); } catch { /* no storage */ }
  renderPicker();
});

$('r-focus').addEventListener('click', (e) => {
  const id = e.target.closest('[data-focus]')?.dataset.focus;
  if (!id || !run) return;
  run.focus = id;
  run.feedShown = null; // redraw the feed for the newly focused model
  lastRender = 0;
});

/** The last moment a model's training saw, or null for one that was not trained (Saturn 1). */
const trainedTo = (id) => models.find((m) => m.id === id)?.training?.to ?? null;

$('r-go').addEventListener('click', start);
$('r-pause').addEventListener('click', () => {
  if (!run) return;
  run.playing = !run.playing;
  $('r-pause').textContent = run.playing ? 'Pause' : 'Resume';
});
$('r-speed').addEventListener('change', () => {
  $('r-skip').disabled = $('r-speed').value === '0';
  if (run) run.minPerDay = Number($('r-speed').value);
});
// Skip to the end: play as fast as the chunks arrive (forecasts made ahead of time make that seconds).
$('r-skip').addEventListener('click', () => {
  if (!run) return;
  run.minPerDay = 0;
  run.playing = true;
  $('r-speed').value = '0';
  $('r-skip').disabled = true; // already as fast as it goes
  $('r-pause').textContent = 'Pause';
});
$('r-presets').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.dataset.from) {
    $('r-start').value = toLocalInput(Date.parse(btn.dataset.from));
    if (btn.dataset.len) $('r-days').value = btn.dataset.len;
    if (models.length) {
      picked = models.map((m) => m.id).slice(0, MAX_MODELS);
      try { localStorage.setItem(PICK_KEY, JSON.stringify(picked)); } catch { /* no storage */ }
      renderPicker();
    }
    markPreset(btn.dataset.from);
    return;
  }
  const days = Number(btn.dataset.ago);
  if (!days) return;
  $('r-start').value = toLocalInput(Math.floor((Date.now() - days * DAY) / HOUR) * HOUR);
  markPreset(days);
});
/** Shows which "go back" button the start time came from; a hand-typed start clears it. */
function markPreset(key) {
  for (const b of $('r-presets').querySelectorAll('button')) {
    const active = b.dataset.from ? b.dataset.from === key : Number(b.dataset.ago) === key;
    b.setAttribute('aria-pressed', String(active));
  }
}
let selectedAlg = (() => {
  const q = new URLSearchParams(window.location.search).get('alg');
  return ['active', 'directional', 'default', 'away'].includes(q) ? q : 'default';
})();
function markAlg(id) {
  selectedAlg = id;
  for (const b of document.querySelectorAll('#r-algs [data-alg]')) {
    b.setAttribute('aria-pressed', String(b.dataset.alg === id));
  }
}
$('r-algs')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-alg]');
  if (b) markAlg(b.dataset.alg);
});
markAlg(selectedAlg);

$('r-start').addEventListener('input', () => markPreset(null));
markPreset(7);

function start() {
  const from = Math.floor(new Date($('r-start').value).getTime() / HOUR) * HOUR;
  const days = Number($('r-days').value);
  const capital = parseCoins($('r-capital').value);
  const note = $('r-note');
  if (!Number.isFinite(from)) { note.textContent = 'Pick a start time.'; return; }
  if (!(capital > 0)) { note.textContent = 'Enter your capital, e.g. 100m.'; return; }
  const end = Math.min(from + days * DAY, Math.floor((Date.now() - HOUR) / HOUR) * HOUR);
  if (end - from < 6 * HOUR) { note.textContent = 'That is too recent – the replay needs past hours to trade through.'; return; }
  const ids = picked.length ? picked : ['silvanus-2.2'];
  note.textContent = '';
  if (run) run.stopped = true;
  run = {
    from, end, capital, flipper: Number($('r-flipper').value), alg: selectedAlg,
    minPerDay: Number($('r-speed').value), clock: from, universe: null, playing: true,
    stopped: false, mayors: [], lastFrame: performance.now(), focus: ids[0], feedShown: null, feedCount: 0,
    lanes: ids.map((model) => ({
      model, state: null, next: from, loadedTo: from, events: [], equity: [], shown: 0, fetching: false,
      error: null, open: new Map(), trades: [], feed: [], feedTotal: 0, slots: 14,
      inSample: trainedTo(model) !== null && from < trainedTo(model),
    })),
  };
  $('replay-body').hidden = false;
  $('r-pause').hidden = false;
  $('r-skip').hidden = false;
  $('r-skip').disabled = $('r-speed').value === '0';
  $('r-pause').textContent = 'Pause';
  $('r-go').textContent = 'Start again';
  $('r-feed').innerHTML = '';
  $('r-focus-wrap').hidden = ids.length < 2;
  $('r-compare-wrap').hidden = ids.length < 2;
  setupChart(run);
  pump(run);
  requestAnimationFrame((t) => frame(run, t));
}

/** What the clock is waiting for: which models are still trading the next stretch, and how far
 * each has got – a first run of a stretch computes its forecasts, ~10–40 s per 6 hours a model. */
function waitingText(r) {
  const behind = live(r).filter((l) => l.fetching && l.loadedTo <= r.clock + HOUR);
  const names = behind.map((l) => modelName(l.model)).join(', ');
  return `Waiting for ${names || 'the models'} to trade the next 6 hours… About a second where forecasts are ready, ~10–40 s where they are not yet.`;
}

/** Lanes still running – a lane whose request failed drops out rather than freezing the clock. */
const live = (r) => r.lanes.filter((l) => !l.error);
const loadedTo = (r) => Math.min(...live(r).map((l) => l.loadedTo), r.end);

// --- Data --------------------------------------------------------------------------------------

/** A chunk whose forecasts are not made yet takes ~10–40 s; nothing healthy takes this long. */
const REQUEST_TIMEOUT_MS = 90_000;
/** ...except Janus on Lucas's PC (compute.js), which simulates every forecast it has not stored yet. */
const PC_TIMEOUT_MS = 30 * 60_000;

async function fetchChunk(r, l) {
  if (l.fetching || l.next >= r.end || r.stopped) return;
  l.fetching = true;
  const hours = Math.min(6, Math.round((r.end - l.next) / HOUR));
  const body = l.state
    ? { from: l.next, hours, state: l.state, universe: r.universe, model: l.model, alg: r.alg }
    : { from: l.next, hours, capital: r.capital, flipper: r.flipper, model: l.model, alg: r.alg, ...(r.universe ? { universe: r.universe } : {}) };
  try {
    // A busy or redeploying worker fails a request now and then: try twice more before giving up.
    let res;
    // A request is given up after REQUEST_TIMEOUT_MS: one cut off without an error (a deploy mid-
    // request, a dropped connection) would otherwise hold its model – and the clock – forever.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const compute = computeFor(l.model);
        res = await callWorker('/replay', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), compute,
          signal: AbortSignal.timeout(compute && pcOriginFor(compute) ? PC_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
        });
      } catch (err) { res = null; }
      if (r.stopped) return;
      if (res && res.status < 500) break;
      if (attempt < 3) await new Promise((ok) => setTimeout(ok, 3000 * (attempt + 1)));
    }
    if (!res) throw new Error('no response');
    if (res.status !== 200) {
      l.error = res.body?.message || `The worker said ${res.status}.`;
      return;
    }
    const d = res.body;
    l.state = d.state;
    r.universe ??= d.universe;
    l.slots = d.slots;
    l.next = d.next;
    l.loadedTo = d.to;
    l.events.push(...d.events);
    // A chunk can repeat the hour the last one ended on; a second point at the same time would
    // show that model twice in the chart's tooltip.
    for (const p of d.equity) if (!l.equity.length || p.t > l.equity.at(-1).t) l.equity.push(p);
    for (const m of d.mayors || []) if (!r.mayors.some((x) => x.termStart === m.termStart)) r.mayors.push(m);
  } catch (err) {
    l.error = 'The worker did not respond – check your connection and start again.';
  } finally {
    l.fetching = false;
  }
  // Straight on to the next chunk if it is due – not via a frame or a timer, which a background
  // tab pauses or slows.
  if (!r.stopped) pump(r);
}

// --- Playback ----------------------------------------------------------------------------------

// A browser stops animation frames in a background tab and slows its timers to about one a
// minute after a few minutes, so the replay is driven two ways: frames draw it while the tab is in
// view, and a once-a-second timer moves the clock while it is not. Loading never waits on either:
// each chunk that arrives asks for the next one itself, and in a hidden tab every model keeps
// loading to the end – coming back finds the run loaded, not stalled where it was left.
function frame(r, now) {
  if (r.stopped) return;
  advance(r, now);
  render(r);
  requestAnimationFrame((t) => frame(r, t));
}
setInterval(() => { if (document.hidden && run && !run.stopped) advance(run, performance.now()); }, 1000);

/** Moves the clock by the real time since the last call, then folds in what it has reached. */
function advance(r, now) {
  const dt = now - r.lastFrame;
  r.lastFrame = now;
  if (r.playing && r.clock < r.end && live(r).length) {
    // 0 is "as fast as it loads": the clock runs straight to whatever every model has traded.
    const step = r.minPerDay > 0 ? dt * (DAY / (r.minPerDay * 60_000)) : Infinity;
    r.clock = Math.min(r.clock + step, loadedTo(r), r.end);
  }
  pump(r);
  for (const l of r.lanes) apply(r, l);
}

/** Asks for each model's next chunk well before the clock reaches the end of what it has loaded –
 * capped at 3 concurrent requests so 7–8 models side-by-side don't spike a single Worker isolate. */
const MAX_CONCURRENT = 3;
function pump(r) {
  let inFlight = r.lanes.filter((l) => l.fetching).length;
  const due = r.lanes
    .filter((l) => !l.fetching && !l.error && l.next < r.end && (document.hidden || l.loadedTo - r.clock < 18 * HOUR))
    .sort((a, b) => a.loadedTo - b.loadedTo);
  for (const l of due) {
    if (inFlight >= MAX_CONCURRENT) break;
    inFlight++;
    fetchChunk(r, l);
  }
}

/** Fold every event up to the clock into a lane's open books, feed and finished trades. */
function apply(r, l) {
  const lines = [];
  while (l.shown < l.events.length && l.events[l.shown].t <= r.clock) {
    const e = l.events[l.shown++];
    const tr = l.open.get(e.id) || { id: e.id, item: e.item };
    if (e.kind === 'buy-order') Object.assign(tr, { stage: 'buying', qty: e.qty, done: 0, entry: e.price, target: e.target, expectPct: e.expectPct, placedT: e.t });
    if (e.kind === 'buy-fill') tr.done = e.done;
    if (e.kind === 'sell-offer') Object.assign(tr, { stage: 'selling', qty: e.qty, done: 0, offerT: e.t });
    if (e.kind === 'sell-fill' || e.kind === 'forced-sale') tr.done = e.done;
    if (e.kind === 'relist') tr.target = e.price;
    if (e.kind === 'buy-cancel' && e.none) l.open.delete(e.id);
    else if (e.kind === 'closed') { l.open.delete(e.id); l.trades.unshift(e); }
    else l.open.set(e.id, tr);
    lines.push(feedLine(e));
  }
  if (lines.length) {
    l.feed = [...lines.reverse(), ...l.feed].slice(0, FEED_MAX);
    l.feedTotal += lines.length;
  }
}

/** The summary numbers for one lane at the clock. */
function laneStats(r, l) {
  const eq = l.equity.filter((p) => p.t <= r.clock);
  const last = eq.at(-1);
  const worth = last ? last.value : r.capital;
  const closed = l.trades;
  const avg = (k) => (closed.length ? closed.reduce((n, t) => n + t[k], 0) / closed.length : null);
  return {
    eq, last, worth, closed,
    wins: closed.filter((t) => t.net > 0).length,
    realised: closed.reduce((n, t) => n + t.net, 0),
    tax: closed.reduce((n, t) => n + t.tax, 0),
    fill: avg('fillHours'), hold: avg('holdHours'),
  };
}

/** A colour (and, past the fifth, a dash) per model, the same way the Models page draws them. */
function laneStyles(lanes) {
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const palette = [css('--accent'), css('--buy'), css('--sell'), css('--loss'), css('--text-2')];
  return lanes.map((l, k) => (l.model === 'saturn-1.0'
    ? { color: css('--text-3'), dash: [4, 3] }
    : { color: palette[k % palette.length], dash: k >= palette.length ? [6, 3] : [] }));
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
    case 'forced-sale': text = `<span class="neg">Held 14 days without reaching the target – sold ${units(e.qty)} ${name(e.item)} at the market, ${formatCoins(e.price)}</span>`; break;
    case 'closed': text = `<b class="${signClass(e.net)}">${e.net >= 0 ? 'Profit' : 'Loss'} ${formatCoins(Math.abs(e.net))}</b> on ${name(e.item)} (${formatPctSigned(e.pct / 100, 1)}, tax ${formatCoins(e.tax)}) – filled in ${e.fillHours}h, held ${e.holdHours}h`; break;
    default: text = esc(e.kind);
  }
  return `<div class="replay-line replay-${esc(e.kind)}">${when}<span>${text}</span></div>`;
}

const FEED_MAX = 300;
let lastRender = 0;
function render(r) {
  const now = performance.now();
  if (now - lastRender < 120) return; // ~8 redraws a second is plenty
  lastRender = now;
  const done = r.clock >= r.end;
  const focus = r.lanes.find((l) => l.model === r.focus) ?? r.lanes[0];
  const many = r.lanes.length > 1;
  $('r-clock').textContent = new Date(r.clock).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  $('r-bar').style.width = `${(100 * (r.clock - r.from)) / (r.end - r.from)}%`;
  const mayor = r.mayors.find((m) => m.termStart <= r.clock && r.clock < m.termEnd);
  $('r-mayor').textContent = mayor?.name ? `Mayor ${mayor.name}` : '';
  const failed = r.lanes.filter((l) => l.error);
  // The waiting note only shows after a second of real waiting: a clock that catches up with the
  // data for a moment between chunks would otherwise flash it on and off every few frames.
  const waiting = !done && r.clock >= loadedTo(r) - 1 && r.lanes.some((l) => l.fetching);
  if (!waiting) r.waitSince = null;
  else r.waitSince ??= now;
  $('r-status').textContent = !live(r).length ? failed[0].error
    : done ? 'Finished.'
    : waiting && now - r.waitSince > 1000 ? waitingText(r)
    : r.playing ? '' : 'Paused.';
  if (done) { $('r-pause').hidden = true; $('r-skip').hidden = true; }

  const stats = new Map(r.lanes.map((l) => [l, laneStats(r, l)]));
  const styles = laneStyles(r.lanes);
  const inSample = r.lanes.filter((l) => l.inSample);
  $('r-insample').hidden = !inSample.length;
  const list = inSample.map((l) => `<b>${esc(modelName(l.model))}</b> (trained on prices up to ${esc(formatLocalShort(trainedTo(l.model)))})`);
  const one = inSample.length === 1;
  setHtml($('r-insample'), inSample.length
    ? `${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]} ${one ? 'has' : 'have'} seen this stretch before, so ${one ? 'its' : 'their'} result here will look better than it would live. Start after that to compare fairly.`
    : '');

  const failedNote = failed.length && live(r).length ? `<p class="dimmer table-note">Stopped early: ${failed.map((l) => `${esc(modelName(l.model))} (${esc(l.error)})`).join('; ')}.</p>` : '';
  if (many) {
    const best = Math.max(...r.lanes.filter((l) => !l.error).map((l) => stats.get(l).worth));
    setHtml($('r-compare'), `
      <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
        <thead><tr><th>Model</th><th class="num">Worth</th><th class="num">Profit</th><th class="num">Banked</th><th class="num">Trades won</th><th class="num">Typical fill</th><th class="num">Typical hold</th><th class="num">Tax paid</th></tr></thead>
        <tbody>${r.lanes.map((l, k) => {
          const st = stats.get(l);
          const p = st.worth - r.capital;
          return `<tr data-key="${esc(l.model)}">
            <td class="key"><span class="swatch" style="--c:${styles[k].color}"></span>${esc(modelName(l.model))}${!l.error && st.worth === best && r.clock > r.from ? ' <span class="chip chip-accent">ahead</span>' : ''}${l.inSample ? ' <span class="chip">seen before</span>' : ''}</td>
            <td class="num">${formatCoins(st.worth)}</td>
            <td class="num ${signClass(p)}">${p >= 0 ? '+' : ''}${formatCoins(p)} (${formatPctSigned(p / r.capital, 2)})</td>
            <td class="num ${signClass(st.realised)}">${st.realised >= 0 ? '+' : ''}${formatCoins(st.realised)}</td>
            <td class="num">${st.closed.length ? `${st.wins} of ${st.closed.length} (${Math.round((100 * st.wins) / st.closed.length)}%)` : '–'}</td>
            <td class="num">${st.fill === null ? '–' : `${st.fill.toFixed(1)}h`}</td>
            <td class="num">${st.hold === null ? '–' : `${st.hold.toFixed(1)}h`}</td>
            <td class="num">${formatCoins(st.tax)}</td></tr>`;
        }).join('')}</tbody>
      </table></div></div>${failedNote}`);
    setHtml($('r-focus'), r.lanes.map((l) => `<button class="tab" type="button" data-key="${esc(l.model)}" data-focus="${esc(l.model)}" aria-pressed="${l === focus}">${esc(modelName(l.model))}</button>`).join(''));
  }

  const st = stats.get(focus);
  const { worth, closed, wins, realised, tax, last } = st;
  const tile = (label, value, note = '', cls = '') => `<div class="stat"><span class="label">${esc(label)}</span><span class="value ${cls}">${value}</span><p class="note">${note}</p></div>`;
  setHtml($('r-stats'), [
    tile('Worth', formatCoins(worth), `started with ${formatCoins(r.capital)}`),
    tile('Profit', `${worth - r.capital >= 0 ? '+' : ''}${formatCoins(worth - r.capital)}`, formatPctSigned((worth - r.capital) / r.capital, 2), signClass(worth - r.capital)),
    tile('Banked', `${realised >= 0 ? '+' : ''}${formatCoins(realised)}`, `from ${closed.length} finished trade${closed.length === 1 ? '' : 's'}`, signClass(realised)),
    tile('Trades won', closed.length ? `${wins} of ${closed.length}` : '–', closed.length ? `${Math.round((100 * wins) / closed.length)}%` : ''),
    tile('Typical fill', st.fill === null ? '–' : `${st.fill.toFixed(1)}h`, 'from buy order to filled'),
    tile('Typical hold', st.hold === null ? '–' : `${st.hold.toFixed(1)}h`, 'from filled to sold'),
    tile('Tax paid', formatCoins(tax), 'on every sale'),
    tile('Slots in use', `${focus.open.size} of ${focus.slots}`, `coins free: ${last ? formatCoins(last.cash) : '–'}`),
  ].join(''));

  r.lanes.forEach((l, k) => { chart.data.datasets[k].data = stats.get(l).eq.map((p) => ({ x: p.t, y: p.value })); });
  chart.data.datasets[r.lanes.length].data = [{ x: r.from, y: r.capital }, { x: Math.max(r.clock, r.from + HOUR), y: r.capital }];
  chart.update('none');

  // The feed only grows at the top: new lines are added there and the oldest dropped, so the
  // lines already shown (and their links) are never replaced.
  const feed = $('r-feed');
  const fresh = focus.feedTotal - r.feedCount;
  if (r.feedShown !== focus.model || fresh >= FEED_MAX) {
    feed.innerHTML = focus.feed.join('');
    r.feedShown = focus.model;
    r.feedCount = focus.feedTotal;
  } else if (fresh > 0) {
    feed.insertAdjacentHTML('afterbegin', focus.feed.slice(0, fresh).join(''));
    while (feed.children.length > FEED_MAX) feed.lastElementChild.remove();
    r.feedCount = focus.feedTotal;
  }

  const open = [...focus.open.values()];
  setHtml($('r-open'), open.length ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th>Item</th><th>Stage</th><th class="num">Filled</th><th class="num">Bought at</th><th class="num">Selling at</th><th class="num">Waiting</th></tr></thead>
      <tbody>${open.map((tr) => `<tr data-key="${tr.id}">
        <td>${name(tr.item)}</td>
        <td>${tr.stage === 'buying' ? 'Buy order' : 'Sell offer'}</td>
        <td class="num">${units(tr.done)} / ${units(tr.qty)}</td>
        <td class="num">${formatCoins(tr.entry)}</td>
        <td class="num">${formatCoins(tr.target)}</td>
        <td class="num">${Math.max(0, Math.round((r.clock - (tr.stage === 'buying' ? tr.placedT : tr.offerT)) / HOUR))}h</td></tr>`).join('')}</tbody>
    </table></div></div>` : `<p class="dim" style="margin:0">${focus.shown ? 'Nothing on the books – waiting for a trade worth a slot.' : 'Looking for its first trade…'}</p>`);

  setHtml($('r-trades'), closed.length ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th>Item</th><th class="num">Units</th><th class="num">Bought</th><th class="num">Sold for</th><th class="num">Net</th><th class="num">Expected</th><th class="num">Fill</th><th class="num">Held</th></tr></thead>
      <tbody>${closed.slice(0, 100).map((t) => `<tr data-key="${t.id}">
        <td>${name(t.item)}</td><td class="num">${units(t.qty)}</td><td class="num">${formatCoins(t.entry)}</td>
        <td class="num">${formatCoins(t.proceeds / t.qty)}</td>
        <td class="num ${signClass(t.net)}">${t.net >= 0 ? '+' : ''}${formatCoins(t.net)} (${formatPctSigned(t.pct / 100, 1)})</td>
        <td class="num dim">${formatPctSigned(t.expectPct / 100, 1)}</td><td class="num">${t.fillHours}h</td><td class="num">${t.holdHours}h</td></tr>`).join('')}</tbody>
    </table></div></div>` : '<p class="dim" style="margin:0">None yet.</p>');
}

/** Chart ticks on round local times – every 6 or 12 hours, or every 1–5 days – about 6 of them. */
function timeTicks(from, to) {
  const step = [6, 12, 24, 48, 72, 120].map((h) => h * HOUR).find((st) => (to - from) / st <= 7) ?? 7 * DAY;
  const d = new Date(from);
  d.setMinutes(0, 0, 0);
  d.setHours(step < DAY ? Math.ceil(d.getHours() / (step / HOUR)) * (step / HOUR) : 24); // the next round hour, or midnight
  const out = [];
  for (let t = d.getTime(); t <= to; t += step) if (t >= from) out.push({ value: t });
  return out;
}

function setupChart(r) {
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  if (chart) chart.destroy();
  const styles = laneStyles(r.lanes);
  const many = r.lanes.length > 1;
  chart = new window.Chart($('r-chart'), {
    type: 'line',
    data: { datasets: [
      ...r.lanes.map((l, k) => ({ label: many ? modelName(l.model) : 'Worth', data: [], borderColor: styles[k].color, backgroundColor: styles[k].color, borderDash: styles[k].dash, borderWidth: 2, pointRadius: 0, tension: 0.15 })),
      { label: 'Starting capital', data: [], borderColor: css('--text-3'), borderDash: [4, 4], borderWidth: 1, pointRadius: 0 },
    ] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
      // One hour, every model: the hour nearest the pointer, then each model's point at that same
      // hour (every model's equity is one point an hour from the same start). 'x' mode took every
      // point within a pixel – on a long replay two or three hours of each model at once.
      interaction: { mode: 'index', axis: 'x', intersect: false },
      plugins: {
        legend: { labels: { color: css('--text-2'), boxWidth: 12 } },
        tooltip: { filter: (c) => c.datasetIndex < r.lanes.length, callbacks: { title: (items) => formatLocalShort(items[0].parsed.x), label: (c) => `${c.dataset.label}: ${formatCoins(c.parsed.y)}` } },
      },
      scales: {
        x: { type: 'linear', min: r.from, max: r.end, afterBuildTicks: (axis) => { axis.ticks = timeTicks(r.from, r.end); }, ticks: { color: css('--text-3'), maxRotation: 0, callback: (v) => formatLocalShort(Number(v)) }, grid: { color: css('--line') } },
        y: { ticks: { color: css('--text-3'), callback: (v) => formatCoinsShort(v) }, grid: { color: css('--line') } },
      },
    },
  });
}
