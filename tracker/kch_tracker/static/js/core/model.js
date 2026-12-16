/**
 * model.js — PURE domain helpers for the KCH tracker frontend (SPEC §9).
 * No DOM, no preact. Safe to import from node tests.
 *
 * Dates are calendar dates as 'YYYY-MM-DD' strings. All day arithmetic is
 * done with Date.UTC math so it is immune to DST jumps (a local-time day can
 * be 23 or 25 hours long; a calendar day is always 1).
 *
 * ── Public API ──────────────────────────────────────────────────────────────
 * Constants
 *   FIELDS            ordered [{key,label,type,kind?,width,editable,computed?}] in sheet order
 *   FIELD_BY_KEY      {[key]: field}
 *   PERSON_FIELDS     FIELDS without owner (columns of a personal page, like the sheet «Иван»)
 *   EDITABLE_FIELDS   ['title','stream',…,'archived','rank']
 *   DATE_FIELDS       ['start_date','end_date','deadline']
 *   DICT_FIELD        {status:'status', type:'type', priority:'priority', owner:'person', stream:'stream'}
 *   KIND_FIELD        {status:'status', type:'type', priority:'priority', person:'owner', stream:'stream'}
 *   KINDS             ['status','type','priority','person','stream']
 *   KIND_LABELS       {status:'Статусы', …}  (dictionary admin titles)
 *   NONE              '__none__'  — filter/group token that matches null
 *   ARCHIVED_MODES    ['hide','show','only'];  QUALITY_KEYS; QUALITY_LABELS
 *   MONTHS_RU, MONTHS_GEN_RU, MONTHS_SHORT_RU (genitive: «мая», for dates),
 *   MONTHS_SHORT_NOM_RU (nominative: «май», for headers), WEEKDAYS_SHORT_RU (Monday first)
 * Dates  (valid years 0001–9999; invalid input → null, never throws)
 *   isISODate(s), parseDate(iso)→Date|null (local midnight), toISODate(Date)→'YYYY-MM-DD' (local),
 *   dayNumber(iso|Date)→epoch-day number|null, isoFromDayNumber(n)→iso|null,
 *   dayNumberOfTimestamp(ts)→local epoch-day|null  (fast, allocation-free — use in loops),
 *   resolveToday(today?)→valid iso (falls back to the local today),
 *   todayISO(), addDays(iso,n), diffDays(a,b) (= b − a, calendar days), startOfWeek(iso) (Monday),
 *   endOfWeek(iso) (Sunday), startOfMonth(iso), endOfMonth(iso), weekdayIndex(iso) (0=Mon…6=Sun),
 *   isWeekend(iso), compareISO(a,b), minISO(...), maxISO(...),
 *   formatDate(iso)→«03.08», formatDateFull(iso)→«03.08.2026», formatDateLong(iso)→«3 авг 2026»,
 *   formatDateTime(ts)→«03.08.2026 14:05» (local), isoDateOfTimestamp(ts)→local 'YYYY-MM-DD',
 *   formatRelative(ts, nowMs?)→«только что» / «5 мин назад» / «вчера в 14:05» / «03.08.2026»
 * «Когда»
 *   whenText(deadline, today?) → «сегодня» / «завтра» / «вчера» / «через N дн.» / «N дн. назад» / ''
 * Dictionaries
 *   dictItems(dicts, kind, {activeOnly=false, include=null}) sorted by sort_order, value
 *   dictItem(dicts, kind, value), dictColor(dicts, kind, value) → '#RRGGBB'|null,
 *   dictOrder(dicts, kind, value) → 0-based position; unknown value → items.length; null → Infinity
 *   isFinalStatus(status, dicts), statusRole(status, dicts) → 'backlog'|'progress'|'blocked'|'review'|'done'|'other'|'none'
 *   noneLabel(field) → «Без статуса» / «Без стрима» / «Без исполнителя» / …
 *   valueLabel(field, value) → value or noneLabel(field) for null/NONE
 * Colors
 *   normalizeHex(c) → '#RRGGBB'|null (accepts #RGB, RRGGBB, AARRGGBB), relativeLuminance(hex),
 *   contrastRatio(a,b), mixHex(a,b,t), chipColors(hex) → {bg,fg,border} (fg contrast ≥ 4.5 on bg;
 *   null/invalid hex → CSS-var fallbacks {bg:'var(--surface-3)',fg:'var(--text)',border:'var(--border)'})
 * Flags & filters
 *   taskFlags(task, dicts, today?) → {overdue, dueSoon, dueWeek, endBeforeStart, deadlineBeforeEnd,
 *                                     noStatus, noStream, noOwner, noDates, final, archived}
 *   emptyFilters(), normalizeFilters(partial), activeFilterCount(filters),
 *   applyFilters(tasks, filters, dicts, today?) → new array (input order kept)
 *   closedThisWeek(task, dicts, today?) → final status closed (closed_at, local day) since Monday of today's week
 *   matchesQuery(task, q)
 *   sortTasks(tasks, {key='rank', dir='asc'}, dicts) → new array (stable, nulls last in both dirs)
 *   groupTasks(tasks, field, dicts, {includeEmpty=false}) → [{value,label,color,tasks}]
 *   filtersToParams(filters) → URLSearchParams (only non-default values)
 *   paramsToFilters(URLSearchParams|string|object) → full filters object
 * Task helpers
 *   parseDeps(text) → ['T-10', …] (unique, in order), taskNum(id), compareIds(a,b),
 *   normalizeField(field, value), validateField(field, value) → RU message|null,
 *   normalizePatch(patch) → normalized copy, valuesEqual(field,a,b),
 *   nextRank(tasks), rankBetween(before, after), cellText(task, key, today?),
 *   jiraHref(text) → 'https://…'|null, initials(name)
 */

