// node --test tests/js/ — regression tests of the final UX review fixes (offline start from the device copy,
// wording, filters, search, timeline helpers …). Browser behaviour is covered by tests/e2e/test_ux_fixes.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  snapshotFromState, snapshotBootData, isUsableSnapshot, createSnapshotStore, installSnapshotSaver,
  markSnapshotShown, shownSnapshot, onSnapshotShown, SNAPSHOT_USER_KEY, SNAPSHOT_LS_PREFIX, SNAPSHOT_LS_MAX, SNAPSHOT_VERSION,
} from '../../kch_tracker/static/js/core/snapshot.js';
import { reduce, initialState, A } from '../../kch_tracker/static/js/core/reducer.js';
import { pendingText, pendingSavedText } from '../../kch_tracker/static/js/components/format.js';
import { offlineBannerText } from '../../kch_tracker/static/js/components/offline-banner.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

function memStorage() {
  const m = new Map();
  return {
    m,
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

function memIdb({ fail = false } = {}) {
  const m = new Map();
  const guard = async () => { if (fail) throw new Error('idb down'); };
  return {
    m,
    get: async (k) => { await guard(); return m.get(k); },
    put: async (k, v) => { await guard(); m.set(k, structuredClone(v)); },
    del: async (k) => { await guard(); m.delete(k); },
    keys: async () => { await guard(); return [...m.keys()]; },
  };
}

const T = (id, extra = {}) => ({ id, num: Number(id.slice(2)), title: 'Задача ' + id, status: 'Backlog', rank: Number(id.slice(2)), version: 1, archived: false, ...extra });
const DICTS = { status: [{ value: 'Backlog', sort_order: 1 }], type: [], priority: [], person: [{ value: 'Катя', sort_order: 1 }], stream: [] };

function liveState(user = 'Катя') {
  let s = reduce(initialState(), { type: A.BOOTSTRAP, data: { me: { name: user, is_admin: false, era: 'folklore' }, dicts: DICTS, tasks: [T('T-1'), T('T-2')], seq: 7, server_time: 'x', version: '1.0.0' } });
  // an optimistic edit must NOT leak into the snapshot (the outbox restores it by itself)
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch: { status: 'Done' }, cmdId: 'c1' });
  return s;
}

// ─── #1 offline start: the device copy ───────────────────────────────────────

test('snapshotFromState: the server side only (no overlay), round-trips through BOOTSTRAP', () => {
  const s = liveState();
  const snap = snapshotFromState(s, 1000);
  assert.equal(snap.v, SNAPSHOT_VERSION);
  assert.equal(snap.user, 'Катя');
  assert.equal(snap.seq, 7);
  assert.equal(snap.savedAt, 1000);
  assert.deepEqual(snap.data.tasks.map((t) => [t.id, t.status]), [['T-1', 'Backlog'], ['T-2', 'Backlog']]);
  const again = reduce(initialState(), { type: A.BOOTSTRAP, data: snapshotBootData(snap) });
  assert.equal(again.loaded, true);
  assert.equal(again.seq, 7);
  assert.equal(again.me.name, 'Катя');
  assert.deepEqual(Object.keys(again.tasks).sort(), ['T-1', 'T-2']);
  assert.equal(snapshotFromState(initialState()), null, 'nothing before the data is loaded');
});

test('isUsableSnapshot: version, owner, shape, age', () => {
  const snap = snapshotFromState(liveState(), 1000);
  assert.ok(isUsableSnapshot(snap, 'Катя', { now: 2000 }));
  assert.ok(isUsableSnapshot(snap, null, { now: 2000 }));
  assert.ok(!isUsableSnapshot(snap, 'Иван', { now: 2000 }), 'never someone else’s copy');
  assert.ok(!isUsableSnapshot({ ...snap, v: 99 }, 'Катя', { now: 2000 }));
  assert.ok(!isUsableSnapshot({ ...snap, data: { ...snap.data, tasks: null } }, 'Катя', { now: 2000 }));
  assert.ok(!isUsableSnapshot(snap, 'Катя', { now: 1000 + 31 * 24 * 3600 * 1000 }), 'too old');
  assert.ok(!isUsableSnapshot(null));
});

