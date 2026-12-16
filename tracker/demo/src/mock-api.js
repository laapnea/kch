/**
 * mock-api.js — the tracker's backend inside the browser, for the static demo (tracker/demo/index.html).
 *
 * install() — called by entry.js BEFORE the app modules run — replaces:
 *   window.fetch        relative 'api/…' URLs are answered here (everything else goes to the real fetch)
 *   window.EventSource  'api/stream…' gets a shim with the server's named events hello / tx / presence /
 *                       resync / logout (tx with lastEventId = seq), readyState, onopen / onerror,
 *                       replay from ?since=, and the browser's reconnect (Last-Event-ID) after the stream ends
 * with the SAME request / response shapes and status / error codes as kch_tracker/api.py:
 *   GET  api/health · api/login-options · api/me · api/bootstrap · api/events?since=|before=&limit= ·
 *        api/tasks/{id}/history · api/export.xlsx (a CSV stand-in) · api/stream
 *   POST api/login {name} · api/logout · api/commands (processor.js, inside the cross-tab write lock) ·
 *        api/presence {client_id, viewing|leave} · api/admin/import (→ «недоступно в демо»)
 * Sessions are per TAB (sessionStorage), the data is shared by all tabs of the browser (storage.js), so two
 * windows logged in as different people show live collaboration. Everyone is an administrator
 * (admins_all: true), there is no team password, no rate limits.
 *
 * Also installed: the cross-tab login/logout broadcast of the app is ignored (each tab has its own
 * session here), the page always counts as online (the data is local), no service worker, and
 * `?demo-as=<имя>` logs a fresh tab in as that person (the demo pill's «Второе окно»).
 */
import { eraForPerson, isPlainObject, nowIso } from './domain.js';
import {
  CommandError, malformed, validateEnvelope, executeCommand, listDicts, listTasks, eventsSince, eventsBefore,
  taskHistory, getTask,
} from './processor.js';
import { readDb, commit, canReplay, SESSION_KEY, localTodayIso } from './storage.js';
import * as hub from './hub.js';
import { buildCsv, csvFileName } from './csv.js';

export const VERSION_FALLBACK = '1.0.0';
const JSON_BODY_MAX = 1000000;
const EVENTS_PAGE_MAX = 1000;
const REPLAY_LIMIT = 5000;
const HISTORY_LIMIT = 500;
const FAILED_LOGIN_DELAY_MS = 500;
const LATENCY_MS = 8;                      // a «network» round trip, so the UI behaves as with a server
const SSE_RETRY_MS = 3000;
export const IMPORT_UNAVAILABLE = 'В демо-версии импорт недоступен: запустите трекер на сервере (см. README)';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function randomHex(n) {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().replace(/-/g, '').slice(0, n);
  let s = '';
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

// ─── session (per tab) ───────────────────────────────────────────────────────

let memSession = null;

export function readSession() {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(SESSION_KEY) || 'null');
    return v && typeof v.name === 'string' ? v : null;
  } catch (e) {
    return memSession;
  }
}

function writeSession(s) {
  memSession = s;
  try {
    if (s) window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch (e) { /* in memory only */ }
}

export function startSessionAs(name) {
  const s = { name, tag: randomHex(16) };
  writeSession(s);
  return s;
}

function activePeople(db) {
  return (db.dicts.person || []).filter((it) => it.active);
}

function identityOf(item) {
  return { name: item.value, is_admin: true, era: eraForPerson(item, item.value) };
}

/** auth.resolve(): the person of this tab's session, else 401. */
function identity(db) {
  const s = readSession();
  if (!s) throw new CommandError(401, 'unauthenticated', 'Нужно войти');
  const item = activePeople(db).find((it) => it.value === s.name);
  if (!item) throw new CommandError(401, 'unauthenticated', 'Пользователь не найден или неактивен — войдите заново');
  return { ...identityOf(item), tag: s.tag };
}

// ─── request helpers (api.py) ────────────────────────────────────────────────

function hasLoneSurrogate(obj) {
  const re = /[\uD800-\uDFFF]/u;
  const stack = [obj];
  while (stack.length) {
    const o = stack.pop();
    if (typeof o === 'string') { if (re.test(o)) return true; }
    else if (Array.isArray(o)) stack.push(...o);
    else if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        if (re.test(k)) return true;
        stack.push(v);
      }
    } else if (typeof o === 'number' && !Number.isFinite(o)) return 'nonfinite';
  }
  return false;
}

