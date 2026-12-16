// node --test tests/js/ — pure helpers of the Notion board (static/js/views/kanban-helpers.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBoard, dropPatch, reorderPatch, adjacentColumn, latestByUpdated, byRank, cellKey, normalizePrefs,
  priorityLabel, groupLabel, SUBGROUPS, SUB_LABELS, FINAL_LIMIT, PAGE_SIZE,
} from '../../kch_tracker/static/js/views/kanban-helpers.js';
import { NONE } from '../../kch_tracker/static/js/core/model.js';

const STATUSES = [
  ['Backlog', '#E8EAED', false, true], ['In Progress', '#C9DAF8', false, true], ['Blocked', '#F4CCCC', false, true],
  ['Review', '#FFF2CC', false, true], ['Done', '#D9EAD3', true, true], ['Cancelled', '#EFEFEF', true, true],
  ['Old', '#EFEFEF', false, false],
];
const DICTS = {
  status: STATUSES.map(([value, color, final, active], i) => ({ kind: 'status', value, color, final, active, sort_order: i + 1, extra: {} })),
  person: ['Иван', 'Аида', 'Катя'].map((value, i) => ({ kind: 'person', value, sort_order: i + 1, active: true, final: false, extra: {} })),
  stream: ['КЧ ММ', 'Марафон'].map((value, i) => ({ kind: 'stream', value, sort_order: i + 1, active: true, final: false, color: '#F4A9A8', extra: {} })),
  type: [],
  priority: ['1 - Высокий', '2 - Средний'].map((value, i) => ({ kind: 'priority', value, sort_order: i + 1, active: true, final: false, extra: {} })),
};

let n = 0;
function task(p) {
  n += 1;
  return {
    id: p.id || 'T-' + n, num: n, title: 'Задача ' + n, status: 'Backlog', owner: null, stream: null, rank: n,
    archived: false, updated_at: '2026-09-01T10:00:00.000Z', ...p,
  };
}

test('columns: active statuses in dict order (empty too), inactive only when used, «Без статуса» only when non-empty', () => {
  const tasks = [task({ status: 'Review' }), task({ status: 'Backlog' })];
  const b = buildBoard(tasks, DICTS);
  assert.deepEqual(b.columns.map((c) => c.value), ['Backlog', 'In Progress', 'Blocked', 'Review', 'Done', 'Cancelled']);
  assert.equal(b.columns.find((c) => c.value === 'Done').final, true);
  assert.equal(b.columns.find((c) => c.value === 'Review').total, 1);
  assert.equal(b.columns[0].color, '#E8EAED');
  const b2 = buildBoard([...tasks, task({ status: null }), task({ status: 'Old' }), task({ status: 'Нечто' })], DICTS);
  assert.deepEqual(b2.columns.map((c) => c.value), ['Backlog', 'In Progress', 'Blocked', 'Review', 'Done', 'Cancelled', 'Old', 'Нечто', NONE]);
  const none = b2.columns[b2.columns.length - 1];
  assert.equal(none.label, 'Без статуса');
  assert.equal(none.final, false);
  assert.equal(none.total, 1);
});

test('hidden groups and hideEmpty', () => {
  const tasks = [task({ status: 'Review' }), task({ status: 'Backlog' }), task({ status: 'Done' })];
  const b = buildBoard(tasks, DICTS, { hidden: ['Review', 'Nope'], hideEmpty: true });
  assert.deepEqual(b.columns.map((c) => c.value), ['Backlog', 'Done']);
  assert.deepEqual(b.hiddenColumns.map((c) => [c.value, c.total]), [['Review', 1]]);
  // hidden cards are not in the peek order
  assert.equal(b.order.length, 2);
  assert.equal(b.total, 3);
});

test('cards are ordered by rank, then id; the peek order walks columns left → right', () => {
  const a = task({ id: 'T-10', rank: 5, status: 'Review' });
  const c = task({ id: 'T-2', rank: 5, status: 'Review' });
  const d = task({ id: 'T-3', rank: 1, status: 'Review' });
  const e = task({ id: 'T-4', rank: 9, status: 'Backlog' });
  const b = buildBoard([a, c, d, e], DICTS);
  assert.deepEqual(b.lanes[0].cells.Review.tasks.map((t) => t.id), ['T-3', 'T-2', 'T-10']);
  assert.deepEqual(b.order, ['T-4', 'T-3', 'T-2', 'T-10']);
  assert.ok(byRank(c, a) < 0);
});

