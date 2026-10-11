// One craft or fusion plan as a card: what it nets, how fast, how long it takes to fill both sides,
// and the recipe tree. Shared by the Craft and Shards pages. Every figure is the worker's
// (docs/CONTRACTS.md, type=craft / type=fusion); this file only lays them out – the one product
// is "per hour", netPerUnit × maxHourlyThroughput, both straight from the signal.
import { itemHref } from './shell.js';
import {
  formatCoins, formatCoinsPrecise, formatCompact, formatPct, formatPctSigned, formatInt,
  formatFillMinutes, itemLabel, esc, signClass,
} from './format.js';
import { craftTree, checkNote, legName } from './craft-tree.js';

/** Coins an hour the plan can make at its bottleneck rate. */
export function perHour(s) {
  return Number.isFinite(s.netPerUnit) && Number.isFinite(s.maxHourlyThroughput) ? s.netPerUnit * s.maxHourlyThroughput : null;
}

const kpi = (label, value, cls = '', note = '') => `
  <div class="stat"><span class="label">${label}</span><span class="value ${cls}">${value}</span>${note ? `<p class="note">${note}</p>` : ''}</div>`;

/**
 * @param {object} s - a type=craft or type=fusion signal
 * @param {object} [opts]
 * @param {string} [opts.title] - display name (a shard's own name); defaults to the item label
 * @param {string} [opts.tag] - extra chip HTML beside the title
 * @param {boolean} [opts.open] - tree shown without a click
 * @param {number} [opts.taxRate] - the response's tax rate, for the footnote
 * @param {string} [opts.highlight] - a search, marked where it appears in the tree
 */
export function planCard(s, { title, tag = '', open = true, taxRate, highlight = '' } = {}) {
  const cap = s.capacity || {};
  const fill = s.fillHours;
  const steps = (s.steps || []).length;
  const noun = s.type === 'fusion' ? 'fusion' : 'craft';
  const fields = [
    ['Entry', `${formatCoins(s.entry && s.entry.price)} · ${esc(legName(s.entry && s.entry.check, 'buy'))}${checkNote(s.entry && s.entry.check, 'buy')}`],
    ['Exit', `${formatCoins(s.exit && s.exit.price)} · ${esc(legName(s.exit && s.exit.check, 'sell'))}${checkNote(s.exit && s.exit.check, 'sell')}`],
    ['Gross / unit', formatCoinsPrecise(s.grossPerUnit)],
    ['Net / unit', formatCoinsPrecise(s.netPerUnit)],
    ['Suggested qty', formatInt(s.suggestedQty)],
    ['Capital tied up', formatCoins(cap.capital)],
    ['Net at qty', formatCoins(cap.net)],
    ['Hands-on time', cap.activeMinutes === undefined ? '–' : `${cap.activeMinutes} min · ${formatCompact(cap.netPerActiveHour)} / hour`],
    ['Buy side fills', fill ? `${esc(formatFillMinutes(fill.buy * 60))} · slowest ${esc(itemLabel(fill.slowestBuy))}` : '–'],
    ['Sell side fills', fill ? esc(formatFillMinutes(fill.sell * 60)) : '–'],
    ['Liquidity', Number.isFinite(s.liquidityScore) ? s.liquidityScore.toFixed(2) : '–'],
    ['Manipulation risk', Number.isFinite(s.manipulationRisk) ? s.manipulationRisk.toFixed(2) : '–'],
  ].map(([l, v]) => `<div><span class="label">${l}</span><span class="value">${v}</span></div>`).join('');

  return `
    <article class="plan-card" data-item="${esc(s.item)}">
      <header class="plan-head">
        <div class="plan-title">
          <h3><a href="${itemHref(s.item)}">${esc(title || itemLabel(s.item))}</a>${tag}</h3>
          <span class="plan-sub">${steps > 1 ? `${steps} ${noun}s deep` : `one ${noun}`} · ${esc(s.item)}</span>
        </div>
        <div class="plan-kpis">
          ${kpi('Per hour', formatCompact(perHour(s)), `${signClass(perHour(s))} glow-pos`, `${formatCompact(s.maxHourlyThroughput)} an hour max`)}
          ${kpi('Net / unit', formatCoins(s.netPerUnit), signClass(s.netPerUnit))}
          ${kpi('Margin', formatPctSigned(s.marginPct), signClass(s.marginPct))}
          ${kpi('Both sides fill', fill ? esc(formatFillMinutes(fill.total * 60)) : '–', '', `for ${formatCompact(s.suggestedQty)}`)}
          ${kpi('Score', Number.isFinite(s.score) ? s.score.toFixed(2) : '–')}
        </div>
      </header>
      <p class="plan-why">${esc(s.why)}</p>
      <details class="plan-tree"${open ? ' open' : ''}>
        <summary>Recipe tree</summary>
        ${craftTree(s, { highlight })}
      </details>
      <details class="plan-more">
        <summary>Every field</summary>
        <div class="detail-grid">${fields}</div>
        <p class="dimmer plan-tax">${Number.isFinite(taxRate) ? `Tax at scoring ${formatPct(taxRate, 2)} · ` : ''}margins are after tax.</p>
      </details>
    </article>`;
}
