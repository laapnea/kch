/**
 * reducer.js — PURE store state transitions (SPEC §11). No DOM, no preact, no fetch.
 *
 * ═══ HOW TO USE (for store.js / api.js / sync.js / actions.js) ══════════════════
 *   import { A, initialState, reduce, visibleTasks, visibleTask, selectConn,
 *            buildUpdateCommand, buildCreateCommand, tempTaskFrom, newCmdId } from './reducer.js';
 *   store: state = initialState(); dispatch(action) { state = reduce(state, action); notify(); }
 *
 *   boot / resync        GET api/bootstrap → dispatch({type:A.BOOTSTRAP, data:<response>})
 *                        (keeps overlay, pendingCreates and pending; clears needsResync).
 *                        A snapshot OLDER than events already applied (data.seq < state.seq — the SSE
 *                        stream kept running while the bootstrap was in flight) is safe: the reducer
 *                        re-applies its recent events (state.txLog) on top of it, so nothing is lost
 *                        and seq never goes back. If it cannot (log too short) it sets needsResync
 *                        again — just bootstrap once more.
 *                        ► After every BOOTSTRAP flush the outbox right away: a create the server had
 *                        already committed comes back as `duplicate` and replaces its temp task.
 *   restore outbox       dispatch({type:A.PENDING_SET, cmds: JSON.parse(localStorage.kch_outbox||'[]')})
 *                        (also rebuilds the optimistic overlay / temp tasks of the restored commands,
 *                        so offline edits stay visible and new edits chain on them)
 *   SSE `tx` frame       dispatch({type:A.TX, event})            (dups / old seq are ignored)
 *                        ► coalesce bursts (reconnect replay): buffer frames and dispatch ONE
 *                        {type:A.TX_BATCH, events} per microtask/animation frame — a batch costs
 *                        O(tasks + events), N single TXs cost O(N × tasks).
 *   polling api/events   dispatch({type:A.TX_BATCH, events})     (any order; applied by seq)
 *   SSE `resync` frame   dispatch({type:A.RESYNC_REQUIRED})      → state.needsResync = true
 *   ► whenever state.needsResync becomes true (also set by an `import.done` event) the shell
 *     must re-bootstrap and dispatch A.BOOTSTRAP.
 *   SSE `presence`       dispatch({type:A.PRESENCE, users})
 *   connection           dispatch({type:A.CONN, status:'online'|'connecting'|'offline', mode?:'sse'|'poll'})
 *   login / me           dispatch({type:A.ME, me}); logout → dispatch({type:A.RESET})
 *
 *   updateTask(id, patch, {force}):
 *     const cmdId = newCmdId();
 *     const cmd = buildUpdateCommand(getState(), id, patch, {cmdId, force});   // null → nothing to send
 *     dispatch({type:A.OPTIMISTIC_UPDATE, id, patch, cmdId, cmd});  // overlay wins until the cmd resolves
 *                                                   // (only fields that really change are overlaid)
 *     if (cmd) dispatch({type:A.CMD_QUEUED, cmd});  // outbox (persist state.pending yourself)
 *     … POST api/commands …
 *     2xx  → dispatch({type:A.CMD_RESULT, cmdId, response, cmd})  // applies task (version guard), drops the
 *            overlay of this cmd, removes it from pending, and RECORDS CONFLICTS itself when
 *            response.conflicts is non-empty (do NOT also dispatch CONFLICT_ADD for them).
 *     4xx (not 408/429) → dispatch({type:A.CMD_FAILED, cmdId}) + TOAST_ADD (rollback of overlay/pending create)
 *     network / 502/503/504 → keep it in pending, retry later with the SAME cmd (same cmd_id).
 *   ► OUTBOX = state.pending, in order. The reducer itself may append commands to it (see temp ids
 *     below) — the sender must flush everything in state.pending, not only what it queued.
 *   createTask(data):
 *     const cmd = buildCreateCommand(data, {cmdId}); dispatch({type:A.OPTIMISTIC_CREATE, cmdId,
 *       task: tempTaskFrom(data, {cmdId, actor: me.name, rank})}); dispatch({type:A.CMD_QUEUED, cmd}); …
 *     CMD_RESULT replaces the temp task by the real one and records state.idMap[tempId] = realId
 *     (a router showing ?task=<tempId> can switch to the real id). The SSE `task.created` event
 *     with the same cmd_id does the same if it arrives first.
 *     Editing a task that is still being created (isTempId(id)): buildUpdateCommand returns null — only
 *     dispatch OPTIMISTIC_UPDATE {id: tempId, patch, cmdId}. When the create resolves, the reducer turns
 *     those edits into a task.update of the real id (cmd_id '<createCmdId>:e') appended to state.pending.
 *   ConflictDialog: state.conflicts = [{id, cmdId, taskId, conflicts:[{field,yours,theirs,by,at}], at}]
 *     «Оставить их значение» → dispatch({type:A.CONFLICT_RESOLVE, id, field?})
 *     «Перезаписать моим»   → CONFLICT_RESOLVE + updateTask(taskId, {[field]: yours}, {force:true})
 *   toasts: dispatch({type:A.TOAST_ADD, toast:{id?, message, kind, action?, timeout?}}) / TOAST_REMOVE {id}
 *
 *   selectors: visibleTasks(state) → array (server snapshot + overlay + pending creates), sorted by rank;
 *              memoized: same array while tasks/overlay/pendingCreates are unchanged, and each
 *              un-overlaid task keeps its server object identity; a few changed tasks with unchanged
 *              rank are patched in place (no re-sort). visibleTask(state, id) (follows idMap).
 *              selectConn(state) → {status, mode, pending:number, lastSeq} (memoized).
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * State shape (SPEC §11 + extras):
 * { me, dicts:{status:[],type:[],priority:[],person:[],stream:[]}, tasks:{[id]:serverTask},
 *   overlay:{[id]:{[field]:{value, cmdId}}}, pendingCreates:{[cmdId]:tempTask}, seq, conn:{status, mode},
 *   pending:[cmd…], presence:[{name,clients,viewing}], conflicts:[…], toasts:[…], loaded,
 *   needsResync, idMap:{[tempId]:realId}, tombstones:{[id]:true}, serverTime, version, adminsAll, toastSeq,
 *   conflictSeq, txLog:{from, events:[…]} (events applied after seq `from`, last TX_LOG_MAX), staleBoot,
 *   lastImportSeq (seq of the latest import.done: task events at or before it name a previous incarnation
 *   of the id — an import recreates every task — so the feed must not link / retitle them) }
 *
 * Rules implemented:
 * - tx with seq ≤ state.seq → ignored (same state object returned); else applied and state.seq = seq.
 * - task snapshots replace the server task only if version > local version (or unknown task);
 *   deleted ids are tombstoned (ids are never reused) until the next BOOTSTRAP.
 * - dict.changed / dict.renamed (+ cascaded task snapshots) / dict.deleted update dicts;
 *   a person item change updates me.era / me.name when it is «me».
 * - import.done → needsResync = true, lastImportSeq = its seq (BOOTSTRAP sets it from last_import_seq).
 * - BOOTSTRAP never moves seq backwards (see above).
 * - CMD_RESULT never advances seq (events between would be skipped); a dict event carried in a
 *   response is applied only if its seq is still ahead of state.seq (SSE will re-deliver it anyway).
 * - A task snapshot from a CMD_RESULT is applied only for known tasks or for our own create.
 */

