/**
 * database.js — the Notion database block shared by Таблица / Доска / Хронология and by the linked views on
 * person pages (NOTION.md §3): view tabs, toolbar (Фильтр, Сортировка, поиск, «···», «Создать ▾»),
 * filter pills, Notion filter popover, sort menu.
 *
 *   import { DatabaseBlock, ViewTabs, FilterPills, FilterMenu, SortMenu, DbSearch, useSortParam,
 *            DB_VIEWS } from '../components/database.js';
 *
 * DatabaseBlock({
 *     views = DB_VIEWS,            [{id:'table'|'board'|'timeline', label, icon, path:'/backlog'…}]
 *     activeView = 'table',
 *     onViewChange = null,         null → tabs are LINKS to #/backlog | #/kanban | #/gantt that KEEP the current
 *                                  filter/sort query; a function → tabs are buttons calling onViewChange(id)
 *                                  (person pages switch an embedded view instead of navigating)
 *     title, titleNote, titleHref  linked-view heading «↗ Задачи · Ответственный: Аида» (omit on the main db page)
 *     filters, onFiltersChange     controlled filters (model.emptyFilters shape); default: the URL (router.useFilters)
 *     locked = []                  filter keys fixed by the page (e.g. ['owner'] on a person page): hidden from
 *                                  pills / menu, kept by «Сбросить»
 *     filterKeys = null            subset of FILTER_PROPS keys offered in the filter menu (null = all)
 *     showSort = false, sort, onSortChange, sortKeys   «Сортировка» button + SortMenu (sort = {key, dir} | null)
 *     search = true                inline search bound to filters.q
 *     newTask = true, newDefaults = {}, templates      «Создать ▾»: defaults = defaultsFromFilters(filters, newDefaults)
 *     viewMenu = null              items (Menu format) for the «···» view options button
 *     toolbarExtra = null          nodes placed before «Создать»
 *     fill = false                 .db--fill (table scrolls inside, sticky header) — use with Page fill
 *     class, children              the view body (table / board / timeline)
 * })
 * ViewTabs({views, activeView, onViewChange, query})    role=tablist; ←/→ move between tabs
 * FilterPills({filters, onChange, locked})              «Статус: In Progress, Review ▾» · «+ Фильтр» · «Сбросить»
 * FilterMenu({anchor, filters, onChange, onClose, initialKey?, keys?, locked?})
 *     step 1: property list (search «Фильтр по…»); step 2: options with colored tags + «Пусто» (multi-select),
 *     Архив «Скрыть / Показать / Только архив», «Только просроченные», «Качество данных»; «Удалить фильтр».
 * SortMenu({anchor, sort, onChange, onClose, keys?})     «Ручной порядок» + properties (click again = reverse)
 * DbSearch({value, onChange, placeholder})              expanding search input (debounced 200 ms; Esc clears)
 * useSortParam() → [sort|null, setSort(sort|null)]      sort kept in the URL query (?sort=-deadline)
 */
import { html, useState, useRef, useEffect, useMemo } from '../lib/h.js';
import { useDicts, useMe } from '../core/store.js';
import { useRoute, useFilters, setQuery } from '../core/router.js';
import {
  NONE, QUALITY_KEYS, QUALITY_LABELS, FIELDS, dictItems, noneLabel, activeFilterCount, normalizeFilters, emptyFilters,
} from '../core/model.js';
import { UiIcon } from './ui-icons.js';
import { Popover, Menu, MenuButton, usePopover } from './menu.js';
import { Tag } from './tag.js';
import { Avatar } from './person-chip.js';
import { NewTaskButton } from './new-task.js';
import {
  DB_VIEWS, FILTER_PROPS, ARCHIVED_LABELS, filterPills, viewHref, defaultsFromFilters, parseSort, formatSort, fieldIcon,
} from './ui-helpers.js';

export { DB_VIEWS };

// ─── sort in the URL ─────────────────────────────────────────────────────────

export function useSortParam() {
  const route = useRoute();
  const sort = useMemo(() => parseSort(route.query.get('sort')), [route.search]);
  const set = (s) => setQuery({ sort: formatSort(s) });
  return [sort, set];
}

// ─── tabs ────────────────────────────────────────────────────────────────────

