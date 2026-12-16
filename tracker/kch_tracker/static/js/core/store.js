/**
 * store.js — the single app store + preact hooks (SPEC §9 "Store & actions contract").
 * State transitions are the PURE reducer (./reducer.js) plus a tiny "shell" slice handled here
 * (auth / boot phase / persisted UI prefs). This module only holds the state, notifies
 * subscribers and offers hooks. Never mutate state — dispatch actions (views: use actions.js).
 * Importable in node (hooks are only CALLED inside components; browser APIs are guarded).
 *
 *   import { store, useStore, useTasks, useTask, useDicts, useMe, useConn, usePresence, useViewers,
 *            useConflicts, useToasts, useAuth, useBoot, useLoaded, useToday, useUi, setUi, getUi,
 *            useTheme, resolveTheme, onTx, onBootstrap, useRecentlyChanged, isRecentlyChanged,
 *            pushToast, dismissToast, S } from '../core/store.js';
 *
 *   store.getState() → state (reducer.js header has the shape) + shell keys:
 *       auth: 'unknown'|'authenticated'|'unauthenticated'   (401 anywhere → 'unauthenticated')
 *       boot: {phase:'idle'|'loading'|'offline'|'ready', message:string|null, attempt:number}
 *       ui:   {theme:'system'|'light'|'dark', themeChosen:boolean, sidebarCollapsed:boolean,
 *              fullWidth:boolean, lastVisitSeq:number|null}   (persisted in localStorage 'kch_ui')
 *   store.subscribe(fn) → unsubscribe        fn(state, prevState) after every state change
 *   store.dispatch(action)                   reducer actions (A.* from reducer.js) or shell actions (S.*)
 *
 * Hooks (re-render only when the selected value changes: Object.is, or shallow for arrays/objects):
 *   useStore(selector, equal?)   → selector(state)   (default equality: shallowEqual)
 *   useTasks()                   → ALL visible tasks incl. archived (server snapshot + optimistic overlay +
 *                                  pending creates), sorted by rank; stable array identity while unchanged.
 *                                  Overlaid tasks carry `_optimistic: [fields]`, temp tasks `_pending: true`.
 *   useTask(id)                  → one visible task or null (temp ids follow idMap after the create resolves)
 *   useDicts()                   → {status:[],type:[],priority:[],person:[],stream:[]}
 *   useMe()                      → {name, is_admin, era} | null
 *   useConn()                    → {status:'online'|'connecting'|'offline', mode:'sse'|'polling', pending:number, lastSeq}
 *   usePresence()                → [{name, clients, viewing:[taskId…]}]  (who is online)
 *   useViewers(taskId, {excludeMe=true}) → presence entries of people viewing that task (stable array)
 *   useOnline(name)              → is that person online (presence)
 *   (useTasks / useDicts / useMe / useConn / usePresence / useConflicts / useToasts / useAuth / useBoot /
 *    useLoaded / useUi / useViewers / useOnline share ONE check per dispatch for all their components —
 *    cheap enough for thousands of table cells; useStore(selector) is one store listener per component)
 *   useConflicts()               → state.conflicts  [{id, cmdId, taskId, conflicts:[{field,yours,theirs,by,at}], at}]
 *   useToasts()                  → state.toasts [{id, message, kind:'info'|'success'|'error', action?:{label,onClick}, timeout}]
 *   useAuth() / useBoot() / useLoaded()  → state.auth / state.boot / state.loaded
 *   useToday()                   → 'YYYY-MM-DD' (local), re-renders after midnight
 *   useUi()                      → state.ui (see above);  setUi(patch) validates, stores, persists
 *   useTheme()                   → effective 'light'|'dark' (ui.theme + OS scheme + era default, see resolveTheme)
 *   useRecentlyChanged(id)       → true for FLASH_MS (2.5 s) after task `id` was changed by SOMEONE ELSE
 *                                  (a tx event not caused by a command of this tab) — row "flash" highlights.
 *
 * Event taps (not hooks):
 *   onTx(fn) → unsubscribe       fn(event, state) for every APPLIED tx event (SSE or polling), once per seq,
 *                                in seq order, after the state includes it. Used by the activity feed.
 *   onBootstrap(fn) → unsub      fn(state) after every BOOTSTRAP (initial load and each re-sync; events
 *                                between the old and new snapshot are NOT delivered through onTx).
 *   isRecentlyChanged(id)        → same as the hook, without subscribing.
 *   pushToast(message, {kind='info', action, timeout}) → id   (auto-dismiss: 4 s, errors 7 s, 0 = sticky)
 *   dismissToast(id)
 *
 * Pure helpers (node-tested): shallowEqual, createRecentTracker({ttl, now}), normalizeUi(obj),
 *   resolveTheme(ui, eraId, systemDark) → 'light'|'dark', isForeignEvent(ev, meName, ownCmdIds).
 */
