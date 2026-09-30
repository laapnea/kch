"""Synthetic workbook that mimics the Google-Sheets export of the team tracker.

Every title, comment and link below is INVENTED (no real data). Person names are the
default demo names from SPEC §3. The workbook reproduces the structural quirks of the
real export that ``kch_tracker.xlsx_io.parse_workbook`` must handle:

* sheet names and order: derived views «Гант», «Неделя», «Канбан», «Дашборд», «Нагрузка»,
  hidden «⚙ Служебное», stream sheets «▸ …», «⚙ Навигация» (all must be ignored);
* «Бэклог»: header row 1, two «Создана» columns (date, timestamp), computed «Когда»
  (an ArrayFormula anchored in L2, spilled values as plain strings) and «Перейти»
  (HYPERLINK formulas with cached values, mixed with plain strings);
* «⚙ Конфиг»: blocks at A–G, I–O, Q–W, Y–AE, AG–AM (titles row 3, headers row 4, data
  from row 5), «Задач» ArrayFormula counts, «► список» as ``__xludf.DUMMYFUNCTION``
  formulas with cached values plus plain spilled values listing extra people
  (Данила, Даня, Соня, Саша), a person row with order/active but no name, a type
  without «Порядок», an inactive stream, colors written as ``b7e1cd`` and as garbage;
* duplicate ID T-49 (two different tasks) — and «Аида» lists both rows with swapped data;
* a task without ID, rows with only an auto-filled «Создана», a row with only a comment
  and a date (after a ~320-row gap), bool TRUE in «Комментарий», trailing spaces in a
  Jira URL, a title with surrounding whitespace/newline, a task without any «Создана»;
* «Соня» owns tasks but is absent from the «Исполнители» block (only in the cached list);
  a type used by a task that is in no dictionary at all («Спайк»);
* a non-DUMMYFUNCTION formula in a data cell (T-60 «Прогресс») with a cached value;
* drift between person sheets and «Бэклог»; archived tasks hidden from person sheets;
  a person-sheet row with only a stream; an ID on a person sheet unknown to «Бэклог»;
* «Аида» has ~4000 formatted empty rows (spill range, FALSE checkboxes at the tail);
* like Google's export: no ``<dimension>`` element, formula cells carry ``<v>`` cached values.

Usage: ``python tests/fixtures/make_fixture_xlsx.py [OUT.xlsx]`` or ``make_fixture(path)``.
"""
from __future__ import annotations

import io
import re
import sys
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

import openpyxl
from openpyxl.styles import Font, PatternFill
from openpyxl.worksheet.formula import ArrayFormula

EXPORT_DAY = date(2026, 9, 30)      # TODAY() of the fake export (cached «Когда» values)
BACKLOG_LAST_ROW = 600              # formatted rows on «Бэклог»
AIDA_LAST_ROW = 4000                # «a few thousand empty trailing rows»
GAP_START, GAP_END = 22, 341        # empty rows between the tasks and the auto-date rows
AUTO_ROWS = range(342, 349)         # rows with only «Создана» (one of them also has a comment)
COMMENT_ONLY_ROW = 345

BACKLOG_HEADERS = ["ID", "Стрим", "Задача", "Jira", "Тип", "Статус", "Ответственный", "Приоритет",
                   "Начало", "Конец", "Дедлайн", "Когда", "Зависит от", "Прогресс", "Комментарий",
                   "Архив", "Создана", "Создана", "Перейти"]
PERSON_HEADERS = ["ID", "Стрим", "Задача", "Jira", "Тип", "Статус", "Приоритет", "Начало", "Конец",
                  "Дедлайн", "Когда", "Зависит от", "Прогресс", "Комментарий", "Архив"]
PERSONS = ["Иван", "Аида", "Катя", "Андрей", "Юля", "Артем"]
LISTED_EXTRA_PERSONS = ["Данила", "Даня", "Соня", "Саша"]

WHEN_FORMULA = ('=IF($K$2:$K{n}="","",IF($K$2:$K{n}=TODAY(),"сегодня",IF($K$2:$K{n}=TODAY()+1,"завтра",'
                'IF($K$2:$K{n}=TODAY()-1,"вчера",IF($K$2:$K{n}>TODAY(),"через "&($K$2:$K{n}-TODAY())&" дн.",'
                '(TODAY()-$K$2:$K{n})&" дн. назад")))))')
