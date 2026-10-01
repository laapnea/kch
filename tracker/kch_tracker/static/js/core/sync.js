/**
 * sync.js — session lifecycle + real-time sync (SPEC §5, §11): EventSource with fallback polling,
 * re-bootstrap on resync / import, presence heartbeat. Importable in node (browser APIs are only
 * touched inside the functions below); the pure decision helpers are node-tested.
 *
 *   import { startSession, stopSession, sync, setViewing, bootstrap } from '../core/sync.js';
 *
 *   startSession() → Promise<boolean>
 *       GET api/me (401 → store.auth = 'unauthenticated', resolves false) → GET api/bootstrap → BOOTSTRAP
 *       → restore + flush the persisted outbox → open the stream → presence heartbeat → store.boot.phase
 *       = 'ready', auth = 'authenticated'. Network errors / 5xx are retried with backoff (1 s → 30 s) while
 *       store.boot = {phase:'offline', message, attempt}. Idempotent while a session is running.
 *       Offline start: when api/me / api/bootstrap fail (or do not answer within SNAPSHOT_GRACE_MS), the data this
 *       device saved last (core/snapshot.js, IndexedDB) is shown at once — BOOTSTRAP from the copy, auth
 *       'authenticated', conn 'offline', the persisted outbox restored on top; markSnapshotShown() drives the
 *       offline banner. The retries go on; the first live bootstrap replaces the copy (overlay & outbox kept).
 *   stopSession({clearOutbox=false, leave=true}) — closes the stream, stops timers, pauses the outbox.
 *       Called automatically when store.auth becomes 'unauthenticated' (the outbox is kept for the
 *       next login of the same user).
 *   setViewing(taskId|null)  — presence "viewing" (router ?task= is wired to it by main.js).
 *   bootstrap() → Promise<data>  GET api/bootstrap + dispatch BOOTSTRAP (+ outbox flush).
 *   retryNow() — cut the boot / resync backoff wait short and reconnect a dead stream («Повторить»).
 *   sync.resync({hard}) / sync.reconnect() / sync.info() / sync.clientId (see the `sync` object).
 *
 * Stream: EventSource('api/stream?since=<seq>&client_id=<id>'), named events hello / tx / presence /
 * resync / logout (this cookie was logged out → login screen at once, outbox kept). tx frames are
 * coalesced into one TX_BATCH per ~16 ms. broadcastAuth('login'|'logout', name)
 * tells the other tabs of the browser (localStorage 'kch_auth_event'): a logout — or a login as someone
 * else — elsewhere stops this tab's session (login screen); a login of the same person restarts it. Connection state in the store:
 * conn = {status:'online'|'connecting'|'offline', mode:'sse'|'polling'}. Reconnects are driven here
 * (not by the browser): after an error the stream is re-opened with since=<last applied seq> (the
 * server treats it exactly like Last-Event-ID) after 1 s, 2 s, 4 s …; 3 failures within 60 s (or no
 * `hello` within 10 s) → polling `api/events?since=` every 3 s + an SSE retry every 60 s (and at once
 * when polling recovers after an outage). `resync` frame / events.resync / import.done (state.needsResync)
 * → re-bootstrap keeping overlay & outbox; a server whose seq went BACK (restored backup) → hard resync
 * (RESET + BOOTSTRAP + re-queue the outbox). 'online' / visible tab / pageshow → reconnect at once
 * if the stream is dead; 'offline' → status offline. Presence: POST api/presence every 30 s and on
 * setViewing(); {leave:true} (keepalive) on pagehide.
 */
import { store, S, setUi } from './store.js';
import { A } from './reducer.js';
import { apiGet, apiPost, outbox, backoffDelay, JSON_TYPE } from './api.js';
import { snapshots, snapshotBootData, markSnapshotShown } from './snapshot.js';

export const POLL_INTERVAL_MS = 3000;
export const SSE_RETRY_WHILE_POLLING_MS = 60000;
export const FAILURE_WINDOW_MS = 60000;
export const FAILURES_TO_POLL = 3;
export const HELLO_TIMEOUT_MS = 10000;
export const HEARTBEAT_MS = 30000;
export const TX_BATCH_MS = 16;
export const EVENTS_PAGE = 1000;
export const CLIENT_ID_KEY = 'kch_client_id';
export const AUTH_EVENT_KEY = 'kch_auth_event';
/** A boot whose api/me + api/bootstrap has not answered for this long shows the device copy (snapshot.js). */
export const SNAPSHOT_GRACE_MS = 3000;

