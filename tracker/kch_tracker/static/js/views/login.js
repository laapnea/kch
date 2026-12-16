/**
 * views/login.js — Notion-like login page (main.js renders the default export while store.auth is
 * 'unauthenticated').
 *
 *   centered 360 px column: 📋, «Вход в КЧ Трекер», «Кто вы? Выберите себя из команды.», the team as a
 *   2-column radio grid (era-accent avatar + name + era emoji), «Пароль команды» when the server requires it,
 *   RU errors (wrong password, unknown person, offline, too many attempts — 429: the server's message and
 *   «Подождите N с» on the disabled button until details.retry_after passes), «Войти». The last chosen name is remembered
 *   (localStorage 'kch_last_login'). SSO mode (auth header, no cookie login) shows an explanation instead.
 *   On success actions.login() starts the session and the root switches to the App by itself.
 */
import { html, useState, useEffect, useRef } from '../lib/h.js';
import * as actions from '../core/actions.js';
import { avatarClass, eraStyle, initials } from '../core/notion.js';
import { errorText } from '../components/format.js';
import { ensureCss } from '../lib/css.js';

ensureCss('css/shell.css');

const LAST_KEY = 'kch_last_login';

function readLast() {
  try { return localStorage.getItem(LAST_KEY) || ''; } catch (e) { return ''; }
}

/** Seconds to wait after a 429 (server: details.retry_after / nginx: the same JSON), 1…3600, default 60. */
export function retryAfterSeconds(err) {
  const n = Number(err && err.details && err.details.retry_after);
  return Number.isFinite(n) && n > 0 ? Math.min(3600, Math.ceil(n)) : 60;
}

