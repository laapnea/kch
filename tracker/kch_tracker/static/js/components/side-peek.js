/**
 * side-peek.js — the task page in Notion SIDE PEEK (NOTION.md §1, §6): ?task=T-12 over any view,
 * ?task=T-12&full=1 as a full page, full screen on phones.
 *
 *   import { SidePeek, TaskPage, usePeekList, TaskListProvider, getPeekList } from '../components/side-peek.js';
 *
 *   SidePeek({full=false, scope=null})  (App renders it; views never need to)
 *       Reads the route (taskId / full). Header: «‹» back (phones), «»» close, «⤢ Открыть как страницу» (not on
 *       phones: the peek is full screen there), breadcrumb «✅ Задачи / T-12», viewers (avatars of people looking at
 *       the same task — only while connected: offline the presence is stale), then TaskActions:
 *       prev/next ‹ › within the list the current view published (usePeekList), «···» menu (Архивировать /
 *       Вернуть из архива, Копировать ссылку, Удалить — admin, with confirmation). Full page (?full=1): no
 *       header of its own — the topbar shows the breadcrumbs and TaskActions (one toolbar, Notion).
 *       scope = {data-era, data-theme} of the page underneath (App: person pages) → the peek matches it.
 *       Phones: under the header a compact connection line (.peek-conn: «Офлайн · 2 изменения ждут отправки»,
 *       tap = retry) while not connected — the sidebar status is off-canvas and the peek covers the topbar.
 *   TaskActions({taskId, full=false}) — those task controls (the topbar uses them on the full page).
 *       Body: type icon (📄 / 🐞 BugFix / 🔬 Исследование), inline-editable title (Enter saves, Esc reverts),
 *       property rows (PropRow: ID, Статус, Стрим, Тип, Ответственный, Приоритет, Начало, Конец, Дедлайн + «Когда»,
 *       Зависит от, Jira, Архив, Создана), text blocks «Прогресс» / «Комментарий» (save on blur / Ctrl+Enter;
 *       a concurrent change by someone else raises the conflict dialog instead of being overwritten),
 *       «История» (api/tasks/<id>/history + live events, described with format.describeEvent),
 *       «Сейчас смотрят». Presence «viewing» follows ?task= automatically (main.js → sync.setViewing).
 *       Esc closes (after inner popovers), focus moves into the peek and returns to the opener, Tab is kept
 *       inside; a click on the empty page background closes it (Notion), clicks on other tasks switch it.
 *   TaskPage({taskId, full}) — the page content alone (e.g. to embed).
 *   usePeekList(ids)  — a view publishes the ordered ids it currently shows (filtered + sorted) so the peek's
 *                       ‹ › buttons walk that list; cleared when the view unmounts. ids = null → publish nothing
 *                       (a child view that publishes its own order wins, e.g. the board on a person page).
 *   TaskListProvider({ids, children}) — the same as a wrapper component.
 */
import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib/h.js';
import { store, useTask, useMe, useViewers, onTx, useDicts, useStore } from '../core/store.js';
import { isTempId } from '../core/reducer.js';
import { useRoute, openTask, closeTask } from '../core/router.js';
import * as actions from '../core/actions.js';
import { normalizeField } from '../core/model.js';
import { describeEvent, fieldLabel } from './format.js';
import { UiIcon } from './ui-icons.js';
import { MenuButton, useLayer, useFocusTrap, useFocusReturn } from './menu.js';
import { PropRow, commitField, displayId } from './property-editors.js';
import { Avatar, PersonChip, AvatarStack } from './person-chip.js';
import { EmptyState } from './empty-state.js';
import { confirmAction } from './modal.js';
import { consumeTitleFocus } from './new-task.js';
import { taskIcon, shortTime, presenceTip } from './ui-helpers.js';
import { useIsMobile } from './theme.js';
import { ConnectionStatus } from './connection-status.js';

// ─── the list the current view shows (prev / next) ──────────────────────────

let peekList = { ids: [], token: null, version: 0 };
const listSubs = new Set();

function setPeekList(ids, token) {
  peekList = { ids: ids || [], token, version: peekList.version + 1 };
  for (const fn of [...listSubs]) fn();
}

export function getPeekList() { return peekList.ids; }

