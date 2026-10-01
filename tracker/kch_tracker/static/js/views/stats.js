/**
 * views/stats.js — «Статистика» (#/stats): the sheets «Дашборд» + «Нагрузка» as a live Notion page.
 * Team requirement #4 «Статистика по задачам». Numbers come from core/stats.js computeStats (sheet semantics:
 * archived excluded unless «С архивом»; «Активных» = всего − финальные (Done + Cancelled); «Просрочено» =
 * дедлайн < сегодня и не финальная; «Дедлайн ≤ 7 дн.» = сегодня ≤ дедлайн ≤ сегодня + 7; «Без сроков» = пустое
 * «Начало») — this view never re-derives a count, it only lays them out.
 *
 *   export default function View({route})
 *
 * Page 📊 «Статистика» (+ muted description) →
 *   filter pills (URL-synced, like the database): «Стрим ▾», «Ответственный ▾» (FilterMenu checklists), «С архивом»
 *   (toggle → ?archived=show), «Сбросить»; every block below re-renders against the same slice;
 *   stat cards (.stats-grid .stat-card[data-stat]) — «Всего активных» (the hero), В работе, Заблокировано, На ревью,
 *   Просрочено, Дедлайн ≤ 7 дн., Закрыто за неделю — one Russian vocabulary (the status names stay in the tags and
 *   in the card's title); each a link to the table filtered the same way (Закрыто → the exact closedWeek filter);
 *   H2 sections (each chart with a «Диаграмма | Таблица» toggle, remembered per viewer):
 *     «Задачи по статусам»        horizontal bars, one hue, value at the tip, status tags as labels
 *     «Стримы × статусы»          stacked bars (validated categorical palette in status dictionary order) ⇄ heat table
 *     «Нагрузка по исполнителям»  Notion table: Всего / Активных (+ load meter) / Без статуса / Просрочено /
 *                                 Дедлайн ≤ 7 дн. / Выполнено; avatars in the person's era accent; row → person page;
 *                                 sortable headers
 *     «Качество данных»           callout list → #/backlog?quality=… (В архиве → ?archived=only)
 *     «Поток: создано и закрыто по неделям»   12 weeks, 2 lines, legend + direct end labels, crosshair tooltip
 * Live: everything is derived from useTasks() — a teammate's edit re-renders the numbers (the changed card pulses).
 *
 * Pure helpers (exported for tests/js/charts.test.mjs):
 *   statsScope(filters) → {stream, owner, archived}
 *   scopeTasks(tasks, scope, dicts, today) → {list, includeArchived}
 *   tableHref(scope, patch={}, sort=null) → '#/backlog?…' (the stats scope + filter patch + sort)
 *   statusGroups(byStatus, dicts) → {open, final, progress, blocked, review}   status values (NONE included in open)
 *   statCards(stats, {scope, dicts, today, live}) → [{key, label, value, sub, href, color, hero, title?}]
 *   qualityRows(stats, scope) → [{key, label, hint, value, href}]
 */
import { html, useMemo, useState, useRef, useEffect } from '../lib/h.js';
import { useTasks, useDicts, useToday } from '../core/store.js';
import { useFilters, personHref, navigate } from '../core/router.js';
import { computeStats, STAT_LABELS } from '../core/stats.js';
import {
  NONE, applyFilters, normalizeFilters, filtersToParams, statusRole, dictColor, whenText, diffDays, startOfWeek, weekdayIndex,
  WEEKDAYS_SHORT_RU, noneLabel,
} from '../core/model.js';
import { notionColorName } from '../core/notion.js';
import { Page, Callout } from '../components/page.js';
import { FilterMenu } from '../components/database.js';
import { Tag } from '../components/tag.js';
import { Avatar } from '../components/person-chip.js';
import { UiIcon } from '../components/ui-icons.js';
import { EmptyState } from '../components/empty-state.js';
import { plural } from '../components/format.js';
import { filterPills } from '../components/ui-helpers.js';
import { ensureCss } from '../lib/css.js';
import {
  HBars, StackBars, HeatTable, LineChart, Legend, Meter, ViewToggle, useStoredView, statusSlots, slotVar, weekLabel,
  weekRangeText, shareText, OTHER_SLOT,
} from './charts.js';

