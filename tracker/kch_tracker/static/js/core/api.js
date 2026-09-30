/**
 * api.js — fetch wrapper + the command OUTBOX (SPEC §4, §11). Relative URLs only ('api/...').
 * Importable in node: the outbox logic is a factory with injectable transport / timers / storage.
 *
 *   import { apiGet, apiPost, apiUpload, ApiError, sendCommand, outbox, getHistory, getEvents,
 *            getLoginOptions } from '../core/api.js';
 *
 *   apiGet(path, {timeout, signal, auth}) → Promise<json>
 *   apiPost(path, body, {timeout, signal, auth}) → Promise<json>   (Content-Type: application/json)
 *   apiUpload(path, blob, contentType, opts) → Promise<json>          (raw body, e.g. xlsx import)
 *       Throw ApiError {status, code, message (RU), details, body}. status 0 = network failure /
 *       timeout (code 'network' | 'timeout' | 'aborted'). A 401 also flips store.auth to
 *       'unauthenticated' (the UI then shows the login screen) unless {auth:false}.
 *   getHistory(taskId) → Promise<{events:[…newest first]}>
 *   getEvents({since?, before?, limit?}) → Promise<{events, seq, resync}>
 *   getLoginOptions() → Promise<{people:[{value,color,era}], password_required, auth_header, cookie_login}>
 *
 *   sendCommand(cmd) → Promise<response>   queues cmd in the ordered outbox (state.pending, persisted to
 *       localStorage 'kch_outbox') and resolves with the server response {ok,result,seq,event,task,conflicts}
 *       once it is delivered (it stays pending while offline — never block the UI on it). Rejects with
 *       ApiError when the server refuses it for good (4xx except 401/408/429: the command is dropped, its
 *       optimistic state rolled back and ONE error toast shown by the outbox — callers must not toast
 *       again) or with code 'cancelled' (outbox cleared, e.g. logout; no toast).
 *       Callers must dispatch the optimistic action BEFORE calling it (actions.js does all of this).
 *   outbox.flush()  send now (also called on 'online', on SSE (re)connect and after every bootstrap)
 *   outbox.discard(cmdId) → bool   drop ONE queued command (rolled back; later edits rebased)
 *   outbox.clear()  logout: drop everything THIS tab queued (other tabs' persisted commands stay)
 *   outbox.info()   → {pending, inFlight, attempt, nextRetryAt, paused, lastError, persisted, owner, tabId, stuck, serverFails}
 *
 * Outbox rules: strictly ordered, one command in flight; retries keep the SAME cmd_id (the server
 * dedups → 'duplicate'); network errors / 408 / 429 / 5xx → stay queued, exponential backoff
 * 1 s → 30 s; after STUCK_ATTEMPTS server errors in a row on one command a sticky error toast offers
 * «Отменить изменение» (outbox.discard); 401 → pause (kept, sent after the next login of the SAME user;
 * a different user never sends them — restore() drops them); other 4xx → drop + rollback (CMD_FAILED) +
 * error toast, and the next queued edit of the same field is rebased on the refused one's `from`
 * (rebaseAfterDrop). A CAS conflict folds the later queued edits of the same fields into the one
 * conflict entry (coalesceAfterConflict: one dialog, «yours» = the latest value). The persisted outbox
 * survives reloads and is replayed after the next bootstrap (outbox.restore(me.name)); several tabs of
 * one browser share it: each tab holds a lease ('kch_outbox_lease', refreshed every 10 s, released on
 * pagehide) on its own commands, and commands nobody holds (a closed tab) are adopted by a live tab.
 */
import { store, S, pushToast, dismissToast } from './store.js';
import { A } from './reducer.js';
import { errorText, statusText, fieldLabel, truncate } from '../components/format.js';

export const OUTBOX_KEY = 'kch_outbox';
export const OUTBOX_OWNER_KEY = 'kch_outbox_owner';
export const OUTBOX_LEASE_KEY = 'kch_outbox_lease';   // {tabId: {ts, ids:[cmd_id…]}} — which live tab sends what
export const OUTBOX_TAB_KEY = 'kch_outbox_tab';       // sessionStorage: this tab's lease id
export const LEASE_TTL_MS = 30000;                    // a tab silent for longer is gone: its commands are adopted
export const LEASE_BEAT_MS = 10000;
export const STUCK_ATTEMPTS = 4;                      // server errors in a row on one command → tell the user
export const ORPHAN_GRACE_MS = 1500;                  // a command must look unleased this long before it is adopted
export const BACKOFF_MIN_MS = 1000;
export const BACKOFF_MAX_MS = 30000;
export const REQUEST_TIMEOUT_MS = 30000;
export const JSON_TYPE = 'application/json';

