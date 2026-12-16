"""Excel import / export for the KCH tracker (SPEC §8).

PURE functions: no database, no web framework. Only stdlib + openpyxl + zoneinfo.
The few constants shared with ``domain.py`` are duplicated on purpose so this
module stays importable (and testable) on its own.

``parse_workbook(src, tz=...) -> ImportResult``
    Reads the Google-Sheets export of the team tracker (sheets «Бэклог»,
    «⚙ Конфиг», one sheet per person) — or a workbook written by
    ``build_workbook`` — and returns task dicts (SPEC §3 shape), dictionaries,
    human-readable RU warnings and the drift between the person sheets and
    «Бэклог» («Бэклог» is the source of truth; drift is only reported).

``build_workbook(tasks, dicts, today=...) -> bytes``
    Writes «Бэклог» (same columns as the source), one sheet per active person
    with open tasks, «Статистика» and «Справочники». The result is re-importable
    by ``parse_workbook`` (round trip of editable fields and dictionaries).

Reading strategy (the real export has sheets with 80k formatted empty rows and
no ``<dimension>`` tag): workbooks are opened in ``read_only`` mode with
``data_only=False``; a table is scanned cell by cell until ``EMPTY_RUN_LIMIT``
consecutive blank rows, and the rest of the sheet only by a fast regex pass over its
raw XML — rows with values further down are then read as well. Google "DUMMYFUNCTION" formulas carry their cached
value inside the formula text (``=IFERROR(__xludf.DUMMYFUNCTION(...),"cached")``)
and are resolved from it; ``ArrayFormula`` cells are treated as empty. Only if a
data cell holds some other formula is the file opened a second time with
``data_only=True`` to fetch the cached values of exactly those cells.
"""
from __future__ import annotations

import io
import json
import math
import re
import zipfile
import zlib
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, BinaryIO, Callable, Iterable
from zoneinfo import ZoneInfo

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.utils.datetime import from_excel
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.formula import ArrayFormula
from openpyxl.worksheet.hyperlink import Hyperlink

__all__ = [
    "ImportResult", "XlsxImportError", "parse_workbook", "build_workbook", "when_text",
    "BACKLOG_SHEET", "DICTS_SHEET", "STATS_SHEET", "BACKLOG_HEADERS", "PERSON_HEADERS",
    "DRIFT_FIELDS", "EMPTY_RUN_LIMIT", "MAX_UNCOMPRESSED_BYTES", "TASK_NUM_MAX",
]

# ─── constants (duplicated from domain.py on purpose) ────────────────────────

KINDS: tuple[str, ...] = ("status", "type", "priority", "person", "stream")
DICT_FIELD_KIND: dict[str, str] = {
    "status": "status", "type": "type", "priority": "priority", "owner": "person", "stream": "stream",
}
KIND_TITLES: dict[str, str] = {
    "status": "Статусы", "type": "Типы", "priority": "Приоритеты",
    "person": "Исполнители", "stream": "Стримы",
}
FIELD_LABELS: dict[str, str] = {
    "id": "ID", "title": "Задача", "stream": "Стрим", "jira": "Jira", "type": "Тип",
    "status": "Статус", "owner": "Ответственный", "priority": "Приоритет",
    "start_date": "Начало", "end_date": "Конец", "deadline": "Дедлайн", "when": "Когда",
    "depends_on": "Зависит от", "progress": "Прогресс", "comment": "Комментарий",
    "archived": "Архив", "created_date": "Создана", "created_ts": "Создана", "goto": "Перейти",
}
TEXT_FIELDS = ("title", "jira", "depends_on", "progress", "comment")
DATE_FIELDS = ("start_date", "end_date", "deadline")
TEXT_LIMITS: dict[str, int] = {"title": 500, "jira": 500}
DEFAULT_TEXT_LIMIT = 5000
DICT_VALUE_MAX = 200
DRIFT_FIELDS: tuple[str, ...] = (
    "stream", "title", "jira", "type", "status", "priority", "start_date", "end_date",
    "deadline", "depends_on", "progress", "comment", "archived",
)

BACKLOG_SHEET = "Бэклог"
DICTS_SHEET = "Справочники"
STATS_SHEET = "Статистика"
CONFIG_SHEET = "⚙ Конфиг"

BACKLOG_COLUMNS: tuple[tuple[str, str], ...] = (
    ("id", "ID"), ("stream", "Стрим"), ("title", "Задача"), ("jira", "Jira"), ("type", "Тип"),
    ("status", "Статус"), ("owner", "Ответственный"), ("priority", "Приоритет"),
    ("start_date", "Начало"), ("end_date", "Конец"), ("deadline", "Дедлайн"), ("when", "Когда"),
    ("depends_on", "Зависит от"), ("progress", "Прогресс"), ("comment", "Комментарий"),
    ("archived", "Архив"), ("created_date", "Создана"), ("created_ts", "Создана"), ("goto", "Перейти"),
)
PERSON_COLUMNS: tuple[tuple[str, str], ...] = tuple(
    (k, h) for k, h in BACKLOG_COLUMNS if k not in ("owner", "created_date", "created_ts", "goto")
)
BACKLOG_HEADERS: tuple[str, ...] = tuple(h for _, h in BACKLOG_COLUMNS)
PERSON_HEADERS: tuple[str, ...] = tuple(h for _, h in PERSON_COLUMNS)

# header text (normalized) -> field key
_HEADER_KEYS: dict[str, str] = {
    "id": "id", "стрим": "stream", "задача": "title", "jira": "jira", "тип": "type",
    "статус": "status", "ответственный": "owner", "исполнитель": "owner",
    "приоритет": "priority", "начало": "start_date", "конец": "end_date",
    "дедлайн": "deadline", "когда": "when", "зависит от": "depends_on",
    "прогресс": "progress", "комментарий": "comment", "архив": "archived",
    "создана": "created", "перейти": "goto",
}
_COMPUTED_KEYS = frozenset({"when", "goto"})

# «⚙ Конфиг» / «Справочники» blocks
_KIND_BY_TITLE = {v.casefold(): k for k, v in KIND_TITLES.items()}
_FALLBACK_BLOCK_STARTS = {"status": 0, "type": 8, "priority": 16, "person": 24, "stream": 32}  # A, I, Q, Y, AG
_CONFIG_TITLE_ROW, _CONFIG_HEADER_ROW, _CONFIG_FIRST_ROW = 3, 4, 5
_CONFIG_MAX_COL = 80
_EXPORT_BLOCK_HEADERS = ("Значение", "Цвет", "Порядок", "Активен", "Финальный", "Задач", "► список", "Доп.")
_EXPORT_BLOCK_STRIDE = len(_EXPORT_BLOCK_HEADERS) + 1

_CONFIG_SEARCH_ROWS = 10     # block titles / headers are looked for in the first rows of «⚙ Конфиг»

EMPTY_RUN_LIMIT = 2000        # after this many consecutive blank rows the rest of a table is only peeked at
MAX_UNCOMPRESSED_BYTES = 512 * 2**20   # the real export is ~42 MB unpacked
_HEADER_SEARCH_ROWS = 5
TASK_NUM_MAX = 999_999        # larger numbers in imported IDs are typos: such tasks get a new ID
_TASK_ID_MAX_LEN = 16         # longer (zero-padded) IDs are rewritten as T-<num>

_TRUE_STRINGS = frozenset({"true", "истина", "да", "yes", "y", "1", "x", "✓", "✔", "+", "v"})
_FINAL_GUESS = frozenset({"done", "cancelled", "canceled", "готово", "выполнено", "отменено", "отменена"})

# default dictionaries (SPEC §3): order, colors and final flags used when the file has no «⚙ Конфиг»
_DEFAULT_DICTS: dict[str, tuple[tuple[str, str | None, bool], ...]] = {
    "status": (("Backlog", "#E8EAED", False), ("In Progress", "#C9DAF8", False), ("Blocked", "#F4CCCC", False),
               ("Review", "#FFF2CC", False), ("Done", "#D9EAD3", True), ("Cancelled", "#EFEFEF", True)),
    "type": tuple((v, None, False) for v in (
        "Реализация первой версии", "Доработка методологии", "Change", "BugFix", "Исследование", "Стрим",
        "AdHoc", "Расчет эффекта", "Формирование БТ", "Сверка")),
    "priority": tuple((v, None, False) for v in ("1 - Высокий", "2 - Средний", "3 - Низкий")),
    "person": tuple((v, None, False) for v in (
        "Иван", "Аида", "Катя", "Андрей", "Юля", "Артем", "Соня", "Данила", "Даня", "Саша")),
    "stream": (("КЧ МК", "#F9CFE3", False), ("КЧ ММ", "#F4A9A8", False), ("Марафон", "#A4C2F4", False),
               ("Автоматизация AdminPEX", "#FFE599", False), ("Ad-hoc КЧ ММ", "#DEEAF6", False),
               ("Режимы работы", "#FFF2CC", False), ("Прочие задачи", "#D9D2E9", False),
               ("Доступы", "#B7E1CD", False), ("Инфраструктура", "#D0E0E3", False), ("Наем", "#D0E0E3", False),
               ("Планировщик", "#F4A9A8", False), ("Образовательный проекты", "#D0E0E3", False),
               ("КЧ БФ", "#F9CFE3", False)),
}

# sheets that are never personal sheets, even if a person has the same name (derived views of the
# Google tracker and the service sheets of our own export); names with a «⚙»/«▸» prefix too
_NOT_PERSON_SHEETS = frozenset(s.casefold() for s in (
    "Гант", "Неделя", "Канбан", "Дашборд", "Нагрузка", STATS_SHEET, DICTS_SHEET, BACKLOG_SHEET))
_RESERVED_SHEET_KEYS = frozenset({"бэклог", "статистика", "справочники", "конфиг"})

# characters XML 1.0 cannot carry (openpyxl's ILLEGAL_CHARACTERS_RE misses the last three groups)
_XML_ILLEGAL_RE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff￾￿]")
_SHEET_TITLE_JUNK_RE = re.compile("[\x00-\x1f\x7f\ud800-\udfff￾￿]")

_PERSON_TITLE_RE = re.compile(r"^\s*Исполнитель\s*:(.*)$", re.S)
_TASK_ID_RE = re.compile(r"^T-(\d+)$")
_LOOSE_ID_RE = re.compile(r"^[TtТт]\s*[-–—_]?\s*(\d+)$")
_DUMMY_PREFIX_RE = re.compile(r"^=\s*IFERROR\(\s*__xludf\.DUMMYFUNCTION\(", re.I)
_SCALAR_LITERAL_RE = re.compile(r"^(?:[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|TRUE|FALSE)$", re.I)
_HYPERLINK_RE = re.compile(r'^=\s*HYPERLINK\(\s*"((?:[^"]|"")*)"', re.I)
_HEX_RE = re.compile(r"^[0-9A-Fa-f]+$")


class XlsxImportError(ValueError):
    """The workbook cannot be imported at all (not an xlsx, no «Бэклог» sheet, …)."""


@dataclass
class ImportResult:
    tasks: list[dict] = field(default_factory=list)
    dicts: dict[str, list[dict]] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    drift: list[dict] = field(default_factory=list)
    summary: dict = field(default_factory=dict)


# ─── small value helpers ─────────────────────────────────────────────────────

class _Formula:
    """A formula cell whose value is not embedded in the formula text."""
    __slots__ = ("text", "cached", "resolved")

    def __init__(self, text: str) -> None:
        self.text = text
        self.cached: Any = None
        self.resolved = False


def _norm_header(v: Any) -> str:
    if not isinstance(v, str):
        return ""
    return re.sub(r"\s+", " ", v.replace("ё", "е").replace("Ё", "Е")).strip().casefold()


