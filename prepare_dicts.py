"""Подготовка справочников: prepare_dicts.sql → Teradata → data/*.parquet.

Делает с нуля (раз в сутки):
  1. PHASE 0: drop старых store42.kch_dict_*
  2. PHASE 1: create 17 справочников (лёгкие dict-ы + пустые WITH NO DATA для chunked)
  3. PHASE 2: chunked INSERT (параллельно, retry на throttle 3153)
  4. EXPORT:  выгрузка 17 kch_dict_* + v_whs_attrs + chrono_1 → data/*.parquet

Запуск:
    python3 prepare_dicts.py               # workers=2, выгрузка ON
    python3 prepare_dicts.py --workers 3
    python3 prepare_dicts.py --skip-sql    # SQL уже прогнан → только выгрузка parquet
    python3 prepare_dicts.py --skip-export # только SQL, без parquet (для дебага)
"""
import argparse
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).parent
DATA = ROOT / "data"
SQL_PATH = ROOT / "prepare_dicts.sql"

# ─── Группа A: ежедневные справочники приходов/чеков ─────────────────────
# Зависят от данных за окно baseline → пересобираем при каждом прогоне.
DICTS_DAILY = [
    ("store42.kch_dict_whs",            "kch_dict_whs.parquet"),
    ("store42.kch_dict_whs_days",       "kch_dict_whs_days.parquet"),
    ("store42.kch_dict_shb",            "kch_dict_shb.parquet"),
    ("store42.kch_dict_oborud",         "kch_dict_oborud.parquet"),
    ("store42.kch_dict_indic",          "kch_dict_indic.parquet"),
    ("store42.kch_dict_indic_forecast", "kch_dict_indic_forecast.parquet"),
    ("store42.kch_dict_sku_in_rest",    "kch_dict_sku_in_rest.parquet"),
    ("store42.kch_dict_txns",           "kch_dict_txns.parquet"),
    ("store42.kch_dict_utilppsmd",      "kch_dict_utilppsmd.parquet"),
    ("store42.kch_dict_ecom_q",         "kch_dict_ecom_q.parquet"),
    ("store42.kch_dict_ecom_q1",        "kch_dict_ecom_q1.parquet"),
    ("store42.kch_dict_sbp",            "kch_dict_sbp.parquet"),
    ("store42.kch_dict_correction",     "kch_dict_correction.parquet"),
    ("store42.kch_dict_bananas",        "kch_dict_bananas.parquet"),
    ("store42.kch_dict_prih_am",        "kch_dict_prih_am.parquet"),
    ("store42.kch_dict_cenniks",        "kch_dict_cenniks.parquet"),
    ("store42.kch_dict_prih_obor",      "kch_dict_prih_obor.parquet"),
    ("store42.kch_dict_fill_m",         "kch_dict_fill_m.parquet"),
]

# ─── Группа B: эталонные справочники методологии — НЕ перезаписываются ───
# chrono_1 = методологический справочник (драйверы, time_sec на act_id) —
#            меняется ТОЛЬКО при правке методологии. При случайной перезаписи
#            теряем эталон → ломается validate.py (L1 cross-review).
# v_whs_attrs = атрибуты магазинов — меняется редко (открытие/закрытие).
# Перезаписываем ТОЛЬКО при явном флаге `--refresh-refs` или если файла нет.
REFS_RARE = [
    (
        # Расширенный справочник для breakdowns по гео и типу населённого пункта:
        # subfrmt           — формат магазина (ММ/Магнит у дома/Семейный)
        # region_mnfrmt     — корпоративный регион ММ (Группа округов)
        # branch_mnfrmt     — филиал ММ
        # fed_region        — Федеральный округ
        # region            — субъект РФ
        # city              — населённый пункт
        # city_type         — тип нас. пункта (Город / ПГТ / Село / Деревня)
        # size_of_population — численность населения
        "select whs_id, name, subfrmt, region_mnfrmt, branch_mnfrmt,"
        "       fed_region, region, city, city_type, size_of_population "
        "from v_whs",
        "v_whs_attrs.parquet",
    ),
    ("select * from store42.chrono_1", "chrono_1.parquet"),
]


