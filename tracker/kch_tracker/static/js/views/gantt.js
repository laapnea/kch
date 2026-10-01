/**
 * views/gantt.js — «Задачи · Хронология» (#/gantt): the Notion TIMELINE view of the «Задачи» database
 * (NOTION.md §3 «Хронология»; team requirement #3 «Гант из бэклога с фильтрами»).
 *
 *   export default function View({route})
 *       Page «✅ Задачи» → DatabaseBlock (tab «Хронология», the same URL-synced FilterPills / FilterMenu / search as
 *       the table — #/gantt?owner=Аида works) → Timeline. «Создать» makes a task planned from today (3 days).
 *   export function Timeline({tasks, allTasks?, embedded=false, lock={}})
 *       The timeline block itself (reusable, e.g. inside a person page's linked view: pass the filtered tasks;
 *       embedded → fixed height instead of filling the page; lock={owner} → no «Ответственный» grouping, the
 *       page's DatabaseBlock «Создать» carries the owner in its newDefaults). View options come from useGanttPrefs().
 *   export function timelineMenu(prefs, {mobile, lock}) → Menu items for the DatabaseBlock «···» button
 *       (Группировка: Нет / Стрим / Ответственный · Цвет полос: Стрим / Статус · Порядок строк · «Без сроков» ·
 *       «Связи» · «Показать таблицу»)
 *   export function useGanttPrefs() → [prefs, setGanttPrefs(patch)]   (localStorage 'kch_gantt', shared by all
 *       timelines of the tab; shape: gantt-helpers.js DEFAULT_PREFS)
 *
 * Timeline anatomy (app.css .tl-* primitives + css/views/gantt.css):
 *   controls: visible months «Сентябрь — октябрь 2026», «Без сроков · N», scale «Дни / Недели / Месяцы», ‹ «Сегодня» ›,
 *             switch «Показать таблицу» (left property table: Задача · Ответственный · Статус, editable cells)
 *   ONE scroll container (.tl-scroll) for both axes: sticky left table + sticky two-row header (months with a
 *   sticky label, days/weeks/months), CSS-background day grid + weekend fill, red «today» line and bubble,
 *   absolutely positioned rows (translateY) → bars 28 px in the Notion tag color of the stream / status with the
 *   title inside (or beside a short bar), ◆ milestones for deadline-only tasks, dotted red deadline tick,
 *   overdue = red outline + clock, final statuses faded, ⚠ soft warnings, grey dependency arrows (T-n in
 *   «Зависит от»; a conflict = a short orange dashed drop, explained by the legend next to the title), out-of-range
 *   chips («← 12 мар»), edge chips for bars scrolled out of view («← 12 сен · …» / «… 5 окт →», click jumps there),
 *   «Без сроков» group at the bottom (hover shows a ghost bar,
 *   click plans the task there). Rows above WINDOW_MIN are windowed (only rows near the viewport render);
 *   the range grows when you scroll near its ends (Notion's endless timeline).
 *   Row DOM order is STABLE (by id): a teammate's move changes only styles, so it animates (.is-flash
 *   transitions) and keyboard focus survives re-sorting.
 * Editing: pointer drag moves a bar, its edges resize it (snap to days, ghost of the old place + date label, Esc
 *   cancels, auto-scroll at the edges); touch: long-press (350 ms) starts the drag so a swipe still scrolls.
 *   Keyboard on a focused bar: Enter/Space opens the peek, ←/→ move by a day, Shift+←/→ change the end,
 *   ↑/↓ go to the previous / next bar. Commits go through actions.updateTask (CAS: the server compares «from»);
 *   if a teammate changed the same dates while you were dragging, the drop is cancelled with a toast.
 *   Hover (or keyboard focus) shows a card: title, dates + duration, deadline + «Когда», status, owner, warnings.
 *   Click → side peek (usePeekList publishes the visible order for ‹ ›).
 */
import { html, useState, useEffect, useLayoutEffect, useRef, useMemo } from '../lib/h.js';
import { store, useTasks, useDicts, useToday, useTask, useRecentlyChanged } from '../core/store.js';
import { useFilters, openTask } from '../core/router.js';
import * as actions from '../core/actions.js';
import { visibleTask } from '../core/reducer.js';
import {
  NONE, applyFilters, activeFilterCount, addDays, taskFlags, whenText,
} from '../core/model.js';
import { buildTimeline, layoutBars, taskSpan, rowsHeight, dateToX, xToDate } from '../core/gantt-layout.js';
import { ensureCss } from '../lib/css.js';
import { Page } from '../components/page.js';
import { DatabaseBlock } from '../components/database.js';
import { EmptyState } from '../components/empty-state.js';
import { usePeekList } from '../components/side-peek.js';
import { EditableCell } from '../components/property-editors.js';
import { Tag } from '../components/tag.js';
import { PersonChip } from '../components/person-chip.js';
import { UiIcon } from '../components/ui-icons.js';
import { MenuButton, Portal } from '../components/menu.js';
import { Toggle } from '../components/toggle.js';
import { useIsMobile } from '../components/theme.js';
import { memo } from '../components/memo.js';
import { whenClass } from '../components/ui-helpers.js';
import * as H from './gantt-helpers.js';

let cssReady = false;
const cssPromise = ensureCss('css/views/gantt.css').then(() => { cssReady = true; });

const LONG_PRESS_MS = 350;
const OVERSCAN = 800;
const WIN_STEP = 200;
const HOVER_DELAY = 450;

// ─── view options (localStorage, shared by every timeline in the tab) ────────

const PREFS_KEY = 'kch_gantt';
let prefs = null;
const prefSubs = new Set();

function loadPrefs() {
  if (prefs) return prefs;
  let raw = null;
  try { raw = JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(PREFS_KEY)) || 'null'); } catch (e) { raw = null; }
  prefs = H.normalizePrefs(raw);
  return prefs;
}

export function setGanttPrefs(patch) {
  prefs = H.normalizePrefs({ ...loadPrefs(), ...(patch || {}) });
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* private mode */ }
  for (const fn of [...prefSubs]) fn(prefs);
}

export function useGanttPrefs() {
  const [p, setP] = useState(loadPrefs);
  useEffect(() => {
    prefSubs.add(setP);
    if (p !== prefs) setP(prefs);
    return () => { prefSubs.delete(setP); };
  }, []);
  return [p, setGanttPrefs];
}

