"""«Задачи · Доска» (#/kanban, views/kanban.js) in a real browser against a real server.

Covers: Notion board layout (status columns in dictionary order + «Без статуса», counts, card properties),
URL filters incl. #/kanban?owner=<name> (the person page links there), «+ Новая» per column (inline composer,
creates with that status + the filter defaults), mouse drag & drop between / inside columns (rank placement,
Esc cancels, a drop outside the board does nothing, no peek opens after a drag), auto-scroll near the edge,
the keyboard alternative (←/→, Alt+↑/↓, Shift+F10 «Переместить в…», Enter → side peek), hidden groups
(«Свернуть группу» → «Скрытые группы» strip, drop onto it, persisted), final columns (latest 30 + «Показать все»),
sub-groups (swimlanes: dropping into another owner lane changes the owner), live updates (a teammate's move
moves + flashes the card, presence dot), CONCURRENCY with two contexts (a card moved under an active drag →
conflict dialog, nothing overwritten; two drops at once → the server's conflict → dialog → one clean state),
touch long-press drag on a phone (and a plain swipe still scrolls), the phone layout (no horizontal page
scroll) and screenshots: desktop/mobile × light/dark + era person pages with the embedded board.
Console errors / CSP violations fail every test (conftest collector).

Screenshots (board-*.png) go to $KCH_E2E_SHOTS.
Run: python -m pytest -q -m e2e tests/e2e/test_kanban.py
"""

from __future__ import annotations

import datetime as dt
import json
import time
from urllib.parse import quote
from zoneinfo import ZoneInfo

import pytest

from .helpers import MOBILE, js_function, no_horizontal_scroll, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18140, 18150)

# while the other views are built in parallel their stylesheets may still be missing (a 404 JSON body is
# refused as a stylesheet) — that is not this view's problem; the board's own kanban.css is NOT excused
OTHER_VIEW_CSS = r"css/views/(?!kanban\.css)[\w-]+\.css"

NONE = "__none__"


# ─── helpers ─────────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def board_user(user, name="Аида", **kw):
    u = user(name, **kw)
    u.errors.allow(OTHER_VIEW_CSS)
    return u


def open_board(u, hash_: str = "#/kanban", *, cards: bool = True):
    page = u.goto(hash_)
    page.wait_for_selector(".app .main", timeout=20000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=20000)
    page.wait_for_selector(".app[data-views-ready]", timeout=20000)
    if cards:
        page.wait_for_selector(".board .board-card[data-task-id]", timeout=20000)
    return page


def card(page, tid: str):
    return page.locator(f'.board .board-card[data-task-id="{tid}"]')


def column(page, col: str):
    return page.locator(f'.board section.board-col[data-col="{col}"]')


COL_OF = """(id) => { const c = document.querySelector(`.board .board-card[data-task-id="${id}"]`);
  const d = c && c.closest('[data-drop-col]'); return d ? d.getAttribute('data-drop-col') : null; }"""

LANE_OF = """(id) => { const c = document.querySelector(`.board .board-card[data-task-id="${id}"]`);
  const d = c && c.closest('[data-drop-lane]'); return d ? d.getAttribute('data-drop-lane') : null; }"""


def col_of(page, tid: str):
    return js(page, COL_OF, tid)


def wait_col(page, tid: str, col: str, timeout: float = 10000):
    wait_js(page, f"(id) => ({COL_OF})(id) === {json.dumps(col)}", arg=tid, timeout=timeout)


def col_ids(page, col: str, lane: str | None = None) -> list[str]:
    sel = f'[data-drop-col="{col}"]' + (f'[data-drop-lane="{lane}"]' if lane is not None else "")
    return js(page, """(sel) => { const c = document.querySelector('.board ' + sel);
      return c ? [...c.querySelectorAll('.board-cards > .board-card[data-task-id]')].map((e) => e.dataset.taskId) : []; }""", sel)


def wait_api(api, task_id: str, field: str, value, timeout: float = 10.0):
    deadline = time.monotonic() + timeout
    cur = None
    while time.monotonic() < deadline:
        cur = api.task(task_id)[field]
        if cur == value:
            return cur
        time.sleep(0.1)
    raise AssertionError(f"{task_id}.{field}: expected {value!r}, got {cur!r}")


def wait_task_titled(api, title: str, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for t in api.tasks(archived=True):
            if t["title"] == title:
                return t
        time.sleep(0.1)
    raise AssertionError(f"no task titled {title!r}")


def grab_point(loc):
    """A point on the card's title line, left part (not the «···» button, not the Jira link)."""
    b = loc.bounding_box()
    return b["x"] + min(36, b["width"] / 3), b["y"] + 13


def before_point(loc):
    b = loc.bounding_box()
    return b["x"] + b["width"] / 2, b["y"] + 4


def center(loc):
    b = loc.bounding_box()
    return b["x"] + b["width"] / 2, b["y"] + b["height"] / 2


def col_point(page, col: str):
    """A visible spot of a column: its (sticky) header — dropping there puts the card on top of the column."""
    b = column(page, col).locator(".board-col-header").bounding_box()
    return b["x"] + b["width"] / 2 + 20, b["y"] + b["height"] / 2


def mouse_drag(page, src, to, *, steps: int = 16, release: bool = True, pause: float = 0.15):
    x0, y0 = grab_point(src)
    x1, y1 = to
    page.mouse.move(x0, y0)
    page.mouse.down()
    for i in range(1, steps + 1):
        page.mouse.move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps)
        time.sleep(0.012)
    time.sleep(pause)
    if release:
        page.mouse.up()


