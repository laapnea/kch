// node --test tests/js/ — pure helpers of the table view / people gallery / person page
// (static/js/views/table-helpers.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as TH from '../../kch_tracker/static/js/views/table-helpers.js';
import { FIELDS, NONE, addDays } from '../../kch_tracker/static/js/core/model.js';

const TODAY = '2026-09-30'; // a Wednesday
const DICTS = {
  status: [
    { value: 'Backlog', sort_order: 1, active: true, final: false, color: '#E8EAED' },
    { value: 'In Progress', sort_order: 2, active: true, final: false, color: '#C9DAF8' },
    { value: 'Review', sort_order: 3, active: true, final: false, color: '#FFF2CC' },
    { value: 'Done', sort_order: 4, active: true, final: true, color: '#D9EAD3' },
  ],
  stream: [
    { value: 'КЧ ММ', sort_order: 1, active: true, color: '#F4A9A8' },
    { value: 'Марафон', sort_order: 2, active: true, color: '#A4C2F4' },
  ],
  person: [
    { value: 'Иван', sort_order: 1, active: true, extra: {} },
    { value: 'Аида', sort_order: 2, active: true, extra: {} },
    { value: 'Юля', sort_order: 3, active: true, extra: { era: 'folklore' } },
    { value: 'Старый', sort_order: 4, active: false, extra: {} },
  ],
  type: [], priority: [],
};

let n = 0;
function task(p = {}) {
  n += 1;
  return {
    id: 'T-' + n, num: n, title: 'Задача ' + n, stream: null, jira: null, type: null, status: 'Backlog', owner: null,
    priority: null, start_date: null, end_date: null, deadline: null, depends_on: null, progress: null, comment: null,
    archived: false, rank: n, created_at: '2026-09-01T10:00:00.000Z', closed_at: null, version: 1, ...p,
  };
}

test('columns: sheet order, «Задача» first, ID folded into the title, lock / hidden / compact', () => {
  assert.deepEqual(TH.TABLE_FIELDS, ['title', 'stream', 'jira', 'type', 'status', 'owner', 'priority', 'start_date', 'end_date',
    'deadline', 'when', 'depends_on', 'progress', 'comment', 'archived']);
  const sheet = FIELDS.map((f) => f.key).filter((k) => k !== 'id' && k !== 'title');
  assert.deepEqual(TH.TABLE_FIELDS.slice(1), sheet);
  assert.ok(!TH.TABLE_FIELDS.includes('id'));
  for (const k of TH.TABLE_FIELDS.slice(1)) assert.ok(TH.COLUMN_WIDTHS[k] > 0, k);
  assert.deepEqual(TH.visibleColumns({ hidden: ['jira', 'title'], lock: { owner: 'Аида' } }).slice(0, 5), ['title', 'stream', 'type', 'status', 'priority']);
  assert.deepEqual(TH.visibleColumns({ compact: true }), ['title', 'status', 'deadline', 'when']);
  assert.deepEqual(TH.toggleHidden([], 'jira'), ['jira']);
  assert.deepEqual(TH.toggleHidden(['jira'], 'jira'), []);
  assert.deepEqual(TH.toggleHidden(['jira'], 'title'), ['jira']);
  assert.deepEqual(TH.toggleHidden(['bogus', 'jira'], 'nope'), ['jira']);
});

test('settings are validated (bad localStorage content never breaks the table)', () => {
  assert.deepEqual(TH.normalizeSettings(null), { groupBy: null, hidden: [], collapsed: {}, calcs: {} });
  const s = TH.normalizeSettings({
    groupBy: 'priority', hidden: ['title', 'jira', 'jira', 7, 'x'], collapsed: { status: ['Done', 3], bogus: ['a'] },
    calcs: { status: 'unique', title: 'filled', deadline: 'earliest', jira: 'earliest', archived: 'checked' },
  });
  assert.equal(s.groupBy, null);
  assert.deepEqual(s.hidden, ['jira']);
  assert.deepEqual(s.collapsed, { status: ['Done'] });
  assert.deepEqual(s.calcs, { status: 'unique', deadline: 'earliest', archived: 'checked' });
  assert.equal(TH.normalizeSettings({ groupBy: 'owner' }).groupBy, 'owner');
  assert.deepEqual(TH.toggleCollapsed({}, 'status', 'Done'), { status: ['Done'] });
  assert.deepEqual(TH.toggleCollapsed({ status: ['Done'] }, 'status', 'Done'), { status: [] });
  assert.deepEqual(TH.toggleCollapsed({ a: 1 }, null, 'x'), { a: 1 });
  assert.deepEqual(TH.GROUP_OPTIONS.map((o) => o.label), ['Нет', 'Стрим', 'Ответственный', 'Статус']);
});

