// node --test tests/js/ — static contract of the Notion shell: index.html, css/shell.css tokens, the view
// registry and the component modules (importable in node, expected exports).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STATIC = fileURLToPath(new URL('../../kch_tracker/static/', import.meta.url));
const read = (rel) => readFileSync(STATIC + rel, 'utf8');
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('index.html: Notion CSS only, #app, module entry, no inline scripts, PWA metas', () => {
  const html = read('index.html');
  assert.match(html, /<html lang="ru">/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1/);
  assert.match(html, /<meta name="theme-color"/);
  assert.match(html, /<link rel="manifest" href="manifest.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="icons\/apple-touch-icon.png">/);
  assert.match(html, /<link rel="icon" href="icons\/icon.svg" type="image\/svg\+xml">/);
  const css = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(css, ['css/themes.css', 'css/app.css', 'css/shell.css']);
  assert.doesNotMatch(html, /base\.css|eras\.css/);
  assert.match(html, /<div id="app"><\/div>/);
  assert.match(html, /<script type="module" src="js\/main.js"><\/script>/);
  assert.match(html, /<noscript>[\s\S]*JavaScript[\s\S]*<\/noscript>/);
  // CSP script-src 'self': every <script> has a src and no body
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(m[1], /\bsrc="/, 'script without src');
    assert.equal(m[2].trim(), '', 'inline script body');
  }
  assert.doesNotMatch(html, /https?:\/\//, 'no external URLs');
});

test('css/shell.css uses only defined tokens and no color literals', () => {
  const themes = noComments(read('css/themes.css'));
  const app = noComments(read('css/app.css'));
  const shell = noComments(read('css/shell.css'));
  const defined = new Set();
  for (const src of [themes, app, shell]) for (const m of src.matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);
  for (const m of shell.matchAll(/var\((--[\w-]+)\s*(,?)/g)) {
    if (m[2]) continue;
    assert.ok(defined.has(m[1]), `shell.css uses undefined token ${m[1]}`);
  }
  assert.doesNotMatch(shell, /#[0-9a-f]{3,8}\b(?![\w-])|rgba?\(/i, 'no hex/rgb literals in shell.css');
  assert.doesNotMatch(shell, /url\(|@import|https?:/i);
});

test('the view registry lists every route view and each module has a default export', async () => {
  const { VIEWS, VIEW_META } = await import('../../kch_tracker/static/js/views/index.js');
  const names = ['backlog', 'kanban', 'gantt', 'stats', 'people', 'person', 'feed', 'settings'];
  assert.deepEqual(Object.keys(VIEWS).sort(), [...names].sort());
  assert.deepEqual(Object.keys(VIEW_META).sort(), [...names].sort());
  for (const n of names) {
    const m = await VIEWS[n]();
    assert.equal(typeof m.default, 'function', `views/${n}.js default export`);
  }
  const backlog = await import('../../kch_tracker/static/js/views/backlog.js');
  assert.equal(typeof backlog.TaskTable, 'function', 'backlog.js exports TaskTable (reused by person.js)');
  const login = await import('../../kch_tracker/static/js/views/login.js');
  assert.equal(typeof login.default, 'function');
  // 429 on login (in-app budget or nginx limit_req): how long the button stays disabled
  assert.equal(login.retryAfterSeconds({ status: 429, details: { retry_after: 27 } }), 27);
  assert.equal(login.retryAfterSeconds({ status: 429, details: { retry_after: 1.2 } }), 2);
  assert.equal(login.retryAfterSeconds({ status: 429, details: {} }), 60);
  assert.equal(login.retryAfterSeconds({ status: 429, details: { retry_after: 'soon' } }), 60);
  assert.equal(login.retryAfterSeconds({ status: 429, details: { retry_after: 99999 } }), 3600);
  assert.equal(login.retryAfterSeconds(null), 60);
});

test('shell components are importable in node and export the documented API', async () => {
  const expect = {
    'app.js': ['default', 'App', 'BottomBar', 'RoutedView'],
    'sidebar.js': ['Sidebar', 'useUnreadCount'],
    'topbar.js': ['Topbar', 'Breadcrumbs', 'PageMenu', 'useLastUpdated'],
    'page.js': ['Page', 'Callout', 'usePageFont', 'getPageFont', 'setPageFont', 'pageKeyOf'],
    'database.js': ['DatabaseBlock', 'ViewTabs', 'FilterPills', 'FilterMenu', 'SortMenu', 'DbSearch', 'useSortParam', 'DB_VIEWS'],
    'tag.js': ['Tag', 'StatusTag', 'tagClassFor'],
    'person-chip.js': ['Avatar', 'PersonChip', 'AvatarStack', 'useOnline'],
    'menu.js': ['Portal', 'Popover', 'Menu', 'MenuButton', 'usePopover', 'useLayer', 'useFocusTrap', 'useFocusReturn', 'focusables',
      'SHEET_QUERY', 'isSheetViewport', 'isCoarsePointer'],
    'property-editors.js': ['PropertyValue', 'PropertyEditor', 'EditableCell', 'PropRow', 'commitField', 'isEditable',
      'SelectEditor', 'DateEditor', 'TextEditor', 'fieldWarning', 'displayId'],
    'side-peek.js': ['SidePeek', 'TaskPage', 'TaskActions', 'usePeekList', 'TaskListProvider', 'getPeekList'],
    'quick-find.js': ['QuickFind', 'openQuickFind', 'closeQuickFind', 'toggleQuickFind', 'useQuickFindOpen', 'recordRecent', 'getRecent'],
    'toasts.js': ['Toasts'],
    'conflict-dialog.js': ['ConflictDialog'],
    'connection-status.js': ['ConnectionStatus', 'connectionText'],
    'empty-state.js': ['EmptyState'],
    'skeleton.js': ['Skeleton', 'TableSkeleton', 'PageSkeleton'],
    'toggle.js': ['Toggle'],
    'checkbox.js': ['Checkbox'],
    'new-task.js': ['createTaskWith', 'NewTaskButton', 'NewTaskRow', 'useTemplates', 'requestTitleFocus', 'consumeTitleFocus'],
    'era-picker.js': ['EraPicker', 'CoverPicker', 'EraPickerButton'],
    'theme.js': ['ThemeScope', 'scopeAttrs', 'useEraOf', 'usePersonStyle', 'useMediaQuery', 'useIsMobile', 'installDocumentTheme'],
    'modal.js': ['Modal', 'ConfirmDialog', 'confirmAction'],
    'shared-hooks.js': ['useSharedToday'],
    'memo.js': ['memo', 'shallowProps'],
  };
  const files = readdirSync(STATIC + 'js/components').filter((f) => f.endsWith('.js'));
  for (const f of Object.keys(expect)) assert.ok(files.includes(f), `components/${f} exists`);
  for (const [f, names] of Object.entries(expect)) {
    const m = await import(new URL(`../../kch_tracker/static/js/components/${f}`, import.meta.url).href);
    for (const n of names) assert.ok(n in m, `components/${f} exports ${n}`);
  }
});

test('connectionText: RU sync line for every state', async () => {
  const { connectionText } = await import('../../kch_tracker/static/js/components/connection-status.js');
  assert.deepEqual(connectionText({ status: 'online', pending: 0, mode: 'sse' }).text, 'Синхронизировано');
  assert.match(connectionText({ status: 'online', pending: 0, mode: 'polling' }).title, /опроса/);
  assert.equal(connectionText({ status: 'online', pending: 2 }).text, 'Сохранение… · 2 изменения ждут отправки');
  assert.equal(connectionText({ status: 'connecting', pending: 0 }).text, 'Переподключение…');
  assert.equal(connectionText({ status: 'offline', pending: 3 }).text, 'Офлайн · 3 изменения ждут отправки');
  assert.equal(connectionText({ status: 'offline', pending: 1 }).text, 'Офлайн · 1 изменение ждёт отправки');
  assert.equal(connectionText({ status: 'offline', pending: 0 }).tone, 'offline');
});

test('scopeAttrs: era page attributes (dark eras carry data-theme="dark")', async () => {
  const { scopeAttrs } = await import('../../kch_tracker/static/js/components/theme.js');
  assert.deepEqual(scopeAttrs('lover'), { 'data-era': 'lover' });
  assert.deepEqual(scopeAttrs('reputation'), { 'data-era': 'reputation', 'data-theme': 'dark' });
  assert.deepEqual(scopeAttrs('midnights'), { 'data-era': 'midnights', 'data-theme': 'dark' });
  assert.deepEqual(scopeAttrs('lover', 'dark'), { 'data-era': 'lover', 'data-theme': 'dark' });
  assert.deepEqual(scopeAttrs(null), {});
  assert.deepEqual(scopeAttrs(null, 'light'), { 'data-theme': 'light' });
});

test('memo: skips a re-render while the props are shallow-equal', async () => {
  const { memo, shallowProps } = await import('../../kch_tracker/static/js/components/memo.js');
  const Cell = memo(function Cell() { return null; });
  assert.equal(Cell.displayName, 'Memo(Cell)');
  const inst = new Cell({ task: 1 });
  inst.props = { task: 1, field: 'status' };
  const t = {};
  assert.equal(inst.shouldComponentUpdate({ task: 1, field: 'status' }), false);
  assert.equal(inst.shouldComponentUpdate({ task: 2, field: 'status' }), true);
  assert.equal(inst.shouldComponentUpdate({ task: 1, field: 'status', extra: t }), true);
  assert.ok(shallowProps({ a: t }, { a: t }) && !shallowProps({ a: {} }, { a: {} }));
  const custom = memo(() => null, (a, b) => a.id === b.id);
  const c = new custom({});
  c.props = { id: 1, x: 1 };
  assert.equal(c.shouldComponentUpdate({ id: 1, x: 2 }), false);
});
