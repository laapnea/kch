"""«Лента» (views/feed.js) and «Настройки» (views/settings.js) in a real browser.

Лента: every kind of event described (update with Notion-history diffs, create, archive, option rename with its
per-task echoes folded in, era change with the emoji in a span, system import), live prepend from another browser
context, unread dots + the sidebar badge + mark-as-read (ui.lastVisitSeq), filters (person / «Только мои задачи» /
type, URL-synced), paging with «Показать ещё», a click opening the side peek, the phone layout.
Настройки: the Notion mini-nav (one section on desktop, stacked on phones), theme / default page font / full width,
the era cover gallery with a live preview (applied for everyone), the dictionary editor (add, color, inline rename
with the «во всех N задачах» confirmation, keyboard + pointer reordering, final / active toggles, delete, 409
dict_in_use and lockout banners, read-only for non-admins, live in a second context), Excel export links, the
import dry run (summary, warnings, drift table) → confirm → replace (the other context re-syncs), «О приложении»,
«Выйти» (and its SSO-header variant).

Screenshots (feed-*.png, settings-*.png) go to $KCH_E2E_SHOTS.
Run: python -m pytest -q -m e2e tests/e2e/test_feed_settings.py
"""

from __future__ import annotations

import re
import time
from pathlib import Path

import pytest

from .helpers import DESKTOP, MOBILE, TRACKER_DIR, js_function, no_horizontal_scroll, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18150, 18160)

DARK_BG = "rgb(25, 25, 25)"
LIGHT_BG = "rgb(255, 255, 255)"

# Views are built in parallel: a stylesheet another view has not written yet must not fail THESE tests
# (only files that are really missing on disk are tolerated; nothing of the feed / settings views).
_VIEWS_CSS = TRACKER_DIR / "kch_tracker" / "static" / "css" / "views"
_OTHERS = [n for n in ("table", "person", "gantt", "stats", "kanban", "people", "charts")
           if not (_VIEWS_CSS / f"{n}.css").exists()]

FIXTURE_XLSX: Path | None = None


# ─── helpers ─────────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def tolerate_others(u):
    if _OTHERS:
        u.errors.allow(r"Refused to apply style from '[^']*/css/views/(?:%s)\.css'" % "|".join(_OTHERS))
    return u


def open_app(u, hash_: str):
    tolerate_others(u)
    page = u.goto(hash_)
    page.wait_for_selector(".app .main", timeout=20000)
    page.wait_for_selector('.conn-status[data-conn="online"]', timeout=20000)
    page.wait_for_selector(".app[data-views-ready]", timeout=20000)
    return page


def snap(page, name: str):
    time.sleep(0.4)
    return shot(page, name)


def go(page, hash_: str):
    """In-app navigation (no reload)."""
    page.evaluate(js_function("(h) => { location.hash = h; }"), hash_)


def ui_state(page) -> dict:
    return js(page, "JSON.parse(localStorage.getItem('kch_ui') || '{}')")


def badge(page) -> str:
    el = page.locator('.sidebar [data-nav="feed"] .sidebar-badge')
    return el.inner_text() if el.count() else ""


def wait_api(fn, expected, timeout: float = 10.0):
    deadline = time.monotonic() + timeout
    cur = None
    while time.monotonic() < deadline:
        cur = fn()
        if cur == expected:
            return cur
        time.sleep(0.1)
    raise AssertionError(f"expected {expected!r}, got {cur!r}")


def dict_items(api, kind: str) -> list[dict]:
    return api.bootstrap()["dicts"][kind]


def dict_item(api, kind: str, value: str) -> dict | None:
    return next((it for it in dict_items(api, kind) if it["value"] == value), None)


def fixture_xlsx(tmp_path_factory=None) -> Path:
    global FIXTURE_XLSX
    if FIXTURE_XLSX is None or not FIXTURE_XLSX.exists():
        import sys
        sys.path.insert(0, str(TRACKER_DIR / "tests"))
        from fixtures.make_fixture_xlsx import make_fixture
        import tempfile
        p = Path(tempfile.mkdtemp(prefix="kch-feed-settings-")) / "tracker-fixture.xlsx"
        make_fixture(str(p))
        FIXTURE_XLSX = p
    return FIXTURE_XLSX


def option(page, value: str):
    return page.locator(f'.option-row[data-option="{value}"]')


def confirm_modal(page, label: str):
    dlg = page.locator(".modal")
    dlg.wait_for(timeout=5000)
    dlg.get_by_role("button", name=label).click()
    dlg.wait_for(state="detached", timeout=5000)


# ─── Лента ───────────────────────────────────────────────────────────────────

