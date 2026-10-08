// Compute on this PC – docs/CONTRACTS.md, "Compute on this PC". Lucas's testing switch: requests
// of the kinds in PC_KINDS (Janus only, for now) go to the same worker running on his own PC
// (`npm run pc` in worker/) instead of Cloudflare, with no CPU limit. Everything else stays on the
// cloud worker.
//
// Nobody else ever sees it: the site never touches localhost unless this browser was opted in once
// with `?compute=pc` (`?compute=off` forgets it) – a public page probing localhost for every visitor
// would make Chrome ask each of them for local-network access.

export const PC_ORIGIN = window.LUCRUM_PC_ORIGIN || 'http://127.0.0.1:8787';

/** What may run on the PC. Janus's endpoints use `compute: 'janus'` in callWorker() once they exist. */
export const PC_KINDS = new Set(['janus']);

const KEY = 'lucrum.compute'; // absent: not opted in; 'cloud' or 'pc': opted in, the chosen side
const PROBE_MS = 30_000;

function read() {
  try { return localStorage.getItem(KEY); } catch (err) { return null; }
}
function write(value) {
  try { value ? localStorage.setItem(KEY, value) : localStorage.removeItem(KEY); } catch (err) { /* no persistence */ }
}

{
  const q = new URLSearchParams(window.location.search).get('compute');
  if (q === 'pc') write(read() || 'cloud');
  if (q === 'off') write(null);
}

let alive = false; // a Lucrum worker in PC mode answered the last probe
let button = null;

/** The kind of work a request for `model` is: Janus's models may run on the PC. */
export const computeFor = (model) => (/^janus-/.test(model ?? '') ? 'janus' : undefined);

/** The PC worker's origin when a request of `kind` should go there right now, else null. */
export function pcOriginFor(kind) {
  return PC_KINDS.has(kind) && alive && read() === 'pc' ? PC_ORIGIN : null;
}

/** The PC worker stopped answering mid-request: back to the cloud until it answers a probe again. */
export function pcFailed() {
  alive = false;
  if (read() === 'pc') write('cloud');
  render();
}

async function probe() {
  try {
    const res = await fetch(`${PC_ORIGIN}/version`, { signal: AbortSignal.timeout(2000) });
    alive = (await res.json())?.pc === true;
  } catch (err) {
    alive = false;
  }
  render();
}

function render() {
  if (!button) return;
  const pc = alive && read() === 'pc';
  button.textContent = pc ? 'Janus: This PC' : 'Janus: Cloud';
  button.classList.toggle('on', pc);
  button.disabled = !alive;
  button.title = alive
    ? (pc ? 'Janus runs on the worker on this PC. Click for Cloud.' : 'Janus runs on Cloudflare. Click to run it on this PC.')
    : `No Lucrum worker on this PC – start one with \`npm run pc\` in worker/ (looking at ${PC_ORIGIN}).`;
}

/** Puts the switch in the header, top right, for an opted-in browser only. */
export function mountComputeToggle() {
  if (!read()) return;
  const theme = document.getElementById('theme-toggle');
  if (!theme) return;
  button = document.createElement('button');
  button.type = 'button';
  button.className = 'compute-toggle';
  button.addEventListener('click', () => {
    write(read() === 'pc' ? 'cloud' : 'pc');
    render();
  });
  theme.before(button);
  render();
  probe();
  setInterval(probe, PROBE_MS);
}