ensureCss('css/views/stats.css');

const TASK_FORMS = ['задача', 'задачи', 'задач'];
const taskWord = (n) => plural(n, TASK_FORMS);

// ─── pure helpers ─────────────────────────────────────────────────────────────────────────────────────────

export function statsScope(filters) {
  const f = normalizeFilters(filters);
  return { stream: f.stream, owner: f.owner, archived: f.archived };
}

export function scopeTasks(tasks, scope, dicts, today) {
  const list = applyFilters(tasks || [], {
    stream: scope.stream, owner: scope.owner, archived: scope.archived === 'only' ? 'only' : 'show',
  }, dicts, today);
  return { list, includeArchived: scope.archived !== 'hide' };
}

export function tableHref(scope, patch = {}, sort = null) {
  const f = normalizeFilters({ stream: scope.stream, owner: scope.owner, archived: scope.archived, ...patch });
  const p = filtersToParams(f);
  if (sort) p.set('sort', sort);
  const s = p.toString();
  return '#/backlog' + (s ? '?' + s : '');
}

export function statusGroups(byStatus, dicts) {
  const g = { open: [], final: [], progress: [], blocked: [], review: [] };
  for (const r of byStatus || []) {
    if (r.final) g.final.push(r.value);
    else g.open.push(r.value);
    if (r.value === NONE) continue;
    const role = statusRole(r.value, dicts);
    if (g[role]) g[role].push(r.value);
  }
  return g;
}

function idsText(list) {
  if (!list.length) return '';
  const head = list.slice(0, 3).map((t) => t.id).join(', ');
  return list.length > 3 ? `${head} и ещё ${list.length - 3}` : head;
}

function colorOf(dicts, values, fallback) {
  for (const v of values) {
    const c = dictColor(dicts, 'status', v);
    if (c) {
      const name = notionColorName(c);
      if (name !== 'default' && name !== 'gray') return name;
    }
  }
  return fallback;
}

function weekStartText(today) {
  const mon = startOfWeek(today);
  return `${WEEKDAYS_SHORT_RU[weekdayIndex(mon)]} ${weekLabel(mon)}`;
}

function statusTitle(values) {
  return values.length ? `${values.length > 1 ? 'Статусы' : 'Статус'}: ${values.join(', ')}` : undefined;
}

