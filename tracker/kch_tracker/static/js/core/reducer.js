/**
 * reducer.js — PURE store state transitions (SPEC §11). No DOM, no preact, no fetch.
 *
 * ═══ HOW TO USE (for store.js / api.js / sync.js / actions.js) ══════════════════
 *   import { A, initialState, reduce, visibleTasks, visibleTask, selectConn,
 *            buildUpdateCommand, buildCreateCommand, tempTaskFrom, newCmdId } from './reducer.js';
 *   store: state = initialState(); dispatch(action) { state = reduce(state, action); notify(); }
 *
 *   boot / resync        GET api/bootstrap → dispatch({type:A.BOOTSTRAP, data:<response>})
 *                        (keeps overlay, pendingCreates and pending; clears needsResync)
 *   restore outbox       dispatch({type:A.PENDING_SET, cmds: JSON.parse(localStorage.kch_outbox||'[]')})
 *   SSE `tx` frame       dispatch({type:A.TX, event})            (dups / old seq are ignored)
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
 *     const cmd = buildUpdateCommand(getState(), id, patch, {cmdId, force});   // null → nothing to do
 *     dispatch({type:A.OPTIMISTIC_UPDATE, id, patch, cmdId});   // overlay wins until the cmd resolves
 *     dispatch({type:A.CMD_QUEUED, cmd});                       // outbox (persist state.pending yourself)
 *     … POST api/commands …
 *     2xx  → dispatch({type:A.CMD_RESULT, cmdId, response, cmd})  // applies task (version guard), drops the
 *            overlay of this cmd, removes it from pending, and RECORDS CONFLICTS itself when
 *            response.conflicts is non-empty (do NOT also dispatch CONFLICT_ADD for them).
 *     4xx (not 408/429) → dispatch({type:A.CMD_FAILED, cmdId}) + TOAST_ADD (rollback of overlay/pending create)
 *     network / 502/503/504 → keep it in pending, retry later with the SAME cmd (same cmd_id).
 *   createTask(data):
 *     const cmd = buildCreateCommand(data, {cmdId}); dispatch({type:A.OPTIMISTIC_CREATE, cmdId,
 *       task: tempTaskFrom(data, {cmdId, actor: me.name, rank})}); dispatch({type:A.CMD_QUEUED, cmd}); …
 *     CMD_RESULT replaces the temp task by the real one and records state.idMap[tempId] = realId
 *     (a router showing ?task=<tempId> can switch to the real id). The SSE `task.created` event
 *     with the same cmd_id does the same if it arrives first. Never send task.update for a temp id
 *     (isTempId(id)) — wait for idMap.
 *   ConflictDialog: state.conflicts = [{id, cmdId, taskId, conflicts:[{field,yours,theirs,by,at}], at}]
 *     «Оставить их значение» → dispatch({type:A.CONFLICT_RESOLVE, id, field?})
 *     «Перезаписать моим»   → CONFLICT_RESOLVE + updateTask(taskId, {[field]: yours}, {force:true})
 *   toasts: dispatch({type:A.TOAST_ADD, toast:{id?, message, kind, action?, timeout?}}) / TOAST_REMOVE {id}
 *
 *   selectors: visibleTasks(state) → array (server snapshot + overlay + pending creates), sorted by rank;
 *              memoized: same array while tasks/overlay/pendingCreates are unchanged, and each
 *              un-overlaid task keeps its server object identity. visibleTask(state, id) (follows idMap).
 *              selectConn(state) → {status, mode, pending:number, lastSeq} (memoized).
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * State shape (SPEC §11 + extras):
 * { me, dicts:{status:[],type:[],priority:[],person:[],stream:[]}, tasks:{[id]:serverTask},
 *   overlay:{[id]:{[field]:{value, cmdId}}}, pendingCreates:{[cmdId]:tempTask}, seq, conn:{status, mode},
 *   pending:[cmd…], presence:[{name,clients,viewing}], conflicts:[…], toasts:[…], loaded,
 *   needsResync, idMap:{[tempId]:realId}, tombstones:{[id]:true}, serverTime, version, adminsAll, toastSeq }
 *
 * Rules implemented:
 * - tx with seq ≤ state.seq → ignored (same state object returned); else applied and state.seq = seq.
 * - task snapshots replace the server task only if version > local version (or unknown task);
 *   deleted ids are tombstoned (ids are never reused) until the next BOOTSTRAP.
 * - dict.changed / dict.renamed (+ cascaded task snapshots) / dict.deleted update dicts;
 *   a person item change updates me.era / me.name when it is «me».
 * - import.done → needsResync = true.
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

/**
 * task.update command with field-level CAS.
 * from = CURRENT SERVER value, except when a field already has an in-flight overlay from an
 * earlier command of ours: then from = that overlay value (the earlier command is ahead of this
 * one in the ordered outbox, so the server will hold that value when this one runs — avoids
 * conflicting with ourselves on quick successive edits / offline replays).
 * Fields whose from === to are dropped. Returns null if nothing changes or the task is unknown.
 */