# ─── SQL split + phase ───────────────────────────────────────────────────────

def _split_statements(sql: str) -> list[str]:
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


_CHUNK_PAT = re.compile(r"--\s*PHASE2_CHUNK\s+(\w+)\s+(\d+)", re.IGNORECASE)
_DROP_PAT = re.compile(r"^\s*drop\s+table\s+([\w\.]+)", re.IGNORECASE | re.MULTILINE)


def _split_phases(sql: str) -> dict:
    drops, creates, chunks = [], [], []
    for stmt in _split_statements(sql):
        if _DROP_PAT.search(stmt) and "drop table" in stmt.lower():
            drops.append(stmt); continue
        m = _CHUNK_PAT.search(stmt)
        if m and "insert into" in stmt.lower():
            chunks.append((m.group(1), int(m.group(2)), stmt)); continue
        exp = _expand_heavy_create(stmt)   # тяжёлый CREATE → каркас + N чанков
        if exp:
            skel, gen = exp
            creates.append(skel)
            chunks.extend(gen)
            continue
        creates.append(stmt)
    return {"drops": drops, "creates": creates, "chunks": chunks}


# ─── Teradata helpers ────────────────────────────────────────────────────────

THROTTLE_WAIT = 30
CPU_WAIT = 60       # 3156 (CPU governor) — ждём дольше, вдруг база разгрузится
CONN_WAIT = 90      # 395/493 обрыв VPN — ждём восстановления (факт 2026-07-20: VPN лежал ~15 мин)
RETRIES = 12        # окно выживания ≈ 12×90с = 18 мин — переживает длинный VPN-даун


def _now() -> str:
    return datetime.now().strftime("%H:%M:%S")


def _is_throttle(e: Exception) -> bool: return "3153" in str(e)
def _is_not_exist(e: Exception) -> bool: return "3807" in str(e)
def _is_spool(e: Exception) -> bool: return "2646" in str(e)
def _is_aborted(e: Exception) -> bool: return "3134" in str(e)  # ABORT SESSION (TDWM watchdog)
def _is_cpu(e: Exception) -> bool: return "3156" in str(e)      # CPU Time (TDWM governor)
def _is_conn_lost(e: Exception) -> bool:                        # обрыв связи/VPN — переподключиться и повторить
    s = str(e)
    return ("395" in s or "493" in s or "08S01" in s or "08000" in s
            or "Failure receiving message header" in s
            or "Hostname lookup failed" in s or "no such host" in s
            or "operation timed out" in s)


# create multiset table store42.kch_dict_X as (...) → store42.kch_dict_x
_CREATE_TBL_PAT = re.compile(
    r"create\s+(?:multiset\s+|set\s+|volatile\s+|global\s+temporary\s+)*table\s+([\w.]+)",
    re.IGNORECASE)

# ─── Авточанкование тяжёлых CREATE (обход TDWM 3156 CPU governor) ─────────────
# Эти таблицы читают гигантские факты (v_pos_txn / v_sale_rest_day /
# v_oprt_art_agg_01) × v_art_ext и одним запросом превышают лимит CPU на реквест.
# Решение: CREATE пустого каркаса (with no data) + N отдельных INSERT по
# mod(whs.whs_id, N) — каждый реквест = 1/N нагрузки → влезает под governor.
# Применимо ТОЛЬКО к плоским select с одним `group by 1, 2` и join `... whs`.
HEAVY_CHUNKED = {"kch_dict_sku_in_rest", "kch_dict_txns", "kch_dict_prih_obor"}
CHUNK_N = 16


