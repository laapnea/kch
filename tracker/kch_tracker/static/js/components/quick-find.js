/**
 * quick-find.js — Notion «Поиск» / Quick Find (⌘K / Ctrl+K; NOTION.md §6).
 *
 *   import { QuickFind, openQuickFind, closeQuickFind, useQuickFindOpen, recordRecent, getRecent } from '../components/quick-find.js';
 *
 *   QuickFind()                App renders it once; it shows itself while open.
 *   openQuickFind() / closeQuickFind() / toggleQuickFind()   — also bound to ⌘K / Ctrl+K by the App
 *   useQuickFindOpen() → boolean
 *   recordRecent({kind:'task'|'page', key})   MRU list in localStorage 'kch_recent' (App records visited pages and
 *                                             opened tasks automatically)
 * Searches tasks (id / title / comment / progress / Jira / «Зависит от», archived ones last), people pages and the
 * workspace pages; empty query → «Недавние» + «Страницы». Ranking: an exact id («T-5», «т-12», «12» — the
 * number counts, «T-5» finds an imported «T-05») > the person's page (query starts a name) > their tasks >
 * title word starts > substrings (ui-helpers searchTasks / idQueryNumber / personMatch). ↑↓ select, Enter opens (tasks in the side peek),
 * Ctrl+Enter / ⌘+Enter opens a task as a full page, Esc closes (phones: an «Отмена» text button instead of
 * the «Esc» hint). Matches are underlined (<mark>).
 */
import { html, useState, useEffect, useRef, useMemo, useId, useLayoutEffect } from '../lib/h.js';
import { useTasks, useDicts, useMe } from '../core/store.js';
import { openTask, navigate, personHref } from '../core/router.js';
import { dictItems } from '../core/model.js';
import { eraStyle } from '../core/notion.js';
import { eraFor } from '../core/eras.js';
import { UiIcon } from './ui-icons.js';
import { Portal, useLayer, useFocusTrap, useFocusReturn } from './menu.js';
import { searchTasks, highlightParts, pushRecent, taskIcon, personMatch, idQueryNumber, PAGES } from './ui-helpers.js';

// ─── open state ──────────────────────────────────────────────────────────────

let isOpen = false;
const subs = new Set();
function setOpen(v) {
  if (isOpen === v) return;
  isOpen = v;
  for (const fn of [...subs]) fn(v);
}
export function openQuickFind() { setOpen(true); }
export function closeQuickFind() { setOpen(false); }
export function toggleQuickFind() { setOpen(!isOpen); }

export function useQuickFindOpen() {
  const [v, setV] = useState(isOpen);
  useEffect(() => {
    subs.add(setV);
    setV(isOpen);
    return () => subs.delete(setV);
  }, []);
  return v;
}

// ─── recent ──────────────────────────────────────────────────────────────────

const RECENT_KEY = 'kch_recent';
export function getRecent() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && x.kind && x.key != null) : [];
  } catch (e) { return []; }
}
export function recordRecent(item) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(pushRecent(getRecent(), item, 8))); } catch (e) { /* ignore */ }
}

// ─── items ───────────────────────────────────────────────────────────────────

const PAGE_LIST = [
  { key: '/backlog', title: 'Таблица', path: 'Задачи', icon: 'table', words: 'задачи бэклог таблица backlog' },
  { key: '/kanban', title: 'Доска', path: 'Задачи', icon: 'board', words: 'канбан доска kanban board' },
  { key: '/gantt', title: 'Хронология', path: 'Задачи', icon: 'timeline', words: 'гант хронология timeline gantt' },
  { key: '/stats', title: 'Статистика', path: 'КЧ Трекер', emoji: '📊', words: 'статистика дашборд нагрузка' },
  { key: '/people', title: 'Люди', path: 'КЧ Трекер', emoji: '👥', words: 'люди команда' },
  { key: '/feed', title: 'Лента', path: 'КЧ Трекер', emoji: '🕘', words: 'лента обновления события' },
  { key: '/settings', title: 'Настройки', path: 'КЧ Трекер', emoji: '⚙️', words: 'настройки тема справочники импорт экспорт' },
];

