/**
 * snapshot.js — the offline copy of the data on THIS device (README: «Без сети приложение открывается из кэша»).
 * The service worker caches the app shell; this module keeps the last known DATA, so a phone opened without a
 * connection shows the tasks it saw last (with an offline banner) instead of a «Нет связи» splash. The outbox
 * (api.js) keeps queued commands on its own; they are replayed on top of the snapshot (optimistic overlay).
 *
 *   import { snapshots, snapshotFromState, snapshotBootData, isUsableSnapshot, installSnapshotSaver,
 *            markSnapshotShown, shownSnapshot, onSnapshotShown, createSnapshotStore } from '../core/snapshot.js';
 *
 *   snapshotFromState(state) → {v, user, seq, savedAt, data} | null      PURE. The server side of the store only
 *       (me, dicts, tasks, seq, server_time, version, admins_all) — never the optimistic overlay / pending creates.
 *   snapshotBootData(snap) → the object A.BOOTSTRAP takes (same shape as GET api/bootstrap)   PURE
 *   isUsableSnapshot(snap, user?, {now, maxAgeMs}) → boolean                                   PURE
 *   createSnapshotStore({idb, storage, now}) → {save(snap), load(user), loadLast(), lastUser(), clear()}
 *       idb: a key/value backend {get(k), put(k, v), del(k), keys()} (Promises) — IndexedDB in the browser,
 *       a Map in tests; storage: localStorage-like fallback (used when IndexedDB is missing / fails; a snapshot
 *       larger than SNAPSHOT_LS_MAX chars is not written there). ONE user per device: saving for X deletes the
 *       others; `lastUser()` (localStorage 'kch_snapshot_user') says whose copy is here. Never rejects.
 *   snapshots — the app's store (IndexedDB 'kch-offline' / 'snapshots', key = user name; localStorage fallback).
 *   installSnapshotSaver({store}) — saves the snapshot (throttled, SAVE_DELAY_MS) while the session is live
 *       (auth 'authenticated' + boot 'ready') and the data changed; flushes on pagehide / tab hidden. main.js.
 *   markSnapshotShown(info|null) / shownSnapshot() / onSnapshotShown(fn) → unsub — sync.js marks that the UI shows
 *       the device copy ({user, savedAt}); the offline banner (components/offline-banner.js) listens.
 * Cleared on logout and when another person logs in on this device (actions.js).
 */

export const SNAPSHOT_VERSION = 1;
export const SNAPSHOT_USER_KEY = 'kch_snapshot_user';
export const SNAPSHOT_LS_PREFIX = 'kch_snapshot:';
export const SNAPSHOT_LS_MAX = 1500000;           // chars; localStorage is shared with the outbox (≈5 M chars per origin)
export const SNAPSHOT_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
export const SAVE_DELAY_MS = 1500;
const IDB_NAME = 'kch-offline';
const IDB_STORE = 'snapshots';

// ─── pure ────────────────────────────────────────────────────────────────────

/** The server side of the store as a snapshot (null until the data is loaded and «me» is known). */
export function snapshotFromState(state, now = Date.now()) {
  if (!state || !state.loaded || !state.me || !state.me.name) return null;
  const tasks = [];
  for (const id of Object.keys(state.tasks || {})) tasks.push(state.tasks[id]);
  return {
    v: SNAPSHOT_VERSION,
    user: state.me.name,
    seq: Number(state.seq) || 0,
    savedAt: now,
    data: {
      me: state.me,
      dicts: state.dicts,
      tasks,
      seq: Number(state.seq) || 0,
      server_time: state.serverTime ?? null,
      version: state.version ?? null,
      admins_all: !!state.adminsAll,
    },
  };
}