def _expand_heavy_create(stmt: str):
    """Тяжёлый CREATE → (skeleton_with_no_data, [(tbl, n, insert_sql), ...]).
    Иначе None. Фильтр `and mod(whs.whs_id, CHUNK_N)=n` вставляется перед
    финальным `group by` (внутрь WHERE базового факта → CPU делится на CHUNK_N)."""
    m = _CREATE_TBL_PAT.search(stmt)
    if not m:
        return None
    fq = m.group(1)
    tbl = fq.split(".")[-1].lower()
    if tbl not in HEAVY_CHUNKED:
        return None
    low = stmt.lower()
    if " with data" not in low or " as (" not in low:
        return None
    skeleton = re.sub(r"\bwith\s+data\b", "with no data", stmt, count=1, flags=re.IGNORECASE)
    _, _, rest = stmt.partition(" as (")
    cut = rest.lower().rfind(") with ")
    select_body = rest[:cut]
    gpos = select_body.lower().rfind("group by")
    if cut < 0 or gpos < 0:
        return None
    chunks = []
    for n in range(CHUNK_N):
        filt = f"      and mod(whs.whs_id, {CHUNK_N}) = {n}\n    "
        inner = select_body[:gpos] + filt + select_body[gpos:]
        ins = f"-- PHASE2_CHUNK {tbl} {n}\ninsert into {fq}\n{inner.strip()}"
        chunks.append((tbl, n, ins))
    return skeleton, chunks


def _retry_reason_wait(e: Exception):
    """Вернёт (reason, wait_sec) если ошибка ретраебельна, иначе None."""
    if _is_throttle(e): return ("throttle (3153)", THROTTLE_WAIT)
    if _is_aborted(e):  return ("aborted (TDWM 3134)", THROTTLE_WAIT)
    if _is_cpu(e):      return ("CPU governor (TDWM 3156)", CPU_WAIT)
    if _is_conn_lost(e): return ("обрыв связи/VPN (395/493)", CONN_WAIT)
    return None


def _exec_with_retry(td_ref: list, sql: str, max_retries: int = RETRIES) -> None:
    """Выполнить SQL с retry на 3153 (throttle) и 3134 (TDWM abort).
    td_ref — список из одного элемента-сессии; при abort переподключаемся и
    обновляем td_ref[0] (чтобы caller получил новую сессию).
    """
    for attempt in range(max_retries):
        try:
            td_ref[0].exec(sql=sql, close_con=False)
            return
        except Exception as e:
            rw = _retry_reason_wait(e)
            if rw and attempt < max_retries - 1:
                reason, wait = rw
                print(f"    ↻ {reason}, retry через {wait}с (попытка {attempt + 2}/{max_retries})")
                try: td_ref[0].close()
                except Exception: pass
                time.sleep(wait)
                td_ref[0] = _connect()
                continue
            raise


def _connect():
    import db
    for attempt in range(RETRIES):
        try:
            td = db.Teradata()
            td.exec(sql="sel 1", close_con=False)
            return td
        except Exception as e:
            if (_is_throttle(e) or _is_conn_lost(e)) and attempt < RETRIES - 1:
                wait = THROTTLE_WAIT if _is_throttle(e) else CONN_WAIT
                what = "throttle" if _is_throttle(e) else "обрыв связи/VPN — жду восстановления"
                print(f"  {what}, жду {wait}с (попытка {attempt + 2}/{RETRIES})"); time.sleep(wait); continue
            raise


def _safe_drop(td_ref: list, stmt: str) -> None:
    """DROP с игнором 3807 + retry на throttle/abort."""
    try:
        _exec_with_retry(td_ref, stmt)
        print(f"  ✓ {stmt[:70]}")
    except Exception as e:
        if _is_not_exist(e):
            print(f"  ↷ не существовало: {stmt[:70]}")
        else:
            raise


def _run_chunk(vmd: str, n: int, stmt: str) -> dict:
    try:
        td = _connect()
        try:
            t0 = time.time()
            for r in range(RETRIES):
                try:
                    td.exec(sql=stmt, close_con=False)
                    break
                except Exception as e:
                    rw = _retry_reason_wait(e)   # throttle / abort / cpu
                    if rw and r < RETRIES - 1:
                        reason, wait = rw
                        print(f"    ↻ {vmd}/{n}: {reason}, retry через {wait}с")
                        try: td.close()
                        except Exception: pass
                        time.sleep(wait)
                        td = _connect()
                        continue
                    if _is_spool(e):
                        return {"vmd": vmd, "n": n, "status": "spool"}
                    raise
            return {"vmd": vmd, "n": n, "status": "ok", "duration_s": round(time.time() - t0, 1)}
        finally:
            try: td.close()
            except Exception: pass
    except Exception as e:
        return {"vmd": vmd, "n": n, "status": "fail", "error": str(e)[:200]}


