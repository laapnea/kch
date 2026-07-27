-- ===================================================================
-- Ad-hoc (задача Ромы): время на Лин. кассу / КСО / без кассового
-- блока — по магазинам и 3 числа итогом по сети + итоговый FTE сети.
-- База: s0_baseline (store42.retro_test45_d_baseline, monthly grain).
-- Логика 1:1 из algo.sql, поменян только верхний уровень агрегации.
-- ===================================================================
-- !!! МЕСЯЦ: в algo.sql зашит month_id = 202606 (июнь 2026) —
--     уточнить у Ромы. Для другого месяца поменять оба фильтра
--     "--MONTH_FILTER" ниже; витрина держит окно day_id
--     прошлый..следующий месяц от current_month_id(), для более
--     старого месяца её надо пересобирать.
-- !!! ВИТРИНА: retro_test45_d_baseline — ретро-тест baseline.
--     Если Роме нужны цифры промышленного КЧ — заменить на прод-витрину.
-- !!! КАССОВЫЙ БЛОК: фильтр по списку act_id (все операции с кассовыми
--     драйверами: standartkass_sale/cash/vozvrat, avtoriz, СБП,
--     лотереи, лояльность, сувениры, коррекции, замена чековой ленты).
--     Перед запуском сверить с хронометражем:
--       select distinct gr, id_gr, pr, id_pr, op, id_op, act, act_id
--       from store42.chrono_1 order by id_gr, id_pr, id_op, act_id;
--     если там есть отдельная группа/процесс "Касса" — надёжнее
--     фильтровать по gr/pr. Кандидат под вопросом: 216 (am_cnt).
-- МОСТИК: лин. касса и "без кассового блока" считаются по chr_f —
--     "честные" секунды операций ДО размазки административного времени;
--     КСО в chr_f не входит (идёт отдельным kso_chr), блоки не
--     пересекаются. Поэтому лин.касса + КСО + без_кассы ≠ fte_itog3:
--     сверху ещё admin_fte, add_cnt, vursh. Выпечка/кулинария в часы
--     не входят (gr <> 'Выпечка и кулинария', отдельные fte-надбавки),
--     еком-сборка входит в "без кассового блока".
-- ===================================================================

set query_band = 'QUERY_TYPE=ANALYTIC;' update for session;

