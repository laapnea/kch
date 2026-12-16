// node --test tests/js/  — icon set completeness and Icon() vnode shape
import test from 'node:test';
import assert from 'node:assert/strict';
import { Icon, ICONS, ICON_NAMES } from '../../kch_tracker/static/js/components/icons.js';

const REQUIRED = ['menu', 'table', 'person', 'people', 'gantt', 'kanban', 'stats', 'feed', 'settings', 'search',
  'filter', 'add', 'close', 'edit', 'archive', 'unarchive', 'delete', 'check', 'undo', 'calendar', 'link',
  'chevron-left', 'chevron-right', 'chevron-down', 'more', 'sync', 'cloud-off', 'warning', 'info', 'logout',
  'download', 'upload', 'sun', 'moon', 'sparkle', 'drag'];

test('all required icons exist with plausible path data', () => {
  for (const n of REQUIRED) assert.ok(ICONS[n], n);
  for (const n of ICON_NAMES) {
    assert.match(ICONS[n], /^M[-\d.,\sMmLlHhVvCcSsQqTtAaZz]+$/, n);
  }
});

function flat(children) {
  return [children].flat(Infinity).filter((c) => c && typeof c === 'object');
}

test('Icon renders an aria-hidden svg by default, labelled svg with title', () => {
  const v = Icon({ name: 'add' });
  assert.equal(v.type, 'svg');
  assert.equal(v.props['aria-hidden'], 'true');
  assert.equal(v.props.width, 20);
  assert.equal(v.props.viewBox, '0 0 24 24');
  assert.match(v.props.class, /\bicon\b/);
  const path = flat(v.props.children).find((c) => c.type === 'path');
  assert.equal(path.props.d, ICONS.add);

  const t = Icon({ name: 'sync', size: 16, title: 'Синхронизация', class: 'spin' });
  assert.equal(t.props.role, 'img');
  assert.equal(t.props['aria-hidden'], undefined);
  assert.equal(t.props.width, 16);
  assert.match(t.props.class, /spin/);
  assert.ok(flat(t.props.children).some((c) => c.type === 'title'));

  const u = Icon({ name: 'no-such-icon' });
  assert.equal(u.type, 'svg');
  assert.equal(flat(u.props.children).length, 0);
});
