/**
 * property-editors.js — Notion property values + popover editors (NOTION.md §3 «Inline editing», §6).
 *
 *   import { PropertyValue, PropertyEditor, EditableCell, PropRow, commitField, isEditable,
 *            SelectEditor, DateEditor, TextEditor, fieldWarning, displayId } from '../components/property-editors.js';
 *
 * PropertyValue({task, field, withWhen=false, emptyText=null, link=true, size})
 *     Read-only rendering of one field: dict values as Notion tags (status = pill with dot), owner as
 *     era-colored avatar + name, dates «22 сен 2026» (+ «Когда» for the deadline when withWhen), «Когда»
 *     colored (red overdue / orange ≤3 days / faint when done), Jira as a link (issue key), «Зависит от»
 *     with T-n task links (open the peek), archived as a checkbox, 'created' = «27 июл 2026, (А) Аида».
 *     Empty values render `emptyText` (nothing by default).
 * PropertyEditor({task, field, anchor, onClose, placement='over'})
 *     The popover editor for one field, opened OVER `anchor` (element/ref; Notion: the editor takes the
 *     cell's place, at least as wide as it; a bottom sheet on phones). The CAS base of the commit is the
 *     value shown when the editor OPENED (a concurrent change → conflict dialog, never a silent overwrite):
 *       dict   → select list with search, colored options, «— Пусто —» (owner: avatars + era emoji;
 *                admins can create a missing option with Enter / «Создать …»)
 *       date   → date input (29.09.2026, 29.09, «завтра"…) + month calendar + «Сегодня» / «Очистить»
 *       text / longtext / url → floating textarea (Enter saves, Shift+Enter new line, Esc cancels,
 *                click outside saves; url: «Открыть ссылку»)
 *     Commits with commitField(); closes itself (onClose(reason)).
 * EditableCell({task, field, as='td', class, readOnly=false, display, colSpan, style, openChip=true})
 *     A Notion table cell: renders PropertyValue (or `display`), click / Enter / F2 → PropertyEditor
 *     opened OVER the cell; archived toggles directly. Title cells render «T-12 Название» + the
 *     «⤢ ОТКРЫТЬ» chip on title hover (opens the side peek). Classes: nt-cell (+ nt-cell--title),
 *     is-focused while editing, is-saving while the field has an unconfirmed optimistic value
 *     (task._optimistic), is-warn + ⚠ mark + tooltip for «Конец раньше начала» / «Дедлайн раньше конца»
 *     (a soft warning in --warning, never the overdue red). data-field=<field>. MEMOIZED (memo.js):
 *     re-renders only when a prop changes — pass stable props (same task object, no fresh `style`).
 * PropRow({task, field, label?, readOnly=false})
 *     Side-peek property row (.prop-row: icon + label column 160 px, clickable value → editor).
 *     field may also be 'created' (read-only «Создана»).
 * commitField(taskId, field, value, {base}) → Promise<{result,…}>
 *     updateTask for one field (archived → setArchived with «Отменить» toast). With `base` (the value
 *     shown when editing started): if someone else changed the field meanwhile, nothing is sent and a
 *     conflict is recorded instead (ConflictDialog: «Оставить их» / «Перезаписать моим»).
 * isEditable(field) · fieldWarning(task, field, dicts, today) → RU text|null · displayId(task)
 */
import { html, h, useState, useRef, useEffect, useMemo, useId } from '../lib/h.js';
import { store, useDicts, useMe, useStore } from '../core/store.js';
import { useSharedToday as useToday } from './shared-hooks.js';
import { A, visibleTask, isTempId } from '../core/reducer.js';
import * as actions from '../core/actions.js';
import { openTask } from '../core/router.js';
import {
  FIELD_BY_KEY, DICT_FIELD, dictItems, normalizeField, formatDateLong, whenText, taskFlags, jiraHref,
  isoDateOfTimestamp, MONTHS_RU, WEEKDAYS_SHORT_RU,
} from '../core/model.js';
import { notionColorHex, NOTION_COLOR_NAMES, eraStyle } from '../core/notion.js';
import { eraFor } from '../core/eras.js';
import { fieldLabel } from './format.js';
import { UiIcon } from './ui-icons.js';
import { Popover, Menu } from './menu.js';
import { Tag } from './tag.js';
import { Avatar, PersonChip } from './person-chip.js';
import {
  whenClass, jiraLabel, splitDeps, fieldIcon, parseDateInput, monthGrid, dateInputText,
} from './ui-helpers.js';
import { MOBILE_QUERY } from './theme.js';
import { memo } from './memo.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