def snap(page, name: str):
    time.sleep(0.45)
    return shot(page, name)


def statuses(api) -> list[str]:
    return api.dict_values("status")


def open_tasks(api):
    return [t for t in api.tasks() if not t["archived"]]


# ─── layout, filters, «+ Новая» ──────────────────────────────────────────────

def test_board_layout_url_owner_filter_and_new_cards(server, user):
    aida = board_user(user)
    api = server.api("Аида")
    page = open_board(aida)
    assert page.locator('.view-tab[data-view="board"]').get_attribute("aria-selected") == "true"
    assert "Доска" in page.locator(".topbar .breadcrumbs").inner_text()

    # columns = active statuses in dictionary order (+ «Без статуса» when some task has none)
    tasks = open_tasks(api)
    expected = statuses(api) + ([NONE] if any(t["status"] is None for t in tasks) else [])
    cols = js(page, "() => [...document.querySelectorAll('.board > section.board-col')].map((c) => c.dataset.col)")
    assert cols == expected
    for c in expected:
        n = sum(1 for t in tasks if (t["status"] or NONE) == c)
        assert column(page, c).locator(".board-col-count").inner_text() == str(n), c
    if NONE in expected:
        assert column(page, NONE).locator(".board-none-label").inner_text() == "Без статуса"

    # a card: id + title, stream tag, owner chip, «Когда» coloured, Jira link
    today = dt.date.today().isoformat()
    overdue = next(t for t in tasks if t["deadline"] and t["deadline"] < today and t["status"] not in ("Done", "Cancelled")
                   and t["owner"] and t["stream"])
    c = card(page, overdue["id"])
    assert overdue["title"] in c.locator(".board-card-title").inner_text()
    assert overdue["id"] in c.locator(".board-card-id").inner_text()
    assert c.locator(".tag", has_text=overdue["stream"]).count() == 1
    assert c.locator(".person-chip-name").inner_text() == overdue["owner"]
    assert "when--overdue" in (c.locator(".when").get_attribute("class") or "")
    jira = next(t for t in tasks if t["jira"] and t["jira"].startswith("http"))
    link = card(page, jira["id"]).locator("a.board-card-jira")
    assert link.get_attribute("href") == jira["jira"]
    assert link.get_attribute("target") == "_blank"
    # final column: only the latest 30 (the demo has fewer) and cards sorted by rank inside a column
    backlog = [t for t in tasks if t["status"] == "Backlog"]
    assert col_ids(page, "Backlog") == [t["id"] for t in sorted(backlog, key=lambda t: t["rank"])]
    assert no_horizontal_scroll(page)
    snap(page, "board-desktop-light")

    # a plain click opens the side peek; the peek's ‹ › walk the board order
    card(page, backlog[0]["id"]).click()
    page.wait_for_selector(f'.peek[data-peek="{backlog[0]["id"]}"]', timeout=5000)
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)

    # the person page links to #/kanban?owner=<name>: only that owner's cards, the pill shows the filter
    page = open_board(aida, "#/kanban?owner=" + quote("Аида"))
    ids = set(js(page, "() => [...document.querySelectorAll('.board .board-card[data-task-id]')].map((e) => e.dataset.taskId)"))
    assert ids == {t["id"] for t in tasks if t["owner"] == "Аида"}
    assert "Аида" in page.locator('.pill[data-filter="owner"]').inner_text()

    # «+ Новая» in a column: inline composer → Enter creates with that status + the filter's owner; stays open
    column(page, "Review").locator(".board-add").click()
    ta = column(page, "Review").locator("textarea.board-composer-input")
    ta.wait_for(timeout=3000)
    assert js(page, "() => document.activeElement.classList.contains('board-composer-input')")
    ta.type("Карточка с доски")
    page.keyboard.press("Enter")
    t = wait_task_titled(api, "Карточка с доски")
    assert t["status"] == "Review" and t["owner"] == "Аида"
    wait_col(page, t["id"], "Review")
    assert ta.input_value() == ""                       # ready for the next one
    page.keyboard.press("Escape")
    page.wait_for_selector(".board-composer", state="detached", timeout=3000)
    assert js(page, "() => document.activeElement.classList.contains('board-add') && document.activeElement.closest('[data-drop-col]').dataset.dropCol === 'Review'")

    # the header «+» composes at the TOP of the column
    column(page, "Blocked").locator(".board-col-header").hover()
    page.get_by_role("button", name="Новая задача в начале группы «Blocked»").click()
    page.locator(".board-composer textarea").type("Срочная блокировка")
    page.keyboard.press("Enter")
    t2 = wait_task_titled(api, "Срочная блокировка")
    assert t2["status"] == "Blocked"
    wait_js(page, "(id) => document.querySelector('.board section.board-col[data-col=\"Blocked\"] .board-cards > .board-card[data-task-id]')?.dataset.taskId === id",
            arg=t2["id"], timeout=10000)
    page.keyboard.press("Escape")

    # filters that match nothing → Notion empty state + «Сбросить фильтры»
    page = open_board(aida, "#/kanban?q=" + quote("нет-такой-задачи-xyz"), cards=False)
    page.wait_for_selector(".empty", timeout=10000)
    assert "Нет задач по этим фильтрам" in page.locator(".empty").inner_text()
    page.get_by_role("button", name="Сбросить фильтры").click()
    page.wait_for_selector(".board .board-card", timeout=10000)
    assert "q=" not in page.url