test('snapshot store (IndexedDB backend): one user per device, per-user key, clear', async () => {
  const storage = memStorage();
  const idb = memIdb();
  const st = createSnapshotStore({ idb, storage, now: () => 2000 });
  const katya = snapshotFromState(liveState('Катя'), 1000);
  const ivan = snapshotFromState(liveState('Иван'), 1500);
  assert.equal(await st.save(katya), true);
  assert.equal(st.lastUser(), 'Катя');
  assert.deepEqual([...idb.m.keys()], ['Катя']);
  assert.equal([...storage.m.keys()].some((k) => k.startsWith(SNAPSHOT_LS_PREFIX)), false, 'no second copy in localStorage');
  assert.equal((await st.loadLast()).user, 'Катя');
  assert.equal(await st.load('Иван'), null);
  await st.save(ivan); // another person on this device: the previous copy goes
  assert.deepEqual([...idb.m.keys()], ['Иван']);
  assert.equal(st.lastUser(), 'Иван');
  assert.equal(await st.load('Катя'), null);
  await st.clear();
  assert.equal(st.lastUser(), null);
  assert.equal(idb.m.size, 0);
  assert.equal(await st.loadLast(), null);
});

test('snapshot store: localStorage fallback with a size guard', async () => {
  const storage = memStorage();
  const st = createSnapshotStore({ idb: memIdb({ fail: true }), storage, now: () => 2000 });
  const snap = snapshotFromState(liveState('Катя'), 1000);
  assert.equal(await st.save(snap), true);
  assert.ok(storage.getItem(SNAPSHOT_LS_PREFIX + 'Катя'));
  assert.equal(storage.getItem(SNAPSHOT_USER_KEY), 'Катя');
  assert.deepEqual((await st.load('Катя')).data.tasks.map((t) => t.id), ['T-1', 'T-2']);
  // too big for the (shared) localStorage: not written, and an older copy of the same user is dropped
  const huge = { ...snap, data: { ...snap.data, tasks: [T('T-1', { comment: 'x'.repeat(SNAPSHOT_LS_MAX) })] } };
  assert.equal(await st.save(huge), false);
  assert.equal(storage.getItem(SNAPSHOT_LS_PREFIX + 'Катя'), null);
  // no storage at all: never throws
  const none = createSnapshotStore({});
  assert.equal(await none.save(snap), false);
  assert.equal(await none.loadLast(), null);
  await none.clear();
});