// ─── pure helpers ────────────────────────────────────────────────────────────

/** Failure timestamps after recording one at `now`, keeping only those inside the window. */
export function recordFailure(failures, now, windowMs = FAILURE_WINDOW_MS) {
  return [...(failures || []).filter((t) => now - t < windowMs), now];
}

/** Switch to polling? (≥ FAILURES_TO_POLL consecutive failures inside the window). */
export function shouldPoll(failures, now, { windowMs = FAILURE_WINDOW_MS, threshold = FAILURES_TO_POLL } = {}) {
  return (failures || []).filter((t) => now - t < windowMs).length >= threshold;
}

/** Delay before re-opening the stream after the n-th consecutive failure: 1 s, 2 s, 4 s … 30 s. */
export function sseRetryDelay(n) {
  return backoffDelay(n, { min: 1000, max: 30000 });
}

/** Stream URL for a resume point. */
export function streamUrl(since, clientId) {
  const q = new URLSearchParams();
  q.set('since', String(Math.max(0, Math.floor(Number(since) || 0))));
  if (clientId) q.set('client_id', clientId);
  return 'api/stream?' + q.toString();
}

// ─── environment ─────────────────────────────────────────────────────────────

const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';

function randomId() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().replace(/-/g, '');
  let s = '';
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

/** Per-tab id (sessionStorage survives reloads of the same tab). */
function loadClientId() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const v = sessionStorage.getItem(CLIENT_ID_KEY);
      if (v && /^[A-Za-z0-9_-]{8,64}$/.test(v)) return v;
      const id = randomId();
      sessionStorage.setItem(CLIENT_ID_KEY, id);
      return id;
    }
  } catch (e) { /* blocked */ }
  return randomId();
}

const getState = () => store.getState();
const dispatch = (a) => store.dispatch(a);
const now = () => Date.now();
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

// ─── internal state ──────────────────────────────────────────────────────────

const st = {
  clientId: null,
  gen: 0,             // session generation: async work of a stopped session is ignored
  active: false,      // a session is running (stream wanted)
  starting: null,     // promise of a startSession in progress
  es: null,
  esGotHello: false,
  helloTimer: null,
  reconnectTimer: null,
  failures: [],       // timestamps of consecutive SSE failures
  mode: 'sse',
  pollTimer: null,
  pollInFlight: false,
  pollFailures: 0,
  probeTimer: null,   // SSE retry while polling
  txBuf: [],
  txTimer: null,
  resyncing: null,
  resyncAgain: false,
  hardNext: false,
  reconnectAfterResync: false,
  viewing: null,
  heartbeatTimer: null,
  heartbeatRetry: null, // one delayed heartbeat after a 429
  hiddenAt: null,
  listenersOn: false,
  counters: { bootstraps: 0, resyncs: 0, hardResyncs: 0, sseOpens: 0, hellos: 0, polls: 0, errors: 0, logouts: 0, snapshots: 0 },
  lastHelloAt: null,
  lastEventAt: null,
  snapTimer: null,    // SNAPSHOT_GRACE_MS: show the device copy while the server does not answer
  snapTried: false,
  fromSnapshot: null, // user whose device copy is on screen (until the live bootstrap replaces it)
};

function clearTimer(name) {
  if (st[name]) { clearTimeout(st[name]); st[name] = null; }
}

function setConn(status, mode) {
  const c = getState().conn;
  const next = { status: status || c.status, mode: mode || c.mode };
  if (next.status !== c.status || next.mode !== c.mode) dispatch({ type: A.CONN, ...next });
}

// ─── tx batching ─────────────────────────────────────────────────────────────

function flushTx() {
  clearTimer('txTimer');
  if (!st.txBuf.length) return;
  const events = st.txBuf;
  st.txBuf = [];
  dispatch(events.length === 1 ? { type: A.TX, event: events[0] } : { type: A.TX_BATCH, events });
}

function queueTx(ev) {
  st.txBuf.push(ev);
  st.lastEventAt = now();
  if (!st.txTimer) st.txTimer = setTimeout(flushTx, TX_BATCH_MS);
}

