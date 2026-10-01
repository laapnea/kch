/**
 * views/gantt-helpers.js — PURE helpers of the «Хронология» view (views/gantt.js). No DOM, no preact.
 * Node-tested by tests/js/gantt-view.test.mjs. Timeline math itself lives in core/gantt-layout.js.
 *
 *   import * as H from './gantt-helpers.js';
 *
 * Constants
 *   TL_SCALES      {day:{label:'Дни', ppd:40}, week:{label:'Недели', ppd:14}, month:{label:'Месяцы', ppd:4}}
 *   SCALE_KEYS     ['day','week','month']
 *   ROW_H, GROUP_H 40 / 40 px (CSS --tl-row)
 *   WINDOW_MIN     rows above which the grid renders only the rows near the viewport
 *   MAX_RANGE_DAYS the timeline never grows beyond this many days (gantt-layout caps at 3 × 366)
 *   UNDATED        group value of the «Без сроков» group at the bottom
 *   DEFAULT_PREFS  view options (localStorage 'kch_gantt'):
 *                  {scale, table (desktop), tableMobile, group:'none'|'stream'|'owner', color:'stream'|'status',
 *                   order:'start'|'manual', undated:boolean, undatedOpen:boolean, deps:boolean,
 *                   collapsed:{stream:[values], owner:[values]}}
 * Prefs
 *   normalizePrefs(obj) → a valid prefs object (unknown / wrong values → defaults)
 * Ranges
 *   planRange({tasks, today, viewportDays, center?}) → {from, to}   autoRange of the tasks ∪ today (or center)
 *                  ± 1.5 viewports, snapped to whole weeks, capped at MAX_RANGE_DAYS
 *   extendRange(range, side:'before'|'after', days) → {from, to} (same object when the cap is reached)
 *   includeDate(range, iso, pad=14) → {from, to} covering iso (same object when it already does)
 * Header / grid
 *   headerCells(timeline)  → [{key, x, w, label, title, isWeekend, isToday, todayAt?}]  day numbers | «3–9» weeks |
 *                  «Сен» months (todayAt 'early'|'late': where today falls in its month → the label goes to the other side)
 *   headerMonths(timeline) → [{key, x, w, label}]   month segments «Сентябрь 2026» (month scale: years)
 *   monthLines(timeline)   → [x…] month boundaries (month scale grid lines)
 *   visibleTitle(timeline, x0, x1) → «Сентябрь 2026» | «Сентябрь — октябрь 2026» | «Декабрь 2026 — январь 2027»
 *   shortDate(iso) → «30 сен»; spanText(span) → «3 окт — 10 окт 2026»; durationText(span) → «8 дней»
 *   scrollLeftFor({canvasLeft, x, stickyW, clientW, frac}) → scrollLeft that shows canvas x at `frac` of the
 *                  visible grid; visibleGrid({scrollLeft, canvasLeft, stickyW, clientW}) → {x0, x1}
 * Rows
 *   appendUndated(rows, undatedTasks, {open, rowHeight, groupHeight}) → rows + «Без сроков» group at the bottom
 *   windowRows(rows, top, bottom) → [i0, i1)   rows intersecting [top, bottom) (binary search on y)
 *   firstRowInView(rows, x0, x1) → the first task row whose bar / milestone intersects canvas-x [x0, x1) | null
 *   rowOrder(rows) → rows sorted by a STABLE key (groups first, then tasks by id) — DOM order that never moves a
 *                  node when the visual order changes (keeps focus and CSS transitions alive)
 *   colorNameFor(task, colorBy, dicts) → Notion color name of the bar ('default' for empty)
 *   labelFits(title, w) → the title fits inside a bar of width w
 * Editing
 *   previewSpan(task, mode:'move'|'start'|'end', delta) → {start, end, milestone} | null  (what the bar shows)
 *   spanGeometry(timeline, span) → {x, w, milestone}   (unclipped; milestone: x = centre of the day)
 *   dragPatch(task, mode, delta) → {field: newIso}  only CHANGED fields; {} = nothing to do
 *       milestone (deadline only) → deadline moves; move → start/end (the ones set) shift; start/end → that edge
 *       moves (clamped: a bar is ≥ 1 day) and the other edge is written when it was implicit (1-day bars)
 *   nudgePatch(task, key:'ArrowLeft'|'ArrowRight', shift) → keyboard: move ±1 day, Shift = change the end
 *   scheduleFromDay(iso, scale) → {start_date, end_date}   «click an undated row to plan it» (3 / 7 / 14 days)
 *   changedBase(base, current, patch) → [fields changed by someone else since the drag started]
 * Dependencies
 *   depLinks(rows, {rowHeight}) → [{key, from, to, d, head, y0, y1, conflict}]   elbow arrows end(dep) → start(task);
 *                  conflict: the task starts before its dependency ends — drawn as a SHORT vertical drop at the
 *                  dependency's end onto the task (never a long line back across the chart), dashed warning color
 * Warnings
 *   barWarnings(task, row) → [RU text]   Конец раньше начала / Дедлайн раньше конца / зависимость не закончена
 */
