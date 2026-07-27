"""Единый Excel-свод эффектов релиза КЧ (без PDF/HTML).

Один файл КЧ_релиз_<epoch>_эффекты.xlsx, листы:
  1. Доработки   — суть каждой правки + глоссарий (что такое prod_q, ПШЕ, ТТ, РТО, ГО)
  2. Свод        — по доработке: Δ абс ПШЕ, Δ% ПШЕ, Δ ПШЕ/ТТ
  3. Лиги РТО    — разрез по РТО шаг 3 млн: те же метрики на доработку
  4. Распределение — внутри лиги РТО: доля ТТ по бинам Δ ПШЕ/ТТ (кто снизился/вырос и насколько)
  5. ГО          — свод по Группам Округов (region_mnfrmt), не по регионам РФ
  6. Сырьё (ТТ)  — по каждой ТТ: РТО, ПШЕ baseline, ПШЕ после каждой доработки, ИТОГ, Δ

Источник: effect_detailed/<epoch>/wide.parquet (per-store FTE + атрибуты).
Запуск: python3 build_excel_report.py --epoch release_may   (или release_jun)
"""
import argparse
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).parent
ED = ROOT / "effect_detailed"

# ПШЕ = плановая штатная единица (FTE). ТТ = торговая точка. РТО = товарооборот, млн ₽/мес. ГО = группа округов.
LABEL = {
    "1431": "1431 · Шоу-боксы (SRP)", "1475": "1475 · Локальный приход",
    "1476": "1476 · prod_q с кассы", "1733": "1733 · Вскрытие коробов",
    "1708": "1708 · Окно 4 недели (методолог.)", "all": "ИТОГ релиза (4 правки)",
    "all_1708": "ИТОГ + 1708",
}
SUT = {  # бизнес-суть: чтобы не забывалось, что за доработка
    "1431": "Убрать двойной счёт SKU в шоу-боксах (вторичная упаковка, выкладывается на полку целиком).",
    "1475": "Учесть приход от местных поставщиков напрямую (минуя РЦ, тип операции 57) в нагрузке приёмки.",
    "1476": "Число проданных штук (prod_q) брать из чеков (v_pos_txn), а не из приходов — точнее отражает кассу.",
    "1733": "Добавить труд на вскрытие и выкладку коробов. Короб = штук прихода ÷ кратность вложения (minpart).",
    "1708": "Методологическая: окно усреднения приходов = фикс. 28 дней. В ИТОГ релиза НЕ входит (эффект = артефакт окна).",
    "all": "Совокупный эффект 4 правок 1431+1475+1476+1733 (единственный комбинированный сценарий).",
    "all_1708": "ИТОГ + 1708 (5 правок) — справочно.",
}
GLOSSARY = [
    ("ПШЕ", "Плановая штатная единица = FTE (эквивалент полной занятости, 1 ПШЕ ≈ 180 ч/мес)."),
    ("ТТ", "Торговая точка (магазин)."),
    ("ПШЕ/ТТ", "ПШЕ в среднем на одну торговую точку (изменение = средняя Δ ПШЕ на магазин)."),
    ("РТО", "Розничный товарооборот магазина, млн ₽/мес."),
    ("ГО", "Группа Округов — корпоративный регион ММ (region_mnfrmt), напр. «Московский ММ»."),
    ("baseline", "Действующая методология КЧ до правок — точка отсчёта эффекта."),
    ("prod_q", "Число проданных за месяц штук товара на кассе (штучный товар)."),
    ("короб", "Штук прихода ÷ кратность вложения (minpart). Единица труда вскрытия/выкладки (правка 1733)."),
    ("SKU", "Товарная позиция (артикул)."),
    ("*_kor / *_sku", "Счётчики коробов / SKU по каналам (алко, заморозка, ФРОВ, местный, скоропорт, товар РЦ)."),
    ("Δ", "Изменение к baseline (после − до). Δ ПШЕ < 0 — снижение штата, > 0 — рост."),
]
CORE = ["1431", "1475", "1476", "1733"]
RTO_STEP = 3        # млн ₽/мес — шаг лиги РТО
RTO_CAP = 30        # выше — единый бакет «30+ млн»
DIST_BINS = [-np.inf, -0.5, -0.3, -0.1, 0.1, 0.3, 0.5, np.inf]
DIST_LBL = ["≤ −0.5", "−0.5…−0.3", "−0.3…−0.1", "≈0 (−0.1…+0.1)", "+0.1…+0.3", "+0.3…+0.5", "≥ +0.5"]

