"""The static demo (tracker/demo/index.html, built by scripts/build_demo.mjs) in a real browser — no server:
opened as file:// (and once over plain http), logged in through the login page, every view visited with zero
console errors / CSP violations; live collaboration between two TABS of one browser (an edit in Аида's tab
shows up in Андрей's, a same-field conflict opens the conflict dialog), presence across tabs, a reload keeps
the data, «Сбросить» brings the seed back in every tab, the CSV stand-in for the Excel export, the import
refusal, the mock API's error shapes, the first-load date shift, and the phone layout (390×844).

The demo file must exist (`make demo`); the tests are skipped otherwise.
Screenshots (demo-*.png) go to $KCH_E2E_SHOTS.
Run: python -m pytest -q -m e2e tests/e2e/test_static_demo.py
"""

from __future__ import annotations

import datetime as dt
import json
import re
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote
from zoneinfo import ZoneInfo

import pytest

from .helpers import CSP_INIT_SCRIPT, DESKTOP, MOBILE, TRACKER_DIR, ConsoleErrors, free_port, js_function, \
    no_horizontal_scroll, shot

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18220, 18230)
DEMO = TRACKER_DIR / "demo" / "index.html"
DARK_BG = "rgb(25, 25, 25)"


# ─── fixtures / helpers ──────────────────────────────────────────────────────

@pytest.fixture(scope="module")
def demo_html() -> str:
    if not DEMO.exists():
        pytest.skip("tracker/demo/index.html is missing — build it with `make demo`")
    return DEMO.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def seed(demo_html) -> dict:
    m = re.search(r'<script type="application/json" id="kch-demo-data">(.*?)</script>', demo_html, re.S)
    assert m, "embedded demo data not found"
    return json.loads(m.group(1))


@pytest.fixture
def demo(browser, request):
    """demo(viewport=DESKTOP) → (context, errors): one browser profile; every page of it (also popups) is
    watched for console errors / CSP violations (the test fails at teardown)."""
    made: list[tuple] = []

    def make(viewport: dict | None = None, **kw):
        ctx = browser.new_context(viewport=viewport or DESKTOP, locale="ru-RU", timezone_id="Europe/Moscow",
                                  accept_downloads=True, **kw)
        ctx.add_init_script(CSP_INIT_SCRIPT)
        errors = ConsoleErrors(label="demo")
        ctx.on("page", errors.attach)
        made.append((ctx, errors))
        return ctx, errors

    yield make
    failed = getattr(request.node, "rep_call", None)
    problems = [f"{e.label}:\n    " + "\n    ".join(e.errors) for _, e in made if e.errors]
    for ctx, _ in made:
        try:
            ctx.close()
        except Exception:  # pragma: no cover
            pass
    if problems and not (failed is not None and failed.failed):
        pytest.fail("console errors / CSP violations:\n  " + "\n  ".join(problems), pytrace=False)


def url_of(path: Path = DEMO) -> str:
    return path.resolve().as_uri()


def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def login(page, name: str) -> None:
    page.wait_for_selector(".person-grid .person-option", timeout=15000)
    page.locator(".person-grid .person-option", has_text=name).click()
    page.get_by_role("button", name="Войти").click()
    wait_online(page)


def wait_online(page, *, table: bool = False) -> None:
    page.wait_for_selector(".app .main", timeout=15000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=15000)
    page.wait_for_selector(".app[data-views-ready]", timeout=15000)
    if table:
        page.wait_for_selector(".nt-table tr.nt-row", timeout=15000)


def open_demo(ctx, name: str | None = None, hash_: str = "#/backlog", url: str | None = None):
    page = ctx.new_page()
    page.goto((url or url_of()) + hash_)
    if name:
        login(page, name)
    return page


def go(page, hash_: str, selector: str) -> None:
    """In-app navigation (hash change, no reload) and wait for the view."""
    page.evaluate("(h) => { location.hash = h; }", hash_)
    page.wait_for_selector(selector, timeout=15000)


def row(page, task_id: str):
    return page.locator(f'tr.nt-row[data-task-id="{task_id}"]')


def cell(page, task_id: str, field: str):
    return row(page, task_id).locator(f'[data-field="{field}"]')


