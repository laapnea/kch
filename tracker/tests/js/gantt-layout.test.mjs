// node --test tests/js/  — Gantt timeline/bar layout
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTimeline, layoutBars, autoRange, taskSpan, dateToX, xToDate, rowsHeight, GANTT_SCALES,
} from '../../kch_tracker/static/js/core/gantt-layout.js';
import { NONE } from '../../kch_tracker/static/js/core/model.js';

const DICTS = {
  status: [
    { kind: 'status', value: 'Backlog', color: '#E8EAED', sort_order: 1, active: true, final: false },
    { kind: 'status', value: 'Done', color: '#D9EAD3', sort_order: 2, active: true, final: true },
  ],
  stream: [
    { kind: 'stream', value: 'Бета', color: null, sort_order: 2, active: true },
    { kind: 'stream', value: 'Альфа', color: '#F9CFE3', sort_order: 1, active: true },
  ],
  person: [{ kind: 'person', value: 'Аня', sort_order: 1, active: true, extra: {} }],
  type: [], priority: [],
};

function T(o) {
  return { id: 'T-1', title: 't', stream: null, status: 'Backlog', owner: null, start_date: null, end_date: null, deadline: null, depends_on: null, rank: 1, ...o };
}

test('buildTimeline day scale: columns, weekends, today, month labels', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-11', scale: 'day', today: '2026-09-30' });
  assert.equal(tl.days, 14);
  assert.equal(tl.pxPerDay, GANTT_SCALES.day.pxPerDay);
  assert.equal(tl.width, 14 * tl.pxPerDay);
  assert.equal(tl.columns.length, 14);
  assert.equal(tl.columns[0].iso, '2026-09-28');
  assert.equal(tl.columns[0].label, '28');
  assert.equal(tl.columns[0].sublabel, 'пн');
  assert.equal(tl.columns[0].monthLabel, 'Сентябрь 2026');
  assert.equal(tl.columns[3].monthLabel, 'Октябрь 2026'); // 01.10
  assert.equal(tl.columns[1].monthLabel, undefined);
  assert.deepEqual(tl.columns.filter((c) => c.isWeekend).map((c) => c.iso), ['2026-10-03', '2026-10-04', '2026-10-10', '2026-10-11']);
  assert.deepEqual(tl.columns.filter((c) => c.isToday).map((c) => c.iso), ['2026-09-30']);
  assert.deepEqual(tl.weekends, [{ x: 5 * 32, w: 64 }, { x: 12 * 32, w: 64 }]);
  assert.equal(tl.todayX, 2 * 32 + 16);
  assert.equal(tl.columns[5].x, 5 * 32);
});

test('buildTimeline: weekends when starting on Sunday / Saturday, today outside range', () => {
  const sun = buildTimeline({ from: '2026-10-04', to: '2026-10-10', scale: 'day', today: '2026-09-30' });
  assert.deepEqual(sun.weekends, [{ x: 0, w: 32 }, { x: 6 * 32, w: 32 }]);
  assert.equal(sun.todayX, null);
  const sat = buildTimeline({ from: '2026-10-03', to: '2026-10-05', scale: 'day', today: '2026-10-05' });
  assert.deepEqual(sat.weekends, [{ x: 0, w: 64 }]);
  assert.equal(sat.todayX, 2 * 32 + 16);
});

test('buildTimeline week scale snaps to Monday..Sunday', () => {
  const tl = buildTimeline({ from: '2026-09-30', to: '2026-10-20', scale: 'week', today: '2026-10-01' });
  assert.equal(tl.from, '2026-09-28');
  assert.equal(tl.to, '2026-10-25');
  assert.equal(tl.days, 28);
  assert.equal(tl.columns.length, 4);
  assert.deepEqual(tl.columns.map((c) => c.label), ['28.09', '05.10', '12.10', '19.10']);
  assert.equal(tl.columns[0].sublabel, 'нед 40');
  assert.equal(tl.columns[0].w, 7 * GANTT_SCALES.week.pxPerDay);
  assert.deepEqual(tl.columns.map((c) => c.isToday), [true, false, false, false]);
  assert.equal(tl.columns[0].monthLabel, 'Сентябрь 2026');
  assert.equal(tl.columns[1].monthLabel, 'Октябрь 2026');
  assert.equal(tl.columns[2].monthLabel, undefined);
  assert.equal(tl.weekends.length, 4);
});

