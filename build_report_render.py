"""Рендер отчёта КЧ 2026Q2 → HTML (интерактив) + DOCX + PPTX. Verdana.
Структура: Вводные → 1.Результаты (общий + 1.а операции / 1.б регионы / 1.с РТО /
1.д форматы) → 2.Доп.расчёты (2.а 1708-санити без графиков, 2.б 4.3) → 3.Методология/глоссарий.
Срез-таблицы — FTE до/после + Δ% с прокрасом по знаку (report_palette.cell_color),
единый формат для всех срезов и всех трёх форматов вывода.
"""
from io import BytesIO
import pandas as pd
from report_palette import (BRAND, BRAND_D, INK, CREAM, PANEL, BEIGE, SAND, OCHRE,
                            TAUPE, LINE, NOTE_BG, NOTE_BAR, TOT_BG, POS, NEG,
                            GREEN_BG, GREEN_TXT, RED_BG, RED_TXT, cell_color)

TAG_SHORT = {"1431": "1431", "1475": "1475", "1476": "1476", "1733": "1733",
             "all": "ИТОГ", "kassa43": "4.3"}
DIM_LABEL = {"fed_region": "Регион", "rto_bin": "РТО, млн ₽/мес", "subfrmt": "Формат",
             "population_bin": "Население", "city_type": "Тип города"}
MAX_ROWS = {"html": None, "docx": 30, "pptx": 12}   # ограничение строк для длинных срезов

GLOSSARY = [
    ("КЧ", "Калькулятор численности персонала (формат ММ «Магнит Маркет»)"),
    ("ТО", "Торговый объект (магазин)"),
    ("FTE", "Full-Time Equivalent, эквивалент полной занятости (1 FTE ≈ 160 ч/мес)"),
    ("baseline", "действующая методология КЧ до правок (точка отсчёта эффекта)"),
    ("ИТОГ релиза", "совокупный эффект 4 правок 1431+1475+1476+1733 (без 1708)"),
    ("Δ%", "относительное изменение численности к baseline (прокрас по знаку: рост — красный, снижение — нейтральный)"),
    ("act_id", "идентификатор активности (драйвера) в справочнике chrono_1"),
    ("шоу-бокс (SRP)", "вторичная упаковка, выкладываемая на полке целиком"),
    ("прод-окно", "период приходов в проде: 1-е число прошлого месяца … вчера"),
    ("весовой товар", "товар с единицей измерения unit_1 = «кг»"),
]


def _pct(v):
    try:
        v = float(v)
        if v != v:
            return "—"
        return f"{v:+.1f}%"
    except (TypeError, ValueError):
        return "—"


def _fte(v):
    try:
        return f"{float(v):,.0f}"
    except (TypeError, ValueError):
        return "—"


