
set query_band = 'QUERY_TYPE=ANALYTIC;' update for session;

create multiset table store42.tmp_prihods_all as (
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
    group by
        1,2
) with no data primary index (whs_id, day_id);


-- NOTE: chunking: prihods chunk 1/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 0 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 2/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 1 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 3/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 2 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 4/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 3 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 5/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 4 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 6/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 5 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 7/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 6 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 8/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 7 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 9/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 8 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 10/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 9 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 11/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 10 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 12/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 11 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 13/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 12 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 14/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 13 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 15/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 14 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: HRCORECB chunking: prihods chunk 16/16
insert into store42.tmp_prihods_all
    -- NOTE: Приходы
    select
        a.whs_id
        ,month_id_first_day(to_month_id(a.day_id)) as day_id
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty
                else 0
            end
        ) as alco_qnty -- NOTE: Кол-во шт. в приходе категорий "Вино", "Крепкий алкоголь", "Слабоалкогольные напитки"
        ,sum(case when b.unit_1 = 'кг' then a.qnty else 0 end) as vesovoy_qnty --HRCORECB-касса-4.3: весовой товар (unit_1=кг), исключается из 4.3
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        1173
                        ,17034
                        ,323
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as alco_sku -- HRCORECB-1431 -- Кол-во SKU алкоголя в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty
                else 0
            end
        ) as moroz_qnty -- NOTE: Кол-во шт. в приходе категорий "Замороженная продукция"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16906
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as moroz_sku -- HRCORECB-1431 -- Кол-во SKU заморозки в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty
                else 0
            end
        ) as frov_qnty -- NOTE: Кол-во шт. в приходе категорий "Свежие фрукты" и "Свежие овощи"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        16864
                        ,17241
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as frov_sku -- HRCORECB-1431 -- Кол-во SKU ФРОВ в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    367
                )
                then a.qnty
                else 0
            end
        ) as tobaco_qnty -- NOTE: Кол-во шт. в приходе категорий "Табачные изделия"
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (
                        367
                    )
                    and shb.art_id is null
                    and d.oprt_type_id <> 57
                then 1
                else 0
            end
        ) as tobaco_sku -- HRCORECB-1431 -- Кол-во SKU табака в приходе
        ,sum(
            case
                when d.oprt_type_id = 57
                then a.qnty
                else 0
            end
        ) as local_qnty -- NOTE: Кол-во шт. в приходе от местного поставщика (местный приход)
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as local_sku -- HRCORECB-1431 -- Кол-во SKU локального прихода
        ,sum(
            case
                when b.ltype = 'о'
                then a.qnty
                else 0
            end
        ) as skoroport_qnty -- NOTE: Кол-во шт. в приходе скоропортящихся товаров (тип отборки "охлажденка")
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as skoroport_sku -- HRCORECB-1431 -- Кол-во SKU скоропорта в приходе
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty
                else 0
            end
        ) as rest_assort_qnty -- NOTE: Кол-во шт. в приходе остальных категорий
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and shb.art_id is null
                then 1
                else 0
            end
        ) as rest_assort_sku -- HRCORECB-1431 -- Кол-во SKU остальных категорий
        ,sum(
            case
                when shb.art_id is not null
                then a.qnty / shb.minpart
                else 0
            end
        ) as srp_cnt -- NOTE: Кол-во шоубоксов в приходе
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    1173
                    ,17034
                    ,323
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as alco_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16906
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as moroz_kor -- HRCORECB-1733
        ,sum(
            case
                when b.art_grp_lvl_0_id in (
                    16864
                    ,17241
                )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as frov_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and d.oprt_type_id = 57
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as local_kor -- HRCORECB-1733: эксклюзивно (в algo не используется — local только SKU)
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as skoroport_kor -- HRCORECB-1733: эксклюзивно по приоритету (фикс двойного счёта)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                then a.qnty / nullifzero(
                    case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                )
                else 0
            end
        ) as rest_assort_kor -- HRCORECB-1733
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (1173, 17034, 323)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as alco_kor_eq -- HRCORECB-1733-fill: штук в коробах алко (T(n)=норма·n/m)
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16906)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as moroz_kor_eq -- HRCORECB-1733-fill: штук в коробах заморозка
        ,sum(
            case
                when 1=1
                    and b.art_grp_lvl_0_id in (16864, 17241)
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as frov_kor_eq -- HRCORECB-1733-fill: штук в коробах ФРОВ
        ,sum(
            case
                when 1=1
                    and b.ltype = 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as skoroport_kor_eq -- HRCORECB-1733-fill: штук в коробах скоропорт (эксклюзивно)
        ,sum(
            case
                when 1=1
                    and b.ltype <> 'о'
                    and b.art_grp_lvl_0_id not in (
                        1173
                        ,17034
                        ,323
                        ,16906
                        ,16864
                        ,17241
                        ,367
                    )
                    and d.oprt_type_id <> 57
                    and nullifzero(
                        case
                        when b.min_qnty = 1 then 1
                        when b.min_qnty = 2 then b.rel_2
                        when b.min_qnty = 3 then b.rel_3
                        when b.min_qnty = 4 then b.rel_4
                        when b.min_qnty = 5 then b.rel_5
                    end
                    ) > 1
                then a.qnty / coalesce(fm.m_fill, 11.2)
                else 0
            end
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill: штук в коробах rest_assort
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
    join -- NOTE: Убираем "мусорные" категории
        v_art_ext b
        on 1=1
            and b.art_id = a.art_id
            and b.art_grp_lvl_0_id not in (
                '1876'
                ,'535'
                ,'1916'
                ,'115'
                ,'637'
                ,'1561'
                ,'1266'
                ,'14257'
                ,'1009'
                ,'417'
                ,'1298'
                ,'1594'
                ,'1268'
            )
        left join store42.kch_dict_fill_m fm -- HRCORECB-1733-fill: m_g
            on fm.grp_id = b.art_grp_lvl_0_id
    left join
        store42.kch_dict_shb shb
        on 1=1
            and shb.art_id = a.art_id
    where 1=1
        and d.oprt_type_lvl_0_id = 30 -- NOTE: Тип операции "приход"
        and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1))
        and a.day_id <= month_id_last_day(add_months_id(current_month_id(), -1))
        and mod(a.whs_id, 16) = 15 -- NOTE: Chunking
    group by
        1,2;


-- NOTE: ШАГ 1: spine + ВСЕ left join → volatile kch_data_days_v1
-- NOTE: Снижает AMP CPU/IO skew: тяжёлый full join с indic_forecast вынесен в шаг 2.
-- NOTE: Все 15 left join остаются в одном CTE → анкоры 1733 (prihods.SRP_cnt + prih_obor) не разрываются.
create volatile table kch_data_days_v1 as ( -- NOTE: Собираем итоговую таблицу с данными
    select
        a.whs_id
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
        ,txns.standartkass_items as prod_q -- HRCORECB-1476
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
        ,cast(
            case
                when b.whs_id is null
                then txns.standartkass_sale*0.6
                else txns.standartkass_sale*(cast(b.with_card as float)/b.all_)
            end
            as integer
        ) as loyalty_txn -- NOTE: Кол-во чеков с картой лояльности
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
        ,prihods.vesovoy_qnty --HRCORECB-касса-4.3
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
        ,prihods.alco_kor -- HRCORECB-1733: проброс коробов в spine
        ,prihods.moroz_kor -- HRCORECB-1733
        ,prihods.frov_kor -- HRCORECB-1733
        ,prihods.local_kor -- HRCORECB-1733
        ,prihods.skoroport_kor -- HRCORECB-1733
        ,prihods.rest_assort_kor -- HRCORECB-1733
        ,prihods.alco_kor_eq -- HRCORECB-1733-fill
        ,prihods.moroz_kor_eq -- HRCORECB-1733-fill
        ,prihods.frov_kor_eq -- HRCORECB-1733-fill
        ,prihods.skoroport_kor_eq -- HRCORECB-1733-fill
        ,prihods.rest_assort_kor_eq -- HRCORECB-1733-fill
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
        store42.tmp_prihods_all prihods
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
) with data primary index (whs_id, day_id) on commit preserve rows;

create volatile table kch_data_days_v as (
    select
        a.*
        ,cast(frcst.sum_frcst as float) as sum_frcst
        ,cast(frcst.tnx_qnty_frcst as float) as tnx_qnty_frcst
        ,frcst.ecom_txn_cnt_frcst
        ,frcst.ecom_sum_frcst
        ,frcst.sales_day_cnt_frcst
    from
        kch_data_days_v1 a
    left join
        store42.kch_dict_indic_forecast frcst
        on 1=1
            and frcst.whs_id = a.whs_id
            and frcst.day_id = a.day_id
) with data primary index (whs_id, day_id) on commit preserve rows;

create table store42.kch_data_d_baseline as (
    select
        a.whs_id
        ,a.name
        ,a.day_id
        ,a.work_time_begin
        ,a.work_time_end
        ,a.hours_of_work
        ,a.sales_day_cnt_frcst
        ,coalesce(a.opsum, a.sum_frcst) as opsum1
        ,coalesce(a.txn_cnt, a.tnx_qnty_frcst) as txn_cnt1
        ,cast(txn_cnt1 as float) * 17 / 2 / 8000 as txn_block_change_cnt
        ,coalesce(
            a.sku_frov_in_rest
            ,avg(a.sku_frov_in_rest) over (partition by a.whs_id)
        ) as sku_frov_in_rest
        ,coalesce(
            a.sku_other_in_rest
            ,avg(a.sku_other_in_rest) over (partition by a.whs_id)
        ) as sku_other_in_rest
        ,txn_cnt1 / sum(a.txn_cnt) over (partition by a.whs_id) as pred_traf
        ,opsum1 / sum(a.opsum) over (partition by a.whs_id) as pred_ob

        ,coalesce(
            a.tabak_sku_in_txn_sale
            ,avg(a.tabak_sku_in_txn_sale) over (partition by a.whs_id)
        ) as tabak_sku_in_txn_sale

        ,coalesce(
            a.prod_q
            ,(
                sum(a.prod_q) over (partition by a.whs_id)
                * pred_ob
            )
        ) as prod_q

        ,coalesce(
            a.prod_bakery_q
            ,(
                sum(a.prod_bakery_q) over (partition by a.whs_id)
                * pred_traf
            )
        ) as prod_bakery_q

        ,coalesce(
            a.prod_hotdog_q
            ,(
                sum(a.prod_hotdog_q) over (partition by a.whs_id)
                * pred_traf
            )
        ) as prod_hotdog_q

        ,coalesce(
            a.prod_kulinar_q
            ,(
                sum(a.prod_kulinar_q) over (partition by a.whs_id)
                * pred_traf
            )
        ) as prod_kulinar_q

        ,coalesce(
            a.prod_fri_q
            ,(
                sum(a.prod_fri_q) over (partition by a.whs_id)
                * pred_traf
            )
        ) as prod_fri_q

        ,coalesce(
            a.prod_grill_q
            ,(
                sum(a.prod_grill_q) over (partition by a.whs_id)
                * pred_traf
            )
        ) as prod_grill_q

        ,coalesce(
            a.prod_cofee_q
            ,(
                sum(a.prod_cofee_q) over (partition by a.whs_id)
                * pred_traf
            )
        ) as prod_cofee_q

        ,coalesce(
            a.utilppsmd_frov_op_cnt
            ,avg(a.utilppsmd_frov_op_cnt) over (partition by a.whs_id)
        ) as utilppsmd_frov_op_cnt

        ,coalesce(
            a.utilppsmd_op_cnt
            ,avg(a.utilppsmd_op_cnt) over (partition by a.whs_id)
        ) as utilppsmd_op_cnt
        

        ,a.cnt_site
        ,a.cnt_site_kso
        ,a.cnt_site_kso2
        ,a.cnt_site_stellag
        ,a.cnt_site_dmp
        ,a.cnt_site_hg
        ,a.cnt_site_lar
        ,a.cnt_site_bonet
        ,a.cnt_site_other_ho

        ,coalesce(
            a.standartkass_sale
            ,(
                sum(a.standartkass_sale) over (partition by a.whs_id)
                * pred_traf
            )
        ) as standartkass_sale
        ,coalesce(
            a.loyalty_txn
            ,(
                sum(a.loyalty_txn) over (partition by a.whs_id)
                * pred_traf
            )
        ) as loyalty_txn
        ,coalesce(
            a.kso_sale
            ,(
                sum(a.kso_sale) over (partition by a.whs_id)
                * pred_traf
            )
        ) as kso_sale
        ,coalesce(
            a.standartkass_sale_cash
            ,(
                sum(a.standartkass_sale_cash) over (partition by a.whs_id)
                * pred_traf
            )
        ) as standartkass_sale_cash
        ,coalesce(
            a.big_kupur
            ,(
                sum(a.big_kupur) over (partition by a.whs_id)
                * pred_ob
            )
         ) as big_kupur
        ,coalesce(
            a.loter_sale
            ,(
                sum(a.loter_sale) over (partition by a.whs_id)
                * pred_traf
            )
        ) as loter_sale
        ,coalesce(
            a.standartkass_vozvrat
            ,(
                sum(a.standartkass_vozvrat) over (partition by a.whs_id)
                * pred_traf
            )
        ) as standartkass_vozvrat
        ,coalesce(
            a.avtoriz
            ,avg(a.avtoriz) over (partition by a.whs_id)
        ) as avtoriz
        ,coalesce(
            a.online_txn
            ,avg(a.online_txn) over (partition by a.whs_id)
        ) as online_txn
        ,coalesce(
            a.ecom_qnty
            ,avg(a.ecom_qnty) over (partition by a.whs_id)
        ) as ecom_qnty
        ,coalesce(
            a.order_cnt
            ,avg(a.order_cnt) over (partition by a.whs_id)
        ) as order_cnt
        ,coalesce(
            a.online_sku
            ,avg(a.online_sku) over (partition by a.whs_id)
        ) as online_sku
        ,coalesce(
            a.weight_online_sku
            ,avg(a.weight_online_sku) over (partition by a.whs_id)
        ) as weight_online_sku
        ,coalesce(
            a.txn_with_souvenir
            ,(
                sum(a.txn_with_souvenir) over (partition by a.whs_id)
                * pred_traf
            )
         ) as txn_with_souvenir
        ,coalesce(
            a.alco_qnty
            ,(
                sum(a.alco_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as alco_qnty
        ,coalesce(
            a.vesovoy_qnty
            ,(
                sum(a.vesovoy_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as vesovoy_qnty --HRCORECB-касса-4.3
        ,coalesce(
            a.alco_sku
            ,avg(a.alco_sku) over (partition by a.whs_id)
        ) as alco_sku
        ,coalesce(
            a.moroz_qnty
            ,(
                sum(a.moroz_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as moroz_qnty
        ,coalesce(
            a.moroz_sku
            ,avg(a.moroz_sku) over (partition by a.whs_id)
        ) as moroz_sku
        ,coalesce(
            a.frov_qnty
            ,(
                sum(a.frov_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as frov_qnty
        ,coalesce(
            a.frov_sku
            ,avg(a.frov_sku) over (partition by a.whs_id)
        ) as frov_sku
        ,coalesce(
            a.tobaco_qnty
            ,(
                sum(a.tobaco_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as tobaco_qnty
        ,coalesce(
            a.tobaco_sku
            ,avg(a.tobaco_sku) over (partition by a.whs_id)
        ) as tobaco_sku
        ,coalesce(
            a.local_qnty
            ,(
                sum(a.local_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as local_qnty
        ,coalesce(
            a.local_sku
            ,avg(a.local_sku) over (partition by a.whs_id)
        ) as local_sku
        ,coalesce(
            a.skoroport_qnty
            ,(
                sum(a.skoroport_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as skoroport_qnty
        ,coalesce(
            a.skoroport_sku
            ,avg(a.skoroport_sku) over (partition by a.whs_id)
        ) as skoroport_sku
        ,coalesce(
            a.rest_assort_qnty
            ,(
                sum(a.rest_assort_qnty) over (partition by a.whs_id)
                * pred_ob
            )
        ) as rest_assort_qnty
        ,coalesce(
            a.rest_assort_sku
            ,avg(a.rest_assort_sku) over (partition by a.whs_id)
        ) as rest_assort_sku
        ,coalesce(
            a.srp_cnt
            ,(
                sum(a.srp_cnt) over (partition by a.whs_id)
                * pred_ob
            )
        ) as srp_cnt
        ,coalesce(
            a.alco_kor
            ,(
                sum(a.alco_kor) over (partition by a.whs_id)
                * pred_ob
            )
        ) as alco_kor -- HRCORECB-1733
        ,coalesce(
            a.moroz_kor
            ,(
                sum(a.moroz_kor) over (partition by a.whs_id)
                * pred_ob
            )
        ) as moroz_kor -- HRCORECB-1733
        ,coalesce(
            a.frov_kor
            ,(
                sum(a.frov_kor) over (partition by a.whs_id)
                * pred_ob
            )
        ) as frov_kor -- HRCORECB-1733
        ,coalesce(
            a.local_kor
            ,(
                sum(a.local_kor) over (partition by a.whs_id)
                * pred_ob
            )
        ) as local_kor -- HRCORECB-1733
        ,coalesce(
            a.skoroport_kor
            ,(
                sum(a.skoroport_kor) over (partition by a.whs_id)
                * pred_ob
            )
        ) as skoroport_kor -- HRCORECB-1733
        ,coalesce(
            a.rest_assort_kor
            ,(
                sum(a.rest_assort_kor) over (partition by a.whs_id)
                * pred_ob
            )
        ) as rest_assort_kor -- HRCORECB-1733
        ,coalesce(
            a.alco_kor_eq
            ,(
                sum(a.alco_kor_eq) over (partition by a.whs_id)
                * pred_ob
            )
        ) as alco_kor_eq -- HRCORECB-1733-fill
        ,coalesce(
            a.moroz_kor_eq
            ,(
                sum(a.moroz_kor_eq) over (partition by a.whs_id)
                * pred_ob
            )
        ) as moroz_kor_eq -- HRCORECB-1733-fill
        ,coalesce(
            a.frov_kor_eq
            ,(
                sum(a.frov_kor_eq) over (partition by a.whs_id)
                * pred_ob
            )
        ) as frov_kor_eq -- HRCORECB-1733-fill
        ,coalesce(
            a.skoroport_kor_eq
            ,(
                sum(a.skoroport_kor_eq) over (partition by a.whs_id)
                * pred_ob
            )
        ) as skoroport_kor_eq -- HRCORECB-1733-fill
        ,coalesce(
            a.rest_assort_kor_eq
            ,(
                sum(a.rest_assort_kor_eq) over (partition by a.whs_id)
                * pred_ob
            )
        ) as rest_assort_kor_eq -- HRCORECB-1733-fill
        ,coalesce(
            a.sbp_txn
            ,(
                sum(a.sbp_txn) over (partition by a.whs_id)
                * pred_traf
            )
        ) as sbp_txn
        ,coalesce(
            a.corr_txn
            ,(
                sum(a.corr_txn) over (partition by a.whs_id)
                * pred_traf
            )
        ) as corr_txn
        ,coalesce(
            a.bananas_kor
            ,(
                sum(a.bananas_kor) over (partition by a.whs_id)
                * pred_ob
            )
        ) as bananas_kor
        ,coalesce(
            a.am_cnt
            ,avg(a.am_cnt) over (partition by a.whs_id)
        ) as am_cnt
        ,coalesce(
            a.print_cnt_manual
            ,avg(a.print_cnt_manual) over (partition by a.whs_id)
        ) as print_cnt_manual
        ,coalesce(
            a.print_cnt_auto
            ,avg(a.print_cnt_auto) over (partition by a.whs_id)
        ) as print_cnt_auto
        ,coalesce(
            a.telezh
            ,(
                sum(a.telezh) over (partition by a.whs_id)
                * pred_ob
            )
        ) as telezh
        ,coalesce(
            a.pddn
            ,(
                sum(a.pddn) over (partition by a.whs_id)
                * pred_ob
            )
        ) as pddn
        ,coalesce(
            a.trmbks
            ,(
                sum(a.trmbks) over (partition by a.whs_id)
                * pred_ob
            )
        ) as trmbks
    from
        kch_data_days_v a
) with data primary index (whs_id, day_id);

drop table store42.tmp_prihods_all;
drop table store42.tmp_whs_all;
