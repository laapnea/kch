// node --test tests/js/  — store reducer: tx ordering, version guard, overlay lifecycle, conflicts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  A, initialState, reduce, visibleTasks, visibleTask, selectConn, serverTask, taskConflicts,
  buildUpdateCommand, buildCreateCommand, tempTaskFrom, isTempId, tempIdFor, newCmdId,
} from '../../kch_tracker/static/js/core/reducer.js';

const DICTS = {
  status: [
    { kind: 'status', value: 'Backlog', color: '#E8EAED', sort_order: 1, active: true, final: false, extra: {} },
    { kind: 'status', value: 'In Progress', color: '#C9DAF8', sort_order: 2, active: true, final: false, extra: {} },
    { kind: 'status', value: 'Done', color: '#D9EAD3', sort_order: 3, active: true, final: true, extra: {} },
  ],
  stream: [{ kind: 'stream', value: 'Альфа', color: '#F9CFE3', sort_order: 1, active: true, final: false, extra: {} }],
  person: [
    { kind: 'person', value: 'Аня', color: null, sort_order: 1, active: true, final: false, extra: { era: 'red' } },
    { kind: 'person', value: 'Боря', color: null, sort_order: 2, active: true, final: false, extra: {} },
  ],
  type: [], priority: [],
};

function task(id, o = {}) {
  const num = parseInt(id.slice(2), 10);
  return {
    id, num, title: 'Задача ' + id, stream: 'Альфа', jira: null, type: null, status: 'Backlog', owner: 'Аня',
    priority: null, start_date: null, end_date: null, deadline: null, depends_on: null, progress: null,
    comment: null, archived: false, rank: num, created_at: '2026-09-01T09:00:00.000Z', created_by: 'Аня',
    updated_at: '2026-09-01T09:00:00.000Z', updated_by: 'Аня', closed_at: null, version: 1, ...o,
  };
}

function boot(extra = {}) {
  return reduce(initialState(), {
    type: A.BOOTSTRAP,
    data: {
      me: { name: 'Аня', is_admin: true, era: 'red' }, dicts: DICTS,
      tasks: [task('T-1'), task('T-2', { status: 'In Progress' }), task('T-3')],
      seq: 10, server_time: '2026-09-30T09:00:00.000Z', version: '1.0.0', admins_all: false, ...extra,
    },
  });
}

const ev = (seq, type, payload, o = {}) => ({ seq, ts: '2026-09-30T10:00:00.000Z', actor: 'Боря', type, entity_id: payload.task ? payload.task.id : null, version: payload.task ? payload.task.version : null, cmd_id: null, payload, ...o });

test('initialState shape (SPEC §11)', () => {
  const s = initialState();
  for (const k of ['me', 'dicts', 'tasks', 'overlay', 'pendingCreates', 'seq', 'conn', 'pending', 'presence', 'conflicts', 'toasts', 'loaded']) {
    assert.ok(k in s, k);
  }
  assert.equal(s.loaded, false);
  assert.equal(s.seq, 0);
  assert.deepEqual(Object.keys(s.dicts).sort(), ['person', 'priority', 'status', 'stream', 'type']);
  assert.equal(reduce(s, { type: 'unknown' }), s);
  assert.equal(reduce(s, null), s);
  assert.equal(typeof A.TX, 'string');
});

test('BOOTSTRAP loads snapshot, sorts dicts, keeps overlay/pending, clears needsResync', () => {
  let s = boot();
  assert.equal(s.loaded, true);
  assert.equal(s.seq, 10);
  assert.equal(s.me.name, 'Аня');
  assert.deepEqual(Object.keys(s.tasks), ['T-1', 'T-2', 'T-3']);
  assert.equal(s.version, '1.0.0');
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch: { status: 'Done' }, cmdId: 'c1' });
  s = reduce(s, { type: A.CMD_QUEUED, cmd: { cmd_id: 'c1', type: 'task.update' } });
  s = reduce(s, { type: A.RESYNC_REQUIRED });
  assert.equal(s.needsResync, true);
  s = reduce(s, { type: A.BOOTSTRAP, data: { me: s.me, dicts: { status: [...DICTS.status].reverse() }, tasks: [task('T-1', { version: 5 })], seq: 50 } });
  assert.equal(s.needsResync, false);
  assert.equal(s.seq, 50);
  assert.deepEqual(s.dicts.status.map((x) => x.value), ['Backlog', 'In Progress', 'Done']);
  assert.deepEqual(s.dicts.person, []);
  assert.equal(s.overlay['T-1'].status.value, 'Done');
  assert.equal(s.pending.length, 1);
  assert.equal(visibleTask(s, 'T-1').status, 'Done');
});

test('TX: ordering — old/duplicate seq ignored (same state object), gaps accepted, seq advances', () => {
  let s = boot();
  const t1 = task('T-1', { status: 'In Progress', version: 2 });
  const s1 = reduce(s, { type: A.TX, event: ev(11, 'task.updated', { changes: { status: ['Backlog', 'In Progress'] }, task: t1 }) });
  assert.equal(s1.seq, 11);
  assert.equal(s1.tasks['T-1'].status, 'In Progress');
  assert.equal(reduce(s1, { type: A.TX, event: ev(11, 'task.updated', { task: t1 }) }), s1); // dup
  assert.equal(reduce(s1, { type: A.TX, event: ev(5, 'task.updated', { task: task('T-1', { version: 9 }) }) }), s1); // old
  assert.equal(reduce(s1, { type: A.TX, event: null }), s1);
  assert.equal(reduce(s1, { type: A.TX, event: { type: 'task.updated' } }), s1); // no seq
  const s2 = reduce(s1, { type: A.TX, event: ev(15, 'something.new', {}) });
  assert.equal(s2.seq, 15); // unknown event types just advance seq
  s = s2;
});