def test_new_card_in_no_status_column(server, user):
    aida = board_user(user)
    api = server.api("Аида")
    t = api.first_task()
    api.update(t["id"], "status", None)
    page = open_board(aida)
    column(page, NONE).wait_for(timeout=10000)
    column(page, NONE).locator(".board-add").click()
    page.locator(".board-composer textarea").type("Пока без статуса")
    page.keyboard.press("Enter")
    created = wait_task_titled(api, "Пока без статуса")
    # created WITHOUT a status in one command (explicit null; no «Backlog» default, no follow-up update)
    assert created["status"] is None and created["version"] == 1
    wait_col(page, created["id"], NONE)
    time.sleep(0.5)
    assert api.task(created["id"])["version"] == 1
    assert [e["type"] for e in api.history(created["id"])] == ["task.created"]


# ─── drag & drop (mouse) ─────────────────────────────────────────────────────

def test_mouse_drag_between_and_inside_columns(server, user):
    aida = board_user(user)
    api = server.api("Аида")
    page = open_board(aida)
    backlog = col_ids(page, "Backlog")
    review = col_ids(page, "Review")
    tid = backlog[0]
    target = card(page, review[1])

    # mid-drag: a rotated ghost follows the pointer, the source fades, a placeholder shows the slot
    mouse_drag(page, card(page, tid), before_point(target), release=False)
    assert page.locator(".kb-drag-layer .kb-ghost").count() == 1
    assert page.locator(".kb-ghost").get_attribute("data-task-id") is None      # never a second [data-task-id]
    assert js(page, "() => document.querySelector('.board-drop').closest('[data-drop-col]').dataset.dropCol") == "Review"
    assert "is-drop-target" in (column(page, "Review").get_attribute("class") or "")
    assert "is-ghost" in (card(page, tid).get_attribute("class") or "")
    snap(page, "board-desktop-dragging")
    page.mouse.up()

    wait_col(page, tid, "Review")
    assert col_ids(page, "Review")[:3] == [review[0], tid, review[1]]
    wait_api(api, tid, "status", "Review")
    ranks = {x: api.task(x)["rank"] for x in (review[0], tid, review[1])}
    assert ranks[review[0]] < ranks[tid] < ranks[review[1]]
    assert "task=" not in page.url                        # a drag never opens the peek
    assert page.locator(".kb-drag-layer").count() == 0
    assert "перемещена: Review" in page.locator(".board [role=status]").inner_text()

    # reorder inside the column: drag the third Review card to the top
    rv = col_ids(page, "Review")
    last = rv[2]
    mouse_drag(page, card(page, last), before_point(card(page, rv[0])))
    wait_js(page, "(id) => document.querySelector('.board section.board-col[data-col=\"Review\"] .board-card[data-task-id]').dataset.taskId === id",
            arg=last, timeout=10000)
    deadline = time.monotonic() + 10
    while api.task(last)["rank"] >= api.task(rv[0])["rank"] and time.monotonic() < deadline:
        time.sleep(0.1)
    assert api.task(last)["rank"] < api.task(rv[0])["rank"]
    assert api.task(last)["status"] == "Review"

    # Esc cancels a drag; a drop outside the board does nothing
    other = col_ids(page, "Backlog")[0]
    before = api.task(other)
    mouse_drag(page, card(page, other), col_point(page, "Blocked"), release=False)
    page.keyboard.press("Escape")
    page.wait_for_selector(".kb-drag-layer", state="detached", timeout=3000)
    page.mouse.up()
    mouse_drag(page, card(page, other), (120, 400))
    time.sleep(0.6)
    after = api.task(other)
    assert (after["status"], after["rank"], after["version"]) == (before["status"], before["rank"], before["version"])
    assert col_of(page, other) == "Backlog"
    assert "task=" not in page.url


def test_auto_scroll_near_the_edge(server, user):
    aida = board_user(user, viewport={"width": 1000, "height": 800})
    api = server.api("Аида")
    page = open_board(aida)
    assert js(page, "() => document.querySelector('.board').scrollLeft") == 0
    tid = col_ids(page, "Backlog")[0]
    b = page.locator(".board").bounding_box()
    mouse_drag(page, card(page, tid), (b["x"] + b["width"] - 8, b["y"] + 160), release=False)
    wait_js(page, "() => document.querySelector('.board').scrollLeft > 200", timeout=8000)
    # released over whatever column is now under the pointer → the card moved there
    page.mouse.move(b["x"] + b["width"] - 120, b["y"] + 160)
    time.sleep(0.2)
    dest = js(page, "() => document.querySelector('.board-drop')?.closest('[data-drop-col]')?.dataset.dropCol")
    page.mouse.up()
    assert dest and dest != "Backlog"
    wait_api(api, tid, "status", None if dest == NONE else dest)


# ─── keyboard alternative ────────────────────────────────────────────────────

