"""Подрайверка: дельта FTE ИТОГа релиза по операциям/драйверам (act_id-уровень).
Воспроизводит формулу algo локально: сек = time_sec(act_id) × драйвер (+40×короб для
1733). Берём изменившиеся драйверы (df_full baseline vs all), переводим Δ счётчика в
секунды по chrono_1, агрегируем по операциям и масштабируем к известной дельте FTE.
Выход: effect_detailed/release_may/by_operation_all.parquet.
"""
from pathlib import Path
import pandas as pd
import numpy as np

ROOT = Path(__file__).parent
DATA = ROOT / "data"
ED = ROOT / "effect_detailed"
BOX_SEC = 40.0  # +40 сек на короб (HRCORECB-1733, вскрытие/выкладка)


def _full(tag):
    d = pd.read_parquet(DATA / f"df_full_{tag}.parquet"); d.columns = [c.lower() for c in d.columns]
    return d


def driver_time_op():
    """dr_name → (Σ time_sec по act_id, доминирующая операция) из chrono_1."""
    ch = pd.read_parquet(DATA / "chrono_1.parquet"); ch.columns = [c.lower() for c in ch.columns]
    ch["dr_name"] = ch["dr_name"].astype(str).str.lower()
    ch = ch[ch["dr_name"] != "0"]
    tsum = ch.groupby("dr_name")["time_sec"].sum()
    op = (ch.sort_values("time_sec", ascending=False)
            .groupby("dr_name")["op"].first())
    return tsum, op


def build(tag="all", fte_delta_total=None):
    base, scen = _full("baseline"), _full(tag)
    skip = {"whs_id", "name", "code", "day_id", "fte_itog3", "month_id",
            "work_time_begin", "work_time_end", "hours_of_work"}
    drv = [c for c in scen.columns if c not in skip and pd.api.types.is_numeric_dtype(scen[c])]
    bs = base[[c for c in drv if c in base.columns]].sum()
    sc = scen[drv].sum()
    tsum, op_map = driver_time_op()

    rows = []
    for c in drv:
        dlt = sc.get(c, 0) - bs.get(c, 0)
        if abs(dlt) < 1e-9:
            continue
        if c.endswith("_kor"):                       # 1733: вскрытие коробов, +40 сек
            tpu, op = BOX_SEC, "Вскрытие и выкладка коробов (1733)"
        elif c in tsum.index:                        # обычный драйвер: Σ time_sec по act_id
            tpu, op = float(tsum[c]), op_map.get(c, "—")
        else:
            continue                                 # драйвер без нормо-времени — пропуск
        rows.append(dict(driver=c, delta_cnt=dlt, time_per_unit=tpu, sec_delta=dlt * tpu, op=op))
    d = pd.DataFrame(rows)
    if d.empty:
        return d
    # масштабируем секунды к известной дельте FTE (FTE ∝ секунды)
    if fte_delta_total is not None and d["sec_delta"].sum() != 0:
        d["fte_delta"] = fte_delta_total * d["sec_delta"] / d["sec_delta"].sum()
    else:
        d["fte_delta"] = np.nan
    return d.sort_values("fte_delta", key=abs, ascending=False).reset_index(drop=True)


def by_operation(tag="all", fte_delta_total=None):
    d = build(tag, fte_delta_total)
    if d.empty:
        return d
    g = (d.groupby("op", as_index=False)
           .agg(fte_delta=("fte_delta", "sum"), sec_delta=("sec_delta", "sum"),
                drivers=("driver", lambda s: ", ".join(s))))
    return g.sort_values("fte_delta", ascending=False).reset_index(drop=True)


REAL_TAGS = ["1431", "1475", "1476", "1733", "all"]   # реальный эффект (1708 — артефакт)
LBL = {"1431": "1431 шоу-боксы", "1475": "1475 локальный приход",
       "1476": "1476 prod_q с кассы", "1733": "1733 вскрытие коробов",
       "all": "ИТОГ релиза (4 правки)"}


def fte_delta(tag, base="baseline"):
    """Дельта суммарного FTE сценария к baseline (из df_fte_*)."""
    def s(t):
        d = pd.read_parquet(DATA / f"df_fte_{t}.parquet"); d.columns = [c.lower() for c in d.columns]
        return d[[c for c in d.columns if c.startswith("fte")][0]].sum()
    return s(tag) - s(base)