def test_feed_describes_every_kind_of_event(server, user):
    a, n, y, i = server.api("Аида"), server.api("Андрей"), server.api("Юля"), server.api("Иван")
    tasks = a.tasks()
    t = tasks[0]
    t_arch = tasks[1]
    new_status = "Review" if t["status"] != "Review" else "Blocked"
    n.command("task.update", task_id=t["id"], changes={
        "status": {"from": t["status"], "to": new_status}, "deadline": {"from": t["deadline"], "to": "2026-10-03"}})
    created = y.create(title="Сегментация для КЧ БФ", stream="КЧ БФ", type="Исследование", owner="Юля")
    i.update(t_arch["id"], "archived", True)
    renamed = sum(1 for x in a.tasks(archived=True) if x["stream"] == "Наем")
    assert renamed
    a.command("dict.rename", kind="stream", old="Наем", new="Найм")
    n.command("person.prefs", patch={"era": "1989"})
    gone = tasks[2]
    a.command("task.delete", task_id=gone["id"])

    aida = user("Аида")
    page = open_app(aida, "#/feed")
    page.wait_for_selector(".feed-item", timeout=10000)
    assert page.locator(".page-title").inner_text().strip().endswith("Лента")
    assert page.locator(".feed-day").first.inner_text() == "Сегодня"

    upd = page.locator(f'.feed-item[data-event-type="task.updated"][data-task-id="{t["id"]}"]').first
    assert upd.locator(".feed-actor").inner_text() == "Андрей"
    assert "изменил(а) задачу" in upd.locator(".feed-verb").inner_text()
    assert t["id"] in upd.locator(".feed-target").inner_text()
    st = upd.locator('.feed-change[data-field="status"]')
    if t["status"]:
        assert st.locator(".tag.diff-old").inner_text() == t["status"]
    assert st.locator(".tag:not(.diff-old)").inner_text() == new_status
    assert "3 окт" in upd.locator('.feed-change[data-field="deadline"]').inner_text()
    assert upd.locator(".avatar").get_attribute("data-person") == "Андрей"

    cr = page.locator(f'.feed-item[data-event-type="task.created"][data-task-id="{created["id"]}"]')
    assert "создал(а) задачу" in cr.inner_text()
    assert {"КЧ БФ", "Исследование"} <= set(cr.locator(".tag").all_inner_texts())

    ar = page.locator(f'.feed-item[data-category="archived"][data-task-id="{t_arch["id"]}"]')
    assert "перенёс(ла) задачу в архив" in ar.inner_text()

    rn = page.locator('.feed-item[data-event-type="dict.renamed"]')
    assert rn.count() == 1
    assert rn.locator(".tag.diff-old").inner_text() == "Наем"
    assert "Найм" in rn.locator(".tag:not(.diff-old)").inner_text()
    assert f"Обновлено {renamed}" in rn.inner_text()
    assert rn.locator(".feed-task-link").count() == min(renamed, 8)
    # the per-task echoes of the rename are folded into it
    assert page.locator('.feed-item .feed-change[data-field="stream"]').count() == 0

    era = page.locator('.feed-item[data-event-type="dict.changed"]', has_text="эру")
    assert era.locator(".feed-verb .emoji").inner_text() == "🕊️"
    assert "1989" in era.inner_text()

    dl = page.locator('.feed-item[data-event-type="task.deleted"]')
    assert "удалил(а) задачу" in dl.inner_text()
    assert dl.locator(".feed-target--gone").inner_text().startswith(gone["id"])
    assert dl.get_attribute("data-task-id") is None                     # nothing to open any more
    # older events of the deleted task stay, but no longer link to it
    assert page.locator(f'.feed-item[data-task-id="{gone["id"]}"]').count() == 0

    imp = page.locator('.feed-item[data-event-type="import.done"]')
    assert imp.locator(".feed-system-icon").count() == 1
    assert "Загружены демо-данные" in imp.inner_text()          # the demo seed (not «из Excel», UX review)
    assert page.locator(".feed-end").inner_text() == "Это все события"
    snap(page, "feed-desktop-light")

    # a click on an item opens the task in the side peek
    upd.locator(".feed-target").click()
    page.wait_for_selector(f'.peek[data-peek="{t["id"]}"]', timeout=5000)
    assert f"task={t['id']}" in page.url
    snap(page, "feed-desktop-peek")
    assert no_horizontal_scroll(page)


