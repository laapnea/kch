#!/usr/bin/env python3
"""Данные статического демо (tracker/demo/index.html): настоящий демо-сид + немного «жизни» команды.

    python scripts/demo_data.py --anchor 2026-10-01 > data.json     (запускать из каталога tracker/)

Что делает (всё через код сервера, без своих упрощений):
  1. `kch_tracker.demo.build_demo(anchor)` загружается во временную SQLite-базу тем же путём
     `processor.apply_import` (import.replace), что и `serve --demo` / `demo-seed`;
  2. затем короткий сценарий правок команды за последние дни перед `anchor` проходит через
     `processor.execute_command` — тот же обработчик, что у `POST api/commands` (CAS по полям,
     closed_at, версии, журнал событий без пропусков seq);
  3. на stdout — JSON: задачи, справочники, ВСЕ события (с result/conflicts, как в таблице events),
     meta (next_task_num, last_import_seq, import_next_num) и версия трекера.

Детерминированно: при одном и том же `anchor` вывод байт-в-байт одинаковый (никакого «сейчас»).
Данные синтетические — настоящая Google-таблица здесь не участвует.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

TRACKER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRACKER_DIR))

from kch_tracker import __version__, db, demo, domain  # noqa: E402
from kch_tracker.processor import apply_import, execute_command  # noqa: E402

TZ = "Europe/Moscow"
FORMAT = 1


def seed_db(path: Path, anchor: date) -> None:
    """Create the demo database at `path`: the demo seed + the scripted edits (server code paths only)."""
    zi = ZoneInfo(TZ)

    def ts(days: int, hh: int, mm: int) -> str:
        """UTC timestamp of `anchor + days` at hh:mm Moscow time."""
        return domain.now_iso(datetime.combine(anchor + timedelta(days=days), time(hh, mm), tzinfo=zi))

    def d(days: int) -> str:
        return (anchor + timedelta(days=days)).isoformat()

    db.init_db(path)
    conn = db.connect(path)
    try:
        # 1. the real demo seed, imported 4 days before the anchor (the scripted edits follow it)
        with db.write_tx(conn):
            apply_import(conn, demo.build_demo(anchor), "demo", ts(-4, 8, 30), TZ)

        n = 0

        def run(actor: str, when: str, cmd: dict) -> dict:
            nonlocal n
            n += 1
            cmd = {"cmd_id": f"demo-{n:03d}", **cmd}
            with db.write_tx(conn):
                resp, _events = execute_command(conn, cmd, actor, True, now=when)
            if resp["result"] != "applied":
                raise SystemExit(f"demo script step {n} ({cmd}) → {resp['result']}: {resp.get('conflicts')}")
            return resp

        def upd(actor: str, when: str, task_id: str, **changes) -> dict:
            cur = db.get_task(conn, task_id)
            assert cur is not None, task_id
            return run(actor, when, {"type": "task.update", "task_id": task_id,
                                     "changes": {f: {"from": cur[f], "to": v} for f, v in changes.items()}})

        def create(actor: str, when: str, **data) -> dict:
            return run(actor, when, {"type": "task.create", "data": data})

        # 2. a few days of the team's work (status moves, progress notes, new tasks, reassignments)
        upd("Андрей", ts(-4, 10, 5), "T-14", status="Done")
        upd("Аида", ts(-4, 10, 40), "T-12", progress="Нашли причину пропусков, готовим исправление")
        upd("Иван", ts(-4, 11, 15), "T-1", status="In Progress", start_date=d(-4), end_date=d(10))
        upd("Катя", ts(-4, 12, 30), "T-13", progress="Модель собрана, проверяем на пяти гипермаркетах")
        upd("Юля", ts(-4, 14, 20), "T-45", status="Done")
        create("Соня", ts(-4, 15, 5), title="Подготовить данные для пилота в Казани", stream="КЧ ММ",
               type="AdHoc", owner="Соня", priority="2 - Средний", start_date=d(-4), end_date=d(3),
               deadline=d(3))
        upd("Артем", ts(-4, 16, 40), "T-6", status="In Progress", progress="Получили табель, сверяем")

        upd("Даня", ts(-3, 9, 50), "T-69", status="Done")
        upd("Андрей", ts(-3, 10, 30), "T-44", progress="План согласован с руководителем")
        upd("Саша", ts(-3, 11, 10), "T-10", status="In Progress", end_date=d(9))
        upd("Аида", ts(-3, 12, 0), "T-52", status="Done")
        upd("Иван", ts(-3, 13, 25), "T-51", deadline=d(5), comment="Перенесли: ждём доступ к витрине")
        upd("Катя", ts(-3, 14, 45), "T-73", owner="Андрей",
            comment="Блокер у смежной команды — передала Андрею, он с ними на связи")
        upd("Данила", ts(-3, 15, 30), "T-78", progress="Разобрали 12 запросов из 20")
        upd("Юля", ts(-3, 17, 10), "T-35", status="In Progress", progress="Доступ выдали, проверяем")

        create("Аида", ts(-2, 9, 40), title="Сравнить нагрузку смен до и после пилота", stream="КЧ МК",
               type="Расчет эффекта", owner="Аида", priority="1 - Высокий", start_date=d(-2),
               end_date=d(12), deadline=d(12), depends_on="T-81")
        upd("Андрей", ts(-2, 10, 15), "T-64", status="Review", progress="Скрипт бэкапа на ревью")
        upd("Соня", ts(-2, 11, 30), "T-57", deadline=d(4))
        upd("Иван", ts(-2, 12, 50), "T-11", status="Review")
        upd("Саша", ts(-2, 14, 5), "T-60", progress="Алерты настроены, осталось описание")
        upd("Артем", ts(-2, 15, 20), "T-66", status="Done")
        upd("Даня", ts(-2, 16, 0), "T-9", progress="Данные получены, считаем коэффициенты")
        upd("Катя", ts(-2, 17, 30), "T-63", status="Done")

        upd("Юля", ts(-1, 9, 30), "T-15", progress="Посчитали эффект для двух регионов")
        upd("Аида", ts(-1, 10, 10), "T-42", status="Review")
        upd("Андрей", ts(-1, 11, 0), "T-34", status="Cancelled",
            comment="Решили не переносить до конца квартала")
        upd("Иван", ts(-1, 11, 45), "T-1", progress="Собраны исходные данные")
        upd("Данила", ts(-1, 12, 40), "T-28", archived=True)
        upd("Саша", ts(-1, 14, 30), "T-50", status="Review")
        upd("Даня", ts(-1, 15, 50), "T-19", status="Done")
        upd("Катя", ts(-1, 16, 40), "T-53", start_date=d(2))
        upd("Артем", ts(-1, 18, 5), "T-46", deadline=d(6),
            progress="Ограничения согласованы, правим модель")
    finally:
        conn.close()


def dump(path: Path, anchor: date) -> dict:
    """Tasks, dicts, every event (with result / conflicts), meta — one consistent read transaction."""
    with db.read_tx(path) as conn:
        events = []
        for row in conn.execute("SELECT seq, ts, actor, type, entity_id, version, cmd_id, payload, "
                                "result, conflicts FROM events ORDER BY seq"):
            ev = db.event_from_row(tuple(row)[:8])
            ev["result"] = row[8]
            ev["conflicts"] = json.loads(row[9]) if row[9] else []
            events.append(ev)
        return {
            "format": FORMAT,
            "anchor": anchor.isoformat(),
            "tz": TZ,
            "version": __version__,
            "meta": {
                "next_task_num": int(db.get_meta(conn, "next_task_num") or 1),
                "last_import_seq": db.last_import_seq(conn),
                "import_next_num": int(db.get_meta(conn, "import_next_num") or 1),
            },
            "dicts": db.list_dicts(conn),
            "tasks": db.list_tasks(conn),
            "events": events,
        }


def build(anchor: date) -> dict:
    with tempfile.TemporaryDirectory(prefix="kch-demo-") as tmp:
        path = Path(tmp) / "demo.sqlite3"
        seed_db(path, anchor)
        return dump(path, anchor)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--anchor", help="дата, относительно которой построены демо-даты (ГГГГ-ММ-ДД); "
                                     "по умолчанию — сегодня в Europe/Moscow")
    args = ap.parse_args(argv)
    anchor = date.fromisoformat(args.anchor) if args.anchor else datetime.now(ZoneInfo(TZ)).date()
    data = build(anchor)
    sys.stdout.write(json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False))
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
