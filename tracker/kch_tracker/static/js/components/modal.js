/**
 * modal.js — Notion-style modal dialog + confirmation (focus trap, focus return, Esc, backdrop click).
 *
 *   import { Modal, ConfirmDialog, confirmAction } from '../components/modal.js';
 *
 *   Modal({onClose, title, icon?, size?: 'sm'|'lg', actions?, role='dialog', closeOnBackdrop=true, class, children, describedBy})
 *       Rendered in a Portal: .modal-overlay > .modal[role=dialog][aria-modal=true] with .modal-title, .modal-body,
 *       .modal-actions. Esc / backdrop → onClose(). Focus moves into the dialog ([data-autofocus] or the last
 *       action button) and returns to the opener afterwards; Tab is trapped inside.
 *   ConfirmDialog({title, text, confirmLabel='Удалить', cancelLabel='Отмена', danger=true, icon='⚠️', onConfirm, onCancel})
 *   confirmAction({title, text, confirmLabel, danger, icon}) → Promise<boolean>   imperative (mounts its own dialog)
 */
import { html, h, render, useRef, useId, useLayoutEffect } from '../lib/h.js';
import { Portal, useLayer, useFocusTrap, useFocusReturn } from './menu.js';

export function Modal({ onClose, title, icon = null, size = null, actions = null, role = 'dialog', closeOnBackdrop = true, class: cls, children, describedBy }) {
  return html`<${Portal}><${ModalBox} onClose=${onClose} title=${title} icon=${icon} size=${size} actions=${actions} role=${role}
    closeOnBackdrop=${closeOnBackdrop} cls=${cls} describedBy=${describedBy}>${children}</${ModalBox}></${Portal}>`;
}

function ModalBox({ onClose, title, icon, size, actions, role, closeOnBackdrop, cls, children, describedBy }) {
  const ref = useRef(null);
  const titleId = useId();
  useFocusReturn(true);
  useFocusTrap(ref, true);
  useLayer({ onEscape: () => onClose && onClose('escape'), modal: true, contains: (t) => !!(ref.current && ref.current.contains(t)) });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const target = box.querySelector('[data-autofocus]') || [...box.querySelectorAll('.modal-actions button')].pop() || box;
    try { target.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }, []);
  const c = ['modal', size && 'modal--' + size, cls].filter(Boolean).join(' ');
  return html`<div class="modal-overlay" onPointerDown=${(e) => { if (closeOnBackdrop && e.target === e.currentTarget && onClose) onClose('backdrop'); }}>
    <div ref=${ref} class=${c} role=${role} aria-modal="true" aria-labelledby=${title ? titleId : undefined} aria-describedby=${describedBy} tabindex="-1">
      ${icon ? html`<div class="modal-icon emoji" aria-hidden="true">${icon}</div>` : null}
      ${title ? html`<h2 class="modal-title" id=${titleId}>${title}</h2>` : null}
      <div class="modal-body">${children}</div>
      ${actions ? html`<div class="modal-actions">${actions}</div>` : null}
    </div>
  </div>`;
}

export function ConfirmDialog({ title, text, confirmLabel = 'Удалить', cancelLabel = 'Отмена', danger = true, icon = '⚠️', onConfirm, onCancel }) {
  const descId = useId();
  return html`<${Modal} onClose=${() => onCancel && onCancel()} title=${title} icon=${icon} size=${null} role="alertdialog" describedBy=${descId}
    actions=${html`<button type="button" class="btn" onClick=${() => onCancel && onCancel()}>${cancelLabel}</button>
      <button type="button" class=${'btn ' + (danger ? 'btn--danger' : 'btn--primary')} onClick=${() => onConfirm && onConfirm()}>${confirmLabel}</button>`}>
    <p id=${descId}>${text}</p>
  </${Modal}>`;
}

/** Imperative confirmation → Promise<boolean>. */
export function confirmAction(opts = {}) {
  if (typeof document === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const done = (v) => {
      render(null, host);
      host.remove();
      resolve(v);
    };
    render(h(ConfirmDialog, { ...opts, onConfirm: () => done(true), onCancel: () => done(false) }), host);
  });
}
