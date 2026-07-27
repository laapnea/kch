"""L1 Cross-review: программная проверка соответствия SQL-кода доработкам.

Что проверяет:
  1. Для каждого scenarios/sN/drivers.sql + algo.sql — соответствие ожиданиям тикета.
  2. Для каждого dr_name в chrono_1 (из data/chrono_1.parquet) — есть ли колонка в drivers
     и используется ли она как множитель в algo.
  3. sales_day_cnt fix применён ко всем 8 algo.

Запуск:
  python3 validate_changes.py

Возвращает exit code 0 (OK) или 1 (есть FAIL).
"""
import re
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).parent
SCENARIOS = ROOT / "scenarios"
DATA = ROOT / "data"

# (паттерн, expected, mode, описание) — mode: "==" точное, ">=" минимум
# NOTE: chunking множит паттерны в prihods на 17 (1 пустой CREATE + 16 INSERT)
TICKET_CHECKS: dict[str, list[tuple[str, int, str, str]]] = {
    "s0_baseline": [],
    "s0b_baseline_sanity": [
        # Парный baseline к s4b_1708_sanity: то же фикс. окно фикс. апреля 2026,
        # но через baseline-структуру CTE. Δ FTE(s4b − s0b) ≈ 0 проверяет, что
        # подмена интервала в 1708 не имеет побочных эффектов.
        ("between date '2026-04-01' and date '2026-04-30'", 10, ">=",
            "1708 sanity baseline: фикс. апрель 2026 (парный к s4b)"),
    ],
    "s1_1431_showbox": [
        ("and shb.art_id is null", 7, ">=", "1431: shb.art_id is null в 7 *_sku (×17 после chunking ≥119)"),
    ],
    "s2_1475_local": [
        ("and d.oprt_type_id<>57", 5, ">=", "1475: oprt_type_id<>57 в 5 *_sku (×17)"),
    ],
    "s3_1476_items": [
        # standartkass_items собирается в prepare_dicts.sql (CTE txns там), а
        # scenarios только ссылается через `txns.standartkass_items as prod_q`.
        # Маркер — комментарий `--HRCORECB-1476: prod_q := standartKass_items`.
        # Inline-маркер в SQL: `--HRCORECB-1476: prod_q := standartKass_items`.
        # Шапка тоже упоминает `txns.standartkass_items as prod_q` — поэтому
        # используем маркер с тикетом (не встречается в шапке именно так).
        ("as prod_q --HRCORECB-1476", 1, "==", "1476: prod_q substitution маркер"),
    ],
    "s4_1708_window": [
        # 1708 финальное окно — 4 полные недели (28 дней) от прошлого воскресенья:
        #   between (current_date - mod7 - 28) and (current_date - mod7 - 1)
        # где mod7 = ((current_date - date '0001-01-01') mod 7) = ISO день недели
        # (0=пн..6=вс). Закрывает целые недельные циклы процессов магазина.
        # Sanity-проверка Δ=0 (фикс. апрель) — отдельный сценарий s4b_1708_sanity.
        ("mod 7) - 28)", 10, ">=",
            "1708 v3: окно 4 полные недели (current_date - mod7 - 28 .. -1)"),
    ],
    "s4b_1708_sanity": [
        # Парный к s4 sanity-сценарий: фикс. окно date '2026-04-01'..'2026-04-30'.
        # Так как baseline тоже считает за апрель 2026 (MONTH_ID=202604), ожидаем
        # Δ FTE ≈ 0 — это подтверждает, что сама механика подмены окна 1708
        # технически чистая (без побочных эффектов), а наблюдаемый Δ в s4
        # порождается исключительно сдвигом календарного интервала.
        ("between date '2026-04-01' and date '2026-04-30'", 10, ">=",
            "1708 sanity: фикс. апрель 2026 (ожидаемая Δ FTE ≈ 0 vs baseline)"),
    ],
    "s5_1733_box": [
        # 1733: факт *_kor через qnty/minpart (как bananas_kor/srp_cnt)
        ("as alco_kor",        1, ">=", "1733: alco_kor в prihods (факт qnty/minpart)"),
        ("as moroz_kor",       1, ">=", "1733: moroz_kor в prihods"),
        ("as frov_kor",        1, ">=", "1733: frov_kor в prihods"),
        ("as local_kor",       1, ">=", "1733: local_kor в prihods"),
        ("as skoroport_kor",   1, ">=", "1733: skoroport_kor в prihods"),
        ("as rest_assort_kor", 1, ">=", "1733: rest_assort_kor в prihods"),
        # 1733 АДДИТИВНАЯ формула: time_sec*X_sku + 40*X_kor (TIME_SEC_BOX=40)
        ("time_sec*alco_sku + 40*alco_kor",               1, ">=", "1733 alco ADD"),
        ("time_sec*frov_sku + 40*frov_kor",                1, ">=", "1733 frov ADD"),
        ("time_sec*local_sku + 40*local_kor",              1, ">=", "1733 local ADD"),
        ("time_sec*moroz_sku + 40*moroz_kor",              1, ">=", "1733 moroz ADD"),
        ("time_sec*rest_assort_sku + 40*rest_assort_kor",  1, ">=", "1733 rest_assort ADD"),
        ("time_sec*skoroport_sku + 40*skoroport_kor",      1, ">=", "1733 skoroport ADD"),
    ],
    "s5a_1731_forecast": [
        # 1731 = wms-forecast, ОТДЕЛЬНАЯ фича. Drivers собирает 6 *_kor_frcst
        # полей из PRD_VD_DM.V_LONG_FORECAST_BOX_WEEK. В algo НЕ применяется
        # (не путать с 1733!) → ожидаемый Δ FTE ≈ 0 (sanity витрины).
        ("V_LONG_FORECAST_BOX_WEEK",                        1, ">=", "1731: источник прогноза подключён"),
        ("create volatile table box_forecast",              1, "==", "1731: CTE box_forecast"),
        ("create volatile table box_frcst_wk",              1, "==", "1731: CTE box_frcst_wk"),
        ("create volatile table whs_alloc_keys",            1, "==", "1731: CTE whs_alloc_keys"),
        ("create volatile table whs_alloc_share",           1, "==", "1731: CTE whs_alloc_share"),
        ("create multiset table store42.tmp_fact_inc_for_alloc_1731_frcst", 1, "==", "1731: tmp_fact_inc_for_alloc"),
        ("as alco_kor_frcst",        1, ">=", "1731: alco_kor_frcst (box_forecast)"),
        ("as moroz_kor_frcst",       1, ">=", "1731: moroz_kor_frcst"),
        ("as frov_kor_frcst",        1, ">=", "1731: frov_kor_frcst"),
        ("as local_kor_frcst",       1, ">=", "1731: local_kor_frcst"),
        ("as skoroport_kor_frcst",   1, ">=", "1731: skoroport_kor_frcst"),
        ("as rest_assort_kor_frcst", 1, ">=", "1731: rest_assort_kor_frcst"),
        # algo НЕ ТРОГАТЬ — формула 1733 НЕ применена
        ("time_sec*alco_sku + 40*alco_kor", 0, "==", "1731 БЕЗ algo-правки (Δ FTE ≈ 0)"),
    ],
    "s6_kassa_4_3sec": [
        # Кассовая дисциплина: новый норматив 4.3 сек/шт для act 278.
        # Drivers.sql без изменений (= baseline). Правка только в algo.sql.
        # Маркер с тикетом — однозначно ловит правку (не реагирует на коммент-хедер).
        ("4.3*prod_q --HRCORECB кассовая дисциплина", 1, ">=",
            "Кассовая дисциплина: 4.3 сек/шт для act 278 (маркер тикета)"),
    ],
    "s7_all_combined": [
        ("and shb.art_id is null", 7, ">=", "1431 в all"),
        ("and d.oprt_type_id <> 57", 4, ">=", "1475 в all (4 *_sku — rest_assort уже имел <>57)"),
        ("as prod_q --HRCORECB-1476", 1, "==", "1476 в all: prod_q substitution"),
        # 1708 в s7 — ВРЕМЕННО ОТКЛЮЧЁН. Окно вернули к baseline до ответов
        # методолога. Доработка живёт в отдельных s4 / s4b — там и проверяется.
        # Проверка: формулы 4-недельного окна в s7 быть НЕ должно.
        ("mod 7) - 28)", 0, "==", "1708 в s7 ОТКЛЮЧЁН (формула 4 нед отсутствует)"),
        # Окно должно быть baseline-овским (как в s0)
        ("between month_id_first_day(add_months_id(current_month_id(), -1)) and date - 1", 10, ">=",
            "s7 окно: baseline (1708 не применён)"),
        ("time_sec*alco_sku + 40*alco_kor",  1, ">=", "1733 в all (аддитивная)"),
        # 1731 (wms-forecast) в all НЕ применяется — отдельная фича
    ],
    "s6_kassa_4_3": [
        # Норматив 4.3 сек/шт на штучный товар (act 278), искл. алко+табак+весовой.
        # algo: 4.3*prod_q + (5-4.3)*prod_q*доля(алко+табак+весовой).
        # Весовой = unit_1='кг' (счётчик vesovoy_qnty в prihods).
        ("--HRCORECB-касса-4.3", 1, ">=", "касса-4.3: маркер в act_id=278"),
        ("4.3*prod_q", 1, ">=", "касса-4.3: коэф. 4.3 присутствует"),
        ("as vesovoy_qnty", 7, ">=", "касса-4.3: счётчик весового unit_1=кг в prihods (×17 chunk)"),
        ("alco_qnty + tobaco_qnty + vesovoy_qnty", 1, ">=", "касса-4.3: весовой в числителе доли (act 278)"),
    ],
    # s6b_kassa_4_3_extended снят методологом (4.3 только на act 278) — не валидируем.
    "s7b_all_1708_window": [
        # Парный к s7_all_combined вариант — ВКЛЮЧАЕТ 1708 (окно 4 нед).
        ("and shb.art_id is null", 7, ">=", "1431 в all_1708"),
        ("and d.oprt_type_id <> 57", 4, ">=", "1475 в all_1708"),
        ("as prod_q --HRCORECB-1476", 1, "==", "1476 в all_1708: prod_q substitution"),
        # 1708 ВКЛЮЧЁН — формула 4 нед должна присутствовать
        ("mod 7) - 28)", 10, ">=", "1708 в all_1708 ВКЛЮЧЁН (окно 4 нед = 28 дней)"),
        ("time_sec*alco_sku + 40*alco_kor",  1, ">=", "1733 в all_1708 (аддитивная)"),
    ],
}