test('TX: version guard — older/equal snapshots never overwrite newer ones', () => {
  let s = boot();
  s = reduce(s, { type: A.TX, event: ev(11, 'task.updated', { task: task('T-1', { title: 'v3', version: 3 }) }) });
  s = reduce(s, { type: A.TX, event: ev(12, 'task.updated', { task: task('T-1', { title: 'v2', version: 2 }) }) });
  assert.equal(s.tasks['T-1'].title, 'v3');
  assert.equal(s.seq, 12);
  s = reduce(s, { type: A.TX, event: ev(13, 'task.updated', { task: task('T-1', { title: 'v3b', version: 3 }) }) });
  assert.equal(s.tasks['T-1'].title, 'v3');
  s = reduce(s, { type: A.TX, event: ev(14, 'task.created', { task: task('T-9') }) });
  assert.ok(s.tasks['T-9']); // unknown → added
  // changes-only payload (defensive): applied when event.version is newer
  s = reduce(s, { type: A.TX, event: { seq: 15, type: 'task.updated', entity_id: 'T-9', version: 2, payload: { changes: { title: ['Задача T-9', 'new'] } } } });
  assert.equal(s.tasks['T-9'].title, 'new');
  assert.equal(s.tasks['T-9'].version, 2);
});

test('TX_BATCH applies in seq order and skips already-seen events', () => {
  let s = boot();
  s = reduce(s, {
    type: A.TX_BATCH, events: [
      ev(13, 'task.updated', { task: task('T-1', { title: 'c', version: 4 }) }),
      ev(9, 'task.updated', { task: task('T-1', { title: 'old', version: 9 }) }),
      ev(11, 'task.updated', { task: task('T-1', { title: 'a', version: 2 }) }),
      ev(12, 'task.deleted', { task: task('T-3') }, { entity_id: 'T-3' }),
    ],
  });
  assert.equal(s.seq, 13);
  assert.equal(s.tasks['T-1'].title, 'c');
  assert.equal(s.tasks['T-3'], undefined);
});

test('task.deleted removes task, overlay and conflicts; tombstone blocks late snapshots until BOOTSTRAP', () => {
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-3', patch: { title: 'x' }, cmdId: 'c9' });
  s = reduce(s, { type: A.CONFLICT_ADD, conflict: { id: 'k1', taskId: 'T-3', conflicts: [{ field: 'status', yours: 'Done', theirs: 'Backlog' }] } });
  s = reduce(s, { type: A.TX, event: ev(11, 'task.deleted', { task: task('T-3') }, { entity_id: 'T-3' }) });
  assert.equal(s.tasks['T-3'], undefined);
  assert.equal(s.overlay['T-3'], undefined);
  assert.equal(s.conflicts.length, 0);
  assert.equal(visibleTasks(s).some((t) => t.id === 'T-3'), false);
  // a late response for an update of the deleted task must not resurrect it
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'c9', response: { ok: true, result: 'applied', task: task('T-3', { version: 7 }) } });
  assert.equal(s.tasks['T-3'], undefined);
  s = reduce(s, { type: A.TX, event: ev(12, 'task.updated', { task: task('T-3', { version: 8 }) }) });
  assert.equal(s.tasks['T-3'], undefined);
  s = reduce(s, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [task('T-3', { version: 1 })], seq: 20 } });
  assert.ok(s.tasks['T-3']); // import may legitimately reuse ids
});

test('dict.changed / dict.renamed / dict.deleted', () => {
  let s = boot();
  s = reduce(s, { type: A.TX, event: ev(11, 'dict.changed', { kind: 'stream', items: [
    { kind: 'stream', value: 'Бета', color: '#A4C2F4', sort_order: 0, active: true, final: false, extra: {} },
    { kind: 'stream', value: 'Альфа', color: '#000000', sort_order: 1, active: false, final: false, extra: {} },
  ] }) });
  assert.deepEqual(s.dicts.stream.map((x) => [x.value, x.color, x.active]), [['Бета', '#A4C2F4', true], ['Альфа', '#000000', false]]);
  // rename cascades task snapshots and overlay values
  // (cmd form: overlays exactly the command's fields — here an in-flight change to 'Альфа')
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-2', cmdId: 'c1', cmd: { cmd_id: 'c1', type: 'task.update', task_id: 'T-2', changes: { stream: { from: 'Бета', to: 'Альфа' } } } });
  const renamed = { kind: 'stream', value: 'Альфа-2', color: '#000000', sort_order: 1, active: false, final: false, extra: {} };
  s = reduce(s, { type: A.TX, event: ev(12, 'dict.renamed', {
    kind: 'stream', old: 'Альфа', new: 'Альфа-2', item: renamed,
    tasks: [task('T-1', { stream: 'Альфа-2', version: 2 }), task('T-2', { stream: 'Альфа-2', status: 'In Progress', version: 2 }), task('T-3', { stream: 'Альфа-2', version: 2 })],
  }) });
  assert.deepEqual(s.dicts.stream.map((x) => x.value), ['Бета', 'Альфа-2']);
  assert.ok(Object.values(s.tasks).every((t) => t.stream === 'Альфа-2'));
  assert.equal(s.overlay['T-2'].stream.value, 'Альфа-2');
  s = reduce(s, { type: A.TX, event: ev(13, 'dict.deleted', { kind: 'stream', value: 'Бета' }) });
  assert.deepEqual(s.dicts.stream.map((x) => x.value), ['Альфа-2']);
  assert.equal(s.seq, 13);
});

test('person dict changes update me.era and me.name', () => {
  let s = boot();
  s = reduce(s, { type: A.TX, event: ev(11, 'dict.changed', { kind: 'person', items: [{ ...DICTS.person[0], extra: { era: 'midnights' } }] }) });
  assert.equal(s.me.era, 'midnights');
  s = reduce(s, { type: A.TX, event: ev(12, 'dict.changed', { kind: 'person', items: [{ ...DICTS.person[1], extra: { era: 'ttpd' } }] }) });
  assert.equal(s.me.era, 'midnights'); // someone else
  s = reduce(s, { type: A.TX, event: ev(13, 'dict.renamed', { kind: 'person', old: 'Аня', new: 'Анна', item: { ...DICTS.person[0], value: 'Анна', extra: { era: 'midnights' } }, tasks: [] }) });
  assert.equal(s.me.name, 'Анна');
});