export function isEditable(field) {
  const f = FIELD_BY_KEY[field];
  return !!(f && f.editable);
}

export function displayId(task) {
  if (!task) return '';
  return isTempId(task.id) ? '…' : task.id;
}

/** Soft-warning text for a cell (sheet semantics), or null. */
export function fieldWarning(task, field, dicts, today) {
  if (!task) return null;
  if (field !== 'start_date' && field !== 'end_date' && field !== 'deadline') return null;
  const fl = taskFlags(task, dicts, today);
  if (field === 'end_date' && fl.endBeforeStart) return 'Конец раньше начала';
  if (field === 'start_date' && fl.endBeforeStart) return 'Начало позже конца';
  if (field === 'deadline' && fl.deadlineBeforeEnd) return 'Дедлайн раньше конца';
  return null;
}

export function commitField(taskId, field, value, { base } = {}) {
  const s = store.getState();
  const cur = visibleTask(s, taskId);
  if (!cur) return Promise.resolve({ result: 'error', conflicts: [], task: null });
  const curV = normalizeField(field, cur[field]);
  const to = normalizeField(field, value);
  if (curV === to) return Promise.resolve({ result: 'noop', conflicts: [], task: cur });
  if (base !== undefined && normalizeField(field, base) !== curV && !isTempId(cur.id)) {
    // someone else changed this field while we were editing it: never overwrite silently
    store.dispatch({
      type: A.CONFLICT_ADD,
      conflict: { taskId: cur.id, conflicts: [{ field, yours: to, theirs: curV, by: cur.updated_by, at: cur.updated_at }], at: new Date().toISOString() },
    });
    return Promise.resolve({ result: 'conflict', conflicts: [], task: cur });
  }
  if (field === 'archived') return actions.setArchived(cur.id, !!to);
  return actions.updateTask(cur.id, { [field]: to });
}

// ─── values ──────────────────────────────────────────────────────────────────

function Deps({ text }) {
  const parts = splitDeps(text);
  return html`<span class="deps">${parts.map((p, i) => (p.type === 'task'
    ? html`<button key=${i} type="button" class="link link-btn" title=${'Открыть ' + p.id}
        onClick=${(e) => { e.stopPropagation(); openTask(p.id); }}>${p.id}</button>`
    : html`<span key=${i}>${p.text}</span>`))}</span>`;
}

export function PropertyValue({ task, field, withWhen = false, emptyText = null, link = true, size = null }) {
  const dicts = useDicts();
  const today = useToday();
  if (!task) return null;
  const empty = emptyText != null ? html`<span class="prop-empty">${emptyText}</span>` : null;
  const v = task[field];
  switch (field) {
    case 'id':
      return html`<span class="muted">${displayId(task)}</span>`;
    case 'status':
      return html`<${Tag} kind="status" value=${v} size=${size} empty=${empty} />`;
    case 'stream': case 'type': case 'priority':
      return html`<${Tag} kind=${DICT_FIELD[field]} value=${v} size=${size} empty=${empty} />`;
    case 'owner':
      return v ? html`<${PersonChip} name=${v} link=${link} size=${size === 'sm' ? 'sm' : 'md'} />` : empty;
    case 'start_date': case 'end_date': case 'deadline': {
      if (!v) return empty;
      const date = html`<span class="date">${formatDateLong(v)}</span>`;
      if (field === 'deadline' && withWhen) {
        const w = whenText(v, today);
        return html`${date}${w ? html` <span class=${'when ' + whenClass(task, dicts, today)}>${w}</span>` : null}`;
      }
      return date;
    }
    case 'when': {
      const w = whenText(task.deadline, today);
      return w ? html`<span class=${'when ' + whenClass(task, dicts, today)}>${w}</span>` : empty;
    }
    case 'jira': {
      if (!v) return empty;
      const href = jiraHref(v);
      return href && link
        ? html`<a class="link" href=${href} target="_blank" rel="noopener noreferrer" title=${v} onClick=${(e) => e.stopPropagation()}>${jiraLabel(v)}</a>`
        : html`<span title=${v}>${jiraLabel(v)}</span>`;
    }
    case 'depends_on':
      return v ? (link ? html`<${Deps} text=${v} />` : html`<span>${v}</span>`) : empty;
    case 'archived':
      return html`<span class=${'checkbox' + (v ? ' is-checked' : '')} role="img" aria-label=${v ? 'В архиве' : 'Не в архиве'}></span>`;
    case 'created': {
      const d = isoDateOfTimestamp(task.created_at);
      return html`<span class="prop-created"><span class="date">${d ? formatDateLong(d) : ''}</span>${task.created_by
        ? html`, <${PersonChip} name=${task.created_by} size="sm" link=${link} />` : null}</span>`;
    }
    default:
      return v == null || v === '' ? empty : html`<span class="prop-text">${String(v)}</span>`;
  }
}

