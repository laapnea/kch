/**
 * dict-renames.js — a renamed dictionary value keeps the filters that use it working (UX review #3).
 * An admin renames «КЧ ММ» → «КЧ ММ (ритейл)»: every task follows (server cascade), but a teammate's table filtered
 * by ?stream=КЧ ММ — or a shared link with it — would suddenly show nothing. Here:
 *   - live: a `dict.renamed` event rewrites the CURRENT URL filters old → new (history replace), and a person page
 *     of a renamed person (#/people/<old>) moves to the new name;
 *   - later: renames seen on this device are remembered (localStorage 'kch_dict_renames', last RENAMES_MAX); a
 *     filter value that is no longer in the dictionary but was renamed is mapped on load / navigation.
 *
 *   import { installDictRenameWatcher, renameFilterValues, applyRenames, recordRename, loadRenames } from './dict-renames.js';
 *
 *   renameFilterValues(filters, kind, oldV, newV) → filters (the same object when nothing changes)     PURE
 *   applyRenames(filters, renames, dicts) → filters: values unknown to `dicts` follow the rename chain  PURE
 *   recordRename(list, {kind, old, new, seq}) → list (deduped, newest last, ≤ RENAMES_MAX)             PURE
 *   installDictRenameWatcher() — main.js (browser only; idempotent). Returns an uninstall function.
 */
import { onTx, onBootstrap, getState } from './store.js';
import { getRoute, subscribeRoute, setFilters, navigate, personHref } from './router.js';
import { KIND_FIELD, NONE, paramsToFilters, normalizeFilters } from './model.js';

export const RENAMES_KEY = 'kch_dict_renames';
export const RENAMES_MAX = 50;

const LIST_KEYS = ['stream', 'owner', 'status', 'type', 'priority'];

function mapList(list, fn) {
  let changed = false;
  const out = [];
  for (const v of list) {
    const n = fn(v);
    if (n !== v) changed = true;
    if (!out.includes(n)) out.push(n); else changed = true;
  }
  return changed ? out : list;
}

/** Filters with `oldV` replaced by `newV` in the list of `kind`'s field (owner for person). */
export function renameFilterValues(filters, kind, oldV, newV) {
  const key = KIND_FIELD[kind];
  if (!key || !LIST_KEYS.includes(key) || oldV == null || newV == null || oldV === newV) return filters;
  const f = filters || {};
  const list = Array.isArray(f[key]) ? f[key] : [];
  if (!list.includes(oldV)) return filters;
  return { ...f, [key]: mapList(list, (v) => (v === oldV ? newV : v)) };
}

/** Values the dictionaries no longer have, followed through the remembered renames (chains, no loops). */
export function applyRenames(filters, renames, dicts) {
  if (!Array.isArray(renames) || !renames.length || !filters) return filters;
  let out = filters;
  for (const [kind, key] of Object.entries(KIND_FIELD)) {
    const list = Array.isArray(out[key]) ? out[key] : [];
    if (!list.length) continue;
    const known = new Set(((dicts && dicts[kind]) || []).map((it) => it && it.value));
    const next = mapList(list, (v) => {
      if (v === NONE || known.has(v)) return v;
      let cur = v;
      const seen = new Set([cur]);
      for (;;) {
        let hop = null;
        for (let i = renames.length - 1; i >= 0; i--) {
          const r = renames[i];
          if (r && r.kind === kind && r.old === cur) { hop = r.new; break; }
        }
        if (hop == null || seen.has(hop)) break;
        seen.add(hop);
        cur = hop;
        if (known.has(cur)) break;
      }
      return known.has(cur) ? cur : v;
    });
    if (next !== list) out = { ...out, [key]: next };
  }
  return out;
}

/** Remember one rename (newest last; the same old→new of a kind once). */
export function recordRename(list, r) {
  if (!r || !r.kind || r.old == null || r.new == null || r.old === r.new) return Array.isArray(list) ? list : [];
  const rest = (Array.isArray(list) ? list : []).filter((x) => x && !(x.kind === r.kind && x.old === r.old && x.new === r.new));
  return [...rest, { kind: r.kind, old: String(r.old), new: String(r.new), seq: r.seq ?? null }].slice(-RENAMES_MAX);
}

export function loadRenames() {
  try {
    const v = JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(RENAMES_KEY)) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.kind === 'string' && typeof x.old === 'string' && typeof x.new === 'string') : [];
  } catch (e) { return []; }
}

function saveRenames(list) {
  try { localStorage.setItem(RENAMES_KEY, JSON.stringify(list)); } catch (e) { /* private mode: live renames still work */ }
}

const sameFilters = (a, b) => JSON.stringify(normalizeFilters(a)) === JSON.stringify(normalizeFilters(b));

let installed = null;

export function installDictRenameWatcher() {
  if (installed) return installed;
  let renames = loadRenames();
  const fix = () => {
    const s = getState();
    if (!s.loaded || !renames.length) return;
    const route = getRoute();
    const f = paramsToFilters(route.query);
    const next = applyRenames(f, renames, s.dicts);
    if (next !== f && !sameFilters(next, f)) setFilters(next, { replace: true });
    if (route.name === 'person' && route.params && route.params.name) {
      const moved = applyRenames({ owner: [route.params.name] }, renames, s.dicts).owner[0];
      if (moved !== route.params.name) navigate(personHref(moved, route.search ? route.query : null), { replace: true });
    }
  };
  const offTx = onTx((ev) => {
    if (!ev || ev.type !== 'dict.renamed' || !ev.payload) return;
    const { kind, old: oldV, new: newV } = ev.payload;
    renames = recordRename(renames, { kind, old: oldV, new: newV, seq: ev.seq });
    saveRenames(renames);
    const route = getRoute();
    const f = paramsToFilters(route.query);
    const next = renameFilterValues(f, kind, oldV, newV);
    if (next !== f) setFilters(next, { replace: true });
    if (kind === 'person' && route.name === 'person' && route.params && route.params.name === oldV) {
      navigate(personHref(newV, route.search ? route.query : null), { replace: true });
    }
  });
  const offRoute = subscribeRoute(fix);
  const offBoot = onBootstrap(fix);
  fix();
  installed = () => { offTx(); offRoute(); offBoot(); installed = null; };
  return installed;
}
