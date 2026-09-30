// node --test tests/js/  — api.js outbox: ordering, backoff math, retry/drop/auth classification,
// same cmd_id on retries, rollback on refusal, persistence (restore / owner / multi-tab merge).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOutbox, backoffDelay, classifyStatus, mergeOutbox, ApiError, BACKOFF_MIN_MS, BACKOFF_MAX_MS,
  rebaseAfterDrop, coalesceAfterConflict, liveLeaseIds, describeCommand,
} from '../../kch_tracker/static/js/core/api.js';
import {
  A, initialState, buildUpdateCommand, visibleTask,
} from '../../kch_tracker/static/js/core/reducer.js';
import { shellReduce as reduce } from '../../kch_tracker/static/js/core/store.js';

// ─── fixtures ────────────────────────────────────────────────────────────────

function task(id, o = {}) {
  const num = parseInt(id.slice(2), 10);
  return {
    id, num, title: 'Задача ' + id, stream: null, jira: null, type: null, status: 'Backlog', owner: 'Аня',
    priority: null, start_date: null, end_date: null, deadline: null, depends_on: null, progress: null,
    comment: null, archived: false, rank: num, created_at: '2026-09-01T09:00:00.000Z', created_by: 'Аня',
    updated_at: '2026-09-01T09:00:00.000Z', updated_by: 'Аня', closed_at: null, version: 1, ...o,
  };
}

const DICTS = {
  status: ['Backlog', 'In Progress', 'Review', 'Done'].map((v, i) => ({ kind: 'status', value: v, color: null, sort_order: i + 1, active: true, final: v === 'Done', extra: {} })),
  person: [{ kind: 'person', value: 'Аня', color: null, sort_order: 1, active: true, final: false, extra: {} }],
  stream: [], type: [], priority: [],
};

function makeStore() {
  let s = reduce(initialState(), {
    type: A.BOOTSTRAP,
    data: { me: { name: 'Аня', is_admin: true, era: 'red' }, dicts: DICTS, tasks: [task('T-1'), task('T-2')], seq: 10 },
  });
  const listeners = new Set();
  return {
    getState: () => s,
    dispatch: (a) => { const prev = s; s = reduce(s, a); if (s !== prev) for (const fn of listeners) fn(s, prev); },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/** Fake clock: timers run only when advanced. */
function makeClock() {
  let t = 1_000_000;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer(fn, ms) { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    pendingDelays() { return [...timers.values()].map((x) => x.at - t).sort((a, b) => a - b); },
    async advance(ms) {
      const until = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= until).sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        const [id, x] = due[0];
        timers.delete(id);
        t = x.at;
        x.fn();
        await settle();
      }
      t = until;
      await settle();
    },
  };
}

function makeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

/** Transport scripted per call: each entry is a response object or an ApiError to throw. */
function makeTransport(script = []) {
  const calls = [];
  const queue = [...script];
  const post = async (cmd) => {
    calls.push(JSON.parse(JSON.stringify(cmd)));
    const next = queue.length ? queue.shift() : 'ok';
    await settle();
    if (next instanceof ApiError) throw next;
    if (next === 'ok') return { ok: true, result: 'applied', seq: null, event: null, task: null, conflicts: [] };
    return typeof next === 'function' ? next(cmd) : next;
  };
  return { post, calls, queue };
}

const net = () => new ApiError({ status: 0, code: 'network', message: 'Нет связи с сервером' });
const http = (status, code = 'x') => new ApiError({ status, code, message: 'err ' + status });

function setup({ script, storage, onDrop, onAuth, onStuck, onRecovered, tabId, clock: sharedClock } = {}) {
  const store = makeStore();
  const clock = sharedClock || makeClock();
  const tr = makeTransport(script);
  const ob = createOutbox({
    getState: store.getState, dispatch: store.dispatch, post: tr.post, storage: storage || null,
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
    setBeat: () => null, clearBeat: () => {}, // lease beats are driven by hand (onStorage / flush)
    backoff: (n) => backoffDelay(n), onDrop, onAuth, onStuck, onRecovered, tabId,
  });
  store.subscribe((s) => ob.onState(s));
  return { store, clock, tr, ob };
}

function update(store, id, patch, cmdId) {
  const cmd = buildUpdateCommand(store.getState(), id, patch, { cmdId });
  store.dispatch({ type: A.OPTIMISTIC_UPDATE, id, patch, cmdId, cmd });
  return cmd;
}

