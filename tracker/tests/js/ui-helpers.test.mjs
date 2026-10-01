// node --test tests/js/ — pure helpers of the Notion shell (static/js/components/ui-helpers.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  taskIcon, fieldIcon, whenClass, jiraLabel, splitDeps, defaultsFromFilters, filterPills, breadcrumbsFor,
  searchTasks, highlightParts, pushRecent, placePopover, lastUpdatedTs, conflictSummary, visibleConflicts, conflictAuthor, presenceTip, timeHM, atText,
  shortTime, relativeUpdated, parseSort, formatSort, mostUsedValue, parseDateInput, monthGrid, viewHref,
  dateInputText, PAGES, DB_VIEWS, FILTER_PROPS,
} from '../../kch_tracker/static/js/components/ui-helpers.js';
import { emptyFilters, NONE } from '../../kch_tracker/static/js/core/model.js';

const DICTS = {
  status: [
    { value: 'Backlog', sort_order: 1, active: true, final: false },
    { value: 'In Progress', sort_order: 2, active: true, final: false },
    { value: 'Done', sort_order: 3, active: true, final: true },
  ],
  type: [], priority: [], person: [], stream: [],
};

test('taskIcon by type, fieldIcon for properties', () => {
  assert.equal(taskIcon({ type: 'BugFix' }), '🐞');
  assert.equal(taskIcon({ type: 'Исследование' }), '🔬');
  assert.equal(taskIcon({ type: 'Change' }), '📄');
  assert.equal(taskIcon(null), '📄');
  assert.equal(fieldIcon('title'), 'title');
  assert.equal(fieldIcon('status'), 'status');
  assert.equal(fieldIcon('owner'), 'user');
  assert.equal(fieldIcon('deadline'), 'calendar');
  assert.equal(fieldIcon('jira'), 'link');
  assert.equal(fieldIcon('archived'), 'checkbox');
  assert.equal(fieldIcon('unknown'), 'text');
});

test('whenClass follows the sheet CF: overdue, today, ≤3 days, done', () => {
  const today = '2026-09-30';
  assert.equal(whenClass({ deadline: '2026-09-29', status: 'Backlog' }, DICTS, today), 'when--overdue');
  assert.equal(whenClass({ deadline: '2026-09-30', status: 'Backlog' }, DICTS, today), 'when--today');
  assert.equal(whenClass({ deadline: '2026-10-02', status: 'Backlog' }, DICTS, today), 'when--soon');
  assert.equal(whenClass({ deadline: '2026-10-10', status: 'Backlog' }, DICTS, today), '');
  assert.equal(whenClass({ deadline: '2026-09-01', status: 'Done' }, DICTS, today), 'when--done');
  assert.equal(whenClass({ deadline: '2026-09-01', status: 'Backlog', archived: true }, DICTS, today), 'when--done');
  assert.equal(whenClass({ deadline: null }, DICTS, today), '');
});

test('jiraLabel and splitDeps', () => {
  assert.equal(jiraLabel('https://jira.example.local/browse/DEMO-101'), 'DEMO-101');
  assert.equal(jiraLabel('https://jira.example.local/browse/uiaaa-812?focus=1'), 'UIAAA-812');
  assert.equal(jiraLabel('https://wiki.local/pages/report/'), 'report');
  assert.equal(jiraLabel('UIAAA-5 в работе'), 'UIAAA-5 в работе');
  assert.equal(jiraLabel(null), '');
  assert.deepEqual(splitDeps('T-10, данные МК'), [{ type: 'task', id: 'T-10' }, { type: 'text', text: ', данные МК' }]);
  assert.deepEqual(splitDeps('после T-3 и T-12'), [
    { type: 'text', text: 'после ' }, { type: 'task', id: 'T-3' }, { type: 'text', text: ' и ' }, { type: 'task', id: 'T-12' }]);
  assert.deepEqual(splitDeps(''), []);
  assert.deepEqual(splitDeps('ничего'), [{ type: 'text', text: 'ничего' }]);
});

