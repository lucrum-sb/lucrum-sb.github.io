// Models – GET /models: every model family and generation (Neural, Trees, Vector Search, Touch
// Odds, Rules), the Gen 4 held-out benchmark (2.75M rows), the live 6-hour scoreboard, historical
// comparison, release tests, and a compact tabbed technical reference (docs/CONTRACTS.md).
// Organised primarily by model type and secondarily by generation/version (a.b[letter]) so many
// models stay crisp, scannable, and uncluttered.
import { callWorker } from './api.js';
import './shell.js'; // the header: theme toggle, search, table labels on phones
import { renderErrorState, classifyFailure } from './errors.js';
import { formatInt, formatCompact, formatLocalTime, formatPct, formatPctSigned, signClass, modelName, esc } from './format.js';

const body = document.getElementById('models-body');
const PICK_KEY = 'lucrum.models.picked';
let chart = null;
let compChart = null;
let payload = null;
const view = {
  type: 'all',        // all | neural | trees | vector | odds | rules
  scope: 'all',       // all | live | lab | gen4
  showVariants: false,
  showDropped: false,
  picked: [],
  tier: 'all',
  fair: true,
  a: null,
  b: null,
  specTab: 'numbers', // numbers | inputs | training | leans
  numbersId: null,
};

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// --- Model taxonomy & typography helpers ---------------------------------------------------------

const TYPE_META = {
  neural: { label: 'Neural', cls: 'type-neural', dot: 'var(--accent)' },
  trees:  { label: 'Trees',  cls: 'type-trees',  dot: 'var(--buy)' },
  vector: { label: 'Vector', cls: 'type-vector', dot: 'var(--sell)' },
  odds:   { label: 'Odds',   cls: 'type-odds',   dot: 'var(--text-2)' },
  rules:  { label: 'Rules',  cls: 'type-rules',  dot: 'var(--text-3)' },
};

const FAMILY_TO_TYPE = {
  minerva: 'neural',
  faunus: 'trees',
  silvanus: 'trees',
  diana: 'vector',
  fortuna: 'odds',
  saturn: 'rules',
  janus: 'trees',
  catboost: 'trees',
  xgboost: 'trees',
  ebm: 'trees',
};

const DEFAULT_FAMILIES = [
  { id: 'minerva', name: 'Minerva', type: 'neural', typeLabel: 'Neural Network', tagline: 'Multi-horizon tabular neural curve nets predicting all 34 look-aheads and non-crossing bands in one pass.' },
  { id: 'faunus', name: 'Faunus', type: 'trees', typeLabel: 'Gradient Trees', tagline: 'Full-market LightGBM tree ensembles trained on every bazaar item and 5-minute history.' },
  { id: 'diana', name: 'Diana', type: 'vector', typeLabel: 'Vector Search', tagline: 'Non-parametric FAISS nearest-neighbour analog retrieval – zero learned weights, pure empirical quantiles.' },
  { id: 'fortuna', name: 'Fortuna', type: 'odds', typeLabel: 'Touch Probability', tagline: 'Time-to-target odds classifier answering P(price hits +3%/+5%/+10% within 12h or 48h).' },
  { id: 'silvanus', name: 'Silvanus', type: 'trees', typeLabel: 'Core Trees', tagline: 'Earlier pooled LightGBM ensembles trained on the top 271 items at hourly resolution.' },
  { id: 'saturn', name: 'Saturn', type: 'rules', typeLabel: 'Rule Baseline', tagline: 'Per-item own-history mean-reversion curve with zero learned weights.' },
];

function parseId(id) {
  const m = String(id ?? '').match(/^([a-z]+)-(\d+)(?:\.(\d+))?([a-z])?(?:-(.*))?$/);
  if (!m) return { fam: String(id ?? ''), famLabel: modelName(id), major: 0, minor: 0, ver: '', variant: '' };
  const [, fam, maj, min, letter] = m;
  const major = Number(maj);
  const minor = min !== undefined ? Number(min) : 0;
  const ver = letter ? `${maj}.${min ?? '0'}` : (minor === 0 ? maj : `${maj}.${min}`);
  return {
    fam,
    famLabel: fam.charAt(0).toUpperCase() + fam.slice(1),
    major,
    minor,
    ver,
    variant: letter || '',
  };
}

function typeOfId(id, explicitType) {
  if (explicitType && TYPE_META[explicitType]) return explicitType;
  const { fam } = parseId(id);
  return FAMILY_TO_TYPE[fam] || 'trees';
}

function typeBadge(type) {
  const t = TYPE_META[type] || TYPE_META.trees;
  return `<span class="type-tag ${t.cls}">${esc(t.label)}</span>`;
}

/** Distinct visual separation between Family name, Major.Minor version pill, and trailing variant letter. */
function modelNameHtml(id, { showFamily = true } = {}) {
  const p = parseId(id);
  const verHtml = p.ver
    ? `<span class="m-ver${p.major >= 4 ? ' gen-4' : ''}">${esc(p.ver)}${p.variant ? `<span class="m-var">${esc(p.variant)}</span>` : ''}</span>`
    : '';
  return showFamily
    ? `<span class="m-id"><span class="m-fam">${esc(p.famLabel)}</span>${verHtml}</span>`
    : `<span class="m-id">${verHtml || `<span class="m-fam">${esc(modelName(id))}</span>`}</span>`;
}

function seriesStyle(ids) {
  const palette = [cssVar('--accent'), cssVar('--buy'), cssVar('--sell'), cssVar('--loss'), cssVar('--text-2')];
  const out = {};
  ids.forEach((id, k) => {
    out[id] = id === 'saturn-1.0'
      ? { color: cssVar('--text-3'), dash: [4, 3] }
      : { color: palette[k % palette.length], dash: k >= palette.length ? [6, 3] : [] };
  });
  return out;
}

const day = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '–');
const shortDay = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: '2-digit', month: 'short', day: 'numeric' }) : '–');
const pct = (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 1));
const pct2 = (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 2));

const bestText = (vals, fmt, { positive = false } = {}) => {
  const ok = vals.filter((v) => Number.isFinite(v));
  if (ok.length < 2) return null;
  const top = Math.max(...ok);
  return positive && (!(top > 0) || fmt(top) === fmt(0)) ? null : fmt(top);
};

// --- Top filter bar (Model Type + Scope) ---------------------------------------------------------

