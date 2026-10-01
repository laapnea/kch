/**
 * stats.js — PURE statistics for the «Статистика» view (SPEC §9). No DOM, no preact.
 *
 * Semantics follow the sheet «Дашборд» / «Нагрузка» formulas (and xlsx_io «Статистика»):
 * - every count EXCLUDES archived tasks unless {includeArchived:true};
 * - «Без статуса» / «Без стрима» / «Без исполнителя» are explicit rows (value NONE = '__none__');
 * - «Активных» = всего − выполнено, where «выполнено» = status is FINAL (dict final=true,
 *   Done/Cancelled by default);
 * - «Просрочено» = deadline < today and not final; «Дедлайн ≤ 7 дн.» = today ≤ deadline ≤ today+7, not final;
 * - «Без сроков» = empty «Начало» (start_date), exactly like the sheet;
 * - «Дедлайн раньше конца» / «Конец раньше начала» need both dates set;
 * - «В архиве» counts ALL archived tasks (independent of includeArchived).
 * The weekly flow chart is about history, so it counts archived tasks too (archiving a finished task must not
 * erase throughput); kpi.closedThisWeek / createdThisWeek follow the page scope like every other card (archived
 * only with includeArchived) — «Закрыто за неделю» equals its drill-down, model.applyFilters({closedWeek}).
 *
 * ── Public API ──────────────────────────────────────────────────────────────
 * computeStats(tasks, dicts, today?, {includeArchived=false, weeks=12}) → {
 *   total, active, done, archivedTotal,
 *   byStatus:   [{value, label, count, color, final}]   (dict order, unknown values, then NONE «Без статуса»; Σcount = total)
 *   byType, byPriority, byStream: same shape (NONE row last, only if count > 0 for these three)
 *   streamStatus: {streams:[value…, NONE?], statuses:[value…, NONE], matrix:{[stream]:{[status]:n}},
 *                  rowTotals:{[stream]:n}, totals:{[status]:n}, total:n}
 *                  (streams = used streams in dict order, NONE last if any task has no stream;
 *                   statuses = all dict statuses + used unknown ones + NONE)
 *   workload:   [{person, label, total, active, noStatus, overdue, dueWeek, done, byStatus:{[status|NONE]:n}, load}]
 *               (active persons in dict order + unknown/inactive owners that have tasks + NONE «Без исполнителя» row;
 *                load = active / max(active) ∈ [0,1], like the «Загрузка» bar)
 *   quality:    {noStatus, noStream, noOwner, noDates, deadlineBeforeEnd, endBeforeStart, archived}
 *   kpi:        {inProgress, blocked, review, overdue, dueWeek, dueSoon, closedThisWeek, createdThisWeek}
 *   weekly:     [{week:'YYYY-MM-DD' (Monday), created, closed}]  oldest → newest, `weeks` entries, current week last
 *   lists:      {overdue:[task…] (by deadline asc), dueWeek:[task…] (by deadline asc)}
 * }
 * countBy(tasks, field, dicts, {withNone=true, includeEmpty=true}) → [{value,label,count,color,final?}]
 * STAT_LABELS: RU labels for the quality/kpi keys.
 */

import {
  NONE, DICT_FIELD, dictItems, dictColor, isFinalStatus, statusRole, taskFlags, noneLabel,
  startOfWeek, addDays, compareISO, valueLabel, resolveToday, dayNumber, dayNumberOfTimestamp,
} from './model.js';

// Plain objects used as maps keyed by dictionary values. Keys are created with defineProperty,
// so even a value named '__proto__' becomes an ordinary own property (reads/writes then work).
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function setKey(obj, k, v) {
  if (k === '__proto__') Object.defineProperty(obj, k, { value: v, writable: true, enumerable: true, configurable: true });
  else obj[k] = v;
  return v;
}

function incKey(obj, k) {
  if (hasOwn(obj, k)) obj[k] += 1;
  else setKey(obj, k, 1);
}

export const STAT_LABELS = Object.freeze({
  total: 'Всего задач',
  active: 'Активных',
  done: 'Выполнено',
  noStatus: 'Без статуса',
  noStream: 'Без стрима',
  noOwner: 'Без ответственного',
  noDates: 'Без сроков',
  deadlineBeforeEnd: 'Дедлайн раньше конца',
  endBeforeStart: 'Конец раньше начала',
  archived: 'В архиве',
  inProgress: 'В работе',
  blocked: 'Заблокировано',
  review: 'На ревью',
  overdue: 'Просрочено',
  dueWeek: 'Дедлайн ≤ 7 дн.',
  dueSoon: 'Дедлайн ≤ 3 дн.',
  closedThisWeek: 'Закрыто за неделю',
  createdThisWeek: 'Создано за неделю',
});