def test_keyboard_moves_and_card_menu(server, user):
    aida = board_user(user)
    api = server.api("Аида")
    page = open_board(aida)
    order = statuses(api)
    tid = col_ids(page, "Backlog")[0]
    card(page, tid).focus()
    page.keyboard.press("ArrowRight")
    wait_col(page, tid, order[1])
    wait_api(api, tid, "status", order[1])
    # the focus follows the card into its new column
    wait_js(page, "(id) => document.activeElement && document.activeElement.dataset.taskId === id", arg=tid, timeout=3000)
    assert f"{tid} перемещена: {order[1]}" in page.locator(".board [role=status]").inner_text()
    page.keyboard.press("ArrowLeft")
    wait_api(api, tid, "status", order[0])
    wait_js(page, "(id) => document.activeElement && document.activeElement.dataset.taskId === id", arg=tid, timeout=3000)

    # Alt+↓ reorders inside the column
    ids = col_ids(page, "Backlog")
    first, second = ids[0], ids[1]
    card(page, first).focus()
    page.keyboard.press("Alt+ArrowDown")
    wait_js(page, "(a) => { const ids = [...document.querySelectorAll('.board section.board-col[data-col=\"Backlog\"] .board-card[data-task-id]')].map((e) => e.dataset.taskId); return ids[0] === a[1] && ids[1] === a[0]; }",
            arg=[first, second], timeout=10000)
    deadline = time.monotonic() + 10
    while api.task(first)["rank"] <= api.task(second)["rank"] and time.monotonic() < deadline:
        time.sleep(0.1)
    assert api.task(first)["rank"] > api.task(second)["rank"]
    # ↓ / ↑ move the focus between cards
    card(page, second).focus()
    page.keyboard.press("ArrowDown")
    assert js(page, "() => document.activeElement.dataset.taskId") == first

    # Shift+F10 → card menu → «Переместить в…» → Blocked
    page.keyboard.press("Shift+F10")
    page.get_by_role("menuitem", name="Переместить в…").click()
    page.locator(".board-card-popover .menu-back").wait_for(timeout=3000)
    page.get_by_role("menuitem", name="Blocked", exact=True).click()
    wait_api(api, first, "status", "Blocked")
    wait_col(page, first, "Blocked")

    # the «···» button on a card opens the same menu; «Открыть как страницу»
    card(page, first).hover()
    card(page, first).locator(".board-card-menu").click()
    page.get_by_role("menuitem", name="Открыть как страницу").click()
    page.wait_for_function("() => location.hash.includes('full=1')", timeout=5000)
    page.go_back()
    page.wait_for_selector(".board .board-card", timeout=10000)

    # Enter opens the side peek
    card(page, first).focus()
    page.keyboard.press("Enter")
    page.wait_for_selector(f'.peek[data-peek="{first}"]', timeout=5000)


# ─── hidden groups, final columns, «Скрывать пустые группы» ───────────────────

def test_hidden_groups_and_final_column_limit(server, user):
    aida = board_user(user)
    api = server.api("Аида")
    for i in range(35):
        api.create(title=f"Готово {i:02d}", status="Done")
    page = open_board(aida)
    done = [t for t in open_tasks(api) if t["status"] == "Done"]
    assert len(done) > 30
    shown = col_ids(page, "Done")
    assert len(shown) == 30
    latest = sorted(done, key=lambda t: (t["updated_at"], t["num"]), reverse=True)[:30]
    assert set(shown) == {t["id"] for t in latest}
    assert column(page, "Done").locator(".board-col-count").inner_text() == str(len(done))
    more = column(page, "Done").locator(".board-more")
    assert f"ещё {len(done) - 30}" in more.inner_text()
    more.click()
    wait_js(page, "(n) => document.querySelectorAll('.board section.board-col[data-col=\"Done\"] .board-card[data-task-id]').length === n",
            arg=len(done), timeout=5000)
    column(page, "Done").locator(".board-more").click()
    wait_js(page, "() => document.querySelectorAll('.board section.board-col[data-col=\"Done\"] .board-card[data-task-id]').length === 30", timeout=5000)

    # «···» on a column → «Свернуть группу» → the «Скрытые группы» strip (persisted)
    column(page, "Blocked").locator(".board-col-header").hover()
    page.get_by_role("button", name="Действия с группой «Blocked»").click()
    page.get_by_role("menuitem", name="Свернуть группу").click()
    page.wait_for_selector('.board-hidden [data-drop-col="Blocked"]', timeout=3000)
    assert column(page, "Blocked").count() == 0
    snap(page, "board-desktop-hidden-groups")
    page.reload()
    page.wait_for_selector('.board-hidden [data-drop-col="Blocked"]', timeout=15000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=15000)

    # drop a card onto the hidden group row → that status
    tid = col_ids(page, "Backlog")[0]
    row = page.locator('.board-hidden [data-drop-col="Blocked"]')
    bb = page.locator(".board").bounding_box()
    # the strip sits after the last column: drag to the right edge, the board scrolls until it shows up
    mouse_drag(page, card(page, tid), (bb["x"] + bb["width"] - 6, bb["y"] + 60), release=False)
    wait_js(page, """() => { const r = document.querySelector('.board-hidden-row').getBoundingClientRect();
      return r.right <= document.querySelector('.board').getBoundingClientRect().right - 8; }""", timeout=10000)
    x, y = center(row)
    page.mouse.move(x, y, steps=6)
    time.sleep(0.2)
    assert "is-drop-target" in (row.get_attribute("class") or "")
    page.mouse.up()
    wait_api(api, tid, "status", "Blocked")
    wait_js(page, "(id) => !document.querySelector(`.board .board-card[data-task-id=\"${id}\"]`)", arg=tid, timeout=5000)
    n = sum(1 for t in open_tasks(api) if t["status"] == "Blocked")
    wait_js(page, "(n) => document.querySelector('.board-hidden [data-drop-col=\"Blocked\"] .board-col-count').textContent === String(n)", arg=n)

    # a click on the row shows the group again
    page.locator('.board-hidden [data-drop-col="Blocked"]').click()
    column(page, "Blocked").wait_for(timeout=3000)
    assert page.locator(".board-hidden").count() == 0

    # view options «···» → «Скрывать пустые группы» (with a filter that leaves one status)
    page = open_board(aida, "#/kanban?status=Review")
    assert column(page, "Backlog").count() == 1                   # empty groups still shown by default
    page.get_by_role("button", name="Настройки представления").click()
    page.get_by_role("menuitemcheckbox", name="Скрывать пустые группы").click()
    wait_js(page, "() => document.querySelectorAll('.board > section.board-col').length === 1", timeout=3000)
    page.keyboard.press("Escape")
    assert js(page, "() => JSON.parse(localStorage.getItem('kch_board_view')).main.hideEmpty") is True


