// Account page – the direct MC-ID login entry point per docs/PLAN.md's Phase 8 brief: this is a
// *second* real use of GET /auth/mc-id/start beyond what /link/'s device-code confirmation
// already built (docs/CONTRACTS.md's account-linking section), reusing the same session cookie
// and sign-in pattern js/link.js established – not a parallel auth flow.
//
// Assumption, documented since docs/CONTRACTS.md doesn't specify it: GET /auth/mc-id/callback
// redirects the browser back to a `returnTo` URL after setting `lucrum_session`, and includes the
// signed-in player's `uuid` (and `ign`) as query params on that redirect – this is the only way a
// static page can learn its own account's uuid without a dedicated "whoami" endpoint, which isn't
// in the contract. If the worker's actual redirect shape differs, only this file needs updating.
import { WORKER_ORIGIN, callWorker, clearToken, WorkerUnreachableError } from './api.js';
import { renderErrorState, classifyFailure, failureText } from './errors.js';
import { renderProfile } from './portfolio-render.js';
import {
  esc, itemLabel, formatCoins, formatCompact, formatInt, formatLocalShort, formatAge, signClass,
} from './format.js';
import { itemHref } from './shell.js';

const STORAGE_KEY = 'lucrum-account-uuid';

const signinSlot = document.getElementById('signin-slot');
const signoutSlot = document.getElementById('signout-slot');
const signinBtn = document.getElementById('signin-btn');
const signinError = document.getElementById('signin-error');
const privacySlot = document.getElementById('privacy-slot');
const tradesPnlSlot = document.getElementById('trades-pnl-slot');
const profileSlot = document.getElementById('profile-slot');
const tradeSlot = document.getElementById('trade-slot');

let liveClockTimer = null;
let tradesState = {
  pnl: null,
  trades: [],
  total: 0,
  nextCursor: null,
  filterItem: '',
  filterPlan: 'any',
  showVoided: false,
};

function startLiveClock() {
  if (liveClockTimer) clearInterval(liveClockTimer);
  liveClockTimer = setInterval(() => {
    const now = Date.now();
    document.querySelectorAll('[data-live-ts]').forEach((el) => {
      const ts = Number(el.dataset.liveTs);
      if (ts > 0) el.textContent = formatAge(ts, now);
    });
  }, 5_000);
}

