/**
 * storage.js — the static demo's "database": one JSON document in localStorage, shared by every tab of
 * this browser (file:// pages of one browser share an origin), plus a cross-tab write lock.
 *
 *   readDb()            → the current database (cached; re-read when another tab committed)
 *   commit(fn)          → Promise<fn(db) result>: inside the write lock ('kch-demo-write', Web Locks API), on a
 *                         FRESH copy read from localStorage; fn mutates it synchronously; the copy is then saved
 *                         (rev + 1) and the other tabs are told (BroadcastChannel 'kch-demo' + the 'storage'
 *                         event of REV_KEY). fn throwing = rollback (nothing saved).
 *   onChange(fn)        → fn() whenever the database may have changed (own commit, other tab, reset)
 *   resetDemo()         → forget everything of the demo in this browser and reload every open tab
 *   channel             → {post(msg), on(type, fn)} — BroadcastChannel with the 'storage' event as fallback
 *
 * Seeding: the embedded seed (<script type="application/json" id="kch-demo-data">, built by
 * scripts/build_demo.mjs from kch_tracker/demo.py) is written on the FIRST load, with every date and
 * timestamp shifted by (today − anchor) days, so «Когда», overdue and the timeline look alive whenever the
 * demo is opened. Without localStorage (blocked / private mode) the database lives in this tab's memory.
 */
import { DATE_FIELDS } from './domain.js';
import { CommandError, firstSeq } from './processor.js';

export const DB_KEY = 'kch-demo:db';
export const REV_KEY = 'kch-demo:rev';
export const RESET_KEY = 'kch-demo:reset';
export const PRESENCE_PREFIX = 'kch-demo:presence:';
export const SESSION_KEY = 'kch-demo:session';           // sessionStorage: who is logged in in THIS tab
export const CHANNEL_NAME = 'kch-demo';
export const LOCK_NAME = 'kch-demo-write';
export const DB_FORMAT = 1;
export const MAX_EVENTS = 2000;     // the log is trimmed to KEEP_EVENTS beyond this (localStorage is ~5 M chars)
export const KEEP_EVENTS = 1500;
const LOCK_HOLD_MS = 25;            // the lock is held a little after a commit: the write reaches the other tabs first
const FRESH_WAIT_MS = 300;

const DAY_MS = 86400000;
const now = () => Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── storage access (never throws) ───────────────────────────────────────────

let memory = null; // Map fallback when localStorage is unusable

function ls() {
  try {
    const s = window.localStorage;
    if (s) return s;
  } catch (e) { /* blocked */ }
  return null;
}

export function lsGet(key) {
  const s = ls();
  if (s) { try { return s.getItem(key); } catch (e) { /* fall through */ } }
  if (!memory) memory = new Map();
  return memory.has(key) ? memory.get(key) : null;
}

/** true when written (false: quota / no storage → kept in memory). Throws only QuotaExceeded when `strict`. */
export function lsSet(key, value, { strict = false } = {}) {
  const s = ls();
  if (s) {
    try { s.setItem(key, value); return true; } catch (e) { if (strict) throw e; }
  }
  if (!memory) memory = new Map();
  memory.set(key, value);
  return false;
}

export function lsRemove(key) {
  const s = ls();
  if (s) { try { s.removeItem(key); } catch (e) { /* ignore */ } }
  if (memory) memory.delete(key);
}

export function lsKeys(prefix) {
  const out = new Set();
  const s = ls();
  if (s) {
    try {
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k && k.startsWith(prefix)) out.add(k);
      }
    } catch (e) { /* ignore */ }
  }
  if (memory) for (const k of memory.keys()) if (k.startsWith(prefix)) out.add(k);
  return [...out];
}

// ─── cross-tab channel ───────────────────────────────────────────────────────

const listeners = new Map(); // type → Set(fn)
let bc = null;
try {
  bc = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
} catch (e) { bc = null; }

function deliver(msg) {
  if (!msg || typeof msg !== 'object') return;
  for (const fn of listeners.get(msg.type) || []) {
    try { fn(msg); } catch (e) { setTimeout(() => { throw e; }); }
  }
}
if (bc) bc.onmessage = (e) => deliver(e.data);

export const channel = {
  post(msg) {
    if (bc) { try { bc.postMessage(msg); } catch (e) { /* ignore */ } }
  },
  on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type).delete(fn);
  },
  /** Deliver a message to this tab's own listeners (the 'storage' fallback and local changes). */
  local: deliver,
};

// ─── dates: the first load shifts the seed to «today» ────────────────────────