// ─── EventSource ─────────────────────────────────────────────────────────────

function closeES() {
  clearTimer('helloTimer');
  if (st.es) {
    const es = st.es;
    st.es = null;
    es.onerror = null;
    try { es.close(); } catch (e) { /* ignore */ }
  }
}

function parse(e) {
  try { return JSON.parse(e.data); } catch (err) { return null; }
}

function openStream(opts = {}) {
  if (!st.active || typeof EventSource === 'undefined') return;
  clearTimer('reconnectTimer');
  closeES();
  flushTx();
  const gen = st.gen;
  const since = opts.since != null ? opts.since : getState().seq;
  let es;
  try {
    es = new EventSource(streamUrl(since, st.clientId));
  } catch (e) {
    onStreamFailure(false);
    return;
  }
  st.es = es;
  st.esGotHello = false;
  st.counters.sseOpens += 1;
  if (st.mode === 'sse' && !st.failures.length && getState().conn.status !== 'online') setConn(isOffline() ? 'offline' : 'connecting', 'sse');
  st.helloTimer = setTimeout(() => {
    if (st.es === es && !st.esGotHello) onStreamFailure(false); // proxy buffering / hanging stream
  }, HELLO_TIMEOUT_MS);

  es.addEventListener('hello', (e) => {
    if (st.es !== es || gen !== st.gen) return;
    clearTimer('helloTimer');
    const d = parse(e) || {};
    st.esGotHello = true;
    st.failures = [];
    st.lastHelloAt = now();
    st.counters.hellos += 1;
    if (Number.isFinite(Number(d.seq)) && Number(d.seq) < getState().seq) st.hardNext = true; // server went back
    if (st.mode === 'polling') stopPolling();
    st.mode = 'sse';
    setConn('online', 'sse');
    outbox.flush();
    sendHeartbeat(); // re-register "viewing" (the server forgets it on restart)
  });
  es.addEventListener('tx', (e) => {
    if (st.es !== es || gen !== st.gen) return;
    const ev = parse(e);
    if (ev && typeof ev === 'object') queueTx(ev);
  });
  es.addEventListener('presence', (e) => {
    if (st.es !== es || gen !== st.gen) return;
    const d = parse(e);
    if (d && Array.isArray(d.users)) dispatch({ type: A.PRESENCE, users: d.users });
  });
  es.addEventListener('logout', () => {
    // this session's cookie was logged out (another tab / window of this browser, POST api/logout):
    // straight to the login screen — no resync → bootstrap → 401 round trip; the `resync` that follows
    // on the same stream is ignored (the stream is closed here)
    if (st.es !== es || gen !== st.gen) return;
    onServerLogout();
  });
  es.addEventListener('resync', () => {
    if (st.es !== es || gen !== st.gen) return;
    closeES(); // the server closes the stream after `resync`; do not let it look like a failure
    flushTx();
    st.reconnectAfterResync = true;
    requireResync();
  });
  es.onerror = () => {
    if (st.es !== es || gen !== st.gen) return;
    const fatal = es.readyState === 2; // CLOSED: HTTP error (401/5xx/wrong type) — the browser gave up
    onStreamFailure(fatal);
  };
}

/**
 * SSE `logout`: the same as a logout broadcast by another tab — auth 'unauthenticated' (main.js unmounts the
 * app and shows the login screen, so no stale data stays visible), the session stops, buffered tx frames
 * are dropped; the outbox is paused and KEPT (sent after the next login of the same person).
 */
function onServerLogout() {
  closeES();
  clearTimer('txTimer');
  st.txBuf = [];
  st.counters.logouts += 1;
  if (getState().auth !== 'unauthenticated') dispatch({ type: S.AUTH, auth: 'unauthenticated' }); // the watcher stops the session
  if (st.active || st.starting) stopSession({ leave: false });
}

