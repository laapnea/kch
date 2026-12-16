// node --test tests/js/ — parses css/themes.css (Notion tokens) and enforces completeness + WCAG contrast.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ERA_IDS, ERAS } from '../../kch_tracker/static/js/core/eras.js';
import { ERA_STYLES, NOTION_COLOR_NAMES } from '../../kch_tracker/static/js/core/notion.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = read('../../kch_tracker/static/css/themes.css');
const APP_CSS = read('../../kch_tracker/static/css/app.css');

// ── tiny CSS parser: rules with their enclosing at-rules ──────────────────────────────────
function splitDecls(body) {
  const out = {};
  let depth = 0, cur = '';
  const parts = [];
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ';' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  for (const p of parts) {
    const i = p.indexOf(':');
    if (i < 0) continue;
    const k = p.slice(0, i).trim();
    if (k) out[k] = p.slice(i + 1).trim().replace(/\s+/g, ' ');
  }
  return out;
}
function parse(css) {
  const rules = [];
  const stack = [];
  let buf = '';
  for (const ch of css) {
    if (ch === '{') { stack.push(buf.trim().replace(/\s+/g, ' ')); buf = ''; } else if (ch === '}') {
      const sel = stack.pop();
      if (!sel.startsWith('@')) {
        rules.push({ selector: sel, selectors: sel.split(',').map((s) => s.trim()), at: stack.filter((s) => s.startsWith('@')).join(' '), decls: splitDecls(buf) });
      }
      buf = '';
    } else buf += ch;
  }
  return rules;
}
const RULES = parse(CSS);

const rootIndependent = Object.assign({}, ...RULES.filter((r) => r.selector === ':root' && !r.at).map((r) => r.decls));
const lightRule = RULES.find((r) => !r.at && r.selectors.includes(':root') && r.selectors.includes('[data-theme="light"]') && '--bg' in r.decls);
const darkRule = RULES.find((r) => !r.at && r.selectors.includes('[data-theme="dark"]') && '--bg' in r.decls);
const darkOsRule = RULES.find((r) => r.at.includes('prefers-color-scheme: dark') && '--bg' in r.decls);
const THEMES = { light: lightRule && lightRule.decls, dark: darkRule && darkRule.decls };

function resolve(vars, key, seen = new Set()) {
  let v = vars[key] ?? rootIndependent[key];
  if (v === undefined) return undefined;
  const m = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(v);
  if (m) {
    if (seen.has(m[1])) throw new Error('var cycle ' + m[1]);
    seen.add(m[1]);
    const r = resolve(vars, m[1], seen);
    return r === undefined ? m[2] : r;
  }
  return v;
}