test('import.done → needsResync (seq advances)', () => {
  let s = boot();
  s = reduce(s, { type: A.TX, event: ev(11, 'import.done', { summary: { tasks: 3 } }) });
  assert.equal(s.needsResync, true);
  assert.equal(s.seq, 11);
});

test('lastImportSeq: from bootstrap (last_import_seq), advanced by a live import.done, kept by a stale snapshot', () => {
  assert.equal(initialState().lastImportSeq, 0);
  let s = boot();
  assert.equal(s.lastImportSeq, 0); // an older server without the field
  s = boot({ last_import_seq: 7 });
  assert.equal(s.lastImportSeq, 7);
  s = reduce(s, { type: A.TX, event: ev(11, 'import.done', { summary: {} }) });
  assert.equal(s.lastImportSeq, 11);
  assert.equal(s.needsResync, true);
  // the re-bootstrap after the import carries the same value
  s = reduce(s, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [], seq: 11, last_import_seq: 11 } });
  assert.equal(s.lastImportSeq, 11);
  // a snapshot taken before an import.done we already applied: the replayed event keeps the newer value
  let r = reduce(initialState(), { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [], seq: 10, last_import_seq: 3 } });
  r = reduce(r, { type: A.TX, event: ev(11, 'import.done', { summary: {} }) });
  r = reduce(r, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [], seq: 10, last_import_seq: 3 } });
  assert.equal(r.lastImportSeq, 11);
  assert.equal(reduce(r, { type: A.RESET }).lastImportSeq, 0);
});

test('optimistic overlay: precedence over server, cleared on result; response task applied with guard', () => {
  let s = boot();
  const cmd = buildUpdateCommand(s, 'T-1', { status: 'Done', comment: '  ' }, { cmdId: 'c1' });
  assert.deepEqual(cmd, { cmd_id: 'c1', type: 'task.update', task_id: 'T-1', changes: { status: { from: 'Backlog', to: 'Done' } } });
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch: { status: 'Done' }, cmdId: 'c1' });
  s = reduce(s, { type: A.CMD_QUEUED, cmd });
  s = reduce(s, { type: A.CMD_QUEUED, cmd }); // idempotent
  assert.equal(s.pending.length, 1);
  assert.equal(visibleTask(s, 'T-1').status, 'Done');
  assert.deepEqual(visibleTask(s, 'T-1')._optimistic, ['status']);
  assert.equal(serverTask(s, 'T-1').status, 'Backlog');
  // someone else's change of ANOTHER field arrives: server copy updated, overlay still wins for status
  s = reduce(s, { type: A.TX, event: ev(11, 'task.updated', { changes: { title: ['a', 'b'] }, task: task('T-1', { title: 'Чужое', version: 2 }) }) });
  assert.equal(visibleTask(s, 'T-1').title, 'Чужое');
  assert.equal(visibleTask(s, 'T-1').status, 'Done');
  // result
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'c1', response: { ok: true, result: 'applied', seq: 12, task: task('T-1', { title: 'Чужое', status: 'Done', version: 3 }), conflicts: [] } });
  assert.equal(s.overlay['T-1'], undefined);
  assert.equal(s.pending.length, 0);
  assert.equal(s.tasks['T-1'].version, 3);
  assert.equal(s.seq, 11, 'CMD_RESULT must not advance seq');
  assert.equal(visibleTask(s, 'T-1'), s.tasks['T-1']);
  // an older response snapshot does not roll back
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'zz', response: { ok: true, result: 'noop', task: task('T-1', { version: 2 }) } });
  assert.equal(s.tasks['T-1'].version, 3);
});

test('SSE echo of our own update drops only the applied overlay fields', () => {
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch: { status: 'Done', title: 'Моё' }, cmdId: 'c1' });
  s = reduce(s, { type: A.TX, event: ev(11, 'task.updated', { changes: { status: ['Backlog', 'Done'] }, task: task('T-1', { status: 'Done', version: 2 }) }, { cmd_id: 'c1', entity_id: 'T-1' }) });
  assert.deepEqual(Object.keys(s.overlay['T-1']), ['title']); // title conflicted → waits for the response
  assert.equal(visibleTask(s, 'T-1').title, 'Моё');
});

test('chained edits: second command uses the in-flight overlay value as `from`', () => {
  let s = boot();
  const c1 = buildUpdateCommand(s, 'T-1', { status: 'In Progress' }, { cmdId: 'c1' });
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch: { status: 'In Progress' }, cmdId: 'c1' });
  const c2 = buildUpdateCommand(s, 'T-1', { status: 'Done', title: 'Задача T-1' }, { cmdId: 'c2' });
  assert.deepEqual(c1.changes, { status: { from: 'Backlog', to: 'In Progress' } });
  assert.deepEqual(c2.changes, { status: { from: 'In Progress', to: 'Done' } }); // title unchanged → dropped
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch: { status: 'Done' }, cmdId: 'c2' });
  // c1 resolves first: its overlay entry was superseded by c2 → overlay stays
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'c1', response: { ok: true, result: 'applied', task: task('T-1', { status: 'In Progress', version: 2 }) } });
  assert.equal(visibleTask(s, 'T-1').status, 'Done');
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'c2', response: { ok: true, result: 'applied', task: task('T-1', { status: 'Done', version: 3 }) } });
  assert.equal(s.overlay['T-1'], undefined);
  assert.equal(buildUpdateCommand(s, 'T-1', { status: 'Done' }), null); // no-op
  assert.equal(buildUpdateCommand(s, 'T-404', { status: 'Done' }), null);
  assert.equal(buildUpdateCommand(s, tempIdFor('x'), { status: 'Done' }), null);
  const forced = buildUpdateCommand(s, 'T-1', { status: 'Backlog' }, { force: true });
  assert.equal(forced.force, true);
  assert.ok(forced.cmd_id);
});

