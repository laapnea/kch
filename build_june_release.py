# -*- coding: utf-8 -*-
"""Общий релизный отчёт КЧ 2026Q2 — ТОЛЬКО ИЮНЬ (по образцу build_full_report, без apr/may).

Один срез — чистый июнь 2026 (release_jun, baseline 141 953). Структура как в шаблоне:
  1. Результаты (общий + 1.а операции / 1.б регионы / 1.с РТО / 1.д форматы)
  2. Доп. расчёты (2.а 1708 окно 4 недели / 2.б 4.3 норматив кассы)
  3. Методология + глоссарий
Переиспользует билдеры build_full_report (srez_table/fig_bar_dim/fig_operations/ops_tables
берут epoch=release_jun; df_full в data/ — июньский). Карту/summary/waterfall — компактно тут.
Запуск (без VPN): python3 build_june_release.py → КЧ_релиз_2026Q2_ИЮНЬ_отчёт.html
"""
from pathlib import Path

import numpy as np
import pandas as pd
import plotly.graph_objects as go

import build_full_report as bfr
from report_geo import RF_CENTROIDS
from report_palette import (BRAND, BRAND_D, INK, CREAM, PANEL, BEIGE, SAND, OCHRE,
                            TAUPE, LINE, NOTE_BG, NOTE_BAR, TOT_BG, DIVERGE, PLOT_FONT)

ROOT = bfr.ROOT
ED = bfr.ED
EPOCH = "release_jun"
OUT = ROOT / "КЧ_релиз_2026Q2_ИЮНЬ_отчёт.html"
POS, NEG = BRAND, TAUPE          # рост FTE — красный (внимание), снижение — тёплый тауп

# доработки релиза (реальный эффект) + ИТОГ. Суть — для секции «о доработках».
CORE = ["1431", "1475", "1476", "kassa43", "1733"]
LABEL = {"1431": "1431 · шоу-боксы", "1475": "1475 · локальный приход",
         "1476": "1476 · prod_q с кассы", "kassa43": "4.3 · норматив кассы",
         "1733": "1733 · вскрытие коробов", "all": "ИТОГ релиза",
         "1708": "1708 · окно 4 недели"}
SUT = {
    "1431": "Из счётчиков выкладки (SKU) исключены шоу-бокс-артикулы: готовая витрина-упаковка не требует поштучной выкладки.",
    "1475": "Из счётчиков выкладки (SKU) исключён местный приход (oprt_type 57) — локальные поставки обрабатываются иначе.",
    "1476": "Источник числа продаж на кассе (prod_q) — позиции чеков SALE (txns.standartkass_items) вместо остатков.",
    "kassa43": "Норматив сканирования на кассе 4.3 сек/шт для штучного товара (кроме алкоголя, табака и весового).",
    "1733": "Труд на вскрытие коробов: норма по категории × наполненность (T=норма·n/m_g, m_g — медиана группы, порог >1 шт).",
    "all": "Все 5 доработок в одном расчёте: 1431+1475+1476+4.3+1733. 1708 (окно 28 дней) — отдельный трек, не входит.",
}
GLOSS = [
    ("ПШЕ / FTE", "полная штатная единица, 180 ч/мес"),
    ("baseline", "расчёт по действующей методологии до доработок"),
    ("prod_q", "число проданных на кассе штук за месяц (драйвер кассовых операций)"),
    ("Короб / m_g", "транспортная упаковка; m_g — медиана наполненности товарной группы (шт/короб)"),
    ("РТО", "розничный товарооборот ТО, млн ₽/мес"),
    ("ГО", "управленческая структура сети (округа/группы БФ), не регионы РФ"),
    ("1708", "методологическая правка окна: 28 дней (4 недели) вместо календарного месяца"),
]


def wide() -> pd.DataFrame:
    w = pd.read_parquet(ED / EPOCH / "wide.parquet")
    w.columns = [c.lower() for c in w.columns]
    return w


def matrix_june():
    w = wide()
    b = w["fte_baseline"].sum()
    rows = []
    for t in CORE + ["all"]:
        f = w[f"fte_{t}"].sum()
        rows.append(dict(tag=t, label=LABEL[t], fte=f, delta=f - b, pct=(f - b) / b * 100))
    df = pd.DataFrame(rows)
    df.attrs["b"] = b
    df.attrs["n"] = len(w)
    f8 = w["fte_1708"].sum()
    df.attrs["p1708"] = dict(fte=f8, delta=f8 - b, pct=(f8 - b) / b * 100)
    return df


