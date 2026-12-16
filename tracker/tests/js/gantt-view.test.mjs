// node --test tests/js/  — «Хронология» view helpers (views/gantt-helpers.js): prefs, ranges, header, drag patches,
// dependency arrows, windowing, stable row order.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as H from '../../kch_tracker/static/js/views/gantt-helpers.js';
import { buildTimeline, layoutBars } from '../../kch_tracker/static/js/core/gantt-layout.js';
import { diffDays, weekdayIndex } from '../../kch_tracker/static/js/core/model.js';

const TODAY = '2026-09-30';
const DICTS = {
  status: [
    { kind: 'status', value: 'Backlog', color: '#E8EAED', sort_order: 1, active: true, final: false },
    { kind: 'status', value: 'In Progress', color: '#C9DAF8', sort_order: 2, active: true, final: false },
    { kind: 'status', value: 'Done', color: '#D9EAD3', sort_order: 3, active: true, final: true },
  ],
  stream: [
    { kind: 'stream', value: 'КЧ ММ', color: '#F4A9A8', sort_order: 1, active: true },
    { kind: 'stream', value: 'Марафон', color: '#A4C2F4', sort_order: 2, active: true },
  ],
  person: [], type: [], priority: [],
};
function T(o) {
  return { id: 'T-1', title: 'Задача', stream: null, status: 'Backlog', owner: null, start_date: null, end_date: null, deadline: null, depends_on: null, rank: 1, archived: false, ...o };
}

test('normalizePrefs: defaults, validation, collapsed lists', () => {
  assert.deepEqual(H.normalizePrefs(null), { ...H.DEFAULT_PREFS, collapsed: { stream: [], owner: [] } });
  const p = H.normalizePrefs({ scale: 'week', group: 'owner', color: 'status', order: 'manual', undated: true, deps: false, table: false, collapsed: { owner: ['Аида', 'Аида', 3], stream: 'x' } });
  assert.equal(p.scale, 'week');
  assert.equal(p.group, 'owner');
  assert.equal(p.color, 'status');
  assert.equal(p.order, 'manual');
  assert.equal(p.undated, true);
  assert.equal(p.deps, false);
  assert.equal(p.table, false);
  assert.deepEqual(p.collapsed, { stream: [], owner: ['Аида'] });
  const bad = H.normalizePrefs({ scale: 'year', group: 'status', color: 'owner', table: 'yes' });
  assert.equal(bad.scale, 'day');
  assert.equal(bad.group, 'none');
  assert.equal(bad.color, 'stream');
  assert.equal(bad.table, true);
});

test('planRange: covers tasks and today ± 1.5 viewports, whole weeks, capped', () => {
  const r = H.planRange({ tasks: [T({ start_date: '2026-08-01', end_date: '2026-08-10' })], today: TODAY, viewportDays: 30 });
  assert.equal(weekdayIndex(r.from), 0);
  assert.equal(weekdayIndex(r.to), 6);
  assert.ok(r.from <= '2026-07-25', r.from);            // task start − padBefore
  assert.ok(diffDays(TODAY, r.to) >= 45, r.to);         // 1.5 viewports after today
  const c = H.planRange({ tasks: [], today: TODAY, viewportDays: 10, center: '2027-03-10' });
  assert.ok(c.from <= '2027-03-10' && c.to >= '2027-03-10');
  const huge = H.planRange({ tasks: [], today: TODAY, viewportDays: 2000 });
  assert.ok(diffDays(huge.from, huge.to) + 1 <= H.MAX_RANGE_DAYS);
  assert.ok(huge.from <= TODAY && huge.to >= TODAY);
});

test('extendRange / includeDate', () => {
  const r = { from: '2026-09-28', to: '2026-10-25' };
  const b = H.extendRange(r, 'before', 10);
  assert.equal(b.to, r.to);
  assert.ok(b.from <= '2026-09-18' && weekdayIndex(b.from) === 0);
  const a = H.extendRange(r, 'after', 3);                 // at least a week
  assert.equal(a.from, r.from);
  assert.ok(a.to >= '2026-11-01' && weekdayIndex(a.to) === 6);
  const max = { from: '2026-01-05', to: '2028-12-31' };   // > cap already → unchanged
  assert.equal(H.extendRange(max, 'after', 30), max);
  assert.equal(H.includeDate(r, '2026-10-01'), r);
  const inc = H.includeDate(r, '2027-01-10', 7);
  assert.ok(inc.to >= '2027-01-17' && inc.from === r.from);
  const incB = H.includeDate(r, '2026-06-01', 7);
  assert.ok(incB.from <= '2026-05-25' && incB.to === r.to);
});

