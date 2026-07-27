"""Простой раннер финального скрипта

Прогоняет drivers.sql и algo.sql

Запуск:
    python3 run.py                          # → df_fte_all_combined.parquet
    python3 run.py --out result.parquet
    python3 run.py --scenario 1733_box      # другой сценарий из sql/
    python3 run.py --skip-drivers           # только algo (если витрина уже собрана)

Для полного релиза (8 сценариев + effects + viz) используй `run_all.py`.
"""
from __future__ import annotations

import argparse
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).parent
SQL_DIR = ROOT / "sql"
DEFAULT_SCENARIO = "all_combined"
_DROP_PAT = re.compile(r"^\s*drop\s+table\s+", re.IGNORECASE)


def split_statements(sql: str) -> list[str]:
    """SQL split по `;` — учитывает кавычки и комментарии."""
    stmts: list[str] = []
    cur: list[str] = []
    n, i = len(sql), 0
    in_q = in_lc = in_bc = False
    while i < n:
        c, nc = sql[i], sql[i + 1] if i + 1 < n else ""
        if in_lc:
            if c == "\n":
                in_lc = False
            cur.append(c)
            i += 1
            continue
        if in_bc:
            if c == "*" and nc == "/":
                in_bc = False
                cur += [c, nc]
                i += 2
                continue
            cur.append(c)
            i += 1
            continue
        if in_q:
            if c == "'":
                if nc == "'":
                    cur += [c, nc]
                    i += 2
                    continue
                in_q = False
            cur.append(c)
            i += 1
            continue
        if c == "-" and nc == "-":
            in_lc = True
            cur += [c, nc]
            i += 2
            continue
        if c == "/" and nc == "*":
            in_bc = True
            cur += [c, nc]
            i += 2
            continue
        if c == "'":
            in_q = True
            cur.append(c)
            i += 1
            continue
        if c == ";":
            s = "".join(cur).strip()
            if s:
                stmts.append(s)
            cur = []
            i += 1
            continue
        cur.append(c)
        i += 1
    tail = "".join(cur).strip()
    if tail:
        stmts.append(tail)
    return stmts


def first_line(stmt: str, n: int = 80) -> str:
    return stmt.lstrip().split("\n", 1)[0][:n]


def exec_stmt(td, stmt: str, idx: int, total: int) -> None:
    """Один statement. DROP-statements игнорируют 3807 (table not exist)."""
    is_drop = bool(_DROP_PAT.search(stmt))
    t0 = time.time()
    try:
        td.exec(sql=stmt, close_con=False)
    except Exception as e:
        if is_drop and "3807" in str(e):
            print(f"    [{idx:>3}/{total}] (3807 ignored) {first_line(stmt)}")
            return
        raise
    print(f"    [{idx:>3}/{total}] {first_line(stmt)} ({time.time() - t0:.1f}с)")


def main() -> int:
    p = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("--scenario", default=DEFAULT_SCENARIO,
                   help=f"имя сценария в sql/ (default: {DEFAULT_SCENARIO})")
    p.add_argument("--out", type=Path,
                   help="куда сохранить результат (default: data/df_fte_<scenario>.parquet)")
    p.add_argument("--skip-drivers", action="store_true",
                   help="пропустить drivers.sql (если витрина уже собрана)")
    args = p.parse_args()

    scen_dir = SQL_DIR / args.scenario
    drv = scen_dir / "drivers.sql"
    alg = scen_dir / "algo.sql"
    for path, label in [(drv, "drivers.sql"), (alg, "algo.sql")]:
        if not path.is_file():
            print(f"❌ {label} не найден: {path}", file=sys.stderr)
            return 2

    out = args.out or (ROOT / "data" / f"df_fte_{args.scenario}.parquet")
    out.parent.mkdir(parents=True, exist_ok=True)

    print(f"▸ drivers: {drv}")
    print(f"▸ algo:    {alg}")
    print(f"▸ out:     {out}")
    print()

    try:
        import db  # type: ignore[import-not-found]
    except ImportError:
        print("❌ нет библиотеки `db` (корпоративный Teradata-клиент).\n"
              "   Установи: pip install -e '.[db]'", file=sys.stderr)
        return 2

    t_start = time.time()
    td = db.Teradata()
    try:
        if args.skip_drivers:
            print("⏭  drivers.sql пропущен (--skip-drivers)")
        else:
            print("=== drivers.sql ===")
            drv_stmts = split_statements(drv.read_text(encoding="utf-8"))
            print(f"  {len(drv_stmts)} statements")
            for i, stmt in enumerate(drv_stmts, 1):
                exec_stmt(td, stmt, i, len(drv_stmts))
            print()

        print("=== algo.sql ===")
        alg_stmts = split_statements(alg.read_text(encoding="utf-8"))
        if not alg_stmts:
            print("❌ algo.sql пустой", file=sys.stderr)
            return 2
        print(f"  {len(alg_stmts)} statements ({len(alg_stmts) - 1} prep + 1 final SELECT)")
        # всё кроме последнего — exec; последний — забираем результат
        for i, stmt in enumerate(alg_stmts[:-1], 1):
            exec_stmt(td, stmt, i, len(alg_stmts))
        final = alg_stmts[-1]
        t0 = time.time()
        print(f"    [{len(alg_stmts):>3}/{len(alg_stmts)}] (final SELECT) "
              f"{first_line(final)}")
        df = td.exec(sql=final, close_con=False)
        print(f"  → {len(df):,} строк, {len(df.columns)} колонок "
              f"({time.time() - t0:.1f}с)")
    finally:
        try:
            td.close()
        except Exception:
            pass

    df.to_parquet(out, index=False)
    total = time.time() - t_start
    print()
    print(f"✓ Сохранено: {out}")
    print(f"  общее время: {total:.1f}с")
    if "fte_itog3" in df.columns:
        n_whs = df["whs_id"].nunique() if "whs_id" in df.columns else len(df)
        print(f"  Σ fte_itog3 = {df['fte_itog3'].sum():,.2f}  (по {n_whs:,} магазинам)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