function filterBarHtml(d) {
  const types = [
    ['all', 'All types', null],
    ['neural', 'Neural', 'var(--accent)'],
    ['trees', 'Trees', 'var(--buy)'],
    ['vector', 'Vector', 'var(--sell)'],
    ['odds', 'Odds', 'var(--text-2)'],
    ['rules', 'Rules', 'var(--text-3)'],
  ];
  const scopes = [
    ['all', 'All'],
    ['gen4', 'Gen 4'],
    ['live', 'Live'],
    ['lab', 'Lab'],
  ];
  const hasLab = Boolean(d.lab?.models?.length);
  return `
    <div class="models-filter-bar" role="region" aria-label="Filter models">
      <div class="models-filter-group">
        <span class="label">Type</span>
        <div class="tabs" role="group" aria-label="Model type">
          ${types.map(([k, label, dot]) => `
            <button class="tab" type="button" data-type="${k}" aria-pressed="${view.type === k}">
              ${dot ? `<span class="t-dot" style="--dot:${dot}"></span>` : ''}${label}
            </button>`).join('')}
        </div>
      </div>
      ${hasLab ? `
      <div class="models-filter-group">
        <span class="label">View</span>
        <div class="tabs" role="group" aria-label="Model status and generation">
          ${scopes.map(([k, label]) => `
            <button class="tab" type="button" data-scope="${k}" aria-pressed="${view.scope === k}">${label}</button>`).join('')}
        </div>
      </div>` : ''}
    </div>`;
}

// --- Section 1: Gen 4 Held-Out Lab Benchmark (2.75M rows) ----------------------------------------

function labBenchmarkHtml(d) {
  const lab = d.lab;
  if (!lab?.models?.length) return '';
  const scored = lab.models.filter((m) => m.metrics);
  const visible = scored.filter((m) => {
    if (m.dropped && !view.showDropped) return false;
    if (m.variantOf && !view.showVariants) return false;
    if (view.type !== 'all' && typeOfId(m.id, m.type) !== view.type) return false;
    if (view.scope === 'live' && m.status !== 'live') return false;
    if (view.scope === 'lab' && m.status !== 'lab') return false;
    if (view.scope === 'gen4' && m.gen < 4 && m.id !== lab.baseline) return false;
    return true;
  });

  const cols = [
    ['all', 'All', true],
    ['h12', '<= 12h', true],
    ['h48', '12h–2d', false],
    ['h5d', '2–5d', false],
    ['gt5', '> 5d', false],
    ['liquid', 'Liquid', false],
  ];
  const order = [...visible].sort((a, b) => (b.metrics.all ?? -9) - (a.metrics.all ?? -9));
  const best = Object.fromEntries(cols.map(([k]) => [k, bestText(order.map((m) => m.metrics[k]), pct2, { positive: true })]));
  const maxPos = Object.fromEntries(cols.filter(([, , bar]) => bar).map(([k]) => [k, Math.max(0.01, ...order.map((m) => Math.max(0, m.metrics[k] ?? 0)))]));

  const barColor = (t) => (TYPE_META[t]?.dot || 'var(--text-3)');

  const rowsHtml = order.map((m) => {
    const t = typeOfId(m.id, m.type);
    const isAnchor = m.id === lab.baseline;
    const statusChip = m.status === 'live'
      ? '<span class="chip chip-live">live</span>'
      : m.dropped ? '<span class="chip chip-drop">dropped</span>'
      : m.winner ? '<span class="chip chip-accent">best</span>'
      : '<span class="chip chip-lab">lab</span>';
    const cls = [isAnchor ? 'is-anchor' : '', m.dropped ? 'is-dropped' : '', m.variantOf ? 'is-variant' : ''].filter(Boolean).join(' ');
    return `<tr${cls ? ` class="${cls}"` : ''}>
      <td class="key">${modelNameHtml(m.id)} ${statusChip}</td>
      <td data-label="Type">${typeBadge(t)}</td>
      ${cols.map(([k, label, showBar]) => {
        const v = m.metrics[k];
        const isBest = v !== null && v !== undefined && pct2(v) === best[k];
        const numText = pct2(v);
        if (showBar && Number.isFinite(v) && v > 0) {
          const w = Math.min(100, Math.round((v / maxPos[k]) * 100));
          return `<td class="num ${signClass(v)}${isBest ? ' best' : ''}" data-label="${label}"><span class="skill-cell"><span>${numText}</span><span class="skill-bar"><span style="width:${w}%;--bar-c:${barColor(t)}"></span></span></span></td>`;
        }
        return `<td class="num ${signClass(v ?? 0)}${isBest ? ' best' : ''}" data-label="${label}">${numText}</td>`;
      }).join('')}
      <td class="num dimmer" data-label="Train">${m.trainMin ? `${Math.round(m.trainMin)}m` : '–'}</td>
    </tr>`;
  }).join('');

  return `
    <div class="section-bar">
      <h2 class="section-heading">Gen 4 benchmark</h2>
      <div class="section-bar-controls">
        <label class="filter-check"><input type="checkbox" id="toggle-variants"${view.showVariants ? ' checked' : ''} /><span>All variants (a–e)</span></label>
        <label class="filter-check"><input type="checkbox" id="toggle-dropped"${view.showDropped ? ' checked' : ''} /><span>Dropped baselines</span></label>
      </div>
    </div>
    <div class="card">
      <p class="dim card-lede">${esc(lab.note)}</p>
      ${order.length ? `
      <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
        <thead><tr>
          <th>Model</th>
          <th>Type</th>
          ${cols.map(([, label]) => `<th class="num">${label}</th>`).join('')}
          <th class="num">Train</th>
        </tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table></div></div>
      <p class="dimmer table-note">${formatCompact(lab.rows)} held-out forecasts across ${formatInt(lab.items)} items (holdout ${esc(lab.holdout)}). Blue: best in column. Showing family winners and live Faunus 3.1 anchor by default.</p>`
      : '<p class="dimmer" style="margin:0">No benchmarked models match the active filter.</p>'}
    </div>`;
}

// --- Section 2: Model Families Directory (grouped by type, version ladder inside) ----------------