test('buildTimeline month scale: variable widths, year labels', () => {
  const tl = buildTimeline({ from: '2026-11-15', to: '2027-02-03', scale: 'month', today: '2026-12-31' });
  assert.equal(tl.from, '2026-11-01');
  assert.equal(tl.to, '2027-02-28');
  assert.deepEqual(tl.columns.map((c) => c.label), ['Ноя', 'Дек', 'Янв', 'Фев']);
  assert.deepEqual(tl.columns.map((c) => c.days), [30, 31, 31, 28]);
  assert.deepEqual(tl.columns.map((c) => c.monthLabel), ['2026', undefined, '2027', undefined]);
  assert.deepEqual(tl.columns.map((c) => c.isToday), [false, true, false, false]);
  assert.equal(tl.columns[1].x, 30 * 4);
  assert.equal(tl.width, (30 + 31 + 31 + 28) * 4);
  assert.deepEqual(tl.weekends, []);
});

test('buildTimeline is DST-safe and handles swapped / missing bounds', () => {
  const tl = buildTimeline({ from: '2026-10-31', to: '2026-10-20', scale: 'day', today: '2026-10-25' });
  assert.equal(tl.from, '2026-10-20');
  assert.equal(tl.days, 12);
  assert.equal(new Set(tl.columns.map((c) => c.iso)).size, 12);
  assert.equal(tl.columns.at(-1).iso, '2026-10-31');
  const d = buildTimeline({ scale: 'day', today: '2026-09-30' });
  assert.equal(d.from, '2026-09-28');
  assert.equal(d.days, 28);
  const huge = buildTimeline({ from: '2000-01-01', to: '2099-01-01', scale: 'day', today: '2026-01-01' });
  assert.ok(huge.days <= 3 * 366);
  const custom = buildTimeline({ from: '2026-09-28', to: '2026-09-29', pxPerDay: 50 });
  assert.equal(custom.width, 100);
});

test('dateToX / xToDate', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-11', scale: 'day', today: '2026-09-30' });
  assert.equal(dateToX(tl, '2026-09-28'), 0);
  assert.equal(dateToX(tl, '2026-10-01'), 96);
  assert.equal(dateToX(tl, '2026-09-27'), -32);
  assert.equal(dateToX(tl, 'bad'), null);
  assert.equal(xToDate(tl, 0), '2026-09-28');
  assert.equal(xToDate(tl, 97), '2026-10-01');
  assert.equal(xToDate(tl, -500), '2026-09-28');
  assert.equal(xToDate(tl, 99999), '2026-10-11');
});

test('taskSpan: bar / 1-day bars / milestone / nothing', () => {
  assert.deepEqual(taskSpan(T({ start_date: '2026-10-01', end_date: '2026-10-03' })), { start: '2026-10-01', end: '2026-10-03', milestone: false, invalid: false });
  assert.deepEqual(taskSpan(T({ start_date: '2026-10-01' })), { start: '2026-10-01', end: '2026-10-01', milestone: false, invalid: false });
  assert.deepEqual(taskSpan(T({ end_date: '2026-10-05' })), { start: '2026-10-05', end: '2026-10-05', milestone: false, invalid: false });
  assert.deepEqual(taskSpan(T({ deadline: '2026-10-07' })), { start: '2026-10-07', end: '2026-10-07', milestone: true, invalid: false });
  assert.deepEqual(taskSpan(T({ start_date: '2026-10-05', end_date: '2026-10-01' })), { start: '2026-10-05', end: '2026-10-05', milestone: false, invalid: true });
  assert.equal(taskSpan(T({})), null);
  // start/end take precedence over deadline (deadline becomes a marker)
  assert.equal(taskSpan(T({ start_date: '2026-10-01', deadline: '2026-10-09' })).milestone, false);
});

