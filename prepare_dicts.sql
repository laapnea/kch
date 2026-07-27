-- ============================================================================
-- prepare_dicts.sql  —  справочники КЧ (общие для всех 8 сценариев)
-- ============================================================================
-- Назначение: один раз в сутки собрать 17 справочников `store42.kch_dict_*`
-- из тяжёлых источников (V_INCOMES, V_OPRT_ART_AGG, V_POS_TXN и др.).
-- Сценарии read-only JOIN'ят готовые dict-таблицы — без повторного агрегата.
--
-- 17 справочников:
--   kch_dict_whs            — активные магазины формата ММ
--   kch_dict_whs_days       — каркас whs × day_id ([-1, +1] месяц)
--   kch_dict_shb            — справочник шоу-боксов (для 1431-фильтра)
--   kch_dict_oborud         — оборудование (КСО, стеллажи, бонеты, ...)
--   kch_dict_indic          — opsum + txn_cnt из V_INDICATORS_DAY
--   kch_dict_indic_forecast — прогноз opsum + tnx_qnty + ecom
--   kch_dict_sku_in_rest    — SKU на остатках + prod_*_q
--   kch_dict_utilppsmd      — операции списания (УтильМД, УтильППС)
--   kch_dict_txns           — типы чеков (включая standartkass_items для 1476)
--   kch_dict_ecom_q         — ecom чеки + qnty
--   kch_dict_ecom_q1        — ecom SKU + weight
--   kch_dict_sbp            — чеки с СБП
--   kch_dict_correction     — чеки с корректировками
--   kch_dict_bananas        — приходы бананов в коробах
--   kch_dict_prih_am        — кол-во машин в приёмке
--   kch_dict_cenniks        — печать ценников (manual + auto)
--   kch_dict_prih_obor      — приходы тележек/поддонов/термобоксов
--
-- Окно сбора: календарный предыдущий месяц
--     between MONTH_ID_FIRST_DAY(ADD_MONTHS_ID(current_month_id(),-1)) and month_id_last_day(add_months_id(current_month_id(), -1))
-- Этот baseline-окно. Тикетная правка HRCORECB-1708 живёт ТОЛЬКО в
-- scenarios/s4_1708_window и s7_all_combined — здесь окно baseline.
--
-- Архитектурные трансформы:
--   1. monthly aggregation: day_id := MONTH_ID_FIRST_DAY(TO_MONTH_ID(day_id))
--      — данные сжаты ×30 (агрегаты по месяцу).
--   2. external_dicts: результат остаётся в Teradata permanent-таблицах
--      store42.kch_dict_*, сценарии JOIN'ят их без пересчёта.
--
-- Тикетные правки 1431/1475/1476/1733 НЕ применены здесь — нейтральная база.
--
-- Запуск:
--   python3 prepare_dicts.py                  # один заход: SQL + выгрузка
--   python3 prepare_dicts.py --skip-sql       # только выгрузка
--   python3 prepare_dicts.py --refresh-refs   # + перезаписать chrono_1/v_whs_attrs
--
-- Время прогона: ~15-25 минут на TDWM с 2 свободными слотами.
-- ============================================================================

set query_band = 'QUERY_TYPE=ANALYTIC;' update for session;

-- ============================================================================
-- PHASE 0: DROP старых dict-ов (Error 3807 «не существует» игнорируется в runner-е)
-- ============================================================================
drop table store42.kch_dict_whs;
drop table store42.kch_dict_whs_days;
drop table store42.kch_dict_shb;
drop table store42.kch_dict_oborud;
drop table store42.kch_dict_indic;
drop table store42.kch_dict_indic_forecast;
drop table store42.kch_dict_sku_in_rest;
drop table store42.kch_dict_utilppsmd;
drop table store42.kch_dict_txns;
drop table store42.kch_dict_ecom_q;
drop table store42.kch_dict_ecom_q1;
drop table store42.kch_dict_sbp;
drop table store42.kch_dict_correction;
drop table store42.kch_dict_bananas;
drop table store42.kch_dict_prih_am;
drop table store42.kch_dict_cenniks;
drop table store42.kch_dict_prih_obor;
drop table store42.kch_dict_fill_m;

-- ============================================================================
-- PHASE 1: CREATE справочников
-- ============================================================================