function pageItem(p) {
  return { id: 'page:' + p.key, kind: 'page', title: p.title, path: p.path, icon: p.icon, emoji: p.emoji, href: '#' + p.key };
}

function fold(s) { return String(s || '').toLowerCase().replace(/ё/g, 'е'); }

function taskItem(t) {
  return {
    id: 'task:' + t.id, kind: 'task', taskId: t.id, prefix: t.id, title: t.title || 'Без названия', emoji: taskIcon(t),
    path: ['Задачи', t.status, t.owner, t.archived ? 'в архиве' : null].filter(Boolean).join(' · '),
  };
}

function personItem(name, dicts, me) {
  return {
    id: 'person:' + name, kind: 'page', title: name + (me && me.name === name ? ' (вы)' : ''), path: 'Люди',
    emoji: eraStyle(me && me.name === name ? me.era : eraFor(name, dicts)).icon, href: personHref(name),
  };
}

function Title({ text, q, prefix }) {
  return html`<span class="qf-item-title">${prefix ? html`<span class="muted">${prefix}</span> ` : null}${highlightParts(text, q).map((p, i) => (p.mark
    ? html`<mark key=${i}>${p.text}</mark>` : p.text))}</span>`;
}

// ─── the dialog ──────────────────────────────────────────────────────────────

export function QuickFind() {
  const open = useQuickFindOpen();
  if (!open) return null;
  return html`<${Portal}><${QuickFindDialog} /></${Portal}>`;
}