// ─── editors ─────────────────────────────────────────────────────────────────

function randomColorName(seed) {
  const names = NOTION_COLOR_NAMES.filter((n) => n !== 'default');
  let hsh = 0;
  for (const ch of String(seed)) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
  return names[hsh % names.length];
}

/** The value a field had when its editor opened — the CAS base of the commit (never the live value). */
function useBase(task, field) {
  const [base] = useState(() => (task ? task[field] ?? null : null));
  return base;
}

export function SelectEditor({ task, field, onClose }) {
  const dicts = useDicts();
  const me = useMe();
  const kind = DICT_FIELD[field];
  const cur = task[field] ?? null;
  const base = useBase(task, field);
  const [query, setQuery] = useState('');
  const opts = dictItems(dicts, kind, { activeOnly: true, include: cur });
  const person = kind === 'person';
  const commit = (value) => { commitField(task.id, field, value, { base }); };
  const q = query.trim();
  const exact = q && opts.some((o) => o.value.toLowerCase() === q.toLowerCase());
  const canCreate = !!(me && me.is_admin && !person && q && !exact);
  const create = async () => {
    if (!canCreate) return;
    const value = q;
    onClose('select');
    const r = await actions.dictUpsert(kind, value, { color: notionColorHex(randomColorName(value)) });
    if (r.ok) commitField(task.id, field, value);
  };
  const items = [
    { type: 'section', label: person ? 'Выберите ответственного' : 'Выберите вариант' },
    ...opts.map((o) => ({
      key: o.value,
      keywords: o.value,
      label: person ? o.value : html`<${Tag} kind=${kind} value=${o.value} />`,
      iconNode: person ? html`<${Avatar} name=${o.value} />` : null,
      hint: person ? html`<span class="emoji">${eraStyle(eraFor(o, dicts)).icon}</span>` : null,
      selected: o.value === cur,
      onSelect: () => commit(o.value),
    })),
    ...(canCreate ? [{ key: '__create', icon: 'plus', label: html`Создать <${Tag} kind=${kind} value=${q} />`, keywords: q, onSelect: create }] : []),
    { type: 'sep' },
    { key: '__none', icon: 'close', label: '— Пусто —', keywords: 'пусто нет', selected: cur == null, onSelect: () => commit(null) },
  ];
  const prefix = cur != null
    ? (person ? html`<${PersonChip} name=${cur} />` : html`<${Tag} kind=${kind} value=${cur} removable onRemove=${() => { commit(null); onClose('select'); }} />`)
    : null;
  return html`<${Menu} items=${items} search searchVariant="editor" searchPrefix=${prefix}
    searchPlaceholder=${person ? 'Найти человека' : (me && me.is_admin ? 'Найти или создать…' : 'Найти…')}
    label=${fieldLabel(field)} query=${query} onQueryChange=${setQuery} onEnterQuery=${create} onClose=${onClose}
    emptyText=${canCreate ? '' : 'Нет такого варианта'} />`;
}

function monthTitle(iso) {
  return MONTHS_RU[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4);
}

function shiftMonth(iso, n) {
  let y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)) - 1 + n;
  y += Math.floor(m / 12);
  m = ((m % 12) + 12) % 12;
  return `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}-01`;
}

function addDaysISO(iso, n) {
  const d = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n));
  return d.toISOString().slice(0, 10);
}