-- ─── whs: активные магазины формата ММ за текущий месяц ─────────────────────
create multiset table store42.kch_dict_whs as (
    select a.whs_id
        ,c.name
        ,b.work_time_begin
        ,b.work_time_end
        ,(((extract(hour   from b.work_time_end) - extract(hour   from b.work_time_begin)) * 3600)
         +((extract(minute from b.work_time_end) - extract(minute from b.work_time_begin)) * 60)
         +( extract(second from b.work_time_end) - extract(second from b.work_time_begin))) / 3600 as hours
        ,case when hours < 0 then hours + 24 else hours end as hours_of_work
    from
        (
            select distinct a.whs_id
            from v_whs_status_lnk_days a
            join v_whs_frmt_lnk_day g
                on  g.day_id = a.day_id
                and g.whs_id = a.whs_id
                and g.day_id between month_id_first_day(current_month_id()) and month_id_last_day(current_month_id())
                and g.subfrmt in ('ММ софт', 'Супермаркет', 'Магазин у дома', 'ММ+')
            where a.whs_status_id in (70, 60, 30, 40)
              and a.day_id between month_id_first_day(current_month_id()) and month_id_last_day(current_month_id())
        ) as a
    left join prd_vd_dm.v_whs_work_mode_day b
        on  b.whs_id = a.whs_id
        and b.day_id = date
    join v_whs c
        on c.whs_id = a.whs_id
) with data primary index (whs_id);

-- ─── whs_days: каркас (магазин × первый день месяца из [-1, +1]) ────────────
create multiset table store42.kch_dict_whs_days as (
    select distinct
         a.*
        ,month_id_first_day(to_month_id(vd.day_id)) as day_id
    from
        store42.kch_dict_whs a
    join v_days vd
        on vd.day_id between month_id_first_day(add_months_id(current_month_id(), -1))
                         and month_id_last_day (add_months_id(current_month_id(),  1))
) with data primary index (whs_id, day_id);

-- ─── shb: SKU в шоубоксах (для фильтра HRCORECB-1431 и SRP_cnt) ─────────────
create multiset table store42.kch_dict_shb as (
    select a.art_id
        ,case when b.min_qnty = 2 then b.rel_2
              when b.min_qnty = 3 then b.rel_3
              when b.min_qnty = 4 then b.rel_4
              when b.min_qnty = 5 then b.rel_5
              else 0
         end as minpart
    from
        prd_vd_dm.v_art_facet a
    join v_art_ext b
        on b.art_id = a.art_id
    where mdm_attr_id  = 52162
      and numeric_value = 1
      and minpart > 0
) with data primary index (art_id);

-- ─── oborud: оборудование по магазину (КСО, стеллажи, бонеты, ...) ──────────
create multiset table store42.kch_dict_oborud as (
    select b.whs_id
        ,sum(cnt_site)          as cnt_site
        ,sum(cnt_site_kso)      as cnt_site_kso
        ,sum(cnt_site_kso2)     as cnt_site_kso2
        ,sum(cnt_site_stellag)  as cnt_site_stellag
        ,sum(cnt_site_dmp)      as cnt_site_dmp
        ,sum(cnt_site_hg)       as cnt_site_hg
        ,sum(cnt_site_lar)      as cnt_site_lar
        ,sum(cnt_site_bonet)    as cnt_site_bonet
        ,sum(cnt_site_other_ho) as cnt_site_other_ho
    from
        (
            select b.whs_id, b.site_id
                ,max(case
                       when (a.short_name in ('Кассовый терминал', 'Касса')
                             or (a.name like 'Кассовый модуль%' and a.short_name in ('Тумба прикассовая')))
                            and a.name not in ('Касса для МК КТ 1300', 'Кассовый бокс 1300 (вход слева)',
                                               'Кассовый бокс 1300 (вход справа)', 'Кассовый бокс 2800', 'КТ 2100 + крюк')
                       then 1 else 0
                     end) as cnt_site
                ,max(case when a.short_name in ('Кассовый терминал самообслуживания', 'КСО') and a.sitetype_id <> 96592 then 1 else 0 end) as cnt_site_kso
                ,max(case when a.short_name in ('Кассовый терминал самообслуживания', 'КСО') and a.sitetype_id =  96592 then 1 else 0 end) as cnt_site_kso2
                ,max(case when a.sitetype_id in (93207, 97846, 98123, 98124, 98660, 98661, 100307, 100308, 101060, 101061, 101062, 101063) then 1 else 0 end) as cnt_site_stellag
                ,max(case
                       when (a.short_name = 'Корзина' and a.sitetype_id not in (95865, 96748, 96863))
                            or (upper(a.name) like 'ДМП%' and upper(a.short_name) not like '%ХО ПОСТАВЩИКА%')
                       then 1 else 0
                     end) as cnt_site_dmp
                ,max(case when a.short_name in ('Холодильная горка') then 1 else 0 end) as cnt_site_hg
                ,max(case when a.short_name in ('Ларь под мороженое') then 1 else 0 end) as cnt_site_lar
                ,max(case when a.short_name in ('Бонета низкотемпературная', 'Бонета среднетемпературная', 'Бонетта', 'Шкаф-бонета') then 1 else 0 end) as cnt_site_bonet
                ,max(case when a.short_name in ('Шкаф холодильный', 'Мини ХО', 'ХО поставщика', 'БХО') then 1 else 0 end) as cnt_site_other_ho
            from
                prd_vd_dm.v_sitetype a
            join prd_vd_dm.v_whs_site_constitusion b
                on a.sitetype_id = b.sitetype_id
            join store42.kch_dict_whs whs
                on whs.whs_id = b.whs_id
            where is_approved = 1
            group by 1, 2
        ) as b
    group by 1
) with data primary index (whs_id);

