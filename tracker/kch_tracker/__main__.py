"""CLI: python -m kch_tracker <command> (SPEC §7)."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import __version__


def _settings(args: argparse.Namespace, **extra):
    from .config import load_settings

    overrides = {k: v for k, v in extra.items() if v is not None}
    if getattr(args, "data_dir", None):
        overrides["data_dir"] = args.data_dir
    return load_settings(**overrides)


def _print_json(obj) -> None:
    print(json.dumps(obj, ensure_ascii=False, indent=2, default=str))


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from .api import create_app

    settings = _settings(args, host=args.host, port=args.port, demo=True if args.demo else None)
    app = create_app(settings)
    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        proxy_headers=True,
        forwarded_allow_ips="*",
        timeout_graceful_shutdown=5,
        workers=1,
        log_level="info",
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
    parsed = xlsx_io.parse_workbook(src, tz=settings.tz)
    print("Сводка:")
    _print_json(parsed.summary)
    if parsed.warnings:
        print(f"\nПредупреждения ({len(parsed.warnings)}):")
        for w in parsed.warnings:
            print(f"  - {w}")
    if parsed.drift:
        print(f"\nРасхождения личных листов с «Бэклогом» ({len(parsed.drift)}):")
        for d in parsed.drift:
            print(f"  {d.get('task_id')} [{d.get('person')}] {d.get('field')}: "
                  f"бэклог={d.get('backlog')!r} лист={d.get('sheet')!r}")
    if args.dry_run:
        print("\n--dry-run: база не изменена.")
        return 0
    db.init_db(settings.db_path)
    with db.read_conn(settings.db_path) as conn:
        existing = db.count_tasks(conn)
    if existing and not args.replace:
        print(f"\nВ базе уже {existing} задач. Запустите с --replace, чтобы заменить "
              "(сервер должен быть остановлен).", file=sys.stderr)
        return 2

    def fn(conn):
        resp, _ = apply_import(conn, parsed, "import-xlsx", now_iso(), settings.tz)
        return resp

    resp = run_offline(settings.db_path, fn)
    print(f"\nИмпорт выполнен: задач {resp['summary'].get('tasks')}, событие seq={resp['seq']}.")
    for w in resp.get("warnings", []):
        print(f"  - {w}")
    return 0


def cmd_export_xlsx(args: argparse.Namespace) -> int:
    from . import db, xlsx_io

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

    settings = _settings(args)
    if not settings.db_path.exists():
        print(f"База не найдена: {settings.db_path}", file=sys.stderr)
        return 2
    dest = db.backup(settings.db_path, args.dir, keep=args.keep)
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

    settings = _settings(args)
    if not settings.db_path.exists():
        print(f"База не найдена: {settings.db_path}", file=sys.stderr)
        return 2
    db.init_db(settings.db_path)
    report = db.check_report(settings.db_path)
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
    args = build_parser().parse_args(argv)
    return int(args.func(args) or 0)


if __name__ == "__main__":
    sys.exit(main())