# ── фигуры ───────────────────────────────────────────────────────────────────
def _layout(fig, title, h=430):
    fig.update_layout(title=dict(text=f"<b>{title}</b>", font=dict(color=BRAND, size=16),
                                 x=0.5, xanchor="center"),
                      font=PLOT_FONT, height=h, template="plotly_white",
                      legend=dict(orientation="h", yanchor="top", y=-0.12, x=0.5, xanchor="center"),
                      margin=dict(l=60, r=30, t=70, b=60))
    return fig


def fig_summary(mx):
    colors = [POS if v > 0 else NEG for v in mx["pct"]]
    fig = go.Figure(go.Bar(x=mx["label"], y=mx["pct"], marker_color=colors,
                           text=[f"{v:+.1f}%" for v in mx["pct"]], textposition="outside"))
    fig.add_hline(y=0, line_color="#888", line_width=1)
    return _layout(fig, "Эффект доработок на численность, Δ% к baseline (июнь)", 460)


def fig_waterfall(mx):
    b = mx.attrs["b"]
    base = mx.set_index("tag")
    contrib = [(LABEL[t].split(" · ")[1], base.loc[t, "delta"]) for t in CORE]
    inter = base.loc["all", "delta"] - sum(c for _, c in contrib)
    names = ["baseline"] + [n for n, _ in contrib] + ["взаимодействие", "ИТОГ"]
    meas = ["absolute"] + ["relative"] * len(contrib) + ["relative", "total"]
    vals = [b] + [c for _, c in contrib] + [inter, 0]
    fig = go.Figure(go.Waterfall(
        orientation="v", measure=meas, x=names, y=vals,
        text=[f"{b:,.0f}"] + [f"{c:+,.0f}" for _, c in contrib] + [f"{inter:+,.0f}", f"{base.loc['all','fte']:,.0f}"],
        textposition="outside", connector=dict(line=dict(color="#bbb")),
        increasing=dict(marker_color=POS), decreasing=dict(marker_color=SAND),
        totals=dict(marker_color=TAUPE)))       # якоря baseline/ИТОГ — спокойный тауп, не чёрный
    return _layout(fig, "Из чего складывается ИТОГ релиза (июнь, FTE)", 470)


def fig_map():
    g = pd.read_parquet(ED / EPOCH / "by_fed_region.parquet")
    g = g[["fed_region", "n_whs", "delta_all_pct"]].dropna(subset=["fed_region"])
    g["lat"] = g["fed_region"].map(lambda s: RF_CENTROIDS.get(s, (None, None))[0])
    g["lon"] = g["fed_region"].map(lambda s: RF_CENTROIDS.get(s, (None, None))[1])
    g = g.dropna(subset=["lat", "lon"])
    fig = go.Figure()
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
    fig.update_geos(visible=False, showframe=False, resolution=50,
                    lataxis_range=[41, 78], lonaxis_range=[19, 180], projection_type="natural earth")
    return _layout(fig, "География эффекта ИТОГ релиза по субъектам РФ (цвет — Δ%, размер — число ТО)", 560)


# ── HTML-хелперы ──────────────────────────────────────────────────────────────
def _dcell(v):
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return "<td>—</td>"
    col = POS if v > 0 else (NEG if v < 0 else INK)
    return f"<td style='color:{col};font-weight:bold'>{v:+.1f}%</td>"


def matrix_html(mx):
    rows = ""
    for _, r in mx.iterrows():
        tot = " class='tot'" if r["tag"] == "all" else ""
        rows += (f"<tr{tot}><td class=l>{r['label']}</td><td>{r['fte']:,.0f}</td>"
                 f"<td>{r['delta']:+,.0f}</td>{_dcell(r['pct'])}"
                 f"<td>{r['delta']/mx.attrs['n']:+.2f}</td></tr>")
    return ("<table><tr><th class=l>Доработка</th><th>ПШЕ (июнь)</th><th>Δ ПШЕ</th>"
            f"<th>Δ %</th><th>Δ ПШЕ/ТТ</th></tr>{rows}</table>")


