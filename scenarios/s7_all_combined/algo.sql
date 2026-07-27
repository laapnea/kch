set query_band = 'QUERY_TYPE=ANALYTIC;' update for session;

with
    activity_chr as (
        select
            a.name
            ,a.whs_id
            ,a.day_id
            ,to_month_id(a.day_id) as month_id
            ,b.gr
            ,b.id_gr
            ,b.pr
            ,b.id_pr
            ,b.op
            ,b.id_op
            ,b.act
            ,b.act_id
            ,b.dr
            ,b.time_sec
            ,b.time_sh
            ,b.dr_itog
            ,b.dr_name
            ,c.open_dt
            ,c.square_trade
            ,c.square_total
            ,nullifzero(a.opsum1) as opsum
            ,nullifzero(a.txn_cnt1) as txn_cnt
            ,a.prod_bakery_q
            ,a.prod_hotdog_q
            ,a.prod_kulinar_q
            ,a.prod_fri_q
            ,a.prod_grill_q
            ,a.prod_cofee_q
            ,a.sku_frov_in_rest
            ,a.sku_other_in_rest
            ,a.hours_of_work
            ,c.reload_whs_name
            ,a.online_txn
            ,a.ecom_qnty
            ,a.online_sku
            ,a.weight_online_sku
            ,a.order_cnt
            ,month_id_last_day(month_id) - month_id_first_day(month_id) + 1 as sales_days_cnt
            ,a.sales_day_cnt_frcst
            ,a.tabak_sku_in_txn_sale
            ,a.prod_q
            ,case
                when b.act_id in (
                    142
                    ,143
                    ,144
                    ,145
                    ,146
                    ,147
                    ,148
                    ,149
                    ,150
                    ,151
                    ,152
                    ,153
                    ,154
                    ,155
                    ,156
                    ,157
                    ,158
                    ,159
                    ,160
                    ,161
                    ,162
                    ,163
                    ,164
                    ,165
                    ,166
                    ,167
                    ,168
                    ,169
                    ,170
                    ,171
                    ,172
                    ,173
                    ,174
                    ,175
                    ,176
                    ,177
                    ,178
                    ,179
                    ,180
                    ,181
                    ,182
                    ,183
                    ,184
                    ,185
                    ,186
                    ,187
                    ,188
                    ,189
                    ,190
                    ,191
                    ,192
                    ,193
                    ,194
                    ,195
                    ,196
                    ,197
                    ,198
                    ,199
                    ,200
                    ,201
                    ,202
                    ,203
                    ,204
                    ,205
                    ,206
                    ,207
                    ,208
                    ,209
                    ,210
                    ,242
                    ,243
                    ,244
                    ,245
                    ,246
                    ,247
                    ,248
                    ,249
                    ,260
                    ,262
                    ,263
                    ,264
                    ,265
                    ,266
                    ,267
                    ,268
                    ,269
                    ,270
                )
                then b.time_sec * 0

                when b.act_id = 211
                then b.time_sec * a.alco_qnty

                when b.act_id in (
                    212
                    ,214
                    ,215
                )
                then b.time_sec * a.alco_sku

                when b.act_id = 213
                then b.time_sec * a.alco_sku + 80.0 * a.alco_kor_eq -- HRCORECB-1733: T(n)=норма·n/m вшита (норма 80, алко; m_g — медиана группы (kch_dict_fill_m))

                when b.act_id = 216
                then b.time_sec * a.am_cnt

                when b.act_id in (
                    217
                    ,311
                )
                then b.time_sec * (a.telezh + a.pddn + a.trmbks)
                
                when b.act_id = 218
                then b.time_sec * a.avtoriz
                
                when b.act_id = 219
                then 0 + 307 * a.avtoriz

                when b.act_id in (
                    220
                    ,221
                    ,222
                    ,226
                    ,227
                )
                then 0 * a.avtoriz

                when b.act_id = 223
                then 10 * a.avtoriz

                when b.act_id = 224
                then 74 * a.avtoriz

                when b.act_id = 225
                then 24 * a.avtoriz

                when b.act_id = 228
                then b.time_sec * a.bananas_kor

                when b.act_id = 229
                then b.time_sec * a.big_kupur

                when b.act_id in (
                    230
                    ,231
                )
                then b.time_sec * a.cnt_site

                when b.act_id in (
                    232
                    ,233
                    ,234
                    ,235
                    ,236
                )
                then b.time_sec * (a.cnt_site_dmp + a.cnt_site_stellag)

                when b.act_id = 237
                then b.time_sec * (a.cnt_site_hg + a.cnt_site_bonet)

                when b.act_id = 238
                then b.time_sec * a.corr_txn

                when b.act_id in (
                    240
                    ,241
                )
                then b.time_sec * a.frov_sku

                when b.act_id = 239
                then b.time_sec * a.frov_sku + 53.6 * a.frov_kor_eq -- HRCORECB-1733: T(n)=норма·n/m вшита (норма 53.6, ФРОВ; m_g)

                when b.act_id = 250
                then b.time_sec * a.local_qnty

                when b.act_id in (
                    251
                    ,253
                    ,254
                )
                then b.time_sec * a.local_sku

                when b.act_id = 252
                then b.time_sec * a.local_sku -- HRCORECB-1733: местный приход — только SKU, БЕЗ перехода SKU→короб (короб-добавка убрана)

                when b.act_id = 255
                then b.time_sec * a.loter_sale

                when b.act_id = 256
                then b.time_sec * a.loyalty_txn

                when b.act_id in (
                    258
                    ,259
                )
                then b.time_sec * a.moroz_sku

                when b.act_id = 257
                then b.time_sec * a.moroz_sku + 66.4 * a.moroz_kor_eq -- HRCORECB-1733: T(n)=норма·n/m вшита (норма 66.4, заморозка; m_g)

                when b.act_id = 261
                then (
                    (
                        404.42
                        + (32.76 * (a.ecom_qnty / cast(nullifzero(a.online_sku) as float)))
                        + (20.82 * (a.online_sku / cast(nullifzero(a.order_cnt) as float)))
                        + (14.79 * (a.weight_online_sku / cast(nullifzero(a.order_cnt) as float)))
                        + (104.34 * 0.16)
                        - (338.2 * 0.8)
                    )
                    * a.order_cnt
                )

                when b.act_id in (
                    271
                    ,272
                    ,273
                )
                then b.time_sec * a.print_cnt_auto

                when b.act_id in (
                    274
                    ,275
                    ,276
                    ,277
                )
                then b.time_sec * a.print_cnt_manual

                when b.act_id = 278
                then 4.3 * a.prod_q + (b.time_sec - 4.3) * a.prod_q * coalesce(cast(a.alco_qnty + a.tobaco_qnty + a.vesovoy_qnty as float) / nullifzero(a.alco_qnty + a.tobaco_qnty + a.moroz_qnty + a.frov_qnty + a.local_qnty + a.skoroport_qnty + a.rest_assort_qnty), 0) --HRCORECB-касса-4.3: 4.3 сек/шт кроме алко+табак+весовой(unit_1=кг)

                when b.act_id = 279
                then b.time_sec * a.rest_assort_qnty

                when b.act_id in (
                    280
                    ,282
                    ,283
                )
                then b.time_sec * a.rest_assort_sku

                when b.act_id = 281
                then b.time_sec * a.rest_assort_sku + 73.1 * a.rest_assort_kor_eq -- HRCORECB-1733: T(n)=норма·n/m вшита (норма 73.1, товар РЦ; m_g)

                when b.act_id in (
                    284
                    ,285
                    ,286
                    ,287
                    ,288
                    ,289
                    ,290
                )
                then b.time_sec * sales_days_cnt -- NOTE: Monthly: +N дней

                when b.act_id = 291
                then b.time_sec * a.sbp_txn

                when b.act_id = 292
                then b.time_sec * a.skoroport_qnty

                when b.act_id in (
                    294
                    ,295
                )
                then b.time_sec * a.skoroport_sku

                when b.act_id = 293
                then b.time_sec * a.skoroport_sku + 14.6 * a.skoroport_kor_eq -- HRCORECB-1733: скоропорт норма 14.6 (СЫРОЕ хроно нормокарты «Выкладка скоропорта», Лига 1; было 40 реш.), T(n)=норма·n/m вшита (m_g)

                when b.act_id = 296
                then b.time_sec * 3 * a.sku_frov_in_rest

                when b.act_id in (
                    297
                    ,298
                )
                then b.time_sec * a.sku_other_in_rest / sales_days_cnt
                when b.act_id = 299
                then b.time_sec * a.txn_with_souvenir

                when b.act_id in (
                    300
                    ,301
                )
                then b.time_sec * a.srp_cnt

                when b.act_id = 302
                then b.time_sec * (a.standartkass_sale - a.standartkass_sale_cash - a.sbp_txn)

                when b.act_id in (
                    303
                    ,304
                    ,305
                    ,306
                )
                then b.time_sec * a.standartkass_sale

                when b.act_id in (
                    307
                    ,308
                )
                then b.time_sec * a.standartkass_sale_cash

                when b.act_id = 309
                then b.time_sec * a.standartkass_vozvrat

                when b.act_id = 310
                then b.time_sec * a.tabak_sku_in_txn_sale

                when b.act_id = 312
                then b.time_sec * a.tobaco_qnty

                when b.act_id = 313
                then b.time_sec * a.tobaco_sku

                when b.act_id = 314
                then b.time_sec * a.txn_block_change_cnt

                when b.act_id in (
                    315
                    ,316
                    ,317
                    ,318
                    ,319
                )
                then b.time_sec * a.utilppsmd_frov_op_cnt

                when b.act_id in (
                    320
                    ,321
                    ,322
                )
                then b.time_sec * a.utilppsmd_op_cnt
            end as chr
            ,sum(
                case
                    when 1=0
                        or b.dr_name = '0'
                        or (1=1
                            and b.dr = 'Ситуация'
                            and b.gr = 'Контроль качества'
                        )
                        or b.act_id in (
                            211
                            ,250
                            ,279
                            ,292
                        )
                    then 0
                    else chr
                end
            ) over (partition by a.whs_id, a.day_id) as chr_opsum
           
             ,sum(
                case
                    when 1=0
                        or b.dr_name = '0'
                        or (1=1
                            and b.dr = 'Ситуация'
                            and b.gr = 'Контроль качества'
                        )
                        or b.act_id in (
                            211
                            ,250
                            ,279
                            ,292
                        )
                    then 0
                    else b.time_sh
                end
            ) over (partition by a.whs_id, a.day_id) as util_time_sh
            ,a.kso_sale * 93.44 * 0.2504 as kso_chr
        from
            store42.kch_data_d_baseline a
        join
            store42.chrono_1 b
            on 1=1
                and 1=1 --FIXME
        join
            v_whs c
            on 1=1
                and c.whs_id = a.whs_id
        where 1=1
            and b.gr <> 'Выпечка и кулинария'
            and b.id_op <> 46
            and b.act_id not in (
                229
                ,237
                ,274
                ,275
                ,276
                ,277
                ,303
                ,220
                ,221
                ,222
                ,260
                ,262
                ,263
                ,264
                ,265
                ,266
                ,267
                ,268
                ,269
                ,270
                ,300
                ,154
                ,315
                ,318
                ,309
                ,150
                ,151
                ,163
                ,164
                ,203
                ,204
                ,271
            )
            and a.day_id >= month_id_first_day(add_months_id(current_month_id(), -1)) 
            and a.day_id <= month_id_last_day(add_months_id(current_month_id(), 1))
    ),

    activity_fte as (
        select
            a.name
            ,a.whs_id
            ,a.day_id
            ,a.month_id
            ,a.sales_days_cnt
            ,a.sales_day_cnt_frcst
            ,a.gr
            ,a.id_gr
            ,a.pr
            ,a.id_pr
            ,a.op
            ,a.id_op
            ,a.act
            ,a.act_id
            ,a.dr
            ,a.time_sec
            ,a.time_sh
            ,a.dr_itog
            ,a.dr_name
            ,a.util_time_sh
            ,a.txn_cnt
            ,a.prod_bakery_q as prod_b_frcst
            ,a.prod_cofee_q as prod_cofee_frcst
            ,a.prod_hotdog_q as prod_hotdog_frcst
            ,a.prod_fri_q as prod_fri_frcst
            ,a.prod_kulinar_q as prod_kulinar_frcst
            ,a.prod_grill_q as prod_grill_frcst
            ,a.open_dt
            ,a.sku_frov_in_rest
            ,a.sku_other_in_rest
            ,a.sku_frov_in_rest + a.sku_other_in_rest as sku_in_rest
            ,a.hours_of_work
            ,a.online_txn
            ,a.ecom_qnty
            ,a.online_sku
            ,a.weight_online_sku
            ,a.order_cnt
            ,adms.add_cnt
            ,adms.vursh
            ,a.tabak_sku_in_txn_sale
            ,a.prod_q
            ,case
                when 1=1
                    and a.day_id - bkt.dt < 90
                    and a.day_id - bkt.dt > 0
                then 2
                when prod_b_frcst >= 350
                then 2
                when prod_b_frcst >= 100
                then 1.29
                when prod_b_frcst < 100 -- FIXME: Условие покрывается else
                then 0
                else 0
            end as bakery_fte
            ,case
                when 1=1
                    and prod_b_frcst >= 600
                    and prod_cofee_frcst >= 30
                then 0.1
                when 1=1
                    and prod_b_frcst >= 100
                    and prod_cofee_frcst >= 50
                then 0.1
                else 0
            end as coffee_fte
            ,case
                when 1=1
                    and prod_b_frcst >= 600
                    and prod_hotdog_frcst >= 15
                then 0.2
                when 1=1
                    and prod_b_frcst >= 100
                    and prod_hotdog_frcst >= 30
                then 0.2
                else 0
            end as hotdog_fte
            ,case
                when 1=1
                    and prod_b_frcst >= 600
                    and prod_fri_frcst >= 15
                then 0.2
                when 1=1
                    and prod_b_frcst >= 100
                    and prod_fri_frcst >= 30
                then 0.2
                else 0
            end as fri_fte
            ,a.chr
            ,a.kso_chr
            ,a.chr_opsum
            ,a.opsum
            ,a.kso_chr / 60 / 60 / 180 as kso_fte
            ,a.chr_opsum / 60 / 60 / 180 + kso_fte as all_fte
            ,adms.td_cnt + adms.st_pr_cnt as adms_cnt
            ,case
                when (1=0
                    or a.hours_of_work < 21
                    or adms.lg in (3,4)
                )
                then (
                    0.28 / cast(a.sales_days_cnt as float)
                    + coalesce(adms.td_cnt, 2) * 0.4 / cast(a.sales_days_cnt as float)
                    + coalesce(adms.st_pr_cnt, 2) * 0.67 / cast(a.sales_days_cnt as float)
                )
                when (1=1
                    and a.hours_of_work >= 21
                    and adms.lg = 2
                )
                then (
                    0.28 / cast(a.sales_days_cnt as float)
                    + coalesce(adms.td_cnt,2) * 0.4 / cast(a.sales_days_cnt as float)
                    + greatest(coalesce(adms.st_pr_cnt, 2) - 1,0) * 0.67 / cast(a.sales_days_cnt as float)
                )
                else (
                    0.28 / cast(a.sales_days_cnt as float)
                    + coalesce(adms.td_cnt,2) * 0.4 / cast(a.sales_days_cnt as float)
                    + greatest(coalesce(adms.st_pr_cnt, 2) - 2,0) * 0.67 / cast(a.sales_days_cnt as float)
                )
            end admin_fte1
            ,case
                when dov.whs_id is null
                then admin_fte1 - 0.21 / a.sales_days_cnt
                else admin_fte1
            end as admin_fte
            ,all_fte - admin_fte as itog_fte
            ,case
                when a.dr_name = 'fte_cnt'
                then itog_fte * a.time_sec / 2
                when 1=0
                    or a.dr_name = '0'
                    or (1=1
                        and a.dr = 'Ситуация'
                        and a.gr = 'Контроль качества'
                    )
                    or a.act_id in (
                        211
                        ,250
                        ,279
                        ,292
                    ) and a.act_id in (
                        145
                        ,155
                        ,156
                        ,159
                        ,160
                        ,162
                        ,168
                        ,169
                        ,171
                        ,172
                        ,173
                        ,177
                        ,178
                        ,182
                        ,183
                        ,184
                        ,187
                        ,188
                        ,189
                        ,190
                        ,193
                        ,195
                        ,196
                        ,197
                        ,201
                        ,202
                        ,205
                        ,206
                        ,208
                        ,212
                        ,232
                        ,235
                        ,251
                        ,260
                        ,280
                        ,297
                        ,313
                        ,315
                        ,316
                        ,317
                        ,318
                        ,319
                        ,320
                        ,321
                        ,322
                    )
                then a.chr_opsum * a.time_sh
                when 1=0
                    or a.dr_name = '0'
                    or (1=1
                        and a.dr = 'Ситуация'
                        and a.gr = 'Контроль качества'
                    )
                    or a.act_id in (
                        211
                        ,250
                        ,279
                        ,292
                    )
                then a.chr_opsum * a.time_sh
                else a.chr
            end as chr_f
            ,sum(chr_f) over (partition by a.whs_id, a.day_id) as chr_sum
            ,chr_f / (chr_sum) as chr_sh
            ,(
                chr_f
                - (admin_fte * chr_sh * 180 * 60 * 60)
                + (a.kso_chr * chr_sh)
            ) as chr_itog
            ,chr_itog / 180 / 60 / 60 as fte_itog
        from
            activity_chr a
        left join
            store42.adms_42_1 adms
            on 1=1
                and adms.whs_id = a.whs_id
        left join
            store42.bakery_dt20 bkt
            on 1=1
                and bkt.whs_id = a.whs_id
        left join
            store42.dov
            on dov.whs_id = a.whs_id
    ),

    store_day_agg as (
        select
            a.whs_id
            ,a.day_id
            ,avg(a.sales_days_cnt) as sales_days_cnt
            ,avg(a.sales_day_cnt_frcst) as sales_day_cnt_frcst
            ,sum(a.chr_itog) as chr_itog
            ,avg(a.kso_fte) as kso_fte
            ,avg(a.bakery_fte) as bakery_fte
            ,avg(a.fri_fte) as fri_fte
            ,avg(a.hotdog_fte) as hotdog_fte
            ,avg(a.coffee_fte) as coffee_fte
            ,avg(a.sku_in_rest) as sku_in_rest
            ,avg(a.sku_frov_in_rest) as sku_frov_in_rest
            ,avg(a.sku_other_in_rest) as sku_other_in_rest
            ,avg(a.opsum) as opsum
            ,avg(a.hours_of_work) as hours_of_work
            ,avg(a.online_sku) as online_sku
            ,avg(a.ecom_qnty) as ecom_qnty
            ,avg(a.online_txn) as online_txn
            ,avg(a.weight_online_sku) as weight_online_sku
            ,avg(a.order_cnt) as order_cnt
            ,avg(a.add_cnt) as add_cnt
            ,avg(a.txn_cnt) as txn_cnt
            ,avg(a.prod_b_frcst) as prod_b_frcst
            ,avg(a.vursh) as vursh
            ,avg(a.admin_fte) as admin_fte
            ,avg(a.tabak_sku_in_txn_sale) as tabak_sku_in_txn_sale
            ,avg(a.prod_q) as prod_q
            ,avg(a.prod_hotdog_frcst) as prod_hotdog_frcst
            ,avg(a.prod_cofee_frcst) as prod_cofee_frcst
            ,avg(a.prod_fri_frcst) as prod_fri_frcst
            ,avg(a.prod_kulinar_frcst) as prod_kulinar_frcst
            ,avg(a.prod_grill_frcst) as prod_grill_frcst
            ,sum(
                case
                    when a.act_id in (
                        165
                        ,260
                        ,261
                        ,262
                        ,263
                        ,264
                        ,265
                        ,266
                        ,267
                        ,268
                        ,269
                        ,270
                    )
                    then a.chr_itog
                    else 0
                end
            ) as ecom_chr
        from
            activity_fte a
        group by
            1,2
    ),

    store_fte as (
        select
            a.whs_id
            ,to_month_id(a.day_id) as month_id
            ,a.day_id
            ,c.name
            ,c.code
            ,sum(
                case
                    when month_id = add_months_id(current_month_id(), -1) 
                    then a.sales_day_cnt_frcst
                    else 0
                end
            ) over (partition by a.whs_id) as sales_days_cnt_last_month
            ,sum(
                case
                    when month_id = current_month_id() then a.sales_day_cnt_frcst
                    else 0
                end
            ) over (partition by a.whs_id) as sales_days_cnt_current_month
            ,a.sales_day_cnt_frcst
            ,a.sales_days_cnt
            ,case
                when month_id = current_month_id()
                then a.sales_days_cnt - extract(day from date)
                else 0
            end as rem_days
            ,c.region_mnfrmt
            ,c.branch_mnfrmt
            ,a.ecom_qnty
            ,a.online_sku
            ,a.weight_online_sku
            ,a.order_cnt
            ,a.ecom_chr / 60 / 60 / 180 as fte_ecom
            ,a.bakery_fte / a.sales_days_cnt as bakery_fte
            ,a.fri_fte / a.sales_days_cnt as fri_fte
            ,a.hotdog_fte / a.sales_days_cnt as hotdog_fte
            ,a.coffee_fte / a.sales_days_cnt as coffee_fte
            ,a.hours_of_work
            ,a.sku_in_rest as sku_in_stock
            ,b.sku_cnt
            ,b.fte / a.sales_days_cnt as sku_fte
            ,d.rto_cnt
            ,d.fte / a.sales_days_cnt as rto_fte
            ,(sku_fte + rto_fte) as fte_shkala
            ,a.chr_itog
            ,a.chr_itog - a.ecom_chr as chr
            ,c.subfrmt
            ,a.chr_itog / 60 / 60 / 180 as fte_itog1
            ,a.admin_fte
            ,(chr + a.ecom_chr) / 60 / 60 / 180 as fte_itog2
            ,a.kso_fte
            ,zeroifnull(a.add_cnt) / a.sales_days_cnt as add_cnt1
            ,zeroifnull(a.vursh) / 180 as vursh1
            ,fte_itog2 + add_cnt1 + vursh1 as fte_itog3
        from
            store_day_agg a
        join
            v_whs c
            on 1=1
                and c.whs_id = a.whs_id
        left join
            store42.adms_42_1 adms
            on 1=1
                and adms.whs_id = a.whs_id
        left join
            store42.kch_sku b
            on 1=1
                and b.sku_cnt < a.sku_in_rest
                and b.sku_cnt + 100 >= a.sku_in_rest
        left join
            store42.kch_rto d
            on 1=1
                and d.rto_cnt < (a.opsum * a.sales_days_cnt / (1 + 0.1009))
                and d.rto_cnt + 100000 >= (a.opsum * a.sales_days_cnt / (1 + 0.1009))
                -- Left join store42.kch_data_d_baseline as ff on ff.whs_id=a.whs_id and ff.day_id=a.day_id --FIXME: Надо убрать, если не несет ценности
        where 1=1
            and month_id = add_months_id(current_month_id(),-1)
    )

select
    a.whs_id
    ,a.name
    ,a.code
    ,a.day_id
    ,a.fte_itog3
from
    store_fte a