function buildFamilyCatalog(d) {
  const families = d.families?.length ? d.families : DEFAULT_FAMILIES;
  const liveById = Object.fromEntries((d.models ?? []).map((m) => [m.id, m]));
  const labById = Object.fromEntries((d.lab?.models ?? []).map((m) => [m.id, m]));

  // Merge live + non-dropped lab models per family (deduplicating faunus-3.1 which is in both).
  const byFamily = Object.fromEntries(families.map((f) => [f.id, []]));
  const seen = new Set();

  const pushModel = (entry) => {
    if (seen.has(entry.id) || entry.dropped) return;
    seen.add(entry.id);
    if (!byFamily[entry.family]) byFamily[entry.family] = [];
    byFamily[entry.family].push(entry);
  };

  for (const m of d.lab?.models ?? []) {
    if (m.dropped) continue;
    const live = liveById[m.id];
    const p = parseId(m.id);
    pushModel({
      id: m.id,
      family: m.family || p.fam,
      type: typeOfId(m.id, m.type),
      gen: m.gen ?? p.major,
      major: p.major,
      minor: p.minor,
      variant: p.variant,
      variantOf: m.variantOf || null,
      winner: Boolean(m.winner),
      status: live ? 'live' : 'lab',
      isDefault: Boolean(live?.isDefault),
      released: live?.released || m.released || null,
      arch: m.arch || null,
      summary: live?.summary || m.summary || '',
      strengths: live?.strengths || m.strengths || '',
      weaknesses: live?.weaknesses || m.weaknesses || '',
      metrics: m.metrics || null,
      training: live?.training || null,
    });
  }

  for (const m of d.models ?? []) {
    const p = parseId(m.id);
    const lab = labById[m.id];
    pushModel({
      id: m.id,
      family: p.fam,
      type: typeOfId(m.id),
      gen: p.major,
      major: p.major,
      minor: p.minor,
      variant: p.variant,
      variantOf: null,
      winner: false,
      status: 'live',
      isDefault: Boolean(m.isDefault),
      released: m.released || null,
      arch: m.training ? `${formatInt(m.training.inputs)} inputs · ${formatInt(m.training.trees)} trees · ${formatCompact(m.training.parameters)} params` : 'No learned weights',
      summary: m.summary || '',
      strengths: m.strengths || '',
      weaknesses: m.weaknesses || '',
      metrics: lab?.metrics || null,
      training: m.training || null,
    });
  }

  // Sort versions inside each family newest-first: major desc, minor desc, variant asc (a before b).
  for (const list of Object.values(byFamily)) {
    list.sort((a, b) => (b.major - a.major) || (b.minor - a.minor) || a.variant.localeCompare(b.variant));
  }
  return { families, byFamily };
}

function versionStatsHtml(m) {
  if (m.metrics) {
    const parts = [];
    if (m.metrics.all !== null && m.metrics.all !== undefined) {
      parts.push(`<span class="ver-stat"><span class="k">all</span><span class="${signClass(m.metrics.all)}">${pct2(m.metrics.all)}</span></span>`);
    }
    if (m.metrics.h12 !== null && m.metrics.h12 !== undefined) {
      parts.push(`<span class="ver-stat"><span class="k">&lt;=12h</span><span class="${signClass(m.metrics.h12)}">${pct2(m.metrics.h12)}</span></span>`);
    }
    if (m.metrics.liquid !== null && m.metrics.liquid !== undefined && parts.length < 3) {
      parts.push(`<span class="ver-stat"><span class="k">liq</span><span class="${signClass(m.metrics.liquid)}">${pct2(m.metrics.liquid)}</span></span>`);
    }
    return parts.join('');
  }
  if (m.training) {
    return `<span class="ver-stat"><span class="k">trees</span><span class="dim">${formatInt(m.training.trees)}</span></span>
            <span class="ver-stat"><span class="k">items</span><span class="dim">${formatInt(m.training.items)}</span></span>`;
  }
  if (m.id === 'fortuna-4.0') {
    return `<span class="ver-stat"><span class="k">targets</span><span class="dim">+3/5/10%</span></span>`;
  }
  return `<span class="ver-stat"><span class="dimmer">baseline</span></span>`;
}

function familiesDirectoryHtml(d) {
  const { families, byFamily } = buildFamilyCatalog(d);
  const panels = [];

  for (const fam of families) {
    if (view.type !== 'all' && fam.type !== view.type) continue;
    const allItems = byFamily[fam.id] ?? [];
    const filtered = allItems.filter((m) => {
      if (view.scope === 'live' && m.status !== 'live') return false;
      if (view.scope === 'lab' && m.status !== 'lab') return false;
      if (view.scope === 'gen4' && m.gen < 4) return false;
      return true;
    });
    if (!filtered.length) continue;

    // Group sub-variants (e.g. minerva-4.0b..e under minerva-4.0a) unless "All variants" is checked.
    const subByParent = {};
    for (const m of filtered) {
      if (m.variantOf) {
        if (!subByParent[m.variantOf]) subByParent[m.variantOf] = [];
        subByParent[m.variantOf].push(m);
      }
    }
    const primaries = view.showVariants ? filtered : filtered.filter((m) => !m.variantOf);

    const rowsHtml = primaries.map((m) => {
      const subs = !view.showVariants ? (subByParent[m.id] ?? []) : [];
      const badge = m.isDefault
        ? '<span class="chip chip-accent">default</span>'
        : m.status === 'live'
          ? '<span class="chip chip-live">live</span>'
          : m.winner
            ? '<span class="chip chip-accent">lab best</span>'
            : '<span class="chip chip-lab">lab</span>';
      const subBadge = subs.length ? `<span class="dimmer mono" style="font-size:0.68rem">+${subs.length} var</span>` : '';
      return `
        <details class="ver-row">
          <summary>
            <div class="ver-row-id">
              ${modelNameHtml(m.id)}
              ${badge}
              ${subBadge}
            </div>
            <div class="ver-row-sum">${esc(m.summary)}</div>
            <div class="ver-row-stats">
              ${versionStatsHtml(m)}
              <span class="ver-caret" aria-hidden="true">&#9656;</span>
            </div>
          </summary>
          <div class="ver-detail">
            ${m.arch || m.released ? `<p class="ver-arch">${m.released ? `Released ${esc(day(Date.parse(m.released)))}` : ''}${m.released && m.arch ? ' · ' : ''}${m.arch ? esc(m.arch) : ''}</p>` : ''}
            ${m.strengths || m.weaknesses ? `
            <dl class="ver-notes">
              ${m.strengths ? `<dt>Better at</dt><dd>${esc(m.strengths)}</dd>` : ''}
              ${m.weaknesses ? `<dt>Worse at</dt><dd>${esc(m.weaknesses)}</dd>` : ''}
            </dl>` : ''}
            ${subs.length ? `
            <div class="ver-subvariants">
              <p class="ver-subvariants-title">Tested variants (${subs.length})</p>
              <div class="ver-sub-grid">
                ${subs.map((s) => `
                  <div class="ver-sub-item">
                    <span>${modelNameHtml(s.id, { showFamily: false })} <span class="sub-desc">${esc(s.arch?.split('·')[0]?.trim() || '')}</span></span>
                    <span class="num ${signClass(s.metrics?.all ?? 0)}">${s.metrics ? pct2(s.metrics.all) : '–'}</span>
                  </div>`).join('')}
              </div>
            </div>` : ''}
          </div>
        </details>`;
    }).join('');

    panels.push(`
      <section class="family-panel">
        <div class="family-head">
          <div>
            <div class="family-title">
              ${typeBadge(fam.type)}
              <h3>${esc(fam.name)}</h3>
              <span class="family-count">${primaries.length} version${primaries.length === 1 ? '' : 's'}</span>
            </div>
            <p class="family-tagline">${esc(fam.tagline)}</p>
          </div>
        </div>
        <div class="ver-list">${rowsHtml}</div>
      </section>`);
  }

  return `
    <div class="section-bar">
      <h2 class="section-heading">Model families</h2>
      <span class="dimmer mono" style="font-size:0.72rem">Click any version for details · Major = tech jump · Minor = refinement · Letter = variant</span>
    </div>
    ${panels.length ? `<div class="family-stack">${panels.join('')}</div>` : '<div class="card"><p class="dimmer" style="margin:0">No model families match the active filter.</p></div>'}`;
}