function onStreamFailure(fatal) {
  closeES();
  flushTx();
  if (!st.active) return;
  st.counters.errors += 1;
  const t = now();
  st.failures = recordFailure(st.failures, t);
  if (fatal) probeAuth(); // a 401 on the stream is invisible to EventSource
  if (st.mode === 'polling') {
    scheduleProbe(SSE_RETRY_WHILE_POLLING_MS);
    return;
  }
  if (isOffline()) {
    setConn('offline', 'sse');
    return; // 'online' event reconnects
  }
  if (shouldPoll(st.failures, t)) {
    startPolling();
    return;
  }
  setConn(st.failures.length >= 2 ? 'offline' : 'connecting', 'sse');
  clearTimer('reconnectTimer');
  st.reconnectTimer = setTimeout(() => { st.reconnectTimer = null; openStream(); }, sseRetryDelay(st.failures.length));
}

function probeAuth() {
  apiGet('api/me', { timeout: 10000 }).catch(() => { /* 401 handled by api.js; others: stay on retry */ });
}

// ─── polling fallback ────────────────────────────────────────────────────────

function startPolling() {
  if (!st.active) return;
  st.mode = 'polling';
  setConn(getState().conn.status === 'online' ? 'online' : 'connecting', 'polling');
  clearTimer('reconnectTimer');
  closeES();
  poll();
  scheduleProbe(SSE_RETRY_WHILE_POLLING_MS);
}

function stopPolling() {
  clearTimer('pollTimer');
  clearTimer('probeTimer');
  st.pollFailures = 0;
}

function scheduleProbe(ms) {
  clearTimer('probeTimer');
  if (!st.active || st.mode !== 'polling') return;
  st.probeTimer = setTimeout(() => { st.probeTimer = null; if (st.mode === 'polling') openStream(); }, ms);
}

function schedulePoll(ms) {
  clearTimer('pollTimer');
  if (!st.active || st.mode !== 'polling') return;
  st.pollTimer = setTimeout(() => { st.pollTimer = null; poll(); }, ms);
}

async function poll() {
  if (!st.active || st.mode !== 'polling' || st.pollInFlight) return;
  if (isOffline()) { setConn('offline', 'polling'); schedulePoll(POLL_INTERVAL_MS); return; }
  st.pollInFlight = true;
  const gen = st.gen;
  let again = false;
  try {
    flushTx();
    const since = getState().seq;
    const r = await apiGet(`api/events?since=${since}&limit=${EVENTS_PAGE}`, { timeout: 15000 });
    if (gen !== st.gen) return;
    st.counters.polls += 1;
    const hadFailures = st.pollFailures > 0;
    const recovered = hadFailures || getState().conn.status !== 'online';
    st.pollFailures = 0;
    if (r && r.resync) {
      if (Number.isFinite(Number(r.seq)) && Number(r.seq) < getState().seq) st.hardNext = true;
      requireResync();
    } else if (r && Array.isArray(r.events) && r.events.length) {
      st.lastEventAt = now();
      dispatch({ type: A.TX_BATCH, events: r.events });
      again = r.events.length >= EVENTS_PAGE;
    }
    if (st.mode === 'polling') setConn('online', 'polling');
    if (recovered) {
      outbox.flush();
      sendHeartbeat();
      if (st.mode === 'polling' && hadFailures) scheduleProbe(0); // an outage is over → try SSE again now
    }
  } catch (e) {
    if (gen !== st.gen) return;
    st.pollFailures += 1;
    if (st.mode === 'polling') setConn(st.pollFailures >= 2 || isOffline() ? 'offline' : 'connecting', 'polling');
  } finally {
    if (gen === st.gen) {
      st.pollInFlight = false;
      if (st.active && st.mode === 'polling') schedulePoll(again ? 0 : POLL_INTERVAL_MS);
    }
  }
}

// ─── bootstrap / resync ──────────────────────────────────────────────────────

/** Retry `fn` on network errors / 5xx / 408 / 429 with backoff while the session generation holds. */
async function withRetry(fn, gen, { boot = false, onFail = null } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      const s = err && typeof err.status === 'number' ? err.status : 0;
      const retriable = s === 0 || s === 408 || s === 429 || s >= 500;
      if (!retriable || gen !== st.gen) throw err;
      attempt += 1;
      if (boot) {
        dispatch({
          type: S.BOOT, phase: 'offline', attempt,
          message: s === 0 ? 'Нет связи с сервером. Повторяем…' : 'Сервер временно недоступен. Повторяем…',
        });
      }
      if (onFail) onFail(err);
      await waitRetry(backoffDelay(attempt), gen);
      if (gen !== st.gen) throw err;
    }
  }
}