def srez_html(df, title, tags):
    """[значение | ТО | baseline | Δ% каждой доработки]. Прокрас Δ% по знаку."""
    dim = df.attrs["dim"]
    head = f"<tr><th class=l>{title}</th><th>ТО</th><th>baseline</th>"
    for t in tags:
        head += f"<th>{LABEL.get(t, t).split(' · ')[0]}<br>Δ%</th>"
    head += "</tr>"
    body = ""
    for _, r in df.iterrows():
        body += f"<tr><td class=l>{r[dim]}</td><td>{int(r['n_whs']):,}</td><td>{r['fte_baseline']:,.0f}</td>"
        for t in tags:
            body += _dcell(r.get(f"pct_{t}"))
        body += "</tr>"
    return f"<table class=srez>{head}{body}</table>"


def ops_html(ops, tag="all"):
    d = ops.get(tag)
    if d is None or d.empty:
        return "<p class=sub>нет данных по операциям</p>"
    d = d.reindex(d["dfte"].abs().sort_values(ascending=False).index)
    rows = ""
    for _, r in d.iterrows():
        col = POS if r["dfte"] > 0 else NEG
        # baseline ≈ 0 (операции почти не было) → % бессмысленен, показываем «нов.»
        pct = "нов." if r["fte_before"] < 0.02 * max(r["fte_after"], 1) else f"{r['dpct']:+.1f}%"
        rows += (f"<tr><td class=l>{r['op']}</td><td>{r['fte_before']:,.0f}</td>"
                 f"<td>{r['fte_after']:,.0f}</td>"
                 f"<td style='color:{col};font-weight:bold'>{r['dfte']:+,.0f}</td>"
                 f"<td style='color:{col}'>{pct}</td></tr>")
    return ("<table class=srez><tr><th class=l>Операция (act_id)</th><th>FTE до</th>"
            f"<th>FTE после</th><th>Δ FTE</th><th>Δ%</th></tr>{rows}</table>")


def fightml(fig):
    return fig.to_html(full_html=False, include_plotlyjs=False)