/** api.json_body: Content-Type application/json (415), size (413), empty (400 unless allowed), strict JSON. */
function jsonBody(req, { allowEmpty = false } = {}) {
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new CommandError(415, 'unsupported_media_type', 'Нужен Content-Type: application/json');
  const text = typeof req.body === 'string' ? req.body : '';
  if (new TextEncoder().encode(text).length > JSON_BODY_MAX) throw new CommandError(413, 'too_large', 'Слишком большой запрос');
  if (!text.trim()) {
    if (allowEmpty) return null;
    throw malformed('Пустое тело запроса');
  }
  let obj;
  try { obj = JSON.parse(text); } catch (e) { throw malformed('Некорректный JSON'); }
  const bad = hasLoneSurrogate(obj);
  if (bad === 'nonfinite') throw malformed('Некорректный JSON');
  if (bad) throw malformed('Некорректный JSON: недопустимые символы (одиночные суррогаты UTF-16)');
  return obj;
}

/** api._parse_int */
function parseIntParam(value, name, { def = null, minimum = 0 } = {}) {
  if (value === null || value === undefined || value === '') return def;
  const s = String(value);
  if (s.length > 20 || !/^\s*[+-]?\d+\s*$/.test(s)) throw malformed(`Параметр ${name} должен быть целым числом`);
  const n = Number(s.trim());
  if (n < minimum) throw malformed(`Параметр ${name} должен быть ≥ ${minimum}`);
  return Math.min(n, 2 ** 53);
}

/** api._valid_client_token: 1..64 printable characters. */
export function validClientToken(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 && /^(?:[^\p{C}\p{Z}]| )+$/u.test(v);
}

const ok = (body, headers = {}) => ({ status: 200, body, headers });

// ─── endpoints ───────────────────────────────────────────────────────────────

function health() {
  const db = readDb();
  return ok({ ok: true, seq: db.seq, queue: 0, subscribers: hub.subscriberCount(), version: db.version || VERSION_FALLBACK });
}

function loginOptions() {
  const db = readDb();
  return ok({
    people: activePeople(db).map((it) => ({ value: it.value, color: it.color, era: eraForPerson(it, it.value) })),
    password_required: false,
    auth_header: false,
    cookie_login: true,
  });
}

async function login(req) {
  const body = jsonBody(req);
  if (!isPlainObject(body)) throw malformed('Ожидается объект {name, password}');
  const db = readDb();
  const name = typeof body.name === 'string' ? body.name.trim() : null;
  const item = name === null ? null : activePeople(db).find((it) => it.value === name);
  if (!item) {
    await sleep(FAILED_LOGIN_DELAY_MS);
    throw new CommandError(401, 'unauthenticated', 'Такого участника нет или он неактивен');
  }
  startSessionAs(item.value);
  return ok({ ok: true, me: identityOf(item) });
}

function logout(req) {
  jsonBody(req, { allowEmpty: true });
  const s = readSession();
  if (s) hub.endSession(s.tag);
  writeSession(null);
  return ok({ ok: true });
}

function me() {
  const { name, is_admin, era } = identity(readDb());
  return ok({ name, is_admin, era });
}

function bootstrap() {
  const db = readDb();
  const { name, is_admin, era } = identity(db);
  return ok({
    me: { name, is_admin, era },
    dicts: listDicts(db),
    tasks: listTasks(db),
    seq: db.seq,
    last_import_seq: Number(db.meta.last_import_seq) || 0,
    server_time: nowIso(),
    version: db.version || VERSION_FALLBACK,
    admins_all: true,
  });
}

async function commands(req) {
  const ident = identity(readDb());
  const cmd = jsonBody(req);
  validateEnvelope(cmd, ident.is_admin); // 400 / 403 before the "queue"
  const resp = await commit((db) => {
    const [r, events] = executeCommand(db, cmd, ident.name, ident.is_admin);
    return [r, events.length > 0];
  });
  return ok(resp);
}