test('conflict result: overlay rolled back, conflict recorded (deduped by cmdId), resolve per field', () => {
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-2', patch: { status: 'Done', title: 'X' }, cmdId: 'c7' });
  const conflicts = [
    { field: 'status', yours: 'Done', theirs: 'Backlog', by: 'Боря', at: '2026-09-30T10:00:00.000Z' },
    { field: 'title', yours: 'X', theirs: 'Y', by: 'Боря', at: '2026-09-30T10:00:00.000Z' },
  ];
  const resp = { ok: true, result: 'conflict', seq: null, event: null, task: task('T-2', { status: 'Backlog', title: 'Y', version: 4 }), conflicts };
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'c7', response: resp, cmd: { cmd_id: 'c7', type: 'task.update', task_id: 'T-2' } });
  assert.equal(s.overlay['T-2'], undefined);
  assert.equal(visibleTask(s, 'T-2').status, 'Backlog');
  assert.equal(s.conflicts.length, 1);
  assert.equal(s.conflicts[0].id, 'c7');
  assert.equal(s.conflicts[0].taskId, 'T-2');
  assert.equal(taskConflicts(s, 'T-2').length, 1);
  s = reduce(s, { type: A.CONFLICT_ADD, conflict: { cmdId: 'c7', taskId: 'T-2', conflicts } }); // same id → replaced
  assert.equal(s.conflicts.length, 1);
  s = reduce(s, { type: A.CONFLICT_RESOLVE, id: 'c7', field: 'status' });
  assert.deepEqual(s.conflicts[0].conflicts.map((c) => c.field), ['title']);
  s = reduce(s, { type: A.CONFLICT_RESOLVE, id: 'c7', field: 'title' });
  assert.equal(s.conflicts.length, 0);
  assert.equal(reduce(s, { type: A.CONFLICT_RESOLVE, id: 'nope' }), s);
  s = reduce(s, { type: A.CONFLICT_ADD, conflict: { id: 'k', taskId: 'T-1', conflicts: [{ field: 'x' }] } });
  s = reduce(s, { type: A.CONFLICT_RESOLVE, id: 'k' });
  assert.equal(s.conflicts.length, 0);
  assert.equal(reduce(s, { type: A.CONFLICT_ADD, conflict: { taskId: 'T-1', conflicts: [] } }), s);
});

test('CMD_FAILED rolls back overlay and removes from pending', () => {
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch: { title: 'bad' }, cmdId: 'c1' });
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-2', patch: { title: 'ok' }, cmdId: 'c2' });
  s = reduce(s, { type: A.PENDING_SET, cmds: [{ cmd_id: 'c1' }, { cmd_id: 'c2' }, null] });
  assert.equal(s.pending.length, 2);
  s = reduce(s, { type: A.CMD_FAILED, cmdId: 'c1' });
  assert.equal(s.overlay['T-1'], undefined);
  assert.equal(s.overlay['T-2'].title.value, 'ok');
  assert.deepEqual(s.pending.map((c) => c.cmd_id), ['c2']);
  assert.equal(visibleTask(s, 'T-1').title, 'Задача T-1');
});

test('pending create: temp task visible, replaced by the real one (response first)', () => {
  let s = boot();
  const cmd = buildCreateCommand({ title: '  Новая  ', owner: 'Боря', bogus: 1 }, { cmdId: 'n1' });
  assert.deepEqual(cmd, { cmd_id: 'n1', type: 'task.create', data: { title: 'Новая', owner: 'Боря' } });
  const temp = tempTaskFrom(cmd.data, { cmdId: 'n1', actor: 'Аня', rank: 99, now: '2026-09-30T10:00:00.000Z' });
  assert.equal(temp.id, 'tmp-n1');
  assert.ok(isTempId(temp.id));
  assert.equal(temp.rank, 99);
  assert.equal(temp._pending, true);
  assert.equal(temp.status, 'Backlog', 'no status key → the server default «Backlog»');
  // an explicit null («Без статуса» column / group) stays null, like on the server
  const noStatus = tempTaskFrom({ title: 'Без статуса', status: null }, { cmdId: 'n0' });
  assert.equal(noStatus.status, null);
  assert.equal(tempTaskFrom({ title: 'x', status: '' }, { cmdId: 'n00' }).status, null);
  assert.equal(buildCreateCommand({ title: 'x', status: null }, { cmdId: 'c0' }).data.status, null, 'the command keeps the explicit null');
  assert.ok(!('status' in buildCreateCommand({ title: 'x' }, { cmdId: 'c1' }).data));
  s = reduce(s, { type: A.OPTIMISTIC_CREATE, cmdId: 'n1', task: temp });
  s = reduce(s, { type: A.CMD_QUEUED, cmd });
  const vis = visibleTasks(s);
  assert.equal(vis.at(-1).id, 'tmp-n1');
  assert.equal(visibleTask(s, 'tmp-n1').title, 'Новая');
  const real = task('T-4', { title: 'Новая', owner: 'Боря' });
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'n1', response: { ok: true, result: 'applied', seq: 11, task: real, event: { seq: 11, type: 'task.created', cmd_id: 'n1', payload: { task: real } } } });
  assert.deepEqual(s.pendingCreates, {});
  assert.equal(s.tasks['T-4'].title, 'Новая');
  assert.equal(s.idMap['tmp-n1'], 'T-4');
  assert.equal(visibleTask(s, 'tmp-n1').id, 'T-4'); // follows idMap
  assert.equal(visibleTasks(s).filter((t) => t.title === 'Новая').length, 1);
  assert.equal(s.pending.length, 0);
  // the SSE echo afterwards is harmless
  s = reduce(s, { type: A.TX, event: ev(11, 'task.created', { task: real }, { cmd_id: 'n1' }) });
  assert.equal(visibleTasks(s).filter((t) => t.title === 'Новая').length, 1);
  assert.equal(s.seq, 11);
});

