/**
 * processor.js — the static demo's port of the command handlers of kch_tracker/processor.py and the read
 * queries of kch_tracker/db.py, over a plain in-memory database object (no DOM; node-tested by
 * tests/js/demo-mock.test.mjs). The browser mock (mock-api.js) runs every command inside a cross-tab write
 * lock on a fresh copy of the database, so — like the server's single writer — commands are serialized,
 * `seq` is gapless and task ids are allocated atomically.
 *
 *   db = {format, anchor, tz, version, seq, meta: {next_task_num, last_import_seq, import_next_num},
 *         dicts: {status: [item…], …}, tasks: [task…], events: [{seq, ts, actor, type, entity_id, version,
 *         cmd_id, payload, result, conflicts}…]}
 *
 *   executeCommand(db, cmd, actor, isAdmin, {now}) → {response, events}   (mutates db; throws CommandError)
 *   validateEnvelope(cmd, isAdmin) → type                                  (400 / 403 before the "queue")
 *   bootstrapData(db) / eventsSince(db, since, limit) / eventsBefore(db, before, limit) / taskHistory(db, id)
 *   publicEvent(ev)  the event as the API shows it (without result / conflicts)
 * Keep it in step with processor.py — the code of the real server wins where they differ.
 */
import {
  KINDS, DICT_FIELDS, KIND_FIELD, EDITABLE_FIELDS, TASK_FIELDS, COMMAND_TYPES, ADMIN_COMMANDS, CMD_ID_MAX,
  ValidationError, isPlainObject, normalizeField, normalizeFieldsPartial, checkDictValues, normalizeDictValue,
  normalizeKind, normalizeDictPatch, normalizeExtraPatch, mergeExtra, nowIso,
} from './domain.js';

// ─── errors ──────────────────────────────────────────────────────────────────

export class CommandError extends Error {
  constructor(status, error, message, details = {}, headers = null) {
    super(message);
    this.name = 'CommandError';
    this.status = status;
    this.error = error;
    this.details = details || {};
    this.headers = headers;
  }

  body() {
    return { ok: false, error: this.error, message: this.message, details: this.details };
  }
}

export const malformed = (message, details = {}) => new CommandError(400, 'malformed', message, details);
export const validation = (details) => new CommandError(422, 'validation', 'Проверьте значения полей', details);
export const notFound = (message, details = {}) => new CommandError(404, 'not_found', message, details);
const lockout = (message, details = {}) => new CommandError(409, 'lockout', message, details);

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** Python's str() of a JSON value (error details only). */
function pyStr(v) {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => has(b, k) && deepEqual(a[k], b[k]));
}

// ─── envelope ────────────────────────────────────────────────────────────────

/** Cheap checks done BEFORE the command is queued: shape (400) and permissions (403). */
export function validateEnvelope(cmd, isAdmin) {
  if (!isPlainObject(cmd)) throw malformed('Команда должна быть JSON-объектом');
  const cmdId = cmd.cmd_id;
  if (typeof cmdId !== 'string' || !cmdId.trim() || cmdId.length > CMD_ID_MAX) {
    throw malformed(`cmd_id обязателен (строка до ${CMD_ID_MAX} символов)`);
  }
  const ctype = cmd.type;
  if (!COMMAND_TYPES.includes(ctype)) throw malformed('Неизвестный тип команды', { type: pyStr(ctype).slice(0, 64) });
  if (ADMIN_COMMANDS.has(ctype) && !isAdmin) throw new CommandError(403, 'forbidden', 'Действие доступно только администраторам');
  return ctype;
}

// ─── db helpers (db.py) ──────────────────────────────────────────────────────

const byValue = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function sortDictItems(items) {
  return items.sort((a, b) => (a.sort_order - b.sort_order) || byValue(a.value, b.value));
}

export function sortTasks(tasks) {
  return tasks.sort((a, b) => (a.rank - b.rank) || (a.num - b.num));
}

