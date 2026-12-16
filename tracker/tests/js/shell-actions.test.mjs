// node --test tests/js/  — actions.js / sync.js behaviour that needs the real singletons (the outbox is
// paused, so nothing is sent): edits of a task still being created are folded into the queued create,
// a new edit supersedes an open conflict, the cross-tab auth decisions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { store, __resetStoreForTests } from '../../kch_tracker/static/js/core/store.js';
import { A, initialState, reduce, visibleTask } from '../../kch_tracker/static/js/core/reducer.js';
import * as actions from '../../kch_tracker/static/js/core/actions.js';
import { outbox } from '../../kch_tracker/static/js/core/api.js';
import { authEventAction } from '../../kch_tracker/static/js/core/sync.js';

const DICTS = {
  status: ['Backlog', 'In Progress', 'Review', 'Done'].map((v, i) => ({ kind: 'status', value: v, color: null, sort_order: i + 1, active: true, final: v === 'Done', extra: {} })),
  person: [{ kind: 'person', value: 'Аня', color: null, sort_order: 1, active: true, final: false, extra: {} }],
  stream: [], type: [], priority: [],
};

function task(id, o = {}) {
  const num = parseInt(id.slice(2), 10);
  return {
    id, num, title: 'Задача ' + id, stream: null, jira: null, type: null, status: 'Backlog', owner: 'Аня',
    priority: null, start_date: null, end_date: null, deadline: null, depends_on: null, progress: null,
    comment: null, archived: false, rank: num, created_at: '2026-09-01T09:00:00.000Z', created_by: 'Аня',
    updated_at: '2026-09-01T09:00:00.000Z', updated_by: 'Аня', closed_at: null, version: 1, ...o,
  };
}

function boot() {
  __resetStoreForTests();
  outbox.clear();
  outbox.pause(); // nothing leaves the process
  store.dispatch({ type: A.BOOTSTRAP, data: { me: { name: 'Аня', is_admin: true, era: 'red' }, dicts: DICTS, tasks: [task('T-1')], seq: 5 } });
}

test('an edit of a task that is still being created is folded into the QUEUED create command', async () => {
  boot();
  const p = actions.createTask({ title: 'Новая задача', owner: 'Аня' });
  assert.ok(p.tempId);
  const r = await actions.updateTask(p.tempId, { title: 'Настоящее название', status: 'Review' });
  assert.equal(r.result, 'queued');
  const pending = store.getState().pending;
  assert.equal(pending.length, 1, 'no separate update is queued');
  assert.equal(pending[0].type, 'task.create');
  assert.deepEqual([pending[0].data.title, pending[0].data.status, pending[0].data.owner], ['Настоящее название', 'Review', 'Аня']);
  assert.equal(visibleTask(store.getState(), p.tempId).title, 'Настоящее название');
  // a reload before delivery: the persisted command alone rebuilds the temp task with the typed values
  let s = reduce(initialState(), { type: A.BOOTSTRAP, data: { me: { name: 'Аня' }, dicts: DICTS, tasks: [task('T-1')], seq: 5 } });
  s = reduce(s, { type: A.PENDING_SET, cmds: JSON.parse(JSON.stringify(pending)) });
  const temp = visibleTask(s, p.tempId);
  assert.deepEqual([temp.title, temp.status], ['Настоящее название', 'Review']);
  outbox.clear();
  assert.equal(await p, null);
});

test('a new edit of a field supersedes an open conflict about it; force (resolve «mine») does not', async () => {
  boot();
  store.dispatch({ type: A.CONFLICT_ADD, conflict: { id: 'k1', taskId: 'T-1', conflicts: [
    { field: 'status', yours: 'Review', theirs: 'Done', by: 'Боря', at: null },
    { field: 'title', yours: 'a', theirs: 'b', by: 'Боря', at: null },
  ] } });
  actions.updateTask('T-1', { status: 'In Progress' });
  assert.deepEqual(store.getState().conflicts.map((c) => c.conflicts.map((x) => x.field)), [['title']]);
  actions.updateTask('T-1', { title: 'c' }, { force: true });
  assert.deepEqual(store.getState().conflicts.map((c) => c.conflicts.map((x) => x.field)), [['title']]);
  outbox.clear();
});