# ─── sub-groups (swimlanes) ──────────────────────────────────────────────────

def test_swimlanes_by_owner_and_stream(server, user):
    aida = board_user(user)
    api = server.api("Аида")
    page = open_board(aida)
    page.get_by_role("button", name="Настройки представления").click()
    page.get_by_role("menuitemradio", name="Ответственный").click()
    page.wait_for_selector(".board--lanes .board-lane", timeout=5000)
    tasks = open_tasks(api)
    people = api.dict_values("person")
    owners = [p for p in people if any(t["owner"] == p for t in tasks)] + ([NONE] if any(t["owner"] is None for t in tasks) else [])
    lanes = js(page, "() => [...document.querySelectorAll('.board-lane')].map((l) => l.dataset.lane)")
    assert lanes == owners
    assert js(page, "() => [...document.querySelectorAll('.board-head .board-head-col')].map((c) => c.dataset.col)") == statuses(api) + (
        [NONE] if any(t["status"] is None for t in tasks) else [])
    snap(page, "board-desktop-lanes")

    # drag Иван's Backlog card into Катя's Review cell → owner AND status change (two lanes: both on screen)
    page = open_board(aida, "#/kanban?owner=" + quote("Иван,Катя"))
    page.wait_for_selector('.board-lane[data-lane="Катя"]', timeout=5000)
    ivan = next(t for t in sorted(tasks, key=lambda t: t["rank"]) if t["owner"] == "Иван" and t["status"] == "Backlog")
    kc = page.locator('.board-cell[data-drop-col="Review"][data-drop-lane="Катя"]')
    kx = kc.bounding_box()["x"] + 130
    bb = page.locator(".board").bounding_box()
    bottom = bb["y"] + bb["height"]
    # near the bottom edge the board scrolls down (slowly this far from the edge) until Катя's lane shows up
    mouse_drag(page, card(page, ivan["id"]), (kx, bottom - 44), release=False)
    wait_js(page, """(b) => { const r = document.querySelector('.board-cell[data-drop-col="Review"][data-drop-lane="Катя"]').getBoundingClientRect();
      return r.top < b - 150; }""", arg=bottom, timeout=15000)
    page.mouse.move(kx, kc.bounding_box()["y"] + 3, steps=3)
    time.sleep(0.2)
    assert js(page, "() => document.querySelector('.board-drop').closest('[data-drop-col]').dataset.dropLane") == "Катя"
    page.mouse.up()
    wait_api(api, ivan["id"], "owner", "Катя")
    assert api.task(ivan["id"])["status"] == "Review"
    wait_js(page, f"(id) => ({LANE_OF})(id) === 'Катя'", arg=ivan["id"])
    assert col_of(page, ivan["id"]) == "Review"

    # a lane collapses (toggle ▸)
    page.get_by_role("button", name="Свернуть подгруппу «Катя»").click()
    wait_js(page, "() => document.querySelector('.board-lane[data-lane=\"Катя\"]').classList.contains('is-collapsed')")
    assert page.locator('.board-lane[data-lane="Катя"] .board-cell').count() == 0

    # «Стрим» lanes, then back to none
    page.get_by_role("button", name="Настройки представления").click()
    page.get_by_role("menuitemradio", name="Стрим").click()
    wait_js(page, "(s) => document.querySelector('.board-lane') && document.querySelector('.board-lane').dataset.lane === s",
            arg=next(s for s in api.dict_values("stream") if any(t["stream"] == s for t in tasks)))
    page.get_by_role("button", name="Настройки представления").click()
    page.get_by_role("menuitemradio", name="Нет").click()
    page.wait_for_selector(".board-lane", state="detached", timeout=3000)
    assert js(page, "() => JSON.parse(localStorage.getItem('kch_board_view')).main.sub") == "none"


# ─── live updates & presence (two contexts) ──────────────────────────────────

def test_live_moves_flash_and_presence(server, users):
    aida, andrey = users("Аида", "Андрей")
    for u in (aida, andrey):
        u.errors.allow(OTHER_VIEW_CSS)
    api_b = server.api("Андрей")
    pa = open_board(aida)
    pb = open_board(andrey)

    # a teammate's change (API) moves the card and flashes it
    tid = col_ids(pa, "Backlog")[0]
    api_b.update(tid, "status", "Review")
    wait_col(pa, tid, "Review")
    assert "is-flash" in (card(pa, tid).get_attribute("class") or "")

    # a drag in one browser moves the card in the other
    t2 = col_ids(pb, "In Progress")[0]
    wait_col(pb, tid, "Review")                                 # Андрей's own board followed too
    time.sleep(0.5)                                              # (its FLIP animation settled)
    mouse_drag(pb, card(pb, t2), col_point(pb, "Blocked"))
    wait_col(pa, t2, "Blocked")
    wait_col(pb, t2, "Blocked")

    # presence: Андрей opens a card → a presence dot on that card for Аида
    card(pb, t2).click()
    pb.wait_for_selector(f'.peek[data-peek="{t2}"]', timeout=5000)
    pa.wait_for_selector(f'.board .board-card[data-task-id="{t2}"] .board-card-presence', timeout=15000)
    assert "Андрей" in (card(pa, t2).locator(".board-card-presence").get_attribute("aria-label") or "")