/** The KPI cards (order = reading order; the first one is the hero). `live` = the tasks the counts are over. */
export function statCards(stats, { scope, dicts, today, live = [] }) {
  const g = statusGroups(stats.byStatus, dicts);
  const k = stats.kpi;
  const byRole = (role) => live.filter((t) => statusRole(t.status, dicts) === role)
    .sort((a, b) => (Number(a.rank) || 0) - (Number(b.rank) || 0));
  const blocked = byRole('blocked');
  const review = byRole('review');
  const od = stats.lists.overdue[0];
  const dw = stats.lists.dueWeek[0];
  return [
    {
      key: 'active', hero: true, color: 'default', label: 'Всего активных', value: stats.active,
      sub: `из ${stats.total} ${plural(stats.total, ['задачи', 'задач', 'задач'])} · выполнено ${stats.done}`,
      href: tableHref(scope, { status: g.open }),
    },
    {
      key: 'inProgress', color: colorOf(dicts, g.progress, 'blue'), label: STAT_LABELS.inProgress, value: k.inProgress, title: statusTitle(g.progress),
      sub: `${shareText(k.inProgress, stats.active)} активных`, href: tableHref(scope, { status: g.progress }),
    },
    {
      key: 'blocked', color: colorOf(dicts, g.blocked, 'red'), label: STAT_LABELS.blocked, value: k.blocked, title: statusTitle(g.blocked),
      sub: k.blocked ? idsText(blocked) : 'блокеров нет', href: tableHref(scope, { status: g.blocked }),
    },
    {
      key: 'review', color: colorOf(dicts, g.review, 'yellow'), label: STAT_LABELS.review, value: k.review, title: statusTitle(g.review),
      sub: !k.review ? 'на ревью пусто' : k.review <= 3 ? idsText(review) : `${shareText(k.review, stats.active)} активных`,
      href: tableHref(scope, { status: g.review }),
    },
    {
      key: 'overdue', color: 'red', label: 'Просрочено', value: k.overdue,
      sub: od ? `самая давняя — ${diffDays(od.deadline, today)} дн.` : 'всё в срок', href: tableHref(scope, { overdue: true }),
    },
    {
      key: 'dueWeek', color: 'orange', label: 'Дедлайн ≤ 7 дн.', value: k.dueWeek,
      sub: dw ? `ближайший: ${whenText(dw.deadline, today)}` : 'на неделе дедлайнов нет',
      href: tableHref(scope, { dueWeek: true }, 'deadline'),
    },
    {
      key: 'closedThisWeek', color: 'green', label: 'Закрыто за неделю', value: k.closedThisWeek,
      sub: `с ${weekStartText(today)} · создано ${k.createdThisWeek}`,
      // the exact filter (closed since Monday, the page's archive mode) — the table shows the same N tasks
      href: tableHref(scope, { closedWeek: true }, '-closed_at'),
    },
  ];
}

const QUALITY = [
  ['noStatus', 'no_status', 'статус не выбран'],
  ['noStream', 'no_stream', 'не привязаны к стриму'],
  ['noOwner', 'no_owner', 'никто не назначен'],
  ['noDates', 'no_dates', 'пустое «Начало»'],
  ['deadlineBeforeEnd', 'deadline_before_end', 'конец позже дедлайна'],
  ['endBeforeStart', 'end_before_start', 'даты перепутаны'],
];

export function qualityRows(stats, scope) {
  const rows = QUALITY.map(([key, q, hint]) => ({
    key, label: STAT_LABELS[key], hint, value: stats.quality[key], href: tableHref(scope, { quality: q }),
  }));
  rows.push({
    key: 'archived', label: STAT_LABELS.archived,
    hint: scope.archived === 'hide' ? 'не входят в подсчёты' : 'входят в подсчёты', value: stats.quality.archived,
    href: tableHref({ ...scope, archived: 'only' }),
  });
  return rows;
}

// ─── hooks ────────────────────────────────────────────────────────────────────────────────────────────────

/** A counter that increments whenever `value` changes after the first render (restarts a CSS pulse). */
function useBump(value) {
  const prev = useRef(value);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (prev.current !== value) { prev.current = value; setN((x) => x + 1); }
  }, [value]);
  return n;
}

// ─── parts ────────────────────────────────────────────────────────────────────────────────────────────────

function StatCard({ card }) {
  const bump = useBump(card.value);
  const cls = ['stat-card', 'stat-card--' + card.color, card.hero && 'stat-card--hero', bump && 'is-bumped'].filter(Boolean).join(' ');
  return html`<a class=${cls} href=${card.href} data-stat=${card.key} title=${card.title}
    aria-label=${`${card.label}: ${card.value}. ${card.sub}. Открыть в таблице`}>
    <div class="stat-label"><span class="stat-dot" aria-hidden="true"></span>${card.label}</div>
    <div class="stat-value" key=${bump}>${card.value}</div>
    <div class="stat-sub">${card.sub}</div>
  </a>`;
}

function FilterPill({ fkey, label, icon, value, active, onOpen }) {
  return html`<button type="button" class=${'pill' + (active ? ' pill--active' : '')} data-filter=${fkey}
    aria-haspopup="menu" onClick=${(e) => onOpen(fkey, e.currentTarget)}>
    <${UiIcon} name=${icon} size=${14} /><span class="pill-key">${label}${value ? ':' : ''}</span>
    ${value ? html`<span class="pill-val">${value}</span>` : null}<${UiIcon} name="chevron-down" size=${14} /></button>`;
}