import {
  addDays, diffDays, startOfWeek, endOfWeek, startOfMonth, endOfMonth, isISODate, weekdayIndex, dictColor,
  MONTHS_RU, MONTHS_SHORT_RU, taskFlags, normalizeField, compareIds, resolveToday,
} from '../core/model.js';
import { autoRange, taskSpan, dateToX, xToDate } from '../core/gantt-layout.js';
import { notionColorName } from '../core/notion.js';
import { plural } from '../components/format.js';

export const TL_SCALES = Object.freeze({
  day: Object.freeze({ label: 'Дни', ppd: 40 }),
  week: Object.freeze({ label: 'Недели', ppd: 14 }),
  month: Object.freeze({ label: 'Месяцы', ppd: 4 }),
});
export const SCALE_KEYS = Object.freeze(['day', 'week', 'month']);
export const ROW_H = 40;
export const GROUP_H = 40;
export const WINDOW_MIN = 120;
export const MAX_RANGE_DAYS = 3 * 364; // whole weeks, below gantt-layout's 3 × 366 cap
export const UNDATED = '__undated__';
const GROUPS = ['none', 'stream', 'owner'];
const COLORS = ['stream', 'status'];
const ORDERS = ['start', 'manual'];

export const DEFAULT_PREFS = Object.freeze({
  scale: 'day', table: true, tableMobile: false, group: 'none', color: 'stream', order: 'start',
  undated: false, undatedOpen: true, deps: true, collapsed: Object.freeze({ stream: [], owner: [] }),
});

// ─── prefs ───────────────────────────────────────────────────────────────────

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const strList = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string'))].slice(0, 200) : []);

export function normalizePrefs(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const c = o.collapsed && typeof o.collapsed === 'object' ? o.collapsed : {};
  const d = DEFAULT_PREFS;
  return {
    scale: SCALE_KEYS.includes(o.scale) ? o.scale : d.scale,
    table: bool(o.table, d.table),
    tableMobile: bool(o.tableMobile, d.tableMobile),
    group: GROUPS.includes(o.group) ? o.group : d.group,
    color: COLORS.includes(o.color) ? o.color : d.color,
    order: ORDERS.includes(o.order) ? o.order : d.order,
    undated: bool(o.undated, d.undated),
    undatedOpen: bool(o.undatedOpen, d.undatedOpen),
    deps: bool(o.deps, d.deps),
    collapsed: { stream: strList(c.stream), owner: strList(c.owner) },
  };
}

// ─── ranges ──────────────────────────────────────────────────────────────────

function spanDays(r) { return diffDays(r.from, r.to) + 1; }

