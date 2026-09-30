/**
 * page.js — a Notion page: optional cover, big emoji icon, 40 px title, muted description, body
 * (NOTION.md §2 PAGE BODY; app.css .page*). Also the per-page «Шрифт» setting (topbar page menu).
 *
 *   import { Page, Callout, usePageFont, setPageFont, getPageFont, pageKeyOf } from '../components/page.js';
 *
 *   Page({
 *     icon,                emoji ('✅', '💗') — big 78 px icon; on database pages (db) shown inline before the title
 *     title, description,  strings or nodes
 *     cover = false,       true → var(--cover) of the enclosing era scope (person pages: App puts data-era on .main);
 *                          an era id ('lover') → that era's cover; 'default' → neutral cover
 *     eraPicker = false,   «Сменить обложку» + «Эпоха: Lover» buttons on the cover → EraPicker for MY era
 *                          (use on my own person page); hovering a cover previews it
 *     era = null,          era id shown on the «Эпоха: …» button / selected in the picker
 *     coverActions = null, extra nodes in the cover action group
 *     db = false,          database page: full width, compact header (32 px title, inline icon)
 *     full = null,         full width (null → db pages always, other pages follow ui.fullWidth); alias: fullWidth
 *     fill = false,        .page--fill (height = the scroller; with DatabaseBlock fill the table scrolls inside)
 *     font = null,         'default'|'serif'|'mono' — forces a font; otherwise the per-page «Шрифт» choice
 *     accent = false,      era accent bar under the title (person pages)
 *     theme = null,        'light' | 'dark' → the page (cover + body) renders in that scheme via ThemeScope
 *                          (person routes need nothing: the App puts the person's era/scheme on .main)
 *     controls = null,     hover controls above the title (Notion «Add icon / Add cover» row)
 *     pageKey = route.path key for the per-page font
 *     class, children      children go into .page-body (db pages: directly after the header)
 *   })
 *   Callout({icon='💡', color=null (Notion color name), children})   .callout block
 *   usePageFont(key) → [font, setFont] ; getPageFont(key) ; setPageFont(key, font)   (localStorage 'kch_page_fonts')
 *   pageKeyOf(route) → '/backlog' | '/people/Аида' | …  (the key the topbar menu uses)
 */
import { html, useState, useEffect, useRef, Fragment } from '../lib/h.js';
import { useUi, useMe } from '../core/store.js';
import { useRoute } from '../core/router.js';
import * as actions from '../core/actions.js';
import { pageFontClass, eraStyle } from '../core/notion.js';
import { EraPicker } from './era-picker.js';
import { ThemeScope } from './theme.js';

// ─── per-page font (Notion «Шрифт: По умолчанию / С засечками / Моно») ───────

const FONT_KEY = 'kch_page_fonts';
const FONTS = ['default', 'serif', 'mono'];
let fonts = null;
const fontSubs = new Set();

function loadFonts() {
  if (fonts) return fonts;
  fonts = {};
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(FONT_KEY) : null;
    const o = raw ? JSON.parse(raw) : null;
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (FONTS.includes(v)) fonts[k] = v;
  } catch (e) { /* ignore */ }
  return fonts;
}

export function getPageFont(key) { return loadFonts()[key] || null; }

export function setPageFont(key, font) {
  const f = { ...loadFonts() };
  if (!font || font === 'default') delete f[key]; else if (FONTS.includes(font)) f[key] = font;
  fonts = f;
  try { localStorage.setItem(FONT_KEY, JSON.stringify(f)); } catch (e) { /* ignore */ }
  for (const fn of [...fontSubs]) fn();
}

export function usePageFont(key) {
  const [, force] = useState(0);
  useEffect(() => {
    const on = () => force((n) => n + 1);
    fontSubs.add(on);
    return () => fontSubs.delete(on);
  }, []);
  return [getPageFont(key), (font) => setPageFont(key, font)];
}

