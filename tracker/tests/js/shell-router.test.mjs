// node --test tests/js/  — router.js pure parsing / building (no DOM).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseHash, splitHash, buildHash, mergeQuery, routePath, hrefFor, personHref, resolveRoute, toHash,
  filtersPatch, FILTER_KEYS, DEFAULT_PATH,
} from '../../kch_tracker/static/js/core/router.js';
import { paramsToFilters, emptyFilters } from '../../kch_tracker/static/js/core/model.js';

test('default, empty and unknown hashes → backlog (unknown flagged, canonical hash)', () => {
  for (const h of ['', '#', '#/', '/', '#//']) {
    const r = parseHash(h);
    assert.equal(r.name, 'backlog', h);
    assert.equal(r.path, DEFAULT_PATH);
    assert.equal(r.hash, '#/backlog');
    assert.equal(r.unknown, undefined);
  }
  const u = parseHash('#/nope/deeper?owner=%D0%90%D0%B8%D0%B4%D0%B0');
  assert.equal(u.name, 'backlog');
  assert.equal(u.unknown, true);
  assert.equal(u.hash, '#/backlog?owner=%D0%90%D0%B8%D0%B4%D0%B0'); // query kept
  assert.equal(parseHash('#/Backlog').unknown, true); // case-sensitive
});

test('simple routes', () => {
  for (const n of ['backlog', 'kanban', 'gantt', 'stats', 'people', 'feed', 'settings', 'me']) {
    const r = parseHash('#/' + n);
    assert.equal(r.name, n);
    assert.deepEqual(r.params, {});
    assert.equal(r.hash, '#/' + n);
  }
  assert.equal(parseHash('#/kanban/').name, 'kanban'); // trailing slash tolerated
  assert.equal(parseHash('kanban').name, 'kanban');     // without '#/'
});

test('person pages decode the name; settings sections', () => {
  const r = parseHash('#/people/%D0%90%D0%B8%D0%B4%D0%B0');
  assert.equal(r.name, 'person');
  assert.deepEqual(r.params, { name: 'Аида' });
  assert.equal(parseHash('#/people/Андрей').params.name, 'Андрей');
  assert.equal(parseHash('#/people/%E0%A4%A').params.name, '%E0%A4%A'); // malformed escape → raw
  assert.equal(parseHash('#/people/a/b').unknown, true);
  assert.equal(parseHash('#/people/%20').unknown, true); // blank name
  const s = parseHash('#/settings/dicts');
  assert.equal(s.name, 'settings');
  assert.deepEqual(s.params, { section: 'dicts' });
});

test('query: task / full / arbitrary params', () => {
  const r = parseHash('#/gantt?task=T-12&full=1&scale=week');
  assert.equal(r.taskId, 'T-12');
  assert.equal(r.full, true);
  assert.equal(r.query.get('scale'), 'week');
  assert.equal(r.search, 'task=T-12&full=1&scale=week');
  const n = parseHash('#/gantt?full=1');
  assert.equal(n.taskId, null);
  assert.equal(n.full, false); // full only means something with a task
});

test('resolveRoute maps #/me to the user\'s person page', () => {
  const r = resolveRoute(parseHash('#/me?task=T-1'), 'Аида');
  assert.equal(r.name, 'person');
  assert.deepEqual(r.params, { name: 'Аида' });
  assert.equal(r.alias, 'me');
  assert.equal(r.taskId, 'T-1');
  const b = parseHash('#/backlog');
  assert.equal(resolveRoute(b, 'Аида'), b); // untouched
});

test('mergeQuery: null/undefined/""/false/[] delete, true → 1, arrays joined', () => {
  const q = mergeQuery('a=1&b=2&c=3&d=4&e=5', { a: null, b: undefined, c: '', d: false, e: [], f: true, g: ['x', 'y'], h: 0 });
  assert.equal(q.toString(), 'f=1&g=x%2Cy&h=0');
  const base = new URLSearchParams('x=1');
  mergeQuery(base, { x: 2 });
  assert.equal(base.get('x'), '1'); // input not mutated
});

test('buildHash / routePath / hrefFor / personHref round-trip through parseHash', () => {
  assert.equal(buildHash('/kanban', { owner: 'Аида' }), '#/kanban?owner=%D0%90%D0%B8%D0%B4%D0%B0');
  assert.equal(buildHash('kanban', ''), '#/kanban');
  assert.equal(routePath('person', { name: 'Юля К.' }), '/people/%D0%AE%D0%BB%D1%8F%20%D0%9A.');
  assert.equal(routePath('settings', { section: 'data' }), '/settings/data');
  assert.equal(routePath('whatever'), '/backlog');
  const href = personHref('Аида/Б?#', { view: 'board' });
  const r = parseHash(href);
  assert.equal(r.name, 'person');
  assert.equal(r.params.name, 'Аида/Б?#');
  assert.equal(r.query.get('view'), 'board');
  assert.equal(hrefFor('gantt', {}, { scale: 'week' }), '#/gantt?scale=week');
  assert.equal(hrefFor('stats'), '#/stats');
});

test('toHash normalizes navigate() input', () => {
  assert.equal(toHash('#/kanban?x=1'), '#/kanban?x=1');
  assert.equal(toHash('/kanban'), '#/kanban');
  assert.equal(toHash('kanban'), '#/kanban');
  assert.equal(toHash('http://host/app/#/stats'), '#/stats');
  assert.equal(toHash(''), '#/backlog');
  assert.equal(toHash(null), '#/backlog');
});

test('splitHash', () => {
  assert.deepEqual(splitHash('#/a/b?x=1'), { path: '/a/b', search: 'x=1' });
  assert.deepEqual(splitHash('a'), { path: '/a', search: '' });
});

test('filtersPatch replaces every filter key and round-trips with paramsToFilters', () => {
  const f = { ...emptyFilters(), owner: ['Аида', '__none__'], status: ['In Progress'], q: 'отчёт', archived: 'show', overdue: true };
  const patch = filtersPatch(f);
  assert.deepEqual(Object.keys(patch).sort(), [...FILTER_KEYS].sort());
  const q = mergeQuery('task=T-1&owner=Old&sort=title:asc', patch);
  assert.equal(q.get('task'), 'T-1');      // unrelated params kept
  assert.equal(q.get('sort'), 'title:asc');
  const back = paramsToFilters(q);
  assert.deepEqual(back.owner, ['Аида', '__none__']);
  assert.deepEqual(back.status, ['In Progress']);
  assert.equal(back.q, 'отчёт');
  assert.equal(back.archived, 'show');
  assert.equal(back.overdue, true);
  const cleared = mergeQuery(q, filtersPatch(emptyFilters()));
  assert.equal(cleared.toString(), 'task=T-1&sort=title%3Aasc');
});