function StatsFilters({ filters, setFilters, count }) {
  const [menu, setMenu] = useState(null);
  const pills = filterPills(filters);
  const val = (k) => (pills.find((p) => p.key === k) || {}).value || '';
  const withArchive = filters.archived !== 'hide';
  const active = filters.stream.length || filters.owner.length || withArchive;
  const reset = () => setFilters({ ...filters, stream: [], owner: [], archived: 'hide' });
  return html`<div class="filter-pills stats-filters" role="toolbar" aria-label="Фильтры статистики">
    <${FilterPill} fkey="stream" label="Стрим" icon="select" value=${val('stream')} active=${filters.stream.length > 0}
      onOpen=${(key, anchor) => setMenu({ key, anchor })} />
    <${FilterPill} fkey="owner" label="Ответственный" icon="user" value=${val('owner')} active=${filters.owner.length > 0}
      onOpen=${(key, anchor) => setMenu({ key, anchor })} />
    <button type="button" class=${'pill' + (withArchive ? ' pill--active' : '')} data-filter="archived" aria-pressed=${withArchive ? 'true' : 'false'}
      title=${withArchive ? 'Архивные задачи учитываются' : 'Учитывать архивные задачи'}
      onClick=${() => setFilters({ ...filters, archived: withArchive ? 'hide' : 'show' })}>
      <${UiIcon} name=${withArchive ? 'check' : 'archive'} size=${14} />${filters.archived === 'only' ? 'Только архив' : 'С архивом'}</button>
    ${active ? html`<button type="button" class="pill pill--reset stats-reset" onClick=${reset}>Сбросить</button>` : null}
    <span class="stats-count" aria-live="polite">${count} ${taskWord(count)} в выборке</span>
    ${menu ? html`<${FilterMenu} anchor=${menu.anchor} filters=${filters} onChange=${setFilters} onClose=${() => setMenu(null)}
      initialKey=${menu.key} keys=${[menu.key]} />` : null}
  </div>`;
}

function Section({ id, title, note, toggle = null, children }) {
  return html`<section class="stats-section" aria-labelledby=${id} data-section=${id}>
    <div class="stats-head"><h2 class="h2 stats-h" id=${id}>${title}</h2>${toggle}</div>
    ${note ? html`<p class="stats-note">${note}</p>` : null}
    ${children}
  </section>`;
}

function StatusLabel({ value }) {
  if (value === NONE) return html`<span class="stats-none">${noneLabel('status')}</span>`;
  return html`<${Tag} kind="status" value=${value} size="sm" />`;
}

/** Compact column head of the heat table: a dot in the status's Notion color + the name (may wrap). */
function StatusHead({ value, dicts }) {
  if (value === NONE) return html`<span class="viz-colhead stats-none">${noneLabel('status')}</span>`;
  return html`<span class="viz-colhead"><span class=${'viz-colhead-dot color--' + notionColorName(dictColor(dicts, 'status', value))}
    aria-hidden="true"></span>${value}</span>`;
}

function StreamLabel({ value }) {
  if (value === NONE) return html`<span class="stats-none">${noneLabel('stream')}</span>`;
  return html`<${Tag} kind="stream" value=${value} size="sm" />`;
}

