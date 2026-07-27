"""Единая тёплая палитра отчёта КЧ (беж/песок → красный Магнит → тёмный).
Импортируется и в графики (build_full_report), и в вёрстку (build_report_render),
чтобы оформление было сквозным."""

# акценты
BRAND    = "#E5051F"   # Магнит красный — главный акцент (рост / май)
BRAND_D  = "#B0000E"   # тёмно-красный (верх диверг-шкалы, hover)
INK      = "#2A2622"   # тёплый тёмный текст

# тёплые нейтрали
CREAM    = "#FBF7F0"   # фон страницы
PANEL    = "#FFFFFF"   # карточки
BEIGE    = "#E2D2B0"   # бежевый — апрель / нейтраль
SAND     = "#D8C49A"   # песочный
OCHRE    = "#C8A24B"   # охра — выделение/санити
TAUPE    = "#8C7A5B"   # читаемый тёплый для «снижение» в тексте/таблице
LINE     = "#ECE3D3"   # тёплые границы/разделители
NOTE_BG  = "#FBF1DE"   # плашка-заметка фон
NOTE_BAR = "#C8A24B"   # плашка-заметка полоса
TOT_BG   = "#FBEFE9"   # строка ИТОГ фон

# роли
APR = BEIGE            # апрель — беж
MAY = BRAND           # май — красный
POS = BRAND           # рост FTE (внимание)
NEG = TAUPE           # снижение FTE (тёплый, читаемый)
DIVERGE = [[0.0, BEIGE], [0.5, "#F6ECDD"], [1.0, BRAND_D]]   # карта/тепловые
PLOT_FONT = dict(family="Verdana, Geneva, sans-serif", color=INK, size=13)

# ─── Прокрас ячеек срез-таблиц (ПО ЗНАКУ Δ, СПОКОЙНЫЙ) ────────────────────────
# Ревью: яркий зелёный/алый — overdramatic. Перешли на сдержанную схему 1733:
# рост (Δ>0) — приглушённый красный Магнит, снижение (Δ<0) — тёплый нейтральный
# (тауп). Без зелёного, фон очень бледный. Семантика та же — по ЗНАКУ.
POS_BG  = "#FBF0ED"    # бледно-красный фон (рост FTE)
POS_TXT = BRAND_D      # приглушённый красный текст
NEG_BG  = "#F4F0E8"    # тёплый бледный фон (снижение FTE)
NEG_TXT = TAUPE        # тёплый нейтральный текст
NEUTRAL_BG  = "#FFFFFF"
NEUTRAL_TXT = INK
# алиасы для обратной совместимости импортов
GREEN_BG, GREEN_TXT, RED_BG, RED_TXT = POS_BG, POS_TXT, NEG_BG, NEG_TXT


def cell_color(delta):
    """(bg, txt) по знаку Δ: + → бледно-красный, − → тёплый нейтральный, 0/NaN → нейтраль."""
    try:
        d = float(delta)
    except (TypeError, ValueError):
        return NEUTRAL_BG, NEUTRAL_TXT
    if d != d:                      # NaN
        return NEUTRAL_BG, NEUTRAL_TXT
    if d > 0:
        return POS_BG, POS_TXT
    if d < 0:
        return NEG_BG, NEG_TXT
    return NEUTRAL_BG, NEUTRAL_TXT
