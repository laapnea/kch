/**
 * tag.js — Notion select-option tags for dictionary values (NOTION.md §3–§4).
 *
 *   import { Tag, StatusTag, tagClassFor } from '../components/tag.js';
 *
 *   Tag({kind, value, size?: 'sm', status?: boolean, removable?: boolean, onRemove?, class?, title?, empty?})
 *       <span class="tag tag--<color>"> with the dict item's color mapped to a Notion color name
 *       (notion.tagClass(hex) → light/dark aware). kind: 'status'|'stream'|'type'|'priority'|'person'.
 *       status defaults to kind === 'status' (pill + dot, Notion «Status» look).
 *       null/'' value → renders `empty` (default nothing). removable → a small × button calling onRemove.
 *   StatusTag({value, size})  = Tag kind status.
 *   tagClassFor(dicts, kind, value, {status, size}) → class string (pure; for custom markup).
 */
import { html } from '../lib/h.js';
import { useDicts } from '../core/store.js';
import { dictColor } from '../core/model.js';
import { tagClass } from '../core/notion.js';
import { UiIcon } from './ui-icons.js';

export function tagClassFor(dicts, kind, value, { status = kind === 'status', size = null } = {}) {
  let c = tagClass(dictColor(dicts, kind, value));
  if (status) c += ' tag--status';
  if (size === 'sm') c += ' tag--sm';
  return c;
}

export function Tag({ kind, value, size = null, status, removable = false, onRemove, class: cls, className, title, empty = null }) {
  const dicts = useDicts();
  if (value == null || value === '') return empty;
  const base = tagClassFor(dicts, kind, value, { status: status === undefined ? kind === 'status' : status, size });
  const full = [base, removable && 'tag--removable', cls, className].filter(Boolean).join(' ');
  if (removable) {
    return html`<span class=${full} title=${title || String(value)}><span class="tag-label">${value}</span><button type="button"
      class="tag-remove" aria-label=${'Убрать ' + value} onClick=${(e) => { e.stopPropagation(); if (onRemove) onRemove(value); }}>
      <${UiIcon} name="close" size=${12} /></button></span>`;
  }
  return html`<span class=${full} title=${title}>${value}</span>`;
}

export function StatusTag({ value, size = null, class: cls }) {
  return html`<${Tag} kind="status" value=${value} size=${size} class=${cls} />`;
}