export function usePeekList(ids) {
  const token = useRef({});
  const off = ids === null;
  const key = off ? null : (ids || []).join('\n');
  useEffect(() => {
    // null = "not mine to publish" (e.g. a page whose embedded board publishes its own order): withdraw a list
    // this caller published before, never touch someone else's
    if (off) { if (peekList.token === token.current) setPeekList([], null); return; }
    setPeekList(ids || [], token.current);
  }, [key]);
  useEffect(() => () => { if (peekList.token === token.current) setPeekList([], null); }, []);
}

export function TaskListProvider({ ids, children }) {
  usePeekList(ids);
  return children;
}

function usePeekNeighbours(id) {
  const [, force] = useState(0);
  const seen = useRef(peekList.version);
  seen.current = peekList.version;
  useEffect(() => {
    const on = () => force((n) => n + 1);
    listSubs.add(on);
    // the view that mounted in the same commit may have published its list BEFORE this effect ran
    // (effects run child-first): catch up instead of keeping the stale list
    if (seen.current !== peekList.version) on();
    return () => listSubs.delete(on);
  }, []);
  const ids = peekList.ids;
  const i = ids.indexOf(id);
  if (i < 0) return { prev: null, next: null, index: -1, total: ids.length };
  return { prev: i > 0 ? ids[i - 1] : null, next: i < ids.length - 1 ? ids[i + 1] : null, index: i, total: ids.length };
}

// ─── history ─────────────────────────────────────────────────────────────────

function useHistory(taskId) {
  const [state, setState] = useState({ id: null, events: null, error: null });
  useEffect(() => {
    if (!taskId || isTempId(taskId)) { setState({ id: taskId, events: [], error: null }); return undefined; }
    let alive = true;
    setState({ id: taskId, events: null, error: null });
    actions.getHistory(taskId).then(
      (r) => { if (alive) setState({ id: taskId, events: (r && r.events) || [], error: null }); },
      (e) => { if (alive) setState({ id: taskId, events: [], error: e }); },
    );
    const off = onTx((ev) => {
      if (!alive || !ev || ev.entity_id !== taskId) return;
      setState((s) => (s.id !== taskId || !s.events || s.events.some((x) => x.seq === ev.seq)
        ? s : { ...s, events: [ev, ...s.events] }));
    });
    return () => { alive = false; off(); };
  }, [taskId]);
  return state.id === taskId ? state : { id: taskId, events: null, error: null };
}

function HistoryItem({ ev, dicts }) {
  const d = describeEvent(ev, dicts);
  let body;
  if (ev.type === 'task.updated' && d.changes.length) {
    body = d.changes.map((c, i) => html`<span key=${c.field}>${i ? '; ' : ' изменил(а) '}${c.field === 'archived' || c.field === 'rank' ? c.text
      : html`${c.label}: <span class="diff-old">${c.fromText}</span> → <span class="diff-new">${c.toText}</span>`}</span>`);
  } else {
    body = ' ' + d.verb;
  }
  return html`<li class="history-item">
    ${ev.actor ? html`<${Avatar} name=${ev.actor} size="sm" />` : html`<span class="avatar avatar--sm">·</span>`}
    <span class="history-text"><b>${ev.actor || 'Система'}</b>${body}</span>
    <span class="history-time" title=${ev.ts ? new Date(ev.ts).toLocaleString('ru-RU') : ''}>${shortTime(ev.ts)}</span>
  </li>`;
}

// ─── editable text blocks ────────────────────────────────────────────────────

function autoGrow(t) {
  if (!t) return;
  t.style.height = 'auto';
  t.style.height = t.scrollHeight + 'px';
}