function events(req) {
  const db = readDb();
  identity(db);
  const q = req.query;
  const limit = Math.min(parseIntParam(q.get('limit'), 'limit', { def: 500, minimum: 1 }), EVENTS_PAGE_MAX);
  if (q.has('before')) {
    const before = parseIntParam(q.get('before'), 'before', { def: null, minimum: 0 }) || null;
    return ok({ events: eventsBefore(db, before, limit), seq: db.seq, resync: false });
  }
  const since = parseIntParam(q.get('since'), 'since', { def: 0, minimum: 0 });
  if (since > db.seq || db.seq - since > REPLAY_LIMIT || !canReplay(db, since)) {
    return ok({ events: [], seq: db.seq, resync: true });
  }
  return ok({ events: eventsSince(db, since, limit), seq: db.seq, resync: false });
}

function streamGet(req) {
  // only EventSource is used for the stream; a plain GET gets the opening frames (enough for curl-like probes)
  const db = readDb();
  identity(db);
  const cid = validClientToken(req.query.get('client_id')) ? req.query.get('client_id') : randomHex(32);
  const text = `retry: ${SSE_RETRY_MS}\nevent: hello\ndata: ${JSON.stringify({ seq: db.seq, server_time: nowIso(), client_id: cid })}\n\n`
    + `event: presence\ndata: ${JSON.stringify(hub.presence())}\n\n`;
  return { status: 200, text, headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } };
}

function presencePost(req) {
  const ident = identity(readDb());
  const body = jsonBody(req);
  if (!isPlainObject(body)) throw malformed('Ожидается объект {client_id, viewing}');
  const cid = body.client_id;
  const viewing = body.viewing;
  if (!validClientToken(cid)) throw malformed('client_id обязателен (до 64 печатных символов)');
  if (viewing !== null && viewing !== undefined && viewing !== '' && !validClientToken(viewing)) throw malformed('viewing — id задачи или null');
  if (body.leave === true) hub.leave(ident.name, cid);
  else hub.heartbeat(ident.name, cid, viewing || null, ident.tag);
  return ok({ ok: true, presence: hub.presence() });
}

function history(req, taskId) {
  const db = readDb();
  identity(db);
  const evs = taskHistory(db, taskId, HISTORY_LIMIT);
  if (!evs.length && !getTask(db, taskId)) throw new CommandError(404, 'not_found', 'Задача не найдена', { task_id: taskId });
  return ok({ events: evs });
}

/** The CSV that stands in for the .xlsx export (also used by demo-boot.js for the export links). */
export function exportCsv({ includeArchived = true } = {}) {
  const db = readDb();
  const today = localTodayIso();
  return { name: csvFileName(today), text: buildCsv(listTasks(db), { today, includeArchived, tz: db.tz || 'Europe/Moscow' }) };
}

function exportGet(req) {
  identity(readDb());
  const include = !['0', 'false', 'no'].includes(String(req.query.get('archived') ?? '1').toLowerCase());
  const { name, text } = exportCsv({ includeArchived: include });
  return {
    status: 200, text,
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' },
  };
}

function adminImport() {
  identity(readDb()); // everyone is an administrator in the demo
  throw new CommandError(501, 'demo_unavailable', IMPORT_UNAVAILABLE);
}

const ROUTES = {
  health: { GET: health },
  'login-options': { GET: loginOptions },
  login: { POST: login },
  logout: { POST: logout },
  me: { GET: me },
  bootstrap: { GET: bootstrap },
  commands: { POST: commands },
  events: { GET: events },
  stream: { GET: streamGet },
  presence: { POST: presencePost },
  'export.xlsx': { GET: exportGet },
  'admin/import': { POST: adminImport },
};

/**
 * Route one request. `rel` = the path after 'api/' (still percent-encoded). Returns {status, body|text,
 * headers} or a Promise of it; errors become the server's {ok:false, error, message, details}. The work is
 * done synchronously where possible (presence `leave` on pagehide must happen before the page goes away).
 */
export function route(method, rel, req) {
  const done = (r) => r;
  const fail = (e) => {
    if (e instanceof CommandError) return { status: e.status, body: e.body(), headers: e.headers || {} };
    console.error('[демо] ошибка обработчика', e); // eslint-disable-line no-console
    return { status: 500, body: { ok: false, error: 'internal', message: 'Внутренняя ошибка сервера', details: {} }, headers: {} };
  };
  try {
    let handler = null;
    let args = [];
    const hist = /^tasks\/([^/]+)\/history$/.exec(rel);
    const methods = hist ? { GET: history } : ROUTES[rel];
    if (hist) {
      let id = hist[1];
      try { id = decodeURIComponent(id); } catch (e) { /* keep as is */ }
      args = [id];
    }
    if (methods && methods[method]) handler = methods[method];
    else if (method === 'GET' || method === 'HEAD') throw new CommandError(404, 'not_found', 'Нет такого метода API');
    else return { status: 405, body: { ok: false, error: 'method_not_allowed', message: 'Method Not Allowed', details: {} }, headers: {} };
    const out = handler(req, ...args);
    return out && typeof out.then === 'function' ? out.then(done, fail) : out;
  } catch (e) {
    return fail(e);
  }
}

