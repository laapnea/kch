# CHANGELOG — КЧ релиз №1 2026Q2

Хронология изменений в Калькуляторе численности (КЧ) Магнит ММ. Источник правок — комментарии в `scenarios/s7_all_combined/{drivers,algo}.sql` (поиск по `HRCORECB-NNNN`).

**Родительские тикеты-аудиты:**
- **HRCORECB-1707** — общий аудит методологии КЧ 2026Q2 (родительский), под которым висят 1431/1475/1476/1733.
- HRCORECB-1430 — предыдущий аудит, унаследованные правки.

---

## Финальный скрипт — `s7_all_combined`

Это **итоговый сценарий**, который пойдёт в прод. Содержит **4 методологических правки** + **1 архитектурный фикс**:

| Тикет | Правка | Где применена |
|---|---|---|
| **HRCORECB-1431** | шоу-боксы — `+ shb.art_id is null` в 7 *_sku | `drivers.sql` CTE prihods |
| **HRCORECB-1475** | локальный приход — `+ d.oprt_type_id <> 57` в 4 *_sku | `drivers.sql` CTE prihods |
| **HRCORECB-1476** | items только с обычных касс — `prod_q ← txns.standartkass_items` | `drivers.sql` витрина |
| **HRCORECB-1733** | вскрытие коробов — `+ 40 * X_kor` в 6 act_id + 6 полей `*_kor` | `drivers.sql` prihods + `algo.sql` |
| arch fix | sales_days_cnt fix — `* sales_days_cnt` в act 284–290 | `algo.sql` |

**Что НЕ включено:**
- **HRCORECB-1708** (скользящее окно 4 недели) — **исключено из ИТОГа**. Окно в финальном скрипте = baseline (`between month_id_first_day(add_months_id(current_month_id(),-1)) and date - 1`). Сама правка сохранена в `scenarios/s4_1708_window/` как отдельный эксперимент.
- **HRCORECB-1731** (wms-forecast) — отдельная фича прогноза, живёт в `s5a_1731_forecast`, не входит в основной ИТОГ.

---

## 📊 Финальные результаты прогона на `month_id = 202605`

| Сценарий | Σ FTE | Δ vs baseline | % | Заключение |
|---|---:|---:|---:|---|
| **baseline** (контроль) | **141 503** | 0 | 0.00% | — |
| 1431 — шоу-боксы (отдельно) | 136 128 | −5 375 | −3.80% | ↓ |
| 1475 — локальный приход (отдельно) | 139 072 | −2 430 | −1.72% | ↓ |
| 1476 — items с обычных касс (отдельно) | 132 867 | −8 635 | −6.10% | ↓ |
| **1733 — вскрытие коробов (отдельно)** | **177 269** | **+35 766** | **+25.28%** | ↑ |
| 1731 — wms-forecast (sanity) | 141 501 | −2 | ≈0% | placeholder |
| 🎯 **ИТОГ `s7_all_combined`** (1431+1475+1476+1733) | **163 240** | **+21 737** | **+15.36%** | ↑ |

**По 19 409 магазинам.** ИТОГ-эффект **+15.4%** = ~+21.7 тыс. FTE по сети.

Эффект ИТОГа доминируется правкой **1733** (вскрытие коробов, +35.8 тыс. FTE), частично компенсированной устранением двойного учёта 1431/1475/1476 (−16.4 тыс. FTE суммарно).

⚠ Эффекты **не складываются арифметически**: Δ(s7) ≠ Δ(s1)+Δ(s2)+Δ(s3)+Δ(s5) из-за нелинейных взаимодействий (1431/1475 уменьшают `*_sku` → меняют профиль `time_sec*X_sku + 40*X_kor` в 1733).

### Где правки **увеличили** FTE (Δ > 0)

- Магазины с большим объёмом приходов в коробах (1733 даёт большой `+40*X_kor`), у которых 1431/1475/1476 работают слабо (мало шоу-боксов и кассовых отличий).

### Где правки дали наибольшую **экономию** (Δ < 0)

- Крупные ММ+ и Супермаркеты с большим SRP_cnt и КСО, где 1431+1476 перекрывают +1733.

---

## 📐 Детали методологических правок

### HRCORECB-1431 — Шоу-боксы

**Что меняется:** SKU в шоу-боксах не учитываются отдельно. Товар в шоу-боксе — это одна "единица" выкладки/инвентаризации; раньше SKU-счёт ×1 завышал труд на их пересчёт (двойной учёт через `SRP_cnt` + общие `*_sku`).

**Где:** `drivers.sql`, CTE `prihods`, **7 счётчиков `*_sku`** — `alco_sku, moroz_sku, frov_sku, tobaco_sku, local_sku, skoroport_sku, rest_assort_sku`.

