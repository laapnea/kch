"""End-to-end runner релиза 2026Q2.

Шаги:
  1. Если data/kch_dict_*.parquet отсутствуют → `prepare_dicts.py` (Teradata → 19 parquet)
  2. Прогон 8 сценариев из scenarios/sN/ → data/df_fte_<tag>.parquet
  3. `effects.py`     → release_effects.xlsx
  4. `viz_effects.py` → viz/*.png

Запуск:
    python3 run_all.py                              # auto-prepare-dicts если нужно + всё
    python3 run_all.py --month 202605
    python3 run_all.py --only s0_baseline s7_all_combined
    python3 run_all.py --skip-prog                  # parquets уже есть → effects + viz
    python3 run_all.py --force-prepare-dicts        # пересобрать dict'ы даже если есть
"""
import argparse
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import pandas as pd

# Параллельность для chunked INSERT (макс. 3 — лимит TDWM)
CHUNK_WORKERS = 2
CHUNK_RETRY_THROTTLE = 4
THROTTLE_WAIT_S = 30

ROOT = Path(__file__).parent
SCENARIOS_DIR = ROOT / "scenarios"
DATA = ROOT / "data"

# (scenario_dir, parquet_tag) — должно совпадать с effects.SCENARIOS
SCENARIOS = [
    ("s0_baseline",         "baseline"),
    ("s1_1431_showbox",     "1431"),
    ("s2_1475_local",       "1475"),
    ("s3_1476_items",       "1476"),
    ("s4_1708_window",      "1708"),
    ("s5_1733_box",         "1733"),
    ("s5a_1731_forecast",   "1731_frcst"),
    ("s6_kassa_4_3",         "kassa43"),     # Касса: 4.3 сек/шт на act 278 (искл. алко/табак). s6b снят методологом.
    ("s7_all_combined",     "all"),        # ИТОГ БЕЗ 1708 (4 правки)
    ("s7b_all_1708_window", "all_1708"),   # ИТОГ С 1708 окно 4 нед (5 правок)
]

# Sanity / опциональные прогоны — НЕ участвуют в дефолтном "all", считаются
# только при явном --only <name>. Парная sanity-проверка HRCORECB-1708:
# s0b_baseline_sanity и s4b_1708_sanity ОБА используют одно и то же фикс.
# окно date '2026-04-01'..'2026-04-30'. Ожидание Δ(s4b − s0b) ≈ 0 — это
# подтверждает, что сама подмена интервала в 1708 не имеет побочных эффектов.
# Запуск: python3 run_all.py --only s0b_baseline_sanity s4b_1708_sanity
EXTRA_SCENARIOS = [
    ("s0b_baseline_sanity", "baseline_sanity"),
    ("s4b_1708_sanity",     "1708_sanity"),
]


def _split_statements(sql: str) -> list[str]:
    """SQL split по `;` с учётом кавычек и комментариев (тот же, что в run_kch/pipeline.py)."""
    stmts, cur, n, i = [], [], len(sql), 0
    in_q = in_lc = in_bc = False
    while i < n:
        c, nc = sql[i], sql[i + 1] if i + 1 < n else ""
        if in_lc:
            if c == "\n": in_lc = False
            cur.append(c); i += 1; continue
        if in_bc:
            if c == "*" and nc == "/": in_bc = False; cur += [c, nc]; i += 2; continue
            cur.append(c); i += 1; continue
        if in_q:
            if c == "'":
                if nc == "'": cur += [c, nc]; i += 2; continue
                in_q = False
            cur.append(c); i += 1; continue
        if c == "-" and nc == "-": in_lc = True; cur += [c, nc]; i += 2; continue
        if c == "/" and nc == "*": in_bc = True; cur += [c, nc]; i += 2; continue
        if c == "'": in_q = True; cur.append(c); i += 1; continue
        if c == ";":
            s = "".join(cur).strip()
            if s: stmts.append(s)
            cur = []; i += 1; continue
        cur.append(c); i += 1
    s = "".join(cur).strip()
    if s: stmts.append(s)
    return stmts


