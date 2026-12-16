/**
 * demo-boot.js — what the static demo adds around the unchanged app (entry.js runs it after main.js):
 *
 *   • the demo pill, fixed bottom-left (right of the sidebar on desktop, above the bottom bar on phones):
 *     «Демо · данные только в этом браузере», «Открыть второе окно» (the same file in a new window, logged
 *     in as a teammate via ?demo-as= — edits show up live in both windows) and «Сбросить» (inline confirm →
 *     storage.resetDemo(): every demo key of this browser is forgotten and all open tabs reload with the
 *     seed). Styled with the app's theme tokens (light / dark), demo.css.
 *   • export links (api/export.xlsx, «Скачать Excel» / «Экспорт в Excel»): instead of navigating to a server
 *     that is not there, a CSV of the same «Бэклог» columns is downloaded, with a toast that the real
 *     server exports a formatted .xlsx.
 */
import { store, pushToast } from '../../kch_tracker/static/js/core/store.js';
import { apiPath, exportCsv, readSession } from './mock-api.js';
import { readDb, resetDemo } from './storage.js';

const PARTNERS = ['Андрей', 'Аида', 'Иван', 'Катя', 'Юля', 'Артем', 'Соня', 'Данила', 'Даня', 'Саша'];

function currentName() {
  const me = store.getState().me;
  if (me && me.name) return me.name;
  const s = readSession();
  return s ? s.name : null;
}

/** Whom the second window logs in as: a teammate other than me (Андрей ↔ Аида first: a dark and a light era). */
export function partnerFor(me) {
  let people = [];
  try { people = (readDb().dicts.person || []).filter((it) => it.active).map((it) => it.value); } catch (e) { people = []; }
  const pool = [...PARTNERS.filter((n) => people.includes(n)), ...people.filter((n) => !PARTNERS.includes(n))];
  return pool.find((n) => n !== me) || null;
}

function secondWindowUrl() {
  const url = new URL(window.location.href);
  url.searchParams.delete('demo-as');
  const me = currentName();
  const partner = me ? partnerFor(me) : null;
  if (partner) url.searchParams.set('demo-as', partner);
  return { href: url.href, partner };
}

function openSecondWindow() {
  const { href } = secondWindowUrl();
  const w = Math.min(1280, Math.max(900, (window.screen && window.screen.availWidth ? window.screen.availWidth / 2 : 1280)));
  // noopener: the new window gets its OWN sessionStorage (its own login) — not a copy of this tab's
  window.open(href, '_blank', `noopener,width=${Math.round(w)},height=860`);
}

// ─── export links → CSV ──────────────────────────────────────────────────────

function download(name, text) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function exportLink(target) {
  const a = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
  if (!a) return null;
  let url;
  try { url = new URL(a.getAttribute('href'), document.baseURI); } catch (e) { return null; }
  return apiPath(url) === 'export.xlsx' ? url : null;
}

function onExportClick(e) {
  const url = exportLink(e.target);
  if (!url) return;
  e.preventDefault(); // no navigation to a server that is not there (the link's own handlers still run)
  if (e.type !== 'click') return;
  const archived = !['0', 'false', 'no'].includes(String(url.searchParams.get('archived') ?? '1').toLowerCase());
  try {
    const { name, text } = exportCsv({ includeArchived: archived });
    download(name, text);
    pushToast(`Скачан ${name}. В демо выгрузка — CSV с теми же столбцами, что лист «Бэклог»; трекер на сервере выгружает оформленный Excel (.xlsx) с личными листами и статистикой.`, { kind: 'success', timeout: 7000 });
  } catch (err) {
    pushToast('Не удалось подготовить выгрузку: ' + ((err && err.message) || err), { kind: 'error' });
  }
}

// ─── the pill ────────────────────────────────────────────────────────────────

const CHEVRON = '<svg class="kch-demo-chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function el(tag, attrs = {}, html = '') {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (html) n.innerHTML = html;
  return n;
}

