/**
 * views/person.js — a person page (#/people/<name>, #/me): team requirement #2 «провалиться в свои задачи»,
 * interdependent with the backlog BY CONSTRUCTION — the page shows a LINKED VIEW of the one «Задачи» database
 * filtered by owner (NOTION.md §1, §5). An edit here is the same edit in #/backlog and vice versa.
 *
 *   export default function View({route})
 *
 * The WHOLE page sits in a ThemeScope of the person's era (cover, page font, accent, scheme — dark eras render
 * dark): era cover («Сменить обложку» → EraPicker on MY page), era emoji icon (notion.js ERA_STYLES), title =
 * name with the era accent bar, a muted line «Эра: Lover (2019) · <tagline>», a callout with KPIs (Активные,
 * В работе, Просрочено, Дедлайн ≤ 7 дн., Закрыто за неделю — stats.js semantics; «В работе» / «Просрочено»
 * filter the linked view), then the linked database «↗ Задачи · Ответственный: <name>» (owner locked, archived
 * hidden by default, filters / sort / search in the URL like the backlog) with the view tabs
 *   Таблица    — backlog.js TaskTable locked to the owner («+ Новая» creates with owner = <name>)
 *   Доска      — kanban.js `Board` embedded (scope 'person', owner locked; its «···» = boardViewMenu) when that
 *                module exports it, else a link card to #/kanban?owner=<name>
 *   Хронология — gantt.js `Timeline` embedded with lock={owner} (no «Ответственный» grouping; its «···» =
 *                timelineMenu(…, {lock}); the database «Создать» plans from today WITH owner = <name>) when
 *                exported, else a link card to #/gantt?owner=<name>
 * ‹ › in the side peek follow the active view: the table's order (usePeekList here), the board's / timeline's
 * own order when embedded (usePeekList(null) here, so theirs is not overwritten).
 *   (loaded lazily; an embedded view that throws falls back to the link card instead of breaking the page)
 * The active tab is kept in the URL (?view=board|timeline).
 */
import { html, useMemo, useState, useEffect, useErrorBoundary } from '../lib/h.js';
import { useTasks, useDicts, useMe, useToday } from '../core/store.js';
import { useFilters, useRoute, hrefFor, setQuery } from '../core/router.js';
import { dictItem, dictItems, statusRole, activeFilterCount, emptyFilters, addDays } from '../core/model.js';
import { eraStyle } from '../core/notion.js';
import { eraFor, eraById } from '../core/eras.js';
import { ensureCss } from '../lib/css.js';
import { Page, Callout } from '../components/page.js';
import { DatabaseBlock, useSortParam } from '../components/database.js';
import { EmptyState } from '../components/empty-state.js';
import { usePeekList } from '../components/side-peek.js';
import { ThemeScope, useIsMobile } from '../components/theme.js';
import { MenuButton } from '../components/menu.js';
import { TaskTable, ViewOptions, useTableData } from './backlog.js';
import { personKpis, eraLine, filtersKey } from './table-helpers.js';

ensureCss('css/views/table.css');
ensureCss('css/views/person.css');

const VIEWS = [
  { id: 'table', label: 'Таблица', icon: 'table', path: '/backlog' },
  { id: 'board', label: 'Доска', icon: 'board', path: '/kanban' },
  { id: 'timeline', label: 'Хронология', icon: 'timeline', path: '/gantt' },
];

// ─── embedded board / timeline (when the other views export an embeddable component) ─────────

const modules = {}; // kind → module | null (load failed)
const LOADERS = { board: () => import('./kanban.js'), timeline: () => import('./gantt.js') };

/** The kanban.js / gantt.js module (undefined while loading, null if it failed). */
function useViewModule(kind) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!LOADERS[kind] || kind in modules) return undefined;
    let alive = true;
    LOADERS[kind]().then((m) => { modules[kind] = m; }, () => { modules[kind] = null; })
      .then(() => { if (alive) force((n) => n + 1); });
    return () => { alive = false; };
  }, [kind]);
  return kind in modules ? modules[kind] : undefined;
}

