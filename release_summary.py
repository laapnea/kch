"""Сводный отчёт релиза 2026Q2: красивый Excel + Plotly HTML-дашик.

Источники: effect_detailed/*.parquet + data/df_fte_*.parquet
Выгрузки:
  - release_summary.xlsx       стилизованная сводка для отчёта
  - release_dashboard.html     интерактивный single-file dashboard

Палитра (приглушённо-алый акцент по запросу):
  ACCENT      = #C0392B   firebrick — для шапок и итогов
  ACCENT_BG   = #FCE8E5   светлый алый — фон шапки
  DELTA_POS   = #C0392B   FTE вырос (нужно больше людей — плохо для бизнеса)
  DELTA_NEG   = #1E8449   FTE упал  (экономия — хорошо для бизнеса)
  NEUTRAL     = #95A5A6
  TEXT        = #2C3E50
  PAGE_BG     = #FAFAFA
"""
from __future__ import annotations
from pathlib import Path
import datetime as dt

import numpy as np
import pandas as pd

import plotly.graph_objects as go
import plotly.io as pio
from plotly.subplots import make_subplots

ROOT   = Path(__file__).parent
DATA   = ROOT / "data"
DETAIL = ROOT / "effect_detailed"
XLSX   = ROOT / "release_summary.xlsx"
HTML   = ROOT / "release_dashboard.html"

# Палитра
ACCENT    = "#C0392B"   # firebrick / алый
ACCENT_BG = "#FCE8E5"
DELTA_POS = "#C0392B"   # рост FTE = тратим больше — отмечаем алым
DELTA_NEG = "#1E8449"   # снижение FTE = экономия — зелёный
NEUTRAL   = "#95A5A6"
TEXT      = "#2C3E50"
PAGE_BG   = "#FAFAFA"


# ═══════════════════════════════════════════════════════════════════════════
# DATA
# ═══════════════════════════════════════════════════════════════════════════

def load_summary() -> pd.DataFrame:
    """Сводка по всем сценариям (Σ FTE, Δ vs baseline, %)."""
    rows = []
    b_total = None
    for f in sorted(DATA.glob("df_fte_*.parquet")):
        tag = f.stem.replace("df_fte_", "")
        df = pd.read_parquet(f, columns=["fte_itog3"])
        s = df.fte_itog3.sum()
        rows.append({"tag": tag, "n_whs": len(df), "fte_total": s})
        if tag == "baseline":
            b_total = s
    df = pd.DataFrame(rows)
    if b_total:
        df["delta_abs"] = df.fte_total - b_total
        df["delta_pct"] = 100 * df.delta_abs / b_total
    df["label"] = df.tag.map({
        "baseline":        "baseline (контроль)",
        "1431":            "1431 шоу-боксы",
        "1475":            "1475 локальный приход",
        "1476":            "1476 касса (prod_q)",
        "1708":            "1708 окно 4 нед (28 дн)",
        "1733":            "1733 вскрытие коробов",
        "1731_frcst":      "1731 wms-forecast (sanity)",
        "kassa_4_3sec":    "Кассовая дисциплина 4.3 сек/шт",
        "baseline_sanity": "baseline sanity (фикс. апрель)",
        "1708_sanity":     "1708 sanity (фикс. апрель)",
        "all":             "🎯 ИТОГ без 1708",
        "all_1708":        "🎯 ИТОГ с 1708",
    }).fillna(df.tag)
    return df


def load_wide() -> pd.DataFrame:
    return pd.read_parquet(DETAIL / "wide_per_store.parquet")


def load_breakdown(by: str) -> pd.DataFrame:
    p = DETAIL / f"by_{by}.parquet"
    return pd.read_parquet(p) if p.exists() else pd.DataFrame()


# ═══════════════════════════════════════════════════════════════════════════
# EXCEL (стилизованный)
# ═══════════════════════════════════════════════════════════════════════════