// ── «Задачи по статусам»
function StatusSection({ stats, scope }) {
  const [mode, setMode] = useStoredView('status');
  const rows = stats.byStatus.filter((r) => r.value !== NONE || r.count > 0).map((r) => ({
    key: r.value, label: html`<${StatusLabel} value=${r.value} />`, text: r.label, value: r.count,
    href: tableHref(scope, { status: [r.value] }),
  }));
  const note = `${stats.total} ${taskWord(stats.total)} · в порядке справочника статусов`;
  return html`<${Section} id="stats-status" title="Задачи по статусам" note=${note}
    toggle=${html`<${ViewToggle} value=${mode} onChange=${setMode} label="Задачи по статусам: вид" />`}>
    ${mode === 'chart'
      ? html`<${HBars} rows=${rows} total=${stats.total} ariaLabel="Задачи по статусам" unit=${taskWord} />`
      : html`<div class="nt-scroll viz-table-scroll"><table class="nt-table viz-table" aria-label="Задачи по статусам">
          <thead><tr><th class="nt-th viz-th-first" scope="col">Статус</th><th class="nt-th viz-th-num" scope="col">Задач</th>
            <th class="nt-th viz-th-num" scope="col">Доля</th></tr></thead>
          <tbody>${rows.map((r) => html`<tr key=${r.key} class="nt-row">
            <th class="nt-cell viz-row-head" scope="row"><a class="viz-cell-link" href=${r.href}>${r.label}</a></th>
            <td class="nt-cell nt-cell--num">${r.value}</td><td class="nt-cell nt-cell--num nt-cell--muted">${shareText(r.value, stats.total)}</td>
          </tr>`)}</tbody>
          <tfoot><tr class="nt-row viz-foot"><th class="nt-cell viz-row-head" scope="row">Итого</th>
            <td class="nt-cell nt-cell--num viz-total">${stats.total}</td><td class="nt-cell"></td></tr></tfoot>
        </table></div>`}
  </${Section}>`;
}

// ── «Стримы × статусы»
function MatrixSection({ stats, scope, dicts }) {
  const [mode, setMode] = useStoredView('matrix');
  const ss = stats.streamStatus;
  const slots = useMemo(() => statusSlots(dicts), [dicts]);
  const slotOf = (st) => (st === NONE ? OTHER_SLOT : (slots.has(st) ? slots.get(st) : OTHER_SLOT));
  const statuses = ss.statuses.filter((st) => (ss.totals[st] || 0) > 0);
  const labelOf = (st) => (st === NONE ? noneLabel('status') : st);
  const rows = ss.streams.map((s) => ({
    key: s, text: s === NONE ? noneLabel('stream') : s, label: html`<${StreamLabel} value=${s} />`,
    href: tableHref(scope, { stream: [s] }),
    segs: statuses.map((st) => ({
      key: st, text: labelOf(st), value: ss.matrix[s][st] || 0, slot: slotOf(st), href: tableHref(scope, { stream: [s], status: [st] }),
    })),
  }));
  const series = statuses.map((st) => ({ key: st, text: labelOf(st), slot: slotOf(st) }));
  // ONE colour key per status: the chart colour + the plain name. (A status TAG here showed a second, different
  // colour — the grey «Backlog» tag next to a purple swatch; the validated palette cannot give grey statuses a grey
  // mark, UX review #11.) The other statuses keep their tag's hue family (blue / red / yellow / green).
  const legend = series.map((s) => ({
    key: s.key, color: slotVar(s.slot), label: html`<span class=${'viz-legend-name' + (s.key === NONE ? ' stats-none' : '')}>${s.text}</span>`,
  }));
  const note = `${ss.streams.length} ${plural(ss.streams.length, ['стрим', 'стрима', 'стримов'])} · цвет полосы — статус по легенде, длина — число задач`;
  return html`<${Section} id="stats-matrix" title="Стримы × статусы" note=${note}
    toggle=${html`<${ViewToggle} value=${mode} onChange=${setMode} label="Стримы × статусы: вид" />`}>
    ${!rows.length ? html`<p class="stats-note">Нет задач.</p>` : mode === 'chart'
      ? html`<${Legend} items=${legend} label="Статусы" />
        <${StackBars} rows=${rows} series=${series} ariaLabel="Задачи по стримам и статусам" unit=${taskWord} />`
      : html`<${HeatTable} ariaLabel="Задачи по стримам и статусам" corner="Стрим"
          rows=${rows.map((r) => ({ key: r.key, text: r.text, label: r.label, href: r.href }))}
          cols=${series.map((s) => ({ key: s.key, text: s.text, label: html`<${StatusHead} value=${s.key} dicts=${dicts} />` }))}
          get=${(r, c) => ss.matrix[r.key][c.key] || 0}
          href=${(r, c) => tableHref(scope, { stream: [r.key], status: [c.key] })}
          rowTotals=${ss.rowTotals} colTotals=${ss.totals} total=${ss.total} />`}
  </${Section}>`;
}