SALES_DAY_ACTS = [284, 285, 286, 287, 288, 289, 290]


def _read(path: Path) -> str | None:
    if not path.exists():
        return None
    return path.read_text(encoding="utf-8")


def _norm(s: str) -> str:
    """Normalize SQL for format-agnostic matching:
    lowercase + collapse whitespace + strip whitespace around operators
    (<>, <=, >=, =, <, >, *, +).
    """
    s = s.lower()
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"\s*(<>|<=|>=|=)\s*", r"\1", s)
    s = re.sub(r"(?<=[\w)])\s*(<|>)\s*(?=[\w(-])", r"\1", s)
    # Уберём пробелы вокруг * и + (для CTE-style: `time_sec * a.alco_sku + 40 * a.alco_kor`)
    s = re.sub(r"\s*\*\s*", "*", s)
    s = re.sub(r"(?<=[\w)])\s*\+\s*(?=\w)", "+", s)
    return s


def _count(haystack: str, needle: str) -> int:
    """Format-agnostic count: lowercase + collapsed whitespace."""
    return _norm(haystack).count(_norm(needle))


def _check_count(cnt: int, expected: int, mode: str) -> bool:
    return cnt == expected if mode == "==" else cnt >= expected


def check_scenario(scenario: str) -> tuple[int, int]:
    """Returns (ok_count, fail_count) for a scenario."""
    print(f"\n--- {scenario} ---")
    ok = fail = 0

    drv = _read(SCENARIOS / scenario / "drivers.sql")
    algo = _read(SCENARIOS / scenario / "algo.sql")
    if drv is None or algo is None:
        print(f"  ✗ drivers.sql или algo.sql отсутствует")
        return 0, 1

    sql_combined = drv + "\n" + algo  # ищем паттерны в обоих

    for pattern, exp, mode, desc in TICKET_CHECKS.get(scenario, []):
        cnt = _count(sql_combined, pattern)
        is_ok = _check_count(cnt, exp, mode)
        marker = "✓" if is_ok else "✗"
        print(f"  {marker} {desc} | {cnt}× {mode} {exp}")
        if is_ok: ok += 1
        else: fail += 1

    # Sales_day_cnt fix во всех algo
    algo_norm = _norm(algo)
    for act in SALES_DAY_ACTS:
        has_new = _norm(f"when act_id={act} then time_sec*sales_days_cnt") in algo_norm
        has_old_marker = _norm(f"when act_id={act} then time_sec end") in algo_norm
        has_old = has_old_marker and not has_new
        is_ok = has_new and not has_old
        marker = "✓" if is_ok else "✗"
        print(f"  {marker} sales_day_cnt fix act_id={act}: " +
              ("OK" if is_ok else "FAIL — нет *sales_days_cnt"))
        if is_ok: ok += 1
        else: fail += 1

    # Тег витрины
    TAGS = {
        "s0_baseline":         "baseline",
        "s0b_baseline_sanity": "baseline_sanity",
        "s1_1431_showbox":     "1431",
        "s2_1475_local":       "1475",
        "s3_1476_items":       "1476",
        "s4_1708_window":      "1708",
        "s4b_1708_sanity":     "1708_sanity",
        "s5_1733_box":         "1733",
        "s5a_1731_forecast":   "1731_frcst",
        "s6_kassa_4_3":          "kassa43",
        "s7_all_combined":     "all",
        "s7b_all_1708_window": "all_1708",
    }
    expected_tag = TAGS.get(scenario, scenario)
    expected = f"store42.retro_test45_d_{expected_tag}"
    has = _norm(expected) in _norm(drv)
    print(f"  {'✓' if has else '✗'} Тег витрины: '{expected}'")
    if has: ok += 1
    else: fail += 1

    return ok, fail


