// node --test tests/js/  — statistics vs the sheet «Дашборд» / «Нагрузка» semantics
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStats, countBy } from '../../kch_tracker/static/js/core/stats.js';
import { NONE } from '../../kch_tracker/static/js/core/model.js';

function withTZ(tz, fn) {
  const prev = process.env.TZ;
  process.env.TZ = tz;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  }
}

const S = (value, sort_order, final = false, color = null) => ({ kind: 'status', value, sort_order, final, active: true, color, extra: {} });
const DICTS = {
  status: [S('Backlog', 1, false, '#E8EAED'), S('In Progress', 2, false, '#C9DAF8'), S('Blocked', 3), S('Review', 4), S('Done', 5, true, '#D9EAD3'), S('Cancelled', 6, true)],
  stream: [
    { kind: 'stream', value: 'Альфа', sort_order: 1, active: true, color: '#F9CFE3' },
    { kind: 'stream', value: 'Бета', sort_order: 2, active: true, color: null },
    { kind: 'stream', value: 'Пустой', sort_order: 3, active: true, color: null },
  ],
  person: [
    { kind: 'person', value: 'Аня', sort_order: 1, active: true, extra: {} },
    { kind: 'person', value: 'Боря', sort_order: 2, active: true, extra: {} },
    { kind: 'person', value: 'Ушедший', sort_order: 3, active: false, extra: {} },
  ],
  type: [{ kind: 'type', value: 'Change', sort_order: 1, active: true }],
  priority: [{ kind: 'priority', value: '1 - Высокий', sort_order: 1, active: true }],
};

let n = 0;
function T(o) {
  n += 1;
  return {
    id: 'T-' + n, num: n, title: 't' + n, stream: null, jira: null, type: null, status: null, owner: null,
    priority: null, start_date: null, end_date: null, deadline: null, depends_on: null, progress: null,
    comment: null, archived: false, rank: n, version: 1,
    created_at: '2026-09-01T09:00:00.000Z', closed_at: null, ...o,
  };
}

const TODAY = '2026-09-30'; // Wednesday; week = 28.09..04.10

const TASKS = [
  T({ stream: 'Альфа', status: 'In Progress', owner: 'Аня', deadline: '2026-09-29', start_date: '2026-09-20' }), // overdue
  T({ stream: 'Альфа', status: 'Done', owner: 'Аня', deadline: '2026-09-01', start_date: '2026-08-20', end_date: '2026-08-25', closed_at: '2026-09-29T10:00:00.000Z' }), // done, not overdue
  T({ stream: 'Бета', status: 'Blocked', owner: 'Боря', deadline: '2026-10-07', start_date: '2026-09-01', end_date: '2026-09-10' }), // dueWeek
  T({ stream: 'Бета', status: 'Review', owner: 'Боря', deadline: '2026-10-08' }), // not dueWeek (+8)
  T({ stream: null, status: null, owner: null, deadline: '2026-09-30' }), // no stream/status/owner, dueWeek (today)
  T({ stream: 'Альфа', status: 'Cancelled', owner: 'Ушедший', start_date: '2026-09-10', end_date: '2026-09-05' }), // end<start
  T({ stream: 'Гамма', status: 'Backlog', owner: 'Чужой', start_date: '2026-09-01', end_date: '2026-09-10', deadline: '2026-09-05' }), // unknown stream/owner, deadline<end, overdue
  T({ stream: 'Альфа', status: 'Done', owner: 'Аня', archived: true, closed_at: '2026-09-28T08:00:00.000Z', created_at: '2026-09-28T07:00:00.000Z' }), // archived
  T({ stream: 'Бета', status: 'In Progress', owner: 'Боря', archived: true, deadline: '2026-01-01' }), // archived overdue (ignored)
  T({ stream: 'Альфа', status: 'Wip', owner: 'Аня' }), // unknown status
];

test('totals: archived excluded, active = total − final', () => {
  const s = computeStats(TASKS, DICTS, TODAY);
  assert.equal(s.total, 8);
  assert.equal(s.done, 2); // Done + Cancelled
  assert.equal(s.active, 6);
  assert.equal(s.archivedTotal, 2);
  const s2 = computeStats(TASKS, DICTS, TODAY, { includeArchived: true });
  assert.equal(s2.total, 10);
  assert.equal(s2.done, 3);
  assert.equal(s2.active, 7);
});