def _plural(n: int, one: str, few: str, many: str) -> str:
    """Russian plural form for n: _plural(3, "задача", "задачи", "задач") → "задачи"."""
    a = abs(int(n)) % 100
    b = a % 10
    if 10 < a < 20:
        return many
    if 1 < b < 5:
        return few
    return one if b == 1 else many


def _in_tasks(n: int) -> str:
    """«в 1 задаче» / «в 3 задачах» / «в 21 задаче» — the prepositional case agrees with the number."""
    return f"в {n} {'задаче' if n % 10 == 1 and n % 100 != 11 else 'задачах'}"


def _fold(v: str) -> str:
    return re.sub(r"\s+", " ", v).strip().casefold()


def _sheet_key(name: str) -> str:
    """Sheet name without decorations: '⚙ Конфиг' -> 'конфиг'."""
    return re.sub(r"^[^\wА-Яа-яЁё]+", "", name).strip().casefold()


_NO_LITERAL = object()


def _dummy_literal(formula: str) -> Any:
    """Cached value of a Google export formula ``=IFERROR(__xludf.DUMMYFUNCTION(...),<literal>)``.

    The literal (string with "" escapes, number, TRUE/FALSE) is the last IFERROR argument; it is
    found by one backward scan (linear time even for crafted formulas). → value or _NO_LITERAL."""
    if not _DUMMY_PREFIX_RE.match(formula):
        return _NO_LITERAL
    body = formula.rstrip()
    if not body.endswith(")"):
        return _NO_LITERAL
    body = body[:-1].rstrip()
    if body.endswith('"'):
        i = len(body) - 2
        while i >= 0:
            if body[i] == '"':
                if i > 0 and body[i - 1] == '"':
                    i -= 2               # escaped quote ("")
                    continue
                break                    # opening quote
            i -= 1
        if i < 0:
            return _NO_LITERAL
        tok, head = body[i:], body[:i]
    else:
        head, _sep, tok = body.rpartition(",")
        tok = tok.strip()
        if not _sep or not _SCALAR_LITERAL_RE.match(tok):
            return _NO_LITERAL
        head += ","
    head = head.rstrip()
    if not head.endswith(","):
        return _NO_LITERAL
    if not head[:-1].rstrip().endswith(")"):
        return _NO_LITERAL
    return _literal(tok)


def _literal(tok: str) -> Any:
    if tok.startswith('"'):
        return tok[1:-1].replace('""', '"')
    up = tok.upper()
    if up == "TRUE":
        return True
    if up == "FALSE":
        return False
    num = float(tok)
    return int(num) if num.is_integer() else num


def _cell_raw(cell: Any) -> Any:
    v = cell.value
    if v is None:
        return None
    if isinstance(v, ArrayFormula):
        return None  # spilled array formula: the value lives in the other cells / is computed
    if getattr(cell, "data_type", None) == "f" and isinstance(v, str):
        lit = _dummy_literal(v)
        return _Formula(v) if lit is _NO_LITERAL else lit
    return v


def _blank(v: Any) -> bool:
    return v is None or v is False or (isinstance(v, str) and not v.strip())


def _fmt_num(v: float) -> str:
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, int):
        return str(v)
    if not math.isfinite(v):
        return ""
    return str(int(v)) if float(v).is_integer() else ("%.15g" % v)


def _to_text(v: Any) -> str | None:
    """Generic cell → stripped text ('' → None). Bools are NOT handled here."""
    if v is None:
        return None
    if isinstance(v, str):
        s = v.replace("\r\n", "\n").replace("\r", "\n").strip()
        return s or None
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        s = _fmt_num(v)
        return s or None
    if isinstance(v, datetime):
        if v.hour == v.minute == v.second == v.microsecond == 0:
            return v.date().isoformat()
        return v.strftime("%Y-%m-%d %H:%M")
    if isinstance(v, date):
        return v.isoformat()
    s = str(v).strip()
    return s or None


def _to_bool(v: Any) -> bool:
    if isinstance(v, bool):
        return v
    if v is None:
        return False
    if isinstance(v, (int, float)):
        return v != 0
    if isinstance(v, str):
        return v.strip().casefold() in _TRUE_STRINGS
    return False


def _to_bool_or_none(v: Any) -> bool | None:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    return _to_bool(v)


def _to_number(v: Any) -> float | None:
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, str):
        try:
            f = float(v.strip().replace(",", ".").replace(" ", "").replace(" ", ""))
        except ValueError:
            return None
        return f if math.isfinite(f) else None
    return None


def _num_out(x: float) -> int | float:
    return int(x) if float(x).is_integer() else float(x)


def _norm_color(v: Any) -> tuple[str | None, bool]:
    """→ ('#RRGGBB' | None, ok). ok=False means a non-empty unparseable value."""
    s = _to_text(v)
    if s is None:
        return None, True
    h = s.lstrip("#").strip()
    if not _HEX_RE.match(h):
        return None, False
    if len(h) == 8:          # ARGB (openpyxl / Excel style)
        h = h[2:]
    elif len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6:
        return None, False
    return "#" + h.upper(), True


_DATE_PATTERNS = (
    (re.compile(r"^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$"), ("y", "m", "d")),
    (re.compile(r"^(\d{4})[./](\d{1,2})[./](\d{1,2})(?:\s.*)?$"), ("y", "m", "d")),
    (re.compile(r"^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s.*)?$"), ("d", "m", "y")),
    (re.compile(r"^(\d{1,2})\.(\d{1,2})\.(\d{2})$"), ("d", "m", "yy")),
    (re.compile(r"^(\d{1,2})/(\d{1,2})/(\d{4})(?:\s.*)?$"), ("d", "m", "y")),
)
# date + optional time in the non-ISO spellings above (ISO goes through datetime.fromisoformat)
_TS_RE = re.compile(r"^(\d{1,4})[./](\d{1,2})[./](\d{1,4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,6}))?)?)?$")
_SERIAL_RE = re.compile(r"^\d{5}(?:[.,]\d+)?$")
_EXCEL_MIN_DATE = date(1900, 3, 1)   # earlier dates have no unambiguous serial (Excel's 1900 leap-year bug)


def _serial_to_datetime(v: float) -> datetime | None:
    # plausible spreadsheet dates only: 1954-10-13 … 2119-01-28
    if not (20000 <= v <= 80000):
        return None
    try:
        dt = from_excel(v)
    except (OverflowError, ValueError):
        return None
    return dt if isinstance(dt, datetime) else None


def _parse_date(v: Any) -> tuple[str | None, bool]:
    """Cell → ('YYYY-MM-DD' | None, ok). ok=False: non-empty value that is not a date."""
    if v is None or v is False or (isinstance(v, str) and not v.strip()):
        return None, True
    if v is True:
        return None, False
    if isinstance(v, datetime):
        return v.date().isoformat(), True
    if isinstance(v, date):
        return v.isoformat(), True
    if isinstance(v, (int, float)):
        dt = _serial_to_datetime(float(v))
        return (dt.date().isoformat(), True) if dt else (None, False)
    if isinstance(v, str):
        s = v.strip()
        for rx, order in _DATE_PATTERNS:
            m = rx.match(s)
            if not m:
                continue
            parts = dict(zip(order, (int(g) for g in m.groups())))
            year = parts.get("y") if "y" in parts else 2000 + parts["yy"]
            try:
                return date(year, parts["m"], parts["d"]).isoformat(), True
            except ValueError:
                return None, False
        if _SERIAL_RE.match(s):          # a serial number stored as text («46237»)
            dt = _serial_to_datetime(float(s.replace(",", ".")))
            if dt:
                return dt.date().isoformat(), True
        return None, False
    return None, False


def _parse_ts(v: Any, zi: ZoneInfo) -> datetime | None:
    """Cell → aware UTC datetime. Naive values are interpreted in `zi`. None: empty or unreadable."""
    dt: datetime | None = None
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, datetime):
        dt = v
    elif isinstance(v, date):
        dt = datetime(v.year, v.month, v.day)
    elif isinstance(v, (int, float)):
        dt = _serial_to_datetime(float(v))
    elif isinstance(v, str):
        s = v.strip()
        if not s:
            return None
        try:
            dt = datetime.fromisoformat(s[:-1] + "+00:00" if s.endswith("Z") else s)
        except ValueError:
            dt = _ts_from_text(s)
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=zi)
    try:
        return dt.astimezone(timezone.utc)
    except (OverflowError, ValueError):   # year 1 / 9999 shifted out of range by the offset
        return None


def _ts_from_text(s: str) -> datetime | None:
    """'dd.mm.yyyy[ hh:mm[:ss[.fff]]]', 'yyyy/mm/dd …', 'dd/mm/yyyy …' or a serial as text."""
    m = _TS_RE.match(s)
    if m:
        a, mo, b, hh, mi, ss, frac = m.groups()
        if len(a) == 4:
            y, d_ = int(a), int(b)
        elif len(b) in (2, 4):
            y, d_ = int(b) + (2000 if len(b) == 2 else 0), int(a)
        else:
            return None
        try:
            return datetime(y, int(mo), d_, int(hh or 0), int(mi or 0), int(ss or 0),
                            int((frac or "0").ljust(6, "0")))
        except ValueError:
            return None
    if _SERIAL_RE.match(s):
        return _serial_to_datetime(float(s.replace(",", ".")))
    return None


def _iso_utc(dt: datetime) -> str:
    dt = dt.astimezone(timezone.utc)
    dt = dt.replace(microsecond=0) + timedelta(milliseconds=round(dt.microsecond / 1000))
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def _zone(tz: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz)
    except Exception as e:  # ZoneInfoNotFoundError is a KeyError
        raise ValueError(f"Неизвестный часовой пояс: {tz!r}") from e


def _parse_id(raw: Any) -> tuple[str | None, int | None, str]:
    """→ (id, num, how). how: "" (no ID), "ok" (verbatim), "normalized" (rewritten as T-<num>),
    "bad" (present but unusable), "big" (number above TASK_NUM_MAX). id/num are None unless ok/normalized."""
    if raw is None or isinstance(raw, bool):
        return None, None, ""
    if isinstance(raw, (int, float)):
        if not math.isfinite(raw) or (isinstance(raw, float) and not raw.is_integer()) or raw < 0:
            return None, None, "bad"
        if raw > TASK_NUM_MAX:
            return None, None, "big"
        return f"T-{int(raw)}", int(raw), "normalized"
    s = _to_text(raw)
    if s is None:
        return None, None, ""
    m = _TASK_ID_RE.match(s) or _LOOSE_ID_RE.match(s) or (re.match(r"^(\d+)$", s) if s.isascii() else None)
    if not m:
        return None, None, "bad"
    digits = m.group(1).lstrip("0") or "0"
    if len(digits) > len(str(TASK_NUM_MAX)) or int(digits) > TASK_NUM_MAX:
        return None, None, "big"
    num = int(digits)
    if m.re is _TASK_ID_RE and len(s) <= _TASK_ID_MAX_LEN:
        return s, num, "ok"
    return f"T-{num}", num, "normalized"


def _quote(s: Any, n: int = 60) -> str:
    s = "" if s is None else str(s)
    s = s.replace("\n", " ")
    return s if len(s) <= n else s[: n - 1] + "…"


# ─── workbook access ─────────────────────────────────────────────────────────