test('layoutBars: geometry (inclusive end), milestone, deadline marker, clipping, out of range', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-11', scale: 'day', today: '2026-09-30' });
  const tasks = [
    T({ id: 'A', start_date: '2026-09-29', end_date: '2026-10-01', deadline: '2026-10-02', rank: 1 }),
    T({ id: 'B', start_date: '2026-10-05', rank: 2 }),
    T({ id: 'C', deadline: '2026-10-06', rank: 3 }),
    T({ id: 'D', start_date: '2026-09-20', end_date: '2026-09-29', rank: 4 }),
    T({ id: 'E', start_date: '2026-10-10', end_date: '2026-10-20', rank: 5 }),
    T({ id: 'F', start_date: '2026-08-01', end_date: '2026-08-02', rank: 6 }),
    T({ id: 'G', deadline: '2026-12-01', rank: 7 }),
    T({ id: 'H', rank: 8 }),
    T({ id: 'I', start_date: '2026-09-01', end_date: '2026-12-31', rank: 9, status: 'Done' }),
  ];
  const rows = layoutBars(tasks, tl, { dicts: DICTS, order: 'input' });
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.H, undefined); // undated excluded by default
  assert.deepEqual([by.A.bar.x, by.A.bar.w, by.A.bar.milestone], [32, 96, false]);
  assert.equal(by.A.deadlineX, 4 * 32 + 16);
  assert.equal(by.A.bar.color, '#E8EAED');
  assert.deepEqual([by.B.bar.x, by.B.bar.w], [7 * 32, 32]); // 1-day bar
  assert.deepEqual([by.C.bar.x, by.C.bar.w, by.C.bar.milestone], [8 * 32 + 16, 0, true]);
  assert.equal(by.C.deadlineX, by.C.bar.x);
  assert.deepEqual([by.D.bar.x, by.D.bar.w, by.D.bar.clippedLeft, by.D.bar.clippedRight], [0, 64, true, false]);
  assert.deepEqual([by.E.bar.x, by.E.bar.w, by.E.bar.clippedLeft, by.E.bar.clippedRight], [12 * 32, 64, false, true]);
  assert.equal(by.F.bar, null);
  assert.equal(by.F.outOfRange, 'before');
  assert.equal(by.G.bar, null);
  assert.equal(by.G.outOfRange, 'after');
  assert.equal(by.G.deadlineX, null);
  assert.deepEqual([by.I.bar.x, by.I.bar.w, by.I.bar.clippedLeft, by.I.bar.clippedRight], [0, tl.width, true, true]);
  assert.equal(by.I.bar.color, '#D9EAD3');
  // y positions are cumulative
  assert.deepEqual(rows.map((r) => r.y), rows.map((_, i) => i * 36));
  assert.equal(rowsHeight(rows), rows.length * 36);
  assert.equal(rowsHeight([]), 0);
  // includeUndated → row with bar null
  const withU = layoutBars(tasks, tl, { dicts: DICTS, includeUndated: true });
  const h = withU.find((r) => r.id === 'H');
  assert.equal(h.bar, null);
  assert.equal(h.outOfRange, null);
  assert.equal(withU.at(-1).id, 'H'); // undated sorted last with order:'start'
});

