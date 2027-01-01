// Plan – GET /plan?mode=... and authenticated /me/plans + GET /me/plan + POST /me/events +
// PATCH /me/plan/picks/:id. Every figure, ledger state, and thesis-flip decision is computed in
// the worker (quant/plan.js, quant/ledger.js, quant/policy.js); this page renders the response,
// polls with ?etag= while visible, and dispatches append-only trade events (CLAUDE.md rule 2).
import { callWorker, WorkerUnreachableError } from './api.js';
import { renderErrorState, classifyFailure } from './errors.js';
import { mountStatusStrip, itemHref } from './shell.js';
import {
  formatCoins, formatCompact, formatInt, formatPct, formatPctSigned, formatHoldDays,
  formatFillMinutes, formatAge, methodLabel, itemLabel, esc, signClass,
} from './format.js';
import { getSettings, saveSettings, mountSettingsBar, onSettingsChange, parseCoins, formatCoinsShort } from './settings.js';

const slot = document.getElementById('plan-slot');
const savedSlot = document.getElementById('saved-plan-slot');
const modeTabs = document.querySelectorAll('#mode-tabs [data-mode]');
const budgetPresets = document.querySelectorAll('#plan-budget-presets [data-budget]');
const capitalInput = document.getElementById('plan-capital-input');
const budgetNoteEl = document.getElementById('plan-budget-note');
const setupSummaryEl = document.getElementById('plan-setup-summary');

const POLL_MS = 30_000;
const DEFAULT_PREVIEW_CAPITAL = 50_000_000;

const BINDING_TEXT = {
  slots: 'All of your order slots are filled – upgrading Bazaar Flipper adds 7 more.',
  capital: 'Your full budget is put to work.',
  time: 'Your active time limit is reached – allow more minutes per hour in More options to add crafts.',
  'daily-cap': 'Paced to stay under Hypixel\'s 15B daily Bazaar order limit.',
  opportunities: 'No other trades clear the safety and profit checks with what is left.',
};

const THESIS_LABEL = {
  intact: ['On track', 'ok'],
  weakening: ['Weakening', 'warn'],
  flipped: ['Signal flipped', 'high'],
  target_hit: ['Target hit', 'pos'],
  unknown: ['No live quote', 'dim'],
  closed: ['Closed', 'dim'],
};

const STATE_LABEL = {
  todo: 'To do',
  entry_working: 'Buy working',
  entry_partial: 'Partial fill',
  holding: 'Holding',
  exit_working: 'Sell working',
  exit_partial: 'Exit partial',
  done: 'Done',
  skipped: 'Skipped',
  expired: 'Expired',
};

let savedState = { auth: 'unknown', data: null, etag: null };
let ageTicker = null;
let pollTimer = null;

