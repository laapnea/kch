/**
 * views/settings.js — «Настройки» (#/settings, #/settings/<section>) in the look of Notion's Settings.
 *
 *   Desktop: a left mini-nav inside the page (.settings-nav) + ONE section (like Notion's settings modal;
 *   #/settings opens «Оформление», as Notion's «Settings» opens «Preferences»). Phones (< 900 px): the nav is a
 *   horizontal strip of anchors and ALL sections are stacked.
 *
 *   profile     «Мой профиль»: avatar, name, role, login; era cover gallery (12 covers, hover / focus = live
 *               preview in the mini page card, click = actions.setMyEra — everyone sees it); «Выйти»
 *               (hidden with an explanation in SSO-header mode without a password: login-options.cookie_login)
 *   appearance  «Оформление»: Светлая / Тёмная / Как в системе (ui.theme, [data-theme-option]); «Шрифт страниц по
 *               умолчанию» (localStorage 'kch_default_page_font' → --page-font on <html>; the per-page «Шрифт» of
 *               the topbar menu and era fonts still win); «Полная ширина страниц» (ui.fullWidth)
 *   dicts       «Свойства и справочники»: tabs Статусы / Типы / Приоритеты / Исполнители / Стримы (?dict=<kind>),
 *               Notion select-options editor: ⋮⋮ drag handle (pointer drag; ↑/↓ on the focused handle) → dict.reorder,
 *               tag preview, usage count, color swatch → Notion «Цвета» menu (stores notion.notionColorHex),
 *               «···» option menu: name (rename; confirm «Переименовать во всех N задачах?»), Активен, Финальный
 *               (statuses), era + SSO login (people), Удалить (disabled with a tooltip while used). Refusals
 *               (409 dict_in_use / dict_conflict / lockout) → an inline banner with RU text (+ «Сделать неактивным»).
 *               Admins only; everyone else sees the same list read-only.
 *   data        «Данные»: «Скачать Excel» с архивом / без (api/export.xlsx); «Импорт из Google Sheets / Excel»
 *               (admins): file → dry run (api/admin/import?mode=replace&dry_run=1, raw xlsx bytes) → summary,
 *               warnings and the person-sheet drift report (Notion table) → confirm modal (REPLACES all data)
 *               → the real import (clients re-sync on import.done).
 *   about       «О приложении»: version, server seq, connection mode (SSE / опрос), pending outbox, client id,
 *               «Установить на телефон» (iOS Safari / Android Chrome; HTTPS + VPN).
 *
 *   Markup hooks (tests): .settings[data-layout=desktop|mobile] > .settings-nav [data-section-link] +
 *   .settings-content > section.settings-section[data-section]; [data-theme-option]; [data-font-option];
 *   .era-gallery .cover-option[data-era-option]; .dict-tabs [data-kind]; .option-row[data-option];
 *   .option-editor; [data-color-option]; .import-* ; .drift-table.
 */
import { html, useState, useEffect, useMemo, useRef, useLayoutEffect } from '../lib/h.js';
import {
  store, useMe, useUi, setUi, useConn, useStore, useDicts, useTasks,
} from '../core/store.js';
import { navigate, setQuery, hrefFor } from '../core/router.js';
import { sync, retryNow } from '../core/sync.js';
import * as actions from '../core/actions.js';
import { dictItems, KIND_LABELS } from '../core/model.js';
import {
  NOTION_COLORS, notionColorName, notionColorHex, tagClass, avatarClass, eraStyle, ERA_STYLE_LIST, initials,
} from '../core/notion.js';
import { eraById, eraFor, defaultEraFor } from '../core/eras.js';
import { ensureCss } from '../lib/css.js';
import { pluralize, errorText, pendingText } from '../components/format.js';
import { Avatar } from '../components/person-chip.js';
import { Toggle } from '../components/toggle.js';
import { UiIcon } from '../components/ui-icons.js';
import { Popover } from '../components/menu.js';
import { Modal, confirmAction } from '../components/modal.js';
import { Callout } from '../components/page.js';
import { ThemeScope, useIsMobile } from '../components/theme.js';
import { connectionText } from '../components/connection-status.js';
import {
  SETTINGS_SECTIONS, sectionOf, DICT_TABS, usageCounts, nextColorName, moveValue, optionNameError,
  dictErrorText, importSummaryRows, driftRows, FONT_CHOICES, DEFAULT_FONT_KEY, fontVar, emojiParts,
} from './feed-helpers.js';

ensureCss('css/views/settings.css');

// the dark eras by their display names (the same spelling as everywhere else: «reputation», «Midnights»)
const DARK_ERA_LABELS = ERA_STYLE_LIST.filter((e) => e.scheme === 'dark').map((e) => e.label).join(', ');
const SERIF_ERA_LABELS = ERA_STYLE_LIST.filter((e) => e.font !== 'default').slice(0, 2).map((e) => e.label).join(', ');

const XLSX_MAX_BYTES = 30 * 1024 * 1024;

// ─── default page font («Шрифт страниц по умолчанию») ────────────────────────
// Applied at module load: views are preloaded at idle time, so the choice takes effect on every page.

function readDefaultFont() {
  try {
    const v = localStorage.getItem(DEFAULT_FONT_KEY);
    return v === 'serif' || v === 'mono' ? v : 'default';
  } catch (e) { return 'default'; }
}

function applyDefaultFont(font) {
  if (typeof document === 'undefined') return;
  const v = fontVar(font);
  const root = document.documentElement;
  if (v) root.style.setProperty('--page-font', v); else root.style.removeProperty('--page-font');
}

const fontSubs = new Set();
function setDefaultFont(font) {
  try {
    if (font === 'default') localStorage.removeItem(DEFAULT_FONT_KEY); else localStorage.setItem(DEFAULT_FONT_KEY, font);
  } catch (e) { /* private mode: this tab only */ }
  applyDefaultFont(font);
  for (const fn of [...fontSubs]) fn(font);
}

if (typeof window !== 'undefined') {
  applyDefaultFont(readDefaultFont());
  window.addEventListener('storage', (e) => {
    if (e.key === DEFAULT_FONT_KEY) {
      const f = readDefaultFont();
      applyDefaultFont(f);
      for (const fn of [...fontSubs]) fn(f);
    }
  });
}

function useDefaultFont() {
  const [font, setFont] = useState(readDefaultFont);
  useEffect(() => {
    fontSubs.add(setFont);
    return () => fontSubs.delete(setFont);
  }, []);
  return font;
}

// ─── small building blocks ───────────────────────────────────────────────────

/** Text with its emoji in <span class="emoji"> (sheet names like «⚙ Конфиг»; opaque color in dark mode). */
function EmojiText({ text }) {
  return emojiParts(text).map((p, i) => (p.emoji ? html`<span key=${i} class="emoji">${p.text}</span>` : p.text));
}

function Row({ label, desc, children, stack = false, class: cls, id }) {
  return html`<div class=${['setting-row', stack && 'setting-row--stack', cls].filter(Boolean).join(' ')} id=${id}>
    <div class="setting-text"><div class="setting-label">${label}</div>${desc ? html`<div class="setting-desc">${desc}</div>` : null}</div>
    ${children != null ? html`<div class="setting-control">${children}</div>` : null}
  </div>`;
}

function Section({ id, title, children, desc }) {
  return html`<section class="settings-section" id=${'settings-' + id} data-section=${id} aria-labelledby=${'settings-h-' + id}>
    <h2 class="settings-section-title" id=${'settings-h-' + id}>${title}</h2>
    ${desc ? html`<p class="settings-section-desc">${desc}</p>` : null}
    ${children}
  </section>`;
}