import { useState, useEffect, useRef, useReducer } from '../lib/h.js';
import { A, initialState, reduce, visibleTasks, visibleTask, selectConn } from './reducer.js';
import { todayISO } from './model.js';
import { eraById } from './eras.js';

export const FLASH_MS = 2500;
export const UI_KEY = 'kch_ui';

/** Shell-only actions (handled here, not by reducer.js). */
export const S = Object.freeze({
  AUTH: 'shell_auth',   // {type, auth:'unknown'|'authenticated'|'unauthenticated'}
  BOOT: 'shell_boot',   // {type, phase, message?, attempt?}
  UI: 'shell_ui',       // {type, ui}  (already normalized — use setUi())
  // {type, pending:[cmd…], dropOverlay?:[{taskId, field, cmdId}]} — the outbox rewrites queued commands
  // (rebase after a refused command, coalescing after a conflict): state.pending is replaced AS IS (no
  // overlay rebuild, unlike A.PENDING_SET) and the listed overlay entries are removed if still owned by cmdId.
  PENDING_REWRITE: 'shell_pending_rewrite',
});

// ─── pure helpers ────────────────────────────────────────────────────────────

export const UI_DEFAULTS = Object.freeze({
  theme: 'system', themeChosen: false, sidebarCollapsed: false, fullWidth: false, lastVisitSeq: null,
});
const THEMES = ['system', 'light', 'dark'];

/** Validated UI prefs object (unknown keys dropped, wrong types → defaults). */
export function normalizeUi(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const seq = Number(o.lastVisitSeq);
  return {
    theme: THEMES.includes(o.theme) ? o.theme : UI_DEFAULTS.theme,
    themeChosen: o.themeChosen === true,
    sidebarCollapsed: o.sidebarCollapsed === true,
    fullWidth: o.fullWidth === true,
    lastVisitSeq: o.lastVisitSeq != null && Number.isFinite(seq) && seq >= 0 ? Math.floor(seq) : null,
  };
}

/**
 * Effective color scheme. An explicit choice (ui.themeChosen) wins: 'light'/'dark', or 'system' →
 * the OS scheme. Without an explicit choice a DARK era (reputation, midnights) defaults to dark,
 * otherwise the OS scheme (NOTION.md §4).
 */
export function resolveTheme(ui, eraId, systemDark) {
  const u = normalizeUi(ui);
  if (u.theme !== 'system') return u.theme;
  if (!u.themeChosen) {
    const era = eraId ? eraById(eraId) : null;
    if (era && era.dark) return 'dark';
  }
  return systemDark ? 'dark' : 'light';
}

/**
 * "Recently changed" bookkeeping (pure; time injectable for tests).
 *   mark(id) → expiry ms; isRecent(id) → bool; remaining(id) → ms left (0 if none); clear()
 */
export function createRecentTracker({ ttl = FLASH_MS, now = () => Date.now() } = {}) {
  const exp = new Map();
  return {
    mark(id) {
      if (id == null) return 0;
      const e = now() + ttl;
      exp.set(id, e);
      return e;
    },
    isRecent(id) {
      const e = exp.get(id);
      if (e === undefined) return false;
      if (e <= now()) { exp.delete(id); return false; }
      return true;
    },
    remaining(id) {
      const e = exp.get(id);
      if (e === undefined) return 0;
      const r = e - now();
      if (r <= 0) { exp.delete(id); return 0; }
      return r;
    },
    clear() { exp.clear(); },
    get size() { return exp.size; },
  };
}

/**
 * Was this applied event caused by someone else (→ flash)? Our own commands (cmd_id sent from this
 * tab, incl. the reducer's '<create>:e' follow-up) never flash; the same person's edits from
 * another tab/device do (they carry a cmd_id we do not know); server-side cascades by me
 * (no cmd_id, e.g. dict rename) do not.
 */