export function LoginView() {
  const [opts, setOpts] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waitUntil, setWaitUntil] = useState(0); // too many attempts (429): no new attempt before this
  const [nowMs, setNowMs] = useState(0);
  const gridRef = useRef(null);
  const pwRef = useRef(null);

  useEffect(() => {
    if (!waitUntil) return undefined;
    const t = setInterval(() => {
      const n = Date.now();
      setNowMs(n);
      if (n >= waitUntil) { setWaitUntil(0); setError(''); }
    }, 1000);
    return () => clearInterval(t);
  }, [waitUntil]);
  const waitLeft = waitUntil ? Math.max(0, Math.ceil((waitUntil - nowMs) / 1000)) : 0;

  const load = () => {
    setLoadError('');
    actions.getLoginOptions().then((o) => {
      setOpts(o);
      const names = (o.people || []).map((p) => p.value);
      const last = readLast();
      setName(names.includes(last) ? last : '');
    }, (e) => setLoadError(errorText(e)));
  };
  useEffect(load, []);
  useEffect(() => { document.title = 'Вход · КЧ Трекер'; }, []);

  const people = (opts && opts.people) || [];
  const needPassword = !!(opts && opts.password_required);
  const sso = !!(opts && opts.auth_header && opts.cookie_login === false);

  const submit = async (e) => {
    if (e) e.preventDefault();
    if (busy || waitLeft > 0) return;
    if (!name) { setError('Выберите себя в списке'); return; }
    if (needPassword && !password) { setError('Введите пароль команды'); if (pwRef.current) pwRef.current.focus(); return; }
    setBusy(true);
    setError('');
    const r = await actions.login(name, needPassword ? password : undefined);
    setBusy(false);
    if (!r.ok) {
      const code = r.error && r.error.code;
      if (code === 'rate_limited' || (r.error && r.error.status === 429)) {
        const t = Date.now();
        setNowMs(t);
        setWaitUntil(t + retryAfterSeconds(r.error) * 1000);
        setError(r.message || 'Слишком много попыток входа. Подождите и попробуйте снова.');
        return;
      }
      setError(code === 'bad_password' ? 'Неверный пароль. Попробуйте ещё раз.' : (r.message || 'Не удалось войти'));
      if (code === 'bad_password' && pwRef.current) { pwRef.current.select(); pwRef.current.focus(); }
      return;
    }
    try { localStorage.setItem(LAST_KEY, name); } catch (err) { /* ignore */ }
  };

  const onGridKey = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 2, ArrowLeft: -1, ArrowUp: -2 }[e.key];
    if (!step || !people.length) return;
    e.preventDefault();
    const i = Math.max(0, people.findIndex((p) => p.value === name));
    const j = (i + step + people.length) % people.length;
    setName(people[j].value);
    setError('');
    const b = gridRef.current && gridRef.current.querySelectorAll('.person-option')[j];
    if (b) b.focus();
  };

  let body;
  if (loadError) {
    body = html`<p class="field-hint is-error" role="alert">${loadError}</p>
      <button type="button" class="btn btn--lg btn--block" onClick=${load}>Повторить</button>`;
  } else if (!opts) {
    body = html`<div class="skeleton" aria-busy="true"><span class="sr-only">Загрузка…</span>
      ${[0, 1, 2, 3].map((i) => html`<div key=${i} class="skeleton-line" style=${{ height: '40px' }}></div>`)}</div>`;
  } else if (sso) {
    body = html`<div class="callout callout--blue"><div class="callout-icon emoji">🔐</div><div class="callout-body">
      Вход выполняется через корпоративный SSO. Если вы видите эту страницу, прокси не передал ваше имя —
      обратитесь к администратору трекера.</div></div>
      <button type="button" class="btn btn--lg btn--block auth-retry" onClick=${() => window.location.reload()}>Обновить страницу</button>`;
  } else if (!people.length) {
    body = html`<p class="field-hint is-error" role="alert">В справочнике нет активных участников. Обратитесь к администратору.</p>`;
  } else {
    body = html`<form onSubmit=${submit} novalidate>
      <div class="person-grid" role="radiogroup" aria-label="Кто вы?" ref=${gridRef} onKeyDown=${onGridKey}>
        ${people.map((p, i) => {
          const st = eraStyle(p.era);
          const sel = p.value === name;
          const focusable = sel || (!name && i === 0);
          return html`<button key=${p.value} type="button" role="radio" aria-checked=${sel ? 'true' : 'false'} tabindex=${focusable ? '0' : '-1'}
            class=${'person-option' + (sel ? ' is-selected' : '')} data-person=${p.value}
            onClick=${() => { setName(p.value); setError(''); if (needPassword && pwRef.current) pwRef.current.focus(); }}
            onDblClick=${() => { if (!needPassword) submit(); }}>
            <span class=${avatarClass(st.accent) + ' avatar--lg'} aria-hidden="true">${initials(p.value)}</span>
            <span class="person-option-name">${p.value}</span><span class="emoji" aria-hidden="true" title=${st.name}>${st.icon}</span>
          </button>`;
        })}
      </div>
      ${needPassword ? html`<div class="field"><label class="field-label" for="kch-login-pw">Пароль команды</label>
        <input id="kch-login-pw" ref=${pwRef} class="input" type="password" autocomplete="current-password" value=${password}
          aria-describedby="kch-login-pw-hint" aria-invalid=${error && password ? 'true' : 'false'}
          onInput=${(e) => { setPassword(e.currentTarget.value); if (!waitUntil) setError(''); }} />
        <span class="field-hint" id="kch-login-pw-hint">Спросите у администратора, если не помните.</span></div>` : null}
      ${error ? html`<p class=${'field-hint is-error auth-error' + (waitLeft ? ' auth-error--wait' : '')} role="alert">${error}</p>` : null}
      <button type="submit" class="btn btn--primary btn--lg btn--block auth-submit" disabled=${busy || waitLeft > 0}
        aria-busy=${busy ? 'true' : 'false'} data-wait=${waitLeft || undefined}>
        ${busy ? 'Входим…' : (waitLeft ? `Подождите ${waitLeft} с` : (name ? `Войти как ${name}` : 'Войти'))}</button>
    </form>`;
  }

  return html`<main class="auth">
    <div class="auth-card">
      <div class="auth-logo emoji" aria-hidden="true">📋</div>
      <h1 class="auth-title">Вход в КЧ Трекер</h1>
      <p class="auth-sub">${sso ? 'Командный трекер задач КЧ' : 'Кто вы? Выберите себя из команды.'}</p>
      ${body}
    </div>
  </main>`;
}

export default LoginView;