def test_unread_badge_counts_a_rename_once_and_settings_section_breadcrumbs(server, user):
    aida = user("Аида")
    page = open_app(aida, "#/settings/appearance")
    page.locator(".settings").wait_for(timeout=10000)
    crumbs = page.locator(".topbar .breadcrumbs .crumb-label")
    wait_js(page, "() => document.querySelector('.topbar .breadcrumbs').textContent.includes('Оформление')")
    assert crumbs.all_inner_texts() == ["КЧ Трекер", "Настройки", "Оформление"]
    assert page.locator('.topbar .breadcrumbs [aria-current="page"]').inner_text().strip() == "Оформление"
    go(page, "#/settings/dicts")
    wait_js(page, "() => document.querySelector('.topbar .breadcrumbs').textContent.includes('Свойства и справочники')")
    page.locator('.settings-nav [data-section-link="data"]').click()
    wait_js(page, "() => document.querySelector('.topbar .breadcrumbs').textContent.includes('Данные')")

    seq = server.api("Аида").seq()
    wait_js(page, "(s) => (JSON.parse(localStorage.getItem('kch_ui') || '{}').lastVisitSeq || 0) >= s", arg=seq)
    n = server.api("Андрей")
    stream = next(t["stream"] for t in n.tasks() if t["stream"])
    used = sum(1 for t in n.tasks(archived=True) if t["stream"] == stream)
    assert used >= 2
    n.command("dict.rename", kind="stream", old=stream, new=stream + " (новое имя)")
    assert server.api("Аида").seq() == seq + 1 + used               # dict.renamed + one echo per task
    wait_js(page, "() => { const b = document.querySelector('.sidebar [data-nav=\"feed\"] .sidebar-badge'); return b && b.textContent.trim() === '1'; }", timeout=10000)
    time.sleep(1.0)
    assert badge(page) == "1"                                     # the per-task echoes are not «unread» events
    page.reload()                                                 # the count from api/events skips them too
    page.wait_for_selector(".app[data-views-ready]", timeout=20000)
    wait_js(page, "() => { const b = document.querySelector('.sidebar [data-nav=\"feed\"] .sidebar-badge'); return b && b.textContent.trim() === '1'; }", timeout=10000)


def test_feed_live_prepend_unread_dots_and_mark_read(server, users):
    aida, andrey = users("Аида", "Андрей")
    n = server.api("Андрей")
    pa = open_app(aida, "#/feed")
    pa.wait_for_selector(".feed-item", timeout=10000)
    seq = server.api("Аида").seq()
    wait_js(pa, "(s) => (JSON.parse(localStorage.getItem('kch_ui') || '{}').lastVisitSeq || 0) >= s", arg=seq)

    go(pa, "#/settings")
    pa.wait_for_selector(".settings", timeout=10000)
    t = n.first_task()
    n.update(t["id"], "progress", "Созвонились с заказчиком")
    wait_js(pa, "() => { const b = document.querySelector('.sidebar [data-nav=\"feed\"] .sidebar-badge'); return b && b.textContent.trim() === '1'; }", timeout=10000)

    # a second browser: Андрей picks another era in his profile → Аида's badge counts it live
    pb = open_app(andrey, "#/settings/profile")
    pb.locator('.era-gallery .cover-option[data-era-option="folklore"]').click()
    wait_js(pa, "() => { const b = document.querySelector('.sidebar [data-nav=\"feed\"] .sidebar-badge'); return b && b.textContent.trim() === '2'; }", timeout=10000)

    pa.locator('.sidebar [data-nav="feed"]').click()
    pa.wait_for_selector(".feed-item.is-unread", timeout=10000)
    unread = pa.locator(".feed-item.is-unread")
    assert unread.count() == 2
    assert "эру" in unread.nth(0).inner_text() and "Андрей" in unread.nth(0).inner_text()
    assert "Созвонились с заказчиком" in unread.nth(1).inner_text()
    snap(pa, "feed-desktop-unread")
    # opening the feed marks it read: the badge goes away
    pa.wait_for_selector('.sidebar [data-nav="feed"] .sidebar-badge', state="detached", timeout=5000)

    # live prepend while the feed is open (Андрей adds a stream option in his settings)
    go(pb, "#/settings/dicts?dict=stream")
    pb.locator('[data-action="add-option"]').click()
    pb.locator(".option-add-row input").fill("Живой стрим")
    pb.locator(".option-add-row input").press("Enter")
    pa.wait_for_function("() => { const f = document.querySelector('.feed-item'); return f && f.textContent.includes('Живой стрим'); }", timeout=10000)
    first = pa.locator(".feed-item").first
    assert first.get_attribute("data-event-type") == "dict.changed"
    assert "is-unread" in (first.get_attribute("class") or "")
    time.sleep(1.5)
    assert badge(pa) == ""                       # seen: the page is open
    seq = server.api("Аида").seq()
    wait_js(pa, "(s) => JSON.parse(localStorage.getItem('kch_ui') || '{}').lastVisitSeq === s", arg=seq)


