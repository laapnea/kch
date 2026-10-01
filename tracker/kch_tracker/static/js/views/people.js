/**
 * views/people.js — «Люди» (#/people): a Notion GALLERY view of the person pages (NOTION.md §1, §5 (4)).
 *
 *   export default function View({route})
 *
 * One card per ACTIVE person (me first, then dictionary order). Every card is wrapped in a ThemeScope of THAT
 * person's era (so a reputation / midnights card is dark inside a light app): cover strip = the era cover,
 * era emoji icon (notion.js ERA_STYLES), name, era name · year, counts «активных · просрочено · на этой неделе»
 * (stats.js workload semantics: archived excluded, «на этой неделе» = deadline within 7 days), an era tag and
 * «в сети» while the person is online. A card is a link to #/people/<name>.
 */
import { html, useMemo } from '../lib/h.js';
import { useTasks, useDicts, useMe, useToday } from '../core/store.js';
import { personHref } from '../core/router.js';
import { eraStyle } from '../core/notion.js';
import { ensureCss } from '../lib/css.js';
import { Page } from '../components/page.js';
import { ThemeScope } from '../components/theme.js';
import { useOnline } from '../components/person-chip.js';
import { UiIcon } from '../components/ui-icons.js';
import { plural, pluralize } from '../components/format.js';
import { peopleCards } from './table-helpers.js';

ensureCss('css/views/person.css');

function PersonCard({ card }) {
  const online = useOnline(card.name);
  const st = eraStyle(card.era);
  const aria = `${card.name}${card.me ? ' (вы)' : ''}: ${pluralize(card.active, ['активная задача', 'активные задачи', 'активных задач'])}, `
    + `просрочено ${card.overdue}, с дедлайном в ближайшие 7 дней ${card.week}`;
  return html`<${ThemeScope} era=${card.era} as="a" class="gallery-card kt-person-card" href=${personHref(card.name)}
      data-person=${card.name} aria-label=${aria}>
    <div class="gallery-card-cover"></div>
    <div class="gallery-card-body">
      <div class="gallery-card-title"><span class="gallery-card-icon emoji" aria-hidden="true">${st.icon}</span>
        <span class="kt-card-name">${card.name}${card.me ? html` <span class="faint">(вы)</span>` : null}</span></div>
      <div class="gallery-card-meta kt-card-era"><span>${st.label}${st.year ? ' · ' + st.year : ''}</span></div>
      <div class="gallery-card-meta kt-card-counts">
        <span data-count="active"><b>${card.active}</b> ${plural(card.active, ['активная', 'активных', 'активных'])}</span>
        <span data-count="overdue" class=${card.overdue ? 'text--red' : ''}><b>${card.overdue}</b> ${plural(card.overdue, ['просрочена', 'просрочены', 'просрочено'])}</span>
        <span data-count="week" title="Дедлайн в ближайшие 7 дней (как «Дедлайн ≤ 7 дн.» в статистике)"><b>${card.week}</b> с дедлайном ≤ 7 дн.</span>
      </div>
      <div class="gallery-card-props">
        <span class=${'tag tag--sm tag--' + st.accent}>${st.short || st.label}</span>
        ${online ? html`<span class="tag tag--sm tag--green kt-online">в сети</span>` : null}
      </div>
    </div>
  </${ThemeScope}>`;
}

export default function View() {
  const tasks = useTasks();
  const dicts = useDicts();
  const me = useMe();
  const today = useToday();
  const meName = me ? me.name : null;
  const myEra = me ? me.era : null;
  const cards = useMemo(() => peopleCards(tasks, dicts, today, meName, myEra), [tasks, dicts, today, meName, myEra]);
  return html`<${Page} icon="👥" title="Люди" full
    description="Личные страницы — это та же база задач, отфильтрованная по ответственному. У каждого своя эра: обложка, иконка и шрифт.">
    <div class="db kt-people">
      <div class="db-head">
        <div class="view-tabs" role="tablist" aria-label="Представления">
          <span class="view-tab is-active" role="tab" aria-selected="true" tabindex="0"><${UiIcon} name="gallery" />Галерея</span>
        </div>
        <div class="db-toolbar"><span class="kt-people-count">${pluralize(cards.length, ['человек', 'человека', 'человек'])}</span></div>
      </div>
      <div class="gallery kt-gallery">
        ${cards.map((c) => html`<${PersonCard} key=${c.name} card=${c} />`)}
      </div>
    </div>
  </${Page}>`;
}