def _make_opener(src: str | Path | bytes | bytearray | memoryview | BinaryIO) -> Callable[[bool], Any]:
    if isinstance(src, (bytes, bytearray, memoryview)):
        data: bytes | None = bytes(src)
        path = None
    elif isinstance(src, (str, Path)):
        data, path = None, Path(src)
    elif hasattr(src, "read"):
        data, path = src.read(), None
        if isinstance(data, str):
            raise XlsxImportError("Ожидается двоичный файл .xlsx, получен текст")
    else:
        raise TypeError(f"Неподдерживаемый источник: {type(src).__name__}")

    # zip-bomb guard: declared sizes come from the central directory, and zipfile refuses
    # to inflate an entry beyond its declared size, so this bounds the work openpyxl does.
    try:
        with zipfile.ZipFile(io.BytesIO(data) if data is not None else str(path)) as z:
            total = sum(i.file_size for i in z.infolist())
    except zipfile.BadZipFile as e:
        raise XlsxImportError(f"Файл не похож на книгу Excel (.xlsx): {e}") from e
    if total > MAX_UNCOMPRESSED_BYTES:
        raise XlsxImportError(f"Книга слишком большая после распаковки: {total // 2**20} МБ "
                              f"(предел {MAX_UNCOMPRESSED_BYTES // 2**20} МБ)")

    def open_wb(data_only: bool) -> Any:
        target: Any = io.BytesIO(data) if data is not None else str(path)
        try:
            return openpyxl.load_workbook(target, read_only=True, data_only=data_only, keep_links=False)
        except FileNotFoundError:
            raise
        except Exception as e:  # BadZipFile, InvalidFileException, KeyError on broken parts…
            raise XlsxImportError(f"Файл не похож на книгу Excel (.xlsx): {e}") from e

    return open_wb


class _Table:
    """A scanned table: header map + data rows (raw values with markers)."""

    def __init__(self, sheet: str, header_row: int, cols: dict[str, int], rows: list[tuple[int, list[Any]]],
                 relevant: set[int]) -> None:
        self.sheet = sheet
        self.header_row = header_row
        self.cols = cols
        self.rows = rows
        self.relevant = relevant

    def get(self, vals: list[Any], key: str) -> Any:
        j = self.cols.get(key)
        if j is None or j >= len(vals):
            return None
        return vals[j]


def _scan(ws: Any, *, min_row: int, max_col: int, key_cols: Iterable[int] | None,
          warn: Callable[[str], None] | None = None) -> list[tuple[int, list[Any]]]:
    """Non-blank rows from `min_row` (blankness judged on key_cols; None = all columns < max_col).

    Google keeps tens of thousands of formatted empty rows, so the cell-by-cell scan stops after
    EMPTY_RUN_LIMIT consecutive blank rows. The rest of the sheet is then checked by a fast pass over
    the raw sheet XML (_peek_rows); if it holds values further down, exactly those rows are read too."""
    keys = sorted(set(key_cols)) if key_cols is not None else list(range(max_col))

    def row_vals(cells: Any) -> list[Any]:
        vals = [_cell_raw(c) for c in cells]
        if len(vals) < max_col:
            vals.extend([None] * (max_col - len(vals)))
        return vals

    def blank(vals: list[Any]) -> bool:
        return all(_blank(vals[i]) for i in keys if i < len(vals))

    limit = EMPTY_RUN_LIMIT
    out: list[tuple[int, list[Any]]] = []
    run = 0
    r = min_row - 1
    stopped = False
    for cells in ws.iter_rows(min_row=min_row, max_col=max_col):
        r += 1
        vals = row_vals(cells)
        if blank(vals):
            run += 1
            if run >= limit:
                stopped = True
                break
            continue
        run = 0
        out.append((r, vals))
    if not stopped:
        return out
    span = _peek_rows(ws, r, keys)
    if span is None:
        return out
    first, last = span
    found: list[tuple[int, list[Any]]] = []
    rr = first - 1
    for cells in ws.iter_rows(min_row=first, max_row=last, max_col=max_col):
        rr += 1
        vals = row_vals(cells)
        if not blank(vals):
            found.append((rr, vals))
    if found:
        out.extend(found)
        if warn:
            a, b = found[0][0], found[-1][0]
            rows_txt = f"строка {a} отделена" if a == b else f"строки {a}–{b} отделены"
            warn(f"«{ws.title}»: {rows_txt} от остальной таблицы более чем {limit} пустыми строками — "
                 "данные прочитаны, проверьте, не случайные ли это строки")
    return out


_PEEK_CHUNK = 4 << 20
_RAW_T_RE = re.compile(rb'\bt="([A-Za-z]+)"')
_RAW_V_RE = re.compile(rb"<(?:\w+:)?v>(.*?)</(?:\w+:)?v>", re.S)
_RAW_F_RE = re.compile(rb"<(?:\w+:)?f\b([^>]*)")
_RAW_TAG_RE = re.compile(rb"<[^>]*>")


def _peek_rows(ws: Any, after: int, cols: list[int]) -> tuple[int, int] | None:
    """(first, last) row below `after` whose raw XML may hold a value in one of `cols` (0-based).

    A regex pass over the sheet part — several times faster than openpyxl's cell parser. It is
    conservative (a row it reports may still turn out blank; the caller re-reads those rows with
    openpyxl) and relies on the «r» attribute of <c>, which Excel, Google and openpyxl always write."""
    get_source = getattr(ws, "_get_source", None)   # read-only worksheets only
    if get_source is None or not cols:
        return None
    letters = b"|".join(sorted({get_column_letter(j + 1).encode() for j in cols}))
    shared = getattr(ws, "_shared_strings", None)
    cell_re = None
    first = last = None
    with get_source() as src:
        buf = b""
        while True:
            chunk = src.read(_PEEK_CHUNK)
            buf += chunk
            if cell_re is None:
                # a literal start («<c r="») lets the regex engine search fast; keep the part's ns prefix
                ns = re.search(rb"<(\w+:)?sheetData\b", buf)
                if ns is None and chunk:
                    continue
                p = re.escape(ns.group(1)) if ns is not None and ns.group(1) else b""
                cell_re = re.compile(b"<" + p + rb'c r="(?:' + letters + rb')(\d+)"([^>/]*)>(.*?)</' + p + b"c>",
                                     re.S)
            if chunk:
                cut = buf.rfind(b"</row>")
                if cut < 0:
                    continue
                cut += len(b"</row>")
            else:
                cut = len(buf)
            part, buf = buf[:cut], buf[cut:]
            for m in cell_re.finditer(part):
                row = int(m.group(1))
                if row <= after or (first is not None and first <= row <= last):
                    continue
                if _raw_cell_blank(m.group(2), m.group(3), shared):
                    continue
                first = row if first is None else min(first, row)
                last = row if last is None else max(last, row)
            if not chunk:
                break
    return None if first is None else (first, last)


def _raw_cell_blank(attrs: bytes, inner: bytes, shared: Any) -> bool:
    f = _RAW_F_RE.search(inner)
    if f:
        return b'array' in f.group(1)    # ArrayFormula anchors are empty for us; other formulas count
    tm = _RAW_T_RE.search(attrs)
    t = tm.group(1) if tm else b"n"
    if t == b"inlineStr":
        return not _RAW_TAG_RE.sub(b"", inner).strip()
    vm = _RAW_V_RE.search(inner)
    v = vm.group(1).strip() if vm else b""
    if not v:
        return True
    if t == b"b":
        return v == b"0"
    if t == b"s" and shared is not None:
        try:
            return not str(shared[int(v)]).strip()
        except (ValueError, IndexError, TypeError):
            return False
    return False


def _head_rows(ws: Any, n: int) -> list[list[Any]]:
    rows = []
    for cells in ws.iter_rows(min_row=1, max_row=n):
        rows.append([_cell_raw(c) for c in cells])
    return rows


def _find_header(head: list[list[Any]], required: Iterable[str]) -> tuple[int, dict[str, list[int]]] | None:
    req = set(required)
    for i, row in enumerate(head, start=1):
        found: dict[str, list[int]] = {}
        for j, v in enumerate(row):
            key = _HEADER_KEYS.get(_norm_header(v))
            if key:
                found.setdefault(key, []).append(j)
        if req <= set(found):
            return i, found
    return None


def _read_table(ws: Any, required: Iterable[str], warn: Callable[[str], None], *,
                dup_warn: bool = True) -> _Table | None:
    head = _head_rows(ws, _HEADER_SEARCH_ROWS)
    hit = _find_header(head, required)
    if hit is None:
        return None
    header_row, found = hit
    cols: dict[str, int] = {}
    for key, idxs in found.items():
        if key == "created":
            cols["created_date"] = idxs[0]
            if len(idxs) > 1:
                cols["created_ts"] = idxs[1]
            continue
        cols[key] = idxs[0]
        if len(idxs) > 1 and dup_warn and key not in _COMPUTED_KEYS:
            warn(f"«{ws.title}»: столбец «{FIELD_LABELS.get(key, key)}» встречается {len(idxs)} раза — "
                 f"использован первый ({get_column_letter(idxs[0] + 1)})")
    relevant = {j for k, j in cols.items() if k not in _COMPUTED_KEYS}
    max_col = max(cols.values()) + 1
    rows = _scan(ws, min_row=header_row + 1, max_col=max_col, key_cols=relevant, warn=warn)
    return _Table(ws.title, header_row, cols, rows, relevant)


def _fill_formula_cache(open_wb: Callable[[bool], Any], tables: list[tuple[str, list[tuple[int, list[Any]]], set[int]]]) -> None:
    """Second pass (data_only=True) only for formula cells without an embedded value."""
    need: dict[str, dict[int, list[tuple[int, _Formula]]]] = {}
    for sheet, rows, relevant in tables:
        for r, vals in rows:
            for j in relevant:
                if j < len(vals) and isinstance(vals[j], _Formula):
                    need.setdefault(sheet, {}).setdefault(r, []).append((j, vals[j]))
    if not need:
        return
    wb = open_wb(True)
    try:
        for sheet, by_row in need.items():
            ws = wb[sheet]
            lo, hi = min(by_row), max(by_row)
            max_col = max(j for cells in by_row.values() for j, _ in cells) + 1
            r = lo - 1
            for vals in ws.iter_rows(min_row=lo, max_row=hi, max_col=max_col, values_only=True):
                r += 1
                for j, mk in by_row.get(r, ()):
                    mk.cached = vals[j] if j < len(vals) else None
                    mk.resolved = True
    finally:
        wb.close()


# ─── dictionaries («⚙ Конфиг» / «Справочники») ───────────────────────────────

@dataclass
class _Block:
    kind: str
    items: list[dict]
    listed: list[str]


_CONFIG_ROLES = {
    "значение": "value", "цвет": "color", "порядок": "order", "активен": "active",
    "финальный": "final", "доп.": "extra", "доп": "extra", "extra": "extra",
}


@dataclass
class _ConfigLayout:
    first_row: int                        # first data row
    kinds: dict[str, dict[str, int]]      # kind → {role: column index}


