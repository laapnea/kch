"""«Статистика» (#/stats) in a real browser: the KPI cards and every block equal counts computed independently here
from api/bootstrap with the sheet semantics («Дашборд» / «Нагрузка»: archived excluded unless «С архивом»; active =
total − final; overdue = deadline < today and not final; «Дедлайн ≤ 7 дн.» = today ≤ deadline ≤ today + 7; «Без сроков»
= empty «Начало»; the flow chart counts archived closures too, the «Закрыто за неделю» card only «С архивом»), the URL-synced filter pills, card / bar / quality /
workload links into the table, hover tooltips + keyboard crosshair + table views, live updates in two contexts,
light / dark / dark-era / phone layouts. Console errors / CSP violations fail every test (conftest collector).

Screenshots (stats-*.png) go to $KCH_E2E_SHOTS.
Run: python -m pytest -q -m e2e tests/e2e/test_stats.py
"""

from __future__ import annotations

import datetime as dt
import re
import time
from collections import Counter
from urllib.parse import parse_qs, unquote, urlsplit
from zoneinfo import ZoneInfo

import pytest

from .helpers import MOBILE, js_function, no_horizontal_scroll, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18130, 18140)
MSK = ZoneInfo("Europe/Moscow")  # the browser contexts run in Europe/Moscow (helpers.User)
NONE = "__none__"
CARDS = ["active", "inProgress", "blocked", "review", "overdue", "dueWeek", "closedThisWeek"]
LIGHT_SLOT1, DARK_SLOT1 = "#865EB1", "#8559B2"


# ─── independent reference implementation of the sheet semantics ─────────────

def today() -> dt.date:
    return dt.datetime.now(MSK).date()


def local_day(ts: str | None) -> dt.date | None:
    if not ts:
        return None
    return dt.datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(MSK).date()


def role(status: str | None, final: set[str]) -> str:
    if not status:
        return "none"
    if status in final:
        return "done"
    s = status.lower()
    if re.search(r"block|блок", s):
        return "blocked"
    if re.search(r"review|ревью|провер|согласов", s):
        return "review"
    if re.search(r"progress|в работе|работ", s):
        return "progress"
    return "other"


def expected(boot: dict, *, stream: list[str] | None = None, owner: list[str] | None = None,
             include_archived: bool = False) -> dict:
    final = {d["value"] for d in boot["dicts"]["status"] if d["final"]}
    t0 = today()

    def listed(values, v):
        return not values or (v if v else NONE) in values

    scoped = [t for t in boot["tasks"] if listed(stream, t["stream"]) and listed(owner, t["owner"])]
    live = scoped if include_archived else [t for t in scoped if not t["archived"]]

    def d(s):
        return dt.date.fromisoformat(s) if s else None

    def open_(t):
        return t["status"] not in final and not t["archived"]

    def overdue(t):
        return open_(t) and t["deadline"] is not None and d(t["deadline"]) < t0

    def due_week(t):
        return open_(t) and t["deadline"] is not None and 0 <= (d(t["deadline"]) - t0).days <= 7

    monday = t0 - dt.timedelta(days=t0.weekday())
    first = monday - dt.timedelta(weeks=11)
    done = sum(1 for t in live if t["status"] in final)
    roles = Counter(role(t["status"], final) for t in live)
    closed_days = [local_day(t["closed_at"]) for t in scoped if t["closed_at"] and t["status"] in final]
    created_days = [local_day(t["created_at"]) for t in scoped]
    # the «Закрыто за неделю» card follows the page scope (archived only «С архивом»), the flow chart is history
    closed_live = [local_day(t["closed_at"]) for t in live if t["closed_at"] and t["status"] in final]
    created_live = [local_day(t["created_at"]) for t in live]
    weeks = [first + dt.timedelta(weeks=i) for i in range(12)]

    def per_week(days):
        return [sum(1 for x in days if x and w <= x <= min(w + dt.timedelta(days=6), t0)) for w in weeks]

    workload: dict[str, dict] = {}
    for t in live:
        row = workload.setdefault(t["owner"] or NONE, Counter())
        row["total"] += 1
        row["done"] += t["status"] in final
        row["active"] += t["status"] not in final
        row["noStatus"] += not t["status"]
        row["overdue"] += overdue(t)
        row["dueWeek"] += due_week(t)
    return {
        "cards": {
            "active": len(live) - done,
            "inProgress": roles["progress"],
            "blocked": roles["blocked"],
            "review": roles["review"],
            "overdue": sum(1 for t in live if overdue(t)),
            "dueWeek": sum(1 for t in live if due_week(t)),
            "closedThisWeek": sum(1 for x in closed_live if x and monday <= x <= t0),
        },
        "total": len(live),
        "byStatus": Counter(t["status"] or NONE for t in live),
        "workload": workload,
        "quality": {
            "noStatus": sum(1 for t in live if not t["status"]),
            "noStream": sum(1 for t in live if not t["stream"]),
            "noOwner": sum(1 for t in live if not t["owner"]),
            "noDates": sum(1 for t in live if not t["start_date"]),
            "deadlineBeforeEnd": sum(1 for t in live if t["deadline"] and t["end_date"] and t["deadline"] < t["end_date"]),
            "endBeforeStart": sum(1 for t in live if t["start_date"] and t["end_date"] and t["end_date"] < t["start_date"]),
            "archived": sum(1 for t in scoped if t["archived"]),
        },
        "created": per_week(created_days),
        "closed": per_week(closed_days),
        "createdThisWeek": sum(1 for x in created_live if x and monday <= x <= t0),
    }


