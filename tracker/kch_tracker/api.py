"""FastAPI application factory + routes (SPEC §5–§7)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import re
import signal
import sys
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any
from collections.abc import Callable
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import FileResponse

from . import __version__, db, domain
from .auth import COOKIE_MAX_AGE, COOKIE_NAME, Auth, Identity, LoginGuard, PeopleCache, client_ip
from .config import Settings, check_startup, load_settings
from .hub import CLOSE, LOGOUT, PRESENCE, RESYNC, TX, Hub
from .processor import CommandError, EventProcessor, malformed
from .ratelimit import RateLimiter, retry_after_seconds

log = logging.getLogger("kch_tracker.api")

STATIC_DIR = Path(__file__).resolve().parent / "static"
# Developer pages (component gallery, headless sync harness for the e2e tests…):
# served only in demo mode or with TRACKER_DEV_PAGES=1, 404 in production.
DEV_DIRS = (("dev",), ("js", "dev"))

SSE_PING_INTERVAL = 20.0
SSE_RETRY_MS = 3000
REPLAY_LIMIT = 5000
REPLAY_CHUNK = 1000
EVENTS_PAGE_MAX = 1000
HISTORY_LIMIT = 500
JSON_BODY_MAX = 1_000_000
XLSX_BODY_MAX = 30 * 1024 * 1024
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# POST api/presence per tab (client_id): a burst of PRESENCE_BURST, then PRESENCE_RATE per
# second; per person (all tabs/devices): PRESENCE_USER_BURST, then PRESENCE_USER_RATE per
# second. Beyond → 429 rate_limited (+ Retry-After); `leave` is never limited.
PRESENCE_BURST = 5
PRESENCE_RATE = 1.0
PRESENCE_USER_BURST = 30
PRESENCE_USER_RATE = 5.0
STREAM_LIMIT_RETRY_AFTER = 30

CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
       "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
       "form-action 'self'")
SECURITY_HEADERS = [
    (b"content-security-policy", CSP.encode()),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"same-origin"),
]

MEDIA_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".woff2": "font/woff2",
}

PLACEHOLDER_HTML = """<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>КЧ Трекер</title></head>
<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem">
<h1>КЧ Трекер</h1><p>Сервер работает, но фронтенд (static/index.html) не найден.</p>
<p>API: <a href="api/health">api/health</a></p></body></html>"""


# ─── middleware ──────────────────────────────────────────────────────────────

class SecurityHeadersMiddleware:
    """Pure ASGI (streaming-safe): adds CSP & co to every HTTP response,
    and `Cache-Control: no-store` to api/* responses that set none."""

    def __init__(self, app: Any):
        self.app = app

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        is_api = scope.get("path", "").startswith("/api/")

        async def send_wrapper(message: dict) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                present = {k.lower() for k, _ in headers}
                for k, v in SECURITY_HEADERS:
                    if k not in present:
                        headers.append((k, v))
                if is_api and b"cache-control" not in present:
                    headers.append((b"cache-control", b"no-store"))
                message = dict(message, headers=headers)
            await send(message)

        await self.app(scope, receive, send_wrapper)


# ─── helpers ─────────────────────────────────────────────────────────────────

def error_response(err: CommandError) -> JSONResponse:
    return JSONResponse(err.body(), status_code=err.status, headers=err.headers)


def _media_type(request: Request) -> str:
    return request.headers.get("content-type", "").split(";")[0].strip().lower()


async def read_body(request: Request, limit: int) -> bytes:
    """Read the request body, refusing (413) anything over `limit` bytes
    without buffering it first."""
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > limit:
                raise CommandError(413, "too_large", "Слишком большой запрос")
        except ValueError:
            raise malformed("Некорректный Content-Length") from None
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise CommandError(413, "too_large", "Слишком большой запрос")
        chunks.append(chunk)
    return b"".join(chunks)


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def _finite_float(text: str) -> float:
    f = float(text)
    if not math.isfinite(f):  # 1e400 → inf
        raise ValueError("number out of range")
    return f


_SURROGATE_RE = re.compile("[\ud800-\udfff]")


def _has_lone_surrogate(obj: Any) -> bool:
    """True if any string (key or value) holds an unpaired UTF-16 surrogate
    ("\\ud800" escapes are valid JSON but cannot be encoded as UTF-8: they would
    crash every response / SSE frame that carries them). Iterative walk."""
    stack = [obj]
    while stack:
        o = stack.pop()
        if isinstance(o, str):
            if _SURROGATE_RE.search(o):
                return True
        elif isinstance(o, dict):
            for k, v in o.items():
                if isinstance(k, str) and _SURROGATE_RE.search(k):
                    return True
                stack.append(v)
        elif isinstance(o, list):
            stack.extend(o)
    return False


def parse_json(body: bytes) -> Any:
    """Strict JSON: no NaN/Infinity (literal or overflowing), no lone
    surrogates, bounded nesting. Any violation → 400 malformed."""
    try:
        obj = json.loads(body, parse_constant=_reject_constant, parse_float=_finite_float)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise malformed("Некорректный JSON") from None
    if _has_lone_surrogate(obj):
        raise malformed("Некорректный JSON: недопустимые символы (одиночные суррогаты UTF-16)")
    return obj


async def json_body(request: Request, *, allow_empty: bool = False) -> Any:
    """POST body: Content-Type must be application/json (CSRF defense —
    cross-site forms cannot send it without a CORS preflight)."""
    if _media_type(request) != "application/json":
        raise CommandError(415, "unsupported_media_type", "Нужен Content-Type: application/json")
    body = await read_body(request, JSON_BODY_MAX)
    if not body.strip():
        if allow_empty:
            return None
        raise malformed("Пустое тело запроса")
    return parse_json(body)


INT_PARAM_MAX = 2**53


def _parse_int(value: str | None, name: str, *, default: int | None = None,
               minimum: int = 0) -> int | None:
    if value is None or value == "":
        return default
    try:
        n = int(value) if len(value) <= 20 else None
    except ValueError:
        n = None
    if n is None:
        raise malformed(f"Параметр {name} должен быть целым числом")
    if n < minimum:
        raise malformed(f"Параметр {name} должен быть ≥ {minimum}")
    return min(n, INT_PARAM_MAX)  # SQLite integers are 64-bit


def _parse_resume(value: str | None) -> int | None:
    """SSE resume point: a non-negative integer, else None."""
    if value is None:
        return None
    value = value.strip()
    if not value.isascii() or not value.isdigit() or len(value) > 20:
        return None
    return int(value)


def _valid_client_token(value: Any) -> bool:
    """client_id / viewing: 1..64 printable characters (no controls, no surrogates)."""
    return isinstance(value, str) and 0 < len(value) <= 64 and value.isprintable()


def build_xlsx(xlsx_io: Any, tasks: list[dict], dicts: dict, *, today: Any, include_archived: bool,
               tz: str) -> bytes:
    """xlsx_io.build_workbook per SPEC §8; passes `tz` only if the function takes it."""
    import inspect

    kwargs: dict[str, Any] = {"today": today, "include_archived": include_archived}
    try:
        if "tz" in inspect.signature(xlsx_io.build_workbook).parameters:
            kwargs["tz"] = tz
    except (TypeError, ValueError):  # pragma: no cover
        pass
    return xlsx_io.build_workbook(tasks, dicts, **kwargs)


def _sse(event: str | None = None, data: str | None = None, id: int | None = None) -> bytes:
    """One SSE frame, already UTF-8 encoded: an encoding problem then happens
    inside our generator (whose finally unsubscribes) and never inside
    Starlette's send loop; errors="replace" makes it impossible anyway."""
    parts = []
    if id is not None:
        parts.append(f"id: {id}")
    if event is not None:
        parts.append(f"event: {event}")
    parts.append(f"data: {data if data is not None else '{}'}")
    return ("\n".join(parts) + "\n\n").encode("utf-8", "replace")


def _install_signal_hook(on_signal: Callable[[], None]) -> Callable[[], None]:
    """Chain SIGINT/SIGTERM so open SSE streams end immediately on shutdown.

    uvicorn closes the lifespan only AFTER all connections are finished, so
    without this, open EventSource streams would hold shutdown until
    timeout_graceful_shutdown. We wrap uvicorn's handler (installed before
    lifespan startup): first wake all SSE generators, then delegate.
    Only possible in the main thread; elsewhere it's a no-op.
    """
    if threading.current_thread() is not threading.main_thread():
        return lambda: None
    loop = asyncio.get_running_loop()
    installed: dict[int, Any] = {}

    def make_handler(prev: Any) -> Callable:
        def handler(signum: int, frame: Any) -> None:
            if callable(prev):
                loop.call_soon_threadsafe(on_signal)
                prev(signum, frame)
            elif prev == signal.SIG_DFL:
                loop.call_soon_threadsafe(on_signal)
                signal.signal(signum, signal.SIG_DFL)
                loop.call_soon_threadsafe(signal.raise_signal, signum)
            # SIG_IGN / unknown: keep ignoring
        return handler

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            prev = signal.getsignal(sig)
            h = make_handler(prev)
            signal.signal(sig, h)
            installed[sig] = (prev, h)
        except (ValueError, OSError):  # pragma: no cover
            pass

    def restore() -> None:
        for sig, (prev, h) in installed.items():
            try:
                if signal.getsignal(sig) is h:
                    signal.signal(sig, prev)
            except (ValueError, OSError, TypeError):  # pragma: no cover
                pass

    return restore


# ─── app factory ─────────────────────────────────────────────────────────────

def create_app(settings: Settings | None = None) -> FastAPI:
    """The app. Without `settings` (uvicorn kch_tracker.api:app / --factory) they
    come from the TRACKER_* environment and the same start-up checks as
    `python -m kch_tracker serve` apply (an open production start is refused)."""
    if settings is None:
        settings = load_settings()
        try:
            check_startup(settings)
        except ValueError as e:
            print(str(e), file=sys.stderr)
            raise SystemExit(2) from None
    hub = Hub(max_streams_per_user=settings.max_streams_per_user, max_streams=settings.max_streams)
    processor = EventProcessor(settings, hub)
    people = PeopleCache(settings.db_path)
    auth = Auth(settings, people)
    login_guard = LoginGuard()
    presence_per_client = RateLimiter(PRESENCE_BURST, PRESENCE_RATE)
    presence_per_user = RateLimiter(PRESENCE_USER_BURST, PRESENCE_USER_RATE)
    hub.add_listener(people.on_event)  # FIRST: the revocation below reads the fresh person list

    def revoke_access(event: dict) -> None:
        """A person deactivated / deleted / renamed (or an import replaced the
        list): their live streams get `logout` + `resync` and close, their
        heartbeats go — a revoked person must stop receiving the team's events
        at once, not at their next request."""
        if not PeopleCache.affects_people(event):
            return
        try:
            active = {it["value"] for it in people.active()}
        except Exception:  # pragma: no cover - a DB problem must not break the writer
            log.exception("revocation: cannot read the person list")
            return
        hub.revoke(active)

    hub.add_listener(revoke_access)

    def begin_shutdown() -> None:
        hub.close()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await asyncio.to_thread(db.init_db, settings.db_path)
        if settings.demo:
            from . import demo
            await asyncio.to_thread(demo.seed_if_empty, settings.db_path, tz=settings.tz)
        people.invalidate()
        app.state.loop = asyncio.get_running_loop()
        await hub.start()
        await processor.start()
        restore = _install_signal_hook(begin_shutdown)
        log.info("КЧ Трекер %s: db=%s", __version__, settings.db_path)
        # never the password / secret / cookies themselves — only whether they are set
        log.info("вход: пароль %s, SSO-заголовок %s, администраторы: %s; демо %s, dev-страницы %s",
                 "задан" if settings.password else "НЕ задан",
                 settings.auth_header or "выкл.",
                 ", ".join(sorted(settings.admins)) or "все",
                 "вкл." if settings.demo else "выкл.",
                 "вкл." if settings.dev_pages_enabled else "выкл.")
        if settings.open_access and not settings.demo:
            log.warning("TRACKER_PASSWORD не задан%s: войти может любой, кому доступен сервер, под любым "
                        "именем (допустимо только в закрытой сети / VPN)",
                        " (разрешено TRACKER_ALLOW_OPEN=1)" if settings.allow_open else "")
        if settings.auth_header and not settings.auth_header_secret:
            log.warning("SSO-заголовок %s принимается от любого, кто достучится до порта трекера: "
                        "задайте TRACKER_AUTH_HEADER_SECRET и передавайте его из прокси в X-Tracker-Proxy-Secret",
                        settings.auth_header)
        try:
            yield
        finally:
            restore()
            hub.close()
            await processor.stop()

    app = FastAPI(title="КЧ Трекер", version=__version__, lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.hub = hub
    app.state.processor = processor
    app.state.auth = auth
    app.state.login_guard = login_guard
    app.state.begin_shutdown = begin_shutdown
    app.add_middleware(SecurityHeadersMiddleware)

    @app.exception_handler(CommandError)
    async def _command_error(request: Request, exc: CommandError) -> JSONResponse:
        return error_response(exc)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "http_error")
        return JSONResponse({"ok": False, "error": code, "message": str(exc.detail), "details": {}},
                            status_code=exc.status_code, headers=getattr(exc, "headers", None))

    @app.exception_handler(Exception)
    async def _internal_error(request: Request, exc: Exception) -> JSONResponse:
        # Runs in Starlette's ServerErrorMiddleware, i.e. OUTSIDE our security
        # middleware: add its headers here. (The exception is still logged.)
        headers = {k.decode(): v.decode() for k, v in SECURITY_HEADERS}
        headers["Cache-Control"] = "no-store"
        return JSONResponse(CommandError(500, "internal", "Внутренняя ошибка сервера").body(),
                            status_code=500, headers=headers)

    def user(request: Request) -> Identity:
        return auth.resolve(request)

    def require_admin(ident: Identity) -> None:
        if not ident.is_admin:
            raise CommandError(403, "forbidden", "Действие доступно только администраторам")

    def db_path() -> Path:
        return settings.db_path

    # ── public ─────────────────────────────────────────────────────────────
    @app.get("/api/health")
    async def health() -> JSONResponse:
        def read() -> int:
            with db.read_conn(db_path()) as conn:
                return db.max_seq(conn)
        seq = await asyncio.to_thread(read)
        return JSONResponse({"ok": True, "seq": seq, "queue": processor.queue_size,
                             "subscribers": hub.subscriber_count, "version": __version__})

    @app.get("/api/login-options")
    async def login_options() -> JSONResponse:
        return JSONResponse(auth.login_options())

    @app.post("/api/login")
    async def login(request: Request) -> JSONResponse:
        body = await json_body(request)
        if not isinstance(body, dict):
            raise malformed("Ожидается объект {name, password}")
        if not auth.cookie_login:
            # SSO mode without a team password: the proxy's header is the only
            # identity; a password-less cookie would let anyone pick any name.
            raise CommandError(403, "forbidden", "Вход выполняется через корпоративный SSO")
        ip = client_ip(request)
        login_guard.check(ip)  # 429 when this IP (or the server) used up its failure budget
        name = body.get("name")
        item = people.get_active(name.strip()) if isinstance(name, str) else None
        if item is None or not auth.check_password(body.get("password")):
            await login_guard.failed()  # ~0.5 s, failed attempts one after another
            if item is None:
                raise CommandError(401, "unauthenticated", "Такого участника нет или он неактивен")
            raise CommandError(401, "bad_password", "Неверный пароль")
        login_guard.succeeded(ip)
        ident = auth.identity(item)
        resp = JSONResponse({"ok": True, "me": ident.to_json()})
        resp.set_cookie(COOKIE_NAME, auth.session_token(ident.name), max_age=COOKIE_MAX_AGE,
                        httponly=True, samesite="lax", secure=auth.cookie_secure(request), path="/")
        return resp

    @app.post("/api/logout")
    async def logout(request: Request) -> JSONResponse:
        await json_body(request, allow_empty=True)  # same CSRF rule as every POST
        # Close this session's live streams (every tab of this browser that
        # shares the cookie) with `logout` + `resync` frames; presence updates.
        hub.end_session(auth.session_tag(request))
        resp = JSONResponse({"ok": True})
        resp.delete_cookie(COOKIE_NAME, path="/", httponly=True, samesite="lax",
                           secure=auth.cookie_secure(request))
        return resp

    # ── authenticated ──────────────────────────────────────────────────────
    @app.get("/api/me")
    async def me(request: Request) -> JSONResponse:
        return JSONResponse(user(request).to_json())

    @app.get("/api/bootstrap")
    async def bootstrap(request: Request) -> JSONResponse:
        ident = user(request)
        snap = await asyncio.to_thread(db.bootstrap_snapshot, db_path())
        return JSONResponse({"me": ident.to_json(), "dicts": snap["dicts"], "tasks": snap["tasks"],
                             "seq": snap["seq"], "last_import_seq": snap["last_import_seq"],
                             "server_time": domain.now_iso(), "version": __version__,
                             "admins_all": not settings.admins})

    @app.post("/api/commands")
    async def commands(request: Request) -> JSONResponse:
        ident = user(request)
        cmd = await json_body(request)
        resp = await processor.submit(cmd, ident.name, ident.is_admin)
        return JSONResponse(resp)

    @app.get("/api/events")
    async def events(request: Request) -> JSONResponse:
        user(request)
        q = request.query_params
        limit = min(_parse_int(q.get("limit"), "limit", default=500, minimum=1), EVENTS_PAGE_MAX)
        if "before" in q:
            before = _parse_int(q.get("before"), "before", default=None, minimum=0) or None

            def read_back() -> tuple[list, int]:
                with db.read_tx(db_path()) as conn:
                    return db.events_before(conn, before, limit), db.max_seq(conn)
            evs, mx = await asyncio.to_thread(read_back)
            return JSONResponse({"events": evs, "seq": mx, "resync": False})
        since = _parse_int(q.get("since"), "since", default=0, minimum=0)

        def read_fwd() -> tuple[list, int, bool]:
            with db.read_tx(db_path()) as conn:
                mx = db.max_seq(conn)
                if since > mx or mx - since > REPLAY_LIMIT:
                    return [], mx, True
                return db.events_since(conn, since, limit), mx, False
        evs, mx, resync = await asyncio.to_thread(read_fwd)
        return JSONResponse({"events": evs, "seq": mx, "resync": resync})

    @app.get("/api/stream")
    async def stream(request: Request) -> StreamingResponse:
        ident = user(request)
        # Resume point: Last-Event-ID (sent by the browser on reconnect) wins,
        # else ?since. A resume point that is present but unparseable must not
        # silently become "live from now" (that would skip events): the first
        # valid candidate is used, and if none is valid the client gets resync.
        since: int | None = None
        garbage = False
        for raw in (request.headers.get("last-event-id"), request.query_params.get("since")):
            if raw is None or not raw.strip():
                continue
            since = _parse_resume(raw)
            if since is not None:
                break
            garbage = True
        cid = request.query_params.get("client_id") or ""
        cid = cid if _valid_client_token(cid) else uuid.uuid4().hex
        if not hub.can_subscribe(ident.name):
            # every stream slot is taken: the client backs off and falls back to polling
            raise CommandError(503, "stream_limit", "Слишком много открытых потоков событий на сервере, "
                               "повторите позже", {"retry_after": STREAM_LIMIT_RETRY_AFTER},
                               headers={"Retry-After": str(STREAM_LIMIT_RETRY_AFTER)})
        return StreamingResponse(
            _sse_stream(ident.name, cid, since, force_resync=since is None and garbage,
                        session=auth.session_tag(request)),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    async def _sse_stream(name: str, client_id: str, since: int | None, *, force_resync: bool = False,
                          session: str | None = None):
        # FIRST — nothing published from now on is missed
        sub = hub.subscribe(name, client_id, session=session)
        try:
            def read_max() -> int:
                with db.read_conn(db_path()) as conn:
                    return db.max_seq(conn)
            current = await asyncio.to_thread(read_max)
            yield (f"retry: {SSE_RETRY_MS}\n".encode() + _sse("hello", db.dumps(
                {"seq": current, "server_time": domain.now_iso(), "client_id": client_id})))
            last_presence = hub.presence_json
            yield _sse("presence", last_presence)
            if force_resync:
                yield _sse("resync", "{}")
                return
            last = current if since is None else since
            if since is not None:
                if since > current or current - since > REPLAY_LIMIT:
                    yield _sse("resync", "{}")
                    return
                # replay from the DB (may overlap with live queue — deduped by seq)
                while not sub.dropped:
                    def read_chunk(after: int = last) -> list[dict]:
                        with db.read_conn(db_path()) as conn:
                            return db.events_since(conn, after, REPLAY_CHUNK)
                    chunk = await asyncio.to_thread(read_chunk)
                    for ev in chunk:
                        yield _sse("tx", db.dumps(ev), id=ev["seq"])
                        last = ev["seq"]
                    if len(chunk) < REPLAY_CHUNK:
                        break
            while True:
                try:
                    kind, seq, data = await asyncio.wait_for(sub.queue.get(), timeout=SSE_PING_INTERVAL)
                except TimeoutError:
                    yield b": ping\n\n"
                    continue
                if kind == TX:
                    if seq is not None and seq <= last:
                        continue
                    yield _sse("tx", data, id=seq)
                    last = seq
                elif kind == PRESENCE:
                    if data != last_presence:  # our own subscribe broadcast is already sent
                        last_presence = data
                        yield _sse("presence", data)
                elif kind == LOGOUT:  # followed by RESYNC, then the stream ends
                    yield _sse("logout", data or "{}")
                elif kind == RESYNC:
                    yield _sse("resync", "{}")
                    return
                elif kind == CLOSE:
                    return
        finally:
            hub.unsubscribe(sub)

    @app.post("/api/presence")
    async def presence(request: Request) -> JSONResponse:
        ident = user(request)
        body = await json_body(request)
        if not isinstance(body, dict):
            raise malformed("Ожидается объект {client_id, viewing}")
        cid = body.get("client_id")
        viewing = body.get("viewing")
        if not _valid_client_token(cid):
            raise malformed("client_id обязателен (до 64 печатных символов)")
        if viewing not in (None, "") and not _valid_client_token(viewing):
            raise malformed("viewing — id задачи или null")
        if body.get("leave") is True:
            hub.leave(ident.name, cid)
        else:
            wait = presence_per_client.acquire((ident.name, cid))
            if not wait:
                wait = presence_per_user.acquire(ident.name)
                if wait:
                    presence_per_client.refund((ident.name, cid))
            if wait:
                secs = retry_after_seconds(wait)
                raise CommandError(429, "rate_limited", "Слишком частые отметки присутствия",
                                   {"retry_after": secs}, headers={"Retry-After": str(secs)})
            hub.heartbeat(ident.name, cid, viewing or None, session=auth.session_tag(request))
        return JSONResponse({"ok": True, "presence": hub.presence()})

    @app.get("/api/tasks/{task_id}/history")
    async def history(task_id: str, request: Request) -> JSONResponse:
        user(request)

        def read() -> tuple[list, bool]:
            with db.read_tx(db_path()) as conn:
                return db.task_history(conn, task_id, HISTORY_LIMIT), db.get_task(conn, task_id) is not None
        evs, exists = await asyncio.to_thread(read)
        if not evs and not exists:
            raise CommandError(404, "not_found", "Задача не найдена", {"task_id": task_id})
        return JSONResponse({"events": evs})

    @app.get("/api/export.xlsx")
    async def export_xlsx(request: Request) -> Response:
        user(request)
        include_archived = request.query_params.get("archived", "1").lower() not in ("0", "false", "no")
        from . import xlsx_io  # lazy: optional heavy dependency, written separately

        today = datetime.now(ZoneInfo(settings.tz)).date()

        def build() -> bytes:
            tasks, dicts, _ = db.snapshot(db_path())
            return build_xlsx(xlsx_io, tasks, dicts, today=today, include_archived=include_archived,
                              tz=settings.tz)
        data = await asyncio.to_thread(build)
        return Response(data, media_type=XLSX_MIME, headers={
            "Content-Disposition": f'attachment; filename="kch-tracker-{today.isoformat()}.xlsx"',
            "Cache-Control": "no-store",
        })

    @app.post("/api/admin/import")
    async def admin_import(request: Request) -> JSONResponse:
        ident = user(request)
        require_admin(ident)
        q = request.query_params
        mode = q.get("mode", "replace")
        if mode != "replace":
            raise malformed("Поддерживается только mode=replace")
        if _media_type(request) != XLSX_MIME:
            raise CommandError(415, "unsupported_media_type", f"Нужен Content-Type: {XLSX_MIME}")
        body = await read_body(request, XLSX_BODY_MAX)
        if not body:
            raise malformed("Пустой файл")
        from . import xlsx_io

        try:
            parsed = await asyncio.to_thread(xlsx_io.parse_workbook, body, tz=settings.tz)
        except Exception as e:
            log.warning("xlsx import failed: %r", e)
            raise CommandError(422, "bad_xlsx", "Не удалось прочитать файл Excel",
                               {"error": str(e)[:500]}) from None
        warnings = list(getattr(parsed, "warnings", []) or [])
        drift = list(getattr(parsed, "drift", []) or [])
        if q.get("dry_run") in ("1", "true"):
            return JSONResponse({"ok": True, "dry_run": True,
                                 "summary": getattr(parsed, "summary", {}) or {},
                                 "warnings": warnings, "drift": drift})
        resp = await processor.submit_internal("import.replace", parsed, ident.name)
        return JSONResponse({"ok": True, "summary": resp.get("summary", {}),
                             "warnings": warnings + list(resp.get("warnings", [])),
                             "drift": drift, "seq": resp.get("seq")})

    # ── static frontend ────────────────────────────────────────────────────
    static_root = STATIC_DIR

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def static(path: str, request: Request) -> Response:
        if path == "api" or path.startswith("api/"):
            raise CommandError(404, "not_found", "Нет такого метода API")
        rel = path or "index.html"
        parts = [p for p in rel.split("/") if p]
        if not parts or any(p.startswith(".") or "\\" in p or "\x00" in p for p in parts):
            raise StarletteHTTPException(404, "Not Found")
        dev_hidden = not settings.dev_pages_enabled
        lowered = tuple(p.lower() for p in parts)  # case-insensitive file systems
        if dev_hidden and any(lowered[:len(d)] == d for d in DEV_DIRS):
            raise StarletteHTTPException(404, "Not Found")
        try:
            target = (static_root / "/".join(parts)).resolve()
            target.relative_to(static_root.resolve())
            if dev_hidden and any(target.is_relative_to(static_root.resolve().joinpath(*d)) for d in DEV_DIRS):
                raise ValueError("developer page")  # e.g. reached through a symlink
            is_file = target.is_file()
        except (ValueError, OSError):
            raise StarletteHTTPException(404, "Not Found") from None
        if not is_file:
            if rel == "index.html":
                return HTMLResponse(PLACEHOLDER_HTML, headers={"Cache-Control": "no-cache"})
            raise StarletteHTTPException(404, "Not Found")
        if parts[0] in ("vendor", "icons"):
            cache = "public, max-age=604800"
        else:
            cache = "no-cache"  # index.html, sw.js, *.js, *.css and the rest: always revalidate
        st = target.stat()
        etag = '"' + hashlib.md5(f"{st.st_mtime_ns}-{st.st_size}".encode(), usedforsecurity=False).hexdigest() + '"'
        headers = {"Cache-Control": cache, "ETag": etag}
        inm = request.headers.get("if-none-match")
        if inm and etag in [t.strip() for t in inm.split(",")]:
            return Response(status_code=304, headers=headers)
        media = MEDIA_TYPES.get(target.suffix.lower())
        return FileResponse(target, media_type=media, headers=headers, stat_result=st)

    return app


def __getattr__(name: str) -> Any:
    """`uvicorn kch_tracker.api:app` support (PEP 562): the default app is built
    on first access only, so importing this module never reads settings or
    creates files. `uvicorn --factory kch_tracker.api:create_app` works too."""
    if name == "app":
        app = create_app()
        globals()["app"] = app
        return app
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