-- ─── indic: opsum + txn_cnt из V_INDICATORS_DAY ─────────────────────────────
create multiset table store42.kch_dict_indic as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,avg(a.opsum) as opsum
        ,avg(a.txn_cnt) as txn_cnt
        ,(cast(avg(a.txn_cnt) as float) * 17 / 2) / 8000 as txn_block_change_cnt
    from
        prd_vd_md2000.v_indicators_day a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    where a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── sku_in_rest: SKU на остатках + prod_*_q ────────────────────────────────
create multiset table store42.kch_dict_sku_in_rest as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(case when art_grp_lvl_0_id in (16864, 17241)     and (sale_qnty > 0 or rest_qnty > 0) then 1 else 0 end) as sku_frov_in_rest
        ,sum(case when art_grp_lvl_0_id not in (16864, 17241) and (sale_qnty > 0 or rest_qnty > 0) then 1 else 0 end) as sku_other_in_rest
        ,sum(case when b.art_grp_lvl_0_id =  367   then sale_txn_qnty else 0 end) as tabak_sku_in_txn_sale
        ,sum(sale_qnty) as prod_q
        ,sum(case when b.art_grp_lvl_1_id in (1245)  then sale_qnty else 0 end) as prod_bakery_q
        ,sum(case when b.art_grp_lvl_1_id in (17229) then sale_qnty else 0 end) as prod_hotdog_q
        ,sum(case when b.art_grp_lvl_1_id in (3241)  then sale_qnty else 0 end) as prod_kulinar_q
        ,sum(case when b.art_grp_lvl_3_id in (17214) then sale_qnty else 0 end) as prod_fri_q
        ,sum(case when b.art_grp_lvl_3_id in (17205) then sale_qnty else 0 end) as prod_grill_q
        ,sum(case when b.art_grp_lvl_3_id in (17234) then sale_qnty else 0 end) as prod_cofee_q
        ,sum(case when b.art_grp_lvl_2_id in (17200) then sale_txn_qnty else 0 end) as txn_with_souvenir
    from
        v_sale_rest_day a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    join v_art_ext b
        on  b.art_id = a.art_id
        and b.art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
    where a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── utilppsmd: операции списания УтильМД / УтильППС ────────────────────────
create multiset table store42.kch_dict_utilppsmd as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,count(distinct case when a.oprt_type_id in (35, 19) and art_grp_lvl_0_id in (16864, 17241)     then oprt_id end) as utilppsmd_frov_op_cnt
        ,count(distinct case when a.oprt_type_id in (35, 19) and art_grp_lvl_0_id not in (16864, 17241) then oprt_id end) as utilppsmd_op_cnt
    from
        v_opart_all a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    join v_oprt_type d
        on d.oprt_type_id = a.oprt_type_id
    join v_art_ext b
        on b.art_id = a.art_id
    where a.oprt_type_id in (35, 19)
      and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── txns: типы чеков + standartkass_items (для HRCORECB-1476) ──────────────