test('pending create: SSE event arrives BEFORE the HTTP response — no duplicate', () => {
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_CREATE, cmdId: 'n2', task: tempTaskFrom({ title: 'Быстрая' }, { cmdId: 'n2' }) });
  const real = task('T-5', { title: 'Быстрая' });
  s = reduce(s, { type: A.TX, event: ev(11, 'task.created', { task: real }, { cmd_id: 'n2' }) });
  assert.deepEqual(s.pendingCreates, {});
  assert.equal(s.idMap['tmp-n2'], 'T-5');
  assert.equal(visibleTasks(s).filter((t) => t.title === 'Быстрая').length, 1);
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'n2', cmd: { cmd_id: 'n2', type: 'task.create' }, response: { ok: true, result: 'applied', task: real } });
  assert.equal(visibleTasks(s).filter((t) => t.title === 'Быстрая').length, 1);
});

test('pending create: failure removes the temp task', () => {
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_CREATE, cmdId: 'n3', task: tempTaskFrom({ title: 'X' }, { cmdId: 'n3' }) });
  assert.equal(visibleTasks(s).length, 4);
  s = reduce(s, { type: A.CMD_FAILED, cmdId: 'n3' });
  assert.equal(visibleTasks(s).length, 3);
  assert.equal(visibleTask(s, 'tmp-n3'), null);
});

test('CMD_RESULT for delete and for dict commands', () => {
  let s = boot();
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'd1', cmd: { cmd_id: 'd1', type: 'task.delete', task_id: 'T-2' }, response: { ok: true, result: 'applied', seq: 11, task: task('T-2'), event: { seq: 11, type: 'task.deleted', entity_id: 'T-2', payload: { task: task('T-2') } } } });
  assert.equal(s.tasks['T-2'], undefined);
  assert.equal(s.seq, 10);
  // dict event ahead of seq → applied (seq untouched); behind → skipped
  const item = { kind: 'stream', value: 'Новый', color: null, sort_order: 5, active: true, final: false, extra: {} };
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'd2', response: { ok: true, result: 'applied', seq: 12, task: null, event: { seq: 12, type: 'dict.changed', payload: { kind: 'stream', items: [item] } } } });
  assert.deepEqual(s.dicts.stream.map((x) => x.value), ['Альфа', 'Новый']);
  assert.equal(s.seq, 10);
  s = reduce(s, { type: A.TX, event: ev(12, 'dict.changed', { kind: 'stream', items: [item] }) });
  s = reduce(s, { type: A.TX, event: ev(13, 'dict.changed', { kind: 'stream', items: [{ ...item, color: '#FFFFFF' }] }) });
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'd2', response: { ok: true, result: 'duplicate', event: { seq: 12, type: 'dict.changed', payload: { kind: 'stream', items: [item] } } } });
  assert.equal(s.dicts.stream.find((x) => x.value === 'Новый').color, '#FFFFFF'); // not rolled back
});

test('visibleTasks: memoized by reference; untouched tasks keep identity', () => {
  let s = boot();
  const v1 = visibleTasks(s);
  assert.equal(visibleTasks(s), v1);
  assert.deepEqual(v1.map((t) => t.id), ['T-1', 'T-2', 'T-3']);
  const s2 = reduce(s, { type: A.PRESENCE, users: [{ name: 'Боря', clients: 1, viewing: ['T-1'] }] });
  assert.equal(visibleTasks(s2), v1); // unrelated change → same array
  const s3 = reduce(s2, { type: A.OPTIMISTIC_UPDATE, id: 'T-2', patch: { title: 'Z' }, cmdId: 'c1' });
  const v3 = visibleTasks(s3);
  assert.notEqual(v3, v1);
  assert.equal(v3[0], v1[0]); // T-1 same object
  assert.equal(v3[2], v1[2]);
  assert.notEqual(v3[1], v1[1]);
  const s4 = reduce(s3, { type: A.TOAST_ADD, toast: { message: 'hi' } });
  assert.equal(visibleTasks(s4), v3);
  // merged objects are cached per (serverTask, overlay)
  assert.equal(visibleTask(s4, 'T-2'), v3[1]);
  // rank order
  const s5 = reduce(s4, { type: A.TX, event: ev(11, 'task.updated', { task: task('T-3', { rank: 0.5, version: 2 }) }) });
  assert.deepEqual(visibleTasks(s5).map((t) => t.id), ['T-3', 'T-1', 'T-2']);
  assert.equal(visibleTask(s5, 'nope'), null);
  assert.equal(visibleTask(s5, null), null);
});

test('conn / presence / toasts / me / reset', () => {
  let s = boot();
  const c0 = selectConn(s);
  assert.deepEqual(c0, { status: 'connecting', mode: 'sse', pending: 0, lastSeq: 10 });
  assert.equal(selectConn(s), c0);
  s = reduce(s, { type: A.CONN, status: 'online' });
  assert.equal(selectConn(s).status, 'online');
  assert.equal(reduce(s, { type: A.CONN, status: 'online' }), s);
  s = reduce(s, { type: A.CONN, mode: 'poll' });
  assert.deepEqual(s.conn, { status: 'online', mode: 'poll' });
  s = reduce(s, { type: A.CMD_QUEUED, cmd: { cmd_id: 'q1' } });
  assert.equal(selectConn(s).pending, 1);
  s = reduce(s, { type: A.PRESENCE, users: [{ name: 'Боря', clients: 2, viewing: [] }] });
  assert.equal(s.presence.length, 1);
  s = reduce(s, { type: A.PRESENCE, users: null });
  assert.deepEqual(s.presence, []);
  for (let i = 0; i < 8; i++) s = reduce(s, { type: A.TOAST_ADD, toast: { message: 'm' + i, kind: 'error' } });
  assert.equal(s.toasts.length, 5);
  assert.equal(s.toasts.at(-1).message, 'm7');
  const id = s.toasts[0].id;
  s = reduce(s, { type: A.TOAST_REMOVE, id });
  assert.equal(s.toasts.length, 4);
  assert.equal(reduce(s, { type: A.TOAST_REMOVE, id }), s);
  s = reduce(s, { type: A.TOAST_ADD, toast: { id: 'x', message: 'a' } });
  s = reduce(s, { type: A.TOAST_ADD, toast: { id: 'x', message: 'b' } });
  assert.equal(s.toasts.filter((t) => t.id === 'x').length, 1);
  assert.equal(s.toasts.find((t) => t.id === 'x').kind, 'info');
  s = reduce(s, { type: A.ME, me: { name: 'Боря', is_admin: false, era: 'ttpd' } });
  assert.equal(s.me.name, 'Боря');
  s = reduce(s, { type: A.RESET });
  assert.deepEqual(s, initialState());
});

