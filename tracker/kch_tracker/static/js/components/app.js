/**
 * app.js — the Notion-style application shell (NOTION.md §2). main.js renders the default export once the
 * session is authenticated and the data is loaded.
 *
 *   <div class="app [is-sidebar-collapsed] [is-sidebar-open]">
 *     <Sidebar/> <div class="sidebar-scrim"/>
 *     <div class="main" data-era=… data-theme=…>      ← era scope on person pages (topbar + page share the era)
 *       <Topbar/> <OfflineBanner/> (offline start: the device copy is shown)
 *       <div class="main-scroll"> routed view (views/index.js, lazy + skeleton) </div>
 *       (?task=…&full=1 → the task page replaces the scroller)
 *     </div>
 *     <BottomBar/> (phones)  <SidePeek/> (?task=…; over a dark-era person page it is dark too)
 *   </div>
 *   + QuickFind, Toasts, ConflictDialog (portals)
 *
 * Keyboard: ⌘K / Ctrl+K Quick Find · ⌘\ / Ctrl+\ sidebar (phones: drawer) · Esc closes the top-most layer
 * (menus → dialogs → peek → drawer). Records recent pages/tasks for Quick Find, sets document.title,
 * resets the scroll position on navigation, shows a sticky offline toast while changes wait to be sent.
 *
 *   import App, { App as NamedApp, BottomBar, RoutedView } from '../components/app.js';
 */
import { html, useState, useEffect, useRef, useErrorBoundary } from '../lib/h.js';
import { useUi, setUi, useMe, useDicts, useStore, shallowEqual, useTask, pushToast, dismissToast } from '../core/store.js';
import { useRoute } from '../core/router.js';
import { retryNow } from '../core/sync.js';
import { eraFor } from '../core/eras.js';
import { isTempId } from '../core/reducer.js';
import { ensureCss } from '../lib/css.js';
import { pendingText } from './format.js';
import { UiIcon } from './ui-icons.js';
import { Sidebar, useUnreadCount } from './sidebar.js';
import { Topbar } from './topbar.js';
import { SidePeek } from './side-peek.js';
import { QuickFind, toggleQuickFind, openQuickFind, recordRecent } from './quick-find.js';
import { Toasts } from './toasts.js';
import { ConflictDialog } from './conflict-dialog.js';
import { EmptyState } from './empty-state.js';
import { OfflineBanner, useShownSnapshot } from './offline-banner.js';
import { PageSkeleton } from './skeleton.js';
import { createTaskWith } from './new-task.js';
import { scopeAttrs, useIsMobile } from './theme.js';
import { useLayer, useFocusTrap } from './menu.js';
import { pageKeyOf } from './page.js';
import { useView, VIEW_META, preloadAllViews } from '../views/index.js';

ensureCss('css/shell.css');

// ─── routed page ─────────────────────────────────────────────────────────────

export function RoutedView({ route }) {
  const { View, error, retry } = useView(route.name);
  const [err, resetErr] = useErrorBoundary((e) => { console.error(e); }); // eslint-disable-line no-console
  const meta = VIEW_META[route.name] || VIEW_META.backlog;
  if (err) {
    return html`<div class="page"><${EmptyState} icon="warning" title="В этом разделе произошла ошибка"
      text=${String((err && err.message) || err)} actionLabel="Попробовать снова" onAction=${resetErr} /></div>`;
  }
  if (error) {
    return html`<div class="page"><${EmptyState} icon="cloud-off" title="Не удалось загрузить раздел"
      text="Проверьте соединение с сервером и попробуйте ещё раз." actionLabel="Повторить" onAction=${retry} /></div>`;
  }
  if (!View) return html`<${PageSkeleton} db=${meta.db} />`;
  return html`<${View} route=${route} />`;
}

// ─── mobile bottom bar ───────────────────────────────────────────────────────

