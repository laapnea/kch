/**
 * gantt-layout.js — PURE timeline math for the Gantt view (SPEC §9). No DOM, no preact.
 *
 * Positions are in px along a linear day axis: x(date) = diffDays(from, date) * pxPerDay,
 * whatever the scale (the scale only changes the header columns and the default pxPerDay).
 * A date occupies [x, x + pxPerDay). Bars are inclusive of both start and end day.
 *
 * ── Public API ──────────────────────────────────────────────────────────────
 * GANTT_SCALES = {day:{label:'День',pxPerDay:32}, week:{label:'Неделя',pxPerDay:12}, month:{label:'Месяц',pxPerDay:4}}
 * ROW_HEIGHT = 36, GROUP_HEIGHT = 32  (defaults for layoutBars y/h)
 *
 * buildTimeline({from, to, scale='day', today?, pxPerDay?}) → {
 *   from, to (snapped: day → as is; week → Monday..Sunday; month → 1st..last day),
 *   scale, pxPerDay, days (inclusive count), width (= days * pxPerDay),
 *   columns: [{iso, label, sublabel, isWeekend, isToday, monthLabel?, x, w, days}],
 *     day:   one per day; label '3', sublabel 'пн'; monthLabel «Август 2026» on the 1st column and each 1st of month
 *     week:  one per Monday; label '03.08', sublabel 'нед 32' (ISO week); monthLabel when the month changes
 *     month: one per month; label 'Авг', sublabel '2026'; monthLabel = year on the first column and each January
 *   weekends: [{x, w}] merged Sat–Sun bands (day and week scales; [] for month)
 *   todayX: center x of today, or null if today is outside [from, to]
 * }
 * dateToX(timeline, iso) → px of the START of that day (may be <0 or >width outside the range; null if invalid)
 * xToDate(timeline, x)   → iso of the day under x (clamped to [from, to])
 * autoRange(tasks, today?, {padBefore=7, padAfter=14, maxPast=365, maxFuture=365, minDays=28}) → {from, to}
 *   Range over start/end/deadline of the given tasks and today, padded, snapped to whole weeks, clamped.
 * taskSpan(task) → {start, end, milestone} | null
 *   start+end → bar start..end (if end < start: 1-day bar at start, invalid:true);
 *   only start → 1-day bar; only end → 1-day bar at end; only deadline → milestone; nothing → null.
 * layoutBars(tasks, timeline, {groupBy='none', dicts, collapsed=[], includeUndated=false,
 *                               order='start', allTasks?, rowHeight=36, groupHeight=32}) → rows:
 *   {type:'group', key:'g:<value>', value, label, color, count, collapsed, y, h}
 *   {type:'task', key:task.id, id, task, group, y, h,
 *    bar: {x, w, milestone, start, end, color, clippedLeft, clippedRight, invalid} | null,
 *    deadlineX: number|null (center of the deadline day; for a milestone = its x),
 *    outOfRange: null|'before'|'after',   (dated task entirely outside the timeline)
 *    deps: ['T-1',…], depWarn: boolean}    (sheet «⚠»: start < max(end of dependencies))
 *   Groups follow dictionary order, NONE last; empty groups are omitted.
 *   order:'start' sorts rows by (start|end|deadline) then rank; 'input' keeps the given order.
 * rowsHeight(rows) → total px height.
 */

import {
  addDays, diffDays, startOfWeek, endOfWeek, startOfMonth, endOfMonth, weekdayIndex,
  formatDate, MONTHS_RU, MONTHS_SHORT_NOM_RU, WEEKDAYS_SHORT_RU, isISODate, minISO, maxISO,
  groupTasks, parseDeps, dictColor, compareISO, dayNumber, resolveToday, NONE,
} from './model.js';

export const GANTT_SCALES = Object.freeze({
  day: Object.freeze({ label: 'День', pxPerDay: 32 }),
  week: Object.freeze({ label: 'Неделя', pxPerDay: 12 }),
  month: Object.freeze({ label: 'Месяц', pxPerDay: 4 }),
});