export function ViewTabs({ views = DB_VIEWS, activeView, onViewChange = null, query = null }) {
  const onKeyDown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    next.focus();
  };
  return html`<div class="view-tabs" role="tablist" aria-label="Представления базы" onKeyDown=${onKeyDown}>
    ${views.map((v) => {
      const active = v.id === activeView;
      const cls = 'view-tab' + (active ? ' is-active' : '');
      const inner = html`<${UiIcon} name=${v.icon} />${v.label}`;
      if (onViewChange) {
        return html`<button key=${v.id} type="button" role="tab" class=${cls} aria-selected=${active ? 'true' : 'false'}
          tabindex=${active ? '0' : '-1'} data-view=${v.id} onClick=${() => onViewChange(v.id)}>${inner}</button>`;
      }
      return html`<a key=${v.id} role="tab" class=${cls} aria-selected=${active ? 'true' : 'false'} tabindex=${active ? '0' : '-1'}
        data-view=${v.id} href=${viewHref(v.path, query)} aria-current=${active ? 'page' : undefined}>${inner}</a>`;
    })}
  </div>`;
}

// ─── search ──────────────────────────────────────────────────────────────────

export function DbSearch({ value = '', onChange, placeholder = 'Поиск…' }) {
  const [text, setText] = useState(value);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef(null);
  const timer = useRef(0);
  useEffect(() => { if (!focused) setText(value || ''); }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const push = (v) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onChange && onChange(v), 200);
  };
  const open = focused || !!text;
  return html`<label class=${'db-search' + (open ? ' is-open' : '')}>
    <button type="button" class=${'icon-btn' + (text ? ' is-active' : '')} title="Поиск" aria-label="Поиск по задачам"
      onClick=${(e) => { e.preventDefault(); if (inputRef.current) inputRef.current.focus(); }}><${UiIcon} name="search" size=${18} /></button>
    <input ref=${inputRef} type="search" value=${text} placeholder=${placeholder} aria-label="Поиск по задачам" tabindex=${open ? '0' : '-1'}
      onFocus=${() => setFocused(true)} onBlur=${() => setFocused(false)}
      onInput=${(e) => { setText(e.currentTarget.value); push(e.currentTarget.value); }}
      onKeyDown=${(e) => {
        if (e.key === 'Escape' && text) { e.preventDefault(); setText(''); clearTimeout(timer.current); if (onChange) onChange(''); }
        if (e.key === 'Enter') { clearTimeout(timer.current); if (onChange) onChange(text); }
      }} />
  </label>`;
}

// ─── filter menu ─────────────────────────────────────────────────────────────

function propByKey(key) { return FILTER_PROPS.find((p) => p.key === key) || null; }

function propSummary(p, f) {
  if (p.type === 'list') return f[p.key].length ? String(f[p.key].length) : '';
  if (p.type === 'archived') return f.archived !== 'hide' ? ARCHIVED_LABELS[f.archived] : '';
  if (p.type === 'bool') return f[p.key] ? 'вкл' : '';
  if (p.type === 'quality') return f.quality ? QUALITY_LABELS[f.quality] : '';
  return '';
}

function clearKey(f, key) {
  const d = emptyFilters();
  return { ...f, [key]: d[key] };
}