function Notice({ notice, onClose }) {
  if (!notice) return null;
  return html`<div class=${'banner banner--' + (notice.tone || 'red') + ' settings-notice'} role="alert" data-notice=${notice.code || ''}>
    <${UiIcon} name=${notice.tone === 'green' ? 'check' : 'warning'} size=${16} />
    <span class="settings-notice-text">${notice.text}</span>
    ${notice.action ? html`<button type="button" class="btn btn--sm" onClick=${() => { notice.action.run(); onClose(); }}>${notice.action.label}</button>` : null}
    <button type="button" class="icon-btn icon-btn--sm" aria-label="Закрыть сообщение" onClick=${onClose}><${UiIcon} name="close" size=${14} /></button>
  </div>`;
}

// ─── Мой профиль ─────────────────────────────────────────────────────────────

/** A mini Notion page in the era's style — the live preview of the cover gallery. */
function EraPreview({ name, era }) {
  const st = eraStyle(era);
  const meta = eraById(era);
  return html`<${ThemeScope} era=${era} class="era-preview" aria-live="polite" data-preview-era=${era}>
    <div class="era-preview-cover" aria-hidden="true"></div>
    <div class="era-preview-body">
      <div class="era-preview-icon emoji" aria-hidden="true">${st.icon}</div>
      <div class="era-preview-title">${name}</div>
      <div class="era-preview-meta">Эра: ${st.label}${st.year ? ` (${st.year})` : ''}${meta && meta.tagline ? ` · ${meta.tagline}` : ''}</div>
      <div class="era-preview-sample" aria-hidden="true">
        <span class=${avatarClass(st.accent) + ' avatar--lg'}>${initials(name)}</span>
        <span class="era-preview-lines"><span></span><span></span></span>
      </div>
    </div>
  </${ThemeScope}>`;
}

/** The 12 covers inline (radio group): hover / focus previews, click / Enter / Space applies. */
function EraGallery({ value, onPreview, onSelect }) {
  const ref = useRef(null);
  const [focus, setFocus] = useState(() => Math.max(0, ERA_STYLE_LIST.findIndex((e) => e.id === value)));
  useEffect(() => { const i = ERA_STYLE_LIST.findIndex((e) => e.id === value); if (i >= 0) setFocus(i); }, [value]);
  const cols = () => {
    const g = ref.current;
    if (!g) return 4;
    return (getComputedStyle(g).gridTemplateColumns || '').split(' ').filter(Boolean).length || 4;
  };
  const move = (i) => {
    const n = ERA_STYLE_LIST.length;
    const j = (i + n) % n;
    setFocus(j);
    const b = ref.current && ref.current.querySelectorAll('.cover-option')[j];
    if (b) b.focus();
  };
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols(), ArrowUp: -cols() }[e.key];
    if (step) { e.preventDefault(); move(focus + step); }
    if (e.key === 'Home') { e.preventDefault(); move(0); }
    if (e.key === 'End') { e.preventDefault(); move(ERA_STYLE_LIST.length - 1); }
  };
  return html`<div class="cover-grid era-gallery" role="radiogroup" aria-label="Эра моей страницы" ref=${ref} onKeyDown=${onKeyDown}
      onPointerLeave=${() => onPreview(null)}
      onFocusOut=${(e) => { if (!ref.current || !ref.current.contains(e.relatedTarget)) onPreview(null); }}>
    ${ERA_STYLE_LIST.map((e, i) => html`<button key=${e.id} type="button" role="radio" aria-checked=${e.id === value ? 'true' : 'false'}
      class=${'cover-option' + (e.id === value ? ' is-selected' : '')} data-era-option=${e.id} tabindex=${i === focus ? '0' : '-1'}
      title=${`${e.name} (${e.year})`}
      onPointerEnter=${() => onPreview(e.id)} onFocus=${() => { setFocus(i); onPreview(e.id); }}
      onClick=${() => onSelect(e.id)}>
      <span class="cover-thumb" data-era=${e.id} aria-hidden="true"></span>
      <span class="cover-name"><span class="emoji">${e.icon}</span><span>${e.short || e.name}</span></span>
      <span class="cover-year">${e.year}</span>
    </button>`)}
  </div>`;
}

function useLoginOptions() {
  const [opts, setOpts] = useState(null);
  useEffect(() => {
    let alive = true;
    actions.getLoginOptions().then((o) => { if (alive) setOpts(o || {}); }, () => { if (alive) setOpts({}); });
    return () => { alive = false; };
  }, []);
  return opts;
}

function ProfileSection() {
  const me = useMe();
  const dicts = useDicts();
  const opts = useLoginOptions();
  const [preview, setPreview] = useState(null);
  if (!me) return null;
  const item = dictItems(dicts, 'person').find((p) => p.value === me.name);
  const login = item && item.extra && item.extra.login;
  const era = me.era || eraFor(me.name, dicts);
  const shown = preview || era;
  const st = eraStyle(era);
  const sso = !!(opts && opts.auth_header && opts.cookie_login === false);
  const ssoMixed = !!(opts && opts.auth_header && opts.cookie_login !== false);
  const logout = async () => {
    const pend = store.getState().pending.length;
    if (pend) {
      const ok = await confirmAction({
        title: 'Выйти из трекера?', icon: '🚪', confirmLabel: 'Выйти',
        text: `${pendingText(pend)} с этого устройства. После выхода они будут удалены.`,
      });
      if (!ok) return;
    }
    actions.logout();
  };
  return html`<${Section} id="profile" title="Мой профиль">
    <div class="profile-card">
      <${Avatar} name=${me.name} size="xxl" />
      <div class="profile-text">
        <div class="profile-name">${me.name}</div>
        <div class="profile-meta">${me.is_admin ? 'Администратор' : 'Участник'}${login ? html` · логин <code class="profile-login">${login}</code>` : null}${' · '}<a class="link" href=${hrefFor('person', { name: me.name })}>моя страница</a></div>
      </div>
    </div>
    <${Row} label="Эра моей страницы" stack
      desc=${html`Обложка, иконка, шрифт и цвет вашей страницы и аватара — видно всей команде. Сейчас: <span class="emoji">${st.icon}</span> ${st.label}${st.year ? ' ' + st.year : ''}.`} />
    <div class="era-picker-inline">
      <${EraPreview} name=${me.name} era=${shown} />
      <${EraGallery} value=${era} onPreview=${setPreview} onSelect=${(id) => { setPreview(null); if (id !== me.era) actions.setMyEra(id); }} />
    </div>
    ${sso ? html`<${Row} label="Выход" desc="Вход выполняется через корпоративный SSO: выйти из трекера можно, только выйдя из учётной записи SSO (или закрыв браузер)." class="logout-row" />`
      : html`<${Row} label="Выйти из трекера" class="logout-row"
          desc=${ssoMixed ? 'Если вы вошли через корпоративный SSO, трекер снова узнает вас автоматически — выйдите из SSO. Неотправленные изменения этого устройства будут удалены.'
            : 'Неотправленные изменения этого устройства будут удалены.'}>
          <button type="button" class="btn" data-action="logout" onClick=${logout}><${UiIcon} name="logout" size=${16} />Выйти</button>
        </${Row}>`}
  </${Section}>`;
}

// ─── Оформление ──────────────────────────────────────────────────────────────

const THEMES = [
  { id: 'light', label: 'Светлая', icon: 'sun' },
  { id: 'dark', label: 'Тёмная', icon: 'moon' },
  { id: 'system', label: 'Как в системе', icon: 'monitor' },
];

function Segmented({ label, options, value, onChange, attr }) {
  const ref = useRef(null);
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.id === value);
    const next = options[(i + step + options.length) % options.length];
    onChange(next.id);
    requestAnimationFrame(() => { const b = ref.current && ref.current.querySelector(`[${attr}="${next.id}"]`); if (b) b.focus(); });
  };
  return html`<div class="segmented" role="radiogroup" aria-label=${label} ref=${ref} onKeyDown=${onKeyDown}>
    ${options.map((o) => html`<button key=${o.id} type="button" role="radio" aria-checked=${value === o.id ? 'true' : 'false'}
      tabindex=${value === o.id ? '0' : '-1'} class=${'segmented-item' + (value === o.id ? ' is-active' : '')}
      ...${{ [attr]: o.id }} onClick=${() => onChange(o.id)}>${o.icon ? html`<${UiIcon} name=${o.icon} size=${16} />` : null}${o.label}</button>`)}
  </div>`;
}