import { EDITABLE_FIELDS, KIND_FIELD, normalizeField, normalizePatch } from './model.js';
import { eraFor } from './eras.js';

export const A = Object.freeze({
  BOOTSTRAP: 'bootstrap',
  TX: 'tx',
  TX_BATCH: 'tx_batch',
  RESYNC_REQUIRED: 'resync_required',
  OPTIMISTIC_UPDATE: 'optimistic_update',
  OPTIMISTIC_CREATE: 'optimistic_create',
  CMD_QUEUED: 'cmd_queued',
  CMD_RESULT: 'cmd_result',
  CMD_FAILED: 'cmd_failed',
  PENDING_SET: 'pending_set',
  CONFLICT_ADD: 'conflict_add',
  CONFLICT_RESOLVE: 'conflict_resolve',
  PRESENCE: 'presence',
  CONN: 'conn',
  ME: 'me',
  TOAST_ADD: 'toast_add',
  TOAST_REMOVE: 'toast_remove',
  RESET: 'reset',
});

const MAX_TOASTS = 5;
const TEMP_PREFIX = 'tmp-';
/** How many applied events are kept to repair a stale BOOTSTRAP snapshot. */
export const TX_LOG_MAX = 1000;

function emptyDicts() {
  return { status: [], type: [], priority: [], person: [], stream: [] };
}

export function initialState() {
  return {
    me: null,
    dicts: emptyDicts(),
    tasks: {},
    overlay: {},
    pendingCreates: {},
    seq: 0,
    conn: { status: 'connecting', mode: 'sse' },
    pending: [],
    presence: [],
    conflicts: [],
    toasts: [],
    loaded: false,
    needsResync: false,
    idMap: {},
    tombstones: {},
    serverTime: null,
    version: null,
    adminsAll: false,
    toastSeq: 0,
    conflictSeq: 0,
    txLog: { from: 0, events: [] },
    staleBoot: 0,
    lastImportSeq: 0,
  };
}

// ─── ids / command builders ─────────────────────────────────────────────────

export function tempIdFor(cmdId) { return TEMP_PREFIX + cmdId; }
export function isTempId(id) { return typeof id === 'string' && id.startsWith(TEMP_PREFIX); }