# ─── page helpers ────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def open_stats(u, hash_: str = "#/stats"):
    page = u.goto(hash_)
    page.wait_for_selector(".app .main", timeout=20000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=20000)
    page.wait_for_selector(".stats-kpis .stat-card", timeout=20000)
    page.wait_for_selector(".app[data-views-ready]", timeout=20000)
    return page


def cards(page) -> dict[str, int]:
    return js(page, """() => Object.fromEntries([...document.querySelectorAll('.stat-card[data-stat]')]
        .map((c) => [c.dataset.stat, Number(c.querySelector('.stat-value').textContent)]))""")


def wait_cards(page, want: dict[str, int], timeout: float = 15000):
    try:
        wait_js(page, """(want) => { const got = Object.fromEntries([...document.querySelectorAll('.stat-card[data-stat]')]
            .map((c) => [c.dataset.stat, Number(c.querySelector('.stat-value').textContent)]));
            return Object.entries(want).every(([k, v]) => got[k] === v); }""", arg=want, timeout=timeout)
    except Exception:  # pragma: no cover — show the diff
        assert cards(page) == want
    return cards(page)


def hash_query(page) -> tuple[str, dict[str, list[str]]]:
    frag = urlsplit(page.url).fragment
    path, _, q = frag.partition("?")
    return unquote(path), {k: v[0].split(",") if k in {"stream", "owner", "status"} else v for k, v in parse_qs(q).items()}


def snap(page, name: str):
    time.sleep(0.35)
    return shot(page, name)


def set_theme(u, theme: str):
    u.context.add_init_script(f"localStorage.setItem('kch_ui', JSON.stringify({{theme:'{theme}', themeChosen:true}}))")


# ─── tests ───────────────────────────────────────────────────────────────────