// --- Live models comparison picker (grouped by family) -------------------------------------------

function loadPicked(ids) {
  const read = (key) => { try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) ? v : null; } catch (err) { return null; } };
  const saved = read(PICK_KEY);
  if (!saved) return ids.slice();
  const known = read(`${PICK_KEY}.known`) ?? ids;
  return ids.filter((id) => saved.includes(id) || !known.includes(id));
}

function savePicked() {
  try {
    localStorage.setItem(PICK_KEY, JSON.stringify(view.picked));
    localStorage.setItem(`${PICK_KEY}.known`, JSON.stringify(payload.models.map((m) => m.id)));
  } catch (err) { /* no persistence available */ }
}

function pickerHtml(models) {
  const groups = new Map();
  for (const m of models) {
    const { famLabel } = parseId(m.id);
    if (!groups.has(famLabel)) groups.set(famLabel, []);
    groups.get(famLabel).push(m);
  }
  return `
    <div class="model-picker" role="group" aria-label="Live models to compare">
      <span class="label">Compare live</span>
      ${[...groups].map(([fam, list]) => `
        <div class="picker-group">
          <span class="picker-fam">${esc(fam)}</span>
          <div class="tabs">${list.map((m) => {
            const p = parseId(m.id);
            const verLabel = p.ver ? `${p.ver}${p.variant}` : modelName(m.id);
            return `<button class="tab" type="button" data-pick="${esc(m.id)}" aria-pressed="${view.picked.includes(m.id)}">${esc(verLabel)}${m.isDefault ? ' <span class="dimmer">·&nbsp;def</span>' : ''}</button>`;
          }).join('')}</div>
        </div>`).join('')}
    </div>`;
}

// --- Live scoreboard -----------------------------------------------------------------------------

const BUCKETS = [['upTo12h', 'Up to 12h'], ['12hTo2d', '12h–2d'], ['2dTo5d', '2–5d'], ['over5d', 'Over 5d'], ['all', 'All']];
const TIERS = [['all', 'All'], ['liquid', 'Liquid'], ['mid', 'Mid'], ['thin', 'Thin']];
const add = (acc, a) => { if (a) for (let i = 0; i < 5; i++) acc[i] += a[i] ?? 0; return acc; };
const skillOf = (a) => (a && a[1] > 0 ? 1 - a[0] / a[1] : null);

function daySums(dayEntry, id, tier) {
  const byTier = dayEntry.m?.[id];
  const out = Object.fromEntries(BUCKETS.map(([b]) => [b, [0, 0, 0, 0, 0]]));
  if (!byTier) return out;
  for (const [t, byBucket] of Object.entries(byTier)) {
    if (tier !== 'all' && t !== tier) continue;
    for (const [b, a] of Object.entries(byBucket)) { add(out[b], a); add(out.all, a); }
  }
  return out;
}

function aggregate(sb, ids, tier, fair) {
  const days = (sb?.days ?? []).filter((d) => !fair || ids.every((id) => daySums(d, id, tier).all[4] > 0));
  const out = {};
  for (const id of ids) {
    out[id] = Object.fromEntries(BUCKETS.map(([b]) => [b, [0, 0, 0, 0, 0]]));
    for (const d of days) { const s = daySums(d, id, tier); for (const [b] of BUCKETS) add(out[id][b], s[b]); }
  }
  return { days, sums: out };
}

function headToHead(sb, a, b, tier) {
  const rows = [];
  for (const d of sb?.days ?? []) {
    const sa = daySums(d, a, tier).all; const sbb = daySums(d, b, tier).all;
    if (sa[4] > 0 && sbb[4] > 0) rows.push([sa[0], sa[1], sbb[0], sbb[1]]);
  }
  if (!rows.length) return null;
  const diff = (rs) => {
    const s = rs.reduce((acc, r) => { for (let i = 0; i < 4; i++) acc[i] += r[i]; return acc; }, [0, 0, 0, 0]);
    return s[1] > 0 && s[3] > 0 ? (1 - s[0] / s[1]) - (1 - s[2] / s[3]) : 0;
  };
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const draws = [];
  for (let k = 0; k < 2000; k++) draws.push(diff(rows.map(() => rows[Math.floor(rnd() * rows.length)])));
  draws.sort((x, y) => x - y);
  return { diff: diff(rows), lo: draws[100], hi: draws[1899], days: rows.length };
}

