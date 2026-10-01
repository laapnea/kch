// node --test tests/js/  — pure model helpers (SPEC §9)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../kch_tracker/static/js/core/model.js';

/** Run fn with process.env.TZ temporarily set (Node re-reads TZ on assignment). */
function withTZ(tz, fn) {
  const prev = process.env.TZ;
  process.env.TZ = tz;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  }
}

const DICTS = {
  status: [
    { kind: 'status', value: 'Backlog', color: '#E8EAED', sort_order: 1, active: true, final: false },
    { kind: 'status', value: 'In Progress', color: '#C9DAF8', sort_order: 2, active: true, final: false },
    { kind: 'status', value: 'Blocked', color: '#F4CCCC', sort_order: 3, active: true, final: false },
    { kind: 'status', value: 'Review', color: '#FFF2CC', sort_order: 4, active: true, final: false },
    { kind: 'status', value: 'Done', color: '#D9EAD3', sort_order: 5, active: true, final: true },
    { kind: 'status', value: 'Cancelled', color: '#EFEFEF', sort_order: 6, active: true, final: true },
  ],
  stream: [
    { kind: 'stream', value: 'Бета', color: '#F4A9A8', sort_order: 2, active: true },
    { kind: 'stream', value: 'Альфа', color: '#F9CFE3', sort_order: 1, active: true },
    { kind: 'stream', value: 'Старый', color: null, sort_order: 3, active: false },
  ],
  person: [
    { kind: 'person', value: 'Аня', sort_order: 1, active: true, extra: {} },
    { kind: 'person', value: 'Боря', sort_order: 2, active: true, extra: {} },
  ],
  priority: [
    { kind: 'priority', value: '1 - Высокий', sort_order: 1, active: true },
    { kind: 'priority', value: '2 - Средний', sort_order: 2, active: true },
    { kind: 'priority', value: '3 - Низкий', sort_order: 3, active: true },
  ],
  type: [],
};

function task(o) {
  return {
    id: 'T-1', num: 1, title: 'x', stream: null, jira: null, type: null, status: null, owner: null,
    priority: null, start_date: null, end_date: null, deadline: null, depends_on: null, progress: null,
    comment: null, archived: false, rank: 1, version: 1, ...o,
  };
}

// ─── FIELDS ──────────────────────────────────────────────────────────────────

test('FIELDS in sheet order with RU labels', () => {
  assert.deepEqual(M.FIELDS.map((f) => f.key), [
    'id', 'stream', 'title', 'jira', 'type', 'status', 'owner', 'priority', 'start_date', 'end_date',
    'deadline', 'when', 'depends_on', 'progress', 'comment', 'archived',
  ]);
  assert.deepEqual(M.FIELDS.map((f) => f.label), [
    'ID', 'Стрим', 'Задача', 'Jira', 'Тип', 'Статус', 'Ответственный', 'Приоритет', 'Начало', 'Конец',
    'Дедлайн', 'Когда', 'Зависит от', 'Прогресс', 'Комментарий', 'Архив',
  ]);
  for (const f of M.FIELDS) assert.ok(['text', 'longtext', 'date', 'dict', 'bool', 'url'].includes(f.type), f.key);
  assert.equal(M.FIELD_BY_KEY.owner.kind, 'person');
  assert.equal(M.FIELD_BY_KEY.when.computed, true);
  assert.ok(!M.PERSON_FIELDS.some((f) => f.key === 'owner'));
  assert.deepEqual(M.DICT_FIELD, { status: 'status', type: 'type', priority: 'priority', owner: 'person', stream: 'stream' });
});

// ─── dates ───────────────────────────────────────────────────────────────────

test('parseDate / toISODate round-trip for every day of 2026 in several time zones', () => {
  for (const tz of ['UTC', 'Europe/Moscow', 'Europe/Berlin', 'America/Santiago', 'America/New_York', 'Pacific/Apia']) {
    withTZ(tz, () => {
      let iso = '2026-01-01';
      for (let i = 0; i < 365; i++) {
        const d = M.parseDate(iso);
        assert.ok(d instanceof Date, `${tz} ${iso}`);
        assert.equal(M.toISODate(d), iso, `${tz} ${iso}`);
        iso = M.addDays(iso, 1);
      }
      assert.equal(iso, '2027-01-01');
    });
  }
});

test('parseDate rejects invalid input', () => {
  for (const bad of [null, undefined, '', '2026-02-30', '2026-13-01', '03.08.2026', 'abc', 20260803]) {
    assert.equal(M.parseDate(bad), null, String(bad));
  }
  assert.equal(M.isISODate('2024-02-29'), true);
  assert.equal(M.isISODate('2026-02-29'), false);
  assert.equal(M.isISODate('2026-08-03T00:00'), false);
  assert.equal(M.toISODate(new Date('invalid')), null);
});