# ─── Phases ─────────────────────────────────────────────────────────────────

def run_sql(workers: int = 2, resume: bool = False) -> bool:
    if not SQL_PATH.exists():
        print(f"✗ {SQL_PATH} не найден"); return False
    phases = _split_phases(SQL_PATH.read_text(encoding="utf-8"))
    print(f"[{_now()}] phases: drops={len(phases['drops'])}, "
          f"creates={len(phases['creates'])}, chunks={len(phases['chunks'])}, "
          f"workers={workers}, resume={resume}")

    # td_ref — список из одного элемента, чтобы _exec_with_retry мог обновлять сессию
    # при переподключении после 3134 abort.
    td_ref = [_connect()]
    try:
        if resume:
            print(f"\n[{_now()}] PHASE 0: DROP пропущен (resume — не трогаем готовые dict)")
        else:
            print(f"\n[{_now()}] PHASE 0: DROP старых dict")
            for stmt in phases["drops"]:
                _safe_drop(td_ref, stmt)

        print(f"\n[{_now()}] PHASE 1: CREATE справочников")
        for i, stmt in enumerate(phases["creates"], 1):
            n = len(phases["creates"])
            m = _CREATE_TBL_PAT.search(stmt)
            fq = m.group(1) if m else None
            is_heavy = bool(fq) and fq.split(".")[-1].lower() in HEAVY_CHUNKED
            if resume and not is_heavy:
                if fq and _table_exists(td_ref, fq):
                    print(f"  [{i:>2}/{n}] ↷ {fq} уже есть → skip")
                    continue
            if resume and is_heavy:
                # PHASE 0 пропущен → чистим частичные данные, иначе чанки задвоятся
                _safe_drop(td_ref, f"drop table {fq}")
            t0 = time.time()
            _exec_with_retry(td_ref, stmt)
            tag = " (каркас, данные в PHASE 2)" if is_heavy else ""
            print(f"  [{i:>2}/{n}] {time.time() - t0:>5.1f}s{tag}")
    finally:
        try: td_ref[0].close()
        except Exception: pass

    print(f"\n[{_now()}] PHASE 2: chunked INSERT ({workers} воркеров)")
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_run_chunk, vmd, n, s) for vmd, n, s in phases["chunks"]]
        results = [f.result() for f in as_completed(futures)]
    ok = sum(1 for r in results if r["status"] == "ok")
    print(f"  PHASE 2: {ok}/{len(results)} OK")
    fails = [r for r in results if r["status"] != "ok"]
    if fails:
        print(f"  ✗ {len(fails)} chunks упало:")
        for f in fails[:5]:
            print(f"    {f['vmd']}/{f['n']} [{f['status']}]: {f.get('error', '')}")
        return False
    return True


def _select_with_retry(td_ref: list, query: str, max_retries: int = RETRIES):
    """SELECT с retry на throttle/abort. Возвращает DataFrame."""
    for attempt in range(max_retries):
        try:
            return td_ref[0].exec(sql=query, close_con=False)
        except Exception as e:
            rw = _retry_reason_wait(e)
            if rw and attempt < max_retries - 1:
                reason, wait = rw
                print(f"    ↻ {reason}, retry через {wait}с (попытка {attempt + 2}/{max_retries})")
                try: td_ref[0].close()
                except Exception: pass
                time.sleep(wait)
                td_ref[0] = _connect()
                continue
            raise


