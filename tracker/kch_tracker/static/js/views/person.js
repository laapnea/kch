/**
 * views/person.js — a person page (#/people/<name>, #/me). SHELL STUB; the people view agent replaces this file.
 * Keep: export default function View({route}).
 *
 * The App already puts the person's era on .main (data-era + data-theme for dark eras), so the cover, page font,
 * accent and scheme apply to the topbar and the whole page. Structure: era cover («Сменить обложку» on my own
 * page), era emoji icon, title = name, tagline, KPI callout, then a LINKED view of «Задачи» filtered by owner
 * (view tabs switch the embedded view: Таблица = TaskTable locked to the owner; Доска = Board; Хронология = link).
 */
import { html, useState } from '../lib/h.js';
import { useTasks, useDicts, useMe, useToday } from '../core/store.js';
import { useFilters, hrefFor } from '../core/router.js';
import { applyFilters, sortTasks, taskFlags, dictItem } from '../core/model.js';
import { eraStyle } from '../core/notion.js';
import { eraFor, eraById } from '../core/eras.js';
import { Page, Callout } from '../components/page.js';
import { DatabaseBlock } from '../components/database.js';
import { EmptyState } from '../components/empty-state.js';
import { usePeekList } from '../components/side-peek.js';
import { TaskTable } from './backlog.js';
import { Board } from './kanban.js';

export default function View({ route }) {
  const name = route.params.name || '';
  const me = useMe();
  const dicts = useDicts();
  const all = useTasks();
  const today = useToday();
  const [urlFilters, setUrlFilters] = useFilters();
  const [view, setView] = useState('table');
  const isMe = !!(me && me.name === name);
  const person = dictItem(dicts, 'person', name);
  const era = isMe ? me.era : eraFor(name, dicts);
  const st = eraStyle(era);
  const meta = eraById(era);
  const filters = { ...urlFilters, owner: [name] };
  const mine = all.filter((t) => t.owner === name);
  const tasks = sortTasks(applyFilters(all, filters, dicts, today), { key: 'rank' }, dicts);
  usePeekList(tasks.map((t) => t.id));
  if (!person) {
    return html`<div class="page"><${EmptyState} emoji="👤" title=${`Нет такого человека: ${name}`}
      text="Возможно, его переименовали или удалили из справочника." actionLabel="Все люди" href="#/people" /></div>`;
  }
  const open = mine.filter((t) => !t.archived);
  const fl = open.map((t) => taskFlags(t, dicts, today));
  const active = fl.filter((f) => !f.final).length;
  const review = open.filter((t) => /review|ревью/i.test(t.status || '')).length;
  const overdue = fl.filter((f) => f.overdue).length;
  const views = [
    { id: 'table', label: 'Таблица', icon: 'table' },
    { id: 'board', label: 'Доска', icon: 'board' },
    { id: 'timeline', label: 'Хронология', icon: 'timeline' },
  ];
  return html`<${Page} icon=${st.icon} title=${name} description=${meta ? meta.tagline : null} cover accent
    eraPicker=${isMe} era=${era}>
    <${Callout} icon=${st.icon} color=${st.accent}>
      <div class="kpis">
        <div class="kpi"><div class="kpi-value">${active}</div><div class="kpi-label">активных</div></div>
        <div class="kpi"><div class="kpi-value">${review}</div><div class="kpi-label">на ревью</div></div>
        <div class="kpi"><div class=${'kpi-value' + (overdue ? ' text--red' : '')}>${overdue}</div><div class="kpi-label">просрочено</div></div>
        <div class="kpi"><div class="kpi-value" title=${st.name}>${st.label}</div><div class="kpi-label">эпоха · ${st.year}</div></div>
      </div>
    </${Callout}>
    <${DatabaseBlock} title="Задачи" titleNote=${'Ответственный: ' + name} titleHref=${hrefFor('backlog', {}, { owner: name })}
      views=${views} activeView=${view} onViewChange=${setView} locked=${['owner']}
      filters=${filters} onFiltersChange=${(f) => setUrlFilters({ ...f, owner: [] })} newDefaults=${{ owner: name }}>
      ${view === 'table' ? (tasks.length ? html`<${TaskTable} tasks=${tasks} lock=${{ owner: name }} />`
        : html`<${EmptyState} title="Нет задач по этим фильтрам" text=${isMe ? 'Создайте задачу кнопкой «Создать».' : null} />`)
        : view === 'board' ? html`<${Board} tasks=${tasks} />`
          : html`<${EmptyState} icon="timeline" title="Хронология скоро появится" actionLabel="Открыть хронологию" href=${hrefFor('gantt', {}, { owner: name })} />`}
    </${DatabaseBlock}>
  </${Page}>`;
}
