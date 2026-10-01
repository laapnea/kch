/**
 * router.js — hash router (SPEC §9, NOTION.md §1). Importable in node (parseHash & co are pure).
 *
 *   import { useRoute, navigate, setQuery, openTask, closeTask, useFilters, setFilters, hrefFor,
 *            personHref, getRoute, subscribeRoute, startRouter } from '../core/router.js';
 *
 * Routes (default and unknown → #/backlog, the address bar is corrected):
 *   #/backlog «Таблица» · #/kanban «Доска» · #/gantt «Хронология» · #/stats · #/people (gallery)
 *   #/people/<name> (URL-encoded) → name 'person', params.name · #/me → the logged-in user's person page
 *   #/feed · #/settings · #/settings/<section> (params.section, optional)
 *
 * useRoute() → {name:'backlog'|'kanban'|'gantt'|'stats'|'people'|'person'|'feed'|'settings',
 *               params:{name?, section?}, query: URLSearchParams (do not mutate), search:'a=1&b=2',
 *               path:'/people/Аида', hash:'#/people/%D0%90…?a=1', taskId: string|null (?task=),
 *               full: boolean (?full=1 → the task opens as a full page), alias?: 'me', unknown?: true}
 *     Stable identity while the hash is unchanged. `#/me` resolves to name 'person' with
 *     params.name = me.name and alias 'me' (the hash itself stays #/me).
 * navigate(to, {replace=false})    to = '#/kanban?owner=Аида' | '/kanban' | 'kanban' | hrefFor(...)
 * setQuery(patch, {replace=true})  merges into the current query; null/undefined/''/false delete a key,
 *                                  true → '1', arrays → comma-joined.
 * openTask(id, {full=false})       ?task=<id>[&full=1] over the current view; pushes a history entry
 *                                  (Back closes it); switching task while one is open replaces.
 * closeTask()                      Back if we opened it (and nothing else changed), else removes the params.
 * useFilters() → [filters, setFilters]   model.paramsToFilters(route.query) / writes via filtersToParams
 *                                  (keeps unrelated params such as task, sort, view).
 * hrefFor(name, params?, query?) → '#/…' ; personHref(name) → '#/people/<encoded>'.
 * startRouter() — attach hashchange/popstate listeners + temp-id → real-id follow-up (main.js calls it;
 *                 useRoute() also attaches lazily).
 */
import { useState, useEffect, useMemo } from '../lib/h.js';
import { paramsToFilters, filtersToParams } from './model.js';
import { store, useStore } from './store.js';
import { isTempId } from './reducer.js';

export const DEFAULT_PATH = '/backlog';
export const SIMPLE_ROUTES = Object.freeze(['backlog', 'kanban', 'gantt', 'stats', 'people', 'feed', 'settings', 'me']);
export const FILTER_KEYS = Object.freeze(['stream', 'owner', 'status', 'type', 'priority', 'q', 'archived', 'overdue', 'dueWeek', 'closedWeek', 'quality']);

// ─── pure ────────────────────────────────────────────────────────────────────

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

/** Split '#/a/b?x=1' → {path:'/a/b', search:'x=1'}. */
export function splitHash(hash) {
  let h = String(hash || '');
  if (h.startsWith('#')) h = h.slice(1);
  const i = h.indexOf('?');
  let path = i >= 0 ? h.slice(0, i) : h;
  const search = i >= 0 ? h.slice(i + 1) : '';
  if (!path.startsWith('/')) path = '/' + path;
  path = path.replace(/\/{2,}/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return { path, search };
}

/** Parse a location hash into a route object (pure). `me` resolution happens in resolveRoute. */
export function parseHash(hash) {
  const { path, search } = splitHash(hash);
  const segs = path.split('/').filter(Boolean).map(safeDecode);
  const query = new URLSearchParams(search);
  let name = 'backlog';
  const params = {};
  let unknown = false;
  let canonicalPath = path;
  if (!segs.length) {
    canonicalPath = DEFAULT_PATH;
  } else if (segs[0] === 'people' && segs.length === 2 && segs[1].trim()) {
    name = 'person';
    params.name = segs[1];
  } else if (segs[0] === 'settings' && segs.length === 2) {
    name = 'settings';
    params.section = segs[1];
  } else if (segs.length === 1 && SIMPLE_ROUTES.includes(segs[0])) {
    name = segs[0];
  } else {
    unknown = true;
    canonicalPath = DEFAULT_PATH;
  }
  const taskId = query.get('task') || null;
  const full = taskId != null && query.get('full') === '1';
  const route = {
    name, params, query, search: query.toString(), path: canonicalPath,
    hash: buildHash(canonicalPath, query), taskId, full,
  };
  if (unknown) route.unknown = true;
  return route;
}

/** '#/path?query' from a path and a URLSearchParams | object | string. */
export function buildHash(path, query) {
  const p = String(path || DEFAULT_PATH);
  const q = query instanceof URLSearchParams ? query : new URLSearchParams(query || '');
  const s = q.toString();
  return '#' + (p.startsWith('/') ? p : '/' + p) + (s ? '?' + s : '');
}

function valueToParam(v) {
  if (v === true) return '1';
  if (Array.isArray(v)) return v.map((x) => String(x)).join(',');
  return String(v);
}

/** New URLSearchParams = query + patch (null/undefined/''/false/[] delete the key). */
export function mergeQuery(query, patch) {
  const q = new URLSearchParams(query instanceof URLSearchParams ? query : (query || ''));
  for (const [k, v] of Object.entries(patch || {})) {
    if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length)) q.delete(k);
    else q.set(k, valueToParam(v));
  }
  return q;
}