// ─── fetch shim ──────────────────────────────────────────────────────────────

function apiBase() {
  return new URL('api/', document.baseURI);
}

/** 'commands' for …/api/commands of this app, else null. */
export function apiPath(url) {
  let u;
  let base;
  try {
    u = url instanceof URL ? url : new URL(String(url), document.baseURI);
    base = apiBase();
  } catch (e) { return null; }
  if (u.protocol !== base.protocol || u.host !== base.host || !u.pathname.startsWith(base.pathname)) return null;
  return u.pathname.slice(base.pathname.length);
}

function abortError() {
  try { return new DOMException('The operation was aborted.', 'AbortError'); } catch (e) { const err = new Error('Aborted'); err.name = 'AbortError'; return err; }
}

function toResponse(r) {
  const headers = new Headers({ 'Cache-Control': 'no-store', ...(r.headers || {}) });
  let payload;
  if (r.text !== undefined) payload = r.text;
  else {
    payload = JSON.stringify(r.body);
    headers.set('Content-Type', 'application/json');
  }
  return new Response(payload, { status: r.status, headers });
}

function demoFetch(realFetch, input, init) {
  const opts = init || {};
  const isRequest = typeof Request !== 'undefined' && input instanceof Request;
  let url;
  try { url = new URL(isRequest ? input.url : String(input), document.baseURI); } catch (e) { url = null; }
  const rel = url ? apiPath(url) : null;
  if (rel === null) {
    if (realFetch) return realFetch(input, init);
    return Promise.reject(new TypeError('Failed to fetch'));
  }
  const method = String(opts.method || (isRequest ? input.method : 'GET')).toUpperCase();
  const headers = new Headers(opts.headers || (isRequest ? input.headers : undefined));
  const signal = opts.signal || (isRequest ? input.signal : null);
  if (signal && signal.aborted) return Promise.reject(abortError());
  const make = (body) => route(method, decodeRel(rel), { method, headers, query: url.searchParams, body, keepalive: !!opts.keepalive });
  // the body: a string (JSON) is handled at once; anything else (an import upload) is not read at all
  const out = isRequest && opts.body === undefined && method !== 'GET' && method !== 'HEAD'
    ? input.clone().text().then(make)
    : make(typeof opts.body === 'string' ? opts.body : (opts.body === undefined || opts.body === null ? '' : null));
  return new Promise((resolve, reject) => {
    let finished = false;
    const onAbort = () => { if (!finished) { finished = true; reject(abortError()); } };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(out)
      .then(async (r) => {
        await sleep(LATENCY_MS);
        if (finished) return;
        finished = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(toResponse(r));
      })
      .catch((e) => { if (!finished) { finished = true; reject(e); } });
  });
}

/** api paths are matched on the decoded form, except the history id which route() decodes itself. */
function decodeRel(rel) {
  return rel.startsWith('tasks/') ? rel : (() => { try { return decodeURIComponent(rel); } catch (e) { return rel; } })();
}

// ─── EventSource shim ────────────────────────────────────────────────────────

function parseResume(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return /^\d{1,20}$/.test(s) ? Number(s) : null;
}

class DemoEventSource extends EventTarget {
  constructor(url, init) {
    super();
    const abs = new URL(String(url), document.baseURI);
    this.url = abs.href;
    this.withCredentials = !!(init && init.withCredentials);
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this._closed = false;
    this._sub = null;
    this._lastId = '';
    this._query = abs.searchParams;
    this._timer = setTimeout(() => this._connect(), 0);
  }

  get CONNECTING() { return 0; }
  get OPEN() { return 1; }
  get CLOSED() { return 2; }

  close() {
    this._closed = true;
    this.readyState = 2;
    clearTimeout(this._timer);
    this._timer = null;
    if (this._sub) { hub.unsubscribe(this._sub); this._sub = null; }
  }

