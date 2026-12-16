/**
 * feed-helpers.js — PURE helpers of the «Лента» (views/feed.js) and «Настройки» (views/settings.js) views.
 * No DOM, no preact; node-tested by tests/js/feed-settings.test.mjs.
 *
 *   import { … } from './feed-helpers.js';
 *
 * ── Лента ──────────────────────────────────────────────────────────────────────────────────────
 *   FEED_TYPES                      [{id, label}] — the «Тип» filter («Все события», «Создание», …)
 *   eventCategory(ev)               → 'created'|'updated'|'archived'|'deleted'|'dicts'|'import'|'other'
 *   eventTaskIds(ev)                → task ids an event touches (task.* entity; dict.renamed cascades)
 *   isBeforeImport(ev, lastImportSeq) → the event is at or before the latest import: its task ids named a
 *                                     PREVIOUS incarnation (an import recreates every task, and a sheet may reuse
 *                                     an id) — the feed shows it with its own snapshot, not linked, not retitled
 *   isRenameCascade(ev)             → a task.updated WITHOUT cmd_id: the per-task echo of a dict.renamed (the feed
 *                                     folds them into the rename item: «Обновлено 4 задачи»)
 *   mergeEvents(a, b)               → one list, deduplicated by seq, newest first
 *   filterEvents(events, {actor, mine, type}, {meName, ownerOf})   (rename cascades are always dropped)
 *                                   actor: a person name or null; mine: only events about tasks whose owner is
 *                                   me (ownerOf(id) → the CURRENT owner, falls back to the event snapshot);
 *                                   type: a FEED_TYPES id ('all' = no filter)
 *   isUnread(ev, sinceSeq, meName)  → a teammate's event after the last visit (ui.lastVisitSeq)
 *   dayKey(ts)                      → local 'YYYY-MM-DD' of a UTC timestamp ('' if invalid)
 *   dayLabel(iso, today)            → «Сегодня» / «Вчера» / «28 сентября» / «28 сентября 2025»
 *   groupByDay(events, today)       → [{key, label, events}] (input order kept: newest first)
 *   feedTime(ts, nowMs)             → «только что» / «5 мин назад» / «14:02» (the day is in the group header)
 *   shortDate(iso, today)           → «3 окт» / «3 окт 2025»
 *   changeKind(field)               → 'dict'|'person'|'date'|'bool'|'rank'|'longtext'|'text'
 *   emojiParts(text)                → [{text, emoji}] — wrap emoji of running text in <span class="emoji">
 *                                     (they need the opaque --text-solid color in dark mode)
 *
 * ── Настройки ──────────────────────────────────────────────────────────────────────────────────
 *   SETTINGS_SECTIONS               [{id, label, icon}] — the mini-nav (ids = #/settings/<id>)
 *   sectionOf(id)                   → a valid section id ('appearance' by default, like Notion's «Settings»)
 *   DICT_TABS                       [{kind, label, icon, hint}] — «Свойства и справочники» tabs
 *   usageCounts(tasks, kind)        → Map value → number of tasks using it (incl. archived, like the server's
 *                                     dict_in_use check)
 *   nextColorName(items)            → the least used Notion color (not 'default') for a new option (Notion
 *                                     gives new options a color; ties → palette order)
 *   moveValue(values, from, to)     → new array with values[from] moved to index `to`
 *   optionNameError(name, items, current?) → RU message | null ('' / too long / duplicate)
 *   dictErrorText(err, ctx)         → RU text for a refused dict command: 409 dict_in_use / dict_conflict / lockout …
 *   importSummaryRows(summary)      → [{key, label, value}] for the dry-run summary table
 *   driftRows(drift)                → [{key, taskId, person, field, fieldLabel, backlog, sheet, note}]
 *                                     (person-sheet ↔ «Бэклог» differences, sorted by person then id)
 *   FONT_CHOICES                    [{id, label, sample}] — «Шрифт страниц по умолчанию»
 *   DEFAULT_FONT_KEY                localStorage key of that choice
 *   fontVar(font)                   → 'var(--font-serif)' | 'var(--font-mono)' | null (default)
 */