export const ROW_HEIGHT = 36;
export const GROUP_HEIGHT = 32;
const MAX_DAYS = 3 * 366; // hard cap so a bogus date cannot create a giant DOM

function capitalize(s) { return s ? s[0].toUpperCase() + s.slice(1) : s; }

/** ISO-8601 week number of a date. */
function isoWeek(iso) {
  const thursday = addDays(iso, 3 - weekdayIndex(iso));
  const jan1 = thursday.slice(0, 4) + '-01-01';
  return Math.floor(diffDays(jan1, thursday) / 7) + 1;
}

/** Build header columns and scale for [from, to]. */
export function buildTimeline({ from, to, scale = 'day', today, pxPerDay } = {}) {
  const sc = Object.prototype.hasOwnProperty.call(GANTT_SCALES, scale) ? scale : 'day';
  const t0 = resolveToday(today);
  let a = isISODate(from) ? from : null;
  let b = isISODate(to) ? to : null;
  if (!a && !b) { a = startOfWeek(t0); b = addDays(a, 27); }
  else if (!a) a = addDays(b, -27);
  else if (!b) b = addDays(a, 27);
  if (a > b) [a, b] = [b, a];
  if (sc === 'week') { a = startOfWeek(a); b = endOfWeek(b); }
  if (sc === 'month') { a = startOfMonth(a); b = endOfMonth(b); }
  if (diffDays(a, b) + 1 > MAX_DAYS) b = addDays(a, MAX_DAYS - 1);
  if (sc === 'week') b = endOfWeek(b);
  if (sc === 'month') b = endOfMonth(b);

  const ppd = Number.isFinite(pxPerDay) && pxPerDay > 0 ? pxPerDay : GANTT_SCALES[sc].pxPerDay;
  const days = diffDays(a, b) + 1;
  const columns = [];

  if (sc === 'day') {
    let prevMonth = null;
    for (let i = 0; i < days; i++) {
      const iso = addDays(a, i);
      const wd = weekdayIndex(iso);
      const col = {
        iso, label: String(+iso.slice(8, 10)), sublabel: WEEKDAYS_SHORT_RU[wd],
        isWeekend: wd >= 5, isToday: iso === t0, x: i * ppd, w: ppd, days: 1,
      };
      const m = iso.slice(0, 7);
      if (m !== prevMonth) {
        col.monthLabel = MONTHS_RU[+iso.slice(5, 7) - 1] + ' ' + iso.slice(0, 4);
        prevMonth = m;
      }
      columns.push(col);
    }
  } else if (sc === 'week') {
    let prevMonth = null;
    for (let i = 0; i < days; i += 7) {
      const iso = addDays(a, i);
      const end = addDays(iso, 6);
      const col = {
        iso, label: formatDate(iso), sublabel: 'нед ' + isoWeek(iso),
        isWeekend: false, isToday: t0 >= iso && t0 <= end, x: i * ppd, w: 7 * ppd, days: 7,
      };
      const m = iso.slice(0, 7);
      if (m !== prevMonth) {
        col.monthLabel = MONTHS_RU[+iso.slice(5, 7) - 1] + ' ' + iso.slice(0, 4);
        prevMonth = m;
      }
      columns.push(col);
    }
  } else {
    let iso = a;
    let prevYear = null;
    while (iso <= b) {
      const end = endOfMonth(iso);
      const n = diffDays(iso, end) + 1;
      const col = {
        iso, label: capitalize(MONTHS_SHORT_NOM_RU[+iso.slice(5, 7) - 1]), sublabel: iso.slice(0, 4),
        isWeekend: false, isToday: t0 >= iso && t0 <= end, x: diffDays(a, iso) * ppd, w: n * ppd, days: n,
      };
      if (iso.slice(0, 4) !== prevYear) { col.monthLabel = iso.slice(0, 4); prevYear = iso.slice(0, 4); }
      columns.push(col);
      iso = addDays(end, 1);
    }
  }

  const weekends = [];
  if (sc !== 'month') {
    // first Saturday on/after `a` (or Sunday if a is a Sunday)
    const wd = weekdayIndex(a);
    let i = wd === 6 ? -1 : 5 - wd;
    for (; i < days; i += 7) {
      const s = Math.max(0, i), e = Math.min(days, i + 2);
      if (e > s) weekends.push({ x: s * ppd, w: (e - s) * ppd });
    }
  }

  const td = diffDays(a, t0);
  const todayX = td >= 0 && td < days ? td * ppd + ppd / 2 : null;

  return { from: a, to: b, scale: sc, pxPerDay: ppd, days, width: days * ppd, columns, weekends, todayX, today: t0 };
}

