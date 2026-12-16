/**
 * views/backlog.js — «Задачи · Таблица» (#/backlog): the Notion table view of the ONE task database (team
 * requirement #1 «Табличное представление для всех», the sheet «Бэклог»). NOTION.md §3 «Таблица».
 *
 *   export default function View({route})
 *   export function TaskTable({tasks, lock={}, defaults={}, groupBy, onGroupByChange, compact=false,
 *                              settingsKey='backlog', filters, onFiltersChange, sort, onSortChange,
 *                              archivedHidden=0, onShowArchived, onResetFilters, label})
 *       The table (reused by person.js as the linked view). `tasks` = already filtered + sorted list.
 *       - columns in sheet order (table-helpers TABLE_FIELDS): «Задача» first + sticky (muted ID prefix),
 *         property-type icons in the headers, «Когда» computed (sheet CF colours, soft-warning tint);
 *         `lock` (e.g. {owner:'Аида'}) hides those columns and pre-fills new tasks; compact → 4 columns
 *       - header click → column menu: По возрастанию / По убыванию / Убрать сортировку, Фильтр (FilterMenu
 *         for that property), Группировать, Скрыть
 *       - cells = components/property-editors EditableCell (click → Notion popover editor), memoized on what
 *         they display (table-helpers cellKey): an edit re-renders one cell, not the row or the table
 *       - «+ Новая» rows (NewTaskRow; defaults from the single-value filters + lock + the group's value)
 *       - footer «Количество N · скрыто в архиве: M» and per-column «Подсчитать» calculations; no rows +
 *         onResetFilters → «Нет задач по этим фильтрам» / «Сбросить фильтры» inside the table (header and
 *         «+ Новая» stay, like a filtered Notion view)
 *       - groupBy 'stream' | 'owner' | 'status' → Notion collapsible groups (toggle ▸ + tag + count)
 *       - presence dot on rows somebody is viewing (useViewers), flash on teammates' edits (useRecentlyChanged),
 *         archived rows muted, the row open in the side peek is highlighted and scrolled into view
 *       - rows are WINDOWED above table-helpers WINDOW_MIN rows (spacer rows keep the scroll height): with
 *         2000 tasks only the rows near the viewport exist in the DOM (the table's own scroller on desktop, the
 *         page scroller on phones / person pages)
 *       - phones (< 900 px): a Notion mobile list (title line + tags / owner / «Когда» line); tap → side peek
 *       groupBy / hidden columns / collapsed groups / calculations persist per settingsKey (localStorage
 *       'kch_table_views'); pass groupBy + onGroupByChange to control grouping from outside.
 *   export function ViewOptions({settingsKey='backlog', lock={}, compact=false})
 *       the «···» view options button of the database toolbar: Свойства (show/hide columns), Группировка
 *       (Нет / Стрим / Ответственный / Статус), Скачать Excel (api/export.xlsx).
 *   export function useTableSettings(key) → [settings, update(patch)]   (shared by TaskTable and ViewOptions)
 */
import { html, h, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from '../lib/h.js';
import { useTasks, useDicts, useToday, useRecentlyChanged, useViewers } from '../core/store.js';
import { useFilters, useRoute, openTask } from '../core/router.js';
import {
  FIELD_BY_KEY, DICT_FIELD, NONE, applyFilters, sortTasks, activeFilterCount, normalizeFilters,
} from '../core/model.js';
import * as actions from '../core/actions.js';
import { ensureCss } from '../lib/css.js';
import { UiIcon } from '../components/ui-icons.js';
import { Page } from '../components/page.js';
import { DatabaseBlock, FilterMenu, useSortParam } from '../components/database.js';
import { EditableCell, displayId } from '../components/property-editors.js';
import { NewTaskRow } from '../components/new-task.js';
import { EmptyState } from '../components/empty-state.js';
import { usePeekList } from '../components/side-peek.js';
import { Popover, Menu, usePopover } from '../components/menu.js';
import { Tag } from '../components/tag.js';
import { PersonChip } from '../components/person-chip.js';
import { useIsMobile, usePersonStyle } from '../components/theme.js';
import { useSharedToday } from '../components/shared-hooks.js';
import { fieldIcon, FILTER_PROPS } from '../components/ui-helpers.js';
import { memo } from '../components/memo.js';
import * as TH from './table-helpers.js';

const TABLE_CSS = ensureCss('css/views/table.css'); // row heights are measured once it applies

// ─── per-table settings (grouping, hidden columns, collapsed groups, calculations) ─────────────

const SETTINGS_KEY = 'kch_table_views';
let settingsAll = null;
const settingsSubs = new Set();

function readSettings() {
  if (settingsAll) return settingsAll;
  settingsAll = {};
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SETTINGS_KEY) : null;
    const o = raw ? JSON.parse(raw) : null;
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) settingsAll[k] = TH.normalizeSettings(v);
  } catch (e) { /* private mode / bad JSON */ }
  return settingsAll;
}