// ── «Нагрузка по исполнителям»
const WL_COLS = [
  { key: 'total', label: 'Всего', w: 8 },
  { key: 'active', label: 'Активных', w: 19 },
  { key: 'noStatus', label: 'Без статуса', w: 10 },
  { key: 'overdue', label: 'Просрочено', w: 13 },
  { key: 'dueWeek', label: 'Дедлайн ≤ 7 дн.', w: 13 },
  { key: 'done', label: 'Выполнено', w: 13 },
];

function WorkloadSection({ stats, scope }) {
  const [sort, setSort] = useState(null); // {key, dir}
  let rows = stats.workload.filter((r) => (r.person === NONE ? r.total > 0 : true));
  if (scope.owner.length) rows = rows.filter((r) => scope.owner.includes(r.person));
  if (sort) {
    const sign = sort.dir === 'asc' ? 1 : -1;
    rows = rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r[sort.key] - b.r[sort.key]) * sign || a.i - b.i).map((x) => x.r);
  }
  const maxActive = rows.reduce((m, r) => Math.max(m, r.active), 0);
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const onSort = (key) => setSort((s) => (!s || s.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : null));
  const hrefOf = (r) => (r.person === NONE ? tableHref(scope, { owner: [NONE] }) : personHref(r.person));
  const num = (v, cls = '') => (v ? html`<span class=${cls}>${v}</span>` : html`<span class="muted">0</span>`);
  const note = 'Как лист «Нагрузка»: полоса — активные задачи относительно самого загруженного. Строка открывает личную страницу.';
  return html`<${Section} id="stats-workload" title="Нагрузка по исполнителям" note=${note}>
    <div class="nt-scroll viz-table-scroll">
      <table class="nt-table viz-table stats-workload" aria-label="Нагрузка по исполнителям">
        <colgroup><col style="width:24%" />${WL_COLS.map((c) => html`<col key=${c.key} style=${{ width: c.w + '%' }} />`)}</colgroup>
        <thead><tr>
          <th class="nt-th viz-th-first" scope="col"><span class="nt-th-inner"><${UiIcon} name="user" /><span>Исполнитель</span></span></th>
          ${WL_COLS.map((c) => {
            const on = sort && sort.key === c.key;
            return html`<th key=${c.key} class=${'nt-th viz-th-num' + (on ? ' nt-th--sorted' : '')} scope="col"
              aria-sort=${on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
              <button type="button" class="viz-sort" data-sort=${c.key} onClick=${() => onSort(c.key)}
                title=${on ? (sort.dir === 'desc' ? 'Сортировка по убыванию' : 'Сортировка по возрастанию') : 'Сортировать'}>
                ${c.label}${on ? html`<span class="viz-sort-dir" aria-hidden="true">${sort.dir === 'desc' ? '↓' : '↑'}</span>` : null}</button></th>`;
          })}
        </tr></thead>
        <tbody>
          ${rows.map((r) => html`<tr key=${r.person} class="nt-row viz-link-row" data-person=${r.person}
            onClick=${(e) => { if (!e.target.closest('a, button')) navigate(hrefOf(r)); }}>
            <th class="nt-cell viz-row-head" scope="row">
              <a class="viz-cell-link person-chip" href=${hrefOf(r)}>
                ${r.person === NONE ? html`<span class="avatar avatar--default" aria-hidden="true">?</span>` : html`<${Avatar} name=${r.person} presence="auto" />`}
                <span class=${'person-chip-name' + (r.person === NONE ? ' stats-none' : '')}>${r.label}</span></a></th>
            <td class="nt-cell nt-cell--num" data-col="total">${num(r.total)}</td>
            <td class="nt-cell nt-cell--num viz-load-cell" data-col="active">
              <span class="viz-load"><${Meter} value=${maxActive ? r.active / maxActive : 0}
                title=${`Загрузка ${r.label}: ${r.active} ${plural(r.active, ['активная задача', 'активные задачи', 'активных задач'])}`} />${num(r.active)}</span></td>
            <td class="nt-cell nt-cell--num" data-col="noStatus">${num(r.noStatus)}</td>
            <td class="nt-cell nt-cell--num" data-col="overdue">${num(r.overdue, 'text--red')}</td>
            <td class="nt-cell nt-cell--num" data-col="dueWeek">${num(r.dueWeek, 'text--orange')}</td>
            <td class="nt-cell nt-cell--num" data-col="done">${num(r.done)}</td>
          </tr>`)}
        </tbody>
        <tfoot><tr class="nt-row viz-foot">
          <th class="nt-cell viz-row-head" scope="row">Итого</th>
          ${WL_COLS.map((c) => html`<td key=${c.key} class="nt-cell nt-cell--num viz-total" data-col=${c.key}>${sum(c.key)}</td>`)}
        </tr></tfoot>
      </table>
    </div>
  </${Section}>`;
}

