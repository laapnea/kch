/**
 * conflict-dialog.js — Notion-style modal for field-level CAS conflicts (SPEC §11, NOTION.md §6).
 *
 *   import { ConflictDialog } from '../components/conflict-dialog.js';
 *   ConflictDialog()   App renders it once. Shows store.conflicts[0] (with «1 из N» when several):
 *     title «Задачу T-12 уже изменили», text «Пока вы редактировали, поле «Статус» изменил(а) Андрей, сегодня
 *     в 12:03.» (ui-helpers.conflictSummary: the server's per-field author field_by/field_at; without it «… уже
 *     изменили. Последним задачу менял(а) …»), a table Поле / Ваше значение / Сейчас (values as tags / avatars /
 *     dates; with several authors each «Сейчас» cell names its own; the «Порядок» row of a board drag is hidden
 *     when a real field conflicts too), buttons «Перезаписать моим» (re-sends yours with force) and
 *     the primary «Оставить их» (drops yours; also Esc and the default focus). Uses actions.resolveConflict.
 */
import { html } from '../lib/h.js';
import { useConflicts, useDicts } from '../core/store.js';
import * as actions from '../core/actions.js';
import { DICT_FIELD, DATE_FIELDS, formatDateLong } from '../core/model.js';
import { fieldLabel, valueText, truncate } from './format.js';
import { Modal } from './modal.js';
import { Tag } from './tag.js';
import { PersonChip } from './person-chip.js';
import { conflictSummary } from './ui-helpers.js';

function plainValue(field, v) {
  if (v == null || v === '') return 'пусто';
  if (DATE_FIELDS.includes(field)) return formatDateLong(v);
  if (field === 'archived') return v ? 'в архиве' : 'не в архиве';
  return truncate(String(v), 60);
}

function Value({ field, value }) {
  if (value == null || value === '') return html`<span class="muted">Пусто</span>`;
  if (field === 'owner') return html`<${PersonChip} name=${value} />`;
  if (DICT_FIELD[field]) return html`<${Tag} kind=${DICT_FIELD[field]} value=${value} />`;
  if (DATE_FIELDS.includes(field)) return html`<span class="date">${formatDateLong(value)}</span>`;
  return html`<span class="conflict-text" title=${String(value)}>${valueText(field, value, { maxLen: 120 })}</span>`;
}

export function ConflictDialog() {
  const conflicts = useConflicts();
  useDicts();
  const entry = conflicts[0];
  if (!entry) return null;
  const sum = conflictSummary(entry, fieldLabel, plainValue);
  const manyAuthors = new Set(sum.rows.map((r) => r.by)).size > 1;
  const keepTheirs = () => actions.resolveConflict(entry.id, 'theirs');
  const keepMine = () => actions.resolveConflict(entry.id, 'mine');
  // the recommended (safe) choice is the filled primary button AND the default focus / Esc
  return html`<${Modal} key=${entry.id} title=${sum.title} icon="⚠️" size="lg" onClose=${keepTheirs} closeOnBackdrop=${false} class="conflict-dialog"
    actions=${html`${conflicts.length > 1 ? html`<span class="muted conflict-count">1 из ${conflicts.length}</span>` : null}
      <button type="button" class="btn" onClick=${keepMine}>Перезаписать моим</button>
      <button type="button" class="btn btn--primary" data-autofocus onClick=${keepTheirs}>Оставить их</button>`}>
    <p>${sum.text}</p>
    <div class="conflict" role="table" aria-label="Конфликтующие поля">
      <div class="conflict-row conflict-row--head" role="row"><span role="columnheader">Поле</span><span role="columnheader">Ваше значение</span><span role="columnheader">Сейчас</span></div>
      ${sum.rows.map(({ c, by, at, exact }) => html`<div key=${c.field} class="conflict-row" role="row" data-field=${c.field}>
        <span class="conflict-field" role="cell">${fieldLabel(c.field)}</span>
        <span role="cell"><${Value} field=${c.field} value=${c.yours} /></span>
        <span role="cell"><${Value} field=${c.field} value=${c.theirs} />${exact && manyAuthors && by
          ? html`<span class="conflict-theirs-by">${by}${at ? ', ' + at : ''}</span>` : null}</span>
      </div>`)}
    </div>
  </${Modal}>`;
}
