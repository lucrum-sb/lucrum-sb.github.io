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
import { getSettings, saveSettings, mountSettingsBar, onSettingsChange } from './settings.js';

const slot = document.getElementById('plan-slot');
const savedSlot = document.getElementById('saved-plan-slot');
const modeTabs = document.querySelectorAll('#mode-tabs .tab');
const modeSummaryEl = document.getElementById('mode-summary');

const POLL_MS = 30_000;

const MODE_COPY = {
  active: 'Active – directional theses plus spread flips, asymmetric buy/sell flow sizing, 24h volatility target haircuts (up to 15%), and 75% spread-guard.',
  directional: 'Pure directional – forecast theses only (zero spread flips), spike/drift/risk-reward entry filters, asymmetric flow sizing, 24h volatility haircuts, and 50% spread-guard.',
  away: 'Away – zero-relist passive mode: conservative 0.85x target trim, 24h volatility score penalty, 35.3% spread-guard, asymmetric flow sizing, and fill-probability sizing.',
};

const BINDING_TEXT = {
  slots: 'Every order slot is in use – a higher Bazaar Flipper level would add 7 more.',
  capital: 'Your capital is fully deployed.',
  time: 'Your hands-on budget is used up – allow more minutes an hour to fit more NPC and craft trades.',
  'daily-cap': 'The plan is paced to the bazaar\'s ~15B daily order cap over 8 hours of trading – every order you place, and every relist, counts toward it even if it never fills.',
  opportunities: 'Nothing else currently clears the worker\'s scoring with what you have left.',
};

const THESIS_LABEL = {
  intact: ['Intact', 'ok'],
  weakening: ['Weakening', 'warn'],
  flipped: ['Thesis flipped', 'high'],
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
  if (modeSummaryEl) modeSummaryEl.textContent = MODE_COPY[mode] || MODE_COPY.active;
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

function renderPreview(plan) {
  const modeLabel = plan.modeInfo?.name || (plan.mode === 'directional' ? 'Pure directional' : plan.mode === 'away' ? 'Away' : 'Active');
  if (!plan.picks.length) {
    slot.innerHTML = `<p class="empty-state">No trade fits ${esc(modeLabel)} mode with these limits right now. ${esc(BINDING_TEXT[plan.binding] || '')}</p>`;
    return;
  }
  const totals = `
    <div class="card plan-totals">
      <div class="hero-figures">
        <div class="stat"><span class="label">Planned net / hour</span><span class="value lg accent">${formatCompact(plan.netPerHour)}</span><p class="note">${esc(modeLabel)} preview · if orders fill as estimated</p></div>
        <div class="stat"><span class="label">Order slots</span><span class="value lg">${formatInt(plan.used.slots)} / ${formatInt(plan.slots)}</span></div>
        <div class="stat"><span class="label">Capital used</span><span class="value lg">${formatCompact(plan.used.capital)}</span><p class="note">of ${formatCompact(plan.capitalCoins)}</p></div>
        <div class="stat"><span class="label">Daily order cap</span><span class="value lg">${plan.dailyCapHours === null || plan.dailyCapHours === undefined ? '–' : `${plan.dailyCapHours}h`}</span><p class="note">how long ~15B of orders lasts at this pace</p></div>
        <div class="stat"><span class="label">Hands-on</span><span class="value lg">${plan.activeMinutesPerHour} min</span><p class="note">per hour, of ${plan.maxActiveMinutesPerHour} min allowed</p></div>
      </div>
      <p class="dim" style="margin:0.8rem 0 0;font-size:0.82rem">${esc(BINDING_TEXT[plan.binding] || '')}</p>
    </div>`;

  const rows = plan.picks.map((p) => {
    const pNote = policyNotes(p);
    const exitNote = p.policy?.originalExitPrice ? `trimmed from ${formatCoins(p.policy.originalExitPrice)}` : '';
    return `
      <tr>
        <td class="key"><a href="${itemHref(p.item)}">${esc(itemLabel(p.item))}</a>
          <span class="why-line"><span class="type-badge">${esc(p.type === 'spread' ? 'short-term' : p.type)}</span> ${esc(p.why || '')}</span>
          ${pNote ? `<span class="why-line">${esc(pNote)}</span>` : ''}</td>
        <td class="num">${formatInt(p.qty)}<span class="why-line">${formatInt(p.orders)} order${p.orders === 1 ? '' : 's'} · ${formatInt(p.slots)} slot${p.slots === 1 ? '' : 's'}</span></td>
        <td class="num buy-c">${leg(p.entry)}</td>
        <td class="num sell-c">${leg(p.exit, exitNote)}</td>
        <td class="num">${formatCompact(p.capital)}</td>
        <td class="num strong">${formatCompact(p.net)}</td>
        <td class="num">${p.holdDays ? esc(formatHoldDays(p.holdDays)) : `${p.cycleHours}h`}</td>
        <td class="num">${formatCompact(p.netPerHour)}</td>
        <td class="num">${p.reliability.toFixed(2)}</td>
      </tr>`;
  }).join('');

  slot.innerHTML = `
    ${totals}
    <div class="table-wrap"><div class="table-scroll">
      <table class="ledger"><thead><tr>
        <th>Item</th><th class="num">Qty</th><th class="num">Entry</th><th class="num">Exit</th>
        <th class="num">Capital</th><th class="num">Net</th><th class="num" title="Entry fill + hold + exit fill">Cycle</th>
        <th class="num">Net / hour</th>
        <th class="num" title="How likely the planned coins are to arrive: fill odds, liquidity, manipulation risk, margin plausibility, conviction, and 2026-12-09 policy score.">Reliability</th>
      </tr></thead><tbody>${rows}</tbody></table>
    </div></div>
    <p class="dimmer" style="font-size:0.75rem;margin-top:0.6rem">
      Live ${esc(modeLabel)} preview built with the promoted 2026-12-09 policy.js rules, refreshed every 30 seconds.
      Exit prices on position trades are targets, not quotes.
    </p>`;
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
  const { capital, flipper, active, mode } = getSettings();
  setModeUI(mode);
  renderSavedPlan();
  if (!(capital > 0)) {
    slot.innerHTML = '<p class="empty-state">Enter your capital above to build a plan.</p>';
    return;
  }
  slot.innerHTML = '<p class="loading-state">Packing your order slots&hellip;</p>';
  try {
    const { status, body } = await callWorker(`/plan?capital=${capital}&flipper=${flipper}&active=${active}&mode=${encodeURIComponent(mode)}`);
    if (status !== 200) {
      renderErrorState(slot, classifyFailure(null, body) || 'unknown', { what: 'The planner' });
      return;
    }
    renderPreview(body);
  } catch (err) {
    renderErrorState(slot, err instanceof WorkerUnreachableError ? 'unreachable' : 'unknown', { what: 'The planner' });
  }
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
mountSettingsBar(document.getElementById('settings-bar'), { showActive: true });
onSettingsChange(load);
loadSavedPlan();
load();
