// node --test tests/js/  — store.js: recently-changed timing, foreign-event detection, onTx ordering,
// shell slice (auth / boot / ui), theme resolution, toasts; sync.js pure decision helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  store, S, onTx, onBootstrap, createRecentTracker, isForeignEvent, isRecentlyChanged, normalizeUi,
  resolveTheme, setUi, pushToast, dismissToast, shallowEqual, FLASH_MS, UI_DEFAULTS, __resetStoreForTests,
} from '../../kch_tracker/static/js/core/store.js';
import { A } from '../../kch_tracker/static/js/core/reducer.js';
import {
  recordFailure, shouldPoll, sseRetryDelay, streamUrl, FAILURE_WINDOW_MS, FAILURES_TO_POLL,
} from '../../kch_tracker/static/js/core/sync.js';

function task(id, o = {}) {
  const num = parseInt(id.slice(2), 10);
  return {
    id, num, title: 'Задача ' + id, stream: null, jira: null, type: null, status: 'Backlog', owner: 'Аня',
    priority: null, start_date: null, end_date: null, deadline: null, depends_on: null, progress: null,
    comment: null, archived: false, rank: num, created_at: 'x', created_by: 'Аня', updated_at: 'x',
    updated_by: 'Аня', closed_at: null, version: 1, ...o,
  };
}

function boot() {
  __resetStoreForTests();
  store.dispatch({
    type: A.BOOTSTRAP,
    data: { me: { name: 'Аня', is_admin: true, era: 'red' }, dicts: {}, tasks: [task('T-1'), task('T-2'), task('T-3')], seq: 5 },
  });
}

const upd = (seq, id, actor, cmdId, version) => ({
  seq, ts: 'x', actor, type: 'task.updated', entity_id: id, version, cmd_id: cmdId,
  payload: { changes: { title: ['a', 'b'] }, task: task(id, { version, title: 'b' }) },
});

// ─── recently changed ────────────────────────────────────────────────────────

test('createRecentTracker: true for ttl after mark, then false; re-mark extends', () => {
  let t = 1000;
  const r = createRecentTracker({ ttl: 2500, now: () => t });
  assert.equal(r.isRecent('T-1'), false);
  r.mark('T-1');
  assert.equal(r.isRecent('T-1'), true);
  assert.equal(r.remaining('T-1'), 2500);
  t += 2499;
  assert.equal(r.isRecent('T-1'), true);
  assert.equal(r.remaining('T-1'), 1);
  t += 1;
  assert.equal(r.isRecent('T-1'), false);
  assert.equal(r.remaining('T-1'), 0);
  assert.equal(r.size, 0); // expired entries are dropped
  r.mark('T-1');
  t += 2000;
  r.mark('T-1'); // a second change extends the flash
  t += 2000;
  assert.equal(r.isRecent('T-1'), true);
  r.mark(null);
  assert.equal(r.size, 1);
});

test('isForeignEvent: other people flash; my own commands (this tab, incl. :e follow-ups) do not', () => {
  const own = new Set(['mine', 'create1']);
  assert.equal(isForeignEvent({ actor: 'Боря', cmd_id: 'x' }, 'Аня', own), true);
  assert.equal(isForeignEvent({ actor: 'Боря', cmd_id: null }, 'Аня', own), true);
  assert.equal(isForeignEvent({ actor: 'Аня', cmd_id: 'mine' }, 'Аня', own), false);
  assert.equal(isForeignEvent({ actor: 'Аня', cmd_id: 'create1:e' }, 'Аня', own), false);
  assert.equal(isForeignEvent({ actor: 'Аня', cmd_id: 'other-tab' }, 'Аня', own), true); // me, another device
  assert.equal(isForeignEvent({ actor: 'Аня', cmd_id: null }, 'Аня', own), false); // server cascade by me
  assert.equal(isForeignEvent(null, 'Аня', own), false);
});

test('store: foreign tx marks the task recently changed; own command echo does not', () => {
  boot();
  store.dispatch({ type: A.CMD_QUEUED, cmd: { cmd_id: 'own1', type: 'task.update', task_id: 'T-2', changes: { title: { from: 'a', to: 'b' } } } });
  store.dispatch({ type: A.TX_BATCH, events: [upd(6, 'T-1', 'Боря', 'b1', 2), upd(7, 'T-2', 'Аня', 'own1', 2)] });
  assert.equal(isRecentlyChanged('T-1'), true);
  assert.equal(isRecentlyChanged('T-2'), false);
  assert.equal(isRecentlyChanged('T-3'), false);
  assert.equal(FLASH_MS, 2500);
});

test('onTx: every applied event once, in seq order, after the state includes it; dups ignored', () => {
  boot();
  const seen = [];
  const off = onTx((ev, s) => seen.push([ev.seq, s.seq >= ev.seq, s.tasks[ev.entity_id].version]));
  store.dispatch({ type: A.TX_BATCH, events: [upd(8, 'T-1', 'Боря', 'b2', 3), upd(6, 'T-1', 'Боря', 'b1', 2), upd(7, 'T-2', 'Боря', 'b3', 2)] });
  store.dispatch({ type: A.TX, event: upd(7, 'T-2', 'Боря', 'b3', 2) }); // duplicate
  store.dispatch({ type: A.TX, event: upd(3, 'T-2', 'Боря', 'old', 2) }); // old
  store.dispatch({ type: A.TX, event: upd(9, 'T-3', 'Боря', 'b4', 2) });
  off();
  store.dispatch({ type: A.TX, event: upd(10, 'T-3', 'Боря', 'b5', 3) });
  assert.deepEqual(seen.map((x) => x[0]), [6, 7, 8, 9]);
  assert.ok(seen.every((x) => x[1]));
  assert.equal(seen[2][2], 3);
});

