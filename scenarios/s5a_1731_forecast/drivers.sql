-- ===================================================================
-- Сценарий: s5a_1731_forecast  —  HRCORECB-1731 (box_forecast wms)
-- Тикет: https://jira.magnit.ru/browse/HRCORECB-1731
-- Витрины: store42.retro_test45_d_1731_frcst
-- ===================================================================
-- ОТДЕЛЬНАЯ доработка от 1733. НЕ связана с вскрытием коробов.
--
-- Что собирается: 6 полей `*_kor_frcst` — прогноз коробов wms-логистов
-- (alco_kor_frcst, moroz_kor_frcst, frov_kor_frcst, local_kor_frcst,
-- skoroport_kor_frcst, rest_assort_kor_frcst).
--
-- ВАЖНО: эти поля в algo.sql НЕ используются → Δ FTE ≈ 0. Это sanity-check.
-- Реальное применение прогноза wms — отдельная фича на будущее.
--
-- TODO: добавить CTE box_forecast (пайплайн fact_inc_for_alloc → whs_alloc
-- → box_frcst_wk → box_forecast). Сейчас сценарий = baseline-структура
-- (заглушка), реальные *_kor_frcst поля надо добавить отдельно.
-- ===================================================================

set query_band = 'QUERY_TYPE=ANALYTIC;' update for session;

-- =====================================================================
-- HRCORECB chunking: prihods разбит на 16 chunk по mod(whs_id, 16)
-- Экономит спул в ~16x за счёт обработки 1/16 магазинов за INSERT.
-- Результат алгебраически эквивалентен исходному CTE.
-- =====================================================================
create multiset table store42.tmp_prihods_1731_frcst as (
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
group by 1,2
) with no data primary index (whs_id, day_id);

-- HRCORECB chunking: prihods chunk 1/16
-- PHASE2_CHUNK prihods 0
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 0 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 2/16
-- PHASE2_CHUNK prihods 1
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 1 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 3/16
-- PHASE2_CHUNK prihods 2
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 2 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 4/16
-- PHASE2_CHUNK prihods 3
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 3 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 5/16
-- PHASE2_CHUNK prihods 4
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 4 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 6/16
-- PHASE2_CHUNK prihods 5
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 5 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 7/16
-- PHASE2_CHUNK prihods 6
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 6 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 8/16
-- PHASE2_CHUNK prihods 7
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 7 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 9/16
-- PHASE2_CHUNK prihods 8
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 8 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 10/16
-- PHASE2_CHUNK prihods 9
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 9 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 11/16
-- PHASE2_CHUNK prihods 10
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 10 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 12/16
-- PHASE2_CHUNK prihods 11
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 11 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 13/16
-- PHASE2_CHUNK prihods 12
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 12 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 14/16
-- PHASE2_CHUNK prihods 13
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 13 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 15/16
-- PHASE2_CHUNK prihods 14
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 14 --chunking
group by 1,2;

-- HRCORECB chunking: prihods chunk 16/16
-- PHASE2_CHUNK prihods 15
insert into store42.tmp_prihods_1731_frcst
 -- Приходы