/** Initial / re-planned range: the tasks' auto range ∪ (center ± 1.5 viewports), whole weeks, capped. */
export function planRange({ tasks = [], today, viewportDays = 30, center = null } = {}) {
  const t0 = resolveToday(today);
  const c = isISODate(center) ? center : t0;
  const auto = autoRange(tasks, t0, { padBefore: 7, padAfter: 21 });
  const need = Math.max(28, Math.ceil((Number(viewportDays) || 30) * 1.5));
  let from = startOfWeek(addDays(c, -need));
  let to = endOfWeek(addDays(c, need));
  if (auto.from < from) from = auto.from;
  if (auto.to > to) to = auto.to;
  if (spanDays({ from, to }) > MAX_RANGE_DAYS) {
    // too long: keep MAX_RANGE_DAYS (whole weeks, Monday..Sunday) centred on the centre date
    from = startOfWeek(addDays(c, -Math.floor(MAX_RANGE_DAYS / 2)));
    to = addDays(from, MAX_RANGE_DAYS - 1);
  }
  return { from, to };
}

export function extendRange(range, side, days) {
  const n = Math.max(7, Math.ceil(Number(days) || 0));
  const room = MAX_RANGE_DAYS - spanDays(range);
  if (room < 7) return range;
  const add = Math.min(n, room);
  if (side === 'before') {
    const from = startOfWeek(addDays(range.from, -add));
    return spanDays({ from, to: range.to }) > MAX_RANGE_DAYS ? range : { from, to: range.to };
  }
  const to = endOfWeek(addDays(range.to, add));
  return spanDays({ from: range.from, to }) > MAX_RANGE_DAYS ? range : { from: range.from, to };
}

export function includeDate(range, iso, pad = 14) {
  if (!isISODate(iso) || (iso >= range.from && iso <= range.to)) return range;
  if (iso < range.from) return { from: startOfWeek(addDays(iso, -pad)), to: range.to };
  return { from: range.from, to: endOfWeek(addDays(iso, pad)) };
}

// ─── header / grid ───────────────────────────────────────────────────────────

function day(iso) { return +iso.slice(8, 10); }
function monthIdx(iso) { return +iso.slice(5, 7) - 1; }
function lower(s) { return s ? s[0].toLowerCase() + s.slice(1) : s; }

/** «30 сен» */
export function shortDate(iso) {
  return isISODate(iso) ? day(iso) + ' ' + MONTHS_SHORT_RU[monthIdx(iso)] : '';
}

export function headerCells(tl) {
  if (!tl || !tl.columns) return [];
  if (tl.scale === 'week') {
    return tl.columns.map((c) => {
      const end = addDays(c.iso, 6);
      return {
        key: c.iso, x: c.x, w: c.w, label: day(c.iso) + '–' + day(end),
        title: shortDate(c.iso) + ' — ' + shortDate(end) + ' · ' + c.sublabel, isWeekend: false, isToday: c.isToday,
      };
    });
  }
  if (tl.scale === 'month') {
    // the month of today keeps its label, on the side of the cell away from the «30 сен» bubble
    return tl.columns.map((c) => ({
      key: c.iso, x: c.x, w: c.w, label: c.label, title: MONTHS_RU[monthIdx(c.iso)] + ' ' + c.iso.slice(0, 4),
      isWeekend: false, isToday: c.isToday,
      todayAt: c.isToday && tl.todayX != null ? (tl.todayX - c.x < c.w / 2 ? 'early' : 'late') : null,
    }));
  }
  return tl.columns.map((c) => ({
    key: c.iso, x: c.x, w: c.w, label: c.label, title: c.sublabel + ', ' + shortDate(c.iso),
    isWeekend: c.isWeekend, isToday: c.isToday,
  }));
}

export function headerMonths(tl) {
  if (!tl || !isISODate(tl.from)) return [];
  const out = [];
  if (tl.scale === 'month') {
    let y = +tl.from.slice(0, 4);
    const y1 = +tl.to.slice(0, 4);
    for (; y <= y1; y++) {
      const a = y + '-01-01' < tl.from ? tl.from : y + '-01-01';
      const b = y + '-12-31' > tl.to ? tl.to : y + '-12-31';
      const x = dateToX(tl, a);
      out.push({ key: String(y), x, w: dateToX(tl, b) + tl.pxPerDay - x, label: String(y) });
    }
    return out;
  }
  let m = startOfMonth(tl.from);
  while (m <= tl.to) {
    const a = m < tl.from ? tl.from : m;
    const e = endOfMonth(m);
    const b = e > tl.to ? tl.to : e;
    const x = dateToX(tl, a);
    out.push({ key: m, x, w: dateToX(tl, b) + tl.pxPerDay - x, label: MONTHS_RU[monthIdx(m)] + ' ' + m.slice(0, 4) });
    m = addDays(e, 1);
  }
  return out;
}