function uuidV4() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `web-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function setModeUI(mode) {
  modeTabs.forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode)));
}

function syncGuidedUI(cur) {
  const effective = cur.capital > 0 ? cur.capital : DEFAULT_PREVIEW_CAPITAL;
  budgetPresets.forEach((btn) => {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.budget) === effective));
  });
  if (capitalInput && document.activeElement !== capitalInput) {
    capitalInput.value = cur.capital > 0 ? formatCoinsShort(cur.capital) : '';
  }
  if (budgetNoteEl) {
    budgetNoteEl.textContent = cur.capital > 0 ? '' : 'Previewing 50m – pick yours';
  }
  if (setupSummaryEl) {
    const slots = [14, 21, 28][cur.flipper] || 14;
    setupSummaryEl.textContent = `${slots} slots · ${cur.active}m/hr active`;
  }
}

function leg(l, policyNote = '') {
  if (!l) return '–';
  return `${formatCoins(l.price)}<span class="why-line">${esc(methodLabel(l.method))}${l.estFillMinutes ? ` · ${esc(formatFillMinutes(l.estFillMinutes))}` : ''}${policyNote ? ` · ${policyNote}` : ''}</span>`;
}

function policyNotes(p) {
  const pol = p.policy;
  if (!pol) return '';
  const bits = [];
  if (pol.flowSizeMult < 0.99) bits.push(`flow ${Math.round(pol.flowSizeMult * 100)}%`);
  if (pol.microSizeMult < 0.99) bits.push(`book ${Math.round(pol.microSizeMult * 100)}%`);
  if (pol.microReason) bits.push(pol.microReason);
  if (pol.targetHaircutPct > 0.005) bits.push(`target -${Math.round(pol.targetHaircutPct * 100)}%`);
  if (Number.isFinite(pol.fillProb)) bits.push(`fill prob ${formatPct(pol.fillProb, 0)}`);
  if (Number.isFinite(pol.vol24hPct) && pol.vol24hPct >= 0.02) bits.push(`24h vol ${formatPct(pol.vol24hPct, 1)}`);
  return bits.join(' · ');
}

function thesisBadge(status) {
  const [label, cls] = THESIS_LABEL[status] || ['Unknown', 'dim'];
  return `<span class="thesis-badge ${cls}">${esc(label)}</span>`;
}

function startAgeTicker() {
  if (ageTicker) clearInterval(ageTicker);
  ageTicker = setInterval(() => {
    const now = Date.now();
    document.querySelectorAll('[data-live-ts]').forEach((el) => {
      const ts = Number(el.dataset.liveTs);
      if (ts > 0) el.textContent = formatAge(ts, now);
    });
  }, 5_000);
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && savedState.auth === 'linked') {
      loadSavedPlan({ useEtag: true });
    }
  }, POLL_MS);
}

async function postTradeEvents(events) {
  const stamped = events.map((e) => ({
    id: uuidV4(),
    at: Date.now(),
    source: 'web',
    ...e,
  }));
  const { status, body } = await callWorker('/me/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: stamped }),
  });
  if (status === 200 && body?.plan) {
    savedState = { auth: 'linked', data: body.plan, etag: body.plan.etag || null };
    renderSavedPlan();
    return { ok: true, body };
  }
  return { ok: false, status, body };
}

function renderDailyCapBar(capObj) {
  if (!capObj) return '';
  const used = Number(capObj.used || 0);
  const cap = Number(capObj.cap || 15_000_000_000);
  const pct = Math.min(100, Math.max(0, (used / Math.max(1, cap)) * 100));
  const tone = pct >= 85 ? 'is-high' : pct >= 60 ? 'is-warn' : '';
  return `
    <div class="daily-cap-wrap">
      <div class="daily-cap-head">
        <span class="label">Daily order cap (${esc(capObj.assumed || 'rolling 24h')})</span>
        <span class="num">${formatCompact(used)} / ${formatCompact(cap)} (${pct.toFixed(1)}%)</span>
      </div>
      <div class="daily-cap-track" role="progressbar" aria-valuenow="${pct.toFixed(1)}" aria-valuemin="0" aria-valuemax="100">
        <div class="daily-cap-fill ${tone}" style="width:${pct.toFixed(2)}%"></div>
      </div>
    </div>`;
}

function renderUnmatchedSection(unmatched, picks) {
  if (!unmatched || !unmatched.length) return '';
  const pickOptions = (picks || [])
    .filter((p) => p.state !== 'done' && p.state !== 'skipped')
    .map((p) => `<option value="${esc(p.id)}">${esc(itemLabel(p.item))} (${esc(STATE_LABEL[p.state] || p.state)})</option>`)
    .join('');

  const rows = unmatched.map((u) => `
    <tr>
      <td class="key">
        <a href="${itemHref(u.item)}">${esc(u.label || itemLabel(u.item))}</a>
        <span class="why-line">${esc(u.side)} fill · <span data-live-ts="${u.at}">${esc(formatAge(u.at))}</span></span>
      </td>
      <td class="num">${formatInt(u.qty)}</td>
      <td class="num">${formatCoins(u.price)}</td>
      <td class="num">
        <div class="pick-actions">
          ${pickOptions ? `
            <select class="input input-sm unmatched-pick-select" data-event-id="${esc(u.eventId)}" aria-label="Assign to pick">
              <option value="">This was for...</option>
              ${pickOptions}
            </select>
            <button class="btn btn-sm" data-unmatched-assign="${esc(u.eventId)}" type="button">Assign</button>
          ` : ''}
          <button class="btn btn-sm" data-unmatched-dismiss="${esc(u.eventId)}" type="button">Not a Lucrum trade</button>
        </div>
      </td>
    </tr>`).join('');

  return `
    <h3 class="sub-heading" style="margin-top:0.9rem">Unmatched fills (${formatInt(unmatched.length)})</h3>
    <div class="table-wrap" style="margin-bottom:0.8rem"><div class="table-scroll">
      <table class="ledger">
        <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Action</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div></div>`;
}

function renderSavedPlan() {
  if (savedState.auth === 'unlinked') {
    savedSlot.innerHTML = `
      <div class="card card-tight plan-banner">
        <span class="dim">Sign in with MC-ID to save a live plan, record fills in the append-only ledger, and monitor live thesis-flip alerts.</span>
        <a class="btn btn-sm" href="../link/">Link account</a>
      </div>`;
    return;
  }
  if (savedState.auth !== 'linked') {
    savedSlot.innerHTML = '';
    return;
  }

  const { capital, mode } = getSettings();
  const data = savedState.data;
  if (!data) {
    savedSlot.innerHTML = `
      <div class="card card-tight plan-banner">
        <span class="dim">No saved plan yet – start one in <b>${esc(mode === 'directional' ? 'Pure directional' : mode === 'away' ? 'Away' : 'Active')}</b> mode to track picks and live thesis flips.</span>
        <button class="btn btn-primary btn-sm" id="start-plan-btn" type="button"${capital > 0 ? '' : ' disabled'}>Start this plan</button>
      </div>`;
    wirePlanButtons();
    return;
  }

  const heldPicks = [
    ...(data.picks || []).filter((p) => ['entry_working', 'entry_partial', 'holding', 'exit_working', 'exit_partial'].includes(p.state)),
    ...(data.portfolioHeld || []),
  ];
  const todoPicks = (data.picks || []).filter((p) => p.state === 'todo');
  const closedPicks = (data.picks || []).filter((p) => ['done', 'skipped', 'expired'].includes(p.state));
  const sum = data.thesisSummary || {};
  const modeName = data.plan?.modeInfo?.name || data.plan?.mode || 'Active';

  const heldRows = heldPicks.map((p) => {
    const isPortfolio = p.source === 'portfolio';
    const since = p.actual?.entryConfirmedAt || p.updatedAt || p.createdAt;
    const plannedEntry = p.planned?.entry?.price;
    const plannedExit = p.planned?.exit?.price;
    const actualEntry = p.actual?.entryAvg ?? p.actual?.entryPrice;
    const actualQty = p.progress?.entryFilled || p.actual?.qty || p.planned?.qty || 0;
    const exitFilled = p.progress?.exitFilled || 0;
    const remEntry = Math.max(1, Math.round((p.planned?.qty || 0) - (p.progress?.entryFilled || 0)));
    const remExit = Math.max(1, Math.round(actualQty - exitFilled));
    const live = p.live || {};
    const adv = p.advice;
    const isEntry = p.state === 'entry_working' || p.state === 'entry_partial';
    const actions = isPortfolio
      ? '<a class="btn btn-sm" href="../account/">Portfolio</a>'
      : `
        <div class="pick-actions">
          ${isEntry ? `
            <button class="btn btn-sm" data-ev-action="filled-buy" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-method="${esc(p.planned?.entry?.method || 'buy_order')}" data-default-qty="${remEntry}" data-default-price="${esc(String(plannedEntry || ''))}" type="button">Filled</button>
            <button class="btn btn-sm" data-ev-action="cancelled-buy" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-default-price="${esc(String(plannedEntry || ''))}" type="button">Cancelled</button>
          ` : ''}
          ${p.state === 'holding' ? `
            <button class="btn btn-sm" data-ev-action="placed-sell" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-method="${esc(p.planned?.exit?.method || 'sell_order')}" data-default-qty="${remExit}" data-default-price="${esc(String(adv?.price || plannedExit || ''))}" type="button">List exit</button>
            <button class="btn btn-sm" data-ev-action="filled-sell" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-method="${esc(p.planned?.exit?.method || 'sell_order')}" data-default-qty="${remExit}" data-default-price="${esc(String(adv?.price || plannedExit || ''))}" type="button">Filled</button>
          ` : ''}
          ${(p.state === 'exit_working' || p.state === 'exit_partial') ? `
            <button class="btn btn-sm" data-ev-action="filled-sell" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-method="${esc(p.planned?.exit?.method || 'sell_order')}" data-default-qty="${remExit}" data-default-price="${esc(String(adv?.price || plannedExit || ''))}" type="button">Filled</button>
            <button class="btn btn-sm" data-ev-action="cancelled-sell" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-default-price="${esc(String(plannedExit || ''))}" type="button">Cancelled</button>
          ` : ''}
          ${p.lastManualEventId ? `<button class="btn btn-sm" data-ev-action="undo" data-void-id="${esc(p.lastManualEventId)}" type="button">Undo</button>` : ''}
        </div>`;

    return `
      <tr class="${p.thesisStatus === 'flipped' ? 'row-alert' : ''}">
        <td class="key">
          <a href="${itemHref(p.item)}">${esc(itemLabel(p.item))}</a>
          <span class="why-line">
            <span class="type-badge">${esc(p.type === 'spread' ? 'short-term' : p.type)}</span>
            <span>${esc(isPortfolio ? 'Portfolio position' : (STATE_LABEL[p.state] || p.state))}</span>
            ${p.carriedFrom ? ' · carried over' : ''}
            ${since ? ` · <span data-live-ts="${since}">${esc(formatAge(since))}</span>` : ''}
          </span>
        </td>
        <td class="num">
          <span>${plannedEntry != null ? formatCoins(plannedEntry) : '–'} &rarr; ${plannedExit != null ? formatCoins(plannedExit) : '–'}</span>
          <span class="why-line">planned · ${formatInt(p.planned?.qty)} units</span>
        </td>
        <td class="num">
          <span>${actualEntry != null ? formatCoins(actualEntry) : 'unconfirmed'}</span>
          <span class="why-line">${actualEntry != null ? `${formatInt(actualQty)} filled${exitFilled > 0 ? ` · ${formatInt(exitFilled)} sold` : ''}` : 'no actual fill recorded'}</span>
        </td>
        <td class="num">
          <span>${live.bid != null ? formatCoins(live.bid) : '–'} / ${live.ask != null ? formatCoins(live.ask) : '–'}</span>
          <span class="why-line ${signClass(live.pctBidVsEntry)}">${live.pctBidVsEntry != null ? `${formatPctSigned(live.pctBidVsEntry, 1)} vs entry` : ''}${live.unrealizedNet != null ? ` (${formatCompact(live.unrealizedNet)})` : ''}</span>
        </td>
        <td>
          ${thesisBadge(p.thesisStatus)}
          <span class="why-line">${esc(adv?.reason || '')}</span>
        </td>
        <td class="num">${actions}</td>
      </tr>`;
  }).join('');

  const todoRows = todoPicks.map((p) => {
    const pl = p.planned || {};
    const pNote = policyNotes(pl);
    return `
      <tr>
        <td class="key">
          <a href="${itemHref(p.item)}">${esc(itemLabel(p.item))}</a>
          <span class="why-line">
            <span class="type-badge">${esc(p.type === 'spread' ? 'short-term' : p.type)}</span>
            ${esc(pl.why || '')}
            ${p.expiresAt ? ` · expires <span data-live-ts="${p.expiresAt}">${esc(formatAge(p.expiresAt))}</span>` : ''}
          </span>
          ${pNote ? `<span class="why-line">${esc(pNote)}</span>` : ''}
        </td>
        <td class="num">${formatInt(pl.qty)}<span class="why-line">${formatInt(pl.orders || 1)} order${pl.orders === 1 ? '' : 's'} · ${formatInt(pl.slots || 1)} slot${pl.slots === 1 ? '' : 's'}</span></td>
        <td class="num buy-c">${leg(pl.entry)}</td>
        <td class="num sell-c">${leg(pl.exit, pl.policy?.originalExitPrice ? `was ${formatCoins(pl.policy.originalExitPrice)}` : '')}</td>
        <td class="num">${formatCompact(pl.capital)}</td>
        <td class="num strong">${formatCompact(pl.net)}</td>
        <td>${thesisBadge(p.thesisStatus)}<span class="why-line">${esc(p.advice?.reason || '')}</span></td>
        <td class="num">
          <div class="pick-actions">
            <button class="btn btn-sm" data-ev-action="placed-buy" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-method="${esc(pl.entry?.method || 'buy_order')}" data-default-qty="${pl.qty || 1}" data-default-price="${esc(String(pl.entry?.price || ''))}" type="button">Placed</button>
            <button class="btn btn-sm" data-ev-action="filled-buy" data-pick-id="${esc(p.id)}" data-item="${esc(p.item)}" data-method="${esc(pl.entry?.method || 'buy_order')}" data-default-qty="${pl.qty || 1}" data-default-price="${esc(String(pl.entry?.price || ''))}" type="button">Filled</button>
            <button class="btn btn-sm" data-pick-action="skip" data-pick-id="${esc(p.id)}" type="button">Skip</button>
          </div>
        </td>
      </tr>`;
  }).join('');

  savedSlot.innerHTML = `
    <section class="card plan-saved" style="margin-bottom:1rem">
      <div class="plan-head" style="margin-bottom:0.8rem">
        <div>
          <h2 style="margin:0">Active saved plan – ${esc(modeName)}</h2>
          <p class="dim" style="margin:0.2rem 0 0;font-size:0.8rem">
            Started <span data-live-ts="${data.plan.createdAt}">${esc(formatAge(data.plan.createdAt))}</span> ·
            Free: ${formatInt(data.free.slots)} slots, ${formatCompact(data.free.capital)} coins ·
            Thesis check: ${formatInt(sum.intact || 0)} intact, ${formatInt(sum.weakening || 0)} weakening, ${formatInt(sum.flipped || 0)} flipped, ${formatInt(sum.targetHit || 0)} target hit
          </p>
        </div>
        <div class="pick-actions">
          <a class="btn btn-sm" href="../account/">Trades &amp; P&amp;L</a>
          <button class="btn btn-sm" id="refresh-saved-btn" type="button">Recheck theses</button>
          <button class="btn btn-primary btn-sm" id="start-plan-btn" type="button"${capital > 0 ? '' : ' disabled'}>Re-plan (${esc(mode === 'directional' ? 'Pure directional' : mode === 'away' ? 'Away' : 'Active')})</button>
        </div>
      </div>

      ${renderDailyCapBar(data.dailyOrderCoins)}

      ${sum.flipped > 0 ? `<p class="caveat" style="margin:0 0 0.8rem">${formatInt(sum.flipped)} held pick${sum.flipped === 1 ? '' : 's'} triggered a live thesis-flip alert – review exit prices below.</p>` : ''}

      ${heldPicks.length ? `
        <h3 class="sub-heading">Held &amp; working picks – live thesis check</h3>
        <div class="table-wrap" style="margin-bottom:0.9rem"><div class="table-scroll">
          <table class="ledger">
            <thead><tr>
              <th>Item</th><th class="num">Planned</th><th class="num">Actual</th><th class="num">Live bid / ask</th><th>Thesis &amp; advice</th><th class="num">Action</th>
            </tr></thead>
            <tbody>${heldRows}</tbody>
          </table>
        </div></div>` : '<p class="dim" style="font-size:0.82rem;margin:0 0 0.8rem">No held or working picks yet – mark a pick as Placed or Filled to track fills in the ledger and monitor live thesis flips.</p>'}

      ${todoPicks.length ? `
        <h3 class="sub-heading">To-do picks (${formatInt(todoPicks.length)})</h3>
        <div class="table-wrap"><div class="table-scroll">
          <table class="ledger">
            <thead><tr>
              <th>Item</th><th class="num">Qty</th><th class="num">Entry</th><th class="num">Exit</th>
              <th class="num">Capital</th><th class="num">Net</th><th>Status</th><th class="num">Action</th>
            </tr></thead>
            <tbody>${todoRows}</tbody>
          </table>
        </div></div>` : ''}

      ${renderUnmatchedSection(data.unmatched, data.picks)}

      ${closedPicks.length ? `
        <details style="margin-top:0.6rem">
          <summary class="dim" style="cursor:pointer;font-size:0.8rem">Completed, skipped &amp; expired (${formatInt(closedPicks.length)})</summary>
          <div class="pick-actions" style="margin-top:0.4rem;flex-wrap:wrap;justify-content:flex-start">
            ${closedPicks.map((p) => `
              <span class="type-badge">${esc(itemLabel(p.item))} · ${esc(STATE_LABEL[p.state] || p.state)}${p.state === 'skipped' ? ` <button class="link-btn" data-pick-action="unskip" data-pick-id="${esc(p.id)}" type="button">unskip</button>` : ''}${p.lastManualEventId ? ` <button class="link-btn" data-ev-action="undo" data-void-id="${esc(p.lastManualEventId)}" type="button">undo</button>` : ''}</span>`).join('')}
          </div>
        </details>` : ''}
    </section>`;

  wirePlanButtons();
  startAgeTicker();
  startPolling();
}

function wirePlanButtons() {
  const startBtn = document.getElementById('start-plan-btn');
  if (startBtn) {
    startBtn.addEventListener('click', async () => {
      const { capital, flipper, active, mode } = getSettings();
      if (!(capital > 0)) return;
      startBtn.disabled = true;
      startBtn.textContent = 'Saving...';
      try {
        const { status, body } = await callWorker('/me/plans', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode, capital, flipper, active }),
        });
        if (status === 200) {
          savedState = { auth: 'linked', data: body, etag: body.etag || null };
          renderSavedPlan();
        } else {
          startBtn.disabled = false;
          startBtn.textContent = body?.message || 'Could not save plan';
        }
      } catch (err) {
        startBtn.disabled = false;
        startBtn.textContent = 'Worker unreachable';
      }
    });
  }

  const refreshBtn = document.getElementById('refresh-saved-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadSavedPlan({ useEtag: false }));
  }

  // Append-only ledger event actions (POST /me/events)
  savedSlot.querySelectorAll('[data-ev-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.evAction;
      const pickId = btn.dataset.pickId || null;
      const item = btn.dataset.item || null;
      const method = btn.dataset.method || 'buy_order';
      const defaultQty = Number(btn.dataset.defaultQty || 0);
      const defaultPrice = Number(btn.dataset.defaultPrice || 0);
      let event = null;

      if (act === 'placed-buy' || act === 'placed-sell') {
        const side = act === 'placed-sell' ? 'sell' : 'buy';
        event = { kind: 'order_placed', item, side, method, qty: defaultQty, price: defaultPrice, pickId };
      } else if (act === 'filled-buy' || act === 'filled-sell') {
        const side = act === 'filled-sell' ? 'sell' : 'buy';
        const rawQty = window.prompt(`Quantity actually ${side === 'buy' ? 'bought' : 'sold'}:`, String(defaultQty || ''));
        if (rawQty === null) return;
        const rawPrice = window.prompt(`Actual unit price (${side === 'buy' ? 'paid' : 'received'}):`, String(defaultPrice || ''));
        if (rawPrice === null) return;
        const qty = Number(String(rawQty).replace(/,/g, '').trim());
        const price = Number(String(rawPrice).replace(/,/g, '').trim());
        if (!(qty > 0) || !(price > 0)) return;
        const kind = method === 'npc_sell' ? 'npc_sold' : 'order_filled';
        event = { kind, item, side, method, qty, price, pickId };
      } else if (act === 'cancelled-buy' || act === 'cancelled-sell') {
        const side = act === 'cancelled-sell' ? 'sell' : 'buy';
        event = { kind: 'order_cancelled', item, side, price: defaultPrice > 0 ? defaultPrice : null, pickId };
      } else if (act === 'undo') {
        const voidId = btn.dataset.voidId;
        if (!voidId) return;
        event = { kind: 'void', voids: voidId };
      }

      if (!event) return;
      btn.disabled = true;
      try {
        const res = await postTradeEvents([event]);
        if (!res.ok) btn.disabled = false;
      } catch (err) {
        btn.disabled = false;
      }
    });
  });

  // Skip / unskip pick (PATCH /me/plan/picks/:id)
  savedSlot.querySelectorAll('[data-pick-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pickId = btn.dataset.pickId;
      const action = btn.dataset.pickAction;
      btn.disabled = true;
      try {
        const { status, body } = await callWorker(`/me/plan/picks/${encodeURIComponent(pickId)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action }),
        });
        if (status === 200) {
          savedState = { auth: 'linked', data: body, etag: body.etag || null };
          renderSavedPlan();
        } else {
          btn.disabled = false;
        }
      } catch (err) {
        btn.disabled = false;
      }
    });
  });

  // Unmatched fill assignment / dismissal
  savedSlot.querySelectorAll('[data-unmatched-assign]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const eventId = btn.dataset.unmatchedAssign;
      const sel = savedSlot.querySelector(`.unmatched-pick-select[data-event-id="${CSS.escape(eventId)}"]`);
      const pickId = sel?.value;
      if (!pickId) return;
      btn.disabled = true;
      await postTradeEvents([{ kind: 'assign', payload: { eventId, pickId } }]);
    });
  });

  savedSlot.querySelectorAll('[data-unmatched-dismiss]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const eventId = btn.dataset.unmatchedDismiss;
      btn.disabled = true;
      await postTradeEvents([{ kind: 'assign', payload: { eventId, dismiss: true } }]);
    });
  });
}

