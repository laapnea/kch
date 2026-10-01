/*
 * sw.js — КЧ Трекер service worker (PWA / offline shell).
 *
 * - Versioned cache of the app shell. Install precaches the SHELL list AND everything reachable
 *   from it: index.html's <script src>/<link href> and, recursively, every relative ES-module
 *   import (`import … from './x.js'`, `import './x.js'`, `import('./x.js')`) — so all views and
 *   components are cached on the very first visit and after every update, without keeping a
 *   file list in sync by hand. Best effort: a file that fails to download is taken from the
 *   previous cache version if it has it, and never breaks the install.
 * - Same-origin GETs inside the scope (navigations, js, css, icons, vendor): NETWORK-FIRST, the
 *   fresh response is stored. The cached copy is used when the network fails, when the server
 *   answers 5xx (e.g. nginx 502 while the tracker restarts), or when the network is slower than
 *   NETWORK_TIMEOUT_MS (half-open VPN) — the late response still refreshes the cache. After such a
 *   failure the next requests (for 30 s) wait only DEGRADED_TIMEOUT_MS before using the cache, so a
 *   deep module graph does not add 4 s per import level.
 *   Navigations fall back to the cached index.html (the app then shows its offline state and
 *   keeps the outbox).
 * - NEVER intercepts api/* (commands, SSE stream, bootstrap, export …) — they always hit the network.
 * - Old kch-shell-* caches are deleted on activate; skipWaiting + clients.claim → updates apply at once.
 * - All paths are relative to the registration scope, so the app works under a reverse-proxy sub-path.
 * Register from the page with: navigator.serviceWorker.register('sw.js')  (relative URL).
 * Bump VERSION on every release (network-first keeps online users fresh anyway).
 */
/* eslint-env serviceworker */
'use strict';

const VERSION = '1.1.0-notion-5';
const PREFIX = 'kch-shell-';
const CACHE = PREFIX + VERSION;
const NETWORK_TIMEOUT_MS = 4000;
// After a timeout / network error / 5xx the network is presumed bad for a while: requests that
// have a cached copy then wait only DEGRADED_TIMEOUT_MS (instead of 4 s per module-import level).
const DEGRADED_TIMEOUT_MS = 400;
const DEGRADED_FOR_MS = 30000;
let degradedUntil = 0;
const MAX_PRECACHE = 300; // safety cap for the import crawl

// Entry points (+ the SPEC §9 module layout, so a view/component is cached even if it is only
// loaded lazily through a computed import path). Missing files are skipped.
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/themes.css',
  'css/app.css',
  'css/shell.css',
  // view stylesheets are loaded lazily with ensureCss('css/views/<name>.css') — the import crawl
  // cannot see them (tests/js/sw.test.mjs checks that every file of css/views/ is listed here)
  'css/views/table.css',
  'css/views/kanban.css',
  'css/views/gantt.css',
  'css/views/stats.css',
  'css/views/person.css',
  'css/views/feed.css',
  'css/views/settings.css',
  'js/theme-boot.js',
  'js/main.js',
  'js/lib/h.js',
  'js/core/model.js',
  'js/core/stats.js',
  'js/core/gantt-layout.js',
  'js/core/eras.js',
  'js/core/reducer.js',
  'js/core/store.js',
  'js/core/api.js',
  'js/core/sync.js',
  'js/core/router.js',
  'js/core/actions.js',
  'js/core/notion.js',
  'js/core/snapshot.js',
  'js/core/dict-renames.js',
  'js/components/app.js',
  'js/components/icons.js',
  'js/components/ui-icons.js',
  'js/components/format.js',
  'js/components/offline-banner.js',
  'js/views/index.js',
  'js/views/people.js',
  'js/views/backlog.js',
  'js/views/person.js',
  'js/views/gantt.js',
  'js/views/kanban.js',
  'js/views/stats.js',
  'js/views/feed.js',
  'js/views/settings.js',
  'js/views/login.js',
  'js/views/charts.js',
  'js/views/table-helpers.js',
  'js/views/kanban-helpers.js',
  'js/views/gantt-helpers.js',
  'js/views/feed-helpers.js',
  'js/views/feed-groups.js',
  'js/lib/css.js',
  'vendor/preact.module.js',
  'vendor/hooks.module.js',
  'vendor/htm.module.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
];

function scopeUrl() {
  return new URL((self.registration && self.registration.scope) || './', self.location.href);
}

/** Path of `url` relative to the scope, or null when outside of it / cross-origin. */
function relPath(url) {
  const scope = scopeUrl();
  if (url.origin !== scope.origin) return null;
  if (!url.pathname.startsWith(scope.pathname)) return null;
  return url.pathname.slice(scope.pathname.length);
}

function isApi(rel) {
  return rel === 'api' || rel.startsWith('api/');
}

// ─── import-graph discovery (install time) ─────────────────────────────────

const JS_SPEC_RES = [
  /\bimport\s*(?:[\w*${}\s,]+?\s*from\s*)?['"]([^'"\n]+)['"]/g, // import x from '…' / import '…'
  /\bexport\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"\n]+)['"]/g, // export … from '…'
  /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g, // import('…')
];
const HTML_REF_RE = /<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;