export function monthLines(tl) {
  if (!tl || !isISODate(tl.from)) return [];
  const out = [];
  let m = addDays(endOfMonth(tl.from), 1);
  while (m <= tl.to) { out.push(dateToX(tl, m)); m = addDays(endOfMonth(m), 1); }
  return out;
}

export function visibleTitle(tl, x0, x1) {
  if (!tl || !isISODate(tl.from)) return '';
  const a = xToDate(tl, Math.max(0, x0));
  const b = xToDate(tl, Math.max(Math.max(0, x0), (Number(x1) || 0) - 1));
  const ya = a.slice(0, 4), yb = b.slice(0, 4);
  const ma = MONTHS_RU[monthIdx(a)], mb = MONTHS_RU[monthIdx(b)];
  if (a.slice(0, 7) === b.slice(0, 7)) return ma + ' ' + ya;
  if (ya === yb) return ma + ' — ' + lower(mb) + ' ' + ya;
  return ma + ' ' + ya + ' — ' + lower(mb) + ' ' + yb;
}

/** «3 окт — 10 окт 2026», «3 окт 2026» (one day), «28 дек 2026 — 4 янв 2027». */
export function spanText(span) {
  if (!span || !isISODate(span.start)) return '';
  const s = span.start, e = isISODate(span.end) ? span.end : span.start;
  if (s === e) return shortDate(s) + ' ' + s.slice(0, 4);
  if (s.slice(0, 4) === e.slice(0, 4)) return shortDate(s) + ' — ' + shortDate(e) + ' ' + e.slice(0, 4);
  return shortDate(s) + ' ' + s.slice(0, 4) + ' — ' + shortDate(e) + ' ' + e.slice(0, 4);
}

export function durationText(span) {
  if (!span || !isISODate(span.start)) return '';
  const n = diffDays(span.start, isISODate(span.end) ? span.end : span.start) + 1;
  return n + ' ' + plural(n, ['день', 'дня', 'дней']);
}

/** scrollLeft that puts canvas-x `x` at `frac` of the visible grid (right of the sticky table). */
export function scrollLeftFor({ canvasLeft = 0, x = 0, stickyW = 0, clientW = 0, frac = 0.25 } = {}) {
  const vis = Math.max(0, clientW - stickyW);
  return Math.max(0, Math.round(canvasLeft + x - stickyW - frac * vis));
}

/** Canvas-x range of the grid that is visible (not under the sticky table). */
export function visibleGrid({ scrollLeft = 0, canvasLeft = 0, stickyW = 0, clientW = 0 } = {}) {
  const x0 = scrollLeft + stickyW - canvasLeft;
  return { x0, x1: scrollLeft + clientW - canvasLeft };
}

// ─── rows ────────────────────────────────────────────────────────────────────

export function appendUndated(rows, undated, { open = true, rowHeight = ROW_H, groupHeight = GROUP_H } = {}) {
  const list = Array.isArray(undated) ? undated.filter(Boolean) : [];
  if (!list.length) return rows;
  const last = rows.length ? rows[rows.length - 1] : null;
  let y = last ? last.y + last.h : 0;
  const out = rows.slice();
  out.push({ type: 'group', key: 'g:' + UNDATED, value: UNDATED, label: 'Без сроков', color: null, count: list.length, collapsed: !open, undated: true, y, h: groupHeight });
  y += groupHeight;
  if (open) {
    for (const t of list) {
      out.push({ type: 'task', key: t.id, id: t.id, task: t, group: UNDATED, bar: null, deadlineX: null, outOfRange: null, deps: [], depWarn: false, undated: true, y, h: rowHeight });
      y += rowHeight;
    }
  }
  return out;
}