def build_xlsx():
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.formatting.rule import ColorScaleRule
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    wb.remove(wb.active)

    summary = load_summary()
    wide = load_wide()

    # ─── Стили ──────────────────────────────────────────────────────────────
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    header_fill = PatternFill("solid", fgColor=ACCENT.lstrip("#"))
    title_font  = Font(name="Calibri", size=14, bold=True, color=ACCENT.lstrip("#"))
    total_font  = Font(name="Calibri", size=11, bold=True)
    total_fill  = PatternFill("solid", fgColor=ACCENT_BG.lstrip("#"))
    thin = Side(border_style="thin", color="DDDDDD")
    cell_border = Border(top=thin, bottom=thin, left=thin, right=thin)

    def style_header(ws, row, cols):
        for c in range(1, cols + 1):
            cell = ws.cell(row=row, column=c)
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            cell.border = cell_border

    def autofit(ws, max_width=40):
        for col in ws.columns:
            mx = 0
            letter = col[0].column_letter
            for c in col:
                try:
                    if c.value is not None:
                        mx = max(mx, len(str(c.value)))
                except Exception:
                    pass
            ws.column_dimensions[letter].width = min(max(mx + 2, 8), max_width)

    def write_df(ws, df, start_row=1, title=None, money_cols=(), int_cols=(),
                  pct_cols=(), delta_cols=(), totals=False):
        if title:
            ws.cell(row=start_row, column=1, value=title).font = title_font
            start_row += 2
        # Header
        for j, col in enumerate(df.columns, start=1):
            ws.cell(row=start_row, column=j, value=str(col))
        style_header(ws, start_row, len(df.columns))
        # Body
        for i, row in enumerate(df.itertuples(index=False), start=start_row + 1):
            for j, val in enumerate(row, start=1):
                cell = ws.cell(row=i, column=j, value=val)
                cell.border = cell_border
                col_name = df.columns[j - 1]
                if col_name in money_cols:
                    cell.number_format = "#,##0"
                elif col_name in int_cols:
                    cell.number_format = "#,##0"
                elif col_name in pct_cols:
                    cell.number_format = "0.00%"
                    if isinstance(val, (int, float)):
                        cell.value = val / 100  # переводим в долю
                elif col_name in delta_cols:
                    cell.number_format = "+#,##0;-#,##0;0"
        end_row = start_row + len(df)
        # Цветовая шкала для delta_cols
        for col_name in delta_cols:
            if col_name in df.columns:
                j = list(df.columns).index(col_name) + 1
                letter = get_column_letter(j)
                rng = f"{letter}{start_row+1}:{letter}{end_row}"
                rule = ColorScaleRule(
                    start_type="min", start_color="1E8449",   # зелёный (экономия)
                    mid_type="num",  mid_value=0, mid_color="FFFFFF",
                    end_type="max",  end_color="C0392B",       # алый (рост)
                )
                ws.conditional_formatting.add(rng, rule)
        autofit(ws)
        return end_row

    # ════ Лист 1: Сводка по сценариям ═══════════════════════════════════════
    ws = wb.create_sheet("Сводка")
    head = summary[["label", "tag", "n_whs", "fte_total", "delta_abs", "delta_pct"]].copy()
    head = head.rename(columns={
        "label": "Сценарий", "tag": "Тег", "n_whs": "Магазинов",
        "fte_total": "Σ FTE", "delta_abs": "Δ FTE", "delta_pct": "Δ %"
    })
    write_df(
        ws, head, start_row=1,
        title="Сводный эффект релиза КЧ 2026Q2 (month_id = 202605)",
        money_cols={"Σ FTE"}, int_cols={"Магазинов"},
        pct_cols={"Δ %"}, delta_cols={"Δ FTE"},
    )

    # ════ Лист 2-N: разрезы ══════════════════════════════════════════════════
    GROUPS = [
        ("subfrmt",        "По формату",            "Формат"),
        ("region_mnfrmt",  "По региону ММ",         "Регион ММ"),
        ("branch_mnfrmt",  "По филиалу ММ",         "Филиал"),
        ("rto_bin",        "По бинам РТО",          "РТО, млн ₽/мес"),
        ("city_type",      "По типу нас. пункта",   "Тип нас. пункта"),
        ("population_bin", "По бинам населения",    "Население"),
        ("fed_region",     "По федеральному округу","ФО"),
    ]
    for grp_col, sheet_name, ru_label in GROUPS:
        b = load_breakdown(grp_col)
        if b.empty:
            continue
        # Готовим красивые колонки
        b = b.rename(columns={
            grp_col: ru_label, "n_whs": "Магазинов", "n_whs_pct": "Доля магазинов",
            "fte_baseline": "Σ FTE baseline", "fte_all": "Σ FTE all",
            "delta_abs": "Δ FTE", "delta_pct": "Δ %",
            "avg_delta_pct_per_store": "Средний Δ % по магазину",
        })
        ws = wb.create_sheet(sheet_name[:31])
        write_df(
            ws, b, start_row=1, title=sheet_name,
            money_cols={"Σ FTE baseline", "Σ FTE all"},
            int_cols={"Магазинов"},
            pct_cols={"Δ %", "Доля магазинов", "Средний Δ % по магазину"},
            delta_cols={"Δ FTE"},
        )

    # ════ Топ магазинов рост/падение (по s7_all) ═════════════════════════════
    if "delta_fte" in wide.columns:
        top_g = wide.nlargest(20, "delta_fte")[["whs_id", "name", "subfrmt",
                                                  "region_mnfrmt",
                                                  "fte_baseline", "fte_all", "delta_fte", "delta_pct"]]
        top_d = wide.nsmallest(20, "delta_fte")[["whs_id", "name", "subfrmt",
                                                  "region_mnfrmt",
                                                  "fte_baseline", "fte_all", "delta_fte", "delta_pct"]]
        for sheet, df_top, title in [
            ("Топ-20 рост FTE", top_g, "Топ-20 магазинов: наибольший РОСТ FTE (s7_all vs baseline)"),
            ("Топ-20 экономия FTE", top_d, "Топ-20 магазинов: наибольшая ЭКОНОМИЯ FTE (s7_all vs baseline)"),
        ]:
            ws = wb.create_sheet(sheet)
            df_top = df_top.rename(columns={
                "whs_id": "ID магазина", "name": "Название", "subfrmt": "Формат",
                "region_mnfrmt": "Регион ММ", "fte_baseline": "FTE baseline",
                "fte_all": "FTE all", "delta_fte": "Δ FTE", "delta_pct": "Δ %",
            })
            write_df(ws, df_top, start_row=1, title=title,
                     money_cols={"FTE baseline", "FTE all"},
                     pct_cols={"Δ %"},
                     delta_cols={"Δ FTE"})

    wb.save(XLSX)
    print(f"✓ {XLSX.name}  ({XLSX.stat().st_size // 1024} KB, {len(wb.sheetnames)} вкладок)")