# ─── СТРУКТУРА (общий контент, числа из mx + срез-таблицы из tables) ──────────
def _build_content(mx, tables):
    b = mx.set_index("tag")
    g = lambda t, c: b.loc[t, c]
    ab, mb = mx.attrs["ab"], mx.attrs["mb"]
    it_a, it_m = g("all", "apr_pct"), g("all", "may_pct")
    m1708 = mx.attrs["m1708"]; ks = mx.attrs["kassa"]
    n_may, n_apr = mx.attrs.get("n_whs_may", 0), mx.attrs.get("n_whs_apr", 0)
    C = []; A = C.append

    # ── ВВОДНЫЕ ──
    A(("intro", dict(
        period="Апрель 2026 (валидация релиза) и май 2026 (срезы, baseline). "
               "Окно приходов в проде: «1-е число прошлого месяца … вчера».",
        sample=f"{n_may:,} активных ТО формата ММ (май; апрель {n_apr:,}).",
        criteria="Действующие магазины с продажами/приходами за период. baseline = текущая "
                 "методология КЧ на тех же словарях. Сравнение между месяцами — только в Δ%.",
        exec_summary=[
            f"<b>Совокупный эффект 4 правок — {it_m:+.1f}% численности (май; апрель {it_a:+.1f}%).</b> "
            f"Коррекция недоучёта труда, прежде всего на вскрытии/выкладке коробов.",
            f"<b>Устойчиво:</b> апрель и май почти совпадают ({it_a:+.1f}% / {it_m:+.1f}%) — оценка надёжна.",
            f"<b>Драйвер роста — 1733 (вскрытие коробов) {g('1733','may_pct'):+.1f}%;</b> "
            f"дедупликаторы компенсируют: 1476 {g('1476','may_pct'):+.1f}%, 1431 {g('1431','may_pct'):+.1f}%, "
            f"1475 {g('1475','may_pct'):+.1f}%.",
            f"<b>1708 и 4.3 — отдельно</b> (в ИТОГ не входят): 1708 методологическая (санити Δ=0), "
            f"4.3 — доп. норматив кассы {ks['may_pct']:+.2f}%.",
        ])))

    # ── 1. РЕЗУЛЬТАТЫ ──
    A(("h1", "1. Результаты"))
    A(("p", f"<b>Как читать таблицу:</b>"))
    A(("ul", [
        f"срезы — на мае (baseline {mb:,.0f} FTE);",
        "<b>каждая доработка считается ИЗОЛИРОВАННО</b> — отдельный сценарий против одного и того же baseline; "
        "эффекты доработок между собой не смешиваются;",
        "по каждой доработке три значения: FTE до, FTE после, Δ% к baseline (мельче);",
        "прокрас по знаку: рост — красный, снижение — нейтральный;",
        "доработки: 1431, 1475, 1476, 1733 — отдельно; <b>ИТОГ</b> — единственный совокупный сценарий (4 правки вместе); "
        "1708 и 4.3 тоже изолированные и в ИТОГ не входят.",
    ]))
    A(("table_matrix", None))
    A(("fig", "summary"))

    A(("h2", "1.а. Раскладка по операциям (act_id)"))
    A(("p", "На какие операции садится эффект."))
    A(("ul", [
        "метод: Δ счётчика-драйвера × нормо-время chrono_1 (+40 сек/короб для 1733), масштаб к фактической дельте FTE;",
        "FTE до/после по операции — оценочно (абсолют приближённый: доминирует «проверка сроков», не меняющаяся правками); надёжны Δ FTE и Δ%;",
        "показаны только затронутые операции.",
    ]))
    A(("fig", "operations"))
    A(("ops", tables.get("ops", {})))
    A(("note", "Детализация операции «Вскрытие коробов» (1733) по группам товаров — в отдельном "
               "deep-dive «1733_детализация_коробов.html» (за счёт каких категорий растёт FTE)."))

    A(("h2", "1.б. Раскладка по регионам"))
    A(("p", "<b>Как читать карту:</b>"))
    A(("ul", [
        "точка — субъект РФ;",
        "размер точки — число ТО;",
        "цвет — Δ% ИТОГа: светлый — снижение, красный — рост.",
    ]))
    A(("fig", "map"))
    A(("p", "Таблица по регионам: FTE до/после и Δ% на доработку."))
    A(("srez", (tables["regions"], "Регионы (топ по числу ТО)")))

    A(("h2", "1.с. Раскладка по РТО (шаг 1 млн, без потолка)"))
    A(("p", "РТО — месячный товарооборот (млн ₽). Лиги шагом 1 млн (0–1, 1–2, …), без верхнего "
            "ограничения. График — Δ% ИТОГа по лигам; таблица — FTE до/после и Δ% на доработку."))
    A(("fig", "rto"))
    A(("srez", (tables["rto"], "РТО, млн ₽/мес")))

    A(("h2", "1.д. Раскладка по форматам"))
    A(("p", "Эффект по субформатам (абсолюты FTE до/после + Δ% на доработку)."))
    A(("fig", "format"))
    A(("srez", (tables["format"], "Формат")))

    # ── 2. ДОП. РАСЧЁТЫ ──
    A(("h1", "2. Доп. расчёты (аффектят, но в эффект релиза не входят)"))
    A(("p", "Здесь — расчёты, эффект которых добавляем гипотетически (4.3) либо считать "
            "как часть релиза логически неверно (1708 — методологическая правка окна)."))

    A(("h2", "2.а. 1708 — окно 4 недели (методологическая, sanity на апреле)"))
    A(("p", "1708 заменяет окно усреднения приходов на фиксированные 28 дней. Чтобы отделить смену "
            "ЛОГИКИ от смены ДЛИНЫ окна, считаем два сценария на ОДНОМ фиксированном апрельском окне "
            "(date 2026-04-01 … 2026-04-30):"))
    A(("code", "FTE(baseline | фикс-окно апр) vs FTE(1708 | фикс-окно апр)\n"
               "Δ = Σ|FTE_1708 − FTE_baseline| по всем ТО"))
    A(("sanity", tables.get("sanity1708")))
    A(("p", f"При идентичном окне 1708 не меняет ничего (Δ=0 по каждому ТО). Прод-значения "
            f"({m1708['apr_pct']:+.1f}% апр / {m1708['may_pct']:+.1f}% май) — артефакт разной длины окна, "
            f"а не реальная экономия → в ИТОГ не входит. Графики здесь не нужны: эффект тождественно нулевой."))

    A(("h2", "2.б. 4.3 — норматив скорости кассы (дополнительный)"))
    A(("p", "Скорость сканирования штучного товара 4.3 сек/шт (взамен 5) для act 278 «Проведение "
            "продажи». Исключены алкоголь, табак и весовой (unit_1=«кг») — им 5 сек/шт. Формула:"))
    A(("code", "time(act 278) = 4.3·prod_q + (5−4.3)·prod_q·доля(алко + табак + весовой)"))
    A(("p", f"Эффект (май): {ks['base']:,.0f} → {ks['fte']:,.0f} FTE, {ks['may_pct']:+.2f}%. "
            f"Весь эффект — на операции «Продажа на кассе»."))
    A(("note", "<b>Как читать «после меньше».</b> 4.3 — это скорость сканирования штучного товара на кассе "
               "(5 → 4.3 сек/штука), <b>а не замена SKU на короба</b> (короба — отдельная правка 1733). "
               "<b>4.3 и 1733 смотрятся изолированно</b> — это два независимых сценария, их нельзя складывать в одну "
               "строку. На то же число проданных штук уходит меньше времени → меньше часов → меньше FTE, поэтому "
               "эффект 4.3 <b>отрицательный</b> (снижает численность), в отличие от 1733, которая её увеличивает. "
               "ШТ = проданные за месяц штуки товара (≈100 тыс на 1 ММ — это сто тысяч штук, не «в тысячах»)."))
    A(("code", "Пример на магазине ~119 тыс ШТ/мес:\n"
               "  было : 118 804 шт × 5 сек                              = 165 ч\n"
               "  стало: 21 384 шт (алко/табак/весовой) × 5 сек +\n"
               "         97 419 шт × 4.3 сек                             = 146 ч\n"
               "  эффект: −18.9 ч = −0.1 FTE ≈ −1.6% к численности магазина (по сети −1.64%)"))
    A(("sht", tables.get("sht")))     # ШТ на кассе (запрос М. Соловьёвой): среднее на 1 ММ + разрезы
    A(("fig", "kassa"))
    A(("srez", (tables["kassa_format"], "4.3 · Формат, Δ% FTE")))
    A(("fig", "kassa_rto"))
    A(("srez", (tables["kassa_rto"], "4.3 · РТО, млн ₽/мес, Δ% FTE")))
    A(("qa", [
        ("«После стало меньше — это про замену SKU на SKU/короб?»",
         "Нет. 4.3 — про скорость сканирования на кассе (5 → 4.3 сек/штука), а не про короба. Короба — "
         "отдельная правка 1733. 4.3 и 1733 смотрятся изолированно, складывать их в одну строку нельзя."),
        ("«Странно, что стало меньше — как правильно читать?»",
         "Норматив ускорён, поэтому на то же число проданных штук уходит меньше времени → меньше часов → "
         "меньше FTE. Эффект 4.3 отрицательный — в этом и смысл правки (касса считается быстрее), в отличие "
         "от 1733, которая численность увеличивает."),
        ("«100 037 ШТ/мес на 1 ММ — это тысячи ШТ?»",
         "Да, это ~100 тысяч штук проданного товара в месяц на один магазин. Всего на кассе ~122 тыс штук: "
         "~100 тыс идут по 4.3 сек, ~22 тыс (алко/табак/весовой) остаются по 5 сек."),
        ("«Проверка на магазине Донатива (118 804 шт) — логика совпадает?»",
         "Да, 1:1 с методикой. было 118 804 × 5 = 165 ч; стало 21 384 × 5 + 97 419 × 4.3 = 146 ч; "
         "Δ = −18.9 ч = −0.1 ПШЕ = −1.6% от 6.27 FTE магазина. Совпадает с эффектом по сети −1.64%. "
         "Нюанс: КЧ делит на 180 ч/FTE (не 189) — округлённо те же 0.1 ПШЕ."),
    ]))

    # ── 3. МЕТОДОЛОГИЯ ──
    A(("h1", "3. Методология"))
    A(("h2", "3.а. Методология расчёта эффектов"))
    A(("ul", [
        f"<b>База и эпохи.</b> Эффект = Δ% к baseline (действующая методология) на тех же словарях. "
        f"Две независимые эпохи: апрель (baseline {ab:,.0f}) и май (baseline {mb:,.0f}). Абсолюты между "
        f"месяцами несопоставимы — корректная межмесячная метрика только Δ%.",
        "<b>Окно приходов.</b> В проде — «1-е число прошлого месяца … вчера»; длина зависит от даты "
        "прогона (ключевой момент для трактовки 1708).",
        "<b>Подрайверка (операции).</b> Δ FTE по операции = Δ счётчика-драйвера × нормо-время chrono_1 "
        "(+40 сек/короб для 1733), масштаб к фактической дельте FTE. Первопорядковая атрибуция; сумма по "
        "операциям равна итогу. FTE до/после по операции — оценочно (абсолют приближённый).",
        "<b>4 правки ИТОГа.</b> 1431 — SKU шоу-боксов из *_sku (двойной счёт); 1475 — локальный приход "
        "(oprt_type 57) из общих счётчиков; 1476 — prod_q с чеков (v_pos_txn); 1733 — счётчики *_kor "
        "(труд на вскрытие коробов).",
        "<b>Ограничения.</b> 1731 (WMS-прогноз) ≈0 — не включён; доля алко/табак/весового в 4.3 — прокси "
        "по приходам; координаты субъектов — приближённые; РТО — оценочный (indic×30.4).",
    ]))
    A(("h2", "3.б. Глоссарий"))
    A(("dl", GLOSSARY))
    return C


