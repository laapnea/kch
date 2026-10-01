"""The Notion-style application shell in a real browser (index.html → main.js → components/app.js):
login, sidebar navigation + collapse, view tabs keeping filters, ⌘K quick find, side peek (open / edit /
Esc / Back), property popovers, live updates + presence across two contexts, the conflict dialog, the
offline pending indicator, theme switching, era cover change propagating to other people, a dark-era person
page inside a light app, the phone layout (bottom bar, drawer, full-screen peek, no horizontal scroll) and
the Esc layer order. Console errors / CSP violations fail every test (conftest collector).

Screenshots (shell-*.png) go to $KCH_E2E_SHOTS.
Run: python -m pytest -q -m e2e tests/e2e/test_shell.py
"""

from __future__ import annotations

import datetime as dt
import time
from urllib.parse import quote

import pytest

from .helpers import DESKTOP, MOBILE, js_function, no_horizontal_scroll, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18106, 18110)

DARK_BG = "rgb(25, 25, 25)"      # --bg dark #191919
LIGHT_BG = "rgb(255, 255, 255)"  # --bg light
SIDEBAR_LIGHT = "rgb(247, 247, 245)"


# ─── helpers ─────────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def open_app(u, hash_: str = "#/backlog", *, table: bool = True):
    """Open the real app (index.html) and wait until it is synced (and the table rendered)."""
    page = u.goto(hash_)
    page.wait_for_selector(".app .main", timeout=15000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=15000)
    # the other views are preloaded at idle time; wait for it so a test that cuts the network
    # does not produce failed module fetches
    page.wait_for_selector(".app[data-views-ready]", timeout=15000)
    if table:
        page.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    return page


def row(page, task_id: str):
    return page.locator(f'tr.nt-row[data-task-id="{task_id}"]')


def cell(page, task_id: str, field: str):
    return row(page, task_id).locator(f'[data-field="{field}"]')


def open_chip(page, task_id: str):
    """Hover the TITLE cell (the «⤢ ОТКРЫТЬ» chip shows only there, like Notion) and click the chip."""
    cell(page, task_id, "title").hover()
    row(page, task_id).locator(".open-chip").click()


def person_path(name: str) -> str:
    return "#/people/" + quote(name)


def wait_api(api, task_id: str, field: str, value, timeout: float = 10.0):
    deadline = time.monotonic() + timeout
    cur = None
    while time.monotonic() < deadline:
        cur = api.task(task_id)[field]
        if cur == value:
            return cur
        time.sleep(0.1)
    raise AssertionError(f"{task_id}.{field}: expected {value!r}, got {cur!r}")


def bg(page, selector: str) -> str:
    return js(page, "(s) => getComputedStyle(document.querySelector(s)).backgroundColor", selector)


def other(values, current):
    return next(v for v in values if v != current)


def snap(page, name: str):
    """Screenshot after overlay / popover animations settled."""
    time.sleep(0.4)
    return shot(page, name)


# ─── login ───────────────────────────────────────────────────────────────────

def test_login_page_password_errors_and_remembered_name(server_factory, user):
    srv = server_factory(env={"TRACKER_PASSWORD": "секрет"})
    anon = user(None, srv=srv)
    page = anon.goto("")
    page.wait_for_selector(".auth-card", timeout=15000)
    assert page.locator(".auth-title").inner_text() == "Вход в КЧ Трекер"
    people = page.locator(".person-grid .person-option")
    assert people.count() >= 5
    # the era emoji of each person (Аида → lover 💗, Андрей → midnights 🌙)
    assert "💗" in page.locator('.person-option[data-person="Аида"]').inner_text()
    assert "🌙" in page.locator('.person-option[data-person="Андрей"]').inner_text()
    snap(page, "shell-login")

    page.locator('.person-option[data-person="Аида"]').click()
    assert page.locator('.person-option[data-person="Аида"]').get_attribute("aria-checked") == "true"
    page.fill("#kch-login-pw", "неверный")
    page.locator(".auth-submit").click()
    page.wait_for_selector(".auth-error", timeout=10000)
    assert "Неверный пароль" in page.locator(".auth-error").inner_text()

    page.fill("#kch-login-pw", "секрет")
    page.locator(".auth-submit").click()
    page.wait_for_selector(".app .sidebar", timeout=15000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=15000)
    assert js(page, "localStorage.getItem('kch_last_login')") == "Аида"

    # logout from the workspace menu → login page with the last name preselected
    page.locator(".sidebar-header .workspace").click()
    page.get_by_role("menuitem", name="Выйти").click()
    page.wait_for_selector(".auth-card", timeout=10000)
    assert page.locator('.person-option[data-person="Аида"]').get_attribute("aria-checked") == "true"


# ─── sidebar / navigation ────────────────────────────────────────────────────

def test_sidebar_navigation_collapse_and_view_tabs_keep_filters(server, user):
    aida = user("Аида")
    page = open_app(aida)
    assert page.locator('.sidebar [data-nav="backlog"]').get_attribute("aria-current") == "page"
    crumbs = page.locator(".topbar .breadcrumbs").inner_text()
    assert "КЧ Трекер" in crumbs and "Задачи" in crumbs and "Таблица" in crumbs
    snap(page, "shell-desktop-light")

    page.locator('.sidebar [data-nav="kanban"]').click()
    page.wait_for_selector(".board .board-card", timeout=10000)
    assert page.url.endswith("#/kanban")
    assert page.locator('.view-tab[data-view="board"]').get_attribute("aria-selected") == "true"

    page.locator('.sidebar [data-nav="stats"]').click()
    page.wait_for_selector(".stats-grid", timeout=10000)
    assert "Статистика" in page.locator(".topbar .breadcrumbs").inner_text()

    page.locator('.sidebar [data-nav="person:Андрей"]').click()
    page.wait_for_selector(".page-cover", timeout=10000)
    assert page.locator(".main").get_attribute("data-era") == "midnights"
    assert page.locator(".page-title").inner_text().strip() == "Андрей"
    assert "(вы)" in page.locator('.sidebar [data-nav="person:Аида"]').inner_text()

    # view tabs keep the filters in the query
    open_app(aida, "#/backlog?status=Review")
    page.wait_for_selector(".filter-pills .pill--active", timeout=5000)
    assert "Review" in page.locator(".filter-pills").inner_text()
    page.locator('.view-tab[data-view="board"]').click()
    page.wait_for_selector(".board", timeout=10000)
    assert "#/kanban?status=Review" in page.url

    # Ctrl+\ collapses the sidebar (persisted), the topbar ☰ brings it back
    page.keyboard.press("Control+Backslash")
    page.wait_for_selector(".app.is-sidebar-collapsed", timeout=3000)
    assert js(page, "JSON.parse(localStorage.getItem('kch_ui')).sidebarCollapsed") is True
    page.locator(".topbar-menu").click()
    page.wait_for_function("() => !document.querySelector('.app').classList.contains('is-sidebar-collapsed')"
                           " && document.querySelector('.sidebar').getBoundingClientRect().left >= 0", timeout=3000)
    page.locator(".sidebar").hover()
    page.locator(".sidebar-collapse").click()
    page.wait_for_selector(".app.is-sidebar-collapsed", timeout=3000)


