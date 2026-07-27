"""Сборка детальной effects-витрины по ЭПОХАМ прогона.

Проблема: сценарии посчитаны в РАЗНЫЕ прогоны с разным baseline:
  - Релиз 2026Q2  — апрель, baseline 141.5k (лежит в release_effects.xlsx)
  - Касса 4.3     — май,    baseline 114k   (лежит в data/df_fte_*.parquet)
Складывать абсолюты между ними нельзя. Поэтому каждая эпоха — отдельный
самосогласованный набор (свой baseline, свои Δ), а гео/РТО общие.

Сборка → effect_detailed/<epoch>/:
  wide.parquet            — магазин × все сценарии эпохи (fte_*, delta_*)
  by_<group>.parquet      — разрезы (формат, гео, РТО) со всеми сценариями
  by_driver_<tag>.parquet — подрайверная (только где есть df_full)

API:
  import effect_detailed as ed
  ed.main()
  w = ed.load_wide('release_apr')          # или 'kassa_may'
  g = ed.group_by(w, 'subfrmt')
"""
from __future__ import annotations
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).parent
DATA = ROOT / "data"
OUT = ROOT / "effect_detailed"
OUT.mkdir(exist_ok=True)
XLSX = ROOT / "release_effects.xlsx"

# ─── Конфиг эпох ─────────────────────────────────────────────────────────────
# Sanity-сценарии (1731_frcst, *_sanity) НЕ включаем — по договорённости.
EPOCHS = [
    {
        "name": "release_apr",
        "title": "Релиз 2026Q2 — апрель (baseline 141.5k)",
        "month": "2026-04",
        # ЗАМОРОЖЕНО: апрель — историческая константа (релиз мерили на апреле).
        # Источник — data/release_apr_frozen.parquet (уже в wide-формате, обогащён).
        # Раньше читали из release_effects.xlsx, но effects.py его периодически
        # затирает → развязали, чтобы апрель нельзя было случайно сломать.
        "source": "frozen",
        "frozen": "release_apr_frozen.parquet",
    },
    {
        "name": "kassa_may",
        "title": "Касса 4.3 — май",
        "month": "2026-05",
        "source": "parquet",
        "baseline_tag": "baseline",
        # tag → df_fte_<tag>.parquet
        "scenarios": {"kassa43": None},
    },
    {
        "name": "release_may",
        "title": "Релиз 2026Q2 — май",
        "month": "2026-05",
        "source": "parquet",
        "baseline_tag": "baseline",
        # релизные доработки на майских словарях (после большого run_all на 202605)
        "scenarios": {"1431": None, "1475": None, "1476": None,
                      "1708": None, "1733": None, "all": None, "all_1708": None},
    },
    {
        "name": "release_jun",
        "title": "Релиз 2026Q2 — июнь (1733: нормы по категориям)",
        "month": "2026-06",
        "source": "parquet",
        "baseline_tag": "baseline",
        # 1733 с per-category нормами вскрытия (algo 2026), окно = чистый июнь.
        # df_fte_*.parquet = последний run_all (--month 202606). ⚠ ОДИН СЛОТ:
        # чтобы сохранить май — заморозить его ДО июньского прогона (образец —
        # release_apr_frozen.parquet). После июньского run_all release_may прочитает
        # уже июньские parquet, пока май не заморожен.
        "scenarios": {"1431": None, "1475": None, "1476": None,
                      "1708": None, "1733": None, "all": None, "all_1708": None},
    },
]

# Порог «яда»: для ~19.5k магазинов норм ΣFTE ~80–180k. >1M = битый словарь
# (например indic с дублями давал 16M). Такие эпохи/сценарии пропускаем.
_POISON_FTE = 1_000_000

SCEN_LABEL = {
    "1431": "1431 шоу-боксы", "1475": "1475 локальный приход",
    "1476": "1476 касса prod_q", "1708": "1708 окно 4 недели",
    "1733": "1733 вскрытие коробов", "all": "ИТОГ s7 без 1708",
    "all_1708": "ИТОГ s7 с 1708", "kassa43": "Касса 4.3 (act 278)",
}


# ─── Биннинги ────────────────────────────────────────────────────────────────