export function BottomBar({ route }) {
  const me = useMe();
  const unread = useUnreadCount();
  const mine = route.name === 'person' && me && route.params.name === me.name;
  const personName = route.name === 'person' ? route.params.name : null;
  return html`<nav class="bottombar" aria-label="Быстрые действия">
    <a class=${'bottombar-item' + (mine ? ' is-active' : '')} href="#/me" aria-current=${mine ? 'page' : undefined}>
      <${UiIcon} name="home" size=${22} /><span class="bottombar-label">Мои задачи</span></a>
    <button type="button" class="bottombar-item" onClick=${openQuickFind}><${UiIcon} name="search" size=${22} /><span class="bottombar-label">Поиск</span></button>
    <a class=${'bottombar-item' + (route.name === 'feed' ? ' is-active' : '')} href="#/feed" aria-current=${route.name === 'feed' ? 'page' : undefined}>
      <span class="bottombar-icon"><${UiIcon} name="inbox" size=${22} />${unread > 0 ? html`<span class="bottombar-badge" aria-label=${'Новых: ' + unread}>${unread > 99 ? '99+' : unread}</span>` : null}</span>
      <span class="bottombar-label">Лента</span></a>
    <button type="button" class="bottombar-item" onClick=${() => createTaskWith(personName ? { owner: personName } : {})}>
      <${UiIcon} name="compose" size=${22} /><span class="bottombar-label">Создать</span></button>
  </nav>`;
}

// ─── app ─────────────────────────────────────────────────────────────────────

const selectConnToast = (s) => ({ status: s.conn.status, pending: s.pending.length });

/**
 * The sticky «Нет связи с сервером» toast. Its own component: useConn() changes with every event
 * (lastSeq) and every queued / acknowledged command (pending) — subscribing the App root to it
 * re-rendered the whole tree on each of them (review: ~0.85 s per edit with 2000 tasks).
 */
function OfflineToast() {
  useOfflineToast();
  return null;
}

function useOfflineToast() {
  const conn = useStore(selectConnToast, shallowEqual);
  const copy = useShownSnapshot(); // the offline banner of the device copy already says it (and offers «Повторить»)
  const shown = useRef(false);
  useEffect(() => {
    if (conn.status !== 'offline' || copy) {
      if (shown.current) { dismissToast('kch-offline'); shown.current = false; }
      return undefined;
    }
    const t = setTimeout(() => {
      shown.current = true;
      const p = pendingText(conn.pending);
      pushToast(`Нет связи с сервером${p ? ' · ' + p : ''}`, {
        id: 'kch-offline', kind: 'error', timeout: 0, action: { label: 'Повторить', onClick: () => retryNow() },
      });
    }, shown.current ? 0 : 2500);
    return () => clearTimeout(t);
  }, [conn.status, conn.pending, copy]);
}

function useDocumentTitle(route) {
  const task = useTask(route.taskId);
  useEffect(() => {
    let t;
    if (route.taskId) t = task ? `${isTempId(task.id) ? 'Новая задача' : task.id} ${task.title || ''}`.trim() : route.taskId;
    else if (route.name === 'person') t = route.params.name;
    else t = (VIEW_META[route.name] || {}).title;
    document.title = (t ? t + ' · ' : '') + 'КЧ Трекер';
  });
}

function useRecent(route) {
  useEffect(() => {
    if (route.taskId && !isTempId(route.taskId)) recordRecent({ kind: 'task', key: route.taskId });
  }, [route.taskId]);
  const key = pageKeyOf(route);
  useEffect(() => { recordRecent({ kind: 'page', key }); }, [key]);
}

