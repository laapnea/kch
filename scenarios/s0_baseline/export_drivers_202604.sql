-- ===================================================================
-- Выгрузка драйверов КЧ за АПРЕЛЬ 2026 (202604) по трём точкам:
--     365171  Кеноби
--    1152355  Лучанские
--      59123  Толстянка
-- ===================================================================
-- retro_test45_d_baseline и kch_dict_* пересобраны под окно май–июль,
-- апреля в них больше нет → драйверы пересчитываются напрямую из сырых
-- источников. Логика агрегатов 1-в-1 из prepare_dicts.sql + drivers.sql
-- (блок prihods), но окно зафиксировано: 2026-04-01 … 2026-04-30.
-- По 3 магазинам всё лёгкое — без chunking, всё volatile, одна сессия.
--
-- Не включено (не факт, а прогноз): sales_day_cnt_frcst и прочие frcst-
-- поля из kch_dict_indic_forecast. Вместо них — fact_sales_days
-- (кол-во дней апреля с opsum > 0). Если нужен именно прогноз — скажи.
-- loyalty_txn: если store42.loyalty жива — расчёт как в drivers.sql,
-- иначе fallback 0.6*standartkass_sale (та же ветка when b.whs_id is null).
-- ===================================================================

set query_band = 'QUERY_TYPE=ANALYTIC;' update for session;

-- ─── 0. Точки ────────────────────────────────────────────────────────
create volatile table t_whs as (
    select a.whs_id
        ,c.name
        ,b.work_time_begin
        ,b.work_time_end
        ,(((extract(hour   from b.work_time_end) - extract(hour   from b.work_time_begin)) * 3600)
         +((extract(minute from b.work_time_end) - extract(minute from b.work_time_begin)) * 60)
         +( extract(second from b.work_time_end) - extract(second from b.work_time_begin))) / 3600 as hours
        ,case when hours < 0 then hours + 24 else hours end as hours_of_work
    from (select whs_id from (select 365171 as whs_id from (select 1 as x) t
                    union all select 1152355 from (select 1 as x) t
                    union all select 59123   from (select 1 as x) t) w) a
    left join prd_vd_dm.v_whs_work_mode_day b
        on  b.whs_id = a.whs_id
        and b.day_id = date
    join v_whs c
        on c.whs_id = a.whs_id
) with data primary index (whs_id) on commit preserve rows;