const fn = (x) => typeof x === 'function';
/** What a module offers for embedding: {Comp, options: component for the «···» button | null}. */
function embedOf(kind, m) {
  if (!m) return null;
  if (kind === 'board' && fn(m.Board)) {
    return { Comp: m.Board, options: fn(m.useBoardPrefs) && fn(m.boardViewMenu) ? BoardOptions : null };
  }
  if (kind === 'timeline' && fn(m.Timeline)) {
    return { Comp: m.Timeline, options: fn(m.useGanttPrefs) && fn(m.timelineMenu) ? TimelineOptions : null };
  }
  return null;
}

function BoardOptions({ m, lock }) {
  const [prefs, setPrefs] = m.useBoardPrefs('person');
  return html`<${MenuButton} items=${m.boardViewMenu(prefs, setPrefs, { lock })} title="Настройки представления" label="Настройки представления" />`;
}

function TimelineOptions({ m, lock }) {
  const [p] = m.useGanttPrefs();
  const mobile = useIsMobile();
  return html`<${MenuButton} items=${m.timelineMenu(p, { mobile, lock })} title="Настройки представления" label="Настройки представления" />`;
}

/** Renders `children`, or `fallback` if they throw (another view's component must not break this page). */
function SafeEmbed({ fallback = null, children }) {
  const [error] = useErrorBoundary((e) => { console.warn('person page: embedded view failed', e); }); // eslint-disable-line no-console
  return error ? fallback : children;
}

function LinkedView({ kind, name, tasks, all }) {
  const m = useViewModule(kind);
  const v = VIEWS.find((x) => x.id === kind);
  const href = hrefFor(kind === 'board' ? 'kanban' : 'gantt', {}, { owner: name });
  const fallback = html`<div class="kt-embed-link" data-embed=${kind}><${EmptyState} icon=${v.icon} title=${`${v.label}: задачи ${name}`}
    text=${`Откройте «${v.label}» базы «Задачи» с фильтром «Ответственный: ${name}».`} actionLabel=${`Открыть ${v.label.toLowerCase()}`} href=${href} /></div>`;
  if (m === undefined) return html`<div class="kt-embed-loading" aria-busy="true"></div>`;
  const e = embedOf(kind, m);
  if (!e) return fallback;
  const lock = { owner: name };
  const { Comp } = e;
  return html`<div class="kt-embed" data-embed=${kind}><${SafeEmbed} fallback=${fallback}>
    ${kind === 'board'
      ? html`<${Comp} tasks=${tasks} scope="person" lock=${lock} defaults=${lock} />`
      : html`<${Comp} tasks=${tasks} allTasks=${all} lock=${lock} embedded />`}
  </${SafeEmbed}></div>`;
}

/** The «···» button of the embedded view (its own view options), once the module is loaded. */
function LinkedViewOptions({ kind, name }) {
  const m = useViewModule(kind);
  const e = embedOf(kind, m);
  if (!e || !e.options) return null;
  const Options = e.options;
  return html`<${SafeEmbed}><${Options} m=${m} lock=${{ owner: name }} /></${SafeEmbed}>`;
}

// ─── KPIs ────────────────────────────────────────────────────────────────────

function Kpi({ value, label, tone, onClick, title, id }) {
  const inner = html`<div class=${'kpi-value' + (tone ? ' text--' + tone : '')}>${value}</div><div class="kpi-label">${label}</div>`;
  return onClick
    ? html`<button type="button" class="kpi kt-kpi kt-kpi--btn" data-kpi=${id} title=${title} onClick=${onClick}>${inner}</button>`
    : html`<div class="kpi kt-kpi" data-kpi=${id} title=${title}>${inner}</div>`;
}

// ─── page ────────────────────────────────────────────────────────────────────