/** Textarea that keeps a local draft while focused and saves on blur (with CAS base). */
function BlockField({ task, field, className, placeholder, singleLine = false, label, autoFocusSelect = false }) {
  const ref = useRef(null);
  const value = task[field] ?? '';
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const base = useRef(value);
  useEffect(() => { if (!focused) setDraft(value); }, [value, focused]);
  useLayoutEffect(() => { autoGrow(ref.current); });
  useEffect(() => {
    if (autoFocusSelect && ref.current) {
      ref.current.focus();
      try { ref.current.select(); } catch (e) { /* ignore */ }
    }
  }, [autoFocusSelect]);
  const save = () => {
    const v = singleLine ? draft.replace(/\s*\n\s*/g, ' ') : draft;
    if (field === 'title' && !v.trim()) { setDraft(value); actions.toast('Название задачи не может быть пустым', { kind: 'error' }); return; }
    if (normalizeField(field, v) !== normalizeField(field, base.current)) commitField(task.id, field, v, { base: base.current });
  };
  return html`<textarea ref=${ref} class=${className} rows="1" value=${draft} placeholder=${placeholder} aria-label=${label || fieldLabel(field)}
    data-field=${field} maxlength=${field === 'title' ? 500 : 5000} spellcheck="true"
    onFocus=${() => { base.current = task[field] ?? ''; setFocused(true); }}
    onBlur=${() => { setFocused(false); save(); }}
    onInput=${(e) => { setDraft(e.currentTarget.value); autoGrow(e.currentTarget); }}
    onKeyDown=${(e) => {
      if (e.isComposing) return;
      if ((singleLine && e.key === 'Enter') || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); e.currentTarget.blur(); } else if (e.key === 'Escape' && singleLine && draft.trim() && draft !== (base.current ?? '') && actions.isDraft(task.id)) {
        e.preventDefault(); // a NEW task: Esc keeps what was typed (saves it — the first real input creates the task)
        e.currentTarget.blur();
      } else if (e.key === 'Escape' && singleLine && draft !== (base.current ?? '')) {
        e.preventDefault(); // the title: revert first; the next Esc closes the peek
        setDraft(base.current ?? '');
        setTimeout(() => ref.current && ref.current.blur(), 0);
      } else if (e.key === 'Escape' && !singleLine) {
        // text blocks (Notion): Esc leaves the block and KEEPS the text — blur saves it; the next Esc closes
        e.preventDefault();
        e.currentTarget.blur();
      }
    }}></textarea>`;
}

// ─── page ────────────────────────────────────────────────────────────────────

/** Presence is only true while connected (offline the «viewing» list is stale). */
const selLive = (s) => s.conn.status === 'online';

const PROPS = ['id', 'status', 'stream', 'type', 'owner', 'priority', 'start_date', 'end_date', 'deadline', 'depends_on', 'jira', 'archived', 'created'];

function taskLink(id) {
  const base = window.location.href.split('#')[0];
  return `${base}#/backlog?task=${encodeURIComponent(id)}`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    actions.toast('Ссылка скопирована', { kind: 'success', timeout: 2500 });
  } catch (e) {
    actions.toast('Не удалось скопировать ссылку: ' + text, { kind: 'error' });
  }
}

export function TaskPage({ taskId }) {
  const task = useTask(taskId);
  const dicts = useDicts();
  const viewers = useViewers(task ? task.id : taskId);
  const live = useStore(selLive, Object.is); // offline, «Сейчас смотрят» would be stale
  const history = useHistory(task ? task.id : taskId);
  const [titleFocus] = useState(() => consumeTitleFocus(taskId));
  if (!task) {
    return html`<div class="peek-page"><${EmptyState} icon="page" title="Задача не найдена"
      text="Возможно, её удалили или ссылка устарела." actionLabel="Закрыть" onAction=${() => closeTask()} /></div>`;
  }
  return html`<div class="peek-page" data-task-page=${task.id}>
    <div class="peek-icon emoji" aria-hidden="true">${taskIcon(task)}</div>
    ${task._pending && actions.isDraft(task.id) ? html`<div class="peek-pending peek-draft muted" data-draft="">Черновик: задача сохранится, когда вы введёте название или заполните любое поле</div>`
      : task._pending ? html`<div class="peek-pending muted"><span class="spinner" aria-hidden="true"></span> Создаётся…</div>` : null}
    <${BlockField} key="title" task=${task} field="title" className="peek-title peek-title-input" placeholder="Без названия"
      singleLine label="Название задачи" autoFocusSelect=${titleFocus} />
    <div class="props">${PROPS.map((f) => html`<${PropRow} key=${f} task=${task} field=${f} />`)}</div>
    <div class="peek-divider"></div>
    <section class="peek-section">
      <h3 class="peek-section-title">Прогресс</h3>
      <${BlockField} key="progress" task=${task} field="progress" className="block-text" placeholder="Что сделано, что дальше…" />
    </section>
    <section class="peek-section">
      <h3 class="peek-section-title">Комментарий</h3>
      <${BlockField} key="comment" task=${task} field="comment" className="block-text" placeholder="Добавьте комментарий…" />
    </section>
    <section class="peek-section" aria-label="История изменений">
      <h3 class="peek-section-title peek-section-title--muted"><${UiIcon} name="history" />История</h3>
      ${history.events == null ? html`<div class="history-loading muted"><span class="spinner" aria-hidden="true"></span> Загружаем историю…</div>`
        : history.events.length ? html`<ul class="history">${history.events.slice(0, 50).map((ev) => html`<${HistoryItem} key=${ev.seq} ev=${ev} dicts=${dicts} />`)}</ul>`
          : html`<div class="muted history-empty">${isTempId(task.id) ? 'История появится после сохранения задачи.' : 'Изменений пока нет.'}</div>`}
    </section>
    ${viewers.length && live ? html`<section class="peek-section"><div class="viewers"><${UiIcon} name="eye" />Сейчас смотрят:
      ${viewers.map((u) => html`<${PersonChip} key=${u.name} name=${u.name} />`)}</div></section>` : null}
  </div>`;
}