// ─── pure helpers ────────────────────────────────────────────────────────────

test('backoffDelay: 1s → 2s → 4s … capped at 30s; jitter stays within bounds', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 50].map((n) => backoffDelay(n)), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.equal(backoffDelay(0), BACKOFF_MIN_MS);
  assert.equal(backoffDelay('x'), BACKOFF_MIN_MS);
  assert.equal(backoffDelay(1e9), BACKOFF_MAX_MS);
  for (let n = 1; n < 10; n++) {
    const base = backoffDelay(n);
    const lo = backoffDelay(n, { jitter: 0.1, random: () => 0 });
    const hi = backoffDelay(n, { jitter: 0.1, random: () => 0.999999 });
    assert.ok(lo >= base * 0.9 - 1 && lo <= base, `${n}: ${lo}`);
    assert.ok(hi <= Math.min(BACKOFF_MAX_MS, base * 1.1 + 1) && hi >= base - 1, `${n}: ${hi}`);
  }
});

test('classifyStatus: 2xx ok, 401 auth, network/408/429/5xx retry, other 4xx drop', () => {
  assert.equal(classifyStatus(200), 'ok');
  assert.equal(classifyStatus(401), 'auth');
  for (const s of [0, 408, 429, 500, 502, 503, 504]) assert.equal(classifyStatus(s), 'retry', String(s));
  for (const s of [400, 403, 404, 409, 413, 415, 422]) assert.equal(classifyStatus(s), 'drop', String(s));
});

test('mergeOutbox keeps other tabs\' commands first, drops dup ids and my resolved ones', () => {
  const a = { cmd_id: 'a' }, b = { cmd_id: 'b' }, c = { cmd_id: 'c' }, mineDone = { cmd_id: 'd' };
  assert.deepEqual(mergeOutbox([a, b, mineDone], [b, c], new Set(['b', 'c', 'd'])).map((x) => x.cmd_id), ['a', 'b', 'c']);
  assert.deepEqual(mergeOutbox(null, [c], new Set()).map((x) => x.cmd_id), ['c']);
  assert.deepEqual(mergeOutbox([{ nope: 1 }, a], [], new Set()).map((x) => x.cmd_id), ['a']);
});

// ─── sending ─────────────────────────────────────────────────────────────────

test('commands are sent strictly in order, one in flight, and resolve with the response', async () => {
  const { store, tr, ob } = setup();
  let inflight = 0, maxInflight = 0;
  const orig = tr.post;
  const post = async (cmd) => { inflight++; maxInflight = Math.max(maxInflight, inflight); try { return await orig(cmd); } finally { inflight--; } };
  const ob2 = createOutbox({ getState: store.getState, dispatch: store.dispatch, post });
  const c1 = update(store, 'T-1', { status: 'In Progress' }, 'c1');
  const c2 = update(store, 'T-1', { status: 'Review' }, 'c2');
  const c3 = update(store, 'T-2', { title: 'Новое' }, 'c3');
  const ps = [ob2.send(c1), ob2.send(c2), ob2.send(c3)];
  const rs = await Promise.all(ps);
  assert.deepEqual(tr.calls.map((c) => c.cmd_id), ['c1', 'c2', 'c3']);
  assert.equal(maxInflight, 1);
  assert.ok(rs.every((r) => r.result === 'applied'));
  assert.equal(store.getState().pending.length, 0);
  // chained CAS: the second edit's `from` is the first edit's `to`
  assert.deepEqual(tr.calls[1].changes.status, { from: 'In Progress', to: 'Review' });
  void ob;
});

test('network errors keep the command queued with 1s, 2s, 4s backoff and the SAME cmd_id', async () => {
  const { store, clock, tr, ob } = setup({ script: [net(), net(), net(), 'ok'] });
  const c1 = update(store, 'T-1', { status: 'Review' }, 'c1');
  let done = null;
  ob.send(c1).then((r) => { done = r; });
  await settle(); await settle();
  assert.equal(tr.calls.length, 1);
  assert.deepEqual(clock.pendingDelays(), [1000]);
  assert.equal(store.getState().pending.length, 1);
  assert.equal(visibleTask(store.getState(), 'T-1').status, 'Review'); // overlay stays while queued
  await clock.advance(999);
  assert.equal(tr.calls.length, 1);
  await clock.advance(1);
  assert.equal(tr.calls.length, 2);
  assert.deepEqual(clock.pendingDelays(), [2000]);
  await clock.advance(2000);
  assert.equal(tr.calls.length, 3);
  assert.deepEqual(clock.pendingDelays(), [4000]);
  assert.equal(ob.info().attempt, 3);
  await clock.advance(4000);
  assert.equal(tr.calls.length, 4);
  assert.ok(tr.calls.every((c) => c.cmd_id === 'c1'));
  assert.equal(done.result, 'applied');
  assert.equal(ob.info().attempt, 0);
  assert.equal(store.getState().pending.length, 0);
});