def _config_layout(sheet: str, rows: list[tuple[int, list[Any]]], warn: Callable[[str], None]) -> _ConfigLayout:
    """Where the blocks of «⚙ Конфиг» / «Справочники» are. Normally the block titles («Статусы»,
    «Типы», …) are in row 3 and the headers («Значение», «Цвет», …) in row 4, but rows may have been
    inserted above: the title row is searched in the first _CONFIG_SEARCH_ROWS rows, the header row
    right below it. Without titles, every «Значение» header starts a block (standard kind order)."""
    by_r = dict(rows)

    def is_header_row(r: int) -> bool:
        return any(_norm_header(v) == "значение" for v in by_r.get(r, ()))

    title_r, starts = None, {}
    for r in range(1, _CONFIG_SEARCH_ROWS + 1):
        found: dict[str, int] = {}
        for j, v in enumerate(by_r.get(r, ())):
            kind = _KIND_BY_TITLE.get(_norm_header(v))
            if kind and kind not in found:
                found[kind] = j
        if len(found) > len(starts):
            title_r, starts = r, found
    if title_r is not None:
        header_r = next((r for r in (title_r + 1, title_r + 2) if is_header_row(r)), title_r + 1)
    else:
        header_r = next((r for r in range(1, _CONFIG_SEARCH_ROWS + 1) if is_header_row(r)), None)
        if header_r is not None:
            value_cols = [j for j, v in enumerate(by_r[header_r]) if _norm_header(v) == "значение"]
            starts = dict(zip(KINDS, value_cols))
            warn(f"«{sheet}»: не найдены заголовки блоков («Статусы», «Типы», …) — блоки определены по "
                 f"столбцам «Значение» строки {header_r} в порядке: "
                 + ", ".join(KIND_TITLES[k] for k in starts))
        else:
            header_r = _CONFIG_HEADER_ROW
            starts = dict(_FALLBACK_BLOCK_STARTS)
            warn(f"«{sheet}»: не найдены заголовки блоков и столбцы «Значение» — "
                 f"использованы стандартные позиции столбцов A, I, Q, Y, AG (данные со строки {header_r + 1})")
    header_row = by_r.get(header_r, [])
    order = sorted(starts.items(), key=lambda kv: kv[1])
    kinds: dict[str, dict[str, int]] = {}
    for idx, (kind, start) in enumerate(order):
        end = order[idx + 1][1] if idx + 1 < len(order) else start + _EXPORT_BLOCK_STRIDE
        roles: dict[str, int] = {}
        for j in range(start, min(end, len(header_row))):
            h = _norm_header(header_row[j])
            role = _CONFIG_ROLES.get(h) or ("list" if "список" in h else None)
            if role and role not in roles:
                roles[role] = j
        roles.setdefault("value", start)
        kinds[kind] = roles
    return _ConfigLayout(header_r + 1, kinds)


def _config_blocks(sheet: str, rows: list[tuple[int, list[Any]]], layout: _ConfigLayout,
                   warn: Callable[[str], None]) -> dict[str, _Block]:
    blocks: dict[str, _Block] = {}
    for kind, roles in layout.kinds.items():
        title = KIND_TITLES[kind]

        def cell(vals: list[Any], role: str, r: int) -> Any:
            j = roles.get(role)
            if j is None or j >= len(vals):
                return None
            return _unwrap(vals[j], role, f"«{sheet}», строка {r}", None)

        items: list[dict] = []
        seen: set[str] = set()
        listed: list[str] = []
        pending_order: list[dict] = []
        for r, vals in rows:
            if r < layout.first_row:
                continue
            lv = _to_text(cell(vals, "list", r))
            if lv is not None:
                lv = lv[:DICT_VALUE_MAX]
                if lv not in listed:
                    listed.append(lv)
            value = _to_text(cell(vals, "value", r))
            if value is None:
                continue
            if len(value) > DICT_VALUE_MAX:
                warn(f"Справочник «{title}», строка {r}: значение длиннее {DICT_VALUE_MAX} символов — обрезано")
                value = value[:DICT_VALUE_MAX]
            if value in seen:
                warn(f"Справочник «{title}», строка {r}: значение «{value}» повторяется — использована первая строка")
                continue
            seen.add(value)
            raw_color = cell(vals, "color", r)
            color, ok = _norm_color(raw_color)
            if not ok:
                warn(f"Справочник «{title}», строка {r}: цвет «{_quote(raw_color, 20)}» у «{value}» "
                     "не распознан (нужен #RRGGBB) — цвет не задан")
            order_v = _to_number(cell(vals, "order", r))
            active = _to_bool_or_none(cell(vals, "active", r))
            final = _to_bool_or_none(cell(vals, "final", r))
            extra: dict = {}
            raw_extra = _to_text(cell(vals, "extra", r))
            if raw_extra:
                try:
                    parsed = json.loads(raw_extra)
                    if not isinstance(parsed, dict):
                        raise ValueError
                    extra = parsed
                except ValueError:
                    warn(f"Справочник «{title}», строка {r}: «Доп.» у «{value}» не является JSON-объектом — пропущено")
            if kind != "status":
                is_final = False
            elif "final" in roles:
                is_final = bool(final)
            else:
                is_final = _fold(value) in _FINAL_GUESS
            item = {"kind": kind, "value": value, "color": color, "sort_order": order_v,
                    "active": True if active is None else active, "final": is_final, "extra": extra}
            items.append(item)
            if order_v is None:
                pending_order.append(item)
        # values without «Порядок» go after all explicitly ordered ones (the sheet sorts them as 1000)
        top = max((it["sort_order"] for it in items if it["sort_order"] is not None), default=0.0)
        for it in pending_order:
            top += 1
            it["sort_order"] = top
        blocks[kind] = _Block(kind, items, listed)
    return blocks


def _config_texts(rows: list[tuple[int, list[Any]]], roles: dict[str, int], first_row: int) -> set[str]:
    """Plain (non-formula) texts of the «Значение» and «► список» columns — used before the
    formula pass, only to recognise person sheets by name."""
    out: set[str] = set()
    for r, vals in rows:
        if r < first_row:
            continue
        for role in ("value", "list"):
            j = roles.get(role)
            if j is not None and j < len(vals) and isinstance(vals[j], str) and vals[j].strip():
                out.add(vals[j].strip())
    return out


class _DictIndex:
    """Known dictionary values + case/whitespace-insensitive canonicalization."""

    def __init__(self, blocks: dict[str, _Block]) -> None:
        self.exact: dict[str, set[str]] = {k: set() for k in KINDS}
        self.folded: dict[str, dict[str, str]] = {k: {} for k in KINDS}
        for kind, blk in blocks.items():
            for v in [it["value"] for it in blk.items] + blk.listed:
                self.exact[kind].add(v)
                self.folded[kind].setdefault(_fold(v), v)

    def canon(self, kind: str, v: str) -> str:
        if v in self.exact[kind]:
            return v
        return self.folded[kind].get(_fold(v), v)


# ─── parsing: backlog rows → tasks ───────────────────────────────────────────

def _unwrap(v: Any, key: str, where: str, warn: Callable[[str], None] | None) -> Any:
    if not isinstance(v, _Formula):
        return v
    if key == "jira":
        m = _HYPERLINK_RE.match(v.text)
        if m:
            return m.group(1).replace('""', '"')
    if v.resolved and v.cached is not None:
        return v.cached
    if warn:
        warn(f"{where}: в «{FIELD_LABELS.get(key, key)}» формула без сохранённого значения "
             f"({_quote(v.text, 50)}) — поле оставлено пустым")
    return None


def _norm_fields(table: _Table, vals: list[Any], where: str, dindex: _DictIndex,
                 warn: Callable[[str], None] | None, canon_log: Counter | None) -> dict[str, Any]:
    """Normalize the editable columns of one row (backlog or person sheet) identically."""
    out: dict[str, Any] = {}
    for key in ("title", "stream", "jira", "type", "status", "owner", "priority", "start_date",
                "end_date", "deadline", "depends_on", "progress", "comment", "archived"):
        if key not in table.cols:
            out[key] = False if key == "archived" else None
            continue
        raw = _unwrap(table.get(vals, key), key, where, warn)
        label = FIELD_LABELS[key]
        if key == "archived":
            out[key] = _to_bool(raw)
        elif key in DATE_FIELDS:
            val, ok = _parse_date(raw)
            if not ok and warn:
                warn(f"{where}: не удалось распознать дату «{_quote(raw, 30)}» в «{label}» — поле оставлено пустым")
            out[key] = val
        else:
            if isinstance(raw, bool):
                if raw and warn:
                    warn(f"{where}: в «{label}» стоит флажок TRUE вместо текста — значение пропущено")
                out[key] = None
                continue
            txt = _to_text(raw)
            if key in DICT_FIELD_KIND:
                if txt is not None:
                    if len(txt) > DICT_VALUE_MAX:
                        txt = txt[:DICT_VALUE_MAX]
                    kind = DICT_FIELD_KIND[key]
                    c = dindex.canon(kind, txt)
                    if c != txt and canon_log is not None:
                        canon_log[(kind, txt, c)] += 1
                    txt = c
            else:
                limit = TEXT_LIMITS.get(key, DEFAULT_TEXT_LIMIT)
                if txt is not None and len(txt) > limit:
                    if warn:
                        warn(f"{where}: «{label}» длиннее {limit} символов — обрезано")
                    txt = txt[:limit]
            out[key] = txt
    return out


def _row_has_content(norm: dict[str, Any]) -> list[str]:
    """Labels of user-entered fields present in a row (excluding auto columns)."""
    present = []
    for key in ("stream", "jira", "type", "status", "owner", "priority", "start_date", "end_date",
                "deadline", "depends_on", "progress", "comment"):
        if norm.get(key) is not None:
            present.append(FIELD_LABELS[key])
    if norm.get("archived"):
        present.append(FIELD_LABELS["archived"])
    return present


# ─── public: parse ───────────────────────────────────────────────────────────

@dataclass
class _Book:
    """What the reading phase found in the workbook."""
    backlog: _Table
    config_name: str | None
    config_rows: list[tuple[int, list[Any]]]
    layout: _ConfigLayout | None
    person_tables: list[tuple[str, _Table]]
    ignored: list[str]


# errors of a damaged file that openpyxl / zipfile raise while streaming sheet XML
_CORRUPT_ERRORS = (SyntaxError, zipfile.BadZipFile, zlib.error, EOFError, KeyError, IndexError, ValueError,
                   OverflowError)


def _person_marker(ws: Any) -> str | None:
    """Person named by an «Исполнитель: X» cell in row 1 (Google person sheets and our export)."""
    for v in (_head_rows(ws, 1) or [[]])[0]:
        m = _PERSON_TITLE_RE.match(v) if isinstance(v, str) else None
        if m and m.group(1).strip():
            return m.group(1).strip()
    return None


def _may_be_person_sheet(name: str) -> bool:
    n = name.strip()
    return n.casefold() not in _NOT_PERSON_SHEETS and _sheet_key(n) == n.casefold()   # no «⚙»/«▸» prefix


