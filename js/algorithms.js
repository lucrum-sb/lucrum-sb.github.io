// Algorithms – GET /algorithms: every replay trading algorithm, its 14-day real-flow benchmark
// (same items, capital, slots, tax and forecasts), cards, by-the-numbers switcher, rules matrix,
// and exact parameters. Built in the same structure and visual language as js/models.js.
import { callWorker } from './api.js';
import './shell.js';
import { renderErrorState, classifyFailure } from './errors.js';
import { formatCoins, formatInt, formatPct, formatPctSigned, signClass, modelName, esc } from './format.js';

const body = document.getElementById('algorithms-body');
const PICK_KEY = 'lucrum.algorithms.picked';
let chart = null;
let payload = null;
const view = { picked: [], numbersId: null, scale: 'log' };

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function seriesStyle(ids) {
  const palette = [cssVar('--accent'), cssVar('--buy'), cssVar('--sell'), cssVar('--loss'), cssVar('--text-2')];
  const out = {};
  ids.forEach((id, k) => {
    out[id] = { color: palette[k % palette.length], dash: k >= palette.length ? [6, 3] : [] };
  });
  return out;
}

const day = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '–');
const shortDay = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '–');
const pct = (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 1));
const pct2 = (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 2));
const hrs = (v) => (v === null || v === undefined ? '–' : `${v.toFixed(1)}h`);
const defaultTag = (a) => (a.isDefault && a.name.toLowerCase() !== 'default');

const bestText = (vals, fmt, { lower = false, positive = false } = {}) => {
  const ok = vals.filter((v) => Number.isFinite(v));
  if (ok.length < 2) return null;
  const top = lower ? Math.min(...ok) : Math.max(...ok);
  return positive && (!(top > 0) || fmt(top) === fmt(0)) ? null : fmt(top);
};

function loadPicked(ids) {
  const read = (key) => { try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) ? v : null; } catch { return null; } };
  const saved = read(PICK_KEY);
  if (!saved) return ids.slice();
  const known = read(`${PICK_KEY}.known`) ?? ids;
  return ids.filter((id) => saved.includes(id) || !known.includes(id));
}

function savePicked() {
  try {
    localStorage.setItem(PICK_KEY, JSON.stringify(view.picked));
    localStorage.setItem(`${PICK_KEY}.known`, JSON.stringify(payload.algorithms.map((a) => a.id)));
  } catch { /* ignore */ }
}

function pickerHtml(algs) {
  return `
    <div class="model-picker" role="group" aria-label="Algorithms to compare">
      <span class="label">Compare</span>
      <div class="tabs">${algs.map((a) => `
        <button class="tab" type="button" data-pick="${esc(a.id)}" aria-pressed="${view.picked.includes(a.id)}">${esc(a.name)}${defaultTag(a) ? ' <span class="dimmer">·&nbsp;default</span>' : ''}</button>`).join('')}
      </div>
    </div>`;
}