function uuidV4() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `web-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

async function loadTradesAndPnl({ append = false } = {}) {
  if (!tradesPnlSlot) return;
  const tz = -new Date().getTimezoneOffset();
  const qs = new URLSearchParams({ limit: '50', plan: tradesState.filterPlan });
  if (tradesState.filterItem) qs.set('item', tradesState.filterItem.trim().toUpperCase().replace(/[\s-]+/g, '_'));
  if (tradesState.showVoided) qs.set('voided', '1');
  if (append && tradesState.nextCursor) qs.set('cursor', tradesState.nextCursor);

  try {
    const [pnlRes, tradesRes] = await Promise.all([
      append && tradesState.pnl ? Promise.resolve({ status: 200, body: tradesState.pnl }) : callWorker(`/me/pnl?tz=${tz}&days=30`),
      callWorker(`/me/trades?${qs.toString()}`),
    ]);
    if (pnlRes.status === 200) tradesState.pnl = pnlRes.body;
    if (tradesRes.status === 200 && tradesRes.body) {
      tradesState.total = tradesRes.body.total ?? 0;
      tradesState.nextCursor = tradesRes.body.nextCursor ?? null;
      tradesState.trades = append
        ? [...tradesState.trades, ...(tradesRes.body.trades || [])]
        : (tradesRes.body.trades || []);
    }
    renderTradesAndPnl();
  } catch (err) {
    // Non-fatal: portfolio section continues to work independently.
  }
}

function renderTradesAndPnl() {
  if (!tradesPnlSlot) return;
  const pnl = tradesState.pnl;
  if (!pnl && tradesState.trades.length === 0) {
    tradesPnlSlot.innerHTML = '';
    return;
  }

  const realToday = pnl?.realised?.today ?? 0;
  const realTotal = pnl?.realised?.total ?? 0;
  const taxTotal = pnl?.taxPaid?.total ?? 0;
  const locked = pnl?.orders?.buyCoinsLocked ?? 0;
  const openOrders = pnl?.orders?.open ?? 0;

  const tradeRows = tradesState.trades.map((t) => {
    const totalCoins = (t.qty != null && t.price != null) ? t.qty * t.price : null;
    const canUndo = (t.source === 'manual' || t.source === 'web') && t.status !== 'voided' && t.kind !== 'void';
    return `
      <tr class="${t.status === 'voided' ? 'dimmer' : ''}">
        <td class="num">
          <span>${esc(formatLocalShort(t.at))}</span>
          <span class="why-line" data-live-ts="${t.at}">${esc(formatAge(t.at))}</span>
        </td>
        <td class="key">
          ${t.item ? `<a href="${itemHref(t.item)}">${esc(t.itemName || itemLabel(t.item))}</a>` : esc(t.itemName || '–')}
          <span class="why-line">
            ${t.inPlan ? '<span class="type-badge">plan</span> ' : ''}
            ${t.status !== 'ok' ? `<span class="thesis-badge warn">${esc(t.status)}</span>` : ''}
          </span>
        </td>
        <td>${esc(t.side ? `${t.side} ` : '')}${esc(t.kind.replace(/_/g, ' '))}</td>
        <td class="num">${t.qty != null ? formatInt(t.qty) : '–'}</td>
        <td class="num">${t.price != null ? formatCoins(t.price) : '–'}</td>
        <td class="num">${totalCoins != null ? formatCompact(totalCoins) : '–'}</td>
        <td class="num ${signClass(t.realisedPnl)}">${t.realisedPnl != null ? `${t.realisedPnl > 0 ? '+' : ''}${formatCompact(t.realisedPnl)}` : '–'}</td>
        <td class="num">
          <span class="dim">${esc(t.source)}</span>
          ${canUndo ? ` <button class="link-btn" data-void-trade="${esc(t.id)}" type="button">Undo</button>` : ''}
        </td>
      </tr>`;
  }).join('');

  const byItemRows = (pnl?.byItem || []).slice(0, 12).map((it) => `
    <tr>
      <td class="key"><a href="${itemHref(it.item)}">${esc(it.label || itemLabel(it.item))}</a></td>
      <td class="num ${signClass(it.realised)}">${it.realised > 0 ? '+' : ''}${formatCompact(it.realised)}</td>
      <td class="num">${formatCompact(it.taxPaid)}</td>
      <td class="num">${formatInt(it.fills)}</td>
      <td class="num">${it.openQty > 0 ? `${formatInt(it.openQty)} (${formatCompact(it.openCost)})` : '–'}</td>
    </tr>`).join('');

  const byDayRows = (pnl?.byDay || []).slice(0, 14).map((d) => `
    <tr>
      <td class="num">${esc(d.day)}</td>
      <td class="num ${signClass(d.realised)}">${d.realised > 0 ? '+' : ''}${formatCompact(d.realised)}</td>
      <td class="num">${formatCompact(d.taxPaid)}</td>
      <td class="num">${formatInt(d.fills)}</td>
    </tr>`).join('');

  tradesPnlSlot.innerHTML = `
    <section class="card" style="margin-bottom:1.25rem">
      <div class="plan-head" style="margin-bottom:0.85rem">
        <div>
          <h2 style="margin:0">Trades &amp; P&amp;L</h2>
          <p class="dim" style="margin:0.2rem 0 0;font-size:0.8rem">
            Append-only trade ledger with FIFO lots and historical mayor tax. Realised figures count confirmed fills only; open lots stay at cost.
          </p>
        </div>
        <button class="btn btn-sm" id="refresh-trades-btn" type="button">Refresh ledger</button>
      </div>

      <div class="hero-figures" style="margin-bottom:1rem">
        <div class="stat"><span class="label">Realised today</span><span class="value lg ${signClass(realToday)}">${realToday > 0 ? '+' : ''}${formatCompact(realToday)}</span><p class="note">local day</p></div>
        <div class="stat"><span class="label">Realised total</span><span class="value lg ${signClass(realTotal)}">${realTotal > 0 ? '+' : ''}${formatCompact(realTotal)}</span><p class="note">FIFO after mayor tax</p></div>
        <div class="stat"><span class="label">Bazaar tax paid</span><span class="value lg">${formatCompact(taxTotal)}</span><p class="note">today: ${formatCompact(pnl?.taxPaid?.today ?? 0)}</p></div>
        <div class="stat"><span class="label">Open orders</span><span class="value lg">${formatInt(openOrders)}</span><p class="note">${formatCompact(locked)} locked in buy orders</p></div>
      </div>

      <div class="ledger-filters">
        <label class="filter">
          <span class="label">Filter item</span>
          <input class="input input-sm" id="trades-item-filter" placeholder="e.g. ENCHANTED_DIAMOND" value="${esc(tradesState.filterItem)}" />
        </label>
        <label class="filter">
          <span class="label">Scope</span>
          <select class="input input-sm" id="trades-plan-filter">
            <option value="any"${tradesState.filterPlan === 'any' ? ' selected' : ''}>All trades</option>
            <option value="yes"${tradesState.filterPlan === 'yes' ? ' selected' : ''}>Plan picks only</option>
            <option value="no"${tradesState.filterPlan === 'no' ? ' selected' : ''}>Outside plan</option>
          </select>
        </label>
        <label class="filter" style="flex-direction:row;align-items:center;gap:0.4rem;padding-top:1rem">
          <input type="checkbox" id="trades-voided-filter"${tradesState.showVoided ? ' checked' : ''} />
          <span class="dim" style="font-size:0.78rem">Show voided</span>
        </label>
      </div>

      <h3 class="sub-heading">Recent trade events (${formatInt(tradesState.total)})</h3>
      ${tradesState.trades.length ? `
        <div class="table-wrap" style="margin-bottom:0.8rem"><div class="table-scroll">
          <table class="ledger">
            <thead><tr>
              <th class="num">When (local)</th><th>Item</th><th>Event</th><th class="num">Qty</th>
              <th class="num">Price</th><th class="num">Total</th><th class="num">Realised P&amp;L</th><th class="num">Source</th>
            </tr></thead>
            <tbody>${tradeRows}</tbody>
          </table>
        </div></div>
        ${tradesState.nextCursor ? '<button class="btn btn-sm" id="trades-load-more" type="button">Load more</button>' : ''}
      ` : '<p class="dim" style="font-size:0.82rem;margin:0 0 0.8rem">No trade events recorded yet. Mark fills on the Plan page or link the Fabric mod.</p>'}

      ${(byItemRows || byDayRows) ? `
        <details class="micro-details">
          <summary>P&amp;L breakdown by item &amp; day</summary>
          <div class="ledger-split">
            ${byItemRows ? `
              <div>
                <h4 class="sub-heading" style="margin-top:0.7rem">By item</h4>
                <div class="table-wrap"><div class="table-scroll">
                  <table class="ledger">
                    <thead><tr><th>Item</th><th class="num">Realised</th><th class="num">Tax</th><th class="num">Fills</th><th class="num">Open (cost)</th></tr></thead>
                    <tbody>${byItemRows}</tbody>
                  </table>
                </div></div>
              </div>` : ''}
            ${byDayRows ? `
              <div>
                <h4 class="sub-heading" style="margin-top:0.7rem">By day (local)</h4>
                <div class="table-wrap"><div class="table-scroll">
                  <table class="ledger">
                    <thead><tr><th class="num">Day</th><th class="num">Realised</th><th class="num">Tax</th><th class="num">Fills</th></tr></thead>
                    <tbody>${byDayRows}</tbody>
                  </table>
                </div></div>
              </div>` : ''}
          </div>
        </details>` : ''}
    </section>`;

  const refreshBtn = document.getElementById('refresh-trades-btn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => loadTradesAndPnl({ append: false }));
  const itemFilter = document.getElementById('trades-item-filter');
  if (itemFilter) {
    itemFilter.addEventListener('change', () => {
      tradesState.filterItem = itemFilter.value;
      loadTradesAndPnl({ append: false });
    });
  }
  const planFilter = document.getElementById('trades-plan-filter');
  if (planFilter) {
    planFilter.addEventListener('change', () => {
      tradesState.filterPlan = planFilter.value;
      loadTradesAndPnl({ append: false });
    });
  }
  const voidedFilter = document.getElementById('trades-voided-filter');
  if (voidedFilter) {
    voidedFilter.addEventListener('change', () => {
      tradesState.showVoided = voidedFilter.checked;
      loadTradesAndPnl({ append: false });
    });
  }
  const moreBtn = document.getElementById('trades-load-more');
  if (moreBtn) moreBtn.addEventListener('click', () => loadTradesAndPnl({ append: true }));

  tradesPnlSlot.querySelectorAll('[data-void-trade]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.voidTrade;
      if (!targetId) return;
      btn.disabled = true;
      await callWorker('/me/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          events: [{ id: uuidV4(), kind: 'void', at: Date.now(), source: 'web', voids: targetId }],
        }),
      });
      loadTradesAndPnl({ append: false });
    });
  });

  startLiveClock();
}

/** A signal the viewer chose to track on the signals page (js/signals.js writes it). */
const DRAFT_KEY = 'lucrum-track-draft';
function takeDraft() {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) { return null; }
}
function clearDraft() {
  try { sessionStorage.removeItem(DRAFT_KEY); } catch (err) { /* nothing to clear */ }
}

const TYPES = ['position', 'spread', 'craft', 'event', 'npc'];
const ENTRY_METHODS = [['buy_order', 'Buy order'], ['instant_buy', 'Instant buy']];

/**
 * "Record a trade": what actually happened, entered by hand – the manual path docs/CONTRACTS.md
 * requires alongside chat parsing. When it comes from a tracked signal, the signal's own figures
 * ride along as `planned` and are shown, never substituted for the actual entry (rule 13).
 */
function renderTradeForm(uuid) {
  const draft = takeDraft();
  const planned = draft && draft.planned;
  tradeSlot.innerHTML = `
    <details class="card trade-card"${draft ? ' open' : ''}>
      <summary><span class="label">Record a trade</span>
        <span class="dim" style="font-size:0.82rem">${draft
    ? `tracking the ${esc(draft.type)} signal on ${esc(itemLabel(draft.item))}`
    : 'enter a fill by hand – chat parsing in the mod does this automatically once it ships'}</span></summary>
      <form class="trade-form" id="trade-form">
        <label class="filter"><span class="label">Item id</span>
          <input class="input input-sm" name="item" required autocomplete="off" spellcheck="false"
                 value="${esc(draft ? draft.item : '')}" placeholder="ENCHANTED_DIAMOND" /></label>
        <label class="filter"><span class="label">Type</span>
          <select class="input input-sm" name="type">${TYPES.map((t) => `<option${draft && draft.type === t ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <label class="filter"><span class="label">Quantity</span>
          <input class="input input-sm num" name="qty" inputmode="numeric" required value="${draft ? esc(String(draft.qty)) : ''}" /></label>
        <label class="filter"><span class="label">Actual entry price</span>
          <input class="input input-sm num" name="entryPrice" inputmode="decimal" required
                 placeholder="${planned ? `planned ${esc(String(planned.entryPrice))}` : 'coins per unit'}" /></label>
        <label class="filter"><span class="label">How it filled</span>
          <select class="input input-sm" name="entryMethod">${ENTRY_METHODS.map(([v, l]) => `<option value="${v}"${planned && planned.entryMethod === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <button class="btn btn-primary btn-sm" type="submit">Record entry</button>
        ${draft ? '<button class="btn btn-sm" type="button" id="drop-draft">Not now</button>' : ''}
        <p class="error-text" id="trade-error" hidden></p>
      </form>
      ${planned ? `<p class="dim" style="font-size:0.8rem;margin:0.6rem 0 0">
        The signal planned ${formatInt(draft.qty)} at ${formatCoins(planned.entryPrice)}${planned.exitPrice ? `, out at ${formatCoins(planned.exitPrice)}` : ''}.
        That plan is stored as <b>planned</b>; enter the price you actually paid.</p>` : ''}
    </details>`;

  const form = document.getElementById('trade-form');
  const drop = document.getElementById('drop-draft');
  if (drop) drop.addEventListener('click', () => { clearDraft(); renderTradeForm(uuid); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('trade-error');
    errEl.hidden = true;
    const qty = Number(String(form.qty.value).replace(/,/g, ''));
    const entryPrice = Number(String(form.entryPrice.value).replace(/,/g, ''));
    const item = form.item.value.trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (!item || !(qty > 0) || !(entryPrice > 0)) {
      errEl.hidden = false;
      errEl.textContent = 'An item id, a quantity and the price you actually paid are all needed.';
      return;
    }
    const payload = {
      item, type: form.type.value, direction: 'long', qty,
      actual: { entryPrice, entryMethod: form.entryMethod.value, confirmedBy: 'manual', confirmedAt: Date.now() },
    };
    if (draft && draft.item === item) {
      payload.signalId = draft.signalId;
      payload.planned = draft.planned;
    }
    form.querySelector('button[type=submit]').disabled = true;
    try {
      const { status, body } = await callWorker('/portfolio/positions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (status !== 201) {
        errEl.hidden = false;
        errEl.textContent = failureText(classifyFailure(null, body) || 'unknown', { what: 'Recording the trade' });
        form.querySelector('button[type=submit]').disabled = false;
        return;
      }
      clearDraft();
      renderTradeForm(uuid);
      loadProfile(uuid);
    } catch (err) {
      errEl.hidden = false;
      errEl.textContent = failureText('unreachable');
      form.querySelector('button[type=submit]').disabled = false;
    }
  });
}

/** PATCH the actual exit; returns an error message for the inline form, or null on success. */
async function closePosition(uuid, id, actual) {
  try {
    const { status, body } = await callWorker(`/portfolio/positions/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actual }),
    });
    if (status !== 200) return failureText(classifyFailure(null, body) || 'unknown', { what: 'Closing the position' });
    loadProfile(uuid);
    return null;
  } catch (err) {
    return failureText('unreachable');
  }
}

