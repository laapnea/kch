"""pytest fixtures for the browser tests (see helpers.py for the building blocks).

Fixtures
  browser            session-wide headless Chromium (skips the test if Chromium/Playwright is missing)
  server_factory     server_factory(env=None, demo=True, port=None) → started helpers.Server
                     (temp data dir, demo seed); all stopped at teardown
  server             one default server per test. Module-level knobs:
                       E2E_PORTS = range(18110, 18120)    preferred ports of this module
                       E2E_SERVER_ENV = {"TRACKER_PASSWORD": "x"}
  user               user(name=None, viewport=DESKTOP, password=None, **context_kw) → helpers.User
                     (own context, logged in via the API, console/CSP collector attached)
  users              users("Аида", "Андрей", …) → tuple of User (two/three people at once)
Every page's console errors / CSP violations are asserted at teardown (the test errors out).

Run:  python -m pytest -q -m e2e tests/e2e          (all browser tests)
      python -m pytest -q -m "not e2e"              (everything else)
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest

from .helpers import CHROMIUM, DESKTOP, Server, User, free_port


def pytest_configure(config: Any) -> None:
    config.addinivalue_line("markers", "e2e: browser end-to-end tests (Playwright + real server)")


def pytest_collection_modifyitems(config: Any, items: list) -> None:
    here = Path(__file__).resolve().parent
    for item in items:
        if Path(str(item.fspath)).resolve().parent == here:
            item.add_marker(pytest.mark.e2e)


@pytest.fixture(scope="session")
def _playwright():
    if not os.path.exists(CHROMIUM):
        pytest.skip(f"Chromium not found at {CHROMIUM} (set KCH_CHROMIUM)")
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:  # pragma: no cover
        pytest.skip("playwright is not installed")
    pw = sync_playwright().start()
    try:
        yield pw
    finally:
        pw.stop()


@pytest.fixture(scope="session")
def browser(_playwright):
    b = _playwright.chromium.launch(executable_path=CHROMIUM, headless=True)
    try:
        yield b
    finally:
        b.close()


@pytest.fixture
def server_factory(tmp_path, request):
    started: list[Server] = []
    ports = getattr(request.module, "E2E_PORTS", None)
    module_env = getattr(request.module, "E2E_SERVER_ENV", None) or {}

    def make(env: dict[str, str] | None = None, demo: bool = True, port: int | None = None) -> Server:
        used = {s.port for s in started}
        cand = [p for p in (ports or ()) if p not in used]
        srv = Server(port or free_port(cand), tmp_path / f"data{len(started) + 1}",
                     env={**module_env, **(env or {})}, demo=demo)
        started.append(srv)
        return srv.start()

    try:
        yield make
    finally:
        for s in started:
            s.close_clients()
            s.stop()


@pytest.fixture
def server(server_factory) -> Server:
    return server_factory()


@pytest.fixture
def user(browser, server, request):
    made: list[User] = []

    def make(name: str | None = None, *, viewport: dict | None = None, password: str | None = None,
             srv: Server | None = None, **context_kw: Any) -> User:
        u = User(browser, srv or server, name, viewport=viewport or DESKTOP, password=password, **context_kw)
        made.append(u)
        return u

    yield make
    failed = getattr(request.node, "rep_call", None)
    problems = []
    for u in made:
        if u.errors.errors:
            problems.append(f"{u.errors.label}:\n    " + "\n    ".join(u.errors.errors))
        u.close()
    if problems and not (failed is not None and failed.failed):
        pytest.fail("console errors / CSP violations:\n  " + "\n  ".join(problems), pytrace=False)


@pytest.fixture
def users(user):
    def make(*names: str, **kw: Any) -> tuple[User, ...]:
        return tuple(user(n, **kw) for n in names)
    return make


@pytest.hookimpl(tryfirst=True, hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    rep = outcome.get_result()
    setattr(item, "rep_" + rep.when, rep)