create multiset table store42.kch_dict_txns as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(case when cashbox_type_id =  0 and pos_txn_type_id in (1, 13, 15, 10) then 1                else 0 end) as standartkass_sale
        ,sum(case when cashbox_type_id =  0 and pos_txn_type_id in (1, 13, 15, 10) then items_cnt        else 0 end) as standartkass_items  --HRCORECB-1476
        ,sum(case when cashbox_type_id =  1                                        then 1                else 0 end) as kso_sale
        ,sum(case when cashbox_type_id =  0 and pos_txn_type_id in (1, 13, 15, 10) and txn_cashsum > 0    then 1 else 0 end) as standartkass_sale_cash
        ,sum(case when cashbox_type_id =  0 and pos_txn_type_id in (1, 13, 15, 10) and txn_cashsum > 4000 then 1 else 0 end) as big_kupur
        ,sum(case when pos_txn_type_id = 20                                                              then 1 else 0 end) as loter_sale
        ,sum(case when pos_txn_type_id in (7, 9, 12)                                                     then 1 else 0 end) as standartkass_vozvrat
        ,sum(case when cashbox_type_id = -1 and pos_txn_type_id = 3                                      then 1 else 0 end) as avtoriz
    from
        v_pos_txn a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    where day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── ecom_q: ecom чеки + qnty ───────────────────────────────────────────────
create multiset table store42.kch_dict_ecom_q as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(qnty)      as ecom_qnty
        ,sum(txn_cnt)   as online_txn
        ,sum(order_cnt) as order_cnt
    from
        prd_vd_dm.v_ecom_sale_whs_day a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    where a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── ecom_q1: ecom SKU + weight ─────────────────────────────────────────────
create multiset table store42.kch_dict_ecom_q1 as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(txn_cnt)                                       as online_sku
        ,sum(case when unit_1 = 'кг' then txn_cnt else 0 end) as weight_online_sku
    from
        prd_vd_dm.v_ecom_sale_whs_art_day a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    join v_art_ext b
        on b.art_id = a.art_id
    where a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── sbp: чеки с оплатой через СБП и безнал ─────────────────────────────────
create multiset table store42.kch_dict_sbp as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(1) as cashless_txn
        ,sum(case when pay_system = 'SBP' then 1 else 0 end) as sbp_txn
    from
        prd_vd_dm.v_pos_txn_cashless a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    where pos_txn_type_id not in (21, 23, 24)
      and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── correction: чеки с корректировками ─────────────────────────────────────
create multiset table store42.kch_dict_correction as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,count(distinct a.txn_id) as corr_txn
    from
        prd_vd_dm.v_pos_txn_corr_line_item a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    where day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── bananas: приходы бананов в коробах (qnty/minpart) ──────────────────────
create multiset table store42.kch_dict_bananas as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(kor) as bananas_kor
    from
        (
            select a.whs_id
                ,a.art_id
                ,a.day_id
                ,case when b.min_qnty = 1 then 1
                      when b.min_qnty = 2 then b.rel_2
                      when b.min_qnty = 3 then b.rel_3
                      when b.min_qnty = 4 then b.rel_4
                      when b.min_qnty = 5 then b.rel_5
                 end as minpart
                ,sum(case when oprt_type_lvl_0_id = 30 then qnty else 0 end) as prihod
                ,prihod / nullifzero(minpart) as kor
            from
                v_oprt_art_agg_01 a
            join store42.kch_dict_whs whs
                on whs.whs_id = a.whs_id
            join v_art_ext b
                on  b.art_id = a.art_id
                and art_grp_lvl_2_id = 1399
            join v_oprt_type d
                on  d.oprt_type_id     = a.oprt_type_id
                and oprt_type_lvl_0_id = 30
            where a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
            group by 1, 2, 3, 4
        ) as a
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── prih_am: кол-во машин в приёмке ────────────────────────────────────────
create multiset table store42.kch_dict_prih_am as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.oprt_dt)) as day_id
        ,count(distinct car_number) as am_cnt
    from
        v_oprt_logistics a
    join store42.kch_dict_whs whs
        on whs.whs_id = a.whs_id
    where oprt_dt between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── cenniks: печать ценников (manual + auto через full join) ───────────────
