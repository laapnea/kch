// node --test tests/js/  — parses css/eras.css and enforces WCAG contrast for every theme
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ERA_IDS } from '../../kch_tracker/static/js/core/eras.js';

const CSS_PATH = fileURLToPath(new URL('../../kch_tracker/static/css/eras.css', import.meta.url));
const CSS = readFileSync(CSS_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// ── independent WCAG implementation (does not reuse model.js on purpose) ──────
function lum(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error('not a #RRGGBB color: ' + hex);
  const ch = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// ── parse: flat rules (the inner rule of an @media block is matched on its own) ─
function parseDecls(body) {
  const out = {};
  // split on ';' not inside parentheses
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
    const v = p.slice(i + 1).trim().replace(/\s+/g, ' ');
    if (k) out[k] = v;
  }
  return out;
}

const rules = [];
for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  rules.push({ selector: m[1].trim().replace(/\s+/g, ' '), decls: parseDecls(m[2]) });
}
const rootVars = Object.assign({}, ...rules.filter((r) => r.selector === ':root').map((r) => r.decls));

function themeName(sel) {
  const era = /\[data-era="([^"]+)"\]/.exec(sel);
  if (era && !sel.includes(':not([data-era])')) return era[1];
  if (sel === ':root') return 'default';
  if (sel.includes('prefers-color-scheme') || sel.includes(':root:not([data-era]):not([data-theme="light"])')) return 'default-dark (os)';
  if (sel.includes('[data-theme="dark"]')) return 'default-dark';
  return sel;
}

const themes = new Map();
for (const r of rules) {
  if (!('--bg' in r.decls)) continue;
  const name = themeName(r.selector);
  themes.set(name, { ...(themes.get(name) || {}), ...r.decls });
}

function resolve(vars, key, seen = new Set()) {
  let v = vars[key] ?? rootVars[key];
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

const REQUIRED = ['--bg', '--surface', '--surface-2', '--surface-3', '--text', '--text-muted', '--border', '--outline',
  '--primary', '--on-primary', '--primary-soft', '--on-primary-soft', '--accent', '--focus', '--shadow', '--elev-1',
  '--elev-2', '--hero', '--on-hero', '--font-display', '--font-body', '--radius', '--chip-radius', '--btn-radius',
  '--danger', '--warning', '--success', '--info',
  '--display-style', '--display-weight', '--display-transform', '--display-tracking'];

const COLOR_KEYS = ['--bg', '--surface', '--surface-2', '--surface-3', '--text', '--text-muted', '--border', '--outline',
  '--primary', '--on-primary', '--primary-soft', '--on-primary-soft', '--accent', '--focus', '--on-hero',
  '--danger', '--warning', '--success', '--info'];

test('eras.css defines the default, default-dark and all 12 era themes', () => {
  for (const id of ERA_IDS) assert.ok(themes.has(id), `missing [data-era="${id}"]`);
  assert.ok(themes.has('default'));
  assert.ok(themes.has('default-dark'));
  assert.ok(themes.has('default-dark (os)'));
  assert.deepEqual(themes.get('default-dark'), themes.get('default-dark (os)'), 'both dark-default blocks must be identical');
});

for (const [name, vars] of themes) {
  test(`theme ${name}: complete variable set, #RRGGBB colors`, () => {
    for (const k of REQUIRED) assert.ok(resolve(vars, k) !== undefined, `${name}: ${k} missing`);
    for (const k of COLOR_KEYS) assert.match(resolve(vars, k), /^#[0-9A-Fa-f]{6}$/, `${name}: ${k}`);
    assert.ok(!/url\(|https?:/i.test(Object.values(vars).join(' ')), `${name}: no external resources`);
  });

  test(`theme ${name}: WCAG contrast`, () => {
    const c = (a, b) => contrast(resolve(vars, a), resolve(vars, b));
    const need = (a, b, min) => {
      const r = c(a, b);
      assert.ok(r >= min, `${name}: ${a} on ${b} = ${r.toFixed(2)} < ${min}`);
    };
    for (const fg of ['--text', '--text-muted']) {
      for (const bg of ['--bg', '--surface', '--surface-2', '--surface-3']) need(fg, bg, 4.5);
    }
    need('--on-primary', '--primary', 4.5);
    need('--on-primary-soft', '--primary-soft', 4.5);
    need('--text', '--primary-soft', 4.5);
    need('--primary', '--surface', 3); // UI component contrast
    need('--primary', '--bg', 3);
    need('--primary', '--surface-2', 3);
    need('--outline', '--surface', 3);
    need('--focus', '--bg', 3);
    need('--focus', '--surface', 3);
    for (const s of ['--danger', '--warning', '--success', '--info']) {
      need(s, '--surface', 4.5);
      need(s, '--bg', 4.5);
    }
    // app bar title/icons over every solid stop of the hero gradient
    const hero = resolve(vars, '--hero');
    const stops = hero.match(/#[0-9A-Fa-f]{6}\b/g) || [];
    assert.ok(stops.length >= 2, `${name}: --hero needs hex stops`);
    for (const h of stops) {
      const r = contrast(resolve(vars, '--on-hero'), h);
      assert.ok(r >= 4.5, `${name}: --on-hero on hero stop ${h} = ${r.toFixed(2)}`);
    }
  });

  test(`theme ${name}: color-scheme matches lightness`, () => {
    const dark = lum(resolve(vars, '--bg')) < 0.2;
    const scheme = vars['color-scheme'];
    assert.equal(scheme, dark ? 'dark' : 'light', `${name}: color-scheme`);
  });
}

// ─── regression: SPEC §10 subtree override must be readable without extra classes ───
test('base.css: any [data-era] subtree gets the era text/background/font (SPEC <section data-era>); era-colored components override it later', () => {
  const BASE = readFileSync(fileURLToPath(new URL('../../kch_tracker/static/css/base.css', import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...BASE.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    sel: m[1].trim().split(',').map((x) => x.trim()), body: m[2], at: m.index,
  }));
  const scope = rules.find((r) => r.sel.includes('[data-era]'));
  assert.ok(scope, 'a rule for the bare [data-era] selector');
  assert.match(scope.body, /(^|;)\s*color:\s*var\(--text\)/);
  assert.match(scope.body, /background(-color)?:\s*var\(--bg\)/);
  assert.match(scope.body, /font-family:\s*var\(--font-body\)/);
  for (const cls of ['.avatar', '.era-card', '.era-badge', '.person-tile']) {
    const own = rules.find((r) => r.sel.includes(cls));
    assert.ok(own, cls);
    assert.ok(own.at > scope.at, `${cls} must come after [data-era] to keep its own colors`);
    assert.match(own.body, /background:/, cls);
    assert.match(own.body, /(^|;)\s*color:/, cls);
  }
});