function storedUuid() {
  try { return localStorage.getItem(STORAGE_KEY); } catch (err) { return null; }
}
function storeUuid(uuid) {
  try { localStorage.setItem(STORAGE_KEY, uuid); } catch (err) { /* no persistence available */ }
}

// Pick up ?uuid= left by the OAuth callback's redirect, then clean the URL so a reload/share of
// this page doesn't leak or re-trigger it.
const params = new URLSearchParams(window.location.search);
const uuidFromRedirect = params.get('uuid');
if (uuidFromRedirect) {
  storeUuid(uuidFromRedirect);
  window.history.replaceState({}, '', window.location.pathname);
}

function renderPrivacyToggle(isPublic, uuid) {
  const shareUrl = new URL(`${document.body.dataset.base}p/?uuid=${encodeURIComponent(uuid)}`, window.location.href).href;
  privacySlot.innerHTML = `
    <div class="privacy-toggle">
      <span class="status-dot ${isPublic ? 'is-gain' : ''}"></span>
      <div class="desc">
        Your profile is <strong>${isPublic ? 'public' : 'private'}</strong>.
        ${isPublic
    ? `Anyone with the link can read it without signing in: <a href="${esc(shareUrl)}">${esc(shareUrl)}</a>`
    : 'Only you can read it. Private means private – there is no partial or redacted view.'}
      </div>
      <button class="btn btn-sm" id="toggle-public-btn" type="button">
        Make ${isPublic ? 'private' : 'public'}
      </button>
    </div>
    <p class="error-text" id="toggle-error" hidden></p>`;

  document.getElementById('toggle-public-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const errEl = document.getElementById('toggle-error');
    errEl.hidden = true;
    btn.disabled = true;
    try {
      const { status, body } = await callWorker('/portfolio/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ public: !isPublic }),
      });
      if (status !== 200) {
        btn.disabled = false;
        errEl.hidden = false;
        errEl.textContent = failureText(classifyFailure(null, body) || 'unknown', {
          what: 'The privacy setting',
        });
        return;
      }
      loadProfile(uuid);
    } catch (err) {
      btn.disabled = false;
      errEl.hidden = false;
      errEl.textContent = failureText('unreachable');
    }
  });
}