def _read_book(open_wb: Callable[[bool], Any], warn: Callable[[str], None]) -> _Book:
    wb = open_wb(False)
    try:
        names = list(wb.sheetnames)
        grid = {ws.title: ws for ws in wb.worksheets}     # chart sheets have no cells
        markers = {n: p for n, ws in grid.items() if (p := _person_marker(ws)) is not None}
        # ── locate sheets
        backlog_name = next((n for n in grid if n.strip().casefold() == BACKLOG_SHEET.casefold()), None)
        backlog: _Table | None = None
        if backlog_name is not None:
            backlog = _read_table(grid[backlog_name], ("id", "title"), warn)
        else:
            scored = [(_backlog_score(ws), -i, n) for i, (n, ws) in enumerate(grid.items())]
            best = max(scored, default=(0, 0, None))
            if best[0] > 0:
                backlog_name = best[2]
                backlog = _read_table(grid[backlog_name], ("id", "title", "owner"), warn)
                warn(f"Лист «{BACKLOG_SHEET}» не найден — задачи прочитаны с листа «{backlog_name}»")
        if backlog is None:
            raise XlsxImportError(f"Не найден лист «{BACKLOG_SHEET}» с заголовками «ID» и «Задача»")

        def config_candidate(key: str) -> str | None:
            return next((n for n in grid if n != backlog_name and n not in markers and _sheet_key(n) == key), None)

        config_name = config_candidate("конфиг") or config_candidate(DICTS_SHEET.casefold())
        config_rows: list[tuple[int, list[Any]]] = []
        layout: _ConfigLayout | None = None
        if config_name is not None:
            config_rows = _scan(grid[config_name], min_row=1, max_col=_CONFIG_MAX_COL, key_cols=None, warn=warn)
            layout = _config_layout(config_name, config_rows, warn)
        else:
            warn(f"Лист «{CONFIG_SHEET}» не найден — справочники собраны из значений задач "
                 "(цвета и порядок — по умолчанию)")

        # ── person sheets: an «Исполнитель: X» cell in row 1 first, else the sheet name of a known person
        person_names: set[str] = set()
        if layout is not None and "person" in layout.kinds:
            person_names |= _config_texts(config_rows, layout.kinds["person"], layout.first_row)
        for _, vals in backlog.rows:
            o = backlog.get(vals, "owner")
            if isinstance(o, str) and o.strip():
                person_names.add(o.strip())
        person_tables: list[tuple[str, _Table]] = []
        ignored: list[str] = []
        for n in names:
            if n in (backlog_name, config_name):
                continue
            ws = grid.get(n)
            person = markers.get(n)
            if person is None and ws is not None and n.strip() in person_names and _may_be_person_sheet(n):
                person = n.strip()
            if person is None or ws is None:
                ignored.append(n)
                continue
            t = _read_table(ws, ("id", "title"), warn, dup_warn=False)
            if t is None:
                warn(f"Лист «{n}» похож на личный лист «{person}», но в нём нет заголовков «ID» и «Задача» — пропущен")
                ignored.append(n)
                continue
            person_tables.append((person, t))

        # ── formulas without embedded values → one data_only pass for exactly those cells
        tables = [(backlog.sheet, backlog.rows, backlog.relevant)]
        if config_name is not None and layout is not None:
            tables.append((config_name, config_rows, {j for roles in layout.kinds.values() for j in roles.values()}))
        tables += [(t.sheet, t.rows, t.relevant) for _, t in person_tables]
        _fill_formula_cache(open_wb, tables)
    finally:
        wb.close()
    return _Book(backlog, config_name, config_rows, layout, person_tables, ignored)


def parse_workbook(src: str | Path | bytes | BinaryIO, *, tz: str = "Europe/Moscow") -> ImportResult:
    """Parse the Google-Sheets export (or a ``build_workbook`` file). See module docstring."""
    zi = _zone(tz)
    warnings: list[str] = []
    warn = warnings.append
    open_wb = _make_opener(src)
    try:
        book = _read_book(open_wb, warn)
    except XlsxImportError:
        raise
    except _CORRUPT_ERRORS as e:
        raise XlsxImportError(f"Файл Excel повреждён — не удалось прочитать содержимое листов: "
                              f"{_quote(f'{type(e).__name__}: {e}', 200)}") from e
    backlog, config_name, config_rows = book.backlog, book.config_name, book.config_rows
    person_tables, ignored = book.person_tables, book.ignored

    if config_name is not None and book.layout is not None:
        blocks = _config_blocks(config_name, config_rows, book.layout, warn)
        dindex = _DictIndex(blocks)
    else:
        blocks = {}
        dindex = _DictIndex(_default_blocks())      # canonicalize «done» → «Done» etc. against the defaults
    missing_cols = [FIELD_LABELS[k] for k in ("stream", "type", "status", "owner", "priority", "start_date",
                                               "end_date", "deadline", "archived")
                    if k not in backlog.cols]
    if missing_cols:
        warn(f"«{backlog.sheet}»: нет столбцов {', '.join('«' + c + '»' for c in missing_cols)} — поля оставлены пустыми")

    # ── backlog rows → tasks
    # pass 1 (silent): which rows are tasks, and the largest explicit number
    canon_log: Counter = Counter()
    parsed: list[dict] = []
    max_num = 0
    for r, vals in backlog.rows:
        where = f"«{backlog.sheet}», строка {r}"
        norm = _norm_fields(backlog, vals, where, dindex, None, None)
        raw_id = _unwrap(backlog.get(vals, "id"), "id", where, None)
        tid, num, how = _parse_id(raw_id)
        if norm["title"] is not None and num is not None:
            max_num = max(max_num, num)
        parsed.append({"row": r, "raw_id": raw_id, "id": tid, "num": num, "how": how,
                       "norm": norm, "vals": vals})

    # pass 2 (in row order, with warnings): skip / assign ids / build task dicts
    tasks: list[dict] = []
    first_by_num: dict[int, dict] = {}
    occurrences: dict[int, list[dict]] = {}   # original num → tasks created from rows with that num
    next_num = max_num + 1
    duplicates = assigned = skipped_rows = blank_rows = 0
    rank = 0
    for p in parsed:
        r, norm = p["row"], p["norm"]
        where = f"«{backlog.sheet}», строка {r}"
        tid, num = p["id"], p["num"]
        title = norm["title"]
        if title is None:
            content = _row_has_content(norm)
            raw_id_txt = _to_text(p["raw_id"]) if not isinstance(p["raw_id"], bool) else None
            if raw_id_txt:
                content = ["ID " + raw_id_txt] + content
            if content:
                skipped_rows += 1
                warn(f"{where}: есть данные ({', '.join(content)}), но нет названия задачи — строка пропущена")
            else:
                blank_rows += 1
            continue
        rank += 1
        if tid is None:
            new_id = f"T-{next_num}"
            if p["how"] == "big":
                warn(f"{where}: в ID «{_quote(p['raw_id'], 30)}» у задачи «{_quote(title)}» слишком большой номер "
                     f"(больше {TASK_NUM_MAX}) — присвоен {new_id}")
            elif p["how"] == "bad":
                warn(f"{where}: ID «{_quote(p['raw_id'], 20)}» не распознан у задачи «{_quote(title)}» — присвоен {new_id}")
            else:
                warn(f"{where}: у задачи «{_quote(title)}» нет ID — присвоен {new_id}")
            tid, num = new_id, next_num
            next_num += 1
            assigned += 1
            orig_num = None
        elif num in first_by_num:
            first = first_by_num[num]
            new_id = f"T-{next_num}"
            warn(f"{where}: дубликат ID {p['id']} — уже есть в строке {first['_row']} («{_quote(first['title'])}»); "
                 f"задаче «{_quote(title)}» присвоен новый ID {new_id}")
            orig_num = num
            tid, num = new_id, next_num
            next_num += 1
            duplicates += 1
        else:
            if p["how"] == "normalized":
                warn(f"{where}: ID «{_quote(p['raw_id'], 20)}» записан нестандартно — прочитан как {tid}")
            orig_num = num
        # field-level warnings (bad dates, TRUE in a text column, truncation…) now that the row is a task
        norm = _norm_fields(backlog, p["vals"], f"{where}, {tid}", dindex, warn, canon_log)
        created = _created_at(backlog, p["vals"], f"{where}, {tid}", zi, warn)
        task = {
            "id": tid, "num": num,
            "title": title, "stream": norm["stream"], "jira": norm["jira"], "type": norm["type"],
            "status": norm["status"], "owner": norm["owner"], "priority": norm["priority"],
            "start_date": norm["start_date"], "end_date": norm["end_date"], "deadline": norm["deadline"],
            "depends_on": norm["depends_on"], "progress": norm["progress"], "comment": norm["comment"],
            "archived": bool(norm["archived"]), "rank": float(rank),
            "created_at": _iso_utc(created) if created else None,
            "created_by": None,
        }
        task["_row"] = r
        if orig_num is not None:
            occurrences.setdefault(orig_num, []).append(task)
            first_by_num.setdefault(orig_num, task)
        tasks.append(task)

    no_created = sum(1 for t in tasks if t["created_at"] is None)
    if no_created:
        now = _iso_utc(datetime.now(timezone.utc))
        for t in tasks:
            if t["created_at"] is None:
                t["created_at"] = now
    for (kind, raw, c), n in canon_log.items():
        warn(f"Справочник «{KIND_TITLES[kind]}»: «{raw}» приведено к значению справочника «{c}» "
             f"({n} {_plural(n, 'задача', 'задачи', 'задач')})")

    # ── dictionaries: block + cached «► список» + values used by tasks
    dicts = _merge_dicts(blocks, tasks, config_name, warn)

    # ── person sheets → drift
    drift = _drift(person_tables, tasks, occurrences, dindex, warn)

    for t in tasks:
        t.pop("_row", None)
    archived = sum(1 for t in tasks if t["archived"])
    summary = {
        "tasks": len(tasks),
        "archived": archived,
        "active": len(tasks) - archived,
        "dicts": {k: len(dicts[k]) for k in KINDS},
        "skipped_rows": skipped_rows,
        "blank_rows_ignored": blank_rows,
        "duplicates_fixed": duplicates,
        "ids_assigned": assigned,
        "no_created_at": no_created,
        "max_num": max((t["num"] for t in tasks), default=0),
        "drift": len(drift),
        "warnings": len(warnings),
        "backlog_sheet": backlog.sheet,
        "config_sheet": config_name,
        "person_sheets": [t.sheet for _, t in person_tables],
        "ignored_sheets": ignored,
    }
    return ImportResult(tasks=tasks, dicts=dicts, warnings=warnings, drift=drift, summary=summary)


def _created_at(table: _Table, vals: list[Any], where: str, zi: ZoneInfo,
                warn: Callable[[str], None]) -> datetime | None:
    """created_at from the timestamp «Создана» column, else the date one; unreadable values are reported."""
    bad: list[Any] = []
    for key in ("created_ts", "created_date"):
        raw = _unwrap(table.get(vals, key), key, where, None)
        dt = _parse_ts(raw, zi)
        if dt is not None:
            if bad:
                warn(f"{where}: «Создана» «{_quote(bad[0], 30)}» не распознана — взято значение соседнего "
                     "столбца «Создана»")
            return dt
        if not _blank(raw):
            bad.append(raw)
    if bad:
        warn(f"{where}: «Создана» ({', '.join('«' + _quote(b, 30) + '»' for b in bad)}) не распознана — "
             "дата создания = время импорта")
    return None


def _default_blocks() -> dict[str, _Block]:
    return {kind: _Block(kind, [{"kind": kind, "value": v, "color": c, "sort_order": i, "active": True,
                                 "final": f, "extra": {}} for i, (v, c, f) in enumerate(rows, start=1)], [])
            for kind, rows in _DEFAULT_DICTS.items()}


def _backlog_score(ws: Any) -> int:
    """How much a sheet looks like «Бэклог»: number of known headers in its header row
    (0 unless ID, Задача and Ответственный are all present)."""
    hit = _find_header(_head_rows(ws, _HEADER_SEARCH_ROWS), ("id", "title", "owner"))
    return 0 if hit is None else sum(len(v) for v in hit[1].values())