export function getTask(db, id) {
  return db.tasks.find((t) => t.id === id) || null;
}

function listDictKind(db, kind) {
  return db.dicts[kind] || [];
}

function getDictItem(db, kind, value) {
  return listDictKind(db, kind).find((it) => it.value === value) || null;
}

function dictValueSets(db) {
  const out = {};
  for (const k of KINDS) out[k] = new Set(listDictKind(db, k).map((it) => it.value));
  return out;
}

function finalStatuses(db) {
  return new Set(listDictKind(db, 'status').filter((it) => it.final).map((it) => it.value));
}

/** The event as the API shows it (db.event_from_row): without result / conflicts. */
export function publicEvent(ev) {
  if (!ev) return null;
  return {
    seq: ev.seq, ts: ev.ts, actor: ev.actor, type: ev.type, entity_id: ev.entity_id,
    version: ev.version, cmd_id: ev.cmd_id, payload: clone(ev.payload),
  };
}

function insertEvent(db, { ts, actor, type, entityId, version, payload, cmdId, result, conflicts = null }) {
  db.seq = (Number(db.seq) || 0) + 1;
  const stored = {
    seq: db.seq, ts, actor, type, entity_id: entityId, version, cmd_id: cmdId ?? null,
    payload: clone(payload), result, conflicts: conflicts && conflicts.length ? clone(conflicts) : [],
  };
  db.events.push(stored);
  return publicEvent(stored);
}

function eventByCmdId(db, cmdId) {
  for (let i = db.events.length - 1; i >= 0; i--) {
    const ev = db.events[i];
    if (ev.cmd_id === cmdId) return ev;
  }
  return null;
}

function lastImportSeq(db) {
  return Number(db.meta.last_import_seq) || 0;
}

/** {field: [actor, ts]} of the newest task.updated of the task's current incarnation that changed the field. */
function lastFieldChanges(db, taskId, fields) {
  const after = lastImportSeq(db);
  const want = new Set(fields);
  const out = {};
  for (let i = db.events.length - 1; i >= 0 && want.size; i--) {
    const ev = db.events[i];
    if (ev.seq <= after) break;
    if (ev.entity_id !== taskId || ev.type !== 'task.updated') continue;
    const changes = (ev.payload && ev.payload.changes) || {};
    for (const f of [...want]) {
      if (has(changes, f)) { out[f] = [ev.actor, ev.ts]; want.delete(f); }
    }
  }
  return out;
}

function response(result, { event = null, task = null, conflicts = null, ...extra } = {}) {
  return {
    ok: true, result, seq: event ? event.seq : null, event, task: task ? clone(task) : null,
    conflicts: conflicts ? clone(conflicts) : [], ...extra,
  };
}

function closedAt(oldStatus, newStatus, oldClosed, finals, now) {
  if (finals.has(newStatus)) {
    if (oldClosed && finals.has(oldStatus)) return oldClosed; // Done → Cancelled keeps the original close time
    return now;
  }
  return null;
}

/** Refuse a person deactivation / delete / rename that would lock people out (no TRACKER_ADMINS in the demo). */
function guardPersonChange(db, actor, value, { renameTo = null } = {}) {
  const active = new Set(listDictKind(db, 'person').filter((it) => it.active).map((it) => it.value));
  if (!active.has(value)) return;
  const after = new Set(active);
  after.delete(value);
  if (renameTo !== null) after.add(renameTo);
  else if (value === actor) {
    throw lockout('Нельзя отключить или удалить самого себя — попросите другого администратора', { kind: 'person', value });
  }
  if (!after.size) throw lockout('Должен остаться хотя бы один активный участник', { kind: 'person', value });
}

function allocateNum(db) {
  let num = Number(db.meta.next_task_num) || 1;
  const used = new Set(db.tasks.map((t) => t.num));
  const ids = new Set(db.tasks.map((t) => t.id));
  while (used.has(num) || ids.has(`T-${num}`)) num += 1;
  db.meta.next_task_num = num + 1;
  return num;
}