function AppearanceSection() {
  const ui = useUi();
  const me = useMe();
  const font = useDefaultFont();
  const theme = ui.themeChosen ? ui.theme : 'system';
  const st = eraStyle(me && me.era);
  return html`<${Section} id="appearance" title="Оформление">
    <${Row} label="Тема" stack
      desc=${`«Как в системе» следует настройке устройства.${st.scheme === 'dark' ? ` Ваша эра ${st.label} тёмная — пока вы не выбрали тему сами, трекер тёмный.` : ` Для тёмных эр (${DARK_ERA_LABELS}) по умолчанию — тёмная.`}`}>
      <${Segmented} label="Тема" options=${THEMES} value=${theme} attr="data-theme-option" onChange=${(v) => setUi({ theme: v })} />
    </${Row}>
    <${Row} label="Шрифт страниц по умолчанию" stack
      desc=${`Для страниц без своего шрифта на этом устройстве. У страницы можно выбрать другой в меню «···» → «Шрифт»; эры со своим шрифтом (${SERIF_ERA_LABELS}…) его сохраняют.`}>
      <div class="font-picker settings-fonts" role="radiogroup" aria-label="Шрифт страниц по умолчанию">
        ${FONT_CHOICES.map((o) => html`<button key=${o.id} type="button" role="radio" aria-checked=${font === o.id ? 'true' : 'false'}
          data-font-option=${o.id} class=${['font-option', o.id !== 'default' && 'font-option--' + o.id, font === o.id && 'is-active'].filter(Boolean).join(' ')}
          onClick=${() => setDefaultFont(o.id)}><span class="font-option-ag" aria-hidden="true">Ag</span><span class="font-option-label">${o.label}</span></button>`)}
      </div>
    </${Row}>
    <${Row} label="Полная ширина страниц" desc="Люди, статистика, лента и личные страницы — на всю ширину окна. Таблица, доска и хронология всегда во всю ширину.">
      <${Toggle} checked=${ui.fullWidth} onChange=${(v) => setUi({ fullWidth: v })} ariaLabel="Полная ширина страниц" />
    </${Row}>
  </${Section}>`;
}

// ─── Свойства и справочники ──────────────────────────────────────────────────

/** Pending local values of a dict item's flags while the admin command is on its way (no flicker). */
function usePendingPatch(item) {
  const [pend, setPend] = useState({});
  useEffect(() => {
    // drop the fields the server state has caught up with
    setPend((p) => {
      let changed = false;
      const n = { ...p };
      for (const k of Object.keys(p)) {
        const cur = k === 'era' || k === 'login' ? (item.extra || {})[k] ?? null : item[k];
        if (cur === p[k] || (k === 'color' && notionColorName(cur) === notionColorName(p[k]))) { delete n[k]; changed = true; }
      }
      return changed ? n : p;
    });
  }, [item]);
  const get = (k) => (k in pend ? pend[k] : (k === 'era' || k === 'login' ? (item.extra || {})[k] ?? null : item[k]));
  const run = async (k, v, send) => {
    setPend((p) => ({ ...p, [k]: v }));
    const r = await send();
    if (!r || !r.ok) setPend((p) => { const n = { ...p }; delete n[k]; return n; });
    else setTimeout(() => setPend((p) => { if (!(k in p)) return p; const n = { ...p }; delete n[k]; return n; }), 6000);
    return r;
  };
  return { get, run, pending: (k) => k in pend };
}

function ColorList({ current, onPick }) {
  return html`<div class="option-colors" role="group" aria-label="Цвета">
    ${NOTION_COLORS.map((c) => html`<button key=${c.name} type="button" role="menuitemradio" aria-checked=${current === c.name ? 'true' : 'false'}
      class=${'menu-item' + (current === c.name ? ' is-selected' : '')} data-color-option=${c.name} onClick=${() => onPick(c.name)}>
      <span class=${'swatch swatch--' + c.name} aria-hidden="true"></span><span class="menu-label">${c.label}</span>
      ${current === c.name ? html`<span class="menu-check"><${UiIcon} name="check" size=${16} /></span>` : null}
    </button>`)}
  </div>`;
}

function ColorMenu({ anchor, current, onPick, onClose, value }) {
  return html`<${Popover} anchor=${anchor} onClose=${onClose} placement="bottom-end" className="popover menu option-color-menu" label=${`Цвет «${value}»`}>
    <div class="menu-section">Цвета</div>
    <${ColorList} current=${current} onPick=${(c) => { onPick(c); onClose('select'); }} />
  </${Popover}>`;
}

/** Notion's option menu: name, flags, era / login (people), delete, colors. */
function OptionEditor({ anchor, kind, item, count, items, flags, isMe, onClose, onRename, onDelete, onNotice }) {
  const [draft, setDraft] = useState(item.value);
  const [err, setErr] = useState(null);
  const [login, setLogin] = useState(flags.get('login') || '');
  const inputRef = useRef(null);
  // the Popover focuses the name field (not on touch screens: no keyboard over the sheet); select its text
  useLayoutEffect(() => { const el = inputRef.current; if (el && document.activeElement === el) el.select(); }, []);
  const commitName = async () => {
    const v = draft.trim();
    if (v === item.value) return;
    const e = optionNameError(v, items, item.value);
    if (e) { setErr(e); return; }
    onClose('select');
    await onRename(v);
  };
  const upsert = (k, v, patch) => flags.run(k, v, () => actions.dictUpsert(kind, item.value, patch).then((r) => {
    if (!r.ok) onNotice({ text: dictErrorText(r.error, { kind, value: item.value }), code: r.error && r.error.code });
    return r;
  }));
  const commitLogin = () => {
    const v = login.trim();
    if (v === (flags.get('login') || '')) return;
    upsert('login', v || null, { extra: { login: v || null } });
  };
  const era = flags.get('era');
  const inUse = count > 0;
  const current = notionColorName(flags.get('color'));
  const activeLocked = isMe && kind === 'person';
  return html`<${Popover} anchor=${anchor} onClose=${(r) => { commitLogin(); onClose(r); }} placement="bottom-end" className="popover option-editor"
      label=${`Вариант «${item.value}»`}>
    <div class="option-editor-head">
      <input ref=${inputRef} class="input option-editor-name" value=${draft} maxlength="200" aria-label="Название варианта"
        aria-invalid=${err ? 'true' : undefined} aria-describedby=${err ? 'option-name-err' : undefined}
        onInput=${(e) => { setDraft(e.currentTarget.value); setErr(null); }}
        onKeyDown=${(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); commitName(); } }} />
      ${err ? html`<div class="field-hint is-error" id="option-name-err" role="alert">${err}</div>`
        : (inUse && draft.trim() !== item.value ? html`<div class="field-hint">Enter — переименовать во всех ${pluralize(count, ['задаче', 'задачах', 'задачах'])}</div>` : null)}
    </div>
    ${kind === 'person' ? html`<div class="option-editor-fields">
      <label class="field"><span class="field-label">Эра</span>
        <select class="select" data-field="era" value=${era || ''} onChange=${(e) => {
          const v = e.currentTarget.value || null;
          // my own era goes through person.prefs (optimistic: my theme / page switch at once)
          if (isMe && v) { flags.run('era', v, () => actions.setMyEra(v).then((ok) => ({ ok }))); return; }
          upsert('era', v, { extra: { era: v } });
        }}>
          <option value="">По умолчанию (${eraStyle(defaultEraFor(item.value)).label})</option>
          ${ERA_STYLE_LIST.map((e) => html`<option key=${e.id} value=${e.id}>${e.icon} ${e.label} (${e.year})</option>`)}
        </select></label>
      <label class="field"><span class="field-label">Логин в SSO</span>
        <input class="input" data-field="login" value=${login} placeholder="например, a.ivanova" maxlength="200" autocomplete="off" spellcheck="false"
          onInput=${(e) => setLogin(e.currentTarget.value)} onBlur=${commitLogin}
          onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); commitLogin(); } }} />
        <span class="field-hint">Для входа через корпоративный SSO (заголовок прокси)</span></label>
    </div>` : null}
    <div class="menu-sep"></div>
    <div class="option-editor-toggles">
      <${Toggle} label="Активен" checked=${!!flags.get('active')} disabled=${activeLocked}
        title=${activeLocked ? 'Нельзя отключить самого себя — попросите другого администратора' : 'Неактивный вариант пропадает из списков выбора, но остаётся в задачах'}
        onChange=${(v) => upsert('active', v, { active: v })} />
      ${kind === 'status' ? html`<${Toggle} label="Финальный" checked=${!!flags.get('final')}
        title="Задачи в финальном статусе считаются закрытыми" onChange=${(v) => upsert('final', v, { final: v })} />` : null}
    </div>
    <div class="menu-sep"></div>
    <button type="button" class="menu-item menu-item--danger" data-action="delete-option" aria-disabled=${inUse ? 'true' : undefined}
      title=${inUse ? `Используется в ${pluralize(count, ['задаче', 'задачах', 'задачах'])} — сделайте вариант неактивным` : 'Удалить вариант'}
      onClick=${() => { if (inUse) return; onClose('select'); onDelete(); }}>
      <span class="menu-icon"><${UiIcon} name="trash" size=${16} /></span><span class="menu-label">Удалить</span>
      ${inUse ? html`<span class="menu-hint">используется</span>` : null}
    </button>
    ${kind !== 'person' ? html`<div class="menu-sep"></div><div class="menu-section">Цвета</div>
      <${ColorList} current=${current} onPick=${(c) => upsert('color', notionColorHex(c), { color: notionColorHex(c) })} />` : null}
  </${Popover}>`;
}