PERSON_WHEN_FORMULA = WHEN_FORMULA.replace("$K$2:$K", "$J$3:$J")
GOTO_FORMULA = ('=IF($G{r}="","",IFERROR(HYPERLINK("#gid="&VLOOKUP($G{r},\'⚙ Навигация\'!$A:$B,2,0),'
                '"→ "&$G{r}),$G{r}))')
LIST_FORMULA = ('=IFERROR(__xludf.DUMMYFUNCTION("IFERROR(SORT(FILTER(${c}$5:${c}$204,${a}$5:${a}$204=TRUE,'
                '${c}$5:${c}$204<>""""),FILTER(ARRAYFORMULA(IF(${o}$5:${o}$204="""",1000,${o}$5:${o}$204)),'
                '${a}$5:${a}$204=TRUE,${c}$5:${c}$204<>""""),TRUE),"""")"),"{first}")')
COMPUTED = '=IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),"{v}")'
COUNT_FORMULA = ('=IF(${c}$5:${c}$204="","",COUNTIF(\'Бэклог\'!${b}$2:${b}1000,'
                 'SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(${c}$5:${c}$204,"~","~~"),"*","~*"),"?","~?")))')


@dataclass
class F:
    """A formula cell with the value Google would cache next to it."""
    text: str
    cached: Any


def d(y: int, m: int, day: int) -> datetime:
    return datetime(y, m, day)


def ts(y: int, m: int, day: int, h: int, mi: int, s: int, ms: int = 0) -> datetime:
    return datetime(y, m, day, h, mi, s, ms * 1000)


def T(tid: str | None, stream: str | None, title: str, *, jira: str | None = None, type: str | None = None,
      status: str | None = None, owner: str | None = None, priority: str | None = None,
      start: datetime | None = None, end: datetime | None = None, deadline: datetime | None = None,
      depends: str | None = None, progress: Any = None, comment: Any = None, archived: bool = False,
      cdate: datetime | None = None, cts: datetime | None = None) -> dict:
    return {"id": tid, "stream": stream, "title": title, "jira": jira, "type": type, "status": status,
            "owner": owner, "priority": priority, "start": start, "end": end, "deadline": deadline,
            "depends": depends, "progress": progress, "comment": comment, "archived": archived,
            "cdate": cdate, "cts": cts}