// ─── task commands ───────────────────────────────────────────────────────────

function taskCreate(db, cmd, actor, now) {
  let data = cmd.data;
  if (!isPlainObject(data)) throw malformed('data должен быть объектом с полями задачи');
  if (has(data, 'rank') && data.rank === null) { // "no rank" on create = append to the end
    data = { ...data };
    delete data.rank;
  }
  const [fields, errors] = normalizeFieldsPartial(data);
  if (!has(data, 'title')) errors.title = 'Название задачи обязательно';
  const values = dictValueSets(db);
  // «Backlog» is the default only when the client did not choose: an explicit `"status": null` stays without one
  if (!has(data, 'status') && values.status.has('Backlog')) fields.status = 'Backlog';
  try {
    checkDictValues(fields, values);
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
    Object.assign(errors, e.details);
  }
  if (Object.keys(errors).length) throw validation(errors);

  if (fields.rank === null || fields.rank === undefined) {
    // SELECT COALESCE(MAX(rank), 0) FROM tasks
    const mx = db.tasks.length ? Math.max(...db.tasks.map((t) => Number(t.rank) || 0)) : 0;
    fields.rank = mx + 1.0;
  }
  const num = allocateNum(db);
  const finals = finalStatuses(db);
  const task = {};
  for (const f of TASK_FIELDS) task[f] = null;
  for (const f of EDITABLE_FIELDS) task[f] = has(fields, f) ? fields[f] : null;
  Object.assign(task, {
    id: `T-${num}`, num,
    archived: !!(has(fields, 'archived') ? fields.archived : false),
    rank: Number(fields.rank),
    created_at: now, created_by: actor, updated_at: now, updated_by: actor,
    closed_at: finals.has(task.status) ? now : null,
    version: 1,
  });
  db.tasks.push(task);
  sortTasks(db.tasks);
  const ev = insertEvent(db, {
    ts: now, actor, type: 'task.created', entityId: task.id, version: 1, payload: { task }, cmdId: cmd.cmd_id, result: 'applied',
  });
  return [response('applied', { event: ev, task }), [ev]];
}

const MISSING = Symbol('missing');

function taskUpdate(db, cmd, actor, now) {
  const taskId = cmd.task_id;
  const changes = cmd.changes;
  const force = has(cmd, 'force') ? cmd.force : false;
  if (typeof taskId !== 'string' || !taskId) throw malformed('task_id обязателен');
  if (!isPlainObject(changes) || !Object.keys(changes).length) throw malformed('changes должен быть непустым объектом {поле: {from, to}}');
  if (typeof force !== 'boolean') throw malformed('force должен быть true/false');

  const wanted = new Map();
  const expected = new Map();
  const errors = {};
  for (const [fname, ch] of Object.entries(changes)) {
    if (!isPlainObject(ch) || !has(ch, 'to')) throw malformed('Каждое изменение должно быть объектом {from, to}', { field: String(fname) });
    if (!EDITABLE_FIELDS.includes(fname)) { errors[fname] = 'Поле нельзя изменить'; continue; }
    try {
      wanted.set(fname, normalizeField(fname, ch.to));
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      Object.assign(errors, e.details);
      continue;
    }
    expected.set(fname, has(ch, 'from') ? normalizeField(fname, ch.from, { strict: false }) : MISSING);
  }
  const task = getTask(db, taskId);
  if (!task) throw notFound('Задача не найдена', { task_id: taskId });

  // dictionary membership only matters for values we would actually write
  const toCheck = {};
  for (const [f, v] of wanted) if (has(DICT_FIELDS, f) && v !== task[f]) toCheck[f] = v;
  if (Object.keys(toCheck).length) {
    try {
      checkDictValues(toCheck, dictValueSets(db));
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      Object.assign(errors, e.details);
    }
  }
  if (Object.keys(errors).length) throw validation(errors);

  const applied = {};
  const conflicts = [];
  for (const [fname, to] of wanted) {
    const cur = task[fname];
    if (cur === to) continue; // already there (idempotent skip)
    const frm = expected.get(fname);
    if (force || (frm !== MISSING && frm === cur)) applied[fname] = [cur, to];
    else conflicts.push({ field: fname, yours: to, theirs: cur, by: task.updated_by, at: task.updated_at });
  }
  if (conflicts.length) {
    // by/at = the task's last change; field_by/field_at = who set THIS field's current value (creation if never changed)
    const last = lastFieldChanges(db, taskId, conflicts.map((c) => c.field));
    for (const c of conflicts) [c.field_by, c.field_at] = last[c.field] || [task.created_by, task.created_at];
  }

  if (!Object.keys(applied).length) return [response(conflicts.length ? 'conflict' : 'noop', { task, conflicts }), []];

  const newValues = {};
  for (const [f, v] of Object.entries(applied)) newValues[f] = v[1];
  if (has(applied, 'status')) newValues.closed_at = closedAt(task.status, newValues.status, task.closed_at, finalStatuses(db), now);
  Object.assign(newValues, { version: task.version + 1, updated_at: now, updated_by: actor });
  Object.assign(task, newValues);
  if (has(applied, 'rank')) sortTasks(db.tasks);
  const result = conflicts.length ? 'partial' : 'applied';
  const ev = insertEvent(db, {
    ts: now, actor, type: 'task.updated', entityId: taskId, version: task.version,
    payload: { changes: applied, task }, cmdId: cmd.cmd_id, result, conflicts,
  });
  return [response(result, { event: ev, task, conflicts }), [ev]];
}

