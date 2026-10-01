"""Security fixes visible in the UI: the login page under the failed-login budget (429) and the feed not
linking events from before an import to today's task with the same id.

Run: python -m pytest -q -m e2e tests/e2e/test_security_ui.py
"""

from __future__ import annotations

import io
import re

import httpx
import openpyxl
import pytest

from .helpers import js_function, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18183, 18189)
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def js(page, expr: str, arg=None):
    return page.evaluate(js_function(expr), arg)


def test_login_page_shows_the_rate_limit_and_waits(server_factory, user):
    srv = server_factory(env={"TRACKER_PASSWORD": "секрет"})
    # somebody guessed from this address (the browser's too: 127.0.0.1) until the budget ran out
    with httpx.Client(base_url=srv.url, timeout=30) as c:
        codes = [c.post("api/login", json={"name": "Аида", "password": f"guess{i}"}).status_code for i in range(11)]
    assert codes[:10] == [401] * 10 and codes[10] == 429
    anon = user(None, srv=srv)
    page = anon.goto("")
    page.wait_for_selector(".auth-card", timeout=15000)
    page.locator('.person-option[data-person="Аида"]').click()
    page.fill("#kch-login-pw", "секрет")  # even the right password waits
    page.locator(".auth-submit").click()
    page.wait_for_selector(".auth-error--wait", timeout=10000)
    text = page.locator(".auth-error").inner_text()
    assert "Слишком много неудачных попыток входа" in text and re.search(r"через \d+ секунд", text), text
    btn = page.locator(".auth-submit")
    assert btn.is_disabled() and re.fullmatch(r"Подождите \d+ с", btn.inner_text().strip()), btn.inner_text()
    left = int(btn.get_attribute("data-wait"))
    assert 1 <= left <= 30
    page.wait_for_timeout(2200)  # the countdown runs
    assert int(btn.get_attribute("data-wait")) < left
    assert page.locator(".auth-card").is_visible() and page.locator(".app .sidebar").count() == 0  # not logged in
    shot(page, "security-login-rate-limited")


def _workbook_with_title(xlsx: bytes, task_id: str, title: str) -> bytes:
    wb = openpyxl.load_workbook(io.BytesIO(xlsx))
    ws = wb[wb.sheetnames[0]]
    hdr = None
    for row in ws.iter_rows(min_row=1, max_row=10):
        vals = [c.value for c in row]
        if "ID" in vals:
            hdr, hdr_row = vals, row[0].row
            break
    assert hdr, "no header row"
    id_col, title_col = hdr.index("ID") + 1, hdr.index("Задача") + 1
    for r in range(hdr_row + 1, ws.max_row + 1):
        if ws.cell(r, id_col).value == task_id:
            ws.cell(r, title_col, title)
            break
    else:
        raise AssertionError(f"{task_id} not in the sheet")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_feed_does_not_link_events_from_before_an_import(server, user):
    api = server.api("Аида")
    tid = "T-5"
    api.update(tid, "title", "До импорта: старое название")
    before_seq = api.seq()
    # the sheet (authoritative for its own ids) now has another task under T-5
    xlsx = _workbook_with_title(api.http.get("api/export.xlsx").content, tid, "Из таблицы: совсем другая задача")
    r = api.http.post("api/admin/import", content=xlsx, headers={"content-type": XLSX_MIME})
    assert r.status_code == 200, r.text
    boot = api.bootstrap()
    assert boot["last_import_seq"] == r.json()["seq"] > before_seq
    api.update(tid, "comment", "после импорта")
    aida = user("Аида")
    page = aida.goto("#/feed")
    page.wait_for_selector(".feed .feed-item", timeout=20000)
    wait_js(page, f"!!document.querySelector('article.feed-item[data-seq=\"{before_seq}\"]')")
    old = page.locator(f'article.feed-item[data-seq="{before_seq}"]')
    assert old.get_attribute("data-task-id") is None  # not a link to today's T-5
    target = old.locator(".feed-target")
    assert "До импорта: старое название" in target.inner_text()
    assert "совсем другая" not in old.inner_text()
    assert "до импорта" in (target.get_attribute("title") or "")
    new = page.locator(f'article.feed-item[data-task-id="{tid}"]').first
    assert "Из таблицы: совсем другая задача" in new.locator(".feed-target").inner_text()
    shot(page, "security-feed-before-import")
