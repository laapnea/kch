"""Разрезы baseline ↔ s7_all (БЕЗ 1708) по форматам, гео, РТО и подрайверам.

Источники (все parquet в data/):
  - df_fte_baseline.parquet, df_fte_all.parquet      — Σ FTE на магазин
  - df_full_baseline.parquet, df_full_all.parquet    — ПОЛНАЯ витрина retro_test45
                                                       (нужна для подрайверной раскладки)
  - v_whs_attrs.parquet  — атрибуты магазинов (формат, регион, филиал,
                           ФО, субъект РФ, город, тип нас.пункта, население)
  - kch_dict_indic.parquet — индикаторы (opsum → месячный РТО)

Выгрузка → release_breakdowns.xlsx со вкладками:
  - summary                  агрегированный итог
  - by_format                разрез по subfrmt
  - by_region                по region_mnfrmt (группа округов)
  - by_branch                по branch_mnfrmt (филиал)
  - by_fed_region            по федеральному округу
  - by_city_type             по типу нас. пункта (город / ПГТ / село)
  - by_population_bin        миллионник 1M+ / крупный 500K-1M / средний / малый / село
  - by_rto_bin               шаг 1 млн руб/мес
  - by_driver                подрайверная раскладка (Δ по каждому полю)
"""
import argparse
from pathlib import Path

import pandas as pd
import numpy as np

ROOT = Path(__file__).parent
DATA = ROOT / "data"
OUT = ROOT / "release_breakdowns.xlsx"


# ─── Биннинг ─────────────────────────────────────────────────────────────────

def population_bin(pop):
    """Тип города по численности населения (адресный объект, не агломерация)."""
    if pd.isna(pop):
        return "—"
    pop = float(pop)
    if pop >= 1_000_000:
        return "1. Миллионник (1M+)"
    if pop >= 500_000:
        return "2. Крупный (500K–1M)"
    if pop >= 100_000:
        return "3. Средний (100K–500K)"
    if pop >= 10_000:
        return "4. Малый (10K–100K)"
    return "5. Село / ПГТ (<10K)"


def rto_bin(rto_mln):
    """Шаг 1 млн руб/месяц. >10 млн объединяем."""
    if pd.isna(rto_mln) or rto_mln <= 0:
        return "0. RTO нет"
    if rto_mln >= 10:
        return "10+ млн"
    return f"{int(rto_mln)}-{int(rto_mln)+1} млн"


# ─── Загрузка ────────────────────────────────────────────────────────────────

def load():
    """Собрать «широкую» таблицу: магазин × baseline × s7 × атрибуты."""
    fte_b = pd.read_parquet(DATA / "df_fte_baseline.parquet")[["whs_id", "fte_itog3"]]
    fte_b = fte_b.rename(columns={"fte_itog3": "fte_baseline"})

    fte_a = pd.read_parquet(DATA / "df_fte_all.parquet")[["whs_id", "fte_itog3"]]
    fte_a = fte_a.rename(columns={"fte_itog3": "fte_all"})

    attrs = pd.read_parquet(DATA / "v_whs_attrs.parquet")

    df = fte_b.merge(fte_a, on="whs_id", how="inner")
    df = df.merge(attrs, on="whs_id", how="left")
    df["delta_fte"] = df["fte_all"] - df["fte_baseline"]
    df["delta_pct"] = 100 * df["delta_fte"] / df["fte_baseline"].replace(0, np.nan)

    # РТО месячный — из kch_dict_indic (если есть)
    indic_pq = DATA / "kch_dict_indic.parquet"
    if indic_pq.exists():
        ind = pd.read_parquet(indic_pq)
        if "opsum" in ind.columns:
            # opsum — суточный, агрегируем за месяц
            monthly = ind.groupby("whs_id", as_index=False)["opsum"].sum()
            monthly["rto_mln"] = monthly["opsum"] / 1_000_000
            df = df.merge(monthly[["whs_id", "rto_mln"]], on="whs_id", how="left")

    # Биннинги
    if "size_of_population" in df.columns:
        df["population_bin"] = df["size_of_population"].apply(population_bin)
    if "rto_mln" in df.columns:
        df["rto_bin"] = df["rto_mln"].apply(rto_bin)

    return df