test('408 / 429 / 5xx are retried; flush() cancels the backoff wait (online / SSE reconnect)', async () => {
  const { store, clock, tr, ob } = setup({ script: [http(503), http(429), http(408), 'ok'] });
  ob.send(update(store, 'T-1', { status: 'Review' }, 'c1'));
  await settle(); await settle();
  assert.deepEqual(clock.pendingDelays(), [1000]);
  ob.flush(); await settle(); await settle();
  assert.equal(tr.calls.length, 2);
  assert.deepEqual(clock.pendingDelays(), [2000]);
  ob.flush(); await settle(); await settle();
  assert.equal(tr.calls.length, 3);
  ob.flush(); await settle(); await settle();
  assert.equal(tr.calls.length, 4);
  assert.equal(store.getState().pending.length, 0);
});

test('a refused command (4xx) is dropped, rolled back, rejected — and the rest still goes', async () => {
  const drops = [];
  const { store, tr, ob } = setup({ script: [http(422, 'validation'), 'ok'], onDrop: (e, c) => drops.push([e.status, c.cmd_id]) });
  const c1 = update(store, 'T-1', { status: 'Review' }, 'c1');
  const c2 = update(store, 'T-2', { title: 'Ок' }, 'c2');
  const p1 = ob.send(c1);
  const p2 = ob.send(c2);
  await assert.rejects(p1, (e) => e.status === 422);
  assert.equal((await p2).result, 'applied');
  assert.deepEqual(tr.calls.map((c) => c.cmd_id), ['c1', 'c2']);
  assert.deepEqual(drops, [[422, 'c1']]);
  assert.equal(visibleTask(store.getState(), 'T-1').status, 'Backlog'); // rolled back
  assert.equal(store.getState().pending.length, 0);
});

test('401 pauses the outbox (command kept); resume() sends it', async () => {
  const auth = [];
  const { store, tr, ob } = setup({ script: [http(401, 'unauthenticated'), 'ok'], onAuth: (e) => auth.push(e.status) });
  const p = ob.send(update(store, 'T-1', { status: 'Review' }, 'c1'));
  await settle(); await settle();
  assert.deepEqual(auth, [401]);
  assert.equal(ob.info().paused, true);
  assert.equal(store.getState().pending.length, 1);
  await ob.flush();
  assert.equal(tr.calls.length, 1, 'paused: flush does nothing');
  await ob.resume();
  assert.equal((await p).result, 'applied');
  assert.equal(tr.calls.length, 2);
  assert.equal(tr.calls[1].cmd_id, 'c1');
});

test('commands appended by the reducer itself (edits of a pending create) are flushed too', async () => {
  const { store, tr, ob } = setup({
    script: [(cmd) => ({ ok: true, result: 'applied', seq: 11, event: null, task: task('T-3', { title: cmd.data.title }), conflicts: [] }), 'ok'],
  });
  store.dispatch({ type: A.OPTIMISTIC_CREATE, cmdId: 'cr', task: { title: 'Новая', status: 'Backlog' } });
  store.dispatch({ type: A.OPTIMISTIC_UPDATE, id: 'tmp-cr', patch: { status: 'Review' }, cmdId: 'e1' });
  await ob.send({ cmd_id: 'cr', type: 'task.create', data: { title: 'Новая' } });
  await settle(); await settle(); await settle();
  assert.deepEqual(tr.calls.map((c) => c.cmd_id), ['cr', 'cr:e']);
  assert.deepEqual(tr.calls[1].changes.status, { from: 'Backlog', to: 'Review' });
});

// ─── persistence ─────────────────────────────────────────────────────────────