export function pageKeyOf(route) {
  if (!route) return '/';
  if (route.alias === 'me' && route.params && route.params.name) return '/people/' + route.params.name;
  if (route.name === 'person') return '/people/' + ((route.params && route.params.name) || '');
  return route.path || '/' + route.name;
}

// ─── blocks ──────────────────────────────────────────────────────────────────

export function Callout({ icon = '💡', color = null, children, class: cls }) {
  return html`<div class=${['callout', color && 'callout--' + color, cls].filter(Boolean).join(' ')}>
    ${icon ? html`<div class="callout-icon emoji" aria-hidden="true">${icon}</div>` : null}
    <div class="callout-body">${children}</div></div>`;
}

// ─── page ────────────────────────────────────────────────────────────────────

export function Page({
  icon = null, title = '', description = null, cover = false, eraPicker = false, era = null, coverActions = null,
  db = false, full = null, fullWidth = null, fill = false, font = null, accent = false, controls = null, pageKey = null,
  theme = null, class: cls, children,
}) {
  const ui = useUi();
  const route = useRoute();
  const me = useMe();
  const key = pageKey || pageKeyOf(route);
  const [pageFont] = usePageFont(key);
  const [preview, setPreview] = useState(null);
  const [picker, setPicker] = useState(false);
  const pickBtn = useRef(null);
  const forced = full != null ? full : fullWidth;
  const isFull = forced != null ? forced : (db || ui.fullWidth);
  const fontCls = pageFontClass(font || pageFont);
  const coverStyle = preview ? { '--cover': `var(--cover-${preview})` }
    : (typeof cover === 'string' ? { '--cover': `var(--cover-${cover})` } : null);
  const shownEra = era || (me && eraPicker ? me.era : null);
  const eraName = shownEra ? eraStyle(shownEra).label : '';
  const pageCls = ['page', isFull && 'page--full', db && 'page--db', fill && 'page--fill', fontCls, cls].filter(Boolean).join(' ');
  const Wrap = theme ? ThemeScope : Fragment;
  const wrapProps = theme ? { scheme: theme, class: 'page-scope' } : {};
  return html`<${Wrap} ...${wrapProps}>
    ${cover ? html`<div class="page-cover" style=${coverStyle} data-preview=${preview || undefined}>
      ${eraPicker || coverActions ? html`<div class=${'page-cover-actions' + (picker ? ' is-visible' : '')}>
        ${eraPicker ? html`<button type="button" class="page-cover-btn" ref=${pickBtn} aria-haspopup="dialog" aria-expanded=${picker ? 'true' : 'false'}
          onClick=${() => setPicker(!picker)}>Сменить обложку</button>
          <button type="button" class="page-cover-btn" onClick=${() => setPicker(true)} title="Эпоха задаёт обложку, иконку, шрифт и цвет вашей страницы">Эпоха: ${eraName}</button>` : null}
        ${coverActions}
      </div>` : null}
      ${picker ? html`<${EraPicker} anchor=${pickBtn} value=${shownEra} onPreview=${setPreview}
        onSelect=${(id) => actions.setMyEra(id)} onClose=${() => setPicker(false)} />` : null}
    </div>` : null}
    <div class=${pageCls}>
      <div class="page-header">
        ${!db && icon ? html`<div class="page-icon emoji" aria-hidden="true">${preview ? eraStyle(preview).icon : icon}</div>` : null}
        ${controls ? html`<div class="page-controls">${controls}</div>` : null}
        <h1 class=${['page-title', db && 'page-title--db', accent && 'page-title--accent'].filter(Boolean).join(' ')}>
          ${db && icon ? html`<span class="page-icon--inline emoji" aria-hidden="true">${icon}</span>` : null}${title}</h1>
        ${description ? html`<p class="page-desc">${description}</p>` : null}
      </div>
      ${db ? children : html`<div class="page-body">${children}</div>`}
    </div>
  </${Wrap}>`;
}