def api(page, path: str, body=None, *, method: str | None = None, content_type: str = "application/json") -> dict:
    """The page's own fetch (→ the in-browser mock backend): {status, body}."""
    return page.evaluate("""async ([path, body, method, ct]) => {
        const init = {method: method || (body === null ? 'GET' : 'POST'), headers: {}};
        if (body !== null) { init.body = typeof body === 'string' ? body : JSON.stringify(body); init.headers['Content-Type'] = ct; }
        const r = await fetch(path, init);
        const text = await r.text();
        let json = null; try { json = JSON.parse(text); } catch (e) { json = text; }
        return {status: r.status, body: json};
    }""", [path, body, method, content_type])


def task(page, task_id: str) -> dict:
    tasks = api(page, "api/bootstrap")["body"]["tasks"]
    return next(t for t in tasks if t["id"] == task_id)


def seed_task(seed: dict, task_id: str) -> dict:
    return next(t for t in seed["tasks"] if t["id"] == task_id)


def choose(page, task_id: str, field: str, value: str) -> None:
    cell(page, task_id, field).click()
    page.wait_for_selector(".popover.editor .menu-item", timeout=3000)
    page.locator(".popover.editor .menu-item", has_text=value).first.click()
    page.wait_for_selector(".popover.editor", state="detached", timeout=3000)


def other(values, current):
    return next(v for v in values if v != current)


def snap(page, name: str) -> Path:
    time.sleep(0.35)  # overlays / popovers settle
    return shot(page, name)


def moscow_today() -> dt.date:
    return dt.datetime.now(ZoneInfo("Europe/Moscow")).date()


def when_text(deadline: str, today: dt.date) -> str:
    n = (dt.date.fromisoformat(deadline) - today).days
    return {0: "сегодня", 1: "завтра", -1: "вчера"}.get(n, f"через {n} дн." if n > 1 else f"{-n} дн. назад")


# ─── the file itself ─────────────────────────────────────────────────────────

def test_the_file_is_self_contained(demo_html, seed):
    size = DEMO.stat().st_size
    assert size < 3 * 1024 * 1024, size
    # nothing is loaded from anywhere: no module scripts, no linked files, no external URLs in the markup
    markup = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", "", demo_html, flags=re.S)
    assert not re.findall(r'(?<![-\w])(?:src|href)="(?!data:|#)', markup)
    assert 'type="module"' not in demo_html and "@import" not in demo_html
    assert "Content-Security-Policy" in demo_html and "connect-src 'none'" in demo_html
    # every stylesheet of the app is inlined (ensureCss() finds them by data-href)
    for href in ["css/themes.css", "css/app.css", "css/shell.css"] + [
            f"css/views/{p.name}" for p in (TRACKER_DIR / "kch_tracker/static/css/views").glob("*.css")]:
        assert f'<style data-href="{href}">' in demo_html, href
    # synthetic data from kch_tracker/demo.py (+ a scripted week of edits), anchored at the build date
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", seed["anchor"])
    assert len(seed["tasks"]) >= 80 and seed["events"][0]["type"] == "import.done"
    assert [e["seq"] for e in seed["events"]] == list(range(1, len(seed["events"]) + 1))
    assert all(t["jira"] is None or ".example.local/" in t["jira"] for t in seed["tasks"])


# ─── every view ──────────────────────────────────────────────────────────────

