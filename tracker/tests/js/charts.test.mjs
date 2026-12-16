// node --test tests/js/ — pure helpers of the «Статистика» view: views/charts.js (chart math, palette slots, labels)
// and the exported helpers of views/stats.js (scope, table links, KPI cards, data-quality rows).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  niceTicks, shareText, heatStep, statusSlots, slotVar, OTHER_SLOT, weekLabel, weekRangeText, nearestIndex, xLabelEvery,
  VIZ_PALETTE, VIZ_SEQ,
} from '../../kch_tracker/static/js/views/charts.js';
import {
  statsScope, scopeTasks, tableHref, statusGroups, statCards, qualityRows,
} from '../../kch_tracker/static/js/views/stats.js';
import { computeStats } from '../../kch_tracker/static/js/core/stats.js';
import { NONE, paramsToFilters, contrastRatio, emptyFilters, applyFilters } from '../../kch_tracker/static/js/core/model.js';

const STATIC = fileURLToPath(new URL('../../kch_tracker/static/', import.meta.url));
const read = (rel) => readFileSync(STATIC + rel, 'utf8');
const NBSP = ' ';

// ─── chart math ──────────────────────────────────────────────────────────────

test('niceTicks: clean 1/2/5 steps, integer ticks, top ≥ max, degenerate input', () => {
  assert.deepEqual(niceTicks(10), { top: 10, step: 5, ticks: [0, 5, 10] });
  assert.deepEqual(niceTicks(7), { top: 8, step: 2, ticks: [0, 2, 4, 6, 8] });
  assert.deepEqual(niceTicks(3), { top: 3, step: 1, ticks: [0, 1, 2, 3] });
  assert.deepEqual(niceTicks(1), { top: 1, step: 1, ticks: [0, 1] });
  const big = niceTicks(1234);
  assert.equal(big.step, 500);
  assert.equal(big.top, 1500);
  assert.ok(big.ticks.every((t) => Number.isInteger(t)));
  for (const bad of [0, -3, NaN, undefined, null]) assert.deepEqual(niceTicks(bad), { top: 1, step: 1, ticks: [0, 1] });
  for (let m = 1; m < 200; m += 7) {
    const t = niceTicks(m);
    assert.ok(t.top >= m && t.ticks.length <= 6 && t.ticks[0] === 0 && t.ticks.at(-1) === t.top, `max ${m}`);
  }
});

test('shareText: rounded percent with a non-breaking space, tiny and empty shares', () => {
  assert.equal(shareText(20, 74), '27' + NBSP + '%');
  assert.equal(shareText(74, 74), '100' + NBSP + '%');
  assert.equal(shareText(1, 400), '<1' + NBSP + '%');
  assert.equal(shareText(0, 10), '0' + NBSP + '%');
  assert.equal(shareText(3, 0), '0' + NBSP + '%');
});

test('heatStep: 0 for empty cells, 1..4 by share of the max', () => {
  assert.equal(heatStep(0, 5), 0);
  assert.equal(heatStep(1, 5), 1);
  assert.equal(heatStep(2, 5), 2);
  assert.equal(heatStep(3, 5), 3);
  assert.equal(heatStep(5, 5), 4);
  assert.equal(heatStep(1, 100), 1); // any non-zero count is visible
  assert.equal(heatStep(4, 0), 0);
});

test('nearestIndex snaps the crosshair to the closest point; xLabelEvery thins crowded axis labels', () => {
  assert.equal(nearestIndex(30, 30, 50, 12), 0);
  assert.equal(nearestIndex(54, 30, 50, 12), 0);
  assert.equal(nearestIndex(56, 30, 50, 12), 1);
  assert.equal(nearestIndex(-100, 30, 50, 12), 0);
  assert.equal(nearestIndex(9999, 30, 50, 12), 11);
  assert.equal(nearestIndex(5, 0, 0, 1), 0);
  assert.equal(nearestIndex(5, 0, 10, 0), -1);
  assert.equal(xLabelEvery(12, 600, 46), 1); // 54 px per step
  assert.equal(xLabelEvery(12, 270, 46), 2); // phone: 24.5 px per step
  assert.equal(xLabelEvery(12, 110, 46), 5);
  assert.equal(xLabelEvery(1, 100), 1);
});

