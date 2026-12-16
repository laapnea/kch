// node --test tests/js/  — components/format.js (pure RU text helpers shared by shell and views).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  plural, pluralize, pendingText, fieldLabel, valueText, describeChange, describeEvent, eventLine,
  errorText, statusText, truncate, EMPTY,
} from '../../kch_tracker/static/js/components/format.js';
import { ApiError } from '../../kch_tracker/static/js/core/api.js';

test('plural / pluralize: Russian forms', () => {
  const f = ['задача', 'задачи', 'задач'];
  const cases = { 0: 'задач', 1: 'задача', 2: 'задачи', 4: 'задачи', 5: 'задач', 11: 'задач', 12: 'задач', 14: 'задач', 21: 'задача', 22: 'задачи', 25: 'задач', 101: 'задача', 111: 'задач' };
  for (const [n, w] of Object.entries(cases)) assert.equal(plural(Number(n), f), w, n);
  assert.equal(pluralize(3, f), '3 задачи');
  assert.equal(plural(-1, f), 'задача');
});

test('pendingText agrees number and verb', () => {
  assert.equal(pendingText(0), '');
  assert.equal(pendingText(1), '1 изменение ждёт отправки');
  assert.equal(pendingText(3), '3 изменения ждут отправки');
  assert.equal(pendingText(5), '5 изменений ждут отправки');
  assert.equal(pendingText(21), '21 изменение ждёт отправки');
});

test('fieldLabel / valueText / truncate', () => {
  assert.equal(fieldLabel('status'), 'Статус');
  assert.equal(fieldLabel('deadline'), 'Дедлайн');
  assert.equal(fieldLabel('closed_at'), 'Закрыта');
  assert.equal(fieldLabel('weird'), 'weird');
  assert.equal(valueText('deadline', '2026-08-03'), '03.08.2026');
  assert.equal(valueText('archived', true), 'да');
  assert.equal(valueText('archived', false), 'нет');
  assert.equal(valueText('status', null), EMPTY);
  assert.equal(valueText('comment', '  a\n\nb  '), 'a b');
  assert.equal(valueText('comment', 'x'.repeat(100), { maxLen: 10 }).length, 10);
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(truncate('abc', 4), 'abc');
});

test('describeChange', () => {
  assert.equal(describeChange('status', 'Backlog', 'In Progress').text, 'Статус: Backlog → In Progress');
  assert.equal(describeChange('archived', false, true).text, 'Перенесена в архив');
  assert.equal(describeChange('archived', true, false).text, 'Возвращена из архива');
  assert.equal(describeChange('rank', 1, 2).text, 'Изменён порядок');
  const d = describeChange('owner', null, 'Аида');
  assert.equal(d.kind, 'person');
  assert.equal(d.fromText, EMPTY);
});

test('describeEvent / eventLine for every event type', () => {
  const t = { id: 'T-12', title: 'Отчёт' };
  const upd = { seq: 5, actor: 'Андрей', type: 'task.updated', entity_id: 'T-12', payload: { changes: { status: ['Backlog', 'Review'] }, task: t } };
  const d = describeEvent(upd);
  assert.equal(d.verb, 'изменил(а) задачу');
  assert.equal(d.taskId, 'T-12');
  assert.equal(d.changes.length, 1);
  assert.equal(eventLine(upd), 'Андрей · T-12 «Отчёт» · Статус: Backlog → Review');
  const arch = describeEvent({ ...upd, payload: { changes: { archived: [false, true] }, task: t } });
  assert.equal(arch.icon, 'archive');
  assert.equal(describeEvent({ type: 'task.created', actor: 'А', entity_id: 'T-1', payload: { task: t } }).verb, 'создал(а) задачу');
  assert.equal(describeEvent({ type: 'task.deleted', actor: 'А', entity_id: 'T-1', payload: { task: t } }).icon, 'delete');
  assert.match(describeEvent({ type: 'dict.renamed', actor: 'А', payload: { kind: 'status', old: 'A', new: 'B', tasks: [t, t] } }).verb, /2 задачи/);
  assert.equal(describeEvent({ type: 'dict.changed', actor: 'Аида', entity_id: 'person:Аида', payload: { kind: 'person', items: [{ value: 'Аида', extra: { era: 'lover' } }] } }).verb, 'выбрал(а) эру 💗 Lover');
  // the same icons / words as the rest of the UI (notion.js ERA_STYLES; review: 📸 / «эру» in the feed)
  assert.equal(describeEvent({ type: 'dict.changed', actor: 'Артем', entity_id: 'person:Артем', payload: { kind: 'person', items: [{ value: 'Артем', extra: { era: '1989' } }] } }).verb, 'выбрал(а) эру 🕊️ 1989');
  assert.equal(describeEvent({ type: 'dict.changed', actor: 'Ю', entity_id: 'person:Ю', payload: { kind: 'person', items: [{ value: 'Ю', extra: { era: 'debut' } }] } }).verb, 'выбрал(а) эру 🤠 Debut');
  assert.match(describeEvent({ type: 'dict.changed', actor: 'А', entity_id: 'status:*', payload: { kind: 'status', items: [] } }).verb, /порядок/);
  assert.match(describeEvent({ type: 'dict.deleted', actor: 'А', payload: { kind: 'stream', value: 'X' } }).verb, /удалил/);
  assert.match(describeEvent({ type: 'import.done', actor: 'А', payload: { summary: { tasks: 5 } } }).verb, /5 задач/);
  assert.equal(describeEvent({ type: 'mystery' }).verb, 'mystery');
  assert.equal(eventLine({ type: 'import.done', payload: {} }).startsWith('Система · '), true);
  // an import by someone who is not a person of the team (CLI / demo seed) is a system event
  const dicts = { person: [{ value: 'Аида' }] };
  const sys = describeEvent({ type: 'import.done', actor: 'demo', payload: { summary: { tasks: 80 } } }, dicts);
  assert.deepEqual([sys.actor, sys.system, sys.verb], [null, true, 'Данные загружены из Excel (80 задач)']);
  // the demo seed is not an Excel file somebody loaded (UX review #13)
  const demo = describeEvent({ type: 'import.done', actor: 'demo', payload: { summary: { source: 'demo', tasks: 80 } } }, dicts);
  assert.deepEqual([demo.actor, demo.system, demo.verb], [null, true, 'Загружены демо-данные (80 задач)']);
  const by = describeEvent({ type: 'import.done', actor: 'Аида', payload: { summary: { tasks: 2 } } }, dicts);
  assert.deepEqual([by.actor, by.verb], ['Аида', 'загрузил(а) данные из Excel (2 задачи)']);
});

test('errorText: ApiError, error bodies, validation details, strings, fallbacks', () => {
  assert.equal(errorText(null), 'Неизвестная ошибка');
  assert.equal(errorText('Своё'), 'Своё');
  assert.equal(errorText(new ApiError({ status: 0, code: 'network' })), 'Нет связи с сервером');
  assert.equal(errorText(new ApiError({ status: 403, code: 'forbidden', message: 'Только админам' })), 'Только админам');
  assert.equal(errorText({ ok: false, error: 'validation', message: 'Проверьте значения полей', details: { status: 'нет такого значения' } }),
    'Проверьте значения полей: Статус — нет такого значения');
  assert.equal(errorText({ status: 503 }), 'Сервер перегружен, попробуйте позже');
  assert.equal(statusText(599), 'Сервер временно недоступен');
  assert.equal(statusText(418), 'Ошибка запроса');
});
