// Alerts page – manages the watchlist js/watchlist.js checks on every page (market figures,
// order-book microstructure from GET /item/:id, calendar windows, and live thesis-flip / target-hit
// alerts from GET /me/plan). Nothing here computes a market figure (CLAUDE.md hard rule 2).
import { callWorker } from './api.js';
import { mountStatusStrip } from './shell.js';
import { esc, itemLabel } from './format.js';
import { FIELDS, getWatchlist, saveWatchlist, addRule, removeRule, describeRule, EVENT_LEAD_MS } from './watchlist.js';
import { parseCoins } from './settings.js';

const slot = document.getElementById('alerts-slot');
const prefill = new URLSearchParams(location.search).get('item');
let authStatus = 'unknown';

function permissionText() {
  if (!('Notification' in window)) return 'This browser cannot show notifications – alerts appear as messages on the page instead.';
  if (Notification.permission === 'granted') return 'Browser notifications are on.';
  if (Notification.permission === 'denied') return 'Notifications are blocked for this site – alerts appear as messages on the page instead.';
  return '';
}

function parseRuleThreshold(field, raw) {
  const f = FIELDS[field];
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  if (f.unit === 'fraction' || f.unit === 'signed_fraction') {
    const hasPct = s.endsWith('%');
    const n = Number(s.replace('%', '').trim());
    if (!Number.isFinite(n)) return NaN;
    if (hasPct) return n / 100;
    return Math.abs(n) > 1 ? n / 100 : n;
  }
  if (f.unit === 'bps') {
    const n = Number(s.replace(/bps$/i, '').trim());
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }
  const parsed = parseCoins(s);
  return parsed === null ? NaN : parsed;
}

function render() {
  const w = getWatchlist();
  const canAsk = 'Notification' in window && Notification.permission === 'default';
  const marketFields = Object.entries(FIELDS).filter(([, f]) => f.source === 'market');
  const itemFields = Object.entries(FIELDS).filter(([, f]) => f.source === 'item');
  const thesisHint = authStatus === 'linked'
    ? 'Signed in – polls GET /me/plan with ?etag= and alerts once per newly flipped or target-hit held pick.'
    : authStatus === 'unlinked'
      ? 'Sign in with MC-ID on the Link page to receive live thesis-flip and target-hit alerts for your saved plan.'
      : 'Polls GET /me/plan when signed in and fires once per newly flipped or target-hit held pick.';

  slot.innerHTML = `
    <section class="card" style="margin-bottom:1rem">
      <span class="label">Add a rule</span>
      <form class="trade-form" id="rule-form">
        <label class="filter"><span class="label">Item id</span>
          <input class="input input-sm" name="item" required autocomplete="off" spellcheck="false" value="${esc(prefill || '')}" placeholder="ENCHANTED_DIAMOND" /></label>
        <label class="filter"><span class="label">Figure</span>
          <select class="input input-sm" name="field">
            <optgroup label="Market figures">
              ${marketFields.map(([k, f]) => `<option value="${k}">${esc(f.label)}</option>`).join('')}
            </optgroup>
            <optgroup label="Order book microstructure">
              ${itemFields.map(([k, f]) => `<option value="${k}">${esc(f.label)}</option>`).join('')}
            </optgroup>
          </select></label>
        <label class="filter"><span class="label">When it goes</span>
          <select class="input input-sm" name="op"><option value="below">below</option><option value="above">above</option></select></label>
        <label class="filter"><span class="label">Threshold</span>
          <input class="input input-sm num" name="value" required inputmode="text" placeholder="e.g. 1.2k, 65%, -40%, 300" /></label>
        <button class="btn btn-primary btn-sm" type="submit">Add</button>
        <p class="error-text" id="rule-error" hidden></p>
      </form>
    </section>

    <section class="card" style="margin-bottom:1rem">
      <label class="filter-check" style="padding:0;margin-bottom:0.55rem">
        <input type="checkbox" id="thesis-toggle"${w.thesisFlips ? ' checked' : ''} />
        <span>Live thesis-flip &amp; target-hit notifications for held picks (requires sign-in)</span>
      </label>
      <p class="dim" style="font-size:0.78rem;margin:0 0 0.75rem 1.45rem">${esc(thesisHint)}</p>
      <label class="filter-check" style="padding:0">
        <input type="checkbox" id="events-toggle"${w.events ? ' checked' : ''} />
        <span>Tell me ${Math.round(EVENT_LEAD_MS / 60000)} minutes before any calendar event opens</span>
      </label>
      <p class="dim" style="font-size:0.82rem;margin:0.65rem 0 0">${esc(permissionText())}
        ${canAsk ? '<button class="btn btn-sm" type="button" id="notify-btn">Allow browser notifications</button>' : ''}</p>
    </section>

    <h2 class="section-heading">Your rules</h2>
    ${w.rules.length ? `<div class="table-wrap"><table class="ledger"><tbody>${w.rules.map((r) => `
      <tr><td class="key"><a href="${document.body.dataset.base}item/?id=${encodeURIComponent(r.item)}">${esc(itemLabel(r.item))}</a>
        <span class="why-line">
          <span class="type-badge">${esc(FIELDS[r.field]?.source === 'item' ? 'order book' : 'market')}</span>
          ${esc(describeRule(r))}
        </span></td>
        <td class="num"><button class="btn btn-sm" type="button" data-remove="${esc(r.id)}">Remove</button></td></tr>`).join('')}</tbody></table></div>`
    : '<p class="empty-state">No rules yet. Add a price, margin, or order-book rule above, or use the watch link on any market row.</p>'}
    <p class="dimmer" style="font-size:0.75rem;margin-top:0.8rem">
      Checked every minute while a Lucrum tab is open, against the worker's own figures. Each rule tells you
      once per crossing and re-arms when the figure moves back.
    </p>`;

  document.getElementById('rule-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const err = document.getElementById('rule-error');
    const item = f.item.value.trim().toUpperCase().replace(/[\s-]+/g, '_');
    const field = f.field.value;
    const value = parseRuleThreshold(field, f.value.value);
    if (!item || !Number.isFinite(value)) {
      err.hidden = false;
      err.textContent = 'An item id and a valid threshold are needed (e.g. 1.2k, 65%, -40% for imbalance, or 300 for bps).';
      return;
    }
    addRule({ item, field, op: f.op.value, value });
    history.replaceState({}, '', location.pathname);
    render();
  });
  document.getElementById('thesis-toggle').addEventListener('change', (e) => { saveWatchlist({ thesisFlips: e.target.checked }); });
  document.getElementById('events-toggle').addEventListener('change', (e) => { saveWatchlist({ events: e.target.checked }); });
  const btn = document.getElementById('notify-btn');
  if (btn) btn.addEventListener('click', async () => { try { await Notification.requestPermission(); } catch (err) { /* ok */ } render(); });
  slot.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => { removeRule(b.dataset.remove); render(); }));
}

mountStatusStrip(document.getElementById('status-strip'));
render();
callWorker('/me').then(({ status }) => {
  authStatus = status === 200 ? 'linked' : 'unlinked';
  render();
}).catch(() => {});
