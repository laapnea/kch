"""Settings (SPEC §2): environment variables + explicit overrides.

Environment variables (keyword overrides of `load_settings` win over them):

  TRACKER_DATA_DIR            data directory (db + secret.key), default ./data
  TRACKER_DB                  database file, default <data dir>/tracker.sqlite3
  TRACKER_HOST / TRACKER_PORT listen address, default 0.0.0.0:8080
  TRACKER_PASSWORD            shared team password; empty → no password (VPN-only)
  TRACKER_SECRET              cookie HMAC key; empty → generated once into secret.key (0600)
  TRACKER_AUTH_HEADER         trusted SSO header (e.g. X-Remote-User), empty → off
  TRACKER_ADMINS              admin names, comma-separated; empty → everyone is admin
  TRACKER_TZ                  team time zone, default Europe/Moscow
  TRACKER_DEMO                1 → seed demo data into an EMPTY db (`serve --demo` too);
                              also serves the developer pages under /dev/
  TRACKER_COOKIE_SECURE       1 / 0 / empty = auto (by request scheme)
  TRACKER_FORWARDED_ALLOW_IPS proxies whose X-Forwarded-For / X-Forwarded-Proto are
                              trusted by `serve` (uvicorn proxy_headers): comma-separated
                              IPs / CIDRs, "*" = any peer. Default "127.0.0.1" (a reverse
                              proxy on the same host). "*" is safe ONLY when nothing but
                              the proxy can reach the port (e.g. docker compose publishing
                              it on 127.0.0.1): otherwise any client could spoof its IP and
                              the https scheme (→ Secure cookies, scheme-based logic).
  TRACKER_LOG_LEVEL           DEBUG / INFO / WARNING / ERROR / CRITICAL, default INFO:
                              level of the app's own loggers (kch_tracker.*) and uvicorn's
                              under `serve`. Secrets, cookies and passwords are never logged.
  TRACKER_DEV_PAGES           1 → serve the developer pages (static/dev/*, js/dev/*) even
                              without demo mode; otherwise they are 404 in production.
"""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, fields
from pathlib import Path
from typing import Any
from collections.abc import Iterable
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

SECRET_FILE = "secret.key"
DB_FILE = "tracker.sqlite3"


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    db_path: Path
    host: str = "0.0.0.0"
    port: int = 8080
    password: str | None = None
    secret: str = ""
    auth_header: str | None = None
    admins: frozenset[str] = frozenset()
    tz: str = "Europe/Moscow"
    demo: bool = False
    cookie_secure: bool | None = None
    # TRACKER_FORWARDED_ALLOW_IPS: proxies whose X-Forwarded-For/-Proto are
    # trusted by `serve` (comma-separated IPs/CIDRs, "*" = anyone). Default:
    # only a proxy on the same host.
    forwarded_allow_ips: str = "127.0.0.1"
    # TRACKER_LOG_LEVEL: level of the kch_tracker.* loggers (and uvicorn's) under `serve`.
    log_level: str = "INFO"
    # TRACKER_DEV_PAGES: serve static/dev/* (+ js/dev/*) outside demo mode.
    dev_pages: bool = False

    @property
    def dev_pages_enabled(self) -> bool:
        """Developer pages (/dev/…, js/dev/…) are served in demo mode or on request only."""
        return self.demo or self.dev_pages


LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")

_TRUE = {"1", "true", "yes", "on", "да"}
_FALSE = {"0", "false", "no", "off", "нет"}


def _parse_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    s = str(value).strip().lower()
    if s in _TRUE:
        return True
    if s in _FALSE or s == "":
        return False
    raise ValueError(f"not a boolean: {value!r}")


def _parse_opt_bool(value: Any) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    s = str(value).strip().lower()
    if s in ("", "auto", "none"):
        return None
    return _parse_bool(s)


def _parse_admins(value: Any) -> frozenset[str]:
    if value is None:
        return frozenset()
    if isinstance(value, str):
        items: Iterable[str] = value.split(",")
    else:
        items = value
    return frozenset(s.strip() for s in items if s and str(s).strip())


def _empty_to_none(value: Any) -> str | None:
    if value is None:
        return None
    s = str(value)
    return s if s.strip() else None


