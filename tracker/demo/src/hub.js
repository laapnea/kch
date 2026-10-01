/**
 * hub.js — the static demo's port of kch_tracker/hub.py: live streams of THIS tab + presence of every tab.
 *
 * Streams: each EventSource shim (mock-api.js) subscribes here. `pump()` sends every subscriber the
 * events it has not seen yet (seq order, deduped) — after a commit in this tab, when another tab
 * announces one (BroadcastChannel) and when the stored data arrives (the 'storage' event).
 * A subscriber whose person is no longer active (deactivated, renamed, deleted) gets `logout` + `resync`,
 * like hub.revoke(); `endSession(tag)` (POST api/logout) does the same for the streams of one session.
 *
 * Presence across tabs: every tab keeps ONE localStorage record 'kch-demo:presence:<page id>' —
 * {exp, streams:[{name, client_id}], beats:{client_id: {name, viewing, exp}}} — refreshed while the tab
 * lives and removed on pagehide. presence() merges the live records exactly like hub.presence():
 * {users: [{name, clients, viewing: [id…]}]} sorted by name. Changes are coalesced (0.3 s) into one
 * `presence` frame, sent only when the snapshot changed; a sweep every 5 s expires stale entries.
 */
import { channel, lsGet, lsSet, lsRemove, lsKeys, PRESENCE_PREFIX, readDb, onChange, canReplay } from './storage.js';
import { eventsSince } from './processor.js';

export const PRESENCE_TTL_MS = 45000;            // a heartbeat (POST api/presence) lives this long
export const RECORD_TTL_MS = 75000;              // a tab's record (its open streams) without a refresh
export const RECORD_REFRESH_MS = 15000;
export const PRESENCE_FLUSH_MS = 300;
export const SWEEP_MS = 5000;
export const MAX_CLIENTS_PER_USER = 20;

const now = () => Date.now();

function randomId(n = 16) {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().replace(/-/g, '').slice(0, n);
  let s = '';
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

export const PAGE_ID = randomId(16);
const RECORD_KEY = PRESENCE_PREFIX + PAGE_ID;

const subs = new Set();          // {es, name, clientId, tag, last, lastPresence}
const beats = new Map();         // client_id → {name, viewing, exp, tag}
let lastBroadcast = JSON.stringify({ users: [] });
let flushTimer = null;
let started = false;

// ─── presence ────────────────────────────────────────────────────────────────

function ownRecord() {
  const t = now();
  const b = {};
  for (const [cid, v] of beats) if (v.exp > t) b[cid] = { name: v.name, viewing: v.viewing, exp: v.exp };
  return {
    exp: t + RECORD_TTL_MS,
    streams: [...subs].map((s) => ({ name: s.name, client_id: s.clientId })),
    beats: b,
  };
}

function writeOwn() {
  if (!subs.size && !beats.size) lsRemove(RECORD_KEY);
  else lsSet(RECORD_KEY, JSON.stringify(ownRecord()));
  channel.post({ type: 'presence' });
  presenceChanged();
}

function readRecords() {
  const t = now();
  const out = [];
  for (const key of lsKeys(PRESENCE_PREFIX)) {
    if (key === RECORD_KEY) continue;
    let rec = null;
    try { rec = JSON.parse(lsGet(key) || 'null'); } catch (e) { rec = null; }
    if (!rec || typeof rec !== 'object' || !(Number(rec.exp) > t)) {
      lsRemove(key); // a tab that went away without pagehide (crash, killed process)
      continue;
    }
    out.push(rec);
  }
  out.push(ownRecord());
  return out;
}

/** hub.presence(): every live stream and heartbeat of every tab (of people who are still active). */
export function presence() {
  const t = now();
  let active = null;
  try { active = new Set((readDb().dicts.person || []).filter((it) => it.active).map((it) => it.value)); } catch (e) { active = null; }
  const users = new Map();
  const skip = { clients: new Set(), viewing: new Set() };
  const user = (name) => {
    if (active && !active.has(name)) return skip; // revoked (hub.revoke): gone from presence at once
    if (!users.has(name)) users.set(name, { clients: new Set(), viewing: new Set() });
    return users.get(name);
  };
  for (const rec of readRecords()) {
    for (const s of Array.isArray(rec.streams) ? rec.streams : []) {
      if (s && typeof s.name === 'string') user(s.name).clients.add(String(s.client_id));
    }
    for (const [cid, b] of Object.entries(rec.beats && typeof rec.beats === 'object' ? rec.beats : {})) {
      if (!b || typeof b.name !== 'string' || !(Number(b.exp) > t)) continue;
      const u = user(b.name);
      u.clients.add(cid);
      if (b.viewing) u.viewing.add(String(b.viewing));
    }
  }
  const names = [...users.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    users: names.map((name) => ({
      name, clients: users.get(name).clients.size, viewing: [...users.get(name).viewing].sort(),
    })),
  };
}

function presenceChanged() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; flushPresence(); }, PRESENCE_FLUSH_MS);
}

