"""Domain validation / normalization + settings."""

from __future__ import annotations

import math
import os
import re
import stat
from datetime import datetime, UTC

import pytest

from kch_tracker import domain
from kch_tracker.config import load_settings
from kch_tracker.domain import ValidationError, normalize_field


def test_constants_match_spec():
    assert domain.KINDS == ("status", "type", "priority", "person", "stream")
    assert domain.DICT_FIELDS == {"status": "status", "type": "type", "priority": "priority",
                                  "owner": "person", "stream": "stream"}
    assert domain.EDITABLE_FIELDS == (
        "title", "stream", "jira", "type", "status", "owner", "priority", "start_date", "end_date",
        "deadline", "depends_on", "progress", "comment", "archived", "rank")
    assert domain.ERA_IDS == ("debut", "fearless", "speaknow", "red", "1989", "reputation", "lover",
                              "folklore", "evermore", "midnights", "ttpd", "showgirl")


def test_text_normalization():
    assert normalize_field("title", "  Задача  ") == "Задача"
    assert normalize_field("comment", "") is None
    assert normalize_field("comment", "   ") is None
    assert normalize_field("comment", None) is None
    assert normalize_field("jira", 123) == "123"
    assert normalize_field("progress", "a\r\nb") == "a\nb"
    assert normalize_field("stream", "  КЧ ММ ") == "КЧ ММ"


@pytest.mark.parametrize("value", [None, "", "   "])
def test_title_required(value):
    with pytest.raises(ValidationError) as e:
        normalize_field("title", value)
    assert "title" in e.value.details


@pytest.mark.parametrize("field,limit", [("title", 500), ("jira", 500), ("comment", 5000),
                                         ("progress", 5000), ("depends_on", 5000)])
def test_text_limits(field, limit):
    assert normalize_field(field, "x" * limit) == "x" * limit
    with pytest.raises(ValidationError) as e:
        normalize_field(field, "x" * (limit + 1))
    assert field in e.value.details


def test_dates():
    assert normalize_field("start_date", "2026-08-03") == "2026-08-03"
    assert normalize_field("deadline", " 2026-08-03 ") == "2026-08-03"
    assert normalize_field("end_date", "") is None
    assert normalize_field("end_date", None) is None
    for bad in ("2026-8-3", "03.08.2026", "2026-02-30", "2026-08-03T10:00:00", 20260803, True):
        with pytest.raises(ValidationError):
            normalize_field("start_date", bad)


def test_archived_and_rank():
    assert normalize_field("archived", True) is True
    assert normalize_field("archived", 0) is False
    assert normalize_field("archived", None) is False
    assert normalize_field("archived", "true") is True
    with pytest.raises(ValidationError):
        normalize_field("archived", "может быть")
    assert normalize_field("rank", 3) == 3.0
    assert normalize_field("rank", 2.5) == 2.5
    for bad in (math.inf, math.nan, "1", True, None):
        with pytest.raises(ValidationError):
            normalize_field("rank", bad)


def test_lenient_mode_never_raises():
    assert normalize_field("title", "", strict=False) is None
    assert normalize_field("start_date", "garbage", strict=False) == "garbage"
    assert normalize_field("rank", "x", strict=False) == "x"
    assert normalize_field("nope", 1, strict=False) == 1


def test_normalize_fields_collects_errors():
    with pytest.raises(ValidationError) as e:
        domain.normalize_fields({"title": "", "start_date": "bad", "id": "T-1", "version": 3})
    assert set(e.value.details) == {"title", "start_date", "id", "version"}
    assert all(isinstance(v, str) and v for v in e.value.details.values())
    ok = domain.normalize_fields({"title": " a ", "stream": "", "archived": 1})
    assert ok == {"title": "a", "stream": None, "archived": True}


def test_check_dict_values():
    existing = {"status": {"Backlog"}, "person": {"Аида"}}
    domain.check_dict_values({"status": "Backlog", "owner": None, "title": "x"}, existing)
    with pytest.raises(ValidationError) as e:
        domain.check_dict_values({"status": "Nope", "owner": "Кто-то"}, existing)
    assert set(e.value.details) == {"status", "owner"}