# ─── quick find ──────────────────────────────────────────────────────────────

def test_quick_find_keyboard_open_and_recent(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    t = api.tasks()[3]
    page = open_app(aida)
    page.keyboard.press("Control+k")
    page.wait_for_selector(".qf", timeout=3000)
    assert js(page, "document.activeElement.classList.contains('qf-input')")
    page.keyboard.type(t["id"])
    page.wait_for_selector(".qf-item.is-active", timeout=3000)
    assert t["id"] in page.locator(".qf-item.is-active").inner_text()
    snap(page, "shell-quickfind")
    page.keyboard.press("Enter")
    page.wait_for_selector(f'.peek[data-peek="{t["id"]}"]', timeout=5000)
    assert page.locator(".qf").count() == 0
    assert f"task={t['id']}" in page.url
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)

    # «Поиск» in the sidebar; empty query → «Недавние» with the task we opened; Esc closes
    page.locator('.sidebar [data-nav="search"]').click()
    page.wait_for_selector(".qf", timeout=3000)
    assert "Недавние" in page.locator(".qf-results").inner_text()
    assert t["id"] in page.locator(".qf-results").inner_text()
    # words of a title + arrows
    page.keyboard.type("таблица")
    page.wait_for_selector(".qf-item", timeout=3000)
    page.keyboard.press("Escape")
    page.wait_for_selector(".qf", state="detached", timeout=3000)


# ─── side peek ───────────────────────────────────────────────────────────────

