// Updates a live part of a page in place instead of replacing it. Rewriting innerHTML several
// times a second throws away every element under the pointer – its hover state and transition
// restart (the flicker) and a click whose press and release land on different copies is lost.
// morph() walks the new markup against what is on the page and changes only text and attributes
// that differ, keeping every element that is still there. Children with a `data-key` are matched
// by it, so a row stays the same element when rows above it are added or removed.

/** Make `el`'s content match `html`, touching only what changed. */
export function morph(el, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  patchChildren(el, tpl.content);
}

const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-key') : null);
const sameKind = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);

function patchChildren(parent, next) {
  const keyed = new Map();
  for (const n of parent.childNodes) { const k = keyOf(n); if (k !== null) keyed.set(k, n); }
  let i = 0;
  for (const want of [...next.childNodes]) {
    let cur = parent.childNodes[i] ?? null;
    const k = keyOf(want);
    if (k !== null && keyed.has(k)) {
      const found = keyed.get(k);
      keyed.delete(k);
      if (found !== cur) parent.insertBefore(found, cur);
      cur = found;
    }
    if (!cur || !sameKind(cur, want)) {
      parent.insertBefore(want, cur);
    } else if (cur.nodeType === 1) {
      patchAttributes(cur, want);
      patchChildren(cur, want);
    } else if (cur.nodeValue !== want.nodeValue) {
      cur.nodeValue = want.nodeValue;
    }
    i++;
  }
  while (parent.childNodes.length > i) parent.lastChild.remove();
}

function patchAttributes(cur, want) {
  for (const { name } of [...cur.attributes]) if (!want.hasAttribute(name)) cur.removeAttribute(name);
  for (const { name, value } of want.attributes) if (cur.getAttribute(name) !== value) cur.setAttribute(name, value);
}
