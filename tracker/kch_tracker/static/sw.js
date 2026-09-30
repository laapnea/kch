/*
 * sw.js — КЧ Трекер service worker (PWA / offline shell).
 *
 * - Versioned cache of the app shell (best-effort precache: a missing file never breaks install).
 * - Same-origin GETs inside the scope (navigations, js, css, icons, vendor): NETWORK-FIRST,
 *   the fresh response is stored; when the network fails → cached copy; navigations fall back
 *   to the cached index.html (the app then shows its offline state and keeps the outbox).
 * - NEVER intercepts api/* (commands, SSE stream, bootstrap, export …) — they always hit the network.
 * - Old kch-shell-* caches are deleted on activate; skipWaiting + clients.claim → updates apply at once.
 * - All paths are relative to the registration scope, so the app works under a reverse-proxy sub-path.
 * Register from the page with: navigator.serviceWorker.register('sw.js')  (relative URL).
 * Bump VERSION when the shell file list changes (network-first keeps online users fresh anyway).
 */
/* eslint-env serviceworker */
'use strict';

const VERSION = '1.0.0-1';
const PREFIX = 'kch-shell-';
const CACHE = PREFIX + VERSION;

const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/eras.css',
  'css/base.css',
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
  'js/components/icons.js',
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

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const scope = scopeUrl();
    await Promise.all(SHELL.map(async (path) => {
      try {
        const req = new Request(new URL(path, scope).href, { cache: 'reload', credentials: 'same-origin' });
        const res = await fetch(req);
        if (res && res.ok) await cache.put(req, res);
      } catch (_) {
        /* best effort — runtime caching fills the gaps */
      }
    }));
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

async function networkFirst(req, event) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok && (res.type === 'basic' || res.type === 'default')) {
      const copy = res.clone();
      const put = cache.put(req, copy).catch(() => {});
      if (event && typeof event.waitUntil === 'function') event.waitUntil(put);
    }
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const scope = scopeUrl();
      const shell = (await cache.match(new URL('index.html', scope).href)) || (await cache.match(scope.href));
      if (shell) return shell;
      return new Response(
        '<!doctype html><meta charset="utf-8"><title>КЧ Трекер</title><p style="font:16px system-ui;padding:24px">Нет связи с сервером. Проверьте VPN и обновите страницу.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    return Response.error();
  }
}