create multiset table store42.kch_dict_cenniks as (
    select coalesce(a.whs_id, b.whs_id) as whs_id
        ,coalesce(a.day_id, b.day_id)   as day_id
        ,zeroifnull(print_cnt_auto)     as print_cnt_auto
        ,zeroifnull(print_cnt_manual)   as print_cnt_manual
    from
        (
            select pp.whs_id
                ,month_id_first_day(to_month_id(cast(pp.date_print as date))) as day_id
                ,sum(1) as print_cnt_manual
            from
                prd_vd_dm.v_print_price_manual pp
            join store42.kch_dict_whs whs
                on whs.whs_id = pp.whs_id
            where print_order_type_id   in (7, 8)
              and print_calc_status_id  in (2, 4, 9, 10)
              and print_report_type_id <> 5
              and print_prnt_type_id   <> 46
              and cast(pp.date_print as date) between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
            group by 1, 2
        ) as a
    full join
        (
            select pp.whs_id
                ,month_id_first_day(to_month_id(cast(pp.date_print as date))) as day_id
                ,sum(1) as print_cnt_auto
            from
                prd_vd_dm.v_print_price pp
            join store42.kch_dict_whs whs
                on whs.whs_id = pp.whs_id
            where pp.print_calc_status_id in (2, 4)
              and print_order_type_id     in (7, 8)
              and cast(pp.date_print as date) between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
            group by 1, 2
        ) as b
        on a.whs_id = b.whs_id and a.day_id = b.day_id
) with data primary index (whs_id, day_id);

-- ─── prih_obor: приходы тележек / поддонов / термобоксов ────────────────────
create multiset table store42.kch_dict_prih_obor as (
    select t.whs_id
        ,month_id_first_day(to_month_id(t.day_id)) as day_id
        ,sum(case when t.oprt_type_id in (14, 30) and art_grp_lvl_0_id in (14257, 1594) and lower(b.name) like '%тележк%'                                          then qnty else 0 end) as telezh
        ,sum(case when t.oprt_type_id in (14, 30) and art_grp_lvl_0_id in (14257, 1594) and lower(b.name) like '%поддон%'                                          then qnty else 0 end) as pddn
        ,sum(case when t.oprt_type_id in (14, 30) and art_grp_lvl_0_id in (14257, 1594) and (lower(b.name) like '%термобок%' or lower(b.name) like '%термочех%')   then qnty else 0 end) as trmbks
    from
        prd_vd_dm.v_oprt_art_agg_01 t
    join store42.kch_dict_whs whs
        on whs.whs_id = t.whs_id
    join v_art_ext b
        on b.art_id = t.art_id
    where day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
      and t.src_system_id    = 1
      and oprt_type_id      in (14, 30)
      and art_grp_lvl_0_id  in (14257, 1594)
    group by 1, 2
) with data primary index (whs_id, day_id);