-- ─── 1. indic: opsum + txn_cnt (среднедневные за апрель) ─────────────
create volatile table t_indic as (
    select a.whs_id
        ,avg(a.opsum) as opsum
        ,avg(a.txn_cnt) as txn_cnt
        ,(cast(avg(a.txn_cnt) as float) * 17 / 2) / 8000 as txn_block_change_cnt
        ,sum(case when a.opsum > 0 then 1 else 0 end) as fact_sales_days
    from prd_vd_md2000.v_indicators_day a
    join t_whs whs on whs.whs_id = a.whs_id
    where a.day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── 2. sku_in_rest: SKU на остатках + prod_*_q ──────────────────────
create volatile table t_sku_in_rest as (
    select a.whs_id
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
    from v_sale_rest_day a
    join t_whs whs on whs.whs_id = a.whs_id
    join v_art_ext b
        on  b.art_id = a.art_id
        and b.art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
    where a.day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── 3. utilppsmd: операции списания ─────────────────────────────────
create volatile table t_utilppsmd as (
    select a.whs_id
        ,count(distinct case when a.oprt_type_id in (35, 19) and art_grp_lvl_0_id in (16864, 17241)     then oprt_id end) as utilppsmd_frov_op_cnt
        ,count(distinct case when a.oprt_type_id in (35, 19) and art_grp_lvl_0_id not in (16864, 17241) then oprt_id end) as utilppsmd_op_cnt
    from v_opart_all a
    join t_whs whs on whs.whs_id = a.whs_id
    join v_art_ext b on b.art_id = a.art_id
    where a.oprt_type_id in (35, 19)
      and a.day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── 4. oborud: оборудование (без даты — текущий срез) ───────────────
create volatile table t_oborud as (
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
    from (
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
        from prd_vd_dm.v_sitetype a
        join prd_vd_dm.v_whs_site_constitusion b on a.sitetype_id = b.sitetype_id
        join t_whs whs on whs.whs_id = b.whs_id
        where is_approved = 1
        group by 1, 2
    ) as b
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── 5. txns: типы чеков ─────────────────────────────────────────────
create volatile table t_txns as (
    select a.whs_id
        ,sum(case when cashbox_type_id =  0 and pos_txn_type_id in (1, 13, 15, 10) then 1 else 0 end) as standartkass_sale
        ,sum(case when cashbox_type_id =  1                                        then 1 else 0 end) as kso_sale
        ,sum(case when cashbox_type_id =  0 and pos_txn_type_id in (1, 13, 15, 10) and txn_cashsum > 0    then 1 else 0 end) as standartkass_sale_cash
        ,sum(case when cashbox_type_id =  0 and pos_txn_type_id in (1, 13, 15, 10) and txn_cashsum > 4000 then 1 else 0 end) as big_kupur
        ,sum(case when pos_txn_type_id = 20                                        then 1 else 0 end) as loter_sale
        ,sum(case when pos_txn_type_id in (7, 9, 12)                               then 1 else 0 end) as standartkass_vozvrat
        ,sum(case when cashbox_type_id = -1 and pos_txn_type_id = 3                then 1 else 0 end) as avtoriz
    from v_pos_txn a
    join t_whs whs on whs.whs_id = a.whs_id
    where day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── 6. prihods: приходы по категориям (как в drivers.sql) ───────────
create volatile table t_shb as (
    select a.art_id
        ,case when b.min_qnty = 2 then b.rel_2
              when b.min_qnty = 3 then b.rel_3
              when b.min_qnty = 4 then b.rel_4
              when b.min_qnty = 5 then b.rel_5
              else 0
         end as minpart
    from prd_vd_dm.v_art_facet a
    join v_art_ext b on b.art_id = a.art_id
    where mdm_attr_id = 52162 and numeric_value = 1 and minpart > 0
) with data primary index (art_id) on commit preserve rows;

create volatile table t_prihods as (
    select a.whs_id
        ,sum(case when art_grp_lvl_0_id in (1173, 17034, 323) then qnty else 0 end) as alco_qnty
        ,sum(case when art_grp_lvl_0_id in (1173, 17034, 323) then 1 else 0 end) as alco_sku
        ,sum(case when art_grp_lvl_0_id in (16906) then qnty else 0 end) as moroz_qnty
        ,sum(case when art_grp_lvl_0_id in (16906) then 1 else 0 end) as moroz_sku
        ,sum(case when art_grp_lvl_0_id in (16864, 17241) then qnty else 0 end) as frov_qnty
        ,sum(case when art_grp_lvl_0_id in (16864, 17241) then 1 else 0 end) as frov_sku
        ,sum(case when art_grp_lvl_0_id in (367) then qnty else 0 end) as tobaco_qnty
        ,sum(case when art_grp_lvl_0_id in (367) then 1 else 0 end) as tobaco_sku
        ,sum(case when d.oprt_type_id = 57 then qnty else 0 end) as local_qnty
        ,sum(case when d.oprt_type_id = 57 then 1 else 0 end) as local_sku
        ,sum(case when b.ltype = 'о' then qnty else 0 end) as skoroport_qnty
        ,sum(case when b.ltype = 'о' then 1 else 0 end) as skoroport_sku
        ,sum(case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then qnty else 0 end) as rest_assort_qnty
        ,sum(case when b.ltype <> 'о' and art_grp_lvl_0_id not in (1173, 17034, 323, 16906, 16864, 17241, 367) and d.oprt_type_id <> 57 then 1 else 0 end) as rest_assort_sku
        ,sum(case when shb.art_id is not null then qnty/shb.minpart else 0 end) as srp_cnt
    from prd_vd_dm.v_incomes a
    join t_whs whs on whs.whs_id = a.whs_id
    join v_oprt_type d on d.oprt_type_id = a.oprt_type_id
    join v_art_ext b
        on  b.art_id = a.art_id
        and art_grp_lvl_0_id not in ('1876', '535', '1916', '115', '637', '1561', '1266', '14257', '1009', '417', '1298', '1594', '1268')
    left join t_shb shb on shb.art_id = a.art_id
    where oprt_type_lvl_0_id = 30
      and a.day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── 7. ecom ─────────────────────────────────────────────────────────
create volatile table t_ecom_q as (
    select a.whs_id
        ,sum(qnty)      as ecom_qnty
        ,sum(txn_cnt)   as online_txn
        ,sum(order_cnt) as order_cnt
    from prd_vd_dm.v_ecom_sale_whs_day a
    join t_whs whs on whs.whs_id = a.whs_id
    where a.day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

create volatile table t_ecom_q1 as (
    select a.whs_id
        ,sum(txn_cnt) as online_sku
        ,sum(case when unit_1 = 'кг' then txn_cnt else 0 end) as weight_online_sku
    from prd_vd_dm.v_ecom_sale_whs_art_day a
    join t_whs whs on whs.whs_id = a.whs_id
    join v_art_ext b on b.art_id = a.art_id
    where a.day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── 8. sbp / correction / bananas / prih_am / cenniks / prih_obor ───
create volatile table t_sbp as (
    select a.whs_id
        ,sum(1) as cashless_txn
        ,sum(case when pay_system = 'SBP' then 1 else 0 end) as sbp_txn
    from prd_vd_dm.v_pos_txn_cashless a
    join t_whs whs on whs.whs_id = a.whs_id
    where pos_txn_type_id not in (21, 23, 24)
      and a.day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

create volatile table t_correction as (
    select a.whs_id
        ,count(distinct a.txn_id) as corr_txn
    from prd_vd_dm.v_pos_txn_corr_line_item a
    join t_whs whs on whs.whs_id = a.whs_id
    where day_id between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

create volatile table t_bananas as (
    select a.whs_id
        ,sum(kor) as bananas_kor
    from (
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
        from v_oprt_art_agg_01 a
        join t_whs whs on whs.whs_id = a.whs_id
        join v_art_ext b on b.art_id = a.art_id and art_grp_lvl_2_id = 1399
        join v_oprt_type d on d.oprt_type_id = a.oprt_type_id and oprt_type_lvl_0_id = 30
        where a.day_id between date '2026-04-01' and date '2026-04-30'
        group by 1, 2, 3, 4
    ) as a
    group by 1
) with data primary index (whs_id) on commit preserve rows;

create volatile table t_prih_am as (
    select a.whs_id
        ,count(distinct car_number) as am_cnt
    from v_oprt_logistics a
    join t_whs whs on whs.whs_id = a.whs_id
    where oprt_dt between date '2026-04-01' and date '2026-04-30'
    group by 1
) with data primary index (whs_id) on commit preserve rows;

create volatile table t_cenniks as (
    select coalesce(a.whs_id, b.whs_id) as whs_id
        ,zeroifnull(print_cnt_auto)     as print_cnt_auto
        ,zeroifnull(print_cnt_manual)   as print_cnt_manual
    from (
        select pp.whs_id
            ,sum(1) as print_cnt_manual
        from prd_vd_dm.v_print_price_manual pp
        join t_whs whs on whs.whs_id = pp.whs_id
        where print_order_type_id   in (7, 8)
          and print_calc_status_id  in (2, 4, 9, 10)
          and print_report_type_id <> 5
          and print_prnt_type_id   <> 46
          and cast(pp.date_print as date) between date '2026-04-01' and date '2026-04-30'
        group by 1
    ) as a
    full join (
        select pp.whs_id
            ,sum(1) as print_cnt_auto
        from prd_vd_dm.v_print_price pp
        join t_whs whs on whs.whs_id = pp.whs_id
        where pp.print_calc_status_id in (2, 4)
          and print_order_type_id     in (7, 8)
          and cast(pp.date_print as date) between date '2026-04-01' and date '2026-04-30'
        group by 1
    ) as b
        on a.whs_id = b.whs_id
) with data primary index (whs_id) on commit preserve rows;

create volatile table t_prih_obor as (
    select t.whs_id
        ,sum(case when t.oprt_type_id in (14, 30) and art_grp_lvl_0_id in (14257, 1594) and lower(b.name) like '%тележк%'                                        then qnty else 0 end) as telezh
        ,sum(case when t.oprt_type_id in (14, 30) and art_grp_lvl_0_id in (14257, 1594) and lower(b.name) like '%поддон%'                                        then qnty else 0 end) as pddn
        ,sum(case when t.oprt_type_id in (14, 30) and art_grp_lvl_0_id in (14257, 1594) and (lower(b.name) like '%термобок%' or lower(b.name) like '%термочех%') then qnty else 0 end) as trmbks
    from prd_vd_dm.v_oprt_art_agg_01 t
    join t_whs whs on whs.whs_id = t.whs_id
    join v_art_ext b on b.art_id = t.art_id
    where day_id between date '2026-04-01' and date '2026-04-30'
      and t.src_system_id   = 1
      and oprt_type_id     in (14, 30)
      and art_grp_lvl_0_id in (14257, 1594)
    group by 1
) with data primary index (whs_id) on commit preserve rows;

-- ─── ИТОГ: все драйверы за апрель по трём точкам ─────────────────────
select a.whs_id
    ,a.name
    ,date '2026-04-01' as day_id
    ,a.work_time_begin
    ,a.work_time_end
    ,a.hours_of_work
    ,indic.opsum
    ,indic.txn_cnt
    ,indic.txn_block_change_cnt
    ,indic.fact_sales_days
    ,sku.sku_frov_in_rest
    ,sku.sku_other_in_rest
    ,sku.tabak_sku_in_txn_sale
    ,sku.prod_q
    ,sku.prod_bakery_q
    ,sku.prod_hotdog_q
    ,sku.prod_kulinar_q
    ,sku.prod_fri_q
    ,sku.prod_grill_q
    ,sku.prod_cofee_q
    ,sku.txn_with_souvenir
    ,u.utilppsmd_frov_op_cnt
    ,u.utilppsmd_op_cnt
    ,ob.cnt_site
    ,ob.cnt_site_kso
    ,ob.cnt_site_kso2
    ,ob.cnt_site_stellag
    ,ob.cnt_site_dmp
    ,ob.cnt_site_hg
    ,ob.cnt_site_lar
    ,ob.cnt_site_bonet
    ,ob.cnt_site_other_ho
    ,txns.standartkass_sale
    ,cast (case when l.whs_id is null then txns.standartkass_sale*0.6
                else txns.standartkass_sale*(cast (l.with_card as float)/l.all_) end as integer) as loyalty_txn
    ,txns.kso_sale
    ,txns.standartkass_sale_cash
    ,txns.big_kupur
    ,txns.loter_sale
    ,txns.standartkass_vozvrat
    ,txns.avtoriz
    ,ec.online_txn
    ,ec.ecom_qnty
    ,ec.order_cnt
    ,ec1.online_sku
    ,ec1.weight_online_sku
    ,p.alco_qnty
    ,p.alco_sku
    ,p.moroz_qnty
    ,p.moroz_sku
    ,p.frov_qnty
    ,p.frov_sku
    ,p.tobaco_qnty
    ,p.tobaco_sku
    ,p.local_qnty
    ,p.local_sku
    ,p.skoroport_qnty
    ,p.skoroport_sku
    ,p.rest_assort_qnty
    ,p.rest_assort_sku
    ,p.srp_cnt
    ,sbp.sbp_txn
    ,cr.corr_txn
    ,ban.bananas_kor
    ,am.am_cnt
    ,cen.print_cnt_manual
    ,cen.print_cnt_auto
    ,po.telezh
    ,po.pddn
    ,po.trmbks
from t_whs a
left join t_indic      indic on indic.whs_id = a.whs_id
left join t_sku_in_rest sku  on sku.whs_id   = a.whs_id
left join t_utilppsmd  u     on u.whs_id     = a.whs_id
left join t_oborud     ob    on ob.whs_id    = a.whs_id
left join t_txns       txns  on txns.whs_id  = a.whs_id
left join t_prihods    p     on p.whs_id     = a.whs_id
left join t_ecom_q     ec    on ec.whs_id    = a.whs_id
left join t_ecom_q1    ec1   on ec1.whs_id   = a.whs_id
left join t_sbp        sbp   on sbp.whs_id   = a.whs_id
left join t_correction cr    on cr.whs_id    = a.whs_id
left join t_bananas    ban   on ban.whs_id   = a.whs_id
left join t_prih_am    am    on am.whs_id    = a.whs_id
left join t_cenniks    cen   on cen.whs_id   = a.whs_id
left join t_prih_obor  po    on po.whs_id    = a.whs_id
left join store42.loyalty l  on l.whs_id     = a.whs_id
order by a.name;
