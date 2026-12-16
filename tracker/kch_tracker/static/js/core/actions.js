/**
 * actions.js — everything a view does to data (SPEC §9 "Store & actions contract", §11).
 * All functions return Promises that NEVER reject (errors become RU toasts via format.errorText and
 * a falsy / {result:'error'} value). Task edits are optimistic (reducer overlay / temp task); while
 * offline the promise stays pending until the outbox delivers the command — never block UI on it.
 *
 *   import * as actions from '../core/actions.js';
 *
 *   createTask(data, {draft=false}) → Promise<task|null>   real task after the server accepted it (null on error).
 *        The returned promise has `.tempId` ('tmp-<cmdId>'): the temp task is visible at once, and
 *        openTask(p.tempId) works (the router follows it to the real id). Empty title → toast, null.
 *        draft: nothing is SENT yet — the task exists on this screen only («Новая задача» that nobody typed into
 *        must not end up in everybody's table). The first real edit (updateTask on the temp id that changes
 *        something) sends the create with everything edited so far; discardDraft(tempId) drops an untouched
 *        one (the peek closed). The promise resolves with the created task, or null when discarded.
 *   isDraft(id) → boolean;  commitDraft(tempId) → boolean;  discardDraft(tempId) → boolean
 *   updateTask(id, patch, {force=false}) → Promise<{result, conflicts, task, error?}>
 *        result: 'applied'|'partial'|'conflict'|'noop'|'duplicate' (server) | 'queued' (task still being
 *        created: the edit is folded into the queued create command, so it survives a reload) |
 *        'invalid' (client validation failed, toast shown) |
 *        'error' (refused: rolled back, toast shown). Conflicts are recorded in store.conflicts by the
 *        reducer — the ConflictDialog reads useConflicts() and calls resolveConflict(). A new (non-force)
 *        edit of a field supersedes an open conflict about the same task + field (entry dropped).
 *   setArchived(id, archived) → same as updateTask; shows a toast with «Отменить».
 *   deleteTask(id) → Promise<boolean>              (admin; not optimistic: disappears when confirmed)
 *   dictUpsert(kind, value, patch) / dictRename(kind, oldV, newV) / dictReorder(kind, values) /
 *   dictDelete(kind, value) → Promise<{ok:boolean, response?, error?}>  (admin; applied when confirmed)
 *   setMyEra(eraId) → Promise<boolean>             optimistic me.era (theme switches at once)
 *   resolveConflict(conflictId, 'theirs'|'mine', field?) → Promise<boolean>
 *        'theirs' drops the entry (or one field); 'mine' re-sends «yours» values with force:true.
 *   toast(message, {kind:'info'|'success'|'error', action?:{label, onClick}, timeout?}) → id ; dismissToast(id)
 *   login(name, password?) → Promise<{ok:true, me} | {ok:false, error:ApiError, message}>  (starts the session;
 *        a DIFFERENT user than the one of this tab's state → the old outbox is dropped and the state RESET)
 *   logout() → Promise<void>                       (clears this tab's outbox and the device copy of the data
 *                                                   (snapshot.js); store.auth → 'unauthenticated'; the other tabs
 *                                                   of the browser follow to the login screen)
 *   discardCommand(cmdId) → boolean                 drop one queued command (the «Отменить изменение» of a stuck one)
 *   getLoginOptions(), getHistory(id), getEvents({since|before, limit})  — re-exported from api.js
 *   exportUrl({archived=true}) → 'api/export.xlsx?archived=1'
 *   importXlsx(file, {dryRun=false}) → Promise<{ok:true, summary, warnings, drift, dry_run?} | {ok:false, error, message}>
 */
// NOTE: a command the server refuses is toasted ONCE by the outbox (api.js onDrop, also for commands
// restored after a reload); the functions below only turn the rejection into their return value.
import { store, S, pushToast, dismissToast as _dismissToast, setUi, onBootstrap } from './store.js';
import {
  A, buildUpdateCommand, buildCreateCommand, tempTaskFrom, newCmdId, isTempId, visibleTasks, visibleTask,
} from './reducer.js';
import { nextRank, validateField, EDITABLE_FIELDS, normalizeField } from './model.js';
import {
  sendCommand, apiPost, apiUpload, outbox, getHistory, getEvents, getLoginOptions, ApiError,
} from './api.js';
import { startSession, stopSession, broadcastAuth } from './sync.js';
import { snapshots } from './snapshot.js';
import { errorText, fieldLabel } from '../components/format.js';

export { getHistory, getEvents, getLoginOptions };

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const getState = () => store.getState();
const dispatch = (a) => store.dispatch(a);