function taskDelete(db, cmd, actor, now) {
  const taskId = cmd.task_id;
  if (typeof taskId !== 'string' || !taskId) throw malformed('task_id обязателен');
  const task = getTask(db, taskId);
  if (!task) throw notFound('Задача не найдена', { task_id: taskId });
  db.tasks = db.tasks.filter((t) => t.id !== taskId);
  const ev = insertEvent(db, {
    ts: now, actor, type: 'task.deleted', entityId: taskId, version: task.version, payload: { task }, cmdId: cmd.cmd_id, result: 'applied',
  });
  return [response('applied', { event: ev, task: null }), [ev]];
}

// ─── dictionary commands ─────────────────────────────────────────────────────

function dictEvent(db, { now, actor, cmd, type, kind, value, payload }) {
  return insertEvent(db, {
    ts: now, actor, type, entityId: `${kind}:${value}`, version: null, payload, cmdId: cmd.cmd_id ?? null, result: 'applied',
  });
}

function wrapValidation(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ValidationError) throw validation(e.details);
    throw e;
  }
}

function dictUpsert(db, cmd, actor, now) {
  const [kind, value, patch] = wrapValidation(() => {
    const k = normalizeKind(cmd.kind);
    return [k, normalizeDictValue(cmd.value), normalizeDictPatch(k, cmd.patch)];
  });
  const existing = getDictItem(db, kind, value);
  let item;
  if (!existing) {
    if (!has(patch, 'sort_order')) {
      const items = listDictKind(db, kind);
      patch.sort_order = (items.length ? Math.max(...items.map((it) => Number(it.sort_order) || 0)) : 0) + 1.0;
    }
    item = { kind, value, color: null, sort_order: 0.0, active: true, final: false, extra: {} };
    for (const [k, v] of Object.entries(patch)) if (k !== 'extra') item[k] = v;
    item.extra = mergeExtra({}, patch.extra || {});
    (db.dicts[kind] = db.dicts[kind] || []).push(item);
  } else {
    item = clone(existing);
    for (const [k, v] of Object.entries(patch)) if (k !== 'extra') item[k] = v;
    if (has(patch, 'extra')) item.extra = mergeExtra(existing.extra, patch.extra);
    if (deepEqual(item, existing)) return [response('noop'), []];
    if (kind === 'person' && existing.active && !item.active) guardPersonChange(db, actor, value);
    Object.assign(existing, item);
    item = existing;
  }
  sortDictItems(db.dicts[kind]);
  const ev = dictEvent(db, { now, actor, cmd, type: 'dict.changed', kind, value, payload: { kind, items: [item] } });
  return [response('applied', { event: ev }), [ev]];
}