def test_every_view_from_file_url_without_console_errors(demo, seed):
    ctx, errors = demo()
    page = ctx.new_page()
    page.goto(url_of())
    page.wait_for_selector(".kch-demo", timeout=15000)
    assert "данные только в этом браузере" in page.locator(".kch-demo").inner_text()
    snap(page, "demo-login")
    login(page, "Аида")
    page.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    assert "Аида" in page.locator('.sidebar [data-nav="person:Аида"]').inner_text()
    assert page.locator(".nt-table tr.nt-row").count() >= 60
    # the pill sits right of the sidebar (its footer stays free) — it slides there after the login
    page.wait_for_function("""() => {
        const p = document.querySelector('.kch-demo').getBoundingClientRect(), s = document.querySelector('.sidebar').getBoundingClientRect();
        return p.left >= s.right && p.bottom <= innerHeight;
    }""", timeout=3000)
    snap(page, "demo-table")

    go(page, "#/kanban", ".board .board-card")
    snap(page, "demo-board")
    go(page, "#/gantt", ".tl-bar")
    snap(page, "demo-timeline")
    go(page, "#/stats", ".stats-kpis")
    snap(page, "demo-stats")
    go(page, "#/people", ".gallery-card")
    snap(page, "demo-people")
    go(page, "#/people/" + quote("Иван"), ".page-cover")
    assert page.locator(".main").get_attribute("data-era") == "reputation"
    assert js(page, "getComputedStyle(document.querySelector('.main')).backgroundColor") == DARK_BG
    page.wait_for_function("() => document.querySelector('.kch-demo').dataset.theme === 'dark'", timeout=3000)
    snap(page, "demo-person-reputation-dark")
    go(page, "#/people/" + quote("Аида"), ".page-cover")
    assert page.locator(".main").get_attribute("data-era") == "lover"
    go(page, "#/feed", ".feed-item")
    assert page.locator(".feed-item").count() >= 10
    assert "Загружены демо-данные" in page.inner_text("body")
    snap(page, "demo-feed")
    for section, sel in (("profile", ".era-gallery"), ("dicts", ".settings-section[data-section=\"dicts\"]"),
                         ("data", '.settings-section[data-section="data"]'), ("about", ".about-props")):
        go(page, "#/settings/" + section, sel)
    snap(page, "demo-settings-about")

    # side peek with the task's history
    go(page, "#/backlog", ".nt-table tr.nt-row")
    cell(page, "T-1", "title").hover()
    row(page, "T-1").locator(".open-chip").click()
    page.wait_for_selector('.peek[data-peek="T-1"]', timeout=5000)
    page.wait_for_function("() => document.querySelectorAll('.peek .history-item').length >= 2", timeout=10000)
    snap(page, "demo-peek")
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)

    # Ctrl+K quick find
    page.keyboard.press("Control+k")
    page.wait_for_selector(".qf", timeout=3000)
    page.keyboard.type("модель")
    page.wait_for_selector(".qf-item", timeout=3000)
    snap(page, "demo-quick-find")
    page.keyboard.press("Escape")
    page.wait_for_selector(".qf", state="detached", timeout=3000)

    # dark theme (the pill follows the app's tokens)
    go(page, "#/settings/appearance", "[data-theme-option]")
    page.locator('[data-theme-option="dark"]').click()
    page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'", timeout=3000)
    go(page, "#/backlog", ".nt-table tr.nt-row")
    pill_bg = js(page, "getComputedStyle(document.querySelector('.kch-demo')).backgroundColor")
    assert pill_bg not in ("rgb(255, 255, 255)", "rgba(0, 0, 0, 0)"), pill_bg
    snap(page, "demo-table-dark")
    go(page, "#/people/" + quote("Андрей"), ".page-cover")
    snap(page, "demo-person-midnights-dark")
    # no network at all: every request of the page was file: / data: / blob:
    assert not errors.errors


# ─── two tabs: live updates, presence, conflicts ─────────────────────────────