function benchmarkHtml(d) {
  const b = d.benchmark;
  const picked = d.algorithms.filter((a) => view.picked.includes(a.id) && a.benchmark);
  if (!b || !picked.length) return '<p class="dimmer" style="margin:0">Pick an algorithm above.</p>';
  const order = [...picked].sort((x, y) => (y.benchmark.returnPct ?? -9) - (x.benchmark.returnPct ?? -9));
  const style = seriesStyle(d.algorithms.map((a) => a.id));

  const bRet = bestText(order.map((a) => a.benchmark.returnPct), pct, { positive: true });
  const bDay = bestText(order.map((a) => a.benchmark.dailyPct), pct2, { positive: true });
  const bReal = bestText(order.map((a) => a.benchmark.realised), formatCoins, { positive: true });
  const bEnd = bestText(order.map((a) => a.benchmark.endWorth), formatCoins, { positive: true });
  const bWin = bestText(order.map((a) => a.benchmark.winRate), (v) => formatPct(v, 0));
  const bDD = bestText(order.map((a) => a.benchmark.maxDrawdown), (v) => formatPct(v, 1), { lower: true });
  const bHold = bestText(order.map((a) => a.benchmark.avgHoldHours), hrs, { lower: true });
  const bFill = bestText(order.map((a) => a.benchmark.avgFillHours), hrs, { lower: true });

  const rows = order.map((a) => {
    const r = a.benchmark;
    return `<tr>
      <td class="key"><span class="swatch" style="--c:${style[a.id].color}"></span>${esc(a.name)}${defaultTag(a) ? ' <span class="chip chip-accent">default</span>' : ''}</td>
      <td class="num ${signClass(r.returnPct)}${pct(r.returnPct) === bRet ? ' best' : ''}" data-label="Return">${pct(r.returnPct)}</td>
      <td class="num ${signClass(r.dailyPct)}${pct2(r.dailyPct) === bDay ? ' best' : ''}" data-label="Daily">${pct2(r.dailyPct)}/d</td>
      <td class="num ${signClass(r.realised)}${formatCoins(r.realised) === bReal ? ' best' : ''}" data-label="Realised">${formatCoins(r.realised)}</td>
      <td class="num${formatCoins(r.endWorth) === bEnd ? ' best' : ''}" data-label="End worth">${formatCoins(r.endWorth)}</td>
      <td class="num" data-label="Trades">${formatInt(r.trades)}</td>
      <td class="num${r.winRate !== null && formatPct(r.winRate, 0) === bWin ? ' best' : ''}" data-label="Win rate">${r.winRate === null ? '–' : formatPct(r.winRate, 0)}</td>
      <td class="num${formatPct(r.maxDrawdown, 1) === bDD ? ' best' : ''}" data-label="Max DD">${formatPct(r.maxDrawdown, 1)}</td>
      <td class="num dim${hrs(r.avgHoldHours) === bHold ? ' best' : ''}" data-label="Avg hold">${hrs(r.avgHoldHours)}</td>
      <td class="num dim${hrs(r.avgFillHours) === bFill ? ' best' : ''}" data-label="Avg fill">${hrs(r.avgFillHours)}</td>
      <td class="num"><a href="../replay/?alg=${encodeURIComponent(a.id)}">Replay</a></td>
    </tr>`;
  }).join('');

  return `
    <p class="dim card-lede">${esc(b.note || '')}</p>
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr>
        <th>Algorithm</th><th class="num">Return</th><th class="num">Daily</th><th class="num">Realised</th>
        <th class="num">End worth</th><th class="num">Trades</th><th class="num">Win rate</th>
        <th class="num">Max DD</th><th class="num">Avg hold</th><th class="num">Avg fill</th><th class="num"></th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>
    <p class="dimmer table-note">Blue: best in column (${esc(shortDay(Date.parse(b.from)))} – ${esc(shortDay(Date.parse(b.to)))}, ${formatCoins(b.capital)} start, ${esc(modelName(b.model))}).</p>
    <div class="toolbar" style="margin-top:16px;margin-bottom:8px;justify-content:space-between;align-items:center">
      <h3 class="sub-heading" style="margin:0">Equity curve (${formatCoins(b.capital)} start)</h3>
      <div class="tabs" role="group" aria-label="Chart Y-axis scale">
        <button class="tab" type="button" data-scale="log" aria-pressed="${view.scale === 'log'}">Log</button>
        <button class="tab" type="button" data-scale="linear" aria-pressed="${view.scale === 'linear'}">Linear</button>
      </div>
    </div>
    <div class="chart-wrap" style="height:300px"><canvas id="alg-chart"></canvas></div>`;
}

