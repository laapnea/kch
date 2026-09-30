"""HTTP API tests via httpx.ASGITransport (non-streaming routes)."""

from __future__ import annotations

import sys
import time
import types

import pytest

import kch_tracker
from kch_tracker import api as api_mod
from kch_tracker.auth import COOKIE_NAME, sign_session, verify_session
from tests.conftest import login, new_cmd, upd

pytestmark = pytest.mark.anyio

CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")


def assert_error(r, status, error=None):
    assert r.status_code == status, r.text
    body = r.json()
    assert body["ok"] is False and isinstance(body["message"], str) and isinstance(body["details"], dict)
    if error:
        assert body["error"] == error
    return body


def assert_security_headers(r):
    assert r.headers["content-security-policy"] == CSP
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["referrer-policy"] == "same-origin"


# ─── public endpoints & auth ─────────────────────────────────────────────────

async def test_public_endpoints(asgi):
    app, c = await asgi()
    r = await c.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True, "seq": 0, "queue": 0, "subscribers": 0, "version": "1.0.0"}
    assert_security_headers(r)
    r = await c.get("/api/login-options")
    body = r.json()
    assert body["password_required"] is False and body["auth_header"] is False
    assert body["people"][0] == {"value": "Иван", "color": None, "era": "reputation"}
    assert len(body["people"]) == 10


@pytest.mark.parametrize("path", ["/api/me", "/api/bootstrap", "/api/events", "/api/stream",
                                  "/api/tasks/T-1/history", "/api/export.xlsx"])
async def test_auth_required(asgi, path):
    _, c = await asgi()
    r = await c.get(path)
    assert_error(r, 401, "unauthenticated")
    assert_security_headers(r)


async def test_login_no_password(asgi):
    _, c = await asgi()
    t0 = time.monotonic()
    r = await c.post("/api/login", json={"name": "Никто"})
    assert_error(r, 401)
    assert time.monotonic() - t0 >= 0.45
    r = await c.post("/api/login", json={"name": "Аида"})
    assert r.status_code == 200 and r.json() == {"ok": True, "me": {"name": "Аида", "is_admin": True, "era": "lover"}}
    cookie = r.headers["set-cookie"]
    assert COOKIE_NAME in cookie and "HttpOnly" in cookie and "SameSite=lax" in cookie.replace("Lax", "lax")
    assert "Max-Age=15552000" in cookie and "Secure" not in cookie
    r = await c.get("/api/me")
    assert r.json() == {"name": "Аида", "is_admin": True, "era": "lover"}
    r = await c.post("/api/logout", json={})
    assert r.status_code == 200
    c.cookies.clear()
    assert (await c.get("/api/me")).status_code == 401


async def test_login_password(asgi):
    _, c = await asgi(password="s3cret")
    assert (await c.get("/api/login-options")).json()["password_required"] is True
    t0 = time.monotonic()
    r = await c.post("/api/login", json={"name": "Аида", "password": "wrong"})
    assert_error(r, 401, "bad_password")
    assert time.monotonic() - t0 >= 0.45
    assert_error(await c.post("/api/login", json={"name": "Аида"}), 401)
    await login(c, "Аида", "s3cret")
    assert (await c.get("/api/me")).status_code == 200


async def test_cookie_secure_setting(asgi):
    _, c = await asgi(cookie_secure=True)
    r = await c.post("/api/login", json={"name": "Аида"})
    assert "Secure" in r.headers["set-cookie"]


async def test_session_signing():
    tok = sign_session("k", "Аида|x", issued=int(time.time()))
    assert verify_session("k", tok) == "Аида|x"
    assert verify_session("other", tok) is None
    assert verify_session("k", tok[:-1] + ("0" if tok[-1] != "0" else "1")) is None
    assert verify_session("k", "garbage") is None and verify_session("k", None) is None
    old = sign_session("k", "Аида", issued=int(time.time()) - 181 * 86400)
    assert verify_session("k", old) is None


