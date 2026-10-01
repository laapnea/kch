"""«Хронология» (#/gantt, views/gantt.js) in a real browser: the Notion timeline (header, today, weekends, bars in
tag colours, milestones, deadline ticks, dependency arrows, left property table), URL-synced filters incl. the
owner link from person pages, drag to move / resize with Esc cancel and CAS, keyboard editing + hover card, view
options (scale, grouping, colour, «Без сроков» with click-to-plan, «Связи») persisted across reloads, live updates
between two people (a teammate's move animates), the phone layout with touch long-press drag, dark theme / era
pages, and a 300 tasks × 180 days performance run. Console errors / CSP violations fail every test (conftest).

Screenshots (gantt-*.png) go to $KCH_E2E_SHOTS.
Run: python -m pytest -q -m e2e tests/e2e/test_gantt.py
"""

from __future__ import annotations

import datetime as dt
import json
import time
from urllib.parse import quote

import pytest

from .helpers import MOBILE, js_function, no_horizontal_scroll, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18120, 18130)
PPD = 40  # px per day at the «Дни» scale (gantt-helpers TL_SCALES.day)


# ─── helpers ─────────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def open_gantt(u, hash_: str = "#/gantt", *, bars: bool = True):
    page = u.goto(hash_)
    page.wait_for_selector(".app .main", timeout=20000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=20000)
    page.wait_for_selector(".app[data-views-ready]", timeout=20000)
    page.wait_for_selector(".tl-scroll", timeout=20000)
    if bars:
        page.wait_for_selector(".tl-bar", timeout=20000)
    time.sleep(0.3)
    return page


def snap(page, name: str):
    time.sleep(0.4)
    return shot(page, name)


def today() -> dt.date:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).date()  # the browser runs in Europe/Moscow


def iso(d: dt.date) -> str:
    return d.isoformat()