function card(a) {
  return `
    <div class="card model-card${a.isDefault ? ' is-default' : ''}">
      <div class="model-card-head">
        <h2>${esc(a.name)}</h2>
        <a class="chip${a.isDefault ? ' chip-accent' : ''}" href="../replay/?alg=${encodeURIComponent(a.id)}">Try in Replay</a>
      </div>
      <p class="dimmer model-meta">Released ${esc(day(Date.parse(a.released)))}</p>
      <p class="model-summary">${esc(a.summary)}</p>
      <dl class="model-notes">
        <dt>Better at</dt><dd>${esc(a.strengths)}</dd>
        <dt>Worse at</dt><dd>${esc(a.weaknesses)}</dd>
      </dl>
    </div>`;
}

function numbers(a) {
  const r = a.benchmark;
  if (!r) return '';
  const tile = (label, value, note, cls = '') => `<div class="stat"><span class="label">${esc(label)}</span><span class="value lg ${cls}">${value}</span><p class="note">${esc(note)}</p></div>`;
  return `
    <div class="grid grid-3">
      ${tile('14-day return', pct(r.returnPct), `${formatCoins(payload.benchmark.capital)} → ${formatCoins(r.endWorth)}`, signClass(r.returnPct))}
      ${tile('Compounded daily', `${pct2(r.dailyPct)}/d`, `realised ${formatCoins(r.realised)}`, signClass(r.dailyPct))}
      ${tile('Closed trades', formatInt(r.trades), `${r.winRate === null ? '–' : formatPct(r.winRate, 0)} win rate`)}
      ${tile('Max drawdown', formatPct(r.maxDrawdown, 1), 'peak-to-trough equity dip')}
      ${tile('Average hold', hrs(r.avgHoldHours), `avg buy fill ${hrs(r.avgFillHours)}`)}
      ${tile('Bazaar tax paid', formatCoins(r.taxPaid), `${payload.benchmark.slots} order slots, live mayor tax`)}
    </div>`;
}

function numbersCardHtml(d) {
  const algs = d.algorithms.filter((a) => a.benchmark);
  if (!algs.length) return '';
  if (!algs.some((a) => a.id === view.numbersId)) view.numbersId = algs[0].id;
  const active = algs.find((a) => a.id === view.numbersId) ?? algs[0];
  return `
    <div class="toolbar">
      <div class="tabs" role="group" aria-label="Algorithm numbers">${algs.map((a) => `
        <button class="tab" type="button" data-num="${esc(a.id)}" aria-pressed="${a.id === active.id}">${esc(a.name)}${defaultTag(a) ? ' <span class="dimmer">·&nbsp;default</span>' : ''}</button>`).join('')}
      </div>
    </div>
    ${numbers(active)}`;
}

function matrixTable(rows, algs) {
  const cell = (v) => (v === true ? '<span class="pos">✓</span>' : v === false || v === undefined ? '<span class="dimmer">–</span>' : `<span class="dim">${esc(v)}</span>`);
  return `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th></th>${algs.map((a) => `<th class="num">${esc(a.name)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr><td class="key">${esc(r.label)}</td>${algs.map((a) => `<td class="num" data-label="${esc(a.name)}">${cell(r.by[a.id])}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div></div>`;
}

function drawChart(d) {
  const el = document.getElementById('alg-chart');
  if (chart) { chart.destroy(); chart = null; }
  const picked = d.algorithms.filter((a) => view.picked.includes(a.id) && a.benchmark?.curve?.length);
  if (!el || !window.Chart || !picked.length) return;
  const style = seriesStyle(d.algorithms.map((a) => a.id));
  const baseCurve = picked[0].benchmark.curve;
  const labels = baseCurve.map((pt) => new Date(pt.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }));
  const isLog = view.scale === 'log';
  chart = new window.Chart(el, {
    type: 'line',
    data: {
      labels,
      datasets: picked.map((a) => ({
        label: a.name,
        data: a.benchmark.curve.map((pt) => pt.worth / 1e6),
        borderColor: style[a.id].color,
        backgroundColor: style[a.id].color,
        borderDash: style[a.id].dash,
        borderWidth: a.id === 'active' ? 2.25 : 1.75,
        pointRadius: 1.5,
        pointHoverRadius: 5,
        pointHoverBorderWidth: 2,
        tension: 0.2,
      })),
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      animation: { duration: 180 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: cssVar('--text-2'), boxWidth: 12 } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${formatCoins(c.parsed.y * 1e6)}` } },
      },
      scales: {
        x: { ticks: { color: cssVar('--text-3'), autoSkip: true, maxTicksLimit: 10, maxRotation: 0 }, grid: { color: cssVar('--line') } },
        y: {
          type: isLog ? 'logarithmic' : 'linear',
          title: { display: true, text: `Portfolio worth (M coins${isLog ? ', log' : ''})`, color: cssVar('--text-3') },
          ticks: { color: cssVar('--text-3'), callback: (v) => (v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}B` : `${v}M`) },
          grid: { color: cssVar('--line') },
        },
      },
    },
  });
}

