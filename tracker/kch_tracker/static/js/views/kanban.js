/**
 * views/kanban.js — «Задачи · Доска» (#/kanban): the Notion BOARD view of the one «Задачи» database
 * (NOTION.md §3 «Доска»). Pure layout / move maths live in ./kanban-helpers.js (node-tested).
 *
 *   export default function View({route})     Page «Задачи» → DatabaseBlock (tab «Доска», the same URL filters as
 *                                             the table: #/kanban?owner=Аида&status=Review …) → Board
 *   export function Board({tasks, scope='embedded', lock={}, defaults={}, prefs?, onPrefsChange?})
 *       The board alone (person pages embed it: pass lock={{owner: name}} so «+ Новая» / drops keep the owner
 *       and the «Ответственный» sub-groups are not offered). tasks = the already filtered tasks.
 *   export function useBoardPrefs(scope) → [prefs, setPrefs(patch)]     view settings persisted in localStorage
 *       'kch_board_view' per scope ('main' | 'person' | …): {sub:'none'|'owner'|'stream', hidden:[status…], hideEmpty}
 *   export function boardViewMenu(prefs, setPrefs, {lock}) → Menu items for DatabaseBlock viewMenu («···»):
 *       Подгруппы (Нет / Ответственный / Стрим), «Скрывать пустые группы», «Показать скрытые группы».
 *
 * Board (Notion look, app.css .board-*; view CSS css/views/kanban.css):
 *   columns = active statuses in dictionary order + «Без статуса» when non-empty; header = status tag + count +
 *   «···» (Новая задача, Показать все, Свернуть группу → «Скрытые группы» strip at the right end) + «+».
 *   Final columns (Done / Cancelled) show the latest 30 cards by updated_at + «Показать все»; long columns page
 *   by 50 («Показать ещё»). Order inside a column = rank. Sub-groups (swimlanes) by Ответственный / Стрим.
 *   Card: «T-12 Название», stream + priority tags, owner avatar + name, «Когда» (red overdue / orange ≤ 3 дн.),
 *   Jira link, presence dot (someone else has it open), flash + FLIP animation when a teammate moves it.
 *   «+ Новая» per cell: inline title composer (Enter creates with that status / lane, stays open for the next).
 * Moving cards:
 *   pointer drag (mouse: 5 px threshold; touch / pen: long-press 380 ms so scrolling still works) → a rotated
 *   ghost follows the pointer, a drop placeholder shows the slot, the source card fades; auto-scroll near the
 *   board / page edges; Esc cancels; dropping on a hidden group row moves it there. The drop is ONE
 *   actions.updateTask(id, {status, owner|stream, rank}) (field CAS on the server, optimistic here). If a
 *   teammate moved the card while it was being dragged, nothing is sent: the ConflictDialog asks (commitField
 *   with the drag-start value as base). A concurrent drop by someone else ends in the server's conflict →
 *   the same dialog, and the card snaps to the server state.
 *   keyboard: Enter / Space open the side peek · ←/→ move the card to the previous / next column ·
 *   ↑/↓ focus the previous / next card · Alt+↑/↓ reorder inside the column · Shift+F10 / «···» → card menu
 *   (Открыть, Открыть как страницу, Переместить в…, Архивировать). Moves are announced (aria-live).
 * Every card carries data-task-id (the side peek never closes on it); the peek's ‹ › walk the board order.
 */
import { html, useState, useRef, useMemo, useEffect, useLayoutEffect } from '../lib/h.js';
import { store, useTasks, useDicts, useTask, useViewers, useRecentlyChanged, isRecentlyChanged, onTx } from '../core/store.js';
import { useFilters, openTask } from '../core/router.js';
import * as actions from '../core/actions.js';
import {
  NONE, applyFilters, activeFilterCount, emptyFilters, dictItems, dictOrder, whenText, jiraHref, rankBetween, normalizeField,
  formatDateLong,
} from '../core/model.js';
import { ensureCss } from '../lib/css.js';
import { Page } from '../components/page.js';
import { DatabaseBlock } from '../components/database.js';
import { Tag } from '../components/tag.js';
import { PersonChip } from '../components/person-chip.js';
import { UiIcon } from '../components/ui-icons.js';
import { Popover, Menu, MenuButton, useLayer } from '../components/menu.js';
import { EmptyState } from '../components/empty-state.js';
import { usePeekList } from '../components/side-peek.js';
import { commitField } from '../components/property-editors.js';
import { usePersonStyle } from '../components/theme.js';
import { notionColorName } from '../core/notion.js';
import { useSharedToday } from '../components/shared-hooks.js';
import { memo } from '../components/memo.js';
import { whenClass, jiraLabel, defaultsFromFilters, presenceTip } from '../components/ui-helpers.js';
import { pluralize } from '../components/format.js';
import {
  buildBoard, dropPatch, reorderPatch, adjacentColumn, cellKey, normalizePrefs, groupLabel, priorityLabel,
  SUBGROUPS, SUB_LABELS, FINAL_LIMIT, PAGE_SIZE,
} from './kanban-helpers.js';

ensureCss('css/views/kanban.css');

const LANE_FIELD = { owner: 'owner', stream: 'stream' };
const LONG_PRESS_MS = 380;
const MOUSE_SLOP = 5;
const TOUCH_SLOP = 10;
const EDGE = 56;
const MAX_SPEED = 22;
const HELP_ID = 'kb-card-help';
const TASKS_FORMS = ['задача', 'задачи', 'задач'];
const MOVE_FIELDS = ['status', 'rank', 'owner', 'stream', 'archived'];

// ─── view prefs (localStorage, per scope) ────────────────────────────────────

const PREFS_KEY = 'kch_board_view';
let prefsAll = null;
const prefsSubs = new Set();

function loadPrefs() {
  if (prefsAll) return prefsAll;
  prefsAll = {};
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_KEY) : null;
    const o = raw ? JSON.parse(raw) : null;
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) prefsAll[k] = normalizePrefs(v);
  } catch (e) { /* private mode / bad JSON */ }
  return prefsAll;
}