// ─── errors ──────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor({ status = 0, code = 'error', message = '', details = {}, body = null } = {}) {
    super(message || statusText(status));
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details && typeof details === 'object' ? details : {};
    this.body = body;
  }
}

// ─── pure helpers ────────────────────────────────────────────────────────────

/**
 * Retry delay for the n-th consecutive failure (n ≥ 1): 1 s, 2 s, 4 s, 8 s, 16 s, 30 s, 30 s …
 * `jitter` (0..1) spreads it by ±jitter·delay using `random()`.
 */
export function backoffDelay(attempt, { min = BACKOFF_MIN_MS, max = BACKOFF_MAX_MS, jitter = 0, random = Math.random } = {}) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const base = Math.min(max, min * 2 ** Math.min(n - 1, 30));
  if (!jitter) return base;
  const spread = base * jitter * (random() * 2 - 1);
  return Math.max(0, Math.min(max, Math.round(base + spread)));
}

/**
 * What the outbox does with a failed command, by HTTP status (0 = network):
 * 'ok' (2xx), 'auth' (401: pause), 'retry' (0, 408, 429, 5xx), 'drop' (other 4xx).
 */
export function classifyStatus(status) {
  const s = Number(status) || 0;
  if (s >= 200 && s < 300) return 'ok';
  if (s === 401) return 'auth';
  if (s === 0 || s === 408 || s === 429 || s >= 500) return 'retry';
  return 'drop';
}

/** Merge this tab's pending commands with other tabs' persisted ones (theirs first, no dup ids). */
export function mergeOutbox(stored, pending, mine) {
  const pend = Array.isArray(pending) ? pending.filter((c) => c && c.cmd_id) : [];
  const ids = new Set(pend.map((c) => c.cmd_id));
  const others = (Array.isArray(stored) ? stored : [])
    .filter((c) => c && typeof c === 'object' && c.cmd_id && !ids.has(c.cmd_id) && !(mine && mine.has(c.cmd_id)));
  return [...others, ...pend];
}

// ─── fetch wrapper ───────────────────────────────────────────────────────────

let unauthorizedHandler = () => {
  if (store.getState().auth !== 'unauthenticated') store.dispatch({ type: S.AUTH, auth: 'unauthenticated' });
};
/** Override what a 401 does (default: store.auth = 'unauthenticated'). */
export function setUnauthorizedHandler(fn) { unauthorizedHandler = fn; }

async function readBody(res) {
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (type.includes('json')) {
    try { return await res.json(); } catch (e) { return null; }
  }
  try { await res.text(); } catch (e) { /* ignore */ }
  return null;
}

/**
 * Low-level request. opts: {body (JSON-serialized), raw (Blob/ArrayBuffer), contentType, timeout,
 * signal, auth=true, keepalive}.
 */
