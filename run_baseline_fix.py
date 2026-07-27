#!/usr/bin/env python3
"""Перезапуск s0_baseline на июне 2026 в ИЗОЛИРОВАННОМ namespace.

Зачем отдельный раннер, а не `run_all.py --only s0_baseline`:
  1. run_all.main() после сценария ВСЕГДА гонит effect_detailed + build_full_report.
     Они бы смешали новый baseline с 7 старыми сценариями (от 24.07, старый алгоритм)
     и перезаписали КЧ_релиз_2026Q2_отчёт.{html,docx,pptx} бессмысленными эффектами.
  2. Прогон затёр бы df_fte_baseline.parquet — то самое, с чем сравниваем.

Что делает этот скрипт:
  - генерит в _fix_build/ копии prepare_dicts.sql и сценария с подменёнными именами:
      store42.kch_dict_*            → store42.kch_dict2_*
      store42.retro_test45_d_baseline → ..._baseline_fix
      store42.tmp_prihods_baseline    → ..._baseline_fix
  - собирает НОВЫЙ комплект словарей в kch_dict2_* (старые kch_dict_* не трогаются)
  - гонит s0_baseline на month_id=202606
  - пишет data/df_fte_baseline_fix.parquet и data/df_full_baseline_fix.parquet

Ни один существующий файл в data/ и ни одна старая таблица в store42 не перезаписывается.

Запуск:
    python3 run_baseline_fix.py --dry     # только сборка + проверки, без Teradata
    python3 run_baseline_fix.py           # боевой прогон
"""
from __future__ import annotations

import argparse
import shutil
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).parent
BUILD = ROOT / "_fix_build"
DATA = ROOT / "data"

MONTH = 202606
WORKERS = 3
SCEN = "s0_baseline"
TAG = "baseline_fix"

DICT_OLD, DICT_NEW = "kch_dict_", "kch_dict2_"
RENAMES = [
    ("retro_test45_d_baseline", "retro_test45_d_baseline_fix"),
    ("tmp_prihods_baseline", "tmp_prihods_baseline_fix"),
]

# Полный прогон падает целиком редко, но ночью TDWM (02:00-06:00) может прибить
# сессию так, что внутренних retry×3 не хватит. Внешний цикл переживает это.
ATTEMPTS = 4
BACKOFF_S = 600