export function timelineMenu(p, { mobile = false, lock = {} } = {}) {
  const set = setGanttPrefs;
  const radio = (key, v, label) => ({
    key: key + ':' + v, label, radio: true, checked: p[key] === v, selected: p[key] === v, keepOpen: true,
    onSelect: () => set({ [key]: v }),
  });
  const tableOn = mobile ? p.tableMobile : p.table;
  return [
    { type: 'section', label: 'Группировка' },
    radio('group', 'none', 'Без группировки'),
    radio('group', 'stream', 'Стрим'),
    ...(lock && lock.owner != null ? [] : [radio('group', 'owner', 'Ответственный')]),
    { type: 'section', label: 'Цвет полос' },
    radio('color', 'stream', 'По стриму'),
    radio('color', 'status', 'По статусу'),
    { type: 'section', label: 'Порядок строк' },
    radio('order', 'start', 'По дате начала'),
    radio('order', 'manual', 'Как в таблице'),
    { type: 'sep' },
    { key: 'undated', label: 'Без сроков', desc: 'Задачи без дат — списком внизу', toggle: true, checked: p.undated, keepOpen: true, onSelect: () => set({ undated: !p.undated }) },
    { key: 'deps', label: 'Связи', desc: 'Стрелки по «Зависит от»', toggle: true, checked: p.deps, keepOpen: true, onSelect: () => set({ deps: !p.deps }) },
    { key: 'table', label: 'Показать таблицу', toggle: true, checked: tableOn, keepOpen: true, onSelect: () => set(mobile ? { tableMobile: !p.tableMobile } : { table: !p.table }) },
  ];
}

// ─── small pieces ────────────────────────────────────────────────────────────

function reducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
}