function taskMenuItems({ task, full, me }) {
  const items = [];
  if (task && !isTempId(task.id)) {
    items.push({ key: 'arch', icon: task.archived ? 'restore' : 'archive', label: task.archived ? 'Вернуть из архива' : 'Архивировать', onSelect: () => actions.setArchived(task.id, !task.archived) });
    items.push({ key: 'copy', icon: 'copy', label: 'Копировать ссылку', onSelect: () => copyText(taskLink(task.id)) });
    items.push({ key: 'full', icon: full ? 'peek' : 'expand', label: full ? 'Открыть в боковой панели' : 'Открыть как страницу', onSelect: () => openTask(task.id, { full: !full }) });
    if (me && me.is_admin) {
      items.push({ type: 'sep' });
      items.push({
        key: 'del', icon: 'trash', label: 'Удалить', danger: true,
        onSelect: async () => {
          const ok = await confirmAction({
            title: `Удалить задачу ${task.id}?`,
            text: 'Задача исчезнет у всех без возможности восстановления. Если она просто больше не нужна — лучше архивировать.',
            confirmLabel: 'Удалить навсегда',
          });
          if (ok && await actions.deleteTask(task.id)) closeTask();
        },
      });
    }
  }
  return items;
}

/**
 * The task's own controls: (full page: «Открыть в боковой панели») · ‹ › within the published list ·
 * «···» (Архивировать, Копировать ссылку, Открыть как страницу, Удалить) · (full page: × close).
 * The side peek shows them in its header; on the full page (?full=1) the TOPBAR shows them (one toolbar).
 */
export function TaskActions({ taskId, full = false }) {
  const task = useTask(taskId);
  const me = useMe();
  const nav = usePeekNeighbours(task ? task.id : taskId);
  const id = task ? task.id : taskId;
  const footer = task && task.updated_by ? `Изменил(а) ${task.updated_by} · ${shortTime(task.updated_at)}` : null;
  return html`
    ${full ? html`<button type="button" class="icon-btn" title="Открыть в боковой панели" aria-label="Открыть в боковой панели"
      disabled=${!task} onClick=${() => openTask(id, { full: false })}><${UiIcon} name="peek" size=${18} /></button>` : null}
    ${nav.total > 1 && nav.index >= 0 ? html`
      <button type="button" class="icon-btn" title="Предыдущая задача" aria-label="Предыдущая задача" disabled=${!nav.prev} onClick=${() => nav.prev && openTask(nav.prev, { full })}><${UiIcon} name="chevron-up" size=${18} /></button>
      <button type="button" class="icon-btn" title="Следующая задача" aria-label="Следующая задача" disabled=${!nav.next} onClick=${() => nav.next && openTask(nav.next, { full })}><${UiIcon} name="chevron-down" size=${18} /></button>` : null}
    ${task && !isTempId(task.id) ? html`<${MenuButton} items=${() => taskMenuItems({ task, full, me })} title="Ещё" label="Действия с задачей" footer=${footer} />` : null}
    ${full ? html`<button type="button" class="icon-btn" title="Закрыть" aria-label="Закрыть страницу задачи" onClick=${() => closeTask()}><${UiIcon} name="close" size=${18} /></button>` : null}`;
}