function notifySettings() { for (const fn of [...settingsSubs]) fn(); }

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== SETTINGS_KEY) return;
    settingsAll = null;
    notifySettings();
  });
}

export function getTableSettings(key) {
  return readSettings()[key] || TH.DEFAULT_SETTINGS;
}

export function setTableSettings(key, patch) {
  const next = TH.normalizeSettings({ ...getTableSettings(key), ...patch });
  settingsAll = { ...readSettings(), [key]: next };
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settingsAll)); } catch (e) { /* ignore */ }
  notifySettings();
}

export function useTableSettings(key) {
  const [, force] = useState(0);
  useEffect(() => {
    const on = () => force((n) => n + 1);
    settingsSubs.add(on);
    return () => { settingsSubs.delete(on); };
  }, []);
  const update = useCallback((patch) => setTableSettings(key, patch), [key]);
  return [getTableSettings(key), update];
}

// ─── cells & rows ────────────────────────────────────────────────────────────

/** EditableCell re-rendered only when what it shows changed (value, saving state, warnings, id, tooltip). */
const Cell = memo(function TableCell(props) {
  return h(EditableCell, props);
}, (a, b) => a.field === b.field && a.title === b.title && TH.cellKey(a.task, a.field) === TH.cellKey(b.task, b.field));

function WarnMark() {
  return html`<span class="warn-mark" aria-hidden="true"><${UiIcon} name="warning" size=${12} /></span>`;
}

/** «Когда» — computed (read-only like a Notion formula): sheet colours + soft-warning tint. */
const WhenCell = memo(function WhenCell({ task }) {
  const dicts = useDicts();
  const today = useSharedToday();
  const w = TH.whenCell(task, dicts, today);
  return html`<td class=${'nt-cell kt-when' + (w.warn ? ' is-warn' : '')} data-field="when" title=${w.title || undefined}>
    ${w.warn ? html`<${WarnMark} />` : null}${w.text ? html`<span class=${'when ' + w.cls}>${w.text}</span>` : null}</td>`;
}, (a, b) => TH.cellKey(a.task, 'when') === TH.cellKey(b.task, 'when'));

function useRowState(task) {
  const flash = useRecentlyChanged(task.id);
  const viewers = useViewers(task.id);
  const first = viewers.length ? viewers[0].name : null;
  const vstyle = usePersonStyle(first);
  const names = viewers.map((v) => v.name).join(', ');
  return { flash, viewer: first ? vstyle.accent : null, names };
}

function rowClass(task, flash, selected, extra) {
  return ['nt-row', extra, task.archived && 'is-archived', task._pending && 'is-pending', flash && 'is-flash', selected && 'is-selected']
    .filter(Boolean).join(' ');
}

const TaskRow = memo(function TaskRow({ task, columns, index, selected }) {
  const { flash, viewer, names } = useRowState(task);
  const tip = names ? 'Сейчас смотрит: ' + names : undefined;
  return html`<tr class=${rowClass(task, flash, selected)} data-task-id=${task.id} aria-rowindex=${index + 2}
      aria-current=${selected ? 'true' : undefined} data-viewer=${viewer || undefined} data-viewers=${names || undefined}>
    ${columns.map((f) => (f === 'when'
      ? html`<${WhenCell} key="when" task=${task} />`
      : html`<${Cell} key=${f} task=${task} field=${f} title=${f === 'title' ? tip : undefined} />`))}
  </tr>`;
});

