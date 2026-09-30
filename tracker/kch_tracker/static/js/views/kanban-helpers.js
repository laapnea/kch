/**
 * views/kanban-helpers.js — PURE layout / move helpers of the Notion board («Задачи · Доска», views/kanban.js).
 * No DOM, no preact: node-tested by tests/js/kanban.test.mjs.
 *
 *   import { buildBoard, dropPatch, reorderPatch, adjacentColumn, latestByUpdated, byRank, cellKey,
 *            normalizePrefs, SUBGROUPS, SUB_LABELS, FINAL_LIMIT, PAGE_SIZE } from './kanban-helpers.js';
 *
 * Board model (NOTION.md §3 «Доска»; SPEC: «Канбан» of the sheet):
 *   columns = ACTIVE statuses in dictionary order (also when empty, unless hideEmpty), then any other status
 *             value that tasks use (inactive / unknown, dict order then alphabetical), then «Без статуса» (NONE)
 *             only when some task has no status. Columns listed in prefs.hidden go to `hiddenColumns`
 *             (Notion «Скрытые группы»).
 *   lanes   = sub-groups (Notion «Подгруппы»): sub 'none' → one lane (value null); 'owner' | 'stream' →
 *             one lane per value that has tasks, dictionary order, NONE («Без исполнителя» / «Без стрима») last.
 *   cells   = lane × column; cards ordered by rank (then id). A FINAL column (Done / Cancelled) shows only the
 *             latest FINAL_LIMIT (30) cards by updated_at (still displayed in rank order) until «Показать все»;
 *             other columns render PAGE_SIZE (50) cards per step («Показать ещё»), which keeps big boards light.
 *
 * buildBoard(tasks, dicts, {sub, hidden, hideEmpty, expanded, finalLimit, pageSize}) → {
 *     columns:       [{value, label, color (dict hex|null), final, total}]      visible columns, left → right
 *     hiddenColumns: [{value, label, color, final, total}]
 *     lanes:         [{value, label, total, cells: {[colValue]: {tasks (shown), total, more, mode:'final'|'page',
 *                      nextHidden (first rank-ordered card after the shown ones in a 'page' cell, else null)}}}]
 *     order:         task ids in display order (lane → column → card), for the side peek ‹ ›
 *     total:         number of tasks on the board }
 *   expanded: {[cellKey(lane, col)]: true (final: show all) | number (page: cards to show)}
 * cellKey(lane, col) → string key of a cell (lane null for the single-lane board)
 * dropPatch(task, {col, lane, index, list, nextHidden}, sub) → {status?, owner?|stream?, rank?}
 *     The fields a drop changes (empty object = nothing to do). list = the target cell's shown cards WITHOUT
 *     the dragged one, index = insertion index in it. rank changes only if the card does not already sort
 *     between its new neighbours (a drop into an empty cell or back into its slot keeps the rank).
 *     NONE (the «Без …» column / lane) → null.
 * reorderPatch(list, taskId, dir) → {rank} | null     keyboard Alt+↑/↓ inside a cell (list = shown cards)
 * adjacentColumn(columns, value, dir) → column value | undefined   (←/→ on a focused card)
 * latestByUpdated(tasks, limit) → the `limit` most recently updated tasks, in rank order
 * byRank(a, b) — comparator: rank, then id (T-2 < T-10)
 * normalizePrefs(obj) → {sub:'none'|'owner'|'stream', hidden:string[], hideEmpty:boolean}  (localStorage prefs)
 * priorityLabel('1 - Высокий') → 'Высокий' (the sheet's «N - » ordering prefix dropped on cards)
 * groupLabel(field, value) → value or «Без статуса» / «Без исполнителя» / … for null / NONE
 */
import { NONE, groupTasks, noneLabel, isFinalStatus, rankBetween, compareIds, normalizeField } from '../core/model.js';

