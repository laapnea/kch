"""Tests for kch_tracker.xlsx_io (SPEC §8): import of the Google-Sheets export and export.

All data is synthetic (tests/fixtures/make_fixture_xlsx.py). One test reads the real
workbook if it exists on this machine (read-only, nothing is copied into the repo).
"""
from __future__ import annotations

import io
import re
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path

import openpyxl
import pytest
from openpyxl.worksheet.formula import ArrayFormula

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from kch_tracker import xlsx_io  # noqa: E402
from kch_tracker.xlsx_io import (  # noqa: E402
    BACKLOG_HEADERS, PERSON_HEADERS, ImportResult, XlsxImportError, build_workbook, parse_workbook, when_text,
)
from tests.fixtures import make_fixture_xlsx as fx  # noqa: E402

REAL_FILE = Path("/root/.claude/uploads/7b35bd37-9de2-5f55-8165-2cc8eb58374f/61caab86-Backlog_UIAAA-2.xlsx")
TODAY = date(2026, 9, 30)
TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")
TASK_KEYS = {"id", "num", "title", "stream", "jira", "type", "status", "owner", "priority", "start_date",
             "end_date", "deadline", "depends_on", "progress", "comment", "archived", "rank", "created_at",
             "created_by"}
EDITABLE_NO_RANK = ("title", "stream", "jira", "type", "status", "owner", "priority", "start_date", "end_date",
                    "deadline", "depends_on", "progress", "comment", "archived")
DICT_KEYS = {"kind", "value", "color", "sort_order", "active", "final", "extra"}


# ─── fixtures ────────────────────────────────────────────────────────────────

@pytest.fixture(scope="module")
def fixture_bytes() -> bytes:
    return fx.build_fixture_bytes()


@pytest.fixture(scope="module")
def res(fixture_bytes: bytes) -> ImportResult:
    return parse_workbook(fixture_bytes)


def by_id(res: ImportResult) -> dict[str, dict]:
    return {t["id"]: t for t in res.tasks}


def items(res_or_dicts, kind: str) -> list[dict]:
    dicts = res_or_dicts.dicts if isinstance(res_or_dicts, ImportResult) else res_or_dicts
    return dicts[kind]


def values(res_or_dicts, kind: str) -> list[str]:
    return [it["value"] for it in items(res_or_dicts, kind)]


def warn_with(res: ImportResult, *needles: str) -> list[str]:
    return [w for w in res.warnings if all(n in w for n in needles)]


def mini_workbook(rows: list[dict], *, config: bool = False, backlog_title: str = "Бэклог",
                  extra: callable = None) -> bytes:
    """A tiny «Бэклог» (header row 1, SPEC column names) + optional minimal «⚙ Конфиг»."""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = backlog_title
    headers = list(BACKLOG_HEADERS)
    assert headers[-1] == "Перейти"
    for j, h in enumerate(headers, start=1):
        ws.cell(row=1, column=j, value=h)
    col = {}
    for j, h in enumerate(headers, start=1):
        col.setdefault(h, j)
    col["Создана#2"] = headers.index("Создана") + 2
    for i, row in enumerate(rows, start=2):
        for key, v in row.items():
            ws.cell(row=i, column=col[key], value=v)
    if config:
        cfg = wb.create_sheet("⚙ Конфиг")
        cfg["A3"], cfg["I3"], cfg["Q3"], cfg["Y3"], cfg["AG3"] = "Статусы", "Типы", "Приоритеты", "Исполнители", "Стримы"
        for start in ("A", "I", "Q", "Y", "AG"):
            c0 = openpyxl.utils.column_index_from_string(start)
            for k, h in enumerate(["Значение", "Цвет", "Порядок", "Активен", "Финальный", "Задач", "► список"]):
                cfg.cell(row=4, column=c0 + k, value=h)
        for i, (v, c, o, a, f) in enumerate([("Backlog", "#E8EAED", 1, True, False), ("Done", "#D9EAD3", 2, True, True)]):
            for k, x in enumerate((v, c, o, a, f)):
                cfg.cell(row=5 + i, column=1 + k, value=x)
        cfg["AG5"], cfg["AH5"], cfg["AI5"], cfg["AJ5"] = "КЧ ММ", "#F4A9A8", 1, True
        cfg["Y5"], cfg["AA5"], cfg["AB5"] = "Аида", 1, True
    if extra:
        extra(wb)
    bio = io.BytesIO()
    wb.save(bio)
    return bio.getvalue()


# ─── fixture: structure / summary ────────────────────────────────────────────

def test_fixture_is_google_like(fixture_bytes: bytes) -> None:
    """Sanity of the generator: no <dimension>, cached values visible with data_only=True."""
    import zipfile
    z = zipfile.ZipFile(io.BytesIO(fixture_bytes))
    sheet_xml = [n for n in z.namelist() if n.startswith("xl/worksheets/sheet")]
    assert sheet_xml and all(b"<dimension" not in z.read(n) for n in sheet_xml)
    wb_f = openpyxl.load_workbook(io.BytesIO(fixture_bytes), read_only=True)
    wb_v = openpyxl.load_workbook(io.BytesIO(fixture_bytes), read_only=True, data_only=True)
    assert wb_f.sheetnames[:2] == ["Гант", "Бэклог"] and "⚙ Конфиг" in wb_f.sheetnames
    g5_f = next(wb_f["⚙ Конфиг"].iter_rows(min_row=5, max_row=5, min_col=7, max_col=7, values_only=True))[0]
    g5_v = next(wb_v["⚙ Конфиг"].iter_rows(min_row=5, max_row=5, min_col=7, max_col=7, values_only=True))[0]
    assert g5_f.startswith("=IFERROR(__xludf.DUMMYFUNCTION(") and g5_v == "Backlog"
    l2 = next(wb_f["Бэклог"].iter_rows(min_row=2, max_row=2, min_col=12, max_col=12))[0]
    assert isinstance(l2.value, ArrayFormula)
    wb_f.close()
    wb_v.close()


def test_summary(res: ImportResult) -> None:
    s = res.summary
    assert s["tasks"] == 20 == len(res.tasks)
    assert s["archived"] == 3 and s["active"] == 17
    assert s["duplicates_fixed"] == 1
    assert s["ids_assigned"] == 1
    assert s["skipped_rows"] == 1            # the comment-only row
    assert s["blank_rows_ignored"] == 6      # rows with only an auto-filled «Создана»
    assert s["no_created_at"] == 1
    assert s["max_num"] == 62
    assert s["dicts"] == {"status": 6, "type": 8, "priority": 3, "person": 10, "stream": 7}
    assert s["backlog_sheet"] == "Бэклог" and s["config_sheet"] == "⚙ Конфиг"
    assert s["person_sheets"] == ["Катя", "Артем", "Андрей", "Аида", "Иван", "Юля"]
    assert set(s["ignored_sheets"]) == {"Гант", "Неделя", "Канбан", "Дашборд", "Нагрузка", "⚙ Служебное",
                                        "▸ КЧ ММ", "▸ Марафон", "▸ КЧ МК", "⚙ Навигация"}
    assert s["drift"] == len(res.drift) and s["warnings"] == len(res.warnings)


def test_task_shape(res: ImportResult) -> None:
    for t in res.tasks:
        assert set(t) == TASK_KEYS
        assert t["created_by"] is None
        assert isinstance(t["archived"], bool)
        assert isinstance(t["rank"], float)
        assert TS_RE.match(t["created_at"])
        for f in ("start_date", "end_date", "deadline"):
            assert t[f] is None or re.fullmatch(r"\d{4}-\d{2}-\d{2}", t[f])
        for f in ("title", "stream", "jira", "type", "status", "owner", "priority", "depends_on", "progress",
                  "comment"):
            assert t[f] is None or (isinstance(t[f], str) and t[f] == t[f].strip() and t[f] != "")


# ─── ids, duplicates, skipped rows ───────────────────────────────────────────

def test_ids_verbatim_ranks_in_row_order(res: ImportResult) -> None:
    ids = [t["id"] for t in res.tasks]
    assert ids[:5] == ["T-01", "T-02", "T-03", "T-04", "T-49"]
    t = by_id(res)
    assert t["T-01"]["num"] == 1 and t["T-09"]["num"] == 9
    assert [x["rank"] for x in res.tasks] == [float(i) for i in range(1, 21)]
    assert len(set(ids)) == len(ids) and len({x["num"] for x in res.tasks}) == len(ids)