test('week labels: day + short month; ranges inside / across months; the current week', () => {
  assert.equal(weekLabel('2026-07-13'), '13' + NBSP + 'июл');
  assert.equal(weekLabel('2026-05-04'), '4' + NBSP + 'мая');
  assert.equal(weekLabel(''), '');
  assert.equal(weekRangeText('2026-09-21', '2026-09-30'), '21–27' + NBSP + 'сен');
  assert.equal(weekRangeText('2026-08-31', '2026-09-30'), '31' + NBSP + 'авг – 6' + NBSP + 'сен');
  assert.equal(weekRangeText('2026-09-28', '2026-09-30'), 'эта неделя');
  assert.equal(weekRangeText('2026-09-28', '2026-10-04'), 'эта неделя'); // Sunday still belongs to it
});

// ─── palette slots ───────────────────────────────────────────────────────────

const S = (value, sort_order, extra = {}) => ({ kind: 'status', value, sort_order, active: true, final: false, color: null, extra: {}, ...extra });

test('statusSlots: dictionary order over ALL items (inactive too), a 9th status folds into Other', () => {
  const dicts = {
    status: [S('Review', 4), S('Backlog', 1), S('Old', 2, { active: false }), S('In Progress', 3),
      S('Done', 5, { final: true }), S('S6', 6), S('S7', 7), S('S8', 8), S('S9', 9)],
  };
  const slots = statusSlots(dicts);
  assert.deepEqual([...slots.entries()], [
    ['Backlog', 0], ['Old', 1], ['In Progress', 2], ['Review', 3], ['Done', 4], ['S6', 5], ['S7', 6], ['S8', 7], ['S9', OTHER_SLOT],
  ]);
  // filtering the tasks never changes a status's color: slots depend on the dictionary only
  assert.equal(slotVar(slots.get('Review')), 'var(--viz-4)');
  assert.equal(slotVar(OTHER_SLOT), 'var(--viz-other)');
  assert.equal(slotVar(8), 'var(--viz-other)');
  assert.equal(statusSlots({}).size, 0);
});

// ─── palette ↔ css ───────────────────────────────────────────────────────────