function keyOf(v) {
  return v == null || v === '' ? NONE : v;
}

/**
 * Counts per value of a dict field. Order: dictionary order (all items when includeEmpty,
 * otherwise only used ones), then unknown used values (alphabetical), then NONE (if withNone
 * and — unless includeEmpty — count > 0).
 */
export function countBy(tasks, field, dicts, { withNone = true, includeEmpty = true } = {}) {
  const kind = DICT_FIELD[field];
  const counts = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || typeof t !== 'object') continue;
    const k = keyOf(t[field]);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const out = [];
  const seen = new Set();
  if (kind) {
    for (const it of dictItems(dicts, kind)) {
      seen.add(it.value);
      const c = counts.get(it.value) || 0;
      if (c || (includeEmpty && it.active !== false)) {
        const row = { value: it.value, label: it.value, count: c, color: dictColor(dicts, kind, it.value) };
        if (kind === 'status') row.final = !!it.final;
        out.push(row);
      }
    }
  }
  const unknown = [...counts.keys()].filter((k) => k !== NONE && !seen.has(k))
    .sort((a, b) => String(a).localeCompare(String(b), 'ru'));
  for (const v of unknown) {
    const row = { value: v, label: v, count: counts.get(v), color: null };
    if (kind === 'status') row.final = isFinalStatus(v, dicts);
    out.push(row);
  }
  const none = counts.get(NONE) || 0;
  if (withNone && (none || includeEmpty)) {
    const row = { value: NONE, label: noneLabel(field), count: none, color: null };
    if (kind === 'status') row.final = false;
    out.push(row);
  }
  return out;
}