export function DateEditor({ task, field, onClose }) {
  const today = useToday();
  const cur = task[field] || null;
  const base = useBase(task, field);
  const [text, setText] = useState(dateInputText(cur));
  const [invalid, setInvalid] = useState(false);
  const [month, setMonth] = useState((cur || today).slice(0, 8) + '01');
  const [focusIso, setFocusIso] = useState(cur || today);
  const gridRef = useRef(null);
  const commit = (iso) => { commitField(task.id, field, iso, { base }); onClose('select'); };
  const days = useMemo(() => monthGrid(month), [month]);
  const onInputKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!text.trim()) { commit(null); return; }
      const iso = parseDateInput(text, today);
      if (iso) commit(iso); else setInvalid(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const b = gridRef.current && gridRef.current.querySelector('[tabindex="0"]');
      if (b) b.focus();
    }
  };
  const moveFocus = (iso) => {
    setFocusIso(iso);
    if (iso.slice(0, 7) !== month.slice(0, 7)) setMonth(iso.slice(0, 8) + '01');
    setTimeout(() => {
      const b = gridRef.current && gridRef.current.querySelector(`[data-iso="${iso}"]`);
      if (b) b.focus();
    }, 0);
  };
  const onGridKey = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) { e.preventDefault(); moveFocus(addDaysISO(focusIso, step)); }
  };
  const focusInMonth = days.some((d) => d.iso === focusIso) ? focusIso : days.find((d) => !d.other).iso;
  return html`<div class="date-editor">
    <div class="editor-input"><input type="text" value=${text} placeholder="ДД.ММ.ГГГГ" aria-label=${fieldLabel(field)}
      aria-invalid=${invalid ? 'true' : 'false'} data-autofocus
      onInput=${(e) => { setText(e.currentTarget.value); setInvalid(false); const iso = parseDateInput(e.currentTarget.value, today); if (iso) { setMonth(iso.slice(0, 8) + '01'); setFocusIso(iso); } }}
      onKeyDown=${onInputKey} /></div>
    ${invalid ? html`<div class="editor-hint is-error" role="alert">Не понял дату — например, 29.09.2026</div>` : null}
    <div class="cal">
      <div class="cal-head"><span class="cal-title" aria-live="polite">${monthTitle(month)}</span>
        <button type="button" class="icon-btn icon-btn--sm" title="Предыдущий месяц" aria-label="Предыдущий месяц" onClick=${() => setMonth(shiftMonth(month, -1))}><${UiIcon} name="chevron-left" /></button>
        <button type="button" class="btn btn--ghost btn--sm" onClick=${() => { setMonth(today.slice(0, 8) + '01'); setFocusIso(today); }}>Сегодня</button>
        <button type="button" class="icon-btn icon-btn--sm" title="Следующий месяц" aria-label="Следующий месяц" onClick=${() => setMonth(shiftMonth(month, 1))}><${UiIcon} name="chevron-right" /></button>
      </div>
      <div class="cal-grid" role="grid" aria-label=${monthTitle(month)} ref=${gridRef} onKeyDown=${onGridKey}>
        ${WEEKDAYS_SHORT_RU.map((w) => html`<span key=${w} class="cal-weekday" role="columnheader">${w}</span>`)}
        ${days.map((d) => html`<button key=${d.iso} type="button" role="gridcell" data-iso=${d.iso}
          class=${['cal-day', d.other && 'is-other', d.iso === today && 'is-today', d.iso === cur && 'is-selected'].filter(Boolean).join(' ')}
          tabindex=${d.iso === focusInMonth ? '0' : '-1'} aria-selected=${d.iso === cur ? 'true' : 'false'}
          aria-label=${formatDateLong(d.iso)} onClick=${() => commit(d.iso)}>${d.day}</button>`)}
      </div>
    </div>
    <div class="menu-sep"></div>
    <button type="button" class="menu-item" onClick=${() => commit(today)}><span class="menu-icon"><${UiIcon} name="calendar" size=${18} /></span><span class="menu-label">Сегодня</span></button>
    <button type="button" class="menu-item" onClick=${() => commit(null)}><span class="menu-icon"><${UiIcon} name="close" size=${18} /></span><span class="menu-label">Очистить</span></button>
  </div>`;
}