import { fieldLabel, truncate, pluralize } from '../components/format.js';
import {
  KIND_FIELD, KIND_LABELS, compareIds, diffDays, toISODate, MONTHS_GEN_RU, MONTHS_SHORT_RU, DATE_FIELDS, FIELD_BY_KEY,
  formatDateFull,
} from '../core/model.js';
import { NOTION_COLOR_NAMES, notionColorName } from '../core/notion.js';

// ─── Лента ───────────────────────────────────────────────────────────────────

export const FEED_TYPES = Object.freeze([
  Object.freeze({ id: 'all', label: 'Все события' }),
  Object.freeze({ id: 'created', label: 'Создание задач' }),
  Object.freeze({ id: 'updated', label: 'Изменения задач' }),
  Object.freeze({ id: 'archived', label: 'Архив' }),
  Object.freeze({ id: 'deleted', label: 'Удаление' }),
  Object.freeze({ id: 'dicts', label: 'Справочники и эры' }),
  Object.freeze({ id: 'import', label: 'Импорт из Excel' }),
]);

function changesOf(ev) {
  const p = (ev && ev.payload) || {};
  return p.changes && typeof p.changes === 'object' ? p.changes : {};
}

export function eventCategory(ev) {
  const type = (ev && ev.type) || '';
  if (type === 'task.created') return 'created';
  if (type === 'task.deleted') return 'deleted';
  if (type === 'task.updated') {
    const keys = Object.keys(changesOf(ev));
    return keys.length === 1 && keys[0] === 'archived' ? 'archived' : 'updated';
  }
  if (type.startsWith('dict.')) return 'dicts';
  if (type === 'import.done') return 'import';
  return 'other';
}

export function eventTaskIds(ev) {
  if (!ev) return [];
  const p = ev.payload || {};
  if (String(ev.type || '').startsWith('task.')) {
    const id = ev.entity_id || (p.task && p.task.id);
    return id ? [id] : [];
  }
  if (ev.type === 'dict.renamed' && Array.isArray(p.tasks)) return p.tasks.map((t) => t && t.id).filter(Boolean);
  return [];
}

export function isBeforeImport(ev, lastImportSeq) {
  if (!ev || ev.seq == null || ev.seq === '') return false;
  const n = Number(ev.seq);
  const cut = Number(lastImportSeq);
  return Number.isFinite(n) && Number.isFinite(cut) && cut > 0 && n <= cut;
}

const DICT_TASK_FIELDS = ['status', 'type', 'priority', 'owner', 'stream'];

export function isRenameCascade(ev) {
  if (!ev || ev.type !== 'task.updated' || ev.cmd_id != null) return false;
  const keys = Object.keys(changesOf(ev));
  return keys.length === 1 && DICT_TASK_FIELDS.includes(keys[0]);
}

function seqOf(ev) {
  const n = Number(ev && ev.seq);
  return Number.isFinite(n) ? n : -Infinity;
}

export function mergeEvents(a, b) {
  const by = new Map();
  for (const ev of [...(a || []), ...(b || [])]) {
    if (!ev || ev.seq == null) continue;
    if (!by.has(ev.seq)) by.set(ev.seq, ev);
  }
  return [...by.values()].sort((x, y) => seqOf(y) - seqOf(x));
}