function cssEsc(s) { return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"'); }

function barEq(x, y) {
  return x === y || (!!x && !!y && x.x === y.x && x.w === y.w && x.milestone === y.milestone
    && x.clippedLeft === y.clippedLeft && x.clippedRight === y.clippedRight && x.invalid === y.invalid);
}

function GroupHead({ row, group }) {
  const label = row.undated || row.value === NONE
    ? html`<span class="tl-group-name muted">${row.label}</span>`
    : group === 'owner' ? html`<${PersonChip} name=${row.value} />`
      : html`<${Tag} kind="stream" value=${row.value} />`;
  return html`<button type="button" class="nt-group-toggle" data-group-toggle=${row.value}
      aria-expanded=${row.collapsed ? 'false' : 'true'} aria-label=${(row.collapsed ? 'Развернуть группу ' : 'Свернуть группу ') + row.label}>
      <${UiIcon} name="triangle-right" size=${14} /></button>
    ${label}<span class="nt-group-count">${row.count}</span>`;
}

const groupEq = (a, b) => a.row.y === b.row.y && a.row.count === b.row.count && a.row.collapsed === b.row.collapsed
  && a.row.label === b.row.label && a.group === b.group && a.labelled === b.labelled;

const GridGroupRow = memo(function GridGroupRow({ row, group, labelled }) {
  return html`<div class="tl-row tl-row--group" style=${`transform:translateY(${row.y}px)`} data-group=${row.value}>
    ${labelled ? html`<div class=${'tl-group-label nt-group' + (row.collapsed ? ' is-collapsed' : '')}><${GroupHead} row=${row} group=${group} /></div>` : null}
  </div>`;
}, groupEq);

const LeftGroupRow = memo(function LeftGroupRow({ row, group }) {
  return html`<div class=${'tl-left-row tl-left-row--group nt-group' + (row.collapsed ? ' is-collapsed' : '')} style=${`transform:translateY(${row.y}px)`} data-group=${row.value}>
    <${GroupHead} row=${row} group=${group} /></div>`;
}, (a, b) => groupEq({ ...a, labelled: true }, { ...b, labelled: true }));

const LeftRow = memo(function LeftRow({ row, index }) {
  const t = row.task;
  return html`<div class=${'tl-left-row' + (t.archived ? ' is-archived' : '') + (t._pending ? ' is-pending' : '')}
      style=${`transform:translateY(${row.y}px)`} data-task-id=${t.id} data-index=${index + 1}>
    <${EditableCell} as="div" task=${t} field="title" class="tl-lc tl-lc--title" />
    <${EditableCell} as="div" task=${t} field="owner" class="tl-lc tl-lc--owner" />
    <${EditableCell} as="div" task=${t} field="status" class="tl-lc tl-lc--status" />
  </div>`;
}, (a, b) => a.row.task === b.row.task && a.row.y === b.row.y && a.index === b.index);

// one timeline row (grid side): bar / milestone / labels / deadline tick / drag preview / ghost
const GridRow = memo(function GridRow({ row, color, drag, ghostIso, tl, today, dicts, first, scale }) {
  const task = row.task;
  const flash = useRecentlyChanged(task.id);
  const f = taskFlags(task, dicts, today);
  const title = task.title || 'Без названия';
  let bar = row.bar;
  let preview = null;
  if (drag && bar) {
    preview = H.previewSpan(task, drag.mode, drag.delta);
    const g = preview && H.spanGeometry(tl, preview);
    if (g) bar = { ...bar, x: g.x, w: g.w, clippedLeft: false, clippedRight: false };
  }
  const span = bar ? (preview || taskSpan(task)) : null;
  const rowCls = ['tl-row', row.undated && 'tl-row--undated', flash && 'is-flash', drag && 'is-drag-row'].filter(Boolean).join(' ');
  const warns = bar ? H.barWarnings(task, row, dicts, today) : [];
  const state = [f.overdue && 'is-overdue', f.final && 'is-final', task.archived && 'is-archived', task._pending && 'is-pending',
    drag && 'is-dragging', flash && 'is-flash'];
  const label = `${task.id} ${title}: ${span ? (span.milestone ? 'дедлайн ' + H.spanText(span) : H.spanText(span)) : ''}${f.overdue ? ', просрочена' : ''}`;
  let body = null;
  let outside = null;
  if (bar && bar.milestone) {
    body = html`<span key="m" class=${['tl-milestone', 'tl-milestone--' + color, ...state].filter(Boolean).join(' ')}
      style=${`left:${bar.x}px`} data-bar="" data-task-id=${task.id} role="button" tabindex="0" aria-label=${label}
      aria-keyshortcuts="Enter ArrowLeft ArrowRight"></span>`;
    outside = html`<span key="o" class=${'tl-outside-label' + (f.overdue ? ' is-overdue' : '')} style=${`left:${bar.x + 8}px`}>
      ${title}<span class="tl-outside-meta"> · дедлайн ${H.shortDate(task.deadline)}</span></span>`;
  } else if (bar) {
    const inside = H.labelFits(title, bar.w) || bar.w >= 160;
    const cls = ['tl-bar', 'tl-bar--' + color, bar.clippedLeft && 'is-clipped-l', bar.clippedRight && 'is-clipped-r',
      bar.invalid && 'is-invalid', bar.w < 24 && 'is-tiny', ...state].filter(Boolean).join(' ');
    body = html`<div key="b" class=${cls} style=${`left:${bar.x}px;width:${bar.w}px;--bw:${bar.w}px`} data-bar="" data-task-id=${task.id}
        role="button" tabindex="0" aria-label=${label} aria-keyshortcuts="Enter ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight">
      <span class="tl-bar-handle tl-bar-handle--start" aria-hidden="true"></span>
      <span class="tl-bar-content">
        ${f.overdue ? html`<${UiIcon} name="clock" size=${14} class="tl-bar-icon" />` : null}
        ${warns.length ? html`<span class="warn-mark tl-bar-warn" aria-hidden="true"><${UiIcon} name="warning" size=${13} /></span>` : null}
        <span class="tl-bar-label">${inside ? title : ''}</span></span>
      <span class="tl-bar-handle tl-bar-handle--end" aria-hidden="true"></span>
    </div>`;
    if (!inside) {
      outside = html`<span key="o" class=${'tl-outside-label' + (f.overdue ? ' is-overdue' : '') + (f.final ? ' is-final' : '')}
        style=${`left:${bar.x + bar.w + 2}px`}>${title}</span>`;
    }
  }
  const ghost = drag && row.bar ? html`<span key="g" class=${row.bar.milestone ? 'tl-milestone-ghost' : 'tl-bar-ghost'}
    style=${row.bar.milestone ? `left:${row.bar.x}px` : `left:${row.bar.x}px;width:${row.bar.w}px`} aria-hidden="true"></span>` : null;
  const dragX = bar ? (bar.milestone ? bar.x - 12 : bar.x) : 0;
  const dragLabel = drag && bar ? html`<span key="dl" class=${'tl-drag-label' + (first ? ' is-below' : '')} style=${`left:${dragX}px`} data-x=${dragX}>
    ${span.milestone ? 'Дедлайн ' + H.spanText(span) : H.spanText(span) + ' · ' + H.durationText(span)}</span>` : null;
  const deadline = bar && !bar.milestone && row.deadlineX != null
    ? html`<span key="d" class="tl-deadline" style=${`left:${row.deadlineX - 1}px`} title=${'Дедлайн ' + H.shortDate(task.deadline)}></span>` : null;
  let off = null;
  if (row.outOfRange) {
    const s = taskSpan(task);
    const iso = s ? (row.outOfRange === 'before' ? s.end : s.start) : null;
    off = html`<div key="x" class=${'tl-offscreen-wrap tl-offscreen-wrap--' + row.outOfRange}>
      <button type="button" class=${'tl-offscreen tl-offscreen--' + row.outOfRange} data-goto=${iso} title=${'Показать: ' + H.spanText(s)}>
      ${row.outOfRange === 'before' ? '← ' : ''}${H.shortDate(iso)} · ${title}${row.outOfRange === 'after' ? ' →' : ''}</button></div>`;
  }
  // the bar is scrolled out of view (TimelineBody.applyShifts sets data-off="l|r" on the row): a chip at that edge
  // says where it is and jumps there — rows no longer look empty in «Дни» (UX review #12)
  let edge = null;
  if (bar && !drag && !row.outOfRange && span) {
    edge = html`<div key="e" class="tl-edge-wrap">
      <button type="button" class="tl-offscreen tl-edge tl-edge--before" data-goto=${span.start} tabindex="-1"
        title=${'Показать: ' + H.spanText(span)}><span aria-hidden="true">←</span><span class="tl-edge-text">${H.shortDate(span.end)} · ${title}</span></button>
      <button type="button" class="tl-offscreen tl-edge tl-edge--after" data-goto=${span.start} tabindex="-1"
        title=${'Показать: ' + H.spanText(span)}><span class="tl-edge-text">${H.shortDate(span.start)} · ${title}</span><span aria-hidden="true">→</span></button></div>`;
  }
  let ghostBar = null;
  if (row.undated && ghostIso) {
    const g = H.spanGeometry(tl, { start: H.scheduleFromDay(ghostIso, scale).start_date, end: H.scheduleFromDay(ghostIso, scale).end_date });
    if (g) {
      ghostBar = html`<span key="gh" class="tl-plan-ghost" style=${`left:${g.x}px;width:${g.w}px`} aria-hidden="true">
        <span class="tl-bar-label">${title}</span></span>`;
    }
  }
  return html`<div class=${rowCls} style=${`transform:translateY(${row.y}px)`} data-task-id=${task.id}
      data-undated=${row.undated ? '' : undefined} data-bx=${edge ? bar.x : undefined} data-bw=${edge ? (bar.milestone ? 0 : bar.w) : undefined}>
    ${ghost}${deadline}${body}${outside}${dragLabel}${off}${edge}${ghostBar}
  </div>`;
}, (a, b) => a.row.task === b.row.task && a.row.y === b.row.y && barEq(a.row.bar, b.row.bar)
  && a.row.deadlineX === b.row.deadlineX && a.row.depWarn === b.row.depWarn && a.row.outOfRange === b.row.outOfRange
  && a.color === b.color && a.drag === b.drag && a.ghostIso === b.ghostIso && a.tl === b.tl && a.today === b.today
  && a.dicts === b.dicts && a.first === b.first && a.scale === b.scale);

/** What the dependency lines mean (they used to be «unexplained long orange lines» — UX review #5). */
function DepLegend({ conflicts }) {
  return html`<span class="tl-legend" role="note"
      title="Связи строятся по полю «Зависит от». Стрелка ведёт от конца задачи, от которой зависит эта, к её началу. Оранжевый пунктир — задача начата раньше, чем закончилась её зависимость. Скрыть связи можно в меню «···».">
    <span class="tl-legend-item"><svg class="tl-legend-key" width="22" height="10" viewBox="0 0 22 10" aria-hidden="true">
      <path class="tl-dep" d="M1 5H15" /><path class="tl-dep-head" d="M14 1L20 5L14 9Z" /></svg>зависит от</span>
    ${conflicts ? html`<span class="tl-legend-item is-conflict"><svg class="tl-legend-key" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path class="tl-dep" d="M6 0V7" /><path class="tl-dep-head" d="M2 6L6 12L10 6Z" /></svg>начата до конца зависимости</span>` : null}
  </span>`;
}

const Header = memo(function Header({ tl }) {
  const cells = useMemo(() => H.headerCells(tl), [tl]);
  const months = useMemo(() => H.headerMonths(tl), [tl]);
  return html`<div class="tl-header" aria-hidden="true">
    <div class="tl-months">${months.map((m) => html`<div key=${m.key} class="tl-month" style=${`left:${m.x}px;width:${m.w}px`}>
      <span class="tl-month-label">${m.label}</span></div>`)}</div>
    <div class="tl-days">
      ${cells.map((c) => html`<span key=${c.key} class=${'tl-day' + (c.isWeekend ? ' is-weekend' : '') + (c.isToday ? ' is-today' : '')}
        style=${`left:${c.x}px;width:${c.w}px`} title=${c.title} data-today=${c.todayAt || undefined}>${c.label}</span>`)}
      ${tl.todayX != null ? html`<span class="tl-today-bubble" style=${`left:${tl.todayX}px`}>${H.shortDate(tl.today)}</span>` : null}
    </div>
  </div>`;
});

function HoverCard({ hover, scope, dicts, today }) {
  const task = useTask(hover.id);
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !hover.el || !hover.el.isConnected) return;
    const r = hover.el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = el.offsetWidth, h = el.offsetHeight;
    const ax = hover.x != null ? hover.x - 24 : r.left;
    const left = Math.max(8, Math.min(ax, vw - w - 8));
    let top = r.bottom + 8;
    if (top + h > vh - 8) top = Math.max(8, r.top - 8 - h);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    el.style.visibility = 'visible';
  });
  if (!task) return null;
  const span = taskSpan(task);
  const f = taskFlags(task, dicts, today);
  const warns = H.barWarnings(task, null, dicts, today);
  const when = task.deadline ? whenText(task.deadline, today) : '';
  return html`<${Portal} scope=${scope}>
    <div class="tl-card" ref=${ref} role="tooltip" id="tl-hovercard" style="visibility:hidden">
      <div class="tl-card-title"><span class="nt-id">${task.id}</span><span class="tl-card-name">${task.title || 'Без названия'}</span></div>
      ${span && !span.milestone ? html`<div class="tl-card-line"><${UiIcon} name="calendar" size=${14} />
        <span>${H.spanText(span)}</span><span class="faint">· ${H.durationText(span)}</span></div>` : null}
      ${task.deadline ? html`<div class="tl-card-line"><${UiIcon} name="flag" size=${14} />
        <span>Дедлайн ${H.shortDate(task.deadline)}</span>${when ? html`<span class=${'when ' + whenClass(task, dicts, today)}>· ${when}</span>` : null}</div>` : null}
      <div class="tl-card-props">
        <${Tag} kind="status" value=${task.status} size="sm" empty=${html`<span class="faint">Без статуса</span>`} />
        <${PersonChip} name=${task.owner} size="sm" empty=${html`<span class="faint">Без исполнителя</span>`} />
        <${Tag} kind="stream" value=${task.stream} size="sm" />
      </div>
      ${f.overdue ? html`<div class="tl-card-line text--red"><${UiIcon} name="clock" size=${14} />Просрочена</div>` : null}
      ${warns.map((w) => html`<div key=${w} class="tl-card-line tl-card-warn"><span class="warn-mark"><${UiIcon} name="warning" size=${14} /></span>${w}</div>`)}
      ${hover.focus ? html`<div class="tl-card-hint">Enter — открыть · ←/→ — сдвинуть на день · Shift+←/→ — конец</div>` : null}
    </div>
  </${Portal}>`;
}