export function TextEditor({ task, field, onClose, commitRef, multiline }) {
  const [base] = useState(() => task[field] ?? '');
  const [val, setVal] = useState(base);
  const ref = useRef(null);
  const ml = multiline != null ? multiline : field === 'progress' || field === 'comment';
  const done = useRef(false);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    if (field === 'title' && !String(val).trim()) {
      actions.toast('Название задачи не может быть пустым', { kind: 'error' });
      return;
    }
    commitField(task.id, field, val, { base });
  };
  if (commitRef) commitRef.current = commit;
  useEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.focus();
    const n = t.value.length;
    try { t.setSelectionRange(n, n); } catch (e) { /* ignore */ }
    grow(t);
  }, []);
  const grow = (t) => { t.style.height = 'auto'; t.style.height = Math.min(360, Math.max(ml ? 120 : 40, t.scrollHeight + 2)) + 'px'; };
  const href = field === 'jira' ? jiraHref(val) : null;
  return html`<div class="text-editor">
    <textarea ref=${ref} class=${'editor-textarea' + (ml ? '' : ' editor-textarea--line')} value=${val} aria-label=${fieldLabel(field)}
      maxlength=${field === 'title' || field === 'jira' ? 500 : 5000}
      onInput=${(e) => { setVal(e.currentTarget.value); grow(e.currentTarget); }}
      onKeyDown=${(e) => {
        if (e.isComposing) return;
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); commit(); onClose('select'); }
      }}></textarea>
    ${href ? html`<a class="menu-item" href=${href} target="_blank" rel="noopener noreferrer"><span class="menu-icon"><${UiIcon} name="external" size=${18} /></span><span class="menu-label">Открыть ссылку</span></a>` : null}
    <div class="editor-hint">${ml ? 'Enter — сохранить · Shift+Enter — новая строка · Esc — отмена' : 'Enter — сохранить · Esc — отмена'}</div>
  </div>`;
}

export function PropertyEditor({ task, field, anchor, onClose, placement = 'over' }) {
  const commitRef = useRef(null);
  const f = FIELD_BY_KEY[field];
  if (!task || !f) return null;
  const close = (reason) => {
    // text editors save on click-outside (Notion), cancel on Esc
    if ((reason === 'outside' || reason === 'anchor') && commitRef.current) commitRef.current();
    onClose(reason);
  };
  let body, cls = 'popover editor';
  let minWidth = 300;
  if (f.type === 'dict') { body = html`<${SelectEditor} task=${task} field=${field} onClose=${close} />`; cls += ' editor--list'; } else if (f.type === 'date') body = html`<${DateEditor} task=${task} field=${field} onClose=${close} />`;
  else {
    body = html`<${TextEditor} task=${task} field=${field} onClose=${close} commitRef=${commitRef} />`;
    minWidth = 320;
  }
  const text = f.type !== 'dict' && f.type !== 'date';
  // Notion: every property editor opens OVER the cell (top-left = the cell's), at least as wide as it
  return html`<${Popover} anchor=${anchor} onClose=${close} placement=${text ? 'over' : placement} className=${cls} minWidth=${minWidth}
    matchWidth label=${fieldLabel(field)} sheet=${text ? false : undefined}>
    ${body}
  </${Popover}>`;
}

// ─── table cell ──────────────────────────────────────────────────────────────

/** Soft data-quality warning mark (⚠ in --warning; the text itself stays readable). */
function WarnMark() {
  return html`<span class="warn-mark" aria-hidden="true"><${UiIcon} name="warning" size=${12} /></span>`;
}

function EditableCellImpl({
  task, field, as = 'td', class: cls, className, readOnly = false, display = null, colSpan, style, openChip = true, title,
}) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const dicts = useDicts();
  const today = useToday();
  if (!task) return h(as, { class: 'nt-cell' });
  const editable = !readOnly && isEditable(field);
  const pending = Array.isArray(task._optimistic) && task._optimistic.includes(field);
  const warn = fieldWarning(task, field, dicts, today);
  const isTitle = field === 'title';
  const activate = () => {
    // phones: tapping a title opens the task (Notion mobile), the page is where you edit
    if (isTitle && typeof window !== 'undefined' && window.matchMedia && window.matchMedia(MOBILE_QUERY).matches) { openTask(task.id); return; }
    if (!editable) return;
    if (field === 'archived') { commitField(task.id, 'archived', !task.archived); return; }
    setOpen(true);
  };
  const onKeyDown = (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      if (isTitle && (e.ctrlKey || e.metaKey)) openTask(task.id);
      else activate();
    } else if (e.key === ' ' && isTitle) {
      e.preventDefault();
      openTask(task.id);
    }
  };
  const classes = ['nt-cell', isTitle && 'nt-cell--title', pending && 'is-saving', warn && 'is-warn', open && 'is-focused', cls, className]
    .filter(Boolean).join(' ');
  const content = isTitle
    ? html`<div class="nt-title"><span class="nt-id">${displayId(task)}</span><span class="nt-title-text">${task.title || 'Без названия'}</span></div>
      ${openChip ? html`<button type="button" class="open-chip" title="Открыть в боковой панели" aria-label=${'Открыть ' + displayId(task)}
        onClick=${(e) => { e.stopPropagation(); openTask(task.id); }}><${UiIcon} name="expand" size=${14} />Открыть</button>` : null}`
    : html`${warn ? html`<${WarnMark} />` : null}${display != null ? display : html`<${PropertyValue} task=${task} field=${field} />`}`;
  return h(as, {
    ref, class: classes, colSpan, style, 'data-field': field, tabIndex: editable || isTitle ? 0 : undefined,
    title: warn || title || (pending ? 'Сохраняется…' : undefined),
    'aria-haspopup': editable && field !== 'archived' && !isTitle ? 'dialog' : undefined,
    'aria-expanded': editable && field !== 'archived' && !isTitle ? (open ? 'true' : 'false') : undefined,
    'aria-busy': pending ? 'true' : undefined,
    onClick: (e) => { if (e.defaultPrevented) return; activate(); },
    onKeyDown,
  }, content, open ? html`<${PropertyEditor} task=${task} field=${field} anchor=${ref} onClose=${() => setOpen(false)} />` : null);
}

