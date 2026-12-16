"""Regression tests of the final acceptance / UX review fixes (scratchpad final_ux_findings.md), in a real browser:
offline start from the device copy (+ banner, + cleared on logout), the phone peek's connection line, the sticky
table column, the timeline layering / hints, «Закрыто за неделю» drill-down, dictionary renames in URL filters,
draft-first «Новая задача», Quick Find ranking, labels. Console errors / CSP violations fail every test.

Run: python -m pytest -q -m e2e tests/e2e/test_ux_fixes.py
"""

from __future__ import annotations

import datetime as dt
import time
from urllib.parse import quote
from zoneinfo import ZoneInfo

import pytest

from .helpers import MOBILE, js_function, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18195, 18200)


# ─── helpers ─────────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def open_app(u, hash_: str = "#/backlog", *, rows: bool = True):
    page = u.goto(hash_)
    page.wait_for_selector(".app .main", timeout=15000)
    page.wait_for_selector('.conn-status[data-conn="online"]', state="attached", timeout=15000)
    page.wait_for_selector(".app[data-views-ready]", timeout=15000)
    if rows:
        page.wait_for_selector("tr.nt-row[data-task-id]", timeout=15000)
    return page


def today() -> dt.date:
    return dt.datetime.now(ZoneInfo("Europe/Moscow")).date()


SNAPSHOT_KEYS = """async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('kch-offline', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('snapshots'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const keys = await new Promise((res, rej) => { const tx = db.transaction('snapshots', 'readonly');
    const q = tx.objectStore('snapshots').getAllKeys(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  db.close();
  return keys;
}"""


# ─── #1 offline start + #6 the phone peek's connection line ─────────────────

def test_phone_opened_offline_shows_the_device_copy_then_resyncs(server, user):
    katya = user("Катя", viewport=MOBILE, has_touch=True, is_mobile=True)
    aida = user("Аида")
    api = server.api("Аида")
    t = api.first_task(owner="Катя")
    tid = t["id"]
    page = open_app(katya)
    js(page, "async () => { await navigator.serviceWorker.ready; return true; }")
    # the device copy is written a moment after the live data arrived (IndexedDB, per user)
    wait_js(page, "localStorage.getItem('kch_snapshot_user') === 'Катя'", timeout=10000)
    assert js(page, SNAPSHOT_KEYS) == ["Катя"]

    # Аида looks at the task: Катя's peek shows her avatar while connected …
    open_app(aida, f"#/backlog?task={tid}", rows=False)
    page.goto(server.url + f"#/backlog?task={tid}")
    page.wait_for_selector(f'.peek[data-peek="{tid}"] .peek-header .avatar-stack', timeout=10000)
    assert "Аида" in page.locator(".peek .viewers").inner_text()
    assert page.locator(".peek-conn").count() == 0          # nothing to say while synced
    # … the header keeps the task id readable on a phone (no «⤢», no «Задачи» label)
    assert not page.locator(".peek-header .peek-expand").is_visible()
    assert page.locator(".peek-header .crumb.is-current").inner_text().strip() == tid

    # offline: an edit waits; the peek says so and no longer pretends Аида is «here»
    katya.context.set_offline(True)
    page.wait_for_selector('.peek-conn[data-conn="offline"]', timeout=10000)
    new_priority = next(v for v in api.dict_values("priority") if v != t["priority"])
    page.locator('.peek .prop-row[data-field="priority"] .prop-value').click()
    page.locator(".popover .menu-item", has_text=new_priority).first.click()
    wait_js(page, "document.querySelector('.peek-conn').textContent.includes('1 изменение ждёт отправки')", timeout=5000)
    assert page.locator(".peek-header .avatar-stack").count() == 0
    assert page.locator(".peek .viewers").count() == 0
    shot(page, "ux-phone-peek-offline")

    # reload without a network: the service worker serves the shell, the device copy the data
    page.goto(server.url + "#/backlog")                   # (a hash change: closes the peek)
    page.reload(wait_until="load")
    page.wait_for_selector(".offline-banner[data-offline-copy]", timeout=15000)
    assert page.locator(".kch-splash").count() == 0
    assert not page.locator(".topbar-conn").is_visible()   # the banner says it; the breadcrumbs keep their room
    banner = page.locator(".offline-banner").inner_text()
    assert "Нет связи с сервером" in banner and "сохранённые на этом устройстве" in banner, banner
    page.wait_for_selector(f'tr.nt-row[data-task-id="{tid}"]', timeout=5000)
    shot(page, "ux-phone-offline-start")
    # the queued edit is shown on top of the copy
    page.locator(f'tr.nt-row[data-task-id="{tid}"] .kt-mcell').click()
    page.wait_for_selector(f'.peek[data-peek="{tid}"]', timeout=5000)
    assert new_priority in page.locator('.peek .prop-row[data-field="priority"]').inner_text()
    assert "1 изменение ждёт отправки" in page.locator(".peek-conn").inner_text()
    page.locator(".peek-back").click()
    page.wait_for_selector(".peek", state="detached", timeout=5000)

    # back online: the live data replaces the copy, the banner goes, the edit reaches the server
    katya.context.set_offline(False)
    page.wait_for_selector(".offline-banner", state="detached", timeout=40000)
    page.wait_for_selector('.conn-status[data-conn="online"]', state="attached", timeout=20000)
    wait_js(page, "!JSON.parse(localStorage.getItem('kch_outbox') || '[]').length", timeout=20000)
    assert api.task(tid)["priority"] == new_priority


