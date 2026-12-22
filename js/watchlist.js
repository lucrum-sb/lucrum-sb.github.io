// Watchlist & live plan alerts – checks browser-stored threshold rules (GET /market & GET /item/:id
// order-book microstructure), calendar events (GET /calendar), and live thesis-flip / target-hit
// notifications on held picks (GET /me/plan?etag=...) while any Lucrum tab is open.
//
// Zero market arithmetic lives here (CLAUDE.md hard rule 2): every figure checked was computed by
// the worker. Deduplicated per crossing / pick state so alerts never spam.
import { callWorker } from './api.js';

const RULES_KEY = 'lucrum-watchlist';
const STATE_KEY = 'lucrum-watchlist-state';
const LEADER_KEY = 'lucrum-watchlist-leader';
const CHECK_MS = 60_000;
/** How far ahead an event alert fires. */
export const EVENT_LEAD_MS = 10 * 60_000;

/** Figures a rule can watch – GET /market fields plus GET /item/:id order-book microstructure. */
export const FIELDS = {
  buyOrderPrice: { label: 'Buy order price', unit: 'coins', source: 'market' },
  sellOfferPrice: { label: 'Sell offer price', unit: 'coins', source: 'market' },
  riskAdjustedNetPerSlotHour: { label: 'Net / slot-hour', unit: 'coins', source: 'market' },
  marginPct: { label: 'Margin', unit: 'fraction', source: 'market' },
  npcMarginPct: { label: 'NPC margin', unit: 'fraction', source: 'market' },
  instantSellsPerHour: { label: 'Sold / hour', unit: 'units', source: 'market' },
  ask_wall_ratio: { label: 'Ask whale wall', unit: 'fraction', source: 'item' },
  bid_wall_ratio: { label: 'Bid whale wall', unit: 'fraction', source: 'item' },
  imb_l10: { label: 'Top-10 book imbalance', unit: 'signed_fraction', source: 'item' },
  impact_buy_10m_bps: { label: '10M buy slippage (bps)', unit: 'bps', source: 'item' },
  impact_sell_10m_bps: { label: '10M sell slippage (bps)', unit: 'bps', source: 'item' },
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    return fallback;
  }
}

function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* storage unavailable */ }
}

/** { rules: [{id, item, field, op: 'below'|'above', value}], events: boolean, thesisFlips: boolean } */
export function getWatchlist() {
  const w = read(RULES_KEY, {});
  return {
    rules: Array.isArray(w.rules) ? w.rules : [],
    events: !!w.events,
    thesisFlips: !!w.thesisFlips,
  };
}

export function saveWatchlist(next) {
  write(RULES_KEY, { ...getWatchlist(), ...next });
}

export function addRule(rule) {
  const w = getWatchlist();
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  saveWatchlist({ rules: [...w.rules, { ...rule, id }] });
  return id;
}

export function removeRule(id) {
  const w = getWatchlist();
  saveWatchlist({ rules: w.rules.filter((r) => r.id !== id) });
}

export function formatRuleValue(field, value) {
  const f = FIELDS[field];
  if (f && (f.unit === 'fraction' || f.unit === 'signed_fraction')) {
    return `${(value * 100).toFixed(1)}%`;
  }
  if (f && f.unit === 'bps') return `${Math.round(value)} bps`;
  return Number(value).toLocaleString();
}

export function describeRule(r) {
  const f = FIELDS[r.field];
  return `${r.item} ${f ? f.label.toLowerCase() : r.field} ${r.op} ${formatRuleValue(r.field, r.value)}`;
}

function toast(text) {
  let host = document.getElementById('toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toast-host';
    host.className = 'toast-host';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  host.appendChild(el);
  setTimeout(() => el.remove(), 12_000);
}

function notify(title, body, tag = title) {
  toast(`${title} – ${body}`);
  try {
    if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, tag });
  } catch (err) { /* the toast already said it */ }
}

/** Only one open tab checks at a time, so three tabs do not notify three times. */
function claimLeadership() {
  const now = Date.now();
  const lead = read(LEADER_KEY, null);
  if (lead && lead.until > now && lead.tab !== TAB_ID) return false;
  write(LEADER_KEY, { tab: TAB_ID, until: now + CHECK_MS * 1.5 });
  return true;
}

const TAB_ID = Math.random().toString(36).slice(2);

