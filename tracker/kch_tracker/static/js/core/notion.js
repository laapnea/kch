/**
 * notion.js — PURE helpers for the Notion look (NOTION.md §4, §5). No DOM, no preact.
 * Tested by tests/js/notion.test.mjs; the CSS side lives in css/themes.css (tokens) and css/app.css.
 *
 * ── Public API ──────────────────────────────────────────────────────────────────────────────
 *   NOTION_COLOR_NAMES  ['default','gray','brown','orange','yellow','green','blue','purple','pink','red']
 *   NOTION_COLORS       ordered [{name, label (RU, Notion «Цвета» list), light:{bg,fg,text,block}, dark:{bg,fg,text,block}}]
 *                       bg/fg = select-tag colors, text = text color, block = block background (all #RRGGBB;
 *                       translucent spec values are pre-composited: light over #FFFFFF, dark over the tag bg)
 *   isNotionColor(name) → boolean
 *   notionColor(name)   → the NOTION_COLORS entry or null
 *   notionColorName(hexOrName) → nearest Notion color name for ANY color (dict items store a hex, e.g. #C9DAF8):
 *                         1) a Notion color name passes through; 2) exact match with any Notion hex;
 *                         3) null/invalid → 'default'; low chroma → 'gray' ('default' when near-white);
 *                         4) otherwise by hue (+ brown = orange/red hue with low saturation or darkness).
 *                         Accepts #RGB, #RRGGBB, #RRGGBBAA, rgb()/rgba() (alpha composited over white).
 *   notionColorHex(name)→ LIGHT tag bg hex to STORE in dicts (Excel export fill), e.g. 'green' → '#DBEDDB'; unknown → null
 *   tagClass(hex)       → 'tag tag--<name>'           (render dict values: <span class=${tagClass(item.color)}>)
 *   tagColorClass(hex)  → 'tag--<name>'
 *   avatarClass(name)   → 'avatar avatar--<name>'     (name = a Notion color name, e.g. an era accent)
 *   ERA_STYLES          {eraId: {id, cover:'--cover-<id>' (CSS custom property on :root), icon (emoji), font:'default'|'serif'|'mono',
 *                        accent:<Notion color name>, scheme:'light'|'dark', name (album, = eras.js), label (display:
 *                        'Debut' for the self-titled debut), short (tiles: 'TTPD', 'Showgirl'), year}}   — one per eras.js ERA_IDS
 *                        NOTE: '1989' is an integer-like key, so Object.keys(ERA_STYLES) lists it first — iterate
 *                        ERA_STYLE_LIST (or eras.js ERA_IDS) when order matters (cover picker).
 *   ERA_STYLE_LIST      ERA_STYLES values in ERA_IDS order
 *   DEFAULT_PAGE_STYLE  the neutral style (no era): cover '--cover-default', icon '📄', font 'default', accent 'default', scheme 'light'
 *   eraStyle(eraId)     → ERA_STYLES[eraId] || DEFAULT_PAGE_STYLE (never null)
 *   personStyle(person, dicts) → eraStyle(eraFor(person, dicts))   (person = dict item or name string)
 *   eraPageAttrs(eraId) → {'data-era': id, 'data-theme': 'dark' | undefined}   spread on the person-page root element
 *                         (dark eras also set data-theme="dark", see css/themes.css header)
 *   pageFontClass(font) → '' | 'page--serif' | 'page--mono'   (per-page «Шрифт» setting, like Notion)
 *   initials(name)      → 'А' / 'АБ' — avatar letters (first letters of up to 2 words, uppercased)
 */
import { ERA_IDS, ERAS, eraFor } from './eras.js';

export const NOTION_COLOR_NAMES = Object.freeze([
  'default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red',
]);