// ─── toasts ──────────────────────────────────────────────────────────────────

export function toast(message, opts = {}) { return pushToast(message, opts); }
export function dismissToast(id) { _dismissToast(id); }

/** Client-side validation (mirrors the server); first problem → RU message or null. */
function validatePatch(patch) {
  for (const [f, v] of Object.entries(patch || {})) {
    if (!EDITABLE_FIELDS.includes(f)) continue;
    const msg = validateField(f, v);
    if (msg) return `${fieldLabel(f)}: ${msg}`;
  }
  return null;
}

// ─── tasks ───────────────────────────────────────────────────────────────────

export function createTask(data = {}, { draft = false } = {}) {
  const d = data && typeof data === 'object' ? data : {};
  const invalid = validatePatch({ ...d, title: d.title });
  if (invalid) {
    pushToast(invalid, { kind: 'error' });
    const p = Promise.resolve(null);
    p.tempId = null;
    return p;
  }
  const s = getState();
  const cmdId = newCmdId();
  const cmd = buildCreateCommand(d, { cmdId });
  const temp = tempTaskFrom(d, { cmdId, actor: s.me ? s.me.name : null, rank: nextRank(visibleTasks(s)) });
  dispatch({ type: A.OPTIMISTIC_CREATE, cmdId, task: temp });
  if (draft) {
    let resolve;
    const p = new Promise((r) => { resolve = r; });
    drafts.set(cmdId, { cmd, temp, resolve });
    watchDrafts();
    p.tempId = temp.id;
    return p;
  }
  const p = sendCommand(cmd).then(
    (resp) => (resp && resp.task) || visibleTask(getState(), temp.id) || null,
    () => null,
  );
  p.tempId = temp.id;
  return p;
}

// ─── drafts: «Новая задача» is created on the first real input ───────────────

const drafts = new Map(); // create cmd_id → {cmd, temp, resolve}

function draftOf(id) {
  for (const [cmdId, d] of drafts) if (d.temp.id === id) return [cmdId, d];
  return null;
}

// a re-bootstrap drops pending creates without a queued command: a draft on screen comes back
let offDraftBoot = null;
function watchDrafts() {
  if (drafts.size && !offDraftBoot) {
    offDraftBoot = onBootstrap((s) => {
      for (const [cmdId, d] of drafts) {
        if (!s.pendingCreates[cmdId]) dispatch({ type: A.OPTIMISTIC_CREATE, cmdId, task: d.temp });
      }
    });
  } else if (!drafts.size && offDraftBoot) {
    offDraftBoot();
    offDraftBoot = null;
  }
}

/** A task opened by «Новая задача» / «Создать» that nothing has been typed into yet (not sent). */
export function isDraft(id) { return !!draftOf(id); }

/** Send the draft's task.create: its defaults + everything edited on it so far (the overlay of the temp task). */
export function commitDraft(tempId) {
  const e = draftOf(tempId);
  if (!e) return false;
  const [cmdId, d] = e;
  drafts.delete(cmdId);
  watchDrafts();
  const ov = getState().overlay[tempId] || {};
  const data = { ...(d.cmd.data || {}) };
  for (const [f, v] of Object.entries(ov)) if (EDITABLE_FIELDS.includes(f)) data[f] = v.value;
  const cmd = buildCreateCommand(data, { cmdId });
  sendCommand(cmd).then(
    (resp) => d.resolve((resp && resp.task) || visibleTask(getState(), tempId) || null),
    () => d.resolve(null),
  );
  return true;
}

/** Drop an untouched draft: nothing was sent, nothing is left behind (for anyone). */
export function discardDraft(tempId) {
  const e = draftOf(tempId);
  if (!e) return false;
  const [cmdId, d] = e;
  drafts.delete(cmdId);
  watchDrafts();
  dispatch({ type: A.CMD_FAILED, cmdId }); // removes the temp task (+ its overlay) — the reducer's rollback path
  d.resolve(null);
  return true;
}

function dropAllDrafts() {
  for (const d of drafts.values()) d.resolve(null);
  drafts.clear();
  watchDrafts();
}

/**
 * An edit of a task that is still being created: also write it into the QUEUED task.create command
 * (persisted outbox), so a reload / closed tab before the create is delivered keeps the typed title
 * and properties. If the create is already on the wire, the reducer's '<cmd>:e' follow-up update
 * (built from the overlay when the create resolves) carries the edit instead.
 */