export async function request(method, path, opts = {}) {
  const { body, raw, contentType, timeout = REQUEST_TIMEOUT_MS, signal, auth = true, keepalive = false } = opts;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;
  const timer = ctrl && timeout > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout) : null;
  const onAbort = () => ctrl && ctrl.abort();
  if (signal) {
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
  }
  const headers = { Accept: JSON_TYPE };
  const init = { method, headers, credentials: 'same-origin', cache: 'no-store', keepalive };
  if (ctrl) init.signal = ctrl.signal;
  if (raw !== undefined) {
    headers['Content-Type'] = contentType || 'application/octet-stream';
    init.body = raw;
  } else if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = JSON_TYPE;
    init.body = JSON.stringify(body === undefined ? {} : body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    const aborted = !timedOut && signal && signal.aborted;
    throw new ApiError({
      status: 0,
      code: timedOut ? 'timeout' : (aborted ? 'aborted' : 'network'),
      message: timedOut ? 'Сервер не ответил вовремя' : (aborted ? 'Запрос отменён' : 'Нет связи с сервером'),
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  const data = await readBody(res);
  if (!res.ok) {
    const b = data && typeof data === 'object' ? data : {};
    const err = new ApiError({
      status: res.status,
      code: typeof b.error === 'string' ? b.error : `http_${res.status}`,
      message: typeof b.message === 'string' && b.message ? b.message : statusText(res.status),
      details: b.details,
      body: data,
    });
    if (res.status === 401 && auth) {
      try { unauthorizedHandler(err); } catch (e) { /* ignore */ }
    }
    throw err;
  }
  return data;
}

export function apiGet(path, opts = {}) { return request('GET', path, opts); }
export function apiPost(path, body, opts = {}) { return request('POST', path, { ...opts, body }); }
export function apiUpload(path, blob, contentType, opts = {}) {
  return request('POST', path, { ...opts, raw: blob, contentType, timeout: opts.timeout ?? 120000 });
}

export function getHistory(taskId) {
  return apiGet(`api/tasks/${encodeURIComponent(taskId)}/history`);
}

export function getEvents({ since, before, limit } = {}) {
  const q = new URLSearchParams();
  if (before != null) q.set('before', String(before));
  else if (since != null) q.set('since', String(since));
  if (limit != null) q.set('limit', String(limit));
  const qs = q.toString();
  return apiGet('api/events' + (qs ? '?' + qs : ''));
}

export function getLoginOptions() { return apiGet('api/login-options', { auth: false }); }

// ─── outbox ──────────────────────────────────────────────────────────────────

function defaultStorage() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch (e) { /* blocked */ }
  return null;
}

function randomTabId() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().replace(/-/g, '').slice(0, 16);
  let s = '';
  for (let i = 0; i < 16; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

/** Per-tab id of the outbox lease (sessionStorage: a reloaded tab keeps its id and its commands). */
function sessionTabId() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const v = sessionStorage.getItem(OUTBOX_TAB_KEY);
      if (v && /^[a-z0-9]{8,32}$/i.test(v)) return v;
      const id = randomTabId();
      sessionStorage.setItem(OUTBOX_TAB_KEY, id);
      return id;
    }
  } catch (e) { /* blocked */ }
  return randomTabId();
}

const sameValue = (a, b) => (a ?? null) === (b ?? null);

/**
 * After the task.update `failed` was refused (dropped): the NEXT queued task.update of the same task
 * that touches a field of it chained its `from` on the refused value (reducer.buildUpdateCommand), which
 * the server never had → it would conflict with ourselves. Put the refused command's own `from` back.
 * Pure. Returns a new list (only the rebased commands are new objects) or the same list.
 */
export function rebaseAfterDrop(pending, failed) {
  const list = Array.isArray(pending) ? pending : [];
  if (!failed || failed.type !== 'task.update' || !failed.changes || typeof failed.changes !== 'object') return list;
  const todo = new Map(Object.entries(failed.changes).filter(([, ch]) => ch && typeof ch === 'object'));
  let out = list;
  for (let i = 0; i < list.length && todo.size; i++) {
    const c = list[i];
    if (!c || c === failed || c.cmd_id === failed.cmd_id || c.type !== 'task.update' || c.task_id !== failed.task_id
      || !c.changes || typeof c.changes !== 'object') continue;
    let changes = null;
    for (const [f, ch] of [...todo]) {
      const next = c.changes[f];
      if (!next || typeof next !== 'object') continue;
      todo.delete(f); // only the first later edit of a field chains on the refused one
      if (sameValue(next.from, ch.to)) {
        if (!changes) changes = { ...c.changes };
        changes[f] = { ...next, from: ch.from ?? null };
      }
    }
    if (changes) {
      if (out === list) out = list.slice();
      out[i] = { ...c, changes };
    }
  }
  return out;
}

/**
 * `cmd` (a task.update) lost a CAS conflict on `fields`. Every LATER queued, non-force task.update of the
 * same task that changes one of those fields chained its `from` on our losing value, so it would conflict
 * too (one dialog per edit, the first one holding the oldest value). Remove those fields from them — the
 * conflict entry takes their last value as «yours» instead. Pure.
 * Returns null (nothing to do) or {pending, dropOverlay:[{taskId, field, cmdId}], latest:{field: to}, removed:[cmd]}.
 */