# Permanent table = create [multiset] table store42.X.
# Volatile исключены — они sandbox'нутся в сессии и не остаются.
_PERM_TABLE_PAT = re.compile(
    r"create\s+(?:multiset\s+)?table\s+(store42\.[a-z0-9_]+)",
    re.IGNORECASE,
)

# Маркер `-- PHASE2_CHUNK <name> <n>` ставится генератором (chunking.py)
# перед каждым chunked INSERT. По этому маркеру парсер _build_run_groups
# отличает параллелизируемые INSERT от остальных statements.
_CHUNK_PAT = re.compile(r"--\s*PHASE2_CHUNK\b", re.IGNORECASE)

# DROP TABLE в любом statement — нужно игнорировать 3807 (объект не существует).
# В scenarios SQL есть cleanup-блоки -- PHASE4_CLEANUP_START, где дропаются
# tmp/volatile таблицы которые могут не существовать (баг в генераторе release).
_DROP_PAT = re.compile(r"^\s*drop\s+table\s+", re.IGNORECASE)


def _permanent_tables_in_sql(sql: str) -> list[str]:
    """Все store42.<table> которые создаёт SQL — будут pre-drop'нуты до запуска.

    Returns unique list — порядок сохраняется (dict.fromkeys).
    """
    return list(dict.fromkeys(_PERM_TABLE_PAT.findall(sql.lower())))


def _safe_drop(td, table: str) -> None:
    """DROP TABLE с игнором 3807 (объект не существует)."""
    try:
        td.exec(sql=f"drop table {table}", close_con=False)
        print(f"    ↷ dropped {table}")
    except Exception as e:
        if "3807" in str(e):
            return
        raise


def _exec_stmt(td, stmt: str, reconnect=None, retries: int = 12):
    """exec одного statement в сессии td. Возвращает живую сессию (может стать
    НОВОЙ после reconnect — вызывающий обязан присвоить: td = _exec_stmt(td, s, rc)).
    - DROP игнорят 3807 (cleanup может дропать несуществующее).
    - На обрыв связи / throttle / abort (если задан reconnect): переподключаемся и
      повторяем; для CREATE перед повтором дропаем целевую таблицу (вдруг сервер
      успел её создать до обрыва — иначе словим 3803)."""
    is_drop = bool(_DROP_PAT.search(stmt))
    for attempt in range(retries):
        try:
            td.exec(sql=stmt, close_con=False)
            return td
        except Exception as e:
            if is_drop and "3807" in str(e):
                return td  # ожидаемая ошибка для cleanup DROP
            if _is_retryable(e) and reconnect is not None and attempt < retries - 1:
                why = ("обрыв связи" if _is_conn_lost(e)
                       else "throttle" if _is_throttle(e) else "abort (TDWM)")
                print(f"    ↻ {why} ({str(e)[:48]}…) — reconnect+retry ({attempt + 2}/{retries})")
                try: td.close()
                except Exception: pass
                time.sleep(90 if _is_conn_lost(e) else THROTTLE_WAIT_S)
                td = reconnect()
                m = _CREATE_TBL_PAT.search(stmt)
                if m:
                    try: td.exec(sql=f"drop table {m.group(1)}", close_con=False)
                    except Exception: pass
                continue
            raise
    return td


def _exec_query(td, stmt: str, reconnect=None, retries: int = 12):
    """Как _exec_stmt, но для SELECT — возвращает (td, DataFrame)."""
    for attempt in range(retries):
        try:
            return td, td.exec(sql=stmt, close_con=False)
        except Exception as e:
            if _is_retryable(e) and reconnect is not None and attempt < retries - 1:
                print(f"    ↻ обрыв на SELECT ({str(e)[:48]}…) — reconnect+retry ({attempt + 2}/{retries})")
                try: td.close()
                except Exception: pass
                time.sleep(90 if _is_conn_lost(e) else THROTTLE_WAIT_S)
                td = reconnect()
                continue
            raise


