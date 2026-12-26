// The viewer's own trading constraints – bankroll, Bazaar Flipper level, hands-on minutes per hour –
// shared by the market, signals and plan pages. When signed in (`GET /me` succeeds), the worker
// profile is the source of truth and edits sync via `PATCH /me/profile` (retrying once on 409
// PROFILE_CONFLICT). When signed out, localStorage remains the fallback. No market logic here
// (CLAUDE.md hard rule 2): the values are sent to the worker, which does all the arithmetic.
import { callWorker } from './api.js';

const KEY = 'lucrum-player';
const MODES = ['active', 'directional', 'away'];
const DEFAULTS = { capital: 0, flipper: 0, active: 30, hours: 8, mode: 'active' };
const listeners = new Set();

let remoteState = {
  checked: false,
  signedIn: false,
  rev: 0,
  isDefault: true,
  syncPromise: null,
};

function readLocalRaw() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      capital: Number.isFinite(raw.capital) && raw.capital > 0 ? raw.capital : DEFAULTS.capital,
      flipper: [0, 1, 2].includes(raw.flipper) ? raw.flipper : DEFAULTS.flipper,
      active: Number.isFinite(raw.active) && raw.active > 0 ? raw.active : DEFAULTS.active,
      hours: Number.isFinite(raw.hours) && raw.hours > 0 ? raw.hours : DEFAULTS.hours,
      mode: MODES.includes(raw.mode) ? raw.mode : DEFAULTS.mode,
    };
  } catch (err) {
    return { ...DEFAULTS };
  }
}

export function getSettings() {
  return readLocalRaw();
}

function writeLocal(merged) {
  try {
    localStorage.setItem(KEY, JSON.stringify(merged));
  } catch (err) {
    // Private window or blocked storage: the page still works for this visit.
  }
}

async function patchRemoteProfile(patchFields) {
  if (!remoteState.signedIn) return;
  const payload = { rev: remoteState.rev, ...patchFields };
  try {
    const { status, body } = await callWorker('/me/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (status === 200 && body?.profile) {
      remoteState.rev = body.profile.rev;
      remoteState.isDefault = Boolean(body.profile.isDefault);
      return;
    }
    // Optimistic concurrency conflict: re-apply our change on top of server rev and retry once.
    if (status === 409 && body?.code === 'PROFILE_CONFLICT' && body.profile) {
      remoteState.rev = body.profile.rev;
      const retry = await callWorker('/me/profile', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rev: remoteState.rev, ...patchFields }),
      });
      if (retry.status === 200 && retry.body?.profile) {
        remoteState.rev = retry.body.profile.rev;
        remoteState.isDefault = Boolean(retry.body.profile.isDefault);
      }
    }
  } catch (err) {
    // Non-fatal: local settings remain saved and usable offline.
  }
}

export function saveSettings(next, { skipRemote = false } = {}) {
  const merged = { ...getSettings(), ...next };
  writeLocal(merged);
  for (const fn of listeners) fn(merged);

  if (!skipRemote && remoteState.signedIn) {
    const patchFields = {};
    if (next.capital !== undefined) patchFields.capital = merged.capital;
    if (next.flipper !== undefined) patchFields.flipper = merged.flipper;
    if (next.active !== undefined) patchFields.activeMinutesPerHour = merged.active;
    if (next.hours !== undefined) patchFields.hoursPerDay = merged.hours;
    if (Object.keys(patchFields).length > 0) {
      patchRemoteProfile(patchFields);
    }
  }
  return merged;
}

export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Sync settings with GET /me when signed in. If the server profile is still the default and local
 * settings exist, calls `onDefaultOffer(pushLocalFn)` if provided so the UI can offer once to copy
 * local settings up.
 */
export async function syncProfileFromWorker({ onDefaultOffer } = {}) {
  if (remoteState.syncPromise) return remoteState.syncPromise;
  remoteState.syncPromise = (async () => {
    try {
      const { status, body } = await callWorker('/me');
      remoteState.checked = true;
      if (status !== 200 || !body?.profile) {
        remoteState.signedIn = false;
        return null;
      }
      remoteState.signedIn = true;
      remoteState.rev = Number(body.profile.rev ?? 0);
      remoteState.isDefault = Boolean(body.profile.isDefault);

      const local = readLocalRaw();
      if (remoteState.isDefault && local.capital > 0) {
        if (typeof onDefaultOffer === 'function') {
          onDefaultOffer(async () => {
            await patchRemoteProfile({
              capital: local.capital,
              flipper: local.flipper,
              activeMinutesPerHour: local.active,
              hoursPerDay: local.hours,
            });
          });
        }
        return body;
      }

      if (!remoteState.isDefault) {
        const next = {
          ...local,
          capital: Number(body.profile.capital ?? local.capital),
          flipper: Number(body.profile.flipper ?? local.flipper),
          active: Number(body.profile.activeMinutesPerHour ?? local.active),
          hours: Number(body.profile.hoursPerDay ?? local.hours),
        };
        const changed =
          next.capital !== local.capital ||
          next.flipper !== local.flipper ||
          next.active !== local.active ||
          next.hours !== local.hours;
        if (changed) {
          saveSettings(next, { skipRemote: true });
        }
      }
      return body;
    } catch (err) {
      remoteState.checked = true;
      remoteState.signedIn = false;
      return null;
    }
  })();
  return remoteState.syncPromise;
}