test('buildItems: flat rows, Notion groups in dictionary order (NONE last), collapsed groups, «+ Новая» per group', () => {
  const a = task({ status: 'Review' });
  const b = task({ status: null });
  const c = task({ status: 'Backlog' });
  const d = task({ status: 'Review' });
  const flat = TH.buildItems([a, b, c, d], { dicts: DICTS });
  assert.deepEqual(flat.map((i) => i.type), ['task', 'task', 'task', 'task', 'add']);
  assert.deepEqual(flat.filter((i) => i.type === 'task').map((i) => i.index), [0, 1, 2, 3]);
  const g = TH.buildItems([a, b, c, d], { groupBy: 'status', dicts: DICTS });
  assert.deepEqual(g.map((i) => (i.type === 'task' ? i.task.id : i.type + ':' + (i.value || i.group))),
    ['group:Backlog', c.id, 'add:Backlog', 'group:Review', a.id, d.id, 'add:Review', 'group:' + NONE, b.id, 'add:' + NONE]);
  const head = g.find((i) => i.type === 'group' && i.value === 'Review');
  assert.equal(head.count, 2);
  assert.equal(head.color, 'yellow');
  assert.equal(g.find((i) => i.value === NONE).label, 'Без статуса');
  assert.equal(g.find((i) => i.value === NONE).color, null);
  const col = TH.buildItems([a, b, c, d], { groupBy: 'status', dicts: DICTS, collapsed: { status: ['Review'] } });
  const review = col.find((i) => i.value === 'Review');
  assert.equal(review.collapsed, true);
  assert.equal(review.count, 2);
  assert.ok(!col.some((i) => i.type === 'task' && i.task.status === 'Review'));
  assert.ok(!col.some((i) => i.type === 'add' && i.group === 'Review'));
  assert.equal(TH.buildItems([a], { dicts: DICTS, addRows: false }).length, 1);
  assert.deepEqual(TH.buildItems([], { dicts: DICTS }).map((i) => i.type), ['add']);
});

test('windowing: offsets, binary search, a covering slice with hysteresis', () => {
  const items = [{ type: 'group' }, ...Array.from({ length: 1000 }, () => ({ type: 'task' })), { type: 'add' }];
  const off = TH.itemOffsets(items, { rowH: 33, groupH: 44 });
  assert.equal(off.length, items.length + 1);
  assert.equal(off[1], 44);
  assert.equal(off[2], 77);
  assert.equal(off[items.length], 44 + 1000 * 33 + 33);
  assert.equal(TH.findIndex(off, 0), 0);
  assert.equal(TH.findIndex(off, 43.9), 0);
  assert.equal(TH.findIndex(off, 44), 1);
  assert.equal(TH.findIndex(off, -50), 0);
  assert.equal(TH.findIndex(off, 1e9), items.length - 1);
  const r = TH.windowRange(off, 0, 600, { overscan: 10 });
  assert.equal(r.start, 0);
  assert.ok(r.end >= 18 + 10 && r.end < 40, JSON.stringify(r));
  // a small scroll inside the rendered slice keeps the SAME object (no re-render)
  assert.equal(TH.windowRange(off, 33, 633, { overscan: 10, current: r }), r);
  // far away → a new slice around the viewport
  const far = TH.windowRange(off, 20000, 20600, { overscan: 10, current: r });
  assert.notEqual(far, r);
  assert.ok(far.start <= TH.findIndex(off, 20000) && far.end >= TH.findIndex(off, 20600) + 1);
  assert.ok(far.end - far.start < 60);
  // the end of the list is reachable and clamped
  const end = TH.windowRange(off, off[items.length] - 600, off[items.length], { overscan: 10 });
  assert.equal(end.end, items.length);
  assert.deepEqual(TH.windowRange([0], 0, 100), { start: 0, end: 0 });
  assert.ok(TH.WINDOW_MIN >= 100);
});

test('«Когда» cell: sheet colours, done faint, soft warnings (end < start, deadline < end)', () => {
  const over = TH.whenCell(task({ deadline: addDays(TODAY, -2) }), DICTS, TODAY);
  assert.equal(over.text, '2 дн. назад');
  assert.equal(over.cls, 'when--overdue');
  assert.equal(TH.whenCell(task({ deadline: addDays(TODAY, 2) }), DICTS, TODAY).cls, 'when--soon');
  assert.equal(TH.whenCell(task({ deadline: TODAY }), DICTS, TODAY).cls, 'when--today');
  assert.equal(TH.whenCell(task({ deadline: addDays(TODAY, -2), status: 'Done' }), DICTS, TODAY).cls, 'when--done');
  assert.equal(TH.whenCell(task({ deadline: addDays(TODAY, 20) }), DICTS, TODAY).cls, '');
  const w1 = TH.whenCell(task({ start_date: '2026-10-10', end_date: '2026-10-01' }), DICTS, TODAY);
  assert.equal(w1.warn, 'Конец раньше начала');
  assert.equal(w1.text, '');
  const w2 = TH.whenCell(task({ end_date: '2026-10-10', deadline: '2026-10-05' }), DICTS, TODAY);
  assert.equal(w2.warn, 'Дедлайн раньше конца');
  assert.match(w2.title, /^Дедлайн 5 окт 2026 · Дедлайн раньше конца$/);
  assert.deepEqual(TH.whenCell(null, DICTS, TODAY), { text: '', cls: '', warn: null, title: '' });
});

