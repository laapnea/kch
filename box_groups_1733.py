"""1733: короба по ТОВАРНОЙ КАТЕГОРИИ (v_art_ext.art_grp_lvl_0 — КЧ-таксономия:
Вино/Заморозка/ФРОВ/… как в *_kor). Детализация операции «Вскрытие и выкладка коробов».
Короб = qnty / minpart (minpart по b.min_qnty + b.rel_2..5) — та же логика, что *_kor
в s5_1733_box/drivers.sql. Окно = ЧИСТЫЙ предыдущий месяц (= июнь 2026), как в сценариях. Табак (367) и «мусорные»
art_grp исключены, как в *_kor (в коробах 1733 их нет). VPN нужен.
Запуск: python3 box_groups_1733.py  → data/box_groups_1733.parquet
(ART_GRP_2_LVL_0 = производители/поставщики, не товарные категории — поэтому art_grp_lvl_0.)
"""
import time
from pathlib import Path
import pandas as pd

DATA = Path(__file__).parent / "data"

SQL = """
select b.art_grp_lvl_0_id    as grp_id
    ,b.art_grp_lvl_0_name     as grp_name
    /* категория-операция = тот же CASE, что *_kor (эксклюзивно, по приоритету) */
    ,case when art_grp_lvl_0_id in (1173,17034,323) then 'Алкоголь'
          when art_grp_lvl_0_id = 16906             then 'Заморозка'
          when art_grp_lvl_0_id in (16864,17241)    then 'ФРОВ'
          when d.oprt_type_id = 57                  then 'Местный приход'
          when b.ltype = 'о'                        then 'Скоропорт'
          else 'Товар РЦ (прочее)' end              as op_cat
    ,sum(qnty / nullifzero(case when b.min_qnty=1 then 1 when b.min_qnty=2 then b.rel_2
         when b.min_qnty=3 then b.rel_3 when b.min_qnty=4 then b.rel_4
         when b.min_qnty=5 then b.rel_5 end))                       as kor
    /* ПОРОГ «1 штука = не короб»: считаем короба только где в коробе > 1 штуки */
    ,sum(case when (case when b.min_qnty=1 then 1 when b.min_qnty=2 then b.rel_2
                    when b.min_qnty=3 then b.rel_3 when b.min_qnty=4 then b.rel_4
                    when b.min_qnty=5 then b.rel_5 end) > 1
              then qnty / (case when b.min_qnty=1 then 1 when b.min_qnty=2 then b.rel_2
                    when b.min_qnty=3 then b.rel_3 when b.min_qnty=4 then b.rel_4
                    when b.min_qnty=5 then b.rel_5 end) else 0 end)  as kor_thr
    ,sum(qnty)                                                      as qnty
    ,count(distinct a.art_id)                                       as sku
from prd_vd_dm.v_incomes a
join store42.kch_dict_whs whs on whs.whs_id = a.whs_id
join prd_vd_dm.v_oprt_type d  on d.oprt_type_id = a.oprt_type_id
join prd_vd_dm.v_art_ext b    on b.art_id = a.art_id
    and art_grp_lvl_0_id not in ('1876','535','1916','115','637','1561','1266','14257','1009','417','1298','1594','1268')
where 1=1
    and oprt_type_lvl_0_id = 30          /* приход */
    and art_grp_lvl_0_id <> 367          /* табак не входит в *_kor 1733 */
    and a.day_id between month_id_first_day(add_months_id(current_month_id(), -1)) and month_id_last_day(add_months_id(current_month_id(), -1))  /* чистый предыд. месяц (июнь), как в сценариях; было date-1 (скользящее) */
group by 1, 2, 3
order by 5 desc
"""


def main():
    import db
    for attempt in range(4):
        try:
            td = db.Teradata()
            df = td.exec(sql=SQL, close_con=True)
            break
        except Exception as e:
            s = str(e)
            if ("3153" in s or "3156" in s or "3134" in s or "395" in s) and attempt < 3:
                print(f"  ↻ TDWM/обрыв ({s[:50]}…), retry через 60с ({attempt+2}/4)")
                time.sleep(60); continue
            raise
    df.columns = [c.lower() for c in df.columns]
    DATA.mkdir(exist_ok=True)
    out = DATA / "box_groups_1733.parquet"
    df.to_parquet(out, index=False)
    k, kt = df['kor'].sum(), df['kor_thr'].sum()
    print(f"✓ {out}  ({len(df)} групп)")
    print(f"  Σ коробов: всего={k:,.0f} | с порогом (>1 шт)={kt:,.0f} | отсеяно 1-штучных={k-kt:,.0f} ({(k-kt)/k*100:.0f}%)")
    print(df.head(25).to_string(index=False))


if __name__ == "__main__":
    main()