const DATE_KEYS = new Set(DATE_FIELDS);
const TS_KEYS = new Set(['created_at', 'updated_at', 'closed_at', 'ts', 'at', 'field_at']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function dayNumber(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

export function localTodayIso(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Calendar days from `anchor` to the local today (+: the demo is opened after it was built). */
export function shiftDays(anchor, today = localTodayIso()) {
  if (!ISO_DATE.test(anchor || '') || !ISO_DATE.test(today)) return 0;
  return dayNumber(today) - dayNumber(anchor);
}

export function shiftDate(iso, days) {
  if (!days || typeof iso !== 'string' || !ISO_DATE.test(iso)) return iso;
  return new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10);
}

export function shiftTs(iso, days) {
  if (!days || typeof iso !== 'string' || !ISO_TS.test(iso)) return iso;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + days * DAY_MS).toISOString() : iso;
}

/**
 * Deep copy of `value` with every task date (start_date / end_date / deadline — also inside `changes`
 * [old, new] pairs and a conflict's yours / theirs) moved by `days` and every timestamp (created_at,
 * updated_at, closed_at, ts, at, field_at) by `days` × 24 h.
 */
export function shiftDeep(value, days) {
  if (Array.isArray(value)) return value.map((v) => shiftDeep(v, days));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DATE_KEYS.has(k) && typeof v === 'string') out[k] = shiftDate(v, days);
    else if (TS_KEYS.has(k) && typeof v === 'string') out[k] = shiftTs(v, days);
    else if (k === 'changes' && v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = {};
      for (const [f, pair] of Object.entries(v)) {
        out[k][f] = DATE_KEYS.has(f) && Array.isArray(pair) ? pair.map((x) => shiftDate(x, days)) : shiftDeep(pair, days);
      }
    } else out[k] = shiftDeep(v, days);
  }
  if (typeof value.field === 'string' && DATE_KEYS.has(value.field)) { // a stored conflict
    if ('yours' in out) out.yours = shiftDate(out.yours, days);
    if ('theirs' in out) out.theirs = shiftDate(out.theirs, days);
  }
  return out;
}

// ─── seed ────────────────────────────────────────────────────────────────────

let seedCache = null;

/** The embedded seed (parsed once). */
export function seedData() {
  if (seedCache) return seedCache;
  const el = typeof document !== 'undefined' ? document.getElementById('kch-demo-data') : null;
  if (!el) throw new Error('Демо-данные не найдены в странице (нет #kch-demo-data)');
  seedCache = JSON.parse(el.textContent);
  return seedCache;
}

/** A fresh database from the seed, moved to today. */
export function seedDb(seed = seedData(), today = localTodayIso()) {
  const days = shiftDays(seed.anchor, today);
  const events = (seed.events || []).map((ev) => shiftDeep(ev, days));
  return {
    format: DB_FORMAT,
    rev: 1,
    anchor: seed.anchor,
    seededFor: today,
    shift: days,
    tz: seed.tz,
    version: seed.version,
    seq: events.length ? events[events.length - 1].seq : 0,
    meta: { ...seed.meta },
    dicts: shiftDeep(seed.dicts, days),
    tasks: shiftDeep(seed.tasks, days),
    events,
  };
}

// ─── read / write ────────────────────────────────────────────────────────────

let cache = null;      // {rev, db}
let knownRev = 0;      // highest rev another tab announced (BroadcastChannel)

function storedRev() {
  return Number(lsGet(REV_KEY)) || 0;
}

function parseDb(raw) {
  if (!raw) return null;
  try {
    const db = JSON.parse(raw);
    return db && db.format === DB_FORMAT && Array.isArray(db.tasks) && Array.isArray(db.events) ? db : null;
  } catch (e) { return null; }
}

/** The database as stored now (no cache), or null when there is none yet. */
function loadStored() {
  return parseDb(lsGet(DB_KEY));
}

function save(db) {
  const raw = JSON.stringify(db);
  try {
    lsSet(DB_KEY, raw, { strict: true });
  } catch (e) {
    // quota: drop old events and try once more (the feed / history get shorter, the data stays)
    if (db.events.length > 300) {
      db.events = db.events.slice(-300);
      try { lsSet(DB_KEY, JSON.stringify(db), { strict: true }); } catch (e2) {
        throw new CommandError(503, 'busy', 'Хранилище браузера переполнено — нажмите «Сбросить» внизу слева, чтобы начать демо заново');
      }
    } else {
      throw new CommandError(503, 'busy', 'Хранилище браузера переполнено — нажмите «Сбросить» внизу слева, чтобы начать демо заново');
    }
  }
  lsSet(REV_KEY, String(db.rev));
}

