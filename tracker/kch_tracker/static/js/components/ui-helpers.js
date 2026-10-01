/**
 * ui-helpers.js — PURE helpers of the Notion-style shell (no DOM, no preact; node-tested by
 * tests/js/ui-helpers.test.mjs). Components import these; views may too.
 *
 *   import { taskIcon, fieldIcon, whenClass, jiraLabel, splitDeps, defaultsFromFilters, filterPills,
 *            breadcrumbsFor, searchTasks, highlightParts, pushRecent, placePopover, lastUpdatedTs,
 *            conflictSummary, visibleConflicts, conflictAuthor, presenceTip, timeHM, parseSort, formatSort,
 *            mostUsedValue, parseDateInput, monthGrid, viewHref, PAGES, DB_VIEWS, FILTER_PROPS } from '../components/ui-helpers.js';
 *
 *   taskIcon(task)                 → '📄' | '🐞' (BugFix) | '🔬' (Исследование) — page icon of a task
 *   fieldIcon(field)               → ui-icons name of a property (Notion property-type icons)
 *   whenClass(task, dicts, today)  → '' | 'when--overdue' | 'when--today' | 'when--soon' | 'when--done'
 *   jiraLabel(text)                → 'DEMO-101' for a Jira URL, else the text
 *   splitDeps(text)                → [{type:'task', id:'T-10'} | {type:'text', text}] («Зависит от» with task links)
 *   defaultsFromFilters(filters, extra?) → {field: value} for a new task (single-value list filters)
 *   filterPills(filters, {locked, dicts}) → [{key, label, value, active}] pills for the FilterPills row
 *   breadcrumbsFor(route, {task, dicts, meName, eraOf}) → [{label, icon, href, current}]
 *   searchTasks(tasks, q, {limit}) → ranked tasks for Quick Find (id / title / comment / progress …)
 *   highlightParts(text, q)        → [{text, mark}] (every query word highlighted, ё ≡ е, case-insensitive)
 *   pushRecent(list, item, max)    → new MRU list of {kind, key, …} (dedup by kind+key)
 *   placePopover(anchorRect, size, viewport, {placement, offset, margin}) → {left, top, placement, maxHeight}
 *   lastUpdatedTs(tasks, pred?)    → the latest updated_at (ISO) or null
 *   conflictSummary(entry, labelOf) → {title, text, by, at, rows} — RU copy for the ConflictDialog (per-field
 *     authors field_by/field_at when the server sends them; «Порядок» hidden next to a real field)
 *   visibleConflicts(list), conflictAuthor(c) → {by, at, exact}
 *   atText(ts)                     → «сегодня в 14:02» / «вчера в 14:02» / «11 авг в 17:25» (sentences)
 *   presenceTip(names)             → «Андрей, Юля сейчас здесь»
 *   timeHM(ts)                     → '14:02' (local)
 *   parseSort('-deadline') → {key:'deadline', dir:'desc'} | null ; formatSort({key, dir}) → '-deadline'
 *   mostUsedValue(tasks, field, pred?) → the most frequent non-empty value (ties: first seen)
 *   parseDateInput(text, today)    → 'YYYY-MM-DD' | null   (29.09.2026, 29.09, 2026-09-29, 29/9/26)
 *   monthGrid(iso)                 → 42 × {iso, day, other} (Monday first) for the date editor
 *   viewHref(path, query)          → '#/kanban?status=…' keeping only the database filter keys
 *   PAGES, DB_VIEWS, FILTER_PROPS  — static descriptors of pages / database views / filterable properties
 */
import {
  FIELD_BY_KEY, NONE, QUALITY_LABELS, isISODate, todayISO, diffDays, taskFlags, formatDateFull, addDays,
  noneLabel, weekdayIndex, taskNum,
} from '../core/model.js';

// ─── static descriptors ──────────────────────────────────────────────────────

/** Pages of the workspace (route name → title / emoji / ui icon). */
export const PAGES = Object.freeze({
  tasks: { title: 'Задачи', emoji: '✅', href: '#/backlog' },
  backlog: { title: 'Таблица', icon: 'table', parent: 'tasks', href: '#/backlog' },
  kanban: { title: 'Доска', icon: 'board', parent: 'tasks', href: '#/kanban' },
  gantt: { title: 'Хронология', icon: 'timeline', parent: 'tasks', href: '#/gantt' },
  stats: { title: 'Статистика', emoji: '📊', href: '#/stats' },
  people: { title: 'Люди', emoji: '👥', href: '#/people' },
  feed: { title: 'Лента', emoji: '🕘', icon: 'inbox', href: '#/feed' },
  settings: { title: 'Настройки', emoji: '⚙️', icon: 'settings', href: '#/settings' },
});