// ─── constants ───────────────────────────────────────────────────────────────

export const NONE = '__none__';

export const KINDS = ['status', 'type', 'priority', 'person', 'stream'];

export const DICT_FIELD = Object.freeze({
  status: 'status', type: 'type', priority: 'priority', owner: 'person', stream: 'stream',
});

export const KIND_FIELD = Object.freeze({
  status: 'status', type: 'type', priority: 'priority', person: 'owner', stream: 'stream',
});

export const KIND_LABELS = Object.freeze({
  status: 'Статусы', type: 'Типы', priority: 'Приоритеты', person: 'Исполнители', stream: 'Стримы',
});

export const EDITABLE_FIELDS = Object.freeze([
  'title', 'stream', 'jira', 'type', 'status', 'owner', 'priority',
  'start_date', 'end_date', 'deadline', 'depends_on', 'progress', 'comment', 'archived', 'rank',
]);

export const DATE_FIELDS = Object.freeze(['start_date', 'end_date', 'deadline']);

const TEXT_LIMITS = { title: 500, jira: 500 };
const DEFAULT_TEXT_LIMIT = 5000;

/** Columns in the order of the sheet «Бэклог». `width` is a px hint for tables. */
export const FIELDS = Object.freeze([
  { key: 'id', label: 'ID', type: 'text', width: 72, editable: false },
  { key: 'stream', label: 'Стрим', type: 'dict', kind: 'stream', width: 150, editable: true },
  { key: 'title', label: 'Задача', type: 'longtext', width: 340, editable: true },
  { key: 'jira', label: 'Jira', type: 'url', width: 120, editable: true },
  { key: 'type', label: 'Тип', type: 'dict', kind: 'type', width: 170, editable: true },
  { key: 'status', label: 'Статус', type: 'dict', kind: 'status', width: 124, editable: true },
  { key: 'owner', label: 'Ответственный', type: 'dict', kind: 'person', width: 136, editable: true },
  { key: 'priority', label: 'Приоритет', type: 'dict', kind: 'priority', width: 120, editable: true },
  { key: 'start_date', label: 'Начало', type: 'date', width: 104, editable: true },
  { key: 'end_date', label: 'Конец', type: 'date', width: 104, editable: true },
  { key: 'deadline', label: 'Дедлайн', type: 'date', width: 104, editable: true },
  { key: 'when', label: 'Когда', type: 'text', width: 112, editable: false, computed: true },
  { key: 'depends_on', label: 'Зависит от', type: 'text', width: 140, editable: true },
  { key: 'progress', label: 'Прогресс', type: 'longtext', width: 200, editable: true },
  { key: 'comment', label: 'Комментарий', type: 'longtext', width: 240, editable: true },
  { key: 'archived', label: 'Архив', type: 'bool', width: 72, editable: true },
].map(Object.freeze));

export const FIELD_BY_KEY = Object.freeze(Object.fromEntries(FIELDS.map((f) => [f.key, f])));

/** Columns of a personal page (sheet «Иван»): same as the backlog minus «Ответственный». */
export const PERSON_FIELDS = Object.freeze(FIELDS.filter((f) => f.key !== 'owner'));

export const ARCHIVED_MODES = Object.freeze(['hide', 'show', 'only']);

export const QUALITY_KEYS = Object.freeze([
  'no_status', 'no_stream', 'no_owner', 'no_dates', 'deadline_before_end', 'end_before_start',
]);

export const QUALITY_LABELS = Object.freeze({
  no_status: 'Без статуса',
  no_stream: 'Без стрима',
  no_owner: 'Без ответственного',
  no_dates: 'Без сроков',
  deadline_before_end: 'Дедлайн раньше конца',
  end_before_start: 'Конец раньше начала',
});

const QUALITY_FLAG = {
  no_status: 'noStatus', no_stream: 'noStream', no_owner: 'noOwner', no_dates: 'noDates',
  deadline_before_end: 'deadlineBeforeEnd', end_before_start: 'endBeforeStart',
};