def test_default_dicts():
    d = domain.default_dicts()
    assert set(d) == set(domain.KINDS)
    assert [i["value"] for i in d["status"]] == ["Backlog", "In Progress", "Blocked", "Review", "Done", "Cancelled"]
    assert {i["value"] for i in d["status"] if i["final"]} == {"Done", "Cancelled"}
    assert d["status"][0]["color"] == "#E8EAED"
    assert len(d["type"]) == 10 and len(d["stream"]) == 13 and len(d["priority"]) == 3
    assert [i["value"] for i in d["person"]] == ["Иван", "Аида", "Катя", "Андрей", "Юля", "Артем",
                                                 "Соня", "Данила", "Даня", "Саша"]
    assert all(i["extra"]["era"] == domain.DEFAULT_ERA_MAP[i["value"]] for i in d["person"])
    assert [i["sort_order"] for i in d["priority"]] == [1.0, 2.0, 3.0]
    # fresh copies
    d["status"][0]["color"] = "#000000"
    assert domain.default_dicts()["status"][0]["color"] == "#E8EAED"


def test_eras():
    assert domain.default_era_for("Иван") == "reputation"
    assert domain.default_era_for("Саша") == "showgirl"
    e1 = domain.default_era_for("Новичок")
    assert e1 in domain.ERA_IDS and e1 == domain.default_era_for("Новичок")
    assert domain.era_for_person({"extra": {"era": "red"}}, "Иван") == "red"
    assert domain.era_for_person({"extra": {"era": "bogus"}}, "Иван") == "reputation"
    assert domain.era_for_person(None, "Аида") == "lover"


def test_time_and_ids():
    s = domain.now_iso(datetime(2026, 7, 27, 8, 0, 0, 123456, tzinfo=UTC))
    assert s == "2026-07-27T08:00:00.123Z"
    assert re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$", domain.now_iso())
    assert domain.parse_iso_ts("2026-07-27T08:00:00Z") == datetime(2026, 7, 27, 8, tzinfo=UTC)
    assert domain.task_num_from_id("T-09") == 9
    assert domain.task_num_from_id("T-136") == 136
    assert domain.task_num_from_id("x") is None
    assert domain.parse_deps("T-10, данные МК; T-7 и XT-8") == ["T-10", "T-7"]


def test_dict_patch_validation():
    p = domain.normalize_dict_patch("person", {"color": "#abcdef", "sort_order": 2, "active": False,
                                               "extra": {"era": "red", "login": " a.b "}})
    assert p == {"color": "#ABCDEF", "sort_order": 2.0, "active": False,
                 "extra": {"era": "red", "login": "a.b"}}
    for bad in ({"color": "red"}, {"sort_order": "1"}, {"active": 1}, {"extra": {"era": "x"}},
                {"extra": []}, {"unknown": 1}, {"extra": {"k": {"nested": 1}}}):
        with pytest.raises(ValidationError):
            domain.normalize_dict_patch("person", bad)
    assert domain.merge_extra({"era": "red", "login": "x"}, {"era": None, "k": 1}) == {"login": "x", "k": 1}


def test_settings_env_and_overrides(tmp_path, monkeypatch):
    monkeypatch.setenv("TRACKER_DATA_DIR", str(tmp_path / "d"))
    monkeypatch.setenv("TRACKER_PORT", "9999")
    monkeypatch.setenv("TRACKER_ADMINS", "Аида, Андрей,")
    monkeypatch.setenv("TRACKER_PASSWORD", "")
    monkeypatch.setenv("TRACKER_DEMO", "1")
    monkeypatch.setenv("TRACKER_COOKIE_SECURE", "auto")
    s = load_settings(port=8081)
    assert s.port == 8081  # override wins
    assert s.data_dir == tmp_path / "d"
    assert s.db_path == tmp_path / "d" / "tracker.sqlite3"
    assert s.admins == frozenset({"Аида", "Андрей"})
    assert s.password is None
    assert s.demo is True
    assert s.cookie_secure is None
    assert s.tz == "Europe/Moscow"
    assert s.host == "0.0.0.0"
    # secret generated once, 0600, then reused
    key = tmp_path / "d" / "secret.key"
    assert key.exists() and stat.S_IMODE(os.stat(key).st_mode) == 0o600
    assert load_settings().secret == s.secret and len(s.secret) >= 32
    monkeypatch.setenv("TRACKER_SECRET", "from-env")
    assert load_settings().secret == "from-env"
    monkeypatch.setenv("TRACKER_DB", str(tmp_path / "other.sqlite3"))
    assert load_settings().db_path == tmp_path / "other.sqlite3"
    with pytest.raises(TypeError):
        load_settings(nope=1)