def _merge_dicts(blocks: dict[str, _Block], tasks: list[dict], config_name: str | None,
                 warn: Callable[[str], None]) -> dict[str, list[dict]]:
    used: dict[str, Counter] = {k: Counter() for k in KINDS}
    first_use: dict[str, list[str]] = {k: [] for k in KINDS}
    for t in tasks:
        for fld, kind in DICT_FIELD_KIND.items():
            v = t.get(fld)
            if v is not None:
                if v not in used[kind]:
                    first_use[kind].append(v)
                used[kind][v] += 1
    out: dict[str, list[dict]] = {}
    cfg = f"«{config_name}»" if config_name else "«⚙ Конфиг»"
    for kind in KINDS:
        blk = blocks.get(kind)
        if config_name is None:
            # no «⚙ Конфиг»: the values used by tasks; default ones first, with the default order/colors/final
            defaults = {v: (c, f) for v, c, f in _DEFAULT_DICTS[kind]}
            ordered = [v for v, _c, _f in _DEFAULT_DICTS[kind] if v in used[kind]]
            ordered += [v for v in first_use[kind] if v not in defaults]
            items = []
            for i, v in enumerate(ordered, start=1):
                color, final = defaults.get(v, (None, kind == "status" and _fold(v) in _FINAL_GUESS))
                items.append({"kind": kind, "value": v, "color": color, "sort_order": i, "active": True,
                              "final": final, "extra": {}})
            out[kind] = items
            continue
        items = [dict(it) for it in blk.items] if blk else []
        known = {it["value"] for it in items}
        top = max((it["sort_order"] for it in items), default=0.0)
        title = KIND_TITLES[kind]
        extra_listed = [v for v in (blk.listed if blk else []) if v not in known]
        for v in extra_listed:
            top += 1
            n = used[kind][v]
            items.append({"kind": kind, "value": v, "color": None, "sort_order": top, "active": True,
                          "final": kind == "status" and blk is None and _fold(v) in _FINAL_GUESS, "extra": {}})
            known.add(v)
            tail = f", используется {_in_tasks(n)}" if n else ""
            warn(f"Справочник «{title}»: «{v}» нет в блоке «{title}» листа {cfg}, но есть в кэше «► список»{tail} — "
                 "добавлено как активное значение")
        for v in first_use[kind]:
            if v in known:
                continue
            top += 1
            items.append({"kind": kind, "value": v, "color": None, "sort_order": top, "active": True,
                          "final": kind == "status" and blk is None and _fold(v) in _FINAL_GUESS, "extra": {}})
            known.add(v)
            if blk is not None:
                warn(f"Справочник «{title}»: «{v}» используется {_in_tasks(used[kind][v])}, но отсутствует "
                     f"в справочнике листа {cfg} — добавлено как активное значение")
        for it in items:
            it["sort_order"] = _num_out(it["sort_order"])
        items.sort(key=lambda it: it["sort_order"])  # stable: equal orders keep sheet order
        out[kind] = items
    return out


# ─── drift: person sheets vs «Бэклог» ────────────────────────────────────────

def _drift(person_tables: list[tuple[str, _Table]], tasks: list[dict], occurrences: dict[int, list[dict]],
           dindex: _DictIndex, warn: Callable[[str], None]) -> list[dict]:
    drift: list[dict] = []
    for person, table in person_tables:
        sheet = table.sheet
        matched: set[str] = set()
        before = len(drift)
        for r, vals in table.rows:
            where = f"«{sheet}», строка {r}"
            norm = _norm_fields(table, vals, where, dindex, None, None)
            raw_id = _unwrap(table.get(vals, "id"), "id", where, None)
            tid, num, how = _parse_id(raw_id)
            if tid is None:
                content = _row_has_content(norm)
                if norm["title"] is not None:
                    content = ["Задача «" + _quote(norm["title"]) + "»"] + content
                if how in ("bad", "big"):
                    warn(f"{where}: ID «{_quote(raw_id, 30)}» не распознан — строка не сопоставлена "
                         f"с «{BACKLOG_SHEET}» и не импортирована")
                elif content:
                    warn(f"{where}: есть данные ({', '.join(content)}), но нет ID — строка не сопоставлена "
                         f"с «{BACKLOG_SHEET}» и не импортирована")
                continue
            cands = occurrences.get(num, [])
            if not cands:
                warn(f"{where}: задачи {tid} («{_quote(norm['title'])}») нет в «{BACKLOG_SHEET}» — "
                     "с личного листа не импортирована")
                drift.append({"task_id": tid, "person": person, "field": "task", "backlog": None,
                              "sheet": norm["title"], "row": r})
                continue
            if len(cands) > 1:
                free = [c for c in cands if c["id"] not in matched]
                task = next((c for c in free if c["title"] == norm["title"]), None) or (free[0] if free else cands[0])
                if task["id"] != tid:
                    warn(f"{where}: ID {tid} повторяется в «{BACKLOG_SHEET}»; строка «{_quote(norm['title'])}» "
                         f"сопоставлена по названию с задачей {task['id']}")
            else:
                task = cands[0]
            matched.add(task["id"])
            if task["owner"] != person:
                drift.append({"task_id": task["id"], "person": person, "field": "owner",
                              "backlog": task["owner"], "sheet": person, "row": r})
            for f in DRIFT_FIELDS:
                if f not in table.cols:
                    continue
                bv, sv = task[f], norm[f]
                if bv != sv:
                    drift.append({"task_id": task["id"], "person": person, "field": f,
                                  "backlog": bv, "sheet": sv, "row": r})
        # open backlog tasks of this person missing from the sheet (archived ones are hidden by design)
        for t in tasks:
            if t["owner"] == person and not t["archived"] and t["id"] not in matched:
                drift.append({"task_id": t["id"], "person": person, "field": "task",
                              "backlog": t["title"], "sheet": None, "row": None})
        n = len(drift) - before
        if n:
            ids = sorted({d["task_id"] for d in drift[before:]}, key=_id_sort_key)
            shown = ", ".join(ids[:12]) + (" …" if len(ids) > 12 else "")
            warn(f"Лист «{sheet}»: {n} {_plural(n, 'расхождение', 'расхождения', 'расхождений')} "
                 f"с «{BACKLOG_SHEET}» по задачам {shown} — "
                 f"импортированы значения из «{BACKLOG_SHEET}»")
    return drift


def _id_sort_key(tid: str) -> tuple[int, str]:
    m = re.search(r"(\d+)", tid or "")
    return (int(m.group(1)) if m else 10**9, tid or "")


# ─── export ──────────────────────────────────────────────────────────────────

def when_text(deadline: Any, today: date) -> str:
    """«Когда» with the sheet semantics: сегодня / завтра / вчера / через N дн. / N дн. назад / ''."""
    d = _as_date(deadline)
    if d is None:
        return ""
    n = (d - _as_date(today)).days  # type: ignore[operator]
    if n == 0:
        return "сегодня"
    if n == 1:
        return "завтра"
    if n == -1:
        return "вчера"
    if n > 1:
        return f"через {n} дн."
    return f"{-n} дн. назад"


def _as_date(v: Any) -> date | None:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    if isinstance(v, str):
        try:
            return date.fromisoformat(v.strip()[:10])
        except ValueError:
            return None
    return None


_THIN = Side(style="thin", color="FFBDC1C6")
_HEADER_FILL = PatternFill("solid", start_color="FF3C4043", end_color="FF3C4043")
_HEADER_FONT = Font(bold=True, color="FFFFFFFF")
_TITLE_FONT = Font(bold=True, size=14)
_SECTION_FONT = Font(bold=True, size=12)
_ARCHIVED_FONT = Font(color="FF9AA0A6", italic=True)
_OVERDUE_FONT = Font(color="FFC5221F", bold=True)
_LINK_FONT = Font(color="FF1A73E8", underline="single")
_URL_RE = re.compile(r"^https?://\S+$", re.I)
_DATE_FMT = "DD.MM.YYYY"
_TS_FMT = "DD.MM.YYYY HH:MM:SS"
_COL_WIDTHS = {
    "id": 9, "stream": 20, "title": 60, "jira": 30, "type": 22, "status": 14, "owner": 16,
    "priority": 14, "start_date": 12, "end_date": 12, "deadline": 12, "when": 14, "depends_on": 18,
    "progress": 30, "comment": 50, "archived": 8, "created_date": 12, "created_ts": 20, "goto": 18,
}
_VALIDATION_HEADROOM = 500
_INVALID_SHEET_CHARS = re.compile(r"[\[\]:*?/\\]")


def _fill(hex_color: str | None) -> PatternFill | None:
    if not hex_color:
        return None
    c, ok = _norm_color(hex_color)
    if not c or not ok:
        return None
    return PatternFill("solid", start_color="FF" + c[1:], end_color="FF" + c[1:])


def _text_color_for(hex_color: str) -> str:
    c, _ = _norm_color(hex_color)
    if not c:
        return "FF000000"
    r, g, b = (int(c[i:i + 2], 16) / 255 for i in (1, 3, 5))

    def lin(x: float) -> float:
        return x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4

    lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    return "FF000000" if lum > 0.179 else "FFFFFFFF"


def _sorted_items(dicts: dict[str, list[dict]], kind: str) -> list[dict]:
    items = [it for it in (dicts.get(kind) or []) if isinstance(it, dict) and it.get("value")]

    def key(it: dict) -> tuple[float, str]:
        so = it.get("sort_order")
        so = float(so) if isinstance(so, (int, float)) and not isinstance(so, bool) else math.inf
        return (so, str(it["value"]))

    return sorted(items, key=key)


def _final_set(dicts: dict[str, list[dict]]) -> set[str]:
    return {it["value"] for it in _sorted_items(dicts, "status") if it.get("final")}


def _task_sort_key(t: dict) -> tuple[float, int, str]:
    rank = t.get("rank")
    rank = float(rank) if isinstance(rank, (int, float)) and not isinstance(rank, bool) and math.isfinite(rank) else math.inf
    num = t.get("num") if isinstance(t.get("num"), int) else _id_sort_key(t.get("id") or "")[0]
    return (rank, num, str(t.get("id") or ""))


def _local_naive(created_at: Any, zi: ZoneInfo) -> datetime | None:
    """UTC timestamp (ISO string or datetime) → naive local datetime for the sheet."""
    if isinstance(created_at, datetime):
        dt = created_at
    elif isinstance(created_at, str) and created_at.strip():
        s = created_at.strip()
        try:
            dt = datetime.fromisoformat(s[:-1] + "+00:00" if s.endswith("Z") else s)
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    try:
        return dt.astimezone(zi).replace(tzinfo=None)
    except (OverflowError, ValueError):   # year 1 / 9999 shifted out of range by the offset
        return None


def _sheet_value(v: date) -> date | str:
    """Dates before 1900-03-01 have no usable Excel serial (Excel shows ####, 1899-12-30/31 come back
    as a time): write them as ISO text, which the importer reads back."""
    if isinstance(v, datetime):
        return v if v.date() >= _EXCEL_MIN_DATE else v.isoformat(sep=" ", timespec="milliseconds")
    return v if v >= _EXCEL_MIN_DATE else v.isoformat()


def _safe_sheet_title(name: str, taken: set[str]) -> str:
    """Excel-valid unique sheet title for a person: no []:*?/\\ or control characters, no apostrophe at
    either end, at most 31 UTF-16 units, and never a service name (Бэклог, Статистика, Справочники,
    Конфиг) — the importer looks those up by name."""
    base = _SHEET_TITLE_JUNK_RE.sub(" ", name)
    base = _INVALID_SHEET_CHARS.sub("_", base)
    base = re.sub(r"\s+", " ", base).strip(" '") or "Исполнитель"

    def fit(s: str, n: int) -> str:
        while len(s.encode("utf-16-le", "surrogatepass")) > 2 * n:
            s = s[:-1]
        return s.rstrip(" '") or "Исполнитель"[:n]

    title, i = fit(base, 31), 2
    while title.casefold() in taken or _sheet_key(title) in _RESERVED_SHEET_KEYS:
        suffix = f" ({i})"
        title = fit(base, 31 - len(suffix)) + suffix
        i += 1
    taken.add(title.casefold())
    return title


def _sheet_ref(title: str) -> str:
    return "'" + title.replace("'", "''") + "'"


def _clean(s: str) -> str:
    return _XML_ILLEGAL_RE.sub("", s)