export function windowRows(rows, top, bottom) {
  const n = rows ? rows.length : 0;
  if (!n) return [0, 0];
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].y + rows[mid].h <= top) lo = mid + 1; else hi = mid; }
  const i0 = lo;
  lo = i0; hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].y < bottom) lo = mid + 1; else hi = mid; }
  return [i0, Math.max(i0, lo)];
}

export function firstRowInView(rows, x0, x1) {
  for (const r of rows || []) {
    if (r.type !== 'task' || !r.bar) continue;
    const a = r.bar.milestone ? r.bar.x - 8 : r.bar.x;
    const b = r.bar.milestone ? r.bar.x + 8 : r.bar.x + r.bar.w;
    if (b > x0 && a < x1) return r;
  }
  return null;
}

export function rowOrder(rows) {
  return (rows || []).slice().sort((a, b) => {
    if (a.type !== b.type) return a.type === 'group' ? -1 : 1;
    if (a.type === 'group') return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    return compareIds(a.id, b.id);
  });
}

export function colorNameFor(task, colorBy, dicts) {
  const field = colorBy === 'status' ? 'status' : 'stream';
  const v = task ? task[field] : null;
  if (v == null || v === '') return 'default';
  return notionColorName(dictColor(dicts, field, v));
}

/** A rough text width estimate (14 px UI font, Cyrillic ≈ 7.4 px/char) + 20 px padding. */
export function labelFits(title, w) {
  const n = String(title || '').length;
  return n * 7.4 + 22 <= w;
}

// ─── editing ─────────────────────────────────────────────────────────────────

export function previewSpan(task, mode, delta) {
  const span = taskSpan(task);
  if (!span) return null;
  const d = Math.round(Number(delta) || 0);
  if (span.milestone) { const x = addDays(span.start, d); return { start: x, end: x, milestone: true }; }
  if (mode === 'start') {
    let s = addDays(span.start, d);
    if (s > span.end) s = span.end;
    return { start: s, end: span.end, milestone: false };
  }
  if (mode === 'end') {
    let e = addDays(span.end, d);
    if (e < span.start) e = span.start;
    return { start: span.start, end: e, milestone: false };
  }
  return { start: addDays(span.start, d), end: addDays(span.end, d), milestone: false };
}

export function spanGeometry(tl, span) {
  if (!tl || !span) return null;
  const x0 = dateToX(tl, span.start);
  if (x0 === null) return null;
  if (span.milestone) return { x: x0 + tl.pxPerDay / 2, w: 0, milestone: true };
  const x1 = dateToX(tl, span.end) + tl.pxPerDay;
  return { x: x0, w: Math.max(tl.pxPerDay, x1 - x0), milestone: false };
}

export function dragPatch(task, mode, delta) {
  const span = taskSpan(task);
  const d = Math.round(Number(delta) || 0);
  if (!span || !d) return {};
  const out = {};
  const hasStart = isISODate(task.start_date), hasEnd = isISODate(task.end_date);
  if (span.milestone) {
    out.deadline = addDays(task.deadline, d);
  } else if (mode === 'start') {
    let s = addDays(span.start, d);
    if (s > span.end) s = span.end;
    if (s === span.start) return {};
    out.start_date = s;
    if (hasEnd || s !== span.end) out.end_date = span.end;
  } else if (mode === 'end') {
    let e = addDays(span.end, d);
    if (e < span.start) e = span.start;
    if (e === span.end) return {};
    out.end_date = e;
    if (!hasStart) out.start_date = span.start;
  } else {
    if (hasStart) out.start_date = addDays(task.start_date, d);
    if (hasEnd) out.end_date = addDays(task.end_date, d);
  }
  for (const k of Object.keys(out)) if (normalizeField(k, task[k]) === out[k]) delete out[k];
  return out;
}

export function nudgePatch(task, key, shift = false) {
  const d = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  if (!d) return {};
  const span = taskSpan(task);
  if (!span) return {};
  return dragPatch(task, shift && !span.milestone ? 'end' : 'move', d);
}