```sql
,sum(case
        when 1=1
            and b.art_grp_lvl_0_id in (1173, 17034, 323)
            and shb.art_id is null              -- ← HRCORECB-1431
            and d.oprt_type_id <> 57            -- ← HRCORECB-1475 (parallel)
        then 1
        else 0
    end
) as alco_sku
```

**Эффект (изолированно):** Δ FTE = **−5 375 FTE (−3.80%)** на сеть.

---

### HRCORECB-1475 — Локальный приход

**Что меняется:** SKU локального прихода (от местного поставщика) не учитываются в общих счётчиках. Local-приход не проходит через РЦ и не создаёт стандартного труда на приёмку/выкладку SKU. У `local_sku` он и так учтён отдельно.

**Где:** `drivers.sql`, CTE `prihods`, **4 счётчика `*_sku`** — `alco_sku, moroz_sku, frov_sku, tobaco_sku`. (`local_sku` и `skoroport_sku` НЕ трогаются — это специфика local/охлажденки. `rest_assort_sku` уже имел этот фильтр в baseline.)

**Эффект (изолированно):** Δ FTE = **−2 430 FTE (−1.72%)** на сеть.

---

### HRCORECB-1476 — Items только с обычных касс

**Что меняется:** Поле `prod_q` (множитель `act_id = 278` "проведение продажи") берётся не из `v_sale_rest_day` (все `sale_qnty`), а из нового агрегата `txns.standartkass_items` — это `sale_qnty` только с чеков типа `SALE/UL_SALE/UR_SALE/CERT_SALE` (`pos_txn_type_id in (1, 13, 15, 10)`) на **обычных кассах** (`cashbox_type_id = 0`). КСО, льготы, возвраты исключены.

**Где:**
1. `prepare_dicts.sql` → `kch_dict_txns`: добавлено поле `standartkass_items`.
2. `drivers.sql`, финальная витрина:
   ```sql
   ,txns.standartkass_items as prod_q -- HRCORECB-1476
   ```
3. `algo.sql` (act_id = 278): не меняется, но множитель теперь честнее.

**Эффект (изолированно):** Δ FTE = **−8 635 FTE (−6.10%)** на сеть.

---

### HRCORECB-1733 — Вскрытие коробов

**Что меняется:** Труд на 6 операций `'Вскрытие упаковки, выкладка'` (`act_id` 213/239/252/257/281/293) теперь учитывает физический акт **вскрытия каждого короба**, а не только выкладку SKU.

Старая формула считала только `time_sec × X_sku` — это означает что N SKU → N актов труда, независимо от количества коробов.

Новая формула — **аддитивная**: труд = выкладка SKU + вскрытие коробов.

```sql
-- БЫЛО:
when b.act_id in (212, 213, 214, 215) then b.time_sec * a.alco_sku
-- СТАЛО:
when b.act_id in (212, 214, 215) then b.time_sec * a.alco_sku
when b.act_id = 213           then b.time_sec * a.alco_sku + 40 * a.alco_kor -- HRCORECB-1733
```

где **`40` = TIME_SEC_BOX** (proxy из act_id 300/301 — труд на шоу-бокс; ждём точное значение от методолога).

**Где (drivers.sql, CTE prihods):** добавлены 6 полей `*_kor` — **факт коробов из `v_incomes`** по образцу `bananas_kor` и `srp_cnt`:

```sql
,sum(case
        when b.art_grp_lvl_0_id in (1173, 17034, 323)
        then a.qnty / nullifzero(case
                when b.min_qnty = 1 then 1
                when b.min_qnty = 2 then b.rel_2
                when b.min_qnty = 3 then b.rel_3
                when b.min_qnty = 4 then b.rel_4
                when b.min_qnty = 5 then b.rel_5
            end)
        else 0
    end
) as alco_kor -- HRCORECB-1733
```

Аналогично для `moroz_kor, frov_kor, local_kor, skoroport_kor, rest_assort_kor`.

В финальной витрине `kch_data_d_baseline` поля проводятся через `coalesce(X_kor, sum(X_kor) over (partition by whs_id) * pred_ob)` (как все остальные `_kor`/`_qnty`).

**Где (algo.sql):** 6 case-веток `act_id`:

| act_id | Категория | Формула |
|---|---|---|
| 213 | alco | `time_sec*alco_sku + 40*alco_kor` |
| 239 | frov | `time_sec*frov_sku + 40*frov_kor` |
| 252 | local | `time_sec*local_sku + 40*local_kor` |
| 257 | moroz | `time_sec*moroz_sku + 40*moroz_kor` |
| 281 | rest_assort | `time_sec*rest_assort_sku + 40*rest_assort_kor` |
| 293 | skoroport | `time_sec*skoroport_sku + 40*skoroport_kor` |

