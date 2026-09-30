/**
 * views/people.js — «Люди» (#/people). SHELL STUB: a Notion gallery of person pages; the table/people view agent
 * replaces this file. Keep: export default function View({route}).
 */
import { html } from '../lib/h.js';
import { useTasks, useDicts, useMe, useToday } from '../core/store.js';
import { personHref } from '../core/router.js';
import { dictItems, taskFlags } from '../core/model.js';
import { eraStyle } from '../core/notion.js';
import { eraFor } from '../core/eras.js';
import { Page } from '../components/page.js';
import { pluralize } from '../components/format.js';

export default function View() {
  const tasks = useTasks();
  const dicts = useDicts();
  const me = useMe();
  const today = useToday();
  const people = dictItems(dicts, 'person', { activeOnly: true });
  return html`<${Page} icon="👥" title="Люди" description="Личные страницы команды — у каждого своя эпоха, обложка и шрифт.">
    <div class="gallery">
      ${people.map((p) => {
        const era = me && me.name === p.value ? me.era : eraFor(p, dicts);
        const st = eraStyle(era);
        const mine = tasks.filter((t) => t.owner === p.value && !t.archived);
        const active = mine.filter((t) => !taskFlags(t, dicts, today).final).length;
        const overdue = mine.filter((t) => taskFlags(t, dicts, today).overdue).length;
        return html`<a key=${p.value} class="gallery-card" href=${personHref(p.value)} data-person=${p.value}>
          <div class="gallery-card-cover" data-era=${era}></div>
          <div class="gallery-card-body">
            <div class="gallery-card-title"><span class="gallery-card-icon emoji">${st.icon}</span><span>${p.value}${me && me.name === p.value ? ' (вы)' : ''}</span></div>
            <div class="gallery-card-meta"><span>${st.label} · ${st.year}</span><span>${pluralize(active, ['активная', 'активных', 'активных'])}</span>
              ${overdue ? html`<span class="text--red">просрочено: ${overdue}</span>` : null}</div>
          </div></a>`;
      })}
    </div>
  </${Page}>`;
}