/** «18 задач (4 в архиве)»: the statistics count without the archive — say how many of these are archived. */
function countText(n, archived = 0) {
  if (!n) return 'не используется';
  return pluralize(n, ['задача', 'задачи', 'задач']) + (archived ? ` (${archived} в архиве)` : '');
}

function OptionRow({ kind, item, count, archived = 0, items, canEdit, isMe, dragging, dy, onHandleDown, onMoveBy, onNotice, rowRef, isDefault }) {
  const flags = usePendingPatch(item);
  const [editor, setEditor] = useState(false);
  const [colors, setColors] = useState(false);
  const [inline, setInline] = useState(null); // inline rename draft
  const [inlineErr, setInlineErr] = useState(null);
  const inlineDone = useRef(false);
  const moreRef = useRef(null);
  const swatchRef = useRef(null);
  const v = item.value;
  const active = !!flags.get('active');
  const color = flags.get('color');
  const colorName = notionColorName(color);
  const me = kind === 'person' && isMe ? store.getState().me : null;
  const personStyle = kind === 'person' ? eraStyle((me && me.era) || flags.get('era') || defaultEraFor(v)) : null;
  const login = kind === 'person' ? flags.get('login') : null;

  const rename = async (raw) => {
    const nv = String(raw || '').trim();
    if (nv === v) return true;
    const e = optionNameError(nv, items, v);
    if (e) { onNotice({ text: e }); return false; }
    if (count > 0 || (kind === 'person' && isMe)) {
      const ok = await confirmAction({
        title: count > 0 ? `Переименовать во всех ${pluralize(count, ['задаче', 'задачах', 'задачах'])}?` : 'Переименовать себя?',
        text: `«${v}» станет «${nv}» — в таблице, на доске, в хронологии, на личных страницах и в Excel.`
          + (kind === 'person' && isMe ? ' Вы переименовываете себя: после этого войдите заново под новым именем.' : ''),
        confirmLabel: 'Переименовать', danger: false, icon: '✏️',
      });
      if (!ok) return false;
    }
    const r = await actions.dictRename(kind, v, nv);
    if (!r.ok) onNotice({ text: dictErrorText(r.error, { kind, value: nv }), code: r.error && r.error.code });
    return r.ok;
  };
  const del = async () => {
    const ok = await confirmAction({
      title: `Удалить «${v}»?`, text: `Вариант не используется ни в одной задаче и пропадёт из справочника «${KIND_LABELS[kind]}».`,
      confirmLabel: 'Удалить',
    });
    if (!ok) return;
    const r = await actions.dictDelete(kind, v);
    if (!r.ok) {
      const code = r.error && r.error.code;
      onNotice({
        text: dictErrorText(r.error, { kind, value: v }), code,
        action: code === 'dict_in_use' ? { label: 'Сделать неактивным', run: () => actions.dictUpsert(kind, v, { active: false }) } : null,
      });
    }
  };
  const startInline = () => { inlineDone.current = false; setInlineErr(null); setInline(v); };
  const cancelInline = () => { inlineDone.current = true; setInline(null); setInlineErr(null); };
  const commitInline = async () => {
    if (inline == null || inlineDone.current) return;
    const nv = inline.trim();
    if (nv === v) { cancelInline(); return; }
    const e = optionNameError(nv, items, v);
    if (e) { setInlineErr(e); return; }
    cancelInline();
    await rename(nv);
  };

  const cls = ['option-row', !active && 'is-inactive', dragging && 'is-dragging', canEdit && 'is-editable', (editor || colors) && 'is-open'].filter(Boolean).join(' ');
  const preview = kind === 'person'
    ? html`<span class="option-person"><span class=${avatarClass(personStyle.accent) + ' avatar--lg'} aria-hidden="true">${initials(v)}</span>
        <span class="option-person-name">${v}</span><span class="emoji" title=${personStyle.label}>${personStyle.icon}</span></span>`
    : html`<span class=${tagClass(color) + (kind === 'status' ? ' tag--status' : '')}>${v}</span>`;
  return html`<div class=${cls} data-option=${v} ref=${rowRef} role="listitem" style=${{ transform: dragging && dy ? `translateY(${dy}px)` : '' }}>
    ${canEdit ? html`<button type="button" class="option-handle" aria-label=${`Порядок «${v}»: стрелки вверх и вниз`} title="Перетащите, чтобы изменить порядок (или ↑ ↓)"
        onPointerDown=${(e) => onHandleDown(e, v)}
        onKeyDown=${(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); onMoveBy(v, e.key === 'ArrowUp' ? -1 : 1); }
        }}><${UiIcon} name="drag-handle" size=${16} /></button>` : null}
    ${inline != null ? html`<span class="option-inline">
        <input class="input option-inline-input" value=${inline} maxlength="200" aria-label=${`Новое название для «${v}»`}
          aria-invalid=${inlineErr ? 'true' : undefined} ref=${(el) => { if (el && !el.dataset.focused) { el.dataset.focused = '1'; el.focus(); el.select(); } }}
          onInput=${(e) => { setInline(e.currentTarget.value); setInlineErr(null); }}
          onBlur=${() => { if (!inlineErr) commitInline(); }}
          onKeyDown=${(e) => {
            if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); commitInline(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelInline(); }
          }} />
        ${inlineErr ? html`<span class="field-hint is-error" role="alert">${inlineErr}</span>` : null}</span>`
      : (canEdit ? html`<button type="button" class="option-name" title="Переименовать" aria-label=${`Переименовать «${v}»`}
          onClick=${startInline}>${preview}</button>` : html`<span class="option-name">${preview}</span>`)}
    ${login ? html`<span class="option-login" title="Логин в SSO">${login}</span>` : null}
    <span class="spacer"></span>
    <span class="option-meta">
      ${!active ? html`<span class="option-badge">неактивен</span>` : null}
      ${kind === 'status' && flags.get('final') ? html`<span class="option-badge">финальный</span>` : null}
      ${isDefault ? html`<span class="option-badge">по умолчанию</span>` : null}
      <span class="option-count" data-count=${count} data-archived=${archived || undefined}
        title=${archived ? `Из них в архиве: ${archived} — статистика их не считает` : undefined}>${countText(count, archived)}</span>
    </span>
    ${canEdit && kind !== 'person' ? html`<button type="button" class="option-swatch-btn" ref=${swatchRef} aria-haspopup="menu" aria-expanded=${colors ? 'true' : 'false'}
        aria-label=${`Цвет «${v}»: ${(NOTION_COLORS.find((c) => c.name === colorName) || {}).label || ''}`} title="Цвет" onClick=${() => setColors(!colors)}>
        <span class=${'swatch swatch--' + colorName}></span></button>` : null}
    ${!canEdit && kind !== 'person' ? html`<span class=${'swatch swatch--' + colorName} title=${(NOTION_COLORS.find((c) => c.name === colorName) || {}).label}></span>` : null}
    ${canEdit ? html`<button type="button" class="icon-btn icon-btn--sm option-more" ref=${moreRef} aria-haspopup="dialog" aria-expanded=${editor ? 'true' : 'false'}
        aria-label=${`Настроить «${v}»`} title="Настроить вариант" onClick=${() => setEditor(!editor)}><${UiIcon} name="more-horizontal" size=${16} /></button>` : null}
    ${colors ? html`<${ColorMenu} anchor=${swatchRef} value=${v} current=${colorName} onClose=${() => setColors(false)}
      onPick=${(c) => flags.run('color', notionColorHex(c), () => actions.dictUpsert(kind, v, { color: notionColorHex(c) }).then((r) => {
        if (!r.ok) onNotice({ text: dictErrorText(r.error, { kind, value: v }), code: r.error && r.error.code });
        return r;
      }))} />` : null}
    ${editor ? html`<${OptionEditor} anchor=${moreRef} kind=${kind} item=${item} count=${count} items=${items} flags=${flags} isMe=${isMe}
      onClose=${() => setEditor(false)} onRename=${rename} onDelete=${del} onNotice=${onNotice} />` : null}
  </div>`;
}