test('the outbox is persisted and restored after a reload (overlay rebuilt), then flushed once', async () => {
  const storage = makeStorage();
  const a = setup({ script: [net()], storage, tabId: 'tab1' });
  a.ob.restore('Аня');
  a.ob.send(update(a.store, 'T-1', { status: 'Review' }, 'c1'));
  a.ob.send(update(a.store, 'T-1', { title: 'Офлайн' }, 'c2'));
  await settle(); await settle();
  const saved = JSON.parse(storage.getItem('kch_outbox'));
  assert.deepEqual(saved.map((c) => c.cmd_id), ['c1', 'c2']);
  assert.equal(storage.getItem('kch_outbox_owner'), 'Аня');
  assert.deepEqual(JSON.parse(storage.getItem('kch_outbox_lease')).tab1.ids, ['c1', 'c2']);

  // "reload" of the same tab (same sessionStorage tab id): a fresh store + outbox on the same storage
  const b = setup({ storage, tabId: 'tab1' });
  assert.deepEqual(b.ob.restore('Аня'), { restored: 2, discarded: 0 });
  assert.equal(visibleTask(b.store.getState(), 'T-1').status, 'Review');
  assert.equal(visibleTask(b.store.getState(), 'T-1').title, 'Офлайн');
  await b.ob.flush();
  await settle();
  assert.deepEqual(b.tr.calls.map((c) => c.cmd_id), ['c1', 'c2']);
  assert.equal(storage.getItem('kch_outbox'), null);
  assert.equal(storage.getItem('kch_outbox_lease'), null);
});

test('another user\'s persisted outbox is discarded at restore', () => {
  const storage = makeStorage({ kch_outbox: JSON.stringify([{ cmd_id: 'x', type: 'task.update', task_id: 'T-1', changes: { title: { from: 'a', to: 'b' } } }]), kch_outbox_owner: 'Боря' });
  const { store, ob } = setup({ storage });
  assert.deepEqual(ob.restore('Аня'), { restored: 0, discarded: 1 });
  assert.equal(store.getState().pending.length, 0);
  assert.equal(storage.getItem('kch_outbox'), null);
});

test('two tabs sharing localStorage do not overwrite each other\'s queued commands', async () => {
  const storage = makeStorage();
  const a = setup({ script: [net(), net(), net()], storage });
  const b = setup({ script: [net(), net(), net()], storage });
  a.ob.restore('Аня');
  b.ob.restore('Аня');
  a.ob.send(update(a.store, 'T-1', { status: 'Review' }, 'a1'));
  await settle(); await settle();
  b.ob.send(update(b.store, 'T-2', { status: 'Done' }, 'b1'));
  await settle(); await settle();
  assert.deepEqual(JSON.parse(storage.getItem('kch_outbox')).map((c) => c.cmd_id), ['a1', 'b1']);
});

test('clear() empties the outbox, rejects waiters with code cancelled and rolls back', async () => {
  const storage = makeStorage();
  const { store, ob } = setup({ script: [net()], storage });
  ob.restore('Аня');
  const p = ob.send(update(store, 'T-1', { status: 'Review' }, 'c1'));
  await settle(); await settle();
  ob.clear();
  await assert.rejects(p, (e) => e.code === 'cancelled');
  assert.equal(store.getState().pending.length, 0);
  assert.equal(visibleTask(store.getState(), 'T-1').status, 'Backlog');
  assert.equal(storage.getItem('kch_outbox'), null);
});

// ─── review fixes: rebase, coalescing, stuck commands, owner switch, tab leases ─────────────

const upd = (id, task, changes, extra = {}) => ({ cmd_id: id, type: 'task.update', task_id: task, changes, ...extra });

test('rebaseAfterDrop: the next edit of a refused field chains on the refused one\'s `from` again (pure)', () => {
  const c1 = upd('c1', 'T-1', { progress: { from: null, to: 'a' }, status: { from: 'Backlog', to: 'Review' } });
  const c2 = upd('c2', 'T-1', { progress: { from: 'a', to: 'b' } });
  const c3 = upd('c3', 'T-1', { progress: { from: 'b', to: 'c' } });
  const other = upd('o', 'T-2', { progress: { from: 'a', to: 'z' } });
  const out = rebaseAfterDrop([other, c2, c3], c1);
  assert.deepEqual(out[1].changes.progress, { from: null, to: 'b' });
  assert.equal(out[2], c3, 'c3 still chains on c2 (which will apply)');
  assert.equal(out[0], other, 'another task is untouched');
  assert.equal(rebaseAfterDrop([c3], upd('x', 'T-1', { title: { from: 'q', to: 'w' } }))[0], c3);
  const list = [c2];
  assert.equal(rebaseAfterDrop(list, { cmd_id: 'k', type: 'task.create', data: {} }), list);
});