  _fire(type) {
    const ev = new Event(type);
    this.dispatchEvent(ev);
    const h = this['on' + type];
    if (typeof h === 'function') h.call(this, ev);
  }

  _connect() {
    this._timer = null;
    if (this._closed) return;
    let ident;
    try {
      ident = identity(readDb());
    } catch (e) {
      // an HTTP 401 on the stream: the browser fails the connection for good (readyState CLOSED + error)
      this.readyState = 2;
      this._fire('error');
      return;
    }
    // resume point: Last-Event-ID (a reconnect) wins, else ?since; present but unparseable → resync
    let since = null;
    let garbage = false;
    for (const raw of [this._lastId || null, this._query.get('since')]) {
      if (raw === null || raw === undefined || !String(raw).trim()) continue;
      since = parseResume(raw);
      if (since !== null) break;
      garbage = true;
    }
    const cid = this._query.get('client_id');
    const clientId = validClientToken(cid) ? cid : randomHex(32);
    this.readyState = 1;
    this._fire('open');
    if (this._closed) return;
    this._sub = hub.subscribe(this, { name: ident.name, clientId, tag: ident.tag, since, garbage: since === null && garbage });
  }

  /** hub → one named frame. */
  _frame(type, data, id) {
    if (!this._open()) return;
    if (id !== undefined && id !== null) this._lastId = String(id);
    const ev = new MessageEvent(type, { data, lastEventId: this._lastId });
    this.dispatchEvent(ev);
    if (type === 'message' && typeof this.onmessage === 'function') this.onmessage.call(this, ev);
  }

  _open() {
    return !this._closed && this.readyState === 1;
  }

  /** hub: the "server" ended the stream (resync / logout) — the browser would reconnect after `retry`. */
  _ended() {
    this._sub = null;
    if (this._closed) return;
    this.readyState = 0;
    this._fire('error');
    if (this._closed) return;
    this._timer = setTimeout(() => this._connect(), SSE_RETRY_MS);
  }
}

// ─── install ─────────────────────────────────────────────────────────────────

let installed = false;

/** Make the page behave as if the tracker's server were there (see the header). Idempotent. */
export function install() {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const realFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  window.fetch = function fetch(input, init) { return demoFetch(realFetch, input, init); };

  const RealEventSource = window.EventSource;
  const DemoES = class EventSource extends DemoEventSource {
    constructor(url, init) {
      if (apiPath(url) === 'stream') { super(url, init); return; }
      if (!RealEventSource) throw new TypeError('EventSource is not supported');
      return new RealEventSource(url, init); // eslint-disable-line no-constructor-return
    }
  };
  DemoES.CONNECTING = 0;
  DemoES.OPEN = 1;
  DemoES.CLOSED = 2;
  window.EventSource = DemoES;

  // Each tab has its own session here: the app's «another tab logged in / out» broadcast (localStorage
  // 'kch_auth_event', core/sync.js) must not log this tab out. This listener is registered before the app's.
  window.addEventListener('storage', (e) => {
    if (e.key === 'kch_auth_event') e.stopImmediatePropagation();
  }, true);

  // The data is in this browser: the page is never "offline" (no «Нет связи с сервером» on a plane).
  try { Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true }); } catch (e) { /* ignore */ }
  for (const type of ['offline', 'online']) window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);

  // No service worker in the demo (main.js registers 'sw.js' on https / localhost; there is none here).
  try {
    if (/^https?:$/.test(window.location.protocol) && 'serviceWorker' in navigator && navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', {
        configurable: true, value: () => Promise.reject(new Error('Демо работает без service worker')),
      });
    }
  } catch (e) { /* ignore */ }

  // «Второе окно» of the demo pill: ?demo-as=<имя> logs a fresh tab in as that person
  try {
    const params = new URLSearchParams(window.location.search);
    const as = params.get('demo-as');
    if (as !== null) {
      if (!readSession()) {
        const item = activePeople(readDb()).find((it) => it.value === as);
        if (item) startSessionAs(item.value);
      }
      params.delete('demo-as');
      const qs = params.toString();
      window.history.replaceState(window.history.state, '', window.location.pathname + (qs ? '?' + qs : '') + window.location.hash);
    }
  } catch (e) { /* ignore */ }
}

export const _internals = { identity, jsonBody, parseIntParam };