function AddOption({ kind, items, onNotice }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  useEffect(() => { if (open && inputRef.current) inputRef.current.focus(); }, [open]);
  const submit = async () => {
    const v = draft.trim();
    const e = optionNameError(v, items);
    if (e) { setErr(e); return; }
    setBusy(true);
    const patch = kind === 'person' ? {} : { color: notionColorHex(nextColorName(items)) };
    const r = await actions.dictUpsert(kind, v, patch);
    setBusy(false);
    if (r.ok) {
      setDraft('');
      setErr(null);
      if (inputRef.current) inputRef.current.focus();
    } else {
      onNotice({ text: dictErrorText(r.error, { kind, value: v }), code: r.error && r.error.code });
    }
  };
  if (!open) {
    return html`<button type="button" class="btn btn--ghost option-add" data-action="add-option" onClick=${() => setOpen(true)}>
      <${UiIcon} name="plus" size=${16} />Добавить вариант</button>`;
  }
  return html`<div class="option-add-row">
    <input ref=${inputRef} class="input" value=${draft} maxlength="200" placeholder=${kind === 'person' ? 'Имя участника' : 'Название варианта'}
      aria-label="Новый вариант" aria-invalid=${err ? 'true' : undefined} disabled=${busy}
      onInput=${(e) => { setDraft(e.currentTarget.value); setErr(null); }}
      onKeyDown=${(e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); setDraft(''); setErr(null); }
      }} />
    <button type="button" class="btn btn--primary" onClick=${submit} disabled=${busy}>Добавить</button>
    <button type="button" class="btn btn--ghost" onClick=${() => { setOpen(false); setDraft(''); setErr(null); }}>Отмена</button>
    ${err ? html`<div class="field-hint is-error option-add-err" role="alert">${err}</div>` : null}
  </div>`;
}

/** The option list with pointer drag (handle) and keyboard (↑/↓ on the handle) reordering. */
function OptionList({ kind, items, counts, archivedCounts = null, canEdit, meName, onNotice }) {
  const values = items.map((i) => i.value);
  const key = values.join('\n');
  const [order, setOrder] = useState(null);
  const [drag, setDrag] = useState(null); // {value, from, to, dy, lineY}
  const listRef = useRef(null);
  const rows = useRef(new Map());
  const refFns = useRef(new Map());
  const rowRefs = (v) => {
    if (!refFns.current.has(v)) refFns.current.set(v, (el) => { if (el) rows.current.set(v, el); else rows.current.delete(v); });
    return refFns.current.get(v);
  };
  const focusAfter = useRef(null);
  const byValue = useMemo(() => new Map(items.map((i) => [i.value, i])), [items]);
  const shown = (order || values).filter((v) => byValue.has(v));
  for (const v of values) if (!shown.includes(v)) shown.push(v);

  useEffect(() => { if (order && order.join('\n') === key) setOrder(null); }, [key]);
  useEffect(() => { setOrder(null); setDrag(null); }, [kind]);
  useLayoutEffect(() => {
    if (!focusAfter.current) return;
    const el = rows.current.get(focusAfter.current);
    focusAfter.current = null;
    const h = el && el.querySelector('.option-handle');
    if (h) h.focus();
  });

  const commit = (next) => {
    if (next.join('\n') === key) { setOrder(null); return; }
    setOrder(next);
    actions.dictReorder(kind, next).then((r) => {
      if (!r.ok) {
        setOrder(null);
        onNotice({ text: dictErrorText(r.error, { kind }), code: r.error && r.error.code });
      }
    });
  };
  const moveBy = (v, delta) => {
    const i = shown.indexOf(v);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= shown.length) return;
    focusAfter.current = v;
    commit(moveValue(shown, i, j));
  };

  const onHandleDown = (e, v) => {
    if (e.button != null && e.button !== 0) return;
    const list = listRef.current;
    if (!list) return;
    e.preventDefault();
    const handle = e.currentTarget;
    try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const from = shown.indexOf(v);
    const base = list.getBoundingClientRect().top;
    const geo = shown.map((x) => {
      const r = rows.current.get(x).getBoundingClientRect();
      return { top: r.top - base, h: r.height };
    });
    const startY = e.clientY;
    let to = from;
    let moved = false;
    const scroller = list.closest('.main-scroll');
    const calc = (clientY) => {
      const y = clientY - list.getBoundingClientRect().top;
      const others = geo.map((g, i) => ({ ...g, i })).filter((g) => g.i !== from);
      let t = 0;
      for (const g of others) if (g.top + g.h / 2 < y) t += 1;
      const lineY = t < others.length ? others[t].top : (others.length ? others[others.length - 1].top + others[others.length - 1].h : 0);
      return { t, lineY };
    };
    const onMove = (ev) => {
      if (!moved && Math.abs(ev.clientY - startY) < 3) return;
      moved = true;
      const c = calc(ev.clientY);
      to = c.t;
      setDrag({ value: v, from, to, dy: ev.clientY - startY, lineY: c.lineY });
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        if (ev.clientY < r.top + 40) scroller.scrollTop -= 12; else if (ev.clientY > r.bottom - 40) scroller.scrollTop += 12;
      }
    };
    const end = (commitIt) => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      setDrag(null);
      if (commitIt && moved && to !== from) commit(moveValue(shown, from, to));
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(false); } };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };

  if (!shown.length) {
    return html`<div class="option-list option-list--empty"><span class="muted">Вариантов пока нет</span></div>`;
  }
  return html`<div class=${'option-list' + (drag ? ' is-dragging' : '')} role="list" ref=${listRef} aria-label=${KIND_LABELS[kind]}>
    ${shown.map((v) => html`<${OptionRow} key=${v} kind=${kind} item=${byValue.get(v)} count=${counts.get(v) || 0}
      archived=${(archivedCounts && archivedCounts.get(v)) || 0} items=${items}
      canEdit=${canEdit} isMe=${kind === 'person' && v === meName} isDefault=${kind === 'status' && v === 'Backlog'}
      dragging=${drag && drag.value === v} onHandleDown=${onHandleDown} onMoveBy=${moveBy} onNotice=${onNotice}
      dy=${drag && drag.value === v ? drag.dy : 0} rowRef=${rowRefs(v)} />`)}
    ${drag && drag.to !== drag.from ? html`<div class="option-drop" style=${{ top: drag.lineY - 1 + 'px' }} aria-hidden="true"></div>` : null}
  </div>`;
}