function dictRename(db, cmd, actor, now) {
  const [kind, old, neu] = wrapValidation(() => [
    normalizeKind(cmd.kind), normalizeDictValue(cmd.old, 'old'), normalizeDictValue(cmd.new, 'new'),
  ]);
  const item = getDictItem(db, kind, old);
  if (!item) throw notFound('Значение справочника не найдено', { kind, value: old });
  if (neu === old) return [response('noop'), []];
  if (getDictItem(db, kind, neu)) throw new CommandError(409, 'dict_conflict', `Значение «${neu}» уже есть в справочнике`, { kind, value: neu });
  if (kind === 'person') guardPersonChange(db, actor, old, { renameTo: neu });
  item.value = neu;
  sortDictItems(db.dicts[kind]);
  const field = KIND_FIELD[kind];
  const affected = sortTasks(db.tasks.filter((t) => t[field] === old));
  for (const t of affected) Object.assign(t, { [field]: neu, version: t.version + 1, updated_at: now, updated_by: actor });
  const ev = dictEvent(db, {
    now, actor, cmd, type: 'dict.renamed', kind, value: neu, payload: { kind, old, new: neu, item, tasks: affected },
  });
  // every version bump of a task has its own task.* event (no cmd_id: idempotency is keyed on dict.renamed)
  const events = [ev];
  for (const t of affected) {
    events.push(insertEvent(db, {
      ts: now, actor, type: 'task.updated', entityId: t.id, version: t.version,
      payload: { changes: { [field]: [old, neu] }, task: t }, cmdId: null, result: 'applied',
    }));
  }
  return [response('applied', { event: ev }), events];
}

function dictReorder(db, cmd, actor, now) {
  const kind = wrapValidation(() => normalizeKind(cmd.kind));
  const values = cmd.values;
  if (!Array.isArray(values) || !values.every((v) => typeof v === 'string')) throw malformed('values должен быть списком строк');
  if (new Set(values).size !== values.length) throw validation({ values: 'Значения повторяются' });
  const items = listDictKind(db, kind);
  const byVal = new Map(items.map((it) => [it.value, it]));
  const unknown = values.filter((v) => !byVal.has(v));
  if (unknown.length) throw validation({ values: 'Неизвестные значения: ' + unknown.slice(0, 10).join(', ') });
  const set = new Set(values);
  const ordered = [...values.map((v) => byVal.get(v)), ...items.filter((it) => !set.has(it.value))];
  const changed = [];
  ordered.forEach((it, i) => {
    if (it.sort_order !== i + 1) {
      it.sort_order = i + 1;
      changed.push(clone(it));
    }
  });
  if (!changed.length) return [response('noop'), []];
  sortDictItems(db.dicts[kind]);
  const ev = insertEvent(db, {
    ts: now, actor, type: 'dict.changed', entityId: `${kind}:*`, version: null, payload: { kind, items: changed }, cmdId: cmd.cmd_id, result: 'applied',
  });
  return [response('applied', { event: ev }), [ev]];
}

function dictDelete(db, cmd, actor, now) {
  const [kind, value] = wrapValidation(() => [normalizeKind(cmd.kind), normalizeDictValue(cmd.value)]);
  if (!getDictItem(db, kind, value)) throw notFound('Значение справочника не найдено', { kind, value });
  const field = KIND_FIELD[kind];
  const count = db.tasks.filter((t) => t[field] === value).length;
  if (count) {
    throw new CommandError(409, 'dict_in_use', `Значение «${value}» используется в задачах: ${count}. Лучше сделайте его неактивным.`, { kind, value, count });
  }
  if (kind === 'person') guardPersonChange(db, actor, value);
  db.dicts[kind] = listDictKind(db, kind).filter((it) => it.value !== value);
  const ev = dictEvent(db, { now, actor, cmd, type: 'dict.deleted', kind, value, payload: { kind, value } });
  return [response('applied', { event: ev }), [ev]];
}