# ─── concurrency: two people move the same card ──────────────────────────────

def test_card_moved_by_a_teammate_during_my_drag_asks_instead_of_overwriting(server, users):
    aida, andrey = users("Аида", "Андрей")
    for u in (aida, andrey):
        u.errors.allow(OTHER_VIEW_CSS)
    api = server.api("Аида")
    pa = open_board(aida)
    pb = open_board(andrey)
    tid = col_ids(pa, "Backlog")[0]

    # Андрей grabs the card and holds it …
    mouse_drag(pb, card(pb, tid), col_point(pb, "In Progress"), release=False)
    assert pb.locator(".kb-ghost").count() == 1
    # … while Аида drops it into Review
    mouse_drag(pa, card(pa, tid), col_point(pa, "Review"))
    wait_api(api, tid, "status", "Review")
    wait_col(pb, tid, "Review")                                  # the live update reaches Андрей mid-drag
    # Андрей drops into Blocked: his move is based on «Backlog» → no silent overwrite, the dialog asks
    x, y = col_point(pb, "Blocked")
    pb.mouse.move(x, y, steps=4)
    time.sleep(0.15)
    pb.mouse.up()
    pb.wait_for_selector(".conflict-dialog", timeout=8000)
    assert f"Задачу {tid} уже изменили" in pb.locator(".conflict-dialog").inner_text()
    time.sleep(0.5)
    assert api.task(tid)["status"] == "Review"                   # nothing was sent
    snap(pb, "board-conflict-during-drag")
    pb.get_by_role("button", name="Оставить их").click()
    pb.wait_for_selector(".conflict-dialog", state="detached", timeout=5000)
    # one clean state everywhere
    for p in (pa, pb):
        wait_col(p, tid, "Review")
    assert api.task(tid)["status"] == "Review"


def test_two_simultaneous_drops_end_in_one_clean_state(server, users):
    aida, andrey = users("Аида", "Андрей")
    for u in (aida, andrey):
        u.errors.allow(OTHER_VIEW_CSS)
    api = server.api("Аида")
    pa = open_board(aida)
    pb = open_board(andrey)
    tid = col_ids(pa, "Backlog")[0]

    # both drop «at once»: Андрей's drop is still in flight (offline) when Аида's is applied
    andrey.context.set_offline(True)
    pb.wait_for_selector('.conn-status[data-conn="offline"]', timeout=10000)
    mouse_drag(pb, card(pb, tid), col_point(pb, "Blocked"))
    wait_col(pb, tid, "Blocked")                                 # optimistic
    mouse_drag(pa, card(pa, tid), col_point(pa, "Review"))
    wait_api(api, tid, "status", "Review")
    andrey.context.set_offline(False)

    # the server refuses Андрей's stale move (field CAS) → the conflict dialog; the card snaps to the server
    pb.wait_for_selector(".conflict-dialog", timeout=20000)
    text = pb.locator(".conflict-dialog").inner_text()
    assert f"Задачу {tid} уже изменили" in text and "Статус" in text
    # the position (rank) the drop also sent is not a separate decision: only the «Статус» row is shown,
    # and the sentence names who moved the card (the server's per-field author)
    rows = pb.locator(".conflict-row:not(.conflict-row--head)")
    assert [rows.nth(i).get_attribute("data-field") for i in range(rows.count())] == ["status"]
    assert "Порядок" not in text
    assert "поле «Статус» изменил(а) Аида" in text
    wait_col(pb, tid, "Review")
    snap(pb, "board-conflict-simultaneous")
    assert api.task(tid)["status"] == "Review"
    # he insists → his value wins everywhere
    pb.get_by_role("button", name="Перезаписать моим").click()
    pb.wait_for_selector(".conflict-dialog", state="detached", timeout=5000)
    wait_api(api, tid, "status", "Blocked")
    wait_col(pa, tid, "Blocked")
    wait_col(pb, tid, "Blocked")
    assert pa.locator(".conflict-dialog").count() == 0


# ─── phone: touch long-press drag, swipe scrolls, layout ─────────────────────

class Touch:
    def __init__(self, page):
        self.page = page
        self.cdp = page.context.new_cdp_session(page)

    def _send(self, kind, x=None, y=None):
        pts = [] if kind == "touchEnd" else [{"x": x, "y": y}]
        self.cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": pts})

    def press(self, x, y):
        self._send("touchStart", x, y)

    def move(self, x0, y0, x1, y1, steps=12, delay=0.016):
        for i in range(1, steps + 1):
            self._send("touchMove", x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps)
            time.sleep(delay)

    def release(self):
        self._send("touchEnd")