export function isForeignEvent(ev, meName, ownCmdIds) {
  if (!ev) return false;
  const cid = ev.cmd_id;
  if (cid && ownCmdIds && (ownCmdIds.has(cid) || (cid.endsWith(':e') && ownCmdIds.has(cid.slice(0, -2))))) return false;
  if (ev.actor !== meName) return true;
  return !!cid;
}

export function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) return false;
  return true;
}

// ─── storage (guarded: private mode / node) ─────────────────────────────────

function lsGet(key) {
  try { return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null; } catch (e) { return null; }
}
function lsSet(key, value) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, value); } catch (e) { /* quota / private */ }
}

function loadUi() {
  const raw = lsGet(UI_KEY);
  if (!raw) return normalizeUi(null);
  try { return normalizeUi(JSON.parse(raw)); } catch (e) { return normalizeUi(null); }
}

// ─── the store ───────────────────────────────────────────────────────────────

function shellInitial(ui) {
  return { ...initialState(), auth: 'unknown', boot: { phase: 'idle', message: null, attempt: 0 }, ui: ui || loadUi() };
}

/** Replace state.pending and drop some overlay entries (S.PENDING_REWRITE; pure). */
function rewritePending(s, action) {
  const pending = Array.isArray(action.pending) ? action.pending.filter((c) => c && typeof c === 'object' && c.cmd_id) : s.pending;
  let overlay = s.overlay;
  for (const d of Array.isArray(action.dropOverlay) ? action.dropOverlay : []) {
    const ov = d && overlay[d.taskId];
    const e = ov && ov[d.field];
    if (!e || (d.cmdId && e.cmdId !== d.cmdId)) continue;
    const next = { ...ov };
    delete next[d.field];
    if (overlay === s.overlay) overlay = { ...s.overlay };
    if (Object.keys(next).length) overlay[d.taskId] = next; else delete overlay[d.taskId];
  }
  if (pending === s.pending && overlay === s.overlay) return s;
  return { ...s, pending, overlay };
}

/**
 * The full store reducer: reducer.reduce + the shell slice (auth / boot / ui) + S.PENDING_REWRITE.
 * Pure — exported for node tests (fake stores of the outbox tests).
 */
export function shellReduce(s, action) {
  switch (action.type) {
    case S.AUTH:
      return s.auth === action.auth ? s : { ...s, auth: action.auth };
    case S.BOOT: {
      const boot = { phase: action.phase || 'idle', message: action.message ?? null, attempt: action.attempt || 0 };
      return shallowEqual(boot, s.boot) ? s : { ...s, boot };
    }
    case S.UI:
      return shallowEqual(action.ui, s.ui) ? s : { ...s, ui: action.ui };
    case S.PENDING_REWRITE:
      return rewritePending(s, action);
    case A.RESET: {
      // RESET (logout / hard resync) wipes the data but keeps the shell slice.
      const next = reduce(s, action);
      return { ...next, auth: s.auth, boot: s.boot, ui: s.ui };
    }
    default:
      return reduce(s, action);
  }
}

let state = shellInitial();
const listeners = new Set();
const sharedSelectors = []; // hook families sharing ONE check per dispatch (see sharedHook / keyedHook)
const txListeners = new Set();
const bootListeners = new Set();

// cmd_ids sent from THIS tab (so our own echoes do not flash)
const ownCmds = new Set();
const OWN_MAX = 2000;
function rememberOwn(id) {
  if (!id) return;
  ownCmds.add(id);
  if (ownCmds.size > OWN_MAX) ownCmds.delete(ownCmds.values().next().value);
}

const recent = createRecentTracker({ ttl: FLASH_MS });
const recentListeners = new Map(); // taskId → Set(fn)

function markRecent(id) {
  if (!id) return;
  recent.mark(id);
  const set = recentListeners.get(id);
  if (set) for (const fn of [...set]) safeCall(fn);
}

function safeCall(fn, ...args) {
  try { fn(...args); } catch (e) { console.error(e); } // eslint-disable-line no-console
}