export default function View({ route: routeProp }) {
  const live = useRoute();
  const route = routeProp || live;
  const name = (route.params && route.params.name) || '';
  const me = useMe();
  const dicts = useDicts();
  const all = useTasks();
  const today = useToday();
  const [urlFilters, setUrlFilters] = useFilters();
  const [sort, setSort] = useSortParam();
  const isMe = !!(me && me.name === name);
  const person = dictItem(dicts, 'person', name);
  const era = isMe && me.era ? me.era : eraFor(name, dicts);
  const st = eraStyle(era);
  const meta = eraById(era);
  const fk = filtersKey(urlFilters);
  const filters = useMemo(() => ({ ...urlFilters, owner: [name] }), [fk, name]);
  const { tasks, archivedHidden, ids } = useTableData(filters, sort);
  const mine = useMemo(() => all.filter((t) => t.owner === name), [all, name]);
  const kpi = useMemo(() => personKpis(mine, dicts, today), [mine, dicts, today]);
  const q = route.query.get('view');
  const view = q === 'board' || q === 'timeline' ? q : 'table';
  // the peek's ‹ › walk what is on screen: the table's order here; the embedded board / timeline publish their
  // own (board columns left → right, timeline rows) — null = do not overwrite them
  usePeekList(view === 'table' ? ids : null);

  if (!person) {
    return html`<div class="page"><${EmptyState} emoji="👤" title=${`Нет такого человека: ${name}`}
      text="Возможно, его переименовали или удалили из справочника." actionLabel="Все люди" href="#/people" /></div>`;
  }

  const setFilters = (f) => setUrlFilters({ ...f, owner: [] });
  const progress = dictItems(dicts, 'status').map((s) => s.value).filter((v) => statusRole(v, dicts) === 'progress');
  const lock = { owner: name };
  const filtered = activeFilterCount({ ...filters, owner: [] }) > 0;
  const setView = (id) => setQuery({ view: id === 'table' ? null : id });
  // «Создать» in the timeline plans the task from today (like the gantt view), always with owner = name
  const newDefaults = view === 'timeline' ? { ...lock, start_date: today, end_date: addDays(today, 2) } : lock;
  const dbHref = hrefFor(view === 'board' ? 'kanban' : view === 'timeline' ? 'gantt' : 'backlog', {}, { owner: name });

  let body;
  if (view !== 'table') body = html`<${LinkedView} kind=${view} name=${name} tasks=${tasks} all=${all} />`;
  else {
    body = html`<${TaskTable} tasks=${tasks} lock=${lock} defaults=${lock} settingsKey="person" label=${'Задачи · ' + name}
      filters=${filters} onFiltersChange=${setFilters} sort=${sort} onSortChange=${setSort}
      archivedHidden=${archivedHidden} onShowArchived=${() => setFilters({ ...filters, archived: 'show' })}
      onResetFilters=${filtered ? () => setFilters(emptyFilters()) : null} />`;
  }

  return html`<${ThemeScope} era=${era} class="kt-person" data-person-page=${name}>
    <${Page} icon=${st.icon} title=${name} description=${eraLine(st, meta)} cover accent eraPicker=${isMe} era=${era}>
      <${Callout} icon=${st.icon} color=${st.accent} class="kt-kpis-callout">
        <div class="kpis kt-kpis" role="group" aria-label=${'Показатели: ' + name}>
          <${Kpi} id="active" value=${kpi.active} label="Активные" title="Все незакрытые задачи (без архива)" />
          <${Kpi} id="progress" value=${kpi.inProgress} label="В работе" title="Показать задачи в работе"
            onClick=${progress.length ? () => setFilters({ ...filters, status: progress }) : null} />
          <${Kpi} id="overdue" value=${kpi.overdue} label="Просрочено" tone=${kpi.overdue ? 'red' : null} title="Показать просроченные"
            onClick=${() => setFilters({ ...filters, overdue: true })} />
          <${Kpi} id="week" value=${kpi.dueWeek} label="Дедлайн ≤ 7 дн." tone=${kpi.dueWeek ? 'orange' : null} title="Дедлайн в ближайшие 7 дней" />
          <${Kpi} id="closed" value=${kpi.closedWeek} label="Закрыто за неделю" tone=${kpi.closedWeek ? 'green' : null} title="Показать закрытые с понедельника"
            onClick=${() => setFilters({ ...filters, closedWeek: true })} />
        </div>
      </${Callout}>
      <${DatabaseBlock} title="Задачи" titleNote=${'Ответственный: ' + name} titleHref=${dbHref}
        views=${VIEWS} activeView=${view} onViewChange=${setView} locked=${['owner']}
        filters=${filters} onFiltersChange=${setFilters} newDefaults=${newDefaults}
        showSort=${view === 'table'} sort=${sort} onSortChange=${setSort}
        toolbarExtra=${view === 'table' ? html`<${ViewOptions} settingsKey="person" lock=${lock} />`
          : html`<${LinkedViewOptions} key=${view} kind=${view} name=${name} />`}>
        ${body}
      </${DatabaseBlock}>
    </${Page}>
  </${ThemeScope}>`;
}
