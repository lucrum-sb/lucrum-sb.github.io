// Models – GET /models: unified view of every model family and generation (Neural, Trees, Vector
// Search, Touch Odds, Path Simulator, Rules) across 1-month (28–29d) holdouts, 14-day live
// scoreboard, family version ladders, and complete technical specs (docs/CONTRACTS.md).
import { callWorker } from './api.js';
import './shell.js'; // the header: theme toggle, search, table labels on phones
import { mountModelLab } from './modelLab.js';
import { renderErrorState, classifyFailure } from './errors.js';
import { formatInt, formatCompact, formatLocalTime, formatPct, formatPctSigned, signClass, modelName, esc } from './format.js';

const body = document.getElementById('models-body');
mountModelLab();
let mainChart = null;
let payload = null;

const view = {
  type: 'all',          // all | neural | trees | vector | odds | sim | rules
  scope: 'all',         // all | gen4 | live | lab | past
  showSubmodels: false, // one global toggle for trailing-letter sub-models (a–e) everywhere
  showDropped: false,   // rejected Gen 4 baselines (CatBoost, XGBoost, EBM)
  benchWindow: '1m',    // 1m | 14d
  oneMonthScope: 'all', // all | nov8 | sep8 | oct1
  chartMode: 'curve',   // curve | bars
  overlay14d: true,     // overlay Gen 4 lab & past holdout references in 14d view
  tier: 'all',          // all | liquid | mid | thin (live 14d scoreboard)
  fair: true,           // same days only (live 14d scoreboard)
  a: null,
  b: null,
  specTab: 'numbers',   // numbers | training | inputs | release | leans
  numbersId: null,
};

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// --- Model taxonomy, colour & typography helpers -------------------------------------------------

const TYPE_META = {
  neural: { label: 'Neural',    cls: 'type-neural', dot: 'var(--accent)', varName: '--accent' },
  trees:  { label: 'Trees',     cls: 'type-trees',  dot: 'var(--buy)',    varName: '--buy' },
  vector: { label: 'Vector',    cls: 'type-vector', dot: 'var(--sell)',   varName: '--sell' },
  odds:   { label: 'Odds',      cls: 'type-odds',   dot: 'var(--text-2)', varName: '--text-2' },
  sim:    { label: 'Simulator', cls: 'type-sim',    dot: 'var(--text-2)', varName: '--text-2' },
  rules:  { label: 'Rules',     cls: 'type-rules',  dot: 'var(--text-3)', varName: '--text-3' },
};

const FAMILY_TO_TYPE = {
  minerva: 'neural', faunus: 'trees', diana: 'vector',
  fortuna: 'odds', janus: 'sim', saturn: 'rules', catboost: 'trees', xgboost: 'trees', ebm: 'trees',
};

const FAMILY_CASE = { catboost: 'CatBoost', xgboost: 'XGBoost', ebm: 'EBM' };

const DEFAULT_FAMILIES = [
  { id: 'minerva', name: 'Minerva', type: 'neural', typeLabel: 'Neural Network', tagline: 'Multi-horizon tabular neural curve nets predicting all 34 look-aheads and non-crossing bands in one pass.' },
  { id: 'faunus', name: 'Faunus', type: 'trees', typeLabel: 'Gradient Trees', tagline: 'LightGBM tree ensembles from Gen 1 (271 items, hourly) through Gen 2–3 (full market, 5-min) to Gen 4 horizon specialists.' },
  { id: 'diana', name: 'Diana', type: 'vector', typeLabel: 'Vector Search', tagline: 'Non-parametric FAISS nearest-neighbour analog retrieval – zero learned weights, pure empirical quantiles.' },
  { id: 'fortuna', name: 'Fortuna', type: 'odds', typeLabel: 'Touch Probability', tagline: 'Time-to-target odds classifier answering P(price hits +3%/+5%/+10% within 12h or 48h).' },
  { id: 'janus', name: 'Janus', type: 'sim', typeLabel: 'Path Simulator', tagline: 'Two-clock (5-minute + 2-hour) Monte Carlo tree simulator rolling out 128 joint buy/sell price paths.' },
  { id: 'saturn', name: 'Saturn', type: 'rules', typeLabel: 'Rule Baseline', tagline: 'Per-item own-history mean-reversion curve with zero learned weights.' },
];

function parseId(id) {
  const m = String(id ?? '').match(/^([a-z]+)-(\d+)(?:\.(\d+))?([a-z])?(?:-(.*))?$/);
  if (!m) return { fam: String(id ?? ''), famLabel: modelName(id), major: 0, minor: 0, ver: '', variant: '' };
  const [, fam, maj, min, letter] = m;
  const major = Number(maj);
  const minor = min !== undefined ? Number(min) : 0;
  const ver = letter ? `${maj}.${min ?? '0'}` : (minor === 0 ? maj : `${maj}.${min}`);
  const famLabel = FAMILY_CASE[fam] ?? (fam.charAt(0).toUpperCase() + fam.slice(1));
  return { fam, famLabel, major, minor, ver, variant: letter || '' };
}

function typeOfId(id, explicitType) {
  if (explicitType && TYPE_META[explicitType]) return explicitType;
  return FAMILY_TO_TYPE[parseId(id).fam] || 'trees';
}

function typeBadge(type) {
  const t = TYPE_META[type] || TYPE_META.trees;
  return `<span class="type-tag ${t.cls}">${esc(t.label)}</span>`;
}

function statusChipHtml(m) {
  if (m.dropped) return '<span class="chip chip-drop">dropped</span>';
  if (m.isDefault) return '<span class="chip chip-accent">default</span>';
  if (m.status === 'live') return '<span class="chip chip-live">live</span>';
  if (m.status === 'past') return '<span class="chip chip-past">past</span>';
  if (m.winner) return '<span class="chip chip-accent">lab best</span>';
  return '<span class="chip chip-lab">lab</span>';
}

function modelNameHtml(id, { showFamily = true } = {}) {
  const p = parseId(id);
  const verHtml = p.ver
    ? `<span class="m-ver${p.major >= 4 ? ' gen-4' : ''}">${esc(p.ver)}${p.variant ? `<span class="m-var">${esc(p.variant)}</span>` : ''}</span>`
    : '';
  return showFamily
    ? `<span class="m-id"><span class="m-fam">${esc(p.famLabel)}</span>${verHtml}</span>`
    : `<span class="m-id">${verHtml || `<span class="m-fam">${esc(modelName(id))}</span>`}</span>`;
}