/** Events a TX / TX_BATCH action really applied (seq > previous seq), in seq order, deduped. */
function appliedEvents(action, prevSeq) {
  const evs = action.type === A.TX ? [action.event] : (action.events || []);
  const out = [];
  let last = prevSeq;
  const sorted = evs.filter((e) => e && e.seq != null && Number.isFinite(Number(e.seq)))
    .slice().sort((a, b) => Number(a.seq) - Number(b.seq));
  for (const ev of sorted) {
    const s = Number(ev.seq);
    if (s > last) { out.push(ev); last = s; }
  }
  return out;
}

function taskIdsOf(ev) {
  if (typeof ev.type !== 'string') return [];
  if (ev.type.startsWith('task.')) return [ev.entity_id || (ev.payload && ev.payload.task && ev.payload.task.id)].filter(Boolean);
  if (ev.type === 'dict.renamed' && ev.payload && Array.isArray(ev.payload.tasks)) return ev.payload.tasks.map((t) => t && t.id).filter(Boolean);
  return [];
}

export const store = {
  getState() { return state; },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  dispatch(action) {
    if (!action || !action.type) return;
    const prev = state;
    if (action.type === A.CMD_QUEUED && action.cmd) rememberOwn(action.cmd.cmd_id);
    if (action.type === A.PENDING_SET) for (const c of action.cmds || []) rememberOwn(c && c.cmd_id);
    const applied = (action.type === A.TX || action.type === A.TX_BATCH) ? appliedEvents(action, prev.seq) : null;
    state = shellReduce(prev, action);
    if (state === prev) {
      if (action.type === A.BOOTSTRAP) for (const fn of [...bootListeners]) safeCall(fn, state);
      return;
    }
    if (state.pending !== prev.pending) for (const c of state.pending) rememberOwn(c && c.cmd_id);
    if (applied && applied.length) {
      const meName = state.me && state.me.name;
      for (const ev of applied) if (isForeignEvent(ev, meName, ownCmds)) for (const id of taskIdsOf(ev)) markRecent(id);
    }
    for (const e of sharedSelectors) e.check(state, prev);
    for (const fn of [...listeners]) safeCall(fn, state, prev);
    if (applied && applied.length) {
      for (const ev of applied) for (const fn of [...txListeners]) safeCall(fn, ev, state);
    }
    if (action.type === A.BOOTSTRAP) for (const fn of [...bootListeners]) safeCall(fn, state);
  },
};

export function getState() { return state; }
export function dispatch(action) { store.dispatch(action); }

export function onTx(fn) {
  txListeners.add(fn);
  return () => txListeners.delete(fn);
}

export function onBootstrap(fn) {
  bootListeners.add(fn);
  return () => bootListeners.delete(fn);
}

// ─── UI prefs (persisted) ────────────────────────────────────────────────────

export function getUi() { return state.ui; }

/**
 * Merge a patch into the UI prefs, validate, store and persist to localStorage 'kch_ui'.
 * Setting `theme` marks it as an explicit choice (themeChosen = true).
 */
export function setUi(patch) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const merged = { ...state.ui, ...p };
  if (Object.prototype.hasOwnProperty.call(p, 'theme') && !Object.prototype.hasOwnProperty.call(p, 'themeChosen')) merged.themeChosen = true;
  const ui = normalizeUi(merged);
  store.dispatch({ type: S.UI, ui });
  lsSet(UI_KEY, JSON.stringify(state.ui));
  return state.ui;
}

// other tabs changed the prefs → follow them
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => {
    if (e.key !== UI_KEY) return;
    let v = null;
    try { v = JSON.parse(e.newValue || 'null'); } catch (err) { v = null; }
    store.dispatch({ type: S.UI, ui: normalizeUi(v) });
  });
}

// ─── toasts ──────────────────────────────────────────────────────────────────

export const TOAST_TIMEOUT_MS = 4000;
export const TOAST_ERROR_TIMEOUT_MS = 7000;
const toastTimers = new Map();

/**
 * Show a toast. opts: {kind:'info'|'success'|'error', action?:{label, onClick}, timeout?:ms (0 = sticky), id?}.
 * Returns its id. Same id → replaces the previous toast.
 */