test('discardCommand drops one queued edit and rolls it back', () => {
  boot();
  actions.updateTask('T-1', { progress: 'p1' });
  const id = store.getState().pending[0].cmd_id;
  assert.equal(visibleTask(store.getState(), 'T-1').progress, 'p1');
  assert.equal(actions.discardCommand(id), true);
  assert.equal(store.getState().pending.length, 0);
  assert.equal(visibleTask(store.getState(), 'T-1').progress, null);
});

test('authEventAction: other tabs follow a logout, a login as someone else, and a re-login of the same person', () => {
  const me = { auth: 'authenticated', meName: 'Аня', clientId: 'me' };
  assert.equal(authEventAction({ type: 'logout', tab: 'x' }, me), 'logout');
  assert.equal(authEventAction({ type: 'logout', tab: 'me' }, me), null, 'my own event');
  assert.equal(authEventAction({ type: 'logout', tab: 'x' }, { ...me, auth: 'unauthenticated' }), null);
  assert.equal(authEventAction({ type: 'login', name: 'Боря', tab: 'x' }, me), 'logout');
  assert.equal(authEventAction({ type: 'login', name: 'Аня', tab: 'x' }, me), null);
  assert.equal(authEventAction({ type: 'login', name: 'Аня', tab: 'x' }, { ...me, auth: 'unauthenticated' }), 'follow');
  assert.equal(authEventAction({ type: 'login', name: 'Боря', tab: 'x' }, { ...me, auth: 'unauthenticated' }), null);
  assert.equal(authEventAction(null, me), null);
});

test('a draft («Новая задача» in the peek) is sent only with the first real input; untouched → discarded', async () => {
  boot();
  const p = actions.createTask({ title: 'Новая задача', owner: 'Аня' }, { draft: true });
  assert.ok(p.tempId && actions.isDraft(p.tempId));
  assert.ok(visibleTask(store.getState(), p.tempId), 'visible on this screen at once');
  assert.equal(store.getState().pending.length, 0, 'nothing is queued for the server');
  // re-typing the placeholder is not an input
  assert.equal((await actions.updateTask(p.tempId, { title: 'Новая задача' })).result, 'noop');
  assert.equal(store.getState().pending.length, 0);
  // the first real input creates it — with everything typed so far
  const r = await actions.updateTask(p.tempId, { title: 'Отчёт по марафону' });
  assert.equal(r.result, 'queued');
  assert.equal(actions.isDraft(p.tempId), false);
  const pending = store.getState().pending;
  assert.equal(pending.length, 1);
  assert.deepEqual([pending[0].type, pending[0].data.title, pending[0].data.owner], ['task.create', 'Отчёт по марафону', 'Аня']);
  // later edits fold into the queued create as before
  await actions.updateTask(p.tempId, { status: 'Review' });
  assert.equal(store.getState().pending[0].data.status, 'Review');

  // an untouched draft that is closed leaves nothing behind
  const q = actions.createTask({ title: 'Новая задача' }, { draft: true });
  assert.equal(actions.discardDraft(q.tempId), true);
  assert.equal(visibleTask(store.getState(), q.tempId), null);
  assert.equal(await q, null);
  assert.equal(store.getState().pending.length, 1);
  // a re-bootstrap keeps a draft that is on screen
  const d = actions.createTask({ title: 'Новая задача' }, { draft: true });
  store.dispatch({ type: A.BOOTSTRAP, data: { me: { name: 'Аня', is_admin: true, era: 'red' }, dicts: DICTS, tasks: [task('T-1')], seq: 6 } });
  assert.ok(visibleTask(store.getState(), d.tempId), 'the draft survived the bootstrap');
  actions.discardDraft(d.tempId);
});