def test_live_edit_presence_and_conflict_between_two_tabs(demo, seed):
    ctx, _errors = demo()
    pa = open_demo(ctx, "Аида")
    pa.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    # «Открыть второе окно»: the same file, logged in as a teammate (its own session: sessionStorage)
    with ctx.expect_page() as info:
        pa.locator('.kch-demo [data-demo="window"]').click()
    pb = info.value
    wait_online(pb, table=True)
    assert "(вы)" in pb.locator('.sidebar [data-nav="person:Андрей"]').inner_text()
    assert "(вы)" in pa.locator('.sidebar [data-nav="person:Аида"]').inner_text()  # tab A is still Аида
    assert "demo-as" not in pb.url

    # presence across tabs: each sees the other in the topbar
    pa.wait_for_selector('.topbar .avatar-stack [data-person="Андрей"]', timeout=10000)
    pb.wait_for_selector('.topbar .avatar-stack [data-person="Аида"]', timeout=10000)

    # an edit in Андрей's tab appears in Аида's (and the row flashes there)
    statuses = [it["value"] for it in seed["dicts"]["status"]]
    t1 = task(pa, "T-1")
    new_status = other(statuses, t1["status"])
    choose(pb, "T-1", "status", new_status)
    t0 = time.monotonic()
    pa.wait_for_function("([id, s]) => { const c = document.querySelector(`tr[data-task-id=\"${id}\"] [data-field=\"status\"]`); return c && c.textContent.includes(s); }",
                         arg=["T-1", new_status], timeout=5000)
    assert time.monotonic() - t0 < 3
    assert "is-flash" in (row(pa, "T-1").get_attribute("class") or "")
    # … and the other way round
    owner = other([p["value"] for p in seed["dicts"]["person"]], t1["owner"])
    choose(pa, "T-1", "owner", owner)
    pb.wait_for_function("([id, s]) => { const c = document.querySelector(`tr[data-task-id=\"${id}\"] [data-field=\"owner\"]`); return c && c.textContent.includes(s); }",
                         arg=["T-1", owner], timeout=5000)
    after = task(pb, "T-1")
    assert after["status"] == new_status and after["owner"] == owner and after["version"] == t1["version"] + 2

    # «viewing»: Андрей opens T-1 → Аида sees him on the peek
    cell(pb, "T-1", "title").hover()
    row(pb, "T-1").locator(".open-chip").click()
    pb.wait_for_selector('.peek[data-peek="T-1"]', timeout=5000)
    cell(pa, "T-1", "title").hover()
    row(pa, "T-1").locator(".open-chip").click()
    pa.wait_for_selector('.peek .viewers [data-person="Андрей"]', timeout=10000)
    snap(pa, "demo-two-tabs-peek")
    pa.keyboard.press("Escape")
    pb.keyboard.press("Escape")
    pa.wait_for_selector(".peek", state="detached", timeout=5000)
    pb.wait_for_selector(".peek", state="detached", timeout=5000)

    # same field at the same time: Андрей's title editor is open while Аида renames the task
    cell(pb, "T-2", "title").locator(".nt-title-text").click()
    ta = pb.locator(".popover.editor textarea")
    ta.wait_for()
    cell(pa, "T-2", "title").locator(".nt-title-text").click()
    pa.wait_for_selector(".popover.editor textarea", timeout=3000)
    pa.keyboard.press("Control+a")
    pa.keyboard.type("Аида поменяла название")
    pa.keyboard.press("Enter")
    pb.wait_for_function("(id) => [...document.querySelectorAll('tr.nt-row')].some(r => r.dataset.taskId === id && r.textContent.includes('Аида поменяла'))",
                         arg="T-2", timeout=5000)
    ta.press("End")
    ta.type(" (правка Андрея)")
    ta.press("Enter")
    pb.wait_for_selector(".conflict-dialog", timeout=5000)
    text = pb.locator(".conflict-dialog").inner_text()
    assert "Задачу T-2 уже изменили" in text
    assert "поле «Задача»" in text and "Аида" in text  # the editor kept the value it opened with
    snap(pb, "demo-conflict")
    pb.get_by_role("button", name="Оставить их").click()
    pb.wait_for_selector(".conflict-dialog", state="detached", timeout=3000)
    assert task(pb, "T-2")["title"] == "Аида поменяла название"

    # one gapless log for both tabs
    sa, sb = api(pa, "api/bootstrap")["body"], api(pb, "api/bootstrap")["body"]
    assert sa["seq"] == sb["seq"]
    evs = api(pa, "api/events?since=0&limit=1000")["body"]["events"]
    assert [e["seq"] for e in evs] == list(range(1, sa["seq"] + 1))

    # Аида deactivates Андрей (Настройки → справочник): his tab is logged out at once, like on the server
    r = api(pa, "api/commands", {"cmd_id": "e2e-off", "type": "dict.upsert", "kind": "person", "value": "Андрей",
                                 "patch": {"active": False}})
    assert r["body"]["result"] == "applied"
    pb.wait_for_selector(".person-grid", timeout=10000)
    assert pb.locator(".person-grid .person-option", has_text="Андрей").count() == 0
    pa.wait_for_function("() => !document.querySelector('.topbar .avatar-stack [data-person=\"Андрей\"]')", timeout=10000)
    assert "(вы)" in pa.locator('.sidebar [data-nav="person:Аида"]').inner_text()  # Аида's tab is untouched


def test_simultaneous_writes_from_two_tabs_are_not_lost(demo):
    ctx, _errors = demo()
    pa = open_demo(ctx, "Аида")
    pb = open_demo(ctx, "Андрей")
    seq0 = api(pa, "api/health")["body"]["seq"]
    # 2 × 15 commands fired at the same moment from both tabs (the cross-tab write lock serializes them)
    start_at = js(pa, "Date.now()") + 300
    script = """([who, n, at]) => {
        const send = (i) => fetch('api/commands', {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({cmd_id: who + '-' + i, type: 'task.create', data: {title: who + ' ' + i}})}).then(r => r.json());
        window.__burst = new Promise((res) => setTimeout(res, Math.max(0, at - Date.now())))
            .then(() => Promise.all(Array.from({length: n}, (_, i) => send(i))));
    }"""
    pa.evaluate(script, ["A", 15, start_at])
    pb.evaluate(script, ["B", 15, start_at])
    results = pa.evaluate("() => window.__burst") + pb.evaluate("() => window.__burst")
    assert all(r["result"] == "applied" for r in results)
    ids = [r["task"]["id"] for r in results]
    assert len(set(ids)) == 30
    seqs = sorted(r["seq"] for r in results)
    assert seqs == list(range(seq0 + 1, seq0 + 31))
    titles = {t["title"] for t in api(pb, "api/bootstrap")["body"]["tasks"]}
    assert {f"A {i}" for i in range(15)} | {f"B {i}" for i in range(15)} <= titles
    # both tabs' tables show all of them (live stream)
    want = sorted(f"{w} {i}" for w in "AB" for i in range(15))
    for page in (pa, pb):
        wait_online(page, table=True)
        page.wait_for_function("""(want) => {
            const have = new Set([...document.querySelectorAll('tr.nt-row .nt-title-text')].map((e) => e.textContent.trim()));
            return want.every((t) => have.has(t));
        }""", arg=want, timeout=10000)