def log(msg: str) -> None:
    print(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


# ─────────────────────────────────────────────────────────────────────────────
# Сборка изолированных копий SQL
# ─────────────────────────────────────────────────────────────────────────────
def _rewrite(text: str) -> str:
    text = text.replace(DICT_OLD, DICT_NEW)
    for old, new in RENAMES:
        text = text.replace(old, new)
    return text


def build() -> None:
    if BUILD.exists():
        shutil.rmtree(BUILD)
    (BUILD / "scenarios" / SCEN).mkdir(parents=True)

    src_sql = (ROOT / "prepare_dicts.sql").read_text(encoding="utf-8")
    (BUILD / "prepare_dicts2.sql").write_text(_rewrite(src_sql), encoding="utf-8")

    for fn in ("drivers.sql", "algo.sql"):
        src = (ROOT / "scenarios" / SCEN / fn).read_text(encoding="utf-8")
        (BUILD / "scenarios" / SCEN / fn).write_text(_rewrite(src), encoding="utf-8")

    log(f"сборка готова → {BUILD.relative_to(ROOT)}/")


def verify() -> None:
    """Проверки на подмену имён. Падаем до Teradata, а не посреди прогона."""
    problems: list[str] = []
    files = [BUILD / "prepare_dicts2.sql"] + [
        BUILD / "scenarios" / SCEN / fn for fn in ("drivers.sql", "algo.sql")
    ]
    for f in files:
        t = f.read_text(encoding="utf-8")
        # 1. не осталось старых имён словарей
        for line_no, line in enumerate(t.split("\n"), 1):
            code = line.split("--")[0]
            if DICT_OLD in code:
                problems.append(f"{f.name}:{line_no} остался старый {DICT_OLD}")
            for old, _ in RENAMES:
                # старое имя без суффикса _fix
                if old in code and f"{old}_fix" not in code:
                    problems.append(f"{f.name}:{line_no} осталось старое имя {old}")
    # 2. новые имена реально появились
    dicts_sql = (BUILD / "prepare_dicts2.sql").read_text(encoding="utf-8")
    n_create = dicts_sql.count(f"create multiset table store42.{DICT_NEW}")
    if n_create < 17:
        problems.append(f"в prepare_dicts2.sql только {n_create} create словарей (ждём >=17)")
    drivers = (BUILD / "scenarios" / SCEN / "drivers.sql").read_text(encoding="utf-8")
    if f"store42.{DICT_NEW}" not in drivers:
        problems.append("drivers.sql не ссылается на новые словари")
    if "retro_test45_d_baseline_fix" not in (
        BUILD / "scenarios" / SCEN / "algo.sql"
    ).read_text(encoding="utf-8"):
        problems.append("algo.sql не ссылается на витрину _fix")

    if problems:
        for p in problems[:20]:
            log(f"  ✗ {p}")
        raise SystemExit(f"проверки не прошли ({len(problems)} шт) — прогон отменён")
    log(f"проверки имён пройдены: {n_create} словарей kch_dict2_*, витрина _fix")


def _wait_for(err) -> int | None:
    """Классификация ошибки → сколько ждать. Взято из wvm_2026/run_wvm.py.

    Покрывает то, чего нет в штатных ретраях этого проекта:
      8017 (AD/LDAP-блок) — run_all считает его обрывом связи и ждёт 90с вместо 600с,
                            prepare_dicts не ловит вообще;
      2982 (транзиент драйвера) — не ловит никто;
      3156 (CPU governor)  — prepare_dicts ловит, run_all нет.
    None = не ретраим.
    """
    s = str(err)
    if "8017" in s or "not logged on" in s:                     return 600  # AD-блокировка
    if "493" in s or "Hostname lookup" in s or "no such host" in s: return 120  # VPN лёг
    if "3156" in s:                                             return 60   # CPU governor
    if "3153" in s or "3134" in s:                              return 30   # throttle / TDWM abort
    if "2982" in s:                                             return 15   # No current row
    if any(x in s for x in ("Error 395", "3000", "08S01", "08003", "08000",
                            "Lost connection", "connection is already closed",
                            "Failure receiving message header",
                            "operation timed out", "Connection reset")):     return 20
    return None


def harden_retries(prepare_dicts, run_all) -> None:
    """Расширяем штатные ретраи классификацией из wvm — прогон идёт ночью без присмотра."""
    def _reason_wait(e):
        w = _wait_for(e)
        return (f"{str(e)[:48]}", w) if w is not None else None

    prepare_dicts._retry_reason_wait = _reason_wait
    prepare_dicts.RETRIES = 30          # было 12; окно выживания растёт до часов

    # run_all выбирает паузу как `90 if _is_conn_lost(e) else 30`, поэтому
    # «тяжёлые» классы (AD-блок, VPN, CPU governor) заводим под conn_lost → 90с.
    run_all._is_retryable = lambda e: _wait_for(e) is not None
    run_all._is_conn_lost = lambda e: (_wait_for(e) or 0) >= 60
    log("ретраи расширены (8017/493/3156/2982), prepare_dicts.RETRIES=30")


def patch_modules():
    """Переключаем prepare_dicts/run_all на изолированные копии."""
    sys.path.insert(0, str(ROOT))
    import prepare_dicts
    import run_all

    prepare_dicts.SQL_PATH = BUILD / "prepare_dicts2.sql"
    prepare_dicts.DICTS_DAILY = [
        (tbl.replace(DICT_OLD, DICT_NEW), name.replace(DICT_OLD, DICT_NEW))
        for tbl, name in prepare_dicts.DICTS_DAILY
    ]
    # КРИТИЧНО: без этого тяжёлые CREATE перестанут чанковаться по mod(whs_id,16)
    # и словари упадут на CPU governor (3156) / спуле (2646).
    prepare_dicts.HEAVY_CHUNKED = {
        t.replace(DICT_OLD, DICT_NEW) for t in prepare_dicts.HEAVY_CHUNKED
    }
    run_all.SCENARIOS_DIR = BUILD / "scenarios"

    assert all(DICT_NEW in t for t in prepare_dicts.HEAVY_CHUNKED), prepare_dicts.HEAVY_CHUNKED
    log(f"модули пропатчены: HEAVY_CHUNKED={sorted(prepare_dicts.HEAVY_CHUNKED)}")
    harden_retries(prepare_dicts, run_all)
    return prepare_dicts, run_all


def preflight_db() -> None:
    import db

    t = db.Teradata()
    t.exec(sql="sel 1", close_con=True)
    log("Teradata доступна (sel 1 прошёл)")


# ─────────────────────────────────────────────────────────────────────────────
def compare() -> None:
    import pandas as pd

    new_p, old_p = DATA / f"df_fte_{TAG}.parquet", DATA / "df_fte_baseline.parquet"
    if not old_p.exists():
        log("старого df_fte_baseline.parquet нет — сравнение пропущено")
        return
    new = pd.read_parquet(new_p)[["whs_id", "fte_itog3"]]
    old = pd.read_parquet(old_p)[["whs_id", "fte_itog3"]]
    m = old.merge(new, on="whs_id", suffixes=("_old", "_new"))
    d = m.fte_itog3_new.sum() - m.fte_itog3_old.sum()
    log("─" * 62)
    log(f"магазинов сопоставлено : {len(m):,} (было {len(old):,}, стало {len(new):,})")
    log(f"ΣFTE было              : {m.fte_itog3_old.sum():,.0f}")
    log(f"ΣFTE стало             : {m.fte_itog3_new.sum():,.0f}")
    log(f"Δ                      : {d:+,.0f} ({d / m.fte_itog3_old.sum() * 100:+.1f}%)")
    log(f"медиана было/стало     : {m.fte_itog3_old.median():.3f} → {m.fte_itog3_new.median():.3f}")
    log("(офлайн-прогноз был: 141 953 → ~123 400, −13.1%)")
    log("─" * 62)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry", action="store_true", help="только сборка и проверки, без Teradata")
    ap.add_argument("--workers", type=int, default=WORKERS)
    ap.add_argument("--month", type=int, default=MONTH)
    ap.add_argument("--skip-dicts", action="store_true", help="словари уже собраны — только сценарий")
    a = ap.parse_args()

    log(f"СТАРТ: {SCEN} month={a.month} workers={a.workers} tag={TAG}")
    build()
    verify()
    if a.dry:
        log("--dry: Teradata не трогаем, выходим")
        return 0

    prepare_dicts, run_all = patch_modules()
    preflight_db()

    # ─── 1. словари в kch_dict2_* ────────────────────────────────────────────
    if not a.skip_dicts:
        for att in range(1, ATTEMPTS + 1):
            log(f"=== prepare_dicts → kch_dict2_* (попытка {att}/{ATTEMPTS}) ===")
            try:
                rc = prepare_dicts.main(
                    workers=a.workers, skip_sql=False, skip_export=False,
                    refresh_refs=False,      # эталоны chrono_1/v_whs_attrs НЕ трогаем
                    resume=(att > 1),        # после падения — доливаем, не пересобираем
                )
                if rc == 0:
                    log("✓ словари собраны")
                    break
                log(f"✗ prepare_dicts вернул {rc}")
            except Exception:
                traceback.print_exc()
            if att == ATTEMPTS:
                log("✗ словари не собрались — прогон остановлен")
                return 1
            log(f"пауза {BACKOFF_S}с перед повтором")
            time.sleep(BACKOFF_S)

    # ─── 2. сценарий ─────────────────────────────────────────────────────────
    for att in range(1, ATTEMPTS + 1):
        log(f"=== {SCEN} → df_fte_{TAG}.parquet (попытка {att}/{ATTEMPTS}) ===")
        try:
            df = run_all.run_scenario(SCEN, TAG, a.month, workers=a.workers, save_full=True)
            out = DATA / f"df_fte_{TAG}.parquet"
            df.to_parquet(out, engine="pyarrow", index=False)
            log(f"✓ {out.name}: {len(df):,} строк, ΣFTE={df['fte_itog3'].sum():,.1f}")
            compare()
            log("ГОТОВО")
            return 0
        except Exception:
            traceback.print_exc()
            if att == ATTEMPTS:
                log("✗ сценарий не досчитался")
                return 1
            log(f"пауза {BACKOFF_S}с перед повтором")
            time.sleep(BACKOFF_S)
    return 1


if __name__ == "__main__":
    sys.exit(main())
