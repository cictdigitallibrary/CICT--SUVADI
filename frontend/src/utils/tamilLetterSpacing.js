/**
 * tamilLetterSpacing.js — Tamil text is never letter-spaced.
 *
 * Many labels use wide tracking (Tailwind tracking-widest, tracking-[0.3em] …), which suits
 * capital Latin letters. On Tamil it pulls a word's letters apart ("மு க ப் பு"), and the
 * same element shows Tamil or English depending on the language chosen, so CSS alone cannot
 * tell them apart. This module watches the page: wherever an element's own text is Tamil and
 * it is letter-spaced, the spacing is set back to normal; when the text changes to English,
 * the element's original spacing returns. English labels are not affected.
 */

const TAMIL = /[஀-௿]/;
const MARK = 'data-ta-spacing';

const ownTextIsTamil = (el) => {
  for (const n of el.childNodes) if (n.nodeType === 3 && TAMIL.test(n.data)) return true;
  return false;
};

function check(el) {
  if (!(el instanceof HTMLElement) || el.closest('script, style')) return;
  const tamil = ownTextIsTamil(el);
  if (el.hasAttribute(MARK)) {
    if (!tamil) { el.style.removeProperty('letter-spacing'); el.removeAttribute(MARK); }
    return;
  }
  if (!tamil) return;
  const ls = parseFloat(getComputedStyle(el).letterSpacing);
  if (ls > 0.5) {
    el.style.setProperty('letter-spacing', 'normal', 'important');
    el.setAttribute(MARK, '');
  }
}

function scan(root) {
  if (root.nodeType === 3) { check(root.parentElement); return; }
  if (!(root instanceof Element)) return;
  check(root);
  for (const el of root.querySelectorAll('*')) check(el);
}

export function installTamilLetterSpacing() {
  if (typeof window === 'undefined' || !window.MutationObserver) return;
  const pending = new Set();
  let queued = false;
  const flush = () => {
    queued = false;
    const roots = [...pending]; pending.clear();
    for (const r of roots) if (r.isConnected) scan(r);
  };
  const add = (node) => {
    pending.add(node);
    if (!queued) { queued = true; requestAnimationFrame(flush); }
  };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') add(r.target);
      else for (const n of r.addedNodes) add(n);
      if (r.type === 'childList' && r.target instanceof Element) add(r.target);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  add(document.body);
}