/** Phones: a Notion mobile list row — title line + tags / owner / «Когда»; a tap opens the side peek. */
const MobileRow = memo(function MobileRow({ task, index, selected, showOwner = true }) {
  const { flash, viewer, names } = useRowState(task);
  const dicts = useDicts();
  const today = useSharedToday();
  const w = TH.whenCell(task, dicts, today);
  const open = () => openTask(task.id);
  return html`<tr class=${rowClass(task, flash, selected, 'kt-mrow')} data-task-id=${task.id} aria-rowindex=${index + 1}
      aria-current=${selected ? 'true' : undefined} data-viewer=${viewer || undefined} data-viewers=${names || undefined}>
    <td class="nt-cell nt-cell--title kt-mcell" data-field="title" tabindex="0"
      aria-label=${`${displayId(task)} ${task.title || 'Без названия'}${names ? ' · сейчас смотрит ' + names : ''}`}
      onClick=${open} onKeyDown=${(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } }}>
      <div class="kt-m-line"><span class="nt-id">${displayId(task)}</span><span class="kt-m-title">${task.title || 'Без названия'}</span></div>
      <div class="kt-m-meta">
        <${Tag} kind="status" value=${task.status} size="sm" />
        <${Tag} kind="stream" value=${task.stream} size="sm" />
        ${task.owner && showOwner ? html`<${PersonChip} name=${task.owner} size="sm" />` : null}
        ${w.warn ? html`<span class="kt-m-warn" title=${w.warn}><${WarnMark} /></span>` : null}
        ${w.text ? html`<span class=${'when ' + w.cls}>${w.text}</span>` : null}
      </div>
    </td></tr>`;
});

const GroupRow = memo(function GroupRow({ item, groupBy, colSpan, onToggle }) {
  const kind = DICT_FIELD[groupBy];
  const label = item.value === NONE
    ? html`<span class="kt-group-none">${item.label}</span>`
    : groupBy === 'owner' ? html`<${PersonChip} name=${item.value} />` : html`<${Tag} kind=${kind} value=${item.value} />`;
  return html`<tr class=${'nt-group' + (item.collapsed ? ' is-collapsed' : '')} data-group=${item.value}>
    <td colSpan=${colSpan}><div class="nt-group-head">
      <button type="button" class="nt-group-toggle" aria-expanded=${item.collapsed ? 'false' : 'true'}
        aria-label=${(item.collapsed ? 'Развернуть группу ' : 'Свернуть группу ') + item.label} onClick=${() => onToggle(item.value)}>
        <${UiIcon} name="triangle-right" size=${12} /></button>
      ${label}<span class="nt-group-count">${item.count}</span></div></td></tr>`;
});

// ─── windowing ───────────────────────────────────────────────────────────────

const ROW_H = { desktop: 33, mobile: 62, group: 44 };
const FIRST_SLICE = 60;

/** Visible viewport (client coords) of `el`: the window clipped by every scrolling/clipping ancestor. */
function visibleBand(el) {
  let top = 0, bottom = window.innerHeight;
  for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === 'visible') continue;
    const r = p.getBoundingClientRect();
    top = Math.max(top, r.top + p.clientTop);
    bottom = Math.min(bottom, r.top + p.clientTop + p.clientHeight);
  }
  return { top, bottom };
}