async function check() {
  const w = getWatchlist();
  if (w.rules.length === 0 && !w.events && !w.thesisFlips) return;
  if (!claimLeadership()) return;
  const state = read(STATE_KEY, { fired: {}, events: {}, thesis: {}, planEtag: null });
  if (!state.fired) state.fired = {};
  if (!state.events) state.events = {};
  if (!state.thesis) state.thesis = {};

  const marketRules = w.rules.filter((r) => (FIELDS[r.field]?.source ?? 'market') === 'market');
  const itemRules = w.rules.filter((r) => FIELDS[r.field]?.source === 'item');

  if (marketRules.length > 0) {
    try {
      const { status, body } = await callWorker('/market');
      if (status === 200) {
        for (const r of marketRules) {
          const row = body.items && body.items[r.item];
          const v = row ? row[r.field] : null;
          if (v === null || v === undefined || !Number.isFinite(v)) continue;
          const hit = r.op === 'below' ? v < r.value : v > r.value;
          if (hit && !state.fired[r.id]) {
            notify('Lucrum watchlist', `${describeRule(r)} (now ${formatRuleValue(r.field, v)})`, `rule:${r.id}`);
          }
          state.fired[r.id] = hit;
        }
      }
    } catch (err) { /* worker unreachable; status strip already reports it */ }
  }

  // Order-book microstructure rules: fetch GET /item/:id once per unique watched item.
  if (itemRules.length > 0) {
    const items = [...new Set(itemRules.map((r) => r.item))];
    const byItem = {};
    await Promise.all(items.map(async (id) => {
      try {
        const { status, body } = await callWorker(`/item/${encodeURIComponent(id)}`);
        if (status === 200 && body?.bookFeatures) byItem[id] = body.bookFeatures;
      } catch (err) { /* skip unavailable item */ }
    }));
    for (const r of itemRules) {
      const bf = byItem[r.item];
      if (!bf || bf.has_book !== 1) continue;
      const v = bf[r.field];
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      const hit = r.op === 'below' ? v < r.value : v > r.value;
      if (hit && !state.fired[r.id]) {
        notify('Lucrum order book', `${describeRule(r)} (now ${formatRuleValue(r.field, v)})`, `rule:${r.id}`);
      }
      state.fired[r.id] = hit;
    }
  }

  if (w.events) {
    const now = Date.now();
    try {
      const { status, body } = await callWorker(`/calendar?from=${now}&to=${now + EVENT_LEAD_MS}`);
      if (status === 200) {
        for (const ev of body.events || []) {
          const key = `${ev.id}:${ev.start}`;
          if (ev.start > now && ev.start - now <= EVENT_LEAD_MS && !state.events[key]) {
            notify('Lucrum calendar', `${ev.label} opens in ${Math.max(1, Math.round((ev.start - now) / 60_000))} min`, `cal:${key}`);
            state.events[key] = true;
          }
        }
        for (const key of Object.keys(state.events)) {
          if (Number(key.split(':').pop()) < now - 86_400_000) delete state.events[key];
        }
      }
    } catch (err) { /* non-fatal */ }
  }

  // Live thesis-flip & target-hit alerts on signed-in player's held picks (GET /me/plan?etag=...)
  if (w.thesisFlips) {
    try {
      const tz = -new Date().getTimezoneOffset();
      const qs = new URLSearchParams({ tz: String(tz) });
      if (state.planEtag) qs.set('etag', state.planEtag);
      const { status, body } = await callWorker(`/me/plan?${qs.toString()}`);
      if (status === 200 && body) {
        state.planEtag = body.etag || null;
        const held = [
          ...(body.picks || []).filter((p) => ['entry_working', 'entry_partial', 'holding', 'exit_working', 'exit_partial'].includes(p.state)),
          ...(body.portfolioHeld || []),
        ];
        const activeKeys = new Set();
        for (const p of held) {
          if (p.thesisStatus !== 'flipped' && p.thesisStatus !== 'target_hit') continue;
          const key = `${p.id}:${p.thesisStatus}`;
          activeKeys.add(key);
          if (!state.thesis[key]) {
            const title = p.thesisStatus === 'flipped' ? 'Lucrum thesis flip' : 'Lucrum target hit';
            const reason = p.advice?.reason || (p.thesisStatus === 'flipped' ? 'Thesis invalidated – review exit.' : 'Exit target reached.');
            notify(title, `${p.item} – ${reason}`, `thesis:${key}`);
            state.thesis[key] = Date.now();
          }
        }
        // Clear deduplication entries for picks that returned to intact or closed.
        for (const key of Object.keys(state.thesis)) {
          if (!activeKeys.has(key)) delete state.thesis[key];
        }
      }
    } catch (err) { /* signed out or worker unreachable – stay quiet */ }
  }

  write(STATE_KEY, state);
}

let started = false;
/** Called once per page by js/shell.js. Costs nothing when the watchlist is empty. */
export function startWatchlist() {
  if (started) return;
  started = true;
  setTimeout(check, 5_000);
  const timer = setInterval(check, CHECK_MS);
  window.addEventListener('pagehide', () => clearInterval(timer));
}