def test_feed_filters_paging_and_my_tasks(server, user):
    a, y, n = server.api("Аида"), server.api("Юля"), server.api("Андрей")
    tasks = a.tasks()
    for k in range(110):
        t = tasks[k % len(tasks)]
        y.update(t["id"], "progress", f"Шаг {k}")
    mine = a.first_task(owner="Аида")
    n.update(mine["id"], "archived", True)

    aida = user("Аида")
    page = open_app(aida, "#/feed")
    page.wait_for_selector(".feed-item", timeout=10000)
    assert page.locator(".feed-item").count() == 100
    page.locator(".feed-more-btn").click()
    page.wait_for_function("() => document.querySelectorAll('.feed-item').length > 100", timeout=10000)
    page.wait_for_selector(".feed-end", timeout=10000)
    assert page.locator(".feed-item").count() == 112          # 110 + archive + the demo import

    # person
    page.locator(".feed-filters .pill", has_text="Человек").click()
    page.locator(".menu .menu-item", has_text="Андрей").click()
    page.wait_for_function("() => location.hash.includes('actor=')", timeout=5000)
    assert set(page.locator(".feed-item .feed-actor").all_inner_texts()) == {"Андрей"}
    assert page.locator(".feed-item").count() == 1
    page.locator(".feed-filters .pill--reset").click()
    page.wait_for_function("() => document.querySelectorAll('.feed-item').length === 112", timeout=5000)

    # only my tasks (owner = Аида now)
    owners = {t["id"]: t["owner"] for t in a.tasks(archived=True)}
    page.locator('.feed-filters [data-filter="mine"]').click()
    page.wait_for_function("() => location.hash.includes('mine=1')", timeout=5000)
    ids = [el.get_attribute("data-task-id") for el in page.locator(".feed-item").all()]
    assert ids and all(owners.get(i) == "Аида" for i in ids), ids
    page.locator('.feed-filters [data-filter="mine"]').click()

    # type: archive
    page.locator(".feed-filters .pill", has_text="Тип").click()
    page.locator(".menu .menu-item", has_text="Архив").click()
    page.wait_for_function("() => location.hash.includes('kind=archived')", timeout=5000)
    cats = {el.get_attribute("data-category") for el in page.locator(".feed-item").all()}
    assert cats == {"archived"}
    snap(page, "feed-desktop-filtered")
    page.locator(".feed-filters .pill--reset").click()
    page.wait_for_function("() => !location.hash.includes('kind=')", timeout=5000)

    # dark theme
    go(page, "#/settings/appearance")
    page.locator('[data-theme-option="dark"]').click()
    page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'", timeout=3000)
    go(page, "#/feed")
    page.wait_for_selector(".feed-item", timeout=10000)
    assert js(page, "getComputedStyle(document.querySelector('.main')).backgroundColor") == DARK_BG
    snap(page, "feed-desktop-dark")


def test_feed_and_settings_on_a_phone_in_a_dark_era(server, user):
    # Иван's era is reputation (dark): without an explicit theme choice the app is dark
    ivan = user("Иван", viewport=MOBILE, has_touch=True, is_mobile=True)
    page = open_app(ivan, "#/feed")
    page.wait_for_selector(".feed-item", timeout=10000)
    assert js(page, "document.documentElement.dataset.theme") == "dark"
    assert no_horizontal_scroll(page)
    snap(page, "feed-mobile-dark-reputation")

    go(page, "#/settings")
    page.wait_for_selector('.settings[data-layout="mobile"]', timeout=10000)
    sections = [el.get_attribute("data-section") for el in page.locator(".settings-section").all()]
    assert sections == ["profile", "appearance", "dicts", "data", "about"]
    assert no_horizontal_scroll(page)
    snap(page, "settings-mobile-dark-reputation")
    page.locator('.settings-nav [data-section-link="dicts"]').tap()
    page.wait_for_function("() => { const r = document.getElementById('settings-dicts').getBoundingClientRect(); return r.top < 200 && r.top > -50; }", timeout=5000)
    snap(page, "settings-mobile-dicts-dark")
    page.locator('[data-theme-option="light"]').tap()
    page.wait_for_function("() => document.documentElement.dataset.theme === 'light'", timeout=3000)
    page.locator('.settings-nav [data-section-link="data"]').tap()
    time.sleep(0.6)
    assert no_horizontal_scroll(page)
    snap(page, "settings-mobile-light-data")
    go(page, "#/feed")
    page.wait_for_selector(".feed-item", timeout=10000)
    snap(page, "feed-mobile-light")


# ─── Настройки ───────────────────────────────────────────────────────────────