const retryWaiters = new Set();

/** Cut every pending retry wait short (the splash «Повторить» button). */
export function retryNow() {
  for (const fn of [...retryWaiters]) fn();
  if (st.active) wake();
}

/** Sleep `ms`, cut short by 'online' / a visible tab / retryNow() / stopSession. */
function waitRetry(ms, gen) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      retryWaiters.delete(finish);
      clearTimeout(t);
      clearInterval(g);
      if (hasWindow) {
        window.removeEventListener('online', finish);
        document.removeEventListener('visibilitychange', onVis);
      }
      resolve();
    };
    const onVis = () => { if (document.visibilityState === 'visible') finish(); };
    const t = setTimeout(finish, ms);
    const g = setInterval(() => { if (gen !== st.gen) finish(); }, 250);
    retryWaiters.add(finish);
    if (hasWindow) {
      window.addEventListener('online', finish);
      document.addEventListener('visibilitychange', onVis);
    }
  });
}

/**
 * GET api/bootstrap → BOOTSTRAP (+ flush the outbox). `gen`: the session generation the caller
 * belongs to — a response arriving after stopSession() (logout) is dropped.
 */
export async function bootstrap({ hard = false, gen = null } = {}) {
  const data = await apiGet('api/bootstrap', { timeout: 60000 });
  if (gen != null && gen !== st.gen) return data;
  flushTx();
  if (hard) {
    // the server's history went back (restored backup): start from its snapshot, keep our outbox
    const s = getState();
    const pending = s.pending.slice();
    const me = s.me;
    dispatch({ type: A.RESET });
    dispatch({ type: A.ME, me: data.me || me });
    dispatch({ type: A.BOOTSTRAP, data });
    if (pending.length) dispatch({ type: A.PENDING_SET, cmds: pending });
    st.counters.hardResyncs += 1;
  } else {
    dispatch({ type: A.BOOTSTRAP, data });
  }
  st.counters.bootstraps += 1;
  outbox.flush();
  return data;
}

/** Mark the state stale; the store watcher (or this call) starts ONE resync. */
function requireResync() {
  dispatch({ type: A.RESYNC_REQUIRED });
  if (!st.resyncing) resync();
}

/** Re-bootstrap (keeps overlay & outbox). Coalesces concurrent calls. */
export function resync({ hard = false } = {}) {
  if (hard) st.hardNext = true;
  if (st.resyncing) { st.resyncAgain = true; return st.resyncing; }
  if (!st.active) return Promise.resolve(false);
  const gen = st.gen;
  st.resyncing = (async () => {
    let rounds = 0;
    try {
      do {
        st.resyncAgain = false;
        const useHard = st.hardNext || rounds >= 2;
        st.hardNext = false;
        await withRetry(() => bootstrap({ hard: useHard, gen }), gen);
        if (gen !== st.gen) return false;
        st.counters.resyncs += 1;
        rounds += 1;
      } while ((getState().needsResync || st.resyncAgain) && rounds < 4 && st.active);
      return true;
    } catch (e) {
      return false; // 401 → the session stops; anything else: the next resync signal retries
    } finally {
      st.resyncing = null;
      if (gen === st.gen && st.active && st.reconnectAfterResync) {
        st.reconnectAfterResync = false;
        if (st.mode === 'sse') openStream(); else poll();
      }
    }
  })();
  return st.resyncing;
}

// ─── presence ────────────────────────────────────────────────────────────────

function sendHeartbeat() {
  if (!st.active || !st.clientId) return;
  clearTimer('heartbeatRetry');
  const gen = st.gen;
  apiPost('api/presence', { client_id: st.clientId, viewing: st.viewing }, { timeout: 15000 })
    .then((r) => {
      if (r && r.presence && Array.isArray(r.presence.users) && st.active) dispatch({ type: A.PRESENCE, users: r.presence.users });
    })
    .catch((e) => {
      // 429: heartbeats too frequent (fast peek browsing) — send the LATEST state once the server allows it,
      // so the «viewing» others see does not stay stale until the next 30 s beat; anything else: best effort
      if (e && e.status === 429 && st.active && gen === st.gen && !st.heartbeatRetry) {
        const secs = Math.min(30, Math.max(1, Number(e.details && e.details.retry_after) || 1));
        st.heartbeatRetry = setTimeout(() => { st.heartbeatRetry = null; sendHeartbeat(); }, secs * 1000);
      }
    });
}