def population_bin(pop) -> str:
    if pd.isna(pop):
        return "—"
    pop = float(pop)
    if pop >= 1_000_000: return "Миллионник (1M+)"
    if pop >= 500_000:   return "Крупный (500K–1M)"
    if pop >= 100_000:   return "Средний (100K–500K)"
    if pop >= 10_000:    return "Малый (10K–100K)"
    return "Село/ПГТ (<10K)"

_POP_ORDER = {"Миллионник (1M+)": 5, "Крупный (500K–1M)": 4, "Средний (100K–500K)": 3,
              "Малый (10K–100K)": 2, "Село/ПГТ (<10K)": 1, "—": 0}

def rto_bin(x) -> str:
    if pd.isna(x) or x <= 0: return "0 (нет RTO)"
    n = int(x); return f"{n}–{n+1} млн"

def rto_order(x) -> int:
    return -1 if (pd.isna(x) or x <= 0) else int(x)


# ─── Общие атрибуты (гео + РТО) ──────────────────────────────────────────────

def _attrs() -> pd.DataFrame | None:
    p = DATA / "v_whs_attrs.parquet"
    if not p.exists():
        return None
    a = pd.read_parquet(p); a.columns = [c.lower() for c in a.columns]
    return a

def _rto() -> pd.DataFrame | None:
    p = DATA / "kch_dict_indic.parquet"
    if not p.exists():
        return None
    ind = pd.read_parquet(p); ind.columns = [c.lower() for c in ind.columns]
    if "opsum" not in ind.columns:
        return None
    # indic.opsum = СРЕДНИЙ ДНЕВНОЙ оборот (avg по дублям, фикс 16M-бага), 1-2 бакета
    # на магазин (по месяцам окна). Берём среднее по бакетам → ср. дневной, ×30.4 →
    # МЕСЯЧНЫЙ оборот в млн ₽ (иначе РТО был ~дневным: max 4 вместо ~64 млн).
    m = ind.groupby("whs_id", as_index=False)["opsum"].mean()
    m["rto_mln"] = m["opsum"] * 30.4 / 1_000_000
    return m[["whs_id", "rto_mln"]]


def _enrich(w: pd.DataFrame) -> pd.DataFrame:
    a = _attrs()
    if a is not None:
        dup = [c for c in ("name", "code") if c in a.columns and c in w.columns]
        w = w.merge(a.drop(columns=dup, errors="ignore"), on="whs_id", how="left")
    r = _rto()
    if r is not None:
        w = w.merge(r, on="whs_id", how="left")
    if "size_of_population" in w.columns:
        w["population_bin"] = w["size_of_population"].apply(population_bin)
        w["population_order"] = w["population_bin"].map(_POP_ORDER).fillna(0).astype(int)
    if "rto_mln" in w.columns:
        w["rto_bin"] = w["rto_mln"].apply(rto_bin)
        w["rto_order"] = w["rto_mln"].apply(rto_order)
    return w


# ─── Сборка wide для эпохи ───────────────────────────────────────────────────