function getPrefs(scope) {
  const all = loadPrefs();
  if (!all[scope]) all[scope] = normalizePrefs(null); // stable identity (useMemo deps)
  return all[scope];
}

function setPrefsFor(scope, patch) {
  const next = normalizePrefs({ ...getPrefs(scope), ...patch });
  prefsAll = { ...loadPrefs(), [scope]: next };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefsAll)); } catch (e) { /* ignore */ }
  for (const fn of [...prefsSubs]) fn();
}

export function useBoardPrefs(scope = 'embedded') {
  const [, force] = useState(0);
  useEffect(() => {
    const on = () => force((n) => n + 1);
    prefsSubs.add(on);
    return () => prefsSubs.delete(on);
  }, []);
  return [getPrefs(scope), (patch) => setPrefsFor(scope, patch)];
}

export function boardViewMenu(prefs, setPrefs, { lock = {} } = {}) {
  const subs = SUBGROUPS.filter((s) => !(LANE_FIELD[s] && lock[LANE_FIELD[s]] != null));
  const items = [
    { type: 'section', label: 'Подгруппы' },
    ...subs.map((s) => ({
      key: 'sub-' + s, label: SUB_LABELS[s], radio: true, checked: prefs.sub === s, selected: prefs.sub === s,
      onSelect: () => setPrefs({ sub: s }),
    })),
    { type: 'sep' },
    { type: 'section', label: 'Группы' },
    { key: 'hide-empty', label: 'Скрывать пустые группы', toggle: true, checked: prefs.hideEmpty, keepOpen: true,
      onSelect: () => setPrefs({ hideEmpty: !prefs.hideEmpty }) },
  ];
  if (prefs.hidden.length) {
    items.push({ key: 'show-hidden', icon: 'eye', label: `Показать скрытые группы (${prefs.hidden.length})`, onSelect: () => setPrefs({ hidden: [] }) });
  }
  return items;
}

// ─── small helpers ───────────────────────────────────────────────────────────

const fromNone = (v) => (v == null || v === NONE ? null : v);
const sameLane = (a, b) => (a == null ? null : String(a)) === (b == null ? null : String(b));
const laneAttr = (v) => (v == null ? undefined : String(v));

function colLabelOf(value) {
  return groupLabel('status', value);
}

// ─── card ────────────────────────────────────────────────────────────────────

function Presence({ names }) {
  const style = usePersonStyle(names[0]);
  const tip = presenceTip(names, { suffix: names.length > 1 ? 'сейчас смотрят' : 'сейчас смотрит' });
  return html`<span class="board-card-presence has-tip" data-tip=${tip} role="img" aria-label=${tip}>
    <span class=${'presence-dot presence-dot--inline presence-dot--' + style.accent}></span></span>`;
}

function Jira({ value }) {
  const href = jiraHref(value);
  const label = jiraLabel(value);
  const inner = html`<${UiIcon} name="link" size=${12} /><span class="board-card-jira-key">${label}</span>`;
  return href
    ? html`<a class="board-card-jira" href=${href} target="_blank" rel="noopener noreferrer" title=${'Jira: ' + value}
        aria-label=${'Jira ' + label} data-no-drag>${inner}</a>`
    : html`<span class="board-card-jira" title=${'Jira: ' + value}>${inner}</span>`;
}

function Priority({ value, dicts }) {
  const level = dictOrder(dicts, 'priority', value);
  return html`<span class=${'board-card-prio' + (level === 0 ? ' is-top' : '')} title=${'Приоритет: ' + value}>
    <${UiIcon} name="flag" size=${12} />${priorityLabel(value)}</span>`;
}

function CardBody({ task, sub }) {
  const dicts = useDicts();
  const today = useSharedToday();
  const w = whenText(task.deadline, today);
  return html`
    <div class="board-card-title"><span class="board-card-id">${task._pending ? '…' : task.id}</span><span class="board-card-text">${task.title || 'Без названия'}</span></div>
    <div class="board-card-props">
      ${sub !== 'stream' ? html`<${Tag} kind="stream" value=${task.stream} size="sm" />` : null}
      ${task.priority ? html`<${Priority} value=${task.priority} dicts=${dicts} />` : null}
      ${sub !== 'owner' && task.owner ? html`<${PersonChip} name=${task.owner} size="sm" />` : null}
      ${w ? html`<span class=${'when ' + whenClass(task, dicts, today)} title=${'Дедлайн: ' + formatDateLong(task.deadline)}>${w}</span>` : null}
      ${task.jira ? html`<${Jira} value=${task.jira} />` : null}
    </div>`;
}

const BoardCard = memo(function BoardCard({ task, drag = null, sub = 'none' }) {
  const flash = useRecentlyChanged(task.id);
  const viewers = useViewers(task.id);
  const names = viewers.map((v) => v.name);
  const cls = ['board-card', drag === 'ghost' && 'is-ghost', drag === 'hidden' && 'is-drag-hidden', flash && 'is-flash',
    task._pending && 'is-pending', task.archived && 'is-archived'].filter(Boolean).join(' ');
  return html`<article class=${cls} data-task-id=${task.id} tabindex="0" aria-roledescription="карточка"
      aria-label=${`${task._pending ? '' : task.id + ' '}${task.title || ''}`} aria-describedby=${HELP_ID}
      aria-keyshortcuts="Enter ArrowLeft ArrowRight Alt+ArrowUp Alt+ArrowDown Shift+F10">
    <${CardBody} task=${task} sub=${sub} />
    ${names.length ? html`<${Presence} names=${names} />` : null}
    <button type="button" class="icon-btn icon-btn--xs board-card-menu" tabindex="-1" data-card-menu data-no-drag
      aria-label=${'Действия с задачей ' + task.id} aria-haspopup="menu"><${UiIcon} name="more-horizontal" size=${16} /></button>
  </article>`;
});

// ─── card menu («···» / Shift+F10) ──────────────────────────────────────────