export function pushToast(message, opts = {}) {
  const kind = opts.kind || 'info';
  const timeout = opts.timeout != null ? opts.timeout : (kind === 'error' ? TOAST_ERROR_TIMEOUT_MS : TOAST_TIMEOUT_MS);
  const before = state.toastSeq;
  const toast = { message: String(message ?? ''), kind, timeout };
  if (opts.id != null) toast.id = opts.id;
  if (opts.action && typeof opts.action === 'object') toast.action = opts.action;
  store.dispatch({ type: A.TOAST_ADD, toast });
  const id = opts.id != null ? opts.id : 't' + (before + 1);
  if (toastTimers.has(id)) { clearTimeout(toastTimers.get(id)); toastTimers.delete(id); }
  if (timeout > 0 && typeof setTimeout === 'function') {
    const t = setTimeout(() => { toastTimers.delete(id); store.dispatch({ type: A.TOAST_REMOVE, id }); }, timeout);
    if (t && typeof t.unref === 'function') t.unref(); // node tests
    toastTimers.set(id, t);
  }
  return id;
}

export function dismissToast(id) {
  if (toastTimers.has(id)) { clearTimeout(toastTimers.get(id)); toastTimers.delete(id); }
  store.dispatch({ type: A.TOAST_REMOVE, id });
}

// ─── hooks ───────────────────────────────────────────────────────────────────

const identity = (s) => s;

export function useStore(selector = identity, equal = shallowEqual) {
  const [, force] = useReducer((c) => c + 1, 0);
  const selRef = useRef(selector);
  const eqRef = useRef(equal);
  const valRef = useRef();
  selRef.current = selector;
  eqRef.current = equal;
  const value = selector(state);
  valRef.current = value;
  useEffect(() => {
    const check = () => {
      let next;
      try { next = selRef.current(state); } catch (e) { force(); return; }
      if (!eqRef.current(valRef.current, next)) force();
    };
    const unsub = store.subscribe(check);
    check(); // state may have changed between render and effect
    return unsub;
  }, []);
  return value;
}

/**
 * A hook family whose components share ONE selector check per dispatch (instead of one store listener
 * per mounted component: a 2000-row table mounts ~15 000 cells / tags / avatars asking for the dicts,
 * which cost ~7 ms per dispatch). select(state) must be cheap and return stable identities.
 */
function sharedHook(select) {
  const entry = {
    last: undefined,
    subs: new Set(),
    check(s) {
      if (!this.subs.size) return;
      const next = select(s);
      if (Object.is(next, this.last)) return;
      this.last = next;
      for (const fn of [...this.subs]) safeCall(fn);
    },
  };
  sharedSelectors.push(entry);
  return function useShared() {
    const [, force] = useReducer((c) => c + 1, 0);
    const value = select(state);
    useEffect(() => {
      if (!entry.subs.size) entry.last = select(state);
      entry.subs.add(force);
      if (!Object.is(select(state), value)) force(); // changed between render and effect
      return () => { entry.subs.delete(force); };
    }, []);
    return value;
  };
}

/**
 * Keyed variant: select(state, key); one check per dispatch that is skipped unless depsOf(state) changed
 * (shallow), then only the keys whose value changed re-render.
 */
function keyedHook(select, depsOf) {
  const byKey = new Map(); // key → {last, subs:Set}
  const entry = {
    deps: null,
    check(s) {
      if (!byKey.size) return;
      const deps = depsOf(s);
      if (this.deps && shallowEqual(deps, this.deps)) return;
      this.deps = deps;
      for (const [key, e] of byKey) {
        const next = select(s, key);
        if (Object.is(next, e.last)) continue;
        e.last = next;
        for (const fn of [...e.subs]) safeCall(fn);
      }
    },
  };
  sharedSelectors.push(entry);
  return function useKeyed(key) {
    const [, force] = useReducer((c) => c + 1, 0);
    const value = select(state, key);
    useEffect(() => {
      let e = byKey.get(key);
      if (!e) byKey.set(key, (e = { last: select(state, key), subs: new Set() }));
      e.subs.add(force);
      if (!entry.deps) entry.deps = depsOf(state);
      if (!Object.is(select(state, key), value)) force();
      return () => {
        e.subs.delete(force);
        if (!e.subs.size) byKey.delete(key);
      };
    }, [key]);
    return value;
  };
}