**Эффект (изолированно):** Δ FTE = **+35 766 FTE (+25.28%)** на сеть. Единственная правка которая **увеличивает** FTE (т.к. вводит новый труд).

#### История правки 1733

- **v1 (черновая):** `time_sec*X_sku + 40*X_kor` (аддитивная) — первая реализация.
- **v2 (ошибочная):** `time_sec*X_sku * coalesce(nullifzero(X_kor),1)` (мультипликативная) — попросили "умножать вместо плюса". Дала ΣFTE = 224 млн = ×1590 от baseline. Причина: X_kor (общее число коробов) и X_sku (общее число SKU) — независимые величины, их произведение НЕ равно числу физических актов вскрытия.
- **v3 (финал, текущая):** возврат к аддитивной — физически правильно: `t_box × N_боксов + t_sku × N_SKU`.

---

## 🚫 Что было раньше и УБРАНО из финального скрипта

### HRCORECB-1708 — Скользящее окно (УБРАНО)

В предыдущей версии ИТОГа было включено **скользящее окно 4 недели (28 дней)**. **В финальном скрипте оно ВЫКЛЮЧЕНО** — окно вернулось к календарному предыдущему месяцу (как в baseline):

```sql
-- В финальном s7_all_combined окно как в baseline:
where ... and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
          and a.day_id <= date - 1
```

**Почему убрано:**
- Ждём ответы методолога по нескольким открытым вопросам (привязка к weekday, обработка прогнозных CTE, физическая интерпретация уменьшения окна на ~49%).
- Эффект 1708 был доминирующим (≈ −74 тыс. FTE при включении в ИТОГ), что переводило знак ИТОГа из +15% в −37%. Необходимо отдельное методологическое решение.

Правка не удалена из репозитория — она живёт в **отдельных сценариях**:
- `scenarios/s4_1708_window/` — рабочая логика (4 недели от прошлого воскресенья).
- `scenarios/s4b_1708_sanity/` + `scenarios/s0b_baseline_sanity/` — парная sanity-проверка на фикс. апреле (Δ ≈ 0, подтверждено).

### HRCORECB-1731 — WMS-forecast (отложено)

Прогноз коробов из `PRD_VD_DM.V_LONG_FORECAST_BOX_WEEK`. **В финальном скрипте НЕ используется** — это отдельная фича на будущее, которая может заменить факт `*_kor` на прогнозный `*_kor_frcst` от wms-логистов.

Сейчас живёт в `scenarios/s5a_1731_forecast/` как placeholder (data собрана, в algo не активирована → Δ ≈ 0).

---

## 🏗 Архитектурные правки (не методология)

### Pre-saved справочники (external_dicts)

17 справочников `store42.kch_dict_*` собираются **1 раз в сутки** в `prepare_dicts.sql`:
- whs, whs_days, shb, oborud, indic, indic_forecast, sku_in_rest, **txns** (с новым `standartkass_items`), utilppsmd,
- ecom_q, ecom_q1, sbp, correction, bananas, prih_am, cenniks, prih_obor.

Сценарии не пересчитывают эти агрегаты — JOIN'ят готовые dict-таблицы.

### Monthly aggregation (×30 строк)

Все источники сжаты с уровня (магазин × день) до уровня (магазин × месяц):
`day_id := MONTH_ID_FIRST_DAY(TO_MONTH_ID(day_id))`. Семантика сохранена через множитель `sales_days_cnt` в algo.

### Chunked INSERT (×1/16 спул)

Тяжёлые CTE (`tmp_prihods_baseline`) разбиты на 16 INSERT по `mod(whs_id, 16) = N`. Каждый INSERT обрабатывает 1/16 магазинов → спул ×1/16. Маркер `-- NOTE: chunking: prihods chunk N/16`.

### sales_days_cnt fix (act 284–290)

В monthly-режиме 7 act_id (`284–290` — `open/close shift`) теряли множитель числа рабочих дней (потому что эти акты per-shift, не per-SKU). Добавлено `* sales_days_cnt` в `algo.sql`. Эффект: +~3.9 ч/магазин-месяц.

### Retry на throttle / abort (TDWM-watchdog защита)

`prepare_dicts.py` и `run_all.py` имеют retry × 3 с паузой 30с на:
- **Error 3153** — TDWM throttle (Insufficient resources)
- **Error 3134** — ABORT SESSION command (ночной maintenance)

---

## 🧪 Cross-review

`validate.py` — программная L1-проверка соответствия SQL-кода тикетам:
- Каждая из 4 правок (1431/1475/1476/1733) проверяется паттернами через `_norm()` — формат-агностично.
- `sales_day_cnt` fix применён к `algo.sql` (×7 act_id).
- Cross-check 42 драйверов из `chrono_1.parquet`: каждый используется в drivers/algo.