def test_side_peek_open_edit_close_and_back(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    t = api.first_task()
    tid = t["id"]
    page = open_app(aida)
    open_chip(page, tid)
    page.wait_for_selector(f'.peek[data-peek="{tid}"]', timeout=5000)
    assert f"task={tid}" in page.url
    peek = page.locator(".peek")
    assert tid in peek.locator(".peek-header .breadcrumbs").inner_text()

    # inline title
    title = peek.locator("textarea.peek-title")
    title.click()
    title.fill("Новое название из боковой панели")
    title.press("Enter")
    wait_api(api, tid, "title", "Новое название из боковой панели")

    # status via the property popover
    new_status = other(api.dict_values("status"), t["status"])
    peek.locator('.prop-row[data-field="status"] .prop-value').click()
    page.wait_for_selector(".editor .menu-item", timeout=3000)
    page.locator(".editor .menu-item", has_text=new_status).first.click()
    wait_api(api, tid, "status", new_status)

    # deadline → «Сегодня»
    peek.locator('.prop-row[data-field="deadline"] .prop-value').click()
    page.wait_for_selector(".cal", timeout=3000)
    page.locator(".date-editor .menu-item", has_text="Сегодня").click()
    today = js(page, "(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })()")
    wait_api(api, tid, "deadline", today)

    # «Прогресс» text block saves on blur
    progress = peek.locator('textarea[data-field="progress"]')
    progress.click()
    progress.fill("Сделали половину")
    peek.locator(".peek-icon").click()
    wait_api(api, tid, "progress", "Сделали половину")

    # history lists the changes
    page.wait_for_function("() => document.querySelectorAll('.peek .history-item').length >= 3", timeout=10000)
    snap(page, "shell-peek-light")

    # Esc closes; Back reopens? (Back after closing goes to the page before) — open again, Back closes
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    assert "task=" not in page.url
    open_chip(page, tid)
    page.wait_for_selector(".peek", timeout=5000)
    page.go_back()
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    assert "task=" not in page.url

    # full page mode ?full=1: the task replaces the page, breadcrumbs «Задачи / T-…»
    open_chip(page, tid)
    page.wait_for_selector(".peek", timeout=5000)
    page.get_by_role("button", name="Открыть как страницу").click()
    page.wait_for_selector(".peek.peek--full", timeout=5000)
    assert "full=1" in page.url
    assert tid in page.locator(".topbar .breadcrumbs").inner_text()
    page.get_by_role("button", name="Закрыть страницу задачи").click()
    page.wait_for_selector(".peek", state="detached", timeout=5000)


def test_table_property_popovers_and_keyboard(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    t = api.first_task()
    tid = t["id"]
    page = open_app(aida)

    # status: click → select editor with search → type + Enter
    new_status = other(api.dict_values("status"), t["status"])
    cell(page, tid, "status").click()
    page.wait_for_selector(".editor .editor-input input", timeout=3000)
    assert page.locator(".editor .menu-item.is-selected").count() == 1   # the current value is checked
    page.keyboard.type(new_status[:4])
    page.keyboard.press("Enter")
    wait_api(api, tid, "status", new_status)
    page.wait_for_selector(".editor", state="detached", timeout=3000)

    # owner via keyboard: focus the cell, Enter, ArrowDown, Enter
    owner_cell = cell(page, tid, "owner")
    owner_cell.focus()
    page.keyboard.press("Enter")
    page.wait_for_selector(".editor .menu-item", timeout=3000)
    page.keyboard.type("Юля")
    page.keyboard.press("Enter")
    wait_api(api, tid, "owner", "Юля")
    assert "Юля" in cell(page, tid, "owner").inner_text()

    # title: inline textarea over the cell, Esc cancels, Enter saves
    cell(page, tid, "title").locator(".nt-title-text").click()
    page.wait_for_selector(".editor textarea", timeout=3000)
    page.keyboard.press("Control+a")
    page.keyboard.type("Не сохранять")
    page.keyboard.press("Escape")
    page.wait_for_selector(".editor", state="detached", timeout=3000)
    time.sleep(0.3)
    assert api.task(tid)["title"] == t["title"]
    cell(page, tid, "title").locator(".nt-title-text").click()
    page.wait_for_selector(".editor textarea", timeout=3000)
    page.keyboard.press("Control+a")
    page.keyboard.type("Сохранённое название")
    page.keyboard.press("Enter")
    wait_api(api, tid, "title", "Сохранённое название")

    # deadline: typed date in the date editor
    cell(page, tid, "deadline").click()
    page.wait_for_selector(".date-editor input", timeout=3000)
    page.fill(".date-editor input", "15.12.2026")
    page.keyboard.press("Enter")
    wait_api(api, tid, "deadline", "2026-12-15")

    # «+ Новая» inline row creates a task with the title typed
    page.locator(".nt-add-row .nt-add-label").click()
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.nt-add-input input')", timeout=3000)
    page.keyboard.type("Задача из строки «Новая»")
    page.keyboard.press("Enter")
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and not any(x["title"] == "Задача из строки «Новая»" for x in api.tasks()):
        time.sleep(0.1)
    assert any(x["title"] == "Задача из строки «Новая»" for x in api.tasks())


# ─── two people ──────────────────────────────────────────────────────────────

def test_live_update_and_presence_across_contexts(server, users):
    aida, andrey = users("Аида", "Андрей")
    api = server.api("Аида")
    t = api.first_task()
    tid = t["id"]
    pa = open_app(aida)
    pb = open_app(andrey)
    # presence: Андрей appears in Аида's topbar and as an online dot in her sidebar
    pa.wait_for_selector('.topbar .avatar-stack [data-person="Андрей"]', timeout=10000)
    pa.wait_for_selector('.sidebar [data-nav="person:Андрей"] .presence-dot', timeout=10000)

    new_status = other(api.dict_values("status"), t["status"])
    cell(pb, tid, "status").click()
    pb.wait_for_selector(".editor .menu-item", timeout=3000)
    pb.locator(".editor .menu-item", has_text=new_status).first.click()
    t0 = time.monotonic()
    pa.wait_for_function("([id, s]) => { const c = document.querySelector(`tr[data-task-id=\"${id}\"] [data-field=\"status\"]`); return c && c.textContent.includes(s); }",
                         arg=[tid, new_status], timeout=5000)
    assert time.monotonic() - t0 < 3
    # the row flashes for someone else's change, not for Андрей himself
    assert "is-flash" in (row(pa, tid).get_attribute("class") or "")
    assert "is-flash" not in (row(pb, tid).get_attribute("class") or "")

    # «viewing» presence: Андрей opens the task → Аида sees him on the peek when she opens it
    open_chip(pb, tid)
    pb.wait_for_selector(".peek", timeout=5000)
    open_chip(pa, tid)
    pa.wait_for_selector('.peek .viewers [data-person="Андрей"]', timeout=10000)


def test_conflict_dialog_keep_mine(server, users):
    aida, andrey = users("Аида", "Андрей")
    api_b = server.api("Андрей")
    t = api_b.first_task()
    tid = t["id"]
    statuses = [s for s in api_b.dict_values("status") if s != t["status"]]
    mine, theirs = statuses[0], statuses[1]
    pa = open_app(aida)

    aida.context.set_offline(True)
    pa.wait_for_selector('.conn-status[data-conn="offline"]', timeout=10000)
    cell(pa, tid, "status").click()
    pa.wait_for_selector(".editor .menu-item", timeout=3000)
    pa.locator(".editor .menu-item", has_text=mine).first.click()
    assert api_b.update(tid, "status", theirs)["result"] == "applied"
    aida.context.set_offline(False)

    pa.wait_for_selector(".conflict-dialog", timeout=15000)
    text = pa.locator(".conflict-dialog").inner_text()
    assert f"Задачу {tid} уже изменили" in text
    # the server names who set THIS field's current value (conflicts[].field_by / field_at)
    assert "Пока вы редактировали, поле «Статус» изменил(а) Андрей, сегодня в" in text
    # the recommended choice is the primary button and has the focus (Esc = the same)
    assert "btn--primary" in (pa.get_by_role("button", name="Оставить их").get_attribute("class") or "")
    assert "btn--primary" not in (pa.get_by_role("button", name="Перезаписать моим").get_attribute("class") or "")
    # the values are in the table (tags), not repeated in the sentence
    cells = pa.locator(".conflict-row:not(.conflict-row--head) [role=cell]").all_inner_texts()
    assert cells[0] == "Статус" and cells[1].strip() == mine
    snap(pa, "shell-conflict")
    pa.get_by_role("button", name="Перезаписать моим").click()
    pa.wait_for_selector(".conflict-dialog", state="detached", timeout=5000)
    wait_api(api_b, tid, "status", mine)


def test_offline_pending_indicator_and_flush(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    t = api.first_task()
    tid = t["id"]
    page = open_app(aida)
    aida.context.set_offline(True)
    page.wait_for_selector('.conn-status[data-conn="offline"]', timeout=10000)
    cell(page, tid, "title").locator(".nt-title-text").click()
    page.wait_for_selector(".editor textarea", timeout=3000)
    page.keyboard.press("Control+a")
    page.keyboard.type("Правка без сети")
    page.keyboard.press("Enter")
    page.wait_for_function("() => document.querySelector('.conn-status').textContent.includes('1 изменение ждёт отправки')", timeout=5000)
    assert "Офлайн" in page.locator(".sidebar .conn-status").inner_text()
    assert "Правка без сети" in cell(page, tid, "title").inner_text()          # optimistic
    assert "is-saving" in (cell(page, tid, "title").get_attribute("class") or "")
    page.wait_for_selector('.toast[data-toast="kch-offline"]', timeout=6000)
    assert "Нет связи с сервером" in page.locator('.toast[data-toast="kch-offline"]').inner_text()
    time.sleep(0.5)
    assert api.task(tid)["title"] == t["title"]

    aida.context.set_offline(False)
    wait_api(api, tid, "title", "Правка без сети", timeout=15)
    page.wait_for_function("() => document.querySelector('.conn-status').textContent.includes('Синхронизировано')", timeout=15000)
    page.wait_for_selector('.toast[data-toast="kch-offline"]', state="detached", timeout=5000)


# ─── themes / eras ───────────────────────────────────────────────────────────

def test_theme_switch_light_dark_system(server, user):
    aida = user("Аида")
    page = open_app(aida, "#/settings", table=False)
    page.wait_for_selector("[data-theme-option]", timeout=10000)
    page.locator('[data-theme-option="dark"]').click()
    page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'", timeout=3000)
    assert bg(page, ".main") == DARK_BG
    assert js(page, "JSON.parse(localStorage.getItem('kch_ui')).theme") == "dark"
    page.locator('[data-theme-option="light"]').click()
    page.wait_for_function("() => document.documentElement.dataset.theme === 'light'", timeout=3000)
    assert bg(page, ".main") == LIGHT_BG
    page.locator('[data-theme-option="system"]').click()
    page.emulate_media(color_scheme="dark")
    page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'", timeout=3000)
    page.emulate_media(color_scheme="light")
    page.wait_for_function("() => document.documentElement.dataset.theme === 'light'", timeout=3000)

    # the explicit choice survives a reload (and is applied before the modules load: theme-boot.js)
    page.locator('[data-theme-option="dark"]').click()
    page.reload()
    page.wait_for_selector(".app .main", timeout=15000)
    assert js(page, "document.documentElement.dataset.theme") == "dark"
    open_app(aida, "#/backlog")
    page.reload()
    page.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    snap(page, "shell-desktop-dark")
    open_chip(page, api_first_id(server))
    page.wait_for_selector(".peek", timeout=5000)
    snap(page, "shell-peek-dark")


def api_first_id(server) -> str:
    return server.api("Аида").first_task()["id"]


def test_era_cover_change_propagates_to_everyone(server, users):
    aida, andrey = users("Аида", "Андрей")
    pa = open_app(aida, "#/me", table=False)
    pa.wait_for_selector(".page-cover", timeout=10000)
    assert pa.locator(".main").get_attribute("data-era") == "lover"
    pb = open_app(andrey)
    aida_avatar = pb.locator('.sidebar [data-nav="person:Аида"] .sidebar-icon')
    assert "💗" in aida_avatar.inner_text()
    owner_avatars = pb.locator('.nt-row [data-field="owner"] .avatar[data-person="Аида"]')
    assert owner_avatars.count() > 0
    assert "avatar--pink" in owner_avatars.first.get_attribute("class")

    pa.locator(".page-cover").hover()
    pa.locator(".page-cover-btn", has_text="Сменить обложку").click()
    pa.wait_for_selector(".cover-picker .cover-option", timeout=3000)
    snap(pa, "shell-cover-picker")
    pa.locator('.cover-option[data-era-option="midnights"]').click()
    # my page follows at once (optimistic): midnights is a dark era → the page is dark
    pa.wait_for_function("() => document.querySelector('.main').dataset.era === 'midnights'", timeout=3000)
    assert pa.locator(".main").get_attribute("data-theme") == "dark"
    assert bg(pa, ".main") == DARK_BG
    # everyone else: avatar color + sidebar emoji follow the person dict event
    pb.wait_for_function("() => document.querySelector('.sidebar [data-nav=\"person:Аида\"] .sidebar-icon').textContent.includes('🌙')", timeout=10000)
    pb.wait_for_function("() => { const a = document.querySelector('.nt-row [data-field=\"owner\"] .avatar[data-person=\"Аида\"]'); return a && a.classList.contains('avatar--purple'); }", timeout=10000)


def test_dark_era_person_page_inside_light_app(server, user):
    aida = user("Аида")
    page = open_app(aida, "#/settings", table=False)
    page.locator('[data-theme-option="light"]').click()
    open_app(aida, person_path("Иван"), table=True)
    page.wait_for_selector(".page-cover", timeout=10000)
    assert js(page, "document.documentElement.dataset.theme") == "light"
    assert page.locator(".main").get_attribute("data-era") == "reputation"
    assert page.locator(".main").get_attribute("data-theme") == "dark"
    assert bg(page, ".main") == DARK_BG
    assert bg(page, ".topbar") == DARK_BG
    assert bg(page, ".sidebar") == SIDEBAR_LIGHT
    # serif page font of the reputation era, only inside the page
    assert "Georgia" in js(page, "getComputedStyle(document.querySelector('.page-title')).fontFamily") or \
        "serif" in js(page, "getComputedStyle(document.querySelector('.page-title')).fontFamily")
    assert "serif" not in js(page, "getComputedStyle(document.querySelector('.sidebar')).fontFamily").replace("sans-serif", "")
    snap(page, "shell-person-reputation")
    open_app(aida, person_path("Аида"), table=True)
    page.wait_for_selector(".page-cover", timeout=10000)
    assert page.locator(".main").get_attribute("data-era") == "lover"
    assert page.locator(".main").get_attribute("data-theme") is None
    assert bg(page, ".main") == LIGHT_BG
    snap(page, "shell-person-lover")


# ─── phones ──────────────────────────────────────────────────────────────────

def test_mobile_layout_drawer_bottom_bar_full_screen_peek(server, user):
    aida = user("Аида", viewport=MOBILE)
    api = server.api("Аида")
    tid = api.first_task()["id"]
    page = open_app(aida)
    assert page.locator(".bottombar").is_visible()
    assert page.locator(".topbar-menu").is_visible()
    assert no_horizontal_scroll(page)
    snap(page, "shell-mobile-light")

    # off-canvas drawer
    sb = page.locator(".sidebar").bounding_box()
    assert sb is None or sb["x"] + sb["width"] <= 1
    page.locator(".topbar-menu").click()
    page.wait_for_selector(".app.is-sidebar-open", timeout=3000)
    time.sleep(0.3)
    assert page.locator(".sidebar").bounding_box()["x"] >= -1
    snap(page, "shell-mobile-drawer")
    page.locator('.sidebar [data-nav="person:Андрей"]').click()
    page.wait_for_function("() => !document.querySelector('.app').classList.contains('is-sidebar-open')", timeout=3000)
    page.wait_for_selector(".page-cover", timeout=10000)
    assert no_horizontal_scroll(page)

    # «Мои задачи» in the bottom bar → my page
    page.locator(".bottombar-item", has_text="Мои задачи").click()
    page.wait_for_function("() => location.hash === '#/me'", timeout=3000)
    page.wait_for_selector(".page-title", timeout=5000)
    assert page.locator(".page-title").inner_text().strip() == "Аида"

    # tapping a title opens the task full screen; back chevron closes it
    open_app(aida, "#/backlog")
    cell(page, tid, "title").click()
    page.wait_for_selector(".peek", timeout=5000)
    box = page.locator(".peek").bounding_box()
    assert abs(box["width"] - MOBILE["width"]) <= 1 and box["x"] <= 1
    assert page.locator(".peek-back").is_visible()
    assert no_horizontal_scroll(page)
    snap(page, "shell-mobile-peek")
    page.locator(".peek-back").click()
    page.wait_for_selector(".peek", state="detached", timeout=5000)

    # «Поиск» in the bottom bar → full-screen quick find
    page.locator(".bottombar-item", has_text="Поиск").click()
    page.wait_for_selector(".qf", timeout=3000)
    assert abs(js(page, "document.querySelector('.qf').offsetWidth") - MOBILE["width"]) <= 1
    page.keyboard.press("Escape")

    # dark theme on the phone
    js(page, "localStorage.setItem('kch_ui', JSON.stringify({theme: 'dark', themeChosen: true}))")
    page.reload()
    page.wait_for_selector(".nt-table tr.nt-row", timeout=15000)
    assert bg(page, ".main") == DARK_BG
    snap(page, "shell-mobile-dark")
    open_app(aida, "#/me")
    snap(page, "shell-mobile-me-dark")
    assert no_horizontal_scroll(page)


# ─── keyboard ────────────────────────────────────────────────────────────────

def test_escape_closes_the_top_layer_first_and_focus_returns(server, user):
    aida = user("Аида")
    tid = server.api("Аида").first_task()["id"]
    page = open_app(aida)
    row(page, tid).hover()
    chip = row(page, tid).locator(".open-chip")
    chip.focus()
    page.keyboard.press("Enter")
    page.wait_for_selector(".peek", timeout=5000)
    page.locator('.peek .prop-row[data-field="status"] .prop-value').click()
    page.wait_for_selector(".editor", timeout=3000)
    page.keyboard.press("Escape")
    page.wait_for_selector(".editor", state="detached", timeout=3000)
    assert page.locator(".peek").count() == 1           # the popover closed, the peek stays
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=3000)
    # focus is back on the chip that opened the peek
    page.wait_for_function("() => document.activeElement && document.activeElement.classList.contains('open-chip')", timeout=3000)

    # the page menu: Escape closes it, «Полная ширина» toggles ui.fullWidth (not offered on database
    # pages, which are always full width)
    page.locator('.topbar [aria-label="Меню страницы"]').click()
    page.wait_for_selector(".page-menu", timeout=3000)
    assert page.get_by_role("menuitemcheckbox", name="Полная ширина").count() == 0
    page.keyboard.press("Escape")
    page.wait_for_selector(".page-menu", state="detached", timeout=3000)
    open_app(aida, "#/stats", table=False)
    page.locator('.topbar [aria-label="Меню страницы"]').click()
    page.wait_for_selector(".page-menu", timeout=3000)
    page.get_by_role("menuitemcheckbox", name="Полная ширина").click()
    assert js(page, "JSON.parse(localStorage.getItem('kch_ui')).fullWidth") is True
    page.keyboard.press("Escape")
    page.wait_for_selector(".page-menu", state="detached", timeout=3000)


# ─── creating / filtering ────────────────────────────────────────────────────

def test_create_opens_the_peek_with_the_title_selected(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_app(aida)
    before = {t["id"] for t in api.tasks()}
    page.locator(".db-toolbar .btn-new-main").click()
    page.wait_for_selector(".peek textarea.peek-title", timeout=5000)
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.peek textarea.peek-title')", timeout=3000)
    # the selection covers the placeholder title → typing replaces it (also across the temp → real id switch)
    page.keyboard.type("Задача с кнопки «Создать»")
    page.keyboard.press("Enter")
    deadline = time.monotonic() + 10
    created = []
    while time.monotonic() < deadline:
        created = [t for t in api.tasks() if t["id"] not in before]
        if created and created[0]["title"] == "Задача с кнопки «Создать»":
            break
        time.sleep(0.1)
    assert len(created) == 1 and created[0]["title"] == "Задача с кнопки «Создать»", created
    page.wait_for_function("(id) => location.hash.includes('task=' + id)", arg=created[0]["id"], timeout=5000)
    page.keyboard.press("Escape")

    # «Создать ▾» → «Задача в моём стриме»: owner = me
    page.locator(".db-toolbar .btn-new-caret").click()
    page.get_by_role("menuitem", name="Задача в моём стриме").click()
    page.wait_for_selector(".peek", timeout=5000)
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.peek textarea.peek-title')", timeout=3000)
    page.keyboard.type("Задача в моём стриме")      # a draft is saved with the first real input
    page.keyboard.press("Enter")
    page.wait_for_function("() => /task=T-/.test(location.hash)", timeout=10000)
    tid = page.evaluate("() => new URLSearchParams(location.hash.split('?')[1]).get('task')")
    assert api.task(tid)["owner"] == "Аида"
    assert "Аида" in page.locator('.peek .prop-row[data-field="owner"]').inner_text()


def test_peek_prev_next_follow_the_visible_list(server, user):
    aida = user("Аида")
    page = open_app(aida, "#/backlog?status=Review")
    ids = page.evaluate("() => [...document.querySelectorAll('tr.nt-row')].map(r => r.dataset.taskId)")
    assert len(ids) >= 2
    open_chip(page, ids[0])
    page.wait_for_selector(f'.peek[data-peek="{ids[0]}"]', timeout=5000)
    assert page.get_by_role("button", name="Предыдущая задача").is_disabled()
    page.get_by_role("button", name="Следующая задача").click()
    page.wait_for_selector(f'.peek[data-peek="{ids[1]}"]', timeout=5000)
    page.get_by_role("button", name="Предыдущая задача").click()
    page.wait_for_selector(f'.peek[data-peek="{ids[0]}"]', timeout=5000)
    # switching tasks replaces the history entry: one Back closes the peek
    page.go_back()
    page.wait_for_selector(".peek", state="detached", timeout=5000)


def test_filter_menu_pills_archive_and_reset(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_app(aida)
    page.locator('.db-toolbar [aria-label="Фильтр"]').click()
    page.wait_for_selector(".filter-menu", timeout=3000)
    page.locator(".filter-menu .menu-item", has_text="Статус").first.click()
    page.locator(".filter-menu .menu-item", has_text="Review").first.click()
    page.keyboard.press("Escape")
    page.wait_for_selector(".filter-pills .pill--active", timeout=3000)
    assert "status=Review" in page.url
    assert page.locator(".filter-pills .pill--active").first.inner_text().replace("\n", " ").startswith("Статус: Review")
    statuses = page.evaluate("() => [...document.querySelectorAll('tr.nt-row [data-field=\"status\"]')].map(c => c.textContent.trim())")
    assert statuses and set(statuses) == {"Review"}
    # the pill reopens the option list; «Удалить фильтр» clears it
    page.locator('.filter-pills [data-filter="status"]').click()
    page.wait_for_selector(".filter-menu", timeout=3000)
    assert page.locator('.filter-menu [role="menuitemcheckbox"][aria-checked="true"]').count() == 1
    page.locator(".filter-menu .menu-item", has_text="Удалить фильтр").click()
    page.wait_for_selector(".filter-pills", state="detached", timeout=3000)
    assert "status=" not in page.url

    # Архив → «Только архив»: only archived rows
    archived = [t["id"] for t in api.tasks(archived=True) if t["archived"]]
    assert archived
    page.locator('.db-toolbar [aria-label="Фильтр"]').click()
    page.locator(".filter-menu .menu-item", has_text="Архив").first.click()
    page.locator(".filter-menu .menu-item", has_text="Только архив").click()
    page.wait_for_function("() => location.hash.includes('archived=only')", timeout=3000)
    ids = page.evaluate("() => [...document.querySelectorAll('tr.nt-row')].map(r => r.dataset.taskId)")
    assert sorted(ids) == sorted(archived)
    assert all("is-archived" in (row(page, i).get_attribute("class") or "") for i in ids)
    # search box narrows too; «Сбросить» clears everything
    page.locator(".filter-pills .pill--reset").click()
    page.wait_for_selector(".filter-pills", state="detached", timeout=3000)
    assert "archived=" not in page.url


# ─── review fixes (wave 2): CAS base, offline create, render cost, Notion fidelity, phones ──────────

WARNING_LIGHT = "rgb(217, 115, 13)"   # --warning
DANGER_LIGHT = "rgb(224, 62, 62)"     # --danger


def rect(page, selector: str) -> dict:
    return js(page, """(s) => { const r = document.querySelector(s).getBoundingClientRect();
        return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; }""", selector)


def test_table_editor_keeps_the_value_it_opened_with_and_opens_over_the_cell(server, user):
    aida = user("Аида")
    api = server.api("Андрей")
    t = api.first_task()
    tid = t["id"]
    page = open_app(aida)
    # Notion: the property editor opens OVER the cell (its top-left = the cell's), at least as wide
    cell(page, tid, "status").click()
    page.wait_for_selector(".editor .menu-item", timeout=3000)
    wait_js(page, "document.getAnimations().every(a => a.playState !== 'running')", timeout=3000)  # the pop-in animation
    ed, c = rect(page, ".popover.editor"), rect(page, f'tr.nt-row[data-task-id="{tid}"] [data-field="status"]')
    assert abs(ed["left"] - c["left"]) <= 2 and abs(ed["top"] - c["top"]) <= 2, (ed, c)
    assert ed["width"] >= c["width"] - 1
    placeholder = page.locator(".editor-input input").get_attribute("placeholder")
    assert placeholder in ("Найти или создать…", "Найти…")
    page.keyboard.press("Escape")
    page.wait_for_selector(".editor", state="detached", timeout=3000)

    # the title editor is open while Андрей changes the title: committing must NOT overwrite him silently
    cell(page, tid, "title").click()
    ta = page.locator(".popover.editor textarea")
    ta.wait_for()
    api.update(tid, "title", "Андрей поменял заголовок")
    page.wait_for_function("(id) => [...document.querySelectorAll('tr.nt-row')].some(r => r.dataset.taskId === id && r.textContent.includes('Андрей поменял'))",
                           arg=tid, timeout=5000)
    ta.press("End")
    ta.type(" (правка Аиды)")
    ta.press("Enter")
    page.wait_for_selector(".conflict-dialog", timeout=5000)
    assert api.task(tid)["title"] == "Андрей поменял заголовок"
    page.get_by_role("button", name="Оставить их").click()
    page.wait_for_selector(".conflict-dialog", state="detached", timeout=3000)
    assert api.task(tid)["title"] == "Андрей поменял заголовок"


def test_task_created_offline_keeps_its_typed_title_across_a_reload(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    before = {t["id"] for t in api.tasks(archived=True)}
    page = open_app(aida)
    js(page, "async () => { await navigator.serviceWorker.ready; return true; }")
    aida.context.set_offline(True)
    page.wait_for_selector('.conn-status[data-conn="offline"]', timeout=10000)
    page.locator(".db-toolbar .btn-new-main").click()
    page.wait_for_selector(".peek textarea.peek-title", timeout=5000)
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.peek textarea.peek-title')", timeout=3000)
    page.keyboard.type("Название, набранное офлайн")
    page.keyboard.press("Enter")
    page.locator('.peek .prop-row[data-field="status"] .prop-value').click()
    page.locator(".popover.editor .menu-item", has_text="Review").first.click()
    queued = js(page, "JSON.parse(localStorage.getItem('kch_outbox') || '[]')")
    assert len(queued) == 1 and queued[0]["type"] == "task.create", queued
    assert (queued[0]["data"]["title"], queued[0]["data"]["status"]) == ("Название, набранное офлайн", "Review")
    page.reload(wait_until="load")                       # the service worker serves the shell offline
    time.sleep(1.0)
    aida.context.set_offline(False)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=40000)
    page.wait_for_function("() => !JSON.parse(localStorage.getItem('kch_outbox') || '[]').length", timeout=20000)
    created = [t for t in api.tasks(archived=True) if t["id"] not in before]
    assert len(created) == 1, created
    assert (created[0]["title"], created[0]["status"]) == ("Название, набранное офлайн", "Review")


RENDER_COUNTER = """async () => {
  const m = await import(new URL('vendor/preact.module.js', document.baseURI));
  window.__renders = {};
  if (!window.__counting) {
    window.__counting = true;
    const prev = m.options.diffed;
    m.options.diffed = (v) => {
      const t = v.type;
      if (typeof t === 'function') { const n = t.displayName || t.name; window.__renders[n] = (window.__renders[n] || 0) + 1; }
      if (prev) prev(v);
    };
  }
  return true;
}"""


def test_an_edit_rerenders_one_row_not_the_whole_app(server, user):
    """Review perf finding: every event re-rendered the whole App (~0.85 s per edit with 2000 tasks)."""
    aida = user("Аида")
    api = server.api("Андрей")
    t = api.first_task()
    tid = t["id"]
    page = open_app(aida)
    rows = page.locator("tr.nt-row").count()
    assert rows > 20
    js(page, RENDER_COUNTER)
    new_status = other(api.dict_values("status"), t["status"])
    api.update(tid, "status", new_status)                               # a remote edit (SSE tx)
    page.wait_for_function("([id, v]) => document.querySelector(`tr.nt-row[data-task-id=\"${id}\"] [data-field=\"status\"]`).textContent.includes(v)",
                           arg=[tid, new_status], timeout=5000)
    time.sleep(0.6)
    r = js(page, "window.__renders")
    assert r.get("App", 0) == 0, r
    assert r.get("Sidebar", 0) <= 2, r
    assert 1 <= r.get("EditableCellImpl", 0) <= 14, r                  # one row's cells, not rows × columns
    assert r.get("TaskRow", 0) <= 2, r
    # a local edit: queue + ack + echo — still no App render
    js(page, RENDER_COUNTER)
    js(page, "async (id) => { const a = await import(new URL('js/core/actions.js', document.baseURI)); await a.updateTask(id, {progress: 'рендер-тест'}); return true; }", tid)
    time.sleep(0.6)
    r = js(page, "window.__renders")
    assert r.get("App", 0) == 0, r
    assert r.get("EditableCellImpl", 0) <= 21, r


def test_notion_fidelity_emoji_database_bleed_warnings_and_open_chip(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    t = api.first_task()
    warned = api.create(title="Дедлайн раньше конца", end_date="2030-10-10", deadline="2030-10-05")
    page = open_app(aida)
    # emoji glyphs get an OPAQUE color (Chromium paints emoji with the alpha of `color`)
    emoji = ".sidebar [data-nav='people'] .emoji"
    assert js(page, "(s) => getComputedStyle(document.querySelector(s)).color", emoji) == "rgb(55, 53, 47)"
    js(page, "document.documentElement.setAttribute('data-theme', 'dark') || true")
    assert js(page, "(s) => getComputedStyle(document.querySelector(s)).color", emoji) == "rgb(212, 212, 212)"
    js(page, "document.documentElement.setAttribute('data-theme', 'light') || true")
    # the table bleeds to the frame: the scroller spans the whole main column, the first column lines up
    # with the page title
    ms = js(page, "(() => { const m = document.querySelector('.main-scroll'); const r = m.getBoundingClientRect(); return {left: r.left + m.clientLeft, right: r.left + m.clientLeft + m.clientWidth}; })()")
    sc = rect(page, ".db .nt-scroll")
    assert abs(sc["left"] - ms["left"]) <= 1 and abs(sc["right"] - ms["right"]) <= 1, (sc, ms)
    th = rect(page, ".nt-table thead th:first-child")
    title = rect(page, ".page-title")
    assert abs(th["left"] - title["left"]) <= 4, (th, title)
    assert js(page, "getComputedStyle(document.querySelector('.db-head')).boxShadow") == "none"   # no doubled rule
    # «⤢ ОТКРЫТЬ» only while hovering the TITLE cell
    cell(page, tid := t["id"], "status").hover()
    time.sleep(0.25)
    assert js(page, "(id) => getComputedStyle(document.querySelector(`tr.nt-row[data-task-id=\"${id}\"] .open-chip`)).opacity", tid) == "0"
    cell(page, tid, "title").hover()
    time.sleep(0.25)
    assert js(page, "(id) => getComputedStyle(document.querySelector(`tr.nt-row[data-task-id=\"${id}\"] .open-chip`)).opacity", tid) == "1"
    # a soft data-quality warning is not the overdue red: ⚠ in --warning, dotted underline
    wc = f'tr.nt-row[data-task-id="{warned["id"]}"] [data-field="deadline"]'
    page.locator(wc).scroll_into_view_if_needed()
    assert "is-warn" in (page.locator(wc).get_attribute("class") or "")
    assert js(page, "(s) => getComputedStyle(document.querySelector(s + ' .warn-mark')).color", wc) == WARNING_LIGHT
    assert js(page, "(s) => getComputedStyle(document.querySelector(s + ' .date')).color", wc) != DANGER_LIGHT
    assert page.locator(wc).get_attribute("title") == "Дедлайн раньше конца"
    snap(page, "shell-review-backlog")
    # person page (normal width): the linked view still bleeds to the right edge of the frame
    open_app(aida, person_path("Аида"))
    sc = rect(page, ".db .nt-scroll")
    ms = js(page, "(() => { const m = document.querySelector('.main-scroll'); const r = m.getBoundingClientRect(); return {left: r.left + m.clientLeft, right: r.left + m.clientLeft + m.clientWidth}; })()")
    assert abs(sc["right"] - ms["right"]) <= 1, (sc, ms)
    assert abs(rect(page, ".nt-table thead th:first-child")["left"] - rect(page, ".page-title")["left"]) <= 4
    # the era emoji of the cover / page icon is opaque as well
    assert js(page, "getComputedStyle(document.querySelector('.page-icon')).color") == "rgb(55, 53, 47)"


def test_dark_era_page_opens_a_dark_peek_and_keeps_the_database_font(server, user):
    aida = user("Аида")
    page = open_app(aida, "#/settings", table=False)
    page.locator('[data-theme-option="light"]').click()
    page = open_app(aida, person_path("Иван"))
    tid = page.evaluate("() => document.querySelector('tr.nt-row').dataset.taskId")
    # the database rows keep the default font (the serif era font styles the page text only)
    assert "Georgia" in js(page, "getComputedStyle(document.querySelector('.page-title')).fontFamily")
    assert "Georgia" not in js(page, "getComputedStyle(document.querySelector('.nt-title-text')).fontFamily")
    open_chip(page, tid)
    page.wait_for_selector(".peek", timeout=5000)
    assert page.locator(".peek").get_attribute("data-theme") == "dark"
    assert bg(page, ".peek") == DARK_BG            # one scheme per window: page and peek are both dark
    assert bg(page, ".sidebar") == SIDEBAR_LIGHT
    page.locator('.peek .prop-row[data-field="status"] .prop-value').click()
    page.wait_for_selector(".popover.editor", timeout=3000)
    assert bg(page, ".popover.editor") == "rgb(37, 37, 37)"
    snap(page, "shell-review-dark-era-peek")


def test_full_page_task_has_one_toolbar_and_the_page_column(server, user):
    aida = user("Аида")
    tid = server.api("Аида").first_task()["id"]
    page = open_app(aida, f"#/backlog?task={tid}&full=1", table=False)
    page.wait_for_selector(".peek.peek--full", timeout=5000)
    assert page.locator(".peek .peek-header").count() == 0
    top = page.locator(".topbar")
    for name in ("Открыть в боковой панели", "Действия с задачей", "Закрыть страницу задачи"):
        assert top.get_by_role("button", name=name).count() == 1, name
    assert top.get_by_role("button", name="Меню страницы").count() == 0
    assert tid in top.locator(".breadcrumbs").inner_text()
    pad = js(page, "parseFloat(getComputedStyle(document.querySelector('.peek--full .peek-page')).paddingLeft)")
    assert pad > 80                                  # the standard page padding (≈ 96 px at 1440 px)
    snap(page, "shell-review-full-page")
    top.get_by_role("button", name="Открыть в боковой панели").click()
    page.wait_for_selector(".peek:not(.peek--full)", timeout=5000)


def test_esc_in_a_text_block_keeps_the_text(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    tid = api.first_task()["id"]
    page = open_app(aida, f"#/backlog?task={tid}")
    page.wait_for_selector(".peek", timeout=5000)
    block = page.locator('.peek textarea[data-field="comment"]')
    block.click()
    block.fill("длинный комментарий, который жалко потерять")
    page.keyboard.press("Escape")                    # Notion: leaves the block, keeps (saves) the text
    wait_api(api, tid, "comment", "длинный комментарий, который жалко потерять")
    assert page.locator(".peek").count() == 1
    page.keyboard.press("Escape")                    # the next Esc closes the peek
    page.wait_for_selector(".peek", state="detached", timeout=3000)


def test_peek_prev_next_survive_a_navigation_that_changes_filters_and_task(server, user):
    aida = user("Аида")
    page = open_app(aida, "#/backlog?status=Review")
    tid = page.evaluate("() => [...document.querySelectorAll('tr.nt-row')].map(r => r.dataset.taskId).find(Boolean)")
    other_id = server.api("Аида").tasks()[1]["id"]
    js(page, "(id) => { location.hash = '#/backlog?task=' + id; return true; }", other_id)
    page.wait_for_selector(f'.peek[data-peek="{other_id}"]', timeout=5000)
    page.wait_for_function("() => document.querySelectorAll('tr.nt-row').length > 20", timeout=5000)
    assert page.get_by_role("button", name="Следующая задача").count() == 1
    assert page.get_by_role("button", name="Предыдущая задача").count() == 1
    assert tid


def test_phone_touch_targets_bottom_sheets_and_quick_find_cancel(server, user):
    aida = user("Аида", viewport=MOBILE, has_touch=True, is_mobile=True)
    tid = server.api("Аида").first_task()["id"]
    page = open_app(aida)
    small = js(page, """() => {
      const sel = ['.topbar-menu', '.topbar [aria-label="Меню страницы"]', '.db-toolbar .icon-btn', '.btn-new', '.crumb'];
      const out = [];
      for (const s of sel) for (const el of document.querySelectorAll(s)) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.height < 43.5 || (s !== '.crumb' && s !== '.btn-new' && r.width < 43.5))) out.push([s, Math.round(r.width), Math.round(r.height)]);
      }
      return out; }""")
    assert not small, small
    # the drawer: rows, tree toggles, collapse ≥ 44 px
    page.locator(".topbar-menu").tap()
    page.wait_for_selector(".app.is-sidebar-open", timeout=3000)
    time.sleep(0.3)
    small = js(page, """() => [...document.querySelectorAll('.sidebar .sidebar-row, .sidebar .sidebar-toggle, .sidebar .sidebar-collapse, .sidebar .workspace')]
      .map(el => [el.className, el.getBoundingClientRect().height]).filter(([, h]) => h && h < 43.5)""")
    assert not small, small
    assert page.locator(".sidebar .kbd").count() == 0            # no «Ctrl+K» hint on a phone
    page.locator(".sidebar-scrim").tap(position={"x": 370, "y": 400})
    page.wait_for_function("() => !document.querySelector('.app').classList.contains('is-sidebar-open')", timeout=3000)
    # the peek: property rows ≥ 44 px; a property editor is a bottom sheet with a scrim, no auto-focused search
    cell(page, tid, "title").tap()
    page.wait_for_selector(".peek", timeout=5000)
    heights = js(page, "[...document.querySelectorAll('.peek .prop-value')].map(e => e.getBoundingClientRect().height)")
    assert heights and min(heights) >= 43.5, heights
    page.locator('.peek .prop-row[data-field="status"] .prop-value').tap()
    page.wait_for_selector(".popover--sheet", timeout=3000)
    wait_js(page, "document.getAnimations().every(a => a.playState !== 'running')", timeout=3000)
    assert page.locator(".sheet-scrim").count() == 1
    sheet = rect(page, ".popover--sheet")
    assert abs(sheet["bottom"] - MOBILE["height"]) <= 1 and abs(sheet["width"] - MOBILE["width"]) <= 1, sheet
    assert js(page, "document.activeElement && document.activeElement.tagName") != "INPUT"
    items = js(page, "[...document.querySelectorAll('.popover--sheet .menu-item')].map(e => e.getBoundingClientRect().height)")
    assert items and min(items) >= 43.5, items
    snap(page, "shell-review-mobile-sheet")
    page.locator(".sheet-scrim").tap(position={"x": 200, "y": 60})
    page.wait_for_selector(".popover--sheet", state="detached", timeout=3000)
    assert page.locator(".peek").count() == 1                    # the tap on the scrim did not fall through
    page.locator(".peek-back").tap()
    page.wait_for_selector(".peek", state="detached", timeout=3000)
    # full-screen Quick Find has an «Отмена» button (a phone has no Esc key)
    page.locator(".bottombar-item", has_text="Поиск").tap()
    page.wait_for_selector(".qf", timeout=3000)
    assert page.locator(".qf-cancel").is_visible() and not page.locator(".qf-esc").is_visible()
    page.locator(".qf-cancel").tap()
    page.wait_for_selector(".qf", state="detached", timeout=3000)
    # the connection line is visible on a phone too (the sidebar is off-canvas): a live region with a button
    aida.context.set_offline(True)
    page.wait_for_selector(".topbar .conn-status", timeout=10000)
    assert page.locator(".topbar .conn-status").is_visible()
    assert "Офлайн" in page.locator(".topbar .conn-status").inner_text()
    assert page.locator(".topbar .conn-status").get_attribute("role") == "status"
    assert page.locator(".topbar .conn-status button.conn-status-btn").get_attribute("role") is None
    aida.context.set_offline(False)
    page.wait_for_selector(".topbar .conn-status", state="detached", timeout=20000)
    assert no_horizontal_scroll(page)