def _put(ws: Any, row: int, col: int, v: Any) -> Any:
    """Write a value; strings are always stored as TEXT (a task titled '=1+1' must not become a
    formula — also defuses formula injection) and stripped of characters XML cannot carry
    (C0 controls, lone surrogates, U+FFFE/U+FFFF) — one such character would corrupt the whole file."""
    if isinstance(v, str):
        c = ws.cell(row=row, column=col)
        c.value = _clean(v)
        if c.data_type == "f":
            c.data_type = "s"
        return c
    return ws.cell(row=row, column=col, value=v)


def _write_task_table(ws: Any, columns: tuple[tuple[str, str], ...], tasks: list[dict], header_row: int,
                      today: date, zi: ZoneInfo, colors: dict[str, dict[str, str | None]],
                      finals: set[str], links: dict[str, str] | None = None) -> int:
    """Header + rows. Returns the last written row. `links`: owner → title of their sheet («Перейти»)."""
    links = links or {}
    for j, (key, header) in enumerate(columns, start=1):
        c = ws.cell(row=header_row, column=j, value=header)
        c.font = _HEADER_FONT
        c.fill = _HEADER_FILL
        c.alignment = Alignment(vertical="center", wrap_text=False)
        c.border = Border(bottom=_THIN)
        ws.column_dimensions[get_column_letter(j)].width = _COL_WIDTHS.get(key, 14)
    r = header_row
    top_align = Alignment(vertical="top")
    wrap_align = Alignment(vertical="top", wrap_text=True)
    for t in tasks:
        r += 1
        archived = bool(t.get("archived"))
        created_local = _local_naive(t.get("created_at"), zi)
        status = t.get("status")
        deadline = _as_date(t.get("deadline"))
        overdue = (deadline is not None and deadline < today and status not in finals and not archived)
        owner = t.get("owner") if isinstance(t.get("owner"), str) else None
        for j, (key, _h) in enumerate(columns, start=1):
            if key == "when":
                v: Any = when_text(t.get("deadline"), today)
            elif key in DATE_FIELDS:
                d = _as_date(t.get(key))
                v = None if d is None else _sheet_value(d)
            elif key == "archived":
                v = archived
            elif key == "created_date":
                v = _sheet_value(created_local.date()) if created_local else None
            elif key == "created_ts":
                v = _sheet_value(created_local) if created_local else None
            elif key == "goto":
                # like the source sheet: «→ Имя» linking to the person's sheet, the bare name without one
                v = (f"→ {owner}" if owner in links else owner) if owner else None
            else:
                v = t.get(key)
                if isinstance(v, bool) or (v is not None and not isinstance(v, (str, int, float))):
                    v = _to_text(v)
            c = _put(ws, r, j, v)
            c.alignment = wrap_align if key == "title" else top_align
            if isinstance(v, date):
                c.number_format = _TS_FMT if key == "created_ts" else _DATE_FMT
            if key in ("status", "stream") and v:
                kind = DICT_FIELD_KIND[key]
                col = colors.get(kind, {}).get(v)
                f = _fill(col)
                if f is not None:
                    c.fill = f
                    if not archived:
                        c.font = Font(color=_text_color_for(col))  # type: ignore[arg-type]
            if key == "jira" and isinstance(c.value, str) and _URL_RE.match(c.value):
                c.hyperlink = c.value          # the cleaned text: the target goes into the rels XML part
                c.font = _LINK_FONT
            if key == "goto" and owner in links:
                c.hyperlink = Hyperlink(ref=c.coordinate, location=f"{_sheet_ref(links[owner])}!A1",
                                        display=c.value)
                c.font = _LINK_FONT
            if archived:
                c.font = _ARCHIVED_FONT
            elif key == "when" and overdue:
                c.font = _OVERDUE_FONT
    return r


def _add_validations(ws: Any, columns: tuple[tuple[str, str], ...], first_row: int, last_row: int,
                     list_ranges: dict[str, str]) -> None:
    for j, (key, _h) in enumerate(columns, start=1):
        kind = DICT_FIELD_KIND.get(key)
        rng = list_ranges.get(kind) if kind else None
        if not rng:
            continue
        dv = DataValidation(type="list", formula1=rng, allow_blank=True, showDropDown=False,
                            showErrorMessage=True, errorStyle="warning",
                            errorTitle="КЧ Трекер", error="Значения нет в справочнике «" + KIND_TITLES[kind] + "»")
        col = get_column_letter(j)
        dv.add(f"{col}{first_row}:{col}{max(last_row, first_row) + _VALIDATION_HEADROOM}")
        ws.add_data_validation(dv)


def _stats(tasks: list[dict], dicts: dict[str, list[dict]], today: date) -> dict[str, Any]:
    finals = _final_set(dicts)
    live = [t for t in tasks if not t.get("archived")]
    status_vals = [it["value"] for it in _sorted_items(dicts, "status")]
    for t in live:
        s = t.get("status")
        if s and s not in status_vals:
            status_vals.append(s)
    by_status = [(s, sum(1 for t in live if t.get("status") == s)) for s in status_vals]
    no_status = sum(1 for t in live if not t.get("status"))

    stream_vals = [it["value"] for it in _sorted_items(dicts, "stream")]
    used_streams = {t.get("stream") for t in live if t.get("stream")}
    streams = [s for s in stream_vals if s in used_streams]
    for t in live:
        s = t.get("stream")
        if s and s not in streams:
            streams.append(s)
    matrix_rows = []
    for s in streams + ([None] if any(not t.get("stream") for t in live) else []):
        sub = [t for t in live if (t.get("stream") or None) == s]
        cells = [sum(1 for t in sub if t.get("status") == st) for st in status_vals]
        cells.append(sum(1 for t in sub if not t.get("status")))
        matrix_rows.append((s, cells, len(sub)))

    week = today + timedelta(days=7)
    persons = [it["value"] for it in _sorted_items(dicts, "person") if it.get("active", True)]
    for t in live:
        o = t.get("owner")
        if o and o not in persons:
            persons.append(o)
    workload = []
    for p in persons + [None]:
        sub = [t for t in live if (t.get("owner") or None) == p]
        done = sum(1 for t in sub if t.get("status") in finals)
        open_ = [t for t in sub if t.get("status") not in finals]
        overdue = sum(1 for t in open_ if (_as_date(t.get("deadline")) or date.max) < today)
        due_week = sum(1 for t in open_ if (d := _as_date(t.get("deadline"))) is not None and today <= d <= week)
        workload.append({"person": p, "total": len(sub), "active": len(sub) - done,
                         "no_status": sum(1 for t in sub if not t.get("status")),
                         "overdue": overdue, "due_week": due_week, "done": done})

    def cnt(pred: Callable[[dict], bool]) -> int:
        return sum(1 for t in live if pred(t))

    quality = [
        ("Без статуса", no_status),
        ("Без стрима", cnt(lambda t: not t.get("stream"))),
        ("Без ответственного", cnt(lambda t: not t.get("owner"))),
        ("Без сроков", cnt(lambda t: not t.get("start_date"))),
        ("Дедлайн раньше конца", cnt(lambda t: bool(t.get("deadline") and t.get("end_date")
                                                     and _as_date(t["deadline"]) < _as_date(t["end_date"])))),  # type: ignore[operator]
        ("Конец раньше начала", cnt(lambda t: bool(t.get("end_date") and t.get("start_date")
                                                    and _as_date(t["end_date"]) < _as_date(t["start_date"])))),  # type: ignore[operator]
        ("В архиве", sum(1 for t in tasks if t.get("archived"))),
    ]
    return {"live": len(live), "by_status": by_status, "no_status": no_status, "status_vals": status_vals,
            "matrix": matrix_rows, "workload": workload, "quality": quality}


def _write_stats(ws: Any, st: dict[str, Any], today: date, colors: dict[str, dict[str, str | None]]) -> None:
    ws["A1"] = "Статистика"
    ws["A1"].font = _TITLE_FONT
    ws["B1"] = f"на {today:%d.%m.%Y} · архивные задачи не учитываются (кроме строки «В архиве»)"
    ws.column_dimensions["A"].width = 26

    def header(r: int, labels: list[str]) -> None:
        for j, lab in enumerate(labels, start=1):
            c = _put(ws, r, j, lab)
            c.font = _HEADER_FONT
            c.fill = _HEADER_FILL
            c.alignment = Alignment(horizontal="center" if j > 1 else "left", wrap_text=True)

    def status_cell(c: Any, value: str) -> None:
        f = _fill(colors.get("status", {}).get(value))
        if f is not None:
            c.fill = f

    r = 3
    ws.cell(row=r, column=1, value="Задачи по статусам").font = _SECTION_FONT
    r += 1
    header(r, ["Статус", "Задач", "Доля"])
    total = st["live"]
    for s, n in st["by_status"] + [("Без статуса", st["no_status"])]:
        r += 1
        c = _put(ws, r, 1, s)
        status_cell(c, s)
        ws.cell(row=r, column=2, value=n)
        share = ws.cell(row=r, column=3, value=(n / total) if total else 0)
        share.number_format = "0%"
    r += 1
    ws.cell(row=r, column=1, value="Итого").font = Font(bold=True)
    ws.cell(row=r, column=2, value=total).font = Font(bold=True)

    r += 2
    ws.cell(row=r, column=1, value="Стримы × статусы").font = _SECTION_FONT
    r += 1
    header(r, ["Стрим"] + st["status_vals"] + ["Без статуса", "Итого"])
    for j, s in enumerate(st["status_vals"], start=2):
        status_cell(ws.cell(row=r, column=j), s)
        ws.cell(row=r, column=j).font = Font(bold=True)
    col_tot = [0] * (len(st["status_vals"]) + 1)
    for s, cells, n in st["matrix"]:
        r += 1
        c = _put(ws, r, 1, s if s is not None else "Без стрима")
        f = _fill(colors.get("stream", {}).get(s)) if s else None
        if f is not None:
            c.fill = f
        for j, v in enumerate(cells, start=2):
            ws.cell(row=r, column=j, value=v)
            col_tot[j - 2] += v
        ws.cell(row=r, column=len(cells) + 2, value=n).font = Font(bold=True)
    r += 1
    ws.cell(row=r, column=1, value="Итого").font = Font(bold=True)
    for j, v in enumerate(col_tot, start=2):
        ws.cell(row=r, column=j, value=v).font = Font(bold=True)
    ws.cell(row=r, column=len(col_tot) + 2, value=total).font = Font(bold=True)
    for j in range(2, len(col_tot) + 3):
        ws.column_dimensions[get_column_letter(j)].width = max(ws.column_dimensions[get_column_letter(j)].width or 0, 13)

    r += 2
    ws.cell(row=r, column=1, value="Нагрузка по исполнителям").font = _SECTION_FONT
    ws.cell(row=r, column=2, value="«Активных» = всего − выполнено (финальные статусы)")
    r += 1
    header(r, ["Исполнитель", "Всего", "Активных", "Без статуса", "Просрочено", "Дедлайн ≤ 7 дн.",
               "Выполнено", "Загрузка"])
    max_active = max((w["active"] for w in st["workload"]), default=0)
    for w in st["workload"]:
        r += 1
        _put(ws, r, 1, w["person"] if w["person"] is not None else "Без исполнителя")
        for j, k in enumerate(("total", "active", "no_status", "overdue", "due_week", "done"), start=2):
            c = ws.cell(row=r, column=j, value=w[k])
            if k == "overdue" and w[k]:
                c.font = _OVERDUE_FONT
        bar = ""
        if w["active"] > 0 and max_active > 0:
            bar = "█" * max(1, round(20 * w["active"] / max_active)) + f" {w['active']}"
        ws.cell(row=r, column=8, value=bar)
    ws.column_dimensions["H"].width = max(ws.column_dimensions["H"].width or 0, 26)

    r += 2
    ws.cell(row=r, column=1, value="Качество данных").font = _SECTION_FONT
    r += 1
    header(r, ["Показатель", "Задач"])
    for lab, n in st["quality"]:
        r += 1
        ws.cell(row=r, column=1, value=lab)
        ws.cell(row=r, column=2, value=n)
    ws.freeze_panes = "A3"