async def test_tampered_cookie_and_inactive_person(asgi):
    app, c = await asgi()
    c.cookies.set(COOKIE_NAME, sign_session("wrong-secret", "Аида"))
    assert_error(await c.get("/api/me"), 401)
    c.cookies.clear()
    await login(c, "Аида")
    r = await c.post("/api/commands", json=new_cmd("dict.upsert", kind="person", value="Иван", patch={"active": False}))
    assert r.json()["result"] == "applied"
    assert_error(await c.post("/api/login", json={"name": "Иван"}), 401)
    c.cookies.set(COOKIE_NAME, sign_session(app.state.settings.secret, "Иван"))
    assert_error(await c.get("/api/me"), 401)
    assert "Иван" not in [p["value"] for p in (await c.get("/api/login-options")).json()["people"]]


async def test_auth_header_mode(asgi):
    _, c = await asgi(auth_header="X-Remote-User")
    assert (await c.get("/api/login-options")).json()["auth_header"] is True
    await login(c, "Аида")
    r = await c.post("/api/commands", json=new_cmd("dict.upsert", kind="person", value="Андрей",
                                                     patch={"extra": {"login": "A.Kushnirov"}}))
    assert r.status_code == 200
    c.cookies.clear()
    assert (await c.get("/api/me", headers={"X-Remote-User": "a.kushnirov"})).json()["name"] == "Андрей"
    assert (await c.get("/api/me", headers={"X-Remote-User": "Катя".encode()})).json()["name"] == "Катя"
    assert_error(await c.get("/api/me", headers={"X-Remote-User": "stranger"}), 403, "forbidden")
    assert_error(await c.get("/api/me"), 401)  # header absent → cookie required
    await login(c, "Юля")
    # header present wins over the cookie
    assert (await c.get("/api/me", headers={"X-Remote-User": "Катя".encode()})).json()["name"] == "Катя"
    assert (await c.get("/api/me")).json()["name"] == "Юля"


async def test_admins(asgi):
    _, c = await asgi(admins="Андрей")
    await login(c, "Аида")
    me = (await c.get("/api/me")).json()
    assert me["is_admin"] is False
    boot = (await c.get("/api/bootstrap")).json()
    assert boot["admins_all"] is False and boot["me"]["is_admin"] is False
    for cmd in (new_cmd("dict.upsert", kind="stream", value="X", patch={}),
                new_cmd("task.delete", task_id="T-1"),
                new_cmd("dict.delete", kind="type", value="AdHoc")):
        assert_error(await c.post("/api/commands", json=cmd), 403, "forbidden")
    r = await c.post("/api/admin/import", content=b"PK", headers={"Content-Type": api_mod.XLSX_MIME})
    assert_error(r, 403)
    # but everyone can create/update and set their own era
    r = await c.post("/api/commands", json=new_cmd("task.create", data={"title": "x"}))
    assert r.json()["result"] == "applied"
    r = await c.post("/api/commands", json=new_cmd("person.prefs", patch={"era": "ttpd"}))
    assert r.json()["result"] == "applied"
    assert (await c.get("/api/me")).json()["era"] == "ttpd"
    await login(c, "Андрей")
    assert (await c.get("/api/me")).json()["is_admin"] is True
    r = await c.post("/api/commands", json=new_cmd("task.delete", task_id="T-1"))
    assert r.json()["result"] == "applied"


async def test_csrf_content_type_rule(asgi):
    _, c = await asgi()
    r = await c.post("/api/login", content='{"name":"Аида"}', headers={"Content-Type": "text/plain"})
    assert_error(r, 415, "unsupported_media_type")
    r = await c.post("/api/login", data={"name": "Аида"})  # form-urlencoded
    assert_error(r, 415)
    await login(c)
    body = '{"cmd_id":"x","type":"task.create","data":{"title":"x"}}'
    for ct in ("text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", None):
        headers = {"Content-Type": ct} if ct else {}
        assert_error(await c.post("/api/commands", content=body.encode(), headers=headers), 415)
    r = await c.post("/api/commands", content=body.encode(), headers={"Content-Type": "application/json; charset=utf-8"})
    assert r.status_code == 200
    assert_error(await c.post("/api/presence", content=b"{}", headers={"Content-Type": "text/plain"}), 415)
    assert_error(await c.post("/api/logout", content=b"{}", headers={"Content-Type": "text/plain"}), 415)
    r = await c.post("/api/admin/import", json={})
    assert_error(r, 415)
    assert_error(await c.post("/api/commands", content=b"{bad json", headers={"Content-Type": "application/json"}), 400, "malformed")