def test_cards_and_blocks_equal_counts_computed_from_bootstrap(server, user):
    aida = user("Аида")
    page = open_stats(aida)
    boot = server.api("Аида").bootstrap()
    exp = expected(boot)
    assert cards(page) == exp["cards"]
    assert page.locator(".stats-count").inner_text().startswith(f"{exp['total']} ")
    hero = page.locator('.stat-card[data-stat="active"]')
    assert "stat-card--hero" in hero.get_attribute("class")
    assert f"из {exp['total']} " in hero.locator(".stat-sub").inner_text()

    # «Задачи по статусам»: one bar per status (dict order), value at the tip
    bars = js(page, """() => [...document.querySelectorAll('.viz-hbar-row')].map((r) => [r.dataset.key,
        Number(r.querySelector('.viz-hbar-val').textContent)])""")
    statuses = [d["value"] for d in boot["dicts"]["status"]]
    assert [k for k, _ in bars][: len(statuses)] == statuses
    for key, value in bars:
        assert value == exp["byStatus"].get(key, 0), key
    assert sum(v for _, v in bars) == exp["total"]

    # «Нагрузка по исполнителям»: every row, every column
    rows = js(page, """() => [...document.querySelectorAll('.stats-workload tbody tr')].map((r) => [r.dataset.person,
        Object.fromEntries([...r.querySelectorAll('td[data-col]')].map((c) => [c.dataset.col, Number(c.textContent.trim())]))])""")
    active_people = [d["value"] for d in boot["dicts"]["person"] if d["active"]]
    assert [p for p, _ in rows][: len(active_people)] == active_people
    for person, got in rows:
        want = exp["workload"].get(person, Counter())
        assert got == {k: want.get(k, 0) for k in ("total", "active", "noStatus", "overdue", "dueWeek", "done")}, person
    foot = js(page, "() => [...document.querySelectorAll('.stats-workload tfoot td')].map((c) => Number(c.textContent))")
    assert foot[0] == exp["total"] and foot[1] == exp["cards"]["active"]

    # «Качество данных»
    quality = js(page, """() => Object.fromEntries([...document.querySelectorAll('.stats-qrow')].map((r) => [r.dataset.quality,
        Number(r.querySelector('.stats-qval').textContent)]))""")
    assert quality == exp["quality"]

    # «Поток»: the table view of the weekly flow
    page.locator('[data-section="stats-flow"] [data-view-mode="table"]').click()
    flow = js(page, """() => [...document.querySelectorAll('[data-section="stats-flow"] tbody tr')].map((r) =>
        [...r.querySelectorAll('td')].map((c) => Number(c.textContent)))""")
    assert [c for c, _ in flow] == exp["created"]
    assert [c for _, c in flow] == exp["closed"]
    assert page.locator('[data-section="stats-flow"] tbody tr').last.locator("th").inner_text() == "Эта неделя"

    # «Стримы × статусы» table view: the matrix sums back to the totals
    page.locator('[data-section="stats-matrix"] [data-view-mode="table"]').click()
    heat = page.locator(".viz-heat")
    heat.wait_for(timeout=5000)
    assert int(heat.locator("tfoot td").last.inner_text()) == exp["total"]
    col_totals = [int(x) for x in heat.locator("tfoot td").all_inner_texts()[:-1]]
    assert sum(col_totals) == exp["total"]
    assert heat.locator("td.viz-heat-4").count() >= 1  # the max cell gets the darkest step