function flushPresence() {
  const data = JSON.stringify(presence());
  if (data === lastBroadcast) return;
  lastBroadcast = data;
  for (const s of [...subs]) {
    if (s.lastPresence !== data) {
      s.lastPresence = data;
      s.es._frame('presence', data);
    }
  }
}

/** POST api/presence: a heartbeat of `client_id` (viewing = task id | null). */
export function heartbeat(name, clientId, viewing, tag) {
  start();
  const prev = beats.get(clientId);
  if (!prev) {
    // at most MAX_CLIENTS_PER_USER heartbeats per person in this tab: evict the closest to expiry
    const mine = [...beats.entries()].filter(([, v]) => v.name === name).sort((a, b) => a[1].exp - b[1].exp);
    while (mine.length >= MAX_CLIENTS_PER_USER) beats.delete(mine.shift()[0]);
  }
  beats.set(clientId, { name, viewing: viewing || null, exp: now() + PRESENCE_TTL_MS, tag });
  writeOwn();
}

export function leave(name, clientId) {
  const b = beats.get(clientId);
  if (b && b.name === name) {
    beats.delete(clientId);
    writeOwn();
  }
}

// ─── streams ─────────────────────────────────────────────────────────────────

function isActivePerson(db, name) {
  return (db.dicts.person || []).some((it) => it.value === name && it.active);
}

/**
 * A new stream (EventSource shim) of `name`: hello, presence, then the replay from `since` (or resync when
 * that part of the log is gone / `since` is in the future) and live events.
 */
export function subscribe(es, { name, clientId, tag, since, garbage = false }) {
  start();
  const db = readDb();
  const sub = { es, name, clientId, tag, last: db.seq, lastPresence: null };
  subs.add(sub);
  writeOwn();
  es._frame('hello', JSON.stringify({ seq: db.seq, server_time: new Date().toISOString(), client_id: clientId }));
  if (!subs.has(sub)) return sub; // closed by the app inside its hello handler
  const p = JSON.stringify(presence());
  sub.lastPresence = p;
  es._frame('presence', p);
  if (!subs.has(sub)) return sub;
  if (garbage) { drop(sub, 'resync'); return sub; }
  if (since !== null && since !== undefined) {
    if (since > db.seq || db.seq - since > 5000 || !canReplay(db, since)) { drop(sub, 'resync'); return sub; }
    sub.last = since;
  }
  pumpOne(sub, db);
  return sub;
}

export function unsubscribe(sub) {
  if (subs.delete(sub)) writeOwn();
}

function drop(sub, ...finals) {
  subs.delete(sub);
  writeOwn();
  for (const f of finals) {
    if (!sub.es._open()) break;
    sub.es._frame(f, '{}');
  }
  sub.es._ended();
}

function pumpOne(sub, db) {
  if (!subs.has(sub)) return;
  if (!isActivePerson(db, sub.name)) { drop(sub, 'logout', 'resync'); return; }
  if (!canReplay(db, sub.last)) { drop(sub, 'resync'); return; }
  while (subs.has(sub)) {
    const batch = eventsSince(db, sub.last, 500);
    if (!batch.length) break;
    for (const ev of batch) {
      if (!subs.has(sub)) return;
      sub.last = ev.seq;
      sub.es._frame('tx', JSON.stringify(ev), ev.seq);
    }
  }
}

/** Send every subscriber of this tab what it has not seen yet; forget heartbeats of revoked people. */
export function pump() {
  if (!subs.size && !beats.size) return;
  const db = readDb();
  let gone = false;
  for (const [cid, b] of [...beats]) if (!isActivePerson(db, b.name)) { beats.delete(cid); gone = true; }
  for (const sub of [...subs]) pumpOne(sub, db);
  if (gone) writeOwn();
  presenceChanged();
}

/** POST api/logout: the streams of this session get `logout` + `resync` and close; its heartbeats go. */
export function endSession(tag) {
  if (!tag) return 0;
  const mine = [...subs].filter((s) => s.tag === tag);
  for (const s of mine) drop(s, 'logout', 'resync');
  for (const [cid, b] of [...beats]) if (b.tag === tag) beats.delete(cid);
  writeOwn();
  return mine.length;
}

export function subscriberCount() {
  return subs.size;
}

// ─── lifecycle ───────────────────────────────────────────────────────────────

function start() {
  if (started) return;
  started = true;
  onChange(() => pump());
  channel.on('presence', () => presenceChanged());
  setInterval(() => {
    if (subs.size || beats.size) lsSet(RECORD_KEY, JSON.stringify(ownRecord()));
  }, RECORD_REFRESH_MS);
  setInterval(() => {
    const t = now();
    let gone = false;
    for (const [cid, b] of [...beats]) if (b.exp <= t) { beats.delete(cid); gone = true; }
    if (gone) writeOwn();
    flushPresence();
  }, SWEEP_MS);
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => { lsRemove(RECORD_KEY); channel.post({ type: 'presence' }); });
    window.addEventListener('pageshow', (e) => { if (e.persisted && (subs.size || beats.size)) writeOwn(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && (subs.size || beats.size)) writeOwn();
    });
  }
}