/** "50m", "1.2b", "750k", "12,000,000" -> coins, or null. Input parsing, not market arithmetic. */
export function parseCoins(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/[,_\s]/g, '');
  if (!t) return null;
  const m = /^(\d+(?:\.\d+)?)([kmb]?)$/.exec(t);
  if (!m) return null;
  const mult = { '': 1, k: 1e3, m: 1e6, b: 1e9 }[m[2]];
  const v = Number(m[1]) * mult;
  return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}

export function formatCoinsShort(n) {
  if (!(n > 0)) return '';
  if (n >= 1e9) return `${+(n / 1e9).toFixed(2)}b`;
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}m`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(0)}k`;
  return String(n);
}

/**
 * Render the settings bar into `el`. Changes are saved on blur/enter/select, synced to
 * `PATCH /me/profile` when signed in, and broadcast to `onSettingsChange` listeners.
 */
export function mountSettingsBar(el, { showActive = false, showCapital = true } = {}) {
  const s = getSettings();
  el.classList.add('settings-bar');
  el.innerHTML = `
    ${showCapital ? `
    <label class="setting">
      <span class="label">Your budget</span>
      <input class="input input-sm num" id="set-capital" inputmode="decimal" autocomplete="off"
             placeholder="e.g. 50m" value="${formatCoinsShort(s.capital)}" aria-describedby="set-capital-hint" />
    </label>` : ''}
    <label class="setting">
      <span class="label">Bazaar Flipper</span>
      <select class="input input-sm" id="set-flipper">
        <option value="0"${s.flipper === 0 ? ' selected' : ''}>None · 14 slots</option>
        <option value="1"${s.flipper === 1 ? ' selected' : ''}>Level 1 · 21 slots</option>
        <option value="2"${s.flipper === 2 ? ' selected' : ''}>Level 2 · 28 slots</option>
      </select>
    </label>
    ${showActive ? `
    <label class="setting">
      <span class="label">Active time / hour</span>
      <input class="input input-sm num" id="set-active" inputmode="numeric" autocomplete="off" value="${s.active}" />
    </label>` : ''}
    ${showCapital ? '<span class="setting-hint dimmer" id="set-capital-hint">Leave empty to see trades at full size.</span>' : ''}
    <span class="setting-hint" id="set-sync-offer" hidden></span>
  `;
  const capital = el.querySelector('#set-capital');
  const flipper = el.querySelector('#set-flipper');
  const active = el.querySelector('#set-active');
  const offerEl = el.querySelector('#set-sync-offer');

  const syncInputs = (cur) => {
    if (capital && document.activeElement !== capital) capital.value = formatCoinsShort(cur.capital);
    flipper.value = String(cur.flipper);
    if (active && document.activeElement !== active) active.value = String(cur.active);
  };
  onSettingsChange(syncInputs);

  if (capital) {
    const commitCapital = () => {
      const v = capital.value.trim() === '' ? 0 : parseCoins(capital.value);
      if (v === null) {
        capital.setAttribute('aria-invalid', 'true');
        return;
      }
      capital.removeAttribute('aria-invalid');
      capital.value = formatCoinsShort(v);
      if (v !== getSettings().capital) saveSettings({ capital: v });
    };
    capital.addEventListener('blur', commitCapital);
    capital.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitCapital(); } });
  }
  flipper.addEventListener('change', (e) => saveSettings({ flipper: Number(e.target.value) }));
  if (active) {
    active.addEventListener('change', () => {
      const v = Number(active.value);
      if (Number.isFinite(v) && v > 0 && v <= 60) saveSettings({ active: v });
      else active.value = getSettings().active;
    });
  }

  syncProfileFromWorker({
    onDefaultOffer: (pushLocal) => {
      if (!offerEl) return;
      offerEl.hidden = false;
      offerEl.innerHTML = 'Signed in with default profile. <button class="link-btn" type="button" id="push-local-settings">Sync local settings to account</button>';
      const btn = offerEl.querySelector('#push-local-settings');
      if (btn) {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          btn.textContent = 'Syncing...';
          await pushLocal();
          offerEl.textContent = 'Synced to your account profile.';
        });
      }
    },
  });
}
