/**
 * views/table-helpers.js — PURE helpers of the Notion table view («Таблица» = the sheet «Бэклог»), the people
 * gallery and the person page. No DOM, no preact: node-tested by tests/js/tables.test.mjs.
 *
 *   import { TABLE_FIELDS, COMPACT_FIELDS, COLUMN_WIDTHS, GROUP_OPTIONS, GROUPABLE, DEFAULT_SETTINGS,
 *            normalizeSettings, visibleColumns, toggleHidden, toggleCollapsed, buildItems, itemOffsets, findIndex,
 *            windowRange, whenCell, cellKey, archivedHiddenCount, newRowDefaults, calcOptions, calcValue,
 *            headerSortItems, nextSort, personKpis, peopleCards, eraLine, filtersKey, WINDOW_MIN } from './table-helpers.js';
 *
 * Columns
 *   TABLE_FIELDS       column keys in sheet order (model.FIELDS) with «Задача» first (the ID is its muted prefix)
 *   COMPACT_FIELDS     ['title','status','deadline','when'] (TaskTable compact)
 *   COLUMN_WIDTHS      {key: px}; the title column uses var(--nt-title-w) = 340 px (table.css)
 *   visibleColumns({hidden, lock, compact}) → keys (title is always shown; locked fields are hidden)
 *   toggleHidden(hidden, key) → new array (title can't be hidden)
 * Settings (per table: 'backlog' | 'person'; persisted by backlog.js in localStorage 'kch_table_views')
 *   DEFAULT_SETTINGS {groupBy:null, hidden:[], collapsed:{}, calcs:{}}; normalizeSettings(obj) validates anything
 *   GROUP_OPTIONS [{key, label}] «Нет / Стрим / Ответственный / Статус»; GROUPABLE ['stream','owner','status']
 *   toggleCollapsed(collapsed, groupBy, value) → new collapsed map
 * Rows (windowing)
 *   buildItems(tasks, {groupBy, collapsed, dicts, addRows}) → flat list of
 *     {type:'group', key, value, label, color (Notion color name), count, collapsed}
 *     {type:'task', key: task.id, task, index}          (index = position among the task rows)
 *     {type:'add', key, group: value|null}               («+ Новая» — one per group, or one at the end)
 *   itemOffsets(items, {rowH, groupH, addH}) → number[n+1] prefix sums (px)
 *   findIndex(offsets, y) → index of the item that covers y (clamped)
 *   windowRange(offsets, from, to, {overscan, current}) → {start, end}   rendered slice [start, end); keeps
 *     `current` while it still covers [from, to] with some margin (fewer re-renders while scrolling)
 *   WINDOW_MIN — below this many items every row is rendered (no windowing)
 * Cells
 *   whenCell(task, dicts, today) → {text, cls, warn, title}   «Когда» (sheet CF colours + soft-warning tint)
 *   cellKey(task, field) → string   everything a table cell shows; equal keys ⇒ the cell needs no re-render
 * Footer / creation
 *   archivedHiddenCount(tasks, filters, dicts, today) → number of archived tasks the «Архив: скрыть» mode hides
 *   newRowDefaults(filters, {lock, defaults, groupBy, group}) → {field: value} for «+ Новая»
 *   calcOptions(field) → [{key, label}];  calcValue(tasks, field, kind, today) → {label, value} | null
 * Sorting from a column header
 *   headerSortItems(field) → boolean (sortable);  nextSort(sort, field, dir) → {key, dir} | null
 * Person page / people gallery
 *   personKpis(tasks, dicts, today) → {active, inProgress, overdue, dueWeek, closedWeek}   (stats.js semantics)
 *   peopleCards(tasks, dicts, today, meName) → [{name, era, active, overdue, week, total}] (me first)
 *   eraLine(style, meta) → «Эра: Lover (2019) · tagline»
 * Misc
 *   filtersKey(filters) → stable string for memo keys
 */
import {
  FIELDS, FIELD_BY_KEY, NONE, groupTasks, whenText, taskFlags, formatDateLong, applyFilters,
  normalizeFilters, dictItems, isISODate, compareISO,
} from '../core/model.js';
import { computeStats } from '../core/stats.js';
import { eraFor } from '../core/eras.js';
import { notionColorName } from '../core/notion.js';
import { whenClass, defaultsFromFilters } from '../components/ui-helpers.js';

// ─── columns ─────────────────────────────────────────────────────────────────

/** Sheet order (model.FIELDS) without the ID column; «Задача» first (sticky, ID shown as its prefix). */
export const TABLE_FIELDS = Object.freeze(['title', ...FIELDS.map((f) => f.key).filter((k) => k !== 'id' && k !== 'title')]);
export const COMPACT_FIELDS = Object.freeze(['title', 'status', 'deadline', 'when']);

