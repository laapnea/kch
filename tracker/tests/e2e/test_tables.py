"""Browser tests of the table view («Таблица» = Бэклог), the «Люди» gallery and the person pages
(views/backlog.js, people.js, person.js, table-helpers.js; css/views/table.css, person.css).

Team requirements #1 (table for everyone) and #2 (drill into your own tasks; backlog and personal pages are
INTERDEPENDENT — proven here with two browser contexts editing the same tasks from both sides).

Run:  python -m pytest -q -m e2e tests/e2e/test_tables.py
Screenshots (desktop 1440×900 + phone 390×844, light / dark / era pages) go to $KCH_E2E_SHOTS as tables-*.png.
"""

from __future__ import annotations

import datetime as dt
import json
import time
import uuid
from urllib.parse import quote

import pytest

from .helpers import DESKTOP, MOBILE, js_function, no_horizontal_scroll, shot, wait_js

pytestmark = pytest.mark.e2e
E2E_PORTS = range(18110, 18120)

TIMEOUT = 20000


# ─── helpers ─────────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def person_path(name: str) -> str:
    return "#/people/" + quote(name)


def open_app(u, hash_: str = "#/backlog", *, rows: bool = True, theme: str | None = None):
    if theme:
        u.context.add_init_script(f"localStorage.setItem('kch_ui', JSON.stringify({{theme: '{theme}', themeChosen: true}}))")
    page = u.goto(hash_)
    page.wait_for_selector(".app .main", timeout=TIMEOUT)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=TIMEOUT)
    page.wait_for_selector(".app[data-views-ready]", timeout=TIMEOUT)
    if rows:
        page.wait_for_selector(".kt-table tr.nt-row", timeout=TIMEOUT)
    return page


def row(page, task_id: str):
    return page.locator(f'.kt-table tr.nt-row[data-task-id="{task_id}"]')


def cell(page, task_id: str, field: str):
    return row(page, task_id).locator(f'[data-field="{field}"]')


def row_ids(page) -> list[str]:
    return js(page, "() => [...document.querySelectorAll('.kt-table tr.nt-row')].map(r => r.dataset.taskId)")


def wait_api(api, task_id: str, field: str, value, timeout: float = 15.0):
    deadline = time.monotonic() + timeout
    cur = None
    while time.monotonic() < deadline:
        cur = api.task(task_id)[field]
        if cur == value:
            return cur
        time.sleep(0.1)
    raise AssertionError(f"{task_id}.{field}: expected {value!r}, got {cur!r}")


def wait_task(api, title: str, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for t in api.tasks(archived=True):
            if t["title"] == title:
                return t
        time.sleep(0.1)
    raise AssertionError(f"task {title!r} was not created")


def settle(page, s: float = 0.35):
    time.sleep(s)
    wait_js(page, "document.getAnimations().every(a => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)", timeout=5000)


def today_iso() -> str:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).date().isoformat()   # Europe/Moscow (browser TZ)


def finals(api) -> set[str]:
    return {d["value"] for d in api.bootstrap()["dicts"]["status"] if d.get("final")}


def open_column_menu(page, field: str):
    page.locator(f'.kt-table thead th[data-field="{field}"] .kt-th-btn').click()
    page.wait_for_selector(".kt-col-menu", timeout=5000)


def open_view_options(page):
    page.locator('.db-toolbar [aria-label="Настройки представления"]').click()
    page.wait_for_selector(".kt-view-menu", timeout=5000)


def view_menu_item(page, text: str):
    return page.locator(".kt-view-menu .menu-item", has_text=text).first


# ─── the table ───────────────────────────────────────────────────────────────