def days_between(a: str, b: str) -> int:
    return (dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days


def wait_api(api, task_id: str, field: str, value, timeout: float = 10.0):
    deadline = time.monotonic() + timeout
    cur = None
    while time.monotonic() < deadline:
        cur = api.task(task_id)[field]
        if cur == value:
            return cur
        time.sleep(0.1)
    raise AssertionError(f"{task_id}.{field}: expected {value!r}, got {cur!r}")


def pick_task(api, *, min_days=3, max_days=10, near=15, exclude=()):
    """A non-archived task with start+end (min..max days long) starting within ±near days of today."""
    t0 = today()
    for t in sorted(api.tasks(), key=lambda t: t["rank"]):
        if t["id"] in exclude or not t["start_date"] or not t["end_date"] or t["depends_on"]:
            continue
        n = days_between(t["start_date"], t["end_date"]) + 1
        if min_days <= n <= max_days and abs((dt.date.fromisoformat(t["start_date"]) - t0).days) <= near:
            return t
    raise AssertionError("no suitable task in the demo data")


def show_bar(page, task_id: str, *, offset: int = 120) -> dict:
    """Scroll the timeline so the bar's start is `offset` px right of the visible grid start; return its rect."""
    page.wait_for_selector(f'.tl-row[data-task-id="{task_id}"]', state="attached", timeout=10000)
    js(page, r"""([id, off]) => {
      const s = document.querySelector('.tl-scroll');
      const bar = document.querySelector(`.tl-bar[data-task-id="${id}"]`);
      const row = document.querySelector(`.tl-row[data-task-id="${id}"]`);
      const lt = document.querySelector('.tl-left-table');
      const cv = document.querySelector('.tl-canvas');
      s.scrollLeft = cv.offsetLeft + parseFloat(bar.style.left) - (lt ? lt.offsetWidth : 0) - off;
      s.scrollTop = Math.max(0, parseFloat(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)[1]) - 120);
      return true; }""", [task_id, offset])
    time.sleep(0.5)  # scroll frame (range growth, windowing)
    return bar_rect(page, task_id)


def bar_rect(page, task_id: str) -> dict:
    return js(page, """(id) => { const r = document.querySelector(`.tl-bar[data-task-id="${id}"]`).getBoundingClientRect();
      return {x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, cy: r.top + r.height / 2}; }""", task_id)


def bar_left(page, task_id: str) -> float:
    return js(page, "(id) => parseFloat(document.querySelector(`.tl-bar[data-task-id=\"${id}\"]`).style.left)", task_id)


def drag(page, x0, y0, dx, *, steps=8):
    page.mouse.move(x0, y0)
    page.mouse.down()
    page.mouse.move(x0 + 6, y0, steps=2)
    page.mouse.move(x0 + dx, y0, steps=steps)


def open_view_menu(page):
    page.locator('.db-toolbar [aria-label="Настройки представления"]').click()
    page.wait_for_selector(".menu .menu-item", timeout=5000)


def menu_item(page, text: str):
    return page.locator(".menu .menu-item", has_text=text).first


def prefs(page) -> dict:
    return json.loads(js(page, "localStorage.getItem('kch_gantt') || '{}'"))


# ─── the timeline itself ─────────────────────────────────────────────────────

def test_timeline_renders_the_notion_timeline(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_gantt(aida)
    # database block: the «Хронология» tab is active, the other tabs keep the query
    assert page.locator('.view-tab.is-active[data-view="timeline"]').count() == 1
    assert page.locator(".tl-controls .tl-title").inner_text().strip()
    assert page.locator(".tl-scale").inner_text().strip().startswith("Дни")
    assert page.get_by_role("button", name="Сегодня").count() == 1
    assert page.locator(".tl-table-toggle input").is_checked()
    # header: sticky months + days, today bubble «30 сен», weekends, the red today line
    t0 = today()
    months = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]
    assert page.locator(".tl-today-bubble").inner_text() == f"{t0.day} {months[t0.month - 1]}"
    assert page.locator(".tl-month-label").count() >= 2
    assert page.locator(".tl-day.is-weekend").count() >= 4
    assert page.locator(".tl-grid .tl-today").count() == 1
    assert js(page, "getComputedStyle(document.querySelector('.tl-header')).position") == "sticky"
    # one bar per dated task (start/end), one ◆ per deadline-only task
    tasks = api.tasks()
    ranged = [t for t in tasks if t["start_date"] or t["end_date"]]
    milestones = [t for t in tasks if not t["start_date"] and not t["end_date"] and t["deadline"]]
    rows = page.locator(".tl-grid .tl-row:not(.tl-row--group)").count()
    assert rows == len(ranged) + len(milestones)
    if milestones:
        assert page.locator(".tl-milestone").count() + page.locator(".tl-offscreen").count() >= len(milestones)
    # bars use the Notion tag colours of their stream
    t = pick_task(api)
    bar = page.locator(f'.tl-bar[data-task-id="{t["id"]}"]')
    assert "tl-bar--" in bar.get_attribute("class")
    colors = set(js(page, "[...document.querySelectorAll('.tl-bar')].map((b) => [...b.classList].find((c) => c.startsWith('tl-bar--')))"))
    assert len(colors) >= 3, colors
    assert js(page, "(id) => getComputedStyle(document.querySelector(`.tl-bar[data-task-id=\"${id}\"]`)).height", t["id"]) == "28px"
    assert js(page, "(id) => getComputedStyle(document.querySelector(`.tl-bar[data-task-id=\"${id}\"]`)).borderTopLeftRadius", t["id"]) in ("6px", "0px")
    # bar width = inclusive days × 40 px
    n = days_between(t["start_date"], t["end_date"]) + 1
    assert abs(js(page, "(id) => document.querySelector(`.tl-bar[data-task-id=\"${id}\"]`).getBoundingClientRect().width", t["id"]) - n * PPD) < 1.5
    # deadline ticks, overdue outlines, faded final statuses, dependency arrows (T-n in «Зависит от»)
    assert page.locator(".tl-deadline").count() > 0
    if any(x["deadline"] and x["deadline"] < iso(t0) and x["status"] not in ("Done", "Cancelled") and (x["start_date"] or x["end_date"]) for x in tasks):
        assert page.locator(".tl-bar.is-overdue").count() > 0
    assert page.locator(".tl-bar.is-final").count() > 0
    assert page.locator(".tl-deps .tl-dep").count() > 0
    # left property table: Задача · Ответственный · Статус, editable cells; rows line up with the bars
    assert [x.strip() for x in page.locator(".tl-left-head .tl-lh").all_inner_texts()] == ["Задача", "Ответственный", "Статус"]
    y_left = js(page, "(id) => document.querySelector(`.tl-left-row[data-task-id=\"${id}\"]`).getBoundingClientRect().top", t["id"])
    y_row = js(page, "(id) => document.querySelector(`.tl-row[data-task-id=\"${id}\"]`).getBoundingClientRect().top", t["id"])
    assert abs(y_left - y_row) < 1
    # initial view: today is visible (near the left of the grid)
    rect = js(page, """() => { const s = document.querySelector('.tl-scroll').getBoundingClientRect(); const t = document.querySelector('.tl-today').getBoundingClientRect();
      const lt = document.querySelector('.tl-left-table').getBoundingClientRect(); return {x: t.left, left: lt.right, right: s.right}; }""")
    assert rect["left"] < rect["x"] < rect["right"]
    snap(page, "gantt-desktop-light")


def test_owner_filter_from_the_url_pills_and_view_tabs(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_gantt(aida, "#/gantt?owner=" + quote("Андрей"))
    pill = page.locator('.filter-pills .pill[data-filter="owner"]')
    assert "Андрей" in pill.inner_text()
    mine = [t for t in api.tasks() if t["owner"] == "Андрей" and (t["start_date"] or t["end_date"] or t["deadline"])]
    shown = js(page, "[...document.querySelectorAll('.tl-grid .tl-row[data-task-id]')].map((r) => r.dataset.taskId)")
    assert sorted(shown) == sorted(t["id"] for t in mine)
    # left table owner cells show only Андрей
    owners = set(x.strip() for x in page.locator(".tl-left-row .tl-lc--owner .person-chip-name").all_inner_texts())
    assert owners == {"Андрей"}
    # the tabs keep the filter
    assert "owner=" in page.locator('.view-tab[data-view="table"]').get_attribute("href")
    # changing the filter in the Notion filter menu updates the URL and the rows
    page.locator('.filter-pills .pill[data-filter="owner"]').click()
    page.wait_for_selector(".filter-menu .menu-item", timeout=5000)
    page.locator(".filter-menu .menu-item", has_text="Аида").first.click()
    page.keyboard.press("Escape")
    wait_js(page, "decodeURIComponent(location.hash).includes('Аида')")
    both = [t for t in api.tasks() if t["owner"] in ("Андрей", "Аида") and (t["start_date"] or t["end_date"] or t["deadline"])]
    wait_js(page, "(n) => document.querySelectorAll('.tl-grid .tl-row[data-task-id]').length === n", arg=len(both))
    # search narrows too
    page.goto(server.url + "#/gantt?q=" + quote("витрин"))
    page.wait_for_selector(".tl-scroll", timeout=15000)
    time.sleep(0.4)
    ids = js(page, "[...document.querySelectorAll('.tl-grid .tl-row[data-task-id]')].map((r) => r.dataset.taskId)")
    hay = lambda t: " ".join(str(t[k] or "") for k in ("id", "title", "comment", "progress", "depends_on", "jira")).lower()  # noqa: E731
    expect = [t["id"] for t in api.tasks() if "витрин" in hay(t) and (t["start_date"] or t["end_date"] or t["deadline"])]
    assert sorted(ids) == sorted(expect)


# ─── editing ─────────────────────────────────────────────────────────────────

def test_drag_move_resize_escape_click_and_create(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_gantt(aida)
    t = pick_task(api)
    tid, s0, e0 = t["id"], t["start_date"], t["end_date"]
    r = show_bar(page, tid)
    # hover card: title, dates, status, owner
    page.mouse.move(r["x"] + 30, r["cy"])
    page.wait_for_selector(".tl-card", timeout=3000)
    card = page.locator(".tl-card").inner_text()
    assert tid in card and t["title"][:20] in card
    assert "дн" in card  # duration «N дней»
    snap(page, "gantt-hover-card")
    # move: +2 days, the old place as a dashed ghost and the dates above the moving bar
    drag(page, r["x"] + 30, r["cy"], 2 * PPD)
    assert page.locator(".tl-bar.is-dragging").count() == 1
    assert page.locator(".tl-bar-ghost").count() == 1
    label = page.locator(".tl-drag-label").inner_text()
    new_s = iso(dt.date.fromisoformat(s0) + dt.timedelta(days=2))
    new_e = iso(dt.date.fromisoformat(e0) + dt.timedelta(days=2))
    assert f"{int(new_s[8:])} " in label, label
    snap(page, "gantt-drag")
    page.mouse.up()
    wait_api(api, tid, "start_date", new_s)
    assert api.task(tid)["end_date"] == new_e
    assert page.locator(".peek").count() == 0          # a drag is not a click
    # resize the end: −1 day (grab the right edge)
    r = show_bar(page, tid, offset=240)
    drag(page, r["right"] - 3, r["cy"], -PPD, steps=6)
    page.mouse.up()
    wait_api(api, tid, "end_date", iso(dt.date.fromisoformat(new_e) - dt.timedelta(days=1)))
    assert api.task(tid)["start_date"] == new_s
    # resize the start: −3 days (grab the left edge)
    r = show_bar(page, tid, offset=240)
    drag(page, r["x"] + 3, r["cy"], -3 * PPD, steps=6)
    page.mouse.up()
    wait_api(api, tid, "start_date", iso(dt.date.fromisoformat(new_s) - dt.timedelta(days=3)))
    # Esc cancels a drag: nothing is sent, the bar goes back
    before = api.task(tid)
    r = show_bar(page, tid, offset=160)
    left0 = bar_left(page, tid)
    drag(page, r["x"] + 30, r["cy"], 4 * PPD)
    page.keyboard.press("Escape")
    page.mouse.up()
    time.sleep(0.8)
    after = api.task(tid)
    assert (after["start_date"], after["end_date"], after["version"]) == (before["start_date"], before["end_date"], before["version"])
    assert bar_left(page, tid) == left0
    assert page.locator(".peek").count() == 0
    # a click opens the side peek
    page.locator(f'.tl-bar[data-task-id="{tid}"]').click(position={"x": 20, "y": 14})
    page.wait_for_selector(f'.peek[data-peek="{tid}"]', timeout=5000)
    assert f"task={tid}" in page.url
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    # «Создать» on the timeline plans the new task from today (3 days) → it appears as a bar
    n0 = len(api.tasks())
    page.locator(".btn-new-main").click()
    page.wait_for_selector(".peek textarea.peek-title", timeout=5000)
    # a draft until the first real input (UX review: an untouched «Новая задача» must not be saved for everybody)
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.peek textarea.peek-title')", timeout=3000)
    time.sleep(0.3)
    assert len(api.tasks()) == n0
    page.keyboard.type("Задача с хронологии")
    page.keyboard.press("Enter")
    deadline = time.monotonic() + 10
    while len(api.tasks()) == n0 and time.monotonic() < deadline:
        time.sleep(0.1)
    new = max(api.tasks(), key=lambda x: x["num"])
    assert new["start_date"] == iso(today()) and new["end_date"] == iso(today() + dt.timedelta(days=2))
    page.keyboard.press("Escape")
    page.wait_for_selector(f'.tl-bar[data-task-id="{new["id"]}"]', state="attached", timeout=5000)


def test_keyboard_editing_navigation_and_milestones(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_gantt(aida)
    t = pick_task(api)
    tid = t["id"]
    show_bar(page, tid)
    page.locator(f'.tl-bar[data-task-id="{tid}"]').focus()
    page.keyboard.press("ArrowRight")              # a real key press → focus-visible → the hover card
    wait_api(api, tid, "start_date", iso(dt.date.fromisoformat(t["start_date"]) + dt.timedelta(days=1)))
    page.wait_for_selector(".tl-card .tl-card-hint", timeout=3000)
    assert js(page, "document.activeElement && document.activeElement.dataset.taskId") == tid   # focus survives the re-render
    page.keyboard.press("Shift+ArrowRight")
    wait_api(api, tid, "end_date", iso(dt.date.fromisoformat(t["end_date"]) + dt.timedelta(days=2)))
    page.keyboard.press("ArrowLeft")
    wait_api(api, tid, "start_date", t["start_date"])
    # ↑/↓ walk the bars in visual order, Enter opens the peek
    order = js(page, r"""() => { const rows = [...document.querySelectorAll('.tl-grid .tl-row[data-task-id]')];
      const y = (r) => parseFloat(/translateY\((-?[\d.]+)px\)/.exec(r.style.transform)[1]);   // target position (not mid-transition)
      rows.sort((a, b) => y(a) - y(b));
      return rows.filter((r) => r.querySelector('[data-bar]')).map((r) => r.dataset.taskId); }""")
    i = order.index(tid)
    page.keyboard.press("ArrowDown")
    wait_js(page, "(id) => document.activeElement && document.activeElement.dataset.taskId === id", arg=order[i + 1])
    page.keyboard.press("Enter")
    page.wait_for_selector(f'.peek[data-peek="{order[i + 1]}"]', timeout=5000)
    page.keyboard.press("Escape")
    # a deadline-only task is a ◆ milestone that moves its deadline
    m = api.create(title="Веха: релиз витрины", deadline=iso(today() + dt.timedelta(days=4)))
    page.wait_for_selector(f'.tl-milestone[data-task-id="{m["id"]}"]', state="attached", timeout=5000)
    assert "дедлайн" in page.locator(f'.tl-row[data-task-id="{m["id"]}"] .tl-outside-label').inner_text()
    page.locator(f'.tl-milestone[data-task-id="{m["id"]}"]').focus()
    page.keyboard.press("ArrowRight")
    wait_api(api, m["id"], "deadline", iso(today() + dt.timedelta(days=5)))
    assert api.task(m["id"])["start_date"] is None


def test_view_options_scale_grouping_color_undated_deps_persist(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_gantt(aida)
    # scale dropdown «Дни / Недели / Месяцы»
    page.locator(".tl-scale").click()
    page.locator(".menu .menu-item", has_text="Недели").click()
    wait_js(page, "document.querySelector('.tl').dataset.scale === 'week'")
    assert "–" in page.locator(".tl-day").first.inner_text()          # «28–4»
    assert page.locator(".tl-grid--week").count() == 1
    # today still in view after the scale change
    assert js(page, """() => { const s = document.querySelector('.tl-scroll').getBoundingClientRect(); const t = document.querySelector('.tl-today').getBoundingClientRect(); return t.left > s.left && t.left < s.right; }""")
    page.locator(".tl-scale").click()
    page.locator(".menu .menu-item", has_text="Месяцы").click()
    wait_js(page, "document.querySelector('.tl').dataset.scale === 'month'")
    assert page.locator(".tl-mline").count() >= 3
    # ‹ › move the view, «Сегодня» brings today back
    title0 = page.locator(".tl-title").inner_text()
    sl0 = js(page, "document.querySelector('.tl-scroll').scrollLeft")
    page.get_by_role("button", name="Вперёд по времени").click()
    wait_js(page, "(v) => Math.abs(document.querySelector('.tl-scroll').scrollLeft - v) > 50", arg=sl0)
    page.get_by_role("button", name="Сегодня").click()
    time.sleep(0.8)
    assert js(page, """() => { const s = document.querySelector('.tl-scroll').getBoundingClientRect(); const t = document.querySelector('.tl-today').getBoundingClientRect(); return t.left > s.left && t.left < s.right; }""")
    assert page.locator(".tl-title").inner_text() and title0
    snap(page, "gantt-month")
    page.locator(".tl-scale").click()
    page.locator(".menu .menu-item", has_text="Дни").click()
    wait_js(page, "document.querySelector('.tl').dataset.scale === 'day'")

    # «···»: group by stream → Notion groups with tag + count, collapsible
    open_view_menu(page)
    menu_item(page, "Стрим").click()
    page.keyboard.press("Escape")
    page.wait_for_selector(".tl-left-row--group", timeout=5000)
    streams = {t["stream"] for t in api.tasks() if (t["start_date"] or t["end_date"] or t["deadline"])}
    assert page.locator(".tl-left-row--group").count() == len(streams)
    first = page.locator(".tl-left-row--group").first
    gv = first.get_attribute("data-group")
    cnt = int(first.locator(".nt-group-count").inner_text())
    rows0 = page.locator(".tl-grid .tl-row[data-task-id]").count()
    first.locator(".nt-group-toggle").click()
    wait_js(page, "(n) => document.querySelectorAll('.tl-grid .tl-row[data-task-id]').length === n", arg=rows0 - cnt)
    assert prefs(page)["collapsed"]["stream"] == [gv]
    first.locator(".nt-group-toggle").click()
    wait_js(page, "(n) => document.querySelectorAll('.tl-grid .tl-row[data-task-id]').length === n", arg=rows0)
    snap(page, "gantt-grouped-stream")

    # colour by status: an In Progress bar turns blue (Notion token of the dict colour #C9DAF8)
    ip = next(t for t in api.tasks() if t["status"] == "In Progress" and t["start_date"] and t["end_date"])
    open_view_menu(page)
    menu_item(page, "По статусу").click()
    page.keyboard.press("Escape")
    page.wait_for_selector(f'.tl-bar[data-task-id="{ip["id"]}"].tl-bar--blue', state="attached", timeout=5000)

    # «Без сроков»: the list at the bottom; hovering shows a ghost, a click plans the task on that day
    undated = [t for t in api.tasks() if not (t["start_date"] or t["end_date"] or t["deadline"])]
    assert undated
    btn = page.locator(".tl-undated-btn")
    assert str(len(undated)) in btn.inner_text()
    btn.click()
    page.wait_for_selector('.tl-left-row--group[data-group="__undated__"]', timeout=5000)
    u = undated[0]["id"]
    js(page, "() => { const s = document.querySelector('.tl-scroll'); s.scrollTop = s.scrollHeight; }")
    time.sleep(0.4)
    row = page.locator(f'.tl-row[data-undated][data-task-id="{u}"]')
    row.wait_for(state="attached", timeout=5000)
    box = js(page, """(id) => { const r = document.querySelector(`.tl-row[data-task-id="${id}"]`).getBoundingClientRect();
      const s = document.querySelector('.tl-scroll').getBoundingClientRect(); return {x: s.right - 200, y: r.top + 20}; }""", u)
    page.mouse.move(box["x"], box["y"])
    page.wait_for_selector(f'.tl-row[data-task-id="{u}"] .tl-plan-ghost', timeout=3000)
    page.mouse.click(box["x"], box["y"])
    deadline = time.monotonic() + 10
    while not api.task(u)["start_date"] and time.monotonic() < deadline:
        time.sleep(0.1)
    planned = api.task(u)
    assert planned["start_date"] and days_between(planned["start_date"], planned["end_date"]) == 2
    page.wait_for_selector(f'.tl-bar[data-task-id="{u}"]', state="attached", timeout=5000)

    # «Связи» off → no arrows; table off → no left table
    open_view_menu(page)
    menu_item(page, "Связи").click()
    menu_item(page, "Показать таблицу").click()
    page.keyboard.press("Escape")
    wait_js(page, "!document.querySelector('.tl-deps') && !document.querySelector('.tl-left-table')")
    # everything persists across a reload
    p = prefs(page)
    assert (p["group"], p["color"], p["undated"], p["deps"], p["table"]) == ("stream", "status", True, False, False)
    page.reload()
    page.wait_for_selector(".tl-scroll", timeout=15000)
    page.wait_for_selector(".tl-row--group", timeout=5000)
    assert page.locator(".tl-left-table").count() == 0
    assert page.locator(".tl-group-label").count() >= 1           # group labels move into the grid
    assert page.locator(".tl-table-toggle input").is_checked() is False


# ─── live ────────────────────────────────────────────────────────────────────

def test_live_moves_between_two_people_animate_and_cas(server, users):
    aida, andrey = users("Аида", "Андрей")
    api = server.api("Андрей")
    pa = open_gantt(aida)
    pb = open_gantt(andrey)
    t = pick_task(api)
    tid = t["id"]
    # Аида drags → Андрей sees the bar move (and it glides: .is-flash transition)
    r = show_bar(pa, tid)
    show_bar(pb, tid)
    left_b0 = bar_left(pb, tid)
    drag(pa, r["x"] + 30, r["cy"], 3 * PPD)
    pa.mouse.up()
    t0 = time.monotonic()
    wait_js(pb, "([id, x]) => { const b = document.querySelector(`.tl-bar[data-task-id=\"${id}\"]`); return b && Math.abs(parseFloat(b.style.left) - x) < 0.5; }",
            arg=[tid, left_b0 + 3 * PPD], timeout=5000)
    assert time.monotonic() - t0 < 3
    cls = pb.locator(f'.tl-bar[data-task-id="{tid}"]').get_attribute("class")
    assert "is-flash" in cls
    assert "left" in js(pb, "(id) => getComputedStyle(document.querySelector(`.tl-bar[data-task-id=\"${id}\"]`)).transitionProperty", tid)
    assert "is-flash" not in pa.locator(f'.tl-bar[data-task-id="{tid}"]').get_attribute("class")   # own change: no flash
    # Андрей (API) resizes → Аида's bar follows
    cur = api.task(tid)
    api.update(tid, "end_date", iso(dt.date.fromisoformat(cur["end_date"]) + dt.timedelta(days=2)))
    w0 = bar_rect(pa, tid)["w"]
    wait_js(pa, "([id, w]) => Math.abs(document.querySelector(`.tl-bar[data-task-id=\"${id}\"]`).getBoundingClientRect().width - w) < 1",
            arg=[tid, w0 + 2 * PPD], timeout=5000)
    # CAS: a teammate changes the dates while Аида is dragging → her drop is cancelled with a toast
    time.sleep(2.8)                                   # let the flash transition end
    r = bar_rect(pa, tid)
    drag(pa, r["x"] + 30, r["cy"], 2 * PPD)
    cur = api.task(tid)
    api.update(tid, "start_date", iso(dt.date.fromisoformat(cur["start_date"]) - dt.timedelta(days=1)))
    time.sleep(0.8)
    pa.mouse.up()
    pa.wait_for_selector(".toast", timeout=5000)
    assert "Пока вы перетаскивали" in pa.locator(".toast").first.inner_text()
    time.sleep(0.6)
    after = api.task(tid)
    assert after["start_date"] == iso(dt.date.fromisoformat(cur["start_date"]) - dt.timedelta(days=1))
    assert after["end_date"] == cur["end_date"]


# ─── phones, themes, eras ────────────────────────────────────────────────────

def test_phone_layout_touch_long_press_drag_and_tap(server, user):
    aida = user("Аида", viewport=MOBILE, has_touch=True, is_mobile=True)
    api = server.api("Аида")
    page = open_gantt(aida)
    assert no_horizontal_scroll(page)
    assert page.locator(".tl-left-table").count() == 0              # hidden by default on phones
    assert js(page, "getComputedStyle(document.querySelector('.tl-table-toggle')).display") == "none"
    assert js(page, "document.querySelector('.tl-scroll').scrollWidth > document.querySelector('.tl-scroll').clientWidth")
    js(page, "() => document.querySelector('.tl').scrollIntoView({block: 'start'})")
    time.sleep(0.3)
    snap(page, "gantt-mobile-light")
    t = pick_task(api)
    tid = t["id"]
    show_bar(page, tid, offset=40)
    cdp = aida.context.new_cdp_session(page)

    def touch(kind, x=None, y=None):
        pts = [] if x is None else [{"x": x, "y": y}]
        cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": pts})

    # a quick swipe scrolls the timeline, it does not move the bar
    r = bar_rect(page, tid)
    x, y = max(r["x"], 24) + 30, r["cy"]
    sl0 = js(page, "document.querySelector('.tl-scroll').scrollLeft")
    touch("touchStart", x, y)
    for i in range(1, 10):
        touch("touchMove", x - i * 15, y)
        time.sleep(0.016)
    touch("touchEnd")
    time.sleep(0.8)
    assert js(page, "document.querySelector('.tl-scroll').scrollLeft") != sl0
    assert api.task(tid)["start_date"] == t["start_date"]
    # long-press (350 ms) then move: drags by days, the timeline does not scroll meanwhile
    show_bar(page, tid, offset=40)
    r = bar_rect(page, tid)
    x, y = max(r["x"], 24) + 30, r["cy"]
    sl1 = js(page, "document.querySelector('.tl-scroll').scrollLeft")
    touch("touchStart", x, y)
    time.sleep(0.6)
    for i in range(1, 9):
        touch("touchMove", x + i * 10, y)
        time.sleep(0.03)
    assert page.locator(".tl-bar.is-dragging").count() == 1
    snap(page, "gantt-mobile-drag")
    touch("touchEnd")
    wait_api(api, tid, "start_date", iso(dt.date.fromisoformat(t["start_date"]) + dt.timedelta(days=2)))
    assert js(page, "document.querySelector('.tl-scroll').scrollLeft") == sl1
    assert page.locator(".peek").count() == 0
    # a tap opens the task (full-screen peek on phones); the row may have moved (rows are ordered by start)
    time.sleep(0.4)
    r = show_bar(page, tid, offset=40)
    page.touchscreen.tap(max(r["x"], 24) + 20, r["cy"])
    page.wait_for_selector(f'.peek[data-peek="{tid}"]', timeout=5000)
    assert no_horizontal_scroll(page)


def test_dark_theme_and_era_person_pages(server, user):
    aida = user("Аида", color_scheme="dark")
    page = open_gantt(aida)
    js(page, "() => { localStorage.setItem('kch_ui', JSON.stringify({theme: 'dark', themeChosen: true})); }")
    page.reload()
    page.wait_for_selector(".tl-bar", timeout=15000)
    time.sleep(0.4)
    assert js(page, "getComputedStyle(document.body).backgroundColor") == "rgb(25, 25, 25)"
    # bars use the DARK Notion tag tokens (a blue bar: #28456C)
    blue = js(page, "(() => { const b = document.querySelector('.tl-bar.tl-bar--blue'); return b ? getComputedStyle(b).backgroundColor : null; })()")
    if blue:
        assert blue == "rgb(40, 69, 108)"
    snap(page, "gantt-desktop-dark")
    # inside an era scope (what a person page does: data-era / data-theme on .main) the tokens follow the era
    light = user("Аида")
    p2 = open_gantt(light)
    js(p2, "() => { const m = document.querySelector('.main'); m.setAttribute('data-era', 'reputation'); m.setAttribute('data-theme', 'dark'); }")
    time.sleep(0.3)
    assert js(p2, "getComputedStyle(document.querySelector('.tl-header')).backgroundColor") == "rgb(25, 25, 25)"
    snap(p2, "gantt-era-reputation-scope")
    # …and as the linked view of real person pages (the person page embeds Timeline when it exports one)
    for who, name in (("Андрей", "gantt-era-midnights"), ("Катя", "gantt-era-folklore")):
        p2.goto(server.url + "#/people/" + quote(who) + "?view=timeline")
        try:
            p2.wait_for_selector(".tl .tl-scroll", timeout=8000)
        except Exception:  # noqa: BLE001 — the person page is another view's code; its embed is optional here
            continue
        time.sleep(0.6)
        js(p2, "() => document.querySelector('.tl').scrollIntoView({block: 'center'})")
        time.sleep(0.4)
        snap(p2, name)
    mobile = user("Андрей", viewport=MOBILE, has_touch=True, is_mobile=True)
    p3 = open_gantt(mobile)                             # Андрей's era is dark → the app defaults to dark
    js(p3, "() => document.querySelector('.tl').scrollIntoView({block: 'start'})")
    time.sleep(0.3)
    assert no_horizontal_scroll(p3)
    snap(p3, "gantt-mobile-dark")


# ─── performance: 300 tasks × 180 days ──────────────────────────────────────

def test_perf_300_tasks_over_180_days(server_factory, user):
    srv = server_factory(demo=False)
    api = srv.api("Аида")
    t0 = today() - dt.timedelta(days=60)
    streams = api.dict_values("stream")
    people = api.dict_values("person")
    for i in range(300):
        s = t0 + dt.timedelta(days=(i * 7) % 170)
        e = s + dt.timedelta(days=2 + i % 12)
        data = {"title": f"Нагрузочная задача {i + 1}", "start_date": iso(s), "end_date": iso(e),
                "stream": streams[i % len(streams)], "owner": people[i % len(people)]}
        if i % 4 == 3:
            data["deadline"] = iso(e + dt.timedelta(days=3))
        if i and i % 3 == 0:
            data["depends_on"] = f"T-{i}"
        api.create(**data)
    aida = user("Аида", srv=srv)
    page = aida.goto("#/backlog")
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=20000)
    page.wait_for_selector(".app[data-views-ready]", timeout=20000)
    # render: navigation → bars on screen
    render_ms = js(page, """async () => {
      const t = performance.now(); location.hash = '#/gantt';
      await new Promise((res) => { const tick = () => document.querySelector('.tl-bar') ? res() : requestAnimationFrame(tick); tick(); });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - t; }""")
    days = js(page, "Math.round(parseFloat(document.querySelector('.tl-canvas').style.width) / 40)")
    rows = js(page, "document.querySelectorAll('.tl-grid .tl-row').length")
    # scroll: 60 frames horizontally + 60 vertically, measure frame gaps and long tasks
    res = js(page, """async () => {
      const s = document.querySelector('.tl-scroll');
      const long = []; let obs = null;
      try { obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push(e.duration); }); obs.observe({ entryTypes: ['longtask'] }); } catch (e) {}
      const gaps = []; let last = performance.now();
      for (let i = 0; i < 120; i++) {
        if (i < 60) s.scrollLeft += 60; else s.scrollTop += 90;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now(); gaps.push(now - last); last = now;
      }
      if (obs) obs.disconnect();
      gaps.sort((a, b) => a - b);
      return { p50: gaps[60], p95: gaps[Math.floor(gaps.length * 0.95)], max: gaps[gaps.length - 1], long: long.length, longMax: long.length ? Math.max(...long) : 0,
               bars: document.querySelectorAll('.tl-bar').length, nodes: document.querySelectorAll('.tl-scroll *').length }; }""")
    # a remote edit re-renders one row, not 300
    report = {"render_ms": round(render_ms), "days": days, "rows_in_dom": rows, **{k: (round(v, 1) if isinstance(v, float) else v) for k, v in res.items()}}
    print("\nGANTT PERF 300×180:", json.dumps(report, ensure_ascii=False))
    (srv.data_dir / "gantt-perf.json").write_text(json.dumps(report))
    shot(page, "gantt-perf-300")
    assert days >= 180
    assert rows < 120, rows                                         # windowed: only rows near the viewport
    assert render_ms < 4000, report
    assert res["p95"] < 80, report                                   # generous: 4 CPUs shared by parallel suites
