/**
 * css.js — load a stylesheet once (views/components call it at import time; strict CSP allows
 * same-origin stylesheets). Relative hrefs resolve against the document (the app root).
 *
 *   import { ensureCss } from '../lib/css.js';
 *   ensureCss('css/views/kanban.css');            // → Promise<HTMLLinkElement|null> (resolves on load/error)
 *
 * Deduplicated by the resolved URL (also against <link>s already present in index.html, and against
 * <style data-href="…"> blocks a page inlined — the single-file static demo, tracker/demo/).
 * Outside the browser (node tests) it is a no-op resolving to null.
 */
const loading = new Map(); // absolute href → Promise

export function ensureCss(href) {
  if (typeof document === 'undefined' || !href) return Promise.resolve(null);
  let abs;
  try { abs = new URL(href, document.baseURI).href; } catch (e) { return Promise.resolve(null); }
  if (loading.has(abs)) return loading.get(abs);
  const existing = [...document.querySelectorAll('link[rel="stylesheet"], style[data-href]')]
    .find((l) => (l.tagName === 'STYLE' ? new URL(l.getAttribute('data-href'), document.baseURI).href : l.href) === abs);
  if (existing) {
    const p = Promise.resolve(existing);
    loading.set(abs, p);
    return p;
  }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  const p = new Promise((resolve) => {
    link.addEventListener('load', () => resolve(link), { once: true });
    link.addEventListener('error', () => resolve(link), { once: true });
  });
  loading.set(abs, p);
  document.head.appendChild(link);
  return p;
}