test('defaultsFromFilters: single concrete values become defaults; extra wins', () => {
  const f = { ...emptyFilters(), status: ['Review'], owner: ['Аида', 'Юля'], stream: [NONE], archived: 'hide' };
  assert.deepEqual(defaultsFromFilters(f), { status: 'Review' });
  assert.deepEqual(defaultsFromFilters(f, { owner: 'Иван' }), { status: 'Review', owner: 'Иван' });
  assert.deepEqual(defaultsFromFilters({ ...emptyFilters(), archived: 'only' }), { archived: true });
  assert.deepEqual(defaultsFromFilters(null), {});
});

test('filterPills: RU pill texts, locked keys skipped, «Пусто» labels', () => {
  const f = { ...emptyFilters(), status: ['In Progress', 'Review'], owner: ['Аида'], stream: [NONE], archived: 'show', overdue: true, quality: 'no_status' };
  const pills = filterPills(f, { locked: ['owner'] });
  assert.deepEqual(pills.map((p) => [p.key, p.label, p.value]), [
    ['status', 'Статус', 'In Progress, Review'],
    ['stream', 'Стрим', 'Без стрима'],
    ['archived', 'Архив', 'показать'],
    ['overdue', 'Просроченные', ''],
    ['quality', 'Качество', 'Без статуса'],
  ]);
  assert.deepEqual(filterPills(emptyFilters()), []);
  assert.equal(FILTER_PROPS.map((p) => p.key).join(','), 'status,stream,owner,type,priority,archived,overdue,dueWeek,closedWeek,quality');
  assert.deepEqual(filterPills({ ...emptyFilters(), closedWeek: true }).map((p) => [p.key, p.label]), [['closedWeek', 'Закрыто за неделю']]);
  assert.deepEqual(filterPills({ ...emptyFilters(), dueWeek: true }).map((p) => [p.key, p.label]), [['dueWeek', 'Дедлайн ≤ 7 дн.']]);
  const dw = FILTER_PROPS.find((p) => p.key === 'dueWeek');
  assert.equal(dw.type, 'bool');
  assert.equal(dw.toggleLabel, 'Только с дедлайном ≤ 7 дн.');
  assert.equal(FILTER_PROPS.find((p) => p.key === 'overdue').toggleLabel, 'Только просроченные');
});

test('breadcrumbsFor: database views, person pages, settings, full-page tasks', () => {
  const r = (name, extra = {}) => ({ name, params: {}, taskId: null, full: false, ...extra });
  assert.deepEqual(breadcrumbsFor(r('backlog')).map((c) => c.label), ['КЧ Трекер', 'Задачи', 'Таблица']);
  assert.deepEqual(breadcrumbsFor(r('kanban')).map((c) => c.label), ['КЧ Трекер', 'Задачи', 'Доска']);
  const person = breadcrumbsFor(r('person', { params: { name: 'Аида' } }), { eraOf: () => '💗' });
  assert.deepEqual(person.map((c) => [c.label, c.emoji || null, !!c.current]), [['КЧ Трекер', '📋', false], ['Люди', '👥', false], ['Аида', '💗', true]]);
  assert.equal(person[1].href, '#/people');
  assert.deepEqual(breadcrumbsFor(r('stats')).map((c) => c.label), ['КЧ Трекер', 'Статистика']);
  assert.deepEqual(breadcrumbsFor(r('settings'), { sectionLabel: 'Оформление' }).map((c) => c.label), ['КЧ Трекер', 'Настройки', 'Оформление']);
  const full = breadcrumbsFor(r('backlog', { taskId: 'T-12', full: true }), { task: { id: 'T-12' } });
  assert.deepEqual(full.map((c) => c.label), ['КЧ Трекер', 'Задачи', 'T-12']);
  assert.equal(breadcrumbsFor(r('backlog', { taskId: 'tmp-x', full: true }), { task: { id: 'tmp-x' } })[2].label, 'Новая задача');
  assert.equal(PAGES.gantt.title, 'Хронология');
});