select a.whs_id
    ,month_id_first_day(to_month_id(a.day_id)) as day_id
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty --Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
    ,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku --Кол-во SKU алкоголя в приходе
    ,sum (case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty --Кол-во шт. в приходе категорий "Замороженная продукция"
    ,sum (case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku --Кол-во SKU заморозки в приходе
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty --Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
    ,sum (case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku --Кол-во SKU ФРОВ в приходе
    ,sum (case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty --Кол-во шт. в приходе категорий "Табачные изделия"
    ,sum (case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku --Кол-во SKU табака в приходе
    ,sum (case when d.oprt_type_id = 57 /*Местный приход*/ then qnty else 0 end) as local_qnty --Кол-во шт. в приходе от местного поставщика
    ,sum (case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku --Кол-во SKU локального прихода
    ,sum (case when b.ltype = 'о' /*тип отборки "охлажденка"*/ then qnty else 0 end) as skoroport_qnty --Кол-во шт. в приходе скоропортящихся товаров
    ,sum (case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku --Кол-во SKU скоропорта в приходе
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty --Кол-во шт. в приходе остальных категорий
    ,sum (case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku --Кол-во SKU остальных категорий
    ,sum (case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt ----Кол-во шоубоксов в приходе
from
    prd_vd_dm.v_incomes a
join
    store42.kch_dict_whs whs
    on 1=1
        and whs.whs_id = a.whs_id
join
    v_oprt_type d
    on 1=1
        and d.oprt_type_id = a.oprt_type_id
join --убираем "мусорные" категории
    v_art_ext b
    on 1=1
        and b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
left join
    store42.kch_dict_shb shb
    on 1=1
        and shb.art_id = a.art_id
where 1=1
    and oprt_type_lvl_0_id = 30 /*тип операции "приход"*/
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))
    and mod(a.whs_id, 16) = 15 --chunking
group by 1,2;

-- ============================================================
-- HRCORECB-1731 (wms-forecast box pipeline)
-- ============================================================
-- 5 шагов: tmp_fact_inc_for_alloc (chunked persistent) → whs_alloc_keys
-- → whs_alloc_share → box_frcst_wk → box_forecast (волатильные).
-- Источник прогноза: PRD_VD_DM.V_LONG_FORECAST_BOX_WEEK (last calc_dt).
-- Аллокация: weekly → daily (÷7), branch-format → магазин по фактическим shares.
-- Итог: 6 полей `*_kor_frcst` в витрине retro_test45_d_1731_frcst.
-- ВАЖНО: algo.sql НЕ использует *_kor_frcst → Δ FTE ≈ 0 (sanity-check витрины).
-- ============================================================

-- HRCORECB chunking: fact_inc_for_alloc разбит на 16 chunk по mod(whs_id, 16)
-- Экономит спул в ~16x за счёт обработки 1/16 магазинов за INSERT.
-- Результат алгебраически эквивалентен исходному CTE.
-- =====================================================================
create multiset table store42.tmp_fact_inc_for_alloc_1731_frcst as (

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
group by 1
) with no data primary index (whs_id);

-- HRCORECB chunking: fact_inc_for_alloc chunk 1/16
-- PHASE2_CHUNK fact_inc_for_alloc 0
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 0 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 2/16
-- PHASE2_CHUNK fact_inc_for_alloc 1
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 1 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 3/16
-- PHASE2_CHUNK fact_inc_for_alloc 2
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 2 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 4/16
-- PHASE2_CHUNK fact_inc_for_alloc 3
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 3 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 5/16
-- PHASE2_CHUNK fact_inc_for_alloc 4
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 4 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 6/16
-- PHASE2_CHUNK fact_inc_for_alloc 5
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 5 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 7/16
-- PHASE2_CHUNK fact_inc_for_alloc 6
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 6 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 8/16
-- PHASE2_CHUNK fact_inc_for_alloc 7
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 7 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 9/16
-- PHASE2_CHUNK fact_inc_for_alloc 8
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 8 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 10/16
-- PHASE2_CHUNK fact_inc_for_alloc 9
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 9 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 11/16
-- PHASE2_CHUNK fact_inc_for_alloc 10
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 10 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 12/16
-- PHASE2_CHUNK fact_inc_for_alloc 11
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 11 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 13/16
-- PHASE2_CHUNK fact_inc_for_alloc 12
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 12 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 14/16
-- PHASE2_CHUNK fact_inc_for_alloc 13
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 13 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 15/16
-- PHASE2_CHUNK fact_inc_for_alloc 14
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 14 --chunking
group by 1;

-- HRCORECB chunking: fact_inc_for_alloc chunk 16/16
-- PHASE2_CHUNK fact_inc_for_alloc 15
insert into store42.tmp_fact_inc_for_alloc_1731_frcst

select a.whs_id
	,sum (case when b.art_grp_lvl_0_id in (1173, 17034, 323) then a.qnty else 0 end) as fact_alco
	,sum (case when b.art_grp_lvl_0_id = 16906 then a.qnty else 0 end) as fact_moroz
	,sum (case when b.art_grp_lvl_0_id in (16864, 17241) then a.qnty else 0 end) as fact_frov
	,sum (case when d.oprt_type_id = 57 then a.qnty else 0 end) as fact_local
	,sum (case when b.ltype = 'о' and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_skoroport
	,sum (case when b.ltype <> 'о' and b.art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then a.qnty else 0 end) as fact_rest_assort
from PRD_VD_DM.V_INCOMES as a
join store42.kch_dict_whs as whs on whs.whs_id = a.whs_id
join v_oprt_type as d on d.OPRT_TYPE_ID = a.OPRT_TYPE_ID
join v_art_ext as b on b.art_id = a.art_id and b.art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where d.OPRT_TYPE_LVL_0_ID = 30 /*приход*/
	and a.day_id between date - 30 and month_id_last_day(add_months_id(current_month_id(), -1))
	and mod(a.whs_id, 16) = 15 --chunking
group by 1;

-- Шаг 2. Шапка магазина + факт-приходы (заглушки для магазинов без приходов)

create volatile table whs_alloc_keys as (
select w.whs_id
	,w.branch_id_mnfrmt as mnfrmt_branch_id
	,w.frmt_id
	,coalesce (f.fact_alco, 0) as fact_alco
	,coalesce (f.fact_moroz, 0) as fact_moroz
	,coalesce (f.fact_frov, 0) as fact_frov
	,coalesce (f.fact_local, 0) as fact_local
	,coalesce (f.fact_skoroport, 0) as fact_skoroport
	,coalesce (f.fact_rest_assort, 0) as fact_rest_assort
from
(select wh.whs_id, vw.branch_id_mnfrmt, vw.frmt_id from store42.kch_dict_whs as wh join v_whs as vw on vw.whs_id = wh.whs_id) as w
left join store42.tmp_fact_inc_for_alloc_1731_frcst as f on f.whs_id = w.whs_id
) with data primary index (whs_id) on commit preserve rows;

-- Шаг 3. Доля магазина в филиале-формате по каждой категории
-- Если суммы факта по филиалу = 0 (нет приходов за окно) → равная доля = 1/N магазинов
create volatile table whs_alloc_share as (
select a.whs_id
	,a.mnfrmt_branch_id
	,a.frmt_id
	,case when sum (a.fact_alco) over (partition by a.mnfrmt_branch_id, a.frmt_id) > 0
		 then cast (a.fact_alco as float) / sum (a.fact_alco) over (partition by a.mnfrmt_branch_id, a.frmt_id)
		 else 1.0 / count (*) over (partition by a.mnfrmt_branch_id, a.frmt_id)
	 end as share_alco
	,case when sum (a.fact_moroz) over (partition by a.mnfrmt_branch_id, a.frmt_id) > 0
		 then cast (a.fact_moroz as float) / sum (a.fact_moroz) over (partition by a.mnfrmt_branch_id, a.frmt_id)
		 else 1.0 / count (*) over (partition by a.mnfrmt_branch_id, a.frmt_id)
	 end as share_moroz
	,case when sum (a.fact_frov) over (partition by a.mnfrmt_branch_id, a.frmt_id) > 0
		 then cast (a.fact_frov as float) / sum (a.fact_frov) over (partition by a.mnfrmt_branch_id, a.frmt_id)
		 else 1.0 / count (*) over (partition by a.mnfrmt_branch_id, a.frmt_id)
	 end as share_frov
	,case when sum (a.fact_local) over (partition by a.mnfrmt_branch_id, a.frmt_id) > 0
		 then cast (a.fact_local as float) / sum (a.fact_local) over (partition by a.mnfrmt_branch_id, a.frmt_id)
		 else 1.0 / count (*) over (partition by a.mnfrmt_branch_id, a.frmt_id)
	 end as share_local
	,case when sum (a.fact_skoroport) over (partition by a.mnfrmt_branch_id, a.frmt_id) > 0
		 then cast (a.fact_skoroport as float) / sum (a.fact_skoroport) over (partition by a.mnfrmt_branch_id, a.frmt_id)
		 else 1.0 / count (*) over (partition by a.mnfrmt_branch_id, a.frmt_id)
	 end as share_skoroport
	,case when sum (a.fact_rest_assort) over (partition by a.mnfrmt_branch_id, a.frmt_id) > 0
		 then cast (a.fact_rest_assort as float) / sum (a.fact_rest_assort) over (partition by a.mnfrmt_branch_id, a.frmt_id)
		 else 1.0 / count (*) over (partition by a.mnfrmt_branch_id, a.frmt_id)
	 end as share_rest_assort
from whs_alloc_keys as a
) with data primary index (whs_id) on commit preserve rows;

-- Шаг 4. Прогноз коробов на филиал-формат × категория × неделя.
-- Маппинг art_grp_lvl_0_id → одна из 6 наших категорий.
-- Локал/скоропорт по факту — атрибуты операции/товара, а не art_grp_lvl_0_id;
-- в прогнозе их выделить нельзя. Решение: для local и skoroport использовать
-- ВЕСЬ короб-прогноз по магазину пропорционально их доле в исторических приходах.
-- Через share_local и share_skoroport это уже учтено: они умножатся на общий объём.
create volatile table box_frcst_wk as (
select mnfrmt_branch_id
	,frmt_id
	,week_id_2
	,sum (case when art_grp_lvl_0_id in (1173, 17034, 323) then forecast_boxes_amount else 0 end) as box_alco_wk
	,sum (case when art_grp_lvl_0_id = 16906 then forecast_boxes_amount else 0 end) as box_moroz_wk
	,sum (case when art_grp_lvl_0_id in (16864, 17241) then forecast_boxes_amount else 0 end) as box_frov_wk
	,sum (forecast_boxes_amount) as box_all_wk --для алокации local/skoroport/rest_assort
from PRD_VD_DM.V_LONG_FORECAST_BOX_WEEK as a
where calc_dt = (sel max (calc_dt) from PRD_VD_DM.V_LONG_FORECAST_BOX_WEEK)
group by 1, 2, 3
) with data primary index (mnfrmt_branch_id, frmt_id, week_id_2) on commit preserve rows;

-- Шаг 5. Финал: магазин × МЕСЯЦ × короба по 6 категориям (MONTHLY-режим).
-- ВАЖНО: агрегируем до месяца (day_id = MONTH_ID_FIRST_DAY), чтобы left join
-- в retro_test45_days_v1 с monthly spine (kch_dict_whs_days) сматчился по всем
-- дням месяца, а не только по 1-му числу. Иначе alco_kor = forecast за 1 день,
-- а alco_sku из prihods — за весь месяц → несопоставимый масштаб в algo.
create volatile table box_forecast as (
select b.whs_id
	,MONTH_ID_FIRST_DAY(to_month_id(vd.day_id)) as day_id
	,sum(coalesce (wk.box_alco_wk, 0) * sh.share_alco / 7.0) as alco_kor_frcst
	,sum(coalesce (wk.box_moroz_wk, 0) * sh.share_moroz / 7.0) as moroz_kor_frcst
	,sum(coalesce (wk.box_frov_wk, 0) * sh.share_frov / 7.0) as frov_kor_frcst
	,sum(coalesce (wk.box_all_wk, 0) * sh.share_local / 7.0) as local_kor_frcst
	,sum(coalesce (wk.box_all_wk, 0) * sh.share_skoroport / 7.0) as skoroport_kor_frcst
	,sum(coalesce (wk.box_all_wk, 0) * sh.share_rest_assort / 7.0) as rest_assort_kor_frcst
from whs_alloc_keys as b
left join whs_alloc_share as sh on sh.whs_id = b.whs_id
join v_days as vd on vd.day_id between date - 30 and MONTH_ID_LAST_DAY (ADD_MONTHS_ID(current_month_id(),1))
left join box_frcst_wk as wk on wk.mnfrmt_branch_id = b.mnfrmt_branch_id
	and wk.frmt_id = b.frmt_id
	and wk.week_id_2 = vd.week_id_2
group by 1, 2
) with data primary index (whs_id, day_id) on commit preserve rows;
 

-- ШАГ 1: spine + ВСЕ left join → volatile retro_test45_days_v1
-- Снижает AMP CPU/IO skew: тяжёлый full join с indic_forecast вынесен в шаг 2.
-- Все 15 left join остаются в одном CTE → анкоры 1733 (prihods.SRP_cnt + prih_obor) не разрываются.
create volatile table retro_test45_days_v1 as ( --Собираем итоговую таблицу с данными
select a.whs_id
    ,a.name
    ,a.day_id
    ,a.work_time_begin
    ,a.work_time_end
    ,a.hours_of_work
    ,indic.opsum
    ,indic.txn_cnt
    ,indic.txn_block_change_cnt
    ,sku_in_rest.sku_frov_in_rest
    ,sku_in_rest.sku_other_in_rest
    ,sku_in_rest.tabak_sku_in_txn_sale
    ,sku_in_rest.prod_q
    ,sku_in_rest.prod_bakery_q
    ,sku_in_rest.prod_hotdog_q
    ,sku_in_rest.prod_kulinar_q
    ,sku_in_rest.prod_fri_q
    ,sku_in_rest.prod_grill_q
    ,sku_in_rest.prod_cofee_q
    ,utilppsmd.utilppsmd_frov_op_cnt
    ,utilppsmd.utilppsmd_op_cnt
    ,oborud.cnt_site
    ,oborud.cnt_site_kso
    ,oborud.cnt_site_kso2
    ,oborud.cnt_site_stellag
    ,oborud.cnt_site_dmp
    ,oborud.cnt_site_hg
    ,oborud.cnt_site_lar
    ,oborud.cnt_site_bonet
    ,oborud.cnt_site_other_ho
    ,txns.standartkass_sale
    ,cast (case when b.whs_id is null then txns.standartkass_sale*0.6 else txns.standartkass_sale*(cast (with_card as float)/all_) end as integer) as loyalty_txn --кол-во чеков с картой лояльности
    ,txns.kso_sale
    ,txns.standartkass_sale_cash
    ,txns.big_kupur
    ,txns.loter_sale
    ,txns.standartkass_vozvrat
    ,txns.avtoriz
    ,ecom_q.online_txn
    ,ecom_q.ecom_qnty
    ,ecom_q.order_cnt
    ,ecom_q1.online_sku
    ,ecom_q1.weight_online_sku
    ,sku_in_rest.txn_with_souvenir
    ,prihods.alco_qnty
    ,prihods.alco_sku
    ,prihods.moroz_qnty
    ,prihods.moroz_sku
    ,prihods.frov_qnty
    ,prihods.frov_sku
    ,prihods.tobaco_qnty
    ,prihods.tobaco_sku
    ,prihods.local_qnty
    ,prihods.local_sku
    ,prihods.skoroport_qnty
    ,prihods.skoroport_sku
    ,prihods.rest_assort_qnty
    ,prihods.rest_assort_sku
    ,prihods.srp_cnt
    ,bf.alco_kor_frcst        --HRCORECB-1731 wms-forecast
    ,bf.moroz_kor_frcst       --HRCORECB-1731
    ,bf.frov_kor_frcst        --HRCORECB-1731
    ,bf.local_kor_frcst       --HRCORECB-1731
    ,bf.skoroport_kor_frcst   --HRCORECB-1731
    ,bf.rest_assort_kor_frcst --HRCORECB-1731
    ,sbp.sbp_txn
    ,correction.corr_txn
    ,bananas.bananas_kor
    ,prih_am.am_cnt
    ,cenniks.print_cnt_manual
    ,cenniks.print_cnt_auto
    ,prih_obor.telezh
    ,prih_obor.pddn
    ,prih_obor.trmbks
from
    store42.kch_dict_whs_days a
left join
    store42.kch_dict_indic indic
    on 1=1
        and indic.whs_id = a.whs_id
        and indic.day_id = a.day_id
left join
    store42.kch_dict_sku_in_rest sku_in_rest
    on 1=1
        and sku_in_rest.whs_id = a.whs_id
        and sku_in_rest.day_id = a.day_id
left join
    store42.kch_dict_utilppsmd utilppsmd
    on 1=1
        and utilppsmd.whs_id = a.whs_id
        and utilppsmd.day_id = a.day_id
left join
    store42.kch_dict_oborud oborud
    on 1=1
        and oborud.whs_id = a.whs_id
left join
    store42.kch_dict_txns txns
    on 1=1
        and txns.whs_id = a.whs_id
        and txns.day_id = a.day_id
left join
    store42.tmp_prihods_1731_frcst prihods
    on 1=1
        and prihods.whs_id = a.whs_id
        and prihods.day_id = a.day_id
left join
    store42.kch_dict_sbp sbp
    on 1=1
        and sbp.whs_id = a.whs_id
        and sbp.day_id = a.day_id
left join
    store42.kch_dict_correction correction
    on 1=1
        and correction.whs_id = a.whs_id
        and correction.day_id = a.day_id
left join
    store42.kch_dict_bananas bananas
    on 1=1
        and bananas.whs_id = a.whs_id
        and bananas.day_id = a.day_id
left join
    store42.kch_dict_prih_am prih_am
    on 1=1
        and prih_am.whs_id = a.whs_id
        and prih_am.day_id = a.day_id
left join
    store42.kch_dict_cenniks cenniks
    on 1=1
        and cenniks.whs_id = a.whs_id
        and cenniks.day_id = a.day_id
left join
    store42.kch_dict_prih_obor prih_obor
    on 1=1
        and prih_obor.whs_id = a.whs_id
        and prih_obor.day_id = a.day_id
left join
    store42.loyalty b
    on 1=1
        and b.whs_id = a.whs_id
left join
    store42.kch_dict_ecom_q ecom_q
    on 1=1
        and ecom_q.whs_id = a.whs_id
        and ecom_q.day_id = a.day_id
left join
    store42.kch_dict_ecom_q1 ecom_q1
    on 1=1
        and ecom_q1.whs_id = a.whs_id
        and ecom_q1.day_id = a.day_id
left join
    box_forecast bf
    on 1=1
        and bf.whs_id = a.whs_id
        and bf.day_id = a.day_id --HRCORECB-1731 wms-forecast
) with data primary index (whs_id, day_id) on commit preserve rows;

-- ШАГ 2: retro_test45_days_v1 + left join indic_forecast → постоянная retro_test45_days
-- full join заменён на left join: forecast-only строки +2 месяц всё равно
-- отфильтровываются в algo (where month_id=TEST_MONTH_ID), а full join на
-- permanent-таблицах давал AMP CPU/IO Skew (Error 3156).
create volatile table retro_test45_days_v as (
select a.*
    ,cast (frcst.sum_frcst as float) as  sum_frcst
    ,cast (frcst.tnx_qnty_frcst as float) as tnx_qnty_frcst
    ,frcst.ecom_txn_cnt_frcst
    ,frcst.ecom_sum_frcst
    ,frcst.sales_day_cnt_frcst
from
    retro_test45_days_v1 a
left join
    store42.kch_dict_indic_forecast frcst
    on 1=1
        and frcst.whs_id = a.whs_id
        and frcst.day_id = a.day_id
) with data primary index (whs_id, day_id) on commit preserve rows;

create table store42.retro_test45_d_1731_frcst as (
select whs_id
     ,name
     ,day_id
     ,work_time_begin
     ,work_time_end
     ,hours_of_work
     ,sales_day_cnt_frcst
     ,coalesce (opsum, sum_frcst) as opsum1
     ,coalesce (txn_cnt, tnx_qnty_frcst) as txn_cnt1
     ,cast (txn_cnt1 as float)*17/2/8000 txn_block_change_cnt
     ,coalesce (sku_frov_in_rest, avg (sku_frov_in_rest) over (partition by whs_id)) as sku_frov_in_rest
     ,coalesce (sku_other_in_rest, avg (sku_other_in_rest) over (partition by whs_id)) as sku_other_in_rest
     ,txn_cnt1/sum (txn_cnt) over (partition by whs_id) as pred_traf
     ,opsum1/sum (opsum) over (partition by whs_id) as pred_ob
     ,coalesce (tabak_sku_in_txn_sale, avg (tabak_sku_in_txn_sale) over (partition by whs_id)) as tabak_sku_in_txn_sale
     ,coalesce (prod_q, sum (prod_q) over (partition by whs_id)*pred_ob) as prod_q
     ,coalesce (prod_bakery_q, sum (prod_bakery_q) over (partition by whs_id)*pred_traf) as prod_bakery_q
     ,coalesce (prod_hotdog_q, sum (prod_hotdog_q) over (partition by whs_id)*pred_traf) as prod_hotdog_q
     ,coalesce (prod_kulinar_q, sum (prod_kulinar_q) over (partition by whs_id)*pred_traf) as prod_kulinar_q
     ,coalesce (prod_fri_q, sum (prod_fri_q) over (partition by whs_id)*pred_traf) as prod_fri_q
     ,coalesce (prod_grill_q, sum (prod_grill_q) over (partition by whs_id)*pred_traf) as prod_grill_q
     ,coalesce (prod_cofee_q, sum (prod_cofee_q) over (partition by whs_id)*pred_traf) as prod_cofee_q
     ,coalesce (utilppsmd_frov_op_cnt, avg (utilppsmd_frov_op_cnt) over (partition by whs_id)) as utilppsmd_frov_op_cnt
     ,coalesce (utilppsmd_op_cnt, avg (utilppsmd_op_cnt) over (partition by whs_id)) as utilppsmd_op_cnt
     ,cnt_site
     ,cnt_site_kso
     ,cnt_site_kso2
     ,cnt_site_stellag
     ,cnt_site_dmp
     ,cnt_site_hg
     ,cnt_site_lar
     ,cnt_site_bonet
     ,cnt_site_other_ho
     ,coalesce (standartkass_sale, sum (standartkass_sale) over (partition by whs_id)*pred_traf) as standartkass_sale
     ,coalesce (loyalty_txn, sum (loyalty_txn) over (partition by whs_id)*pred_traf) as loyalty_txn
     ,coalesce (kso_sale, sum (kso_sale) over (partition by whs_id)*pred_traf) as kso_sale
     ,coalesce (standartkass_sale_cash, sum (standartkass_sale_cash) over (partition by whs_id)*pred_traf) as standartkass_sale_cash
     ,coalesce (big_kupur, sum (big_kupur) over (partition by whs_id)*pred_ob) as big_kupur
     ,coalesce (loter_sale, sum (loter_sale) over (partition by whs_id)*pred_traf) as loter_sale
     ,coalesce (standartkass_vozvrat, sum (standartkass_vozvrat) over (partition by whs_id)*pred_traf) as standartkass_vozvrat
     ,coalesce (avtoriz, avg (avtoriz) over (partition by whs_id)) as avtoriz
     ,coalesce (online_txn, avg (online_txn) over (partition by whs_id)) as online_txn
     ,coalesce (ecom_qnty, avg (ecom_qnty) over (partition by whs_id)) as ecom_qnty
     ,coalesce (order_cnt, avg (order_cnt) over (partition by whs_id)) as order_cnt
     ,coalesce (online_sku, avg (online_sku) over (partition by whs_id)) as online_sku
     ,coalesce (weight_online_sku, avg (weight_online_sku) over (partition by whs_id)) as weight_online_sku
     ,coalesce (txn_with_souvenir, sum (txn_with_souvenir) over (partition by whs_id)*pred_traf) as txn_with_souvenir
     ,coalesce (alco_qnty, sum (alco_qnty) over (partition by whs_id)*pred_ob) as alco_qnty
     ,coalesce (alco_sku, avg (alco_sku) over (partition by whs_id)) as alco_sku
     ,coalesce (moroz_qnty, sum (moroz_qnty) over (partition by whs_id)*pred_ob) as moroz_qnty
     ,coalesce (moroz_sku, avg (moroz_sku) over (partition by whs_id)) as moroz_sku
     ,coalesce (frov_qnty, sum (frov_qnty) over (partition by whs_id)*pred_ob) as frov_qnty
     ,coalesce (frov_sku, avg (frov_sku) over (partition by whs_id)) as frov_sku
     ,coalesce (tobaco_qnty, sum (tobaco_qnty) over (partition by whs_id)*pred_ob) as tobaco_qnty
     ,coalesce (tobaco_sku, avg (tobaco_sku) over (partition by whs_id)) as tobaco_sku
     ,coalesce (local_qnty, sum (local_qnty) over (partition by whs_id)*pred_ob) as local_qnty
     ,coalesce (local_sku, avg (local_sku) over (partition by whs_id)) as local_sku
     ,coalesce (skoroport_qnty, sum (skoroport_qnty) over (partition by whs_id)*pred_ob) as skoroport_qnty
     ,coalesce (skoroport_sku, avg (skoroport_sku) over (partition by whs_id)) as skoroport_sku
     ,coalesce (rest_assort_qnty, sum (rest_assort_qnty) over (partition by whs_id)*pred_ob) as rest_assort_qnty
     ,coalesce (rest_assort_sku, avg (rest_assort_sku) over (partition by whs_id)) as rest_assort_sku
     ,coalesce (srp_cnt, sum (srp_cnt) over (partition by whs_id)*pred_ob) as srp_cnt
     ,coalesce (sbp_txn, sum (sbp_txn) over (partition by whs_id)*pred_traf) as sbp_txn
     ,coalesce (corr_txn, sum (corr_txn) over (partition by whs_id)*pred_traf) as corr_txn
     ,coalesce (bananas_kor, sum (bananas_kor) over (partition by whs_id)*pred_ob) as bananas_kor
    ,coalesce (alco_kor_frcst,        sum (alco_kor_frcst)        over (partition by whs_id)*pred_ob) as alco_kor_frcst        --HRCORECB-1731
    ,coalesce (moroz_kor_frcst,       sum (moroz_kor_frcst)       over (partition by whs_id)*pred_ob) as moroz_kor_frcst       --HRCORECB-1731
    ,coalesce (frov_kor_frcst,        sum (frov_kor_frcst)        over (partition by whs_id)*pred_ob) as frov_kor_frcst        --HRCORECB-1731
    ,coalesce (local_kor_frcst,       sum (local_kor_frcst)       over (partition by whs_id)*pred_ob) as local_kor_frcst       --HRCORECB-1731
    ,coalesce (skoroport_kor_frcst,   sum (skoroport_kor_frcst)   over (partition by whs_id)*pred_ob) as skoroport_kor_frcst   --HRCORECB-1731
    ,coalesce (rest_assort_kor_frcst, sum (rest_assort_kor_frcst) over (partition by whs_id)*pred_ob) as rest_assort_kor_frcst --HRCORECB-1731
     ,coalesce (am_cnt, avg (am_cnt) over (partition by whs_id)) as am_cnt
     ,coalesce (print_cnt_manual, avg (print_cnt_manual) over (partition by whs_id)) as print_cnt_manual
     ,coalesce (print_cnt_auto, avg (print_cnt_auto) over (partition by whs_id)) as print_cnt_auto
     ,coalesce (telezh, sum (telezh) over (partition by whs_id)*pred_ob) as telezh
     ,coalesce (pddn, sum (pddn) over (partition by whs_id)*pred_ob) as pddn
     ,coalesce (trmbks, sum (trmbks) over (partition by whs_id)*pred_ob) as trmbks
from --volatile
    retro_test45_days_v a
) with data primary index (whs_id, day_id);

-- PHASE4_CLEANUP_START
-- Удаление промежуточных tmp_-таблиц
drop table store42.tmp_prihods_1731_frcst;
drop table store42.tmp_whs_1731_frcst;
-- PHASE4_CLEANUP_END

drop table store42.tmp_fact_inc_for_alloc_1731_frcst;
