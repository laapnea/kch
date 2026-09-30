/**
 * sync-harness.js — headless harness for dev/sync.html (no UI beyond a <pre> status).
 * Boots store + api + sync exactly like main.js (without rendering) and exposes
 *
 *   window.__kch = {
 *     store, actions, sync, api, router, A, sel: {visibleTask, visibleTasks, selectConn},
 *     bootId,                      // random per page load (a reload changes it)
 *     ready: boolean,              // startSession() resolved true
 *     txLog: [{seq, type, entity_id, cmd_id, actor, at}],   // every applied tx (onTx), at = Date.now()
 *     bootstraps: number,          // onBootstrap count
 *     task(id) → visible task, recent(id) → isRecentlyChanged(id), conn() → {status, mode, pending, lastSeq}, status() → summary object,
 *     waitFor(fn, timeoutMs=10000) → Promise<value>  (polls fn() every 20 ms until truthy)
 *   }
 *
 * Playwright drives it with page.evaluate(...) — see tests/e2e/helpers.py (open_harness).
 */
import { store, onTx, onBootstrap, isRecentlyChanged } from '../core/store.js';
import * as actions from '../core/actions.js';
import * as api from '../core/api.js';
import * as router from '../core/router.js';
import { sync, startSession } from '../core/sync.js';
import { A, visibleTask, visibleTasks, selectConn } from '../core/reducer.js';

const pre = document.getElementById('status');

const kch = {
  store, actions, sync, api, router, A,
  sel: { visibleTask, visibleTasks, selectConn },
  bootId: Math.random().toString(36).slice(2),
  ready: false,
  txLog: [],
  bootstraps: 0,
  task(id) { return visibleTask(store.getState(), id); },
  recent(id) { return isRecentlyChanged(id); },
  conn() { return selectConn(store.getState()); },
  status() {
    const s = store.getState();
    const info = sync.info();
    return {
      auth: s.auth, boot: s.boot.phase, loaded: s.loaded, me: s.me ? s.me.name : null,
      conn: s.conn.status, mode: s.conn.mode, seq: s.seq, tasks: Object.keys(s.tasks).length,
      pending: s.pending.length, conflicts: s.conflicts.length, needsResync: s.needsResync,
      presence: s.presence.map((u) => `${u.name}×${u.clients}${u.viewing.length ? '→' + u.viewing.join(',') : ''}`).join(' '),
      bootstraps: kch.bootstraps, sseOpens: info.sseOpens, hellos: info.hellos, polls: info.polls,
      errors: info.errors, resyncs: info.resyncs, esState: info.esState,
    };
  },
  waitFor(fn, timeout = 10000) {
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const tick = () => {
        let v;
        try { v = fn(); } catch (e) { v = undefined; }
        if (v) { resolve(v); return; }
        if (Date.now() - t0 > timeout) { reject(new Error('waitFor timeout')); return; }
        setTimeout(tick, 20);
      };
      tick();
    });
  },
};
window.__kch = kch;

onTx((ev) => {
  kch.txLog.push({ seq: ev.seq, type: ev.type, entity_id: ev.entity_id, cmd_id: ev.cmd_id || null, actor: ev.actor, at: Date.now() });
  if (kch.txLog.length > 5000) kch.txLog.splice(0, 1000);
});
onBootstrap(() => { kch.bootstraps += 1; });

let scheduled = false;
function paint() {
  scheduled = false;
  pre.textContent = JSON.stringify(kch.status(), null, 2);
}
store.subscribe(() => {
  if (!scheduled) { scheduled = true; setTimeout(paint, 50); }
});

router.startRouter();
router.subscribeRoute((r) => sync.setViewing(r.taskId));
sync.setViewing(router.getRoute().taskId);

startSession().then((ok) => { kch.ready = ok; paint(); });
paint();