# ─── regressions (adversarial review) ────────────────────────────────────────

def test_control_characters_are_stripped():
    """Text that the xlsx export would silently drop must not be stored at all."""
    assert normalize_field("title", "ctl\x00\x01\x0bchars") == "ctlchars"
    assert normalize_field("comment", "a\x1fb") == "ab"
    assert normalize_field("comment", "a\rb\r\nc\td\x7f\x85e￾") == "a\nb\nc\tde"
    assert normalize_field("comment", "x\ud800y") == "xy"  # lone surrogate
    assert normalize_field("stream", "КЧ\x00 ММ") == "КЧ ММ"
    with pytest.raises(ValidationError):
        normalize_field("title", "\x00\x01")  # nothing left → title required
    assert domain.normalize_dict_value(" Стрим\x07 ") == "Стрим"
    # CAS `from` values are normalized the same way (lenient mode)
    assert normalize_field("comment", "a\x00b", strict=False) == "ab"


def test_non_finite_and_huge_numbers():
    for bad in (10**400, -(10**400)):
        with pytest.raises(ValidationError):
            normalize_field("rank", bad)  # OverflowError must become a validation error
        assert normalize_field("rank", bad, strict=False) == bad  # lenient: never raises
    for extra in ({"x": math.nan}, {"x": math.inf}, {"x": -math.inf}, {"x": 2**60},
                  {"x": "y" * 501}, {"\x00": 1}, {str(i): i for i in range(40)}):
        with pytest.raises(ValidationError):
            domain.normalize_extra_patch("stream", extra)
    assert domain.normalize_extra_patch("stream", {"x": 1.5, "n": 2**53 - 1, "b": True, "s": "a\x00b"}) == \
        {"x": 1.5, "n": 2**53 - 1, "b": True, "s": "ab"}


def test_dumps_refuses_nan():
    """Last line of defense: a non-finite number can never be written to the DB."""
    from kch_tracker import db
    for bad in (math.nan, math.inf):
        with pytest.raises(ValueError):
            db.dumps({"extra": {"x": bad}})


def test_sanitize_extra_and_loose_bool():
    clean, dropped = domain.sanitize_extra({"era": "red", "x": math.nan, "nested": {"a": 1},
                                            "bad_era": "red", "k": None, "big": 10**30})
    assert clean == {"era": "red", "bad_era": "red"} and sorted(dropped) == ["big", "nested", "x"]
    assert domain.sanitize_extra({"era": "bogus"}) == ({}, ["era"])
    assert domain.sanitize_extra(None) == ({}, []) and domain.sanitize_extra("junk") == ({}, ["extra"])
    for v, want in (("false", False), ("0", False), ("нет", False), (0, False), ("true", True),
                    (1, True), (True, True), (None, True), ("", True), ("может быть", True), (2.5, True)):
        assert domain.loose_bool(v, True) is want, v


def test_task_num_from_id_bounds():
    assert domain.task_num_from_id("T-99999999999999999999") is None
    assert domain.task_num_from_id("T-" + "9" * 5000) is None  # no int() digit-limit ValueError
    assert domain.task_num_from_id("T-" + "1" * 18) == int("1" * 18)


def test_settings_validate_tz_before_side_effects(tmp_path, monkeypatch):
    d = tmp_path / "nothere"
    monkeypatch.setenv("TRACKER_TZ", "Mars/Base")
    with pytest.raises(ValueError, match="TRACKER_TZ"):
        load_settings(data_dir=d)
    assert not d.exists()  # no data dir / secret.key created for a bad config
    monkeypatch.setenv("TRACKER_TZ", "Asia/Yekaterinburg")
    assert load_settings(data_dir=d).tz == "Asia/Yekaterinburg"


def test_settings_forwarded_allow_ips(tmp_path, monkeypatch):
    assert load_settings(data_dir=tmp_path / "a").forwarded_allow_ips == "127.0.0.1"
    monkeypatch.setenv("TRACKER_FORWARDED_ALLOW_IPS", "10.0.0.5, 172.16.0.0/12")
    assert load_settings(data_dir=tmp_path / "a").forwarded_allow_ips == "10.0.0.5, 172.16.0.0/12"
    assert load_settings(data_dir=tmp_path / "a", forwarded_allow_ips="*").forwarded_allow_ips == "*"
