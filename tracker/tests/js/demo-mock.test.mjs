// node --test tests/js/  — the static demo's pure helpers (demo/src): first-load date shift, the CSV stand-in for
// the Excel export, the processor port's basics. Parity of the processor with kch_tracker/processor.py is checked
// command by command in tests/test_demo_parity.py; the browser behaviour in tests/e2e/test_static_demo.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftDays, shiftDate, shiftTs, shiftDeep, seedDb, localTodayIso } from '../../demo/src/storage.js';
import { buildCsv, whenText, csvFileName, CSV_COLUMNS } from '../../demo/src/csv.js';
import { executeCommand, eventsSince, eventsBefore, taskHistory, CommandError } from '../../demo/src/processor.js';
import { defaultEraFor, cleanText, normalizeField } from '../../demo/src/domain.js';

const task = (over = {}) => ({
  id: 'T-1', num: 1, title: 'Задача', stream: null, jira: null, type: null, status: 'Backlog', owner: 'Аида', priority: null,
  start_date: '2026-09-28', end_date: '2026-10-05', deadline: '2026-10-02', depends_on: null, progress: null, comment: null,
  archived: false, rank: 1, created_at: '2026-09-20T06:00:00.000Z', created_by: 'Аида', updated_at: '2026-09-20T06:00:00.000Z',
  updated_by: 'Аида', closed_at: null, version: 1, ...over,
});

const SEED = {
  format: 1, anchor: '2026-10-01', tz: 'Europe/Moscow', version: '1.0.0',
  meta: { next_task_num: 3, last_import_seq: 1, import_next_num: 3 },
  dicts: {
    status: [
      { kind: 'status', value: 'Backlog', color: null, sort_order: 1, active: true, final: false, extra: {} },
      { kind: 'status', value: 'Done', color: null, sort_order: 2, active: true, final: true, extra: {} },
      { kind: 'status', value: 'Cancelled', color: null, sort_order: 3, active: true, final: true, extra: {} },
    ],
    type: [], priority: [], stream: [],
    person: [{ kind: 'person', value: 'Аида', color: null, sort_order: 1, active: true, final: false, extra: { era: 'lover' } }],
  },
  tasks: [task(), task({ id: 'T-2', num: 2, title: 'Вторая', deadline: null, archived: true, rank: 2, status: 'Done', closed_at: '2026-09-25T09:00:00.000Z' })],
  events: [
    { seq: 1, ts: '2026-09-20T06:00:00.000Z', actor: 'demo', type: 'import.done', entity_id: null, version: null, cmd_id: null, payload: { summary: { source: 'demo' } }, result: 'applied', conflicts: [] },
  ],
};

// ─── date shift ──────────────────────────────────────────────────────────────

test('shiftDays / shiftDate / shiftTs move by whole calendar days', () => {
  assert.equal(shiftDays('2026-10-01', '2026-10-11'), 10);
  assert.equal(shiftDays('2026-10-01', '2026-09-30'), -1);
  assert.equal(shiftDays('2026-02-27', '2026-03-02'), 3);
  assert.equal(shiftDays('garbage', '2026-10-01'), 0);
  assert.equal(shiftDate('2026-12-30', 3), '2027-01-02');
  assert.equal(shiftDate('2024-02-28', 1), '2024-02-29');
  assert.equal(shiftDate(null, 3), null);
  assert.equal(shiftTs('2026-09-30T15:05:00.000Z', 2), '2026-10-02T15:05:00.000Z');
  assert.equal(shiftTs('not a date', 2), 'not a date');
  assert.match(localTodayIso(new Date(2026, 0, 5)), /^2026-01-05$/);
});

