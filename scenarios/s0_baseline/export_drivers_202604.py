"""Раннер: export_drivers_202604.sql → Teradata → Excel.

Прогоняет все стейтменты SQL-файла в ОДНОЙ сессии (volatile-таблицы живут
только внутри сессии), последний select забирает как DataFrame и кладёт
в Excel двумя листами:
  drivers     — как есть (строка = магазин)
  transposed  — драйверы строками, магазины колонками (удобно глазами)

Запуск с локалки:
    python3 export_drivers_202604.py
    python3 export_drivers_202604.py --out ../../data/kch_drivers_202604.xlsx
"""
import argparse
import sys
import time
from datetime import datetime
from pathlib import Path

import pandas as pd

HERE = Path(__file__).parent
ROOT = HERE.parent.parent  # kch_release_2026q2/
sys.path.insert(0, str(ROOT))

from prepare_dicts import _connect, _retry_reason_wait, _split_statements  # noqa: E402

SQL_PATH = HERE / "export_drivers_202604.sql"
OUT_DEFAULT = HERE / "kch_drivers_202604.xlsx"
RETRIES = 5


def _now() -> str:
    return datetime.now().strftime("%H:%M:%S")


def _exec(td_ref: list, sql: str):
    """Выполнить стейтмент с retry на throttle/abort.

    При abort сессия пересоздаётся — volatile-таблицы теряются, поэтому
    после переподключения прогоняем все предыдущие стейтменты заново
    (caller это делает через исключение SessionLost).
    """
    for attempt in range(RETRIES):
        try:
            return td_ref[0].exec(sql=sql, close_con=False)
        except Exception as e:
            rw = _retry_reason_wait(e)
            if rw and attempt < RETRIES - 1:
                reason, wait = rw
                print(f"    ↻ {reason}, retry через {wait}с (попытка {attempt + 2}/{RETRIES})")
                try:
                    td_ref[0].close()
                except Exception:
                    pass
                time.sleep(wait)
                td_ref[0] = _connect()
                raise SessionLost() from e
            raise


class SessionLost(Exception):
    """Сессия пересоздана после throttle/abort — volatile-таблицы утеряны."""


def run(out_path: Path) -> pd.DataFrame:
    stmts = _split_statements(SQL_PATH.read_text(encoding="utf-8"))
    print(f"[{_now()}] {SQL_PATH.name}: {len(stmts)} стейтментов")

    for restart in range(3):  # рестарт всей цепочки, если сессию убили посередине
        td_ref = [_connect()]
        df = None
        try:
            for i, stmt in enumerate(stmts, 1):
                head = " ".join(stmt.split())[:80]
                print(f"[{_now()}] {i:>2}/{len(stmts)}: {head}")
                t0 = time.time()
                res = _exec(td_ref, stmt)
                print(f"           ✓ {time.time() - t0:.1f}с")
                if isinstance(res, pd.DataFrame):
                    df = res
            break
        except SessionLost:
            print(f"[{_now()}] сессия потеряна — рестарт цепочки ({restart + 2}/3)")
            continue
        finally:
            try:
                td_ref[0].close()
            except Exception:
                pass
    else:
        raise RuntimeError("не удалось прогнать цепочку за 3 рестарта")

    if df is None or df.empty:
        raise RuntimeError("финальный select не вернул данных")

    df.columns = [str(c).lower() for c in df.columns]
    print(f"[{_now()}] результат: {df.shape[0]} строк × {df.shape[1]} колонок")

    tr = df.set_index("name").T
    tr.index.name = "driver"
    with pd.ExcelWriter(out_path, engine="openpyxl") as xl:
        df.to_excel(xl, sheet_name="drivers", index=False)
        tr.to_excel(xl, sheet_name="transposed")
        for sheet in xl.sheets.values():
            for col in sheet.columns:
                width = max(len(str(c.value)) if c.value is not None else 0 for c in col)
                sheet.column_dimensions[col[0].column_letter].width = min(width + 2, 40)
    print(f"[{_now()}] ✓ {out_path}")
    return df


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=OUT_DEFAULT, help="путь к xlsx")
    args = ap.parse_args()
    run(args.out.resolve())