export function FilterMenu({ anchor, filters, onChange, onClose, initialKey = null, keys = null, locked = [] }) {
  const dicts = useDicts();
  const me = useMe();
  const f = normalizeFilters(filters);
  const [key, setKey] = useState(initialKey);
  const props = FILTER_PROPS.filter((p) => !locked.includes(p.key) && (!keys || keys.includes(p.key)));
  const p = key ? propByKey(key) : null;
  let items, search = false, placeholder = 'Фильтр по…', header = null;
  if (!p) {
    items = [
      { type: 'section', label: 'Фильтр по свойству' },
      ...props.map((q) => ({
        key: q.key, label: q.label, icon: q.icon, hint: propSummary(q, f), keepOpen: true, onSelect: () => setKey(q.key),
      })),
    ];
    search = true;
  } else {
    if (!initialKey) {
      header = html`<button type="button" class="menu-item menu-back" onClick=${() => setKey(null)}>
        <span class="menu-icon"><${UiIcon} name="chevron-left" size=${18} /></span><span class="menu-label muted">Все свойства</span></button>`;
    }
    if (p.type === 'list') {
      search = true;
      placeholder = `Найти: ${p.label.toLowerCase()}`;
      const cur = f[p.key];
      const opts = dictItems(dicts, p.kind, { activeOnly: false }).filter((o) => o.active !== false || cur.includes(o.value));
      const toggle = (v) => {
        const next = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
        onChange({ ...f, [p.key]: next });
      };
      const person = p.kind === 'person';
      const ordered = person && me ? [...opts.filter((o) => o.value === me.name), ...opts.filter((o) => o.value !== me.name)] : opts;
      items = [
        { type: 'section', label: p.label },
        ...ordered.map((o) => ({
          key: o.value,
          keywords: o.value,
          checked: cur.includes(o.value),
          keepOpen: true,
          label: person ? html`<span class="person-chip"><${Avatar} name=${o.value} /><span class="person-chip-name">${o.value}${me && me.name === o.value ? html` <span class="faint">(вы)</span>` : null}</span></span>`
            : html`<${Tag} kind=${p.kind} value=${o.value} />`,
          onSelect: () => toggle(o.value),
        })),
        { key: NONE, keywords: 'пусто ' + noneLabel(p.key), checked: cur.includes(NONE), keepOpen: true, label: html`<span class="muted">${noneLabel(p.key)}</span>`, onSelect: () => toggle(NONE) },
        { type: 'sep' },
        { key: '__clear', icon: 'trash', label: 'Удалить фильтр', onSelect: () => onChange(clearKey(f, p.key)) },
      ];
    } else if (p.type === 'archived') {
      items = [{ type: 'section', label: 'Архив' },
        ...[['hide', 'Скрыть архивные'], ['show', 'Показать вместе с архивом'], ['only', 'Только архив']].map(([v, l]) => ({
          key: v, label: l, radio: true, checked: f.archived === v, selected: f.archived === v, onSelect: () => onChange({ ...f, archived: v }),
        }))];
    } else if (p.type === 'bool') {
      items = [{ type: 'section', label: p.label },
        { key: 'on', label: p.toggleLabel || p.label, toggle: true, checked: !!f[p.key], keepOpen: true, onSelect: () => onChange({ ...f, [p.key]: !f[p.key] }) }];
    } else if (p.type === 'quality') {
      items = [{ type: 'section', label: 'Качество данных' },
        { key: 'none', label: 'Не фильтровать', radio: true, checked: !f.quality, selected: !f.quality, onSelect: () => onChange({ ...f, quality: null }) },
        ...QUALITY_KEYS.map((q) => ({
          key: q, label: QUALITY_LABELS[q], radio: true, checked: f.quality === q, selected: f.quality === q, onSelect: () => onChange({ ...f, quality: q }),
        }))];
    }
  }
  return html`<${Popover} anchor=${anchor} onClose=${onClose} className="menu filter-menu" role="presentation">
    <${Menu} key=${key || 'root'} items=${items} search=${search} searchPlaceholder=${placeholder} header=${header}
      label=${p ? 'Фильтр: ' + p.label : 'Фильтр'} onClose=${onClose} />
  </${Popover}>`;
}

// ─── pills ───────────────────────────────────────────────────────────────────

export function FilterPills({ filters, onChange, locked = [], keys = null }) {
  const f = normalizeFilters(filters);
  const pills = filterPills(f, { locked });
  const [menu, setMenu] = useState(null); // {key|null, anchor}
  const addRef = useRef(null);
  if (!pills.length) return null;
  const reset = () => {
    const base = emptyFilters();
    for (const k of locked) base[k] = f[k];
    onChange(base);
  };
  return html`<div class="filter-pills" role="toolbar" aria-label="Активные фильтры">
    ${pills.map((p) => html`<button key=${p.key} type="button" class="pill pill--active" data-filter=${p.key}
      aria-haspopup="menu" onClick=${(e) => setMenu({ key: p.key, anchor: e.currentTarget })}>
      <span class="pill-key">${p.label}${p.value ? ':' : ''}</span>${p.value ? html`<span class="pill-val">${p.value}</span>` : null}
      <${UiIcon} name="chevron-down" size=${14} /></button>`)}
    <button type="button" class="pill pill--add" ref=${addRef} onClick=${() => setMenu({ key: null, anchor: addRef.current })}>
      <${UiIcon} name="plus" size=${14} />Фильтр</button>
    <button type="button" class="pill pill--reset" onClick=${reset}>Сбросить</button>
    ${menu ? html`<${FilterMenu} anchor=${menu.anchor} filters=${f} onChange=${onChange} onClose=${() => setMenu(null)}
      initialKey=${menu.key} locked=${locked} keys=${keys} />` : null}
  </div>`;
}

// ─── sort ────────────────────────────────────────────────────────────────────

const SORTABLE = FIELDS.filter((x) => x.key !== 'archived').map((x) => x.key);