# «Бэклог» rows 2.. (sheet row = index + 2)
BACKLOG: list[dict] = [
    T("T-01", "КЧ МК", "Прототип расчёта нормы времени на кассе", type="Реализация первой версии",
      status="Done", owner="Иван", start=d(2026, 8, 3), end=d(2026, 8, 4), deadline=d(2026, 8, 4),
      comment="Согласовать выгрузку с командой данных", cdate=d(2026, 7, 27), cts=ts(2026, 7, 29, 11, 9, 54, 940)),
    T("T-02", "КЧ МК", "Коэффициенты сезонности для малых магазинов", type="Реализация первой версии",
      status="Done", owner="Иван", start=d(2026, 8, 3), end=d(2026, 8, 5), deadline=d(2026, 8, 5),
      cdate=d(2026, 7, 27), cts=ts(2026, 7, 29, 13, 46, 17, 287)),
    T("T-03", "КЧ МК", "Фильтр выбросов в витрине часов", type="Реализация первой версии", status="Done",
      owner="Юля", start=d(2026, 7, 28), end=d(2026, 7, 29), deadline=d(2026, 7, 29), archived=True,
      cdate=d(2026, 7, 27), cts=ts(2026, 7, 29, 11, 16, 46, 609)),
    T("T-04", "КЧ ММ", "Сценарий пересчёта нормативов по лигам", jira="https://jira.example.test/browse/KCH-101  ",
      type="Change", status="In Progress", owner="Аида", priority="1 - Высокий", start=d(2026, 9, 1),
      end=d(2026, 10, 8), deadline=d(2026, 9, 30), depends="T-02, выгрузка витрины",
      progress="Собран каркас расчёта", cdate=d(2026, 7, 28)),
    T("T-49", "КЧ ММ", "Поддержка отчёта по сменам в Excel", jira="https://jira.example.test/browse/KCH-200",
      type="Change", status="In Progress", owner="Аида", start=d(2026, 8, 28), end=d(2026, 8, 29),
      deadline=d(2026, 8, 31), comment="Передать выгрузку в пятницу", cdate=d(2026, 7, 28),
      cts=ts(2026, 7, 28, 22, 5, 28, 18)),
    T("T-05", "Марафон", "Проверить пилотные магазины марафона", type="Исследование", status="Review",
      owner="Андрей", priority="2 - Средний", start=d(2026, 9, 20), end=d(2026, 9, 29), deadline=d(2026, 10, 2),
      cdate=d(2026, 8, 1)),
    T("T-06", "Доступы", "Запросить доступы к витринам отчётности",
      jira="https://jira.example.test/browse/KCH-150 ", status="Done", owner="Аида", start=d(2026, 7, 29),
      end=d(2026, 7, 31), deadline=d(2026, 7, 31), comment=True, archived=True, cdate=d(2026, 7, 29),
      cts=ts(2026, 7, 29, 11, 25, 29, 943)),
    T("T-07", "КЧ ММ", "Разметка смен для нового формата", type="AdHoc", status="Backlog", owner="Соня",
      priority="3 - Низкий", cdate=d(2026, 8, 10)),
    T("T-08", "КЧ ММ", "Сверка часов с табелем", type="Доработка методологии", status="In Progress",
      owner="Соня", start=d(2026, 9, 15), end=d(2026, 10, 15), deadline=d(2026, 10, 10), cdate=d(2026, 8, 12)),
    T("T-09", "Марафон", "Спайк: альтернативная модель спроса", type="Спайк", status="Backlog", owner="Катя",
      start=d(2026, 9, 28), end=d(2026, 10, 3), deadline=d(2026, 10, 3), cdate=d(2026, 9, 1)),
    T("T-10", None, "Разобрать входящие запросы", deadline=d(2026, 9, 25), cdate=d(2026, 9, 2)),
    T("T-11", "КЧ МК", "Автотест выгрузки коэффициентов", type="BugFix", status="Blocked", owner="Иван",
      priority="1 - Высокий", start=d(2026, 9, 10), end=d(2026, 9, 20), deadline=d(2026, 9, 20),
      cdate=d(2026, 9, 3)),
    T("T-12", "КЧ ММ", "Материалы к статусу с заказчиком", type="Исследование", status="Backlog", owner="Иван",
      start=d(2026, 10, 1), end=d(2026, 10, 2), deadline=d(2026, 10, 2), cdate=d(2026, 9, 4)),
    T("T-49", "КЧ ММ", "Анализ различий хронометража по лигам", type="Исследование", status="Blocked",
      owner="Аида", start=d(2026, 8, 24), end=d(2026, 8, 31), deadline=d(2026, 8, 31)),
    T("T-20", "Режимы работы", "Ежемесячный отчёт по экономии", type="Реализация первой версии",
      status="Backlog", owner="Артем", priority="3 - Низкий", cdate=d(2026, 9, 17)),
    T("T-50", "КЧ МК", "Прогноз доли дня в месяце", type="Исследование", status="Done", owner="Иван",
      start=d(2026, 9, 7), cdate=d(2026, 9, 8)),
    T("T-51", "Наем", "Собеседования на позицию аналитика", status="Cancelled", owner="Андрей",
      start=d(2026, 8, 3), end=d(2026, 8, 14), archived=True, cdate=d(2026, 8, 3)),
    T("T-52", "КЧ ММ", "  Пересчёт эффектов с учётом новой кассы \n", type="Доработка методологии",
      status="Review", owner="Юля", priority="2 - Средний", start=d(2026, 9, 22), end=d(2026, 9, 26),
      deadline=d(2026, 9, 24), cts=ts(2026, 9, 21, 10, 0, 0)),
    T("T-60", "Доступы", "Выдать доступы новым сотрудникам", type="AdHoc", status="In Progress", owner="Андрей",
      priority="1 - Высокий", start=d(2026, 9, 29), end=d(2026, 10, 1), deadline=d(2026, 10, 3),
      progress=F('="этап "&2', "этап 2"), cdate=d(2026, 9, 29)),
    T(None, "КЧ МК", "Новая задача без номера", status="Backlog", owner="Катя", cdate=d(2026, 9, 29)),
]
COMMENT_ONLY_TEXT = "Нужен способ оценивать доработки на ретро-данных"

