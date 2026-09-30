/**
 * sidebar.js — the Notion left sidebar (NOTION.md §2 Desktop 1–5).
 *
 *   import { Sidebar, useUnreadCount } from '../components/sidebar.js';
 *
 *   Sidebar({route, onNavigate?, onCollapse, mobile=false})
 *     1. workspace row «📋 КЧ Трекер ▾» (menu: Моя страница, Настройки, Выйти) + «««» collapse (Ctrl+\ / ⌘\)
 *     2. «Поиск» (Quick Find, Ctrl+K), «Лента» (unread count since ui.lastVisitSeq, foreign events only),
 *        «Настройки»
 *     3. «Рабочее пространство»: ✅ Задачи ▸ (Таблица / Доска / Хронология), 📊 Статистика
 *     4. «Люди»: 👥 Все люди, me first «(вы)», then everyone active — era emoji + presence dot (era accent;
 *        not for me: I am always online). Phones: no «Ctrl+K» hint.
 *     5. footer: ConnectionStatus + «+ Новая задача»
 *   Tree toggles persist in localStorage 'kch_sidebar_tree'. onNavigate() is called after any row click
 *   (the App closes the mobile drawer).
 *   useUnreadCount() → number of events by other people after ui.lastVisitSeq (api/events + live onTx).
 */
import { html, useState, useEffect } from '../lib/h.js';
import { store, useMe, useUi, useDicts, usePresence, onTx } from '../core/store.js';
import * as actions from '../core/actions.js';
import { navigate, personHref } from '../core/router.js';
import { dictItems } from '../core/model.js';
import { eraStyle } from '../core/notion.js';
import { eraFor } from '../core/eras.js';
import { UiIcon } from './ui-icons.js';
import { MenuButton } from './menu.js';
import { ConnectionStatus } from './connection-status.js';
import { openQuickFind } from './quick-find.js';
import { createTaskWith } from './new-task.js';