function scoreboardHtml(d) {
  const sb = d.scoreboard;
  const ids = view.picked;
  const live = (sb?.models ?? []).map((m) => m.id);
  const scored = sb && Object.values(sb.totals ?? {}).some((t) => t?.all?.all?.n > 0);
  const intro = `
    <p class="dim card-lede">
      Every 6 hours each live Worker model forecasts the same ${formatInt(120)} items, scored 2 hours to 14 days
      later against the real price. Only forecasts made after release count.
    </p>`;
  if (!scored) {
    return `${intro}<p class="dimmer" style="margin:0">${sb?.snapshots
      ? `${formatInt(sb.snapshots)} round${sb.snapshots === 1 ? '' : 's'} since ${esc(day(sb.since))}; first scores at the next round.`
      : 'First round at the next 6-hour mark.'} Give it a week or two.</p>`;
  }
  const inView = ids.filter((id) => live.includes(id));
  const { days, sums } = aggregate(sb, inView, view.tier, view.fair);
  const notLive = ids.filter((id) => !live.includes(id));
  const order = [...inView].sort((x, y) => (skillOf(sums[y].all) ?? -9) - (skillOf(sums[x].all) ?? -9));
  const best = Object.fromEntries(BUCKETS.map(([b]) => [b, bestText(order.map((id) => skillOf(sums[id][b])), pct, { positive: true })]));
  const since = Object.fromEntries((sb.models ?? []).map((m) => [m.id, m.since]));
  const style = seriesStyle(view.picked);
  const rows = order.map((id) => {
    const s = sums[id];
    const dir = s.all[3] > 0 ? s.all[2] / s.all[3] : null;
    return `<tr>
      <td class="key"><span class="swatch" style="--c:${style[id].color}"></span>${modelNameHtml(id)}${id === d.default ? ' <span class="chip chip-accent">default</span>' : ''}</td>
      ${BUCKETS.map(([b, label]) => { const v = skillOf(s[b]); return `<td class="num ${signClass(v ?? 0)}${v !== null && pct(v) === best[b] ? ' best' : ''}" data-label="${label}">${pct(v)}</td>`; }).join('')}
      <td class="num" data-label="Direction">${dir === null ? '–' : formatPct(dir, 0)}</td>
      <td class="num dim" data-label="Scored">${formatCompact(s.all[4])}</td>
      <td class="num dimmer" data-label="Since">${esc(shortDay(since[id]))}</td>
    </tr>`;
  }).join('');
  const span = days.length ? `${esc(shortDay(days[0].day * 86_400_000))} – ${esc(shortDay(days.at(-1).day * 86_400_000))}` : 'no day yet';
  const pairOptions = (sel) => inView.map((id) => `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${esc(modelName(id))}</option>`).join('');
  if (!inView.includes(view.a)) view.a = inView[0] ?? null;
  if (!inView.includes(view.b) || view.b === view.a) view.b = inView.find((id) => id !== view.a) ?? null;
  const h = view.a && view.b ? headToHead(sb, view.a, view.b, view.tier) : null;
  const verdict = !h ? 'Not enough shared days yet.'
    : h.days < 5 ? 'Too early to call.'
    : h.lo > 0 ? `${esc(modelName(view.a))} ahead.` : h.hi < 0 ? `${esc(modelName(view.b))} ahead.` : 'A tie so far.';
  return `${intro}
    ${pickerHtml(d.models)}
    <div class="toolbar">
      <div class="tabs" role="group" aria-label="Which items">${TIERS.map(([k, label]) => `<button class="tab" type="button" data-tier="${k}" aria-pressed="${view.tier === k}">${label}</button>`).join('')}</div>
      <label class="filter-check"><input type="checkbox" id="fair-days"${view.fair ? ' checked' : ''} /><span>Same days only</span></label>
    </div>
    ${inView.length ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr><th>Model</th>${BUCKETS.map(([, label]) => `<th class="num">${label}</th>`).join('')}<th class="num">Direction</th><th class="num">Scored</th><th class="num">Since</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>
    <p class="dimmer table-note">${view.fair ? `${formatInt(days.length)} day${days.length === 1 ? '' : 's'} all shown were scored (${span})` : 'Since each went live – periods differ'}. Blue: best. Direction: calls of a move over 1% that got the direction right.</p>`
    : '<p class="dimmer" style="margin:0">None of the models picked above has been scored yet.</p>'}
    ${notLive.length ? `<p class="dimmer table-note">Joining at the next round: ${notLive.map((id) => esc(modelName(id))).join(', ')}.</p>` : ''}
    ${inView.length > 1 ? `
    <div class="h2h">
      <div class="h2h-pick">
        <select class="input" id="h2h-a" aria-label="First model">${pairOptions(view.a)}</select>
        <span class="dimmer">against</span>
        <select class="input" id="h2h-b" aria-label="Second model">${pairOptions(view.b)}</select>
      </div>
      ${h ? `<p class="h2h-result"><span class="value ${signClass(h.diff)}">${formatPctSigned(h.diff, 2)}</span> skill over ${formatInt(h.days)} day${h.days === 1 ? '' : 's'}
        <span class="dimmer">(90% ${formatPctSigned(h.lo, 2)} to ${formatPctSigned(h.hi, 2)})</span> – ${verdict}</p>` : `<p class="dimmer h2h-result">${verdict}</p>`}
    </div>` : ''}
    <h3 class="sub-heading">Skill by how far ahead</h3>
    <div class="chart-wrap" style="height:280px"><canvas id="score-chart"></canvas></div>
    <p class="dimmer table-note">${view.tier === 'all' ? 'All items' : `${TIERS.find(([k]) => k === view.tier)[1]} items`}, since each went live.</p>`;
}

// --- 28-day historical comparison & release tests ------------------------------------------------

function comparisonHtml(d) {
  const c = d.comparison;
  if (!c?.buckets || !c?.models?.length) return '';
  const ids = view.picked.filter((id) => c.models.includes(id));
  if (!ids.length) return '<p class="dimmer" style="margin:0">None of the live models picked above is in this comparison.</p>';
  const cols = [
    ['Up to 12 hours', '<= 12h'],
    ['12 hours to 2 days', '12h–2d'],
    ['2 to 5 days', '2–5d'],
    ['Over 5 days', '> 5d'],
    ['All look-aheads', 'All'],
    ['Top 80 traded items', 'Top 80'],
    ['Liquid items', 'Liquid'],
    ['Mid items', 'Mid'],
    ['Thin items', 'Thin'],
  ];
  const skill = (b, id) => c.buckets[b]?.[id]?.skill ?? null;
  const order = [...ids].sort((x, y) => (skill('All look-aheads', y) ?? -9) - (skill('All look-aheads', x) ?? -9));
  const best = Object.fromEntries(cols.map(([b]) => [b, bestText(order.map((id) => skill(b, id)), pct, { positive: true })]));
  const bestDir = bestText(order.map((id) => c.buckets['All look-aheads']?.[id]?.direction ?? null), (v) => formatPct(v, 0));
  const style = seriesStyle(view.picked);
  const rows = order.map((id) => {
    const all = c.buckets['All look-aheads']?.[id];
    const dir = all?.direction ?? null;
    return `<tr>
      <td class="key"><span class="swatch" style="--c:${style[id]?.color || cssVar('--text-2')}"></span>${modelNameHtml(id)}${id === d.default ? ' <span class="chip chip-accent">default</span>' : ''}</td>
      ${cols.map(([b, label]) => { const v = skill(b, id); return `<td class="num ${signClass(v ?? 0)}${v !== null && pct(v) === best[b] ? ' best' : ''}" data-label="${label}">${pct(v)}</td>`; }).join('')}
      <td class="num${dir !== null && formatPct(dir, 0) === bestDir ? ' best' : ''}" data-label="Direction">${dir === null ? '–' : formatPct(dir, 0)}</td>
    </tr>`;
  }).join('');
  const h = c.headToHead;
  const h2hLine = h ? `<p class="dimmer table-note">${esc(modelName(h.a))} vs ${esc(modelName(h.b))}: <span class="${signClass(h.diff)}">${formatPctSigned(h.diff, 2)}</span> skill over ${formatInt(h.days)} days (90% ${formatPctSigned(h.lo90, 2)} to ${formatPctSigned(h.hi90, 2)}).</p>` : '';
  const spanLabel = c.from && c.to ? `${shortDay(Date.parse(c.from))} – ${shortDay(Date.parse(c.to))}` : 'Oct 1 – Oct 29';
  const spanDays = c.from && c.to ? Math.round((Date.parse(c.to) - Date.parse(c.from)) / 86_400_000) : 28;
  return `
    <p class="dim card-lede">${esc(c.note || '')}</p>
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr><th>Model</th>${cols.map(([, label]) => `<th class="num">${label}</th>`).join('')}<th class="num">Direction</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>
    ${h2hLine}
    <p class="dimmer table-note">${formatCompact(c.rows)} scored forecasts across the same ${formatInt(spanDays)} days (${esc(spanLabel)}). Blue: best.</p>
    ${c.byHorizon?.length ? `<h3 class="sub-heading">Skill by how far ahead</h3><div class="chart-wrap" style="height:280px"><canvas id="comparison-chart"></canvas></div>` : ''}`;
}

function releaseHtml(models, comp) {
  const cols = [['upTo2d', 'Up to 2d'], ['upTo5d', 'Up to 5d'], ['over5d', 'Over 5d'], ['top5d', 'Top 80, to 5d'], ['direction', 'Direction']];
  const shared = comp?.release?.models ?? null;
  const rows = models.filter((m) => (shared ? shared[m.id] : m.training?.holdout));
  const without = models.filter((m) => !(shared ? shared[m.id] : m.training?.holdout));
  if (!rows.length) return '<p class="dimmer" style="margin:0">None of the picked models has a release test.</p>';
  const fmt = (k, v) => (v === null || v === undefined ? '–' : k === 'direction' ? formatPct(v, 0) : pct(v));
  const recOf = (m) => (shared ? shared[m.id] : m.training.holdout);
  const itemsOf = (m) => (shared ? (shared[m.id]?.items ?? comp.release.items) : m.training?.items);
  const best = {};
  if (shared) {
    const sharedBest = Object.fromEntries(cols.map(([k]) => [k, bestText(rows.map((o) => recOf(o)[k]), (v) => fmt(k, v), { positive: k !== 'direction' })]));
    for (const m of rows) best[m.id] = sharedBest;
  } else {
    const testOf = (m) => `${m.training.items}:${m.training.testExamples ?? ''}`;
    for (const m of rows) {
      const group = rows.filter((o) => testOf(o) === testOf(m));
      best[m.id] = Object.fromEntries(cols.map(([k]) => [k, bestText(group.map((o) => o.training.holdout[k]), (v) => fmt(k, v), { positive: k !== 'direction' })]));
    }
  }
  const lede = shared
    ? `Same 28 days (${esc(shortDay(Date.parse(comp.release.from)))} – ${esc(shortDay(Date.parse(comp.release.to)))}) on the same ${formatInt(comp.release.items)} stratified items for every live model.`
    : 'Trained up to a cut-off, scored on the 28 unseen days after it.';
  return `
    <p class="dim card-lede">${lede}</p>
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench">
      <thead><tr><th>Model</th>${cols.map(([, label]) => `<th class="num">${label}</th>`).join('')}<th class="num">Items</th></tr></thead>
      <tbody>${rows.map((m) => { const h = recOf(m); const nItems = itemsOf(m); return `<tr><td class="key">${modelNameHtml(m.id)}</td>${cols.map(([k, label]) => `<td class="num ${k === 'direction' ? '' : signClass(h[k] ?? 0)}${Number.isFinite(h[k]) && fmt(k, h[k]) === best[m.id][k] ? ' best' : ''}" data-label="${label}">${fmt(k, h[k])}</td>`).join('')}<td class="num dimmer" data-label="Items">${nItems ? formatInt(nItems) : '–'}</td></tr>`; }).join('')}</tbody>
    </table></div></div>
    ${without.length ? `<p class="dimmer table-note">No test (nothing learned): ${without.map((m) => esc(modelName(m.id))).join(', ')}.</p>` : ''}`;
}

// --- Unified Tabbed Technical Reference Card -----------------------------------------------------

function inputsTable(inputs, ids) {
  const cell = (v) => (v === true ? '<span class="pos">✓</span>' : v === false || v === undefined ? '<span class="dimmer">–</span>' : `<span class="dim">${esc(v)}</span>`);
  return `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th>Reads</th>${ids.map((id) => `<th class="num">${esc(modelName(id))}</th>`).join('')}</tr></thead>
      <tbody>${inputs.map((r) => `<tr><td class="key">${esc(r.label)}</td>${ids.map((id) => `<td class="num" data-label="${esc(modelName(id))}">${cell(r.by[id])}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div></div>`;
}

const historyDays = (t) => Math.round((t.to - t.from) / 86_400_000);
const formatBytes = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
const duration = (sec) => (sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m` : `${Math.round(sec / 60)}m`);

function trainingTable(models) {
  const rows = [
    ['Items', (t) => formatInt(t.items), null, (t) => t.items],
    ['Examples', (t) => formatCompact(t.examples), null, (t) => t.examples],
    ['History', (t) => `${esc(shortDay(t.from))} – ${esc(shortDay(t.to))}`],
    ['Days', (t) => formatInt(historyDays(t)), null, historyDays],
    ['Inputs', (t) => formatInt(t.inputs)],
    ['Trees', (t) => `${formatInt(t.trees)}${t.sets > 1 ? ` (${t.sets} sets)` : ''}`],
    ['Look-aheads', (t) => formatInt(t.lookaheads)],
    ['Per item', (t) => formatCompact(t.examples / t.items), null, (t) => t.examples / t.items],
    ['Held out', (t) => (t.testExamples ? formatCompact(t.testExamples) : '–')],
    ['Parameters', (t) => formatCompact(t.parameters)],
    ['Splits', (t) => formatCompact(t.splits)],
    ['Deepest', (t) => formatInt(t.deepest), 'splits'],
    ['Decisions', (t) => formatCompact(t.decisionsPerForecast), 'per forecast'],
    ['File', (t) => formatBytes(t.bytes)],
    ['Learning rate', (t) => (t.params ? String(t.params.learningRate) : '–')],
    ['Leaves', (t) => (t.params ? formatInt(t.params.numLeaves) : '–'), 'per tree'],
    ['Saturn weight', (t) => (t.blend !== null && t.blend !== undefined ? formatPct(t.blend, 0) : '–'), '3.0+: per tier'],
    ['Train time', (t) => (t.trainSeconds ? duration(t.trainSeconds) : '–')],
  ];
  return `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense">
      <thead><tr><th></th>${models.map((m) => `<th class="num">${esc(modelName(m.id))}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(([label, f, note, more]) => {
        const trained = models.filter((m) => m.training && more && more(m.training) > 0);
        const most = trained.length > 1 ? trained.reduce((a, b) => (more(b.training) > more(a.training) ? b : a)) : null;
        const top = most ? f(most.training) : null;
        return `<tr><td class="key">${label}${note ? `<span class="dimmer row-note">${esc(note)}</span>` : ''}</td>${models.map((m) => `<td class="num${top !== null && trained.includes(m) && f(m.training) === top ? ' best' : ''}" data-label="${esc(modelName(m.id))}">${m.training ? f(m.training) : '<span class="dimmer">–</span>'}</td>`).join('')}</tr>`;
      }).join('')}</tbody>
    </table></div></div>`;
}

function numbers(m) {
  const t = m.training;
  if (!t) return '';
  const tile = (label, value, note) => `<div class="stat"><span class="label">${esc(label)}</span><span class="value lg">${value}</span><p class="note">${esc(note)}</p></div>`;
  return `
    <div class="grid grid-3">
      ${tile('Parameters', formatCompact(t.parameters), `${formatCompact(t.splits)} splits, ${formatCompact(t.leaves)} leaves`)}
      ${tile('Training examples', formatCompact(t.examples), `${formatInt(t.items)} items, ${formatInt(historyDays(t))} days`)}
      ${tile('Decisions per forecast', formatCompact(t.decisionsPerForecast), t.band === 'paths' ? `${formatInt(t.trees)} trees, every step of ${formatInt(t.paths)} simulated paths` : `${formatInt(t.trees)} trees × ${formatInt(t.lookaheads)} look-aheads × 2 sides`)}
      ${tile('Inputs', formatInt(t.inputs), 'price, book, flow, calendar, mayor')}
      ${tile('Deepest path', formatInt(t.deepest), `splits, ${t.meanDepth} on average`)}
      ${tile('Model file', formatBytes(t.bytes), 'run by the worker')}
    </div>`;
}

const INPUT_NAMES = {
  h: 'how far ahead', lprice: 'price level', spread: 'buy–sell spread', spgap: 'spread vs usual', act: 'trading activity',
  flowimb: 'buy vs sell flow', bookimb: 'order book lean', side: 'buy or sell side', tod: 'time of day ahead', tod0: 'time of day now',
  dow: 'day of week', seasw: 'SkyBlock season', revDn: 'bounce after a drop', revUp: 'fall after a spike', nDn: 'drops seen', nUp: 'spikes seen',
  mrBeta: 'pull back to normal', rng12: '12h range', vol12: '12h volatility', vol84: '3.5-day volatility', z1: 'last hour vs normal',
  termAge: 'mayor term so far', termLeft: 'mayor term left', evPress: 'event pressure ahead', evDelta: 'event change ahead',
  holT: 'holiday ahead', schT: 'school break ahead', hol0: 'holiday now', sch0: 'school break now', nextSign: 'next mayor', elNear: 'election close',
  dmax84: 'off the 3.5-day high', dmin84: 'off the 3.5-day low', ogap36: 'other side vs 36h', omom6: 'other side 6h move',
  spH: 'hours to a special mayor',
};
const inputName = (n) => INPUT_NAMES[n] ?? (/^gap(\d+)$/.test(n) ? `vs ${n.slice(3)}h average` : /^mom(\d+)$/.test(n) ? `${n.slice(3)}h move` : n);

function leansOn(models) {
  const learned = models.filter((m) => m.training && m.training.topInputs && m.training.topInputs.length);
  if (!learned.length) return '<p class="dimmer" style="margin:0">None of the live models picked has learned trees.</p>';
  return `
    <div class="grid model-grid">${learned.map((m) => {
      const top = m.training.topInputs;
      const max = top[0].share;
      return `<div>
        <p class="label" style="margin:0 0 0.5rem;font-family:var(--mono)">${esc(modelName(m.id))}</p>
        <div class="factor-bars">${top.map((x) => `
          <span class="factor-label" data-code="${esc(x.name)}" tabindex="0">${esc(inputName(x.name))}</span>
          <span class="bar"><span style="width:${((100 * x.share) / max).toFixed(0)}%"></span></span>
          <span class="num dim">${formatPct(x.share, 1)}</span>`).join('')}
        </div>
      </div>`;
    }).join('')}</div>
    <p class="dimmer table-note">Share of all splits testing each input. Hover for its code.</p>`;
}

function specsCardHtml(d) {
  const picked = d.models.filter((m) => view.picked.includes(m.id));
  const trained = d.models.filter((m) => m.training);
  if (!trained.some((m) => m.id === view.numbersId)) view.numbersId = trained[0]?.id ?? null;
  const active = trained.find((m) => m.id === view.numbersId) ?? trained[0];
  const tabs = [
    ['numbers', 'By the numbers'],
    ['inputs', 'What each reads'],
    ['training', 'Training'],
    ['leans', 'Leans on most'],
    ['release', 'Release tests'],
  ];
  let pane = '';
  if (view.specTab === 'numbers') {
    pane = trained.length ? `
      <div class="toolbar">
        <div class="tabs" role="group" aria-label="Live model numbers">${trained.map((m) => `
          <button class="tab" type="button" data-num="${esc(m.id)}" aria-pressed="${m.id === active.id}">${esc(modelName(m.id))}${m.isDefault ? ' <span class="dimmer">·&nbsp;def</span>' : ''}</button>`).join('')}
        </div>
      </div>
      ${numbers(active)}` : '<p class="dimmer" style="margin:0">No trained live models.</p>';
  } else if (view.specTab === 'inputs') {
    pane = picked.length ? inputsTable(d.inputs, picked.map((m) => m.id)) : '<p class="dimmer" style="margin:0">Pick a live model in the scoreboard above.</p>';
  } else if (view.specTab === 'training') {
    pane = picked.length ? trainingTable(picked) : '<p class="dimmer" style="margin:0">Pick a live model in the scoreboard above.</p>';
  } else if (view.specTab === 'leans') {
    pane = leansOn(picked);
  } else {
    pane = releaseHtml(picked, d.comparison);
  }
  return `
    <div class="toolbar">
      <div class="tabs" role="tablist" aria-label="Technical details">
        ${tabs.map(([k, label]) => `<button class="tab" type="button" role="tab" data-spec="${k}" aria-pressed="${view.specTab === k}">${label}</button>`).join('')}
      </div>
    </div>
    ${pane}`;
}

// --- Charts --------------------------------------------------------------------------------------

function lineChartConfig(el, rows, ids, highlightId) {
  const style = seriesStyle(view.picked);
  const label = (h) => (h < 48 ? `${h}h` : `${Math.round((h / 24) * 10) / 10}d`);
  return new window.Chart(el, {
    type: 'line',
    data: {
      labels: rows.map((r) => label(r.hours)),
      datasets: ids.map((id) => ({
        label: modelName(id),
        data: rows.map((r) => (r[id] === null || r[id] === undefined ? null : r[id] * 100)),
        borderColor: style[id]?.color || cssVar('--text-2'),
        backgroundColor: style[id]?.color || cssVar('--text-2'),
        borderDash: style[id]?.dash || [],
        borderWidth: id === highlightId ? 2.25 : 1.5,
        pointRadius: 2,
        pointHoverRadius: 5,
        pointHoverBorderWidth: 2,
        tension: 0.2,
        spanGaps: false,
      })),
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      animation: { duration: 180 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: cssVar('--text-2'), boxWidth: 12 } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y === null ? '–' : `${c.parsed.y >= 0 ? '+' : ''}${c.parsed.y.toFixed(1)}%`}` } },
      },
      scales: {
        x: { title: { display: true, text: 'How far ahead', color: cssVar('--text-3') }, ticks: { color: cssVar('--text-3'), autoSkip: true, maxRotation: 0 }, grid: { color: cssVar('--line') } },
        y: { title: { display: true, text: 'Skill vs flat (%)', color: cssVar('--text-3') }, ticks: { color: cssVar('--text-3') }, grid: { color: cssVar('--line') } },
      },
    },
  });
}

