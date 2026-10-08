// Trading rules – how changes to the replay trader's rules (worker/src/quant/replay.js) move what
// the models make. Temporary: the results of the 2026-10-08 rule tests, made offline with the
// worker's own trader on stored forecasts and bars, read from rules/results.json. Later the page
// about how the trading algorithm works. No market logic here – it only shows the numbers.
//
// The tables are the Replay page's ("How each model is doing"), one row per rule set; the chart is
// worth over the stretch. "Average" averages the stretches hour by hour (each starts from the same
// capital); a stretch tab shows that one run. Stretch dates are the reader's local dates (CLAUDE.md
// rule 12); the chart's axis is days since the stretch began.
import './shell.js';
import { formatCoins as coinsExact, formatPctSigned, esc, signClass } from './format.js';
import { formatCoinsShort } from './settings.js';
import { morph } from './morph.js';

const $ = (id) => document.getElementById(id);
const formatCoins = (n) => coinsExact(Number.isFinite(n) && Math.abs(n) >= 1000 ? Math.round(n) : n);
const charts = [];
let data = null;
let view = 'avg';

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/** A colour (and, past the fifth, a dash) per row – the Replay page's lane styles. */
function rowStyles(rows) {
  const palette = [css('--accent'), css('--buy'), css('--sell'), css('--loss'), css('--text-2')];
  return rows.map((r, k) => (r.control
    ? { color: css('--text-3'), dash: [4, 3] }
    : { color: palette[k % palette.length], dash: k >= palette.length ? [6, 3] : [] }));
}

/** One row's numbers in the current view: a single stretch, or every stretch together. */
function stats(row) {
  const runs = view === 'avg' ? row.runs : row.runs.filter((r) => String(r.start) === view);
  if (!runs.length) return null;
  const n = runs.length;
  const sum = (k) => runs.reduce((a, r) => a + (r[k] ?? 0), 0);
  const trades = sum('trades');
  const per = (k) => (trades ? runs.reduce((a, r) => a + (r[k] ?? 0) * r.trades, 0) / trades : null);
  const len = Math.min(...runs.map((r) => r.equity.length));
  const equity = Array.from({ length: len }, (_, h) => runs.reduce((a, r) => a + r.equity[h], 0) / n);
  return { worth: sum('worth') / n, realised: sum('realised') / n, trades, wins: sum('wins'), tax: sum('tax') / n,
    fill: per('fill'), hold: per('hold'), drawdown: sum('drawdown') / n, equity, n };
}

function table(sec, styles) {
  const all = sec.rows.map(stats);
  const best = Math.max(...all.filter(Boolean).map((s) => s.worth));
  const cap = data.capital;
  return `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th>Rules</th><th class="num">Worth</th><th class="num">Profit</th><th class="num">Banked</th><th class="num">Trades won</th><th class="num">Typical fill</th><th class="num">Typical hold</th><th class="num">Tax paid</th><th class="num">Worst drop</th></tr></thead>
      <tbody>${sec.rows.map((row, k) => {
        const st = all[k];
        if (!st) return '';
        const p = st.worth - cap;
        return `<tr data-key="${esc(row.name)}">
          <td class="key"><span class="swatch" style="--c:${styles[k].color}"></span>${esc(row.name)}${st.worth === best ? ' <span class="chip chip-accent">ahead</span>' : ''}${row.control ? ' <span class="chip">control</span>' : ''}${row.seen ? ' <span class="chip">seen before</span>' : ''}</td>
          <td class="num">${formatCoins(st.worth)}</td>
          <td class="num ${signClass(p)}">${p >= 0 ? '+' : ''}${formatCoins(p)} (${formatPctSigned(p / cap, 2)})</td>
          <td class="num ${signClass(st.realised)}">${st.realised >= 0 ? '+' : ''}${formatCoins(st.realised)}</td>
          <td class="num">${st.trades ? `${st.wins} of ${st.trades} (${Math.round((100 * st.wins) / st.trades)}%)` : '–'}</td>
          <td class="num">${st.fill === null ? '–' : `${st.fill.toFixed(1)}h`}</td>
          <td class="num">${st.hold === null ? '–' : `${st.hold.toFixed(1)}h`}</td>
          <td class="num">${formatCoins(st.tax)}</td>
          <td class="num ${st.drawdown > 0 ? 'neg' : ''}">${formatPctSigned(-st.drawdown, 1)}</td></tr>`;
      }).join('')}</tbody>
    </table></div></div>
    ${view === 'avg' ? `<p class="dimmer table-note">Coins are the average of the ${data.stretches.length} stretches, each from ${formatCoins(data.capital)}; trades are all of them together.</p>` : ''}`;
}