test('header cells / months per scale, month lines, visible title', () => {
  const day = buildTimeline({ from: '2026-09-28', to: '2026-10-11', scale: 'day', today: TODAY, pxPerDay: 40 });
  const cells = H.headerCells(day);
  assert.equal(cells.length, 14);
  assert.deepEqual(cells.slice(0, 3).map((c) => c.label), ['28', '29', '30']);
  assert.equal(cells[2].isToday, true);
  assert.equal(cells[5].isWeekend, true);                 // Sat 3 Oct
  assert.equal(cells[0].title, 'пн, 28 сен');
  const months = H.headerMonths(day);
  assert.deepEqual(months.map((m) => [m.label, m.x, m.w]), [['Сентябрь 2026', 0, 120], ['Октябрь 2026', 120, 440]]);

  const week = buildTimeline({ from: '2026-09-28', to: '2026-10-25', scale: 'week', today: TODAY, pxPerDay: 14 });
  const wc = H.headerCells(week);
  assert.deepEqual(wc.map((c) => c.label), ['28–4', '5–11', '12–18', '19–25']);
  assert.equal(wc[0].w, 98);
  assert.equal(wc[0].isToday, true);

  const month = buildTimeline({ from: '2026-11-10', to: '2027-02-10', scale: 'month', today: TODAY, pxPerDay: 4 });
  assert.deepEqual(H.headerCells(month).map((c) => c.label), ['Ноя', 'Дек', 'Янв', 'Фев']);
  assert.deepEqual(H.headerMonths(month).map((m) => m.label), ['2026', '2027']);
  assert.deepEqual(H.monthLines(month), [30 * 4, 61 * 4, 92 * 4]);

  assert.equal(H.visibleTitle(day, 0, 100), 'Сентябрь 2026');
  assert.equal(H.visibleTitle(day, 0, 400), 'Сентябрь — октябрь 2026');
  assert.equal(H.visibleTitle(month, 0, 9999), 'Ноябрь 2026 — февраль 2027');
});

test('text helpers', () => {
  assert.equal(H.shortDate('2026-09-30'), '30 сен');
  assert.equal(H.spanText({ start: '2026-10-03', end: '2026-10-10' }), '3 окт — 10 окт 2026');
  assert.equal(H.spanText({ start: '2026-10-03', end: '2026-10-03' }), '3 окт 2026');
  assert.equal(H.spanText({ start: '2026-12-28', end: '2027-01-04' }), '28 дек 2026 — 4 янв 2027');
  assert.equal(H.durationText({ start: '2026-10-03', end: '2026-10-10' }), '8 дней');
  assert.equal(H.durationText({ start: '2026-10-03', end: '2026-10-03' }), '1 день');
  assert.equal(H.durationText({ start: '2026-10-03', end: '2026-10-04' }), '2 дня');
  assert.equal(H.labelFits('Короткое', 120), true);
  assert.equal(H.labelFits('Очень длинное название задачи, которое не влезет', 120), false);
});

test('scrollLeftFor / visibleGrid are inverse around the sticky table', () => {
  const m = { canvasLeft: 460, stickyW: 460, clientW: 1100 };
  const left = H.scrollLeftFor({ ...m, x: 2000, frac: 0.25 });
  const g = H.visibleGrid({ ...m, scrollLeft: left });
  assert.ok(Math.abs(g.x0 + 0.25 * (g.x1 - g.x0) - 2000) <= 1);
  assert.equal(H.scrollLeftFor({ ...m, x: 10, frac: 0.5 }), 0); // never negative
  const noTable = H.visibleGrid({ scrollLeft: 300, canvasLeft: 0, stickyW: 0, clientW: 800 });
  assert.deepEqual(noTable, { x0: 300, x1: 1100 });
});

test('previewSpan / spanGeometry', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-25', scale: 'day', today: TODAY, pxPerDay: 40 });
  const t = T({ start_date: '2026-10-01', end_date: '2026-10-05' });
  assert.deepEqual(H.previewSpan(t, 'move', 2), { start: '2026-10-03', end: '2026-10-07', milestone: false });
  assert.deepEqual(H.previewSpan(t, 'start', 9), { start: '2026-10-05', end: '2026-10-05', milestone: false });
  assert.deepEqual(H.previewSpan(t, 'end', -9), { start: '2026-10-01', end: '2026-10-01', milestone: false });
  assert.deepEqual(H.spanGeometry(tl, { start: '2026-10-01', end: '2026-10-05' }), { x: 120, w: 200, milestone: false });
  const m = T({ deadline: '2026-10-02' });
  assert.deepEqual(H.previewSpan(m, 'move', -1), { start: '2026-10-01', end: '2026-10-01', milestone: true });
  assert.deepEqual(H.spanGeometry(tl, { start: '2026-10-02', end: '2026-10-02', milestone: true }), { x: 180, w: 0, milestone: true });
  assert.equal(H.previewSpan(T({}), 'move', 1), null);
});