/** Hash path of a route: routePath('person', {name:'Аида'}) → '/people/%D0%90%D0%B8%D0%B4%D0%B0'. */
export function routePath(name, params = {}) {
  switch (name) {
    case 'person': return '/people/' + encodeURIComponent(params.name || '');
    case 'settings': return params.section ? '/settings/' + encodeURIComponent(params.section) : '/settings';
    default: return '/' + (SIMPLE_ROUTES.includes(name) ? name : 'backlog');
  }
}

/** Link target: hrefFor('person', {name:'Аида'}, {view:'board'}) → '#/people/…?view=board'. */
export function hrefFor(name, params = {}, query = null) {
  return buildHash(routePath(name, params), query && !(query instanceof URLSearchParams) ? mergeQuery('', query) : query);
}

export function personHref(name, query = null) { return hrefFor('person', { name }, query); }

/** '#/me' → the user's person page (keeps the hash). */
export function resolveRoute(route, meName) {
  if (!route || route.name !== 'me') return route;
  return { ...route, name: 'person', params: { name: meName || '' }, alias: 'me' };
}

/** Normalize navigate() input to a '#/…' hash. */
export function toHash(to) {
  if (to == null) return buildHash(DEFAULT_PATH, '');
  let s = String(to).trim();
  const i = s.indexOf('#');
  if (i > 0) s = s.slice(i); // full URL
  const { path, search } = splitHash(s);
  return buildHash(path === '/' ? DEFAULT_PATH : path, search);
}

/** Query patch that replaces all filter keys with `filters` (model.filtersToParams). */
export function filtersPatch(filters) {
  const p = filtersToParams(filters);
  const patch = {};
  for (const k of FILTER_KEYS) patch[k] = p.get(k);
  return patch;
}

// ─── browser state ───────────────────────────────────────────────────────────

const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
let current = parseHash(hasWindow ? window.location.hash : '');
const listeners = new Set();
let started = false;

function notify() {
  const next = parseHash(hasWindow ? window.location.hash : '');
  if (hasWindow && window.location.hash !== next.hash) {
    // unknown route / empty / non-canonical form → fix the address bar without a history entry
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + next.hash);
  }
  if (next.hash === current.hash) return;
  current = next;
  for (const fn of [...listeners]) {
    try { fn(current); } catch (e) { console.error(e); } // eslint-disable-line no-console
  }
}

function setHash(hash, { replace = false, state } = {}) {
  if (!hasWindow) { current = parseHash(hash); for (const fn of [...listeners]) fn(current); return; }
  const url = window.location.pathname + window.location.search + hash;
  const st = state !== undefined ? state : (replace ? window.history.state : null);
  if (replace) window.history.replaceState(st, '', url);
  else window.history.pushState(st, '', url);
  notify();
}

export function getRoute() { return current; }

export function subscribeRoute(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Attach listeners (idempotent). */
export function startRouter() {
  if (started || !hasWindow) return;
  started = true;
  window.addEventListener('hashchange', notify);
  window.addEventListener('popstate', notify);
  notify();
  // a side peek opened on a task that was still being created follows it to its real id
  store.subscribe((s, prev) => {
    if (s.idMap === prev.idMap) return;
    const id = current.taskId;
    if (id && isTempId(id) && s.idMap[id]) setQuery({ task: s.idMap[id] }, { replace: true });
  });
}

export function navigate(to, { replace = false } = {}) {
  const hash = toHash(to);
  if (hash === current.hash) return;
  setHash(hash, { replace });
}

export function setQuery(patch, { replace = true } = {}) {
  const q = mergeQuery(current.query, patch);
  const hash = buildHash(current.path, q);
  if (hash === current.hash) return;
  setHash(hash, { replace });
}

export function openTask(id, { full = false } = {}) {
  if (!id) return;
  const wasOpen = !!current.taskId;
  const q = mergeQuery(current.query, { task: id, full: full ? '1' : null });
  const hash = buildHash(current.path, q);
  if (hash === current.hash) return;
  if (wasOpen) {
    setHash(hash, { replace: true }); // keeps the marker of the entry we pushed (if any)
  } else {
    const base = buildHash(current.path, mergeQuery(current.query, { task: null, full: null }));
    setHash(hash, { replace: false, state: { kchTask: true, base } });
  }
}

export function closeTask() {
  if (!current.taskId) return;
  const base = buildHash(current.path, mergeQuery(current.query, { task: null, full: null }));
  const st = hasWindow ? window.history.state : null;
  if (hasWindow && st && st.kchTask && st.base === base) {
    window.history.back(); // popstate → notify
    return;
  }
  setHash(base, { replace: true, state: null });
}

export function setFilters(filters, { replace = true } = {}) {
  setQuery(filtersPatch(filters), { replace });
}

// ─── hooks ───────────────────────────────────────────────────────────────────

export function useRoute() {
  const [route, setRoute] = useState(current);
  const meName = useMeName();
  useEffect(() => {
    startRouter();
    const on = (r) => setRoute(r);
    listeners.add(on);
    if (current !== route) setRoute(current);
    return () => listeners.delete(on);
  }, []);
  return useMemo(() => resolveRoute(route, meName), [route, meName]);
}

const selectMeName = (s) => (s.me ? s.me.name : null);
function useMeName() {
  return useStore(selectMeName, Object.is);
}

/** [filters, setFilters] synced with the query string. */
export function useFilters() {
  const route = useRoute();
  const filters = useMemo(() => paramsToFilters(route.query), [route.search]);
  return [filters, setFilters];
}