function planDetailPanel(p) {
  const pNote = policyNotes(p);
  const exitNote = p.policy?.originalExitPrice ? `Trimmed from ${formatCoins(p.policy.originalExitPrice)}` : null;
  return `
    ${p.why ? `<p style="margin:0 0 0.75rem;max-width:72ch;font-size:0.84rem;color:var(--text)">${esc(p.why)}</p>` : ''}
    <div class="detail-grid">
      <div><span class="label">Orders &amp; slots</span><span class="value">${formatInt(p.orders)} order${p.orders === 1 ? '' : 's'} · ${formatInt(p.slots)} slot${p.slots === 1 ? '' : 's'}</span></div>
      <div><span class="label">Capital used</span><span class="value">${formatCompact(p.capital)}</span></div>
      <div><span class="label">Planned net</span><span class="value pos">${formatCompact(p.net)}</span></div>
      <div><span class="label">Net / hour</span><span class="value">${formatCompact(p.netPerHour)}</span></div>
      <div><span class="label">Cycle</span><span class="value">${p.holdDays ? esc(formatHoldDays(p.holdDays)) : `${p.cycleHours}h`}</span></div>
      <div><span class="label">Reliability</span><span class="value">${p.reliability.toFixed(2)}</span></div>
      ${exitNote ? `<div><span class="label">Exit adjustment</span><span class="value">${esc(exitNote)}</span></div>` : ''}
    </div>
    ${pNote ? `<p class="dimmer mono" style="font-size:0.72rem;margin:0.65rem 0 0">Sizing &amp; risk: ${esc(pNote)}</p>` : ''}
    <p style="margin:0.75rem 0 0"><a class="btn btn-sm" href="${itemHref(p.item)}">Inspect chart &amp; book &rarr;</a></p>`;
}

