// A craft signal's recipe tree as a left-to-right diagram – bought ingredients on the left, the
// crafts they feed in the middle, the item that is sold on the right. Built only from the signal's
// `steps` (docs/CONTRACTS.md, type=craft): every step's `inputs` says whether each ingredient is
// bought or crafted by an earlier step. Signals from before `inputs` existed fall back to each
// step's single `input`. No arithmetic beyond scaling quantities to one finished item, and an
// ingredient's fill time to the signal's own size.
//
// Prices are the worker's credible ones (docs/CONTRACTS.md, "Credible prices"): where the board's
// quote was not believed, the price used is shown with the board's struck through beside it.
import { itemHref } from './shell.js';
import { formatCoins, formatCompact, formatFillMinutes, itemLabel, esc } from './format.js';

const BASIS_TEXT = {
  filled: (c, buy) => `The board shows ${formatCoins(c.quote)}, but ${buy ? 'buy orders' : 'sell offers'} have actually filled at ${formatCoins(c.filledAt)} – the median over ${c.filledHours} hours with fills (${formatCompact(c.filledUnits)} units).`,
  typical: (c) => `The board shows ${formatCoins(c.quote)}; priced at its typical level instead.`,
  forecast: (c) => `The board shows ${formatCoins(c.quote)}; Faunus 3 expects ${formatCoins(c.price)} within 12 hours, and the worse of the two is used.`,
  instant: (c, buy) => `Too little has filled at the board's ${buy ? 'buy order' : 'sell offer'} price of ${formatCoins(c.quote)} to believe it – priced at the instant ${buy ? 'buy' : 'sell'} price.`,
};

/** The board's quote, struck through, where the worker did not take it at face value – or ''. */
export function checkNote(check, side, fmt = formatCoins) {
  if (!check || !check.basis || check.basis === 'quote' || !(check.quote > 0)) return '';
  if (fmt(check.quote) === fmt(check.price)) return '';
  const text = (BASIS_TEXT[check.basis] || BASIS_TEXT.typical)(check, side === 'buy');
  return ` <s class="ct-chk" title="${esc(text)}">${fmt(check.quote)}</s>`;
}

/** What a credible price is called on a leg: an order, or the instant price when orders do not fill. */
export function legName(check, side) {
  if (check && check.basis === 'instant') return side === 'buy' ? 'instant buy' : 'instant sell';
  return side === 'buy' ? 'buy order' : 'sell offer';
}

/** An item's name in the tree – a shard without the "Shard" its id starts with. */
const nameOf = (id) => itemLabel(String(id).replace(/^SHARD_/, ''));

/** A quantity per finished item: whole numbers as they are, fractions to two places. */
function qtyText(q) {
  if (!Number.isFinite(q)) return '–';
  if (Math.abs(q - Math.round(q)) < 1e-9) return Math.round(q).toLocaleString();
  return q.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function inputsOf(step, index, byOutput) {
  if (Array.isArray(step.inputs) && step.inputs.length) return step.inputs;
  const crafted = byOutput.has(step.input) && byOutput.get(step.input) < index;
  return [{ item: step.input, qty: step.inputQty, from: crafted ? 'craft' : 'buy' }];
}

/**
 * The diagram, or '' for a signal with no steps.
 * @param {object} signal
 * @param {{highlight?: string}} [opts] - a search: nodes whose item matches it are marked
 */
export function craftTree(signal, { highlight = '' } = {}) {
  const q = String(highlight).trim().toLowerCase();
  const hit = (item) => q && `${item} ${nameOf(item)}`.toLowerCase().includes(q);
  const steps = signal && Array.isArray(signal.steps) ? signal.steps : [];
  if (!steps.length) return '';
  const byOutput = new Map(steps.map((s, i) => [s.output, i]));

  const orderQty = Number.isFinite(signal.suggestedQty) ? signal.suggestedQty : null;
  const fillLine = (hours) => (Number.isFinite(hours) && hours > 0 ? `<br>fills ${esc(formatFillMinutes(hours * 60))}` : '');
  const buyMeta = (input) => {
    if (!Number.isFinite(input.unitCost)) return 'buy order';
    const hours = Number.isFinite(input.hoursPerFinal) && orderQty ? input.hoursPerFinal * orderQty : null;
    return `${legName(input.check, 'buy')} · ${formatCoins(input.unitCost)}${checkNote(input.check, 'buy')}${fillLine(hours)}`;
  };

  const box = (item, qty, kind, meta, bottleneck) => `
    <div class="ct-node ct-${kind}${bottleneck ? ' ct-bottleneck' : ''}${hit(item) ? ' ct-hit' : ''}">
      <span class="ct-name"><span class="ct-qty num">${qtyText(qty)}×</span>
        <a href="${itemHref(item)}">${esc(nameOf(item))}</a></span>
      <span class="ct-meta">${meta}${bottleneck ? ' · <span class="ct-flag">bottleneck</span>' : ''}</span>
    </div>`;

  const branch = (index, need, guard) => {
    const step = steps[index];
    const kids = inputsOf(step, index, byOutput).map((input) => {
      const qty = (input.qty / step.outputQty) * need;
      const from = byOutput.get(input.item);
      if (input.from === 'craft' && from !== undefined && from < index && guard < 12) {
        return branch(from, qty, guard + 1);
      }
      return `<div class="ct-branch">${box(input.item, qty, 'buy', buyMeta(input), false)}</div>`;
    }).join('');
    const last = index === steps.length - 1;
    const make = signal.type === 'fusion' ? 'fuse' : 'craft';
    const exit = signal.exit;
    const meta = last
      ? `${make} &amp; ${exit ? `${legName(exit.check, 'sell').replace('sell offer', 'sell')} · ${formatCoins(exit.price)}${checkNote(exit.check, 'sell')}` : 'sell'}${fillLine(signal.fillHours && signal.fillHours.sell)}`
      : `${make} · ${formatCoins(step.costPerOutput)} each`;
    return `
      <div class="ct-branch">
        <div class="ct-kids">${kids}</div>
        ${box(step.output, need, last ? 'final' : 'craft', meta, index === signal.bottleneckStep)}
      </div>`;
  };

  const noun = signal.type === 'fusion' ? 'Fusion' : 'Craft';
  return `
    <div class="ct-wrap" role="group" aria-label="${noun} plan for one ${esc(itemLabel(signal.item))}">
      <div class="ct-tree">${branch(steps.length - 1, 1, 0)}</div>
    </div>
    <p class="ct-legend">
      <span class="ct-key ct-buy"></span>buy
      <span class="ct-key ct-craft"></span>${noun.toLowerCase()}
      <span class="ct-key ct-final"></span>sell
      · quantities for one ${esc(itemLabel(signal.item))} · up to
      <span class="num">${formatCompact(signal.maxHourlyThroughput)}</span> an hour, set by the bottleneck${
  signal.fillHours ? ` · ${formatCompact(orderQty)} fill in ${esc(formatFillMinutes(signal.fillHours.total * 60))} both sides` : ''}
    </p>`;
}