function chartFor(canvas, sec, styles) {
  const rows = sec.rows.map((row) => stats(row));
  const days = (h) => h / 24;
  return new window.Chart(canvas, {
    type: 'line',
    data: { datasets: [
      ...sec.rows.map((row, k) => ({ label: row.name, data: rows[k] ? rows[k].equity.map((v, h) => ({ x: days(h + 1), y: v })) : [],
        borderColor: styles[k].color, backgroundColor: styles[k].color, borderDash: styles[k].dash, borderWidth: 2, pointRadius: 0, tension: 0.15 })),
      { label: 'Starting capital', data: [{ x: 0, y: data.capital }, { x: data.days, y: data.capital }], borderColor: css('--text-3'), borderDash: [4, 4], borderWidth: 1, pointRadius: 0 },
    ] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
      interaction: { mode: 'index', axis: 'x', intersect: false },
      plugins: {
        legend: { labels: { color: css('--text-2'), boxWidth: 12 } },
        tooltip: { filter: (c) => c.datasetIndex < sec.rows.length, callbacks: { title: (items) => `Day ${items[0].parsed.x.toFixed(1)}`, label: (c) => `${c.dataset.label}: ${formatCoins(c.parsed.y)}` } },
      },
      scales: {
        x: { type: 'linear', min: 0, max: data.days, ticks: { stepSize: 1, color: css('--text-3'), callback: (v) => `day ${v}` }, grid: { color: css('--line') } },
        y: { ticks: { color: css('--text-3'), callback: (v) => formatCoinsShort(v) }, grid: { color: css('--line') } },
      },
    },
  });
}

function render() {
  const local = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  morph($('t-view'), [`<button class="tab" type="button" data-view="avg" aria-pressed="${view === 'avg'}">Average of ${data.stretches.length}</button>`,
    ...data.stretches.map((s) => `<button class="tab" type="button" data-view="${s}" aria-pressed="${view === String(s)}">${esc(local(s))} – ${esc(local(s + data.days * 86400000))}</button>`)].join(''));
  for (const c of charts.splice(0)) c.destroy();
  const host = $('t-sections');
  host.innerHTML = data.sections.map((sec, i) => `
    <h2 class="section-heading">${esc(sec.title)}</h2>
    ${sec.note ? `<p class="dim" style="margin:0 0 0.6rem">${esc(sec.note)}</p>` : ''}
    <div class="card">${table(sec, rowStyles(sec.rows))}</div>
    <h2 class="section-heading">Worth over time</h2>
    <div class="card"><div class="chart-wrap" style="height:260px"><canvas id="t-chart-${i}"></canvas></div></div>`).join('');
  data.sections.forEach((sec, i) => charts.push(chartFor($(`t-chart-${i}`), sec, rowStyles(sec.rows))));
}

async function load() {
  try {
    const res = await fetch('results.json', { cache: 'no-cache' });
    data = await res.json();
  } catch {
    $('t-setup').innerHTML = '<p class="dim" style="margin:0">The results could not be loaded.</p>';
    return;
  }
  const local = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  $('t-setup').innerHTML = `
    <p style="margin:0 0 0.5rem">${esc(data.setup)}</p>
    <p class="dim" style="margin:0">${esc(data.caveat)} Tested ${esc(local(data.generatedAt))}.</p>`;
  $('t-view').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (!b) return;
    view = b.dataset.view;
    render();
  });
  render();
  window.LucrumTheme?.onChange?.(() => render()); // canvases read CSS vars at draw time
}

load();
