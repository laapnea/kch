// node --test tests/js/  — service worker behaviour in a vm sandbox (no browser needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const STATIC = fileURLToPath(new URL('../../kch_tracker/static/', import.meta.url));
const SRC = readFileSync(join(STATIC, 'sw.js'), 'utf8');
const SCOPE = 'https://tracker.corp.local/kch/';

function makeCaches() {
  const stores = new Map();
  const keyOf = (r) => (typeof r === 'string' ? r : r.url).split('#')[0];
  const lookup = (m, req, opts = {}) => {
    let k = keyOf(req);
    if (opts.ignoreSearch) k = k.split('?')[0];
    return m.get(k);
  };
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      put: async (req, res) => { m.set(keyOf(req), res); },
      match: async (req, opts = {}) => lookup(m, req, opts),
    };
  };
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (k) => stores.delete(k),
      match: async (req, opts = {}) => {
        for (const m of stores.values()) { const r = lookup(m, req, opts); if (r) return r; }
        return undefined;
      },
    },
  };
}

/**
 * Load sw.js in a sandbox. fetchImpl(url, req) → Response | throws | Promise.
 * `timers: 'instant'` makes the SW's network timeout fire on the next macrotask.
 */
function load({ fetchImpl, caches = makeCaches(), timers = 'real', delays = null } = {}) {
  const handlers = {};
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
  const st = timers === 'instant' ? (fn, ms) => { if (delays) delays.push(ms); return setTimeout(fn, 0); } : setTimeout;
  const ctx = vm.createContext({
    self, caches: caches.api, fetch, Request, Response, URL, Promise, console,
    setTimeout: st, clearTimeout,
  });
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

const shellStore = (caches) => caches.stores.get([...caches.stores.keys()].find((k) => k.startsWith('kch-shell-')));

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
  const post = fetchEvent(SCOPE + 'css/app.css', { method: 'POST' });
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

test('4xx/5xx without a cached copy are passed through and not cached', async () => {
  let status = 500;
  const { handlers } = load({ fetchImpl: () => new Response('x', { status }) });
  const ev = fetchEvent(SCOPE + 'css/app.css');
  handlers.fetch(ev);
  assert.equal((await ev.responded).status, 500);
  assert.equal(ev.waits.length, 0);
  status = 404;
  const ev2 = fetchEvent(SCOPE + 'css/app.css');
  handlers.fetch(ev2);
  assert.equal((await ev2.responded).status, 404);
});

test('5xx from the proxy (backend restarting) → cached shell and cached modules, not the error page', async () => {
  let mode = 'ok';
  const { handlers } = load({
    fetchImpl: (url) => (mode === 'ok'
      ? new Response('fresh:' + url, { status: 200 })
      : new Response('<h1>502 Bad Gateway</h1>', { status: 502 })),
  });
  await lifecycle(handlers, 'install');
  mode = '502';
  const nav = fetchEvent(SCOPE, { mode: 'navigate', accept: 'text/html' });
  handlers.fetch(nav);
  const navRes = await nav.responded;
  assert.equal(navRes.status, 200);
  assert.equal(await navRes.text(), 'fresh:' + SCOPE);
  const js = fetchEvent(SCOPE + 'js/main.js');
  handlers.fetch(js);
  assert.equal(await (await js.responded).text(), 'fresh:' + SCOPE + 'js/main.js');
  const deep = fetchEvent(SCOPE + 'some/deep/link', { mode: 'navigate', accept: 'text/html' });
  handlers.fetch(deep);
  assert.equal(await (await deep.responded).text(), 'fresh:' + SCOPE + 'index.html');
  // not cached anywhere → the 502 itself
  const other = fetchEvent(SCOPE + 'js/views/unknown.js');
  handlers.fetch(other);
  assert.equal((await other.responded).status, 502);
});

test('a hanging network (half-open VPN) falls back to the cache after the timeout; late response refreshes it', async () => {
  let release;
  let mode = 'ok';
  const { handlers, caches } = load({
    timers: 'instant',
    fetchImpl: (url) => {
      if (mode === 'ok') return new Response('v1:' + url, { status: 200 });
      return new Promise((resolve) => { release = () => resolve(new Response('v2:' + url, { status: 200 })); });
    },
  });
  await lifecycle(handlers, 'install');
  mode = 'hang';
  const nav = fetchEvent(SCOPE + '?x=1', { mode: 'navigate', accept: 'text/html' });
  handlers.fetch(nav);
  assert.equal(await (await nav.responded).text(), 'v1:' + SCOPE);
  const js = fetchEvent(SCOPE + 'js/core/model.js');
  handlers.fetch(js);
  assert.equal(await (await js.responded).text(), 'v1:' + SCOPE + 'js/core/model.js');
  // the slow response arrives later and updates the cache (kept alive via waitUntil)
  release();
  await Promise.all(js.waits);
  await new Promise((r) => setTimeout(r, 5));
  await Promise.all(js.waits);
  const stored = shellStore(caches).get(SCOPE + 'js/core/model.js');
  assert.equal(await stored.clone().text(), 'v2:' + SCOPE + 'js/core/model.js');
  // nothing cached → keeps waiting for the network instead of failing
  let late;
  const { handlers: h2 } = load({
    timers: 'instant',
    fetchImpl: (url) => new Promise((resolve) => { late = () => resolve(new Response('late:' + url, { status: 200 })); }),
  });
  const ev = fetchEvent(SCOPE + 'js/x.js');
  h2.fetch(ev);
  setTimeout(() => late(), 10);
  assert.equal(await (await ev.responded).text(), 'late:' + SCOPE + 'js/x.js');
});

test('after a timeout / 5xx the network is presumed bad for a while: cached requests wait only briefly', async () => {
  const delays = [];
  let mode = 'ok';
  let pendingRelease = [];
  const { handlers } = load({
    timers: 'instant',
    delays,
    fetchImpl: (url) => {
      if (mode === 'ok') return new Response('v1:' + url, { status: 200 });
      if (mode === '502') return new Response('bad', { status: 502 });
      return new Promise((resolve) => pendingRelease.push(() => resolve(new Response('late', { status: 200 }))));
    },
  });
  await lifecycle(handlers, 'install');
  const get = async (path, opts) => { const e = fetchEvent(SCOPE + path, opts); handlers.fetch(e); return e.responded; };
  await get('js/main.js');
  assert.equal(delays.at(-1), 4000); // healthy → full timeout
  mode = 'hang';
  assert.equal(await (await get('', { mode: 'navigate', accept: 'text/html' })).text(), 'v1:' + SCOPE);
  assert.equal(delays.at(-1), 4000);
  assert.equal(await (await get('js/lib/h.js')).text(), 'v1:' + SCOPE + 'js/lib/h.js');
  assert.ok(delays.at(-1) < 1000, 'degraded → short wait, got ' + delays.at(-1));
  pendingRelease.forEach((f) => f()); pendingRelease = [];
  mode = 'ok';
  await get('js/core/model.js'); // answered in time → healthy again
  await get('js/core/model.js');
  assert.equal(delays.at(-1), 4000);
  mode = '502';
  await get('js/core/stats.js');
  await get('js/core/stats.js');
  assert.ok(delays.at(-1) < 1000, 'a 5xx also marks the network as degraded');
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
  assert.ok(store.has(SCOPE + 'css/app.css'));
  assert.ok(store.has(SCOPE + 'vendor/preact.module.js'));
  assert.ok(store.has(SCOPE + 'js/views/backlog.js'));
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

test('install follows index.html refs and relative ES-module imports (views/components not in the list)', async () => {
  const files = {
    '': '<!doctype html><link rel="stylesheet" href="css/app.css"><script type="module" src="js/main.js"></script>',
    'index.html': '<!doctype html><script type="module" src="js/main.js"></script><link rel="icon" href="https://cdn.example.com/x.svg">',
    'js/main.js': [
      "import { html } from './lib/h.js';",
      'import {',
      '  Backlog,',
      "} from './views/extra-view.js';",
      "import './side-effect.js';",
      "export { x } from './core/reexp.js';",
      "const lazy = () => import('./views/lazy.js');",
      "import preact from 'preact';", // bare → ignored
      "import cdn from 'https://cdn.example.com/m.js';", // other origin → ignored
      "// import './never-real.js' is only a comment; a 404 is harmless",
    ].join('\n'),
    'js/lib/h.js': "import{h}from\"../../vendor/preact.module.js\";import htm from '../../vendor/htm.module.js';",
    'js/views/extra-view.js': "import { Chip } from '../components/chip-x.js'; import { A } from '../core/reducer.js';",
    'js/components/chip-x.js': "import { Icon } from './icons.js'; import { html } from '../lib/h.js';", // cycle-ish
    'js/views/lazy.js': 'export default 1;',
    'js/side-effect.js': '',
    'js/core/reexp.js': 'export const x = 1;',
    'outside/escape.js': 'never',
  };
  const { handlers, caches, calls } = load({
    fetchImpl: (url) => {
      const rel = url.startsWith(SCOPE) ? url.slice(SCOPE.length) : null;
      if (rel !== null && rel in files) return new Response(files[rel], { status: 200 });
      if (rel !== null && /\.(js|css|png|svg|webmanifest)$/.test(rel)) return new Response('asset', { status: 200 });
      return new Response('nf', { status: 404 });
    },
  });
  await lifecycle(handlers, 'install');
  const store = shellStore(caches);
  for (const p of ['js/views/extra-view.js', 'js/components/chip-x.js', 'js/views/lazy.js', 'js/side-effect.js',
    'js/core/reexp.js', 'vendor/preact.module.js', 'vendor/htm.module.js', 'js/components/icons.js', 'css/app.css']) {
    assert.ok(store.has(SCOPE + p), p);
  }
  assert.ok(!calls.fetched.some((u) => !u.startsWith(SCOPE)), 'never fetches other origins');
  assert.ok(!calls.fetched.some((u) => u.includes('preact') && !u.includes('vendor/')), 'bare specifiers ignored');
  assert.equal(new Set(calls.fetched).size, calls.fetched.length, 'each file fetched once');
});

test('install: a file that fails to download is carried over from the previous cache version', async () => {
  const caches = makeCaches();
  const old = await caches.api.open('kch-shell-0.9.0');
  await old.put(SCOPE + 'js/core/actions.js', new Response('old-actions', { status: 200 }));
  const { handlers } = load({
    caches,
    fetchImpl: (url) => {
      if (url.endsWith('js/core/actions.js')) throw new TypeError('flaky');
      return new Response('new:' + url, { status: 200 });
    },
  });
  await lifecycle(handlers, 'install');
  await lifecycle(handlers, 'activate');
  const store = shellStore(caches);
  assert.equal(await store.get(SCOPE + 'js/core/actions.js').text(), 'old-actions');
  assert.ok(!caches.stores.has('kch-shell-0.9.0'));
});

test('the REAL static tree: every module reachable from the shell is precached', async () => {
  const listJs = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? listJs(p) : (n.endsWith('.js') ? [p] : []);
  });
  const { handlers, caches } = load({
    fetchImpl: (url) => {
      const rel = url.startsWith(SCOPE) ? url.slice(SCOPE.length).split('?')[0] : null;
      const file = rel === '' ? join(STATIC, 'index.html') : rel !== null ? join(STATIC, ...rel.split('/')) : null;
      if (file && existsSync(file) && statSync(file).isFile()) return new Response(readFileSync(file), { status: 200 });
      return new Response('nf', { status: 404 });
    },
  });
  await lifecycle(handlers, 'install');
  const store = shellStore(caches);
  // every in-scope relative import found in any shipped module must be in the cache
  // (if its importer is reachable, which holds for everything imported by the shell's graph)
  const cached = new Set([...store.keys()].map((k) => k.slice(SCOPE.length)));
  const missing = [];
  for (const f of listJs(join(STATIC, 'js')).concat(listJs(join(STATIC, 'vendor')))) {
    const rel = relative(STATIC, f).split(sep).join('/');
    if (!cached.has(rel)) continue; // unreachable file (not imported by the app) — not needed offline
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bimport\s*(?:[\w*${}\s,]+?\s*from\s*)?['"](\.{1,2}\/[^'"\n]+)['"]/g)) {
      const target = new URL(m[1], SCOPE + rel).href.slice(SCOPE.length);
      if (existsSync(join(STATIC, ...target.split('/'))) && !cached.has(target)) missing.push(`${rel} → ${target}`);
    }
  }
  assert.deepEqual(missing, []);
  for (const p of ['js/core/model.js', 'js/core/reducer.js', 'js/lib/h.js', 'vendor/preact.module.js', 'vendor/hooks.module.js', 'css/themes.css']) {
    assert.ok(cached.has(p), p);
  }
});