test('byStatus: dict order + unknown + «Без статуса»; Σ = total («Сверка ✓ сходится»)', () => {
  const s = computeStats(TASKS, DICTS, TODAY);
  assert.deepEqual(s.byStatus.map((r) => [r.value, r.count]), [
    ['Backlog', 1], ['In Progress', 1], ['Blocked', 1], ['Review', 1], ['Done', 1], ['Cancelled', 1], ['Wip', 1], [NONE, 1],
  ]);
  assert.equal(s.byStatus.reduce((a, r) => a + r.count, 0), s.total);
  assert.equal(s.byStatus.at(-1).label, 'Без статуса');
  assert.equal(s.byStatus[0].color, '#E8EAED');
  assert.equal(s.byStatus.find((r) => r.value === 'Done').final, true);
  // empty input still lists all statuses + «Без статуса» with zeros
  const e = computeStats([], DICTS, TODAY);
  assert.equal(e.byStatus.length, 7);
  assert.ok(e.byStatus.every((r) => r.count === 0));
  assert.equal(e.total, 0);
  assert.equal(e.active, 0);
});

test('stream × status matrix (only used streams, NONE row last, totals)', () => {
  const { streamStatus: m } = computeStats(TASKS, DICTS, TODAY);
  assert.deepEqual(m.streams, ['Альфа', 'Бета', 'Гамма', NONE]); // 'Пустой' unused → omitted
  assert.deepEqual(m.statuses, ['Backlog', 'In Progress', 'Blocked', 'Review', 'Done', 'Cancelled', 'Wip', NONE]);
  assert.equal(m.matrix['Альфа']['In Progress'], 1);
  assert.equal(m.matrix['Альфа'].Done, 1);
  assert.equal(m.matrix['Альфа'].Cancelled, 1);
  assert.equal(m.matrix['Альфа'].Wip, 1);
  assert.equal(m.matrix[NONE][NONE], 1);
  assert.equal(m.rowTotals['Альфа'], 4);
  assert.equal(m.rowTotals['Бета'], 2);
  assert.equal(m.totals.Done, 1);
  assert.equal(m.total, 8);
  const sumRows = Object.values(m.rowTotals).reduce((a, b) => a + b, 0);
  const sumCols = Object.values(m.totals).reduce((a, b) => a + b, 0);
  assert.equal(sumRows, 8);
  assert.equal(sumCols, 8);
});

test('workload («Нагрузка»): rows, active = total − done, overdue/dueWeek exclude final, «Без исполнителя»', () => {
  const s = computeStats(TASKS, DICTS, TODAY);
  assert.deepEqual(s.workload.map((r) => r.person), ['Аня', 'Боря', 'Ушедший', 'Чужой', NONE]);
  const by = Object.fromEntries(s.workload.map((r) => [r.person, r]));
  assert.deepEqual(
    [by['Аня'].total, by['Аня'].active, by['Аня'].done, by['Аня'].overdue, by['Аня'].dueWeek],
    [3, 2, 1, 1, 0],
  );
  assert.deepEqual([by['Боря'].total, by['Боря'].active, by['Боря'].dueWeek, by['Боря'].overdue], [2, 2, 1, 0]);
  assert.equal(by['Ушедший'].done, 1); // inactive person with tasks still shows
  assert.equal(by['Чужой'].overdue, 1);
  assert.equal(by[NONE].label, 'Без исполнителя');
  assert.equal(by[NONE].noStatus, 1);
  assert.equal(by[NONE].dueWeek, 1); // deadline today counts (today ≤ d ≤ today+7)
  assert.deepEqual(by['Аня'].byStatus, { 'In Progress': 1, Done: 1, Wip: 1 });
  assert.equal(by['Аня'].load, 1); // max active
  assert.equal(by['Ушедший'].load, 0);
  assert.equal(s.workload.reduce((a, r) => a + r.total, 0), s.total);
  // «Без исполнителя» row is present even when empty (like the sheet)
  const only = computeStats([T({ owner: 'Аня' })], DICTS, TODAY);
  assert.equal(only.workload.at(-1).person, NONE);
  assert.equal(only.workload.at(-1).total, 0);
});

test('quality («Качество данных»)', () => {
  const s = computeStats(TASKS, DICTS, TODAY);
  assert.deepEqual(s.quality, {
    noStatus: 1, noStream: 1, noOwner: 1,
    noDates: 3, // empty «Начало»: T4, T5, T10 (archived excluded)
    deadlineBeforeEnd: 1, endBeforeStart: 1, archived: 2,
  });
});

test('kpi: roles, overdue/dueWeek/dueSoon, closed/created this week', () => {
  withTZ('Europe/Moscow', () => {
    const s = computeStats(TASKS, DICTS, TODAY);
    assert.equal(s.kpi.inProgress, 1); // archived In Progress not counted
    assert.equal(s.kpi.blocked, 1);
    assert.equal(s.kpi.review, 1);
    assert.equal(s.kpi.overdue, 2);
    assert.equal(s.kpi.dueWeek, 2);
    assert.equal(s.kpi.dueSoon, 1);
    // closed this week: T2 (29.09); the archived T8 (28.09) only «С архивом» — the card equals its drill-down
    // (model.applyFilters({closedWeek})), the weekly flow chart below keeps counting history
    assert.equal(s.kpi.closedThisWeek, 1);
    assert.equal(s.kpi.createdThisWeek, 0);   // the only task created this week (T8) is archived
    const withArchive = computeStats(TASKS, DICTS, TODAY, { includeArchived: true });
    assert.equal(withArchive.kpi.closedThisWeek, 2);
    assert.equal(withArchive.kpi.createdThisWeek, 1);
    assert.deepEqual(s.lists.overdue.map((t) => t.deadline), ['2026-09-05', '2026-09-29']);
    assert.deepEqual(s.lists.dueWeek.map((t) => t.deadline), ['2026-09-30', '2026-10-07']);
  });
});