function render(d) {
  const picked = d.algorithms.filter((a) => view.picked.includes(a.id));
  if (!d.algorithms.some((a) => a.id === view.numbersId)) view.numbersId = d.algorithms[0]?.id ?? null;
  const activeNum = d.algorithms.find((a) => a.id === view.numbersId);
  body.innerHTML = `
    ${pickerHtml(d.algorithms)}

    <h2 class="section-heading">14-day benchmark (${d.benchmark ? `${esc(shortDay(Date.parse(d.benchmark.from)))} – ${esc(shortDay(Date.parse(d.benchmark.to)))}` : '14d'})</h2>
    <div class="card">${benchmarkHtml(d)}</div>

    <h2 class="section-heading">The algorithms</h2>
    <div class="grid model-grid">${d.algorithms.map(card).join('')}</div>

    ${activeNum?.benchmark ? `<h2 class="section-heading" id="numbers-heading">${esc(activeNum.name)} by the numbers</h2><div class="card" id="numbers-card">${numbersCardHtml(d)}</div>` : ''}

    <h2 class="section-heading">How each algorithm trades</h2>
    <div class="card">${picked.length ? matrixTable(d.rules, picked) : '<p class="dimmer" style="margin:0">Pick an algorithm above.</p>'}</div>

    <h2 class="section-heading">Parameters</h2>
    <div class="card">${picked.length ? matrixTable(d.params, picked) : '<p class="dimmer" style="margin:0">Pick an algorithm above.</p>'}</div>`;
  drawChart(d);
}

function renderNumbers() {
  const cardEl = document.getElementById('numbers-card');
  const headEl = document.getElementById('numbers-heading');
  const active = payload.algorithms.find((a) => a.id === view.numbersId);
  if (headEl && active) headEl.textContent = `${active.name} by the numbers`;
  if (cardEl) cardEl.innerHTML = numbersCardHtml(payload);
}

body.addEventListener('click', (e) => {
  const pick = e.target.closest('[data-pick]');
  if (pick) {
    const id = pick.dataset.pick;
    view.picked = view.picked.includes(id) ? view.picked.filter((x) => x !== id) : payload.algorithms.map((a) => a.id).filter((x) => x === id || view.picked.includes(x));
    savePicked();
    render(payload);
    return;
  }
  const sc = e.target.closest('[data-scale]');
  if (sc) {
    view.scale = sc.dataset.scale === 'linear' ? 'linear' : 'log';
    render(payload);
    return;
  }
  const num = e.target.closest('[data-num]');
  if (num) { view.numbersId = num.dataset.num; renderNumbers(); }
});

async function load() {
  let res;
  try {
    res = await callWorker('/algorithms');
  } catch {
    renderErrorState(body, 'unreachable');
    return;
  }
  if (res.status !== 200) {
    renderErrorState(body, classifyFailure(null, res.body) || 'unknown');
    return;
  }
  payload = res.body;
  view.picked = loadPicked(payload.algorithms.map((a) => a.id));
  render(payload);
}

window.LucrumTheme.onChange(() => { if (payload) drawChart(payload); });
load();
