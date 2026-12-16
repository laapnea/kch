/**
 * feed-groups.js — «Лента»: several quick edits of one task by one person read as ONE item (UX review #13;
 * Notion folds a burst of page edits the same way). PURE, node-tested (tests/js/ux-fixes.test.mjs).
 *
 *   import { groupQuickEdits, GROUP_WINDOW_MS } from './feed-groups.js';
 *
 *   groupQuickEdits(events newest first, {windowMs}) → events newest first
 *       ADJACENT `task.updated` events (after the feed's filters) of the same person on the same task within
 *       windowMs of the newest one become one event: the newest event with the NET changes of the burst
 *       (field: first «from» → last «to»; a field that ended where it started is dropped) and
 *       `grouped: [seq…]` (newest first). Events of another kind (archive vs edit), rename cascades (no cmd_id)
 *       and anything interleaved with another task stay as they are.
 */
import { eventCategory } from './feed-helpers.js';

export const GROUP_WINDOW_MS = 5 * 60 * 1000;

const tsOf = (ev) => { const t = Date.parse(ev && ev.ts); return Number.isFinite(t) ? t : null; };

function groupable(ev) {
  return !!ev && ev.type === 'task.updated' && !!ev.cmd_id && ev.entity_id != null && !!ev.actor
    && !!ev.payload && typeof ev.payload.changes === 'object' && ev.payload.changes !== null && tsOf(ev) != null;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Net changes of a burst (events newest first): each field from its oldest «from» to its newest «to». */
function netChanges(burst) {
  const out = {};
  const order = [];
  for (let i = burst.length - 1; i >= 0; i--) {          // oldest → newest
    for (const [f, v] of Object.entries(burst[i].payload.changes)) {
      const [from, to] = Array.isArray(v) ? v : [undefined, v];
      if (!(f in out)) { out[f] = [from, to]; order.push(f); } else out[f] = [out[f][0], to];
    }
  }
  const net = {};
  for (const f of order) if (!same(out[f][0], out[f][1]) || out[f][0] === undefined) net[f] = out[f];
  return net;
}

export function groupQuickEdits(events, { windowMs = GROUP_WINDOW_MS } = {}) {
  const list = Array.isArray(events) ? events : [];
  const out = [];
  let i = 0;
  while (i < list.length) {
    const head = list[i];
    if (!groupable(head)) { out.push(head); i += 1; continue; }
    const cat = eventCategory(head);
    const t0 = tsOf(head);
    let j = i + 1;
    while (j < list.length) {
      const ev = list[j];
      if (!groupable(ev) || ev.entity_id !== head.entity_id || ev.actor !== head.actor || eventCategory(ev) !== cat) break;
      if (t0 - tsOf(ev) > windowMs) break;
      j += 1;
    }
    if (j - i < 2) { out.push(head); i += 1; continue; }
    const burst = list.slice(i, j);
    const changes = netChanges(burst);
    out.push({
      ...head,
      payload: { ...head.payload, changes: Object.keys(changes).length ? changes : head.payload.changes },
      grouped: burst.map((e) => e.seq),
    });
    i = j;
  }
  return out;
}