/** Nearest ancestor that actually scrolls vertically (the table scroller or the page). */
function scrollParent(el) {
  for (let p = el && el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return document.scrollingElement || document.documentElement;
}

function useWindow(items, { enabled, bodyRef, mobile }) {
  const [heights, setHeights] = useState(() => ({ row: mobile ? ROW_H.mobile : ROW_H.desktop, group: ROW_H.group, add: mobile ? 44 : ROW_H.desktop }));
  const [, bump] = useState(0);
  const offsets = useMemo(() => TH.itemOffsets(items, { rowH: heights.row, groupH: heights.group, addH: heights.add }), [items, heights]);
  const [range, setRange] = useState(() => ({ start: 0, end: FIRST_SLICE }));
  const st = useRef({});
  st.current = { offsets, range, enabled };

  const measure = useCallback(() => {
    const s = st.current;
    const body = bodyRef.current;
    if (!s.enabled || !body || !body.isConnected) return;
    const r = body.getBoundingClientRect();
    const band = visibleBand(body);
    const next = TH.windowRange(s.offsets, band.top - r.top, band.bottom - r.top, { overscan: 14, current: s.range });
    if (next.start !== s.range.start || next.end !== s.range.end) setRange(next);
  }, []);

  // real row heights (CSS decides: 33 px desktop, 44 px touch rows, the two-line mobile list) — measured after
  // every render and once more when the view's stylesheet has loaded
  useEffect(() => {
    let alive = true;
    TABLE_CSS.then(() => { if (alive) bump((x) => x + 1); });
    return () => { alive = false; };
  }, []);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!enabled || !body) return;
    const h = (sel, cur) => {
      const el = body.querySelector(sel);
      const v = el ? el.getBoundingClientRect().height : 0;
      return v > 0 ? v : cur;
    };
    const next = { row: h(':scope > tr.nt-row', heights.row), group: h(':scope > tr.nt-group', heights.group), add: h(':scope > tr.nt-add-row', heights.add) };
    if (Math.abs(next.row - heights.row) > 0.5 || Math.abs(next.group - heights.group) > 0.5 || Math.abs(next.add - heights.add) > 0.5) setHeights(next);
  });
  useLayoutEffect(() => { measure(); }, [enabled, offsets]);
  useEffect(() => {
    if (!enabled) return undefined;
    let raf = 0;
    const on = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; measure(); }); };
    window.addEventListener('scroll', on, true);
    window.addEventListener('resize', on);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', on, true);
      window.removeEventListener('resize', on);
    };
  }, [enabled]);

  const n = items.length;
  if (!enabled) return { start: 0, end: n, top: 0, bottom: 0, offsets };
  const start = Math.min(range.start, n);
  const end = Math.max(start, Math.min(range.end, n));
  return { start, end, top: offsets[start], bottom: offsets[n] - offsets[end], offsets };
}

// ─── header & footer ─────────────────────────────────────────────────────────

const FILTERABLE = new Set(FILTER_PROPS.map((p) => p.key));

function ColumnMenu({ anchor, field, sort, onSortChange, groupBy, onGroupByChange, onHide, onFilter, onClose }) {
  const f = FIELD_BY_KEY[field];
  const sorted = sort && sort.key === field ? sort.dir : null;
  const sortable = onSortChange && TH.headerSortItems(field);
  const items = [
    { type: 'section', label: f.label },
    ...(sortable ? [
      { key: 'asc', icon: 'arrow-up', label: 'По возрастанию', selected: sorted === 'asc', onSelect: () => onSortChange(TH.nextSort(sort, field, 'asc')) },
      { key: 'desc', icon: 'arrow-down', label: 'По убыванию', selected: sorted === 'desc', onSelect: () => onSortChange(TH.nextSort(sort, field, 'desc')) },
      ...(sorted ? [{ key: 'unsort', icon: 'close', label: 'Убрать сортировку', onSelect: () => onSortChange(null) }] : []),
    ] : []),
    { type: 'sep' },
    // keepOpen: the menu is replaced by the property's filter popover (not closed)
    ...(onFilter && FILTERABLE.has(field) ? [{ key: 'filter', icon: 'filter', label: 'Фильтр', keepOpen: true, onSelect: () => onFilter(field) }] : []),
    ...(onGroupByChange && TH.GROUPABLE.includes(field) ? [{
      key: 'group', icon: 'table', label: groupBy === field ? 'Не группировать' : 'Группировать',
      onSelect: () => onGroupByChange(groupBy === field ? null : field),
    }] : []),
    ...(field !== 'title' && onHide ? [{ key: 'hide', icon: 'eye', label: 'Скрыть в представлении', onSelect: () => onHide(field) }] : []),
  ];
  return html`<${Popover} anchor=${anchor} onClose=${onClose} className="menu kt-col-menu" role="presentation">
    <${Menu} items=${items} label=${'Свойство «' + f.label + '»'} onClose=${onClose} />
  </${Popover}>`;
}

