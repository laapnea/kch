"""Reusable Playwright / server helpers for the browser (e2e) tests.

Everything here is plain Python (no pytest magic); `conftest.py` wraps it into fixtures.

Quick start (inside a test module)::

    import pytest
    from tests.e2e.helpers import shot, wait_js

    pytestmark = pytest.mark.e2e
    E2E_PORTS = range(18110, 18120)          # this module's port range (optional; default: any free port)

    def test_backlog(server, user):
        aida = user("Аида")                  # logged-in context + page, console/CSP errors collected
        aida.goto("#/backlog")               # server.url + hash; waits for 'load'
        aida.page.get_by_text("Бэклог").wait_for()
        shot(aida.page, "backlog-desktop")
        # at teardown the test fails if any page logged a console error / CSP violation

    def test_live(server, users):
        aida, andrey = users("Аида", "Андрей")
        api = server.api("Андрей")           # httpx client logged in as Андрей (drive the backend directly)
        t = api.first_task()
        api.update(t["id"], "status", "Review")

Server: `Server` runs `python -m kch_tracker serve --demo` in a subprocess with a temp
TRACKER_DATA_DIR (demo data seeded), on 127.0.0.1:<port>; `restart()` keeps port + data.
`demo=False` without TRACKER_PASSWORD / TRACKER_AUTH_HEADER sets TRACKER_ALLOW_OPEN=1 (the
tracker refuses a password-less production start otherwise).
Extra env (e.g. TRACKER_PASSWORD, TRACKER_ADMINS) via `server_factory(env={...})` or a
module-level `E2E_SERVER_ENV = {...}`.

Console / CSP collector (`ConsoleErrors`): fails on any `console.error`, uncaught page error
or CSP violation. Ignored by default (the app handles them itself and the tests assert the
behaviour): failed-resource messages for `api/` URLs with an HTTP 4xx status or a network
error (net::ERR_*), e.g. the 401 of the login probe or a deliberately aborted stream. Use
`errors.allow(r"regex")` for anything else a test provokes on purpose.

Screenshots: `shot(page, name)` → $KCH_E2E_SHOTS (default: <tmp>/kch-e2e-shots)/<name>.png.
Chromium: $KCH_CHROMIUM or /opt/pw-browsers/chromium-1194/chrome-linux/chrome (tests are
skipped when it is missing; never run `playwright install`).
"""

from __future__ import annotations

import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

import httpx

TRACKER_DIR = Path(__file__).resolve().parents[2]
CHROMIUM = os.environ.get("KCH_CHROMIUM", "/opt/pw-browsers/chromium-1194/chrome-linux/chrome")
SHOTS_DIR = Path(os.environ.get("KCH_E2E_SHOTS") or (Path(tempfile.gettempdir()) / "kch-e2e-shots"))
DESKTOP = {"width": 1440, "height": 900}
MOBILE = {"width": 390, "height": 844}
HARNESS = "dev/sync.html"
_MISSING = object()


# ─── ports ───────────────────────────────────────────────────────────────────

def _port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def free_port(candidates: Iterable[int] | None = None) -> int:
    """First free port of `candidates` (a module's assigned range), else any free port."""
    for p in candidates or ():
        if _port_free(p):
            return p
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# ─── server ──────────────────────────────────────────────────────────────────

class Server:
    """The tracker in a subprocess (real uvicorn, real SSE)."""

    def __init__(self, port: int, data_dir: Path, env: dict[str, str] | None = None, demo: bool = True):
        self.port = port
        self.data_dir = Path(data_dir)
        self.env = dict(env or {})
        self.demo = demo
        self.proc: subprocess.Popen | None = None
        self.log_path = self.data_dir / "server.log"
        self._clients: list[ApiClient] = []

    @property
    def url(self) -> str:
        """Base URL with a trailing slash: server.url + 'api/health', server.url + '#/backlog'."""
        return f"http://127.0.0.1:{self.port}/"

    def start(self, timeout: float = 20.0) -> "Server":
        self.data_dir.mkdir(parents=True, exist_ok=True)
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRACKER_")}
        env.update({"TRACKER_DATA_DIR": str(self.data_dir), "TRACKER_SECRET": "e2e-secret-0123456789",
                    "PYTHONUNBUFFERED": "1"})
        if not self.demo and not (self.env.get("TRACKER_PASSWORD") or self.env.get("TRACKER_AUTH_HEADER")):
            # a throwaway password-less test server outside demo mode: the tracker refuses such a start
            # (exit 2) unless it is explicitly allowed
            env["TRACKER_ALLOW_OPEN"] = "1"
        env.update(self.env)
        cmd = [sys.executable, "-m", "kch_tracker", "serve", "--host", "127.0.0.1", "--port", str(self.port)]
        if self.demo:
            cmd.append("--demo")
        log = open(self.log_path, "ab")  # noqa: SIM115 — closed in stop()
        self.proc = subprocess.Popen(cmd, cwd=TRACKER_DIR, env=env, stdout=log, stderr=subprocess.STDOUT)
        self._log = log
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"server exited with {self.proc.returncode}:\n{self.log_tail()}")
            try:
                r = httpx.get(self.url + "api/health", timeout=1.0)
                if r.status_code == 200:
                    return self
            except httpx.HTTPError:
                pass
            time.sleep(0.1)
        self.stop()
        raise RuntimeError(f"server did not start on {self.port}:\n{self.log_tail()}")

    def stop(self, timeout: float = 10.0) -> None:
        if self.proc is None:
            return
        if self.proc.poll() is None:
            self.proc.send_signal(signal.SIGTERM)
            try:
                self.proc.wait(timeout)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(5)
        self.proc = None
        try:
            self._log.close()
        except Exception:  # pragma: no cover
            pass

    def restart(self) -> "Server":
        self.stop()
        return self.start()

    @property
    def running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def log_tail(self, n: int = 60) -> str:
        try:
            return "\n".join(self.log_path.read_text(errors="replace").splitlines()[-n:])
        except OSError:
            return ""

    def api(self, name: str = "Аида", password: str | None = None) -> "ApiClient":
        """httpx client logged in as `name` (password: the server's TRACKER_PASSWORD if not given)."""
        c = ApiClient(self, name, password if password is not None else self.env.get("TRACKER_PASSWORD"))
        self._clients.append(c)
        return c

    def close_clients(self) -> None:
        for c in self._clients:
            c.close()
        self._clients.clear()