/** px of the start of `iso` on the timeline (can be outside [0, width]); null for invalid dates. */
export function dateToX(timeline, iso) {
  const d = diffDays(timeline.from, iso);
  return d === null ? null : d * timeline.pxPerDay;
}

/** Fast x of an epoch-day number (see model.dayNumber) given the timeline's own day number. */
function xOfDay(dayN, fromN, ppd) {
  return (dayN - fromN) * ppd;
}

/** Day under x, clamped to the timeline range. */
export function xToDate(timeline, x) {
  const n = Math.floor((Number(x) || 0) / timeline.pxPerDay);
  const clamped = Math.max(0, Math.min(timeline.days - 1, n));
  return addDays(timeline.from, clamped);
}

/** Sensible visible range for a set of tasks (always includes today). */
export function autoRange(tasks, today, {
  padBefore = 7, padAfter = 14, maxPast = 365, maxFuture = 365, minDays = 28,
} = {}) {
  const t0 = resolveToday(today);
  const dates = [];
  for (const t of tasks || []) {
    if (!t) continue;
    for (const k of ['start_date', 'end_date', 'deadline']) if (isISODate(t[k])) dates.push(t[k]);
  }
  let lo = minISO(dates, t0);
  let hi = maxISO(dates, t0);
  lo = addDays(lo, -padBefore);
  hi = addDays(hi, padAfter);
  const minLo = addDays(t0, -maxPast), maxHi = addDays(t0, maxFuture);
  if (lo < minLo) lo = minLo;
  if (hi > maxHi) hi = maxHi;
  if (diffDays(lo, hi) + 1 < minDays) hi = addDays(lo, minDays - 1);
  return { from: startOfWeek(lo), to: endOfWeek(hi) };
}

/** Date span of a task, see module header. */
export function taskSpan(task) {
  if (!task || typeof task !== 'object') return null;
  const s = isISODate(task.start_date) ? task.start_date : null;
  const e = isISODate(task.end_date) ? task.end_date : null;
  const d = isISODate(task.deadline) ? task.deadline : null;
  if (s && e) {
    if (e < s) return { start: s, end: s, milestone: false, invalid: true };
    return { start: s, end: e, milestone: false, invalid: false };
  }
  if (s) return { start: s, end: s, milestone: false, invalid: false };
  if (e) return { start: e, end: e, milestone: false, invalid: false };
  if (d) return { start: d, end: d, milestone: true, invalid: false };
  return null;
}