/** Relative specifiers a JS module / HTML page references. */
function referencedPaths(text, kind) {
  const out = [];
  const res = kind === 'html' ? [HTML_REF_RE] : JS_SPEC_RES;
  for (const re of res) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) out.push(m[1]);
  }
  return out;
}

function kindOf(rel) {
  if (rel === '' || rel.endsWith('/') || rel.endsWith('.html')) return 'html';
  if (rel.endsWith('.js') || rel.endsWith('.mjs')) return 'js';
  return null;
}

async function precache(cache) {
  const scope = scopeUrl();
  const seen = new Set();
  const queue = [];
  const enqueue = (href) => {
    let url;
    try { url = new URL(href, scope); } catch (_) { return; }
    url.hash = '';
    const rel = relPath(url);
    if (rel === null || isApi(rel) || seen.has(url.href) || seen.size >= MAX_PRECACHE) return;
    seen.add(url.href);
    queue.push(url);
  };
  for (const p of SHELL) enqueue(new URL(p, scope).href);

  const fetchOne = async (url) => {
    const req = new Request(url.href, { cache: 'reload', credentials: 'same-origin' });
    let res = null;
    try {
      res = await fetch(req);
    } catch (_) {
      res = null;
    }
    if (res && res.ok) {
      const kind = kindOf(relPath(url) || '');
      if (kind) {
        let text = '';
        try { text = await res.clone().text(); } catch (_) { text = ''; }
        for (const spec of referencedPaths(text, kind)) {
          // bare specifiers ('preact') and absolute URLs to other origins are not ours
          if (/^[a-z][a-z0-9+.-]*:/i.test(spec) && !spec.startsWith(scope.origin)) continue;
          if (kind === 'js' && !/^\.{0,2}\//.test(spec)) continue;
          enqueue(new URL(spec, url).href);
        }
      }
      await cache.put(req, res);
      return;
    }
    // network failed / 404 / 5xx: keep the copy of the previous version, if any
    try {
      const old = await caches.match(req, { ignoreSearch: false });
      if (old) await cache.put(req, old);
    } catch (_) { /* ignore */ }
  };

  // breadth-first, a few requests in parallel
  while (queue.length) {
    const batch = queue.splice(0, 6);
    await Promise.all(batch.map((u) => fetchOne(u).catch(() => {})));
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try { await precache(cache); } catch (_) { /* best effort — runtime caching fills the gaps */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (_) { return; }
  const rel = relPath(url);
  if (rel === null) return; // cross-origin or outside the scope
  if (isApi(rel)) return; // never intercept the API (incl. the SSE stream)
  const accept = (req.headers && req.headers.get && req.headers.get('accept')) || '';
  if (accept.includes('text/event-stream')) return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  event.respondWith(networkFirst(req, event));
});

/** Cached copy for req (navigations: the exact page, else the cached shell). */
async function cachedFor(cache, req) {
  const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
  if (hit) return hit;
  if (req.mode === 'navigate') {
    const scope = scopeUrl();
    return (await cache.match(new URL('index.html', scope).href)) || (await cache.match(scope.href)) || null;
  }
  return null;
}

function offlinePage() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><title>КЧ Трекер</title><p style="font:16px system-ui;padding:24px">Нет связи с сервером. Проверьте VPN и обновите страницу.</p>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

async function networkFirst(req, event) {
  const cache = await caches.open(CACHE);
  const keepAlive = (p) => { if (event && typeof event.waitUntil === 'function') event.waitUntil(p); };

  // the network attempt; stores good responses in the cache
  const network = (async () => {
    const res = await fetch(req);
    if (res && res.ok && (res.type === 'basic' || res.type === 'default')) {
      const copy = res.clone();
      keepAlive(cache.put(req, copy).catch(() => {}));
    }
    return res;
  })();
  network.catch(() => {}); // a late failure after the timeout must not be unhandled

  let timer = null;
  const TIMEOUT = {};
  const wait = Date.now() < degradedUntil ? DEGRADED_TIMEOUT_MS : NETWORK_TIMEOUT_MS;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMEOUT), wait); });
  let res;
  try {
    res = await Promise.race([network, timeout]);
  } catch (_) {
    res = null; // network error
  } finally {
    clearTimeout(timer);
  }
  if (res === TIMEOUT || !res || res.status >= 500) degradedUntil = Date.now() + DEGRADED_FOR_MS;
  else degradedUntil = 0; // the network answered in time

  if (res === TIMEOUT) {
    const cached = await cachedFor(cache, req);
    if (cached) {
      keepAlive(network.catch(() => {})); // let the slow response still refresh the cache
      return cached;
    }
    try { res = await network; } catch (_) { res = null; } // nothing cached: keep waiting
  }
  if (res && res.status < 500) return res; // ok, 3xx, 4xx: the server's answer
  // network error or 5xx (proxy up, backend down): prefer what we have
  const cached = await cachedFor(cache, req);
  if (cached) return cached;
  if (res) return res;
  if (req.mode === 'navigate') return offlinePage();
  return Response.error();
}