class ApiClient:
    """Minimal JSON API client for driving/inspecting the backend from a test."""

    def __init__(self, server: Server, name: str, password: str | None = None):
        self.server = server
        self.name = name
        self.http = httpx.Client(base_url=server.url, timeout=15.0)
        body: dict[str, Any] = {"name": name}
        if password:
            body["password"] = password
        r = self.http.post("api/login", json=body)
        assert r.status_code == 200, f"login {name}: {r.status_code} {r.text}"

    def close(self) -> None:
        self.http.close()

    def get(self, path: str, **kw: Any) -> Any:
        r = self.http.get(path, **kw)
        assert r.status_code == 200, f"GET {path}: {r.status_code} {r.text[:300]}"
        return r.json()

    def bootstrap(self) -> dict:
        return self.get("api/bootstrap")

    def tasks(self, *, archived: bool = False) -> list[dict]:
        return [t for t in self.bootstrap()["tasks"] if archived or not t["archived"]]

    def first_task(self, **match: Any) -> dict:
        """First non-archived task (by rank) matching all `field=value` pairs."""
        for t in sorted(self.tasks(), key=lambda t: t["rank"]):
            if all(t.get(k) == v for k, v in match.items()):
                return t
        raise AssertionError(f"no task matching {match}")

    def task(self, task_id: str) -> dict:
        for t in self.bootstrap()["tasks"]:
            if t["id"] == task_id:
                return t
        raise AssertionError(f"task {task_id} not found")

    def history(self, task_id: str) -> list[dict]:
        """Events of a task, newest first."""
        return self.get(f"api/tasks/{task_id}/history")["events"]

    def seq(self) -> int:
        return self.get("api/health")["seq"]

    def command(self, ctype: str, **fields: Any) -> dict:
        cmd = {"cmd_id": fields.pop("cmd_id", None) or uuid.uuid4().hex, "type": ctype, **fields}
        r = self.http.post("api/commands", json=cmd)
        assert r.status_code == 200, f"{ctype}: {r.status_code} {r.text[:300]}"
        return r.json()

    def update(self, task_id: str, field_name: str, to: Any, frm: Any = _MISSING, *, force: bool = False) -> dict:
        """task.update of one field; `from` defaults to the current server value (CAS passes)."""
        if frm is _MISSING:
            frm = self.task(task_id)[field_name]
        return self.command("task.update", task_id=task_id, changes={field_name: {"from": frm, "to": to}},
                            force=force)

    def create(self, **data: Any) -> dict:
        return self.command("task.create", data=data)["task"]

    def dict_values(self, kind: str, *, active_only: bool = True) -> list[str]:
        return [it["value"] for it in self.bootstrap()["dicts"][kind] if it["active"] or not active_only]


# ─── console / CSP errors ────────────────────────────────────────────────────

# Chrome's message for a failed request; location.url is the resource
_FAILED_RESOURCE = re.compile(r"Failed to load resource: (?:the server responded with a status of (\d{3})|net::(ERR_\w+))")

CSP_INIT_SCRIPT = """
(() => {
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (e) => {
    const msg = 'CSP violation: ' + e.violatedDirective + ' blocked ' + (e.blockedURI || '(inline)')
      + (e.sourceFile ? ' at ' + e.sourceFile + ':' + e.lineNumber : '');
    window.__cspViolations.push(msg);
    console.error(msg);
  });
})();
"""