# ─── data endpoints ──────────────────────────────────────────────────────────

async def test_bootstrap_and_commands(asgi):
    _, c = await asgi()
    await login(c)
    boot = (await c.get("/api/bootstrap")).json()
    assert set(boot) == {"me", "dicts", "tasks", "seq", "server_time", "version", "admins_all"}
    assert boot["tasks"] == [] and boot["seq"] == 0 and boot["admins_all"] is True and boot["version"] == "1.0.0"
    assert list(boot["dicts"]) == ["status", "type", "priority", "person", "stream"]
    assert [i["value"] for i in boot["dicts"]["status"]][:2] == ["Backlog", "In Progress"]
    r = await c.post("/api/commands", json=new_cmd("task.create", data={"title": "Через API", "owner": "Аида"}))
    body = r.json()
    assert r.status_code == 200 and body["ok"] and body["result"] == "applied" and body["seq"] == 1
    r = await c.post("/api/commands", json=upd("T-1", "status", "Backlog", "Review"))
    assert r.json()["result"] == "applied"
    r = await c.post("/api/commands", json=upd("T-1", "status", "Backlog", "Done"))
    assert r.json()["result"] == "conflict" and r.json()["conflicts"][0]["theirs"] == "Review"
    body = assert_error(await c.post("/api/commands", json=upd("T-1", "start_date", None, "завтра")), 422, "validation")
    assert "start_date" in body["details"]
    assert_error(await c.post("/api/commands", json=upd("T-404", "title", "a", "b")), 404, "not_found")
    assert_error(await c.post("/api/commands", json={"type": "task.create"}), 400, "malformed")
    boot = (await c.get("/api/bootstrap")).json()
    assert boot["seq"] == 2 and boot["tasks"][0]["status"] == "Review" and boot["tasks"][0]["version"] == 2
    # history newest first
    hist = (await c.get("/api/tasks/T-1/history")).json()["events"]
    assert [e["type"] for e in hist] == ["task.updated", "task.created"]
    assert_error(await c.get("/api/tasks/T-404/history"), 404)
    assert r.headers.get("cache-control") == "no-store"


async def test_events_endpoint(asgi):
    _, c = await asgi()
    await login(c)
    for i in range(7):
        await c.post("/api/commands", json=new_cmd("task.create", data={"title": f"t{i}"}))
    r = (await c.get("/api/events", params={"since": 2, "limit": 3})).json()
    assert [e["seq"] for e in r["events"]] == [3, 4, 5] and r["seq"] == 7 and r["resync"] is False
    ev = r["events"][0]
    assert set(ev) == {"seq", "ts", "actor", "type", "entity_id", "version", "cmd_id", "payload"}
    r = (await c.get("/api/events", params={"since": 7})).json()
    assert r["events"] == [] and r["resync"] is False
    r = (await c.get("/api/events", params={"since": 99})).json()
    assert r["resync"] is True and r["events"] == []
    r = (await c.get("/api/events", params={"before": "", "limit": 3})).json()
    assert [e["seq"] for e in r["events"]] == [7, 6, 5]
    r = (await c.get("/api/events", params={"before": 5, "limit": 10})).json()
    assert [e["seq"] for e in r["events"]] == [4, 3, 2, 1]
    assert_error(await c.get("/api/events", params={"since": "x"}), 400)