def _build_epoch(ep: dict) -> tuple[pd.DataFrame, list[str]]:
    tags = []
    if ep["source"] == "frozen":
        # Готовый wide (fte_baseline + fte_<tag> + дельты + атрибуты) — отдаём как есть.
        fp = DATA / ep["frozen"]
        if not fp.exists():
            return pd.DataFrame(), []
        w = pd.read_parquet(fp); w.columns = [c.lower() for c in w.columns]
        if w["fte_baseline"].sum() > _POISON_FTE:
            print(f"  ⚠ ЯД: frozen baseline = {w['fte_baseline'].sum():,.0f} FTE — эпоха пропущена")
            return pd.DataFrame(), []
        tags = [c[4:] for c in w.columns if c.startswith("fte_") and c != "fte_baseline"]
        return w, tags        # уже обогащён — _enrich не нужен
    if ep["source"] == "xlsx":
        if not XLSX.exists():
            return pd.DataFrame(), []
        x = pd.read_excel(XLSX, sheet_name=ep["sheet"])
        if x[ep["baseline_col"]].sum() > _POISON_FTE:
            print(f"  ⚠ ЯД: xlsx baseline = {x[ep['baseline_col']].sum():,.0f} FTE — эпоха пропущена (старые parquet сохранены)")
            return pd.DataFrame(), []
        w = pd.DataFrame({"whs_id": x["whs_id"], "fte_baseline": x[ep["baseline_col"]]})
        for tag, col in ep["scenarios"].items():
            if col not in x.columns:
                continue
            if x[col].sum() > _POISON_FTE:
                print(f"  ⚠ ЯД: {tag} = {x[col].sum():,.0f} FTE — сценарий пропущен")
                continue
            w[f"fte_{tag}"] = x[col]
            w[f"delta_{tag}_abs"] = x[col] - x[ep["baseline_col"]]
            w[f"delta_{tag}_pct"] = 100 * (x[col] - x[ep["baseline_col"]]) / x[ep["baseline_col"]].replace(0, np.nan)
            tags.append(tag)
    else:  # parquet
        bp = DATA / f"df_fte_{ep['baseline_tag']}.parquet"
        if not bp.exists():
            return pd.DataFrame(), []
        b = pd.read_parquet(bp).rename(columns={"fte_itog3": "fte_baseline"})
        if b["fte_baseline"].sum() > _POISON_FTE:
            print(f"  ⚠ ЯД: baseline '{ep['baseline_tag']}' = {b['fte_baseline'].sum():,.0f} FTE (битый словарь?) — эпоха пропущена")
            return pd.DataFrame(), []
        w = b[["whs_id", "fte_baseline"]].copy()
        for tag in ep["scenarios"]:
            p = DATA / f"df_fte_{tag}.parquet"
            if not p.exists():
                continue
            f = pd.read_parquet(p)[["whs_id", "fte_itog3"]].rename(columns={"fte_itog3": f"fte_{tag}"})
            if f[f"fte_{tag}"].sum() > _POISON_FTE:
                print(f"  ⚠ ЯД: {tag} = {f[f'fte_{tag}'].sum():,.0f} FTE — сценарий пропущен (битый indic? перегенери df_fte_{tag})")
                continue
            w = w.merge(f, on="whs_id", how="left")
            w[f"delta_{tag}_abs"] = w[f"fte_{tag}"] - w["fte_baseline"]
            w[f"delta_{tag}_pct"] = 100 * w[f"delta_{tag}_abs"] / w["fte_baseline"].replace(0, np.nan)
            tags.append(tag)
    return _enrich(w), tags


# ─── Группировки ─────────────────────────────────────────────────────────────

_ORDER_COL = {"rto_bin": "rto_order", "population_bin": "population_order"}

def group_by(df: pd.DataFrame, by: str | list[str]) -> pd.DataFrame:
    if isinstance(by, str):
        by = [by]
    fte_cols = [c for c in df.columns if c.startswith("fte_")]
    named = {"n_whs": ("whs_id", "count")}
    named.update({c: (c, "sum") for c in fte_cols})
    g = df.groupby(by, dropna=False).agg(**named).reset_index()
    g["n_whs_pct"] = (100 * g["n_whs"] / g["n_whs"].sum()).round(2)
    tags = [c[4:] for c in fte_cols if c != "fte_baseline"]
    for t in tags:
        g[f"delta_{t}_abs"] = g[f"fte_{t}"] - g["fte_baseline"]
        g[f"delta_{t}_pct"] = (100 * g[f"delta_{t}_abs"] / g["fte_baseline"].replace(0, np.nan)).round(2)
    s = by[0] if len(by) == 1 else None
    if s and s in _ORDER_COL and _ORDER_COL[s] in df.columns:
        order = df.groupby(s)[_ORDER_COL[s]].first()
        g = g.assign(_o=g[s].map(order)).sort_values("_o").drop(columns="_o").reset_index(drop=True)
    elif tags:
        g = g.sort_values(f"delta_{tags[0]}_abs").reset_index(drop=True)
    return g


GROUPINGS = ["subfrmt", "region_mnfrmt", "branch_mnfrmt", "fed_region",
             "region", "city_type", "population_bin", "rto_bin"]