async function loadProfile(uuid) {
  profileSlot.innerHTML = '<p class="loading-state">Loading your portfolio…</p>';
  let res;
  try {
    res = await callWorker(`/portfolio/${encodeURIComponent(uuid)}`);
  } catch (err) {
    if (err instanceof WorkerUnreachableError) return renderErrorState(profileSlot, 'unreachable');
    throw err;
  }
  const { status, body } = res;
  if (status === 403 || status === 401) {
    profileSlot.innerHTML = '';
    privacySlot.innerHTML = '';
    if (tradesPnlSlot) tradesPnlSlot.innerHTML = '';
    signinSlot.hidden = false;
    signinError.hidden = false;
    signinError.textContent = 'Could not verify you as this account’s owner. Sign in again.';
    return;
  }
  if (status !== 200) {
    privacySlot.innerHTML = '';
    renderErrorState(profileSlot, classifyFailure(null, body) || 'unknown', { uuid, what: 'Your portfolio' });
    return;
  }
  signinSlot.hidden = true;
  signoutSlot.hidden = false;
  renderPrivacyToggle(body.public, uuid);
  if (!tradeSlot.innerHTML) renderTradeForm(uuid);
  renderProfile(profileSlot, body, { owner: true, onClose: (id, actual) => closePosition(uuid, id, actual) });
  loadTradesAndPnl({ append: false });
}