# ═══════════════════════════════════════════════════════════════════════════
# PLOTLY HTML DASHBOARD
# ═══════════════════════════════════════════════════════════════════════════

PLOTLY_TEMPLATE = {
    "layout": {
        "paper_bgcolor": PAGE_BG,
        "plot_bgcolor":  "#FFFFFF",
        "font": {"family": "Inter, -apple-system, Segoe UI, Roboto, sans-serif",
                 "color": TEXT, "size": 12},
        "title": {"font": {"size": 16, "color": ACCENT}},
        "xaxis": {"gridcolor": "#EAEAEA", "linecolor": "#CCCCCC", "tickcolor": "#CCCCCC"},
        "yaxis": {"gridcolor": "#EAEAEA", "linecolor": "#CCCCCC", "tickcolor": "#CCCCCC"},
        "colorway": [ACCENT, "#34495E", NEUTRAL, "#7F8C8D", "#BDC3C7"],
    }
}
pio.templates["kch"] = go.layout.Template(**PLOTLY_TEMPLATE)
pio.templates.default = "kch"


def _bar_delta(df, x, y, title, baseline=None):
    """Bar chart с цветами по знаку: алый — рост, зелёный — экономия."""
    colors = [DELTA_NEG if v < 0 else DELTA_POS if v > 0 else NEUTRAL for v in df[y]]
    fig = go.Figure(go.Bar(
        x=df[x], y=df[y],
        marker_color=colors,
        text=[f"{v:+,.0f}" for v in df[y]],
        textposition="outside",
        hovertemplate=f"<b>%{{x}}</b><br>Δ FTE: %{{y:+,.0f}}<extra></extra>",
    ))
    fig.update_layout(title=title, xaxis_title=None,
                      yaxis_title="Δ FTE vs baseline",
                      height=420, margin=dict(t=60, b=80, l=60, r=20))
    if baseline is not None:
        fig.add_hline(y=0, line=dict(color="#888", width=1))
    return fig