# ════════════════════════════ HTML ════════════════════════════
def render_html(mx, figs, tables, out):
    C = _build_content(mx, tables)
    first = [True]

    def fig_html(key):
        f = figs.get(key)
        if f is None:
            return ""
        inc = "cdn" if first[0] else False
        first[0] = False
        return f"<div class='card'>{f.to_html(full_html=False, include_plotlyjs=inc)}</div>"

    def matrix_tbl():
        rows = ""
        for _, r in mx.iterrows():
            cls = "tot" if r["tag"] == "all" else ""
            rows += (f"<tr class='{cls}'><td class='l'>{r['label']}</td>"
                     f"<td>{r['apr_fte']:,.0f}</td>{_pcl(r['apr_pct'])}"
                     f"<td>{r['may_fte']:,.0f}</td>{_pcl(r['may_pct'])}</tr>")
        main = ("<table><tr><th>Доработка</th><th>апр FTE</th><th>апр Δ%</th>"
                f"<th>май FTE</th><th>май Δ%</th></tr>{rows}</table>")
        # доп. расчёты — ОТДЕЛЬНОЙ таблицей, не под ИТОГом
        m1708, ks = mx.attrs["m1708"], mx.attrs["kassa"]
        ext = (f"<tr><td class='l'>1708 · окно 4 недели <i>(методолог.)</i></td><td>—</td>"
               f"{_pcl(m1708['apr_pct'])}<td>—</td>{_pcl(m1708['may_pct'])}</tr>"
               f"<tr><td class='l'>4.3 · норматив кассы <i>(доп.)</i></td><td>—</td><td>—</td>"
               f"<td>{ks['fte']:,.0f}</td>{_pcl(ks['may_pct'])}</tr>")
        extra = ("<div class='caption'>Дополнительные расчёты — справочно, в ИТОГ релиза не входят (раздел 2)</div>"
                 "<table><tr><th>Расчёт</th><th>апр FTE</th><th>апр Δ%</th>"
                 f"<th>май FTE</th><th>май Δ%</th></tr>{ext}</table>")
        return main + extra

    def srez_tbl(df, title):
        tags = df.attrs.get("tags", [])
        dim = df.attrs.get("dim", "")
        dl = DIM_LABEL.get(dim, dim)
        head1 = (f"<tr><th rowspan=2 class='l'>{dl}</th><th rowspan=2>ТО</th><th rowspan=2>FTE до</th>"
                 + "".join(f"<th colspan=2>{TAG_SHORT.get(t, t)}</th>" for t in tags) + "</tr>")
        head2 = "<tr>" + "".join("<th>после</th><th>Δ%</th>" for _ in tags) + "</tr>"
        rows = ""
        for _, r in df.iterrows():
            cells = (f"<td class='l'>{r[dim]}</td><td>{int(r['n_whs']):,}</td>"
                     f"<td>{_fte(r['fte_baseline'])}</td>")
            for t in tags:
                cells += f"<td>{_fte(r[f'after_{t}'])}</td>{_pcl(r[f'pct_{t}'])}"
            rows += f"<tr>{cells}</tr>"
        return f"<div class='caption'>{title}</div><table class='srez'>{head1}{head2}{rows}</table>"

    def ops_tbl(ops):
        if not ops:
            return "<p><i>нет данных подрайверки</i></p>"
        out_html = ""
        for t, d in ops.items():
            rows = ""
            for _, r in d.iterrows():
                rows += (f"<tr><td class='l'>{r['op']}</td><td>{_fte(r['fte_before'])}</td>"
                         f"<td>{_fte(r['fte_after'])}</td>{_dcl(r['dfte'])}{_pcl(r['dpct'])}</tr>")
            out_html += (f"<div class='caption'>{TAG_SHORT.get(t, t)} · "
                         f"{ {'1431':'шоу-боксы','1475':'локальный приход','1476':'prod_q с кассы','1733':'вскрытие коробов','all':'ИТОГ'}.get(t, t) }</div>"
                         f"<table class='srez'><tr><th class='l'>Операция</th><th>FTE до</th>"
                         f"<th>FTE после</th><th>Δ FTE</th><th>Δ%</th></tr>{rows}</table>")
        return out_html

    def sanity_tbl(s):
        if not s:
            return "<p><i>санити-данные недоступны</i></p>"
        return ("<table class='sm'><tr><th>Сценарий (фикс-окно апрель)</th><th>Σ FTE</th></tr>"
                f"<tr><td class='l'>baseline</td><td>{s['baseline']:,.1f}</td></tr>"
                f"<tr><td class='l'>1708</td><td>{s['scenario']:,.1f}</td></tr>"
                f"<tr class='tot'><td class='l'>Δ</td><td>{s['delta']:+,.1f} ({s['pct']:+.4f}%)</td></tr></table>")

    def boxgrp_tbl(df, top=20):
        if df is None or len(df) == 0:
            return ("<div class='note'>Детализация 1733 по группам товаров недоступна — запусти "
                    "<code>python3 box_groups_1733.py</code> (VPN), затем пересобери отчёт.</div>")
        rows = ""
        for _, r in df.head(top).iterrows():
            bg, txt = cell_color(r["fte"])
            rows += (f"<tr><td class='l'>{r.get('grp_name', '')}</td><td>{r['kor']:,.0f}</td>"
                     f"<td style='background:{bg};color:{txt}'><b>{r['fte']:+,.0f}</b></td>"
                     f"<td>{r['share']:.1f}%</td></tr>")
        extra = f"<div class='cap'>… топ-{top} из {len(df)} групп (полностью — в parquet)</div>" if len(df) > top else ""
        return ("<div class='caption'>1733 · короба по группам товаров (ART_GRP_2_LVL_0)</div>"
                "<table class='srez'><tr><th class='l'>Группа товаров (2.0)</th><th>Коробов</th>"
                f"<th>Δ FTE</th><th>доля</th></tr>{rows}</table>{extra}")

    def sht_block(s):
        """ШТ на кассе (запрос М. Соловьёвой): среднее на 1 ММ/мес + разрезы по формату/РТО/региону."""
        if not s:
            return ("<div class='note'>ШТ на кассе недоступны — нет data/df_full_kassa43.parquet "
                    "(с prod_q и vesovoy_qnty).</div>")
        o = s["overall"]
        kpi = (f"<div class='note'><b>ШТ на кассе — ответ на вопрос М. Соловьёвой.</b> "
               f"В среднем <b>{o['avg_43']:,.0f} ШТ/мес на 1 ММ</b> — товары, сканируемые на кассе "
               f"за исключением алкоголя, табака и весового (им норматив 5 сек, остальному — 4.3 сек). "
               f"Медиана {o['med_43']:,.0f} ШТ; всего на кассе ~{o['avg_all']:,.0f} ШТ/мес/ТО. "
               f"Исключения — {o['excl_pct']:.1f}% от ШТ (алкоголь {o['alco_pct']:.1f}% · табак {o['tab_pct']:.1f}% · "
               f"весовой {o['ves_pct']:.1f}%). По сети — {o['total_43']/1e9:.2f} млрд ШТ/мес по нормативу 4.3 сек "
               f"(май, {o['n']:,} ТО).</div>")
        def tbl(df, dim, label):
            if df is None or not len(df):
                return ""
            head = (f"<tr><th class='l'>{label}</th><th>ТО</th><th>ШТ всего/мес (ср.)</th>"
                    f"<th>ШТ 4.3 (ср.)</th><th>искл.%</th><th>Δ% FTE 4.3</th></tr>")
            rows = ""
            for _, r in df.iterrows():
                bg, txt = cell_color(r["dpct"])
                rows += (f"<tr><td class='l'>{r[dim]}</td><td>{int(r['n_whs']):,}</td>"
                         f"<td>{r['sht_all']:,.0f}</td><td>{r['sht_43']:,.0f}</td>"
                         f"<td>{r['excl_pct']:.1f}%</td>"
                         f"<td style='background:{bg};color:{txt}'><span class='pct'>{_pct(r['dpct'])}</span></td></tr>")
            return f"<div class='caption'>ШТ на кассе · {label}</div><table class='srez'>{head}{rows}</table>"
        return (kpi + tbl(s["by_format"], "subfrmt", "Формат")
                + tbl(s["by_rto"], "rto_bin", "РТО, млн ₽/мес")
                + tbl(s["by_region"], "fed_region", "Регион (топ-15 по числу ТО)"))

    def qa_block(items):
        """Комментарии по вопросам ревью (Q&A) — врезка с вопросом (жирный) и ответом."""
        rows = "".join(
            f"<div style='margin:9px 0'><b style='color:{BRAND_D}'>В: {q}</b>"
            f"<div style='margin-top:2px'>О: {a}</div></div>" for q, a in items)
        return (f"<div class='note'><div class='exectitle'>Комментарии по вопросам (касса 4.3)</div>{rows}</div>")

    def intro_box(d):
        es = "".join(f"<li>{x}</li>" for x in d["exec_summary"])
        return (f"<div class='intro'>"
                f"<div class='introrow'><b>Расчётный период:</b> {d['period']}</div>"
                f"<div class='introrow'><b>Выборка:</b> {d['sample']}</div>"
                f"<div class='introrow'><b>Критерии:</b> {d['criteria']}</div>"
                f"<div class='exec'><div class='exectitle'>Exec summary</div><ul>{es}</ul></div></div>")

    body = []
    for kind, data in C:
        if kind == "h1": body.append(f"<h1>{data}</h1>")
        elif kind == "h2": body.append(f"<h2>{data}</h2>")
        elif kind == "p": body.append(f"<p>{data}</p>")
        elif kind == "ul": body.append("<ul>" + "".join(f"<li>{x}</li>" for x in data) + "</ul>")
        elif kind == "note": body.append(f"<div class='note'>{data}</div>")
        elif kind == "code": body.append(f"<pre>{data}</pre>")
        elif kind == "fig": body.append(fig_html(data))
        elif kind == "intro": body.append(intro_box(data))
        elif kind == "table_matrix": body.append(matrix_tbl())
        elif kind == "srez": body.append(srez_tbl(data[0], data[1]))
        elif kind == "ops": body.append(ops_tbl(data))
        elif kind == "boxgrp": body.append(boxgrp_tbl(data))
        elif kind == "sanity": body.append(sanity_tbl(data))
        elif kind == "sht": body.append(sht_block(data))
        elif kind == "qa": body.append(qa_block(data))
        elif kind == "dl":
            body.append("<dl>" + "".join(f"<dt>{k}</dt><dd>{v}</dd>" for k, v in data) + "</dl>")

    html = f"""<!doctype html><html lang=ru><head><meta charset=utf-8>
<title>КЧ · Релиз 2026Q2 · отчёт</title><style>
*{{box-sizing:border-box}} body{{font-family:Verdana,Geneva,sans-serif;color:{INK};margin:0;background:{CREAM};font-size:14px;line-height:1.55}}
.bar{{background:{BRAND};height:8px}} .wrap{{max-width:1120px;margin:0 auto;padding:28px;background:{PANEL};box-shadow:0 0 22px #0000000f}}
.brandhdr{{border-left:6px solid {BRAND};padding:6px 0 6px 14px;margin-bottom:8px}}
h1{{font-size:21px;color:{BRAND};margin-top:38px;border-bottom:2px solid {LINE};padding-bottom:6px}}
h2{{font-size:16px;color:{INK};margin-top:26px}}
p{{margin:10px 0}} ul{{margin:10px 0 10px 4px}} li{{margin:6px 0}}
table{{border-collapse:collapse;width:100%;margin:8px 0 4px;font-size:13px}}
th,td{{padding:7px 10px;text-align:right;border-bottom:1px solid {LINE}}}
th{{background:{INK};color:{CREAM};font-weight:bold}} td.l,th.l{{text-align:left}}
tr.tot{{background:{TOT_BG};font-weight:bold}} tr.tot td{{border-top:2px solid {BRAND}}}
tr.sep td{{border-top:1px dashed {SAND};color:{TAUPE}}}
td.pos{{color:{POS};font-weight:bold}} td.neg{{color:{NEG};font-weight:bold}}
.pct{{font-size:11px;font-weight:bold}}
table.srez th{{font-size:12px}} .caption{{font-weight:bold;color:{BRAND_D};margin:14px 0 2px}}
.card{{background:{PANEL};border:1px solid {LINE};border-radius:8px;padding:8px;margin:16px 0}}
.note{{background:{NOTE_BG};border-left:4px solid {NOTE_BAR};padding:9px 13px;margin:12px 0;border-radius:4px}}
pre{{background:#f7f1e8;border-left:4px solid {BRAND};padding:10px 13px;font-family:Consolas,monospace;font-size:13px;white-space:pre-wrap}}
dl{{display:grid;grid-template-columns:200px 1fr;gap:6px 16px}} dt{{font-weight:bold;color:{BRAND}}}
table.sm{{max-width:480px}}
.intro{{background:#faf6ee;border:1px solid {LINE};border-radius:8px;padding:14px 18px;margin:10px 0}}
.introrow{{margin:5px 0}} .exec{{margin-top:12px;border-top:1px dashed {SAND};padding-top:8px}}
.exectitle{{font-weight:bold;color:{BRAND};letter-spacing:.5px}}
</style></head><body><div class=bar></div><div class=wrap>
<div class=brandhdr><div style='font-size:12px;color:{BRAND};font-weight:bold;letter-spacing:1px'>МАГНИТ · ММ</div>
<h1 style='border:none;margin:2px 0 0'>Калькулятор численности — отчёт по релизу 2026Q2</h1>
<div style='color:{TAUPE}'>Эффект методологических правок · baseline апр {mx.attrs['ab']:,.0f} / май {mx.attrs['mb']:,.0f} FTE</div></div>
{''.join(body)}
<p style='color:{TAUPE};margin-top:40px;font-size:12px'>Сформировано из effect_detailed/ · build_full_report.py</p>
</div></body></html>"""
    out.write_text(html, encoding="utf-8")
    print(f"  ✓ {out.name}")