/** Random command id (uuid v4 when crypto is available). */
export function newCmdId() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  let s = '';
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-a${s.slice(17, 20)}-${s.slice(20, 32)}`;
}

/** cmd_id of the task.update the reducer queues for edits made while a create was pending (≤ 64 chars). */
export function editCmdIdFor(createCmdId) {
  const base = String(createCmdId);
  return (base.length > 62 ? base.slice(0, 62) : base) + ':e';
}

/**
 * task.update command with field-level CAS.
 * from = CURRENT SERVER value, except when a field already has an in-flight overlay from an
 * earlier command of ours: then from = that overlay value (the earlier command is ahead of this
 * one in the ordered outbox, so the server will hold that value when this one runs — avoids
 * conflicting with ourselves on quick successive edits / offline replays).
 * Fields whose from === to are dropped. Returns null if nothing changes, the task is unknown,
 * or the id is a temp id (a pending create — see the HOW-TO).
 */
export function buildUpdateCommand(state, id, patch, { cmdId, force = false } = {}) {
  const server = state.tasks[id];
  if (!server || isTempId(id)) return null;
  const ov = state.overlay[id] || {};
  const changes = {};
  for (const [field, raw] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
    if (!EDITABLE_FIELDS.includes(field)) continue;
    const to = normalizeField(field, raw);
    const from = normalizeField(field, ov[field] ? ov[field].value : server[field]);
    if (from === to) continue;
    changes[field] = { from, to };
  }
  if (!Object.keys(changes).length) return null;
  const cmd = { cmd_id: cmdId || newCmdId(), type: 'task.update', task_id: id, changes };
  if (force) cmd.force = true;
  return cmd;
}

/** task.create command (data normalized, unknown fields dropped). */
export function buildCreateCommand(data, { cmdId } = {}) {
  return { cmd_id: cmdId || newCmdId(), type: 'task.create', data: normalizePatch(data) };
}

/**
 * Temp task shown until the create resolves (id = tmp-<cmdId>, _pending = true). Status: the server's rule —
 * «Backlog» only when `data` has no status key; an explicit null («Без статуса») stays null.
 */
export function tempTaskFrom(data, { cmdId, actor = null, rank = null, now = null } = {}) {
  const d = normalizePatch(data);
  const ts = now || new Date().toISOString();
  return {
    id: tempIdFor(cmdId), num: null,
    title: d.title ?? '', stream: d.stream ?? null, jira: d.jira ?? null, type: d.type ?? null,
    status: hasOwn(d, 'status') ? d.status : 'Backlog', owner: d.owner ?? null, priority: d.priority ?? null,
    start_date: d.start_date ?? null, end_date: d.end_date ?? null, deadline: d.deadline ?? null,
    depends_on: d.depends_on ?? null, progress: d.progress ?? null, comment: d.comment ?? null,
    archived: d.archived ?? false,
    rank: Number.isFinite(d.rank) ? d.rank : (Number.isFinite(rank) ? rank : Number.MAX_SAFE_INTEGER),
    created_at: ts, created_by: actor, updated_at: ts, updated_by: actor, closed_at: null,
    version: 0, _pending: true, _cmdId: cmdId,
  };
}

// ─── low-level helpers ───────────────────────────────────────────────────────

function vnum(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** Shallow copy of a big id-keyed map (faster than spread for thousands of keys). */
function copyMap(m) {
  const r = {};
  const ks = Object.keys(m);
  for (let i = 0; i < ks.length; i++) r[ks[i]] = m[ks[i]];
  return r;
}

/**
 * Write one task snapshot. `ctx.owned` is a tasks map created during THIS reduce call (never
 * visible outside yet), so it may be mutated in place — a batch of k events costs one O(n) copy
 * instead of k. Without ctx (or when s.tasks is not the owned map) the map is copied.
 */
function writeTask(s, task, ctx) {
  if (ctx && ctx.owned && ctx.owned === s.tasks) {
    s.tasks[task.id] = task;
    return s;
  }
  const tasks = copyMap(s.tasks);
  tasks[task.id] = task;
  if (ctx) ctx.owned = tasks;
  return { ...s, tasks };
}

/** Put a task snapshot if newer (or unknown and not tombstoned). Returns the same state if unchanged. */
function putTask(s, task, ctx) {
  if (!task || typeof task !== 'object' || task.id == null) return s;
  if (s.tombstones[task.id]) return s;
  const cur = s.tasks[task.id];
  if (cur && !(vnum(task.version) > vnum(cur.version))) return s;
  return writeTask(s, task, ctx);
}

function removeTask(s, id) {
  if (id == null) return s;
  const out = { ...s, tombstones: { ...s.tombstones, [id]: true } };
  if (s.tasks[id]) {
    const tasks = copyMap(s.tasks);
    delete tasks[id];
    out.tasks = tasks;
  }
  if (s.overlay[id]) {
    const overlay = { ...s.overlay };
    delete overlay[id];
    out.overlay = overlay;
  }
  if (s.conflicts.some((c) => c.taskId === id)) out.conflicts = s.conflicts.filter((c) => c.taskId !== id);
  return out;
}

function sortDictList(list) {
  return list.slice().sort((a, b) => {
    const x = Number(a.sort_order), y = Number(b.sort_order);
    if (x !== y && Number.isFinite(x) && Number.isFinite(y)) return x - y;
    return String(a.value).localeCompare(String(b.value), 'ru');
  });
}

function normalizeDicts(d) {
  const out = emptyDicts();
  if (d && typeof d === 'object') {
    for (const k of Object.keys(d)) {
      if (k !== '__proto__' && Array.isArray(d[k])) out[k] = sortDictList(d[k].filter((x) => x && typeof x === 'object'));
    }
  }
  return out;
}

function updateMeFromPerson(me, item, dicts) {
  if (!me || !item || item.value !== me.name) return me;
  const era = eraFor(item, dicts);
  return era === me.era ? me : { ...me, era };
}

function applyDictItems(s, kind, items) {
  if (!kind || typeof kind !== 'string' || !Array.isArray(items) || !items.length) return s;
  const list = (hasOwn(s.dicts, kind) ? s.dicts[kind] : []).slice();
  for (const it of items) {
    if (!it || typeof it !== 'object' || it.value == null) continue;
    const i = list.findIndex((x) => x.value === it.value);
    if (i >= 0) list[i] = it; else list.push(it);
  }
  const dicts = { ...s.dicts, [kind]: sortDictList(list) };
  let me = s.me;
  if (kind === 'person') for (const it of items) me = updateMeFromPerson(me, it, dicts);
  return { ...s, dicts, me };
}

function applyDictRename(s, p, ctx) {
  const { kind, old: oldV, new: newV, item } = p;
  if (!kind || typeof kind !== 'string') return s;
  const cur = hasOwn(s.dicts, kind) ? s.dicts[kind] : [];
  const list = cur.filter((x) => x.value !== oldV && x.value !== newV);
  if (item && typeof item === 'object') list.push(item);
  else {
    const prev = cur.find((x) => x.value === oldV);
    if (prev) list.push({ ...prev, value: newV });
  }
  let out = { ...s, dicts: { ...s.dicts, [kind]: sortDictList(list) } };
  for (const t of Array.isArray(p.tasks) ? p.tasks : []) out = putTask(out, t, ctx);
  // overlay values that still reference the old value follow the rename
  const field = KIND_FIELD[kind];
  let overlay = out.overlay;
  if (field) {
    for (const [id, ov] of Object.entries(out.overlay)) {
      if (ov[field] && ov[field].value === oldV) {
        if (overlay === out.overlay) overlay = { ...out.overlay };
        overlay[id] = { ...ov, [field]: { ...ov[field], value: newV } };
      }
    }
  }
  let me = out.me;
  if (kind === 'person' && me && me.name === oldV) me = { ...me, name: newV };
  if (kind === 'person' && item) me = updateMeFromPerson(me, item, out.dicts);
  return { ...out, overlay, me };
}

function applyDictDelete(s, p) {
  const { kind, value } = p;
  if (!kind || typeof kind !== 'string' || !hasOwn(s.dicts, kind) || !Array.isArray(s.dicts[kind])) return s;
  const list = s.dicts[kind].filter((x) => x.value !== value);
  if (list.length === s.dicts[kind].length) return s;
  return { ...s, dicts: { ...s.dicts, [kind]: list } };
}

/** Drop overlay entries owned by cmdId (optionally only for one task / some fields). */
function dropOverlayByCmd(s, cmdId, taskId = null, fields = null) {
  if (!cmdId) return s;
  let overlay = s.overlay;
  const ids = taskId != null ? (s.overlay[taskId] ? [taskId] : []) : Object.keys(s.overlay);
  for (const id of ids) {
    const ov = s.overlay[id];
    let next = null;
    for (const [f, e] of Object.entries(ov)) {
      if (e.cmdId === cmdId && (!fields || fields.includes(f))) {
        if (!next) next = { ...ov };
        delete next[f];
      }
    }
    if (next) {
      if (overlay === s.overlay) overlay = { ...s.overlay };
      if (Object.keys(next).length) overlay[id] = next; else delete overlay[id];
    }
  }
  return overlay === s.overlay ? s : { ...s, overlay };
}

/**
 * The create `cmdId` resolved to `realTask`: remove the temp task, map tempId → realId, and turn
 * edits made on the temp task (overlay[tempId]) into a queued task.update of the real task.
 */
function ackCreate(s, cmdId, realTask) {
  const temp = s.pendingCreates[cmdId];
  if (!temp) return s;
  const pendingCreates = { ...s.pendingCreates };
  delete pendingCreates[cmdId];
  const out = { ...s, pendingCreates };
  const realId = realTask && typeof realTask === 'object' && realTask.id != null ? realTask.id : null;
  if (realId != null) out.idMap = { ...s.idMap, [temp.id]: realId };
  const tempOv = s.overlay[temp.id];
  if (tempOv) {
    const overlay = { ...s.overlay };
    delete overlay[temp.id];
    out.overlay = overlay;
    if (realId != null && !s.tombstones[realId]) {
      const editId = editCmdIdFor(cmdId);
      const changes = {};
      const moved = { ...(overlay[realId] || {}) };
      for (const [f, e] of Object.entries(tempOv)) {
        if (!EDITABLE_FIELDS.includes(f)) continue;
        const from = normalizeField(f, realTask[f]);
        const to = normalizeField(f, e.value);
        if (from === to) continue;
        changes[f] = { from, to };
        moved[f] = { value: to, cmdId: editId };
      }
      if (Object.keys(changes).length && !s.pending.some((c) => c && c.cmd_id === editId)) {
        overlay[realId] = moved;
        out.pending = [...s.pending, { cmd_id: editId, type: 'task.update', task_id: realId, changes }];
      }
    }
  }
  return out;
}

function removePending(s, cmdId) {
  if (!s.pending.some((c) => c && c.cmd_id === cmdId)) return s;
  return { ...s, pending: s.pending.filter((c) => !c || c.cmd_id !== cmdId) };
}

/** Pending creates whose command is no longer in the outbox can never resolve → drop them. */
function dropOrphanCreates(s) {
  const keys = Object.keys(s.pendingCreates);
  if (!keys.length) return s;
  const live = new Set(s.pending.map((c) => c && c.cmd_id));
  const orphans = keys.filter((k) => !live.has(k));
  if (!orphans.length) return s;
  const pendingCreates = { ...s.pendingCreates };
  let overlay = s.overlay;
  for (const k of orphans) {
    const t = pendingCreates[k];
    delete pendingCreates[k];
    if (t && overlay[t.id]) {
      if (overlay === s.overlay) overlay = { ...s.overlay };
      delete overlay[t.id];
    }
  }
  return { ...s, pendingCreates, overlay };
}

/**
 * Rebuild the optimistic view of restored outbox commands (after a reload): task.update → overlay
 * (later commands win per field), task.create → temp task. Existing entries are kept.
 */
function restoreOptimistic(s, cmds, now) {
  let overlay = s.overlay;
  let pendingCreates = s.pendingCreates;
  for (const c of cmds) {
    if (c.type === 'task.update' && c.task_id != null && c.changes && typeof c.changes === 'object') {
      let next = null;
      for (const [f, ch] of Object.entries(c.changes)) {
        if (!EDITABLE_FIELDS.includes(f) || !ch || typeof ch !== 'object' || !hasOwn(ch, 'to')) continue;
        if (!next) next = { ...(overlay[c.task_id] || {}) };
        next[f] = { value: normalizeField(f, ch.to), cmdId: c.cmd_id };
      }
      if (next) {
        if (overlay === s.overlay) overlay = { ...s.overlay };
        overlay[c.task_id] = next;
      }
    } else if (c.type === 'task.create' && !pendingCreates[c.cmd_id]) {
      if (pendingCreates === s.pendingCreates) pendingCreates = { ...s.pendingCreates };
      pendingCreates[c.cmd_id] = tempTaskFrom(c.data && typeof c.data === 'object' ? c.data : {}, {
        cmdId: c.cmd_id, actor: s.me ? s.me.name : null, now,
      });
    }
  }
  return overlay === s.overlay && pendingCreates === s.pendingCreates ? s : { ...s, overlay, pendingCreates };
}

function addConflict(s, c) {
  if (!c || !Array.isArray(c.conflicts) || !c.conflicts.length) return s;
  let conflictSeq = s.conflictSeq || 0;
  let id = c.id || c.cmdId;
  if (!id) {
    // monotonic: a generated id can never collide with a still-open conflict
    do { conflictSeq += 1; id = `c${conflictSeq}-${c.taskId || ''}`; } while (s.conflicts.some((x) => x.id === id));
  }
  const entry = { id, cmdId: c.cmdId || null, taskId: c.taskId || null, conflicts: c.conflicts.slice(), at: c.at || null };
  const i = s.conflicts.findIndex((x) => x.id === id);
  const conflicts = s.conflicts.slice();
  if (i >= 0) conflicts[i] = entry; else conflicts.push(entry);
  return { ...s, conflicts, conflictSeq };
}

/** Apply an event's payload WITHOUT the seq check / seq advance. */
function applyEventBody(s, ev, ctx) {
  const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
  switch (ev.type) {
    case 'task.created':
    case 'task.updated': {
      let out = s;
      if (p.task && typeof p.task === 'object') out = putTask(out, p.task, ctx);
      else if (p.changes && typeof p.changes === 'object' && ev.entity_id != null && s.tasks[ev.entity_id]) {
        const cur = s.tasks[ev.entity_id];
        if (vnum(ev.version) > vnum(cur.version)) {
          const next = { ...cur, version: ev.version };
          for (const [f, v] of Object.entries(p.changes)) next[f] = Array.isArray(v) ? v[1] : v;
          out = writeTask(out, next, ctx);
        }
      }
      if (ev.cmd_id) {
        if (ev.type === 'task.created') {
          out = ackCreate(out, ev.cmd_id, p.task);
        } else {
          const id = ev.entity_id != null ? ev.entity_id : (p.task && p.task.id);
          out = dropOverlayByCmd(out, ev.cmd_id, id, Object.keys(p.changes && typeof p.changes === 'object' ? p.changes : {}));
        }
      }
      return out;
    }
    case 'task.deleted':
      return removeTask(s, ev.entity_id != null ? ev.entity_id : (p.task && p.task.id));
    case 'dict.changed':
      return applyDictItems(s, p.kind, p.items);
    case 'dict.renamed':
      return applyDictRename(s, p, ctx);
    case 'dict.deleted':
      return applyDictDelete(s, p);
    case 'import.done': {
      const seq = evSeq(ev);
      const lastImportSeq = Number.isFinite(seq) && seq > (s.lastImportSeq || 0) ? seq : (s.lastImportSeq || 0);
      return s.needsResync && lastImportSeq === s.lastImportSeq ? s : { ...s, needsResync: true, lastImportSeq };
    }
    default:
      return s;
  }
}

function evSeq(ev) {
  if (!ev || typeof ev !== 'object') return NaN;
  const n = Number(ev.seq);
  return ev.seq == null || ev.seq === '' ? NaN : n;
}

/** Apply one event if its seq is new. Returns the same state object when ignored. */
function applyTx(s, ev, ctx) {
  const seq = evSeq(ev);
  if (!Number.isFinite(seq) || seq <= s.seq) return s;
  const out = applyEventBody(s, ev, ctx);
  return { ...out, seq };
}

/** Apply events (any order; duplicates / old ones skipped) and log them. */
function applyEvents(s, events, ctx = { owned: null }) {
  const evs = events.filter((e) => Number.isFinite(evSeq(e)) && evSeq(e) > s.seq)
    .sort((a, b) => evSeq(a) - evSeq(b));
  if (!evs.length) return s;
  let out = s;
  const applied = [];
  for (const ev of evs) {
    const next = applyTx(out, ev, ctx);
    if (next !== out) { applied.push(ev); out = next; }
  }
  return applied.length ? { ...out, txLog: appendLog(s.txLog, applied) } : s;
}

function appendLog(log, evs) {
  const cur = log && Array.isArray(log.events) ? log : { from: 0, events: [] };
  if (!evs.length) return cur;
  let events = cur.events.concat(evs);
  let from = cur.from;
  if (events.length > TX_LOG_MAX) {
    const drop = events.length - TX_LOG_MAX;
    from = evSeq(events[drop - 1]);
    events = events.slice(drop);
  }
  return { from, events };
}

// ─── the reducer ─────────────────────────────────────────────────────────────

export function reduce(state, action) {
  const s = state || initialState();
  if (!action || !action.type) return s;
  switch (action.type) {
    case A.BOOTSTRAP: {
      const d = action.data && typeof action.data === 'object' ? action.data : {};
      const dSeq = Number.isFinite(Number(d.seq)) && d.seq != null ? Number(d.seq) : 0;
      const tasks = {};
      for (const t of Array.isArray(d.tasks) ? d.tasks : []) if (t && typeof t === 'object' && t.id != null) tasks[t.id] = t;
      let out = {
        ...s,
        me: d.me !== undefined ? d.me : s.me,
        dicts: normalizeDicts(d.dicts),
        tasks,
        tombstones: {},
        seq: dSeq,
        loaded: true,
        needsResync: false,
        serverTime: d.server_time ?? null,
        version: d.version ?? null,
        adminsAll: !!d.admins_all,
        lastImportSeq: Number.isFinite(Number(d.last_import_seq)) && d.last_import_seq != null ? Number(d.last_import_seq) : 0,
        txLog: { from: dSeq, events: [] },
        staleBoot: 0,
      };
      if (dSeq < s.seq) {
        // The snapshot is older than events we already applied (SSE kept running while the
        // bootstrap request was in flight). SSE will not re-send them, so re-apply them here.
        const log = s.txLog && Array.isArray(s.txLog.events) ? s.txLog : { from: Infinity, events: [] };
        if (dSeq >= log.from) {
          const replay = log.events.filter((e) => evSeq(e) > dSeq);
          const ctx = { owned: tasks }; // `tasks` was built above → mutate freely
          for (const ev of replay) out = applyTx(out, ev, ctx);
          out = { ...out, txLog: { from: dSeq, events: replay } };
        } else if (!s.staleBoot) {
          // cannot repair (log too short): keep seq, ask the shell for a fresh snapshot
          out = { ...out, seq: s.seq, needsResync: true, staleBoot: 1, txLog: { from: s.seq, events: [] } };
        }
        // else: a second unrepairable older snapshot in a row — the server's seq went back
        // (restored backup): accept it as the truth.
      }
      return dropOrphanCreates(out);
    }

    case A.TX: {
      const ev = action.event;
      if (!Number.isFinite(evSeq(ev)) || evSeq(ev) <= s.seq) return s;
      return applyEvents(s, [ev]);
    }

    case A.TX_BATCH:
      return applyEvents(s, Array.isArray(action.events) ? action.events : []);

    case A.RESYNC_REQUIRED:
      return s.needsResync ? s : { ...s, needsResync: true };

    case A.OPTIMISTIC_UPDATE: {
      const cmd = action.cmd && typeof action.cmd === 'object' ? action.cmd : null;
      const id = action.id != null ? action.id : (cmd ? cmd.task_id : null);
      if (id == null) return s;
      const cmdId = action.cmdId || (cmd && cmd.cmd_id) || null;
      const ov = s.overlay[id] || {};
      let entries;
      if (cmd && cmd.changes && typeof cmd.changes === 'object') {
        // exactly the fields the command will change
        entries = Object.entries(cmd.changes)
          .filter(([, ch]) => ch && typeof ch === 'object' && hasOwn(ch, 'to'))
          .map(([f, ch]) => [f, ch.to]);
      } else if (action.patch && typeof action.patch === 'object') {
        // same rule as buildUpdateCommand: a field equal to its current (overlay or server)
        // value is not part of the command, so it must not be overlaid either
        const base = s.tasks[id] || findTemp(s, id);
        entries = Object.entries(action.patch).filter(([f, v]) => {
          if (!EDITABLE_FIELDS.includes(f)) return false;
          if (!base) return true; // task not loaded yet: keep the edit
          const cur = ov[f] ? ov[f].value : base[f];
          return normalizeField(f, cur) !== normalizeField(f, v);
        });
      } else return s;
      const next = { ...ov };
      let changed = false;
      for (const [f, v] of entries) {
        if (!EDITABLE_FIELDS.includes(f)) continue;
        next[f] = { value: normalizeField(f, v), cmdId };
        changed = true;
      }
      return changed ? { ...s, overlay: { ...s.overlay, [id]: next } } : s;
    }

    case A.OPTIMISTIC_CREATE: {
      const { cmdId, task } = action;
      if (!cmdId || !task || typeof task !== 'object') return s;
      const temp = { ...task, id: task.id || tempIdFor(cmdId), _pending: true, _cmdId: cmdId };
      return { ...s, pendingCreates: { ...s.pendingCreates, [cmdId]: temp } };
    }

    case A.CMD_QUEUED: {
      const cmd = action.cmd;
      if (!cmd || typeof cmd !== 'object' || !cmd.cmd_id || s.pending.some((c) => c && c.cmd_id === cmd.cmd_id)) return s;
      return { ...s, pending: [...s.pending, cmd] };
    }

    case A.PENDING_SET: {
      const cmds = Array.isArray(action.cmds) ? action.cmds.filter((c) => c && typeof c === 'object' && c.cmd_id) : [];
      return restoreOptimistic({ ...s, pending: cmds }, cmds, action.now || null);
    }

    case A.CMD_RESULT: {
      const cmdId = action.cmdId || (action.cmd && action.cmd.cmd_id);
      const r = action.response && typeof action.response === 'object' ? action.response : {};
      const pendingCmd = s.pending.find((c) => c && c.cmd_id === cmdId);
      const cmd = action.cmd || pendingCmd || null;
      const isCreate = (cmd && cmd.type === 'task.create') || !!s.pendingCreates[cmdId];
      let out = s;
      const ev = r.event && typeof r.event === 'object' ? r.event : null;
      if (ev && ev.type === 'task.deleted') {
        out = removeTask(out, ev.entity_id || (r.task && r.task.id) || (cmd && cmd.task_id));
      } else if (r.task && typeof r.task === 'object' && (isCreate || out.tasks[r.task.id])) {
        out = putTask(out, r.task);
      }
      if (ev && typeof ev.type === 'string' && !ev.type.startsWith('task.') && Number(ev.seq) > out.seq) {
        out = applyEventBody(out, ev);
      }
      if (isCreate) out = ackCreate(out, cmdId, r.task);
      out = dropOverlayByCmd(out, cmdId);
      out = removePending(out, cmdId);
      if (Array.isArray(r.conflicts) && r.conflicts.length) {
        out = addConflict(out, {
          id: cmdId, cmdId, taskId: (r.task && r.task.id) || (cmd && cmd.task_id) || null,
          conflicts: r.conflicts, at: action.at || null,
        });
      }
      return out;
    }

    case A.CMD_FAILED: {
      const cmdId = action.cmdId || (action.cmd && action.cmd.cmd_id);
      let out = dropOverlayByCmd(s, cmdId);
      const temp = out.pendingCreates[cmdId];
      if (temp) {
        const pendingCreates = { ...out.pendingCreates };
        delete pendingCreates[cmdId];
        out = { ...out, pendingCreates };
        if (out.overlay[temp.id]) { // edits of a task that will never exist
          const overlay = { ...out.overlay };
          delete overlay[temp.id];
          out = { ...out, overlay };
        }
      }
      return removePending(out, cmdId);
    }

    case A.CONFLICT_ADD:
      return addConflict(s, action.conflict);

    case A.CONFLICT_RESOLVE: {
      const i = s.conflicts.findIndex((c) => c.id === action.id);
      if (i < 0) return s;
      const conflicts = s.conflicts.slice();
      if (action.field) {
        const rest = conflicts[i].conflicts.filter((c) => c.field !== action.field);
        if (rest.length) conflicts[i] = { ...conflicts[i], conflicts: rest };
        else conflicts.splice(i, 1);
      } else conflicts.splice(i, 1);
      return { ...s, conflicts };
    }

    case A.PRESENCE:
      return { ...s, presence: Array.isArray(action.users) ? action.users : [] };

    case A.CONN: {
      const { type, ...rest } = action;
      const conn = { ...s.conn, ...rest };
      if (conn.status === s.conn.status && conn.mode === s.conn.mode && Object.keys(rest).every((k) => s.conn[k] === rest[k])) return s;
      return { ...s, conn };
    }

    case A.ME:
      return { ...s, me: action.me || null };

    case A.TOAST_ADD: {
      const t = action.toast && typeof action.toast === 'object' ? action.toast : {};
      const toastSeq = s.toastSeq + 1;
      const toast = { kind: 'info', ...t, id: t.id != null ? t.id : 't' + toastSeq };
      const toasts = [...s.toasts.filter((x) => x.id !== toast.id), toast].slice(-MAX_TOASTS);
      return { ...s, toasts, toastSeq };
    }

    case A.TOAST_REMOVE: {
      if (!s.toasts.some((x) => x.id === action.id)) return s;
      return { ...s, toasts: s.toasts.filter((x) => x.id !== action.id) };
    }

    case A.RESET:
      return initialState();

    default:
      return s;
  }
}

function findTemp(s, id) {
  if (!isTempId(id)) return null;
  for (const k of Object.keys(s.pendingCreates)) if (s.pendingCreates[k].id === id) return s.pendingCreates[k];
  return null;
}

// ─── selectors ───────────────────────────────────────────────────────────────

const mergedCache = new WeakMap(); // serverTask → {ov, merged}

function mergeTask(serverTask, ov) {
  if (!ov) return serverTask;
  const c = mergedCache.get(serverTask);
  if (c && c.ov === ov) return c.merged;
  const merged = { ...serverTask };
  const fields = [];
  for (const [f, e] of Object.entries(ov)) { merged[f] = e.value; fields.push(f); }
  merged._optimistic = fields; // fields currently shown from the optimistic overlay
  mergedCache.set(serverTask, { ov, merged });
  return merged;
}

function byRank(a, b) {
  const ra = Number(a.rank), rb = Number(b.rank);
  if (ra !== rb && Number.isFinite(ra) && Number.isFinite(rb)) return ra - rb;
  const na = Number.isFinite(a.num) ? a.num : Infinity, nb = Number.isFinite(b.num) ? b.num : Infinity;
  if (na !== nb) return na < nb ? -1 : 1;
  return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
}

/** Above this many changed tasks a full rebuild (with sort) is cheaper than patching. */
const INCREMENTAL_MAX = 64;

let vtCache = { tasks: null, overlay: null, pendingCreates: null, result: [], count: 0, pos: new Map() };

function fullVisible(state) {
  const out = [];
  const ids = Object.keys(state.tasks);
  for (const id of ids) out.push(mergeTask(state.tasks[id], state.overlay[id]));
  for (const k of Object.keys(state.pendingCreates)) {
    const t = state.pendingCreates[k];
    out.push(mergeTask(t, state.overlay[t.id]));
  }
  out.sort(byRank);
  const pos = new Map();
  for (let i = 0; i < out.length; i++) pos.set(out[i].id, i);
  return { result: out, count: ids.length, pos };
}

/**
 * Patch the previous result when only a few server tasks / overlays changed and none of them
 * moved (same rank & num) and no task appeared or disappeared. null → do a full rebuild.
 */
function incrementalVisible(state) {
  const prev = vtCache;
  if (!prev.tasks || prev.pendingCreates !== state.pendingCreates) return null;
  const changed = new Set();
  if (prev.tasks !== state.tasks) {
    let n = 0;
    for (const id in state.tasks) {
      n++;
      const t = state.tasks[id];
      if (prev.tasks[id] !== t) {
        if (prev.tasks[id] === undefined) return null; // added
        changed.add(id);
        if (changed.size > INCREMENTAL_MAX) return null;
      }
    }
    if (n !== prev.count) return null; // removed
  }
  if (prev.overlay !== state.overlay) {
    for (const id in state.overlay) if (prev.overlay[id] !== state.overlay[id]) changed.add(id);
    for (const id in prev.overlay) if (!hasOwn(state.overlay, id)) changed.add(id);
    if (changed.size > INCREMENTAL_MAX) return null;
  }
  if (!changed.size) return { result: prev.result, count: prev.count, pos: prev.pos };
  const result = prev.result.slice();
  for (const id of changed) {
    const base = state.tasks[id];
    if (!base) {
      if (prev.pos.has(id)) return null; // a temp task's overlay changed → rebuild
      continue; // overlay for an unknown id: not visible
    }
    const i = prev.pos.get(id);
    if (i === undefined) return null;
    const merged = mergeTask(base, state.overlay[id]);
    const old = result[i];
    if (!Object.is(Number(old.rank), Number(merged.rank)) || old.num !== merged.num) return null; // order may change
    result[i] = merged;
  }
  return { result, count: prev.count, pos: prev.pos };
}

/** All visible tasks (incl. archived): server snapshot + overlay + pending creates, by rank. Memoized. */
export function visibleTasks(state) {
  if (vtCache.tasks === state.tasks && vtCache.overlay === state.overlay && vtCache.pendingCreates === state.pendingCreates) {
    return vtCache.result;
  }
  const r = incrementalVisible(state) || fullVisible(state);
  vtCache = { tasks: state.tasks, overlay: state.overlay, pendingCreates: state.pendingCreates, ...r };
  return r.result;
}

/** One visible task by id (temp ids are followed through idMap once the create resolved). */
export function visibleTask(state, id) {
  if (id == null) return null;
  const t = state.tasks[id];
  if (t) return mergeTask(t, state.overlay[id]);
  for (const k of Object.keys(state.pendingCreates)) {
    const p = state.pendingCreates[k];
    if (p.id === id) return mergeTask(p, state.overlay[id]);
  }
  const real = state.idMap[id];
  if (real && state.tasks[real]) return mergeTask(state.tasks[real], state.overlay[real]);
  return null;
}

/** Server value of a task (without the overlay). */
export function serverTask(state, id) {
  return state.tasks[id] || null;
}

/** Conflicts for one task. */
export function taskConflicts(state, id) {
  return state.conflicts.filter((c) => c.taskId === id);
}

let connCache = { conn: null, pending: null, seq: null, result: null };

/** {status, mode, pending:number, lastSeq} — memoized for useConn(). */
export function selectConn(state) {
  if (connCache.conn === state.conn && connCache.pending === state.pending && connCache.seq === state.seq) return connCache.result;
  const result = { ...state.conn, status: state.conn.status, pending: state.pending.length, lastSeq: state.seq };
  connCache = { conn: state.conn, pending: state.pending, seq: state.seq, result };
  return result;
}