def test_settings_nav_theme_default_font_and_full_width(server, user):
    aida = user("Аида")
    page = open_app(aida, "#/settings")
    root = page.locator('.settings[data-layout="desktop"]')
    root.wait_for(timeout=10000)
    assert root.get_attribute("data-section") == "appearance"      # Notion: «Settings» opens the preferences
    assert page.locator(".settings-nav [data-section-link]").count() == 5
    assert page.locator('.settings-nav [data-section-link="appearance"]').get_attribute("aria-current") == "page"
    snap(page, "settings-appearance-desktop-light")

    page.locator('[data-theme-option="dark"]').click()
    page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'", timeout=3000)
    snap(page, "settings-appearance-desktop-dark")
    page.locator('[data-theme-option="light"]').click()
    page.wait_for_function("() => document.documentElement.dataset.theme === 'light'", timeout=3000)
    # keyboard: arrows move inside the radio group
    page.locator('[data-theme-option="light"]').focus()
    page.keyboard.press("ArrowRight")
    page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'", timeout=3000)
    page.keyboard.press("ArrowLeft")
    page.wait_for_function("() => document.documentElement.dataset.theme === 'light'", timeout=3000)

    # default page font: every page without its own font (the feed) follows it
    page.locator('[data-font-option="serif"]').click()
    assert "Georgia" in js(page, "getComputedStyle(document.documentElement).getPropertyValue('--page-font')")
    assert page.locator('[data-font-option="serif"]').get_attribute("aria-checked") == "true"
    go(page, "#/feed")
    page.wait_for_selector(".feed-page", timeout=10000)
    assert "Georgia" in js(page, "getComputedStyle(document.querySelector('.page-title')).fontFamily")
    page.reload()
    page.wait_for_selector(".app[data-views-ready]", timeout=20000)
    page.wait_for_function("() => getComputedStyle(document.querySelector('.page-title')).fontFamily.includes('Georgia')", timeout=5000)
    # a per-page choice still wins (topbar «···» → Шрифт)
    go(page, "#/settings/appearance")
    page.locator('[data-font-option="default"]').click()
    assert "Georgia" not in js(page, "getComputedStyle(document.documentElement).getPropertyValue('--page-font')")
    assert js(page, "localStorage.getItem('kch_default_page_font')") is None

    # full width
    page.locator(".setting-row", has_text="Полная ширина").locator(".switch").click()
    wait_js(page, "JSON.parse(localStorage.getItem('kch_ui')).fullWidth === true")
    go(page, "#/feed")
    page.wait_for_selector(".page.page--full", timeout=5000)

    # the mini-nav switches sections (URL-synced)
    go(page, "#/settings")
    page.locator('.settings-nav [data-section-link="about"]').click()
    page.wait_for_function("() => location.hash === '#/settings/about'", timeout=5000)
    page.wait_for_selector('.settings[data-section="about"] .about-props', timeout=5000)
    assert page.locator('[data-version]').inner_text() == "1.0.0"
    assert "поток событий (SSE)" in page.locator('[data-about="conn"]').inner_text()
    seq = server.api("Аида").seq()
    assert page.locator('[data-about="seq"]').inner_text() == f"№ {seq}"
    assert "всё сохранено" in page.locator('[data-about="pending"]').inner_text()
    assert "На экран Домой" in page.locator(".install-grid").inner_text()
    assert "Установить приложение" in page.locator(".install-grid").inner_text()
    snap(page, "settings-about-desktop-light")


def test_settings_profile_era_gallery_live_preview_and_everyone_sees_it(server, users):
    aida, andrey = users("Аида", "Андрей")
    pa = open_app(aida, "#/settings/profile")
    prev = pa.locator(".era-preview")
    prev.wait_for(timeout=10000)
    assert prev.get_attribute("data-preview-era") == "lover"
    assert pa.locator('.era-gallery .cover-option[data-era-option="lover"]').get_attribute("aria-checked") == "true"
    pa.locator('.era-gallery .cover-option[data-era-option="reputation"]').hover()
    pa.wait_for_function("() => document.querySelector('.era-preview').dataset.previewEra === 'reputation'", timeout=3000)
    assert prev.get_attribute("data-theme") == "dark"            # a dark era previews dark
    assert "reputation" in prev.inner_text()
    snap(pa, "settings-profile-preview-reputation")
    pa.mouse.move(5, 5)
    pa.wait_for_function("() => document.querySelector('.era-preview').dataset.previewEra === 'lover'", timeout=3000)

    pb = open_app(andrey, "#/settings")
    pa.locator('.era-gallery .cover-option[data-era-option="folklore"]').click()
    pa.wait_for_function("() => document.querySelector('.era-preview').dataset.previewEra === 'folklore'", timeout=3000)
    pb.wait_for_function("() => document.querySelector('.sidebar [data-nav=\"person:Аида\"] .sidebar-icon').textContent.includes('🌲')", timeout=10000)
    wait_api(lambda: dict_item(server.api("Андрей"), "person", "Аида")["extra"].get("era"), "folklore")

    # keyboard: arrows move the focus (and the preview), Enter applies
    pa.locator('.era-gallery .cover-option[data-era-option="folklore"]').focus()
    pa.keyboard.press("ArrowRight")
    pa.wait_for_function("() => document.activeElement && document.activeElement.dataset.eraOption === 'evermore'", timeout=3000)
    assert prev.get_attribute("data-preview-era") == "evermore"
    pa.keyboard.press("Enter")
    wait_api(lambda: dict_item(server.api("Андрей"), "person", "Аида")["extra"].get("era"), "evermore")
    snap(pa, "settings-profile-desktop-light")


