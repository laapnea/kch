/**
 * main.js — app entry (loaded by index.html as <script type="module" src="js/main.js">).
 *
 * boot():
 *   1. global error overlay (uncaught errors / rejections → RU card with «Перезагрузить»),
 *   2. <html data-theme="light|dark"> from the persisted UI prefs (store.ui: 'system' follows
 *      prefers-color-scheme; no explicit choice + dark era → dark) and <html data-user-era> from me.era,
 *      kept in sync live; <meta name="theme-color"> follows the theme (components/theme.js
 *      installDocumentTheme). The era is NOT put on <html data-era>: that would restyle the whole app
 *      (page font, link accents) — only person pages carry data-era (NOTION.md §5),
 *   3. hash router, presence "viewing" ← ?task=,
 *   4. sync.startSession(): api/me → 401 → LoginView; else bootstrap → replay outbox → stream; no answer →
 *      the data this device saved last (core/snapshot.js; installSnapshotSaver keeps it fresh) with a banner,
 *   5. render <Root/> into #app: store.auth 'unauthenticated' → LoginView (views/login.js, default
 *      export; built-in fallback form if missing), data loaded → App (components/app.js, default or
 *      named `App`; built-in minimal fallback if missing), otherwise a splash («Загрузка…» / offline
 *      retry message),
 *   6. service worker 'sw.js' on https / localhost.
 * Nothing here is needed by views: they use store/actions/router directly.
 */
import { html, render, useState, useEffect, useErrorBoundary } from './lib/h.js';
import { store, useStore, useConn, useTasks, useMe } from './core/store.js';
import { startSession, setViewing, retryNow } from './core/sync.js';
import { startRouter, subscribeRoute, getRoute } from './core/router.js';
import { ApiError, OUTBOX_KEY } from './core/api.js';
import * as actions from './core/actions.js';
import { errorText, pendingText, pendingSavedText } from './components/format.js';
import { installSnapshotSaver } from './core/snapshot.js';
import { installDictRenameWatcher } from './core/dict-renames.js';
import { installDocumentTheme } from './components/theme.js';

// ─── fatal error overlay ─────────────────────────────────────────────────────

const BENIGN = [/ResizeObserver loop/i, /^Script error\.?$/];
let overlay = null;

function describe(err) {
  if (!err) return 'Неизвестная ошибка';
  if (typeof err === 'string') return err;
  return (err.stack || err.message || String(err)).split('\n').slice(0, 6).join('\n');
}

export function showFatal(err) {
  if (typeof document === 'undefined' || !document.body) return;
  const text = describe(err);
  if (overlay) {
    overlay.querySelector('pre').textContent = text;
    return;
  }
  overlay = document.createElement('div');
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-labelledby', 'kch-fatal-title');
  overlay.className = 'kch-fatal';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;'
    + 'background:rgba(15,15,15,.45);padding:16px;font-family:ui-sans-serif,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif';
  const card = document.createElement('div');
  card.style.cssText = 'max-width:520px;width:100%;background:#fff;color:#37352F;border-radius:8px;padding:24px;'
    + 'box-shadow:rgba(15,15,15,.05) 0 0 0 1px,rgba(15,15,15,.1) 0 3px 6px,rgba(15,15,15,.2) 0 9px 24px';
  const h = document.createElement('h2');
  h.id = 'kch-fatal-title';
  h.textContent = 'Что-то пошло не так';
  h.style.cssText = 'margin:0 0 8px;font-size:20px;font-weight:600';
  const p = document.createElement('p');
  p.textContent = 'Приложение столкнулось с ошибкой. Несохранённые изменения не потеряются — они ждут отправки. Перезагрузите страницу.';
  p.style.cssText = 'margin:0 0 12px;font-size:14px;line-height:1.5;color:rgba(55,53,47,.75)';
  const pre = document.createElement('pre');
  pre.textContent = text;
  pre.style.cssText = 'margin:0 0 16px;max-height:160px;overflow:auto;font-size:12px;background:#F7F7F5;padding:8px;border-radius:4px;white-space:pre-wrap';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Закрыть';
  close.style.cssText = 'height:32px;padding:0 12px;border-radius:6px;border:1px solid rgba(55,53,47,.16);background:#fff;color:#37352F;cursor:pointer;font-size:14px';
  close.addEventListener('click', () => { overlay.remove(); overlay = null; });
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Перезагрузить';
  reload.style.cssText = 'height:32px;padding:0 12px;border-radius:6px;border:0;background:#2383E2;color:#fff;cursor:pointer;font-size:14px;font-weight:500';
  reload.addEventListener('click', () => window.location.reload());
  row.append(close, reload);
  card.append(h, p, pre, row);
  overlay.append(card);
  document.body.append(overlay);
  reload.focus();
}