def _table_exists(td_ref: list, fq: str) -> bool:
    """Существует ли таблица fq='db.tbl' (по dbc.tablesv)."""
    db_, _, tbl = fq.partition(".")
    if not tbl:
        return False
    q = (f"select 1 from dbc.tablesv "
         f"where databasename='{db_.strip().upper()}' and tablename='{tbl.strip().upper()}'")
    try:
        df = _select_with_retry(td_ref, q)
        return len(df) > 0
    except Exception:
        return False


def export_parquet(refresh_refs: bool = False) -> bool:
    """Выгрузка в data/*.parquet двумя группами:
      - DICTS_DAILY (17 шт): перезаписываем всегда (актуальность приходов)
      - REFS_RARE  (2 шт):  перезаписываем ТОЛЬКО если файла нет ИЛИ refresh_refs=True.
    """
    DATA.mkdir(exist_ok=True)
    td_ref = [_connect()]
    try:
        # ─── DICTS_DAILY: всегда перезаписываем ─────────────────────────────
        print(f"\n[{_now()}] EXPORT-A: {len(DICTS_DAILY)} ежедневных справочников (перезапись)")
        for table, parquet_name in DICTS_DAILY:
            t0 = time.time()
            try:
                df = _select_with_retry(td_ref, f"select * from {table}")
                df.columns = [c.lower() for c in df.columns]
                out = DATA / parquet_name
                df.to_parquet(out, engine="pyarrow", index=False)
                print(f"  ✓ {parquet_name:<35} {len(df):>9,} строк, {time.time() - t0:>5.1f}s")
            except Exception as e:
                print(f"  ✗ {parquet_name}: {str(e)[:150]}")
                return False

        # ─── REFS_RARE: только если нет файла или явный refresh ─────────────
        print(f"\n[{_now()}] EXPORT-B: эталонные справочники (refresh_refs={refresh_refs})")
        for query, parquet_name in REFS_RARE:
            out = DATA / parquet_name
            if out.exists() and not refresh_refs:
                print(f"  ↷ {parquet_name:<35} есть на диске → пропускаем (используй --refresh-refs для перезаписи)")
                continue
            t0 = time.time()
            try:
                df = _select_with_retry(td_ref, query)
                df.columns = [c.lower() for c in df.columns]
                df.to_parquet(out, engine="pyarrow", index=False)
                action = "обновлён" if refresh_refs else "создан"
                print(f"  ✓ {parquet_name:<35} {len(df):>9,} строк, {time.time() - t0:>5.1f}s ({action})")
            except Exception as e:
                print(f"  ✗ {parquet_name}: {str(e)[:150]}")
                return False
        return True
    finally:
        try: td_ref[0].close()
        except Exception: pass


def main(workers: int = 2, skip_sql: bool = False, skip_export: bool = False,
         refresh_refs: bool = False, resume: bool = False) -> int:
    if not skip_sql:
        if not run_sql(workers=workers, resume=resume):
            print("\n✗ SQL фаза упала — экспорт пропущен")
            return 1
    if not skip_export:
        if not export_parquet(refresh_refs=refresh_refs):
            return 1
    print(f"\n[{_now()}] ✓ prepare_dicts готов: {len(DICTS_DAILY)} dict + {len(REFS_RARE)} ref в data/")
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--workers", type=int, default=2, help="воркеров для PHASE 2 chunked INSERT (макс 3)")
    p.add_argument("--skip-sql", action="store_true", help="не гнать SQL, только выгрузка parquet")
    p.add_argument("--skip-export", action="store_true", help="только SQL, без parquet")
    p.add_argument("--refresh-refs", action="store_true",
                   help="перезаписать ЭТАЛОНЫ chrono_1.parquet и v_whs_attrs.parquet "
                        "(по умолчанию НЕ трогаются если файл есть)")
    p.add_argument("--resume", action="store_true",
                   help="продолжить после краха: НЕ дропать, пропускать уже созданные "
                        "dict (по dbc.tablesv), создавать только недостающие")
    a = p.parse_args()
    raise SystemExit(main(a.workers, a.skip_sql, a.skip_export, a.refresh_refs, a.resume))