/** px widths; the first columns keep model.FIELDS' hints (a 300 px editor over «Статус» still fits at 1440 px). */
export const COLUMN_WIDTHS = Object.freeze({
  stream: 150, jira: 120, type: 170, status: 150, owner: 160, priority: 130,
  start_date: 124, end_date: 124, deadline: 124, when: 120, depends_on: 150,
  progress: 220, comment: 260, archived: 96,   // «☑ Архив» + a sort mark fit without «Арх…»
});

/** Below this many rows (tasks + group headers + «+ Новая») every row is rendered. */
export const WINDOW_MIN = 150;

export function visibleColumns({ hidden = [], lock = {}, compact = false } = {}) {
  const base = compact ? COMPACT_FIELDS : TABLE_FIELDS;
  const hid = new Set(Array.isArray(hidden) ? hidden : []);
  const locked = lock && typeof lock === 'object' ? lock : {};
  return base.filter((k) => k === 'title' || (!hid.has(k) && !(k in locked)));
}

export function toggleHidden(hidden, key) {
  const list = Array.isArray(hidden) ? hidden.filter((k) => TABLE_FIELDS.includes(k)) : [];
  if (key === 'title' || !TABLE_FIELDS.includes(key)) return list;
  return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
}

// ─── settings ────────────────────────────────────────────────────────────────

export const GROUP_OPTIONS = Object.freeze([
  Object.freeze({ key: null, label: 'Нет' }),
  Object.freeze({ key: 'stream', label: 'Стрим' }),
  Object.freeze({ key: 'owner', label: 'Ответственный' }),
  Object.freeze({ key: 'status', label: 'Статус' }),
]);
export const GROUPABLE = Object.freeze(['stream', 'owner', 'status']);

export const DEFAULT_SETTINGS = Object.freeze({ groupBy: null, hidden: Object.freeze([]), collapsed: Object.freeze({}), calcs: Object.freeze({}) });

const CALC_KEYS = ['filled', 'empty', 'unique', 'percent_filled', 'earliest', 'latest', 'checked', 'unchecked'];

export function normalizeSettings(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const groupBy = GROUPABLE.includes(o.groupBy) ? o.groupBy : null;
  const hidden = Array.isArray(o.hidden) ? [...new Set(o.hidden.filter((k) => k !== 'title' && TABLE_FIELDS.includes(k)))] : [];
  const collapsed = {};
  if (o.collapsed && typeof o.collapsed === 'object') {
    for (const g of GROUPABLE) {
      const v = o.collapsed[g];
      if (Array.isArray(v)) collapsed[g] = [...new Set(v.filter((x) => typeof x === 'string'))];
    }
  }
  const calcs = {};
  if (o.calcs && typeof o.calcs === 'object') {
    for (const [k, v] of Object.entries(o.calcs)) {
      if (TABLE_FIELDS.includes(k) && k !== 'title' && CALC_KEYS.includes(v) && calcOptions(k).some((c) => c.key === v)) calcs[k] = v;
    }
  }
  return { groupBy, hidden, collapsed, calcs };
}

export function toggleCollapsed(collapsed, groupBy, value) {
  const c = collapsed && typeof collapsed === 'object' ? collapsed : {};
  if (!groupBy) return c;
  const cur = Array.isArray(c[groupBy]) ? c[groupBy] : [];
  const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
  return { ...c, [groupBy]: next };
}

// ─── rows ────────────────────────────────────────────────────────────────────

export function buildItems(tasks, { groupBy = null, collapsed = {}, dicts = null, addRows = true } = {}) {
  const list = Array.isArray(tasks) ? tasks : [];
  const out = [];
  let index = 0;
  if (!groupBy || !GROUPABLE.includes(groupBy)) {
    for (const t of list) out.push({ type: 'task', key: t.id, task: t, index: index++ });
    if (addRows) out.push({ type: 'add', key: 'add', group: null });
    return out;
  }
  const closed = new Set(Array.isArray(collapsed && collapsed[groupBy]) ? collapsed[groupBy] : []);
  for (const g of groupTasks(list, groupBy, dicts)) {
    const isCollapsed = closed.has(g.value);
    out.push({
      type: 'group', key: 'g:' + g.value, value: g.value, label: g.label,
      color: g.value === NONE ? null : notionColorName(g.color), count: g.tasks.length, collapsed: isCollapsed,
    });
    if (isCollapsed) continue;
    for (const t of g.tasks) out.push({ type: 'task', key: t.id, task: t, index: index++ });
    if (addRows) out.push({ type: 'add', key: 'add:' + g.value, group: g.value });
  }
  return out;
}

