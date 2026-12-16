/**
 * empty-state.js — Notion empty / error states.
 *
 *   import { EmptyState } from '../components/empty-state.js';
 *   EmptyState({icon='search' (ui-icon name) | emoji='🔍', title, text?, actionLabel?, onAction?, href?, children?, class?})
 *       <div class="empty"> centered muted block; the action is an underlined link-button
 *       («Сбросить фильтры»). role="status" so screen readers announce it.
 */
import { html } from '../lib/h.js';
import { UiIcon } from './ui-icons.js';

export function EmptyState({ icon = 'search', emoji = null, title, text = null, actionLabel = null, onAction, href = null, children = null, class: cls }) {
  return html`<div class=${['empty', cls].filter(Boolean).join(' ')} role="status">
    <div class="empty-icon">${emoji ? html`<span class="emoji">${emoji}</span>` : html`<${UiIcon} name=${icon} size=${32} />`}</div>
    ${title ? html`<div class="empty-title">${title}</div>` : null}
    ${text ? html`<div class="empty-text">${text}</div>` : null}
    ${actionLabel ? (href
      ? html`<a class="empty-action" href=${href}>${actionLabel}</a>`
      : html`<button type="button" class="empty-action" onClick=${onAction}>${actionLabel}</button>`) : null}
    ${children}
  </div>`;
}
