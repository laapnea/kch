/**
 * connection-status.js — the sidebar sync line (NOTION.md §2.5):
 *   «● Синхронизировано» / «◌ Переподключение…» / «Офлайн · 3 изменения ждут отправки».
 *
 *   import { ConnectionStatus, connectionText } from '../components/connection-status.js';
 *   ConnectionStatus({class?, compact=false})   reads useConn(); a role=status live region; when not synced it
 *       contains a button «Повторить» (sync.retryNow()). compact: renders nothing while synced (the topbar
 *       uses it on phones, where the sidebar line is off-canvas).
 *   connectionText(conn) → {text, tone:'online'|'connecting'|'offline', title}   (pure)
 */
import { html } from '../lib/h.js';
import { useStore, shallowEqual } from '../core/store.js';
import { retryNow } from '../core/sync.js';
import { pendingText } from './format.js';

export function connectionText(conn) {
  const c = conn || { status: 'connecting', pending: 0 };
  const pend = pendingText(c.pending);
  const polling = c.mode === 'polling';
  if (c.status === 'offline') {
    return { tone: 'offline', text: pend ? `Офлайн · ${pend}` : 'Офлайн', title: 'Нет связи с сервером. Изменения сохранятся и отправятся, когда связь вернётся. Нажмите, чтобы повторить.' };
  }
  if (c.status === 'connecting') {
    return { tone: 'connecting', text: pend ? `Переподключение… · ${pend}` : 'Переподключение…', title: 'Соединение с сервером восстанавливается. Нажмите, чтобы повторить сейчас.' };
  }
  if (c.pending > 0) {
    return { tone: 'connecting', text: `Сохранение… · ${pend}`, title: 'Изменения отправляются на сервер' };
  }
  return {
    tone: 'online',
    text: 'Синхронизировано',
    title: polling ? 'Синхронизировано (режим опроса: потоковое соединение недоступно, обновления каждые 3 секунды)' : 'Все изменения сохранены, обновления приходят в реальном времени',
  };
}

// status / mode / pending only — not lastSeq (useConn), which changes with every event
const selLine = (s) => ({ status: s.conn.status, mode: s.conn.mode, pending: s.pending.length });

export function ConnectionStatus({ class: cls, compact = false }) {
  const conn = useStore(selLine, shallowEqual);
  const { tone, text, title } = connectionText(conn);
  if (compact && tone === 'online') return null; // the compact (topbar, phones) line shows only problems
  const c = ['conn-status', 'conn-status--' + tone, compact && 'conn-status--compact', cls].filter(Boolean).join(' ');
  const inner = html`<span class="conn-dot" aria-hidden="true"></span><span class="conn-text">${text}</span>`;
  if (tone === 'online') {
    return html`<div class=${c} title=${title} role="status" aria-live="polite" data-conn=${conn.status} data-mode=${conn.mode}>${inner}</div>`;
  }
  // a live region that CONTAINS the button (a role on the button itself would hide that it is a button)
  return html`<div class=${c} role="status" aria-live="polite" data-conn=${conn.status} data-mode=${conn.mode}>
    <button type="button" class="conn-status-btn" title=${title} onClick=${() => retryNow()}>${inner}<span class="sr-only"> — повторить сейчас</span></button></div>`;
}