def _pcl(v):
    """HTML-ячейка Δ% с прокрасом по знаку и мелким шрифтом."""
    bg, txt = cell_color(v)
    return f"<td style='background:{bg};color:{txt}'><span class='pct'>{_pct(v)}</span></td>"


def _dcl(v):
    """HTML-ячейка Δ FTE (абсолют) с прокрасом по знаку."""
    bg, txt = cell_color(v)
    return f"<td style='background:{bg};color:{txt}'><b>{v:+,.0f}</b></td>"


# ════════════════════════════ DOCX ════════════════════════════
def render_docx(mx, figs, tables, out):
    from docx import Document
    from docx.shared import Pt, RGBColor, Inches
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement
    C = _build_content(mx, tables)
    doc = Document()
    red = RGBColor(0xE5, 0x05, 0x1F); ink = RGBColor(0x2A, 0x26, 0x22)

    def set_verdana(style, size=10, color=ink, bold=False):
        style.font.name = "Verdana"; style.font.size = Pt(size)
        style.font.color.rgb = color; style.font.bold = bold
        rpr = style.element.get_or_add_rPr(); rf = rpr.get_or_add_rFonts()
        for a in ("w:ascii", "w:hAnsi", "w:cs"):
            rf.set(qn(a), "Verdana")

    set_verdana(doc.styles["Normal"], 10, ink)
    for h, sz in [("Heading 1", 15), ("Heading 2", 12), ("Title", 20)]:
        try: set_verdana(doc.styles[h], sz, red, True)
        except Exception: pass

    def shade(cell, hexbg):
        if not hexbg or hexbg.upper() in ("#FFFFFF", "FFFFFF"):
            return
        tcpr = cell._tc.get_or_add_tcPr()
        shd = OxmlElement("w:shd"); shd.set(qn("w:val"), "clear")
        shd.set(qn("w:fill"), hexbg.lstrip("#"))
        tcpr.append(shd)

    def put(cell, text, size=9, bold=False, hexbg=None, hextxt=None):
        cell.text = ""
        p = cell.paragraphs[0]; rn = p.add_run(str(text))
        rn.font.size = Pt(size); rn.font.bold = bold; rn.font.name = "Verdana"
        if hextxt:
            rn.font.color.rgb = RGBColor.from_string(hextxt.lstrip("#"))
        if hexbg:
            shade(cell, hexbg)

    doc.add_paragraph("МАГНИТ · ММ").runs[0].font.color.rgb = red
    doc.add_heading("Калькулятор численности — отчёт по релизу 2026Q2", level=0)
    doc.add_paragraph(f"baseline апрель {mx.attrs['ab']:,.0f} / май {mx.attrs['mb']:,.0f} FTE")

    def png(key):
        f = figs[key]; h = f.layout.height or 430
        return f.to_image(format="png", scale=2, width=1000, height=int(h))

    def add_matrix():
        cols = ["Доработка", "апр FTE", "апр Δ%", "май FTE", "май Δ%"]
        def mk_table(head0="Доработка"):
            cs = ["Доработка" if c == "Доработка" else c for c in cols]
            cs[0] = head0
            tb = doc.add_table(rows=1, cols=len(cs)); tb.style = "Light Grid Accent 1"
            for j, c in enumerate(cs): put(tb.rows[0].cells[j], c, 9, True)
            return tb
        def row(tb, label, af, ap, mf, mp):
            cs = tb.add_row().cells
            put(cs[0], label); put(cs[1], af); put(cs[3], mf)
            for idx, v in ((2, ap), (4, mp)):
                bg, tx = cell_color(v) if isinstance(v, (int, float)) else ("#FFFFFF", None)
                put(cs[idx], _pct(v) if isinstance(v, (int, float)) else v, 9, True, bg, tx)
        tb = mk_table("Доработка")
        for _, r in mx.iterrows():
            row(tb, r["label"], f"{r['apr_fte']:,.0f}", r["apr_pct"], f"{r['may_fte']:,.0f}", r["may_pct"])
        # доп. расчёты — отдельной таблицей, не под ИТОГом
        p = doc.add_paragraph("Дополнительные расчёты — справочно, в ИТОГ релиза не входят (раздел 2)")
        p.runs[0].font.bold = True; p.runs[0].font.italic = True
        m1708, ks = mx.attrs["m1708"], mx.attrs["kassa"]
        tb2 = mk_table("Расчёт")
        row(tb2, "1708 · окно 4 недели (методолог.)", "—", m1708["apr_pct"], "—", m1708["may_pct"])
        row(tb2, "4.3 · норматив кассы (доп.)", "—", "—", f"{ks['fte']:,.0f}", ks["may_pct"])

    def add_srez(df, title):
        doc.add_paragraph(title).runs[0].font.bold = True
        tags = df.attrs.get("tags", []); dim = df.attrs.get("dim", "")
        d = df.head(MAX_ROWS["docx"])
        ncol = 3 + 2 * len(tags)
        tb = doc.add_table(rows=2, cols=ncol); tb.style = "Light Grid Accent 1"
        put(tb.rows[0].cells[0], DIM_LABEL.get(dim, dim), 9, True)
        put(tb.rows[0].cells[1], "ТО", 9, True); put(tb.rows[0].cells[2], "FTE до", 9, True)
        for i, t in enumerate(tags):
            put(tb.rows[0].cells[3 + 2*i], TAG_SHORT.get(t, t), 9, True)
            put(tb.rows[1].cells[3 + 2*i], "после", 8, True)
            put(tb.rows[1].cells[3 + 2*i + 1], "Δ%", 8, True)
        for _, r in d.iterrows():
            cs = tb.add_row().cells
            put(cs[0], r[dim]); put(cs[1], f"{int(r['n_whs']):,}"); put(cs[2], _fte(r["fte_baseline"]))
            for i, t in enumerate(tags):
                put(cs[3 + 2*i], _fte(r[f"after_{t}"]))
                bg, tx = cell_color(r[f"pct_{t}"])
                put(cs[3 + 2*i + 1], _pct(r[f"pct_{t}"]), 8, True, bg, tx)
        if len(df) > MAX_ROWS["docx"]:
            doc.add_paragraph(f"… показаны топ-{MAX_ROWS['docx']} из {len(df)} (полностью — в HTML).").runs[0].font.italic = True

    def add_ops(ops):
        names = {"1431": "шоу-боксы", "1475": "локальный приход", "1476": "prod_q с кассы",
                 "1733": "вскрытие коробов", "all": "ИТОГ"}
        for t, df in ops.items():
            doc.add_paragraph(f"{TAG_SHORT.get(t, t)} · {names.get(t, t)}").runs[0].font.bold = True
            tb = doc.add_table(rows=1, cols=5); tb.style = "Light Grid Accent 1"
            for j, c in enumerate(["Операция", "FTE до", "FTE после", "Δ FTE", "Δ%"]):
                put(tb.rows[0].cells[j], c, 9, True)
            for _, r in df.iterrows():
                cs = tb.add_row().cells
                put(cs[0], r["op"]); put(cs[1], _fte(r["fte_before"])); put(cs[2], _fte(r["fte_after"]))
                bg, tx = cell_color(r["dfte"]); put(cs[3], f"{r['dfte']:+,.0f}", 9, True, bg, tx)
                bg2, tx2 = cell_color(r["dpct"]); put(cs[4], _pct(r["dpct"]), 8, True, bg2, tx2)

    def add_boxgrp(df, top=20):
        if df is None or len(df) == 0:
            p = doc.add_paragraph("Детализация 1733 по группам товаров — запусти box_groups_1733.py (VPN).")
            p.runs[0].font.italic = True
            return
        doc.add_paragraph("1733 · короба по группам товаров (ART_GRP_2_LVL_0)").runs[0].font.bold = True
        tb = doc.add_table(rows=1, cols=4); tb.style = "Light Grid Accent 1"
        for j, c in enumerate(["Группа товаров (2.0)", "Коробов", "Δ FTE", "доля"]):
            put(tb.rows[0].cells[j], c, 9, True)
        for _, r in df.head(top).iterrows():
            cs = tb.add_row().cells
            put(cs[0], r.get("grp_name", "")); put(cs[1], f"{r['kor']:,.0f}")
            bg, tx = cell_color(r["fte"]); put(cs[2], f"{r['fte']:+,.0f}", 9, True, bg, tx)
            put(cs[3], f"{r['share']:.1f}%")

    def add_sanity(s):
        tb = doc.add_table(rows=1, cols=2); tb.style = "Light Grid Accent 1"
        put(tb.rows[0].cells[0], "Сценарий (фикс-окно апрель)", 9, True); put(tb.rows[0].cells[1], "Σ FTE", 9, True)
        if s:
            for a, v in [("baseline", f"{s['baseline']:,.1f}"), ("1708", f"{s['scenario']:,.1f}"),
                         ("Δ", f"{s['delta']:+,.1f} ({s['pct']:+.4f}%)")]:
                cs = tb.add_row().cells; put(cs[0], a); put(cs[1], v)

    def add_sht(s):
        if not s:
            return
        o = s["overall"]
        p = doc.add_paragraph()
        p.add_run("ШТ на кассе (запрос М. Соловьёвой). ").bold = True
        p.add_run(f"В среднем ~{o['avg_43']:,.0f} ШТ/мес на 1 ММ (товары на кассе за искл. алкоголя, табака и "
                  f"весового; им 5 сек, остальному 4.3 сек). Медиана {o['med_43']:,.0f}; всего на кассе "
                  f"~{o['avg_all']:,.0f} ШТ/мес/ТО. Исключения {o['excl_pct']:.1f}% (алко {o['alco_pct']:.1f}% · "
                  f"табак {o['tab_pct']:.1f}% · весовой {o['ves_pct']:.1f}%). По сети ~{o['total_43']/1e9:.2f} млрд ШТ/мес.")
        df = s.get("by_format")
        if df is not None and len(df):
            doc.add_paragraph("ШТ на кассе · Формат").runs[0].font.bold = True
            tb = doc.add_table(rows=1, cols=6); tb.style = "Light Grid Accent 1"
            for j, c in enumerate(["Формат", "ТО", "ШТ всего/мес (ср.)", "ШТ 4.3 (ср.)", "искл.%", "Δ% FTE"]):
                put(tb.rows[0].cells[j], c, 9, True)
            for _, r in df.iterrows():
                cs = tb.add_row().cells
                put(cs[0], r["subfrmt"]); put(cs[1], f"{int(r['n_whs']):,}")
                put(cs[2], f"{r['sht_all']:,.0f}"); put(cs[3], f"{r['sht_43']:,.0f}")
                put(cs[4], f"{r['excl_pct']:.1f}%")
                bg, tx = cell_color(r["dpct"]); put(cs[5], _pct(r["dpct"]), 8, True, bg, tx)

    def add_qa(items):
        doc.add_paragraph("Комментарии по вопросам (касса 4.3)").runs[0].font.bold = True
        for q, a in items:
            p = doc.add_paragraph(); r = p.add_run("В: " + q); r.font.bold = True; r.font.color.rgb = red
            doc.add_paragraph("О: " + a)

    def add_intro(d):
        for k, v in [("Расчётный период", d["period"]), ("Выборка", d["sample"]), ("Критерии", d["criteria"])]:
            p = doc.add_paragraph(); p.add_run(k + ": ").bold = True; p.add_run(v)
        doc.add_paragraph("Exec summary").runs[0].font.bold = True
        for x in d["exec_summary"]:
            doc.add_paragraph(_strip(x), style="List Bullet")

    for kind, data in C:
        if kind == "h1": doc.add_heading(data, level=1)
        elif kind == "h2": doc.add_heading(data, level=2)
        elif kind == "p": doc.add_paragraph(_strip(data))
        elif kind == "ul":
            for x in data: doc.add_paragraph(_strip(x), style="List Bullet")
        elif kind == "note":
            p = doc.add_paragraph(); rn = p.add_run("⚠ " + data); rn.font.italic = True
            rn.font.color.rgb = RGBColor(0x8a, 0x6d, 0x00)
        elif kind == "code":
            p = doc.add_paragraph(); rn = p.add_run(data); rn.font.name = "Consolas"; rn.font.size = Pt(9)
        elif kind == "fig":
            if figs.get(data) is not None:
                doc.add_picture(BytesIO(png(data)), width=Inches(6.3))
        elif kind == "intro": add_intro(data)
        elif kind == "table_matrix": add_matrix()
        elif kind == "srez": add_srez(data[0], data[1])
        elif kind == "ops": add_ops(data)
        elif kind == "boxgrp": add_boxgrp(data)
        elif kind == "sanity": add_sanity(data)
        elif kind == "sht": add_sht(data)
        elif kind == "qa": add_qa(data)
        elif kind == "dl":
            for k, v in data:
                p = doc.add_paragraph(style="List Bullet"); r1 = p.add_run(k + " — "); r1.font.bold = True
                r1.font.color.rgb = red; p.add_run(v)

    doc.save(out)
    print(f"  ✓ {out.name}")


