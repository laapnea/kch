/**
 * topbar.js — the 44 px Notion topbar (NOTION.md §2 MAIN): breadcrumbs, presence avatars,
 * «Обновлено 2 мин назад», page menu «···».
 *
 *   import { Topbar, Breadcrumbs, PageMenu, useLastUpdated } from '../components/topbar.js';
 *
 *   Topbar({route, onMenu})
 *       ☰ (phones / collapsed sidebar → onMenu), Breadcrumbs, then: the connection line (phones only, and
 *       only while not synced — the sidebar is off-canvas there), «Обновлено …» (latest updated_at of the
 *       tasks this page shows; database / person pages and the full-page task only), avatars of the other
 *       people online (tooltip «Андрей, Юля сейчас здесь»), PageMenu — or, on the full-page task
 *       (?task=…&full=1), the task's own controls (side-peek.js TaskActions: one toolbar, Notion).
 *   Breadcrumbs({crumbs})     [{label, emoji?, href?, current?}] → .breadcrumbs (links; current = aria-current)
 *   PageMenu({route})         «···»: Экспорт в Excel (api/export.xlsx), Копировать ссылку, Полная ширина (ui.fullWidth;
 *                             not on database pages — always full width — nor on phones),
 *                             Шрифт: По умолчанию / С засечками / Моно (per page, page.js usePageFont)
 *   useLastUpdated(route) → ISO ts | null   (null on pages that are not edited data: Настройки, Лента, Люди, Статистика)
 */
import { html, useState, useEffect, useMemo } from '../lib/h.js';
import { useTasks, useMe, useUi, setUi, usePresence, useTask, useDicts } from '../core/store.js';
import * as actions from '../core/actions.js';
import { eraStyle } from '../core/notion.js';
import { eraFor } from '../core/eras.js';
import { UiIcon } from './ui-icons.js';
import { MenuButton } from './menu.js';
import { AvatarStack } from './person-chip.js';
import { usePageFont, pageKeyOf } from './page.js';
import { TaskActions } from './side-peek.js';
import { ConnectionStatus } from './connection-status.js';
import { useIsMobile } from './theme.js';
import { breadcrumbsFor, lastUpdatedTs, relativeUpdated } from './ui-helpers.js';

/** Routes whose pages are edited data (Notion shows «Изменено …» only for real pages / databases). */
const UPDATED_ROUTES = new Set(['backlog', 'kanban', 'gantt', 'person']);
/** Settings sections (views/settings.js, #/settings/<id>) → the last breadcrumb. */
const SETTINGS_SECTION_LABELS = {
  profile: 'Мой профиль', appearance: 'Оформление', dicts: 'Свойства и справочники', data: 'Данные', about: 'О приложении',
};
/** Database pages are always full width: the «Полная ширина» switch would do nothing there. */
const DB_ROUTES = new Set(['backlog', 'kanban', 'gantt']);

export function Breadcrumbs({ crumbs }) {
  return html`<nav class="breadcrumbs" aria-label="Путь">${crumbs.map((c, i) => {
    const inner = html`${c.emoji ? html`<span class="crumb-icon emoji" aria-hidden="true">${c.emoji}</span>` : null}<span class="crumb-label">${c.label}</span>`;
    return html`${i ? html`<span class="crumb-sep" aria-hidden="true">/</span>` : null}${c.current || !c.href
      ? html`<span class=${'crumb' + (c.current ? ' is-current' : '')} aria-current=${c.current ? 'page' : undefined}>${inner}</span>`
      : html`<a class="crumb" href=${c.href}>${inner}</a>`}`;
  })}</nav>`;
}

export function useLastUpdated(route) {
  const tasks = useTasks();
  const person = route && route.name === 'person' ? route.params.name : null;
  const taskId = route && route.full ? route.taskId : null;
  return useMemo(() => {
    if (taskId) return lastUpdatedTs(tasks, (t) => t.id === taskId);
    if (!route || !UPDATED_ROUTES.has(route.name)) return null;
    return lastUpdatedTs(tasks, person ? (t) => t.owner === person : null);
  }, [tasks, person, taskId, route && route.name]);
}

