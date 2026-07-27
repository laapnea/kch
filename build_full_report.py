"""Единый отчёт КЧ релиз 2026Q2 — HTML + DOCX + PPTX.
Структура: вводные → 1.Результаты (общий + 1.а операции / 1.б регионы / 1.с РТО /
1.д форматы) → 2.Доп.расчёты (2.а 1708-санити, 2.б 4.3) → 3.Методология/глоссарий.
Срезы — на МАЕ (release_may, baseline 145k). Каждый срез: таблица FTE до/после + Δ%
с прокрасом по знаку (см. report_palette.cell_color). Источник — effect_detailed/.
Запуск: python3 build_full_report.py   (VPN не нужен).
"""
from pathlib import Path
import pandas as pd
import plotly.graph_objects as go
from report_geo import RF_CENTROIDS
from report_palette import (BRAND, BRAND_D, INK, APR, MAY, DIVERGE, PLOT_FONT,
                            SAND, OCHRE, BEIGE, GREEN_TXT, RED_TXT)

ROOT = Path(__file__).parent
ED = ROOT / "effect_detailed"
DATA = ROOT / "data"
GOOD, BAD = SAND, BRAND

CORE = ["1431", "1475", "1476", "1733"]      # реальный эффект
SREZ_TAGS = CORE + ["all"]                    # столбцы срез-таблиц
LABEL = {
    "1431": "1431 · шоу-боксы", "1475": "1475 · локальный приход",
    "1476": "1476 · prod_q с кассы", "1733": "1733 · вскрытие коробов",
    "all": "ИТОГ релиза (4 правки)", "1708": "1708 · окно 4 недели",
    "kassa43": "4.3 · норматив кассы",
}
SHORT = {"1431": "1431", "1475": "1475", "1476": "1476", "1733": "1733",
         "all": "ИТОГ", "1708": "1708", "kassa43": "4.3"}


def _wide(ep):
    w = pd.read_parquet(ED / ep / "wide.parquet"); w.columns = [c.lower() for c in w.columns]
    return w


def matrix():
    a, m = _wide("release_apr"), _wide("release_may")
    ab, mb = a["fte_baseline"].sum(), m["fte_baseline"].sum()
    rows = []
    for t in CORE + ["all"]:
        af, mf = a[f"fte_{t}"].sum(), m[f"fte_{t}"].sum()
        rows.append(dict(tag=t, label=LABEL[t],
                         apr_fte=af, apr_pct=(af - ab) / ab * 100,
                         may_fte=mf, may_pct=(mf - mb) / mb * 100))
    df = pd.DataFrame(rows)
    df.attrs.update(ab=ab, mb=mb)
    a8, m8 = a["fte_1708"].sum(), m["fte_1708"].sum()
    k = _wide("kassa_may"); kb, kf = k["fte_baseline"].sum(), k["fte_kassa43"].sum()
    df.attrs["m1708"] = dict(apr_pct=(a8 - ab) / ab * 100, may_pct=(m8 - mb) / mb * 100)
    df.attrs["kassa"] = dict(may_pct=(kf - kb) / kb * 100, base=kb, fte=kf)
    df.attrs["n_whs_may"] = len(m)
    df.attrs["n_whs_apr"] = len(a)
    return df


# ─── Срез-таблицы (FTE до/после + Δ% на доработку) ───────────────────────────
def srez_table(dim, epoch="release_may", tags=SREZ_TAGS, sort="n_whs"):
    """[значение | n_whs | fte_baseline(до) | (after_<tag>, pct_<tag>)×доработки].
    df.attrs['tags'] — какие доработки реально вошли; df.attrs['dim'] — измерение."""
    g = pd.read_parquet(ED / epoch / f"by_{dim}.parquet")
    out = g[[dim, "n_whs", "fte_baseline"]].copy()
    used = []
    for t in tags:
        if f"fte_{t}" in g.columns:
            out[f"after_{t}"] = g[f"fte_{t}"]
            out[f"pct_{t}"] = g[f"delta_{t}_pct"]
            used.append(t)
    if dim == "rto_bin":
        out = out[out[dim] != "0 (нет RTO)"].copy()
        out["_o"] = out[dim].str.extract(r"(\d+)").astype(float)
        out = out.sort_values("_o").drop(columns="_o")
    elif sort == "n_whs":
        out = out.sort_values("n_whs", ascending=False)
    out = out.reset_index(drop=True)
    out.attrs["tags"] = used
    out.attrs["dim"] = dim
    return out