export function buildUpdateCommand(state, id, patch, { cmdId, force = false } = {}) {
  const server = state.tasks[id];
  if (!server || isTempId(id)) return null;
  const ov = state.overlay[id] || {};
  const changes = {};
  for (const [field, raw] of Object.entries(patch || {})) {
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

/** Temp task shown until the create resolves (id = tmp-<cmdId>, _pending = true). */
export function tempTaskFrom(data, { cmdId, actor = null, rank = null, now = null } = {}) {
  const d = normalizePatch(data);
  const ts = now || new Date().toISOString();
  return {
    id: tempIdFor(cmdId), num: null,
    title: d.title ?? '', stream: d.stream ?? null, jira: d.jira ?? null, type: d.type ?? null,
    status: d.status ?? 'Backlog', owner: d.owner ?? null, priority: d.priority ?? null,
    start_date: d.start_date ?? null, end_date: d.end_date ?? null, deadline: d.deadline ?? null,
    depends_on: d.depends_on ?? null, progress: d.progress ?? null, comment: d.comment ?? null,
    archived: d.archived ?? false,
    rank: Number.isFinite(d.rank) ? d.rank : (Number.isFinite(rank) ? rank : Number.MAX_SAFE_INTEGER),
    created_at: ts, created_by: actor, updated_at: ts, updated_by: actor, closed_at: null,
    version: 0, _pending: true, _cmdId: cmdId,
  };
}

// ─── low-level immutable helpers ─────────────────────────────────────────────

function vnum(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/** Put a task snapshot if newer (or unknown and not tombstoned). Returns the same map if unchanged. */
function putTask(tasks, task, tombstones) {
  if (!task || task.id == null) return tasks;
  if (tombstones && tombstones[task.id]) return tasks;
  const cur = tasks[task.id];
  if (cur && !(vnum(task.version) > vnum(cur.version))) return tasks;
  return { ...tasks, [task.id]: task };
}

function removeTask(s, id) {
  if (id == null) return s;
  const out = { ...s, tombstones: { ...s.tombstones, [id]: true } };
  if (s.tasks[id]) {
    const tasks = { ...s.tasks };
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
    for (const k of Object.keys(d)) if (Array.isArray(d[k])) out[k] = sortDictList(d[k]);
  }
  return out;
}

function updateMeFromPerson(me, item, dicts) {
  if (!me || !item || item.value !== me.name) return me;
  const era = eraFor(item, dicts);
  return era === me.era ? me : { ...me, era };
}

function applyDictItems(s, kind, items) {
  if (!kind || !Array.isArray(items) || !items.length) return s;
  const list = (s.dicts[kind] || []).slice();
  for (const it of items) {
    if (!it || it.value == null) continue;
    const i = list.findIndex((x) => x.value === it.value);
    if (i >= 0) list[i] = it; else list.push(it);
  }
  const dicts = { ...s.dicts, [kind]: sortDictList(list) };
  let me = s.me;
  if (kind === 'person') for (const it of items) me = updateMeFromPerson(me, it, dicts);
  return { ...s, dicts, me };
}

function applyDictRename(s, p) {
  const { kind, old: oldV, new: newV, item } = p;
  if (!kind) return s;
  let list = (s.dicts[kind] || []).filter((x) => x.value !== oldV && x.value !== newV);
  if (item) list.push(item);
  else {
    const prev = (s.dicts[kind] || []).find((x) => x.value === oldV);
    if (prev) list.push({ ...prev, value: newV });
  }
  const dicts = { ...s.dicts, [kind]: sortDictList(list) };
  let tasks = s.tasks;
  for (const t of p.tasks || []) tasks = putTask(tasks, t, s.tombstones);
  // overlay values that still reference the old value follow the rename
  const field = KIND_FIELD[kind];
  let overlay = s.overlay;
  for (const [id, ov] of Object.entries(s.overlay)) {
    if (ov[field] && ov[field].value === oldV) {
      if (overlay === s.overlay) overlay = { ...s.overlay };
      overlay[id] = { ...ov, [field]: { ...ov[field], value: newV } };
    }
  }
  let me = s.me;
  if (kind === 'person' && me && me.name === oldV) me = { ...me, name: newV };
  if (kind === 'person' && item) me = updateMeFromPerson(me, item, dicts);
  return { ...s, dicts, tasks, overlay, me };
}

function applyDictDelete(s, p) {
  const { kind, value } = p;
  if (!kind || !s.dicts[kind]) return s;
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

function ackCreate(s, cmdId, realTask) {
  const temp = s.pendingCreates[cmdId];
  if (!temp) return s;
  const pendingCreates = { ...s.pendingCreates };
  delete pendingCreates[cmdId];
  const out = { ...s, pendingCreates };
  if (realTask && realTask.id) out.idMap = { ...s.idMap, [temp.id]: realTask.id };
  return out;
}

function removePending(s, cmdId) {
  if (!s.pending.some((c) => c && c.cmd_id === cmdId)) return s;
  return { ...s, pending: s.pending.filter((c) => !c || c.cmd_id !== cmdId) };
}

function addConflict(s, c) {
  if (!c || !Array.isArray(c.conflicts) || !c.conflicts.length) return s;
  const id = c.id || c.cmdId || `c${s.conflicts.length + 1}-${c.taskId || ''}`;
  const entry = { id, cmdId: c.cmdId || null, taskId: c.taskId || null, conflicts: c.conflicts.slice(), at: c.at || null };
  const i = s.conflicts.findIndex((x) => x.id === id);
  const conflicts = s.conflicts.slice();
  if (i >= 0) conflicts[i] = entry; else conflicts.push(entry);
  return { ...s, conflicts };
}

/** Apply an event's payload WITHOUT the seq check / seq advance. */
function applyEventBody(s, ev) {
  const p = ev.payload || {};
  switch (ev.type) {
    case 'task.created':
    case 'task.updated': {
      let tasks = s.tasks;
      if (p.task) tasks = putTask(tasks, p.task, s.tombstones);
      else if (p.changes && ev.entity_id && s.tasks[ev.entity_id]) {
        const cur = s.tasks[ev.entity_id];
        if (vnum(ev.version) > vnum(cur.version)) {
          const next = { ...cur, version: ev.version };
          for (const [f, v] of Object.entries(p.changes)) next[f] = Array.isArray(v) ? v[1] : v;
          tasks = { ...tasks, [cur.id]: next };
        }
      }
      let out = tasks === s.tasks ? s : { ...s, tasks };
      if (ev.cmd_id) {
        if (ev.type === 'task.created') {
          out = ackCreate(out, ev.cmd_id, p.task);
        } else {
          const id = ev.entity_id || (p.task && p.task.id);
          out = dropOverlayByCmd(out, ev.cmd_id, id, Object.keys(p.changes || {}));
        }
      }
      return out;
    }
    case 'task.deleted':
      return removeTask(s, ev.entity_id || (p.task && p.task.id));
    case 'dict.changed':
      return applyDictItems(s, p.kind, p.items);
    case 'dict.renamed':
      return applyDictRename(s, p);
    case 'dict.deleted':
      return applyDictDelete(s, p);
    case 'import.done':
      return s.needsResync ? s : { ...s, needsResync: true };
    default:
      return s;
  }
}

function applyTx(s, ev) {
  if (!ev || !Number.isFinite(Number(ev.seq))) return s;
  const seq = Number(ev.seq);
  if (seq <= s.seq) return s;
  const out = applyEventBody(s, ev);
  return { ...out, seq };
}

// ─── the reducer ─────────────────────────────────────────────────────────────

export function reduce(state, action) {
  const s = state || initialState();
  if (!action || !action.type) return s;
  switch (action.type) {
    case A.BOOTSTRAP: {
      const d = action.data || {};
      const tasks = {};
      for (const t of d.tasks || []) if (t && t.id != null) tasks[t.id] = t;
      return {
        ...s,
        me: d.me !== undefined ? d.me : s.me,
        dicts: normalizeDicts(d.dicts),
        tasks,
        tombstones: {},
        seq: Number.isFinite(Number(d.seq)) ? Number(d.seq) : 0,
        loaded: true,
        needsResync: false,
        serverTime: d.server_time ?? null,
        version: d.version ?? null,
        adminsAll: !!d.admins_all,
      };
    }

    case A.TX:
      return applyTx(s, action.event);

    case A.TX_BATCH: {
      const evs = (action.events || []).filter(Boolean).slice().sort((a, b) => Number(a.seq) - Number(b.seq));
      let out = s;
      for (const ev of evs) out = applyTx(out, ev);
      return out;
    }

    case A.RESYNC_REQUIRED:
      return s.needsResync ? s : { ...s, needsResync: true };

    case A.OPTIMISTIC_UPDATE: {
      const { id, patch, cmdId } = action;
      if (id == null || !patch) return s;
      const cur = s.overlay[id] || {};
      const next = { ...cur };
      let changed = false;
      for (const [f, v] of Object.entries(patch)) {
        if (!EDITABLE_FIELDS.includes(f)) continue;
        next[f] = { value: normalizeField(f, v), cmdId: cmdId || null };
        changed = true;
      }
      return changed ? { ...s, overlay: { ...s.overlay, [id]: next } } : s;
    }

    case A.OPTIMISTIC_CREATE: {
      const { cmdId, task } = action;
      if (!cmdId || !task) return s;
      const temp = { ...task, id: task.id || tempIdFor(cmdId), _pending: true, _cmdId: cmdId };
      return { ...s, pendingCreates: { ...s.pendingCreates, [cmdId]: temp } };
    }

    case A.CMD_QUEUED: {
      const cmd = action.cmd;
      if (!cmd || !cmd.cmd_id || s.pending.some((c) => c && c.cmd_id === cmd.cmd_id)) return s;
      return { ...s, pending: [...s.pending, cmd] };
    }

    case A.PENDING_SET:
      return { ...s, pending: Array.isArray(action.cmds) ? action.cmds.filter((c) => c && c.cmd_id) : [] };

    case A.CMD_RESULT: {
      const cmdId = action.cmdId || (action.cmd && action.cmd.cmd_id);
      const r = action.response || {};
      const pendingCmd = s.pending.find((c) => c && c.cmd_id === cmdId);
      const cmd = action.cmd || pendingCmd || null;
      const isCreate = (cmd && cmd.type === 'task.create') || !!s.pendingCreates[cmdId];
      let out = s;
      const ev = r.event || null;
      if (ev && ev.type === 'task.deleted') {
        out = removeTask(out, ev.entity_id || (r.task && r.task.id) || (cmd && cmd.task_id));
      } else if (r.task && (isCreate || out.tasks[r.task.id])) {
        const tasks = putTask(out.tasks, r.task, out.tombstones);
        if (tasks !== out.tasks) out = { ...out, tasks };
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
      if (out.pendingCreates[cmdId]) {
        const pendingCreates = { ...out.pendingCreates };
        delete pendingCreates[cmdId];
        out = { ...out, pendingCreates };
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
      const t = action.toast || {};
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

let vtCache = { tasks: null, overlay: null, pendingCreates: null, result: [] };

/** All visible tasks (incl. archived): server snapshot + overlay + pending creates, by rank. Memoized. */
export function visibleTasks(state) {
  if (vtCache.tasks === state.tasks && vtCache.overlay === state.overlay && vtCache.pendingCreates === state.pendingCreates) {
    return vtCache.result;
  }
  const out = [];
  for (const id of Object.keys(state.tasks)) out.push(mergeTask(state.tasks[id], state.overlay[id]));
  for (const k of Object.keys(state.pendingCreates)) {
    const t = state.pendingCreates[k];
    out.push(mergeTask(t, state.overlay[t.id]));
  }
  out.sort(byRank);
  vtCache = { tasks: state.tasks, overlay: state.overlay, pendingCreates: state.pendingCreates, result: out };
  return out;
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