RED = "E5051F"; INK = "2A2622"; CREAM = "FBF7F0"; TOT = "FBEFE9"


def load(epoch):
    w = pd.read_parquet(ED / epoch / "wide.parquet"); w.columns = [c.lower() for c in w.columns]
    tags = [c[4:] for c in w.columns if c.startswith("fte_") and c != "fte_baseline"]
    order = [t for t in CORE + ["all", "1708", "all_1708"] if t in tags]
    return w, order


def rto_league(x):
    if pd.isna(x) or x <= 0:
        return (999, "нет РТО")
    n = int(x // RTO_STEP) * RTO_STEP
    if n >= RTO_CAP:
        return (RTO_CAP, f"{RTO_CAP}+ млн")
    return (n, f"{n}–{n + RTO_STEP} млн")


def metrics(df, tag):
    """Δ абс ПШЕ, Δ% ПШЕ, Δ ПШЕ/ТТ для группы df и доработки tag."""
    base = df["fte_baseline"].sum(); after = df[f"fte_{tag}"].sum()
    dabs = after - base; n = len(df)
    return dict(dabs=dabs, dpct=(dabs / base * 100 if base else 0.0), dtt=(dabs / n if n else 0.0))


# ─── сборка листов (DataFrame) ───────────────────────────────────────────────
def sheet_dorabotki(order):
    rows = [dict(Код=t.upper(), Доработка=LABEL[t], **{"Бизнес-суть": SUT[t]}) for t in order]
    return pd.DataFrame(rows)

def sheet_glossary():
    return pd.DataFrame(GLOSSARY, columns=["Термин", "Определение"])

def sheet_svod(w, order):
    base = w["fte_baseline"].sum(); n = len(w)
    rows = []
    for t in order:
        m = metrics(w, t)
        rows.append({"Доработка": LABEL[t], "ПШЕ до (baseline)": base,
                     "ПШЕ после": w[f"fte_{t}"].sum(), "Δ абс ПШЕ": m["dabs"],
                     "Δ% ПШЕ": m["dpct"], "Δ ПШЕ/ТТ": m["dtt"]})
    df = pd.DataFrame(rows)
    df.attrs["n"] = n
    return df

def _breakdown(w, order, keycol, keyname, sort_by_key=True):
    """Разрез (лиги/ГО): на группу — n ТТ, baseline, и по доработке Δ%, Δ ПШЕ/ТТ."""
    rows = []
    for kv, g in w.groupby(keycol):
        r = {keyname: kv, "ТТ": len(g), "ПШЕ baseline": g["fte_baseline"].sum(),
             "ПШЕ/ТТ baseline": g["fte_baseline"].mean()}
        for t in order:
            m = metrics(g, t)
            r[f"{t} Δ% ПШЕ"] = m["dpct"]
            r[f"{t} Δ ПШЕ/ТТ"] = m["dtt"]
        rows.append(r)
    df = pd.DataFrame(rows)
    return df

def sheet_league(w, order):
    w = w.copy()
    lg = w["rto_mln"].map(rto_league)
    w["_ord"] = [x[0] for x in lg]; w["Лига РТО"] = [x[1] for x in lg]
    df = _breakdown(w, order, "Лига РТО", "Лига РТО")
    ordmap = w.drop_duplicates("Лига РТО").set_index("Лига РТО")["_ord"]
    df["_o"] = df["Лига РТО"].map(ordmap); df = df.sort_values("_o").drop(columns="_o").reset_index(drop=True)
    return df

def sheet_go(w, order):
    df = _breakdown(w, order, "region_mnfrmt", "ГО (группа округов)")
    return df.sort_values("ТТ", ascending=False).reset_index(drop=True)

def sheet_distribution(w, tag="all"):
    """Внутри лиги РТО: доля ТТ (%) по бинам Δ ПШЕ/ТТ (кто снизился/вырос и насколько)."""
    w = w.copy()
    lg = w["rto_mln"].map(rto_league)
    w["_ord"] = [x[0] for x in lg]; w["Лига РТО"] = [x[1] for x in lg]
    w["_d"] = w[f"fte_{tag}"] - w["fte_baseline"]        # Δ ПШЕ на ТТ (= Δ ПШЕ/ТТ)
    w["_bin"] = pd.cut(w["_d"], DIST_BINS, labels=DIST_LBL)
    cnt = w.groupby(["_ord", "Лига РТО", "_bin"], observed=True).size().rename("n").reset_index()
    tot = w.groupby(["_ord", "Лига РТО"], observed=True).size().rename("N").reset_index()
    cnt = cnt.merge(tot, on=["_ord", "Лига РТО"])
    cnt["доля"] = cnt["n"] / cnt["N"] * 100
    out = (cnt.pivot_table(index=["_ord", "Лига РТО", "N"], columns="_bin",
                           values="доля", observed=True).fillna(0.0).reset_index())
    out = out.sort_values("_ord").drop(columns="_ord").rename(columns={"N": "ТТ"})
    for b in DIST_LBL:                       # показать ВСЕ бины (в т.ч. «снизилось»), даже пустые
        if b not in out.columns:
            out[b] = 0.0
    out = out[["Лига РТО", "ТТ"] + DIST_LBL]
    mean_d = w.groupby("Лига РТО")["_d"].mean().rename("ср Δ ПШЕ/ТТ").reset_index()
    out = out.merge(mean_d, on="Лига РТО")
    return out

def sheet_raw(w, order):
    cols = {"whs_id": "whs_id", "name": "ТТ", "region_mnfrmt": "ГО", "rto_mln": "РТО млн"}
    df = w[[c for c in cols if c in w.columns]].rename(columns=cols).copy()
    lg = w["rto_mln"].map(rto_league); df["Лига РТО"] = [x[1] for x in lg]
    df["ПШЕ baseline (стар. метода)"] = w["fte_baseline"]
    for t in order:
        df[f"ПШЕ после {t}"] = w[f"fte_{t}"]
    df["Δ ИТОГ абс ПШЕ"] = w.get("fte_all", w["fte_baseline"]) - w["fte_baseline"]
    return df.sort_values("РТО млн", ascending=False).reset_index(drop=True)


# ─── запись xlsx с оформлением ───────────────────────────────────────────────
def write_xlsx(sheets, out):
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter
    with pd.ExcelWriter(out, engine="openpyxl") as xl:
        for name, df in sheets:
            df.to_excel(xl, sheet_name=name[:31], index=False)
        for name, df in sheets:
            ws = xl.sheets[name[:31]]
            # шапка
            for c in range(1, df.shape[1] + 1):
                cell = ws.cell(1, c)
                cell.font = Font(bold=True, color="FFFFFF", size=10)
                cell.fill = PatternFill("solid", fgColor=INK)
                cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            ws.freeze_panes = "A2"
            # ширины + формат чисел
            for c in range(1, df.shape[1] + 1):
                col = df.columns[c - 1]; L = get_column_letter(c)
                width = min(max(len(str(col)) + 2, df.iloc[:, c - 1].astype(str).str.len().max() if len(df) else 10), 46)
                ws.column_dimensions[L].width = max(9, width)
                fmt = None
                if "Δ%" in col or "%" in col:
                    fmt = "+0.0;-0.0"
                elif "ПШЕ/ТТ" in col or "Δ ПШЕ/ТТ" in col:
                    fmt = "+0.000;-0.000"
                elif "ПШЕ" in col or "абс" in col:
                    fmt = "#,##0.0"
                elif "РТО" in col:
                    fmt = "0.0"
                if fmt:
                    for r in range(2, df.shape[0] + 2):
                        ws.cell(r, c).number_format = fmt
    print(f"  ✓ {out.name}  ({len(sheets)} листов)")


def main(epoch):
    w, order = load(epoch)
    print(f"эпоха {epoch}: {len(w):,} ТТ, доработки: {order}")
    sheets = [
        ("Доработки", sheet_dorabotki(order)),
        ("Глоссарий", sheet_glossary()),
        ("Свод", sheet_svod(w, order)),
        ("Лиги РТО (3 млн)", sheet_league(w, order)),
        ("Распределение по лигам", sheet_distribution(w, "all" if "all" in order else order[-1])),
        ("ГО (группы округов)", sheet_go(w, order)),
        ("Сырьё по ТТ", sheet_raw(w, order)),
    ]
    out = ROOT / f"КЧ_релиз_{epoch}_эффекты.xlsx"
    write_xlsx(sheets, out)
    return out


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--epoch", default="release_may", help="release_may / release_jun / kassa_may")
    a = p.parse_args()
    main(a.epoch)
