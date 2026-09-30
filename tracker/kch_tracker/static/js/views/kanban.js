/**
 * views/kanban.js — «Задачи · Доска» (#/kanban). SHELL STUB: a read-only Notion board grouped by status
 * (cards open the side peek); the board view agent replaces this file. Keep: export default function View({route}).
 */
import { html } from '../lib/h.js';
import { useTasks, useDicts } from '../core/store.js';
import { useSharedToday as useToday } from '../components/shared-hooks.js';
import { useFilters, openTask } from '../core/router.js';
import { NONE, applyFilters, groupTasks, whenText } from '../core/model.js';
import { notionColorName } from '../core/notion.js';
import { Page } from '../components/page.js';
import { DatabaseBlock } from '../components/database.js';
import { Tag } from '../components/tag.js';
import { PersonChip } from '../components/person-chip.js';
import { usePeekList } from '../components/side-peek.js';
import { whenClass } from '../components/ui-helpers.js';

export function Board({ tasks }) {
  const dicts = useDicts();
  const today = useToday();
  const groups = groupTasks(tasks, 'status', dicts, { includeEmpty: true });
  return html`<div class="board">
    ${groups.map((g) => html`<section key=${g.value} class=${'board-col board-col--' + notionColorName(g.color)} aria-label=${g.label}>
      <header class="board-col-header"><${Tag} kind="status" value=${g.value === NONE ? null : g.value}
          empty=${html`<span class="tag tag--default tag--status">${g.label}</span>`} />
        <span class="board-col-count">${g.tasks.length}</span></header>
      <div class="board-cards">
        ${g.tasks.slice(0, 40).map((t) => html`<article key=${t.id} class="board-card" data-task-id=${t.id} tabindex="0" role="button"
          aria-label=${`${t.id} ${t.title}`} onClick=${() => openTask(t.id)} onKeyDown=${(e) => { if (e.key === 'Enter') openTask(t.id); }}>
          <div class="board-card-title"><span class="board-card-id">${t.id}</span>${t.title}</div>
          <div class="board-card-props">
            <${Tag} kind="stream" value=${t.stream} size="sm" />
            <${PersonChip} name=${t.owner} size="sm" />
            ${t.deadline ? html`<span class=${'when ' + whenClass(t, dicts, today)}>${whenText(t.deadline, today)}</span>` : null}
          </div>
        </article>`)}
      </div>
    </section>`)}
  </div>`;
}

export default function View() {
  const [filters] = useFilters();
  const all = useTasks();
  const dicts = useDicts();
  const today = useToday();
  const tasks = applyFilters(all, filters, dicts, today);
  usePeekList(tasks.map((t) => t.id));
  return html`<${Page} icon="✅" title="Задачи" db
    description="Все задачи команды КЧ — одна база, три представления. Личные страницы показывают эту же базу.">
    <${DatabaseBlock} activeView="board">
      <${Board} tasks=${tasks} />
    </${DatabaseBlock}>
  </${Page}>`;
}