export function scheduleFromDay(iso, scale = 'day') {
  if (!isISODate(iso)) return {};
  const len = scale === 'month' ? 14 : scale === 'week' ? 7 : 3;
  return { start_date: iso, end_date: addDays(iso, len - 1) };
}

export function changedBase(base, current, patch) {
  const out = [];
  for (const k of Object.keys(patch || {})) {
    if (normalizeField(k, base ? base[k] : null) !== normalizeField(k, current ? current[k] : null)) out.push(k);
  }
  return out;
}

// ─── dependencies ────────────────────────────────────────────────────────────

export function depLinks(rows, { rowHeight = ROW_H } = {}) {
  const byId = new Map();
  for (const r of rows || []) if (r.type === 'task' && r.bar) byId.set(r.id, r);
  const out = [];
  const BAR_H = 28;
  for (const r of byId.values()) {
    if (!r.deps || !r.deps.length) continue;
    for (const depId of r.deps) {
      const src = byId.get(depId);
      if (!src || src === r) continue;
      const h = src.h || rowHeight;
      const th = r.h || rowHeight;
      const sx = src.bar.milestone ? src.bar.x + 8 : src.bar.x + src.bar.w;
      const sy = src.y + h / 2;
      const tx = r.bar.milestone ? r.bar.x - 8 : r.bar.x;
      const txEnd = r.bar.milestone ? r.bar.x + 8 : r.bar.x + r.bar.w;
      const ty = r.y + th / 2;
      const down = ty > sy;
      let d;
      let head;
      if (tx >= sx) {
        // in order: an elbow from the end of the dependency to the start of the task (routed around when close)
        if (tx - sx >= 20) d = `M${sx} ${sy}H${sx + 10}V${ty}H${tx - 2}`;
        else {
          const yb = down ? r.y : r.y + th;
          d = `M${sx} ${sy}H${sx + 10}V${yb}H${tx - 12}V${ty}H${tx - 2}`;
        }
        head = `M${tx - 7} ${ty - 4}L${tx - 1} ${ty}L${tx - 7} ${ty + 4}Z`;
      } else {
        // CONFLICT (the task starts before its dependency ends): no long line back across the chart — a short
        // vertical drop at the dependency's end onto the task (its bar edge when it spans that day, else its row
        // with a stub pointing back at it); the legend explains the orange dashes
        const half = src.bar.milestone ? 7 : BAR_H / 2;
        const sEdge = down ? sy + half : sy - half;
        if (sx < txEnd) {
          const tEdge = down ? ty - (r.bar.milestone ? 7 : BAR_H / 2) : ty + (r.bar.milestone ? 7 : BAR_H / 2);
          const tip = down ? tEdge - 1 : tEdge + 1;
          d = `M${sx} ${sEdge}V${down ? tip - 5 : tip + 5}`;
          head = down ? `M${sx - 4} ${tip - 6}L${sx} ${tip}L${sx + 4} ${tip - 6}Z` : `M${sx - 4} ${tip + 6}L${sx} ${tip}L${sx + 4} ${tip + 6}Z`;
        } else {
          d = `M${sx} ${sEdge}V${ty}H${sx - 6}`;
          head = `M${sx - 1} ${ty - 4}L${sx - 7} ${ty}L${sx - 1} ${ty + 4}Z`;
        }
      }
      out.push({
        key: depId + '>' + r.id, from: depId, to: r.id, d, conflict: tx < sx, head,
        y0: Math.min(sy, ty, r.y), y1: Math.max(sy, ty, r.y + th),
      });
    }
  }
  return out;
}

// ─── warnings ────────────────────────────────────────────────────────────────

export function barWarnings(task, row = null, dicts = null, today = null) {
  if (!task) return [];
  const f = taskFlags(task, dicts, today || undefined);
  const out = [];
  if (f.endBeforeStart) out.push('Конец раньше начала');
  if (f.deadlineBeforeEnd) out.push('Дедлайн раньше конца');
  if (row && row.depWarn) out.push('Начинается раньше, чем закончатся задачи из «Зависит от»');
  return out;
}

export { taskSpan, weekdayIndex };