export function SortMenu({ anchor, sort, onChange, onClose, keys = null }) {
  const list = (keys || SORTABLE).map((k) => FIELDS.find((x) => x.key === k)).filter(Boolean);
  const items = [
    { type: 'section', label: 'Сортировка' },
    { key: 'rank', label: 'Ручной порядок', icon: 'drag-handle', selected: !sort, onSelect: () => onChange(null) },
    { type: 'sep' },
    ...list.map((fd) => {
      const on = sort && sort.key === fd.key;
      return {
        key: fd.key,
        label: fd.label,
        icon: fieldIcon(fd.key),
        selected: !!on,
        hint: on ? (sort.dir === 'desc' ? '↓ по убыванию' : '↑ по возрастанию') : '',
        keepOpen: true,
        onSelect: () => onChange({ key: fd.key, dir: on && sort.dir === 'asc' ? 'desc' : 'asc' }),
      };
    }),
  ];
  return html`<${Popover} anchor=${anchor} onClose=${onClose} className="menu" role="presentation">
    <${Menu} items=${items} search searchPlaceholder="Сортировать по…" label="Сортировка" onClose=${onClose} />
  </${Popover}>`;
}

// ─── the block ───────────────────────────────────────────────────────────────

export function DatabaseBlock({
  views = DB_VIEWS, activeView = 'table', onViewChange = null,
  title = null, titleNote = null, titleHref = null,
  filters: filtersProp, onFiltersChange, locked = [], filterKeys = null,
  showSort = false, sort = null, onSortChange, sortKeys = null,
  search = true, newTask = true, newDefaults = {}, templates = null,
  viewMenu = null, toolbarExtra = null, fill = false, showFilters = true,
  class: cls, children,
}) {
  const route = useRoute();
  const [urlFilters, setUrlFilters] = useFilters();
  const controlled = filtersProp !== undefined;
  const filters = normalizeFilters(controlled ? filtersProp : urlFilters);
  const setFilters = (next) => { if (controlled) { if (onFiltersChange) onFiltersChange(next); } else setUrlFilters(next); };
  const filterPop = usePopover();
  const sortPop = usePopover();
  const active = activeFilterCount(Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, locked.includes(k) ? emptyFilters()[k] : v]))) > 0;
  const defaults = defaultsFromFilters(filters, newDefaults);
  return html`<div class=${['db', fill && 'db--fill', cls].filter(Boolean).join(' ')}>
    ${title ? html`<div class="db-title">
      ${titleHref ? html`<a href=${titleHref} class="db-title-link" title="Открыть базу целиком"><${UiIcon} name="arrow-up-right" size=${18} /></a>` : html`<${UiIcon} name="arrow-up-right" size=${18} />`}
      <span>${title}</span>${titleNote ? html`<span class="db-title-note">· ${titleNote}</span>` : null}</div>` : null}
    <div class="db-head">
      <${ViewTabs} views=${views} activeView=${activeView} onViewChange=${onViewChange} query=${route.query} />
      <div class="db-toolbar">
        ${showFilters ? html`<button type="button" ref=${filterPop.anchorRef} class=${'icon-btn' + (active ? ' is-active' : '')} title="Фильтр"
          aria-label="Фильтр" aria-haspopup="menu" aria-expanded=${filterPop.open ? 'true' : 'false'} onClick=${filterPop.toggle}>
          <${UiIcon} name="filter" size=${18} /></button>` : null}
        ${showSort ? html`<button type="button" ref=${sortPop.anchorRef} class=${'icon-btn' + (sort ? ' is-active' : '')} title="Сортировка"
          aria-label="Сортировка" aria-haspopup="menu" aria-expanded=${sortPop.open ? 'true' : 'false'} onClick=${sortPop.toggle}>
          <${UiIcon} name="sort" size=${18} /></button>` : null}
        ${search ? html`<${DbSearch} value=${filters.q} onChange=${(q) => setFilters({ ...filters, q })} />` : null}
        ${viewMenu ? html`<${MenuButton} items=${viewMenu} title="Настройки представления" label="Настройки представления" />` : null}
        ${toolbarExtra}
        ${newTask ? html`<${NewTaskButton} defaults=${defaults} templates=${templates} />` : null}
      </div>
    </div>
    ${showFilters ? html`<${FilterPills} filters=${filters} onChange=${setFilters} locked=${locked} keys=${filterKeys} />` : null}
    ${filterPop.open ? html`<${FilterMenu} anchor=${filterPop.anchorRef} filters=${filters} onChange=${setFilters}
      onClose=${filterPop.close} locked=${locked} keys=${filterKeys} />` : null}
    ${sortPop.open ? html`<${SortMenu} anchor=${sortPop.anchorRef} sort=${sort} onChange=${(s) => onSortChange && onSortChange(s)}
      onClose=${sortPop.close} keys=${sortKeys} />` : null}
    ${children}
  </div>`;
}
