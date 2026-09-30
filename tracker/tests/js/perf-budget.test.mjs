// node --test tests/js/  — performance budgets for 5000 tasks (synthetic data).
// SPEC target: filters / stats / gantt layout well under 50 ms on a laptop (phones are 3–5× slower).
// Limits below are ~3–4× the measured medians, so they catch regressions (the pre-fix code took
// 40–60 ms for layoutBars/computeStats and 1.6 s for a 1000-event batch) without being flaky.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../kch_tracker/static/js/core/model.js';
import { computeStats } from '../../kch_tracker/static/js/core/stats.js';
import { buildTimeline, layoutBars, autoRange } from '../../kch_tracker/static/js/core/gantt-layout.js';
import { A, initialState, reduce, visibleTasks } from '../../kch_tracker/static/js/core/reducer.js';

const N = 5000;
const TODAY = '2026-09-30';
const STATUSES = ['Backlog', 'In Progress', 'Blocked', 'Review', 'Done', 'Cancelled'];
const DICTS = {
  status: STATUSES.map((v, i) => ({ kind: 'status', value: v, sort_order: i + 1, active: true, final: v === 'Done' || v === 'Cancelled', color: '#C9DAF8' })),
  stream: Array.from({ length: 13 }, (_, i) => ({ kind: 'stream', value: 'Стрим ' + i, sort_order: i, active: true, color: '#F9CFE3' })),
  person: Array.from({ length: 10 }, (_, i) => ({ kind: 'person', value: 'Человек ' + i, sort_order: i, active: true, extra: {} })),
  type: Array.from({ length: 10 }, (_, i) => ({ kind: 'type', value: 'Тип ' + i, sort_order: i, active: true })),
  priority: [{ kind: 'priority', value: '1 - Высокий', sort_order: 1, active: true }],
};
const TASKS = Array.from({ length: N }, (_, i) => {
  const s = M.addDays('2026-01-01', i % 300);
  return {
    id: 'T-' + (i + 1), num: i + 1, title: 'Синтетическая задача ' + i, stream: i % 7 ? 'Стрим ' + (i % 13) : null,
    status: i % 11 ? STATUSES[i % 6] : null, owner: i % 9 ? 'Человек ' + (i % 12) : null, type: 'Тип ' + (i % 10),
    priority: '1 - Высокий', start_date: i % 5 ? s : null, end_date: i % 5 ? M.addDays(s, i % 20) : null,
    deadline: i % 3 ? M.addDays(s, i % 40) : null, depends_on: i % 4 ? 'T-' + ((i % 100) + 1) + ', данные' : null,
    progress: null, comment: 'комментарий ' + i, archived: i % 17 === 0, rank: i + 1,
    created_at: '2026-0' + (1 + (i % 9)) + '-10T10:00:00.000Z',
    closed_at: i % 6 >= 4 ? '2026-09-2' + (i % 9) + 'T10:00:00.000Z' : null, version: 1,
  };
});

function median(fn, runs = 7) {
  fn(); fn(); // warm-up (JIT)
  const t = [];
  for (let i = 0; i < runs; i++) {
    const a = performance.now();
    fn();
    t.push(performance.now() - a);
  }
  t.sort((x, y) => x - y);
  return t[Math.floor(runs / 2)];
}

test('5000 tasks: applyFilters / taskFlags-based filters < 8 ms', () => {
  const ms = median(() => M.applyFilters(TASKS, { quality: 'deadline_before_end', archived: 'show' }, DICTS, TODAY));
  assert.ok(ms < 8, `applyFilters(quality) took ${ms.toFixed(1)} ms`);
  const ms2 = median(() => M.applyFilters(TASKS, { q: 'задача 12', overdue: true, owner: ['Человек 1', '__none__'] }, DICTS, TODAY));
  assert.ok(ms2 < 8, `applyFilters(q+overdue) took ${ms2.toFixed(1)} ms`);
});

test('5000 tasks: computeStats < 35 ms', () => {
  const ms = median(() => computeStats(TASKS, DICTS, TODAY));
  assert.ok(ms < 35, `computeStats took ${ms.toFixed(1)} ms`);
  const ms2 = median(() => computeStats(TASKS, DICTS, TODAY, { includeArchived: true, weeks: 52 }));
  assert.ok(ms2 < 35, `computeStats(includeArchived, 52 weeks) took ${ms2.toFixed(1)} ms`);
});

test('5000 tasks: Gantt layoutBars (day scale, whole year) < 35 ms', () => {
  const tl = buildTimeline({ ...autoRange(TASKS, TODAY), scale: 'day', today: TODAY });
  for (const groupBy of ['none', 'stream', 'owner']) {
    const ms = median(() => layoutBars(TASKS, tl, { dicts: DICTS, groupBy, includeUndated: groupBy === 'stream' }));
    assert.ok(ms < 35, `layoutBars(${groupBy}) took ${ms.toFixed(1)} ms`);
  }
});

test('5000 tasks: a 1000-event TX_BATCH < 100 ms; single TX + visibleTasks < 10 ms', () => {
  const s0 = reduce(initialState(), { type: A.BOOTSTRAP, data: { dicts: DICTS, tasks: TASKS, seq: 1 } });
  visibleTasks(s0);
  let base = 100000;
  const ms = median(() => {
    base += 2000;
    const events = Array.from({ length: 1000 }, (_, i) => ({
      seq: base + i, type: 'task.updated', entity_id: TASKS[i % N].id, version: base + i,
      payload: { changes: { title: ['a', 'b'] }, task: { ...TASKS[i % N], title: 'b' + i, version: base + i } },
    }));
    return reduce(s0, { type: A.TX_BATCH, events });
  }, 5);
  assert.ok(ms < 100, `TX_BATCH(1000) took ${ms.toFixed(1)} ms`);
  let s = s0;
  let seq = 10;
  const ms2 = median(() => {
    seq++;
    s = reduce(s, { type: A.TX, event: { seq, type: 'task.updated', entity_id: 'T-7', version: seq, payload: { task: { ...TASKS[6], title: 'x' + seq, version: seq } } } });
    return visibleTasks(s);
  }, 21);
  assert.ok(ms2 < 10, `TX + visibleTasks took ${ms2.toFixed(2)} ms`);
  assert.equal(visibleTasks(s).find((t) => t.id === 'T-7').title, 'x' + seq);
});