-- -------------------------------------------------------------------
-- ШАГ 1. Пооперационный уровень (внутренние 2 слоя algo.sql, 1:1):
-- секунды chr_f по каждой операции на магазин-день + kso_chr
-- -------------------------------------------------------------------
create volatile multiset table chr_lvl as (
select a.name --? ?
    ,a.whs_id --id ?
    ,a.day_id
    ,a.month_id
    ,sales_days_cnt
    ,sales_day_cnt_frcst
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
     ,case when hours_of_work < 21 or adms.lg in (3,4) then 0.28/cast (sales_days_cnt as float)+coalesce(adms.td_cnt,2)*0.4/cast (sales_days_cnt as float)+coalesce(adms.st_pr_cnt, 2)*0.67/cast (sales_days_cnt as float)
         when hours_of_work >= 21 and adms.lg = 2 then 0.28/cast (sales_days_cnt as float)+coalesce(adms.td_cnt,2)*0.4/cast (sales_days_cnt as float)+greatest(coalesce(adms.st_pr_cnt, 2)-1,0)*0.67/cast (sales_days_cnt as float)
           else 0.28/cast (sales_days_cnt as float)+coalesce(adms.td_cnt,2)*0.4/cast (sales_days_cnt as float)+greatest(coalesce(adms.st_pr_cnt, 2)-2,0)*0.67/cast (sales_days_cnt as float) end admin_fte1
     ,case when dov.whs_id is null then admin_fte1-0.21/sales_days_cnt else admin_fte1 end as admin_fte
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
when act_id = 296 then time_sec*3*sku_frov_in_rest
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
     and act_id not in (229, 237, 274, 275, 276, 277, 303
                     ,220, 221, 222, 260, 262, 263, 264, 265, 266, 267, 268, 269, 270, 300
                     , 154, 315, 318, 309, 150, 151, 163, 164, 203, 204, 271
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
) with data primary index (whs_id, day_id) on commit preserve rows;

-- -------------------------------------------------------------------
-- ШАГ 2. По магазинам: лин. касса / КСО / без кассового блока
-- (chr_f — секунды до размазки админ-времени; КСО отдельно kso_chr)
-- -------------------------------------------------------------------
create volatile multiset table kassa_whs as (
select a.whs_id
    ,a.name
    ,sum (case when a.act_id in (218, 219, 223, 224, 225, 226, 227, 238, 255, 256, 291, 299, 302, 304, 305, 306, 307, 308, 314) --кассовые операции лин. кассы: сверить с chrono_1!
          then chr_f else 0 end)/60/60 as lin_kassa_chas --часы за месяц на лин. кассу
    ,avg (kso_chr)/60/60 as kso_chas --часы за месяц на КСО (kso_sale * 93.44 сек * 25,04%)
    ,sum (case when a.act_id in (218, 219, 223, 224, 225, 226, 227, 238, 255, 256, 291, 299, 302, 304, 305, 306, 307, 308, 314)
          then 0 else chr_f end)/60/60 as bez_kassy_chas --часы за месяц без кассового блока (вкл. еком-сборку, без выпечки/кулинарии)
    ,lin_kassa_chas/180 as lin_kassa_fte --180 ч — норма месяца
    ,kso_chas/180 as kso_fte
    ,bez_kassy_chas/180 as bez_kassy_fte
from chr_lvl as a
where 1=1
    and to_month_id (a.day_id) = 202606 --MONTH_FILTER
group by 1,2
) with data primary index (whs_id) on commit preserve rows;

select * from kassa_whs order by whs_id;

-- 3 числа итогом на все магазины
select count (*) as whs_cnt
    ,sum (lin_kassa_chas) as lin_kassa_chas
    ,sum (kso_chas) as kso_chas
    ,sum (bez_kassy_chas) as bez_kassy_chas
    ,sum (lin_kassa_fte) as lin_kassa_fte
    ,sum (kso_fte) as kso_fte
    ,sum (bez_kassy_fte) as bez_kassy_fte
from kassa_whs;

-- -------------------------------------------------------------------
-- ШАГ 3. Итоговый FTE по всем магазинам = sum(fte_itog3)
-- (верхние 2 слоя algo.sql 1:1, читаем из chr_lvl)
-- -------------------------------------------------------------------
select count (distinct a.whs_id) as whs_cnt
    ,sum (a.fte_itog3) as fte_itog_setka --итоговый FTE по сети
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
    ,bakery_fte/sales_days_cnt as bakery_fte --fte ?
    ,fri_fte/sales_days_cnt as fri_fte --fte ?
    ,hotdog_fte/sales_days_cnt as hotdog_fte --fte ?
    ,coffee_fte/sales_days_cnt as coffee_fte --fte ?
    ,a.hours_of_work --? ?
    ,a.sku_in_rest as sku_in_stock --sku ? ?
    ,b.sku_cnt --sku ? ? ? ?
    ,b.fte/sales_days_cnt as sku_fte --? fte ? ? ? sku
    ,d.rto_cnt --? ? ? ? ?
    ,d.fte/sales_days_cnt as rto_fte --? fte ? ? ? sku
    ,(sku_fte+rto_fte) as fte_shkala --fte ? ?
    ,chr_itog --? ? ? (?)
    ,chr_itog-ecom_chr as chr --? ? ? ? ? ?(?)
    ,c.subfrmt --?
    ,chr_itog/60/60/180 as fte_itog1 --fte ? ? ? ? ? ?
    ,admin_fte --fte ? ?
    ,(chr+ecom_chr)/60/60/180 as fte_itog2 --fte ? ?
    ,kso_fte --fte ? kso
    ,zeroifnull(a.add_cnt)/sales_days_cnt as add_cnt1 --?. ?
    ,zeroifnull(a.vursh)/180 as vursh1 --?
    ,fte_itog2+add_cnt1+vursh1 as fte_itog3 --? ? FTE
from
(
select a.whs_id
    ,day_id
    ,avg (sales_days_cnt) as sales_days_cnt
    ,avg (sales_day_cnt_frcst) as sales_day_cnt_frcst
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
from chr_lvl as a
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
where 1=1
    and month_id = 202606 --MONTH_FILTER
) as a;