export const useTasks = sharedHook(visibleTasks);
export function useTask(id) { return useStore((s) => visibleTask(s, id), Object.is); }
export const useDicts = sharedHook((s) => s.dicts);
export const useMe = sharedHook((s) => s.me);
export const useConn = sharedHook(selectConn);
export const usePresence = sharedHook((s) => s.presence);
export const useConflicts = sharedHook((s) => s.conflicts);
export const useToasts = sharedHook((s) => s.toasts);
export const useAuth = sharedHook((s) => s.auth);
export const useBoot = sharedHook((s) => s.boot);
export const useLoaded = sharedHook((s) => s.loaded);
export const useUi = sharedHook((s) => s.ui);
const useMyEra = sharedHook((s) => (s.me ? s.me.era : null));

const NO_VIEWERS = Object.freeze([]);
let viewersIdx = { presence: null, me: null, maps: [null, null] };

/** taskId → [presence entries viewing it] — built once per presence change (rows ask in O(1)). */
function viewersIndex(s, excludeMe) {
  const me = s.me && s.me.name;
  if (viewersIdx.presence !== s.presence || viewersIdx.me !== me) viewersIdx = { presence: s.presence, me, maps: [null, null] };
  const k = excludeMe ? 1 : 0;
  if (!viewersIdx.maps[k]) {
    const map = new Map();
    for (const u of s.presence || []) {
      if (!u || !Array.isArray(u.viewing) || (excludeMe && u.name === me)) continue;
      for (const id of u.viewing) {
        if (!map.has(id)) map.set(id, []);
        map.get(id).push(u);
      }
    }
    viewersIdx.maps[k] = map;
  }
  return viewersIdx.maps[k];
}

/** Presence entries of people currently viewing `taskId` (side peek open on it). Stable arrays. */
export function viewersOf(s, taskId, { excludeMe = true } = {}) {
  if (!taskId) return NO_VIEWERS;
  return viewersIndex(s, excludeMe).get(taskId) || NO_VIEWERS;
}

const viewersDeps = (s) => [s.presence, s.me && s.me.name];
const useViewersOthers = keyedHook((s, id) => viewersOf(s, id, { excludeMe: true }), viewersDeps);
const useViewersAll = keyedHook((s, id) => viewersOf(s, id, { excludeMe: false }), viewersDeps);

export function useViewers(taskId, { excludeMe = true } = {}) {
  return excludeMe ? useViewersOthers(taskId) : useViewersAll(taskId);
}

/** Is this person online (presence)? One shared check per dispatch for all avatars. */
export const useOnline = keyedHook((s, name) => !!name && (s.presence || []).some((u) => u.name === name), (s) => [s.presence]);

/** OS dark-mode preference (false outside the browser). */
export function systemPrefersDark() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch (e) { return false; }
}

/** Effective 'light'|'dark' for the current user; follows ui, era and the OS setting live. */
export function useTheme() {
  const ui = useUi();
  const era = useMyEra();
  const [sys, setSys] = useState(systemPrefersDark);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => setSys(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return resolveTheme(ui, era, sys);
}

export function isRecentlyChanged(id) {
  return recent.isRecent(id);
}

export function useRecentlyChanged(id) {
  const [, force] = useReducer((c) => c + 1, 0);
  useEffect(() => {
    if (!id) return undefined;
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      const left = recent.remaining(id);
      if (left > 0) timer = setTimeout(() => { force(); arm(); }, left + 20);
    };
    const onFlag = () => { force(); arm(); };
    let set = recentListeners.get(id);
    if (!set) recentListeners.set(id, (set = new Set()));
    set.add(onFlag);
    arm();
    return () => {
      clearTimeout(timer);
      set.delete(onFlag);
      if (!set.size) recentListeners.delete(id);
    };
  }, [id]);
  return recent.isRecent(id);
}

/** Local 'YYYY-MM-DD'; the component re-renders when the date changes (checked every minute). */
export function useToday() {
  const [today, setToday] = useState(todayISO);
  useEffect(() => {
    const t = setInterval(() => {
      const d = todayISO();
      setToday((cur) => (cur === d ? cur : d));
    }, 60000);
    return () => clearInterval(t);
  }, []);
  return today;
}

/** Test helper: reset the singleton (node tests only). */
export function __resetStoreForTests() {
  state = shellInitial(normalizeUi(null));
  listeners.clear(); txListeners.clear(); bootListeners.clear();
  ownCmds.clear(); recent.clear(); recentListeners.clear();
  for (const t of toastTimers.values()) clearTimeout(t);
  toastTimers.clear();
}