test('newCmdId produces unique ids', () => {
  const ids = new Set(Array.from({ length: 200 }, () => newCmdId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.ok(id.length <= 64);
});

// ─── regressions (adversarial review) ────────────────────────────────────────

function deepFreeze(o, seen = new Set()) {
  if (o && typeof o === 'object' && !seen.has(o)) {
    seen.add(o);
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k], seen);
  }
  return o;
}

const upd = (seq, t, o = {}) => ev(seq, 'task.updated', { changes: {}, task: t }, { entity_id: t.id, ...o });

test('stale BOOTSTRAP (snapshot older than applied events) re-applies them: seq and values never go back', () => {
  let s = reduce(initialState(), { type: A.BOOTSTRAP, data: { me: { name: 'Аня' }, dicts: DICTS, tasks: [task('T-1')], seq: 100 } });
  s = reduce(s, { type: A.TX, event: ev(101, 'import.done', { summary: {} }) });
  assert.equal(s.needsResync, true);
  // the shell starts GET bootstrap (server snapshot at 101) … meanwhile SSE delivers 102
  s = reduce(s, { type: A.TX, event: upd(102, task('T-1', { status: 'Done', version: 2 })) });
  s = reduce(s, { type: A.TX, event: upd(103, task('T-9', { version: 1 }), { type: 'task.created' }) });
  s = reduce(s, { type: A.BOOTSTRAP, data: { me: { name: 'Аня' }, dicts: DICTS, tasks: [task('T-1'), task('T-2')], seq: 101 } });
  assert.equal(s.seq, 103);
  assert.equal(visibleTask(s, 'T-1').status, 'Done');
  assert.ok(s.tasks['T-9'], 'task created after the snapshot point is kept');
  assert.ok(s.tasks['T-2']);
  assert.equal(s.needsResync, false);
  // the SSE stream continues after 103 as usual
  s = reduce(s, { type: A.TX, event: upd(104, task('T-2', { title: 'новое', version: 2 })) });
  assert.equal(s.tasks['T-2'].title, 'новое');
  // a snapshot older than an import.done we saw → the replayed import.done asks for another resync
  let r = reduce(initialState(), { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [task('T-1')], seq: 10 } });
  r = reduce(r, { type: A.TX, event: ev(11, 'import.done', { summary: {} }) });
  r = reduce(r, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [task('T-1')], seq: 10 } });
  assert.equal(r.needsResync, true);
  assert.equal(r.seq, 11);
});

test('stale BOOTSTRAP that the event log cannot repair asks for a fresh one; a second one is accepted', () => {
  let s = boot(); // seq 10
  // more events than the log keeps
  const evs = [];
  for (let i = 1; i <= 1100; i++) evs.push(upd(10 + i, task('T-1', { title: 'v' + i, version: 1 + i })));
  s = reduce(s, { type: A.TX_BATCH, events: evs });
  assert.equal(s.seq, 1110);
  assert.equal(s.txLog.events.length, 1000);
  s = reduce(s, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [task('T-1', { version: 50 })], seq: 50 } });
  assert.equal(s.needsResync, true, 'unrepairable → re-bootstrap');
  assert.equal(s.seq, 1110, 'seq kept, so already-seen events are not re-applied as new');
  // the next snapshot is fresh → normal
  const fresh = reduce(s, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [task('T-1', { title: 'v1100', version: 1101 })], seq: 1110 } });
  assert.equal(fresh.needsResync, false);
  assert.equal(fresh.seq, 1110);
  // …but if the server really went back (restored backup) the second old snapshot is accepted (no loop)
  const again = reduce(s, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [task('T-1', { version: 3 })], seq: 40 } });
  assert.equal(again.needsResync, false);
  assert.equal(again.seq, 40);
});

test('PENDING_SET (outbox restored after reload) rebuilds overlays and temp tasks; re-edits chain on them', () => {
  const cmds = [
    { cmd_id: 'c1', type: 'task.update', task_id: 'T-1', changes: { status: { from: 'Backlog', to: 'In Progress' } } },
    { cmd_id: 'k1', type: 'task.create', data: { title: 'офлайн задача', owner: 'Боря' } },
    { cmd_id: 'c3', type: 'task.update', task_id: 'T-1', changes: { title: { from: 'Задача T-1', to: 'Новое имя' } } },
    { cmd_id: 'd1', type: 'dict.upsert', kind: 'stream', value: 'X', patch: {} },
  ];
  let s = reduce(initialState(), { type: A.PENDING_SET, cmds, now: '2026-09-30T08:00:00.000Z' });
  s = reduce(s, {
    type: A.BOOTSTRAP,
    data: { me: { name: 'Аня' }, dicts: DICTS, tasks: [task('T-1'), task('T-2')], seq: 10 },
  });
  assert.equal(s.pending.length, 4);
  assert.equal(visibleTask(s, 'T-1').status, 'In Progress');
  assert.equal(visibleTask(s, 'T-1').title, 'Новое имя');
  assert.ok(visibleTasks(s).some((t) => t.title === 'офлайн задача' && t._pending));
  // a new edit chains on the queued one → no conflict with our own command
  const c2 = buildUpdateCommand(s, 'T-1', { status: 'Done' }, { cmdId: 'c2' });
  assert.deepEqual(c2.changes, { status: { from: 'In Progress', to: 'Done' } });
  // restored commands resolve normally
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'c1', response: { ok: true, result: 'applied', task: task('T-1', { status: 'In Progress', version: 2 }) } });
  assert.equal(s.overlay['T-1'].status, undefined);
  assert.equal(s.overlay['T-1'].title.cmdId, 'c3');
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'k1', response: { ok: true, result: 'duplicate', task: task('T-7', { title: 'офлайн задача', owner: 'Боря' }) } });
  assert.equal(visibleTasks(s).filter((t) => t.title === 'офлайн задача').length, 1);
  assert.equal(s.idMap['tmp-k1'], 'T-7');
});

