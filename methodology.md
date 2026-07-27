# Методология КЧ 2026Q2

## Цель

5 методологических правок Калькулятора численности (КЧ) ММ по результатам аудита (HRCORECB-1430 / HRCORECB-1707) + 1 архитектурный фикс (sales_day_cnt в monthly). Эффект замеряется на дельте FTE по магазинам сети.

**Релиз содержит 8 сценариев**: baseline + 5 правок методологии (отдельно) + 1 wms-фича (отдельно) + кумулятивный ИТОГ.

## 8 сценариев

| # | Папка | Тикет(ы) | Что меняется | Ожидаемый Δ FTE |
|---|---|---|---|---|
| 0 | `s0_baseline` | — | контрольная точка, без правок | **= 0** (Δ относительно себя) |
| 0b | `s0b_baseline_sanity` | — (служебный) | копия baseline с фикс. окном `date '2026-04-01' .. '2026-04-30'`. Используется ТОЛЬКО в паре с `s4b_1708_sanity` для sanity-проверки HRCORECB-1708 | Δ vs s4b ≈ 0 |
| 1 | `s1_1431_showbox` | HRCORECB-1431 | `+ shb.art_id is null` в 7 *_sku (CTE prihods) | < 0 (меньше SKU → меньше труд) |
| 2 | `s2_1475_local` | HRCORECB-1475 | `+ d.oprt_type_id <> 57` в 4 *_sku | < 0 |
| 3 | `s3_1476_items` | HRCORECB-1476 | `prod_q ← txns.standartkass_items` (чеки SALE на обычных кассах) | ≠ 0 (направление зависит от баланса) |
| 4 | `s4_1708_window` | HRCORECB-1708 | окно сбора — **4 последние полные недели (28 дней)** от прошлого воскресенья (целое число каждого weekday — важно для недельных циклов процессов магазина) | ≈ 0 на стабильной неделе, ± при сезонности |
| 4b | `s4b_1708_sanity` | HRCORECB-1708 (sanity) | парная к s4 sanity-проверка: фикс. окно `date '2026-04-01' .. date '2026-04-30'` — совпадает с тем, что видит baseline → подмена интервала не должна давать побочных эффектов | Δ FTE ≈ 0 vs baseline (если не 0 — баг в подмене окна) |
| 5 | `s5_1733_box` | HRCORECB-1733 | **факт** *_kor из v_incomes (`qnty / minpart`) + algo `*coalesce(nullifzero(X_kor),1)` в 6 act_id | > 0 (новый труд × коробá) |
| 5a | `s5a_1731_forecast` | HRCORECB-1731 | wms-forecast (box_forecast) — **отдельная** фича на будущее, в algo НЕ используется | ≈ 0 (sanity-check, плэйсхолдер) |
| 7 | `s7_all_combined` | 🎯 ИТОГ | 1431 + 1475 + 1476 + 1733 (БЕЗ 1708 — ждём ответы методолога, БЕЗ 1731 — отдельная фича) | кумулятивный, ≠ Σ(одиночек) |

## Детали правок

### HRCORECB-1431 — шоу-боксы (s1)

В baseline SKU в шоу-боксах учитывались дважды:
- через `SRP_cnt × time_sec` (act 300/301 — отдельный драйвер шоу-боксов)
- через `*_sku × time_sec` (общий драйвер выкладки SKU)

**Фикс:** добавлен фильтр `and shb.art_id is null` в 7 общих *_sku в CTE `prihods`:
`alco_sku, moroz_sku, frov_sku, tobaco_sku, local_sku, skoroport_sku, rest_assort_sku`.

`shb` — справочник товаров в шоу-боксах из `prd_vd_dm.v_art_facet` (mdm_attr_id=52162).

### HRCORECB-1475 — локальные поставщики (s2)

SKU локальных приходов (от местного поставщика, `oprt_type_id=57`) учитывались и в специальном `local_sku`, и в общих *_sku.