test('onBootstrap fires after every BOOTSTRAP', () => {
  __resetStoreForTests();
  let n = 0;
  onBootstrap(() => { n += 1; });
  store.dispatch({ type: A.BOOTSTRAP, data: { tasks: [], seq: 1 } });
  store.dispatch({ type: A.BOOTSTRAP, data: { tasks: [], seq: 2 } });
  assert.equal(n, 2);
});

// ─── shell slice ─────────────────────────────────────────────────────────────

test('shell actions: auth / boot; RESET keeps the shell slice', () => {
  boot();
  assert.equal(store.getState().auth, 'unknown');
  store.dispatch({ type: S.AUTH, auth: 'authenticated' });
  store.dispatch({ type: S.BOOT, phase: 'ready' });
  const s1 = store.getState();
  store.dispatch({ type: S.AUTH, auth: 'authenticated' });
  assert.equal(store.getState(), s1, 'same value → same state');
  setUi({ sidebarCollapsed: true });
  store.dispatch({ type: A.RESET });
  const s = store.getState();
  assert.equal(s.loaded, false);
  assert.equal(Object.keys(s.tasks).length, 0);
  assert.equal(s.auth, 'authenticated');
  assert.equal(s.boot.phase, 'ready');
  assert.equal(s.ui.sidebarCollapsed, true);
});

test('normalizeUi validates types and drops unknown keys', () => {
  assert.deepEqual(normalizeUi(null), { ...UI_DEFAULTS });
  assert.deepEqual(normalizeUi({ theme: 'neon', sidebarCollapsed: 'yes', fullWidth: true, lastVisitSeq: '12.7', x: 1 }),
    { theme: 'system', themeChosen: false, sidebarCollapsed: false, fullWidth: true, lastVisitSeq: 12 });
  assert.equal(normalizeUi({ lastVisitSeq: -1 }).lastVisitSeq, null);
});

test('setUi merges, marks an explicit theme choice and ignores garbage', () => {
  __resetStoreForTests();
  const ui = setUi({ theme: 'dark' });
  assert.equal(ui.theme, 'dark');
  assert.equal(ui.themeChosen, true);
  setUi({ fullWidth: true });
  assert.equal(store.getState().ui.theme, 'dark');
  assert.equal(store.getState().ui.fullWidth, true);
  setUi({ theme: 'bogus' });
  assert.equal(store.getState().ui.theme, 'system');
});

test('resolveTheme: explicit choice wins; otherwise a dark era defaults to dark, else the OS', () => {
  const auto = normalizeUi(null);
  assert.equal(resolveTheme(auto, 'red', false), 'light');
  assert.equal(resolveTheme(auto, 'red', true), 'dark');
  assert.equal(resolveTheme(auto, 'reputation', false), 'dark');
  assert.equal(resolveTheme(auto, 'midnights', false), 'dark');
  assert.equal(resolveTheme(auto, null, false), 'light');
  assert.equal(resolveTheme({ theme: 'light', themeChosen: true }, 'midnights', true), 'light');
  assert.equal(resolveTheme({ theme: 'dark', themeChosen: true }, 'lover', false), 'dark');
  assert.equal(resolveTheme({ theme: 'system', themeChosen: true }, 'reputation', false), 'light'); // chose «Как в системе»
});

test('pushToast / dismissToast: ids, kinds, replace by id, sticky timeout 0', () => {
  __resetStoreForTests();
  const a = pushToast('Привет');
  const b = pushToast('Ошибка', { kind: 'error', timeout: 0, action: { label: 'Повторить', onClick() {} } });
  assert.notEqual(a, b);
  let t = store.getState().toasts;
  assert.equal(t.length, 2);
  assert.equal(t[1].kind, 'error');
  assert.equal(t[1].action.label, 'Повторить');
  assert.equal(t[0].kind, 'info');
  pushToast('Заменён', { id: a, timeout: 0 });
  t = store.getState().toasts;
  assert.equal(t.length, 2);
  assert.equal(t.find((x) => x.id === a).message, 'Заменён');
  dismissToast(a); dismissToast(b);
  assert.equal(store.getState().toasts.length, 0);
});

test('shallowEqual', () => {
  const o = {};
  assert.equal(shallowEqual([1, o], [1, o]), true);
  assert.equal(shallowEqual([1, {}], [1, {}]), false);
  assert.equal(shallowEqual({ a: 1 }, { a: 1 }), true);
  assert.equal(shallowEqual({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(shallowEqual(null, null), true);
  assert.equal(shallowEqual([], {}), false);
});

// ─── sync.js decisions ───────────────────────────────────────────────────────

test('3 SSE failures within 60 s → polling; older failures age out', () => {
  let f = [];
  f = recordFailure(f, 0);
  f = recordFailure(f, 1000);
  assert.equal(shouldPoll(f, 1000), false);
  f = recordFailure(f, 3000);
  assert.equal(shouldPoll(f, 3000), true);
  assert.equal(FAILURES_TO_POLL, 3);
  // spread out over more than a minute: never 3 inside the window
  let g = [];
  for (const t of [0, 40000, 80000, 120000]) g = recordFailure(g, t);
  assert.equal(g.length, 2);
  assert.equal(shouldPoll(g, 120000), false);
  assert.equal(shouldPoll([0, 1, 2], FAILURE_WINDOW_MS + 5), false);
});

test('SSE reconnect delays and stream URL', () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(sseRetryDelay), [1000, 2000, 4000, 8000, 30000]);
  assert.equal(streamUrl(42, 'abc'), 'api/stream?since=42&client_id=abc');
  assert.equal(streamUrl(undefined, null), 'api/stream?since=0');
  assert.equal(streamUrl(-5, 'x'), 'api/stream?since=0&client_id=x');
});