# person sheets: name → list of rows (same keys as T(); no owner column)
PERSON_ROWS: dict[str, list[dict]] = {
    "Катя": [
        T("T-09", "Марафон", "Спайк: альтернативная модель спроса", type="Спайк", status="Backlog",
          start=d(2026, 9, 28), end=d(2026, 10, 3), deadline=d(2026, 10, 3)),
    ],
    "Артем": [
        T("T-20", "Режимы работы", "Ежемесячный отчёт по экономии", type="Доработка методологии",
          status="Backlog", priority="3 - Низкий"),
    ],
    "Андрей": [
        T("T-05", "Марафон", "Проверить пилотные магазины марафона", type="Исследование", status="Review",
          priority="2 - Средний", start=d(2026, 9, 20), end=d(2026, 9, 29), deadline=d(2026, 10, 2)),
        T("T-60", "Доступы", "Выдать доступы новым сотрудникам", type="AdHoc", status="In Progress",
          priority="1 - Высокий", start=d(2026, 9, 29), end=d(2026, 10, 1), deadline=d(2026, 10, 3),
          progress="этап 2"),
    ],
    "Аида": [
        # the two T-49 rows carry each other's status/dates/comment (the sync matched by ID only)
        T("T-49", "КЧ ММ", "Поддержка отчёта по сменам в Excel", jira="https://jira.example.test/browse/KCH-200",
          type="Change", status="Blocked", start=d(2026, 8, 31), end=d(2026, 9, 7), deadline=d(2026, 8, 31)),
        T("T-04", "КЧ ММ", "Сценарий пересчёта нормативов по лигам", jira="https://jira.example.test/browse/KCH-101",
          type="Change", status="In Progress", priority="1 - Высокий", start=d(2026, 9, 1), end=d(2026, 10, 8),
          deadline=d(2026, 9, 30), depends="T-02, выгрузка витрины", progress="Собран каркас расчёта"),
        T("T-49", "КЧ ММ", "Анализ различий хронометража по лигам", type="Исследование", status="In Progress",
          start=d(2026, 8, 28), end=d(2026, 8, 29), deadline=d(2026, 8, 31), comment="Передать выгрузку в пятницу"),
        T(None, "КЧ ММ", ""),   # stray stream without ID/title
    ],
    "Иван": [
        T("T-01", "КЧ МК", "Прототип расчёта нормы времени на кассе", type="Реализация первой версии",
          status="Done", start=d(2026, 8, 3), end=d(2026, 8, 4), deadline=d(2026, 8, 4),
          comment="Согласовать выгрузку с командой данных"),
        T("T-02", "КЧ МК", "Коэффициенты сезонности для малых магазинов", type="Реализация первой версии",
          status="Done", start=d(2026, 8, 3), end=d(2026, 8, 5), deadline=d(2026, 8, 5)),
        T("T-11", "КЧ МК", "Автотест выгрузки коэффициентов", type="BugFix", status="Done",
          priority="1 - Высокий", start=d(2026, 9, 10), end=d(2026, 9, 20), deadline=d(2026, 9, 20)),
        T("T-12", "КЧ ММ", "Материалы к статусу с заказчиком", type="Исследование", status="Done",
          start=d(2026, 10, 1), end=d(2026, 10, 2), deadline=d(2026, 10, 2)),
        T("T-50", "КЧ МК", "Прогноз доли дня в месяце", type="Исследование", status="Done",
          start=d(2026, 9, 7), end=d(2026, 9, 11), deadline=d(2026, 9, 11)),
        # owned by Андрей in «Бэклог»
        T("T-05", "Марафон", "Проверить пилотные магазины марафона", type="Исследование", status="Review",
          priority="2 - Средний", start=d(2026, 9, 20), end=d(2026, 9, 29), deadline=d(2026, 10, 2)),
        T("T-99", "КЧ МК", "Задача, которой нет в бэклоге", status="Backlog"),
    ],
    "Юля": [
        T("T-52", "КЧ ММ", "Пересчёт эффектов с учётом новой кассы", type="Доработка методологии",
          status="Review", priority="2 - Средний", start=d(2026, 9, 22), end=d(2026, 9, 26),
          deadline=d(2026, 9, 24)),
    ],
}