**Фикс:** добавлен фильтр `and d.oprt_type_id <> 57` в 4 общих *_sku:
`alco_sku, moroz_sku, frov_sku, tobaco_sku`.

`local_sku` и `skoroport_sku` — НЕ трогаются (специфика local/охлажденка). `rest_assort_sku` — уже имел `<>57` в baseline.

### HRCORECB-1476 — продажи только по обычным кассам (s3)

`prod_q` (драйвер act 278 «проведение продажи») в baseline собирался из `v_sale_rest_day.sale_qnty` — это **все** штуки, включая КСО, льготы, возвраты.

**Фикс:** новое поле `standartkass_items` в CTE `txns` из `v_pos_txn` (только `cashbox_type_id=0` + `pos_txn_type_id in (1,13,15,10)`). В витрине `prod_q := txns.standartkass_items` — только "честные" продажи SALE на обычных кассах.

### HRCORECB-1708 — окно сбора (s4 + s4b)

Календарная привязка `between MONTH_ID_FIRST_DAY(ADD_MONTHS_ID(current_month_id(),-1)) and date-1` даёт "ступеньку" 1-го числа: на расчёт 5 мая берётся весь апрель (15-дневный lag).

**Рабочая логика (s4_1708_window):** 4 последние **полные** недели = 28 дней от прошлого воскресенья. Целые недели важны — многие процессы (приходы / чеки / open-close-shift) имеют недельный цикл, поэтому окно должно содержать **одинаковое число каждого weekday** для корректного усреднения (4 пн + 4 вт + ... + 4 вс).

```sql
-- 4 полные недели от прошлого воскресенья назад
where ... and a.day_id between (current_date - ((current_date - date '0001-01-01') mod 7) - 28)
                           and (current_date - ((current_date - date '0001-01-01') mod 7) - 1)
```

Где `((current_date - date '0001-01-01') mod 7) = 0..6` — ISO-день недели (0=пн..6=вс; `0001-01-01 = понедельник`). Окно глобально применено во всех 17 data-CTE drivers (indic, sku_in_rest, utilppsmd, txns, ecom_q, ecom_q1, prihods × все chunks, sbp, correction, bananas, prih_am, cenniks_1, cenniks_2, prih_obor, indic_forecast).

#### Парная sanity-проверка — `(s0b_baseline_sanity, s4b_1708_sanity)`

Чтобы отделить «эффект самой подмены окна» от «эффект сдвинутого календарного интервала», заведена **пара служебных сценариев** с одним и тем же фиксированным окном:

```sql
where ... and a.day_id between date '2026-04-01' and date '2026-04-30'
```

- **`s0b_baseline_sanity`** — клон baseline (без правок 1431/1475/1476/1733), но окно заменено на фикс. апрель 2026.
- **`s4b_1708_sanity`** — клон `s4_1708_window` (только 1708-замена окна), окно тоже фикс. апрель 2026.

Обычный `s0_baseline` на дату расчёта 26 мая берёт `between month_id_first_day(add_months_id(current_month_id(),-1)) and date - 1` = **2026-04-01..2026-05-25** (55 дней — апрель + май до вчера), что **не совпадает** с любым фиксированным апрелем. Поэтому простое сравнение `s4b vs s0_baseline` было бы не sanity, а просто сравнение разных окон. Именно для устранения этого артефакта и нужен `s0b_baseline_sanity`.

**Ожидание:** `Δ FTE(s4b − s0b) ≈ 0`. Окна литерально совпадают, отличается только способ записи (`date '2026-04-01'..` vs `date '2026-04-01'..`). Если Δ ≠ 0 — это сигнал к диагностике: баг подмены окна или разная композиция CTE между s4 и s0.

В дефолтном `run_all.py` ни один из этих сценариев **не считается**. Запуск:
```
python3 run_all.py --only s0b_baseline_sanity s4b_1708_sanity
```