def available(tags=REAL_TAGS):
    """Теги реального эффекта, для которых есть df_full (готовы к подрайверке)."""
    return [t for t in tags if (DATA / f"df_full_{t}.parquet").exists()]


def op_table(tag):
    """Готовая таблица «операция → Δ FTE» для тега (масштабирована к факт. дельте)."""
    fd = fte_delta(tag)
    g = by_operation(tag, fd)
    return g, fd


def driver_table(tag):
    """Готовая таблица «драйвер → Δ FTE»."""
    fd = fte_delta(tag)
    return build(tag, fd), fd


def _fte_sum(tag):
    d = pd.read_parquet(DATA / f"df_fte_{tag}.parquet"); d.columns = [c.lower() for c in d.columns]
    return d[[c for c in d.columns if c.startswith("fte")][0]].sum()


def _op_seconds(full_df, drv, tsum, op_map):
    """Σ нормо-секунд по операциям для df_full (ВСЕ драйверы, не только изменившиеся)."""
    s = full_df[[c for c in drv if c in full_df.columns]].sum()
    rows = []
    for c in s.index:
        if c.endswith("_kor"):
            tpu, op = BOX_SEC, "Вскрытие и выкладка коробов (1733)"
        elif c in tsum.index:
            tpu, op = float(tsum[c]), op_map.get(c, "—")
        else:
            continue
        rows.append((op, s[c] * tpu))
    return pd.DataFrame(rows, columns=["op", "sec"]).groupby("op")["sec"].sum()


def op_before_after(tag, min_abs=1.0):
    """Операции с FTE до/после/Δ/Δ%. До = baseline-структура (доля нормо-секунд ×
    baseline FTE); после = до + ЧИСТАЯ Δ (op_table, только изменившиеся драйверы).
    Так «проверка сроков» (Δ≈0) отсеивается, а у затронутых операций Δ без артефакта."""
    base = _full("baseline")
    skip = {"whs_id", "name", "code", "day_id", "fte_itog3", "month_id",
            "work_time_begin", "work_time_end", "hours_of_work"}
    drv = [c for c in base.columns if c not in skip and pd.api.types.is_numeric_dtype(base[c])]
    tsum, op_map = driver_time_op()
    sec_b = _op_seconds(base, drv, tsum, op_map)
    fte_before = sec_b / sec_b.sum() * _fte_sum("baseline")     # Series op → FTE до
    g, _ = op_table(tag)                                        # op → чистая Δ FTE
    dmap = g.set_index("op")["fte_delta"] if not g.empty else pd.Series(dtype=float)
    rows = []
    for op in set(fte_before.index) | set(dmap.index):
        before = float(fte_before.get(op, 0.0))
        d = float(dmap.get(op, 0.0))
        rows.append(dict(op=op, fte_before=before, fte_after=before + d, dfte=d))
    df = pd.DataFrame(rows)
    # Δ% осмысленно только при заметной базе; у «новых» операций (короба: 0→много)
    # before≈0 даёт абсурдные проценты → NaN (в отчёте «—», смотрим на Δ FTE).
    df["dpct"] = 100 * df["dfte"] / df["fte_before"]
    df.loc[df["fte_before"] < 50, "dpct"] = np.nan
    df = df[df["dfte"].abs() > min_abs]
    return df.sort_values("dfte", key=abs, ascending=False).reset_index(drop=True)


if __name__ == "__main__":
    # дельта FTE ИТОГа (май): all − baseline
    a = pd.read_parquet(ED / "release_may" / "wide.parquet"); a.columns = [c.lower() for c in a.columns]
    fte_d = a["fte_all"].sum() - a["fte_baseline"].sum()
    print(f"дельта FTE ИТОГа (май) = {fte_d:+,.0f}")
    drv = build("all", fte_d)
    print("\n— по драйверам —")
    print(drv[["driver", "delta_cnt", "time_per_unit", "fte_delta", "op"]].to_string(index=False))
    g = by_operation("all", fte_d)
    print("\n— по операциям —")
    print(g[["op", "fte_delta", "drivers"]].to_string(index=False))
    print(f"\nконтроль: Σ fte_delta = {drv['fte_delta'].sum():+,.0f} (должно ≈ {fte_d:+,.0f})")
    (ED / "release_may").mkdir(exist_ok=True)
    g.to_parquet(ED / "release_may" / "by_operation_all.parquet", index=False)
    drv.to_parquet(ED / "release_may" / "by_driver_all.parquet", index=False)
    print("✓ by_operation_all.parquet, by_driver_all.parquet")