function installErrorHandlers() {
  window.addEventListener('error', (e) => {
    const msg = String((e && e.message) || '');
    if (BENIGN.some((re) => re.test(msg))) return;
    if (!e.error && !msg) return; // resource errors etc.
    showFatal(e.error || msg);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    if (r instanceof ApiError) {
      // an unhandled API failure in a view: not fatal — tell the user and move on
      e.preventDefault();
      if (r.code !== 'cancelled' && r.status !== 401) actions.toast(errorText(r), { kind: 'error' });
      return;
    }
    showFatal(r);
  });
}

// ─── service worker ──────────────────────────────────────────────────────────

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(window.location.hostname);
  if (window.location.protocol !== 'https:' && !local) return;
  const go = () => navigator.serviceWorker.register('sw.js').catch(() => { /* offline shell is optional */ });
  if (document.readyState === 'complete') go(); else window.addEventListener('load', go, { once: true });
}

// ─── lazy modules with built-in fallbacks ────────────────────────────────────

const lazyCache = new Map(); // key → {component} once settled

function useLazy(key, load, pick, fallback, enabled) {
  const [, setTick] = useState(0);
  const cached = lazyCache.get(key);
  useEffect(() => {
    if (!enabled || lazyCache.has(key)) return undefined;
    let alive = true;
    load().then(
      (mod) => { lazyCache.set(key, pick(mod) || fallback); },
      () => { lazyCache.set(key, fallback); },
    ).finally(() => { if (alive) setTick((n) => n + 1); });
    return () => { alive = false; };
  }, [key, enabled]);
  return cached || null;
}

const loadLogin = () => import('./views/login.js');
const loadApp = () => import('./components/app.js');

// ─── built-in fallbacks (plain, until the real UI modules exist) ─────────────

const box = 'max-width:420px;margin:12vh auto;padding:0 16px;font-family:ui-sans-serif,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:inherit';

function FallbackLogin() {
  const [opts, setOpts] = useState(null);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    actions.getLoginOptions().then((o) => {
      setOpts(o);
      let last = '';
      try { last = localStorage.getItem('kch_last_login') || ''; } catch (e) { last = ''; }
      const names = (o.people || []).map((p) => p.value);
      setName(names.includes(last) ? last : (names[0] || ''));
    }, (e) => setError(errorText(e)));
  }, []);
  const submit = async (e) => {
    e.preventDefault();
    if (!name || busy) return;
    setBusy(true);
    setError('');
    const r = await actions.login(name, password);
    setBusy(false);
    if (!r.ok) setError(r.message || 'Не удалось войти');
    else { try { localStorage.setItem('kch_last_login', name); } catch (err) { /* ignore */ } }
  };
  return html`<form class="kch-login-fallback" style=${box} onSubmit=${submit}>
    <h1 style="font-size:32px;margin:0 0 16px">КЧ Трекер</h1>
    <label style="display:block;margin:0 0 12px">Кто вы?
      <select name="name" style="display:block;width:100%;height:32px;margin-top:4px" value=${name}
        onChange=${(e) => setName(e.currentTarget.value)} disabled=${!opts}>
        ${(opts ? opts.people : []).map((p) => html`<option value=${p.value}>${p.value}</option>`)}
      </select>
    </label>
    ${opts && opts.password_required ? html`<label style="display:block;margin:0 0 12px">Пароль команды
      <input name="password" type="password" autocomplete="current-password" style="display:block;width:100%;height:32px;margin-top:4px"
        value=${password} onInput=${(e) => setPassword(e.currentTarget.value)} /></label>` : null}
    <button type="submit" disabled=${busy || !name} style="height:32px;padding:0 16px">${busy ? 'Входим…' : 'Войти'}</button>
    ${error ? html`<p role="alert" style="color:#E03E3E">${error}</p>` : null}
  </form>`;
}