def test_settings_dictionaries_admin_editor_and_read_only_for_others(server_factory, users):
    srv = server_factory(env={"TRACKER_ADMINS": "Аида"})
    aida, andrey = users("Аида", "Андрей", srv=srv)
    a = srv.api("Аида")
    pa = open_app(aida, "#/settings/dicts?dict=stream")
    pa.wait_for_selector(".option-row", timeout=10000)
    values = [it["value"] for it in dict_items(a, "stream")]
    assert [el.get_attribute("data-option") for el in pa.locator(".option-row").all()] == values
    used = next(v for v in values if any(t["stream"] == v for t in a.tasks(archived=True)))
    n_used = sum(1 for t in a.tasks(archived=True) if t["stream"] == used)
    assert option(pa, used).locator(".option-count").inner_text().startswith(str(n_used))

    # a non-admin sees the same list read-only
    pb = open_app(andrey, "#/settings/dicts?dict=stream")
    pb.wait_for_selector(".option-row", timeout=10000)
    assert pb.locator(".dict-readonly").count() == 1
    assert pb.locator(".option-handle, .option-more, [data-action='add-option']").count() == 0

    # add → both see it
    pa.locator('[data-action="add-option"]').click()
    pa.locator(".option-add-row input").fill("Пилоты")
    pa.locator(".option-add-row input").press("Enter")
    option(pa, "Пилоты").wait_for(timeout=5000)
    option(pb, "Пилоты").wait_for(timeout=10000)
    # duplicate name → inline error, nothing sent
    pa.locator(".option-add-row input").fill(used)
    pa.locator(".option-add-row input").press("Enter")
    assert "уже есть" in pa.locator(".option-add-err").inner_text()
    pa.locator(".option-add-row input").press("Escape")

    # color via the swatch menu → Notion purple (stored as its light bg hex)
    option(pa, "Пилоты").hover()
    option(pa, "Пилоты").locator(".option-swatch-btn").click()
    pa.locator('.option-color-menu [data-color-option="purple"]').click()
    wait_api(lambda: (dict_item(a, "stream", "Пилоты") or {}).get("color"), "#E8DEEE")
    pb.wait_for_function("() => { const t = document.querySelector('.option-row[data-option=\"Пилоты\"] .tag'); return t && t.classList.contains('tag--purple'); }", timeout=10000)

    # inline rename of an option in use → «Переименовать во всех N задачах?»
    option(pa, used).hover()
    option(pa, used).locator(".option-name").click()
    inp = option(pa, used).locator(".option-inline-input")
    inp.fill(used + " (новое)")
    inp.press("Enter")
    dlg = pa.locator(".modal")
    dlg.wait_for(timeout=5000)
    assert f"Переименовать во всех {n_used}" in dlg.inner_text()
    snap(pa, "settings-dicts-rename-confirm")
    dlg.get_by_role("button", name="Переименовать").click()
    wait_api(lambda: sum(1 for t in a.tasks(archived=True) if t["stream"] == used + " (новое)"), n_used)
    option(pb, used + " (новое)").wait_for(timeout=10000)
    used = used + " (новое)"

    # reorder with the keyboard: ↑ on the focused handle
    order = [it["value"] for it in dict_items(a, "stream")]
    last = order[-1]
    option(pa, last).locator(".option-handle").focus()
    pa.keyboard.press("ArrowUp")
    expected = order[:-2] + [last, order[-2]]
    wait_api(lambda: [it["value"] for it in dict_items(a, "stream")], expected)
    assert pa.evaluate("() => document.activeElement.closest('.option-row').dataset.option") == last

    # reorder with the pointer: drag the 3rd option above the 1st
    order = [it["value"] for it in dict_items(a, "stream")]
    h = option(pa, order[2]).locator(".option-handle")
    option(pa, order[2]).hover()
    hb = h.bounding_box()
    top = option(pa, order[0]).bounding_box()
    pa.mouse.move(hb["x"] + hb["width"] / 2, hb["y"] + hb["height"] / 2)
    pa.mouse.down()
    pa.mouse.move(hb["x"] + hb["width"] / 2, top["y"] + 4, steps=8)
    assert pa.locator(".option-row.is-dragging").count() == 1
    assert pa.locator(".option-drop").count() == 1
    snap(pa, "settings-dicts-dragging")
    pa.mouse.up()
    expected = [order[2], order[0], order[1]] + order[3:]
    wait_api(lambda: [it["value"] for it in dict_items(a, "stream")], expected)
    pb.wait_for_function("(v) => document.querySelector('.option-row').dataset.option === v", arg=order[2], timeout=10000)

    # statuses: «Финальный» toggle in the option menu
    pa.locator('.dict-tabs [data-kind="status"]').click()
    pa.wait_for_function("() => !location.hash.includes('dict=')", timeout=5000)
    go(pb, "#/settings/dicts")
    option(pb, "Review").wait_for(timeout=5000)
    option(pa, "Review").hover()
    option(pa, "Review").locator(".option-more").click()
    ed = pa.locator(".option-editor")
    ed.wait_for(timeout=5000)
    assert ed.locator('[data-action="delete-option"]').get_attribute("aria-disabled") == "true"
    assert "Используется" in ed.locator('[data-action="delete-option"]').get_attribute("title")
    snap(pa, "settings-dicts-option-menu")
    ed.locator(".switch", has_text="Финальный").click()
    wait_api(lambda: dict_item(a, "status", "Review")["final"], True)
    pb.wait_for_function("() => document.querySelector('.option-row[data-option=\"Review\"]').textContent.includes('финальный')", timeout=10000)
    ed.locator(".switch", has_text="Финальный").click()
    wait_api(lambda: dict_item(a, "status", "Review")["final"], False)
    pa.keyboard.press("Escape")
    ed.wait_for(state="detached", timeout=3000)

    # «Активен» off: the option stays in its tasks but leaves the pickers
    pa.locator('.dict-tabs [data-kind="stream"]').click()
    go(pb, "#/settings/dicts?dict=stream")
    option(pb, "Пилоты").wait_for(timeout=5000)
    option(pa, "Пилоты").hover()
    option(pa, "Пилоты").locator(".option-more").click()
    pa.locator(".option-editor .switch", has_text="Активен").click()
    wait_api(lambda: dict_item(a, "stream", "Пилоты")["active"], False)
    pb.wait_for_function("() => document.querySelector('.option-row[data-option=\"Пилоты\"]').classList.contains('is-inactive')", timeout=10000)
    pa.keyboard.press("Escape")

    # people: era and SSO login of a teammate
    pa.locator('.dict-tabs [data-kind="person"]').click()
    option(pa, "Катя").hover()
    option(pa, "Катя").locator(".option-more").click()
    ed = pa.locator(".option-editor")
    ed.wait_for(timeout=5000)
    ed.locator('select[data-field="era"]').select_option("showgirl")
    wait_api(lambda: dict_item(a, "person", "Катя")["extra"].get("era"), "showgirl")
    ed.locator('input[data-field="login"]').fill("e.katina")
    ed.locator('input[data-field="login"]').press("Enter")
    wait_api(lambda: dict_item(a, "person", "Катя")["extra"].get("login"), "e.katina")
    pa.keyboard.press("Escape")
    assert "e.katina" in option(pa, "Катя").inner_text()
    pb.wait_for_function("() => document.querySelector('.sidebar [data-nav=\"person:Катя\"] .sidebar-icon').textContent.includes('🧡')", timeout=10000)
    snap(pa, "settings-dicts-people")

    # delete an unused option (confirm)
    pa.locator('.dict-tabs [data-kind="stream"]').click()
    option(pa, "Пилоты").hover()
    option(pa, "Пилоты").locator(".option-more").click()
    pa.locator('.option-editor [data-action="delete-option"]').click()
    confirm_modal(pa, "Удалить")
    option(pa, "Пилоты").wait_for(state="detached", timeout=5000)
    option(pb, "Пилоты").wait_for(state="detached", timeout=10000)
    assert dict_item(a, "stream", "Пилоты") is None
    snap(pb, "settings-dicts-readonly-light")