test('shiftDeep: task dates, timestamps, [old, new] date pairs of changes and stored conflicts', () => {
  const ev = {
    seq: 2, ts: '2026-09-30T10:00:00.000Z', type: 'task.updated',
    payload: {
      changes: { deadline: ['2026-10-01', '2026-10-05'], title: ['2026-10-01', 'x'], status: ['Backlog', 'Done'] },
      task: task({ closed_at: '2026-09-30T10:00:00.000Z' }),
    },
    conflicts: [{ field: 'start_date', yours: '2026-10-03', theirs: '2026-10-01', at: '2026-09-29T08:00:00.000Z', field_at: '2026-09-29T08:00:00.000Z' },
      { field: 'title', yours: '2026-10-03', theirs: 'x' }],
  };
  const s = shiftDeep(ev, 5);
  assert.equal(s.ts, '2026-10-05T10:00:00.000Z');
  assert.deepEqual(s.payload.changes.deadline, ['2026-10-06', '2026-10-10']);
  assert.deepEqual(s.payload.changes.title, ['2026-10-01', 'x']); // not a date field: text stays
  assert.deepEqual(s.payload.changes.status, ['Backlog', 'Done']);
  assert.equal(s.payload.task.deadline, '2026-10-07');
  assert.equal(s.payload.task.start_date, '2026-10-03');
  assert.equal(s.payload.task.created_at, '2026-09-25T06:00:00.000Z');
  assert.equal(s.payload.task.closed_at, '2026-10-05T10:00:00.000Z');
  assert.deepEqual(s.conflicts[0], { field: 'start_date', yours: '2026-10-08', theirs: '2026-10-06', at: '2026-10-04T08:00:00.000Z', field_at: '2026-10-04T08:00:00.000Z' });
  assert.equal(s.conflicts[1].yours, '2026-10-03');
  assert.equal(ev.ts, '2026-09-30T10:00:00.000Z'); // a copy: the input is untouched
});

test('seedDb: the embedded seed moved to «today», seq from the log', () => {
  const db = seedDb(SEED, '2026-10-11');
  assert.equal(db.shift, 10);
  assert.equal(db.seededFor, '2026-10-11');
  assert.equal(db.seq, 1);
  assert.equal(db.tasks[0].deadline, '2026-10-12');
  assert.equal(db.tasks[1].closed_at, '2026-10-05T09:00:00.000Z');
  assert.equal(db.events[0].ts, '2026-09-30T06:00:00.000Z');
  assert.equal(SEED.tasks[0].deadline, '2026-10-02');
  assert.equal(seedDb(SEED, '2026-10-01').tasks[0].deadline, '2026-10-02');
});

// ─── CSV ─────────────────────────────────────────────────────────────────────

test('buildCsv: BOM, «;», CRLF, the sheet columns, «Когда», quoting and formula guard', () => {
  const csv = buildCsv([
    task({ id: 'T-2', num: 2, rank: 2, title: 'Сравнить; «форматы»\nи "кавычки"', jira: '=HYPERLINK("x")', progress: '-5%', archived: true }),
    task(),
  ], { today: '2026-10-01', tz: 'Europe/Moscow' });
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.map(([, h]) => h).join(';'));
  assert.equal(lines[0].split(';').length, 19);
  assert.equal(lines[1], 'T-1;;Задача;;;Backlog;Аида;;28.09.2026;05.10.2026;02.10.2026;завтра;;;;нет;20.09.2026;20.09.2026 09:00:00;Аида');
  assert.ok(lines[2].startsWith('T-2;;"Сравнить; «форматы»\nи ""кавычки""";"\'=HYPERLINK(""x"")"'));
  assert.ok(lines[2].includes(';-5%;'));
  assert.ok(lines[2].includes(';да;'));
  assert.equal(lines.at(-1), '');
  const active = buildCsv([task(), task({ id: 'T-2', num: 2, archived: true })], { today: '2026-10-01', includeArchived: false });
  assert.equal(active.split('\r\n').filter(Boolean).length, 2);
  assert.equal(csvFileName('2026-10-01'), 'kch-tracker-2026-10-01.csv');
});