def test_filter_pills_archive_toggle_and_links_into_the_table(server, user):
    aida = user("Аида")
    page = open_stats(aida)
    boot = server.api("Аида").bootstrap()

    # «Стрим ▾» → Notion checklist → КЧ ММ (URL-synced, every block re-renders against the slice)
    page.locator('.stats-filters .pill[data-filter="stream"]').click()
    page.get_by_role("menuitemcheckbox", name="КЧ ММ", exact=True).click()
    page.keyboard.press("Escape")
    page.wait_for_function("() => new URLSearchParams(location.hash.split('?')[1] || '').get('stream') === 'КЧ ММ'", timeout=5000)
    wait_cards(page, expected(boot, stream=["КЧ ММ"])["cards"])
    assert "pill--active" in page.locator('.stats-filters .pill[data-filter="stream"]').get_attribute("class")
    assert "КЧ ММ" in page.locator('.stats-filters .pill[data-filter="stream"]').inner_text()
    assert page.locator(".viz-stack-row").count() == 1

    # «С архивом»
    page.locator('.stats-filters .pill[data-filter="archived"]').click()
    page.wait_for_function("() => location.hash.includes('archived=show')", timeout=5000)
    exp = expected(boot, stream=["КЧ ММ"], include_archived=True)
    wait_cards(page, exp["cards"])
    assert page.locator('.stats-filters .pill[data-filter="archived"]').get_attribute("aria-pressed") == "true"
    assert "учитываются" in page.locator(".page-desc").inner_text()

    # card → the table filtered the same way
    page.locator('.stat-card[data-stat="overdue"]').click()
    page.wait_for_function("() => location.hash.startsWith('#/backlog')", timeout=5000)
    path, q = hash_query(page)
    assert path == "/backlog"
    assert q["stream"] == ["КЧ ММ"] and q["archived"] == ["show"] and q["overdue"] == ["1"]
    page.go_back()
    page.wait_for_selector(".stats-kpis", timeout=10000)

    page.locator('.stat-card[data-stat="blocked"]').click()
    page.wait_for_function("() => location.hash.startsWith('#/backlog')", timeout=5000)
    _, q = hash_query(page)
    assert q["status"] == [s for s in (d["value"] for d in boot["dicts"]["status"]) if role(s, set()) == "blocked"]
    page.go_back()
    page.wait_for_selector(".stats-kpis", timeout=10000)

    # «Сбросить»
    page.locator(".stats-reset").click()
    page.wait_for_function("() => !location.hash.includes('stream=') && !location.hash.includes('archived=')", timeout=5000)
    wait_cards(page, expected(boot)["cards"])

    # quality row → ?quality=…
    page.locator('.stats-qrow[data-quality="noDates"]').click()
    page.wait_for_function("() => location.hash.startsWith('#/backlog')", timeout=5000)
    assert hash_query(page)[1] == {"quality": ["no_dates"]}
    page.go_back()
    page.wait_for_selector(".stats-kpis", timeout=10000)
    page.locator('.stats-qrow[data-quality="archived"]').click()
    page.wait_for_function("() => location.hash.startsWith('#/backlog')", timeout=5000)
    assert hash_query(page)[1] == {"archived": ["only"]}
    page.go_back()
    page.wait_for_selector(".stats-kpis", timeout=10000)

    # status bar → status filter; workload row → the person page
    page.locator('.viz-hbar-row[data-key="Done"]').click()
    page.wait_for_function("() => location.hash.startsWith('#/backlog')", timeout=5000)
    assert hash_query(page)[1] == {"status": ["Done"]}
    page.go_back()
    page.wait_for_selector(".stats-kpis", timeout=10000)
    page.locator('.stats-workload tr[data-person="Андрей"] td[data-col="total"]').click()
    page.wait_for_function("() => decodeURIComponent(location.hash) === '#/people/Андрей'", timeout=5000)
    page.go_back()
    page.wait_for_selector(".stats-kpis", timeout=10000)

    # a stream × status segment → both filters
    row = page.locator(".viz-stack-row").first
    stream_key = row.get_attribute("data-key")
    seg = row.locator(".viz-seg").first
    seg_key = seg.get_attribute("data-seg")
    seg.hover()
    seg.click()
    page.wait_for_function("() => location.hash.startsWith('#/backlog')", timeout=5000)
    q = hash_query(page)[1]
    assert q["stream"] == [stream_key] and q["status"] == [seg_key]
    page.go_back()
    page.wait_for_selector(".stats-kpis", timeout=10000)

    # a filter matching nothing → the empty state, «Сбросить фильтры» clears it
    open_stats(aida, "#/stats?stream=Нет-такого-стрима")
    page.wait_for_selector(".stats .empty", timeout=5000)
    assert "Нет задач по этим фильтрам" in page.locator(".stats .empty").inner_text()
    page.locator(".stats .empty-action").click()
    page.wait_for_selector(".viz-hbar-row", timeout=5000)
    assert "stream=" not in page.url


def test_live_updates_in_two_contexts(server, users):
    aida, andrey = users("Аида", "Андрей")
    pa, pb = open_stats(aida), open_stats(andrey)
    api = server.api("Юля")
    before = expected(api.bootstrap())
    assert cards(pa) == before["cards"] == cards(pb)

    # a teammate blocks a Backlog task → both dashboards update without a reload
    task = api.first_task(status="Backlog")
    api.update(task["id"], "status", "Blocked")
    after = expected(api.bootstrap())
    assert after["cards"]["blocked"] == before["cards"]["blocked"] + 1
    for p in (pa, pb):
        wait_cards(p, after["cards"])
        wait_js(p, "(n) => Number(document.querySelector('.viz-hbar-row[data-key=\"Blocked\"] .viz-hbar-val').textContent) === n",
                arg=after["byStatus"]["Blocked"])
    assert "is-bumped" in pa.locator('.stat-card[data-stat="blocked"]').get_attribute("class")

    # a new task created this week → active +1, «создано N» and the flow's current week move
    created_before = after["created"][-1]
    api.create(title="Статистика: живое обновление", status="In Progress", owner="Аида", stream="КЧ ММ")
    final = expected(api.bootstrap())
    assert final["cards"]["active"] == after["cards"]["active"] + 1
    for p in (pa, pb):
        wait_cards(p, final["cards"])
        wait_js(p, "(n) => document.querySelector('.stat-card[data-stat=\"closedThisWeek\"] .stat-sub').textContent.endsWith('создано ' + n)",
                arg=final["createdThisWeek"])
    assert final["created"][-1] == created_before + 1
    # Аида's workload row follows too (the other context sees her row change)
    wait_js(pb, "(n) => Number(document.querySelector('.stats-workload tr[data-person=\"Аида\"] td[data-col=\"active\"]').textContent) === n",
            arg=final["workload"]["Аида"]["active"])