/** Full statistics object (see the module header). */
export function computeStats(tasks, dicts, today, opts) {
  const { includeArchived = false, weeks = 12 } = opts && typeof opts === 'object' ? opts : {};
  const t0 = resolveToday(today);
  const all = Array.isArray(tasks) ? tasks.filter((t) => t && typeof t === 'object') : [];
  const live = includeArchived ? all : all.filter((t) => !t.archived);

  // flags computed once per task
  const flags = new Map();
  for (const t of all) flags.set(t, taskFlags(t, dicts, t0));
  // For counting "overdue/dueWeek" of archived tasks when includeArchived: taskFlags suppresses
  // them for archived tasks (an archived task is not actionable) — consistent with the table.

  const doneCount = live.filter((t) => flags.get(t).final).length;

  // ── by status / type / priority / stream
  const byStatus = countBy(live, 'status', dicts, { withNone: true, includeEmpty: true });
  const byType = countBy(live, 'type', dicts, { includeEmpty: false });
  const byPriority = countBy(live, 'priority', dicts, { includeEmpty: false });
  const byStream = countBy(live, 'stream', dicts, { includeEmpty: false });

  // ── stream × status matrix
  const statuses = byStatus.map((r) => r.value);
  const streamRows = countBy(live, 'stream', dicts, { withNone: true, includeEmpty: false });
  const streams = streamRows.map((r) => r.value);
  const matrix = {};
  const rowTotals = {};
  const totals = {};
  for (const s of streams) {
    const row = setKey(matrix, s, {});
    for (const st of statuses) setKey(row, st, 0);
    setKey(rowTotals, s, 0);
  }
  for (const st of statuses) setKey(totals, st, 0);
  for (const t of live) {
    const s = keyOf(t.stream), st = keyOf(t.status);
    incKey(matrix[s], st);
    incKey(rowTotals, s);
    incKey(totals, st);
  }

  // ── workload
  const persons = dictItems(dicts, 'person').filter((p) => p.active !== false).map((p) => p.value);
  const personSet = new Set(persons);
  const extra = [...new Set(live.map((t) => t.owner).filter((o) => o != null && o !== '' && !personSet.has(o)))]
    .sort((a, b) => String(a).localeCompare(String(b), 'ru'));
  const rowsOrder = [...persons, ...extra, NONE];
  const wl = new Map(rowsOrder.map((p) => [p, {
    person: p, label: valueLabel('owner', p),
    total: 0, active: 0, noStatus: 0, overdue: 0, dueWeek: 0, done: 0, byStatus: {}, load: 0,
  }]));
  for (const t of live) {
    const row = wl.get(keyOf(t.owner));
    const f = flags.get(t);
    row.total += 1;
    if (f.final) row.done += 1;
    if (f.noStatus) row.noStatus += 1;
    if (f.overdue) row.overdue += 1;
    if (f.dueWeek) row.dueWeek += 1;
    incKey(row.byStatus, keyOf(t.status));
  }
  let maxActive = 0;
  for (const row of wl.values()) {
    row.active = row.total - row.done;
    if (row.active > maxActive) maxActive = row.active;
  }
  for (const row of wl.values()) row.load = maxActive > 0 ? row.active / maxActive : 0;
  const workload = [...wl.values()];

  // ── quality
  const quality = {
    noStatus: 0, noStream: 0, noOwner: 0, noDates: 0, deadlineBeforeEnd: 0, endBeforeStart: 0,
    archived: all.filter((t) => t.archived).length,
  };
  for (const t of live) {
    const f = flags.get(t);
    if (f.noStatus) quality.noStatus++;
    if (f.noStream) quality.noStream++;
    if (f.noOwner) quality.noOwner++;
    if (f.noDates) quality.noDates++;
    if (f.deadlineBeforeEnd) quality.deadlineBeforeEnd++;
    if (f.endBeforeStart) quality.endBeforeStart++;
  }

  // ── KPI
  const weekStart = startOfWeek(t0);
  const kpi = { inProgress: 0, blocked: 0, review: 0, overdue: 0, dueWeek: 0, dueSoon: 0, closedThisWeek: 0, createdThisWeek: 0 };
  const overdueList = [];
  const dueWeekList = [];
  const roles = new Map(); // status value → role (statusRole runs regexes)
  for (const t of live) {
    const f = flags.get(t);
    let role = roles.get(t.status);
    if (role === undefined) { role = statusRole(t.status, dicts); roles.set(t.status, role); }
    if (role === 'progress') kpi.inProgress++;
    else if (role === 'blocked') kpi.blocked++;
    else if (role === 'review') kpi.review++;
    if (f.overdue) { kpi.overdue++; overdueList.push(t); }
    if (f.dueWeek) { kpi.dueWeek++; dueWeekList.push(t); }
    if (f.dueSoon) kpi.dueSoon++;
  }

  // ── weekly flow (history: archived included)
  const nWeeks = Math.max(1, Math.min(104, weeks | 0 || 12));
  const weekly = [];
  for (let i = nWeeks - 1; i >= 0; i--) weekly.push({ week: addDays(weekStart, -7 * i), created: 0, closed: 0 });
  // day-number arithmetic (no per-task string/Date work beyond parsing the timestamp)
  const todayN = dayNumber(t0);
  const weekStartN = dayNumber(weekStart);
  const firstWeekN = weekStartN - 7 * (nWeeks - 1);
  const weekIndex = (n) => {
    const i = Math.floor((n - firstWeekN) / 7);
    return i >= 0 && i < nWeeks ? i : -1;
  };
  for (const t of all) {
    // the weekly chart is history (archived included, the chart says so); the KPI card counts what the page
    // counts — archived only with «С архивом» — so it equals its drill-down (filter closedWeek)
    const inScope = includeArchived || !t.archived;
    const cn = dayNumberOfTimestamp(t.created_at);
    if (cn !== null && cn <= todayN) {
      const i = weekIndex(cn);
      if (i >= 0) weekly[i].created++;
      if (cn >= weekStartN && inScope) kpi.createdThisWeek++;
    }
    if (t.closed_at && flags.get(t).final) {
      const xn = dayNumberOfTimestamp(t.closed_at);
      if (xn !== null && xn <= todayN) {
        const i = weekIndex(xn);
        if (i >= 0) weekly[i].closed++;
        if (xn >= weekStartN && inScope) kpi.closedThisWeek++;
      }
    }
  }

  const byDeadline = (a, b) => compareISO(a.deadline, b.deadline) || (Number(a.rank) - Number(b.rank)) || 0;

  return {
    total: live.length,
    active: live.length - doneCount,
    done: doneCount,
    archivedTotal: quality.archived,
    byStatus,
    byType,
    byPriority,
    byStream,
    streamStatus: { streams, statuses, matrix, rowTotals, totals, total: live.length },
    workload,
    quality,
    kpi,
    weekly,
    lists: { overdue: overdueList.sort(byDeadline), dueWeek: dueWeekList.sort(byDeadline) },
  };
}