test('whenText follows the sheet (xlsx_io.when_text)', () => {
  assert.equal(whenText('2026-10-01', '2026-10-01'), 'сегодня');
  assert.equal(whenText('2026-10-02', '2026-10-01'), 'завтра');
  assert.equal(whenText('2026-09-30', '2026-10-01'), 'вчера');
  assert.equal(whenText('2026-10-11', '2026-10-01'), 'через 10 дн.');
  assert.equal(whenText('2026-09-24', '2026-10-01'), '7 дн. назад');
  assert.equal(whenText(null, '2026-10-01'), '');
});

// ─── processor basics (full parity: tests/test_demo_parity.py) ───────────────

test('processor: CAS, closed_at, history and event pages over a plain object', () => {
  const db = JSON.parse(JSON.stringify({ ...SEED, seq: 1 }));
  const now = (i) => `2026-10-01T10:00:0${i}.000Z`;
  let [r] = executeCommand(db, { cmd_id: 'a', type: 'task.update', task_id: 'T-1', changes: { status: { from: 'Backlog', to: 'Done' } } }, 'Аида', true, { now: now(1) });
  assert.equal(r.result, 'applied');
  assert.equal(r.task.closed_at, now(1));
  [r] = executeCommand(db, { cmd_id: 'b', type: 'task.update', task_id: 'T-1', changes: { status: { from: 'Backlog', to: 'Cancelled' } } }, 'Аида', true, { now: now(2) });
  assert.equal(r.result, 'conflict');
  assert.deepEqual(r.conflicts[0], { field: 'status', yours: 'Cancelled', theirs: 'Done', by: 'Аида', at: now(1), field_by: 'Аида', field_at: now(1) });
  [r] = executeCommand(db, { cmd_id: 'c', type: 'task.update', task_id: 'T-1', force: true, changes: { status: { to: 'Cancelled' } } }, 'Аида', true, { now: now(3) });
  assert.equal(r.task.closed_at, now(1)); // Done → Cancelled keeps the close time
  [r] = executeCommand(db, { cmd_id: 'a', type: 'task.update', task_id: 'T-1', changes: { title: { to: 'x' } } }, 'Аида', true, { now: now(4) });
  assert.equal(r.result, 'duplicate');
  assert.equal(r.seq, 2);
  assert.deepEqual(eventsSince(db, 1, 10).map((e) => e.seq), [2, 3]);
  assert.deepEqual(eventsBefore(db, null, 2).map((e) => e.seq), [3, 2]);
  assert.deepEqual(taskHistory(db, 'T-1').map((e) => e.seq), [3, 2]);
  assert.ok(!('result' in eventsSince(db, 0, 1)[0]));
  assert.throws(() => executeCommand(db, { cmd_id: 'd', type: 'task.create', data: { title: '' } }, 'Аида', true),
    (e) => e instanceof CommandError && e.status === 422 && e.details.title === 'Название задачи обязательно');
});

test('domain port: era hash, text cleaning, strict / loose normalization', () => {
  assert.equal(defaultEraFor('Аида'), 'lover');
  assert.equal(defaultEraFor('Екатерина'), defaultEraFor('Екатерина'));
  assert.ok(['debut', 'fearless', 'speaknow', 'red', '1989', 'reputation', 'lover', 'folklore', 'evermore', 'midnights', 'ttpd', 'showgirl'].includes(defaultEraFor('Екатерина')));
  assert.equal(cleanText('a\r\nb\u0007 😀\uD800'), 'a\nb 😀');
  assert.equal(normalizeField('jira', 5.0), '5');
  assert.equal(normalizeField('archived', 'да'), true);
  assert.equal(normalizeField('deadline', ' '), null);
  assert.equal(normalizeField('deadline', 'garbage', { strict: false }), 'garbage');
  assert.throws(() => normalizeField('deadline', '2026-02-30'), /Несуществующая дата/);
});