@dataclass
class ConsoleErrors:
    """Collects console errors, page errors and CSP violations of one or more pages."""

    label: str = ""
    errors: list[str] = field(default_factory=list)
    allowed: list[re.Pattern] = field(default_factory=list)
    ignore_api_failures: bool = True

    def allow(self, *patterns: str) -> "ConsoleErrors":
        """Tolerate messages matching any of these regexes (things a test provokes on purpose)."""
        self.allowed.extend(re.compile(p) for p in patterns)
        return self

    def attach(self, page: Any) -> Any:
        page.on("console", lambda msg: self._on_console(msg))
        page.on("pageerror", lambda exc: self._add(f"pageerror: {exc}"))
        return page

    def _on_console(self, msg: Any) -> None:
        if msg.type != "error":
            return
        text = msg.text
        try:
            url = (msg.location or {}).get("url", "") or ""
        except Exception:  # pragma: no cover
            url = ""
        m = _FAILED_RESOURCE.search(text)
        if m and self.ignore_api_failures and "/api/" in url:
            status = m.group(1)
            if m.group(2) or (status and status.startswith("4")):
                return
        self._add(f"console.error: {text}" + (f" [{url}]" if url else ""))

    def _add(self, text: str) -> None:
        if any(p.search(text) for p in self.allowed):
            return
        self.errors.append(text)

    def clear(self) -> None:
        self.errors.clear()

    def assert_clean(self) -> None:
        assert not self.errors, f"{self.label}: console errors / CSP violations:\n  " + "\n  ".join(self.errors)


# ─── browser users ───────────────────────────────────────────────────────────

class User:
    """One person in their own browser context (own cookies/localStorage) with one page."""

    def __init__(self, browser: Any, server: Server, name: str | None, *, viewport: dict | None = None,
                 password: str | None = None, errors: ConsoleErrors | None = None, **context_kw: Any):
        self.server = server
        self.name = name
        self.context = browser.new_context(viewport=viewport or DESKTOP, locale="ru-RU",
                                           timezone_id="Europe/Moscow", **context_kw)
        self.context.add_init_script(CSP_INIT_SCRIPT)
        self.errors = errors or ConsoleErrors(label=name or "anonymous")
        self.page = self.errors.attach(self.context.new_page())
        if name:
            login(self.context, server, name, password)

    def goto(self, hash_or_path: str = "", *, wait: str = "load") -> Any:
        """Open server.url + hash ('#/backlog') or relative path ('dev/sync.html')."""
        self.page.goto(self.server.url + hash_or_path.lstrip("/"), wait_until=wait)
        return self.page

    def new_page(self) -> Any:
        return self.errors.attach(self.context.new_page())

    def close(self) -> None:
        try:
            self.context.close()
        except Exception:  # pragma: no cover
            pass


def login(context: Any, server: Server, name: str, password: str | None = None) -> dict:
    """Log `context` in as `name` through the API (sets the kch_session cookie in the context)."""
    body: dict[str, Any] = {"name": name}
    pw = password if password is not None else server.env.get("TRACKER_PASSWORD")
    if pw:
        body["password"] = pw
    r = context.request.post(server.url + "api/login", data=json.dumps(body),
                             headers={"Content-Type": "application/json"})
    assert r.ok, f"login {name}: {r.status} {r.text()}"
    return r.json()


def open_harness(user: User, *, ready: bool = True, timeout: float = 15000) -> Any:
    """Open dev/sync.html (store + sync without UI, window.__kch) and wait until the session is ready."""
    page = user.goto(HARNESS)
    if ready:
        page.wait_for_function("() => window.__kch && window.__kch.ready === true", timeout=timeout)
        wait_js(page, "window.__kch.conn().status === 'online'", timeout=timeout)
    return page


_JS_FUNCTION = re.compile(r"^\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*=>|\[[^\]]*\]\s*=>|[A-Za-z_$][\w$]*\s*=>)")


def js_function(expr: str) -> str:
    """`expr` as function source: kept if it already is one (`(a) => …`, `function …`), else
    wrapped as `() => (expr)`. (Playwright would `eval()` a bare expression string, which the
    app's CSP forbids.)"""
    return expr if _JS_FUNCTION.match(expr) else f"() => ({expr})"


def wait_js(page: Any, expr: str, *, timeout: float = 10000, arg: Any = None) -> Any:
    """Wait until the JS expression (or `(arg) => …` function source) is truthy; returns its value."""
    handle = page.wait_for_function(js_function(expr), arg=arg, timeout=timeout, polling=50)
    return handle.json_value()


def shot(page: Any, name: str, *, full_page: bool = False) -> Path:
    """Screenshot into SHOTS_DIR/<name>.png (returns the path)."""
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    path = SHOTS_DIR / f"{name}.png"
    page.screenshot(path=str(path), full_page=full_page)
    return path


def no_horizontal_scroll(page: Any) -> bool:
    """True when the document is not wider than the viewport (mobile layouts)."""
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