def _strip(s):
    for tag in ("<b>", "</b>", "<i>", "</i>"):
        s = s.replace(tag, "")
    return s


# ════════════════════════════ PPTX ════════════════════════════
def render_pptx(mx, figs, tables, out):
    from pptx import Presentation
    from pptx.util import Inches, Pt, Emu
    from pptx.dml.color import RGBColor
    from pptx.enum.text import PP_ALIGN
    prs = Presentation(); prs.slide_width = Inches(13.33); prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]
    RED = RGBColor(0xE5, 0x05, 0x1F)

    def title_box(slide, text, top=0.25):
        tb = slide.shapes.add_textbox(Inches(.5), Inches(top), Inches(12.3), Inches(.7))
        p = tb.text_frame.paragraphs[0]; p.text = text; p.font.size = Pt(22); p.font.bold = True
        p.font.color.rgb = RED

    def png(key):
        f = figs[key]; h = f.layout.height or 430
        return f.to_image(format="png", scale=2, width=1100, height=int(h))

    def fig_slide(key, title):
        if figs.get(key) is None:
            return
        s = prs.slides.add_slide(blank); title_box(s, title)
        from io import BytesIO as _B
        s.shapes.add_picture(_B(png(key)), Inches(.6), Inches(1.05), width=Inches(12.1))

    def table_slide(title, header, rows, colcolors=None):
        """rows: list[list[(text, bg_or_None, txt_or_None)]]. header: list[str]."""
        s = prs.slides.add_slide(blank); title_box(s, title)
        nrow, ncol = len(rows) + 1, len(header)
        gt = s.shapes.add_table(nrow, ncol, Inches(.4), Inches(1.05),
                                Inches(12.5), Inches(min(5.9, .34 * nrow + .3))).table
        for j, h in enumerate(header):
            c = gt.cell(0, j); c.text = h
            c.text_frame.paragraphs[0].font.size = Pt(10); c.text_frame.paragraphs[0].font.bold = True
        for i, row in enumerate(rows, 1):
            for j, cell in enumerate(row):
                text, bg, tx = cell
                c = gt.cell(i, j); c.text = str(text)
                pr = c.text_frame.paragraphs[0]; pr.font.size = Pt(9)
                if tx:
                    pr.font.color.rgb = RGBColor.from_string(tx.lstrip("#"))
                if bg and bg.lstrip("#").upper() != "FFFFFF":
                    c.fill.solid(); c.fill.fore_color.rgb = RGBColor.from_string(bg.lstrip("#"))

    def srez_rows(df, n):
        tags = df.attrs.get("tags", []); dim = df.attrs.get("dim", "")
        header = [DIM_LABEL.get(dim, dim), "ТО", "FTE до"]
        for t in tags:
            header += [f"{TAG_SHORT.get(t, t)} после", f"{TAG_SHORT.get(t, t)} Δ%"]
        rows = []
        for _, r in df.head(n).iterrows():
            row = [(r[dim], None, None), (f"{int(r['n_whs']):,}", None, None),
                   (_fte(r["fte_baseline"]), None, None)]
            for t in tags:
                row.append((_fte(r[f"after_{t}"]), None, None))
                bg, tx = cell_color(r[f"pct_{t}"]); row.append((_pct(r[f"pct_{t}"]), bg, tx))
            rows.append(row)
        return header, rows

    # ── Титул + вводные ──
    s = prs.slides.add_slide(blank)
    title_box(s, "КЧ · Релиз 2026Q2 — отчёт по эффектам", 2.4)
    intro = next((d for k, d in _build_content(mx, tables) if k == "intro"), None)
    if intro:
        tb = s.shapes.add_textbox(Inches(.6), Inches(3.5), Inches(12), Inches(3.2)); tf = tb.text_frame
        tf.word_wrap = True
        for k in ("period", "sample", "criteria"):
            p = tf.add_paragraph(); p.text = {"period": "Период", "sample": "Выборка", "criteria": "Критерии"}[k] + ": " + intro[k]
            p.font.size = Pt(13)

    mb = mx.attrs["mb"]
    fig_slide("summary", "Эффект доработок — Δ% к baseline (май)")
    fig_slide("operations", "1.а. Операции — Δ FTE ИТОГа (май)")
    for t, df in tables.get("ops", {}).items():
        names = {"1431": "шоу-боксы", "1475": "локальный приход", "1476": "prod_q с кассы",
                 "1733": "вскрытие коробов", "all": "ИТОГ"}
        header = ["Операция", "FTE до", "FTE после", "Δ FTE", "Δ%"]
        rows = []
        for _, r in df.head(MAX_ROWS["pptx"]).iterrows():
            bg, tx = cell_color(r["dfte"]); bg2, tx2 = cell_color(r["dpct"])
            rows.append([(r["op"], None, None), (_fte(r["fte_before"]), None, None),
                         (_fte(r["fte_after"]), None, None), (f"{r['dfte']:+,.0f}", bg, tx),
                         (_pct(r["dpct"]), bg2, tx2)])
        table_slide(f"1.а. Операции · {TAG_SHORT.get(t, t)} {names.get(t, t)}", header, rows)

    bg = tables.get("box_groups")
    if bg is not None and len(bg):
        rows = []
        for _, r in bg.head(MAX_ROWS["pptx"]).iterrows():
            c_bg, c_tx = cell_color(r["fte"])
            rows.append([(r.get("grp_name", ""), None, None), (f"{r['kor']:,.0f}", None, None),
                         (f"{r['fte']:+,.0f}", c_bg, c_tx), (f"{r['share']:.1f}%", None, None)])
        table_slide("1.а. 1733 · короба по группам товаров (ART_GRP_2_LVL_0)",
                    ["Группа товаров (2.0)", "Коробов", "Δ FTE", "доля"], rows)

    fig_slide("map", "1.б. География эффекта ИТОГа")
    h, rows = srez_rows(tables["regions"], MAX_ROWS["pptx"])
    table_slide("1.б. Регионы (топ по числу ТО)", h, rows)
    fig_slide("rto", "1.с. РТО — Δ% ИТОГа (шаг 1 млн)")
    h, rows = srez_rows(tables["rto"], MAX_ROWS["pptx"])
    table_slide("1.с. РТО (млн ₽/мес)", h, rows)
    fig_slide("format", "1.д. Форматы — Δ% ИТОГа")
    h, rows = srez_rows(tables["format"], MAX_ROWS["pptx"])
    table_slide("1.д. Форматы", h, rows)
    sht = tables.get("sht")
    if sht:
        o = sht["overall"]
        s = prs.slides.add_slide(blank); title_box(s, "2.б. ШТ на кассе (запрос М. Соловьёвой)")
        tx = s.shapes.add_textbox(Inches(.6), Inches(1.15), Inches(12), Inches(1.4)); tf = tx.text_frame
        tf.word_wrap = True
        tf.paragraphs[0].text = f"В среднем ~{o['avg_43']:,.0f} ШТ/мес на 1 ММ — товары на кассе за искл. алко/табака/весового (им 5 сек, остальному 4.3 сек)."
        tf.paragraphs[0].font.size = Pt(15)
        p2 = tf.add_paragraph(); p2.text = (f"Медиана {o['med_43']:,.0f} · всего на кассе ~{o['avg_all']:,.0f} ШТ/мес/ТО · "
                                            f"исключения {o['excl_pct']:.1f}% (алко {o['alco_pct']:.1f} · табак {o['tab_pct']:.1f} · весовой {o['ves_pct']:.1f}) · "
                                            f"по сети ~{o['total_43']/1e9:.2f} млрд ШТ/мес"); p2.font.size = Pt(12)
        df = sht.get("by_format")
        if df is not None and len(df):
            header = ["Формат", "ТО", "ШТ всего/мес", "ШТ 4.3", "искл.%", "Δ% FTE"]
            rows = []
            for _, r in df.iterrows():
                bg, tx2 = cell_color(r["dpct"])
                rows.append([(r["subfrmt"], None, None), (f"{int(r['n_whs']):,}", None, None),
                             (f"{r['sht_all']:,.0f}", None, None), (f"{r['sht_43']:,.0f}", None, None),
                             (f"{r['excl_pct']:.1f}%", None, None), (_pct(r["dpct"]), bg, tx2)])
            table_slide("2.б. ШТ на кассе · Формат", header, rows)
    fig_slide("kassa", "2.б. 4.3 — Δ% по форматам")
    fig_slide("kassa_rto", "2.б. 4.3 — Δ% по РТО")

    qa = next((d for k, d in _build_content(mx, tables) if k == "qa"), None)
    if qa:
        s = prs.slides.add_slide(blank); title_box(s, "2.б. Комментарии по вопросам (касса 4.3)")
        tx = s.shapes.add_textbox(Inches(.6), Inches(1.15), Inches(12.1), Inches(5.9)); tf = tx.text_frame
        tf.word_wrap = True
        for i, (q, a) in enumerate(qa):
            pq = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            pq.text = "В: " + q; pq.font.size = Pt(13); pq.font.bold = True; pq.font.color.rgb = RED
            pa = tf.add_paragraph(); pa.text = "О: " + a; pa.font.size = Pt(12)

    prs.save(out)
    print(f"  ✓ {out.name}")