export function itemOffsets(items, { rowH = 33, groupH = 44, addH = rowH } = {}) {
  const n = Array.isArray(items) ? items.length : 0;
  const off = new Array(n + 1);
  off[0] = 0;
  for (let i = 0; i < n; i++) {
    const t = items[i].type;
    off[i + 1] = off[i] + (t === 'group' ? groupH : t === 'add' ? addH : rowH);
  }
  return off;
}

/** Index of the item covering y (binary search over the prefix sums), clamped to [0, n-1]. */
export function findIndex(offsets, y) {
  const n = offsets.length - 1;
  if (n <= 0) return 0;
  if (!(y > 0)) return 0;
  if (y >= offsets[n]) return n - 1;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function windowRange(offsets, from, to, { overscan = 12, current = null } = {}) {
  const n = offsets.length - 1;
  if (n <= 0) return { start: 0, end: 0 };
  const a = findIndex(offsets, Math.max(0, from));
  const b = Math.min(n, findIndex(offsets, Math.max(from, to)) + 1);
  if (current && current.end <= n && current.start <= current.end) {
    // keep the rendered slice (no re-render) while it still covers the viewport with a margin
    // and is not wastefully larger than needed
    const margin = Math.max(1, Math.floor(overscan / 3));
    const topOk = current.start <= Math.max(0, a - margin);
    const bottomOk = current.end >= Math.min(n, b + margin);
    const notHuge = a - current.start <= overscan * 2 && current.end - b <= overscan * 2;
    if (topOk && bottomOk && notHuge) return current;
  }
  return { start: Math.max(0, a - overscan), end: Math.min(n, b + overscan) };
}

// ─── cells ───────────────────────────────────────────────────────────────────

/** «Когда»: sheet CF colours (red overdue / orange ≤3 days, faint when done) + soft-warning tint. */
export function whenCell(task, dicts, today) {
  if (!task) return { text: '', cls: '', warn: null, title: '' };
  const text = whenText(task.deadline, today);
  const cls = text ? whenClass(task, dicts, today) : '';
  const f = taskFlags(task, dicts, today);
  const warn = f.endBeforeStart ? 'Конец раньше начала' : f.deadlineBeforeEnd ? 'Дедлайн раньше конца' : null;
  const title = [task.deadline ? 'Дедлайн ' + formatDateLong(task.deadline) : '', warn || ''].filter(Boolean).join(' · ');
  return { text, cls, warn, title };
}

const SEP = '\u0001';
const DATE_KEYS = ['start_date', 'end_date', 'deadline'];

/** Everything an EditableCell of `field` displays for `task` (value, saving state, warnings, id). */
export function cellKey(task, field) {
  if (!task) return '';
  const pending = Array.isArray(task._optimistic) && task._optimistic.includes(field) ? '1' : '0';
  let k = task.id + SEP + field + SEP + String(task[field] ?? '') + SEP + pending;
  if (DATE_KEYS.includes(field)) k += SEP + DATE_KEYS.map((d) => task[d] || '').join(SEP);
  else if (field === 'when') k += SEP + [task.deadline, task.start_date, task.end_date, task.status, task.archived ? 1 : 0].join(SEP);
  else if (field === 'title') k += SEP + (task._pending ? 'p' : '');
  return k;
}

// ─── footer / creation ───────────────────────────────────────────────────────

export function archivedHiddenCount(tasks, filters, dicts, today) {
  const f = normalizeFilters(filters);
  if (f.archived !== 'hide') return 0;
  return applyFilters(tasks, { ...f, archived: 'only' }, dicts, today).length;
}

/** Defaults of a task created from «+ Новая»: single-value filters, page lock, the group's value. */
export function newRowDefaults(filters, { lock = {}, defaults = {}, groupBy = null, group = undefined } = {}) {
  const out = defaultsFromFilters(normalizeFilters(filters), { ...(defaults || {}), ...(lock || {}) });
  if (groupBy && group !== undefined) {
    // the «Без …» group creates an EMPTY value (explicit null: the server keeps it, no «Backlog» default)
    out[groupBy] = group === NONE || group == null ? null : group;
  }
  return out;
}

const CALC_LABELS = {
  filled: 'Заполнено', empty: 'Пусто', unique: 'Уникальных', percent_filled: '% заполнено',
  earliest: 'Самая ранняя', latest: 'Самая поздняя', checked: 'Отмечено', unchecked: 'Не отмечено',
};

export function calcOptions(field) {
  if (field === 'title' || !TABLE_FIELDS.includes(field)) return [];
  if (field === 'archived') return ['checked', 'unchecked'].map((key) => ({ key, label: CALC_LABELS[key] }));
  const keys = ['filled', 'empty', 'percent_filled'];
  if (FIELD_BY_KEY[field] && FIELD_BY_KEY[field].type === 'dict') keys.push('unique');
  if (DATE_KEYS.includes(field)) keys.push('earliest', 'latest');
  return keys.map((key) => ({ key, label: CALC_LABELS[key] }));
}

function cellValue(task, field, today) {
  if (field === 'when') return whenText(task.deadline, today) || null;
  const v = task[field];
  return v == null || v === '' ? null : v;
}

export function calcValue(tasks, field, kind, today) {
  if (!kind || !calcOptions(field).some((c) => c.key === kind)) return null;
  const list = Array.isArray(tasks) ? tasks : [];
  const label = CALC_LABELS[kind];
  if (kind === 'checked' || kind === 'unchecked') {
    const n = list.filter((t) => !!t.archived === (kind === 'checked')).length;
    return { label, value: String(n) };
  }
  const vals = list.map((t) => cellValue(t, field, today));
  const filled = vals.filter((v) => v != null);
  switch (kind) {
    case 'filled': return { label, value: String(filled.length) };
    case 'empty': return { label, value: String(vals.length - filled.length) };
    case 'unique': return { label, value: String(new Set(filled).size) };
    case 'percent_filled': return { label, value: (vals.length ? Math.round((filled.length / vals.length) * 100) : 0) + '%' };
    case 'earliest': case 'latest': {
      const dates = filled.filter((v) => isISODate(v)).sort(compareISO);
      if (!dates.length) return { label, value: '—' };
      return { label, value: formatDateLong(kind === 'earliest' ? dates[0] : dates[dates.length - 1]) };
    }
    default: return null;
  }
}

// ─── header sorting ──────────────────────────────────────────────────────────

export function headerSortItems(field) {
  return field !== 'archived' && (field === 'title' || TABLE_FIELDS.includes(field));
}

/** Header menu: sort by `field` in `dir`; choosing the active sort again removes it (→ null = manual order). */
export function nextSort(sort, field, dir) {
  if (!headerSortItems(field)) return sort || null;
  if (sort && sort.key === field && sort.dir === dir) return null;
  return { key: field, dir: dir === 'desc' ? 'desc' : 'asc' };
}

// ─── person page / gallery ───────────────────────────────────────────────────

/** KPIs of one person's tasks (archived excluded, like the table below; «Закрыто за неделю» = the closedWeek filter). */
export function personKpis(tasks, dicts, today) {
  const s = computeStats(tasks || [], dicts, today, { weeks: 1 });
  return { active: s.active, inProgress: s.kpi.inProgress, overdue: s.kpi.overdue, dueWeek: s.kpi.dueWeek, closedWeek: s.kpi.closedThisWeek };
}

/** One gallery card per ACTIVE person (me first, then dictionary order) with their era and counts. */
export function peopleCards(tasks, dicts, today, meName = null, myEra = null) {
  const s = computeStats(tasks || [], dicts, today, { weeks: 1 });
  const byName = new Map(s.workload.map((w) => [w.person, w]));
  const people = dictItems(dicts, 'person', { activeOnly: true });
  const ordered = meName ? [...people.filter((p) => p.value === meName), ...people.filter((p) => p.value !== meName)] : people;
  return ordered.map((p) => {
    const w = byName.get(p.value) || { active: 0, overdue: 0, dueWeek: 0, total: 0 };
    const era = meName && p.value === meName && myEra ? myEra : eraFor(p, dicts);
    return { name: p.value, era, me: p.value === meName, active: w.active, overdue: w.overdue, week: w.dueWeek, total: w.total };
  });
}

/** «Эра: Lover (2019) · Пастельные облака…» (style = notion eraStyle, meta = eras.eraById). */
export function eraLine(style, meta) {
  if (!style || !style.id) return '';
  const head = `Эра: ${style.label || style.name}${style.year ? ` (${style.year})` : ''}`;
  return meta && meta.tagline ? `${head} · ${meta.tagline}` : head;
}

// ─── misc ────────────────────────────────────────────────────────────────────

export function filtersKey(filters) {
  const f = normalizeFilters(filters);
  return JSON.stringify([f.stream, f.owner, f.status, f.type, f.priority, f.q, f.archived, f.overdue, f.dueWeek, f.closedWeek, f.quality]);
}