function DictsSection({ route }) {
  const me = useMe();
  const dicts = useDicts();
  const tasks = useTasks();
  const canEdit = !!(me && me.is_admin);
  const q = route && route.query ? route.query.get('dict') : null;
  const kind = DICT_TABS.some((t) => t.kind === q) ? q : 'status';
  const tab = DICT_TABS.find((t) => t.kind === kind);
  const items = dicts[kind] || [];
  const counts = useMemo(() => usageCounts(tasks, kind), [tasks, kind]);
  const archivedCounts = useMemo(() => usageCounts(tasks.filter((t) => t && t.archived), kind), [tasks, kind]);
  const [notice, setNotice] = useState(null);
  useEffect(() => { setNotice(null); }, [kind]);
  const tabsRef = useRef(null);
  const setKind = (k) => setQuery({ dict: k === 'status' ? null : k });
  const onTabKey = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = DICT_TABS.findIndex((t) => t.kind === kind);
    const next = DICT_TABS[(i + step + DICT_TABS.length) % DICT_TABS.length];
    setKind(next.kind);
    requestAnimationFrame(() => { const b = tabsRef.current && tabsRef.current.querySelector(`[data-kind="${next.kind}"]`); if (b) b.focus(); });
  };
  const active = items.filter((i) => i.active).length;
  return html`<${Section} id="dicts" title="Свойства и справочники"
      desc="Варианты для свойств задач — как опции select-свойств в Notion. Изменения сразу видят все, переименование обновляет задачи.">
    <div class="view-tabs dict-tabs" role="tablist" aria-label="Справочники" ref=${tabsRef} onKeyDown=${onTabKey}>
      ${DICT_TABS.map((t) => html`<button key=${t.kind} type="button" role="tab" class=${'view-tab' + (t.kind === kind ? ' is-active' : '')}
        aria-selected=${t.kind === kind ? 'true' : 'false'} tabindex=${t.kind === kind ? '0' : '-1'} data-kind=${t.kind}
        aria-controls="dict-panel" onClick=${() => setKind(t.kind)}><${UiIcon} name=${t.icon} size=${16} />${t.label}</button>`)}
    </div>
    <div class="dict-panel" id="dict-panel" role="tabpanel" aria-label=${tab.label} data-kind=${kind}>
      <p class="dict-hint">${tab.hint} <span class="faint">${pluralize(items.length, ['вариант', 'варианта', 'вариантов'])}${active !== items.length ? `, активных ${active}` : ''}.</span></p>
      ${!canEdit ? html`<${Callout} icon="🔒" color="gray" class="dict-readonly">Изменять справочники могут только администраторы. Здесь можно посмотреть варианты, их цвета и сколько задач их используют.</${Callout}>` : null}
      <${Notice} notice=${notice} onClose=${() => setNotice(null)} />
      <${OptionList} kind=${kind} items=${items} counts=${counts} archivedCounts=${archivedCounts} canEdit=${canEdit} meName=${me && me.name} onNotice=${setNotice} />
      ${canEdit ? html`<${AddOption} key=${kind} kind=${kind} items=${items} onNotice=${setNotice} />` : null}
    </div>
  </${Section}>`;
}

// ─── Данные ──────────────────────────────────────────────────────────────────

function SummaryTable({ rows }) {
  return html`<table class="settings-table import-summary">
    <tbody>${rows.map((r) => html`<tr key=${r.key} data-key=${r.key}><th scope="row">${r.label}</th><td><${EmojiText} text=${r.value} /></td></tr>`)}</tbody>
  </table>`;
}

function WarningsList({ warnings }) {
  const [all, setAll] = useState(false);
  const list = warnings || [];
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, 12);
  return html`<div class="import-block import-warnings">
    <h3 class="import-h">Предупреждения <span class="faint">${list.length}</span></h3>
    <ul class="import-warning-list">${shown.map((w, i) => html`<li key=${i}><${EmojiText} text=${w} /></li>`)}</ul>
    ${list.length > shown.length ? html`<button type="button" class="btn btn--ghost btn--sm" onClick=${() => setAll(true)}>Показать все (${list.length})</button>` : null}
  </div>`;
}

function DriftTable({ drift }) {
  const rows = useMemo(() => driftRows(drift), [drift]);
  const [all, setAll] = useState(false);
  if (!rows.length) {
    return html`<div class="import-block"><h3 class="import-h">Личные листы</h3>
      <p class="muted import-ok"><${UiIcon} name="check" size=${16} />Личные листы совпадают с «Бэклогом».</p></div>`;
  }
  const shown = all ? rows : rows.slice(0, 50);
  const people = new Set(rows.map((r) => r.person)).size;
  return html`<div class="import-block">
    <h3 class="import-h">Расхождения личных листов с «Бэклогом» <span class="faint">${rows.length}</span></h3>
    <p class="import-note">«Бэклог» — источник правды: загружаются его значения, данные с личных листов (${pluralize(people, ['лист', 'листа', 'листов'])}) только сверяются. Проверьте строки ниже, если на личных листах были правки, которых нет в «Бэклоге».</p>
    <div class="nt-scroll drift-scroll">
      <table class="nt-table drift-table">
        <thead><tr>
          <th class="nt-th" style="width:15%"><span class="nt-th-inner"><${UiIcon} name="user" size=${14} />Лист</span></th>
          <th class="nt-th" style="width:11%"><span class="nt-th-inner"><${UiIcon} name="hash" size=${14} />Задача</span></th>
          <th class="nt-th" style="width:18%"><span class="nt-th-inner"><${UiIcon} name="select" size=${14} />Поле</span></th>
          <th class="nt-th" style="width:28%"><span class="nt-th-inner"><${UiIcon} name="text" size=${14} />В «Бэклоге»</span></th>
          <th class="nt-th" style="width:28%"><span class="nt-th-inner"><${UiIcon} name="text" size=${14} />На личном листе</span></th>
        </tr></thead>
        <tbody>${shown.map((r) => html`<tr key=${r.key} class="nt-row" data-drift-task=${r.taskId}>
          <td class="nt-cell">${r.person}</td>
          <td class="nt-cell"><span class="nt-id">${r.taskId}</span></td>
          <td class="nt-cell">${r.fieldLabel}${r.note ? html`<div class="drift-note">${r.note}</div>` : null}</td>
          <td class="nt-cell">${r.backlog || html`<span class="faint">—</span>`}</td>
          <td class="nt-cell">${r.sheet || html`<span class="faint">—</span>`}</td>
        </tr>`)}</tbody>
      </table>
    </div>
    ${rows.length > shown.length ? html`<button type="button" class="btn btn--ghost btn--sm drift-more" onClick=${() => setAll(true)}>Показать все (${rows.length})</button>` : null}
  </div>`;
}