test('a refused command does not make the later chained edits conflict with ourselves', async () => {
  const drops = [];
  const { store, tr, ob } = setup({ script: [http(422, 'validation'), 'ok', 'ok'], onDrop: (e, c) => drops.push(c.cmd_id) });
  const p1 = ob.send(update(store, 'T-1', { progress: 'c1' }, 'c1'));
  const p2 = ob.send(update(store, 'T-1', { progress: 'c2' }, 'c2'));
  const p3 = ob.send(update(store, 'T-1', { progress: 'c3' }, 'c3'));
  await assert.rejects(p1);
  await p2; await p3;
  assert.deepEqual(drops, ['c1']);
  assert.deepEqual(tr.calls.map((c) => [c.cmd_id, c.changes.progress]), [
    ['c1', { from: null, to: 'c1' }], ['c2', { from: null, to: 'c2' }], ['c3', { from: 'c2', to: 'c3' }],
  ]);
});

test('coalesceAfterConflict removes the losing fields from later edits of the same task (pure)', () => {
  const c1 = upd('c1', 'T-1', { status: { from: 'Backlog', to: 'In Progress' } });
  const c2 = upd('c2', 'T-1', { status: { from: 'In Progress', to: 'Review' }, title: { from: 'a', to: 'b' } });
  const c3 = upd('c3', 'T-1', { status: { from: 'Review', to: 'Done' } });
  const f = upd('f', 'T-1', { status: { from: 'x', to: 'y' } }, { force: true });
  const o = upd('o', 'T-2', { status: { from: 'Backlog', to: 'Done' } });
  const r = coalesceAfterConflict([c2, o, c3, f], c1, ['status']);
  assert.deepEqual(r.pending.map((c) => c.cmd_id), ['c2', 'o', 'f']);
  assert.deepEqual(Object.keys(r.pending[0].changes), ['title']);
  assert.deepEqual(r.latest, { status: 'Done' });
  assert.deepEqual(r.removed.map((c) => c.cmd_id), ['c3']);
  assert.deepEqual(r.dropOverlay, [{ taskId: 'T-1', field: 'status', cmdId: 'c2' }, { taskId: 'T-1', field: 'status', cmdId: 'c3' }]);
  assert.equal(coalesceAfterConflict([o], c1, ['status']), null);
});

test('a burst of edits losing to one remote change gives ONE conflict with the latest value', async () => {
  const conflictResp = (cmd) => ({
    ok: true, result: 'conflict', seq: null, event: null,
    task: { ...store0.getState().tasks['T-1'], status: 'Done', version: 2, updated_by: 'Боря' },
    conflicts: [{ field: 'status', yours: cmd.changes.status.to, theirs: 'Done', by: 'Боря', at: '2026-09-30T10:00:00.000Z' }],
  });
  let store0;
  const env = setup({ script: [conflictResp, 'ok'] });
  store0 = env.store;
  const { store, tr, ob } = env;
  const p1 = ob.send(update(store, 'T-1', { status: 'In Progress' }, 'c1'));
  const p2 = ob.send(update(store, 'T-1', { status: 'Review', title: 'Новое' }, 'c2'));
  const p3 = ob.send(update(store, 'T-1', { status: 'Backlog' }, 'c3'));
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.result, 'conflict');
  assert.equal(r3.result, 'conflict', 'the folded command resolves too');
  assert.equal(r2.result, 'applied', 'c2 still carries its title change');
  assert.deepEqual(tr.calls.map((c) => [c.cmd_id, Object.keys(c.changes)]), [['c1', ['status']], ['c2', ['title']]]);
  const cs = store.getState().conflicts;
  assert.equal(cs.length, 1);
  assert.deepEqual(cs[0].conflicts.map((c) => [c.field, c.yours, c.theirs]), [['status', 'Backlog', 'Done']]);
  assert.equal(visibleTask(store.getState(), 'T-1').status, 'Done', 'no stale optimistic status left');
  assert.equal(store.getState().pending.length, 0);
});