/**
 * The table cell. Memoized: it re-renders only when its props change (pass the same task object — the
 * store keeps the identity of unchanged tasks), so one remote edit re-renders one row, not the table.
 */
export const EditableCell = memo(EditableCellImpl);

// ─── peek property row ───────────────────────────────────────────────────────

export function PropRow({ task, field, label = null, readOnly = false }) {
  const uid = useId();
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const dicts = useDicts();
  const today = useToday();
  if (!task) return null;
  const isCreated = field === 'created';
  const editable = !readOnly && !isCreated && isEditable(field);
  const lbl = label || (isCreated ? 'Создана' : fieldLabel(field));
  const icon = isCreated ? 'clock' : fieldIcon(field);
  const v = isCreated ? task.created_at : task[field];
  const empty = !isCreated && field !== 'archived' && (v == null || v === '');
  const warn = fieldWarning(task, field, dicts, today);
  const pending = Array.isArray(task._optimistic) && task._optimistic.includes(field);
  if (field === 'archived') {
    return html`<div class="prop-row" data-field=${field}>
      <div class="prop-label"><${UiIcon} name=${icon} /><span>${lbl}</span></div>
      <div class="prop-value">
        <input type="checkbox" class="checkbox" checked=${!!task.archived} disabled=${readOnly} aria-label=${lbl}
          onChange=${(e) => commitField(task.id, 'archived', e.currentTarget.checked)} />
        ${task.archived ? html`<span class="muted">В архиве</span>` : null}
      </div></div>`;
  }
  const valueCls = ['prop-value', empty && 'is-empty', !editable && 'is-readonly', open && 'is-focused', warn && 'is-warn', pending && 'is-saving']
    .filter(Boolean).join(' ');
  const onKey = (e) => {
    if (e.target !== e.currentTarget) return;
    if (editable && (e.key === 'Enter' || e.key === ' ' || e.key === 'F2')) { e.preventDefault(); setOpen(true); }
  };
  return html`<div class="prop-row" data-field=${field}>
    <div class="prop-label" title=${lbl}><${UiIcon} name=${icon} /><span id=${uid + '-l'}>${lbl}</span></div>
    <div ref=${ref} class=${valueCls} role=${editable ? 'button' : undefined} tabindex=${editable ? '0' : undefined}
      aria-labelledby=${editable ? `${uid}-l ${uid}-v` : undefined} aria-haspopup=${editable ? 'dialog' : undefined}
      aria-expanded=${editable ? (open ? 'true' : 'false') : undefined} title=${warn || undefined}
      onClick=${() => { if (editable) setOpen(true); }} onKeyDown=${onKey}>
      <span class="prop-value-inner" id=${uid + '-v'}>${warn ? html`<${WarnMark} />` : null}<${PropertyValue} task=${task} field=${field} withWhen emptyText="Пусто" /></span>
      ${warn ? html`<span class="prop-warn">${warn}</span>` : null}
    </div>
    ${open ? html`<${PropertyEditor} task=${task} field=${field} anchor=${ref} onClose=${() => setOpen(false)} />` : null}
  </div>`;
}

/** Live task for editors that must not close when the task object changes identity. */
export function useLiveTask(id) {
  return useStore((s) => visibleTask(s, id), Object.is);
}