function useTick(ms) {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

async function copyLink() {
  const url = window.location.href;
  try {
    await navigator.clipboard.writeText(url);
    actions.toast('Ссылка скопирована', { kind: 'success', timeout: 2500 });
  } catch (e) {
    actions.toast('Не удалось скопировать ссылку', { kind: 'error' });
  }
}

const FONT_OPTIONS = [
  { id: 'default', label: 'По умолчанию', cls: '' },
  { id: 'serif', label: 'С засечками', cls: 'font-option--serif' },
  { id: 'mono', label: 'Моно', cls: 'font-option--mono' },
];

export function PageMenu({ route, updated }) {
  const ui = useUi();
  const mobile = useIsMobile();
  const key = pageKeyOf(route);
  const widthSwitch = !mobile && !(route && DB_ROUTES.has(route.name));
  const [font, setFont] = usePageFont(key);
  const cur = font || 'default';
  const fontPicker = html`<div class="font-picker" role="radiogroup" aria-label="Шрифт страницы">
    ${FONT_OPTIONS.map((o) => html`<button key=${o.id} type="button" role="radio" aria-checked=${cur === o.id ? 'true' : 'false'}
      class=${['font-option', o.cls, cur === o.id && 'is-active'].filter(Boolean).join(' ')} onClick=${() => setFont(o.id)}>
      <span class="font-option-ag" aria-hidden="true">Ag</span><span class="font-option-label">${o.label}</span></button>`)}
  </div>`;
  const items = [
    { type: 'section', label: 'Страница' },
    { key: 'export', icon: 'download', label: 'Экспорт в Excel', hint: '.xlsx', href: actions.exportUrl(), download: '' },
    { key: 'copy', icon: 'link', label: 'Копировать ссылку', onSelect: copyLink },
    { type: 'sep' },
    ...(widthSwitch ? [
      { key: 'full', icon: 'expand', label: 'Полная ширина', toggle: true, checked: !!ui.fullWidth, keepOpen: true, onSelect: () => setUi({ fullWidth: !ui.fullWidth }) },
      { type: 'sep' },
    ] : []),
    { type: 'section', label: 'Шрифт' },
    { type: 'custom', node: fontPicker },
  ];
  return html`<${MenuButton} items=${items} title="Ещё" label="Меню страницы" placement="bottom-end" menuClass="page-menu"
    footer=${updated ? 'Обновлено ' + relativeUpdated(updated) : null} />`;
}

export function Topbar({ route, onMenu }) {
  const me = useMe();
  const dicts = useDicts();
  const presence = usePresence();
  const task = useTask(route && route.full ? route.taskId : null);
  const updated = useLastUpdated(route);
  useTick(30000);
  const eraOf = (name) => eraStyle(me && me.name === name ? me.era : eraFor(name, dicts)).icon;
  const sectionLabel = route && route.name === 'settings' && route.params ? SETTINGS_SECTION_LABELS[route.params.section] || null : null;
  const crumbs = breadcrumbsFor(route, { task, eraOf, sectionLabel });
  const others = (presence || []).map((u) => u.name).filter((n) => !me || n !== me.name);
  const fullTask = route && route.full && route.taskId ? route.taskId : null;
  return html`<header class="topbar">
    <button type="button" class="icon-btn topbar-menu" title="Меню" aria-label="Открыть боковую панель" aria-controls="kch-sidebar" onClick=${onMenu}>
      <${UiIcon} name="menu" size=${18} /></button>
    <${Breadcrumbs} crumbs=${crumbs} />
    <div class="topbar-actions">
      <${ConnectionStatus} class="topbar-conn" compact />
      ${updated ? html`<span class="topbar-meta" title=${new Date(updated).toLocaleString('ru-RU')}>Обновлено ${relativeUpdated(updated)}</span>` : null}
      <${AvatarStack} names=${others} size="lg" />
      ${fullTask ? html`<${TaskActions} taskId=${fullTask} full />` : html`<${PageMenu} route=${route} updated=${updated} />`}
    </div>
  </header>`;
}