function startHeartbeat() {
  clearInterval(st.heartbeatTimer);
  st.heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_MS);
  sendHeartbeat();
}

function sendLeave() {
  if (!st.clientId || typeof fetch === 'undefined') return;
  try {
    fetch('api/presence', {
      method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': JSON_TYPE }, body: JSON.stringify({ client_id: st.clientId, leave: true }),
    }).catch(() => {});
  } catch (e) { /* ignore */ }
}

/** Presence "viewing": the task open in the side peek (null when closed). */
export function setViewing(taskId) {
  const v = taskId ? String(taskId).slice(0, 64) : null;
  if (v === st.viewing) return;
  st.viewing = v;
  if (st.active) sendHeartbeat();
}

// ─── browser events ──────────────────────────────────────────────────────────

function streamDead() {
  return st.mode === 'sse' && (!st.es || st.es.readyState === 2 || (!st.esGotHello && !st.helloTimer));
}

/** Reconnect at once (online / visible / pageshow / manual). */
function wake({ catchUp = false } = {}) {
  if (!st.active) return;
  if (st.mode === 'polling') { clearTimer('pollTimer'); poll(); }
  else if (streamDead() || st.reconnectTimer) { st.failures = []; openStream(); }
  else if (catchUp) catchUpOnce();
  outbox.flush();
}

/** One polling round (harmless: events are deduped by seq) — after a long hidden period. */
async function catchUpOnce() {
  const gen = st.gen;
  try {
    flushTx();
    const r = await apiGet(`api/events?since=${getState().seq}&limit=${EVENTS_PAGE}`, { timeout: 15000 });
    if (gen !== st.gen) return;
    if (r && r.resync) requireResync();
    else if (r && Array.isArray(r.events) && r.events.length) dispatch({ type: A.TX_BATCH, events: r.events });
  } catch (e) { /* the stream logic handles outages */ }
}

const onOnline = () => wake();
const onOffline = () => {
  if (!st.active) return;
  // the stream cannot be trusted any more: drop it (no failure counted); 'online' re-opens it
  closeES();
  flushTx();
  clearTimer('reconnectTimer');
  clearTimer('pollTimer');
  st.failures = [];
  setConn('offline');
};
const onVisibility = () => {
  if (document.visibilityState === 'hidden') { st.hiddenAt = now(); return; }
  const longAway = st.hiddenAt != null && now() - st.hiddenAt > 60000;
  st.hiddenAt = null;
  wake({ catchUp: longAway });
  if (longAway) sendHeartbeat();
};
const onPageHide = () => { if (st.active) sendLeave(); };
const onPageShow = (e) => { if (e && e.persisted) { wake({ catchUp: true }); sendHeartbeat(); } };

function addListeners() {
  if (!hasWindow || st.listenersOn) return;
  st.listenersOn = true;
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  document.addEventListener('visibilitychange', onVisibility);
}

function removeListeners() {
  if (!hasWindow || !st.listenersOn) return;
  st.listenersOn = false;
  window.removeEventListener('online', onOnline);
  window.removeEventListener('offline', onOffline);
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener('pageshow', onPageShow);
  document.removeEventListener('visibilitychange', onVisibility);
}

// ─── store watchers (installed once) ─────────────────────────────────────────

let watching = false;
function watchStore() {
  if (watching) return;
  watching = true;
  store.subscribe((s, prev) => {
    if (s.auth === 'unauthenticated' && prev.auth !== 'unauthenticated' && (st.active || st.starting)) {
      stopSession({ leave: false });
    }
    if (s.needsResync && !prev.needsResync && st.active) resync();
  });
}

// ─── the device copy (offline start) ─────────────────────────────────────────

/**
 * The server does not answer while the app starts: show the snapshot this device saved last (snapshot.js) —
 * the tasks, dictionaries and «me» of the last live session, with the outbox's queued edits on top — instead
 * of a splash. The session keeps retrying; the first live bootstrap replaces the copy (overlay & outbox kept).
 * Only once per start, never over live data, never someone else's copy.
 */