function CardMenu({ anchor, taskId, onClose, onMove }) {
  const task = useTask(taskId);
  const dicts = useDicts();
  const [step, setStep] = useState('root');
  if (!task) return null;
  let items;
  let header = null;
  if (step === 'root') {
    items = [
      { key: 'open', icon: 'peek', label: 'Открыть', hint: 'Enter', onSelect: () => openTask(taskId) },
      { key: 'full', icon: 'expand', label: 'Открыть как страницу', onSelect: () => openTask(taskId, { full: true }) },
      { key: 'move', icon: 'arrow-right', label: 'Переместить в…', hint: '← →', keepOpen: true, onSelect: () => setStep('move') },
      { type: 'sep' },
      { key: 'archive', icon: task.archived ? 'restore' : 'archive', label: task.archived ? 'Вернуть из архива' : 'Архивировать',
        onSelect: () => actions.setArchived(taskId, !task.archived) },
    ];
  } else {
    header = html`<button type="button" class="menu-item menu-back" onClick=${() => setStep('root')}>
      <span class="menu-icon"><${UiIcon} name="chevron-left" size=${18} /></span><span class="menu-label muted">Переместить ${task.id} в…</span></button>`;
    const cur = task.status || NONE;
    const values = dictItems(dicts, 'status', { activeOnly: true, include: task.status }).map((it) => it.value);
    items = [
      { type: 'section', label: 'Статус' },
      ...[...values, NONE].map((v) => ({
        key: v,
        keywords: v === NONE ? 'без статуса пусто' : v,
        label: v === NONE ? html`<span class="muted">Без статуса</span>` : html`<${Tag} kind="status" value=${v} />`,
        selected: v === cur,
        disabled: v === cur,
        onSelect: () => onMove(taskId, v),
      })),
    ];
  }
  return html`<${Popover} anchor=${anchor} onClose=${onClose} placement="bottom-end" className="menu board-card-popover" role="presentation">
    <${Menu} key=${step} items=${items} header=${header}
      label=${step === 'move' ? 'Переместить в' : 'Действия с задачей'} onClose=${onClose} />
  </${Popover}>`;
}

// ─── new card composer («+ Новая») ───────────────────────────────────────────

function Composer({ onCreate, onClose }) {
  const [text, setText] = useState('');
  const ref = useRef(null);
  const textRef = useRef('');
  textRef.current = text;
  useEffect(() => { if (ref.current) ref.current.focus({ preventScroll: false }); }, []);
  const submit = () => {
    const t = textRef.current.trim();
    if (!t) return false;
    onCreate(t);
    setText('');
    textRef.current = '';
    return true;
  };
  return html`<div class="board-card board-composer">
    <textarea ref=${ref} class="board-composer-input" rows="2" value=${text} maxlength="500"
      placeholder="Введите название…" aria-label="Название новой задачи"
      onInput=${(e) => setText(e.currentTarget.value)}
      onKeyDown=${(e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } else if (e.key === 'Escape') { e.preventDefault(); onClose('escape'); }
      }}
      onBlur=${() => { submit(); onClose('blur'); }} />
    <div class="board-composer-hint">Enter — создать · Esc — отмена</div>
  </div>`;
}

// ─── column header / hidden groups ───────────────────────────────────────────

function StatusLabel({ value, label }) {
  return value === NONE
    ? html`<span class="board-none-label">${label}</span>`
    : html`<${Tag} kind="status" value=${value} />`;
}

function ColumnHeader({ col, lanes, expandedAll, onAdd, onHide, onToggleAll }) {
  const items = () => [
    { key: 'add', icon: 'plus', label: 'Новая задача', onSelect: onAdd },
    ...(col.final && col.total > FINAL_LIMIT && !lanes ? [{
      key: 'all', icon: 'eye', label: expandedAll ? `Показывать последние ${FINAL_LIMIT}` : `Показать все (${col.total})`, onSelect: onToggleAll,
    }] : []),
    { type: 'sep' },
    { key: 'hide', icon: 'collapse', label: 'Свернуть группу', desc: 'Уберётся в «Скрытые группы» справа', onSelect: onHide },
  ];
  return html`<header class="board-col-header">
    <${StatusLabel} value=${col.value} label=${col.label} />
    <span class="board-col-count" aria-label=${pluralize(col.total, TASKS_FORMS)}>${col.total}</span>
    <span class="board-col-actions">
      <${MenuButton} items=${items} className="icon-btn icon-btn--sm" label=${`Действия с группой «${col.label}»`} title="Действия с группой" />
      ${!lanes ? html`<button type="button" class="icon-btn icon-btn--sm" title="Новая задача в начале группы" aria-label=${`Новая задача в начале группы «${col.label}»`}
        onClick=${onAdd}><${UiIcon} name="plus" size=${16} /></button>` : null}
    </span>
  </header>`;
}

function HiddenGroups({ columns, dropCol, onShow }) {
  if (!columns.length) return null;
  return html`<aside class="board-hidden" aria-label="Скрытые группы">
    <div class="board-hidden-title">Скрытые группы</div>
    ${columns.map((c) => html`<button key=${c.value} type="button" data-drop-col=${c.value} data-drop-hidden="1"
        class=${'board-hidden-row' + (dropCol === c.value ? ' is-drop-target' : '')}
        title="Показать группу" aria-label=${`Показать группу «${c.label}», ${pluralize(c.total, TASKS_FORMS)}`} onClick=${() => onShow(c.value)}>
      <${StatusLabel} value=${c.value} label=${c.label} /><span class="board-col-count">${c.total}</span>
      <span class="board-hidden-eye"><${UiIcon} name="eye" size=${16} /></span></button>`)}
  </aside>`;
}

// ─── cell ────────────────────────────────────────────────────────────────────