def _build_run_groups(sql: str) -> list[tuple[str, list[str]]]:
    """Разбивает SQL на чередующиеся группы для смешанного seq+par прогона.

    Каждая scenario drivers.sql имеет такую структуру (порядок ВАЖЕН):
      [seq] CREATE empty tmp_prihods_<tag>           ┐
      [par] 16 × INSERT (chunked, mod whs_id 16)     │ группа 1
      [seq] CREATE другие CTE: whs/indic/...         │
      [seq] CREATE empty tmp_fact_inc_<tag>          │ (только s5/s7)
      [par] 16 × INSERT (fact_inc, chunked)          │
      [seq] CREATE retro_test45_d_<tag>              ┘
      [seq] ... algo statements

    par-группа параллелится через ThreadPoolExecutor (каждый chunk в
    своей сессии). seq-группа крутится в одной сессии последовательно.
    Между группами сессия закрывается/открывается — освобождает TDWM-слот.
    """
    groups: list[tuple[str, list[str]]] = []
    cur_kind: str | None = None
    cur: list[str] = []
    for stmt in _split_statements(sql):
        is_chunk = bool(_CHUNK_PAT.search(stmt)) and "insert into" in stmt.lower()
        kind = "par" if is_chunk else "seq"
        if kind != cur_kind:
            if cur:
                groups.append((cur_kind, cur))
            cur_kind = kind
            cur = []
        cur.append(stmt)
    if cur:
        groups.append((cur_kind, cur))
    return groups


def _is_throttle(e: Exception) -> bool: return "3153" in str(e)
def _is_aborted(e: Exception) -> bool: return "3134" in str(e)  # ABORT SESSION (TDWM watchdog)
def _is_conn_lost(e: Exception) -> bool:
    # Обрыв TCP/VPN: Error 395 / 08S01 / read timeout / reset; 493 = VPN лёг (hostname lookup).
    s = str(e)
    return ("Error 395" in s or "08S01" in s or "Failure receiving message header" in s
            or "operation timed out" in s or "Connection reset" in s or "Error 8017" in s
            or "Error 493" in s or "08000" in s or "Hostname lookup failed" in s or "no such host" in s)
def _is_retryable(e: Exception) -> bool:
    return _is_throttle(e) or _is_aborted(e) or _is_conn_lost(e)

# целевая таблица CREATE — чтобы дропнуть недосозданную перед повтором
_CREATE_TBL_PAT = re.compile(
    r"create\s+(?:multiset\s+|set\s+|volatile\s+|global\s+temporary\s+)*table\s+([\w.]+)",
    re.IGNORECASE)


def _run_one_chunk(stmt: str, idx: int) -> dict:
    """Один chunked INSERT в своей сессии. Retry на throttle (3153) и abort (3134)."""
    import db
    last_err = ""
    for attempt in range(CHUNK_RETRY_THROTTLE):
        td = None
        try:
            td = db.Teradata()
            td.exec(sql="sel 1", close_con=False)
            t0 = time.time()
            td.exec(sql=stmt, close_con=False)
            suffix = f" (retry #{attempt})" if attempt else ""
            return {"idx": idx, "status": "ok", "duration_s": round(time.time() - t0, 1), "note": suffix}
        except Exception as e:
            last_err = str(e)[:200]
            if _is_retryable(e) and attempt < CHUNK_RETRY_THROTTLE - 1:
                reason = "throttle" if _is_throttle(e) else "aborted (TDWM)"
                print(f"    ↻ chunk #{idx:>2}: {reason}, retry через {THROTTLE_WAIT_S}с (попытка {attempt + 2}/{CHUNK_RETRY_THROTTLE})")
                time.sleep(THROTTLE_WAIT_S)
                continue
            return {"idx": idx, "status": "fail", "error": last_err}
        finally:
            try:
                if td: td.close()
            except Exception: pass
    return {"idx": idx, "status": "fail", "error": last_err}


def _run_parallel_chunks(chunks: list[str], workers: int) -> bool:
    """Параллельный прогон chunks. True если все OK."""
    print(f"  PAR: {len(chunks)} chunks × {workers} воркеров")
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_run_one_chunk, s, i) for i, s in enumerate(chunks)]
        results = []
        for f in as_completed(futures):
            r = f.result()
            results.append(r)
            if r["status"] == "ok":
                print(f"    ✓ chunk #{r['idx']:>2}: {r['duration_s']:.1f}s")
            else:
                print(f"    ✗ chunk #{r['idx']:>2}: {r.get('error', '')}")
    ok = sum(1 for r in results if r["status"] == "ok")
    print(f"  PAR: {ok}/{len(results)} OK")
    return ok == len(results)