async function showDeviceCopy(gen) {
  if (st.snapTried || gen !== st.gen || getState().loaded) return;
  st.snapTried = true;
  let snap = null;
  try { snap = await snapshots.loadLast(); } catch (e) { snap = null; }
  const s = getState();
  if (!snap || gen !== st.gen || s.loaded || s.auth === 'unauthenticated') return;
  if (s.me && s.me.name !== snap.user) return; // api/me already said who this is
  const data = snapshotBootData(snap);
  st.fromSnapshot = snap.user;
  st.counters.snapshots += 1;
  if (!s.me) dispatch({ type: A.ME, me: data.me });
  dispatch({ type: A.BOOTSTRAP, data });
  if (!st.active) setConn('offline');
  if (s.auth !== 'authenticated') dispatch({ type: S.AUTH, auth: 'authenticated' });
  markSnapshotShown({ user: snap.user, savedAt: snap.savedAt });
  // queued edits of this person (persisted outbox) show on top of the copy; new ones queue behind them
  outbox.restore(snap.user);
  outbox.resume();
}

// ─── session ─────────────────────────────────────────────────────────────────

/** Start (or join) a session; see the header. Resolves true when ready, false when a login is needed. */
export function startSession() {
  if (st.starting) return st.starting;
  if (st.active) return Promise.resolve(true);
  watchStore();
  if (!st.clientId) st.clientId = loadClientId();
  const gen = ++st.gen;
  dispatch({ type: S.BOOT, phase: 'loading' });
  // no answer (offline, a hanging VPN, the server restarting): show the data this device saw last
  st.snapTried = false;
  const deviceCopy = () => { showDeviceCopy(gen); };
  clearTimer('snapTimer');
  if (!getState().loaded) {
    st.snapTimer = setTimeout(() => { st.snapTimer = null; deviceCopy(); }, isOffline() ? 0 : SNAPSHOT_GRACE_MS);
  }
  st.starting = (async () => {
    try {
      let me;
      try {
        me = await withRetry(() => apiGet('api/me', { timeout: 15000 }), gen, { boot: true, onFail: deviceCopy });
      } catch (err) {
        if (gen !== st.gen) return false;
        if (err && err.status === 401) {
          dispatch({ type: S.AUTH, auth: 'unauthenticated' });
          dispatch({ type: S.BOOT, phase: 'idle' });
          return false;
        }
        throw err;
      }
      if (gen !== st.gen) return false;
      if (st.fromSnapshot && me && st.fromSnapshot !== me.name) {
        // the cookie belongs to someone else than the device copy on screen: drop that copy at once
        dispatch({ type: A.RESET });
        st.fromSnapshot = null;
        markSnapshotShown(null);
      }
      dispatch({ type: A.ME, me });
      dispatch({ type: S.AUTH, auth: 'authenticated' });
      st.active = true; // from here on 401s stop the session through the watcher
      st.mode = 'sse';
      st.failures = [];
      addListeners();
      await withRetry(() => bootstrap({ gen }), gen, { boot: true, onFail: deviceCopy });
      if (gen !== st.gen) return false;
      clearTimer('snapTimer');
      const name = (getState().me && getState().me.name) || me.name;
      outbox.restore(name);
      outbox.resume();
      openStream();
      startHeartbeat();
      if (getState().ui && getState().ui.lastVisitSeq == null) {
        setUi({ lastVisitSeq: getState().seq }); // first visit on this device: nothing is "unread" yet
      }
      st.fromSnapshot = null;
      markSnapshotShown(null);
      dispatch({ type: S.BOOT, phase: 'ready' });
      return true;
    } catch (err) {
      if (gen === st.gen) {
        st.active = false;
        if (err && err.status === 401) {
          dispatch({ type: S.AUTH, auth: 'unauthenticated' });
          dispatch({ type: S.BOOT, phase: 'idle' });
          return false;
        }
        dispatch({ type: S.BOOT, phase: 'offline', message: (err && err.message) || 'Не удалось загрузить данные', attempt: 0 });
      }
      return false;
    } finally {
      if (gen === st.gen) st.starting = null;
    }
  })();
  return st.starting;
}

