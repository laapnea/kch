/**
 * new-task.js — creating tasks the Notion way (NOTION.md §3 «Создать ▾», «+ Новая»).
 *
 *   import { createTaskWith, NewTaskButton, NewTaskRow, useTemplates, requestTitleFocus,
 *            consumeTitleFocus } from '../components/new-task.js';
 *
 *   createTaskWith(defaults = {}, {open=true, full=false, title='Новая задача'}) → Promise<task|null>
 *       actions.createTask({title, ...defaults}); the temp task is visible at once, the side peek opens on
 *       it (open) with the title selected for typing (router follows the temp id to the real id).
 *       With the peek (open) it is a DRAFT (actions.createTask {draft}): saved for everybody on the first real
 *       input (a typed title, any property); closing the peek before that leaves nothing behind (Esc, ×, Back,
 *       another task) — no more «Новая задача» junk in everybody's table.
 *   NewTaskButton({defaults={}, label='Создать', templates?, onCreated?})
 *       Notion-blue split button «Создать ▾»: main part = createTaskWith(defaults); the caret opens
 *       «Шаблоны» (useTemplates(defaults)): «Пустая задача», «Задача в моём стриме» (owner = me,
 *       stream = my most used stream) — or pass your own [{key, label, desc, icon|emoji, data}].
 *   NewTaskRow({defaults={}, colSpan=99, label='Новая', openAfter=false, onCreated?})
 *       <tr class="nt-add-row"> «+ Новая»: click → inline title input; Enter creates (and stays for the
 *       next one), Esc / empty blur cancels; openAfter → opens the peek on the new task.
 *   useTemplates(defaults) → template list;  requestTitleFocus(id) / consumeTitleFocus(id) — peek title focus handoff.
 */
import { html, useState, useRef, useEffect } from '../lib/h.js';
import { useMe, useTasks } from '../core/store.js';
import * as actions from '../core/actions.js';
import { openTask, getRoute, subscribeRoute } from '../core/router.js';
import { eraStyle } from '../core/notion.js';
import { UiIcon } from './ui-icons.js';
import { Popover, Menu, usePopover } from './menu.js';
import { mostUsedValue } from './ui-helpers.js';

export const DEFAULT_TITLE = 'Новая задача';

let titleFocusId = null;
export function requestTitleFocus(id) { titleFocusId = id; }
export function consumeTitleFocus(id) {
  if (id && titleFocusId === id) { titleFocusId = null; return true; }
  return false;
}

export function createTaskWith(defaults = {}, { open = true, full = false, title = DEFAULT_TITLE } = {}) {
  const data = { ...defaults, title: defaults.title || title };
  const p = actions.createTask(data, { draft: open });
  if (open && p.tempId) {
    requestTitleFocus(p.tempId);
    openTask(p.tempId, { full });
    discardWhenLeft(p.tempId);
  }
  return p;
}

/** The peek left the draft (closed, Back, another task) while it is still untouched → drop it. */
function discardWhenLeft(tempId) {
  let seen = getRoute().taskId === tempId;
  const off = subscribeRoute((r) => {
    if (r.taskId === tempId) { seen = true; return; }
    if (!seen) return;
    off();
    if (actions.isDraft(tempId)) actions.discardDraft(tempId);
  });
}

export function useTemplates(defaults = {}) {
  const me = useMe();
  const tasks = useTasks();
  const myStream = me ? mostUsedValue(tasks, 'stream', (t) => t.owner === me.name && !t.archived) : null;
  const list = [
    { key: 'blank', label: 'Пустая задача', desc: 'Только название, остальное заполните позже', icon: 'page', data: { ...defaults } },
  ];
  if (me) {
    list.push({
      key: 'mine',
      label: 'Задача в моём стриме',
      desc: `Ответственный — вы${myStream ? `, стрим — ${myStream}` : ''}`,
      emoji: eraStyle(me.era).icon,
      data: { ...defaults, owner: me.name, ...(myStream ? { stream: myStream } : {}) },
    });
  }
  return list;
}

export function NewTaskButton({ defaults = {}, label = 'Создать', templates = null, onCreated }) {
  const pop = usePopover();
  const tpl = useTemplates(defaults);
  const list = templates || tpl;
  const run = (data) => {
    const p = createTaskWith(data);
    if (onCreated) p.then((t) => t && onCreated(t));
  };
  return html`<div class="btn-new">
    <button type="button" class="btn-new-main" onClick=${() => run(defaults)} title="Новая задача">${label}</button>
    <button type="button" class="btn-new-caret" ref=${pop.anchorRef} title="Шаблоны" aria-label="Шаблоны новой задачи"
      aria-haspopup="menu" aria-expanded=${pop.open ? 'true' : 'false'} onClick=${pop.toggle}><${UiIcon} name="chevron-down" size=${14} /></button>
    ${pop.open ? html`<${Popover} anchor=${pop.anchorRef} placement="bottom-end" className="menu menu--wide" role="presentation" onClose=${pop.close}>
      <${Menu} label="Шаблоны" onClose=${pop.close} items=${[
        { type: 'section', label: 'Шаблоны' },
        ...list.map((t) => ({ key: t.key, label: t.label, desc: t.desc, icon: t.icon, emoji: t.emoji, onSelect: () => run(t.data) })),
      ]} />
    </${Popover}>` : null}
  </div>`;
}

export function NewTaskRow({ defaults = {}, colSpan = 99, label = 'Новая', openAfter = false, onCreated }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const inputRef = useRef(null);
  useEffect(() => { if (editing && inputRef.current) inputRef.current.focus(); }, [editing]);
  const create = () => {
    const t = title.trim();
    if (!t) return;
    const p = actions.createTask({ ...defaults, title: t });
    setTitle('');
    if (openAfter && p.tempId) openTask(p.tempId);
    if (onCreated) p.then((task) => task && onCreated(task));
  };
  if (!editing) {
    return html`<tr class="nt-add-row" onClick=${() => setEditing(true)}>
      <td colSpan=${colSpan}><button type="button" class="nt-add-label" onClick=${(e) => { e.stopPropagation(); setEditing(true); }}>
        <${UiIcon} name="plus" size=${16} />${label}</button></td></tr>`;
  }
  return html`<tr class="nt-add-row is-editing">
    <td colSpan=${colSpan}><div class="nt-add-input">
      <${UiIcon} name="plus" size=${16} />
      <input ref=${inputRef} type="text" value=${title} placeholder="Название задачи — Enter, чтобы создать" aria-label="Название новой задачи"
        maxlength="500" onInput=${(e) => setTitle(e.currentTarget.value)}
        onKeyDown=${(e) => {
          if (e.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); create(); } else if (e.key === 'Escape') { e.preventDefault(); setTitle(''); setEditing(false); }
        }}
        onBlur=${() => { if (!title.trim()) setEditing(false); }} />
    </div></td></tr>`;
}