export function coalesceAfterConflict(pending, cmd, fields) {
  const list = Array.isArray(pending) ? pending : [];
  const set = new Set((fields || []).filter(Boolean));
  if (!cmd || cmd.type !== 'task.update' || !set.size) return null;
  const out = [];
  const dropOverlay = [];
  const latest = {};
  const removed = [];
  let changed = false;
  for (const c of list) {
    if (c && c.cmd_id !== cmd.cmd_id && c.type === 'task.update' && c.task_id === cmd.task_id && !c.force
      && c.changes && typeof c.changes === 'object') {
      const hit = Object.keys(c.changes).filter((f) => set.has(f));
      if (hit.length) {
        changed = true;
        const changes = { ...c.changes };
        for (const f of hit) {
          latest[f] = changes[f] && typeof changes[f] === 'object' ? changes[f].to ?? null : null;
          delete changes[f];
          dropOverlay.push({ taskId: c.task_id, field: f, cmdId: c.cmd_id });
        }
        if (Object.keys(changes).length) out.push({ ...c, changes });
        else removed.push(c);
        continue;
      }
    }
    out.push(c);
  }
  return changed ? { pending: out, dropOverlay, latest, removed } : null;
}

/** Live lease ids of OTHER tabs (cmd_ids they are responsible for), from the lease map. Pure. */
export function liveLeaseIds(lease, { tabId = null, now = Date.now(), ttl = LEASE_TTL_MS } = {}) {
  const live = new Set();
  if (!lease || typeof lease !== 'object') return live;
  for (const [id, v] of Object.entries(lease)) {
    if (id === tabId || !v || typeof v !== 'object' || !Array.isArray(v.ids)) continue;
    if (typeof v.ts === 'number' && now - v.ts <= ttl) for (const c of v.ids) live.add(c);
  }
  return live;
}

/**
 * Outbox factory (the app uses the `outbox` singleton below; tests inject fakes).
 * deps: {getState, dispatch, post(cmd) → Promise<response> (throws {status}), storage?, key?, ownerKey?,
 *        leaseKey?, tabId?, setTimer?, clearTimer?, setBeat?, clearBeat?, now?, backoff?(attempt),
 *        stuckAttempts? (4), leaseTtl?, leaseBeat?, orphanGrace?, isHealthy?() (stuck reports only while true),
 *        onDrop?(err, cmd), onAuth?(err, cmd), onRetry?(err, cmd, attempt, delay), onSent?(response, cmd),
 *        onStuck?(err, cmd, failures), onRecovered?(cmd), onAdopt?(cmds)}
 * `dispatch` must understand store.S.PENDING_REWRITE (store.shellReduce) besides the reducer actions.
 */