/** Stop the session (stream, polling, heartbeat); the outbox is paused (or cleared). */
export function stopSession({ clearOutbox = false, leave = true } = {}) {
  const wasActive = st.active;
  st.gen += 1;
  st.active = false;
  st.starting = null;
  closeES();
  for (const t of ['reconnectTimer', 'pollTimer', 'probeTimer', 'txTimer', 'heartbeatRetry', 'snapTimer']) clearTimer(t);
  st.fromSnapshot = null;
  markSnapshotShown(null);
  clearInterval(st.heartbeatTimer);
  st.heartbeatTimer = null;
  st.resyncing = null;
  st.pollInFlight = false;
  st.mode = 'sse';
  st.failures = [];
  st.pollFailures = 0;
  st.hardNext = false;
  st.reconnectAfterResync = false;
  st.txBuf = [];
  removeListeners();
  if (leave && wasActive) sendLeave();
  if (clearOutbox) outbox.clear(); else outbox.pause();
  setConn('offline', 'sse');
  dispatch({ type: S.BOOT, phase: 'idle' });
}

// ─── auth across the tabs of one browser ─────────────────────────────────────
// The session cookie is shared by every tab: a logout (or a login as someone else) in one tab changes
// who the others talk as. Tabs tell each other through a localStorage 'storage' event.

/** Tell the other tabs: {type:'login', name} after a login, {type:'logout'} after a logout. */
export function broadcastAuth(type, name = null) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!st.clientId) st.clientId = loadClientId();
    localStorage.setItem(AUTH_EVENT_KEY, JSON.stringify({ type, name: name || null, tab: st.clientId, at: Date.now() }));
  } catch (e) { /* private mode: other tabs notice at their next request (401) */ }
}

/** Another tab logged out / in (pure decision, node-tested): 'logout' | 'follow' | null. */
export function authEventAction(ev, { auth, meName, clientId }) {
  if (!ev || typeof ev !== 'object' || (clientId && ev.tab === clientId)) return null;
  if (ev.type === 'logout') return auth !== 'unauthenticated' ? 'logout' : null;
  if (ev.type === 'login') {
    // the shared cookie now belongs to someone else: this tab must not go on as the old user
    if (auth !== 'unauthenticated' && meName && ev.name && ev.name !== meName) return 'logout';
    // the same person signed in again in another tab: follow
    if (auth === 'unauthenticated' && meName && ev.name === meName) return 'follow';
  }
  return null;
}

function onAuthStorage(e) {
  if (!e || e.key !== AUTH_EVENT_KEY || !e.newValue) return;
  let ev = null;
  try { ev = JSON.parse(e.newValue); } catch (err) { return; }
  const s = getState();
  const what = authEventAction(ev, { auth: s.auth, meName: s.me && s.me.name, clientId: st.clientId });
  if (what === 'logout') {
    dispatch({ type: S.AUTH, auth: 'unauthenticated' }); // the store watcher stops the session at once
    if (st.active || st.starting) stopSession({ leave: false });
  } else if (what === 'follow' && !st.active && !st.starting) {
    startSession();
  }
}
if (hasWindow) window.addEventListener('storage', onAuthStorage);

/** Introspection / manual control (used by the dev harness, settings «О приложении», tests). */
export const sync = {
  get clientId() { return st.clientId; },
  get mode() { return st.mode; },
  get active() { return st.active; },
  get viewing() { return st.viewing; },
  start: startSession,
  stop: stopSession,
  resync,
  bootstrap,
  setViewing,
  retryNow,
  /** Re-open the stream now (resets the failure counter). opts.since overrides the resume point (tests). */
  reconnect(opts = {}) {
    if (!st.active) return;
    st.failures = [];
    if (opts.polling) { startPolling(); return; }
    if (st.mode === 'polling') stopPolling();
    st.mode = 'sse';
    openStream(opts);
  },
  info() {
    return {
      active: st.active, mode: st.mode, clientId: st.clientId, viewing: st.viewing,
      esState: st.es ? st.es.readyState : null, gotHello: st.esGotHello,
      failures: st.failures.length, pollFailures: st.pollFailures,
      resyncing: !!st.resyncing, lastHelloAt: st.lastHelloAt, lastEventAt: st.lastEventAt,
      ...st.counters,
      outbox: outbox.info(),
    };
  },
};