/** A snapshot this app version can show for `user` (any user when omitted), not older than maxAgeMs. */
export function isUsableSnapshot(snap, user = null, { now = Date.now(), maxAgeMs = SNAPSHOT_MAX_AGE_MS } = {}) {
  if (!snap || typeof snap !== 'object' || snap.v !== SNAPSHOT_VERSION) return false;
  if (typeof snap.user !== 'string' || !snap.user || (user != null && snap.user !== user)) return false;
  const d = snap.data;
  if (!d || typeof d !== 'object' || !Array.isArray(d.tasks) || !d.dicts || typeof d.dicts !== 'object') return false;
  if (!d.me || d.me.name !== snap.user) return false;
  const at = Number(snap.savedAt);
  if (!Number.isFinite(at) || now - at > maxAgeMs) return false;
  return true;
}

/** The A.BOOTSTRAP payload of a snapshot (the shape of GET api/bootstrap). */
export function snapshotBootData(snap) {
  const d = snap.data;
  return {
    me: d.me, dicts: d.dicts, tasks: d.tasks, seq: d.seq, server_time: d.server_time ?? null,
    version: d.version ?? null, admins_all: !!d.admins_all,
  };
}

// ─── storage ─────────────────────────────────────────────────────────────────

function lsGet(storage, k) { try { return storage ? storage.getItem(k) : null; } catch (e) { return null; } }
function lsSet(storage, k, v) { try { if (storage) { storage.setItem(k, v); return true; } } catch (e) { /* quota / private */ } return false; }
function lsDel(storage, k) { try { if (storage) storage.removeItem(k); } catch (e) { /* ignore */ } }
function lsKeys(storage) {
  const out = [];
  try {
    if (!storage) return out;
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k) out.push(k); }
  } catch (e) { /* ignore */ }
  return out;
}

export function createSnapshotStore({ idb = null, storage = null, now = () => Date.now() } = {}) {
  const getIdb = typeof idb === 'function' ? idb : () => idb;

  async function idbCall(fn) {
    const b = getIdb();
    if (!b) return { ok: false };
    try { return { ok: true, value: await fn(b) }; } catch (e) { return { ok: false }; }
  }

  function clearLs(except = null) {
    for (const k of lsKeys(storage)) if (k.startsWith(SNAPSHOT_LS_PREFIX) && k !== except) lsDel(storage, k);
  }

  return {
    lastUser() { return lsGet(storage, SNAPSHOT_USER_KEY) || null; },

    /** Store `snap` for snap.user; everybody else's copy is deleted. → true when written somewhere. */
    async save(snap) {
      if (!snap || !snap.user) return false;
      const lsKey = SNAPSHOT_LS_PREFIX + snap.user;
      const r = await idbCall(async (b) => {
        await b.put(snap.user, snap);
        for (const k of await b.keys()) if (k !== snap.user) await b.del(k);
        return true;
      });
      let ok = r.ok;
      if (ok) clearLs();            // IndexedDB holds it: no second copy in the (small, shared) localStorage
      else {
        let text = '';
        try { text = JSON.stringify(snap); } catch (e) { text = ''; }
        clearLs(lsKey);
        ok = !!text && text.length <= SNAPSHOT_LS_MAX && lsSet(storage, lsKey, text);
        if (!ok) lsDel(storage, lsKey);
      }
      if (ok) lsSet(storage, SNAPSHOT_USER_KEY, snap.user);
      return ok;
    },

    /** The usable snapshot of `user` or null. */
    async load(user) {
      if (!user) return null;
      const r = await idbCall((b) => b.get(user));
      let snap = r.ok ? r.value : null;
      if (!snap) {
        const raw = lsGet(storage, SNAPSHOT_LS_PREFIX + user);
        if (raw) { try { snap = JSON.parse(raw); } catch (e) { snap = null; } }
      }
      return isUsableSnapshot(snap, user, { now: now() }) ? snap : null;
    },

    /** The snapshot of the last user of this device (null if none / too old / unreadable). */
    async loadLast() { return this.load(this.lastUser()); },

    /** Forget every snapshot on this device (logout, another person logs in). */
    async clear() {
      lsDel(storage, SNAPSHOT_USER_KEY);
      clearLs();
      await idbCall(async (b) => { for (const k of await b.keys()) await b.del(k); return true; });
      return true;
    },
  };
}