def test_logout_clears_the_device_copy(server, user):
    aida = user("Аида")
    page = open_app(aida)
    wait_js(page, "localStorage.getItem('kch_snapshot_user') === 'Аида'", timeout=10000)
    page.locator(".workspace").first.click()
    page.get_by_role("menuitem", name="Выйти").click()
    page.wait_for_selector(".auth, .kch-login-fallback", timeout=10000)
    wait_js(page, "localStorage.getItem('kch_snapshot_user') === null", timeout=5000)
    wait_js(page, "!Object.keys(localStorage).some((k) => k.startsWith('kch_snapshot:'))", timeout=5000)
    assert js(page, SNAPSHOT_KEYS) == []


# ─── #4 the sticky «Задача» column ───────────────────────────────────────────

REGION_COLORS = """async (b64) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data; const set = new Set();
  for (let i = 0; i < d.length; i += 4) set.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]);
  return [...set];
}"""


def region_colors(page, clip) -> list[str]:
    import base64
    png = page.screenshot(clip=clip)
    return js(page, REGION_COLORS, base64.b64encode(png).decode())


def test_sticky_title_column_covers_scrolled_cells(server, user):
    ivan = user("Иван")
    aida_api = server.api("Аида")
    page = open_app(ivan)
    # the last column is wide enough for its header
    head = page.locator('.nt-th[data-field="archived"], th:has(.kt-th-btn):last-child').last
    assert js(page, """() => { const th = [...document.querySelectorAll('.nt-table thead th')].pop();
      const s = th.querySelector('.nt-th-inner > span'); return !s || s.scrollWidth <= s.clientWidth; }"""), head.inner_text()
    # scrolled to the far right: nothing of the scrolled columns shows left of the sticky column (--bleed strip)
    js(page, "() => { const s = document.querySelector('.nt-scroll'); s.scrollLeft = s.scrollWidth; }")
    wait_js(page, "document.querySelector('.nt-scroll').classList.contains('is-scrolled-x')")
    time.sleep(0.2)
    geo = js(page, """() => { const s = document.querySelector('.nt-scroll').getBoundingClientRect();
      const rows = [...document.querySelectorAll('tbody tr.nt-row')].slice(0, 6);
      const c = rows[0].firstElementChild.getBoundingClientRect(); const last = rows.at(-1).getBoundingClientRect();
      return {sx: s.left, cx: c.left, top: c.top, bottom: last.bottom}; }""")
    assert geo["cx"] - geo["sx"] > 40, geo                 # the strip exists on a wide page …
    colors = region_colors(page, {"x": geo["sx"] + 2, "y": geo["top"] + 2, "width": geo["cx"] - geo["sx"] - 6,
                                  "height": geo["bottom"] - geo["top"] - 4})
    assert len(colors) == 1, colors                          # … and it is plain background (no «Конец» cells)

    # a teammate's edit flashes a row: the sticky title cell stays OPAQUE the whole time
    js(page, "() => { document.querySelector('.nt-scroll').scrollLeft = 300; }")
    tid = js(page, "document.querySelectorAll('tbody tr.nt-row')[2].dataset.taskId")
    js(page, """(id) => { window.__bg = []; const t0 = performance.now();
      const tick = () => { const c = document.querySelector(`tr.nt-row[data-task-id="${id}"] > td`);
        if (c) window.__bg.push(getComputedStyle(c).backgroundColor);
        if (performance.now() - t0 < 2500) requestAnimationFrame(tick); };
      requestAnimationFrame(tick); }""", tid)
    t = aida_api.task(tid)
    aida_api.update(tid, "progress", (t["progress"] or "") + " ·")
    page.wait_for_selector(f'tr.nt-row.is-flash[data-task-id="{tid}"]', timeout=5000)
    time.sleep(1.0)
    bgs = js(page, "window.__bg")
    assert bgs and all(not ("rgba" in b or "/ 0." in b) for b in bgs), sorted(set(bgs))
    assert len(set(bgs)) > 1, "the flash animation was sampled"


