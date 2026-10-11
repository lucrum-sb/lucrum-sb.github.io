// A craft signal's recipe tree as a left-to-right diagram – bought ingredients on the left, the
// crafts they feed in the middle, the item that is sold on the right. Built only from the signal's
// `steps` (docs/CONTRACTS.md, type=craft): every step's `inputs` says whether each ingredient is
// bought or crafted by an earlier step. Signals from before `inputs` existed fall back to each
// step's single `input`. No arithmetic beyond scaling quantities to one finished item.
import { itemHref } from './shell.js';
import { formatCoins, formatCompact, itemLabel, esc } from './format.js';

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

/** The diagram, or '' for a signal with no steps. */
export function craftTree(signal) {
  const steps = signal && Array.isArray(signal.steps) ? signal.steps : [];
  if (!steps.length) return '';
  const byOutput = new Map(steps.map((s, i) => [s.output, i]));

  const box = (item, qty, kind, meta, bottleneck) => `
    <div class="ct-node ct-${kind}${bottleneck ? ' ct-bottleneck' : ''}">
      <span class="ct-name"><span class="ct-qty num">${qtyText(qty)}×</span>
        <a href="${itemHref(item)}">${esc(itemLabel(item))}</a></span>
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
      return `<div class="ct-branch">${box(input.item, qty, 'buy', 'buy order', false)}</div>`;
    }).join('');
    const last = index === steps.length - 1;
    const meta = last
      ? `craft &amp; sell${signal.exit ? ` · ${formatCoins(signal.exit.price)}` : ''}`
      : `craft · ${formatCoins(step.costPerOutput)} each`;
    return `
      <div class="ct-branch">
        <div class="ct-kids">${kids}</div>
        ${box(step.output, need, last ? 'final' : 'craft', meta, index === signal.bottleneckStep)}
      </div>`;
  };

  return `
    <div class="ct-wrap" role="group" aria-label="Craft plan for one ${esc(itemLabel(signal.item))}">
      <div class="ct-tree">${branch(steps.length - 1, 1, 0)}</div>
    </div>
    <p class="ct-legend">
      <span class="ct-key ct-buy"></span>buy
      <span class="ct-key ct-craft"></span>craft
      <span class="ct-key ct-final"></span>sell
      · quantities for one ${esc(itemLabel(signal.item))} · up to
      <span class="num">${formatCompact(signal.maxHourlyThroughput)}</span> an hour, set by the bottleneck
    </p>`;
}