def ops_tables(tags=SREZ_TAGS):
    """{tag: DataFrame[op, fte_before, fte_after, dfte, dpct]} — затронутые операции."""
    import build_driver_fte as bdf
    out = {}
    for t in tags:
        if (DATA / f"df_full_{t}.parquet").exists():
            d = bdf.op_before_after(t)
            if not d.empty:
                out[t] = d
    return out


def box_groups_1733(ops):
    """Детализация операции «Вскрытие коробов» (1733) по группе товаров 2 ур.0.
    Источник — data/box_groups_1733.parquet (box_groups_1733.py, VPN). None если нет."""
    p = DATA / "box_groups_1733.parquet"
    if not p.exists():
        return None
    g = pd.read_parquet(p); g.columns = [c.lower() for c in g.columns]
    g = g[g["kor"] > 0].copy()
    if "op_cat" in g.columns:        # сворачиваем разрез по операции-категории
        g = g.groupby(["grp_id", "grp_name"], as_index=False).agg(
            kor=("kor", "sum"), qnty=("qnty", "sum"), sku=("sku", "sum"))
    box_fte = 0.0
    d = ops.get("1733")
    if d is not None and not d.empty:
        mrow = d[d["op"].str.contains("Вскрытие", na=False)]
        if not mrow.empty:
            box_fte = float(mrow["dfte"].iloc[0])
    tot = g["kor"].sum() or 1
    g["fte"] = g["kor"] / tot * box_fte
    g["share"] = 100 * g["kor"] / tot
    return g.sort_values("kor", ascending=False).reset_index(drop=True)


def kassa_sht_tables(epoch="kassa_may", month="2026-05-01"):
    """ШТ на кассе (запрос М. Соловьёвой): среднее число товаров/мес на 1 ММ — те, что
    сканируют на кассе за искл. алкоголя/табака/весового (им 5 сек, остальному 4.3 сек).
    Источник — data/df_full_kassa43.parquet (есть prod_q, *_qnty исключений). Разрезы по
    формату/РТО/региону + Δ% FTE 4.3. None, если данных нет."""
    p = DATA / "df_full_kassa43.parquet"
    if not p.exists():
        return None
    d = pd.read_parquet(p); d.columns = [c.lower() for c in d.columns]
    if not {"prod_q", "vesovoy_qnty"}.issubset(d.columns):
        return None
    d["day_id"] = d["day_id"].astype(str)
    d = d[d["day_id"] == month].copy()
    if d.empty:
        return None
    d["sht_all"] = d["prod_q"]
    d["sht_excl"] = d[["alco_qnty", "tobaco_qnty", "vesovoy_qnty"]].sum(axis=1)
    d["sht_43"] = d["sht_all"] - d["sht_excl"]
    w = _wide(epoch)
    keep = ["whs_id", "subfrmt", "rto_bin", "fed_region", "delta_kassa43_pct"]
    m = d.merge(w[keep], on="whs_id", how="left")
    o = dict(n=len(m), avg_all=m["sht_all"].mean(), med_all=m["sht_all"].median(),
             avg_43=m["sht_43"].mean(), med_43=m["sht_43"].median(), total_43=m["sht_43"].sum(),
             excl_pct=m["sht_excl"].sum() / m["sht_all"].sum() * 100,
             alco_pct=m["alco_qnty"].sum() / m["sht_all"].sum() * 100,
             tab_pct=m["tobaco_qnty"].sum() / m["sht_all"].sum() * 100,
             ves_pct=m["vesovoy_qnty"].sum() / m["sht_all"].sum() * 100)

    def by(dim):
        t = (m.groupby(dim).agg(n_whs=("whs_id", "nunique"), sht_all=("sht_all", "mean"),
                                sht_43=("sht_43", "mean"), excl=("sht_excl", "sum"),
                                allq=("sht_all", "sum"), dpct=("delta_kassa43_pct", "mean"))
             .reset_index())
        t["excl_pct"] = t["excl"] / t["allq"] * 100
        return t
    by_format = by("subfrmt").sort_values("n_whs", ascending=False)
    by_rto = by("rto_bin")
    by_rto = by_rto[by_rto["rto_bin"] != "0 (нет RTO)"].copy()
    by_rto["_o"] = by_rto["rto_bin"].str.extract(r"(\d+)").astype(float)
    by_rto = by_rto.sort_values("_o").drop(columns="_o")
    by_region = by("fed_region").sort_values("n_whs", ascending=False).head(15)
    return dict(overall=o, by_format=by_format, by_rto=by_rto, by_region=by_region)