def run_scenario(scenario_dir: str, tag: str, month_id: int,
                 workers: int = CHUNK_WORKERS,
                 save_full: bool = False) -> pd.DataFrame:
    """Прогон одного сценария end-to-end.

    Шаги:
      1. Pre-drop: дропает все permanent-таблицы, которые SQL будет создавать
         (с игнором 3807) — защищает от ошибки 3803 после рестарта.
      2. drivers.sql прогоняется группами (seq + par) — chunked INSERT
         параллелится.
      3. algo.sql прогоняется последовательно; последний statement = SELECT,
         его результат — итоговый DataFrame с FTE на магазин.
      4. Post-cleanup (всегда, в finally): ещё раз дропает intermediate-таблицы,
         чтобы не засорять Teradata и не упасть на следующий прогон.

    Args:
        scenario_dir: имя папки сценария (например, "s0_baseline")
        tag: тег витрины (например, "baseline" → store42.retro_test45_d_baseline)
        month_id: на какой месяц считаем (YYYYMM, например 202604)
        workers: воркеров для параллельного прогона chunked INSERT (1-3)

    Returns:
        DataFrame с колонками whs_id, name, code, day_id, fte_itog3 на каждый
        магазин на 1-е число месяца month_id.
    """
    import db

    sql_dir = SCENARIOS_DIR / scenario_dir
    drivers = (sql_dir / "drivers.sql").read_text(encoding="utf-8")
    algo = (sql_dir / "algo.sql").read_text(encoding="utf-8")
    # Подменяем месяц в algo — единственное место которое зависит от
    # конкретного периода расчёта. В algo конкретный month_id может стоять
    # в фильтре после `where`, `and` или просто `where 1=1 and month_id=...`.
    # Подменяем ВСЕ числовые присвоения month_id (обычно их 1, но это
    # подстраховка на случай нескольких блоков фильтрации).
    algo = re.sub(r"(\bmonth_id\s*=\s*)\d{6}\b", rf"\g<1>{month_id}", algo)

    perm_tables = _permanent_tables_in_sql(drivers + "\n" + algo)
    drivers_groups = _build_run_groups(drivers)
    algo_stmts = _split_statements(algo)

    # Имя витрины зависит от сценария: обычно store42.retro_test45_d_<tag>, но
    # s7_all_combined использует store42.kch_data_d_baseline (прод-схема). Берём
    # реальное имя из FROM в algo, иначе fallback на шаблон.
    mv = re.search(r"store42\.(?:retro_test45_d_\w+|kch_data_d_\w+)", algo, re.IGNORECASE)
    vitrina = mv.group(0) if mv else f"store42.retro_test45_d_{tag}"

    def _reconnect():
        for att in range(6):
            try:
                t = db.Teradata(); t.exec(sql="sel 1", close_con=False); return t
            except Exception as e:
                if _is_retryable(e) and att < 5:
                    print(f"    ↻ reconnect ({str(e)[:40]}…) — жду {THROTTLE_WAIT_S}с ({att + 2}/6)")
                    time.sleep(THROTTLE_WAIT_S); continue
                raise

    td = _reconnect()
    try:
        # ─── Pre-drop (через ретрай: переживает обрыв VPN) ────────────────────
        if perm_tables:
            print(f"  pre-drop {len(perm_tables)} permanent таблиц:")
            for t in perm_tables:
                td = _exec_stmt(td, f"drop table {t}", _reconnect)

        # ─── drivers.sql: seq → par → seq → par → seq ... ─────────────────────
        for kind, stmts in drivers_groups:
            if kind == "seq":
                print(f"  SEQ: {len(stmts)} statements")
                for s in stmts:
                    td = _exec_stmt(td, s, _reconnect)  # reconnect+retry на обрыв/throttle
            else:  # par
                # закрываем главную сессию на время parallel, освобождаем слот
                td.close()
                td = None
                if not _run_parallel_chunks(stmts, workers):
                    raise RuntimeError(f"chunks упали в {scenario_dir}")
                td = db.Teradata()

        # ─── algo.sql: всё последовательно, последний SELECT → DataFrame ──────
        print(f"  algo.sql: {len(algo_stmts)} statements")
        for s in algo_stmts[:-1]:
            td = _exec_stmt(td, s, _reconnect)
        td, df = _exec_query(td, algo_stmts[-1], _reconnect)
        df.columns = [c.lower() for c in df.columns]

        # ─── (опц.) сохранить ПОЛНУЮ витрину <vitrina> → df_full ─────────────
        # Нужно для breakdowns.py — подрайверная раскладка по 60+ полям
        # (*_qnty, *_sku, *_kor, prod_q, srp_cnt и т.д.). НЕ фатально: df_fte
        # (результат) уже посчитан — потеря бонусного df_full не должна ронять
        # сценарий и терять основной результат.
        if save_full:
            try:
                td, df_full = _exec_query(td, f"select * from {vitrina}", _reconnect)
                df_full.columns = [c.lower() for c in df_full.columns]
                full_path = DATA / f"df_full_{tag}.parquet"
                df_full.to_parquet(full_path, engine="pyarrow", index=False)
                print(f"  ✓ df_full_{tag}.parquet: {len(df_full)} строк × "
                      f"{len(df_full.columns)} колонок  (из {vitrina})")
            except Exception as e:
                print(f"  ⚠ df_full_{tag} не сохранён ({str(e)[:60]}…) — df_fte цел, продолжаем")
        return df
    finally:
        # Post-cleanup: дропаем intermediate, освобождаем Teradata-квоту
        try:
            if td is None:
                td = db.Teradata()
            for t in perm_tables:
                _safe_drop(td, t)
        except Exception:
            pass
        try:
            if td: td.close()
        except Exception: pass