def test_tooltips_keyboard_crosshair_sort_and_remembered_table_views(server, user):
    aida = user("Аида")
    page = open_stats(aida)
    exp = expected(server.api("Аида").bootstrap())

    # bar: hover and keyboard focus show the same tooltip (value first, then share)
    page.locator('.viz-hbar-row[data-key="In Progress"]').hover()
    page.wait_for_selector(".viz-hbars .viz-tip", timeout=3000)
    text = page.locator(".viz-hbars .viz-tip").inner_text()
    assert "In Progress" in text and str(exp["byStatus"]["In Progress"]) in text and "%" in text
    page.mouse.move(5, 5)
    page.wait_for_selector(".viz-hbars .viz-tip", state="detached", timeout=3000)
    page.locator('.viz-hbar-row[data-key="Done"]').focus()
    page.wait_for_selector(".viz-hbars .viz-tip", timeout=3000)
    assert "Done" in page.locator(".viz-hbars .viz-tip").inner_text()
    snap(page, "stats-tooltip-bar")

    # stacked row: the pointer picks the segment, the tooltip lists the whole row (hovered first, bold)
    row = page.locator(".viz-stack-row").nth(1)
    row.scroll_into_view_if_needed()
    seg = row.locator(".viz-seg").last
    seg.hover()
    page.wait_for_selector(".viz-stack .viz-tip", timeout=3000)
    strong = page.locator(".viz-stack .viz-tip .viz-tip-row.is-strong")
    assert strong.count() == 1
    assert seg.get_attribute("data-seg") in strong.inner_text() or "Без статуса" in strong.inner_text()
    assert row.locator(".viz-seg.is-dim").count() == row.locator(".viz-seg").count() - 1
    snap(page, "stats-tooltip-stack")

    # line chart: crosshair snaps to a week; one tooltip lists both series; ←/→ move it from the keyboard
    svg = page.locator(".viz-line-svg")
    svg.scroll_into_view_if_needed()
    box = svg.bounding_box()
    page.mouse.move(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
    page.wait_for_selector(".viz-line .viz-tip", timeout=3000)
    assert page.locator(".viz-cross").count() == 1
    t = page.locator(".viz-line .viz-tip").inner_text()
    assert "Создано" in t and "Закрыто" in t and "Неделя" in t
    snap(page, "stats-tooltip-line")
    page.mouse.move(5, 5)
    svg.focus()
    wait_js(page, "() => document.querySelector('.viz-line .viz-tip') && document.querySelector('.viz-line .viz-tip').textContent.includes('Эта неделя')")
    page.keyboard.press("ArrowLeft")
    wait_js(page, "() => document.querySelector('.viz-line .viz-tip').textContent.includes('Неделя ')")
    live = page.locator(".viz-line [aria-live]").inner_text()
    assert f"Создано {exp['created'][-2]}" in live and f"Закрыто {exp['closed'][-2]}" in live
    page.keyboard.press("Escape")
    page.wait_for_selector(".viz-line .viz-tip", state="detached", timeout=3000)

    # workload: header sort (desc → asc → dict order), aria-sort
    th = page.locator('.stats-workload th:has(button[data-sort="overdue"])')
    page.locator('button[data-sort="overdue"]').click()
    assert th.get_attribute("aria-sort") == "descending"
    first = js(page, "() => Number(document.querySelector('.stats-workload tbody tr td[data-col=\"overdue\"]').textContent)")
    assert first == max(r["overdue"] for r in exp["workload"].values())
    page.locator('button[data-sort="overdue"]').click()
    assert th.get_attribute("aria-sort") == "ascending"
    page.locator('button[data-sort="overdue"]').click()
    assert th.get_attribute("aria-sort") == "none"

    # «Диаграмма | Таблица» is remembered per viewer
    page.locator('[data-section="stats-status"] [data-view-mode="table"]').click()
    assert page.locator('[data-section="stats-status"] [data-view-mode="table"]').get_attribute("aria-pressed") == "true"
    open_stats(aida)
    page.wait_for_selector('[data-section="stats-status"] table', timeout=5000)
    tot = page.locator('[data-section="stats-status"] tfoot td').first.inner_text()
    assert int(tot) == exp["total"]
    page.locator('[data-section="stats-status"] [data-view-mode="chart"]').click()
    page.wait_for_selector('[data-section="stats-status"] .viz-hbars', timeout=3000)


def test_light_dark_era_and_phone_layouts(server, user):
    # desktop light
    light = user("Аида")
    set_theme(light, "light")
    page = open_stats(light)
    assert js(page, "getComputedStyle(document.querySelector('.stats')).getPropertyValue('--viz-1').trim()") == LIGHT_SLOT1
    assert js(page, "getComputedStyle(document.querySelector('.viz-hbar-bar')).backgroundColor") == "rgb(52, 150, 222)"
    snap(page, "stats-desktop-light")
    page.locator("#stats-matrix").scroll_into_view_if_needed()
    snap(page, "stats-desktop-light-matrix")
    page.locator("#stats-flow").scroll_into_view_if_needed()
    snap(page, "stats-desktop-light-flow")
    page.locator('[data-section="stats-matrix"] [data-view-mode="table"]').click()
    page.locator("#stats-matrix").scroll_into_view_if_needed()
    snap(page, "stats-desktop-light-heat")
    page.locator('[data-section="stats-matrix"] [data-view-mode="chart"]').click()

    # desktop dark: the dark palette steps, not a flip
    dark = user("Аида")
    set_theme(dark, "dark")
    page = open_stats(dark)
    assert js(page, "document.documentElement.dataset.theme") == "dark"
    assert js(page, "getComputedStyle(document.querySelector('.stats')).getPropertyValue('--viz-1').trim()") == DARK_SLOT1
    assert js(page, "getComputedStyle(document.querySelector('.viz-seg')).backgroundColor") != "rgb(134, 94, 177)"
    snap(page, "stats-desktop-dark")
    page.locator("#stats-matrix").scroll_into_view_if_needed()
    snap(page, "stats-desktop-dark-matrix")
    page.locator("#stats-workload").scroll_into_view_if_needed()
    snap(page, "stats-desktop-dark-workload")
    page.locator("#stats-flow").scroll_into_view_if_needed()
    snap(page, "stats-desktop-dark-flow")

    # a dark era (Андрей = midnights) with no explicit theme choice → dark by default, dark chart tokens
    era = user("Андрей")
    page = open_stats(era)
    assert js(page, "document.documentElement.dataset.theme") == "dark"
    assert js(page, "getComputedStyle(document.querySelector('.stats')).getPropertyValue('--viz-1').trim()") == DARK_SLOT1
    avatar = page.locator('.stats-workload tr[data-person="Андрей"] .avatar')
    assert "avatar--purple" in avatar.get_attribute("class")  # era accent (midnights → purple)
    snap(page, "stats-era-midnights")
    # the same chart inside a light-era ThemeScope keeps the light steps (nearest scope wins)
    js(page, "() => { const s = document.querySelector('.stats'); s.setAttribute('data-theme', 'light'); }")
    assert js(page, "getComputedStyle(document.querySelector('.viz-hbars')).getPropertyValue('--viz-1').trim()") == LIGHT_SLOT1
    js(page, "() => document.querySelector('.stats').removeAttribute('data-theme')")

    # phone 390 × 844 light + dark: two card columns, the hero spans both, 44 px targets, no page scroll
    for theme in ("light", "dark"):
        phone = user("Аида", viewport=MOBILE, has_touch=True, is_mobile=True)
        set_theme(phone, theme)
        page = open_stats(phone)
        assert no_horizontal_scroll(page)
        cols = js(page, "getComputedStyle(document.querySelector('.stats-kpis')).gridTemplateColumns.split(' ').length")
        assert cols == 2
        hero = page.locator('.stat-card[data-stat="active"]').bounding_box()
        other = page.locator('.stat-card[data-stat="inProgress"]').bounding_box()
        assert hero["width"] > other["width"] * 1.8
        assert page.locator(".viz-hbar-row").first.bounding_box()["height"] >= 44
        assert page.locator(".stats-qrow").first.bounding_box()["height"] >= 44
        snap(page, f"stats-mobile-{theme}")
        for sec in ("stats-matrix", "stats-workload", "stats-flow"):
            page.locator(f"#{sec}").scroll_into_view_if_needed()
            js(page, "(s) => document.getElementById(s).scrollIntoView({block: 'start'})", sec)
            snap(page, f"stats-mobile-{theme}-{sec.split('-')[1]}")
        # wide tables scroll inside their own container
        assert js(page, "() => { const s = document.querySelector('.stats-workload').closest('.nt-scroll'); return s.scrollWidth > s.clientWidth; }")
        assert no_horizontal_scroll(page)
