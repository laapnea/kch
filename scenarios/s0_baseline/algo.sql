-- ===================================================================
-- Сценарий: s0_baseline  —  algo.sql (ЭТАЛОН, без правок)
-- ===================================================================
-- Сжигает retro_test45_d_baseline → FTE на магазин (fte_itog3).
-- Все 5 правок 2026Q2 в этом сценарии выключены.
-- ===================================================================

set query_band = 'QUERY_TYPE=ANALYTIC;' update for session;

select a.whs_id
    ,name
    ,code
    ,day_id
    -- магазины с 0 дней продаж: sales_days_div = NULL по цепочке → 0, как в проде
    ,zeroifnull (a.fte_itog3) as fte_itog3
    -- ─── раскладка FTE: для сверки с прод-витриной t_store_staff_pstn_fte_calc_ft ───
    -- Без неё видно ЧТО разошлось, но не ГДЕ (еком / кулинары / админы / шкала).
    -- Всё уже посчитано во внутреннем запросе, здесь только пробрасываем наружу.
    ,zeroifnull (a.fte_ecom)   as fte_ecom    --прод: online_order_clct_fte_qnty
    ,zeroifnull (a.bakery_fte) as bakery_fte  --прод: bakery_fte_qnty
    ,zeroifnull (a.fri_fte)    as fri_fte     --прод: fry_fte_qnty
    ,zeroifnull (a.hotdog_fte) as hotdog_fte  --прод: hotdog_fte_qnty
    ,zeroifnull (a.coffee_fte) as coffee_fte  --прод: coffee_fte_qnty
    ,zeroifnull (a.admin_fte)  as admin_fte   --вычитается из РП; отдельной колонки в проде нет
    ,zeroifnull (a.kso_fte)    as kso_fte     --интервенции в чек КСО
    ,zeroifnull (a.add_cnt1)   as add_fte     --прод: add_staff_fte_qnty (доп. штат ГК)
    ,zeroifnull (a.vursh1)     as vursh_fte   --прод: vursh_fte_qnty
    ,zeroifnull (a.fte_itog1)  as fte_itog1   --chr_itog/180ч
    ,zeroifnull (a.fte_itog2)  as fte_itog2   --то же, разложенное на chr + ecom_chr
    ,zeroifnull (a.sku_fte)    as sku_fte     --прод: dflt_sku_fte_qnty
    ,zeroifnull (a.rto_fte)    as rto_fte     --прод: dflt_rto_fte_qnty
    ,zeroifnull (a.fte_shkala) as fte_shkala  --прод: dflt_fte_qnty (в fte_itog3 НЕ входит)
    ,a.sku_cnt                                --прод: dflt_sku_cnt (null = вне шкалы)
    ,a.rto_cnt                                --прод: dflt_rto_amt (null = вне шкалы)
    ,a.chr_itog                               --хронометраж за месяц, секунды
    -- ─── контекст магазина ───
    ,a.subfrmt
    ,a.region_mnfrmt
    ,a.branch_mnfrmt
    ,a.hours_of_work
    ,a.sales_day_cnt_frcst                    --знаменатель FTE (дни с продажами)
    ,a.sales_days_cnt                         --календарные дни месяца
    ,a.sku_in_stock                           --прод: sku_cnt (ФРОВ + прочие)
    ,a.ecom_qnty
    ,a.order_cnt                              --прод: online_order_cnt