def sanity_1708():
    """Санити-таблица 1708 на фикс-окне (апрель): baseline_sanity vs 1708_sanity, Δ≈0."""
    def s(t):
        p = DATA / f"df_fte_{t}.parquet"
        if not p.exists():
            return None
        d = pd.read_parquet(p); d.columns = [c.lower() for c in d.columns]
        return d[[c for c in d.columns if c.startswith("fte")][0]].sum()
    b, e = s("baseline_sanity"), s("1708_sanity")
    if b is None or e is None:
        return None
    return dict(baseline=b, scenario=e, delta=e - b, pct=(e - b) / b * 100 if b else 0.0)


# ─── фигуры (plotly) ──────────────────────────────────────────────────────────
def _layout(fig, title, h=430):
    fig.update_layout(title=dict(text=f"<b>{title}</b>", font=dict(color=BRAND, size=16),
                                 x=0.5, xanchor="center"),
                      font=PLOT_FONT, height=h, template="plotly_white",
                      legend=dict(orientation="h", yanchor="top", y=-0.12, x=0.5, xanchor="center"),
                      margin=dict(l=60, r=30, t=70, b=60))
    return fig


def fig_summary(mx):
    """Общий график раздела 1: Δ% каждой доработки к baseline (МАЙ), прокрас по знаку."""
    colors = [GREEN_TXT if v > 0 else RED_TXT for v in mx["may_pct"]]
    fig = go.Figure(go.Bar(
        x=mx["label"], y=mx["may_pct"], marker_color=colors,
        text=[f"{v:+.1f}%" for v in mx["may_pct"]], textposition="outside"))
    fig.add_hline(y=0, line_color="#888", line_width=1)
    return _layout(fig, "Эффект доработок на численность, Δ% к baseline (май)", 460)


def fig_waterfall(mx):
    mb = mx.attrs["mb"]
    base = mx.set_index("tag")
    contrib = [(LABEL[t].split(" · ")[1], base.loc[t, "may_fte"] - mb) for t in CORE]
    inter = (base.loc["all", "may_fte"] - mb) - sum(c for _, c in contrib)
    names = ["baseline"] + [n for n, _ in contrib] + ["взаимодействие", "ИТОГ"]
    meas = ["absolute"] + ["relative"] * len(contrib) + ["relative", "total"]
    vals = [mb] + [c for _, c in contrib] + [inter, 0]
    fig = go.Figure(go.Waterfall(
        orientation="v", measure=meas, x=names, y=vals,
        text=[f"{mb:,.0f}"] + [f"{c:+,.0f}" for _, c in contrib] + [f"{inter:+,.0f}", f"{base.loc['all','may_fte']:,.0f}"],
        textposition="outside", connector=dict(line=dict(color="#bbb")),
        increasing=dict(marker_color=BAD), decreasing=dict(marker_color=GOOD),
        totals=dict(marker_color=INK)))
    return _layout(fig, "Из чего складывается ИТОГ релиза (май, FTE)", 470)


def fig_map():
    g = pd.read_parquet(ED / "release_may" / "by_fed_region.parquet")
    g = g[["fed_region", "n_whs", "delta_all_pct"]].dropna(subset=["fed_region"])
    g["lat"] = g["fed_region"].map(lambda s: RF_CENTROIDS.get(s, (None, None))[0])
    g["lon"] = g["fed_region"].map(lambda s: RF_CENTROIDS.get(s, (None, None))[1])
    g = g.dropna(subset=["lat", "lon"])
    fig = go.Figure()
    # силуэт РФ заливкой одной страны — чисто Россия, без соседних государств
    fig.add_choropleth(locations=["Russia"], locationmode="country names", z=[0],
                       colorscale=[[0, "#F1EADF"], [1, "#F1EADF"]], showscale=False,
                       marker_line_color=SAND, marker_line_width=0.8, hoverinfo="skip")
    fig.add_scattergeo(
        lat=g["lat"], lon=g["lon"], mode="markers",
        marker=dict(size=(g["n_whs"] ** 0.5) * 2.4 + 5, color=g["delta_all_pct"],
                    colorscale=DIVERGE, cmid=0, line=dict(width=.6, color="#fff"),
                    colorbar=dict(title="Δ% ИТОГ"), sizemode="diameter"),
        text=g["fed_region"], customdata=g[["n_whs", "delta_all_pct"]],
        hovertemplate="<b>%{text}</b><br>магазинов: %{customdata[0]}<br>Δ ИТОГ: %{customdata[1]:+.1f}%<extra></extra>")
    # visible=False убирает фон/океан/соседей — остаётся только залитый силуэт РФ
    fig.update_geos(visible=False, showframe=False, resolution=50,
                    lataxis_range=[41, 78], lonaxis_range=[19, 180], projection_type="natural earth")
    return _layout(fig, "География эффекта ИТОГ релиза по субъектам РФ (цвет — Δ%, размер — число ТО)", 560)