# «⚙ Конфиг» blocks: kind → (start column, rows[(value, color, order, active, final)], list values)
STATUSES = [("Backlog", "#E8EAED", 1, True, False), ("In Progress", "#C9DAF8", 2, True, False),
            ("Blocked", "#F4CCCC", 3, True, False), ("Review", "#FFF2CC", 4, True, False),
            ("Done", "#D9EAD3", 5, True, True), ("Cancelled", "#EFEFEF", 6, True, True)]
TYPES = [("Реализация первой версии", None, 1, True, False), ("Доработка методологии", None, 2, True, False),
         ("Change", None, 3, True, False), ("BugFix", None, 4, True, False),
         ("Исследование", None, 5, True, False), ("AdHoc", None, None, True, False),
         ("Устаревший тип", None, 7, False, False)]
PRIORITIES = [("1 - Высокий", None, 1, True, False), ("2 - Средний", None, 2, True, False),
              ("3 - Низкий", None, 3, True, False)]
PEOPLE = [(p, None, i, True, False) for i, p in enumerate(PERSONS, start=1)]
STREAMS = [("КЧ МК", "#F9CFE3", 1, True, False), ("КЧ ММ", "#F4A9A8", 2, True, False),
           ("Марафон", "#A4C2F4", 3, True, False), ("Доступы", "b7e1cd", 4, True, False),
           ("Режимы работы", "#FFF2CC", 5, True, False), ("Наем", "#D0E0E3", 6, False, False),
           ("Прочие задачи", "сиреневый", 7, True, False)]
BLOCKS = [  # (title, start col (1-based), rows, backlog column letter counted by «Задач»)
    ("Статусы", 1, STATUSES, "F"), ("Типы", 9, TYPES, "E"), ("Приоритеты", 17, PRIORITIES, "H"),
    ("Исполнители", 25, PEOPLE, "G"), ("Стримы", 33, STREAMS, "B"),
]

HEADER_FILL = PatternFill("solid", start_color="FF434343", end_color="FF434343")
HEADER_FONT = Font(bold=True, color="FFFFFFFF")
GRID_FILL = PatternFill("solid", start_color="FFF8F9FA", end_color="FFF8F9FA")
DATE_FMT = "dd.mm.yyyy"


def when(deadline: datetime | None, today: date = EXPORT_DAY) -> str:
    if deadline is None:
        return ""
    n = (deadline.date() - today).days
    if n == 0:
        return "сегодня"
    if n == 1:
        return "завтра"
    if n == -1:
        return "вчера"
    return f"через {n} дн." if n > 0 else f"{-n} дн. назад"


class _Book:
    def __init__(self) -> None:
        self.wb = openpyxl.Workbook()
        self.cached: dict[str, dict[str, Any]] = {}

    def put(self, ws: Any, coord: str, value: Any, number_format: str | None = None) -> None:
        if isinstance(value, F):
            ws[coord] = value.text
            self.cached.setdefault(ws.title, {})[coord] = value.cached
        else:
            ws[coord] = value
        if number_format:
            ws[coord].number_format = number_format

    def formula(self, ws: Any, coord: str, text: str, cached: Any) -> None:
        ws[coord] = text
        self.cached.setdefault(ws.title, {})[coord] = cached

    def array(self, ws: Any, coord: str, ref: str, text: str, cached: Any) -> None:
        ws[coord] = ArrayFormula(ref, text)
        self.cached.setdefault(ws.title, {})[coord] = cached


def _header(ws: Any, row: int, headers: list[str]) -> None:
    for j, h in enumerate(headers, start=1):
        c = ws.cell(row=row, column=j, value=h)
        c.fill = HEADER_FILL
        c.font = HEADER_FONT


