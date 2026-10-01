// node --test tests/js/ — views/feed-helpers.js (pure helpers of «Лента» and «Настройки»).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FEED_TYPES, eventCategory, eventTaskIds, isRenameCascade, mergeEvents, filterEvents, isUnread, dayKey, dayLabel,
  groupByDay, feedTime, shortDate, changeKind, emojiParts, isBeforeImport,
  SETTINGS_SECTIONS, sectionOf, DICT_TABS, usageCounts, nextColorName, moveValue, optionNameError, dictErrorText,
  importSummaryRows, driftRows, FONT_CHOICES, fontVar,
} from '../../kch_tracker/static/js/views/feed-helpers.js';
import { ApiError } from '../../kch_tracker/static/js/core/api.js';
import { notionColorHex, NOTION_COLOR_NAMES } from '../../kch_tracker/static/js/core/notion.js';

const T = (id, over = {}) => ({ id, title: 'Задача ' + id, owner: null, stream: null, status: null, ...over });
const upd = (seq, id, changes, over = {}) => ({
  seq, ts: '2026-09-30T10:00:00.000Z', actor: 'Андрей', type: 'task.updated', entity_id: id, cmd_id: 'c' + seq,
  payload: { changes, task: T(id, over.task || {}) }, ...over,
});

// ─── Лента ───────────────────────────────────────────────────────────────────

test('eventCategory: created / updated / archived / deleted / dicts / import', () => {
  assert.equal(eventCategory({ type: 'task.created' }), 'created');
  assert.equal(eventCategory(upd(1, 'T-1', { status: ['Backlog', 'Review'] })), 'updated');
  assert.equal(eventCategory(upd(2, 'T-1', { archived: [false, true] })), 'archived');
  assert.equal(eventCategory(upd(3, 'T-1', { archived: [false, true], status: ['A', 'B'] })), 'updated');
  assert.equal(eventCategory({ type: 'task.deleted' }), 'deleted');
  assert.equal(eventCategory({ type: 'dict.renamed' }), 'dicts');
  assert.equal(eventCategory({ type: 'dict.changed' }), 'dicts');
  assert.equal(eventCategory({ type: 'import.done' }), 'import');
  assert.equal(eventCategory({ type: 'weird' }), 'other');
  assert.equal(eventCategory(null), 'other');
  assert.deepEqual(FEED_TYPES.map((t) => t.id), ['all', 'created', 'updated', 'archived', 'deleted', 'dicts', 'import']);
});

test('eventTaskIds and rename cascades', () => {
  assert.deepEqual(eventTaskIds(upd(1, 'T-5', {})), ['T-5']);
  assert.deepEqual(eventTaskIds({ type: 'task.created', payload: { task: T('T-9') } }), ['T-9']);
  const ren = { seq: 10, type: 'dict.renamed', payload: { kind: 'stream', old: 'A', new: 'B', tasks: [T('T-1'), T('T-2')] } };
  assert.deepEqual(eventTaskIds(ren), ['T-1', 'T-2']);
  assert.deepEqual(eventTaskIds({ type: 'import.done', payload: {} }), []);
  const echo = upd(11, 'T-1', { stream: ['A', 'B'] }, { cmd_id: null });
  assert.equal(isRenameCascade(echo), true);
  assert.equal(isRenameCascade(upd(12, 'T-1', { stream: ['A', 'B'] })), false);               // a real edit has a cmd_id
  assert.equal(isRenameCascade(upd(13, 'T-1', { title: ['a', 'b'] }, { cmd_id: null })), false);
});

test('mergeEvents: dedup by seq, newest first', () => {
  const a = [{ seq: 5 }, { seq: 3 }];
  const b = [{ seq: 4 }, { seq: 5, dup: true }, { seq: 1 }, { seq: null }];
  const m = mergeEvents(a, b);
  assert.deepEqual(m.map((e) => e.seq), [5, 4, 3, 1]);
  assert.equal(m[0].dup, undefined);           // the first occurrence wins
  assert.deepEqual(mergeEvents(null, undefined), []);
});