test('diffDays / addDays are DST-safe (late March, late October)', () => {
  for (const tz of ['Europe/Berlin', 'Europe/London', 'America/New_York', 'Europe/Moscow', 'UTC']) {
    withTZ(tz, () => {
      assert.equal(M.diffDays('2026-03-28', '2026-03-30'), 2);  // EU spring forward 29.03
      assert.equal(M.diffDays('2026-03-29', '2026-03-30'), 1);
      assert.equal(M.diffDays('2026-10-24', '2026-10-26'), 2);  // EU fall back 25.10
      assert.equal(M.diffDays('2026-10-25', '2026-10-26'), 1);
      assert.equal(M.diffDays('2026-03-07', '2026-03-09'), 2);  // US spring forward 08.03
      assert.equal(M.diffDays('2026-11-01', '2026-11-02'), 1);  // US fall back
      assert.equal(M.addDays('2026-03-28', 1), '2026-03-29');
      assert.equal(M.addDays('2026-03-28', 2), '2026-03-30');
      assert.equal(M.addDays('2026-10-25', 1), '2026-10-26');
      assert.equal(M.addDays('2026-10-26', -2), '2026-10-24');
      assert.equal(M.diffDays('2026-01-01', '2027-01-01'), 365);
      assert.equal(M.diffDays('2024-01-01', '2025-01-01'), 366);
      assert.equal(M.diffDays('2026-09-30', '2026-09-01'), -29);
    });
  }
  assert.equal(M.addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(M.addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(M.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(M.addDays('bad', 1), null);
  assert.equal(M.diffDays(null, '2026-01-01'), null);
  // Date objects are accepted too (local calendar date)
  withTZ('Europe/Berlin', () => assert.equal(M.diffDays(new Date(2026, 2, 28, 23, 30), '2026-03-30'), 2));
});

test('week helpers: Monday start', () => {
  assert.equal(M.startOfWeek('2026-09-30'), '2026-09-28'); // Wed → Mon
  assert.equal(M.startOfWeek('2026-09-28'), '2026-09-28'); // Mon
  assert.equal(M.startOfWeek('2026-10-04'), '2026-09-28'); // Sun belongs to the previous Monday
  assert.equal(M.startOfWeek('2026-03-29'), '2026-03-23'); // DST Sunday
  assert.equal(M.endOfWeek('2026-09-28'), '2026-10-04');
  assert.equal(M.startOfWeek('2027-01-01'), '2026-12-28');
  assert.equal(M.weekdayIndex('2026-09-28'), 0);
  assert.equal(M.weekdayIndex('2026-10-04'), 6);
  assert.equal(M.isWeekend('2026-10-03'), true);
  assert.equal(M.isWeekend('2026-10-02'), false);
  assert.equal(M.startOfMonth('2026-09-30'), '2026-09-01');
  assert.equal(M.endOfMonth('2026-02-10'), '2026-02-28');
  assert.equal(M.endOfMonth('2024-02-10'), '2024-02-29');
  assert.equal(M.endOfMonth('2026-12-05'), '2026-12-31');
  assert.equal(M.endOfMonth('2026-04-05'), '2026-04-30');
});

test('todayISO is the local date', () => {
  withTZ('Pacific/Kiritimati', () => {
    const now = new Date();
    assert.equal(M.todayISO(), M.toISODate(now));
  });
});

test('formatDate / formatDateLong / formatDateFull', () => {
  assert.equal(M.formatDate('2026-08-03'), '03.08');
  assert.equal(M.formatDateLong('2026-08-03'), '3 авг 2026');
  assert.equal(M.formatDateLong('2026-05-12'), '12 мая 2026');
  assert.equal(M.formatDateFull('2026-08-03'), '03.08.2026');
  assert.equal(M.formatDate(null), '');
  assert.equal(M.formatDateLong('bad'), '');
});

test('formatDateTime / formatRelative / isoDateOfTimestamp (local time)', () => {
  withTZ('Europe/Moscow', () => {
    assert.equal(M.formatDateTime('2026-08-03T11:05:00.000Z'), '03.08.2026 14:05');
    assert.equal(M.isoDateOfTimestamp('2026-08-03T22:30:00.000Z'), '2026-08-04');
    const now = Date.parse('2026-09-30T12:00:00Z'); // 15:00 MSK
    assert.equal(M.formatRelative('2026-09-30T11:59:40Z', now), 'только что');
    assert.equal(M.formatRelative('2026-09-30T11:55:00Z', now), '5 мин назад');
    assert.equal(M.formatRelative('2026-09-30T09:00:00Z', now), '3 ч назад');
    assert.equal(M.formatRelative('2026-09-29T09:00:00Z', now), 'вчера в 12:00');
    assert.equal(M.formatRelative('2026-09-20T09:00:00Z', now), '20.09.2026');
    assert.equal(M.formatRelative(null, now), '');
  });
});

// ─── «Когда» ─────────────────────────────────────────────────────────────────

test('whenText matches the sheet formula at every boundary', () => {
  const today = '2026-09-30';
  assert.equal(M.whenText('2026-09-30', today), 'сегодня');
  assert.equal(M.whenText('2026-10-01', today), 'завтра');
  assert.equal(M.whenText('2026-09-29', today), 'вчера');
  assert.equal(M.whenText('2026-10-02', today), 'через 2 дн.');
  assert.equal(M.whenText('2026-09-28', today), '2 дн. назад');
  assert.equal(M.whenText('2026-12-31', today), 'через 92 дн.');
  assert.equal(M.whenText('2026-08-04', today), '57 дн. назад'); // value cached in the real sheet on 30.09
  assert.equal(M.whenText(null, today), '');
  assert.equal(M.whenText('', today), '');
  assert.equal(M.whenText('garbage', today), '');
  withTZ('Europe/Berlin', () => {
    assert.equal(M.whenText('2026-10-26', '2026-10-24'), 'через 2 дн.');
    assert.equal(M.whenText('2026-03-28', '2026-03-30'), '2 дн. назад');
    assert.equal(M.whenText('2026-03-30', '2026-03-29'), 'завтра');
  });
  // default today = local today
  assert.equal(M.whenText(M.todayISO()), 'сегодня');
});

// ─── dictionaries ────────────────────────────────────────────────────────────

test('dictItems sorts by sort_order and filters inactive, keeping `include`', () => {
  assert.deepEqual(M.dictItems(DICTS, 'stream').map((x) => x.value), ['Альфа', 'Бета', 'Старый']);
  assert.deepEqual(M.dictItems(DICTS, 'stream', { activeOnly: true }).map((x) => x.value), ['Альфа', 'Бета']);
  assert.deepEqual(M.dictItems(DICTS, 'stream', { activeOnly: true, include: 'Старый' }).map((x) => x.value), ['Альфа', 'Бета', 'Старый']);
  assert.deepEqual(M.dictItems(DICTS, 'nope'), []);
  assert.deepEqual(M.dictItems(null, 'status'), []);
  assert.equal(M.dictColor(DICTS, 'stream', 'Альфа'), '#F9CFE3');
  assert.equal(M.dictColor(DICTS, 'stream', 'Старый'), null);
  assert.equal(M.dictColor(DICTS, 'stream', 'unknown'), null);
  assert.equal(M.dictOrder(DICTS, 'stream', 'Альфа'), 0);
  assert.equal(M.dictOrder(DICTS, 'stream', 'Бета'), 1);
  assert.equal(M.dictOrder(DICTS, 'stream', 'zzz'), 3);
  assert.equal(M.dictOrder(DICTS, 'stream', null), Infinity);
});

test('isFinalStatus / statusRole', () => {
  assert.equal(M.isFinalStatus('Done', DICTS), true);
  assert.equal(M.isFinalStatus('Cancelled', DICTS), true);
  assert.equal(M.isFinalStatus('Review', DICTS), false);
  assert.equal(M.isFinalStatus(null, DICTS), false);
  assert.equal(M.isFinalStatus('Unknown', DICTS), false);
  assert.equal(M.isFinalStatus('Done', {}), true); // fallback without dicts
  assert.equal(M.statusRole('In Progress', DICTS), 'progress');
  assert.equal(M.statusRole('Blocked', DICTS), 'blocked');
  assert.equal(M.statusRole('Review', DICTS), 'review');
  assert.equal(M.statusRole('Backlog', DICTS), 'backlog');
  assert.equal(M.statusRole('Done', DICTS), 'done');
  assert.equal(M.statusRole(null, DICTS), 'none');
  assert.equal(M.statusRole('В работе', DICTS), 'progress');
});

// ─── colors ──────────────────────────────────────────────────────────────────

test('contrast helpers', () => {
  assert.equal(M.normalizeHex('#abc'), '#AABBCC');
  assert.equal(M.normalizeHex('ffd9ead3'), '#D9EAD3');
  assert.equal(M.normalizeHex('d9ead3'), '#D9EAD3');
  assert.equal(M.normalizeHex('red'), null);
  assert.ok(Math.abs(M.contrastRatio('#000000', '#FFFFFF') - 21) < 1e-9);
  assert.ok(Math.abs(M.contrastRatio('#777777', '#FFFFFF') - 4.48) < 0.01);
  assert.equal(M.mixHex('#000000', '#FFFFFF', 0.5), '#808080');
});

test('chipColors: fg contrast ≥ 4.5 on every dict color and a sweep of hues', () => {
  const colors = ['#E8EAED', '#C9DAF8', '#F4CCCC', '#FFF2CC', '#D9EAD3', '#EFEFEF', '#F9CFE3', '#F4A9A8',
    '#A4C2F4', '#FFE599', '#DEEAF6', '#D9D2E9', '#B7E1CD', '#D0E0E3', '#4A86E8', '#E06666', '#57BB8A',
    '#674EA7', '#000000', '#FFFFFF', '#777777', '#808080', '#FF0000', '#00FF00', '#0000FF', '#FFFF00'];
  for (let i = 0; i < 4096; i += 7) colors.push('#' + [i >> 8, (i >> 4) & 15, i & 15].map((n) => (n * 17).toString(16).padStart(2, '0')).join(''));
  for (const c of colors) {
    const cc = M.chipColors(c);
    assert.equal(cc.bg, M.normalizeHex(c));
    assert.ok(M.contrastRatio(cc.fg, cc.bg) >= 4.5, `${c} fg=${cc.fg} ${M.contrastRatio(cc.fg, cc.bg)}`);
    assert.ok(M.normalizeHex(cc.border));
  }
  // pastel → dark tinted text (not pure black)
  const p = M.chipColors('#C9DAF8');
  assert.ok(M.relativeLuminance(p.fg) < 0.1);
  // saturated dark → light text
  assert.equal(M.chipColors('#1A237E').fg, '#FFFFFF');
  // null → CSS var fallback
  assert.deepEqual(M.chipColors(null), { bg: 'var(--surface-3)', fg: 'var(--text)', border: 'var(--border)' });
  assert.equal(M.chipColors('nope').bg, 'var(--surface-3)');
});

// ─── flags ───────────────────────────────────────────────────────────────────

test('taskFlags: overdue / dueSoon / dueWeek boundaries (sheet CF: ≤ today+3)', () => {
  const today = '2026-09-30';
  const f = (o) => M.taskFlags(task(o), DICTS, today);
  assert.equal(f({ deadline: '2026-09-29', status: 'In Progress' }).overdue, true);
  assert.equal(f({ deadline: '2026-09-29', status: 'In Progress' }).dueSoon, false);
  assert.equal(f({ deadline: '2026-09-30', status: 'In Progress' }).overdue, false);
  assert.equal(f({ deadline: '2026-09-30', status: 'In Progress' }).dueSoon, true);
  assert.equal(f({ deadline: '2026-10-03' }).dueSoon, true);
  assert.equal(f({ deadline: '2026-10-04' }).dueSoon, false);
  assert.equal(f({ deadline: '2026-10-04' }).dueWeek, true);
  assert.equal(f({ deadline: '2026-10-07' }).dueWeek, true);
  assert.equal(f({ deadline: '2026-10-08' }).dueWeek, false);
  // final statuses and archived tasks are never overdue
  assert.equal(f({ deadline: '2026-09-01', status: 'Done' }).overdue, false);
  assert.equal(f({ deadline: '2026-09-01', status: 'Cancelled' }).overdue, false);
  assert.equal(f({ deadline: '2026-09-01', archived: true }).overdue, false);
  assert.equal(f({ deadline: '2026-09-01', status: null }).overdue, true);
  assert.equal(f({ deadline: null }).overdue, false);
});

test('taskFlags: quality flags', () => {
  const today = '2026-09-30';
  const a = M.taskFlags(task({}), DICTS, today);
  assert.deepEqual(
    [a.noStatus, a.noStream, a.noOwner, a.noDates, a.endBeforeStart, a.deadlineBeforeEnd, a.final, a.archived],
    [true, true, true, true, false, false, false, false],
  );
  const b = M.taskFlags(task({ status: 'Done', stream: 'Альфа', owner: 'Аня', start_date: '2026-09-10', end_date: '2026-09-05', deadline: '2026-09-01' }), DICTS, today);
  assert.equal(b.endBeforeStart, true);
  assert.equal(b.deadlineBeforeEnd, true);
  assert.equal(b.noDates, false);
  assert.equal(b.final, true);
  // «Без сроков» = empty «Начало» even if a deadline exists (sheet semantics)
  assert.equal(M.taskFlags(task({ deadline: '2026-10-01' }), DICTS, today).noDates, true);
  // equal dates are not warnings
  const c = M.taskFlags(task({ start_date: '2026-09-10', end_date: '2026-09-10', deadline: '2026-09-10' }), DICTS, today);
  assert.equal(c.endBeforeStart || c.deadlineBeforeEnd, false);
});

// ─── filters ─────────────────────────────────────────────────────────────────

const TASKS = [
  task({ id: 'T-1', num: 1, rank: 3, title: 'Отчёт по ёлкам', stream: 'Альфа', status: 'In Progress', owner: 'Аня', deadline: '2026-09-20', comment: 'важно' }),
  task({ id: 'T-2', num: 2, rank: 1, title: 'Сверка данных', stream: 'Бета', status: 'Done', owner: 'Боря', deadline: '2026-09-20' }),
  task({ id: 'T-3', num: 3, rank: 2, title: 'Без всего', stream: null, status: null, owner: null }),
  task({ id: 'T-4', num: 4, rank: 4, title: 'Архивная', stream: 'Альфа', status: 'Done', owner: 'Аня', archived: true, jira: 'https://jira.example/KCH-7' }),
  task({ id: 'T-10', num: 10, rank: 5, title: 'Зависимая', stream: 'Бета', status: 'Backlog', owner: 'Аня', depends_on: 'T-1, данные МК', start_date: '2026-10-05', end_date: '2026-10-01', priority: '2 - Средний' }),
];

test('applyFilters: lists, __none__, archived modes', () => {
  const ids = (f) => M.applyFilters(TASKS, f, DICTS, '2026-09-30').map((t) => t.id);
  assert.deepEqual(ids({}), ['T-1', 'T-2', 'T-3', 'T-10']); // archived hidden by default
  assert.deepEqual(ids({ archived: 'show' }), ['T-1', 'T-2', 'T-3', 'T-4', 'T-10']);
  assert.deepEqual(ids({ archived: 'only' }), ['T-4']);
  assert.deepEqual(ids({ stream: ['Альфа'] }), ['T-1']);
  assert.deepEqual(ids({ stream: ['Альфа'], archived: 'show' }), ['T-1', 'T-4']);
  assert.deepEqual(ids({ stream: ['__none__'] }), ['T-3']);
  assert.deepEqual(ids({ stream: ['__none__', 'Бета'] }), ['T-2', 'T-3', 'T-10']);
  assert.deepEqual(ids({ owner: ['Аня'], status: ['In Progress', 'Backlog'] }), ['T-1', 'T-10']);
  assert.deepEqual(ids({ status: ['__none__'] }), ['T-3']);
  assert.deepEqual(ids({ priority: ['2 - Средний'] }), ['T-10']);
  assert.deepEqual(ids({ stream: [] }), ['T-1', 'T-2', 'T-3', 'T-10']);
  assert.deepEqual(ids(null), ['T-1', 'T-2', 'T-3', 'T-10']);
});

test('applyFilters: search q (case/ё-insensitive, all words, several fields)', () => {
  const ids = (q, extra = {}) => M.applyFilters(TASKS, { q, ...extra }, DICTS, '2026-09-30').map((t) => t.id);
  assert.deepEqual(ids('ЕЛКАМ'), ['T-1']);
  assert.deepEqual(ids('t-1'), ['T-1', 'T-10']); // id T-1 and T-10, plus depends_on 'T-1'
  assert.deepEqual(ids('важно'), ['T-1']); // comment
  assert.deepEqual(ids('данные мк'), ['T-10']); // depends_on, two words
  assert.deepEqual(ids('kch-7', { archived: 'show' }), ['T-4']); // jira
  assert.deepEqual(ids('сверка нет-такого'), []);
  assert.deepEqual(ids('   '), ['T-1', 'T-2', 'T-3', 'T-10']);
});

test('applyFilters: overdue and quality filters', () => {
  const ids = (f) => M.applyFilters(TASKS, f, DICTS, '2026-09-30').map((t) => t.id);
  assert.deepEqual(ids({ overdue: true }), ['T-1']); // T-2 is Done
  assert.deepEqual(ids({ quality: 'no_status' }), ['T-3']);
  assert.deepEqual(ids({ quality: 'no_stream' }), ['T-3']);
  assert.deepEqual(ids({ quality: 'no_owner' }), ['T-3']);
  assert.deepEqual(ids({ quality: 'no_dates' }), ['T-1', 'T-2', 'T-3']);
  assert.deepEqual(ids({ quality: 'end_before_start' }), ['T-10']);
  assert.deepEqual(ids({ quality: 'deadline_before_end' }), []);
  assert.deepEqual(ids({ quality: 'bogus' }), ['T-1', 'T-2', 'T-3', 'T-10']);
  assert.equal(M.activeFilterCount({ stream: ['a'], q: 'x', archived: 'show', overdue: true, quality: 'no_dates' }), 5);
  assert.equal(M.activeFilterCount({ dueWeek: true }), 1);
  assert.equal(M.activeFilterCount({}), 0);
});

test('applyFilters: dueWeek = open tasks with today ≤ deadline ≤ today+7 (the «Дедлайн ≤ 7 дн.» stats card)', () => {
  const list = [
    task({ id: 'T-1', num: 1, rank: 1, status: 'In Progress', deadline: '2026-09-30' }), // today
    task({ id: 'T-2', num: 2, rank: 2, status: 'Backlog', deadline: '2026-10-07' }), // +7
    task({ id: 'T-3', num: 3, rank: 3, status: 'Backlog', deadline: '2026-10-08' }), // +8
    task({ id: 'T-4', num: 4, rank: 4, status: 'Backlog', deadline: '2026-09-29' }), // overdue
    task({ id: 'T-5', num: 5, rank: 5, status: 'Done', deadline: '2026-10-01' }), // final
    task({ id: 'T-6', num: 6, rank: 6, status: null, deadline: '2026-10-02' }), // no status still counts
    task({ id: 'T-7', num: 7, rank: 7, status: 'Backlog', deadline: '2026-10-01', archived: true }),
    task({ id: 'T-8', num: 8, rank: 8, status: 'Backlog', deadline: null }),
  ];
  const ids = (f) => M.applyFilters(list, f, DICTS, '2026-09-30').map((t) => t.id);
  assert.deepEqual(ids({ dueWeek: true }), ['T-1', 'T-2', 'T-6']);
  assert.deepEqual(ids({ dueWeek: '1' }), ['T-1', 'T-2', 'T-6']);
  assert.deepEqual(ids({ dueWeek: true, archived: 'show' }), ['T-1', 'T-2', 'T-6']); // archived is never «due»
  assert.deepEqual(ids({ dueWeek: true, overdue: true }), []);
  assert.deepEqual(ids({ dueWeek: false }).length, 7);
  assert.equal(M.normalizeFilters({ dueWeek: 'yes' }).dueWeek, false);
  assert.equal(M.emptyFilters().dueWeek, false);
});

test('filtersToParams / paramsToFilters round-trip', () => {
  const f = {
    stream: ['Альфа', 'Бета, с запятой', '__none__'], owner: ['Аня'], status: [], type: [], priority: [],
    q: 'отчёт', archived: 'only', overdue: true, dueWeek: true, closedWeek: true, quality: 'no_dates',
  };
  const p = M.filtersToParams(f);
  assert.equal(p.get('dueWeek'), '1');
  assert.equal(p.get('closedWeek'), '1');
  assert.equal(p.get('owner'), 'Аня');
  assert.equal(p.get('archived'), 'only');
  assert.equal(p.get('overdue'), '1');
  assert.equal(p.has('status'), false);
  assert.deepEqual(M.paramsToFilters(p), f);
  assert.deepEqual(M.paramsToFilters(new URLSearchParams(p.toString())), f);
  assert.deepEqual(M.paramsToFilters('?' + p.toString()), f);
  assert.deepEqual(M.paramsToFilters({ status: 'Done,Review', overdue: 'true' }).status, ['Done', 'Review']);
  assert.equal(M.paramsToFilters({ overdue: 'true' }).overdue, true);
  assert.equal(M.paramsToFilters('dueWeek=1').dueWeek, true);
  assert.equal(M.filtersToParams({ dueWeek: false }).has('dueWeek'), false);
  assert.deepEqual(M.paramsToFilters(new URLSearchParams('')), M.emptyFilters());
  assert.equal(M.filtersToParams(M.emptyFilters()).toString(), '');
  assert.deepEqual(M.paramsToFilters(new URLSearchParams('archived=weird&quality=x&task=T-1')), M.emptyFilters());
});

// ─── sort / group ────────────────────────────────────────────────────────────

test('sortTasks: default rank, dict order, nulls last both directions, stable', () => {
  const ids = (s) => M.sortTasks(TASKS, s, DICTS).map((t) => t.id);
  assert.deepEqual(ids(), ['T-2', 'T-3', 'T-1', 'T-4', 'T-10']);
  assert.deepEqual(ids({ key: 'rank', dir: 'desc' }), ['T-10', 'T-4', 'T-1', 'T-3', 'T-2']);
  assert.deepEqual(ids({ key: 'status' }), ['T-10', 'T-1', 'T-2', 'T-4', 'T-3']); // Backlog, In Progress, Done(rank1), Done(rank4), null
  assert.deepEqual(ids({ key: 'status', dir: 'desc' }), ['T-2', 'T-4', 'T-1', 'T-10', 'T-3']);
  assert.deepEqual(ids({ key: 'stream' }), ['T-1', 'T-4', 'T-2', 'T-10', 'T-3']);
  assert.deepEqual(ids({ key: 'id' }), ['T-1', 'T-2', 'T-3', 'T-4', 'T-10']); // numeric, not lexicographic
  assert.deepEqual(ids({ key: 'id', dir: 'desc' }), ['T-10', 'T-4', 'T-3', 'T-2', 'T-1']);
  assert.deepEqual(ids({ key: 'deadline' }), ['T-2', 'T-1', 'T-3', 'T-4', 'T-10']); // tie → rank; nulls by rank
  assert.deepEqual(ids({ key: 'deadline', dir: 'desc' }).slice(-3), ['T-3', 'T-4', 'T-10']);
  assert.deepEqual(ids({ key: 'title' }), ['T-4', 'T-3', 'T-10', 'T-1', 'T-2']);
  assert.deepEqual(ids({ key: 'when' }), ids({ key: 'deadline' }));
  // unknown dict values after known ones
  const extra = [...TASKS, task({ id: 'T-11', num: 11, rank: 0, status: 'Zeta' })];
  assert.deepEqual(M.sortTasks(extra, { key: 'status' }, DICTS).map((t) => t.id).slice(-2), ['T-11', 'T-3']);
  // input not mutated
  assert.deepEqual(TASKS.map((t) => t.id), ['T-1', 'T-2', 'T-3', 'T-4', 'T-10']);
});

test('groupTasks: dict order, unknown after known, NONE last', () => {
  const g = M.groupTasks(TASKS, 'stream', DICTS);
  assert.deepEqual(g.map((x) => x.value), ['Альфа', 'Бета', '__none__']);
  assert.equal(g[2].label, 'Без стрима');
  assert.equal(g[0].color, '#F9CFE3');
  const o = M.groupTasks(TASKS, 'owner', DICTS, { includeEmpty: true });
  assert.deepEqual(o.map((x) => x.value), ['Аня', 'Боря', '__none__']);
  assert.equal(o[2].label, 'Без исполнителя');
  assert.equal(M.noneLabel('status'), 'Без статуса');
});

// ─── misc ────────────────────────────────────────────────────────────────────

test('parseDeps', () => {
  assert.deepEqual(M.parseDeps('T-10, данные МК; T-2 и снова T-10'), ['T-10', 'T-2']);
  assert.deepEqual(M.parseDeps('T-01 (из листа)'), ['T-01']);
  assert.deepEqual(M.parseDeps('XT-5 T-5a T-6'), ['T-6']);
  assert.deepEqual(M.parseDeps(null), []);
  assert.deepEqual(M.parseDeps(''), []);
});

test('normalizeField / validateField / normalizePatch mirror the server', () => {
  assert.equal(M.normalizeField('title', '  x  '), 'x');
  assert.equal(M.normalizeField('comment', '   '), null);
  assert.equal(M.normalizeField('stream', ''), null);
  assert.equal(M.normalizeField('archived', 'true'), true);
  assert.equal(M.normalizeField('archived', null), false);
  assert.equal(M.normalizeField('rank', '2.5'), 2.5);
  assert.equal(M.normalizeField('deadline', '2026-08-03'), '2026-08-03');
  assert.equal(M.validateField('title', ''), 'Название задачи обязательно');
  assert.equal(M.validateField('title', 'a'.repeat(501)).startsWith('Слишком длинно'), true);
  assert.equal(M.validateField('comment', 'a'.repeat(5000)), null);
  assert.ok(M.validateField('deadline', '03.08.2026'));
  assert.equal(M.validateField('deadline', ''), null);
  assert.deepEqual(M.normalizePatch({ title: ' a ', bogus: 1, stream: '' }), { title: 'a', stream: null });
  assert.equal(M.valuesEqual('comment', '', null), true);
});

test('ranks, cellText, jiraHref, initials, compareIds', () => {
  assert.equal(M.nextRank(TASKS), 6);
  assert.equal(M.nextRank([]), 1);
  assert.equal(M.rankBetween(1, 2), 1.5);
  assert.equal(M.rankBetween(null, 2), 1);
  assert.equal(M.rankBetween(3, null), 4);
  assert.equal(M.cellText(TASKS[0], 'deadline', '2026-09-30'), '20.09');
  assert.equal(M.cellText(TASKS[0], 'when', '2026-09-30'), '10 дн. назад');
  assert.equal(M.cellText(TASKS[3], 'archived'), 'Да');
  assert.equal(M.cellText(TASKS[2], 'stream'), '');
  assert.equal(M.jiraHref('https://jira.example/KCH-7'), 'https://jira.example/KCH-7');
  assert.equal(M.jiraHref('KCH-7'), null);
  assert.equal(M.initials('Аида Арсланова'), 'АА');
  assert.equal(M.initials('Аида'), 'АИ');
  assert.equal(M.initials(''), '?');
  assert.ok(M.compareIds('T-9', 'T-10') < 0);
  assert.ok(M.compareIds('T-01', 'T-2') < 0);
  assert.equal(M.taskNum('T-07'), 7);
});

// ─── regressions (adversarial review) ────────────────────────────────────────

test('fast date arithmetic equals Date.UTC over years 0100–9999; invalid → null, never garbage', () => {
  const DAY = 86400000;
  const ref = (n) => {
    const t = new Date(n * DAY);
    return String(t.getUTCFullYear()).padStart(4, '0') + '-' + String(t.getUTCMonth() + 1).padStart(2, '0') + '-' + String(t.getUTCDate()).padStart(2, '0');
  };
  const lo = M.dayNumber('0100-01-01'), hi = M.dayNumber('9999-12-31');
  assert.equal(ref(lo), '0100-01-01');
  assert.equal(ref(hi), '9999-12-31');
  for (let n = lo; n <= hi; n += (n > -800 && n < 25000 ? 1 : 29)) {
    const iso = M.isoFromDayNumber(n);
    assert.equal(iso, ref(n));
    assert.equal(M.dayNumber(iso), n);
  }
  for (const bad of ['2026-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '0000-01-01', '2026-9-30', '2026/09/30', 'abcd-ef-gh', '', null, 5, {}]) {
    assert.equal(M.dayNumber(bad), null, String(bad));
  }
  assert.equal(M.isISODate('2024-02-29'), true);
  assert.equal(M.addDays('2026-01-01', 1e9), null);
  assert.equal(M.addDays('9999-12-31', 1), null);
  assert.equal(M.addDays('0001-01-01', -1), null);
  assert.equal(M.addDays('2026-09-30T23:00:00Z', 1), '2026-10-01'); // leading date of a timestamp
  assert.equal(M.diffDays(' 2026-09-30', '2026-10-02'), 2);
  assert.equal(M.endOfMonth('2100-02-03'), '2100-02-28');
  assert.equal(M.endOfMonth('2000-02-03'), '2000-02-29');
  assert.equal(M.startOfWeek('2026-10-04'), '2026-09-28');
  assert.equal(M.dayNumberOfTimestamp('garbage'), null);
  assert.equal(M.resolveToday('bogus'), M.todayISO());
  assert.equal(M.resolveToday('2026-01-02'), '2026-01-02');
});

test('edge inputs do not throw: sortTasks(null opts), taskFlags(null), temp ids sort last by id', () => {
  const ts = [task({ id: 'T-7', num: 7 }), task({ id: 'tmp-5aa1', num: null }), task({ id: 'T-3', num: 3 })];
  assert.deepEqual(M.sortTasks(ts, null, DICTS).map((t) => t.id), ['T-3', 'T-7', 'tmp-5aa1']); // same rank → id; temp last
  assert.deepEqual(M.sortTasks(ts, { key: 'id' }, DICTS).map((t) => t.id), ['T-3', 'T-7', 'tmp-5aa1']);
  assert.deepEqual(M.sortTasks(ts, { key: 'id', dir: 'desc' }, DICTS).map((t) => t.id), ['T-7', 'T-3', 'tmp-5aa1']);
  assert.equal(M.taskNum('tmp-5aa1'), Infinity);
  const f = M.taskFlags(null, DICTS, '2026-09-30');
  assert.equal(f.overdue, false);
  assert.equal(f.noStatus, true);
  assert.equal(M.taskFlags(task({ deadline: '2026-09-01' }), DICTS, 'bogus').overdue, false);
  assert.equal(M.MONTHS_SHORT_NOM_RU[4], 'май');
  assert.equal(M.formatDateLong('2026-05-03'), '3 мая 2026');
});