function HeaderCell({ field, sort, onOpen }) {
  const f = FIELD_BY_KEY[field];
  const sorted = sort && sort.key === field ? sort.dir : null;
  const w = TH.COLUMN_WIDTHS[field];
  return html`<th scope="col" class=${'nt-th' + (field === 'title' ? ' nt-th--title' : '') + (sorted ? ' nt-th--sorted' : '')}
      style=${field === 'title' ? undefined : `width:${w}px`} data-field=${field}
      aria-sort=${sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}>
    <button type="button" class="kt-th-btn" aria-haspopup="menu" title=${f.label} onClick=${(e) => onOpen(field, e.currentTarget.parentElement)}>
      <span class="nt-th-inner"><${UiIcon} name=${fieldIcon(field)} /><span>${f.label}</span>
        ${sorted ? html`<${UiIcon} name=${sorted === 'asc' ? 'arrow-up' : 'arrow-down'} size=${14} class="kt-sort-mark" />` : null}</span>
    </button></th>`;
}

function CalcCell({ field, tasks, calc, onSet }) {
  const pop = usePopover();
  const today = useSharedToday();
  const opts = TH.calcOptions(field);
  const v = calc ? TH.calcValue(tasks, field, calc, today) : null;
  if (!opts.length) return html`<td class="nt-calc nt-calc--empty kt-calc-none"></td>`;
  const items = [
    { type: 'section', label: 'Подсчитать' },
    { key: 'none', label: 'Нет', selected: !calc, onSelect: () => onSet(field, null) },
    ...opts.map((o) => ({ key: o.key, label: o.label, selected: calc === o.key, onSelect: () => onSet(field, o.key) })),
  ];
  return html`<td class=${'nt-calc' + (v ? '' : ' nt-calc--empty')} data-field=${field}>
    <button type="button" class="kt-calc-btn" ref=${pop.anchorRef} aria-haspopup="menu" aria-expanded=${pop.open ? 'true' : 'false'}
      aria-label=${'Подсчитать: ' + FIELD_BY_KEY[field].label} onClick=${pop.toggle}>
      ${v ? html`<span class="nt-calc-label">${v.label}</span><span class="kt-calc-value">${v.value}</span>` : 'Подсчитать'}</button>
    ${pop.open ? html`<${Popover} anchor=${pop.anchorRef} placement="top-end" className="menu" role="presentation" onClose=${pop.close}>
      <${Menu} items=${items} label="Подсчитать" onClose=${pop.close} /></${Popover}>` : null}
  </td>`;
}

// ─── the table ───────────────────────────────────────────────────────────────

const EMPTY_LOCK = Object.freeze({});