---

## 📈 Артефакты прогона

### `release_effects.xlsx` (через `effects.py`)

- `summary` — сводка по сценариям (Σ FTE, Δ, Δ%)
- `by_store_wide` — все 19 409 магазинов × все FTE-колонки + атрибуты (name, subfrmt, region, branch)
- `by_branch` / `by_region` / `by_format` — разрезы по агрегатам
- `top_growth_<tag>` / `top_drop_<tag>` — топ-20 рост/падение FTE

### `viz/*.png` (через `viz_effects.py`)

- `waterfall_total.png` — каскад baseline → +1431 → +1475 → +1476 → +1733 → ИТОГ
- `delta_by_scenario.png`, `fte_lines_by_store.png`, `fte_decile.png`,
- `delta_by_region.png`, `delta_by_format.png`, `distribution_per_store.png`,
- `top_growth_stores.png`, `top_drop_stores.png`,
- `scatter_baseline_vs_delta.png`, `region_winners_losers.png`.

---

## ⚠ Известные ограничения

1. **`TIME_SEC_BOX = 40` — proxy** (из act_id 300/301 шоу-боксов). Точное значение ждёт хронометраж методолога на операцию `вскрытие_короба`.
2. **1733 база — факт V_INCOMES.** Если у магазина не было приходов в категории за окно — `X_kor = NULL → +0 ко 2-му слагаемому` (только 1-е, `time_sec*X_sku`). Это пессимистично: предполагаем 0 коробов, а в реале хотя бы 1 был.
3. **`minpart`** берётся из `v_art_ext.min_qnty + rel_2..5` (4 шаблона). Если у товара `min_qnty` не в 1..5 — `minpart = NULL → kor = 0`.
4. **`prod_q` 1476** = только обычные кассы (КСО исключён). Если методолог хочет учесть КСО — сменить `cashbox_type_id` в `kch_dict_txns`.
5. **`online_txn` / `online_txn_with_change`** (act 262–270) отфильтрованы в WHERE algo — это методологический выбор baseline.

---

## 📁 Состав релиза

```
kch_release_2026q2/
├── README.md             ← Quick start
├── methodology.md        ← Методология (для методолога/аналитиков)
├── RUNBOOK.md            ← Операционка (команды, ошибки)
├── CHANGELOG.md          ← Этот файл
├── pyproject.toml        ← Зависимости
│
├── prepare_dicts.sql     ← DDL: 17 справочников
├── prepare_dicts.py      ← Python-обёртка: SQL → Teradata → parquet
├── run_all.py            ← E2E orchestrator (все сценарии + effects + viz)
├── run_one.py            ← 🆕 Простой раннер: один drivers.sql + algo.sql → DataFrame
├── effects.py            ← parquets → release_effects.xlsx
├── viz_effects.py        ← parquets → 11 PNG
├── validate.py           ← L1 cross-review
├── check_sessions.py     ← Teradata utility
│
├── data/                 ← parquet'ы (dict + результаты)
├── viz/                  ← PNG-чарты
├── scenarios/
│   ├── s0_baseline/                {drivers.sql, algo.sql}  ← контрольная точка
│   ├── s1_1431_showbox/            {drivers.sql, algo.sql}
│   ├── s2_1475_local/              {drivers.sql, algo.sql}
│   ├── s3_1476_items/              {drivers.sql, algo.sql}
│   ├── s4_1708_window/             {drivers.sql, algo.sql}  ← опционально, НЕ в ИТОГе
│   ├── s4b_1708_sanity/            {drivers.sql, algo.sql}  ← sanity-пара
│   ├── s0b_baseline_sanity/        {drivers.sql, algo.sql}  ← sanity-пара
│   ├── s5_1733_box/                {drivers.sql, algo.sql}
│   ├── s5a_1731_forecast/          {drivers.sql, algo.sql}  ← placeholder
│   └── s7_all_combined/            {drivers.sql, algo.sql}  ← 🎯 ФИНАЛ
│
└── release_effects.xlsx  ← итоговая выгрузка
```

---

## 🔗 Ссылки на тикеты

- **HRCORECB-1707** (родительский аудит): https://jira.magnit.ru/browse/HRCORECB-1707
- HRCORECB-1431: https://jira.magnit.ru/browse/HRCORECB-1431
- HRCORECB-1475: https://jira.magnit.ru/browse/HRCORECB-1475
- HRCORECB-1476: https://jira.magnit.ru/browse/HRCORECB-1476
- HRCORECB-1708 (опционально, не в ИТОГе): https://jira.magnit.ru/browse/HRCORECB-1708
- HRCORECB-1731 (отложено): https://jira.magnit.ru/browse/HRCORECB-1731
- HRCORECB-1733: https://jira.magnit.ru/browse/HRCORECB-1733