REFS = ["v_whs_attrs.parquet", "chrono_1.parquet"]
DICTS = [
    "kch_dict_whs.parquet", "kch_dict_shb.parquet", "kch_dict_indic.parquet",
    "kch_dict_sku_in_rest.parquet", "kch_dict_txns.parquet",
]


def _need_prepare_dicts() -> bool:
    """True если хотя бы одного kch_dict_*.parquet не хватает."""
    return any(not (DATA / f).exists() for f in DICTS)


def _print_preflight(skip_prog: bool, force_prepare: bool, refresh_refs: bool, scenarios: list) -> None:
    """Печать что будет сделано до начала (защита от случайных перезаписей)."""
    print("=" * 70)
    print("PRE-FLIGHT PLAN")
    print("=" * 70)
    has_dicts = all((DATA / f).exists() for f in DICTS)
    will_prep = force_prepare or (not skip_prog and not has_dicts)
    print(f"  data/ существует:        {DATA.exists()}")
    print(f"  kch_dict_*.parquet есть: {has_dicts}")
    print(f"  v_whs_attrs.parquet есть: {(DATA / 'v_whs_attrs.parquet').exists()}")
    print(f"  chrono_1.parquet есть:    {(DATA / 'chrono_1.parquet').exists()}")
    print()
    print(f"  Будет ПЕРЕЗАПИСАНО:")
    print(f"    [{'X' if will_prep else ' '}] 17 kch_dict_*.parquet (актуальные приходы за окно)")
    print(f"    [{'X' if refresh_refs else ' '}] chrono_1.parquet     (ЭТАЛОН методологии — обычно не трогаем)")
    print(f"    [{'X' if refresh_refs else ' '}] v_whs_attrs.parquet  (атрибуты магазинов)")
    if not skip_prog:
        print(f"    [X] {len(scenarios)} df_fte_*.parquet — РЕЗУЛЬТАТЫ прогона (всегда перезаписываются)")
    print(f"    [X] release_effects.xlsx, viz/*.png")
    print("=" * 70)
    # Warning если parquet'ы есть, но force-prepare не указан — после refactor baseline-окно поменялось
    if has_dicts and not force_prepare and not skip_prog:
        print()
        print("⚠ ВНИМАНИЕ: kch_dict_*.parquet есть, но НЕ пересобраны после refactor baseline-окна.")
        print("   После правок (этап A) — окно сменилось с rolling 30d на baseline (MONTH_ID_FIRST_DAY).")
        print("   Чтобы scenarios считались на ПРАВИЛЬНЫХ dict'ах, запустите:")
        print("     python3 run_all.py --force-prepare-dicts")
        print("   (или сейчас Ctrl+C и перезапустите с этим флагом)")
        print("=" * 70)
    print()