export function TaskTable({
  tasks, lock = EMPTY_LOCK, defaults = EMPTY_LOCK, groupBy: groupProp, onGroupByChange, compact = false,
  settingsKey = 'backlog', filters = null, onFiltersChange = null, sort = null, onSortChange = null,
  archivedHidden = 0, onShowArchived = null, onResetFilters = null, label = 'Задачи',
}) {
  const mobile = useIsMobile();
  const route = useRoute();
  const dicts = useDicts();
  const [settings, setSettings] = useTableSettings(settingsKey);
  const wanted = groupProp !== undefined ? (TH.GROUPABLE.includes(groupProp) ? groupProp : null) : settings.groupBy;
  const groupBy = wanted && lock && wanted in lock ? null : wanted; // one group only (e.g. by owner on a person page)
  const setGroupBy = useCallback((g) => (onGroupByChange ? onGroupByChange(g) : setSettings({ groupBy: g })), [onGroupByChange, setSettings]);
  const lockKey = Object.keys(lock || {}).sort().join(',');
  const columns = useMemo(() => (mobile ? ['title'] : TH.visibleColumns({ hidden: settings.hidden, lock, compact })),
    [mobile, settings.hidden, lockKey, compact]);
  const list = tasks || [];
  const items = useMemo(() => TH.buildItems(list, { groupBy, collapsed: settings.collapsed, dicts }), [list, groupBy, settings.collapsed, dicts]);
  const bodyRef = useRef(null);
  const scrollRef = useRef(null);
  const windowed = items.length > TH.WINDOW_MIN;
  const win = useWindow(items, { enabled: windowed, bodyRef, mobile });
  const [menu, setMenu] = useState(null); // {field, anchor, filter?:bool}

  const onToggleGroup = useCallback((value) => {
    const s = getTableSettings(settingsKey);
    setTableSettings(settingsKey, { collapsed: TH.toggleCollapsed(s.collapsed, groupBy, value) });
  }, [settingsKey, groupBy]);
  const onSetCalc = useCallback((field, kind) => {
    const s = getTableSettings(settingsKey);
    const calcs = { ...s.calcs };
    if (kind) calcs[field] = kind; else delete calcs[field];
    setTableSettings(settingsKey, { calcs });
  }, [settingsKey]);
  const onHide = useCallback((field) => setSettings({ hidden: TH.toggleHidden(getTableSettings(settingsKey).hidden, field) }), [settingsKey]);

  // a new grouping is a new layout: start from the top of the table's own scroller
  const prevGroup = useRef(groupBy);
  useEffect(() => {
    if (prevGroup.current === groupBy) return;
    prevGroup.current = groupBy;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [groupBy]);

  // the task open in the side peek: highlighted, and scrolled into view when the peek walks the list (‹ ›)
  const selectedId = route.taskId;
  useEffect(() => {
    if (!selectedId || !bodyRef.current) return;
    const i = items.findIndex((it) => it.type === 'task' && it.task.id === selectedId);
    if (i < 0) return;
    const body = bodyRef.current;
    const el = body.querySelector(`:scope > tr[data-task-id="${CSS.escape(selectedId)}"]`);
    const r = el ? el.getBoundingClientRect() : null;
    const b = body.getBoundingClientRect();
    const top = r ? r.top : b.top + win.offsets[i];
    const bottom = r ? r.bottom : b.top + win.offsets[i + 1];
    const band = visibleBand(body);
    const head = mobile ? 0 : 34; // the sticky header row
    if (top >= band.top + head && bottom <= band.bottom) return;
    const sp = scrollParent(body);
    if (top < band.top + head) sp.scrollTop -= band.top + head - top + 8;
    else sp.scrollTop += bottom - band.bottom + 8;
  }, [selectedId]);

  const created = (task) => {
    if (!task) return;
    if (filters && !applyFilters([task], { ...normalizeFilters(filters) }, dicts).length) {
      actions.toast(`Задача ${task.id} создана, но скрыта фильтрами`, { action: { label: 'Открыть', onClick: () => openTask(task.id) } });
    }
    requestAnimationFrame(() => {
      const add = bodyRef.current && bodyRef.current.querySelector('.nt-add-row.is-editing');
      if (add && add.scrollIntoView) add.scrollIntoView({ block: 'nearest' });
    });
  };

  const colSpan = columns.length;
  const rows = [];
  if (!list.length && onResetFilters) {
    rows.push(html`<tr key="empty" class="kt-empty-row"><td colSpan=${colSpan}>
      <${EmptyState} title="Нет задач по этим фильтрам" actionLabel="Сбросить фильтры" onAction=${onResetFilters} /></td></tr>`);
  }
  if (win.top > 0) rows.push(html`<tr key="sp-top" class="kt-spacer" aria-hidden="true"><td colSpan=${colSpan} style=${`height:${win.top}px`}></td></tr>`);
  for (let i = win.start; i < win.end; i++) {
    const it = items[i];
    if (it.type === 'task') {
      const selected = it.task.id === selectedId;
      rows.push(mobile
        ? html`<${MobileRow} key=${it.key} task=${it.task} index=${it.index} selected=${selected} showOwner=${!('owner' in (lock || {}))} />`
        : html`<${TaskRow} key=${it.key} task=${it.task} columns=${columns} index=${it.index} selected=${selected} />`);
    } else if (it.type === 'group') {
      rows.push(html`<${GroupRow} key=${it.key} item=${it} groupBy=${groupBy} colSpan=${colSpan} onToggle=${onToggleGroup} />`);
    } else {
      const d = TH.newRowDefaults(filters, { lock, defaults, groupBy, group: it.group === null ? undefined : it.group });
      rows.push(html`<${NewTaskRow} key=${it.key} defaults=${d} colSpan=${colSpan} onCreated=${created} />`);
    }
  }
  if (win.bottom > 0) rows.push(html`<tr key="sp-bottom" class="kt-spacer" aria-hidden="true"><td colSpan=${colSpan} style=${`height:${win.bottom}px`}></td></tr>`);

  const onScroll = (e) => { e.currentTarget.classList.toggle('is-scrolled-x', e.currentTarget.scrollLeft > 0); };
  const count = html`<span class="nt-calc-label">Количество</span><span class="kt-count">${list.length}</span>`;
  const hint = archivedHidden > 0
    ? html`<span class="kt-arch-sep" aria-hidden="true">·</span>${onShowArchived
      ? html`<button type="button" class="kt-arch-hint" onClick=${onShowArchived} title="Показать вместе с архивом">скрыто в архиве: ${archivedHidden}</button>`
      : html`<span class="kt-arch-hint">скрыто в архиве: ${archivedHidden}</span>`}` : null;
  const menuField = menu && menu.field;
  return html`<div class=${'nt-scroll kt-scroll' + (mobile ? ' kt-scroll--m' : '')} ref=${scrollRef} onScroll=${onScroll} data-windowed=${windowed ? '1' : undefined}>
    <table class=${'nt-table kt-table' + (mobile ? ' kt-mtable' : '')} aria-label=${label} aria-rowcount=${list.length + 1}>
      ${mobile ? null : html`<thead><tr>${columns.map((f) => html`<${HeaderCell} key=${f} field=${f} sort=${sort}
        onOpen=${(field, anchor) => setMenu({ field, anchor })} />`)}</tr></thead>`}
      <tbody ref=${bodyRef}>${rows}</tbody>
      <tfoot><tr class="nt-footer">
        <td class="nt-calc kt-calc-count" data-field="count">${count}${hint}</td>
        ${mobile ? null : columns.slice(1).map((f) => html`<${CalcCell} key=${f} field=${f} tasks=${list} calc=${settings.calcs[f] || null} onSet=${onSetCalc} />`)}
      </tr></tfoot>
    </table>
    ${menu && !menu.filter ? html`<${ColumnMenu} anchor=${menu.anchor} field=${menuField} sort=${sort} onSortChange=${onSortChange}
      groupBy=${groupBy} onGroupByChange=${setGroupBy} onHide=${onHide} onClose=${() => setMenu(null)}
      onFilter=${filters && onFiltersChange ? (field) => setMenu({ ...menu, filter: true, field }) : null} />` : null}
    ${menu && menu.filter ? html`<${FilterMenu} anchor=${menu.anchor} filters=${normalizeFilters(filters)} onChange=${onFiltersChange}
      onClose=${() => setMenu(null)} initialKey=${menuField} locked=${Object.keys(lock || {})} />` : null}
  </div>`;
}

// ─── «···» view options ──────────────────────────────────────────────────────

export function ViewOptions({ settingsKey = 'backlog', lock = EMPTY_LOCK, compact = false, groupBy: groupProp, onGroupByChange }) {
  const pop = usePopover();
  const [step, setStep] = useState(null); // null | 'props' | 'group'
  const [settings, setSettings] = useTableSettings(settingsKey);
  const wanted = groupProp !== undefined ? groupProp : settings.groupBy;
  const groupBy = wanted && wanted in (lock || {}) ? null : wanted;
  const setGroup = (g) => (onGroupByChange ? onGroupByChange(g) : setSettings({ groupBy: g }));
  const close = () => { pop.close(); setStep(null); };
  const base = (compact ? TH.COMPACT_FIELDS : TH.TABLE_FIELDS).filter((k) => !(k in (lock || {})));
  const shown = TH.visibleColumns({ hidden: settings.hidden, lock, compact });
  const groupLabel = (TH.GROUP_OPTIONS.find((o) => o.key === groupBy) || TH.GROUP_OPTIONS[0]).label;
  let items, header = null, label = 'Настройки представления';
  const back = html`<button type="button" class="menu-item menu-back" onClick=${() => setStep(null)}>
    <span class="menu-icon"><${UiIcon} name="chevron-left" size=${18} /></span><span class="menu-label muted">Настройки представления</span></button>`;
  if (step === 'props') {
    header = back;
    label = 'Свойства';
    items = [
      { type: 'section', label: 'Свойства в таблице' },
      ...base.map((k) => ({
        key: k, label: FIELD_BY_KEY[k].label, icon: fieldIcon(k), toggle: true, checked: shown.includes(k), keepOpen: true,
        disabled: k === 'title', title: k === 'title' ? 'Название всегда видно' : undefined,
        onSelect: () => setSettings({ hidden: TH.toggleHidden(getTableSettings(settingsKey).hidden, k) }),
      })),
      { type: 'sep' },
      { key: 'show-all', icon: 'eye', label: 'Показать все', keepOpen: true, onSelect: () => setSettings({ hidden: [] }) },
      { key: 'hide-all', icon: 'minus', label: 'Скрыть все', keepOpen: true, onSelect: () => setSettings({ hidden: base.filter((k) => k !== 'title') }) },
    ];
  } else if (step === 'group') {
    header = back;
    label = 'Группировка';
    items = [
      { type: 'section', label: 'Группировать по' },
      ...TH.GROUP_OPTIONS.filter((o) => !o.key || !(o.key in (lock || {}))).map((o) => ({
        key: o.key || 'none', label: o.label, radio: true, checked: groupBy === o.key, selected: groupBy === o.key,
        onSelect: () => { setGroup(o.key); close(); },
      })),
    ];
  } else {
    items = [
      { type: 'section', label: 'Представление «Таблица»' },
      { key: 'props', icon: 'eye', label: 'Свойства', hint: `${shown.length} из ${base.length}`, keepOpen: true, onSelect: () => setStep('props') },
      { key: 'group', icon: 'table', label: 'Группировка', hint: groupLabel, keepOpen: true, onSelect: () => setStep('group') },
      { type: 'sep' },
      { key: 'xlsx', icon: 'download', label: 'Скачать Excel', desc: 'Все задачи базы, включая архив', href: actions.exportUrl({ archived: true }), download: '' },
    ];
  }
  return html`<button type="button" ref=${pop.anchorRef} class=${'icon-btn' + (pop.open ? ' is-open' : '')} title="Настройки представления"
      aria-label="Настройки представления" aria-haspopup="menu" aria-expanded=${pop.open ? 'true' : 'false'}
      onClick=${() => { if (pop.open) close(); else { setStep(null); pop.show(); } }}>
      <${UiIcon} name="more-horizontal" size=${18} /></button>
    ${pop.open ? html`<${Popover} anchor=${pop.anchorRef} placement="bottom-end" className="menu kt-view-menu" role="presentation" onClose=${close}>
      <${Menu} key=${step || 'root'} items=${items} header=${header} label=${label} onClose=${close} />
    </${Popover}>` : null}`;
}

// ─── the page ────────────────────────────────────────────────────────────────

/** Filtered + sorted tasks, memoized on the filter/sort VALUES (the route object changes with ?task=). */
export function useTableData(filters, sort) {
  const all = useTasks();
  const dicts = useDicts();
  const today = useToday();
  const fk = TH.filtersKey(filters);
  const sk = sort ? sort.key + ':' + sort.dir : '';
  const tasks = useMemo(() => sortTasks(applyFilters(all, filters, dicts, today), sort || { key: 'rank' }, dicts), [all, fk, dicts, today, sk]);
  const archivedHidden = useMemo(() => TH.archivedHiddenCount(all, filters, dicts, today), [all, fk, dicts, today]);
  const ids = useMemo(() => tasks.map((t) => t.id), [tasks]);
  return { tasks, archivedHidden, ids };
}

export default function View() {
  const [filters, setFilters] = useFilters();
  const [sort, setSort] = useSortParam();
  const { tasks, archivedHidden, ids } = useTableData(filters, sort);
  usePeekList(ids);
  const filtered = activeFilterCount(filters) > 0;
  return html`<${Page} icon="✅" title="Задачи" db fill
    description="Все задачи команды КЧ — одна база, три представления. Личные страницы показывают эту же базу.">
    <${DatabaseBlock} activeView="table" fill showSort sort=${sort} onSortChange=${setSort}
      toolbarExtra=${html`<${ViewOptions} settingsKey="backlog" />`}>
      <${TaskTable} tasks=${tasks} filters=${filters} onFiltersChange=${setFilters} sort=${sort} onSortChange=${setSort}
        archivedHidden=${archivedHidden} onShowArchived=${() => setFilters({ ...filters, archived: 'show' })}
        onResetFilters=${filtered ? () => setFilters({}) : null} settingsKey="backlog" />
    </${DatabaseBlock}>
  </${Page}>`;
}