### HRCORECB-1733 — вскрытие коробов (s5)

В операциях `'Вскрытие упаковки, выкладка'` (act 213/239/252/257/281/293) baseline считает труд только как `time_sec × X_sku` — будто SKU вскрывается единожды независимо от числа коробов.

**Фикс data (CTE `prihods`):** добавлены 6 полей `*_kor` — **факт коробов из v_incomes** по образцу `bananas_kor` и `srp_cnt`:

```sql
,sum(case when art_grp_lvl_0_id in (1173, 17034, 323)
          then qnty / nullifzero(case
              when b.min_qnty = 1 then 1
              when b.min_qnty = 2 then b.rel_2
              when b.min_qnty = 3 then b.rel_3
              when b.min_qnty = 4 then b.rel_4
              when b.min_qnty = 5 then b.rel_5
          end)
          else 0 end) as alco_kor
```

Аналогично — `moroz_kor`, `frov_kor`, `local_kor`, `skoroport_kor`, `rest_assort_kor`. Источник — **тот же** `v_incomes` что и для *_sku/*_qnty.

В финальном SELECT `retro_test45_d` поля проводятся через `coalesce(X_kor, sum(X_kor) over (partition by whs_id) * pred_ob)` (как все остальные _kor/_qnty).

**Фикс algo (6 case-веток act_id):**

```sql
when act_id = 213 then time_sec * alco_sku        * coalesce(nullifzero(alco_kor),1)
when act_id = 239 then time_sec * frov_sku        * coalesce(nullifzero(frov_kor),1)
when act_id = 252 then time_sec * local_sku       * coalesce(nullifzero(local_kor),1)
when act_id = 257 then time_sec * moroz_sku       * coalesce(nullifzero(moroz_kor),1)
when act_id = 281 then time_sec * rest_assort_sku * coalesce(nullifzero(rest_assort_kor),1)
when act_id = 293 then time_sec * skoroport_sku   * coalesce(nullifzero(skoroport_kor),1)
```

Защита `coalesce(nullifzero(X_kor),1)`: если коробов нет (NULL/0) → ×1 (fallback на baseline behavior).

### HRCORECB-1731 — wms-forecast (s5a)

**Отдельная фича**, не связана с 1733. Идея: в будущем заменить факт `*_kor` на прогнозные коробá от wms-логистов (`box_forecast` из `V_LONG_FORECAST_BOX_WEEK` с аллокацией weekly → daily / branch-format → магазин).

Сейчас s5a — **placeholder** без активной правки (drivers ≡ baseline). Когда wms подтвердит готовность прогноза — сюда добавится CTE `box_forecast` и 6 полей `*_kor_frcst` (с суффиксом `_frcst` чтобы не путать с фактом из 1733).

В algo `*_kor_frcst` НЕ используются — это sanity-check (data собрана но не активна → Δ FTE ≈ 0).

## Архитектура реализации

### External dicts (1×/день)

`prepare_dicts.sql` собирает 17 `store42.kch_dict_*` справочников из тяжёлых источников (V_INCOMES, V_OPRT_ART_AGG, V_POS_TXN, etc.). Сценарии **читают готовые dict-таблицы** через JOIN — нет повторного агрегирования.

### Monthly aggregation

Все источники сжаты до уровня (магазин × месяц): `day_id := month_id_first_day(to_month_id(day_id))`. Это **×30 меньше строк** без потери семантики (act-формулы используют `sales_days_cnt` множитель).

### Chunked INSERT

Тяжёлые CTE (`tmp_prihods_<tag>`, `tmp_fact_inc_for_alloc_<tag>`) разбиты на 16 INSERT по `mod(whs_id, 16) = N`. Каждый INSERT обрабатывает 1/16 магазинов → спул ×1/16. Параллельность через ThreadPoolExecutor (workers=2 безопасно, =3 максимум для TDWM-лимита).

### Volatile intermediate split

`retro_test45_days_v1` (15 LEFT JOIN) → `retro_test45_days_v` (+ forecast) → `retro_test45_d_<tag>` (windowed COALESCE). Обходит TDWM Error 3156 (AMP CPU/IO Skew) и ON COMMIT issue с permanent tables.

### sales_day_cnt fix

В monthly-режиме 7 act'ов (284-290 — `Open/close shift`) теряли множитель числа рабочих дней. Добавлено `* sales_days_cnt` в algo. Эффект: +~3.9 ч/магазин-месяц по этим act'ам.

### Retry на throttle/abort

`prepare_dicts.py` и `run_all.py` имеют retry × 3 с паузой 30с на:
- Error 3153 (TDWM throttle)
- Error 3134 (TDWM ABORT SESSION)

С переподключением сессии при каждом retry.

## Sanity checks (после прогона)

| Проверка | Ожидание |
|---|---|
| s5a_1731_forecast Δ ≈ 0 | data собрана но в algo не использована → fte не меняется |
| Δ(s4b_1708_sanity − s0b_baseline_sanity) ≈ 0 | парная sanity: оба фикс. апрель → подмена окна без эффекта |
| s4_1708 Δ зависит от сезонности | rolling 4 нед (28 дн) vs календарный месяц |
| s1_1431 Δ ≠ 0 только у магазинов с `SRP_cnt > 0` | где есть шоу-боксы |
| s2_1475 Δ ≠ 0 только у `local_qnty > 0` | где есть локальные поставщики |
| s3_1476 Δ ≠ 0 только у `KSO_sale > 0` | где есть КСО |
| s5 Δ > 0 пропорционально приходам в коробах | новый труд = факт *_kor |
| Δ(s7) ≠ Δ(s1) + Δ(s2) + Δ(s3) + Δ(s4) + Δ(s5) | нелинейные взаимодействия |

**Программная проверка:** `python3 validate.py` (L1 cross-review, 116 проверок).

## Результаты

См. `release_effects.xlsx`:
- `summary` — сводка по 8 сценариям (Σ FTE, Δ, Δ%)
- `by_store_wide` — все колонки в одной таблице
- `by_branch` / `by_region` / `by_format` — разрезы
- `by_store_<tag>` — Lean-формат per scenario (топ-20 рост/падение)

PNG-чарты в `viz/`:
- `waterfall_total.png` — каскад baseline → каждая правка → ТОТАЛ
- `delta_by_scenario.png` — Δ FTE по сценариям
- `fte_lines_by_store.png` — профиль FTE по магазинам (для бизнеса)
- `fte_decile.png` — эффект по децилям магазинов
- `delta_by_region.png` — heatmap region × scenario
- `delta_by_format.png` — barplot subfrmt × scenario
- `distribution_per_store.png` — histogram Δ FTE на магазин

## Ограничения

1. **1733 база — факт приходов из V_INCOMES**. Если у магазина за период не было приходов в категории — `X_kor = NULL → ×1` (fallback). Это пессимистично (считаем что вскрыли минимум 1 короб).
2. **`minpart`** берётся из `v_art_ext.min_qnty` + `rel_2..5` (один из 4 шаблонов). Если у товара `min_qnty` не в диапазоне 1..5 — `minpart = NULL → kor = NULL → 0` (вклад в сумму нулевой).
3. **1731 (wms-forecast)** — пока **placeholder без активной правки**. Включить когда wms подтвердит готовность данных в проде.
4. **`online_txn` / `online_txn_with_change`** (act 262-270) отфильтрованы в WHERE algo — методологический выбор baseline.
5. **`prod_q` правка 1476** — `txns.standartkass_items` — только обычные кассы (КСО исключён). Если методолог хочет учесть КСО — сменить `cashbox_type_id` в CTE `txns`.

## Изменения от первого черновика

См. `CHANGELOG.md`.