async def test_events_resync_on_large_gap(asgi, monkeypatch):
    monkeypatch.setattr(api_mod, "REPLAY_LIMIT", 3)
    _, c = await asgi()
    await login(c)
    for i in range(5):
        await c.post("/api/commands", json=new_cmd("task.create", data={"title": f"t{i}"}))
    assert (await c.get("/api/events", params={"since": 1})).json()["resync"] is True
    assert (await c.get("/api/events", params={"since": 2})).json()["resync"] is False


async def test_presence_endpoint(asgi):
    app, c = await asgi()
    await login(c)
    r = await c.post("/api/presence", json={"client_id": "c1", "viewing": "T-5"})
    assert r.json()["presence"] == {"users": [{"name": "Аида", "clients": 1, "viewing": ["T-5"]}]}
    r = await c.post("/api/presence", json={"client_id": "c1", "leave": True})
    assert r.json()["presence"] == {"users": []}
    assert_error(await c.post("/api/presence", json={"viewing": "T-1"}), 400)


# ─── xlsx endpoints (fake xlsx_io module, duck-typed ImportResult) ──────────

@pytest.fixture
def fake_xlsx(monkeypatch):
    calls = {}
    mod = types.ModuleType("kch_tracker.xlsx_io")

    def parse_workbook(src, *, tz="Europe/Moscow"):
        calls["parse"] = (bytes(src), tz)
        if src == b"broken":
            raise ValueError("not a zip file")
        return types.SimpleNamespace(
            tasks=[{"id": "T-5", "title": "Импортированная", "status": "Review", "stream": "КЧ ММ", "rank": 1},
                   {"id": "T-09", "title": "Вторая", "archived": True, "rank": 2}],
            dicts={}, warnings=["предупреждение"], drift=[{"task_id": "T-5", "person": "Иван", "field": "status",
                                                           "backlog": "Review", "sheet": "Done"}],
            summary={"tasks": 2})

    def build_workbook(tasks, dicts, *, today, include_archived=True):
        calls["build"] = (len(tasks), sorted(dicts), today, include_archived)
        return b"PK\x03\x04fake"

    mod.parse_workbook = parse_workbook
    mod.build_workbook = build_workbook
    monkeypatch.setitem(sys.modules, "kch_tracker.xlsx_io", mod)
    monkeypatch.setattr(kch_tracker, "xlsx_io", mod, raising=False)
    return calls


async def test_admin_import_and_export(asgi, fake_xlsx):
    app, c = await asgi()
    await login(c)
    await c.post("/api/commands", json=new_cmd("task.create", data={"title": "старое"}))
    xlsx = {"Content-Type": api_mod.XLSX_MIME}
    r = await c.post("/api/admin/import?mode=replace&dry_run=1", content=b"PKdata", headers=xlsx)
    assert r.json()["dry_run"] is True and fake_xlsx["parse"] == (b"PKdata", "Europe/Moscow")
    assert len((await c.get("/api/bootstrap")).json()["tasks"]) == 1
    r = await c.post("/api/admin/import?mode=replace", content=b"PKdata", headers=xlsx)
    body = r.json()
    assert r.status_code == 200 and body["ok"] is True
    assert body["summary"]["tasks"] == 2 and "предупреждение" in body["warnings"]
    assert body["drift"][0]["task_id"] == "T-5" and body["seq"] == 2
    boot = (await c.get("/api/bootstrap")).json()
    assert [t["id"] for t in boot["tasks"]] == ["T-5", "T-09"]
    ev = (await c.get("/api/events", params={"since": 1})).json()["events"][0]
    assert ev["type"] == "import.done" and ev["payload"]["summary"]["tasks"] == 2
    assert_error(await c.post("/api/admin/import?mode=merge", content=b"PK", headers=xlsx), 400)
    assert_error(await c.post("/api/admin/import", content=b"broken", headers=xlsx), 422, "bad_xlsx")
    assert_error(await c.post("/api/admin/import", content=b"", headers=xlsx), 400)
    # export
    r = await c.get("/api/export.xlsx")
    assert r.status_code == 200 and r.content == b"PK\x03\x04fake"
    assert r.headers["content-type"] == api_mod.XLSX_MIME
    assert r.headers["content-disposition"].startswith('attachment; filename="kch-tracker-20')
    assert fake_xlsx["build"][0] == 2 and fake_xlsx["build"][3] is True
    await c.get("/api/export.xlsx", params={"archived": "0"})
    assert fake_xlsx["build"][3] is False