function ImportConfirm({ fileName, summary, current, onConfirm, onCancel }) {
  const n = summary && summary.tasks != null ? Number(summary.tasks) : null;
  return html`<${Modal} title="Заменить все данные?" icon="⚠️" role="alertdialog" onClose=${onCancel} class="import-confirm"
    actions=${html`<button type="button" class="btn" onClick=${onCancel}>Отмена</button>
      <button type="button" class="btn btn--danger" data-action="confirm-import" onClick=${onConfirm}>Заменить данные</button>`}>
    <p>Импорт из «${fileName}» <b>заменит все задачи и справочники</b>: сейчас в трекере ${pluralize(current, ['задача', 'задачи', 'задач'])}${n != null ? `, после импорта будет ${pluralize(n, ['задача', 'задачи', 'задач'])}` : ''}.</p>
    <p>Изменения команды, сделанные после выгрузки файла, пропадут. У всех участников трекер обновится автоматически.</p>
    <p><a class="link" href=${actions.exportUrl({ archived: true })} download="">Скачать текущие данные в Excel</a> — на случай, если понадобится вернуть.</p>
  </${Modal}>`;
}

function ImportBlock() {
  const tasksCount = useStore((s) => Object.keys(s.tasks).length, Object.is);
  const [st, setSt] = useState({ phase: 'idle' }); // idle | checking | preview | confirm | importing | done | error
  const inputRef = useRef(null);
  const pick = () => { if (inputRef.current) { inputRef.current.value = ''; inputRef.current.click(); } };
  const onFile = async (e) => {
    const file = e.currentTarget.files && e.currentTarget.files[0];
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name)) { setSt({ phase: 'error', message: 'Нужен файл Excel (.xlsx): в Google Sheets — Файл → Скачать → Microsoft Excel.' }); return; }
    if (file.size > XLSX_MAX_BYTES) { setSt({ phase: 'error', message: 'Файл больше 30 МБ — такой не загрузить.' }); return; }
    setSt({ phase: 'checking', file });
    const r = await actions.importXlsx(file, { dryRun: true });
    if (!r.ok) {
      const det = r.error && r.error.details && r.error.details.error ? ` (${r.error.details.error})` : '';
      setSt({ phase: 'error', message: (r.message || 'Не удалось проверить файл') + det });
      return;
    }
    setSt({ phase: 'preview', file, result: r });
  };
  const run = async () => {
    const { file, result } = st;
    setSt({ phase: 'importing', file, result });
    const r = await actions.importXlsx(file, { dryRun: false });
    if (!r.ok) { setSt({ phase: 'preview', file, result, error: r.message || errorText(r.error) }); return; }
    setSt({ phase: 'done', file, result: r });
  };
  const reset = () => setSt({ phase: 'idle' });
  const res = st.result;
  const s = res && res.summary ? res.summary : {};
  return html`<div class="import" data-phase=${st.phase}>
    <${Row} label="Импорт из Google Sheets / Excel" stack
      desc=${html`Загрузить таблицу-трекер (.xlsx): в Google Sheets — <b>Файл → Скачать → Microsoft Excel</b>. Сначала файл проверяется — ничего не меняется, пока вы не подтвердите. Импорт <b>заменяет</b> все задачи и справочники.`}>
      <input ref=${inputRef} type="file" class="sr-only import-file" tabindex="-1" aria-hidden="true"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange=${onFile} />
      <button type="button" class="btn" data-action="import-pick" onClick=${pick} disabled=${st.phase === 'checking' || st.phase === 'importing'}>
        <${UiIcon} name="upload" size=${16} />${st.phase === 'idle' || st.phase === 'error' ? 'Выбрать файл…' : 'Другой файл…'}</button>
    </${Row}>
    ${st.phase === 'checking' ? html`<div class="banner import-status" role="status"><span class="spinner" aria-hidden="true"></span>Проверяем «${st.file.name}»…</div>` : null}
    ${st.phase === 'error' ? html`<div class="banner banner--red import-status" role="alert"><${UiIcon} name="warning" size=${16} />${st.message}</div>` : null}
    ${(st.phase === 'preview' || st.phase === 'confirm' || st.phase === 'importing') && res ? html`<div class="import-preview">
      <${Callout} icon="🔎" color="blue" class="import-callout">
        <b>Проверка «${st.file.name}»:</b> ${pluralize(Number(s.tasks) || 0, ['задача', 'задачи', 'задач'])}${s.active != null ? ` (активных ${s.active}, в архиве ${s.archived})` : ''}.
        ${(res.warnings || []).length ? ` Предупреждений: ${(res.warnings || []).length}.` : ' Без предупреждений.'}
        ${(res.drift || []).length ? ` Расхождений с личными листами: ${(res.drift || []).length}.` : ''}
      </${Callout}>
      <${SummaryTable} rows=${importSummaryRows(s)} />
      <${WarningsList} warnings=${res.warnings} />
      <${DriftTable} drift=${res.drift} />
      ${st.error ? html`<div class="banner banner--red import-status" role="alert"><${UiIcon} name="warning" size=${16} />Импорт не выполнен: ${st.error}</div>` : null}
      <div class="import-actions">
        <button type="button" class="btn btn--danger" data-action="import-run" disabled=${st.phase === 'importing'}
          onClick=${() => setSt({ ...st, phase: 'confirm' })}>
          ${st.phase === 'importing' ? html`<span class="spinner" aria-hidden="true"></span>Загружаем…` : 'Заменить все данные…'}</button>
        <button type="button" class="btn btn--ghost" onClick=${reset} disabled=${st.phase === 'importing'}>Отмена</button>
      </div>
    </div>` : null}
    ${st.phase === 'confirm' ? html`<${ImportConfirm} fileName=${st.file.name} summary=${s} current=${tasksCount}
      onConfirm=${run} onCancel=${() => setSt({ ...st, phase: 'preview' })} />` : null}
    ${st.phase === 'done' ? html`<div class="banner banner--green import-status import-done" role="status">
      <${UiIcon} name="check" size=${16} />Данные заменены: ${pluralize(Number(s.tasks) || 0, ['задача', 'задачи', 'задач'])}. У всех участников трекер обновится автоматически.
      <button type="button" class="btn btn--sm" onClick=${() => navigate('#/backlog')}>Открыть задачи</button></div>` : null}
  </div>`;
}

function DataSection() {
  const me = useMe();
  const isAdmin = !!(me && me.is_admin);
  return html`<${Section} id="data" title="Данные">
    <${Row} label="Скачать Excel" stack desc="Все задачи в формате исходной таблицы: «Бэклог», личные листы, статистика и справочники.">
      <a class="btn" href=${actions.exportUrl({ archived: true })} download="" data-export="archived"><${UiIcon} name="download" size=${16} />С архивом</a>
      <a class="btn" href=${actions.exportUrl({ archived: false })} download="" data-export="active"><${UiIcon} name="download" size=${16} />Без архива</a>
    </${Row}>
    ${isAdmin ? html`<${ImportBlock} />` : html`<${Row} label="Импорт из Google Sheets / Excel"
      desc="Загрузить таблицу и заменить все данные могут только администраторы." class="import-locked">
      <span class="muted import-lock"><${UiIcon} name="lock" size=${16} />Только для администраторов</span></${Row}>`}
  </${Section}>`;
}

// ─── О приложении ────────────────────────────────────────────────────────────

function isStandalone() {
  try {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  } catch (e) { return false; }
}