def build_dashboard():
    summary = load_summary()
    wide = load_wide()

    pages = []

    # ─── KPI-карточки ────────────────────────────────────────────────────────
    b = summary[summary.tag == "baseline"]["fte_total"].iloc[0]
    if "all" in summary.tag.values:
        a = summary[summary.tag == "all"]["fte_total"].iloc[0]
    else:
        a = None

    kpi_html = f"""
    <div class="kpi-row">
      <div class="kpi"><div class="kpi-label">Σ FTE baseline</div>
                       <div class="kpi-value">{b:,.0f}</div></div>
      <div class="kpi"><div class="kpi-label">Магазинов</div>
                       <div class="kpi-value">{len(wide):,}</div></div>
    """
    if a is not None:
        delta = a - b
        pct = 100 * delta / b
        color = DELTA_NEG if delta < 0 else DELTA_POS
        sign = "+" if delta > 0 else ""
        kpi_html += f"""
      <div class="kpi"><div class="kpi-label">Σ FTE с правками (s7_all)</div>
                       <div class="kpi-value">{a:,.0f}</div></div>
      <div class="kpi"><div class="kpi-label">Δ FTE</div>
                       <div class="kpi-value" style="color:{color}">{sign}{delta:,.0f}</div></div>
      <div class="kpi"><div class="kpi-label">Δ %</div>
                       <div class="kpi-value" style="color:{color}">{sign}{pct:.2f}%</div></div>
        """
    kpi_html += "</div>"
    pages.append(kpi_html)

    # ─── 1. Сценарии (waterfall) ─────────────────────────────────────────────
    s = summary[summary.tag != "baseline"].copy()
    s = s[~s.tag.str.endswith("_sanity")]
    s = s.sort_values("delta_abs")
    pages.append(_bar_delta(
        s, "label", "delta_abs",
        "Δ FTE по сценариям (vs baseline)"
    ).to_html(full_html=False, include_plotlyjs="cdn", div_id="fig_scenarios"))

    # ─── 2. По формату ───────────────────────────────────────────────────────
    fmt = load_breakdown("subfrmt")
    if not fmt.empty:
        fmt = fmt.sort_values("delta_abs")
        pages.append(_bar_delta(
            fmt, "subfrmt", "delta_abs",
            "Δ FTE по формату магазина (s7_all − baseline)"
        ).to_html(full_html=False, include_plotlyjs=False, div_id="fig_format"))

    # ─── 3. По региону ───────────────────────────────────────────────────────
    rg = load_breakdown("region_mnfrmt")
    if not rg.empty:
        rg = rg.sort_values("delta_abs")
        pages.append(_bar_delta(
            rg, "region_mnfrmt", "delta_abs",
            "Δ FTE по группам округов ММ"
        ).to_html(full_html=False, include_plotlyjs=False, div_id="fig_region"))

    # ─── 4. По бинам РТО ─────────────────────────────────────────────────────
    rto = load_breakdown("rto_bin")
    if not rto.empty:
        # Сортировка по числовому порядку
        rto = rto.sort_values("rto_bin")
        pages.append(_bar_delta(
            rto, "rto_bin", "delta_abs",
            "Δ FTE по бинам месячного РТО (шаг 1 млн ₽)"
        ).to_html(full_html=False, include_plotlyjs=False, div_id="fig_rto"))

    # ─── 5. Scatter baseline vs Δ (1 точка = магазин) ────────────────────────
    sc = wide.copy()
    fig5 = go.Figure(go.Scattergl(
        x=sc.fte_baseline, y=sc.delta_fte,
        mode="markers",
        marker=dict(
            size=4,
            color=sc.delta_fte,
            colorscale=[[0, DELTA_NEG], [0.5, "#FFFFFF"], [1, DELTA_POS]],
            cmid=0,
            opacity=0.6,
            showscale=True,
            colorbar=dict(title="Δ FTE", thickness=12),
        ),
        text=sc.name,
        hovertemplate="<b>%{text}</b><br>baseline=%{x:.1f}<br>Δ=%{y:+.2f}<extra></extra>",
    ))
    fig5.update_layout(
        title="19 409 магазинов: baseline FTE vs Δ (s7_all)",
        xaxis_title="baseline FTE", yaxis_title="Δ FTE",
        height=520, margin=dict(t=60, b=60, l=60, r=20),
    )
    fig5.add_hline(y=0, line=dict(color="#888", width=1, dash="dash"))
    pages.append(fig5.to_html(full_html=False, include_plotlyjs=False, div_id="fig_scatter"))

    # ─── 6. Top growth / drop ────────────────────────────────────────────────
    top_g = wide.nlargest(15, "delta_fte")
    top_d = wide.nsmallest(15, "delta_fte")
    fig6 = make_subplots(
        rows=1, cols=2,
        subplot_titles=("Топ-15: РОСТ FTE", "Топ-15: ЭКОНОМИЯ FTE"),
        horizontal_spacing=0.18,
    )
    fig6.add_trace(go.Bar(
        x=top_g.delta_fte, y=top_g.name,
        orientation="h", marker_color=DELTA_POS,
        text=[f"+{v:,.1f}" for v in top_g.delta_fte], textposition="outside",
    ), row=1, col=1)
    fig6.add_trace(go.Bar(
        x=top_d.delta_fte, y=top_d.name,
        orientation="h", marker_color=DELTA_NEG,
        text=[f"{v:,.1f}" for v in top_d.delta_fte], textposition="outside",
    ), row=1, col=2)
    fig6.update_layout(showlegend=False, height=500, margin=dict(t=60, b=40, l=20, r=20),
                       title="Топ магазинов по абсолютному изменению FTE")
    fig6.update_yaxes(autorange="reversed")
    pages.append(fig6.to_html(full_html=False, include_plotlyjs=False, div_id="fig_top"))

    # ─── HTML собираем ───────────────────────────────────────────────────────
    body = "\n<hr>\n".join(pages)
    today = dt.date.today().isoformat()

    html = f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>КЧ 2026Q2 — Дашборд эффектов</title>
