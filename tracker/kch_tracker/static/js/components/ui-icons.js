/**
 * ui-icons.js — thin line icons in the Notion spirit (1.5 px stroke on a 20×20 grid, round caps).
 * All glyphs are original drawings made for this project (no third-party path data).
 *
 *   import { UiIcon, UI_ICON_NAMES, uiIconMarkup } from '../components/ui-icons.js';
 *   html`<${UiIcon} name="search" />`                    decorative (aria-hidden), 16 px
 *   html`<${UiIcon} name="table" size=${18} title="Таблица" />`   labelled (role="img" + <title>)
 *   props: name, size=16, title?, class? / className?, style?, strokeWidth=1.5
 *   Unknown names render an empty 20×20 box (never throws).
 *   uiIconMarkup(name, {size, title, className}) → the same SVG as an HTML string (static pages, tests).
 *
 * The SVG uses stroke="currentColor", so color follows CSS `color` (app.css: .ui-icon is --text-muted
 * inside .icon-btn/.menu-icon/.sidebar-icon etc.). At 16 px the 20-grid stroke renders ≈1.2 px, at 20 px
 * exactly 1.5 px — the delicate weight Notion's UI icons have.
 *
 * Names (aliases in brackets): search, inbox [updates], bell, settings, home, page, compose, menu,
 * chevron-right, chevron-down, chevron-left, chevron-up, double-chevron-left [collapse, chevrons-left],
 * double-chevron-right [chevrons-right], triangle-right, triangle-down, plus, minus, more-horizontal [more],
 * more-vertical, filter, sort, table, board, timeline, chart, gallery, people, user, calendar, text, title,
 * select, status, checkbox, link, clock, hash, tag, flag, comment, arrow-up-right, expand, peek, close,
 * trash, archive, restore, copy, download, upload, sun, moon, monitor, cloud, cloud-off, refresh,
 * drag-handle [drag], external, check, warning, info, eye, history, sparkles, edit, undo, logout, lock,
 * arrow-left, arrow-right, arrow-up, arrow-down.
 */
import { html } from '../lib/h.js';

// ── tiny geometry helpers (pure; run once at module load) ───────────────────────────────────
const f = (n) => String(Math.round(n * 100) / 100);
const rect = (x, y, w, h, r) => `M${f(x + r)} ${f(y)}h${f(w - 2 * r)}a${f(r)} ${f(r)} 0 0 1 ${f(r)} ${f(r)}v${f(h - 2 * r)}`
  + `a${f(r)} ${f(r)} 0 0 1-${f(r)} ${f(r)}h-${f(w - 2 * r)}a${f(r)} ${f(r)} 0 0 1-${f(r)}-${f(r)}v-${f(h - 2 * r)}`
  + `a${f(r)} ${f(r)} 0 0 1 ${f(r)}-${f(r)}Z`;
const circle = (cx, cy, r) => `M${f(cx - r)} ${f(cy)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0-${f(2 * r)} 0Z`;
const dot = (cx, cy, r = 1.25) => ({ d: circle(cx, cy, r), fill: true });