/** IndexedDB as a tiny key/value backend (null outside the browser / when blocked). */
function idbBackend() {
  let dbp = null;
  const open = () => {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(IDB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => { try { req.result.createObjectStore(IDB_STORE); } catch (e) { /* exists */ } };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { try { db.close(); } catch (e) { /* ignore */ } dbp = null; };
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error('indexedDB'));
      req.onblocked = () => reject(new Error('indexedDB blocked'));
    });
    dbp.catch(() => { dbp = null; });
    return dbp;
  };
  const run = (mode, fn) => open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, mode);
    const store = tx.objectStore(IDB_STORE);
    let result;
    const req = fn(store);
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error('indexedDB tx'));
    tx.onabort = () => reject(tx.error || new Error('indexedDB abort'));
  }));
  return {
    get: (k) => run('readonly', (s) => s.get(k)),
    put: (k, v) => run('readwrite', (s) => s.put(v, k)),
    del: (k) => run('readwrite', (s) => s.delete(k)),
    keys: () => run('readonly', (s) => s.getAllKeys()).then((ks) => (Array.isArray(ks) ? ks.map(String) : [])),
  };
}

let idbSingleton;
function browserIdb() {
  if (idbSingleton !== undefined) return idbSingleton;
  try { idbSingleton = typeof indexedDB !== 'undefined' && indexedDB ? idbBackend() : null; } catch (e) { idbSingleton = null; }
  return idbSingleton;
}

function browserStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; }
}

/** The app's snapshot store. */
export const snapshots = createSnapshotStore({ idb: () => browserIdb(), storage: browserStorage() });

// ─── «the UI shows the device copy» (sync.js → offline banner) ───────────────

let shown = null;
const shownSubs = new Set();

export function markSnapshotShown(info) {
  const next = info ? { user: info.user, savedAt: info.savedAt } : null;
  if ((shown && next && shown.user === next.user && shown.savedAt === next.savedAt) || (!shown && !next)) return;
  shown = next;
  for (const fn of [...shownSubs]) { try { fn(shown); } catch (e) { /* ignore */ } }
}
export function shownSnapshot() { return shown; }
export function onSnapshotShown(fn) { shownSubs.add(fn); return () => shownSubs.delete(fn); }

// ─── saver ───────────────────────────────────────────────────────────────────

/**
 * Keep the device copy fresh: after the data changed (tasks / dicts / me / seq) while the session is live,
 * save at most once per SAVE_DELAY_MS; flush when the page is hidden. Returns an uninstall function.
 */
export function installSnapshotSaver({ store, target = snapshots, delay = SAVE_DELAY_MS } = {}) {
  let timer = null;
  let dirty = false;
  const live = (s) => s.auth === 'authenticated' && s.boot && s.boot.phase === 'ready' && s.loaded && !!s.me;
  const save = () => {
    timer = null;
    if (!dirty) return;
    const s = store.getState();
    if (!live(s)) return;
    dirty = false;
    const snap = snapshotFromState(s);
    if (snap) target.save(snap);
  };
  const unsub = store.subscribe((s, prev) => {
    if (s.auth !== 'authenticated') { dirty = false; if (timer) { clearTimeout(timer); timer = null; } return; }
    const changed = s.tasks !== prev.tasks || s.dicts !== prev.dicts || s.me !== prev.me || s.seq !== prev.seq
      || (s.boot !== prev.boot && s.boot.phase === 'ready' && (!prev.boot || prev.boot.phase !== 'ready'));
    if (!changed || !live(s)) return;
    dirty = true;
    if (!timer) timer = setTimeout(save, delay);
  });
  const flush = () => { if (timer) { clearTimeout(timer); timer = null; } save(); };
  const onVis = () => { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flush(); };
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindow) {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVis);
  }
  return () => {
    unsub();
    if (timer) clearTimeout(timer);
    if (hasWindow) {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVis);
    }
  };
}