function AboutSection() {
  const conn = useConn();
  const version = useStore((s) => s.version, Object.is);
  const { text } = connectionText(conn);
  const secure = typeof window === 'undefined' || window.isSecureContext;
  const standalone = typeof window !== 'undefined' && isStandalone();
  const appUrl = typeof location !== 'undefined' ? location.origin + location.pathname : '';
  const discard = async () => {
    const ok = await confirmAction({
      title: 'Удалить неотправленные изменения?', confirmLabel: 'Удалить', icon: '🗑️',
      text: `${pendingText(conn.pending)}. Они будут удалены с этого устройства и не попадут на сервер.`,
    });
    if (ok) actions.discardPending();
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(appUrl); actions.toast('Адрес скопирован', { kind: 'success', timeout: 2500 }); } catch (e) { actions.toast('Не удалось скопировать адрес', { kind: 'error' }); }
  };
  return html`<${Section} id="about" title="О приложении">
    <div class="about-head"><span class="about-logo emoji" aria-hidden="true">📋</span>
      <div><div class="about-name">КЧ Трекер <span class="about-version" data-version>${version || ''}</span></div>
        <div class="setting-desc">Трекер задач команды КЧ: одна база задач, личные страницы, изменения — у всех сразу.</div></div></div>
    <div class="props about-props">
      <div class="prop-row"><div class="prop-label"><${UiIcon} name="cloud" size=${16} /><span>Соединение</span></div>
        <div class="prop-value" data-about="conn">${text} · ${conn.mode === 'polling' ? 'режим опроса (каждые 3 с)' : 'поток событий (SSE)'}
          ${conn.status !== 'online' ? html` <button type="button" class="btn btn--sm" onClick=${() => retryNow()}>Повторить</button>` : null}</div></div>
      <div class="prop-row"><div class="prop-label"><${UiIcon} name="hash" size=${16} /><span>Номер события</span></div>
        <div class="prop-value" data-about="seq">№ ${conn.lastSeq}</div></div>
      <div class="prop-row"><div class="prop-label"><${UiIcon} name="upload" size=${16} /><span>Ждут отправки</span></div>
        <div class="prop-value" data-about="pending">${conn.pending ? pendingText(conn.pending) : 'нет — всё сохранено'}
          ${conn.pending ? html` <button type="button" class="btn btn--sm" onClick=${() => retryNow()}>Отправить сейчас</button>
            <button type="button" class="btn btn--sm btn--danger" onClick=${discard}>Удалить…</button>` : null}</div></div>
      <div class="prop-row"><div class="prop-label"><${UiIcon} name="monitor" size=${16} /><span>Клиент</span></div>
        <div class="prop-value"><code class="about-code">${sync.clientId || '—'}</code></div></div>
    </div>
    <h3 class="settings-subtitle">Установить на телефон</h3>
    ${standalone ? html`<div class="banner banner--green"><${UiIcon} name="check" size=${16} />Трекер уже открыт как приложение.</div>` : null}
    ${!secure ? html`<div class="banner banner--orange"><${UiIcon} name="warning" size=${16} />Сейчас трекер открыт без HTTPS — установка на телефон работает только по HTTPS.</div>` : null}
    <div class="install-grid">
      <div class="install-card"><div class="install-title"><span class="emoji" aria-hidden="true">🍏</span>iPhone и iPad · Safari</div>
        <ol class="install-steps"><li>Откройте трекер в Safari.</li><li>Нажмите «Поделиться» <span class="install-icon" aria-hidden="true">⬆︎</span> внизу экрана.</li>
          <li>Выберите «На экран Домой» → «Добавить».</li></ol></div>
      <div class="install-card"><div class="install-title"><span class="emoji" aria-hidden="true">🤖</span>Android · Chrome</div>
        <ol class="install-steps"><li>Откройте трекер в Chrome.</li><li>Нажмите меню ⋮ справа вверху.</li>
          <li>Выберите «Установить приложение» (или «Добавить на гл. экран»).</li></ol></div>
    </div>
    <p class="install-note">Нужно: трекер открыт по <b>HTTPS</b> на внутреннем сервере, а на телефоне включён <b>корпоративный VPN</b>.
      Адрес: <code class="about-code">${appUrl}</code> <button type="button" class="btn btn--ghost btn--sm" onClick=${copy}><${UiIcon} name="copy" size=${14} />Копировать</button></p>
  </${Section}>`;
}

// ─── view ────────────────────────────────────────────────────────────────────

function SectionBody({ id, route }) {
  switch (id) {
    case 'profile': return html`<${ProfileSection} />`;
    case 'appearance': return html`<${AppearanceSection} />`;
    case 'dicts': return html`<${DictsSection} route=${route} />`;
    case 'data': return html`<${DataSection} />`;
    case 'about': return html`<${AboutSection} />`;
    default: return null;
  }
}

/** Phones: which stacked section is being read (the last one whose top passed the upper part of the screen). */
function useSpy(enabled) {
  const [cur, setCur] = useState(null);
  useEffect(() => {
    const root = enabled ? document.getElementById('main-scroll') : null;
    if (!root) return undefined;
    let raf = 0;
    const calc = () => {
      raf = 0;
      const els = [...root.querySelectorAll('.settings-section[data-section]')];
      if (!els.length) return;
      const top = root.getBoundingClientRect().top;
      const nav = root.querySelector('.settings-nav');
      const line = top + (nav ? nav.offsetHeight : 0) + 72;
      let id = els[0].dataset.section;
      for (const el of els) if (el.getBoundingClientRect().top <= line) id = el.dataset.section;
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2) id = els[els.length - 1].dataset.section;
      setCur(id);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(calc); };
    root.addEventListener('scroll', onScroll, { passive: true });
    calc();
    return () => { root.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [enabled]);
  return [cur, setCur];
}

export default function View({ route }) {
  const mobile = useIsMobile();
  const section = sectionOf(route && route.params ? route.params.section : null);
  const [spy, setSpy] = useSpy(mobile);
  const current = mobile ? (spy || route.params.section || 'profile') : section;
  const navRef = useRef(null);

  // phones: a deep link (#/settings/data) scrolls to that section (after the App's scroll reset)
  useEffect(() => {
    if (!mobile || !route.params.section) return undefined;
    const t = setTimeout(() => {
      const el = document.getElementById('settings-' + sectionOf(route.params.section));
      const root = document.getElementById('main-scroll');
      const nav = navRef.current;
      if (el && root) root.scrollTop = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - (nav ? nav.offsetHeight : 0) - 8;
    }, 60);
    return () => clearTimeout(t);
  }, [mobile]);
  useEffect(() => {
    // keep the current chip visible in the strip — scroll the strip only (scrollIntoView would also move the page)
    const nav = navRef.current;
    if (!mobile || !nav) return;
    const a = nav.querySelector('.is-selected');
    if (!a) return;
    const nr = nav.getBoundingClientRect();
    const ar = a.getBoundingClientRect();
    if (ar.left < nr.left || ar.right > nr.right) nav.scrollLeft += ar.left - nr.left - 16;
  }, [current, mobile]);

  const jump = (e, id) => {
    if (!mobile) return;
    e.preventDefault();
    const el = document.getElementById('settings-' + id);
    const root = document.getElementById('main-scroll');
    const nav = navRef.current;
    if (el && root) {
      const y = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - (nav ? nav.offsetHeight : 0) - 8;
      root.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
    setTimeout(() => setSpy(id), 0);
  };
  return html`<div class="settings" data-layout=${mobile ? 'mobile' : 'desktop'} data-section=${mobile ? undefined : section}>
    <h1 class="sr-only">Настройки</h1>
    <nav class="settings-nav" aria-label="Разделы настроек" ref=${navRef}>
      <div class="sidebar-section-label">Настройки</div>
      ${SETTINGS_SECTIONS.map((s) => html`<a key=${s.id} class=${'sidebar-row' + (current === s.id ? ' is-selected' : '')}
        href=${hrefFor('settings', { section: s.id })} data-section-link=${s.id} aria-current=${current === s.id ? (mobile ? 'true' : 'page') : undefined}
        onClick=${(e) => jump(e, s.id)}>
        <span class="sidebar-icon" aria-hidden="true"><${UiIcon} name=${s.icon} size=${18} /></span><span class="sidebar-label">${s.label}</span></a>`)}
    </nav>
    <div class="settings-content">
      ${mobile ? SETTINGS_SECTIONS.map((s) => html`<${SectionBody} key=${s.id} id=${s.id} route=${route} />`)
        : html`<${SectionBody} id=${section} route=${route} />`}
    </div>
  </div>`;
}
