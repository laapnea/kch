/**
 * views/stats.js — «Статистика» (#/stats). SHELL STUB: a row of stat cards; the stats view agent replaces this
 * file. Keep: export default function View({route}).
 */
import { html } from '../lib/h.js';
import { useTasks, useDicts, useToday } from '../core/store.js';
import { computeStats } from '../core/stats.js';
import { Page } from '../components/page.js';

export default function View() {
  const tasks = useTasks();
  const dicts = useDicts();
  const today = useToday();
  const s = computeStats(tasks, dicts, today, { includeArchived: false });
  const cards = [
    ['blue', 'В работе', s.kpi.inProgress, '#/backlog?status=In%20Progress'],
    ['red', 'Blocked', s.kpi.blocked, '#/backlog?status=Blocked'],
    ['yellow', 'Review', s.kpi.review, '#/backlog?status=Review'],
    ['orange', 'Просрочено', s.kpi.overdue, '#/backlog?overdue=1'],
    ['green', 'Закрыто за неделю', s.kpi.closedThisWeek, '#/backlog?archived=show'],
    ['default', 'Всего активных', s.active, '#/backlog'],
  ];
  return html`<${Page} icon="📊" title="Статистика" description="Сводка по задачам команды. Подробные графики появятся здесь.">
    <div class="stats-grid">
      ${cards.map(([c, label, v, href]) => html`<a key=${label} class=${'stat-card stat-card--' + c} href=${href}>
        <div class="stat-label"><span class="stat-dot"></span>${label}</div><div class="stat-value">${v}</div></a>`)}
    </div>
  </${Page}>`;
}