function renderPreview(plan) {
  const modeLabel = plan.modeInfo?.name || (plan.mode === 'directional' ? 'Pure directional' : plan.mode === 'away' ? 'Away' : 'Active');
  if (!plan.picks.length) {
    slot.innerHTML = `<p class="empty-state">No trade fits ${esc(modeLabel)} mode with these limits right now. ${esc(BINDING_TEXT[plan.binding] || '')}</p>`;
    return;
  }
  const totals = `
    <div class="card card-tight plan-totals">
      <div class="hero-figures" style="margin-top:0;padding-top:0;border-top:none">
        <div class="stat"><span class="label">Planned net / hour</span><span class="value lg accent">${formatCompact(plan.netPerHour)}</span><p class="note">${esc(modeLabel)} preview</p></div>
        <div class="stat"><span class="label">Order slots</span><span class="value lg">${formatInt(plan.used.slots)} / ${formatInt(plan.slots)}</span></div>
        <div class="stat"><span class="label">Capital used</span><span class="value lg">${formatCompact(plan.used.capital)}</span><p class="note">of ${formatCompact(plan.capitalCoins)}</p></div>
        <div class="stat"><span class="label">Daily order cap</span><span class="value lg">${plan.dailyCapHours === null || plan.dailyCapHours === undefined ? '–' : `${plan.dailyCapHours}h`}</span><p class="note">at this pace (~15B cap)</p></div>
        <div class="stat"><span class="label">Hands-on</span><span class="value lg">${plan.activeMinutesPerHour} min/hr</span><p class="note">of ${plan.maxActiveMinutesPerHour} min allowed</p></div>
      </div>
      <p class="dim" style="margin:0.7rem 0 0;font-size:0.8rem">${esc(BINDING_TEXT[plan.binding] || '')}</p>
    </div>`;

  const rows = plan.picks.map((p, i) => `
      <tr>
        <td class="expand-cell"><button class="expand-btn" type="button" aria-expanded="false" aria-controls="pd${i}" aria-label="Show pick details">&#9656;</button></td>
        <td class="key"><a href="${itemHref(p.item)}">${esc(itemLabel(p.item))}</a>
          <span class="row-flag">${esc(p.type === 'spread' ? 'short-term' : p.type)}</span>
          ${p.why ? `<span class="why-line why-clamp" title="${esc(p.why)}">${esc(p.why)}</span>` : ''}</td>
        <td class="num">${formatInt(p.qty)}<span class="why-line">${formatInt(p.slots)} slot${p.slots === 1 ? '' : 's'}</span></td>
        <td class="num buy-c">${leg(p.entry)}</td>
        <td class="num sell-c">${leg(p.exit)}</td>
        <td class="num col-md">${formatCompact(p.capital)}</td>
        <td class="num strong pos">${formatCompact(p.netPerHour)}<span class="why-line">${formatCompact(p.net)} net</span></td>
        <td class="num col-lg">${p.holdDays ? esc(formatHoldDays(p.holdDays)) : `${p.cycleHours}h`}</td>
      </tr>
      <tr class="detail-row" id="pd${i}" hidden><td colspan="8">${planDetailPanel(p)}</td></tr>`).join('');

  slot.innerHTML = `
    ${totals}
    <div class="table-wrap"><div class="table-scroll">
      <table class="ledger"><thead><tr>
        <th style="width:1.8rem"></th>
        <th>Item</th><th class="num">Qty</th><th class="num">Entry</th><th class="num">Exit</th>
        <th class="num col-md">Capital</th><th class="num">Net / hr</th>
        <th class="num col-lg" title="Entry fill + hold + exit fill">Cycle</th>
      </tr></thead><tbody>${rows}</tbody></table>
    </div></div>
    <p class="dimmer" style="font-size:0.74rem;margin-top:0.6rem">
      Expand any row for full sizing notes and reliability. Exit prices on holds are targets, not guaranteed fills.
    </p>`;

  slot.querySelectorAll('.expand-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      document.getElementById(btn.getAttribute('aria-controls')).hidden = open;
    });
  });
}