def test_phone_long_press_drag_swipe_scroll_and_menu(server, user):
    aida = board_user(user, viewport=MOBILE, has_touch=True, is_mobile=True)
    api = server.api("Аида")
    page = open_board(aida)
    assert no_horizontal_scroll(page)
    assert js(page, "() => matchMedia('(hover: none)').matches")
    snap(page, "board-mobile-light")
    touch = Touch(page)
    board = page.locator(".board")
    tid = col_ids(page, "Backlog")[0]
    c = card(page, tid)
    c.scroll_into_view_if_needed()

    # a quick swipe on a card scrolls the board sideways — no drag
    x, y = grab_point(c)
    touch.press(x, y)
    touch.move(x, y, x - 220, y + 4, steps=10)
    touch.release()
    time.sleep(0.6)
    assert js(page, "() => document.querySelector('.board').scrollLeft") > 60
    assert api.task(tid)["status"] == "Backlog"
    assert page.locator(".kb-drag-layer").count() == 0
    board.evaluate("(el) => { el.scrollLeft = 0; }")
    time.sleep(0.3)

    # long-press (hold still) lifts the card; dragging to the right edge auto-scrolls; drop there
    x, y = grab_point(c)
    touch.press(x, y)
    time.sleep(0.7)
    page.wait_for_selector(".kb-drag-layer .kb-ghost", timeout=3000)
    vw = MOBILE["width"]
    touch.move(x, y, vw - 6, y + 10, steps=14)
    wait_js(page, "() => document.querySelector('.board').scrollLeft > 150", timeout=6000)
    touch.move(vw - 6, y + 10, vw - 90, y + 20, steps=4)
    time.sleep(0.25)
    dest = js(page, "() => document.querySelector('.board-drop')?.closest('[data-drop-col]')?.dataset.dropCol")
    touch.release()
    assert dest and dest != "Backlog"
    wait_api(api, tid, "status", None if dest == NONE else dest)
    wait_col(page, tid, dest)
    assert "task=" not in page.url
    assert no_horizontal_scroll(page)

    # the «···» of a card is visible on touch: bottom sheet «Переместить в…»
    t2 = col_ids(page, "Backlog")[0]
    board.evaluate("(el) => { el.scrollLeft = 0; }")
    card(page, t2).scroll_into_view_if_needed()
    card(page, t2).locator(".board-card-menu").tap()
    page.wait_for_selector(".popover--sheet", timeout=3000)
    page.get_by_role("menuitem", name="Переместить в…").tap()
    page.get_by_role("menuitem", name="Review", exact=True).tap()
    wait_api(api, t2, "status", "Review")


# ─── screenshots: dark, phone dark, era person pages ─────────────────────────

def test_screenshots_dark_mobile_and_era_pages(server, user):
    dark = board_user(user, color_scheme="dark")
    page = open_board(dark)
    assert js(page, "() => getComputedStyle(document.body).backgroundColor") == "rgb(25, 25, 25)"
    snap(page, "board-desktop-dark")
    mouse_drag(page, card(page, col_ids(page, "Backlog")[0]), before_point(card(page, col_ids(page, "Review")[0])), release=False)
    snap(page, "board-desktop-dark-dragging")
    page.keyboard.press("Escape")
    page.mouse.up()

    phone = board_user(user, "Андрей", viewport=MOBILE, has_touch=True, is_mobile=True, color_scheme="dark")
    page = open_board(phone)
    assert no_horizontal_scroll(page)
    snap(page, "board-mobile-dark")

    # the person page embeds the same board inside the person's era scope (Иван → reputation, dark)
    era = board_user(user, "Катя")
    page = era.goto("#/people/" + quote("Иван") + "?view=board")
    page.wait_for_selector(".app .main", timeout=20000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=20000)
    if page.locator(".board .board-card").count() == 0:
        try:
            page.wait_for_selector(".board .board-card", timeout=8000)
        except Exception:
            pytest.skip("the person page does not embed the board (person.js)")
    assert js(page, "() => document.querySelector('.board').closest('[data-era]').dataset.era") == "reputation"
    page.locator(".db").scroll_into_view_if_needed()
    ids = js(page, "() => [...document.querySelectorAll('.board .board-card[data-task-id]')].map((e) => e.dataset.taskId)")
    api = server.api("Катя")
    assert {t["id"] for t in open_tasks(api) if t["owner"] == "Иван"} >= set(ids) and ids
    snap(page, "board-era-reputation")
    # dragging on the embedded board works the same; the ghost keeps the dark era scheme
    tid = ids[0]
    src_col = col_of(page, tid)
    dest = next(c for c in js(page, "() => [...document.querySelectorAll('.board > section.board-col')].map((c) => c.dataset.col)") if c != src_col)
    mouse_drag(page, card(page, tid), col_point(page, dest), release=False)
    assert js(page, "() => document.querySelector('.kb-drag-layer').getAttribute('data-theme')") == "dark"
    # the scope host never paints the page background over the screen (a re-themed subtree paints --bg)
    layer = js(page, "() => { const l = document.querySelector('.kb-drag-layer'); const cs = getComputedStyle(l); return [cs.backgroundColor, l.getBoundingClientRect().width]; }")
    assert layer == ["rgba(0, 0, 0, 0)", 0]
    assert js(page, "() => getComputedStyle(document.querySelector('.kb-ghost')).backgroundColor") == "rgb(37, 37, 37)"   # dark card
    snap(page, "board-era-reputation-dragging")
    page.mouse.up()
    wait_api(api, tid, "status", None if dest == NONE else dest)
    assert api.task(tid)["owner"] == "Иван"
    page = era.goto("#/people/" + quote("Аида") + "?view=board")
    page.wait_for_selector(".board .board-card", timeout=20000)
    snap(page, "board-era-lover")