test('viewHref keeps only the database filter / sort params', () => {
  assert.equal(viewHref('/kanban', new URLSearchParams('status=Review&task=T-1&full=1&sort=-deadline')), '#/kanban?status=Review&sort=-deadline');
  assert.equal(viewHref('/gantt', ''), '#/gantt');
  assert.equal(viewHref('/backlog', 'owner=%D0%90%D0%B8%D0%B4%D0%B0&q=x&archived=show'), '#/backlog?owner=%D0%90%D0%B8%D0%B4%D0%B0&q=x&archived=show');
  assert.deepEqual(DB_VIEWS.map((v) => [v.id, v.path]), [['table', '/backlog'], ['board', '/kanban'], ['timeline', '/gantt']]);
});

test('searchTasks ranks id > title prefix > title word > other fields; archived last; ё ≡ е', () => {
  const tasks = [
    { id: 'T-1', title: 'Отчёт по выгрузке', updated_at: '2026-09-01T00:00:00.000Z' },
    { id: 'T-2', title: 'Выгрузка лидеров', updated_at: '2026-09-02T00:00:00.000Z' },
    { id: 'T-3', title: 'Анализ', comment: 'нужна выгрузка', updated_at: '2026-09-03T00:00:00.000Z' },
    { id: 'T-12', title: 'Выгрузка старая', archived: true, updated_at: '2026-09-04T00:00:00.000Z' },
    { id: 'T-21', title: 'Прочее', updated_at: '2026-09-05T00:00:00.000Z' },
  ];
  assert.deepEqual(searchTasks(tasks, 'выгруз').map((t) => t.id), ['T-2', 'T-12', 'T-1', 'T-3']);
  assert.deepEqual(searchTasks(tasks, 't-1').map((t) => t.id)[0], 'T-1');
  assert.deepEqual(searchTasks(tasks, '12').map((t) => t.id)[0], 'T-12');
  assert.deepEqual(searchTasks(tasks, 'отчет').map((t) => t.id), ['T-1']);
  assert.deepEqual(searchTasks(tasks, 'выгрузка лидеров').map((t) => t.id), ['T-2']);
  assert.deepEqual(searchTasks(tasks, '   '), []);
  assert.equal(searchTasks(tasks, 'а', { limit: 2 }).length, 2);
});

test('highlightParts marks every query word, case- and ё-insensitive', () => {
  assert.deepEqual(highlightParts('Выгрузка отчёта', 'выгруз отчет'), [
    { text: 'Выгруз', mark: true }, { text: 'ка ', mark: false }, { text: 'отчёт', mark: true }, { text: 'а', mark: false }]);
  assert.deepEqual(highlightParts('abc', ''), [{ text: 'abc', mark: false }]);
  assert.deepEqual(highlightParts('', 'x'), [{ text: '', mark: false }]);
});

test('pushRecent: MRU with dedup and a cap', () => {
  let l = [];
  l = pushRecent(l, { kind: 'task', key: 'T-1' });
  l = pushRecent(l, { kind: 'page', key: '/stats' });
  l = pushRecent(l, { kind: 'task', key: 'T-1' });
  assert.deepEqual(l.map((x) => x.key), ['T-1', '/stats']);
  for (let i = 0; i < 20; i++) l = pushRecent(l, { kind: 'task', key: 'T-' + (i + 10) }, 5);
  assert.equal(l.length, 5);
  assert.equal(l[0].key, 'T-29');
  assert.deepEqual(pushRecent(['x'], null, 3), ['x']);
});

test('placePopover: below the anchor, flips up, clamps into the viewport, end alignment, over', () => {
  const vp = { width: 1000, height: 800 };
  const a = { left: 100, top: 100, width: 80, height: 30 };
  assert.deepEqual(placePopover(a, { width: 200, height: 100 }, vp), { left: 100, top: 134, placement: 'bottom-start', maxHeight: 658 });
  const low = { left: 100, top: 700, width: 80, height: 30 };
  const up = placePopover(low, { width: 200, height: 300 }, vp);
  assert.equal(up.placement, 'top-start');
  assert.equal(up.top, 700 - 4 - 300);
  const right = { left: 950, top: 100, width: 40, height: 30 };
  assert.equal(placePopover(right, { width: 200, height: 100 }, vp).left, 1000 - 8 - 200);
  assert.equal(placePopover(right, { width: 200, height: 100 }, vp, { placement: 'bottom-end' }).left, 990 - 200);
  const over = placePopover(a, { width: 300, height: 120 }, vp, { placement: 'over' });
  assert.deepEqual([over.left, over.top], [100, 100]);
  // a cell near the bottom: the editor moves up to fit instead of shrinking to the room below the cell
  const overLow = placePopover(low, { width: 300, height: 360 }, vp, { placement: 'over' });
  assert.deepEqual([overLow.top, overLow.maxHeight], [800 - 8 - 360, 800 - 16]);
  const huge = placePopover(a, { width: 2000, height: 100 }, vp);
  assert.equal(huge.left, 8);
  const side = placePopover(right, { width: 200, height: 100 }, vp, { placement: 'right-start' });
  assert.equal(side.placement, 'left-start');
});