function drawChart(sb) {
  const el = document.getElementById('score-chart');
  if (chart) { chart.destroy(); chart = null; }
  const byHour = view.tier === 'all' ? sb?.byHour : sb?.byHourTier?.[view.tier] ?? sb?.byHour;
  if (!el || !window.Chart || !byHour?.length) return;
  const ids = view.picked.filter((id) => byHour.some((r) => r[id] !== null && r[id] !== undefined));
  chart = lineChartConfig(el, byHour, ids, payload.default);
}

function drawComparisonChart(c) {
  const el = document.getElementById('comparison-chart');
  if (compChart) { compChart.destroy(); compChart = null; }
  const byHour = c?.byHorizon;
  if (!el || !window.Chart || !byHour?.length) return;
  const ids = view.picked.filter((id) => byHour.some((r) => r[id] !== null && r[id] !== undefined));
  compChart = lineChartConfig(el, byHour, ids, ids[0] ?? payload.default);
}

// --- Page render ---------------------------------------------------------------------------------

function render(d) {
  body.innerHTML = `
    ${filterBarHtml(d)}

    ${labBenchmarkHtml(d)}

    ${familiesDirectoryHtml(d)}

    <h2 class="section-heading">Live scoreboard</h2>
    <div class="card" id="scoreboard">${scoreboardHtml(d)}</div>

    ${d.comparison?.buckets ? `<h2 class="section-heading">${d.comparison.from && d.comparison.to ? `${formatInt(Math.round((Date.parse(d.comparison.to) - Date.parse(d.comparison.from)) / 86_400_000))}-day live comparison (${esc(shortDay(Date.parse(d.comparison.from)))} – ${esc(shortDay(Date.parse(d.comparison.to)))})` : 'Comparison'}</h2><div class="card">${comparisonHtml(d)}</div>` : ''}

    <h2 class="section-heading">Technical details</h2>
    <div class="card" id="specs-card">${specsCardHtml(d)}</div>

    ${d.scoreboard?.computedAt ? `<p class="dimmer table-note">Live scoreboard updated ${esc(formatLocalTime(d.scoreboard.computedAt))}.</p>` : ''}`;
  drawChart(d.scoreboard);
  drawComparisonChart(d.comparison);
}