signinBtn.addEventListener('click', async () => {
  signinError.hidden = true;
  const returnTo = encodeURIComponent(window.location.href.split('?')[0]);
  const url = `${WORKER_ORIGIN}/auth/mc-id/start?returnTo=${returnTo}`;
  try {
    const res = await fetch(url, { redirect: 'manual', credentials: 'include' });
    if (res.type === 'opaqueredirect' || res.status === 0) {
      window.location.href = url;
      return;
    }
    let message = 'MC-ID sign-in is not available right now.';
    try {
      const body = await res.json();
      message = body.message || message;
    } catch (err) {
      // Unreadable body, most likely CORS on a non-redirect response – message above stands.
    }
    signinError.hidden = false;
    signinError.textContent = message;
  } catch (err) {
    window.location.href = url;
  }
});

document.getElementById('signout-btn').addEventListener('click', async () => {
  clearToken();
  try { localStorage.removeItem(STORAGE_KEY); } catch (err) { /* nothing stored */ }
  try { await callWorker('/auth/logout', { method: 'POST' }); } catch (err) { /* cookie clears on expiry */ }
  window.location.reload();
});

window.addEventListener('pagehide', () => { if (liveClockTimer) clearInterval(liveClockTimer); });

const uuid = storedUuid();
if (uuid) {
  loadProfile(uuid);
} else {
  // Also attempt GET /me in case the user signed in via cookie on another page.
  callWorker('/me').then(({ status, body }) => {
    if (status === 200 && body?.uuid) {
      storeUuid(body.uuid);
      loadProfile(body.uuid);
    } else {
      signinSlot.hidden = false;
    }
  }).catch(() => {
    signinSlot.hidden = false;
  });
}