# ─── Разрезы ─────────────────────────────────────────────────────────────────

def agg(df, by):
    """Стандартная агрегация по группе."""
    if by not in df.columns:
        return pd.DataFrame()
    g = df.groupby(by, dropna=False).agg(
        n_whs=("whs_id", "count"),
        fte_baseline=("fte_baseline", "sum"),
        fte_all=("fte_all", "sum"),
        delta_abs=("delta_fte", "sum"),
        avg_delta_pct_per_store=("delta_pct", "mean"),
    ).reset_index()
    g["delta_pct"] = 100 * g["delta_abs"] / g["fte_baseline"].replace(0, np.nan)
    g["n_whs_pct"] = 100 * g["n_whs"] / g["n_whs"].sum()
    # Сортировка
    g = g.sort_values("delta_abs", ascending=True).reset_index(drop=True)
    return g[[by, "n_whs", "n_whs_pct", "fte_baseline", "fte_all", "delta_abs",
              "delta_pct", "avg_delta_pct_per_store"]]


def driver_breakdown():
    """Подрайверная раскладка: для каждого поля retro_test45_d_<tag>
    считаем Σ baseline, Σ all, Δ. Какие поля выросли/упали."""
    full_b = DATA / "df_full_baseline.parquet"
    full_a = DATA / "df_full_all.parquet"
    if not (full_b.exists() and full_a.exists()):
        return None
    b = pd.read_parquet(full_b)
    a = pd.read_parquet(full_a)
    # Все числовые поля кроме whs_id/day_id
    num_cols = [c for c in b.columns
                if pd.api.types.is_numeric_dtype(b[c]) and c not in ("whs_id", "day_id")]
    rows = []
    for col in num_cols:
        if col not in a.columns:
            continue
        sb = b[col].sum()
        sa = a[col].sum()
        rows.append({
            "driver_field": col,
            "sum_baseline": sb,
            "sum_all": sa,
            "delta_abs": sa - sb,
            "delta_pct": 100 * (sa - sb) / sb if sb else None,
        })
    out = pd.DataFrame(rows).sort_values("delta_abs", key=abs, ascending=False).reset_index(drop=True)
    return out


# ─── Сборка xlsx ─────────────────────────────────────────────────────────────

def main():
    print("Загрузка данных…")
    df = load()
    print(f"  магазинов: {len(df)}")
    print(f"  колонок:   {list(df.columns)}")

    sheets = {}
    sheets["summary"] = pd.DataFrame({
        "metric": ["Σ baseline FTE", "Σ all FTE", "Δ abs", "Δ %", "магазинов"],
        "value":  [df["fte_baseline"].sum(), df["fte_all"].sum(),
                   df["delta_fte"].sum(),
                   100 * df["delta_fte"].sum() / df["fte_baseline"].sum(),
                   len(df)],
    })

    sheets["by_format"] = agg(df, "subfrmt")
    sheets["by_region_mnfrmt"] = agg(df, "region_mnfrmt")
    sheets["by_branch_mnfrmt"] = agg(df, "branch_mnfrmt")

    for col_geo in ("fed_region", "region", "city_type", "population_bin", "rto_bin"):
        out = agg(df, col_geo)
        if not out.empty:
            sheets[f"by_{col_geo}"] = out
        else:
            print(f"  ⚠ нет колонки {col_geo!r} в v_whs_attrs — пропускаю срез")

    driver = driver_breakdown()
    if driver is not None:
        sheets["by_driver"] = driver
    else:
        print("  ⚠ нет df_full_*.parquet — подрайверная раскладка пропущена")
        print("     для её получения: перепрогнать baseline + s7_all с save_full=True")

    # Запись
    with pd.ExcelWriter(OUT, engine="openpyxl") as w:
        for name, frame in sheets.items():
            frame.to_excel(w, sheet_name=name[:31], index=False)
    print(f"\n✓ {OUT}")
    for name, frame in sheets.items():
        print(f"  {name:<24} {frame.shape}")


if __name__ == "__main__":
    main()