test('installSnapshotSaver: saves only a live session, throttled; stops on logout', async () => {
  let state = { ...liveState(), auth: 'authenticated', boot: { phase: 'ready' } };
  const subs = new Set();
  const store = { getState: () => state, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); } };
  const set = (patch) => { const prev = state; state = { ...state, ...patch }; for (const fn of subs) fn(state, prev); };
  const saved = [];
  const target = { save: async (s) => { saved.push(s); return true; } };
  const off = installSnapshotSaver({ store, target, delay: 5 });
  set({ tasks: { ...state.tasks, 'T-3': T('T-3') } });
  set({ tasks: { ...state.tasks, 'T-4': T('T-4') } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(saved.length, 1, 'one write for a burst');
  assert.deepEqual(saved[0].data.tasks.map((t) => t.id).sort(), ['T-1', 'T-2', 'T-3', 'T-4']);
  // the device copy on screen (boot not ready) is never written back
  set({ boot: { phase: 'offline' }, tasks: { ...state.tasks, 'T-5': T('T-5') } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(saved.length, 1);
  // a change right before the logout is dropped
  set({ boot: { phase: 'ready' }, tasks: { ...state.tasks, 'T-6': T('T-6') } });
  set({ auth: 'unauthenticated' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(saved.length, 1);
  off();
});

test('markSnapshotShown notifies the banner', () => {
  const seen = [];
  const off = onSnapshotShown((v) => seen.push(v && v.user));
  markSnapshotShown({ user: 'Катя', savedAt: 5 });
  markSnapshotShown({ user: 'Катя', savedAt: 5 }); // same → no second notification
  assert.deepEqual(shownSnapshot(), { user: 'Катя', savedAt: 5 });
  markSnapshotShown(null);
  off();
  assert.deepEqual(seen, ['Катя', null]);
});

test('offline banner and splash wording (#1, #9)', () => {
  const now = new Date(2026, 8, 30, 18, 0).getTime();
  const at = new Date(2026, 8, 30, 14, 2).getTime();
  const t = offlineBannerText({ savedAt: at, pending: 0, now });
  assert.equal(t.title, 'Нет связи с сервером');
  assert.equal(t.copy, 'Показаны данные, сохранённые на этом устройстве сегодня в 14:02.');
  assert.equal(t.pending, '');
  assert.equal(offlineBannerText({ savedAt: at, pending: 2, now }).pending, '2 изменения ждут отправки.');
  assert.equal(pendingSavedText(0), '');
  assert.equal(pendingSavedText(1), '1 изменение ждёт отправки — оно сохранено на этом устройстве и уйдёт, когда связь вернётся.');
  assert.equal(pendingSavedText(3), '3 изменения ждут отправки — они сохранены на этом устройстве и уйдут, когда связь вернётся.');
  assert.equal(pendingSavedText(11), '11 изменений ждут отправки — они сохранены на этом устройстве и уйдут, когда связь вернётся.');
  assert.ok(pendingSavedText(21).startsWith(pendingText(21) + ' — оно сохранено'));
});

// ─── #3 a renamed dictionary value keeps the filters working ─────────────────
import { renameFilterValues, applyRenames, recordRename, RENAMES_MAX } from '../../kch_tracker/static/js/core/dict-renames.js';
import { emptyFilters, applyFilters as applyF, closedThisWeek, paramsToFilters, filtersToParams } from '../../kch_tracker/static/js/core/model.js';

test('renameFilterValues: old → new in the kind\'s list (person → owner), same object when untouched', () => {
  const f = { ...emptyFilters(), stream: ['КЧ ММ', 'Марафон'], owner: ['Катя'] };
  const a = renameFilterValues(f, 'stream', 'КЧ ММ', 'КЧ ММ (ритейл)');
  assert.deepEqual(a.stream, ['КЧ ММ (ритейл)', 'Марафон']);
  assert.equal(a.owner, f.owner);
  assert.deepEqual(renameFilterValues(f, 'person', 'Катя', 'Екатерина').owner, ['Екатерина']);
  assert.equal(renameFilterValues(f, 'stream', 'Нет такого', 'X'), f);
  assert.equal(renameFilterValues(f, 'weird', 'КЧ ММ', 'X'), f);
  // renaming onto a value already in the list does not duplicate it
  assert.deepEqual(renameFilterValues(f, 'stream', 'КЧ ММ', 'Марафон').stream, ['Марафон']);
});

test('applyRenames: unknown values follow the remembered chain; known / «Без …» values stay', () => {
  const dicts = { stream: [{ value: 'C' }, { value: 'Марафон' }], person: [{ value: 'Екатерина' }] };
  let log = [];
  log = recordRename(log, { kind: 'stream', old: 'A', new: 'B', seq: 1 });
  log = recordRename(log, { kind: 'stream', old: 'B', new: 'C', seq: 2 });
  log = recordRename(log, { kind: 'person', old: 'Катя', new: 'Екатерина', seq: 3 });
  log = recordRename(log, { kind: 'stream', old: 'X', new: 'Y' });   // Y is gone too → X stays as it was
  const f = { ...emptyFilters(), stream: ['A', 'Марафон', '__none__', 'X'], owner: ['Катя'] };
  const out = applyRenames(f, log, dicts);
  assert.deepEqual(out.stream, ['C', 'Марафон', '__none__', 'X']);
  assert.deepEqual(out.owner, ['Екатерина']);
  assert.equal(applyRenames({ ...emptyFilters(), stream: ['C'] }, log, dicts).stream[0], 'C');
  const loop = [{ kind: 'stream', old: 'P', new: 'Q' }, { kind: 'stream', old: 'Q', new: 'P' }];
  assert.deepEqual(applyRenames({ ...emptyFilters(), stream: ['P'] }, loop, dicts).stream, ['P'], 'no endless loop');
  let big = [];
  for (let i = 0; i < RENAMES_MAX + 10; i++) big = recordRename(big, { kind: 'type', old: 't' + i, new: 't' + (i + 1) });
  assert.equal(big.length, RENAMES_MAX);
  assert.equal(recordRename(big, { kind: 'type', old: 'same', new: 'same' }), big);
});

// ─── #2 «Закрыто за неделю» is an exact filter ───────────────────────────────

test('closedWeek filter: final status closed since Monday (local day), archived only with the archive', () => {
  const D = { status: [{ value: 'Done', final: true }, { value: 'In Progress' }] };
  const today = '2026-09-30';              // Wednesday; Monday = 28.09
  const at = (d, h = 12) => new Date(2026, 8, d, h).toISOString();
  const tasks = [
    { id: 'T-1', status: 'Done', closed_at: at(28, 0), archived: false },   // Monday 00:xx local → in
    { id: 'T-2', status: 'Done', closed_at: at(27, 23), archived: false },  // Sunday → out
    { id: 'T-3', status: 'In Progress', closed_at: at(29), archived: false }, // reopened → out
    { id: 'T-4', status: 'Done', closed_at: at(29), archived: true },       // archived → only with the archive
    { id: 'T-5', status: 'Done', closed_at: null, archived: false },
  ];
  assert.deepEqual(tasks.filter((t) => closedThisWeek(t, D, today)).map((t) => t.id), ['T-1', 'T-4']);
  const ids = (f) => applyF(tasks, { ...emptyFilters(), ...f }, D, today).map((t) => t.id);
  assert.deepEqual(ids({ closedWeek: true }), ['T-1']);
  assert.deepEqual(ids({ closedWeek: true, archived: 'show' }), ['T-1', 'T-4']);
  assert.deepEqual(ids({ closedWeek: true, archived: 'only' }), ['T-4']);
  assert.equal(paramsToFilters('closedWeek=1').closedWeek, true);
  assert.equal(filtersToParams({ closedWeek: true }).toString(), 'closedWeek=1');
});

// ─── #8 Quick Find: ids typed any way, people before substrings ──────────────
import { searchTasks, idQueryNumber, personMatch } from '../../kch_tracker/static/js/components/ui-helpers.js';

test('idQueryNumber: Latin / Cyrillic Т / Russian-layout «е-» / leading zeros', () => {
  for (const w of ['T-12', 't12', '12', 'Т-12', 'т12', 'е-12', 'T-012']) assert.equal(idQueryNumber(w), 12, w);
  assert.equal(idQueryNumber('T-05'), 5);
  for (const w of ['е12', 'т-1а', 'T12x', 'отчёт', '']) assert.equal(idQueryNumber(w), null, w);
});

test('searchTasks: «т-12» finds T-12, «T-5» finds an imported T-05, «иван» ranks Иван’s tasks above «обслуживания»', () => {
  const tasks = [
    { id: 'T-69', title: 'Регламент обслуживания касс', owner: 'Аида', updated_at: '2026-09-29T00:00:00Z' },
    { id: 'T-3', title: 'Сверка численности', owner: 'Иван', updated_at: '2026-09-01T00:00:00Z' },
    { id: 'T-05', title: 'Импортированная', owner: 'Катя', updated_at: '2026-09-01T00:00:00Z' },
    { id: 'T-12', title: 'Пропуски данных', owner: 'Юля', updated_at: '2026-09-01T00:00:00Z' },
    { id: 'T-120', title: 'Другая', owner: 'Юля', updated_at: '2026-09-02T00:00:00Z' },
  ];
  assert.deepEqual(searchTasks(tasks, 'т-12').map((t) => t.id), ['T-12', 'T-120']);
  assert.deepEqual(searchTasks(tasks, 'Т12').map((t) => t.id)[0], 'T-12');
  assert.deepEqual(searchTasks(tasks, 'T-5').map((t) => t.id), ['T-05']);
  assert.deepEqual(searchTasks(tasks, 'иван').map((t) => t.id), ['T-3', 'T-69']);
  assert.equal(personMatch('Иван', 'ива'), true);
  assert.equal(personMatch('Анна Иванова', 'иван'), true);
  assert.equal(personMatch('Иван', 'ван'), false);
});

// ─── #13 the feed folds a burst of quick edits of one task by one person ─────
import { groupQuickEdits, GROUP_WINDOW_MS } from '../../kch_tracker/static/js/views/feed-groups.js';

test('groupQuickEdits: adjacent edits of one task by one person within 5 min → one item with the net changes', () => {
  const at = (min) => new Date(Date.UTC(2026, 8, 30, 10, min)).toISOString();
  const U = (seq, min, task, actor, changes, extra = {}) => ({ seq, ts: at(min), type: 'task.updated', entity_id: task, actor, cmd_id: 'c' + seq, payload: { changes }, ...extra });
  const evs = [                                   // newest first, like the feed
    U(9, 14, 'T-1', 'Юля', { status: ['Review', 'Done'] }),
    U(8, 13, 'T-1', 'Юля', { status: ['In Progress', 'Review'], progress: ['a', 'b'] }),
    U(7, 12, 'T-1', 'Юля', { progress: [null, 'a'] }),
    U(6, 5, 'T-1', 'Юля', { priority: ['1', '2'] }),              // 9 min before the newest → its own item
    U(5, 4, 'T-2', 'Юля', { status: ['A', 'B'] }),
    U(4, 4, 'T-2', 'Иван', { status: ['B', 'C'] }),                // another person
    U(3, 3, 'T-3', 'Иван', { archived: [false, true] }),           // archive ≠ edit
    U(2, 3, 'T-3', 'Иван', { status: ['X', 'Y'] }),
    U(1, 2, 'T-4', 'Аида', { stream: ['A', 'B'] }, { cmd_id: null }),  // a rename cascade: never folded
    U(0, 2, 'T-4', 'Аида', { stream: ['B', 'C'] }, { cmd_id: null }),
  ];
  const out = groupQuickEdits(evs);
  assert.deepEqual(out.map((e) => e.seq), [9, 6, 5, 4, 3, 2, 1, 0]);
  assert.deepEqual(out[0].grouped, [9, 8, 7]);
  assert.deepEqual(out[0].payload.changes, { progress: [null, 'b'], status: ['In Progress', 'Done'] });
  assert.equal(out[1].grouped, undefined);
  assert.equal(GROUP_WINDOW_MS, 300000);
  // a field that ended where it started is dropped from the net changes
  const back = groupQuickEdits([U(2, 1, 'T-9', 'Юля', { status: ['B', 'A'] }), U(1, 0, 'T-9', 'Юля', { status: ['A', 'B'], owner: ['x', 'y'] })]);
  assert.deepEqual(back[0].payload.changes, { owner: ['x', 'y'] });
  assert.deepEqual(groupQuickEdits([]), []);
});