function foldIntoCreate(tempId, patch) {
  const s = getState();
  let createId = null;
  for (const k of Object.keys(s.pendingCreates)) if (s.pendingCreates[k].id === tempId) { createId = k; break; }
  if (!createId) return;
  const i = s.pending.findIndex((c) => c && c.cmd_id === createId && c.type === 'task.create');
  if (i < 0) return;
  const c = s.pending[i];
  const data = buildCreateCommand({ ...(c.data && typeof c.data === 'object' ? c.data : {}), ...patch }, { cmdId: c.cmd_id }).data;
  const pending = s.pending.slice();
  pending[i] = { ...c, data };
  dispatch({ type: S.PENDING_REWRITE, pending });
}

/** A new explicit edit of (task, field) supersedes an open conflict about that field. */
function supersedeConflicts(taskId, fields) {
  for (const e of getState().conflicts.slice()) {
    if (e.taskId !== taskId) continue;
    for (const c of e.conflicts) if (fields.includes(c.field)) dispatch({ type: A.CONFLICT_RESOLVE, id: e.id, field: c.field });
  }
}

export function updateTask(id, patch, { force = false } = {}) {
  const invalid = validatePatch(patch);
  if (invalid) {
    pushToast(invalid, { kind: 'error' });
    return Promise.resolve({ result: 'invalid', conflicts: [], task: null, error: invalid });
  }
  const s = getState();
  const realId = isTempId(id) && s.idMap[id] ? s.idMap[id] : id;
  const cmdId = newCmdId();
  if (isTempId(realId) && isDraft(realId)) {
    // the first REAL input into a draft sends the create (with it); re-typing the placeholder is not one
    const cur = visibleTask(s, realId);
    const real = Object.keys(patch || {}).some((f) => EDITABLE_FIELDS.includes(f)
      && normalizeField(f, patch[f]) !== normalizeField(f, cur ? cur[f] : null));
    if (!real) return Promise.resolve({ result: 'noop', conflicts: [], task: cur });
    dispatch({ type: A.OPTIMISTIC_UPDATE, id: realId, patch, cmdId });
    commitDraft(realId);
    return Promise.resolve({ result: 'queued', conflicts: [], task: visibleTask(getState(), realId) });
  }
  if (isTempId(realId)) {
    // the create is still pending: overlay the temp task (the reducer turns it into an update if the
    // create is already being sent) and fold the edit into the queued create command itself
    dispatch({ type: A.OPTIMISTIC_UPDATE, id: realId, patch, cmdId });
    foldIntoCreate(realId, patch);
    return Promise.resolve({ result: 'queued', conflicts: [], task: visibleTask(getState(), realId) });
  }
  const cmd = buildUpdateCommand(s, realId, patch, { cmdId, force });
  if (!cmd) return Promise.resolve({ result: 'noop', conflicts: [], task: visibleTask(s, realId) });
  if (!force) supersedeConflicts(realId, Object.keys(cmd.changes));
  dispatch({ type: A.OPTIMISTIC_UPDATE, id: realId, patch, cmdId, cmd });
  return sendCommand(cmd).then(
    (resp) => ({ result: resp.result, conflicts: resp.conflicts || [], task: resp.task || null }),
    (err) => ({ result: 'error', conflicts: [], task: null, error: err }),
  );
}

export function setArchived(id, archived) {
  const to = !!archived;
  const p = updateTask(id, { archived: to });
  const toastId = pushToast(to ? 'Задача перенесена в архив' : 'Задача возвращена из архива', {
    kind: 'success',
    action: { label: 'Отменить', onClick: () => { setArchived(id, !to); } },
  });
  p.then((r) => { if (r.result === 'error' || r.result === 'invalid') _dismissToast(toastId); });
  return p;
}

export function deleteTask(id) {
  if (!id || isTempId(id)) return Promise.resolve(false);
  const cmd = { cmd_id: newCmdId(), type: 'task.delete', task_id: id };
  return sendCommand(cmd).then(
    () => { pushToast('Задача удалена', { kind: 'success' }); return true; },
    () => false,
  );
}

// ─── dictionaries (admin) ────────────────────────────────────────────────────

function dictCommand(cmd) {
  return sendCommand({ cmd_id: newCmdId(), ...cmd }).then(
    (response) => ({ ok: true, response }),
    (err) => ({ ok: false, error: err }),
  );
}

export function dictUpsert(kind, value, patch = {}) {
  return dictCommand({ type: 'dict.upsert', kind, value, patch });
}

export function dictRename(kind, oldValue, newValue) {
  return dictCommand({ type: 'dict.rename', kind, old: oldValue, new: newValue });
}

