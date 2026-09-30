/**
 * views/gantt.js — «Задачи · Хронология» (#/gantt). SHELL STUB (placeholder); the timeline view agent replaces
 * this file. Keep: export default function View({route}).
 */
import { html } from '../lib/h.js';
import { useTasks, useDicts, useToday } from '../core/store.js';
import { useFilters } from '../core/router.js';
import { applyFilters } from '../core/model.js';
import { Page } from '../components/page.js';
import { DatabaseBlock } from '../components/database.js';
import { EmptyState } from '../components/empty-state.js';

export default function View() {
  const [filters] = useFilters();
  const all = useTasks();
  const dicts = useDicts();
  const today = useToday();
  const tasks = applyFilters(all, filters, dicts, today);
  const dated = tasks.filter((t) => t.start_date || t.end_date || t.deadline).length;
  return html`<${Page} icon="✅" title="Задачи" db
    description="Все задачи команды КЧ — одна база, три представления. Личные страницы показывают эту же базу.">
    <${DatabaseBlock} activeView="timeline">
      <${EmptyState} icon="timeline" title="Хронология скоро появится"
        text=${`Задач со сроками по этим фильтрам: ${dated} из ${tasks.length}.`} actionLabel="Открыть таблицу" href="#/backlog" />
    </${DatabaseBlock}>
  </${Page}>`;
}