def test_duplicate_id_renumbered(res: ImportResult) -> None:
    t = by_id(res)
    assert t["T-49"]["title"] == "Обновить шаблон презентации отдела"      # first occurrence keeps the id
    assert t["T-61"]["title"] == "Сравнить два шаблона письма заказчику"  # max(num)+1
    assert t["T-61"]["num"] == 61 and t["T-61"]["rank"] == 14.0             # keeps its row position
    w = warn_with(res, "дубликат ID T-49", "строка 15", "строке 6", "T-61")
    assert len(w) == 1
    assert "Обновить шаблон презентации отдела" in w[0] and "Сравнить два шаблона письма заказчику" in w[0]


def test_row_without_id_gets_next_id(res: ImportResult) -> None:
    t = by_id(res)
    assert t["T-62"]["title"] == "Новая задача без номера" and t["T-62"]["owner"] == "Катя"
    assert warn_with(res, "строка 21", "нет ID", "T-62")


def test_rows_without_title(res: ImportResult) -> None:
    assert all(fx.COMMENT_ONLY_TEXT != t["comment"] for t in res.tasks)
    w = warn_with(res, f"строка {fx.COMMENT_ONLY_ROW}", "нет названия задачи", "Комментарий")
    assert len(w) == 1
    for r in fx.AUTO_ROWS:            # rows with only an auto-filled date are ignored silently
        if r != fx.COMMENT_ONLY_ROW:
            assert not warn_with(res, f"строка {r}:")


def test_warnings_are_russian_and_ordered(res: ImportResult) -> None:
    assert all(re.search(r"[а-яА-Я]", w) for w in res.warnings)
    backlog_rows = [int(m.group(1)) for w in res.warnings if (m := re.match(r"«Бэклог», строка (\d+)", w))]
    assert backlog_rows == sorted(backlog_rows) and len(backlog_rows) >= 4


# ─── normalization ───────────────────────────────────────────────────────────

def test_text_normalization(res: ImportResult) -> None:
    t = by_id(res)
    assert t["T-04"]["jira"] == "https://jira.example.test/browse/KCH-101"      # trailing spaces removed
    assert t["T-06"]["jira"] == "https://jira.example.test/browse/KCH-150"
    assert t["T-52"]["title"] == "Оформить памятку по ведению трекера"       # outer whitespace/newline
    assert t["T-04"]["depends_on"] == "T-02, выгрузка витрины"
    assert t["T-04"]["progress"] == "Собран каркас расчёта"
    assert t["T-01"]["jira"] is None and t["T-10"]["stream"] is None
    assert t["T-10"]["status"] is None and t["T-10"]["owner"] is None


def test_bool_true_in_comment_is_dropped_with_warning(res: ImportResult) -> None:
    assert by_id(res)["T-06"]["comment"] is None
    assert warn_with(res, "строка 8", "T-06", "Комментарий", "TRUE")


def test_dates_and_archived(res: ImportResult) -> None:
    t = by_id(res)
    assert (t["T-04"]["start_date"], t["T-04"]["end_date"], t["T-04"]["deadline"]) == \
        ("2026-09-01", "2026-10-08", "2026-09-30")
    assert t["T-50"]["end_date"] is None and t["T-50"]["deadline"] is None
    assert [x["id"] for x in res.tasks if x["archived"]] == ["T-03", "T-06", "T-51"]