test('weekly: 12 Monday buckets, oldest → newest, created/closed', () => {
  withTZ('Europe/Moscow', () => {
    const s = computeStats(TASKS, DICTS, TODAY);
    assert.equal(s.weekly.length, 12);
    assert.equal(s.weekly.at(-1).week, '2026-09-28');
    assert.equal(s.weekly[0].week, '2026-07-13');
    for (let i = 1; i < 12; i++) {
      const a = Date.parse(s.weekly[i - 1].week), b = Date.parse(s.weekly[i].week);
      assert.equal((b - a) / 86400000, 7);
    }
    assert.equal(s.weekly.at(-1).closed, 2);
    assert.equal(s.weekly.at(-1).created, 1);
    const w0901 = s.weekly.find((w) => w.week === '2026-08-31');
    assert.equal(w0901.created, 9); // all others created 01.09 (Tuesday of that week)
    assert.equal(computeStats(TASKS, DICTS, TODAY, { weeks: 4 }).weekly.length, 4);
  });
});

test('weekly: timestamp is bucketed by LOCAL date', () => {
  const t = [T({ status: 'Done', created_at: '2026-09-27T22:30:00.000Z', closed_at: '2026-09-27T22:30:00.000Z' })];
  withTZ('Europe/Moscow', () => { // 28.09 01:30 MSK → this week
    const s = computeStats(t, DICTS, TODAY);
    assert.equal(s.weekly.at(-1).created, 1);
    assert.equal(s.kpi.closedThisWeek, 1);
  });
  withTZ('UTC', () => { // 27.09 → previous week
    const s = computeStats(t, DICTS, TODAY);
    assert.equal(s.weekly.at(-1).created, 0);
    assert.equal(s.weekly.at(-2).created, 1);
    assert.equal(s.kpi.closedThisWeek, 0);
  });
});

test('closed_at on a non-final (reopened) task is not counted as closed', () => {
  const s = computeStats([T({ status: 'In Progress', closed_at: '2026-09-29T10:00:00.000Z' })], DICTS, TODAY);
  assert.equal(s.kpi.closedThisWeek, 0);
});

test('countBy helper', () => {
  const r = countBy(TASKS.filter((t) => !t.archived), 'stream', DICTS, { includeEmpty: true });
  assert.deepEqual(r.map((x) => [x.value, x.count]), [['Альфа', 4], ['Бета', 2], ['Пустой', 0], ['Гамма', 1], [NONE, 1]]);
  const r2 = countBy([], 'type', DICTS, { includeEmpty: false });
  assert.deepEqual(r2, []);
});

test('robust to null/garbage input', () => {
  const s = computeStats(null, {}, TODAY);
  assert.equal(s.total, 0);
  assert.equal(s.workload.length, 1); // only «Без исполнителя»
  assert.equal(s.byStatus.length, 1); // only «Без статуса»
  const s2 = computeStats([null, T({ status: 'Done' })], {}, TODAY);
  assert.equal(s2.done, 1); // default finals without dicts
});

// ─── regressions (adversarial review) ────────────────────────────────────────

test('dict values like "__proto__" / "constructor" are ordinary keys in the result maps', () => {
  const tasks = [
    T({ stream: '__proto__', status: '__proto__', owner: 'Аня' }),
    T({ stream: '__proto__', status: 'constructor', owner: 'Аня' }),
    T({ stream: 'Альфа', status: 'Backlog', owner: 'Аня' }),
  ];
  const st = computeStats(tasks, DICTS, TODAY);
  assert.equal(st.streamStatus.matrix.__proto__.__proto__, 1);
  assert.equal(st.streamStatus.matrix.__proto__.constructor, 1);
  assert.equal(st.streamStatus.rowTotals.__proto__, 2);
  assert.equal(st.streamStatus.totals.__proto__, 1);
  assert.ok(Object.keys(st.streamStatus.matrix).includes('__proto__'));
  assert.equal(Object.getPrototypeOf(st.streamStatus.matrix), Object.prototype);
  const w = st.workload.find((r) => r.person === 'Аня');
  assert.equal(w.byStatus.__proto__, 1);
  assert.equal(w.byStatus.constructor, 1);
  // invalid today falls back to the real today instead of producing null weeks
  const s2 = computeStats(tasks, DICTS, 'bogus');
  assert.ok(s2.weekly.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.week)));
});