-- ─── fill_m: медиана наполненности короба ПО ТОВАРНОЙ ГРУППЕ (HRCORECB-1733) ─
-- m_g = взвешенная ПО ЧИСЛУ КОРОБОВ медиана кратности вложения (minpart > 1:
-- 1-штучные «короба» = поштучная поставка, вскрытия нет — исключены):
-- первое значение minpart, на котором накопленные короба группы достигают
-- половины всех коробов группы. НЕ средняя (Q/K) — средняя вырождает функцию
-- наполненности T(n) = норма·n/m_g в плоскую норму на уровне группы.
-- Исключены: local-канал (oprt 57 остаётся только алко/мороз/ФРОВ — приоритет),
-- табак (367), «мусорные» группы — те же условия, что счётчики *_kor_eq в drivers.
-- Окно — чистый предыдущий месяц. Потребители: s5_1733_box / s7_all (left join,
-- fallback 9.83 для групп вне справочника).
create multiset table store42.kch_dict_fill_m as (
    select grp_id
        ,min(minpart) as m_fill
    from
        (
        select grp_id
            ,minpart
            ,sum(kor) over (partition by grp_id order by minpart rows unbounded preceding) as cum_kor
            ,sum(kor) over (partition by grp_id) as tot_kor
        from
            (
            select b.art_grp_lvl_0_id as grp_id
                ,nullifzero(case when b.min_qnty=1 then 1 when b.min_qnty=2 then b.rel_2 when b.min_qnty=3 then b.rel_3 when b.min_qnty=4 then b.rel_4 when b.min_qnty=5 then b.rel_5 end) as minpart
                ,sum(a.qnty / nullifzero(case when b.min_qnty=1 then 1 when b.min_qnty=2 then b.rel_2 when b.min_qnty=3 then b.rel_3 when b.min_qnty=4 then b.rel_4 when b.min_qnty=5 then b.rel_5 end)) as kor
            from
                prd_vd_dm.v_incomes a
            join store42.kch_dict_whs whs
                on whs.whs_id = a.whs_id
            join prd_vd_dm.v_oprt_type d
                on d.oprt_type_id = a.oprt_type_id
            join prd_vd_dm.v_art_ext b
                on  b.art_id = a.art_id
                and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
            where 1=1
                and oprt_type_lvl_0_id = 30
                and art_grp_lvl_0_id <> 367
                and nullifzero(case when b.min_qnty=1 then 1 when b.min_qnty=2 then b.rel_2 when b.min_qnty=3 then b.rel_3 when b.min_qnty=4 then b.rel_4 when b.min_qnty=5 then b.rel_5 end) > 1 /*ПОРОГ: короб = кратность > 1; поштучные поставки — не короба (реш. 2026-07-21)*/
                and not (d.oprt_type_id = 57 and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241))
                and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
            group by 1, 2
            ) t
        ) tt
    where cum_kor >= tot_kor / 2.0
    group by 1
) with data primary index (grp_id);

-- ─── indic_forecast: прогноз opsum + tnx_qnty + ecom (последний calc_dt) ────
create multiset table store42.kch_dict_indic_forecast as (
    select a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(frcst_sum)      as sum_frcst
        ,sum(tnx_qnty)       as tnx_qnty_frcst
        ,sum(ecom_txn_cnt)   as ecom_txn_cnt_frcst
        ,sum(ecom_frcst_sum) as ecom_sum_frcst
        ,sum(case when frcst_sum > 0 then 1 else 0 end) as sales_day_cnt_frcst
    from
        (
            select a.day_id
                ,a.whs_id
                ,a.ecom_txn_cnt
                ,a.ecom_frcst_sum
                ,sum(case when day_id < date - 1                            then opsum     else 0 end) over (partition by whs_id) as op1
                ,sum(case when day_id < date - 1                            then frcst_sum else 0 end) over (partition by whs_id) as op2
                ,sum(case when day_id < date - 1                            then 1         else 0 end) over (partition by whs_id) as nn
                ,sum(case when day_id < date - 1 and opsum     > 100000     then 1         else 0 end) over (partition by whs_id) as op1_n
                ,sum(case when day_id < date - 1 and frcst_sum > 100000     then 1         else 0 end) over (partition by whs_id) as op2_n
                ,op1 / nullifzero(cast(op2 as float)) as koef
                ,case when koef > 1 then 1 else koef end as koef_1
                ,coalesce(txn_cnt, tnx_qnty  * case when (op1_n = nn and op2_n = nn) then coalesce(koef_1, 1) else 1 end) as tnx_qnty
                ,coalesce(opsum,   frcst_sum * case when (op1_n = nn and op2_n = nn) then coalesce(koef_1, 1) else 1 end) as frcst_sum
            from
                (
                    select a.day_id
                        ,a.whs_id
                        ,i.opsum
                        ,a.frcst_sum
                        ,i.txn_cnt
                        ,a.tnx_qnty
                        ,a.ecom_txn_cnt
                        ,a.ecom_frcst_sum
                        ,a.calc_dt
                        ,row_number() over (partition by a.day_id, a.whs_id order by calc_dt desc) as n
                    from
                        prd_vd_dm.v_whs_frcst_opsum a
                    join store42.kch_dict_whs whs
                        on whs.whs_id = a.whs_id
                    left join store42.kch_dict_indic i
                        on  i.whs_id = a.whs_id
                        and i.day_id = month_id_first_day(to_month_id(a.day_id))
                    where a.day_id between month_id_first_day(add_months_id(current_month_id(), -1))
                                       and month_id_last_day (add_months_id(current_month_id(),  2))
                    qualify n = 1
                ) as a
        ) as a
    group by 1, 2
) with data primary index (whs_id, day_id);
