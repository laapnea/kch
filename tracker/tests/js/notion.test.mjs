// node --test tests/js/ — notion.js (Notion colors, era page styles) and ui-icons.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  NOTION_COLOR_NAMES, NOTION_COLORS, isNotionColor, notionColor, notionColorName, notionColorHex,
  tagClass, tagColorClass, avatarClass, ERA_STYLES, ERA_STYLE_LIST, DEFAULT_PAGE_STYLE, eraStyle, personStyle, eraPageAttrs,
  pageFontClass, initials,
} from '../../kch_tracker/static/js/core/notion.js';
import { ERA_IDS, ERAS } from '../../kch_tracker/static/js/core/eras.js';
import { UiIcon, UI_ICONS, UI_ICON_NAMES, uiIconMarkup } from '../../kch_tracker/static/js/components/ui-icons.js';

const HEX = /^#[0-9A-F]{6}$/;

test('NOTION_COLORS: 10 names in Notion order with the Russian «Цвета» labels', () => {
  assert.deepEqual([...NOTION_COLOR_NAMES], ['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red']);
  assert.deepEqual(NOTION_COLORS.map((c) => c.name), [...NOTION_COLOR_NAMES]);
  assert.deepEqual(NOTION_COLORS.map((c) => c.label),
    ['По умолчанию', 'Серый', 'Коричневый', 'Оранжевый', 'Жёлтый', 'Зелёный', 'Синий', 'Фиолетовый', 'Розовый', 'Красный']);
  for (const c of NOTION_COLORS) {
    for (const scheme of ['light', 'dark']) {
      for (const k of ['bg', 'fg', 'text', 'block']) assert.match(c[scheme][k], HEX, `${c.name}.${scheme}.${k}`);
    }
  }
  assert.equal(notionColor('blue').light.bg, '#D3E5EF');
  assert.equal(notionColor('blue').dark.bg, '#28456C');
  assert.equal(notionColor('nope'), null);
  assert.ok(isNotionColor('pink'));
  assert.ok(!isNotionColor('Pink'));
  assert.ok(Object.isFrozen(NOTION_COLORS) && Object.isFrozen(NOTION_COLORS[0].light));
});

test('notionColorName: every Google-sheet dictionary color maps to a sensible Notion color', () => {
  const SHEET = {
    '#E8EAED': 'gray',   // status Backlog
    '#C9DAF8': 'blue',   // In Progress
    '#F4CCCC': 'red',    // Blocked
    '#FFF2CC': 'yellow', // Review / Режимы работы
    '#D9EAD3': 'green',  // Done
    '#EFEFEF': 'gray',   // Cancelled
    '#F9CFE3': 'pink',   // КЧ МК / КЧ БФ
    '#F4A9A8': 'red',    // КЧ ММ / Планировщик
    '#A4C2F4': 'blue',   // Марафон
    '#FFE599': 'yellow', // Автоматизация AdminPEX
    '#DEEAF6': 'blue',   // Ad-hoc КЧ ММ
    '#D9D2E9': 'purple', // Прочие задачи
    '#B7E1CD': 'green',  // Доступы
    '#D0E0E3': 'blue',   // Инфраструктура / Наем / Образовательный проекты
  };
  for (const [hex, name] of Object.entries(SHEET)) {
    assert.equal(notionColorName(hex), name, hex);
    assert.equal(notionColorName(hex.toLowerCase()), name, hex + ' lowercase');
  }
});

test('notionColorName: null / invalid / grey / white / names / other formats', () => {
  for (const v of [null, undefined, '', 'garbage', '#12', 42, {}]) assert.equal(notionColorName(v), 'default', String(v));
  assert.equal(notionColorName('#FFFFFF'), 'default');
  assert.equal(notionColorName('#FAFAFA'), 'default');
  assert.equal(notionColorName('#808080'), 'gray');
  assert.equal(notionColorName('#2F2F2F'), 'gray');
  assert.equal(notionColorName('#000'), 'gray');
  assert.equal(notionColorName('blue'), 'blue');
  assert.equal(notionColorName('f00'), 'red');
  assert.equal(notionColorName('#C9DAF8FF'), 'blue');
  assert.equal(notionColorName('rgb(201, 218, 248)'), 'blue');
  assert.equal(notionColorName('rgba(35, 131, 226, .5)'), 'blue');
  assert.equal(notionColorName('rgba(227, 226, 224, .5)'), 'default'); // spec default tag bg
});