// ── «Качество данных»
function QualitySection({ stats, scope }) {
  const rows = qualityRows(stats, scope);
  const issues = rows.filter((r) => r.key !== 'archived').reduce((s, r) => s + r.value, 0);
  return html`<${Section} id="stats-quality" title="Качество данных"
    note=${issues ? 'Задачи, которым не хватает свойств. Нажмите на строку, чтобы открыть их в таблице.' : 'Все задачи заполнены — проверки чистые.'}>
    <${Callout} icon=${issues ? '🧹' : '✨'} class="stats-quality">
      <ul class="stats-qlist">
        ${rows.map((r) => html`<li key=${r.key}>
          <a class=${'stats-qrow' + (r.value ? '' : ' is-clean')} href=${r.href} data-quality=${r.key}>
            <span class="stats-qmark" aria-hidden="true">${r.value ? (r.key === 'archived' ? html`<${UiIcon} name="archive" size=${16} />` : html`<${UiIcon} name="warning" size=${16} />`) : html`<${UiIcon} name="check" size=${16} />`}</span>
            <span class="stats-qlabel">${r.label}<span class="stats-qhint"> · ${r.hint}</span></span>
            <span class="stats-qval">${r.value}</span>
            <${UiIcon} name="chevron-right" size=${14} class="stats-qgo" />
          </a></li>`)}
      </ul>
    </${Callout}>
  </${Section}>`;
}

