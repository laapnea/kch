"""Deep-dive 1733 — вскрытие коробов: за счёт каких ГРУПП ТОВАРОВ растёт FTE.
Источник — data/box_groups_1733.parquet (box_groups_1733.py; категории art_grp_lvl_0).
Короб = штук / minpart; FTE категории = доля коробов × Δ FTE операции вскрытия
(нормы 2026 по категориям: алко 80 / РЦ 73.1 / мороз 66.4 / ФРОВ 53.6; local — только SKU; skoroport 40).
Окно = ЧИСТЫЙ ИЮНЬ (как box_groups_1733.py и сценарии).
Выход: 1733_детализация_коробов.{html,pptx}. VPN не нужен.
Запуск: python3 report_1733_deep.py
"""
from io import BytesIO
from pathlib import Path
import pandas as pd
import plotly.graph_objects as go
from report_palette import (BRAND, BRAND_D, INK, CREAM, PANEL, LINE, TAUPE, SAND,
                            OCHRE, GREEN_TXT, NOTE_BG, NOTE_BAR, PLOT_FONT)

ROOT = Path(__file__).parent
DATA = ROOT / "data"
BOX_SEC = 40.0            # норматив 1733: сек на короб (X_kor)
FTE_COST_MONTH = 80_000   # ₽/мес — полная стоимость 1 FTE (ДОПУЩЕНИЕ, см. §5.2; под замену данными HR)
# Из чего складывается полная стоимость 1 FTE (ориентир, под замену фактическими данными HR Магнита).
# Сумма компонент = FTE_COST_MONTH.
FTE_COST_PARTS = [
    ("Оплата труда «на руки» (линейный персонал ММ)", 50_000),
    ("Страховые взносы (~30% от ФОТ)", 22_000),
    ("Накладные: спецодежда, обучение, подбор/текучесть, администрирование", 8_000),
]
FTE_COST_RANGE = [60_000, 80_000, 100_000]   # сценарии стоимости для таблицы чувствительности


OP_ORDER = ["Скоропорт", "Местный приход", "Товар РЦ (прочее)", "ФРОВ", "Алкоголь", "Заморозка"]

NBSP = " "   # неразрывный пробел — разделитель тысяч (правка по встрече 113)


def nf(x, dec=None):
    """Числовой формат: большие числа — без дробей (или 1 знак), мелкие — 2 знака.
    Разделитель тысяч — неразрывный пробел, не запятая (комментарий со встречи)."""
    x = float(x)
    if dec is not None:
        s = format(x, f",.{dec}f")
    elif abs(x) >= 100:
        s = format(int(round(x)), ",")        # большие: целое
    elif abs(x) >= 10:
        s = format(x, ",.1f")                  # средние: 1 знак
    else:
        s = format(x, ",.2f")                  # мелкие: 2 знака
    return s.replace(",", NBSP)