test('dragPatch: move / resize / milestones / implicit edges, only changed fields', () => {
  const t = T({ start_date: '2026-10-01', end_date: '2026-10-05', deadline: '2026-10-09' });
  assert.deepEqual(H.dragPatch(t, 'move', 2), { start_date: '2026-10-03', end_date: '2026-10-07' });
  assert.deepEqual(H.dragPatch(t, 'move', 0), {});
  assert.deepEqual(H.dragPatch(t, 'start', -3), { start_date: '2026-09-28' });
  assert.deepEqual(H.dragPatch(t, 'start', 10), { start_date: '2026-10-05' });          // clamped: ≥ 1 day
  assert.deepEqual(H.dragPatch(t, 'end', 3), { end_date: '2026-10-08' });
  assert.deepEqual(H.dragPatch(t, 'end', -10), { end_date: '2026-10-01' });
  // only a start: move shifts it; the end edge creates end_date
  const s = T({ start_date: '2026-10-01' });
  assert.deepEqual(H.dragPatch(s, 'move', 1), { start_date: '2026-10-02' });
  assert.deepEqual(H.dragPatch(s, 'end', 2), { end_date: '2026-10-03' });
  assert.deepEqual(H.dragPatch(s, 'start', -2), { start_date: '2026-09-29', end_date: '2026-10-01' });
  assert.deepEqual(H.dragPatch(s, 'start', 2), {});                                         // clamped to itself
  // only an end
  const e = T({ end_date: '2026-10-05' });
  assert.deepEqual(H.dragPatch(e, 'move', -1), { end_date: '2026-10-04' });
  assert.deepEqual(H.dragPatch(e, 'end', 2), { end_date: '2026-10-07', start_date: '2026-10-05' });
  assert.deepEqual(H.dragPatch(e, 'start', -2), { start_date: '2026-10-03' });
  // milestone: the deadline moves, whatever the mode
  const m = T({ deadline: '2026-10-02' });
  assert.deepEqual(H.dragPatch(m, 'move', 3), { deadline: '2026-10-05' });
  assert.deepEqual(H.dragPatch(m, 'end', -1), { deadline: '2026-10-01' });
  // end < start (soft warning): move keeps both, resizing an edge repairs it
  const bad = T({ start_date: '2026-10-05', end_date: '2026-10-01' });
  assert.deepEqual(H.dragPatch(bad, 'move', 1), { start_date: '2026-10-06', end_date: '2026-10-02' });
  assert.deepEqual(H.dragPatch(bad, 'end', 2), { end_date: '2026-10-07' });
  assert.deepEqual(H.dragPatch(bad, 'start', -1), { start_date: '2026-10-04', end_date: '2026-10-05' });
  assert.deepEqual(H.dragPatch(T({}), 'move', 3), {});
});

test('nudgePatch (keyboard) / scheduleFromDay / changedBase', () => {
  const t = T({ start_date: '2026-10-01', end_date: '2026-10-05' });
  assert.deepEqual(H.nudgePatch(t, 'ArrowRight', false), { start_date: '2026-10-02', end_date: '2026-10-06' });
  assert.deepEqual(H.nudgePatch(t, 'ArrowLeft', true), { end_date: '2026-10-04' });
  assert.deepEqual(H.nudgePatch(T({ deadline: '2026-10-02' }), 'ArrowRight', true), { deadline: '2026-10-03' });
  assert.deepEqual(H.nudgePatch(t, 'ArrowUp', false), {});
  assert.deepEqual(H.scheduleFromDay('2026-10-01', 'day'), { start_date: '2026-10-01', end_date: '2026-10-03' });
  assert.deepEqual(H.scheduleFromDay('2026-10-01', 'week'), { start_date: '2026-10-01', end_date: '2026-10-07' });
  assert.deepEqual(H.scheduleFromDay('2026-10-01', 'month'), { start_date: '2026-10-01', end_date: '2026-10-14' });
  assert.deepEqual(H.scheduleFromDay('bad'), {});
  const base = { start_date: '2026-10-01', end_date: '2026-10-05', deadline: null };
  assert.deepEqual(H.changedBase(base, { ...base, deadline: '2026-10-09' }, { start_date: 'x', end_date: 'y' }), []);
  assert.deepEqual(H.changedBase(base, { ...base, end_date: '2026-10-06' }, { start_date: 'x', end_date: 'y' }), ['end_date']);
  assert.deepEqual(H.changedBase(base, { ...base, end_date: '' }, { end_date: 'y' }), ['end_date']);
});