export function mountPill() {
  if (document.querySelector('.kch-demo')) return null;
  const root = el('div', { class: 'kch-demo', role: 'region', 'aria-label': 'Демо-версия трекера', 'data-state': 'idle' });
  root.innerHTML = `
    <button type="button" class="kch-demo-toggle" aria-expanded="false" aria-controls="kch-demo-panel"><span class="kch-demo-dot" aria-hidden="true"></span>Демо${CHEVRON}</button>
    <span class="kch-demo-label"><span class="kch-demo-dot" aria-hidden="true"></span>Демо</span>
    <div class="kch-demo-panel" id="kch-demo-panel">
      <span class="kch-demo-note">данные только в этом браузере</span>
      <span class="kch-demo-actions">
        <button type="button" class="kch-demo-btn kch-demo-btn--accent" data-demo="window">Открыть второе окно</button>
        <button type="button" class="kch-demo-btn" data-demo="reset">Сбросить</button>
      </span>
      <span class="kch-demo-confirm" role="group" aria-label="Сбросить демо">
        <span class="kch-demo-ask">Вернуть исходные демо-данные? Правки в этом браузере пропадут.</span>
        <button type="button" class="kch-demo-btn kch-demo-btn--danger" data-demo="reset-yes">Сбросить</button>
        <button type="button" class="kch-demo-btn" data-demo="reset-no">Отмена</button>
      </span>
    </div>`;
  const toggle = root.querySelector('.kch-demo-toggle');
  const winBtn = root.querySelector('[data-demo="window"]');
  const setOpen = (open) => {
    root.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  const setState = (state) => {
    root.dataset.state = state;
    const focus = root.querySelector(state === 'confirm' ? '[data-demo="reset-no"]' : '[data-demo="reset"]');
    if (focus) focus.focus({ preventScroll: true });
  };
  const refreshTitle = () => {
    const me = currentName();
    const partner = me ? partnerFor(me) : null;
    winBtn.title = partner
      ? `Откроет трекер в новом окне под именем ${partner}: правка в одном окне сразу видна в другом`
      : 'Откроет трекер в новом окне: войдите там под другим именем — правки видны в обоих окнах сразу';
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b === toggle) { setOpen(!root.classList.contains('is-open')); return; }
    switch (b.dataset.demo) {
      case 'window': openSecondWindow(); setOpen(false); break;
      case 'reset': setState('confirm'); break;
      case 'reset-no': setState('idle'); break;
      case 'reset-yes':
        b.disabled = true;
        b.textContent = 'Сбрасываем…';
        resetDemo();
        break;
      default:
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (root.dataset.state === 'confirm') { e.stopPropagation(); setState('idle'); } else if (root.classList.contains('is-open')) { e.stopPropagation(); setOpen(false); toggle.focus(); }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!root.contains(e.target)) {
      if (root.classList.contains('is-open')) setOpen(false);
      if (root.dataset.state === 'confirm') root.dataset.state = 'idle';
    }
  }, true);
  // over a dark-era person page inside a light app (and vice versa) the pill takes the page's theme
  const syncTheme = () => {
    const main = document.querySelector('.app .main');
    const theme = main ? main.getAttribute('data-theme') : null;
    if (theme !== root.getAttribute('data-theme')) {
      if (theme) root.setAttribute('data-theme', theme); else root.removeAttribute('data-theme');
    }
  };
  new MutationObserver(syncTheme).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-theme'] });
  refreshTitle();
  let lastMe = currentName();
  store.subscribe((s) => {
    const name = s.me ? s.me.name : null;
    if (name !== lastMe) { lastMe = name; refreshTitle(); }
  });
  document.body.append(root);
  return root;
}

export function bootDemoChrome() {
  document.addEventListener('click', onExportClick, true);
  document.addEventListener('auxclick', onExportClick, true);
  const mount = () => mountPill();
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, { once: true });
}