export const FINAL_LIMIT = 30;
export const PAGE_SIZE = 50;
export const SUBGROUPS = Object.freeze(['none', 'owner', 'stream']);
export const SUB_LABELS = Object.freeze({ none: 'Нет', owner: 'Ответственный', stream: 'Стрим' });
const LANE_FIELD = Object.freeze({ owner: 'owner', stream: 'stream' });

// ─── ordering ────────────────────────────────────────────────────────────────

function rankOf(t) {
  const r = Number(t && t.rank);
  return Number.isFinite(r) ? r : Infinity;
}

export function byRank(a, b) {
  const x = rankOf(a), y = rankOf(b);
  if (x !== y) return x < y ? -1 : 1;
  return compareIds(a.id, b.id);
}

function updatedMs(t) {
  const n = Date.parse(t && t.updated_at);
  return Number.isFinite(n) ? n : 0;
}

/** The `limit` most recently updated tasks (ties: higher id first), returned in rank order. */
export function latestByUpdated(tasks, limit = FINAL_LIMIT) {
  const list = tasks || [];
  if (list.length <= limit) return list.slice().sort(byRank);
  const latest = list.map((t) => ({ t, u: updatedMs(t) }))
    .sort((a, b) => (b.u - a.u) || -compareIds(a.t.id, b.t.id))
    .slice(0, Math.max(0, limit))
    .map((d) => d.t);
  return latest.sort(byRank);
}

// ─── prefs ───────────────────────────────────────────────────────────────────

export function normalizePrefs(o) {
  const p = o && typeof o === 'object' ? o : {};
  const hidden = Array.isArray(p.hidden) ? [...new Set(p.hidden.filter((v) => typeof v === 'string' && v !== ''))] : [];
  return {
    sub: SUBGROUPS.includes(p.sub) ? p.sub : 'none',
    hidden,
    hideEmpty: p.hideEmpty === true,
  };
}

// ─── layout ──────────────────────────────────────────────────────────────────

export function cellKey(lane, col) {
  return (lane == null ? '' : String(lane)) + '\u0001' + String(col);
}

function statusValue(t) {
  const v = t && t.status;
  return v == null || v === '' ? NONE : v;
}

function laneValue(t, field) {
  const v = t && t[field];
  return v == null || v === '' ? NONE : v;
}

function fillCell(list, final, key, { expanded, finalLimit, pageSize }) {
  const sorted = list.slice().sort(byRank);
  const total = sorted.length;
  const ex = expanded ? expanded[key] : undefined;
  if (final) {
    const all = ex === true || total <= finalLimit;
    const tasks = all ? sorted : latestByUpdated(sorted, finalLimit);
    return { tasks, total, more: total - tasks.length, mode: 'final', nextHidden: null };
  }
  const n = Number.isFinite(ex) && ex > pageSize ? ex : pageSize;
  const tasks = total > n ? sorted.slice(0, n) : sorted;
  return { tasks, total, more: total - tasks.length, mode: 'page', nextHidden: total > n ? sorted[n] : null };
}

export function buildBoard(tasks, dicts, {
  sub = 'none', hidden = [], hideEmpty = false, expanded = {}, finalLimit = FINAL_LIMIT, pageSize = PAGE_SIZE,
} = {}) {
  const list = (tasks || []).filter(Boolean);
  const groups = groupTasks(list, 'status', dicts, { includeEmpty: true });
  const hiddenSet = new Set(hidden || []);
  const all = groups
    .filter((g) => g.value !== NONE || g.tasks.length)          // «Без статуса» only when non-empty
    .map((g) => ({
      value: g.value,
      label: g.label,
      color: g.color,
      final: g.value !== NONE && isFinalStatus(g.value, dicts),
      total: g.tasks.length,
    }));
  const columns = all.filter((c) => !hiddenSet.has(c.value) && !(hideEmpty && c.total === 0));
  const hiddenColumns = all.filter((c) => hiddenSet.has(c.value));
  const colSet = new Set(columns.map((c) => c.value));
  const finalOf = new Map(all.map((c) => [c.value, c.final]));

  const field = LANE_FIELD[sub] || null;
  const laneDefs = field
    ? groupTasks(list, field, dicts).map((g) => ({ value: g.value, label: g.label, tasks: g.tasks }))
    : [{ value: null, label: '', tasks: list }];

  const opts = { expanded, finalLimit, pageSize };
  const order = [];
  const lanes = laneDefs.map((ld) => {
    const byCol = new Map(columns.map((c) => [c.value, []]));
    for (const t of ld.tasks) {
      const s = statusValue(t);
      if (colSet.has(s)) byCol.get(s).push(t);
    }
    const cells = {};
    for (const c of columns) {
      const cell = fillCell(byCol.get(c.value), finalOf.get(c.value), cellKey(ld.value, c.value), opts);
      cells[c.value] = cell;
    }
    return { value: ld.value, label: field ? ld.label : '', total: ld.tasks.length, cells };
  });
  for (const ln of lanes) for (const c of columns) for (const t of ln.cells[c.value].tasks) order.push(t.id);
  return { columns, hiddenColumns, lanes, order, total: list.length };
}