test('OPTIMISTIC_UPDATE overlays only fields that really change (no-op fields do not hide remote edits)', () => {
  let s = boot();
  const patch = { status: 'In Progress', owner: 'Аня' }; // owner unchanged
  const c1 = buildUpdateCommand(s, 'T-1', patch, { cmdId: 'c1' });
  assert.deepEqual(Object.keys(c1.changes), ['status']);
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch, cmdId: 'c1' });
  assert.deepEqual(Object.keys(s.overlay['T-1']), ['status']);
  s = reduce(s, { type: A.CMD_QUEUED, cmd: c1 });
  s = reduce(s, { type: A.TX, event: upd(11, task('T-1', { status: 'In Progress', version: 2 }), { cmd_id: 'c1', payload: { changes: { status: ['Backlog', 'In Progress'] }, task: task('T-1', { status: 'In Progress', version: 2 }) } }) });
  s = reduce(s, { type: A.TX, event: upd(12, task('T-1', { status: 'In Progress', owner: 'Боря', version: 3 })) });
  assert.equal(visibleTask(s, 'T-1').owner, 'Боря');
  // with the command given, exactly its fields are overlaid
  let x = boot();
  x = reduce(x, { type: A.OPTIMISTIC_UPDATE, id: 'T-1', patch, cmdId: 'c1', cmd: c1 });
  assert.deepEqual(Object.keys(x.overlay['T-1']), ['status']);
  // a full-form save where nothing changed → no overlay at all
  const same = reduce(boot(), { type: A.OPTIMISTIC_UPDATE, id: 'T-2', patch: { ...task('T-2', { status: 'In Progress' }) }, cmdId: 'c9' });
  assert.equal(same.overlay['T-2'], undefined);
});

test('edits of a task that is still being created become a queued update of the real task', () => {
  // response first
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_CREATE, cmdId: 'k', task: tempTaskFrom({ title: 'new' }, { cmdId: 'k', rank: 50 }) });
  s = reduce(s, { type: A.CMD_QUEUED, cmd: buildCreateCommand({ title: 'new' }, { cmdId: 'k' }) });
  assert.equal(buildUpdateCommand(s, 'tmp-k', { title: 'x' }), null);
  s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id: 'tmp-k', patch: { title: 'renamed while pending', status: 'Backlog' }, cmdId: 'e1' });
  assert.equal(visibleTask(s, 'tmp-k').title, 'renamed while pending');
  assert.deepEqual(Object.keys(s.overlay['tmp-k']), ['title']); // status equals the temp value
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'k', cmd: { cmd_id: 'k', type: 'task.create' }, response: { ok: true, result: 'applied', task: task('T-5', { title: 'new' }) } });
  assert.equal(visibleTask(s, 'T-5').title, 'renamed while pending');
  assert.equal(visibleTask(s, 'tmp-k').title, 'renamed while pending');
  assert.equal(s.overlay['tmp-k'], undefined);
  assert.deepEqual(s.pending, [{ cmd_id: 'k:e', type: 'task.update', task_id: 'T-5', changes: { title: { from: 'new', to: 'renamed while pending' } } }]);
  s = reduce(s, { type: A.CMD_RESULT, cmdId: 'k:e', response: { ok: true, result: 'applied', task: task('T-5', { title: 'renamed while pending', version: 2 }) } });
  assert.equal(s.overlay['T-5'], undefined);
  assert.equal(s.pending.length, 0);
  // SSE event first, then the response: queued once, after the create
  let t = boot();
  t = reduce(t, { type: A.OPTIMISTIC_CREATE, cmdId: 'q', task: tempTaskFrom({ title: 'n' }, { cmdId: 'q' }) });
  t = reduce(t, { type: A.CMD_QUEUED, cmd: buildCreateCommand({ title: 'n' }, { cmdId: 'q' }) });
  t = reduce(t, { type: A.OPTIMISTIC_UPDATE, id: 'tmp-q', patch: { comment: 'заметка' }, cmdId: 'e2' });
  t = reduce(t, { type: A.TX, event: ev(11, 'task.created', { task: task('T-6', { title: 'n' }) }, { cmd_id: 'q' }) });
  assert.deepEqual(t.pending.map((c) => c.cmd_id), ['q', 'q:e']);
  t = reduce(t, { type: A.CMD_RESULT, cmdId: 'q', response: { ok: true, result: 'applied', task: task('T-6', { title: 'n' }) } });
  assert.deepEqual(t.pending.map((c) => c.cmd_id), ['q:e']);
  assert.equal(visibleTask(t, 'T-6').comment, 'заметка');
  // a failed create drops the edits too
  let f = boot();
  f = reduce(f, { type: A.OPTIMISTIC_CREATE, cmdId: 'z', task: tempTaskFrom({ title: 'z' }, { cmdId: 'z' }) });
  f = reduce(f, { type: A.OPTIMISTIC_UPDATE, id: 'tmp-z', patch: { title: 'zz' }, cmdId: 'e3' });
  f = reduce(f, { type: A.CMD_FAILED, cmdId: 'z' });
  assert.deepEqual(f.overlay, {});
});