function QuickFindDialog() {
  const tasks = useTasks();
  const dicts = useDicts();
  const me = useMe();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const boxRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const listId = useId();
  useFocusReturn(true);
  useFocusTrap(boxRef, true);
  useLayer({ onEscape: closeQuickFind, modal: true, contains: (t) => !!(boxRef.current && boxRef.current.contains(t)) });
  useLayoutEffect(() => { if (inputRef.current) inputRef.current.focus(); }, []);

  const sections = useMemo(() => {
    const query = q.trim();
    const people = dictItems(dicts, 'person', { activeOnly: true }).map((p) => p.value);
    if (!query) {
      const byId = new Map(tasks.map((t) => [t.id, t]));
      const recent = [];
      for (const r of getRecent()) {
        if (r.kind === 'task' && byId.has(r.key)) recent.push(taskItem(byId.get(r.key)));
        else if (r.kind === 'page') {
          const pg = PAGE_LIST.find((p) => p.key === r.key);
          if (pg) recent.push(pageItem(pg));
          else if (r.key.startsWith('/people/')) {
            const name = decodeURIComponent(r.key.slice(8));
            if (people.includes(name)) recent.push(personItem(name, dicts, me));
          }
        }
      }
      const out = [];
      if (recent.length) out.push({ label: 'Недавние', items: recent.slice(0, 6) });
      const mine = me ? [personItem(me.name, dicts, me)] : [];
      out.push({ label: 'Страницы', items: [...PAGE_LIST.map(pageItem), ...mine].filter((it) => !recent.some((r) => r.id === it.id)) });
      return out;
    }
    const fq = fold(query);
    const out = [];
    const found = searchTasks(tasks, query, { limit: 12 }).map(taskItem);
    const taskSection = found.length ? { label: 'Задачи', items: found } : null;
    // people: whose name a word starts with first («иван» → Иван before «Никита Иванов»), then other matches
    const named = people.filter((n) => fold(n).includes(fq));
    named.sort((a, b) => Number(personMatch(b, query)) - Number(personMatch(a, query)));
    const ppl = named.map((n) => personItem(n, dicts, me));
    const pplSection = ppl.length ? { label: 'Люди', items: ppl } : null;
    // ranking (UX review): an exact id first; else a person's page first when the query starts their name
    const idFirst = idQueryNumber(query.split(/\s+/)[0]) != null && found.length;
    const peopleFirst = !idFirst && named.some((n) => personMatch(n, query));
    if (peopleFirst && pplSection) out.push(pplSection);
    if (taskSection) out.push(taskSection);
    if (!peopleFirst && pplSection) out.push(pplSection);
    const pages = PAGE_LIST.filter((p) => fold(p.title + ' ' + p.words).includes(fq)).map(pageItem);
    if (pages.length) out.push({ label: 'Страницы', items: pages });
    return out;
  }, [q, tasks, dicts, me]);

  const flat = sections.flatMap((s) => s.items);
  const act = Math.min(active, Math.max(0, flat.length - 1));
  useEffect(() => setActive(0), [q]);
  useLayoutEffect(() => {
    const el = listRef.current && listRef.current.querySelector('[data-qf-index="' + act + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }, [act, q]);

  const go = (it, full = false) => {
    if (!it) return;
    closeQuickFind();
    if (it.kind === 'task') openTask(it.taskId, { full });
    else navigate(it.href);
  };
  const onKeyDown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (flat.length) setActive((act + 1) % flat.length); } else if (e.key === 'ArrowUp') { e.preventDefault(); if (flat.length) setActive((act - 1 + flat.length) % flat.length); } else if (e.key === 'Enter') { e.preventDefault(); go(flat[act], e.ctrlKey || e.metaKey); }
  };

  let idx = -1;
  const activeId = flat.length ? `${listId}-${act}` : undefined;
  return html`<div class="qf-overlay" onPointerDown=${(e) => { if (e.target === e.currentTarget) closeQuickFind(); }}>
    <div class="qf" role="dialog" aria-modal="true" aria-label="Поиск" ref=${boxRef}>
      <div class="qf-input-row"><${UiIcon} name="search" size=${20} />
        <input ref=${inputRef} class="qf-input" type="text" value=${q} placeholder="Поиск задач, страниц и людей…" autocomplete="off"
          role="combobox" aria-expanded="true" aria-controls=${listId} aria-activedescendant=${activeId} aria-autocomplete="list"
          aria-label="Поиск задач, страниц и людей" onInput=${(e) => setQ(e.currentTarget.value)} onKeyDown=${onKeyDown} />
        <button type="button" class="kbd qf-esc" onClick=${closeQuickFind} aria-label="Закрыть поиск">Esc</button>
        <button type="button" class="qf-cancel" onClick=${closeQuickFind}>Отмена</button></div>
      <div class="qf-results" ref=${listRef} role="listbox" id=${listId} aria-label="Результаты">
        ${sections.map((s) => html`<div key=${s.label} role="group" aria-label=${s.label}>
          <div class="qf-section" role="presentation">${s.label}</div>
          ${s.items.map((it) => {
            idx += 1;
            const i = idx;
            return html`<a key=${it.id} id=${`${listId}-${i}`} role="option" aria-selected=${i === act ? 'true' : 'false'} data-qf-index=${i}
              class=${'qf-item' + (i === act ? ' is-active' : '')} href=${it.kind === 'task' ? `#/backlog?task=${encodeURIComponent(it.taskId)}` : it.href}
              onPointerMove=${() => { if (i !== act) setActive(i); }}
              onClick=${(e) => { e.preventDefault(); go(it, e.ctrlKey || e.metaKey); }}>
              <span class="qf-item-icon">${it.icon ? html`<${UiIcon} name=${it.icon} size=${18} />` : html`<span class="emoji">${it.emoji}</span>`}</span>
              <span class="qf-item-main"><${Title} text=${it.title} q=${q.trim()} prefix=${it.prefix} /><span class="qf-item-path">${it.path}</span></span>
              <span class="qf-item-hint kbd">↵ Открыть</span>
            </a>`;
          })}
        </div>`)}
        ${!flat.length ? html`<div class="menu-empty qf-empty">Ничего не найдено по запросу «${q.trim()}»</div>` : null}
      </div>
      <div class="qf-footer"><span>↑↓ выбрать</span><span>↵ открыть</span><span>Ctrl+↵ открыть как страницу</span><span class="spacer"></span><span>Esc закрыть</span></div>
    </div>
  </div>`;
}