test('cellKey changes exactly when a cell must re-render', () => {
  const t = task({ status: 'Backlog', start_date: '2026-10-01' });
  const k = (x, f) => TH.cellKey(x, f);
  assert.equal(k(t, 'status'), k({ ...t, title: 'другое', version: 9 }, 'status'));  // other fields: same key
  assert.notEqual(k(t, 'status'), k({ ...t, status: 'Review' }, 'status'));
  assert.notEqual(k(t, 'status'), k({ ...t, _optimistic: ['status'] }, 'status'));   // «Сохраняется…»
  assert.equal(k(t, 'status'), k({ ...t, _optimistic: ['title'] }, 'status'));
  assert.notEqual(k(t, 'end_date'), k({ ...t, start_date: '2026-10-05' }, 'end_date'));  // the warning depends on it
  assert.notEqual(k(t, 'when'), k({ ...t, status: 'Done' }, 'when'));                 // done → faint
  assert.notEqual(k(t, 'when'), k({ ...t, archived: true }, 'when'));
  assert.notEqual(k(t, 'title'), k({ ...t, _pending: true }, 'title'));
  assert.notEqual(k(t, 'title'), k({ ...t, id: 'T-999' }, 'title'));                  // temp id → real id
  assert.equal(k(null, 'title'), '');
});

test('footer: archived hidden count; «+ Новая» defaults from single-value filters, lock and group', () => {
  const tasks = [task({ owner: 'Аида' }), task({ owner: 'Аида', archived: true }), task({ owner: 'Иван', archived: true })];
  assert.equal(TH.archivedHiddenCount(tasks, {}, DICTS, TODAY), 2);
  assert.equal(TH.archivedHiddenCount(tasks, { owner: ['Аида'] }, DICTS, TODAY), 1);
  assert.equal(TH.archivedHiddenCount(tasks, { archived: 'show' }, DICTS, TODAY), 0);
  assert.deepEqual(TH.newRowDefaults({ status: ['Review'], stream: ['КЧ ММ', 'Марафон'] }), { status: 'Review' });
  assert.deepEqual(TH.newRowDefaults({ status: [NONE] }), {});
  assert.deepEqual(TH.newRowDefaults({}, { lock: { owner: 'Аида' }, defaults: { priority: '1' } }), { owner: 'Аида', priority: '1' });
  assert.deepEqual(TH.newRowDefaults({ status: ['Review'] }, { groupBy: 'status', group: 'Backlog' }), { status: 'Backlog' });
  // the «Без статуса» group creates WITHOUT a status (explicit null — the server keeps it, no «Backlog» default)
  assert.deepEqual(TH.newRowDefaults({ status: ['Review'] }, { groupBy: 'status', group: NONE }), { status: null });
  assert.deepEqual(TH.newRowDefaults({}, { groupBy: 'stream', group: NONE }), { stream: null });
  assert.deepEqual(TH.newRowDefaults({ archived: 'only' }), { archived: true });
});

test('calculations («Подсчитать»)', () => {
  const tasks = [task({ status: 'Review', deadline: '2026-10-05' }), task({ status: null, deadline: '2026-09-01' }),
    task({ status: 'Review', archived: true }), task({ status: 'Backlog' })];
  assert.deepEqual(TH.calcOptions('title'), []);
  assert.deepEqual(TH.calcOptions('status').map((o) => o.key), ['filled', 'empty', 'percent_filled', 'unique']);
  assert.deepEqual(TH.calcOptions('deadline').map((o) => o.key), ['filled', 'empty', 'percent_filled', 'earliest', 'latest']);
  assert.deepEqual(TH.calcOptions('archived').map((o) => o.label), ['Отмечено', 'Не отмечено']);
  assert.deepEqual(TH.calcValue(tasks, 'status', 'filled', TODAY), { label: 'Заполнено', value: '3' });
  assert.deepEqual(TH.calcValue(tasks, 'status', 'empty', TODAY), { label: 'Пусто', value: '1' });
  assert.deepEqual(TH.calcValue(tasks, 'status', 'unique', TODAY), { label: 'Уникальных', value: '2' });
  assert.deepEqual(TH.calcValue(tasks, 'status', 'percent_filled', TODAY), { label: '% заполнено', value: '75%' });
  assert.deepEqual(TH.calcValue(tasks, 'deadline', 'earliest', TODAY), { label: 'Самая ранняя', value: '1 сен 2026' });
  assert.deepEqual(TH.calcValue(tasks, 'deadline', 'latest', TODAY), { label: 'Самая поздняя', value: '5 окт 2026' });
  assert.deepEqual(TH.calcValue(tasks, 'archived', 'checked', TODAY), { label: 'Отмечено', value: '1' });
  assert.deepEqual(TH.calcValue(tasks, 'when', 'filled', TODAY), { label: 'Заполнено', value: '2' });
  assert.equal(TH.calcValue(tasks, 'status', 'earliest', TODAY), null);
  assert.equal(TH.calcValue(tasks, 'status', null, TODAY), null);
  assert.deepEqual(TH.calcValue([], 'status', 'percent_filled', TODAY), { label: '% заполнено', value: '0%' });
});