test('a conflict whose latest queued value equals theirs needs no dialog', async () => {
  const env = setup({
    script: [(cmd) => ({
      ok: true, result: 'conflict', seq: null, event: null, task: { ...env.store.getState().tasks['T-1'], status: 'Done', version: 2 },
      conflicts: [{ field: 'status', yours: cmd.changes.status.to, theirs: 'Done', by: 'Боря', at: null }],
    })],
  });
  const { store, ob } = env;
  ob.send(update(store, 'T-1', { status: 'Review' }, 'c1'));
  await ob.send(update(store, 'T-1', { status: 'Done' }, 'c2'));
  assert.equal(store.getState().conflicts.length, 0);
});

test('a command the server keeps failing on is reported once; discard() drops it and the queue moves on', async () => {
  const stuck = [];
  const recovered = [];
  const { store, clock, tr, ob } = setup({
    script: [http(500), http(500), net(), http(502), http(500), http(500), 'ok'],
    onStuck: (e, c, n) => stuck.push([c.cmd_id, n]), onRecovered: (c) => recovered.push(c.cmd_id),
  });
  const p1 = ob.send(update(store, 'T-1', { progress: 'poison' }, 'c1'));
  const p2 = ob.send(update(store, 'T-2', { progress: 'innocent' }, 'c2'));
  await settle(); await settle();
  await clock.advance(1000); await clock.advance(2000); await clock.advance(4000);
  assert.deepEqual(stuck, [], 'a network error (offline) does not count');
  await clock.advance(8000);
  assert.deepEqual(stuck, [['c1', 4]]);
  await clock.advance(16000);
  assert.deepEqual(stuck, [['c1', 4]], 'reported once');
  assert.equal(ob.info().stuck, 'c1');
  assert.equal(ob.discard('c1'), true);
  await assert.rejects(p1, (e) => e.code === 'cancelled');
  assert.equal((await p2).result, 'applied');
  assert.equal(visibleTask(store.getState(), 'T-1').progress, null, 'rolled back');
  assert.deepEqual(tr.calls.slice(-1).map((c) => c.cmd_id), ['c2']);
  assert.deepEqual(recovered, ['c1']);
  assert.equal(ob.discard('nope'), false);
});

test('restore() for a DIFFERENT user drops the commands still queued in memory for the previous one', async () => {
  const storage = makeStorage();
  const { store, tr, ob } = setup({ script: [http(401, 'unauthenticated'), 'ok'], storage });
  ob.restore('Аня');
  const p = ob.send(update(store, 'T-1', { comment: 'Аня офлайн' }, 'c1'));
  await settle(); await settle();
  assert.equal(ob.info().paused, true);
  assert.deepEqual(ob.restore('Боря'), { restored: 0, discarded: 1 });
  await assert.rejects(p, (e) => e.code === 'cancelled');
  assert.equal(store.getState().pending.length, 0);
  assert.equal(visibleTask(store.getState(), 'T-1').comment, null);
  await ob.flush(); await settle();
  assert.equal(tr.calls.length, 1, 'never sent under the new user');
  assert.equal(storage.getItem('kch_outbox'), null);
});

test('liveLeaseIds: only other tabs with a fresh lease hold commands (pure)', () => {
  const lease = { a: { ts: 1000, ids: ['x'] }, b: { ts: 10, ids: ['y'] }, me: { ts: 1000, ids: ['z'] }, bad: 3 };
  assert.deepEqual([...liveLeaseIds(lease, { tabId: 'me', now: 1100, ttl: 500 })], ['x']);
  assert.deepEqual([...liveLeaseIds(null)], []);
});

test('commands of a closed tab are adopted and sent by a live tab; a live tab\'s are not', async () => {
  const storage = makeStorage();
  const clock = makeClock();
  const a = setup({ script: [net(), net(), net()], storage, tabId: 'A', clock });
  const b = setup({ script: ['ok', 'ok'], storage, tabId: 'B', clock });
  a.ob.restore('Аня');
  b.ob.restore('Аня');
  a.ob.send(update(a.store, 'T-1', { comment: 'из вкладки A' }, 'a1'));
  await settle(); await settle();
  b.ob.onStorage('kch_outbox');
  assert.equal(b.store.getState().pending.length, 0, 'A is alive: its command stays with A');
  a.ob.release(); // tab A is closed (pagehide)
  b.ob.onStorage('kch_outbox_lease');
  await settle(); await settle();
  assert.equal(b.tr.calls.length, 0, 'adopted only after the grace period (other writes may still be on their way)');
  await clock.advance(1500);
  await settle(); await settle(); await settle();
  assert.deepEqual(b.tr.calls.map((c) => c.cmd_id), ['a1']);
  assert.equal(b.store.getState().pending.length, 0);
  assert.equal(storage.getItem('kch_outbox'), null, 'delivered by B → gone from the shared storage');
});