// ── colors (independent WCAG implementation; alpha composited over the given background) ──
function parseColor(s) {
  let m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1 };
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(s);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  throw new Error('unsupported color: ' + s);
}
const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
function lum({ r, g, b }) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(fg, bg) {
  const [x, y] = [lum(fg), lum(bg)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** Contrast of token fg on token bg; bg is composited over --bg (the page), fg over the result. */
function tokenContrast(vars, fgKey, bgKey, { base = '--bg' } = {}) {
  const page = parseColor(resolve(vars, base));
  const bg = over(parseColor(resolve(vars, bgKey)), page);
  const fg = over(parseColor(resolve(vars, fgKey)), bg);
  return contrast(fg, bg);
}

const TOKENS = [
  '--bg', '--sidebar-bg', '--card-bg', '--menu-bg', '--callout-bg', '--code-bg', '--input-bg', '--overlay',
  '--text', '--text-muted', '--text-faint', '--sidebar-text', '--code-text', '--on-accent',
  '--divider', '--border', '--border-strong', '--input-border',
  '--hover', '--row-hover', '--active', '--sidebar-selected', '--selection', '--focus', '--row-selected',
  '--accent-btn', '--accent-btn-hover', '--accent-btn-active', '--accent-text', '--accent-soft',
  '--danger', '--danger-bg', '--warning', '--success', '--today',
  '--shadow-menu', '--shadow-card', '--shadow-card-hover', '--shadow-peek', '--shadow-modal', '--shadow-toast',
  '--toast-bg', '--toast-text', '--toast-action', '--tooltip-bg', '--tooltip-text', '--timeline-weekend',
  '--scrollbar-thumb', '--skeleton', '--skeleton-shine', '--switch-off', '--checkbox-border',
  ...NOTION_COLOR_NAMES.flatMap((c) => [`--tag-${c}-bg`, `--tag-${c}-fg`, `--block-${c}-bg`, `--color-${c}`]),
];
const COLOR_TOKENS = TOKENS.filter((t) => !t.startsWith('--shadow'));
const INDEPENDENT = ['--font-default', '--font-serif', '--font-mono', '--page-font', '--fs-xs', '--fs-sm', '--fs-md', '--fs-h1', '--fs-h2', '--fs-h3',
  '--fs-title', '--fs-title-mobile', '--lh', '--radius', '--radius-sm', '--radius-lg', '--sidebar-w', '--topbar-h', '--page-w', '--page-pad',
  '--peek-w', '--row-h', '--bottombar-h', '--dur-fast', '--dur', '--dur-peek', '--ease', '--cover', '--cover-default'];
const ERA_VARS = ['--cover', '--page-font', '--era-accent-bg', '--era-accent-fg', '--era-accent-text'];

test('themes.css has light (:root + [data-theme=light]), dark (explicit + subtree) and OS-dark blocks', () => {
  assert.ok(lightRule, 'light block');
  assert.ok(darkRule, 'dark block');
  assert.ok(darkOsRule, '@media (prefers-color-scheme: dark) block');
  assert.ok(darkRule.selectors.includes(':root[data-theme="dark"]'));
  assert.ok(darkOsRule.selectors.some((s) => s.startsWith(':root') && s.includes(':not([data-theme="light"])')), 'OS dark must respect an explicit light choice');
  assert.deepEqual(darkOsRule.decls, darkRule.decls, 'the OS-dark block must equal the dark block');
});

test('dark eras get the dark tokens (subtree theming) unless data-theme="light" is set', () => {
  const darkEras = ERAS.filter((e) => e.dark).map((e) => e.id);
  assert.deepEqual(darkEras.sort(), ['midnights', 'reputation']);
  for (const id of darkEras) {
    assert.ok(darkRule.selectors.includes(`[data-era="${id}"]:not([data-theme="light"])`), `dark block must include [data-era="${id}"]`);
    assert.equal(ERA_STYLES[id].scheme, 'dark');
  }
  for (const s of darkRule.selectors) {
    const m = /\[data-era="([^"]+)"\]/.exec(s);
    if (m) assert.ok(darkEras.includes(m[1]), `light era ${m[1]} must not be forced dark`);
  }
});

test('theme-independent tokens and era covers are on :root, CSS only', () => {
  for (const k of INDEPENDENT) assert.ok(rootIndependent[k] !== undefined, `:root ${k}`);
  for (const id of ERA_IDS) {
    const v = rootIndependent['--cover-' + id];
    assert.ok(v, `--cover-${id}`);
    assert.match(v, /gradient\(/, `--cover-${id} is a gradient`);
  }
  assert.doesNotMatch(CSS, /url\(|https?:|@import/i, 'no external resources in themes.css');
  assert.doesNotMatch(APP_CSS, /url\(|https?:|@import/i, 'no external resources in app.css');
});

for (const [name, vars] of Object.entries(THEMES)) {
  test(`${name}: complete token set with parseable colors`, () => {
    assert.ok(vars, name);
    for (const k of TOKENS) assert.ok(resolve(vars, k) !== undefined, `${name}: ${k} missing`);
    for (const k of COLOR_TOKENS) assert.doesNotThrow(() => parseColor(resolve(vars, k)), `${name}: ${k} = ${resolve(vars, k)}`);
    assert.deepEqual(Object.keys(vars).sort(), Object.keys(THEMES.light).sort(), `${name}: same keys as light`);
  });

  test(`${name}: WCAG AA text contrast`, () => {
    const need = (fg, bg, min = 4.5, opts) => {
      const r = tokenContrast(vars, fg, bg, opts);
      assert.ok(r >= min, `${name}: ${fg} on ${bg} = ${r.toFixed(2)} < ${min}`);
    };
    for (const fg of ['--text', '--text-muted']) {
      for (const bg of ['--bg', '--sidebar-bg', '--card-bg', '--menu-bg', '--callout-bg']) need(fg, bg);
    }
    need('--sidebar-text', '--sidebar-bg');
    need('--text', '--hover', 4.5, { base: '--sidebar-bg' });
    need('--text-muted', '--row-hover');
    need('--accent-text', '--bg');
    need('--accent-text', '--accent-soft'); // filter pills
    for (const b of ['--accent-btn', '--accent-btn-hover', '--accent-btn-active']) need('--on-accent', b);
    need('--toast-text', '--toast-bg');
    need('--toast-action', '--toast-bg');
    need('--tooltip-text', '--tooltip-bg');
    need('--on-accent', '--today', 3); // «Сегодня» bubble: 12 px semibold label, UI component contrast
    need('--danger', '--bg', 3);
    for (const c of NOTION_COLOR_NAMES) need('--text', `--block-${c}-bg`); // callouts / board columns
  });

  test(`${name}: Notion tag colors — fg on bg ≥ 4.5 for all 10`, () => {
    for (const c of NOTION_COLOR_NAMES) {
      const r = tokenContrast(vars, `--tag-${c}-fg`, `--tag-${c}-bg`);
      assert.ok(r >= 4.5, `${name}: tag ${c} = ${r.toFixed(2)}`);
    }
  });
}

test('light tag/text colors are the NOTION.md §4 values', () => {
  const L = THEMES.light, D = THEMES.dark;
  const spec = {
    gray: ['#E3E2E0', '#32302C', '#5A5A5A', '#FFFFFF'], brown: ['#EEE0DA', '#442A1E', '#603B2C', '#FFFFFF'],
    orange: ['#FADEC9', '#49290E', '#854C1D', '#FFFFFF'], yellow: ['#FDECC8', '#402C1B', '#89632A', '#FFFFFF'],
    green: ['#DBEDDB', '#1C3829', '#2B593F', '#FFFFFF'], blue: ['#D3E5EF', '#183347', '#28456C', '#FFFFFF'],
    purple: ['#E8DEEE', '#412454', '#492F64', '#FFFFFF'], pink: ['#F5E0E9', '#4C2337', '#69314C', '#FFFFFF'],
    red: ['#FFE2DD', '#5D1715', '#6E3630', '#FFFFFF'],
  };
  for (const [c, [lb, lf, db, df]] of Object.entries(spec)) {
    assert.equal(L[`--tag-${c}-bg`], lb); assert.equal(L[`--tag-${c}-fg`], lf);
    assert.equal(D[`--tag-${c}-bg`], db); assert.equal(D[`--tag-${c}-fg`], df);
  }
  const text = { red: ['#E03E3E', '#FF7369'], orange: ['#D9730D', '#FFA344'], green: ['#0F7B6C', '#4DAB9A'], blue: ['#0B6E99', '#529CCA'], gray: ['#9B9A97', '#979A9B'] };
  for (const [c, [l, d]] of Object.entries(text)) {
    assert.equal(L[`--color-${c}`], l); assert.equal(D[`--color-${c}`], d);
  }
  assert.equal(L['--bg'], '#FFFFFF'); assert.equal(L['--sidebar-bg'], '#F7F7F5'); assert.equal(L['--text'], '#37352F');
  assert.equal(D['--bg'], '#191919'); assert.equal(D['--sidebar-bg'], '#202020');
});

test('every era preset defines every era variable, consistent with notion.js ERA_STYLES', () => {
  const eraRules = new Map();
  for (const r of RULES) {
    if (r.at || r.selectors.length !== 1) continue;
    const m = /^\[data-era="([^"]+)"\]$/.exec(r.selectors[0]);
    if (m) eraRules.set(m[1], { ...(eraRules.get(m[1]) || {}), ...r.decls });
  }
  assert.deepEqual([...eraRules.keys()].sort(), [...ERA_IDS].sort(), 'exactly the 12 eras');
  for (const id of ERA_IDS) {
    const d = eraRules.get(id);
    for (const k of ERA_VARS) assert.ok(d[k], `${id}: ${k}`);
    const st = ERA_STYLES[id];
    assert.equal(d['--cover'], `var(${st.cover})`, `${id} cover`);
    assert.equal(d['--page-font'], `var(--font-${st.font})`, `${id} font`);
    assert.equal(d['--era-accent-bg'], `var(--tag-${st.accent}-bg)`, `${id} accent bg`);
    assert.equal(d['--era-accent-fg'], `var(--tag-${st.accent}-fg)`, `${id} accent fg`);
    assert.equal(d['--era-accent-text'], `var(--color-${st.accent})`, `${id} accent text`);
    for (const k of ERA_VARS) {
      const v = /^var\((--[\w-]+)\)$/.exec(d[k]);
      assert.ok(v, `${id}: ${k} references a token`);
      assert.ok(rootIndependent[v[1]] !== undefined || THEMES.light[v[1]] !== undefined, `${id}: ${v[1]} exists`);
    }
  }
  const defaults = RULES.find((r) => !r.at && r.selectors.includes('[data-theme]') && '--era-accent-bg' in r.decls);
  assert.ok(defaults, 'default era accent block re-resolved on [data-theme]');
});

test('app.css uses only themes.css tokens (no stray color literals)', () => {
  const defined = new Set([...Object.keys(rootIndependent), ...Object.keys(THEMES.light), ...ERA_VARS]);
  const local = new Set(); // custom properties app.css declares itself (component-local)
  for (const m of APP_CSS.matchAll(/(--[\w-]+)\s*:/g)) local.add(m[1]);
  for (const m of APP_CSS.matchAll(/var\((--[\w-]+)\s*(,?)/g)) {
    if (m[2]) continue; // var(--hook, fallback): optional per-instance hook (e.g. --nt-title-w, --drop-h)
    assert.ok(defined.has(m[1]) || local.has(m[1]), `app.css uses undefined token ${m[1]}`);
  }
  const noLiterals = APP_CSS.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  assert.doesNotMatch(noLiterals, /#[0-9a-f]{3,8}\b(?![\w-])|rgba?\(/i, 'no hex/rgb literals in app.css');
});

// ── review fixes (wave 2) ───────────────────────────────────────────────────────────────────
const APP_RULES = parse(APP_CSS);

test('emoji glyphs get an OPAQUE color (Chromium paints color emoji with the alpha of `color`)', () => {
  const emoji = APP_RULES.find((r) => !r.at && r.selector === '.emoji');
  assert.ok(emoji, '.emoji rule');
  assert.equal(emoji.decls.color, 'var(--text-solid)');
  for (const [name, vars] of Object.entries({ ...THEMES, darkOs: darkOsRule && darkOsRule.decls })) {
    const c = parseColor(resolve(vars, '--text-solid'));
    assert.equal(c.a, 1, `${name}: --text-solid must be opaque`);
  }
  // no other rule may give an emoji wrapper an alpha text color later in the cascade
  const menuIcon = APP_RULES.find((r) => !r.at && r.selector.startsWith('.menu-icon') && 'color' in r.decls);
  assert.ok(!menuIcon || /:not\(\.emoji\)/.test(menuIcon.selector), menuIcon && menuIcon.selector);
});

test('unread badges: one fixed red with white text ≥ 4.5:1 in both themes', () => {
  const bg = parseColor(rootIndependent['--badge-bg']);
  const fg = parseColor(rootIndependent['--badge-fg']);
  const L1 = lum(fg), L2 = lum(bg);
  const r = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
  assert.ok(r >= 4.5, `badge contrast ${r.toFixed(2)}`);
  const badge = APP_RULES.find((r) => !r.at && r.selector === '.sidebar-badge');
  assert.equal(badge.decls.background, 'var(--badge-bg)');
});

test('every :hover look is limited to devices that can hover (no sticky hover after a tap)', () => {
  const offenders = APP_RULES.filter((r) => r.selectors.some((s) => s.includes(':hover')) && !r.at.includes('hover: hover'));
  assert.deepEqual(offenders.map((r) => r.selector), []);
  const shell = parse(read('../../kch_tracker/static/css/shell.css'));
  assert.deepEqual(shell.filter((r) => r.selectors.some((s) => s.includes(':hover')) && !r.at.includes('hover: hover')).map((r) => r.selector), []);
});

test('database views bleed to the frame edge; soft warnings never use the overdue red', () => {
  const bleed = APP_RULES.find((r) => !r.at && r.selectors.includes('.db .nt-scroll'));
  assert.ok(bleed && /calc\(-1 \* var\(--bleed/.test(bleed.decls['margin-inline']), 'negative inline margin = --bleed');
  assert.equal(bleed.decls['max-width'], 'none');
  const warn = APP_RULES.filter((r) => r.selectors.some((s) => /is-warn/.test(s)));
  assert.ok(warn.length);
  for (const r of warn) assert.ok(!Object.values(r.decls).some((v) => /--danger/.test(v)), r.selector);
});