export const MONTHS_RU = Object.freeze(['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']);
export const MONTHS_GEN_RU = Object.freeze(['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']);
/** Short month names for dates («3 мая 2026» — genitive). */
export const MONTHS_SHORT_RU = Object.freeze(['янв', 'фев', 'мар', 'апр', 'мая', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']);
/** Short month names for headers / axis labels (nominative: «май»). */
export const MONTHS_SHORT_NOM_RU = Object.freeze(['янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']);
export const WEEKDAYS_SHORT_RU = Object.freeze(['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']);

const DEFAULT_FINALS = new Set(['Done', 'Cancelled']);

// ─── dates ───────────────────────────────────────────────────────────────────
// Hot paths (flags, stats, gantt over thousands of tasks) parse dates WITHOUT regexes or Date
// objects: 'YYYY-MM-DD' is read with charCodeAt and turned into an epoch-day number with the
// civil-calendar formulas (H. Hinnant, "chrono-compatible low-level date algorithms").
// Valid years: 0001–9999 (like Python's date, which the server uses).

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
function daysInMonth(y, m) { return m === 2 && isLeap(y) ? 29 : MONTH_DAYS[m - 1]; }

/** Days since 1970-01-01 of a proleptic Gregorian date. */
function daysFromCivil(y, m, d) {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Inverse of daysFromCivil → [y, m, d]. */
function civilFromDays(n) {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

function digit(s, i) {
  const c = s.charCodeAt(i) - 48;
  return c >= 0 && c <= 9 ? c : -100000;
}

/**
 * Leading 'YYYY-MM-DD' of a string (surrounding whitespace ignored; anything after the 10th
 * char, e.g. a time, is ignored) → epoch-day number, or null when not a valid calendar date.
 */
function dayNumOfString(str) {
  let s = str;
  const c0 = s.charCodeAt(0);
  if (c0 < 48 || c0 > 57) s = s.trim();
  if (s.length < 10 || s.charCodeAt(4) !== 45 || s.charCodeAt(7) !== 45) return null;
  const y = digit(s, 0) * 1000 + digit(s, 1) * 100 + digit(s, 2) * 10 + digit(s, 3);
  const m = digit(s, 5) * 10 + digit(s, 6);
  const d = digit(s, 8) * 10 + digit(s, 9);
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return daysFromCivil(y, m, d);
}

/**
 * Epoch-day number (days since 1970-01-01) of an ISO date string (see above) or of a Date
 * (its LOCAL calendar date); null for anything else. Differences of day numbers are calendar
 * days, immune to DST.
 */
export function dayNumber(x) {
  if (typeof x === 'string') return dayNumOfString(x);
  if (x instanceof Date) {
    if (isNaN(x.getTime())) return null;
    return daysFromCivil(x.getFullYear(), x.getMonth() + 1, x.getDate());
  }
  return null;
}

/** Epoch-day number → 'YYYY-MM-DD' (null outside years 0001–9999 or for non-integers). */
export function isoFromDayNumber(n) {
  if (!Number.isInteger(n)) return null;
  const [y, m, d] = civilFromDays(n);
  if (y < 1 || y > 9999) return null;
  return pad4(y) + '-' + pad2(m) + '-' + pad2(d);
}

/** Local calendar day number of a timestamp ('…Z' string, ms number or Date), or null. */
export function dayNumberOfTimestamp(ts) {
  if (ts == null || ts === '') return null;
  const d = ts instanceof Date ? ts : new Date(ts);
  if (isNaN(d.getTime())) return null;
  return daysFromCivil(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** Parse 'YYYY-MM-DD…' → [y, m, d] or null (validates the calendar date). */
function ymd(iso) {
  if (typeof iso !== 'string') return null;
  const n = dayNumOfString(iso);
  return n === null ? null : civilFromDays(n);
}

const dayNum = dayNumber;
const fromDayNum = isoFromDayNumber;

function pad2(n) { return (n < 10 ? '0' : '') + n; }
function pad4(n) { return n >= 1000 ? String(n) : String(n).padStart(4, '0'); }

/** Normalize a Date or ISO string to 'YYYY-MM-DD' (or null). */
function asISO(x) {
  if (typeof x === 'string' && x.length === 10) {
    return dayNumOfString(x) === null ? null : x;
  }
  const n = dayNumber(x);
  return n === null ? null : isoFromDayNumber(n);
}

/** `today` argument of the helpers below: a valid ISO date/Date, else the local today. */
export function resolveToday(today) {
  const t = today == null ? null : asISO(today);
  return t || todayISO();
}

/** True for a valid calendar date string 'YYYY-MM-DD' (exactly 10 chars). */
export function isISODate(s) {
  return typeof s === 'string' && s.length === 10 && dayNumOfString(s) !== null;
}

/** 'YYYY-MM-DD' → Date at LOCAL midnight (or the first valid local time that day), or null. */
export function parseDate(iso) {
  const p = ymd(iso);
  if (!p) return null;
  const d = new Date(p[0], p[1] - 1, p[2]);
  if (p[0] < 100) d.setFullYear(p[0]);
  return d;
}

/** Date → local calendar date 'YYYY-MM-DD'. */
export function toISODate(date) {
  if (!(date instanceof Date) || isNaN(date.getTime())) return null;
  return pad4(date.getFullYear()) + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

/** Today's local date. */
export function todayISO() {
  return toISODate(new Date());
}

/** iso + n calendar days (DST-safe). Invalid input or a result outside years 0001–9999 → null. */
export function addDays(iso, n) {
  const d = dayNum(iso);
  if (d === null) return null;
  const k = Math.trunc(Number(n) || 0);
  return fromDayNum(d + k);
}

/** Calendar days from a to b (b − a). Either invalid → null. */
export function diffDays(a, b) {
  const x = dayNum(a);
  if (x === null) return null;
  const y = dayNum(b);
  return y === null ? null : y - x;
}

/** 0 = Monday … 6 = Sunday of an epoch-day number. */
function weekdayOfDayNum(d) {
  // 1970-01-01 (day 0) was a Thursday → index 3.
  return (((d + 3) % 7) + 7) % 7;
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayIndex(iso) {
  const d = dayNum(iso);
  return d === null ? null : weekdayOfDayNum(d);
}

export function isWeekend(iso) {
  const w = weekdayIndex(iso);
  return w === 5 || w === 6;
}

/** Monday of the week containing iso. */
export function startOfWeek(iso) {
  const d = dayNum(iso);
  return d === null ? null : fromDayNum(d - weekdayOfDayNum(d));
}

/** Sunday of the week containing iso. */
export function endOfWeek(iso) {
  const d = dayNum(iso);
  return d === null ? null : fromDayNum(d + 6 - weekdayOfDayNum(d));
}

export function startOfMonth(iso) {
  const p = ymd(asISO(iso));
  return p ? pad4(p[0]) + '-' + pad2(p[1]) + '-01' : null;
}

export function endOfMonth(iso) {
  const p = ymd(asISO(iso));
  if (!p) return null;
  return pad4(p[0]) + '-' + pad2(p[1]) + '-' + pad2(daysInMonth(p[0], p[1]));
}

/** String compare of ISO dates; nulls sort last. */
export function compareISO(a, b) {
  if (a === b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a < b ? -1 : 1;
}

export function minISO(...xs) {
  let r = null;
  for (const x of xs.flat()) { const v = asISO(x); if (v && (r === null || v < r)) r = v; }
  return r;
}

export function maxISO(...xs) {
  let r = null;
  for (const x of xs.flat()) { const v = asISO(x); if (v && (r === null || v > r)) r = v; }
  return r;
}

/** «03.08» */
export function formatDate(iso) {
  const p = ymd(iso);
  return p ? pad2(p[2]) + '.' + pad2(p[1]) : '';
}

/** «03.08.2026» */
export function formatDateFull(iso) {
  const p = ymd(iso);
  return p ? pad2(p[2]) + '.' + pad2(p[1]) + '.' + p[0] : '';
}

/** «3 авг 2026» */
export function formatDateLong(iso) {
  const p = ymd(iso);
  return p ? p[2] + ' ' + MONTHS_SHORT_RU[p[1] - 1] + ' ' + p[0] : '';
}

/** Local calendar date of a UTC timestamp string ('…Z'), or null. */
export function isoDateOfTimestamp(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  return isNaN(d.getTime()) ? null : toISODate(d);
}

/** «03.08.2026 14:05» in local time. */
export function formatDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return formatDateFull(toISODate(d)) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

/**
 * Human relative time for feeds/history (local time):
 * «только что» (<1 мин), «N мин назад» (<60), «N ч назад» (same day, <12 ч),
 * «сегодня в 14:05», «вчера в 14:05», otherwise «03.08.2026».
 */
export function formatRelative(ts, nowMs = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const sec = Math.round((nowMs - d.getTime()) / 1000);
  const hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  const dayDiff = diffDays(toISODate(d), toISODate(new Date(nowMs)));
  if (sec < 60 && sec > -60) return 'только что';
  if (sec > 0 && sec < 3600) return Math.floor(sec / 60) + ' мин назад';
  if (dayDiff === 0 && sec > 0 && sec < 12 * 3600) return Math.floor(sec / 3600) + ' ч назад';
  if (dayDiff === 0) return 'сегодня в ' + hm;
  if (dayDiff === 1) return 'вчера в ' + hm;
  return formatDateFull(toISODate(d));
}

// ─── «Когда» ─────────────────────────────────────────────────────────────────

/**
 * Relative deadline text with EXACTLY the sheet formula semantics:
 *   =IF(K="","",IF(K=TODAY(),"сегодня",IF(K=TODAY()+1,"завтра",IF(K=TODAY()-1,"вчера",
 *    IF(K>TODAY(),"через "&(K-TODAY())&" дн.",(TODAY()-K)&" дн. назад")))))
 * `today` defaults to the local date. Invalid/empty deadline → ''.
 */
export function whenText(deadline, today) {
  const n = diffDays(today == null ? todayISO() : today, deadline);
  if (n === null) return '';
  if (n === 0) return 'сегодня';
  if (n === 1) return 'завтра';
  if (n === -1) return 'вчера';
  if (n > 1) return 'через ' + n + ' дн.';
  return (-n) + ' дн. назад';
}

// ─── dictionaries ────────────────────────────────────────────────────────────

const sortedCache = new WeakMap(); // items array → sorted copy
const indexCache = new WeakMap(); // items array → Map(value → position)

function rawItems(dicts, kind) {
  const arr = dicts && dicts[kind];
  return Array.isArray(arr) ? arr : [];
}

function sortedItems(dicts, kind) {
  const arr = rawItems(dicts, kind);
  let s = sortedCache.get(arr);
  if (!s) {
    s = arr.slice().sort((a, b) => {
      const x = Number(a.sort_order), y = Number(b.sort_order);
      if (x !== y && Number.isFinite(x) && Number.isFinite(y)) return x - y;
      return String(a.value).localeCompare(String(b.value), 'ru');
    });
    sortedCache.set(arr, s);
  }
  return s;
}

function positionMap(dicts, kind) {
  const arr = rawItems(dicts, kind);
  let m = indexCache.get(arr);
  if (!m) {
    m = new Map(sortedItems(dicts, kind).map((it, i) => [it.value, i]));
    indexCache.set(arr, m);
  }
  return m;
}

/**
 * Items of one dictionary kind sorted by sort_order then value.
 * activeOnly: drop inactive items, except `include` (the current value of a select,
 * so an inactive value still shows up).
 */
export function dictItems(dicts, kind, { activeOnly = false, include = null } = {}) {
  const s = sortedItems(dicts, kind);
  if (!activeOnly) return s;
  return s.filter((it) => it.active !== false || (include != null && it.value === include));
}

const itemMapCache = new WeakMap(); // items array → Map(value → item)

export function dictItem(dicts, kind, value) {
  if (value == null) return null;
  const arr = rawItems(dicts, kind);
  let m = itemMapCache.get(arr);
  if (!m) {
    m = new Map();
    for (const it of arr) if (it && !m.has(it.value)) m.set(it.value, it);
    itemMapCache.set(arr, m);
  }
  return m.get(value) || null;
}

const itemColorCache = new WeakMap(); // item → normalized color (or null)

export function dictColor(dicts, kind, value) {
  const it = dictItem(dicts, kind, value);
  if (!it) return null;
  let c = itemColorCache.get(it);
  if (c === undefined) {
    c = normalizeHex(it.color);
    itemColorCache.set(it, c);
  }
  return c;
}

/** Sort position: known value → 0-based index; unknown → items.length; null → Infinity. */
export function dictOrder(dicts, kind, value) {
  if (value == null || value === '') return Infinity;
  const m = positionMap(dicts, kind);
  const i = m.get(value);
  return i === undefined ? m.size : i;
}

/** Final status (dict final=true). If no status dictionary is loaded: Done/Cancelled. */
export function isFinalStatus(status, dicts) {
  if (status == null || status === '') return false;
  const items = rawItems(dicts, 'status');
  if (!items.length) return DEFAULT_FINALS.has(status);
  const it = dictItem(dicts, 'status', status);
  return it ? !!it.final : false;
}

/**
 * Semantic role of a status (robust to renames/translation):
 * 'none' (null) · 'done' (final) · 'blocked' · 'review' · 'progress' · 'backlog' · 'other'.
 */
export function statusRole(status, dicts) {
  if (status == null || status === '') return 'none';
  if (isFinalStatus(status, dicts)) return 'done';
  const s = String(status).toLowerCase();
  if (/block|блок/.test(s)) return 'blocked';
  if (/review|ревью|провер|согласов/.test(s)) return 'review';
  if (/progress|в работе|работ/.test(s)) return 'progress';
  if (/backlog|бэклог|todo|to do|нов/.test(s)) return 'backlog';
  return 'other';
}

const NONE_LABELS = {
  status: 'Без статуса', stream: 'Без стрима', owner: 'Без исполнителя', person: 'Без исполнителя',
  type: 'Без типа', priority: 'Без приоритета',
  start_date: 'Без даты', end_date: 'Без даты', deadline: 'Без дедлайна',
};

/** «Без статуса», «Без стрима», «Без исполнителя», … (field or kind). */
export function noneLabel(field) {
  return NONE_LABELS[field] || 'Не указано';
}

/** Display label of a grouping value: the value itself, or noneLabel for null/NONE. */
export function valueLabel(field, value) {
  return value == null || value === '' || value === NONE ? noneLabel(field) : String(value);
}

// ─── colors ──────────────────────────────────────────────────────────────────

/** '#abc' | 'AABBCC' | '#AABBCC' | 'FFAABBCC' (ARGB) → '#AABBCC'; otherwise null. */
export function normalizeHex(c) {
  if (typeof c !== 'string') return null;
  let s = c.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((ch) => ch + ch).join('');
  else if (/^[0-9a-f]{8}$/i.test(s)) s = s.slice(2);
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  return '#' + s.toUpperCase();
}

function rgb(hex) {
  const h = normalizeHex(hex);
  if (!h) return null;
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

function toHex([r, g, b]) {
  const f = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return ('#' + f(r) + f(g) + f(b)).toUpperCase();
}

/** WCAG relative luminance (0..1). */
export function relativeLuminance(hex) {
  const c = rgb(hex);
  if (!c) return null;
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio (1..21) between two hex colors. */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  if (la === null || lb === null) return null;
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Linear mix in sRGB: t=0 → a, t=1 → b. */
export function mixHex(a, b, t) {
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return null;
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
}

const chipCache = new Map();

/**
 * Colors for a dictionary-colored pill. fg is a hue-tinted dark (or light) text color
 * with WCAG contrast ≥ 4.5 on bg; border is a slightly darker bg.
 * null/invalid → CSS variable fallbacks so the chip follows the era theme.
 */
export function chipColors(hex) {
  const bg = normalizeHex(hex);
  if (!bg) return { bg: 'var(--surface-3)', fg: 'var(--text)', border: 'var(--border)' };
  const cached = chipCache.get(bg);
  if (cached) return cached;
  const lum = relativeLuminance(bg);
  const darkFirst = lum > 0.18;
  const dark = [mixHex(bg, '#000000', 0.78), mixHex(bg, '#000000', 0.86), '#1F1F1F', '#000000'];
  const light = ['#FFFFFF', mixHex(bg, '#FFFFFF', 0.9)];
  const order = darkFirst ? [...dark, ...light] : [...light, ...dark];
  let fg = order.find((c) => contrastRatio(c, bg) >= 4.5);
  if (!fg) fg = contrastRatio('#000000', bg) >= contrastRatio('#FFFFFF', bg) ? '#000000' : '#FFFFFF';
  const border = mixHex(bg, '#000000', darkFirst ? 0.14 : 0.3);
  const res = Object.freeze({ bg, fg, border });
  if (chipCache.size > 500) chipCache.clear();
  chipCache.set(bg, res);
  return res;
}

// ─── task normalization / validation ─────────────────────────────────────────

/** Normalize a field value the same way the server does (so "" == null). */
export function normalizeField(field, value) {
  if (field === 'archived') return value === true || value === 1 || value === 'true' || value === '1';
  if (field === 'rank') {
    const n = typeof value === 'number' ? value : parseFloat(value);
    return Number.isFinite(n) ? n : null;
  }
  if (value == null) return null;
  if (typeof value !== 'string') value = String(value);
  const s = value.trim();
  if (s === '') return null;
  if (DATE_FIELDS.includes(field)) return isISODate(s.slice(0, 10)) ? s.slice(0, 10) : s;
  return s;
}

/** Client-side validation mirroring the server rules. Returns RU message or null. */
export function validateField(field, value) {
  const v = normalizeField(field, value);
  if (field === 'title' && v == null) return 'Название задачи обязательно';
  if (DATE_FIELDS.includes(field) && v != null && !isISODate(v)) return 'Дата должна быть в формате ГГГГ-ММ-ДД';
  if (field === 'rank' && v == null) return 'Порядок должен быть числом';
  if (typeof v === 'string') {
    const lim = TEXT_LIMITS[field] || DEFAULT_TEXT_LIMIT;
    if (v.length > lim) return `Слишком длинно: максимум ${lim} символов`;
  }
  return null;
}

/** Normalized copy of a {field: value} patch (unknown fields are dropped). */
export function normalizePatch(patch) {
  const out = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (EDITABLE_FIELDS.includes(k)) out[k] = normalizeField(k, v);
  }
  return out;
}

/** Equality after normalization. */
export function valuesEqual(field, a, b) {
  return normalizeField(field, a) === normalizeField(field, b);
}

// ─── flags ───────────────────────────────────────────────────────────────────

/**
 * Per-task flags, semantics of the sheet conditional formatting / «Дашборд»:
 * - overdue:  deadline < today, status not final, not archived
 * - dueSoon:  today ≤ deadline ≤ today+3 (sheet CF), not final, not archived
 * - dueWeek:  today ≤ deadline ≤ today+7 («Дедлайн ≤ 7 дн.» in «Нагрузка»), not final, not archived
 * - endBeforeStart: start & end set and end < start
 * - deadlineBeforeEnd: deadline & end set and deadline < end
 * - noStatus / noStream / noOwner: field empty
 * - noDates: no start date («Без сроков» in «Дашборд» counts empty «Начало»)
 */
export function taskFlags(task, dicts, today) {
  const tk = task && typeof task === 'object' ? task : {};
  const tn = dayNum(today == null ? todayISO() : today);
  const final = isFinalStatus(tk.status, dicts);
  const archived = !!tk.archived;
  const dl = dayNum(tk.deadline);
  const st = dayNum(tk.start_date);
  const en = dayNum(tk.end_date);
  const d = dl !== null && tn !== null ? dl - tn : null;
  const open = !final && !archived;
  return {
    overdue: open && d !== null && d < 0,
    dueSoon: open && d !== null && d >= 0 && d <= 3,
    dueWeek: open && d !== null && d >= 0 && d <= 7,
    endBeforeStart: st !== null && en !== null && en < st,
    deadlineBeforeEnd: dl !== null && en !== null && dl < en,
    noStatus: tk.status == null || tk.status === '',
    noStream: tk.stream == null || tk.stream === '',
    noOwner: tk.owner == null || tk.owner === '',
    noDates: st === null,
    final,
    archived,
  };
}

// ─── filters ─────────────────────────────────────────────────────────────────

const LIST_KEYS = ['stream', 'owner', 'status', 'type', 'priority'];

/** Default (inactive) filters. */
export function emptyFilters() {
  return {
    stream: [], owner: [], status: [], type: [], priority: [],
    q: '', archived: 'hide', overdue: false, dueWeek: false, closedWeek: false, quality: null,
  };
}

const truthy = (v) => v === true || v === 'true' || v === '1' || v === 1;

/** Fill missing keys with defaults and coerce types. */
export function normalizeFilters(f) {
  const out = emptyFilters();
  if (!f) return out;
  for (const k of LIST_KEYS) {
    const v = f[k];
    if (Array.isArray(v)) out[k] = v.filter((x) => x != null && x !== '').map(String);
    else if (typeof v === 'string' && v !== '') out[k] = [v];
  }
  out.q = typeof f.q === 'string' ? f.q : '';
  out.archived = ARCHIVED_MODES.includes(f.archived) ? f.archived : 'hide';
  out.overdue = truthy(f.overdue);
  out.dueWeek = truthy(f.dueWeek);
  out.closedWeek = truthy(f.closedWeek);
  out.quality = QUALITY_KEYS.includes(f.quality) ? f.quality : null;
  return out;
}

/** Number of active filter facets (for a badge). */
export function activeFilterCount(filters) {
  const f = normalizeFilters(filters);
  let n = 0;
  for (const k of LIST_KEYS) if (f[k].length) n++;
  if (f.q.trim()) n++;
  if (f.archived !== 'hide') n++;
  if (f.overdue) n++;
  if (f.dueWeek) n++;
  if (f.closedWeek) n++;
  if (f.quality) n++;
  return n;
}

function fold(s) {
  return String(s).toLowerCase().replace(/ё/g, 'е');
}

/** Case-insensitive (ё≡е) search over id/title/comment/progress/depends_on/jira; all words must match. */
export function matchesQuery(task, q) {
  const terms = fold(q || '').split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = fold([task.id, task.title, task.comment, task.progress, task.depends_on, task.jira]
    .filter((x) => x != null).join('\n'));
  return terms.every((t) => hay.includes(t));
}

function listMatch(list, value) {
  if (!list.length) return true;
  const v = value == null || value === '' ? NONE : value;
  return list.includes(v);
}

/**
 * «Закрыто за неделю» (stats.js kpi.closedThisWeek, the stats card's drill-down): a FINAL status whose closed_at
 * falls on a local calendar day from Monday of today's week to today.
 */
export function closedThisWeek(task, dicts, today) {
  if (!task || !task.closed_at || !isFinalStatus(task.status, dicts)) return false;
  const tn = dayNum(today == null ? todayISO() : today);
  const xn = dayNumberOfTimestamp(task.closed_at);
  if (tn === null || xn === null) return false;
  return xn <= tn && xn >= tn - weekdayOfDayNum(tn);
}

/**
 * Filter tasks (returns a new array, input order kept).
 * filters: {stream,owner,status,type,priority: string[] ('__none__' matches null; [] = any),
 *           q, archived:'hide'|'show'|'only', overdue:boolean, dueWeek:boolean, closedWeek:boolean, quality:null|QUALITY_KEY}
 * overdue / dueWeek use taskFlags (open tasks only: deadline < today / today ≤ deadline ≤ today+7);
 * closedWeek = closedThisWeek() (closed since Monday; archived ones only with archived 'show' / 'only').
 */
export function applyFilters(tasks, filters, dicts, today) {
  const f = normalizeFilters(filters);
  const t = today == null ? todayISO() : today;
  const needFlags = f.overdue || f.dueWeek || f.quality;
  const out = [];
  for (const task of tasks || []) {
    if (!task) continue;
    const arch = !!task.archived;
    if (f.archived === 'hide' && arch) continue;
    if (f.archived === 'only' && !arch) continue;
    if (!listMatch(f.stream, task.stream)) continue;
    if (!listMatch(f.owner, task.owner)) continue;
    if (!listMatch(f.status, task.status)) continue;
    if (!listMatch(f.type, task.type)) continue;
    if (!listMatch(f.priority, task.priority)) continue;
    if (f.q && !matchesQuery(task, f.q)) continue;
    if (f.closedWeek && !closedThisWeek(task, dicts, t)) continue;
    if (needFlags) {
      const fl = taskFlags(task, dicts, t);
      if (f.overdue && !fl.overdue) continue;
      if (f.dueWeek && !fl.dueWeek) continue;
      if (f.quality && !fl[QUALITY_FLAG[f.quality]]) continue;
    }
    out.push(task);
  }
  return out;
}

// ─── sorting / grouping ──────────────────────────────────────────────────────

const collator = typeof Intl !== 'undefined'
  ? new Intl.Collator('ru', { sensitivity: 'base', numeric: true })
  : null;

function textCmp(a, b) {
  return collator ? collator.compare(a, b) : (a < b ? -1 : a > b ? 1 : 0);
}

/** Numeric part of an id: 'T-07' → 7; no digits or a temp id ('tmp-…', pending create) → Infinity. */
export function taskNum(id) {
  if (typeof id === 'string' && id.startsWith('tmp-')) return Infinity;
  const m = /(\d+)/.exec(id == null ? '' : String(id));
  return m ? parseInt(m[1], 10) : Infinity;
}

export function compareIds(a, b) {
  const x = taskNum(a), y = taskNum(b);
  if (x !== y) return x < y ? -1 : 1;
  return textCmp(String(a || ''), String(b || ''));
}

function sortValue(task, key, dicts) {
  const kind = DICT_FIELD[key];
  if (kind) return dictOrder(dicts, kind, task[key]);
  switch (key) {
    case 'id': return Number.isFinite(task.num) ? task.num : taskNum(task.id); // temp ids → Infinity (last)
    case 'when': return task.deadline || null;
    case 'archived': return task.archived ? 1 : 0;
    case 'rank': case 'num': case 'version': {
      const n = Number(task[key]);
      return Number.isFinite(n) ? n : null;
    }
    default: {
      const v = task[key];
      return v == null || v === '' ? null : v;
    }
  }
}

/**
 * Sort tasks (new array, stable). Dict fields sort by dictionary order (unknown values
 * after known ones, alphabetically); nulls are LAST in both directions; ties → rank → id.
 */
export function sortTasks(tasks, opts, dicts) {
  const { key = 'rank', dir = 'asc' } = opts && typeof opts === 'object' ? opts : {};
  const k = key || 'rank';
  const sign = dir === 'desc' ? -1 : 1;
  const kind = DICT_FIELD[k];
  const decorated = (tasks || []).map((t, i) => ({ t, i, v: sortValue(t, k, dicts) }));
  decorated.sort((A, B) => {
    const a = A.v, b = B.v;
    const an = a == null || a === Infinity, bn = b == null || b === Infinity;
    if (an !== bn) return an ? 1 : -1;
    if (!an) {
      let c = 0;
      if (typeof a === 'number' && typeof b === 'number') c = a - b;
      else c = textCmp(String(a), String(b));
      if (c === 0 && kind) c = textCmp(String(A.t[k] ?? ''), String(B.t[k] ?? '')); // unknown dict values
      if (c !== 0) return c * sign;
    }
    const ra = Number(A.t.rank), rb = Number(B.t.rank);
    if (k !== 'rank' && Number.isFinite(ra) && Number.isFinite(rb) && ra !== rb) return ra - rb;
    const ic = compareIds(A.t.id, B.t.id);
    return ic !== 0 ? ic : A.i - B.i;
  });
  return decorated.map((d) => d.t);
}

/**
 * Group tasks by a dict field in dictionary order; unknown values after known ones;
 * the NONE group (null value) last. includeEmpty: also emit known values with no tasks.
 * → [{value (string or NONE), label, color, tasks}]
 */
export function groupTasks(tasks, field, dicts, { includeEmpty = false } = {}) {
  const kind = DICT_FIELD[field];
  const buckets = new Map();
  if (includeEmpty && kind) for (const it of dictItems(dicts, kind, { activeOnly: true })) buckets.set(it.value, []);
  for (const t of tasks || []) {
    const v = t[field] == null || t[field] === '' ? NONE : t[field];
    if (!buckets.has(v)) buckets.set(v, []);
    buckets.get(v).push(t);
  }
  const keys = [...buckets.keys()].sort((a, b) => {
    if (a === NONE) return 1;
    if (b === NONE) return -1;
    if (kind) {
      const c = dictOrder(dicts, kind, a) - dictOrder(dicts, kind, b);
      if (c) return c;
    }
    return textCmp(a, b);
  });
  return keys.map((value) => ({
    value,
    label: valueLabel(field, value),
    color: kind && value !== NONE ? dictColor(dicts, kind, value) : null,
    tasks: buckets.get(value),
  }));
}

// ─── URL params ↔ filters ────────────────────────────────────────────────────

function escList(v) { return String(v).replace(/\\/g, '\\\\').replace(/,/g, '\\,'); }

function splitList(s) {
  const out = [];
  let cur = '', esc = false;
  for (const ch of String(s)) {
    if (esc) { cur += ch; esc = false; } else if (ch === '\\') esc = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Only non-default filter values; lists are comma-separated (a literal comma is escaped as \,). */
export function filtersToParams(filters) {
  const f = normalizeFilters(filters);
  const p = new URLSearchParams();
  for (const k of LIST_KEYS) if (f[k].length) p.set(k, f[k].map(escList).join(','));
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.archived !== 'hide') p.set('archived', f.archived);
  if (f.overdue) p.set('overdue', '1');
  if (f.dueWeek) p.set('dueWeek', '1');
  if (f.closedWeek) p.set('closedWeek', '1');
  if (f.quality) p.set('quality', f.quality);
  return p;
}

/** URLSearchParams | query string | plain object → full filters object (unknown keys ignored). */
export function paramsToFilters(params) {
  let get;
  if (params instanceof URLSearchParams) get = (k) => params.get(k);
  else if (typeof params === 'string') {
    const p = new URLSearchParams(params.replace(/^[?#]/, ''));
    get = (k) => p.get(k);
  } else {
    const o = params || {};
    get = (k) => (o[k] === undefined ? null : o[k]);
  }
  const raw = {};
  for (const k of LIST_KEYS) {
    const v = get(k);
    if (Array.isArray(v)) raw[k] = v;
    else if (v != null && v !== '') raw[k] = splitList(v);
  }
  raw.q = get('q') || '';
  raw.archived = get('archived') || 'hide';
  raw.overdue = get('overdue');
  raw.dueWeek = get('dueWeek');
  raw.closedWeek = get('closedWeek');
  raw.quality = get('quality') || null;
  return normalizeFilters(raw);
}

// ─── misc task helpers ───────────────────────────────────────────────────────

/** Task ids referenced in «Зависит от» text (T-\d+ tokens), unique, in order. */
export function parseDeps(text) {
  if (!text) return [];
  if (typeof text === 'string' && text.indexOf('T-') < 0) return [];
  const seen = new Set();
  for (const m of String(text).matchAll(/\bT-\d+\b/g)) seen.add(m[0]);
  return [...seen];
}

/** rank for a new task appended at the end: max(rank)+1 (1 for an empty list). */
export function nextRank(tasks) {
  let m = 0;
  for (const t of tasks || []) { const r = Number(t.rank); if (Number.isFinite(r) && r > m) m = r; }
  return m + 1;
}

/** rank strictly between two neighbours (either may be null = list edge). */
export function rankBetween(before, after) {
  const a = Number.isFinite(before) ? before : null;
  const b = Number.isFinite(after) ? after : null;
  if (a === null && b === null) return 1;
  if (a === null) return b - 1;
  if (b === null) return a + 1;
  return (a + b) / 2;
}

/** Plain-text rendering of a cell (cards, tooltips, CSV-ish copy). */
export function cellText(task, key, today) {
  if (key === 'when') return whenText(task.deadline, today);
  if (key === 'archived') return task.archived ? 'Да' : '';
  if (DATE_FIELDS.includes(key)) return formatDate(task[key]);
  const v = task[key];
  return v == null ? '' : String(v);
}

/** Link target for the «Jira» field: an http(s) URL, or null for free text. */
export function jiraHref(text) {
  if (!text) return null;
  const s = String(text).trim();
  return /^https?:\/\/\S+$/i.test(s) ? s : null;
}

/** «Аида Арсланова» → «АА», «Аида» → «АИ», '' → '?'. */
export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) {
    const w = [...parts[0]];
    return (w[0] + (w[1] || '')).toUpperCase();
  }
  return ([...parts[0]][0] + [...parts[1]][0]).toUpperCase();
}