export function App() {
  const route = useRoute();
  const ui = useUi();
  const me = useMe();
  const dicts = useDicts();
  const mobile = useIsMobile();
  const [drawer, setDrawer] = useState(false);
  const scrollRef = useRef(null);
  const sidebarWrap = useRef(null);

  useEffect(() => { if (!mobile) setDrawer(false); }, [mobile]);
  useEffect(() => { setDrawer(false); }, [route.hash]);

  const toggleSidebar = () => {
    if (mobile) setDrawer((d) => !d);
    else setUi({ sidebarCollapsed: !ui.sidebarCollapsed });
  };
  const openSidebar = () => {
    if (mobile) setDrawer(true);
    else setUi({ sidebarCollapsed: false });
  };

  useEffect(() => {
    const onKey = (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      if (e.code === 'KeyK' || e.key === 'k' || e.key === 'K') { e.preventDefault(); toggleQuickFind(); } else if (e.code === 'Backslash' || e.key === '\\') { e.preventDefault(); toggleSidebar(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // mobile drawer = a layer (Esc / tap outside closes) with a focus trap. The scrim closes it on CLICK
  // (it counts as inside for the pointerdown walk): closing on pointerdown removed the scrim before the
  // click, which then fell through to whatever lay beneath (e.g. opened a property editor)
  useLayer({
    onEscape: () => setDrawer(false),
    onOutside: () => setDrawer(false),
    contains: (t) => !!(t && t.classList && t.classList.contains('sidebar-scrim'))
      || !!(sidebarWrap.current && sidebarWrap.current.querySelector('.sidebar') && sidebarWrap.current.querySelector('.sidebar').contains(t)),
  }, mobile && drawer);
  useFocusTrap(sidebarWrap, mobile && drawer);
  useEffect(() => {
    if (!(mobile && drawer) || !sidebarWrap.current) return;
    const first = sidebarWrap.current.querySelector('.sidebar a, .sidebar button');
    if (first) first.focus({ preventScroll: true });
  }, [drawer]);

  // scroll to top on page change (not on query changes)
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [route.path]);

  // warm the other views after the first paint (data-views-ready marks the end — tests wait for it
  // before cutting the network)
  const appRef = useRef(null);
  useEffect(() => {
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 800));
    let alive = true;
    const h = idle(() => {
      preloadAllViews().then(() => { if (alive && appRef.current) appRef.current.dataset.viewsReady = '1'; });
    }, { timeout: 2000 });
    return () => { alive = false; if (window.cancelIdleCallback && typeof h === 'number') window.cancelIdleCallback(h); };
  }, []);

  useDocumentTitle(route);
  useRecent(route);

  const full = !!(route.taskId && route.full);
  const personName = route.name === 'person' && !full ? route.params.name : null;
  const era = personName ? (me && me.name === personName ? me.era : eraFor(personName, dicts)) : null;
  const scope = era ? scopeAttrs(era) : {};
  const appCls = ['app', !mobile && ui.sidebarCollapsed && 'is-sidebar-collapsed', mobile && drawer && 'is-sidebar-open'].filter(Boolean).join(' ');
  const viewKey = route.name + ':' + (route.params.name || route.params.section || '');

  return html`<div class=${appCls} data-route=${route.name} ref=${appRef}>
    <div class="sidebar-wrap" ref=${sidebarWrap} inert=${(mobile && !drawer) || (!mobile && ui.sidebarCollapsed) ? true : undefined}>
      <${Sidebar} route=${route} mobile=${mobile} onNavigate=${() => setDrawer(false)}
        onCollapse=${() => (mobile ? setDrawer(false) : setUi({ sidebarCollapsed: true }))} />
    </div>
    <div class="sidebar-scrim" aria-hidden="true" onClick=${() => setDrawer(false)}></div>
    <div class="main" ...${scope}>
      <${Topbar} route=${route} onMenu=${openSidebar} />
      <${OfflineBanner} />
      ${full ? html`<${SidePeek} full key="full" />`
        : html`<main class="main-scroll" ref=${scrollRef} id="main-scroll" tabindex="-1" aria-label="Страница">
          <${RoutedView} key=${viewKey} route=${route} />
        </main>`}
    </div>
    ${mobile ? html`<${BottomBar} route=${route} />` : null}
    ${route.taskId && !full ? html`<${SidePeek} key="peek" scope=${scope['data-theme'] ? { 'data-theme': scope['data-theme'] } : null} />` : null}
    <${OfflineToast} />
    <${QuickFind} />
    <${ConflictDialog} />
    <${Toasts} />
  </div>`;
}

export default App;