test('a crashed tab (no pagehide) loses its lease after the TTL; flush() adopts its commands', async () => {
  const storage = makeStorage();
  const clock = makeClock();
  const a = setup({ script: [net(), net()], storage, tabId: 'A', clock });
  const b = setup({ script: ['ok'], storage, tabId: 'B', clock });
  a.ob.restore('Аня');
  b.ob.restore('Аня');
  a.ob.send(update(a.store, 'T-2', { comment: 'A упала' }, 'a1'));
  await settle(); await settle();
  a.ob.pause(); // "crashed": no more beats or retries
  await clock.advance(31000);
  await b.ob.flush(); await settle(); await settle();
  await clock.advance(1500); await settle(); await settle();
  assert.deepEqual(b.tr.calls.map((c) => c.cmd_id), ['a1']);
});

test('clear() (logout) removes only this tab\'s commands from the shared storage', async () => {
  const storage = makeStorage();
  const clock = makeClock();
  const a = setup({ script: [net(), net()], storage, tabId: 'A', clock });
  const b = setup({ script: [net(), net()], storage, tabId: 'B', clock });
  a.ob.restore('Аня');
  b.ob.restore('Аня');
  a.ob.send(update(a.store, 'T-1', { comment: 'A' }, 'a1'));
  await settle(); await settle();
  b.ob.send(update(b.store, 'T-2', { comment: 'B' }, 'b1')).catch(() => {});
  await settle(); await settle();
  b.ob.clear();
  assert.deepEqual(JSON.parse(storage.getItem('kch_outbox')).map((c) => c.cmd_id), ['a1']);
  assert.equal(storage.getItem('kch_outbox_owner'), 'Аня');
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem('kch_outbox_lease'))), ['A']);
  assert.equal(a.store.getState().pending.length, 1);
});

test('describeCommand names what a queued command changes', () => {
  assert.equal(describeCommand(upd('x', 'T-12', { status: { from: 'a', to: 'b' }, progress: { from: null, to: 'p' } })), 'T-12 · Статус, Прогресс');
  assert.equal(describeCommand({ type: 'task.create', data: { title: 'Новая' } }), 'новая задача «Новая»');
  assert.equal(describeCommand(null), '');
});

test('a stuck command is reported only while the connection is otherwise healthy; discard() of an in-flight one drops it after that attempt', async () => {
  const stuck = [];
  let healthy = false;
  const store = makeStore();
  const clock = makeClock();
  let release = null;
  const calls = [];
  const post = (cmd) => {
    calls.push(cmd.cmd_id);
    if (calls.length === 6) return new Promise((resolve, reject) => { release = () => reject(http(500)); });
    return Promise.reject(http(502));
  };
  const ob = createOutbox({
    getState: store.getState, dispatch: store.dispatch, post, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    now: clock.now, setBeat: () => null, clearBeat: () => {}, backoff: (n) => backoffDelay(n),
    onStuck: (e, c) => stuck.push(c.cmd_id), isHealthy: () => healthy,
  });
  const p = ob.send(update(store, 'T-1', { progress: 'x' }, 'c1'));
  await settle(); await settle();
  for (const ms of [1000, 2000, 4000]) await clock.advance(ms);
  assert.deepEqual(stuck, [], 'an outage (connection not healthy) is not «this change cannot be saved»');
  healthy = true;
  await clock.advance(8000);
  assert.deepEqual(stuck, ['c1']);
  await clock.advance(16000);            // 6th attempt is now in flight
  assert.equal(calls.length, 6);
  assert.equal(ob.discard('c1'), true);
  assert.equal(store.getState().pending.length, 1, 'still on the wire');
  release();
  await assert.rejects(p, (e) => e.code === 'cancelled');
  assert.equal(store.getState().pending.length, 0);
  assert.equal(visibleTask(store.getState(), 'T-1').progress, null);
});