def load_or_create_secret(data_dir: Path) -> str:
    """Read data_dir/secret.key or create it once (mode 0600)."""
    path = data_dir / SECRET_FILE
    try:
        existing = path.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    except FileNotFoundError:
        pass
    data_dir.mkdir(parents=True, exist_ok=True)
    value = secrets.token_hex(32)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:  # created concurrently — use the winner's value
        return path.read_text(encoding="utf-8").strip()
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(value + "\n")
    try:
        os.chmod(path, 0o600)
    except OSError:  # pragma: no cover - exotic filesystems
        pass
    return value


def _check_log_level(value: Any) -> str:
    level = str(value or "").strip().upper() or "INFO"
    level = {"WARN": "WARNING", "FATAL": "CRITICAL"}.get(level, level)
    if level not in LOG_LEVELS:
        raise ValueError(f"TRACKER_LOG_LEVEL: ожидается один из {', '.join(LOG_LEVELS)}, а не {value!r}")
    return level


def _check_tz(value: Any) -> str:
    tz = str(value or "").strip() or "Europe/Moscow"
    try:
        ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError) as e:
        raise ValueError(f"TRACKER_TZ: неизвестный часовой пояс {tz!r}") from e
    return tz


def resolve_db_path(data_dir: str | Path | None = None, db_path: str | Path | None = None) -> Path:
    """Where the database is (same rules as load_settings), WITHOUT creating
    anything — for CLI commands that must not touch a missing data dir."""
    env = os.environ
    d = Path(data_dir if data_dir is not None else env.get("TRACKER_DATA_DIR", "./data")).expanduser()
    raw = db_path if db_path is not None else env.get("TRACKER_DB")
    return Path(raw).expanduser() if raw else d / DB_FILE


def load_settings(**overrides: Any) -> Settings:
    """Build Settings from TRACKER_* env vars; keyword overrides win over env.

    Accepted override keys are the Settings field names. `data_dir`/`db_path`
    may be str or Path; `admins` may be a comma-separated string or an iterable.
    """
    known = {f.name for f in fields(Settings)}
    unknown = set(overrides) - known
    if unknown:
        raise TypeError(f"unknown settings: {sorted(unknown)}")
    env = os.environ

    def pick(name: str, env_name: str, default: Any = None) -> Any:
        if name in overrides:
            return overrides[name]
        if env_name in env:
            return env[env_name]
        return default

    tz = _check_tz(pick("tz", "TRACKER_TZ", "Europe/Moscow"))  # fail fast, before any side effect
    log_level = _check_log_level(pick("log_level", "TRACKER_LOG_LEVEL", "INFO"))
    port = int(pick("port", "TRACKER_PORT", 8080))
    demo = _parse_bool(pick("demo", "TRACKER_DEMO", False))
    dev_pages = _parse_bool(pick("dev_pages", "TRACKER_DEV_PAGES", False))
    cookie_secure = _parse_opt_bool(pick("cookie_secure", "TRACKER_COOKIE_SECURE", None))
    data_dir = Path(pick("data_dir", "TRACKER_DATA_DIR", "./data")).expanduser()
    data_dir.mkdir(parents=True, exist_ok=True)
    db_raw = pick("db_path", "TRACKER_DB", None)
    db_path = Path(db_raw).expanduser() if db_raw else data_dir / DB_FILE
    db_path.parent.mkdir(parents=True, exist_ok=True)

    secret = _empty_to_none(pick("secret", "TRACKER_SECRET", None))
    if secret is None:
        secret = load_or_create_secret(data_dir)

    auth_header = _empty_to_none(pick("auth_header", "TRACKER_AUTH_HEADER", None))

    return Settings(
        data_dir=data_dir,
        db_path=db_path,
        host=str(pick("host", "TRACKER_HOST", "0.0.0.0")),
        port=port,
        password=_empty_to_none(pick("password", "TRACKER_PASSWORD", None)),
        secret=secret,
        auth_header=auth_header.strip() if auth_header else None,
        admins=_parse_admins(pick("admins", "TRACKER_ADMINS", None)),
        tz=tz,
        demo=demo,
        cookie_secure=cookie_secure,
        forwarded_allow_ips=(str(pick("forwarded_allow_ips", "TRACKER_FORWARDED_ALLOW_IPS", "") or "").strip()
                             or "127.0.0.1"),
        log_level=log_level,
        dev_pages=dev_pages,
    )