def _backlog(book: _Book, ws: Any) -> None:
    _header(ws, 1, BACKLOG_HEADERS)
    ws.freeze_panes = "D2"
    n = BACKLOG_LAST_ROW
    for i, t in enumerate(BACKLOG):
        r = i + 2
        book.put(ws, f"A{r}", t["id"])
        book.put(ws, f"B{r}", t["stream"])
        book.put(ws, f"C{r}", t["title"])
        book.put(ws, f"D{r}", t["jira"])
        book.put(ws, f"E{r}", t["type"])
        book.put(ws, f"F{r}", t["status"])
        book.put(ws, f"G{r}", t["owner"])
        book.put(ws, f"H{r}", t["priority"])
        book.put(ws, f"I{r}", t["start"], DATE_FMT)
        book.put(ws, f"J{r}", t["end"], DATE_FMT)
        book.put(ws, f"K{r}", t["deadline"], DATE_FMT)
        book.put(ws, f"M{r}", t["depends"])
        book.put(ws, f"N{r}", t["progress"])
        book.put(ws, f"O{r}", t["comment"])
        book.put(ws, f"Q{r}", t["cdate"], DATE_FMT)
        book.put(ws, f"R{r}", t["cts"], "dd.mm.yyyy hh:mm:ss")
        owner = t["owner"]
        if owner:
            shown = owner if owner not in PERSONS else f"→ {owner}"
            if i % 2:
                book.formula(ws, f"S{r}", GOTO_FORMULA.format(r=r), shown)
            else:
                book.put(ws, f"S{r}", shown)
    # computed «Когда»: array formula in L2, spilled plain values below
    book.array(ws, "L2", f"L2:L{n}", WHEN_FORMULA.format(n=n), when(BACKLOG[0]["deadline"]))
    for r in range(3, n + 1):
        i = r - 2
        ws[f"L{r}"] = when(BACKLOG[i]["deadline"]) if i < len(BACKLOG) else ""
    for r in range(2, n + 1):
        i = r - 2
        ws[f"P{r}"] = BACKLOG[i]["archived"] if i < len(BACKLOG) else False
        ws[f"A{r}"].fill = GRID_FILL
    for r in range(GAP_START, GAP_START + 60):   # «Перейти» formulas continue into empty rows
        book.formula(ws, f"S{r}", GOTO_FORMULA.format(r=r), "")
    # rows with only an auto-filled creation date; one of them also has a comment
    for k, r in enumerate(AUTO_ROWS):
        book.put(ws, f"Q{r}", d(2026, 8, 3) + timedelta(days=k // 3), DATE_FMT)
    ws[f"O{COMMENT_ONLY_ROW}"] = COMMENT_ONLY_TEXT


def _person(book: _Book, ws: Any, name: str, rows: list[dict], last_row: int) -> None:
    ws["A1"] = "← Бэклог"
    ws["B1"] = f"Исполнитель: {name}"
    ws["C1"] = ("Новая задача — пишите в первой пустой строке: ID, дата создания и Бэклог заполнятся сами. "
                "Чтобы убрать задачу с листа, поставьте галочку «Архив».")
    _header(ws, 2, PERSON_HEADERS)
    ws.freeze_panes = "A3"
    for i, t in enumerate(rows):
        r = i + 3
        for col, key in zip("ABCDEFG", ("id", "stream", "title", "jira", "type", "status", "priority")):
            book.put(ws, f"{col}{r}", t[key] or None)
        book.put(ws, f"H{r}", t["start"], DATE_FMT)
        book.put(ws, f"I{r}", t["end"], DATE_FMT)
        book.put(ws, f"J{r}", t["deadline"], DATE_FMT)
        book.put(ws, f"L{r}", t["depends"])
        book.put(ws, f"M{r}", t["progress"])
        book.put(ws, f"N{r}", t["comment"])
    book.array(ws, "K3", f"K3:K{last_row}", PERSON_WHEN_FORMULA.replace("{n}", str(last_row)),
               when(rows[0]["deadline"]) if rows else "")
    for r in range(3, last_row + 1):
        i = r - 3
        if r > 3:
            ws[f"K{r}"] = when(rows[i]["deadline"]) if i < len(rows) else ""
        ws[f"O{r}"] = rows[i]["archived"] if i < len(rows) else False
        ws[f"A{r}"].fill = GRID_FILL
    for r in range(max(last_row - 50, len(rows) + 3), last_row + 1):
        ws[f"N{r}"] = False      # stray checkbox cells at the very end (like the real export)


def _config(book: _Book, ws: Any) -> None:
    ws["A1"] = "Справочники доски"
    ws["B1"] = "Списки обновляются сразу. Цвет и порядок попадают в Гант, Канбан и Дашборд после пересборки."
    ws["A2"] = False
    ws["B2"] = "◀ Применить: пересобрать доску с текущими цветами и порядком"
    ws.freeze_panes = "A5"
    L = openpyxl.utils.get_column_letter
    for title, start, rows, bl_col in BLOCKS:
        ws.cell(row=3, column=start, value=title)
        heads = ["Значение", "Цвет", "Порядок", "Активен", "Финальный" if title == "Статусы" else "—",
                 "Задач", "► список"]
        _header_cells = [ws.cell(row=4, column=start + j, value=h) for j, h in enumerate(heads)]
        for c in _header_cells:
            c.font = Font(bold=True)
        cv, cc, co, ca, cf, cn, cl = (L(start + j) for j in range(7))
        for i, (value, color, order, active, final) in enumerate(rows):
            r = 5 + i
            ws[f"{cv}{r}"] = value
            ws[f"{cc}{r}"] = color
            ws[f"{co}{r}"] = order
            ws[f"{ca}{r}"] = active
            ws[f"{cf}{r}"] = final
        # «Задач»: array formula in row 5, spilled numbers below (values do not matter)
        book.array(ws, f"{cn}5", f"{cn}5:{cn}204", COUNT_FORMULA.format(c=cv, b=bl_col), 0)
        for r in range(6, 5 + len(rows)):
            ws[f"{cn}{r}"] = float(r)
        # «► список»: active values sorted by order (no order → last), DUMMYFUNCTION with cached values
        listed = [v for v, _c, o, a, _f in sorted(rows, key=lambda x: 1000 if x[2] is None else x[2]) if a]
        if title == "Исполнители":
            listed += LISTED_EXTRA_PERSONS
        for i, v in enumerate(listed):
            r = 5 + i
            if i == 0:
                book.formula(ws, f"{cl}{r}", LIST_FORMULA.format(c=cv, a=ca, o=co, first=v), v)
            elif i < len(rows):
                book.formula(ws, f"{cl}{r}", COMPUTED.format(v=v), v)
            else:
                ws[f"{cl}{r}"] = v          # plain spilled values (stale cache), like the real file
        for r in range(5 + len(rows), 41):   # unchecked checkboxes in empty rows
            ws[f"{ca}{r}"] = False
            ws[f"{cf}{r}"] = False
            ws[f"{cn}{r}"] = ""
    # a person row with «Порядок»/«Активен» but no name
    ws["AA11"] = 7
    ws["AB11"] = True


def build_fixture_bytes() -> bytes:
    book = _Book()
    wb = book.wb
    gantt = wb.active
    gantt.title = "Гант"
    gantt["A1"], gantt["B1"], gantt["C1"], gantt["D1"] = "Стрим:", "Все", "Ответственный:", "Иван"
    gantt["A3"], gantt["B3"] = "ID", "Задача"
    gantt["A4"], gantt["B4"] = "T-01", "Прототип расчёта нормы времени на кассе"

    _backlog(book, wb.create_sheet("Бэклог"))

    week = wb.create_sheet("Неделя")
    week["A1"], week["B1"], week["C1"], week["D1"] = "Неделя с:", d(2026, 9, 28), "Стрим:", "КЧ ММ"
    for j, h in enumerate(["ID", "Задача", "Стрим", "Ответственный", "Статус", "Начало"], start=1):
        week.cell(row=2, column=j, value=h)

    kanban = wb.create_sheet("Канбан")
    kanban["A1"], kanban["B1"], kanban["C1"], kanban["D1"] = "Стрим:", "Все", "Ответственный:", "Все"

    dash = wb.create_sheet("Дашборд")
    dash["A1"], dash["D1"] = "Задачи по статусам", "Стримы × статусы"
    dash["A2"], dash["B2"], dash["D2"] = "Статус", "Задач", "Стрим"
    book.formula(dash, "D3", '=IFERROR(__xludf.DUMMYFUNCTION("SORT(UNIQUE(\'Бэклог\'!B2:B))"),"Доступы")', "Доступы")
    book.formula(dash, "D4", COMPUTED.format(v="КЧ МК"), "КЧ МК")

    load = wb.create_sheet("Нагрузка")
    load["A1"] = "Нагрузка по исполнителям"
    for j, h in enumerate(["Исполнитель", "Всего", "Активных"], start=1):
        load.cell(row=2, column=j, value=h)
    load["A3"], load["B3"] = "Иван", 5

    service = wb.create_sheet("⚙ Служебное")
    service.sheet_state = "hidden"
    service["A1"], service["B1"], service["C1"] = "ID", "Задача", "Отложенный журнал"
    service["A2"], service["B2"] = "T-01", "Прототип расчёта нормы времени на кассе"

    _config(book, wb.create_sheet("⚙ Конфиг"))

    for stream in ("КЧ ММ", "Марафон"):
        s = wb.create_sheet(f"▸ {stream}")
        s["A1"], s["C1"] = f"Стрим: {stream}", "Лист собирается автоматически. Правки вносите в «Бэклог»."
        for j, h in enumerate(["ID", "Задача", "Тип", "Статус", "Ответственный", "Приоритет"], start=1):
            s.cell(row=2, column=j, value=h)

    for name in ("Катя", "Артем"):
        _person(book, wb.create_sheet(name), name, PERSON_ROWS[name], 60)
    mk = wb.create_sheet("▸ КЧ МК")
    mk["A1"] = "Стрим: КЧ МК"
    _person(book, wb.create_sheet("Андрей"), "Андрей", PERSON_ROWS["Андрей"], 60)
    _person(book, wb.create_sheet("Аида"), "Аида", PERSON_ROWS["Аида"], AIDA_LAST_ROW)
    _person(book, wb.create_sheet("Иван"), "Иван", PERSON_ROWS["Иван"], 80)
    _person(book, wb.create_sheet("Юля"), "Юля", PERSON_ROWS["Юля"], 60)

    nav = wb.create_sheet("⚙ Навигация")
    for i, p in enumerate(PERSONS, start=1):
        nav.cell(row=i, column=1, value=p)
        nav.cell(row=i, column=2, value=float(100000 + i))

    bio = io.BytesIO()
    wb.save(bio)
    return _googlify(bio.getvalue(), [ws.title for ws in wb.worksheets], book.cached)


_CELL_WITH_FORMULA = re.compile(r'<c r="([A-Z]+\d+)"([^>]*)>(<f[^>]*>.*?</f>|<f[^>]*/>)<v\s*/></c>', re.S)


def _googlify(data: bytes, titles: list[str], cached: dict[str, dict[str, Any]]) -> bytes:
    """Make openpyxl output look like Google's export: drop <dimension>, add <v> cached values."""
    src = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            payload = src.read(item.filename)
            m = re.fullmatch(r"xl/worksheets/sheet(\d+)\.xml", item.filename)
            if m:
                title = titles[int(m.group(1)) - 1]
                values = cached.get(title, {})
                used: set[str] = set()

                def repl(mm: re.Match) -> str:
                    coord, attrs, formula = mm.group(1), mm.group(2), mm.group(3)
                    if coord not in values:
                        return mm.group(0)
                    used.add(coord)
                    v = values[coord]
                    attrs = re.sub(r'\s+t="[^"]*"', "", attrs)
                    if isinstance(v, bool):
                        return f'<c r="{coord}"{attrs} t="b">{formula}<v>{int(v)}</v></c>'
                    if isinstance(v, (int, float)):
                        return f'<c r="{coord}"{attrs}>{formula}<v>{v}</v></c>'
                    return f'<c r="{coord}"{attrs} t="str">{formula}<v>{escape(str(v))}</v></c>'

                xml = payload.decode("utf-8")
                xml = re.sub(r"<dimension\b[^>]*/>", "", xml)
                xml = _CELL_WITH_FORMULA.sub(repl, xml)
                missing = set(values) - used
                if missing:  # pragma: no cover - fixture self-check
                    raise RuntimeError(f"cached values not injected on «{title}»: {sorted(missing)}")
                payload = xml.encode("utf-8")
            dst.writestr(item, payload)
    return out.getvalue()


def make_fixture(path: str | Path) -> Path:
    """Write the synthetic workbook to `path` and return it."""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(build_fixture_bytes())
    return p


if __name__ == "__main__":
    target = make_fixture(sys.argv[1] if len(sys.argv) > 1 else "kch_fixture_backlog.xlsx")
    print(f"written {target}")
