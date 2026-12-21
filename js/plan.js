// Plan – GET /plan?mode=... and authenticated /me/plans + GET /me/plan + PATCH /me/plan/picks/:id.
// Every figure and thesis-flip decision is computed in the worker (quant/plan.js + quant/policy.js);
// this page only renders the plan, persists UI preferences, and dispatches user actions (CLAUDE.md rule 2).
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
};

let savedState = { auth: 'unknown', data: null };
let ageTicker = null;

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
  }, 10_000);
}

function renderSavedPlan() {
  if (savedState.auth === 'unlinked') {
    savedSlot.innerHTML = `
      <div class="card card-tight plan-banner">
        <span class="dim">Sign in with MC-ID to save a live plan, carry over held orders across re-plans, and monitor live thesis-flip alerts.</span>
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
  const closedPicks = (data.picks || []).filter((p) => p.state === 'done' || p.state === 'skipped');
  const sum = data.thesisSummary || {};
  const modeName = data.plan?.modeInfo?.name || data.plan?.mode || 'Active';

  const heldRows = heldPicks.map((p) => {
    const isPortfolio = p.source === 'portfolio';
    const since = p.actual?.entryConfirmedAt || p.updatedAt || p.createdAt;
    const plannedEntry = p.planned?.entry?.price;
    const plannedExit = p.planned?.exit?.price;
    const actualEntry = p.actual?.entryPrice;
    const live = p.live || {};
    const adv = p.advice;
    const actions = isPortfolio
      ? '<a class="btn btn-sm" href="../account/">Portfolio</a>'
      : `
        <div class="pick-actions">
          ${p.state === 'entry_working' ? `<button class="btn btn-sm" data-pick-action="hold" data-pick-id="${esc(p.id)}" data-default-price="${esc(String(plannedEntry || ''))}" type="button">Filled</button>` : ''}
          ${p.state === 'holding' ? `<button class="btn btn-sm" data-pick-action="exit_working" data-pick-id="${esc(p.id)}" type="button">Listed exit</button>` : ''}
          <button class="btn btn-sm" data-pick-action="done" data-pick-id="${esc(p.id)}" data-default-price="${esc(String(adv?.price || plannedExit || ''))}" type="button">Done</button>
        </div>`;

    return `
      <tr class="${p.thesisStatus === 'flipped' ? 'row-alert' : ''}">
        <td class="key">
          <a href="${itemHref(p.item)}">${esc(itemLabel(p.item))}</a>
          <span class="why-line">
            <span class="type-badge">${esc(p.type)}</span>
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
          <span class="why-line">${actualEntry != null ? 'actual entry' : 'no actual fill recorded'}</span>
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
          <span class="why-line"><span class="type-badge">${esc(p.type)}</span> ${esc(pl.why || '')}</span>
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
            <button class="btn btn-sm" data-pick-action="start" data-pick-id="${esc(p.id)}" type="button">Placed</button>
            <button class="btn btn-sm" data-pick-action="hold" data-pick-id="${esc(p.id)}" data-default-price="${esc(String(pl.entry?.price || ''))}" type="button">Holding</button>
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
          <button class="btn btn-sm" id="refresh-saved-btn" type="button">Recheck theses</button>
          <button class="btn btn-primary btn-sm" id="start-plan-btn" type="button"${capital > 0 ? '' : ' disabled'}>Re-plan (${esc(mode === 'directional' ? 'Pure directional' : mode === 'away' ? 'Away' : 'Active')})</button>
        </div>
      </div>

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
        </div></div>` : '<p class="dim" style="font-size:0.82rem;margin:0 0 0.8rem">No held or working picks yet – mark a pick as Placed or Holding to monitor live thesis flips.</p>'}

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

      ${closedPicks.length ? `
        <details style="margin-top:0.6rem">
          <summary class="dim" style="cursor:pointer;font-size:0.8rem">Completed &amp; skipped (${formatInt(closedPicks.length)})</summary>
          <div class="pick-actions" style="margin-top:0.4rem;flex-wrap:wrap;justify-content:flex-start">
            ${closedPicks.map((p) => `
              <span class="type-badge">${esc(itemLabel(p.item))} · ${esc(STATE_LABEL[p.state] || p.state)}${p.state === 'skipped' ? ` <button class="link-btn" data-pick-action="unskip" data-pick-id="${esc(p.id)}" type="button">unskip</button>` : ''}</span>`).join('')}
          </div>
        </details>` : ''}
    </section>`;

  wirePlanButtons();
  startAgeTicker();
}

function wirePlanButtons() {
  const startBtn = document.getElementById('start-plan-btn');
  if (startBtn) {
    startBtn.addEventListener('click', async () => {
      const { capital, flipper, active, mode } = getSettings();
      if (!(capital > 0)) return;
      startBtn.disabled = true;
      startBtn.textContent = 'Saving…';
      try {
        const { status, body } = await callWorker('/me/plans', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode, capital, flipper, active }),
        });
        if (status === 200) {
          savedState = { auth: 'linked', data: body };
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
    refreshBtn.addEventListener('click', () => loadSavedPlan());
  }

  savedSlot.querySelectorAll('[data-pick-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pickId = btn.dataset.pickId;
      const action = btn.dataset.pickAction;
      const payload = { action };
      if (action === 'hold') {
        const raw = window.prompt('Optional actual entry price paid (leave blank to mark holding without recording an actual fill):', btn.dataset.defaultPrice || '');
        if (raw === null) return;
        const n = Number(String(raw).replace(/,/g, '').trim());
        if (Number.isFinite(n) && n > 0) payload.actualEntryPrice = n;
      } else if (action === 'done') {
        const raw = window.prompt('Optional actual exit price received (leave blank to close without recording an actual fill):', btn.dataset.defaultPrice || '');
        if (raw === null) return;
        const n = Number(String(raw).replace(/,/g, '').trim());
        if (Number.isFinite(n) && n > 0) payload.actualExitPrice = n;
      }
      btn.disabled = true;
      try {
        const { status, body } = await callWorker(`/me/plan/picks/${encodeURIComponent(pickId)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (status === 200) {
          savedState = { auth: 'linked', data: body };
          renderSavedPlan();
        } else {
          btn.disabled = false;
        }
      } catch (err) {
        btn.disabled = false;
      }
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
          <span class="why-line"><span class="type-badge">${esc(p.type)}</span> ${esc(p.why || '')}</span>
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

async function loadSavedPlan() {
  try {
    const { status, body } = await callWorker('/me/plan');
    if (status === 200) {
      savedState = { auth: 'linked', data: body };
    } else if (status === 404 && body?.code === 'NO_PLAN') {
      savedState = { auth: 'linked', data: null };
    } else if (status === 401 || body?.code === 'NOT_LINKED') {
      savedState = { auth: 'unlinked', data: null };
    }
  } catch (err) {
    // Non-fatal: stateless preview still renders cleanly.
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

window.addEventListener('pagehide', () => { if (ageTicker) clearInterval(ageTicker); });

mountStatusStrip(document.getElementById('status-strip'));
mountSettingsBar(document.getElementById('settings-bar'), { showActive: true });
onSettingsChange(load);
loadSavedPlan();
load();
