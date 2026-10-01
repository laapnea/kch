/**
 * format.js — PURE text helpers shared by the shell and the views (no DOM, no preact;
 * tested by tests/js/shell-format.test.mjs).
 *
 *   import { plural, pluralize, pendingText, fieldLabel, valueText, describeChange,
 *            describeEvent, eventLine, errorText, truncate, EMPTY } from '../components/format.js';
 *
 *   plural(n, ['задача','задачи','задач'])      → 'задачи' (RU plural form for n)
 *   pluralize(n, forms)                           → '3 задачи'
 *   pendingText(n)                                → '' | '1 изменение ждёт отправки' | '3 изменения ждут отправки' | '5 изменений ждут отправки'
 *   pendingSavedText(n)                           → '' | «1 изменение ждёт отправки — оно сохранено на этом устройстве и уйдёт, …»
 *   fieldLabel(field)                             → «Статус», «Дедлайн», … (model.FIELDS labels + closed_at/rank/version…)
 *   valueText(field, value, {maxLen=80})          → display text: dates «03.08.2026», archived «да»/«нет», null → EMPTY ('—'), long text truncated
 *   truncate(text, n)                             → text cut at n chars with «…»
 *   describeChange(field, from, to)               → {field, label, kind, from, to, fromText, toText, text}
 *                                                   text: «Статус: Backlog → In Progress»; archived: «Перенесена в архив» / «Возвращена из архива»
 *   describeEvent(event, dicts?)                  → {seq, type, actor, ts, icon, verb, taskId, taskTitle, changes:[describeChange…], text, system?}
 *                                                   verb: «изменил(а) задачу» / «создал(а) задачу» / «выбрал(а) эру 🕊️ 1989» / … ;
 *                                                   text = verb + change texts (one line). An Excel import by
 *                                                   someone who is not a person of the team (CLI / demo) → system:
 *                                                   actor null, verb «Данные загружены из Excel (80 задач)» (the demo
 *                                                   seed, summary.source 'demo': «Загружены демо-данные (80 задач)»)
 *   eventLine(event, dicts?)                      → «Андрей · T-12 «Название» · Статус: Backlog → In Progress»
 *   errorText(err)                                → RU message for an api.js ApiError / command error body (incl. validation details)
 */
import { FIELD_BY_KEY, DATE_FIELDS, DICT_FIELD, KIND_LABELS, formatDateFull } from '../core/model.js';
import { eraStyle } from '../core/notion.js';

export const EMPTY = '—';