def test_created_at(res: ImportResult) -> None:
    t = by_id(res)
    assert t["T-01"]["created_at"] == "2026-07-29T08:09:54.940Z"   # timestamp column wins (MSK → UTC)
    assert t["T-49"]["created_at"] == "2026-07-28T19:05:28.018Z"
    assert t["T-04"]["created_at"] == "2026-07-27T21:00:00.000Z"   # only the date column
    assert t["T-52"]["created_at"] == "2026-09-21T07:00:00.000Z"   # only the timestamp column
    now = datetime.now(timezone.utc)
    got = datetime.strptime(t["T-61"]["created_at"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
    assert abs((now - got).total_seconds()) < 120                    # neither → now


def test_tz_parameter(fixture_bytes: bytes) -> None:
    r = parse_workbook(fixture_bytes, tz="UTC")
    assert by_id(r)["T-04"]["created_at"] == "2026-07-28T00:00:00.000Z"
    assert by_id(r)["T-01"]["created_at"] == "2026-07-29T11:09:54.940Z"
    with pytest.raises(ValueError):
        parse_workbook(fixture_bytes, tz="Mars/Olympus")


# ─── dictionaries ────────────────────────────────────────────────────────────

def test_dict_item_shape(res: ImportResult) -> None:
    assert set(res.dicts) == {"status", "type", "priority", "person", "stream"}
    for kind, lst in res.dicts.items():
        orders = [it["sort_order"] for it in lst]
        assert orders == sorted(orders)
        for it in lst:
            assert set(it) == DICT_KEYS and it["kind"] == kind and it["extra"] == {}
            assert it["color"] is None or re.fullmatch(r"#[0-9A-F]{6}", it["color"])


def test_statuses(res: ImportResult) -> None:
    st = {it["value"]: it for it in items(res, "status")}
    assert values(res, "status") == ["Backlog", "In Progress", "Blocked", "Review", "Done", "Cancelled"]
    assert st["Done"]["final"] and st["Cancelled"]["final"] and not st["Review"]["final"]
    assert st["Done"]["color"] == "#D9EAD3" and st["Backlog"]["sort_order"] == 1


def test_types_order_inactive_and_used_but_missing(res: ImportResult) -> None:
    ty = {it["value"]: it for it in items(res, "type")}
    # no «Порядок» → after all explicitly ordered values (the sheet sorts them as 1000)
    assert values(res, "type") == ["Реализация первой версии", "Доработка методологии", "Change", "BugFix",
                                   "Исследование", "Устаревший тип", "AdHoc", "Спайк"]
    assert ty["Устаревший тип"]["active"] is False
    assert ty["Спайк"]["active"] is True
    assert warn_with(res, "«Спайк»", "используется в 1 задаче,", "отсутствует")


def test_streams_colors(res: ImportResult) -> None:
    s = {it["value"]: it for it in items(res, "stream")}
    assert s["Доступы"]["color"] == "#B7E1CD"          # 'b7e1cd' normalized
    assert s["Прочие задачи"]["color"] is None
    assert warn_with(res, "Стримы", "сиреневый", "не распознан")
    assert s["Наем"]["active"] is False and s["Наем"]["color"] == "#D0E0E3"


def test_persons_from_block_list_cache_and_tasks(res: ImportResult) -> None:
    assert values(res, "person") == ["Иван", "Аида", "Катя", "Андрей", "Юля", "Артем",
                                     "Данила", "Даня", "Соня", "Саша"]
    assert all(it["active"] for it in items(res, "person"))
    assert warn_with(res, "«Соня»", "► список", "используется в 2 задачах")
    assert warn_with(res, "«Данила»", "► список")
    assert not warn_with(res, "«Иван»", "добавлено")
    assert by_id(res)["T-07"]["owner"] == "Соня"


def test_formula_cells(res: ImportResult) -> None:
    # non-DUMMYFUNCTION formula in a data cell → cached value from the data_only pass
    assert by_id(res)["T-60"]["progress"] == "этап 2"
    # DUMMYFUNCTION cached values drove the list-derived persons; no formula text leaked anywhere
    for t in res.tasks:
        assert not any(isinstance(v, str) and v.startswith("=") for v in t.values())


# ─── drift ───────────────────────────────────────────────────────────────────

EXPECTED_DRIFT = {
    ("T-62", "Катя", "task", "Новая задача без номера", None),
    ("T-20", "Артем", "type", "Реализация первой версии", "Доработка методологии"),
    ("T-49", "Аида", "status", "In Progress", "Blocked"),
    ("T-49", "Аида", "start_date", "2026-08-28", "2026-08-31"),
    ("T-49", "Аида", "end_date", "2026-08-29", "2026-09-07"),
    ("T-49", "Аида", "comment", "Передать выгрузку в пятницу", None),
    ("T-61", "Аида", "status", "Blocked", "In Progress"),
    ("T-61", "Аида", "start_date", "2026-08-24", "2026-08-28"),
    ("T-61", "Аида", "end_date", "2026-08-31", "2026-08-29"),
    ("T-61", "Аида", "comment", None, "Передать выгрузку в пятницу"),
    ("T-11", "Иван", "status", "Blocked", "Done"),
    ("T-12", "Иван", "status", "Backlog", "Done"),
    ("T-50", "Иван", "end_date", None, "2026-09-11"),
    ("T-50", "Иван", "deadline", None, "2026-09-11"),
    ("T-05", "Иван", "owner", "Андрей", "Иван"),
    ("T-99", "Иван", "task", None, "Задача, которой нет в бэклоге"),
}


def test_drift_exact(res: ImportResult) -> None:
    got = {(d["task_id"], d["person"], d["field"], d["backlog"], d["sheet"]) for d in res.drift}
    assert got == EXPECTED_DRIFT
    assert len(res.drift) == len(EXPECTED_DRIFT)
    for d in res.drift:
        assert {"task_id", "person", "field", "backlog", "sheet"} <= set(d)


def test_drift_rows_and_order(res: ImportResult) -> None:
    rows = {(d["task_id"], d["field"]): d["row"] for d in res.drift}
    assert rows[("T-49", "status")] == 3 and rows[("T-61", "status")] == 5
    assert rows[("T-62", "task")] is None
    persons = [d["person"] for d in res.drift]
    assert persons == sorted(persons, key=["Катя", "Артем", "Андрей", "Аида", "Иван", "Юля"].index)


def test_duplicate_matched_by_title_on_person_sheet(res: ImportResult) -> None:
    assert warn_with(res, "«Аида», строка 5", "T-49 повторяется", "сопоставлена по названию", "T-61")
    # with title matching no «title» drift is reported for the swapped rows
    assert not [d for d in res.drift if d["field"] == "title"]


def test_normalized_equal_values_are_not_drift(res: ImportResult) -> None:
    ids = {d["task_id"] for d in res.drift}
    assert "T-04" not in ids        # jira with/without trailing spaces
    assert "T-52" not in ids        # title with/without outer whitespace
    assert "T-60" not in ids        # formula (cached "этап 2") vs plain "этап 2"
    assert "T-01" not in ids and "T-02" not in ids


def test_archived_tasks_hidden_from_person_sheets_are_not_drift(res: ImportResult) -> None:
    ids = {d["task_id"] for d in res.drift}
    assert not ids & {"T-03", "T-06", "T-51"}


def test_person_sheet_warnings(res: ImportResult) -> None:
    assert warn_with(res, "«Аида», строка 6", "нет ID", "Стрим")
    assert warn_with(res, "«Иван», строка 9", "T-99", "нет в «Бэклог»")
    assert warn_with(res, "Лист «Иван»", "6 расхождений", "T-05", "T-11", "T-12", "T-50", "T-99")   # not «расхожд.»
    assert not warn_with(res, "Лист «Юля»")


# ─── inputs & robustness ─────────────────────────────────────────────────────

def test_input_kinds(tmp_path: Path, fixture_bytes: bytes, res: ImportResult) -> None:
    p = tmp_path / "fixture.xlsx"
    assert fx.make_fixture(p) == p and p.is_file()
    for src in (p, str(p), io.BytesIO(fixture_bytes), bytearray(fixture_bytes), memoryview(fixture_bytes)):
        r = parse_workbook(src)
        assert [(t["id"], t["title"], t["status"]) for t in r.tasks] == \
            [(t["id"], t["title"], t["status"]) for t in res.tasks]
        assert r.drift == res.drift


def test_performance_guard(fixture_bytes: bytes) -> None:
    t0 = time.perf_counter()
    parse_workbook(fixture_bytes)
    assert time.perf_counter() - t0 < 5.0


def test_not_an_xlsx() -> None:
    with pytest.raises(XlsxImportError):
        parse_workbook(b"definitely not a zip file")
    assert issubclass(XlsxImportError, ValueError)


def test_zip_bomb_guard(monkeypatch: pytest.MonkeyPatch, fixture_bytes: bytes) -> None:
    monkeypatch.setattr(xlsx_io, "MAX_UNCOMPRESSED_BYTES", 1024)
    with pytest.raises(XlsxImportError, match="слишком большая"):
        parse_workbook(fixture_bytes)


def test_no_backlog_sheet() -> None:
    wb = openpyxl.Workbook()
    wb.active["A1"] = "что-то"
    bio = io.BytesIO()
    wb.save(bio)
    with pytest.raises(XlsxImportError, match="Бэклог"):
        parse_workbook(bio.getvalue())


def test_backlog_found_by_headers_when_renamed() -> None:
    def add_decoy(wb):
        s = wb.create_sheet("▸ КЧ ММ", 0)
        for j, h in enumerate(["ID", "Задача", "Тип", "Статус", "Ответственный"], start=1):
            s.cell(row=2, column=j, value=h)
        s["A3"], s["B3"] = "T-1", "Не та задача"
    data = mini_workbook([{"ID": "T-1", "Задача": "Настоящая задача", "Ответственный": "Аида"}],
                         backlog_title="Backlog", extra=add_decoy)
    r = parse_workbook(data)
    assert [t["title"] for t in r.tasks] == ["Настоящая задача"]
    assert warn_with(r, "не найден", "Backlog")


def test_id_normalization_and_num_duplicates() -> None:
    r = parse_workbook(mini_workbook([
        {"ID": "T-1", "Задача": "первая"},
        {"ID": "T-01", "Задача": "та же цифра"},       # same num as T-1 → duplicate
        {"ID": "т-7", "Задача": "кириллица"},
        {"ID": 12, "Задача": "число"},
        {"ID": "abc", "Задача": "мусор в ID"},
        {"ID": " T-20 ", "Задача": "пробелы"},
    ]))
    assert [(t["id"], t["num"]) for t in r.tasks] == [("T-1", 1), ("T-21", 21), ("T-7", 7), ("T-12", 12),
                                                      ("T-22", 22), ("T-20", 20)]
    assert warn_with(r, "дубликат ID T-01", "T-21")
    assert warn_with(r, "«т-7»", "нестандартно", "T-7")
    assert warn_with(r, "«abc»", "не распознан", "T-22")
    assert r.summary["duplicates_fixed"] == 1 and r.summary["ids_assigned"] == 1


def test_dates_in_various_forms() -> None:
    r = parse_workbook(mini_workbook([
        {"ID": "T-1", "Задача": "a", "Начало": "2026-08-03", "Конец": "04.08.2026", "Дедлайн": 46240},
        {"ID": "T-2", "Задача": "b", "Начало": date(2026, 8, 3), "Конец": "32.13.2026", "Дедлайн": "скоро"},
        {"ID": "T-3", "Задача": "c", "Начало": datetime(2026, 8, 3, 15, 30), "Дедлайн": "2026-08-05T10:00:00"},
    ]))
    t = by_id(r)
    assert (t["T-1"]["start_date"], t["T-1"]["end_date"], t["T-1"]["deadline"]) == \
        ("2026-08-03", "2026-08-04", "2026-08-06")
    assert t["T-2"]["start_date"] == "2026-08-03" and t["T-2"]["end_date"] is None and t["T-2"]["deadline"] is None
    assert warn_with(r, "T-2", "32.13.2026", "Конец") and warn_with(r, "T-2", "скоро", "Дедлайн")
    assert t["T-3"]["start_date"] == "2026-08-03" and t["T-3"]["deadline"] == "2026-08-05"


def test_formula_variants_in_data_cells() -> None:
    def formulas(wb):
        ws = wb["Бэклог"]
        ws["D2"] = '=HYPERLINK("https://jira.example.test/browse/X-1","X-1")'
        ws["E2"] = '=IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),"Change")'
        ws["O2"] = '=IFERROR(__xludf.DUMMYFUNCTION("CONCAT(1)"),"say ""hi""")'
        ws["M2"] = '=IFERROR(__xludf.DUMMYFUNCTION("1+1"),42)'
        ws["N2"] = "=A2&B2"                                  # no cached value in an openpyxl file
    r = parse_workbook(mini_workbook([{"ID": "T-1", "Задача": "формулы"}], extra=formulas))
    t = r.tasks[0]
    assert t["jira"] == "https://jira.example.test/browse/X-1"
    assert t["type"] == "Change"
    assert t["comment"] == 'say "hi"'
    assert t["depends_on"] == "42"
    assert t["progress"] is None
    assert warn_with(r, "Прогресс", "формула без сохранённого значения")


@pytest.mark.parametrize("formula, expected", [
    ('=IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),"In Progress")', "In Progress"),
    ('=IFERROR(__xludf.DUMMYFUNCTION("IFERROR(SORT(FILTER($A$5:$A$204,$A$5:$A$204<>""""),TRUE),"""")"),"Backlog")',
     "Backlog"),
    ('=IFERROR(__xludf.DUMMYFUNCTION("x"),"a"",""b")', 'a","b'),
    ('=IFERROR(__xludf.DUMMYFUNCTION("x"),"""""")', '""'),
    ('=IFERROR(__xludf.DUMMYFUNCTION("x"),"")', ""),
    ('=IFERROR(__xludf.DUMMYFUNCTION("1+1"), -1.5e3 )', -1500),
    ('=IFERROR(__xludf.DUMMYFUNCTION("x"),FALSE)', False),
    ('=IF(A1="","",1)', None),
    ('=IFERROR(__xludf.DUMMYFUNCTION("x"),A1)', None),
    ('=IFERROR(__xludf.DUMMYFUNCTION("x"),"unterminated)', None),
])
def test_dummyfunction_literal(formula: str, expected) -> None:
    got = xlsx_io._dummy_literal(formula)
    if expected is None:
        assert got is xlsx_io._NO_LITERAL
    else:
        assert got == expected and type(got) is type(expected)


def test_dummyfunction_literal_is_linear_on_crafted_input() -> None:
    crafted = '=IFERROR(__xludf.DUMMYFUNCTION("' + '),"' * 20000 + '"),"v")'
    t0 = time.perf_counter()
    assert xlsx_io._dummy_literal(crafted) == "v"
    xlsx_io._dummy_literal('=IFERROR(__xludf.DUMMYFUNCTION(' + ')","' * 20000)
    assert time.perf_counter() - t0 < 0.5


def test_dict_canonicalization_and_no_config() -> None:
    r = parse_workbook(mini_workbook([
        {"ID": "T-1", "Задача": "a", "Статус": "done", "Стрим": "кч  мм", "Ответственный": "Аида"},
        {"ID": "T-2", "Задача": "b", "Статус": "Done", "Стрим": "Новый стрим"},
    ], config=True))
    t = by_id(r)
    assert t["T-1"]["status"] == "Done" and t["T-1"]["stream"] == "КЧ ММ"
    assert warn_with(r, "«done»", "«Done»") and warn_with(r, "«кч  мм»", "«КЧ ММ»")
    assert values(r, "stream") == ["КЧ ММ", "Новый стрим"]

    r2 = parse_workbook(mini_workbook([
        {"ID": "T-1", "Задача": "a", "Статус": "In Progress"},
        {"ID": "T-2", "Задача": "b", "Статус": "Done"},
    ]))
    assert warn_with(r2, "⚙ Конфиг", "не найден")
    st = {it["value"]: it for it in items(r2, "status")}
    assert st["Done"]["final"] is True and st["In Progress"]["final"] is False


def test_long_texts_truncated_to_limits() -> None:
    r = parse_workbook(mini_workbook([{"ID": "T-1", "Задача": "x" * 600, "Jira": "j" * 700,
                                       "Комментарий": "c" * 6000}]))
    t = r.tasks[0]
    assert len(t["title"]) == 500 and len(t["jira"]) == 500 and len(t["comment"]) == 5000
    assert len(warn_with(r, "обрезано")) == 3


def test_empty_run_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    rows = [{"ID": "T-1", "Задача": "до пропуска"}] + [{}] * 400 + [{"ID": "T-2", "Задача": "после 400 пустых"}]
    data = mini_workbook(rows)
    r = parse_workbook(data)
    assert [t["id"] for t in r.tasks] == ["T-1", "T-2"] and not warn_with(r, "пустыми строками")
    # past the limit the rest of the sheet is peeked at in the raw XML, and rows found there are read too
    monkeypatch.setattr(xlsx_io, "EMPTY_RUN_LIMIT", 100)
    r = parse_workbook(data)
    assert [t["id"] for t in r.tasks] == ["T-1", "T-2"]
    assert warn_with(r, "«Бэклог»: строка 403", "пустыми строками", "прочитаны")


def test_rows_after_a_huge_gap_are_not_dropped() -> None:
    """Regression: a task typed ~2100 rows below the table used to vanish without a word."""
    def far_rows(wb):
        ws = wb["Бэклог"]
        ws["A2104"], ws["C2104"], ws["G2104"] = "T-2", "далеко внизу", "Аида"
        ws["O2200"] = "комментарий без задачи"
        for r in range(2300, 2400):      # formatted leftovers the peek must treat as blank
            ws[f"P{r}"] = False
            ws[f"M{r}"] = "   "
        ws["L3000"] = "через 3 дн."        # computed «Когда» column is not part of the table
    r = parse_workbook(mini_workbook([{"ID": "T-1", "Задача": "первая"}], extra=far_rows))
    assert [(t["id"], t["title"], t["owner"]) for t in r.tasks] == [("T-1", "первая", None),
                                                                    ("T-2", "далеко внизу", "Аида")]
    assert warn_with(r, "«Бэклог»: строки 2104–2200", "пустыми строками")
    assert warn_with(r, "строка 2200", "нет названия задачи")


def test_peek_ignores_blank_leftovers_below_the_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    def leftovers(wb):
        ws = wb["Бэклог"]
        for r in range(300, 320):
            ws[f"P{r}"] = False              # unchecked «Архив» checkboxes
            ws[f"B{r}"] = " "                # whitespace-only (shared) strings
            ws[f"L{r}"] = "вчера"            # computed column
    monkeypatch.setattr(xlsx_io, "EMPTY_RUN_LIMIT", 50)
    r = parse_workbook(mini_workbook([{"ID": "T-1", "Задача": "одна"}], extra=leftovers))
    assert [t["id"] for t in r.tasks] == ["T-1"]
    assert not warn_with(r, "пустыми строками") and r.summary["blank_rows_ignored"] == 0


@pytest.mark.parametrize("attrs, inner, blank", [
    (b' s="3" t="s"', b"<v>0</v>", True),            # shared string "  " (Google's spilled "")
    (b' t="s"', b"<v>1</v>", False),                 # shared string "x"
    (b' t="s"', b"<v>99</v>", False),                # unknown index → conservatively "maybe a value"
    (b' t="b"', b"<v>0</v>", True),                  # FALSE checkbox
    (b' t="b"', b"<v>1</v>", False),
    (b' t="str"', b'<f t="array" ref="L2:L9">X</f><v></v>', True),
    (b"", b"<f>A1+1</f><v>2</v>", False),
    (b"", b"<v>46240</v>", False),
    (b"", b"", True),
    (b' t="inlineStr"', b"<is><t> </t></is>", True),
    (b' t="inlineStr"', "<is><r><t>т</t></r></is>".encode(), False),
])
def test_raw_cell_blank(attrs: bytes, inner: bytes, blank: bool) -> None:
    assert xlsx_io._raw_cell_blank(attrs, inner, ["  ", "x"]) is blank


def test_person_sheet_rows_after_a_huge_gap_reach_drift(monkeypatch: pytest.MonkeyPatch) -> None:
    def person(wb):
        ws = wb.create_sheet("Аида")
        ws["B1"] = "Исполнитель: Аида"
        for j, h in enumerate(PERSON_HEADERS, start=1):
            ws.cell(row=2, column=j, value=h)
        ws["A3"], ws["C3"], ws["F3"] = "T-1", "первая", "Backlog"
        ws["A500"], ws["C500"], ws["F500"] = "T-2", "вторая", "Done"   # status differs from «Бэклог»
    monkeypatch.setattr(xlsx_io, "EMPTY_RUN_LIMIT", 100)
    r = parse_workbook(mini_workbook([{"ID": "T-1", "Задача": "первая", "Ответственный": "Аида", "Статус": "Backlog"},
                                      {"ID": "T-2", "Задача": "вторая", "Ответственный": "Аида", "Статус": "Backlog"}],
                                     extra=person))
    assert [(d["task_id"], d["field"], d["backlog"], d["sheet"], d["row"]) for d in r.drift] == \
        [("T-2", "status", "Backlog", "Done", 500)]
    assert warn_with(r, "«Аида»: строка 500", "пустыми строками")


def test_chart_sheets_are_ignored() -> None:
    """Regression: a chart sheet (no cells) crashed the import with AttributeError."""
    from openpyxl.chart import BarChart, Reference

    def charts(wb):
        ws = wb["Бэклог"]
        for name in ("Диаграмма", "Аида"):      # also one named like a person
            ch = BarChart()
            ch.add_data(Reference(ws, min_col=1, min_row=1, max_row=2))
            wb.create_chartsheet(name).add_chart(ch)
    r = parse_workbook(mini_workbook([{"ID": "T-1", "Задача": "x", "Ответственный": "Аида"}], extra=charts))
    assert [t["id"] for t in r.tasks] == ["T-1"]
    assert {"Диаграмма", "Аида"} <= set(r.summary["ignored_sheets"]) and r.summary["person_sheets"] == []


def _rewrite_zip(data: bytes, member: str, fn) -> bytes:
    import zipfile
    zi = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zo:
        for it in zi.infolist():
            payload = zi.read(it.filename)
            zo.writestr(it, fn(payload) if it.filename == member else payload)
    return out.getvalue()


_A1 = b'<c r="A1" t="inlineStr"><is><t>ID</t></is></c>'


@pytest.mark.parametrize("damage", [
    lambda x: x[: len(x) // 2],                                              # truncated XML → ParseError
    lambda x: x.replace(_A1, b'<c r="A1" t="s"><v>12345</v></c>'),           # shared string index → IndexError
    lambda x: x.replace(_A1, b'<c r="A1" t="n"><v>abc</v></c>'),             # not a number → ValueError
], ids=["truncated", "bad-shared-string", "bad-number"])
def test_damaged_sheet_xml_raises_russian_import_error(damage) -> None:
    """Regression: errors raised while streaming sheet XML escaped as ParseError/IndexError/…"""
    data = mini_workbook([{"ID": "T-1", "Задача": "x"}])
    bad = _rewrite_zip(data, "xl/worksheets/sheet1.xml", damage)
    assert bad != data
    with pytest.raises(XlsxImportError, match="повреждён"):
        parse_workbook(bad)


def _config_workbook(title_row: int | None, *, header_row: int | None = None) -> bytes:
    def cfg(wb):
        c = wb.create_sheet("⚙ Конфиг")
        c["A1"] = "Справочники доски"
        h = header_row or (title_row + 1)
        if title_row is not None:
            c.cell(row=title_row, column=1, value="Статусы")
            c.cell(row=title_row, column=9, value="Стримы")
        for start in (1, 9):
            for j, name in enumerate(["Значение", "Цвет", "Порядок", "Активен", "Финальный", "Задач", "► список"]):
                c.cell(row=h, column=start + j, value=name)
        rows = [("Backlog", "#E8EAED", 1, True, False), ("Done", "#D9EAD3", 2, True, True)]
        for i, row in enumerate(rows):
            for j, v in enumerate(row):
                c.cell(row=h + 1 + i, column=1 + j, value=v)
        c.cell(row=h + 1, column=9, value="КЧ ММ")
        c.cell(row=h + 1, column=10, value="#F4A9A8")
    return mini_workbook([{"ID": "T-1", "Задача": "x", "Статус": "Done", "Стрим": "КЧ ММ"}], extra=cfg)


@pytest.mark.parametrize("title_row", [3, 4, 6])
def test_config_blocks_found_when_rows_are_inserted_above(title_row: int) -> None:
    """Regression: one extra row above the blocks made «Значение» a dictionary value and lost all colors."""
    r = parse_workbook(_config_workbook(title_row))
    assert [(it["value"], it["color"], it["final"]) for it in r.dicts["status"]] == \
        [("Backlog", "#E8EAED", False), ("Done", "#D9EAD3", True)]
    assert [(it["value"], it["color"]) for it in r.dicts["stream"]] == [("КЧ ММ", "#F4A9A8")]
    assert not warn_with(r, "не найдены заголовки блоков") and not warn_with(r, "«Значение»")


def test_config_without_block_titles_uses_value_headers() -> None:
    r = parse_workbook(_config_workbook(None, header_row=5))
    # no titles: the «Значение» columns are taken as Статусы, Типы, … in order
    assert [(it["value"], it["color"]) for it in r.dicts["status"]] == [("Backlog", "#E8EAED"), ("Done", "#D9EAD3")]
    assert all(it["value"] != "Значение" for kind in r.dicts for it in r.dicts[kind])
    assert warn_with(r, "не найдены заголовки блоков", "«Значение» строки 5")


def test_huge_or_bad_ids_get_new_ids() -> None:
    """Regression: 'T-99999999999999999999' / 1e300 became task numbers (DB overflow, next id far ahead)."""
    r = parse_workbook(mini_workbook([
        {"ID": "T-1", "Задача": "a"},
        {"ID": "T-99999999999999999999", "Задача": "b"},
        {"Задача": "c"},
        {"ID": 1e300, "Задача": "d"},
        {"ID": -5, "Задача": "e"},
        {"ID": "T-" + "9" * 5000, "Задача": "f"},        # beyond int()'s digit limit
        {"ID": "T-0000000000000000007", "Задача": "g"},  # absurd zero padding → T-7
        {"ID": "T-999999", "Задача": "h"},               # the largest accepted number
    ]))
    assert [(t["id"], t["num"]) for t in r.tasks] == [
        ("T-1", 1), ("T-1000000", 1000000), ("T-1000001", 1000001), ("T-1000002", 1000002),
        ("T-1000003", 1000003), ("T-1000004", 1000004), ("T-7", 7), ("T-999999", 999999)]
    assert r.summary["max_num"] == 1000004
    assert len(warn_with(r, "слишком большой номер", str(xlsx_io.TASK_NUM_MAX))) == 3
    assert warn_with(r, "«-5»", "не распознан") and warn_with(r, "нестандартно", "T-7")


def test_created_at_unreadable_values_are_reported() -> None:
    r = parse_workbook(mini_workbook([
        {"ID": "T-1", "Задача": "a", "Создана#2": "bad"},
        {"ID": "T-2", "Задача": "b", "Создана": date(2026, 7, 27), "Создана#2": "вчера"},
        {"ID": "T-3", "Задача": "c", "Создана#2": "2026/07/29 11:09:54"},
        {"ID": "T-4", "Задача": "d", "Создана": "29.07.2026 11:09"},
        {"ID": "T-5", "Задача": "e", "Начало": "2026/08/03", "Конец": "2026.08.04", "Дедлайн": "46240"},
    ]))
    t = by_id(r)
    assert warn_with(r, "строка 2, T-1", "«bad»", "время импорта")
    assert t["T-2"]["created_at"] == "2026-07-26T21:00:00.000Z"
    assert warn_with(r, "строка 3, T-2", "«вчера»", "соседнего")
    assert t["T-3"]["created_at"] == "2026-07-29T08:09:54.000Z"
    assert t["T-4"]["created_at"] == "2026-07-29T08:09:00.000Z"
    assert (t["T-5"]["start_date"], t["T-5"]["end_date"], t["T-5"]["deadline"]) == \
        ("2026-08-03", "2026-08-04", "2026-08-06")
    assert len(warn_with(r, "Создана")) == 2 and not warn_with(r, "дату")


# ─── export ──────────────────────────────────────────────────────────────────

def mk_task(tid: str, title: str, rank: float, **kw) -> dict:
    t = {"id": tid, "num": int(tid.split("-")[1]), "title": title, "stream": None, "jira": None, "type": None,
         "status": None, "owner": None, "priority": None, "start_date": None, "end_date": None, "deadline": None,
         "depends_on": None, "progress": None, "comment": None, "archived": False, "rank": rank,
         "created_at": "2026-09-01T09:30:00.123Z", "created_by": "Аида", "updated_at": "2026-09-02T10:00:00.000Z",
         "updated_by": "Аида", "closed_at": None, "version": 3}
    t.update(kw)
    return t


def dict_item(kind: str, value: str, order: float, *, color=None, active=True, final=False, extra=None) -> dict:
    return {"kind": kind, "value": value, "color": color, "sort_order": order, "active": active, "final": final,
            "extra": extra or {}}


@pytest.fixture(scope="module")
def stats_case() -> tuple[list[dict], dict[str, list[dict]]]:
    dicts = {
        "status": [dict_item("status", "Backlog", 1, color="#E8EAED"),
                   dict_item("status", "In Progress", 2, color="#C9DAF8"),
                   dict_item("status", "Done", 3, color="#D9EAD3", final=True),
                   dict_item("status", "Cancelled", 4, color="#EFEFEF", final=True)],
        "type": [dict_item("type", "Change", 1)],
        "priority": [dict_item("priority", "1 - Высокий", 1)],
        "person": [dict_item("person", "Аида", 1, extra={"era": "lover"}),
                   dict_item("person", "Иван", 2),
                   dict_item("person", "Соня", 3, active=False),
                   dict_item("person", "Катя", 4)],
        "stream": [dict_item("stream", "КЧ МК", 1, color="#F9CFE3"), dict_item("stream", "КЧ ММ", 2.5, color="#F4A9A8")],
    }
    tasks = [
        mk_task("T-1", "просрочена", 1, stream="КЧ МК", status="Backlog", owner="Аида", start_date="2026-09-01",
                deadline="2026-09-29"),
        mk_task("T-2", "дедлайн на неделе", 2, stream="КЧ МК", status="In Progress", owner="Аида",
                start_date="2026-09-20", end_date="2026-10-05", deadline="2026-10-03"),
        mk_task("T-3", "сделана", 3, stream="КЧ ММ", status="Done", owner="Аида", start_date="2026-08-01",
                end_date="2026-08-20", deadline="2026-08-10"),
        mk_task("T-4", "отменена", 4, stream="КЧ ММ", status="Cancelled", owner="Иван"),
        mk_task("T-5", "без всего", 5, deadline="2026-09-30"),
        mk_task("T-6", "в архиве", 6, stream="КЧ МК", status="Backlog", owner="Иван", archived=True,
                start_date="2026-09-01"),
        mk_task("T-7", "у неактивной", 7, stream="КЧ ММ", status="In Progress", owner="Соня", start_date="2026-09-10",
                end_date="2026-09-05", deadline="2026-10-08"),
        mk_task("T-8", "=1+1 не формула", 8.5, stream="КЧ МК", status="Backlog", owner="Катя", archived=True,
                comment="=HYPERLINK(\"http://evil\")"),
    ]
    return tasks, dicts


@pytest.fixture(scope="module")
def exported(stats_case) -> openpyxl.Workbook:
    tasks, dicts = stats_case
    data = build_workbook(tasks, dicts, today=TODAY)
    assert isinstance(data, bytes) and data[:2] == b"PK"
    return openpyxl.load_workbook(io.BytesIO(data))


def section(ws, title: str) -> list[list]:
    """Rows of a «Статистика» table: header + data rows until a blank row."""
    col_a = [c.value for c in ws["A"]]
    start = col_a.index(title) + 2          # 1-based header row
    out = []
    r = start
    while ws.cell(row=r, column=1).value is not None:
        out.append([c.value for c in ws[r]])
        r += 1
    return out


def test_when_text() -> None:
    assert when_text("2026-09-30", TODAY) == "сегодня"
    assert when_text("2026-10-01", TODAY) == "завтра"
    assert when_text("2026-09-29", TODAY) == "вчера"
    assert when_text("2026-10-05", TODAY) == "через 5 дн."
    assert when_text(date(2026, 9, 27), TODAY) == "3 дн. назад"
    assert when_text(None, TODAY) == "" and when_text("мусор", TODAY) == ""


def test_export_sheet_order(exported) -> None:
    # Катя has only an archived task, Соня is inactive → no sheets for them
    assert exported.sheetnames == ["Бэклог", "Аида", "Иван", "Статистика", "Справочники"]


def test_export_backlog_layout(exported, stats_case) -> None:
    ws = exported["Бэклог"]
    assert [c.value for c in ws[1]] == list(BACKLOG_HEADERS)
    # same columns, same order as the source sheet (incl. the computed «Когда» and «Перейти»)
    assert BACKLOG_HEADERS == ("ID", "Стрим", "Задача", "Jira", "Тип", "Статус", "Ответственный", "Приоритет",
                               "Начало", "Конец", "Дедлайн", "Когда", "Зависит от", "Прогресс", "Комментарий",
                               "Архив", "Создана", "Создана", "Перейти")
    assert ws.freeze_panes == "D2"
    assert ws.auto_filter.ref == "A1:S9"
    h = ws["A1"]
    assert h.font.b and h.fill.fill_type == "solid"
    assert ws.column_dimensions["C"].width == 60
    assert [ws.cell(row=r, column=1).value for r in range(2, 10)] == [f"T-{i}" for i in range(1, 9)]


def test_export_cell_values(exported) -> None:
    ws = exported["Бэклог"]
    row = {h: c for h, c in zip([c.value for c in ws[1]][:16], ws[3])}   # T-2
    assert row["Начало"].is_date and row["Начало"].value.date() == date(2026, 9, 20)
    assert row["Начало"].number_format == "DD.MM.YYYY"
    assert row["Когда"].value == "через 3 дн."
    assert ws["L2"].value == "вчера" and ws["L6"].value == "сегодня" and ws["L4"].value == "51 дн. назад"
    assert ws["L2"].font.color.rgb == "FFC5221F"                  # overdue & open → red
    assert ws["L4"].font.color is None or ws["L4"].font.color.rgb != "FFC5221F"   # final → not red
    created_d, created_ts = ws["Q2"], ws["R2"]
    assert created_d.value.date() == date(2026, 9, 1)
    assert created_ts.value == datetime(2026, 9, 1, 12, 30, 0, 123000)   # UTC → Europe/Moscow, naive
    assert ws["P2"].value is False and ws["P7"].value is True


def test_export_fills_and_archived_font(exported) -> None:
    ws = exported["Бэклог"]
    assert ws["F2"].fill.fgColor.rgb == "FFE8EAED"          # Статус Backlog
    assert ws["F4"].fill.fgColor.rgb == "FFD9EAD3"          # Статус Done
    assert ws["B2"].fill.fgColor.rgb == "FFF9CFE3"          # Стрим КЧ МК
    assert ws["B6"].fill.fill_type is None                  # no stream → no fill
    assert ws["C7"].font.color.rgb == "FF9AA0A6"            # archived row greyed
    assert ws["C2"].font.color is None or ws["C2"].font.color.rgb != "FF9AA0A6"


def test_export_text_is_never_a_formula(exported) -> None:
    ws = exported["Бэклог"]
    assert ws["C9"].value == "=1+1 не формула" and ws["C9"].data_type == "s"
    assert ws["O9"].data_type == "s"


def test_export_validations(exported) -> None:
    ws = exported["Бэклог"]
    dvs = {str(dv.sqref).split(":")[0][0]: dv for dv in ws.data_validations.dataValidation}
    assert set(dvs) == {"B", "E", "F", "G", "H"}
    d = exported["Справочники"]
    for col, expect in (("F", ["Backlog", "In Progress", "Done", "Cancelled"]), ("G", ["Аида", "Иван", "Катя"]),
                        ("B", ["КЧ МК", "КЧ ММ"])):
        dv = dvs[col]
        assert dv.type == "list" and dv.allow_blank
        m = re.fullmatch(r"'Справочники'!\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+)", dv.formula1)
        assert m, dv.formula1
        c1, r1, r2 = m.group(1), int(m.group(2)), int(m.group(4))
        assert m.group(3) == c1
        assert [d[f"{c1}{r}"].value for r in range(r1, r2 + 1)] == expect
        assert str(dv.sqref).startswith(f"{col}2:{col}")


def test_export_person_sheets(exported) -> None:
    ws = exported["Аида"]
    assert "Исполнитель: Аида" in [c.value for c in ws[1]]
    assert [c.value for c in ws[2]] == list(PERSON_HEADERS)
    assert ws.freeze_panes == "D3" and ws.auto_filter.ref == "A2:O5"
    assert [ws.cell(row=r, column=1).value for r in range(3, 6)] == ["T-1", "T-2", "T-3"]
    iv = exported["Иван"]
    assert [iv.cell(row=r, column=1).value for r in range(3, 5)] == ["T-4", None]   # T-6 archived → hidden
    assert {dv.formula1 for dv in ws.data_validations.dataValidation}


def test_export_stats_numbers(exported) -> None:
    ws = exported["Статистика"]
    by_status = section(ws, "Задачи по статусам")
    assert by_status[0][:3] == ["Статус", "Задач", "Доля"]
    assert [r[:2] for r in by_status[1:]] == [["Backlog", 1], ["In Progress", 2], ["Done", 1], ["Cancelled", 1],
                                              ["Без статуса", 1], ["Итого", 6]]
    matrix = section(ws, "Стримы × статусы")
    assert matrix[0][:7] == ["Стрим", "Backlog", "In Progress", "Done", "Cancelled", "Без статуса", "Итого"]
    assert [r[:7] for r in matrix[1:]] == [["КЧ МК", 1, 1, 0, 0, 0, 2], ["КЧ ММ", 0, 1, 1, 1, 0, 3],
                                           ["Без стрима", 0, 0, 0, 0, 1, 1], ["Итого", 1, 2, 1, 1, 1, 6]]
    load = section(ws, "Нагрузка по исполнителям")
    assert load[0][:7] == ["Исполнитель", "Всего", "Активных", "Без статуса", "Просрочено", "Дедлайн ≤ 7 дн.",
                           "Выполнено"]
    got = {r[0]: r[1:7] for r in load[1:]}
    #               всего акт. б/стат проср. ≤7дн вып.
    assert got == {"Аида": [3, 2, 0, 1, 1, 1],
                   "Иван": [1, 0, 0, 0, 0, 1],
                   "Катя": [0, 0, 0, 0, 0, 0],
                   "Соня": [1, 1, 0, 0, 0, 0],
                   "Без исполнителя": [1, 1, 1, 0, 1, 0]}
    assert [r[0] for r in load[1:]] == ["Аида", "Иван", "Катя", "Соня", "Без исполнителя"]
    assert load[1][7].startswith("█") and load[1][7].endswith(" 2")
    quality = dict((r[0], r[1]) for r in section(ws, "Качество данных")[1:])
    assert quality == {"Без статуса": 1, "Без стрима": 1, "Без ответственного": 1, "Без сроков": 2,
                       "Дедлайн раньше конца": 2, "Конец раньше начала": 1, "В архиве": 2}


def test_export_dicts_sheet(exported, stats_case) -> None:
    d = exported["Справочники"]
    titles = {d.cell(row=3, column=c).value: c for c in range(1, d.max_column + 1) if d.cell(row=3, column=c).value}
    assert list(titles) == ["Статусы", "Типы", "Приоритеты", "Исполнители", "Стримы"]
    c = titles["Исполнители"]
    assert [d.cell(row=4, column=c + k).value for k in range(8)] == \
        ["Значение", "Цвет", "Порядок", "Активен", "Финальный", "Задач", "► список", "Доп."]
    assert [d.cell(row=r, column=c).value for r in range(5, 9)] == ["Аида", "Иван", "Соня", "Катя"]
    assert d.cell(row=7, column=c + 3).value is False                       # Соня inactive
    assert d.cell(row=5, column=c + 7).value == '{"era": "lover"}'
    s = titles["Статусы"]
    assert d.cell(row=7, column=s + 4).value is True and d.cell(row=7, column=s + 1).value == "#D9EAD3"


def test_export_jira_hyperlink_and_datetime_created(stats_case) -> None:
    tasks, dicts = stats_case
    t = dict(tasks[0], jira="https://jira.example.test/browse/KCH-7",
             created_at=datetime(2026, 9, 1, 9, 30, tzinfo=timezone.utc))
    u = dict(tasks[1], jira="KCH-8 (без ссылки)")
    ws = openpyxl.load_workbook(io.BytesIO(build_workbook([t, u], dicts, today=TODAY)))["Бэклог"]
    assert ws["D2"].value == "https://jira.example.test/browse/KCH-7"
    assert ws["D2"].hyperlink is not None and ws["D2"].hyperlink.target == "https://jira.example.test/browse/KCH-7"
    assert ws["D3"].hyperlink is None
    assert ws["R2"].value == datetime(2026, 9, 1, 12, 30)


def test_export_include_archived_false(stats_case) -> None:
    tasks, dicts = stats_case
    wb = openpyxl.load_workbook(io.BytesIO(build_workbook(tasks, dicts, today=TODAY, include_archived=False)))
    ids = [wb["Бэклог"].cell(row=r, column=1).value for r in range(2, wb["Бэклог"].max_row + 1)]
    assert [i for i in ids if i] == ["T-1", "T-2", "T-3", "T-4", "T-5", "T-7"]


def test_export_odd_inputs() -> None:
    dicts = {"person": [dict_item("person", "Анна/Мария: [тест]", 1), dict_item("person", "Бэклог", 2)],
             "status": [dict_item("status", "Done", 1, color="not-a-color", final=True)]}
    tasks = [mk_task("T-1", "управляющий\x07символ", None, owner="Анна/Мария: [тест]", status="Done",
                     created_at=None),
             mk_task("T-2", "владелец с именем листа", 2, owner="Бэклог", deadline="2026-13-45")]
    data = build_workbook(tasks, dicts, today=TODAY)
    wb = openpyxl.load_workbook(io.BytesIO(data))
    assert len(wb.sheetnames) == 5 and len(set(n.casefold() for n in wb.sheetnames)) == 5
    assert all(len(n) <= 31 and not re.search(r"[\[\]:*?/\\]", n) for n in wb.sheetnames)
    rows = {wb["Бэклог"].cell(row=r, column=1).value: r for r in range(2, 4)}
    assert rows == {"T-2": 2, "T-1": 3}                          # rank None sorts last
    assert wb["Бэклог"]["C3"].value == "управляющийсимвол"      # XML-illegal control char stripped
    r = parse_workbook(data)
    assert r.summary["person_sheets"] and not r.drift        # person sheets recognised via «Исполнитель: …»


def assert_xml_well_formed(data: bytes) -> None:
    import zipfile
    from xml.etree import ElementTree as ET
    z = zipfile.ZipFile(io.BytesIO(data))
    for name in z.namelist():
        if name.endswith((".xml", ".rels")):
            ET.fromstring(z.read(name))      # raises on a malformed part


def test_export_strips_characters_xml_cannot_carry() -> None:
    """Regression: U+FFFE/U+FFFF (and lone surrogates) reached the sheet XML and corrupted the whole file."""
    bad = "a￾b￿c\ud800d\x01e"
    dicts = {"person": [dict_item("person", "Аида" + "￿", 1, extra={"login": "a￿b", "n": "\x02"})],
             "status": [dict_item("status", "Done￾", 1, color="#D9EAD3", final=True)]}
    tasks = [mk_task("T-1", "title " + bad, 1, comment=bad, progress=bad, depends_on=bad, owner="Аида￿",
                     status="Done￾", jira="https://jira.example.test/browse/X-1" + "￿")]
    data = build_workbook(tasks, dicts, today=TODAY)
    assert_xml_well_formed(data)
    r = parse_workbook(data)
    t = r.tasks[0]
    assert (t["title"], t["comment"], t["progress"]) == ("title abcde", "abcde", "abcde")
    assert t["owner"] == "Аида" and t["status"] == "Done" and t["jira"] == "https://jira.example.test/browse/X-1"
    assert r.dicts["person"][0]["value"] == "Аида"
    assert r.dicts["person"][0]["extra"] == {"login": "a￿b", "n": "\x02"}   # JSON escapes keep «Доп.» exact
    assert r.dicts["status"][0]["final"] is True and not r.drift and r.warnings == []


def test_export_person_sheet_names_are_valid_and_found_again() -> None:
    """Regression: a control character in a person name made xl/workbook.xml malformed; a person called
    «Конфиг» hijacked the dictionaries on re-import; 'a/b' vs 'a_b' sheets were mixed up."""
    names = ["Иван\x01", "Ива\nн", "Конфиг", "⚙ Конфиг", "Статистика", "a/b", "a_b", "'Кавычки'",
             "Очень-очень длинное имя исполнителя 😀😀😀😀", "Гант"]
    dicts = {"person": [dict_item("person", n, i) for i, n in enumerate(names, start=1)],
             "status": [dict_item("status", "Backlog", 1, color="#E8EAED"),
                        dict_item("status", "Done", 2, color="#D9EAD3", final=True),
                        dict_item("status", "Old", 3, active=False)],
             "stream": [dict_item("stream", "КЧ ММ", 1, color="#F4A9A8")]}
    tasks = [mk_task(f"T-{i}", f"задача {i}", i, owner=n, status="Backlog", stream="КЧ ММ")
             for i, n in enumerate(names, start=1)]
    data = build_workbook(tasks, dicts, today=TODAY)
    assert_xml_well_formed(data)
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True)
    titles = wb.sheetnames
    assert titles[0] == "Бэклог" and titles[-2:] == ["Статистика", "Справочники"]
    assert "Иван" in titles and "Ива н" in titles and "a_b" in titles and "a_b (2)" in titles
    assert "Конфиг (2)" in titles and "⚙ Конфиг (2)" in titles and "Статистика (2)" in titles
    for n in titles:
        assert len(n.encode("utf-16-le")) <= 62 and not re.search(r"[\x00-\x1f\[\]:*?/\\]", n)
        assert not n.startswith("'") and not n.endswith("'")
    wb.close()
    r = parse_workbook(data)
    assert r.summary["config_sheet"] == "Справочники"
    assert r.warnings == [] and r.drift == []
    assert {it["value"]: (it["color"], it["active"]) for it in r.dicts["status"]} == \
        {"Backlog": ("#E8EAED", True), "Done": ("#D9EAD3", True), "Old": (None, False)}
    assert len(r.summary["person_sheets"]) == len(names)
    assert [t["owner"] for t in r.tasks] == ["Иван"] + names[1:]


def test_export_goto_column_links_person_sheets() -> None:
    dicts = {"person": [dict_item("person", "Аида", 1), dict_item("person", "Соня", 2, active=False),
                        dict_item("person", "O'Neil", 3)]}
    tasks = [mk_task("T-1", "a", 1, owner="Аида"), mk_task("T-2", "b", 2, owner="Соня"), mk_task("T-3", "c", 3),
             mk_task("T-4", "d", 4, owner="O'Neil")]
    wb = openpyxl.load_workbook(io.BytesIO(build_workbook(tasks, dicts, today=TODAY)))
    ws = wb["Бэклог"]
    assert ws["S1"].value == "Перейти"
    assert ws["S2"].value == "→ Аида" and ws["S2"].hyperlink.location == "'Аида'!A1"
    assert ws["S3"].value == "Соня" and ws["S3"].hyperlink is None          # inactive → no sheet
    assert ws["S4"].value is None
    assert ws["S5"].hyperlink.location == "'O''Neil'!A1"
    assert "Перейти" not in [c.value for c in wb["Аида"][2]]


def test_export_dates_before_1900_round_trip_as_text() -> None:
    """Regression: 0026-09-30 became serial -684190 (#### in Excel); 1899-12-30/31 came back as a time."""
    days = ["1899-12-30", "1899-12-31", "0026-09-30", "1900-02-28", "1900-03-01", "9999-12-31"]
    tasks = [mk_task(f"T-{i}", "d", i, start_date=d, deadline=d, created_at="0001-01-01T00:00:00.000Z")
             for i, d in enumerate(days, start=1)]
    for tz in ("Europe/Moscow", "America/New_York"):       # year 1 shifted by a negative offset must not crash
        data = build_workbook(tasks, {}, today=TODAY, tz=tz)
        ws = openpyxl.load_workbook(io.BytesIO(data))["Бэклог"]
        assert ws["I2"].value == "1899-12-30" and ws["I2"].data_type == "s"
        assert ws["I4"].value == "0026-09-30"
        assert ws["I6"].is_date and ws["I6"].value.date() == date(1900, 3, 1)
        r = parse_workbook(data, tz=tz)
        assert [(t["start_date"], t["deadline"]) for t in r.tasks] == [(d, d) for d in days]
        assert not [w for w in r.warnings if "дат" in w]


def test_no_config_uses_default_order_and_colors() -> None:
    r = parse_workbook(mini_workbook([
        {"ID": "T-1", "Задача": "a", "Статус": "done", "Стрим": "Марафон"},
        {"ID": "T-2", "Задача": "b", "Статус": "In Progress", "Стрим": "Свой стрим"},
        {"ID": "T-3", "Задача": "c", "Статус": "Backlog", "Стрим": "КЧ МК"},
        {"ID": "T-4", "Задача": "d", "Статус": "Готово"},
    ]))
    assert [(it["value"], it["color"], it["final"], it["sort_order"]) for it in r.dicts["status"]] == [
        ("Backlog", "#E8EAED", False, 1), ("In Progress", "#C9DAF8", False, 2), ("Done", "#D9EAD3", True, 3),
        ("Готово", None, True, 4)]
    assert [(it["value"], it["color"]) for it in r.dicts["stream"]] == \
        [("КЧ МК", "#F9CFE3"), ("Марафон", "#A4C2F4"), ("Свой стрим", None)]
    assert by_id(r)["T-1"]["status"] == "Done" and warn_with(r, "«done»", "«Done»")


# ─── round trip ──────────────────────────────────────────────────────────────

def assert_round_trip(tasks: list[dict], dicts: dict[str, list[dict]], r: ImportResult) -> None:
    src = sorted(tasks, key=lambda t: (t["rank"], t["num"]))
    assert [t["id"] for t in r.tasks] == [t["id"] for t in src]
    assert [t["rank"] for t in r.tasks] == [float(i) for i in range(1, len(src) + 1)]
    for a, b in zip(src, r.tasks):
        for f in EDITABLE_NO_RANK + ("num", "created_at"):
            assert a[f] == b[f], (a["id"], f, a[f], b[f])
    for kind in ("status", "type", "priority", "person", "stream"):
        want = [{k: it[k] for k in ("value", "color", "sort_order", "active", "final", "extra")}
                for it in sorted(dicts.get(kind, []), key=lambda it: (it["sort_order"], it["value"]))]
        got = [{k: it[k] for k in ("value", "color", "sort_order", "active", "final", "extra")}
               for it in r.dicts[kind]]
        assert got == want, kind
    assert r.drift == []
    assert r.warnings == []


def test_round_trip_fixture(res: ImportResult) -> None:
    data = build_workbook(res.tasks, res.dicts, today=TODAY)
    r2 = parse_workbook(data)
    assert_round_trip(res.tasks, res.dicts, r2)
    assert r2.summary["config_sheet"] == "Справочники"
    assert r2.summary["ignored_sheets"] == ["Статистика"]


def test_round_trip_handmade(stats_case) -> None:
    tasks, dicts = stats_case
    tasks = [dict(t) for t in tasks]
    tasks[0]["jira"] = "https://jira.example.test/browse/KCH-1"
    tasks[1]["depends_on"] = "T-1, данные МК"
    tasks[1]["progress"] = "многострочный\nтекст"
    r = parse_workbook(build_workbook(tasks, dicts, today=TODAY))
    assert_round_trip(tasks, dicts, r)
    assert {it["value"]: it["extra"] for it in r.dicts["person"]}["Аида"] == {"era": "lover"}
    assert {it["value"]: it["sort_order"] for it in r.dicts["stream"]}["КЧ ММ"] == 2.5


def test_round_trip_is_stable(res: ImportResult) -> None:
    once = build_workbook(res.tasks, res.dicts, today=TODAY)
    r1 = parse_workbook(once)
    r2 = parse_workbook(build_workbook(r1.tasks, r1.dicts, today=TODAY))
    assert r1.tasks == r2.tasks and r1.dicts == r2.dicts


# ─── the real workbook (only on the machine where it exists; read-only) ──────

@pytest.mark.skipif(not REAL_FILE.is_file(), reason="real workbook not present on this machine")
def test_real_workbook_known_facts() -> None:
    t0 = time.perf_counter()
    r = parse_workbook(REAL_FILE)
    elapsed = time.perf_counter() - t0
    assert elapsed < 15.0
    s = r.summary
    assert s["tasks"] == 178 and len(r.tasks) == 178
    assert s["duplicates_fixed"] == 1 and s["ids_assigned"] == 0
    assert s["archived"] == 65 and s["skipped_rows"] == 1 and s["blank_rows_ignored"] == 6
    assert s["max_num"] == 188
    ids = [t["id"] for t in r.tasks]
    assert len(set(ids)) == 178
    assert len([i for i in ids if i != "T-188"]) == 177                  # 177 original ids + 1 renumbered
    assert ids.count("T-49") == 1 and "T-188" in ids
    assert any("дубликат ID T-49" in w and "T-188" in w for w in r.warnings)
    assert any("строка 507" in w and "нет названия" in w for w in r.warnings)
    assert "Соня" in values(r, "person")
    assert {"Данила", "Даня", "Саша"} <= set(values(r, "person"))
    assert set(s["person_sheets"]) == {"Иван", "Аида", "Катя", "Андрей", "Юля", "Артем"}
    drift = {(d["task_id"], d["person"], d["field"]) for d in r.drift}
    assert {("T-136", "Иван", "status"), ("T-156", "Иван", "status"),
            ("T-159", "Иван", "end_date"), ("T-159", "Иван", "deadline"),
            ("T-174", "Артем", "type")} <= drift
    assert {("T-49", "Аида", "status"), ("T-188", "Аида", "status")} <= drift
    assert not [d for d in r.drift if d["field"] == "task"]           # hidden sheet rows are archived ones
    # export → re-import reproduces everything (in memory only)
    r2 = parse_workbook(build_workbook(r.tasks, r.dicts, today=TODAY))
    assert_round_trip(r.tasks, r.dicts, r2)


def test_in_tasks_agrees_with_the_number():
    """UX review #9: «используется в 1 задачах» → «в 1 задаче»."""
    from kch_tracker.xlsx_io import _in_tasks
    assert [_in_tasks(n) for n in (1, 2, 5, 11, 21, 22, 111)] == [
        "в 1 задаче", "в 2 задачах", "в 5 задачах", "в 11 задачах", "в 21 задаче", "в 22 задачах", "в 111 задачах"]


def test_import_report_is_russian_and_human_readable():
    """UX review #9: the CLI import report — no English field names, no Python None / 'repr', no raw JSON."""
    from kch_tracker.xlsx_io import format_import_report
    lines = format_import_report(
        {"tasks": 21, "active": 18, "archived": 3, "dicts": {"status": 6, "person": 2}, "ids_assigned": 2,
         "skipped_rows": 1, "backlog_sheet": "Бэклог", "config_sheet": "⚙ Конфиг", "person_sheets": ["Аида"],
         "ignored_sheets": ["Гант"]},
        ["синтетическое предупреждение"],
        [{"task_id": "T-3", "person": "Иван", "field": "status", "backlog": "Done", "sheet": "Review"},
         {"task_id": "T-4", "person": "Иван", "field": "deadline", "backlog": None, "sheet": "2026-09-11"},
         {"task_id": "T-5", "person": "Аида", "field": "task", "backlog": "Отчёт", "sheet": None}])
    text = "\n".join(lines)
    assert "Задач: 21 (активных 18, в архиве 3)" in text
    assert "Справочники: статусы 6, исполнители 2" in text
    assert "ID присвоены 2 задачам, 1 строка пропущена" in text
    assert "  - синтетическое предупреждение" in text
    assert "T-3 · Иван · Статус: в «Бэклог» «Done», на листе «Review»" in text
    assert "T-4 · Иван · Дедлайн: в «Бэклог» пусто, на листе 11.09.2026" in text
    assert "T-5 · Аида: задача есть в «Бэклог», нет на листе" in text
    for bad in ("None", "'", "{", "status:", "deadline", "task:"):
        assert bad not in text, bad