def test_settings_dictionary_refusals_dict_in_use_and_lockout(server_factory, user):
    srv = server_factory(env={"TRACKER_ADMINS": "Аида"})
    a = srv.api("Аида")
    a.command("dict.upsert", kind="type", value="Разовая", patch={})
    aida = user("Аида", srv=srv)
    aida.errors.allow(r"409")   # the refused commands (Chrome logs the failed request)
    page = open_app(aida, "#/settings/dicts?dict=type")
    option(page, "Разовая").wait_for(timeout=10000)
    # this browser loses the connection; meanwhile a teammate starts using the (still unused) option, so the
    # delete queued here reaches the server when the option IS in use → 409 dict_in_use
    aida.context.set_offline(True)
    page.wait_for_selector('.conn-status[data-conn="offline"], .conn-status[data-conn="connecting"]', timeout=15000)
    t = a.first_task()
    a.update(t["id"], "type", "Разовая")
    option(page, "Разовая").hover()
    option(page, "Разовая").locator(".option-more").click()
    page.wait_for_selector(".option-editor", timeout=5000)
    assert page.locator('.option-editor [data-action="delete-option"]').get_attribute("aria-disabled") is None
    page.locator('.option-editor [data-action="delete-option"]').click()
    confirm_modal(page, "Удалить")
    aida.context.set_offline(False)
    note = page.locator('.settings-notice[data-notice="dict_in_use"]')
    note.wait_for(timeout=10000)
    assert "используется в 1 задаче" in note.inner_text()
    assert page.locator('.toast--error').count() >= 1                   # the outbox toasts it once as well
    snap(page, "settings-dicts-dict-in-use")
    note.get_by_role("button", name="Сделать неактивным").click()
    wait_api(lambda: dict_item(a, "type", "Разовая")["active"], False)
    page.wait_for_function("() => document.querySelector('.option-row[data-option=\"Разовая\"]').classList.contains('is-inactive')", timeout=5000)

    # people: I cannot switch myself off (disabled), and deleting myself is refused by the server (lockout)
    for task in a.tasks(archived=True):
        if task["owner"] == "Аида":
            a.update(task["id"], "owner", "Иван")
    page.locator('.dict-tabs [data-kind="person"]').click()
    me = option(page, "Аида")
    me.wait_for(timeout=5000)
    page.wait_for_function("() => document.querySelector('.option-row[data-option=\"Аида\"] .option-count').dataset.count === '0'", timeout=10000)
    me.hover()
    me.locator(".option-more").click()
    ed = page.locator(".option-editor")
    ed.wait_for(timeout=5000)
    assert ed.locator(".switch", has_text="Активен").locator("input").is_disabled()
    ed.locator('[data-action="delete-option"]').click()
    confirm_modal(page, "Удалить")
    lock = page.locator('.settings-notice[data-notice="lockout"]')
    lock.wait_for(timeout=10000)
    assert "Нельзя изменить участника «Аида»" in lock.inner_text()
    assert "самого себя" in lock.inner_text()
    assert dict_item(a, "person", "Аида") is not None
    snap(page, "settings-dicts-lockout")