/** Russian plural form: forms = [one, few, many] (1 задача, 2 задачи, 5 задач). */
export function plural(n, forms) {
  const [one, few, many] = forms;
  const a = Math.abs(Math.trunc(Number(n) || 0)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

export function pluralize(n, forms) {
  return `${n} ${plural(n, forms)}`;
}

/** «N изменений ждут отправки» with correct Russian agreement; '' for 0. */
export function pendingText(n) {
  const k = Number(n) || 0;
  if (k <= 0) return '';
  const noun = plural(k, ['изменение', 'изменения', 'изменений']);
  const verb = plural(k, ['ждёт', 'ждут', 'ждут']);
  return `${k} ${noun} ${verb} отправки`;
}

/** «1 изменение ждёт отправки — оно сохранено на этом устройстве и уйдёт, когда связь вернётся.»; '' for 0. */
export function pendingSavedText(n) {
  const k = Number(n) || 0;
  if (k <= 0) return '';
  const one = plural(k, [1, 2, 2]) === 1;
  return `${pendingText(k)} — ${one ? 'оно сохранено' : 'они сохранены'} на этом устройстве и ${one ? 'уйдёт' : 'уйдут'}, когда связь вернётся.`;
}

const EXTRA_LABELS = {
  closed_at: 'Закрыта', created_at: 'Создана', updated_at: 'Изменена', created_by: 'Автор',
  updated_by: 'Изменил(а)', rank: 'Порядок', version: 'Версия', num: 'Номер',
};

export function fieldLabel(field) {
  if (FIELD_BY_KEY[field]) return FIELD_BY_KEY[field].label;
  return EXTRA_LABELS[field] || String(field);
}

export function truncate(text, n = 80) {
  const s = String(text ?? '');
  if (s.length <= n) return s;
  return s.slice(0, Math.max(1, n - 1)).trimEnd() + '…';
}

/** Human display text of a task field value. */
export function valueText(field, value, { maxLen = 80 } = {}) {
  if (field === 'archived') return value ? 'да' : 'нет';
  if (value == null || value === '') return EMPTY;
  if (DATE_FIELDS.includes(field)) return formatDateFull(value) || String(value);
  if (field === 'rank' || field === 'version') return String(value);
  return truncate(String(value).replace(/\s+/g, ' ').trim(), maxLen);
}

/** One field change from an event payload ({field: [from, to]}). */
export function describeChange(field, from, to) {
  const label = fieldLabel(field);
  const kind = DICT_FIELD[field] || null;
  const fromText = valueText(field, from);
  const toText = valueText(field, to);
  let text;
  if (field === 'archived') text = to ? 'Перенесена в архив' : 'Возвращена из архива';
  else if (field === 'rank') text = 'Изменён порядок';
  else text = `${label}: ${fromText} → ${toText}`;
  return { field, label, kind, from: from ?? null, to: to ?? null, fromText, toText, text };
}

function taskLabel(id, title) {
  if (!id) return '';
  return title ? `${id} «${truncate(title, 60)}»` : id;
}

/**
 * Human-readable description of one event (history, activity feed, toasts).
 * Unknown event types degrade to {verb: type}.
 */
export function describeEvent(ev, dicts) {
  const e = ev || {};
  const p = e.payload || {};
  const task = p.task || null;
  const out = {
    seq: e.seq ?? null, type: e.type || '', actor: e.actor || null, ts: e.ts || null,
    icon: 'edit', verb: '', taskId: null, taskTitle: task ? task.title || null : null,
    changes: [], text: '',
  };
  switch (e.type) {
    case 'task.created':
      out.icon = 'add';
      out.verb = 'создал(а) задачу';
      out.taskId = e.entity_id || (task && task.id) || null;
      break;
    case 'task.updated': {
      out.taskId = e.entity_id || (task && task.id) || null;
      const ch = p.changes && typeof p.changes === 'object' ? p.changes : {};
      out.changes = Object.entries(ch).map(([f, v]) => (Array.isArray(v)
        ? describeChange(f, v[0], v[1]) : describeChange(f, undefined, v)));
      const keys = Object.keys(ch);
      if (keys.length === 1 && keys[0] === 'archived') {
        const to = Array.isArray(ch.archived) ? ch.archived[1] : ch.archived;
        out.icon = to ? 'archive' : 'unarchive';
        out.verb = to ? 'перенёс(ла) задачу в архив' : 'вернул(а) задачу из архива';
        out.changes = [];
      } else {
        out.icon = 'edit';
        out.verb = 'изменил(а) задачу';
      }
      break;
    }
    case 'task.deleted':
      out.icon = 'delete';
      out.verb = 'удалил(а) задачу';
      out.taskId = e.entity_id || (task && task.id) || null;
      break;
    case 'dict.changed': {
      const kind = p.kind;
      const items = Array.isArray(p.items) ? p.items : [];
      out.icon = 'settings';
      if (kind === 'person' && items.length === 1 && items[0].value === e.actor && items[0].extra && items[0].extra.era) {
        // the same icons / names as everywhere else in the UI (notion.js ERA_STYLES, «эра»)
        const st = eraStyle(items[0].extra.era);
        out.icon = 'sparkle';
        out.verb = `выбрал(а) эру ${st.name ? `${st.icon} ${st.label || st.name}` : items[0].extra.era}`;
      } else if (String(e.entity_id || '').endsWith(':*')) {
        out.verb = `изменил(а) порядок в справочнике «${KIND_LABELS[kind] || kind}»`;
      } else {
        const names = items.map((it) => `«${it.value}»`).join(', ');
        out.verb = `изменил(а) справочник «${KIND_LABELS[kind] || kind}»${names ? ': ' + names : ''}`;
      }
      break;
    }
    case 'dict.renamed': {
      const n = Array.isArray(p.tasks) ? p.tasks.length : 0;
      out.icon = 'edit';
      out.verb = `переименовал(а) «${p.old}» → «${p.new}» в справочнике «${KIND_LABELS[p.kind] || p.kind}»`
        + (n ? ` (${pluralize(n, ['задача', 'задачи', 'задач'])})` : '');
      break;
    }
    case 'dict.deleted':
      out.icon = 'delete';
      out.verb = `удалил(а) «${p.value}» из справочника «${KIND_LABELS[p.kind] || p.kind}»`;
      break;
    case 'import.done': {
      const s = p.summary || {};
      const n = Number(s.tasks);
      const count = Number.isFinite(n) ? ` (${pluralize(n, ['задача', 'задачи', 'задач'])})` : '';
      out.icon = 'upload';
      const people = dicts && Array.isArray(dicts.person) ? dicts.person.map((x) => x && x.value) : null;
      if (!e.actor || (people && !people.includes(e.actor))) {
        // a system import (CLI / demo seed): no person did it — «Данные загружены из Excel», no avatar;
        // the demo seed (summary.source 'demo') is not somebody's Excel file: «Загружены демо-данные»
        out.actor = null;
        out.system = true;
        out.verb = (s.source === 'demo' ? 'Загружены демо-данные' : 'Данные загружены из Excel') + count;
      } else {
        out.verb = 'загрузил(а) данные из Excel' + count;
      }
      break;
    }
    default:
      out.verb = e.type || 'событие';
  }
  const parts = [out.verb];
  if (out.changes.length) parts.push(out.changes.map((c) => c.text).join('; '));
  out.text = parts.join(': ');
  return out;
}

/** «Андрей · T-12 «Название» · Статус: Backlog → In Progress» (plain text, one line). */
export function eventLine(ev, dicts) {
  const d = describeEvent(ev, dicts);
  const parts = [d.actor || 'Система'];
  if (d.taskId) parts.push(taskLabel(d.taskId, d.taskTitle));
  parts.push(d.changes.length ? d.changes.map((c) => c.text).join('; ') : d.verb);
  return parts.join(' · ');
}

const STATUS_TEXT = {
  0: 'Нет связи с сервером', 400: 'Некорректный запрос', 401: 'Нужно войти', 403: 'Недостаточно прав',
  404: 'Не найдено', 409: 'Конфликт данных', 413: 'Слишком большой запрос', 415: 'Неподдерживаемый формат',
  422: 'Проверьте значения полей', 429: 'Слишком много запросов, попробуйте позже',
  500: 'Внутренняя ошибка сервера', 502: 'Сервер недоступен', 503: 'Сервер перегружен, попробуйте позже',
  504: 'Сервер не ответил вовремя',
};

/** Default RU text for an HTTP status (0 = network). */
export function statusText(status) {
  return STATUS_TEXT[status] || (status >= 500 ? 'Сервер временно недоступен' : 'Ошибка запроса');
}

/**
 * RU message for an error: ApiError ({status, code, message, details}), a command error
 * body ({ok:false, error, message, details}) or anything else. Validation details are appended:
 * «Проверьте значения полей: Статус — нет такого значения».
 */
export function errorText(err) {
  if (!err) return 'Неизвестная ошибка';
  if (typeof err === 'string') return err;
  const msg = err.message || statusText(err.status || 0);
  const details = err.details && typeof err.details === 'object' ? err.details : null;
  if ((err.code === 'validation' || err.error === 'validation') && details) {
    const parts = Object.entries(details)
      .filter(([, v]) => typeof v === 'string')
      .map(([k, v]) => `${fieldLabel(k)} — ${v}`);
    if (parts.length) return `${msg}: ${parts.join('; ')}`;
  }
  return msg;
}