test('time helpers: timeHM, shortTime, relativeUpdated (local time, injectable now)', () => {
  const now = new Date(2026, 8, 30, 15, 0, 0).getTime();
  const at = (d, h, m) => new Date(2026, 8, d, h, m, 0).toISOString();
  assert.equal(timeHM(at(30, 14, 2)), '14:02');
  assert.equal(shortTime(at(30, 14, 2), now), '14:02');
  assert.equal(shortTime(at(29, 9, 5), now), 'вчера');
  assert.equal(shortTime(at(27, 9, 5), now), '27 сен');
  assert.equal(shortTime(new Date(2025, 6, 27, 10, 0).toISOString(), now), '27 июл 2025');
  assert.equal(relativeUpdated(new Date(now - 20000).toISOString(), now), 'только что');
  assert.equal(relativeUpdated(new Date(now - 5 * 60000).toISOString(), now), '5 мин назад');
  assert.equal(relativeUpdated(at(30, 9, 5), now), 'сегодня в 09:05');
  assert.equal(relativeUpdated(at(29, 9, 5), now), 'вчера в 09:05');
  assert.equal(relativeUpdated(at(25, 9, 5), now), '25 сен');
  assert.equal(relativeUpdated(null, now), '');
  assert.equal(timeHM('garbage'), '');
});

test('presenceTip and conflictSummary (RU copy of the ConflictDialog)', () => {
  assert.equal(presenceTip(['Андрей']), 'Андрей сейчас здесь');
  assert.equal(presenceTip(['Андрей', 'Юля']), 'Андрей, Юля сейчас здесь');
  assert.equal(presenceTip(['А', 'Б', 'В', 'Г', 'Д']), 'А, Б, В и ещё 2 сейчас здесь');
  assert.equal(presenceTip([]), '');
  const at = new Date(2026, 8, 30, 12, 3).toISOString();
  const now = new Date(2026, 8, 30, 18, 0).getTime();
  const one = conflictSummary({ taskId: 'T-12', conflicts: [{ field: 'status', yours: 'Review', theirs: 'In Progress', by: 'Андрей', at }] },
    (f) => ({ status: 'Статус' }[f] || f), null, now);
  assert.equal(one.title, 'Задачу T-12 уже изменили');
  assert.equal(one.text, 'Пока вы редактировали, поле «Статус» уже изменили. Последним задачу менял(а) Андрей, сегодня в 12:03.');
  const two = conflictSummary({ taskId: 'T-12', conflicts: [
    { field: 'status', yours: 'Review', theirs: 'In Progress', by: 'Андрей', at },
    { field: 'deadline', yours: '2026-10-03', theirs: null, by: 'Андрей', at }] }, (f) => f, null, now);
  assert.equal(two.text, 'Пока вы редактировали, эти поля уже изменили. Последним задачу менял(а) Андрей, сегодня в 12:03.');
  assert.ok(!/сохранены/.test(two.text), 'never claims that other edits were saved');
  const empty = conflictSummary({ taskId: 'T-1', conflicts: [{ field: 'owner', yours: null, theirs: 'Юля' }] });
  assert.equal(empty.text, 'Пока вы редактировали, поле «owner» уже изменили.');
  // an old change is shown with its date, never as a bare «12:03» that reads as today (review finding)
  const old = conflictSummary({ taskId: 'T-9', conflicts: [{ field: 'progress', yours: 'a', theirs: null, by: 'Юля', at: new Date(2026, 7, 11, 17, 25).toISOString() }] },
    () => 'Прогресс', null, now);
  assert.equal(old.text, 'Пока вы редактировали, поле «Прогресс» уже изменили. Последним задачу менял(а) Юля, 11 авг в 17:25.');
  assert.equal(atText(new Date(2026, 8, 29, 9, 5).toISOString(), now), 'вчера в 09:05');
});