/** The three views of the «Задачи» database (view tabs). */
export const DB_VIEWS = Object.freeze([
  Object.freeze({ id: 'table', label: 'Таблица', icon: 'table', route: 'backlog', path: '/backlog' }),
  Object.freeze({ id: 'board', label: 'Доска', icon: 'board', route: 'kanban', path: '/kanban' }),
  Object.freeze({ id: 'timeline', label: 'Хронология', icon: 'timeline', route: 'gantt', path: '/gantt' }),
]);

/** Filterable properties (FilterMenu order). kind = dict kind for option lists. */
export const FILTER_PROPS = Object.freeze([
  Object.freeze({ key: 'status', label: 'Статус', kind: 'status', icon: 'status', type: 'list' }),
  Object.freeze({ key: 'stream', label: 'Стрим', kind: 'stream', icon: 'select', type: 'list' }),
  Object.freeze({ key: 'owner', label: 'Ответственный', kind: 'person', icon: 'user', type: 'list' }),
  Object.freeze({ key: 'type', label: 'Тип', kind: 'type', icon: 'select', type: 'list' }),
  Object.freeze({ key: 'priority', label: 'Приоритет', kind: 'priority', icon: 'flag', type: 'list' }),
  Object.freeze({ key: 'archived', label: 'Архив', icon: 'archive', type: 'archived' }),
  Object.freeze({ key: 'overdue', label: 'Просроченные', icon: 'clock', type: 'bool', toggleLabel: 'Только просроченные' }),
  Object.freeze({ key: 'dueWeek', label: 'Дедлайн ≤ 7 дн.', icon: 'calendar', type: 'bool', toggleLabel: 'Только с дедлайном ≤ 7 дн.' }),
  Object.freeze({ key: 'closedWeek', label: 'Закрыто за неделю', icon: 'check', type: 'bool', toggleLabel: 'Только закрытые с понедельника' }),
  Object.freeze({ key: 'quality', label: 'Качество данных', icon: 'warning', type: 'quality' }),
]);

export const ARCHIVED_LABELS = Object.freeze({ hide: 'скрыть', show: 'показать', only: 'только архив' });

const LIST_KEYS = ['stream', 'owner', 'status', 'type', 'priority'];
const DB_FILTER_KEYS = ['stream', 'owner', 'status', 'type', 'priority', 'q', 'archived', 'overdue', 'dueWeek', 'closedWeek', 'quality', 'sort'];

// ─── tasks ───────────────────────────────────────────────────────────────────

const TYPE_ICONS = { BugFix: '🐞', 'Исследование': '🔬' };

export function taskIcon(task) {
  const t = task && task.type;
  return (t && TYPE_ICONS[t]) || '📄';
}

const FIELD_ICONS = {
  id: 'hash', num: 'hash', title: 'title', stream: 'select', jira: 'link', type: 'select', status: 'status',
  owner: 'user', priority: 'flag', start_date: 'calendar', end_date: 'calendar', deadline: 'calendar',
  when: 'clock', depends_on: 'link', progress: 'text', comment: 'text', archived: 'checkbox',
  created_at: 'clock', updated_at: 'clock', closed_at: 'clock', created_by: 'user', updated_by: 'user',
};

export function fieldIcon(field) {
  return FIELD_ICONS[field] || 'text';
}

/** «Когда» color class (sheet CF semantics: overdue red, ≤3 days orange, done faint). */
export function whenClass(task, dicts, today) {
  if (!task || !task.deadline) return '';
  const fl = taskFlags(task, dicts, today);
  if (fl.final || fl.archived) return 'when--done';
  if (fl.overdue) return 'when--overdue';
  const d = diffDays(today || todayISO(), task.deadline);
  if (d === 0) return 'when--today';
  if (fl.dueSoon) return 'when--soon';
  return '';
}