async function loadSavedPlan({ useEtag = false } = {}) {
  try {
    const tz = -new Date().getTimezoneOffset();
    const qs = new URLSearchParams({ tz: String(tz) });
    if (useEtag && savedState.etag) qs.set('etag', savedState.etag);
    const { status, body } = await callWorker(`/me/plan?${qs.toString()}`);
    if (status === 304) return;
    if (status === 200) {
      savedState = { auth: 'linked', data: body, etag: body.etag || null };
    } else if (status === 404 && body?.code === 'NO_PLAN') {
      savedState = { auth: 'linked', data: null, etag: null };
    } else if (status === 401 || body?.code === 'NOT_LINKED') {
      savedState = { auth: 'unlinked', data: null, etag: null };
    }
  } catch (err) {
    // Non-fatal: keep last-good state and stateless preview.
  }
  renderSavedPlan();
}

async function load() {
  const cur = getSettings();
  const { flipper, active, mode } = cur;
  const effectiveCapital = cur.capital > 0 ? cur.capital : DEFAULT_PREVIEW_CAPITAL;
  setModeUI(mode);
  syncGuidedUI(cur);
  renderSavedPlan();
  slot.innerHTML = '<p class="loading-state">Packing your order slots&hellip;</p>';
  try {
    const { status, body } = await callWorker(`/plan?capital=${effectiveCapital}&flipper=${flipper}&active=${active}&mode=${encodeURIComponent(mode)}`);
    if (status !== 200) {
      renderErrorState(slot, classifyFailure(null, body) || 'unknown', { what: 'The planner' });
      return;
    }
    renderPreview(body);
  } catch (err) {
    renderErrorState(slot, err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown', { what: 'The planner' });
  }
}

budgetPresets.forEach((btn) => {
  btn.addEventListener('click', () => {
    const v = Number(btn.dataset.budget);
    if (v > 0) saveSettings({ capital: v });
  });
});

if (capitalInput) {
  let capTimer = null;
  const commit = () => {
    const raw = capitalInput.value.trim();
    if (!raw) {
      capitalInput.removeAttribute('aria-invalid');
      if (getSettings().capital !== 0) saveSettings({ capital: 0 });
      return;
    }
    const v = parseCoins(raw);
    if (v === null) {
      capitalInput.setAttribute('aria-invalid', 'true');
      return;
    }
    capitalInput.removeAttribute('aria-invalid');
    if (v !== getSettings().capital) saveSettings({ capital: v });
  };
  capitalInput.addEventListener('input', () => {
    clearTimeout(capTimer);
    capTimer = setTimeout(commit, 320);
  });
  capitalInput.addEventListener('blur', () => {
    clearTimeout(capTimer);
    commit();
    const cur = getSettings().capital;
    if (cur > 0) capitalInput.value = formatCoinsShort(cur);
  });
  capitalInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(capTimer);
      commit();
    }
  });
}

modeTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.mode;
    if (next && next !== getSettings().mode) saveSettings({ mode: next });
  });
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && savedState.auth === 'linked') {
    loadSavedPlan({ useEtag: true });
  }
});

window.addEventListener('pagehide', () => {
  if (ageTicker) clearInterval(ageTicker);
  if (pollTimer) clearInterval(pollTimer);
});

mountStatusStrip(document.getElementById('status-strip'));
mountSettingsBar(document.getElementById('settings-bar'), { showActive: true, showCapital: false });
onSettingsChange(load);
loadSavedPlan();
load();