test('header sort: choose asc / desc, the same choice again = manual order', () => {
  assert.deepEqual(TH.nextSort(null, 'deadline', 'desc'), { key: 'deadline', dir: 'desc' });
  assert.equal(TH.nextSort({ key: 'deadline', dir: 'desc' }, 'deadline', 'desc'), null);
  assert.deepEqual(TH.nextSort({ key: 'deadline', dir: 'desc' }, 'deadline', 'asc'), { key: 'deadline', dir: 'asc' });
  assert.deepEqual(TH.nextSort({ key: 'status', dir: 'asc' }, 'title', 'asc'), { key: 'title', dir: 'asc' });
  assert.deepEqual(TH.nextSort({ key: 'status', dir: 'asc' }, 'archived', 'asc'), { key: 'status', dir: 'asc' });
  assert.equal(TH.headerSortItems('archived'), false);
  assert.equal(TH.headerSortItems('when'), true);
});

test('person KPIs (stats.js semantics) and the people gallery', () => {
  const mon = '2026-09-28';
  const tasks = [
    task({ owner: 'Аида', status: 'In Progress', deadline: addDays(TODAY, -1) }),       // active, in progress, overdue
    task({ owner: 'Аида', status: 'Backlog', deadline: addDays(TODAY, 3) }),            // active, due ≤ 7
    task({ owner: 'Аида', status: 'Done', closed_at: mon + 'T09:00:00.000Z', deadline: addDays(TODAY, -5) }), // closed this week
    task({ owner: 'Аида', status: 'Done', closed_at: '2026-09-20T09:00:00.000Z' }),   // closed earlier
    task({ owner: 'Аида', status: 'Backlog', archived: true, deadline: addDays(TODAY, -3) }),                  // archived: ignored
    task({ owner: 'Иван', status: 'Review', deadline: addDays(TODAY, 6) }),
    task({ owner: 'Старый', status: 'Backlog' }),
  ];
  const aida = tasks.filter((t) => t.owner === 'Аида');
  assert.deepEqual(TH.personKpis(aida, DICTS, TODAY), { active: 2, inProgress: 1, overdue: 1, dueWeek: 1, closedWeek: 1 });
  assert.deepEqual(TH.personKpis([], DICTS, TODAY), { active: 0, inProgress: 0, overdue: 0, dueWeek: 0, closedWeek: 0 });
  const cards = TH.peopleCards(tasks, DICTS, TODAY, 'Аида', 'midnights');
  assert.deepEqual(cards.map((c) => c.name), ['Аида', 'Иван', 'Юля']);              // me first, active only
  assert.deepEqual(cards[0], { name: 'Аида', era: 'midnights', me: true, active: 2, overdue: 1, week: 1, total: 4 });
  assert.equal(cards[1].era, 'reputation');                                         // default era map
  assert.equal(cards[2].era, 'folklore');                                           // extra.era wins
  assert.deepEqual([cards[1].active, cards[1].week, cards[2].active], [1, 1, 0]);
  assert.deepEqual(TH.peopleCards(tasks, DICTS, TODAY).map((c) => c.name), ['Иван', 'Аида', 'Юля']);
});

test('era line and filter keys', () => {
  assert.equal(TH.eraLine({ id: 'lover', label: 'Lover', name: 'Lover', year: 2019 }, { tagline: 'Пастельные облака' }),
    'Эра: Lover (2019) · Пастельные облака');
  assert.equal(TH.eraLine({ id: 'x', label: 'X', year: null }, null), 'Эра: X');
  assert.equal(TH.eraLine({ id: null }, null), '');
  assert.equal(TH.filtersKey({ status: ['A'] }), TH.filtersKey({ status: ['A'], q: '', archived: 'hide' }));
  assert.notEqual(TH.filtersKey({ status: ['A'] }), TH.filtersKey({ status: ['B'] }));
  assert.notEqual(TH.filtersKey({}), TH.filtersKey({ archived: 'show' }));
});
