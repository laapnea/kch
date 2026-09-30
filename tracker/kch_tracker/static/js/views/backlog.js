/**
 * views/backlog.js — «Задачи · Таблица» (#/backlog). SHELL STUB: a real but minimal Notion table; the table
 * view agent replaces this file. Keep the exports:
 *   export default function View({route})
 *   export function TaskTable({tasks, lock, defaults, groupBy, onGroupByChange, compact})   (reused by person.js)
 */
import { html, useRef, useMemo } from '../lib/h.js';
import { useTasks, useDicts, useToday, useRecentlyChanged, useViewers } from '../core/store.js';
import { useFilters } from '../core/router.js';
import { FIELD_BY_KEY, applyFilters, sortTasks } from '../core/model.js';
import { UiIcon } from '../components/ui-icons.js';
import { Page } from '../components/page.js';
import { DatabaseBlock, useSortParam } from '../components/database.js';
import { EditableCell } from '../components/property-editors.js';
import { NewTaskRow } from '../components/new-task.js';
import { EmptyState } from '../components/empty-state.js';
import { usePeekList } from '../components/side-peek.js';
import { fieldIcon } from '../components/ui-helpers.js';
import { memo } from '../components/memo.js';

const FULL_COLUMNS = ['title', 'status', 'owner', 'stream', 'priority', 'deadline', 'when'];
const COMPACT_COLUMNS = ['title', 'status', 'deadline', 'when'];
const WIDTHS = { status: 150, owner: 160, stream: 170, priority: 130, deadline: 130, when: 120, type: 170, start_date: 120, end_date: 120 };

// Memoized: with the same task object and the same (memoized) columns array a row does not re-render —
// one remote edit re-renders one row, not 2000 (review perf finding). Keep props stable when replacing this.
const Row = memo(function TaskRow({ task, columns }) {
  const flash = useRecentlyChanged(task.id);
  const viewers = useViewers(task.id);
  const cls = ['nt-row', task.archived && 'is-archived', task._pending && 'is-pending', flash && 'is-flash'].filter(Boolean).join(' ');
  return html`<tr class=${cls} data-task-id=${task.id} data-viewers=${viewers.length || undefined}>
    ${columns.map((f) => html`<${EditableCell} key=${f} task=${task} field=${f} />`)}
  </tr>`;
});

export function TaskTable({ tasks, lock = {}, defaults = {}, compact = false }) {
  const scrollRef = useRef(null);
  const lockKey = Object.keys(lock).join(',');
  const columns = useMemo(() => (compact ? COMPACT_COLUMNS : FULL_COLUMNS).filter((c) => !(c in lock)), [compact, lockKey]);
  const onScroll = (e) => {
    const el = e.currentTarget;
    el.classList.toggle('is-scrolled-x', el.scrollLeft > 0);
  };
  return html`<div class="nt-scroll" ref=${scrollRef} onScroll=${onScroll}>
    <table class="nt-table" aria-rowcount=${tasks.length}>
      <thead><tr>${columns.map((f) => html`<th key=${f} scope="col" class=${'nt-th' + (f === 'title' ? ' nt-th--title' : '')}
        style=${f === 'title' ? null : { width: (WIDTHS[f] || 160) + 'px' }}>
        <span class="nt-th-inner"><${UiIcon} name=${fieldIcon(f)} /><span>${FIELD_BY_KEY[f].label}</span></span></th>`)}</tr></thead>
      <tbody>
        ${tasks.map((t) => html`<${Row} key=${t.id} task=${t} columns=${columns} />`)}
        <${NewTaskRow} defaults=${{ ...defaults, ...lock }} colSpan=${columns.length} />
      </tbody>
      <tfoot><tr class="nt-footer"><td class="nt-calc"><span class="nt-calc-label">Количество</span>${tasks.length}</td>
        ${columns.slice(1).map((f) => html`<td key=${f} class="nt-calc nt-calc--empty"></td>`)}</tr></tfoot>
    </table>
  </div>`;
}

export default function View() {
  const [filters, setFilters] = useFilters();
  const [sort, setSort] = useSortParam();
  const all = useTasks();
  const dicts = useDicts();
  const today = useToday();
  const tasks = sortTasks(applyFilters(all, filters, dicts, today), sort || { key: 'rank' }, dicts);
  usePeekList(tasks.map((t) => t.id));
  return html`<${Page} icon="✅" title="Задачи" db fill
    description="Все задачи команды КЧ — одна база, три представления. Личные страницы показывают эту же базу.">
    <${DatabaseBlock} activeView="table" fill showSort sort=${sort} onSortChange=${setSort}>
      ${tasks.length ? html`<${TaskTable} tasks=${tasks} />`
        : html`<${EmptyState} title="Нет задач по этим фильтрам" actionLabel="Сбросить фильтры" onAction=${() => setFilters({})} />`}
    </${DatabaseBlock}>
  </${Page}>`;
}