// Convert a CSS hex colour (#RRGGBB) to rgba(r, g, b, alpha) for clean version stepping within a type.
function withAlpha(color, alpha) {
  const hex = color.trim();
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

// Primary visual cue = Model Type colour; secondary = Generation / Version / Sub-model dash, weight & opacity.
const VERSION_STYLES = [
  { alpha: 1.0,  width: 2.4, dash: [],           radius: 3.6, pointStyle: 'circle' },
  { alpha: 0.86, width: 1.9, dash: [8, 4],       radius: 3.0, pointStyle: 'rectRot' },
  { alpha: 0.74, width: 1.65, dash: [4, 3],      radius: 2.6, pointStyle: 'triangle' },
  { alpha: 0.62, width: 1.5, dash: [9, 3, 2, 3], radius: 2.4, pointStyle: 'rect' },
  { alpha: 0.52, width: 1.35, dash: [2, 3],      radius: 2.1, pointStyle: 'circle' },
  { alpha: 0.44, width: 1.25, dash: [1, 3],      radius: 1.9, pointStyle: 'circle' },
];

const VARIANT_DASH = {
  b: [6, 3],
  c: [3, 3],
  d: [9, 3, 2, 3],
  e: [2, 2],
};

function buildSeriesStyles(models) {
  const seenByGroup = {};
  const out = {};
  for (const m of models) {
    const group = m.dropped ? 'dropped' : m.type;
    const baseColor = m.dropped ? cssVar('--loss') : cssVar(TYPE_META[m.type]?.varName || '--text-2');
    if (m.variantOf) {
      const dash = VARIANT_DASH[m.variant] || [5, 3];
      const color = withAlpha(baseColor, 0.72);
      out[m.id] = { color, rawColor: baseColor, width: 1.5, dash, radius: 2.6, pointStyle: 'circle', glow: false };
      continue;
    }
    const idx = seenByGroup[group] ?? 0;
    seenByGroup[group] = idx + 1;
    if (m.type === 'rules') {
      out[m.id] = { color: withAlpha(baseColor, 0.8), rawColor: baseColor, width: 1.4, dash: [4, 4], radius: 2.0, pointStyle: 'circle', glow: false };
      continue;
    }
    const st = VERSION_STYLES[Math.min(idx, VERSION_STYLES.length - 1)];
    out[m.id] = {
      color: withAlpha(baseColor, st.alpha),
      rawColor: baseColor,
      width: st.width,
      dash: st.dash,
      radius: st.radius,
      pointStyle: st.pointStyle,
      glow: idx === 0 && !m.dropped,
    };
  }
  return out;
}

// Subtle glow on dark theme only (docs/BRAND.md: --glow is 1 dark, 0 light).
const glowLinePlugin = {
  id: 'lucrumGlow',
  beforeDatasetDraw(chart, args) {
    const glow = Number(cssVar('--glow') || 0);
    if (!glow) return;
    const ds = chart.data.datasets[args.index];
    if (!ds || !ds._glow) return;
    const ctx = chart.ctx;
    ctx.save();
    ctx.shadowColor = ds._rawColor || ds.borderColor;
    ctx.shadowBlur = 10;
  },
  afterDatasetDraw(chart, args) {
    const glow = Number(cssVar('--glow') || 0);
    if (!glow) return;
    const ds = chart.data.datasets[args.index];
    if (!ds || !ds._glow) return;
    chart.ctx.restore();
  },
};

const day = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '–');
const shortDay = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: '2-digit', month: 'short', day: 'numeric' }) : '–');
const pct = (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 1));
const pct2 = (v) => (v === null || v === undefined ? '–' : formatPctSigned(v, 2));
const historyDays = (t) => (t?.from && t?.to ? Math.round((t.to - t.from) / 86_400_000) : null);
const formatBytes = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
const duration = (sec) => (sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m` : `${Math.round(sec / 60)}m`);

// Avoid colouring values that round to 0.0% green or red.
function skillClass(v, decimals = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return '';
  if (Number((v * 100).toFixed(decimals)) === 0) return '';
  return signClass(v);
}

// Clean horizon axis labels (never awkward "4.7d" or "2.5d").
function formatHorizon(h) {
  if (h < 48) return `${h}h`;
  if (h % 24 === 0) return `${h / 24}d`;
  return `${h}h`;
}

const bestText = (vals, fmt, { positive = false } = {}) => {
  const ok = vals.filter((v) => Number.isFinite(v));
  if (ok.length < 2) return null;
  const top = Math.max(...ok);
  return positive && (!(top > 0) || fmt(top) === fmt(0)) ? null : fmt(top);
};

// --- Unified catalog (Live + Gen 3/4 Lab + Past, deduplicated & consistently ordered) ------------

function oct1MetricsFor(d, id) {
  const b = d.comparison?.buckets;
  if (!b || !d.comparison?.models?.includes(id)) return null;
  const get = (k) => b[k]?.[id]?.skill ?? null;
  return {
    all: get('All look-aheads'),
    h12: get('Up to 12 hours'),
    h48: get('12 hours to 2 days'),
    h5d: get('2 to 5 days'),
    gt5: get('Over 5 days'),
    liquid: get('Liquid items'),
    top80: get('Top 80 traded items'),
    mid: get('Mid items'),
    thin: get('Thin items'),
    direction: b['All look-aheads']?.[id]?.direction ?? null,
  };
}

function buildUnifiedCatalog(d) {
  const families = d.families?.length ? d.families : DEFAULT_FAMILIES;
  const famRank = Object.fromEntries(families.map((f, i) => [f.id, i]));
  const liveById = Object.fromEntries((d.models ?? []).map((m) => [m.id, m]));
  const labById = Object.fromEntries((d.lab?.models ?? []).map((m) => [m.id, m]));
  const sep8Metrics = d.sep8?.metrics ?? {};

  const all = [];
  const seen = new Set();
  const addEntry = (m) => {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    all.push(m);
  };

  for (const m of d.lab?.models ?? []) {
    const live = liveById[m.id];
    const p = parseId(m.id);
    const training = live?.training || m.training || null;
    const trainMin = m.trainMin ?? (training?.trainSeconds ? training.trainSeconds / 60 : null);
    addEntry({
      id: m.id,
      family: m.family || p.fam,
      type: typeOfId(m.id, m.type),
      gen: m.gen ?? p.major,
      major: p.major,
      minor: p.minor,
      variant: p.variant,
      variantOf: m.variantOf || null,
      winner: Boolean(m.winner),
      dropped: Boolean(m.dropped),
      status: live ? 'live' : (m.status || 'lab'),
      isDefault: Boolean(live?.isDefault),
      released: live?.released || m.released || null,
      arch: m.arch || null,
      summary: live?.summary || m.summary || '',
      strengths: live?.strengths || m.strengths || '',
      weaknesses: live?.weaknesses || m.weaknesses || '',
      nov8Metrics: m.metrics || null,
      sep8Metrics: sep8Metrics[m.id] || m.holdoutMetrics || null,
      oct1Metrics: oct1MetricsFor(d, m.id),
      trainMin,
      training,
    });
  }

  for (const m of d.models ?? []) {
    const p = parseId(m.id);
    const lab = labById[m.id];
    const t = m.training || null;
    const arch = m.id === 'saturn-1.0'
      ? 'Own-history median mean reversion · 0 learned weights'
      : t ? `${formatInt(t.inputs)} inputs · ${formatInt(t.trees)} trees · ${formatCompact(t.parameters)} params` : 'No learned weights';
    addEntry({
      id: m.id,
      family: p.fam,
      type: typeOfId(m.id),
      gen: p.major,
      major: p.major,
      minor: p.minor,
      variant: p.variant,
      variantOf: null,
      winner: false,
      dropped: false,
      status: 'live',
      isDefault: Boolean(m.isDefault),
      released: m.released || null,
      arch,
      summary: m.summary || '',
      strengths: m.strengths || '',
      weaknesses: m.weaknesses || '',
      nov8Metrics: lab?.metrics || null,
      sep8Metrics: sep8Metrics[m.id] || null,
      oct1Metrics: oct1MetricsFor(d, m.id),
      trainMin: t?.trainSeconds ? t.trainSeconds / 60 : null,
      training: t,
    });
  }

  all.sort((a, b) =>
    (b.gen - a.gen)
    || ((famRank[a.family] ?? 99) - (famRank[b.family] ?? 99))
    || (b.minor - a.minor)
    || a.variant.localeCompare(b.variant)
  );

  return { families, all, byId: Object.fromEntries(all.map((m) => [m.id, m])) };
}

function filterModels(list, { includeDropped = false, keepBaseline = null } = {}) {
  return list.filter((m) => {
    if (m.dropped && !includeDropped) return false;
    if (m.variantOf && !view.showSubmodels) return false;
    if (view.type !== 'all' && m.type !== view.type) return false;
    if (view.scope === 'live' && m.status !== 'live') return false;
    if (view.scope === 'lab' && m.status !== 'lab') return false;
    if (view.scope === 'past' && m.status !== 'past') return false;
    if (view.scope === 'gen4' && m.gen < 4 && m.id !== keepBaseline) return false;
    return true;
  });
}

// --- Top Global Filter Bar (applies to EVERY section, table, and chart) --------------------------

function filterBarHtml() {
  const types = [
    ['all', 'All types', null],
    ['neural', 'Neural', 'var(--accent)'],
    ['trees', 'Trees', 'var(--buy)'],
    ['vector', 'Vector', 'var(--sell)'],
    ['odds', 'Odds', 'var(--text-2)'],
    ['sim', 'Simulator', 'var(--text-2)'],
    ['rules', 'Rules', 'var(--text-3)'],
  ];
  const scopes = [
    ['all', 'All'],
    ['gen4', 'Gen 4'],
    ['live', 'Live'],
    ['lab', 'Lab'],
    ['past', 'Past'],
  ];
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
      <div class="models-filter-group">
        <span class="label">View</span>
        <div class="tabs" role="group" aria-label="Model status and generation">
          ${scopes.map(([k, label]) => `
            <button class="tab" type="button" data-scope="${k}" aria-pressed="${view.scope === k}">${label}</button>`).join('')}
        </div>
        <label class="filter-check" style="margin-left:0.35rem"><input type="checkbox" id="toggle-submodels"${view.showSubmodels ? ' checked' : ''} /><span>Sub-models (a–e)</span></label>
      </div>
    </div>`;
}

// --- Live scoreboard helpers (14-day live, 6h updates) -------------------------------------------

const BUCKETS = [['upTo12h', '<= 12h'], ['12hTo2d', '12h–2d'], ['2dTo5d', '2–5d'], ['over5d', '> 5d'], ['all', 'All']];
const TIERS = [['all', 'All items'], ['liquid', 'Liquid'], ['mid', 'Mid'], ['thin', 'Thin']];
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