function renderScoreboard() {
  const el = document.getElementById('scoreboard');
  if (!el) return;
  el.innerHTML = scoreboardHtml(payload);
  drawChart(payload.scoreboard);
}

function renderSpecs() {
  const el = document.getElementById('specs-card');
  if (el) el.innerHTML = specsCardHtml(payload);
}

body.addEventListener('click', (e) => {
  const typeBtn = e.target.closest('[data-type]');
  if (typeBtn) { view.type = typeBtn.dataset.type; render(payload); return; }
  const scopeBtn = e.target.closest('[data-scope]');
  if (scopeBtn) { view.scope = scopeBtn.dataset.scope; render(payload); return; }
  const pick = e.target.closest('[data-pick]');
  if (pick) {
    const id = pick.dataset.pick;
    view.picked = view.picked.includes(id)
      ? view.picked.filter((x) => x !== id)
      : payload.models.map((m) => m.id).filter((x) => x === id || view.picked.includes(x));
    savePicked();
    render(payload);
    return;
  }
  const tier = e.target.closest('[data-tier]');
  if (tier) { view.tier = tier.dataset.tier; renderScoreboard(); return; }
  const spec = e.target.closest('[data-spec]');
  if (spec) { view.specTab = spec.dataset.spec; renderSpecs(); return; }
  const num = e.target.closest('[data-num]');
  if (num) { view.numbersId = num.dataset.num; renderSpecs(); }
});

body.addEventListener('change', (e) => {
  if (e.target.id === 'toggle-variants') { view.showVariants = e.target.checked; render(payload); return; }
  if (e.target.id === 'toggle-dropped') { view.showDropped = e.target.checked; render(payload); return; }
  if (e.target.id === 'fair-days') { view.fair = e.target.checked; renderScoreboard(); return; }
  if (e.target.id === 'h2h-a') { view.a = e.target.value; if (view.b === view.a) view.b = null; renderScoreboard(); return; }
  if (e.target.id === 'h2h-b') { view.b = e.target.value; if (view.a === view.b) view.a = null; renderScoreboard(); }
});

async function load() {
  let res;
  try {
    res = await callWorker('/models');
  } catch (err) {
    renderErrorState(body, 'unreachable');
    return;
  }
  if (res.status !== 200) {
    renderErrorState(body, classifyFailure(null, res.body) || 'unknown');
    return;
  }
  payload = res.body;
  view.picked = loadPicked(payload.models.map((m) => m.id));
  render(payload);
}

window.LucrumTheme.onChange(() => { if (payload) { drawChart(payload.scoreboard); drawComparisonChart(payload.comparison); } });
load();