/**
 * SidePeek({full=false, scope=null})   scope: {'data-era', 'data-theme'} of the page it opens over — a task
 * opened from a dark-era person page opens dark as well (one scheme per window, like Notion).
 */
export function SidePeek({ full = false, scope = null }) {
  const route = useRoute();
  const taskId = route.taskId;
  const task = useTask(taskId);
  const viewers = useViewers(task ? task.id : taskId);
  // presence is only true while we are connected: offline it would show people «here» with stale data
  const live = useStore(selLive, Object.is);
  const ref = useRef(null);
  const bodyRef = useRef(null);
  const mobile = useIsMobile();
  useFocusReturn(true);
  useFocusTrap(ref, true);

  // a new task opens under its temp id and switches to the real id when the server confirms:
  // keep the page mounted across that switch (the title may be in the middle of being typed)
  const keyRef = useRef({ id: null, key: null });
  let stableKey = taskId;
  if (keyRef.current.id === taskId) stableKey = keyRef.current.key;
  else {
    const prev = keyRef.current.id;
    if (prev && isTempId(prev) && store.getState().idMap[prev] === taskId) stableKey = keyRef.current.key;
    keyRef.current = { id: taskId, key: stableKey };
  }

  // focus into the peek when it opens / switches task (unless the title takes it)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) {
      try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [stableKey]);

  useLayer({
    onEscape: () => closeTask(),
    onOutside: full || mobile ? null : (e) => {
      const t = e.target;
      // Notion: a click on the empty page background closes the peek; clicks on tasks / controls do not
      if (!t || !t.closest || !t.closest('.main-scroll')) return;
      if (t.closest('[data-task-id], [data-task], button, a, input, textarea, select, label, [role="button"], [role="menuitem"], [tabindex], .nt-table, .board, .tl')) return;
      closeTask();
    },
    contains: (t) => !!(ref.current && ref.current.contains(t)),
  });

  const id = task ? task.id : taskId;
  const shownId = task ? displayId(task) : taskId;
  const attrs = scope && !full ? scope : {};

  return html`<aside ref=${ref} class=${'peek' + (full ? ' peek--full' : '')} role=${full ? 'main' : 'dialog'} aria-modal=${!full && mobile ? 'true' : undefined}
      aria-label=${'Задача ' + (shownId || '')} tabindex="-1" data-peek=${id} ...${attrs}>
    ${full ? null : html`<header class="peek-header">
      <button type="button" class="icon-btn peek-back" title="Назад" aria-label="Назад" onClick=${() => closeTask()}><${UiIcon} name="chevron-left" size=${18} /></button>
      <button type="button" class="icon-btn peek-close" title="Закрыть (Esc)" aria-label="Закрыть" onClick=${() => closeTask()}><${UiIcon} name="double-chevron-right" size=${18} /></button>
      <button type="button" class="icon-btn peek-expand" title="Открыть как страницу" aria-label="Открыть как страницу"
        disabled=${!task} onClick=${() => openTask(id, { full: true })}><${UiIcon} name="expand" size=${18} /></button>
      <nav class="breadcrumbs" aria-label="Путь"><a class="crumb" href="#/backlog" aria-label="Задачи"><span class="crumb-icon emoji">✅</span><span class="crumb-label peek-crumb-db">Задачи</span></a>
        <span class="crumb-sep">/</span><span class="crumb is-current" aria-current="page"><span class="crumb-label">${shownId}</span></span></nav>
      <span class="spacer"></span>
      ${viewers.length && live ? html`<${AvatarStack} names=${viewers.map((u) => u.name)} size="md" tip=${presenceTip(viewers.map((u) => u.name), { suffix: viewers.length > 1 ? 'смотрят эту задачу' : 'смотрит эту задачу' })} />` : null}
      <${TaskActions} taskId=${taskId} />
    </header>`}
    ${!full && mobile && !live ? html`<${ConnectionStatus} compact class="peek-conn" />` : null}
    <div class="peek-body" ref=${bodyRef}>
      <${TaskPage} key=${stableKey} taskId=${taskId} />
    </div>
  </aside>`;
}