function aggregateLive(sb, ids, tier, fair) {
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
    const sa = daySums(d, a, tier).all;
    const sbb = daySums(d, b, tier).all;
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

// --- Section 1: Unified Benchmarks & Horizon Charts (1-Month 28d AND 14-Day Live) ----------------

const WINDOW_META = {
  nov8: { label: 'Nov 8 · 28d', short: 'Nov 8 (28d)', items: 1853, rows: 2_754_912, anchor: 'faunus-3.1', rank: 0 },
  sep8: { label: 'Sep 8 · 29d', short: 'Sep 8 (29d)', items: 1820, rows: 11_485_480, anchor: 'faunus-3.0', rank: 1 },
  oct1: { label: 'Oct 1 · 28d', short: 'Oct 1 (28d)', items: 45,   rows: 36_446,     anchor: 'faunus-3.1', rank: 2 },
};

function getOneMonthRows(d) {
  const { all } = buildUnifiedCatalog(d);
  const mode = view.oneMonthScope;
  const includeDropped = view.showDropped && (mode === 'all' || mode === 'nov8');
  const keepBase = mode === 'nov8' ? d.lab?.baseline : mode === 'sep8' ? d.sep8?.baseline : null;
  const visible = filterModels(all, { includeDropped, keepBaseline: keepBase });

  const rows = [];
  for (const m of visible) {
    if (mode === 'nov8') {
      if (m.nov8Metrics) rows.push({ m, win: 'nov8', metrics: m.nov8Metrics, isAnchor: m.id === d.lab?.baseline });
    } else if (mode === 'sep8') {
      if (m.sep8Metrics && m.sep8Metrics.all != null) rows.push({ m, win: 'sep8', metrics: m.sep8Metrics, isAnchor: m.id === d.sep8?.baseline });
    } else if (mode === 'oct1') {
      if (m.oct1Metrics) rows.push({ m, win: 'oct1', metrics: m.oct1Metrics, isAnchor: m.id === 'faunus-3.1' });
    } else {
      // Unified 'all' 1-month view: every benchmarked model once under its primary 28–29d holdout window.
      if (m.nov8Metrics) {
        rows.push({ m, win: 'nov8', metrics: m.nov8Metrics, isAnchor: m.id === d.lab?.baseline });
      } else if (m.sep8Metrics && m.sep8Metrics.all != null) {
        rows.push({ m, win: 'sep8', metrics: m.sep8Metrics, isAnchor: m.id === d.sep8?.baseline });
      } else if (m.oct1Metrics) {
        rows.push({ m, win: 'oct1', metrics: m.oct1Metrics, isAnchor: false });
      }
    }
  }

  // Sort by window (Nov 8 -> Sep 8 -> Oct 1) then overall skill desc so shared windows stay cleanly grouped.
  rows.sort((a, b) =>
    (WINDOW_META[a.win].rank - WINDOW_META[b.win].rank)
    || ((b.metrics.all ?? -9) - (a.metrics.all ?? -9))
  );
  return rows;
}

function oneMonthHtml(d) {
  const rows = getOneMonthRows(d);
  const mode = view.oneMonthScope;
  const styles = buildSeriesStyles(rows.map((r) => r.m));

  const subTabs = [
    ['all', 'All 1-month'],
    ['nov8', 'Nov 8 · Gen 4 (2.75M)'],
    ['sep8', 'Sep 8 · Gen 2/3 (11.5M)'],
    ['oct1', 'Oct 1 · Live 7 (45 items)'],
  ];

  const cols = mode === 'oct1'
    ? [['all', 'All', true], ['h12', '<= 12h', true], ['h48', '12h–2d', false], ['h5d', '2–5d', false], ['gt5', '> 5d', false], ['top80', 'Top 80', false], ['liquid', 'Liquid', false], ['mid', 'Mid', false], ['thin', 'Thin', false]]
    : [['all', 'All', true], ['h12', '<= 12h', true], ['h48', '12h–2d', false], ['h5d', '2–5d', false], ['gt5', '> 5d', false], ['liquid', 'Liquid', false]];

  // Compute column-best strictly within each shared window so cross-window rows are never unfairly compared.
  const bestByWin = {};
  for (const w of ['nov8', 'sep8', 'oct1']) {
    const grp = rows.filter((r) => r.win === w);
    bestByWin[w] = Object.fromEntries(cols.map(([k]) => [k, bestText(grp.map((r) => r.metrics[k]), pct2, { positive: true })]));
  }
  const maxPos = Object.fromEntries(
    cols.filter(([, , bar]) => bar).map(([k]) => [k, Math.max(0.01, ...rows.map((r) => Math.max(0, r.metrics[k] ?? 0)))])
  );
  const barColor = (m) => (m.dropped ? 'var(--loss)' : (TYPE_META[m.type]?.dot || 'var(--text-3)'));

  const lede = mode === 'nov8'
    ? (d.lab?.note || 'Nov 8 – Dec 6 28-day holdout across 1,853 items (2.75M forecasts, strict no-lookahead).')
    : mode === 'sep8'
      ? (d.sep8?.note || 'Sep 8 – Oct 7 29-day holdout across 1,820 items (11.5M forecasts, strict no-lookahead).')
      : mode === 'oct1'
        ? 'Oct 1 – Oct 29 28-day retrospective comparison across 45 stratified items (36.4k forecasts). Faunus 3.1 final weights were trained through Dec 6; see 14-Day Live for strict out-of-sample live scoring.'
        : 'All benchmarked models across their 28–29 day holdout windows (Nov 8 for Gen 4 vs Faunus 3.1, Sep 8 for Gen 2/3, Saturn 1 & past models, Oct 1 for Gen 1). Blue highlights the best score within each shared window.';

  const showWinCol = mode === 'all';
  const showTrainCol = mode !== 'oct1';
  const showDirCol = mode === 'oct1';

  let lastWin = null;
  const colHide = (k) => (k === 'gt5' ? ' col-md' : '');
  const bodyRows = rows.map((r) => {
    const { m, win, metrics, isAnchor } = r;
    const divider = showWinCol && lastWin && lastWin !== win ? ' win-break' : '';
    lastWin = win;
    const cls = [isAnchor ? 'is-anchor' : '', m.dropped ? 'is-dropped' : '', m.variantOf ? 'is-variant' : '', divider].filter(Boolean).join(' ');
    const st = styles[m.id];
    const dir = metrics.direction;
    return `<tr${cls ? ` class="${cls}"` : ''}>
      <td class="key"><span class="swatch" style="--c:${st?.color || 'var(--text-3)'}"></span>${modelNameHtml(m.id)} ${statusChipHtml(m)}</td>
      <td class="col-md" data-label="Type">${typeBadge(m.type)}</td>
      ${cols.map(([k, label, showBar]) => {
        const v = metrics[k];
        const isBest = Number.isFinite(v) && pct2(v) === bestByWin[win][k];
        const numText = pct2(v);
        const sCls = skillClass(v, 2);
        const hCls = colHide(k);
        if (showBar && Number.isFinite(v) && v > 0) {
          const w = Math.min(100, Math.round((v / maxPos[k]) * 100));
          return `<td class="num ${sCls}${isBest ? ' best' : ''}${hCls}" data-label="${label}"><span class="skill-cell"><span>${numText}</span><span class="skill-bar"><span style="width:${w}%;--bar-c:${barColor(m)}"></span></span></span></td>`;
        }
        return `<td class="num ${sCls}${isBest ? ' best' : ''}${hCls}" data-label="${label}">${numText}</td>`;
      }).join('')}
      ${showDirCol ? `<td class="num dim col-md" data-label="Direction">${dir === null || dir === undefined ? '–' : formatPct(dir, 0)}</td>` : ''}
      ${showWinCol ? `<td class="num dimmer col-lg" data-label="Window"><span class="win-tag">${esc(WINDOW_META[win].label)}</span></td>` : ''}
      ${showTrainCol ? `<td class="num dimmer col-lg" data-label="Train">${m.trainMin ? `${Math.round(m.trainMin)}m` : '–'}</td>` : ''}
    </tr>`;
  }).join('');

  const hasPartialNov8 = rows.some((r) => r.win === 'nov8' && (r.metrics.h48 === null || r.metrics.h5d === null || r.metrics.gt5 === null));
  const chartTitle = mode === 'sep8'
    ? 'Skill by horizon (2h – 14d · Sep 8 holdout)'
    : mode === 'oct1'
      ? 'Skill by horizon (2h – 10d · Oct 1 replay)'
      : 'Visual comparison across look-aheads & slices';

  const notes = [];
  if (mode === 'all' || mode === 'nov8') {
    notes.push('Blue marks best per shared window.');
    if (hasPartialNov8) notes.push('Intermediate 12h–5d buckets were not logged in the Nov 8 export for Faunus 3.1 and Diana 4.x (switch to Headline slices for full apples-to-apples bars).');
  }
  if (mode === 'sep8') {
    notes.push('Minerva 3 standalone shown (+6.18% all; +8.40% blended with Faunus 3). Janus 3 scored 65.6% direction and -27.3% liquid on 1,476 items (thin-item rollout drift excluded from MAE curve).');
  }
  if (mode === 'oct1' && d.comparison?.headToHead) {
    const h = d.comparison.headToHead;
    notes.push(`${modelName(h.a)} vs ${modelName(h.b)}: ${formatPctSigned(h.diff, 2)} skill over ${formatInt(h.days)} days (90% ${formatPctSigned(h.lo90, 2)} to ${formatPctSigned(h.hi90, 2)}).`);
  }
  if (!view.showSubmodels && (mode === 'all' || mode === 'nov8')) {
    notes.push('Toggle Sub-models (a–e) above to inspect all variants.');
  }

  return `
    <div class="toolbar bench-subbar">
      <div class="tabs" role="group" aria-label="1-month holdout window">
        ${subTabs.map(([k, label]) => `<button class="tab" type="button" data-1m="${k}" aria-pressed="${mode === k}">${label}</button>`).join('')}
      </div>
      ${mode === 'all' || mode === 'nov8' ? `<label class="filter-check"><input type="checkbox" id="toggle-dropped"${view.showDropped ? ' checked' : ''} /><span>Dropped baselines</span></label>` : ''}
    </div>
    <p class="dim card-lede">${esc(lede)}</p>
    ${rows.length ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr>
        <th>Model</th>
        <th class="col-md">Type</th>
        ${cols.map(([k, label]) => `<th class="num${colHide(k)}">${label}</th>`).join('')}
        ${showDirCol ? '<th class="num col-md">Dir</th>' : ''}
        ${showWinCol ? '<th class="num col-lg">Window</th>' : ''}
        ${showTrainCol ? '<th class="num col-lg">Train</th>' : ''}
      </tr></thead>
      <tbody>${bodyRows}</tbody>
    </table></div></div>
    <p class="dimmer table-note">${esc(notes.join(' '))}</p>
    <div class="toolbar" style="margin-top:1.15rem">
      <h3 class="sub-heading" style="margin:0">${esc(chartTitle)}</h3>
      <div class="tabs" role="group" aria-label="Chart mode">
        <button class="tab" type="button" data-chartmode="curve" aria-pressed="${view.chartMode === 'curve'}">Horizon curve</button>
        <button class="tab" type="button" data-chartmode="bars" aria-pressed="${view.chartMode === 'bars'}">Headline slices</button>
      </div>
    </div>
    <div class="chart-wrap" style="height:300px"><canvas id="bench-chart"></canvas></div>`
    : '<p class="dimmer" style="margin:0">No benchmarked models match the active filter.</p>'}`;
}

function getLive14dState(d) {
  const sb = d.scoreboard;
  const { all, byId } = buildUnifiedCatalog(d);
  const liveIds = (sb?.models ?? []).map((m) => m.id);
  const visibleAll = filterModels(all, { includeDropped: false });
  const liveModels = visibleAll.filter((m) => liveIds.includes(m.id));
  const refModels = view.overlay14d
    ? visibleAll.filter((m) => !liveIds.includes(m.id) && (m.nov8Metrics || (m.sep8Metrics && m.sep8Metrics.all != null)))
    : [];
  return { sb, liveIds, liveModels, refModels, byId };
}

function live14dHtml(d) {
  const { sb, liveModels, refModels } = getLive14dState(d);
  const scored = sb && Object.values(sb.totals ?? {}).some((t) => t?.all?.all?.n > 0);
  const intro = 'Every 6 hours each live Worker model forecasts the same 120 stratified items, scored 2 hours to 14 days later against real market prices. Toggle holdout overlay to compare Gen 4 lab and archived past models alongside live curves.';

  if (!scored) {
    return `<p class="dim card-lede">${esc(intro)}</p>
      <p class="dimmer" style="margin:0">${sb?.snapshots
        ? `${formatInt(sb.snapshots)} round${sb.snapshots === 1 ? '' : 's'} since ${esc(day(sb.since))}; first scores at the next round.`
        : 'First round at the next 6-hour mark.'}</p>`;
  }

  const liveIds = liveModels.map((m) => m.id);
  const { days, sums } = aggregateLive(sb, liveIds, view.tier, view.fair);
  const orderedLive = [...liveModels].sort((a, b) => (skillOf(sums[b.id]?.all) ?? -9) - (skillOf(sums[a.id]?.all) ?? -9));
  const orderedRef = [...refModels].sort((a, b) => {
    const wa = a.nov8Metrics ? 0 : 1;
    const wb = b.nov8Metrics ? 0 : 1;
    if (wa !== wb) return wa - wb;
    const va = a.nov8Metrics?.all ?? a.sep8Metrics?.all ?? -9;
    const vb = b.nov8Metrics?.all ?? b.sep8Metrics?.all ?? -9;
    return vb - va;
  });

  const styleList = [...orderedLive, ...orderedRef];
  const styles = buildSeriesStyles(styleList);

  const bestLive = Object.fromEntries(BUCKETS.map(([b]) => [b, bestText(orderedLive.map((m) => skillOf(sums[m.id][b])), pct, { positive: true })]));
  const span = days.length ? `${shortDay(days[0].day * 86_400_000)} – ${shortDay(days.at(-1).day * 86_400_000)}` : 'no shared day';

  const liveRowsHtml = orderedLive.map((m) => {
    const s = sums[m.id];
    // Require >= 20 directional calls so flat rule baselines (e.g. Saturn 1 with 1 call) never show a spurious 100%.
    const dir = s.all[3] >= 20 ? s.all[2] / s.all[3] : null;
    const st = styles[m.id];
    return `<tr>
      <td class="key"><span class="swatch" style="--c:${st?.color || 'var(--text-3)'}"></span>${modelNameHtml(m.id)} ${statusChipHtml(m)}</td>
      <td data-label="Type">${typeBadge(m.type)}</td>
      ${BUCKETS.map(([b, label]) => {
        const v = skillOf(s[b]);
        const isBest = v !== null && pct(v) === bestLive[b];
        return `<td class="num ${skillClass(v, 1)}${isBest ? ' best' : ''}" data-label="${label}">${pct(v)}</td>`;
      }).join('')}
      <td class="num dim" data-label="Dir">${dir === null ? '–' : formatPct(dir, 0)}</td>
      <td class="num dimmer" data-label="Window"><span class="win-tag">Live · ${formatInt(days.length)}d</span></td>
    </tr>`;
  }).join('');

  const refAnchorNov8 = d.lab?.models?.find((x) => x.id === d.lab?.baseline)?.metrics?.all ?? null;
  const refAnchorSep8 = d.sep8?.metrics?.[d.sep8?.baseline]?.all ?? null;

  const refRowsHtml = orderedRef.length ? `
    <tr class="group-divider-row"><td colspan="9">Holdout benchmarks (not yet live-scored – shown with window &amp; delta vs anchor)</td></tr>
    ${orderedRef.map((m) => {
      const win = m.nov8Metrics ? 'nov8' : 'sep8';
      const met = m.nov8Metrics || m.sep8Metrics;
      const st = styles[m.id];
      const anchorVal = win === 'nov8' ? refAnchorNov8 : refAnchorSep8;
      const anchorLabel = win === 'nov8' ? 'vs 3.1' : 'vs 3';
      const delta = Number.isFinite(met.all) && Number.isFinite(anchorVal) ? met.all - anchorVal : null;
      const vals = [met.h12, met.h48, met.h5d, met.gt5, view.tier === 'liquid' ? met.liquid : met.all];
      return `<tr class="is-ref-row${m.variantOf ? ' is-variant' : ''}">
        <td class="key"><span class="swatch" style="--c:${st?.color || 'var(--text-3)'}"></span>${modelNameHtml(m.id)} ${statusChipHtml(m)}</td>
        <td data-label="Type">${typeBadge(m.type)}</td>
        ${vals.map((v, i) => `<td class="num ${skillClass(v, 1)}" data-label="${BUCKETS[i][1]}">${pct(v)}</td>`).join('')}
        <td class="num ${skillClass(delta, 1)}" data-label="vs Anchor">${delta === null ? '–' : `${formatPctSigned(delta, 1)} <span class="dimmer">${anchorLabel}</span>`}</td>
        <td class="num dimmer" data-label="Window"><span class="win-tag">${esc(WINDOW_META[win].label)}</span></td>
      </tr>`;
    }).join('')}` : '';

  const inViewIds = orderedLive.map((m) => m.id);
  if (!inViewIds.includes(view.a)) view.a = inViewIds[0] ?? null;
  if (!inViewIds.includes(view.b) || view.b === view.a) view.b = inViewIds.find((id) => id !== view.a) ?? null;
  const pairOptions = (sel) => inViewIds.map((id) => `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${esc(modelName(id))}</option>`).join('');
  const h = view.a && view.b ? headToHead(sb, view.a, view.b, view.tier) : null;
  const verdict = !h ? 'Not enough shared days yet.'
    : h.days < 5 ? 'Too early to call.'
    : h.lo > 0 ? `${esc(modelName(view.a))} ahead.` : h.hi < 0 ? `${esc(modelName(view.b))} ahead.` : 'A tie so far.';

  const hasAnyRows = orderedLive.length || orderedRef.length;
  const showOverlayToggle = view.scope !== 'live';

  return `
    <div class="toolbar bench-subbar">
      <div class="tabs" role="group" aria-label="Liquidity tier">
        ${TIERS.map(([k, label]) => `<button class="tab" type="button" data-tier="${k}" aria-pressed="${view.tier === k}">${label}</button>`).join('')}
      </div>
      <div class="section-bar-controls">
        <label class="filter-check"><input type="checkbox" id="fair-days"${view.fair ? ' checked' : ''} /><span>Same days only</span></label>
        ${showOverlayToggle ? `<label class="filter-check"><input type="checkbox" id="toggle-overlay14d"${view.overlay14d ? ' checked' : ''} /><span>Overlay lab &amp; past holdouts</span></label>` : ''}
      </div>
    </div>
    <p class="dim card-lede">${esc(intro)}</p>
    ${hasAnyRows ? `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr>
        <th>Model</th>
        <th>Type</th>
        ${BUCKETS.map(([, label]) => `<th class="num">${label}</th>`).join('')}
        <th class="num">Dir / Delta</th>
        <th class="num">Window</th>
      </tr></thead>
      <tbody>${liveRowsHtml}${refRowsHtml}</tbody>
    </table></div></div>
    <p class="dimmer table-note">${orderedLive.length ? `Live window: ${formatInt(days.length)} shared day${days.length === 1 ? '' : 's'} (${esc(span)}), ${formatCompact(sums[orderedLive[0].id]?.all?.[4])} scored forecasts per model. Blue: best live model.` : 'No live-scored models match the active filter; showing holdout benchmarks only.'}</p>
    ${inViewIds.length > 1 ? `
    <div class="h2h">
      <div class="h2h-pick">
        <span class="label" style="margin:0">Live head-to-head</span>
        <select class="input" id="h2h-a" aria-label="First model">${pairOptions(view.a)}</select>
        <span class="dimmer">vs</span>
        <select class="input" id="h2h-b" aria-label="Second model">${pairOptions(view.b)}</select>
      </div>
      ${h ? `<p class="h2h-result"><span class="value ${skillClass(h.diff, 2)}">${formatPctSigned(h.diff, 2)}</span> skill over ${formatInt(h.days)} day${h.days === 1 ? '' : 's'}
        <span class="dimmer">(90% ${formatPctSigned(h.lo, 2)} to ${formatPctSigned(h.hi, 2)})</span> – ${verdict}</p>` : `<p class="dimmer h2h-result">${verdict}</p>`}
    </div>` : ''}
    <div class="toolbar" style="margin-top:1.15rem">
      <h3 class="sub-heading" style="margin:0">Skill by how far ahead (2h – 14d)</h3>
      <div class="tabs" role="group" aria-label="Chart mode">
        <button class="tab" type="button" data-chartmode="curve" aria-pressed="${view.chartMode === 'curve'}">Horizon curve</button>
        <button class="tab" type="button" data-chartmode="bars" aria-pressed="${view.chartMode === 'bars'}">Headline slices</button>
      </div>
    </div>
    <div class="chart-wrap" style="height:300px"><canvas id="bench-chart"></canvas></div>`
    : '<p class="dimmer" style="margin:0">No models match the active filter.</p>'}`;
}

function benchmarksSectionHtml(d) {
  return `
    <div class="section-bar">
      <h2 class="section-heading">Benchmarks &amp; horizon curves</h2>
      <div class="tabs" role="group" aria-label="Evaluation window">
        <button class="tab" type="button" data-bwin="1m" aria-pressed="${view.benchWindow === '1m'}">1-Month (28d)</button>
        <button class="tab" type="button" data-bwin="14d" aria-pressed="${view.benchWindow === '14d'}">14-Day Live</button>
      </div>
    </div>
    <div class="card" id="bench-card">
      ${view.benchWindow === '1m' ? oneMonthHtml(d) : live14dHtml(d)}
    </div>`;
}

// --- Unified Chart Renderer ----------------------------------------------------------------------

function commonChartOptions({ xTitle, yDecimals = 2 }) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 160 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        labels: {
          color: cssVar('--text-2'),
          boxWidth: 14,
          boxHeight: 2,
          usePointStyle: false,
          font: { family: cssVar('--mono'), size: 11 },
        },
      },
      tooltip: {
        itemSort: (a, b) => (b.parsed.y ?? -999) - (a.parsed.y ?? -999),
        callbacks: {
          label: (c) => {
            const v = c.parsed.y;
            if (v === null || v === undefined || Number.isNaN(v)) return `${c.dataset.label}: –`;
            const s = v.toFixed(yDecimals);
            const txt = Number(s) === 0 ? `${(0).toFixed(yDecimals)}%` : `${v > 0 ? '+' : ''}${s}%`;
            return `${c.dataset.label}: ${txt}`;
          },
        },
      },
    },
    scales: {
      x: {
        title: { display: true, text: xTitle, color: cssVar('--text-3'), font: { family: cssVar('--mono'), size: 11 } },
        ticks: { color: cssVar('--text-2'), autoSkip: true, maxRotation: 0, font: { family: cssVar('--mono'), size: 11 } },
        grid: { color: cssVar('--line') },
      },
      y: {
        title: { display: true, text: 'Skill vs flat (%)', color: cssVar('--text-3'), font: { family: cssVar('--mono'), size: 11 } },
        ticks: {
          color: cssVar('--text-3'),
          font: { family: cssVar('--mono'), size: 11 },
          callback: (v) => `${v > 0 ? '+' : ''}${v}%`,
        },
        grid: { color: cssVar('--line') },
      },
    },
  };
}

function drawBarSlices(el, entries) {
  const labels = entries.map((e) => modelName(e.m.id));
  mainChart = new window.Chart(el, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'All look-aheads', data: entries.map((e) => (Number.isFinite(e.all) ? e.all * 100 : null)), backgroundColor: cssVar('--accent'), borderRadius: 3 },
        { label: '<= 12h',          data: entries.map((e) => (Number.isFinite(e.h12) ? e.h12 * 100 : null)), backgroundColor: cssVar('--buy'),    borderRadius: 3 },
        { label: 'Liquid items',    data: entries.map((e) => (Number.isFinite(e.liquid) ? e.liquid * 100 : null)), backgroundColor: cssVar('--sell'), borderRadius: 3 },
      ],
    },
    options: {
      ...commonChartOptions({ xTitle: 'Model', yDecimals: 2 }),
      scales: {
        x: { ticks: { color: cssVar('--text-2'), font: { family: cssVar('--mono'), size: 11 } }, grid: { display: false } },
        y: {
          title: { display: true, text: 'Skill vs flat (%)', color: cssVar('--text-3'), font: { family: cssVar('--mono'), size: 11 } },
          ticks: { color: cssVar('--text-3'), font: { family: cssVar('--mono'), size: 11 }, callback: (v) => `${v > 0 ? '+' : ''}${v}%` },
          grid: { color: cssVar('--line') },
        },
      },
    },
  });
}

function drawBenchChart(d) {
  const el = document.getElementById('bench-chart');
  if (mainChart) { mainChart.destroy(); mainChart = null; }
  if (!el || !window.Chart || !d) return;

  if (view.benchWindow === '1m') {
    const rows = getOneMonthRows(d);
    if (!rows.length) return;
    const mode = view.oneMonthScope;

    if (view.chartMode === 'bars') {
      drawBarSlices(el, rows.map((r) => ({ m: r.m, all: r.metrics.all, h12: r.metrics.h12, liquid: r.metrics.liquid })));
      return;
    }

    const styles = buildSeriesStyles(rows.map((r) => r.m));

    // Detailed 32-point horizon curves for dedicated single-window Sep 8 or Oct 1 views.
    if (mode === 'sep8' && d.sep8?.byHorizon?.length) {
      const hrs = d.sep8.byHorizon;
      const hasPositive = rows.some(({ metrics }) => (metrics.all ?? 0) > 0);
      const datasets = rows.map(({ m }) => {
        const st = styles[m.id];
        const hasExact = hrs.some((row) => row[m.id] != null);
        // For Minerva 3 (logged by 4 regimes on Sep 8), plot regime anchors cleanly at 8h / 24h / 72h / 240h.
        const data = hasExact
          ? hrs.map((row) => (row[m.id] == null ? null : row[m.id] * 100))
          : hrs.map((row) => {
            if (row.hours === 8) return m.sep8Metrics?.h12 != null ? m.sep8Metrics.h12 * 100 : null;
            if (row.hours === 24) return m.sep8Metrics?.h48 != null ? m.sep8Metrics.h48 * 100 : null;
            if (row.hours === 72) return m.sep8Metrics?.h5d != null ? m.sep8Metrics.h5d * 100 : null;
            if (row.hours === 240) return m.sep8Metrics?.gt5 != null ? m.sep8Metrics.gt5 * 100 : null;
            return null;
          });
        const minVal = Math.min(...data.filter((v) => v !== null));
        return {
          label: `${modelName(m.id)}${!hasExact ? ' (4 regimes)' : ''}`,
          data,
          hidden: hasPositive && minVal < -20,
          borderColor: st.color,
          backgroundColor: st.color,
          _rawColor: st.rawColor,
          _glow: st.glow,
          borderDash: st.dash,
          borderWidth: st.width,
          pointRadius: hasExact ? st.radius * 0.7 : 4.2,
          pointHoverRadius: 5.5,
          pointStyle: st.pointStyle,
          tension: 0.2,
          spanGaps: !hasExact,
        };
      });
      mainChart = new window.Chart(el, {
        type: 'line',
        data: { labels: hrs.map((r) => formatHorizon(r.hours)), datasets },
        options: commonChartOptions({ xTitle: 'How far ahead (Sep 8 – Oct 7 holdout)', yDecimals: 2 }),
        plugins: [glowLinePlugin],
      });
      return;
    }

    if (mode === 'oct1' && d.comparison?.byHorizon?.length) {
      const hrs = d.comparison.byHorizon;
      const datasets = rows.map(({ m }) => {
        const st = styles[m.id];
        return {
          label: modelName(m.id),
          data: hrs.map((row) => (row[m.id] == null ? null : row[m.id] * 100)),
          borderColor: st.color,
          backgroundColor: st.color,
          _rawColor: st.rawColor,
          _glow: st.glow,
          borderDash: st.dash,
          borderWidth: st.width,
          pointRadius: st.radius * 0.65,
          pointHoverRadius: 5.5,
          pointStyle: st.pointStyle,
          tension: 0.2,
          spanGaps: false,
        };
      });
      mainChart = new window.Chart(el, {
        type: 'line',
        data: { labels: hrs.map((r) => formatHorizon(r.hours)), datasets },
        options: commonChartOptions({ xTitle: 'How far ahead (Oct 1 – Oct 29 replay)', yDecimals: 2 }),
        plugins: [glowLinePlugin],
      });
      return;
    }

    // 4-regime horizon curve for Nov 8 and unified All 1-month view (spanGaps: false so missing buckets never fake a straight line).
    const regimes = [['h12', '<= 12h'], ['h48', '12h–2d'], ['h5d', '2–5d'], ['gt5', '> 5d']];
    const hasPositive = rows.some(({ metrics }) => (metrics.all ?? 0) > 0);
    const datasets = rows.map(({ m, win, metrics }) => {
      const st = styles[m.id];
      const tag = mode === 'all' ? ` [${WINDOW_META[win].label.split(' · ')[0]}]` : (m.status === 'live' ? ' (live)' : '');
      const data = regimes.map(([k]) => (metrics[k] == null ? null : metrics[k] * 100));
      const valid = data.filter((v) => v !== null);
      const minVal = valid.length ? Math.min(...valid) : 0;
      return {
        label: `${modelName(m.id)}${tag}`,
        data,
        hidden: hasPositive && minVal < -20,
        borderColor: st.color,
        backgroundColor: st.color,
        _rawColor: st.rawColor,
        _glow: st.glow,
        borderDash: st.dash,
        borderWidth: st.width,
        pointRadius: valid.length <= 2 ? 5 : st.radius,
        pointHoverRadius: 6.5,
        pointStyle: st.pointStyle,
        tension: 0.22,
        spanGaps: false,
      };
    });
    mainChart = new window.Chart(el, {
      type: 'line',
      data: { labels: regimes.map(([, l]) => l), datasets },
      options: commonChartOptions({ xTitle: mode === 'nov8' ? 'Horizon regime (Nov 8 28-day holdout)' : 'Horizon regime (28–29 day holdouts, tagged by window)', yDecimals: 2 }),
      plugins: [glowLinePlugin],
    });
    return;
  }

  // 14-Day Live chart (+ optional Gen 4 / Past holdout reference overlay)
  const { sb, liveModels, refModels } = getLive14dState(d);
  const byHour = view.tier === 'all' ? sb?.byHour : sb?.byHourTier?.[view.tier] ?? sb?.byHour;
  if (!byHour?.length) return;

  const liveIds = liveModels.map((m) => m.id);
  const { sums } = aggregateLive(sb, liveIds, view.tier, view.fair);
  const orderedLive = [...liveModels].sort((a, b) => (skillOf(sums[b.id]?.all) ?? -9) - (skillOf(sums[a.id]?.all) ?? -9));
  const orderedRef = [...refModels].sort((a, b) => ((b.nov8Metrics?.all ?? b.sep8Metrics?.all ?? -9) - (a.nov8Metrics?.all ?? a.sep8Metrics?.all ?? -9)));

  if (view.chartMode === 'bars') {
    const entries = [
      ...orderedLive.map((m) => ({
        m,
        all: skillOf(sums[m.id]?.all),
        h12: skillOf(sums[m.id]?.upTo12h),
        liquid: sb?.totals?.[m.id]?.liquid?.all?.skill ?? null,
      })),
      ...orderedRef.map((m) => {
        const met = m.nov8Metrics || m.sep8Metrics;
        return { m, all: met?.all ?? null, h12: met?.h12 ?? null, liquid: met?.liquid ?? null };
      }),
    ];
    if (entries.length) drawBarSlices(el, entries);
    return;
  }

  const styles = buildSeriesStyles([...orderedLive, ...orderedRef]);
  const datasets = [];

  for (const m of orderedLive) {
    if (!byHour.some((r) => r[m.id] != null)) continue;
    const st = styles[m.id];
    datasets.push({
      label: modelName(m.id),
      data: byHour.map((r) => (r[m.id] == null ? null : r[m.id] * 100)),
      borderColor: st.color,
      backgroundColor: st.color,
      _rawColor: st.rawColor,
      _glow: st.glow,
      borderDash: st.dash,
      borderWidth: st.width,
      pointRadius: st.radius * 0.75,
      pointHoverRadius: 5.5,
      pointStyle: st.pointStyle,
      tension: 0.2,
      spanGaps: false,
    });
  }

  // Overlay benchmarked lab/past models onto the 2h–14d grid (exact Sep 8 knots for Faunus 2; 4 regime anchors for Gen 4 / Minerva 3).
  const sep8ByH = Object.fromEntries((d.sep8?.byHorizon ?? []).map((r) => [r.hours, r]));
  for (const m of orderedRef) {
    const st = styles[m.id];
    const win = m.nov8Metrics ? 'Nov 8' : 'Sep 8';
    const met = m.nov8Metrics || m.sep8Metrics;
    const hasExactSep8 = !m.nov8Metrics && byHour.some((r) => sep8ByH[r.hours]?.[m.id] != null);
    const data = hasExactSep8
      ? byHour.map((r) => (sep8ByH[r.hours]?.[m.id] == null ? null : sep8ByH[r.hours][m.id] * 100))
      : byHour.map((r) => {
        if (r.hours === 8) return met?.h12 != null ? met.h12 * 100 : null;
        if (r.hours === 24) return met?.h48 != null ? met.h48 * 100 : null;
        if (r.hours === 72) return met?.h5d != null ? met.h5d * 100 : null;
        if (r.hours === 240) return met?.gt5 != null ? met.gt5 * 100 : null;
        return null;
      });
    const nonNull = data.filter((v) => v !== null).length;
    if (!nonNull) continue;
    datasets.push({
      label: `${modelName(m.id)} [${win}]`,
      data,
      borderColor: st.color,
      backgroundColor: st.color,
      _rawColor: st.rawColor,
      _glow: false,
      borderDash: st.dash.length ? st.dash : [6, 3],
      borderWidth: Math.min(st.width, 1.9),
      pointRadius: hasExactSep8 ? 2.4 : 4.2,
      pointHoverRadius: 6,
      pointStyle: hasExactSep8 ? st.pointStyle : 'rectRot',
      tension: 0.22,
      spanGaps: !hasExactSep8 && nonNull === 4,
    });
  }

  mainChart = new window.Chart(el, {
    type: 'line',
    data: { labels: byHour.map((r) => formatHorizon(r.hours)), datasets },
    options: commonChartOptions({ xTitle: 'How far ahead (2h – 14d)', yDecimals: 1 }),
    plugins: [glowLinePlugin],
  });
}

// --- Section 2: Model Families Directory ---------------------------------------------------------

function versionStatsHtml(m) {
  const met = m.nov8Metrics || m.sep8Metrics || m.oct1Metrics;
  if (met && met.all != null) {
    const parts = [];
    parts.push(`<span class="ver-stat"><span class="k">all</span><span class="${skillClass(met.all, 2)}">${pct2(met.all)}</span></span>`);
    if (met.h12 != null) parts.push(`<span class="ver-stat"><span class="k">&lt;=12h</span><span class="${skillClass(met.h12, 2)}">${pct2(met.h12)}</span></span>`);
    if (met.liquid != null && parts.length < 3) parts.push(`<span class="ver-stat"><span class="k">liq</span><span class="${skillClass(met.liquid, 2)}">${pct2(met.liquid)}</span></span>`);
    return parts.join('');
  }
  if (m.training?.kind === 'sim') {
    return `<span class="ver-stat"><span class="k">paths</span><span class="dim">${formatInt(m.training.paths || 128)}</span></span>
            <span class="ver-stat"><span class="k">dir</span><span class="dim">66%</span></span>`;
  }
  if (m.id === 'fortuna-4.0') {
    return `<span class="ver-stat"><span class="k">targets</span><span class="dim">+3/5/10%</span></span>
            <span class="ver-stat"><span class="k">horizons</span><span class="dim">12h / 48h</span></span>`;
  }
  if (m.training?.trees) {
    return `<span class="ver-stat"><span class="k">trees</span><span class="dim">${formatInt(m.training.trees)}</span></span>
            <span class="ver-stat"><span class="k">items</span><span class="dim">${formatInt(m.training.items)}</span></span>`;
  }
  return '<span class="ver-stat"><span class="dimmer">rule baseline</span></span>';
}

function familiesDirectoryHtml(d) {
  const { families, all } = buildUnifiedCatalog(d);
  const panels = [];

  for (const fam of families) {
    if (view.type !== 'all' && fam.type !== view.type) continue;
    const famModels = all.filter((m) => m.family === fam.id && !m.dropped && (
      view.scope === 'all'
      || (view.scope === 'live' && m.status === 'live')
      || (view.scope === 'lab' && m.status === 'lab')
      || (view.scope === 'past' && m.status === 'past')
      || (view.scope === 'gen4' && m.gen >= 4)
    ));
    if (!famModels.length) continue;

    famModels.sort((a, b) => (b.major - a.major) || (b.minor - a.minor) || a.variant.localeCompare(b.variant));

    const subByParent = {};
    for (const m of famModels) {
      if (m.variantOf) {
        if (!subByParent[m.variantOf]) subByParent[m.variantOf] = [];
        subByParent[m.variantOf].push(m);
      }
    }
    const shown = view.showSubmodels ? famModels : famModels.filter((m) => !m.variantOf);

    const rowsHtml = shown.map((m) => {
      const subs = !view.showSubmodels ? (subByParent[m.id] ?? []) : [];
      const subBadge = subs.length ? `<span class="dimmer mono" style="font-size:0.68rem">+${subs.length} sub</span>` : '';
      return `
        <details class="ver-row${m.variantOf ? ' is-subrow' : ''}">
          <summary>
            <div class="ver-row-id">
              ${modelNameHtml(m.id)}
              ${statusChipHtml(m)}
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
              <p class="ver-subvariants-title">Sub-models (${subs.length})</p>
              <div class="ver-sub-grid">
                ${subs.map((s) => `
                  <div class="ver-sub-item">
                    <span>${modelNameHtml(s.id, { showFamily: false })} <span class="sub-desc">${esc(s.arch?.split('·')[0]?.trim() || '')}</span></span>
                    <span class="num ${skillClass(s.nov8Metrics?.all, 2)}">${s.nov8Metrics ? pct2(s.nov8Metrics.all) : '–'}</span>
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
              <span class="family-count">${shown.length} version${shown.length === 1 ? '' : 's'}</span>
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
      <span class="dimmer mono" style="font-size:0.72rem">Major = tech jump · Minor = refinement · Letter = sub-model</span>
    </div>
    ${panels.length ? `<div class="family-stack">${panels.join('')}</div>` : '<div class="card"><p class="dimmer" style="margin:0">No model families match the active filter.</p></div>'}`;
}

// --- Section 3: Technical Reference (every model, zero overflow) ---------------------------------

function numbersTilesHtml(m) {
  const t = m.training;
  const tile = (label, value, note) => `<div class="stat"><span class="label">${esc(label)}</span><span class="value lg">${value}</span><p class="note">${esc(note)}</p></div>`;

  // Rule baseline (Saturn 1) – complete 6-tile spec card instead of dead empty state.
  if (!t || m.type === 'rules') {
    return `
      <div class="grid grid-3">
        ${tile('Learned parameters', '0', 'pure own-history rule baseline')}
        ${tile('History read', '1 item', 'damped pull back toward recent median')}
        ${tile('Inputs', '1', 'own recent price series only')}
        ${tile('Look-ahead', 'Any', 'analytic reversion curve across any span')}
        ${tile('Uncertainty band', 'Historical', 'empirical 25th–75th error quantiles')}
        ${tile('Runtime', '< 1 ms', 'bundled directly in Worker, zero R2 I/O')}
      </div>`;
  }

  const days = historyDays(t);

  if (t.kind === 'neural') {
    return `
      <div class="grid grid-3">
        ${tile('Parameters', formatCompact(t.parameters), t.perSeedParams ? `${formatCompact(t.perSeedParams)} per seed × ${formatInt(t.seeds)} seeds` : `${formatInt(t.seeds)} seeds`)}
        ${tile('Architecture', `${formatInt(t.layers)}L × ${formatInt(t.width)}`, m.arch || 'residual neural curve net')}
        ${tile('Training examples', formatCompact(t.examples), `${formatInt(t.items)} items${days ? `, ${formatInt(days)} days` : ''}`)}
        ${tile('Inputs', formatInt(t.inputs), 'price, spread, book, calendar, mayor, activity')}
        ${tile('Look-aheads', formatInt(t.lookaheads), t.band === 'quantiles' ? 'all horizons + q25/q75 in 1 pass' : 'curve net + 24h patch path simulator')}
        ${tile('Train time', t.trainSeconds ? duration(t.trainSeconds) : '–', 'GPU VRAM-resident float16')}
      </div>`;
  }

  if (t.kind === 'vector') {
    return `
      <div class="grid grid-3">
        ${tile('Learned parameters', '0', 'non-parametric analog search')}
        ${tile('Indexed states', formatCompact(t.origins || t.examples), `${formatInt(t.items)} items, ${formatInt(days || 365)} days`)}
        ${tile('Search space', `${formatInt(t.inputs)}D`, `${t.metric || 'L2'} · top ${formatInt(t.k)} analogs`)}
        ${tile('Look-aheads', formatInt(t.lookaheads), 'empirical quantiles per horizon')}
        ${tile('Uncertainty band', '~48%', 'calibrated 25th–75th empirical quantiles')}
        ${tile('Index + eval time', t.trainSeconds ? duration(t.trainSeconds) : '–', 'FAISS IVF on CPU')}
      </div>`;
  }

  if (t.kind === 'odds') {
    return `
      <div class="grid grid-3">
        ${tile('Classifiers', formatInt(t.sets || 4), '+3%/+5% in 12h · +5%/+10% in 48h')}
        ${tile('Training origins', formatCompact(t.examples), `${formatInt(t.items)} items, ${formatInt(days || 365)} days`)}
        ${tile('Inputs', formatInt(t.inputs), 'origin price, flow, book, calendar, mayor')}
        ${tile('Leaves', formatInt(t.params?.numLeaves || 255), `LightGBM binary log-loss · lr ${t.params?.learningRate ?? 0.04}`)}
        ${tile('Output', 'P(touch)', 'fill odds for target-profit sell orders')}
        ${tile('Train time', t.trainSeconds ? duration(t.trainSeconds) : '–', 'CPU multi-threaded')}
      </div>`;
  }

  if (t.kind === 'sim') {
    return `
      <div class="grid grid-3">
        ${tile('Monte Carlo paths', formatInt(t.paths || 128), 'joint buy/sell simulated trajectories')}
        ${tile('Step ensembles', `${formatInt(t.sets || 8)} (${formatInt(t.trees)} trees)`, `5m clock (48h) + 2h clock (14d) · ${formatCompact(t.parameters)} params`)}
        ${tile('Training examples', formatCompact(t.examples), `${formatInt(t.items)} items, ${formatInt(days || 368)} days`)}
        ${tile('Inputs', formatInt(t.inputs), 'price, spread, flow, book, events, calendar')}
        ${tile('Decisions / forecast', formatCompact(t.decisionsPerForecast), `${formatInt(t.params?.numLeaves || 31)} leaves · lr ${t.params?.learningRate ?? 0.08}`)}
        ${tile('File / Train time', `${t.bytes ? formatBytes(t.bytes) : '–'} · ${t.trainSeconds ? duration(t.trainSeconds) : '–'}`, 'recorded from worker/models/janus3.0.json')}
      </div>`;
  }

  // Gradient trees (Gen 1–4 LightGBM)
  return `
    <div class="grid grid-3">
      ${tile(t.parameters ? 'Parameters' : 'Horizon sets', t.parameters ? formatCompact(t.parameters) : `${formatInt(t.sets || 1)} sets`, t.splits ? `${formatCompact(t.splits)} splits, ${formatCompact(t.leaves)} leaves` : `${formatInt(t.params?.numLeaves || 511)} leaves/tree · lr ${t.params?.learningRate ?? 0.03}`)}
      ${tile('Training examples', formatCompact(t.examples), `${formatInt(t.items)} items${days ? `, ${formatInt(days)} days` : ''}`)}
      ${tile(t.decisionsPerForecast ? 'Decisions / forecast' : 'Held-out scored', t.decisionsPerForecast ? formatCompact(t.decisionsPerForecast) : formatCompact(t.testExamples), t.trees ? `${formatInt(t.trees)} trees × ${formatInt(t.lookaheads)} horizons × 2 sides` : 'strict no-lookahead 28-day holdout')}
      ${tile('Inputs', formatInt(t.inputs), 'price, book, flow, calendar, mayor')}
      ${tile(t.deepest ? 'Deepest path' : 'Look-aheads', t.deepest ? formatInt(t.deepest) : formatInt(t.lookaheads), t.deepest ? `splits, ${t.meanDepth} on average` : (t.lookaheads >= 30 ? '2h to 30 days (720h)' : '2h to 14 days (336h)'))}
      ${tile(t.bytes && t.trainSeconds ? 'File / Train time' : (t.bytes ? 'Model file' : 'Train time'), t.bytes && t.trainSeconds ? `${formatBytes(t.bytes)} · ${duration(t.trainSeconds)}` : (t.bytes ? formatBytes(t.bytes) : (t.trainSeconds ? duration(t.trainSeconds) : '–')), t.bytes ? 'packed JSON in R2 / Worker' : 'CPU multi-threaded')}
    </div>`;
}

// Transposed Training table (Models as ROWS -> zero 2,300px horizontal overflow!).
function trainingTable(models) {
  const archLabel = (m) => {
    const t = m.training;
    if (!t || m.type === 'rules') return 'rules';
    if (t.kind === 'neural') return `${t.layers}L×${t.width} (${t.seeds}s)`;
    if (t.kind === 'vector') return `${t.inputs}D ${t.metric === 'Manhattan L1' ? 'L1' : 'L2'} k=${t.k}`;
    if (t.kind === 'odds') return `${t.sets}× binary`;
    if (t.kind === 'sim') return `${t.sets}× ${t.params?.numLeaves || 31}L · ${t.paths || 128}p`;
    if (t.trees) return `${formatInt(t.trees)}t · ${t.params?.numLeaves || 63}L`;
    if (t.sets > 1) return `${t.sets}× ${t.params?.numLeaves || 511}L`;
    return `${t.params?.numLeaves || 63}L trees`;
  };

  const sizeTime = (t) => {
    if (!t) return '–';
    const parts = [];
    if (t.bytes) parts.push(formatBytes(t.bytes));
    if (t.trainSeconds) parts.push(duration(t.trainSeconds));
    return parts.length ? parts.join(' · ') : '–';
  };

  const maxItems = Math.max(0, ...models.map((m) => m.training?.items ?? 0));
  const maxEx = Math.max(0, ...models.map((m) => m.training?.examples ?? 0));

  return `
    <div class="table-wrap"><div class="table-scroll"><table class="ledger dense matrix-table">
      <thead><tr>
        <th>Model</th>
        <th>Type</th>
        <th class="num">Items</th>
        <th class="num">Examples</th>
        <th class="num">History</th>
        <th class="num">Inputs</th>
        <th class="num">Structure</th>
        <th class="num">Horizons</th>
        <th class="num">Held out</th>
        <th class="num">Params</th>
        <th class="num">Band</th>
        <th class="num">LR</th>
        <th class="num">Size / Time</th>
      </tr></thead>
      <tbody>${models.map((m) => {
        const t = m.training;
        const days = historyDays(t);
        const hist = t?.from && t?.to ? `${shortDay(t.from)} – ${shortDay(t.to)} (${days}d)` : '–';
        return `<tr${m.variantOf ? ' class="is-variant"' : ''}>
          <td class="key">${modelNameHtml(m.id)} ${statusChipHtml(m)}</td>
          <td>${typeBadge(m.type)}</td>
          <td class="num${t?.items && t.items === maxItems && models.length > 1 ? ' best' : ''}">${t?.items ? formatInt(t.items) : '–'}</td>
          <td class="num${t?.examples && t.examples === maxEx && models.length > 1 ? ' best' : ''}">${t?.examples ? formatCompact(t.examples) : '–'}</td>
          <td class="num dim">${esc(hist)}</td>
          <td class="num">${t?.inputs ? formatInt(t.inputs) : (m.type === 'rules' ? '1' : '–')}</td>
          <td class="num dim">${esc(archLabel(m))}</td>
          <td class="num">${t?.lookaheads ? formatInt(t.lookaheads) : (m.type === 'rules' ? 'any' : '–')}</td>
          <td class="num dim">${t?.testExamples ? formatCompact(t.testExamples) : '–'}</td>
          <td class="num">${t?.parameters != null ? formatCompact(t.parameters) : (m.type === 'rules' ? '0' : '–')}</td>
          <td class="num dim">${t?.band ? esc(t.band) : (m.type === 'rules' ? 'hist' : '–')}</td>
          <td class="num dim">${t?.params?.learningRate != null ? String(t.params.learningRate) : '–'}</td>
          <td class="num dimmer">${esc(sizeTime(t))}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div></div>`;
}

// Grouped, transposed "What each reads" (Models as ROWS across 2 crisp sub-tables -> zero overflow, all 17 inputs shown!).
const INPUT_SHORT = {
  'Learns across items': 'Cross-item',
  'Price levels, momentum, volatility': 'Price / Mom',
  'Spread and other side': 'Spread',
  'Order book and volume': 'Book / Vol',
  'Time of day and week': 'Time',
  'Player activity curve': 'Activity',
  'Upcoming events': 'Events',
  'Events just ended': 'Post-event',
  'Mayor perk events': 'Perks',
  'Election': 'Election',
  'Own bounce-back': 'Bounce',
  'Holidays and school breaks': 'Holidays',
  '2-hour points for 2 days': '2h Grid',
  'Look-ahead horizon': 'Horizon',
  'Uncertainty bands': 'Bands',
  'Non-crossing uncertainty bands': 'Bands',
  'Weighted to tradeable items': 'Weighted',
  'Items and bars': 'Items & Bars',
};

const SIGNAL_LABELS = new Set([
  'Learns across items', 'Price levels, momentum, volatility', 'Spread and other side',
  'Order book and volume', 'Time of day and week', 'Player activity curve',
  'Upcoming events', 'Events just ended', 'Mayor perk events',
]);

function inputsTable(inputs, models) {
  const cell = (v) => (v === true ? '<span class="pos">✓</span>' : v === false || v === undefined ? '<span class="dimmer">–</span>' : `<span class="dim">${esc(v)}</span>`);
  const groupA = inputs.filter((r) => SIGNAL_LABELS.has(r.label));
  const groupB = inputs.filter((r) => !SIGNAL_LABELS.has(r.label));

  const renderGroup = (title, cols) => {
    if (!cols.length) return '';
    return `
      <h3 class="sub-heading" style="margin-top:0.2rem">${esc(title)}</h3>
      <div class="table-wrap" style="margin-bottom:1.1rem"><div class="table-scroll"><table class="ledger dense matrix-table">
        <thead><tr>
          <th>Model</th>
          ${cols.map((c) => `<th class="num" title="${esc(c.label)}">${esc(INPUT_SHORT[c.label] || c.label)}</th>`).join('')}
        </tr></thead>
        <tbody>${models.map((m) => `
          <tr${m.variantOf ? ' class="is-variant"' : ''}>
            <td class="key">${modelNameHtml(m.id)} ${statusChipHtml(m)}</td>
            ${cols.map((c) => `<td class="num">${cell(c.by[m.id])}</td>`).join('')}
          </tr>`).join('')}</tbody>
      </table></div></div>`;
  };

  return `
    ${renderGroup('Market & calendar signals', groupA)}
    ${renderGroup('Election, horizon & training design', groupB)}
    <p class="dimmer table-note">Hover any column header for the full input description. All ${formatInt(inputs.length)} tracked capability flags are shown across every visible model.</p>`;
}

// Release tests: consistent exact buckets across all recorded holdout windows (fixes Oct 1 upTo2d/upTo5d mismatch).
function releaseHtml(visibleModels, d) {
  const rows = [];
  for (const m of visibleModels) {
    if (m.nov8Metrics) {
      rows.push({ m, win: 'nov8', metrics: m.nov8Metrics, items: d.lab?.items || 1853, note: null });
    } else if (m.sep8Metrics) {
      rows.push({
        m,
        win: 'sep8',
        metrics: m.sep8Metrics,
        items: m.id === 'janus-3.0' ? 1476 : (d.sep8?.items || 1820),
        note: m.sep8Metrics.note || (m.sep8Metrics.blendedAll ? `blended w/ Faunus 3: ${pct2(m.sep8Metrics.blendedAll)}` : null),
      });
    } else if (m.oct1Metrics) {
      rows.push({ m, win: 'oct1', metrics: m.oct1Metrics, items: d.comparison?.release?.items || 45, note: null });
    } else if (m.id === 'fortuna-4.0') {
      rows.push({ m, win: 'nov8', metrics: {}, items: d.lab?.items || 1853, note: 'binary touch-odds classifier (ROC-AUC / hit-rate, not point MAE)' });
    }
  }
  if (!rows.length) return '<p class="dimmer" style="margin:0">No release tests match the active filter.</p>';

  rows.sort((a, b) => (WINDOW_META[a.win].rank - WINDOW_META[b.win].rank) || ((b.metrics.all ?? -9) - (a.metrics.all ?? -9)));

  const cols = [['h12', '<= 12h'], ['h48', '12h–2d'], ['h5d', '2–5d'], ['gt5', '> 5d'], ['all', 'All'], ['liquid', 'Liquid']];
  const bestByWin = {};
  for (const w of ['nov8', 'sep8', 'oct1']) {
    const grp = rows.filter((r) => r.win === w);
    bestByWin[w] = Object.fromEntries(cols.map(([k]) => [k, bestText(grp.map((r) => r.metrics[k]), pct2, { positive: true })]));
  }

  let lastWin = null;
  return `
    <p class="dim card-lede">Unseen 28–29 day holdout tests across every model generation, using identical horizon bucket definitions. Blue marks the best score within each shared test window.</p>
    <div class="table-wrap"><div class="table-scroll"><table class="ledger bench score-table">
      <thead><tr><th>Model</th><th>Type</th>${cols.map(([, l]) => `<th class="num">${l}</th>`).join('')}<th class="num">Window</th><th class="num">Items</th></tr></thead>
      <tbody>${rows.map((r) => {
        const divider = lastWin && lastWin !== r.win ? ' win-break' : '';
        lastWin = r.win;
        const cls = [r.m.variantOf ? 'is-variant' : '', divider].filter(Boolean).join(' ');
        return `<tr${cls ? ` class="${cls}"` : ''}>
          <td class="key">${modelNameHtml(r.m.id)} ${statusChipHtml(r.m)}${r.note ? `<span class="dimmer row-note">${esc(r.note)}</span>` : ''}</td>
          <td data-label="Type">${typeBadge(r.m.type)}</td>
          ${cols.map(([k, label]) => {
            const v = r.metrics[k];
            const isBest = Number.isFinite(v) && pct2(v) === bestByWin[r.win][k];
            return `<td class="num ${skillClass(v, 2)}${isBest ? ' best' : ''}" data-label="${label}">${pct2(v)}</td>`;
          }).join('')}
          <td class="num dimmer" data-label="Window"><span class="win-tag">${esc(WINDOW_META[r.win].short)}</span></td>
          <td class="num dimmer" data-label="Items">${formatInt(r.items)}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div></div>`;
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
  // Janus 3 step-model features
  sp: 'current spread', rn: 'recent price return', c_sp84: '3.5-day spread level', lvl: 'log price level',
  c_sp12: '12h coarse spread', c_r1: 'previous 2h return', f_sp12: '12h fine spread',
};
const inputName = (n) => INPUT_NAMES[n] ?? (/^gap(\d+)$/.test(n) ? `vs ${n.slice(3)}h average` : /^mom(\d+)$/.test(n) ? `${n.slice(3)}h move` : n);

const GEN4_IMPORTANCE_NOTES = [
  { id: 'minerva-4.0a', type: 'neural', note: 'Piecewise-linear quantile embeddings (PLE) learn continuous per-feature bin curves over all 97 inputs simultaneously – no discrete tree split shares.' },
  { id: 'faunus-4.0a', type: 'trees', note: 'Four dedicated 511-leaf ensembles specialise split importance by regime: microstructure spread/flow at <=12h vs 15d gaps, bounce-back and calendar at >2d.' },
  { id: 'diana-4.1', type: 'vector', note: 'Weights Manhattan L1 distance across the top-32 gain-ranked inputs from Faunus 3.1 (led by price level, spread, horizon, activity, 15d gap, and flow imbalance).' },
  { id: 'fortuna-4.0', type: 'odds', note: 'Scores binary touch odds from the same 97 origin features (volatility, spread width, bounce-back history, and upcoming events dominate short-horizon touches).' },
];

function leansOn(models) {
  const withTop = models.filter((m) => m.training?.topInputs?.length);
  const gen4Notes = GEN4_IMPORTANCE_NOTES.filter((n) => models.some((m) => m.id === n.id));
  if (!withTop.length && !gen4Notes.length) {
    return '<p class="dimmer" style="margin:0">No split-importance records match the active filter.</p>';
  }
  const treeGrid = withTop.length ? `
    <div class="grid leans-grid">${withTop.map((m) => {
      const top = m.training.topInputs;
      const max = top[0].share;
      return `<div class="leans-card">
        <div class="leans-head">${modelNameHtml(m.id)} ${typeBadge(m.type)}</div>
        <div class="factor-bars">${top.map((x) => `
          <span class="factor-label" data-code="${esc(x.name)}" tabindex="0">${esc(inputName(x.name))}</span>
          <span class="bar"><span style="width:${((100 * x.share) / max).toFixed(0)}%"></span></span>
          <span class="num dim">${formatPct(x.share, 1)}</span>`).join('')}
        </div>
      </div>`;
    }).join('')}</div>
    <p class="dimmer table-note">Share of tree splits testing each input (recorded from live and archived tree/simulator packages). Hover any label for the raw factor code.</p>` : '';

  const gen4Block = gen4Notes.length ? `
    <div class="leans-gen4${withTop.length ? ' has-top' : ''}">
      <p class="label" style="margin:0 0 0.5rem">Gen 4 input weighting</p>
      <div class="grid grid-2">${gen4Notes.map((g) => `
        <div class="leans-note-card">
          <div class="leans-head">${modelNameHtml(g.id)} ${typeBadge(g.type)}</div>
          <p class="dim" style="margin:0.35rem 0 0;font-size:0.8rem">${esc(g.note)}</p>
        </div>`).join('')}
      </div>
    </div>` : '';

  return `${treeGrid}${gen4Block}`;
}

function specsCardHtml(d) {
  const { all } = buildUnifiedCatalog(d);
  const visible = filterModels(all, { includeDropped: false });
  if (!visible.some((m) => m.id === view.numbersId)) view.numbersId = visible[0]?.id ?? null;
  const active = visible.find((m) => m.id === view.numbersId) ?? visible[0];

  const tabs = [
    ['numbers', 'By the numbers'],
    ['training', 'Training'],
    ['inputs', 'What each reads'],
    ['release', 'Release tests'],
    ['leans', 'Leans on most'],
  ];

  let pane = '';
  if (view.specTab === 'numbers') {
    const byFam = new Map();
    for (const m of visible) {
      const fam = parseId(m.id).famLabel;
      if (!byFam.has(fam)) byFam.set(fam, { type: m.type, list: [] });
      byFam.get(fam).list.push(m);
    }
    pane = visible.length && active ? `
      <div class="model-picker" role="group" aria-label="Pick model numbers">
        ${[...byFam].map(([fam, grp]) => `
          <div class="picker-group">
            <span class="picker-fam"><span class="t-dot" style="--dot:${TYPE_META[grp.type]?.dot || 'var(--text-3)'}"></span>${esc(fam)}</span>
            <div class="tabs">${grp.list.map((m) => {
              const p = parseId(m.id);
              const ver = p.ver ? `${p.ver}${p.variant}` : modelName(m.id);
              return `<button class="tab" type="button" data-num="${esc(m.id)}" aria-pressed="${m.id === active.id}">${esc(ver)}</button>`;
            }).join('')}</div>
          </div>`).join('')}
      </div>
      <p class="dimmer mono" style="font-size:0.74rem;margin:0 0 0.85rem">${modelNameHtml(active.id)} · ${typeBadge(active.type)} ${statusChipHtml(active)}${active.arch ? ` · ${esc(active.arch)}` : ''}</p>
      ${numbersTilesHtml(active)}` : '<p class="dimmer" style="margin:0">No models match the active filter.</p>';
  } else if (view.specTab === 'training') {
    pane = visible.length ? trainingTable(visible) : '<p class="dimmer" style="margin:0">No models match the active filter.</p>';
  } else if (view.specTab === 'inputs') {
    pane = visible.length ? inputsTable(d.inputs, visible) : '<p class="dimmer" style="margin:0">No models match the active filter.</p>';
  } else if (view.specTab === 'release') {
    pane = releaseHtml(visible, d);
  } else {
    pane = leansOn(visible);
  }

  return `
    <div class="toolbar">
      <div class="tabs" role="tablist" aria-label="Technical details">
        ${tabs.map(([k, label]) => `<button class="tab" type="button" role="tab" data-spec="${k}" aria-pressed="${view.specTab === k}">${label}</button>`).join('')}
      </div>
      <span class="dimmer mono" style="font-size:0.7rem">${visible.length} model${visible.length === 1 ? '' : 's'} shown</span>
    </div>
    ${pane}`;
}

// --- Page render & interaction -------------------------------------------------------------------

function render(d) {
  body.innerHTML = `
    ${filterBarHtml()}

    ${benchmarksSectionHtml(d)}

    ${familiesDirectoryHtml(d)}

    <details class="card" style="margin-top:1.5rem">
      <summary style="cursor:pointer;display:flex;align-items:baseline;justify-content:space-between;gap:1rem;flex-wrap:wrap">
        <span style="font-size:0.95rem;font-weight:560;color:var(--text)">Technical specifications &amp; training details</span>
        <span class="dimmer mono" style="font-size:0.72rem">By the numbers · Training · Inputs · Release tests · Feature importance</span>
      </summary>
      <div id="specs-card" style="margin-top:1rem;padding-top:1rem;border-top:1px solid var(--line)">${specsCardHtml(d)}</div>
    </details>

    ${d.scoreboard?.computedAt ? `<p class="dimmer table-note">Live scoreboard updated ${esc(formatLocalTime(d.scoreboard.computedAt))}.</p>` : ''}`;
  drawBenchChart(d);
}

function renderBench() {
  const el = document.getElementById('bench-card');
  if (!el) return;
  el.innerHTML = view.benchWindow === '1m' ? oneMonthHtml(payload) : live14dHtml(payload);
  drawBenchChart(payload);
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

  const bwinBtn = e.target.closest('[data-bwin]');
  if (bwinBtn) {
    view.benchWindow = bwinBtn.dataset.bwin;
    body.querySelectorAll('[data-bwin]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bwin === view.benchWindow)));
    renderBench();
    return;
  }

  const m1Btn = e.target.closest('[data-1m]');
  if (m1Btn) { view.oneMonthScope = m1Btn.dataset['1m']; renderBench(); return; }

  const chartBtn = e.target.closest('[data-chartmode]');
  if (chartBtn) {
    view.chartMode = chartBtn.dataset.chartmode;
    body.querySelectorAll('[data-chartmode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.chartmode === view.chartMode)));
    drawBenchChart(payload);
    return;
  }

  const tierBtn = e.target.closest('[data-tier]');
  if (tierBtn) { view.tier = tierBtn.dataset.tier; renderBench(); return; }

  const specBtn = e.target.closest('[data-spec]');
  if (specBtn) { view.specTab = specBtn.dataset.spec; renderSpecs(); return; }

  const numBtn = e.target.closest('[data-num]');
  if (numBtn) { view.numbersId = numBtn.dataset.num; renderSpecs(); }
});

body.addEventListener('change', (e) => {
  if (e.target.id === 'toggle-submodels') { view.showSubmodels = e.target.checked; render(payload); return; }
  if (e.target.id === 'toggle-dropped') { view.showDropped = e.target.checked; renderBench(); return; }
  if (e.target.id === 'toggle-overlay14d') { view.overlay14d = e.target.checked; renderBench(); return; }
  if (e.target.id === 'fair-days') { view.fair = e.target.checked; renderBench(); return; }
  if (e.target.id === 'h2h-a') { view.a = e.target.value; if (view.b === view.a) view.b = null; renderBench(); return; }
  if (e.target.id === 'h2h-b') { view.b = e.target.value; if (view.a === view.b) view.a = null; renderBench(); }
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
  render(payload);
}

window.LucrumTheme.onChange(() => {
  if (payload) drawBenchChart(payload);
});
load();
