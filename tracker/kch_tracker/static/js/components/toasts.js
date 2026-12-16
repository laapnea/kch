/**
 * toasts.js — Notion bottom-center dark toasts (NOTION.md §6) for store.toasts.
 *
 *   import { Toasts } from '../components/toasts.js';
 *   Toasts()   App renders it once (in a Portal, above modals). Auto-dismiss happens in the store
 *              (pushToast timeouts); here: render, «Отменить»-style action button (runs action.onClick and
 *              dismisses), × close. aria-live polite (errors: role alert).
 *   Views create toasts with actions.toast(message, {kind:'info'|'success'|'error', action:{label, onClick}, timeout}).
 */
import { html } from '../lib/h.js';
import { useToasts } from '../core/store.js';
import * as actions from '../core/actions.js';
import { UiIcon } from './ui-icons.js';
import { Portal } from './menu.js';

function iconFor(t) {
  if (t.kind === 'success') return 'check';
  if (t.kind === 'error') return /связ|сервер|офлайн|сет/i.test(t.message) ? 'cloud-off' : 'warning';
  return null;
}

export function Toasts() {
  const toasts = useToasts();
  return html`<${Portal}><div class="toast-region" aria-live="polite" aria-relevant="additions">
    ${toasts.map((t) => {
      const icon = iconFor(t);
      return html`<div key=${t.id} class=${'toast' + (t.kind === 'error' ? ' toast--error' : t.kind === 'success' ? ' toast--success' : '')}
        role=${t.kind === 'error' ? 'alert' : 'status'} data-toast=${t.id}>
        ${icon ? html`<span class="toast-icon" aria-hidden="true"><${UiIcon} name=${icon} size=${16} /></span>` : null}
        <span class="toast-text">${t.message}</span>
        ${t.action ? html`<button type="button" class="toast-action" onClick=${() => {
          try { t.action.onClick && t.action.onClick(); } finally { actions.dismissToast(t.id); }
        }}>${t.action.label}</button>` : null}
        <button type="button" class="toast-close" title="Закрыть" aria-label="Закрыть уведомление" onClick=${() => actions.dismissToast(t.id)}>
          <${UiIcon} name="close" size=${14} /></button>
      </div>`;
    })}
  </div></${Portal}>`;
}