def _write_dicts(ws: Any, dicts: dict[str, list[dict]], tasks: list[dict]) -> dict[str, str]:
    """«Справочники» in the «⚙ Конфиг» block layout. Returns kind → validation range of «► список»."""
    ws["A1"] = "Справочники"
    ws["A1"].font = _TITLE_FONT
    ws["A2"] = ("Выгрузка КЧ Трекера. Выпадающие списки на листах берут значения из столбцов «► список» "
                "(только активные, по порядку). «Доп.» — служебные настройки (JSON).")
    counts: dict[str, Counter] = {k: Counter() for k in KINDS}
    for t in tasks:
        for fld, kind in DICT_FIELD_KIND.items():
            if t.get(fld):
                counts[kind][t[fld]] += 1
    ranges: dict[str, str] = {}
    for b, kind in enumerate(KINDS):
        start = 1 + b * _EXPORT_BLOCK_STRIDE
        tc = ws.cell(row=_CONFIG_TITLE_ROW, column=start, value=KIND_TITLES[kind])
        tc.font = _SECTION_FONT
        for j, h in enumerate(_EXPORT_BLOCK_HEADERS):
            c = ws.cell(row=_CONFIG_HEADER_ROW, column=start + j, value=h)
            c.font = _HEADER_FONT
            c.fill = _HEADER_FILL
        widths = (24, 10, 9, 9, 10, 7, 24, 22)
        for j, w in enumerate(widths):
            ws.column_dimensions[get_column_letter(start + j)].width = w
        ws.column_dimensions[get_column_letter(start + len(widths))].width = 3
        items = _sorted_items(dicts, kind)
        r = _CONFIG_FIRST_ROW - 1
        for it in items:
            r += 1
            value = str(it["value"])
            vc = _put(ws, r, start, value)
            color, _ok = _norm_color(it.get("color"))
            cc = ws.cell(row=r, column=start + 1, value=color)
            f = _fill(color)
            if f is not None:
                cc.fill = f
                vc.fill = f
                cc.font = vc.font = Font(color=_text_color_for(color))  # type: ignore[arg-type]
            so = it.get("sort_order")
            ws.cell(row=r, column=start + 2,
                    value=_num_out(so) if isinstance(so, (int, float)) and not isinstance(so, bool) else None)
            ws.cell(row=r, column=start + 3, value=bool(it.get("active", True)))
            ws.cell(row=r, column=start + 4, value=bool(it.get("final", False)))
            ws.cell(row=r, column=start + 5, value=counts[kind].get(value, 0))
            extra = it.get("extra")
            if isinstance(extra, str):
                try:
                    extra = json.loads(extra)
                except ValueError:
                    extra = {}
            if isinstance(extra, dict) and extra:
                text = json.dumps(extra, ensure_ascii=False, sort_keys=True, default=str)
                # JSON escapes C0 controls itself; escape what XML cannot carry too (lossless, unlike _clean)
                _put(ws, r, start + 7, _XML_ILLEGAL_RE.sub(lambda m: "\\u%04x" % ord(m.group()), text))
        active = [str(it["value"]) for it in items if it.get("active", True)]
        for i, v in enumerate(active):
            _put(ws, _CONFIG_FIRST_ROW + i, start + 6, v)
        if active:
            col = get_column_letter(start + 6)
            ranges[kind] = (f"'{DICTS_SHEET}'!${col}${_CONFIG_FIRST_ROW}:${col}"
                            f"${_CONFIG_FIRST_ROW + len(active) - 1}")
    ws.freeze_panes = f"A{_CONFIG_FIRST_ROW}"
    return ranges


def build_workbook(tasks: list[dict], dicts: dict[str, list[dict]], *, today: date,
                   include_archived: bool = True, tz: str = "Europe/Moscow") -> bytes:
    """Export tasks + dictionaries to .xlsx bytes (SPEC §8). ``tz`` is used for «Создана»."""
    zi = _zone(tz)
    today = _as_date(today) or date.today()
    tasks = sorted((t for t in tasks if isinstance(t, dict)), key=_task_sort_key)
    backlog_tasks = [t for t in tasks if include_archived or not t.get("archived")]
    finals = _final_set(dicts)
    colors: dict[str, dict[str, str | None]] = {
        k: {str(it["value"]): _norm_color(it.get("color"))[0] for it in _sorted_items(dicts, k)} for k in KINDS
    }

    wb = openpyxl.Workbook()
    wb.properties.creator = "КЧ Трекер"
    wb.properties.title = "КЧ Трекер — выгрузка"
    ws = wb.active
    ws.title = BACKLOG_SHEET
    taken = {BACKLOG_SHEET.casefold(), STATS_SHEET.casefold(), DICTS_SHEET.casefold()}

    # «Справочники» first in memory (validations reference it), placed last in the tab order
    ws_dicts = wb.create_sheet(DICTS_SHEET)
    list_ranges = _write_dicts(ws_dicts, dicts, backlog_tasks)

    # per-person sheets: active persons that own at least one non-archived task (titles are needed
    # first: «Перейти» on «Бэклог» links to them)
    person_sheets: list[tuple[str, str, list[dict]]] = []
    for it in _sorted_items(dicts, "person"):
        if not it.get("active", True):
            continue
        name = str(it["value"])
        own = [t for t in tasks if t.get("owner") == name and not t.get("archived")]
        if own and name not in {p for p, _, _ in person_sheets}:
            person_sheets.append((name, _safe_sheet_title(name, taken), own))

    last = _write_task_table(ws, BACKLOG_COLUMNS, backlog_tasks, 1, today, zi, colors, finals,
                             {name: title for name, title, _ in person_sheets})
    ws.freeze_panes = "D2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(BACKLOG_COLUMNS))}{max(last, 2)}"
    _add_validations(ws, BACKLOG_COLUMNS, 2, last, list_ranges)
    ws.sheet_view.zoomScale = 100

    for name, title, own in person_sheets:
        pws = wb.create_sheet(title, index=len(wb.sheetnames) - 1)
        a1 = pws.cell(row=1, column=1, value="← Бэклог")
        a1.hyperlink = Hyperlink(ref="A1", location=f"{_sheet_ref(BACKLOG_SHEET)}!A1", display="← Бэклог")
        a1.font = _LINK_FONT
        b1 = _put(pws, 1, 2, f"Исполнитель: {name}")
        b1.font = _TITLE_FONT
        pws.cell(row=1, column=4, value=f"Выгрузка на {today:%d.%m.%Y}. Открытые задачи (без архива). "
                                         "Правки вносите в трекере — этот лист только для просмотра.")
        plast = _write_task_table(pws, PERSON_COLUMNS, own, 2, today, zi, colors, finals)
        pws.freeze_panes = "D3"
        pws.auto_filter.ref = f"A2:{get_column_letter(len(PERSON_COLUMNS))}{max(plast, 3)}"
        _add_validations(pws, PERSON_COLUMNS, 3, plast, list_ranges)

    # tab order: Бэклог, persons…, Статистика, Справочники (sheets are inserted before «Справочники»)
    ws_stats = wb.create_sheet(STATS_SHEET, index=len(wb.sheetnames) - 1)
    _write_stats(ws_stats, _stats(tasks, dicts, today), today, colors)
    wb.active = 0
    bio = io.BytesIO()
    wb.save(bio)
    return bio.getvalue()


# ─── the import report of the CLI (python -m kch_tracker import-xlsx) ───────────

_SUMMARY_FIXES: tuple[tuple[str, tuple[str, str, str]], ...] = (
    ("duplicates_fixed", ("{n} дубликат ID исправлен", "{n} дубликата ID исправлены", "{n} дубликатов ID исправлено")),
    ("ids_assigned", ("ID присвоен {n} задаче", "ID присвоены {n} задачам", "ID присвоены {n} задачам")),
    ("skipped_rows", ("{n} строка пропущена", "{n} строки пропущены", "{n} строк пропущено")),
    ("blank_rows_ignored", ("{n} пустая строка", "{n} пустые строки", "{n} пустых строк")),
    ("no_created_at", ("{n} задача без даты создания", "{n} задачи без даты создания", "{n} задач без даты создания")),
)


def _report_value(field: str, v: Any) -> str:
    if v is None or v == "":
        return "пусто"
    if field in DATE_FIELDS and isinstance(v, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        return f"{v[8:10]}.{v[5:7]}.{v[:4]}"
    if isinstance(v, bool):
        return "да" if v else "нет"
    text = str(v).replace("\n", " ")
    return f"«{text if len(text) <= 60 else text[:59] + '…'}»"


def format_import_report(summary: dict, warnings: Iterable[str] = (), drift: Iterable[dict] = ()) -> list[str]:
    """Human-readable Russian lines of an import check (the CLI's dry-run / import output; the web UI shows the
    same facts in «Настройки → Данные»): no English keys, no Python reprs, no raw JSON."""
    s = summary or {}
    out: list[str] = ["Сводка:"]
    n = int(s.get("tasks") or 0)
    head = f"  Задач: {n}"
    if s.get("active") is not None or s.get("archived") is not None:
        head += f" (активных {int(s.get('active') or 0)}, в архиве {int(s.get('archived') or 0)})"
    out.append(head)
    d = s.get("dicts") or {}
    if isinstance(d, dict) and d:
        parts = [f"{KIND_TITLES.get(k, k).lower()} {int(v or 0)}" for k, v in d.items()]
        out.append("  Справочники: " + ", ".join(parts))
    fixes = [_plural(int(s[k]), *forms).format(n=int(s[k])) for k, forms in _SUMMARY_FIXES if s.get(k)]
    if fixes:
        out.append("  При чтении: " + ", ".join(fixes))
    sheets = []
    if s.get("backlog_sheet"):
        sheets.append(f"задачи — «{s['backlog_sheet']}»")
    if s.get("config_sheet"):
        sheets.append(f"справочники — «{s['config_sheet']}»")
    if s.get("person_sheets"):
        sheets.append("личные листы — " + ", ".join(s["person_sheets"]))
    if sheets:
        out.append("  Листы: " + "; ".join(sheets))
    if s.get("ignored_sheets"):
        out.append("  Не импортируются (производные листы): " + ", ".join(s["ignored_sheets"]))
    warns = list(warnings or ())
    if warns:
        out.append("")
        out.append(f"Предупреждения ({len(warns)}):")
        out.extend(f"  - {w}" for w in warns)
    rows = list(drift or ())
    if rows:
        out.append("")
        out.append(f"Расхождения личных листов с «{BACKLOG_SHEET}» ({len(rows)}) — "
                   f"импортированы значения из «{BACKLOG_SHEET}»:")
        for r in rows:
            field = r.get("field")
            who = r.get("person") or "?"
            tid = r.get("task_id") or "без ID"
            if field == "task":
                if r.get("sheet") is None:
                    what = f"есть в «{BACKLOG_SHEET}», нет на листе"
                else:
                    what = f"есть на листе ({_report_value('title', r.get('sheet'))}), нет в «{BACKLOG_SHEET}»"
                out.append(f"  {tid} · {who}: задача {what}")
                continue
            label = FIELD_LABELS.get(field, field)
            out.append(f"  {tid} · {who} · {label}: в «{BACKLOG_SHEET}» {_report_value(field, r.get('backlog'))}, "
                       f"на листе {_report_value(field, r.get('sheet'))}")
    return out