test('filterEvents: person, type, only my tasks (current owner, snapshot fallback, hand-over); cascades dropped', () => {
  const evs = [
    upd(10, 'T-1', { status: ['A', 'B'] }),
    upd(9, 'T-2', { archived: [false, true] }, { actor: 'Юля' }),
    upd(8, 'T-3', { owner: ['Аида', 'Катя'] }, { task: { owner: 'Катя' } }),
    upd(7, 'T-9', { title: ['x', 'y'] }, { task: { owner: 'Аида' } }),       // deleted task: snapshot owner
    upd(6, 'T-1', { stream: ['A', 'B'] }, { cmd_id: null }),               // rename echo
    { seq: 5, type: 'dict.renamed', actor: 'Аида', payload: { kind: 'stream', tasks: [T('T-1')] } },
    { seq: 4, type: 'import.done', actor: 'demo', payload: {} },
  ];
  const owners = { 'T-1': 'Аида', 'T-2': 'Юля', 'T-3': 'Катя' };
  const ctx = { meName: 'Аида', ownerOf: (id) => owners[id] };
  assert.deepEqual(filterEvents(evs, {}, ctx).map((e) => e.seq), [10, 9, 8, 7, 5, 4]);
  assert.deepEqual(filterEvents(evs, { actor: 'Юля' }, ctx).map((e) => e.seq), [9]);
  assert.deepEqual(filterEvents(evs, { type: 'archived' }, ctx).map((e) => e.seq), [9]);
  assert.deepEqual(filterEvents(evs, { type: 'dicts' }, ctx).map((e) => e.seq), [5]);
  assert.deepEqual(filterEvents(evs, { mine: true }, ctx).map((e) => e.seq), [10, 8, 7, 5]);
  assert.deepEqual(filterEvents(evs, { mine: true }, { meName: null }).map((e) => e.seq), []);
});

test('isUnread: teammates after the last visit only', () => {
  assert.equal(isUnread({ seq: 5, actor: 'Андрей' }, 4, 'Аида'), true);
  assert.equal(isUnread({ seq: 5, actor: 'Аида' }, 4, 'Аида'), false);
  assert.equal(isUnread({ seq: 4, actor: 'Андрей' }, 4, 'Аида'), false);
  assert.equal(isUnread({ seq: 5, actor: 'Андрей' }, null, 'Аида'), false);   // never visited: nothing is «new»
});

test('days: keys, labels, grouping', () => {
  const ts = new Date(2026, 8, 30, 14, 2).toISOString();
  assert.equal(dayKey(ts), '2026-09-30');
  assert.equal(dayKey('garbage'), '');
  assert.equal(dayLabel('2026-09-30', '2026-09-30'), 'Сегодня');
  assert.equal(dayLabel('2026-09-29', '2026-09-30'), 'Вчера');
  assert.equal(dayLabel('2026-09-28', '2026-09-30'), '28 сентября');
  assert.equal(dayLabel('2025-12-31', '2026-01-02'), '31 декабря 2025');
  assert.equal(dayLabel('', '2026-01-02'), 'Без даты');
  const evs = [
    { seq: 3, ts: new Date(2026, 8, 30, 10).toISOString() },
    { seq: 2, ts: new Date(2026, 8, 30, 9).toISOString() },
    { seq: 1, ts: new Date(2026, 8, 28, 9).toISOString() },
  ];
  const g = groupByDay(evs, '2026-09-30');
  assert.deepEqual(g.map((x) => [x.label, x.events.map((e) => e.seq)]), [['Сегодня', [3, 2]], ['28 сентября', [1]]]);
});

test('feedTime / shortDate', () => {
  const now = new Date(2026, 8, 30, 15, 0).getTime();
  assert.equal(feedTime(new Date(now - 20 * 1000).toISOString(), now), 'только что');
  assert.equal(feedTime(new Date(now - 5 * 60 * 1000).toISOString(), now), '5 мин назад');
  assert.equal(feedTime(new Date(2026, 8, 30, 12, 2).toISOString(), now), '12:02');
  assert.equal(feedTime(null, now), '');
  assert.equal(shortDate('2026-10-03', '2026-09-30'), '3 окт');
  assert.equal(shortDate('2025-10-03', '2026-09-30'), '3 окт 2025');
  assert.equal(shortDate('x', '2026-09-30'), 'x');
});

test('changeKind by property type', () => {
  assert.equal(changeKind('status'), 'dict');
  assert.equal(changeKind('stream'), 'dict');
  assert.equal(changeKind('owner'), 'person');
  assert.equal(changeKind('deadline'), 'date');
  assert.equal(changeKind('archived'), 'bool');
  assert.equal(changeKind('rank'), 'rank');
  assert.equal(changeKind('comment'), 'longtext');
  assert.equal(changeKind('title'), 'text');
  assert.equal(changeKind('jira'), 'text');
});