function Cell({ lane, col, cell, drag, sub, composer, onOpenComposer, onCreate, onCloseComposer, onMore, lanes }) {
  const isTarget = !!(drag && drag.over && !drag.over.hidden && drag.over.col === col.value && sameLane(drag.over.lane, lane.value));
  const out = [];
  const comp = composer && composer.col === col.value && sameLane(composer.lane, lane.value) ? composer : null;
  if (comp && comp.pos === 'top') {
    out.push(html`<${Composer} key="composer-top" onCreate=${(t) => onCreate(lane.value, col.value, t, 'top')} onClose=${onCloseComposer} />`);
  }
  let ri = 0;
  const placeholder = html`<div key="drop" class="board-drop" style=${{ '--drop-h': (drag ? drag.h : 60) + 'px' }} aria-hidden="true"></div>`;
  for (const t of cell.tasks) {
    if (drag && t.id === drag.id) {
      out.push(html`<${BoardCard} key=${t.id} task=${t} sub=${sub} drag=${isTarget ? 'hidden' : 'ghost'} />`);
      continue;
    }
    if (isTarget && ri === drag.over.index) out.push(placeholder);
    out.push(html`<${BoardCard} key=${t.id} task=${t} sub=${sub} />`);
    ri += 1;
  }
  if (isTarget && drag.over.index >= ri) out.push(placeholder);
  const more = cell.more > 0 || (cell.mode === 'final' && cell.total > FINAL_LIMIT && cell.more === 0);
  const cls = ['board-col', 'board-col--' + notionColorName(col.color), lanes && 'board-cell', isTarget && 'is-drop-target'].filter(Boolean).join(' ');
  const body = html`<div class="board-cards">
      ${out}
      ${more ? html`<button type="button" class="board-more" onClick=${() => onMore(lane.value, col.value, cell)}>
        ${cell.more > 0
          ? (cell.mode === 'final' ? `Показать все (ещё ${cell.more})` : `Показать ещё ${Math.min(PAGE_SIZE, cell.more)} из ${cell.more}`)
          : `Показывать последние ${FINAL_LIMIT}`}</button>` : null}
      ${comp && comp.pos !== 'top'
        ? html`<${Composer} key="composer" onCreate=${(t) => onCreate(lane.value, col.value, t, 'bottom')} onClose=${onCloseComposer} />`
        : html`<button type="button" class="board-add" onClick=${() => onOpenComposer(lane.value, col.value, 'bottom')}
            aria-label=${`Новая задача в группе «${col.label}»${lanes ? ' · ' + lane.label : ''}`}><${UiIcon} name="plus" size=${16} />Новая</button>`}
    </div>`;
  return { cls, body };
}

// ─── drag & drop controller ──────────────────────────────────────────────────

function scopeSource(el) {
  return el && el.closest ? el.closest('[data-theme]:not(html), [data-era]:not(html)') : null;
}

function makeGhost(card, rect) {
  const layer = document.createElement('div');
  layer.className = 'kb-drag-layer';
  layer.setAttribute('aria-hidden', 'true');
  const src = scopeSource(card);
  for (const a of ['data-theme', 'data-era']) { const v = src && src.getAttribute(a); if (v) layer.setAttribute(a, v); }
  const g = card.cloneNode(true);
  g.classList.remove('is-flash', 'is-ghost', 'is-drag-hidden');
  g.classList.add('is-dragging', 'kb-ghost');
  g.removeAttribute('tabindex');
  g.removeAttribute('data-task-id');
  g.removeAttribute('aria-describedby');
  g.style.width = rect.width + 'px';
  layer.appendChild(g);
  document.body.appendChild(layer);
  return { layer, el: g };
}

/** Where would the card land for the pointer at (x, y)? Reads the live DOM (cards, placeholder). */
function hitTest(boardEl, id, x, y, prev) {
  const hit = document.elementFromPoint(x, y);
  const el = hit && hit.closest ? hit.closest('[data-drop-col]') : null;
  if (!el || !boardEl.contains(el)) {
    const r = boardEl.getBoundingClientRect();
    const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    return inside ? prev : null;
  }
  const col = el.getAttribute('data-drop-col');
  if (el.hasAttribute('data-drop-hidden')) return { col, lane: null, index: 0, hidden: true };
  const laneA = el.getAttribute('data-drop-lane');
  const lane = laneA == null ? null : laneA;
  const list = el.querySelector('.board-cards');
  const cards = list ? [...list.children].filter((c) => c.classList.contains('board-card') && c.hasAttribute('data-task-id')
    && c.getAttribute('data-task-id') !== id) : [];
  // natural positions: as if neither the placeholder nor the faded source card took space in this cell
  const shifters = [];
  const ph = list && list.querySelector(':scope > .board-drop');
  if (ph) { const r = ph.getBoundingClientRect(); shifters.push({ top: r.top, h: r.height + 8 }); }
  const srcEl = list && list.querySelector(`:scope > .board-card.is-ghost[data-task-id="${CSS.escape(id)}"]`);
  if (srcEl) { const r = srcEl.getBoundingClientRect(); if (r.height) shifters.push({ top: r.top, h: r.height + 8 }); }
  let index = 0;
  for (const c of cards) {
    const r = c.getBoundingClientRect();
    let top = r.top;
    for (const s of shifters) if (s.top < r.top) top -= s.h;
    if (top + r.height / 2 < y) index += 1;
  }
  return { col, lane, index, hidden: false };
}

function sameOver(a, b) {
  if (!a || !b) return a === b;
  return a.col === b.col && sameLane(a.lane, b.lane) && a.index === b.index && !!a.hidden === !!b.hidden;
}