/** Rows (groups + tasks) with bar geometry, see module header. O(n log n); every task's span is computed once. */
export function layoutBars(tasks, timeline, {
  groupBy = 'none', dicts, collapsed = [], includeUndated = false, order = 'start',
  allTasks, rowHeight = ROW_HEIGHT, groupHeight = GROUP_HEIGHT,
} = {}) {
  if (!timeline || typeof timeline !== 'object') return [];
  const ppd = timeline.pxPerDay;
  const width = timeline.width;
  const fromN = dayNumber(timeline.from);
  if (fromN === null || !(ppd > 0)) return [];
  const collapsedSet = new Set(collapsed instanceof Set ? [...collapsed] : Array.isArray(collapsed) ? collapsed : []);
  const src = Array.isArray(tasks) ? tasks : [];
  const lookup = new Map();
  for (const t of Array.isArray(allTasks) ? allTasks : src) if (t && typeof t === 'object') lookup.set(t.id, t);

  const spans = new Map(); // task → span|null (computed once)
  let entries = [];
  for (let i = 0; i < src.length; i++) {
    const t = src[i];
    if (!t || typeof t !== 'object') continue;
    const span = taskSpan(t);
    if (!span && !includeUndated) continue;
    spans.set(t, span);
    entries.push({ t, i, k: span ? span.start : null });
  }
  if (order === 'start') {
    entries.sort((A, B) => compareISO(A.k, B.k) || (Number(A.t.rank) - Number(B.t.rank)) || A.i - B.i);
  }
  const list = entries.map((e) => e.t);
  entries = null;

  const taskRow = (t, group) => {
    const span = spans.get(t);
    let bar = null, outOfRange = null;
    if (span) {
      const x0 = xOfDay(dayNumber(span.start), fromN, ppd);
      const x1 = xOfDay(dayNumber(span.end), fromN, ppd) + ppd; // inclusive end
      if (span.milestone) {
        const cx = x0 + ppd / 2;
        if (x0 < 0) outOfRange = 'before';
        else if (x0 >= width) outOfRange = 'after';
        else bar = { x: cx, w: 0, milestone: true, start: span.start, end: span.end, color: null, clippedLeft: false, clippedRight: false, invalid: false };
      } else if (x1 <= 0) outOfRange = 'before';
      else if (x0 >= width) outOfRange = 'after';
      else {
        const cx0 = Math.max(0, x0), cx1 = Math.min(width, x1);
        bar = {
          x: cx0, w: cx1 - cx0, milestone: false, start: span.start, end: span.end, color: null,
          clippedLeft: x0 < 0, clippedRight: x1 > width, invalid: !!span.invalid,
        };
      }
      if (bar) bar.color = dictColor(dicts, 'status', t.status);
    }
    let deadlineX = null;
    const dn = isISODate(t.deadline) ? dayNumber(t.deadline) : null;
    if (dn !== null) {
      const dx = xOfDay(dn, fromN, ppd);
      if (dx >= 0 && dx < width) deadlineX = dx + ppd / 2;
    }
    const deps = parseDeps(t.depends_on);
    let depWarn = false;
    if (deps.length && isISODate(t.start_date)) {
      let maxEnd = null;
      for (const id of deps) {
        const dt = lookup.get(id);
        if (dt && isISODate(dt.end_date) && (maxEnd === null || dt.end_date > maxEnd)) maxEnd = dt.end_date;
      }
      depWarn = maxEnd !== null && t.start_date < maxEnd;
    }
    return { type: 'task', key: t.id, id: t.id, task: t, group, bar, deadlineX, outOfRange, deps, depWarn, y: 0, h: rowHeight };
  };

  const rows = [];
  if (groupBy === 'stream' || groupBy === 'owner') {
    for (const g of groupTasks(list, groupBy, dicts)) {
      if (!g.tasks.length) continue;
      const key = 'g:' + g.value;
      const isCollapsed = collapsedSet.has(g.value) || collapsedSet.has(key);
      rows.push({ type: 'group', key, value: g.value, label: g.label, color: g.color, count: g.tasks.length, collapsed: isCollapsed, y: 0, h: groupHeight });
      if (!isCollapsed) for (const t of g.tasks) rows.push(taskRow(t, g.value));
    }
  } else {
    for (const t of list) rows.push(taskRow(t, null));
  }
  let y = 0;
  for (const r of rows) { r.y = y; y += r.h; }
  return rows;
}

/** Total height of laid-out rows. */
export function rowsHeight(rows) {
  if (!rows || !rows.length) return 0;
  const last = rows[rows.length - 1];
  return last.y + last.h;
}

export { NONE };