test('notionColorName: hue families (primaries and Google palette shades)', () => {
  const CASES = {
    '#FF0000': 'red', '#E06666': 'red', '#DD7E6B': 'red', '#E6B8AF': 'red',
    '#FFA500': 'orange', '#F6B26B': 'orange', '#FCE5CD': 'orange', '#E69138': 'orange',
    '#FFFF00': 'yellow', '#FFD966': 'yellow', '#FFD700': 'yellow',
    '#00FF00': 'green', '#93C47D': 'green', '#6AA84F': 'green', '#0F7B6C': 'green',
    '#0000FF': 'blue', '#6FA8DC': 'blue', '#00FFFF': 'blue', '#3D85C6': 'blue',
    '#800080': 'pink', '#8E7CC3': 'purple', '#B4A7D6': 'purple', '#9900FF': 'purple',
    '#FF69B4': 'pink', '#C27BA0': 'pink', '#EAD1DC': 'pink',
    '#8B4513': 'brown', '#DDD0C8': 'brown', '#EEE0DA': 'brown', '#5C3317': 'brown',
  };
  for (const [hex, name] of Object.entries(CASES)) assert.equal(notionColorName(hex), name, hex);
});

test('round trips: stored hex → name, and every Notion hex maps back to its own name', () => {
  for (const c of NOTION_COLORS) {
    assert.equal(notionColorHex(c.name), c.light.bg);
    assert.equal(notionColorName(notionColorHex(c.name)), c.name, `light bg of ${c.name}`);
    assert.equal(notionColorName(c.dark.bg), c.name, `dark bg of ${c.name}`);
    if (c.name !== 'default') assert.equal(notionColorName(c.light.text), c.name, `text of ${c.name}`);
  }
  assert.equal(notionColorHex('green'), '#DBEDDB');
  assert.equal(notionColorHex('nope'), null);
  assert.equal(notionColorHex(null), null);
});

test('tagClass / tagColorClass / avatarClass', () => {
  assert.equal(tagClass('#C9DAF8'), 'tag tag--blue');
  assert.equal(tagClass(null), 'tag tag--default');
  assert.equal(tagClass('#E8EAED'), 'tag tag--gray');
  assert.equal(tagColorClass('#D9EAD3'), 'tag--green');
  assert.equal(avatarClass('pink'), 'avatar avatar--pink');
  assert.equal(avatarClass('#FF0000'), 'avatar avatar--default');
});

test('ERA_STYLES: one style per eras.js ERA_ID, consistent with NOTION.md §5', () => {
  assert.deepEqual(Object.keys(ERA_STYLES).sort(), [...ERA_IDS].sort());
  assert.deepEqual(ERA_STYLE_LIST.map((s) => s.id), [...ERA_IDS], 'ERA_STYLE_LIST keeps the eras.js order');
  const SPEC = {
    debut: ['default', 'green', 'light'], fearless: ['serif', 'yellow', 'light'], speaknow: ['default', 'purple', 'light'],
    red: ['default', 'red', 'light'], 1989: ['default', 'blue', 'light'], reputation: ['serif', 'gray', 'dark'],
    lover: ['default', 'pink', 'light'], folklore: ['serif', 'gray', 'light'], evermore: ['serif', 'brown', 'light'],
    midnights: ['default', 'purple', 'dark'], ttpd: ['mono', 'default', 'light'], showgirl: ['default', 'orange', 'light'],
  };
  const ICONS = { debut: '🤠', fearless: '✨', speaknow: '💜', red: '🧣', 1989: '🕊️', reputation: '🐍', lover: '💗', folklore: '🌲', evermore: '🍂', midnights: '🌙', ttpd: '🖋️', showgirl: '🧡' };
  for (const e of ERAS) {
    const s = ERA_STYLES[e.id];
    assert.equal(s.id, e.id);
    assert.equal(s.cover, '--cover-' + e.id);
    assert.deepEqual([s.font, s.accent, s.scheme], SPEC[e.id], e.id);
    assert.equal(s.icon, ICONS[e.id]);
    assert.equal(s.scheme, e.dark ? 'dark' : 'light', `${e.id} scheme vs eras.js dark flag`);
    assert.ok(isNotionColor(s.accent));
    assert.equal(s.name, e.name);
    assert.equal(s.year, e.year);
    assert.ok(s.label && s.short && s.short.length <= 20, `${e.id} label / short`);
    assert.ok(Object.isFrozen(s));
  }
  // display names: the self-titled debut must not read like a person's name; long titles have short forms
  assert.deepEqual([ERA_STYLES.debut.label, ERA_STYLES.ttpd.short, ERA_STYLES.showgirl.short, ERA_STYLES.red.label], ['Debut', 'TTPD', 'Showgirl', 'Red']);
  const icons = ERA_IDS.map((id) => ERA_STYLES[id].icon);
  assert.equal(new Set(icons).size, icons.length, 'era icons are distinct');
});