// ─── the timeline ────────────────────────────────────────────────────────────

export function Timeline(props) {
  const [ready, setReady] = useState(cssReady);
  useEffect(() => { if (!ready) cssPromise.then(() => setReady(true)); }, []);
  return ready ? html`<${TimelineBody} ...${props} />` : html`<div class=${'tl tl--loading' + (props.embedded ? ' tl--embedded' : '')} aria-busy="true"></div>`;
}

function TimelineBody({ tasks, allTasks = null, embedded = false, lock = {} }) {
  const dicts = useDicts();
  const today = useToday();
  const [p, setPrefs] = useGanttPrefs();
  const mobile = useIsMobile();
  const showTable = mobile ? p.tableMobile : p.table;
  const scale = p.scale;
  const ppd = H.TL_SCALES[scale].ppd;

  const rootRef = useRef(null);
  const scrollRef = useRef(null);
  const canvasRef = useRef(null);
  const leftRef = useRef(null);
  const anchorRef = useRef({ iso: today, frac: 0.22, rows: true });   // initial scroll: today near the left
  const viewRef = useRef(null);                            // last visible start {iso, off}
  const dragRef = useRef(null);
  const suppressClick = useRef(false);
  const focusId = useRef(null);
  const extending = useRef(false);
  const prevTable = useRef(showTable);
  const hoverTimer = useRef(0);

  const [range, setRange] = useState(() => H.planRange({
    tasks, today, viewportDays: Math.ceil((typeof window !== 'undefined' ? window.innerWidth : 1200) / ppd),
  }));
  const [win, setWin] = useState({ top: 0, h: 900 });
  const [title, setTitle] = useState('');
  const [drag, setDrag] = useState(null);       // {id, mode, delta}
  const [ghost, setGhost] = useState(null);     // {id, iso}  — undated row «plan here» preview
  const [hover, setHover] = useState(null);     // {id, el, x?, focus?}

  const tl = useMemo(() => buildTimeline({ from: range.from, to: range.to, scale, today, pxPerDay: ppd }),
    [range.from, range.to, scale, today, ppd]);

  // a locked field (a person page: owner) is one value for every row — grouping by it would be one group
  const group = p.group === 'owner' && lock && lock.owner != null ? 'none' : p.group;
  const collapsed = (group !== 'none' && p.collapsed[group]) || [];
  const collapsedKey = collapsed.join('\u0001');
  const lookup = allTasks || tasks;
  const base = useMemo(() => layoutBars(tasks, tl, {
    groupBy: group, dicts, collapsed, order: p.order === 'manual' ? 'input' : 'start', allTasks: lookup,
    rowHeight: H.ROW_H, groupHeight: H.GROUP_H,
  }), [tasks, tl, group, collapsedKey, dicts, p.order, lookup]);
  const undatedAll = useMemo(() => tasks.filter((t) => !taskSpan(t)), [tasks]);
  const rows = useMemo(() => H.appendUndated(base, p.undated ? undatedAll : [], { open: p.undatedOpen }),
    [base, undatedAll, p.undated, p.undatedOpen]);
  const rowsById = useMemo(() => {
    const m = new Map();
    for (const r of rows) if (r.type === 'task') m.set(r.id, r);
    return m;
  }, [rows]);
  const links = useMemo(() => (p.deps ? H.depLinks(rows, { rowHeight: H.ROW_H }) : []), [rows, p.deps]);
  const colorOf = useMemo(() => {
    const cache = new Map();
    return (t) => {
      const k = p.color === 'status' ? t.status : t.stream;
      if (!cache.has(k)) cache.set(k, H.colorNameFor(t, p.color, dicts));
      return cache.get(k);
    };
  }, [p.color, dicts]);
  const peekIds = useMemo(() => rows.filter((r) => r.type === 'task').map((r) => r.id), [rows]);
  usePeekList(peekIds);

  const gridH = rowsHeight(rows);

  // live values for event handlers (stable closures read them)
  const live = useRef({});
  live.current = { tl, rows, rowsById, ppd, range, tasks, today, scale, p, showTable, setPrefs };

  // ── measuring & scrolling ──
  // Bars scrolled past their start keep the (sticky) title in the visible part: only the few bars that straddle
  // the visible start get --tl-shift (a canvas-wide custom property restyled every node on each frame: 150 ms).
  // The same pass (a handful of rows are rendered) also marks rows whose bar is scrolled out of view (data-off →
  // the edge chip), hides outside labels that start under the sticky table (no half words at its edge) and keeps
  // the drag date label in the visible grid. Data attributes: Preact never rewrites them on a row re-render.
  const x0Ref = useRef(0);
  const x1Ref = useRef(Infinity);
  const applyShifts = () => {
    const cv = canvasRef.current;
    if (!cv) return;
    const x0 = x0Ref.current;
    const x1 = x1Ref.current;
    for (const b of cv.querySelectorAll('.tl-bar')) {
      const bx = parseFloat(b.style.left) || 0, bw = parseFloat(b.style.width) || 0;
      const shift = x0 > bx && x0 < bx + bw ? Math.round(x0 - bx) : 0;
      const cur = b.style.getPropertyValue('--tl-shift');
      if (shift) { if (cur !== shift + 'px') b.style.setProperty('--tl-shift', shift + 'px'); } else if (cur) b.style.removeProperty('--tl-shift');
    }
    for (const r of cv.querySelectorAll('.tl-row[data-bx]')) {
      const bx = Number(r.dataset.bx), bw = Number(r.dataset.bw) || 0;
      const off = bx + bw < x0 + 2 ? 'l' : bx > x1 - 2 ? 'r' : '';
      if ((r.dataset.off || '') !== off) { if (off) r.dataset.off = off; else delete r.dataset.off; }
    }
    for (const l of cv.querySelectorAll('.tl-outside-label')) {
      const under = (parseFloat(l.style.left) || 0) < x0 + 2;
      if (under !== l.hasAttribute('data-under')) l.toggleAttribute('data-under', under);
    }
    for (const l of cv.querySelectorAll('.tl-drag-label[data-x]')) {
      const want = Math.max(Number(l.dataset.x) || 0, x0 + 6) + 'px';
      if (l.style.left !== want) l.style.left = want;
    }
  };
  useLayoutEffect(applyShifts);   // a re-render rewrites the bar's style attribute

  const measure = () => {
    const el = scrollRef.current;
    const cv = canvasRef.current;
    const lt = leftRef.current;
    return {
      scrollLeft: el ? el.scrollLeft : 0, scrollTop: el ? el.scrollTop : 0,
      clientW: el ? el.clientWidth : 0, clientH: el ? el.clientHeight : 0,
      canvasLeft: cv ? cv.offsetLeft : 0, stickyW: lt ? lt.offsetWidth : 0,
    };
  };

  const scrollToDate = (iso, frac = 0.25, smooth = true, rowsToo = false) => {
    const el = scrollRef.current;
    const L = live.current;
    if (!el) return;
    if (iso < L.tl.from || iso > L.tl.to) {
      anchorRef.current = { iso, frac, rows: rowsToo };
      setRange(H.includeDate(L.range, iso, 21));
      return;
    }
    const m = measure();
    const left = H.scrollLeftFor({ canvasLeft: m.canvasLeft, x: dateToX(L.tl, iso) + L.ppd / 2, stickyW: m.stickyW, clientW: m.clientW, frac });
    let top = m.scrollTop;
    if (rowsToo) {
      const g = H.visibleGrid({ ...m, scrollLeft: left });
      const r = H.firstRowInView(L.rows, g.x0, g.x1);
      if (r && (r.y < m.scrollTop || r.y > m.scrollTop + m.clientH - 120)) top = Math.max(0, r.y - H.ROW_H);
    }
    if (smooth && !reducedMotion() && el.scrollTo) el.scrollTo({ left, top, behavior: 'smooth' });
    else { el.scrollLeft = left; el.scrollTop = top; }
  };

  const page = (dir) => {
    const el = scrollRef.current;
    if (!el) return;
    const m = measure();
    const dx = Math.round((m.clientW - m.stickyW) * 0.7) * dir;
    if (!reducedMotion() && el.scrollBy) el.scrollBy({ left: dx, behavior: 'smooth' });
    else el.scrollLeft += dx;
  };

  const changeScale = (s) => {
    if (s === scale || !H.TL_SCALES[s]) return;
    const m = measure();
    const { x0, x1 } = H.visibleGrid(m);
    const center = xToDate(tl, Math.max(0, (x0 + x1) / 2));
    const nppd = H.TL_SCALES[s].ppd;
    anchorRef.current = { iso: center, frac: 0.5 };
    setRange(H.planRange({ tasks, today, viewportDays: Math.ceil(Math.max(300, m.clientW - m.stickyW) / nppd), center }));
    setPrefs({ scale: s });
  };

  const toggleTable = (on) => {
    const m = measure();
    const { x0 } = H.visibleGrid(m);
    const iso = xToDate(tl, Math.max(0, x0));
    anchorRef.current = { iso, off: Math.max(0, x0) - dateToX(tl, iso) };
    setPrefs(mobile ? { tableMobile: on } : { table: on });
  };

  const onScrollFrame = () => {
    const el = scrollRef.current;
    const L = live.current;
    if (!el || !L.tl) return;
    const m = measure();
    el.classList.toggle('is-scrolled-x', m.scrollLeft > 0);
    const q = Math.floor(m.scrollTop / WIN_STEP) * WIN_STEP;
    setWin((w) => (w.top === q && w.h === m.clientH ? w : { top: q, h: m.clientH }));
    const { x0, x1 } = H.visibleGrid(m);
    x0Ref.current = x0;
    x1Ref.current = x1;
    applyShifts();
    const t = H.visibleTitle(L.tl, x0, x1);
    setTitle((cur) => (cur === t ? cur : t));
    const iso = xToDate(L.tl, Math.max(0, x0));
    viewRef.current = { iso, off: Math.max(0, x0) - dateToX(L.tl, iso) };
    // endless timeline: grow the range near its ends (never while dragging — the drag math is in px)
    if (extending.current || (dragRef.current && dragRef.current.active) || anchorRef.current) return;
    const vis = Math.max(200, x1 - x0);
    const days = Math.ceil((vis * 1.5) / L.ppd);
    if (x0 < vis * 0.5) {
      const next = H.extendRange(L.range, 'before', days);
      if (next !== L.range) { extending.current = true; anchorRef.current = { ...viewRef.current }; setRange(next); }
    } else if (x1 > L.tl.width - vis * 0.5) {
      const next = H.extendRange(L.range, 'after', days);
      if (next !== L.range) { extending.current = true; setRange(next); }
    }
  };

  // restore the anchored date after the range / scale / table width changed (and the initial «today» scroll)
  useLayoutEffect(() => {
    extending.current = false;
    let a = anchorRef.current;
    if (!a && prevTable.current !== showTable) a = viewRef.current;
    prevTable.current = showTable;
    const el = scrollRef.current;
    if (!a || !el) return;
    anchorRef.current = null;
    const m = measure();
    if (a.frac != null) {
      el.scrollLeft = H.scrollLeftFor({ canvasLeft: m.canvasLeft, x: dateToX(tl, a.iso) + ppd / 2, stickyW: m.stickyW, clientW: m.clientW, frac: a.frac });
    } else {
      el.scrollLeft = Math.max(0, m.canvasLeft + dateToX(tl, a.iso) + (a.off || 0) - m.stickyW);
    }
    if (a.rows) {
      // …and vertically to the first bar visible there (older, finished work stays above, one scroll away)
      const g = H.visibleGrid(measure());
      const r = H.firstRowInView(live.current.rows, g.x0, g.x1);
      el.scrollTop = r ? Math.max(0, r.y - H.ROW_H) : 0;
    }
    onScrollFrame();
  }, [tl, showTable]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    let raf = 0;
    const run = () => { raf = 0; onScrollFrame(); };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(run);
      if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = 0; }
      setHover((h) => (h && !h.focus ? null : h));
    };
    // a long-press drag on touch: once it is active the finger must not scroll the timeline
    const onTouchMove = (e) => { const d = dragRef.current; if (d && d.active) e.preventDefault(); };
    el.addEventListener('scroll', on, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(() => { if (!raf) raf = requestAnimationFrame(run); }); ro.observe(el); }
    run();
    return () => {
      el.removeEventListener('scroll', on);
      el.removeEventListener('touchmove', onTouchMove);
      if (ro) ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // tasks moved outside the range (filters, a teammate's edit) → grow it (keeping the view in place)
  useEffect(() => {
    const need = H.planRange({ tasks, today, viewportDays: 0 });
    let next = range;
    if (need.from < next.from) next = H.includeDate(next, need.from, 0);
    if (need.to > next.to) next = H.includeDate(next, need.to, 0);
    if (next === range) return;
    if (next.from !== range.from && viewRef.current && !anchorRef.current) anchorRef.current = { ...viewRef.current };
    setRange(next);
  }, [tasks]);

  // keyboard focus follows a bar across re-renders / windowing
  useLayoutEffect(() => {
    const id = focusId.current;
    if (!id || !scrollRef.current) return;
    const el = scrollRef.current.querySelector(`[data-bar][data-task-id="${cssEsc(id)}"]`);
    if (el) {
      focusId.current = null;
      if (document.activeElement !== el) { try { el.focus({ preventScroll: false }); } catch (e) { /* ignore */ } }
    }
  });

  // ── drag (pointer events; handlers are stable and read live values) ──
  const ctl = useMemo(() => {
    let autoRaf = 0;
    const update = (d) => {
      const el = scrollRef.current;
      if (!el) return;
      const delta = Math.round((d.lastX - d.x0 + el.scrollLeft - d.sl0) / live.current.ppd);
      if (delta !== d.delta) { d.delta = delta; setDrag({ id: d.id, mode: d.mode, delta }); }
    };
    const stopAuto = () => { if (autoRaf) cancelAnimationFrame(autoRaf); autoRaf = 0; };
    const autoScroll = (d) => {
      const el = scrollRef.current;
      if (!el || !d.active) { stopAuto(); return; }
      const r = el.getBoundingClientRect();
      const lt = leftRef.current;
      const left = r.left + (lt ? lt.offsetWidth : 0);
      const zone = 40;
      let v = 0;
      if (d.lastX < left + zone) v = -Math.ceil(((left + zone - d.lastX) / zone) * 14);
      else if (d.lastX > r.right - zone) v = Math.ceil(((d.lastX - (r.right - zone)) / zone) * 14);
      if (!v) { stopAuto(); return; }
      if (autoRaf) return;
      const step = () => {
        autoRaf = 0;
        const cur = dragRef.current;
        if (!cur || !cur.active) return;
        const rr = el.getBoundingClientRect();
        const l = rr.left + (leftRef.current ? leftRef.current.offsetWidth : 0);
        let vv = 0;
        if (cur.lastX < l + zone) vv = -Math.ceil(((l + zone - cur.lastX) / zone) * 14);
        else if (cur.lastX > rr.right - zone) vv = Math.ceil(((cur.lastX - (rr.right - zone)) / zone) * 14);
        if (!vv) return;
        el.scrollLeft += vv;
        update(cur);
        autoRaf = requestAnimationFrame(step);
      };
      autoRaf = requestAnimationFrame(step);
    };
    const cleanup = () => {
      const d = dragRef.current;
      if (d) {
        clearTimeout(d.timer);
        try { if (d.el && d.el.hasPointerCapture && d.el.hasPointerCapture(d.pointerId)) d.el.releasePointerCapture(d.pointerId); } catch (e) { /* ignore */ }
      }
      stopAuto();
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKey, true);
      setDrag(null);
    };
    const activate = (d) => {
      d.active = true;
      clearTimeout(d.timer);
      if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = 0; }
      setHover(null);
      setGhost(null);
      try { if (d.el && d.el.setPointerCapture) d.el.setPointerCapture(d.pointerId); } catch (e) { /* ignore */ }
      setDrag({ id: d.id, mode: d.mode, delta: 0 });
    };
    const commit = (d) => {
      const patch = H.dragPatch(d.task, d.mode, d.delta);
      if (!Object.keys(patch).length) return;
      const cur = visibleTask(store.getState(), d.id);
      if (!cur) return;
      if (H.changedBase(d.task, cur, patch).length) {
        actions.toast(`Пока вы перетаскивали, сроки ${cur.id} изменил(а) ${cur.updated_by || 'кто-то другой'} — перенос отменён`, { kind: 'error' });
        return;
      }
      actions.updateTask(d.id, patch);
    };
    function onMove(e) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      d.lastX = e.clientX;
      if (!d.active) {
        const dist = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
        if (d.touch) { if (dist > 10) cleanup(); return; }   // a swipe: let the timeline scroll
        if (dist < 4) return;
        activate(d);
      }
      if (e.cancelable) e.preventDefault();
      update(d);
      autoScroll(d);
    }
    function onUp(e) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      const was = d.active;
      if (was) {
        suppressClick.current = true;
        setTimeout(() => { suppressClick.current = false; }, 60);
        commit(d);
      }
      cleanup();
    }
    function onCancel(e) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      cleanup();
    }
    function onKey(e) {
      if (e.key !== 'Escape' || !dragRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      if (dragRef.current.active) {
        suppressClick.current = true;
        setTimeout(() => { suppressClick.current = false; }, 1500);
      }
      cleanup();
    }
    const down = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (dragRef.current) return;
      const barEl = e.target.closest && e.target.closest('[data-bar]');
      if (!barEl) return;
      const id = barEl.getAttribute('data-task-id');
      const row = live.current.rowsById.get(id);
      if (!row || !row.task || !row.bar) return;
      const span = taskSpan(row.task);
      if (!span) return;
      const rect = barEl.getBoundingClientRect();
      const touch = e.pointerType === 'touch';
      let mode = 'move';
      if (!span.milestone && rect.width >= 18) {
        const edge = Math.min(touch ? 16 : 10, rect.width / 3);
        if (e.clientX - rect.left <= edge) mode = 'start';
        else if (rect.right - e.clientX <= edge) mode = 'end';
      } else if (!span.milestone && rect.width < 18 && e.clientX > rect.right - 4) mode = 'end';
      const d = {
        id, mode, task: row.task, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, lastX: e.clientX,
        sl0: scrollRef.current ? scrollRef.current.scrollLeft : 0, touch, active: false, delta: 0, el: barEl, timer: 0,
      };
      dragRef.current = d;
      if (touch) d.timer = setTimeout(() => { if (dragRef.current === d && !d.active) activate(d); }, LONG_PRESS_MS);
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onCancel, true);
      window.addEventListener('keydown', onKey, true);
    };
    return { down, cleanup };
  }, []);
  useEffect(() => () => { if (dragRef.current) ctl.cleanup(); }, []);

  // ── delegated grid events ──
  const dayAt = (clientX) => {
    const cv = canvasRef.current;
    if (!cv) return null;
    return xToDate(live.current.tl, clientX - cv.getBoundingClientRect().left);
  };

  const onClick = (e) => {
    const tog = e.target.closest('[data-group-toggle]');
    if (tog) {
      const v = tog.getAttribute('data-group-toggle');
      if (v === H.UNDATED) setPrefs({ undatedOpen: !p.undatedOpen });
      else if (group !== 'none') {
        const cur = p.collapsed[group] || [];
        const next = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
        setPrefs({ collapsed: { ...p.collapsed, [group]: next } });
      }
      return;
    }
    if (!scrollRef.current || !scrollRef.current.contains(e.target)) return;
    if (suppressClick.current) { suppressClick.current = false; return; }
    const bar = e.target.closest('[data-bar]');
    if (bar) { openTask(bar.getAttribute('data-task-id')); return; }
    const go = e.target.closest('[data-goto]');
    if (go) { scrollToDate(go.getAttribute('data-goto'), 0.3); return; }
    const urow = e.target.closest('.tl-row[data-undated]');
    if (urow && canvasRef.current && canvasRef.current.contains(urow)) {
      const iso = dayAt(e.clientX);
      const id = urow.getAttribute('data-task-id');
      if (iso && id) {
        setGhost(null);
        actions.updateTask(id, H.scheduleFromDay(iso, scale));
      }
    }
  };

  const onKeyDown = (e) => {
    const bar = e.target.closest && e.target.closest('[data-bar]');
    if (!bar || e.altKey || e.ctrlKey || e.metaKey) return;
    const id = bar.getAttribute('data-task-id');
    const row = rowsById.get(id);
    if (!row) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTask(id); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const patch = H.nudgePatch(row.task, e.key, e.shiftKey);
      if (Object.keys(patch).length) { focusId.current = id; actions.updateTask(id, patch); }
      if (!hover || hover.id !== id) setHover({ id, el: bar, focus: true });   // keyboard use: show the dates
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const i = rows.indexOf(row);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      for (let j = i + step; j >= 0 && j < rows.length; j += step) {
        const r = rows[j];
        if (r.type === 'task' && r.bar) {
          focusId.current = r.id;
          const el = scrollRef.current;
          if (el && (r.y < el.scrollTop || r.y + r.h > el.scrollTop + el.clientHeight - 52)) el.scrollTop = Math.max(0, r.y - el.clientHeight / 2);
          setWin((w) => ({ ...w }));
          break;
        }
      }
    }
  };

  const onPointerMove = (e) => {
    if (dragRef.current || e.pointerType !== 'mouse') return;
    const urow = e.target.closest('.tl-row[data-undated]');
    if (!urow) { if (ghost) setGhost(null); return; }
    const iso = dayAt(e.clientX);
    const id = urow.getAttribute('data-task-id');
    if (!ghost || ghost.id !== id || ghost.iso !== iso) setGhost({ id, iso });
  };

  const onPointerOver = (e) => {
    if (e.pointerType !== 'mouse' || dragRef.current) return;
    const bar = e.target.closest('[data-bar]');
    if (!bar) return;
    if (hover && hover.el === bar) return;
    clearTimeout(hoverTimer.current);
    const x = e.clientX;
    hoverTimer.current = setTimeout(() => { hoverTimer.current = 0; setHover({ id: bar.getAttribute('data-task-id'), el: bar, x }); }, HOVER_DELAY);
  };
  const onPointerOut = (e) => {
    const bar = e.target.closest('[data-bar]');
    if (!bar || (e.relatedTarget && bar.contains(e.relatedTarget))) return;
    clearTimeout(hoverTimer.current);
    hoverTimer.current = 0;
    setHover((h) => (h && !h.focus ? null : h));
  };
  const onFocusIn = (e) => {
    const bar = e.target.closest && e.target.closest('[data-bar]');
    if (!bar) return;
    let visible = false;
    try { visible = bar.matches(':focus-visible'); } catch (err) { visible = true; }
    if (visible) setHover({ id: bar.getAttribute('data-task-id'), el: bar, focus: true });
  };
  const onFocusOut = (e) => {
    if (e.target.closest && e.target.closest('[data-bar]')) setHover((h) => (h && h.focus ? null : h));
  };
  const onContextMenu = (e) => { if (dragRef.current && e.target.closest('[data-bar]')) e.preventDefault(); };

  // ── what to render ──
  const windowed = rows.length > H.WINDOW_MIN;
  let visible = rows;
  let vLinks = links;
  if (windowed) {
    const [i0, i1] = H.windowRows(rows, win.top - OVERSCAN, win.top + win.h + OVERSCAN);
    visible = rows.slice(i0, i1);
    if (drag && !visible.some((r) => r.id === drag.id)) { const r = rowsById.get(drag.id); if (r) visible = [...visible, r]; }
    const top = win.top - OVERSCAN, bottom = win.top + win.h + OVERSCAN;
    vLinks = links.filter((l) => l.y1 >= top && l.y0 <= bottom);
  }
  const ordered = H.rowOrder(visible);
  const indexOf = new Map();
  rows.forEach((r, i) => indexOf.set(r.key, i));
  const lines = scale === 'month' ? H.monthLines(tl) : null;
  const weekX = -H.weekdayIndex(tl.from) * ppd;
  const gridStyle = `height:${gridH}px;--tl-ppd:${ppd}px;--tl-col:${scale === 'week' ? ppd * 7 : ppd}px;--tl-week-x:${weekX}px`;
  const noDated = base.length === 0 && !p.undated;
  const tableOn = !!showTable;

  const scaleItems = H.SCALE_KEYS.map((k) => ({
    key: k, label: H.TL_SCALES[k].label, radio: true, checked: k === scale, selected: k === scale, onSelect: () => changeScale(k),
  }));

  return html`<div ref=${rootRef} class=${['tl', 'tl--' + scale, tableOn && 'has-table', embedded && 'tl--embedded',
      drag && (drag.mode === 'move' ? 'is-dragging' : 'is-resizing')].filter(Boolean).join(' ')}
      onClick=${onClick} data-scale=${scale}>
    <div class="tl-controls">
      <span class="tl-title">${title}</span>
      ${links.length ? html`<${DepLegend} conflicts=${links.some((l) => l.conflict)} />` : null}
      ${undatedAll.length && !p.undated ? html`<button type="button" class="btn btn--ghost btn--sm tl-undated-btn"
        title="Показать задачи без сроков внизу хронологии" onClick=${() => setPrefs({ undated: true, undatedOpen: true })}>
        Без сроков · ${undatedAll.length}</button>` : null}
      <${MenuButton} items=${scaleItems} className="btn btn--select tl-scale" label=${'Масштаб: ' + H.TL_SCALES[scale].label} placement="bottom-end">
        ${H.TL_SCALES[scale].label}<${UiIcon} name="chevron-down" size=${14} /></${MenuButton}>
      <button type="button" class="icon-btn icon-btn--sm tl-nav" title="Назад" aria-label="Назад по времени" onClick=${() => page(-1)}>
        <${UiIcon} name="chevron-left" size=${16} /></button>
      <button type="button" class="btn btn--ghost btn--sm tl-today-btn" onClick=${() => scrollToDate(today, 0.25, true, true)}>Сегодня</button>
      <button type="button" class="icon-btn icon-btn--sm tl-nav" title="Вперёд" aria-label="Вперёд по времени" onClick=${() => page(1)}>
        <${UiIcon} name="chevron-right" size=${16} /></button>
      <${Toggle} class="tl-table-toggle" checked=${tableOn} onChange=${toggleTable} label=${html`<span class="muted">Показать таблицу</span>`} />
    </div>
    <div class="tl-body">
      <div class="tl-scroll" ref=${scrollRef} role="region" aria-label="Хронология задач"
        onPointerDown=${ctl.down} onKeyDown=${onKeyDown} onPointerMove=${onPointerMove} onPointerLeave=${() => ghost && setGhost(null)}
        onPointerOver=${onPointerOver} onPointerOut=${onPointerOut} onFocusIn=${onFocusIn} onFocusOut=${onFocusOut}
        onContextMenu=${onContextMenu}>
        <div class="tl-inner">
          ${tableOn ? html`<div class="tl-left-table" ref=${leftRef} role="group" aria-label="Таблица задач: задача, ответственный, статус">
            <div class="tl-left-head" aria-hidden="true">
              <span class="tl-lh tl-lh--title"><${UiIcon} name="title" size=${16} />Задача</span>
              <span class="tl-lh tl-lh--owner"><${UiIcon} name="user" size=${16} />Ответственный</span>
              <span class="tl-lh tl-lh--status"><${UiIcon} name="status" size=${16} />Статус</span>
            </div>
            <div class="tl-left-body" style=${`height:${gridH}px`}>
              ${ordered.map((r) => (r.type === 'group'
                ? html`<${LeftGroupRow} key=${r.key} row=${r} group=${group} />`
                : html`<${LeftRow} key=${r.key} row=${r} index=${indexOf.get(r.key)} />`))}
            </div>
          </div>` : null}
          <div class="tl-canvas" ref=${canvasRef} style=${`width:${tl.width}px`}>
            <${Header} tl=${tl} />
            <div class=${'tl-grid tl-grid--' + scale} style=${gridStyle}>
              ${lines ? lines.map((x) => html`<span key=${'ml' + x} class="tl-mline" style=${`left:${x}px`}></span>`) : null}
              ${vLinks.length ? html`<svg class="tl-deps" width=${tl.width} height=${gridH} aria-hidden="true" focusable="false">
                ${vLinks.map((l) => html`<g key=${l.key} data-dep=${l.key} class=${l.conflict ? 'is-conflict' : undefined}><path class="tl-dep" d=${l.d} /><path class="tl-dep-head" d=${l.head} /></g>`)}
              </svg>` : null}
              ${tl.todayX != null ? html`<div class="tl-today" style=${`left:${tl.todayX}px`}></div>` : null}
              ${ordered.map((r) => (r.type === 'group'
                ? html`<${GridGroupRow} key=${r.key} row=${r} group=${group} labelled=${!tableOn} />`
                : html`<${GridRow} key=${r.key} row=${r} color=${colorOf(r.task)} tl=${tl} today=${today} dicts=${dicts}
                    scale=${scale} first=${indexOf.get(r.key) === 0}
                    drag=${drag && drag.id === r.id ? drag : null} ghostIso=${ghost && ghost.id === r.id ? ghost.iso : null} />`))}
            </div>
          </div>
        </div>
      </div>
      ${noDated ? html`<div class="tl-empty" role="status">
        <div class="tl-empty-title">У задач по этим фильтрам нет сроков</div>
        <div class="tl-empty-text">Покажите их списком внизу и нажмите на строку, чтобы запланировать задачу на этот день.</div>
        <button type="button" class="empty-action" onClick=${() => setPrefs({ undated: true, undatedOpen: true })}>
          Показать задачи без сроков (${undatedAll.length})</button>
      </div>` : null}
    </div>
    ${hover ? html`<${HoverCard} hover=${hover} scope=${rootRef.current} dicts=${dicts} today=${today} />` : null}
  </div>`;
}