export function dictReorder(kind, values) {
  return dictCommand({ type: 'dict.reorder', kind, values: [...values] });
}

export function dictDelete(kind, value) {
  return dictCommand({ type: 'dict.delete', kind, value });
}

// ─── me ──────────────────────────────────────────────────────────────────────

export function setMyEra(eraId) {
  const me = getState().me;
  if (!me) return Promise.resolve(false);
  const prevEra = me.era;
  if (prevEra !== eraId) dispatch({ type: A.ME, me: { ...me, era: eraId } }); // optimistic: theme at once
  return sendCommand({ cmd_id: newCmdId(), type: 'person.prefs', patch: { era: eraId } }).then(
    () => true,
    () => {
      const cur = getState().me;
      if (cur && cur.era === eraId) dispatch({ type: A.ME, me: { ...cur, era: prevEra } });
      return false;
    },
  );
}

// ─── conflicts ───────────────────────────────────────────────────────────────

export async function resolveConflict(conflictId, choice, field = null) {
  const entry = getState().conflicts.find((c) => c.id === conflictId);
  if (!entry) return false;
  const items = field ? entry.conflicts.filter((c) => c.field === field) : entry.conflicts;
  dispatch({ type: A.CONFLICT_RESOLVE, id: conflictId, field: field || undefined });
  if (choice !== 'mine') return true;
  const patch = {};
  for (const c of items) patch[c.field] = c.yours;
  if (!entry.taskId || !Object.keys(patch).length) return false;
  const r = await updateTask(entry.taskId, patch, { force: true });
  return r.result !== 'error' && r.result !== 'invalid';
}

// ─── session ─────────────────────────────────────────────────────────────────

export async function login(name, password) {
  const body = { name };
  if (password != null && password !== '') body.password = password;
  try {
    const prev = getState().me ? getState().me.name : null;
    const r = await apiPost('api/login', body, { auth: false });
    const me = r && r.me ? r.me : null;
    const who = me ? me.name : name;
    if (prev && who && prev !== who) {
      // another person on this device: nothing of the previous session may survive — above all not the
      // previous user's queued commands, which would otherwise be sent under the NEW user's cookie
      outbox.clear();
      dropAllDrafts();
      dispatch({ type: A.RESET });
    }
    // the offline copy of the data belongs to one person: another login on this device drops it
    const copyOf = snapshots.lastUser();
    if (copyOf && who && copyOf !== who) await snapshots.clear();
    if (me) dispatch({ type: A.ME, me });
    broadcastAuth('login', who);
    const ok = await startSession();
    if (!ok && getState().auth === 'unauthenticated') {
      const error = new ApiError({ status: 401, code: 'unauthenticated', message: 'Не удалось войти: сессия не сохранилась (cookies отключены?)' });
      return { ok: false, error, message: error.message };
    }
    return { ok: true, me: getState().me || me };
  } catch (error) {
    return { ok: false, error, message: errorText(error) };
  }
}

export async function logout() {
  stopSession({ clearOutbox: true });
  dropAllDrafts();
  snapshots.clear(); // the device copy of the data (offline start) leaves with the person
  try { await apiPost('api/logout', {}, { auth: false, timeout: 10000 }); } catch (e) { /* offline: the cookie stays; login screen anyway */ }
  dispatch({ type: A.RESET });
  dispatch({ type: S.AUTH, auth: 'unauthenticated' });
  broadcastAuth('logout', null); // the other tabs of this browser show the login screen too
}

// ─── data (xlsx) ─────────────────────────────────────────────────────────────

export function exportUrl({ archived = true } = {}) {
  return `api/export.xlsx?archived=${archived ? 1 : 0}`;
}

export async function importXlsx(file, { dryRun = false } = {}) {
  try {
    const r = await apiUpload(`api/admin/import?mode=replace${dryRun ? '&dry_run=1' : ''}`, file, XLSX_MIME);
    return { ok: true, ...r };
  } catch (error) {
    return { ok: false, error, message: errorText(error) };
  }
}

/** Number of commands waiting in the outbox (non-hook). */
export function pendingCount() { return getState().pending.length; }

/** Drop every queued change of this tab (e.g. a command the server keeps refusing with 5xx). */
export function discardPending() { outbox.clear(); }

/** Drop ONE queued command (rolled back; later edits of the same field are rebased). → boolean */
export function discardCommand(cmdId) { return outbox.discard(cmdId); }

/** Mark the activity feed as read up to `seq` (default: the current seq). */
export function markFeedRead(seq) { setUi({ lastVisitSeq: seq != null ? seq : getState().seq }); }