# ─── persistence, reset ──────────────────────────────────────────────────────

def test_reload_keeps_data_and_reset_restores_the_seed_in_every_tab(demo, seed):
    ctx, _errors = demo()
    pa = open_demo(ctx, "Аида")
    pa.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    pb = open_demo(ctx, "Иван")
    # edits: a new task + a changed title
    created = api(pa, "api/commands", {"cmd_id": "e2e-new", "type": "task.create", "data": {"title": "Задача из e2e"}})["body"]
    assert created["result"] == "applied"
    new_id = created["task"]["id"]
    t2 = task(pa, "T-2")
    r = api(pa, "api/commands", {"cmd_id": "e2e-rename", "type": "task.update", "task_id": "T-2",
                                 "changes": {"title": {"from": t2["title"], "to": "Переименовано"}}})["body"]
    assert r["result"] == "applied"
    pa.wait_for_function("(id) => !!document.querySelector(`tr.nt-row[data-task-id=\"${id}\"]`)", arg=new_id, timeout=5000)

    # a reload keeps the data and the tab's login (sessionStorage)
    pa.reload()
    wait_online(pa, table=True)
    assert "(вы)" in pa.locator('.sidebar [data-nav="person:Аида"]').inner_text()
    assert row(pa, new_id).count() == 1
    assert "Переименовано" in cell(pa, "T-2", "title").inner_text()

    # «Сбросить» (inline confirm) → the seed again, in this tab and in the other one
    pb.evaluate("window.__beforeReset = true")
    pa.locator('.kch-demo [data-demo="reset"]').click()
    assert pa.locator(".kch-demo").get_attribute("data-state") == "confirm"
    snap(pa, "demo-pill-reset-confirm")
    with pa.expect_navigation(timeout=15000):
        pa.locator('.kch-demo [data-demo="reset-yes"]').click()
    wait_online(pa, table=True)
    assert row(pa, new_id).count() == 0
    assert seed_task(seed, "T-2")["title"] in cell(pa, "T-2", "title").inner_text()
    body = api(pa, "api/bootstrap")["body"]
    assert body["seq"] == len(seed["events"]) and len(body["tasks"]) == len(seed["tasks"])
    pb.wait_for_function("() => !window.__beforeReset", timeout=10000)
    wait_online(pb, table=True)
    assert "(вы)" in pb.locator('.sidebar [data-nav="person:Иван"]').inner_text()  # still logged in
    assert api(pb, "api/health")["body"]["seq"] == len(seed["events"])


# ─── export / import ─────────────────────────────────────────────────────────

def test_export_downloads_a_csv_and_import_is_refused(demo, seed, tmp_path):
    ctx, _errors = demo()
    page = open_demo(ctx, "Аида", "#/settings/data")
    page.wait_for_selector('.settings-section[data-section="data"]', timeout=10000)
    with page.expect_download() as info:
        page.locator('a[data-export="archived"]').click()
    dl = info.value
    assert re.fullmatch(r"kch-tracker-\d{4}-\d{2}-\d{2}\.csv", dl.suggested_filename)
    raw = Path(dl.path()).read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    lines = raw.decode("utf-8-sig").split("\r\n")
    assert lines[0] == ("ID;Стрим;Задача;Jira;Тип;Статус;Ответственный;Приоритет;Начало;Конец;Дедлайн;Когда;"
                        "Зависит от;Прогресс;Комментарий;Архив;Создана;Создана;Перейти")
    rows = [ln for ln in lines[1:] if ln]
    assert len(rows) == len(seed["tasks"])
    assert rows[0].startswith("T-")
    page.wait_for_selector(".toast", timeout=3000)
    assert "Excel" in page.locator(".toast").first.inner_text()

    with page.expect_download() as info:
        page.locator('a[data-export="active"]').click()
    active = [ln for ln in Path(info.value.path()).read_bytes().decode("utf-8-sig").split("\r\n")[1:] if ln]
    assert len(active) == sum(1 for t in seed["tasks"] if not t["archived"])

    # the «···» menu of a database page → «Экспорт в Excel» gets the same CSV
    go(page, "#/backlog", ".nt-table tr.nt-row")
    page.get_by_role("button", name="Меню страницы").click()
    with page.expect_download() as info:
        page.locator(".menu-item", has_text="Экспорт в Excel").click()
    assert info.value.suggested_filename.endswith(".csv")

    # Excel import needs the real server
    go(page, "#/settings/data", '.settings-section[data-section="data"]')
    xlsx = tmp_path / "Backlog.xlsx"
    xlsx.write_bytes(b"PK\x03\x04 not really a workbook")
    page.locator("input.import-file").set_input_files(str(xlsx))
    page.wait_for_selector('.import-status[role="alert"]', timeout=5000)
    assert "В демо-версии импорт недоступен: запустите трекер на сервере (см. README)" in \
        page.locator('.import-status[role="alert"]').inner_text()