from
(
select a.whs_id --id ?
    ,to_month_id (a.day_id) as month_id --id ?
    ,a.day_id --?
    ,c.name --? ?
    ,c.code --? ?
    ,sum (case when month_id = add_months_id(current_month_id(),-1) then a.sales_day_cnt_frcst else 0 end) over (partition by a.whs_id) as sales_days_cnt_last_month --?-? ? ? ? ? ?
    ,sum (case when month_id = current_month_id() then a.sales_day_cnt_frcst else 0 end) over (partition by a.whs_id) as sales_days_cnt_current_month --?-? ? ? ? ? ?
    ,a.sales_day_cnt_frcst
    ,sales_days_cnt
    ,case when month_id = current_month_id() then sales_days_cnt-extract(day from date) else 0 end as rem_days --?-? ? ? ? ? ?
    ,c.region_mnfrmt
    ,c.branch_mnfrmt
    ,a.ecom_qnty --?-? ? ? ?
    ,a.online_sku --?-? sku ? ?
    ,a.weight_online_sku --?-? ? sku ? ?
    ,a.order_cnt
    ,ecom_chr/60/60/180 as fte_ecom --fte ? ?
    ,bakery_fte/sales_days_div as bakery_fte --fte ?
    ,fri_fte/sales_days_div as fri_fte --fte ?
    ,hotdog_fte/sales_days_div as hotdog_fte --fte ?
    ,coffee_fte/sales_days_div as coffee_fte --fte ?
    ,a.hours_of_work --? ?
    ,a.sku_in_rest as sku_in_stock --sku ? ?
    ,b.sku_cnt --sku ? ? ? ?
    ,b.fte/sales_days_div as sku_fte --? fte ? ? ? sku
    ,d.rto_cnt --? ? ? ? ?
    ,d.fte/sales_days_div as rto_fte --? fte ? ? ? sku
    ,(sku_fte+rto_fte) as fte_shkala --fte ? ?
    ,chr_itog --? ? ? (?)
    ,chr_itog-ecom_chr as chr --? ? ? ? ? ?(?)
    ,c.subfrmt --?
    ,chr_itog/60/60/180 as fte_itog1 --fte ? ? ? ? ? ?
    ,admin_fte --fte ? ?
    ,(chr+ecom_chr)/60/60/180 as fte_itog2 --fte ? ?
    ,kso_fte --fte ? kso
    ,zeroifnull(a.add_cnt)/sales_days_div as add_cnt1 --?. ?
    ,zeroifnull(a.vursh)/180 as vursh1 --?
    ,fte_itog2+add_cnt1+vursh1 as fte_itog3 --? ? FTE
    /*,(a.bakery_fte+a.fri_fte+a.hotdog_fte+a.coffee_fte)/sales_days_cnt as bakery_fte_itog --? ? FTE ?
    ,txn_cnt --?
    ,opsum --?
    ,prod_b_frcst as prod_bakery_q --? ?
    ,adms.lg as league
    ,0 as syktyvkar_flg --? ?
    ,1/30 as opornaya_flg --? ?
    ,1/30 as tests_fte --? ?
    ,6/30 as last_fte --? ? fte_itog ? ? ?
    ,1 as dov_flg --? ?
    ,1 as besk_flg --? ?
    ,case when (syktyvkar_flg=1 or sales_days_cnt_last_month<MONTH_ID_LAST_DAY (ADD_MONTHS_ID(current_month_id(),-1))-MONTH_ID_FIRST_DAY (ADD_MONTHS_ID(current_month_id(),-1))+1) then fte_shkala+add_cnt1+vursh1-opornaya_flg+tests_fte
         else fte_itog3-opornaya_flg+tests_fte end as fte_itog4
    ,case when a.day_id<date then greatest(fte_itog4, last_fte) else fte_itog4 end as fte_itog
    ,adms.td_cnt
    ,adms.st_pr_cnt
    ,c.work_time_begin
    ,c.work_time_end
    ,a.sku_frov_in_rest
    ,a.sku_other_in_rest
    ,a.tabak_sku_in_txn_sale
    ,a.prod_q
    ,a.prod_hotdog_frcst
    ,a.prod_cofee_frcst
    ,a.prod_fri_frcst
    ,a.prod_kulinar_frcst
    ,a.prod_grill_frcst
    ,ff.utilppsmd_frov_op_cnt
    ,ff.utilppsmd_op_cnt
    ,ff.CNT_SITE
    ,ff.CNT_SITE_KSO
    ,ff.CNT_SITE_KSO2
    ,ff.CNT_SITE_STELLAG
    ,ff.CNT_SITE_DMP
    ,ff.CNT_SITE_HG
    ,ff.CNT_SITE_lar
    ,ff.CNT_SITE_bonet
    ,ff.CNT_SITE_other_ho
    ,ff.standartKass_sale
    ,ff.KSO_sale
    ,ff.standartKass_sale_cash
    ,ff.loter_sale
    ,ff.standartKass_vozvrat
    ,ff.avtoriz
    ,ff.online_txn
    ,ff.txn_with_souvenir
    ,ff.alco_qnty
    ,ff.alco_sku
    ,ff.moroz_qnty
    ,ff.moroz_sku
    ,ff.frov_qnty
    ,ff.frov_sku
    ,ff.tobaco_qnty
    ,ff.tobaco_sku
    ,ff.local_qnty
    ,ff.local_sku
    ,ff.skoroport_qnty
    ,ff.skoroport_sku
    ,ff.rest_assort_qnty
    ,ff.rest_assort_sku
    ,ff.SRP_cnt
    ,ff.sbp_txn
    ,ff.corr_txn
    ,ff.bananas_kor
    ,ff.am_cnt
    ,ff.print_cnt_manual
    ,ff.print_cnt_auto
    ,ff.TELEZH
    ,ff.PDDN
    ,ff.TRMBKS
    ,ff.loyalty_txn*/
from
(
select a.whs_id
    ,day_id
    ,avg (sales_days_cnt) as sales_days_cnt
    ,avg (sales_day_cnt_frcst) as sales_day_cnt_frcst
    ,avg (sales_days_div) as sales_days_div --дни с продажами, знаменатель FTE
    ,sum (chr_itog) as chr_itog
    ,avg (kso_fte) as kso_fte
    ,avg (bakery_fte) as bakery_fte
    ,avg (fri_fte) as fri_fte
    ,avg (hotdog_fte) as hotdog_fte
    ,avg (coffee_fte) as coffee_fte
    ,avg (sku_in_rest) as sku_in_rest
    ,avg (sku_frov_in_rest) as sku_frov_in_rest
    ,avg (sku_other_in_rest) as sku_other_in_rest
    ,avg (opsum) as opsum
    ,avg (hours_of_work) as hours_of_work
    ,avg (online_sku) as online_sku
    ,avg (ecom_qnty) as ecom_qnty
    ,avg (online_txn) as online_txn
    ,avg (weight_online_sku) as weight_online_sku
    ,avg (order_cnt) as order_cnt
    ,avg (add_cnt) as add_cnt
    ,avg (txn_cnt) as txn_cnt
    ,avg (prod_b_frcst) as prod_b_frcst
    ,avg (vursh) as vursh
    ,avg (admin_fte) as admin_fte
    ,avg (tabak_sku_in_txn_sale) as tabak_sku_in_txn_sale
    ,avg (prod_q) as prod_q
    ,avg (prod_hotdog_frcst) as prod_hotdog_frcst
    ,avg (prod_cofee_frcst) as prod_cofee_frcst
    ,avg (prod_fri_frcst) as prod_fri_frcst
    ,avg (prod_kulinar_frcst) as prod_kulinar_frcst
    ,avg (prod_grill_frcst) as prod_grill_frcst
    ,sum (case when act_id in (165,260,261,262,263,264,265,266,267,268,269,270) then chr_itog else 0 end) as ecom_chr
from
(
--
--
select a.name --? ?
    ,a.whs_id --id ?
    ,a.day_id
    ,a.month_id
    ,sales_days_cnt
    ,sales_day_cnt_frcst
    -- Сверка с прод, п. 3: знаменатель FTE — дни с продажами, а не календарные.
    -- sales_day_cnt_frcst = кол-во дней с (факт|скорр. прогноз) > 0 — аналог
    -- sales_days_cnt_cur_month прода (dml/16, dml/19). nullifzero: магазины с 0
    -- дней продаж дают NULL по цепочке → 0 на выходе, как в проде.
    -- sales_days_cnt (календарные) НЕ трогаем: на нём множитель актов 284-290.
    ,nullifzero (sales_day_cnt_frcst) as sales_days_div
    ,a.gr --? ?
    ,a.id_gr --id ? ?
    ,a.pr --?
    ,a.id_pr --id ?
    ,a.op --?
    ,a.id_op --id ?
    ,a.act --?
    ,a.act_id --id ?
    ,a.dr --? ?
    ,a.time_sec --? ? ? ? ? ? ?
    ,a.time_sh --? ? ? ? ? ? ?
    ,dr_itog --? ? ? ? ?
    ,dr_name --? ? (? ? ?)
    ,util_time_sh --? ? ? ? ?
    ,txn_cnt
    ,prod_bakery_q as prod_b_frcst
    ,prod_cofee_q as prod_cofee_frcst
    ,prod_hotdog_q as prod_hotdog_frcst
    ,prod_fri_q as prod_fri_frcst
    ,prod_kulinar_q as prod_kulinar_frcst
    ,prod_grill_q as prod_grill_frcst
    ,open_dt
    ,sku_frov_in_rest
    ,sku_other_in_rest
    ,sku_frov_in_rest + sku_other_in_rest as sku_in_rest
    ,hours_of_work
    ,online_txn
    ,ecom_qnty
    ,online_sku
    ,weight_online_sku
    ,order_cnt
    ,add_cnt
    ,vursh
    ,tabak_sku_in_txn_sale
    ,prod_q
    ,case when a.day_id-dt < 90 and a.day_id-dt > 0 then 2
         when prod_b_frcst >= 350 then 2
         when prod_b_frcst >= 100 then 1.29
         when prod_b_frcst < 100 then 0
         else 0 end as bakery_fte --? ?-? FTE ? ? ? ? ? ?-? ? ? ? ?.
    ,case when (prod_b_frcst >= 600 and prod_cofee_frcst >= 30) then 0.1
         when (prod_b_frcst >= 100 and prod_cofee_frcst >= 50) then 0.1
         else 0 end as coffee_fte
    ,case when (prod_b_frcst >= 600 and prod_hotdog_frcst >= 15) then 0.2
         when (prod_b_frcst >= 100 and prod_hotdog_frcst >= 30) then 0.2
         else 0 end as hotdog_fte
    ,case when (prod_b_frcst >= 600 and prod_fri_frcst >= 15) then 0.2
         when (prod_b_frcst >= 100 and prod_fri_frcst >= 30) then 0.2
         else 0 end as fri_fte
    ,chr
    ,kso_chr
    ,chr_opsum
    ,opsum
    ,kso_chr/60/60/180 as kso_fte --? FTE ? ?
    ,chr_opsum/60/60/180+kso_fte as all_fte --FTE ? ?
    ,adms.td_cnt+adms.st_pr_cnt as adms_cnt --?-? ?. ? ? ?
     ,case when hours_of_work < 21 or adms.lg in (3,4) then 0.28/cast (sales_days_div as float)+coalesce(adms.td_cnt,2)*0.4/cast (sales_days_div as float)+coalesce(adms.st_pr_cnt, 2)*0.67/cast (sales_days_div as float)
         when hours_of_work >= 21 and adms.lg = 2 then 0.28/cast (sales_days_div as float)+coalesce(adms.td_cnt,2)*0.4/cast (sales_days_div as float)+greatest(coalesce(adms.st_pr_cnt, 2)-1,0)*0.67/cast (sales_days_div as float)
           else 0.28/cast (sales_days_div as float)+coalesce(adms.td_cnt,2)*0.4/cast (sales_days_div as float)+greatest(coalesce(adms.st_pr_cnt, 2)-2,0)*0.67/cast (sales_days_div as float) end admin_fte1
     ,case when dov.whs_id is null then admin_fte1-0.21/sales_days_div else admin_fte1 end as admin_fte
    ,all_fte-admin_fte as itog_fte
    ,case when dr_name = 'fte_cnt' then itog_fte*time_sec/2 --? ? ? ? ? ? ?-? FTE
         when dr_name = '0' or (dr = 'Ситуация' and gr = 'Контроль качества') or act_id in (211, 250, 279, 292) --? ? ? ? ?
              and act_id in (145, 155, 156, 159, 160, 162, 168, 169, 171, 172, 173, 177, 178, 182, 183, 184, 187, 188, 189, 190, 193, 195, 196, 197, 201, 202, 205, 206, 208, 212, 232, 235, 251, 260, 280, 297,
                         313, 315, 316, 317, 318, 319, 320, 321, 322) then chr_opsum*time_sh --? ? ? ? ? ? ? ? ? ? ? ? ? ?, ? ? ? ? (377 - ? ?, ? ? ? ? ?)
         when dr_name = '0' or (dr = 'Ситуация' and gr = 'Контроль качества') or act_id in (211, 250, 279, 292) then chr_opsum*time_sh
         else chr end as chr_f
    ,sum (chr_f) over (partition by a.whs_id, a.day_id) as chr_sum
    ,chr_f/(chr_sum) as chr_sh
    ,chr_f-(admin_fte*chr_sh*180*60*60)+(kso_chr*chr_sh) as chr_itog --? ? ?-? ? (?-? ? - ? ? ? ? ? + ? ? ? ? ? ? + ? ? ?)
    ,chr_itog/180/60/60 as fte_itog
from
(
--
--
--
select a.name
    ,a.whs_id
    ,a.day_id
    ,to_month_id (a.day_id) as month_id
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
    ,nullifzero(opsum1) as opsum
    ,nullifzero(txn_cnt1) as txn_cnt
    ,prod_bakery_q
    ,prod_hotdog_q
    ,prod_kulinar_q
    ,prod_fri_q
    ,prod_grill_q
    ,prod_cofee_q
    ,sku_frov_in_rest
    ,sku_other_in_rest
    ,hours_of_work
    ,c.reload_whs_name
    ,online_txn
    ,ecom_qnty
    ,online_sku
    ,weight_online_sku
    ,order_cnt
    ,month_id_last_day (month_id)-month_id_first_day (month_id)+1 as sales_days_cnt
    ,sales_day_cnt_frcst
    ,tabak_sku_in_txn_sale
    ,prod_q
    ,case
when act_id = 142 then time_sec*0
when act_id = 143 then time_sec*0
when act_id = 144 then time_sec*0
when act_id = 145 then time_sec*0
when act_id = 146 then time_sec*0
when act_id = 147 then time_sec*0
when act_id = 148 then time_sec*0
when act_id = 149 then time_sec*0
when act_id = 150 then time_sec*0
when act_id = 151 then time_sec*0
when act_id = 152 then time_sec*0
when act_id = 153 then time_sec*0
when act_id = 154 then time_sec*0
when act_id = 155 then time_sec*0
when act_id = 156 then time_sec*0
when act_id = 157 then time_sec*0
when act_id = 158 then time_sec*0
when act_id = 159 then time_sec*0
when act_id = 160 then time_sec*0
when act_id = 161 then time_sec*0
when act_id = 162 then time_sec*0
when act_id = 163 then time_sec*0
when act_id = 164 then time_sec*0
when act_id = 165 then time_sec*0
when act_id = 166 then time_sec*0
when act_id = 167 then time_sec*0
when act_id = 168 then time_sec*0
when act_id = 169 then time_sec*0
when act_id = 170 then time_sec*0
when act_id = 171 then time_sec*0
when act_id = 172 then time_sec*0
when act_id = 173 then time_sec*0
when act_id = 174 then time_sec*0
when act_id = 175 then time_sec*0
when act_id = 176 then time_sec*0
when act_id = 177 then time_sec*0
when act_id = 178 then time_sec*0
when act_id = 179 then time_sec*0
when act_id = 180 then time_sec*0
when act_id = 181 then time_sec*0
when act_id = 182 then time_sec*0
when act_id = 183 then time_sec*0
when act_id = 184 then time_sec*0
when act_id = 185 then time_sec*0
when act_id = 186 then time_sec*0
when act_id = 187 then time_sec*0
when act_id = 188 then time_sec*0
when act_id = 189 then time_sec*0
when act_id = 190 then time_sec*0
when act_id = 191 then time_sec*0
when act_id = 192 then time_sec*0
when act_id = 193 then time_sec*0
when act_id = 194 then time_sec*0
when act_id = 195 then time_sec*0
when act_id = 196 then time_sec*0
when act_id = 197 then time_sec*0
when act_id = 198 then time_sec*0
when act_id = 199 then time_sec*0
when act_id = 200 then time_sec*0
when act_id = 201 then time_sec*0
when act_id = 202 then time_sec*0
when act_id = 203 then time_sec*0
when act_id = 204 then time_sec*0
when act_id = 205 then time_sec*0
when act_id = 206 then time_sec*0
when act_id = 207 then time_sec*0
when act_id = 208 then time_sec*0
when act_id = 209 then time_sec*0
when act_id = 210 then time_sec*0
when act_id = 211 then time_sec*alco_qnty
when act_id = 212 then time_sec*alco_sku
when act_id = 213 then time_sec*alco_sku
when act_id = 214 then time_sec*alco_sku
when act_id = 215 then time_sec*alco_sku
when act_id = 216 then time_sec*am_cnt
when act_id = 217 then time_sec*(telezh+pddn+trmbks)
when act_id = 218 then time_sec*avtoriz
when act_id = 219 then 0+307*avtoriz
when act_id = 220 then 0*avtoriz
when act_id = 221 then 0*avtoriz
when act_id = 222 then 0*avtoriz
when act_id = 223 then 10*avtoriz
when act_id = 224 then 74*avtoriz
when act_id = 225 then 24*avtoriz
when act_id = 226 then 0*avtoriz
when act_id = 227 then 0*avtoriz
when act_id = 228 then time_sec*bananas_kor
when act_id = 229 then time_sec*big_kupur
when act_id = 230 then time_sec*cnt_site
when act_id = 231 then time_sec*cnt_site
when act_id = 232 then time_sec*(cnt_site_dmp+cnt_site_stellag)
when act_id = 233 then time_sec*(cnt_site_dmp+cnt_site_stellag)
when act_id = 234 then time_sec*(cnt_site_dmp+cnt_site_stellag)
when act_id = 235 then time_sec*(cnt_site_dmp+cnt_site_stellag)
when act_id = 236 then time_sec*(cnt_site_dmp+cnt_site_stellag)
when act_id = 237 then time_sec*(cnt_site_hg+cnt_site_bonet)
when act_id = 238 then time_sec*corr_txn
when act_id = 239 then time_sec*frov_sku
when act_id = 240 then time_sec*frov_sku
when act_id = 241 then time_sec*frov_sku
when act_id = 242 then time_sec*0
when act_id = 243 then time_sec*0
when act_id = 244 then time_sec*0
when act_id = 245 then time_sec*0
when act_id = 246 then time_sec*0
when act_id = 247 then time_sec*0
when act_id = 248 then time_sec*0
when act_id = 249 then time_sec*0
when act_id = 250 then time_sec*local_qnty
when act_id = 251 then time_sec*local_sku
when act_id = 252 then time_sec*local_sku
when act_id = 253 then time_sec*local_sku
when act_id = 254 then time_sec*local_sku
when act_id = 255 then time_sec*loter_sale
when act_id = 256 then time_sec*loyalty_txn
when act_id = 257 then time_sec*moroz_sku
when act_id = 258 then time_sec*moroz_sku
when act_id = 259 then time_sec*moroz_sku
when b.act_id = 260 then time_sec*0
when b.act_id = 261 then (404.42
                  +(32.76*(ecom_qnty/cast  (nullifzero(online_sku)as float)))
                  +(20.82*(online_sku/cast  (nullifzero(order_cnt)as float)))
                  +(14.79*(weight_online_sku/cast  (nullifzero(order_cnt)as float)))
                  +(104.34*0.16)
                  -(338.2*0.8))*order_cnt
when b.act_id = 262 then time_sec*0
when b.act_id = 263 then time_sec*0
when b.act_id = 264 then time_sec*0
when b.act_id = 265 then time_sec*0
when b.act_id = 266 then time_sec*0
when b.act_id = 267 then time_sec*0
when b.act_id = 268 then time_sec*0
when b.act_id = 269 then time_sec*0
when b.act_id = 270 then time_sec*0
when b.act_id = 271 then time_sec*print_cnt_auto
when b.act_id = 272 then time_sec*print_cnt_auto
when b.act_id = 273 then time_sec*print_cnt_auto
when b.act_id = 274 then time_sec*print_cnt_manual
when b.act_id = 275 then time_sec*print_cnt_manual
when b.act_id = 276 then time_sec*print_cnt_manual
when b.act_id = 277 then time_sec*print_cnt_manual
when act_id = 278 then time_sec*prod_q
when act_id = 279 then time_sec*rest_assort_qnty
when act_id = 280 then time_sec*rest_assort_sku
when act_id = 281 then time_sec*rest_assort_sku
when act_id = 282 then time_sec*rest_assort_sku
when act_id = 283 then time_sec*rest_assort_sku
when act_id = 284 then time_sec*sales_days_cnt --monthly: +N дней
when act_id = 285 then time_sec*sales_days_cnt --monthly: +N дней
when act_id = 286 then time_sec*sales_days_cnt --monthly: +N дней
when act_id = 287 then time_sec*sales_days_cnt --monthly: +N дней
when act_id = 288 then time_sec*sales_days_cnt --monthly: +N дней
when act_id = 289 then time_sec*sales_days_cnt --monthly: +N дней
when act_id = 290 then time_sec*sales_days_cnt --monthly: +N дней
when act_id = 291 then time_sec*sbp_txn
when act_id = 292 then time_sec*skoroport_qnty
when act_id = 293 then time_sec*skoroport_sku
when act_id = 294 then time_sec*skoroport_sku
when act_id = 295 then time_sec*skoroport_sku
-- Сверка с прод, п. 2.3. Было: time_sec*3*sku_frov_in_rest — в 90 раз выше прода.
-- sku_frov_in_rest в месячном грейне это СУММА за месяц (~100 SKU/день x 30),
-- а прод считает подневно: time_cnt*sku_frov/month_days_cnt (dml/17).
-- Приведено к проду: делим на календарные дни (как акты 297/298), множитель x3 снят.
-- Если Давид подтвердит x3 как методологию (3 переборки в месяц) — вернуть множитель.
when act_id = 296 then time_sec*sku_frov_in_rest/sales_days_cnt
when act_id = 297 then time_sec*sku_other_in_rest/sales_days_cnt
when act_id = 298 then time_sec*sku_other_in_rest/sales_days_cnt
when act_id = 299 then time_sec*txn_with_souvenir
when act_id = 300 then time_sec*srp_cnt
when act_id = 301 then time_sec*srp_cnt
when act_id = 302 then time_sec*(standartkass_sale-standartkass_sale_cash-sbp_txn)
when act_id = 303 then time_sec*standartkass_sale
when act_id = 304 then time_sec*standartkass_sale
when act_id = 305 then time_sec*standartkass_sale
when act_id = 306 then time_sec*standartkass_sale
when act_id = 307 then time_sec*standartkass_sale_cash
when act_id = 308 then time_sec*standartkass_sale_cash
when act_id = 309 then time_sec*standartkass_vozvrat
when act_id = 310 then time_sec*tabak_sku_in_txn_sale
when act_id = 311 then time_sec*(telezh+pddn+trmbks)
when act_id = 312 then time_sec*tobaco_qnty
when act_id = 313 then time_sec*tobaco_sku
when act_id = 314 then time_sec*txn_block_change_cnt
when act_id = 315 then time_sec*utilppsmd_frov_op_cnt
when act_id = 316 then time_sec*utilppsmd_frov_op_cnt
when act_id = 317 then time_sec*utilppsmd_frov_op_cnt
when act_id = 318 then time_sec*utilppsmd_frov_op_cnt
when act_id = 319 then time_sec*utilppsmd_frov_op_cnt
when act_id = 320 then time_sec*utilppsmd_op_cnt
when act_id = 321 then time_sec*utilppsmd_op_cnt
when act_id = 322 then time_sec*utilppsmd_op_cnt
         end as chr
    ,sum (case when dr_name = '0' or (dr = 'Ситуация' and gr = 'Контроль качества') or act_id in (211, 250, 279, 292) then 0 else chr end) over (partition by a.whs_id, a.day_id) as chr_opsum
    ,sum (case when dr_name = '0' or (dr = 'Ситуация' and gr = 'Контроль качества') or act_id in (211, 250, 279, 292) then 0 else time_sh end) over (partition by a.whs_id, a.day_id) as util_time_sh
    ,kso_sale*93.44*0.2504 as kso_chr --93.44 ? ? ? ? ? ? ? ?, 25,04% ? ? ? ? ?
from
    store42.retro_test45_d_baseline a
join --? ? ?
    store42.chrono_1 b
    on 1=1
        and 1=1
join
    v_whs c
    on 1=1
        and c.whs_id = a.whs_id
where 1=1
     and gr <> 'Выпечка и кулинария'
     and id_op <> 46 --? - ? ? ?
     -- Список исключённых актов приведён к проду (dml/17_temp_chrono_detail.sql).
     -- Сверка с прод от 23.07.2026, п. 2.2: акты 150, 151, 154, 163, 164, 203, 204,
     -- 271, 300, 309, 315, 318 считаются в КПД — из исключений убраны.
     and act_id not in (229, 237, 274, 275, 276, 277, 303
                     ,220, 221, 222, 260, 262, 263, 264, 265, 266, 267, 268, 269, 270
                     ) --? ? ?
     and a.day_id between month_id_first_day (add_months_id(current_month_id(),-1)) and month_id_last_day (add_months_id(current_month_id(),1))
--
--
--
     ) as a
left join --? ? ?-? ?
    store42.adms_42_1 adms
    on 1=1
        and adms.whs_id = a.whs_id
left join
    store42.bakery_dt20 bkt
    on 1=1
        and bkt.whs_id = a.whs_id
left join store42.dov on dov.whs_id = a.whs_id
--
--
     ) as a
group by 1,2
) as a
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
        and b.sku_cnt+100 >= a.sku_in_rest
left join
    store42.kch_rto d
    on 1=1
        and d.rto_cnt < (a.opsum*sales_days_cnt/(1+0.1009))
        and d.rto_cnt+100000 >= (a.opsum*sales_days_cnt/(1+0.1009))
--left join store42.retro_test45_d_baseline as ff on ff.whs_id=a.whs_id and ff.day_id=a.day_id
where 1=1
    and month_id = 202606) as a