test('eraStyle / personStyle / eraPageAttrs / pageFontClass / initials', () => {
  assert.equal(eraStyle('lover'), ERA_STYLES.lover);
  assert.equal(eraStyle('nope'), DEFAULT_PAGE_STYLE);
  assert.equal(eraStyle(undefined), DEFAULT_PAGE_STYLE);
  assert.equal(eraStyle('toString'), DEFAULT_PAGE_STYLE);
  assert.equal(DEFAULT_PAGE_STYLE.cover, '--cover-default');
  assert.equal(personStyle('Иван', { person: [{ value: 'Иван', extra: {} }] }).id, 'reputation');
  assert.equal(personStyle({ value: 'Иван', extra: { era: 'ttpd' } }).id, 'ttpd');
  assert.deepEqual(eraPageAttrs('reputation'), { 'data-era': 'reputation', 'data-theme': 'dark' });
  assert.deepEqual(eraPageAttrs('midnights'), { 'data-era': 'midnights', 'data-theme': 'dark' });
  assert.deepEqual(eraPageAttrs('lover'), { 'data-era': 'lover', 'data-theme': undefined });
  assert.deepEqual(eraPageAttrs('nope'), {});
  assert.equal(pageFontClass('serif'), 'page--serif');
  assert.equal(pageFontClass('mono'), 'page--mono');
  assert.equal(pageFontClass('default'), '');
  assert.equal(initials('Аида'), 'А');
  assert.equal(initials('анна петрова'), 'АП');
  assert.equal(initials('a.arslanova'), 'AA');
  assert.equal(initials(''), '?');
  assert.equal(initials(null), '?');
});

test('notion.js is pure (no DOM / preact)', () => {
  const src = readFileSync(fileURLToPath(new URL('../../kch_tracker/static/js/core/notion.js', import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\b(document|window|localStorage|preact|h\.js)\b/);
});

// ── ui-icons.js ────────────────────────────────────────────────────────────────────────────
const REQUIRED_ICONS = ['search', 'inbox', 'updates', 'settings', 'chevron-right', 'chevron-down', 'chevron-left', 'double-chevron-left',
  'collapse', 'plus', 'more-horizontal', 'filter', 'sort', 'table', 'board', 'timeline', 'chart', 'people', 'user', 'calendar', 'text',
  'title', 'select', 'checkbox', 'link', 'clock', 'arrow-up-right', 'expand', 'close', 'trash', 'archive', 'restore', 'copy',
  'download', 'upload', 'sun', 'moon', 'monitor', 'menu', 'cloud-off', 'refresh', 'drag-handle', 'external', 'check', 'warning',
  'eye', 'history', 'sparkles', 'home'];

function flat(children) {
  return [children].flat(Infinity).filter((c) => c && typeof c === 'object');
}

test('ui-icons: every required icon exists with valid path data', () => {
  for (const n of REQUIRED_ICONS) assert.ok(UI_ICONS[n] && UI_ICONS[n].length, n);
  for (const n of UI_ICON_NAMES) {
    for (const s of UI_ICONS[n]) {
      assert.match(s.d, /^M[-\d.,\sMmLlHhVvCcSsQqTtAaZz]+$/, n);
      assert.doesNotMatch(s.d, /NaN|undefined|Infinity/, n);
      assert.equal(typeof s.fill, 'boolean');
    }
  }
});

test('ui-icons: UiIcon renders a 1.5 px stroke svg; decorative by default, labelled with title', () => {
  const v = UiIcon({ name: 'search' });
  assert.equal(v.type, 'svg');
  assert.equal(v.props.width, 16);
  assert.equal(v.props.viewBox, '0 0 20 20');
  assert.equal(v.props.stroke, 'currentColor');
  assert.equal(v.props['stroke-width'], 1.5);
  assert.equal(v.props.fill, 'none');
  assert.equal(v.props['aria-hidden'], 'true');
  assert.match(v.props.class, /\bui-icon\b/);
  assert.match(v.props.class, /\bui-icon--search\b/);
  assert.equal(flat(v.props.children).filter((c) => c.type === 'path').length, UI_ICONS.search.length);

  const t = UiIcon({ name: 'table', size: 20, title: 'Таблица', class: 'x' });
  assert.equal(t.props.role, 'img');
  assert.equal(t.props['aria-hidden'], undefined);
  assert.equal(t.props.width, 20);
  assert.match(t.props.class, /\bx\b/);
  assert.ok(flat(t.props.children).some((c) => c.type === 'title'));

  const dots = UiIcon({ name: 'more-horizontal' });
  assert.ok(flat(dots.props.children).every((c) => c.props.fill === 'currentColor'), 'dots are filled');

  const u = UiIcon({ name: 'no-such-icon' });
  assert.equal(u.type, 'svg');
  assert.equal(flat(u.props.children).filter((c) => c.type === 'path').length, 0);
});

test('ui-icons: uiIconMarkup mirrors UiIcon as a string', () => {
  const s = uiIconMarkup('check', { size: 18, title: 'Готово <ok>' });
  assert.match(s, /^<svg class="ui-icon ui-icon--check" width="18" height="18" viewBox="0 0 20 20"/);
  assert.match(s, /role="img"/);
  assert.match(s, /<title>Готово &lt;ok&gt;<\/title>/);
  assert.match(uiIconMarkup('plus'), /aria-hidden="true"/);
  assert.equal((uiIconMarkup('drag-handle').match(/<path/g) || []).length, 6);
});