// ─── moves ───────────────────────────────────────────────────────────────────

function fromNone(v) {
  return v == null || v === NONE ? null : v;
}

export function dropPatch(task, target, sub = 'none') {
  const patch = {};
  if (!task || !target) return patch;
  const to = fromNone(target.col);
  if (target.col !== undefined && normalizeField('status', task.status) !== to) patch.status = to;
  const field = LANE_FIELD[sub];
  if (field && target.lane !== undefined && target.lane !== null) {
    const lv = fromNone(target.lane);
    if (normalizeField(field, task[field]) !== lv) patch[field] = lv;
  }
  const list = (target.list || []).filter((t) => t && t.id !== task.id);
  const index = Math.max(0, Math.min(Number.isFinite(target.index) ? target.index : list.length, list.length));
  const prev = index > 0 ? list[index - 1] : null;
  const next = index < list.length ? list[index] : (target.nextHidden && target.nextHidden.id !== task.id ? target.nextHidden : null);
  const r = rankOf(task);
  const fits = (!prev || byRank(prev, task) < 0) && (!next || byRank(task, next) < 0);
  if (!fits) {
    const pr = prev ? rankOf(prev) : null;
    const nr = next ? rankOf(next) : null;
    const nv = rankBetween(Number.isFinite(pr) ? pr : null, Number.isFinite(nr) ? nr : null);
    if (Number.isFinite(nv) && nv !== r) patch.rank = nv;
  }
  return patch;
}

export function reorderPatch(list, taskId, dir) {
  const arr = (list || []).filter(Boolean);
  const i = arr.findIndex((t) => t.id === taskId);
  if (i < 0 || !dir) return null;
  const j = i + (dir < 0 ? -1 : 1);
  if (j < 0 || j >= arr.length) return null;
  const task = arr[i];
  const rest = arr.filter((t) => t.id !== taskId);
  const p = dropPatch(task, { index: j, list: rest }, 'none');
  return Number.isFinite(p.rank) ? { rank: p.rank } : null;
}

export function adjacentColumn(columns, value, dir) {
  const cols = columns || [];
  const i = cols.findIndex((c) => (c && typeof c === 'object' ? c.value : c) === value);
  if (i < 0) return undefined;
  const j = i + (dir < 0 ? -1 : 1);
  if (j < 0 || j >= cols.length) return undefined;
  const c = cols[j];
  return c && typeof c === 'object' ? c.value : c;
}

/** «Без статуса» / «Без исполнителя» … label of a lane or column value. */
export function groupLabel(field, value) {
  return value == null || value === NONE ? noneLabel(field) : String(value);
}

/** Card label of a priority: the sheet's ordering prefix («1 - », «2. ») is dropped. */
export function priorityLabel(value) {
  if (value == null) return '';
  const s = String(value).trim();
  const m = /^\d+\s*[-–—.)]\s*(.+)$/.exec(s);
  return m ? m[1] : s;
}