test('emojiParts: era emoji (VS16 / ZWJ) become their own parts', () => {
  assert.deepEqual(emojiParts('выбрал(а) эру 🕊️ 1989'), [
    { text: 'выбрал(а) эру ', emoji: false }, { text: '🕊️', emoji: true }, { text: ' 1989', emoji: false }]);
  assert.deepEqual(emojiParts('«⚙ Конфиг»').map((p) => p.emoji), [false, true, false]);
  assert.deepEqual(emojiParts('👩‍💻x'), [{ text: '👩‍💻', emoji: true }, { text: 'x', emoji: false }]);
  assert.deepEqual(emojiParts('просто текст'), [{ text: 'просто текст', emoji: false }]);
  assert.deepEqual(emojiParts(''), []);
  assert.deepEqual(emojiParts(null), []);
});

// ─── Настройки ───────────────────────────────────────────────────────────────

test('sections and dictionary tabs', () => {
  assert.deepEqual(SETTINGS_SECTIONS.map((s) => s.id), ['profile', 'appearance', 'dicts', 'data', 'about']);
  assert.equal(sectionOf('data'), 'data');
  assert.equal(sectionOf(undefined), 'appearance');
  assert.equal(sectionOf('nope'), 'appearance');
  assert.deepEqual(DICT_TABS.map((t) => t.label), ['Статусы', 'Типы', 'Приоритеты', 'Исполнители', 'Стримы']);
});

test('usageCounts counts every task (archived too) per value of the kind', () => {
  const tasks = [T('T-1', { stream: 'A', owner: 'Аида' }), T('T-2', { stream: 'A', archived: true }), T('T-3', { stream: 'B' }), T('T-4')];
  const s = usageCounts(tasks, 'stream');
  assert.equal(s.get('A'), 2);
  assert.equal(s.get('B'), 1);
  assert.equal(s.has(null), false);
  assert.equal(usageCounts(tasks, 'person').get('Аида'), 1);
  assert.equal(usageCounts(tasks, 'bogus').size, 0);
});

test('nextColorName: the least used Notion color, never default', () => {
  assert.equal(nextColorName([]), 'gray');
  const used = NOTION_COLOR_NAMES.filter((c) => c !== 'default' && c !== 'purple').map((c) => ({ color: notionColorHex(c) }));
  assert.equal(nextColorName(used), 'purple');
  assert.equal(nextColorName([{ color: null }, { color: '#DBEDDB' }]), 'gray');
});

