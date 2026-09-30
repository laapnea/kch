/**
 * views/index.js — the view registry (route name → lazily imported module) used by components/app.js.
 *
 *   import { VIEWS, VIEW_META, loadView, useView, preloadView, preloadAllViews } from '../views/index.js';
 *
 *   VIEWS      {backlog, kanban, gantt, stats, people, person, feed, settings} → () => import('./<name>.js')
 *              Every view module: `export default function View({route})` (route = router.useRoute() value).
 *   VIEW_META  {name: {title, db:boolean}} — document title / skeleton kind
 *   loadView(name) → Promise<Component>   cached; unknown name → backlog. A failed import (network) is retried
 *              once with a cache-busting URL (browsers remember failed module fetches).
 *   useView(name) → {View, error, retry}   View is null while the module loads (the App shows a skeleton)
 *   preloadView(name) / preloadAllViews() → Promise   warm the cache at idle time; skipped while offline and
 *              failures are not remembered (the real navigation tries again).
 */
import { useState, useEffect } from '../lib/h.js';

export const VIEWS = Object.freeze({
  backlog: () => import('./backlog.js'),
  kanban: () => import('./kanban.js'),
  gantt: () => import('./gantt.js'),
  stats: () => import('./stats.js'),
  people: () => import('./people.js'),
  person: () => import('./person.js'),
  feed: () => import('./feed.js'),
  settings: () => import('./settings.js'),
});

export const VIEW_META = Object.freeze({
  backlog: { title: 'Задачи · Таблица', db: true },
  kanban: { title: 'Задачи · Доска', db: true },
  gantt: { title: 'Задачи · Хронология', db: true },
  stats: { title: 'Статистика', db: false },
  people: { title: 'Люди', db: false },
  person: { title: '', db: false },
  feed: { title: 'Лента', db: false },
  settings: { title: 'Настройки', db: false },
});

const cache = new Map(); // name → {View} | {error}
const inflight = new Map();
let bust = 0;

function freshImport(key) {
  bust += 1;
  return import(new URL(`./${key}.js?retry=${Date.now()}-${bust}`, import.meta.url).href);
}

function pick(key, m) {
  const View = m && (m.default || m.View);
  if (typeof View !== 'function') throw new Error(`views/${key}.js has no default export`);
  return View;
}

export function loadView(name, { cacheError = true, fresh = false } = {}) {
  const key = VIEWS[name] ? name : 'backlog';
  const hit = cache.get(key);
  if (hit && hit.View) return Promise.resolve(hit.View);
  if (inflight.has(key)) return inflight.get(key);
  const first = fresh ? freshImport(key) : VIEWS[key]();
  const p = first
    .catch((e) => {
      // a network failure is remembered by the module map: retry once under a new URL
      if (!fresh && (typeof navigator === 'undefined' || navigator.onLine !== false)) return freshImport(key);
      throw e;
    })
    .then((m) => {
      const View = pick(key, m);
      cache.set(key, { View });
      inflight.delete(key);
      return View;
    }, (error) => {
      if (cacheError) cache.set(key, { error });
      inflight.delete(key);
      throw error;
    });
  inflight.set(key, p);
  return p;
}

export function preloadView(name) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve(null);
  return loadView(name, { cacheError: false }).catch(() => null);
}

export function preloadAllViews() {
  return Promise.all(Object.keys(VIEWS).map((n) => preloadView(n)));
}

export function useView(name) {
  const key = VIEWS[name] ? name : 'backlog';
  const [, setTick] = useState(0);
  const hit = cache.get(key);
  useEffect(() => {
    if (hit) return undefined;
    let alive = true;
    loadView(key).then(() => alive && setTick((n) => n + 1), () => alive && setTick((n) => n + 1));
    return () => { alive = false; };
  }, [key, hit]);
  const retry = () => {
    cache.delete(key);
    loadView(key, { fresh: true }).then(() => setTick((n) => n + 1), () => setTick((n) => n + 1));
    setTick((n) => n + 1);
  };
  return { View: hit && hit.View ? hit.View : null, error: hit && hit.error ? hit.error : null, retry };
}