test('conflictSummary: per-field authors (field_by / field_at) and the «Порядок» row of a board drag', () => {
  const now = new Date(2026, 8, 30, 18, 0).getTime();
  const at = new Date(2026, 8, 30, 12, 3).toISOString();
  const lbl = (f) => ({ status: 'Статус', deadline: 'Дедлайн', rank: 'Порядок' }[f] || f);
  // the task's last editor (by) is Юля, but the status itself was set by Андрей → the exact author wins
  const one = conflictSummary({ taskId: 'T-12', conflicts: [
    { field: 'status', yours: 'Review', theirs: 'In Progress', by: 'Юля', at, field_by: 'Андрей', field_at: at }] }, lbl, null, now);
  assert.equal(one.text, 'Пока вы редактировали, поле «Статус» изменил(а) Андрей, сегодня в 12:03.');
  assert.equal(one.by, 'Андрей');
  assert.deepEqual(one.rows.map((r) => [r.c.field, r.by, r.at, r.exact]), [['status', 'Андрей', 'сегодня в 12:03', true]]);
  // several fields, one author → «эти поля изменил(а) …» with the latest time
  const later = new Date(2026, 8, 30, 12, 40).toISOString();
  const same = conflictSummary({ taskId: 'T-12', conflicts: [
    { field: 'status', yours: 'Review', theirs: 'Blocked', field_by: 'Андрей', field_at: at },
    { field: 'deadline', yours: null, theirs: '2026-10-03', field_by: 'Андрей', field_at: later }] }, lbl, null, now);
  assert.equal(same.text, 'Пока вы редактировали, эти поля изменил(а) Андрей, сегодня в 12:40.');
  // several authors → each field names its own
  const yesterday = new Date(2026, 8, 29, 9, 5).toISOString();
  const many = conflictSummary({ taskId: 'T-12', conflicts: [
    { field: 'status', yours: 'Review', theirs: 'Blocked', by: 'Юля', at: yesterday, field_by: 'Андрей', field_at: at },
    { field: 'deadline', yours: null, theirs: '2026-10-03', by: 'Юля', at: yesterday, field_by: 'Юля', field_at: yesterday }] }, lbl, null, now);
  assert.equal(many.text, 'Пока вы редактировали, эти поля уже изменили: «Статус» — Андрей, сегодня в 12:03; «Дедлайн» — Юля, вчера в 09:05.');
  assert.equal(many.by, 'Андрей, Юля');
  // a field author the server could not name (import / creation without an actor) → the old, careful wording
  const unknown = conflictSummary({ taskId: 'T-3', conflicts: [
    { field: 'status', yours: 'Review', theirs: 'Blocked', by: 'Юля', at, field_by: null, field_at: at }] }, lbl, null, now);
  assert.equal(unknown.text, 'Пока вы редактировали, поле «Статус» уже изменили. Последним задачу менял(а) Юля, сегодня в 12:03.');
  // a drag conflicts on status AND rank: the rank row is hidden, the sentence talks about «Статус» only
  const drag = conflictSummary({ taskId: 'T-7', conflicts: [
    { field: 'status', yours: 'Blocked', theirs: 'Review', field_by: 'Аида', field_at: at },
    { field: 'rank', yours: 3.5, theirs: 7, field_by: 'Юля', field_at: yesterday }] }, lbl, null, now);
  assert.deepEqual(drag.rows.map((r) => r.c.field), ['status']);
  assert.equal(drag.text, 'Пока вы редактировали, поле «Статус» изменил(а) Аида, сегодня в 12:03.');
  // … but a rank-only conflict is still shown
  const onlyRank = conflictSummary({ taskId: 'T-7', conflicts: [{ field: 'rank', yours: 3.5, theirs: 7, by: 'Юля', at }] }, lbl, null, now);
  assert.deepEqual(onlyRank.rows.map((r) => r.c.field), ['rank']);
  assert.equal(onlyRank.text, 'Пока вы редактировали, поле «Порядок» уже изменили. Последним задачу менял(а) Юля, сегодня в 12:03.');
  assert.deepEqual(visibleConflicts([{ field: 'rank' }, { field: 'owner' }]).map((c) => c.field), ['owner']);
  assert.deepEqual(visibleConflicts(null), []);
  assert.deepEqual(conflictAuthor({ by: 'Юля', at }), { by: 'Юля', at, exact: false });
  assert.equal(atText(new Date(2025, 0, 2, 9, 5).toISOString(), now), '2 янв 2025 в 09:05');
  assert.equal(atText(null), '');
});