export function filterEvents(events, { actor = null, mine = false, type = 'all' } = {}, { meName = null, ownerOf = null } = {}) {
  return (events || []).filter((ev) => {
    if (isRenameCascade(ev)) return false;
    if (actor && ev.actor !== actor) return false;
    if (type && type !== 'all' && eventCategory(ev) !== type) return false;
    if (mine) {
      if (!meName) return false;
      const p = ev.payload || {};
      const snaps = ev.type === 'dict.renamed' && Array.isArray(p.tasks) ? p.tasks : (p.task ? [p.task] : []);
      const ids = eventTaskIds(ev);
      if (!ids.length) return false;
      const hit = ids.some((id) => {
        const cur = ownerOf ? ownerOf(id) : undefined;
        if (cur !== undefined) return cur === meName;
        const snap = snaps.find((t) => t && t.id === id);
        return !!(snap && snap.owner === meName);
      });
      // «Только мои задачи»: also the task I just handed over (the event made someone else the owner)
      const ch = changesOf(ev).owner;
      if (!hit && !(Array.isArray(ch) && ch.includes(meName))) return false;
    }
    return true;
  });
}

export function isUnread(ev, sinceSeq, meName) {
  if (sinceSeq == null || !ev) return false;
  return seqOf(ev) > sinceSeq && (!meName || ev.actor !== meName);
}

export function dayKey(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return isNaN(d.getTime()) ? '' : toISODate(d);
}

export function dayLabel(iso, today) {
  if (!iso) return 'Без даты';
  const n = diffDays(iso, today);
  if (n === 0) return 'Сегодня';
  if (n === 1) return 'Вчера';
  const [y, m, d] = iso.split('-').map(Number);
  const base = `${d} ${MONTHS_GEN_RU[m - 1]}`;
  return String(y) === String(today).slice(0, 4) ? base : `${base} ${y}`;
}