# ─── the mock API speaks the server's language ───────────────────────────────

def test_mock_api_status_codes_and_shapes(demo, seed):
    ctx, errors = demo()
    errors.allow(r"Failed to load resource")  # not expected for a mocked fetch, but harmless if a browser logs it
    page = open_demo(ctx)
    page.wait_for_selector(".person-grid", timeout=15000)
    assert api(page, "api/me") == {"status": 401, "body": {"ok": False, "error": "unauthenticated",
                                                           "message": "Нужно войти", "details": {}}}
    opts = api(page, "api/login-options")["body"]
    assert opts["password_required"] is False and opts["cookie_login"] is True
    assert [p["value"] for p in opts["people"]] == [p["value"] for p in seed["dicts"]["person"] if p["active"]]
    assert {p["value"]: p["era"] for p in opts["people"]}["Иван"] == "reputation"
    assert api(page, "api/login", {"name": "Никто"})["status"] == 401
    assert api(page, "api/login", "x", content_type="text/plain")["status"] == 415
    me = api(page, "api/login", {"name": "Катя"})["body"]
    assert me == {"ok": True, "me": {"name": "Катя", "is_admin": True, "era": "folklore"}}
    boot = api(page, "api/bootstrap")["body"]
    assert list(boot) == ["me", "dicts", "tasks", "seq", "last_import_seq", "server_time", "version", "admins_all"]
    assert boot["admins_all"] is True and boot["last_import_seq"] == 1 and boot["seq"] == len(seed["events"])
    assert list(boot["dicts"]) == ["status", "type", "priority", "person", "stream"]

    def cmd(**c):
        return api(page, "api/commands", c)

    # validation → 422 with the server's Russian messages
    r = cmd(cmd_id="v1", type="task.create", data={"title": " ", "status": "Nope", "deadline": "2026-02-30"})
    assert r["status"] == 422 and r["body"]["error"] == "validation"
    assert r["body"]["details"] == {"title": "Название задачи обязательно", "deadline": "Несуществующая дата",
                                    "status": "Нет такого значения в справочнике: «Nope»"}
    assert cmd(cmd_id="v2", type="nope")["status"] == 400
    assert cmd(type="task.create", data={"title": "x"})["body"]["message"] == "cmd_id обязателен (строка до 64 символов)"
    assert cmd(cmd_id="v3", type="task.update", task_id="T-99999", changes={"title": {"from": None, "to": "x"}})["status"] == 404

    # field-level CAS: a stale `from` conflicts and names who set the field; `force` overwrites; retries dedup
    t = task(page, "T-5")
    stale = cmd(cmd_id="c1", type="task.update", task_id="T-5",
                changes={"priority": {"from": "что-то старое", "to": "1 - Высокий"},
                         "progress": {"from": t["progress"], "to": "Половина"}})["body"]
    assert stale["result"] == "partial" and [c["field"] for c in stale["conflicts"]] == ["priority"]
    c = stale["conflicts"][0]
    assert set(c) == {"field", "yours", "theirs", "by", "at", "field_by", "field_at"}
    assert c["field_by"] == t["created_by"] and c["field_at"] == t["created_at"]
    dup = cmd(cmd_id="c1", type="task.update", task_id="T-5", changes={"title": {"from": None, "to": "другое"}})["body"]
    assert dup["result"] == "duplicate" and dup["seq"] == stale["seq"] and dup["conflicts"] == stale["conflicts"]
    assert cmd(cmd_id="c2", type="task.update", task_id="T-5", changes={"progress": {"from": "x", "to": "Половина"}})["body"]["result"] == "noop"
    forced = cmd(cmd_id="c3", type="task.update", task_id="T-5", force=True,
                 changes={"priority": {"to": "1 - Высокий"}})["body"]
    assert forced["result"] == "applied" and forced["task"]["priority"] == "1 - Высокий"
    assert forced["task"]["version"] == t["version"] + 2
    # closed_at follows final statuses
    done = cmd(cmd_id="c4", type="task.update", task_id="T-5", changes={"status": {"from": t["status"], "to": "Done"}})["body"]
    assert done["task"]["closed_at"] == done["event"]["ts"]
    back = cmd(cmd_id="c5", type="task.update", task_id="T-5", changes={"status": {"from": "Done", "to": "Backlog"}})["body"]
    assert back["task"]["closed_at"] is None
    # explicit status: null on create stays without a status; default otherwise is Backlog
    assert cmd(cmd_id="c6", type="task.create", data={"title": "без статуса", "status": None})["body"]["task"]["status"] is None
    assert cmd(cmd_id="c7", type="task.create", data={"title": "по умолчанию"})["body"]["task"]["status"] == "Backlog"

    # dictionaries: in use → 409, lockout of yourself → 409, rename cascades with per-task events
    r = cmd(cmd_id="d1", type="dict.delete", kind="stream", value="КЧ ММ")
    assert r["status"] == 409 and r["body"]["error"] == "dict_in_use" and r["body"]["details"]["count"] > 0
    r = cmd(cmd_id="d2", type="dict.upsert", kind="person", value="Катя", patch={"active": False})
    assert r["status"] == 409 and r["body"]["error"] == "lockout"
    before = api(page, "api/health")["body"]["seq"]
    r = cmd(cmd_id="d3", type="dict.rename", kind="stream", old="Наем", new="Найм")["body"]
    n = sum(1 for x in api(page, "api/bootstrap")["body"]["tasks"] if x["stream"] == "Найм")
    evs = api(page, f"api/events?since={before}")["body"]["events"]
    assert [e["type"] for e in evs] == ["dict.renamed"] + ["task.updated"] * n and n > 0
    assert evs[0]["seq"] == r["seq"] and all(e["cmd_id"] is None for e in evs[1:])
    assert cmd(cmd_id="d4", type="person.prefs", patch={"era": "evermore"})["body"]["result"] == "applied"
    assert api(page, "api/me")["body"]["era"] == "evermore"

    # reads
    hist = api(page, "api/tasks/T-5/history")["body"]["events"]
    assert [e["seq"] for e in hist] == sorted((e["seq"] for e in hist), reverse=True) and len(hist) == 4
    assert api(page, "api/tasks/T-404/history")["status"] == 404
    back_page = api(page, "api/events?before=5&limit=2")["body"]["events"]
    assert [e["seq"] for e in back_page] == [4, 3]
    assert api(page, "api/events?since=999999")["body"]["resync"] is True
    assert api(page, "api/events?limit=abc")["status"] == 400
    assert api(page, "api/nope")["status"] == 404
    assert api(page, "api/me", {}, method="POST")["status"] == 405
    assert api(page, "api/presence", {"client_id": "probe", "viewing": "T-5"})["body"]["presence"]["users"] \
        == [{"name": "Катя", "clients": 1, "viewing": ["T-5"]}]
    imp = api(page, "api/admin/import?mode=replace&dry_run=1", "x",
              content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    assert imp["status"] == 501 and "импорт недоступен" in imp["body"]["message"]
    assert api(page, "api/logout", {})["body"] == {"ok": True}
    assert api(page, "api/me")["status"] == 401


# ─── dates follow today ──────────────────────────────────────────────────────

def test_dates_are_shifted_to_today_on_first_load(demo, demo_html, seed, tmp_path):
    today = moscow_today()
    # this build: «Когда» of T-12 is relative to its anchor, whenever the file is opened
    anchor = dt.date.fromisoformat(seed["anchor"])
    src = seed_task(seed, "T-12")
    ctx, _errors = demo()
    page = open_demo(ctx, "Аида")
    page.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    days = (today - anchor).days
    expected = (dt.date.fromisoformat(src["deadline"]) + dt.timedelta(days=days)).isoformat()
    assert task(page, "T-12")["deadline"] == expected
    assert cell(page, "T-12", "when").inner_text().strip() == when_text(expected, today) == \
        when_text(src["deadline"], anchor)

    # the same file built 10 days earlier (anchor patched back): everything moves 10 more days forward
    old = (anchor - dt.timedelta(days=10)).isoformat()
    patched = demo_html.replace(f'"anchor":"{seed["anchor"]}"', f'"anchor":"{old}"', 1)
    assert patched != demo_html
    copy = tmp_path / "index.html"
    copy.write_text(patched, encoding="utf-8")
    ctx2, _errors2 = demo()
    p2 = open_demo(ctx2, "Аида", url=url_of(copy))
    p2.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    shift = (today - dt.date.fromisoformat(old)).days
    t12 = task(p2, "T-12")
    assert t12["deadline"] == (dt.date.fromisoformat(src["deadline"]) + dt.timedelta(days=shift)).isoformat()
    assert t12["start_date"] == (dt.date.fromisoformat(src["start_date"]) + dt.timedelta(days=shift)).isoformat()
    created = dt.datetime.fromisoformat(src["created_at"].replace("Z", "+00:00")) + dt.timedelta(days=shift)
    assert t12["created_at"] == created.strftime("%Y-%m-%dT%H:%M:%S.") + f"{created.microsecond // 1000:03d}Z"
    last = api(p2, "api/events?before=0&limit=1")["body"]["events"][0]
    ts0 = dt.datetime.fromisoformat(seed["events"][-1]["ts"].replace("Z", "+00:00"))
    assert dt.datetime.fromisoformat(last["ts"].replace("Z", "+00:00")) - ts0 == dt.timedelta(days=shift)
    assert cell(p2, "T-12", "when").inner_text().strip() == when_text(t12["deadline"], today)


# ─── over http, on a phone ───────────────────────────────────────────────────

@pytest.fixture
def http_demo():
    port = free_port(E2E_PORTS)
    proc = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1",
                             "--directory", str(DEMO.parent)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                break
        except OSError:
            time.sleep(0.05)
    try:
        yield f"http://127.0.0.1:{port}/"
    finally:
        proc.terminate()
        proc.wait(5)


@pytest.mark.parametrize("via", ["file", "http"])
def test_phone_layout_from_file_and_over_http(demo, demo_html, via, request):
    base = url_of() if via == "file" else request.getfixturevalue("http_demo")
    ctx, _errors = demo(MOBILE, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.goto(base + "#/backlog")
    page.wait_for_selector(".person-grid", timeout=15000)
    assert no_horizontal_scroll(page)
    snap(page, f"demo-mobile-{via}-login")
    login(page, "Аида")
    page.wait_for_selector(".bottombar", timeout=10000)
    page.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    assert no_horizontal_scroll(page)
    # the compact pill sits above the bottom bar and opens into a card
    pill = page.locator(".kch-demo").bounding_box()
    bar = page.locator(".bottombar").bounding_box()
    assert pill["y"] + pill["height"] <= bar["y"] and pill["x"] >= 0
    assert not page.locator(".kch-demo-note").is_visible()
    snap(page, f"demo-mobile-{via}-table")
    page.locator(".kch-demo-toggle").click()
    page.wait_for_selector(".kch-demo.is-open .kch-demo-note", timeout=3000)
    assert no_horizontal_scroll(page)
    snap(page, f"demo-mobile-{via}-pill-open")
    page.locator(".kch-demo-toggle").click()
    for hash_, sel in (("#/kanban", ".board .board-card"), ("#/feed", ".feed-item"), ("#/stats", ".stats-kpis"),
                       ("#/settings", ".settings"), ("#/people/" + quote("Андрей"), ".page-cover")):
        go(page, hash_, sel)
        assert no_horizontal_scroll(page), hash_
    # a dark era page: the pill takes the page's theme
    page.wait_for_function("() => document.querySelector('.kch-demo').dataset.theme === 'dark'", timeout=3000)
    snap(page, f"demo-mobile-{via}-person-midnights")
    go(page, "#/me", ".page-cover")
    snap(page, f"demo-mobile-{via}-me")
    # a task full screen
    go(page, "#/backlog", ".nt-table tr.nt-row")
    cell(page, "T-1", "title").click()
    page.wait_for_selector(".peek", timeout=5000)
    assert no_horizontal_scroll(page)
    snap(page, f"demo-mobile-{via}-peek")
    if via == "http":
        # no service worker over http either (main.js would register 'sw.js' on localhost)
        assert js(page, "navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(r => r.length) : 0") == 0