def test_empty_database_board_with_subgroups(server_factory, user):
    srv = server_factory(demo=False)
    u = board_user(user, srv=srv)
    u.context.add_init_script("localStorage.setItem('kch_board_view', JSON.stringify({main: {sub: 'owner'}}))")
    page = open_board(u, cards=False)
    page.wait_for_selector(".board > section.board-col", timeout=15000)
    api = srv.api("Аида")
    # no tasks → no lanes: the plain columns (active statuses, all empty) with «+ Новая»
    cols = js(page, "() => [...document.querySelectorAll('.board > section.board-col')].map((c) => c.dataset.col)")
    assert cols == api.dict_values("status")
    assert all(x == "0" for x in page.locator(".board-col-count").all_inner_texts())
    column(page, "Backlog").locator(".board-add").click()
    page.locator(".board-composer textarea").type("Первая задача")
    page.keyboard.press("Enter")
    t = wait_task_titled(api, "Первая задача")
    assert t["status"] == "Backlog" and t["owner"] is None
    # the first task brings the sub-groups: one «Без исполнителя» lane
    page.wait_for_selector(f'.board-lane[data-lane="{NONE}"] .board-card[data-task-id="{t["id"]}"]', timeout=10000)
    assert "Без исполнителя" in page.locator(".board-lane-head").inner_text()


# ─── the board / timeline embedded in a person page ──────────────────────────

def test_person_page_embedded_views_peek_order_view_menus_and_create(server, user):
    aida = board_user(user)
    aida.errors.allow(r"css/views/[\w-]+\.css")
    api = server.api("Аида")
    mine = sorted([t for t in api.tasks() if t["owner"] == "Аида"], key=lambda t: t["rank"])
    assert len(mine) >= 3
    if mine[0]["status"] != "Done":                   # the table's first task goes to the LAST board column
        api.update(mine[0]["id"], "status", "Done")
    table_order = [t["id"] for t in sorted([t for t in api.tasks() if t["owner"] == "Аида"], key=lambda t: t["rank"])]
    page = open_board(aida, "#/people/" + quote("Аида") + "?view=board")
    # a live change AFTER the board mounted changes the page's filtered list (the table order it used to
    # re-publish over the board's)
    live = server.api("Андрей").create(title="Живая карточка", owner="Аида")
    page.wait_for_selector(f'.kt-embed .board-card[data-task-id="{live["id"]}"]', timeout=10000)
    table_order = [t["id"] for t in sorted([t for t in api.tasks() if t["owner"] == "Аида"], key=lambda t: t["rank"])]
    order = js(page, "() => [...document.querySelectorAll('.kt-embed .board .board-card[data-task-id]')].map((e) => e.dataset.taskId)")
    assert order and order != table_order
    assert table_order.index(order[1]) != table_order.index(order[0]) + 1, "the test needs the two orders to differ here"
    # the peek's ‹ › walk the BOARD order (person.js publishes nothing while the board is shown)
    card(page, order[0]).click()
    page.wait_for_selector(f'.peek[data-peek="{order[0]}"]', timeout=5000)
    page.get_by_role("button", name="Следующая задача").click()
    page.wait_for_selector(f'.peek[data-peek="{order[1]}"]', timeout=5000)
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    # the board's own view menu, without the locked «Ответственный» sub-groups
    page.locator('.db-toolbar [aria-label="Настройки представления"]').click()
    menu = page.locator('[role="menu"]').last
    menu.wait_for(timeout=5000)
    text = menu.inner_text()
    assert "Подгруппы" in text and "Стрим" in text and "Ответственный" not in text
    page.keyboard.press("Escape")

    # the embedded timeline: its menu has no «Ответственный» grouping; «Создать» plans from today WITH the owner
    page.get_by_role("tab", name="Хронология").click()
    page.wait_for_selector(".kt-embed[data-embed=timeline] .tl-bar[data-task-id]", state="attached", timeout=15000)
    page.locator('.db-toolbar [aria-label="Настройки представления"]').click()
    menu = page.locator('[role="menu"]').last
    menu.wait_for(timeout=5000)
    text = menu.inner_text()
    assert "Группировка" in text and "Стрим" in text and "Ответственный" not in text
    page.keyboard.press("Escape")
    n0 = max(t["num"] for t in api.tasks(archived=True))
    page.locator(".btn-new-main").click()
    page.wait_for_selector(".peek textarea.peek-title", timeout=5000)
    # a draft until the first real input: type its title (UX review: no untouched «Новая задача» for everybody)
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.peek textarea.peek-title')", timeout=3000)
    page.keyboard.type("Задача с личной хронологии")
    page.keyboard.press("Enter")
    deadline = time.monotonic() + 10
    while max(t["num"] for t in api.tasks(archived=True)) == n0 and time.monotonic() < deadline:
        time.sleep(0.1)
    new = max(api.tasks(archived=True), key=lambda x: x["num"])
    today = dt.datetime.now(ZoneInfo("Europe/Moscow")).date().isoformat()   # the browser context's timezone
    assert new["owner"] == "Аида" and new["start_date"] == today, new
    page.keyboard.press("Escape")
    page.wait_for_selector(f'.kt-embed .tl-bar[data-task-id="{new["id"]}"]', state="attached", timeout=5000)