<style>
  body {{
    font-family: Inter, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: {PAGE_BG};
    color: {TEXT};
    margin: 0;
    padding: 0;
  }}
  .header {{
    background: linear-gradient(135deg, {ACCENT} 0%, #8E2A23 100%);
    color: white;
    padding: 28px 40px;
    box-shadow: 0 2px 8px rgba(0,0,0,0.08);
  }}
  .header h1 {{
    margin: 0;
    font-size: 24px;
    font-weight: 600;
    letter-spacing: -0.3px;
  }}
  .header .meta {{
    margin-top: 6px;
    opacity: 0.85;
    font-size: 13px;
  }}
  .container {{
    max-width: 1280px;
    margin: 0 auto;
    padding: 24px 40px;
  }}
  hr {{
    border: none;
    border-top: 1px solid #E5E5E5;
    margin: 28px 0;
  }}
  .kpi-row {{
    display: flex;
    gap: 16px;
    margin: 8px 0 24px 0;
    flex-wrap: wrap;
  }}
  .kpi {{
    flex: 1 1 180px;
    background: white;
    border-left: 4px solid {ACCENT};
    border-radius: 6px;
    padding: 16px 20px;
    box-shadow: 0 1px 3px rgba(0,0,0,0.06);
  }}
  .kpi-label {{
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #7F8C8D;
    margin-bottom: 6px;
  }}
  .kpi-value {{
    font-size: 22px;
    font-weight: 600;
    color: {TEXT};
  }}
  .footer {{
    text-align: center;
    color: #95A5A6;
    font-size: 11px;
    padding: 24px 40px;
  }}
</style>
</head>
<body>

<div class="header">
  <h1>КЧ 2026Q2 — Дашборд эффектов методологических правок</h1>
  <div class="meta">19 409 магазинов формата ММ · month_id 202605 · сгенерировано {today}</div>
</div>

<div class="container">
  {body}
</div>

<div class="footer">
  Источник: data/df_fte_*.parquet + effect_detailed/*.parquet · сценарии: s0..s7b
</div>

</body>
</html>
"""
    HTML.write_text(html, encoding="utf-8")
    print(f"✓ {HTML.name}  ({HTML.stat().st_size // 1024} KB)")


# ═══════════════════════════════════════════════════════════════════════════

if __name__ == "__main__":
    print("→ Excel сводка...")
    build_xlsx()
    print("\n→ Plotly HTML-дашик...")
    build_dashboard()
    print(f"\n✓ Готово.")
    print(f"   Excel:  {XLSX}")
    print(f"   HTML:   {HTML}  (открой в браузере: open {HTML})")