# ─── #5 / #12 the timeline: layering, deadline ticks, dependency lines, edge chips, month label ─────────

def open_gantt(u, hash_: str = "#/gantt"):
    page = open_app(u, hash_, rows=False)
    page.wait_for_selector(".tl-bar", timeout=20000)
    time.sleep(0.4)
    return page


def pick_dated(api, *, min_days=4, near=10):
    t0 = today()
    for t in sorted(api.tasks(), key=lambda t: t["rank"]):
        if not t["start_date"] or not t["end_date"] or t["depends_on"]:
            continue
        s, e = dt.date.fromisoformat(t["start_date"]), dt.date.fromisoformat(t["end_date"])
        if (e - s).days + 1 >= min_days and abs((s - t0).days) <= near:
            return t
    raise AssertionError("no suitable task")


def show_bar(page, task_id: str, offset: int = 160):
    js(page, r"""([id, off]) => {
      const s = document.querySelector('.tl-scroll'); const bar = document.querySelector(`.tl-bar[data-task-id="${id}"]`);
      const row = document.querySelector(`.tl-row[data-task-id="${id}"]`); const lt = document.querySelector('.tl-left-table');
      const cv = document.querySelector('.tl-canvas');
      s.scrollLeft = cv.offsetLeft + parseFloat(bar.style.left) - (lt ? lt.offsetWidth : 0) - off;
      s.scrollTop = Math.max(0, parseFloat(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)[1]) - 120);
      return true; }""", [task_id, offset])
    time.sleep(0.5)