/** Short label for a Jira value: the issue key of a URL (…/browse/DEMO-101 → DEMO-101). */
export function jiraLabel(text) {
  if (!text) return '';
  const s = String(text).trim();
  const m = /^https?:\/\/[^\s]+$/i.test(s) ? /([A-Z][A-Z0-9_]+-\d+)(?:[/?#].*)?$/i.exec(s) : null;
  if (m) return m[1].toUpperCase();
  if (/^https?:\/\//i.test(s)) {
    const tail = s.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop();
    return tail || s;
  }
  return s;
}

/** «T-10, данные МК» → [{type:'task', id:'T-10'}, {type:'text', text:', данные МК'}]. */
export function splitDeps(text) {
  if (text == null || text === '') return [];
  const s = String(text);
  const out = [];
  let last = 0;
  for (const m of s.matchAll(/\bT-\d+\b/g)) {
    if (m.index > last) out.push({ type: 'text', text: s.slice(last, m.index) });
    out.push({ type: 'task', id: m[0] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ type: 'text', text: s.slice(last) });
  return out;
}

/**
 * Field defaults for a task created from a filtered view: every list filter with exactly one
 * concrete value (not «Пусто») becomes that field's value; `extra` wins (e.g. {owner: 'Аида'}).
 */
export function defaultsFromFilters(filters, extra = {}) {
  const f = filters || {};
  const out = {};
  for (const k of LIST_KEYS) {
    const v = Array.isArray(f[k]) ? f[k] : [];
    if (v.length === 1 && v[0] !== NONE && v[0] !== '') out[k] = v[0];
  }
  if (f.archived === 'only') out.archived = true;
  for (const [k, v] of Object.entries(extra || {})) if (v !== undefined) out[k] = v;
  return out;
}

/** Display text of a list filter value («Пусто» → «Без статуса»). */
function listValueText(key, v) {
  return v === NONE ? noneLabel(key) : String(v);
}

/**
 * Pills for the active filters (NOTION.md §3): «Статус: In Progress, Review», «Архив: показать»,
 * «Просроченные», «Качество: Без статуса». Locked keys (e.g. owner on a person page) are skipped.
 * The search text is shown in the search box, not as a pill.
 */
export function filterPills(filters, { locked = [] } = {}) {
  const f = filters || {};
  const pills = [];
  for (const p of FILTER_PROPS) {
    if (locked.includes(p.key)) continue;
    if (p.type === 'list') {
      const vals = Array.isArray(f[p.key]) ? f[p.key] : [];
      if (vals.length) pills.push({ key: p.key, label: p.label, value: vals.map((v) => listValueText(p.key, v)).join(', ') });
    } else if (p.type === 'archived') {
      if (f.archived && f.archived !== 'hide') pills.push({ key: 'archived', label: 'Архив', value: ARCHIVED_LABELS[f.archived] || f.archived });
    } else if (p.type === 'bool') {
      if (f[p.key]) pills.push({ key: p.key, label: p.label, value: '' });
    } else if (p.type === 'quality') {
      if (f.quality) pills.push({ key: 'quality', label: 'Качество', value: QUALITY_LABELS[f.quality] || f.quality });
    }
  }
  return pills;
}

// ─── navigation ──────────────────────────────────────────────────────────────

/**
 * Breadcrumbs of the topbar: КЧ Трекер / ✅ Задачи / Таблица, … / 👥 Люди / 💗 Аида,
 * a full-page task: КЧ Трекер / ✅ Задачи / T-12. eraOf(name) → emoji of a person page.
 */
export function breadcrumbsFor(route, { task = null, eraOf = null, sectionLabel = null } = {}) {
  const root = { label: 'КЧ Трекер', emoji: '📋', href: '#/backlog' };
  const out = [root];
  const r = route || { name: 'backlog', params: {} };
  const tasksCrumb = { label: PAGES.tasks.title, emoji: PAGES.tasks.emoji, href: '#/backlog' };
  if (r.taskId && r.full) {
    out.push(tasksCrumb);
    out.push({ label: task ? (task.id && !String(task.id).startsWith('tmp-') ? task.id : 'Новая задача') : r.taskId, current: true });
    return out;
  }
  switch (r.name) {
    case 'backlog': case 'kanban': case 'gantt':
      out.push(tasksCrumb);
      out.push({ label: PAGES[r.name].title, href: PAGES[r.name].href, current: true });
      break;
    case 'person': {
      const name = (r.params && r.params.name) || '';
      out.push({ label: PAGES.people.title, emoji: PAGES.people.emoji, href: PAGES.people.href });
      out.push({ label: name, emoji: eraOf ? eraOf(name) : null, current: true });
      break;
    }
    case 'settings':
      out.push({ label: PAGES.settings.title, emoji: PAGES.settings.emoji, href: PAGES.settings.href, current: !sectionLabel });
      if (sectionLabel) out.push({ label: sectionLabel, current: true });
      break;
    default: {
      const p = PAGES[r.name] || PAGES.tasks;
      out.push({ label: p.title, emoji: p.emoji, href: p.href, current: true });
    }
  }
  return out;
}

/** Tab link of a database view keeping the filter/sort params of the current query. */
export function viewHref(path, query) {
  const q = new URLSearchParams(query instanceof URLSearchParams ? query : (query || ''));
  const keep = new URLSearchParams();
  for (const k of DB_FILTER_KEYS) {
    const v = q.get(k);
    if (v != null && v !== '') keep.set(k, v);
  }
  const s = keep.toString();
  return '#' + path + (s ? '?' + s : '');
}

// ─── search ──────────────────────────────────────────────────────────────────

function fold(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/ё/g, 'е');
}

/**
 * A task id typed any way: «T-12», «t12», «12», «Т-12» / «т12» (Cyrillic Т looks the same), «е-12» (the T key on a
 * Russian layout) → 12; anything else → null. Numbers compare as numbers: «T-5» ≡ an imported «T-05».
 */
export function idQueryNumber(word) {
  const m = /^(?:[tт]-?|е-)?0*(\d{1,9})$/.exec(fold(word).trim());
  return m ? parseInt(m[1], 10) : null;
}

function wordStart(text, w) {
  return new RegExp('(^|[^a-zа-я0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(text);
}

/**
 * Quick Find ranking. Every query word must occur in id/title/comment/progress/depends_on/jira/owner/stream/status
 * (an id word: the task number, see idQueryNumber). Score: exact id > id prefix > owner (the word starts their
 * name) > title prefix > title word > title contains > other fields; ties by non-archived first, then newest
 * update. («иван» ranks Иван's tasks above «обслуж-иван-ия»; the person page itself is QuickFind's first section.)
 */
export function searchTasks(tasks, q, { limit = 20 } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const first = words[0];
  const ids = words.map(idQueryNumber);
  const scored = [];
  for (const t of tasks || []) {
    if (!t) continue;
    const id = fold(t.id);
    const num = taskNum(t.id);
    const digits = Number.isFinite(num) ? String(num) : '';
    const title = fold(t.title);
    const owner = fold(t.owner);
    const hay = [id, title, fold(t.comment), fold(t.progress), fold(t.depends_on), fold(t.jira), owner, fold(t.stream), fold(t.status)].join('\n');
    if (!words.every((w, i) => hay.includes(w) || (ids[i] != null && digits.startsWith(String(ids[i]))))) continue;
    let score = 0;
    const n = ids[0];
    if (n != null && num === n) score = 100;
    else if (n != null && digits.startsWith(String(n))) score = 80;
    else if (id.startsWith(first)) score = 70;
    else if (owner && wordStart(owner, first)) score = 65;
    else if (title.startsWith(first)) score = 60;
    else if (wordStart(title, first)) score = 50;
    else if (words.every((w) => title.includes(w))) score = 40;
    else score = 10;
    if (t.archived) score -= 5;
    scored.push({ t, score, ts: String(t.updated_at || '') });
  }
  scored.sort((a, b) => b.score - a.score || (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return scored.slice(0, limit).map((x) => x.t);
}

/** Does the query start a word of this person's name («иван» → «Иван», «петр» → «Анна Петрова»)? */
export function personMatch(name, q) {
  const w = fold(q).trim();
  return !!w && wordStart(fold(name), w);
}

/** Split text into highlighted / plain parts for every query word (ё ≡ е, case-insensitive). */
export function highlightParts(text, q) {
  const s = String(text == null ? '' : text);
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!s || !words.length) return [{ text: s, mark: false }];
  const f = fold(s);
  const marks = new Array(s.length).fill(false);
  for (const w of words) {
    let i = f.indexOf(w);
    while (i >= 0) {
      for (let k = i; k < i + w.length && k < s.length; k++) marks[k] = true;
      i = f.indexOf(w, i + Math.max(1, w.length));
    }
  }
  const out = [];
  let cur = '', curMark = marks[0];
  for (let i = 0; i < s.length; i++) {
    if (marks[i] !== curMark) { if (cur) out.push({ text: cur, mark: curMark }); cur = ''; curMark = marks[i]; }
    cur += s[i];
  }
  if (cur) out.push({ text: cur, mark: curMark });
  return out;
}

/** MRU list: the item moves to the front; dedup by kind + key; at most `max` entries. */
export function pushRecent(list, item, max = 8) {
  if (!item || !item.kind || item.key == null) return Array.isArray(list) ? list.slice(0, max) : [];
  const rest = (Array.isArray(list) ? list : []).filter((x) => x && !(x.kind === item.kind && x.key === item.key));
  return [item, ...rest].slice(0, max);
}

// ─── geometry ────────────────────────────────────────────────────────────────

/**
 * Position a floating box next to an anchor rect inside the viewport (all numbers in px).
 * placement: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start' | 'left-start' |
 * 'over' (covers the anchor's top-left corner — inline text editors).
 * Flips to the opposite side when it does not fit, then clamps into [margin, viewport − margin].
 * maxHeight = the room available on the chosen side (callers may cap the box with it).
 */
export function placePopover(anchor, size, viewport, { placement = 'bottom-start', offset = 4, margin = 8 } = {}) {
  const a = { left: anchor.left, top: anchor.top, right: anchor.right ?? anchor.left + (anchor.width || 0), bottom: anchor.bottom ?? anchor.top + (anchor.height || 0) };
  const w = Math.max(0, size.width || 0), h = Math.max(0, size.height || 0);
  const vw = viewport.width, vh = viewport.height;
  let [side, align] = String(placement).split('-');
  align = align || 'start';
  let left, top;
  if (side === 'over') {
    // covers the anchor (inline text editors over a cell)
    left = a.left;
    top = a.top;
  } else if (side === 'bottom' || side === 'top') {
    const below = vh - a.bottom - offset - margin;
    const above = a.top - offset - margin;
    if (side === 'bottom' && h > below && above > below) side = 'top';
    else if (side === 'top' && h > above && below > above) side = 'bottom';
    top = side === 'bottom' ? a.bottom + offset : a.top - offset - h;
    left = align === 'end' ? a.right - w : a.left;
  } else {
    const right = vw - a.right - offset - margin;
    const leftRoom = a.left - offset - margin;
    if (side === 'right' && w > right && leftRoom > right) side = 'left';
    else if (side === 'left' && w > leftRoom && right > leftRoom) side = 'right';
    left = side === 'right' ? a.right + offset : a.left - offset - w;
    top = align === 'end' ? a.bottom - h : a.top;
  }
  // 'over' may move UP to fit (a property editor of a cell near the bottom of the window), so it may
  // use the whole viewport height instead of shrinking to the room below the cell
  const maxHeight = side === 'bottom' ? vh - (a.bottom + offset) - margin
    : side === 'top' ? a.top - offset - margin : vh - 2 * margin;
  left = Math.min(Math.max(margin, left), Math.max(margin, vw - margin - w));
  top = Math.min(Math.max(margin, top), Math.max(margin, vh - margin - h));
  return { left: Math.round(left), top: Math.round(top), placement: side + '-' + align, maxHeight: Math.max(120, Math.floor(maxHeight)) };
}

// ─── misc text ───────────────────────────────────────────────────────────────

/** Latest updated_at among tasks (optionally filtered). */
export function lastUpdatedTs(tasks, pred = null) {
  let best = null;
  for (const t of tasks || []) {
    if (!t || !t.updated_at || (pred && !pred(t))) continue;
    if (best === null || t.updated_at > best) best = t.updated_at;
  }
  return best;
}

/**
 * Compact time for history rows (local): today → «14:02», yesterday → «вчера», this year → «27 июл»,
 * older → «27 июл 2025». `nowMs` injectable for tests.
 */
export function shortTime(ts, nowMs = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const now = new Date(nowMs);
  const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const dd = diffDays(iso(d), iso(now));
  if (dd === 0) return timeHM(ts);
  if (dd === 1) return 'вчера';
  const months = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const base = `${d.getDate()} ${months[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

/**
 * «Обновлено …» text (Notion «Edited …»): «только что», «5 мин назад», «сегодня в 14:05», «вчера в 14:05»,
 * «25 сен», «25 сен 2025».
 */
export function relativeUpdated(ts, nowMs = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const sec = Math.round((nowMs - d.getTime()) / 1000);
  if (sec < 60) return 'только что';
  if (sec < 3600) return Math.floor(sec / 60) + ' мин назад';
  const s = shortTime(ts, nowMs);
  if (/^\d\d:\d\d$/.test(s)) return 'сегодня в ' + s;
  if (s === 'вчера') return 'вчера в ' + timeHM(ts);
  return s;
}

export function timeHM(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/** «Андрей сейчас здесь» / «Андрей, Юля сейчас здесь» / «Андрей, Юля и ещё 3 сейчас здесь». */
export function presenceTip(names, { suffix = 'сейчас здесь', max = 3 } = {}) {
  const n = (names || []).filter(Boolean);
  if (!n.length) return '';
  const shown = n.slice(0, max).join(', ');
  const more = n.length > max ? ` и ещё ${n.length - max}` : '';
  return `${shown}${more} ${suffix}`;
}

/**
 * When something happened, for a sentence: «сегодня в 14:02», «вчера в 14:02», «11 авг в 17:25»,
 * «11 авг 2025 в 17:25» (local time; '' for nothing). An old change never reads as «today».
 */
export function atText(ts, nowMs = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const s = shortTime(ts, nowMs);
  const hm = timeHM(ts);
  if (/^\d\d:\d\d$/.test(s)) return 'сегодня в ' + hm;
  if (s === 'вчера') return 'вчера в ' + hm;
  return `${s} в ${hm}`;
}

/**
 * The conflict rows worth showing: «Порядок» (rank — the position a board drag also sends) only when no real
 * property conflicts too; a status/owner conflict of a drag is what the person has to decide.
 */
export function visibleConflicts(list) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  const real = arr.filter((c) => c.field !== 'rank');
  return real.length ? real : arr;
}

/**
 * Who set the CURRENT value of a conflicting field: the server's per-field author (conflicts[].field_by /
 * field_at, api processor) → {by, at, exact:true}; older servers / client-side checks only know the task's
 * last editor (by / at) → {by, at, exact:false}.
 */
export function conflictAuthor(c) {
  if (c && c.field_by) return { by: c.field_by, at: c.field_at || null, exact: true };
  return { by: (c && c.by) || null, at: (c && c.at) || null, exact: false };
}

/**
 * RU copy for a conflict entry (ConflictDialog). The dialog's table shows the values; the text explains.
 * With per-field authors (field_by / field_at):
 *   one field:  «Пока вы редактировали, поле «Статус» изменил(а) Андрей, сегодня в 12:03.»
 *   one author: «Пока вы редактировали, эти поля изменил(а) Андрей, сегодня в 12:03.»
 *   several:    «Пока вы редактировали, эти поля уже изменили: «Статус» — Андрей, сегодня в 12:03; «Дедлайн» — Юля, вчера в 09:05.»
 * Without them (by / at = the task's LAST editor), the text never claims that this person changed this very field:
 *   «Пока вы редактировали, поле «Статус» уже изменили. Последним задачу менял(а) Андрей, сегодня в 12:03.»
 * The «Порядок» (rank) row is left out when a real field conflicts too (visibleConflicts).
 * labelOf(field) → «Статус». Returns {title, text, by, at, rows:[{c, by, at, exact}]} (at = display text).
 */
export function conflictSummary(entry, labelOf = (f) => f, valueOf = null, nowMs = Date.now()) { // eslint-disable-line no-unused-vars
  const list = visibleConflicts(entry && entry.conflicts);
  const taskId = entry && entry.taskId ? entry.taskId : '';
  const title = taskId ? `Задачу ${taskId} уже изменили` : 'Задачу уже изменили';
  const authors = list.map(conflictAuthor);
  const rows = list.map((c, i) => ({ c, by: authors[i].by, at: atText(authors[i].at, nowMs), exact: authors[i].exact }));
  const what = list.length === 1 ? `поле «${labelOf(list[0].field)}»` : 'эти поля';
  const latestOf = (xs) => xs.reduce((m, a) => (a.at && (!m || a.at > m) ? a.at : m), null);
  if (list.length && authors.every((a) => a.exact)) {
    const names = [...new Set(authors.map((a) => a.by))];
    if (names.length === 1) {
      const at = atText(latestOf(authors), nowMs);
      return { title, text: `Пока вы редактировали, ${what} изменил(а) ${names[0]}${at ? ', ' + at : ''}.`, by: names[0], at, rows };
    }
    const parts = rows.map((r) => `«${labelOf(r.c.field)}» — ${r.by}${r.at ? ', ' + r.at : ''}`);
    return { title, text: `Пока вы редактировали, эти поля уже изменили: ${parts.join('; ')}.`, by: names.join(', '), at: atText(latestOf(authors), nowMs), rows };
  }
  const bys = [...new Set(list.map((c) => c.by).filter(Boolean))];
  const by = bys.join(', ') || '';
  const at = atText(list.reduce((m, c) => (c.at && (!m || c.at > m) ? c.at : m), null), nowMs);
  const head = `Пока вы редактировали, ${what} уже изменили.`;
  const tail = by ? ` Последним задачу менял(а) ${by}${at ? ', ' + at : ''}.` : '';
  return { title, text: head + tail, by, at, rows };
}

// ─── sort param ──────────────────────────────────────────────────────────────

/** Sortable keys besides FIELDS (timestamps: «Закрыто за неделю» on the stats page links with ?sort=-closed_at). */
const EXTRA_SORT_KEYS = ['rank', 'updated_at', 'created_at', 'closed_at'];

/** 'deadline' → asc, '-deadline' → desc; unknown field → null. */
export function parseSort(s) {
  if (!s || typeof s !== 'string') return null;
  const desc = s.startsWith('-');
  const key = desc ? s.slice(1) : s;
  if (!FIELD_BY_KEY[key] && !EXTRA_SORT_KEYS.includes(key)) return null;
  return { key, dir: desc ? 'desc' : 'asc' };
}

export function formatSort(sort) {
  if (!sort || !sort.key || sort.key === 'rank') return null;
  return (sort.dir === 'desc' ? '-' : '') + sort.key;
}

/** Most frequent non-empty value of `field` (e.g. my usual stream); ties → first seen. */
export function mostUsedValue(tasks, field, pred = null) {
  const counts = new Map();
  for (const t of tasks || []) {
    if (!t || (pred && !pred(t))) continue;
    const v = t[field];
    if (v == null || v === '') continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  let best = null, n = 0;
  for (const [v, c] of counts) if (c > n) { best = v; n = c; }
  return best;
}

// ─── dates ───────────────────────────────────────────────────────────────────

/**
 * Parse a typed date: 2026-09-29 · 29.09.2026 · 29.09.26 · 29/9/2026 · 29.09 (current year of `today`)
 * · «сегодня» / «завтра» / «вчера». → 'YYYY-MM-DD' or null.
 */
export function parseDateInput(text, today) {
  const t = today && isISODate(today) ? today : todayISO();
  const s = String(text == null ? '' : text).trim().toLowerCase();
  if (!s) return null;
  if (s === 'сегодня') return t;
  if (s === 'завтра') return addDays(t, 1);
  if (s === 'вчера') return addDays(t, -1);
  if (isISODate(s)) return s;
  const m = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2}|\d{4}))?$/.exec(s);
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]);
  let y = m[3] ? Number(m[3]) : Number(t.slice(0, 4));
  if (m[3] && m[3].length === 2) y += 2000;
  const iso = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isISODate(iso) ? iso : null;
}

/** 6 weeks × 7 days (Monday first) around the month of `iso`: [{iso, day, other}]. */
export function monthGrid(iso) {
  const base = isISODate(iso) ? iso : todayISO();
  const first = base.slice(0, 8) + '01';
  const lead = weekdayIndex(first);
  const start = addDays(first, -lead);
  const month = base.slice(5, 7);
  const out = [];
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    out.push({ iso: d, day: Number(d.slice(8, 10)), other: d.slice(5, 7) !== month });
  }
  return out;
}

/** «29.09.2026» for the date editor input. */
export function dateInputText(iso) {
  return iso ? formatDateFull(iso) : '';
}