def test_settings_excel_export_and_import_dry_run_then_replace(server, users):
    aida, andrey = users("Аида", "Андрей")
    pb = open_app(andrey, "#/feed")
    pb.wait_for_selector(".feed-item", timeout=10000)
    pa = open_app(aida, "#/settings/data")
    pa.wait_for_selector('.settings-section[data-section="data"]', timeout=10000)
    assert pa.locator('[data-export="archived"]').get_attribute("href") == "api/export.xlsx?archived=1"
    assert pa.locator('[data-export="active"]').get_attribute("href") == "api/export.xlsx?archived=0"
    r = aida.context.request.get(srv_url(pa) + "api/export.xlsx?archived=0")
    assert r.ok and r.headers["content-type"].startswith("application/vnd.openxmlformats")

    before = len(server.api("Аида").tasks(archived=True))
    pa.set_input_files(".import-file", str(fixture_xlsx()))
    pa.wait_for_selector(".import-preview", timeout=20000)
    assert len(server.api("Аида").tasks(archived=True)) == before        # a dry run changes nothing
    summary = pa.locator(".import-summary")
    assert summary.locator('tr[data-key="tasks"] td').inner_text() == "20"
    assert pa.locator(".import-warning-list li").count() >= 1
    assert pa.locator(".drift-table tbody tr").count() >= 1
    assert pa.locator(".import-summary .emoji").count() >= 1                # «⚙ Конфиг»: the emoji is wrapped
    snap(pa, "settings-import-dry-run")
    pa.locator(".drift-table").scroll_into_view_if_needed()
    snap(pa, "settings-import-drift")

    pa.locator('[data-action="import-run"]').click()
    dlg = pa.locator(".modal")
    dlg.wait_for(timeout=5000)
    assert "заменит все задачи и справочники" in dlg.inner_text()
    snap(pa, "settings-import-confirm")
    dlg.locator('[data-action="confirm-import"]').click()
    pa.wait_for_selector(".import-done", timeout=30000)
    assert "Данные заменены: 20 задач" in pa.locator(".import-done").inner_text()
    wait_api(lambda: len(server.api("Аида").tasks(archived=True)), 20, timeout=15)
    # the other browser re-syncs by itself and its feed shows the import
    pb.wait_for_function("() => [...document.querySelectorAll('.feed-item[data-event-type=\"import.done\"]')].some((e) => e.textContent.includes('загрузил(а) данные из Excel (20 задач)'))", timeout=20000)
    snap(pa, "settings-import-done")


def srv_url(page) -> str:
    return re.match(r"^(https?://[^/]+/)", page.url).group(1)


def test_settings_import_is_admin_only(server_factory, user):
    srv = server_factory(env={"TRACKER_ADMINS": "Аида"})
    andrey = user("Андрей", srv=srv)
    page = open_app(andrey, "#/settings/data")
    page.wait_for_selector(".import-locked", timeout=10000)
    assert page.locator(".import-file").count() == 0
    assert "Только для администраторов" in page.locator(".import-locked").inner_text()
    # the export stays available to everyone
    assert page.locator('[data-export="archived"]').count() == 1


def test_settings_logout_and_the_sso_header_mode(server_factory, user):
    srv = server_factory()
    a = srv.api("Аида")
    a.command("dict.upsert", kind="person", value="Аида", patch={"extra": {"login": "a.ismailova"}})
    aida = user("Аида", srv=srv)
    page = open_app(aida, "#/settings/profile")
    assert "a.ismailova" in page.locator(".profile-meta").inner_text()
    page.locator('[data-action="logout"]').click()
    page.wait_for_selector(".auth-card", timeout=10000)
    aida.close()

    # SSO proxy header without a team password: «Выйти» would do nothing → explained instead
    srv.close_clients()
    srv.env["TRACKER_AUTH_HEADER"] = "X-Remote-User"
    srv.restart()
    sso = user(None, srv=srv, extra_http_headers={"X-Remote-User": "a.ismailova"})
    page = open_app(sso, "#/settings/profile")
    row = page.locator(".logout-row")
    row.wait_for(timeout=10000)
    assert row.locator("button").count() == 0
    assert "SSO" in row.inner_text()
    snap(page, "settings-profile-sso")

    # the same server reached WITHOUT the header (login-options: cookie_login false): the login page explains
    # SSO instead of offering the name picker (picking a name would be refused anyway)
    anon = user(None, srv=srv)
    lp = anon.goto("#/backlog")
    lp.wait_for_selector(".auth-card", timeout=15000)
    lp.wait_for_selector(".auth-card .callout", timeout=10000)
    assert "SSO" in lp.locator(".auth-card .callout").inner_text()
    assert lp.locator(".person-grid").count() == 0 and lp.locator(".auth-submit").count() == 0
    assert lp.locator(".auth-retry").count() == 1