export function createOutbox(deps) {
  const {
    getState, dispatch, post,
    storage = null, key = OUTBOX_KEY, ownerKey = OUTBOX_OWNER_KEY, leaseKey = OUTBOX_LEASE_KEY,
    tabId = randomTabId(),
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t),
    setBeat = (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
    clearBeat = (t) => clearInterval(t),
    now = () => Date.now(), backoff = (n) => backoffDelay(n, { jitter: 0.1 }),
    stuckAttempts = STUCK_ATTEMPTS, leaseTtl = LEASE_TTL_MS, leaseBeat = LEASE_BEAT_MS, orphanGrace = ORPHAN_GRACE_MS,
    onDrop = null, onAuth = null, onRetry = null, onSent = null, onStuck = null, onRecovered = null, onAdopt = null,
    isHealthy = () => true,
  } = deps;

  const waiters = new Map(); // cmd_id → {resolve, reject}
  const mine = new Set();    // cmd_ids this tab owns (queued here or adopted)
  let attempt = 0;
  let timer = null;
  let beatTimer = null;
  let nextRetryAt = null;
  let running = null;
  let rerun = false;
  let inFlight = null;
  let paused = false;
  let lastError = null;
  let persistOn = false;
  let owner = null;
  let lastPending = null;
  let failCmd = null;        // cmd_id the server-side failure counter belongs to
  let serverFails = 0;       // consecutive 5xx / 408 / 429 / timeouts of failCmd
  let stuck = null;          // cmd_id reported through onStuck (once)
  let discardReq = null;     // cmd_id to drop when its in-flight attempt fails (discard() during a request)
  const orphanSeen = new Map(); // cmd_id → when it was first seen without a live lease
  let orphanTimer = null;

  // ── storage ──
  function readStored() {
    if (!storage) return [];
    try {
      const v = JSON.parse(storage.getItem(key) || '[]');
      return Array.isArray(v) ? v.filter((c) => c && typeof c === 'object' && c.cmd_id) : [];
    } catch (e) { return []; }
  }

  function readOwner() {
    try { return storage ? storage.getItem(ownerKey) : null; } catch (e) { return null; }
  }

  function write(list) {
    if (!storage) return;
    try {
      if (list.length) {
        storage.setItem(key, JSON.stringify(list));
        if (owner) storage.setItem(ownerKey, owner);
      } else {
        storage.removeItem(key);
        storage.removeItem(ownerKey);
      }
    } catch (e) { /* quota / private mode: the in-memory outbox still works */ }
  }

  function readLease() {
    if (!storage) return {};
    try {
      const v = JSON.parse(storage.getItem(leaseKey) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) { return {}; }
  }

  /** This tab's lease: "I am alive and responsible for these cmd_ids" (refreshed by the beat). */
  function writeLease(ids) {
    if (!storage) return;
    try {
      const m = readLease();
      const t = now();
      for (const [k, v] of Object.entries(m)) {
        if (!v || typeof v.ts !== 'number' || t - v.ts > leaseTtl * 4) delete m[k]; // long dead tabs
      }
      if (ids.length) m[tabId] = { ts: t, ids };
      else delete m[tabId];
      if (Object.keys(m).length) storage.setItem(leaseKey, JSON.stringify(m));
      else storage.removeItem(leaseKey);
    } catch (e) { /* ignore */ }
  }

  function ownIds() { return getState().pending.map((c) => c && c.cmd_id).filter(Boolean); }

  function persist() {
    const pending = getState().pending;
    lastPending = pending;
    for (const c of pending) if (c && c.cmd_id) mine.add(c.cmd_id);
    if (!persistOn) return;
    // the lease FIRST: another tab handling the 'storage' event of the outbox key must already see
    // that these commands are held by a live tab (events arrive in write order)
    writeLease(ownIds());
    write(mergeOutbox(readStored(), pending, mine));
  }

  function startBeat() {
    if (beatTimer || !storage) return;
    beatTimer = setBeat(() => {
      if (!persistOn) return;
      if (getState().pending.length) writeLease(ownIds());
      adoptOrphans();
    }, leaseBeat);
  }

  function stopBeat() {
    if (beatTimer) { clearBeat(beatTimer); beatTimer = null; }
  }

  /**
   * Commands in the shared storage that no live tab is responsible for (a closed / crashed tab of the
   * same user) are adopted and sent by this tab — after they looked unleased for `orphanGrace` (another
   * tab's storage writes may reach us one by one). A lease that merely went stale (a throttled background
   * tab) at worst makes two tabs send the same command — the server dedups by cmd_id.
   */
  function adoptOrphans() {
    if (!storage || !persistOn || paused || !owner) { orphanSeen.clear(); return 0; }
    const storedOwner = readOwner();
    if (storedOwner && storedOwner !== owner) { orphanSeen.clear(); return 0; }
    const stored = readStored();
    const live = liveLeaseIds(readLease(), { tabId, now: now(), ttl: leaseTtl });
    const cur = getState().pending;
    const have = new Set(cur.map((c) => c && c.cmd_id));
    const cands = stored.filter((c) => !have.has(c.cmd_id) && !live.has(c.cmd_id) && !mine.has(c.cmd_id));
    const candIds = new Set(cands.map((c) => c.cmd_id));
    for (const id of [...orphanSeen.keys()]) if (!candIds.has(id)) orphanSeen.delete(id);
    const t = now();
    const orphans = [];
    for (const c of cands) {
      if (!orphanSeen.has(c.cmd_id)) orphanSeen.set(c.cmd_id, t);
      if (t - orphanSeen.get(c.cmd_id) >= orphanGrace) orphans.push(c);
    }
    if (orphans.length < cands.length && !orphanTimer) {
      orphanTimer = setTimer(() => { orphanTimer = null; adoptOrphans(); }, orphanGrace);
    }
    if (!orphans.length) return 0;
    for (const c of orphans) { mine.add(c.cmd_id); orphanSeen.delete(c.cmd_id); }
    dispatch({ type: A.PENDING_SET, cmds: [...cur, ...orphans] });
    persist();
    if (onAdopt) onAdopt(orphans);
    kick();
    return orphans.length;
  }

  // ── bookkeeping ──
  function settle(cmdId, ok, value) {
    const w = waiters.get(cmdId);
    if (!w) return;
    waiters.delete(cmdId);
    if (ok) w.resolve(value); else w.reject(value);
  }

  function schedule(delay) {
    if (timer) clearTimer(timer);
    nextRetryAt = now() + delay;
    timer = setTimer(() => { timer = null; nextRetryAt = null; kick(); }, delay);
  }

  function cancelWait() {
    if (timer) { clearTimer(timer); timer = null; nextRetryAt = null; }
  }

  function clearStuck(cmd) {
    if (stuck && cmd && stuck === cmd.cmd_id) {
      stuck = null;
      if (onRecovered) onRecovered(cmd);
    }
    if (cmd && failCmd === cmd.cmd_id) { failCmd = null; serverFails = 0; }
  }

  /** Remove one command for good: roll back its optimistic state, rebase what chained on it. */
  function dropCmd(cmd, err) {
    dispatch({ type: A.CMD_FAILED, cmdId: cmd.cmd_id, cmd });
    const cur = getState().pending;
    const rebased = rebaseAfterDrop(cur, cmd);
    if (rebased !== cur) dispatch({ type: S.PENDING_REWRITE, pending: rebased });
    clearStuck(cmd);
    settle(cmd.cmd_id, false, err);
  }

  /** A conflict was recorded for `cmd`: fold the later edits of the same fields into ONE entry. */
  function absorbConflicts(cmd, resp) {
    if (!cmd || cmd.type !== 'task.update') return;
    const fields = resp.conflicts.map((c) => c && c.field).filter(Boolean);
    const r = coalesceAfterConflict(getState().pending, cmd, fields);
    if (!r) return;
    dispatch({ type: S.PENDING_REWRITE, pending: r.pending, dropOverlay: r.dropOverlay });
    const entry = getState().conflicts.find((e) => e.id === cmd.cmd_id);
    if (entry) {
      const list = [];
      for (const c of entry.conflicts) {
        if (!Object.prototype.hasOwnProperty.call(r.latest, c.field)) { list.push(c); continue; }
        const yours = r.latest[c.field];
        if (sameValue(yours, c.theirs)) continue; // we ended up where they are: nothing to decide
        list.push({ ...c, yours });
      }
      if (list.length) dispatch({ type: A.CONFLICT_ADD, conflict: { ...entry, conflicts: list } });
      else dispatch({ type: A.CONFLICT_RESOLVE, id: entry.id });
    }
    for (const c of r.removed) {
      settle(c.cmd_id, true, { ok: true, result: 'conflict', seq: null, event: null, task: resp.task || null, conflicts: resp.conflicts, coalesced: true });
    }
  }

  function dropAllInMemory() {
    // CMD_FAILED per command: removes it from state.pending AND rolls back its overlay / temp task
    for (const c of getState().pending.slice()) if (c && c.cmd_id) dispatch({ type: A.CMD_FAILED, cmdId: c.cmd_id });
    for (const id of [...waiters.keys()]) settle(id, false, new ApiError({ status: 0, code: 'cancelled', message: 'Отменено' }));
    mine.clear();
    attempt = 0;
    failCmd = null;
    serverFails = 0;
    stuck = null;
    cancelWait();
    lastPending = getState().pending;
  }

  // ── the send loop ──
  async function loop() {
    for (;;) {
      if (paused) return;
      const cmd = getState().pending[0];
      if (!cmd) { attempt = 0; return; }
      inFlight = cmd.cmd_id;
      let resp;
      try {
        resp = await post(cmd);
      } catch (err) {
        inFlight = null;
        const status = err && typeof err.status === 'number' ? err.status : 0;
        const kind = classifyStatus(status);
        lastError = err;
        if (kind === 'auth') {
          paused = true;
          if (onAuth) onAuth(err, cmd);
          return;
        }
        if ((kind === 'retry' || kind === 'ok') && discardReq === cmd.cmd_id) {
          // the user discarded it while this attempt was on the wire: drop it now
          discardReq = null;
          attempt = 0;
          dropCmd(cmd, new ApiError({ status: 0, code: 'cancelled', message: 'Изменение отменено' }));
          if (getState().pending[0] === cmd) return; // defensive: never spin
          continue;
        }
        if (kind === 'retry' || kind === 'ok') {
          attempt += 1;
          // the server answers but keeps failing on THIS command (a bug for this payload, a proxy rule…):
          // tell the user once, with a way to drop it — plain offline (status 0) stays silent
          const serverSide = status !== 0 || (err && err.code === 'timeout');
          if (failCmd !== cmd.cmd_id) { failCmd = cmd.cmd_id; serverFails = 0; }
          if (serverSide) serverFails += 1;
          // … but only while the rest of the connection is fine (a server restart / outage fails everything
          // at once and is shown by the connection line, not as «this change cannot be saved»)
          if (serverSide && serverFails >= stuckAttempts && stuck !== cmd.cmd_id && isHealthy()) {
            stuck = cmd.cmd_id;
            if (onStuck) onStuck(err, cmd, serverFails);
          }
          const delay = backoff(attempt);
          schedule(delay);
          if (onRetry) onRetry(err, cmd, attempt, delay);
          return;
        }
        // permanent refusal: roll back and go on with the rest
        dropCmd(cmd, err);
        if (onDrop) onDrop(err, cmd);
        if (getState().pending[0] === cmd) return; // defensive: never spin
        continue;
      }
      inFlight = null;
      attempt = 0;
      lastError = null;
      if (discardReq === cmd.cmd_id) discardReq = null; // delivered after all
      clearStuck(cmd);
      dispatch({ type: A.CMD_RESULT, cmdId: cmd.cmd_id, response: resp, cmd, at: new Date(now()).toISOString() });
      if (resp && Array.isArray(resp.conflicts) && resp.conflicts.length) absorbConflicts(cmd, resp);
      settle(cmd.cmd_id, true, resp);
      if (onSent) onSent(resp, cmd);
      if (getState().pending[0] === cmd) return; // defensive: never spin
    }
  }

  function kick() {
    cancelWait();
    if (running) { rerun = true; return running; }
    running = (async () => {
      try {
        do { rerun = false; await loop(); } while (rerun && !paused && !timer);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    /** Queue + send. Resolves with the server response; rejects with ApiError (dropped / cancelled). */
    send(cmd) {
      if (!cmd || !cmd.cmd_id) return Promise.reject(new ApiError({ status: 400, code: 'malformed', message: 'Некорректная команда' }));
      mine.add(cmd.cmd_id);
      const p = new Promise((resolve, reject) => {
        const prev = waiters.get(cmd.cmd_id);
        waiters.set(cmd.cmd_id, prev ? {
          resolve: (v) => { prev.resolve(v); resolve(v); },
          reject: (e) => { prev.reject(e); reject(e); },
        } : { resolve, reject });
      });
      dispatch({ type: A.CMD_QUEUED, cmd });
      if (getState().pending !== lastPending) persist();
      kick();
      return p;
    },
    /** Send now (cancels a backoff wait; adopts orphaned commands of closed tabs). */
    flush() {
      if (paused) return Promise.resolve();
      adoptOrphans();
      return kick();
    },
    /**
     * After (re)login + bootstrap: adopt the persisted outbox of `ownerName` (another user's is
     * discarded — and so are commands still queued IN MEMORY for a previous user of this tab: they must
     * never be sent under the new user's cookie), start persisting, unpause. Commands leased by another
     * live tab stay with it. Returns {restored, discarded}.
     */
    restore(ownerName) {
      const next = ownerName || null;
      let discarded = 0;
      if (owner && next && owner !== next) {
        discarded += getState().pending.length;
        dropAllInMemory();
      }
      owner = next;
      persistOn = true;
      paused = false;
      startBeat();
      const stored = readStored();
      const storedOwner = readOwner();
      if (stored.length && storedOwner && next && storedOwner !== next) {
        writeLease(ownIds());
        write(getState().pending.slice());
        return { restored: 0, discarded: discarded + stored.length };
      }
      const live = liveLeaseIds(readLease(), { tabId, now: now(), ttl: leaseTtl });
      const cur = getState().pending;
      const ids = new Set(cur.map((c) => c && c.cmd_id));
      const add = stored.filter((c) => !ids.has(c.cmd_id) && !live.has(c.cmd_id));
      for (const c of add) mine.add(c.cmd_id);
      if (add.length) dispatch({ type: A.PENDING_SET, cmds: [...add, ...cur] });
      persist();
      return { restored: add.length, discarded };
    },
    /** Call on every store change (the singleton subscribes itself). */
    onState(s) { if (s.pending !== lastPending) persist(); },
    /** A 'storage' event of another tab: its outbox / lease changed → maybe adopt orphans. */
    onStorage(k) { if (k === key || k === leaseKey || k === null) adoptOrphans(); },
    /** This tab goes away (pagehide): give up the lease so other tabs adopt what is still queued. */
    release() { if (storage && persistOn) writeLease([]); },
    /** Stop sending (e.g. 401 / logout); queued commands are kept. */
    pause() { paused = true; cancelWait(); },
    resume() { paused = false; return kick(); },
    /**
     * Drop ONE queued command for good (e.g. one the server keeps failing on): rolled back, its promise
     * rejects with code 'cancelled', later edits chained on it are rebased. While it is on the wire it is
     * dropped when that attempt fails (a success still applies). false if unknown.
     */
    discard(cmdId) {
      const cmd = getState().pending.find((c) => c && c.cmd_id === cmdId);
      if (!cmd) return false;
      if (inFlight === cmdId) { discardReq = cmdId; return true; } // dropped if this attempt fails too
      const head = getState().pending[0] === cmd;
      dropCmd(cmd, new ApiError({ status: 0, code: 'cancelled', message: 'Изменение отменено' }));
      if (head) { attempt = 0; lastError = null; if (!paused) kick(); }
      return true;
    },
    /**
     * Forget everything THIS TAB queued (logout): pending promises reject with code 'cancelled', the
     * optimistic state is rolled back. Other tabs' persisted commands stay in the shared storage.
     */
    clear() {
      const ids = new Set(mine);
      dropAllInMemory();
      if (storage) {
        const rest = readStored().filter((c) => !ids.has(c.cmd_id));
        write(rest);
        writeLease([]);
      }
    },
    info() {
      return {
        pending: getState().pending.length, inFlight, attempt, nextRetryAt, paused,
        lastError: lastError ? { status: lastError.status, code: lastError.code, message: lastError.message } : null,
        persisted: readStored().length, owner, tabId, stuck, serverFails,
      };
    },
    get running() { return !!running; },
  };
}

/** «T-12 · Статус, Прогресс» — what a queued command changes (toasts). */
export function describeCommand(cmd) {
  if (!cmd || typeof cmd !== 'object') return '';
  switch (cmd.type) {
    case 'task.update': {
      const fields = Object.keys(cmd.changes || {}).map((f) => fieldLabel(f)).join(', ');
      return [cmd.task_id, fields].filter(Boolean).join(' · ');
    }
    case 'task.create': return `новая задача «${truncate((cmd.data && cmd.data.title) || '', 40)}»`;
    case 'task.delete': return `удаление ${cmd.task_id || ''}`.trim();
    case 'person.prefs': return 'эпоха профиля';
    default: return cmd.kind ? `справочник «${cmd.kind}»` : '';
  }
}

/** Toast prefix for a command the server refused (the outbox is the ONLY place that toasts it). */
export function commandErrorPrefix(cmd) {
  switch (cmd && cmd.type) {
    case 'task.create': return 'Задача не создана';
    case 'task.delete': return 'Задача не удалена';
    case 'dict.rename': return 'Не удалось переименовать';
    case 'dict.reorder': return 'Порядок не сохранён';
    case 'dict.delete': return 'Значение не удалено';
    case 'dict.upsert': return 'Справочник не изменён';
    case 'person.prefs': return 'Эпоха не сохранена';
    default: return 'Изменение не сохранено';
  }
}

function postCommand(cmd) {
  return apiPost('api/commands', cmd, { timeout: REQUEST_TIMEOUT_MS });
}

/** Toast id of the «this change cannot be saved» notice of one command. */
export function stuckToastId(cmdId) { return 'kch-stuck-' + cmdId; }

/** The app's outbox (singleton, bound to the store and localStorage). */
export const outbox = createOutbox({
  getState: () => store.getState(),
  dispatch: (a) => store.dispatch(a),
  post: postCommand,
  storage: defaultStorage(),
  tabId: sessionTabId(),
  onDrop(err, cmd) {
    if (err && err.code === 'cancelled') return;
    pushToast(`${commandErrorPrefix(cmd)}: ${errorText(err)}`, { kind: 'error' });
  },
  onStuck(err, cmd) {
    const what = describeCommand(cmd);
    pushToast(`Не удаётся сохранить изменение${what ? ' (' + what + ')' : ''}: ${errorText(err)}. Остальные изменения ждут своей очереди.`, {
      id: stuckToastId(cmd.cmd_id), kind: 'error', timeout: 0,
      action: { label: 'Отменить изменение', onClick: () => outbox.discard(cmd.cmd_id) },
    });
  },
  onRecovered(cmd) { dismissToast(stuckToastId(cmd.cmd_id)); },
  isHealthy: () => store.getState().conn.status === 'online',
});
store.subscribe((s) => outbox.onState(s));
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // other tabs of this browser share the persisted outbox: adopt what a closed tab left behind
  window.addEventListener('storage', (e) => { if (store.getState().auth === 'authenticated') outbox.onStorage(e.key); });
  window.addEventListener('pagehide', () => outbox.release());
}

/** Queue a command in the outbox (see header). */
export function sendCommand(cmd) { return outbox.send(cmd); }
export function flushOutbox() { return outbox.flush(); }