const TREE_KEY = 'kch_sidebar_tree';
function loadTree() {
  try { return { tasks: true, stats: false, ...(JSON.parse(localStorage.getItem(TREE_KEY) || '{}') || {}) }; } catch (e) { return { tasks: true, stats: false }; }
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

/** The per-task echoes of a dict.renamed (task.updated without cmd_id) — the feed shows them as ONE item. */
const isRenameEcho = (e) => !!e && e.type === 'task.updated' && e.cmd_id == null;

export function useUnreadCount() {
  const me = useMe();
  const ui = useUi();
  const since = ui.lastVisitSeq;
  const meName = me ? me.name : null;
  const [base, setBase] = useState(0);
  const [live, setLive] = useState(0);
  useEffect(() => {
    setBase(0);
    setLive(0);
    if (since == null || !meName) return undefined;
    let alive = true;
    const startSeq = store.getState().seq;
    if (startSeq > since) {
      actions.getEvents({ since, limit: 200 }).then((r) => {
        if (!alive) return;
        const evs = ((r && r.events) || []).filter((e) => e.seq > since && e.seq <= startSeq && e.actor !== meName && !isRenameEcho(e));
        setBase(evs.length);
      }, () => { /* offline: count live events only */ });
    }
    const off = onTx((ev) => { if (ev.seq > startSeq && ev.seq > since && ev.actor !== meName && !isRenameEcho(ev)) setLive((n) => n + 1); });
    return () => { alive = false; off(); };
  }, [since, meName]);
  return base + live;
}

function Row({ href, onClick, icon, emoji, label, selected, depth = 0, toggle = null, badge = null, extra = null, muted = false, title, dataNav }) {
  const cls = ['sidebar-row', selected && 'is-selected', muted && 'sidebar-row--muted'].filter(Boolean).join(' ');
  const inner = html`
    ${toggle}
    <span class="sidebar-icon" aria-hidden="true">${emoji ? html`<span class="emoji">${emoji}</span>` : html`<${UiIcon} name=${icon} size=${18} />`}</span>
    <span class="sidebar-label">${label}</span>
    ${extra}${badge}`;
  if (href) {
    return html`<a class=${cls} style=${{ '--depth': depth }} href=${href} aria-current=${selected ? 'page' : undefined} title=${title}
      data-nav=${dataNav} onClick=${onClick}>${inner}</a>`;
  }
  return html`<button type="button" class=${cls} style=${{ '--depth': depth }} title=${title} data-nav=${dataNav} onClick=${onClick}>${inner}</button>`;
}

function Toggle({ open, onToggle, label }) {
  return html`<span class=${'sidebar-toggle' + (open ? ' is-open' : '')} role="button" tabindex="0" aria-expanded=${open ? 'true' : 'false'}
    aria-label=${(open ? 'Свернуть ' : 'Развернуть ') + label}
    onClick=${(e) => { e.preventDefault(); e.stopPropagation(); onToggle(); }}
    onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onToggle(); } }}>
    <${UiIcon} name="chevron-right" size=${12} /></span>`;
}

export function Sidebar({ route, onNavigate, onCollapse, mobile = false }) {
  const me = useMe();
  const dicts = useDicts();
  const presence = usePresence();
  const unread = useUnreadCount();
  const [tree, setTree] = useState(loadTree);
  const flip = (k) => setTree((t) => {
    const n = { ...t, [k]: !t[k] };
    try { localStorage.setItem(TREE_KEY, JSON.stringify(n)); } catch (e) { /* ignore */ }
    return n;
  });
  const nav = () => { if (onNavigate) onNavigate(); };
  const online = new Set((presence || []).map((u) => u.name));
  const people = dictItems(dicts, 'person', { activeOnly: true }).map((p) => p.value);
  const ordered = me && people.includes(me.name) ? [me.name, ...people.filter((n) => n !== me.name)] : people;
  const r = route || { name: 'backlog', params: {} };
  const personName = r.name === 'person' ? r.params.name : null;
  const onTask = r.taskId && r.full;
  const wsItems = [
    { key: 'me', emoji: me ? eraStyle(me.era).icon : '📄', label: 'Моя страница', onSelect: () => { navigate('#/me'); nav(); } },
    { key: 'settings', icon: 'settings', label: 'Настройки', onSelect: () => { navigate('#/settings'); nav(); } },
    { type: 'sep' },
    { key: 'logout', icon: 'logout', label: 'Выйти', onSelect: () => actions.logout() },
  ];
  return html`<aside class="sidebar" aria-label="Боковая панель" id="kch-sidebar">
    <div class="sidebar-header">
      <${MenuButton} className="workspace" items=${wsItems} placement="bottom-start" label="Рабочее пространство КЧ Трекер"
        footer=${me ? `Вы вошли как ${me.name}${me.is_admin ? ' · администратор' : ''}` : null}>
        <span class="workspace-icon"><span class="emoji">📋</span></span><span class="workspace-name">КЧ Трекер</span><${UiIcon} name="chevron-down" size=${12} />
      </${MenuButton}>
      <button type="button" class="icon-btn icon-btn--sm sidebar-collapse" title=${`Свернуть (${MOD_KEY}\\)`} aria-label="Свернуть боковую панель"
        onClick=${onCollapse}><${UiIcon} name="double-chevron-left" size=${16} /></button>
    </div>
    <nav class="sidebar-scroll" aria-label="Разделы">
      <div class="sidebar-group">
        <${Row} icon="search" label="Поиск" dataNav="search" onClick=${() => { nav(); openQuickFind(); }}
          extra=${mobile ? null : html`<span class="kbd">${MOD_KEY}K</span>`} />
        <${Row} icon="inbox" label="Лента" href="#/feed" dataNav="feed" selected=${r.name === 'feed'} onClick=${nav}
          badge=${unread > 0 ? html`<span class="sidebar-badge" aria-label=${'Новых событий: ' + unread}>${unread > 99 ? '99+' : unread}</span>` : null} />
        <${Row} icon="settings" label="Настройки" href="#/settings" dataNav="settings" selected=${r.name === 'settings'} onClick=${nav} />
      </div>
      <div class="sidebar-section"><div class="sidebar-section-label">Рабочее пространство</div>
        <${Row} emoji="✅" label="Задачи" href="#/backlog" dataNav="tasks" onClick=${nav} selected=${!!onTask}
          toggle=${html`<${Toggle} open=${tree.tasks} onToggle=${() => flip('tasks')} label="Задачи" />`} />
        ${tree.tasks ? html`
          <${Row} depth=${1} icon="table" label="Таблица" href="#/backlog" dataNav="backlog" selected=${r.name === 'backlog' && !onTask} onClick=${nav} />
          <${Row} depth=${1} icon="board" label="Доска" href="#/kanban" dataNav="kanban" selected=${r.name === 'kanban' && !onTask} onClick=${nav} />
          <${Row} depth=${1} icon="timeline" label="Хронология" href="#/gantt" dataNav="gantt" selected=${r.name === 'gantt' && !onTask} onClick=${nav} />` : null}
        <${Row} emoji="📊" label="Статистика" href="#/stats" dataNav="stats" selected=${r.name === 'stats'} onClick=${nav}
          toggle=${html`<${Toggle} open=${tree.stats} onToggle=${() => flip('stats')} label="Статистика" />`} />
        ${tree.stats ? html`<div class="sidebar-row sidebar-row--muted sidebar-row--empty" style=${{ '--depth': 1 }}><span class="sidebar-label faint">Нет вложенных страниц</span></div>` : null}
      </div>
      <div class="sidebar-section"><div class="sidebar-section-label">Люди</div>
        <${Row} emoji="👥" label="Все люди" href="#/people" dataNav="people" selected=${r.name === 'people'} onClick=${nav} />
        ${ordered.map((name) => {
          const st = eraStyle(me && me.name === name ? me.era : eraFor(name, dicts));
          return html`<${Row} key=${name} emoji=${st.icon} href=${personHref(name)} dataNav=${'person:' + name} selected=${personName === name} onClick=${nav}
            label=${me && me.name === name ? html`${name} <span class="faint">(вы)</span>` : name}
            extra=${online.has(name) && !(me && me.name === name) ? html`<span class=${'presence-dot presence-dot--inline presence-dot--' + st.accent} title="в сети" aria-label="в сети"></span>` : null} />`;
        })}
      </div>
    </nav>
    <div class="sidebar-footer">
      <${ConnectionStatus} />
      <${Row} icon="plus" label="Новая задача" muted dataNav="new-task" onClick=${() => { nav(); createTaskWith(r.name === 'person' && personName ? { owner: personName } : {}); }} />
    </div>
  </aside>`;
}