const RAW = [
  // name,     label,           light: bg,   fg,        text,      block        dark: bg,  fg,        text,      block
  ['default', 'По умолчанию', ['#F1F1EF', '#32302C', '#37352F', '#F1F1EF'], ['#373737', '#D9D9D9', '#D4D4D4', '#252525']],
  ['gray', 'Серый', ['#E3E2E0', '#32302C', '#9B9A97', '#F1F1EF'], ['#5A5A5A', '#FFFFFF', '#979A9B', '#2F2F2F']],
  ['brown', 'Коричневый', ['#EEE0DA', '#442A1E', '#9F6B53', '#F4EEEE'], ['#603B2C', '#FFFFFF', '#BA856F', '#4A3228']],
  ['orange', 'Оранжевый', ['#FADEC9', '#49290E', '#D9730D', '#FBECDD'], ['#854C1D', '#FFFFFF', '#FFA344', '#5C3B23']],
  ['yellow', 'Жёлтый', ['#FDECC8', '#402C1B', '#CB912F', '#FBF3DB'], ['#89632A', '#FFFFFF', '#FFDC49', '#564328']],
  ['green', 'Зелёный', ['#DBEDDB', '#1C3829', '#0F7B6C', '#EDF3EC'], ['#2B593F', '#FFFFFF', '#4DAB9A', '#243D30']],
  ['blue', 'Синий', ['#D3E5EF', '#183347', '#0B6E99', '#E7F3F8'], ['#28456C', '#FFFFFF', '#529CCA', '#143A4E']],
  ['purple', 'Фиолетовый', ['#E8DEEE', '#412454', '#9065B0', '#F6F3F9'], ['#492F64', '#FFFFFF', '#9A6DD7', '#3C2D49']],
  ['pink', 'Розовый', ['#F5E0E9', '#4C2337', '#C14C8A', '#FAF1F5'], ['#69314C', '#FFFFFF', '#E255A1', '#4E2C3C']],
  ['red', 'Красный', ['#FFE2DD', '#5D1715', '#E03E3E', '#FDEBEC'], ['#6E3630', '#FFFFFF', '#FF7369', '#522E2A']],
];

const pack = ([bg, fg, text, block]) => Object.freeze({ bg, fg, text, block });

export const NOTION_COLORS = Object.freeze(RAW.map(([name, label, light, dark]) => Object.freeze({
  name, label, light: pack(light), dark: pack(dark),
})));

const BY_NAME = new Map(NOTION_COLORS.map((c) => [c.name, c]));

export function isNotionColor(name) {
  return typeof name === 'string' && BY_NAME.has(name);
}

export function notionColor(name) {
  return BY_NAME.get(name) || null;
}

// Exact hex → name. Order matters for shared hexes (#F1F1EF is both the default tag bg and the
// gray block bg): tag bg colors first, then text, then blocks; light before dark.
const EXACT = new Map();
for (const key of ['bg', 'fg', 'text', 'block']) {
  for (const scheme of ['light', 'dark']) {
    for (const c of NOTION_COLORS) {
      if (key === 'fg') continue; // fg colors are near-black/white — ambiguous, never used as dict colors
      const hex = c[scheme][key].toUpperCase();
      if (!EXACT.has(hex)) EXACT.set(hex, c.name);
    }
  }
}
// Spec value of the default tag bg, composited with rounding the other way.
EXACT.set('#F1F1F0', 'default');

/** Parse a CSS color (hex / rgb[a]) to {r,g,b} 0..255; alpha is composited over white. null if invalid. */
function parseColor(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  let m = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return overWhite(r, g, b, a);
  }
  m = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(s);
  if (m) {
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]);
    if ([r, g, b, a].some((x) => !Number.isFinite(x))) return null;
    return overWhite(Math.min(255, r), Math.min(255, g), Math.min(255, b), Math.max(0, Math.min(1, a)));
  }
  return null;
}

function overWhite(r, g, b, a) {
  const f = (c) => Math.round(c * a + 255 * (1 - a));
  return { r: f(r), g: f(g), b: f(b) };
}

