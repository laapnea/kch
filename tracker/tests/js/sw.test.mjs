// node --test tests/js/  — service worker behaviour in a vm sandbox (no browser needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const SRC = readFileSync(fileURLToPath(new URL('../../kch_tracker/static/sw.js', import.meta.url)), 'utf8');
const SCOPE = 'https://tracker.corp.local/kch/';

function makeCaches() {
  const stores = new Map();
  const keyOf = (r) => (typeof r === 'string' ? r : r.url).split('#')[0];
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      put: async (req, res) => { m.set(keyOf(req), res); },
      match: async (req, opts = {}) => {
        let k = keyOf(req);
        if (opts.ignoreSearch) k = k.split('?')[0];
        return m.get(k);
      },
    };
  };
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (k) => stores.delete(k),
    },
  };
}

function load({ fetchImpl } = {}) {
  const handlers = {};
  const caches = makeCaches();
  const calls = { skipWaiting: 0, claim: 0, fetched: [] };
  const self = {
    location: { href: SCOPE + 'sw.js' },
    registration: { scope: SCOPE },
    addEventListener: (t, fn) => { handlers[t] = fn; },
    skipWaiting: async () => { calls.skipWaiting++; },
    clients: { claim: async () => { calls.claim++; } },
  };
  const fetch = async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    calls.fetched.push(url);
    return fetchImpl ? fetchImpl(url, req) : new Response('ok:' + url, { status: 200 });
  };
  const ctx = vm.createContext({ self, caches: caches.api, fetch, Request, Response, URL, Promise, console });
  vm.runInContext(SRC, ctx, { filename: 'sw.js' });
  return { handlers, caches, calls };
}

function fetchEvent(url, { method = 'GET', mode = 'no-cors', accept = '*/*' } = {}) {
  const ev = {
    request: { url, method, mode, cache: 'default', headers: new Headers({ accept }) },
    responded: null,
    waits: [],
    respondWith(p) { this.responded = Promise.resolve(p); },
    waitUntil(p) { this.waits.push(p); },
  };
  return ev;
}

async function lifecycle(h, type) {
  let p;
  h[type]({ waitUntil: (x) => { p = x; } });
  await p;
}

test('never intercepts api/*, non-GET, cross-origin, out-of-scope or SSE requests', () => {
  const { handlers } = load();
  for (const url of [
    SCOPE + 'api/bootstrap', SCOPE + 'api/stream?since=10', SCOPE + 'api/commands', SCOPE + 'api',
    SCOPE + 'api/export.xlsx?archived=1', 'https://cdn.example.com/x.js', 'https://tracker.corp.local/other/app.js',
  ]) {
    const ev = fetchEvent(url);
    handlers.fetch(ev);
    assert.equal(ev.responded, null, url);
  }
  const post = fetchEvent(SCOPE + 'css/base.css', { method: 'POST' });
  handlers.fetch(post);
  assert.equal(post.responded, null);
  const sse = fetchEvent(SCOPE + 'stream', { accept: 'text/event-stream' });
  handlers.fetch(sse);
  assert.equal(sse.responded, null);
  const apiary = fetchEvent(SCOPE + 'apiary.js'); // not the api/ prefix
  handlers.fetch(apiary);
  assert.notEqual(apiary.responded, null);
});

test('network-first: fresh response returned and cached; offline → cached copy', async () => {
  let online = true;
  const { handlers, caches } = load({
    fetchImpl: (url) => {
      if (!online) throw new TypeError('Failed to fetch');
      return new Response('v1:' + url, { status: 200 });
    },
  });
  const ev = fetchEvent(SCOPE + 'js/main.js');
  handlers.fetch(ev);
  const res = await ev.responded;
  assert.equal(await res.text(), 'v1:' + SCOPE + 'js/main.js');
  await Promise.all(ev.waits);
  online = false;
  const ev2 = fetchEvent(SCOPE + 'js/main.js');
  handlers.fetch(ev2);
  assert.equal(await (await ev2.responded).text(), 'v1:' + SCOPE + 'js/main.js');
  // uncached asset offline → network error response
  const ev3 = fetchEvent(SCOPE + 'js/never-seen.js');
  handlers.fetch(ev3);
  assert.equal((await ev3.responded).type, 'error');
  assert.equal(caches.stores.size, 1);
});

test('non-OK responses are passed through but not cached', async () => {
  let status = 500;
  const { handlers } = load({ fetchImpl: (url) => new Response('x', { status }) });
  const ev = fetchEvent(SCOPE + 'css/base.css');
  handlers.fetch(ev);
  assert.equal((await ev.responded).status, 500);
  assert.equal(ev.waits.length, 0);
  status = 200;
});

test('install precaches the shell best-effort, skipWaiting; offline navigation → cached index.html', async () => {
  let online = true;
  const { handlers, caches, calls } = load({
    fetchImpl: (url) => {
      if (!online) throw new TypeError('offline');
      if (url.endsWith('js/core/actions.js')) throw new TypeError('flaky');
      if (url.endsWith('icons/maskable-512.png')) return new Response('nf', { status: 404 });
      return new Response('shell:' + url, { status: 200 });
    },
  });
  await lifecycle(handlers, 'install');
  assert.equal(calls.skipWaiting, 1);
  const [name] = [...caches.stores.keys()];
  assert.match(name, /^kch-shell-/);
  const store = caches.stores.get(name);
  assert.ok(store.has(SCOPE + 'index.html'));
  assert.ok(store.has(SCOPE + 'css/base.css'));
  assert.ok(store.has(SCOPE + 'vendor/preact.module.js'));
  assert.ok(!store.has(SCOPE + 'js/core/actions.js'));
  assert.ok(!store.has(SCOPE + 'icons/maskable-512.png'));
  for (const k of store.keys()) assert.ok(k.startsWith(SCOPE), 'all shell paths are scope-relative: ' + k);
  assert.ok(![...store.keys()].some((k) => k.includes('/api/')));
  online = false;
  const nav = fetchEvent(SCOPE + '?utm=1', { mode: 'navigate', accept: 'text/html' });
  handlers.fetch(nav);
  assert.equal(await (await nav.responded).text(), 'shell:' + SCOPE); // cached './' (ignoreSearch)
  // a navigation that was never cached falls back to the cached index.html
  const nav2 = fetchEvent(SCOPE + 'some/deep/link', { mode: 'navigate', accept: 'text/html' });
  handlers.fetch(nav2);
  assert.equal(await (await nav2.responded).text(), 'shell:' + SCOPE + 'index.html');
});

test('offline navigation without any cache → friendly 503 page', async () => {
  const { handlers } = load({ fetchImpl: () => { throw new TypeError('offline'); } });
  const nav = fetchEvent(SCOPE, { mode: 'navigate', accept: 'text/html' });
  handlers.fetch(nav);
  const res = await nav.responded;
  assert.equal(res.status, 503);
  assert.match(await res.text(), /Нет связи/);
});

test('activate deletes old kch-shell caches only, then claims clients', async () => {
  const { handlers, caches, calls } = load();
  await caches.api.open('kch-shell-0.9.0');
  await caches.api.open('other-app-cache');
  await lifecycle(handlers, 'install');
  await lifecycle(handlers, 'activate');
  const names = [...caches.stores.keys()];
  assert.ok(!names.includes('kch-shell-0.9.0'));
  assert.ok(names.includes('other-app-cache'));
  assert.equal(names.filter((n) => n.startsWith('kch-shell-')).length, 1);
  assert.equal(calls.claim, 1);
});