test('layoutBars: order by start, groups by stream / owner with NONE last, collapsed groups', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-11', scale: 'day', today: '2026-09-30' });
  const tasks = [
    T({ id: 'T-1', stream: 'Бета', owner: 'Аня', start_date: '2026-10-03', rank: 1 }),
    T({ id: 'T-2', stream: 'Альфа', owner: null, start_date: '2026-10-05', rank: 2 }),
    T({ id: 'T-3', stream: null, owner: 'Аня', start_date: '2026-10-01', rank: 3 }),
    T({ id: 'T-4', stream: 'Альфа', owner: 'Аня', start_date: '2026-10-01', rank: 4 }),
  ];
  assert.deepEqual(layoutBars(tasks, tl, { dicts: DICTS }).map((r) => r.id), ['T-3', 'T-4', 'T-1', 'T-2']);
  const g = layoutBars(tasks, tl, { groupBy: 'stream', dicts: DICTS });
  assert.deepEqual(g.map((r) => r.type === 'group' ? `[${r.value}:${r.count}]` : r.id),
    ['[Альфа:2]', 'T-4', 'T-2', '[Бета:1]', 'T-1', `[${NONE}:1]`, 'T-3']);
  const grp = g.filter((r) => r.type === 'group');
  assert.equal(grp[0].color, '#F9CFE3');
  assert.equal(grp[2].label, 'Без стрима');
  assert.equal(grp[0].h, 32);
  assert.equal(g[1].y, 32);
  assert.equal(g[1].group, 'Альфа');
  const o = layoutBars(tasks, tl, { groupBy: 'owner', dicts: DICTS, collapsed: [NONE] });
  assert.deepEqual(o.map((r) => r.type === 'group' ? `[${r.value}${r.collapsed ? '-' : ''}]` : r.id),
    ['[Аня]', 'T-3', 'T-4', 'T-1', `[${NONE}-]`]);
  assert.equal(o.at(-1).label, 'Без исполнителя');
  const c2 = layoutBars(tasks, tl, { groupBy: 'owner', dicts: DICTS, collapsed: new Set(['g:Аня']) });
  assert.equal(c2.filter((r) => r.type === 'task').length, 1);
});

test('layoutBars: dependency warning like the sheet «⚠» (start < max end of deps)', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-11', scale: 'day', today: '2026-09-30' });
  const dep = T({ id: 'T-1', start_date: '2026-09-28', end_date: '2026-10-04' });
  const ok = T({ id: 'T-2', start_date: '2026-10-04', end_date: '2026-10-06', depends_on: 'T-1' });
  const bad = T({ id: 'T-3', start_date: '2026-10-02', depends_on: 'T-1, данные' });
  const unknown = T({ id: 'T-4', start_date: '2026-10-02', depends_on: 'T-99' });
  const rows = layoutBars([ok, bad, unknown], tl, { dicts: DICTS, allTasks: [dep, ok, bad, unknown] });
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by['T-2'].depWarn, false);
  assert.equal(by['T-3'].depWarn, true);
  assert.deepEqual(by['T-3'].deps, ['T-1']);
  assert.equal(by['T-4'].depWarn, false);
});

test('autoRange: covers tasks and today, padded, whole weeks, clamped', () => {
  const r = autoRange([T({ start_date: '2026-10-05', end_date: '2026-10-20' }), T({ deadline: '2026-11-02' })], '2026-09-30');
  assert.equal(r.from, '2026-09-21'); // 30.09 − 7 = 23.09 → Monday 21.09
  assert.equal(r.to, '2026-11-22'); // 02.11 + 14 = 16.11 → Sunday 22.11
  const empty = autoRange([], '2026-09-30');
  assert.equal(empty.from, '2026-09-21');
  assert.ok(empty.to >= '2026-10-19');
  const far = autoRange([T({ start_date: '2019-01-01' }), T({ deadline: '2035-01-01' })], '2026-09-30');
  assert.ok(far.from >= '2025-09-29');
  assert.ok(far.to <= '2027-10-10');
  const tl = buildTimeline({ ...far, scale: 'day', today: '2026-09-30' });
  assert.ok(tl.days < 800);
});

// ─── regressions (adversarial review) ────────────────────────────────────────

test('month headers use nominative month names; bogus inputs do not throw', () => {
  const tl = buildTimeline({ from: '2026-01-01', to: '2026-12-31', scale: 'month', today: '2026-05-10' });
  assert.deepEqual(tl.columns.map((c) => c.label), ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек']);
  const bogus = buildTimeline({ today: 'bogus' });
  assert.ok(bogus.days >= 28);
  assert.equal(buildTimeline({ scale: '__proto__', from: '2026-01-01', to: '2026-01-10', today: '2026-01-05' }).scale, 'day');
  assert.equal(taskSpan(null), null);
  assert.deepEqual(layoutBars(null, bogus), []);
  assert.deepEqual(layoutBars([null, 5, T({ start_date: '2026-01-01' })], null), []);
  assert.deepEqual(autoRange(null, 'bogus').from.length, 10);
});