test('moveValue', () => {
  assert.deepEqual(moveValue(['a', 'b', 'c', 'd'], 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveValue(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveValue(['a', 'b', 'c'], 1, 9), ['a', 'c', 'b']);
  assert.deepEqual(moveValue(['a', 'b'], 5, 0), ['a', 'b']);
});

test('optionNameError', () => {
  const items = [{ value: 'Backlog' }, { value: 'Done' }];
  assert.equal(optionNameError('  ', items), 'Название не может быть пустым');
  assert.match(optionNameError('Done', items), /уже есть/);
  assert.equal(optionNameError('Done', items, 'Done'), null);
  assert.equal(optionNameError('Review', items), null);
  assert.match(optionNameError('x'.repeat(201), items), /Не длиннее/);
});

test('dictErrorText: 409 dict_in_use / dict_conflict / lockout and others in Russian', () => {
  const inUse = new ApiError({ status: 409, code: 'dict_in_use', message: 'srv', details: { kind: 'type', value: 'Разовая', count: 1 } });
  assert.match(dictErrorText(inUse), /^«Разовая» используется в 1 задаче — удалить нельзя\. Сделайте вариант неактивным/);
  const inUse5 = new ApiError({ status: 409, code: 'dict_in_use', details: { value: 'X', count: 5 } });
  assert.match(dictErrorText(inUse5), /используется в 5 задачах/);
  const conflict = new ApiError({ status: 409, code: 'dict_conflict', details: { kind: 'stream', value: 'КЧ ММ' } });
  assert.equal(dictErrorText(conflict), 'Вариант «КЧ ММ» уже есть в справочнике «Стримы».');
  const lock = new ApiError({ status: 409, code: 'lockout', message: 'Нельзя отключить или удалить самого себя — попросите другого администратора', details: { kind: 'person', value: 'Аида' } });
  assert.equal(dictErrorText(lock), 'Нельзя изменить участника «Аида»: Нельзя отключить или удалить самого себя — попросите другого администратора.');
  assert.match(dictErrorText(new ApiError({ status: 403, code: 'forbidden' })), /только администраторы/);
  assert.match(dictErrorText(new ApiError({ status: 422, code: 'validation', message: 'Проверьте', details: { color: 'Цвет в формате #RRGGBB' } })), /Цвет в формате/);
  assert.equal(dictErrorText(null), '');
  // a plain command error body works too
  assert.match(dictErrorText({ ok: false, error: 'dict_in_use', details: { value: 'A', count: 2 } }), /используется в 2 задачах/);
});

test('importSummaryRows / driftRows', () => {
  const rows = importSummaryRows({
    tasks: 20, active: 17, archived: 3, duplicates_fixed: 1, drift: 16, warnings: 2,
    dicts: { status: 6, type: 8, priority: 3, person: 10, stream: 7 },
    backlog_sheet: 'Бэклог', config_sheet: '⚙ Конфиг', person_sheets: ['Аида', 'Иван'], ignored_sheets: [],
  });
  const by = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  assert.equal(by.tasks, '20');
  assert.equal(by.dicts, 'Статусы: 6 · Типы: 8 · Приоритеты: 3 · Исполнители: 10 · Стримы: 7');
  assert.equal(by.config_sheet, '«⚙ Конфиг»');
  assert.equal(by.person_sheets, 'Аида, Иван');
  assert.equal(by.ignored_sheets, undefined);
  assert.deepEqual(importSummaryRows(null), []);

  const d = driftRows([
    { task_id: 'T-61', person: 'Аида', field: 'status', backlog: 'Blocked', sheet: 'In Progress', row: 4 },
    { task_id: 'T-49', person: 'Аида', field: 'end_date', backlog: '2026-08-29', sheet: '2026-09-07', row: 3 },
    { task_id: 'T-20', person: 'Артем', field: 'task', backlog: 'Сверка', sheet: null, row: null },
    { task_id: 'T-99', person: 'Артем', field: 'task', backlog: null, sheet: 'Лишняя', row: 7 },
    { task_id: 'T-05', person: 'Иван', field: 'owner', backlog: 'Андрей', sheet: 'Иван', row: 5 },
    null,
  ]);
  assert.deepEqual(d.map((r) => [r.person, r.taskId]), [['Аида', 'T-49'], ['Аида', 'T-61'], ['Артем', 'T-20'], ['Артем', 'T-99'], ['Иван', 'T-05']]);
  assert.equal(d[0].fieldLabel, 'Конец');
  assert.equal(d[0].backlog, '29.08.2026');
  assert.equal(d[2].fieldLabel, 'Задача');
  assert.match(d[2].note, /нет на личном листе/);
  assert.match(d[3].note, /нет в «Бэклоге»/);
  assert.match(d[4].note, /другого человека/);
  assert.equal(new Set(d.map((r) => r.key)).size, d.length);
  assert.deepEqual(driftRows(undefined), []);
});

test('default page font choices', () => {
  assert.deepEqual(FONT_CHOICES.map((f) => f.id), ['default', 'serif', 'mono']);
  assert.equal(fontVar('serif'), 'var(--font-serif)');
  assert.equal(fontVar('mono'), 'var(--font-mono)');
  assert.equal(fontVar('default'), null);
  assert.equal(fontVar('weird'), null);
});

test('isBeforeImport: events at or before the latest import name a previous incarnation of the id', () => {
  const e = (seq) => ({ seq, type: 'task.updated', entity_id: 'T-81', payload: {} });
  assert.equal(isBeforeImport(e(5), 10), true);
  assert.equal(isBeforeImport(e(10), 10), true);   // the import.done itself
  assert.equal(isBeforeImport(e(11), 10), false);
  assert.equal(isBeforeImport(e(5), 0), false);    // never imported
  assert.equal(isBeforeImport(e(5), undefined), false);
  assert.equal(isBeforeImport({ seq: 'x' }, 10), false);
  assert.equal(isBeforeImport(null, 10), false);
});