test('the REAL static tree: every lazily loaded view stylesheet and view helper module is precached', async () => {
  // css/views/*.css are loaded with ensureCss() (not an import) → they must be in the SHELL list
  const viewCss = readdirSync(join(STATIC, 'css', 'views')).filter((n) => n.endsWith('.css')).map((n) => 'css/views/' + n);
  const helpers = readdirSync(join(STATIC, 'js', 'views')).filter((n) => /-helpers\.js$|^charts\.js$/.test(n)).map((n) => 'js/views/' + n);
  assert.ok(viewCss.length >= 7, 'view stylesheets found: ' + viewCss.join(', '));
  assert.ok(helpers.length >= 4, 'helper modules found: ' + helpers.join(', '));
  for (const p of viewCss.concat(helpers)) assert.ok(SRC.includes(`'${p}'`), `sw.js SHELL lists ${p}`);
  // … and every other stylesheet the app references with ensureCss('…') too
  const listJs = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? listJs(p) : (n.endsWith('.js') ? [p] : []);
  });
  const ensured = new Set();
  for (const f of listJs(join(STATIC, 'js'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/ensureCss\(\s*['"]([^'"]+\.css)['"]\s*\)/g)) ensured.add(m[1]);
  }
  assert.ok(ensured.size >= 7);
  for (const p of ensured) {
    assert.ok(existsSync(join(STATIC, ...p.split('/'))), 'ensureCss target exists: ' + p);
    assert.ok(SRC.includes(`'${p}'`), `sw.js SHELL lists the ensureCss() target ${p}`);
  }
  const { handlers, caches } = load({
    fetchImpl: (url) => {
      const rel = url.startsWith(SCOPE) ? url.slice(SCOPE.length).split('?')[0] : null;
      const file = rel === '' ? join(STATIC, 'index.html') : rel !== null ? join(STATIC, ...rel.split('/')) : null;
      if (file && existsSync(file) && statSync(file).isFile()) return new Response(readFileSync(file), { status: 200 });
      return new Response('nf', { status: 404 });
    },
  });
  await lifecycle(handlers, 'install');
  const cached = new Set([...shellStore(caches).keys()].map((k) => k.slice(SCOPE.length)));
  for (const p of viewCss.concat(helpers, [...ensured])) assert.ok(cached.has(p), 'precached: ' + p);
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
