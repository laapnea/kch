/**
 * theme.js — color scheme + era page styles (NOTION.md §4–§5; tokens in css/themes.css).
 *
 *   import { ThemeScope, scopeAttrs, useEraOf, usePersonStyle, useMediaQuery, useIsMobile,
 *            installDocumentTheme, MOBILE_QUERY } from '../components/theme.js';
 *
 *   ThemeScope({era, scheme, as='div', class/className, style, children, ...attrs})
 *       Renders `as` with data-era (+ data-theme="dark" for dark eras, or `scheme` if given) so the
 *       whole subtree uses that person's cover / page font / accent and scheme — e.g. a dark-era
 *       (reputation, midnights) page renders dark inside a light app. era = era id or null (neutral).
 *       scheme: 'light' | 'dark' | undefined (undefined = the era's own scheme / inherit).
 *   scopeAttrs(era, scheme) → {'data-era', 'data-theme'} (what ThemeScope spreads; App uses it on .main)
 *   useEraOf(name)        → era id of a person (me: my optimistic me.era; others: dicts.person extra.era / default)
 *   usePersonStyle(name)  → notion.js ERA_STYLES entry {id, icon, accent, font, scheme, cover, name, year}
 *   useMediaQuery(query)  → boolean (live);  useIsMobile() → matches MOBILE_QUERY '(max-width: 899px)'
 *   installDocumentTheme() — keeps <html data-theme>, <html data-user-era>, color-scheme and
 *       <meta name="theme-color"> in sync with store.ui + me.era + the OS (called once by main.js).
 *       NOTE: the user's era is NOT put on <html data-era> — that would restyle the whole app (page font,
 *       link accents); only person pages / ThemeScope subtrees carry data-era.
 */
import { h, useState, useEffect } from '../lib/h.js';
import { store, useDicts, useMe, resolveTheme, systemPrefersDark } from '../core/store.js';
import { eraFor } from '../core/eras.js';
import { eraStyle, eraPageAttrs } from '../core/notion.js';

export const MOBILE_QUERY = '(max-width: 899px)';
const THEME_COLORS = { light: '#FFFFFF', dark: '#191919' };
export const RESOLVED_THEME_KEY = 'kch_theme_resolved';

export function scopeAttrs(era, scheme) {
  const attrs = era ? { ...eraPageAttrs(era) } : {};
  if (scheme === 'light' || scheme === 'dark') attrs['data-theme'] = scheme;
  for (const k of Object.keys(attrs)) if (attrs[k] === undefined) delete attrs[k];
  return attrs;
}

export function ThemeScope({ era = null, scheme, as = 'div', class: cls, className, style, children, ...rest }) {
  const attrs = scopeAttrs(era, scheme);
  return h(as, { ...rest, ...attrs, class: [cls, className].filter(Boolean).join(' ') || undefined, style }, children);
}

export function useEraOf(name) {
  const dicts = useDicts();
  const me = useMe();
  if (!name) return null;
  if (me && me.name === name && me.era) return me.era;
  return eraFor(name, dicts);
}

export function usePersonStyle(name) {
  return eraStyle(useEraOf(name));
}

export function useMediaQuery(query) {
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false);
  const [m, setM] = useState(get);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia(query);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return m;
}

export function useIsMobile() {
  return useMediaQuery(MOBILE_QUERY);
}

// ─── <html> theme ────────────────────────────────────────────────────────────

let installed = false;
let lastTheme = null;
let lastEra;

function applyDocumentTheme() {
  const s = store.getState();
  const era = s.me && s.me.era ? s.me.era : null;
  const theme = resolveTheme(s.ui, era, systemPrefersDark());
  const root = document.documentElement;
  if (theme !== lastTheme) {
    lastTheme = theme;
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.append(meta);
    }
    meta.setAttribute('content', THEME_COLORS[theme]);
    try { localStorage.setItem(RESOLVED_THEME_KEY, theme); } catch (e) { /* private mode */ }
  }
  if (era !== lastEra) {
    lastEra = era;
    if (era) root.setAttribute('data-user-era', era); else root.removeAttribute('data-user-era');
  }
}

export function installDocumentTheme() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  applyDocumentTheme();
  store.subscribe((s, prev) => { if (s.ui !== prev.ui || s.me !== prev.me) applyDocumentTheme(); });
  if (typeof window.matchMedia === 'function') {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyDocumentTheme);
  }
}

/** Current effective scheme of <html> (after installDocumentTheme). */
export function documentTheme() { return lastTheme; }