test('sort param, most used value, dates for the date editor', () => {
  assert.deepEqual(parseSort('-deadline'), { key: 'deadline', dir: 'desc' });
  assert.deepEqual(parseSort('status'), { key: 'status', dir: 'asc' });
  assert.equal(parseSort('drop table'), null);
  assert.deepEqual(parseSort('-closed_at'), { key: 'closed_at', dir: 'desc' }); // «Закрыто за неделю»
  assert.deepEqual(parseSort('-updated_at'), { key: 'updated_at', dir: 'desc' });
  assert.equal(parseSort('closed_by'), null);
  assert.equal(parseSort(null), null);
  assert.equal(formatSort({ key: 'deadline', dir: 'desc' }), '-deadline');
  assert.equal(formatSort({ key: 'rank', dir: 'asc' }), null);
  assert.equal(formatSort(null), null);
  const tasks = [{ stream: 'А', owner: 'x' }, { stream: 'Б', owner: 'x' }, { stream: 'Б', owner: 'x' }, { stream: 'В', owner: 'y' }, { stream: 'В', owner: 'y' }, { stream: 'В', owner: 'y' }];
  assert.equal(mostUsedValue(tasks, 'stream', (t) => t.owner === 'x'), 'Б');
  assert.equal(mostUsedValue(tasks, 'stream'), 'В');
  assert.equal(mostUsedValue([], 'stream'), null);
  const today = '2026-09-30';
  assert.equal(parseDateInput('29.09.2026', today), '2026-09-29');
  assert.equal(parseDateInput('2026-12-15', today), '2026-12-15');
  assert.equal(parseDateInput('1.10', today), '2026-10-01');
  assert.equal(parseDateInput('5/1/27', today), '2027-01-05');
  assert.equal(parseDateInput('завтра', today), '2026-10-01');
  assert.equal(parseDateInput('Вчера', today), '2026-09-29');
  assert.equal(parseDateInput('31.02.2026', today), null);
  assert.equal(parseDateInput('', today), null);
  assert.equal(parseDateInput('потом', today), null);
  assert.equal(dateInputText('2026-09-29'), '29.09.2026');
  assert.equal(dateInputText(null), '');
});

test('monthGrid: 6 weeks, Monday first, marks other-month days', () => {
  const g = monthGrid('2026-09-15');
  assert.equal(g.length, 42);
  assert.equal(g[0].iso, '2026-08-31');                    // Monday before 1 Sep 2026 (Tuesday)
  assert.equal(g[1].iso, '2026-09-01');
  assert.equal(g[0].other, true);
  assert.equal(g[1].other, false);
  assert.equal(g.filter((d) => !d.other).length, 30);
  assert.equal(g[41].iso, '2026-10-11');
  assert.equal(monthGrid('2026-06-01')[0].iso, '2026-06-01'); // month starting on a Monday
});

test('lastUpdatedTs picks the newest updated_at (optionally filtered)', () => {
  const tasks = [
    { owner: 'a', updated_at: '2026-09-01T10:00:00.000Z' },
    { owner: 'b', updated_at: '2026-09-03T10:00:00.000Z' },
    { owner: 'a', updated_at: '2026-09-02T10:00:00.000Z' },
  ];
  assert.equal(lastUpdatedTs(tasks), '2026-09-03T10:00:00.000Z');
  assert.equal(lastUpdatedTs(tasks, (t) => t.owner === 'a'), '2026-09-02T10:00:00.000Z');
  assert.equal(lastUpdatedTs([]), null);
});
