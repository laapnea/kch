#!/usr/bin/env node
/**
 * build_demo.mjs — builds the STATIC demo of the tracker: ONE self-contained file, demo/index.html, that
 * colleagues open by double-click (file://) or put on any static hosting — no Python, no server.
 *
 *   node scripts/build_demo.mjs [--anchor ГГГГ-ММ-ДД] [--out demo/index.html]      (from tracker/; or `make demo`)
 *
 * Steps:
 *   1. demo data: `python scripts/demo_data.py --anchor <date>` — the real demo seed (kch_tracker/demo.py)
 *      imported through the server's own import path plus a scripted week of edits through the server's
 *      command processor; the page shifts every date by (today − anchor) on its first load.
 *      anchor = --anchor | $KCH_DEMO_ANCHOR | today (Europe/Moscow). Python: $PYTHON | python3.
 *   2. JavaScript: demo/src/entry.js (mock backend + the unchanged app from kch_tracker/static/js + the demo
 *      pill) bundled by esbuild (pinned, run through `npx --yes`) into ONE classic IIFE script — no code
 *      splitting, so the lazily imported views are inlined; ES modules would not load from file://.
 *   3. CSS: themes.css, app.css, shell.css, every css/views/*.css and demo/src/demo.css, minified, each
 *      inlined as <style data-href="css/…"> (lib/css.js ensureCss() treats those as already loaded).
 *   4. index.html of the app → demo/index.html: icons as data: URIs, theme-boot.js inline, a strict
 *      Content-Security-Policy (inline scripts by sha256, no network at all), the vendor licenses as a
 *      comment, the data as <script type="application/json" id="kch-demo-data">.
 * The output depends only on the sources and the anchor date (rebuilds diff cleanly). Fails above 3 MB.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ESBUILD = 'esbuild@0.25.10';
const MAX_BYTES = 3 * 1024 * 1024;
const TRACKER = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STATIC = join(TRACKER, 'kch_tracker', 'static');
const DEMO = join(TRACKER, 'demo');

// ─── args ────────────────────────────────────────────────────────────────────

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function moscowToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

const anchor = arg('--anchor') || process.env.KCH_DEMO_ANCHOR || moscowToday();
if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) throw new Error(`--anchor: ожидается ГГГГ-ММ-ДД, получено ${anchor}`);
const outFile = resolve(TRACKER, arg('--out') || join('demo', 'index.html'));
const python = process.env.PYTHON || 'python3';

const log = (...a) => console.log('[demo]', ...a); // eslint-disable-line no-console

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: TRACKER, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'], ...opts });
}

// ─── 1. data ─────────────────────────────────────────────────────────────────

log(`данные: kch_tracker/demo.py, anchor ${anchor}`);
const data = JSON.parse(run(python, [join('scripts', 'demo_data.py'), '--anchor', anchor]));
if (!Array.isArray(data.tasks) || !data.tasks.length || !Array.isArray(data.events)) throw new Error('demo_data.py: пустые данные');

// ─── 2. JavaScript ───────────────────────────────────────────────────────────

log(`JavaScript: ${ESBUILD} (IIFE, без разделения на чанки)`);
let js = run('npx', [
  '--yes', ESBUILD, join('demo', 'src', 'entry.js'),
  '--bundle', '--format=iife', '--platform=browser', '--target=es2020', '--minify', '--charset=utf8',
  '--legal-comments=none', '--log-level=warning', '--log-override:empty-import-meta=silent',
]);
js = js.replace(/<\/(script)/gi, '<\\/$1').trim();
if (/<!--|<script/i.test(js)) throw new Error('бандл содержит «<!--» или «<script» — небезопасно для inline-скрипта');
if (/\bimport\s*\(\s*["'`]\.\/|from\s*["']\.\//.test(js)) throw new Error('в бандле остался импорт модуля');

// ─── 3. CSS ──────────────────────────────────────────────────────────────────

const cssFiles = [
  'kch_tracker/static/css/themes.css',
  'kch_tracker/static/css/app.css',
  'kch_tracker/static/css/shell.css',
  ...readdirSync(join(STATIC, 'css', 'views')).filter((f) => f.endsWith('.css')).sort().map((f) => `kch_tracker/static/css/views/${f}`),
  'demo/src/demo.css',
];
log(`CSS: ${cssFiles.length} файлов`);
const tmp = mkdtempSync(join(tmpdir(), 'kch-demo-css-'));
let styles;
try {
  run('npx', ['--yes', ESBUILD, ...cssFiles, '--minify', '--charset=utf8', `--outdir=${tmp}`, `--outbase=${TRACKER}`, '--log-level=warning']);
  styles = cssFiles.map((f) => {
    const css = readFileSync(join(tmp, f), 'utf8').trim();
    if (/<\/style/i.test(css)) throw new Error(`${f}: «</style» внутри CSS`);
    const href = f.startsWith('kch_tracker/static/') ? f.slice('kch_tracker/static/'.length) : relative('demo/src', f);
    return `<style data-href="${href}">${css}</style>`;
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// ─── 4. HTML ─────────────────────────────────────────────────────────────────

const sha256 = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const dataUri = (file, type) => `data:${type};base64,${readFileSync(join(STATIC, file)).toString('base64')}`;
const themeBoot = readFileSync(join(STATIC, 'js', 'theme-boot.js'), 'utf8').trim();
const licenses = readFileSync(join(STATIC, 'vendor', 'LICENSES.txt'), 'utf8').trim();
if (licenses.includes('--')) throw new Error('LICENSES.txt нельзя вставить в HTML-комментарий (есть «--»)');
const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

const csp = [
  "default-src 'none'",
  `script-src ${sha256(themeBoot)} ${sha256(js)}`,
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

let html = readFileSync(join(STATIC, 'index.html'), 'utf8');
function swap(re, to, what) {
  if (!re.test(html)) throw new Error(`index.html: не найдено ${what} — обновите scripts/build_demo.mjs`);
  html = html.replace(re, () => to); // a function: `$&`, `$'`… in the bundle must stay literal
}
swap(/<meta charset="utf-8">\n/, `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n`
  + `<!--\n  КЧ Трекер ${data.version} — статическое демо (tracker/demo/README.md). Данные синтетические, построены на ${anchor}\n`
  + `  и при первом открытии сдвигаются к сегодняшней дате. Собрано scripts/build_demo.mjs — не редактируйте вручную.\n\n${licenses}\n-->\n`, 'meta charset');
swap(/<meta name="description" content="[^"]*">/, '<meta name="description" content="Демо КЧ Трекера: таблица, доска, хронология, личные страницы и статистика — данные только в этом браузере">\n<meta name="robots" content="noindex">', 'meta description');
swap(/<title>[^<]*<\/title>/, '<title>КЧ Трекер · демо</title>', '<title>');
swap(/<link rel="manifest"[^>]*>\n/, '', 'manifest');
swap(/<link rel="icon" href="icons\/icon\.svg" type="image\/svg\+xml">/, `<link rel="icon" href="${dataUri('icons/icon.svg', 'image/svg+xml')}" type="image/svg+xml">`, 'icon');
swap(/<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/, `<link rel="apple-touch-icon" href="${dataUri('icons/apple-touch-icon.png', 'image/png')}">`, 'apple-touch-icon');
swap(/(?:<link rel="stylesheet" href="css\/[a-z]+\.css">\n){3}/, styles.join('\n') + '\n', 'stylesheets');
swap(/<script src="js\/theme-boot\.js"><\/script>/, `<script>${themeBoot}</script>`, 'theme-boot.js');
swap(/<link rel="modulepreload"[^>]*>\n/, '', 'modulepreload');
swap(/<script type="module" src="js\/main\.js"><\/script>\n/, '', 'main.js');
swap(/<\/body>/, `<script type="application/json" id="kch-demo-data">${json}</script>\n<script>${js}</script>\n</body>`, '</body>');

// nothing may be loaded from anywhere: every src / href of the markup (outside the inline scripts / styles) is data:
const markup = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, '');
for (const m of markup.matchAll(/(?<![-\w])(?:src|href)="([^"]*)"/g)) {
  if (!/^(?:data:|#)/.test(m[1])) throw new Error(`внешняя ссылка в HTML: ${m[1].slice(0, 80)}`);
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, html);
const size = statSync(outFile).size;
log(`${relative(TRACKER, outFile)}: ${(size / 1024).toFixed(0)} КБ (JS ${(Buffer.byteLength(js) / 1024).toFixed(0)} КБ, `
  + `CSS ${(styles.join('').length / 1024).toFixed(0)} КБ, данные ${(Buffer.byteLength(json) / 1024).toFixed(0)} КБ: `
  + `${data.tasks.length} задач, ${data.events.length} событий)`);
if (size > MAX_BYTES) throw new Error(`демо больше 3 МБ (${size} байт)`);