def fig_bar_dim(dim, title, epoch="release_may", tag="all"):
    g = pd.read_parquet(ED / epoch / f"by_{dim}.parquet")
    col = f"delta_{tag}_pct"
    if col not in g.columns:
        return None
    if dim == "rto_bin":
        g = g[g[dim] != "0 (нет RTO)"].copy()
        g["_o"] = g[dim].str.extract(r"(\d+)").astype(float)
        g = g.sort_values("_o")
    colors = [GREEN_TXT if v > 0 else RED_TXT for v in g[col]]
    fig = go.Figure(go.Bar(x=g[dim].astype(str), y=g[col], marker_color=colors,
                           text=[f"{v:+.1f}%" for v in g[col]], textposition="outside"))
    fig.add_hline(y=0, line_color="#888", line_width=1)
    return _layout(fig, title)


def fig_operations(tag="all"):
    import build_driver_fte as bdf
    fte_d = bdf.fte_delta(tag)
    g = bdf.by_operation(tag, fte_d)
    g = g[g["fte_delta"].abs() >= 1].sort_values("fte_delta")
    colors = [GREEN_TXT if v > 0 else RED_TXT for v in g["fte_delta"]]
    fig = go.Figure(go.Bar(y=g["op"], x=g["fte_delta"], orientation="h", marker_color=colors,
                           text=[f"{v:+,.0f}" for v in g["fte_delta"]], textposition="outside"))
    fig.add_vline(x=0, line_color="#888", line_width=1)
    fig.update_layout(margin=dict(l=300, r=60, t=70, b=40))
    return _layout(fig, "Δ FTE ИТОГа релиза по операциям (май, act_id-уровень)", 470)


def fig_kassa():
    a = pd.read_parquet(ED / "kassa_may" / "by_subfrmt.parquet")
    col = "delta_kassa43_pct"
    colors = [GREEN_TXT if v > 0 else RED_TXT for v in a[col]]
    fig = go.Figure(go.Bar(x=a["subfrmt"].astype(str), y=a[col], marker_color=colors,
                           text=[f"{v:+.2f}%" for v in a[col]], textposition="outside"))
    fig.add_hline(y=0, line_color="#888", line_width=1)
    return _layout(fig, "4.3 · норматив кассы: Δ% по форматам (май, искл. весовой)", 400)


def build_figures():
    mx = matrix()
    figs = {
        "summary": fig_summary(mx),
        "waterfall": fig_waterfall(mx),
        "operations": fig_operations("all"),
        "map": fig_map(),
        "rto": fig_bar_dim("rto_bin", "ИТОГ релиза по РТО (млн ₽/мес, шаг 1 млн, без потолка) — Δ% (май)"),
        "format": fig_bar_dim("subfrmt", "ИТОГ релиза по форматам — Δ% (май)"),
        "kassa": fig_kassa(),
        "kassa_rto": fig_bar_dim("rto_bin", "4.3 по РТО — Δ% (май)", epoch="kassa_may", tag="kassa43"),
    }
    tables = {
        "ops": ops_tables(),
        "regions": srez_table("fed_region"),
        "rto": srez_table("rto_bin"),
        "format": srez_table("subfrmt"),
        "kassa_format": srez_table("subfrmt", epoch="kassa_may", tags=["kassa43"]),
        "kassa_rto": srez_table("rto_bin", epoch="kassa_may", tags=["kassa43"]),
        "sanity1708": sanity_1708(),
        "sht": kassa_sht_tables(),
    }
    tables["box_groups"] = box_groups_1733(tables["ops"])
    return mx, figs, tables


def main(stem="КЧ_релиз_2026Q2_отчёт"):
    import build_report_render as r
    mx, figs, tables = build_figures()
    print("срез-таблицы:",
          f"регионы={len(tables['regions'])}, РТО={len(tables['rto'])}, "
          f"форматы={len(tables['format'])}, операции={ {k: len(v) for k, v in tables['ops'].items()} }")
    r.render_html(mx, figs, tables, ROOT / f"{stem}.html")
    r.render_docx(mx, figs, tables, ROOT / f"{stem}.docx")
    r.render_pptx(mx, figs, tables, ROOT / f"{stem}.pptx")
    print(f"\n✓ Готово: {stem}.{{html,docx,pptx}}")


if __name__ == "__main__":
    main()