function toHex({ r, g, b }) {
  return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** HSL (h 0..360, s 0..1, l 0..1) + chroma (0..1). */
function hsl({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const c = max - min;
  const l = (max + min) / 2;
  let h = 0;
  if (c > 0) {
    if (max === R) h = 60 * (((G - B) / c) % 6);
    else if (max === G) h = 60 * ((B - R) / c + 2);
    else h = 60 * ((R - G) / c + 4);
  }
  if (h < 0) h += 360;
  const s = c === 0 ? 0 : c / (1 - Math.abs(2 * l - 1));
  return { h, s, l, c };
}

/**
 * Nearest Notion color name for any hex (see the module header for the rules).
 * Hue bins follow the Notion palette: red <13 | ≥345, orange 13–40, yellow 40–65, green 65–178,
 * blue 178–250, purple 250–290, pink 290–345. Brown = hue 10–50 with low saturation (< .45) or dark (l < .33).
 */
export function notionColorName(input) {
  if (input == null || input === '') return 'default';
  if (isNotionColor(input)) return input;
  const rgb = parseColor(String(input));
  if (!rgb) return 'default';
  const exact = EXACT.get(toHex(rgb));
  if (exact) return exact;
  const { h, s, l, c } = hsl(rgb);
  if (c < 0.06) return l >= 0.96 ? 'default' : 'gray';
  if (h >= 10 && h < 50 && (s < 0.45 || l < 0.33)) return 'brown';
  if (h < 13 || h >= 345) return 'red';
  if (h < 40) return 'orange';
  if (h < 65) return 'yellow';
  if (h < 178) return 'green';
  if (h < 250) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

/** LIGHT tag bg hex of a Notion color name (what the settings color picker stores in dicts). */
export function notionColorHex(name) {
  const c = BY_NAME.get(name);
  return c ? c.light.bg : null;
}

export function tagColorClass(hex) {
  return 'tag--' + notionColorName(hex);
}

export function tagClass(hex) {
  return 'tag ' + tagColorClass(hex);
}

export function avatarClass(colorName) {
  return 'avatar avatar--' + (isNotionColor(colorName) ? colorName : 'default');
}

// ── Era page styles (NOTION.md §5) ──────────────────────────────────────────────────────────
const STYLE_ROWS = {
  //            icon   font       accent    scheme
  debut: ['🤠', 'default', 'green', 'light'],
  fearless: ['✨', 'serif', 'yellow', 'light'],
  speaknow: ['💜', 'default', 'purple', 'light'],
  red: ['🧣', 'default', 'red', 'light'],
  1989: ['🕊️', 'default', 'blue', 'light'],
  reputation: ['🐍', 'serif', 'gray', 'dark'],
  lover: ['💗', 'default', 'pink', 'light'],
  folklore: ['🌲', 'serif', 'gray', 'light'],
  evermore: ['🍂', 'serif', 'brown', 'light'],
  midnights: ['🌙', 'default', 'purple', 'dark'],
  ttpd: ['🖋️', 'mono', 'default', 'light'],
  showgirl: ['🧡', 'default', 'orange', 'light'],
};

const ERA_META = new Map(ERAS.map((e) => [e.id, e]));

/**
 * Display names. `name` stays the album title from eras.js; `label` is what the UI prints (the debut
 * album is self-titled — «Taylor Swift» next to a person's name reads like that person's name), `short`
 * fits a cover-picker tile (the full name goes to title=).
 */
const LABELS = { debut: ['Debut', 'Debut'], ttpd: [null, 'TTPD'], showgirl: [null, 'Showgirl'] };

export const ERA_STYLES = Object.freeze(Object.fromEntries(ERA_IDS.map((id) => {
  const [icon, font, accent, scheme] = STYLE_ROWS[id];
  const meta = ERA_META.get(id) || {};
  const name = meta.name || id;
  const [label, short] = LABELS[id] || [];
  return [id, Object.freeze({
    id, cover: '--cover-' + id, icon, font, accent, scheme,
    name, label: label || name, short: short || label || name, year: meta.year || null,
  })];
})));

export const ERA_STYLE_LIST = Object.freeze(ERA_IDS.map((id) => ERA_STYLES[id]));

export const DEFAULT_PAGE_STYLE = Object.freeze({
  id: null, cover: '--cover-default', icon: '📄', font: 'default', accent: 'default', scheme: 'light',
  name: '', label: '', short: '', year: null,
});

export function eraStyle(eraId) {
  return (typeof eraId === 'string' && Object.prototype.hasOwnProperty.call(ERA_STYLES, eraId))
    ? ERA_STYLES[eraId] : DEFAULT_PAGE_STYLE;
}

export function personStyle(person, dicts) {
  return eraStyle(eraFor(person, dicts));
}

export function eraPageAttrs(eraId) {
  const st = eraStyle(eraId);
  if (!st.id) return {};
  return { 'data-era': st.id, 'data-theme': st.scheme === 'dark' ? 'dark' : undefined };
}

export function pageFontClass(font) {
  if (font === 'serif') return 'page--serif';
  if (font === 'mono') return 'page--mono';
  return '';
}

export function initials(name) {
  const words = String(name || '').trim().split(/[\s._-]+/).filter(Boolean);
  if (!words.length) return '?';
  return words.slice(0, 2).map((w) => Array.from(w)[0]).join('').toUpperCase();
}