// ─── the page ────────────────────────────────────────────────────────────────

export default function View() {
  const [filters, setFilters] = useFilters();
  const all = useTasks();
  const dicts = useDicts();
  const today = useToday();
  const [p] = useGanttPrefs();
  const mobile = useIsMobile();
  const tasks = useMemo(() => applyFilters(all, filters, dicts, today), [all, filters, dicts, today]);
  const active = activeFilterCount(filters) > 0;
  const newDefaults = useMemo(() => ({ start_date: today, end_date: addDays(today, 2) }), [today]);
  return html`<${Page} icon="✅" title="Задачи" db fill
    description="Все задачи команды КЧ — одна база, три представления. Личные страницы показывают эту же базу.">
    <${DatabaseBlock} activeView="timeline" fill class="db--timeline" viewMenu=${timelineMenu(p, { mobile })} newDefaults=${newDefaults}>
      ${tasks.length ? html`<${Timeline} tasks=${tasks} allTasks=${all} />`
        : html`<${EmptyState} title=${active ? 'Нет задач по этим фильтрам' : 'Задач пока нет'}
            text=${active ? null : 'Создайте первую задачу кнопкой «Создать».'}
            actionLabel=${active ? 'Сбросить фильтры' : null} onAction=${() => setFilters({})} />`}
    </${DatabaseBlock}>
  </${Page}>`;
}