function gear() {
  const R = 7.4, r = 5.5, teeth = 8, cx = 10, cy = 10;
  const pt = (rad, deg) => {
    const a = (deg - 90) * Math.PI / 180;
    return [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  };
  let d = '';
  for (let i = 0; i < teeth; i++) {
    const t = i * (360 / teeth);
    const p1 = pt(r, t - 15), p2 = pt(R, t - 9), p3 = pt(R, t + 9), p4 = pt(r, t + 15), p5 = pt(r, t + 30);
    d += (i === 0 ? `M${f(p1[0])} ${f(p1[1])}` : '')
      + `L${f(p2[0])} ${f(p2[1])}L${f(p3[0])} ${f(p3[1])}L${f(p4[0])} ${f(p4[1])}`
      + `A${f(r)} ${f(r)} 0 0 1 ${f(p5[0])} ${f(p5[1])}`;
  }
  return d + 'Z ' + circle(cx, cy, 2.4);
}

function sun() {
  let d = circle(10, 10, 3.1);
  for (let i = 0; i < 8; i++) {
    const a = (i * 45) * Math.PI / 180;
    const x1 = 10 + 5.4 * Math.cos(a), y1 = 10 + 5.4 * Math.sin(a);
    const x2 = 10 + 7.3 * Math.cos(a), y2 = 10 + 7.3 * Math.sin(a);
    d += ` M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`;
  }
  return d;
}

/** name → array of shapes: a string = stroked path; {d, fill:true} = filled (and stroked) path. */
const DEFS = {
  search: [circle(8.75, 8.75, 5.25) + ' M12.6 12.6L16.5 16.5'],
  inbox: ['M3 11.25h3.7l1.2 2h4.2l1.2-2H17 M3 11.25V15a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 17 15v-3.75L15 5.05A1.5 1.5 0 0 0 13.57 4H6.43A1.5 1.5 0 0 0 5 5.05Z'],
  bell: ['M5.25 13.5V9.25a4.75 4.75 0 0 1 9.5 0v4.25l1.5 1.75H3.75Z M8.25 17.25a1.9 1.9 0 0 0 3.5 0'],
  settings: [gear()],
  home: ['M3.5 8.9L10 3.5l6.5 5.4v6.6a1.25 1.25 0 0 1-1.25 1.25H12.5v-4.5h-5v4.5H4.75A1.25 1.25 0 0 1 3.5 15.5Z'],
  page: ['M5.5 2.75h5.9l3.85 3.85v9.4a1.25 1.25 0 0 1-1.25 1.25H5.5A1.25 1.25 0 0 1 4.25 16V4A1.25 1.25 0 0 1 5.5 2.75Z M11.25 2.9v3.85h3.85 M7.25 10.25h5.5 M7.25 13.25h5.5'],
  compose: ['M9.5 3.75H5.25a1.5 1.5 0 0 0-1.5 1.5v9.5a1.5 1.5 0 0 0 1.5 1.5h9.5a1.5 1.5 0 0 0 1.5-1.5V10.5 M14.6 3.25l2.15 2.15-6.4 6.4-2.85.7.7-2.85Z'],
  menu: ['M3.5 5.5h13 M3.5 10h13 M3.5 14.5h13'],
  'chevron-right': ['M8 5.25L12.75 10 8 14.75'],
  'chevron-down': ['M5.25 8L10 12.75 14.75 8'],
  'chevron-left': ['M12 5.25L7.25 10 12 14.75'],
  'chevron-up': ['M5.25 12L10 7.25 14.75 12'],
  'double-chevron-left': ['M9.5 5.25L4.75 10l4.75 4.75 M15.25 5.25L10.5 10l4.75 4.75'],
  'double-chevron-right': ['M4.75 5.25L9.5 10l-4.75 4.75 M10.5 5.25L15.25 10l-4.75 4.75'],
  'triangle-right': [{ d: 'M7.5 5.75v8.5L14 10Z', fill: true }],
  'triangle-down': [{ d: 'M5.75 7.5h8.5L10 14Z', fill: true }],
  plus: ['M10 4.25v11.5 M4.25 10h11.5'],
  minus: ['M4.25 10h11.5'],
  'more-horizontal': [dot(4.5, 10, 1.3), dot(10, 10, 1.3), dot(15.5, 10, 1.3)],
  'more-vertical': [dot(10, 4.5, 1.3), dot(10, 10, 1.3), dot(10, 15.5, 1.3)],
  filter: ['M3.5 5.75h13 M5.75 10h8.5 M8 14.25h4'],
  sort: ['M6.25 3.75v12.5 M3.5 6.5l2.75-2.75L9 6.5 M13.75 16.25V3.75 M11 13.5l2.75 2.75 2.75-2.75'],
  table: [rect(3.25, 3.75, 13.5, 12.5, 1.75) + ' M3.25 8h13.5 M8.25 8v8.25'],
  board: [rect(3.25, 3.25, 5.5, 9.5, 1.25), rect(11.25, 3.25, 5.5, 13.5, 1.25)],
  timeline: [rect(3, 3.75, 8, 3.25, 1.25), rect(6.5, 8.4, 10.5, 3.25, 1.25), rect(4.5, 13.05, 6.5, 3.25, 1.25)],
  chart: [rect(3.5, 10.25, 3, 6.25, .75), rect(8.5, 3.5, 3, 13, .75), rect(13.5, 7.25, 3, 9.25, .75)],
  gallery: [rect(3.25, 3.25, 5.75, 5.75, 1.25), rect(11, 3.25, 5.75, 5.75, 1.25), rect(3.25, 11, 5.75, 5.75, 1.25), rect(11, 11, 5.75, 5.75, 1.25)],
  people: [circle(7.5, 7, 2.75) + ' M2.5 16.25c.4-2.6 2.45-4.25 5-4.25s4.6 1.65 5 4.25 M12.75 4.45a2.6 2.6 0 1 1 .5 5.1 M14.4 12.1c1.7.45 2.85 1.85 3.1 4.15'],
  user: [circle(10, 6.75, 3.25) + ' M3.75 17c.5-3.1 3.1-5.25 6.25-5.25s5.75 2.15 6.25 5.25'],
  calendar: [rect(3.25, 4.25, 13.5, 12.5, 2) + ' M3.25 8.25h13.5 M7 2.75v3 M13 2.75v3'],
  text: ['M3.5 5.5h13 M3.5 10h13 M3.5 14.5h8.5'],
  title: ['M2.5 15.75L6.75 4.25l4.25 11.5 M4.1 11.5h5.3', 'M17.25 9.75v6 M17.25 12.9a2.35 2.6 0 1 1-4.7 0a2.35 2.6 0 1 1 4.7 0Z'],
  select: [circle(10, 10, 6.75), dot(10, 10, 2.6)],
  status: [circle(10, 10, 6.75), { d: 'M10 5.5a4.5 4.5 0 0 1 0 9Z', fill: true }],
  checkbox: [rect(3.5, 3.5, 13, 13, 2.5) + ' M7 10.25l2.1 2.1 4-4.5'],
  link: ['M8.6 11.4a3 3 0 0 0 4.24 0l2.65-2.65a3 3 0 0 0-4.24-4.24l-.95.95 M11.4 8.6a3 3 0 0 0-4.24 0l-2.65 2.65a3 3 0 0 0 4.24 4.24l.95-.95'],
  clock: [circle(10, 10, 7) + ' M10 6.25V10l2.75 1.75'],
  hash: ['M8.25 3.5l-1.5 13 M13.25 3.5l-1.5 13 M3.75 7.5h13 M3.25 12.5h13'],
  tag: ['M3.5 4.75v4.4a1.5 1.5 0 0 0 .44 1.06l6.3 6.3a1.5 1.5 0 0 0 2.12 0l4.18-4.18a1.5 1.5 0 0 0 0-2.12l-6.3-6.3A1.5 1.5 0 0 0 9.15 3.5H4.75A1.25 1.25 0 0 0 3.5 4.75Z', dot(7, 7, 1.1)],
  flag: ['M4.75 17V3.75 M4.75 4.4c3.4-1.9 5.6 1.9 10.75 0v7.1c-5.15 1.9-7.35-1.9-10.75 0'],
  comment: ['M4.75 3.75h10.5a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H9.25L5.75 16.5v-2.75h-1a1.5 1.5 0 0 1-1.5-1.5v-7a1.5 1.5 0 0 1 1.5-1.5Z'],
  'arrow-up-right': ['M6 14L14 6 M7.25 6H14v6.75'],
  expand: ['M11.25 3.75h5v5 M16.25 3.75l-5 5 M8.75 16.25h-5v-5 M3.75 16.25l5-5'],
  peek: [rect(2.75, 3.75, 14.5, 12.5, 1.75) + ' M11.25 3.75v12.5'],
  close: ['M5.25 5.25l9.5 9.5 M14.75 5.25l-9.5 9.5'],
  trash: ['M3.5 5.75h13 M8 5.75v-1.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5 M5.25 5.75l.65 9.6a1.5 1.5 0 0 0 1.5 1.4h5.2a1.5 1.5 0 0 0 1.5-1.4l.65-9.6 M8.25 9v4.75 M11.75 9v4.75'],
  archive: [rect(3, 4, 14, 3.75, 1) + ' M4.25 7.75v7.5a1.5 1.5 0 0 0 1.5 1.5h8.5a1.5 1.5 0 0 0 1.5-1.5v-7.5 M8 11h4'],
  restore: ['M3.75 10a6.25 6.25 0 1 0 1.9-4.5 M3.5 3.25v3.5H7'],
  copy: [rect(7.25, 7.25, 9.5, 9.5, 1.5) + ' M12.75 4.75v-.25a1.25 1.25 0 0 0-1.25-1.25h-7a1.25 1.25 0 0 0-1.25 1.25v7a1.25 1.25 0 0 0 1.25 1.25h.25'],
  download: ['M10 3.5v9 M6.25 9L10 12.75 13.75 9 M3.75 14.25v1a1.5 1.5 0 0 0 1.5 1.5h9.5a1.5 1.5 0 0 0 1.5-1.5v-1'],
  upload: ['M10 12.75v-9 M6.25 7.25L10 3.5l3.75 3.75 M3.75 14.25v1a1.5 1.5 0 0 0 1.5 1.5h9.5a1.5 1.5 0 0 0 1.5-1.5v-1'],
  sun: [sun()],
  moon: ['M16.25 12.1A6.75 6.75 0 1 1 7.9 3.75a5.25 5.25 0 0 0 8.35 8.35Z'],
  monitor: [rect(2.75, 3.5, 14.5, 10, 1.5) + ' M7 16.75h6 M10 13.5v3.25'],
  cloud: ['M14.5 15.5H6.25a3.75 3.75 0 0 1-.55-7.46A4.75 4.75 0 0 1 14.6 7a4.25 4.25 0 0 1-.1 8.5Z'],
  'cloud-off': ['M8.1 4.9A4.75 4.75 0 0 1 14.6 7a4.25 4.25 0 0 1 2.2 7.6 M13.4 15.5H6.25a3.75 3.75 0 0 1-.55-7.46 M3 3l14 14'],
  refresh: ['M16.25 10a6.25 6.25 0 0 1-11.2 3.8 M3.75 10a6.25 6.25 0 0 1 11.2-3.8 M15.25 3v3.25H12 M4.75 17v-3.25H8'],
  'drag-handle': [dot(7.25, 4.75, 1.2), dot(12.75, 4.75, 1.2), dot(7.25, 10, 1.2), dot(12.75, 10, 1.2), dot(7.25, 15.25, 1.2), dot(12.75, 15.25, 1.2)],
  external: ['M11.5 3.5h5v5 M16.5 3.5l-7 7 M14.5 11.75v3a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5h3'],
  check: ['M4.5 10.5l3.5 3.5 7.5-8'],
  warning: ['M8.7 3.75a1.5 1.5 0 0 1 2.6 0l6.1 10.5a1.5 1.5 0 0 1-1.3 2.25H3.9a1.5 1.5 0 0 1-1.3-2.25Z M10 8v3.25', dot(10, 13.75, .9)],
  info: [circle(10, 10, 7) + ' M10 9.25v4.5', dot(10, 6.6, .9)],
  eye: ['M1.75 10s3-5.5 8.25-5.5 8.25 5.5 8.25 5.5-3 5.5-8.25 5.5S1.75 10 1.75 10Z ' + circle(10, 10, 2.5)],
  history: ['M3.6 10a6.4 6.4 0 1 0 1.95-4.6 M3.4 3.4v2.9h2.9 M10 6.75V10l2.4 1.5'],
  sparkles: ['M8.25 3.75c.45 2.95 2.05 4.55 5 5-2.95.45-4.55 2.05-5 5-.45-2.95-2.05-4.55-5-5 2.95-.45 4.55-2.05 5-5Z M15 2.75c.2 1.15.85 1.8 2 2-1.15.2-1.8.85-2 2-.2-1.15-.85-1.8-2-2 1.15-.2 1.8-.85 2-2Z M14.5 13c.2 1.15.85 1.8 2 2-1.15.2-1.8.85-2 2-.2-1.15-.85-1.8-2-2 1.15-.2 1.8-.85 2-2Z'],
  edit: ['M12.6 3.9l3.5 3.5L7.5 16H4v-3.5Z M10.9 5.6l3.5 3.5'],
  undo: ['M7.5 4.75L4 8.25l3.5 3.5 M4 8.25h7.75a4.25 4.25 0 0 1 0 8.5H9.5'],
  logout: ['M8 3.75H5.25a1.5 1.5 0 0 0-1.5 1.5v9.5a1.5 1.5 0 0 0 1.5 1.5H8 M12.5 6.5L16 10l-3.5 3.5 M16 10H7.5'],
  lock: [rect(4.25, 8.75, 11.5, 8, 1.5) + ' M6.75 8.75V6.5a3.25 3.25 0 0 1 6.5 0v2.25'],
  'arrow-left': ['M16 10H4 M8.5 5.5L4 10l4.5 4.5'],
  'arrow-right': ['M4 10h12 M11.5 5.5L16 10l-4.5 4.5'],
  'arrow-up': ['M10 16V4 M5.5 8.5L10 4l4.5 4.5'],
  'arrow-down': ['M10 4v12 M5.5 11.5L10 16l4.5-4.5'],
};

const ALIASES = {
  updates: 'inbox',
  collapse: 'double-chevron-left',
  'chevrons-left': 'double-chevron-left',
  'chevrons-right': 'double-chevron-right',
  more: 'more-horizontal',
  drag: 'drag-handle',
  open: 'expand',
};

for (const [alias, target] of Object.entries(ALIASES)) DEFS[alias] = DEFS[target];

const norm = (shape) => (typeof shape === 'string' ? { d: shape, fill: false } : shape);

/** name → frozen array of {d, fill}. Includes aliases. */
export const UI_ICONS = Object.freeze(Object.fromEntries(
  Object.entries(DEFS).map(([k, v]) => [k, Object.freeze(v.map(norm).map((s) => Object.freeze({ ...s })))]),
));
export const UI_ICON_NAMES = Object.freeze(Object.keys(UI_ICONS));
export const UI_ICON_ALIASES = Object.freeze({ ...ALIASES });

function classes(name, cls, className) {
  return ['ui-icon', 'ui-icon--' + name, cls, className].filter(Boolean).join(' ');
}

/** Notion-like line icon. Decorative unless `title` is given. */
export function UiIcon({ name, size = 16, title, class: cls, className, style, strokeWidth = 1.5 }) {
  const shapes = UI_ICONS[name] || [];
  return html`<svg class=${classes(name, cls, className)} width=${size} height=${size} viewBox="0 0 20 20"
    fill="none" stroke="currentColor" stroke-width=${strokeWidth} stroke-linecap="round" stroke-linejoin="round"
    focusable="false" aria-hidden=${title ? undefined : 'true'} role=${title ? 'img' : undefined} style=${style}
  >${title ? html`<title>${title}</title>` : null}${shapes.map((s) => (s.fill
    ? html`<path d=${s.d} fill="currentColor" />`
    : html`<path d=${s.d} />`))}</svg>`;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The same SVG as an HTML string (for static pages and tests). */
export function uiIconMarkup(name, { size = 16, title, className, strokeWidth = 1.5 } = {}) {
  const shapes = UI_ICONS[name] || [];
  const a11y = title ? 'role="img"' : 'aria-hidden="true"';
  const body = shapes.map((s) => (s.fill ? `<path d="${s.d}" fill="currentColor"/>` : `<path d="${s.d}"/>`)).join('');
  return `<svg class="${esc(classes(name, null, className))}" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" `
    + `stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" focusable="false" ${a11y}>`
    + `${title ? `<title>${esc(title)}</title>` : ''}${body}</svg>`;
}