# ─── static & headers ────────────────────────────────────────────────────────

async def test_static_serving(asgi, tmp_path, monkeypatch):
    root = tmp_path / "static"
    (root / "vendor").mkdir(parents=True)
    (root / "icons").mkdir()
    (root / "js").mkdir()
    (root / "index.html").write_text("<!doctype html><title>x</title>", encoding="utf-8")
    (root / "sw.js").write_text("self.x=1", encoding="utf-8")
    (root / "js" / "main.js").write_text("export {}", encoding="utf-8")
    (root / "vendor" / "preact.module.js").write_text("export {}", encoding="utf-8")
    (root / "icons" / "icon.svg").write_text("<svg/>", encoding="utf-8")
    (root / "manifest.webmanifest").write_text("{}", encoding="utf-8")
    (root / ".secret").write_text("x", encoding="utf-8")
    monkeypatch.setattr(api_mod, "STATIC_DIR", root)
    _, c = await asgi()
    r = await c.get("/")
    assert r.status_code == 200 and "text/html" in r.headers["content-type"]
    assert r.headers["cache-control"] == "no-cache"
    assert_security_headers(r)
    etag = r.headers["etag"]
    r304 = await c.get("/", headers={"If-None-Match": etag})
    assert r304.status_code == 304
    for path, cache, ctype in (("/sw.js", "no-cache", "text/javascript"),
                               ("/js/main.js", "no-cache", "text/javascript"),
                               ("/vendor/preact.module.js", "public, max-age=604800", "text/javascript"),
                               ("/icons/icon.svg", "public, max-age=604800", "image/svg+xml"),
                               ("/manifest.webmanifest", "no-cache", "application/manifest+json")):
        r = await c.get(path)
        assert r.status_code == 200, path
        assert r.headers["cache-control"] == cache, path
        assert r.headers["content-type"].startswith(ctype), path
    r = await c.head("/js/main.js")
    assert r.status_code == 200 and r.content == b""
    for bad in ("/.secret", "/../pyproject.toml", "/%2e%2e/pyproject.toml", "/js/../../kch_tracker/api.py", "/nope.js"):
        r = await c.get(bad)
        assert r.status_code == 404, bad
    r = await c.get("/api/unknown")
    assert_error(r, 404, "not_found")
    assert_security_headers(r)


async def test_placeholder_when_frontend_missing(asgi, tmp_path, monkeypatch):
    monkeypatch.setattr(api_mod, "STATIC_DIR", tmp_path / "empty")
    _, c = await asgi()
    r = await c.get("/")
    assert r.status_code == 200 and "КЧ Трекер" in r.text
    assert_security_headers(r)


async def test_body_limits_and_empty_logout(asgi, monkeypatch):
    monkeypatch.setattr(api_mod, "JSON_BODY_MAX", 1000)
    _, c = await asgi()
    await login(c)
    big = new_cmd("task.create", data={"title": "x", "comment": "я" * 2000})
    assert_error(await c.post("/api/commands", json=big), 413, "too_large")

    async def chunked():  # no Content-Length: limit enforced while streaming
        for _ in range(10):
            yield b" " * 500
    r = await c.post("/api/commands", content=chunked(), headers={"Content-Type": "application/json"})
    assert_error(r, 413)
    r = await c.post("/api/logout", headers={"Content-Type": "application/json"})
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert "kch_session=" in r.headers["set-cookie"] and "Max-Age=0" in r.headers["set-cookie"]


async def test_static_weird_paths(asgi):
    _, c = await asgi()
    for bad in ("/%00", "/js/%00.js", "/..%2f..%2fetc%2fpasswd", "/%5c..%5cpyproject.toml"):
        r = await c.get(bad)
        assert r.status_code == 404, bad
        assert_security_headers(r)