test('appendUndated / windowRows / firstRowInView / rowOrder', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-25', scale: 'day', today: TODAY, pxPerDay: 40 });
  const tasks = [
    T({ id: 'T-10', start_date: '2026-10-10', end_date: '2026-10-12', rank: 1 }),
    T({ id: 'T-2', start_date: '2026-09-28', end_date: '2026-09-29', rank: 2 }),
    T({ id: 'T-7', deadline: '2026-10-20', rank: 3 }),
  ];
  const rows = layoutBars(tasks, tl, { dicts: DICTS, rowHeight: 40, groupHeight: 40 });
  const all = H.appendUndated(rows, [T({ id: 'T-3' }), T({ id: 'T-4' })], { open: true });
  assert.equal(all.length, 6);
  assert.deepEqual(all.slice(3).map((r) => [r.type, r.key, r.y]), [['group', 'g:' + H.UNDATED, 120], ['task', 'T-3', 160], ['task', 'T-4', 200]]);
  assert.equal(all[3].count, 2);
  assert.equal(all[4].undated, true);
  const closed = H.appendUndated(rows, [T({ id: 'T-3' })], { open: false });
  assert.equal(closed.length, 4);
  assert.equal(closed[3].collapsed, true);
  assert.equal(H.appendUndated(rows, [], {}), rows);

  assert.deepEqual(H.windowRows(all, 50, 130), [1, 4]);
  assert.deepEqual(H.windowRows(all, 0, 1), [0, 1]);
  assert.deepEqual(H.windowRows(all, 1000, 2000), [6, 6]);
  assert.deepEqual(H.windowRows([], 0, 100), [0, 0]);

  assert.equal(H.firstRowInView(all, 300, 500).id, 'T-10');   // T-2 (0..80) is left of the view
  assert.equal(H.firstRowInView(all, 0, 60).id, 'T-2');
  assert.equal(H.firstRowInView(all, 900, 1000).id, 'T-7');   // milestone at 22*40+20
  assert.equal(H.firstRowInView(all, 2000, 3000), null);

  const order = H.rowOrder(all).map((r) => r.key);
  assert.deepEqual(order, ['g:' + H.UNDATED, 'T-2', 'T-3', 'T-4', 'T-7', 'T-10']);
  // stable: a different visual order gives the same DOM order
  assert.deepEqual(H.rowOrder(all.slice().reverse()).map((r) => r.key), order);
});