function personPrefs(db, cmd, actor, now) {
  const patch = cmd.patch;
  if (!isPlainObject(patch) || !Object.keys(patch).length) throw malformed('patch должен быть непустым объектом');
  const unknown = Object.keys(patch).filter((k) => k !== 'era');
  if (unknown.length) throw validation(Object.fromEntries(unknown.map((k) => [k, 'Поле нельзя изменить'])));
  const extraPatch = wrapValidation(() => normalizeExtraPatch('person', patch));
  const item = getDictItem(db, 'person', actor);
  if (!item) throw notFound('Пользователь не найден в справочнике', { value: actor });
  const newExtra = mergeExtra(item.extra, extraPatch);
  if (deepEqual(newExtra, item.extra)) return [response('noop'), []];
  item.extra = newExtra;
  const ev = dictEvent(db, { now, actor, cmd, type: 'dict.changed', kind: 'person', value: actor, payload: { kind: 'person', items: [item] } });
  return [response('applied', { event: ev }), [ev]];
}

const HANDLERS = {
  'task.create': taskCreate,
  'task.update': taskUpdate,
  'task.delete': taskDelete,
  'dict.upsert': dictUpsert,
  'dict.rename': dictRename,
  'dict.reorder': dictReorder,
  'dict.delete': dictDelete,
  'person.prefs': personPrefs,
};

/**
 * Run one command against `db` (mutated in place on success; on error the caller must drop the copy —
 * mock-api.js always works on a fresh copy inside the write lock, like a rolled-back transaction).
 * Returns [response, events].
 */
export function executeCommand(db, cmd, actor, isAdmin, { now = null } = {}) {
  const ctype = validateEnvelope(cmd, isAdmin);
  const found = eventByCmdId(db, cmd.cmd_id);
  if (found) {
    // a retry (the first response was lost): nothing changes; a `partial` answer's conflicts come back too
    let task = null;
    if (found.type.startsWith('task.') && found.entity_id && found.seq > lastImportSeq(db)) task = getTask(db, found.entity_id);
    return [response('duplicate', { event: publicEvent(found), task, conflicts: found.conflicts || [] }), []];
  }
  return HANDLERS[ctype](db, cmd, actor, now || nowIso());
}

// ─── reads ───────────────────────────────────────────────────────────────────

export function listDicts(db) {
  const out = {};
  for (const k of KINDS) out[k] = clone(sortDictItems([...(db.dicts[k] || [])]));
  return out;
}

export function listTasks(db) {
  return clone(sortTasks([...db.tasks]));
}

export function eventsSince(db, since, limit) {
  const out = [];
  for (const ev of db.events) {
    if (ev.seq > since) {
      out.push(publicEvent(ev));
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function eventsBefore(db, before, limit) {
  const out = [];
  for (let i = db.events.length - 1; i >= 0 && out.length < limit; i--) {
    const ev = db.events[i];
    if (before === null || before === undefined || ev.seq < before) out.push(publicEvent(ev));
  }
  return out;
}

/** task.* events of the CURRENT incarnation of a task, newest first. */
export function taskHistory(db, taskId, limit = 500) {
  const after = lastImportSeq(db);
  const out = [];
  for (let i = db.events.length - 1; i >= 0 && out.length < limit; i--) {
    const ev = db.events[i];
    if (ev.seq <= after) break;
    if (ev.entity_id === taskId && ev.type.startsWith('task.')) out.push(publicEvent(ev));
  }
  return out;
}

/** The oldest seq still in the (trimmed) log, or db.seq + 1 when it is empty. */
export function firstSeq(db) {
  return db.events.length ? db.events[0].seq : (Number(db.seq) || 0) + 1;
}
