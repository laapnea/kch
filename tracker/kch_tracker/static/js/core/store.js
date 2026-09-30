/**
 * store.js — the single app store + preact hooks (SPEC §9 "Store & actions contract").
 * State transitions are the PURE reducer (./reducer.js); this module only holds the state,
 * notifies subscribers and offers hooks. Never mutate state — dispatch actions (views: use
 * actions.js, which dispatches for you).
 *
 *   import { store, useStore, useTasks, useTask, useDicts, useMe, useConn, usePresence,
 *            useViewers, useConflicts, useToasts, useToday, onTx, onBootstrap,
 *            useRecentlyChanged, isRecentlyChanged } from '../core/store.js';
 *
 *   store.getState() → state (see reducer.js header for the shape)
 *   store.subscribe(fn) → unsubscribe        fn(state, prevState) after every state change
 *   store.dispatch(action)                   reducer actions (A.* from reducer.js)
 *
 * Hooks (re-render only when the selected value changes: Object.is, or shallow for arrays/objects):
 *   useStore(selector, equal?)   → selector(state)
 *   useTasks()                   → ALL visible tasks incl. archived (server snapshot + optimistic overlay +
 *                                  pending creates), sorted by rank; stable array identity while unchanged.
 *                                  Overlaid tasks carry `_optimistic: [fields]`, temp tasks `_pending: true`.
 *   useTask(id)                  → one visible task or null (temp ids follow idMap after the create resolves)
 *   useDicts()                   → {status:[],type:[],priority:[],person:[],stream:[]}
 *   useMe()                      → {name, is_admin, era} | null
 *   useConn()                    → {status:'online'|'connecting'|'offline', mode:'sse'|'poll', pending:number, lastSeq}
 *   usePresence()                → [{name, clients, viewing:[taskId…]}]  (who is online)
 *   useViewers(taskId, {excludeMe=true}) → presence entries of people viewing that task
 *   useConflicts()               → state.conflicts  [{id, cmdId, taskId, conflicts:[{field,yours,theirs,by,at}]}]
 *   useToasts()                  → state.toasts
 *   useToday()                   → 'YYYY-MM-DD' (local), re-renders after midnight
 *   useRecentlyChanged(id)       → true for FLASH_MS (2.5 s) after task `id` was changed by SOMEONE ELSE
 *                                  (a tx event not caused by a command of this tab) — row "flash" highlights.
 *
 * Event taps (not hooks):
 *   onTx(fn) → unsubscribe       fn(event, state) for every APPLIED tx event (SSE or polling), once per seq,
 *                                in seq order, after the state includes it. Used by the activity feed.
 *   onBootstrap(fn) → unsub      fn(state) after every BOOTSTRAP (initial load and each re-sync; events
 *                                between the old and new snapshot are NOT delivered through onTx).
 *   isRecentlyChanged(id)        → same as the hook, without subscribing.
 */
import { useState, useEffect, useRef, useReducer } from '../lib/h.js';
import { A, initialState, reduce, visibleTasks, visibleTask, selectConn } from './reducer.js';
import { todayISO } from './model.js';

export const FLASH_MS = 2500;

let state = initialState();
const listeners = new Set();
const txListeners = new Set();
const bootListeners = new Set();

// cmd_ids sent from THIS tab (so our own echoes do not flash)
const ownCmds = new Set();
const OWN_MAX = 1000;
function rememberOwn(id) {
  if (!id) return;
  ownCmds.add(id);
  if (ownCmds.size > OWN_MAX) ownCmds.delete(ownCmds.values().next().value);
}

// taskId → expiry (ms epoch) of the "recently changed by someone else" flag
const recent = new Map();
const recentListeners = new Map(); // taskId → Set(fn)

function markRecent(id) {
  if (!id) return;
  recent.set(id, Date.now() + FLASH_MS);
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
  const sorted = evs.filter((e) => e && Number.isFinite(Number(e.seq)))
    .slice().sort((a, b) => Number(a.seq) - Number(b.seq));
  for (const ev of sorted) {
    const s = Number(ev.seq);
    if (s > last) { out.push(ev); last = s; }
  }
  return out;
}

function isForeign(ev, meName) {
  if (ev.cmd_id && ownCmds.has(ev.cmd_id)) return false;
  if (ev.actor !== meName) return true;
  return !!ev.cmd_id; // my own command from another tab/device
}

function taskIdsOf(ev) {
  if (typeof ev.type !== 'string') return [];
  if (ev.type.startsWith('task.')) return [ev.entity_id || (ev.payload && ev.payload.task && ev.payload.task.id)].filter(Boolean);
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
    state = reduce(prev, action);
    if (applied && applied.length && state !== prev) {
      const meName = state.me && state.me.name;
      for (const ev of applied) if (isForeign(ev, meName)) for (const id of taskIdsOf(ev)) markRecent(id);
    }
    if (state !== prev) for (const fn of [...listeners]) safeCall(fn, state, prev);
    if (applied && applied.length && state !== prev) {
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

// ─── equality ────────────────────────────────────────────────────────────────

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

export function useTasks() { return useStore(visibleTasks, Object.is); }
export function useTask(id) { return useStore((s) => visibleTask(s, id), Object.is); }
export function useDicts() { return useStore((s) => s.dicts, Object.is); }
export function useMe() { return useStore((s) => s.me, Object.is); }
export function useConn() { return useStore(selectConn, Object.is); }
export function usePresence() { return useStore((s) => s.presence, Object.is); }
export function useConflicts() { return useStore((s) => s.conflicts, Object.is); }
export function useToasts() { return useStore((s) => s.toasts, Object.is); }

/** Presence entries of people currently viewing `taskId` (drawer open on it). */
export function viewersOf(s, taskId, { excludeMe = true } = {}) {
  if (!taskId) return [];
  const me = s.me && s.me.name;
  return (s.presence || []).filter((u) => Array.isArray(u.viewing) && u.viewing.includes(taskId) && (!excludeMe || u.name !== me));
}

export function useViewers(taskId, { excludeMe = true } = {}) {
  return useStore((s) => viewersOf(s, taskId, { excludeMe }), shallowEqual);
}

export function isRecentlyChanged(id) {
  const exp = recent.get(id);
  if (!exp) return false;
  if (exp <= Date.now()) { recent.delete(id); return false; }
  return true;
}

export function useRecentlyChanged(id) {
  const [, force] = useReducer((c) => c + 1, 0);
  useEffect(() => {
    if (!id) return undefined;
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      const exp = recent.get(id);
      if (exp && exp > Date.now()) timer = setTimeout(() => { force(); arm(); }, exp - Date.now() + 20);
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
  return isRecentlyChanged(id);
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
  state = initialState();
  listeners.clear(); txListeners.clear(); bootListeners.clear();
  ownCmds.clear(); recent.clear(); recentListeners.clear();
}