function blockTokens(css, selectorStart) {
  const i = css.indexOf(selectorStart);
  assert.ok(i >= 0, `block ${selectorStart}`);
  const body = css.slice(css.indexOf('{', i) + 1, css.indexOf('}', i));
  return Object.fromEntries([...body.matchAll(/(--viz-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

test('stats.css declares the documented palette for light, dark (explicit + OS) with the themes.css scoping', () => {
  const css = read('css/views/stats.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const light = blockTokens(css, ':root,\n[data-theme="light"]');
  const dark = blockTokens(css, ':root[data-theme="dark"],');
  const os = blockTokens(css, ':root:not([data-theme="light"]):not([data-theme="dark"])');
  assert.match(css, /\[data-era="reputation"\]:not\(\[data-theme="light"\]\),\s*\[data-era="midnights"\]:not\(\[data-theme="light"\]\)\s*\{/);
  VIZ_PALETTE.light.forEach((hex, i) => assert.equal(light[`--viz-${i + 1}`], hex, `light slot ${i + 1}`));
  VIZ_PALETTE.dark.forEach((hex, i) => assert.equal(dark[`--viz-${i + 1}`], hex, `dark slot ${i + 1}`));
  VIZ_SEQ.light.forEach((hex, i) => assert.equal(light[`--viz-seq-${i + 1}`], hex));
  VIZ_SEQ.dark.forEach((hex, i) => assert.equal(dark[`--viz-seq-${i + 1}`], hex));
  assert.equal(light['--viz-other'], VIZ_PALETTE.otherLight);
  assert.equal(dark['--viz-other'], VIZ_PALETTE.otherDark);
  assert.deepEqual(os, dark, 'the OS-dark block must equal the explicit dark block');
  // every var() the view css uses is defined somewhere (themes.css, app.css or stats.css itself)
  const defined = new Set();
  for (const src of [read('css/themes.css'), read('css/app.css'), css]) for (const m of src.matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);
  const inline = new Set(['--k', '--f']); // set per mark by charts.js (style=…)
  for (const m of css.matchAll(/var\((--[\w-]+)\s*(,?)/g)) if (!m[2] && !inline.has(m[1])) assert.ok(defined.has(m[1]), `undefined token ${m[1]}`);
  // hex literals only inside the three token blocks (layout uses theme tokens)
  const outside = css.replace(/:root,\s*\[data-theme="light"\]\s*\{[^}]*\}/, '').replace(/:root\[data-theme="dark"\],[^{]*\{[^}]*\}/, '')
    .replace(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root[^{]*\{[^}]*\}\s*\}/, '');
  assert.doesNotMatch(outside, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'color literals outside the --viz-* token blocks');
  assert.doesNotMatch(css, /url\(|@import|https?:/i);
});

test('palette marks clear 3:1 on their surface; the heat ramp keeps body text ≥ 4.5:1 and grows monotonically', () => {
  for (const hex of [...VIZ_PALETTE.light, VIZ_PALETTE.otherLight]) assert.ok(contrastRatio(hex, '#FFFFFF') >= 3, `light ${hex}`);
  for (const hex of [...VIZ_PALETTE.dark, VIZ_PALETTE.otherDark]) assert.ok(contrastRatio(hex, '#191919') >= 3, `dark ${hex}`);
  for (const hex of VIZ_SEQ.light) assert.ok(contrastRatio(hex, '#37352F') >= 4.5, `light seq ${hex}`);
  // dark --text is rgba(255,255,255,.81): composite it over the cell
  const over = (hex, a) => '#' + [1, 3, 5].map((i) => Math.round(255 * a + parseInt(hex.slice(i, i + 2), 16) * (1 - a))
    .toString(16).padStart(2, '0')).join('');
  for (const hex of VIZ_SEQ.dark) assert.ok(contrastRatio(hex, over(hex, 0.81)) >= 4.5, `dark seq ${hex}`);
  const lum = (h) => contrastRatio(h, '#000000');
  for (let i = 1; i < 4; i++) {
    assert.ok(lum(VIZ_SEQ.light[i]) < lum(VIZ_SEQ.light[i - 1]), 'light ramp: more = darker');
    assert.ok(lum(VIZ_SEQ.dark[i]) > lum(VIZ_SEQ.dark[i - 1]), 'dark ramp: more = brighter (anchor flips)');
  }
});

// ─── stats view helpers ──────────────────────────────────────────────────────

const DICTS = {
  status: [S('Backlog', 1), S('In Progress', 2), S('Blocked', 3), S('Review', 4), S('Done', 5, { final: true, color: '#D9EAD3' }),
    S('Cancelled', 6, { final: true })],
  stream: [{ kind: 'stream', value: 'Альфа', sort_order: 1, active: true }, { kind: 'stream', value: 'Бета', sort_order: 2, active: true }],
  person: [{ kind: 'person', value: 'Аня', sort_order: 1, active: true, extra: {} }, { kind: 'person', value: 'Боря', sort_order: 2, active: true, extra: {} }],
  type: [], priority: [],
};
let n = 0;
const T = (o) => {
  n += 1;
  return {
    id: 'T-' + n, num: n, title: 't' + n, stream: null, type: null, status: null, owner: null, priority: null, start_date: null,
    end_date: null, deadline: null, archived: false, rank: n, version: 1, created_at: '2026-09-01T09:00:00.000Z', closed_at: null, ...o,
  };
};
const TODAY = '2026-09-30';
const TASKS = [
  T({ stream: 'Альфа', status: 'In Progress', owner: 'Аня', deadline: '2026-09-29' }),
  T({ stream: 'Альфа', status: 'Blocked', owner: 'Аня', deadline: '2026-10-02' }),
  T({ stream: 'Бета', status: 'Blocked', owner: 'Боря' }),
  T({ stream: 'Бета', status: 'Review', owner: 'Боря', deadline: '2026-10-05' }),
  T({ stream: null, status: null, owner: null }),
  T({ stream: 'Альфа', status: 'Done', owner: 'Аня', closed_at: '2026-09-29T10:00:00.000Z' }),
  T({ stream: 'Альфа', status: 'Done', owner: 'Аня', archived: true, closed_at: '2026-09-28T10:00:00.000Z' }),
];

test('statsScope / scopeTasks: stream + owner lists, archived kept for computeStats, «only» narrows', () => {
  const scope = statsScope(paramsToFilters('stream=Альфа&status=Review&archived=show'));
  assert.deepEqual(scope, { stream: ['Альфа'], owner: [], archived: 'show' }); // other filter keys are not the stats scope
  const all = scopeTasks(TASKS, statsScope(emptyFilters()), DICTS, TODAY);
  assert.equal(all.list.length, 7, 'archived tasks stay in the list (history metrics need them)');
  assert.equal(all.includeArchived, false);
  const a = scopeTasks(TASKS, scope, DICTS, TODAY);
  assert.deepEqual(a.list.map((t) => t.id), ['T-1', 'T-2', 'T-6', 'T-7']);
  assert.equal(a.includeArchived, true);
  const none = scopeTasks(TASKS, { stream: [NONE], owner: [], archived: 'hide' }, DICTS, TODAY);
  assert.deepEqual(none.list.map((t) => t.id), ['T-5']);
  const only = scopeTasks(TASKS, { stream: [], owner: [], archived: 'only' }, DICTS, TODAY);
  assert.deepEqual(only.list.map((t) => t.id), ['T-7']);
});

test('tableHref: the backlog filtered like the stats scope (+ patch, sort) — round-trips through the router params', () => {
  const scope = { stream: ['Альфа', 'Бета, Гамма'], owner: [NONE], archived: 'show' };
  const href = tableHref(scope, { status: ['Blocked'] }, '-updated_at');
  assert.ok(href.startsWith('#/backlog?'));
  const q = new URLSearchParams(href.split('?')[1]);
  assert.equal(q.get('sort'), '-updated_at');
  const f = paramsToFilters(q);
  assert.deepEqual(f.stream, ['Альфа', 'Бета, Гамма']);
  assert.deepEqual(f.owner, [NONE]);
  assert.deepEqual(f.status, ['Blocked']);
  assert.equal(f.archived, 'show');
  assert.equal(tableHref({ stream: [], owner: [], archived: 'hide' }), '#/backlog');
  assert.equal(tableHref({ stream: [], owner: [], archived: 'hide' }, { quality: 'no_dates' }), '#/backlog?quality=no_dates');
  assert.equal(tableHref({ stream: [], owner: [], archived: 'hide' }, { overdue: true }), '#/backlog?overdue=1');
});

test('statusGroups: open (incl. «Без статуса») vs final, and the roles behind the KPI cards', () => {
  const s = computeStats(TASKS, DICTS, TODAY);
  const g = statusGroups(s.byStatus, DICTS);
  assert.deepEqual(g.open, ['Backlog', 'In Progress', 'Blocked', 'Review', NONE]);
  assert.deepEqual(g.final, ['Done', 'Cancelled']);
  assert.deepEqual(g.progress, ['In Progress']);
  assert.deepEqual(g.blocked, ['Blocked']);
  assert.deepEqual(g.review, ['Review']);
});

test('statCards: numbers are computeStats numbers; links reproduce them in the table', () => {
  const scope = statsScope(emptyFilters());
  const { list, includeArchived } = scopeTasks(TASKS, scope, DICTS, TODAY);
  const s = computeStats(list, DICTS, TODAY, { includeArchived });
  const live = list.filter((t) => !t.archived);
  const cards = statCards(s, { scope, dicts: DICTS, today: TODAY, live });
  const by = Object.fromEntries(cards.map((c) => [c.key, c]));
  assert.deepEqual(cards.map((c) => c.key), ['active', 'inProgress', 'blocked', 'review', 'overdue', 'dueWeek', 'closedThisWeek']);
  assert.equal(cards.filter((c) => c.hero).length, 1, 'exactly one hero figure');
  assert.equal(by.active.value, 5); // 6 non-archived − 1 Done
  assert.equal(by.active.sub, 'из 6 задач · выполнено 1');
  assert.equal(by.inProgress.value, 1);
  assert.equal(by.blocked.value, 2);
  assert.equal(by.blocked.sub, 'T-2, T-3');
  assert.equal(by.review.value, 1);
  assert.equal(by.review.sub, 'T-4');
  assert.equal(by.overdue.value, 1);
  assert.equal(by.overdue.sub, 'самая давняя — 1 дн.');
  assert.equal(by.dueWeek.value, 2);
  assert.equal(by.dueWeek.sub, 'ближайший: через 2 дн.');
  assert.equal(by.closedThisWeek.value, 1, 'archived closures only «С архивом» (like every other card)');
  assert.equal(by.closedThisWeek.sub, 'с пн 28' + NBSP + 'сен · создано 0');
  assert.equal(by.blocked.color, 'red');
  assert.equal(by.closedThisWeek.color, 'green');
  const f = (href) => paramsToFilters(new URLSearchParams(href.split('?')[1] || ''));
  assert.deepEqual(f(by.active.href).status, ['Backlog', 'In Progress', 'Blocked', 'Review', NONE]);
  assert.deepEqual(f(by.inProgress.href).status, ['In Progress']);
  assert.equal(f(by.overdue.href).overdue, true);
  assert.match(by.dueWeek.href, /sort=deadline/);
  assert.equal(f(by.dueWeek.href).dueWeek, true, 'the card links to the exact «Дедлайн ≤ 7 дн.» filter');
  assert.deepEqual(f(by.dueWeek.href).status, []);
  assert.equal(applyFilters(TASKS, f(by.dueWeek.href), DICTS, TODAY).length, by.dueWeek.value, 'the link reproduces the number');
  assert.equal(new URLSearchParams(by.closedThisWeek.href.split('?')[1]).get('sort'), '-closed_at');
  // the exact filter (closed since Monday, the page's archive mode) — the table shows the same N tasks
  assert.equal(f(by.closedThisWeek.href).closedWeek, true);
  assert.equal(f(by.closedThisWeek.href).archived, 'hide');
  assert.deepEqual(f(by.closedThisWeek.href).status, []);
  assert.equal(applyFilters(TASKS, f(by.closedThisWeek.href), DICTS, TODAY).length, by.closedThisWeek.value, 'the link reproduces the number');
  // «С архивом»: the card and its link both count the archived closure
  const scopeA = statsScope({ ...emptyFilters(), archived: 'show' });
  const sa = scopeTasks(TASKS, scopeA, DICTS, TODAY);
  const ca = Object.fromEntries(statCards(computeStats(sa.list, DICTS, TODAY, { includeArchived: sa.includeArchived }),
    { scope: scopeA, dicts: DICTS, today: TODAY, live: sa.list }).map((c) => [c.key, c]));
  assert.equal(ca.closedThisWeek.value, 2);
  assert.equal(applyFilters(TASKS, f(ca.closedThisWeek.href), DICTS, TODAY).length, 2);
  // one Russian vocabulary on the cards; the status names are in the card's title
  assert.deepEqual([by.inProgress.label, by.blocked.label, by.review.label], ['В работе', 'Заблокировано', 'На ревью']);
  assert.equal(by.blocked.title, 'Статус: Blocked');
  // nothing to report → friendly sub lines
  const empty = computeStats([], DICTS, TODAY);
  const e = Object.fromEntries(statCards(empty, { scope, dicts: DICTS, today: TODAY }).map((c) => [c.key, c]));
  assert.equal(e.blocked.sub, 'блокеров нет');
  assert.equal(e.overdue.sub, 'всё в срок');
  assert.equal(e.dueWeek.sub, 'на неделе дедлайнов нет');
});

test('qualityRows: the sheet checks in order, each a link to ?quality=…, «В архиве» → ?archived=only', () => {
  const scope = { stream: ['Альфа'], owner: [], archived: 'hide' };
  const s = computeStats(TASKS, DICTS, TODAY);
  const rows = qualityRows(s, scope);
  assert.deepEqual(rows.map((r) => r.key), ['noStatus', 'noStream', 'noOwner', 'noDates', 'deadlineBeforeEnd', 'endBeforeStart', 'archived']);
  assert.deepEqual(rows.map((r) => r.label), ['Без статуса', 'Без стрима', 'Без ответственного', 'Без сроков', 'Дедлайн раньше конца',
    'Конец раньше начала', 'В архиве']);
  const q = (r) => paramsToFilters(new URLSearchParams(r.href.split('?')[1]));
  assert.equal(q(rows[0]).quality, 'no_status');
  assert.deepEqual(q(rows[0]).stream, ['Альфа'], 'the stats scope is kept');
  assert.equal(q(rows[3]).quality, 'no_dates');
  assert.equal(q(rows[6]).archived, 'only');
  assert.equal(rows[6].value, 1);
  assert.equal(rows[0].value, s.quality.noStatus);
});