test('final columns show the latest 30 by updated_at in rank order; «Показать все» expands', () => {
  const done = [];
  for (let i = 0; i < 40; i++) {
    const day = String(1 + (i % 28)).padStart(2, '0');
    done.push(task({ id: 'D-' + i, status: 'Done', rank: 100 - i, updated_at: `2026-0${i < 20 ? 8 : 9}-${day}T10:00:00.000Z` }));
  }
  const b = buildBoard(done, DICTS);
  const cell = b.lanes[0].cells.Done;
  assert.equal(cell.mode, 'final');
  assert.equal(cell.tasks.length, FINAL_LIMIT);
  assert.equal(cell.total, 40);
  assert.equal(cell.more, 10);
  // every shown card is newer than every hidden one
  const shown = new Set(cell.tasks.map((t) => t.id));
  const minShown = Math.min(...cell.tasks.map((t) => Date.parse(t.updated_at)));
  for (const t of done) if (!shown.has(t.id)) assert.ok(Date.parse(t.updated_at) <= minShown);
  // displayed in rank order
  const ranks = cell.tasks.map((t) => t.rank);
  assert.deepEqual(ranks, [...ranks].sort((x, y) => x - y));
  const all = buildBoard(done, DICTS, { expanded: { [cellKey(null, 'Done')]: true } }).lanes[0].cells.Done;
  assert.equal(all.tasks.length, 40);
  assert.equal(all.more, 0);
  assert.equal(latestByUpdated(done.slice(0, 3), 30).length, 3);
});

test('long non-final columns page by PAGE_SIZE and know the first hidden card', () => {
  const many = Array.from({ length: PAGE_SIZE + 7 }, (_, i) => task({ id: 'P-' + i, status: 'Backlog', rank: i }));
  const cell = buildBoard(many, DICTS).lanes[0].cells.Backlog;
  assert.equal(cell.mode, 'page');
  assert.equal(cell.tasks.length, PAGE_SIZE);
  assert.equal(cell.more, 7);
  assert.equal(cell.nextHidden.id, 'P-' + PAGE_SIZE);
  const more = buildBoard(many, DICTS, { expanded: { [cellKey(null, 'Backlog')]: PAGE_SIZE * 2 } }).lanes[0].cells.Backlog;
  assert.equal(more.tasks.length, PAGE_SIZE + 7);
  assert.equal(more.nextHidden, null);
});

test('sub-groups: lanes by owner / stream in dict order, «Без …» last, only non-empty lanes', () => {
  const tasks = [
    task({ owner: 'Катя', status: 'Review' }), task({ owner: 'Иван' }), task({ owner: null, stream: 'Марафон' }),
    task({ owner: 'Иван', status: 'Done', stream: 'КЧ ММ' }),
  ];
  const b = buildBoard(tasks, DICTS, { sub: 'owner' });
  assert.deepEqual(b.lanes.map((l) => l.value), ['Иван', 'Катя', NONE]);
  assert.deepEqual(b.lanes.map((l) => l.label), ['Иван', 'Катя', 'Без исполнителя']);
  assert.equal(b.lanes[0].total, 2);
  assert.equal(b.lanes[0].cells.Backlog.tasks.length, 1);
  assert.equal(b.lanes[0].cells.Done.tasks.length, 1);
  assert.equal(b.lanes[1].cells.Review.tasks.length, 1);
  const s = buildBoard(tasks, DICTS, { sub: 'stream' });
  assert.deepEqual(s.lanes.map((l) => l.label), ['КЧ ММ', 'Марафон', 'Без стрима']);
  // the peek order is lane-major
  assert.equal(b.order.length, 4);
  assert.equal(b.order[0], tasks[1].id);
});

test('dropPatch: status / lane changes, NONE → null, rank only when it does not already fit', () => {
  const t = task({ id: 'T-50', status: 'Backlog', owner: 'Иван', rank: 50 });
  const r1 = task({ id: 'T-51', status: 'Review', rank: 10 });
  const r2 = task({ id: 'T-52', status: 'Review', rank: 20 });
  // between two cards → new rank
  assert.deepEqual(dropPatch(t, { col: 'Review', lane: null, index: 1, list: [r1, r2] }), { status: 'Review', rank: 15 });
  // at the end: 50 already sorts after 20 → rank unchanged
  assert.deepEqual(dropPatch(t, { col: 'Review', lane: null, index: 2, list: [r1, r2] }), { status: 'Review' });
  // at the top → before the first card
  assert.deepEqual(dropPatch(t, { col: 'Review', lane: null, index: 0, list: [r1, r2] }), { status: 'Review', rank: 9 });
  // an empty column keeps the rank
  assert.deepEqual(dropPatch(t, { col: 'Blocked', lane: null, index: 0, list: [] }), { status: 'Blocked' });
  // «Без статуса» → null
  assert.deepEqual(dropPatch(t, { col: NONE, lane: null, index: 0, list: [] }), { status: null });
  // owner lane (sub owner): another lane changes the owner, the none lane clears it
  assert.deepEqual(dropPatch(t, { col: 'Backlog', lane: 'Катя', index: 0, list: [] }, 'owner'), { owner: 'Катя' });
  assert.deepEqual(dropPatch(t, { col: 'Review', lane: NONE, index: 0, list: [] }, 'owner'), { status: 'Review', owner: null });
  // lanes are ignored when there are no sub-groups
  assert.deepEqual(dropPatch(t, { col: 'Backlog', lane: 'Катя', index: 0, list: [] }, 'none'), {});
  // stream lanes
  assert.deepEqual(dropPatch(t, { col: 'Backlog', lane: 'Марафон', index: 0, list: [] }, 'stream'), { stream: 'Марафон' });
  // back into its own slot: nothing to do (the dragged card itself is ignored in the list)
  const b1 = task({ id: 'T-60', status: 'Backlog', rank: 40 });
  const b2 = task({ id: 'T-61', status: 'Backlog', rank: 60 });
  assert.deepEqual(dropPatch(t, { col: 'Backlog', lane: null, index: 1, list: [b1, t, b2] }), {});
  // the first hidden card of a paged cell counts as the next neighbour
  assert.deepEqual(dropPatch(t, { col: 'Review', index: 2, list: [r1, r2], nextHidden: task({ rank: 30 }) }), { status: 'Review', rank: 25 });
  assert.deepEqual(dropPatch(null, { col: 'Review' }), {});
});