def main(month_id: int, only: list[str] | None, skip_prog: bool, force_prepare: bool,
         workers: int = CHUNK_WORKERS, refresh_refs: bool = False) -> None:
    DATA.mkdir(exist_ok=True)
    # Дефолт — основные SCENARIOS. С --only можно подтянуть и EXTRA (s4b и т.п.).
    if only:
        pool = SCENARIOS + EXTRA_SCENARIOS
        scenarios = [(d, t) for d, t in pool if d in only]
    else:
        scenarios = list(SCENARIOS)
    _print_preflight(skip_prog, force_prepare, refresh_refs, scenarios)

    # ─── 1. prepare_dicts (если нужно) ───────────────────────────────────────
    need_prepare = force_prepare or (not skip_prog and _need_prepare_dicts())
    if need_prepare:
        print("=== prepare_dicts.py → data/*.parquet ===")
        import prepare_dicts
        rc = prepare_dicts.main(workers=workers, skip_sql=False, skip_export=False,
                                refresh_refs=refresh_refs)
        if rc != 0:
            print("✗ prepare_dicts упал — прерываю")
            return

    # ─── 2. Прогон сценариев ─────────────────────────────────────────────────
    # Сценарии с save_full=True дополнительно сохраняют ПОЛНУЮ витрину
    # store42.retro_test45_d_<tag> → data/df_full_<tag>.parquet (~1 MB).
    # Нужно для breakdowns.py — подрайверная раскладка эффектов 1431/1475/
    # 1476/1733. Для остальных сценариев (1731, sanity) — не нужно.
    FULL_TAGS = {"baseline", "all", "all_1708", "kassa43",
                 "1431", "1475", "1476", "1733"}  # df_full для подрайверки по каждой доработке
    if not skip_prog:
        print(f"\n=== Прогон {len(scenarios)} сценариев на month_id={month_id} ===")
        for scenario_dir, tag in scenarios:
            out = DATA / f"df_fte_{tag}.parquet"
            print(f"\n→ {scenario_dir}  →  {out.name}")
            df = run_scenario(scenario_dir, tag, month_id, workers=workers,
                              save_full=(tag in FULL_TAGS))
            df.to_parquet(out, engine="pyarrow", index=False)
            print(f"  ✓ {len(df)} строк, ΣFTE={df['fte_itog3'].sum():,.1f}")

    # ─── 3. Эпохи (effect_detailed) ──────────────────────────────────────────
    print("\n=== effect_detailed.py → эпохи (release_apr/may, kassa_may) ===")
    import effect_detailed
    effect_detailed.main()

    # ─── 4. Единый отчёт (HTML + DOCX + PPTX) ────────────────────────────────
    print("\n=== build_full_report.py → КЧ_релиз_2026Q2_отчёт.{html,docx,pptx} ===")
    import build_full_report
    build_full_report.main()

    print("\n✓ Готово.")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--month", type=int, default=202605)
    p.add_argument("--only", nargs="*", help="прогон только указанных scenarios/sN")
    p.add_argument("--skip-prog", action="store_true", help="не гнать Teradata, только effects+viz")
    p.add_argument("--force-prepare-dicts", action="store_true",
                   help="пересобрать ежедневные kch_dict_* даже если parquet есть")
    p.add_argument("--refresh-refs", action="store_true",
                   help="перезаписать ЭТАЛОНЫ chrono_1.parquet и v_whs_attrs.parquet "
                        "(по умолчанию НЕ трогаются — защита от случайной потери эталона методологии)")
    p.add_argument("--workers", type=int, default=2, help="параллельных воркеров для chunked INSERT (макс. 3)")
    a = p.parse_args()
    main(a.month, a.only, a.skip_prog, a.force_prepare_dicts,
         workers=max(1, min(3, a.workers)),
         refresh_refs=a.refresh_refs)
