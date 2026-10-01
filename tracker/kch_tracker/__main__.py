"""CLI: python -m kch_tracker <command> (SPEC §7)."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import __version__


class CliError(Exception):
    """Printed as a one-line message; exit code 2 ("refused")."""


def _settings(args: argparse.Namespace, **extra):
    from .config import load_settings

    overrides = {k: v for k, v in extra.items() if v is not None}
    if getattr(args, "data_dir", None):
        overrides["data_dir"] = args.data_dir
    try:
        return load_settings(**overrides)
    except ValueError as e:  # bad TRACKER_TZ / TRACKER_PORT / boolean flag
        raise CliError(f"Ошибка настроек: {e}") from None


def _existing_db(args: argparse.Namespace) -> Path:
    """DB path for commands that need an EXISTING database — resolved without
    creating the data dir or secret.key when it is missing."""
    from .config import resolve_db_path

    path = resolve_db_path(getattr(args, "data_dir", None))
    if not path.is_file():
        raise CliError(f"База не найдена: {path}")
    return path


def _print_json(obj) -> None:
    print(json.dumps(obj, ensure_ascii=False, indent=2, default=str))


APP_LOG_FORMAT = "%(levelprefix)s %(name)s: %(message)s"


def serve_log_config(level: str) -> dict:
    """uvicorn's default logging config + the app's own `kch_tracker` logger.

    Without it only uvicorn's loggers have a handler: the app's INFO lines
    (startup summary, …) would vanish and warnings would go through logging's
    bare last-resort handler. Same stream as uvicorn's own messages (stderr),
    so they end up in the terminal, `docker compose logs` and journald alike.
    """
    import copy

    from uvicorn.config import LOGGING_CONFIG

    cfg = copy.deepcopy(LOGGING_CONFIG)
    cfg.setdefault("formatters", {})["kch"] = {
        "()": "uvicorn.logging.DefaultFormatter", "fmt": APP_LOG_FORMAT, "use_colors": None,
    }
    cfg.setdefault("handlers", {})["kch"] = {
        "formatter": "kch", "class": "logging.StreamHandler", "stream": "ext://sys.stderr",
    }
    cfg.setdefault("loggers", {})["kch_tracker"] = {"handlers": ["kch"], "level": level, "propagate": False}
    return cfg


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from .api import create_app

    from .config import check_startup

    settings = _settings(args, host=args.host, port=args.port, demo=True if args.demo else None,
                         forwarded_allow_ips=args.forwarded_allow_ips)
    try:
        # no password and no SSO outside demo mode → refused unless TRACKER_ALLOW_OPEN=1
        check_startup(settings)
    except ValueError as e:
        raise CliError(str(e)) from None
    app = create_app(settings)
    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        # X-Forwarded-For/-Proto are honoured only from these proxies (default:
        # same host). "*" would let any client spoof its IP and the https scheme.
        proxy_headers=True,
        forwarded_allow_ips=settings.forwarded_allow_ips,
        timeout_graceful_shutdown=5,
        workers=1,
        log_config=serve_log_config(settings.log_level),
        log_level=settings.log_level.lower(),
    )
    return 0


def cmd_import_xlsx(args: argparse.Namespace) -> int:
    from . import db, xlsx_io
    from .domain import now_iso
    from .processor import apply_import, run_offline

    settings = _settings(args)
    src = Path(args.path)
    if not src.is_file():
        print(f"Файл не найден: {src}", file=sys.stderr)
        return 2
    try:
        parsed = xlsx_io.parse_workbook(src, tz=settings.tz)
    except Exception as e:  # XlsxImportError, zip/XML errors, …
        raise CliError(f"Не удалось прочитать файл Excel: {e}") from None
    # a Russian, human-readable report (no JSON / English keys / Python reprs) — xlsx_io.format_import_report
    print("\n".join(xlsx_io.format_import_report(parsed.summary, parsed.warnings, parsed.drift)))
    if args.dry_run:
        print("\n--dry-run: база не изменена.")
        return 0
    db.init_db(settings.db_path)
    with db.read_conn(settings.db_path) as conn:
        existing = db.count_tasks(conn)
    if existing and not args.replace:
        n10, n100 = existing % 10, existing % 100
        word = "задача" if n10 == 1 and n100 != 11 else "задачи" if 2 <= n10 <= 4 and not 12 <= n100 <= 14 else "задач"
        print(f"\nВ базе уже {existing} {word}. Запустите с --replace, чтобы заменить "
              "(сервер должен быть остановлен).", file=sys.stderr)
        return 2

    def fn(conn):
        resp, _ = apply_import(conn, parsed, "import-xlsx", now_iso(), settings.tz)
        return resp

    resp = run_offline(settings.db_path, fn)
    print(f"\nИмпорт выполнен: задач — {resp['summary'].get('tasks')}, номер события {resp['seq']}.")
    for w in resp.get("warnings", []):
        print(f"  - {w}")
    return 0


def cmd_export_xlsx(args: argparse.Namespace) -> int:
    from . import db, xlsx_io

    _existing_db(args)
    settings = _settings(args)
    db.init_db(settings.db_path)
    tasks, dicts, _ = db.snapshot(settings.db_path)
    today = datetime.now(ZoneInfo(settings.tz)).date()
    from .api import build_xlsx

    data = build_xlsx(xlsx_io, tasks, dicts, today=today, include_archived=not args.no_archived,
                      tz=settings.tz)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    print(f"Экспортировано задач: {len(tasks) if not args.no_archived else sum(1 for t in tasks if not t['archived'])} → {out}")
    return 0


def cmd_backup(args: argparse.Namespace) -> int:
    from . import db

    path = _existing_db(args)
    dest = db.backup(path, args.dir, keep=args.keep)
    integrity = db.integrity_check(dest)
    print(f"Бэкап: {dest} (integrity: {', '.join(integrity)})")
    return 0 if integrity == ["ok"] else 1


def cmd_demo_seed(args: argparse.Namespace) -> int:
    from . import demo

    settings = _settings(args)
    resp = demo.seed(settings.db_path, tz=settings.tz, replace=args.replace)
    if resp is None:
        print("В базе уже есть задачи. Запустите с --replace, чтобы заменить демо-данными.",
              file=sys.stderr)
        return 2
    print(f"Демо-данные загружены: задач {resp['summary']['tasks']}, seq={resp['seq']}.")
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    from . import db

    path = _existing_db(args)
    db.init_db(path)
    report = db.check_report(path)
    print(f"integrity_check: {', '.join(report['integrity'])}")
    print(f"задач: {report['tasks']}, seq: {report['seq']}, next_task_num: {report['next_task_num']}")
    if report["dangling"]:
        print(f"Ссылки на отсутствующие значения справочников ({len(report['dangling'])}):")
        for d in report["dangling"]:
            print(f"  {d['task_id']}: {d['field']} = {d['value']!r}")
    else:
        print("Висячих ссылок на справочники нет.")
    if report["final_without_closed_at"]:
        print("Финальный статус без closed_at: " + ", ".join(report["final_without_closed_at"]))
    for p in report["problems"]:
        print(f"ПРОБЛЕМА: {p}")
    print("OK" if report["ok"] else "Есть проблемы")
    return 0 if report["ok"] else 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="kch-tracker", description=f"КЧ Трекер {__version__}")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--data-dir", help="каталог данных (иначе TRACKER_DATA_DIR или ./data)")
    sub = p.add_subparsers(dest="command", required=True, metavar="command")

    s = sub.add_parser("serve", help="запустить веб-сервер")
    s.add_argument("--host", default=None)
    s.add_argument("--port", type=int, default=None)
    s.add_argument("--demo", action="store_true", help="засеять демо-данные, если база пуста")
    s.add_argument("--forwarded-allow-ips", default=None,
                   help="IP/подсети прокси, которым верить в X-Forwarded-For/-Proto "
                        "(иначе TRACKER_FORWARDED_ALLOW_IPS или 127.0.0.1)")
    s.set_defaults(func=cmd_serve)

    s = sub.add_parser("import-xlsx", help="импорт из выгрузки Google Sheets (сервер остановлен!)")
    s.add_argument("path")
    s.add_argument("--replace", action="store_true", help="заменить существующие задачи")
    s.add_argument("--dry-run", action="store_true", help="только разобрать и показать сводку")
    s.set_defaults(func=cmd_import_xlsx)

    s = sub.add_parser("export-xlsx", help="экспорт в Excel")
    s.add_argument("out")
    s.add_argument("--no-archived", action="store_true", help="без архивных задач")
    s.set_defaults(func=cmd_export_xlsx)

    s = sub.add_parser("backup", help="онлайн-бэкап базы (можно при работающем сервере)")
    s.add_argument("dir")
    s.add_argument("--keep", type=int, default=30, help="сколько последних бэкапов хранить")
    s.set_defaults(func=cmd_backup)

    s = sub.add_parser("demo-seed", help="загрузить синтетические демо-задачи")
    s.add_argument("--replace", action="store_true")
    s.set_defaults(func=cmd_demo_seed)

    s = sub.add_parser("check", help="integrity_check + висячие ссылки на справочники")
    s.set_defaults(func=cmd_check)
    return p


def main(argv: list[str] | None = None) -> int:
    """Exit codes: 0 ok; 1 `check` found problems / backup failed its
    integrity check; 2 refused (bad settings, `serve` without TRACKER_PASSWORD /
    TRACKER_AUTH_HEADER outside demo mode and without TRACKER_ALLOW_OPEN=1,
    missing file or DB, unreadable workbook, DB already has tasks without --replace)."""
    args = build_parser().parse_args(argv)
    try:
        return int(args.func(args) or 0)
    except CliError as e:
        print(str(e), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