// ── «Поток»
function FlowSection({ stats, today }) {
  const [mode, setMode] = useStoredView('flow');
  const weeks = stats.weekly;
  const points = weeks.map((w) => {
    const range = weekRangeText(w.week, today);
    return { key: w.week, label: range === 'эта неделя' ? 'эта нед.' : weekLabel(w.week), title: range === 'эта неделя' ? 'Эта неделя' : `Неделя ${range}` };
  });
  const created = weeks.map((w) => w.created);
  const closed = weeks.map((w) => w.closed);
  const sum = (a) => a.reduce((s, x) => s + x, 0);
  const series = [
    { key: 'created', label: 'Создано', color: 'var(--viz-created)', values: created },
    { key: 'closed', label: 'Закрыто', color: 'var(--viz-closed)', values: closed },
  ];
  const legend = series.map((s) => ({
    key: s.key, color: s.color, kind: 'line', label: html`<span>${s.label} <b class="viz-legend-val">${sum(s.values)}</b></span>`,
  }));
  const note = `Последние ${weeks.length} ${plural(weeks.length, ['неделя', 'недели', 'недель'])}, текущая — последняя (ещё идёт). Закрытые считаются и в архиве.`;
  return html`<${Section} id="stats-flow" title="Поток: создано и закрыто по неделям" note=${note}
    toggle=${html`<${ViewToggle} value=${mode} onChange=${setMode} label="Поток: вид" />`}>
    ${mode === 'chart'
      ? html`<${Legend} items=${legend} label="Серии" />
        <${LineChart} points=${points} series=${series}
          ariaLabel=${`Поток по неделям: создано ${sum(created)}, закрыто ${sum(closed)} за ${weeks.length} ${plural(weeks.length, ['неделю', 'недели', 'недель'])}`} />`
      : html`<div class="nt-scroll viz-table-scroll"><table class="nt-table viz-table" aria-label="Поток по неделям">
          <thead><tr><th class="nt-th viz-th-first" scope="col">Неделя</th><th class="nt-th viz-th-num" scope="col">Создано</th>
            <th class="nt-th viz-th-num" scope="col">Закрыто</th></tr></thead>
          <tbody>${points.map((p, i) => html`<tr key=${p.key} class="nt-row">
            <th class="nt-cell viz-row-head" scope="row">${p.title}</th>
            <td class="nt-cell nt-cell--num">${created[i]}</td><td class="nt-cell nt-cell--num">${closed[i]}</td></tr>`)}</tbody>
          <tfoot><tr class="nt-row viz-foot"><th class="nt-cell viz-row-head" scope="row">Итого</th>
            <td class="nt-cell nt-cell--num viz-total">${sum(created)}</td><td class="nt-cell nt-cell--num viz-total">${sum(closed)}</td></tr></tfoot>
        </table></div>`}
  </${Section}>`;
}

// ─── view ─────────────────────────────────────────────────────────────────────────────────────────────────

export default function View() {
  const tasks = useTasks();
  const dicts = useDicts();
  const today = useToday();
  const [urlFilters, setFilters] = useFilters();
  const filters = normalizeFilters(urlFilters);
  const scope = statsScope(filters);
  const scopeKey = filtersToParams({ stream: scope.stream, owner: scope.owner, archived: scope.archived }).toString();

  const { stats, live } = useMemo(() => {
    const { list, includeArchived } = scopeTasks(tasks, scope, dicts, today);
    const s = computeStats(list, dicts, today, { includeArchived });
    return { stats: s, live: includeArchived ? list : list.filter((t) => !t.archived) };
  }, [tasks, dicts, today, scopeKey]);

  const cards = statCards(stats, { scope, dicts, today, live });
  const desc = scope.archived === 'hide'
    ? 'Живая сводка по задачам команды — как листы «Дашборд» и «Нагрузка». Архивные задачи не учитываются.'
    : 'Живая сводка по задачам команды — как листы «Дашборд» и «Нагрузка». Архивные задачи учитываются.';

  return html`<${Page} icon="📊" title="Статистика" description=${desc} class="stats-page">
    <div class="stats">
      <${StatsFilters} filters=${filters} setFilters=${setFilters} count=${stats.total} />
      <div class="stats-grid stats-kpis">${cards.map((c) => html`<${StatCard} key=${c.key} card=${c} />`)}</div>
      ${stats.total === 0
        ? html`<${EmptyState} emoji="📭" title="Нет задач по этим фильтрам"
            text="Статистика появится, как только в выборке будут задачи." actionLabel="Сбросить фильтры"
            onAction=${() => setFilters({ ...filters, stream: [], owner: [], archived: 'hide' })} />`
        : html`<${StatusSection} stats=${stats} scope=${scope} />
          <${MatrixSection} stats=${stats} scope=${scope} dicts=${dicts} />
          <${WorkloadSection} stats=${stats} scope=${scope} />
          <${QualitySection} stats=${stats} scope=${scope} />
          <${FlowSection} stats=${stats} today=${today} />`}
    </div>
  </${Page}>`;
}