/** The current database (seeded on the very first call in this browser). */
export function readDb() {
  const rev = storedRev();
  if (cache && cache.rev === rev && rev) return cache.db;
  let db = loadStored();
  if (!db) {
    // first load in this browser (or after a reset): seed now — unless another tab did while we built it
    const fresh = seedDb();
    db = loadStored();
    if (!db) {
      db = fresh;
      save(db);
    }
  }
  cache = { rev: db.rev, db };
  return db;
}

/** The (possibly trimmed) log: is `since` still replayable? */
export function canReplay(db, since) {
  return since + 1 >= firstSeq(db);
}

async function waitFresh() {
  const until = now() + FRESH_WAIT_MS;
  while (storedRev() < knownRev && now() < until) await sleep(5);
}

let locksBroken = false;

function lockApi() {
  if (locksBroken) return null;
  try {
    const l = typeof navigator !== 'undefined' ? navigator.locks : null;
    return l && typeof l.request === 'function' ? l : null;
  } catch (e) { return null; }
}

/** Run fn() inside the cross-tab write lock (or right away when the Web Locks API is missing). */
function withLock(fn) {
  const locks = lockApi();
  if (!locks) return Promise.resolve().then(fn);
  return new Promise((resolve, reject) => {
    let entered = false;
    let p;
    try {
      p = locks.request(LOCK_NAME, async () => {
        entered = true;
        try {
          await waitFresh();
          resolve(fn());
        } catch (e) {
          reject(e);
          return;
        }
        await sleep(LOCK_HOLD_MS);
      });
    } catch (e) {
      p = Promise.reject(e);
    }
    Promise.resolve(p).catch(() => {
      if (entered) return;
      locksBroken = true; // e.g. SecurityError: fall back to a plain synchronous read-modify-write
      Promise.resolve().then(fn).then(resolve, reject);
    });
  });
}

const changeFns = new Set();
export function onChange(fn) {
  changeFns.add(fn);
  return () => changeFns.delete(fn);
}
function changed() {
  for (const fn of [...changeFns]) {
    try { fn(); } catch (e) { setTimeout(() => { throw e; }); }
  }
}

/**
 * Serialized read-modify-write. fn(db) mutates a fresh copy synchronously and returns [value, dirty]; a
 * dirty copy is saved and announced (a clean one — noop / conflict / duplicate — is not written). A throw
 * leaves the stored database untouched (rollback).
 */
export function commit(fn) {
  return withLock(() => {
    const db = loadStored() || seedDb();
    const [result, dirty] = fn(db);
    if (!dirty) return result;
    db.rev = Math.max(Number(db.rev) || 0, storedRev(), knownRev) + 1;
    if (db.events.length > MAX_EVENTS) db.events = db.events.slice(-KEEP_EVENTS);
    save(db);
    cache = { rev: db.rev, db };
    knownRev = Math.max(knownRev, db.rev);
    channel.post({ type: 'db', rev: db.rev });
    setTimeout(changed, 0);
    return result;
  });
}

// other tabs: a commit was announced (fast path) / the stored data arrived (the 'storage' event)
channel.on('db', (msg) => {
  knownRev = Math.max(knownRev, Number(msg.rev) || 0);
  changed();
});

// ─── reset ───────────────────────────────────────────────────────────────────

function deleteOfflineCopy() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(); return; }
      const req = indexedDB.deleteDatabase('kch-offline'); // core/snapshot.js: the device copy of the data
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
      setTimeout(resolve, 500);
    } catch (e) { resolve(); }
  });
}

/** Forget the demo in this browser (data, app prefs, queued edits, device copy) and reload every open tab. */
export async function resetDemo() {
  for (const k of lsKeys('kch')) lsRemove(k); // 'kch-demo:*' and the app's 'kch_*' keys — nothing else on file://
  cache = null;
  knownRev = 0;
  channel.post({ type: 'reset' });
  lsSet(RESET_KEY, String(now())); // 'storage' fallback for tabs without BroadcastChannel
  await deleteOfflineCopy();
  window.location.reload();
}

channel.on('reset', () => { window.location.reload(); });

// the 'storage' event: fallback for browsers / origins without BroadcastChannel (and the data-arrived signal)
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => {
    if (e.key === REV_KEY) { changed(); return; }
    if (e.key === RESET_KEY && e.newValue) { window.location.reload(); return; }
    if (e.key && e.key.startsWith(PRESENCE_PREFIX)) channel.local({ type: 'presence' });
  });
}
