"""Domain constants, validation and normalization (SPEC §3).

Pure module: no DB, no FastAPI. The processor and the import loader use it.
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime, UTC
from typing import Any
from collections.abc import Mapping

# ─── dictionaries ────────────────────────────────────────────────────────────

KINDS: tuple[str, ...] = ("status", "type", "priority", "person", "stream")

# task field -> dictionary kind
DICT_FIELDS: dict[str, str] = {
    "status": "status",
    "type": "type",
    "priority": "priority",
    "owner": "person",
    "stream": "stream",
}
# dictionary kind -> task field
KIND_FIELD: dict[str, str] = {kind: field for field, kind in DICT_FIELDS.items()}

ERA_IDS: tuple[str, ...] = (
    "debut", "fearless", "speaknow", "red", "1989", "reputation",
    "lover", "folklore", "evermore", "midnights", "ttpd", "showgirl",
)

# SPEC §9 eras.js defaultEraFor fixed map (frontend has the same table).
DEFAULT_ERA_MAP: dict[str, str] = {
    "Иван": "reputation",
    "Аида": "lover",
    "Катя": "folklore",
    "Андрей": "midnights",
    "Юля": "red",
    "Артем": "1989",
    "Соня": "speaknow",
    "Данила": "evermore",
    "Даня": "fearless",
    "Саша": "showgirl",
}

DICT_VALUE_MAX = 200
DICT_ITEM_KEYS = ("color", "sort_order", "active", "final", "extra")

# ─── task fields ─────────────────────────────────────────────────────────────

EDITABLE_FIELDS: tuple[str, ...] = (
    "title", "stream", "jira", "type", "status", "owner", "priority",
    "start_date", "end_date", "deadline", "depends_on", "progress", "comment",
    "archived", "rank",
)
TASK_FIELDS: tuple[str, ...] = (
    "id", "num", *EDITABLE_FIELDS,
    "created_at", "created_by", "updated_at", "updated_by", "closed_at", "version",
)
DATE_FIELDS: tuple[str, ...] = ("start_date", "end_date", "deadline")
TEXT_FIELDS: tuple[str, ...] = ("title", "jira", "depends_on", "progress", "comment")
TEXT_LIMITS: dict[str, int] = {"title": 500, "jira": 500}
DEFAULT_TEXT_LIMIT = 5000

FIELD_LABELS: dict[str, str] = {
    "id": "ID", "title": "Задача", "stream": "Стрим", "jira": "Jira", "type": "Тип",
    "status": "Статус", "owner": "Ответственный", "priority": "Приоритет",
    "start_date": "Начало", "end_date": "Конец", "deadline": "Дедлайн",
    "depends_on": "Зависит от", "progress": "Прогресс", "comment": "Комментарий",
    "archived": "Архив", "rank": "Порядок",
}

TASK_ID_RE = re.compile(r"^T-(\d+)$")
DEPS_RE = re.compile(r"\bT-\d+\b")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")

# Largest task number accepted from an import (ids beyond it get a new id).
TASK_NUM_MAX = 999_999_999
TASK_ID_MAX = 64
# Integers in `extra` must survive a round trip through JS numbers.
SAFE_INT_MAX = 2**53 - 1

# Characters removed from every stored text: C0 controls except \t and \n,
# DEL, C1 controls, lone surrogates and the XML non-characters U+FFFE/U+FFFF.
# openpyxl drops most of them on export (and XML cannot carry them at all), so
# keeping them would break the Excel round trip; they are never meaningful.
_CTRL_RE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff￾￿]")


def clean_text(value: str) -> str:
    """CRLF / CR → LF, drop control characters (see _CTRL_RE)."""
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    return _CTRL_RE.sub("", value)

# ─── command types ───────────────────────────────────────────────────────────

COMMAND_TYPES: tuple[str, ...] = (
    "task.create", "task.update", "task.delete",
    "dict.upsert", "dict.rename", "dict.reorder", "dict.delete",
    "person.prefs",
)
ADMIN_COMMANDS: frozenset[str] = frozenset(
    {"task.delete", "dict.upsert", "dict.rename", "dict.reorder", "dict.delete"}
)
CMD_ID_MAX = 64


# ─── default dictionaries (SPEC §3) ──────────────────────────────────────────

def _items(kind: str, rows: list[tuple]) -> list[dict]:
    out = []
    for i, row in enumerate(rows, start=1):
        value, color, final = (row + (None, False))[:3]
        extra: dict = {}
        if kind == "person" and value in DEFAULT_ERA_MAP:
            extra = {"era": DEFAULT_ERA_MAP[value]}
        out.append({
            "kind": kind, "value": value, "color": color, "sort_order": float(i),
            "active": True, "final": bool(final), "extra": extra,
        })
    return out


def default_dicts() -> dict[str, list[dict]]:
    """Fresh copy of the default dictionaries (mirror of the sheet «⚙ Конфиг»)."""
    return {
        "status": _items("status", [
            ("Backlog", "#E8EAED"), ("In Progress", "#C9DAF8"), ("Blocked", "#F4CCCC"),
            ("Review", "#FFF2CC"), ("Done", "#D9EAD3", True), ("Cancelled", "#EFEFEF", True),
        ]),
        "priority": _items("priority", [("1 - Высокий",), ("2 - Средний",), ("3 - Низкий",)]),
        "type": _items("type", [
            ("Реализация первой версии",), ("Доработка методологии",), ("Change",), ("BugFix",),
            ("Исследование",), ("Стрим",), ("AdHoc",), ("Расчет эффекта",),
            ("Формирование БТ",), ("Сверка",),
        ]),
        "stream": _items("stream", [
            ("КЧ МК", "#F9CFE3"), ("КЧ ММ", "#F4A9A8"), ("Марафон", "#A4C2F4"),
            ("Автоматизация AdminPEX", "#FFE599"), ("Ad-hoc КЧ ММ", "#DEEAF6"),
            ("Режимы работы", "#FFF2CC"), ("Прочие задачи", "#D9D2E9"), ("Доступы", "#B7E1CD"),
            ("Инфраструктура", "#D0E0E3"), ("Наем", "#D0E0E3"), ("Планировщик", "#F4A9A8"),
            ("Образовательный проекты", "#D0E0E3"), ("КЧ БФ", "#F9CFE3"),
        ]),
        "person": _items("person", [
            ("Иван",), ("Аида",), ("Катя",), ("Андрей",), ("Юля",), ("Артем",), ("Соня",),
            ("Данила",), ("Даня",), ("Саша",),
        ]),
    }


def default_era_for(name: str | None) -> str:
    """Fixed map first, otherwise a stable hash over ERA_IDS.

    Hash: 32-bit FNV-1a over the UTF-16 code units of the name (same as what a
    JS implementation gets from charCodeAt), index = hash % len(ERA_IDS).
    """
    if not name:
        return ERA_IDS[0]
    if name in DEFAULT_ERA_MAP:
        return DEFAULT_ERA_MAP[name]
    h = 0x811C9DC5
    data = name.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h ^= data[i] | (data[i + 1] << 8)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return ERA_IDS[h % len(ERA_IDS)]


def era_for_person(item: Mapping | None, name: str | None) -> str:
    era = None
    if item:
        era = (item.get("extra") or {}).get("era")
    if era in ERA_IDS:
        return era
    return default_era_for(name)


# ─── time helpers ────────────────────────────────────────────────────────────

def now_iso(dt: datetime | None = None) -> str:
    """UTC ISO-8601 with milliseconds and 'Z'."""
    dt = dt or datetime.now(UTC)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    dt = dt.astimezone(UTC)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def parse_iso_ts(value: str) -> datetime:
    s = value.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def task_num_from_id(task_id: str | None) -> int | None:
    """'T-12' -> 12, 'T-09' -> 9. Other shapes -> digits in the id, else None."""
    if not task_id:
        return None
    m = TASK_ID_RE.match(task_id.strip())
    digits = [m.group(1)] if m else re.findall(r"\d+", task_id)
    if not digits or len(digits[-1]) > 18:  # also avoids int()'s 4300-digit ValueError
        return None
    return int(digits[-1])


def parse_deps(text: str | None) -> list[str]:
    return DEPS_RE.findall(text or "")


# ─── validation / normalization ──────────────────────────────────────────────

class ValidationError(Exception):
    """details: {field: 'message RU'}"""

    def __init__(self, details: dict[str, str]):
        super().__init__("; ".join(f"{k}: {v}" for k, v in details.items()))
        self.details = details


class _Invalid(Exception):
    pass


def text_limit(field: str) -> int:
    return TEXT_LIMITS.get(field, DEFAULT_TEXT_LIMIT)


def _norm_text(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        raise _Invalid("Ожидается текст")
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            raise _Invalid("Ожидается текст")
        value = str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)
    if not isinstance(value, str):
        raise _Invalid("Ожидается текст")
    value = clean_text(value).strip()
    return value or None


def _norm_date(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if not isinstance(value, str):
        raise _Invalid("Дата должна быть в формате ГГГГ-ММ-ДД")
    s = value.strip()
    if not s:
        return None
    if not DATE_RE.match(s):
        raise _Invalid("Дата должна быть в формате ГГГГ-ММ-ДД")
    try:
        date.fromisoformat(s)
    except ValueError:
        raise _Invalid("Несуществующая дата") from None
    return s


def _norm_bool(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        s = value.strip().lower()
        if s in ("true", "1", "да", "yes"):
            return True
        if s in ("false", "0", "нет", "no", ""):
            return False
    raise _Invalid("Ожидается да/нет")


def _norm_rank(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise _Invalid("Порядок должен быть числом")
    try:
        f = float(value)
    except OverflowError:  # int beyond the float range, e.g. 10**400
        raise _Invalid("Порядок должен быть конечным числом") from None
    if not math.isfinite(f):
        raise _Invalid("Порядок должен быть конечным числом")
    return f


def normalize_field(field: str, value: Any, *, strict: bool = True) -> Any:
    """Normalize one editable field value.

    strict=True: full validation (required title, length limits) — raises
    ValidationError({field: msg}). strict=False: best-effort coercion used for
    CAS `from` values — never raises; returns the raw value if it cannot be
    coerced (so it simply won't compare equal).
    Dictionary membership is NOT checked here (needs the DB): see
    `check_dict_values`.
    """
    try:
        if field in DATE_FIELDS:
            return _norm_date(value)
        if field == "archived":
            return _norm_bool(value)
        if field == "rank":
            return _norm_rank(value)
        if field in DICT_FIELDS:
            v = _norm_text(value)
            if strict and v is not None and len(v) > DICT_VALUE_MAX:
                raise _Invalid(f"Не длиннее {DICT_VALUE_MAX} символов")
            return v
        if field in TEXT_FIELDS:
            v = _norm_text(value)
            if strict:
                if field == "title" and v is None:
                    raise _Invalid("Название задачи обязательно")
                limit = text_limit(field)
                if v is not None and len(v) > limit:
                    raise _Invalid(f"Не длиннее {limit} символов")
            return v
    except _Invalid as e:
        if strict:
            raise ValidationError({field: str(e)}) from None
        return value
    if strict:
        raise ValidationError({field: "Неизвестное поле"})
    return value


def normalize_fields_partial(data: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, str]]:
    """Strictly normalize a {field: value} mapping -> (valid values, errors)."""
    out: dict[str, Any] = {}
    errors: dict[str, str] = {}
    for field, value in data.items():
        if field not in EDITABLE_FIELDS:
            errors[field] = "Поле нельзя изменить"
            continue
        try:
            out[field] = normalize_field(field, value)
        except ValidationError as e:
            errors.update(e.details)
    return out, errors


def normalize_fields(data: Mapping[str, Any]) -> dict[str, Any]:
    """Strictly normalize a {field: value} mapping; collects all errors."""
    out, errors = normalize_fields_partial(data)
    if errors:
        raise ValidationError(errors)
    return out


def check_dict_values(values: Mapping[str, Any], existing: Mapping[str, set[str] | frozenset[str]]) -> None:
    """Dict fields must be null or an EXISTING value of their kind."""
    errors: dict[str, str] = {}
    for field, kind in DICT_FIELDS.items():
        if field in values:
            v = values[field]
            if v is not None and v not in existing.get(kind, ()):
                errors[field] = f"Нет такого значения в справочнике: «{v}»"
    if errors:
        raise ValidationError(errors)


def normalize_dict_value(value: Any, field: str = "value") -> str:
    v = clean_text(value).strip() if isinstance(value, str) else ""
    if not v:
        raise ValidationError({field: "Значение не может быть пустым"})
    if len(v) > DICT_VALUE_MAX:
        raise ValidationError({field: f"Не длиннее {DICT_VALUE_MAX} символов"})
    return v


def normalize_kind(kind: Any) -> str:
    if kind not in KINDS:
        raise ValidationError({"kind": "Неизвестный справочник"})
    return kind


def normalize_color(value: Any) -> str | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if not isinstance(value, str) or not COLOR_RE.match(value.strip()):
        raise ValidationError({"color": "Цвет в формате #RRGGBB"})
    return value.strip().upper()


EXTRA_KEYS_MAX = 32
EXTRA_VALUE_MAX = 500


def _norm_extra_value(key: str, value: Any) -> Any:
    """One `extra` value: null (= delete), text, bool, finite number. Raises ValidationError."""
    if key == "era" and value is not None and value not in ERA_IDS:
        raise ValidationError({"extra.era": "Неизвестная эра"})
    if key == "login" and value is not None:
        if not isinstance(value, str):
            raise ValidationError({"extra.login": "Ожидается текст"})
        value = clean_text(value).strip() or None
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        value = clean_text(value)
        if len(value) > EXTRA_VALUE_MAX:
            raise ValidationError({f"extra.{key}": "Слишком длинное значение"})
        return value
    if isinstance(value, int):
        if abs(value) > SAFE_INT_MAX:
            raise ValidationError({f"extra.{key}": "Слишком большое число"})
        return value
    if isinstance(value, float):
        # NaN/Infinity are not JSON: they would poison every response carrying the item
        if not math.isfinite(value):
            raise ValidationError({f"extra.{key}": "Число должно быть конечным"})
        return value
    raise ValidationError({"extra": "Значения extra — только простые типы"})


def _norm_extra_key(key: Any) -> str:
    if not isinstance(key, str) or not key or len(key) > 64 or _CTRL_RE.search(key):
        raise ValidationError({"extra": "Некорректный ключ"})
    return key


def normalize_extra_patch(kind: str, extra: Any) -> dict[str, Any]:
    """Validate an `extra` patch (shallow merge; None value = delete key)."""
    if not isinstance(extra, dict):
        raise ValidationError({"extra": "Ожидается объект"})
    if len(extra) > EXTRA_KEYS_MAX:
        raise ValidationError({"extra": f"Не больше {EXTRA_KEYS_MAX} ключей"})
    out: dict[str, Any] = {}
    for key, value in extra.items():
        out[_norm_extra_key(key)] = _norm_extra_value(key, value)
    return out


def sanitize_extra(extra: Any) -> tuple[dict[str, Any], list[str]]:
    """Lenient `extra` for imports: keep the valid keys, report the dropped ones.

    Returns (clean extra without null values, dropped keys)."""
    if not isinstance(extra, Mapping):
        return {}, ([] if extra in (None, "", {}) else ["extra"])
    out: dict[str, Any] = {}
    dropped: list[str] = []
    for key, value in extra.items():
        if len(out) >= EXTRA_KEYS_MAX:
            dropped.append(str(key)[:64])
            continue
        try:
            k = _norm_extra_key(key)
            v = _norm_extra_value(k, value)
        except ValidationError:
            dropped.append(str(key)[:64])
            continue
        if v is not None:
            out[k] = v
    return out, dropped


def loose_bool(value: Any, default: bool) -> bool:
    """Lenient bool for imports: real bools, 0/1, «да/нет», true/false…; else `default`."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return default
    try:
        return _norm_bool(value)
    except _Invalid:
        return default


def normalize_dict_patch(kind: str, patch: Any) -> dict[str, Any]:
    if patch is None:
        return {}
    if not isinstance(patch, dict):
        raise ValidationError({"patch": "Ожидается объект"})
    out: dict[str, Any] = {}
    for key, value in patch.items():
        if key not in DICT_ITEM_KEYS:
            raise ValidationError({key: "Поле нельзя изменить"})
        if key == "color":
            out["color"] = normalize_color(value)
        elif key == "sort_order":
            try:
                out["sort_order"] = _norm_rank(value)
            except _Invalid:
                raise ValidationError({"sort_order": "Порядок должен быть числом"}) from None
        elif key in ("active", "final"):
            if not isinstance(value, bool):
                raise ValidationError({key: "Ожидается true/false"})
            out[key] = value
        elif key == "extra":
            out["extra"] = normalize_extra_patch(kind, value)
    return out


def merge_extra(old: Mapping[str, Any], patch: Mapping[str, Any]) -> dict[str, Any]:
    merged = dict(old)
    for k, v in patch.items():
        if v is None:
            merged.pop(k, None)
        else:
            merged[k] = v
    return merged