test('BOOTSTRAP drops temp tasks whose create command is no longer in the outbox', () => {
  let s = boot();
  s = reduce(s, { type: A.OPTIMISTIC_CREATE, cmdId: 'a', task: tempTaskFrom({ title: 'a' }, { cmdId: 'a' }) });
  s = reduce(s, { type: A.CMD_QUEUED, cmd: buildCreateCommand({ title: 'a' }, { cmdId: 'a' }) });
  s = reduce(s, { type: A.OPTIMISTIC_CREATE, cmdId: 'b', task: tempTaskFrom({ title: 'b' }, { cmdId: 'b' }) }); // never queued
  s = reduce(s, { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: [task('T-1')], seq: 20 } });
  assert.deepEqual(Object.keys(s.pendingCreates), ['a']);
});

test('CONFLICT_ADD without id never overwrites another open conflict', () => {
  const c = (taskId, field) => ({ taskId, conflicts: [{ field, yours: 'a', theirs: 'b' }] });
  let s = initialState();
  s = reduce(s, { type: A.CONFLICT_ADD, conflict: c('T-1', 'status') });
  s = reduce(s, { type: A.CONFLICT_ADD, conflict: c('T-2', 'title') });
  s = reduce(s, { type: A.CONFLICT_RESOLVE, id: s.conflicts[0].id });
  s = reduce(s, { type: A.CONFLICT_ADD, conflict: c('T-2', 'owner') });
  assert.deepEqual(s.conflicts.map((x) => x.conflicts[0].field), ['title', 'owner']);
  assert.equal(new Set(s.conflicts.map((x) => x.id)).size, 2);
});

test('TX_BATCH: garbage input is ignored; a frozen input state is never mutated (batch fast path)', () => {
  const s = deepFreeze(boot());
  assert.equal(reduce(s, { type: A.TX_BATCH, events: { 0: {} } }), s);
  assert.equal(reduce(s, { type: A.TX_BATCH, events: 'x' }), s);
  assert.equal(reduce(s, { type: A.TX_BATCH, events: [null, 5, { seq: 'abc' }, { seq: 3 }] }), s);
  const before = JSON.stringify(s.tasks);
  const out = reduce(s, {
    type: A.TX_BATCH,
    events: [
      upd(11, task('T-1', { title: 'a', version: 2 })),
      upd(12, task('T-2', { title: 'b', version: 2 })),
      ev(13, 'task.deleted', { task: task('T-3') }, { entity_id: 'T-3' }),
      upd(14, task('T-1', { title: 'c', version: 3 })),
      ev(15, 'dict.renamed', { kind: 'stream', old: 'Альфа', new: 'А2', item: { ...DICTS.stream[0], value: 'А2' }, tasks: [task('T-2', { stream: 'А2', title: 'b', version: 3 })] }),
      upd(16, task('T-4', { version: 1 }), { type: 'task.created' }),
    ],
  });
  assert.equal(JSON.stringify(s.tasks), before);
  assert.deepEqual(Object.keys(out.tasks).sort(), ['T-1', 'T-2', 'T-4']);
  assert.equal(out.tasks['T-1'].title, 'c');
  assert.equal(out.tasks['T-2'].stream, 'А2');
  assert.equal(out.seq, 16);
  assert.deepEqual(out.txLog.events.map((e) => e.seq), [11, 12, 13, 14, 15, 16]);
});

test('visibleTasks incremental patching equals a full rebuild over random action sequences', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const ids = Array.from({ length: 40 }, (_, i) => 'T-' + (i + 1));
  let s = reduce(initialState(), { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: ids.map((id) => task(id, { rank: rnd(20) })), seq: 1 } });
  let seq = 1;
  const versions = Object.fromEntries(ids.map((id) => [id, 1]));
  const expected = (st) => {
    const all = Object.keys(st.tasks).map((id) => visibleTask(st, id))
      .concat(Object.values(st.pendingCreates).map((t) => visibleTask(st, t.id)));
    return all.sort((a, b) => (a.rank - b.rank) || ((Number.isFinite(a.num) ? a.num : Infinity) - (Number.isFinite(b.num) ? b.num : Infinity)) || (a.id < b.id ? -1 : 1))
      .map((t) => `${t.id}:${t.title}:${t.rank}:${t.status}`);
  };
  for (let step = 0; step < 400; step++) {
    const id = ids[rnd(ids.length)];
    const k = rnd(10);
    if (k < 4) {
      versions[id] = (versions[id] || 1) + 1;
      s = reduce(s, { type: A.TX, event: upd(++seq, task(id, { title: 't' + step, rank: k === 0 ? rnd(20) : s.tasks[id] ? s.tasks[id].rank : 1, version: versions[id] })) });
    } else if (k < 6) {
      s = reduce(s, { type: A.OPTIMISTIC_UPDATE, id, patch: { status: ['Backlog', 'Done', 'In Progress'][rnd(3)], title: 'o' + step }, cmdId: 'c' + step });
    } else if (k < 7) {
      s = reduce(s, { type: A.CMD_RESULT, cmdId: 'c' + (step - rnd(5)), response: { ok: true, result: 'noop' } });
    } else if (k < 8) {
      s = reduce(s, { type: A.OPTIMISTIC_CREATE, cmdId: 'n' + step, task: tempTaskFrom({ title: 'n' + step }, { cmdId: 'n' + step, rank: rnd(20) }) });
    } else if (k < 9) {
      s = reduce(s, { type: A.TX, event: ev(++seq, 'task.deleted', { task: task(id) }, { entity_id: id }) });
    } else {
      s = reduce(s, { type: A.TOAST_ADD, toast: { message: 'x' } });
    }
    if (rnd(3)) assert.deepEqual(visibleTasks(s).map((t) => `${t.id}:${t.title}:${t.rank}:${t.status}`), expected(s), 'step ' + step);
  }
});