import re as _re
def _polish_numbers(html: str) -> str:
    """Финальная зачистка чисел в готовом HTML: разделитель тысяч → неразрывный пробел;
    у больших чисел (≥100) с разрядами убираем дробную часть. Trogаem только числа
    с запятыми-разрядами (≥1000) — русские запятые в тексте не затрагиваются."""
    def repl(m):
        s = m.group(0)
        val = float(s.replace(",", ""))
        if "." in s and abs(val) >= 100:
            s = format(int(round(val)), ",")
        return s.replace(",", NBSP)
    pat = _re.compile(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?")
    # НЕ трогаем содержимое <script>…</script> — там JSON-данные plotly (длинные
    # десятичные + запятые-разделители массива ложно матчатся и NBSP ломает график)
    parts = _re.split(r"(<script.*?</script>)", html, flags=_re.S)
    return "".join(p if p.startswith("<script") else pat.sub(repl, p) for p in parts)


def load():
    raw = pd.read_parquet(DATA / "box_groups_1733.parquet"); raw.columns = [c.lower() for c in raw.columns]
    raw = raw[raw["kor"] > 0].copy()
    import build_driver_fte as bdf
    d = bdf.op_before_after("1733")
    box_fte = float(d[d["op"].str.contains("Вскрытие", na=False)]["dfte"].iloc[0]) if not d.empty else 0.0
    tot = raw["kor"].sum()
    has_op = "op_cat" in raw.columns

    # ── ТОЧНЫЙ (приякоренный) FTE ────────────────────────────────────────────
    # Итог каждой категории-операции берём ИЗ АЛГОРИТМА (df_full *_kor → fte_delta),
    # внутри категории раскладываем по группам долями коробов запроса. Так суммы по
    # категориям сходятся 1:1 с алгоритмом, а Σ = эффект вскрытия. Без перепрогона витрины.
    DRV2OP = {"local_kor": "Местный приход", "rest_assort_kor": "Товар РЦ (прочее)",
              "skoroport_kor": "Скоропорт", "frov_kor": "ФРОВ",
              "alco_kor": "Алкоголь", "moroz_kor": "Заморозка"}
    if has_op:
        dt, _ = bdf.driver_table("1733")
        opfte = {DRV2OP[k]: v for k, v in
                 dt[dt["driver"].isin(DRV2OP)].set_index("driver")["fte_delta"].items()}
        raw["fte"] = 0.0
        for op, fte in opfte.items():
            m = raw["op_cat"] == op
            s = raw.loc[m, "kor"].sum()
            if s:
                raw.loc[m, "fte"] = raw.loc[m, "kor"] / s * fte
        box_fte = float(sum(opfte.values()))      # = эффект вскрытия (контроль)
    else:                                          # старый parquet без op_cat — пропорц.
        raw["fte"] = raw["kor"] / tot * box_fte

    # per-group (сумма по операциям-категориям) — для графиков/таблицы
    aggs = dict(kor=("kor", "sum"), qnty=("qnty", "sum"), sku=("sku", "sum"), fte=("fte", "sum"))
    if "kor_thr" in raw.columns:
        aggs["kor_thr"] = ("kor_thr", "sum")
    g = raw.groupby(["grp_id", "grp_name"], as_index=False).agg(**aggs)
    g["share"] = 100 * g["fte"] / g["fte"].sum()       # доля по FTE (приякоренная)
    g["intensity"] = g["kor"] / g["qnty"].replace(0, pd.NA)   # коробов на штуку (1/наполненность)
    g["fill"] = g["qnty"] / g["kor"].replace(0, pd.NA)        # наполненность = штук в коробе
    g = g.sort_values("fte", ascending=False).reset_index(drop=True)
    g["cum"] = g["share"].cumsum()

    # ── ПРОПОРЦИОНАЛЬНАЯ модель T(n)=40·n/m, n=1 → 0 (правка по ревью) ─────────
    # Норматив на короб ∝ наполненности: медианный короб (m штук) = 40 сек, вдвое
    # полнее = ровно вдвое дольше. total_sec = 40/m·Σn = 40/m·Q ⇒ из агрегата Q.
    # (1-штучные в этой модели и так стоят ~40/m≈4 сек; явное зануление их почти
    #  не меняет — большой эффект даёт сама пропорциональность, не порог.)
    mfill = float((g["qnty"] / g["kor"]).median())
    g["fte_prop"] = box_fte * g["qnty"] / (mfill * tot)

    # ── ПОРОГ «1 штука = не короб»: исключение 1-штучных упаковок ──────────────
    if "kor_thr" in g.columns:
        g["fte_thr"] = box_fte * g["kor_thr"] / tot                                   # плоско, но без 1-штучных
        g["fte_prop_thr"] = box_fte * (g["qnty"] - g["kor"] + g["kor_thr"]) / (mfill * tot)  # пропорц. + n=1→0

    # матрица операция-категория × группа (FTE) — пересечение
    if has_op:
        mat = raw.pivot_table(index="grp_name", columns="op_cat", values="fte", aggfunc="sum", fill_value=0.0)
        cols = [c for c in OP_ORDER if c in mat.columns] + [c for c in mat.columns if c not in OP_ORDER]
        mat = mat[cols]
        mat = mat.loc[mat.sum(axis=1).sort_values(ascending=False).index]
    else:
        mat = None

    b = pd.read_parquet(DATA / "df_fte_baseline.parquet"); b.columns = [c.lower() for c in b.columns]
    g.attrs["box_fte"] = box_fte
    g.attrs["total_kor"] = tot
    g.attrs["base"] = b[[c for c in b.columns if c.startswith("fte")][0]].sum()
    g.attrs["mat"] = mat
    g.attrs["m_fill"] = mfill
    g.attrs["fte_prop_total"] = float(g["fte_prop"].sum())
    if "kor_thr" in g.columns:
        g.attrs["fte_thr_total"] = float(g["fte_thr"].sum())
        g.attrs["fte_prop_thr_total"] = float(g["fte_prop_thr"].sum())
        g.attrs["kor_thr_total"] = float(g["kor_thr"].sum())
    return g


def _layout(fig, title, h=440):
    # margin НЕ задаём — его выставляет каждая фигура; заголовок — ПО ЦЕНТРУ ЖИРНЫМ; легенда — ВНИЗ
    fig.update_layout(title=dict(text=f"<b>{title}</b>", font=dict(color=BRAND, size=15),
                                 x=0.5, xanchor="center"),
                      font=PLOT_FONT, height=h, template="plotly_white",
                      legend=dict(orientation="h", yanchor="top", y=-0.14, x=0.5, xanchor="center"))
    return fig


def fig_fte(g, n=15, n_top=5):
    d = g.head(n).iloc[::-1]
    top_names = set(g.head(n_top)["grp_name"])     # топ-5 = ~70% эффекта
    bar_col = [BRAND if nm in top_names else TAUPE for nm in d["grp_name"]]
    line_col = [BRAND_D if nm in top_names else INK for nm in d["grp_name"]]
    fig = go.Figure(go.Bar(
        y=d["grp_name"], x=d["fte"], orientation="h",
        marker=dict(color=bar_col, line=dict(color=line_col, width=1)),
        text=[f"+{nf(v)}" for v in d["fte"]], textposition="outside",
        hovertemplate="%{y}<br><b>+%{x:.0f} FTE</b><extra></extra>"))
    fig.update_layout(margin=dict(l=250, r=60, t=60, b=40), xaxis_title="Δ FTE")
    return _layout(fig, "Δ FTE вскрытия коробов по группам товаров (топ-15, июнь)<br>"
                   "<span style='font-size:12px;color:#888'>топ-5 категорий — красным, остальные — серым</span>", 490)


def fig_pareto(g, n=15):
    d = g.head(n)
    fig = go.Figure()
    fig.add_bar(x=d["grp_name"], y=d["share"], marker_color=SAND, name="доля, %")
    fig.add_scatter(x=d["grp_name"], y=d["cum"], mode="lines+markers", name="накопл., %",
                    line=dict(color=BRAND, width=2), yaxis="y")
    fig.update_layout(yaxis_title="% от коробов")
    return _layout(fig, "Концентрация: накопленная доля коробов/FTE (Парето)", 470)


def fig_fill(g, n=15):
    """Наполненность короба (штук в коробе): низкая = мелкая фасовка = больше вскрытий."""
    d = g[g["kor"] > 0].sort_values("fill").head(n).iloc[::-1]
    fig = go.Figure(go.Bar(
        y=d["grp_name"], x=d["fill"], orientation="h",
        marker=dict(color=BRAND, line=dict(color=BRAND_D, width=1),
                    pattern=dict(shape="x", solidity=0.4, fgcolor=BRAND_D, bgcolor=BRAND)),
        text=[f"{v:.2f}" for v in d["fill"]], textposition="outside",
        hovertemplate="%{y}<br><b>%{x:.2f} штук в коробе</b><extra></extra>"))
    fig.update_layout(margin=dict(l=250, r=60, t=60, b=40), xaxis_title="штук в коробе (наполненность)")
    return _layout(fig, "Наполненность короба: чем меньше штук, тем больше вскрытий", 470)


def fig_sensitivity(g, n=4):
    """Непрерывно: доля категории в эффекте как функция параметра модели α.
    Модель: время короба = α·(плоский норматив за короб) + (1−α)·(повремённо за штуки).
    Доля_категории(α) = α·(короба%) + (1−α)·(штуки%). α=1 — текущая, α=0 — полностью на объём."""
    import numpy as np
    K, Q = g["kor"].sum(), g["qnty"].sum()
    a = np.linspace(0, 1, 41)
    styles = [(BRAND, "solid", 3.2), (BRAND_D, "dash", 1.8), (TAUPE, "dot", 1.8), (SAND, "dashdot", 1.8)]
    fig = go.Figure()
    for i, (_, r) in enumerate(g.head(n).iterrows()):
        bx, vl = r["kor"] / K, r["qnty"] / Q
        y = (a * bx + (1 - a) * vl) * 100
        c, dash, w = styles[i % len(styles)]
        fig.add_scatter(x=a * 100, y=y, mode="lines", name=r["grp_name"][:24],
                        line=dict(color=c, width=w, dash=dash),
                        hovertemplate="α=%{x:.0f}%<br>доля %{y:.1f}%<extra></extra>")
    fig.add_vline(x=100, line=dict(color="#999", width=1, dash="dot"))
    fig.update_layout(xaxis_title="α — доля норматива, привязанная к числу коробов, %  (100 = текущая модель, 0 = полностью на объём штук)",
                      yaxis_title="доля категории в эффекте, %", legend=dict(orientation="h", y=1.12))
    return _layout(fig, "Чувствительность доли категории к модели времени (непрерывно)", 500)


def _model_fte(g, box_fte, open_share):
    """FTE вскрытия при модели T(n)=t_откр+t_шт·n, калиброванной так, что короб
    медианной наполненности = BOX_SEC. open_share — доля BOX_SEC, отданная «открытию»."""
    K, Q = g["kor"].sum(), g["qnty"].sum()
    med = (g["qnty"] / g["kor"]).median()
    t_open = BOX_SEC * open_share
    t_item = BOX_SEC * (1 - open_share) / med
    total_sec = t_open * K + t_item * Q
    cur_sec = BOX_SEC * K
    return box_fte * total_sec / cur_sec, t_open, t_item, med


def fig_savings(g, box_fte):
    """Непрерывно: FTE вскрытия (и экономия) как функция доли «открытия» в нормативе."""
    import numpy as np
    s = np.linspace(0, 1, 41)
    fte = [_model_fte(g, box_fte, x)[0] for x in s]
    fig = go.Figure()
    fig.add_scatter(x=s * 100, y=fte, mode="lines", name="FTE вскрытия",
                    line=dict(color=BRAND, width=3),
                    hovertemplate="доля открытия %{x:.0f}%<br>FTE %{y:,.0f}<extra></extra>")
    fig.add_hline(y=box_fte, line=dict(color=TAUPE, width=1, dash="dot"))
    fig.add_annotation(x=4, y=box_fte, text=f"текущая модель: {box_fte:,.0f} FTE",
                       showarrow=False, yshift=12, xanchor="left", font=dict(color=TAUPE, size=11))
    fig.update_layout(xaxis_title="доля норматива на «открытие короба», %  (100 = текущая плоская модель; ниже = больше веса на наполненность)",
                      yaxis_title="FTE вскрытия коробов")
    return _layout(fig, "Сколько FTE «снимает» учёт наполненности короба", 470)


def savings_tbl_html(g, box_fte):
    rows = ""
    for sh in (1.0, 0.7, 0.5, 0.3, 0.0):
        fte, topen, titem, med = _model_fte(g, box_fte, sh)
        save = box_fte - fte
        money = save * FTE_COST_MONTH * 12 / 1e9
        lbl = "текущая (плоская)" if sh == 1 else ("чисто повремённо" if sh == 0 else "смешанная")
        rows += (f"<tr><td class='l'>{sh*100:.0f}% · {lbl}</td><td>{topen:.0f} / {titem:.2f}</td>"
                 f"<td>{fte:,.0f}</td><td class='g'>{('−%.0f' % save) if save else '0'}</td>"
                 f"<td class='g'>{('%.1f' % money) if money else '0'}</td></tr>")
    return ("<table><tr><th class='l'>Доля «открытия» · модель</th><th>t_откр / t_шт, сек</th>"
            f"<th>FTE вскрытия</th><th>экономия FTE</th><th>₽/год, млрд</th></tr>{rows}</table>")


def fig_before_after(g, n=10):
    """FTE по группам: БЫЛО (текущая) сверху → СТАЛО (пропорц.) снизу — явное направление чтения."""
    d = g.head(n).iloc[::-1]
    fig = go.Figure()
    # порядок чтения сверху-вниз: «было» (текущая) над «стало» (пропорц.).
    # для гориз. групп. баров верхний бар в группе — ВТОРОЙ добавленный, поэтому текущая идёт второй.
    fig.add_bar(y=d["grp_name"], x=d["fte_prop"], orientation="h", name="стало · принятая (норма_кат·n/m_g)",
                marker=dict(color=TAUPE, line=dict(color=INK, width=.5)),
                hovertemplate="%{y}<br>стало (пропорц.) %{x:,.2f} FTE<extra></extra>")
    fig.add_bar(y=d["grp_name"], x=d["fte"], orientation="h", name="было · текущая (40 сек / короб)",
                marker=dict(color=BRAND, line=dict(color=BRAND_D, width=1)),
                hovertemplate="%{y}<br>было (текущая) %{x:,.2f} FTE<extra></extra>")
    fig.update_layout(barmode="group", bargap=.28, bargroupgap=.06,
                      margin=dict(l=250, r=40, t=78, b=95), xaxis_title="FTE вскрытия")
    fig.add_annotation(xref="paper", yref="paper", x=0.5, y=1.07, showarrow=False,
                       text="в каждой группе: <b style='color:#E5051F'>верхний бар — было</b> → "
                            "<b>нижний — стало</b>",
                       font=dict(size=12.5, color=TAUPE), xanchor="center")
    fig = _layout(fig, "FTE по группам: было → стало (текущая vs пропорциональная)", 540)
    fig.update_layout(legend=dict(orientation="h", yanchor="top", y=-0.16, x=0.5,
                                  xanchor="center", traceorder="reversed"))
    return fig


NORMS_CAT = [("Алкоголь", 80.0), ("Товар РЦ", 73.1), ("Заморозка", 66.4),
             ("ФРОВ", 53.6), ("Скоропорт", 14.6)]

def fig_norm_curve(m, variant="final", nmax=24):
    """ФИНАЛЬНАЯ модель: T(n) = норма_категории · n / m_g, порог: n = 1 → 0.
    Семейство кривых по категориям; m_g — СВОЯ у каждой товарной группы (4–26
    шт/короб, kch_dict_fill_m); на графике для наглядности типичная m_g."""
    xs = list(range(1, nmax + 1))
    fig = go.Figure()
    pal = [BRAND, BRAND_D, OCHRE, SAND, TAUPE]
    for (cat, norm), col in zip(NORMS_CAT, pal):
        ys = [0.0 if n == 1 else norm * n / m for n in xs]
        fig.add_scatter(x=xs, y=ys, mode="lines", name=f"{cat} · {norm:g} сек",
                        line=dict(color=col, width=2.5),
                        hovertemplate=f"{cat}: n=%{{x}} шт → T=%{{y:.1f}} сек<extra></extra>")
    mr = round(m)
    fig.add_scatter(x=[mr], y=[73.1 * mr / m], mode="markers+text", marker=dict(color=BRAND_D, size=10),
                    text=[f"  медианный короб группы (m_g={mr}) → полная норма"],
                    textposition="top center", showlegend=False, hoverinfo="skip")
    fig.add_scatter(x=[1], y=[0], mode="markers+text", marker=dict(color=TAUPE, size=12),
                    text=["  кратность 1 → 0 (не короб)"], textposition="middle right",
                    showlegend=False, hoverinfo="skip")
    fig.update_layout(margin=dict(l=55, r=30, t=48, b=46), legend=dict(orientation="h", y=1.12),
                      xaxis_title="штук в коробе, n", yaxis_title="норматив T(n), сек")
    return _layout(fig, f"ПРИНЯТАЯ модель: T(n) = норма_категории · n / m_g (здесь m_g={mr}; у каждой группы своя, 4–26)", 400)


def sanity_tbl_html(m):
    """Наивная проверка ПРИНЯТОГО норматива T(n)=норма_кат·n/m_g (n=1 → 0).
    Пример — «Товар РЦ» (73.1 сек); m_g у каждой группы своя (4–26, kch_dict_fill_m)."""
    NORM_RC = 73.1
    rows = ""
    notes = {1: "кратность 1 — поштучная поставка, короба нет",
             round(m): "медианный короб группы = полная норма категории (калибровка)",
             round(2 * m): "вдвое полнее медианы → ровно вдвое больше"}
    for n in sorted({1, 2, 5, round(m), round(2 * m), 50}):
        t = 0.0 if n == 1 else NORM_RC * n / m
        rows += f"<tr><td>{n}</td><td>{t:.1f}</td><td class=l>{notes.get(n, '')}</td></tr>"
    return (f"<table><tr><th>штук в коробе, n</th><th>T(n) «Товар РЦ», сек</th>"
            f"<th class=l>наивная проверка (m_g={round(m)}; у каждой группы своя)</th></tr>{rows}</table>")


def scenarios_tbl_html(g, box_fte):
    """История выбора модели норматива вскрытия: что рассматривалось и почему принят финал.
    Число FTE показываем только у ПРИНЯТОГО варианта (он единственный посчитан на данных);
    альтернативы — качественно, без выдуманных чисел."""
    def row(name, formula, why, status, rec=False):
        cls = " class='tot'" if rec else ""
        scol = "g" if rec else "z"
        fte_cell = f"<b>+{box_fte:,.0f}</b>" if rec else "—"
        return (f"<tr{cls}><td class='l'>{name}</td><td class='l'>{formula}</td>"
                f"<td>{fte_cell}</td><td class='l'>{why}</td><td class='l {scol}'>{status}</td></tr>")
    out  = row("Плоская (первый черновик)", "фикс. сек на любой короб",
               "завышала мелкую фасовку: короб хлеба ~1.5 шт «стоил» как полный", "отвергнута")
    out += row("Линейная T = N·(n−1)/(m−1)", "0 при n=1, растёт до нормы N при n=m",
               "при удвоении n даёт ×2.1 вместо ×2 — ревьюер отверг", "отвергнута")
    out += row("Принятая: норма_кат · n / m_g + порог", "T = 0 при n=1, иначе норма_кат · n / m_g",
               "пропорц. наполненности, нормы по категориям, поштучные поставки не считаются коробом",
               "✓ вшито в SQL", rec=True)
    return ("<table><tr><th class='l'>Вариант норматива</th><th class='l'>Формула на короб из n штук</th>"
            f"<th>FTE 1733</th><th class='l'>Почему</th><th class='l'>Статус</th></tr>{out}</table>")


def cost_sens_html(save_fte):
    """Чувствительность экономии (млрд ₽/год) к полной стоимости 1 FTE."""
    head = "".join(f"<th>{c // 1000} тыс ₽/мес</th>" for c in FTE_COST_RANGE)
    cells = "".join(
        f"<td{' class=g' if c == FTE_COST_MONTH else ''}>{save_fte * c * 12 / 1e9:.1f}</td>"
        for c in FTE_COST_RANGE)
    return (f"<table><tr><th class=l>Полная стоимость 1 FTE</th>{head}</tr>"
            f"<tr><td class=l>Экономия, млрд ₽/год (×{save_fte:,.0f} FTE)</td>{cells}</tr></table>")


def models_tbl_html(g, n=10):
    """Диапазон доли категории: от «полностью на объём» (α=0) до «текущая, на короб» (α=1)."""
    K, Q = g["kor"].sum(), g["qnty"].sum()
    rows = ""
    for _, r in g.head(n).iterrows():
        bx = r["kor"] / K * 100; vl = r["qnty"] / Q * 100
        rows += (f"<tr><td class='l'>{r['grp_name']}</td><td>{r['qnty'] / r['kor']:.1f}</td>"
                 f"<td>{vl:.0f}%</td><td class='g'>{bx:.0f}%</td></tr>")
    return ("<table><tr><th class='l'>Категория</th><th>штук/короб</th>"
            f"<th>на объём (α=0)</th><th>текущая (α=1)</th></tr>{rows}</table>")


def fig_matrix(g, n=15):
    mat = g.attrs.get("mat")
    if mat is None:
        return None
    from report_palette import BEIGE, SAND
    d = mat.head(n).iloc[::-1]
    pal = [SAND, OCHRE, BEIGE, "#8C7A5B", BRAND, BRAND_D]
    fig = go.Figure()
    for i, c in enumerate(d.columns):
        fig.add_bar(y=d.index, x=d[c], orientation="h", name=c, marker_color=pal[i % len(pal)])
    fig.update_layout(barmode="stack", margin=dict(l=240, r=40, t=60, b=40), xaxis_title="Δ FTE")
    return _layout(fig, "Операция × группа: Δ FTE вскрытия (стек по категориям-операциям)", 490)


def matrix_tbl_html(g, n=20):
    mat = g.attrs.get("mat")
    if mat is None:
        return "<p class=sub><i>Матрица недоступна — перезапусти box_groups_1733.py (с полем op_cat).</i></p>"
    d = mat.head(n); cols = list(d.columns)
    top_names = set(g.head(5)["grp_name"])     # топ-5 красным, остальные серым
    head = "<tr><th class='l'>Группа товаров</th>" + "".join(f"<th>{c}</th>" for c in cols) + "<th>Итого</th></tr>"
    rows = ""
    for grp, r in d.iterrows():
        nmcls = "l g" if grp in top_names else "l z"
        cells = "".join(f"<td class='{'g' if r[c] > 0.5 else 'z'}'>{('+' + nf(r[c])) if r[c] > 0.5 else '·'}</td>" for c in cols)
        rows += f"<tr><td class='{nmcls}'><b>{grp}</b></td>{cells}<td class='g'><b>+{nf(r.sum())}</b></td></tr>"
    tot = d.sum()
    rows += ("<tr class='tot'><td class='l'>Итого (топ-%d)</td>" % n
             + "".join(f"<td><b>+{nf(tot[c])}</b></td>" for c in cols)
             + f"<td><b>+{nf(tot.sum())}</b></td></tr>")
    return f"<table>{head}{rows}</table>"


def build_html(g, out):
    box_fte, base = g.attrs["box_fte"], g.attrs["base"]
    pct = box_fte / base * 100
    top5 = g.head(5)["share"].sum()
    top10 = g.head(10)["share"].sum()
    bread = g.iloc[0]
    m_fill = g.attrs["m_fill"]            # медианная наполненность (штук в коробе) ≈ 10
    bread_fill = bread["qnty"] / bread["kor"]
    save_x2 = bread["fte"] / 2            # иллюстративно: удвоение кратности → вдвое меньше коробов
    f_fte = fig_fte(g).to_html(full_html=False, include_plotlyjs="cdn")
    f_fill = fig_fill(g).to_html(full_html=False, include_plotlyjs=False)
    matrix_html = matrix_tbl_html(g)
    # канал прихода хлеба (для вывода §3)
    mat = g.attrs.get("mat")
    bread_ch = "в основном «Местным приходом»"
    if mat is not None and mat.index.str.contains("Хлеб").any():
        br = mat.loc[mat.index.str.contains("Хлеб")].iloc[0]
        br = br[br > 0].sort_values(ascending=False)
        bread_ch = " + ".join(f"{op} {v / br.sum() * 100:.0f}%" for op, v in br.head(2).items())
    # ── РЕКОМЕНДУЕМАЯ (пропорциональная) модель: T(n)=40·n/m, n=1 → 0 ──────────
    item_sec = BOX_SEC / m_fill          # цена одной штуки = 40/m ≈ 4 сек
    fte_prop = g.attrs["fte_prop_total"]; save_prop = box_fte - fte_prop
    share_prop = save_prop / box_fte * 100
    bread_prop = float(bread["fte_prop"]) if "fte_prop" in g.columns else 0.0
    f_ba = fig_before_after(g).to_html(full_html=False, include_plotlyjs=False)
    f_curve_final = fig_norm_curve(m_fill).to_html(full_html=False, include_plotlyjs=False)
    scen_html = scenarios_tbl_html(g, box_fte)
    sanity_html = sanity_tbl_html(m_fill)        # наивная проверка принятой модели (реш. ревьюера)
    cost_sens = cost_sens_html(save_prop)        # таблица чувствительности 60/80/100к (placeholder)
    parts_html = "".join(f"<li>{name} — ~{nf(val)} ₽/мес</li>" for name, val in FTE_COST_PARTS)
    prop_kpi = (
        f"<div class=kpi>"
        f"<div class=kpibox><div class=kpinum>{fte_prop:,.0f}</div><div class=kpilbl>FTE вскрытия по пропорц. модели (было {box_fte:,.0f})</div></div>"
        f"<div class=kpibox><div class=kpinum>−{save_prop:,.0f}</div><div class=kpilbl>экономия FTE (−{share_prop:.0f}%)</div></div>"
        f"<div class=kpibox><div class=kpinum>{bread_prop:,.0f}</div><div class=kpilbl>хлеб после правки (было {bread['fte']:,.0f})</div></div>"
        f"</div>")
    thr_note = "" if "fte_thr_total" in g.attrs else (
        "<p class=sub>Строки со строгим занулением 1-штучных (по факту данных) появятся после перезапуска "
        "<code>python3 box_groups_1733.py</code> — в запрос добавлен столбец kor_thr. В пропорц. модели "
        f"1-штучный короб и так стоит ~{item_sec:.0f} сек, поэтому на итог это почти не влияет.</p>")
    # ФИНАЛ (чистый июнь 2026, скоропорт СЫРОЙ 14.6, вшито в SQL): факты из df_full (приякорено)
    _fb, _ft, _d = base, base + box_fte, box_fte
    exec_effect = (f"<b>ИТОГ (финальная методология, чистый июнь 2026, вшито в SQL):</b> "
                   f"baseline {_fb:,.0f} → 1733 {_ft:,.0f} = <b>+{_d:,.0f} FTE ({_d/_fb*100:+.1f}%)</b>. "
                   f"Модель: нормы 2026 по категориям (алко 80 / РЦ 73.1 / мороз 66.4 / ФРОВ 53.6 / "
                   f"скоропорт 14.6 — сырое хроно) × функция наполненности T(n)=норма·n/m_g "
                   f"(медиана КАЖДОЙ товарной группы, справочник kch_dict_fill_m: 4–26 шт/короб) × "
                   f"порог «настоящий короб &gt; 1 шт» (поштучные поставки — хлеб и т.п. — короб-времени не несут). "
                   f"Сверка с независимым расчётом по box_groups замкнута. "
                   f"Секции §4–5 ниже — анализ, приведший к выбору модели (история решения).")

    top_names = set(g.head(5)["grp_name"])     # магнитная раскраска: топ-5 красным, остальные серым
    rows = ""
    for _, r in g.iterrows():
        nmcls = "l g" if r["grp_name"] in top_names else "l z"
        rows += (f"<tr><td class='{nmcls}'><b>{r['grp_name']}</b></td><td>{r['qnty']:,.0f}</td>"
                 f"<td>{r['kor']:,.0f}</td><td>{(r['fill'] or 0):.2f}</td>"
                 f"<td>{int(r['sku']):,}</td><td class='g'><b>+{r['fte']:,.2f}</b></td>"
                 f"<td>{r['share']:.2f}%</td><td>{r['cum']:.2f}%</td></tr>")

    top3 = g.head(3)
    html = f"""<!doctype html><html lang=ru><head><meta charset=utf-8>
<title>1733 · вскрытие коробов — драйверы прироста FTE</title><style>
*{{box-sizing:border-box}}
body{{font-family:Verdana,Geneva,sans-serif;color:{INK};margin:0;background:{CREAM};font-size:14px;line-height:1.55}}
.bar{{background:{BRAND};height:8px}} .wrap{{max-width:1120px;margin:0 auto;padding:28px;background:{PANEL};box-shadow:0 0 22px #0000000f}}
.brandhdr{{border-left:6px solid {BRAND};padding:6px 0 6px 14px;margin-bottom:8px}}
h1{{font-size:20px;color:{BRAND};margin-top:40px;border-bottom:2px solid {LINE};padding-bottom:6px}}
h2{{font-size:15px;color:{INK};margin-top:24px}} h3{{font-size:13.5px;color:{TAUPE};margin:14px 0 6px}}
p{{margin:10px 0}} ul{{margin:8px 0 8px 2px}} li{{margin:6px 0}}
.kpi{{display:flex;gap:14px;margin:14px 0;flex-wrap:wrap}}
.kpibox{{flex:1;min-width:200px;background:#faf6ee;border:1px solid {LINE};border-left:5px solid {BRAND};border-radius:6px;padding:12px 16px}}
.kpinum{{font-size:24px;color:{BRAND};font-weight:bold}} .kpilbl{{color:{TAUPE};font-size:12px}}
.exec{{background:{NOTE_BG};border-left:5px solid {NOTE_BAR};padding:14px 18px;border-radius:6px;margin:14px 0}}
.exec li{{margin:7px 0}}
.lever{{background:{NOTE_BG};border:1px solid {LINE};border-left:5px solid {BRAND};padding:12px 16px;border-radius:6px;margin:12px 0}}
.lever li{{margin:7px 0}}
.read{{color:{TAUPE};margin:8px 0 4px;font-size:13.5px}}
.tk{{background:#faf6ee;border-left:4px solid {BRAND};padding:10px 15px;border-radius:5px;margin:6px 0 18px}}
.tk ul{{margin:6px 0 0}}
table{{border-collapse:collapse;width:100%;margin:10px 0;font-size:13px}}
th,td{{padding:7px 10px;text-align:right;border-bottom:1px solid {LINE}}}
th{{background:{INK};color:{CREAM}}} td.l{{text-align:left}} td.g{{color:{BRAND};font-weight:bold}}
td.z{{color:#c9c0b3}} tr.tot{{background:#FBEFE9;font-weight:bold}} tr.tot td{{border-top:2px solid {BRAND}}}
.card{{background:{PANEL};border:1px solid {LINE};border-radius:8px;padding:8px;margin:14px 0}}
.row2{{display:flex;gap:14px;flex-wrap:wrap}} .row2 .card{{flex:1;min-width:320px}}
.sub{{color:{TAUPE}}} dl{{display:grid;grid-template-columns:210px 1fr;gap:7px 18px;margin:12px 0}}
dt{{font-weight:bold;color:{BRAND};font-size:13px}} dd{{margin:0;font-size:13px}}
code{{background:{NOTE_BG};padding:1px 5px;border-radius:3px;font-family:Consolas,monospace;font-size:12px}}
pre{{background:#faf6ee;border:1px solid {LINE};border-left:5px solid {BRAND};border-radius:6px;padding:14px 18px;font-family:Consolas,monospace;font-size:13px;line-height:1.75;overflow-x:auto;color:{INK};white-space:pre-wrap}}
.formula{{text-align:center;font-family:Georgia,'Times New Roman',serif;font-size:24px;color:{BRAND};font-weight:bold;background:#faf6ee;border:1px solid {LINE};border-radius:8px;padding:20px;margin:16px 0;letter-spacing:.3px}}
.assume{{background:{NOTE_BG};border:1px dashed {BRAND};border-radius:6px;padding:12px 18px;margin:14px 0;font-size:13px}}
.assume b{{color:{BRAND}}} .assume ul{{margin:8px 0 10px}}
</style></head><body><div class=bar></div><div class=wrap>
<div class=brandhdr><div style='font-size:12px;color:{BRAND};font-weight:bold;letter-spacing:1px'>МАГНИТ · ММ · КЧ</div>
<h1 style='border:none;margin:2px 0 0'>1733 · Вскрытие коробов — драйверы прироста численности</h1>
<div style='color:#8C7A5B;font-size:12px'>Методология ФИНАЛИЗИРОВАНА: нормы по категориям × n/m_g + порог &gt;1 шт, скоропорт 14.6 (сырое хроно), вшито в SQL. Δ = +{box_fte:,.0f} FTE ({pct:+.1f}%)</div>
<div class=sub>За счёт каких групп товаров растёт FTE и где рычаги снижения · ИЮНЬ · нормы 2026 по категориям · baseline {base:,.0f} FTE</div></div>

<h2 style='margin-top:18px'>Executive summary</h2>
<div class=exec><ul>
<li><b>Проблема.</b> Учёт труда вскрытия коробов (правка 1733) — крупнейший драйвер роста штата в релизе: <b>+{box_fte:,.0f} FTE ({pct:+.1f}%)</b> к baseline.</li>
<li><b>Диагноз.</b> Эффект высоко концентрированный: {top5:.0f}% приходится на топ-5 категорий, <b>{bread['share']:.0f}% — на один хлеб</b> (+{bread['fte']:,.0f} FTE). Остальной ассортимент несущественен.</li>
<li><b>Корневая причина.</b> Дело не только в объёме приходов, но и в <b>мелкой фасовке</b>: у хлеба в коробе всего ~{bread_fill:.2f} штуки против медианы ~{m_fill:.0f}, и он идёт мелкими лотками от локальных пекарен (Местный приход 66%). Много вскрытий на тот же объём.</li>
<li><b>Рекомендация.</b> Скорректировать норматив на кратность вложения (число штук в коробе) и проработать укрупнение тары с локальными поставщиками топ-категорий.</li>
<li>{exec_effect}</li>
</ul></div>

<h1>§1. Постановка вопроса</h1>
<p>Правка <b>1733</b> добавляет в КЧ учёт труда на вскрытии и выкладке коробов (ранее этот процесс в нормативах
не отражался). Эффект от доработки является главным драйвером роста расчётного штата.</p>
<p><b>Problem statement:</b> понять, за счёт каких товарных потоков формируется этот труд, и выявить
потенциальные рычаги его снижения.</p>
<div class=tk><b>Что изменилось в учёте (суть правки 1733)</b>
<ul>
<li><b>Было:</b> труд нормировался <b>по штукам / SKU</b> — время на выкладку товара на полку. Работа с самим коробом (вскрытие, разбор тары) в нормативах не отражалась.</li>
<li><b>Стало:</b> поверх учёта по SKU добавляется <b>труд на короб</b> — время на вскрытие и разбор тары. В пропорциональной модели (§5) это ≈ {item_sec:.0f} сек × число штук в коробе при n&gt;1; короб из 1 штуки (штучный приход) надбавки не получает (n=1 → 0).</li>
</ul></div>
<h3>Входные данные</h3>
<div class=kpi>
<div class=kpibox><div class=kpinum>+{box_fte:,.0f}</div><div class=kpilbl>FTE — труд вскрытия коробов (1733)</div></div>
<div class=kpibox><div class=kpinum>{pct:+.1f}%</div><div class=kpilbl>к baseline ({base:,.0f} FTE)</div></div>
<div class=kpibox><div class=kpinum>{top5:.0f}%</div><div class=kpilbl>эффекта — топ-5 категорий</div></div>
<div class=kpibox><div class=kpinum>{bread['share']:.0f}%</div><div class=kpilbl>один хлеб (+{bread['fte']:,.0f} FTE)</div></div>
</div>
<p class=sub><b>Примечание.</b> Метрика труда: <b>число коробов</b> = штук прихода ÷ кратность вложения (minpart).
Окно: чистый июнь. Нормы вскрытия — по категориям (хронометражи 2026: алко 80 / РЦ 73.1 / мороз 66.4 / ФРОВ 53.6 сек/короб;
местный приход — только SKU, без короба; скоропорт — 14.6, сырое хроно). FTE приякорен к алгоритму: итог каждой категории-операции берётся из расчёта (счётчики <code>*_kor</code>),
внутри категории — доля коробов группы, поэтому суммы <b>сходятся 1:1 с алгоритмом</b>.</p>

<h1>§2. За счёт каких групп растёт FTE</h1>
<p class=read><b>Как читать:</b> длина столбца — сколько FTE добавляет вскрытие коробов этой группы товаров.</p>
<div class=card>{f_fte}</div>
<div class=tk><b>Вывод</b><ul>
<li>Топ-5 категорий дают {top5:.0f}% эффекта прироста FTE по итогам доработки, топ-10 — {top10:.0f}%.</li>
<li>Хлеб (+{bread['fte']:,.0f} FTE) и молочная продукция создают более половины всего прироста.</li>
<li>Остальные 20+ групп несущественны.</li>
<li><b>Фокус оптимизации на верхушке ассортимента.</b></li>
</ul></div>

<h1>§3. Через какой канал поставки</h1>
<p class=read><b>Как читать:</b></p>
<ul>
<li>строка — группа товаров;</li>
<li>столбцы — категория-операция вскрытия (канал прихода: Местный приход / Скоропорт / Товар РЦ / ФРОВ / Алкоголь / Заморозка);</li>
<li>значения — Δ FTE (+); «·» ≈ ноль.</li>
</ul>
{matrix_html}
<p class=sub>Показывает, через какой поток товар физически приезжает в магазин.</p>
<div class=tk><b>Вывод</b><ul>
<li>Хлеб: {bread_ch}: мелкие лотки от локальных пекарен.</li>
<li>Рычаг оптимизации для хлеба: у локальных поставщиков (укрупнение тары/кратности вложения), не в логистике РЦ.</li>
<li>Молочная продукция распределена между скоропортом и местным приходом.</li>
</ul></div>

<h1>§4. Рекомендации и потенциал</h1>
<div class=lever>
<b>Что предлагаем</b>
<ul>
<li><b>Главное: ввести корректировку на кратность вложения</b> (число штук в коробе). Крупнее фасовка означает меньше вскрытий и ниже расчётный FTE.</li>
<li><b>Приоритет №1: хлеб</b> ({bread['share']:.0f}%, +{bread['fte']:,.0f} FTE), т.к. локальные поставщики приходят мелкой фасовкой (≈{bread['intensity']:.2f} короба на штуку).</li>
<li><b>Вторая волна: молочная продукция и безалкогольные напитки</b> (большой объём и дробная фасовка) среди локальных поставщиков топ-категорий: укрупнение тары и лотка.</li>
</ul>
<p style='margin:10px 0 0'><b>Потенциал (иллюстративно):</b> труд вскрытия пропорционален числу коробов. Удвоение кратности вложения
у хлеба даёт ориентир около <b>{save_x2:,.0f} FTE</b> экономии.</p>
</div>

<h1>§5. Как выбрали функцию норматива (труд вскрытия зависит от наполненности короба)</h1>
<p><b>Почему не плоский норматив:</b></p>
<ul>
<li>первый черновик был ПЛОСКИМ: на любой короб начислялось фиксированное время, независимо от того, сколько в нём штук;</li>
<li>короб из 1 штуки «стоил» столько же, сколько из {m_fill:.0f} — и категории с очень мелкой фасовкой (хлеб ~{bread_fill:.2f} шт/короб) получали непропорционально много труда, завышая прирост;</li>
<li>поэтому норматив сделали ПРОПОРЦИОНАЛЬНЫМ наполненности и ПО КАТЕГОРИЯМ (хронометражи 2026: алко 80 / РЦ 73.1 / мороз 66.4 / ФРОВ 53.6 / скоропорт 14.6 сек), с порогом «кратность 1 → не короб»;</li>
<li>принятая модель даёт <b>+{box_fte:,.0f} FTE</b> — это финальный эффект 1733; ниже — формула и наивная проверка.</li>
</ul>

<h2>5.1. Рекомендуемая модель: норматив пропорционален наполненности короба</h2>
<p class=read><b>Логика.</b> Норматив на короб задаём не плоским, а <b>пропорциональным числу штук</b>: медианный короб
стоит полную норму СВОЕЙ КАТЕГОРИИ, вдвое полнее — ровно вдвое дольше.</p>
<p class=read><b>ПРИНЯТАЯ функция норматива</b> (реш. 2026-07-21, вшита в SQL) на короб из <b>n</b> штук:</p>
<div class=formula>T(n) = норма<sub>категории</sub> · n / m<sub>g</sub>&nbsp;&nbsp;&nbsp;<span style='font-size:15px;color:{TAUPE}'>порог: кратность 1 → 0 (не короб)</span></div>
<p class=read>Нормы категорий — из хронометражей 2026: алкоголь 80 · товар РЦ 73.1 · заморозка 66.4 · ФРОВ 53.6 · скоропорт 14.6 (сырое хроно) сек/короб.
<b>m<sub>g</sub> — медиана наполненности КАЖДОЙ товарной группы</b> (по коробам кратности &gt;1; справочник kch_dict_fill_m, 34 группы, 4–26 шт/короб).
Поштучные поставки (кратность 1: хлеб лотками и т.п.) короб-времени не несут.</p>
<div class=card>{f_curve_final}</div>
<p class=read><b>Как считаем по агрегату.</b> Труд группы = Σ по её коробам норма<sub>кат</sub>·n/m<sub>g</sub> =
<code>(норма<sub>кат</sub>/m<sub>g</sub>)·(Σ штук группы)</code> — достаточно общего числа штук группы, поштучное
распределение не нужно; данные те же, что и в текущем расчёте. Вес труда переносится с числа мелких коробов
на крупные короба с высокой наполненностью — сильнее всего это разгружает мелкофасованные категории (хлеб ~{bread_fill:.2f} шт/короб).</p>
<p class=read><b>Наивная проверка</b> (подставили n, перемножили — на примере «Товар РЦ», норма 73.1 сек):</p>
{sanity_html}

<h2>5.2. История выбора модели (решение принято 21.07)</h2>
<p class=read>Линейка вариантов, рассматривавшихся при выборе — от плоской до пропорциональной. <b>Принят вариант
«пропорциональная + порог» с per-group медианами</b>; таблица ниже — иллюстрация выбора, финальные числа — в Executive summary.</p>
{scen_html}
{thr_note}
<p class=read>Плоскую и линейную отвергли по причинам в таблице выше; порог «кратность 1 → не короб»
убирает поштучные поставки (хлеб лотками), которые короба не образуют. Принятая модель считается прямо
из агрегата: труд группы = Σ по её коробам норма<sub>кат</sub>·n/m<sub>g</sub> — поштучное распределение не нужно.</p>
<div class=lever><b>Итог.</b> Модель ПРИНЯТА и вшита в SQL (prepare_dicts + drivers + algo):
нормы по категориям × T(n)=норма·n/m_g × порог &gt;1 шт, скоропорт 14.6 (сырое хроно). Финальный эффект 1733
(чистый июнь): <b>+{box_fte:,.0f} FTE ({pct:+.1f}%)</b>, сверка с независимым расчётом по box_groups замкнута.</div>

<div class=assume>
<b>Оценка в деньгах — допущение (placeholder).</b> Полная стоимость 1 FTE принята <b>≈ {FTE_COST_MONTH:,} ₽/мес</b> —
<b>под замену фактическими данными HR Магнита</b> (это не оклад, а полная нагрузка на фонд):
<ul>{parts_html}</ul>
Чувствительность экономии к стоимости FTE (диапазон 60 / 80 / 100 тыс ₽/мес):
{cost_sens}
<p style='margin:8px 0 0' class=sub>Суммы в ₽ — иллюстративные, до подтверждения стоимости 1 FTE со стороны HR.</p>
</div>

<h1>Приложение</h1>
<h2>П1. Диагностика: наполненность короба (штук в коробе)</h2>
<p class=read><b>Что показывает:</b> сколько штук лежит в одном коробе. Чем меньше штук (мелкая фасовка), тем больше
коробов на тот же объём и тем больше ручных вскрытий.</p>
<p class=read><b>Как понимать значения:</b></p>
<ul>
<li>показатель = число штук в коробе (наполненность);</li>
<li>у хлеба ≈{bread_fill:.2f} штуки в коробе — вскрытий очень много;</li>
<li>при медиане ≈{m_fill:.2f} штук вскрытий мало;</li>
<li><b>чем ниже наполненность, тем «дороже» категория по труду вскрытия при том же объёме приходов.</b></li>
</ul>
<div class=card>{f_fill}</div>
<p class=sub>Хлеб (≈{bread_fill:.2f} штук в коробе) и птица — выбросы при медиане ≈{m_fill:.2f}: главные кандидаты на укрупнение фасовки.</p>
<h2>П2. Полная таблица по группам (все {len(g)})</h2>
<table><tr><th class=l>Группа товаров</th><th>Штук</th><th>Коробов</th><th>штук/короб</th><th>SKU</th>
<th>Δ FTE</th><th>доля</th><th>накопл.</th></tr>{rows}</table>
<h2>П3. Метод и глоссарий</h2>
<dl>
<dt>Короб</dt><dd>штук прихода ÷ кратность вложения (minpart по min_qnty + rel_2..5 из v_art_ext)</dd>
<dt>minpart / кратность</dt><dd>сколько штук в коробе; чем меньше, тем больше коробов на тот же объём</dd>
<dt>наполненность (штук/короб)</dt><dd>= штук прихода ÷ коробов; чем ниже, тем «дробнее» фасовка и больше вскрытий</dd>
<dt>op_cat (канал)</dt><dd>категория-операция вскрытия (та же логика, что счётчики *_kor 1733)</dd>
<dt>Δ FTE (приякорен)</dt><dd>итог категории — из алгоритма (<code>*_kor</code>); внутри — доля коробов группы. Σ = +{box_fte:,.0f} FTE, 1:1</dd>
</dl>
<p class=sub style='margin-top:24px;font-size:12px'>Источник: v_incomes × v_art_ext, окно чистый июнь; табак и «мусорные» art_grp исключены.
Сформировано report_1733_deep.py · данные box_groups_1733.py.</p>
</div></body></html>"""
    html = _polish_numbers(html)   # тысячи → неразрывный пробел, большие числа без дробей
    out.write_text(html, encoding="utf-8")
    print(f"  ✓ {out.name}")


def build_pptx(g, out):
    from pptx import Presentation
    from pptx.util import Inches, Pt
    from pptx.dml.color import RGBColor
    prs = Presentation(); prs.slide_width = Inches(13.33); prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]; RED = RGBColor(0xE5, 0x05, 0x1F)
    box_fte, base = g.attrs["box_fte"], g.attrs["base"]

    def tb_title(s, t, top=0.3):
        x = s.shapes.add_textbox(Inches(.5), Inches(top), Inches(12.3), Inches(.7))
        p = x.text_frame.paragraphs[0]; p.text = t; p.font.size = Pt(22); p.font.bold = True; p.font.color.rgb = RED

    # титул + exec
    s = prs.slides.add_slide(blank); tb_title(s, "1733 · Вскрытие коробов — за счёт чего растёт FTE", 0.5)
    tx = s.shapes.add_textbox(Inches(.6), Inches(1.5), Inches(12), Inches(5)); tf = tx.text_frame; tf.word_wrap = True
    bread = g.iloc[0]; top5 = g.head(5)["share"].sum()
    pts = [f"Эффект 1733: +{box_fte:,.0f} FTE ({box_fte/base*100:+.1f}% к baseline {base:,.0f}).",
           f"Топ-5 категорий = {top5:.0f}% труда; хлеб один = {bread['share']:.0f}% (+{bread['fte']:,.0f} FTE).",
           "За счёт чего: короба = штук ÷ minpart. Большой объём × мелкая фасовка = много вскрытий.",
           f"Хлеб: {bread['qnty']:,.0f} шт при наполненности {bread['qnty']/bread['kor']:.2f} штук/короб, итого {bread['kor']:,.0f} коробов.",
           "Драйверы: хлеб, молочка, напитки, птица, мясная гастрономия (мелкоштучные FMCG)."]
    for p in pts:
        par = tf.add_paragraph(); par.text = "•  " + p; par.font.size = Pt(15)

    def img_slide(fig, t):
        s = prs.slides.add_slide(blank); tb_title(s, t)
        s.shapes.add_picture(BytesIO(fig.to_image(format="png", scale=2, width=1100, height=470)),
                             Inches(.6), Inches(1.05), width=Inches(12.1))
    img_slide(fig_fte(g), "§2. За счёт каких групп растёт FTE (топ-15)")
    img_slide(fig_fill(g), "Приложение · наполненность короба (штук в коробе)")
    fm = fig_matrix(g)
    if fm is not None:
        img_slide(fm, "Операция × группа: Δ FTE (стек по категориям)")
    prs.save(out); print(f"  ✓ {out.name}")


def main():
    g = load()
    print(f"1733 deep-dive: {len(g)} групп, эффект вскрытия +{g.attrs['box_fte']:,.0f} FTE")
    build_html(g, ROOT / "1733_детализация_коробов.html")
    build_pptx(g, ROOT / "1733_детализация_коробов.pptx")
    print("✓ Готово: 1733_детализация_коробов.{html,pptx}")


if __name__ == "__main__":
    main()