def main():
    mx = matrix_june()
    b = mx.attrs["b"]
    itog = mx[mx["tag"] == "all"].iloc[0]

    # фигуры
    f_sum = fightml(fig_summary(mx))
    f_wf = fightml(fig_waterfall(mx))
    f_map = fightml(fig_map())
    f_rto = fightml(bfr.fig_bar_dim("rto_bin", "ИТОГ релиза по РТО (млн ₽/мес, шаг 1 млн) — Δ% (июнь)",
                                    epoch=EPOCH, tag="all"))
    f_fmt = fightml(bfr.fig_bar_dim("subfrmt", "ИТОГ релиза по форматам — Δ% (июнь)", epoch=EPOCH, tag="all"))
    f_1708 = fightml(bfr.fig_bar_dim("rto_bin", "1708 (окно 4 недели) по РТО — Δ% (июнь)", epoch=EPOCH, tag="1708"))
    f_kassa = fightml(bfr.fig_bar_dim("subfrmt", "4.3 · норматив кассы по форматам — Δ% (июнь)", epoch=EPOCH, tag="kassa43"))

    # таблицы
    tags_srez = CORE + ["all"]
    t_reg = srez_html(bfr.srez_table("fed_region", epoch=EPOCH, tags=tags_srez), "Федеральный округ", tags_srez)
    t_rto = srez_html(bfr.srez_table("rto_bin", epoch=EPOCH, tags=tags_srez), "РТО, млн ₽/мес", tags_srez)
    t_fmt = srez_html(bfr.srez_table("subfrmt", epoch=EPOCH, tags=tags_srez), "Формат", tags_srez)
    t_go = srez_html(bfr.srez_table("region_mnfrmt", epoch=EPOCH, tags=["all"]), "Округ (ГО)", ["all"])
    t_bf = srez_html(bfr.srez_table("branch_mnfrmt", epoch=EPOCH, tags=["all"]), "Группа БФ", ["all"])
    t_mx = matrix_html(mx)

    sut_html = "".join(f"<dt>{LABEL[t]}</dt><dd>{SUT[t]}</dd>" for t in CORE + ["all"])
    gloss_html = "".join(f"<dt>{a}</dt><dd>{d}</dd>" for a, d in GLOSS)

    css = f"""
*{{box-sizing:border-box}}
body{{font-family:Verdana,Geneva,sans-serif;color:{INK};margin:0;background:{CREAM};font-size:14px;line-height:1.55}}
.bar{{background:{BRAND};height:8px}}
.wrap{{max-width:1180px;margin:0 auto;padding:28px;background:{PANEL};box-shadow:0 0 22px #0000000f}}
.brandhdr{{border-left:6px solid {BRAND};padding:6px 0 6px 14px;margin-bottom:8px}}
h1{{font-size:20px;color:{BRAND};margin-top:40px;border-bottom:2px solid {LINE};padding-bottom:6px}}
h2{{font-size:15px;color:{INK};margin-top:24px}}
h3{{font-size:13.5px;color:{TAUPE};margin:16px 0 6px}}
p{{margin:10px 0}} .sub{{color:{TAUPE}}}
.kpi{{display:flex;gap:14px;margin:14px 0;flex-wrap:wrap}}
.kpibox{{flex:1;min-width:180px;background:{NOTE_BG};border:1px solid {LINE};border-left:5px solid {BRAND};border-radius:6px;padding:12px 16px}}
.kpinum{{font-size:24px;color:{BRAND};font-weight:bold}} .kpilbl{{color:{TAUPE};font-size:12px}}
.exec{{background:{NOTE_BG};border-left:5px solid {NOTE_BAR};padding:14px 18px;border-radius:6px;margin:14px 0}}
.exec li{{margin:7px 0}}
.card{{background:{PANEL};border:1px solid {LINE};border-radius:8px;padding:8px;margin:14px 0}}
table{{border-collapse:collapse;width:100%;margin:12px 0;font-size:12.5px}}
th,td{{padding:6px 9px;text-align:right;border-bottom:1px solid {LINE}}}
th{{background:{INK};color:{CREAM};font-weight:normal}}
td.l,th.l{{text-align:left}}
tr.tot{{background:{TOT_BG};font-weight:bold}} tr.tot td{{border-top:2px solid {BRAND}}}
table.srez th{{font-size:11.5px}}
dl{{display:grid;grid-template-columns:230px 1fr;gap:7px 18px;margin:12px 0}}
dt{{font-weight:bold;color:{BRAND};font-size:13px}} dd{{margin:0;font-size:13px}}
.note{{background:{NOTE_BG};border:1px dashed {BRAND};border-radius:6px;padding:11px 16px;margin:12px 0;font-size:13px}}
.scroll{{overflow-x:auto}}
"""

    html = f"""<!doctype html><html lang=ru><head><meta charset=utf-8>
<title>КЧ · релиз 2026Q2 — отчёт (июнь)</title>
<script src="https://cdn.plot.ly/plotly-2.32.0.min.js"></script>
<style>{css}</style></head><body><div class=bar></div><div class=wrap>
<div class=brandhdr>
<div style='font-size:12px;color:{BRAND};font-weight:bold;letter-spacing:1px'>МАГНИТ · ММ · КЧ</div>
<h1 style='border:none;margin:2px 0 0'>Калькулятор численности — отчёт по релизу 2026Q2</h1>
<div class=sub>Один срез — <b>чистый июнь 2026</b> · {mx.attrs['n']:,} активных ТО формата ММ · baseline {b:,.0f} ПШЕ</div>
</div>

<div class=exec><ul>
<li><b>Совокупный эффект релиза (5 доработок) — {itog['pct']:+.1f}% численности</b> ({itog['delta']:+,.0f} ПШЕ, baseline {b:,.0f} → {itog['fte']:,.0f}).</li>
<li>Главный драйвер роста — <b>1733 (вскрытие коробов): {mx[mx.tag=='1733'].iloc[0]['pct']:+.1f}%</b>; снижающие: 1476 ({mx[mx.tag=='1476'].iloc[0]['pct']:+.1f}%), 1431 ({mx[mx.tag=='1431'].iloc[0]['pct']:+.1f}%).</li>
<li>Доп. расчёты (в эффект релиза не входят): <b>1708</b> (окно 4 недели) {mx.attrs['p1708']['pct']:+.1f}%; <b>4.3</b> (норматив кассы) {mx[mx.tag=='kassa43'].iloc[0]['pct']:+.1f}%.</li>
</ul></div>

<h3>О доработках (суть) и глоссарий</h3>
<dl>{sut_html}</dl>
<div class=note><b>Глоссарий.</b><dl style='margin:6px 0 0'>{gloss_html}</dl></div>

<h1>1. Результаты</h1>
<div class=kpi>
<div class=kpibox><div class=kpinum>{itog['pct']:+.1f}%</div><div class=kpilbl>ИТОГ релиза к baseline</div></div>
<div class=kpibox><div class=kpinum>{itog['delta']:+,.0f}</div><div class=kpilbl>Δ ПШЕ (июнь)</div></div>
<div class=kpibox><div class=kpinum>{b:,.0f}</div><div class=kpilbl>baseline ПШЕ</div></div>
<div class=kpibox><div class=kpinum>{mx.attrs['n']:,}</div><div class=kpilbl>торговых точек</div></div>
</div>
<div class=scroll>{t_mx}</div>
<div class=card>{f_sum}</div>
<div class=card>{f_wf}</div>

<h2>1.а. Раскладка ИТОГа по доработкам</h2>
<p>ИТОГ раскрыт по доработкам в waterfall выше: рост даёт только <b>1733 (вскрытие коробов,
+{mx[mx.tag=='1733'].iloc[0]['delta']:,.0f} ПШЕ изолированно)</b>; остальные четыре доработки снижают штат, и с учётом
взаимодействия драйверов итог составляет чистые <b>{itog['delta']:+,.0f} ПШЕ</b>.</p>
<div class=note><b>Почему нельзя «просто сложить операции».</b> Доработки делят одни act_id (например 1476 и 4.3 —
кассу), поэтому act-level декомпозиция ИТОГа через пропорц. распределение искажает величины (короб в ИТОГе
показался бы ~{itog['delta']*1.377:,.0f} вместо реальных +{mx[mx.tag=='1733'].iloc[0]['delta']:,.0f}). Честная раскладка эффекта — по доработкам
(waterfall). Детальная раскладка самой операции вскрытия по товарным группам и каналам — в отдельном отчёте
«1733 · детализация коробов».</p></div>

<h2>1.б. Раскладка по регионам</h2>
<div class=card>{f_map}</div>
<div class=scroll>{t_reg}</div>

<h2>1.с. Раскладка по РТО (шаг 1 млн, без потолка)</h2>
<div class=card>{f_rto}</div>
<div class=scroll>{t_rto}</div>

<h2>1.д. Раскладка по форматам</h2>
<div class=card>{f_fmt}</div>
<div class=scroll>{t_fmt}</div>

<h2>1.е. Свод по ГО (управленческая структура, не регионы РФ)</h2>
<div class=scroll>{t_go}</div>
<div class=scroll>{t_bf}</div>

<h1>2. Доп. расчёты (аффектят, но в эффект релиза не входят)</h1>
<h2>2.а. 1708 — окно 4 недели (методологическая)</h2>
<p class=sub>Окно 28 дней (4 недели) вместо календарного месяца: {mx.attrs['p1708']['delta']:+,.0f} ПШЕ ({mx.attrs['p1708']['pct']:+.1f}%) —
эффект выравнивания по дням недели. Отдельный wvm-пайплайн; в ИТОГ релиза не входит.</p>
<div class=card>{f_1708}</div>

<h2>2.б. 4.3 — норматив скорости кассы (дополнительный)</h2>
<p class=sub>4.3 сек/шт на сканирование (кроме алко/табак/весового): {mx[mx.tag=='kassa43'].iloc[0]['delta']:+,.0f} ПШЕ
({mx[mx.tag=='kassa43'].iloc[0]['pct']:+.1f}%). В ИТОГ релиза входит как одна из доработок; здесь — отдельный разрез.</p>
<div class=card>{f_kassa}</div>

<h1>3. Методология</h1>
<p><b>Период.</b> Чистый июнь 2026 (приходы/продажи 01–30.06); baseline и все доработки — на одних данных.</p>
<p><b>Эффект.</b> ΣПШЕ(доработка) − ΣПШЕ(baseline); ИТОГ — все 5 доработок в одном расчёте (взаимодействие драйверов
показано в waterfall). 1708 и 4.3 — доп. расчёты (1708 не входит в ИТОГ; 4.3 входит).</p>
<p class=sub style='margin-top:22px;font-size:12px'>Сформировано build_june_release.py · источник release_jun (effect_detailed) + df_full (июнь).
Числа не зашиты — из parquet прогона run_june_all.</p>
</div></body></html>"""

    OUT.write_text(html, encoding="utf-8")
    print(f"✓ {OUT.name}: ИТОГ {itog['pct']:+.1f}% ({itog['delta']:+,.0f} ПШЕ), baseline {b:,.0f}")


if __name__ == "__main__":
    main()
