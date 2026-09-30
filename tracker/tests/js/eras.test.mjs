// node --test tests/js/  — era metadata, default mapping (parity with backend), CSS coverage
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ERAS, ERA_IDS, eraById, defaultEraFor, eraFor, isEraId, DEFAULT_ERA_MAP } from '../../kch_tracker/static/js/core/eras.js';

const CSS = readFileSync(fileURLToPath(new URL('../../kch_tracker/static/css/eras.css', import.meta.url)), 'utf8');

test('ERA_IDS: the 12 ids of SPEC §3, same order as backend domain.ERA_IDS', () => {
  assert.deepEqual([...ERA_IDS], ['debut', 'fearless', 'speaknow', 'red', '1989', 'reputation', 'lover', 'folklore', 'evermore', 'midnights', 'ttpd', 'showgirl']);
  assert.deepEqual(ERAS.map((e) => e.id), [...ERA_IDS]);
});

test('ERAS entries are complete', () => {
  for (const e of ERAS) {
    assert.equal(typeof e.name, 'string');
    assert.ok(e.year >= 2006 && e.year <= 2025, e.id);
    assert.ok(e.emoji.length > 0);
    assert.equal(typeof e.dark, 'boolean');
    assert.ok(/[а-яё]/i.test(e.tagline), `${e.id}: tagline must be Russian`);
    assert.equal(e.swatch.length, 3);
    for (const c of e.swatch) assert.match(c, /^#[0-9A-F]{6}$/);
  }
  assert.deepEqual(ERAS.filter((e) => e.dark).map((e) => e.id), ['reputation', 'midnights']);
  assert.equal(eraById('red').name, 'Red');
  assert.equal(eraById('nope'), null);
  assert.equal(isEraId('1989'), true);
  assert.equal(isEraId('toString'), false);
});

test('defaultEraFor: fixed map', () => {
  assert.deepEqual({ ...DEFAULT_ERA_MAP }, {
    'Иван': 'reputation', 'Аида': 'lover', 'Катя': 'folklore', 'Андрей': 'midnights', 'Юля': 'red',
    'Артем': '1989', 'Соня': 'speaknow', 'Данила': 'evermore', 'Даня': 'fearless', 'Саша': 'showgirl',
  });
  for (const [k, v] of Object.entries(DEFAULT_ERA_MAP)) assert.equal(defaultEraFor(k), v);
});

test('defaultEraFor: stable FNV-1a hash identical to kch_tracker.domain.default_era_for', () => {
  // expected values computed with the Python implementation
  const expected = {
    'Маша': 'reputation', 'Петя': 'lover', 'Bob': '1989', 'Алиса': 'reputation', 'Ё': 'debut', 'a': '1989',
    'Иван Петров': 'ttpd', 'Zoë': 'folklore', '😀x': 'evermore', 'Лёша': 'reputation',
  };
  for (const [name, era] of Object.entries(expected)) assert.equal(defaultEraFor(name), era, name);
  assert.equal(defaultEraFor(''), 'debut');
  assert.equal(defaultEraFor(null), 'debut');
  assert.equal(defaultEraFor('toString'), defaultEraFor('toString')); // not a prototype key lookup
  assert.ok(isEraId(defaultEraFor('toString')));
});

test('eraFor: extra.era wins (if valid), else default', () => {
  const dicts = { person: [
    { value: 'Иван', extra: { era: 'lover' } },
    { value: 'Маша', extra: {} },
    { value: 'Петя', extra: { era: 'bogus' } },
  ] };
  assert.equal(eraFor(dicts.person[0], dicts), 'lover');
  assert.equal(eraFor('Иван', dicts), 'lover');
  assert.equal(eraFor('Маша', dicts), 'reputation');
  assert.equal(eraFor('Петя', dicts), 'lover'); // invalid → hash
  assert.equal(eraFor('Аида', dicts), 'lover'); // not in dicts → fixed map
  assert.equal(eraFor('Аида', null), 'lover');
  assert.equal(eraFor(null, dicts), 'debut');
  assert.equal(eraFor({ name: 'Юля' }, dicts), 'red');
});

test('every era has a [data-era] block in eras.css whose --primary matches swatch[0]', () => {
  for (const e of ERAS) {
    const re = new RegExp(`\\[data-era="${e.id}"\\][^{]*\\{([^}]*)\\}`);
    const m = re.exec(CSS);
    assert.ok(m, `no CSS block for ${e.id}`);
    const prim = /--primary:\s*(#[0-9A-Fa-f]{6})/.exec(m[1]);
    assert.ok(prim, `${e.id}: --primary`);
    assert.equal(prim[1].toUpperCase(), e.swatch[0], `${e.id}: swatch[0] must equal --primary`);
    const acc = /--accent:\s*(#[0-9A-Fa-f]{6})/.exec(m[1]);
    assert.equal(acc[1].toUpperCase(), e.swatch[1], `${e.id}: swatch[1] must equal --accent`);
    const surf = /--surface:\s*(#[0-9A-Fa-f]{6})/.exec(m[1]);
    assert.equal(surf[1].toUpperCase(), e.swatch[2], `${e.id}: swatch[2] must equal --surface`);
    const dark = /color-scheme:\s*dark/.test(m[1]);
    assert.equal(dark, e.dark, `${e.id}: color-scheme dark ⇔ era.dark`);
  }
});