test('reorderPatch (Alt+↑/↓) and adjacentColumn (←/→)', () => {
  const a = task({ id: 'T-70', rank: 1 });
  const b = task({ id: 'T-71', rank: 2 });
  const c = task({ id: 'T-72', rank: 3 });
  assert.deepEqual(reorderPatch([a, b, c], 'T-71', -1), { rank: 0 });
  assert.deepEqual(reorderPatch([a, b, c], 'T-71', 1), { rank: 4 });
  assert.deepEqual(reorderPatch([a, b, c], 'T-70', 1), { rank: 2.5 });
  assert.equal(reorderPatch([a, b, c], 'T-70', -1), null);
  assert.equal(reorderPatch([a, b, c], 'T-72', 1), null);
  assert.equal(reorderPatch([a, b, c], 'T-99', 1), null);
  const cols = [{ value: 'Backlog' }, { value: 'Review' }, { value: NONE }];
  assert.equal(adjacentColumn(cols, 'Backlog', 1), 'Review');
  assert.equal(adjacentColumn(cols, 'Review', 1), NONE);
  assert.equal(adjacentColumn(cols, 'Backlog', -1), undefined);
  assert.equal(adjacentColumn(cols, NONE, 1), undefined);
  assert.equal(adjacentColumn(['A', 'B'], 'B', -1), 'A');
  assert.equal(adjacentColumn(cols, 'Nope', 1), undefined);
});

test('prefs normalization, labels', () => {
  assert.deepEqual(normalizePrefs(null), { sub: 'none', hidden: [], hideEmpty: false });
  assert.deepEqual(normalizePrefs({ sub: 'owner', hidden: ['Done', 'Done', '', 3], hideEmpty: true, x: 1 }),
    { sub: 'owner', hidden: ['Done'], hideEmpty: true });
  assert.equal(normalizePrefs({ sub: 'type' }).sub, 'none');
  assert.deepEqual(SUBGROUPS, ['none', 'owner', 'stream']);
  assert.equal(SUB_LABELS.owner, 'Ответственный');
  assert.equal(priorityLabel('1 - Высокий'), 'Высокий');
  assert.equal(priorityLabel('2. Средний'), 'Средний');
  assert.equal(priorityLabel('Срочно'), 'Срочно');
  assert.equal(priorityLabel(null), '');
  assert.equal(groupLabel('owner', NONE), 'Без исполнителя');
  assert.equal(groupLabel('status', 'Review'), 'Review');
  assert.notEqual(cellKey(null, 'A'), cellKey('A', ''));
});

test('2000 tasks: buildBoard stays fast', () => {
  const big = Array.from({ length: 2000 }, (_, i) => task({
    id: 'B-' + i, status: STATUSES[i % 6][0], owner: ['Иван', 'Аида', 'Катя', null][i % 4], rank: i,
    updated_at: `2026-09-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z`,
  }));
  buildBoard(big, DICTS); // warm-up
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) buildBoard(big, DICTS, { sub: 'owner' });
  const ms = (performance.now() - t0) / 5;
  assert.ok(ms < 60, `buildBoard(2000, owner lanes) took ${ms.toFixed(1)} ms`);
  const b = buildBoard(big, DICTS);
  // the DOM stays light: at most PAGE_SIZE per regular column, FINAL_LIMIT per final one
  const shown = b.lanes[0].cells;
  assert.ok(Object.values(shown).every((c) => c.tasks.length <= PAGE_SIZE));
  assert.equal(shown.Done.tasks.length, FINAL_LIMIT);
});