def _driver_breakdown(tags: list[str]) -> dict[str, pd.DataFrame]:
    """Подрайверная — только для тегов с df_full_<tag> и df_full_baseline."""
    out = {}
    bp = DATA / "df_full_baseline.parquet"
    if not bp.exists():
        return out
    b = pd.read_parquet(bp); b.columns = [c.lower() for c in b.columns]
    skip = {"whs_id", "name", "code", "day_id", "fte_itog3", "month_id"}
    drv = [c for c in b.columns if c not in skip and pd.api.types.is_numeric_dtype(b[c])]
    bsum = b.groupby("whs_id")[drv].sum().sum()
    for tag in tags:
        ap = DATA / f"df_full_{tag}.parquet"
        if not ap.exists():
            continue
        a = pd.read_parquet(ap); a.columns = [c.lower() for c in a.columns]
        drv_t = [c for c in drv if c in a.columns]
        asum = a.groupby("whs_id")[drv_t].sum().sum()
        rows = [dict(driver=c, sum_baseline=bsum[c], sum_scenario=asum[c],
                     delta_abs=asum[c] - bsum[c],
                     delta_pct=(100 * (asum[c] - bsum[c]) / bsum[c]) if bsum[c] else np.nan)
                for c in drv_t]
        d = pd.DataFrame(rows)
        out[tag] = d.reindex(d["delta_abs"].abs().sort_values(ascending=False).index).reset_index(drop=True)
    return out


# ─── main ────────────────────────────────────────────────────────────────────

def main():
    print("=" * 72)
    print(f"effect_detailed (по эпохам) → {OUT}")
    print("=" * 72)
    for ep in EPOCHS:
        d = OUT / ep["name"]
        d.mkdir(exist_ok=True)
        wide, tags = _build_epoch(ep)
        print(f"\n▸ {ep['title']}")
        if wide.empty or not tags:
            print(f"  ⚠ нет данных/яд (источник {ep['source']}) — пропуск, прежние parquet сохранены")
            continue
        # чистим прошлый результат ТОЛЬКО теперь — когда есть валидная замена
        for old in d.glob("*.parquet"):
            old.unlink()
        print(f"  магазинов: {len(wide):,} | сценарии: {tags}")
        wide.to_parquet(d / "wide.parquet", engine="pyarrow", index=False)
        print(f"  ✓ {ep['name']}/wide.parquet")
        for grp in GROUPINGS:
            if grp not in wide.columns:
                continue
            group_by(wide, grp).to_parquet(d / f"by_{grp}.parquet", engine="pyarrow", index=False)
            print(f"  ✓ {ep['name']}/by_{grp}.parquet")
        # подрайверная (только kassa_may — там есть df_full)
        for tag, dd in _driver_breakdown(tags).items():
            dd.to_parquet(d / f"by_driver_{tag}.parquet", engine="pyarrow", index=False)
            print(f"  ✓ {ep['name']}/by_driver_{tag}.parquet")

    # Единая сводка по месяцам (обе эпохи в одной таблице)
    cs = combined_summary()
    cs.to_parquet(OUT / "summary_by_month.parquet", engine="pyarrow", index=False)
    print(f"\n  ✓ summary_by_month.parquet  ({len(cs)} строк, {cs['month'].nunique()} мес.)")
    print(f"\n✓ Готово: {OUT}")


def combined_summary() -> pd.DataFrame:
    """Единая сводка по ВСЕМ сценариям обеих эпох с группировкой по месяцу.
    Колонки: month, эпоха, сценарий, baseline_эпохи, Σ FTE, Δ FTE, Δ %.
    Абсолюты сравнимы ТОЛЬКО внутри одного месяца (свой baseline); Δ% — между.
    """
    rows = []
    for ep in EPOCHS:
        wp = OUT / ep["name"] / "wide.parquet"
        if not wp.exists():
            continue
        w = pd.read_parquet(wp)
        b = w["fte_baseline"].sum()
        tags = [c[4:] for c in w.columns if c.startswith("fte_") and c != "fte_baseline"]
        rows.append(dict(month=ep["month"], epoch=ep["name"], scenario="baseline",
                         baseline=b, fte=b, delta_abs=0.0, delta_pct=0.0))
        for t in tags:
            s = w[f"fte_{t}"].sum()
            rows.append(dict(month=ep["month"], epoch=ep["name"],
                             scenario=SCEN_LABEL.get(t, t), baseline=b, fte=s,
                             delta_abs=s - b, delta_pct=100 * (s - b) / b if b else np.nan))
    df = pd.DataFrame(rows)
    return df.sort_values(["month", "delta_abs"]).reset_index(drop=True)


def load_wide(epoch: str) -> pd.DataFrame:
    return pd.read_parquet(OUT / epoch / "wide.parquet")

def load_breakdown(epoch: str, by: str) -> pd.DataFrame:
    return pd.read_parquet(OUT / epoch / f"by_{by}.parquet")

def epochs() -> list[dict]:
    return EPOCHS


if __name__ == "__main__":
    main()
