// node --test tests/js/  — web app manifest + icon files
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STATIC = fileURLToPath(new URL('../../kch_tracker/static/', import.meta.url));
const manifest = JSON.parse(readFileSync(STATIC + 'manifest.webmanifest', 'utf8'));

function pngSize(path) {
  const b = readFileSync(path);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', path);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test('manifest: names, relative start_url/scope, standalone, colors', () => {
  assert.equal(manifest.name, 'КЧ Трекер');
  assert.equal(manifest.short_name, 'КЧ');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.match(manifest.theme_color, /^#[0-9A-F]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9A-F]{6}$/i);
  const all = JSON.stringify(manifest);
  assert.ok(!/https?:\/\//.test(all), 'no absolute/external URLs');
  assert.ok(!/"\//.test(all), 'no root-absolute paths (sub-path deploys)');
});

test('manifest icons exist with the declared sizes; maskable and 180px apple icon present', () => {
  const purposes = new Set();
  for (const ic of manifest.icons) {
    const p = STATIC + ic.src;
    assert.ok(existsSync(p), ic.src);
    purposes.add(ic.purpose);
    if (ic.type === 'image/png') {
      const [w, h] = pngSize(p);
      assert.equal(`${w}x${h}`, ic.sizes, ic.src);
    }
  }
  assert.ok(purposes.has('maskable'));
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192'));
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'));
  assert.deepEqual(pngSize(STATIC + 'icons/apple-touch-icon.png'), [180, 180]);
  const svg = readFileSync(STATIC + 'icons/icon.svg', 'utf8');
  assert.match(svg, /^<svg[^>]+viewBox="0 0 512 512"/);
  assert.ok(!/href=|https?:\/\/(?!www\.w3\.org)/.test(svg), 'svg is self-contained');
});

// theme-boot.js — classic <head> script: applies the last scheme AND the default page font before the first paint
import vm from 'node:vm';

function runThemeBoot(storage, { throwOnGet = false } = {}) {
  const props = {};
  const attrs = {};
  const meta = { content: null, setAttribute(k, v) { this[k] = v; } };
  const documentElement = {
    style: { setProperty: (k, v) => { props[k] = v; }, colorScheme: '' },
    setAttribute: (k, v) => { attrs[k] = v; },
  };
  const ctx = vm.createContext({
    window: {
      localStorage: {
        getItem: (k) => { if (throwOnGet) throw new Error('blocked'); return k in storage ? storage[k] : null; },
      },
    },
    document: { documentElement, querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? meta : null) },
  });
  vm.runInContext(readFileSync(STATIC + 'js/theme-boot.js', 'utf8'), ctx, { filename: 'theme-boot.js' });
  return { props, attrs, meta, colorScheme: documentElement.style.colorScheme };
}

test('theme-boot.js: resolved scheme + «Шрифт страниц по умолчанию» applied before the modules load', () => {
  const dark = runThemeBoot({ kch_theme_resolved: 'dark', kch_default_page_font: 'serif' });
  assert.equal(dark.attrs['data-theme'], 'dark');
  assert.equal(dark.colorScheme, 'dark');
  assert.equal(dark.meta.content, '#191919');
  assert.equal(dark.props['--page-font'], 'var(--font-serif)');
  assert.equal(runThemeBoot({ kch_default_page_font: 'mono' }).props['--page-font'], 'var(--font-mono)');
  const none = runThemeBoot({ kch_default_page_font: 'comic-sans; color:red' });
  assert.deepEqual(none.props, {}, 'only the known fonts are applied');
  assert.deepEqual(none.attrs, {});
  assert.deepEqual(runThemeBoot({}, { throwOnGet: true }).props, {}, 'blocked storage never throws');
});