function useCardDrag(boardRef, commit) {
  const [drag, setDrag] = useState(null);
  const st = useRef(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const stopListeners = (s) => {
    window.removeEventListener('pointermove', s.onMove, true);
    window.removeEventListener('pointerup', s.onUp, true);
    window.removeEventListener('pointercancel', s.onCancel, true);
    window.removeEventListener('touchmove', s.onTouchMove, { passive: false, capture: true });
    window.removeEventListener('blur', s.onCancel);
    clearTimeout(s.timer);
    cancelAnimationFrame(s.raf);
    if (s.card) {
      s.card.classList.remove('is-lifting');
      try { if (s.card.hasPointerCapture && s.card.hasPointerCapture(s.pointerId)) s.card.releasePointerCapture(s.pointerId); } catch (e) { /* gone */ }
    }
    if (s.ghost) s.ghost.layer.remove();
    document.body.classList.remove('kb-dragging');
    const b = boardRef.current;
    if (b) b.classList.remove('is-dragging');
  };

  const swallowClick = () => {
    const kill = (e) => { e.preventDefault(); e.stopPropagation(); };
    window.addEventListener('click', kill, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', kill, { capture: true }), 0);
  };

  // Esc while the button is still held: the release that follows must not click (open) the card either
  const swallowOnRelease = () => {
    const on = () => { swallowClick(); cleanup(); };
    const cleanup = () => { window.removeEventListener('pointerup', on, true); clearTimeout(t); };
    const t = setTimeout(cleanup, 10000);
    window.addEventListener('pointerup', on, true);
  };

  const finish = (drop, { held = false } = {}) => {
    const s = st.current;
    if (!s) return;
    st.current = null;
    stopListeners(s);
    if (!s.started) return;
    if (held) swallowOnRelease(); else swallowClick();
    setDrag(null);
    if (drop && s.over) commitRef.current(s.id, s.over, s.base);
  };

  const placeGhost = (s) => {
    if (s.ghost) s.ghost.el.style.transform = `translate(${s.x - s.offX}px, ${s.y - s.offY}px) rotate(2.5deg)`;
  };

  const retarget = (s) => {
    const b = boardRef.current;
    if (!b) return;
    const over = hitTest(b, s.id, s.x, s.y, s.over);
    if (sameOver(over, s.over)) return;
    s.over = over;
    setDrag((d) => (d && d.id === s.id ? { ...d, over } : d));
  };

  const autoScroll = (s) => {
    const b = boardRef.current;
    if (!b || !st.current || st.current !== s) return;
    const r = b.getBoundingClientRect();
    const speed = (d) => Math.min(MAX_SPEED, Math.ceil((d / EDGE) * MAX_SPEED));
    let dx = 0;
    if (s.x < r.left + EDGE) dx = -speed(r.left + EDGE - s.x);
    else if (s.x > r.right - EDGE) dx = speed(s.x - (r.right - EDGE));
    const vs = b.scrollHeight > b.clientHeight + 1 ? b : b.closest('.main-scroll');
    let dy = 0;
    if (vs) {
      const vr = vs.getBoundingClientRect();
      const top = Math.max(vr.top, 0), bottom = Math.min(vr.bottom, window.innerHeight);
      if (s.y < top + EDGE) dy = -speed(top + EDGE - s.y);
      else if (s.y > bottom - EDGE) dy = speed(s.y - (bottom - EDGE));
    }
    let moved = false;
    if (dx) { const before = b.scrollLeft; b.scrollLeft += dx; moved = b.scrollLeft !== before; }
    if (dy && vs) { const before = vs.scrollTop; vs.scrollTop += dy; moved = moved || vs.scrollTop !== before; }
    if (moved) retarget(s);
    s.raf = requestAnimationFrame(() => autoScroll(s));
  };

  const begin = (s) => {
    const card = s.card;
    if (!card || !card.isConnected) { finish(false); return; }
    const rect = card.getBoundingClientRect();
    s.started = true;
    s.offX = s.x0 - rect.left;
    s.offY = s.y0 - rect.top;
    card.classList.remove('is-lifting');
    s.ghost = makeGhost(card, rect);
    placeGhost(s);
    // mouse: keep receiving the pointer even outside the window (a release there still ends the drag)
    if (!s.touch) { try { card.setPointerCapture(s.pointerId); } catch (e) { /* not active any more */ } }
    document.body.classList.add('kb-dragging');
    const b = boardRef.current;
    if (b) b.classList.add('is-dragging');
    // initial slot = where the card is now (same column / lane, same index) → no jump
    const cellEl = card.closest('[data-drop-col]');
    const siblings = cellEl ? [...cellEl.querySelectorAll(':scope .board-cards > .board-card[data-task-id]')] : [];
    const idx = siblings.filter((c) => c.getAttribute('data-task-id') !== s.id).findIndex((c) => (c.compareDocumentPosition(card) & 2) !== 0);
    s.over = cellEl ? {
      col: cellEl.getAttribute('data-drop-col'),
      lane: cellEl.hasAttribute('data-drop-lane') ? cellEl.getAttribute('data-drop-lane') : null,
      index: idx < 0 ? Math.max(0, siblings.length - 1) : idx,
      hidden: false,
    } : null;
    setDrag({ id: s.id, h: Math.round(rect.height), over: s.over });
    s.raf = requestAnimationFrame(() => autoScroll(s));
  };

  const onPointerDown = (e, base) => {
    if (st.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('a, button, input, textarea, select, [data-no-drag]')) return;
    const card = e.target.closest('.board-card[data-task-id]');
    const b = boardRef.current;
    if (!card || !b || !b.contains(card) || card.classList.contains('board-composer')) return;
    const touch = e.pointerType !== 'mouse';
    const s = {
      id: card.getAttribute('data-task-id'), card, pointerId: e.pointerId, touch, base,
      x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, started: false, over: null, timer: 0, raf: 0, ghost: null,
    };
    s.onMove = (ev) => {
      if (ev.pointerId !== s.pointerId) return;
      s.x = ev.clientX; s.y = ev.clientY;
      if (!s.started) {
        const d = Math.hypot(s.x - s.x0, s.y - s.y0);
        if (!s.touch) { if (d > MOUSE_SLOP) begin(s); else return; } else { if (d > TOUCH_SLOP) finish(false); return; }
        if (!s.started) return;
      }
      ev.preventDefault();
      placeGhost(s);
      retarget(s);
    };
    s.onUp = (ev) => { if (ev.pointerId === s.pointerId) finish(true); };
    s.onCancel = () => finish(false);
    s.onTouchMove = (ev) => { if (s.started && ev.cancelable) ev.preventDefault(); };
    window.addEventListener('pointermove', s.onMove, true);
    window.addEventListener('pointerup', s.onUp, true);
    window.addEventListener('pointercancel', s.onCancel, true);
    window.addEventListener('touchmove', s.onTouchMove, { passive: false, capture: true });
    window.addEventListener('blur', s.onCancel);
    if (touch) {
      card.classList.add('is-lifting');
      s.timer = setTimeout(() => { if (st.current === s && !s.started) begin(s); }, LONG_PRESS_MS);
    }
    st.current = s;
  };

  const cancel = () => finish(false, { held: true });
  useLayer({ onEscape: cancel }, !!drag);
  useEffect(() => () => { const s = st.current; if (s) { st.current = null; stopListeners(s); } }, []);
  // a live update may re-render the board mid-drag: keep the ghost where the pointer is
  return { drag, onPointerDown, cancel, active: () => !!st.current };
}

// ─── FLIP: animate cards a teammate moved ────────────────────────────────────

function cardPos(root, id) {
  const el = root.querySelector(`.board-card[data-task-id="${CSS.escape(id)}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width) return null;
  const base = root.getBoundingClientRect();
  return { el, x: r.left - base.left + root.scrollLeft, y: r.top - base.top + root.scrollTop };
}

/**
 * Only the cards a TEAMMATE's event touches are measured: their "first" position is read in onTx — synchronously
 * inside the store dispatch, before preact re-renders, so the DOM is still clean and the read costs no layout —
 * and their "last" position after the board re-rendered (a 2000-task board no longer lays out every card per edit).
 */
function useFlip(boardRef, dep, pausedRef) {
  const first = useRef(new Map());
  useEffect(() => onTx((ev) => {
    const root = boardRef.current;
    if (!root || pausedRef.current || typeof ev.type !== 'string' || !ev.type.startsWith('task.')) return;
    const id = ev.entity_id || (ev.payload && ev.payload.task && ev.payload.task.id);
    if (!id || !isRecentlyChanged(id) || first.current.has(id)) return;
    const ch = ev.payload && ev.payload.changes;
    if (ev.type === 'task.updated' && ch && !MOVE_FIELDS.some((f) => f in ch)) return; // a text edit moves nothing
    const p = cardPos(root, id);
    if (p) first.current.set(id, { x: p.x, y: p.y });
  }), []);
  useLayoutEffect(() => {
    const root = boardRef.current;
    const todo = first.current;
    if (!root || !todo.size) return;
    first.current = new Map();
    let reduce = false;
    try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { reduce = false; }
    if (reduce || pausedRef.current) return;
    for (const [id, old] of todo) {
      const p = cardPos(root, id);
      if (!p || typeof p.el.animate !== 'function' || (Math.abs(old.x - p.x) <= 2 && Math.abs(old.y - p.y) <= 2)) continue;
      const el = p.el;
      // while it flies across other columns it stays on top and never catches a click meant for another card
      el.style.pointerEvents = 'none';
      el.style.zIndex = '3';
      const anim = el.animate([{ transform: `translate(${old.x - p.x}px, ${old.y - p.y}px)` }, { transform: 'none' }],
        { duration: 360, easing: 'cubic-bezier(.2, .8, .2, 1)' });
      const done = () => { el.style.pointerEvents = ''; el.style.zIndex = ''; };
      anim.onfinish = done;
      anim.oncancel = done;
    }
  }, [dep]);
}

// ─── the board ───────────────────────────────────────────────────────────────

export function Board({
  tasks, scope = 'embedded', lock = {}, defaults = {}, prefs: prefsProp = null, onPrefsChange = null,
}) {
  const dicts = useDicts();
  const [ownPrefs, setOwnPrefs] = useBoardPrefs(scope);
  const prefs = prefsProp || ownPrefs;
  const setPrefs = onPrefsChange || setOwnPrefs;
  const sub = LANE_FIELD[prefs.sub] && lock[LANE_FIELD[prefs.sub]] != null ? 'none' : prefs.sub;
  const laneField = LANE_FIELD[sub] || null;
  const [expanded, setExpanded] = useState({});
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [composer, setComposer] = useState(null); // {lane, col, pos:'top'|'bottom'}
  const [menu, setMenu] = useState(null); // {id, anchor}
  const [announce, setAnnounce] = useState('');
  const boardRef = useRef(null);
  const focusAfter = useRef(null); // {id, until} — keep the focus on a card that moved (it re-mounts in its new column)
  const focusAdd = useRef(null); // {lane, col} — Esc in the composer returns the focus to that cell's «+ Новая»

  const board = useMemo(() => buildBoard(tasks, dicts, { sub, hidden: prefs.hidden, hideEmpty: prefs.hideEmpty, expanded }),
    [tasks, dicts, sub, prefs.hidden, prefs.hideEmpty, expanded]);
  const boardRefLatest = useRef(board);
  boardRefLatest.current = board;
  const byId = useMemo(() => new Map((tasks || []).map((t) => [t.id, t])), [tasks]);
  const byIdRef = useRef(byId);
  byIdRef.current = byId;

  usePeekList(board.order);

  const say = (text) => setAnnounce((prev) => (prev === text ? text + '\u200b' : text)); // same text → re-announce
  const keepFocus = (id) => { focusAfter.current = { id, until: Date.now() + 1500 }; };

  const findCell = (lane, col) => {
    const ln = boardRefLatest.current.lanes.find((l) => sameLane(l.value, lane));
    return ln ? ln.cells[col] || null : null;
  };

  // one drop = one command; the drag-start values are the CAS base (a teammate's move meanwhile → dialog)
  const commitDrop = (id, over, base) => {
    const task = byIdRef.current.get(id);
    if (!task) { say('Задача больше не показывается на доске — перемещение отменено'); return; }
    let patch;
    let cell = null;
    if (over.hidden) {
      patch = dropPatch(task, { col: over.col, lane: null, index: 0, list: [] }, 'none');
    } else {
      cell = findCell(over.lane, over.col);
      patch = dropPatch(task, {
        col: over.col, lane: laneField ? over.lane : null, index: over.index,
        list: cell ? cell.tasks : [], nextHidden: cell ? cell.nextHidden : null,
      }, sub);
    }
    if (!Object.keys(patch).length) return;
    const moved = ['status', laneField].filter((f) => f && Object.prototype.hasOwnProperty.call(patch, f)
      && normalizeField(f, base[f]) !== normalizeField(f, task[f]));
    if (moved.length) {
      for (const f of moved) commitField(id, f, patch[f], { base: base[f] });
      return;
    }
    if (cell && cell.mode === 'page' && cell.more > 0 && over.index >= cell.tasks.length - 1) {
      const key = cellKey(over.lane, over.col);
      setExpanded((e) => ({ ...e, [key]: cell.tasks.length + 1 }));
    }
    actions.updateTask(id, patch);
    const where = [patch.status !== undefined || over.hidden ? colLabelOf(over.col) : null,
      laneField && patch[laneField] !== undefined ? groupLabel(laneField, over.lane) : null].filter(Boolean).join(' · ');
    say(where ? `${id} перемещена: ${where}` : `${id}: порядок изменён`);
  };

  const dnd = useCardDrag(boardRef, commitDrop);
  const drag = dnd.drag;
  const draggingRef = useRef(false);
  draggingRef.current = !!drag;
  useFlip(boardRef, board, draggingRef);

  useLayoutEffect(() => {
    const a = focusAdd.current;
    if (a) {
      focusAdd.current = null;
      const cells = boardRef.current ? [...boardRef.current.querySelectorAll('[data-drop-col]')] : [];
      const c = cells.find((x) => x.getAttribute('data-drop-col') === String(a.col)
        && sameLane(x.hasAttribute('data-drop-lane') ? x.getAttribute('data-drop-lane') : null, a.lane));
      const btn = c && c.querySelector('.board-add');
      if (btn) btn.focus();
    }
    const f = focusAfter.current;
    if (!f) return;
    if (Date.now() > f.until) { focusAfter.current = null; return; }
    const el = boardRef.current && boardRef.current.querySelector(`.board-card[data-task-id="${CSS.escape(f.id)}"]`);
    if (el && document.activeElement !== el) el.focus({ preventScroll: false });
  });

  const moveTo = (id, col, { focus = false } = {}) => {
    const task = byIdRef.current.get(id) || store.getState().tasks[id];
    if (!task) return;
    const to = fromNone(col);
    if (normalizeField('status', task.status) === to) return;
    if (focus) keepFocus(id);
    actions.updateTask(id, { status: to });
    say(`${id} перемещена: ${colLabelOf(col)}`);
  };

  const cellOfCard = (el) => {
    const c = el.closest('[data-drop-col]');
    if (!c) return null;
    return { col: c.getAttribute('data-drop-col'), lane: c.hasAttribute('data-drop-lane') ? c.getAttribute('data-drop-lane') : null, el: c };
  };

  const onKeyDown = (e) => {
    const card = e.target;
    if (!card.classList || !card.classList.contains('board-card') || !card.hasAttribute('data-task-id')) return;
    const id = card.getAttribute('data-task-id');
    const where = cellOfCard(card);
    if (!where) return;
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if ((e.key === 'Enter' || e.key === ' ') && plain) { e.preventDefault(); openTask(id); return; }
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
      e.preventDefault();
      setMenu({ id, anchor: card.querySelector('[data-card-menu]') || card });
      return;
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && plain) {
      e.preventDefault();
      const next = adjacentColumn(boardRefLatest.current.columns, where.col, e.key === 'ArrowLeft' ? -1 : 1);
      if (next === undefined) { say(e.key === 'ArrowLeft' ? 'Это первая колонка' : 'Это последняя колонка'); return; }
      moveTo(id, next, { focus: true });
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const dir = e.key === 'ArrowUp' ? -1 : 1;
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const cell = findCell(where.lane, where.col);
        const p = cell ? reorderPatch(cell.tasks, id, dir) : null;
        if (!p) { say(dir < 0 ? 'Карточка уже первая' : 'Карточка уже последняя'); return; }
        keepFocus(id);
        actions.updateTask(id, p);
        say(`${id}: ${dir < 0 ? 'выше' : 'ниже'}`);
        return;
      }
      if (plain) {
        e.preventDefault();
        const cards = [...where.el.querySelectorAll('.board-cards > .board-card[data-task-id]')];
        const i = cards.indexOf(card);
        const n = cards[i + dir];
        if (n) n.focus();
      }
    }
  };

  const onClick = (e) => {
    const btn = e.target.closest('[data-card-menu]');
    const card = e.target.closest('.board-card[data-task-id]');
    if (btn && card) { e.stopPropagation(); setMenu({ id: card.getAttribute('data-task-id'), anchor: btn }); return; }
    if (!card || card.classList.contains('board-composer')) return;
    if (e.target.closest('a, button, input, textarea')) return;
    openTask(card.getAttribute('data-task-id'));
  };

  const onPointerDown = (e) => {
    const card = e.target.closest && e.target.closest('.board-card[data-task-id]');
    if (!card) return;
    const t = byIdRef.current.get(card.getAttribute('data-task-id'));
    if (!t) return;
    dnd.onPointerDown(e, { status: t.status ?? null, owner: t.owner ?? null, stream: t.stream ?? null });
  };

  const openComposer = (lane, col, pos) => setComposer({ lane, col, pos });
  const create = (lane, col, title, pos) => {
    const data = { ...defaults, ...lock, title };
    if (col === NONE) delete data.status; else data.status = col;
    if (laneField && lane != null) data[laneField] = fromNone(lane);
    if (pos === 'top') {
      const cell = findCell(lane, col);
      const first = cell && cell.tasks[0];
      const r = first ? Number(first.rank) : NaN;
      if (Number.isFinite(r)) data.rank = rankBetween(null, r);
    }
    const p = actions.createTask(data);
    // the server defaults a new task to «Backlog»: a card created in «Без статуса» gets its status cleared
    if (col === NONE) p.then((t) => { if (t && t.status != null) actions.updateTask(t.id, { status: null }); });
    say(`Создана задача «${title}» · ${colLabelOf(col)}`);
  };
  const onMore = (lane, col, cell) => {
    const key = cellKey(lane, col);
    setExpanded((ex) => {
      const next = { ...ex };
      if (cell.mode === 'final') { if (next[key] === true) delete next[key]; else next[key] = true; } else next[key] = (cell.tasks.length || 0) + PAGE_SIZE;
      return next;
    });
  };
  const hide = (value) => setPrefs({ hidden: [...prefs.hidden.filter((v) => v !== value), value] });
  const show = (value) => setPrefs({ hidden: prefs.hidden.filter((v) => v !== value) });
  const toggleLane = (value) => setCollapsed((s) => {
    const n = new Set(s);
    const k = value == null ? '' : String(value);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });

  // sub-groups need at least one lane; an empty board (no tasks at all) falls back to the plain columns
  const lanesMode = !!laneField && board.lanes.length > 0;
  const dropHiddenCol = drag && drag.over && drag.over.hidden ? drag.over.col : null;
  const closeComposer = (reason) => {
    if (reason === 'escape' && composer) focusAdd.current = { lane: composer.lane, col: composer.col };
    setComposer(null);
  };
  const cellProps = {
    drag, sub, composer, lanes: lanesMode,
    onOpenComposer: openComposer, onCreate: create, onCloseComposer: closeComposer, onMore,
  };
  const header = (col) => html`<${ColumnHeader} col=${col} lanes=${lanesMode}
    expandedAll=${expanded[cellKey(null, col.value)] === true}
    onAdd=${() => openComposer(lanesMode ? (board.lanes[0] ? board.lanes[0].value : null) : null, col.value, 'top')}
    onHide=${() => hide(col.value)}
    onToggleAll=${() => onMore(null, col.value, board.lanes[0].cells[col.value])} />`;

  let content;
  if (!lanesMode) {
    const lane = board.lanes[0] || {
      value: null, label: '', total: 0,
      cells: Object.fromEntries(board.columns.map((c) => [c.value, { tasks: [], total: 0, more: 0, mode: c.final ? 'final' : 'page', nextHidden: null }])),
    };
    content = board.columns.map((col) => {
      const { cls, body } = Cell({ lane, col, cell: lane.cells[col.value], ...cellProps });
      return html`<section key=${col.value} class=${cls} data-drop-col=${col.value} data-col=${col.value}
          aria-label=${`${col.label}, ${pluralize(col.total, TASKS_FORMS)}`}>
        ${header(col)}${body}</section>`;
    });
  } else {
    content = html`<div class="board-grid">
      <div class="board-head">${board.columns.map((col) => html`<div key=${col.value} class=${'board-head-col board-col--' + notionColorName(col.color)} data-col=${col.value}>${header(col)}</div>`)}</div>
      ${board.lanes.map((lane) => {
        const k = lane.value == null ? '' : String(lane.value);
        const isCollapsed = collapsed.has(k);
        const labelNode = lane.value === NONE ? html`<span class="muted">${lane.label}</span>`
          : laneField === 'owner' ? html`<${PersonChip} name=${lane.value} size="md" />`
            : html`<${Tag} kind="stream" value=${lane.value} />`;
        return html`<section key=${'lane:' + k} class=${'board-lane' + (isCollapsed ? ' is-collapsed' : '')} data-lane=${k}
            aria-label=${`${lane.label}, ${pluralize(lane.total, TASKS_FORMS)}`}>
          <div class="board-lane-head">
            <button type="button" class="board-lane-toggle" aria-expanded=${isCollapsed ? 'false' : 'true'}
              aria-label=${(isCollapsed ? 'Развернуть' : 'Свернуть') + ' подгруппу «' + lane.label + '»'} onClick=${() => toggleLane(lane.value)}>
              <${UiIcon} name=${isCollapsed ? 'triangle-right' : 'triangle-down'} size=${14} /></button>
            ${labelNode}<span class="board-col-count">${lane.total}</span>
          </div>
          ${isCollapsed ? null : html`<div class="board-lane-row">${board.columns.map((col) => {
            const { cls, body } = Cell({ lane, col, cell: lane.cells[col.value], ...cellProps });
            return html`<div key=${col.value} class=${cls} data-drop-col=${col.value} data-drop-lane=${laneAttr(lane.value)}
                role="group" aria-label=${`${col.label} · ${lane.label}`}>${body}</div>`;
          })}</div>`}
        </section>`;
      })}
    </div>`;
  }

  return html`<div class=${'board' + (lanesMode ? ' board--lanes' : '') + (drag ? ' is-dragging' : '')} ref=${boardRef}
      onPointerDown=${onPointerDown} onClick=${onClick} onKeyDown=${onKeyDown}
      onContextMenu=${(e) => { if (dnd.active() && e.target.closest('.board-card')) e.preventDefault(); }}>
    ${content}
    <${HiddenGroups} columns=${board.hiddenColumns} dropCol=${dropHiddenCol} onShow=${show} />
    <p id=${HELP_ID} class="sr-only">Enter — открыть задачу. Стрелки влево и вправо — переместить карточку в соседнюю колонку.
      Alt со стрелками вверх и вниз — изменить порядок. Shift+F10 — меню карточки.</p>
    <div class="sr-only" role="status" aria-live="polite">${announce}</div>
    ${menu ? html`<${CardMenu} anchor=${menu.anchor} taskId=${menu.id} onClose=${() => setMenu(null)}
      onMove=${(id, col) => { setMenu(null); moveTo(id, col, { focus: true }); }} />` : null}
  </div>`;
}

// ─── the page ────────────────────────────────────────────────────────────────

export default function View() {
  const [filters, setFilters] = useFilters();
  const all = useTasks();
  const dicts = useDicts();
  const today = useSharedToday();
  const tasks = useMemo(() => applyFilters(all, filters, dicts, today), [all, filters, dicts, today]);
  const [prefs, setPrefs] = useBoardPrefs('main');
  const defaults = useMemo(() => defaultsFromFilters(filters), [filters]);
  const filtered = activeFilterCount(filters) > 0;
  return html`<${Page} icon="✅" title="Задачи" db fill
    description="Все задачи команды КЧ — одна база, три представления. Личные страницы показывают эту же базу.">
    <${DatabaseBlock} activeView="board" fill viewMenu=${boardViewMenu(prefs, setPrefs)}>
      ${!tasks.length && filtered
        ? html`<${EmptyState} title="Нет задач по этим фильтрам" text="Измените фильтры или создайте задачу кнопкой «Создать»."
            actionLabel="Сбросить фильтры" onAction=${() => setFilters(emptyFilters())} />`
        : html`<${Board} tasks=${tasks} scope="main" prefs=${prefs} onPrefsChange=${setPrefs} defaults=${defaults} />`}
    </${DatabaseBlock}>
  </${Page}>`;
}