def cross_check_chrono_1() -> int:
    """Сверка dr_name в chrono_1 с базовыми drivers/algo. Returns issue count."""
    print("\n" + "=" * 70)
    print("CHRONO_1 CROSS-CHECK (из data/chrono_1.parquet)")
    print("=" * 70)

    chrono = DATA / "chrono_1.parquet"
    if not chrono.exists():
        print(f"⚠️ {chrono} не найден — пропускаю")
        return 0

    chr_df = pd.read_parquet(chrono, engine="pyarrow")
    dr_names = chr_df["dr_name"].dropna().astype(str).unique()
    real = sorted(set(d for d in dr_names if d.strip() not in ("0", "")))

    # Baseline = s0_baseline (после всех трансформов)
    drv = _read(SCENARIOS / "s0_baseline" / "drivers.sql") or ""
    algo = _read(SCENARIOS / "s0_baseline" / "algo.sql") or ""

    # Известные false-positive (объяснимые)
    KNOWN_OK = {
        "fte_cnt": "спец-обработка через dr_name='fte_cnt' в algo",
        "online_txn_with_change": "act_id 269/270 отфильтрованы в WHERE",
        "print_cnt": "split на print_cnt_manual/print_cnt_auto в algo",
        "sales_day_cnt": "fix добавлен (×sales_days_cnt), validator смотрит на имя",
        "souvenir_txn": "naming mismatch (algo использует txn_with_souvenir)",
    }

    issues = []
    drv_n = _norm(drv)
    algo_n = _norm(algo)
    for d in real:
        parts = [p.strip() for p in d.split("+")]
        in_drv = all(re.search(rf"\b{re.escape(p.lower())}\b", drv_n) for p in parts)
        in_algo = re.search(rf"\b{re.escape(parts[0].lower())}\b", algo_n) is not None
        if not in_drv or not in_algo:
            n_acts = int((chr_df["dr_name"] == d).sum())
            known = KNOWN_OK.get(d, None)
            issues.append((d, in_drv, in_algo, n_acts, known))

    if not any(known is None for _, _, _, _, known in issues):
        print(f"✓ Все {len(real)} dr_name OK (либо найдены, либо известные false-positive)")
    else:
        print(f"⚠️ {sum(1 for _, _, _, _, k in issues if k is None)} незакрытых dr_name issues:")
        for d, in_d, in_a, n, k in issues:
            mark = "ℹ️ known" if k else "⚠️"
            tail = f"  ({k})" if k else ""
            print(f"  {mark} {d:<28} drv={in_d} algo={in_a} актов={n}{tail}")

    return sum(1 for _, _, _, _, k in issues if k is None)


def main() -> int:
    print("=" * 70)
    print("L1 CROSS-REVIEW: SQL-СООТВЕТСТВИЕ ДОРАБОТКАМ")
    print("=" * 70)

    scenarios = sorted(d.name for d in SCENARIOS.iterdir() if d.is_dir())
    total_ok = total_fail = 0
    for scenario in scenarios:
        ok, fail = check_scenario(scenario)
        total_ok += ok
        total_fail += fail

    chrono_issues = cross_check_chrono_1()

    print("\n" + "=" * 70)
    print("ИТОГ")
    print("=" * 70)
    print(f"  Проверок прошло: {total_ok}")
    print(f"  Проверок не прошло: {total_fail}")
    print(f"  Chrono_1 issues (незакрытые): {chrono_issues}")

    if total_fail > 0 or chrono_issues > 0:
        print("\n⚠️ Есть FAIL — проверь логи выше")
        return 1
    print("\n✓ Все проверки прошли")
    return 0


if __name__ == "__main__":
    sys.exit(main())