def test_timeline_layers_ticks_and_dependency_lines(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    t = pick_dated(api)
    tid = t["id"]
    s = dt.date.fromisoformat(t["start_date"])
    api.update(tid, "deadline", (s + dt.timedelta(days=2)).isoformat())       # a deadline INSIDE the bar
    page = open_gantt(aida)
    page.wait_for_selector(f'.tl-row[data-task-id="{tid}"] .tl-deadline', state="attached", timeout=10000)
    show_bar(page, tid)
    # the dotted deadline tick runs under the bar: the title is not cut, the tick shows above / below it
    hit = js(page, """(id) => { const row = document.querySelector(`.tl-row[data-task-id="${id}"]`);
      const d = row.querySelector('.tl-deadline').getBoundingClientRect(); const b = row.querySelector('.tl-bar').getBoundingClientRect();
      const x = d.left + d.width / 2;
      const mid = document.elementFromPoint(x, b.top + b.height / 2), above = document.elementFromPoint(x, b.top - 2);
      return {mid: !!mid.closest('.tl-bar'), above: !!above.closest('.tl-deadline'), taller: d.top < b.top && d.bottom > b.bottom}; }""", tid)
    assert hit == {"mid": True, "above": True, "taller": True}, hit

    # dependency lines are explained, and a conflict is a short drop — never a line back across the chart
    page.wait_for_selector(".tl-deps .tl-dep", state="attached", timeout=10000)
    legend = page.locator(".tl-legend")
    assert legend.is_visible() and "зависит от" in legend.inner_text()
    widths = js(page, "[...document.querySelectorAll('.tl-deps .is-conflict .tl-dep')].map((p) => p.getBBox().width)")
    assert all(w <= 8 for w in widths), widths

    # a bar dragged to the left never paints over the sticky left table; its date label stays in the grid
    b = js(page, """(id) => { const r = document.querySelector(`.tl-bar[data-task-id="${id}"]`).getBoundingClientRect();
      return {x: r.left, y: r.top, w: r.width}; }""", tid)
    table_right = js(page, "document.querySelector('.tl-left-table').getBoundingClientRect().right")
    x0 = b["x"] + 30
    page.mouse.move(x0, b["y"] + 14)
    page.mouse.down()
    page.mouse.move(x0 - 6, b["y"] + 14, steps=2)
    page.mouse.move(x0 - 200, b["y"] + 14, steps=6)
    page.wait_for_selector(".tl-bar.is-dragging", timeout=3000)
    time.sleep(0.2)
    probe = js(page, """([id, tr]) => { const r = document.querySelector(`.tl-bar[data-task-id="${id}"]`).getBoundingClientRect();
      const lbl = document.querySelector('.tl-drag-label').getBoundingClientRect();
      const pts = [tr - 20, tr - 80, tr - 150].map((x) => document.elementFromPoint(x, r.top + r.height / 2));
      return {left: r.left, inTable: pts.every((el) => el && !!el.closest('.tl-left-table')), label: lbl.left}; }""", [tid, table_right])
    shot(page, "ux-gantt-drag-under-table")
    page.keyboard.press("Escape")
    page.mouse.up()
    assert probe["left"] < table_right, probe                 # the bar really is under the table …
    assert probe["inTable"], probe                             # … and the table stays on top of it
    assert probe["label"] >= table_right - 1, probe            # the date label is clamped into the grid


def test_timeline_edge_chips_labels_and_month_scale(server, user):
    aida = user("Аида")
    page = open_gantt(aida)
    # scroll a long way to the right: bars left of the view get «← 12 сен · …» chips at the left edge
    js(page, "() => { const s = document.querySelector('.tl-scroll'); s.scrollLeft += 2400; }")
    time.sleep(0.8)
    chips = page.locator('.tl-row[data-off="l"] .tl-edge--before')
    assert chips.count() > 0
    first = chips.first
    assert first.is_visible() and first.inner_text().startswith("←")
    table_right = js(page, "document.querySelector('.tl-left-table').getBoundingClientRect().right")
    assert first.bounding_box()["x"] >= table_right - 1         # beside the table, not under it
    # outside labels that would start under the table are hidden (no half words at its edge)
    bad = js(page, """(tr) => [...document.querySelectorAll('.tl-outside-label')].filter((l) => {
      const r = l.getBoundingClientRect(); return r.width && r.left < tr - 2 && r.right > tr + 2 && getComputedStyle(l).visibility !== 'hidden'; }).length""", table_right)
    assert bad == 0
    shot(page, "ux-gantt-edge-chips")
    # a click on a chip brings its bar into view
    tid = first.evaluate("(el) => el.closest('.tl-row').dataset.taskId")
    first.click()
    wait_js(page, """([id, tr]) => { const b = document.querySelector(`.tl-bar[data-task-id="${id}"], .tl-milestone[data-task-id="${id}"]`);
      if (!b) return false; const r = b.getBoundingClientRect(); return r.right > tr + 10 && r.left < innerWidth; }""",
            arg=[tid, table_right], timeout=5000)

    # months: the month of today keeps its label next to the «30 сен» bubble
    page.locator(".tl-scale").click()
    page.get_by_role("menuitemradio", name="Месяцы").click()
    page.locator(".tl-today-btn").click()
    time.sleep(0.8)
    cell = page.locator(".tl--month .tl-day.is-today")
    assert js(page, "getComputedStyle(document.querySelector('.tl--month .tl-day.is-today')).color") != "rgba(0, 0, 0, 0)"
    overlap = js(page, """() => { const c = document.querySelector('.tl--month .tl-day.is-today');
      const range = document.createRange(); range.selectNodeContents(c); const t = range.getBoundingClientRect();
      const b = document.querySelector('.tl-today-bubble').getBoundingClientRect();
      return t.width > 0 && !(t.right <= b.left || t.left >= b.right); }""")
    assert cell.inner_text().strip() and not overlap


# ─── #2 «Закрыто за неделю»: the card equals its drill-down ──────────────────

def closed_this_week(api, *, archived: bool) -> int:
    boot = api.bootstrap()
    final = {d["value"] for d in boot["dicts"]["status"] if d["final"]}
    t0 = today()
    monday = t0 - dt.timedelta(days=t0.weekday())
    n = 0
    for t in boot["tasks"]:
        if t["archived"] and not archived or t["status"] not in final or not t["closed_at"]:
            continue
        d = dt.datetime.fromisoformat(t["closed_at"].replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Moscow")).date()
        n += monday <= d <= t0
    return n


def test_closed_this_week_card_equals_its_table(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    t = api.first_task(status="In Progress")
    api.update(t["id"], "status", "Done")          # closed today …
    api.update(t["id"], "archived", True)          # … and archived: not counted unless «С архивом»
    for query, archived in (("", False), ("?archived=show", True)):
        page = open_app(aida, "#/stats" + query, rows=False)
        card = page.locator('.stat-card[data-stat="closedThisWeek"]')
        card.wait_for(timeout=15000)
        n = int(card.locator(".stat-value").inner_text())
        assert n == closed_this_week(api, archived=archived), (query, n)
        card.click()
        page.wait_for_function("() => location.hash.startsWith('#/backlog') && location.hash.includes('closedWeek=1')", timeout=5000)
        page.wait_for_function("(n) => document.querySelectorAll('.kt-table tr.nt-row[data-task-id]').length === n", arg=n, timeout=10000)
        ids = js(page, "[...document.querySelectorAll('.kt-table tr.nt-row[data-task-id]')].map((r) => r.dataset.taskId)")
        assert (t["id"] in ids) == archived
        assert "Закрыто за неделю" in page.locator(".filter-pills").inner_text()
    # the cards speak one language (no «Blocked» / «Review» next to «В работе»)
    page = open_app(aida, "#/stats", rows=False)
    labels = page.locator(".stat-card .stat-label").all_inner_texts()
    assert [x.strip() for x in labels[1:4]] == ["В работе", "Заблокировано", "На ревью"], labels


# ─── #3 a renamed dictionary value keeps filters and links working ───────────

def test_renamed_value_rewrites_url_filters_and_person_links(server, user):
    ivan = user("Иван")
    api = server.api("Аида")
    stream = api.first_task(owner="Иван")["stream"]
    n = sum(1 for t in api.tasks() if t["stream"] == stream)
    page = open_app(ivan, "#/backlog?stream=" + quote(stream))
    page.wait_for_function("(n) => document.querySelectorAll('.kt-table tr.nt-row[data-task-id]').length === n", arg=n, timeout=10000)
    new = stream + " (новое имя)"
    api.command("dict.rename", kind="stream", old=stream, new=new)
    # live: the filter follows the rename (history replace), the same tasks stay in the table
    wait_js(page, "(v) => new URLSearchParams(location.hash.split('?')[1] || '').get('stream') === v", arg=new, timeout=10000)
    page.wait_for_function("(n) => document.querySelectorAll('.kt-table tr.nt-row[data-task-id]').length === n", arg=n, timeout=10000)
    assert new in page.locator(".filter-pills").inner_text()
    # a stale link with the old name (e.g. from a chat) is mapped on open on this device
    page.goto(server.url + "#/kanban?stream=" + quote(stream))
    wait_js(page, "(v) => location.hash.startsWith('#/kanban') && new URLSearchParams(location.hash.split('?')[1] || '').get('stream') === v",
            arg=new, timeout=10000)
    # a person page follows its person's rename
    page.goto(server.url + "#/people/" + quote("Катя"))
    page.wait_for_selector('[data-person-page="Катя"]', timeout=10000)
    api.command("dict.rename", kind="person", old="Катя", new="Екатерина")
    page.wait_for_selector('[data-person-page="Екатерина"]', timeout=10000)
    assert "people/" + quote("Екатерина") in page.url


# ─── #7 «Новая задача» is a draft until the first real input ─────────────────

def test_new_task_is_a_draft_until_something_is_typed(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    n0 = len(api.tasks(archived=True))
    page = open_app(aida)
    # sidebar «Новая задача» → Esc without typing: nothing is saved, nothing is left in the table
    page.locator('[data-nav="new-task"]').click()
    page.wait_for_selector(".peek .peek-draft", timeout=5000)
    assert "tmp-" in page.url
    time.sleep(0.8)
    assert len(api.tasks(archived=True)) == n0
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    wait_js(page, "!document.querySelector('tr.nt-row[data-task-id^=\"tmp-\"]')", timeout=5000)
    time.sleep(0.5)
    assert len(api.tasks(archived=True)) == n0
    # «Создать» on a person page → typing the title saves it (with the page's owner)
    page = open_app(aida, "#/people/" + quote("Катя"))
    page.locator(".db-toolbar .btn-new-main").click()
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('.peek textarea.peek-title')", timeout=5000)
    page.keyboard.type("Черновик с личной страницы")
    page.keyboard.press("Escape")                       # Esc in a NEW task's title keeps what was typed
    deadline = time.monotonic() + 10
    while len(api.tasks(archived=True)) == n0 and time.monotonic() < deadline:
        time.sleep(0.1)
    new = max(api.tasks(archived=True), key=lambda x: x["num"])
    assert (new["title"], new["owner"]) == ("Черновик с личной страницы", "Катя"), new
    page.wait_for_function("(id) => location.hash.includes('task=' + id)", arg=new["id"], timeout=5000)
    assert page.locator(".peek .peek-draft").count() == 0
    page.keyboard.press("Escape")
    page.wait_for_selector(".peek", state="detached", timeout=5000)
    assert len(api.tasks(archived=True)) == n0 + 1


# ─── #8 Ctrl+K ───────────────────────────────────────────────────────────────

def test_quick_find_ids_typed_any_way_and_people_first(server, user):
    aida = user("Аида")
    page = open_app(aida)
    page.keyboard.press("Control+k")
    box = page.locator(".qf-input")
    box.wait_for(timeout=5000)
    box.fill("т-12")                                    # a Cyrillic «т»
    page.wait_for_selector(".qf-item.is-active", timeout=5000)
    assert page.locator(".qf-item").first.locator(".qf-item-title .muted").inner_text().strip() == "T-12"
    box.fill("иван")
    page.wait_for_function("() => document.querySelector('.qf-section') && document.querySelector('.qf-section').textContent === 'Люди'", timeout=5000)
    first = page.locator(".qf-item").first.locator(".qf-item-title").inner_text().strip()
    assert first == "Иван", first
    ivan_tasks = {t["id"] for t in server.api("Аида").tasks(archived=True) if t["owner"] == "Иван"}
    task_ids = js(page, "[...document.querySelectorAll('.qf-item')].map((a) => a.getAttribute('href')).filter((h) => h.includes('task=')).map((h) => decodeURIComponent(h.split('task=')[1]))")
    assert task_ids and task_ids[0] in ivan_tasks, task_ids[:3]
    shot(page, "ux-quick-find-ivan")
    page.keyboard.press("Enter")                        # the active item: Иван's page
    page.wait_for_function("() => location.hash.startsWith('#/people/')", timeout=5000)


# ─── #10 / #13 labels and small things ───────────────────────────────────────

def test_labels_sidebar_settings_counts_and_phone_header(server, user):
    aida = user("Аида")
    api = server.api("Аида")
    page = open_app(aida)
    # «Статистика» has no sub-pages: no toggle that opens onto «Нет вложенных страниц»
    stats_row = page.locator('.sidebar [data-nav="stats"]')
    assert stats_row.locator('.sidebar-toggle[role="button"]').count() == 0
    assert page.locator(".sidebar", has_text="Нет вложенных страниц").count() == 0
    # people gallery: the 7-day counter says what it counts
    page.goto(server.url + "#/people")
    page.wait_for_selector(".gallery-card [data-count=week]", timeout=10000)
    week = page.locator(".gallery-card [data-count=week]").first.inner_text()
    assert "дедлайном ≤ 7 дн." in week and "на этой неделе" not in page.locator(".gallery").inner_text(), week
    # dictionary usage counts say how many of them are archived (the statistics does not count those)
    tasks = api.tasks(archived=True)
    done = [t for t in tasks if t["status"] == "Done"]
    archived = sum(1 for t in done if t["archived"])
    page.goto(server.url + "#/settings/dicts")
    cnt = page.locator('.option-row[data-option="Done"] .option-count')
    cnt.wait_for(timeout=10000)
    text = cnt.inner_text()
    assert text.startswith(str(len(done))), text
    assert (f"({archived} в архиве)" in text) == bool(archived), text
    # era names are spelled the same everywhere (no «Reputation» next to «reputation»)
    page.goto(server.url + "#/settings/appearance")
    page.wait_for_selector(".settings-section", timeout=10000)
    assert "Reputation" not in page.locator(".settings-content").inner_text()

    # phones: a database page starts with its title + view tabs (no description paragraph pushing the rows down)
    kat = user("Катя", viewport=MOBILE, has_touch=True, is_mobile=True)
    pp = open_app(kat)
    assert not pp.locator(".page--db .page-desc").is_visible()
    first_row = pp.locator("tr.nt-row[data-task-id]").first.bounding_box()
    assert first_row["y"] < MOBILE["height"] * 0.55, first_row


# ─── #13 the feed: quick edits folded, no «Это все события» under an empty result ─────────

def test_feed_folds_quick_edits_and_empty_result_has_no_end_marker(server, user):
    y = server.api("Юля")
    t = y.first_task()
    y.update(t["id"], "progress", "Шаг 1")
    y.update(t["id"], "progress", "Шаг 2")
    new_status = "Review" if t["status"] != "Review" else "Blocked"
    y.update(t["id"], "status", new_status)
    aida = user("Аида")
    page = open_app(aida, "#/feed", rows=False)
    page.wait_for_selector(".feed-item", timeout=10000)
    items = page.locator(f'.feed-item[data-event-type="task.updated"][data-task-id="{t["id"]}"]')
    assert items.count() == 1                          # three quick edits by Юля → one item
    item = items.first
    assert item.locator('.feed-change[data-field="progress"]').count() == 1
    assert "Шаг 2" in item.locator('.feed-change[data-field="progress"]').inner_text()
    assert new_status in item.locator('.feed-change[data-field="status"]').inner_text()
    shot(page, "ux-feed-folded")
    # «Только мои задачи» with nothing to show: the empty state alone (no «Это все события» under it)
    kat = user("Даня")
    pk = open_app(kat, "#/feed?kind=deleted", rows=False)
    pk.wait_for_selector(".empty", timeout=10000)
    assert "Нет событий по этим фильтрам" in pk.locator(".empty").inner_text()
    time.sleep(0.3)
    assert pk.locator(".feed-end").count() == 0