function FallbackApp() {
  const me = useMe();
  const conn = useConn();
  const tasks = useTasks();
  const active = tasks.filter((t) => !t.archived);
  const status = conn.status === 'online' ? '● Синхронизировано' : conn.status === 'connecting' ? '◌ Переподключение…' : 'Офлайн';
  return html`<div class="kch-app-fallback" style="max-width:900px;margin:0 auto;padding:24px 16px;font-family:ui-sans-serif,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif">
    <header style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap">
      <h1 style="margin:0;font-size:32px">КЧ Трекер</h1>
      <span>${me ? me.name : ''}</span>
      <span data-conn=${conn.status}>${status}${conn.pending ? ' · ' + pendingText(conn.pending) : ''}</span>
      <button type="button" onClick=${() => actions.logout()}>Выйти</button>
    </header>
    <p>${active.length} активных задач</p>
    <ul>${active.slice(0, 100).map((t) => html`<li key=${t.id}><b>${t.id}</b> ${t.title} — ${t.status || '—'}</li>`)}</ul>
  </div>`;
}

/** Commands persisted by the outbox on this device (it is restored only after the bootstrap). */
function queuedOnDevice() {
  try {
    const v = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]');
    return Array.isArray(v) ? v.length : 0;
  } catch (e) { return 0; }
}

function Splash() {
  const boot = useStore((s) => s.boot, Object.is);
  const offline = boot.phase === 'offline';
  const queued = offline ? queuedOnDevice() : 0;
  return html`<div class="kch-splash" role="status" aria-live="polite" aria-busy=${offline ? 'false' : 'true'}>
    <div class="kch-splash-logo emoji" aria-hidden="true">📋</div>
    <p>${offline ? (boot.message || 'Нет связи с сервером. Повторяем…') : 'Загрузка…'}</p>
    ${queued ? html`<p class="kch-splash-queued">${pendingSavedText(queued)}</p>` : null}
    ${offline ? html`<button type="button" class="btn" onClick=${() => { retryNow(); startSession(); }}>Повторить</button>` : null}
  </div>`;
}

function Root() {
  const [error] = useErrorBoundary((e) => showFatal(e));
  const auth = useStore((s) => s.auth, Object.is);
  const loaded = useStore((s) => s.loaded, Object.is);
  const wantLogin = auth === 'unauthenticated';
  const wantApp = !wantLogin && auth === 'authenticated' && loaded;
  // the App module is fetched while the session boots; the login view only when needed
  const Login = useLazy('login', loadLogin, (m) => m.default || m.LoginView, FallbackLogin, wantLogin);
  const App = useLazy('app', loadApp, (m) => m.default || m.App, FallbackApp, !wantLogin);
  if (error) return html`<${Splash} />`;
  if (wantLogin) return Login ? html`<${Login} />` : html`<${Splash} />`;
  if (wantApp) return App ? html`<${App} />` : html`<${Splash} />`;
  return html`<${Splash} />`;
}

// ─── boot ────────────────────────────────────────────────────────────────────

export function boot() {
  installErrorHandlers();
  installDocumentTheme();
  startRouter();
  setViewing(getRoute().taskId);
  subscribeRoute((r) => setViewing(r.taskId));
  let root = document.getElementById('app');
  if (!root) {
    root = document.createElement('div');
    root.id = 'app';
    document.body.append(root);
  }
  render(html`<${Root} />`, root);
  installSnapshotSaver({ store }); // the device copy for an offline start (core/snapshot.js)
  installDictRenameWatcher();      // a renamed dictionary value keeps URL filters / person links working
  startSession();
  registerServiceWorker();
}

boot();