export function groupByDay(events, today) {
  const out = [];
  let cur = null;
  for (const ev of events || []) {
    const key = dayKey(ev.ts);
    if (!cur || cur.key !== key) {
      cur = { key, label: dayLabel(key, today), events: [] };
      out.push(cur);
    }
    cur.events.push(ev);
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');

export function feedTime(ts, nowMs = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const sec = Math.round((nowMs - d.getTime()) / 1000);
  if (sec < 60 && sec > -60) return 'только что';
  if (sec > 0 && sec < 3600) return Math.floor(sec / 60) + ' мин назад';
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

export function shortDate(iso, today) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return String(iso || '');
  const base = `${Number(m[3])} ${MONTHS_SHORT_RU[Number(m[2]) - 1]}`;
  return today && String(today).slice(0, 4) === m[1] ? base : `${base} ${m[1]}`;
}

export function changeKind(field) {
  if (field === 'owner') return 'person';
  if (['status', 'type', 'priority', 'stream'].includes(field)) return 'dict';
  if (DATE_FIELDS.includes(field)) return 'date';
  if (field === 'archived') return 'bool';
  if (field === 'rank') return 'rank';
  const f = FIELD_BY_KEY[field];
  if (f && f.type === 'longtext' && field !== 'title') return 'longtext';
  return 'text';
}

// Emoji (incl. ZWJ sequences, VS16 and keycaps) — Extended_Pictographic covers 🕊️ 🐍 💗 🖋️ …
const EMOJI_RE = /(\p{Extended_Pictographic}(?:️|⃣)?(?:‍\p{Extended_Pictographic}(?:️)?)*)/gu;

export function emojiParts(text) {
  const s = String(text ?? '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(EMOJI_RE)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), emoji: false });
    out.push({ text: m[0], emoji: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), emoji: false });
  return out;
}

// ─── Настройки ───────────────────────────────────────────────────────────────

export const SETTINGS_SECTIONS = Object.freeze([
  Object.freeze({ id: 'profile', label: 'Мой профиль', icon: 'user' }),
  Object.freeze({ id: 'appearance', label: 'Оформление', icon: 'sun' }),
  Object.freeze({ id: 'dicts', label: 'Свойства и справочники', icon: 'tag' }),
  Object.freeze({ id: 'data', label: 'Данные', icon: 'download' }),
  Object.freeze({ id: 'about', label: 'О приложении', icon: 'info' }),
]);

export function sectionOf(id) {
  return SETTINGS_SECTIONS.some((s) => s.id === id) ? id : 'appearance';
}

export const DICT_TABS = Object.freeze([
  Object.freeze({ kind: 'status', label: KIND_LABELS.status, icon: 'status', hint: 'Свойство «Статус». Финальные статусы (Done, Cancelled) закрывают задачу: она уходит из активных и из «Когда».' }),
  Object.freeze({ kind: 'type', label: KIND_LABELS.type, icon: 'select', hint: 'Свойство «Тип» задачи.' }),
  Object.freeze({ kind: 'priority', label: KIND_LABELS.priority, icon: 'flag', hint: 'Свойство «Приоритет». Порядок вариантов = порядок сортировки.' }),
  Object.freeze({ kind: 'person', label: KIND_LABELS.person, icon: 'user', hint: 'Свойство «Ответственный». Войти в трекер могут только активные участники; логин — имя в корпоративном SSO.' }),
  Object.freeze({ kind: 'stream', label: KIND_LABELS.stream, icon: 'select', hint: 'Свойство «Стрим» (направление работы).' }),
]);

export function usageCounts(tasks, kind) {
  const field = KIND_FIELD[kind];
  const m = new Map();
  if (!field) return m;
  for (const t of tasks || []) {
    const v = t && t[field];
    if (v == null || v === '') continue;
    m.set(v, (m.get(v) || 0) + 1);
  }
  return m;
}

export function nextColorName(items) {
  const palette = NOTION_COLOR_NAMES.filter((c) => c !== 'default');
  const used = new Map(palette.map((c) => [c, 0]));
  for (const it of items || []) {
    const c = notionColorName(it && it.color);
    if (used.has(c)) used.set(c, used.get(c) + 1);
  }
  let best = palette[0];
  for (const c of palette) if (used.get(c) < used.get(best)) best = c;
  return best;
}

export function moveValue(values, from, to) {
  const arr = [...(values || [])];
  if (from < 0 || from >= arr.length) return arr;
  const t = Math.max(0, Math.min(arr.length - 1, to));
  const [v] = arr.splice(from, 1);
  arr.splice(t, 0, v);
  return arr;
}

export const OPTION_NAME_MAX = 200;

export function optionNameError(name, items, current = null) {
  const v = String(name ?? '').trim();
  if (!v) return 'Название не может быть пустым';
  if (v.length > OPTION_NAME_MAX) return `Не длиннее ${OPTION_NAME_MAX} символов`;
  if (v !== current && (items || []).some((it) => it && it.value === v)) return `Вариант «${v}» уже есть`;
  return null;
}

export function dictErrorText(err, { kind = null, value = null } = {}) {
  if (!err) return '';
  const code = err.code || err.error;
  const d = (err.details && typeof err.details === 'object') ? err.details : {};
  const v = d.value || value;
  if (code === 'dict_in_use') {
    const n = Number(d.count) || 0;
    return `«${v}» используется в ${pluralize(n, ['задаче', 'задачах', 'задачах'])} — удалить нельзя. `
      + 'Сделайте вариант неактивным: он пропадёт из списков выбора, но останется в старых задачах.';
  }
  if (code === 'dict_conflict') return `Вариант «${v}» уже есть в справочнике «${KIND_LABELS[d.kind || kind] || ''}».`;
  if (code === 'lockout') {
    const who = d.kind === 'person' || kind === 'person' ? `участника «${v}»` : `«${v}»`;
    return `Нельзя изменить ${who}: ${String(err.message || '').replace(/\.$/, '')}.`;
  }
  if (code === 'forbidden' || err.status === 403) return 'Изменять справочники могут только администраторы.';
  if (code === 'not_found' || err.status === 404) return `Вариант «${v}» уже удалён — обновите страницу.`;
  if (code === 'validation' && d && typeof d === 'object') {
    const msg = Object.values(d).filter((x) => typeof x === 'string').join('; ');
    if (msg) return `Не сохранено: ${msg}`;
  }
  return err.message || 'Не удалось сохранить изменение';
}

const SUMMARY_LABELS = [
  ['tasks', 'Задач всего'],
  ['active', 'Активных (не в архиве)'],
  ['archived', 'В архиве'],
  ['duplicates_fixed', 'Исправлено повторов ID'],
  ['ids_assigned', 'Строк без ID (ID назначен)'],
  ['skipped_rows', 'Пропущено строк'],
  ['no_created_at', 'Без даты создания'],
  ['drift', 'Расхождений с личными листами'],
  ['warnings', 'Предупреждений'],
];

export function importSummaryRows(summary) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const rows = [];
  for (const [key, label] of SUMMARY_LABELS) {
    if (s[key] == null || s[key] === '') continue;
    rows.push({ key, label, value: String(s[key]) });
  }
  if (s.dicts && typeof s.dicts === 'object') {
    const parts = ['status', 'type', 'priority', 'person', 'stream']
      .filter((k) => s.dicts[k] != null).map((k) => `${KIND_LABELS[k]}: ${s.dicts[k]}`);
    if (parts.length) rows.push({ key: 'dicts', label: 'Справочники', value: parts.join(' · ') });
  }
  if (s.backlog_sheet) rows.push({ key: 'backlog_sheet', label: 'Лист задач', value: `«${s.backlog_sheet}»` });
  if (s.config_sheet) rows.push({ key: 'config_sheet', label: 'Лист справочников', value: `«${s.config_sheet}»` });
  if (Array.isArray(s.person_sheets) && s.person_sheets.length) {
    rows.push({ key: 'person_sheets', label: 'Личные листы', value: s.person_sheets.join(', ') });
  }
  if (Array.isArray(s.ignored_sheets) && s.ignored_sheets.length) {
    rows.push({ key: 'ignored_sheets', label: 'Пропущенные листы (производные)', value: s.ignored_sheets.join(', ') });
  }
  return rows;
}

function driftValue(field, v) {
  if (v == null || v === '') return '';
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (DATE_FIELDS.includes(field) && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) return formatDateFull(v);
  return truncate(String(v).replace(/\s+/g, ' ').trim(), 80);
}

export function driftRows(drift) {
  const rows = (Array.isArray(drift) ? drift : []).filter((d) => d && typeof d === 'object').map((d, i) => {
    const field = d.field || '';
    let note = '';
    if (field === 'task') {
      if (d.backlog == null) note = 'есть на личном листе, но нет в «Бэклоге»';
      else if (d.sheet == null) note = 'есть в «Бэклоге», но нет на личном листе';
    } else if (field === 'owner') note = 'на личном листе другого человека';
    return {
      key: `${d.task_id || ''}:${d.person || ''}:${field}:${i}`,
      taskId: d.task_id || '',
      person: d.person || '',
      field,
      fieldLabel: field === 'task' ? 'Задача' : fieldLabel(field),
      backlog: driftValue(field, d.backlog),
      sheet: driftValue(field, d.sheet),
      note,
    };
  });
  rows.sort((a, b) => a.person.localeCompare(b.person, 'ru') || compareIds(a.taskId, b.taskId) || a.fieldLabel.localeCompare(b.fieldLabel, 'ru'));
  return rows;
}

export const DEFAULT_FONT_KEY = 'kch_default_page_font';

export const FONT_CHOICES = Object.freeze([
  Object.freeze({ id: 'default', label: 'По умолчанию' }),
  Object.freeze({ id: 'serif', label: 'С засечками' }),
  Object.freeze({ id: 'mono', label: 'Моно' }),
]);

export function fontVar(font) {
  if (font === 'serif') return 'var(--font-serif)';
  if (font === 'mono') return 'var(--font-mono)';
  return null;
}