def test_columns_in_sheet_order_title_sticky_when_colours_and_warnings(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    today = today_iso()
    past = (dt.date.fromisoformat(today) - dt.timedelta(days=5)).isoformat()
    soon = (dt.date.fromisoformat(today) + dt.timedelta(days=2)).isoformat()
    overdue = api.create(title="Просроченная для проверки цвета", deadline=past, status="In Progress")
    due_soon = api.create(title="Скоро дедлайн", deadline=soon, status="Backlog")
    warned = api.create(title="Конец раньше начала", start_date="2030-10-10", end_date="2030-10-01")
    page = open_app(aida)

    heads = js(page, "() => [...document.querySelectorAll('.kt-table thead th')].map(th => th.textContent.trim())")
    assert heads == ["Задача", "Стрим", "Jira", "Тип", "Статус", "Ответственный", "Приоритет", "Начало", "Конец",
                     "Дедлайн", "Когда", "Зависит от", "Прогресс", "Комментарий", "Архив"], heads
    assert js(page, "() => [...document.querySelectorAll('.kt-table thead th')].every(th => th.querySelector('svg.ui-icon'))")
    # «Задача» first + sticky, the ID is a muted prefix
    first = api.first_task()
    assert js(page, "() => getComputedStyle(document.querySelector('.kt-table tbody tr.nt-row > td')).position") == "sticky"
    assert cell(page, first["id"], "title").locator(".nt-id").inner_text() == first["id"]
    # «Когда»: red overdue / orange ≤ 3 days (sheet CF), soft warning tint for end < start
    for t, cls in ((overdue, "when--overdue"), (due_soon, "when--soon")):
        c = cell(page, t["id"], "when")
        c.scroll_into_view_if_needed()
        assert cls in c.locator(".when").get_attribute("class")
    red = js(page, "(id) => getComputedStyle(document.querySelector(`tr[data-task-id=\"${id}\"] [data-field=when] .when`)).color", overdue["id"])
    assert red == "rgb(224, 62, 62)", red
    wc = cell(page, warned["id"], "when")
    wc.scroll_into_view_if_needed()
    assert "is-warn" in wc.get_attribute("class")
    assert wc.get_attribute("title") == "Конец раньше начала"
    assert "is-warn" in cell(page, warned["id"], "end_date").get_attribute("class")
    tint = js(page, "(id) => getComputedStyle(document.querySelector(`tr[data-task-id=\"${id}\"] [data-field=end_date]`)).backgroundColor", warned["id"])
    assert tint not in ("rgb(255, 255, 255)", "rgba(0, 0, 0, 0)"), tint
    # one line per row (equal heights — Notion, and the windowing relies on it)
    heights = js(page, "() => [...document.querySelectorAll('.kt-table tr.nt-row')].map(r => Math.round(r.getBoundingClientRect().height))")
    assert len(set(heights)) == 1, sorted(set(heights))


def test_header_menu_sort_hide_filter_and_view_options(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_app(aida)

    # header click → «По убыванию»: URL ?sort=-deadline, aria-sort, rows ordered like the model (nulls last, ties by rank)
    open_column_menu(page, "deadline")
    page.locator(".kt-col-menu .menu-item", has_text="По убыванию").click()
    page.wait_for_function("() => location.hash.includes('sort=-deadline')", timeout=5000)
    assert page.locator('.kt-table thead th[data-field="deadline"]').get_attribute("aria-sort") == "descending"
    tasks = sorted(api.tasks(), key=lambda t: t["rank"])
    dated = sorted([t for t in tasks if t["deadline"]], key=lambda t: (t["deadline"], -t["rank"]), reverse=True)
    expected = [t["id"] for t in dated] + [t["id"] for t in tasks if not t["deadline"]]
    page.wait_for_function("(id) => document.querySelector('.kt-table tr.nt-row').dataset.taskId === id", arg=expected[0], timeout=5000)
    assert row_ids(page)[:12] == expected[:12]
    # the same menu removes the sort
    open_column_menu(page, "deadline")
    page.locator(".kt-col-menu .menu-item", has_text="Убрать сортировку").click()
    page.wait_for_function("() => !location.hash.includes('sort=')", timeout=5000)

    # «Скрыть в представлении» hides a column; persisted per table in localStorage; «···» → Свойства shows it again
    open_column_menu(page, "jira")
    page.locator(".kt-col-menu .menu-item", has_text="Скрыть").click()
    page.wait_for_selector('.kt-table thead th[data-field="jira"]', state="detached", timeout=5000)
    assert page.locator('.kt-table tbody [data-field="jira"]').count() == 0
    stored = json.loads(js(page, "() => localStorage.getItem('kch_table_views')"))
    assert "jira" in stored["backlog"]["hidden"]
    page.reload()
    page.wait_for_selector(".kt-table tr.nt-row", timeout=TIMEOUT)
    assert page.locator('.kt-table thead th[data-field="jira"]').count() == 0
    open_view_options(page)
    assert "14 из 15" in view_menu_item(page, "Свойства").inner_text()
    view_menu_item(page, "Свойства").click()
    toggle = page.locator('.kt-view-menu .menu-item[role="menuitemcheckbox"]', has_text="Jira")
    assert toggle.get_attribute("aria-checked") == "false"
    toggle.click()
    page.wait_for_selector('.kt-table thead th[data-field="jira"]', timeout=5000)
    assert toggle.get_attribute("aria-checked") == "true"
    assert page.locator('.kt-view-menu .menu-item[role="menuitemcheckbox"]', has_text="Задача").get_attribute("aria-disabled") == "true"
    page.keyboard.press("Escape")
    page.wait_for_selector(".kt-view-menu", state="detached", timeout=5000)

    # «Фильтр» from a column header opens the property's option list
    open_column_menu(page, "status")
    page.locator(".kt-col-menu .menu-item", has_text="Фильтр").click()
    page.wait_for_selector(".filter-menu", timeout=5000)
    page.locator(".filter-menu .menu-item", has_text="Review").first.click()
    page.keyboard.press("Escape")
    page.wait_for_function("() => location.hash.includes('status=Review')", timeout=5000)
    statuses = js(page, "() => [...document.querySelectorAll('.kt-table tr.nt-row [data-field=\"status\"]')].map(c => c.textContent.trim())")
    assert statuses and set(statuses) == {"Review"}

    # «Скачать Excel» downloads api/export.xlsx
    open_view_options(page)
    link = page.locator(".kt-view-menu a.menu-item", has_text="Скачать Excel")
    assert link.get_attribute("href") == "api/export.xlsx?archived=1"
    r = aida.context.request.get(server.url + "api/export.xlsx?archived=1")
    assert r.status == 200 and "spreadsheetml" in r.headers["content-type"]
    page.keyboard.press("Escape")


def test_grouping_collapsible_groups_footer_count_archive_hint_and_calc(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_app(aida)
    live = api.tasks()
    archived = [t for t in api.tasks(archived=True) if t["archived"]]
    assert archived

    # footer «Количество N · скрыто в архиве: M»
    assert page.locator(".kt-count").inner_text() == str(len(live))
    hint = page.locator("button.kt-arch-hint")
    assert hint.inner_text() == f"скрыто в архиве: {len(archived)}"

    # «···» → Группировка → Статус: Notion groups (toggle + tag + count), in dictionary order, NONE last
    open_view_options(page)
    view_menu_item(page, "Группировка").click()
    page.locator(".kt-view-menu .menu-item", has_text="Статус").click()
    page.wait_for_selector(".kt-table tr.nt-group", timeout=5000)
    groups = js(page, "() => [...document.querySelectorAll('.kt-table tr.nt-group')].map(g => [g.dataset.group, +g.querySelector('.nt-group-count').textContent])")
    counts: dict[str, int] = {}
    for t in live:
        k = t["status"] or "__none__"
        counts[k] = counts.get(k, 0) + 1
    assert dict(groups) == counts, (groups, counts)
    order = [d["value"] for d in api.bootstrap()["dicts"]["status"]]
    got = [g for g, _ in groups if g != "__none__"]
    assert got == [v for v in order if v in counts], got
    if "__none__" in counts:
        assert groups[-1][0] == "__none__"
        assert "Без статуса" in page.locator('.kt-table tr.nt-group[data-group="__none__"]').inner_text()
    # collapse «Backlog»: its rows disappear, state persists over a reload
    backlog_ids = [t["id"] for t in live if t["status"] == "Backlog"]
    page.locator('.kt-table tr.nt-group[data-group="Backlog"] .nt-group-toggle').click()
    page.wait_for_selector('.kt-table tr.nt-group.is-collapsed[data-group="Backlog"]', timeout=5000)
    assert not set(backlog_ids) & set(row_ids(page))
    page.reload()
    page.wait_for_selector('.kt-table tr.nt-group.is-collapsed[data-group="Backlog"]', timeout=TIMEOUT)
    assert page.locator('.kt-table tr.nt-group[data-group="Backlog"] .nt-group-toggle').get_attribute("aria-expanded") == "false"
    page.locator('.kt-table tr.nt-group[data-group="Backlog"] .nt-group-toggle').click()
    page.wait_for_function("(id) => !!document.querySelector(`tr.nt-row[data-task-id=\"${id}\"]`)", arg=backlog_ids[0], timeout=5000)
    # «+ Новая» inside a group creates the task WITH that group's value
    page.locator('.kt-table tr.nt-group[data-group="Review"]').scroll_into_view_if_needed()
    add = page.locator(".kt-table .nt-add-row").nth([g for g, _ in groups].index("Review"))
    add.locator(".nt-add-label").click()
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.nt-add-input input')", timeout=5000)
    page.keyboard.type("Создана в группе Review")
    page.keyboard.press("Enter")
    t = wait_task(api, "Создана в группе Review")
    assert t["status"] == "Review"
    page.keyboard.press("Escape")
    # … and inside «Без статуса» WITHOUT a status (explicit null: no server-side «Backlog» default)
    if "__none__" in counts:
        page.locator('.kt-table tr.nt-group[data-group="__none__"]').scroll_into_view_if_needed()
        add = page.locator(".kt-table .nt-add-row").nth([g for g, _ in groups].index("__none__"))
        add.locator(".nt-add-label").click()
        page.wait_for_function("() => document.activeElement && document.activeElement.matches('.nt-add-input input')", timeout=5000)
        page.keyboard.type("Создана без статуса")
        page.keyboard.press("Enter")
        t = wait_task(api, "Создана без статуса")
        assert t["status"] is None and t["version"] == 1
        page.keyboard.press("Escape")
    shot(page, "tables-backlog-grouped-d-light")
    # back to no grouping
    open_view_options(page)
    view_menu_item(page, "Группировка").click()
    page.locator(".kt-view-menu .menu-item", has_text="Нет").click()
    page.wait_for_selector(".kt-table tr.nt-group", state="detached", timeout=5000)

    # «Подсчитать» under «Статус» → «Пусто»
    page.locator('.kt-table tfoot [data-field="status"] .kt-calc-btn').click()
    page.locator(".menu-item", has_text="Пусто").click()
    live = api.tasks()
    empty = sum(1 for t in live if not t["status"])
    page.wait_for_function("() => document.querySelector('.kt-table tfoot [data-field=\"status\"]').textContent.includes('Пусто')", timeout=5000)
    assert page.locator('.kt-table tfoot [data-field="status"] .kt-calc-value').inner_text() == str(empty)
    # the archive hint shows the archived rows (muted)
    hint.click()
    page.wait_for_function("() => location.hash.includes('archived=show')", timeout=5000)
    assert page.locator(".kt-count").inner_text() == str(len(api.tasks(archived=True)))
    arch = archived[0]["id"]
    row(page, arch).scroll_into_view_if_needed()
    assert "is-archived" in row(page, arch).get_attribute("class")
    assert page.locator("button.kt-arch-hint").count() == 0


def test_new_row_defaults_from_filters_edit_cells_owner_link_and_peek(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    stream = api.dict_values("stream")[0]
    page = open_app(aida, f"#/backlog?status=Review&stream={quote(stream)}", rows=False)
    page.wait_for_selector(".kt-table .nt-add-row", timeout=TIMEOUT)
    page.locator(".kt-table .nt-add-row .nt-add-label").click()
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.nt-add-input input')", timeout=5000)
    page.keyboard.type("Из строки с фильтрами")
    page.keyboard.press("Enter")
    t = wait_task(api, "Из строки с фильтрами")
    assert (t["status"], t["stream"]) == ("Review", stream)
    page.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{t["id"]}"]', timeout=10000)
    page.keyboard.press("Escape")
    # a multi-value filter can't pre-fill: the new task is hidden by the filters → a toast says so
    page = open_app(aida, "#/backlog?status=Review,Blocked", rows=False)
    page.wait_for_selector(".kt-table .nt-add-row", timeout=TIMEOUT)
    page.locator(".kt-table .nt-add-row .nt-add-label").click()
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.nt-add-input input')", timeout=5000)
    page.keyboard.type("Скрытая фильтрами")
    page.keyboard.press("Enter")
    hidden = wait_task(api, "Скрытая фильтрами")
    page.locator(".toast", has_text="скрыта фильтрами").wait_for(timeout=10000)
    page.keyboard.press("Escape")

    # filtered to nothing: the empty state is inside the table, header and «+ Новая» stay
    page = open_app(aida, "#/backlog?q=" + quote("нет-такой-задачи-xyz"), rows=False)
    page.wait_for_selector(".kt-table .kt-empty-row", timeout=TIMEOUT)
    assert "Нет задач по этим фильтрам" in page.locator(".kt-empty-row").inner_text()
    assert page.locator(".kt-table thead th").count() == 15 and page.locator(".kt-table .nt-add-row").count() == 1
    page.locator(".kt-empty-row .empty-action").click()
    page.wait_for_selector(".kt-table tr.nt-row", timeout=TIMEOUT)
    assert "q=" not in page.url

    # click a cell → the Notion popover editor; the value lands on the server
    page = open_app(aida)
    tid = api.first_task()["id"]
    cell(page, tid, "priority").click()
    page.wait_for_selector(".popover.editor .menu-item", timeout=5000)
    page.locator(".popover.editor .menu-item", has_text="3 - Низкий").first.click()
    wait_api(api, tid, "priority", "3 - Низкий")
    # the owner cell: avatar + name, the name links to the person page
    owner = api.task(tid)["owner"]
    assert cell(page, tid, "owner").locator(f'.avatar[data-person="{owner}"]').count() == 1
    # «⤢ ОТКРЫТЬ» on title hover → side peek; the row is highlighted
    cell(page, tid, "title").hover()
    row(page, tid).locator(".open-chip").click()
    page.wait_for_selector(f'.peek[data-peek="{tid}"]', timeout=5000)
    page.wait_for_selector(f'.kt-table tr.nt-row.is-selected[data-task-id="{tid}"]', timeout=5000)
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    cell(page, tid, "owner").locator(".person-chip").click()
    page.wait_for_function("(n) => decodeURIComponent(location.hash) === '#/people/' + n", arg=owner, timeout=5000)
    assert hidden


def test_live_updates_flash_and_presence_dot(server, users):
    aida, andrey = users("Аида", "Андрей")
    api = server.api("Юля")
    t = api.first_task()
    tid = t["id"]
    pa = open_app(aida)
    open_app(andrey, f"#/backlog?task={tid}")
    andrey.page.wait_for_selector(f'.peek[data-peek="{tid}"]', timeout=TIMEOUT)
    # Андрей has the task open → a presence dot in HIS era accent on Аида's row
    pa.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{tid}"][data-viewer]', timeout=TIMEOUT)
    assert row(pa, tid).get_attribute("data-viewers") == "Андрей"
    assert "Андрей" in (cell(pa, tid, "title").get_attribute("title") or "")
    dot = js(pa, "(id) => getComputedStyle(document.querySelector(`tr[data-task-id=\"${id}\"] > .nt-cell--title`), '::before').content", tid)
    assert dot == '""'
    # a teammate's edit: the value changes live and the row flashes
    new_title = "Изменено коллегой " + uuid.uuid4().hex[:6]
    api.update(tid, "title", new_title)
    pa.wait_for_function("([id, v]) => { const r = document.querySelector(`tr.nt-row[data-task-id=\"${id}\"]`); return r && r.textContent.includes(v) && r.classList.contains('is-flash'); }",
                         arg=[tid, new_title], timeout=TIMEOUT)
    andrey.page.keyboard.press("Escape")
    pa.wait_for_function("(id) => !document.querySelector(`tr.nt-row[data-task-id=\"${id}\"]`).hasAttribute('data-viewer')", arg=tid, timeout=TIMEOUT)


# ─── interdependence: backlog ↔ person page ──────────────────────────────────

def test_backlog_and_person_page_are_interdependent(server, users):
    andrey, aida = users("Андрей", "Аида")
    api = server.api("Андрей")
    mine = [t for t in sorted(api.tasks(), key=lambda t: t["rank"]) if t["owner"] == "Аида"]
    assert len(mine) >= 2
    t1, t2 = mine[0]["id"], mine[1]["id"]
    pb = open_app(andrey, "#/backlog")
    pp = open_app(aida, person_path("Аида"))
    assert set(row_ids(pp)) == {t["id"] for t in mine}
    assert pp.locator('.kt-table thead th[data-field="owner"]').count() == 0      # owner is locked on the page

    # backlog → person page (Андрей edits in the table, Аида sees it on her page)
    cell(pb, t1, "status").click()
    pb.wait_for_selector(".popover.editor .menu-item", timeout=5000)
    target = "Blocked" if api.task(t1)["status"] != "Blocked" else "Review"
    pb.locator(".popover.editor .menu-item", has_text=target).first.click()
    pp.wait_for_function("([id, v]) => document.querySelector(`tr.nt-row[data-task-id=\"${id}\"] [data-field=status]`).textContent.includes(v)",
                         arg=[t1, target], timeout=TIMEOUT)

    # person page → backlog (Аида edits her title inline, Андрей sees it in the backlog)
    cell(pp, t2, "title").locator(".nt-title-text").click()
    pp.wait_for_selector(".popover.editor textarea", timeout=5000)
    pp.keyboard.press("Control+a")
    pp.keyboard.type("Правка со страницы Аиды")
    pp.keyboard.press("Enter")
    pb.wait_for_function("(id) => document.querySelector(`tr.nt-row[data-task-id=\"${id}\"] [data-field=title]`).textContent.includes('Правка со страницы Аиды')",
                         arg=t2, timeout=TIMEOUT)

    # create on the person page → appears in the backlog with owner = Аида
    pp.locator(".kt-table .nt-add-row .nt-add-label").click()
    pp.wait_for_function("() => document.activeElement && document.activeElement.matches('.nt-add-input input')", timeout=5000)
    pp.keyboard.type("Создана на личной странице")
    pp.keyboard.press("Enter")
    new = wait_task(api, "Создана на личной странице")
    assert new["owner"] == "Аида"
    pb.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{new["id"]}"]', timeout=TIMEOUT)
    assert "Аида" in cell(pb, new["id"], "owner").inner_text()
    pp.keyboard.press("Escape")

    # reassign in the backlog → the task leaves Аида's page
    cell(pb, t2, "owner").click()
    pb.wait_for_selector(".popover.editor .menu-item", timeout=5000)
    pb.keyboard.type("Юля")
    pb.keyboard.press("Enter")
    pp.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{t2}"]', state="detached", timeout=TIMEOUT)

    # archive on the person page → gone there; in the backlog gone too, and shown as archived with the archive
    pp.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{new["id"]}"]', timeout=TIMEOUT)
    cell(pp, new["id"], "archived").click()
    pp.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{new["id"]}"]', state="detached", timeout=TIMEOUT)
    wait_api(api, new["id"], "archived", True)
    pb.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{new["id"]}"]', state="detached", timeout=TIMEOUT)
    pb.locator("button.kt-arch-hint").click()
    pb.wait_for_selector(f'.kt-table tr.nt-row.is-archived[data-task-id="{new["id"]}"]', timeout=TIMEOUT)
    assert cell(pb, new["id"], "archived").locator(".checkbox.is-checked").count() == 1


# ─── person page ─────────────────────────────────────────────────────────────

def test_person_page_era_scope_kpis_and_linked_views(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    boot = api.bootstrap()
    today = dt.date.fromisoformat(today_iso())
    fin = finals(api)
    page = open_app(aida, person_path("Иван"))
    # the WHOLE page in Иван's era scope (reputation → dark), cover, emoji, title, era line
    root = page.locator(".kt-person")
    assert root.get_attribute("data-era") == "reputation" and root.get_attribute("data-theme") == "dark"
    assert page.locator(".kt-person .page-cover").count() == 1
    assert page.locator(".kt-person .page-icon").inner_text().strip() == "🐍"
    assert page.locator(".kt-person .page-title").inner_text().strip() == "Иван"
    assert page.locator(".kt-person .page-desc").inner_text().startswith("Эра: reputation (2017) · ")
    assert page.locator(".page-cover-btn", has_text="Сменить обложку").count() == 0     # not my page

    # KPIs = the same semantics as stats.js, computed independently from the API
    ivan = [t for t in boot["tasks"] if t["owner"] == "Иван"]
    live = [t for t in ivan if not t["archived"]]
    week_start = today - dt.timedelta(days=today.weekday())

    def dl(t):
        return dt.date.fromisoformat(t["deadline"]) if t["deadline"] else None
    expect = {
        "active": sum(1 for t in live if t["status"] not in fin),
        "progress": sum(1 for t in live if t["status"] == "In Progress"),
        "overdue": sum(1 for t in live if t["status"] not in fin and dl(t) and dl(t) < today),
        "week": sum(1 for t in live if t["status"] not in fin and dl(t) and today <= dl(t) <= today + dt.timedelta(days=7)),
        "closed": sum(1 for t in live if t["status"] in fin and t["closed_at"]
                      and week_start <= (dt.datetime.fromisoformat(t["closed_at"].replace("Z", "+00:00")).astimezone(dt.timezone(dt.timedelta(hours=3))).date()) <= today),
    }
    got = {k: int(page.locator(f'.kt-kpis [data-kpi="{k}"] .kpi-value').inner_text()) for k in expect}
    assert got == expect, (got, expect)
    # the linked view: only Иван's non-archived tasks, no owner column
    assert set(row_ids(page)) == {t["id"] for t in live}
    assert page.locator(".db-title", has_text="Ответственный: Иван").count() == 1
    shot(page, "tables-person-reputation-d-dark")
    # «Просрочено» filters the linked view
    page.locator('.kt-kpis [data-kpi="overdue"]').click()
    page.wait_for_function("() => location.hash.includes('overdue=1')", timeout=5000)
    if expect["overdue"]:
        page.wait_for_function("(n) => document.querySelectorAll('.kt-table tr.nt-row').length === n", arg=expect["overdue"], timeout=5000)
    page.locator(".filter-pills .pill--reset").click()
    page.wait_for_function("() => !location.hash.includes('overdue')", timeout=5000)
    # «Закрыто за неделю» filters the linked view to exactly those tasks (UX review: card ≠ drill-down)
    page.locator('.kt-kpis [data-kpi="closed"]').click()
    page.wait_for_function("() => location.hash.includes('closedWeek=1')", timeout=5000)
    page.wait_for_function("(n) => document.querySelectorAll('.kt-table tr.nt-row').length === n", arg=expect["closed"], timeout=5000)
    page.locator(".filter-pills .pill--reset").click()
    page.wait_for_function("() => !location.hash.includes('closedWeek')", timeout=5000)

    # view tabs switch the linked view in place (?view=…): board / timeline embedded or linked with owner=Иван
    for tab, kind, route in (("Доска", "board", "kanban"), ("Хронология", "timeline", "gantt")):
        page.locator(f'.kt-person .view-tab[data-view="{kind}"]').click()
        page.wait_for_function("(k) => location.hash.includes('view=' + k)", arg=kind, timeout=5000)
        page.wait_for_selector(f'[data-embed="{kind}"]', timeout=10000)
        link = page.locator(f'.kt-embed-link[data-embed="{kind}"] a.empty-action')
        if link.count():
            assert link.get_attribute("href") == f"#/{route}?owner=" + quote("Иван")
        assert page.locator(".kt-person .view-tab.is-active").inner_text().strip() == tab
    page.locator('.kt-person .view-tab[data-view="table"]').click()
    page.wait_for_selector(".kt-table tr.nt-row", timeout=5000)

    # my own page: «Сменить обложку» (EraPicker) and «Эра: …» on the cover
    page = open_app(aida, "#/me")
    assert page.locator(".kt-person").get_attribute("data-era") == "lover"
    assert page.locator(".page-cover-btn", has_text="Сменить обложку").count() == 1
    page.locator(".page-cover").hover()
    page.locator(".page-cover-btn", has_text="Сменить обложку").click()
    page.wait_for_selector(".cover-option", timeout=5000)
    page.keyboard.press("Escape")


def test_people_gallery_cards_in_their_era(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    boot = api.bootstrap()
    page = open_app(aida, "#/people", rows=False)
    page.wait_for_selector(".kt-person-card", timeout=TIMEOUT)
    active = [p for p in boot["dicts"]["person"] if p["active"]]
    cards = page.locator(".kt-person-card")
    assert cards.count() == len(active)
    assert cards.first.get_attribute("data-person") == "Аида"                 # me first
    assert "(вы)" in cards.first.inner_text()
    eras = js(page, """async () => {
      const e = await import(new URL('js/core/eras.js', document.baseURI));
      const n = await import(new URL('js/core/notion.js', document.baseURI));
      const r = await fetch('api/bootstrap').then(x => x.json());
      return Object.fromEntries(r.dicts.person.filter(p => p.active).map(p => [p.value, [e.eraFor(p, r.dicts), n.eraStyle(e.eraFor(p, r.dicts)).icon]]));
    }""")
    fin = finals(api)
    today = dt.date.fromisoformat(today_iso())
    for p in active:
        name = p["value"]
        card = page.locator(f'.kt-person-card[data-person="{name}"]')
        era, icon = eras[name]
        assert card.get_attribute("data-era") == era, name
        assert (card.get_attribute("data-theme") == "dark") == (era in ("reputation", "midnights")), name
        assert card.locator(".gallery-card-icon").inner_text().strip() == icon
        live = [t for t in boot["tasks"] if t["owner"] == name and not t["archived"]]
        open_ = [t for t in live if t["status"] not in fin]
        dls = [dt.date.fromisoformat(t["deadline"]) for t in open_ if t["deadline"]]
        want = {"active": len(open_), "overdue": sum(1 for d in dls if d < today),
                "week": sum(1 for d in dls if today <= d <= today + dt.timedelta(days=7))}
        got = {k: int(card.locator(f'[data-count="{k}"] b').inner_text()) for k in want}
        assert got == want, (name, got, want)
    # the cover strip paints the era cover; I am online
    assert "gradient" in js(page, "() => getComputedStyle(document.querySelector('.kt-person-card[data-person=\"Аида\"] .gallery-card-cover')).backgroundImage")
    page.wait_for_selector('.kt-person-card[data-person="Аида"] .kt-online', timeout=TIMEOUT)
    page.locator('.kt-person-card[data-person="Андрей"]').click()
    page.wait_for_function("() => decodeURIComponent(location.hash) === '#/people/Андрей'", timeout=5000)
    page.wait_for_selector('.kt-person[data-era="midnights"]', timeout=TIMEOUT)


# ─── phones ──────────────────────────────────────────────────────────────────

def test_mobile_list_tap_opens_peek_and_no_horizontal_scroll(server, user):
    aida = user("Аида", viewport=MOBILE, has_touch=True, is_mobile=True)
    api = server.api("Аида")
    tid = api.first_task()["id"]
    page = open_app(aida)
    assert page.locator(".kt-mtable").count() == 1
    assert page.locator(".kt-table thead").count() == 0
    r = row(page, tid)
    assert r.locator(".kt-m-title").inner_text() == api.task(tid)["title"]
    assert r.locator(".kt-m-meta .tag--status").count() == (1 if api.task(tid)["status"] else 0)
    assert no_horizontal_scroll(page)
    h = js(page, "() => [...document.querySelectorAll('.kt-table tr.nt-row')].map(r => Math.round(r.getBoundingClientRect().height))")
    assert len(set(h)) == 1 and h[0] >= 44, set(h)
    shot(page, "tables-backlog-m-light")
    cell(page, tid, "title").tap()
    page.wait_for_selector(f'.peek[data-peek="{tid}"]', timeout=5000)
    page.locator(".peek-back").tap()
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    for h_ in ("#/people", person_path("Аида"), person_path("Андрей")):
        page = open_app(aida, h_, rows=h_ != "#/people")
        assert no_horizontal_scroll(page), h_


# ─── 600 tasks: rows are windowed ────────────────────────────────────────────

def seed(api, n: int, **data) -> None:
    statuses = ["Backlog", "In Progress", "Review", "Blocked", "Done"]
    for i in range(n):
        api.command("task.create", data={"title": f"Массовая задача №{i:04d}", "status": statuses[i % 5],
                                         "owner": "Аида" if i % 3 == 0 else "Иван", **data})


def test_many_tasks_are_windowed_and_stay_editable(server, user):
    api = server.api("Андрей")
    seed(api, 600)
    total = len(api.tasks())
    aida = user("Аида")
    page = open_app(aida)
    assert page.locator(".kt-scroll[data-windowed]").count() == 1
    assert page.locator(".kt-count").inner_text() == str(total)
    n = page.locator(".kt-table tr.nt-row").count()
    assert 10 < n < 120, n
    assert js(page, "() => document.querySelector('.kt-table').getBoundingClientRect().height") > total * 30
    # scroll to the very bottom: the last rows are rendered, the first ones are not
    last = sorted(api.tasks(), key=lambda t: t["rank"])[-1]["id"]
    js(page, "() => { const s = document.querySelector('.kt-scroll'); s.scrollTop = s.scrollHeight; return 1; }")
    page.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{last}"]', timeout=5000)
    assert page.locator(".kt-table tr.nt-row").count() < 120
    assert page.locator(".kt-table .nt-add-row").is_visible()
    # a cell deep in the list is editable (popover over the cell, commit reaches the server)
    cell(page, last, "status").click()
    page.wait_for_selector(".popover.editor .menu-item", timeout=5000)
    page.locator(".popover.editor .menu-item", has_text="Review").first.click()
    wait_api(api, last, "status", "Review")
    # the peek's ‹ › walk the whole list; the row of the open task is scrolled into view
    js(page, "() => { document.querySelector('.kt-scroll').scrollTop = 0; return 1; }")
    first = sorted(api.tasks(), key=lambda t: t["rank"])[0]["id"]
    page.wait_for_selector(f'.kt-table tr.nt-row[data-task-id="{first}"]', timeout=5000)
    ids = [t["id"] for t in sorted(api.tasks(), key=lambda t: t["rank"])]
    target = ids[300]
    js(page, "(id) => { location.hash = '#/backlog?task=' + id; return 1; }", target)
    page.wait_for_selector(f'.peek[data-peek="{target}"]', timeout=5000)
    page.wait_for_selector(f'.kt-table tr.nt-row.is-selected[data-task-id="{target}"]', timeout=5000)
    assert js(page, """(id) => { const r = document.querySelector(`tr[data-task-id="${id}"]`).getBoundingClientRect();
        const s = document.querySelector('.kt-scroll').getBoundingClientRect(); return r.top >= s.top && r.bottom <= s.bottom; }""", target)
    page.get_by_role("button", name="Следующая задача").click()
    page.wait_for_selector(f'.peek[data-peek="{ids[301]}"]', timeout=5000)
    # grouping works on the windowed list too
    page.keyboard.press("Escape")
    open_view_options(page)
    view_menu_item(page, "Группировка").click()
    page.locator(".kt-view-menu .menu-item", has_text="Ответственный").click()
    owners = [p["value"] for p in api.bootstrap()["dicts"]["person"]]
    used = {t["owner"] for t in api.tasks()}
    first_owner = next(o for o in owners if o in used)
    page.wait_for_selector(f'.kt-table tr.nt-group[data-group="{first_owner}"]', timeout=5000)
    assert js(page, "() => document.querySelector('.kt-scroll').scrollTop") == 0
    assert page.locator(".kt-table tr.nt-row").count() < 120
    # scrolling far down reaches the later groups (windowed across group headers)
    js(page, "() => { const s = document.querySelector('.kt-scroll'); s.scrollTop = s.scrollHeight; return 1; }")
    last_owner = [o for o in owners if o in used][-1] if None not in used else "__none__"
    page.wait_for_selector(f'.kt-table tr.nt-group[data-group="{last_owner}"]', timeout=5000)


# ─── screenshots (desktop + phone, light / dark / era pages) ─────────────────

@pytest.mark.parametrize("theme", ["light", "dark"])
def test_screenshots(server, user, theme):
    api = server.api("Аида")
    api.create(title="Дедлайн раньше конца (проверка)", end_date="2030-10-10", deadline="2030-10-05", owner="Аида")
    d = user("Аида")
    page = open_app(d, "#/backlog", theme=theme)
    settle(page)
    shot(page, f"tables-backlog-d-{theme}")
    tid = api.first_task()["id"]
    cell(page, tid, "title").hover()
    settle(page, 0.2)
    shot(page, f"tables-backlog-hover-d-{theme}")
    open_column_menu(page, "status")
    settle(page)
    shot(page, f"tables-colmenu-d-{theme}")
    page.keyboard.press("Escape")
    open_view_options(page)
    view_menu_item(page, "Свойства").click()
    settle(page)
    shot(page, f"tables-viewoptions-d-{theme}")
    page.keyboard.press("Escape")
    page = open_app(d, "#/people", rows=False, theme=theme)
    settle(page)
    shot(page, f"tables-people-d-{theme}")
    for name in ("Аида", "Иван", "Катя"):
        page = open_app(d, person_path(name), theme=theme)
        settle(page)
        shot(page, f"tables-person-{name}-d-{theme}")
    m = user("Аида", viewport=MOBILE, has_touch=True, is_mobile=True)
    for h_, nm, rows in (("#/backlog", "backlog", True), ("#/people", "people", False), (person_path("Аида"), "person-Аида", True),
                         (person_path("Андрей"), "person-Андрей", True)):
        page = open_app(m, h_, rows=rows, theme=theme)
        settle(page)
        shot(page, f"tables-{nm}-m-{theme}")
    assert DESKTOP["width"] == 1440