test('depLinks: forward elbow, backward (conflict) route, milestones, unknown refs', () => {
  const tl = buildTimeline({ from: '2026-09-28', to: '2026-10-25', scale: 'day', today: TODAY, pxPerDay: 40 });
  const tasks = [
    T({ id: 'T-1', start_date: '2026-09-28', end_date: '2026-09-30', rank: 1 }),
    T({ id: 'T-2', start_date: '2026-10-05', end_date: '2026-10-06', depends_on: 'T-1, данные МК', rank: 2 }),
    T({ id: 'T-3', start_date: '2026-09-29', end_date: '2026-10-01', depends_on: 'T-2 и T-99', rank: 3 }),
    T({ id: 'T-4', deadline: '2026-10-12', depends_on: 'T-2', rank: 4 }),
  ];
  const rows = layoutBars(tasks, tl, { dicts: DICTS, order: 'input', rowHeight: 40, groupHeight: 40 });
  const links = H.depLinks(rows);
  const byKey = Object.fromEntries(links.map((l) => [l.key, l]));
  assert.deepEqual(Object.keys(byKey).sort(), ['T-1>T-2', 'T-2>T-3', 'T-2>T-4']);
  const f = byKey['T-1>T-2'];                       // T-1 ends at x=120 (row 0, y 20) → T-2 starts at 280 (row 1, y 60)
  assert.equal(f.d, 'M120 20H130V60H278');
  assert.equal(f.conflict, false);
  assert.equal(f.head, 'M273 56L279 60L273 64Z');
  const b = byKey['T-2>T-3'];                       // T-3 starts (and ends) before T-2 ends → conflict
  assert.equal(b.conflict, true);
  // a short drop from T-2's bottom edge (y 74) at its end (x 360) into T-3's row, a stub pointing back at it —
  // never a line back across the chart (UX review: «unexplained long orange lines»)
  assert.equal(b.d, 'M360 74V100H354');
  assert.equal(b.head, 'M359 96L353 100L359 104Z');
  // the task spans the day its dependency ends: the drop lands on the bar's top edge (arrow down)
  const span = H.depLinks(layoutBars([
    T({ id: 'T-1', start_date: '2026-09-28', end_date: '2026-10-02', rank: 1 }),
    T({ id: 'T-5', start_date: '2026-09-30', end_date: '2026-10-09', depends_on: 'T-1', rank: 2 }),
  ], tl, { dicts: DICTS, order: 'input', rowHeight: 40, groupHeight: 40 }))[0];
  assert.equal(span.conflict, true);
  assert.equal(span.d, 'M200 34V40');               // T-1 bottom (y 34) → T-5 top edge (y 46), tip at 45
  assert.equal(span.head, 'M196 39L200 45L204 39Z');
  for (const l of links) assert.ok(!/H\d+V\d+H/.test(l.conflict ? l.d : ''), 'conflicts never run back horizontally');
  const m = byKey['T-2>T-4'];                       // milestone target: arrow ends 8 px before the diamond
  assert.ok(m.d.endsWith('H' + (14 * 40 + 20 - 8 - 2)), m.d);
  assert.deepEqual(H.depLinks([]), []);
});

test('colorNameFor / barWarnings', () => {
  assert.equal(H.colorNameFor(T({ stream: 'Марафон' }), 'stream', DICTS), 'blue');
  assert.equal(H.colorNameFor(T({ stream: 'КЧ ММ' }), 'stream', DICTS), 'red');
  assert.equal(H.colorNameFor(T({ status: 'Done' }), 'status', DICTS), 'green');
  assert.equal(H.colorNameFor(T({ stream: null }), 'stream', DICTS), 'default');
  assert.deepEqual(H.barWarnings(T({ start_date: '2026-10-05', end_date: '2026-10-01', deadline: '2026-09-30' }), { depWarn: true }, DICTS, TODAY),
    ['Конец раньше начала', 'Дедлайн раньше конца', 'Начинается раньше, чем закончатся задачи из «Зависит от»']);
  assert.deepEqual(H.barWarnings(T({ start_date: '2026-10-01', end_date: '2026-10-05' }), null, DICTS, TODAY), []);
});

test('perf: 300 tasks × 180 days — layout + links + header well under a frame budget', () => {
  const tasks = Array.from({ length: 300 }, (_, i) => {
    const s = new Date(Date.UTC(2026, 6, 1 + (i % 170))).toISOString().slice(0, 10);
    const e = new Date(Date.UTC(2026, 6, 1 + (i % 170) + (i % 9))).toISOString().slice(0, 10);
    return T({ id: 'T-' + (i + 1), rank: i + 1, start_date: s, end_date: e, stream: i % 2 ? 'КЧ ММ' : 'Марафон', depends_on: i % 3 ? 'T-' + Math.max(1, i - 2) : null });
  });
  const tl = buildTimeline({ from: '2026-07-01', to: '2026-12-27', scale: 'day', today: TODAY, pxPerDay: 40 });
  const run = () => {
    const rows = layoutBars(tasks, tl, { dicts: DICTS, rowHeight: 40, groupHeight: 40 });
    H.depLinks(rows);
    H.headerCells(tl); H.headerMonths(tl);
    H.rowOrder(rows.slice(0, 40));
    return rows;
  };
  run(); run();
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) run();
  const ms = (performance.now() - t0) / 10;
  assert.ok(ms < 16, `layout pipeline took ${ms.toFixed(2)} ms`);
});

test('timelineMenu: a locked owner (person page) hides the «Ответственный» grouping', async () => {
  const { timelineMenu } = await import('../../kch_tracker/static/js/views/gantt.js');
  const prefs = H.normalizePrefs({});
  const keys = (items) => items.filter((i) => i.key).map((i) => i.key);
  assert.ok(keys(timelineMenu(prefs)).includes('group:owner'));
  const locked = keys(timelineMenu(prefs, { lock: { owner: 'Аида' } }));
  assert.ok(!locked.includes('group:owner'));
  assert.ok(locked.includes('group:stream') && locked.includes('group:none'));
});
